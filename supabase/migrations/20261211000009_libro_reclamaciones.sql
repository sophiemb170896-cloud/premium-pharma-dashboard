-- =====================================================================
-- Libro de Reclamaciones: reclamos que llegan del formulario web
-- (Contact Form 7 de taga.com.pe) a traves de la Edge Function
-- recibir-reclamo. Solo la funcion los crea; los usuarios con rol
-- editor o admin actualizan el estado y la respuesta.
-- =====================================================================

-- Feriados nacionales de Peru con fecha fija (los moviles, como Jueves y
-- Viernes Santo, se agregan a mano en private.feriados)
create table private.feriados (fecha date primary key, nombre text not null);
revoke all on private.feriados from public, anon, authenticated;

create or replace function private.es_feriado(p date)
returns boolean language sql stable security definer set search_path = ''
as $$
  select to_char(p, 'MM-DD') in ('01-01', '05-01', '06-07', '06-29', '07-23', '07-28', '07-29',
                                  '08-06', '08-30', '10-08', '11-01', '12-08', '12-09', '12-25')
      or exists (select 1 from private.feriados f where f.fecha = p);
$$;

-- Suma dias habiles (sin sabados, domingos ni feriados)
create or replace function private.sumar_dias_habiles(p_desde date, p_dias int)
returns date language plpgsql stable set search_path = ''
as $$
declare
  d date := p_desde;
  n int := 0;
begin
  while n < p_dias loop
    d := d + 1;
    if extract(isodow from d) < 6 and not private.es_feriado(d) then n := n + 1; end if;
  end loop;
  return d;
end;
$$;

create table public.reclamos (
  id              bigint generated always as identity primary key,
  codigo          text not null unique,                 -- R-2026-000001
  anio            smallint not null,
  correlativo     integer not null,
  fecha           timestamptz not null default now(),
  marca           text not null,
  tipo            text not null default 'reclamo' check (tipo in ('reclamo', 'queja')),
  nombre          text not null check (length(nombre) between 1 and 200),
  correo          text check (length(correo) <= 200),
  telefono        text check (length(telefono) <= 40),
  tipo_documento  text check (length(tipo_documento) <= 20),
  nro_documento   text check (length(nro_documento) <= 20),
  domicilio       text check (length(domicilio) <= 300),
  producto        text check (length(producto) <= 300),
  monto           numeric(14, 2) check (monto >= 0),
  detalle         text not null check (length(detalle) between 1 and 5000),
  pedido          text check (length(pedido) <= 2000),
  origen          text not null default 'web',
  estado          text not null default 'pendiente' check (estado in ('pendiente', 'en_proceso', 'atendido')),
  fecha_limite    date not null,
  fecha_respuesta date,
  respuesta       text check (length(respuesta) <= 5000),
  notas           text check (length(notas) <= 2000),
  created_at      timestamptz not null default now(),
  created_by      uuid,
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  unique (anio, correlativo),
  check (estado <> 'atendido' or fecha_respuesta is not null)
);
create index reclamos_fecha_idx on public.reclamos (fecha desc);
create index reclamos_estado_idx on public.reclamos (estado) where estado <> 'atendido';

-- Los usuarios solo pueden cambiar el seguimiento, nunca lo que escribio el cliente
create or replace function private.fn_reclamo_campos()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if (new.codigo, new.anio, new.correlativo, new.fecha, new.marca, new.tipo, new.nombre, new.correo, new.telefono,
        new.tipo_documento, new.nro_documento, new.domicilio, new.producto, new.monto, new.detalle, new.pedido,
        new.origen, new.fecha_limite)
       is distinct from
       (old.codigo, old.anio, old.correlativo, old.fecha, old.marca, old.tipo, old.nombre, old.correo, old.telefono,
        old.tipo_documento, old.nro_documento, old.domicilio, old.producto, old.monto, old.detalle, old.pedido,
        old.origen, old.fecha_limite) then
      raise exception 'Solo se puede cambiar el estado, la respuesta y las notas de un reclamo.' using errcode = 'P0001';
    end if;
  end if;
  if new.estado = 'atendido' and new.fecha_respuesta is null then
    new.fecha_respuesta := (now() at time zone 'America/Lima')::date;
  end if;
  return new;
end;
$$;

create trigger sello before insert or update on public.reclamos for each row execute function private.fn_sello();
create trigger reclamo_campos before update on public.reclamos for each row execute function private.fn_reclamo_campos();
create trigger auditoria after insert or update or delete on public.reclamos for each row execute function private.fn_auditoria();

alter table public.reclamos enable row level security;
revoke all on public.reclamos from anon;
grant select, update on public.reclamos to authenticated;
create policy reclamos_leer on public.reclamos for select to authenticated using ((select private.puede_leer()));
create policy reclamos_editar on public.reclamos for update to authenticated
  using ((select private.puede_editar())) with check ((select private.puede_editar()));

-- Secreto que debe enviar el formulario web
insert into private.config (clave, valor) values ('reclamos_secret', encode(extensions.gen_random_bytes(24), 'hex'))
  on conflict (clave) do nothing;

