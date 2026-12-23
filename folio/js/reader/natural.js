// The natural voice: Kokoro reads aloud on the phone, with a voice for the narrator and one for each
// character. Only in the Android app, and only for English for now.
//
// Two packs download from Bookden's release on GitHub, with Android's download manager, like a game's extra
// content: the voice itself (about 119 MB, required) and a small language model (optional, about 1 GB) that
// works out who says the lines the words alone don't settle. Both can be removed in Settings.
//
// BookVoices cuts each page into narration and speech, finds who speaks (speakers.js, then the model) and
// gives every character a voice that stays theirs for the whole book (saved with the book). NaturalEngine
// plays the lines for the read-aloud Speaker (tts.js), making the next few into sound ahead of time.

import { nativeVoice } from '../native.js';
import { state, setBookLocal } from '../store.js';
import { splitSentences, chunkForSpeech } from '../util.js';
import { t } from '../i18n.js';
import {
  NARRATOR, newContext, analyzePage, castVoices, unknownVoice, voiceById, VOICES, genderOf, learnGenders, voiceGender,
} from './speakers.js';
import { buildRequest, applyAnswer } from './speakers-llm.js';
import { spoken, finder, charAt, partAt } from './place.js';

export const MANIFEST_URL = 'https://github.com/jarjisjo-arch/video/releases/download/bookden-voices/manifest.json';
export const VOICE_PACK = 'kokoro-en';
export const SPEAKERS_PACK = 'speakers';
export const DEFAULT_NARRATOR = 3; // Heart, an American woman's voice
export const SAMPLE = 'It was a bright cold day in April, and the old house by the river was quiet at last.';

// ---- the packs ----------------------------------------------------------------------------------------------

// Download states (VoicePacks.java): none, queued, downloading, waiting-wifi, waiting-network, installing,
// installed, failed.
const ACTIVE = new Set(['queued', 'downloading', 'waiting-wifi', 'waiting-network', 'installing']);
export const isActive = (st) => ACTIVE.has(st?.state);

let packs = null; // { info, manifest, status: { pack: { state, done, total, bytes, version, reason } } }
const subs = new Set();
let pollTimer = 0;
let pending = null;

// The list of packs online, as it was the last time it was read: reading aloud never waits for the internet.
const MANIFEST_KEY = 'bookden-voice-packs';
function savedManifest() {
  try { return JSON.parse(localStorage.getItem(MANIFEST_KEY)) || null; } catch { return null; }
}
async function onlineManifest(was) {
  const man = await nativeVoice.manifest(MANIFEST_URL).catch(() => null);
  if (!man?.packs) return was;
  try { localStorage.setItem(MANIFEST_KEY, JSON.stringify(man)); } catch { /* storage blocked */ }
  return man;
}

/** What is known about the natural voice on this phone, or null before the first check. */
export const naturalState = () => packs;
export function onNaturalState(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}
const publish = () => subs.forEach((f) => f(packs));

function defsOf(man) {
  const list = man?.packs || {};
  const out = Object.entries(list).map(([pack, d]) => ({
    pack, version: d.version || '', bytes: d.bytes || 0, sha256: d.sha256 || '', kind: d.kind || 'zip', file: d.file || '',
  }));
  if (!list[VOICE_PACK]) out.push({ pack: VOICE_PACK, kind: 'zip' });
  if (!list[SPEAKERS_PACK]) out.push({ pack: SPEAKERS_PACK, kind: 'file', file: 'model.gguf' });
  return out;
}

/**
 * Checks the packs on the phone, which takes a moment. fresh: also the phone, and the list of packs online (told
 * about when it comes, or waited for when there is no list yet). Keeps checking while a pack downloads. force: a
 * new check even when one is under way (after starting, cancelling or removing a pack).
 */
export function refreshNatural({ fresh = false, force = false } = {}) {
  if (!nativeVoice) return Promise.resolve(null);
  if (pending && !fresh && !force) return pending;
  const run = (async () => {
    const info = !packs?.info || fresh ? await nativeVoice.info().catch(() => packs?.info || { engine: false, llm: false }) : packs.info;
    let man = packs?.manifest || savedManifest();
    if (fresh && !man) man = await onlineManifest(null);
    const status = await nativeVoice.status(defsOf(man)).catch(() => packs?.status || {});
    packs = { info, manifest: man, status };
    publish();
    if (fresh) lookOnline(man);
    clearTimeout(pollTimer);
    const busy = Object.values(status).filter(isActive);
    if (busy.length) {
      const quick = busy.some((s) => s.state === 'downloading' || s.state === 'installing' || s.state === 'queued');
      pollTimer = setTimeout(() => refreshNatural(), quick ? 1000 : 5000);
    }
    return packs;
  })();
  pending = run;
  run.finally(() => { if (pending === run) pending = null; }).catch(() => {});
  return run;
}

