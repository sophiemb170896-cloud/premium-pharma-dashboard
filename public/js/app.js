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
  centros_costo: 'Centros de costos', empresas: 'Empresas', perfiles: 'Usuarios', grupos_gasto: 'Grupos de gasto', reclamos: 'Reclamos'};
const ACCION_TXT = {INSERT: 'Alta', UPDATE: 'Cambio', DELETE: 'Baja'};

const st = {user: null, rol: null, empresas: [], grupos: [], centros: [], periodos: [], gastos: [], resultados: [],
  ventas: [], flujo: [], saldos: [], gestion: [], cartera: [], reclamos: [], actualizado: null,
  empresaId: null, anio: null, mes: null, tab: 'resumen', sub: 'tsi'};
const VISTAS = ['resumen', 'ventas', 'rentabilidad', 'gestion', 'flujo', 'cxc', 'cxp', 'reclamos', 'admin', 'usuarios', 'auditoria'];
const TITULOS = {resumen: 'Dashboard Financiero', ventas: 'Ventas', rentabilidad: 'Rentabilidad', gestion: 'Indicadores de Gestión', flujo: 'Flujo de Caja',
  cxc: 'Cuentas por Cobrar', cxp: 'Cuentas por Pagar', reclamos: 'Libro de Reclamaciones', admin: 'Administrar datos', usuarios: 'Usuarios', auditoria: 'Historial de cambios'};
const SUBTITULOS = {resumen: 'Desempeño financiero y operativo de la compañía', ventas: 'Ventas netas por producto y tipo de cliente',
  rentabilidad: 'Estado de resultados y gastos por centro de costos', gestion: 'Plazos de inventario, cobranza y pago, ciclo de caja y márgenes', flujo: 'Saldos de caja y bancos (cuenta 10)',
  cxc: 'Saldo pendiente de cobro por antigüedad', cxp: 'Saldo pendiente de pago por antigüedad',
  reclamos: 'Reclamos y quejas recibidos en taga.com.pe, con su plazo de respuesta',
  admin: 'Importación desde TSI y corrección de datos', usuarios: 'Accesos y roles', auditoria: 'Quién cambió qué y cuándo'};
const sel = {meses: new Set(), centros: new Set()};

/* ---------------------------- utilidades ---------------------------- */
const $ = id => document.getElementById(id);
// Modo incognito: las cifras se muestran como en las apps de los bancos
const OCULTO = '••••';
let incognito = false;
const num = v => incognito ? OCULTO : (Math.round(v) + 0).toLocaleString('en-US');
const num2 = v => incognito ? OCULTO : Number(v).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const soles = v => 'S/ ' + num(v);
const pct = v => incognito ? OCULTO + '%' : (v * 100).toFixed(1) + '%';
const corto = v => incognito ? '•••' : Math.abs(v) >= 1000 ? Math.round(v / 1000) + 'k' : String(Math.round(v));
const dec1 = v => incognito ? OCULTO : v.toFixed(1);
// Oculta importes y porcentajes dentro de un texto ya armado
const ocultarTexto = t => incognito ? t.replace(/S\/ [\d,.]+/g, 'S/ ' + OCULTO).replace(/[+−-]?[\d.,]+( ?%| p\.p\.)/g, OCULTO + '$1') : t;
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
  irTab('resumen');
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

async function cargarReclamos() {
  const d = await db(sb.from('v_reclamos').select('*').order('fecha', {ascending: false}).limit(5000));
  st.reclamos = d || [];
}

// Modo reclamos: no se descargan ni se muestran las cifras financieras
const MODO_KEY = 'pp_modo_reclamos';
const modoIncognito = () => localStorage.getItem(MODO_KEY) === '1';
function aplicarModo() {
  const on = modoIncognito();
  incognito = on;
  document.body.classList.toggle('modo-incognito', on);
  $('b_modo').setAttribute('aria-pressed', String(on));
  $('b_modo_txt').textContent = on ? 'Salir del modo incógnito' : 'Modo incógnito';
  $('b_modo').title = on ? 'Volver a mostrar las cifras (pide su contraseña)' : 'Ocultar todas las cifras, como en las apps de los bancos';
}

async function cargarDatos() {
  if (st.empresaId === null) { Object.assign(st, {gastos: [], resultados: [], ventas: [], flujo: [], saldos: [], gestion: [], cartera: [], actualizado: null}); await cargarReclamos(); return true; }
  const e = st.empresaId;
  const [g, r, v, f, c, s, sg, act] = await Promise.all([
    db(sb.from('v_gastos_centro').select('*').eq('empresa_id', e).eq('anio', st.anio)),
    db(sb.from('v_resultados_mensuales').select('*').eq('empresa_id', e).order('anio').order('mes')),
    db(sb.from('v_ventas_producto').select('anio,mes,producto,tipo_cliente,cantidad,venta,costo').eq('empresa_id', e).limit(10000)),
    db(sb.from('v_flujo_caja').select('*').eq('empresa_id', e).order('anio').order('mes')),
    db(sb.from('v_cartera').select('*').eq('empresa_id', e).limit(10000)),
    db(sb.from('v_saldos_caja').select('*').eq('empresa_id', e).limit(10000)),
    db(sb.from('v_saldos_gestion').select('*').eq('empresa_id', e).order('anio').order('mes')),
    sb.rpc('ultima_actualizacion', {p_empresa_id: e})
  ]);
  if ([g, r, v, f, c, s, sg].includes(null)) return false;
  await cargarReclamos();
  const n = l => l.map(x => { const y = {...x}; ['ingresos', 'costo_ventas', 'utilidad_bruta', 'gastos_admin', 'gastos_venta', 'utilidad_operativa',
    'otros_ingresos_gastos', 'utilidad_antes_impuestos', 'impuesto_renta', 'utilidad_neta', 'depreciacion', 'ebitda', 'cantidad', 'venta', 'costo',
    'saldo_inicial', 'operativo', 'inversion', 'financiamiento', 'neto', 'saldo_final', 'importe', 'saldo', 'existencias', 'cxc', 'cxp'].forEach(k => { if (k in y) y[k] = Number(y[k]); }); return y; });
  Object.assign(st, {gastos: g, resultados: n(r), ventas: n(v), flujo: n(f), saldos: n(s), gestion: n(sg), cartera: n(c), actualizado: act.data || null});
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
  renderTab();
}

