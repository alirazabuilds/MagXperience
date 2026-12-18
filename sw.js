// Offline support: the app and its libraries are kept in a cache, so the reader opens without a network.
// Your magazines are not here; they live in the browser's IndexedDB.
const CACHE = 'magreader-v5';
const SHELL = ['./', 'index.html', 'app.js', 'style.css', 'library.js', 'pdfimport.js', 'regionsx.js', 'readaloud.js', 'tts-worker.js', 'manifest.webmanifest',
  'antique/paper.webp', 'antique/wood.webp', 'antique/marble.webp', 'antique/leather.webp', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const OK_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (!same && !OK_HOSTS.includes(url.hostname)) return;
  // the app's own files: network first so updates arrive, cache when offline; libraries and fonts: cache first
  if (same) {
    e.respondWith(fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(k => k.put(req, c)); } return r; })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  } else {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok || r.type === 'opaque') { const c = r.clone(); caches.open(CACHE).then(k => k.put(req, c)); } return r; })));
  }
});
