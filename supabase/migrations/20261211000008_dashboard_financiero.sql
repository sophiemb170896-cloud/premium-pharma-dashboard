-- =====================================================================
-- Migracion 8: datos para el nuevo dashboard (ventas por producto,
-- flujo de caja, antiguedad de cuentas por cobrar/pagar, depreciacion)
-- Todo se llena desde TSI; los usuarios solo leen.
-- =====================================================================

alter table public.resultados_mensuales
  add column depreciacion numeric(14,2) not null default 0 check (depreciacion >= 0);
comment on column public.resultados_mensuales.depreciacion is 'Depreciacion y amortizacion del mes (cuentas 68), para el EBITDA.';

create table public.ventas_producto (
  id            bigint generated always as identity primary key,
  periodo_id    bigint not null references public.periodos (id) on delete restrict,
  producto      text not null check (length(producto) between 1 and 120),
  tipo_cliente  text not null check (length(tipo_cliente) between 1 and 60),
  cantidad      numeric(14,2) not null default 0,
  venta         numeric(14,2) not null default 0,
  costo         numeric(14,2) not null default 0,
  updated_at    timestamptz not null default now(),
  unique (periodo_id, producto, tipo_cliente)
);
comment on table public.ventas_producto is 'Ventas netas del mes por producto y tipo de cliente (cubo de ventas TSI 9001, en soles, neto de notas de credito).';

create table public.flujo_caja (
  periodo_id      bigint primary key references public.periodos (id) on delete restrict,
  saldo_inicial   numeric(14,2) not null,
  operativo       numeric(14,2) not null default 0,
  inversion       numeric(14,2) not null default 0,
  financiamiento  numeric(14,2) not null default 0,
  saldo_final     numeric(14,2) not null,
  updated_at      timestamptz not null default now(),
  check (abs(saldo_inicial + operativo + inversion + financiamiento - saldo_final) <= 0.05)
);
comment on table public.flujo_caja is 'Flujo de caja mensual desde la cuenta 10 de la contabilidad TSI, clasificado por la cuenta de contrapartida del asiento.';

create table public.cartera (
  id          bigint generated always as identity primary key,
  periodo_id  bigint not null references public.periodos (id) on delete restrict,
  tipo        text not null check (tipo in ('cobrar', 'pagar')),
  rango       smallint not null check (rango between 0 and 4),
  importe     numeric(14,2) not null,
  documentos  integer not null default 0 check (documentos >= 0),
  updated_at  timestamptz not null default now(),
  unique (periodo_id, tipo, rango)
);
comment on table public.cartera is 'Saldo de cuentas por cobrar (TSI 9002) y por pagar (TSI 9006) al cierre de cada mes, por antiguedad: 0 por vencer, 1 = 1-30, 2 = 31-60, 3 = 61-90, 4 = mas de 90 dias.';

create index ventas_producto_periodo_idx on public.ventas_producto (periodo_id);
create index cartera_periodo_idx on public.cartera (periodo_id);

create trigger periodo_abierto before insert or update or delete on public.ventas_producto for each row execute function private.fn_periodo_abierto();
create trigger periodo_abierto before insert or update or delete on public.flujo_caja      for each row execute function private.fn_periodo_abierto();
create trigger periodo_abierto before insert or update or delete on public.cartera         for each row execute function private.fn_periodo_abierto();

-- Un periodo con datos (tambien los de TSI) no puede cambiar de mes o empresa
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
          or exists (select 1 from public.resultados_mensuales where periodo_id = old.id)
          or exists (select 1 from public.ventas_producto where periodo_id = old.id)
          or exists (select 1 from public.flujo_caja where periodo_id = old.id)
          or exists (select 1 from public.cartera where periodo_id = old.id)) then
    raise exception 'No se puede cambiar el mes o la empresa de un periodo que ya tiene datos.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;

-- Permisos: lectura para usuarios aprobados; escritura solo por la importacion
alter table public.ventas_producto enable row level security;
alter table public.flujo_caja      enable row level security;
alter table public.cartera         enable row level security;
revoke all on public.ventas_producto, public.flujo_caja, public.cartera from anon, authenticated;
grant select on public.ventas_producto, public.flujo_caja, public.cartera to authenticated;
create policy ventas_leer  on public.ventas_producto for select to authenticated using ((select private.puede_leer()));
create policy flujo_leer   on public.flujo_caja      for select to authenticated using ((select private.puede_leer()));
create policy cartera_leer on public.cartera         for select to authenticated using ((select private.puede_leer()));

