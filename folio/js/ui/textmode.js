// Flowing text: the book's words re-flowed into one continuous column you can
// scroll through and resize. Pages load as you go; a sentence cut by a page
// break is joined back together, with a small page number where the break was.

import { html, useState, useEffect, useLayoutEffect, useRef } from '../lib.js';
import {
  pageParagraphs, splitGlyphs, bookNeedsOcr, ocrPage, watchOcr, dropOcrPage, ocrLanguage, setOcrLanguage,
} from '../pdf.js';
import { OCR_LANGUAGES } from '../ocr.js';
import { clamp, fold } from '../util.js';
import { t } from '../i18n.js';

// A recognition language by name: the interface's name for it, then its own if that differs.
function langLabel(name, own) {
  const local = t(name);
  return own && own !== local ? `${local} · ${own}` : local;
}

export const TEXT_MIN = 12;
export const TEXT_MAX = 40;
const READ_LINE = 72; // px below the top of the text area where "your place" is measured

let legibleLoaded = false;
function ensureLegibleFont() {
  if (legibleLoaded) return;
  legibleLoaded = true;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400&display=swap';
  document.head.append(l);
}

// Does the next page's first paragraph carry on the previous one? (Not after a short
// line: a heading, a title, a caption.)
function continues(prev, next) {
  if (prev.length < 50 || /[.!?…:;"”’)\]»«؟۔]\s*$/.test(prev)) return false;
  if (/^[•▪◦*\-–—]\s/.test(next) || /^\(?\d+[.)]\s/.test(next)) return false;
  return true;
}

// Pages without text that the reader asked to have read from their pictures, by book.
const asked = new WeakMap();
const askedFor = (doc) => {
  if (!asked.has(doc)) asked.set(doc, new Set());
  return asked.get(doc);
};

// A page's paragraphs, and whether its text is to be read from its picture (auto): pages
// whose own text is junk, every page without text in a scanned book, and pages asked for.
async function pageBlock(doc, page) {
  const paras = await pageParagraphs(doc, page);
  const auto = !!paras.need && !paras.ocr && (paras.need === 'garbage' || askedFor(doc).has(page)
    || await bookNeedsOcr(doc).catch(() => false));
  return { page, paras, need: paras.need || '', ocr: !!paras.ocr, auto };
}

function buildFlow(blocks) {
  const out = [];
  let prev = null;
  for (const b of blocks) {
    if (b.auto && !b.ocr) {
      out.push({ key: `o${b.page}`, type: 'ocr', page: b.page, segs: [] });
      prev = null;
      continue;
    }
    if (!b.paras.length) {
      out.push({ key: `e${b.page}`, type: 'empty', page: b.page, segs: [], canRead: b.need === 'empty' && !b.ocr });
      prev = null;
      continue;
    }
    b.paras.forEach((p, i) => {
      const seg = { page: b.page, para: i, text: p.text, marker: i === 0 };
      const last = prev?.segs[prev.segs.length - 1];
      if (i === 0 && prev && prev.type === 'p' && p.type === 'p' && prev.dir === p.dir && !prev.verse && !p.verse
        && continues(last.text, p.text)) {
        if (/[A-Za-z]-$/.test(last.text) && /^[a-z]/.test(p.text)) { last.cut = true; seg.tight = true; }
        prev.segs.push(seg);
        return;
      }
      const node = { key: `${b.page}:${i}`, type: p.type, dir: p.dir, verse: !!p.verse, segs: [seg] };
      out.push(node);
      prev = node;
    });
  }
  return out;
}

// Glyphs the PDF's text map leaves out (some ligatures, a kashida) are drawn with the
// PDF's own font, joined to the letters on either side.
function glyphText(piece, at = 0) {
  const parts = splitGlyphs(piece);
  if (typeof parts === 'string') return parts;
  const out = [];
  parts.forEach((p, i) => {
    if (typeof p === 'string') { out.push(p); return; }
    out.push('\u200D', html`<span key=${`g${at}-${i}`} class="tm-glyph" style=${`font-family:"${p.family}"`}>${p.ch}</span>`, '\u200D');
  });
  return out;
}

// Split text at range boundaries; pieces inside ranges become <mark>s.
function decorate(text, ranges) {
  if (!ranges.length) return glyphText(text);
  const cuts = new Set([0, text.length]);
  for (const r of ranges) { cuts.add(clamp(r.a, 0, text.length)); cuts.add(clamp(r.b, 0, text.length)); }
  const pts = [...cuts].sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (b <= a) continue;
    const piece = text.slice(a, b);
    const on = ranges.filter((r) => r.a <= a && r.b >= b);
    if (!on.length) { out.push(glyphText(piece, a)); continue; }
    const hl = on.find((r) => r.id);
    out.push(html`<mark key=${a} class=${on.map((r) => r.cls).join(' ')} data-id=${hl?.id}>${glyphText(piece, a)}</mark>`);
  }
  return out;
}

function occurrences(text, query) {
  const out = [];
  if (!query) return out;
  const hay = fold(text);
  const q = fold(query);
  if (!q || hay.length !== text.length) {
    // folding changed the length (rare characters): fall back to a plain search
    const lo = text.toLowerCase();
    const ql = query.toLowerCase();
    for (let i = lo.indexOf(ql); ql && i !== -1; i = lo.indexOf(ql, i + ql.length)) out.push([i, i + ql.length]);
    return out;
  }
  for (let i = hay.indexOf(q); i !== -1; i = hay.indexOf(q, i + q.length)) out.push([i, i + q.length]);
  return out;
}

/** The current selection inside flowing text, by paragraph and character. */
export function textSelection(root) {
  const sel = document.getSelection();
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const offsetIn = (el, node, off) => {
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(node, off);
    return r.toString().length;
  };
  const segs = [...root.querySelectorAll('.tm-seg')].filter((el) => range.intersectsNode(el)).map((el) => {
    const len = el.textContent.length;
    const start = el.contains(range.startContainer) ? offsetIn(el, range.startContainer, range.startOffset) : 0;
    const end = el.contains(range.endContainer) ? offsetIn(el, range.endContainer, range.endOffset) : len;
    return { page: Number(el.dataset.page), para: Number(el.dataset.para), start, end };
  }).filter((x) => x.end > x.start);
  if (!segs.length) return null;
  return { text, segs, page: segs[0].page, bounds: range.getBoundingClientRect() };
}

// What went wrong, in words for the reader.
function ocrError(e) {
  const m = String(e?.message || e || '');
  if (/load|fetch|network|import/i.test(m)) return t('Text recognition couldn’t be loaded. Check your internet connection and try again.');
  return t('Something went wrong while reading it.');
}

// A page being read from its picture: progress, then its text takes the card's place.
function OcrCard({ doc, page, onDone, onShowOriginal }) {
  const [st, setSt] = useState({ progress: 0, stage: 'waiting', error: '' });
  const [attempt, setAttempt] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let live = true;
    setSt({ progress: 0, stage: 'waiting', error: '' });
    const stop = watchOcr(doc, page, (progress, stage) => {
      if (live) setSt((x) => ({ ...x, progress, stage: stage || x.stage }));
    });
    ocrPage(doc, page).then(() => { if (live) done.current?.(page); }, (e) => {
      if (live && !e?.cancelled) setSt((x) => ({ ...x, error: ocrError(e) }));
    });
    return () => { live = false; stop(); dropOcrPage(doc, page); };
  }, [doc, page, attempt]);
  const pct = Math.round(clamp(st.progress, 0, 1) * 100);
  const msg = t(st.error ? 'Couldn’t read page {page}.'
    : st.stage === 'waiting' ? 'Page {page} is waiting to be read…'
      : st.stage === 'preparing' ? 'Getting text recognition ready…'
        : st.stage === 'checking' ? 'Taking a closer look at page {page}…'
          : 'Reading page {page} from its picture…', { page });
  return html`
    <div class="tm-empty tm-ocr" data-page=${page} aria-live="polite">
      <span class="tm-pg" data-pg=${page}></span>
      <span class="tm-ocr-msg">${msg}</span>
      ${st.error
        ? html`<span>${st.error}</span>`
        : html`<span class="tm-ocr-bar" role="progressbar" aria-label=${t('Reading page {page}', { page })} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${pct}>
            <span style=${`width:${Math.max(3, pct)}%`}></span>
          </span>`}
      <span class="tm-ocr-acts">
        ${st.error ? html`<button type="button" class="link-btn" onClick=${() => setAttempt((a) => a + 1)}>${t('Try again')}</button>` : null}
        <button type="button" class="link-btn" onClick=${() => onShowOriginal?.(page)}>${t('View the original page')}</button>
      </span>
    </div>`;
}

