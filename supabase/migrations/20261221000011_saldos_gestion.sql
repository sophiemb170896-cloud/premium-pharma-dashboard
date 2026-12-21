-- =====================================================================
-- Saldos de existencias, cuentas por cobrar y por pagar al cierre de cada mes
-- (contabilidad TSI) para los indicadores de gestion: dias de inventario,
-- de cobranza, de pago y ciclo de conversion del efectivo.
-- =====================================================================
create table public.saldos_gestion (
  periodo_id   bigint primary key references public.periodos (id) on delete restrict,
  existencias  numeric(14,2) not null default 0,
  cxc          numeric(14,2) not null default 0,
  cxp          numeric(14,2) not null default 0,
  updated_at   timestamptz not null default now()
);
comment on table public.saldos_gestion is 'Saldo al cierre del mes: existencias (cuentas 20 a 28), cuentas por cobrar comerciales (12 sin anticipos de clientes 122) y por pagar comerciales (42 sin anticipos a proveedores 422, en positivo). Contabilidad TSI 9004, en soles, con IGV en 12 y 42.';

create trigger periodo_abierto before insert or update or delete on public.saldos_gestion for each row execute function private.fn_periodo_abierto();
alter table public.saldos_gestion enable row level security;
revoke all on public.saldos_gestion from anon, authenticated;
grant select on public.saldos_gestion to authenticated;
create policy gestion_leer on public.saldos_gestion for select to authenticated using ((select private.puede_leer()));

create view public.v_saldos_gestion with (security_invoker = true) as
select p.empresa_id, p.anio, p.mes, g.existencias, g.cxc, g.cxp
from public.saldos_gestion g join public.periodos p on p.id = g.periodo_id;
revoke all on public.v_saldos_gestion from anon;
grant select on public.v_saldos_gestion to authenticated;

-- importar_tsi_extra: agrega la carga de p_datos.gestion
do $do$
declare
  d text := pg_get_functiondef('private.importar_tsi_extra(bigint, jsonb)'::regprocedure);
  marca constant text := '  if p_datos ? ''cartera'' then';
begin
  if position(marca in d) = 0 or position('''total'', n_v + n_f' in d) = 0 then
    raise exception 'importar_tsi_extra no tiene la forma esperada';
  end if;
  d := replace(d, marca, $x$  -- Saldos para indicadores de gestion
  if p_datos ? 'gestion' then
    insert into public.saldos_gestion as t (periodo_id, existencias, cxc, cxp)
    select pe.id, round(x.existencias, 2), round(x.cxc, 2), round(x.cxp, 2)
      from jsonb_to_recordset(p_datos -> 'gestion') x(anio int, mes int, existencias numeric, cxc numeric, cxp numeric)
      join pg_temp._per pe on pe.anio = x.anio and pe.mes = x.mes
    on conflict (periodo_id) do update
       set existencias = excluded.existencias, cxc = excluded.cxc, cxp = excluded.cxp, updated_at = now()
     where (t.existencias, t.cxc, t.cxp) is distinct from (excluded.existencias, excluded.cxc, excluded.cxp);
    get diagnostics n = row_count; n_f := n_f + n;
  end if;

$x$ || marca);
  execute d;
end;
$do$;

-- Un periodo con estos datos no puede cambiar de mes o empresa
do $do$
declare
  d text := pg_get_functiondef('private.fn_periodo_cerrado_fijo()'::regprocedure);
  marca constant text := 'or exists (select 1 from public.cartera where periodo_id = old.id)';
begin
  if position(marca in d) = 0 then raise exception 'fn_periodo_cerrado_fijo no tiene la forma esperada'; end if;
  d := replace(d, marca, marca || E'\n          or exists (select 1 from public.saldos_caja where periodo_id = old.id)\n          or exists (select 1 from public.saldos_gestion where periodo_id = old.id)');
  execute d;
end;
$do$;
