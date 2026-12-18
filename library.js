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
      const r = indexedDB.open('magxperience', 1);
      r.onupgradeneeded = () => { const d = r.result; for (const s of ['blobs', 'mags', 'state', 'prefs']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); };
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
function refsOf(m) { return [...(m.pages || []), m.thumbs && m.thumbs.ref, m.regions, m.pdf].filter(r => typeof r === 'string'); }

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

// ---------- the MAG object the reader runs on ----------
function stateOf(id) { return cache.state[id] || {}; }
async function magFromMeta(m) {
  const thumbsUrl = await refURL(m.thumbs.ref);
  const cover = await refURL(m.pages[0]);
  let pdfMod = null;
  const imp = () => pdfMod || (pdfMod = import('./pdfimport.js'));
  const blankCanvas = () => { const c = document.createElement('canvas'); c.width = Math.round(800); c.height = Math.round(800 * m.h); const x = c.getContext('2d'); x.fillStyle = '#f6f4ef'; x.fillRect(0, 0, c.width, c.height); return c; };
  return {
    id: m.id, title: m.title, issue: m.issue || '', n: m.n, h: m.h, wpt: m.wpt || 585, blank: !!m.blank,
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
    regions: () => m.regions ? refBlob(m.regions).then(b => b.text()).then(t => JSON.parse(t)) : {},
  };
}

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
    if (meta) { try { mag = await magFromMeta(meta); } catch (e) { mag = null; } }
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
let root = null, filter = 'reading', importing = null, confirmId = null, menuId = null, renameId = null;
function entries() {
  const list = [];
  const bst = stateOf(BUILTIN_ID);
  if (!STANDALONE && !bst.hidden) list.push({ id: BUILTIN_ID, title: BUILTIN.title, issue: BUILTIN.issue, cover: BUILTIN.cover, n: BUILTIN.n, added: 0 });
  for (const m of Object.values(cache.mags)) list.push({ id: m.id, title: m.title, issue: m.issue, coverRef: m.pages && m.pages[0], n: m.n, added: m.added || 0, meta: m });
  for (const e of list) { const s = stateOf(e.id); e.st = s; e.pct = s.last ? Math.min(1, (s.spread || 0) / s.last) : 0; e.finished = !!s.finished; e.read = s.read || 0; }
  list.sort((a, b) => (b.read || b.added) - (a.read || a.added));
  return list;
}
function build() {
  root = el('div', 'overlay lib'); root.id = 'lib'; root.hidden = true;
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Your library');
  root.innerHTML = `
    <div class="lhead">
      <div><h2>Your library</h2><p class="lsub"></p></div>
      <div class="ltabs" role="tablist">
        <button role="tab" data-f="reading">Reading</button><button role="tab" data-f="finished">Finished</button><button role="tab" data-f="all">All</button>
      </div>
      <button class="tool close" data-lclose aria-label="Close library (Esc)" title="Close (Esc)">${svg('M6 6l12 12M18 6L6 18')}</button>
    </div>
    <div class="lgrid" role="list"></div>
    <input type="file" accept="application/pdf,.pdf" hidden id="libFile">
    <div class="ldrop" aria-hidden="true"><div>${svg('M12 16V4M7 9l5-5 5 5M5 20h14')}<b>Drop to add to your library</b></div></div>`;
  document.body.appendChild(root);
  root.querySelector('[data-lclose]').onclick = close;
  root.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; render(); });
  root.querySelector('#libFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) startImport(f); };
  root.querySelector('.lgrid').addEventListener('click', onGridClick);
  let dragN = 0;
  root.addEventListener('dragenter', e => { if (hasFile(e)) { e.preventDefault(); dragN++; root.classList.add('dragging'); } });
  root.addEventListener('dragover', e => { if (hasFile(e)) e.preventDefault(); });
  root.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; root.classList.remove('dragging'); } });
  root.addEventListener('drop', e => { e.preventDefault(); dragN = 0; root.classList.remove('dragging'); const f = [...(e.dataTransfer.files || [])].find(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)); if (f) startImport(f); });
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
  if (importing && importing.phase !== 'done') { /* keep importing in the background */ }
  root.classList.remove('open'); document.body.classList.remove('libopen'); confirmId = menuId = null;
  setTimeout(() => { if (!root.classList.contains('open')) root.hidden = true; }, 320);
  const c = $('gl'); c && c.focus && c.focus({ preventScroll: true });
}

function fmtDate(t) { if (!t) return ''; const d = new Date(t), now = new Date(); const days = Math.floor((now - d) / 864e5);
  if (days < 1 && d.getDate() === now.getDate()) return 'today'; if (days < 2) return 'yesterday'; if (days < 7) return days + ' days ago';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }

