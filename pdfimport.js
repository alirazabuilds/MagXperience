// Turns a PDF magazine into reader pages, in the browser.
// Renders every page to an image (1600 px tall), builds the thumbnail sheet, finds the
// reading columns for guided reading, and reads the contents list and page numbers.
import { textLines, textBlocks, bodySize, columns, headings, looksLikePaper, paperTitle } from './regionsx.js';

// pdf.js comes from the npm CDN (the page may load scripts from there); a local copy is used when testing on localhost.
const CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/';
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const LIB_URL = local ? new URL('./pdfjs/pdf.min.mjs', import.meta.url).href : CDN + 'build/pdf.min.mjs';
const WORKER_URL = local ? new URL('./pdfjs/pdf.worker.min.mjs', import.meta.url).href : CDN + 'build/pdf.worker.min.mjs';
const base = local ? new URL('./pdfjs/', import.meta.url).href : CDN;
const pdfjs = await import(LIB_URL);
// Run the PDF engine in a worker made from a blob (allowed here); if that can't start, run it on the page.
const moduleWorker = src => new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), { type: 'module' });
const workerOk = await new Promise(res => {
  let w; const done = v => { clearTimeout(t); try { w && w.terminate(); } catch (e) {} res(v); };
  const t = setTimeout(() => done(false), 8000);
  try { w = moduleWorker(`import(${JSON.stringify(WORKER_URL)}).then(() => postMessage(1), () => postMessage(0));`); w.onmessage = e => done(e.data === 1); w.onerror = () => done(false); }
  catch (e) { done(false); }
});
if (workerOk && !/[?&]pdfmain\b/.test(location.search)) pdfjs.GlobalWorkerOptions.workerPort = moduleWorker(`import ${JSON.stringify(WORKER_URL)};`);
else { await import(WORKER_URL); pdfjs.GlobalWorkerOptions.workerSrc = WORKER_URL; }
const DOC_OPTS = { wasmUrl: base + 'wasm/', cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', iccUrl: base + 'iccs/', isEvalSupported: false, verbosity: 0 };

export async function openPdf(data) { const task = pdfjs.getDocument({ ...DOC_OPTS, data }); const doc = await task.promise; doc.__task = task; return doc; }
const closePdf = d => { try { return (d.__task || d).destroy(); } catch (e) {} };

export const FLIP_H = 1600, TH_W = 160, TH_COLS = 16;

function canvasBlob(c, q = 0.86) {
  return new Promise(res => c.toBlob(b => {
    if (b && b.type === 'image/webp') return res(b);
    c.toBlob(j => res(j), 'image/jpeg', 0.9);       // browsers without a WebP encoder
  }, 'image/webp', q));
}

// Render a reader page (a whole PDF page, or one half of a two-page landscape spread).
export async function renderVPage(page, half, height) {
  const vp1 = page.getViewport({ scale: 1 });
  const pw = half == null ? vp1.width : vp1.width / 2;
  const scale = height / vp1.height;
  const W = Math.round(pw * scale), H = Math.round(height);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const cx = c.getContext('2d', { alpha: false });
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, H);
  const vp = page.getViewport({ scale, offsetX: half === 1 ? -W : 0 });
  await page.render({ canvasContext: cx, canvas: c, viewport: vp, background: '#fff', intent: 'print' }).promise;   // 'print' paints without requestAnimationFrame, so it keeps going in a background tab
  return c;
}

function cleanTitle(t) {
  if (!t) return '';
  t = String(t).replace(/\s+/g, ' ').trim();
  if (t.length < 3 || /\.(indd|pdf|qxd|qxp|docx?|pub)$/i.test(t) || /^(untitled|microsoft|document\d*|layout \d+)/i.test(t) || /^[\w-]+_\d+/.test(t)) return '';
  return t.slice(0, 120);
}
export function titleFromName(name) {
  return String(name || 'Magazine').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Magazine';
}

