// Edge Function: importa desde TSI (reporte 9004 "Cubo de contabilidad") al dashboard.
// - Llamada manual: usuario con rol editor o admin (su JWT en Authorization).
// - Llamada automatica: pg_cron con el encabezado x-cron-secret.
// - Body opcional: { "simular": true } -> vista previa sin guardar.
// Requiere el secreto TSI_TOKEN (token del ERP) configurado en Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { parquetReadObjects } from 'npm:hyparquet@1';
import { compressors } from 'npm:hyparquet-compressors@1';

const TSI = 'https://sql.api.gtsi.pe';
const REPORTE = 9004;
const COLUMNAS = ['PERIODO', 'MES', 'CUENTA', 'DESCUENTA', 'DESCGANAPERDI', 'LIBRO', 'SALDO01', 'LAST_EXEC'];
const INGRESOS = new Set(['VENTAS NETAS (INGRESOS OPERACIONALES)', 'DESCUENTOS REBAJAS Y BON.CONCEDIDAS - TERCEROS']);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resp = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

type Fila = Record<string, unknown>;

function claimsDe(token: string) {
  let p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  while (p.length % 4) p += '=';
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p), (c) => c.charCodeAt(0))));
}

async function leerTSI(token: string): Promise<{ filas: Fila[]; formato: string }> {
  const h = { Authorization: `Bearer ${token}` };
  // 1) Parquet: liviano y permite leer solo las columnas necesarias
  try {
    const r = await fetch(`${TSI}/api/reports/last/${REPORTE}?format=parquet`, { headers: h });
    if (r.ok && !(r.headers.get('content-type') ?? '').includes('json')) {
      const buf = await r.arrayBuffer();
      const filas = await parquetReadObjects({ file: buf, columns: COLUMNAS, compressors }) as Fila[];
      if (filas.length) return { filas, formato: 'parquet' };
    } else if (r.status === 401 || r.status === 403) {
      throw new Error(`TSI rechazó el token (HTTP ${r.status}). Revise el secreto TSI_TOKEN.`);
    }
  } catch (e) {
    if (String(e).includes('TSI rechazó')) throw e;
    console.warn('Parquet no disponible, se usa JSON:', String(e));
  }
  // 2) JSON
  const r = await fetch(`${TSI}/api/reports/last/${REPORTE}?format=json`, { headers: h });
  if (!r.ok) throw new Error(`TSI respondió HTTP ${r.status} al pedir el reporte ${REPORTE}.`);
  const d = await r.json();
  const filas = Array.isArray(d) ? d : (d.list ?? d.data ?? d.object ?? []);
  return { filas, formato: 'json' };
}

function nombreCentro(cuenta: string, desc: unknown) {
  let t = String(desc ?? '').trim();
  if (!t || t.includes('�')) return `Cuenta ${cuenta}`;
  t = t.replace(/^GASTOS?\s+(ÁREA|AREA)\s+/i, '').replace(/^GASTOS?\s+/i, '');
  return t.toLowerCase().replace(/(^|\s|\/|-)\p{L}/gu, (m) => m.toUpperCase()).slice(0, 70);
}

