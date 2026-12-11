# Dashboard Premium Pharma

Dashboard de gastos por centro de costos y resultados mensuales, con datos en **Supabase** (PostgreSQL) y publicado como sitio estático en **Render**.

## Estructura

```
public/                 Sitio web (lo que publica Render)
  index.html
  css/styles.css
  js/config.js          URL y clave pública de Supabase
  js/app.js             Login, dashboard y administración de datos
supabase/migrations/    Esquema, seguridad y carga inicial (en orden)
render.yaml             Configuración del sitio estático en Render
```

## Base de datos

| Tabla | Contenido | Relaciones |
|---|---|---|
| `empresas` | Razón social, nombre corto, RUC | — |
| `periodos` | Año, mes, estado (abierto/cerrado), preliminar, nota | `empresa_id → empresas` (único por empresa+año+mes) |
| `grupos_gasto` | Administrativo (ADM), Venta (VTA) | — |
| `centros_costo` | Cuenta de 6 dígitos, nombre, activo | `empresa_id → empresas`, `grupo_id → grupos_gasto` |
| `gastos_centro` | Importe mensual por centro | `periodo_id → periodos`, `centro_costo_id → centros_costo` (único por periodo+centro) |
| `resultados_mensuales` | Ingresos, costo de ventas, otros ingresos/gastos, impuesto | `periodo_id → periodos` (1 a 1) |
| `perfiles` | Rol de cada usuario | `id → auth.users` |
| `auditoria` | Historial de altas, cambios y bajas con valores antes/después | — |

Vistas: `v_gastos_centro` y `v_resultados_mensuales`. Las utilidades no se guardan, se calculan:

- utilidad bruta = ingresos − costo de ventas
- utilidad operativa = utilidad bruta − gastos de los centros
- utilidad antes de impuestos = utilidad operativa + otros ingresos y gastos
- utilidad neta = utilidad antes de impuestos − impuesto

## Roles y controles

| Rol | Puede |
|---|---|
| Pendiente | Nada (cuenta recién creada) |
| Lector | Ver el dashboard |
| Editor | Además: registrar/editar/eliminar gastos y resultados de periodos abiertos; crear periodos |
| Administrador | Además: centros, empresas, usuarios, cerrar/reabrir/eliminar periodos, ver el historial |

Controles en la base de datos (aplican aunque se use la API directamente):

- Row Level Security en todas las tablas; los anónimos no ven nada.
- Un periodo cerrado no admite cambios en sus gastos ni resultados.
- Importes no negativos, cuenta de 6 dígitos, RUC de 11 dígitos, sin duplicados de periodo/centro.
- No se borra un centro, periodo o empresa con datos relacionados (el centro se desactiva).
- Un centro inactivo no acepta gastos nuevos; centro y periodo deben ser de la misma empresa.
- Siempre queda al menos un administrador; solo el administrador cambia roles.
- Cada cambio queda en `auditoria` con usuario, fecha y valores anterior y nuevo.

El **primer usuario** que se registra queda como administrador; los siguientes quedan pendientes hasta que el administrador les asigne un rol.

## Desarrollo local

```
python -m http.server 5173 --directory public
```

Abrir http://localhost:5173.

## Notas de los datos iniciales (2026)

Fuente: `ANALISIS HISTORICO PP.xlsx`, hoja Indicadores Mensuales, enero a octubre 2026.

- `otros_ingresos_gastos` = utilidad antes de impuestos del Excel − utilidad operativa, para reproducir el Excel al céntimo.
- Abril: en el Excel esa línea no cuadra con sus componentes (≈ S/ 600); se respeta la línea del Excel.
- Febrero: las cuentas de costo repiten las de enero; costo = ingresos − utilidad bruta.
- Octubre: preliminar.

## Importación desde TSI (ERP)

- Edge Function `importar-tsi` (`supabase/functions/importar-tsi`): lee el reporte 9004 "Cubo de contabilidad" de `https://sql.api.gtsi.pe` y llama a `public.importar_tsi(...)`.
- Reglas: ingresos = ventas netas + descuentos; costo de ventas = grupo COSTO DE VENTAS + cuenta 95 del libro 79; cuentas 92/94 → centros ADM y 95 → VTA (se crean solas si son nuevas); el resto de cuentas de resultados → otros ingresos y gastos. Se excluye el mes 0 (apertura). Un mes sin asiento de costo de ventas (libro 79) se marca preliminar.
- Los periodos cerrados nunca se modifican. El impuesto a la renta y las notas no se tocan.
- Botón "Actualizar desde TSI" (editor/admin) con vista previa, y tarea diaria `importar-tsi-diario` (pg_cron, 11:00 UTC = 6:00 a.m. Lima).
- Historial en la tabla `importaciones_tsi`; cada cambio además queda en `auditoria`.
- El token del ERP se guarda solo como secreto `TSI_TOKEN` de Supabase (nunca en el repositorio).

## Libro de Reclamaciones

- El formulario de taga.com.pe (Contact Form 7, formulario 781) envía cada reclamo desde el servidor de WordPress a la Edge Function `recibir-reclamo` (sin JWT; exige el encabezado `x-reclamos-secret`).
- La clave está en `private.config` (clave `reclamos_secret`). No se guarda en este repositorio; el fragmento PHP para WordPress se entrega aparte.
- `public.registrar_reclamo` (solo `service_role`) asigna el correlativo anual `R-AAAA-NNNNNN`, calcula el plazo de 15 días hábiles (sin sábados, domingos ni feriados fijos; los feriados móviles van en `private.feriados`) e ignora reenvíos idénticos en 15 minutos.
- `public.reclamos`: lectura con rol lector; editor y admin solo pueden cambiar estado, fecha y texto de respuesta y notas (trigger `fn_reclamo_campos`). Todo cambio queda en la auditoría.
- `public.v_reclamos` agrega `dias_restantes` y `en_plazo` para la sección "Libro de Reclamaciones" del dashboard.
