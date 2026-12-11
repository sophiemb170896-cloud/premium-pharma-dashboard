'use strict';
/* =====================================================================
   Dashboard Premium Pharma - conectado a Supabase
   Roles: pendiente (sin acceso) < lector < editor < admin
   Toda la seguridad real esta en la base (RLS + triggers); la interfaz
   solo oculta lo que el usuario no puede hacer.
   ===================================================================== */

const sb = window.supabase.createClient(PP_CONFIG.supabaseUrl, PP_CONFIG.supabaseKey);

const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Set', 'Oct', 'Nov', 'Dic'];
const MESES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
const NIVEL = {pendiente: 0, lector: 1, editor: 2, admin: 3};
const ROL_TXT = {pendiente: 'Pendiente', lector: 'Lector', editor: 'Editor', admin: 'Administrador'};
const TABLA_TXT = {gastos_centro: 'Gastos por centro', resultados_mensuales: 'Resultados mensuales', periodos: 'Periodos',
  centros_costo: 'Centros de costos', empresas: 'Empresas', perfiles: 'Usuarios', grupos_gasto: 'Grupos de gasto'};
const ACCION_TXT = {INSERT: 'Alta', UPDATE: 'Cambio', DELETE: 'Baja'};

const st = {user: null, rol: null, empresas: [], grupos: [], centros: [], periodos: [], gastos: [], resultados: [],
  empresaId: null, anio: null, tab: 'dash', sub: 'tsi'};
const sel = {meses: new Set(), centros: new Set()};

/* ---------------------------- utilidades ---------------------------- */
const $ = id => document.getElementById(id);
const num = v => Math.round(v).toLocaleString('en-US');
const num2 = v => Number(v).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const soles = v => 'S/ ' + num(v);
const pct = v => (v * 100).toFixed(1) + '%';
const corto = v => Math.abs(v) >= 1000 ? Math.round(v / 1000) + 'k' : String(Math.round(v));
const suma = (a, f) => a.reduce((s, r) => s + Number(f(r) || 0), 0);
const nivel = () => NIVEL[st.rol] || 0;
const esAdmin = () => st.rol === 'admin';
const nombrePeriodo = p => MESES[p.mes - 1] + ' ' + p.anio;
const empresa = () => st.empresas.find(e => e.id === st.empresaId);
const fecha = t => new Date(t).toLocaleString('es-PE', {dateStyle: 'short', timeStyle: 'short'});

function el(tag, attrs = {}, ...hijos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  hijos.flat().forEach(h => { if (h !== null && h !== undefined) e.append(h instanceof Node ? h : String(h)); });
  return e;
}

let tToast;
function toast(msg, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (error ? ' error' : '');
  t.hidden = false;
  clearTimeout(tToast);
  tToast = setTimeout(() => { t.hidden = true; }, error ? 7000 : 3500);
}

function traducirError(e) {
  if (!e) return 'Error desconocido.';
  const m = (e.message || '') + ' ' + (e.details || '');
  if (e.code === 'P0001') return e.message;
  if (e.code === '23505') {
    if (m.includes('periodos_empresa_anio_mes_uk')) return 'Ese periodo ya existe para la empresa.';
    if (m.includes('centros_costo_empresa_cuenta_uk')) return 'Ya existe un centro de costos con esa cuenta.';
    if (m.includes('centros_costo_empresa_nombre_uk')) return 'Ya existe un centro de costos con ese nombre.';
    if (m.includes('gastos_centro_periodo_centro_uk')) return 'Ese centro ya tiene un gasto registrado en el periodo.';
    if (m.includes('resultados_mensuales_pkey')) return 'Ese periodo ya tiene resultados registrados.';
    if (m.includes('empresas_nombre_corto')) return 'Ya existe una empresa con ese nombre corto.';
    if (m.includes('empresas_ruc')) return 'Ya existe una empresa con ese RUC.';
    return 'Ya existe un registro con esos datos.';
  }
  if (e.code === '23503') {
    if (m.includes('centros_costo')) return 'No se puede eliminar: el centro de costos tiene gastos registrados. Desactívelo en su lugar.';
    if (m.includes('periodos')) return 'No se puede eliminar: el periodo tiene gastos o resultados. Elimínelos primero.';
    return 'No se puede eliminar: tiene registros relacionados.';
  }
  if (e.code === '23514') return 'Valor no válido. Revise que los importes no sean negativos y el formato de cuenta (6 dígitos) o RUC (11 dígitos).';
  if (e.code === '42501' || /row-level security|permission denied/i.test(m)) return 'No tiene permiso para esta acción.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No se pudo conectar con la base de datos. Revise su conexión.';
  if (/Invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos.';
  if (/Email not confirmed/i.test(m)) return 'Debe confirmar su correo antes de ingresar (revise su bandeja de entrada).';
  if (/User already registered/i.test(m)) return 'Ya existe una cuenta con ese correo.';
  if (/rate limit/i.test(m)) return 'Demasiados intentos. Espere unos minutos e intente de nuevo.';
  return e.message || 'Error inesperado.';
}

// Ejecuta una consulta; muestra el error traducido y devuelve null si falla.
async function db(consulta, okMsg) {
  const {data, error} = await consulta;
  if (error) { toast(traducirError(error), true); return null; }
  if (okMsg) toast(okMsg);
  return data ?? [];
}

// Para update/delete: el RLS no da error, solo no afecta filas.
async function dbCambio(consulta, okMsg) {
  const data = await db(consulta);
  if (data === null) return false;
  if (!data.length) { toast('No se aplicó el cambio: no tiene permiso o el registro ya no existe.', true); return false; }
  if (okMsg) toast(okMsg);
  return true;
}

// Convierte texto a importe con 2 decimales; null si no es valido
function leerImporte(txt, {negativo = false} = {}) {
  const t = String(txt).trim().replace(/,/g, '');
  const re = negativo ? /^-?\d{1,12}(\.\d{1,2})?$/ : /^\d{1,12}(\.\d{1,2})?$/;
  return re.test(t) ? Number(t) : null;
}

/* ============================== ACCESO ============================== */
function mostrarLogin(form, msg = '', tipo = '') {
  $('v_app').hidden = true;
  $('v_pendiente').hidden = true;
  $('v_login').hidden = false;
  ['f_login', 'f_registro', 'f_olvido', 'f_nueva_clave'].forEach(f => { $(f).hidden = f !== form; });
  $('msg_login').textContent = msg;
  $('msg_login').className = 'msg' + (tipo ? ' ' + tipo : '');
}
const msgLogin = (txt, tipo = 'error') => { $('msg_login').textContent = txt; $('msg_login').className = 'msg ' + tipo; };

document.querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => mostrarLogin(b.dataset.ir)));
document.querySelectorAll('[data-salir]').forEach(b => b.addEventListener('click', async () => {
  await sb.auth.signOut();
  st.user = null; st.rol = null;
  mostrarLogin('f_login', 'Sesión cerrada.', 'ok');
}));

async function conBoton(form, fn) {
  const b = form.querySelector('button[type=submit]');
  b.disabled = true;
  try { await fn(); } finally { b.disabled = false; }
}

$('f_login').addEventListener('submit', ev => {
  ev.preventDefault();
  const f = ev.target;
  conBoton(f, async () => {
    const {data, error} = await sb.auth.signInWithPassword({email: f.email.value.trim(), password: f.password.value});
    if (error) return msgLogin(traducirError(error));
    f.reset();
    await entrar(data.user);
  });
});

$('f_registro').addEventListener('submit', ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.password.value !== f.password2.value) return msgLogin('Las contraseñas no coinciden.');
  if (f.password.value.length < 8) return msgLogin('La contraseña debe tener al menos 8 caracteres.');
  conBoton(f, async () => {
    const {data, error} = await sb.auth.signUp({
      email: f.email.value.trim(), password: f.password.value,
      options: {data: {nombre: f.nombre.value.trim()}, emailRedirectTo: location.origin + location.pathname}
    });
    if (error) return msgLogin(traducirError(error));
    f.reset();
    if (data.session) return entrar(data.user);
    mostrarLogin('f_login', 'Cuenta creada. Revise su correo y confirme la dirección; luego ingrese aquí.', 'ok');
  });
});

$('f_olvido').addEventListener('submit', ev => {
  ev.preventDefault();
  const f = ev.target;
  conBoton(f, async () => {
    const {error} = await sb.auth.resetPasswordForEmail(f.email.value.trim(), {redirectTo: location.origin + location.pathname});
    if (error) return msgLogin(traducirError(error));
    mostrarLogin('f_login', 'Si el correo está registrado, le llegará un enlace para cambiar la contraseña.', 'ok');
  });
});

