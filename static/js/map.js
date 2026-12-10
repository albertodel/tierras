// Mapa: foto aérea / mapa del IGN, recintos SIGPAC y tierras marcadas.
/* global L */
import { api, OfflineError } from './api.js';
import * as store from './store.js';
import { colorDueno, debounce, el, parcelaRef, refLabel } from './util.js';
import { conjuntos, medidasTierra } from './geo.js';

const MIN_ZOOM_RECINTOS = 15;
const ATTR = 'Recintos: <a href="https://www.fega.gob.es" target="_blank" rel="noopener">SIGPAC · FEGA</a> (CC BY 4.0) · '
  + 'Imagen: <a href="https://www.ign.es" target="_blank" rel="noopener">PNOA · © IGN</a>';
const VIEW_KEY = 'tierras.vista';

let map;
let baseFoto;
let baseMapa;
let catastroLayer;
const CAPAS_KEY = 'tierras.capas';
let capas = { base: 'foto', catastro: false, recintos: true };
let recintosLayer;
let misLayer;
let resaltadoLayer;
let gpsLayer = null;
let gpsWatch = null;
let ultimaPos = null;
const cargados = new Map();          // key -> layer de recinto
let onSelect = () => {};
let onPunto = () => {};
let onClicMapa = () => {};
let hint = () => {};

export function getMap() { return map; }

export function init({ onSelectFeature, onLongPress, onMapClick, setHint }) {
  onSelect = onSelectFeature;
  onPunto = onLongPress || onPunto;
  onClicMapa = onMapClick || onClicMapa;
  hint = setHint;
  let vista = null;
  try { vista = JSON.parse(localStorage.getItem(VIEW_KEY)); } catch { /* nada */ }
  map = L.map('map', {
    center: vista?.c || [41.79, -3.45], zoom: vista?.z || 12, zoomControl: false,
    tap: true, maxZoom: 19, minZoom: 6, preferCanvas: false,
  });
  L.control.zoom({ position: 'bottomleft', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(map);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
  map.attributionControl.setPrefix(false);

  baseFoto = L.tileLayer('/tiles/foto/{z}/{x}/{y}', { maxZoom: 19, maxNativeZoom: 19, attribution: ATTR });
  baseMapa = L.tileLayer('/tiles/mapa/{z}/{x}/{y}', { maxZoom: 19, maxNativeZoom: 18, attribution: ATTR });
  catastroLayer = L.tileLayer('/tiles/catastro/{z}/{x}/{y}', {
    minZoom: 15, maxZoom: 19, maxNativeZoom: 19, opacity: 0.9, zIndex: 5,
    attribution: 'Parcelas: <a href="https://www.sedecatastro.gob.es" target="_blank" rel="noopener">© D. G. del Catastro</a>',
  });

  recintosLayer = L.layerGroup().addTo(map);
  misLayer = L.layerGroup().addTo(map);
  resaltadoLayer = L.layerGroup().addTo(map);
  try { capas = { ...capas, ...JSON.parse(localStorage.getItem(CAPAS_KEY)) }; } catch { /* nada */ }
  aplicarCapas();
  // Mantener pulsado (o clic derecho) en cualquier punto: coordenadas y cómo llegar.
  map.on('contextmenu', (ev) => { if (!medicion) onPunto(ev.latlng); });

  map.on('moveend', debounce(() => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ c: [map.getCenter().lat, map.getCenter().lng], z: map.getZoom() }));
    cargarRecintos();
  }, 350));
  map.on('zoomend', actualizarEtiquetas);
  // Clic en una zona sin recinto: medir, o lo que decida la app (catastro / deseleccionar).
  map.on('click', (ev) => {
    if (!medicion) { onClicMapa(ev.latlng); return; }
    if (medicion.modo !== 'tierras') { añadirPunto(ev.latlng); return; }
    // Medir tierras tocando una zona sin recinto: la app decide (p. ej. parcela del Catastro).
    medicion.onVacio?.(ev.latlng, esMultiple(ev));
  });
  store.events.addEventListener('change', () => pintarMias());
  pintarMias();
  cargarRecintos();
}

export function invalidate() { map?.invalidateSize(); }

export const getCapas = () => ({ ...capas });

export function setCapas(cambios) {
  capas = { ...capas, ...cambios };
  localStorage.setItem(CAPAS_KEY, JSON.stringify(capas));
  aplicarCapas();
}

