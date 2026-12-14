// Funcionamiento sin conexión.
// Código de la app: primero la red (para recibir actualizaciones al momento) y, sin conexión, la copia guardada.
// Librerías e iconos: primero la copia guardada (no cambian).
const VERSION = 'pb-1.4.1';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/ui.js', 'js/library.js', 'js/reader.js', 'js/backup.js', 'js/paper.js', 'js/stats.js', 'js/recommend.js',
  'vendor/jszip.min.js', 'vendor/epub.min.js', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs',
  'fonts/montserrat-latin-400-normal.woff2', 'fonts/montserrat-latin-400-italic.woff2', 'fonts/montserrat-latin-700-normal.woff2', 'fonts/montserrat-latin-700-italic.woff2',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isStatic = /\/(vendor|icons|fonts)\//.test(url.pathname);
  if (isStatic) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
    return;
  }
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