$('f_nueva_clave').addEventListener('submit', ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.password.value !== f.password2.value) return msgLogin('Las contraseñas no coinciden.');
  conBoton(f, async () => {
    const {data, error} = await sb.auth.updateUser({password: f.password.value});
    if (error) return msgLogin(traducirError(error));
    f.reset();
    history.replaceState(null, '', location.pathname);
    toast('Contraseña actualizada.');
    await entrar(data.user);
  });
});

async function entrar(user) {
  st.user = user;
  const {data: rol, error} = await sb.rpc('mi_rol');
  if (error) return mostrarLogin('f_login', traducirError(error), 'error');
  st.rol = rol || 'pendiente';
  if (st.rol === 'pendiente') {
    $('v_login').hidden = true;
    $('v_app').hidden = true;
    $('pend_email').textContent = user.email;
    $('v_pendiente').hidden = false;
    return;
  }
  $('v_login').hidden = true;
  $('v_pendiente').hidden = true;
  $('v_app').hidden = false;
  $('u_email').textContent = user.email;
  $('u_rol').textContent = ROL_TXT[st.rol];
  document.querySelectorAll('[data-min]').forEach(b => { b.hidden = nivel() < NIVEL[b.dataset.min]; });
  await recargarTodo();
  irTab('dash');
}

/* ============================== DATOS =============================== */
async function cargarCatalogos() {
  const [emp, gr, cc, per] = await Promise.all([
    db(sb.from('empresas').select('*').order('nombre_corto')),
    db(sb.from('grupos_gasto').select('*').order('orden')),
    db(sb.from('centros_costo').select('*').order('cuenta')),
    db(sb.from('periodos').select('*').order('anio').order('mes'))
  ]);
  if ([emp, gr, cc, per].includes(null)) return false;
  st.empresas = emp; st.grupos = gr; st.centros = cc; st.periodos = per;
  const activas = st.empresas.filter(e => e.activo);
  if (!st.empresas.some(e => e.id === st.empresaId)) st.empresaId = (activas[0] || st.empresas[0] || {}).id ?? null;
  const anios = aniosEmpresa();
  if (!anios.includes(st.anio)) st.anio = anios[anios.length - 1];
  return true;
}

function aniosEmpresa() {
  const a = [...new Set(st.periodos.filter(p => p.empresa_id === st.empresaId).map(p => p.anio))].sort((x, y) => x - y);
  return a.length ? a : [new Date().getFullYear()];
}

async function cargarDatos() {
  if (st.empresaId === null) { st.gastos = []; st.resultados = []; return true; }
  const [g, r] = await Promise.all([
    db(sb.from('v_gastos_centro').select('*').eq('empresa_id', st.empresaId).eq('anio', st.anio)),
    db(sb.from('v_resultados_mensuales').select('*').eq('empresa_id', st.empresaId).order('anio').order('mes'))
  ]);
  if (g === null || r === null) return false;
  st.gastos = g; st.resultados = r;
  return true;
}

async function recargarTodo() {
  $('aviso').hidden = true;
  if (!(await cargarCatalogos()) || !(await cargarDatos())) {
    $('aviso').textContent = 'No se pudieron cargar los datos. Recargue la página o vuelva a ingresar.';
    $('aviso').hidden = false;
    return;
  }
  llenarSelectores();
  construirChips();
  pintar();
  if (st.tab !== 'dash') renderTab();
}

