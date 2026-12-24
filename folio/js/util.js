// Small helpers shared across the app.

import { t, getLang, dateFmt, plural, byteUnits } from './i18n.js';

export const uid = () =>
  (globalThis.crypto?.randomUUID ? crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function debounce(fn, ms) {
  let t = null;
  let lastArgs = null;
  const run = () => { t = null; const a = lastArgs; lastArgs = null; fn(...a); };
  const d = (...args) => { lastArgs = args; clearTimeout(t); t = setTimeout(run, ms); };
  d.flush = () => { if (t) { clearTimeout(t); run(); } };
  d.cancel = () => { clearTimeout(t); t = null; lastArgs = null; };
  d.pending = () => t !== null;
  return d;
}

export function throttle(fn, ms) {
  let last = 0;
  let t = null;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    const now = Date.now();
    const rem = ms - (now - last);
    if (rem <= 0) { last = now; fn(...args); }
    else if (!t) {
      t = setTimeout(() => { t = null; last = Date.now(); fn(...lastArgs); }, rem);
    }
  };
}

export function withTimeout(promise, ms, message = 'Timed out') {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(message), { code: 'timeout' })), ms); }),
  ]);
}

// ---- dates -------------------------------------------------------------

export function dayKey(d = new Date()) {
  const date = d instanceof Date ? d : new Date(d);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}
export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Dates, times and counts follow the interface language (see i18n.js).
export const fmtDate = (ts) => (ts ? dateFmt({ month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(ts)) : '');
export const fmtShortDate = (ts) => (ts ? dateFmt({ month: 'short', day: 'numeric' }).format(new Date(ts)) : '');

export function fmtRelative(ts) {
  if (!ts) return t('never');
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86400000);
  if (days <= 0) return t('today');
  if (days === 1) return t('yesterday');
  if (days < 7) return t('{n} ago', { n: plural(days, 'day', { object: true }) });
  if (days < 30) {
    const w = Math.round(days / 7);
    return w === 1 ? t('last week') : t('{n} ago', { n: plural(w, 'week', { object: true }) });
  }
  return fmtDate(ts);
}

// object: the time is the object of a verb or follows a preposition (only Arabic's dual changes)
export function fmtDuration(ms, { short = false, object = false } = {}) {
  const min = Math.round((ms || 0) / 60000);
  if (min < 1) {
    if (short) return ms > 0 ? t('<1m') : t('0m');
    return ms > 0 ? t('under a minute') : t('0 min');
  }
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (short) return h ? (m ? t('{h}h {m}m', { h, m }) : t('{h}h', { h })) : t('{m}m', { m });
  if (getLang() === 'ar') return [h && plural(h, 'hour', { object }), m && plural(m, 'minute', { object })].filter(Boolean).join(' و');
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function fmtBytes(n) {
  const units = byteUnits();
  if (!n) return `0 ${units[0]}`;
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v.toFixed(i >= 2 && v < 100 ? 1 : 0)} ${units[i]}`;
}

export { plural };

// ---- strings -----------------------------------------------------------

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const fold = (s) =>
  (s || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function titleFromFilename(name) {
  const base = (name || '').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base ? base[0].toUpperCase() + base.slice(1) : t('Untitled');
}

export function cleanTitle(t) {
  return (t || '')
    .replace(/^microsoft (word|powerpoint|excel) - /i, '')
    .replace(/\.(docx?|pptx?|xlsx?|odt|rtf|txt|tex|indd|pages)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isJunkTitle(t) {
  const s = (t || '').trim();
  if (s.length < 2) return true;
  if (/^(untitled|document\d*|title|pdf|unknown|new document|microsoft word)\b/i.test(s)) return true;
  if (/^[\w.-]+\.(pdf|docx?|indd|odt|rtf|txt|tex|pptx?)$/i.test(s)) return true;
  if (/^[\d\s_.-]+$/.test(s)) return true;
  return false;
}

export function cleanAuthor(a) {
  const s = (a || '').replace(/\s+/g, ' ').trim();
  if (/^(anonymous|unknown|unknown author|user|admin|administrator|owner|author|none|n\/a|-|\?|default)$/i.test(s)) return '';
  return s;
}

// A full stop that doesn't end the sentence: “Mr. Darcy”, “J. R. R. Tolkien” (but “It is I. He knew it.”)
const TITLE = /(?:^|[^\p{L}\p{N}])(?:Mr|Mrs|Ms|Mx|Messrs|Mme|Mlle|Dr|Prof|St|Ste|Sr|Sra|Srta|Sig|Rev|Hon|Fr|Capt|Col|Gen|Lt|Lieut|Sgt|Maj|Cmdr|Adm|Gov|Sen|Rep|Pres|Supt|Insp|vs)\. $/u;
const INITIAL = /(?:^|[^\p{L}\p{N}])(?:(?!I)\p{Lu}|\p{Lu}(?:\. ?\p{Lu})+)\. $/u;
const STARTS = /^(?:[“"‘'(]|(?:I|It|He|She|We|You|They|The|Then|This|That|There|And|But|So|If|In|On|At|As|For|When|What|Who|Why|How|Now|No|Yes|Not|My|His|Her|Our|Their|A|An)[\s,])/;

// Split text into sentences for read-aloud.
export function splitSentences(text) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  let parts = null;
  if (globalThis.Intl?.Segmenter) {
    try {
      parts = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(t)].map((s) => s.segment);
    } catch { /* fall through */ }
  }
  parts ||= t.match(/[^.!?…]+[.!?…]+["”’)\]]*\s*|[^.!?…]+$/g) || [t];
  const out = [];
  for (const s of parts) {
    const last = out[out.length - 1];
    if (last && (TITLE.test(last) || (INITIAL.test(last) && !STARTS.test(s)))) out[out.length - 1] += s;
    else out.push(s);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

// Break long sentences so speech engines don't stall on them.
export function chunkForSpeech(sentences, max = 220) {
  const out = [];
  for (const s of sentences) {
    if (s.length <= max) { out.push(s); continue; }
    let rest = s;
    while (rest.length > max) {
      let cut = rest.lastIndexOf(', ', max);
      if (cut < max * 0.4) cut = rest.lastIndexOf(' ', max);
      if (cut < 20) cut = max;
      out.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1);
    }
    if (rest.trim()) out.push(rest.trim());
  }
  return out;
}

export function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.86) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), type, quality);
    } catch (e) { reject(e); }
  });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image'));
    img.src = src;
  });
}

export function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

export function sanitizeFilename(name) {
  return (name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file';
}
