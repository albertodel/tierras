// Descarga de zonas para usar sin cobertura: foto aérea + recintos SIGPAC.
import { api } from './api.js';
import * as store from './store.js';
import { uuid } from './util.js';

export const TILE_CACHE = 'tierras-teselas';
const KB_POR_TESELA = 30; // foto (jpg) + mapa (png) por posición
const MAX_TESELAS = 8000;
const CHUNK = 0.05;

export function disponible() {
  return window.isSecureContext && 'caches' in window && 'serviceWorker' in navigator;
}

const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

export function teselas(bboxes, zmin, zmax) {
  const set = new Set();
  for (const [w, s, e, n] of bboxes) {
    for (let z = zmin; z <= zmax; z++) {
      const x1 = lon2x(w, z); const x2 = lon2x(e, z);
      const y1 = lat2y(n, z); const y2 = lat2y(s, z);
      for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) set.add(`${z}/${x}/${y}`);
    }
  }
  return [...set];
}

export function estimar(lista) {
  return { n: lista.length, mb: Math.max(1, Math.round((lista.length * KB_POR_TESELA) / 1024)), demasiadas: lista.length > MAX_TESELAS };
}

// Planes de descarga
export function planZona(bbox, detalle) {
  return { bboxes: [bbox], tiles: teselas([bbox], 11, detalle ? 18 : 17), recintos: [bbox] };
}

export function planMisTierras(parcelas, detalle) {
  const cajas = parcelas.map((p) => {
    const [w, s, e, n] = store.bboxOf(p.geom);
    const m = 0.003; // margen de unos 300 m alrededor
    return [w - m, s - m, e + m, n + m];
  });
  if (!cajas.length) return null;
  const total = [Math.min(...cajas.map((c) => c[0])), Math.min(...cajas.map((c) => c[1])),
    Math.max(...cajas.map((c) => c[2])), Math.max(...cajas.map((c) => c[3]))];
  const tiles = new Set([...teselas([total], 10, 13), ...teselas(cajas, 14, detalle ? 18 : 17)]);
  return { bboxes: [total], tiles: [...tiles], recintos: cajas };
}

function trocear([w, s, e, n]) {
  const out = [];
  for (let x = w; x < e; x += CHUNK) for (let y = s; y < n; y += CHUNK) {
    out.push([x, y, Math.min(x + CHUNK, e), Math.min(y + CHUNK, n)]);
  }
  return out;
}

export async function descargar(plan, nombre, { onProgress, signal, catastro = false }) {
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  const cache = await caches.open(TILE_CACHE);
  const tareas = [
    ...plan.recintos.flatMap(trocear).map((b) => ({ tipo: 'r', b })),
    ...plan.tiles.map((t) => ({ tipo: 't', t })),
  ];
  let hechas = 0; let fallos = 0;
  const total = tareas.length;
  let i = 0;
  const worker = async () => {
    while (i < tareas.length) {
      if (signal?.aborted) return;
      const tarea = tareas[i++];
      try {
        if (tarea.tipo === 'r') {
          const fc = await api(`/api/sigpac/recintos?bbox=${tarea.b.map((v) => v.toFixed(5)).join(',')}`, { timeout: 120000 });
          await store.guardarRecintos(fc.features);
        } else {
          // Las dos capas: foto aérea y mapa
          const z = Number(tarea.t.split('/')[0]);
          const capasT = ['foto', 'mapa', ...(catastro && z >= 15 ? ['catastro'] : [])];
          for (const capa of capasT) {
            const url = `/tiles/${capa}/${tarea.t}`;
            if (await cache.match(url)) continue;
            const r = await fetch(url, { signal });
            if (r.ok) await cache.put(url, r); else if (r.status !== 404) fallos++;
          }
        }
      } catch (e) {
        if (signal?.aborted) return;
        fallos++;
      }
      hechas++;
      onProgress?.(hechas, total);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (signal?.aborted) return { cancelado: true };
  const db = await store.comun();
  await db.put('zonas', { id: uuid(), nombre, bbox: plan.bboxes[0], fecha: Date.now(), teselas: plan.tiles.length });
  return { fallos };
}

export async function zonas() {
  const db = await store.comun();
  return (await db.all('zonas')).sort((a, b) => b.fecha - a.fecha);
}

export async function borrarTodo() {
  await caches.delete(TILE_CACHE);
  const db = await store.comun();
  await db.clear('zonas');
  await db.clear('recintos');
}

export async function espacio() {
  if (!navigator.storage?.estimate) return null;
  const { usage, quota } = await navigator.storage.estimate();
  return { usadoMB: Math.round(usage / 1048576), libreMB: Math.round((quota - usage) / 1048576) };
}
