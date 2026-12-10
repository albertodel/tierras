// Mis Tierras — interfaz principal.
import * as accounts from './accounts.js';
import * as a11y from './a11y.js';
import { api, ApiError, OfflineError, setUnauthorizedHandler } from './api.js';
import * as mapa from './map.js';
import * as geo from './geo.js';
import * as offline from './offline.js';
import * as impresion from './print.js';
import * as store from './store.js';
import {
  COLORES_ELEGIBLES, SIN_CULTIVO, campanaActual, colorDueno, el, fmtFecha, fmtHa, fmtMes, icon, initials,
  listaCampanas, parcelaRef, refLabel, toast, today,
} from './util.js';

const $ = (sel) => document.querySelector(sel);
// Como replaceChildren, pero ignorando los huecos (null/undefined/false) en lugar de pintarlos como texto.
const rellenar = (nodo, ...hijos) => nodo.replaceChildren(...hijos.flat().filter((h) => h !== null && h !== undefined && h !== false));
let config = { pueblos: [], titulares: [], cultivos: [] };
let usuariosConocidos = [];   // [{id, display_name, username}] para el selector de dueño (admin)
let vistaActual = 'mapa';
let mapaIniciado = false;
let version = '';

// ============================================================================
// Arranque
// ============================================================================

async function boot() {
  a11y.apply(a11y.load(accounts.active()?.id));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => a11y.apply(a11y.load(accounts.active()?.id)));
  registrarSW();
  setUnauthorizedHandler(sesionCaducada);

  const acc = accounts.active();
  if (acc) return entrarEnApp(acc);

  try {
    const est = await api('/api/estado', { token: null });
    version = est.version;
    mostrarAuth(est.needs_setup ? 'setup' : 'login');
  } catch {
    mostrarAuth('login');
    authError('No se puede conectar con el servidor. Comprueba la conexión.');
  }
}

function registrarSW() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nuevo = reg.installing;
      nuevo?.addEventListener('statechange', () => {
        if (nuevo.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Hay una versión nueva de la aplicación.', {
            timeout: 0, action: { label: 'Actualizar', run: () => nuevo.postMessage('skipWaiting') },
          });
        }
      });
    });
  }).catch(() => {});
  // Recargar solo al actualizar una versión (no en la primera instalación).
  const habiaControlador = !!navigator.serviceWorker.controller;
  let recargando = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (habiaControlador && !recargando) { recargando = true; location.reload(); }
  });
}

// ============================================================================
// Acceso (configuración inicial, entrar, añadir cuenta, sesión caducada)
// ============================================================================

let authMode = 'login';

function mostrarAuth(mode, { username = '' } = {}) {
  authMode = mode;
  $('#app').hidden = true;
  $('#auth-screen').hidden = false;
  cerrarSheet();
  const intro = {
    setup: 'Primera vez: crea el usuario administrador.',
    login: 'Entra con tu usuario y contraseña.',
    add: 'Añade otra cuenta a este dispositivo.',
    reauth: 'La sesión ha caducado. Vuelve a escribir la contraseña.',
  }[mode];
  $('#auth-intro').textContent = intro;
  $('#auth-name-field').hidden = mode !== 'setup';
  $('#auth-submit').textContent = mode === 'setup' ? 'Crear y entrar' : 'Entrar';
  $('#auth-cancel').hidden = !(mode === 'add' || mode === 'reauth') || !accounts.list().some((a) => !a.expired);
  $('#auth-pass').autocomplete = mode === 'setup' ? 'new-password' : 'current-password';
  $('#auth-user').value = username;
  $('#auth-pass').value = '';
  authError('');
  (username ? $('#auth-pass') : (mode === 'setup' ? $('#auth-display') : $('#auth-user'))).focus();
}

function authError(msg) { $('#auth-error').textContent = msg; }

$('#auth-show').addEventListener('change', (e) => { $('#auth-pass').type = e.target.checked ? 'text' : 'password'; });
$('#auth-cancel').addEventListener('click', () => {
  const acc = accounts.list().find((a) => !a.expired);
  if (acc) { accounts.setActive(acc.id); entrarEnApp(acc); }
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('#auth-user').value.trim().toLowerCase();
  const password = $('#auth-pass').value;
  if (!username || !password) return authError('Escribe el usuario y la contraseña.');
  const btn = $('#auth-submit');
  btn.disabled = true;
  try {
    const body = { username, password, device: dispositivo() };
    if (authMode === 'setup') body.display_name = $('#auth-display').value.trim();
    const res = await api(authMode === 'setup' ? '/api/setup' : '/api/login', { method: 'POST', body, token: null });
    accounts.upsert(res.user, res.token);
    $('#auth-show').checked = false;
    $('#auth-pass').type = 'password';
    await entrarEnApp(accounts.active());
    toast(`Hola, ${res.user.display_name}`);
  } catch (err) {
    authError(err instanceof OfflineError ? 'No se puede conectar con el servidor.' : err.message);
  } finally {
    btn.disabled = false;
  }
});

function dispositivo() {
  const ua = navigator.userAgent;
  const so = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Otro';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'navegador';
  const app = matchMedia('(display-mode: standalone)').matches || navigator.standalone ? ' (app instalada)' : '';
  return `${so} · ${nav}${app}`;
}

function sesionCaducada(acc) {
  accounts.update(acc.id, { expired: true });
  if (accounts.active()?.id === acc.id) {
    toast('La sesión ha caducado. Vuelve a entrar para enviar los cambios.', { error: true, timeout: 7000 });
    mostrarAuth('reauth', { username: acc.username });
  }
}

// ============================================================================
// Aplicación
// ============================================================================

async function entrarEnApp(acc) {
  if (acc.expired) return mostrarAuth('reauth', { username: acc.username });
  a11y.apply(a11y.load(acc.id));
  await store.abrirCuenta(acc);
  $('#auth-screen').hidden = true;
  $('#app').hidden = false;
  $('#avatar-btn').textContent = initials(acc.display_name);
  $('#avatar-btn').setAttribute('aria-label', `Cuenta de ${acc.display_name} y ajustes`);
  cargarPreferenciasColor(acc);
  cargarConfig().then(() => { if (mapaIniciado) mapa.setColores(colorDe); renderTodo(); });
  if (acc.is_admin) cargarUsuarios().then(renderTodo);
  if (!mapaIniciado) {
    mapa.init({ onSelectFeature: abrirRecinto, onLongPress: abrirPunto, onMapClick: clicEnMapa, setHint: (t) => { $('#map-hint').textContent = t; } });
    pintarBotonCapas();
    mapaIniciado = true;
  }
  mapa.setColores(colorDe);
  mostrarVista(vistaActual);
  renderTodo();
  store.sincronizar().catch(() => {});
  // Refrescar datos del usuario (nombre, permisos)
  api('/api/me').then((r) => {
    version = r.version;
    accounts.update(acc.id, r.user);
    Object.assign(store.currentUser(), r.user);
    $('#avatar-btn').textContent = initials(r.user.display_name);
  }).catch(() => {});
}

async function cargarConfig() {
  const key = `tierras.config.${accounts.active()?.id}`;
  try { config = JSON.parse(localStorage.getItem(key)) || config; } catch { /* nada */ }
  try {
    config = await api('/api/config');
    localStorage.setItem(key, JSON.stringify(config));
  } catch { /* sin conexión: se usa la copia guardada */ }
}

// ---- Pestañas ----
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => mostrarVista(t.dataset.view)));