export function TextMode({
  doc, pages, typo, start, jump, tts, stop = null, highlights = [], findQuery = '',
  onPosition, onSize, onTap, onHighlightTap, onStopTap, onUserScroll, onShowOriginal,
}) {
  const ref = useRef(null);
  const [blocks, setBlocks] = useState([]);
  const range = useRef({ first: 1, last: 0 });
  const gen = useRef(0);
  const busy = useRef(-1); // generation currently loading, -1 when idle
  const anchor = useRef(null); // { page, para, frac }: your place
  const pending = useRef(null); // place to restore after the next render
  const pendingFind = useRef(null);
  const pendingStop = useRef(false); // bring the word reading stopped at onto the screen
  const lastReport = useRef('');
  const lastInput = useRef(0);
  const lastTop = useRef(0);
  const programmatic = useRef(0); // when Bookden itself last moved the text
  const typoRef = useRef(typo);
  typoRef.current = typo;
  const cb = useRef({});
  cb.current = { onPosition, onSize, onTap, onHighlightTap, onStopTap, onUserScroll };

  useEffect(() => { if (typo.font === 'legible') ensureLegibleFont(); }, [typo.font]);

  const isBusy = () => busy.current === gen.current;

  const loadNext = async (count = 2) => {
    if (isBusy()) return;
    const g = gen.current;
    const r = range.current;
    if (r.last >= pages) return;
    busy.current = g;
    const add = [];
    for (let p = r.last + 1; p <= Math.min(pages, r.last + count); p++) {
      const block = await pageBlock(doc, p);
      if (g !== gen.current) return;
      add.push(block);
    }
    r.last += add.length;
    setBlocks((b) => [...b, ...add]);
    busy.current = -1;
  };

  const loadPrev = async () => {
    if (isBusy()) return;
    const g = gen.current;
    const r = range.current;
    if (r.first <= 1) return;
    busy.current = g;
    const p = r.first - 1;
    const block = await pageBlock(doc, p);
    if (g !== gen.current) return;
    r.first = p;
    pending.current = captureAnchor() || pending.current;
    setBlocks((b) => [block, ...b]);
    busy.current = -1;
  };

  // A page read from its picture: its text takes the place of the card.
  const pageRead = async (page) => {
    const g = gen.current;
    const block = await pageBlock(doc, page);
    if (g !== gen.current) return;
    pending.current = captureAnchor() || pending.current;
    setBlocks((bs) => bs.map((b) => (b.page === page ? { ...block, auto: true } : b)));
  };
  const readPage = (page) => {
    askedFor(doc).add(page);
    setBlocks((bs) => bs.map((b) => (b.page === page ? { ...b, auto: true } : b)));
  };

  // ---- your place ------------------------------------------------------------------
  function captureAnchor() {
    const el = ref.current;
    if (!el) return null;
    const line = el.getBoundingClientRect().top + READ_LINE;
    // Your place is the latest piece of text that starts at or above the reading line and
    // runs past it, like the last page break you've passed in a book. (A page's text often
    // starts partway along a line that ends the previous page's sentence.) In the gap
    // between two paragraphs, it's the next piece below.
    let hit = null;
    let rect = null;
    for (const s of el.querySelectorAll('.tm-seg, .tm-empty')) {
      const r = s.getBoundingClientRect();
      if (r.top > line + 2) {
        if (!hit) { hit = s; rect = r; }
        break;
      }
      if (r.bottom > line) { hit = s; rect = r; }
    }
    if (!hit) return anchor.current;
    const a = hit.classList.contains('tm-empty')
      ? { page: Number(hit.dataset.page), para: -1, frac: 0 }
      : { page: Number(hit.dataset.page), para: Number(hit.dataset.para), frac: clamp((line - rect.top) / (rect.height || 1), 0, 1) };
    anchor.current = a;
    return a;
  }

  function restoreAnchor(a) {
    const el = ref.current;
    if (!el || !a) return false;
    const target = a.para < 0
      ? el.querySelector(`.tm-empty[data-page="${a.page}"]`) || el.querySelector(`.tm-seg[data-page="${a.page}"]`)
      : el.querySelector(`.tm-seg[data-page="${a.page}"][data-para="${a.para}"]`)
        || el.querySelector(`.tm-seg[data-page="${a.page}"]`);
    if (!target) return false;
    const r = target.getBoundingClientRect();
    const line = el.getBoundingClientRect().top + READ_LINE;
    programmatic.current = Date.now();
    el.scrollTop += r.top + (a.para < 0 ? 0 : a.frac * r.height) - line;
    anchor.current = a;
    return true;
  }

  function report() {
    const a = anchor.current;
    if (!a) return;
    const key = `${a.page}:${a.para}:${a.frac.toFixed(2)}`;
    if (key === lastReport.current) return;
    lastReport.current = key;
    const block = blocksRef.current.find((b) => b.page === a.page);
    const n = block?.paras.length || 0;
    const within = n && a.para >= 0 ? (a.para + a.frac) / n : 0;
    cb.current.onPosition?.({ ...a, pct: clamp((a.page - 1 + within) / pages, 0, 1) });
  }

  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;

  // (Re)start at a place: on open, when the reader jumps elsewhere, and when pages are to
  // be read again in another language.
  function restart(target) {
    gen.current++;
    busy.current = -1;
    range.current = { first: target.page, last: target.page - 1 };
    anchor.current = { page: target.page, para: target.para ?? 0, frac: target.frac ?? 0 };
    pending.current = anchor.current;
    setBlocks([]);
    if (ref.current) ref.current.scrollTop = 0;
    loadNext(3);
  }
  useEffect(() => {
    const target = jump || start || { page: 1, para: 0, frac: 0 };
    pendingFind.current = jump?.find ? target.page : null;
    pendingStop.current = !!target.stop;
    restart(target);
  }, [doc, jump?.seq]);

  // ---- pages read from their pictures --------------------------------------------------
  const ocrUsed = blocks.some((b) => b.auto || b.ocr);
  const [ocrLang, setOcrLang] = useState('');
  useEffect(() => {
    if (ocrUsed) ocrLanguage(doc).then(setOcrLang).catch(() => {});
  }, [doc, ocrUsed]);
  const changeOcrLang = async (lang) => {
    setOcrLang(lang);
    const at = captureAnchor() || anchor.current || { page: 1, para: 0, frac: 0 };
    await setOcrLanguage(doc, lang).catch(() => {});
    restart({ ...at, para: Math.max(0, at.para) });
  };

  // After new text renders: put your place back where it was.
  useLayoutEffect(() => {
    if (!blocks.length) return;
    if (pendingFind.current != null) {
      const m = ref.current?.querySelector(`.tm-seg[data-page="${pendingFind.current}"] .tm-find`);
      pendingFind.current = null;
      if (m) { programmatic.current = Date.now(); m.scrollIntoView({ block: 'center' }); pending.current = null; captureAnchor(); report(); return; }
    }
    if (pending.current) {
      const a = pending.current;
      pending.current = null;
      restoreAnchor(a);
      if (pendingStop.current) {
        // a third of the way down, with the lines before it to pick up the thread
        const m = ref.current?.querySelector('.tm-stop');
        if (m) {
          pendingStop.current = false;
          programmatic.current = Date.now();
          ref.current.scrollTop += m.getBoundingClientRect().top - ref.current.getBoundingClientRect().top - ref.current.clientHeight * 0.34;
          captureAnchor();
        }
      }
      report();
    }
  }, [blocks]);

  // Resizing text keeps the paragraph you're reading where it was.
  useLayoutEffect(() => {
    if (anchor.current) restoreAnchor(anchor.current);
  }, [typo.size, typo.lineHeight, typo.width, typo.font, typo.align, typo.pageNumbers]);

  // Window resizes and rotation too.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== w) { w = el.clientWidth; if (anchor.current) restoreAnchor(anchor.current); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- scrolling ---------------------------------------------------------------------
  const raf = useRef(0);
  const onScroll = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const el = ref.current;
      if (!el) return;
      if (el.scrollTop + el.clientHeight > el.scrollHeight - 1600) loadNext(2);
      if (el.scrollTop < 400) loadPrev();
      captureAnchor();
      report();
      // Only scrolling the reader did themselves (not jumps or restored places).
      const delta = el.scrollTop - lastTop.current;
      lastTop.current = el.scrollTop;
      const now = Date.now();
      if (now - programmatic.current > 300 && now - lastInput.current < 1200) cb.current.onUserScroll?.(delta);
    });
  };

  // ---- size gestures: pinch on touch screens, Ctrl + wheel on computers ----------------
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let pinch = null;
    let wheelAcc = 0;
    const setSize = (s) => {
      const size = clamp(Math.round(s), TEXT_MIN, TEXT_MAX);
      if (size !== typoRef.current.size) cb.current.onSize?.(size);
    };
    const dist = (tp) => Math.hypot(tp[0].clientX - tp[1].clientX, tp[0].clientY - tp[1].clientY) || 1;
    const start = (e) => {
      if (e.touches.length !== 2) return;
      captureAnchor();
      pinch = { d0: dist(e.touches), size0: typoRef.current.size };
      e.preventDefault();
    };
    const move = (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      setSize(pinch.size0 * (dist(e.touches) / pinch.d0));
    };
    const end = (e) => { if (e.touches.length < 2) pinch = null; };
    const wheel = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      captureAnchor();
      wheelAcc += e.deltaY;
      if (Math.abs(wheelAcc) >= 40) {
        setSize(typoRef.current.size + (wheelAcc < 0 ? 1 : -1));
        wheelAcc = 0;
      }
    };
    const gesture = (e) => e.preventDefault();
    const mark = () => { lastInput.current = Date.now(); };
    for (const ev of ['touchstart', 'pointerdown', 'wheel', 'keydown']) el.addEventListener(ev, mark, { passive: true });
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gesture);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', gesture);
      for (const ev of ['touchstart', 'pointerdown', 'wheel', 'keydown']) el.removeEventListener(ev, mark);
    };
  }, []);

  const onClick = (e) => {
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    if (e.target.closest('button, a')) return;
    const at = e.target.closest('mark.tm-stop');
    if (at) { cb.current.onStopTap?.(at); return; }
    const mark = e.target.closest('mark[data-id]');
    if (mark) { cb.current.onHighlightTap?.(mark.dataset.id, e); return; }
    cb.current.onTap?.(e);
  };

  // Follow the sentence being read aloud.
  useEffect(() => {
    if (!tts?.sentence) return;
    if (tts.page >= range.current.last) loadNext(2);
    const m = ref.current?.querySelector('.tts-mark');
    if (m) {
      programmatic.current = Date.now() + 600;
      m.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => { captureAnchor(); report(); }, 400);
    }
  }, [tts?.sentence, tts?.page]);

  // ---- marks: highlights, the spoken sentence, search matches -------------------------
  const hlByPara = new Map();
  const addRange = (page, para, r) => {
    const k = `${page}:${para}`;
    if (!hlByPara.has(k)) hlByPara.set(k, []);
    hlByPara.get(k).push(r);
  };
  const textOf = new Map();
  for (const b of blocks) b.paras.forEach((p, i) => textOf.set(`${b.page}:${i}`, p.text));
  for (const h of highlights) {
    const cls = `tm-hl hl-${h.color || 'yellow'}`;
    if (h.tref?.length) {
      for (const [page, para, a, b] of h.tref) addRange(page, para, { a, b, cls, id: h.id });
    } else if (h.text) {
      // made in page view: find its words on that page
      const want = h.text.replace(/\s+/g, ' ').trim();
      const pagesToTry = [...new Set((h.rects || []).map((r) => r[0]).concat(h.page))];
      for (const pg of pagesToTry) {
        const block = blocks.find((b) => b.page === pg);
        if (!block) continue;
        block.paras.forEach((p, i) => {
          const at = p.text.indexOf(want);
          if (at !== -1) addRange(pg, i, { a: at, b: at + want.length, cls, id: h.id });
        });
      }
    }
  }

  const flow = buildFlow(blocks);
  const style = `--tm-size:${typo.size}px;--tm-lh:${typo.lineHeight};`;
  const segRanges = (s) => {
    const rs = [...(hlByPara.get(`${s.page}:${s.para}`) || [])];
    if (tts?.sentence && tts.page === s.page) {
      const i = s.text.indexOf(tts.sentence);
      if (i !== -1) rs.push({ a: i, b: i + tts.sentence.length, cls: 'tts-mark' });
    }
    if (stop && stop.page === s.page && stop.para === s.para) rs.push({ a: stop.a, b: stop.b, cls: 'tm-stop' });
    for (const [a, b] of occurrences(s.text, findQuery)) rs.push({ a, b, cls: 'tm-find' });
    return rs;
  };
  const segText = (s) => (s.cut ? s.text.slice(0, -1) : s.text);

  return html`
    <div class=${`textmode tm-font-${typo.font} tm-w-${typo.width} tm-align-${typo.align}${typo.pageNumbers === false ? ' tm-no-pg' : ''}`}
      ref=${ref} style=${style} onScroll=${onScroll} onClick=${onClick} tabindex="0" aria-label=${t('Book text')}>
      <div class="tm-col">
        ${ocrUsed ? html`
          <div class="tm-ocr-note">
            <span>${t('Some pages are read from their pictures on this device, so a few words may be wrong.')}</span>
            <label>
              <span>${t('Language')}</span>
              <select value=${ocrLang} onChange=${(e) => changeOcrLang(e.currentTarget.value)}>
                ${!ocrLang ? html`<option value="">…</option>` : null}
                ${OCR_LANGUAGES.map(([code, name, own]) => html`<option key=${code} value=${code}>${langLabel(name, own)}</option>`)}
              </select>
            </label>
          </div>` : null}
        ${range.current.first > 1 && blocks.length ? html`<p class="tm-more" aria-hidden="true">· · ·</p>` : null}
        ${flow.map((node) => {
          if (node.type === 'ocr') {
            return html`<${OcrCard} key=${node.key} doc=${doc} page=${node.page} onDone=${pageRead} onShowOriginal=${onShowOriginal} />`;
          }
          if (node.type === 'empty') {
            return html`
              <p key=${node.key} class="tm-empty" data-page=${node.page}>
                <span class="tm-pg" data-pg=${node.page}></span>
                <span>${t('Page {page} has no text to show here. It may be a picture or a scanned page.', { page: node.page })}</span>
                <span class="tm-ocr-acts">
                  ${node.canRead ? html`<button type="button" class="link-btn" onClick=${() => readPage(node.page)}>${t('Read the text in its picture')}</button>` : null}
                  <button type="button" class="link-btn" onClick=${() => onShowOriginal?.(node.page)}>${t('View the original page')}</button>
                </span>
              </p>`;
          }
          const Tag = node.type === 'h' ? 'h3' : 'p';
          return html`
            <${Tag} key=${node.key} class=${node.type === 'h' ? 'tm-h' : node.verse ? 'tm-p tm-verse' : 'tm-p'} dir=${node.dir || 'auto'}>
              ${node.segs.map((s, j) => [
                j > 0 && !s.tight ? ' ' : null,
                s.marker ? html`<span class=${'tm-pg' + (j > 0 && s.tight ? ' tm-pg-tight' : '')} data-pg=${s.page} aria-label=${t('Page {page}', { page: s.page })}></span>` : null,
                html`<span class="tm-seg" data-page=${s.page} data-para=${s.para}>${decorate(segText(s), segRanges(s))}</span>`,
              ])}
            </${Tag}>`;
        })}
        ${range.current.last >= pages && blocks.length ? html`<p class="tm-end">${t('End of book')}</p>` : null}
      </div>
    </div>`;
}