/* ============================ NAVEGACION ============================ */
function irTab(tab) {
  st.tab = tab;
  document.querySelectorAll('#tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  ['dash', 'admin', 'usuarios', 'auditoria'].forEach(t => { $('t_' + t).hidden = t !== tab; });
  renderTab();
}
function renderTab() {
  if (st.tab === 'dash') pintar();
  else if (st.tab === 'admin') irSub(st.sub);
  else if (st.tab === 'usuarios') renderUsuarios();
  else if (st.tab === 'auditoria') renderAuditoria();
}
document.querySelectorAll('#tabs [data-tab]').forEach(b => b.addEventListener('click', () => {
  if (st.tab === 'admin' && st.sub === 'gastos' && hayCambiosGastos() && !confirm('Hay cambios de gastos sin guardar. ¿Salir sin guardar?')) return;
  irTab(b.dataset.tab);
}));

function irSub(sub) {
  if (sub !== st.sub && st.sub === 'gastos' && hayCambiosGastos() && !confirm('Hay cambios de gastos sin guardar. ¿Salir sin guardar?')) return;
  st.sub = sub;
  document.querySelectorAll('#subtabs [data-sub]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.sub === sub)));
  ['tsi', 'gastos', 'resultados', 'periodos', 'centros', 'empresas'].forEach(s => { $('s_' + s).hidden = s !== sub; });
  ({tsi: renderTsi, gastos: renderGastos, resultados: renderResultados, periodos: renderPeriodos, centros: renderCentros, empresas: renderEmpresas})[sub]();
}
document.querySelectorAll('#subtabs [data-sub]').forEach(b => b.addEventListener('click', () => irSub(b.dataset.sub)));

/* ============================ DASHBOARD ============================= */
function llenarSelectores() {
  const se = $('sel_empresa');
  se.replaceChildren(...st.empresas.filter(e => e.activo || e.id === st.empresaId).map(e => el('option', {value: e.id, text: e.nombre_corto})));
  se.value = st.empresaId ?? '';
  se.hidden = st.empresas.filter(e => e.activo).length < 2;
  const sa = $('sel_anio');
  sa.replaceChildren(...aniosEmpresa().map(a => el('option', {value: a, text: a})));
  sa.value = st.anio;
}
$('sel_empresa').addEventListener('change', async e => {
  st.empresaId = Number(e.target.value);
  st.anio = null;
  sel.meses.clear(); sel.centros.clear();
  await recargarTodo();
});
$('sel_anio').addEventListener('change', async e => {
  st.anio = Number(e.target.value);
  sel.meses.clear();
  await cargarDatos();
  construirChips();
  pintar();
});

const mesesAnio = () => st.periodos.filter(p => p.empresa_id === st.empresaId && p.anio === st.anio).map(p => p.mes).sort((a, b) => a - b);
const centrosDash = () => st.centros.filter(c => c.empresa_id === st.empresaId && (c.activo || st.gastos.some(g => g.centro_costo_id === c.id)));
const grupoDe = c => st.grupos.find(g => g.id === c.grupo_id) || {};

function construirChips() {
  const meses = mesesAnio();
  [...sel.meses].forEach(m => { if (!meses.includes(m)) sel.meses.delete(m); });
  const cm = $('chips_meses');
  cm.replaceChildren(el('span', {class: 'lab', text: 'Meses (puede marcar varios)'}));
  cm.append(el('button', {type: 'button', class: 'chip', 'data-mes': 'all', text: 'Todos', onclick: () => { sel.meses.clear(); pintar(); }}));
  ['I', 'II', 'III', 'IV'].forEach((q, i) => {
    const l = [i * 3 + 1, i * 3 + 2, i * 3 + 3];
    if (l.every(m => meses.includes(m)))
      cm.append(el('button', {type: 'button', class: 'chip', 'data-trim': l.join(','), text: q + ' Trim', onclick: () => { sel.meses = new Set(l); pintar(); }}));
  });
  cm.append(el('span', {class: 'sep'}));
  meses.forEach(m => cm.append(el('button', {type: 'button', class: 'chip', 'data-mes': m, text: MESES[m - 1],
    onclick: () => alternar(sel.meses, m, meses.length)})));

  const centros = centrosDash();
  [...sel.centros].forEach(c => { if (!centros.some(x => x.cuenta === c)) sel.centros.delete(c); });
  const cc = $('chips_centros');
  cc.replaceChildren(el('span', {class: 'lab', text: 'Centro de costos (puede marcar varios)'}));
  cc.append(el('button', {type: 'button', class: 'chip', 'data-centro': 'all', text: 'Todos', onclick: () => { sel.centros.clear(); pintar(); }}));
  st.grupos.forEach(g => {
    const l = centros.filter(c => c.grupo_id === g.id).map(c => c.cuenta);
    if (!l.length) return;
    const txt = g.codigo === 'ADM' ? 'Solo administrativos' : g.codigo === 'VTA' ? 'Solo venta' : 'Solo ' + g.nombre.toLowerCase();
    cc.append(el('button', {type: 'button', class: 'chip', 'data-grupo': l.join(','), text: txt, onclick: () => { sel.centros = new Set(l); pintar(); }}));
  });
  cc.append(el('span', {class: 'sep'}));
  centros.forEach(c => cc.append(el('button', {type: 'button', class: 'chip', 'data-centro': c.cuenta, text: c.nombre,
    title: c.cuenta + (c.activo ? '' : ' (inactivo)'), onclick: () => alternar(sel.centros, c.cuenta, centros.length)})));
}

function alternar(conjunto, v, total) {
  conjunto.has(v) ? conjunto.delete(v) : conjunto.add(v);
  if (conjunto.size === total) conjunto.clear();
  pintar();
}

const enMes = r => !sel.meses.size || sel.meses.has(Number(r.mes_n));
const enCentro = r => !sel.centros.size || sel.centros.has(r.cuenta);

// Adapta los datos de la base al formato que usan los graficos
function datosAnio() {
  const res = st.resultados.filter(r => r.anio === st.anio);
  const PYG = mesesAnio().map(m => {
    const r = res.find(x => x.mes === m);
    return {mes_n: m, mes: MESES[m - 1], tiene: Boolean(r), ingresos: r ? Number(r.ingresos) : 0,
      utilidad_bruta: r ? Number(r.utilidad_bruta) : 0, utilidad_operativa: r ? Number(r.utilidad_operativa) : 0,
      utilidad_neta: r ? Number(r.utilidad_antes_impuestos) : 0};
  });
  const GASTOS = st.gastos.map(g => ({mes_n: g.mes, cuenta: g.cuenta, centro: g.centro, grupo: g.grupo,
    venta: g.grupo_codigo === 'VTA', importe: Number(g.importe)}));
  return {PYG, GASTOS};
}

function periodoTexto(PYG) {
  const m = [...sel.meses].sort((a, b) => a - b);
  const todos = PYG.map(r => r.mes_n);
  const nom = i => MESES_L[i - 1];
  const l = m.length ? m : todos;
  if (!l.length) return 'sin periodos';
  if (l.length === 1) return nom(l[0]);
  if (l[l.length - 1] - l[0] === l.length - 1) return nom(l[0]) + ' a ' + nom(l[l.length - 1]);
  return l.map(nom).join(', ');
}

function porCentro(GASTOS) {
  const mapa = new Map();
  centrosDash().forEach(c => mapa.set(c.cuenta, {cuenta: c.cuenta, centro: c.nombre, grupo: grupoDe(c).nombre,
    venta: grupoDe(c).codigo === 'VTA', importe: 0, activo: enCentro(c)}));
  GASTOS.filter(enMes).forEach(r => { if (mapa.has(r.cuenta)) mapa.get(r.cuenta).importe += r.importe; });
  return [...mapa.values()].sort((a, b) => b.importe - a.importe);
}

function porMes(PYG, GASTOS) {
  return PYG.filter(enMes).map(r => {
    const g = GASTOS.filter(x => x.mes_n === r.mes_n && enCentro(x));
    const admin = suma(g.filter(x => !x.venta), x => x.importe);
    const venta = suma(g.filter(x => x.venta), x => x.importe);
    return {mes: r.mes, admin, venta, gasto: admin + venta, ingresos: r.ingresos, uo: r.utilidad_operativa};
  });
}

function nodo(tag, attrs, padre, texto) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
  if (texto !== undefined) e.textContent = texto;
  padre.appendChild(e);
  return e;
}

function lienzo(id, alto, etiqueta) {
  const caja = $(id);
  caja.replaceChildren();
  const w = Math.max(280, caja.clientWidth);
  const svg = nodo('svg', {width: w, height: alto, role: 'img', 'aria-label': etiqueta}, caja);
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  caja.appendChild(tip);
  const ayuda = (g, texto) => {
    const mostrar = ev => {
      tip.hidden = false;
      tip.textContent = texto;
      const r = caja.getBoundingClientRect();
      tip.style.left = Math.max(0, Math.min(ev.clientX - r.left + 12, w - tip.offsetWidth - 4)) + 'px';
      tip.style.top = Math.max(0, ev.clientY - r.top - 30) + 'px';
    };
    g.addEventListener('pointermove', mostrar);
    g.addEventListener('pointerdown', mostrar);
    g.addEventListener('pointerleave', () => { tip.hidden = true; });
  };
  return {svg, w, ayuda};
}

function marcas(min, max, n) {
  const bruto = (max - min) / n || 1;
  const base = Math.pow(10, Math.floor(Math.log10(bruto)));
  const paso = [1, 2, 5, 10].map(k => k * base).find(p => p >= bruto);
  const lo = Math.floor(min / paso) * paso, hi = Math.ceil(max / paso) * paso;
  const t = [];
  for (let v = lo; v <= hi + paso / 2; v += paso) t.push(v);
  return t;
}

function ejes(svg, w, h, min, max, ml, mt, mb) {
  const t = marcas(min, max, 4);
  const lo = t[0], hi = t[t.length - 1];
  const y = v => (h - mb) - (v - lo) / (hi - lo || 1) * (h - mb - mt);
  t.forEach(v => {
    nodo('line', {x1: ml, x2: w, y1: y(v), y2: y(v), stroke: v === 0 ? '#b9cbc9' : '#e3ecef'}, svg);
    nodo('text', {x: ml - 6, y: y(v) + 4, 'text-anchor': 'end'}, svg, corto(v));
  });
  return y;
}

function sinDatos(id, alto) {
  const {svg, w} = lienzo(id, alto, 'Sin datos');
  nodo('text', {x: w / 2, y: alto / 2, 'text-anchor': 'middle'}, svg, 'Sin datos para la selección');
}

function graficoGasto(d) {
  const h = 270, ml = 44, mt = 18, mb = 22;
  if (!d.length) return sinDatos('g_mes', h);
  const {svg, w, ayuda} = lienzo('g_mes', h, 'Gasto administrativo y de venta por mes');
  const y = ejes(svg, w, h, 0, Math.max(...d.map(r => r.gasto), 1), ml, mt, mb);
  const paso = (w - ml - 4) / d.length, ancho = Math.min(paso * 0.72, 90);
  d.forEach((r, i) => {
    const x = ml + i * paso + (paso - ancho) / 2;
    const g = nodo('g', {}, svg);
    nodo('rect', {x, width: ancho, y: y(r.admin), height: y(0) - y(r.admin), fill: '#8ed4e3'}, g);
    nodo('rect', {x, width: ancho, y: y(r.gasto), height: y(r.admin) - y(r.gasto), fill: '#1f7cb7'}, g);
    if (ancho > 26) nodo('text', {x: x + ancho / 2, y: y(r.gasto) - 4, 'text-anchor': 'middle'}, g, corto(r.gasto));
    nodo('text', {x: x + ancho / 2, y: h - 6, 'text-anchor': 'middle'}, g, r.mes);
    nodo('rect', {x, width: ancho, y: mt, height: h - mb - mt, fill: 'transparent'}, g);
    ayuda(g, r.mes + '\nAdministrativos: ' + soles(r.admin) + '\nVenta: ' + soles(r.venta) + '\nTotal: ' + soles(r.gasto));
  });
}

function graficoCentros(d) {
  if (!d.length) return sinDatos('g_centro', 120);
  const {svg, w, ayuda} = lienzo('g_centro', d.length * 31 + 6, 'Gasto por centro de costos, de mayor a menor');
  const ml = Math.min(140, w * 0.38), mr = 62;
  const max = Math.max(...d.map(r => r.importe), 1);
  const total = suma(d.filter(r => r.activo), r => r.importe);
  d.forEach((r, i) => {
    const g = nodo('g', {transform: 'translate(0,' + (i * 31 + 3) + ')', style: 'cursor:pointer;opacity:' + (r.activo ? 1 : 0.35)}, svg);
    const largo = r.importe / max * (w - ml - mr);
    nodo('rect', {width: w, height: 29, fill: 'transparent'}, g);
    nodo('text', {x: ml - 8, y: 18, 'text-anchor': 'end'}, g, w < 380 && r.centro.length > 16 ? r.centro.slice(0, 15) + '…' : r.centro);
    nodo('rect', {x: ml, y: 5, height: 19, rx: 3, width: Math.max(r.importe > 0 ? 2 : 0, largo), fill: r.venta ? '#1f7cb7' : '#8ed4e3'}, g);
    nodo('text', {x: ml + largo + 6, y: 18}, g, num(r.importe));
    ayuda(g, r.centro + ' (' + r.grupo + ')\n' + soles(r.importe) + (r.activo && total ? '\n' + pct(r.importe / total) + ' del gasto elegido' : ''));
    g.addEventListener('click', () => {
      const solo = sel.centros.size === 1 && sel.centros.has(r.cuenta);
      sel.centros = new Set(solo ? [] : [r.cuenta]);
      pintar();
    });
  });
}

function graficoResultado(d) {
  const h = 270, ml = 44, mt = 18, mb = 22;
  if (!d.length) return sinDatos('g_res', h);
  const {svg, w, ayuda} = lienzo('g_res', h, 'Ingresos y utilidad operativa por mes');
  const y = ejes(svg, w, h, Math.min(0, ...d.map(r => r.uo)), Math.max(...d.map(r => r.ingresos), 1), ml, mt, mb);
  const paso = (w - ml - 4) / d.length, ancho = Math.min(paso * 0.76, 150), mitad = ancho / 2;
  d.forEach((r, i) => {
    const x = ml + i * paso + (paso - ancho) / 2;
    const g = nodo('g', {}, svg);
    nodo('rect', {x, width: mitad - 1, y: y(r.ingresos), height: y(0) - y(r.ingresos), fill: '#0d3a56'}, g);
    nodo('rect', {x: x + mitad + 1, width: mitad - 1, y: y(Math.max(0, r.uo)), height: Math.abs(y(r.uo) - y(0)), fill: r.uo < 0 ? '#bd2f2a' : '#26a1c2'}, g);
    if (ancho > 52) {
      nodo('text', {x: x + mitad / 2, y: y(r.ingresos) - 4, 'text-anchor': 'middle'}, g, corto(r.ingresos));
      nodo('text', {x: x + mitad * 1.5, y: y(Math.max(0, r.uo)) - 4, 'text-anchor': 'middle'}, g, corto(r.uo));
    }
    nodo('text', {x: x + mitad, y: h - 6, 'text-anchor': 'middle'}, g, r.mes);
    nodo('rect', {x, width: ancho, y: mt, height: h - mb - mt, fill: 'transparent'}, g);
    ayuda(g, r.mes + '\nIngresos: ' + soles(r.ingresos) + '\nUtilidad operativa: ' + soles(r.uo) + '\nMargen: ' + pct(r.ingresos ? r.uo / r.ingresos : 0));
  });
}

function tablaMatriz(PYG, GASTOS) {
  const t = $('matriz');
  t.replaceChildren();
  const m = PYG.filter(enMes).map(r => r.mes_n);
  const filas = GASTOS.filter(r => enMes(r) && enCentro(r));
  const cab = t.createTHead().insertRow();
  ['Centro de costos', ...m.map(i => MESES[i - 1]), 'Total'].forEach(x => cab.appendChild(el('th', {text: x})));
  const cuerpo = t.createTBody();
  const fila = (nombre, datos, clase) => {
    const tr = cuerpo.insertRow();
    if (clase) tr.className = clase;
    tr.insertCell().textContent = nombre;
    m.forEach(i => { tr.insertCell().textContent = num(suma(datos.filter(r => r.mes_n === i), r => r.importe)); });
    tr.insertCell().textContent = num(suma(datos, r => r.importe));
  };
  porCentro(GASTOS).filter(c => c.activo).forEach(c => fila(c.centro, filas.filter(r => r.cuenta === c.cuenta)));
  fila('Total', filas, 'total');
}

function pintar() {
  if (st.tab !== 'dash') return;
  const {PYG, GASTOS} = datosAnio();
  const meses = PYG.filter(enMes);
  const ing = suma(meses, r => r.ingresos), ub = suma(meses, r => r.utilidad_bruta);
  const uo = suma(meses, r => r.utilidad_operativa), un = suma(meses, r => r.utilidad_neta);
  const gasto = suma(GASTOS.filter(r => enMes(r) && enCentro(r)), r => r.importe);
  const r = v => ing ? v / ing : 0;
  $('k_gasto').textContent = soles(gasto);
  $('k_pct').textContent = pct(r(gasto));
  $('k_ing').textContent = soles(ing);
  $('k_ub').textContent = soles(ub);
  $('k_mb').textContent = pct(r(ub));
  $('k_uo').textContent = soles(uo);
  $('k_mo').textContent = pct(r(uo));
  $('k_un').textContent = soles(un);
  $('k_mn').textContent = pct(r(un));

  const e = empresa();
  const per = periodoTexto(PYG);
  $('h_empresa').textContent = e ? e.razon_social : 'Sin empresa';
  $('h_periodo').textContent = per.charAt(0).toUpperCase() + per.slice(1) + ' ' + st.anio;
  $('h_titulo').textContent = (e ? e.nombre_corto + ' ' : '') + st.anio + ': gastos por centro de costos y resultados';

  const centros = porCentro(GASTOS), activos = centros.filter(c => c.activo);
  let s = 'De ' + per + ', ' + (sel.centros.size ? 'los centros elegidos gastaron ' : 'los centros de costos gastaron ') + soles(gasto) + ', el ' + pct(r(gasto)) + ' de los ingresos.';
  if (activos.length > 1 && gasto > 0) s += ' El mayor es ' + activos[0].centro + ', con ' + pct(activos[0].importe / gasto) + ' de ese gasto.';
  const faltan = meses.filter(x => !x.tiene).map(x => x.mes);
  if (faltan.length) s += ' Sin resultados registrados en: ' + faltan.join(', ') + '.';
  $('resumen').textContent = s;

  const notas = st.periodos.filter(p => p.empresa_id === st.empresaId && p.anio === st.anio && (p.nota || p.preliminar))
    .map(p => MESES[p.mes - 1] + ': ' + (p.nota || 'cifras preliminares.'));
  $('notas_periodos').textContent = notas.length ? 'Notas de los periodos. ' + notas.join(' ') : '';

  const igual = lista => lista.length && sel.centros.size === lista.length && lista.every(v => sel.centros.has(v));
  const press = (b, on) => b.setAttribute('aria-pressed', String(Boolean(on)));
  document.querySelectorAll('#chips_meses [data-mes]').forEach(b => press(b, b.dataset.mes === 'all' ? !sel.meses.size : sel.meses.has(Number(b.dataset.mes))));
  document.querySelectorAll('#chips_meses [data-trim]').forEach(b => {
    const l = b.dataset.trim.split(',').map(Number);
    press(b, sel.meses.size === l.length && l.every(v => sel.meses.has(v)));
  });
  document.querySelectorAll('#chips_centros [data-centro]').forEach(b => press(b, b.dataset.centro === 'all' ? !sel.centros.size : sel.centros.has(b.dataset.centro)));
  document.querySelectorAll('#chips_centros [data-grupo]').forEach(b => press(b, igual(b.dataset.grupo.split(','))));

  const d = porMes(PYG, GASTOS);
  graficoGasto(d);
  graficoCentros(centros);
  graficoResultado(d);
  tablaMatriz(PYG, GASTOS);
}

let espera;
window.addEventListener('resize', () => { clearTimeout(espera); espera = setTimeout(pintar, 150); });

/* ========================= FORMULARIO GENERICO ======================= */
let dlgCfg = null;
function abrirForm(cfg) {
  dlgCfg = cfg;
  $('dlg_titulo').textContent = cfg.titulo;
  $('dlg_error').textContent = '';
  $('dlg_ok').textContent = cfg.boton || 'Guardar';
  const campos = $('dlg_campos');
  campos.replaceChildren();
  cfg.campos.forEach(c => {
    let input;
    if (c.type === 'select') {
      input = el('select', {name: c.name, required: c.required}, c.options.map(o => el('option', {value: o.value, text: o.text})));
      input.value = c.value ?? '';
    } else if (c.type === 'checkbox') {
      input = el('input', {type: 'checkbox', name: c.name});
      input.checked = Boolean(c.value);
      campos.append(el('label', {class: 'check'}, input, c.label));
      return;
    } else if (c.type === 'textarea') {
      input = el('textarea', {name: c.name, rows: 2, maxlength: c.maxlength || 500});
      input.value = c.value ?? '';
    } else {
      input = el('input', {type: c.type || 'text', name: c.name, required: c.required, maxlength: c.maxlength,
        inputmode: c.inputmode, placeholder: c.placeholder, autocomplete: 'off'});
      input.value = c.value ?? '';
    }
    if (c.disabled) input.disabled = true;
    campos.append(el('label', {}, c.label, input, c.ayuda ? el('span', {class: 'ayuda', text: c.ayuda}) : null));
  });
  $('dlg').showModal();
  const primero = campos.querySelector('input:not([disabled]),select:not([disabled]),textarea');
  if (primero) primero.focus();
}
$('dlg_cancelar').addEventListener('click', () => $('dlg').close());
$('dlg_form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target, v = {};
  dlgCfg.campos.forEach(c => {
    const i = f.elements[c.name];
    v[c.name] = c.type === 'checkbox' ? i.checked : i.value.trim();
  });
  const faltante = dlgCfg.campos.find(c => c.required && !v[c.name]);
  if (faltante) { $('dlg_error').textContent = 'Complete el campo: ' + faltante.label; return; }
  const err = dlgCfg.validar ? dlgCfg.validar(v) : null;
  if (err) { $('dlg_error').textContent = err; return; }
  $('dlg_ok').disabled = true;
  try {
    const ok = await dlgCfg.guardar(v);
    if (ok) $('dlg').close();
  } finally { $('dlg_ok').disabled = false; }
});

