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

// ---- right-to-left text fix --------------------------------------------------------
// PDF.js 3.11 reads a line of text in the order its glyphs are drawn (left to right),
// then reverses Arabic and Hebrew runs letter by letter to get reading order. A ligature
// glyph stands for several letters (لا, لأ, في, لى …) that the PDF already lists in
// reading order, so the reversal turns them backwards: في becomes يف and الأصل becomes
// األصل, in flowing text, search, read aloud and text selection alike. The worker is
// started with this function run on each glyph first: it reverses such letters ahead of
// time and turns shaped Arabic letter forms into plain letters (for search and reading).
// It runs inside the worker as source text, so it can't use anything from this module.
function folioGlyph(s) {
  if (typeof s !== 'string' || !s) return s;
  const re = folioGlyph.re || (folioGlyph.re = {
    forms: /[\uFB1D-\uFDFF\uFE70-\uFEFC]/,
    rtl: /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/,
    spacedMarks: /^\s+([\u064B-\u065F\u0670]+)$/,
  });
  if (re.forms.test(s)) {
    const plain = s.normalize('NFKC');
    const m = re.spacedMarks.exec(plain);
    // A vowel mark in its standalone form (ﹼ ﹸ ﹰ …) takes up room like a letter and
    // would split its word: it becomes the mark itself, which sits on its letter.
    if (m) s = m[1];
    else if (!/^\s|\s$/.test(plain)) s = plain;
  }
  if (s.length > 1 && re.rtl.test(s[0]) && re.rtl.test(s[s.length - 1])) s = [...s].reverse().join('');
  return s;
}

// PDF.js adds a zero-width vowel mark to the text before it without looking where it is
// drawn: a mark is meant to sit on the letter just drawn. Some PDFs draw a mark before
// its letter, and when that letter starts a new line the mark landed on the line above.
// This tells the worker when a mark is drawn on another baseline (another line).
function folioMarkOffLine(t, prev) {
  if (!prev || t[1] || t[2]) return false; // rotated text: leave it to PDF.js
  return Math.abs(t[5] - prev[5]) > (Math.abs(t[3]) || 1) * 0.9;
}

// Many PDFs draw a vowel mark just before its letter, nudged forward to sit over it, then
// step back to draw the letter. PDF.js takes that nudge for the gap between two words
// unless the mark is a plain combining character, so سخّرت came out as "سخ رت". When the
// glyph after a mark starts right where the text before the mark ended, the mark didn't
// separate anything: the space it brought is dropped and measuring goes on from there.
function folioCmp(glyph, dim, item, cur, cmp) {
  const u = glyph ? glyph.unicode : '';
  const markLike = typeof u === 'string' && (u === '' || u === '\u0000'
    || /^[\uFE70\uFE72\uFE74\uFE76\uFE78\uFE7A\uFE7C\uFE7E]$/.test(u) || (!dim && !/^\s*$/.test(u)));
  const m = item.folioMark || null;
  if (!markLike) {
    item.folioMark = null;
    if (m) {
      const t = cur();
      const p = m.prev;
      const tol = (Math.abs(t[3]) || 10) * 0.12;
      if (!t[1] && !t[2] && Math.abs(t[5] - p[5]) < tol * 3) {
        const gap = t[4] - p[4]; // from the text before the mark to this glyph
        const drop = (keep) => {
          for (let k = m.spaces.length - 1; k >= keep; k--) if (item.str[m.spaces[k]] === ' ') item.str.splice(m.spaces[k], 1);
        };
        if (Math.abs(gap) < tol) {
          // no gap at all: the mark sat inside a word
          drop(0);
          item.prevTransform = p;
          item.width = m.width;
        } else if (gap > 0 && m.spaces.length) {
          // a real gap (a mark on the first letter drawn of a word): one space, the gap's width
          drop(1);
          item.prevTransform = t;
          item.width = m.width + gap / (item.textAdvanceScale || 1);
        } else {
          item.prevTransform = p;
          item.width = m.width;
        }
      }
    }
    return cmp();
  }
  const prev = m ? m.prev : item.prevTransform;
  const width = m ? m.width : item.width;
  const len = item.str.length;
  const wasOpen = item.initialized;
  const ok = cmp();
  if (!ok || !prev || (wasOpen && !item.initialized) || item.str.length < len) { item.folioMark = null; return ok; }
  const spaces = m ? m.spaces : [];
  if (item.str.length > len && item.str[len] === ' ') spaces.push(len);
  item.folioMark = { prev, spaces, width };
  return ok;
}

