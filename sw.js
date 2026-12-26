// Offline support: the app and its libraries are kept in a cache, so the reader opens without a network.
// Your magazines are not here; they live in the browser's IndexedDB.
// Only this app's own old copies are cleared on an update. The voice (voice/, 113 MB) is kept in its own cache,
// VOICE, which survives app updates; it is replaced only when VOICE is renamed (do that whenever voice/ changes).
// Older versions kept the voice model in "transformers-cache" and "kokoro-voices": those are left alone, since
// low-memory devices still use the small model from there.
const CACHE = 'magreader-v11';
const VOICE = 'voice-k1';
const SHELL = ['./', 'index.html', 'app.js', 'style.css', 'library.js', 'pdfimport.js', 'regionsx.js', 'readaloud.js', 'tts-worker.js', 'words.txt', 'manifest.webmanifest',
  'antique/paper.webp', 'antique/wood.webp', 'antique/marble.webp', 'antique/leather.webp', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => (k.startsWith('magreader-') && k !== CACHE) || (k.startsWith('voice-') && k !== VOICE)).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const OK_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
// The app's own pages are served cross-origin isolated (GitHub Pages can't set these headers itself).
// That lets the read-aloud voice use several processor cores instead of one, so it speaks several times sooner.
// "credentialless" still lets fonts and libraries from other sites load, just without cookies. Safari (and every
// browser on iPhone and iPad, which are all Safari inside) doesn't know "credentialless" and would stay on one core,
// so it gets "require-corp": everything the app loads from other sites (fonts, pdf.js) is sent with permission for it.
const UA = self.navigator.userAgent || '';
const COEP = /AppleWebKit/.test(UA) && !/Chrome|Chromium|Edg|OPR/.test(UA) ? 'require-corp' : 'credentialless';
function isolate(r) {
  if (!r || r.type === 'opaque' || r.type === 'opaqueredirect') return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', COEP);
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (!same && !OK_HOSTS.includes(url.hostname)) return;
  // the app's own files: network first so updates arrive, cache when offline; libraries and fonts: cache first
  // the voice: downloaded once and kept (a new version of voice/ comes with a new VOICE name)
  if (same && url.pathname.includes('/voice/')) {
    e.respondWith(caches.open(VOICE).then(k => k.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => { if (r.ok && r.status === 200) k.put(req, r.clone()); return r; }))).then(isolate));
    return;
  }
  if (same) {
    e.respondWith(fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(k => k.put(req, c)); } return isolate(r); })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html')).then(isolate)));
  } else {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok || r.type === 'opaque') { const c = r.clone(); caches.open(CACHE).then(k => k.put(req, c)); } return r; })));
  }
});
