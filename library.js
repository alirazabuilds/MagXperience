/* Magazine library: which magazine is open, the magazines you added, your place in each,
   and the shelf screen where you add, switch, finish and remove them.
   Storage: your private space on Claude (db + assets) when the page has it; this browser's
   IndexedDB otherwise. A small copy of the list lives in localStorage so the reader opens fast. */
(() => {
'use strict';
const BUILTIN_ID = 'sciam-fw2026';
const STANDALONE = !!window.MAG_STANDALONE;   // the web-app build: no bundled issue, everything lives in this browser
const BUILTIN = {
  id: BUILTIN_ID, builtin: true,
  title: 'Scientific American', issue: 'Special Edition · Fall/Winter 2026',
  n: 128, h: 774 / 585, wpt: 585,
  cover: 'pages/f/001.webp',
  thumbs: { url: 'pages/thumbs.webp', cols: 16, w: 160, h: 212 },
  label: p => (p > 2 && p < 127 ? String(p - 2) : ''),
  toc: [
    ['From the editor', [[3, 'Extraordinary Missions in Science', 'Our writers captured this year’s highs, lows and most stubborn questions']]],
    ['Science and society', [[6, 'State of American Science', 'Adam Rogers'], [14, 'Lost Roads of the Roman Empire', 'Tom Brughmans'], [24, 'Battered but Unbroken', 'Paul M. Sutter'], [28, 'Does Your City Make You Healthier?', 'Eve Lu']]],
    ['Life on Earth', [[30, 'How Birds Survived the Dinosaurs’ Doomsday', 'Steve Brusatte'], [38, 'The Imperiled Orcas of the Salish Sea', 'Kelso Harper'], [50, 'Who Broke Easter Island?', 'Michael Marshall'], [58, 'Life’s Evil Twin', 'Vaughn S. Cooper']]],
    ['Mind and body', [[64, 'Your Heart in Flames', 'Melinda Wenner Moyer'], [70, 'Signals from Within', 'Diana Kwon'], [78, 'The Hardest Problem', 'Allison Parshall'], [90, 'Visualizing the Spectrum', 'Allison Parshall and Amanda Montañez']]],
    ['Space and physics', [[92, 'What Came before the Big Bang?', 'Sarah Scoles'], [96, 'Little Red Dots', 'Rebecca Boyle'], [104, 'The New Moon Race', 'Nadia Drake'], [110, 'What’s Wrong with Quantum Mechanics', 'Tim Folger']]],
    ['Math', [[112, 'The Scariest Problem in Math', 'Joseph Howlett'], [118, 'The Geometry of Braids', 'Lyndie Chiou'], [120, 'Future Math', 'Joseph Howlett'], [124, 'Impossible Objects', 'Clara Moskowitz and Robert Ghrist']]],
    ['End note', [[126, 'Year of the Wildcat', 'Mary Randolph']]],
  ],
  load: async (lvl, p) => {
    const r = await fetch(`pages/${lvl === 3 ? 'z' : 'f'}/${String(p).padStart(3, '0')}.webp`);
    if (!r.ok) throw new Error('http ' + r.status);
    return createImageBitmap(await r.blob());
  },
  regions: () => fetch('regions.json').then(r => r.json()),
};

// ---------- small helpers ----------
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms, v = null) => Promise.race([p, sleep(ms).then(() => v)]);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

// ---------- cache (synchronous boot) ----------
const CACHE_KEY = 'mag.lib.v1';
let cache = { mags: {}, state: {}, current: null };
try { const c = JSON.parse(ls.get(CACHE_KEY) || 'null'); if (c && c.mags) cache = c; } catch (e) {}
function saveCache() { ls.set(CACHE_KEY, JSON.stringify(cache)); }

// ---------- storage backends ----------
// Local: IndexedDB. Refs look like "l:<key>".
const Local = (() => {
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('no IndexedDB'));
      const r = indexedDB.open('magxperience', 2);
      r.onupgradeneeded = () => { const d = r.result; for (const s of ['blobs', 'mags', 'state', 'prefs', 'jobs']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => { const t = d.transaction(store, mode); const s = t.objectStore(store); const out = fn(s); t.oncomplete = () => res(out && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  }
  async function all(store) {
    const d = await open();
    return new Promise((res, rej) => { const out = {}; const t = d.transaction(store); const r = t.objectStore(store).openCursor();
      r.onsuccess = () => { const c = r.result; if (c) { out[c.key] = c.value; c.continue(); } else res(out); }; r.onerror = () => rej(r.error); });
  }
  return {
    kind: 'local',
    put: (s, k, v) => tx(s, 'readwrite', st => st.put(v, k)),
    get: (s, k) => tx(s, 'readonly', st => st.get(k)),
    del: (s, k) => tx(s, 'readwrite', st => st.delete(k)),
    all,
    async listMags() { return Object.values(await all('mags')); },
    async listState() { return all('state'); },
    saveMag(m) { return this.put('mags', m.id, m); },
    saveState(id, s) { return this.put('state', id, s); },
    async delState(id) { return this.del('state', id); },
    async delMag(m) { await this.del('mags', m.id); for (const r of refsOf(m)) if (r.startsWith('l:')) await this.del('blobs', r.slice(2)); },
    async putBlob(b) { const k = uid(); await this.put('blobs', k, b); return 'l:' + k; },
    savePrefs(p) { return this.put('prefs', 'prefs', p); },
    async loadPrefs() { return (await this.get('prefs', 'prefs')) || {}; },
  };
})();

// Cloud: your private space on Claude. Refs look like "a:<assetId>".
async function connectCloud() {
  if (!window.claude || typeof claude.use !== 'function') return null;
  const [db, assets, user] = await Promise.all([claude.use('db'), claude.use('assets'), claude.use('user')]);
  if (!db || !user) return null;
  const me = await user.id(); if (!me) return null;
  const root = 'data/users/' + me;
  const mags = db.collection(root + '/lists/mags'), state = db.collection(root + '/lists/state');
  const q = new Map();   // one write at a time per document
  const serial = (key, fn) => { const p = (q.get(key) || Promise.resolve()).then(fn, fn); q.set(key, p.catch(() => {})); return p; };
  return {
    kind: 'cloud', canUpload: !!assets,
    async listMags() { const s = await mags.get(); return s.docs.map(d => d.data()).filter(m => m && m.id); },
    async listState() { const s = await state.get(); const o = {}; s.docs.forEach(d => { const v = d.data(); if (v && v.id) o[v.id] = v; }); return o; },
    saveMag(m) { return serial('m' + m.id, () => db.doc(root + '/lists/mags/' + m.id).set(JSON.parse(JSON.stringify(m)))); },
    saveState(id, s) { return serial('s' + id, () => db.doc(root + '/lists/state/' + id).set({ ...s, id })); },
    delState(id) { return serial('s' + id, () => db.doc(root + '/lists/state/' + id).delete()); },
    async delMag(m) {
      await serial('m' + m.id, () => db.doc(root + '/lists/mags/' + m.id).delete());
      if (assets) for (const r of refsOf(m)) if (r.startsWith('a:')) { try { await assets.delete(r.slice(2)); } catch (e) {} }
      for (const r of refsOf(m)) if (r.startsWith('l:')) { try { await Local.del('blobs', r.slice(2)); } catch (e) {} }
    },
    async putBlob(b) {
      if (!assets) throw new Error('This view can’t save files.');
      let err;
      for (let i = 0; i < 3; i++) { try { const a = await assets.upload(b); return 'a:' + a.id; } catch (e) { err = e; if (e && e.code === 'unsupported_type') break; await sleep(800 * (i + 1)); } }
      throw err;
    },
    savePrefs(p) { return serial('prefs', () => db.doc(root + '/prefs').set(p)); },
    async loadPrefs() { const s = await db.doc(root + '/prefs').get(); return s.exists ? s.data() : {}; },
    async dropAsset(r) { if (assets && r && r.startsWith('a:')) try { await assets.delete(r.slice(2)); } catch (e) {} },
  };
}
function refsOf(m) { return [...(m.pages || []), m.thumbs && m.thumbs.ref, m.regions, m.links, m.pdf].filter(r => typeof r === 'string'); }

let backend = null;
const backendReady = (async () => {
  let cloud = null;
  try { cloud = await withTimeout(connectCloud(), 15000); } catch (e) { cloud = null; }
  backend = cloud || Local;
  return backend;
})();

// ---------- refs → URLs / blobs ----------
const objURLs = new Map();
async function refBlob(ref) {
  if (!ref) throw new Error('missing');
  if (ref.startsWith('a:')) { const r = await fetch('/_blob/' + ref.slice(2)); if (!r.ok) throw new Error('http ' + r.status); return r.blob(); }
  if (ref.startsWith('l:')) { const b = await Local.get('blobs', ref.slice(2)); if (!b) throw new Error('missing'); return b; }
  throw new Error('bad ref');
}
async function refURL(ref) {
  if (!ref) return '';
  if (ref.startsWith('a:')) return '/_blob/' + ref.slice(2);
  if (objURLs.has(ref)) return objURLs.get(ref);
  try { const u = URL.createObjectURL(await refBlob(ref)); objURLs.set(ref, u); return u; } catch (e) { return ''; }
}

function kindOf(m) { return (m && ['magazine', 'book', 'paper'].includes(m.kind) && m.kind) || (m && m.n > 160 ? 'book' : 'magazine'); }
// ---------- the MAG object the reader runs on ----------
function stateOf(id) { return cache.state[id] || {}; }
async function magFromMeta(m) {
  const thumbsUrl = await refURL(m.thumbs.ref);
  const cover = await refURL(m.pages[0]);
  let pdfMod = null;
  const imp = () => pdfMod || (pdfMod = import('./pdfimport.js'));
  const blankCanvas = () => { const c = document.createElement('canvas'); c.width = Math.round(800); c.height = Math.round(800 * m.h); const x = c.getContext('2d'); x.fillStyle = '#f6f4ef'; x.fillRect(0, 0, c.width, c.height); return c; };
  return {
    id: m.id, kind: kindOf(m), title: m.title, issue: m.issue || '', n: m.n, h: m.h, wpt: m.wpt || 585, blank: !!m.blank,
    cover, thumbs: { url: thumbsUrl, cols: m.thumbs.cols, w: m.thumbs.w, h: m.thumbs.h },
    toc: m.toc || [],
    label: m.labels ? (p => m.labels[p - 1] || '') : (p => String(p)),
    async load(lvl, p) {
      const ref = m.pages[p - 1];
      if (!ref) return blankCanvas();
      if (lvl === 3 && m.pdf && m.map && m.map[p - 1]) {
        try { const mod = await imp(); return await mod.renderZoom(async () => new Uint8Array(await (await refBlob(m.pdf)).arrayBuffer()), m.id, m.map[p - 1], 3000); }
        catch (e) { /* fall back to the page image */ }
      }
      return createImageBitmap(await refBlob(ref));
    },
    // text of one page for read-aloud, straight from the stored PDF
    async text(p) {
      if (!m.pdf || !m.map || !m.map[p - 1]) return null;
      const mod = await imp(); return mod.pageText(async () => new Uint8Array(await (await refBlob(m.pdf)).arrayBuffer()), m.id, m.map[p - 1]);
    },
    regions: () => m.regions ? refBlob(m.regions).then(b => b.text()).then(t => JSON.parse(t)) : {},
    links: () => m.links ? refBlob(m.links).then(b => b.text()).then(t => JSON.parse(t)).catch(() => ({})) : Promise.resolve({}),
  };
}

const NOUN = { magazine: 'magazine', book: 'book', paper: 'paper' };
const SHELF_NAME = { magazine: 'Magazines', book: 'Books', paper: 'Papers' };
function setLoaderText(kind) { const p = document.querySelector('#loader p'); if (p) p.textContent = `Opening the ${NOUN[kind] || 'magazine'}…`; }
function urlMag() { try { return new URLSearchParams(location.search).get('mag'); } catch (e) { return null; } }

async function boot() {
  if (STANDALONE && !Object.keys(cache.mags).length) {
    try { const b = await backendReady; const list = await b.listMags(); for (const m of list) cache.mags[m.id] = m; const st = await b.listState(); for (const k in st) cache.state[k] = cache.state[k] || st[k]; saveCache(); } catch (e) {}
  }
  let id = urlMag() || cache.current || (STANDALONE ? latestId() : BUILTIN_ID) || BUILTIN_ID;
  let mag = null;
  if (id !== BUILTIN_ID) {
    let meta = cache.mags[id];
    if (!meta) {
      try { const b = await withTimeout(backendReady, 16000); if (b) { const list = await b.listMags(); meta = list.find(x => x.id === id); } } catch (e) {}
    }
    if (meta) { setLoaderText(kindOf(meta)); try { mag = await magFromMeta(meta); } catch (e) { mag = null; } }
  }
  if (!mag && STANDALONE) { const alt = latestId(); if (alt && alt !== id && cache.mags[alt]) { try { mag = await magFromMeta(cache.mags[alt]); id = alt; } catch (e) {} } }
  if (!mag && STANDALONE) { current = null; return null; }
  if (!mag) { mag = BUILTIN; id = BUILTIN_ID; }
  current = id;
  const st = stateOf(id);
  const local = +ls.get('mag.spread.' + id);
  const spread = st.spread != null ? st.spread : (isFinite(local) ? local : null);
  if (spread != null) mag.openAt = st.finished && spread >= (st.last || 1e9) ? 0 : spread;
  // masthead
  const mast = document.querySelector('#top .mast'), issue = document.querySelector('#top .issue');
  if (mast) mast.textContent = mag.title; if (issue) issue.textContent = mag.issue || '';
  document.title = mag.title + (mag.builtin ? ' · ' + mag.issue : '');
  return mag;
}
let current = BUILTIN_ID;
function latestId() { let best = null, t = -1; for (const m of Object.values(cache.mags)) { const r = (cache.state[m.id] || {}).read || m.added || 0; if (r > t) { t = r; best = m.id; } } return best; }

// ---------- progress ----------
const pendingState = new Map(); let stateTimer = 0;
function progress(id, k, last) {
  const st = { ...(cache.state[id] || {}) };
  st.id = id; st.spread = k; st.last = last; st.read = Date.now();
  if (k >= last) st.finished = true;
  cache.state[id] = st; saveCache();
  pendingState.set(id, st);
  clearTimeout(stateTimer); stateTimer = setTimeout(flushState, 1500);
}
async function flushState() {
  const b = await backendReady; const items = [...pendingState.entries()]; pendingState.clear();
  for (const [id, st] of items) { try { await b.saveState(id, st); } catch (e) {} }
}
function setState(id, patch) {
  const st = { ...(cache.state[id] || {}), ...patch, id }; cache.state[id] = st; saveCache();
  pendingState.set(id, st); flushState(); render();
}

// ---------- refresh from storage ----------
let synced = false;
async function sync() {
  const b = await backendReady;
  try {
    const [mags, state, prefs] = await Promise.all([b.listMags(), b.listState(), b.loadPrefs().catch(() => ({}))]);
    const mm = {}; for (const m of mags) mm[m.id] = m;
    cache.mags = mm;
    // keep the newest reading position from this device or the store
    for (const [id, s] of Object.entries(state)) { const c = cache.state[id]; if (!c || (s.read || 0) >= (c.read || 0)) cache.state[id] = s; }
    if (prefs && prefs.current && !cache.current) cache.current = prefs.current;
    saveCache(); synced = true; render();
  } catch (e) { synced = true; render(); }
}

// ---------- switching ----------
async function switchTo(id) {
  if (id === current) { close(); return; }
  cache.current = id; saveCache();
  clearTimeout(stateTimer); await withTimeout(flushState(), 2500);
  try { const b = await withTimeout(backendReady, 2000); if (b) await withTimeout(b.savePrefs({ current: id }), 2500); } catch (e) {}
  const u = new URL(location.href); u.hash = '';
  if (!id || id === BUILTIN_ID) u.searchParams.delete('mag'); else u.searchParams.set('mag', id);
  try { history.replaceState(null, '', u.pathname + u.search); } catch (e) {}
  location.reload();
}

// ---------- the shelf ----------
let root = null, filter = 'reading', confirmId = null, menuId = null, renameId = null;
let shelf = ['book', 'paper'].includes(ls.get('mag.shelf')) ? ls.get('mag.shelf') : 'magazine';
function entries() {
  const list = [];
  const bst = stateOf(BUILTIN_ID);
  if (!STANDALONE && !bst.hidden) list.push({ id: BUILTIN_ID, title: BUILTIN.title, issue: BUILTIN.issue, cover: BUILTIN.cover, n: BUILTIN.n, added: 0, kind: 'magazine' });
  for (const m of Object.values(cache.mags)) list.push({ id: m.id, title: m.title, issue: m.issue, coverRef: m.pages && m.pages[0], n: m.n, added: m.added || 0, meta: m, kind: kindOf(m) });
  for (const e of list) { const s = stateOf(e.id); e.st = s; e.pct = s.last ? Math.min(1, (s.spread || 0) / s.last) : 0; e.finished = !!s.finished; e.read = s.read || 0; }
  list.sort((a, b) => (b.read || b.added) - (a.read || a.added));
  return list;
}
function build() {
  root = el('div', 'overlay lib'); root.id = 'lib'; root.hidden = true;
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Your library');
  root.innerHTML = `
    <div class="lhead">
      <div><p class="lbrand" aria-label="MagXperience">Mag<i>X</i>perience</p><h2>Your library</h2><p class="lsub"></p></div>
      <div class="ltabs lkinds" role="tablist" aria-label="Shelf">
        <button role="tab" data-k="magazine">Magazines</button><button role="tab" data-k="book">Books</button><button role="tab" data-k="paper">Papers</button>
      </div>
      <div class="ltabs" role="tablist" aria-label="Show">
        <button role="tab" data-f="reading">Reading</button><button role="tab" data-f="finished">Finished</button><button role="tab" data-f="all">All</button>
      </div>
      <button class="tool close" data-lclose aria-label="Close library (Esc)" title="Close (Esc)">${svg('M6 6l12 12M18 6L6 18')}</button>
    </div>
    <div class="lgrid" role="list"></div>
    <input type="file" accept="application/pdf,.pdf" multiple hidden id="libFile">
    <div class="ldrop" aria-hidden="true"><div>${svg('M12 16V4M7 9l5-5 5 5M5 20h14')}<b>Drop to add to your library</b></div></div>`;
  document.body.appendChild(root);
  root.querySelector('[data-lclose]').onclick = close;
  root.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; render(); });
  root.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { shelf = b.dataset.k; ls.set('mag.shelf', shelf); render(); });
  root.querySelector('#libFile').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) enqueue(fs); };
  root.querySelector('.lgrid').addEventListener('click', onGridClick);
  let dragN = 0;
  root.addEventListener('dragenter', e => { if (hasFile(e)) { e.preventDefault(); dragN++; root.classList.add('dragging'); } });
  root.addEventListener('dragover', e => { if (hasFile(e)) e.preventDefault(); });
  root.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; root.classList.remove('dragging'); } });
  root.addEventListener('drop', e => { e.preventDefault(); dragN = 0; root.classList.remove('dragging'); const fs = [...(e.dataTransfer.files || [])]; if (fs.length) enqueue(fs); });
  root.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); if (confirmId || menuId) { confirmId = menuId = null; render(); } else close(); } }, true);
  root.addEventListener('pointerdown', e => { if (menuId && !e.target.closest('.lmenu,.lmore')) { menuId = null; render(); } });
  // the reader button
  const top = $('top');
  if (top) {
    const b = el('button', 'tool libbtn'); b.id = 'bLib'; b.title = 'Library (L)'; b.setAttribute('aria-label', 'Library (L)');
    b.innerHTML = svg('M4 4.5h3.5v15H4zM9.5 4.5H13v15H9.5zM15 5.6l3.2-.9 3.4 14-3.3.9z') + '<span>Library</span>';
    b.onclick = open; top.insertBefore(b, top.firstChild);
  }
  addEventListener('keydown', e => {
    if (isOpen() && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (confirmId || menuId || renameId) { confirmId = menuId = renameId = null; render(); } else close(); return; }
    if (isOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.key === 'l' || e.key === 'L') && !/INPUT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); e.stopImmediatePropagation(); open(); }
  }, true);
  // a PDF dropped on the reader opens the shelf and adds it
  addEventListener('dragover', e => { if (!isOpen() && hasFile(e)) { e.preventDefault(); open(); } });
}
const hasFile = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
function isOpen() { return root && !root.hidden; }
function open() {
  if (!root) build();
  if (!isOpen()) { root.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('open'))); }
  document.body.classList.add('libopen');
  if (!synced) sync();
  render();
  setTimeout(() => { const c = root.querySelector('.lcard.here button.lopen'); c && c.focus({ preventScroll: true }); }, 60);
}
function close() {
  if (!isOpen() || !window.MAG) return;
  root.classList.remove('open'); document.body.classList.remove('libopen'); confirmId = menuId = null;
  setTimeout(() => { if (!root.classList.contains('open')) root.hidden = true; }, 320);
  const c = $('gl'); c && c.focus && c.focus({ preventScroll: true });
}