const boton = (txt, fn, clase = '', deshab = false) => el('button', {type: 'button', class: 'btn mini ' + clase, text: txt, onclick: fn, disabled: deshab});
const cabecera = (tabla, cols) => { const tr = tabla.createTHead().insertRow(); cols.forEach(c => tr.appendChild(el('th', {class: c.startsWith('<') ? 'izq' : '', text: c.replace(/^</, '')}))); };
const celda = (tr, txt, clase) => { const td = tr.insertCell(); if (txt instanceof Node) td.append(txt); else td.textContent = txt ?? ''; if (clase) td.className = clase; return td; };
const periodosEmpresa = () => st.periodos.filter(p => p.empresa_id === st.empresaId).sort((a, b) => b.anio - a.anio || b.mes - a.mes);
const pillEstado = p => el('span', {class: 'pill ' + p.estado, text: p.estado === 'cerrado' ? 'Cerrado' : 'Abierto'});

/* ========================= ADMIN: IMPORTAR TSI ======================== */
const CONCEPTO_TXT = c => c.startsWith('Centro ') ? (st.centros.find(x => x.cuenta === c.slice(7))?.nombre || c) + ' (' + c.slice(7) + ')' : c;
const valTxt = v => v === null || v === undefined ? '—' : typeof v === 'boolean' ? (v ? 'Sí' : 'No') : num2(v);

