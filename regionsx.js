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
    segs.push({ x0: e, x1: e + w, base: f, size, words: it.str.trim().split(/\s+/).length, chars: it.str.length, str: it.str });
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
    if (best) { best.x0 = Math.min(best.x0, s.x0); best.x1 = Math.max(best.x1, s.x1); best.words += s.words; best.chars += s.chars; best.parts.push(s); }
    else lines.push({ ...s, parts: [s] });
  }
  for (const L of lines) {
    L.y0 = L.base - L.size * 0.78; L.y1 = L.base + L.size * 0.22;
    // the line's text, pieces in reading order, with a space where there is a visible gap.
    // pieces keeps where each run of text sits (characters i0..i1 span x0..x1), so a word can be found exactly
    let t = '', end = -1e9; const pieces = [];
    for (const q of L.parts.sort((a, b) => a.x0 - b.x0)) {
      const str = q.str.replace(/\u00ad/g, '').replace(/\s+/g, ' ');
      if (t && q.x0 - end > 0.07 * L.size && !/\s$/.test(t) && !/^\s/.test(str)) t += ' ';
      if (/\s$/.test(t) && /^\s/.test(str)) t = t.slice(0, -1);
      const i0 = t.length; t += str; pieces.push({ i0, i1: t.length, x0: q.x0, x1: q.x1 });
      end = Math.max(end, q.x1);
    }
    const lead = t.length - t.trimStart().length;
    // a word broken over the line with a soft hyphen ("Tri-/ceratops"): the next line carries on the same word
    const lastPart = L.parts[L.parts.length - 1];
    L.hy = !!lastPart && /\u00ad\s*$/.test(lastPart.str);
    L.text = t.trim();
    L.pieces = pieces.map(p => ({ ...p, i0: Math.max(0, p.i0 - lead), i1: Math.min(L.text.length, p.i1 - lead) })).filter(p => p.i1 > p.i0);
    delete L.parts; delete L.str;
  }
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