// Some hosts don't allow workers made from page data; then PDF.js runs as shipped.
function blobWorkersRun() {
  return new Promise((resolve) => {
    let url = null;
    let w = null;
    let timer = 0;
    const done = (ok) => {
      clearTimeout(timer);
      try { w?.terminate(); } catch { /* gone */ }
      if (url) URL.revokeObjectURL(url);
      resolve(ok);
    };
    try {
      url = URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' }));
      w = new Worker(url);
      w.onmessage = () => done(true);
      w.onerror = () => done(false);
      timer = setTimeout(() => done(false), 2000);
    } catch { done(false); }
  });
}

async function fixedWorkerUrl(src) {
  try {
    if (!(await blobWorkersRun())) return null;
    const res = await fetch(src);
    if (!res.ok) return null;
    const code = await res.text();
    const at = /function runBidiTransform\((\w+)\)\{let (\w+)=\1\.str\.join\(""\);/;
    if (!at.test(code)) return null; // a different PDF.js build: leave it as it is
    let fixed = `var __folioGlyph=(${folioGlyph});\nvar __folioMarkOffLine=(${folioMarkOffLine});\nvar __folioCmp=(${folioCmp});\n`
      + code.replace(at, (m, a, b) => `function runBidiTransform(${a}){let ${b}=${a}.str.map(__folioGlyph).join("");`);
    // (the text state and current item are named differently in each build: read them off)
    const names = /if\(!(\w+)\.font\|\|!(\w+)\.prevTransform\)return!0;/.exec(fixed);
    const loop = /const (\w+)=\w+\[\w+\],\{category:(\w+)\}=\1;/.exec(fixed);
    const markAt = /if\(!(\w+)\.isZeroWidthDiacritic&&!compareWithLastPosition\((\w+)\)\)/;
    if (names && loop && markAt.test(fixed)) {
      const item = names[2];
      fixed = fixed.replace(markAt, (m, cat, dim) => (cat !== loop[2] ? m
        : `if(!(${cat}.isZeroWidthDiacritic&&!__folioMarkOffLine(getCurrentTextTransform(),${item}.prevTransform))`
          + `&&!__folioCmp(${loop[1]},${dim},${item},getCurrentTextTransform,()=>compareWithLastPosition(${dim})))`));
    }
    return URL.createObjectURL(new Blob([fixed], { type: 'text/javascript' }));
  } catch (e) {
    console.warn('PDF.js right-to-left text fix not applied', e);
    return null;
  }
}

export function ensurePdfjs() {
  if (globalThis.pdfjsLib && globalThis.pdfjsViewer) return Promise.resolve(globalThis.pdfjsLib);
  loading ||= (async () => {
    if (!globalThis.pdfjsLib) await loadScript(SRC.lib);
    globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = (await fixedWorkerUrl(SRC.worker)) || SRC.worker;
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
  const paras = await pageParagraphs(doc, pageNumber);
  return paras.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim();
}

// ---- lines and paragraphs ------------------------------------------------------------

const RTL_CHARS = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/g;
const LTR_CHARS = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/g;
const countOf = (str, re) => (str.match(re) || []).length;
/** 'rtl', 'ltr', or '' when the text has no letters to tell by (numbers, punctuation). */
export function textDirection(str) {
  const r = countOf(str, RTL_CHARS);
  const l = countOf(str, LTR_CHARS);
  return r > l ? 'rtl' : l > r ? 'ltr' : '';
}

const DIGITS = /[\d\u0660-\u0669\u06F0-\u06F9]+/g;
const PAGE_NUMBER = /^(?:page|p\.|\u0635\u0641\u062D\u0629|\u0635)?\s*[-\u2013\u2014(\s]*[\d\u0660-\u0669\u06F0-\u06F9ivxlc]{1,5}[-\u2013\u2014)\s]*$/i;
const TERMINAL = /[.!?:"\u201D\u2019)\]\u00BB\u00AB\u061F\u06D4\u2026]$/;
const MARKS = /\s+(?=[\u064B-\u065F\u0670\u06D6-\u06ED])/g; // a vowel mark belongs to the letter before it
// Text that is only vowel marks or accents (drawn above or below a line, but part of it).
// Tatweel (ـ, which stretches Arabic words to justify lines) counts with them.
const ONLY_MARKS = /^[\s\u0000\u0300-\u036F\u0591-\u05C7\u0610-\u061A\u0640\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08FF]*$/;

const LEADER = /(?:[ \t]*[.\u00B7\u2022\u2027\u2219\u22EF\u2026\u2025_]){4,}[ \t]*/;
const NUMBER = /^[\divxlc\u0660-\u0669\u06F0-\u06F9]{1,5}$/i;
const TOC_ENTRY = / \u2026 [\divxlc\u0660-\u0669\u06F0-\u06F9]{1,5}$/i;

// A contents line: "Title ........ 12" becomes "Title … 12", the page number last
// whichever side of the dots it was drawn on.
function tidyLeader(t) {
  const m = LEADER.exec(t);
  if (!m) return t;
  const before = t.slice(0, m.index).trim().split(/\s+/).filter(Boolean);
  const after = t.slice(m.index + m[0].length).trim().split(/\s+/).filter(Boolean);
  let num = '';
  if (after.length && NUMBER.test(after[0])) num = after.shift();
  else if (before.length && NUMBER.test(before[before.length - 1])) num = before.pop();
  const title = [...before, ...after].join(' ');
  return num ? `${title} … ${num}` : `${title} …`;
}

// Tidy a line for reading: no unmapped glyphs or tatweel, contents leaders shortened,
// vowel marks back on their letters, single spaces.
const tidy = (t) => tidyLeader(t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u0640]/g, ''))
  .replace(MARKS, '').replace(/\s+/g, ' ').trim();

/**
 * The page's lines, top to bottom: { text, x, endX, y, size, dir, order }, where
 * order lists the text items in the order their words are read. Right-to-left lines
 * are put together right to left: many PDFs draw Arabic and Hebrew from the left.
 */
export function textLines(items) {
  const segs = [];
  let cur = null;
  items.forEach((it, idx) => {
    if (typeof it.str !== 'string') return;
    const [a, b, c, d, x, y] = it.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || it.height || 10;
    const w = it.width || 0;
    if (it.str.trim()) {
      // Vowel marks sit above or below the line, so they may stray further from it;
      // a line takes its height from its first letter, not a mark drawn before it.
      const mark = ONLY_MARKS.test(it.str);
      const loose = mark || (cur && !cur.hasBase);
      if (cur && Math.abs(y - cur.y) > Math.max(cur.size, size) * (loose ? 0.9 : 0.45)) { segs.push(cur); cur = null; }
      if (!cur) cur = { y, size, parts: [], hasBase: false };
      if (!mark && !cur.hasBase) { cur.y = y; cur.hasBase = true; }
      cur.size = Math.max(cur.size, size);
      cur.parts.push({ idx, str: it.str, x, right: x + w, size });
    } else if (cur && it.str) {
      cur.parts.push({ idx, str: it.str, blank: true });
    }
    if (it.hasEOL && cur) { segs.push(cur); cur = null; }
  });
  if (cur) segs.push(cur);

  // PDF.js ends a line when the text jumps back, which right-to-left words drawn in
  // reading order do: pieces on the same baseline are one line again.
  const merged = [];
  for (const sg of segs) {
    sg.dir = textDirection(sg.parts.map((q) => q.str).join(''));
    const last = merged[merged.length - 1];
    if (last && sg.dir !== 'ltr' && last.dir !== 'ltr' && (sg.dir || last.dir)
      && Math.abs(sg.y - last.y) <= Math.max(sg.size, last.size) * 0.45) {
      last.parts.push(...sg.parts);
      last.size = Math.max(last.size, sg.size);
      last.dir ||= sg.dir;
      continue;
    }
    merged.push(sg);
  }

  const lines = [];
  for (const L of merged) {
    const words = L.parts.filter((q) => !q.blank);
    if (!words.length) continue;
    let text = '';
    let order;
    if (L.dir === 'rtl') {
      // Letters right to left. A vowel mark drawn as its own piece (shadda, damma …) goes
      // with the letter it sits over, and spaces come only from gaps between letters: a
      // mark sits inside its letter, so measuring from it would split the word in two.
      const bases = words.filter((q) => !ONLY_MARKS.test(q.str)).sort((p, q) => (q.right - p.right) || (p.idx - q.idx));
      const onBase = new Map();
      const dist = (mk, b) => (mk.x < b.x ? b.x - mk.x : mk.x > b.right ? mk.x - b.right : 0);
      const letters = bases.filter((b) => /\p{L}/u.test(b.str));
      const inStream = [...bases].sort((p, q) => p.idx - q.idx);
      for (const mk of words.filter((q) => ONLY_MARKS.test(q.str))) {
        // the nearest letter it sits over (not a neighbouring colon or full stop)
        let best = null;
        let bestD = Infinity;
        for (const b of letters) { const d = dist(mk, b); if (d < bestD) { bestD = d; best = b; } }
        if (bestD > mk.size * 0.6) {
          for (const b of bases) { const d = dist(mk, b); if (d < bestD) { bestD = d; best = b; } }
        }
        // Some PDFs (Chromium's) draw a mark on its own just before its letter: the letter
        // drawn next, right beside it, beats a long run of text the mark merely overlaps.
        const next = inStream.find((b) => b.idx > mk.idx);
        if (next && next !== best && /\p{L}/u.test(next.str) && dist(mk, next) <= mk.size * 0.2
          && (bestD > 0 || [...(best?.str || '')].length > 2)) best = next;
        if (!onBase.has(best)) onBase.set(best, []);
        onBase.get(best).push(mk);
      }
      const marks = words.filter((q) => ONLY_MARKS.test(q.str));
      // the part of the gap between two letters that no mark covers
      const openGap = (a, b) => {
        let gap = b.x - a.right;
        for (const mk of marks) gap -= Math.max(0, Math.min(mk.right, b.x) - Math.max(mk.x, a.right));
        return gap;
      };
      // PDF.js also marks word breaks with space items of its own between the pieces
      const blanks = L.parts.filter((q) => q.blank).map((q) => q.idx);
      const spaceBetween = (a, b) => blanks.some((k) => k > Math.min(a.idx, b.idx) && k < Math.max(a.idx, b.idx));
      order = [];
      let prevBase = null;
      for (const b of bases) {
        if (prevBase && (openGap(b, prevBase) > b.size * 0.12 || spaceBetween(b, prevBase))
          && !/\s$/.test(text) && !/^\s/.test(b.str)) text += ' ';
        text += b.str;
        order.push(b.idx);
        for (const mk of onBase.get(b) || []) { text += mk.str; order.push(mk.idx); }
        prevBase = b;
      }
      for (const mk of onBase.get(null) || []) { text += mk.str; order.push(mk.idx); } // a line of marks only
    } else {
      text = L.parts.map((q) => q.str).join('');
      order = words.map((q) => q.idx);
    }
    text = tidy(text);
    if (!text || ONLY_MARKS.test(text)) continue;
    const letters = words.filter((q) => !ONLY_MARKS.test(q.str));
    const span = letters.length ? letters : words; // a mark drawn on its own doesn't widen the line
    lines.push({
      text, y: L.y, size: L.size, dir: L.dir || textDirection(text), order,
      x: Math.min(...span.map((q) => q.x)), endX: Math.max(...span.map((q) => q.right)),
    });
  }
  return lines;
}

/**
 * Rebuild readable paragraphs from a page's lines. Returns
 * [{ type: 'h' | 'p', text, dir, top, i0, i1, order }]: `top` is the PDF y of the
 * paragraph's first line, `order` the text items it came from in reading order
 * (i0..i1 their range). `drop` lists lines to leave out (running heads and feet).
 * Works for ordinary text PDFs; scanned pages have no text and return [].
 */
export function buildParagraphs(items, view, { lines = textLines(items), drop = new Set() } = {}) {
  const clean = lines.filter((l, i) => !drop.has(i));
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
  let dir = '';
  for (let i = 0; i < clean.length; i++) {
    const L = clean[i];
    const prev = clean[i - 1];
    const inMargin = L.y > bottom + h * 0.95 || L.y < bottom + h * 0.05;
    if (inMargin && L.text.length < 60) continue; // running heads and page numbers
    if (PAGE_NUMBER.test(L.text) && (i === 0 || i === clean.length - 1)) continue;
    const heading = L.size > body * 1.22 && L.text.length < 140;
    const rtl = (L.dir || dir) === 'rtl';
    let brk = !p;
    if (p && prev) {
      const gap = prev.y - L.y;
      if (gap > lineGap * 1.55 || gap < -body) brk = true;
      if (rtl) {
        // the same rules, mirrored: indents and short last lines are on the other side
        if (right - L.endX > body * 0.8 && Math.abs(right - prev.endX) < body * 0.6 && !heading) brk = true;
        if (prev.x > left + body * 5 && TERMINAL.test(prev.text)) brk = true;
      } else {
        if (L.x - left > body * 0.8 && Math.abs(prev.x - left) < body * 0.6 && !heading) brk = true;
        if (prev.endX < right - body * 5 && TERMINAL.test(prev.text)) brk = true;
      }
      if (heading !== (p.type === 'h')) brk = true;
      if (TOC_ENTRY.test(prev.text)) brk = true; // contents entries stay one per line
    }
    if (brk) { p = { type: heading ? 'h' : 'p', text: '', top: L.y + L.size, order: [] }; paras.push(p); }
    p.order.push(...L.order);
    if (L.dir) dir = L.dir;
    if (!p.text) p.text = L.text;
    else if (/[A-Za-z]-$/.test(p.text) && /^[a-z]/.test(L.text)) p.text = p.text.slice(0, -1) + L.text;
    else p.text += ' ' + L.text;
  }
  return paras.filter((x) => x.text.trim()).map((x) => ({
    ...x, dir: textDirection(x.text) || dir || 'ltr', i0: Math.min(...x.order), i1: Math.max(...x.order),
  }));
}

// Running heads and feet: a first or last line that nearby pages repeat (numbers aside).
const lineCache = new WeakMap();
function pageLinesOf(doc, n) {
  let m = lineCache.get(doc);
  if (!m) { m = new Map(); lineCache.set(doc, m); }
  if (!m.has(n)) m.set(n, getPageText(doc, n).then(({ items }) => textLines(items)).catch(() => []));
  return m.get(n);
}
const signature = (l) => `${l.text.replace(DIGITS, '#').replace(/\s+/g, ' ').trim()}|${Math.round(l.size)}`;

async function furniture(doc, n, lines, view) {
  const drop = new Set();
  if (lines.length < 2) return drop;
  const [, y0, , y1] = view || [0, 0, 612, 792];
  const h = Math.abs(y1 - y0) || 792;
  const bottom = Math.min(y0, y1);
  const near = [n - 2, n - 1, n + 1, n + 2].filter((q) => q >= 1 && q <= doc.numPages);
  const others = await Promise.all(near.map((q) => pageLinesOf(doc, q)));
  const repeats = (line, pick) => line.text.length <= 90 && others.some((o) => o.length > 1 && signature(pick(o)) === signature(line));
  const first = lines[0];
  const last = lines[lines.length - 1];
  // running heads and feet sit by the top and bottom edges of the page
  if (first.y > bottom + h * 0.82 && repeats(first, (o) => o[0])) drop.add(0);
  if (last.y < bottom + h * 0.18 && repeats(last, (o) => o[o.length - 1])) drop.add(lines.length - 1);
  return drop;
}

export function pageParagraphs(doc, pageNumber) {
  let m = paraCache.get(doc);
  if (!m) { m = new Map(); paraCache.set(doc, m); }
  if (!m.has(pageNumber)) {
    m.set(pageNumber, (async () => {
      const [{ items, view }, lines] = await Promise.all([getPageText(doc, pageNumber), pageLinesOf(doc, pageNumber)]);
      const drop = await furniture(doc, pageNumber, lines, view).catch(() => new Set());
      return buildParagraphs(items, view, { lines, drop });
    })());
  }
  return m.get(pageNumber);
}

// ---- from paragraph text back to the page ------------------------------------------

// Which text item and character each character of a paragraph came from. Lines were
// tidied (dot leaders, vowel marks, spaces), so a character that isn't found nearby is
// skipped rather than searched for to the end.
function alignParagraph(para, items) {
  if (para._map) return para._map;
  const seq = para.order || Array.from({ length: para.i1 - para.i0 + 1 }, (_, k) => para.i0 + k);
  const map = new Array(para.text.length).fill(null);
  let s = 0;
  let ci = 0;
  for (let k = 0; k < para.text.length; k++) {
    const ch = para.text[k];
    if (/\s/.test(ch)) continue;
    let ss = s;
    let cc = ci;
    let steps = 0;
    while (ss < seq.length && steps < 200) {
      const str = items[seq[ss]]?.str || '';
      if (cc >= str.length) { ss++; cc = 0; continue; }
      if (str[cc] === ch) { map[k] = [seq[ss], cc]; s = ss; ci = cc + 1; break; }
      cc++;
      steps++;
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
    // Right-to-left text starts at the item's right edge.
    const fa = widthFraction(it.str, a, family);
    const fb = widthFraction(it.str, b + 1, family);
    const w = it.width || 0;
    const rtl = it.dir === 'rtl';
    const x0 = rtl ? x + w * (1 - fb) : x + w * fa;
    const x1 = rtl ? x + w * (1 - fa) : x + w * fb;
    const top = y + size * 0.9;
    const bot = y - size * 0.24;
    const r = rotateFrac([(x0 - vx0) / W, (vy1 - top) / H, (x1 - x0) / W, (top - bot) / H], rotate || 0);
    if (r[2] > 0 && r[3] > 0) out.push([page, ...r]);
  }
  return out;
}
