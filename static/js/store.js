// Datos locales de cada cuenta (IndexedDB) y sincronización con la Pi.
// Todo se guarda primero en el móvil; luego se envía cuando hay conexión.
import { openDB } from './idb.js';
import { api, OfflineError } from './api.js';
import { uuid, today } from './util.js';

export const events = new EventTarget();
const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

// ---- Datos compartidos (recintos SIGPAC descargados, zonas sin conexión) ----
let comunPromise = null;
export function comun() {
  comunPromise ||= openDB('tierras-comun', 1, (db) => {
    db.createObjectStore('recintos', { keyPath: 'key' });
    db.createObjectStore('zonas', { keyPath: 'id' });
  });
  return comunPromise;
}

export async function guardarRecintos(features) {
  const db = await comun();
  await db.putMany('recintos', features.map((f) => {
    const bb = bboxOf(f.geometry);
    return { key: f.id, props: f.properties, geom: f.geometry, minx: bb[0], miny: bb[1], maxx: bb[2], maxy: bb[3] };
  }));
}

export async function recintosLocales([minx, miny, maxx, maxy]) {
  const db = await comun();
  const rows = await db.filter('recintos', (r) => r.maxx >= minx && r.minx <= maxx && r.maxy >= miny && r.miny <= maxy);
  return rows.map((r) => ({ type: 'Feature', id: r.key, properties: r.props, geometry: r.geom }));
}

export function bboxOf(geom) {
  let minx = Infinity; let miny = Infinity; let maxx = -Infinity; let maxy = -Infinity;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  for (const poly of polys) for (const ring of poly) for (const [x, y] of ring) {
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  return [minx, miny, maxx, maxy];
}

// ---- Datos de la cuenta activa ----
let db = null;
let uid = null;
let user = null;
const state = { parcelas: new Map(), notas: new Map(), pendientes: 0, sincronizando: false, online: navigator.onLine, ultimaSync: 0 };

export const getState = () => state;
export const currentUser = () => user;

export async function abrirCuenta(account) {
  if (db) db.close();
  uid = account.id;
  user = account;
  db = await openDB(`tierras-u${uid}`, 1, (d) => {
    d.createObjectStore('parcelas', { keyPath: 'key' });
    d.createObjectStore('notas', { keyPath: 'id' });
    d.createObjectStore('outbox', { keyPath: 'oid' });
    d.createObjectStore('meta', { keyPath: 'k' });
  });
  state.parcelas = new Map((await db.all('parcelas')).map((p) => [p.key, p]));
  state.notas = new Map((await db.all('notas')).map((n) => [n.id, n]));
  state.pendientes = await db.count('outbox');
  state.ultimaSync = (await db.get('meta', 'ultimaSync'))?.v || 0;
  emit('change', { all: true });
  emit('status');
}

export function cerrarCuenta() {
  if (db) db.close();
  db = null; uid = null; user = null;
  state.parcelas = new Map(); state.notas = new Map(); state.pendientes = 0;
}

export async function borrarDatosCuenta(id) {
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(`tierras-u${id}`);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

async function encolar(kind, item) {
  const store = kind === 'parcela' ? 'parcelas' : 'notas';
  const id = kind === 'parcela' ? item.key : item.id;
  const local = { ...item, _pend: true };
  await db.put(store, local);
  await db.put('outbox', { oid: `${kind}:${id}`, kind, id, data: item });
  (kind === 'parcela' ? state.parcelas : state.notas).set(id, local);
  state.pendientes = await db.count('outbox');
  emit('change', { kind, id });
  emit('status');
  programarSync(800);
}

// ---- Parcelas ----
export function parcelasActivas() {
  return [...state.parcelas.values()].filter((p) => !p.deleted);
}

// `dueno` ({id, display_name, username}) solo lo usa el administrador; el servidor
// lo ignora para el resto (lo que marca cada uno es suyo).
export async function marcarParcela(feature, { nombre = '', pueblo = '', dueno = null, cultivo = null, campana = null, sup_cultivable }) {
  const prev = state.parcelas.get(feature.id);
  const vivo = prev && !prev.deleted;
  // Se conservan el color, el cultivo y la superficie cultivable si ya estaba marcada.
  const cultivos = { ...(vivo ? prev.cultivos || {} : {}) };
  if (cultivo && campana) cultivos[campana] = cultivo;
  const d = dueno && user.is_admin ? dueno
    : vivo ? { id: prev.owner_id, display_name: prev.owner_name, username: prev.owner_username }
      : { id: user.id, display_name: user.display_name, username: user.username };
  const item = {
    key: feature.id, nombre, titular: '', pueblo, props: feature.properties, geom: feature.geometry,
    ha: feature.properties.ha || 0, deleted: false, updated_at: Date.now(),
    rev: prev?.rev || 0,
    owner_id: d.id, owner_name: d.display_name, owner_username: d.username,
    color: vivo ? prev.color || '' : '', cultivos,
    sup_cultivable: sup_cultivable !== undefined ? sup_cultivable : (vivo ? prev.sup_cultivable ?? null : null),
  };
  await encolar('parcela', item);
  return item;
}

export async function editarParcela(key, changes) {
  const p = state.parcelas.get(key);
  if (!p) return;
  const { _pend, ...rest } = p;
  await encolar('parcela', { ...rest, ...changes, updated_at: Date.now() });
}

export async function desmarcarParcela(key) {
  await editarParcela(key, { deleted: true });
}

// ---- Notas ----
export function notasVisibles() {
  return [...state.notas.values()].filter((n) => !n.deleted)
    .sort((a, b) => (b.fecha.localeCompare(a.fecha)) || (b.created_at - a.created_at));
}

export async function guardarNota({ id, parcela_key, fecha, texto }) {
  const now = Date.now();
  const prev = id ? state.notas.get(id) : null;
  const item = {
    id: id || uuid(), parcela_key: parcela_key || null, fecha: fecha || today(), texto,
    author_id: prev?.author_id ?? user.id, author_name: prev?.author_name ?? user.display_name,
    created_at: prev?.created_at ?? now, updated_at: now, deleted: false, rev: prev?.rev || 0,
  };
  await encolar('nota', item);
  return item;
}

export async function borrarNota(id) {
  const prev = state.notas.get(id);
  if (!prev) return;
  const { _pend, ...rest } = prev;
  await encolar('nota', { ...rest, deleted: true, updated_at: Date.now() });
}

export function puedeEditar(nota) {
  return nota.author_id === user?.id || user?.is_admin;
}

// Una tierra la cambia (nombre, quitar) su dueño o el administrador.
export function puedeEditarParcela(p) {
  return !p.owner_id || p.owner_id === user?.id || !!user?.is_admin;
}

export function esMia(p) {
  return !p.owner_id || p.owner_id === user?.id;
}

// ---- Sincronización ----
let syncTimer = null;
let syncPromise = null;

export function programarSync(ms = 0) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { sincronizar().catch(() => {}); }, ms);
}

