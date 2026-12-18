// Reading columns from a PDF page's text, for guided reading.
// A port of the offline pdftotext pass used for the first issue: text lines are grouped
// into blocks, small print / pull quotes / footers are dropped, blocks are merged into
// columns, and the columns are put in reading order (wide bands split the page into rows,
// columns inside a row go left to right). Output: [[x0,y0,x1,y1], ...] normalized to the page.

// items: pdf.js getTextContent().items; vt: viewport.transform at scale 1 (y down).
export function textLines(items, vt) {
  const segs = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const t = it.transform;
    // full transform into viewport space
    const a = vt[0] * t[0] + vt[2] * t[1], b = vt[1] * t[0] + vt[3] * t[1];
    const c = vt[0] * t[2] + vt[2] * t[3], d = vt[1] * t[2] + vt[3] * t[3];
    const e = vt[0] * t[4] + vt[2] * t[5] + vt[4], f = vt[1] * t[4] + vt[3] * t[5] + vt[5];
    if (Math.abs(b) > Math.abs(a) * 0.2) continue;         // rotated text: credits up the gutter
    const size = Math.hypot(c, d); if (!(size > 0.5)) continue;
    const sx = Math.hypot(a, b) / Math.hypot(t[0], t[1]) || 1;
    const w = (it.width || 0) * sx;
    segs.push({ x0: e, x1: e + w, base: f, size, words: it.str.trim().split(/\s+/).length, chars: it.str.length });
  }
  segs.sort((p, q) => p.base - q.base || p.x0 - q.x0);
  const lines = [];
  for (const s of segs) {
    let best = null;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 40; i--) {
      const L = lines[i];
      if (Math.abs(L.base - s.base) > 0.35 * Math.min(L.size, s.size)) continue;
      if (s.size > L.size * 1.3 || L.size > s.size * 1.3) continue;
      const gap = s.x0 - L.x1;
      if (gap > 0.9 * L.size || s.x1 < L.x0 - 0.5 * L.size) continue;
      best = L; break;
    }
    if (best) { best.x0 = Math.min(best.x0, s.x0); best.x1 = Math.max(best.x1, s.x1); best.words += s.words; best.chars += s.chars; }
    else lines.push({ ...s });
  }
  for (const L of lines) { L.y0 = L.base - L.size * 0.78; L.y1 = L.base + L.size * 0.22; }
  return lines;
}

export function textBlocks(lines) {
  const ls = lines.slice().sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
  const blocks = [];
  for (const L of ls) {
    let best = null;
    for (const B of blocks) {
      const last = B.last;
      const lead = L.y0 - last.y1;
      if (lead > 0.95 * B.size || lead < -0.35 * B.size) continue;
      if (L.size > B.size * 1.2 || B.size > L.size * 1.2) continue;
      const ov = Math.min(B.x1, L.x1) - Math.max(B.x0, L.x0), narrow = Math.min(B.x1 - B.x0, L.x1 - L.x0);
      if (ov < 0.4 * narrow && Math.abs(L.x0 - B.x0) > 2 * B.size) continue;
      if (L.x0 > B.x1 + 0.5 * B.size || L.x1 < B.x0 - 0.5 * B.size) continue;
      best = B; break;
    }
    if (best) { best.x0 = Math.min(best.x0, L.x0); best.x1 = Math.max(best.x1, L.x1); best.y1 = Math.max(best.y1, L.y1);
      best.words += L.words; best.lines++; best.sizeSum += L.size; best.size = best.sizeSum / best.lines; best.last = L; }
    else blocks.push({ x0: L.x0, y0: L.y0, x1: L.x1, y1: L.y1, words: L.words, lines: 1, size: L.size, sizeSum: L.size, last: L });
  }
  return blocks;
}

// The body text size of a document: the size that carries the most characters.
export function bodySize(allLines) {
  const h = new Map();
  for (const L of allLines) { const k = Math.round(L.size * 4) / 4; h.set(k, (h.get(k) || 0) + L.chars); }
  let best = 0, bk = 10;
  for (const [k, v] of h) if (v > best) { best = v; bk = k; }
  return bk;
}

export function columns(blocks, W, H, body) {
  const kept = [];
  for (const b of blocks) {
    const w = b.x1 - b.x0;
    if (b.size < body * 0.9) continue;                                    // captions, credits, labels
    if (b.size > body * 1.45 && b.words < 40 && b.y0 > 0.22 * H) continue; // pull quotes
    if (b.y0 > H * 0.942) continue;                                       // folio / footer
    if (w < 0.077 * W) continue;                                          // slivers
    if (b.words < 6) continue;
    kept.push([b.x0, b.y0, b.x1, b.y1, b.lines, b.words]);
  }
  const cols = [];
  for (const b of kept.sort((p, q) => p[1] - q[1])) {
    let placed = false;
    for (const c of cols) {
      const ov = Math.min(c[2], b[2]) - Math.max(c[0], b[0]), narrow = Math.min(c[2] - c[0], b[2] - b[0]);
      const wc = c[2] - c[0], wb = b[2] - b[0];
      if (ov > 0.6 * narrow && Math.abs(wc - wb) < 0.35 * Math.max(wc, wb) && b[1] - c[3] < 0.078 * H) {
        c[0] = Math.min(c[0], b[0]); c[1] = Math.min(c[1], b[1]); c[2] = Math.max(c[2], b[2]); c[3] = Math.max(c[3], b[3]); c[5] += b[5]; placed = true; break;
      }
    }
    if (!placed) cols.push(b.slice());
  }
  const good = cols.filter(c => c[5] >= 25 || (c[2] - c[0]) * (c[3] - c[1]) > 0.02 * W * H);
  const bands = good.filter(c => c[2] - c[0] > 0.55 * W).sort((p, q) => p[1] - q[1]);
  const normal = good.filter(c => c[2] - c[0] <= 0.55 * W);
  const cuts = [-1, ...bands.map(b => b[1]), 1e9], order = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    if (i > 0) order.push(bands[i - 1]);
    const row = normal.filter(c => cuts[i] <= c[1] && c[1] < cuts[i + 1]);
    row.sort((p, q) => Math.round(p[0] / (0.051 * W)) - Math.round(q[0] / (0.051 * W)) || p[1] - q[1]);
    order.push(...row);
  }
  const r4 = v => Math.round(v * 1e4) / 1e4;
  return order.map(c => [r4(Math.max(0, c[0] / W)), r4(Math.max(0, c[1] / H)), r4(Math.min(1, c[2] / W)), r4(Math.min(1, c[3] / H))]);
}