function mostrarVista(nombre) {
  vistaActual = nombre;
  for (const v of ['mapa', 'tierras', 'notas']) $(`#view-${v}`).hidden = v !== nombre;
  document.querySelectorAll('.tab').forEach((t) => {
    if (t.dataset.view === nombre) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  if (nombre === 'mapa') setTimeout(() => mapa.invalidate(), 50); else { cerrarSheet(); if (mapaIniciado && mapa.midiendo()) cerrarMedir(); }
}

// ---- Estado de sincronización ----
function renderEstado() {
  const s = store.getState();
  const chip = $('#sync-chip');
  chip.classList.toggle('offline', !s.online);
  if (s.sincronizando) chip.textContent = '⟳ Enviando…';
  else if (!s.online) chip.textContent = s.pendientes ? `Sin conexión · ${s.pendientes} pendiente${s.pendientes > 1 ? 's' : ''}` : 'Sin conexión';
  else if (s.pendientes) chip.textContent = `${s.pendientes} por enviar`;
  else chip.textContent = '✓ Al día';
  chip.setAttribute('aria-label', `${chip.textContent}. Tocar para sincronizar ahora`);
}

$('#sync-chip').addEventListener('click', async () => {
  try {
    await store.sincronizar();
    toast('Todo enviado y actualizado.');
  } catch (e) {
    toast(e instanceof OfflineError ? 'Sin conexión. Se enviará cuando vuelva la cobertura.' : e.message, { error: !(e instanceof OfflineError) });
  }
});

store.events.addEventListener('status', renderEstado);
store.events.addEventListener('change', () => renderTodo());
store.events.addEventListener('rechazados', (e) => {
  const motivos = e.detail || [];
  if (motivos.some((m) => m.motivo === 'ajena')) {
    toast('Esa tierra ya la tiene marcada otro usuario. Pídele que te comparta sus tierras.', { error: true, timeout: 8000 });
  } else {
    toast('Algún cambio no se ha podido guardar (falta de permisos o datos no válidos).', { error: true });
  }
});

function renderTodo() {
  renderEstado();
  renderLeyenda();
  renderTierras();
  renderNotas();
  refrescarSheet();
}

// ============================================================================
// Agrupar recintos marcados en "tierras" (parcelas SIGPAC)
// ============================================================================

function grupos() {
  const map = new Map();
  for (const p of store.parcelasActivas()) {
    const ref = `${parcelaRef(p.props)}|${p.owner_id || 0}`;
    if (!map.has(ref)) map.set(ref, { ref, recintos: [], ha: 0 });
    const g = map.get(ref);
    g.recintos.push(p);
    g.ha += p.ha || 0;
  }
  for (const g of map.values()) {
    g.recintos.sort((a, b) => a.props.recinto - b.props.recinto);
    const first = g.recintos[0];
    g.nombre = g.recintos.find((r) => r.nombre)?.nombre || '';
    g.pueblo = first.pueblo || puebloDe(first.props);
    g.props = first.props;
    g.keys = new Set(g.recintos.map((r) => r.key));
    g.owner_id = first.owner_id;
    g.owner_name = first.owner_name;
    g.owner_username = first.owner_username;
    g.mia = store.esMia(first);
    g.editable = store.puedeEditarParcela(first);
    g.color = g.recintos.find((r) => r.color)?.color || '';
    g.cultivo = g.recintos.map((r) => r.cultivos?.[campanaSel]).find(Boolean) || '';
    g.cultivable = g.recintos.reduce((t, r) => t + cultivableDe(r), 0);
    g.cultivableCambiada = g.recintos.some((r) => (r.sup_cultivable ?? null) !== null);
  }
  return [...map.values()];
}

// Nombre para mostrar de un dueño. Si hay dos personas con el mismo nombre (p. ej.
// padre e hijo), se añade el usuario: «Alberto (@padre)».
function nombreDueno(ownerId, nombre, usuario) {
  const yo = store.currentUser();
  const nombres = new Map();
  for (const p of store.parcelasActivas()) if (p.owner_id) nombres.set(p.owner_id, p.owner_name);
  for (const u of usuariosConocidos) nombres.set(u.id, u.display_name);
  if (yo) nombres.set(yo.id, yo.display_name);
  const repetido = [...nombres.entries()].some(([id, n]) => id !== ownerId && n === nombre);
  return repetido && usuario ? `${nombre} (@${usuario})` : (nombre || 'Otro usuario');
}

function etiquetaDueno(g) {
  if (!g.owner_id || g.owner_id === store.currentUser()?.id) return 'Tuya';
  return nombreDueno(g.owner_id, g.owner_name, g.owner_username);
}

// ---- Colores de las tierras: por dueño, por cultivo o el que elija cada uno ----
// Se guarda por cuenta: el administrador empieza «por dueño» y el resto «mi color».
let modoColor = 'dueno';
let campanaSel = campanaActual();
const MODOS_COLOR = [['dueno', 'Dueño'], ['cultivo', 'Cultivo'], ['propio', 'Mi color']];

function cargarPreferenciasColor(acc) {
  modoColor = localStorage.getItem(`tierras.colorear.${acc.id}`) || (acc.is_admin ? 'dueno' : 'propio');
  campanaSel = localStorage.getItem(`tierras.campana.${acc.id}`) || campanaActual();
}
function setModoColor(m) {
  modoColor = m;
  localStorage.setItem(`tierras.colorear.${store.currentUser()?.id}`, m);
  if (mapaIniciado) mapa.setColores(colorDe);
  renderTodo();
}
function setCampana(c) {
  campanaSel = c;
  localStorage.setItem(`tierras.campana.${store.currentUser()?.id}`, c);
  if (mapaIniciado && modoColor === 'cultivo') mapa.setColores(colorDe);
  renderTodo();
}
function cultivoInfo(codigo) {
  return (config.cultivos || []).find((c) => c.codigo === codigo) || null;
}
function nombreCultivo(codigo) {
  return codigo ? cultivoInfo(codigo)?.nombre || codigo : 'Sin indicar';
}
// «Dueño» solo se ofrece al administrador o a quien ve tierras de otros (compartidas).
function hayOtrosDuenos() {
  const yo = store.currentUser();
  return !!yo?.is_admin || store.parcelasActivas().some((p) => p.owner_id && p.owner_id !== yo?.id);
}
function modoEfectivo() {
  return modoColor === 'dueno' && !hayOtrosDuenos() ? 'propio' : modoColor;
}
function colorDe(p) {
  const modoColor = modoEfectivo();
  if (modoColor === 'cultivo') return cultivoInfo(p.cultivos?.[campanaSel])?.color || SIN_CULTIVO;
  if (modoColor === 'propio') return p.color || colorDueno(p.owner_id);
  return colorDueno(p.owner_id);
}
// Superficie para las métricas: la cultivable si se ha puesto; si no, la de SIGPAC.
const cultivableDe = (p) => (p.sup_cultivable ?? null) !== null ? p.sup_cultivable : (p.ha || 0);

let leyendaAbierta = localStorage.getItem('tierras.leyenda') !== '0';

function itemsLeyenda() {
  const modoColor = modoEfectivo();
  const yo = store.currentUser();
  const gs = grupos();
  if (modoColor === 'cultivo') {
    const ha = new Map();
    for (const g of gs) ha.set(g.cultivo || '', (ha.get(g.cultivo || '') || 0) + g.cultivable);
    const orden = (config.cultivos || []).map((c) => c.codigo);
    return [...ha.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : orden.indexOf(a[0]) - orden.indexOf(b[0])))
      .map(([c, h]) => {
        const color = c ? cultivoInfo(c)?.color || SIN_CULTIVO : SIN_CULTIVO;
        return [`background:${color}66;color:${color}`, `${c ? nombreCultivo(c) : 'Sin indicar'} · ${fmtHa(h)}`];
      });
  }
  if (modoColor === 'propio') {
    // Cada color con las tierras que lo llevan; las que no tienen color elegido, por dueño.
    const porColor = new Map();
    for (const g of gs) {
      const color = colorDe(g.recintos[0]);
      if (!porColor.has(color)) porColor.set(color, { nombres: [], defecto: [] });
      const e = porColor.get(color);
      if (g.color) e.nombres.push(nombreGrupo(g)); else e.defecto.push(g);
    }
    return [...porColor.entries()].map(([color, e]) => {
      const partes = [];
      if (e.nombres.length) {
        const n = [...new Set(e.nombres)].sort((a, b) => a.localeCompare(b, 'es'));
        partes.push(n.length > 3 ? `${n.slice(0, 3).join(', ')} y ${n.length - 3} más` : n.join(', '));
      }
      if (e.defecto.length) {
        const g = e.defecto[0];
        partes.push(!g.owner_id || g.owner_id === yo?.id ? 'Sin color elegido' : etiquetaDueno(g));
      }
      return [`background:${color}66;color:${color}`, partes.join(' · ')];
    }).sort((a, b) => a[1].localeCompare(b[1], 'es'));
  }
  const duenos = new Map();
  for (const p of store.parcelasActivas()) {
    const id = p.owner_id || yo?.id;
    if (!duenos.has(id)) duenos.set(id, id === yo?.id ? 'Tus tierras' : nombreDueno(id, p.owner_name, p.owner_username));
  }
  return [...duenos.entries()]
    .sort((a, b) => (a[0] === yo?.id ? -1 : b[0] === yo?.id ? 1 : a[1].localeCompare(b[1], 'es')))
    .map(([id, texto]) => [`background:${colorDueno(id)}66;color:${colorDueno(id)}`, texto]);
}

function renderLeyenda() {
  const box = $('#leyenda');
  if (!box) return;
  const capas = mapaIniciado ? mapa.getCapas() : { recintos: true, catastro: false };
  const items = itemsLeyenda();
  if (capas.recintos) items.push(['color:#ffe100;background:transparent', 'Recintos SIGPAC']);
  if (capas.catastro) items.push(['color:#d32f2f;background:transparent;border-width:2px', 'Parcelas del Catastro']);
  items.push(['color:#555;background:transparent;border-style:dashed', 'Seleccionada (borde discontinuo)']);
  const boton = el('button', { type: 'button', 'aria-expanded': String(leyendaAbierta), text: `Leyenda ${leyendaAbierta ? '▾' : '▸'}` });
  boton.addEventListener('click', () => {
    leyendaAbierta = !leyendaAbierta;
    localStorage.setItem('tierras.leyenda', leyendaAbierta ? '1' : '0');
    renderLeyenda();
  });
  let selector = null;
  if (leyendaAbierta && store.parcelasActivas().length) {
    const modo = el('select', { 'aria-label': 'Colorear las tierras por' },
      MODOS_COLOR.filter(([v]) => v !== 'dueno' || hayOtrosDuenos())
        .map(([v, t]) => el('option', { value: v, text: t, selected: v === modoEfectivo() })));
    modo.addEventListener('change', () => setModoColor(modo.value));
    const camp = modoEfectivo() === 'cultivo' ? el('select', { 'aria-label': 'Campaña' },
      listaCampanas(campanaActual()).map((c) => el('option', { value: c, text: c, selected: c === campanaSel }))) : null;
    camp?.addEventListener('change', () => setCampana(camp.value));
    selector = el('div', { class: 'leyenda-modo' }, el('label', {}, el('span', { text: 'Colorear por' }), modo), camp);
  }
  rellenar(box, boton, selector, leyendaAbierta ? el('ul', {}, items.map(([estilo, texto]) => el('li', {},
    el('span', { class: 'muestra', style: estilo, 'aria-hidden': 'true' }), el('span', { text: texto })))) : null);
}

// Lista de usuarios para el selector de dueño (solo admin). Se guarda para usarla sin conexión.
async function cargarUsuarios() {
  const key = `tierras.usuarios.${store.currentUser()?.id}`;
  try { usuariosConocidos = JSON.parse(localStorage.getItem(key)) || []; } catch { usuariosConocidos = []; }
  try {
    usuariosConocidos = (await api('/api/usuarios/nombres')).usuarios;
    localStorage.setItem(key, JSON.stringify(usuariosConocidos));
  } catch { /* sin conexión: la copia guardada */ }
  return usuariosConocidos;
}

// Selector «De quién es» para el administrador. Devuelve null para el resto.
function selectorDueno(actual) {
  const yo = store.currentUser();
  if (!yo?.is_admin) return null;
  const lista = usuariosConocidos.length ? usuariosConocidos : [{ id: yo.id, display_name: yo.display_name, username: yo.username }];
  const sel = el('select', {}, lista.map((u) => el('option', {
    value: u.id, text: u.id === yo.id ? `${u.display_name} (tú)` : nombreDueno(u.id, u.display_name, u.username),
    selected: u.id === (actual ?? yo.id),
  })));
  sel.dueno = () => lista.find((u) => u.id === Number(sel.value)) || null;
  return sel;
}

function nombreGrupo(g) {
  return g.nombre || refLabel(g.props);
}

function puebloDe(props) {
  const p = config.pueblos.find((x) => x.provincia === props.provincia && x.municipio === props.municipio
    && (x.agregado === null || x.agregado === props.agregado));
  return p?.nombre || `Municipio ${props.municipio}`;
}

function grupoDeKey(key) {
  return grupos().find((g) => g.keys.has(key)) || null;
}

function nombreTierra(key) {
  if (!key) return 'General';
  const g = grupoDeKey(key);
  if (g) return nombreGrupo(g);
  const p = store.getState().parcelas.get(key);
  return p ? `${p.nombre || refLabel(p.props)} (ya no marcada)` : 'Tierra ya no marcada';
}

// ============================================================================
// Mapa: hoja inferior al tocar un recinto
// ============================================================================

let sheetFeature = null;
let sheetPunto = null;

function abrirRecinto(feature, _mia, latlng) {
  if (mapa.midiendo()) return;
  sheetFeature = feature;
  sheetPunto = latlng || null;
  mapa.resaltar([feature], { zoom: false });
  renderSheet();
}

// Coordenadas de un punto con botones de copiar y cómo llegar.
function bloquePunto(lat, lng, { titulo = 'Punto tocado' } = {}) {
  const c = geo.textoCoordenadas(lat, lng);
  return el('div', { class: 'punto' },
    el('p', { class: 'muted', style: 'margin:0.5rem 0 0.2rem' }, el('strong', { text: `${titulo}: ` }), c.decimal),
    el('p', { class: 'muted', style: 'margin:0 0 0.4rem', text: c.utm }),
    el('div', { class: 'btn-row', style: 'margin-top:0.3rem' },
      el('button', { class: 'btn', type: 'button', text: 'Cómo llegar', onclick: () => comoLlegar(lat, lng) }),
      el('button', { class: 'btn', type: 'button', text: 'Copiar coordenadas', onclick: async () => {
        toast(await geo.copiar(`${c.decimal} (${c.utm})`) ? 'Coordenadas copiadas.' : 'No se han podido copiar.');
      } })));
}

function comoLlegar(lat, lng) {
  window.open(geo.urlComoLlegar(lat, lng), '_blank', 'noopener');
}

function abrirPunto(latlng) {
  sheetFeature = null;
  sheetPunto = null;
  mapa.limpiarResaltado();
  rellenar($('#sheet-body'),
    el('h2', { id: 'sheet-title', text: 'Punto en el mapa' }),
    bloquePunto(latlng.lat, latlng.lng, { titulo: 'Coordenadas' }));
  $('#sheet').hidden = false;
}

function pueblosOrdenados() {
  return [...config.pueblos].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
}

// Clic en una zona del mapa sin recinto: con solo el Catastro visible, consulta la
// parcela catastral; si no, cierra la ficha y quita la selección.
function clicEnMapa(latlng) {
  const capas = mapa.getCapas();
  if (capas.catastro && !capas.recintos) { consultarCatastro(latlng); return; }
  cerrarSheet();
}

const nfM2 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 });
let catastroId = 0;

async function consultarCatastro(latlng) {
  const id = ++catastroId;
  sheetFeature = null; sheetPunto = null;
  mapa.limpiarResaltado();
  rellenar($('#sheet-body'), el('h2', { id: 'sheet-title', text: 'Parcela del Catastro' }),
    el('p', { class: 'muted', text: 'Consultando el Catastro…' }));
  $('#sheet').hidden = false;
  let d;
  try {
    d = await api(`/api/catastro/punto?lat=${latlng.lat.toFixed(7)}&lon=${latlng.lng.toFixed(7)}`, { timeout: 45000 });
  } catch (e) {
    if (id !== catastroId) return;
    rellenar($('#sheet-body'), el('h2', { id: 'sheet-title', text: 'Parcela del Catastro' }),
      el('p', { class: 'form-error', text: e instanceof OfflineError ? 'Sin conexión: la consulta al Catastro necesita internet.' : e.message }),
      bloquePunto(latlng.lat, latlng.lng));
    return;
  }
  if (id !== catastroId || $('#sheet').hidden) return;
  const feature = { type: 'Feature', properties: {}, geometry: d.geometry };
  mapa.resaltar([feature], { zoom: false, color: '#ff1744' });
  const ha = d.superficie_m2 ? d.superficie_m2 / 10000 : null;
  const ref = `${d.refcat.slice(0, 7)} ${d.refcat.slice(7)}`;
  rellenar($('#sheet-body'),
    el('h2', { id: 'sheet-title', text: 'Parcela del Catastro' }),
    d.descripcion ? el('p', { class: 'muted', text: d.descripcion }) : null,
    el('dl', { class: 'kv' },
      el('dt', { text: 'Referencia' }), el('dd', { text: ref }),
      ha !== null ? el('dt', { text: 'Superficie' }) : null,
      ha !== null ? el('dd', { text: `${fmtHa(ha)} (${nfM2.format(d.superficie_m2)} m²)` }) : null,
      d.subparcelas.length ? el('dt', { text: 'Cultivos' }) : null,
      d.subparcelas.length ? el('dd', {}, d.subparcelas.map((s) => el('div', {
        text: `${s.codigo ? `${s.codigo}) ` : ''}${s.cultivo || '—'}${s.superficie_m2 ? ` · ${fmtHa(s.superficie_m2 / 10000)}` : ''}`,
      }))) : null),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Ver en la Sede del Catastro', onclick: () => window.open(d.sede, '_blank', 'noopener') }),
      el('button', { class: 'btn', type: 'button', text: 'Imprimir o PDF', onclick: () => imprimirCatastro(d) })),
    bloquePunto(latlng.lat, latlng.lng));
}

async function imprimirCatastro(d) {
  toast('Preparando el plano…');
  const imagen = await impresion.dibujarPlano([{ type: 'Feature', properties: {}, geometry: d.geometry }], [],
    { atribucion: 'Imagen: PNOA © IGN · Parcela: © D. G. del Catastro' });
  const p = geo.puntoInterior(d.geometry);
  await impresion.imprimir({
    titulo: `Parcela catastral ${d.refcat}`,
    subtitulo: d.descripcion,
    datos: [
      ['Referencia catastral', d.refcat],
      ['Superficie', d.superficie_m2 ? `${fmtHa(d.superficie_m2 / 10000)} (${nfM2.format(d.superficie_m2)} m²)` : '—'],
      ['Cultivos', d.subparcelas.length ? d.subparcelas.map((s) => `${s.cultivo}${s.superficie_m2 ? ` (${fmtHa(s.superficie_m2 / 10000)})` : ''}`).join(', ') : '—'],
      ['Punto de acceso', geo.textoCoordenadas(p.lat, p.lng).decimal],
    ],
    imagen,
    notas: [],
  });
}