function agregar(filas: Fila[]) {
  type P = { anio: number; mes: number; ingresos: number; costo_ventas: number; otros: number; asiento: boolean;
    gastos: Map<string, number>; nombres: Map<string, string> };
  const per = new Map<string, P>();
  let fecha: string | null = null;
  for (const r of filas) {
    const anio = Number(r.PERIODO), mes = Number(r.MES);
    if (!anio || !(mes >= 1 && mes <= 12)) continue;
    if (!fecha && r.LAST_EXEC) {
      const f = r.LAST_EXEC instanceof Date ? r.LAST_EXEC : new Date(String(r.LAST_EXEC).replace(' ', 'T'));
      fecha = isNaN(f.getTime()) ? null : f.toISOString();
    }
    const k = `${anio}-${mes}`;
    let p = per.get(k);
    if (!p) { p = { anio, mes, ingresos: 0, costo_ventas: 0, otros: 0, asiento: false, gastos: new Map(), nombres: new Map() }; per.set(k, p); }
    const s = Number(r.SALDO01) || 0;               // debe - haber, en soles
    const cuenta = String(r.CUENTA ?? '').trim();
    const pre = cuenta.slice(0, 2);
    const libro = String(r.LIBRO ?? '').trim();
    const g = r.DESCGANAPERDI ? String(r.DESCGANAPERDI) : null;
    if (libro === '79' && (pre === '95' || g === 'COSTO DE VENTAS')) p.asiento = true;
    // Regla del Excel: la cuenta 95 del libro 79 (costo de ventas de mercaderia) va a costo de ventas
    if (pre === '95' && libro === '79') { p.costo_ventas += s; continue; }
    if (pre === '92' || pre === '94' || pre === '95') {
      p.gastos.set(cuenta, (p.gastos.get(cuenta) ?? 0) + s);
      if (!p.nombres.has(cuenta)) p.nombres.set(cuenta, nombreCentro(cuenta, r.DESCUENTA));
      continue;
    }
    if (!g) continue;                                // cuentas de balance
    if (INGRESOS.has(g)) p.ingresos -= s;
    else if (g === 'COSTO DE VENTAS') p.costo_ventas += s;
    else p.otros -= s;                               // financieros, otros ingresos, diferencia de cambio
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const periodos = [...per.values()].sort((a, b) => a.anio - b.anio || a.mes - b.mes).map((p) => ({
    anio: p.anio, mes: p.mes,
    preliminar: !p.asiento,                          // sin asiento de costo de ventas = mes no cerrado en TSI
    ingresos: r2(p.ingresos), costo_ventas: r2(p.costo_ventas), otros: r2(p.otros),
    gastos: [...p.gastos.entries()].sort().map(([cuenta, v]) => ({
      cuenta, nombre: p.nombres.get(cuenta), grupo: cuenta.startsWith('95') ? 'VTA' : 'ADM', importe: r2(v),
    })),
  }));
  return { periodos, fecha };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return resp(405, { error: 'Use POST.' });

  const url = Deno.env.get('SUPABASE_URL')!;
  const srv = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const admin = createClient(url, srv, { auth: { persistSession: false } });
  const body = await req.json().catch(() => ({}));
  const simular = body?.simular === true;

  // ---- Quien llama
  let db = admin, origen: 'manual' | 'automatico' = 'automatico';
  const cron = req.headers.get('x-cron-secret');
  if (cron) {
    const { data: ok } = await admin.rpc('verificar_cron', { p_secreto: cron });
    if (!ok) return resp(401, { error: 'Secreto de tarea programada no válido.' });
  } else {
    const auth = req.headers.get('Authorization') ?? '';
    if (!auth.startsWith('Bearer ')) return resp(401, { error: 'Inicie sesión.' });
    db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: rol, error } = await db.rpc('mi_rol');
    if (error || !['editor', 'admin'].includes(String(rol))) return resp(403, { error: 'Solo editores y administradores pueden importar desde TSI.' });
    origen = 'manual';
  }

  // ---- Token y empresa
  const token = (Deno.env.get('TSI_TOKEN') ?? '').trim().replace(/^Bearer\s+/i, '');
  if (token.split('.').length !== 3) return resp(500, { error: 'Falta configurar el secreto TSI_TOKEN en Supabase.' });
  let ruc: string;
  try { ruc = String(claimsDe(token).ruc ?? ''); } catch { return resp(500, { error: 'El secreto TSI_TOKEN no es un token válido.' }); }
  const { data: emp } = await admin.from('empresas').select('id').eq('ruc', ruc).maybeSingle();
  if (!emp) return resp(400, { error: `No hay una empresa con RUC ${ruc} en el dashboard.` });

  // ---- Leer, agregar y aplicar
  try {
    const t0 = Date.now();
    const { filas, formato } = await leerTSI(token);
    if (!filas.length) throw new Error('TSI devolvió el reporte vacío.');
    const { periodos, fecha } = agregar(filas);
    const datos = { filas_tsi: filas.length, fecha_datos: fecha, formato, periodos };
    const { data, error } = await db.rpc('importar_tsi', { p_empresa_id: emp.id, p_datos: datos, p_origen: origen, p_simular: simular });
    if (error) throw new Error(error.message);
    return resp(200, { ...data, formato, segundos: Math.round((Date.now() - t0) / 100) / 10 });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (!simular) await db.rpc('registrar_error_tsi', { p_empresa_id: emp.id, p_origen: origen, p_mensaje: msg });
    return resp(502, { error: msg });
  }
});