// ---- Converting a PDF, one page at a time, so a big book can run in the background and resume ----
// Several copies of the document, each with its own engine worker, render pages side by side.
export async function openDocs(data, count) {
  const docs = [];
  const n = workerOk && !/[?&]pdfmain\b/.test(location.search) ? Math.max(1, count) : 1;
  for (let i = 0; i < n; i++) {
    const opts = { ...DOC_OPTS, data: i === n - 1 ? data : data.slice() };
    let w = null;
    if (n > 1) { w = new pdfjs.PDFWorker({ port: moduleWorker(`import ${JSON.stringify(WORKER_URL)};`) }); opts.worker = w; }
    const task = pdfjs.getDocument(opts); const doc = await task.promise; doc.__task = task; doc.__worker = w; docs.push(doc);
  }
  return docs;
}
export async function closeDocs(docs) {
  for (const d of docs) { try { await closePdf(d); } catch (e) {} try { if (d.__worker) { const p = d.__worker.port; d.__worker.destroy(); p && p.terminate && p.terminate(); } } catch (e) {} }
}
// Reader pages: landscape PDF pages are two-page spreads and become two pages; an odd count gets a blank page.
export async function planDoc(pdf) {
  const vpages = []; let aspect = 0, wpt = 0;
  for (let i = 1; i <= pdf.numPages; i++) {
    const v = (await pdf.getPage(i)).getViewport({ scale: 1 });
    const wide = v.width > v.height * 1.15;
    if (wide) vpages.push([i, 0], [i, 1]); else vpages.push([i, null]);
    if (!aspect) { aspect = wide ? v.height / (v.width / 2) : v.height / v.width; wpt = wide ? v.width / 2 : v.width; }
  }
  let blank = false;
  if (vpages.length % 2) { vpages.push(null); blank = true; }
  return { vpages, n: vpages.length, h: aspect, wpt: wpt || 585, blank, thW: TH_W, thH: Math.round(TH_W * aspect), cols: TH_COLS };
}
const r1 = v => Math.round(v * 10) / 10, r4 = v => Math.round(v * 1e4) / 1e4;
// Where a link inside the PDF points: [reader page, y from the top (0..1), x, kind]. Cached per document.
function destResolver(pdf, plan) {
  if (pdf.__res) return pdf.__res;
  const first = new Map(); plan.vpages.forEach((v, k) => { if (v && !first.has(v[0])) first.set(v[0], k + 1); });
  const cache = new Map(), vps = new Map();
  const vpOf = async i => { if (!vps.has(i)) vps.set(i, pdf.getPage(i).then(p => p.getViewport({ scale: 1 }))); return vps.get(i); };
  const res = async dest => {
    const key = typeof dest === 'string' ? dest : JSON.stringify(dest);
    if (cache.has(key)) return cache.get(key);
    const p = (async () => {
      try {
        let d = dest; if (typeof d === 'string') d = await pdf.getDestination(d); if (!Array.isArray(d) || !d.length) return null;
        const idx = typeof d[0] === 'number' ? d[0] : await pdf.getPageIndex(d[0]);
        const pi = idx + 1, vk = first.get(pi); if (!vk) return null;
        const mode = d[1] && d[1].name; let x = null, y = null;
        if (mode === 'XYZ') { x = d[2]; y = d[3]; } else if (mode === 'FitH' || mode === 'FitBH') y = d[2]; else if (mode === 'FitR') { x = d[2]; y = d[5]; }
        const vp = await vpOf(pi);
        let u = null, v = null;
        if (y != null || x != null) { const pt = vp.convertToViewportPoint(x == null ? 0 : x, y == null ? vp.viewBox[3] : y); v = y == null ? null : Math.max(0, Math.min(1, pt[1] / vp.height)); u = x == null ? null : pt[0] / vp.width; }
        let k = vk;
        if (plan.vpages[vk - 1] && plan.vpages[vk - 1][1] != null && u != null && u > 0.5) { k = vk + 1; u = u * 2 - 1; } else if (plan.vpages[vk - 1] && plan.vpages[vk - 1][1] != null && u != null) u = u * 2;
        const kind = typeof dest === 'string' ? (/^cite\.|^bib|cite/i.test(dest) ? 'cite' : /^(figure|table|subfigure|subtable)\.|fig/i.test(dest) ? 'fig' : /^(equation|eq)\.|AMS/i.test(dest) ? 'eq' : /section|chapter|appendix/i.test(dest) ? 'sec' : '') : '';
        return [k, v == null ? null : r4(v), u == null ? null : r4(u), kind];
      } catch (e) { return null; }
    })();
    cache.set(key, p); return p;
  };
  pdf.__res = res; return res;
}
// Text lines (with their words) and links of one reader page.
export async function pageData(pdf, plan, pg, half) {
  const v = pg.getViewport({ scale: 1 });
  let L = [], W = v.width, links = [];
  try {
    const tc = await pg.getTextContent();
    L = textLines(tc.items, v.transform);
    if (half != null) { W = v.width / 2; L = L.filter(l => half ? l.x0 >= W - 2 : l.x1 <= W + 2).map(l => half ? { ...l, x0: l.x0 - W, x1: l.x1 - W } : l); }
  } catch (e) {}
  try {
    const anns = await pg.getAnnotations({ intent: 'display' });
    const res = destResolver(pdf, plan);
    for (const a of anns) {
      if (a.subtype !== 'Link' || !a.rect) continue;
      const pa = v.convertToViewportPoint(a.rect[0], a.rect[1]), pb = v.convertToViewportPoint(a.rect[2], a.rect[3]);
      let [x0, y0, x1, y1] = [pa[0], pa[1], pb[0], pb[1]];
      [x0, x1] = [Math.min(x0, x1), Math.max(x0, x1)]; [y0, y1] = [Math.min(y0, y1), Math.max(y0, y1)];
      if (half != null) { const cx = (x0 + x1) / 2; if (half ? cx < W : cx >= W) continue; if (half) { x0 -= W; x1 -= W; } }
      if (x1 - x0 < 1 || y1 - y0 < 1) continue;
      const box = [r4(x0 / W), r4(y0 / v.height), r4(x1 / W), r4(y1 / v.height)];
      const url = a.url || a.unsafeUrl;
      if (url && /^(https?:|mailto:)/i.test(url)) links.push([...box, String(url).slice(0, 2000)]);
      else if (a.dest) { const t = await res(a.dest); if (t) links.push([...box, ...t]); }
      if (links.length > 600) break;
    }
  } catch (e) { console.warn('links', e); }
  return [r1(W), r1(v.height), L.map(l => [r1(l.x0), r1(l.x1), r1(l.base), r1(l.size), l.words, l.chars, r1(l.y0), r1(l.y1), l.text || '']), links];
}
export async function renderOne(pdf, plan, k) {
  const vpg = plan.vpages[k];
  const flipW = Math.round(FLIP_H / plan.h);
  let c, lines = null;
  if (!vpg) { c = document.createElement('canvas'); c.width = flipW; c.height = FLIP_H; const x = c.getContext('2d'); x.fillStyle = '#f6f4ef'; x.fillRect(0, 0, flipW, FLIP_H); }
  else {
    const [pi, half] = vpg; const pg = await pdf.getPage(pi);
    c = await renderVPage(pg, half, FLIP_H);
    try { lines = await pageData(pdf, plan, pg, half); } catch (e) { lines = null; }
    pg.cleanup();
  }
  const t = document.createElement('canvas'); t.width = plan.thW; t.height = plan.thH;
  const tx = t.getContext('2d'); tx.imageSmoothingQuality = 'high'; tx.drawImage(c, 0, 0, plan.thW, plan.thH);
  const [blob, thumb] = await Promise.all([canvasBlob(c), canvasBlob(t, 0.8)]);
  c.width = c.height = 0;
  return { blob, thumb, lines };
}
export async function makeSprite(plan, thumbs) {
  const rows = Math.ceil(plan.n / plan.cols);
  const sheet = document.createElement('canvas'); sheet.width = plan.cols * plan.thW; sheet.height = rows * plan.thH;
  const sx = sheet.getContext('2d'); sx.fillStyle = '#f3f1ec'; sx.fillRect(0, 0, sheet.width, sheet.height);
  for (let k = 0; k < plan.n; k++) {
    const b = thumbs[k]; if (!b) continue;
    try { const bm = await createImageBitmap(b); sx.drawImage(bm, (k % plan.cols) * plan.thW, Math.floor(k / plan.cols) * plan.thH, plan.thW, plan.thH); bm.close && bm.close(); } catch (e) {}
  }
  return canvasBlob(sheet, 0.82);
}
const unpack = x => x ? { W: x[0], H: x[1], lines: x[2].map(a => ({ x0: a[0], x1: a[1], base: a[2], size: a[3], words: a[4], chars: a[5], y0: a[6], y1: a[7], text: a[8] || '' })) } : null;
export function regionsFrom(linesArr) {
  const per = linesArr.map(unpack);
  const all = []; for (const x of per) if (x) all.push(...x.lines);
  const body = bodySize(all), regions = {};
  per.forEach((x, k) => { if (!x) return; const c = columns(textBlocks(x.lines), x.W, x.H, body); if (c.length) regions[k + 1] = c; });
  return regions;
}
// What the text says about the document: is it a paper, its title, a contents list built from headings,
// and the links on each page (with a small box around what each internal link points at, for previews).
export function navFrom(linesArr) {
  const per = linesArr.map(unpack);
  const all = []; for (const x of per) if (x) all.push(...x.lines);
  const body = bodySize(all);
  const paper = looksLikePaper(per);
  const toc = headings(per, body, paper);
  const title = paper ? paperTitle(per[0]) : '';
  const links = {};
  linesArr.forEach((x, k) => {
    if (!x || !x[3] || !x[3].length) return;
    links[k + 1] = x[3].map(l => {
      if (typeof l[4] === 'string') return l;
      const [, , , , tp, tv, tu, kind] = l; const pg = per[tp - 1];
      return [l[0], l[1], l[2], l[3], tp, tv, tu, kind, pg && tv != null ? targetBox(pg, tv, tu, kind, body) : null];
    });
  });
  // a looser test, for PDFs added on the Papers shelf
  const txt = per.filter(Boolean).map(x => x.lines.map(L => L.text).join(' ')).join(' ');
  const paperish = paper || (/\babstract\b/i.test(txt) && /\b(references|bibliography)\b/i.test(txt));
  return { paper, paperish, title, toc, links, body };
}
// The area a link lands on: the reference entry, the figure and its caption, the heading and its first lines.
function targetBox(pg, tv, tu, kind, body) {
  const { W, H } = pg, y = tv * H;
  // two columns: plenty of long lines that start right of the middle, few that run across it
  const txt = pg.lines.filter(L => L.size > body * 0.6);
  const right = txt.filter(L => L.x0 > W * 0.48 && L.x1 - L.x0 > W * 0.25).length, cross = txt.filter(L => L.x0 < W * 0.45 && L.x1 > W * 0.55).length;
  const two = right > 8 && cross < right * 0.5;
  let x0 = 0.06 * W, x1 = 0.94 * W;
  if (two && tu != null) { if (tu * W < W * 0.5) { x1 = W * 0.505; } else { x0 = W * 0.495; } }
  const col = pg.lines.filter(L => L.x0 >= x0 - 4 && L.x1 <= x1 + 4 && L.y1 > y - 2).sort((a, b) => a.y0 - b.y0);
  let ys = y - 0.004 * H, ye;
  if (kind === 'fig') {
    const cap = col.find(L => isCap(L.text) && L.y0 >= y - 0.02 * H && L.y0 < y + 0.6 * H);
    ye = cap ? Math.min(H, cap.y1 + 2.4 * cap.size) : y + 0.32 * H;
    if (cap && cap.y0 < y + 0.03 * H) { const above = y - 0.32 * H; ys = Math.max(0, above); ye = cap.y1 + 2.4 * cap.size; }
  } else if (kind === 'cite') {
    // the reference entry: it starts at (or just under) the target, often with "[12]"; it ends at the next entry
    const entry = t => /^\[[\w+.\- ]{1,12}\]|^\d{1,3}\.\s/.test(t);
    const start = col.find(L => L.y0 >= y - 0.35 * L.size && L.y0 < y + 2.5 * L.size && entry(L.text)) || col.find(L => L.y0 >= y - 0.35 * L.size);
    ye = y + 0.05 * H;
    if (start) {
      ys = start.y0 - 0.3 * start.size; let prev = start, n = 1; ye = start.y1 + 0.2 * start.size;
      for (const L of col) {
        if (L.y0 <= start.y0 + 0.1) continue;
        if (L.y0 - prev.y1 > 0.5 * prev.size || entry(L.text) || n >= 7) break;
        ye = L.y1 + 0.2 * L.size; prev = L; n++;
      }
    }
  } else {
    // a block of lines from the target down to the first blank gap
    let prev = null, n = 0; ye = y + 0.06 * H;
    for (const L of col) {
      if (L.y0 < y - 0.6 * L.size) continue;
      if (prev && L.y0 - prev.y1 > 1.2 * prev.size && n >= 4) break;
      ye = L.y1 + 0.2 * L.size; prev = L; n++; if (n >= 9) break;
    }
  }
  if (ye - ys < 0.025 * H) ye = ys + 0.06 * H;
  // tighten left/right to the text that is there
  const inside = col.filter(L => L.y0 >= ys - 1 && L.y1 <= ye + 1);
  if (inside.length && kind !== 'fig') { x0 = Math.max(0, Math.min(...inside.map(L => L.x0)) - 4); x1 = Math.min(W, Math.max(...inside.map(L => L.x1)) + 4); }
  return [r4(x0 / W), r4(Math.max(0, ys) / H), r4(x1 / W), r4(Math.min(H, ye) / H)];
}
const isCap = t => /^(figure|fig\.|table)\s*\d+\s*[:.|]/i.test(t);
// Text and links only (no pictures): used to give magazines added before this existed a contents list and links.
export async function enrich(data, map) {
  const pdf = await openPdf(data);
  try {
    const plan = { vpages: map.map(v => v ? [v[0], v[1] == null ? null : v[1]] : null) };
    const out = [];
    for (let k = 0; k < plan.vpages.length; k++) {
      const vp = plan.vpages[k]; if (!vp) { out.push(null); continue; }
      const pg = await pdf.getPage(vp[0]); out.push(await pageData(pdf, plan, pg, vp[1])); pg.cleanup();
      if (k % 8 === 7) await new Promise(r => setTimeout(r, 0));
    }
    let outline = [], outlineFlat = [];
    try { const di = await docInfo(pdf, { vpages: plan.vpages }, ''); outline = di.toc; outlineFlat = di.flat; } catch (e) {}
    let meta = '';
    try { const md = await pdf.getMetadata(); meta = cleanTitle(md.metadata && md.metadata.get && md.metadata.get('dc:title')) || cleanTitle(md.info && md.info.Title); } catch (e) {}
    return { ...navFrom(out), outline, outlineFlat, metaTitle: meta };
  } finally { closePdf(pdf); }
}
// Title, contents (from the PDF's bookmarks) and printed page numbers.
export async function docInfo(pdf, plan, fileName) {
  const vpages = plan.vpages;
  let labels = null;
  try { const pl = await pdf.getPageLabels(); if (pl && vpages.every(v => !v || v[1] == null)) labels = vpages.map(v => v ? (pl[v[0] - 1] || '') : ''); } catch (e) {}
  const firstVPage = new Map(); vpages.forEach((v, k) => { if (v && !firstVPage.has(v[0])) firstVPage.set(v[0], k + 1); });
  const toc = [], flat = [];
  try {
    const outline = await pdf.getOutline();
    const res = destResolver(pdf, plan);
    const posOf = async it => { try { if (!it.dest) return null; const t = await res(it.dest); return t ? [t[0], t[1]] : null; } catch (e) { return null; } };
    if (outline && outline.length) {
      let loose = [];
      for (const it of outline.slice(0, 300)) {
        const pos = await posOf(it), p = pos && pos[0], kids = [];
        if (p) flat.push([p, cleanTitle(it.title) || 'Untitled', '', 0, pos[1]]);
        for (const ch of (it.items || []).slice(0, 150)) {
          const q = await posOf(ch); if (!q) continue;
          kids.push([q[0], cleanTitle(ch.title) || 'Untitled', '', 1, q[1]]); flat.push(kids[kids.length - 1]);
          for (const g of (ch.items || []).slice(0, 60)) { const r = await posOf(g); if (r) flat.push([r[0], cleanTitle(g.title) || 'Untitled', '', 2, r[1]]); }
        }
        if (kids.length) { if (loose.length) { toc.push(['', loose]); loose = []; } toc.push([cleanTitle(it.title) || '', p && !kids.some(k => k[0] === p) ? [[p, cleanTitle(it.title) || 'Start', '', 0, pos[1]], ...kids] : kids]); }
        else if (p) loose.push([p, cleanTitle(it.title) || 'Untitled', '', 0, pos[1]]);
      }
      if (loose.length) toc.push(['', loose]);
    }
  } catch (e) {}
  let title = '';
  try { const md = await pdf.getMetadata(); title = cleanTitle(md.metadata && md.metadata.get && md.metadata.get('dc:title')) || cleanTitle(md.info && md.info.Title); } catch (e) {}
  return { title: title || titleFromName(fileName), metaTitle: title, toc, flat, labels, map: vpages.map(v => v ? [v[0], v[1]] : null) };
}

