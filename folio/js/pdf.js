// PDF.js loading and helpers. PDF.js is only fetched when a book is added or
// opened, so the library itself starts fast.

import { canvasToBlob } from './util.js';

// Where PDF.js comes from. The self-hosted app ships its own copy (works
// offline); the claude.ai build loads the same version from jsDelivr, which
// that host allows for scripts.
/* global __FOLIO_PDFJS_CDN__ */
const USE_CDN = typeof __FOLIO_PDFJS_CDN__ !== 'undefined' && __FOLIO_PDFJS_CDN__;
const LOCAL = new URL('vendor/pdfjs/', document.baseURI).href;
const JSD = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/';
const SRC = USE_CDN
  ? { lib: JSD + 'build/pdf.min.js', worker: JSD + 'build/pdf.worker.min.js', viewer: JSD + 'web/pdf_viewer.js', cmaps: null, fonts: null }
  : { lib: LOCAL + 'pdf.min.js', worker: LOCAL + 'pdf.worker.min.js', viewer: LOCAL + 'pdf_viewer.min.js', cmaps: LOCAL + 'cmaps/', fonts: LOCAL + 'standard_fonts/' };
const RANGE_THRESHOLD = 48 * 1024 * 1024; // stream very large files in slices

let loading = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = false;
    s.crossOrigin = 'anonymous';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the PDF engine. Check your connection and try again.'));
    document.head.append(s);
  });
}

