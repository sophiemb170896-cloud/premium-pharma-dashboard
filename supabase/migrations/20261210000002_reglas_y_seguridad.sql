-- =====================================================================
-- Migracion 2: funciones de rol, controles (triggers), vistas y RLS
-- =====================================================================

-- ---------------------------------------------------------------------
-- Funciones de rol (schema private: no expuesto por la API)
-- ---------------------------------------------------------------------
create or replace function private.rol_actual()
returns public.rol_usuario
language sql stable security definer set search_path = ''
as $$
  select rol from public.perfiles where id = (select auth.uid());
$$;

create or replace function private.puede_leer()
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce(private.rol_actual() in ('lector', 'editor', 'admin'), false); $$;

create or replace function private.puede_editar()
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce(private.rol_actual() in ('editor', 'admin'), false); $$;

create or replace function private.es_admin()
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce(private.rol_actual() = 'admin', false); $$;

grant usage on schema private to authenticated;
grant execute on function private.rol_actual(), private.puede_leer(), private.puede_editar(), private.es_admin() to authenticated;

-- Para que la app sepa el rol del usuario conectado
create or replace function public.mi_rol()
returns public.rol_usuario
language sql stable security definer set search_path = ''
as $$ select private.rol_actual(); $$;
revoke execute on function public.mi_rol() from public, anon;
grant execute on function public.mi_rol() to authenticated;

-- ---------------------------------------------------------------------
-- Sello de fecha y usuario en cada cambio
-- ---------------------------------------------------------------------
create or replace function private.fn_sello()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  if tg_op = 'INSERT' and tg_table_name <> 'perfiles' then
    new.created_by := (select auth.uid());
    new.created_at := now();
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Auditoria
-- ---------------------------------------------------------------------
create or replace function private.fn_auditoria()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_id text;
begin
  if tg_op = 'DELETE' then
    v_id := coalesce(to_jsonb(old) ->> 'id', to_jsonb(old) ->> 'periodo_id');
  else
    v_id := coalesce(to_jsonb(new) ->> 'id', to_jsonb(new) ->> 'periodo_id');
  end if;
  insert into public.auditoria (tabla, registro_id, accion, datos_antes, datos_despues, usuario_id, usuario_email)
  values (
    tg_table_name, v_id, tg_op,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end,
    (select auth.uid()),
    (select email from public.perfiles where id = (select auth.uid()))
  );
  return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------------
-- Control: no se modifica un periodo cerrado
-- ---------------------------------------------------------------------
create or replace function private.fn_periodo_abierto()
returns trigger language plpgsql set search_path = ''
as $$
declare
  v_txt text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select p.anio || '-' || lpad(p.mes::text, 2, '0') into v_txt
      from public.periodos p where p.id = old.periodo_id and p.estado = 'cerrado';
    if found then
      raise exception 'El periodo % esta cerrado. Un administrador debe reabrirlo para hacer cambios.', v_txt
        using errcode = 'P0001';
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    select p.anio || '-' || lpad(p.mes::text, 2, '0') into v_txt
      from public.periodos p where p.id = new.periodo_id and p.estado = 'cerrado';
    if found then
      raise exception 'El periodo % esta cerrado. Un administrador debe reabrirlo para hacer cambios.', v_txt
        using errcode = 'P0001';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

-- Un periodo cerrado solo puede cambiar para reabrirse
create or replace function private.fn_periodo_cerrado_fijo()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and old.estado = 'cerrado' then
    raise exception 'No se puede eliminar un periodo cerrado.' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and old.estado = 'cerrado' and new.estado = 'cerrado'
     and (new.empresa_id, new.anio, new.mes, new.preliminar) is distinct from (old.empresa_id, old.anio, old.mes, old.preliminar) then
    raise exception 'El periodo esta cerrado. Reabralo antes de modificarlo.' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and (new.empresa_id, new.anio, new.mes) is distinct from (old.empresa_id, old.anio, old.mes)
     and (exists (select 1 from public.gastos_centro where periodo_id = old.id)
          or exists (select 1 from public.resultados_mensuales where periodo_id = old.id)) then
    raise exception 'No se puede cambiar el mes o la empresa de un periodo que ya tiene datos.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------------
-- Control: el centro de costos y el periodo deben ser de la misma empresa,
-- y no se registran gastos nuevos en centros inactivos
-- ---------------------------------------------------------------------
create or replace function private.fn_gasto_consistente()
returns trigger language plpgsql set search_path = ''
as $$
declare
  v_emp_periodo bigint;
  v_emp_centro  bigint;
  v_activo      boolean;
begin
  select empresa_id into v_emp_periodo from public.periodos where id = new.periodo_id;
  select empresa_id, activo into v_emp_centro, v_activo from public.centros_costo where id = new.centro_costo_id;
  if v_emp_periodo is distinct from v_emp_centro then
    raise exception 'El centro de costos y el periodo pertenecen a empresas distintas.' using errcode = 'P0001';
  end if;
  if not v_activo and (tg_op = 'INSERT' or new.centro_costo_id <> old.centro_costo_id) then
    raise exception 'El centro de costos esta inactivo; no admite gastos nuevos.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Control: siempre debe quedar al menos un administrador
