// Turns a PDF magazine into reader pages, in the browser.
// Renders every page to an image (1600 px tall), builds the thumbnail sheet, finds the
// reading columns for guided reading, and reads the contents list and page numbers.
import { textLines, textBlocks, bodySize, columns } from './regionsx.js';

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
const r1 = v => Math.round(v * 10) / 10;
export async function renderOne(pdf, plan, k) {
  const vpg = plan.vpages[k];
  const flipW = Math.round(FLIP_H / plan.h);
  let c, lines = null;
  if (!vpg) { c = document.createElement('canvas'); c.width = flipW; c.height = FLIP_H; const x = c.getContext('2d'); x.fillStyle = '#f6f4ef'; x.fillRect(0, 0, flipW, FLIP_H); }
  else {
    const [pi, half] = vpg; const pg = await pdf.getPage(pi);
    c = await renderVPage(pg, half, FLIP_H);
    try {
      const v = pg.getViewport({ scale: 1 }); const tc = await pg.getTextContent();
      let L = textLines(tc.items, v.transform), W = v.width;
      if (half != null) { W = v.width / 2; L = L.filter(l => half ? l.x0 >= W - 2 : l.x1 <= W + 2).map(l => half ? { ...l, x0: l.x0 - W, x1: l.x1 - W } : l); }
      lines = [r1(W), r1(v.height), L.map(l => [r1(l.x0), r1(l.x1), r1(l.base), r1(l.size), l.words, l.chars, r1(l.y0), r1(l.y1)])];
    } catch (e) { lines = null; }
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
export function regionsFrom(linesArr) {
  const per = linesArr.map(x => x ? [x[2].map(a => ({ x0: a[0], x1: a[1], base: a[2], size: a[3], words: a[4], chars: a[5], y0: a[6], y1: a[7] })), x[0], x[1]] : null);
  const all = []; for (const x of per) if (x) all.push(...x[0]);
  const body = bodySize(all), regions = {};
  per.forEach((x, k) => { if (!x) return; const c = columns(textBlocks(x[0]), x[1], x[2], body); if (c.length) regions[k + 1] = c; });
  return regions;
}
// Title, contents (from the PDF's bookmarks) and printed page numbers.
export async function docInfo(pdf, plan, fileName) {
  const vpages = plan.vpages;
  let labels = null;
  try { const pl = await pdf.getPageLabels(); if (pl && vpages.every(v => !v || v[1] == null)) labels = vpages.map(v => v ? (pl[v[0] - 1] || '') : ''); } catch (e) {}
  const firstVPage = new Map(); vpages.forEach((v, k) => { if (v && !firstVPage.has(v[0])) firstVPage.set(v[0], k + 1); });
  const toc = [];
  try {
    const outline = await pdf.getOutline();
    const pageOf = async it => {
      try { let d = it.dest; if (typeof d === 'string') d = await pdf.getDestination(d); if (!Array.isArray(d)) return null;
        const idx = typeof d[0] === 'number' ? d[0] : await pdf.getPageIndex(d[0]); return firstVPage.get(idx + 1) || null; } catch (e) { return null; }
    };
    if (outline && outline.length) {
      let loose = [];
      for (const it of outline.slice(0, 300)) {
        const p = await pageOf(it), kids = [];
        for (const ch of (it.items || []).slice(0, 150)) { const q = await pageOf(ch); if (q) kids.push([q, cleanTitle(ch.title) || 'Untitled', '']); }
        if (kids.length) { if (loose.length) { toc.push(['', loose]); loose = []; } toc.push([cleanTitle(it.title) || '', p && !kids.some(k => k[0] === p) ? [[p, cleanTitle(it.title) || 'Start', ''], ...kids] : kids]); }
        else if (p) loose.push([p, cleanTitle(it.title) || 'Untitled', '']);
      }
      if (loose.length) toc.push(['', loose]);
    }
  } catch (e) {}
  let title = '';
  try { const md = await pdf.getMetadata(); title = cleanTitle(md.metadata && md.metadata.get && md.metadata.get('dc:title')) || cleanTitle(md.info && md.info.Title); } catch (e) {}
  return { title: title || titleFromName(fileName), toc, labels, map: vpages.map(v => v ? [v[0], v[1]] : null) };
}

// Sharp pages for zoom, straight from the stored PDF.
let zoomDoc = null, zoomKey = null;
export async function renderZoom(getData, key, vpg, height) {
  if (zoomKey !== key) { if (zoomDoc) zoomDoc.then(closePdf, () => {}); zoomKey = key; zoomDoc = getData().then(d => openPdf(d)); }
  const pdf = await zoomDoc; const pg = await pdf.getPage(vpg[0]);
  const c = await renderVPage(pg, vpg[1], height); pg.cleanup();
  return c;
}
