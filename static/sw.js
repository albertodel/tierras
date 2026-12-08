// Service worker de Mis Tierras: la app funciona sin conexión y guarda los mapas.
const VERSION = 'tierras-v1.0.2';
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
  '/static/js/store.js',
  '/static/js/util.js',
  '/static/vendor/leaflet/leaflet.js',
  '/static/vendor/leaflet/leaflet.css',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)));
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
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(async () => (await caches.match('/', { cacheName: SHELL_CACHE })) || Response.error()));
    return;
  }
  event.respondWith(staleWhileRevalidate(req));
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

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  const network = fetch(req).then((resp) => {
    if (resp.ok) cache.put(req, resp.clone()).catch(() => {});
    return resp;
  }).catch(() => null);
  return hit || (await network) || Response.error();
}