-- ---------------------------------------------------------------------
create or replace function private.fn_ultimo_admin()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if old.rol = 'admin'
     and (tg_op = 'DELETE' or new.rol <> 'admin')
     and (select count(*) from public.perfiles where rol = 'admin') <= 1 then
    raise exception 'Debe quedar al menos un administrador.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;

-- Los usuarios no pueden cambiar su propio email ni su rol (solo el admin cambia roles)
create or replace function private.fn_perfil_campos()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.email is distinct from old.email or new.id is distinct from old.id then
    raise exception 'El email y el id del perfil no se pueden modificar.' using errcode = 'P0001';
  end if;
  if new.rol is distinct from old.rol and not private.es_admin() then
    raise exception 'Solo un administrador puede cambiar roles.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Alta automatica de perfil al registrarse.
-- El primer usuario queda como admin; los siguientes quedan pendientes.
-- ---------------------------------------------------------------------
create or replace function private.fn_nuevo_usuario()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('perfiles_primer_admin'));
  insert into public.perfiles (id, email, nombre, rol)
  values (
    new.id,
    new.email,
    nullif(trim(new.raw_user_meta_data ->> 'nombre'), ''),
    (case when exists (select 1 from public.perfiles where rol = 'admin') then 'pendiente' else 'admin' end)::public.rol_usuario
  );
  return new;
end;
$$;

grant usage on schema private to supabase_auth_admin;
grant execute on function private.fn_nuevo_usuario() to supabase_auth_admin;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.fn_nuevo_usuario();

-- ---------------------------------------------------------------------
-- Asignacion de triggers
-- ---------------------------------------------------------------------
create trigger sello before insert or update on public.empresas             for each row execute function private.fn_sello();
create trigger sello before insert or update on public.periodos             for each row execute function private.fn_sello();
create trigger sello before insert or update on public.grupos_gasto         for each row execute function private.fn_sello();
create trigger sello before insert or update on public.centros_costo        for each row execute function private.fn_sello();
create trigger sello before insert or update on public.gastos_centro        for each row execute function private.fn_sello();
create trigger sello before insert or update on public.resultados_mensuales for each row execute function private.fn_sello();
create trigger sello before update on public.perfiles                       for each row execute function private.fn_sello();

create trigger periodo_abierto before insert or update or delete on public.gastos_centro
  for each row execute function private.fn_periodo_abierto();
create trigger periodo_abierto before insert or update or delete on public.resultados_mensuales
  for each row execute function private.fn_periodo_abierto();
create trigger periodo_cerrado_fijo before update or delete on public.periodos
  for each row execute function private.fn_periodo_cerrado_fijo();
create trigger gasto_consistente before insert or update on public.gastos_centro
  for each row execute function private.fn_gasto_consistente();
create trigger ultimo_admin before update or delete on public.perfiles
  for each row execute function private.fn_ultimo_admin();
create trigger perfil_campos before update on public.perfiles
  for each row execute function private.fn_perfil_campos();

create trigger auditoria after insert or update or delete on public.empresas             for each row execute function private.fn_auditoria();
create trigger auditoria after insert or update or delete on public.periodos             for each row execute function private.fn_auditoria();
create trigger auditoria after insert or update or delete on public.grupos_gasto         for each row execute function private.fn_auditoria();
create trigger auditoria after insert or update or delete on public.centros_costo        for each row execute function private.fn_auditoria();
create trigger auditoria after insert or update or delete on public.gastos_centro        for each row execute function private.fn_auditoria();
create trigger auditoria after insert or update or delete on public.resultados_mensuales for each row execute function private.fn_auditoria();
create trigger auditoria after update or delete on public.perfiles                       for each row execute function private.fn_auditoria();

-- ---------------------------------------------------------------------
-- Vistas para el dashboard (respetan el RLS del usuario)
-- ---------------------------------------------------------------------
create view public.v_gastos_centro with (security_invoker = true) as
select
  g.id,
  p.empresa_id,
  p.id          as periodo_id,
  p.anio,
  p.mes,
  c.id          as centro_costo_id,
  c.cuenta,
  c.nombre      as centro,
  gr.codigo     as grupo_codigo,
  gr.nombre     as grupo,
  g.importe
from public.gastos_centro g
join public.periodos p       on p.id = g.periodo_id
join public.centros_costo c  on c.id = g.centro_costo_id
join public.grupos_gasto gr  on gr.id = c.grupo_id;

