// Opens the app when there's no signal. Always tries the network first, so an update is never hidden behind an old copy.
// Weather, routes and searches are not kept here: the app stores your last forecast itself and shows its real age.
const CACHE = 'freezeline-v4';
const SHELL = ['./', 'css/app.css', 'css/font.css', 'js/app.js', 'js/map.js', 'js/ride.js', 'js/sun.js', 'js/live.js', 'js/geo.js', 'js/risk.js', 'js/alerts.js', 'js/road.js', 'js/road-model.js', 'js/freeze.js', 'js/air.js', 'js/sensors.js', 'js/units.js', 'js/handoff.js', 'icon.svg', 'manifest.webmanifest'];
const LIB = 'https://unpkg.com/maplibre-gl@5.6.0/';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const { request } = e; const url = new URL(request.url);
  if (request.method !== 'GET') return;
  const lib = request.url.startsWith(LIB); // this exact version never changes, so the saved copy is always right
  if (!lib && url.origin !== location.origin) return;
  const keep = (res) => { if (res.ok || (lib && res.type === 'opaque')) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(request.mode === 'navigate' ? './' : request, copy)).catch(() => {}); } return res; };
  const saved = () => caches.match(request, { ignoreSearch: request.mode === 'navigate' }).then((r) => r || (request.mode === 'navigate' ? caches.match('./') : undefined));
  e.respondWith(lib ? saved().then((r) => r || fetch(request).then(keep)) : fetch(request).then(keep).catch(() => saved().then((r) => r || Response.error())));
});
