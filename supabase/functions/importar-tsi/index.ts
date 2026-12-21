// Edge Function: importa desde TSI al dashboard: contabilidad (9004), ventas (9001),
// cobranza (9002) y pagos (9006).
// - Llamada manual: usuario con rol editor o admin (su JWT en Authorization).
// - Llamada automatica: pg_cron con el encabezado x-cron-secret.
// - Body opcional: { "simular": true } -> vista previa sin guardar.
// Requiere el secreto TSI_TOKEN (token del ERP) configurado en Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { parquetReadObjects } from 'npm:hyparquet@1';
import { compressors } from 'npm:hyparquet-compressors@1';

const TSI = 'https://sql.api.gtsi.pe';
const COL_CONTA = ['PERIODO', 'MES', 'LIBRO', 'ASIENTO', 'CUENTA', 'DESCUENTA', 'DESCGANAPERDI', 'SALDO01', 'LAST_EXEC'];
const COL_VENTAS = ['PERIODO', 'IDMES', 'DESART', 'CLIENTE20', 'SIGNO', 'CANTID', 'VNTSOL', 'CSTSOL'];
const COL_CARTERA = ['FECHAEMISION', 'FECHAVENCIMIENTO', 'FECHACANCELACION', 'IMPORTESOL', 'SALDOSOL', 'LAST_EXEC'];
// Flujo de caja: clasificacion por la cuenta de contrapartida del asiento
const INVERSION = new Set(['30', '31', '32', '33', '34', '35']);
const FINANCIAMIENTO = new Set(['45', '47', '50', '52', '59']);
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

async function leerTSI(token: string, reporte: number, columnas: string[]): Promise<{ filas: Fila[]; formato: string }> {
  const h = { Authorization: `Bearer ${token}` };
  // 1) Parquet: liviano y permite leer solo las columnas necesarias
  try {
    const r = await fetch(`${TSI}/api/reports/last/${reporte}?format=parquet`, { headers: h });
    if (r.ok && !(r.headers.get('content-type') ?? '').includes('json')) {
      const buf = await r.arrayBuffer();
      const filas = await parquetReadObjects({ file: buf, columns: columnas, compressors }) as Fila[];
      if (filas.length) return { filas, formato: 'parquet' };
    } else if (r.status === 401 || r.status === 403) {
      throw new Error(`TSI rechazó el token (HTTP ${r.status}). Revise el secreto TSI_TOKEN.`);
    } else {
      await r.body?.cancel();
    }
  } catch (e) {
    if (String(e).includes('TSI rechazó')) throw e;
    console.warn(`Reporte ${reporte}: parquet no disponible, se usa JSON:`, String(e));
  }
  // 2) JSON
  const r = await fetch(`${TSI}/api/reports/last/${reporte}?format=json`, { headers: h });
  if (!r.ok) throw new Error(`TSI respondió HTTP ${r.status} al pedir el reporte ${reporte}.`);
  const d = await r.json();
  const todas: Fila[] = Array.isArray(d) ? d : (d.list ?? d.data ?? d.object ?? []);
  const filas = todas.map((x) => Object.fromEntries(columnas.map((c) => [c, x[c]])));
  return { filas, formato: 'json' };
}

function nombreCentro(cuenta: string, desc: unknown) {
  let t = String(desc ?? '').trim();
  if (!t || t.includes('�')) return `Cuenta ${cuenta}`;
  t = t.replace(/^GASTOS?\s+(ÁREA|AREA)\s+/i, '').replace(/^GASTOS?\s+/i, '');
  return t.toLowerCase().replace(/(^|\s|\/|-)\p{L}/gu, (m) => m.toUpperCase()).slice(0, 70);
}

const r2 = (v: number) => Math.round(v * 100) / 100;