async function renderTsi() {
  let q = sb.from('importaciones_tsi').select('*').order('fecha', {ascending: false}).limit(30);
  if (st.empresaId) q = q.eq('empresa_id', st.empresaId);
  const data = await db(q);
  if (data === null) return;
  const t = $('tb_tsi');
  t.replaceChildren();
  cabecera(t, ['<Fecha', '<Origen', '<Usuario', '<Estado', 'Periodos', 'Cambios', '<Datos de TSI al', '<Mensaje']);
  const cuerpo = t.createTBody();
  data.forEach(i => {
    const tr = cuerpo.insertRow();
    celda(tr, fecha(i.fecha));
    celda(tr, i.origen === 'automatico' ? 'Automático' : 'Manual', 'izq');
    celda(tr, i.usuario_email || 'Sistema', 'izq normal');
    celda(tr, el('span', {class: 'pill ' + (i.estado === 'ok' ? 'abierto' : 'cerrado'), text: {ok: 'Correcta', parcial: 'Con avisos', error: 'Error'}[i.estado]}), 'izq');
    celda(tr, i.periodos_actualizados);
    celda(tr, i.cambios);
    celda(tr, i.fecha_datos_tsi ? fecha(i.fecha_datos_tsi) : '—', 'izq');
    celda(tr, i.mensaje || '', 'cambios');
  });
  if (!data.length) celda(cuerpo.insertRow(), 'Todavía no hay importaciones.');
}

function mostrarResultadoTsi(r) {
  const caja = $('tsi_resultado');
  caja.replaceChildren();
  const omit = (r.omitidos || []).length ? ' Periodos cerrados sin cambios: ' + r.omitidos.join(', ') + '.' : '';
  const centros = (r.centros_creados || []).length ? ' Centros nuevos: ' + r.centros_creados.map(c => c.cuenta + ' ' + c.nombre).join(', ') + '.' : '';
  caja.append(el('p', {class: 'msg ' + (r.simulado ? '' : 'ok'),
    text: (r.simulado ? 'Vista previa (no se guardó nada): ' : 'Importación guardada: ') + r.total_cambios + ' cambios en ' +
      r.periodos_procesados + ' periodos (' + r.periodos_creados + ' nuevos). Datos de TSI al ' +
      (r.fecha_datos ? fecha(r.fecha_datos) : '—') + ', ' + num(r.filas_tsi || 0) + ' líneas del diario.' + omit + centros}));
  (r.avisos || []).forEach(a => caja.append(el('p', {class: 'msg error', text: a.periodo + ': ' + a.aviso})));
  if (!r.cambios?.length) return;
  const t = el('table');
  cabecera(t, ['<Periodo', '<Concepto', 'Antes', 'Después', 'Diferencia']);
  const cuerpo = t.createTBody();
  r.cambios.forEach(c => {
    const tr = cuerpo.insertRow();
    celda(tr, c.periodo);
    celda(tr, CONCEPTO_TXT(c.concepto), 'izq normal');
    celda(tr, valTxt(c.antes));
    celda(tr, valTxt(c.despues));
    const d = typeof c.despues === 'number' ? c.despues - (c.antes || 0) : null;
    celda(tr, d === null ? '' : num2(d), d < 0 ? 'neg' : '');
  });
  caja.append(el('div', {class: 'scroll'}, t));
}

async function ejecutarTsi(simular) {
  if (!simular && !confirm('¿Actualizar el dashboard con los datos de TSI?\nSe reemplazan los importes de los periodos abiertos; los cerrados no cambian. Todo queda en el historial.')) return;
  const bs = [$('tsi_previa'), $('tsi_importar')];
  bs.forEach(b => { b.disabled = true; });
  $('tsi_estado').textContent = 'Leyendo TSI… puede tardar hasta un minuto.';
  try {
    const {data, error} = await sb.functions.invoke('importar-tsi', {body: {simular}});
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch (_) { /* respuesta sin JSON */ }
      toast(msg, true);
      $('tsi_estado').textContent = '';
      return;
    }
    mostrarResultadoTsi(data);
    $('tsi_estado').textContent = 'Tomó ' + data.segundos + ' s.';
    if (!simular) { toast('Datos de TSI importados.'); await recargarTodo(); }
  } finally {
    bs.forEach(b => { b.disabled = false; });
  }
}
$('tsi_previa').addEventListener('click', () => ejecutarTsi(true));
$('tsi_importar').addEventListener('click', () => ejecutarTsi(false));

/* ======================= ADMIN: GASTOS POR CENTRO ===================== */
let gastosFilas = [];  // filas existentes del periodo elegido

function hayCambiosGastos() {
  return [...document.querySelectorAll('#tb_gastos tr[data-centro]')].some(tr => tr.classList.contains('cambiado'));
}

async function renderGastos() {
  const sp = $('g_periodo');
  const pers = periodosEmpresa();
  const previo = Number(sp.value);
  sp.replaceChildren(...pers.map(p => el('option', {value: p.id, text: nombrePeriodo(p) + (p.estado === 'cerrado' ? ' (cerrado)' : '')})));
  if (!pers.length) {
    $('tb_gastos').replaceChildren();
    $('g_estado').textContent = 'No hay periodos. Cree uno en la pestaña Periodos.';
    return;
  }
  sp.value = pers.some(p => p.id === previo) ? previo : pers[0].id;
  await cargarGastosPeriodo();
}
$('g_periodo').addEventListener('change', async e => {
  if (hayCambiosGastos() && !confirm('Hay cambios sin guardar. ¿Cambiar de periodo sin guardar?')) {
    e.target.value = e.target.dataset.actual;
    return;
  }
  await cargarGastosPeriodo();
});

