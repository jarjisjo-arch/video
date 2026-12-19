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
 * Checks the packs (and, with fresh: true, the phone and the list of packs online). Keeps checking while one
 * downloads. force: a new check even when one is under way (after starting, cancelling or removing a pack).
 */
export function refreshNatural({ fresh = false, force = false } = {}) {
  if (!nativeVoice) return Promise.resolve(null);
  if (pending && !fresh && !force) return pending;
  const run = (async () => {
    const info = !packs?.info || fresh ? await nativeVoice.info().catch(() => packs?.info || { engine: false, llm: false }) : packs.info;
    let man = packs?.manifest || null;
    if (!man || fresh) man = await nativeVoice.manifest(MANIFEST_URL).catch(() => man);
    const status = await nativeVoice.status(defsOf(man)).catch(() => packs?.status || {});
    packs = { info, manifest: man, status };
    publish();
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
  const promise = nativeVoice.load({ pack: VOICE_PACK, accent }).then((r) => {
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

/** Frees the voice's memory (when leaving a book). */
export function releaseVoice() {
  if (!voiceLoad || !nativeVoice) return;
  voiceLoad = null;
  nativeVoice.unload();
}

let modelLoad = null;
let modelIdle = 0;
function loadModel() {
  clearTimeout(modelIdle);
  if (!modelLoad) {
    modelLoad = nativeVoice.llmLoad({ pack: SPEAKERS_PACK, file: 'model.gguf', ctx: MODEL_CTX, threads: 2 }).catch((e) => {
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

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/**
 * Plays lines for the read-aloud Speaker. Lines are strings (read by the narrator) or the items of
 * BookVoices.pageItems() (read by whoever says them).
 */
export class NaturalEngine {
  constructor({ narrator = DEFAULT_NARRATOR, voices = null } = {}) {
    this.narrator = narrator;
    this.voices = voices;
    this.made = []; // [made ms, heard ms] for the last lines, to notice a phone too slow for the voice
    this.slowTold = false;
    this.onSlow = null;
  }

  get accent() { return voiceById(this.narrator).accent; }

  /** Whether this line is the natural voice's to read (English words), or the phone's own voice's. */
  handles(item) {
    if (item && typeof item === 'object') return item.english !== false && speakable(item.say);
    return speakable(sayable(item));
  }

  sid(item) {
    return item && typeof item === 'object' && this.voices ? this.voices.voiceFor(item) : this.narrator;
  }

  /** The character saying this line, for showing their name ('' for the narrator or someone unknown). */
  who(item) {
    const seg = item && typeof item === 'object' ? item.seg : null;
    if (!seg || seg.kind !== 'q' || !this.voices?.characters) return '';
    const name = seg.speaker || '';
    return name && !name.startsWith('#') ? name : '';
  }

  clip(item, rate) {
    const say = typeof item === 'object' ? item.say : sayable(item);
    const sid = this.sid(item);
    const speed = Math.round((rate || 1) * 100) / 100;
    return { id: `${hash(say)}.${say.length}.${sid}.${speed}`, text: say, sid, speed };
  }

  /** The voice ready to play (it takes a few seconds the first time). */
  ready() { return loadVoice(this.accent); }

  /** Whether the voice is loaded, so a line can start at once. */
  get warm() { return !!(voiceLoad?.ready && voiceLoad.accent === this.accent); }

  prepare(items, rate) {
    const list = items.filter((it) => this.handles(it)).map((it) => this.clip(it, rate));
    if (list.length) this.ready().then(() => nativeVoice.prepare(list), () => {});
  }

  /** Resolves { outcome: done | stopped | failed, error } once the line has been heard (or cut off). */
  async speak(item, rate) {
    try {
      await this.ready();
    } catch (e) {
      return { outcome: 'failed', error: String(e?.message || e) };
    }
    const r = await nativeVoice.play(this.clip(item, rate)).catch((e) => ({ outcome: 'failed', error: String(e?.message || e) }));
    if (r?.outcome === 'done' && r.audioMs > 400) this.noteSpeed(r.makeMs, r.audioMs);
    return r || { outcome: 'failed' };
  }

  // Lines are made a few ahead, so a phone can keep up if it makes speech about as fast as it is heard.
  noteSpeed(makeMs, audioMs) {
    this.made.push([makeMs, audioMs]);
    if (this.made.length > 12) this.made.shift();
    if (this.slowTold || this.made.length < 8) return;
    const made = this.made.reduce((n, x) => n + x[0], 0);
    const heard = this.made.reduce((n, x) => n + x[1], 0);
    if (made > heard * 1.15) {
      this.slowTold = true;
      this.onSlow?.();
    }
  }

  stop(clear = false) { nativeVoice?.stop(clear); }
}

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
  return nativeVoice.play({ id: `preview.${sid}.${rate}.${hash(text)}`, text: sayable(text), sid, speed: rate });
}
export const stopPreview = () => nativeVoice?.stop(false);

// ---- who says what, in one book ---------------------------------------------------------------------------------

// tokens the model reads at once: its memory grows with this (Qwen3 1.7B: about 115 KB a token, so 290 MB)
const MODEL_CTX = 2560;
const PASSAGE_CHARS = 3600; // a request's passage at most (about 1,000 tokens, with room for the rest)
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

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
    this.pages = new Map(); // page -> { page, segs, items, after, english }
    this.loading = new Map();
    this.quotes = { s: 0, d: 0 }; // paragraphs opening with ‘single’ and “double” quotation marks
    this.asked = new Set();
    this.queue = [];
    this.busy = false;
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
    if (state.books.has(this.bookId)) setBookLocal(this.bookId, { voices: { cast } });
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
    const r = await this.analyze(page);
    this.refine(page);
    return r.items;
  }

  analyze(page, { lookBack = true } = {}) {
    if (this.pages.has(page)) return Promise.resolve(this.pages.get(page));
    if (this.loading.has(page)) return this.loading.get(page);
    const p = (async () => {
      // the page before sets the scene: a quotation still open, who was talking
      let prev = this.pages.get(page - 1) || (this.loading.has(page - 1) ? await this.loading.get(page - 1) : null);
      if (!prev && lookBack && page > 1) prev = await this.analyze(page - 1, { lookBack: false }).catch(() => null);
      const paras = (await this.paragraphs(page)).map(norm).filter(Boolean);
      const ctx = newContext();
      if (prev) Object.assign(ctx, structuredClone(prev.after));
      ctx.cast = this.cast;
      for (const s of paras) {
        if (s.startsWith('‘')) this.quotes.s++;
        else if (s.startsWith('“') || s.startsWith('"')) this.quotes.d++;
      }
      ctx.singles = this.quotes.s > this.quotes.d * 2 && this.quotes.s >= 3;
      const before = Object.keys(this.cast).length;
      const segs = analyzePage(paras, ctx);
      for (const s of segs) s.page = page;
      const english = looksEnglish(paras.join(' '));
      const r = { page, segs, items: this.itemsOf(paras, segs, page, english), after: snapshot(ctx), english };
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

  itemsOf(paras, segs, page, english) {
    const items = [];
    const add = (text, seg) => {
      for (const piece of chunkForSpeech(splitSentences(text))) {
        const say = sayable(piece);
        if (HAS_WORD.test(say)) items.push({ text: piece, say, seg, page, english });
      }
    };
    // without character voices, whole paragraphs read best (a sentence's quotation and its "she said" together)
    if (!this.characters) for (const p of paras) add(p, null);
    else for (const seg of segs) add(seg.text, seg);
    return items;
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
    this.changed();
  }

  setNarrator(v) {
    this.narrator = v;
    // a character with the narrator's new voice gets another one
    for (const c of Object.values(this.cast)) if (c.v === v) delete c.v;
    castVoices(this.cast, v);
    this.changed();
  }

  // ---- the model -------------------------------------------------------------------------------------------------

  /** Asks the model about the page's lines the words don't settle (in the background, a page at a time). */
  refine(page) {
    if (!this.model || this.asked.has(page) || this.closed) return;
    this.asked.add(page);
    this.queue.push(page);
    this.pump();
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length && !this.closed) {
        const page = this.queue.shift();
        const r = this.pages.get(page);
        if (!r || !r.english) continue;
        try {
          await this.ask(r);
        } catch (e) {
          if (e?.code === 'cancelled' || this.closed) break;
          console.warn('speaker model', e);
          if (e?.code === 'load') { this.model = null; break; } // it won't run here
        }
      }
    } finally {
      this.busy = false;
    }
  }

  async ask(r) {
    const prev = this.pages.get(r.page - 1);
    const context = prev ? prev.segs.slice(-6) : [];
    // passages short enough for the model: whole paragraphs, up to PASSAGE_CHARS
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
    let named = 0;
    for (let i = 0; i < parts.length && !this.closed; i++) {
      const before = i === 0 ? context : parts[i - 1].slice(-6);
      const req = buildRequest([...before, ...parts[i]], this.cast, { model: this.model, askFrom: before.length });
      if (!req) continue;
      await loadModel();
      if (this.closed) return;
      const out = await nativeVoice.llmRun({ prompt: req.prompt, grammar: req.grammar, maxTokens: req.maxTokens });
      named += applyAnswer(req, out.text, this.cast);
    }
    if (named) {
      for (const s of r.segs) {
        if (s.how === 'model' && s.speaker && !this.cast[s.speaker]) this.cast[s.speaker] = { g: genderOf(s.speaker), n: 0 };
        if (s.how === 'model' && this.cast[s.speaker]) this.cast[s.speaker].n = (this.cast[s.speaker].n || 0) + 1;
      }
      castVoices(this.cast, this.narrator);
      this.changed();
    }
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
