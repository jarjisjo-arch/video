// Bookden packaged as an Android app (Capacitor, see folio-android/). The app's
// native helper (folio-android/native/FolioNativePlugin.java) reads aloud with
// the phone's voices, saves files where the reader chooses, keeps the screen on,
// passes on PDFs that other apps open with Bookden, reports the back button,
// translates passages on the phone, asks Google for access to the reader's
// Drive for the backup there, and reads aloud in the natural voice (Kokoro, with
// an AI on the phone that works out who speaks).
// In a browser none of this runs.

import { t, getLang } from './i18n.js';

const cap = globalThis.Capacitor;
export const isNativeApp = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());

const call = (method, options = {}) => cap.nativePromise('FolioNative', method, options);
const listen = (eventName, fn) => {
  try { cap.nativeCallback('FolioNative', 'addListener', { eventName }, (data) => fn(data)); } catch (e) { console.warn('listener', eventName, e); }
};

const CHUNK = 1 << 20; // bytes per trip across the bridge

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const MIME = { zip: 'application/zip', pdf: 'application/pdf', md: 'text/markdown', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain' };
const mimeFor = (name, blob) => blob.type || MIME[(/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase()] || 'application/octet-stream';

// ---- saving files -----------------------------------------------------------------

/** Opens Android's "Save as" screen. True when saved, false when the reader backed out. */
export async function nativeSave(blob, filename) {
  const { id } = await call('fileStart', { name: filename });
  for (let off = 0; off < blob.size; off += CHUNK) {
    const part = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
    await call('fileAppend', { id, data: toBase64(part) });
  }
  const r = await call('fileSave', { id, name: filename, mime: mimeFor(filename, blob) });
  return !!r?.saved;
}

// ---- read aloud -----------------------------------------------------------------------

// Voice languages are named in Bookden's own language.
const languageNames = new Map();
function languageName(tag) {
  try {
    const ui = getLang();
    if (!languageNames.has(ui)) languageNames.set(ui, new Intl.DisplayNames([ui], { type: 'language' }));
    return languageNames.get(ui).of(tag) || tag;
  } catch { return tag; }
}

// Android voice ids look like "en-us-x-iob-local" or "en-US-language".
function voiceLabel(v) {
  const code = /-x-([a-z0-9]+)-/i.exec(v.id)?.[1] || (/-language$/i.test(v.id) ? '' : v.id);
  return [languageName(v.lang), code && code.toUpperCase(), v.network && t('online')].filter(Boolean).join(' · ');
}

let wordFn = null;
export const nativeTts = {
  async voices() {
    const r = await call('getVoices');
    return (r?.voices || []).map((v) => ({
      name: voiceLabel(v), voiceURI: v.id, lang: v.lang, localService: !v.network, default: v.id === r.defaultVoice, native: true,
    }));
  },
  /** Resolves when the sentence has been read, with { stopped: true } if it was cut off. */
  speak(text, { rate = 1, voice = null } = {}) {
    return call('speak', { text, rate, voice: voice?.voiceURI || null, lang: voice?.lang || null });
  },
  stop() { return call('stopSpeaking').catch(() => {}); },
  /** fn({ start, end }): the characters of the sentence being said now (voices that tell). One listener at a time. */
  onWord(fn) {
    if (!wordFn) listen('speechWord', (d) => wordFn?.(d));
    wordFn = fn;
  },
};

// ---- screen, system bars, back button -------------------------------------------------------

export const keepAwake = (on) => call('keepAwake', { on }).catch(() => {});
export const exitApp = () => call('exitApp').catch(() => {});
export const onBackButton = (fn) => listen('back', fn);

export function setSystemBarsHidden(hidden) {
  return cap.nativePromise('SystemBars', hidden ? 'hide' : 'show', {}).catch(() => {});
}

// The status and navigation bar icons follow the colour Bookden shows behind them
// (light icons over a dark reader at night, dark icons over the paper theme).
function backgroundAt(x, y) {
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(el).backgroundColor);
    if (m && (m[4] === undefined || Number(m[4]) > 0.5)) return [m[1], m[2], m[3]].map(Number);
  }
  return null;
}
const isDark = (rgb) => rgb && (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 < 0.5;
const barStyles = { StatusBar: '', NavigationBar: '' };
function syncBars() {
  const x = innerWidth / 2;
  for (const [bar, y] of [['StatusBar', 1], ['NavigationBar', innerHeight - 1]]) {
    const rgb = backgroundAt(x, y);
    if (!rgb) continue;
    const style = isDark(rgb) ? 'DARK' : 'LIGHT';
    if (barStyles[bar] === style) continue;
    barStyles[bar] = style;
    cap.nativePromise('SystemBars', 'setStyle', { style, bar }).catch(() => {});
  }
}
export function watchSystemBars() {
  let timer = 0;
  const later = () => { if (!timer) timer = setTimeout(() => { timer = 0; syncBars(); }, 200); };
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-theme', 'data-page-theme', 'style'] });
  addEventListener('resize', later);
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', later);
  later();
}

// ---- PDFs opened with Bookden or shared to it --------------------------------------------------

export async function takeIncomingFiles() {
  const { files = [] } = (await call('takeIncoming')) || {};
  const out = [];
  for (const f of files) {
    try {
      const parts = [];
      for (let off = 0; ;) {
        const r = await call('readIncoming', { id: f.id, offset: off, length: CHUNK });
        const bytes = fromBase64(r?.data || '');
        parts.push(bytes);
        off += bytes.length;
        if (r?.done || !bytes.length) break;
      }
      out.push(new File(parts, f.name || 'Shared.pdf', { type: 'application/pdf' }));
    } catch (e) {
      console.warn('incoming file', f.name, e);
    } finally {
      call('releaseIncoming', { id: f.id }).catch(() => {});
    }
  }
  return out;
}

export const onIncomingFiles = (fn) => listen('incoming', fn);

// ---- streak reminders ------------------------------------------------------------------------

/** Replaces the scheduled reminders with these: [{ id, at (ms), title, body }]. */
export const setReminders = (items) => (isNativeApp ? call('setReminders', { items }).catch((e) => console.warn('reminders', e)) : Promise.resolve());
/** { granted } — whether Bookden may show notifications. */
export const notificationsState = () => (isNativeApp ? call('notificationsState').catch(() => ({ granted: false })) : Promise.resolve({ granted: false }));
/** Asks Android for permission to show notifications (Android 13 and later ask the reader). */
export const requestNotifications = () => (isNativeApp ? call('requestNotifications').catch(() => ({ granted: false })) : Promise.resolve({ granted: false }));

// ---- translation on the phone (Google ML Kit) --------------------------------------------------

export const nativeTranslate = isNativeApp ? {
  /** { languages: [codes], downloaded: [codes] } */
  info: () => call('translateInfo'),
  /** { lang: a code, or '' when unsure, confidence } */
  detect: (text) => call('detectLanguage', { text }),
  /** { text } */
  translate: (text, from, to) => call('translate', { text, from, to }),
  download: (lang) => call('downloadLanguage', { lang }),
  remove: (lang) => call('deleteLanguage', { lang }),
} : null;

// ---- Google Drive backup: access to Bookden's folder in the reader's Drive --------------------------

/** Errors carry a code: cancelled, needs-consent, not-configured, network, no-play-services or failed. */
export const nativeGoogle = isNativeApp ? {
  /** { token }. Only { interactive: true } may open Google's account and permission screens. */
  auth: ({ interactive = false, account = '' } = {}) => call('googleAuth', { interactive, account }),
  /** Forgets a token Drive turned down, so the next auth() gets a fresh one. */
  clearToken: (token) => call('googleClearToken', { token }).catch(() => {}),
  /** Withdraws Bookden's access to the account; the backup stays in Drive. */
  signOut: (token, account) => call('googleSignOut', { token, account }).catch(() => {}),
} : null;

// ---- the natural voice (Kokoro, on the phone) and the AI that works out who speaks --------------------

export const nativeVoice = isNativeApp ? {
  /** { engine, engineError, who, whoError, cores, threads, memory (bytes), free (bytes) } */
  info: () => call('voiceInfo'),
  /** The list of packs to download, read from Bookden's release on GitHub. */
  manifest: (url) => call('voiceManifest', { url }).then((r) => JSON.parse(r.text)),
  /** { pack: { state, version, done, total, bytes, reason } } for [{ pack, version, bytes, sha256, kind, file }] */
  status: (packs) => call('voicePackStatus', { packs }),
  /** Starts Android's download of a pack: { pack, url, version, wifiOnly, title } */
  download: (o) => call('voicePackDownload', o),
  cancel: (pack) => call('voicePackCancel', { pack }),
  remove: (pack, model = false) => call('voicePackDelete', { pack, model }),
  /** { accent: 'us' | 'gb' } -> { sampleRate, voices, threads, loadMs } */
  load: (o) => call('voiceLoad', o),
  /** Starts making lines into sound ahead of time: [{ id, text, sid, speed, gap, accent, book, chapter }] */
  prepare: (items) => call('voicePrepare', { items }).catch(() => {}),
  /** Plays one line (the same fields) -> { outcome: done | stopped | failed, makeMs, audioMs, part, stored, error } */
  play: (o) => call('voicePlay', o),
  /** fn({ id }): a line's sound has started. One listener at a time. */
  onLine: (fn) => listen('voiceLine', fn),
  /** fn({ id, part }): how far through its words (0 to 1) the line being heard is, every two seconds. */
  onAt: (fn) => listen('voiceAt', fn),
  stop: (clear = false) => call('voiceStop', { clear }).catch(() => {}),
  /** A book is open in the reader (its voice stays loaded), or was closed. */
  reader: (open) => call('voiceReader', { open }).catch(() => {}),
  /** The AI reads a passage of a chapter for who speaks: { book, chapter, key, request } -> { answer } (see who.js) */
  whoRead: (o) => call('whoRead', o),
  /** The answers the phone has kept for passages of a chapter: { book, chapter, keys } -> { answers: { key: answer } } */
  whoKept: (o) => call('whoKept', o),
  /** Who says each line, and a voice for everyone: { request, narrator, pools, cast, nameless } -> { decision, cast, nameless } */
  whoDecide: (o) => call('whoDecide', o),
  whoCancel: () => call('whoCancel').catch(() => {}),
  whoUnload: () => call('whoUnload').catch(() => {}),
  // chapters prepared to listen to (ChapterWorker.java)
  chapters: {
    /** { book, chapter, plan, asked } */
    put: (o) => call('chapterPut', o),
    /** A book's characters and their voices, on the phone: { book, cast } puts them there, without cast -> { cast } */
    cast: (o) => call('chapterCast', o),
    /** -> { chapters: [...], bytes, mode, running, charging, now, work, readMs } */
    list: (book = '') => call('chapterList', { book }),
    /** { book, chapter, brief } -> { plan, lines: { v, w }, made: [ids] } */
    read: (o) => call('chapterRead', o),
    /** { book, chapter }; without a chapter, all of the book's; without a book, everything */
    remove: (o) => call('chapterRemove', o),
    stop: () => call('chapterStop'),
    mode: (mode) => call('chapterMode', { mode }),
    onChange: (fn) => listen('chapters', fn),
  },
  /** Another app took the sound (a call, music): the voice has stopped. */
  onInterrupted: (fn) => listen('voiceInterrupted', fn),
} : null;

// ---- the player in the notifications and on the lock screen -----------------------------------------------------

export const nativePlayer = isNativeApp ? {
  /** { title, text, playing } */
  show: (o) => call('listenShow', o).catch(() => {}),
  hide: () => call('listenHide').catch(() => {}),
  /** fn({ what: play | pause | next | previous | stop }): a button there, or on the headphones */
  onButton: (fn) => listen('listenButton', fn),
} : null;

/** Whether Android lets Bookden go on in the background as long as it likes: { free, maker }. */
export const batteryState = () => (isNativeApp ? call('batteryState').catch(() => ({ free: true })) : Promise.resolve({ free: true }));
export const openAppSettings = () => call('openAppSettings').catch(() => {});
/** The language of Bookden's own notifications. */
export const setNativeWords = (lang) => (isNativeApp ? call('setWords', { lang }).catch(() => {}) : Promise.resolve());