create view public.v_resultados_mensuales with (security_invoker = true) as
with gastos as (
  select g.periodo_id,
         sum(g.importe) filter (where gr.codigo = 'ADM') as gastos_admin,
         sum(g.importe) filter (where gr.codigo = 'VTA') as gastos_venta
  from public.gastos_centro g
  join public.centros_costo c on c.id = g.centro_costo_id
  join public.grupos_gasto gr on gr.id = c.grupo_id
  group by g.periodo_id
)
select
  p.id as periodo_id,
  p.empresa_id,
  p.anio,
  p.mes,
  p.estado,
  p.preliminar,
  r.ingresos,
  r.costo_ventas,
  r.ingresos - r.costo_ventas                                             as utilidad_bruta,
  coalesce(ga.gastos_admin, 0)                                            as gastos_admin,
  coalesce(ga.gastos_venta, 0)                                            as gastos_venta,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0) as utilidad_operativa,
  r.otros_ingresos_gastos,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0)
    + r.otros_ingresos_gastos                                             as utilidad_antes_impuestos,
  r.impuesto_renta,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0)
    + r.otros_ingresos_gastos - r.impuesto_renta                          as utilidad_neta
from public.periodos p
join public.resultados_mensuales r on r.periodo_id = p.id
left join gastos ga on ga.periodo_id = p.id;

-- ---------------------------------------------------------------------
-- Permisos: nada para anonimos; RLS decide para usuarios conectados
-- ---------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all functions in schema private from public, anon;

grant select on public.v_gastos_centro, public.v_resultados_mensuales to authenticated;
grant select, insert, update, delete on public.empresas, public.periodos, public.grupos_gasto,
  public.centros_costo, public.gastos_centro, public.resultados_mensuales to authenticated;
grant select, update on public.perfiles to authenticated;
grant select on public.auditoria to authenticated;
revoke insert, update, delete, truncate on public.auditoria from authenticated;
revoke insert, delete, truncate on public.perfiles from authenticated;

alter table public.empresas             enable row level security;
alter table public.periodos             enable row level security;
alter table public.grupos_gasto         enable row level security;
alter table public.centros_costo        enable row level security;
alter table public.gastos_centro        enable row level security;
alter table public.resultados_mensuales enable row level security;
alter table public.perfiles             enable row level security;
alter table public.auditoria            enable row level security;

-- Catalogos: leen todos los aprobados; modifica solo el admin
create policy empresas_leer     on public.empresas for select to authenticated using ((select private.puede_leer()));
create policy empresas_insertar on public.empresas for insert to authenticated with check ((select private.es_admin()));
create policy empresas_editar   on public.empresas for update to authenticated using ((select private.es_admin())) with check ((select private.es_admin()));
create policy empresas_borrar   on public.empresas for delete to authenticated using ((select private.es_admin()));

create policy grupos_leer     on public.grupos_gasto for select to authenticated using ((select private.puede_leer()));
create policy grupos_insertar on public.grupos_gasto for insert to authenticated with check ((select private.es_admin()));
create policy grupos_editar   on public.grupos_gasto for update to authenticated using ((select private.es_admin())) with check ((select private.es_admin()));
create policy grupos_borrar   on public.grupos_gasto for delete to authenticated using ((select private.es_admin()));

create policy centros_leer     on public.centros_costo for select to authenticated using ((select private.puede_leer()));
create policy centros_insertar on public.centros_costo for insert to authenticated with check ((select private.es_admin()));
create policy centros_editar   on public.centros_costo for update to authenticated using ((select private.es_admin())) with check ((select private.es_admin()));
create policy centros_borrar   on public.centros_costo for delete to authenticated using ((select private.es_admin()));

-- Periodos: el editor crea meses; abrir/cerrar, modificar y borrar es del admin
create policy periodos_leer     on public.periodos for select to authenticated using ((select private.puede_leer()));
create policy periodos_insertar on public.periodos for insert to authenticated
  with check ((select private.puede_editar()) and (estado = 'abierto' or (select private.es_admin())));
create policy periodos_editar   on public.periodos for update to authenticated using ((select private.es_admin())) with check ((select private.es_admin()));
create policy periodos_borrar   on public.periodos for delete to authenticated using ((select private.es_admin()));

-- Datos: editor y admin (y el trigger bloquea los periodos cerrados)
create policy gastos_leer     on public.gastos_centro for select to authenticated using ((select private.puede_leer()));
create policy gastos_insertar on public.gastos_centro for insert to authenticated with check ((select private.puede_editar()));
create policy gastos_editar   on public.gastos_centro for update to authenticated using ((select private.puede_editar())) with check ((select private.puede_editar()));
create policy gastos_borrar   on public.gastos_centro for delete to authenticated using ((select private.puede_editar()));

create policy resultados_leer     on public.resultados_mensuales for select to authenticated using ((select private.puede_leer()));
create policy resultados_insertar on public.resultados_mensuales for insert to authenticated with check ((select private.puede_editar()));
create policy resultados_editar   on public.resultados_mensuales for update to authenticated using ((select private.puede_editar())) with check ((select private.puede_editar()));
create policy resultados_borrar   on public.resultados_mensuales for delete to authenticated using ((select private.puede_editar()));

-- Perfiles: cada uno ve el suyo; el admin ve y edita todos
create policy perfiles_leer on public.perfiles for select to authenticated
  using (id = (select auth.uid()) or (select private.es_admin()));
create policy perfiles_editar on public.perfiles for update to authenticated
  using ((select private.es_admin())) with check ((select private.es_admin()));

-- Auditoria: solo lectura para el admin
create policy auditoria_leer on public.auditoria for select to authenticated using ((select private.es_admin()));