-- Vistas con anio/mes/empresa
create view public.v_ventas_producto with (security_invoker = true) as
select v.id, p.empresa_id, p.anio, p.mes, v.producto, v.tipo_cliente, v.cantidad, v.venta, v.costo
from public.ventas_producto v join public.periodos p on p.id = v.periodo_id;

create view public.v_flujo_caja with (security_invoker = true) as
select p.empresa_id, p.anio, p.mes, f.saldo_inicial, f.operativo, f.inversion, f.financiamiento,
       f.operativo + f.inversion + f.financiamiento as neto, f.saldo_final
from public.flujo_caja f join public.periodos p on p.id = f.periodo_id;

create view public.v_cartera with (security_invoker = true) as
select p.empresa_id, p.anio, p.mes, c.tipo, c.rango, c.importe, c.documentos
from public.cartera c join public.periodos p on p.id = c.periodo_id;

-- EBITDA en la vista de resultados (columnas nuevas al final)
create or replace view public.v_resultados_mensuales with (security_invoker = true) as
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
  p.id as periodo_id, p.empresa_id, p.anio, p.mes, p.estado, p.preliminar,
  r.ingresos, r.costo_ventas,
  r.ingresos - r.costo_ventas as utilidad_bruta,
  coalesce(ga.gastos_admin, 0) as gastos_admin,
  coalesce(ga.gastos_venta, 0) as gastos_venta,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0) as utilidad_operativa,
  r.otros_ingresos_gastos,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0) + r.otros_ingresos_gastos as utilidad_antes_impuestos,
  r.impuesto_renta,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0) + r.otros_ingresos_gastos - r.impuesto_renta as utilidad_neta,
  r.depreciacion,
  r.ingresos - r.costo_ventas - coalesce(ga.gastos_admin, 0) - coalesce(ga.gastos_venta, 0) + r.depreciacion as ebitda
from public.periodos p
join public.resultados_mensuales r on r.periodo_id = p.id
left join gastos ga on ga.periodo_id = p.id;

grant select on public.v_ventas_producto, public.v_flujo_caja, public.v_cartera to authenticated;