// a newer list of packs, when there is one: the packs are looked at again with it
let looking = false;
async function lookOnline(was) {
  if (looking) return;
  looking = true;
  const man = await onlineManifest(was).catch(() => was);
  looking = false;
  if (!man || JSON.stringify(man) === JSON.stringify(was)) return;
  if (packs) packs = { ...packs, manifest: man };
  refreshNatural({ force: true }).catch(() => {});
}

export const packInfo = (pack) => packs?.manifest?.packs?.[pack] || null;
export const packStatus = (pack) => packs?.status?.[pack] || { state: 'none' };
const onPhone = (st) => st.state === 'installed' || (!!st.have && st.state !== 'installing');
export const voiceInstalled = () => !!packs?.info?.engine && onPhone(packStatus(VOICE_PACK));
/** The speaker model can run here: the phone's processor can (llm), it has the memory, and it is downloaded. */
export const speakersSupported = () => !!packs?.info?.llm && (packs.info.memory || 0) >= 5.5e9;
export const speakersInstalled = () => speakersSupported() && onPhone(packStatus(SPEAKERS_PACK));
/** An installed pack older than the one online. */
export const packOutdated = (pack) => {
  const st = packStatus(pack);
  const want = packInfo(pack);
  return st.state === 'installed' && !!want?.version && !!st.have && st.have !== want.version;
};

/** Starts a pack's download. Errors: no-list (offline), space (not enough room). */
export async function downloadPack(pack, { wifiOnly = true } = {}) {
  let d = packInfo(pack);
  if (!d) d = (await refreshNatural({ fresh: true }))?.manifest?.packs?.[pack];
  if (!d) throw Object.assign(new Error('no-list'), { code: 'no-list' });
  const free = packs?.info?.free;
  const need = (d.bytes || 0) + (d.kind === 'file' ? 0 : d.installed || 0) + 50e6;
  if (free && free < need) throw Object.assign(new Error('space'), { code: 'space', need });
  await nativeVoice.download({
    pack, url: d.url, version: d.version || '', wifiOnly,
    title: pack === SPEAKERS_PACK ? t('Bookden: who’s speaking') : t('Bookden: natural voice'),
  });
  return refreshNatural({ force: true });
}

export async function cancelPack(pack) {
  await nativeVoice.cancel(pack).catch(() => {});
  return refreshNatural({ force: true });
}

export async function removePack(pack) {
  if (pack === VOICE_PACK) voiceLoad = null;
  else modelLoad = null;
  await nativeVoice.remove(pack, pack === SPEAKERS_PACK);
  return refreshNatural({ fresh: true });
}

// ---- the voice ------------------------------------------------------------------------------------------------

let voiceLoad = null; // { accent, promise, ready }
function loadVoice(accent) {
  if (voiceLoad?.accent === accent) return voiceLoad.promise;
  const entry = { accent, ready: false };
  const promise = nativeVoice.load({ accent }).then((r) => {
    entry.ready = true;
    return r;
  }, (e) => {
    if (voiceLoad === entry) voiceLoad = null;
    throw e;
  });
  entry.promise = promise;
  voiceLoad = entry;
  return promise;
}

/** Loads the voice before it is needed (it takes a few seconds), so reading aloud starts at once. */
export const warmVoice = (narrator = DEFAULT_NARRATOR) => loadVoice(voiceById(narrator).accent).catch(() => {});

/** A book was opened in the reader (its voice stays loaded), or closed (the voice's memory is given back). */
export function readerOpen(open) {
  if (!open) voiceLoad = null;
  nativeVoice?.reader(open);
}