export function sincronizar() {
  if (!db) return Promise.resolve();
  syncPromise ||= doSync().finally(() => { syncPromise = null; });
  return syncPromise;
}

async function doSync() {
  const myDb = db;
  const myUid = uid;
  state.sincronizando = true;
  emit('status');
  try {
    const outbox = await myDb.all('outbox');
    const since = (await myDb.get('meta', 'since'))?.v || 0;
    const vis = (await myDb.get('meta', 'vis'))?.v ?? null;
    const body = {
      since,
      vis,
      parcelas: outbox.filter((o) => o.kind === 'parcela').map((o) => o.data),
      notas: outbox.filter((o) => o.kind === 'nota').map((o) => o.data),
    };
    const res = await api('/api/sync', { method: 'POST', body });
    if (myUid !== uid) return;   // se cambió de cuenta mientras tanto

    // Quitar de la cola lo enviado (si no se ha vuelto a editar entretanto).
    const after = new Map((await myDb.all('outbox')).map((o) => [o.oid, o]));
    for (const o of outbox) {
      const cur = after.get(o.oid);
      if (cur && cur.data.updated_at === o.data.updated_at) {
        await myDb.del('outbox', o.oid);
        after.delete(o.oid);
      }
    }
    const pendientes = new Set(after.keys());

    // Copia completa (primera vez, o han cambiado lo que puedo ver): se quita lo que
    // ya no llega, salvo lo que aún está pendiente de enviar.
    if (res.completa) {
      const llegan = new Set(res.parcelas.map((p) => p.key));
      for (const key of [...state.parcelas.keys()]) {
        if (!llegan.has(key) && !pendientes.has(`parcela:${key}`)) { await myDb.del('parcelas', key); state.parcelas.delete(key); }
      }
      const llegaN = new Set(res.notas.map((n) => n.id));
      for (const id of [...state.notas.keys()]) {
        if (!llegaN.has(id) && !pendientes.has(`nota:${id}`)) { await myDb.del('notas', id); state.notas.delete(id); }
      }
    }

    for (const p of res.parcelas) {
      if (pendientes.has(`parcela:${p.key}`)) continue;
      if (p.deleted) { await myDb.del('parcelas', p.key); state.parcelas.delete(p.key); } else {
        await myDb.put('parcelas', p); state.parcelas.set(p.key, p);
      }
    }
    for (const n of res.notas) {
      if (pendientes.has(`nota:${n.id}`)) continue;
      if (n.deleted) { await myDb.del('notas', n.id); state.notas.delete(n.id); } else {
        await myDb.put('notas', n); state.notas.set(n.id, n);
      }
    }
    // Rechazados: se recarga todo la próxima vez para volver al estado del servidor.
    const rejected = (res.rejected?.parcelas?.length || 0) + (res.rejected?.notas?.length || 0);
    await myDb.put('meta', { k: 'since', v: rejected ? 0 : res.rev });
    await myDb.put('meta', { k: 'vis', v: res.vis });
    state.ultimaSync = Date.now();
    await myDb.put('meta', { k: 'ultimaSync', v: state.ultimaSync });
    state.pendientes = await myDb.count('outbox');
    state.online = true;
    emit('change', { all: true });
    if (rejected) {
      // Lo rechazado se quita de la cola; la siguiente sincronización completa
      // devuelve el estado real del servidor.
      for (const k of res.rejected.parcelas) await myDb.del('outbox', `parcela:${k}`);
      for (const k of res.rejected.notas) await myDb.del('outbox', `nota:${k}`);
      state.pendientes = await myDb.count('outbox');
      emit('rechazados', res.motivos || []);
      programarSync(500);
    }
  } catch (e) {
    if (e instanceof OfflineError) state.online = false;
    throw e;
  } finally {
    state.sincronizando = false;
    emit('status');
  }
}

// Sincronizar de vez en cuando y al recuperar la conexión.
window.addEventListener('online', () => { state.online = true; emit('status'); programarSync(500); });
window.addEventListener('offline', () => { state.online = false; emit('status'); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) programarSync(300); });
setInterval(() => { if (!document.hidden) programarSync(0); }, 60000);