async function cargarGastosPeriodo() {
  const pid = Number($('g_periodo').value);
  $('g_periodo').dataset.actual = pid;
  const p = st.periodos.find(x => x.id === pid);
  const data = await db(sb.from('gastos_centro').select('id, centro_costo_id, importe, nota').eq('periodo_id', pid));
  if (data === null) return;
  gastosFilas = data;
  const cerrado = p.estado === 'cerrado';
  $('g_estado').replaceChildren(pillEstado(p), p.preliminar ? ' Preliminar' : '');
  const t = $('tb_gastos');
  t.replaceChildren();
  cabecera(t, ['<Cuenta', '<Centro de costos', '<Grupo', 'Importe (S/)', '<Nota', '']);
  const cuerpo = t.createTBody();
  const centros = st.centros.filter(c => c.empresa_id === st.empresaId && (c.activo || data.some(g => g.centro_costo_id === c.id)))
    .sort((a, b) => a.cuenta.localeCompare(b.cuenta));
  centros.forEach(c => {
    const g = data.find(x => x.centro_costo_id === c.id);
    const tr = cuerpo.insertRow();
    tr.dataset.centro = c.id;
    if (g) tr.dataset.id = g.id;
    celda(tr, c.cuenta);
    celda(tr, c.nombre + (c.activo ? '' : ' (inactivo)'), 'izq normal');
    celda(tr, grupoDe(c).nombre, 'izq normal');
    const imp = el('input', {type: 'text', inputmode: 'decimal', class: 'imp', 'aria-label': 'Importe ' + c.nombre, disabled: cerrado});
    imp.value = g ? Number(g.importe).toFixed(2) : '';
    imp.dataset.orig = imp.value;
    const nota = el('input', {type: 'text', class: 'nota', maxlength: 500, 'aria-label': 'Nota ' + c.nombre, disabled: cerrado});
    nota.value = g?.nota ?? '';
    nota.dataset.orig = nota.value;
    const marcar = () => {
      tr.classList.toggle('cambiado', imp.value.trim() !== imp.dataset.orig || nota.value.trim() !== nota.dataset.orig);
      imp.setAttribute('aria-invalid', String(imp.value.trim() !== '' && leerImporte(imp.value) === null));
      totalGastos();
    };
    imp.addEventListener('input', marcar);
    nota.addEventListener('input', marcar);
    celda(tr, imp);
    celda(tr, nota, 'izq');
    celda(tr, g && !cerrado ? boton('Eliminar', () => borrarGasto(g.id, c.nombre, p), 'peligro') : '');
  });
  $('g_guardar').disabled = cerrado;
  $('g_deshacer').disabled = cerrado;
  totalGastos();
}

function totalGastos() {
  const tot = suma([...document.querySelectorAll('#tb_gastos input.imp')], i => leerImporte(i.value) ?? 0);
  $('g_total').textContent = 'Total del periodo: S/ ' + num2(tot);
}

async function borrarGasto(id, centro, p) {
  if (!confirm('¿Eliminar el gasto de "' + centro + '" en ' + nombrePeriodo(p) + '?\nEsta acción queda registrada en el historial.')) return;
  if (await dbCambio(sb.from('gastos_centro').delete().eq('id', id).select('id'), 'Gasto eliminado.')) {
    await recargarTodo();
  }
}

$('g_deshacer').addEventListener('click', () => { if (!hayCambiosGastos() || confirm('¿Descartar los cambios sin guardar?')) cargarGastosPeriodo(); });

$('g_guardar').addEventListener('click', async () => {
  const pid = Number($('g_periodo').value);
  const filas = [...document.querySelectorAll('#tb_gastos tr.cambiado')];
  if (!filas.length) return toast('No hay cambios para guardar.');
  const altas = [], cambios = [], bajas = [];
  let invalidos = 0;
  filas.forEach(tr => {
    const imp = tr.querySelector('input.imp'), nota = tr.querySelector('input.nota');
    const txt = imp.value.trim(), id = tr.dataset.id ? Number(tr.dataset.id) : null;
    const notaV = nota.value.trim() || null;
    if (txt === '') { if (id) bajas.push(id); return; }
    const v = leerImporte(txt);
    if (v === null) { invalidos++; imp.setAttribute('aria-invalid', 'true'); return; }
    if (id) cambios.push({id, importe: v, nota: notaV});
    else altas.push({periodo_id: pid, centro_costo_id: Number(tr.dataset.centro), importe: v, nota: notaV});
  });
  if (invalidos) return toast(invalidos + ' importe(s) no válido(s). Use números positivos con hasta 2 decimales, sin S/.', true);
  if (bajas.length && !confirm('Dejó vacío(s) ' + bajas.length + ' importe(s) ya registrado(s). Se eliminarán esos registros. ¿Continuar?')) return;

  const b = $('g_guardar');
  b.disabled = true;
  let errores = 0;
  try {
    for (const c of cambios) {
      if (!(await dbCambio(sb.from('gastos_centro').update({importe: c.importe, nota: c.nota}).eq('id', c.id).select('id')))) errores++;
    }
    if (altas.length && (await db(sb.from('gastos_centro').insert(altas).select('id'))) === null) errores += altas.length;
    if (bajas.length && !(await dbCambio(sb.from('gastos_centro').delete().in('id', bajas).select('id')))) errores += bajas.length;
  } finally { b.disabled = false; }
  if (!errores) toast('Cambios guardados: ' + altas.length + ' nuevos, ' + cambios.length + ' modificados, ' + bajas.length + ' eliminados.');
  await recargarTodo();
});

/* ====================== ADMIN: RESULTADOS MENSUALES =================== */
async function renderResultados() {
  const pers = periodosEmpresa();
  const crudos = pers.length ? await db(sb.from('resultados_mensuales').select('periodo_id, nota').in('periodo_id', pers.map(p => p.id))) : [];
  if (crudos === null) return;
  const t = $('tb_resultados');
  t.replaceChildren();
  cabecera(t, ['<Periodo', '<Estado', 'Ingresos', 'Costo ventas', 'Utilidad bruta', 'Gastos centros', 'Utilidad operativa',
    'Otros ingr./gastos', 'Utilidad antes imp.', 'Impuesto', '']);
  const cuerpo = t.createTBody();
  pers.forEach(p => {
    const r = st.resultados.find(x => x.periodo_id === p.id);
    const nota = crudos.find(x => x.periodo_id === p.id)?.nota ?? '';
    const tr = cuerpo.insertRow();
    celda(tr, nombrePeriodo(p));
    celda(tr, pillEstado(p), 'izq');
    const cerrado = p.estado === 'cerrado';
    if (r) {
      [r.ingresos, r.costo_ventas, r.utilidad_bruta, Number(r.gastos_admin) + Number(r.gastos_venta), r.utilidad_operativa,
        r.otros_ingresos_gastos, r.utilidad_antes_impuestos, r.impuesto_renta]
        .forEach(v => celda(tr, num2(v), Number(v) < 0 ? 'neg' : ''));
      const acc = celda(tr, '');
      acc.append(boton('Editar', () => formResultado(p, r, nota), '', cerrado),
        boton('Eliminar', () => borrarResultado(p), 'peligro', cerrado));
    } else {
      const td = celda(tr, 'Sin registrar', 'izq normal');
      td.colSpan = 8;
      celda(tr, boton('Registrar', () => formResultado(p, null, ''), '', cerrado));
    }
  });
}

function formResultado(p, r, nota) {
  abrirForm({
    titulo: (r ? 'Editar' : 'Registrar') + ' resultados de ' + nombrePeriodo(p),
    campos: [
      {name: 'ingresos', label: 'Ingresos (S/)', required: true, inputmode: 'decimal', value: r ? Number(r.ingresos).toFixed(2) : ''},
      {name: 'costo_ventas', label: 'Costo de ventas (S/)', required: true, inputmode: 'decimal', value: r ? Number(r.costo_ventas).toFixed(2) : ''},
      {name: 'otros_ingresos_gastos', label: 'Otros ingresos y gastos no operativos (S/)', inputmode: 'decimal',
        value: r ? Number(r.otros_ingresos_gastos).toFixed(2) : '0.00', ayuda: 'Financieros y otros, neto. Negativo = gasto.'},
      {name: 'impuesto_renta', label: 'Impuesto a la renta (S/)', inputmode: 'decimal', value: r ? Number(r.impuesto_renta).toFixed(2) : '0.00'},
      {name: 'nota', label: 'Nota', type: 'textarea', value: nota}
    ],
    validar: v => {
      if (leerImporte(v.ingresos) === null) return 'Ingresos: número positivo con hasta 2 decimales.';
      if (leerImporte(v.costo_ventas) === null) return 'Costo de ventas: número positivo con hasta 2 decimales.';
      if (leerImporte(v.otros_ingresos_gastos || '0', {negativo: true}) === null) return 'Otros ingresos y gastos: número con hasta 2 decimales.';
      if (leerImporte(v.impuesto_renta || '0') === null) return 'Impuesto: número positivo con hasta 2 decimales.';
      return null;
    },
    guardar: async v => {
      const fila = {ingresos: leerImporte(v.ingresos), costo_ventas: leerImporte(v.costo_ventas),
        otros_ingresos_gastos: leerImporte(v.otros_ingresos_gastos || '0', {negativo: true}),
        impuesto_renta: leerImporte(v.impuesto_renta || '0'), nota: v.nota || null};
      if (fila.costo_ventas > fila.ingresos && !confirm('El costo de ventas supera los ingresos. ¿Guardar de todos modos?')) return false;
      const ok = r
        ? await dbCambio(sb.from('resultados_mensuales').update(fila).eq('periodo_id', p.id).select('periodo_id'), 'Resultados actualizados.')
        : (await db(sb.from('resultados_mensuales').insert({periodo_id: p.id, ...fila}).select('periodo_id'), 'Resultados registrados.')) !== null;
      if (ok) await recargarTodo();
      return ok;
    }
  });
}