// ---------- Contents from the text itself, for PDFs without bookmarks ----------
// pages: per reader page, { W, H, lines } (lines as from textLines, with text) or null.
const letters = t => (t.match(/\p{L}/gu) || []).length;
const norm = t => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const PAPER_WORDS = /^(abstract|introduction|background|related work|method(s|ology)?|approach|experiments?|results|discussion|conclusions?|limitations|acknowledg(e)?ments?|references|bibliography|appendix|supplementary material)$/i;
const NUM_HEAD = /^((\d{1,2})((\.\d{1,2}){0,3}))\.?\s+(\p{Lu}[^]{1,80})$/u;
const APPX_HEAD = /^([A-H])(\.\d{1,2}){0,2}\.?\s+(\p{Lu}[^]{1,80})$/u;
// join a bare section number with the heading text that follows it on the same baseline ("3.1" + "Encoder Stacks")
function joinNumbers(lines) {
  const out = [], used = new Set();
  const ls = lines.slice().sort((a, b) => a.base - b.base || a.x0 - b.x0);
  for (let i = 0; i < ls.length; i++) {
    if (used.has(i)) continue;
    const L = ls[i];
    if (/^(\d{1,2}(\.\d{1,2}){0,3}|[A-H](\.\d{1,2}){0,2})\.?$/.test(L.text)) {
      for (let j = i + 1; j < Math.min(ls.length, i + 30); j++) {
        const M = ls[j]; if (used.has(j)) continue;
        if (Math.abs(M.base - L.base) > 0.3 * L.size) { if (M.base - L.base > L.size) break; continue; }
        if (M.x0 > L.x1 - 1 && M.x0 - L.x1 < 3.2 * L.size) { out.push({ ...M, x0: L.x0, text: L.text + ' ' + M.text, words: M.words + 1, chars: M.chars + L.chars }); used.add(j); used.add(i); break; }
      }
    }
    if (!used.has(i)) out.push(L);
  }
  return out;
}
const isCaption = t => /^(figure|fig\.|table)\s*\d+\s*[:.|]/i.test(t);
export function headings(pages, body, isPaper) {
  const n = pages.length;
  // 1. per page, the biggest short line(s): a title
  const cands = [];
  pages.forEach((pg, k) => {
    if (!pg) return;
    const { W, H } = pg;
    const big = pg.lines.filter(L => L.size >= body * 1.45 && L.y0 < H * 0.94 && letters(L.text) >= 3 && L.words <= 20 && L.x1 - L.x0 > W * 0.04);
    if (!big.length) return;
    big.sort((a, b) => a.y0 - b.y0);
    const groups = [];
    for (const L of big) {
      const g = groups.find(g => Math.abs(g.size - L.size) < 0.16 * g.size && L.y0 - g.y1 < 0.75 * g.size && L.y0 >= g.y0 && Math.min(g.x1, L.x1) - Math.max(g.x0, L.x0) > -2 * g.size);
      if (g) { g.text += ' ' + L.text; g.y1 = L.y1; g.x0 = Math.min(g.x0, L.x0); g.x1 = Math.max(g.x1, L.x1); g.words += L.words; }
      else groups.push({ text: L.text, size: L.size, y0: L.y0, y1: L.y1, x0: L.x0, x1: L.x1, words: L.words });
    }
    groups.sort((a, b) => b.size - a.size || a.y0 - b.y0);
    const g = groups[0];
    const toks = g.text.trim().split(/\s+/);
    if (g.words > 16 || /^[\d\s.,:%$€£–-]+$/.test(g.text)) return;
    if (toks.length >= 3 && toks.filter(t => t.length === 1).length > toks.length * 0.6) return;   // letter-spaced labels on maps
    if (/^[“"‘']/.test(g.text.trim()) && g.words > 6) return;                                           // pull quotes
    if (/[.!]$/.test(g.text.trim()) && g.words > 7) return;                                              // a sentence: a deck or a pull quote
    if (k === n - 1 && n > 40) return;                                                                 // back cover
    cands.push({ p: k + 1, text: g.text.replace(/\s+/g, ' ').trim(), size: g.size, v: g.y0 / H });
  });
  // running heads and mastheads repeat: drop them
  const freq = new Map(); for (const c of cands) { const t = norm(c.text); freq.set(t, (freq.get(t) || 0) + 1); }
  let titles = cands.filter(c => freq.get(norm(c.text)) < 3 && c.text.length >= 3);
  if (titles.length && titles[0].p === 1) titles = titles.slice(1);   // the cover / title page
  // keep the strongest: magazines get about one entry per article, books one per chapter
  const cap = Math.max(6, Math.min(300, Math.round(n / (n > 160 ? 3 : 4))));
  if (titles.length > cap) { const keep = new Set(titles.slice().sort((a, b) => b.size - a.size).slice(0, cap)); titles = titles.filter(c => keep.has(c)); }
  const out = [];
  for (const c of titles) {
    const prev = out[out.length - 1];
    if (prev && norm(prev.text) === norm(c.text)) continue;
    // a headline set across the gutter: left half on an even page, right half on the facing page
    if (prev && prev.p % 2 === 0 && c.p === prev.p + 1 && Math.abs(prev.size - c.size) < 0.12 * c.size && Math.abs(prev.v - c.v) < 0.03) { prev.text += ' ' + c.text; continue; }
    out.push(c);
  }

  // 2. papers: numbered sections and the usual named parts, in order, plus figures and tables
  if (isPaper) {
    const secs = [], figs = [], seen = new Set();
    pages.forEach((pg, k) => {
      if (!pg) return;
      const { W, H } = pg;
      const ls = joinNumbers(pg.lines).sort((a, b) => (a.x0 > W * 0.5) - (b.x0 > W * 0.5) || a.y0 - b.y0);
      for (const L of ls) {
        const t = L.text.replace(/\s+/g, ' ').trim();
        if (L.y0 > H * 0.95 || L.y0 < H * 0.04) continue;
        if (isCaption(t) && L.size <= body * 1.15) {
          const key = t.match(/^(figure|fig\.|table)\s*(\d+)/i); const id = (key[1][0].toLowerCase() === 't' ? 'T' : 'F') + key[2];
          if (!seen.has(id)) { seen.add(id); figs.push([k + 1, t.length > 90 ? t.slice(0, 88).replace(/\s+\S*$/, '') + '…' : t, '', 1, Math.round(L.y0 / H * 1e3) / 1e3]); }
          continue;
        }
        if (L.size < body * 0.97 || L.words > 10 || /[.:;,]$/.test(t) && !/^\d/.test(t)) continue;
        let m, depth = 0, title = null;
        if ((m = NUM_HEAD.exec(t)) && letters(m[5]) >= 3 && !/\d{3,}/.test(m[5]) && +m[2] <= 20) { depth = m[3] ? m[3].split('.').length - 1 : 0; title = m[1] + '  ' + m[5].replace(/\.$/, ''); }
        else if (PAPER_WORDS.test(t.replace(/^[\dIVX]+\.?\s+/, '').replace(/[.:]$/, ''))) title = t.replace(/[.:]$/, '');
        else if (k > 2 && (m = APPX_HEAD.exec(t)) && L.size >= body * 1.05 && letters(m[3]) >= 4) { depth = m[2] ? 1 : 0; title = t; }
        if (!title) continue;
        const key = norm(title); if (seen.has(key)) continue; seen.add(key);
        secs.push([k + 1, title, '', depth, Math.round(L.y0 / H * 1e3) / 1e3]);
      }
    });
    // a run of numbered sections that skips around is probably a numbered list: keep only those in order
    const ok = [], last = [0, 0, 0, 0];
    for (const s of secs) {
      const m = /^(\d+)((\.\d+)*)/.exec(s[1]);
      if (!m) { ok.push(s); continue; }
      const parts = (m[1] + m[2]).split('.').map(Number), d = parts.length - 1;
      const prev = last[d], parentOk = d === 0 || parts.slice(0, d).every((v, i) => v === last[i]);
      if (parentOk && parts[d] >= prev && parts[d] <= prev + 2) { ok.push(s); last[d] = parts[d]; for (let i = d + 1; i < 4; i++) last[i] = 0; }
    }
    const res = [];
    if (ok.length >= 2) res.push(['', ok]);
    if (figs.length) res.push(['Figures and tables', figs.sort((a, b) => a[0] - b[0] || a[4] - b[4])]);
    if (res.length) return res;
  }
  const SMALL = /^(a|an|and|at|but|by|for|in|of|on|or|the|to|vs|with|from)$/i;
  const tidy = t => t === t.toUpperCase() && letters(t) >= 4 ? t.toLowerCase().split(' ').map((w, i) => i && SMALL.test(w) ? w : w.replace(/^(\P{L}*)(\p{L})/u, (m, a, b) => a + b.toUpperCase())).join(' ') : t;
  for (const c of out) c.text = tidy(c.text.replace(/\s+/g, ' ').trim());
  return out.length ? [['', out.map(c => [c.p, c.text.length > 90 ? c.text.slice(0, 88).replace(/\s+\S*$/, '') + '…' : c.text, '', 0, Math.round(c.v * 1e3) / 1e3])]] : [];
}

// Is it a research paper? Short, with an abstract near the start, or references near the end.
export function looksLikePaper(pages) {
  const n = pages.length; if (n > 90 || n < 2) return false;
  const txt = k => pages[k] ? pages[k].lines.map(L => L.text).join('\n') : '';
  const head = txt(0) + '\n' + txt(1);
  const abs = /(^|\n)\s*(abstract|a b s t r a c t)\b/i.test(head) || /\bAbstract[.:—–-]/.test(head);
  let refs = false; for (let k = Math.floor(n / 2); k < n; k++) if (pages[k] && pages[k].lines.some(L => /^(\d+\.?\s+)?(references|bibliography)$/i.test(L.text.trim()))) { refs = true; break; }
  const arxiv = /arXiv:\d{4}\.\d{4,5}/.test(head) || /\bdoi\b|doi\.org/i.test(head);
  return (abs && (refs || arxiv || n <= 40)) || (refs && arxiv);
}
// Title of a paper: the biggest text in the top half of the first page.
export function paperTitle(pg) {
  if (!pg) return '';
  const ls = pg.lines.filter(L => L.y0 < pg.H * 0.5 && letters(L.text) >= 3 && !/arxiv|preprint|conference|proceedings|journal|vol\.|copyright/i.test(L.text));
  if (!ls.length) return '';
  const max = Math.max(...ls.map(L => L.size));
  const top = ls.filter(L => L.size > max * 0.9).sort((a, b) => a.y0 - b.y0);
  let t = '', y1 = -1;
  for (const L of top) { if (y1 >= 0 && L.y0 - y1 > L.size * 1.2) break; t += (t ? ' ' : '') + L.text; y1 = L.y1; }
  t = t.replace(/\s+/g, ' ').trim();
  return letters(t) >= 6 ? t.slice(0, 160) : '';
}