function fmtDate(t) { if (!t) return ''; const d = new Date(t), now = new Date(); const days = Math.floor((now - d) / 864e5);
  if (days < 1 && d.getDate() === now.getDate()) return 'today'; if (days < 2) return 'yesterday'; if (days < 7) return days + ' days ago';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }

function render() {
  if (!root || root.hidden) return;
  const every = entries();
  root.querySelectorAll('[data-k]').forEach(b => { const on = b.dataset.k === shelf; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on));
    const n = every.filter(e => e.kind === b.dataset.k).length; b.textContent = SHELF_NAME[b.dataset.k] + (n ? ` · ${n}` : ''); });
  const all = every.filter(e => e.kind === shelf);
  const nRead = all.filter(e => !e.finished).length, nFin = all.filter(e => e.finished).length;
  root.querySelectorAll('[data-f]').forEach(b => { b.classList.toggle('on', b.dataset.f === filter); b.setAttribute('aria-selected', String(b.dataset.f === filter));
    const n = b.dataset.f === 'reading' ? nRead : b.dataset.f === 'finished' ? nFin : all.length; b.textContent = b.dataset.f[0].toUpperCase() + b.dataset.f.slice(1) + (n ? ` · ${n}` : ''); });
  const where = !backend ? 'Connecting to your library…' : backend.kind === 'cloud' ? 'Saved privately to your Claude account, so it follows you to any computer.' : STANDALONE ? 'Saved on this computer, in this browser. Works offline.' : 'Saved in this browser.';
  root.querySelector('.lsub').textContent = where;
  const list = all.filter(e => filter === 'all' || (filter === 'finished' ? e.finished : !e.finished));
  const grid = root.querySelector('.lgrid');
  const focusId = document.activeElement && document.activeElement.closest && document.activeElement.closest('.lcard') ? document.activeElement.closest('.lcard').dataset.id : null;
  grid.textContent = '';
  if (filter !== 'finished') { grid.appendChild(addCard()); for (const j of jobs) grid.appendChild(jobCard(j)); }
  for (const e of list) grid.appendChild(card(e));
  const noun = NOUN[shelf];
  if (!all.length && !jobs.length && filter !== 'finished') grid.appendChild(el('p', 'lempty', `No ${noun}s here yet. Add a PDF ${noun} to start reading. It stays on this computer.`));
  if (!list.length && filter === 'finished') { const p = el('p', 'lempty', `${noun[0].toUpperCase() + noun.slice(1)}s you finish land here. Reach the back cover, or pick “Mark as finished” on a cover.`); grid.appendChild(p); }
  if (focusId) { const c = grid.querySelector(`.lcard[data-id="${CSS.escape(focusId)}"] button.lopen`); c && c.focus({ preventScroll: true }); }
}
function coverEl(e) {
  const c = el('div', 'lcov');
  if (e.cover) c.style.backgroundImage = `url("${e.cover}")`;
  else if (e.coverRef) refURL(e.coverRef).then(u => { if (u) c.style.backgroundImage = `url("${u}")`; });
  if (e.meta && e.meta.h) c.style.aspectRatio = `1 / ${e.meta.h}`;
  return c;
}
function card(e) {
  const c = el('div', 'lcard'); c.dataset.id = e.id; c.setAttribute('role', 'listitem');
  if (e.id === current) c.classList.add('here');
  if (e.finished) c.classList.add('fin');
  if (e.kind === 'book') c.classList.add('book');
  if (e.kind === 'paper') c.classList.add('paper');
  const ob = el('button', 'lopen'); ob.dataset.open = e.id;
  ob.setAttribute('aria-label', `${e.id === current ? 'Back to' : 'Open'} ${e.title}`);
  const cov = coverEl(e); ob.appendChild(cov);
  if (e.id === current) cov.appendChild(el('span', 'lnow', 'Open now'));
  else if (e.finished) cov.appendChild(el('span', 'lbadge', 'Finished'));
  const pb = el('div', 'lprog'); const pi = el('i'); pi.style.width = (e.finished ? 100 : Math.round(e.pct * 100)) + '%'; pb.appendChild(pi); ob.appendChild(pb);
  c.appendChild(ob);
  const meta = el('div', 'lmeta');
  meta.appendChild(el('b', null, e.title));
  if (e.issue) meta.appendChild(el('small', null, e.issue));
  const s = e.st;
  const status = e.finished ? 'Finished' + (s.read ? ' · ' + fmtDate(s.read) : '') : s.spread ? (e.kind !== 'magazine' ? `Page ${Math.min(e.n - (e.meta && e.meta.blank ? 1 : 0), s.spread * 2)} of ${e.n - (e.meta && e.meta.blank ? 1 : 0)} · ${fmtDate(s.read)}` : `${Math.max(1, Math.round(e.pct * 100))}% read · ${fmtDate(s.read)}`) : `Not started · ${e.n - (e.meta && e.meta.blank ? 1 : 0)} pages`;
  meta.appendChild(el('span', 'lstat', status));
  c.appendChild(meta);
  const more = el('button', 'lmore'); more.dataset.more = e.id; more.setAttribute('aria-label', 'More for ' + e.title); more.setAttribute('aria-haspopup', 'menu'); more.innerHTML = svg('M6 12h.01M12 12h.01M18 12h.01');
  meta.appendChild(more);
  if (menuId === e.id) {
    const m = el('div', 'lmenu'); m.setAttribute('role', 'menu');
    const item = (act, label) => { const b = el('button', null, label); b.dataset.act = act; b.dataset.id = e.id; b.setAttribute('role', 'menuitem'); m.appendChild(b); };
    item('open', e.id === current ? 'Back to reading' : (s.spread && !e.finished ? 'Continue reading' : 'Open'));
    if (s.spread && e.id !== current) item('start', 'Start from the cover');
    item(e.finished ? 'unfinish' : 'finish', e.finished ? 'Move back to Reading' : 'Mark as finished');
    if (e.id !== BUILTIN_ID) item('rename', 'Rename…');
    if (e.id !== BUILTIN_ID) for (const k of ['magazine', 'book', 'paper']) if (k !== e.kind) item('kind:' + k, 'Move to ' + SHELF_NAME[k]);
    item('remove', 'Remove from library…');
    meta.appendChild(m);
    setTimeout(() => { const f = m.querySelector('button'); f && f.focus(); }, 0);
  }
  if (renameId === e.id) {
    const q = el('form', 'lconfirm'); q.setAttribute('aria-label', 'Rename');
    q.appendChild(el('p', null, 'Name'));
    const inp = el('input', 'lname'); inp.value = e.title; inp.maxLength = 120; q.appendChild(inp);
    const row = el('div', 'lrow');
    const no = el('button', 'lbtn', 'Cancel'); no.type = 'button'; no.dataset.act = 'cancel'; no.dataset.id = e.id;
    const yes = el('button', 'lbtn primary', 'Save'); yes.type = 'submit';
    row.append(no, yes); q.appendChild(row);
    q.addEventListener('submit', ev => { ev.preventDefault(); renameMag(e.id, inp.value); });
    c.appendChild(q); setTimeout(() => { inp.focus(); inp.select(); }, 0);
  }
  if (confirmId === e.id) {
    const q = el('div', 'lconfirm'); q.setAttribute('role', 'alertdialog');
    q.appendChild(el('p', null, e.id === BUILTIN_ID ? 'Hide this issue from your library?' : `Remove “${e.title}”? Its pages are deleted from your library and can’t be brought back.`));
    const row = el('div', 'lrow');
    const no = el('button', 'lbtn', 'Keep it'); no.dataset.act = 'cancel'; no.dataset.id = e.id;
    const yes = el('button', 'lbtn danger', e.id === BUILTIN_ID ? 'Hide' : 'Remove'); yes.dataset.act = 'confirm-remove'; yes.dataset.id = e.id;
    row.append(no, yes); q.appendChild(row); c.appendChild(q);
    setTimeout(() => no.focus(), 0);
  }
  return c;
}
function addCard() {
  const c = el('div', 'lcard add'); c.setAttribute('role', 'listitem');
  const noun = NOUN[shelf];
  const b = el('button', 'lopen'); b.dataset.act = 'add'; b.setAttribute('aria-label', `Add ${noun}s (PDF)`);
  const box = el('div', 'lcov ladd');
  box.innerHTML = `<div class="laddin">${svg('M12 5v14M5 12h14')}<b>Add a ${noun}</b><span>Drop PDFs here or click to choose. You can add several at once.</span></div>`;
  b.appendChild(box); c.appendChild(b);
  // or from a web address (arXiv and other sites that allow it)
  const links = el('div', 'laddlinks');
  const lk = el('button', 'lbtn', 'Add from a link…'); lk.dataset.act = 'link'; links.appendChild(lk);
  if (shelf === 'paper') { const sp = el('button', 'lbtn', 'Try 3 sample papers'); sp.dataset.act = 'samples'; sp.title = 'Attention Is All You Need, RAG and ResNet, from arXiv'; links.appendChild(sp); }
  c.appendChild(links);
  if (linkOpen) {
    const f = el('form', 'lconfirm'); f.setAttribute('aria-label', 'Add from a link');
    f.appendChild(el('p', null, 'Paste a link to a PDF, or an arXiv page'));
    const inp = el('input', 'lname'); inp.type = 'url'; inp.placeholder = 'https://arxiv.org/abs/1706.03762'; f.appendChild(inp);
    const row = el('div', 'lrow');
    const no = el('button', 'lbtn', 'Cancel'); no.type = 'button'; no.dataset.act = 'link-cancel';
    const yes = el('button', 'lbtn primary', 'Add'); yes.type = 'submit';
    row.append(no, yes); f.appendChild(row);
    f.addEventListener('submit', ev => { ev.preventDefault(); linkOpen = false; render(); addFromUrls(inp.value.split(/\s+/).filter(Boolean)); });
    c.appendChild(f); setTimeout(() => inp.focus(), 0);
  }
  return c;
}
let linkOpen = false;
const SAMPLE_PAPERS = ['https://arxiv.org/abs/1706.03762', 'https://arxiv.org/abs/2005.11401', 'https://arxiv.org/abs/1512.03385'];
// arXiv pages become their PDF; anything else is fetched as is (the site has to allow it)
function pdfUrl(u) {
  u = String(u).trim(); if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  const m = /^https?:\/\/(?:export\.|www\.)?arxiv\.org\/(?:abs|pdf)\/([\w.\/-]+?)(?:\.pdf)?(?:[?#].*)?$/i.exec(u);
  return m ? { url: 'https://arxiv.org/pdf/' + m[1], name: 'arXiv ' + m[1].replace(/\//g, '_') + '.pdf', src: 'arxiv:' + m[1].replace(/v\d+$/, '') } : { url: u, name: decodeURIComponent((u.split(/[?#]/)[0].split('/').pop() || 'document')).replace(/\.pdf$/i, '') + '.pdf', src: u };
}
async function addFromUrls(urls, kind) {
  const files = [], mine = [];
  for (const raw of urls) {
    let t; try { t = pdfUrl(raw); new URL(t.url); } catch (e) { flash('That doesn’t look like a web address.'); continue; }
    const have = Object.values(cache.mags).some(m => m.src === t.src) || jobs.some(j => j.src === t.src);
    if (have || fetching.has(t.src)) { flash(have ? 'That one is already in your library.' : 'That one is already downloading.'); continue; }
    fetching.add(t.src); mine.push(t.src);   // held from before the download until it is queued (or fails)
    flash(`Downloading ${t.name.replace(/\.pdf$/, '')}…`);
    try {
      const r = await fetch(t.url, { mode: 'cors', credentials: 'omit' });
      if (!r.ok) throw new Error('http ' + r.status);
      const b = await r.blob();
      const head = new Uint8Array(await b.slice(0, 5).arrayBuffer());
      if (String.fromCharCode(...head) !== '%PDF-') { flash('That link isn’t a PDF.'); continue; }
      const f = new File([b], t.name, { type: 'application/pdf' }); f.src = t.src; files.push(f);
    } catch (e) { flash('That site doesn’t let other pages download its PDFs. Save the PDF and drop it here instead.'); }
  }
  try {
    if (!files.length) return;
    if (kind) { shelf = kind; ls.set('mag.shelf', kind); }
    await enqueue(files);
  } finally { for (const s of mine) fetching.delete(s); }
}
const fetching = new Set();
function jobText(j) {
  if (j.error) return j.error;
  if (j.state === 'queued' || !j.total) return j.state === 'queued' ? 'Waiting its turn' : 'Opening the PDF…';
  if (j.done < j.total) return `Turning page ${j.done} of ${j.total} into paper`;
  return 'Binding it…';
}
function jobCard(j) {
  const c = el('div', 'lcard busy'); c.dataset.job = j.id; c.setAttribute('role', 'listitem');
  const box = el('div', 'lcov ladd'); if (j.plan) box.style.aspectRatio = `1 / ${j.plan.h}`;
  if (j.cover) box.style.backgroundImage = `url("${j.cover}")`;
  const ov = el('div', 'limp');
  ov.appendChild(el('b', null, j.error ? 'Couldn’t add it' : j.state === 'queued' ? 'Queued' : 'Adding…'));
  ov.appendChild(el('span', 'ljt', jobText(j)));
  if (!j.error) { const bar = el('div', 'lprog'); const i = el('i'); i.style.width = (j.total ? Math.round(j.done / j.total * 100) : 0) + '%'; bar.appendChild(i); ov.appendChild(bar); }
  const row = el('div', 'lrow');
  if (j.error) { const r = el('button', 'lbtn', 'Try again'); r.dataset.act = 'retry-job'; r.dataset.id = j.id; row.appendChild(r); }
  const x = el('button', 'lbtn', j.error ? 'Remove' : 'Cancel'); x.dataset.act = 'cancel-job'; x.dataset.id = j.id; row.appendChild(x);
  ov.appendChild(row);
  box.appendChild(ov); c.appendChild(box);
  const meta = el('div', 'lmeta'); meta.appendChild(el('b', null, j.name.replace(/\.pdf$/i, '')));
  meta.appendChild(el('small', null, (j.size / 1048576).toFixed(1) + ' MB' + (j.total ? ` · ${j.total} pages` : '') + (j.kind && j.kind !== 'magazine' ? ' · ' + j.kind : '')));
  c.appendChild(meta);
  return c;
}
function updateJobCard(j) {
  updateBadge();
  if (!root || root.hidden) return;
  const c = root.querySelector(`.lcard[data-job="${j.id}"]`);
  if (!c || (j.cover && !c.querySelector('.lcov').style.backgroundImage)) { render(); return; }
  c.querySelector('.ljt').textContent = jobText(j);
  const i = c.querySelector('.lprog i'); if (i) i.style.width = (j.total ? Math.round(j.done / j.total * 100) : 0) + '%';
  const h = c.querySelector('.limp b'); if (h) h.textContent = j.state === 'queued' ? 'Queued' : 'Adding…';
}
function updateBadge() {
  const b = $('bLib'); if (!b) return; const sp = b.querySelector('span');
  const live = jobs.filter(j => !j.error);
  if (!live.length) { sp.textContent = 'Library'; b.classList.remove('adding'); return; }
  const tot = live.reduce((a, j) => a + (j.total || 0), 0), done = live.reduce((a, j) => a + (j.done || 0), 0);
  sp.textContent = `Library · adding ${live.length}${tot ? ' · ' + Math.floor(done / tot * 100) + '%' : ''}`; b.classList.add('adding');
}
function onGridClick(ev) {
  const t = ev.target.closest('button'); if (!t) return;
  if (t.dataset.open) { const id = t.dataset.open; if (id === current) close(); else switchTo(id); return; }
  if (t.dataset.more) { menuId = menuId === t.dataset.more ? null : t.dataset.more; confirmId = null; render(); return; }
  const act = t.dataset.act, id = t.dataset.id;
  if (act === 'add') { root.querySelector('#libFile').click(); return; }
  if (act === 'link') { linkOpen = !linkOpen; render(); return; }
  if (act === 'link-cancel') { linkOpen = false; render(); return; }
  if (act === 'samples') { addFromUrls(SAMPLE_PAPERS, 'paper'); return; }
  if (act === 'open') { menuId = null; if (id === current) close(); else switchTo(id); return; }
  if (act === 'start') { setState(id, { spread: 0, finished: false }); switchTo(id); return; }
  if (act === 'finish') { menuId = null; const s = stateOf(id); setState(id, { finished: true, last: s.last || 1, read: Date.now() }); return; }
  if (act === 'unfinish') { menuId = null; setState(id, { finished: false, spread: (stateOf(id).spread || 0) >= (stateOf(id).last || 1e9) ? 0 : stateOf(id).spread }); return; }
  if (act === 'remove') { menuId = null; confirmId = id; render(); return; }
  if (act === 'rename') { menuId = null; renameId = id; render(); return; }
  if (act === 'cancel') { confirmId = renameId = null; render(); return; }
  if (act === 'confirm-remove') { confirmId = null; removeMag(id); return; }
  if (act && act.startsWith('kind:')) { menuId = null; const m = cache.mags[id]; if (m) { m.kind = act.slice(5); m.kindByUser = true; saveCache(); render(); flash(`Moved to ${SHELF_NAME[m.kind]}.`); backendReady.then(b => b.saveMag(m)).catch(() => {}); } return; }
  if (act === 'cancel-job') { cancelJob(id); return; }
  if (act === 'retry-job') { const j = jobs.find(x => x.id === id); if (j) { j.error = null; j.state = 'queued'; saveJob(j); render(); kick(); } return; }
}
async function renameMag(id, name) {
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 120); renameId = null;
  const m = cache.mags[id]; if (!m || !name) { render(); return; }
  m.title = name; m.renamed = true; saveCache(); render();
  if (id === current) { const mast = document.querySelector('#top .mast'); if (mast) mast.textContent = name; document.title = name; }
  try { const b = await backendReady; await b.saveMag(m); } catch (e) {}
}
async function removeMag(id) {
  if (id === BUILTIN_ID) { setState(id, { hidden: true }); if (current === id) render(); return; }
  const m = cache.mags[id]; if (!m) return;
  delete cache.mags[id]; delete cache.state[id]; if (cache.current === id) cache.current = null; saveCache(); render();
  const b = await backendReady;
  try { await b.delMag(m); await b.delState(id); } catch (e) {}
  if (id === current) switchTo(STANDALONE ? latestId() : BUILTIN_ID);
}

// ---------- adding magazines and books: a queue that runs in the background and resumes ----------
// Each PDF becomes a job saved in IndexedDB (the file, then each finished page), so a reload, a switch to
// another magazine or a closed tab just picks it up again where it stopped.
let jobs = [], running = false;
const isPdf = f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name);
function saveJob(j) { const { cover, ctl, ...rest } = j; return Local.put('jobs', j.id, rest).catch(() => {}); }
async function loadJobs() {
  try { jobs = Object.values(await Local.all('jobs')).sort((a, b) => a.added - b.added); } catch (e) { jobs = []; }
  for (const j of jobs) { if (j.state === 'working') j.state = 'queued'; if (j.pages && j.pages[0]) refURL(j.pages[0]).then(u => { j.cover = u; updateJobCard(j); }); }
  updateBadge(); render(); kick();
}
async function enqueue(files) {
  const pdfs = files.filter(isPdf);
  if (!pdfs.length) { flash('Only PDF files can be added.'); return; }
  if (pdfs.length < files.length) flash('Skipped the files that aren’t PDFs.');
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  if (filter === 'finished') filter = 'reading';
  for (const f of pdfs) {
    const j = { id: 'j' + uid(), name: f.name, size: f.size, added: Date.now(), state: 'queued', done: 0, total: 0, pages: [], thumbs: [], kind: shelf === 'magazine' ? null : shelf, src: f.src || null };
    try { j.fileRef = await Local.putBlob(f); } catch (e) { flash('There isn’t room to store that PDF in this browser.'); continue; }
    jobs.push(j); await saveJob(j);
  }
  open(); render(); updateBadge(); kick();
}
function kick() {
  if (running) return;
  const j = jobs.find(x => x.state === 'queued');
  if (!j) return;
  running = true;
  const go = async () => { try { await runJob(j); } finally { running = false; setTimeout(kick, 50); } };
  if (navigator.locks && navigator.locks.request) {
    // one tab converts at a time; holding the lock also keeps the browser from freezing a background tab
    navigator.locks.request('magreader-import', { ifAvailable: true }, async lock => { if (!lock) { running = false; setTimeout(kick, 5000); return; } await go(); }).catch(() => { running = false; });
  } else go();
}
async function runJob(j) {
  const ctl = j.ctl = new AbortController();
  j.state = 'working'; j.error = null; saveJob(j); updateJobCard(j);
  let docs = null, mod = null;
  try {
    const b = await withTimeout(backendReady, 16000) || Local;
    const store = b.kind === 'cloud' && b.canUpload ? b : Local;
    mod = await import('./pdfimport.js');
    const file = await refBlob(j.fileRef);
    const data = new Uint8Array(await file.arrayBuffer());
    const lanes = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    docs = await mod.openDocs(data, lanes);
    if (!j.plan) { j.plan = await mod.planDoc(docs[0]); j.total = j.plan.n; await saveJob(j); }
    const plan = j.plan; j.total = plan.n;
    const todo = []; for (let k = 0; k < plan.n; k++) if (!j.pages[k]) todo.push(k);
    j.done = plan.n - todo.length; updateJobCard(j);
    let lastSave = 0;
    const lane = async doc => {
      while (todo.length) {
        if (ctl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
        const k = todo.shift();
        const r = await mod.renderOne(doc, plan, k);
        const [pref, tref] = await Promise.all([store.putBlob(r.blob), Local.putBlob(r.thumb)]);
        if (r.lines) await Local.put('blobs', j.id + ':L:' + k, r.lines);
        j.pages[k] = pref; j.thumbs[k] = tref; j.done++;
        if (k === 0) { j.cover = URL.createObjectURL(r.blob); }
        if (performance.now() - lastSave > 1500 || k === 0) { lastSave = performance.now(); saveJob(j); }
        updateJobCard(j);
      }
    };
    await Promise.all(docs.map(lane));
    if (ctl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
    await saveJob(j); updateJobCard(j);
    // bind it: contents, page numbers, thumbnails sheet, reading columns
    const info = await mod.docInfo(docs[0], plan, j.name);
    const lines = []; for (let k = 0; k < plan.n; k++) lines.push(await Local.get('blobs', j.id + ':L:' + k).catch(() => null) || null);
    const regions = mod.regionsFrom(lines);
    const nav = mod.navFrom(lines);
    // what it looks like decides; the shelf it was added on only settles the close calls
    const auto = nav.paper ? 'paper' : plan.n > 160 ? 'book' : 'magazine';
    const kind = j.kind === 'book' && auto !== 'paper' ? 'book' : j.kind === 'paper' && plan.n <= 120 && nav.paperish ? 'paper' : auto;
    const toc = mergeToc(info.toc, nav.toc, kind, info.flat);
    const thumbs = []; for (let k = 0; k < plan.n; k++) thumbs.push(j.thumbs[k] ? await refBlob(j.thumbs[k]).catch(() => null) : null);
    const sprite = await mod.makeSprite(plan, thumbs);
    const thumbsRef = await store.putBlob(sprite);
    const regionsRef = await store.putBlob(new Blob([JSON.stringify(regions)], { type: 'application/json' }));
    const linksRef = Object.keys(nav.links).length ? await store.putBlob(new Blob([JSON.stringify(nav.links)], { type: 'application/json' })) : null;
    let pdfRef = null;
    if (store.kind === 'local') pdfRef = j.fileRef;                       // keep the PDF for sharp zoom
    else if (j.size <= 31 * 1048576) { try { pdfRef = await store.putBlob(file); } catch (e) { pdfRef = null; } }
    const id = 'm' + uid();
    const rec = {
      id, v: 2, title: info.metaTitle || nav.title || info.title, issue: `${plan.n - (plan.blank ? 1 : 0)} pages · added ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`,
      n: plan.n, h: plan.h, wpt: plan.wpt, blank: plan.blank, added: Date.now(), kind,
      src: j.src || undefined, pages: j.pages.slice(0, plan.n), thumbs: { ref: thumbsRef, cols: plan.cols, w: plan.thW, h: plan.thH },
      regions: regionsRef, links: linksRef, pdf: pdfRef, map: info.map, toc, labels: info.labels,
    };
    await store.saveMag(rec);
    cache.mags[id] = rec; saveCache();
    await dropJob(j, { keepPages: true, keepFile: pdfRef === j.fileRef });
    flash(`“${rec.title}” is on your ${SHELF_NAME[rec.kind]} shelf.`);
    if (!window.MAG) switchTo(id);
  } catch (e) {
    if (e && e.name === 'AbortError') { await dropJob(j, {}); return; }
    console.warn('import failed', e);
    j.state = 'error';
    j.error = e && e.name === 'PasswordException' ? 'This PDF is password-protected.' : e && /Invalid PDF/i.test(e.message || '') ? 'This file doesn’t look like a working PDF.' : 'Something went wrong. ' + (e && e.message ? e.message : '');
    saveJob(j); render(); updateBadge();
  } finally { if (docs && mod) mod.closeDocs(docs); }
}
// Bookmarks win when the PDF has them; papers also get their figures and tables listed.
function mergeToc(outline, fromText, kind, flat) {
  outline = outline || []; fromText = fromText || [];
  if (!outline.length) return fromText;
  if (kind === 'paper') {
    // a paper's bookmarks read best as one indented outline
    const figs = fromText.find(s => s[0] === 'Figures and tables');
    const sects = flat && flat.length ? [['', flat]] : outline;
    return figs ? [...sects, figs] : sects;
  }
  return outline;
}
// Magazines, books and papers added before contents-from-text and links existed get them now, quietly,
// from the PDF kept for sharp zoom. The open one updates in place.
let upgrading = false;
async function upgradeOld() {
  if (upgrading) return; upgrading = true;
  try {
    const todo = Object.values(cache.mags).filter(m => (m.v || 1) < 2 && m.pdf && m.map).sort((a, b) => (a.id === current ? -1 : 0) - (b.id === current ? -1 : 0));
    for (const m0 of todo) {
      if (jobs.some(j => j.state === 'working')) { setTimeout(() => { upgrading = false; upgradeOld(); }, 20000); return; }
      try {
        const mod = await import('./pdfimport.js');
        const data = new Uint8Array(await (await refBlob(m0.pdf)).arrayBuffer());
        const r = await mod.enrich(data, m0.map);
        const m = cache.mags[m0.id]; if (!m) continue;
        const kind = m.kindByUser ? kindOf(m) : r.paper ? 'paper' : kindOf(m);
        const b = await backendReady; const store = b.kind === 'cloud' && b.canUpload ? b : Local;
        if (Object.keys(r.links).length) m.links = await store.putBlob(new Blob([JSON.stringify(r.links)], { type: 'application/json' }));
        const hadToc = m.toc && m.toc.length;
        m.toc = kind === 'paper' ? mergeToc(r.outline, r.toc, kind, r.outlineFlat) : mergeToc(hadToc ? m.toc : r.outline, r.toc, kind);
        if (kind === 'paper' && !r.metaTitle && r.title && !m.renamed) m.title = r.title;
        m.kind = kind; m.v = 2;
        cache.mags[m.id] = m; saveCache();
        try { await b.saveMag(m); } catch (e) {}
        if (m.id === current && window.READER) window.READER.refresh({ toc: m.toc, kind: m.kind, links: r.links });
        render();
      } catch (e) { console.warn('upgrade failed', e); const m = cache.mags[m0.id]; if (m) { m.v = 2; saveCache(); } }
    }
  } finally { upgrading = false; }
}
async function dropJob(j, { keepPages, keepFile }) {
  jobs = jobs.filter(x => x !== j); render(); updateBadge();
  try { await Local.del('jobs', j.id); } catch (e) {}
  const b = backend;
  const drop = async r => { try { if (!r) return; if (r.startsWith('l:')) await Local.del('blobs', r.slice(2)); else if (b && b.dropAsset) await b.dropAsset(r); } catch (e) {} };
  for (const r of j.thumbs || []) await drop(r);
  for (let k = 0; k < (j.total || 0); k++) { try { await Local.del('blobs', j.id + ':L:' + k); } catch (e) {} }
  if (!keepPages) for (const r of j.pages || []) await drop(r);
  if (!keepFile) await drop(j.fileRef);
}
function cancelJob(id) {
  const j = jobs.find(x => x.id === id); if (!j) return;
  if (j.state === 'working' && j.ctl) { j.ctl.abort(); j.error = null; j.state = 'cancelling'; updateJobCard(j); }
  else dropJob(j, {});
}
let flashT = 0;
function flash(msg) {
  let f = $('libFlash'); if (!f) { f = el('div', 'lflash'); f.id = 'libFlash'; f.setAttribute('role', 'status'); document.body.appendChild(f); }
  f.textContent = msg; f.classList.add('show'); clearTimeout(flashT); flashT = setTimeout(() => f.classList.remove('show'), 4200);
}

// opened from Windows with "Open with" on a PDF (installed web app)
function takeLaunchFiles() {
  if (!('launchQueue' in window)) return;
  try { launchQueue.setConsumer(async params => { const fs = []; for (const h of params.files || []) fs.push(await h.getFile()); if (fs.length) enqueue(fs); }); } catch (e) {}
}
// ---------- public ----------
window.LIB = { boot, progress, open, close, isOpen, switchTo, BUILTIN_ID, get current() { return current; } };
backendReady.then(() => { if (isOpen()) render(); sync(); });
setTimeout(loadJobs, 1500);
setTimeout(upgradeOld, 3500);   // let the reader open first, then carry on with anything still being added
// start: pick the magazine, then run the reader on it
boot().then(mag => {
  if (!mag) {   // nothing added yet: show the shelf
    const ld = document.getElementById('loader'); if (ld) ld.remove();
    document.body.classList.add('nomag'); build(); open(); takeLaunchFiles(); takeAddParam(); return;
  }
  window.MAG = mag;
  const s = document.createElement('script'); s.src = 'app.js'; document.body.appendChild(s);
  build(); takeLaunchFiles(); takeAddParam();
});
// a link like ?add=sample-papers or ?add=https://arxiv.org/abs/… adds it once, then tidies the address
function takeAddParam() {
  let v; try { v = new URLSearchParams(location.search).get('add'); } catch (e) { v = null; }
  if (!v) return;
  try { const u = new URL(location.href); u.searchParams.delete('add'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (e) {}
  setTimeout(() => { open(); if (v === 'sample-papers') addFromUrls(SAMPLE_PAPERS, 'paper'); else addFromUrls([v]); }, 600);
}
})();