// Desde la ficha de un recinto de un municipio que no está en la lista (solo admin).
function añadirPuebloDesde(props, punto) {
  const fila = { nombre: '', provincia: props.provincia, municipio: props.municipio,
    agregado: props.agregado, zona: '' };
  dialogoPueblos(fila);
  if (!punto) return;
  // El nombre se intenta sacar del Catastro («… . HUERTA DE REY (BURGOS)»).
  api(`/api/catastro/punto?lat=${punto.lat.toFixed(7)}&lon=${punto.lng.toFixed(7)}`, { timeout: 30000 }).then((d) => {
    const m = (d.descripcion || '').match(/([^.]+?)\s*\([^)]*\)\s*$/);
    if (!m || fila.nombre) return;
    fila.nombre = m[1].trim().toLowerCase().replace(/(^|\s|-)(\p{L})/gu, (x, a, b) => a + b.toUpperCase())
      .replace(/\b(De|Del|La|Las|Los|El|Y)\b/g, (w) => w.toLowerCase());
    const inp = document.querySelector('#dialog-body .card:last-of-type input[type=text]');
    if (inp && !inp.value) inp.value = fila.nombre;
  }).catch(() => {});
}

function refrescarSheet() {
  if (!$('#sheet').hidden && sheetFeature) renderSheet();
}

function renderSheet() {
  const f = sheetFeature;
  const p = f.properties;
  const mia = store.getState().parcelas.get(f.id);
  const esMia = mia && !mia.deleted;
  const body = $('#sheet-body');
  rellenar(body);
  const puebloTxt = esMia ? (mia.pueblo || puebloDe(p)) : puebloDe(p);

  if (esMia) {
    const g = grupoDeKey(f.id);
    const notas = store.notasVisibles().filter((n) => g?.keys.has(n.parcela_key));
    body.append(
      el('h2', { id: 'sheet-title', text: mia.nombre || refLabel(p) }),
      el('p', { class: 'muted' }, `${puebloTxt} · ${refLabel(p)} · Recinto ${p.recinto}`),
      el('dl', { class: 'kv' },
        el('dt', { text: 'Superficie' }), el('dd', { text: fmtHa(mia.ha) }),
        el('dt', { text: 'De' }),
        el('dd', {}, el('span', { class: 'dot', style: `background:${colorDueno(mia.owner_id)}` }), ' ',
          store.esMia(mia) ? 'Tuya' : `${nombreDueno(mia.owner_id, mia.owner_name, mia.owner_username)}${store.currentUser()?.is_admin ? '' : ' (compartida contigo)'}`),
        el('dt', { text: 'Notas' }), el('dd', { text: String(notas.length) })),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn btn-primary', type: 'button', text: '＋ Añadir nota', onclick: () => editarNota({ parcela_key: f.id }) }),
        g ? el('button', { class: 'btn', type: 'button', text: 'Ver la tierra', onclick: () => abrirTierra(g.ref) }) : null,
        g ? el('button', { class: 'btn', type: 'button', text: 'Imprimir o PDF', onclick: () => dialogoImprimir(g, cerrarDialogo) }) : null),
    );
  } else {
    const hermanos = mapa.recintosDeParcela(parcelaRef(p), parcelaRef)
      .filter((x) => !store.getState().parcelas.get(x.id) || store.getState().parcelas.get(x.id).deleted);
    body.append(
      el('h2', { id: 'sheet-title', text: `${refLabel(p)} · Recinto ${p.recinto}` }),
      el('p', { class: 'muted' }, `${puebloTxt} · ${fmtHa(p.ha)}`),
      el('dl', { class: 'kv' },
        el('dt', { text: 'Referencia' }),
        el('dd', { text: `Prov. ${p.provincia} · Mun. ${p.municipio} · Agr. ${p.agregado} · Zona ${p.zona}` }),
        p.pendiente_media != null ? el('dt', { text: 'Pendiente media' }) : null,
        p.pendiente_media != null ? el('dd', { text: `${p.pendiente_media} %` }) : null),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn btn-primary', type: 'button', text: 'Es mía', onclick: () => dialogoMarcar([f]) }),
        hermanos.length > 1
          ? el('button', { class: 'btn', type: 'button', text: `Marcar toda la parcela (${hermanos.length} recintos)`, onclick: () => dialogoMarcar(hermanos) })
          : null,
        el('button', { class: 'btn', type: 'button', text: 'Imprimir o PDF', onclick: () => {
          const aR = (x) => ({ props: x.properties, geom: x.geometry, ha: x.properties.ha });
          const todos = mapa.recintosDeParcela(parcelaRef(p), parcelaRef);
          dialogoImprimirRecintos({
            titulo: `${refLabel(p)} · Recinto ${p.recinto}`,
            pueblo: puebloTxt,
            titular: 'No marcada como tuya',
            recintos: [aR(f)],
            parcela: todos.length > 1 ? todos.map(aR) : null,
          });
        } })),
    );
  }
  const extra = el('div', { class: 'btn-row' });
  if (mapa.getCapas().catastro) {
    const punto = sheetPunto || geo.puntoInterior(f.geometry);
    extra.append(el('button', { class: 'btn', type: 'button', text: 'Datos del Catastro aquí', onclick: () => consultarCatastro(punto) }));
  }
  const conocido = config.pueblos.some((x) => x.provincia === p.provincia && x.municipio === p.municipio
    && (x.agregado === null || x.agregado === p.agregado));
  if (!conocido && store.currentUser()?.is_admin) {
    extra.append(el('button', { class: 'btn', type: 'button', text: 'Añadir este pueblo a la lista',
      onclick: () => añadirPuebloDesde(p, sheetPunto || geo.puntoInterior(f.geometry)) }));
  }
  if (extra.children.length) body.append(extra);
  if (sheetPunto) body.append(bloquePunto(sheetPunto.lat, sheetPunto.lng));
  $('#sheet').hidden = false;
}

function cerrarSheet() {
  $('#sheet').hidden = true;
  sheetFeature = null;
  if (mapaIniciado) mapa.limpiarResaltado();
}
$('.sheet-close').addEventListener('click', cerrarSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#dialog').open) cerrarSheet(); });

// ============================================================================
// Diálogos
// ============================================================================

const dialog = $('#dialog');
let onDialogClose = null;

function abrirDialogo(titulo, ...contenido) {
  $('#dialog-title').textContent = titulo;
  rellenar($('#dialog-body'), ...contenido.flat().filter((c) => c !== null && c !== undefined && c !== false));
  if (!dialog.open) dialog.showModal();
  const first = $('#dialog-body').querySelector('input:not([type=checkbox]), select, textarea');
  if (first && !matchMedia('(pointer: coarse)').matches) first.focus();
  return dialog;
}
function cerrarDialogo() {
  if (dialog.open) dialog.close();
}
dialog.addEventListener('close', () => { const fn = onDialogClose; onDialogClose = null; fn?.(); });
$('#dialog-close').addEventListener('click', cerrarDialogo);
dialog.addEventListener('click', (e) => { if (e.target === dialog) cerrarDialogo(); });

function confirmar(texto, { ok = 'Sí', peligro = false } = {}) {
  return new Promise((resolve) => {
    let resultado = false;
    abrirDialogo('¿Seguro?',
      el('p', { text: texto }),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }),
        el('button', { class: `btn ${peligro ? 'btn-danger' : 'btn-primary'}`, type: 'button', text: ok, onclick: () => { resultado = true; cerrarDialogo(); } })));
    onDialogClose = () => resolve(resultado);
  });
}

function campo(label, input, ayuda) {
  return el('label', { class: 'field' }, el('span', { text: label }), input, ayuda ? el('small', { text: ayuda }) : null);
}

// ---- Marcar como mía ----
function dialogoMarcar(features) {
  const p = features[0].properties;
  const nombre = el('input', { maxlength: 80, placeholder: 'Por ejemplo: La Hoya, El Monte…' });
  const ultimoDueno = Number(localStorage.getItem('tierras.ultimoDueno')) || undefined;
  const dueno = selectorDueno(ultimoDueno);
  const total = features.reduce((s, f) => s + (f.properties.ha || 0), 0);
  if (dueno && !usuariosConocidos.length) cargarUsuarios();
  const form = el('form', {},
    el('p', {}, `${puebloDe(p)} · ${refLabel(p)} · ${features.length > 1 ? `${features.length} recintos` : `Recinto ${p.recinto}`} · ${fmtHa(total)}`),
    campo('Nombre de la tierra (opcional)', nombre),
    dueno ? campo('De quién es', dueno, 'Como administrador puedes marcarla a nombre de otro usuario. Cada usuario sale de un color en el mapa.') : null,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar como mía' })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (dueno) localStorage.setItem('tierras.ultimoDueno', dueno.value);
    for (const f of features) {
      await store.marcarParcela(f, { nombre: nombre.value.trim(), pueblo: puebloDe(f.properties), dueno: dueno?.dueno() });
    }
    cerrarDialogo();
    toast(features.length > 1 ? `${features.length} recintos marcados como tuyos.` : 'Tierra marcada como tuya.');
  });
  abrirDialogo('Marcar como mía', form);
}

// ============================================================================
// Buscar por polígono y parcela
// ============================================================================

$('#btn-buscar').addEventListener('click', dialogoBuscar);

function dialogoBuscar() {
  if (!config.pueblos.length) {
    abrirDialogo('Buscar', el('p', { text: 'No hay pueblos configurados. El administrador puede añadirlos en el menú de la cuenta.' }));
    return;
  }
  const ultimo = localStorage.getItem('tierras.ultimoPueblo');
  const pueblo = el('select', {}, pueblosOrdenados().map((p) => el('option', { value: p.id, text: p.nombre, selected: p.id === ultimo })));
  const pol = el('input', { type: 'number', inputmode: 'numeric', min: 1, required: true });
  const par = el('input', { type: 'number', inputmode: 'numeric', min: 1 });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const resultados = el('div');
  const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Buscar' });
  const form = el('form', {},
    campo('Pueblo', pueblo),
    el('div', { class: 'row-2' }, campo('Polígono', pol), campo('Parcela', par, 'Opcional')),
    error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Ir al pueblo', onclick: () => irAPueblo(pueblo.value, error) }),
      btn),
    resultados);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    rellenar(resultados);
    if (!pol.value) { error.textContent = 'Escribe al menos el polígono.'; return; }
    localStorage.setItem('tierras.ultimoPueblo', pueblo.value);
    btn.disabled = true; btn.textContent = 'Buscando…';
    try {
      const q = new URLSearchParams({ pueblo: pueblo.value, poligono: pol.value });
      if (par.value) q.set('parcela', par.value);
      const fc = await api(`/api/sigpac/buscar?${q}`, { timeout: 90000 });
      if (!fc.features.length) { error.textContent = 'No se ha encontrado. Revisa el polígono y la parcela.'; return; }
      await store.guardarRecintos(fc.features);
      // Si hay varios agregados/zonas (pueblos agregados), se deja elegir.
      const porGrupo = new Map();
      for (const f of fc.features) {
        const k = par.value ? parcelaRef(f.properties) : `${f.properties.agregado}-${f.properties.zona}`;
        if (!porGrupo.has(k)) porGrupo.set(k, []);
        porGrupo.get(k).push(f);
      }
      if (porGrupo.size === 1) { mostrarResultado(fc.features); return; }
      resultados.append(el('h3', { text: 'Hay varias coincidencias' }),
        el('p', { class: 'muted', text: 'El municipio tiene pueblos agregados. Elige cuál:' }),
        el('div', {}, [...porGrupo.values()].map((fs) => {
          const p = fs[0].properties;
          return el('button', { class: 'list-item', type: 'button', onclick: () => mostrarResultado(fs) },
            el('span', { class: 'grow' }, el('span', { class: 'title', text: `Agregado ${p.agregado} · Zona ${p.zona}` }),
              el('span', { class: 'sub', text: `${fs.length} recinto${fs.length > 1 ? 's' : ''}` })),
            el('span', { class: 'chev', text: '›' }));
        })));
    } catch (err) {
      error.textContent = err instanceof OfflineError ? 'Sin conexión: la búsqueda necesita internet.' : err.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Buscar';
    }
  });
  abrirDialogo('Buscar tierra', form);
}

function mostrarResultado(features) {
  cerrarDialogo();
  mostrarVista('mapa');
  setTimeout(() => {
    mapa.resaltar(features);
    if (features.length === 1) abrirRecinto(features[0]);
    else toast(`${features.length} recintos encontrados. Toca uno para marcarlo.`);
  }, 80);
}

async function irAPueblo(id, error) {
  try {
    const c = await api(`/api/sigpac/pueblo/${encodeURIComponent(id)}`, { timeout: 60000 });
    cerrarDialogo();
    mostrarVista('mapa');
    mapa.irA(c.lat, c.lon, 15);
  } catch (err) {
    error.textContent = err instanceof OfflineError ? 'Sin conexión.' : err.message;
  }
}

// ---- Medir ----
const nf0 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDist = (m) => (m < 1000 ? `${nf0.format(m)} m` : `${nf2.format(m / 1000)} km`);
let modoMedir = 'distancia';

$('#btn-medir').addEventListener('click', () => {
  if (mapa.midiendo()) return cerrarMedir();
  cerrarSheet();
  $('#btn-medir').setAttribute('aria-pressed', 'true');
  $('#medir-panel').hidden = false;
  mapa.iniciarMedicion(modoMedir, pintarMedir);
});

function cerrarMedir() {
  mapa.terminarMedicion();
  $('#medir-panel').hidden = true;
  $('#btn-medir').setAttribute('aria-pressed', 'false');
}