// Ventas por producto y tipo de cliente (cubo 9001). VNTSOL y CSTSOL ya vienen con signo (notas de credito en negativo).
function agregarVentas(filas: Fila[]) {
  const m = new Map<string, { anio: number; mes: number; producto: string; tipo_cliente: string; cantidad: number; venta: number; costo: number }>();
  for (const r of filas) {
    const anio = Number(r.PERIODO), mes = Number(r.IDMES);
    if (!anio || !(mes >= 1 && mes <= 12)) continue;
    const producto = String(r.DESART ?? '').trim() || 'SIN PRODUCTO';
    const tipo = String(r.CLIENTE20 ?? '').trim();
    const tipo_cliente = !tipo || tipo.startsWith('ND') ? 'SIN TIPO' : tipo;
    const k = `${anio}|${mes}|${producto}|${tipo_cliente}`;
    const x = m.get(k) ?? { anio, mes, producto, tipo_cliente, cantidad: 0, venta: 0, costo: 0 };
    x.cantidad += (Number(r.CANTID) || 0) * (Number(r.SIGNO) || 1);
    x.venta += Number(r.VNTSOL) || 0;
    x.costo += Number(r.CSTSOL) || 0;
    m.set(k, x);
  }
  return [...m.values()].map((x) => ({ ...x, cantidad: r2(x.cantidad), venta: r2(x.venta), costo: r2(x.costo) }));
}

// Flujo de caja desde la cuenta 10: cada asiento que mueve caja se clasifica segun su contrapartida principal
function agregarFlujo(filas: Fila[]) {
  const asientos = new Map<string, Fila[]>();
  for (const r of filas) {
    const k = `${r.PERIODO}|${r.MES}|${r.LIBRO}|${r.ASIENTO}`;
    const l = asientos.get(k); if (l) l.push(r); else asientos.set(k, [r]);
  }
  const mov = new Map<string, number>();                       // variacion de caja por anio|mes (incluye mes 0 = apertura)
  const tipo = new Map<string, { operativo: number; inversion: number; financiamiento: number }>();
  for (const rs of asientos.values()) {
    const anio = Number(rs[0].PERIODO), mes = Number(rs[0].MES);
    let caja = 0;
    const contra = { operativo: 0, inversion: 0, financiamiento: 0 };
    for (const r of rs) {
      const c = String(r.CUENTA ?? '').trim(), s = Number(r.SALDO01) || 0;
      if (c.startsWith('10')) caja += s;
      else contra[INVERSION.has(c.slice(0, 2)) ? 'inversion' : FINANCIAMIENTO.has(c.slice(0, 2)) ? 'financiamiento' : 'operativo'] += Math.abs(s);
    }
    if (Math.abs(caja) < 0.005) continue;
    mov.set(`${anio}|${mes}`, (mov.get(`${anio}|${mes}`) ?? 0) + caja);
    if (mes < 1 || mes > 12) continue;
    const t = (Object.entries(contra).sort((a, b) => b[1] - a[1])[0][1] > 0
      ? Object.entries(contra).sort((a, b) => b[1] - a[1])[0][0] : 'operativo') as keyof typeof contra;
    const k = `${anio}|${mes}`;
    const x = tipo.get(k) ?? { operativo: 0, inversion: 0, financiamiento: 0 };
    x[t] += caja; tipo.set(k, x);
  }
  const anios = [...new Set([...mov.keys()].map((k) => Number(k.split('|')[0])))].sort();
  const out = [];
  for (const anio of anios) {
    let saldo = mov.get(`${anio}|0`) ?? 0;                     // asiento de apertura del anio
    for (let mes = 1; mes <= 12; mes++) {
      const x = tipo.get(`${anio}|${mes}`) ?? { operativo: 0, inversion: 0, financiamiento: 0 };
      const ini = saldo;
      saldo += mov.get(`${anio}|${mes}`) ?? 0;
      out.push({ anio, mes, saldo_inicial: r2(ini), operativo: r2(x.operativo), inversion: r2(x.inversion), financiamiento: r2(x.financiamiento) });
    }
  }
  return out;
}