function render() {
  if (!root || root.hidden) return;
  const all = entries();
  const nRead = all.filter(e => !e.finished).length, nFin = all.filter(e => e.finished).length;
  root.querySelectorAll('[data-f]').forEach(b => { b.classList.toggle('on', b.dataset.f === filter); b.setAttribute('aria-selected', String(b.dataset.f === filter));
    const n = b.dataset.f === 'reading' ? nRead : b.dataset.f === 'finished' ? nFin : all.length; b.textContent = b.dataset.f[0].toUpperCase() + b.dataset.f.slice(1) + (n ? ` · ${n}` : ''); });
  const where = !backend ? 'Connecting to your library…' : backend.kind === 'cloud' ? 'Saved privately to your Claude account, so it follows you to any computer.' : STANDALONE ? 'Saved on this computer, in this browser. Works offline.' : 'Saved in this browser.';
  root.querySelector('.lsub').textContent = where;
  const list = all.filter(e => filter === 'all' || (filter === 'finished' ? e.finished : !e.finished));
  const grid = root.querySelector('.lgrid');
  const focusId = document.activeElement && document.activeElement.closest && document.activeElement.closest('.lcard') ? document.activeElement.closest('.lcard').dataset.id : null;
  grid.textContent = '';
  if (filter !== 'finished') grid.appendChild(addCard());
  for (const e of list) grid.appendChild(card(e));
  if (!all.length && !importing) grid.appendChild(el('p', 'lempty', 'Your shelf is empty. Add a PDF magazine to start reading. It stays on this computer.'));
  if (!list.length && filter === 'finished') { const p = el('p', 'lempty', 'Magazines you finish land here. Reach the back cover, or pick “Mark as finished” on a cover.'); grid.appendChild(p); }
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
  const status = e.finished ? 'Finished' + (s.read ? ' · ' + fmtDate(s.read) : '') : s.spread ? `${Math.max(1, Math.round(e.pct * 100))}% read · ${fmtDate(s.read)}` : `Not started · ${e.n} pages`;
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
  if (importing) {
    c.classList.add('busy');
    const box = el('div', 'lcov ladd');
    if (importing.cover) box.style.backgroundImage = `url("${importing.cover}")`;
    const ov = el('div', 'limp');
    ov.appendChild(el('b', null, importing.error ? 'Couldn’t add it' : importing.phase === 'done' ? 'Added' : 'Adding…'));
    ov.appendChild(el('span', null, importing.msg || ''));
    if (!importing.error && importing.phase !== 'done') { const bar = el('div', 'lprog'); const i = el('i'); i.style.width = Math.round((importing.frac || 0) * 100) + '%'; bar.appendChild(i); ov.appendChild(bar); }
    const b = el('button', 'lbtn', importing.error || importing.phase === 'done' ? 'OK' : 'Cancel'); b.dataset.act = importing.error || importing.phase === 'done' ? 'dismiss' : 'cancel-import'; ov.appendChild(b);
    box.appendChild(ov); c.appendChild(box);
    const meta = el('div', 'lmeta'); meta.appendChild(el('b', null, importing.title || 'New magazine')); meta.appendChild(el('small', null, importing.sub || '')); c.appendChild(meta);
    return c;
  }
  const b = el('button', 'lopen'); b.dataset.act = 'add'; b.setAttribute('aria-label', 'Add a magazine (PDF)');
  const box = el('div', 'lcov ladd');
  box.innerHTML = `<div class="laddin">${svg('M12 5v14M5 12h14')}<b>Add a magazine</b><span>Drop a PDF here or click to choose one</span></div>`;
  b.appendChild(box); c.appendChild(b);
  return c;
}
function onGridClick(ev) {
  const t = ev.target.closest('button'); if (!t) return;
  if (t.dataset.open) { const id = t.dataset.open; if (id === current) close(); else switchTo(id); return; }
  if (t.dataset.more) { menuId = menuId === t.dataset.more ? null : t.dataset.more; confirmId = null; render(); return; }
  const act = t.dataset.act, id = t.dataset.id;
  if (act === 'add') { root.querySelector('#libFile').click(); return; }
  if (act === 'open') { menuId = null; if (id === current) close(); else switchTo(id); return; }
  if (act === 'start') { setState(id, { spread: 0, finished: false }); switchTo(id); return; }
  if (act === 'finish') { menuId = null; const s = stateOf(id); setState(id, { finished: true, last: s.last || 1, read: Date.now() }); return; }
  if (act === 'unfinish') { menuId = null; setState(id, { finished: false, spread: (stateOf(id).spread || 0) >= (stateOf(id).last || 1e9) ? 0 : stateOf(id).spread }); return; }
  if (act === 'remove') { menuId = null; confirmId = id; render(); return; }
  if (act === 'rename') { menuId = null; renameId = id; render(); return; }
  if (act === 'cancel') { confirmId = renameId = null; render(); return; }
  if (act === 'confirm-remove') { confirmId = null; removeMag(id); return; }
  if (act === 'cancel-import') { if (importing && importing.ctl) importing.ctl.abort(); return; }
  if (act === 'dismiss') { importing = null; render(); return; }
}
async function renameMag(id, name) {
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 120); renameId = null;
  const m = cache.mags[id]; if (!m || !name) { render(); return; }
  m.title = name; saveCache(); render();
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