function pintarMedir(r) {
  const panel = $('#medir-panel');
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Qué medir' },
    [['distancia', 'Distancia'], ['superficie', 'Superficie'], ['tierras', 'Tierras']].map(([m, t]) => el('button', {
      class: 'btn', type: 'button', text: t, 'aria-pressed': String(modoMedir === m),
      onclick: () => { modoMedir = m; mapa.iniciarMedicion(m, pintarMedir); },
    })));
  if (r.modo === 'tierras') { pintarMedirTierras(panel, seg, r); return; }
  let resultado;
  if (r.modo === 'distancia') {
    resultado = r.puntos < 2
      ? el('p', { class: 'muted', text: r.puntos ? 'Toca el siguiente punto.' : 'Toca el mapa para poner el primer punto.' })
      : el('p', { class: 'resultado', text: fmtDist(r.distancia) });
  } else {
    resultado = r.puntos < 3
      ? el('p', { class: 'muted', text: `Toca las esquinas de la zona (faltan ${3 - r.puntos} como mínimo).` })
      : el('p', { class: 'resultado' }, `${fmtHa(r.superficie / 10000)}`,
        el('small', { text: `${nf0.format(r.superficie)} m² · perímetro ${fmtDist(r.distancia)}` }));
  }
  rellenar(panel,
    seg,
    el('div', { 'aria-live': 'polite' }, resultado),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Deshacer punto', disabled: !r.puntos, onclick: mapa.deshacerPunto }),
      el('button', { class: 'btn', type: 'button', text: 'Empezar de nuevo', disabled: !r.puntos, onclick: mapa.borrarMedicion }),
      r.gps ? el('button', { class: 'btn', type: 'button', text: 'Punto donde estoy', onclick: () => {
        const acc = mapa.puntoGPS();
        if (acc > 15) toast(`Punto añadido (precisión del GPS: ±${Math.round(acc)} m).`);
      } }) : null,
      el('button', { class: 'btn btn-primary', type: 'button', text: 'Terminar', onclick: cerrarMedir })),
    r.gps || r.puntos ? null : el('p', { class: 'muted', style: 'margin:0.6rem 0 0', text: 'Consejo: con «Dónde estoy» activado puedes poner puntos caminando por la linde.' }));
}