async function borrarResultado(p) {
  if (!confirm('¿Eliminar los resultados (ingresos, costo y otros) de ' + nombrePeriodo(p) + '?\nLos gastos por centro no se borran. Esta acción queda registrada en el historial.')) return;
  if (await dbCambio(sb.from('resultados_mensuales').delete().eq('periodo_id', p.id).select('periodo_id'), 'Resultados eliminados.')) await recargarTodo();
}

/* ============================ ADMIN: PERIODOS ========================= */
function renderPeriodos() {
  const t = $('tb_periodos');
  t.replaceChildren();
  cabecera(t, ['<Periodo', '<Estado', '<Preliminar', '<Nota', '<Actualizado', '']);
  const cuerpo = t.createTBody();
  periodosEmpresa().forEach(p => {
    const tr = cuerpo.insertRow();
    celda(tr, nombrePeriodo(p));
    celda(tr, pillEstado(p), 'izq');
    celda(tr, p.preliminar ? 'Sí' : 'No', 'izq');
    const n = celda(tr, p.nota || '', 'izq cambios');
    n.title = p.nota || '';
    celda(tr, fecha(p.updated_at), 'izq');
    const acc = celda(tr, '');
    if (esAdmin()) {
      const cerrado = p.estado === 'cerrado';
      acc.append(boton('Editar', () => formPeriodo(p), '', cerrado),
        boton(cerrado ? 'Reabrir' : 'Cerrar', () => cambiarEstado(p)),
        boton('Eliminar', () => borrarPeriodo(p), 'peligro', cerrado));
    }
  });
}

$('p_nuevo').addEventListener('click', () => formPeriodo(null));

function formPeriodo(p) {
  const ult = periodosEmpresa()[0];
  const sig = ult ? (ult.mes === 12 ? {anio: ult.anio + 1, mes: 1} : {anio: ult.anio, mes: ult.mes + 1}) : {anio: new Date().getFullYear(), mes: new Date().getMonth() + 1};
  abrirForm({
    titulo: p ? 'Editar periodo ' + nombrePeriodo(p) : 'Nuevo periodo',
    campos: [
      {name: 'anio', label: 'Año', required: true, inputmode: 'numeric', value: p ? p.anio : sig.anio, disabled: Boolean(p)},
      {name: 'mes', label: 'Mes', type: 'select', required: true, value: p ? p.mes : sig.mes, disabled: Boolean(p),
        options: MESES_L.map((m, i) => ({value: i + 1, text: m.charAt(0).toUpperCase() + m.slice(1)}))},
      {name: 'preliminar', label: 'Cifras preliminares', type: 'checkbox', value: p ? p.preliminar : false},
      {name: 'nota', label: 'Nota', type: 'textarea', value: p?.nota ?? ''}
    ],
    validar: v => (!p && !/^(20\d\d|2100)$/.test(v.anio)) ? 'Año no válido (2000 a 2100).' : null,
    guardar: async v => {
      const ok = p
        ? await dbCambio(sb.from('periodos').update({preliminar: v.preliminar, nota: v.nota || null}).eq('id', p.id).select('id'), 'Periodo actualizado.')
        : (await db(sb.from('periodos').insert({empresa_id: st.empresaId, anio: Number(v.anio), mes: Number(v.mes),
            preliminar: v.preliminar, nota: v.nota || null}).select('id'), 'Periodo creado.')) !== null;
      if (ok) await recargarTodo();
      return ok;
    }
  });
}

async function cambiarEstado(p) {
  const cerrar = p.estado === 'abierto';
  const txt = cerrar
    ? '¿Cerrar ' + nombrePeriodo(p) + '?\nNadie podrá modificar sus gastos ni resultados hasta que un administrador lo reabra.'
    : '¿Reabrir ' + nombrePeriodo(p) + '?\nLos editores podrán volver a modificar sus datos.';
  if (!confirm(txt)) return;
  if (await dbCambio(sb.from('periodos').update({estado: cerrar ? 'cerrado' : 'abierto'}).eq('id', p.id).select('id'),
    'Periodo ' + (cerrar ? 'cerrado.' : 'reabierto.'))) await recargarTodo();
}

async function borrarPeriodo(p) {
  if (!confirm('¿Eliminar el periodo ' + nombrePeriodo(p) + '?\nSolo es posible si no tiene gastos ni resultados registrados.')) return;
  if (await dbCambio(sb.from('periodos').delete().eq('id', p.id).select('id'), 'Periodo eliminado.')) await recargarTodo();
}

/* ======================= ADMIN: CENTROS DE COSTOS ===================== */
function renderCentros() {
  const t = $('tb_centros');
  t.replaceChildren();
  cabecera(t, ['<Cuenta', '<Nombre', '<Grupo', '<Estado', '']);
  const cuerpo = t.createTBody();
  st.centros.filter(c => c.empresa_id === st.empresaId).sort((a, b) => a.cuenta.localeCompare(b.cuenta)).forEach(c => {
    const tr = cuerpo.insertRow();
    celda(tr, c.cuenta);
    celda(tr, c.nombre, 'izq normal');
    celda(tr, grupoDe(c).nombre, 'izq');
    celda(tr, el('span', {class: 'pill ' + (c.activo ? 'abierto' : 'cerrado'), text: c.activo ? 'Activo' : 'Inactivo'}), 'izq');
    celda(tr, '').append(boton('Editar', () => formCentro(c)),
      boton(c.activo ? 'Desactivar' : 'Activar', () => activarCentro(c)),
      boton('Eliminar', () => borrarCentro(c), 'peligro'));
  });
}
$('c_nuevo').addEventListener('click', () => formCentro(null));

function formCentro(c) {
  abrirForm({
    titulo: c ? 'Editar centro ' + c.cuenta : 'Nuevo centro de costos',
    campos: [
      {name: 'cuenta', label: 'Cuenta contable (6 dígitos)', required: true, inputmode: 'numeric', maxlength: 6, value: c?.cuenta ?? ''},
      {name: 'nombre', label: 'Nombre', required: true, maxlength: 80, value: c?.nombre ?? ''},
      {name: 'grupo_id', label: 'Grupo', type: 'select', required: true, value: c?.grupo_id ?? st.grupos[0]?.id,
        options: st.grupos.map(g => ({value: g.id, text: g.nombre}))},
      {name: 'activo', label: 'Activo (acepta gastos nuevos)', type: 'checkbox', value: c ? c.activo : true}
    ],
    validar: v => !/^\d{6}$/.test(v.cuenta) ? 'La cuenta debe tener exactamente 6 dígitos.' : v.nombre.length < 2 ? 'El nombre es muy corto.' : null,
    guardar: async v => {
      const fila = {cuenta: v.cuenta, nombre: v.nombre, grupo_id: Number(v.grupo_id), activo: v.activo};
      if (c && c.grupo_id !== fila.grupo_id && !confirm('Cambiar el grupo reclasifica todos los gastos históricos de este centro. ¿Continuar?')) return false;
      const ok = c
        ? await dbCambio(sb.from('centros_costo').update(fila).eq('id', c.id).select('id'), 'Centro actualizado.')
        : (await db(sb.from('centros_costo').insert({empresa_id: st.empresaId, ...fila}).select('id'), 'Centro creado.')) !== null;
      if (ok) await recargarTodo();
      return ok;
    }
  });
}