-- ---------------------------------------------------------------------
-- Registro de un reclamo (solo la Edge Function, con service_role).
-- p_datos: {marca, tipo, nombre, correo, telefono, tipo_documento, nro_documento,
--           domicilio, producto, monto, detalle, pedido}
-- Devuelve {codigo, fecha_limite, duplicado}
-- ---------------------------------------------------------------------
create or replace function public.registrar_reclamo(p_secreto text, p_datos jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_hoy    date := (now() at time zone 'America/Lima')::date;
  v_anio   smallint := extract(year from v_hoy);
  v_corr   int;
  v_codigo text;
  v_limite date;
  v_nombre text := nullif(left(btrim(p_datos ->> 'nombre'), 200), '');
  v_det    text := nullif(left(btrim(p_datos ->> 'detalle'), 5000), '');
  v_correo text := nullif(left(lower(btrim(p_datos ->> 'correo')), 200), '');
  v_tipo   text := case when lower(coalesce(p_datos ->> 'tipo', '')) like 'queja%' then 'queja' else 'reclamo' end;
  v_monto  numeric;
  v_prev   record;
begin
  if not exists (select 1 from private.config where clave = 'reclamos_secret' and valor = p_secreto) then
    raise exception 'Clave incorrecta' using errcode = '28000';
  end if;
  if v_nombre is null or v_det is null then
    raise exception 'Faltan el nombre o el detalle del reclamo' using errcode = '22023';
  end if;
  begin
    v_monto := nullif(regexp_replace(coalesce(p_datos ->> 'monto', ''), '[^0-9.]', '', 'g'), '')::numeric;
  exception when others then v_monto := null;
  end;

  -- Evita duplicados por doble envio del formulario (mismo correo y texto en 15 minutos)
  select codigo, fecha_limite into v_prev from public.reclamos
   where coalesce(correo, '') = coalesce(v_correo, '') and detalle = v_det and fecha > now() - interval '15 minutes'
   limit 1;
  if found then
    return jsonb_build_object('codigo', v_prev.codigo, 'fecha_limite', v_prev.fecha_limite, 'duplicado', true);
  end if;

  perform pg_advisory_xact_lock(hashtext('reclamos'), v_anio);
  select coalesce(max(correlativo), 0) + 1 into v_corr from public.reclamos where anio = v_anio;
  v_codigo := 'R-' || v_anio || '-' || lpad(v_corr::text, 6, '0');
  v_limite := private.sumar_dias_habiles(v_hoy, 15);

  insert into public.reclamos (codigo, anio, correlativo, marca, tipo, nombre, correo, telefono, tipo_documento,
    nro_documento, domicilio, producto, monto, detalle, pedido, origen, fecha_limite)
  values (v_codigo, v_anio, v_corr,
    coalesce(nullif(left(btrim(p_datos ->> 'marca'), 100), ''), 'Sin marca'),
    v_tipo, v_nombre, v_correo,
    nullif(left(btrim(p_datos ->> 'telefono'), 40), ''),
    nullif(left(btrim(p_datos ->> 'tipo_documento'), 20), ''),
    nullif(left(btrim(p_datos ->> 'nro_documento'), 20), ''),
    nullif(left(btrim(p_datos ->> 'domicilio'), 300), ''),
    nullif(left(btrim(p_datos ->> 'producto'), 300), ''),
    v_monto, v_det,
    nullif(left(btrim(p_datos ->> 'pedido'), 2000), ''),
    coalesce(nullif(left(p_datos ->> 'origen', 40), ''), 'web'),
    v_limite);

  return jsonb_build_object('codigo', v_codigo, 'fecha_limite', v_limite, 'duplicado', false);
end;
$$;
revoke execute on function public.registrar_reclamo(text, jsonb) from public, anon, authenticated;
grant execute on function public.registrar_reclamo(text, jsonb) to service_role;

-- Vista para el dashboard: dias habiles restantes y si vencio
create or replace view public.v_reclamos with (security_invoker = true) as
select r.*,
       (r.fecha at time zone 'America/Lima')::date as fecha_dia,
       case when r.estado = 'atendido' then r.fecha_respuesta <= r.fecha_limite
            else (now() at time zone 'America/Lima')::date <= r.fecha_limite end as en_plazo,
       case when r.estado = 'atendido' then null
            else (select count(*) from generate_series((now() at time zone 'America/Lima')::date + 1, r.fecha_limite, '1 day') d
                   where extract(isodow from d) < 6 and not private.es_feriado(d::date))::int
                 - case when (now() at time zone 'America/Lima')::date > r.fecha_limite
                        then (select count(*) from generate_series(r.fecha_limite + 1, (now() at time zone 'America/Lima')::date, '1 day') d
                               where extract(isodow from d) < 6 and not private.es_feriado(d::date))::int else 0 end
       end as dias_restantes
  from public.reclamos r;
grant select on public.v_reclamos to authenticated;
grant execute on function private.es_feriado(date) to authenticated;