// Saldo de cada cuenta 10 (caja y bancos) al cierre de cada mes
function agregarSaldos(filas: Fila[]) {
  const mov = new Map<string, number>(), nombres = new Map<string, string>(), anios = new Map<number, Set<string>>();
  for (const r of filas) {
    const c = String(r.CUENTA ?? '').trim();
    if (!c.startsWith('10')) continue;
    const anio = Number(r.PERIODO), k = `${anio}|${c}|${Number(r.MES)}`;
    mov.set(k, (mov.get(k) ?? 0) + (Number(r.SALDO01) || 0));
    nombres.set(c, String(r.DESCUENTA ?? c).trim());
    if (!anios.has(anio)) anios.set(anio, new Set());
    anios.get(anio)!.add(c);
  }
  const out = [];
  for (const [anio, cuentas] of anios) for (const cuenta of cuentas) {
    let saldo = mov.get(`${anio}|${cuenta}|0`) ?? 0;            // asiento de apertura
    for (let mes = 1; mes <= 12; mes++) {
      saldo += mov.get(`${anio}|${cuenta}|${mes}`) ?? 0;
      if (Math.abs(saldo) >= 0.005) out.push({ anio, mes, cuenta, nombre: nombres.get(cuenta), saldo: r2(saldo) });
    }
  }
  return out;
}

// Saldos al cierre de cada mes para los indicadores de gestion
// existencias: 20-28; por cobrar: 12 sin anticipos (122); por pagar: 42 sin anticipos (422), en positivo
function rubroGestion(c: string): 'existencias' | 'cxc' | 'cxp' | null {
  const p = c.slice(0, 2);
  if (p >= '20' && p <= '28') return 'existencias';
  if (p === '12' && !c.startsWith('122')) return 'cxc';
  if (p === '42' && !c.startsWith('422')) return 'cxp';
  return null;
}
function agregarGestion(filas: Fila[]) {
  const mov = new Map<string, number>(), anios = new Set<number>();
  for (const r of filas) {
    const k = rubroGestion(String(r.CUENTA ?? '').trim());
    if (!k) continue;
    const anio = Number(r.PERIODO), mes = Number(r.MES);
    if (!anio) continue;
    anios.add(anio);
    const c = `${anio}|${mes}|${k}`;
    mov.set(c, (mov.get(c) ?? 0) + (Number(r.SALDO01) || 0));
  }
  const out = [];
  for (const anio of [...anios].sort()) {
    const s = { existencias: 0, cxc: 0, cxp: 0 };
    for (let mes = 0; mes <= 12; mes++) {
      for (const k of Object.keys(s) as (keyof typeof s)[]) s[k] += mov.get(`${anio}|${mes}|${k}`) ?? 0;
      if (mes) out.push({ anio, mes, existencias: r2(s.existencias), cxc: r2(s.cxc), cxp: r2(-s.cxp) });
    }
  }
  return out;
}

function fechaDe(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const t = String(v).trim();
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const d = m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : new Date(t.slice(0, 10) + 'T00:00:00Z');
  return isNaN(d.getTime()) ? null : d;
}

// Antiguedad al cierre de cada mes: documentos emitidos hasta esa fecha y no cancelados a esa fecha
function agregarCartera(filas: Fila[], tipo: 'cobrar' | 'pagar', meses: { anio: number; mes: number }[]) {
  const corte = filas.map((r) => fechaDe(r.LAST_EXEC)).find((d) => d) ?? new Date();
  const docs = filas.map((r) => ({
    emi: fechaDe(r.FECHAEMISION), ven: fechaDe(r.FECHAVENCIMIENTO), can: fechaDe(r.FECHACANCELACION),
    imp: Number(r.IMPORTESOL) || 0, sal: Number(r.SALDOSOL) || 0,
  })).filter((d) => d.emi);
  const out = [];
  for (const { anio, mes } of meses) {
    let fin = new Date(Date.UTC(anio, mes, 0));
    if (fin > corte) fin = new Date(Date.UTC(corte.getUTCFullYear(), corte.getUTCMonth(), corte.getUTCDate()));
    if (fin < new Date(Date.UTC(anio, mes - 1, 1))) continue;
    const b = [0, 1, 2, 3, 4].map(() => ({ importe: 0, documentos: 0 }));
    for (const d of docs) {
      if (d.emi! > fin || (d.can && d.can <= fin)) continue;
      const imp = d.can ? d.imp : d.sal;                       // pendiente hoy: saldo actual; ya cancelado: importe total
      if (Math.abs(imp) < 0.005) continue;
      const dias = Math.round((fin.getTime() - (d.ven ?? d.emi!).getTime()) / 86400000);
      const k = dias <= 0 ? 0 : dias <= 30 ? 1 : dias <= 60 ? 2 : dias <= 90 ? 3 : 4;
      b[k].importe += imp; b[k].documentos += 1;
    }
    b.forEach((x, rango) => { if (x.documentos) out.push({ anio, mes, tipo, rango, importe: r2(x.importe), documentos: x.documentos }); });
  }
  return out;
}