function aplicarCapas() {
  const [poner, quitar] = capas.base === 'mapa' ? [baseMapa, baseFoto] : [baseFoto, baseMapa];
  if (map.hasLayer(quitar)) map.removeLayer(quitar);
  if (!map.hasLayer(poner)) poner.addTo(map);
  if (capas.catastro && !map.hasLayer(catastroLayer)) catastroLayer.addTo(map);
  if (!capas.catastro && map.hasLayer(catastroLayer)) map.removeLayer(catastroLayer);
  if (capas.recintos && !map.hasLayer(recintosLayer)) recintosLayer.addTo(map);
  if (!capas.recintos && map.hasLayer(recintosLayer)) map.removeLayer(recintosLayer);
}

function bboxActual() {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

// Los recintos se piden por celdas de 0,01° (~1 km), las mismas que guarda la Pi en
// caché. Solo se piden las celdas que faltan, así mover el mapa no vuelve a
// descargar lo que ya está dibujado y da igual lo ancha que sea la pantalla.
const CELDA = 0.01;
const MAX_CELDAS = 80;
const celdasPedidas = new Set();
let cargaId = 0;

function celdasDe([w, s, e, n]) {
  const out = [];
  for (let ix = Math.floor(w / CELDA); ix <= Math.floor(e / CELDA); ix++) {
    for (let iy = Math.floor(s / CELDA); iy <= Math.floor(n / CELDA); iy++) out.push([ix, iy]);
  }
  return out;
}

async function cargarRecintos() {
  if (map.getZoom() < MIN_ZOOM_RECINTOS) {
    recintosLayer.clearLayers();
    cargados.clear();
    hint(store.parcelasActivas().length ? '' : 'Acerca el mapa para ver los recintos y tocar tus tierras');
    return;
  }
  const id = ++cargaId;
  const bbox = bboxActual();
  const celdas = celdasDe(bbox);
  if (celdas.length > MAX_CELDAS) { hint('Acerca un poco más el mapa para ver los recintos'); return; }
  // Primero lo que ya hay en el móvil (funciona sin conexión).
  const locales = await store.recintosLocales(bbox);
  if (id !== cargaId) return;
  añadirRecintos(locales);
  // Primero las celdas del centro de la pantalla.
  const c = map.getCenter();
  const faltan = celdas.filter(([ix, iy]) => !celdasPedidas.has(`${ix}:${iy}`))
    .sort((a, b) => Math.hypot((a[0] + 0.5) * CELDA - c.lng, (a[1] + 0.5) * CELDA - c.lat)
      - Math.hypot((b[0] + 0.5) * CELDA - c.lng, (b[1] + 0.5) * CELDA - c.lat));
  if (!faltan.length) { hint(''); podar(); return; }
  hint(locales.length ? '' : 'Cargando recintos…');
  let errores = 0; let sinConexion = false; let ultimoError = '';
  let i = 0;
  const worker = async () => {
    while (i < faltan.length && id === cargaId) {
      const [ix, iy] = faltan[i++];
      const k = `${ix}:${iy}`;
      // Un pelín hacia dentro, para que la Pi no cuente también las celdas vecinas.
      const caja = [ix * CELDA + 1e-5, iy * CELDA + 1e-5, (ix + 1) * CELDA - 1e-5, (iy + 1) * CELDA - 1e-5];
      try {
        const fc = await api(`/api/sigpac/recintos?bbox=${caja.map((v) => v.toFixed(5)).join(',')}`, { timeout: 60000 });
        if (!fc.incompleto) celdasPedidas.add(k);
        await store.guardarRecintos(fc.features);
        if (id === cargaId) añadirRecintos(fc.features);
      } catch (e) {
        errores++;
        if (e instanceof OfflineError) sinConexion = true; else ultimoError = e.message;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (id !== cargaId) return;
  if (!errores) hint('');
  else if (sinConexion) hint(locales.length ? '' : 'Sin conexión: esta zona no está descargada');
  else hint(`Algunos recintos no se han podido cargar (${ultimoError})`);
  podar();
}

function estiloRecinto() {
  return { color: '#ffe100', weight: 1.5, opacity: 0.95, fill: true, fillOpacity: 0.02, fillColor: '#ffe100' };
}

function añadirRecintos(features) {
  for (const f of features) {
    if (cargados.has(f.id)) continue;
    const layer = L.geoJSON(f, { style: estiloRecinto, interactive: true, bubblingMouseEvents: false });
    layer.on('click', (ev) => { L.DomEvent.stopPropagation(ev); if (medicion) clicMedicion(f, ev); else onSelect(f, false, ev.latlng); });
    layer.addTo(recintosLayer);
    cargados.set(f.id, { layer, f });
  }
}

// Evita acumular miles de polígonos en memoria al moverse mucho por el mapa.
function podar() {
  if (cargados.size < 4000) return;
  const vis = map.getBounds().pad(0.5);
  for (const [key, { layer }] of cargados) {
    if (!vis.intersects(layer.getBounds())) { recintosLayer.removeLayer(layer); cargados.delete(key); }
  }
}

// Recintos de la misma parcela SIGPAC que estén cargados en el mapa.
export function recintosDeParcela(ref, parcelaRef) {
  return [...cargados.values()].map((c) => c.f).filter((f) => parcelaRef(f.properties) === ref);
}

// ---- Tierras marcadas ----
// Color de cada tierra: lo decide la app (por dueño, por cultivo o el elegido).
let colorDe = (p) => colorDueno(p.owner_id);
export function setColores(fn) { colorDe = fn; pintarMias(); }

// Una etiqueta por tierra (en su recinto más grande), no una por recinto.
const etiquetas = [];   // [{layer, texto, ha}]
function pintarMias() {
  if (!map) return;
  misLayer.clearLayers();
  etiquetas.length = 0;
  const porTierra = new Map();
  for (const p of store.parcelasActivas()) {
    const color = colorDe(p);
    const feature = { type: 'Feature', id: p.key, properties: p.props, geometry: p.geom };
    const layer = L.geoJSON(feature, {
      style: { color, weight: 4, opacity: 1, fillColor: color, fillOpacity: 0.28 },
      bubblingMouseEvents: false,
    });
    layer.on('click', (ev) => { L.DomEvent.stopPropagation(ev); if (medicion) clicMedicion(feature, ev); else onSelect(feature, true, ev.latlng); });
    layer.addTo(misLayer);
    const ref = `${parcelaRef(p.props)}|${p.owner_id || 0}`;
    const t = porTierra.get(ref) || { nombre: '', mayor: null, ha: 0, props: p.props };
    if (!t.nombre && p.nombre) t.nombre = p.nombre;
    if (!t.mayor || (p.ha || 0) > t.mayorHa) { t.mayor = layer; t.mayorHa = p.ha || 0; }
    t.ha += p.ha || 0;
    porTierra.set(ref, t);
  }
  for (const t of porTierra.values()) {
    const texto = t.nombre || `${t.props.poligono}/${t.props.parcela}`;
    t.mayor.bindTooltip(el('span', { text: texto }), { permanent: true, direction: 'center', className: 'parcela-label', interactive: false });
    etiquetas.push({ layer: t.mayor, texto, clave: texto.trim().toLowerCase(), ha: t.ha });
  }
  actualizarEtiquetas();
}

// Al alejarse, si dos etiquetas con el mismo nombre quedan cerca en la pantalla,
// solo se ve la de la tierra más grande (así se pueden leer).
const SEPARACION_PX = 140;
function actualizarEtiquetas() {
  if (!map) return;
  const show = map.getZoom() >= 14;
  const vistas = [];
  for (const e of [...etiquetas].sort((a, b) => b.ha - a.ha)) {
    let punto = null;
    try { punto = map.latLngToContainerPoint(e.layer.getBounds().getCenter()); } catch { /* sin geometría */ }
    const tapada = show && punto && Number.isFinite(punto.x) && vistas.some((v) => v.clave === e.clave
      && Math.hypot(v.punto.x - punto.x, v.punto.y - punto.y) < SEPARACION_PX);
    e.visible = show && !tapada;
    if (e.visible) {
      e.layer.openTooltip();
      if (punto && Number.isFinite(punto.x)) vistas.push({ clave: e.clave, punto });
    } else e.layer.closeTooltip();
  }
}
export function etiquetasVisibles() { return etiquetas.filter((e) => e.visible).map((e) => e.texto); }

// ---- Resaltar y centrar ----
export function resaltar(features, { zoom = true, color = '#ffffff' } = {}) {
  resaltadoLayer.clearLayers();
  if (!features.length) return;
  const layer = L.geoJSON({ type: 'FeatureCollection', features }, {
    style: { color, weight: 5, dashArray: '8 6', fill: color !== '#ffffff', fillColor: color, fillOpacity: 0.12, opacity: 1 }, interactive: false,
  }).addTo(resaltadoLayer);
  if (zoom) map.fitBounds(layer.getBounds(), { padding: [40, 40], maxZoom: 18 });
}

export function limpiarResaltado() { resaltadoLayer.clearLayers(); }

export function irA(lat, lon, zoom = 15) { map.setView([lat, lon], zoom); }

export function verParcelas(parcelas) {
  const features = parcelas.map((p) => ({ type: 'Feature', id: p.key, properties: p.props, geometry: p.geom }));
  resaltar(features);
}

// ---- GPS ----
export function toggleGPS(onError) {
  if (gpsWatch !== null) {
    navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = null;
    ultimaPos = null;
    if (gpsLayer) { map.removeLayer(gpsLayer); gpsLayer = null; }
    return false;
  }
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    onError('El GPS solo funciona entrando por la dirección segura (https).');
    return false;
  }
  let primera = true;
  gpsWatch = navigator.geolocation.watchPosition((pos) => {
    const ll = [pos.coords.latitude, pos.coords.longitude];
    ultimaPos = { lat: ll[0], lng: ll[1], acc: pos.coords.accuracy };
    if (!gpsLayer) {
      gpsLayer = L.layerGroup([
        L.circle(ll, { radius: pos.coords.accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }),
        L.marker(ll, { icon: L.divIcon({ className: 'gps-dot', iconSize: [18, 18] }), interactive: false, keyboard: false }),
      ]).addTo(map);
    } else {
      const [circle, marker] = gpsLayer.getLayers();
      circle.setLatLng(ll); circle.setRadius(pos.coords.accuracy); marker.setLatLng(ll);
    }
    if (primera) { map.setView(ll, Math.max(map.getZoom(), 17)); primera = false; }
  }, (err) => {
    onError(err.code === 1 ? 'No hay permiso para usar la ubicación.' : 'No se ha podido obtener la ubicación.');
    toggleGPS(() => {});
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  return true;
}

// ---- Medir distancias y superficies ----
let medicion = null;   // { modo: 'distancia'|'superficie'|'tierras', puntos: [], tierras: [], varias, capa, onCambio }
const COLORES_MEDIR = ['#ff3d00', '#2979ff', '#00c853', '#d500f9', '#ffab00', '#00b8d4', '#c51162', '#64dd17'];

export const midiendo = () => !!medicion;

export function iniciarMedicion(modo, onCambio) {
  if (!medicion) {
    medicion = { modo, puntos: [], tierras: [], varias: false, capa: L.layerGroup().addTo(map), onCambio };
    map.doubleClickZoom.disable();
    map.getContainer().classList.add('midiendo');
  }
  medicion.modo = modo;
  medicion.onCambio = onCambio;
  dibujarMedicion();
}

export function terminarMedicion() {
  if (!medicion) return;
  map.removeLayer(medicion.capa);
  medicion = null;
  map.doubleClickZoom.enable();
  map.getContainer().classList.remove('midiendo');
}

export function deshacerPunto() {
  if (!medicion) return;
  medicion.puntos.pop();
  dibujarMedicion();
}

export function borrarMedicion() {
  if (!medicion) return;
  if (medicion.modo === 'tierras') medicion.tierras = []; else medicion.puntos = [];
  dibujarMedicion();
}

// ---- Medir tierras ----
function esMultiple(ev) {
  const oe = ev?.originalEvent;
  return !!(medicion?.varias || oe?.ctrlKey || oe?.metaKey);
}

function clicMedicion(feature, ev) {
  if (medicion.modo !== 'tierras') { añadirPunto(ev.latlng); return; }
  const p = store.getState().parcelas.get(feature.id);
  const props = feature.properties || {};
  const nombre = (p && !p.deleted && p.nombre) || (props.poligono ? `${refLabel(props)} · Rec. ${props.recinto}` : 'Tierra');
  añadirTierra({ id: feature.id, nombre, geom: feature.geometry }, esMultiple(ev));
}

// Selecciona una tierra. Sin «varias»/Ctrl, sustituye a la anterior; con ellos, se
// añade (o se quita si ya estaba).
export function añadirTierra(tierra, multiple) {
  if (!medicion || medicion.modo !== 'tierras') return;
  const ya = medicion.tierras.findIndex((t) => t.id === tierra.id);
  if (multiple) {
    if (ya >= 0) medicion.tierras.splice(ya, 1);
    else medicion.tierras.push({ ...tierra, ...medidasTierra(tierra.geom) });
  } else {
    medicion.tierras = [{ ...tierra, ...medidasTierra(tierra.geom) }];
  }
  dibujarMedicion();
}

export function quitarTierraMedida(id) {
  if (!medicion) return;
  medicion.tierras = medicion.tierras.filter((t) => t.id !== id);
  dibujarMedicion();
}

export function setVarias(valor, onVacio) {
  if (!medicion) return;
  medicion.varias = !!valor;
  if (onVacio) medicion.onVacio = onVacio;
}

// Añade la posición del GPS como punto (para medir recorriendo la linde).
export function puntoGPS() {
  if (!ultimaPos) return null;
  añadirPunto(L.latLng(ultimaPos.lat, ultimaPos.lng));
  return ultimaPos.acc;
}

function añadirPunto(latlng) {
  medicion.puntos.push(latlng);
  dibujarMedicion();
}

function distanciaTotal(puntos, cerrar) {
  let d = 0;
  for (let i = 1; i < puntos.length; i++) d += map.distance(puntos[i - 1], puntos[i]);
  if (cerrar && puntos.length > 2) d += map.distance(puntos[puntos.length - 1], puntos[0]);
  return d;
}

// Superficie sobre la esfera (exceso esférico); de sobra precisa para tierras.
function superficieM2(puntos) {
  if (puntos.length < 3) return 0;
  const R = 6378137;
  const rad = Math.PI / 180;
  let s = 0;
  for (let i = 0; i < puntos.length; i++) {
    const a = puntos[i];
    const b = puntos[(i + 1) % puntos.length];
    s += (b.lng - a.lng) * rad * (2 + Math.sin(a.lat * rad) + Math.sin(b.lat * rad));
  }
  return Math.abs((s * R * R) / 2);
}

function dibujarMedicion() {
  const { modo, puntos, capa } = medicion;
  capa.clearLayers();
  if (modo === 'tierras') {
    medicion.tierras.forEach((t, i) => {
      const color = COLORES_MEDIR[i % COLORES_MEDIR.length];
      t.color = color;
      L.geoJSON({ type: 'Feature', properties: {}, geometry: t.geom }, {
        style: { color, weight: 4, fillColor: color, fillOpacity: 0.25, opacity: 1 }, interactive: false,
      }).bindTooltip(el('span', { text: String(i + 1) }), { permanent: true, direction: 'center', className: 'parcela-label' })
        .addTo(capa);
    });
    medicion.onCambio?.({
      modo, varias: medicion.varias,
      tierras: medicion.tierras.map((t, i) => ({ n: i + 1, id: t.id, nombre: t.nombre, color: t.color, areaM2: t.areaM2, perimetroM: t.perimetroM })),
      grupos: medicion.tierras.length > 1 ? conjuntos(medicion.tierras) : [],
    });
    return;
  }
  const estilo = { color: '#ff3d00', weight: 4, dashArray: '10 6', interactive: false };
  if (puntos.length > 1) {
    if (modo === 'superficie' && puntos.length > 2) {
      L.polygon(puntos, { ...estilo, fillColor: '#ff3d00', fillOpacity: 0.15 }).addTo(capa);
    } else {
      L.polyline(puntos, estilo).addTo(capa);
    }
  }
  for (const p of puntos) {
    L.circleMarker(p, { radius: 7, color: '#ffffff', weight: 3, fillColor: '#ff3d00', fillOpacity: 1, interactive: false }).addTo(capa);
  }
  const cerrar = modo === 'superficie';
  medicion.onCambio?.({
    modo, puntos: puntos.length,
    distancia: distanciaTotal(puntos, cerrar),
    superficie: cerrar ? superficieM2(puntos) : 0,
    gps: !!ultimaPos,
  });
}
