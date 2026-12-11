-- =====================================================================
-- Migracion 6: importacion desde TSI (ERP) - bitacora, funcion y cron
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- RUC de la empresa: la Edge Function la identifica por el RUC del token TSI
update public.empresas set ruc = '20609851059' where nombre_corto = 'Premium Pharma' and ruc is null;

-- ---------------------------------------------------------------------
-- Bitacora de importaciones
-- ---------------------------------------------------------------------
create table public.importaciones_tsi (
  id                    bigint generated always as identity primary key,
  empresa_id            bigint not null references public.empresas (id) on delete restrict,
  origen                text not null check (origen in ('manual', 'automatico')),
  estado                text not null check (estado in ('ok', 'parcial', 'error')),
  periodos_actualizados integer not null default 0,
  periodos_creados      integer not null default 0,
  periodos_omitidos     integer not null default 0,
  centros_creados       integer not null default 0,
  cambios               integer not null default 0,
  filas_tsi             integer,
  fecha_datos_tsi       timestamptz,
  mensaje               text,
  detalle               jsonb,
  usuario_id            uuid references auth.users (id) on delete set null,
  usuario_email         text,
  fecha                 timestamptz not null default now()
);
create index importaciones_tsi_empresa_fecha_idx on public.importaciones_tsi (empresa_id, fecha desc);
create index importaciones_tsi_usuario_idx on public.importaciones_tsi (usuario_id);
comment on table public.importaciones_tsi is 'Historial de importaciones desde el ERP TSI (manuales y automaticas).';

alter table public.importaciones_tsi enable row level security;
revoke all on public.importaciones_tsi from anon;
grant select on public.importaciones_tsi to authenticated;
create policy importaciones_leer on public.importaciones_tsi for select to authenticated
  using ((select private.puede_editar()));

-- ---------------------------------------------------------------------
-- Configuracion privada (secreto del cron)
-- ---------------------------------------------------------------------
create table private.config (
  clave  text primary key,
  valor  text not null
);
revoke all on private.config from public, anon, authenticated;
insert into private.config (clave, valor) values ('cron_secret', encode(extensions.gen_random_bytes(32), 'hex'));

create or replace function public.verificar_cron(p_secreto text)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from private.config where clave = 'cron_secret' and valor = p_secreto); $$;
revoke execute on function public.verificar_cron(text) from public, anon, authenticated;
grant execute on function public.verificar_cron(text) to service_role;