export function ensurePdfjs() {
  if (globalThis.pdfjsLib && globalThis.pdfjsViewer) return Promise.resolve(globalThis.pdfjsLib);
  loading ||= (async () => {
    if (!globalThis.pdfjsLib) await loadScript(SRC.lib);
    globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = SRC.worker;
    if (!globalThis.pdfjsViewer) await loadScript(SRC.viewer);
    return globalThis.pdfjsLib;
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

export function docParams(extra = {}) {
  return {
    ...(SRC.cmaps ? { cMapUrl: SRC.cmaps, cMapPacked: true } : {}),
    ...(SRC.fonts ? { standardFontDataUrl: SRC.fonts } : {}),
    // Never let a document run code (CVE-2024-4367 hardening).
    isEvalSupported: false,
    enableXfa: false,
    ...extra,
  };
}

function rangeTransport(lib, blob) {
  class BlobRange extends lib.PDFDataRangeTransport {
    requestDataRange(begin, end) {
      blob.slice(begin, end).arrayBuffer()
        .then((buf) => this.onDataRange(begin, new Uint8Array(buf)))
        .catch((e) => console.error('range read failed', e));
    }
  }
  return new BlobRange(blob.size, null);
}

/**
 * Open a PDF Blob. `askPassword(isRetry)` resolves to a password or null.
 * Resolves { doc, password }. Rejects with code 'cancelled' | 'password' | 'invalid'.
 */
export async function openPdf(blob, { password = null, askPassword = null, rangeThreshold = RANGE_THRESHOLD } = {}) {
  const lib = await ensurePdfjs();
  const params = blob.size > rangeThreshold
    ? docParams({ range: rangeTransport(lib, blob), length: blob.size, disableAutoFetch: true, disableStream: true })
    : docParams({ data: new Uint8Array(await blob.arrayBuffer()) });
  if (password) params.password = password;
  const task = lib.getDocument(params);
  let used = password;
  let cancelled = false;
  task.onPassword = async (update, reason) => {
    const retry = reason === lib.PasswordResponses.INCORRECT_PASSWORD;
    const pw = askPassword ? await askPassword(retry) : null;
    if (pw == null) { cancelled = true; task.destroy(); return; }
    used = pw;
    update(pw);
  };
  try {
    const doc = await task.promise;
    return { doc, password: used };
  } catch (e) {
    if (cancelled) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
    if (e?.name === 'PasswordException') throw Object.assign(new Error('This PDF needs a password.'), { code: 'password' });
    if (e?.name === 'InvalidPDFException') throw Object.assign(new Error('This file isn’t a readable PDF.'), { code: 'invalid' });
    throw e;
  }
}

export async function readMeta(doc) {
  let info = {};
  let md = null;
  try {
    const m = await doc.getMetadata();
    info = m?.info || {};
    md = m?.metadata || null;
  } catch { /* no metadata */ }
  const pick = (k) => { try { return md?.get?.(k) || null; } catch { return null; } };
  const creator = pick('dc:creator');
  const str = (v) => (v == null ? '' : Array.isArray(v) ? v.join(', ') : String(v)).replace(/\s+/g, ' ').trim();
  return {
    title: str(info.Title) || str(pick('dc:title')),
    author: str(info.Author) || str(creator),
    subject: str(info.Subject),
    pages: doc.numPages,
    fingerprint: doc.fingerprints?.[0] || null,
  };
}

/** Render one page to a canvas whose CSS pixel width is `width`. */
export async function renderPageCanvas(doc, pageNumber, { width = 480, maxHeight = 2400, rotation = 0 } = {}) {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  let scale = width / base.width;
  if (base.height * scale > maxHeight) scale = maxHeight / base.height;
  const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const task = page.render({ canvasContext: ctx, viewport });
  await task.promise;
  page.cleanup();
  return canvas;
}

export async function renderPageBlob(doc, pageNumber, opts = {}) {
  const canvas = await renderPageCanvas(doc, pageNumber, opts);
  return canvasToBlob(canvas, opts.type || 'image/jpeg', opts.quality ?? 0.86);
}

/** Flat outline with resolved page numbers: [{ title, page, level, dest, url }] */
export async function getOutline(doc) {
  const outline = await doc.getOutline().catch(() => null);
  if (!outline?.length) return [];
  const flat = [];
  const resolve = async (dest) => {
    try {
      let d = dest;
      if (typeof d === 'string') d = await doc.getDestination(d);
      if (!Array.isArray(d) || d[0] == null) return null;
      const ref = d[0];
      if (typeof ref === 'object') return (await doc.getPageIndex(ref)) + 1;
      if (Number.isInteger(ref)) return ref + 1;
    } catch { /* unresolved */ }
    return null;
  };
  const walk = async (items, level) => {
    for (const it of items) {
      if (flat.length > 3000) return;
      flat.push({ title: (it.title || '').trim() || 'Untitled section', dest: it.dest, url: it.url || null, level, page: await resolve(it.dest) });
      if (it.items?.length) await walk(it.items, level + 1);
    }
  };
  await walk(outline, 0);
  return flat;
}

// ---- text ----------------------------------------------------------------------

const textCache = new WeakMap();
const paraCache = new WeakMap();

export function getPageText(doc, pageNumber) {
  let m = textCache.get(doc);
  if (!m) { m = new Map(); textCache.set(doc, m); }
  if (!m.has(pageNumber)) {
    m.set(pageNumber, doc.getPage(pageNumber).then(async (page) => {
      const tc = await page.getTextContent();
      return { items: tc.items, styles: tc.styles || {}, view: page.view, rotate: page.rotate || 0 };
    }).catch(() => ({ items: [], styles: {}, view: [0, 0, 612, 792], rotate: 0 })));
  }
  return m.get(pageNumber);
}

export function itemsToPlainText(items) {
  let s = '';
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    s += it.str;
    if (it.hasEOL) s += '\n';
  }
  return s;
}

export async function pagePlainText(doc, pageNumber) {
  const { items } = await getPageText(doc, pageNumber);
  return itemsToPlainText(items).replace(/-\n(?=[a-z])/g, '').replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Rebuild readable paragraphs from positioned text. Returns
 * [{ type: 'h' | 'p', text, top, i0, i1 }]: `top` is the PDF y of the
 * paragraph's first line and i0..i1 the text items it came from. Works for
 * ordinary text PDFs; scanned pages have no text and return [].
 */
export function buildParagraphs(items, view) {
  const lines = [];
  let cur = null;
  items.forEach((it, idx) => {
    if (typeof it.str !== 'string') return;
    const [a, b, c, d, x, y] = it.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || it.height || 10;
    if (it.str.trim()) {
      if (!cur) cur = { text: '', x, y, size, endX: x, i0: idx, i1: idx };
      cur.text += it.str;
      cur.size = Math.max(cur.size, size);
      cur.endX = Math.max(cur.endX, x + (it.width || 0));
      cur.i1 = idx;
    } else if (cur && it.str) {
      cur.text += it.str;
    }
    if (it.hasEOL && cur) { lines.push(cur); cur = null; }
  });
  if (cur) lines.push(cur);
  const clean = lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  if (!clean.length) return [];

  const median = (arr) => { const s = [...arr].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const body = median(clean.map((l) => l.size)) || 10;
  const gaps = [];
  for (let i = 1; i < clean.length; i++) {
    const g = clean[i - 1].y - clean[i].y;
    if (g > 0 && g < body * 3) gaps.push(g);
  }
  const lineGap = median(gaps) || body * 1.3;
  const xs = clean.map((l) => l.x).sort((p, q) => p - q);
  const left = xs[Math.floor(xs.length * 0.15)] ?? xs[0];
  const ends = clean.map((l) => l.endX).sort((p, q) => p - q);
  const right = ends[Math.floor(ends.length * 0.85)] ?? ends[ends.length - 1];
  const [, y0, , y1] = view || [0, 0, 612, 792];
  const h = Math.abs(y1 - y0) || 792;
  const bottom = Math.min(y0, y1);

  const paras = [];
  let p = null;
  for (let i = 0; i < clean.length; i++) {
    const L = clean[i];
    const prev = clean[i - 1];
    const inMargin = L.y > bottom + h * 0.95 || L.y < bottom + h * 0.05;
    if (inMargin && L.text.length < 60) continue; // running heads and page numbers
    if (/^\d{1,4}$/.test(L.text) && (i === 0 || i === clean.length - 1)) continue;
    const heading = L.size > body * 1.22 && L.text.length < 140;
    let brk = !p;
    if (p && prev) {
      const gap = prev.y - L.y;
      if (gap > lineGap * 1.55 || gap < -body) brk = true;
      if (L.x - left > body * 0.8 && Math.abs(prev.x - left) < body * 0.6 && !heading) brk = true;
      if (prev.endX < right - body * 5 && /[.!?:"”’)]$/.test(prev.text)) brk = true;
      if (heading !== (p.type === 'h')) brk = true;
    }
    if (brk) { p = { type: heading ? 'h' : 'p', text: '', top: L.y + L.size, i0: L.i0, i1: L.i1 }; paras.push(p); }
    p.i1 = L.i1;
    if (!p.text) p.text = L.text;
    else if (/[A-Za-z]-$/.test(p.text) && /^[a-z]/.test(L.text)) p.text = p.text.slice(0, -1) + L.text;
    else p.text += ' ' + L.text;
  }
  return paras.filter((x) => x.text.trim());
}

export function pageParagraphs(doc, pageNumber) {
  let m = paraCache.get(doc);
  if (!m) { m = new Map(); paraCache.set(doc, m); }
  if (!m.has(pageNumber)) {
    m.set(pageNumber, getPageText(doc, pageNumber).then(({ items, view }) => buildParagraphs(items, view)));
  }
  return m.get(pageNumber);
}

// ---- from paragraph text back to the page ------------------------------------------

// Which text item and character each character of a paragraph came from.
function alignParagraph(para, items) {
  if (para._map) return para._map;
  const map = new Array(para.text.length).fill(null);
  let it = para.i0;
  let ci = 0;
  for (let k = 0; k < para.text.length; k++) {
    const ch = para.text[k];
    if (/\s/.test(ch)) continue;
    while (it <= para.i1) {
      const str = items[it]?.str || '';
      if (ci >= str.length) { it++; ci = 0; continue; }
      if (str[ci] === ch) { map[k] = [it, ci]; ci++; break; }
      ci++; // spaces, soft hyphens and hyphens removed when lines were joined
    }
  }
  Object.defineProperty(para, '_map', { value: map });
  return map;
}

let measureCtx = null;
function widthFraction(str, n, family) {
  if (n <= 0) return 0;
  if (n >= str.length) return 1;
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = `100px ${family || 'serif'}`;
  const all = measureCtx.measureText(str).width;
  return all > 0 ? measureCtx.measureText(str.slice(0, n)).width / all : n / str.length;
}

function rotateFrac([x, y, w, h], rot) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [1 - y - h, x, h, w];
    case 180: return [1 - x - w, 1 - y - h, w, h];
    case 270: return [y, 1 - x - w, h, w];
    default: return [x, y, w, h];
  }
}

/**
 * Rectangles (fractions of the page as displayed) covering characters
 * start..end of a paragraph: [[page, x, y, w, h], ...], one per text piece.
 */
export function paragraphRects(textData, page, para, start, end) {
  const { items, styles, view, rotate } = textData;
  const map = alignParagraph(para, items);
  const spans = new Map();
  for (let k = Math.max(0, start); k < Math.min(end, map.length); k++) {
    const m = map[k];
    if (!m) continue;
    const cur = spans.get(m[0]);
    if (!cur) spans.set(m[0], [m[1], m[1]]);
    else { cur[0] = Math.min(cur[0], m[1]); cur[1] = Math.max(cur[1], m[1]); }
  }
  const [vx0, vy0, vx1, vy1] = view;
  const W = vx1 - vx0 || 1;
  const H = vy1 - vy0 || 1;
  const out = [];
  for (const [idx, [a, b]] of spans) {
    const it = items[idx];
    const [ta, tb, tc, td, x, y] = it.transform;
    if (Math.abs(tb) > 0.01 || Math.abs(tc) > 0.01 || !it.str) continue; // rotated text
    const size = Math.abs(td) || it.height || Math.abs(ta) || 10;
    const family = styles?.[it.fontName]?.fontFamily;
    const x0 = x + (it.width || 0) * widthFraction(it.str, a, family);
    const x1 = x + (it.width || 0) * widthFraction(it.str, b + 1, family);
    const top = y + size * 0.9;
    const bot = y - size * 0.24;
    const r = rotateFrac([(x0 - vx0) / W, (vy1 - top) / H, (x1 - x0) / W, (top - bot) / H], rotate || 0);
    if (r[2] > 0 && r[3] > 0) out.push([page, ...r]);
  }
  return out;
}