// Sharp pages for zoom, straight from the stored PDF.
let zoomDoc = null, zoomKey = null;
function zoomPdf(getData, key) {
  if (zoomKey !== key) { if (zoomDoc) zoomDoc.then(closePdf, () => {}); zoomKey = key; zoomDoc = getData().then(d => openPdf(d)); }
  return zoomDoc;
}
// The text lines of one reader page, for read-aloud: [{x0,y0,x1,y1,size,text}] in points, plus the page size.
export async function pageText(getData, key, vpg) {
  const pdf = await zoomPdf(getData, key); const pg = await pdf.getPage(vpg[0]);
  const v = pg.getViewport({ scale: 1 }); let W = v.width;
  const tc = await pg.getTextContent();
  let L = textLines(tc.items, v.transform);
  const half = vpg[1];
  if (half != null) { W = v.width / 2; L = L.filter(l => half ? l.x0 >= W - 2 : l.x1 <= W + 2).map(l => half ? { ...l, x0: l.x0 - W, x1: l.x1 - W, pieces: (l.pieces || []).map(p => ({ ...p, x0: p.x0 - W, x1: p.x1 - W })) } : l); }
  pg.cleanup();
  return { W, H: v.height, lines: L.map(l => ({ x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1, size: l.size, text: l.text || '', pieces: l.pieces || null, hy: !!l.hy })) };
}
export async function renderZoom(getData, key, vpg, height) {
  const pdf = await zoomPdf(getData, key); const pg = await pdf.getPage(vpg[0]);
  const c = await renderVPage(pg, vpg[1], height); pg.cleanup();
  return c;
}