function agregar(filas: Fila[]) {
  type P = { anio: number; mes: number; ingresos: number; costo_ventas: number; otros: number; depreciacion: number; asiento: boolean;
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
    if (!p) { p = { anio, mes, ingresos: 0, costo_ventas: 0, otros: 0, depreciacion: 0, asiento: false, gastos: new Map(), nombres: new Map() }; per.set(k, p); }
    const s = Number(r.SALDO01) || 0;               // debe - haber, en soles
    const cuenta = String(r.CUENTA ?? '').trim();
    const pre = cuenta.slice(0, 2);
    const libro = String(r.LIBRO ?? '').trim();
    const g = r.DESCGANAPERDI ? String(r.DESCGANAPERDI) : null;
    if (pre === '68') p.depreciacion += s;      // depreciacion y amortizacion (para el EBITDA)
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
  const periodos = [...per.values()].sort((a, b) => a.anio - b.anio || a.mes - b.mes).map((p) => ({
    anio: p.anio, mes: p.mes,
    preliminar: !p.asiento,                          // sin asiento de costo de ventas = mes no cerrado en TSI
    ingresos: r2(p.ingresos), costo_ventas: r2(p.costo_ventas), otros: r2(p.otros), depreciacion: r2(Math.max(p.depreciacion, 0)),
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
    const { filas, formato } = await leerTSI(token, 9004, COL_CONTA);
    if (!filas.length) throw new Error('TSI devolvió el reporte de contabilidad vacío.');
    const { periodos, fecha } = agregar(filas);
    const datos: Record<string, unknown> = { filas_tsi: filas.length, fecha_datos: fecha, formato, periodos, flujo: agregarFlujo(filas), saldos: agregarSaldos(filas), gestion: agregarGestion(filas) };
    const meses = periodos.map((p) => ({ anio: p.anio, mes: p.mes }));
    const avisos_tsi: string[] = [];
    // Reportes complementarios: si uno falla se conserva lo ya cargado y se avisa
    const extra: [number, string[], (f: Fila[]) => void][] = [
      [9001, COL_VENTAS, (f) => { datos.ventas = agregarVentas(f); }],
      [9002, COL_CARTERA, (f) => { datos.cartera = [...((datos.cartera as unknown[]) ?? []), ...agregarCartera(f, 'cobrar', meses)]; }],
      [9006, COL_CARTERA, (f) => { datos.cartera = [...((datos.cartera as unknown[]) ?? []), ...agregarCartera(f, 'pagar', meses)]; }],
    ];
    for (const [id, cols, fn] of extra) {
      try { fn((await leerTSI(token, id, cols)).filas); }
      catch (e) { avisos_tsi.push(`Reporte ${id}: ${String((e as Error)?.message ?? e)}`); }
    }
    if (avisos_tsi.some((a) => a.startsWith('Reporte 9002') || a.startsWith('Reporte 9006'))) delete datos.cartera;
    const { data, error } = await db.rpc('importar_tsi', { p_empresa_id: emp.id, p_datos: datos, p_origen: origen, p_simular: simular });
    if (error) throw new Error(error.message);
    return resp(200, { ...data, formato, avisos_tsi, segundos: Math.round((Date.now() - t0) / 100) / 10 });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (!simular) await db.rpc('registrar_error_tsi', { p_empresa_id: emp.id, p_origen: origen, p_mensaje: msg });
    return resp(502, { error: msg });
  }
});