async function activarCentro(c) {
  if (c.activo && !confirm('¿Desactivar "' + c.nombre + '"? No aceptará gastos nuevos; sus gastos históricos se mantienen.')) return;
  if (await dbCambio(sb.from('centros_costo').update({activo: !c.activo}).eq('id', c.id).select('id'), 'Centro ' + (c.activo ? 'desactivado.' : 'activado.'))) await recargarTodo();
}

async function borrarCentro(c) {
  if (!confirm('¿Eliminar el centro "' + c.nombre + '" (' + c.cuenta + ')?\nSolo es posible si no tiene gastos registrados.')) return;
  if (await dbCambio(sb.from('centros_costo').delete().eq('id', c.id).select('id'), 'Centro eliminado.')) await recargarTodo();
}

/* ============================ ADMIN: EMPRESAS ========================= */
function renderEmpresas() {
  const t = $('tb_empresas');
  t.replaceChildren();
  cabecera(t, ['<Nombre corto', '<Razón social', '<RUC', '<Estado', '']);
  const cuerpo = t.createTBody();
  st.empresas.forEach(e => {
    const tr = cuerpo.insertRow();
    celda(tr, e.nombre_corto);
    celda(tr, e.razon_social, 'izq normal');
    celda(tr, e.ruc || '—', 'izq');
    celda(tr, el('span', {class: 'pill ' + (e.activo ? 'abierto' : 'cerrado'), text: e.activo ? 'Activa' : 'Inactiva'}), 'izq');
    celda(tr, '').append(boton('Editar', () => formEmpresa(e)), boton('Eliminar', () => borrarEmpresa(e), 'peligro'));
  });
}
$('e_nueva').addEventListener('click', () => formEmpresa(null));

function formEmpresa(e) {
  abrirForm({
    titulo: e ? 'Editar ' + e.nombre_corto : 'Nueva empresa',
    campos: [
      {name: 'nombre_corto', label: 'Nombre corto', required: true, maxlength: 60, value: e?.nombre_corto ?? ''},
      {name: 'razon_social', label: 'Razón social', required: true, maxlength: 200, value: e?.razon_social ?? ''},
      {name: 'ruc', label: 'RUC (11 dígitos, opcional)', inputmode: 'numeric', maxlength: 11, value: e?.ruc ?? ''},
      {name: 'activo', label: 'Activa', type: 'checkbox', value: e ? e.activo : true}
    ],
    validar: v => v.ruc && !/^\d{11}$/.test(v.ruc) ? 'El RUC debe tener 11 dígitos.' : null,
    guardar: async v => {
      const fila = {nombre_corto: v.nombre_corto, razon_social: v.razon_social, ruc: v.ruc || null, activo: v.activo};
      const ok = e
        ? await dbCambio(sb.from('empresas').update(fila).eq('id', e.id).select('id'), 'Empresa actualizada.')
        : (await db(sb.from('empresas').insert(fila).select('id'), 'Empresa creada.')) !== null;
      if (ok) await recargarTodo();
      return ok;
    }
  });
}

async function borrarEmpresa(e) {
  if (!confirm('¿Eliminar la empresa "' + e.nombre_corto + '"?\nSolo es posible si no tiene periodos ni centros de costos.')) return;
  if (await dbCambio(sb.from('empresas').delete().eq('id', e.id).select('id'), 'Empresa eliminada.')) await recargarTodo();
}

/* ============================== USUARIOS ============================== */
async function renderUsuarios() {
  const data = await db(sb.from('perfiles').select('*').order('created_at'));
  if (data === null) return;
  const t = $('tb_usuarios');
  t.replaceChildren();
  cabecera(t, ['<Correo', '<Nombre', '<Rol', '<Alta', '']);
  const cuerpo = t.createTBody();
  data.forEach(u => {
    const tr = cuerpo.insertRow();
    celda(tr, u.email);
    celda(tr, u.nombre || '', 'izq normal');
    const s = el('select', {'aria-label': 'Rol de ' + u.email}, Object.keys(NIVEL).map(r => el('option', {value: r, text: ROL_TXT[r]})));
    s.value = u.rol;
    celda(tr, s, 'izq');
    celda(tr, fecha(u.created_at), 'izq');
    celda(tr, boton('Guardar', async () => {
      if (s.value === u.rol) return toast('El rol no cambió.');
      const propio = u.id === st.user.id;
      const msg = propio ? 'Va a cambiar SU PROPIO rol a ' + ROL_TXT[s.value] + ' y podría perder acceso. ¿Continuar?'
        : '¿Cambiar el rol de ' + u.email + ' de ' + ROL_TXT[u.rol] + ' a ' + ROL_TXT[s.value] + '?';
      if (!confirm(msg)) { s.value = u.rol; return; }
      if (await dbCambio(sb.from('perfiles').update({rol: s.value}).eq('id', u.id).select('id'), 'Rol actualizado.')) {
        if (propio) return entrar(st.user);
        renderUsuarios();
      } else s.value = u.rol;
    }));
  });
}

/* ============================= AUDITORIA ============================== */
const OCULTOS = new Set(['created_at', 'updated_at', 'created_by', 'updated_by']);
function resumenCambio(a) {
  const ant = a.datos_antes || {}, nue = a.datos_despues || {};
  const nombreCentro = id => st.centros.find(c => c.id === id)?.nombre;
  const nombrePer = id => { const p = st.periodos.find(x => x.id === id); return p ? nombrePeriodo(p) : null; };
  const contexto = d => [d.periodo_id && nombrePer(d.periodo_id), d.centro_costo_id && nombreCentro(d.centro_costo_id),
    d.anio && d.mes && MESES[d.mes - 1] + ' ' + d.anio, d.cuenta, d.nombre, d.email].filter(Boolean).join(' · ');
  const val = v => v === null || v === undefined ? '—' : typeof v === 'number' ? num2(v) : String(v);
  if (a.accion === 'UPDATE') {
    const cambios = Object.keys(nue).filter(k => !OCULTOS.has(k) && JSON.stringify(ant[k]) !== JSON.stringify(nue[k]))
      .map(k => k + ': ' + val(ant[k]) + ' → ' + val(nue[k]));
    return contexto(nue) + (cambios.length ? ' | ' + cambios.join('; ') : '');
  }
  const d = a.accion === 'INSERT' ? nue : ant;
  const extra = ['importe', 'ingresos', 'costo_ventas', 'estado', 'rol'].filter(k => k in d).map(k => k + ': ' + val(d[k]));
  return contexto(d) + (extra.length ? ' | ' + extra.join('; ') : '');
}

async function renderAuditoria() {
  let q = sb.from('auditoria').select('*').order('fecha', {ascending: false}).limit(300);
  if ($('a_tabla').value) q = q.eq('tabla', $('a_tabla').value);
  const data = await db(q);
  if (data === null) return;
  const t = $('tb_auditoria');
  t.replaceChildren();
  cabecera(t, ['<Fecha', '<Usuario', '<Tabla', '<Acción', '<Detalle']);
  const cuerpo = t.createTBody();
  data.forEach(a => {
    const tr = cuerpo.insertRow();
    celda(tr, fecha(a.fecha));
    celda(tr, a.usuario_email || 'Sistema (carga inicial)', 'izq normal');
    celda(tr, TABLA_TXT[a.tabla] || a.tabla, 'izq');
    celda(tr, ACCION_TXT[a.accion], 'izq');
    celda(tr, resumenCambio(a), 'cambios');
  });
  if (!data.length) celda(cuerpo.insertRow(), 'Sin cambios registrados.');
}
$('a_tabla').addEventListener('change', renderAuditoria);

/* =============================== INICIO =============================== */
window.addEventListener('beforeunload', e => { if (st.tab === 'admin' && st.sub === 'gastos' && hayCambiosGastos()) { e.preventDefault(); e.returnValue = ''; } });

(async function iniciar() {
  const recuperando = /type=recovery/.test(location.hash);
  sb.auth.onAuthStateChange(ev => {
    if (ev === 'PASSWORD_RECOVERY') setTimeout(() => mostrarLogin('f_nueva_clave', 'Escriba su nueva contraseña.', 'ok'), 0);
  });
  const {data: {session}} = await sb.auth.getSession();
  if (recuperando) return mostrarLogin('f_nueva_clave', 'Escriba su nueva contraseña.', 'ok');
  if (/error_description=/.test(location.hash)) {
    const p = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname);
    return mostrarLogin('f_login', 'El enlace no es válido o expiró: ' + p.get('error_description'), 'error');
  }
  if (location.hash.includes('access_token')) history.replaceState(null, '', location.pathname);
  if (session) await entrar(session.user);
  else mostrarLogin('f_login');
})();
