// Bookden's interface language: English or Arabic (right to left).
// The English text is the key: t('Add PDF') gives "إضافة PDF" when the interface is in Arabic, and
// the English itself otherwise. {name} in a string is filled from the second argument:
// t('Added {title}', { title }). Book content (titles, notes, the pages themselves) is never translated.

import { AR, AR_NOUNS, AR_UNITS } from './i18n-ar.js';

export const LANGS = ['en', 'ar'];
let lang = 'en';

export const getLang = () => lang;
export const isRTL = () => lang === 'ar';

/** 'auto' follows the device's language; 'en' and 'ar' choose one. */
export function resolveLang(pref) {
  if (pref === 'en' || pref === 'ar') return pref;
  const first = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
  return /^ar(\b|-|_)/i.test(first) ? 'ar' : 'en';
}

/** Switches the interface language; returns true if it changed. */
export function applyLang(pref) {
  const next = resolveLang(pref);
  const root = document.documentElement;
  const changed = next !== lang;
  lang = next;
  if (root.lang !== next) root.lang = next;
  const dir = next === 'ar' ? 'rtl' : 'ltr';
  if (root.dir !== dir) root.dir = dir;
  // remembered for the splash screen on the next start (see index.html)
  try { localStorage.setItem('folio-lang', next); } catch { /* private mode */ }
  if (changed) fmtCache.clear();
  return changed;
}

export function t(s, vars) {
  let out = s;
  if (lang === 'ar') {
    const a = AR[s];
    if (a != null) out = a;
    else if (s && globalThis.__folioMissing) globalThis.__folioMissing.add(s);
  }
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  return out;
}

/** t() for text with elements in it: values may be elements (html`<strong>…</strong>`); returns a list to render. */
export function tn(s, vars = {}) {
  return t(s).split(/(\{\w+\})/).filter((p) => p !== '').map((p) => {
    const m = /^\{(\w+)\}$/.exec(p);
    return m && m[1] in vars ? vars[m[1]] : p;
  });
}

/** For a word that means different things in different places: t('filter:Reading') is "Reading" in English. */
export function tc(ctx, s, vars) {
  if (lang === 'ar' && AR[`${ctx}:${s}`] != null) return t(`${ctx}:${s}`, vars);
  return t(s, vars);
}

/** The locale for dates and numbers: Arabic keeps Western digits, like the rest of the interface.
 *  English follows the device's own English (en-GB, en-US…), and is plain English on other devices. */
export function locale() {
  if (lang === 'ar') return 'ar-u-nu-latn';
  const dev = (navigator.languages && navigator.languages[0]) || navigator.language || '';
  return /^en\b/i.test(dev) ? undefined : 'en';
}

const fmtCache = new Map();
/** A date formatter in the interface language (made once per language and options). */
export function dateFmt(opts) {
  const key = lang + JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale(), opts);
    fmtCache.set(key, f);
  }
  return f;
}

/** A number formatter in the interface language. */
export function numFmt(opts) {
  const key = '#' + lang + JSON.stringify(opts || {});
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale(), opts);
    fmtCache.set(key, f);
  }
  return f;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
/** Names of file-size units, bytes first. */
export const byteUnits = () => (lang === 'ar' ? AR_UNITS : UNITS);

let pr = null;
/**
 * "3 books", "1 day". In Arabic the noun takes the form the number calls for (one, two, 3 to 10,
 * 11 to 99, and 100 and over). opts.object: the phrase is the object of a verb ("read 2 minutes"),
 * which changes the Arabic form for two.
 */
export function plural(n, one, many, opts) {
  if (many && typeof many === 'object') { opts = many; many = undefined; }
  if (lang === 'ar') {
    const forms = AR_NOUNS[one];
    if (forms) {
      pr ||= new Intl.PluralRules('ar');
      const cat = pr.select(n);
      const f = (cat === 'two' && opts?.object && forms.twoObj) || forms[cat] || forms.other;
      return f.replace('#', String(n));
    }
  }
  return `${n} ${n === 1 ? one : (many || one + 's')}`;
}