// Medir tierras: tocar una (o varias) y ver superficie, perímetro y, si se tocan, el conjunto.
function pintarMedirTierras(panel, seg, r) {
  mapa.setVarias(r.varias, tierraVaciaMedir);
  const varias = el('input', { type: 'checkbox', checked: r.varias });
  varias.addEventListener('change', () => { mapa.setVarias(varias.checked); });
  const medida = (t) => `${fmtHa(t.areaM2 / 10000)} · perímetro ${fmtDist(t.perimetroM)}`;
  const lista = r.tierras.map((t) => el('li', { class: 'medida-tierra' },
    el('span', { class: 'dot', style: `background:${t.color}` }),
    el('span', { class: 'grow' }, el('strong', { text: `${t.n}. ${t.nombre}` }), el('span', { class: 'sub', text: medida(t) })),
    r.tierras.length > 1 ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Quitar ${t.nombre}`, text: '✕', onclick: () => mapa.quitarTierraMedida(t.id) }) : null));
  let conjunto = null;
  if (r.tierras.length > 1) {
    const total = r.tierras.reduce((s, t) => s + t.areaM2, 0);
    const juntos = r.grupos.filter((g) => g.indices.length > 1);
    const nombres = (g) => g.indices.map((i) => i + 1).join(', ').replace(/, (\d+)$/, ' y $1');
    conjunto = el('div', { class: 'conjunto' },
      el('p', { class: 'resultado', style: 'font-size:1.25rem' }, `Total: ${fmtHa(total / 10000)}`,
        el('small', { text: `${r.tierras.length} tierras` })),
      juntos.length === 0
        ? el('p', { class: 'muted', text: 'No son colindantes (no comparten linde).' })
        : juntos.map((g) => el('p', {},
          el('strong', { text: juntos.length === 1 && g.indices.length === r.tierras.length ? 'Son colindantes. Conjunto: ' : `Colindantes ${nombres(g)}. Conjunto: ` }),
          `${fmtHa(g.areaM2 / 10000)} · perímetro ${fmtDist(g.perimetroM)}`)));
  }
  rellenar(panel,
    seg,
    el('label', { class: 'check', style: 'min-height:2.5rem' }, varias, el('span', { text: 'Seleccionar varias (en el ordenador: Ctrl + clic)' })),
    el('div', { 'aria-live': 'polite' },
      r.tierras.length ? el('ul', { class: 'list medidas' }, lista)
        : el('p', { class: 'muted', text: 'Toca una tierra en el mapa para ver su superficie y su perímetro.' }),
      conjunto),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Empezar de nuevo', disabled: !r.tierras.length, onclick: mapa.borrarMedicion }),
      el('button', { class: 'btn btn-primary', type: 'button', text: 'Terminar', onclick: cerrarMedir })));
}

// Tocar una zona sin recinto en «Medir tierras»: con solo el Catastro visible, se mide
// la parcela catastral de ese punto.
async function tierraVaciaMedir(latlng, multiple) {
  const capas = mapa.getCapas();
  if (!(capas.catastro && !capas.recintos)) {
    toast('Toca dentro de una tierra. Si no ves los recintos, acerca el mapa.');
    return;
  }
  try {
    const d = await api(`/api/catastro/punto?lat=${latlng.lat.toFixed(7)}&lon=${latlng.lng.toFixed(7)}`, { timeout: 45000 });
    mapa.añadirTierra({ id: `catastro:${d.refcat}`, nombre: `Catastro ${d.refcat.slice(0, 7)} ${d.refcat.slice(7)}`, geom: d.geometry }, multiple);
  } catch (e) {
    toast(e instanceof OfflineError ? 'Sin conexión: el Catastro necesita internet.' : e.message, { error: true });
  }
}

// ---- GPS y capa ----
$('#btn-gps').addEventListener('click', () => {
  const on = mapa.toggleGPS((msg) => { toast(msg, { error: true }); $('#btn-gps').setAttribute('aria-pressed', 'false'); });
  $('#btn-gps').setAttribute('aria-pressed', String(on));
  if (mapa.midiendo()) setTimeout(() => mapa.iniciarMedicion(modoMedir, pintarMedir), 1500);
});
$('#btn-capa').addEventListener('click', dialogoCapas);

function pintarBotonCapas() {
  $('#capa-label').textContent = 'Capas';
}

function dialogoCapas() {
  const capas = mapa.getCapas();
  const base = el('div', { class: 'seg', role: 'group', 'aria-label': 'Fondo del mapa' },
    [['foto', 'Foto aérea'], ['mapa', 'Mapa']].map(([v, t]) => el('button', {
      class: 'btn', type: 'button', text: t, 'aria-pressed': String(capas.base === v),
      onclick: () => { mapa.setCapas({ base: v }); dialogoCapas(); },
    })));
  const check = (clave, texto, ayuda) => {
    const input = el('input', { type: 'checkbox', checked: capas[clave] });
    input.addEventListener('change', () => { mapa.setCapas({ [clave]: input.checked }); cerrarSheet(); renderLeyenda(); });
    return [el('label', { class: 'check' }, input, el('span', { text: texto })), ayuda ? el('p', { class: 'muted', style: 'margin:-0.3rem 0 0.6rem 2rem', text: ayuda }) : null];
  };
  abrirDialogo('Capas del mapa',
    el('h3', { text: 'Fondo' }), base,
    el('h3', { text: 'Encima' }),
    ...check('recintos', 'Recintos SIGPAC (bordes amarillos)'),
    ...check('catastro', 'Parcelas del Catastro', 'Se ven al acercar mucho el mapa. Si quitas los recintos SIGPAC y dejas solo el Catastro, al tocar una parcela verás sus datos catastrales.'),
    el('p', { class: 'muted', style: 'margin-top:1rem', text: 'Consejo: mantén pulsado el dedo en cualquier punto del mapa para ver sus coordenadas y cómo llegar.' }),
    el('div', { class: 'btn-row' }, el('button', { class: 'btn btn-primary', type: 'button', text: 'Hecho', onclick: cerrarDialogo })));
}

// ============================================================================
// Mis tierras
// ============================================================================

let filtroTierras = '';
let filtroDueno = '';

function renderTierras() {
  const cont = $('#tierras-content');
  const gs = grupos();
  const totalHa = gs.reduce((s, g) => s + g.ha, 0);
  rellenar(cont);
  if (!gs.length) {
    cont.append(el('div', { class: 'empty' },
      icon(['M3 20h18', 'M5 20V9l7-5 7 5v11']),
      el('h2', { text: 'Todavía no hay tierras marcadas' }),
      el('p', { text: 'Ve al Mapa, busca la tierra (o acércate y tócala) y pulsa «Es mía». También puedes importarlas desde un Excel.' }),
      el('div', { class: 'btn-row', style: 'justify-content:center' },
        el('button', { class: 'btn btn-primary', type: 'button', text: 'Ir al mapa', onclick: () => mostrarVista('mapa') }),
        el('button', { class: 'btn', type: 'button', text: 'Importar desde Excel', onclick: dialogoImportar }))));
    return;
  }
  cont.append(el('div', { class: 'btn-row', style: 'margin:0 0 0.75rem' },
    el('button', { class: 'btn', type: 'button', text: '⭱ Importar', onclick: dialogoImportar }),
    el('button', { class: 'btn', type: 'button', text: '⭳ Exportar', onclick: dialogoExportar })));
  cont.append(el('div', { class: 'card summary' },
    el('div', {}, el('div', { class: 'big', text: fmtHa(totalHa) }), el('div', { class: 'muted', text: 'en total' })),
    el('div', {}, el('div', { class: 'big', text: String(gs.length) }), el('div', { class: 'muted', text: gs.length === 1 ? 'tierra' : 'tierras' }))));
  cont.append(tarjetaMetricas(gs.filter((g) => !filtroDueno || String(g.owner_id || 0) === filtroDueno)));

  if (gs.length > 8) {
    const buscar = el('input', { type: 'search', placeholder: 'Buscar por nombre, pueblo o polígono', value: filtroTierras });
    buscar.addEventListener('input', () => {
      filtroTierras = buscar.value;
      const pos = buscar.selectionStart;
      renderTierras();
      const nuevo = $('#tierras-content input[type=search]');
      nuevo.focus(); nuevo.setSelectionRange(pos, pos);
    });
    cont.append(campo('Buscar', buscar));
  }
  // Si se ven tierras de varias personas (compartidas, o el administrador), filtro por dueño.
  const duenos = [...new Map(gs.map((g) => [g.owner_id || 0, g.mia ? 'Mías' : etiquetaDueno(g)])).entries()];
  if (duenos.length > 1) {
    const sel = el('select', {},
      el('option', { value: '', text: 'Todas' }),
      duenos.sort((a, b) => (a[1] === 'Mías' ? -1 : b[1] === 'Mías' ? 1 : a[1].localeCompare(b[1], 'es')))
        .map(([id, nombre]) => el('option', { value: String(id), text: nombre, selected: filtroDueno === String(id) })));
    sel.addEventListener('change', () => { filtroDueno = sel.value; renderTierras(); });
    cont.append(campo('Ver tierras de', sel));
  }
  const f = filtroTierras.trim().toLowerCase();
  const visibles = gs.filter((g) => (!filtroDueno || String(g.owner_id || 0) === filtroDueno)
    && (!f || `${nombreGrupo(g)} ${g.pueblo} ${g.owner_name} ${g.props.poligono} ${g.props.parcela}`.toLowerCase().includes(f)));
  const porPueblo = new Map();
  for (const g of visibles) {
    if (!porPueblo.has(g.pueblo)) porPueblo.set(g.pueblo, []);
    porPueblo.get(g.pueblo).push(g);
  }
  const notas = store.notasVisibles();
  for (const [pueblo, lista] of [...porPueblo].sort((a, b) => a[0].localeCompare(b[0], 'es'))) {
    const haPueblo = lista.reduce((s, g) => s + g.ha, 0);
    cont.append(el('h2', { class: 'group-title', text: `${pueblo} · ${fmtHa(haPueblo)}` }));
    const ul = el('ul', { class: 'list' });
    lista.sort((a, b) => a.props.poligono - b.props.poligono || a.props.parcela - b.props.parcela);
    for (const g of lista) {
      const n = notas.filter((x) => g.keys.has(x.parcela_key)).length;
      const pend = g.recintos.some((r) => r._pend);
      ul.append(el('li', {}, el('button', { class: 'list-item', type: 'button', onclick: () => abrirTierra(g.ref) },
        el('span', { class: 'dot', style: `background:${colorDe(g.recintos[0])}` }),
        el('span', { class: 'grow' },
          el('span', { class: 'title', text: nombreGrupo(g) }),
          el('span', { class: 'sub' }, [g.nombre ? refLabel(g.props) : null, g.cultivo ? nombreCultivo(g.cultivo) : null,
            g.recintos.length > 1 ? `${g.recintos.length} recintos` : null,
            n ? `${n} nota${n > 1 ? 's' : ''}` : null].filter(Boolean).join(' · '),
          g.mia ? null : ' ', g.mia ? null : el('span', { class: 'badge', text: `de ${etiquetaDueno(g)}` }),
          pend ? ' ' : null, pend ? el('span', { class: 'badge pend', text: 'por enviar' }) : null)),
        el('span', { class: 'right', text: fmtHa(g.ha) }),
        el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }))));
    }
    cont.append(ul);
  }
}

// Hectáreas por cultivo de la campaña elegida (con la superficie cultivable).
function tarjetaMetricas(gs) {
  const camp = el('select', { 'aria-label': 'Campaña' },
    listaCampanas(campanaActual()).map((c) => el('option', { value: c, text: `Campaña ${c}`, selected: c === campanaSel })));
  camp.addEventListener('change', () => setCampana(camp.value));
  const total = gs.reduce((t, g) => t + g.cultivable, 0);
  const sigpac = gs.reduce((t, g) => t + g.ha, 0);
  const ha = new Map();
  for (const g of gs) ha.set(g.cultivo || '', (ha.get(g.cultivo || '') || 0) + g.cultivable);
  const orden = (config.cultivos || []).map((c) => c.codigo);
  const filas = [...ha.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : b[1] - a[1] || orden.indexOf(a[0]) - orden.indexOf(b[0])));
  const pct = (h) => (total > 0 ? Math.round((h / total) * 100) : 0);
  const sinNada = filas.length === 1 && filas[0][0] === '';
  return el('div', { class: 'card metricas' },
    el('div', { class: 'metricas-cab' }, el('h2', { text: 'Cultivos' }), camp),
    el('p', { class: 'muted', text: Math.abs(total - sigpac) > 0.005
      ? `${fmtHa(total)} cultivables de ${fmtHa(sigpac)} en SIGPAC` : `${fmtHa(total)} cultivables` }),
    sinNada ? el('p', { class: 'muted', text: 'Aún no has indicado qué hay sembrado esta campaña. Abre una tierra y pulsa «Editar».' }) : null,
    el('ul', { class: 'barras' }, filas.map(([c, h]) => {
      const color = c ? cultivoInfo(c)?.color || SIN_CULTIVO : SIN_CULTIVO;
      return el('li', {},
        el('span', { class: 'barra-nombre' }, el('span', { class: 'dot', style: `background:${color}` }), ' ', c ? nombreCultivo(c) : 'Sin indicar'),
        el('span', { class: 'barra', role: 'img', 'aria-label': `${pct(h)} %` }, el('span', { style: `width:${pct(h)}%;background:${color}` })),
        el('span', { class: 'barra-valor', text: `${fmtHa(h)} · ${pct(h)} %` }));
    })));
}

// ============================================================================
// Importar y exportar
// ============================================================================

// Descarga un fichero de la API (con el token) y lo guarda con su nombre.
async function descargar(url) {
  const acc = accounts.active();
  let resp;
  try {
    resp = await fetch(url, { headers: { Authorization: `Bearer ${acc.token}` }, cache: 'no-store' });
  } catch {
    throw new OfflineError();
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new ApiError(resp.status, data);
  }
  const blob = await resp.blob();
  const nombre = /filename="?([^";]+)"?/.exec(resp.headers.get('Content-Disposition') || '')?.[1] || 'mis-tierras';
  const a = el('a', { href: URL.createObjectURL(blob), download: nombre });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  return nombre;
}

const ESTADOS_IMPORT = {
  ok: ['Se marcará', ''], ya: ['Ya la tienes', 'badge'], ajena: ['De otro usuario', 'badge pend'],
  no_encontrada: ['No encontrada', 'badge pend'], sin_pueblo: ['Pueblo desconocido', 'badge pend'],
  varias: ['Varias coincidencias', 'badge pend'], error: ['Error', 'badge pend'],
};

function dialogoImportar() {
  const fichero = el('input', { type: 'file', accept: '.xlsx,.xlsm,.csv,.txt' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Leer el fichero' });
  const form = el('form', {},
    el('p', { text: 'Sube un Excel (.xlsx) o un CSV con tus tierras. Se reconocen columnas como Pueblo, Polígono, Parcela, Recinto, Nombre (o Paraje) o Referencia catastral.' }),
    el('p', { class: 'muted', text: 'Si el Excel tiene una hoja por pueblo y no tiene columna de pueblo, se usa el nombre de la hoja. Las filas de «Total» se ignoran. Antes de marcar nada verás una lista para revisar.' }),
    el('button', { class: 'link-btn', type: 'button', text: 'Descargar una plantilla de ejemplo', onclick: async () => {
      try { await descargar('/api/importar/plantilla'); } catch (e) { toast(e instanceof OfflineError ? 'Necesitas conexión.' : e.message, { error: true }); }
    } }),
    campo('Fichero', fichero), error,
    el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }), btn));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const f = fichero.files[0];
    if (!f) { error.textContent = 'Elige un fichero.'; return; }
    btn.disabled = true; btn.textContent = 'Leyendo…';
    try {
      const fd = new FormData();
      fd.append('fichero', f);
      const acc = accounts.active();
      let resp;
      try {
        resp = await fetch('/api/importar/leer', { method: 'POST', body: fd, headers: { Authorization: `Bearer ${acc.token}` } });
      } catch { throw new OfflineError(); }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new ApiError(resp.status, data);
      importarRevisar(data.filas, data.avisos || [], data.campana || campanaActual());
    } catch (err) {
      error.textContent = err instanceof OfflineError ? 'Necesitas conexión para importar.' : err.message;
      btn.disabled = false; btn.textContent = 'Leer el fichero';
    }
  });
  abrirDialogo('Importar tierras', form);
}

async function importarRevisar(filas, avisos, campanaImport = campanaActual()) {
  const progreso = el('progress', { max: filas.length, value: 0 });
  const estado = el('p', { role: 'status', text: `Buscando ${filas.length} tierras en SIGPAC…` });
  abrirDialogo('Importar tierras', avisos.length ? el('div', { class: 'banner' }, avisos.join(' ')) : null, estado, progreso);
  const resultados = [];
  for (let i = 0; i < filas.length; i += 10) {
    try {
      const r = await api('/api/importar/buscar', { method: 'POST', body: { filas: filas.slice(i, i + 10) }, timeout: 90000 });
      resultados.push(...r.resultados);
    } catch (e) {
      rellenar($('#dialog-body'), el('p', { class: 'form-error', text: e instanceof OfflineError ? 'Se ha perdido la conexión. Vuelve a intentarlo.' : e.message }),
        el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', text: 'Volver', onclick: dialogoImportar })));
      return;
    }
    progreso.value = resultados.length;
    estado.textContent = `Buscando en SIGPAC… ${resultados.length} de ${filas.length}`;
  }
  if (store.currentUser()?.is_admin) await cargarUsuarios();
  const duenoImport = selectorDueno();
  const filasUI = resultados.map((res, i) => {
    const f = filas[i];
    const sel = el('input', { type: 'checkbox', checked: res.estado === 'ok', disabled: res.estado !== 'ok' });
    const [txt, cls] = ESTADOS_IMPORT[res.estado] || ['', ''];
    const titulo = `${res.pueblo || f.pueblo} · Pol. ${f.poligono ?? '?'} · Parc. ${f.parcela ?? '?'}${f.recinto ? ` · Rec. ${f.recinto}` : ''}`;
    const detalle = res.estado === 'ok' || res.estado === 'ya'
      ? `${res.features.length} recinto${res.features.length > 1 ? 's' : ''} · ${fmtHa(res.ha)}` : res.mensaje;
    return { res, f, sel, nodo: el('label', { class: 'list-item import-fila' }, sel,
      el('span', { class: 'grow' }, el('span', { class: 'title', text: f.nombre ? `${f.nombre} — ${titulo}` : titulo }),
        el('span', { class: 'sub', text: `${f.hoja ? `Hoja «${f.hoja}», fila ${f.fila} · ` : `Fila ${f.fila} · `}${detalle}` })),
      txt && res.estado !== 'ok' ? el('span', { class: cls, text: txt }) : null) };
  });
  const cuenta = (e) => resultados.filter((r) => r.estado === e).length;
  const problemas = resultados.length - cuenta('ok') - cuenta('ya');
  const btn = el('button', { class: 'btn btn-primary', type: 'button' });
  const actualizar = () => {
    const n = filasUI.filter((x) => x.sel.checked).length;
    btn.textContent = n ? `Marcar ${n} tierra${n > 1 ? 's' : ''}` : 'Nada que marcar';
    btn.disabled = !n;
  };
  filasUI.forEach((x) => x.sel.addEventListener('change', actualizar));
  actualizar();
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    let recintos = 0;
    const elegidas = filasUI.filter((x) => x.sel.checked);
    for (const { res, f } of elegidas) {
      await store.guardarRecintos(res.features);
      const haTotal = res.features.reduce((t, x) => t + (x.properties.ha || 0), 0);
      for (const feat of res.features) {
        const extra = {};
        if (f.cultivo_codigo) Object.assign(extra, { cultivo: f.cultivo_codigo, campana: campanaImport });
        // La superficie cultivable de la fila se reparte entre los recintos según su tamaño.
        if (typeof f.cultivable === 'number' && haTotal > 0) {
          extra.sup_cultivable = Math.round(f.cultivable * ((feat.properties.ha || 0) / haTotal) * 10000) / 10000;
        }
        await store.marcarParcela(feat, { nombre: f.nombre, pueblo: res.pueblo, dueno: duenoImport?.dueno(), ...extra });
        recintos++;
      }
    }
    cerrarDialogo();
    toast(`Importadas ${elegidas.length} tierras (${recintos} recintos).`);
    store.sincronizar().catch(() => {});
  });
  rellenar($('#dialog-body'),
    el('p', {}, el('strong', { text: `${cuenta('ok')} encontradas` }),
      ` · ${cuenta('ya')} ya marcadas · ${problemas} con problemas`),
    problemas ? el('p', { class: 'muted', text: 'Las que tienen problemas no se marcan. Si falta un pueblo o hay varias coincidencias, añádelo en «Pueblos» y vuelve a importar.' }) : null,
    duenoImport ? campo('A nombre de', duenoImport, 'Solo el administrador puede importar tierras para otro usuario.') : null,
    filas.some((f) => f.cultivo_codigo) ? el('p', { class: 'muted', text: `Los cultivos se guardan en la campaña ${campanaImport}.` }) : null,
    el('div', { class: 'import-lista' }, filasUI.map((x) => x.nodo)),
    el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }), btn));
}

const EXPORT_KEY = 'tierras.exportar';

async function dialogoExportar() {
  let campos;
  try { campos = (await api('/api/exportar/campos')).campos; } catch (e) {
    abrirDialogo('Exportar tierras', el('p', { class: 'form-error', text: e instanceof OfflineError ? 'Necesitas conexión para exportar.' : e.message }));
    return;
  }
  let prev = {};
  try { prev = JSON.parse(localStorage.getItem(EXPORT_KEY)) || {}; } catch { /* nada */ }
  let formato = prev.formato || 'xlsx';
  let agrupar = prev.agrupar || 'tierra';
  const segFormato = el('div', { class: 'seg', role: 'group', 'aria-label': 'Formato' });
  const pintarFormato = () => rellenar(segFormato, ...[['xlsx', 'Excel'], ['csv', 'CSV'], ['kml', 'Google Earth'], ['geojson', 'QGIS (GeoJSON)']]
    .map(([v, t]) => el('button', { class: 'btn', type: 'button', text: t, 'aria-pressed': String(formato === v), onclick: () => { formato = v; pintarFormato(); } })));
  pintarFormato();
  const segAgrupar = el('div', { class: 'seg', role: 'group', 'aria-label': 'Una fila por' });
  const pintarAgrupar = () => rellenar(segAgrupar, ...[['tierra', 'Por tierra (parcela)'], ['recinto', 'Por recinto']]
    .map(([v, t]) => el('button', { class: 'btn', type: 'button', text: t, 'aria-pressed': String(agrupar === v), onclick: () => { agrupar = v; pintarAgrupar(); } })));
  pintarAgrupar();
  const marcados = new Set(prev.campos || campos.filter((c) => c.defecto).map((c) => c.clave));
  const checks = campos.map((c) => {
    const input = el('input', { type: 'checkbox', checked: marcados.has(c.clave) });
    return { c, input, nodo: el('label', { class: 'check' }, input, el('span', { text: c.titulo })) };
  });
  const gs = grupos();
  const duenos = [...new Map(gs.map((g) => [g.owner_id || 0, g.mia ? 'Mías' : etiquetaDueno(g)])).entries()];
  const selDueno = duenos.length > 1
    ? el('select', {}, el('option', { value: '', text: 'Todas las que veo' }), duenos.map(([id, n]) => el('option', { value: String(id), text: n }))) : null;
  const selCampana = el('select', {}, listaCampanas(campanaActual()).map((c) => el('option', { value: c, text: c, selected: c === campanaSel })));
  const error = el('p', { class: 'form-error', role: 'alert' });
  const btn = el('button', { class: 'btn btn-primary', type: 'button', text: 'Descargar' });
  btn.addEventListener('click', async () => {
    const elegidos = checks.filter((x) => x.input.checked).map((x) => x.c.clave);
    if (!elegidos.length) { error.textContent = 'Marca al menos un dato.'; return; }
    localStorage.setItem(EXPORT_KEY, JSON.stringify({ formato, agrupar, campos: elegidos }));
    const q = new URLSearchParams({ formato, agrupar, campos: elegidos.join(',') });
    if (selDueno?.value) q.set('dueno', selDueno.value);
    q.set('campana', selCampana.value);
    btn.disabled = true; btn.textContent = 'Preparando…';
    try {
      const nombre = await descargar(`/api/exportar?${q}`);
      toast(`Descargado: ${nombre}`);
      cerrarDialogo();
    } catch (e) {
      error.textContent = e instanceof OfflineError ? 'Necesitas conexión para exportar.' : e.message;
      btn.disabled = false; btn.textContent = 'Descargar';
    }
  });
  abrirDialogo('Exportar tierras',
    el('h3', { text: 'Formato' }), segFormato,
    el('p', { class: 'muted', style: 'margin-top:-0.6rem', text: 'Google Earth y QGIS incluyen el dibujo de cada tierra.' }),
    el('h3', { text: 'Una fila por' }), segAgrupar,
    selDueno ? campo('Tierras de', selDueno) : null,
    campo('Campaña (para el cultivo)', selCampana),
    el('h3', { text: 'Datos' }),
    el('div', { class: 'export-campos' }, checks.map((x) => x.nodo)),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Todos', onclick: () => checks.forEach((x) => { x.input.checked = true; }) }),
      el('button', { class: 'btn', type: 'button', text: 'Los básicos', onclick: () => checks.forEach((x) => { x.input.checked = x.c.defecto; }) })),
    error,
    el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }), btn));
}

function abrirTierra(ref) {
  const g = grupos().find((x) => x.ref === ref);
  if (!g) { cerrarDialogo(); return; }
  cerrarSheet();
  const notas = store.notasVisibles().filter((n) => g.keys.has(n.parcela_key));
  abrirDialogo(nombreGrupo(g),
    el('p', { class: 'muted' }, `${g.pueblo} · ${refLabel(g.props)}`),
    el('dl', { class: 'kv' },
      el('dt', { text: 'Superficie' }), el('dd', { text: g.cultivableCambiada
        ? `${fmtHa(g.ha)} SIGPAC · ${fmtHa(g.cultivable)} cultivables` : fmtHa(g.ha) }),
      el('dt', { text: `Cultivo ${campanaSel}` }), el('dd', {}, g.cultivo
        ? el('span', { class: 'dot', style: `background:${cultivoInfo(g.cultivo)?.color || SIN_CULTIVO}` }) : null,
      g.cultivo ? ' ' : null, nombreCultivo(g.cultivo)),
      el('dt', { text: 'De' }), el('dd', {}, el('span', { class: 'dot', style: `background:${colorDe(g.recintos[0])}` }), ' ',
        g.mia ? 'Tuya' : `${etiquetaDueno(g)}${store.currentUser()?.is_admin ? '' : ' (compartida contigo)'}`),
      el('dt', { text: 'Recintos' }), el('dd', { text: g.recintos.map((r) => `${r.props.recinto} (${fmtHa(r.ha)})`).join(', ') })),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn btn-primary', type: 'button', text: '＋ Añadir nota', onclick: () => editarNota({ parcela_key: g.recintos[0].key }) }),
      el('button', { class: 'btn', type: 'button', text: 'Ver en el mapa', onclick: () => { cerrarDialogo(); mostrarVista('mapa'); setTimeout(() => mapa.verParcelas(g.recintos), 80); } })),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cómo llegar', onclick: () => {
        const mayor = g.recintos.reduce((a, b) => ((b.ha || 0) > (a.ha || 0) ? b : a));
        const p = geo.puntoInterior(mayor.geom);
        comoLlegar(p.lat, p.lng);
      } }),
      el('button', { class: 'btn', type: 'button', text: 'Imprimir o PDF', onclick: () => dialogoImprimir(g) })),
    el('h3', { text: `Notas (${notas.length})`, style: 'margin-top:1.25rem' }),
    notas.length ? el('div', {}, notas.map(tarjetaNota)) : el('p', { class: 'muted', text: 'Sin notas todavía.' }),
    g.editable ? el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Editar', onclick: () => editarTierra(g) }),
      store.currentUser()?.is_admin ? el('button', { class: 'btn', type: 'button', text: 'Cambiar dueño', onclick: () => cambiarDueno(g) }) : null,
      el('button', { class: 'btn btn-danger', type: 'button', text: g.mia ? 'Ya no es mía' : 'Quitar tierra', onclick: () => quitarTierra(g) }))
      : el('p', { class: 'muted', style: 'margin-top:1rem', text: 'Es una tierra compartida contigo: puedes verla y escribir notas, pero solo su dueño puede cambiarla.' }));
}

async function cambiarDueno(g) {
  let usuarios = [];
  try { usuarios = (await api('/api/usuarios/nombres')).usuarios; } catch (e) {
    toast(e instanceof OfflineError ? 'Necesitas conexión para esto.' : e.message, { error: true });
    return;
  }
  usuariosConocidos = usuarios;
  const sel = el('select', {}, usuarios.map((u) => el('option', { value: u.id, text: nombreDueno(u.id, u.display_name, u.username), selected: u.id === g.owner_id })));
  const error = el('p', { class: 'form-error', role: 'alert' });
  const form = el('form', {},
    el('p', { text: `«${nombreGrupo(g)}» pasará a ser del usuario que elijas. Él la verá como suya y podrá cambiarla.` }),
    campo('Nuevo dueño', sel), error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: () => abrirTierra(g.ref) }),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Cambiar dueño' })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/parcelas/propietario', { method: 'POST', body: { keys: [...g.keys], owner_id: Number(sel.value) } });
      await store.sincronizar();
      toast('Dueño cambiado.');
      cerrarDialogo();
    } catch (err) { error.textContent = err instanceof OfflineError ? 'Necesitas conexión para esto.' : err.message; }
  });
  abrirDialogo('Cambiar dueño', form);
}

function dialogoImprimir(g, volver = () => abrirTierra(g.ref)) {
  dialogoImprimirRecintos({
    titulo: nombreGrupo(g),
    pueblo: g.pueblo,
    titular: g.mia ? (store.currentUser()?.display_name || '—') : etiquetaDueno(g),
    recintos: g.recintos.map((r) => ({ props: r.props, geom: r.geom, ha: r.ha })),
    notaKeys: g.keys,
    extra: [
      g.cultivableCambiada ? ['Superficie cultivable', fmtHa(g.cultivable)] : null,
      g.cultivo ? [`Cultivo ${campanaSel}`, nombreCultivo(g.cultivo)] : null,
    ].filter(Boolean),
    volver,
  });
}

// Imprime uno o varios recintos (sean tuyos o no). `parcela` = todos los recintos
// de la misma parcela, para ofrecer imprimirla entera.
function dialogoImprimirRecintos({ titulo, pueblo, titular, recintos, parcela = null, notaKeys = null, extra = [], volver = cerrarDialogo }) {
  const conNotas = el('input', { type: 'checkbox', checked: true });
  const entera = el('input', { type: 'checkbox' });
  const estado = el('p', { role: 'status', class: 'muted' });
  const btn = el('button', { class: 'btn btn-primary', type: 'button', text: 'Imprimir' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    estado.textContent = 'Preparando el plano…';
    const lista = (entera.checked && parcela ? parcela : recintos).slice().sort((a, b) => a.props.recinto - b.props.recinto);
    const features = lista.map((r) => ({ type: 'Feature', properties: r.props, geometry: r.geom }));
    const etiquetas = lista.length > 1 ? lista.map((r) => ({ ...geo.puntoInterior(r.geom), texto: String(r.props.recinto) })) : [];
    const imagen = await impresion.dibujarPlano(features, etiquetas);
    const notas = notaKeys && conNotas.checked
      ? store.notasVisibles().filter((n) => notaKeys.has(n.parcela_key)).map((n) => ({ fecha: fmtFecha(n.fecha), autor: n.author_name, texto: n.texto }))
      : [];
    const p = lista[0].props;
    const acceso = geo.puntoInterior(lista.reduce((a, b) => ((b.ha || 0) > (a.ha || 0) ? b : a)).geom);
    cerrarDialogo();
    await impresion.imprimir({
      titulo,
      subtitulo: `${pueblo} · ${refLabel(p)}`,
      datos: [
        ['Superficie', fmtHa(lista.reduce((t, r) => t + (r.ha || 0), 0))],
        ...(entera.checked && parcela ? [] : extra),
        ['Dueño', titular],
        ['Referencia SIGPAC', `${p.provincia}:${p.municipio}:${p.agregado}:${p.zona}:${p.poligono}:${p.parcela}`],
        ['Recintos', lista.map((r) => `${r.props.recinto} (${fmtHa(r.ha)})`).join(', ')],
        ['Punto de acceso', geo.textoCoordenadas(acceso.lat, acceso.lng).decimal],
      ],
      imagen,
      notas,
    });
  });
  abrirDialogo('Imprimir o guardar en PDF',
    el('p', { text: 'Se prepara una hoja con el plano sobre la foto aérea y sus datos. En la ventana de imprimir puedes elegir la impresora o «Guardar como PDF».' }),
    parcela && parcela.length > recintos.length
      ? el('label', { class: 'check' }, entera, el('span', { text: `Imprimir toda la parcela (${parcela.length} recintos)` })) : null,
    notaKeys ? el('label', { class: 'check' }, conNotas, el('span', { text: 'Incluir las notas de esta tierra' })) : null,
    estado,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Volver', onclick: volver }), btn));
}

function editarTierra(g) {
  const nombre = el('input', { maxlength: 80, value: g.nombre });
  // Cultivo por campaña: se edita una copia y se guarda todo junto.
  const cultivos = {};
  for (const r of g.recintos) Object.assign(cultivos, r.cultivos || {});
  const selCampana = el('select', {}, listaCampanas(campanaActual()).map((c) => el('option', { value: c, text: c, selected: c === campanaSel })));
  const selCultivo = el('select', {});
  const pintarCultivo = () => rellenar(selCultivo, el('option', { value: '', text: 'Sin indicar' }),
    (config.cultivos || []).map((c) => el('option', { value: c.codigo, text: c.nombre, selected: cultivos[selCampana.value] === c.codigo })));
  pintarCultivo();
  selCampana.addEventListener('change', pintarCultivo);
  selCultivo.addEventListener('change', () => {
    if (selCultivo.value) cultivos[selCampana.value] = selCultivo.value; else delete cultivos[selCampana.value];
  });
  // Texto con teclado numérico: así se puede escribir la coma decimal en cualquier móvil.
  const decimal = (n) => String(Math.round(n * 10000) / 10000).replace('.', ',');
  const sup = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'sup-cultivable',
    placeholder: decimal(g.ha), value: g.cultivableCambiada ? decimal(g.cultivable) : '' });
  // Color propio: muestras grandes, fáciles de tocar.
  let color = g.color;
  const muestras = el('div', { class: 'muestras', role: 'group', 'aria-label': 'Color de la tierra' });
  const pintarMuestras = () => rellenar(muestras,
    el('button', { type: 'button', class: 'muestra-color ninguno', 'aria-pressed': String(!color), 'aria-label': 'Sin color elegido', text: '✕', onclick: () => { color = ''; pintarMuestras(); } }),
    COLORES_ELEGIBLES.map((c) => el('button', { type: 'button', class: 'muestra-color', style: `background:${c}`, 'aria-pressed': String(color === c),
      'aria-label': `Color ${c}`, onclick: () => { color = c; pintarMuestras(); } })));
  pintarMuestras();
  const error = el('p', { class: 'form-error', role: 'alert' });
  const form = el('form', {},
    campo('Nombre de la tierra', nombre),
    el('h3', { text: 'Cultivo' }),
    el('div', { class: 'fila-campos' }, campo('Campaña', selCampana), campo('Sembrado de', selCultivo)),
    campo('Superficie cultivable (ha)', sup, `Déjalo vacío para usar la de SIGPAC (${fmtHa(g.ha)}). Es la que cuenta en las métricas.`),
    el('h3', { text: 'Color en el mapa' }),
    muestras,
    el('p', { class: 'muted', text: 'Se ve cuando la leyenda está en «Colorear por: Mi color».' }),
    error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: () => abrirTierra(g.ref) }),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar' })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const txt = sup.value.trim().replace(',', '.');
    const total = txt === '' ? null : Number(txt);
    if (total !== null && (!Number.isFinite(total) || total < 0 || total > g.ha * 1.05 + 0.001)) {
      error.textContent = `La superficie cultivable tiene que estar entre 0 y ${fmtHa(g.ha)}.`;
      return;
    }
    for (const r of g.recintos) {
      // La superficie cultivable se reparte entre los recintos según su tamaño.
      const parte = total === null ? null : (g.ha > 0 ? Math.round(total * ((r.ha || 0) / g.ha) * 10000) / 10000 : 0);
      await store.editarParcela(r.key, { nombre: nombre.value.trim(), cultivos: { ...cultivos }, sup_cultivable: parte, color });
    }
    toast('Guardado.');
    abrirTierra(g.ref);
  });
  abrirDialogo('Editar tierra', form);
}

async function quitarTierra(g) {
  const ok = await confirmar(`«${nombreGrupo(g)}» dejará de estar marcada como tuya. Las notas no se borran.`, { ok: 'Sí, quitar', peligro: true });
  if (!ok) return abrirTierra(g.ref);
  for (const r of g.recintos) await store.desmarcarParcela(r.key);
  toast('Tierra quitada.');
}

// ============================================================================
// Notas
// ============================================================================

let filtroNotas = '';

function tarjetaNota(n) {
  const editable = store.puedeEditar(n);
  return el('button', { class: 'card nota', type: 'button', onclick: () => (editable ? editarNota(n) : verNota(n)) },
    el('div', { class: 'nota-head' },
      el('span', { class: 'nota-fecha', text: fmtFecha(n.fecha) }),
      el('span', { class: 'nota-tierra', text: nombreTierra(n.parcela_key) }),
      n._pend ? el('span', { class: 'badge pend', text: 'por enviar' }) : null),
    el('p', { class: 'nota-texto', text: n.texto.length > 400 ? `${n.texto.slice(0, 400)}…` : n.texto }),
    el('div', { class: 'nota-autor', text: `Escrita por ${n.author_name}` }));
}

function renderNotas() {
  const cont = $('#notas-content');
  rellenar(cont);
  const todas = store.notasVisibles();
  const gs = grupos();
  if (todas.length) {
    const sel = el('select', {},
      el('option', { value: '', text: 'Todas las tierras' }),
      el('option', { value: '__general', text: 'Solo generales', selected: filtroNotas === '__general' }),
      gs.map((g) => el('option', { value: g.ref, text: nombreGrupo(g), selected: filtroNotas === g.ref })));
    sel.addEventListener('change', () => { filtroNotas = sel.value; renderNotas(); });
    cont.append(el('div', { class: 'toolbar' }, campo('Ver notas de', sel)));
  }
  let lista = todas;
  if (filtroNotas === '__general') lista = todas.filter((n) => !n.parcela_key);
  else if (filtroNotas) {
    const g = gs.find((x) => x.ref === filtroNotas);
    lista = g ? todas.filter((n) => g.keys.has(n.parcela_key)) : todas;
  }
  if (!lista.length) {
    cont.append(el('div', { class: 'empty' },
      icon(['M6 3h9l4 4v14H6z', 'M14 3v5h5M9 13h7M9 17h5']),
      el('h2', { text: todas.length ? 'No hay notas con ese filtro' : 'Todavía no hay notas' }),
      el('p', { text: 'Apunta lo que haces en el campo: siembras, abonados, tratamientos, cosechas…' })));
    return;
  }
  let mes = '';
  for (const n of lista) {
    const m = n.fecha.slice(0, 7);
    if (m !== mes) { mes = m; cont.append(el('h2', { class: 'group-title', text: fmtMes(n.fecha) })); }
    cont.append(tarjetaNota(n));
  }
}

$('#btn-nueva-nota').addEventListener('click', () => editarNota({}));

function selectorTierra(valor) {
  const gs = grupos().sort((a, b) => a.pueblo.localeCompare(b.pueblo, 'es') || nombreGrupo(a).localeCompare(nombreGrupo(b), 'es'));
  const actualGrupo = valor ? grupoDeKey(valor) : null;
  const sel = el('select', {}, el('option', { value: '', text: 'General (sin tierra concreta)' }));
  const porPueblo = new Map();
  for (const g of gs) { if (!porPueblo.has(g.pueblo)) porPueblo.set(g.pueblo, []); porPueblo.get(g.pueblo).push(g); }
  for (const [pueblo, lista] of porPueblo) {
    sel.append(el('optgroup', { label: pueblo }, lista.map((g) => el('option', {
      value: g.recintos[0].key, text: `${nombreGrupo(g)} (${fmtHa(g.ha)})`, selected: actualGrupo?.ref === g.ref,
    }))));
  }
  if (valor && !actualGrupo) sel.append(el('option', { value: valor, text: nombreTierra(valor), selected: true }));
  return sel;
}

function editarNota(n) {
  const nueva = !n.id;
  const tierra = selectorTierra(n.parcela_key);
  const fecha = el('input', { type: 'date', value: n.fecha || today(), max: '2100-12-31', required: true });
  const texto = el('textarea', { maxlength: 5000, placeholder: 'Qué se ha hecho: labor, producto, cantidad, máquina, observaciones…' });
  texto.value = n.texto || '';
  const error = el('p', { class: 'form-error', role: 'alert' });
  const form = el('form', {},
    campo('Tierra', tierra), campo('Fecha', fecha),
    campo('Nota', texto, 'Consejo: en el móvil puedes dictar con el micrófono del teclado.'),
    error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar nota' })),
    nueva ? null : el('div', { class: 'btn-row' },
      el('button', { class: 'btn btn-danger', type: 'button', text: 'Borrar nota', onclick: async () => {
        if (await confirmar('La nota se borrará para todos.', { ok: 'Sí, borrar', peligro: true })) {
          await store.borrarNota(n.id);
          toast('Nota borrada.');
        } else editarNota(n);
      } })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!texto.value.trim()) { error.textContent = 'Escribe algo en la nota.'; return; }
    if (!fecha.value) { error.textContent = 'Pon la fecha.'; return; }
    await store.guardarNota({ id: n.id, parcela_key: tierra.value || null, fecha: fecha.value, texto: texto.value.trim() });
    cerrarDialogo();
    toast(store.getState().online ? 'Nota guardada.' : 'Nota guardada en el móvil. Se enviará cuando haya cobertura.');
  });
  abrirDialogo(nueva ? 'Nueva nota' : 'Editar nota', form);
  if (nueva) setTimeout(() => texto.focus(), 50);
}

function verNota(n) {
  abrirDialogo('Nota',
    el('p', { class: 'nota-head' }, el('span', { class: 'nota-fecha', text: fmtFecha(n.fecha) }), ' ',
      el('span', { class: 'nota-tierra', text: nombreTierra(n.parcela_key) })),
    el('p', { class: 'nota-texto', text: n.texto }),
    el('p', { class: 'nota-autor', text: `Escrita por ${n.author_name}. Solo quien la escribió puede cambiarla.` }),
    el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', text: 'Cerrar', onclick: cerrarDialogo })));
}

// ============================================================================
// Menú de cuenta
// ============================================================================

$('#avatar-btn').addEventListener('click', menuCuenta);

function menuCuenta() {
  const actual = accounts.active();
  const lista = accounts.list();
  const u = store.currentUser();
  const item = (texto, fn, cls = 'btn') => el('li', {}, el('button', { class: `${cls} btn-block`, type: 'button', text: texto, onclick: fn, style: 'margin-bottom:0.5rem;justify-content:flex-start' }));
  abrirDialogo('Cuenta y ajustes',
    el('h3', { text: 'Cuentas en este dispositivo' }),
    el('ul', { class: 'list' }, lista.map((a) => el('li', {}, el('button', {
      class: `list-item account${a.id === actual?.id ? ' active' : ''}`, type: 'button',
      'aria-current': a.id === actual?.id ? 'true' : null,
      onclick: () => cambiarCuenta(a),
    },
    el('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(a.display_name), style: 'display:grid;place-items:center' }),
    el('span', { class: 'grow' }, el('span', { class: 'title', text: a.display_name }),
      el('span', { class: 'sub', text: a.expired ? 'Sesión caducada · tocar para entrar' : (a.id === actual?.id ? 'En uso' : `@${a.username}`) })),
    a.id === actual?.id ? el('span', { class: 'right', text: '✓' }) : null)))),
    el('ul', { class: 'menu' },
      item('＋ Añadir otra cuenta', () => { cerrarDialogo(); mostrarAuth('add'); })),
    el('h3', { text: 'Ajustes' }),
    el('ul', { class: 'menu' },
      item('Accesibilidad (tamaño de letra, contraste…)', dialogoAccesibilidad),
      item('Usar sin conexión (descargar mapas)', dialogoOffline),
      item('Compartir mis tierras', dialogoCompartir),
      item('Cambiar mi nombre o contraseña', dialogoPerfil),
      u?.is_admin ? item('Usuarios', dialogoUsuarios) : null,
      u?.is_admin ? item('Pueblos', () => dialogoPueblos()) : null,
      item('Acerca de', dialogoAcercaDe)),
    el('ul', { class: 'menu' },
      item(`Cerrar sesión de ${actual?.display_name || ''}`, cerrarSesion, 'btn btn-danger')));
}

async function cambiarCuenta(a) {
  cerrarDialogo();
  if (a.id === accounts.active()?.id && !a.expired) return;
  accounts.setActive(a.id);
  if (a.expired) return mostrarAuth('reauth', { username: a.username });
  await entrarEnApp(a);
  toast(`Ahora estás como ${a.display_name}.`);
}

async function cerrarSesion() {
  const acc = accounts.active();
  const pendientes = store.getState().pendientes;
  const aviso = pendientes
    ? `Hay ${pendientes} cambio(s) sin enviar que se perderán si cierras la sesión ahora. ¿Cerrar igualmente?`
    : `Se cerrará la sesión de ${acc.display_name} en este dispositivo.`;
  if (!(await confirmar(aviso, { ok: 'Cerrar sesión', peligro: pendientes > 0 }))) return menuCuenta();
  try { await api('/api/logout', { method: 'POST' }); } catch { /* da igual si no hay conexión */ }
  store.cerrarCuenta();
  await store.borrarDatosCuenta(acc.id);
  accounts.remove(acc.id);
  const siguiente = accounts.active();
  if (siguiente) await entrarEnApp(siguiente); else mostrarAuth('login');
}

// ---- Accesibilidad ----
function dialogoAccesibilidad() {
  const uid = accounts.active()?.id;
  const prefs = a11y.load(uid);
  const grupo = (titulo, clave, ayuda) => {
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': titulo }, a11y.OPTIONS[clave].map(([valor, texto]) => {
      const b = el('button', { class: 'btn', type: 'button', text: texto, 'aria-pressed': String(prefs[clave] === valor) });
      b.addEventListener('click', () => {
        prefs[clave] = valor;
        a11y.save(uid, prefs);
        seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      });
      return b;
    }));
    return [el('h3', { text: titulo }), ayuda ? el('p', { class: 'muted', text: ayuda }) : null, seg];
  };
  const check = (texto, clave) => {
    const input = el('input', { type: 'checkbox', checked: prefs[clave] });
    input.addEventListener('change', () => { prefs[clave] = input.checked; a11y.save(uid, prefs); });
    return el('label', { class: 'check' }, input, el('span', { text: texto }));
  };
  abrirDialogo('Accesibilidad',
    el('div', { class: 'preview' }, el('strong', { text: 'Texto de ejemplo. ' }), 'Así se verán las notas y los botones.'),
    ...grupo('Tamaño de letra', 'text', '«Como el sistema» usa el tamaño de letra que tengas puesto en el móvil.'),
    ...grupo('Tema', 'theme'),
    ...grupo('Contraste', 'contrast'),
    ...grupo('Animaciones', 'motion'),
    check('Botones más grandes', 'big'),
    check('Letra en negrita', 'bold'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Volver a lo del sistema', onclick: () => { a11y.save(uid, { ...a11y.DEFAULTS }); dialogoAccesibilidad(); } }),
      el('button', { class: 'btn btn-primary', type: 'button', text: 'Hecho', onclick: cerrarDialogo })));
}

// ---- Sin conexión ----
async function dialogoOffline() {
  if (!offline.disponible()) {
    abrirDialogo('Usar sin conexión',
      el('p', { text: 'Para guardar mapas en el móvil hay que entrar por la dirección segura (https://…), no por la dirección de casa.' }),
      el('p', { class: 'muted', text: 'Las notas sí se guardan en el móvil y se envían después aunque no haya cobertura.' }));
    return;
  }
  const [zonas, esp] = await Promise.all([offline.zonas(), offline.espacio()]);
  const detalle = el('input', { type: 'checkbox' });
  const info = el('p', { class: 'muted' });
  const progreso = el('progress', { max: 100, value: 0, hidden: true });
  const estado = el('p', { role: 'status' });
  let ctrl = null;

  const btnMias = el('button', { class: 'btn btn-primary', type: 'button', text: 'Descargar alrededor de mis tierras' });
  const btnZona = el('button', { class: 'btn', type: 'button', text: 'Descargar la zona que veo en el mapa' });
  const btnCancelar = el('button', { class: 'btn btn-danger', type: 'button', text: 'Cancelar descarga', hidden: true });

  const lanzar = async (plan, nombre) => {
    if (!plan) { estado.textContent = 'Primero marca alguna tierra.'; return; }
    const est = offline.estimar(plan.tiles);
    if (est.demasiadas) { estado.textContent = `Es demasiado grande (${est.n} teselas). Acerca más el mapa o quita «más detalle».`; return; }
    if (!(await confirmarEnLinea(estado, `Se descargarán unos ${est.mb} MB. Mejor con wifi.`))) return;
    ctrl = new AbortController();
    btnMias.disabled = btnZona.disabled = true;
    btnCancelar.hidden = false; progreso.hidden = false;
    const res = await offline.descargar(plan, nombre, {
      signal: ctrl.signal,
      catastro: mapa.getCapas().catastro,
      onProgress: (h, t) => { progreso.value = Math.round((h / t) * 100); estado.textContent = `Descargando… ${progreso.value} %`; },
    });
    btnMias.disabled = btnZona.disabled = false;
    btnCancelar.hidden = true; progreso.hidden = true;
    if (res.cancelado) estado.textContent = 'Descarga cancelada.';
    else if (res.fallos) estado.textContent = `Descarga terminada con ${res.fallos} fallos. Puedes repetirla para completarla.`;
    else { estado.textContent = ''; toast('Zona descargada. Ya puedes usarla sin cobertura.'); dialogoOffline(); }
  };

  btnMias.addEventListener('click', () => lanzar(offline.planMisTierras(store.parcelasActivas(), detalle.checked), 'Alrededor de mis tierras'));
  btnZona.addEventListener('click', () => {
    const m = mapa.getMap();
    if (m.getZoom() < 13) { estado.textContent = 'Acerca más el mapa antes de descargar la zona que ves.'; return; }
    const b = m.getBounds();
    lanzar(offline.planZona([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], detalle.checked), `Zona del mapa`);
  });
  btnCancelar.addEventListener('click', () => ctrl?.abort());

  if (esp) info.textContent = `Espacio usado por la app: ${esp.usadoMB} MB · libre en el móvil: ${esp.libreMB > 10240 ? 'más de 10 GB' : `${esp.libreMB} MB`}`;
  abrirDialogo('Usar sin conexión',
    el('p', { text: 'Descarga la foto aérea y los recintos para verlos donde no hay cobertura. Las notas que apuntes sin conexión se envían solas al volver la cobertura.' }),
    el('label', { class: 'check' }, detalle, el('span', { text: 'Más detalle al acercar (ocupa unas 4 veces más)' })),
    el('div', { class: 'btn-row' }, btnMias, btnZona, btnCancelar),
    progreso, estado, info,
    el('h3', { text: 'Zonas descargadas' }),
    zonas.length ? el('ul', { class: 'list' }, zonas.map((z) => el('li', { class: 'card' },
      el('strong', { text: z.nombre }), el('br'),
      el('span', { class: 'muted', text: `${new Date(z.fecha).toLocaleDateString('es-ES')} · ${z.teselas} teselas` }))))
      : el('p', { class: 'muted', text: 'Ninguna todavía.' }),
    zonas.length ? el('div', { class: 'btn-row' }, el('button', { class: 'btn btn-danger', type: 'button', text: 'Borrar todos los mapas descargados', onclick: async () => {
      if (await confirmar('Se borrarán los mapas guardados en este móvil. Las tierras y notas no se tocan.', { ok: 'Sí, borrar', peligro: true })) {
        await offline.borrarTodo();
        toast('Mapas borrados.');
      }
      dialogoOffline();
    } })) : null);
}

function confirmarEnLinea(zona, texto) {
  return new Promise((resolve) => {
    const caja = el('div', { class: 'banner' }, el('p', { text: texto }),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: () => { caja.remove(); resolve(false); } }),
        el('button', { class: 'btn btn-primary', type: 'button', text: 'Descargar', onclick: () => { caja.remove(); resolve(true); } })));
    rellenar(zona, caja);
  });
}

// ---- Compartir ----
async function dialogoCompartir() {
  let usuarios; let estado;
  try {
    [usuarios, estado] = await Promise.all([api('/api/usuarios/nombres'), api('/api/compartir')]);
  } catch (e) {
    abrirDialogo('Compartir mis tierras', el('p', { class: 'form-error', text: e instanceof OfflineError ? 'Necesitas conexión para esto.' : e.message }));
    return;
  }
  const yo = store.currentUser()?.id;
  const otros = usuarios.usuarios.filter((u) => u.id !== yo);
  const checks = otros.map((u) => {
    const input = el('input', { type: 'checkbox', checked: estado.con.includes(u.id), value: u.id });
    return { u, input, label: el('label', { class: 'check' }, input, el('span', { text: `${u.display_name} (@${u.username})` })) };
  });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const form = el('form', {},
    el('p', { text: 'Las personas que marques verán todas tus tierras y sus notas, y podrán escribir notas en ellas con su nombre. No podrán cambiarlas ni quitarlas.' }),
    otros.length ? el('div', {}, checks.map((c) => c.label)) : el('p', { class: 'muted', text: 'No hay más usuarios. El administrador puede crearlos en «Usuarios».' }),
    estado.conmigo.length ? el('p', { class: 'muted', style: 'margin-top:1rem', text: `Comparten sus tierras contigo: ${estado.conmigo.map((u) => u.display_name).join(', ')}.` }) : null,
    error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }),
      otros.length ? el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar' }) : null));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/compartir', { method: 'PUT', body: { user_ids: checks.filter((c) => c.input.checked).map((c) => c.u.id) } });
      toast('Guardado. Lo verán la próxima vez que se sincronice su app.');
      cerrarDialogo();
    } catch (err) { error.textContent = err instanceof OfflineError ? 'Necesitas conexión para esto.' : err.message; }
  });
  abrirDialogo('Compartir mis tierras', form);
}

// ---- Perfil ----
function dialogoPerfil() {
  const u = store.currentUser();
  const nombre = el('input', { maxlength: 60, value: u.display_name, autocomplete: 'name' });
  const actual = el('input', { type: 'password', autocomplete: 'current-password' });
  const nueva = el('input', { type: 'password', autocomplete: 'new-password', minlength: 8 });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const fNombre = el('form', {}, campo('Tu nombre', nombre),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar nombre' }));
  fNombre.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/me', { method: 'PUT', body: { display_name: nombre.value } });
      accounts.update(u.id, r.user); Object.assign(u, r.user);
      $('#avatar-btn').textContent = initials(r.user.display_name);
      toast('Nombre cambiado.');
    } catch (err) { error.textContent = err.message; }
  });
  const fPass = el('form', {}, campo('Contraseña actual', actual), campo('Contraseña nueva', nueva, 'Mínimo 8 caracteres.'),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Cambiar contraseña' }));
  fPass.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/me/password', { method: 'POST', body: { actual: actual.value, nueva: nueva.value } });
      actual.value = nueva.value = '';
      toast('Contraseña cambiada.');
    } catch (err) { error.textContent = err instanceof OfflineError ? 'Necesitas conexión para esto.' : err.message; }
  });
  const sesiones = el('div', {}, el('p', { class: 'muted', text: 'Cargando…' }));
  const pintarSesiones = (lista) => {
    const fmt = (ms) => new Date(ms).toLocaleString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    rellenar(sesiones,
      el('ul', { class: 'list' }, lista.map((s) => el('li', { class: 'card' },
        el('strong', { text: s.device }), s.actual ? el('span', { class: 'badge', style: 'margin-left:0.5rem', text: 'este dispositivo' }) : null,
        el('div', { class: 'muted', text: `Último uso: ${fmt(s.last_used)}${s.ip ? ` · IP ${s.ip}` : ''}` }),
        el('div', { class: 'muted', text: `Desde: ${fmt(s.created_at)}` }),
        s.actual ? null : el('button', { class: 'btn btn-danger', type: 'button', text: 'Cerrar esta sesión', style: 'margin-top:0.5rem', onclick: async () => {
          if (!(await confirmar(`Se cerrará la sesión en «${s.device}». Ese dispositivo tendrá que volver a entrar con la contraseña.`, { ok: 'Cerrar sesión', peligro: true }))) return dialogoPerfil();
          try { await api(`/api/me/sesiones/${s.id}`, { method: 'DELETE' }); toast('Sesión cerrada.'); } catch (e) { toast(e.message, { error: true }); }
          dialogoPerfil();
        } })))),
      lista.length > 1 ? el('button', { class: 'btn btn-danger btn-block', type: 'button', text: 'Cerrar todas las demás', onclick: async () => {
        if (!(await confirmar('Se cerrarán todas tus sesiones menos la de este dispositivo. Úsalo si has perdido un móvil.', { ok: 'Cerrar las demás', peligro: true }))) return dialogoPerfil();
        try { await api('/api/me/sesiones/cerrar-otras', { method: 'POST' }); toast('Sesiones cerradas.'); } catch (e) { toast(e.message, { error: true }); }
        dialogoPerfil();
      } }) : null);
  };
  api('/api/me/sesiones').then((r) => pintarSesiones(r.sesiones))
    .catch((e) => rellenar(sesiones, el('p', { class: 'muted', text: e instanceof OfflineError ? 'Sin conexión: no se pueden ver las sesiones.' : e.message })));
  abrirDialogo('Mi cuenta', fNombre, el('hr'), fPass, error, el('hr'),
    el('h3', { text: 'Sesiones abiertas' }),
    el('p', { class: 'muted', text: 'Dispositivos donde está abierta tu cuenta. Si pierdes un móvil, cierra su sesión desde aquí.' }),
    sesiones);
}

// ---- Usuarios (admin) ----
async function dialogoUsuarios() {
  let lista = [];
  try { lista = (await api('/api/usuarios')).usuarios; } catch (err) {
    abrirDialogo('Usuarios', el('p', { class: 'form-error', text: err instanceof OfflineError ? 'Necesitas conexión para administrar usuarios.' : err.message }));
    return;
  }
  abrirDialogo('Usuarios',
    el('ul', { class: 'list' }, lista.map((u) => el('li', {}, el('button', { class: 'list-item', type: 'button', onclick: () => editarUsuario(u) },
      el('span', { class: 'grow' }, el('span', { class: 'title', text: u.display_name }),
        el('span', { class: 'sub', text: `@${u.username}${u.is_admin ? ' · administrador' : ''}${u.active ? '' : ' · desactivado'}` })),
      el('span', { class: 'chev', text: '›' }))))),
    el('div', { class: 'btn-row' }, el('button', { class: 'btn btn-primary', type: 'button', text: '＋ Nuevo usuario', onclick: () => editarUsuario(null) })));
}

function editarUsuario(u) {
  const nuevo = !u;
  const username = el('input', { maxlength: 40, autocapitalize: 'none', spellcheck: 'false', value: u?.username || '', disabled: !nuevo });
  const nombre = el('input', { maxlength: 60, value: u?.display_name || '' });
  const pass = el('input', { type: 'password', autocomplete: 'new-password' });
  const admin = el('input', { type: 'checkbox', checked: !!u?.is_admin });
  const activo = el('input', { type: 'checkbox', checked: nuevo || !!u?.active });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const form = el('form', {},
    campo('Usuario (para entrar)', username, nuevo ? 'Minúsculas, sin espacios. Ej.: padre' : null),
    campo('Nombre que se ve', nombre),
    campo(nuevo ? 'Contraseña' : 'Contraseña nueva (dejar vacío para no cambiarla)', pass, 'Mínimo 8 caracteres.'),
    el('label', { class: 'check' }, admin, el('span', { text: 'Administrador (puede gestionar usuarios y pueblos)' })),
    nuevo ? null : el('label', { class: 'check' }, activo, el('span', { text: 'Puede entrar' })),
    error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Volver', onclick: dialogoUsuarios }),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar' })),
    nuevo || u.id === store.currentUser()?.id ? null : el('div', { class: 'btn-row' }, el('button', { class: 'btn', type: 'button', text: 'Cerrar todas sus sesiones', onclick: async () => {
      if (!(await confirmar(`${u.display_name} tendrá que volver a entrar con su contraseña en todos sus dispositivos.`, { ok: 'Cerrar sesiones', peligro: true }))) return editarUsuario(u);
      try { const r = await api(`/api/usuarios/${u.id}/cerrar-sesiones`, { method: 'POST' }); toast(`Sesiones cerradas: ${r.cerradas}.`); } catch (err) { toast(err.message, { error: true }); }
      editarUsuario(u);
    } })),
    nuevo ? null : el('div', { class: 'btn-row' }, el('button', { class: 'btn btn-danger', type: 'button', text: 'Borrar usuario', onclick: async () => {
      if (!(await confirmar(`Se borrará el usuario ${u.display_name}. Sus notas se conservan.`, { ok: 'Borrar', peligro: true }))) return editarUsuario(u);
      try { await api(`/api/usuarios/${u.id}`, { method: 'DELETE' }); toast('Usuario borrado.'); } catch (err) { toast(err.message, { error: true }); }
      dialogoUsuarios();
    } })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { display_name: nombre.value.trim(), is_admin: admin.checked };
    if (pass.value) body.password = pass.value;
    try {
      if (nuevo) await api('/api/usuarios', { method: 'POST', body: { ...body, username: username.value.trim().toLowerCase() } });
      else await api(`/api/usuarios/${u.id}`, { method: 'PUT', body: { ...body, active: activo.checked } });
      toast('Usuario guardado.');
      dialogoUsuarios();
    } catch (err) { error.textContent = err.message; }
  });
  abrirDialogo(nuevo ? 'Nuevo usuario' : u.display_name, form);
}

// ---- Pueblos (admin) ----
function dialogoPueblos(nueva = null) {
  const filas = pueblosOrdenados().map((p) => ({ ...p }));
  if (nueva && nueva.municipio !== undefined) filas.push(nueva);
  const cont = el('div');
  const error = el('p', { class: 'form-error', role: 'alert' });

  const pintar = () => {
    rellenar(cont, ...filas.map((p, i) => {
      const inp = (k, label, tipo = 'number') => {
        const input = el('input', { type: tipo, inputmode: tipo === 'number' ? 'numeric' : null, value: p[k] ?? '' });
        input.addEventListener('input', () => { p[k] = input.value; });
        return campo(label, input);
      };
      return el('div', { class: 'card' },
        inp('nombre', 'Nombre', 'text'),
        el('div', { class: 'row-2' }, inp('provincia', 'Provincia'), inp('municipio', 'Municipio')),
        el('div', { class: 'row-2' }, inp('agregado', 'Agregado (vacío = todos)'), inp('zona', 'Zona (vacío = todas)')),
        el('button', { class: 'link-btn', type: 'button', text: 'Quitar este pueblo', onclick: () => { filas.splice(i, 1); pintar(); } }));
    }));
  };
  pintar();
  const form = el('form', {},
    el('p', { class: 'muted', text: 'Códigos SIGPAC del buscador. Al tocar un recinto en el mapa verás su municipio, agregado y zona: así puedes añadir pueblos agregados (como Quintanarraya o Peñalba de Castro dentro de Huerta de Rey).' }),
    cont,
    el('button', { class: 'btn btn-block', type: 'button', text: '＋ Añadir pueblo', onclick: () => { filas.push({ nombre: '', provincia: 9, municipio: '', agregado: '', zona: '' }); pintar(); } }),
    error,
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', text: 'Cancelar', onclick: cerrarDialogo }),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Guardar' })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      config = await api('/api/config', { method: 'PUT', body: { pueblos: filas } });
      localStorage.setItem(`tierras.config.${accounts.active()?.id}`, JSON.stringify(config));
      toast('Guardado.');
      cerrarDialogo();
      renderTodo();
    } catch (err) { error.textContent = err instanceof OfflineError ? 'Necesitas conexión para esto.' : err.message; }
  });
  abrirDialogo('Pueblos', form);
}

// ---- Acerca de ----
function dialogoAcercaDe() {
  const s = store.getState();
  abrirDialogo('Acerca de',
    el('p', {}, el('strong', { text: 'Mis Tierras' }), ` ${version ? `v${version}` : ''}`),
    el('p', { text: 'Tus tierras en el mapa y las notas del campo, en tu propio servidor.' }),
    el('p', { class: 'muted', text: 'Recintos: SIGPAC · Fondo Español de Garantía Agraria (FEGA), licencia CC BY 4.0. Foto aérea y mapa: PNOA y mapa base © Instituto Geográfico Nacional, CC BY 4.0.' }),
    el('p', { class: 'muted', text: 'Estas notas son para uso propio. El cuaderno oficial (fitosanitarios desde 2027) es el CUECyL de la Junta.' }),
    el('p', { class: 'muted', text: s.ultimaSync ? `Última sincronización: ${new Date(s.ultimaSync).toLocaleString('es-ES')}` : 'Aún no se ha sincronizado.' }));
}

// Avisar si se intenta cerrar con cambios sin enviar y sin conexión
window.addEventListener('beforeunload', (e) => {
  const s = store.getState();
  if (s.pendientes && !s.online && !window.isSecureContext) { e.preventDefault(); }
});

boot();

// Exportado solo para pruebas
export { grupos, ApiError };