let modelLoad = null;
let modelIdle = 0;
function loadModel() {
  clearTimeout(modelIdle);
  if (!modelLoad) {
    modelLoad = nativeVoice.llmLoad().catch((e) => {
      modelLoad = null;
      throw e;
    });
  }
  return modelLoad;
}
/** The model takes about 1.5 GB of memory: let it go a while after reading aloud stops. */
export function releaseModelSoon(ms = 90000) {
  clearTimeout(modelIdle);
  if (!modelLoad) return;
  modelIdle = setTimeout(() => {
    modelLoad = null;
    nativeVoice?.llmUnload();
  }, ms);
}

// A letter of a script other than Latin (Arabic, Cyrillic, Chinese, …): the English voice can't read it.
const OTHER_SCRIPT = /(?=\p{L})\P{Script=Latin}/u;
const HAS_WORD = /[\p{L}\p{N}]/u;

const ROMAN = { I: 1, V: 5, X: 10, L: 50, C: 100 };
function roman(r) {
  let n = 0;
  for (let i = 0; i < r.length; i++) {
    const v = ROMAN[r[i]];
    n += v < (ROMAN[r[i + 1]] || 0) ? -v : v;
  }
  return n;
}

/**
 * The words as the voice should get them: no quotation marks, emoji or underscores for italics; words in
 * capitals for emphasis ("PLENTY of room", "It IS") as words, not spelled out (short ones like FBI stay
 * capitals); "Chapter VII" as "Chapter 7".
 */
