-- =====================================================================
-- Saldos de caja y bancos por cuenta (solo cuenta 10 de la contabilidad)
-- =====================================================================
create table public.saldos_caja (
  periodo_id  bigint not null references public.periodos (id) on delete restrict,
  cuenta      text not null check (cuenta like '10%'),
  nombre      text not null,
  saldo       numeric(14,2) not null,
  updated_at  timestamptz not null default now(),
  primary key (periodo_id, cuenta)
);
comment on table public.saldos_caja is 'Saldo en soles de cada cuenta 10 (caja y bancos) al cierre del mes, desde la contabilidad TSI (9004). Las cuentas con saldo cero no se guardan.';

create trigger periodo_abierto before insert or update or delete on public.saldos_caja for each row execute function private.fn_periodo_abierto();
alter table public.saldos_caja enable row level security;
revoke all on public.saldos_caja from anon, authenticated;
grant select on public.saldos_caja to authenticated;
create policy saldos_leer on public.saldos_caja for select to authenticated using ((select private.puede_leer()));

create view public.v_saldos_caja with (security_invoker = true) as
select p.empresa_id, p.anio, p.mes, s.cuenta, s.nombre, s.saldo
from public.saldos_caja s join public.periodos p on p.id = s.periodo_id;
revoke all on public.v_saldos_caja from anon;
grant select on public.v_saldos_caja to authenticated;

-- importar_tsi_extra: agrega la carga de p_datos.saldos
do $do$
declare
  d text := pg_get_functiondef('private.importar_tsi_extra(bigint, jsonb)'::regprocedure);
  marca constant text := '  if p_datos ? ''cartera'' then';
begin
  if position(marca in d) = 0 or position('''total'', n_v + n_f' in d) = 0 then
    raise exception 'importar_tsi_extra no tiene la forma esperada';
  end if;
  d := replace(d, marca, $x$  -- Saldos de caja y bancos por cuenta
  if p_datos ? 'saldos' then
    create temp table _s on commit drop as
      select pe.id periodo_id, trim(x.cuenta) cuenta, left(coalesce(nullif(trim(x.nombre), ''), x.cuenta), 80) nombre, round(x.saldo, 2) saldo
        from jsonb_to_recordset(p_datos -> 'saldos') x(anio int, mes int, cuenta text, nombre text, saldo numeric)
        join pg_temp._per pe on pe.anio = x.anio and pe.mes = x.mes;
    delete from public.saldos_caja s using pg_temp._per pe
     where s.periodo_id = pe.id
       and not exists (select 1 from pg_temp._s where pg_temp._s.periodo_id = s.periodo_id and pg_temp._s.cuenta = s.cuenta);
    get diagnostics n = row_count; n_f := n_f + n;
    insert into public.saldos_caja as t (periodo_id, cuenta, nombre, saldo)
    select * from pg_temp._s
    on conflict (periodo_id, cuenta) do update
       set nombre = excluded.nombre, saldo = excluded.saldo, updated_at = now()
     where (t.nombre, t.saldo) is distinct from (excluded.nombre, excluded.saldo);
    get diagnostics n = row_count; n_f := n_f + n;
  end if;

$x$ || marca);
  d := replace(d, 'drop table if exists pg_temp._per, pg_temp._v, pg_temp._c;', 'drop table if exists pg_temp._per, pg_temp._v, pg_temp._c, pg_temp._s;');
  execute d;
end;
$do$;
