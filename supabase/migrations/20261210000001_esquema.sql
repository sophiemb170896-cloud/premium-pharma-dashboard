-- =====================================================================
-- Premium Pharma - Dashboard de gastos por centro de costos y resultados
-- Migracion 1: tipos, tablas, restricciones e indices
-- =====================================================================

create schema if not exists private;

create type public.rol_usuario as enum ('pendiente', 'lector', 'editor', 'admin');
create type public.estado_periodo as enum ('abierto', 'cerrado');

-- ---------------------------------------------------------------------
-- Empresas (permite varias razones sociales en la misma base)
-- ---------------------------------------------------------------------
create table public.empresas (
  id            bigint generated always as identity primary key,
  ruc           text unique check (ruc ~ '^[0-9]{11}$'),
  razon_social  text not null check (length(trim(razon_social)) between 2 and 200),
  nombre_corto  text not null unique check (length(trim(nombre_corto)) between 2 and 60),
  activo        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid references auth.users (id) on delete set null,
  updated_by    uuid references auth.users (id) on delete set null
);
comment on table public.empresas is 'Empresas cuyos resultados se registran.';

-- ---------------------------------------------------------------------
-- Periodos contables (anio + mes) por empresa
-- ---------------------------------------------------------------------
create table public.periodos (
  id          bigint generated always as identity primary key,
  empresa_id  bigint not null references public.empresas (id) on delete restrict,
  anio        smallint not null check (anio between 2000 and 2100),
  mes         smallint not null check (mes between 1 and 12),
  estado      public.estado_periodo not null default 'abierto',
  preliminar  boolean not null default false,
  nota        text check (length(nota) <= 500),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid references auth.users (id) on delete set null,
  updated_by  uuid references auth.users (id) on delete set null,
  constraint periodos_empresa_anio_mes_uk unique (empresa_id, anio, mes)
);
comment on table public.periodos is 'Meses contables. Un periodo cerrado no admite cambios en sus gastos ni resultados.';
comment on column public.periodos.preliminar is 'Cifras aun no definitivas (p. ej. octubre 2026).';

-- ---------------------------------------------------------------------
-- Grupos de gasto (Administrativo, Venta)
-- ---------------------------------------------------------------------
create table public.grupos_gasto (
  id          smallint generated always as identity primary key,
  codigo      text not null unique check (codigo ~ '^[A-Z]{2,10}$'),
  nombre      text not null unique check (length(trim(nombre)) between 2 and 60),
  orden       smallint not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid references auth.users (id) on delete set null,
  updated_by  uuid references auth.users (id) on delete set null
);
comment on table public.grupos_gasto is 'Clasificacion de los centros de costos en el estado de resultados.';

-- ---------------------------------------------------------------------
-- Centros de costos (cuenta contable de 6 digitos)
-- ---------------------------------------------------------------------
create table public.centros_costo (
  id          bigint generated always as identity primary key,
  empresa_id  bigint not null references public.empresas (id) on delete restrict,
  grupo_id    smallint not null references public.grupos_gasto (id) on delete restrict,
  cuenta      text not null check (cuenta ~ '^[0-9]{6}$'),
  nombre      text not null check (length(trim(nombre)) between 2 and 80),
  activo      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid references auth.users (id) on delete set null,
  updated_by  uuid references auth.users (id) on delete set null,
  constraint centros_costo_empresa_cuenta_uk unique (empresa_id, cuenta),
  constraint centros_costo_empresa_nombre_uk unique (empresa_id, nombre)
);
create index centros_costo_grupo_idx on public.centros_costo (grupo_id);
comment on table public.centros_costo is 'Centros de costos. No se borran si tienen gastos: se desactivan.';

-- ---------------------------------------------------------------------
-- Gasto mensual por centro de costos
-- ---------------------------------------------------------------------
create table public.gastos_centro (
  id               bigint generated always as identity primary key,
  periodo_id       bigint not null references public.periodos (id) on delete restrict,
  centro_costo_id  bigint not null references public.centros_costo (id) on delete restrict,
  importe          numeric(14, 2) not null check (importe >= 0),
  nota             text check (length(nota) <= 500),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  created_by       uuid references auth.users (id) on delete set null,
  updated_by       uuid references auth.users (id) on delete set null,
  constraint gastos_centro_periodo_centro_uk unique (periodo_id, centro_costo_id)
);
create index gastos_centro_centro_idx on public.gastos_centro (centro_costo_id);
comment on table public.gastos_centro is 'Gasto administrativo o de venta de un centro en un mes (S/). Una fila por centro y mes.';

-- ---------------------------------------------------------------------
-- Resultados mensuales de toda la empresa (1 a 1 con periodos)
-- Las utilidades NO se guardan: se calculan en la vista v_resultados_mensuales.
-- ---------------------------------------------------------------------
create table public.resultados_mensuales (
  periodo_id             bigint primary key references public.periodos (id) on delete restrict,
  ingresos               numeric(14, 2) not null check (ingresos >= 0),
  costo_ventas           numeric(14, 2) not null check (costo_ventas >= 0),
  otros_ingresos_gastos  numeric(14, 2) not null default 0,
  impuesto_renta         numeric(14, 2) not null default 0 check (impuesto_renta >= 0),
  nota                   text check (length(nota) <= 500),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  created_by             uuid references auth.users (id) on delete set null,
  updated_by             uuid references auth.users (id) on delete set null
);
comment on table public.resultados_mensuales is 'Ingresos y costo de ventas del mes, y el neto no operativo (financieros y otros).';
comment on column public.resultados_mensuales.otros_ingresos_gastos is 'Neto de ingresos y gastos financieros y otros no operativos. Negativo = gasto.';

-- ---------------------------------------------------------------------
-- Perfiles de usuario y rol
-- ---------------------------------------------------------------------
create table public.perfiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  nombre      text check (length(nombre) <= 120),
  rol         public.rol_usuario not null default 'pendiente',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users (id) on delete set null
);
comment on table public.perfiles is 'Rol de cada usuario. pendiente = sin acceso hasta que un administrador lo apruebe.';

-- ---------------------------------------------------------------------
-- Auditoria de cambios (solo la escriben los triggers)
-- ---------------------------------------------------------------------
create table public.auditoria (
  id             bigint generated always as identity primary key,
  tabla          text not null,
  registro_id    text not null,
  accion         text not null check (accion in ('INSERT', 'UPDATE', 'DELETE')),
  datos_antes    jsonb,
  datos_despues  jsonb,
  usuario_id     uuid,
  usuario_email  text,
  fecha          timestamptz not null default now()
);
create index auditoria_fecha_idx on public.auditoria (fecha desc);
create index auditoria_tabla_registro_idx on public.auditoria (tabla, registro_id);
comment on table public.auditoria is 'Historial de altas, cambios y bajas, con valor anterior y nuevo.';
