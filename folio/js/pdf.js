// PDF.js loading and helpers. PDF.js is only fetched when a book is added or
// opened, so the library itself starts fast.

import { canvasToBlob } from './util.js';
import { t } from './i18n.js';
import { recognizeImage, enqueueOcr, dropOcr, guessLanguage } from './ocr.js';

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
    s.onerror = () => reject(new Error(t('Could not load the PDF engine. Check your connection and try again.')));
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
function folioCmp(glyph, dim, item, cur, cmp, asLetter) {
  const u = glyph ? glyph.unicode : '';
  // (a glyph inside an "actual text" note is never taken for a mark: the note says what it is)
  const markLike = !asLetter && typeof u === 'string' && (u === '' || u === '\u0000'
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

// Many PDFs (made by Chrome, LibreOffice, Word …) say what some of their glyphs stand for
// with an "actual text" note around them: a letter and its vowel mark drawn in another
// order (اً), a ligature, a hyphen to leave out. PDF.js 3.11 skips these notes and reads
// the glyphs one by one, so اً came out as "ً ا" and ligatures as stray letters. This
// reads the note instead: the first glyph inside carries its text, the others add none,
// and nothing inside counts as a gap between words. A glyph inside a note keeps its
// width even when the PDF's own text map calls it a vowel mark (LibreOffice maps an alef
// it reused from اً to the mark), or every such alef left a gap read as a space.
//
// It also decides what a small gap between Arabic letters is. Fonts kern some letters
// apart (طريق's ر sits a little off the ي after it), and PDF.js reads any gap over a tenth
// of the font size as a space: "طر يق". A PDF that draws its spaces as glyphs (the font
// has one, or the page has used one) doesn't need gaps for spaces, so between two Arabic
// letters a gap under a fifth of the font size is kerning. A wider gap in right-to-left
// text ends the piece of text there, so text drawn into it later (a colon, a full stop,
// a number LibreOffice draws after the line) is put back in its place, not after the
// whole piece. Runs inside the worker.
function folioActualText() {
  const decode = (s) => {
    if (s.startsWith('\xFE\xFF') || s.startsWith('\xFF\xFE')) {
      const le = s[0] === '\xFF';
      let out = '';
      for (let i = 2; i + 1 < s.length; i += 2) {
        out += String.fromCharCode(le ? (s.charCodeAt(i + 1) << 8) | s.charCodeAt(i) : (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1));
      }
      return out;
    }
    if (s.startsWith('\xEF\xBB\xBF')) {
      try { return decodeURIComponent(escape(s.slice(3))); } catch { return s.slice(3); }
    }
    return s;
  };
  const state = (item) => item.folioAT || (item.folioAT = { stack: [], active: null });
  const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
  const ARABIC = /[\u0620-\u065F\u066E-\u06D3\u06D5-\u06ED\u06FA-\u06FF\u0750-\u077F\u086C\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFC]$/;
  const spaced = new WeakMap();
  const fontHasSpace = (font) => {
    if (!font || typeof font !== 'object') return false;
    if (!spaced.has(font)) {
      let has = false;
      try { has = !!font.toUnicode && typeof font.toUnicode.charCodeOf === 'function' && font.toUnicode.charCodeOf(' ') >= 0; } catch { /* no map */ }
      spaced.set(font, has);
    }
    return spaced.get(font);
  };
  const isMark = (g) => !!g && typeof g === 'object' && (g.width === 0 || !!(g.category && g.category.isZeroWidthDiacritic));
  return {
    h: null, // this page's text (where notes and spaces are counted)
    u: '', // the glyph being placed
    mark: false, // … is a vowel mark (or a glyph with no text, drawn over a letter)
    font: null,
    last: '', // the text the last glyph added
    lastKern: false,
    // Called for each glyph before PDF.js measures the gap in front of it.
    see(holder, g, font) {
      this.h = holder;
      const own = g && typeof g.unicode === 'string' ? g.unicode : '';
      // a glyph with no width (a vowel mark or a dot drawn over a letter), or a vowel mark in
      // its standalone form
      this.mark = !(g && g.width > 0) || /^\p{Mn}+$/u.test(own) || /^[\uFE70-\uFE7F]$/.test(own);
      // what it reads as: inside a note not yet given out, the note's text
      const a = holder && holder.folioAT && holder.folioAT.active;
      this.u = a && !a.used && typeof a.text === 'string' && a.text ? a.text : own;
      this.font = font;
      return true;
    },
    on(item) {
      return !!(item && item.folioAT && item.folioAT.active);
    },
    // A glyph inside a note that its text map calls a space: still the note's first glyph.
    wsText(item) {
      const a = item && item.folioAT && item.folioAT.active;
      return !!(a && !a.used && /\S/.test(a.text));
    },
    // A space glyph: counted for the page, and its width kept until the next glyph is placed.
    sp(holder, adv) {
      if (holder) holder.folioSP = (holder.folioSP || 0) + 1;
      if (adv > 0) this.spaceAdv += adv;
    },
    spaceAdv: 0,
    // 0: as PDF.js does; 1: kerning, no space; 2: a word gap that ends the piece of text.
    gap(e, item) {
      this.lastKern = false;
      const size = item && item.spaceInFlowMin / 0.102;
      // (a vowel mark nudged over its letter is left to folioCmp)
      if (!(size > 0) || item.vertical || !(e > 0) || this.mark) return 0;
      const em = e / size;
      if (em > 0.6) return 0;
      if (!RTL.test(this.u) && !RTL.test(this.last)) return 0;
      const spaceEm = this.spaceAdv > 0 ? this.spaceAdv / size : 0;
      if (spaceEm > 0) {
        // a space glyph was drawn here: that space (as PDF.js reads it), unless more room
        // was left beside it
        return em - spaceEm < 0.2 ? 0 : 2;
      }
      const hasSpaces = (this.h && this.h.folioSP > 0) || fontHasSpace(this.font);
      if (hasSpaces && em < 0.2 && ARABIC.test(this.u) && ARABIC.test(this.last)) { this.lastKern = true; return 1; }
      return 2;
    },
    begin(item, props) {
      const st = state(item);
      let text = null;
      if (!st.active && props && typeof props.get === 'function') {
        const v = props.get('ActualText');
        if (typeof v === 'string') text = decode(v);
      }
      const entry = {};
      st.stack.push(entry);
      if (text !== null) st.active = { entry, text, used: false };
    },
    end(item) {
      const st = item.folioAT;
      if (!st || !st.stack.length) return;
      const entry = st.stack.pop();
      if (st.active && st.active.entry === entry) {
        const a = st.active;
        st.active = null;
        // a note holding marks only: its text where the first of them was drawn
        if (!a.used && a.pending && a.text && Array.isArray(item.items)) {
          const p = a.pending;
          item.items.push({
            str: a.text, dir: RTL.test(a.text) ? 'rtl' : 'ltr', width: 0, height: Math.abs(p.height) || 0,
            transform: p.transform, fontName: p.fontName, hasEOL: false,
          });
        }
      }
    },
    // The text a glyph adds: the note's text for the first glyph inside, null for the rest.
    // The piece of text stretches over every glyph inside, wherever the PDF moved to draw
    // it (a vowel mark is often drawn first, off to one side of its letter).
    uni(holder, g, piece, cur) {
      const unicode = g && typeof g === 'object' ? g.unicode : g;
      // A piece of text that starts with a vowel mark (drawn before its letter, raised or
      // lowered to sit on it) takes its baseline from the letter: ءً was put on a line of
      // its own, below the one it belongs to.
      try {
        if (piece.folioLeadOf !== piece.transform) {
          piece.folioLeadOf = piece.transform; // a new piece of text
          piece.folioLead = isMark(g);
        } else if (piece.folioLead && !isMark(g)) {
          piece.folioLead = false;
          const t = cur();
          const s = piece.transform;
          if (s && !t[1] && !t[2] && !s[1] && !s[2] && t[5] !== s[5]) {
            piece.transform = [s[0], s[1], s[2], s[3], s[4], t[5]];
            piece.folioLeadOf = piece.transform;
          }
        }
      } catch { /* keep where PDF.js put it */ }
      this.spaceAdv = 0;
      const a = holder.folioAT && holder.folioAT.active;
      if (!a) {
        if (typeof unicode === 'string' && unicode && !this.mark) this.last = unicode;
        return unicode;
      }
      if (!this.mark) {
        try {
          const t = cur();
          const s = piece.transform;
          if (s && piece.textAdvanceScale && !t[1] && !t[2] && !s[1] && !s[2] && t[0] > 0) {
            const need = (t[4] - s[4]) / piece.textAdvanceScale;
            if (need > piece.width) piece.width = need;
          }
        } catch { /* leave its width as PDF.js measured it */ }
      }
      if (a.used) return null;
      a.used = true;
      if (a.text) this.last = a.text;
      return a.text;
    },
    cont(item) {
      const a = item.folioAT && item.folioAT.active;
      return !!(a && a.used);
    },
    // A dot or vowel mark drawn before its letter inside a note (Noto Naskh draws ف as a
    // dotless body and a dot, the dot first and from another font): it is passed over, so
    // the note's text goes with the letter, where the words around it are measured from.
    drop(item, cur, ts, cs) {
      const a = item.folioAT && item.folioAT.active;
      if (!a || a.used || !this.mark) return false;
      try {
        const t = cur().slice();
        a.pending ||= { transform: t, fontName: ts && ts.loadedName, height: Math.hypot(t[2], t[3]) };
        // the spacing after it still applies (LibreOffice moves on from such a mark with it)
        if (cs) {
          if (ts.font && ts.font.vertical) ts.translateTextMatrix(0, -cs);
          else ts.translateTextMatrix(cs * ts.textHScale, 0);
        }
      } catch { /* none */ }
      return true;
    },
  };
}

// Glyphs the PDF's own text map leaves out (Arabic ligatures like لا and لم, a vowel-mark
// pair, a kashida): PDF.js shows the glyph's number in their place, as a letter or sign
// ("س$حً ا", "اVبكر", "وصوk"), or as a tab that reads as a space. These are looked up in
// the font itself first: its Unicode table, which often lists such ligatures among the
// Arabic presentation forms, and its glyph names. A glyph still unknown becomes a tag
// (which glyph of which font) that flowing text draws with the PDF's own font, and that
// other uses of the text leave out. Runs inside the worker.
function folioUnknown() {
  const S = '࡫';
  const E = '࡬';
  const SEP = '࡭';
  const ZERO = '࡮';
  const DIGITS = '޲޳޴޵޶޷޸޹޺޻޼޽޾޿߻߼';
  const hex = (n) => n.toString(16).split('').map((c) => DIGITS[parseInt(c, 16)]).join('');
  const NAMES = {
    alef: 'ا', alefhamzaabove: 'أ', alefhamzabelow: 'إ', alefmadda: 'آ', alefmaddaabove: 'آ',
    alefwasla: 'ٱ', beh: 'ب', teh: 'ت', theh: 'ث', jeem: 'ج', hah: 'ح', khah: 'خ',
    dal: 'د', thal: 'ذ', reh: 'ر', zain: 'ز', seen: 'س', sheen: 'ش', sad: 'ص',
    dad: 'ض', tah: 'ط', zah: 'ظ', ain: 'ع', ghain: 'غ', feh: 'ف', qaf: 'ق',
    kaf: 'ك', lam: 'ل', meem: 'م', noon: 'ن', heh: 'ه', waw: 'و', yeh: 'ي',
    alefmaksura: 'ى', tehmarbuta: 'ة', hamza: 'ء', wawhamzaabove: 'ؤ', yehhamzaabove: 'ئ',
    tatweel: 'ـ', kashida: 'ـ', fathatan: 'ً', dammatan: 'ٌ', kasratan: 'ٍ', fatha: 'َ',
    damma: 'ُ', kasra: 'ِ', shadda: 'ّ', sukun: 'ْ', peh: 'پ', tcheh: 'چ',
    jeh: 'ژ', veh: 'ڤ', gaf: 'گ', keheh: 'ک', farsiyeh: 'ی',
  };
  // gid -> lowest Unicode code point the font's own cmap gives it (private use left out)
  function readCmap(bytes) {
    const rev = new Map();
    if (!bytes || bytes.length < 4) return rev;
    const u16 = (o) => (bytes[o] << 8) | bytes[o + 1];
    const u32 = (o) => ((bytes[o] << 24) >>> 0) + (bytes[o + 1] << 16) + (bytes[o + 2] << 8) + bytes[o + 3];
    const add = (cp, gid) => {
      if (!gid || cp < 0x20 || (cp >= 0xE000 && cp <= 0xF8FF) || cp > 0x10FFFF) return;
      const had = rev.get(gid);
      if (had === undefined || cp < had) rev.set(gid, cp);
    };
    const n = u16(2);
    for (let i = 0; i < n; i++) {
      const rec = 4 + i * 8;
      if (rec + 8 > bytes.length) break;
      const pid = u16(rec);
      const eid = u16(rec + 2);
      if (!(pid === 0 || (pid === 3 && (eid === 1 || eid === 10)))) continue;
      const off = u32(rec + 4);
      if (off + 4 > bytes.length) continue;
      const fmt = u16(off);
      try {
        if (fmt === 4) {
          const segX2 = u16(off + 6);
          const ends = off + 14;
          const starts = ends + segX2 + 2;
          const deltas = starts + segX2;
          const ranges = deltas + segX2;
          for (let s = 0; s < segX2; s += 2) {
            const end = u16(ends + s);
            const start = u16(starts + s);
            const delta = u16(deltas + s);
            const ro = u16(ranges + s);
            if (start > end || end - start > 0x4000) continue;
            for (let c = start; c <= end && c !== 0xFFFF; c++) {
              let g;
              if (!ro) g = (c + delta) & 0xFFFF;
              else {
                const at = ranges + s + ro + (c - start) * 2;
                if (at + 2 > bytes.length) continue;
                g = u16(at);
                if (g) g = (g + delta) & 0xFFFF;
              }
              add(c, g);
            }
          }
        } else if (fmt === 12) {
          const groups = u32(off + 12);
          for (let k = 0; k < groups && off + 16 + k * 12 + 12 <= bytes.length; k++) {
            const at = off + 16 + k * 12;
            const start = u32(at);
            const end = u32(at + 4);
            const g0 = u32(at + 8);
            if (end - start > 0x4000) continue;
            for (let c = start; c <= end; c++) add(c, g0 + (c - start));
          }
        } else if (fmt === 6) {
          const first = u16(off + 6);
          const count = u16(off + 8);
          for (let k = 0; k < count; k++) add(first + k, u16(off + 10 + k * 2));
        }
      } catch { /* a damaged table: what was read stays */ }
    }
    return rev;
  }
  // "uni06440627", "u1EE00", "lam_alef.fina", "afii57444" … -> text, or '' when unsure
  function nameText(name, glyphs) {
    const base = String(name).split('.')[0];
    if (!base || base === '.notdef') return '';
    // Arabic fonts' own names first ("lam_alef"): the standard glyph list reads "alef" as
    // the Hebrew letter
    const key = (part) => part.toLowerCase().replace(/[-_]?(ar|arab|arabic)$/, '').replace(/[^a-z]/g, '');
    const parts = base.split('_');
    if (parts.every((part) => NAMES[key(part)] !== undefined)) return parts.map((part) => NAMES[key(part)]).join('');
    let out = '';
    for (const part of parts) {
      let m;
      if ((m = /^uni((?:[0-9A-F]{4})+)$/.exec(part))) {
        for (let i = 0; i < m[1].length; i += 4) out += String.fromCodePoint(parseInt(m[1].slice(i, i + 4), 16));
      } else if ((m = /^u([0-9A-F]{4,6})$/.exec(part))) {
        out += String.fromCodePoint(parseInt(m[1], 16));
      } else if (glyphs && typeof glyphs[part] === 'number' && glyphs[part] > 0) {
        out += String.fromCodePoint(glyphs[part]);
      } else {
        const k = key(part);
        if (NAMES[k] === undefined) return '';
        out += NAMES[k];
      }
    }
    return out;
  }
  return {
    S, E, SEP, ZERO, DIGITS,
    // Called as PDF.js builds a TrueType font, before it renumbers the glyphs for display.
    stash(font, codeToGid, tables, props, glyphList) {
      try {
        font.folioUnk = {
          gid: codeToGid,
          cmap: tables && tables.cmap && tables.cmap.data ? tables.cmap.data : null,
          names: props && Array.isArray(props.glyphNames) ? props.glyphNames : null,
          glyphList,
          rev: undefined,
        };
      } catch { /* no recovery for this font */ }
    },
    recover(font, code) {
      const st = font && font.folioUnk;
      if (!st) return '';
      const gid = st.gid ? st.gid[code] : undefined;
      if (typeof gid !== 'number' || gid <= 0) return '';
      if (st.rev === undefined) st.rev = readCmap(st.cmap);
      const cp = st.rev.get(gid);
      if (cp) return String.fromCodePoint(cp);
      const name = st.names && st.names[gid];
      if (!name) return '';
      let list = null;
      try { list = typeof st.glyphList === 'function' ? st.glyphList() : null; } catch { list = null; }
      return nameText(name, list);
    },
    tag(font, code, width) {
      const fc = font && font.toFontChar ? font.toFontChar[code] : undefined;
      if (typeof fc !== 'number' || font.isType3Font) return '';
      return S + hex(fc) + SEP + hex(code) + (width ? '' : ZERO) + E;
    },
    // A glyph's text: its own entry in the text map; failing that, what the font says;
    // failing that, a tag. (A glyph the map gives no text at all gets none.)
    uni(font, code, width) {
      const map = font && font.toUnicode;
      if (!map) return code;
      const identity = !map._map && typeof map.firstChar === 'number';
      if (!identity && typeof map.has === 'function' && map.has(code)) {
        const v = map.get(code);
        return typeof v === 'string' ? v : (v || code);
      }
      const found = this.recover(font, code);
      if (found) return found;
      if (identity) return map.get(code) || code;
      return this.tag(font, code, width) || '';
    },
  };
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
      + `var __folioAT=(${folioActualText})();\nvar __folioUnk=(${folioUnknown})();\n`
      + code.replace(at, (m, a, b) => `function runBidiTransform(${a}){let ${b}=${a}.str.map(__folioGlyph).join("");`);
    // glyphs missing from the text map: what the font says, or a tag (see folioUnknown)
    const toUni = /(\w+)=this\.widths\[(\w+)\];"number"!=typeof \1&&\(\1=this\.defaultWidth\);const (\w+)=this\.vmetrics\?\.\[\2\];let (\w+)=this\.toUnicode\.get\((\w+)\)\|\|\5;/;
    const stashAt = /if\(!(\w+)\.cssFontInfo\)\{const (\w+)=adjustMapping\((\w+),hasGlyph,(\w+),this\.toUnicode\);this\.toFontChar=\2\.toFontChar;(\w+)\.cmap=\{tag:"cmap"/;
    if (toUni.test(fixed)) {
      fixed = fixed.replace(toUni, '$1=this.widths[$2];"number"!=typeof $1&&($1=this.defaultWidth);const $3=this.vmetrics?.[$2];let $4=__folioUnk.uni(this,$5,$1);');
      const sm = stashAt.exec(fixed);
      if (sm) {
        const lists = [...fixed.slice(0, sm.index).matchAll(/\(0,(\w+)\.getGlyphsUnicode\)\(\)/g)];
        const list = lists.length ? `()=>(0,${lists[lists.length - 1][1]}.getGlyphsUnicode)()` : 'null';
        fixed = fixed.replace(stashAt, (m, props, res, map, zero, tables) => `__folioUnk.stash(this,${map},${tables},${props},${list});${m}`);
      }
    }
    // (the text state and current item are named differently in each build: read them off)
    const names = /if\(!(\w+)\.font\|\|!(\w+)\.prevTransform\)return!0;/.exec(fixed);
    const loop = /const (\w+)=\w+\[\w+\],\{category:(\w+)\}=\1;/.exec(fixed);
    const markAt = /if\(!(\w+)\.isZeroWidthDiacritic&&!compareWithLastPosition\((\w+)\)\)/;
    if (names && loop && markAt.test(fixed)) {
      const item = names[2];
      // actual text: where marked content begins and ends, and what each glyph adds. The
      // notes are kept on the page's text content object (the switch over drawing commands
      // reuses other short names), which the glyph loop reads as __fat.
      const tcName = /(\w+)\.items\.push\(\{type:"beginMarkedContent",/.exec(fixed);
      const bmc = /(case \w+\.OPS\.beginMarkedContent:flushTextContentItem\(\);)/;
      const bdc = /(case \w+\.OPS\.beginMarkedContentProps:flushTextContentItem\(\);)(if\(\w+\)\{\w+\.level\+\+;let \w+=null;(\w+)\[1\]instanceof)/;
      const emc = /(case \w+\.OPS\.endMarkedContent:flushTextContentItem\(\);)/;
      const build = /(function buildTextContentItem\(\{chars:\w+,extraSpacing:\w+\}\)\{)/;
      const glyph = /const (\w+)=(\w+)\.unicode;saveLastChar\(\1\)&&(\w+)\.str\.push\(" "\);\3\.str\.push\(\1\);/;
      const space = /\{(\w+)\+=(\w+)\+(\w+)\.wordSpacing;\3\.translateTextMatrix\(\1\*\3\.textHScale,0\)\}saveLastChar\(" "\);continue\}/;
      const invisible = new RegExp(`if\\(${loop[2]}\\.isInvisibleFormatMark\\)continue;`);
      const white = new RegExp(`if\\(${loop[2]}\\.isWhitespace\\)\\{`);
      const zeroWidth = new RegExp(`${loop[2]}\\.isZeroWidthDiacritic&&\\((\\w+)=0\\);`);
      const inFlow = /(function addFakeSpaces\((\w+),\w+,(\w+)\)\{)(if\(\3\*(\w+)\.spaceInFlowMin<=\2&&\2<=\3\*\5\.spaceInFlowMax\)\{)/;
      const emptyWs = /(else if\(!addFakeSpaces\((\w+),(\w+)\.prevTransform,\w+\)\)if\(0===\3\.str\.length)(\)\{resetLastChars\(\);pushWhitespace\(\{width:Math\.abs\(\2\)\}\)\})/;
      const at2 = !!tcName && [bmc, bdc, emc, build, glyph, space, invisible, white, zeroWidth].every((r) => r.test(fixed));
      const gaps = at2 && inFlow.test(fixed) && emptyWs.test(fixed);
      const font = `${names[1]}.font`;
      const spacing = /let (\w+)=\w+\.charSpacing\+\(\w+\+1===\w+\?\w+:0\)/.exec(fixed);
      fixed = fixed.replace(markAt, (m, cat, dim) => (cat !== loop[2] ? m
        : `if(${at2 ? `__folioAT.see(__fat,${loop[1]},${font})&&(__folioAT.drop(__fat,getCurrentTextTransform,${names[1]},${spacing ? spacing[1] : 0})||!__folioAT.cont(__fat)&&` : '('}`
          + `!(${cat}.isZeroWidthDiacritic&&${at2 ? '!__folioAT.on(__fat)&&' : ''}!__folioMarkOffLine(getCurrentTextTransform(),${item}.prevTransform))`
          + `&&!__folioCmp(${loop[1]},${dim},${item},getCurrentTextTransform,()=>compareWithLastPosition(${dim})${at2 ? ',__folioAT.on(__fat)' : ''})))`));
      if (at2) {
        const tc = tcName[1];
        fixed = fixed
          .replace(bmc, `$1__folioAT.begin(${tc},null);`)
          .replace(bdc, `$1__folioAT.begin(${tc},$3[1]);$2`)
          .replace(emc, `$1__folioAT.end(${tc});`)
          .replace(build, `$1const __fat=${tc};`)
          .replace(glyph, 'const $1=__folioAT.uni(__fat,$2,$3,getCurrentTextTransform);if($1!==null){saveLastChar($1)&&$3.str.push(" ");$3.str.push($1)}')
          .replace(space, '{$1+=$2+$3.wordSpacing;$3.translateTextMatrix($1*$3.textHScale,0)}__folioAT.cont(__fat)||saveLastChar(" ");__folioAT.sp(__fat,$1*$3.textHScale);continue}')
          .replace(invisible, `if(${loop[2]}.isInvisibleFormatMark&&!__folioAT.on(__fat))continue;`)
          .replace(white, `if(${loop[2]}.isWhitespace&&!__folioAT.wsText(__fat)){`)
          .replace(zeroWidth, `${loop[2]}.isZeroWidthDiacritic&&!__folioAT.on(__fat)&&($1=0);`);
        if (gaps) {
          fixed = fixed
            .replace(inFlow, (m, head, e, a, cond, it) => `${head}const __fg=__folioAT.gap(${e},${it});if(__fg===1)return!1;if(__fg!==2&&${cond.slice(3)}`)
            .replace(emptyWs, '$1&&!__folioAT.lastKern$4');
        }
      }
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
    // (before anything reads text: selection, search and read aloud get it without tags)
    try { patchTextContent(Object.getPrototypeOf(await doc.getPage(1))); } catch { /* read as shipped */ }
    return { doc, password: used };
  } catch (e) {
    if (cancelled) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
    if (e?.name === 'PasswordException') throw Object.assign(new Error(t('This PDF needs a password.')), { code: 'password' });
    if (e?.name === 'InvalidPDFException') throw Object.assign(new Error(t('This file isn’t a readable PDF.')), { code: 'invalid' });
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
      flat.push({ title: (it.title || '').trim() || t('Untitled section'), dest: it.dest, url: it.url || null, level, page: await resolve(it.dest) });
      if (it.items?.length) await walk(it.items, level + 1);
    }
  };
  await walk(outline, 0);
  return flat;
}

// ---- glyphs missing from a PDF's text map ---------------------------------------------
// The worker tags such a glyph (see folioUnknown): which glyph of the item's font it is.
// Selection, search and read aloud leave the tags out; flowing text asks for them and
// gets one private character per glyph, which it draws with the PDF's own font.
const TAG = /࡫([޲-޿߻߼]+)࡭([޲-޿߻߼]+)(࡮?)࡬/g;
const TAG_DIGITS = '޲޳޴޵޶޷޸޹޺޻޼޽޾޿߻߼';
const tagNumber = (s) => parseInt([...s].map((c) => TAG_DIGITS.indexOf(c).toString(16)).join(''), 16);
const GLYPH_BASE = 0xF0000;
const glyphKeys = new Map();
const glyphList = [];
const GLYPH_CHAR = /[\u{F0000}-\u{FFFFD}]/u;

function untag(str) {
  return str.indexOf('࡫') === -1 ? str : str.replace(TAG, '');
}

// A tag becomes one private character standing for that glyph (a vowel mark drawn on its
// own, with no width, is left out: it can't be put back on its letter).
function tagsToGlyphs(str, family) {
  if (str.indexOf('࡫') === -1) return str;
  return str.replace(TAG, (m, fc, code, zero) => {
    if (zero || !family) return '';
    const key = `${family}|${tagNumber(fc)}`;
    let n = glyphKeys.get(key);
    if (n === undefined) {
      n = glyphList.length;
      if (n > 0xFFFD) return '';
      glyphList.push({ family, ch: String.fromCodePoint(tagNumber(fc)) });
      glyphKeys.set(key, n);
    }
    return String.fromCodePoint(GLYPH_BASE + n);
  });
}

let pagePatched = false;
function patchTextContent(proto) {
  if (pagePatched || !proto || typeof proto.streamTextContent !== 'function') return;
  pagePatched = true;
  const plain = proto.streamTextContent;
  proto.streamTextContent = function streamTextContent(params = {}) {
    const stream = plain.call(this, params);
    if (params && params.folioRaw) return stream;
    try {
      return stream.pipeThrough(new TransformStream({
        transform(chunk, ctrl) {
          for (const it of chunk?.items || []) if (typeof it.str === 'string') it.str = untag(it.str);
          ctrl.enqueue(chunk);
        },
      }));
    } catch {
      return stream;
    }
  };
}

const loadedFamilies = new Set();
function fontLoaded(family) {
  if (loadedFamilies.has(family)) return true;
  try {
    for (const f of document.fonts) {
      if (f.family.replace(/^["']|["']$/g, '') === family && f.status === 'loaded') { loadedFamilies.add(family); return true; }
    }
  } catch { /* no font list */ }
  return false;
}

// What a glyph looks like, from its ink: a flat bar (a kashida, which only stretched the
// line to justify it), nothing at all (a space), or anything else.
let glyphCtx = null;
function glyphShape(g) {
  if (g.shape) return g.shape;
  let shape = 'glyph';
  try {
    glyphCtx ||= document.createElement('canvas').getContext('2d');
    glyphCtx.font = `100px "${g.family}"`;
    const m = glyphCtx.measureText(g.ch);
    const h = (m.actualBoundingBoxAscent || 0) + (m.actualBoundingBoxDescent || 0);
    const w = (m.actualBoundingBoxRight || 0) + (m.actualBoundingBoxLeft || 0);
    if (h <= 0.5 && w <= 0.5) shape = m.width > 10 ? 'space' : 'none';
    else if (h < 14 && w > h * 1.5) shape = 'bar';
  } catch { /* draw it */ }
  g.shape = shape;
  return shape;
}

// Once the fonts are in: a kashida goes, a blank glyph becomes a space, so the words read
// whole for search and speech as well as on screen.
function settleGlyphs(items) {
  for (const it of items) {
    if (typeof it.str !== 'string' || !GLYPH_CHAR.test(it.str)) continue;
    it.str = it.str.replace(/[\u{F0000}-\u{FFFFD}]/gu, (ch) => {
      const g = glyphList[ch.codePointAt(0) - GLYPH_BASE];
      if (!g || !fontLoaded(g.family)) return ch;
      const shape = glyphShape(g);
      return shape === 'glyph' ? ch : shape === 'space' ? ' ' : '';
    });
  }
}

/**
 * Text with glyph characters split out: returns [string | { family, ch }], or the text
 * itself when it has none. A glyph whose font isn't loaded is left out, as is a kashida.
 */
export function splitGlyphs(text) {
  if (!text || !GLYPH_CHAR.test(text)) return text;
  const out = [];
  let buf = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= GLYPH_BASE && cp <= 0xFFFFD) {
      const g = glyphList[cp - GLYPH_BASE];
      if (!g || !fontLoaded(g.family)) continue;
      const shape = glyphShape(g);
      if (shape === 'space') buf += ' ';
      if (shape !== 'glyph') continue;
      if (buf) out.push(buf);
      buf = '';
      out.push(g);
      continue;
    }
    buf += ch;
  }
  if (buf) out.push(buf);
  return out.length === 1 && typeof out[0] === 'string' ? out[0] : out;
}

/** The text with glyph characters left out (for speech, search and copying). */
export function withoutGlyphs(text) {
  return text && GLYPH_CHAR.test(text) ? text.replace(/[\u{F0000}-\u{FFFFD}]/gu, '') : text;
}

// ---- text ----------------------------------------------------------------------

const rawCache = new WeakMap();
const textCache = new WeakMap();
const paraCache = new WeakMap();
const perDoc = (cache, doc) => {
  let m = cache.get(doc);
  if (!m) { m = new Map(); cache.set(doc, m); }
  return m;
};

// The page's text as the PDF holds it, with whether it can be read (need: see textNeed).
function rawPageText(doc, pageNumber) {
  const m = perDoc(rawCache, doc);
  if (!m.has(pageNumber)) {
    m.set(pageNumber, doc.getPage(pageNumber).then(async (page) => {
      patchTextContent(Object.getPrototypeOf(page));
      const tc = await page.getTextContent({ folioRaw: true });
      let tagged = false;
      for (const it of tc.items) {
        if (typeof it.str === 'string' && it.str.indexOf('࡫') !== -1) {
          tagged = true;
          it.str = tagsToGlyphs(it.str, it.fontName);
        }
      }
      // The PDF's fonts, to draw those glyphs with: PDF.js loads them as it reads the
      // page's drawing commands (at most a few seconds: the text comes first).
      if (tagged) {
        await Promise.race([
          page.getOperatorList().catch(() => null).then(() => document.fonts?.ready),
          new Promise((r) => setTimeout(r, 4000)),
        ]).catch(() => null);
        settleGlyphs(tc.items);
      }
      return { items: tc.items, styles: tc.styles || {}, view: page.view, rotate: page.rotate || 0, need: textNeed(tc.items) };
    }).catch(() => ({ items: [], styles: {}, view: [0, 0, 612, 792], rotate: 0, need: '' })));
  }
  return m.get(pageNumber);
}

/**
 * The page's text: { items, styles, view, rotate, need, ocr }. When the PDF's own text
 * can't be read (need), it's the text recognized from the page's picture once that has
 * been done (ocr: true; placed on the page as shown, so rotate is 0), and no junk before.
 */
export function getPageText(doc, pageNumber) {
  const m = perDoc(textCache, doc);
  if (!m.has(pageNumber)) {
    m.set(pageNumber, rawPageText(doc, pageNumber).then(async (raw) => {
      if (!raw.need) return raw;
      const saved = await savedOcr(doc, pageNumber).catch(() => null);
      if (saved) return { items: saved.items, styles: {}, view: saved.view, rotate: 0, need: raw.need, ocr: true };
      return raw.need === 'garbage' ? { ...raw, items: [] } : raw;
    }));
  }
  return m.get(pageNumber);
}

// ---- pages whose own text can't be read ------------------------------------------------

const SCRIPT_OF = [
  ['latin', /\p{sc=Latin}/u], ['arabic', /\p{sc=Arabic}/u], ['hebrew', /\p{sc=Hebrew}/u], ['cyrillic', /\p{sc=Cyrillic}/u],
  ['greek', /\p{sc=Greek}/u], ['cjk', /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u],
];
const scriptOf = (ch) => (SCRIPT_OF.find(([, re]) => re.test(ch)) || ['other'])[0];

// How much a run of letters looks like a word: 1 for a word, less for what isn't one.
function wordScore(tok) {
  const letters = tok.match(/\p{L}/gu) || [];
  if (new Set(letters.map(scriptOf)).size > 1) return 0; // scripts mixed inside a word
  if (/\p{N}/u.test(tok)) return 0.5; // letters and digits mixed ("i1", "4b")
  if (letters.length < 2 || scriptOf(letters[0]) !== 'latin') return 1;
  if (/\p{Ll}\p{Lu}/u.test(tok) || /^\p{Lu}{2,}\p{Ll}/u.test(tok)) return 0.5; // "jXu", "OLo"
  const accented = letters.filter((c) => c > '¿').length;
  if (letters.length >= 3 && accented * 2 > letters.length) return 0.3; // "ÇáÔÚÑ"
  if (letters.length >= 5 && !/[aeiouyà-ÿ]/i.test(tok) && !/^\p{Lu}+$/u.test(tok)) return 0.5; // no vowels
  return 1;
}

/**
 * Whether a page's text can be read: '' when it can, 'empty' when there's (almost) none
 * (a scan, a picture), 'garbage' when its letters make no words (old fonts that map their
 * glyphs to the wrong characters: an Arabic book that reads "OLo.i½1 ~4").
 */
export function textNeed(items) {
  let text = '';
  for (const it of items) if (typeof it.str === 'string') text += it.str + ' ';
  text = text.replace(/[\u{F0000}-\u{FFFFD}]/gu, ''); // glyphs drawn with the PDF's font
  const letters = countOf(text, /\p{L}/gu);
  if (letters < 12) return 'empty';
  let good = 0;
  let all = 0;
  for (const tok of text.split(/[\s\p{P}\p{S}\p{No}\p{C}]+/u)) {
    const n = countOf(tok, /\p{L}/gu);
    if (!n) continue;
    all += n;
    good += n * wordScore(tok);
  }
  // symbols, odd numbers (½ ±) and unmapped characters, which writing rarely uses much
  const odd = countOf(text, /[\p{S}\p{No}\p{Co}\uFFFD\u0000-\u0008\u000E-\u001F]/gu);
  return all && (good / all < 0.6 || odd > letters * 0.2) ? 'garbage' : '';
}

const sampleCache = new WeakMap();
function samplePages(doc) {
  if (!sampleCache.has(doc)) {
    const n = doc.numPages;
    const picks = [...new Set([1, 2, 3, Math.ceil(n * 0.25), Math.ceil(n * 0.5), Math.ceil(n * 0.75), n - 1, n])]
      .filter((p) => p >= 1 && p <= n);
    sampleCache.set(doc, Promise.all(picks.map((p) => rawPageText(doc, p))));
  }
  return sampleCache.get(doc);
}

/** True when most of a book's pages hold no readable text of their own (a scanned book). */
export async function bookNeedsOcr(doc) {
  const sample = await samplePages(doc);
  return sample.filter((r) => r.need).length >= Math.ceil(sample.length * 0.6);
}

// ---- reading pages from their pictures -----------------------------------------------------

const OCR_DPI = 200; // what line finding copes with best for book-sized text
const docKey = (doc) => doc.fingerprints?.[0] || `pages-${doc.numPages}`;

// Recognized pages are kept (by book, page and language) so each is read only once.
let ocrDbP = null;
function ocrDb() {
  ocrDbP ||= new Promise((resolve) => {
    try {
      const req = indexedDB.open('folio-ocr', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('pages');
        req.result.createObjectStore('books');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return ocrDbP;
}
async function idb(store, mode, fn) {
  const db = await ocrDb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}
const ocrMem = new Map();

const hints = new WeakMap();
/** What the book is called: a clue to its language when its own text can't tell. */
export function setOcrHint(doc, title) {
  if (doc) hints.set(doc, String(title || ''));
}

// The language of the text a book does hold (its readable pages), if there's enough.
function languageOfText(text) {
  const n = (re) => countOf(text, re);
  const counts = [
    ['ara', n(/\p{sc=Arabic}/gu)], ['lat', n(/\p{sc=Latin}/gu)], ['heb', n(/\p{sc=Hebrew}/gu)], ['rus', n(/\p{sc=Cyrillic}/gu)],
    ['cjk', n(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu)], ['hin', n(/\p{sc=Devanagari}/gu)],
  ].sort((a, b) => b[1] - a[1]);
  const [best, count] = counts[0];
  if (count < 40) return '';
  if (best === 'ara') return n(/[پچژگ]/g) > count * 0.003 ? 'fas' : 'ara'; // letters Persian has
  if (best === 'cjk') return guessLanguage(text);
  if (best === 'lat') {
    const mine = guessLanguage('');
    return ['eng', 'fra', 'deu', 'spa', 'ita', 'por', 'nld', 'tur', 'ind'].includes(mine) ? mine : 'eng';
  }
  return best;
}

const langCache = new WeakMap();
/** The language(s) this book's pages are recognized in, e.g. 'ara' or 'ara+eng'. */
export function ocrLanguage(doc) {
  if (!langCache.has(doc)) {
    langCache.set(doc, (async () => {
      const saved = await idb('books', 'readonly', (s) => s.get(docKey(doc)));
      if (saved?.lang) return saved.lang;
      const sample = await samplePages(doc);
      const text = sample.filter((r) => !r.need).map((r) => itemsToPlainText(r.items)).join(' ');
      return languageOfText(text) || guessLanguage(hints.get(doc) || '');
    })().catch(() => guessLanguage(hints.get(doc) || '')));
  }
  return langCache.get(doc);
}

/** Recognize this book's pages in another language (pages already read are read again). */
export async function setOcrLanguage(doc, lang) {
  if (lang === (await ocrLanguage(doc))) return;
  const key = docKey(doc);
  langCache.set(doc, Promise.resolve(lang));
  await idb('books', 'readwrite', (s) => s.put({ lang }, key));
  dropOcr((k) => k.startsWith(key + '|'));
  textCache.delete(doc);
  lineCache.delete(doc);
  paraCache.delete(doc);
}

async function savedOcr(doc, n) {
  const key = `${docKey(doc)}|${n}|${await ocrLanguage(doc)}`;
  if (ocrMem.has(key)) return ocrMem.get(key);
  const v = await idb('pages', 'readonly', (s) => s.get(key));
  if (v?.items) ocrMem.set(key, v);
  return v?.items ? v : null;
}

// Its new text replaces what was known about the page (and the pages beside it, whose
// running heads were matched against it).
function forgetPage(doc, n) {
  textCache.get(doc)?.delete(n);
  lineCache.get(doc)?.delete(n);
  for (let q = n - 2; q <= n + 2; q++) paraCache.get(doc)?.delete(q);
}

const ocrWatchers = new Map();
/** Follow the recognition of a page: fn(progress 0..1, stage). Returns a function to stop. */
export function watchOcr(doc, n, fn) {
  const k = `${docKey(doc)}|${n}`;
  if (!ocrWatchers.has(k)) ocrWatchers.set(k, new Set());
  ocrWatchers.get(k).add(fn);
  return () => {
    const set = ocrWatchers.get(k);
    set?.delete(fn);
    if (set && !set.size) ocrWatchers.delete(k);
  };
}

/**
 * Recognize a page's text from its picture, after the pages already waiting (before them
 * when urgent). Resolves once getPageText and pageParagraphs give the page's new text.
 */
export async function ocrPage(doc, n, { urgent = false } = {}) {
  const lang = await ocrLanguage(doc);
  if (await savedOcr(doc, n)) { forgetPage(doc, n); return; }
  const k = `${docKey(doc)}|${n}`;
  const report = (progress, stage) => ocrWatchers.get(k)?.forEach((f) => f(progress, stage));
  report(0, 'waiting');
  await enqueueOcr(`${k}|${lang}`, async () => {
    const res = await recognizePage(doc, n, lang, report);
    ocrMem.set(`${k}|${lang}`, res);
    await idb('pages', 'readwrite', (s) => s.put(res, `${k}|${lang}`));
    forgetPage(doc, n);
  }, { urgent });
}

/** Leave out a page still waiting to be recognized (it's no longer on screen). */
export async function dropOcrPage(doc, n) {
  dropOcr(`${docKey(doc)}|${n}|${await ocrLanguage(doc)}`);
}

/** pageParagraphs, recognizing the page from its picture first when that's how it can be read. */
export async function readableParagraphs(doc, n) {
  const paras = await pageParagraphs(doc, n);
  if (!paras.need || paras.ocr) return paras;
  if (paras.need !== 'garbage' && !(await bookNeedsOcr(doc))) return paras;
  try { await ocrPage(doc, n, { urgent: true }); } catch { return paras; }
  return pageParagraphs(doc, n);
}

// The page as a grey picture for the recognizer (PGM: a short header, a byte a pixel).
async function pageImage(page, scale) {
  const vp = page.getViewport({ scale });
  const w = Math.max(1, Math.round(vp.width));
  const h = Math.max(1, Math.round(vp.height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const px = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 0;
  canvas.height = 0;
  const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
  const pgm = new Uint8Array(head.length + w * h);
  pgm.set(head);
  for (let i = 0, j = head.length; i < px.length; i += 4, j++) pgm[j] = (px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8;
  return { pgm, width: w, height: h };
}

async function recognizePage(doc, n, langs, report) {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const most = Math.min(3200 / Math.max(base.width, base.height), Math.sqrt(6e6 / (base.width * base.height)));
  const read = async (scale, stage) => {
    const img = await pageImage(page, scale);
    const r = await recognizeImage(img.pgm, { langs, dpi: 72 * scale, report: (p, s) => report(p, s === 'reading' ? stage : s) });
    return { ...r, scale, height: img.height };
  };
  const scale = Math.min(OCR_DPI / 72, most);
  let best = await read(scale, 'reading');
  // Finding lines is fussy about the size of the text: a poor read gets a second look,
  // larger (or smaller, when the page is as large as it can be already).
  if (best.lines.length && best.conf < 70) {
    const other = await read(scale * 1.3 <= most ? scale * 1.3 : scale * 0.8, 'checking');
    const chars = (r) => r.lines.reduce((k, l) => k + l.text.length, 0);
    if (other.conf > best.conf && chars(other) > chars(best) * 0.7) best = other;
  }
  return { items: ocrItems(best), view: [0, 0, base.width, base.height], conf: Math.round(best.conf), lang: langs, at: Date.now() };
}

// Recognized lines as text items, in points from the bottom left of the page as shown.
function ocrItems({ lines, scale, height }) {
  const ems = lines.map((l) => (l.size || (l.y1 - l.y0) / 1.3) / scale);
  const sorted = [...ems].sort((a, b) => a - b);
  const usual = sorted[Math.floor((sorted.length - 1) / 2)] || 10;
  return lines.map((l, i) => {
    // Sizes measured from letters are rough (they depend on which tall and deep letters a
    // line has): only much bigger (a title) or much smaller (a page number) counts.
    const r = ems[i] / usual;
    const em = r >= 1.6 || r < 0.75 ? ems[i] : usual;
    return {
      str: l.text, dir: textDirection(l.text) || 'ltr', width: (l.x1 - l.x0) / scale, height: em,
      transform: [em, 0, 0, em, l.x0 / scale, (height - l.base) / scale], fontName: '', hasEOL: true,
    };
  });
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
const SHORT = /(?:^|[\s(\u201C\u2018"'])(?:Mr|Mrs|Ms|Dr|St|Mme|Mlle|Messrs|Prof|Capt|Col|Gen|Lt|Sgt|Rev|Hon|\p{Lu})\.$/u; // "Mr." ends no sentence
const MARKS = /\s+(?=[\u064B-\u065F\u0670\u06D6-\u06ED])/g; // a vowel mark belongs to the letter before it
// Text that is only vowel marks or accents (drawn above or below a line, but part of it).
// Tatweel (ـ, which stretches Arabic words to justify lines) counts with them.
const ONLY_MARKS = /^[\s\u0000\u0300-\u036F\u0591-\u05C7\u0610-\u061A\u0640\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08FF]*$/;

const LEADER = /(?:[ \t]*[.\u00B7\u2022\u2027\u2219\u22EF\u2026\u2025_]){4,}[ \t]*/;
const NUMBER = /^[\divxlc\u0660-\u0669\u06F0-\u06F9]{1,5}$/i;
const TOC_ENTRY = / \u2026 [\divxlc\u0660-\u0669\u06F0-\u06F9]{1,5}$/i;

// A contents line: "Title ........ 12" becomes "Title … 12", the page number last
// whichever side of the dots it was drawn on. (A few dots in a sentence are only a pause: "at table.... But I".)
function tidyLeader(t) {
  const m = LEADER.exec(t);
  if (!m) return t;
  const before = t.slice(0, m.index).trim().split(/\s+/).filter(Boolean);
  const after = t.slice(m.index + m[0].length).trim().split(/\s+/).filter(Boolean);
  if (m[0].replace(/\s/g, '').length < 7) {
    const [title, page] = after.length === 1 ? [before, after[0]] : [after, before.length === 1 ? before[0] : ''];
    if (!title.length || !/^(?:[\d\u0660-\u0669\u06F0-\u06F9]{1,5}|[ivxlc]{1,7})$/.test(page)) return t;
  }
  let num = '';
  if (after.length && NUMBER.test(after[0])) num = after.shift();
  else if (before.length && NUMBER.test(before[before.length - 1])) num = before.pop();
  const title = [...before, ...after].join(' ');
  return num ? `${title} … ${num}` : `${title} …`;
}

// Tidy a line for reading: no unmapped glyphs or tatweel, contents leaders shortened,
// vowel marks back on their letters, single spaces. An em space stays: it marks a wide
// gap inside a line (between the two halves of a line of verse).
const tidy = (t) => tidyLeader(t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u0640]/g, ''))
  .replace(MARKS, '').replace(/\s*\u2003[\s\u2003]*/g, '\u2003').replace(/[^\S\u2003]+/g, ' ')
  .trim();

// Punctuation and symbols only: no letters, digits or vowel marks.
const PUNCT_ONLY = /^[\s\p{P}\p{S}]+$/u;
const OPENING = /^[\p{Ps}\p{Pi}]$/u;
const CLOSING = /^[\p{Po}\p{Pe}\p{Pf}]$/u;
let measureCtx = null;
function measureWidth(str, family) {
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = `100px ${family || 'serif'}`;
  return measureCtx.measureText(str).width;
}

// For a right-to-left line. Punctuation on its own reads right to left like the words
// around it (PDF.js leaves such a piece as drawn, left to right: ".»" is "».").
// And some PDFs (LibreOffice's) draw a word's colon or full stop after the rest of the
// line, into the gap left for it inside a piece drawn earlier: that piece is split at
// the space nearest the gap, with the colon or stop on the word before the space and
// an opening quote or bracket on the word after it.
function placePunctuation(words) {
  const punct = (q) => PUNCT_ONLY.test(q.str) && !ONLY_MARKS.test(q.str);
  const out = words.map((q) => (punct(q) && q.str.length > 1 ? { ...q, str: [...q.str].reverse().join('') } : q));
  for (const p of out.filter(punct)) {
    const mid = (p.x + p.right) / 2;
    const i = out.findIndex((h) => h !== p && !PUNCT_ONLY.test(h.str) && !ONLY_MARKS.test(h.str) && h.str.includes(' ')
      && mid > h.x + h.size * 0.2 && mid < h.right - h.size * 0.2);
    if (i < 0) continue;
    const h = out[i];
    const scale = (h.right - h.x) / (measureWidth(h.str) || 1);
    const xAt = (k) => h.right - measureWidth(h.str.slice(0, k)) * scale; // right to left
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k < h.str.length; k++) {
      if (h.str[k] !== ' ') continue;
      const d = Math.abs((xAt(k) + xAt(k + 1)) / 2 - mid);
      if (d < bestD) { bestD = d; best = k; }
    }
    if (best < 0 || bestD > h.size * 1.5) continue;
    const mark = p.str.trim();
    const opening = OPENING.test(mark);
    const cut = opening ? best + 1 : best;
    const from = h.from || 0;
    // the word before (right) touches a closing mark, the word after (left) an opening
    // one; anything else (a dash) gets a space on both sides
    const gapR = CLOSING.test(mark) ? 0 : h.size * 0.3;
    const gapL = opening ? 0 : h.size * 0.3;
    out.splice(i, 1,
      { ...h, str: h.str.slice(0, cut), x: p.right + gapR, right: Math.max(h.right, p.right + gapR), from, to: from + cut },
      { ...h, str: h.str.slice(cut), x: Math.min(h.x, p.x - gapL), right: p.x - gapL, from: from + cut, to: h.to ?? from + h.str.length });
  }
  return out;
}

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
      cur.parts.push({ idx, str: it.str, blank: true, x, right: x + w });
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
      const pieces = placePunctuation(words);
      const bases = pieces.filter((q) => !ONLY_MARKS.test(q.str)).sort((p, q) => (q.right - p.right) || (p.idx - q.idx));
      const onBase = new Map();
      const dist = (mk, b) => (mk.x < b.x ? b.x - mk.x : mk.x > b.right ? mk.x - b.right : 0);
      const letters = bases.filter((b) => /\p{L}/u.test(b.str));
      const inStream = [...bases].sort((p, q) => p.idx - q.idx);
      for (const mk of pieces.filter((q) => ONLY_MARKS.test(q.str))) {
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
      const marks = pieces.filter((q) => ONLY_MARKS.test(q.str));
      // the part of the gap between two letters that no mark covers
      const openGap = (a, b) => {
        let gap = b.x - a.right;
        for (const mk of marks) gap -= Math.max(0, Math.min(mk.right, b.x) - Math.max(mk.x, a.right));
        return gap;
      };
      // PDF.js also marks word breaks with space items of its own between the pieces: one
      // counts when it was made between the two and lies between them on the line (a piece
      // drawn later, out of order, shouldn't take a space meant for somewhere else).
      const blanks = L.parts.filter((q) => q.blank);
      const spaceBetween = (a, b) => blanks.some((k) => k.idx > Math.min(a.idx, b.idx) && k.idx < Math.max(a.idx, b.idx)
        && (k.x + k.right) / 2 >= a.right - a.size * 0.25 && (k.x + k.right) / 2 <= b.x + b.size * 0.25);
      order = [];
      let prevBase = null;
      for (const b of bases) {
        const gap = prevBase ? openGap(b, prevBase) : 0;
        if (prevBase && (gap > b.size * 0.12 || spaceBetween(b, prevBase))
          && !/\s$/.test(text) && !/^\s/.test(b.str)) text += gap > b.size * 2.2 ? '\u2003' : ' ';
        text += b.str;
        order.push(b.to == null ? b.idx : [b.idx, b.from, b.to]);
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
 * [{ type: 'h' | 'p', text, dir, top, i0, i1, order, verse }]: `top` is the PDF y of the
 * paragraph's first line, `order` the text items it came from in reading order
 * (i0..i1 their range). `drop` lists lines to leave out (running heads and feet).
 * Works for ordinary text PDFs; scanned pages have no text and return [].
 */
// An entry of a line's or paragraph's order: an item index, or [index, from, to] for
// part of an item's text (an item split around punctuation drawn into it).
const itemOf = (e) => (typeof e === 'number' ? e : e[0]);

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
  // The distance from line to line: the smallest one that is common on the page, for on a page of short talk most are the
  // wider ones between paragraphs. (Lines read from a picture don't stand so exactly: there it is the middle one.)
  gaps.sort((p, q) => p - q);
  const near = (g) => gaps.filter((x) => Math.abs(x - g) <= g * 0.025).length;
  const exact = gaps.find((g) => g > body * 0.9 && near(g) >= Math.max(3, gaps.length * 0.15));
  const lineGap = exact || median(gaps) || body * 1.3;
  // Where lines start and end, for text that runs from the left and, mirrored, from the right
  const edges = {};
  const edgesOf = (rtl) => (edges[rtl] ||= (() => {
    const at = (L) => (rtl ? -L.endX : L.x);
    const to = (L) => (rtl ? -L.x : L.endX);
    const starts = clean.map(at).sort((p, q) => p - q);
    const ends = clean.map(to).sort((p, q) => p - q);
    const usual = starts[Math.floor(starts.length * 0.15)] ?? starts[0];
    // (where nearly every line is a paragraph of its own, the margin is where only a few of them start)
    const first = starts.find((x) => x < usual && starts.filter((o) => Math.abs(o - x) < body * 0.3).length >= Math.max(2, starts.length * 0.04)) ?? usual;
    return { at, to, lefts: [...new Set([usual, first])], right: ends[Math.floor(ends.length * 0.85)] ?? ends[ends.length - 1] };
  })());
  // Two lines in a row that are both indented: two paragraphs of a line each, unless a passage is set in as a whole, which
  // shows by a sentence that goes on from one of its lines to the next.
  const setIn = (i, at) => {
    const same = (k) => Math.abs(at(clean[k]) - at(clean[i])) < body * 0.3;
    let a = i;
    let b = i;
    while (a > 0 && same(a - 1)) a--;
    while (b < clean.length - 1 && same(b + 1)) b++;
    for (let k = a; k < b; k++) if (!TERMINAL.test(clean[k].text)) return true;
    return false;
  };
  const [, y0, , y1] = view || [0, 0, 612, 792];
  const h = Math.abs(y1 - y0) || 792;
  const bottom = Math.min(y0, y1);

  // Verse keeps its lines: on a page whose lines mostly come in two halves (an em space
  // between them) or are centred and shorter than the longest, each line is a paragraph
  // of its own. (Prose lines run the full width, or start at the same edge.)
  const plain = clean.filter((L) => L.size <= body * 1.22 && !PAGE_NUMBER.test(L.text));
  const x0 = Math.min(...plain.map((L) => L.x));
  const x1 = Math.max(...plain.map((L) => L.endX));
  const verseLine = (L) => L.text.includes('\u2003') || (L.endX - L.x < (x1 - x0) * 0.85
    && Math.abs((L.x + L.endX) / 2 - (x0 + x1) / 2) < body * 1.2);
  const verse = plain.length >= 3 && plain.filter(verseLine).length >= plain.length * 0.6;

  const paras = [];
  let p = null;
  let begun = -1; // the line p begins with
  let dir = '';
  for (let i = 0; i < clean.length; i++) {
    const L = clean[i];
    const prev = clean[i - 1];
    const inMargin = L.y > bottom + h * 0.95 || L.y < bottom + h * 0.05;
    if (inMargin && L.text.length < 60) continue; // running heads and page numbers
    if (PAGE_NUMBER.test(L.text) && (i === 0 || i === clean.length - 1)) continue;
    const heading = L.size > body * 1.22 && L.text.length < 140;
    let brk = !p;
    if (p && prev) {
      const gap = prev.y - L.y;
      const ended = TERMINAL.test(prev.text) && !SHORT.test(prev.text);
      const { at, to, lefts, right } = edgesOf((L.dir || dir) === 'rtl');
      if (gap > lineGap * 1.55 || gap < -body || (exact && ended && gap > lineGap * 1.2)) brk = true;
      // this line is indented, and the one before it wasn't, or was a paragraph of its own
      if (!heading && lefts.some((x) => at(L) - x > body * 0.8 && Math.abs(at(prev) - x) < body * 0.6)) brk = true;
      if (!heading && ended && begun === i - 1 && lefts.some((x) => at(L) - x > body * 0.8) && Math.abs(at(L) - at(prev)) < body * 0.3
        && !setIn(i, at)) brk = true;
      // the line before ended early: this one's first word would still have fitted in
      const word = (L.text.search(/\s|$/) + 1) / L.text.length;
      const free = word < 0.5 ? Math.max(body, word * (to(L) - at(L)) * 1.25) : body * 5;
      if (ended && to(prev) < right - free) brk = true;
      if (heading !== (p.type === 'h')) brk = true;
      if (TOC_ENTRY.test(prev.text)) brk = true; // contents entries stay one per line
      if (verse) brk = true;
    }
    if (brk) {
      p = { type: heading ? 'h' : 'p', text: '', top: L.y + L.size, order: [] };
      if (verse && !heading) p.verse = true;
      paras.push(p);
      begun = i;
    }
    p.order.push(...L.order);
    if (L.dir) dir = L.dir;
    if (!p.text) p.text = L.text;
    else if (/\p{L}[-\u00AD\u2010]$/u.test(p.text) && /^\p{Ll}/u.test(L.text)) p.text = p.text.slice(0, -1) + L.text; // a word cut at the line's end
    else p.text += ' ' + L.text;
  }
  return paras.filter((x) => x.text.trim()).map((x) => ({
    ...x, dir: textDirection(x.text) || dir || 'ltr', i0: Math.min(...x.order.map(itemOf)), i1: Math.max(...x.order.map(itemOf)),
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
      const [{ items, view, need, ocr }, lines] = await Promise.all([getPageText(doc, pageNumber), pageLinesOf(doc, pageNumber)]);
      const drop = await furniture(doc, pageNumber, lines, view).catch(() => new Set());
      // need and ocr: see getPageText
      return Object.assign(buildParagraphs(items, view, { lines, drop }), { need: need || '', ocr: !!ocr });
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
  const seq = (para.order || Array.from({ length: para.i1 - para.i0 + 1 }, (_, k) => para.i0 + k))
    .map((e) => (typeof e === 'number' ? [e, 0, Infinity] : e));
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
      const [idx, from, to] = seq[ss];
      const str = items[idx]?.str || '';
      if (cc < from) cc = from;
      if (cc >= Math.min(str.length, to)) { ss++; cc = 0; continue; }
      if (str[cc] === ch) { map[k] = [idx, cc]; s = ss; ci = cc + 1; break; }
      cc++;
      steps++;
    }
  }
  Object.defineProperty(para, '_map', { value: map });
  return map;
}

function widthFraction(str, n, family) {
  if (n <= 0) return 0;
  if (n >= str.length) return 1;
  const all = measureWidth(str, family);
  return all > 0 ? measureWidth(str.slice(0, n), family) / all : n / str.length;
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
