// Kleiner Service Worker: Die Seite lädt immer zuerst aus dem Netz (damit alles aktuell ist).
// Nur wenn kein Netz da ist, wird die zuletzt geladene Startseite gezeigt. /api/ wird nie zwischengespeichert.
const CACHE = 'tvm-start-v1';
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/', copy)); return res; })
      .catch(() => caches.match('/').then((r) => r || new Response('Keine Verbindung.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }))));
  }
});