// ---------- adding a magazine ----------
async function startImport(file) {
  if (importing && importing.phase !== 'done' && !importing.error) return;
  if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) { importing = { error: true, msg: 'That isn’t a PDF. Magazines need to be PDF files.', title: file.name }; render(); return; }
  const ctl = new AbortController();
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  importing = { ctl, phase: 'start', frac: 0, title: file.name.replace(/\.pdf$/i, ''), msg: 'Opening the PDF…', sub: (file.size / 1048576).toFixed(1) + ' MB' };
  filter = filter === 'finished' ? 'reading' : filter; render();
  const uploaded = [];
  try {
    const b = await withTimeout(backendReady, 16000) || Local;
    const store = b.kind === 'cloud' && !b.canUpload ? Local : b;
    const mod = await import('./pdfimport.js');
    const pages = []; const ups = []; let upDone = 0, total = 0;
    const put = blob => { const p = store.putBlob(blob).then(r => { uploaded.push(r); upDone++; tick(); return r; }); ups.push(p); return p; };
    let rendered = 0;
    const tick = () => { if (!total) return; importing.frac = (rendered * 0.6 + upDone * 0.4) / (total + 0.0001) / 1;
      importing.msg = rendered < total ? `Turning page ${rendered} of ${total} into paper` : `Saving pages, ${Math.min(upDone, total)} of ${total}`; render(); };
    const meta = await mod.convert(file, {
      signal: ctl.signal,
      onPage: async (k, blob) => {
        pages[k] = put(blob);
        if (ups.filter(Boolean).length - upDone > 6) await Promise.race(ups.slice(-6));   // keep uploads close behind
      },
      onStep: s => { total = s.total; rendered = s.done; if (s.cover) { importing.cover = URL.createObjectURL(s.cover); } tick(); },
    });
    if (ctl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
    importing.msg = 'Saving pages…'; render();
    const pageRefs = await Promise.all(pages);
    const thumbsRef = await put(meta.thumbsBlob);
    const regionsRef = await put(new Blob([JSON.stringify(meta.regions)], { type: 'application/json' }));
    let pdfRef = null;
    if (store.kind === 'local' || file.size <= 31 * 1048576) { try { pdfRef = await put(new Blob([file], { type: 'application/pdf' })); } catch (e) { pdfRef = null; } }
    if (ctl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
    const id = 'm' + uid();
    const rec = {
      id, title: meta.title, issue: `${meta.n} pages · added ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`,
      n: meta.n, h: meta.h, wpt: meta.wpt, blank: meta.blank, added: Date.now(),
      pages: pageRefs,
      thumbs: { ref: thumbsRef, cols: meta.thumbs.cols, w: meta.thumbs.w, h: meta.thumbs.h },
      regions: regionsRef, pdf: pdfRef, map: meta.map, toc: meta.toc, labels: meta.labels,
    };
    await store.saveMag(rec);
    cache.mags[id] = rec; saveCache();
    importing = { phase: 'done', title: rec.title, sub: rec.issue, cover: importing.cover, msg: 'Opening it now…', frac: 1 };
    render();
    await sleep(900);
    importing = null;
    switchTo(id);
  } catch (e) {
    const cancelled = e && e.name === 'AbortError';
    const b = backend;
    for (const r of uploaded) { try { if (r.startsWith('l:')) await Local.del('blobs', r.slice(2)); else if (b && b.dropAsset) await b.dropAsset(r); } catch (x) {} }
    if (cancelled) { importing = null; render(); return; }
    console.warn('import failed', e);
    const msg = e && e.name === 'PasswordException' ? 'This PDF is password-protected.' : e && /Invalid PDF/i.test(e.message || '') ? 'This file doesn’t look like a working PDF.' : 'Something went wrong while saving it. ' + (e && e.message ? e.message : '');
    importing = { error: true, title: importing && importing.title, msg, cover: importing && importing.cover };
    render();
  }
}

// opened from Windows with "Open with" on a PDF (installed web app)
function takeLaunchFiles() {
  if (!('launchQueue' in window)) return;
  try { launchQueue.setConsumer(async params => { const h = params.files && params.files[0]; if (!h) return; const f = await h.getFile(); open(); startImport(f); }); } catch (e) {}
}
// ---------- public ----------
window.LIB = { boot, progress, open, close, isOpen, switchTo, BUILTIN_ID, get current() { return current; } };
backendReady.then(() => { if (isOpen()) render(); sync(); });
// start: pick the magazine, then run the reader on it
boot().then(mag => {
  if (!mag) {   // nothing added yet: show the shelf
    const ld = document.getElementById('loader'); if (ld) ld.remove();
    document.body.classList.add('nomag'); build(); open(); takeLaunchFiles(); return;
  }
  window.MAG = mag;
  const s = document.createElement('script'); s.src = 'app.js'; document.body.appendChild(s);
  build(); takeLaunchFiles();
});
})();