-- ---------------------------------------------------------------------
-- Aplica los datos ya agregados por la Edge Function.
-- p_datos = {"filas_tsi": n, "fecha_datos": ts, "periodos": [
--   {"anio":2026,"mes":10,"preliminar":false,"ingresos":..,"costo_ventas":..,"otros":..,
--    "gastos":[{"cuenta":"921010","nombre":"Gerencia","grupo":"ADM","importe":..}]}]}
-- Con p_simular = true calcula los cambios y no guarda nada.
-- ---------------------------------------------------------------------
create or replace function public.importar_tsi(p_empresa_id bigint, p_datos jsonb, p_origen text default 'manual', p_simular boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_per        jsonb;
  v_g          jsonb;
  v_pid        bigint;
  v_estado     public.estado_periodo;
  v_prelim     boolean;
  v_cid        bigint;
  v_cactivo    boolean;
  v_gid        smallint;
  v_nombre     text;
  v_txt        text;
  v_antes      numeric;
  v_ing        numeric; v_costo numeric; v_otros numeric;
  v_r          record;
  v_cuentas    text[];
  n_act int := 0; n_crea int := 0; n_omit int := 0; n_centros int := 0;
  v_omitidos   jsonb := '[]'; v_centros jsonb := '[]'; v_cambios jsonb := '[]'; v_avisos jsonb := '[]';
  v_res        jsonb;
  v_email      text;
begin
  if not ((select auth.role()) = 'service_role' or private.puede_editar()) then
    raise exception 'Solo editores y administradores pueden importar desde TSI.' using errcode = 'P0001';
  end if;
  if p_origen not in ('manual', 'automatico') then
    raise exception 'Origen no valido.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.empresas where id = p_empresa_id) then
    raise exception 'Empresa no encontrada.' using errcode = 'P0001';
  end if;

  begin
    for v_per in select * from jsonb_array_elements(p_datos -> 'periodos') loop
      v_txt   := (v_per ->> 'anio') || '-' || lpad(v_per ->> 'mes', 2, '0');
      v_ing   := round((v_per ->> 'ingresos')::numeric, 2);
      v_costo := round((v_per ->> 'costo_ventas')::numeric, 2);
      v_otros := round((v_per ->> 'otros')::numeric, 2);

      if v_ing < 0 or v_costo < 0 then
        v_avisos := v_avisos || jsonb_build_object('periodo', v_txt, 'aviso', 'Ingresos o costo negativos en TSI; periodo no importado.');
        continue;
      end if;

      select id, estado, preliminar into v_pid, v_estado, v_prelim
        from public.periodos
       where empresa_id = p_empresa_id and anio = (v_per ->> 'anio')::smallint and mes = (v_per ->> 'mes')::smallint;

      if not found then
        insert into public.periodos (empresa_id, anio, mes, preliminar, nota)
        values (p_empresa_id, (v_per ->> 'anio')::smallint, (v_per ->> 'mes')::smallint,
                coalesce((v_per ->> 'preliminar')::boolean, false), 'Creado por importacion desde TSI.')
        returning id into v_pid;
        n_crea := n_crea + 1;
        v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Periodo nuevo', 'antes', null, 'despues', null);
      elsif v_estado = 'cerrado' then
        n_omit := n_omit + 1;
        v_omitidos := v_omitidos || to_jsonb(v_txt);
        continue;
      elsif v_prelim is distinct from coalesce((v_per ->> 'preliminar')::boolean, false) then
        update public.periodos set preliminar = coalesce((v_per ->> 'preliminar')::boolean, false) where id = v_pid;
        v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Preliminar', 'antes', v_prelim, 'despues', (v_per ->> 'preliminar')::boolean);
      end if;

      -- Resultados del mes
      select ingresos, costo_ventas, otros_ingresos_gastos into v_r from public.resultados_mensuales where periodo_id = v_pid;
      if not found then
        insert into public.resultados_mensuales (periodo_id, ingresos, costo_ventas, otros_ingresos_gastos)
        values (v_pid, v_ing, v_costo, v_otros);
        v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Ingresos', 'antes', null, 'despues', v_ing)
                               || jsonb_build_object('periodo', v_txt, 'concepto', 'Costo de ventas', 'antes', null, 'despues', v_costo)
                               || jsonb_build_object('periodo', v_txt, 'concepto', 'Otros ingresos y gastos', 'antes', null, 'despues', v_otros);
      elsif (v_r.ingresos, v_r.costo_ventas, v_r.otros_ingresos_gastos) is distinct from (v_ing, v_costo, v_otros) then
        update public.resultados_mensuales
           set ingresos = v_ing, costo_ventas = v_costo, otros_ingresos_gastos = v_otros
         where periodo_id = v_pid;
        if v_r.ingresos is distinct from v_ing then
          v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Ingresos', 'antes', v_r.ingresos, 'despues', v_ing); end if;
        if v_r.costo_ventas is distinct from v_costo then
          v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Costo de ventas', 'antes', v_r.costo_ventas, 'despues', v_costo); end if;
        if v_r.otros_ingresos_gastos is distinct from v_otros then
          v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Otros ingresos y gastos', 'antes', v_r.otros_ingresos_gastos, 'despues', v_otros); end if;
      end if;

      -- Gastos por centro de costos
      v_cuentas := '{}';
      for v_g in select * from jsonb_array_elements(coalesce(v_per -> 'gastos', '[]')) loop
        v_cuentas := v_cuentas || (v_g ->> 'cuenta');
        select id, activo into v_cid, v_cactivo from public.centros_costo
         where empresa_id = p_empresa_id and cuenta = v_g ->> 'cuenta';
        if not found then
          select id into v_gid from public.grupos_gasto where codigo = v_g ->> 'grupo';
          if v_gid is null then
            v_avisos := v_avisos || jsonb_build_object('periodo', v_txt, 'aviso', 'Grupo desconocido para la cuenta ' || (v_g ->> 'cuenta'));
            continue;
          end if;
          v_nombre := left(coalesce(nullif(trim(v_g ->> 'nombre'), ''), 'Cuenta ' || (v_g ->> 'cuenta')), 70);
          if exists (select 1 from public.centros_costo where empresa_id = p_empresa_id and nombre = v_nombre) then
            v_nombre := left(v_nombre, 70) || ' (' || (v_g ->> 'cuenta') || ')';
          end if;
          insert into public.centros_costo (empresa_id, grupo_id, cuenta, nombre)
          values (p_empresa_id, v_gid, v_g ->> 'cuenta', v_nombre)
          returning id, activo into v_cid, v_cactivo;
          n_centros := n_centros + 1;
          v_centros := v_centros || jsonb_build_object('cuenta', v_g ->> 'cuenta', 'nombre', v_nombre);
        end if;

        select importe into v_antes from public.gastos_centro where periodo_id = v_pid and centro_costo_id = v_cid;
        if not found then
          if not v_cactivo then
            v_avisos := v_avisos || jsonb_build_object('periodo', v_txt, 'aviso', 'Centro inactivo ' || (v_g ->> 'cuenta') || ': gasto no importado.');
            continue;
          end if;
          insert into public.gastos_centro (periodo_id, centro_costo_id, importe)
          values (v_pid, v_cid, round((v_g ->> 'importe')::numeric, 2));
          v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Centro ' || (v_g ->> 'cuenta'), 'antes', null, 'despues', round((v_g ->> 'importe')::numeric, 2));
        elsif v_antes is distinct from round((v_g ->> 'importe')::numeric, 2) then
          update public.gastos_centro set importe = round((v_g ->> 'importe')::numeric, 2)
           where periodo_id = v_pid and centro_costo_id = v_cid;
          v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Centro ' || (v_g ->> 'cuenta'), 'antes', v_antes, 'despues', round((v_g ->> 'importe')::numeric, 2));
        end if;
      end loop;

      -- Centros con importe en la base pero sin movimientos en TSI ese mes: quedan en 0
      for v_r in
        select g.id, g.importe, c.cuenta from public.gastos_centro g join public.centros_costo c on c.id = g.centro_costo_id
         where g.periodo_id = v_pid and g.importe <> 0 and not (c.cuenta = any (v_cuentas))
      loop
        update public.gastos_centro set importe = 0 where id = v_r.id;
        v_cambios := v_cambios || jsonb_build_object('periodo', v_txt, 'concepto', 'Centro ' || v_r.cuenta, 'antes', v_r.importe, 'despues', 0);
      end loop;

      n_act := n_act + 1;
    end loop;

    v_res := jsonb_build_object(
      'simulado', p_simular,
      'periodos_procesados', n_act, 'periodos_creados', n_crea,
      'periodos_omitidos', n_omit, 'omitidos', v_omitidos,
      'centros_creados', v_centros, 'avisos', v_avisos,
      'cambios', v_cambios, 'total_cambios', jsonb_array_length(v_cambios),
      'filas_tsi', p_datos -> 'filas_tsi', 'fecha_datos', p_datos -> 'fecha_datos');

    if p_simular then
      raise exception using errcode = 'PPSIM', message = v_res::text;
    end if;
  exception when sqlstate 'PPSIM' then
    return sqlerrm::jsonb;   -- vista previa: todo lo anterior se deshace
  end;

  select email into v_email from public.perfiles where id = (select auth.uid());
  insert into public.importaciones_tsi (empresa_id, origen, estado, periodos_actualizados, periodos_creados, periodos_omitidos,
    centros_creados, cambios, filas_tsi, fecha_datos_tsi, mensaje, detalle, usuario_id, usuario_email)
  values (p_empresa_id, p_origen, case when jsonb_array_length(v_avisos) > 0 then 'parcial' else 'ok' end,
    n_act, n_crea, n_omit, n_centros, jsonb_array_length(v_cambios),
    (p_datos ->> 'filas_tsi')::integer, (p_datos ->> 'fecha_datos')::timestamptz,
    case when jsonb_array_length(v_avisos) > 0 then 'Importacion con avisos' else 'Importacion correcta' end,
    v_res, (select auth.uid()), v_email);
  return v_res;
end;
$$;
revoke execute on function public.importar_tsi(bigint, jsonb, text, boolean) from public, anon;
grant execute on function public.importar_tsi(bigint, jsonb, text, boolean) to authenticated, service_role;

-- Registro de errores desde la Edge Function (cuando falla antes de importar)
create or replace function public.registrar_error_tsi(p_empresa_id bigint, p_origen text, p_mensaje text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not ((select auth.role()) = 'service_role' or private.puede_editar()) then
    raise exception 'Sin permiso.' using errcode = 'P0001';
  end if;
  insert into public.importaciones_tsi (empresa_id, origen, estado, mensaje, usuario_id, usuario_email)
  values (p_empresa_id, case when p_origen = 'automatico' then 'automatico' else 'manual' end, 'error', left(p_mensaje, 1000),
          (select auth.uid()), (select email from public.perfiles where id = (select auth.uid())));
end;
$$;
revoke execute on function public.registrar_error_tsi(bigint, text, text) from public, anon;
grant execute on function public.registrar_error_tsi(bigint, text, text) to authenticated, service_role;
