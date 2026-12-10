// Service worker de Mis Tierras: la app funciona sin conexión y guarda los mapas.
const VERSION = 'tierras-v1.0.11';
const SHELL_CACHE = `${VERSION}-app`;
const TILE_CACHE = 'tierras-teselas';   // compartido con offline.js; no se borra al actualizar

const SHELL = [
  '/',
  '/manifest.webmanifest',
  '/static/css/app.css',
  '/static/js/app.js',
  '/static/js/accounts.js',
  '/static/js/a11y.js',
  '/static/js/api.js',
  '/static/js/idb.js',
  '/static/js/map.js',
  '/static/js/offline.js',
  '/static/js/geo.js',
  '/static/js/print.js',
  '/static/js/store.js',
  '/static/js/util.js',
  '/static/vendor/leaflet/leaflet.js',
  '/static/vendor/leaflet/leaflet.css',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' = descargar de la red sin pasar por la caché HTTP del navegador.
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== SHELL_CACHE && key !== TILE_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;          // la API siempre va a la red

  if (url.pathname.startsWith('/tiles/')) {
    event.respondWith(tesela(req));
    return;
  }
  // Código de la app: primero la red (así siempre llega la última versión) y,
  // si no hay conexión o tarda demasiado, la copia guardada.
  event.respondWith(redPrimero(req, req.mode === 'navigate' ? '/' : null));
});

async function tesela(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  try {
    const resp = await fetch(req);
    // Se guardan también las teselas vistas al navegar (zoom alto), para tenerlas sin cobertura.
    if (resp.ok) cache.put(req, resp.clone()).catch(() => {});
    return resp;
  } catch {
    return new Response('', { status: 504, statusText: 'Sin conexión' });
  }
}

async function redPrimero(req, fallbackUrl) {
  const cache = await caches.open(SHELL_CACHE);
  const guardada = () => cache.match(fallbackUrl || req, { ignoreSearch: true });
  // Una navegación no admite opciones en fetch(); el resto se revalida siempre.
  const red = (req.mode === 'navigate' ? fetch(req) : fetch(req, { cache: 'no-cache' })).then((resp) => {
    if (resp.ok) cache.put(fallbackUrl || req, resp.clone()).catch(() => {});
    return resp;
  });
  red.catch(() => {});
  // Con poca cobertura no se espera más de 4 s si hay copia guardada.
  const tiempo = new Promise((resolve) => setTimeout(resolve, 4000, 'tiempo'));
  try {
    const r = await Promise.race([red, tiempo]);
    if (r !== 'tiempo') return r;
    return (await guardada()) || (await red);
  } catch {
    return (await guardada()) || Response.error();
  }
}