export function sayable(text) {
  return String(text || '')
    .replace(/\b(chapter|book|part|volume|act|scene|letter)\s+([IVXLC]{1,7})\b/gi, (m, w, r) => `${w} ${roman(r.toUpperCase())}`)
    .replace(/\b[A-Z][A-Z'’]*[A-Z]\b/g, (w) => (w.length >= 4 && /[AEIOUY]/.test(w)) || EN_WORDS.has(w.toLowerCase()) ? w.toLowerCase() : w)
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[“”„«»"_*]/g, '')
    .replace(/(^|[^\p{L}\p{N}])‘/gu, '$1')
    .replace(/’(?![\p{L}\p{N}])/gu, '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
}

/** Whether a line is one the English voice can read. */
export function speakable(say) {
  return !!say && HAS_WORD.test(say) && !OTHER_SCRIPT.test(say);
}

// The commonest English words: a page of English is close to half these; other languages written in Latin
// letters (French, Spanish, German, …) a few in a hundred.
const EN_WORDS = new Set(('the and of to a in that is was he she it for his her with as had you i not but at on be by my said '
  + 'they have this from which me him all were so are we one there what or an no would if been when who will more out '
  + 'their them up into could then do any your only very upon little now should did than our must how well may can').split(' '));

/** Whether a page's text reads as English. */
export function looksEnglish(text) {
  const s = String(text || '');
  const letters = s.match(/\p{L}/gu) || [];
  if (!letters.length) return true;
  const other = letters.filter((c) => OTHER_SCRIPT.test(c)).length;
  if (other > letters.length * 0.2) return false;
  const words = s.toLowerCase().match(/[a-z]+/g) || [];
  if (words.length < 15) return true;
  const hits = words.reduce((n, w) => n + (EN_WORDS.has(w) ? 1 : 0), 0);
  return hits / words.length >= 0.16;
}

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** The name of a line's sound: the same words in the same voice, whoever makes it (here or a prepared chapter). */
export const clipBase = (say) => `${hash(say)}.${say.length}`;
export const clipId = (say, sid) => `${clipBase(say)}.${sid}`;

// Silence after a line, in milliseconds, on top of the little the voice leaves: none inside a sentence ("Yes,"
// said she), some between sentences, more between paragraphs.
export const GAPS = { part: 0, sentence: 130, para: 380, title: 650 };
const SAYS = 17; // characters the voice says in a second
const PAUSES = /(?:[,;:—–]|[,;:.]?[”’"])\s+/gu; // where a line may be cut in two

/**
 * Plays lines for the read-aloud Speaker. Lines are strings (read by the narrator) or the items of
 * BookVoices.pageItems() (read by whoever says them; from a prepared chapter when there is one).
 */
export class NaturalEngine {
  constructor({ narrator = DEFAULT_NARRATOR, voices = null } = {}) {
    this.narrator = narrator;
    this.voices = voices;
    this.made = []; // [made ms, heard ms] for the last lines, to notice a phone too slow for the voice
    this.slowTold = false;
    this.onSlow = null;
    this.kept = null; // the line that was stopped part-way: the phone still has its sound
    this.cleared = 0;
  }

  get accent() { return voiceById(this.narrator).accent; }

  /** Whether this line is the natural voice's to read (English words), or the phone's own voice's. */
  handles(item) {
    if (item && typeof item === 'object') return item.english !== false && speakable(item.say);
    return speakable(sayable(item));
  }

  // A line's voice is settled when it is first made: a later idea of who says it doesn't make it again.
  sid(item) {
    if (!item || typeof item !== 'object') return this.narrator;
    if (item.sid == null) item.sid = this.voices ? this.voices.voiceFor(item) : this.narrator;
    return item.sid;
  }

  /** The character saying this line, for showing their name ('' for the narrator or someone unknown). */
  who(item) {
    if (!item || typeof item !== 'object' || !this.voices?.characters) return '';
    if (item.who != null) return item.who;
    const seg = item.seg;
    const name = (seg?.kind === 'q' && seg.speaker) || '';
    return name && !name.startsWith('#') ? name : '';
  }

  clip(item, rate) {
    const say = typeof item === 'object' ? item.say : sayable(item);
    const sid = this.sid(item);
    return {
      id: clipId(say, sid), text: say, sid, speed: Math.round((rate || 1) * 100) / 100, gap: item?.gap ?? GAPS.sentence, accent: this.accent,
      ...(item?.chapter ? { book: item.chapter.book, chapter: item.chapter.key } : {}),
    };
  }

  /** The voice ready to play (it takes a few seconds the first time). */
  ready() { return loadVoice(this.accent); }

  /** Whether the voice is loaded, so a line can start at once. */
  get warm() { return !!(voiceLoad?.ready && voiceLoad.accent === this.accent); }

  /** Whether the line is already made and kept (a prepared chapter). */
  stored(item) { return !!item?.made; }

  /** Whether the line's sound is at hand, so it can be played from any word in it. */
  keeps(item) { return this.stored(item) || (!!item && this.kept === item); }

  /** A line cut in two at a character. */
  cut(item, at) {
    const a = item.text.slice(0, at).trimEnd();
    const b = item.text.slice(at);
    const { made, chapter, ...rest } = item; // neither part has a sound kept
    return [{ ...rest, text: a, say: sayable(a), gap: GAPS.part }, { ...rest, text: b, say: sayable(b), at: (item.at || 0) + at }];
  }

  /** Seconds of work for a second of speech, on this phone: the last lines made, or what it has found out before. */
  get work() {
    const made = this.made.reduce((n, x) => n + x[0], 0);
    const heard = this.made.reduce((n, x) => n + x[1], 0);
    return Math.min(1, this.made.length >= 4 ? made / heard : packs?.info?.work || 0.5);
  }

  /**
   * How to begin when none of the next lines has been made yet, so that the first sound comes soon and no silence
   * after it: a line there is no time to make while the ones before it are heard is cut at a pause in it, and the first
   * sound waits until the rest can keep up. { items, hold: how long after the work begins the first sound may come, in
   * ms, ahead: or once that many of the lines after the first are made }.
   */
  quickStart(lines, rate = 1) {
    const work = this.work * 1.2; // (to be on the safe side)
    const says = (n) => Math.max(0.35, n / SAYS / (rate || 1) + 0.15); // seconds
    const length = (it) => (typeof it === 'object' ? it.say : sayable(it)).length;
    const takes = (it, n = length(it)) => (this.handles(it) && !this.keeps(it) ? work * (says(n) + 0.4) : 0);
    const todo = [...lines];
    const items = [];
    let made = 0; // seconds of work, and of sound, up to here
    let heard = 0;
    let hold = 0;
    let ahead = 0;
    let count = 0;
    let cuts = 0;
    while (todo.length) {
      let it = todo.shift();
      const room = Math.max(hold, 1.5) + heard - made;
      if (cuts < 4 && typeof it === 'object' && takes(it) > room && it.say.length >= 60) {
        const at = [...it.text.matchAll(PAUSES)].map((m) => m.index + m[0].length).filter((i) => i >= 20 && i <= it.text.length - 20);
        // the longest part there is time for, or else the shortest
        const cut = at.filter((i) => takes(it, i) <= room).pop() || at[0];
        if (cut) {
          const [a, b] = this.cut(it, cut);
          it = a;
          todo.unshift(b);
          cuts++;
        }
      }
      const t = takes(it);
      if (t && items.length) count++;
      made += t;
      if (made - heard > hold) { hold = made - heard; ahead = count; }
      heard += says(length(it)) + (it.gap ?? GAPS.sentence) / 1000;
      items.push(it);
    }
    return { items, hold: Math.min(5000, Math.round(hold * 1000)), ahead };
  }

  /** Has the next lines made (or, from a prepared chapter, unpacked) while this one is heard. */
  prepare(items, rate) {
    const list = items.filter((it) => this.handles(it)).map((it) => this.clip(it, rate));
    if (list.length) nativeVoice.prepare(list);
  }

  /**
   * Resolves { outcome: done | stopped | failed, char, error } once the line has been heard (or cut off: char is
   * the character it had come to). onStart: its sound began (the first line waits for the voice to load). from: the
   * character to start at, for a line whose sound is kept. onAt(char): the character it has come to, now and then.
   * begin: how long the first sound waits for the lines after it (quickStart).
   */
  async speak(item, rate, onStart = null, from = 0, onAt = null, begin = null) {
    const text = typeof item === 'object' ? item.text : item;
    const clip = this.clip(item, rate);
    if (from > 0) clip.from = partAt(text, from);
    if (begin?.hold && begin.ahead) Object.assign(clip, { hold: begin.hold, ahead: begin.ahead });
    const { cleared } = this;
    if (!this.stored(item)) this.ready().catch(() => {}); // noted as loaded; the line itself waits for it on the phone
    lineStarted = (id) => {
      if (id !== clip.id) return;
      this.voices?.begin();
      onStart?.();
    };
    lineAt = (id, part) => { if (id === clip.id) onAt?.(charAt(text, part)); };
    const r = await nativeVoice.play(clip).catch((e) => ({ outcome: 'failed', error: String(e?.message || e) })) || { outcome: 'failed' };
    if (r.outcome === 'done' && !r.stored && r.audioMs > 400) this.noteSpeed(r.makeMs, r.audioMs);
    if (r.outcome === 'failed' && this.stored(item)) {
      // the kept sound can't be played: made afresh
      item.made = false;
      delete item.chapter;
      return this.speak(item, rate, onStart, from, onAt, begin);
    }
    if (r.outcome === 'stopped') {
      if (r.part != null) r.char = charAt(text, r.part);
      if (r.kept && cleared === this.cleared) this.kept = item;
    }
    return r;
  }

  // Lines are made a few ahead, so a phone can keep up if it makes speech about as fast as it is heard.
  noteSpeed(makeMs, audioMs) {
    this.made.push([makeMs, audioMs]);
    if (this.made.length > 12) this.made.shift();
    if (this.slowTold || this.made.length < 8) return;
    const made = this.made.reduce((n, x) => n + x[0], 0);
    const heard = this.made.reduce((n, x) => n + x[1], 0);
    if (made > heard * 1.1) {
      this.slowTold = true;
      this.onSlow?.();
    }
  }

  stop(clear = false) {
    if (clear) { this.cleared++; this.kept = null; }
    lineStarted = null;
    nativeVoice?.stop(clear);
  }
}

let lineStarted = null;
let lineAt = null;
nativeVoice?.onLine((d) => lineStarted?.(d?.id));
nativeVoice?.onAt((d) => lineAt?.(d?.id, d?.part));

const interruptSubs = new Set();
let interruptListening = false;
/** Another app took the sound (a call, music) and the natural voice stopped. */
export function onVoiceInterrupted(fn) {
  if (!nativeVoice) return () => {};
  if (!interruptListening) {
    interruptListening = true;
    nativeVoice.onInterrupted(() => interruptSubs.forEach((f) => f()));
  }
  interruptSubs.add(fn);
  return () => interruptSubs.delete(fn);
}

/** Plays a sample of one voice (Settings, the book's voices). Resolves when it has been heard. */
export async function previewVoice(sid, { rate = 1, text = SAMPLE } = {}) {
  const v = voiceById(sid);
  await loadVoice(v.accent);
  nativeVoice.stop(false);
  return nativeVoice.play({ id: `preview.${sid}.${hash(text)}`, text: sayable(text), sid, speed: rate, gap: 0, accent: v.accent });
}
export const stopPreview = () => nativeVoice?.stop(false);

// ---- who says what, in one book ---------------------------------------------------------------------------------

// a request's passage at most: about 1,000 tokens, which leaves room for the rest in the 2,560 the model reads at
// once (SpeakerModel.java)
const PASSAGE_CHARS = 3600;

// what analyzePage carries from one page to the next (everything but the cast, which is the book's)
const snapshot = (ctx) => ({
  open: ctx.open, openSpeaker: ctx.openSpeaker, recent: [...ctx.recent], lastSpeechPara: ctx.lastSpeechPara,
  paraIndex: ctx.paraIndex, mentioned: { ...ctx.mentioned }, singles: ctx.singles, pending: ctx.pending,
});

/**
 * One book's lines and voices. paragraphs(page) resolves the page's paragraphs as text. Options: narrator (a
 * voice id), characters (a voice for each character, or the narrator reads everything), model ('qwen3' |
 * 'qwen2': the speaker model's family, when it is to be used).
 */
export class BookVoices {
  constructor({ book, paragraphs, narrator = DEFAULT_NARRATOR, characters = true, model = null }) {
    this.bookId = book.id;
    this.cast = structuredClone(book.voices?.cast || {});
    this.paragraphs = paragraphs;
    this.narrator = narrator;
    this.characters = characters;
    this.model = model;
    this.extras = { ...book.voices?.extras }; // names the model may yet give a line to, and the voice they would have
    this.prepared = null; // the book's prepared chapters (chapters.js)
    this.pages = new Map(); // page -> { page, segs, items, after, english }
    this.loading = new Map();
    this.quotes = { s: 0, d: 0 }; // paragraphs opening with ‘single’ and “double” quotation marks
    this.asked = new Set();
    this.queue = [];
    this.busy = false;
    this.begun = false; // the first line can be heard: the speaker model may start
    this.closed = false;
    this.onCast = null;
    this.dirty = false;
    this.saveTimer = 0;
  }

  persist() {
    if (!this.dirty) return;
    this.dirty = false;
    const cast = {};
    for (const [name, c] of Object.entries(this.cast)) {
      if (name.startsWith('#')) continue;
      const keep = { g: c.g, n: c.n || 0 };
      for (const k of ['v', 'lg', 'vm', 'vf', 'fixed']) if (c[k] != null && c[k] !== 0 && c[k] !== false) keep[k] = c[k];
      cast[name] = keep;
    }
    if (state.books.has(this.bookId)) setBookLocal(this.bookId, { voices: { cast, extras: this.extras } });
  }

  // saved within a few seconds of a change (changes keep coming while reading, so the wait doesn't restart)
  changed() {
    this.dirty = true;
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = 0;
        this.persist();
      }, 4000);
    }
    this.onCast?.();
  }

  /** The lines of a page, in order: { text (as on the page), say, seg, page, english }. */
  async pageItems(page) {
    // from a chapter prepared on the phone: who says each line is settled, and its sound is kept
    const kept = await this.prepared?.pageItems(page, this).catch((e) => { console.warn('prepared chapter', e); return null; });
    if (kept) return kept;
    const r = await this.analyze(page);
    this.refine(page);
    // and the page after, so its answers are there before its first lines are made
    this.analyze(page + 1).then(() => this.refine(page + 1), () => {});
    return r.items;
  }

  analyze(page, { lookBack = true } = {}) {
    if (this.pages.has(page)) return Promise.resolve(this.pages.get(page));
    if (this.loading.has(page)) return this.loading.get(page);
    const p = (async () => {
      // the page before sets the scene: a quotation still open, who was talking
      let prev = this.pages.get(page - 1) || (this.loading.has(page - 1) ? await this.loading.get(page - 1) : null);
      if (!prev && lookBack && page > 1) prev = await this.analyze(page - 1, { lookBack: false }).catch(() => null);
      // the page's paragraphs as they are spoken, and which paragraph on the page each one is
      const sources = [];
      (await this.paragraphs(page)).forEach((raw, para) => {
        const src = spoken(raw);
        if (src.text) sources.push({ src, para });
      });
      const paras = sources.map((x) => x.src.text);
      const ctx = newContext();
      if (prev) Object.assign(ctx, structuredClone(prev.after));
      ctx.cast = this.cast;
      for (const s of paras) {
        if (s.startsWith('‘')) this.quotes.s++;
        else if (s.startsWith('“') || s.startsWith('"')) this.quotes.d++;
      }
      ctx.singles = this.quotes.s > this.quotes.d * 2 && this.quotes.s >= 3;
      const before = Object.keys(this.cast).length;
      const first = ctx.paraIndex;
      const segs = analyzePage(paras, ctx);
      for (const s of segs) s.page = page;
      const english = looksEnglish(paras.join(' '));
      const r = { page, segs, items: this.itemsOf(sources, segs, first, page, english), after: snapshot(ctx), english };
      this.pages.set(page, r);
      this.learnGenders();
      if (Object.keys(this.cast).length !== before) this.changed();
      return r;
    })();
    this.loading.set(page, p);
    p.finally(() => this.loading.delete(page)).catch(() => {});
    return p;
  }

  /** Men's and women's voices for characters whose names don't say which they are (see learnGenders). */
  learnGenders() {
    this.scanned ||= new Map();
    if (!learnGenders(this.cast, [...this.pages].map(([p, r]) => [p, r.segs]), this.scanned)) return;
    for (const c of Object.values(this.cast)) {
      const g = voiceGender(c);
      if (g && c.v != null && !c.fixed && voiceById(c.v).g !== g) delete c.v;
    }
    castVoices(this.cast, this.narrator);
    this.changed();
  }

  // sources: [{ src, para }], the page's paragraphs; segs count paragraphs from `first`
  itemsOf(sources, segs, first, page, english) {
    const items = [];
    const finders = sources.map((x) => finder(x.src.text));
    const add = (text, seg, k) => {
      const { src, para } = sources[k];
      for (const piece of chunkForSpeech(splitSentences(text))) {
        const at = finders[k](piece);
        const say = sayable(piece);
        if (HAS_WORD.test(say)) items.push({ text: piece, say, seg, page, english, para, at, src });
      }
    };
    // without character voices, whole paragraphs read best (a sentence's quotation and its "she said" together)
    if (!this.characters) sources.forEach((x, k) => add(x.src.text, null, k));
    else for (const seg of segs) add(seg.text, seg, seg.para - first);
    items.forEach((it, i) => {
      const next = items[i + 1];
      const last = !next || next.para !== it.para;
      const ends = /[.!?…][”’"'»)\]]*$/.test(it.text);
      it.gap = !last ? (ends ? GAPS.sentence : GAPS.part) : ends || it.src.text.length > 90 ? GAPS.para : GAPS.title;
    });
    return items;
  }

  /** Lines not heard yet take the voices as they are now (after the reader changed one). */
  resettle() {
    for (const r of this.pages.values()) for (const it of r.items) delete it.sid;
  }

  /** The voice for a line. */
  voiceFor(item) {
    const seg = item?.seg;
    if (!seg || seg.kind !== 'q' || !this.characters) return this.narrator;
    const who = seg.speaker;
    if (who === NARRATOR) return this.narrator; // "I said": the narrator is the one talking
    if (!who) return unknownVoice(this.narrator, seg.g);
    if (who === '#he' || who === '#she') return unknownVoice(this.narrator, who === '#he' ? 'm' : 'f');
    let c = this.cast[who];
    if (!c) c = this.cast[who] = { g: genderOf(who), n: 1 };
    if (c.v == null || c.v === this.narrator) {
      delete c.v;
      castVoices(this.cast, this.narrator);
      this.changed();
    }
    return c.v;
  }

  /** The voice a name has, or would have if a line turned out to be theirs. */
  voiceOfName(name) {
    if (this.cast[name]) return this.voiceFor({ seg: { kind: 'q', speaker: name } });
    if (this.extras[name] == null || this.extras[name] === this.narrator) {
      const all = { ...this.cast };
      for (const [n, v] of Object.entries(this.extras)) if (v !== this.narrator) all[n] ||= { g: genderOf(n), n: 0, v };
      const c = all[name] = { g: genderOf(name), n: 0 };
      castVoices(all, this.narrator);
      this.extras[name] = c.v;
      this.changed();
    }
    return this.extras[name];
  }

  /** Someone a prepared chapter found speaking: one of the book's characters from now on, with that voice. */
  adopt(name, v, lines = 1) {
    if (!name || name.startsWith('#')) return;
    const c = this.cast[name];
    if (c && (c.v === v || c.fixed)) return;
    this.cast[name] = { ...(c || { g: genderOf(name), n: lines }), v };
    delete this.extras[name];
    this.changed();
  }

  /** The characters met so far, the ones who speak most first: [{ name, g, n, v }]. */
  characterList() {
    castVoices(this.cast, this.narrator);
    return Object.entries(this.cast)
      .filter(([name]) => !name.startsWith('#'))
      .map(([name, c]) => ({ name, g: voiceGender(c) || '?', n: c.n || 0, v: c.v }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }

  /** The reader picked a voice for a character. */
  setCharacterVoice(name, v) {
    const c = this.cast[name];
    if (!c) return;
    c.v = v;
    c.fixed = true;
    this.resettle();
    this.changed();
  }

  setNarrator(v) {
    this.narrator = v;
    // a character with the narrator's new voice gets another one
    for (const c of Object.values(this.cast)) if (c.v === v) delete c.v;
    castVoices(this.cast, v);
    this.resettle();
    this.changed();
  }

  // ---- the model -------------------------------------------------------------------------------------------------

  /** Asks the model about the page's lines the words don't settle (in the background, a page at a time). */
  refine(page) {
    if (!this.model || this.asked.has(page) || this.closed) return;
    if (this.prepared?.working(page)) return; // the phone is asking about the whole chapter
    this.asked.add(page);
    this.queue.push(page);
    this.pump();
  }

  /** A line is being heard: from now on the model may work too (it would hold up the first line). */
  begin() {
    if (this.begun) return;
    this.begun = true;
    this.pump();
  }

  /** Reading aloud stopped: no more questions until it goes on. What is left to ask is kept. */
  rest() { this.begun = false; }

  async pump() {
    if (this.busy || !this.begun) return;
    this.busy = true;
    try {
      while (this.queue.length && this.begun && !this.closed) {
        const r = this.pages.get(this.queue[0]);
        let over = true;
        try {
          if (r?.english) over = await this.ask(r);
        } catch (e) {
          if (e?.code === 'cancelled' || this.closed) break;
          console.warn('speaker model', e);
          if (e?.code === 'load') { this.model = null; break; } // it won't run here
        }
        if (over) this.queue.shift();
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * A page cut into passages short enough for the model (whole paragraphs, up to PASSAGE_CHARS), each with the end
   * of what came before it: [{ before: [segment], part: [segment] }].
   */
  passages(r) {
    const prev = this.pages.get(r.page - 1);
    const parts = [];
    let cur = [];
    let size = 0;
    for (const s of r.segs) {
      if (size + s.text.length > PASSAGE_CHARS && cur.length && s.para !== cur[cur.length - 1].para) {
        parts.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(s);
      size += s.text.length;
    }
    if (cur.length) parts.push(cur);
    return parts.map((part, i) => ({ part, before: i ? parts[i - 1].slice(-6) : prev ? prev.segs.slice(-6) : [] }));
  }

  /** Asks about a page, passage by passage. Resolves whether that is all of it (not when reading stopped meanwhile). */
  async ask(r) {
    const parts = this.passages(r);
    for (r.asked ||= 0; r.asked < parts.length; r.asked++) {
      if (!this.begun || this.closed) return false;
      const { before, part } = parts[r.asked];
      const req = buildRequest([...before, ...part], this.cast, { model: this.model, askFrom: before.length });
      if (!req) continue;
      await loadModel();
      if (!this.begun || this.closed) return false;
      const out = await nativeVoice.llmRun({ prompt: req.prompt, grammar: req.grammar, maxTokens: req.maxTokens });
      if (!applyAnswer(req, out.text, this.cast)) continue;
      for (const s of part) {
        if (s.how !== 'model' || !s.speaker) continue;
        const c = this.cast[s.speaker] ||= { g: genderOf(s.speaker), n: 0 };
        c.n = (c.n || 0) + 1;
      }
      castVoices(this.cast, this.narrator);
      this.changed();
    }
    return true;
  }

  close() {
    this.closed = true;
    this.queue = [];
    if (this.busy) nativeVoice?.llmCancel();
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    this.persist();
  }
}

/** The narrator's voice and the voices on offer, for menus: [{ id, name, g, accent }]. */
export const NATURAL_VOICES = VOICES;