/* ============================ NAVEGACION ============================ */
function irTab(tab) {
  st.tab = tab;
  document.querySelectorAll('#tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  VISTAS.forEach(t => { $('t_' + t).hidden = t !== tab; });
  const e = empresa();
  $('h_titulo').textContent = TITULOS[tab] + (e && tab !== 'reclamos' ? ' - ' + e.nombre_corto : '');
  $('h_sub').textContent = SUBTITULOS[tab];
  $('f_mes').hidden = !['resumen', 'gestion', 'cxc', 'cxp'].includes(tab);
  $('sel_anio').parentElement.hidden = ['admin', 'usuarios', 'auditoria'].includes(tab);
  window.scrollTo(0, 0);
  renderTab();
}
function renderTab() {
  avisoPreliminar();
  ({resumen: renderResumen, ventas: renderVentas, rentabilidad: () => { renderEERR(); pintar(); }, gestion: renderGestion, flujo: renderFlujo,
    cxc: () => renderCartera('cxc'), cxp: () => renderCartera('cxp'), reclamos: renderReclamos, admin: () => irSub(st.sub),
    usuarios: renderUsuarios, auditoria: renderAuditoria})[st.tab]();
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
  $('f_empresa').hidden = st.empresas.filter(e => e.activo).length < 2;
  const sa = $('sel_anio');
  sa.replaceChildren(...aniosEmpresa().map(a => el('option', {value: a, text: a})));
  sa.value = st.anio;
  llenarMeses();
  const a = st.actualizado;
  $('h_actualizado').textContent = a ? fecha(a.fecha) : '—';
  $('h_actualizado').title = a && a.fecha_datos ? 'Datos de TSI al ' + fecha(a.fecha_datos) : '';
}

// Mes por defecto: el ultimo con datos que no sea preliminar
function llenarMeses() {
  const meses = mesesAnio();
  const sm = $('sel_mes');
  sm.replaceChildren(...(meses.length ? [el('option', {value: 0, text: 'Todos'})] : []),
    ...meses.map(m => el('option', {value: m, text: MESES_L[m - 1].charAt(0).toUpperCase() + MESES_L[m - 1].slice(1)})));
  if (!(st.mes === 0 && meses.length) && !meses.includes(st.mes)) {
    const firmes = st.periodos.filter(p => p.empresa_id === st.empresaId && p.anio === st.anio && !p.preliminar).map(p => p.mes);
    st.mes = firmes.length ? Math.max(...firmes) : meses[meses.length - 1] ?? null;
  }
  sm.value = st.mes ?? '';
}
$('sel_mes').addEventListener('change', e => { st.mes = Number(e.target.value); renderTab(); });
$('b_recargar').addEventListener('click', async () => { await recargarTodo(); toast('Datos actualizados.'); });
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
  llenarMeses();
  construirChips();
  renderTab();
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

function ejes(svg, w, h, min, max, ml, mt, mb, fmt = corto) {
  const t = marcas(min, max, 4);
  const lo = t[0], hi = t[t.length - 1];
  const y = v => (h - mb) - (v - lo) / (hi - lo || 1) * (h - mb - mt);
  t.forEach(v => {
    nodo('line', {x1: ml, x2: w, y1: y(v), y2: y(v), stroke: v === 0 ? '#b5c7cf' : '#e6eef1'}, svg);
    nodo('text', {x: ml - 6, y: y(v) + 4, 'text-anchor': 'end'}, svg, fmt(v));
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
    nodo('rect', {x, width: ancho, y: y(r.admin), height: y(0) - y(r.admin), fill: '#7fd3df'}, g);
    nodo('rect', {x, width: ancho, y: y(r.gasto), height: y(r.admin) - y(r.gasto), fill: '#2573b4'}, g);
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
    nodo('rect', {x: ml, y: 5, height: 19, rx: 3, width: Math.max(r.importe > 0 ? 2 : 0, largo), fill: r.venta ? '#2573b4' : '#7fd3df'}, g);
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
    nodo('rect', {x, width: mitad - 1, y: y(r.ingresos), height: y(0) - y(r.ingresos), fill: '#17507e'}, g);
    nodo('rect', {x: x + mitad + 1, width: mitad - 1, y: y(Math.max(0, r.uo)), height: Math.abs(y(r.uo) - y(0)), fill: r.uo < 0 ? '#c62828' : '#2bb5c9'}, g);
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
  if (st.tab !== 'rentabilidad') return;
  const {PYG, GASTOS} = datosAnio();
  const meses = PYG.filter(enMes);
  const ing = suma(meses, r => r.ingresos), ub = suma(meses, r => r.utilidad_bruta);
  const uo = suma(meses, r => r.utilidad_operativa), un = suma(meses, r => r.utilidad_neta);
  const gasto = suma(GASTOS.filter(r => enMes(r) && enCentro(r)), r => r.importe);
  const r = v => ing ? v / ing : 0;
  $('k_gasto').textContent = soles(gasto);
  $('k_pct').textContent = pct(r(gasto));
  $('k_ing').textContent = soles(ing);
  $('k_ub2').textContent = soles(ub);
  $('k_mb').textContent = pct(r(ub));
  $('k_uo').textContent = soles(uo);
  $('k_mo').textContent = pct(r(uo));
  $('k_un').textContent = soles(un);
  $('k_mn2').textContent = pct(r(un));

  const per = periodoTexto(PYG);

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
window.addEventListener('resize', () => { clearTimeout(espera); espera = setTimeout(() => { if (!$('v_app').hidden && !['admin', 'usuarios', 'auditoria'].includes(st.tab)) renderTab(); }, 150); });

/* ===================== DASHBOARD FINANCIERO (nuevo) ===================== */
const RANGOS = ['Por vencer', '1 – 30 días', '31 – 60 días', '61 – 90 días', '> 90 días'];
const COLORES = ['#17507e', '#2573b4', '#2bb5c9', '#7fd3df', '#5a5a57', '#9d9d9c', '#c3e2ee', '#d6d6d5'];  // paleta de marca
const soles2 = v => 'S/ ' + num2(v);
const miles = v => incognito ? OCULTO : (v / 1000).toLocaleString('en-US', {minimumFractionDigits: 1, maximumFractionDigits: 1});
const mesAnt = (a, m) => m === 1 ? [a - 1, 12] : [a, m - 1];
const nomMes = (a, m) => MESES_L[m - 1].charAt(0).toUpperCase() + MESES_L[m - 1].slice(1) + ' ' + a;
const ultimos = (a, m, n) => { const l = []; for (let i = 0; i < n; i++) { l.unshift([a, m]); [a, m] = mesAnt(a, m); } return l; };
const resMes = (a, m) => st.resultados.find(r => r.anio === a && r.mes === m);
const ventasMes = (a, m) => st.ventas.filter(v => v.anio === a && v.mes === m);
const hayVentas = (a, m) => st.ventas.some(v => v.anio === a && v.mes === m);
const totVentas = (a, m) => hayVentas(a, m) ? suma(ventasMes(a, m), v => v.venta) : null;
const flujoMes = (a, m) => st.flujo.find(f => f.anio === a && f.mes === m);
const carteraMes = (tipo, a, m) => st.cartera.filter(c => c.tipo === tipo && c.anio === a && c.mes === m);
const totCartera = (tipo, a, m) => { const l = carteraMes(tipo, a, m); return l.length ? suma(l, c => c.importe) : null; };
const periodoDe = (a, m) => st.periodos.find(p => p.empresa_id === st.empresaId && p.anio === a && p.mes === m);
const titulo = t => String(t).toLowerCase().replace(/(^|[\s(\-])\p{L}/gu, c => c.toUpperCase()).replace(/\b(Ml|Ct|Uv)\b/g, c => c.toUpperCase());

// Periodo elegido: un mes (se compara con el mes anterior) o "Todos" = acumulado del anio
// (se compara con los mismos meses del anio anterior). ult = ultimo mes del periodo.
function periodoSel() {
  const a = st.anio, meses = mesesAnio();
  if (!meses.length) return null;
  if (st.mes) { const [pa, pm] = mesAnt(a, st.mes); return {a, ms: [st.mes], ult: st.mes, pa, pms: [pm], pult: pm, todos: false}; }
  const ult = Math.max(...meses);
  return {a, ms: meses, ult, pa: a - 1, pms: meses, pult: ult, todos: true};
}
const CAMPOS_RES = ['ingresos', 'costo_ventas', 'utilidad_bruta', 'gastos_admin', 'gastos_venta', 'utilidad_operativa', 'otros_ingresos_gastos',
  'utilidad_antes_impuestos', 'impuesto_renta', 'utilidad_neta', 'depreciacion', 'ebitda'];
function resPer(a, ms) {
  const l = ms.map(m => resMes(a, m)).filter(Boolean);
  if (!l.length) return null;
  return Object.fromEntries(CAMPOS_RES.map(k => [k, suma(l, r => r[k])]));
}
function ventasPer(a, ms) { const ok = ms.filter(m => hayVentas(a, m)); return ok.length ? suma(ok, m => totVentas(a, m)) : null; }
const ventasLista = (a, ms) => st.ventas.filter(v => v.anio === a && ms.includes(v.mes));
const textoPer = P => P.todos ? 'año ' + P.a + (P.ult < 12 ? ', ene – ' + MESES[P.ult - 1].toLowerCase() : '') : nomMes(P.a, P.ult);
const prelimDe = P => P.ms.filter(m => (periodoDe(P.a, m) || {}).preliminar);
function etiquetasComparacion(P) {
  document.querySelectorAll('#t_resumen .kpi-s, #t_gestion .kpi-s').forEach(s => {
    if (s.dataset.fijo) return;
    s.textContent = P && P.todos ? 'vs. mismo periodo ' + P.pa : 'vs. mes anterior';
  });
}

function avisoPreliminar() {
  const caja = $('aviso_prelim');
  const P = periodoSel();
  const pre = P ? prelimDe(P) : [];
  const mostrar = ['resumen', 'gestion', 'cxc', 'cxp'].includes(st.tab) && pre.length > 0;
  caja.hidden = !mostrar;
  if (mostrar) caja.textContent = pre.map(m => nomMes(P.a, m)).join(', ') + (pre.length > 1 ? ' tienen' : ' tiene') +
    ' cifras preliminares: en TSI todavía no está registrado el asiento de costo de ventas del mes, por eso la utilidad puede verse más alta de lo real.';
}

// Variacion contra el mes anterior: % o puntos porcentuales
function variacion(id, act, ant, pp = false) {
  const d = $('d_' + id);
  if (act === null || act === undefined || ant === null || ant === undefined || (!pp && !ant)) {
    d.textContent = 'Sin comparación'; d.className = 'kpi-d'; return null;
  }
  const v = pp ? (act - ant) * 100 : (act - ant) / Math.abs(ant) * 100;
  const sube = v >= 0;
  d.textContent = incognito ? OCULTO : (sube ? '▲ +' : '▼ −') + Math.abs(v).toFixed(1) + (pp ? ' p.p.' : '%');
  d.className = 'kpi-d ' + (incognito ? '' : sube ? 'sube' : 'baja');
  return v;
}

function kpi(id, valor, texto) { $('k_' + id).textContent = valor === null || valor === undefined ? '—' : (texto ? texto(valor) : soles2(valor)); }

/* ---------- graficos ---------- */
function etiquetaFinal(svg, x, y, texto, color) {
  const w = texto.length * 7 + 12;
  nodo('rect', {x: x - w / 2, y: y - 24, width: w, height: 18, rx: 4, fill: color}, svg);
  nodo('text', {x, y: y - 11, 'text-anchor': 'middle', style: 'fill:#fff;font-weight:700;font-size:12px'}, svg, texto);
}

const FMT_MILES = {eje: corto, etiqueta: dec1, ayuda: v => 'S/ ' + num(v * 1000)};
function graficoLineas(id, meses, series, fmt = FMT_MILES) {
  const h = 240, ml = 40, mt = 26, mb = 34, mr = 18;
  const vals = series.flatMap(s => s.valores.filter(v => v !== null));
  if (!vals.length) return sinDatos(id, h);
  const {svg, w, ayuda} = lienzo(id, h, series.map(s => s.nombre).join(' y ') + ' por mes');
  const y = ejes(svg, w - mr, h, Math.min(0, ...vals), Math.max(...vals, 1), ml, mt, mb, fmt.eje);
  const paso = (w - ml - mr - 20) / Math.max(meses.length - 1, 1);
  const x = i => ml + 10 + i * paso;
  meses.forEach(([a, m], i) => {
    nodo('text', {x: x(i), y: h - 18, 'text-anchor': 'middle'}, svg, MESES[m - 1]);
    if (i === 0 || m === 1) nodo('text', {x: x(i), y: h - 5, 'text-anchor': 'middle', style: 'font-weight:700'}, svg, a);
  });
  series.forEach(s => {
    const pts = s.valores.map((v, i) => v === null ? null : [x(i), y(v)]);
    const d = pts.reduce((t, p, i) => p ? t + (t && pts[i - 1] ? ' L' : ' M') + p[0] + ',' + p[1] : t, '');
    nodo('path', {d, fill: 'none', stroke: s.color, 'stroke-width': 2.5}, svg);
    pts.forEach((p, i) => { if (p) nodo('circle', {cx: p[0], cy: p[1], r: 3.5, fill: '#fff', stroke: s.color, 'stroke-width': 2}, svg); });
    const u = s.valores.map((v, i) => [v, i]).filter(([v]) => v !== null).pop();
    if (u) etiquetaFinal(svg, Math.min(x(u[1]), w - 30), y(u[0]), fmt.etiqueta(u[0]), s.color);
  });
  meses.forEach(([a, m], i) => {
    const g = nodo('g', {}, svg);
    nodo('rect', {x: x(i) - paso / 2, y: mt, width: paso, height: h - mt - mb, fill: 'transparent'}, g);
    ayuda(g, nomMes(a, m) + series.map(s => '\n' + s.nombre + ': ' + (s.valores[i] === null ? '—' : fmt.ayuda(s.valores[i]))).join(''));
  });
}

function graficoBarrasH(id, items) {
  if (!items.length) return sinDatos(id, 200);
  const fila = 30;
  const {svg, w, ayuda} = lienzo(id, items.length * fila + 26, 'Ventas por producto');
  const ml = Math.min(150, w * 0.4), mr = 46;
  const maxCar = Math.floor((ml - 10) / 6.8);
  const max = Math.max(...items.map(r => r.valor), 1);
  const t = marcas(0, max, 4), hi = t[t.length - 1];
  const x = v => ml + Math.max(0, v) / hi * (w - ml - mr);
  t.forEach(v => {
    nodo('line', {x1: x(v), x2: x(v), y1: 0, y2: items.length * fila, stroke: '#e6eef1'}, svg);
    nodo('text', {x: x(v), y: items.length * fila + 16, 'text-anchor': 'middle'}, svg, miles(v).replace('.0', ''));
  });
  const total = suma(items, r => r.valor);
  items.forEach((r, i) => {
    const g = nodo('g', {transform: 'translate(0,' + i * fila + ')'}, svg);
    const nom = r.nombre.length > maxCar ? r.nombre.slice(0, maxCar - 1) + '…' : r.nombre;
    nodo('text', {x: ml - 8, y: 19, 'text-anchor': 'end', style: 'fill:#3c3d3b'}, g, nom);
    nodo('rect', {x: ml, y: 6, height: 19, rx: 2, width: Math.max(2, x(r.valor) - ml), fill: ['#1a7db8', '#1f8cbd', '#2299c1', '#2bb5c9', '#7fd3df', '#c3e2ee'][Math.min(i, 5)]}, g);
    nodo('text', {x: x(r.valor) + 5, y: 19, style: 'fill:#3c3d3b'}, g, miles(r.valor));
    nodo('rect', {x: 0, y: 0, width: w, height: fila, fill: 'transparent'}, g);
    ayuda(g, r.nombre + '\n' + soles(r.valor) + (total ? '\n' + pct(r.valor / total) + ' del total' : ''));
  });
}

function graficoDona(id, items, centro1, centro2) {
  const caja = $(id);
  caja.replaceChildren();
  const total = suma(items, r => Math.max(0, r.valor));
  if (!total) { caja.textContent = 'Sin datos de ventas para el mes'; return; }
  const tam = 200, rad = 92, gros = 40, c = tam / 2;
  const svg = nodo('svg', {width: tam, height: tam, viewBox: `0 0 ${tam} ${tam}`, role: 'img', 'aria-label': 'Participación por tipo de cliente'}, caja);
  let ang = -Math.PI / 2;
  const tip = el('div', {class: 'tip'}); tip.hidden = true;
  items.forEach((r, i) => {
    const f = Math.max(0, r.valor) / total;
    if (!f) return;
    const a2 = ang + f * Math.PI * 2 - (f === 1 ? 0.0001 : 0);
    const p = (a, rr) => [c + rr * Math.cos(a), c + rr * Math.sin(a)];
    const [x1, y1] = p(ang, rad), [x2, y2] = p(a2, rad), [x3, y3] = p(a2, rad - gros), [x4, y4] = p(ang, rad - gros);
    const big = a2 - ang > Math.PI ? 1 : 0;
    const seg = nodo('path', {d: `M${x1},${y1} A${rad},${rad} 0 ${big} 1 ${x2},${y2} L${x3},${y3} A${rad - gros},${rad - gros} 0 ${big} 0 ${x4},${y4} Z`, fill: COLORES[i % COLORES.length], stroke: '#fff', 'stroke-width': 1.5}, svg);
    if (f >= 0.06) {
      const [tx, ty] = p((ang + a2) / 2, rad - gros / 2);
      nodo('text', {x: tx, y: ty + 4, 'text-anchor': 'middle', style: 'fill:' + (i < 3 || i === 4 ? '#fff' : '#3c3d3b') + ';font-size:11.5px;font-weight:700'}, svg, pct(f));
    }
    seg.addEventListener('pointermove', ev => {
      tip.hidden = false; tip.textContent = r.nombre + '\n' + soles(r.valor) + '\n' + pct(f);
      const b = caja.getBoundingClientRect();
      tip.style.left = (ev.clientX - b.left + 12) + 'px'; tip.style.top = (ev.clientY - b.top - 30) + 'px';
    });
    seg.addEventListener('pointerleave', () => { tip.hidden = true; });
    ang = a2;
  });
  nodo('text', {x: c, y: c - 12, 'text-anchor': 'middle', style: 'fill:#17507e;font-size:14.5px;font-weight:700'}, svg, 'S/');
  nodo('text', {x: c, y: c + 6, 'text-anchor': 'middle', style: 'fill:#17507e;font-size:18.5px;font-weight:800'}, svg, centro1);
  nodo('text', {x: c, y: c + 22, 'text-anchor': 'middle', style: 'fill:#6d6e6c;font-size:11.5px'}, svg, centro2);
  const leg = el('div', {class: 'dona-leg'});
  items.forEach((r, i) => leg.append(el('div', {}, el('span', {class: 'sw', style: 'background:' + COLORES[i % COLORES.length]}),
    el('span', {text: titulo(r.nombre)}), el('b', {text: pct(Math.max(0, r.valor) / total)}))));
  caja.append(leg, tip);
}

// Cuentas 10 agrupadas por banco (BBVA MN y BBVA ME = BBVA)
const COLOR_BANCO = {BBVA: '#2573b4', BCP: '#2bb5c9', Scotiabank: '#17507e', Otros: '#9d9d9c'};
const bancoDe = s => /BBVA/i.test(s.nombre) ? 'BBVA' : /BCP|CREDITO/i.test(s.nombre) ? 'BCP' : /SCOTIA/i.test(s.nombre) ? 'Scotiabank' : 'Otros';
const saldosMes = (a, m) => st.saldos.filter(s => s.anio === a && s.mes === m);
function graficoSaldos(id, meses) {
  const h = 250, ml = 40, mt = 26, mb = 34, mr = 18;
  const d = meses.map(([a, m]) => ({a, m, l: saldosMes(a, m), f: flujoMes(a, m)})).filter(x => x.l.length && x.f);
  const ley = $('ly_' + id);
  ley.replaceChildren();
  if (!d.length) return sinDatos(id, h);
  const {svg, w, ayuda} = lienzo(id, h, 'Saldo de caja y bancos por mes');
  d.forEach(x => { x.b = Object.keys(COLOR_BANCO).map(b => [b, suma(x.l.filter(s => bancoDe(s) === b), s => s.saldo)]).filter(([, v]) => Math.abs(v) >= 0.005); });
  Object.keys(COLOR_BANCO).filter(b => d.some(x => x.b.some(y => y[0] === b))).forEach(b =>
    ley.append(el('span', {}, el('span', {class: 'sw', style: 'background:' + COLOR_BANCO[b]}), b === 'Otros' ? 'Fondos fijos y otros' : b)));
  const y = ejes(svg, w - mr, h, Math.min(0, ...d.map(x => suma(x.b, ([, v]) => Math.min(0, v)) / 1000)),
    Math.max(1, ...d.map(x => suma(x.b, ([, v]) => Math.max(0, v)) / 1000)), ml, mt, mb);
  const paso = (w - ml - mr) / d.length, ancho = Math.min(paso * 0.62, 44);
  const cx = i => ml + i * paso + paso / 2;
  d.forEach((x, i) => {
    const g = nodo('g', {}, svg);
    let arriba = 0, abajo = 0;
    x.b.forEach(([b, v0]) => {
      const v = v0 / 1000, desde = v > 0 ? arriba : abajo, hasta = desde + v;
      nodo('rect', {x: cx(i) - ancho / 2, width: ancho, y: Math.min(y(desde), y(hasta)), height: Math.abs(y(desde) - y(hasta)), fill: COLOR_BANCO[b]}, g);
      if (v > 0) arriba = hasta; else abajo = hasta;
    });
    if (paso > 22) nodo('text', {x: cx(i), y: y(arriba) - 5, 'text-anchor': 'middle', style: 'font-weight:700'}, g, incognito ? '•••' : String(Math.round(x.f.saldo_final / 1000)));
    nodo('text', {x: cx(i), y: h - 18, 'text-anchor': 'middle'}, g, MESES[x.m - 1]);
    if (i === 0 || x.m === 1) nodo('text', {x: cx(i), y: h - 5, 'text-anchor': 'middle', style: 'font-weight:700'}, g, x.a);
    nodo('rect', {x: cx(i) - paso / 2, y: mt, width: paso, height: h - mt - mb, fill: 'transparent'}, g);
    ayuda(g, nomMes(x.a, x.m) + '\n' + x.l.map(c => c.nombre + ': ' + soles(c.saldo)).join('\n') + '\nTotal: ' + soles(x.f.saldo_final));
  });
}

function graficoBarras(id, datos, color, etiqueta, fmt = soles, fmtCorto = corto) {
  const h = 240, ml = 44, mt = 18, mb = 34;
  if (!datos.length) return sinDatos(id, h);
  const {svg, w, ayuda} = lienzo(id, h, etiqueta);
  const y = ejes(svg, w, h, Math.min(0, ...datos.map(r => r.valor)), Math.max(...datos.map(r => r.valor), fmtCorto === corto ? 1 : 4), ml, mt, mb, fmtCorto);
  const paso = (w - ml - 4) / datos.length, ancho = Math.min(paso * 0.65, 60);
  datos.forEach((r, i) => {
    const x = ml + i * paso + (paso - ancho) / 2;
    const g = nodo('g', {}, svg);
    nodo('rect', {x, width: ancho, y: y(Math.max(0, r.valor)), height: Math.abs(y(r.valor) - y(0)), rx: 2, fill: r.valor < 0 ? '#c62828' : color}, g);
    if (ancho > 26) nodo('text', {x: x + ancho / 2, y: y(Math.max(0, r.valor)) - 4, 'text-anchor': 'middle'}, g, fmtCorto(r.valor));
    nodo('text', {x: x + ancho / 2, y: h - 18, 'text-anchor': 'middle'}, g, MESES[r.m - 1]);
    if (i === 0 || r.m === 1) nodo('text', {x: x + ancho / 2, y: h - 5, 'text-anchor': 'middle', style: 'font-weight:700'}, g, r.a);
    nodo('rect', {x, width: ancho, y: mt, height: h - mb - mt, fill: 'transparent'}, g);
    ayuda(g, nomMes(r.a, r.m) + '\n' + fmt(r.valor));
  });
}

function tablaAntiguedad(id, tipo, a, m) {
  const t = $(id);
  t.replaceChildren();
  const l = carteraMes(tipo, a, m);
  cabecera(t, ['<Antigüedad', 'Monto (S/)', '% del Total']);
  const cuerpo = t.createTBody();
  if (!l.length) { celda(cuerpo.insertRow(), 'Sin datos para el mes'); return; }
  const total = suma(l, c => c.importe);
  RANGOS.forEach((nombre, k) => {
    const v = suma(l.filter(c => c.rango === k), c => c.importe);
    const tr = cuerpo.insertRow();
    celda(tr, nombre, 'normal');
    celda(tr, num2(v), v < 0 ? 'neg' : '');
    celda(tr, total ? pct(v / total) : '—');
  });
  const tr = cuerpo.insertRow();
  tr.className = 'total verde';
  celda(tr, 'Total'); celda(tr, num2(total)); celda(tr, '100.0%');
}

/* ---------- Resumen financiero ---------- */
function renderResumen() {
  const P = periodoSel();
  etiquetasComparacion(P);
  if (!P) { $('rp_lista').replaceChildren(el('li', {class: 'alerta', text: 'No hay periodos para el año elegido.'})); return; }
  // m = ultimo mes del periodo (saldos al cierre); pa/pm = periodo de comparacion
  const a = P.a, m = P.ult, pa = P.pa, pm = P.pult;
  const r = resPer(a, P.ms), rp = resPer(pa, P.pms);
  const v = ventasPer(a, P.ms), vp = ventasPer(pa, P.pms);
  const f = flujoMes(a, m), fp = flujoMes(pa, pm);
  const cxc = totCartera('cobrar', a, m), cxcp = totCartera('cobrar', pa, pm);
  const cxp = totCartera('pagar', a, m), cxpp = totCartera('pagar', pa, pm);
  const vsTxt = P.todos ? 'vs. el mismo periodo de ' + pa : 'vs. el mes anterior';
  const fmtK = P.todos ? soles : soles2;   // el acumulado va sin centimos para que quepa en la tarjeta
  const mn = x => x && x.ingresos ? x.utilidad_neta / x.ingresos : null;

  kpi('ventas', v, fmtK); const dv = variacion('ventas', v, vp);
  kpi('ub', r?.utilidad_bruta, fmtK); variacion('ub', r?.utilidad_bruta, rp?.utilidad_bruta);
  kpi('ebitda', r?.ebitda, fmtK); const de = variacion('ebitda', r?.ebitda, rp?.ebitda);
  kpi('flujo', f?.saldo_final, fmtK); variacion('flujo', f?.saldo_final, fp?.saldo_final);
  kpi('cxc', cxc, fmtK); variacion('cxc', cxc, cxcp);
  kpi('cxp', cxp, fmtK); variacion('cxp', cxp, cxpp);
  kpi('mn', mn(r), x => pct(x)); variacion('mn', mn(r), mn(rp), true);

  // Ingresos vs gastos: ultimos 12 meses
  const doce = ultimos(a, m, 12).filter(([x, y]) => hayVentas(x, y) || resMes(x, y));
  graficoLineas('g_ing_gas', doce, [
    {nombre: 'Ingresos', color: '#2573b4', valores: doce.map(([x, y]) => hayVentas(x, y) ? totVentas(x, y) / 1000 : null)},
    {nombre: 'Gastos', color: '#2bb5c9', valores: doce.map(([x, y]) => { const q = resMes(x, y); return q ? (q.costo_ventas + q.gastos_admin + q.gastos_venta) / 1000 : null; })}
  ]);

  // Ventas por producto acumuladas en el anio hasta el mes elegido
  const acum = new Map();
  st.ventas.filter(x => x.anio === a && x.mes <= m).forEach(x => acum.set(x.producto, (acum.get(x.producto) || 0) + x.venta));
  const lista = [...acum].map(([nombre, valor]) => ({nombre: titulo(nombre), valor})).filter(x => Math.abs(x.valor) >= 1).sort((p, q) => q.valor - p.valor);
  const totP = suma(lista, x => x.valor);
  const prods = lista.filter((x, i) => i < 6 && x.valor >= totP * 0.02);
  const resto = suma(lista.filter(x => !prods.includes(x)), x => x.valor);
  if (Math.abs(resto) >= 1) prods.push({nombre: 'Otros', valor: resto});
  $('sg_prod').textContent = 'Acumulado ' + (m === 1 ? 'enero' : 'Ene – ' + MESES[m - 1]) + ' ' + a + ' (S/ miles)';
  graficoBarrasH('g_prod', prods);

  // Tipo de cliente del periodo
  const cli = new Map();
  ventasLista(a, P.ms).forEach(x => cli.set(x.tipo_cliente, (cli.get(x.tipo_cliente) || 0) + x.venta));
  const clientes = [...cli].map(([nombre, valor]) => ({nombre, valor})).filter(x => x.valor > 0).sort((p, q) => q.valor - p.valor);
  $('sg_cli').textContent = '% de ventas netas (' + textoPer(P) + ')';
  graficoDona('g_cli', clientes, v !== null ? miles(v) + ' mil' : '—', 'Ventas Netas');

  graficoSaldos('g_flujo', ultimos(a, m, 12));
  $('sg_aging').textContent = 'Al cierre de ' + nomMes(a, m);
  tablaAntiguedad('tb_aging', 'cobrar', a, m);

  // Resumen del periodo
  $('rp_mes').textContent = '(' + textoPer(P) + ')';
  const li = [];
  if (v !== null) {
    let t = 'Las ventas netas ' + (dv === null ? 'fueron de ' + soles(v) + '.' : (dv >= 0 ? 'crecieron ' : 'cayeron ') + Math.abs(dv).toFixed(1) + '% ' + vsTxt + ', a ' + soles(v) + '.');
    const prev = new Map();
    ventasLista(pa, P.pms).forEach(x => prev.set(x.producto, (prev.get(x.producto) || 0) + x.venta));
    const act = new Map();
    ventasLista(a, P.ms).forEach(x => act.set(x.producto, (act.get(x.producto) || 0) + x.venta));
    const mov = [...new Set([...act.keys(), ...prev.keys()])].map(p => ({p, d: (act.get(p) || 0) - (prev.get(p) || 0), ant: prev.get(p) || 0}))
      .filter(x => dv === null ? false : (dv >= 0 ? x.d > 0 : x.d < 0)).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 2);
    if (mov.length) t += ' ' + (dv >= 0 ? 'Impulsadas' : 'Explicado principalmente') + ' por ' + mov.map(x => titulo(x.p) +
      (x.ant > 0 ? ' (' + (x.d >= 0 ? '+' : '−') + Math.abs(x.d / x.ant * 100).toFixed(1) + '%)' : '')).join(' y ') + '.';
    li.push([t]);
  }
  if (r) li.push(['El EBITDA ' + (de === null ? 'fue de ' + soles(r.ebitda) : (de >= 0 ? 'aumentó ' : 'disminuyó ') + Math.abs(de).toFixed(1) + '%, a ' + soles(r.ebitda)) +
    ', con un margen de ' + (r.ingresos ? pct(r.ebitda / r.ingresos) : '—') + (rp && rp.ingresos ? ' (' + ((r.ebitda / r.ingresos - rp.ebitda / rp.ingresos) >= 0 ? '+' : '−') + Math.abs((r.ebitda / r.ingresos - rp.ebitda / rp.ingresos) * 100).toFixed(1) + ' p.p.)' : '') + '.']);
  if (f) {
    const ini = P.todos ? flujoMes(a, Math.min(...P.ms)) : null;
    const delta = P.todos ? (ini ? f.saldo_final - ini.saldo_inicial : null) : f.neto;
    li.push(['Caja y bancos cerró ' + (P.todos ? nomMes(a, m) + ' ' : '') + 'en ' + soles(f.saldo_final) +
      (delta === null ? '.' : ', ' + soles(Math.abs(delta)) + (delta >= 0 ? ' más' : ' menos') + (P.todos ? ' que al inicio del año.' : ' que el mes anterior.'))]);
  }
  if (cxc) {
    const venc = suma(carteraMes('cobrar', a, m).filter(c => c.rango >= 2), c => c.importe);
    if (venc > 0) li.push(['Al cierre de ' + nomMes(a, m) + ', el ' + pct(venc / cxc) + ' de las cuentas por cobrar (' + soles(venc) + ') tiene más de 30 días de vencido.', venc / cxc > 0.2 ? 'alerta' : '']);
  }
  const pre = prelimDe(P);
  if (pre.length) li.push([(P.todos ? pre.map(x => nomMes(a, x)).join(', ') + ': cifras' : 'Mes con cifras') + ' preliminares, falta el asiento de costo de ventas en TSI.', 'alerta']);
  $('rp_lista').replaceChildren(...li.map(([t, c]) => el('li', {class: c || '', text: ocultarTexto(t)})));
}

/* ---------- Ventas ---------- */
function matrizMeses(id, filas, meses, valor, decimales = false) {
  const t = $(id);
  t.replaceChildren();
  cabecera(t, ['<' + filas.titulo, ...meses.map(m => MESES[m - 1]), 'Total', '%']);
  const cuerpo = t.createTBody();
  const total = suma(filas.datos, valor);
  const f = v => decimales ? num2(v) : num(v);
  filas.claves.forEach(k => {
    const tr = cuerpo.insertRow();
    celda(tr, k, 'normal');
    const dk = filas.datos.filter(x => x[filas.campo] === k);
    meses.forEach(m => { const v = suma(dk.filter(x => x.mes === m), valor); celda(tr, v ? f(v) : '–', v < 0 ? 'neg' : ''); });
    const tk = suma(dk, valor);
    celda(tr, f(tk)); celda(tr, total ? pct(tk / total) : '—');
  });
  const tr = cuerpo.insertRow(); tr.className = 'total';
  celda(tr, 'Total');
  meses.forEach(m => celda(tr, f(suma(filas.datos.filter(x => x.mes === m), valor))));
  celda(tr, f(total)); celda(tr, '100%');
}

function renderVentas() {
  const a = st.anio;
  const datos = st.ventas.filter(x => x.anio === a);
  const meses = [...new Set(datos.map(x => x.mes))].sort((x, y) => x - y);
  $('sg_vmes').textContent = 'Año ' + a + ', S/ (cubo de ventas de TSI, neto de notas de crédito)';
  graficoBarras('g_vmes', meses.map(m => ({a, m, valor: suma(datos.filter(x => x.mes === m), x => x.venta)})), '#2573b4', 'Ventas netas por mes');
  const orden = campo => {
    const tot = new Map();
    datos.forEach(x => tot.set(x[campo], (tot.get(x[campo]) || 0) + x.venta));
    return [...tot].sort((p, q) => q[1] - p[1]).map(([k]) => k);
  };
  matrizMeses('tb_v_prod', {titulo: 'Producto', campo: 'producto', claves: orden('producto'), datos}, meses, x => x.venta);
  matrizMeses('tb_v_cli', {titulo: 'Tipo de cliente', campo: 'tipo_cliente', claves: orden('tipo_cliente'), datos}, meses, x => x.venta);
  matrizMeses('tb_v_uni', {titulo: 'Producto', campo: 'producto', claves: orden('producto'), datos}, meses, x => x.cantidad);
}

/* ---------- Estado de resultados ---------- */
function renderEERR() {
  const t = $('tb_eerr');
  t.replaceChildren();
  const res = st.resultados.filter(r => r.anio === st.anio).sort((x, y) => x.mes - y.mes);
  cabecera(t, ['<Concepto', ...res.flatMap(r => [MESES[r.mes - 1] + (r.preliminar ? '*' : ''), '%']), 'Total', '%']);
  const cuerpo = t.createTBody();
  const L = [['Ingresos', 'ingresos'], ['Costo de ventas', 'costo_ventas', -1], ['Utilidad bruta', 'utilidad_bruta', 1, 'subt'],
    ['Gastos administrativos', 'gastos_admin', -1], ['Gastos de venta', 'gastos_venta', -1], ['Utilidad operativa', 'utilidad_operativa', 1, 'subt'],
    ['Depreciación y amortización', 'depreciacion'], ['EBITDA', 'ebitda', 1, 'subt'], ['Otros ingresos y gastos', 'otros_ingresos_gastos'],
    ['Utilidad antes de impuestos', 'utilidad_antes_impuestos', 1, 'subt'], ['Impuesto a la renta', 'impuesto_renta', -1], ['Utilidad neta', 'utilidad_neta', 1, 'total'],
    ['Margen neto', null]];
  // Importe y, al costado, su % sobre los ingresos del mismo mes (analisis vertical)
  const ingTotal = suma(res, r => r.ingresos);
  const conPct = (tr, v, ing) => { celda(tr, num(v), v < 0 ? 'neg' : ''); celda(tr, ing ? pct(v / ing + 0) : '—', 'pct-ing'); };
  L.forEach(([nom, k, signo = 1, clase]) => {
    const tr = cuerpo.insertRow();
    if (clase) tr.className = clase;
    celda(tr, nom, clase ? '' : 'normal');
    if (!k) {
      res.forEach(r => { celda(tr, ''); celda(tr, r.ingresos ? pct(r.utilidad_neta / r.ingresos) : '—', 'pct-ing'); });
      celda(tr, ''); celda(tr, ingTotal ? pct(suma(res, r => r.utilidad_neta) / ingTotal) : '—', 'pct-ing');
      return;
    }
    res.forEach(r => conPct(tr, signo * r[k], r.ingresos));
    conPct(tr, signo * suma(res, r => r[k]), ingTotal);
  });
}

/* ---------- Indicadores de gestion ---------- */
// Saldo promedio del mes (cierre anterior + cierre actual) / flujo del mes x dias del mes.
// Dias de inventario y de pago usan el costo de ventas: no se calculan en meses preliminares (sin costo en TSI).
const gestionMes = (a, m) => st.gestion.find(g => g.anio === a && g.mes === m);
const diasTxt = v => v === null ? '—' : incognito ? OCULTO : String(Math.round(v) + 0);
function indicadoresMes(a, m) {
  const r = resMes(a, m), g = gestionMes(a, m);
  if (!r) return null;
  const p = periodoDe(a, m), dias = new Date(a, m, 0).getDate();
  const gp = gestionMes(...mesAnt(a, m)) || g;
  const prom = k => g ? (g[k] + gp[k]) / 2 : null;
  const conCosto = !(p && p.preliminar) && r.costo_ventas > 0;
  const x = {a, m, dias, r, g, preliminar: !!(p && p.preliminar), conCosto,
    inv: prom('existencias'), cxc: prom('cxc'), cxp: prom('cxp'),
    dio: g && conCosto ? prom('existencias') / r.costo_ventas * dias : null,
    dso: g && r.ingresos > 0 ? prom('cxc') / r.ingresos * dias : null,
    dpo: g && conCosto ? prom('cxp') / r.costo_ventas * dias : null,
    mb: r.ingresos ? r.utilidad_bruta / r.ingresos : null, mo: r.ingresos ? r.utilidad_operativa / r.ingresos : null,
    me: r.ingresos ? r.ebitda / r.ingresos : null, mn: r.ingresos ? r.utilidad_neta / r.ingresos : null};
  x.cce = x.dio !== null && x.dso !== null && x.dpo !== null ? x.dio + x.dso - x.dpo : null;
  return x;
}
// Acumulado de varios meses: saldo promedio de los meses / flujo acumulado x dias acumulados
function indicadoresPeriodo(l) {
  if (!l.length) return null;
  const tot = (f, sub = l) => suma(sub, f);
  const cc = l.filter(x => x.conCosto && x.g), cg = l.filter(x => x.g && x.r.ingresos > 0);
  const ratio = (sub, k, flujo) => {
    const den = tot(x => x.r[flujo], sub);
    return sub.length && den > 0 ? tot(x => x[k], sub) / sub.length / den * tot(x => x.dias, sub) : null;
  };
  const ing = tot(x => x.r.ingresos), dv = f => ing ? tot(x => x.r[f]) / ing : null;
  const x = {dio: ratio(cc, 'inv', 'costo_ventas'), dso: ratio(cg, 'cxc', 'ingresos'), dpo: ratio(cc, 'cxp', 'costo_ventas'),
    mb: dv('utilidad_bruta'), mo: dv('utilidad_operativa'), me: dv('ebitda'), mn: dv('utilidad_neta')};
  x.cce = x.dio !== null && x.dso !== null && x.dpo !== null ? x.dio + x.dso - x.dpo : null;
  return x;
}
// Variacion en dias contra el mes anterior; "mejor" indica si conviene que suba o baje
function variacionDias(id, act, ant, mejor) {
  const d = $('d_' + id);
  if (act === null || ant === null || act === undefined || ant === undefined) { d.textContent = 'Sin comparación'; d.className = 'kpi-d'; return; }
  const v = Math.round(act) - Math.round(ant);
  d.textContent = incognito ? OCULTO : v === 0 ? 'Sin cambio' : (v > 0 ? '▲ +' : '▼ −') + Math.abs(v) + ' días';
  d.className = 'kpi-d ' + (incognito || v === 0 ? '' : (v > 0) === (mejor === 'sube') ? 'sube' : 'baja');
}
function renderGestion() {
  const P = periodoSel();
  etiquetasComparacion(P);
  const a = st.anio, m = P ? P.ult : null;
  let x = null, xp = null;
  if (P && P.todos) {   // acumulado del anio, solo meses cerrados, vs. los mismos meses del anio anterior
    const cerrados = P.ms.filter(mm => !(periodoDe(a, mm) || {}).preliminar);
    const lista = yr => cerrados.map(mm => indicadoresMes(yr, mm)).filter(Boolean);
    x = indicadoresPeriodo(lista(a)); xp = indicadoresPeriodo(lista(a - 1));
  } else if (m) { x = indicadoresMes(a, m); xp = indicadoresMes(...mesAnt(a, m)); }
  [['dio', 'baja'], ['dso', 'baja'], ['dpo', 'sube'], ['cce', 'baja']].forEach(([k, mejor]) => {
    $('k_' + k).textContent = x ? diasTxt(x[k]) + (x[k] === null ? '' : ' días') : '—';
    variacionDias(k, x?.[k] ?? null, xp?.[k] ?? null, mejor);
  });
  ['mb', 'mo', 'me', 'mn'].forEach(k => { kpi('g' + k, x?.[k] ?? null, pct); variacion('g' + k, x?.[k] ?? null, xp?.[k] ?? null, true); });
  $('sg_gestion_k').textContent = P && P.todos ? 'Año ' + a + ' acumulado, solo meses cerrados (sin preliminares)' : m ? nomMes(a, m) + (x && x.preliminar ?': mes preliminar, sin costo de ventas en TSI; los días de inventario y de pago no se calculan.' : '') : '';
  const doce = ultimos(a, m || 12, 12).filter(([p, q]) => resMes(p, q));
  const L = doce.map(([p, q]) => indicadoresMes(p, q));
  graficoLineas('g_dias', doce, [
    {nombre: 'Inventario', color: '#2573b4', valores: L.map(z => z.dio)}, {nombre: 'Cobranza', color: '#2bb5c9', valores: L.map(z => z.dso)},
    {nombre: 'Pago', color: '#9d9d9c', valores: L.map(z => z.dpo)}, {nombre: 'Ciclo de caja', color: '#17507e', valores: L.map(z => z.cce)}
  ], {eje: v => incognito ? '•••' : String(Math.round(v)), etiqueta: diasTxt, ayuda: v => diasTxt(v) + ' días'});
  graficoLineas('g_margenes', doce, [
    {nombre: 'Bruto', color: '#2573b4', valores: L.map(z => z.mb === null ? null : z.mb * 100)}, {nombre: 'Operativo', color: '#2bb5c9', valores: L.map(z => z.mo === null ? null : z.mo * 100)},
    {nombre: 'EBITDA', color: '#9d9d9c', valores: L.map(z => z.me === null ? null : z.me * 100)}, {nombre: 'Neto', color: '#17507e', valores: L.map(z => z.mn === null ? null : z.mn * 100)}
  ], {eje: v => incognito ? '•••' : Math.round(v) + '%', etiqueta: v => pct(v / 100), ayuda: v => pct(v / 100)});

  // Tabla del anio
  const meses = st.resultados.filter(r => r.anio === a).map(r => indicadoresMes(a, r.mes)).filter(Boolean);
  const t = $('tb_gestion');
  t.replaceChildren();
  cabecera(t, ['<Indicador', ...meses.map(z => MESES[z.m - 1] + (z.preliminar ? '*' : '')), 'Año']);
  const anual = indicadoresPeriodo(meses.filter(z => !z.preliminar));   // el anio solo con meses cerrados
  const cuerpo = t.createTBody();
  const titulo = txt => { const tr = cuerpo.insertRow(); tr.className = 'seccion'; celda(tr, txt).colSpan = meses.length + 2; };
  const fila = (nom, f, fa, clase) => {
    const tr = cuerpo.insertRow();
    if (clase) tr.className = clase;
    celda(tr, nom, clase ? '' : 'normal');
    meses.forEach(z => celda(tr, f(z)));
    celda(tr, fa);
  };
  const ult = meses.length ? meses[meses.length - 1].g : null;
  titulo('Saldos al cierre (S/)');
  [['Existencias', 'existencias'], ['Cuentas por cobrar comerciales', 'cxc'], ['Cuentas por pagar comerciales', 'cxp']].forEach(([nom, k]) =>
    fila(nom, z => z.g ? num(z.g[k]) : '—', ult ? num(ult[k]) : '—'));
  titulo('Plazos promedio (días)');
  fila('Inmovilización de existencias', z => diasTxt(z.dio), diasTxt(anual?.dio ?? null));
  fila('Cobranza', z => diasTxt(z.dso), diasTxt(anual?.dso ?? null));
  fila('Pago', z => diasTxt(z.dpo), diasTxt(anual?.dpo ?? null));
  fila('Ciclo de conversión del efectivo (CCE)', z => diasTxt(z.cce), diasTxt(anual?.cce ?? null), 'subt');
  titulo('Márgenes sobre ingresos');
  const pm = v => v === null ? '—' : pct(v);
  fila('Margen bruto', z => pm(z.mb), pm(anual?.mb ?? null));
  fila('Margen operativo', z => pm(z.mo), pm(anual?.mo ?? null));
  fila('Margen EBITDA', z => pm(z.me), pm(anual?.me ?? null));
  fila('Margen neto', z => pm(z.mn), pm(anual?.mn ?? null), 'subt');
}

/* ---------- Flujo de caja: saldos de la cuenta 10 ---------- */
function renderFlujo() {
  const a = st.anio;
  const d = st.flujo.filter(f => f.anio === a);
  $('sg_flujo2').textContent = 'Año ' + a + ', saldo al cierre de cada mes (S/ miles)';
  graficoSaldos('g_flujo2', d.map(f => [f.anio, f.mes]));
  const t = $('tb_flujo');
  t.replaceChildren();
  cabecera(t, ['<Cuenta', ...d.map(f => MESES[f.mes - 1])]);
  const cuerpo = t.createTBody();
  const fila = (nom, valor, clase) => {
    const tr = cuerpo.insertRow();
    if (clase) tr.className = clase;
    celda(tr, nom, clase ? '' : 'normal');
    d.forEach(f => { const v = valor(f); celda(tr, num(v), v < 0 ? 'neg' : ''); });
  };
  const cuentas = new Map(st.saldos.filter(s => s.anio === a).map(s => [s.cuenta, s.nombre]));
  const saldo = (f, si) => suma(saldosMes(a, f.mes).filter(si), s => s.saldo);
  const lineas = si => [...cuentas].filter(([c]) => si(c)).sort(([x], [y]) => x.localeCompare(y))
    .forEach(([c, nom]) => fila(nom + ' (' + c + ')', f => saldo(f, s => s.cuenta === c)));
  const banco = c => c.startsWith('104');
  lineas(banco);
  fila('Total bancos', f => saldo(f, s => banco(s.cuenta)), 'subt');
  lineas(c => !banco(c));
  fila('Total caja y bancos', f => f.saldo_final, 'total');
  fila('Variación del mes', f => f.neto);
}

/* ---------- Cuentas por cobrar / pagar ---------- */
function renderCartera(vista) {
  const tipo = vista === 'cxc' ? 'cobrar' : 'pagar';
  const P = periodoSel();
  const a = st.anio, m = P ? P.ult : null;   // con "Todos": antigüedad al cierre del último mes del año
  $('sg_' + vista).textContent = m ? 'Al cierre de ' + nomMes(a, m) : '';
  tablaAntiguedad('tb_' + vista + '_aging', tipo, a, m);
  const meses = [...new Set(st.cartera.filter(c => c.tipo === tipo && c.anio === a).map(c => c.mes))].sort((x, y) => x - y);
  graficoBarras('g_' + vista, meses.map(mm => ({a, m: mm, valor: totCartera(tipo, a, mm)})), vista === 'cxc' ? '#2573b4' : '#2bb5c9', 'Saldo por mes');
  const t = $('tb_' + vista);
  t.replaceChildren();
  cabecera(t, ['<Antigüedad', ...meses.map(mm => MESES[mm - 1])]);
  const cuerpo = t.createTBody();
  RANGOS.forEach((nom, k) => {
    const tr = cuerpo.insertRow();
    celda(tr, nom, 'normal');
    meses.forEach(mm => { const v = suma(carteraMes(tipo, a, mm).filter(c => c.rango === k), c => c.importe); celda(tr, v ? num(v) : '–', v < 0 ? 'neg' : ''); });
  });
  const tr = cuerpo.insertRow(); tr.className = 'total';
  celda(tr, 'Total');
  meses.forEach(mm => celda(tr, num(totCartera(tipo, a, mm))));
  const tr2 = cuerpo.insertRow();
  celda(tr2, 'Documentos', 'normal');
  meses.forEach(mm => celda(tr2, suma(carteraMes(tipo, a, mm), c => c.documentos)));
}

/* ============================ MODO INCOGNITO ============================ */
$('b_modo').addEventListener('click', () => {
  if (!modoIncognito()) {
    localStorage.setItem(MODO_KEY, '1');
    aplicarModo();
    if (st.user) renderTab();
    toast('Modo incógnito activado: las cifras quedan ocultas.');
    return;
  }
  abrirForm({
    titulo: 'Salir del modo incógnito',
    boton: 'Mostrar todo',
    campos: [{name: 'clave', label: 'Contraseña de ' + (st.user?.email || 'su usuario'), type: 'password', required: true,
      ayuda: 'Para volver a ver las cifras confirme su contraseña.'}],
    guardar: async v => {
      const {error} = await sb.auth.signInWithPassword({email: st.user.email, password: v.clave});
      if (error) { $('dlg_error').textContent = 'Contraseña incorrecta.'; return false; }
      localStorage.removeItem(MODO_KEY);
      aplicarModo();
      renderTab();
      toast('Se muestran de nuevo las cifras.');
      return true;
    }
  });
});
aplicarModo();

/* ======================= LIBRO DE RECLAMACIONES ======================= */
const ESTADO_REC = {pendiente: 'Pendiente', en_proceso: 'En proceso', atendido: 'Atendido'};
const diaTxt = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('es-PE', {day: '2-digit', month: '2-digit', year: 'numeric'}) : '—';
const recVencido = r => r.estado !== 'atendido' && r.en_plazo === false;

function filtrarReclamos(conEstado = true) {
  const marca = $('r_marca').value, estado = $('r_estado').value, q = $('r_buscar').value.trim().toLowerCase();
  return st.reclamos.filter(r => {
    if (Number(r.fecha_dia.slice(0, 4)) !== st.anio) return false;
    if (marca && r.marca !== marca) return false;
    if (conEstado && estado === 'abiertos' && r.estado === 'atendido') return false;
    if (conEstado && estado === 'vencidos' && !recVencido(r)) return false;
    if (conEstado && estado === 'atendido' && r.estado !== 'atendido') return false;
    if (q && ![r.codigo, r.nombre, r.correo, r.detalle, r.producto, r.nro_documento].some(t => (t || '').toLowerCase().includes(q))) return false;
    return true;
  });
}

function renderReclamos() {
  // Marcas disponibles (por defecto Premium Pharma si existe)
  const sm = $('r_marca'), previa = sm.dataset.listo ? sm.value : null;
  const marcas = [...new Set(st.reclamos.map(r => r.marca))].sort();
  sm.replaceChildren(el('option', {value: '', text: 'Todas'}), ...marcas.map(m => el('option', {value: m, text: m})));
  sm.value = previa !== null && (previa === '' || marcas.includes(previa)) ? previa : (marcas.includes('Premium Pharma') ? 'Premium Pharma' : '');
  sm.dataset.listo = '1';

  const base = filtrarReclamos(false), lista = filtrarReclamos(true);
  const abiertos = base.filter(r => r.estado !== 'atendido'), vencidos = base.filter(recVencido);
  const atendidos = base.filter(r => r.estado === 'atendido');
  const aTiempo = atendidos.filter(r => r.en_plazo).length;
  const dias = atendidos.map(r => (new Date(r.fecha_respuesta + 'T12:00:00') - new Date(r.fecha_dia + 'T12:00:00')) / 864e5);
  $('k_rtotal').textContent = base.length;
  const plural = (n, a, b) => n + ' ' + (n === 1 ? a : b);
  $('s_rtotal').textContent = plural(base.filter(r => r.tipo === 'reclamo').length, 'reclamo', 'reclamos') + ' · ' + plural(base.filter(r => r.tipo === 'queja').length, 'queja', 'quejas');
  $('k_rpend').textContent = abiertos.length;
  const proximo = abiertos.filter(r => !recVencido(r)).sort((a, b) => a.dias_restantes - b.dias_restantes)[0];
  $('s_rpend').textContent = proximo ? 'el más próximo vence en ' + plural(proximo.dias_restantes, 'día hábil', 'días hábiles') : 'sin reclamos por atender';
  $('k_rvenc').textContent = vencidos.length;
  $('k_rvenc').style.color = vencidos.length ? 'var(--neg)' : '';
  $('k_rtiempo').textContent = atendidos.length ? Math.round(aTiempo / atendidos.length * 100) + '%' : '—';
  $('s_rtiempo').textContent = atendidos.length ? aTiempo + ' de ' + plural(atendidos.length, 'atendido', 'atendidos') : 'aún no hay atendidos';
  $('k_rdias').textContent = dias.length ? (dias.reduce((a, b) => a + b, 0) / dias.length).toFixed(1) : '—';

  const titMarca = $('r_marca').value || 'todas las marcas';
  $('sg_rmes').textContent = 'Año ' + st.anio + ', ' + titMarca;
  const hoy = new Date();
  const ultimo = st.anio < hoy.getFullYear() ? 12 : hoy.getMonth() + 1;
  graficoBarras('g_rmes', Array.from({length: ultimo}, (_, i) => ({a: st.anio, m: i + 1,
    valor: base.filter(r => Number(r.fecha_dia.slice(5, 7)) === i + 1).length})), '#2573b4', 'Reclamos por mes',
    v => v + (v === 1 ? ' reclamo' : ' reclamos'), v => String(v));

  // Tabla por marca
  $('sg_rmarca').textContent = 'Año ' + st.anio;
  const t = $('tb_rmarca'); t.replaceChildren();
  cabecera(t, ['<Marca', 'Total', 'Por atender', 'Vencidos', 'Atendidos']);
  const cu = t.createTBody();
  const delAnio = st.reclamos.filter(r => Number(r.fecha_dia.slice(0, 4)) === st.anio);
  const porMarca = [...new Set(delAnio.map(r => r.marca))].sort();
  porMarca.forEach(m => {
    const l = delAnio.filter(r => r.marca === m), tr = cu.insertRow();
    celda(tr, m, 'normal'); celda(tr, l.length); celda(tr, l.filter(r => r.estado !== 'atendido').length);
    celda(tr, l.filter(recVencido).length, l.some(recVencido) ? 'neg' : ''); celda(tr, l.filter(r => r.estado === 'atendido').length);
  });
  if (!porMarca.length) celda(cu.insertRow(), 'Todavía no hay reclamos este año.');
  else { const tr = cu.insertRow(); tr.className = 'total verde'; celda(tr, 'Total'); celda(tr, delAnio.length);
    celda(tr, delAnio.filter(r => r.estado !== 'atendido').length); celda(tr, delAnio.filter(recVencido).length); celda(tr, delAnio.filter(r => r.estado === 'atendido').length); }

  // Lista
  const tb = $('tb_rec'); tb.replaceChildren();
  cabecera(tb, ['<Código', '<Fecha', '<Marca', '<Tipo', '<Cliente', '<Detalle', '<Plazo', '<Estado']);
  const cb = tb.createTBody();
  lista.forEach(r => {
    const tr = cb.insertRow();
    tr.tabIndex = 0;
    tr.addEventListener('click', () => abrirReclamo(r));
    tr.addEventListener('keydown', ev => { if (ev.key === 'Enter') abrirReclamo(r); });
    celda(tr, r.codigo, 'izq');
    celda(tr, diaTxt(r.fecha_dia), 'izq');
    celda(tr, r.marca, 'izq normal');
    celda(tr, r.tipo === 'queja' ? 'Queja' : 'Reclamo', 'izq normal');
    celda(tr, r.nombre, 'izq normal');
    celda(tr, r.detalle, 'txt normal');
    celda(tr, r.estado === 'atendido' ? (r.en_plazo ? 'Respondido a tiempo' : 'Respondido fuera de plazo')
      : recVencido(r) ? 'Venció el ' + diaTxt(r.fecha_limite) : r.dias_restantes + ' días hábiles (vence ' + diaTxt(r.fecha_limite) + ')', 'izq normal');
    celda(tr, el('span', {class: 'pill ' + (recVencido(r) ? 'vencido' : r.estado), text: recVencido(r) ? 'Vencido' : ESTADO_REC[r.estado]}), 'izq');
  });
  if (!lista.length) celda(cb.insertRow(), st.reclamos.length ? 'Ningún reclamo coincide con los filtros.' : 'Todavía no llegan reclamos del formulario web.');
}
['r_marca', 'r_estado'].forEach(id => $(id).addEventListener('change', () => renderReclamos()));
$('r_buscar').addEventListener('input', () => renderReclamos());

function abrirReclamo(r) {
  const puede = nivel() >= NIVEL.editor;
  const dl = el('dl', {class: 'detalle-rec'});
  [['Código', r.codigo], ['Fecha', fecha(r.fecha)], ['Marca', r.marca], ['Tipo', r.tipo === 'queja' ? 'Queja' : 'Reclamo'],
   ['Cliente', r.nombre], ['Documento', [r.tipo_documento, r.nro_documento].filter(Boolean).join(' ')], ['Correo', r.correo],
   ['Teléfono', r.telefono], ['Domicilio', r.domicilio], ['Producto o servicio', r.producto],
   ['Monto', r.monto !== null && r.monto !== undefined ? 'S/ ' + num2(r.monto) : ''], ['Detalle', r.detalle], ['Pedido del cliente', r.pedido],
   ['Plazo de respuesta', diaTxt(r.fecha_limite)]]
    .filter(([, v]) => v).forEach(([k, v]) => dl.append(el('dt', {text: k}), el('dd', {text: v})));
  abrirForm({
    titulo: 'Reclamo ' + r.codigo,
    detalle: dl,
    boton: puede ? 'Guardar' : 'Cerrar',
    campos: [
      {name: 'estado', label: 'Estado', type: 'select', value: r.estado, disabled: !puede,
        options: Object.entries(ESTADO_REC).map(([value, text]) => ({value, text}))},
      {name: 'fecha_respuesta', label: 'Fecha de respuesta', type: 'date', value: r.fecha_respuesta || '', disabled: !puede,
        ayuda: 'Si marca Atendido y la deja vacía, se usa la fecha de hoy.'},
      {name: 'respuesta', label: 'Respuesta enviada al cliente', type: 'textarea', value: r.respuesta || '', maxlength: 5000, disabled: !puede},
      {name: 'notas', label: 'Notas internas', type: 'textarea', value: r.notas || '', maxlength: 2000, disabled: !puede}
    ],
    validar: v => v.fecha_respuesta && v.fecha_respuesta < r.fecha_dia ? 'La fecha de respuesta no puede ser anterior al reclamo.' : null,
    guardar: async v => {
      if (!puede) return true;
      const ok = await dbCambio(sb.from('reclamos').update({estado: v.estado, fecha_respuesta: v.fecha_respuesta || null,
        respuesta: v.respuesta || null, notas: v.notas || null}).eq('id', r.id).select('id'), 'Reclamo actualizado.');
      if (ok) { await cargarReclamos(); renderReclamos(); }
      return ok;
    }
  });
}

/* ========================= FORMULARIO GENERICO ======================= */
let dlgCfg = null;
function abrirForm(cfg) {
  dlgCfg = cfg;
  $('dlg_titulo').textContent = cfg.titulo;
  $('dlg_error').textContent = '';
  $('dlg_ok').textContent = cfg.boton || 'Guardar';
  const campos = $('dlg_campos');
  campos.replaceChildren();
  if (cfg.detalle) campos.append(cfg.detalle);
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