-- ---------------------------------------------------------------------
-- Carga de los datos complementarios (la llama importar_tsi).
-- Solo toca periodos abiertos que vienen en p_datos.periodos.
-- ---------------------------------------------------------------------
create or replace function private.importar_tsi_extra(p_empresa_id bigint, p_datos jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  n_v int := 0; n_f int := 0; n_c int := 0; n_d int := 0; n int;
begin
  drop table if exists pg_temp._per, pg_temp._v, pg_temp._c;
  create temp table _per on commit drop as
    select p.id, p.anio, p.mes
      from public.periodos p
      join jsonb_to_recordset(p_datos -> 'periodos') x(anio int, mes int) on x.anio = p.anio and x.mes = p.mes
     where p.empresa_id = p_empresa_id and p.estado = 'abierto';

  -- Ventas por producto y tipo de cliente
  if p_datos ? 'ventas' then
    create temp table _v on commit drop as
      select pe.id periodo_id, left(trim(x.producto), 120) producto, left(coalesce(nullif(trim(x.tipo_cliente), ''), 'SIN TIPO'), 60) tipo_cliente,
             sum(round(x.cantidad, 2)) cantidad, sum(round(x.venta, 2)) venta, sum(round(x.costo, 2)) costo
        from jsonb_to_recordset(p_datos -> 'ventas') x(anio int, mes int, producto text, tipo_cliente text, cantidad numeric, venta numeric, costo numeric)
        join pg_temp._per pe on pe.anio = x.anio and pe.mes = x.mes
       where nullif(trim(x.producto), '') is not null
       group by 1, 2, 3;
    delete from public.ventas_producto v using pg_temp._per pe
     where v.periodo_id = pe.id
       and not exists (select 1 from pg_temp._v where pg_temp._v.periodo_id = v.periodo_id and pg_temp._v.producto = v.producto and pg_temp._v.tipo_cliente = v.tipo_cliente);
    get diagnostics n = row_count; n_v := n_v + n;
    insert into public.ventas_producto as t (periodo_id, producto, tipo_cliente, cantidad, venta, costo)
    select * from pg_temp._v
    on conflict (periodo_id, producto, tipo_cliente) do update
       set cantidad = excluded.cantidad, venta = excluded.venta, costo = excluded.costo, updated_at = now()
     where (t.cantidad, t.venta, t.costo) is distinct from (excluded.cantidad, excluded.venta, excluded.costo);
    get diagnostics n = row_count; n_v := n_v + n;
  end if;

  -- Flujo de caja
  if p_datos ? 'flujo' then
    insert into public.flujo_caja as t (periodo_id, saldo_inicial, operativo, inversion, financiamiento, saldo_final)
    select pe.id, round(x.saldo_inicial, 2), round(x.operativo, 2), round(x.inversion, 2), round(x.financiamiento, 2),
           round(x.saldo_inicial, 2) + round(x.operativo, 2) + round(x.inversion, 2) + round(x.financiamiento, 2)
      from jsonb_to_recordset(p_datos -> 'flujo') x(anio int, mes int, saldo_inicial numeric, operativo numeric, inversion numeric, financiamiento numeric)
      join pg_temp._per pe on pe.anio = x.anio and pe.mes = x.mes
    on conflict (periodo_id) do update
       set saldo_inicial = excluded.saldo_inicial, operativo = excluded.operativo, inversion = excluded.inversion,
           financiamiento = excluded.financiamiento, saldo_final = excluded.saldo_final, updated_at = now()
     where (t.saldo_inicial, t.operativo, t.inversion, t.financiamiento) is distinct from
           (excluded.saldo_inicial, excluded.operativo, excluded.inversion, excluded.financiamiento);
    get diagnostics n = row_count; n_f := n;
  end if;

  -- Antiguedad de cuentas por cobrar y por pagar
  if p_datos ? 'cartera' then
    create temp table _c on commit drop as
      select pe.id periodo_id, x.tipo, x.rango::smallint rango, sum(round(x.importe, 2)) importe, sum(x.documentos)::int documentos
        from jsonb_to_recordset(p_datos -> 'cartera') x(anio int, mes int, tipo text, rango int, importe numeric, documentos int)
        join pg_temp._per pe on pe.anio = x.anio and pe.mes = x.mes
       where x.tipo in ('cobrar', 'pagar') and x.rango between 0 and 4
       group by 1, 2, 3;
    delete from public.cartera c using pg_temp._per pe
     where c.periodo_id = pe.id
       and not exists (select 1 from pg_temp._c where pg_temp._c.periodo_id = c.periodo_id and pg_temp._c.tipo = c.tipo and pg_temp._c.rango = c.rango);
    get diagnostics n = row_count; n_c := n_c + n;
    insert into public.cartera as t (periodo_id, tipo, rango, importe, documentos)
    select * from pg_temp._c
    on conflict (periodo_id, tipo, rango) do update
       set importe = excluded.importe, documentos = excluded.documentos, updated_at = now()
     where (t.importe, t.documentos) is distinct from (excluded.importe, excluded.documentos);
    get diagnostics n = row_count; n_c := n_c + n;
  end if;

  -- Depreciacion (EBITDA)
  update public.resultados_mensuales r
     set depreciacion = greatest(round(coalesce((x.value ->> 'depreciacion')::numeric, 0), 2), 0)
    from jsonb_array_elements(p_datos -> 'periodos') x, pg_temp._per pe
   where pe.anio = (x.value ->> 'anio')::int and pe.mes = (x.value ->> 'mes')::int and r.periodo_id = pe.id
     and r.depreciacion is distinct from greatest(round(coalesce((x.value ->> 'depreciacion')::numeric, 0), 2), 0);
  get diagnostics n = row_count; n_d := n;

  return jsonb_build_object('ventas', n_v, 'flujo', n_f, 'cartera', n_c, 'depreciacion', n_d, 'total', n_v + n_f + n_c + n_d);
end;
$$;
revoke execute on function private.importar_tsi_extra(bigint, jsonb) from public, anon, authenticated;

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
  v_extra      jsonb;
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

    v_extra := private.importar_tsi_extra(p_empresa_id, p_datos);

    v_res := jsonb_build_object(
      'simulado', p_simular, 'complementos', v_extra,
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
    n_act, n_crea, n_omit, n_centros, jsonb_array_length(v_cambios) + coalesce((v_extra ->> 'total')::int, 0),
    (p_datos ->> 'filas_tsi')::integer, (p_datos ->> 'fecha_datos')::timestamptz,
    case when jsonb_array_length(v_avisos) > 0 then 'Importacion con avisos' else 'Importacion correcta' end,
    v_res, (select auth.uid()), v_email);
  return v_res;
end;
$$;

-- Fecha de la ultima importacion correcta (visible para cualquier usuario aprobado)
create or replace function public.ultima_actualizacion(p_empresa_id bigint)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select case when private.puede_leer() then
    (select jsonb_build_object('fecha', i.fecha, 'fecha_datos', i.fecha_datos_tsi, 'origen', i.origen)
       from public.importaciones_tsi i
      where i.empresa_id = p_empresa_id and i.estado <> 'error'
      order by i.fecha desc limit 1)
  end;
$$;
revoke execute on function public.ultima_actualizacion(bigint) from public, anon;
grant execute on function public.ultima_actualizacion(bigint) to authenticated;
