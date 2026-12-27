// The natural voice: Kokoro reads aloud on the phone, with a voice for the narrator and one for each
// character. Only in the Android app, and only for English for now.
//
// Two packs download from Bookden's release on GitHub, with Android's download manager, like a game's extra
// content: the voice itself (about 119 MB, required) and an AI (optional) that reads the story and works out
// who says each line (who.js). Both can be removed in Settings.
//
// BookVoices cuts each page into narration and speech, has the AI read what surrounds it for who speaks (until it
// has answered, or without it, the words' own guess stands: speakers.js) and gives every character a voice that
// stays theirs for the whole book (saved with the book). NaturalEngine plays the lines for the read-aloud Speaker
// (tts.js), making the next few into sound ahead of time.

import { nativeVoice } from '../native.js';
import { state, setBookLocal } from '../store.js';
import { splitSentences, chunkForSpeech } from '../util.js';
import { t } from '../i18n.js';
import {
  NARRATOR, newContext, analyzePage, castVoices, pools, unknownVoice, namelessVoice, voiceById, genderOf, guessGender, isRole, learnGenders, voiceGender,
} from './speakers.js';
import { whoRequest, applyWho } from './who.js';
import { spoken, finder, charAt, partAt } from './place.js';

export const MANIFEST_URL = 'https://github.com/jarjisjo-arch/video/releases/download/bookden-voices/manifest.json';
export const VOICE_PACK = 'kokoro-en';
export const SPEAKERS_PACK = 'who';
const OLD_PACK = 'speakers'; // the chat model that did this before: 1.1 GB, and wrong far more often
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
  return out.filter((d) => d.pack !== OLD_PACK).concat({ pack: OLD_PACK, kind: 'file', file: 'model.gguf' });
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
    const info = !packs?.info || fresh ? await nativeVoice.info().catch(() => packs?.info || { engine: false, who: false }) : packs.info;
    let man = packs?.manifest || savedManifest();
    if (fresh && !man) man = await onlineManifest(null);
    const status = await nativeVoice.status(defsOf(man)).catch(() => packs?.status || {});
    packs = { info, manifest: man, status };
    publish();
    if (fresh || (!packInfo(SPEAKERS_PACK) && Date.now() - looked > 600000)) lookOnline(man);
    replaceOld().catch((e) => console.warn('speakers pack', e));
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

// Whoever had the AI of before gets the new one in its place, by itself (over Wi-Fi). It is a fraction of the size.
let replacing = false;
async function replaceOld() {
  const old = packs.status[OLD_PACK];
  if (replacing || !old || (old.state === 'none' && !old.have)) return;
  if (speakersSupported() && !packInfo(SPEAKERS_PACK)) return; // (the list of packs hasn't been read yet)
  replacing = true;
  try {
    const has = onPhone(old);
    await nativeVoice.remove(OLD_PACK, true);
    packs.status[OLD_PACK] = { state: 'none' };
    if (has && speakersSupported() && packStatus(SPEAKERS_PACK).state === 'none') await downloadPack(SPEAKERS_PACK);
  } finally {
    replacing = false;
  }
}

// a newer list of packs, when there is one: the packs are looked at again with it
let looking = false;
let looked = 0;
async function lookOnline(was) {
  if (looking) return;
  looking = true;
  looked = Date.now();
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
/** The AI that works out who speaks can run here: the phone's processor can (who), and it has the memory (4 GB). */
export const speakersSupported = () => !!packs?.info?.who && (packs.info.memory || 0) >= 3.4e9;
export const speakersInstalled = () => speakersSupported() && onPhone(packStatus(SPEAKERS_PACK));
/** It is on its way: chapters planned now wait for it. */
export const speakersComing = () => speakersSupported() && !speakersInstalled() && isActive(packStatus(SPEAKERS_PACK));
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

let modelIdle = 0;
/** The AI takes about half a gigabyte of memory: let it go a while after reading aloud stops. */
export function releaseModelSoon(ms = 90000) {
  clearTimeout(modelIdle);
  modelIdle = setTimeout(() => nativeVoice?.whoUnload(), ms);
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

// The voice stops at every full stop, and doesn't know most of these.
const SPOKEN = {
  Mr: 'Mister', Mrs: 'Mrs', Ms: 'Ms', Messrs: 'Messers', Mme: 'Madame', Mlle: 'Mademoiselle', Dr: 'Doctor', Prof: 'Professor', Capt: 'Captain',
  Lt: 'Lieutenant', Lieut: 'Lieutenant', Sgt: 'Sergeant', Maj: 'Major', Cmdr: 'Commander', Supt: 'Superintendent', Insp: 'Inspector', Jr: 'Junior', vs: 'versus',
};
const SPOKEN_BEFORE_A_NAME = {
  M: 'Monsieur', St: 'Saint', Ste: 'Sainte', Sr: 'Senor', Sra: 'Senora', Srta: 'Senorita', Sig: 'Signor', Rev: 'Reverend', Hon: 'Honorable', Fr: 'Father',
  Col: 'Colonel', Gen: 'General', Adm: 'Admiral', Gov: 'Governor', Sen: 'Senator', Rep: 'Representative', Pres: 'President',
};
const SHORT = new RegExp(`(?<![\\p{L}\\p{N}.])(${Object.keys(SPOKEN).join('|')})\\.(?=\\s)`, 'gu');
const SHORT_BEFORE_A_NAME = new RegExp(`(?<![\\p{L}\\p{N}.]|\\p{Lu}\\. )(${Object.keys(SPOKEN_BEFORE_A_NAME).join('|')})\\.(?=\\s\\p{Lu}[^.])`, 'gu');

/**
 * The words as the voice should get them: no quotation marks, emoji or underscores for italics; words in
 * capitals for emphasis ("PLENTY of room", "It IS") as words, not spelled out (short ones like FBI stay
 * capitals); "Chapter VII" as "Chapter 7"; "Mr. Darcy", "St. Petersburg" and "J. R. R. Tolkien" without a stop.
 */
export function sayable(text) {
  return String(text || '')
    .replace(SHORT, (m, w) => SPOKEN[w])
    .replace(SHORT_BEFORE_A_NAME, (m, w) => SPOKEN_BEFORE_A_NAME[w])
    .replace(/\bNo\.\s?(?=\d)/g, 'Number ')
    .replace(/(?<![\p{L}\p{N}])(\p{Lu})\.(?=\s?\p{Lu}(?:\.|\p{Ll}))/gu, '$1 ')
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
const AHEAD_OF_AI = 3; // lines made ahead while the AI is reading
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
    this.kept = null; // { item, id } of the line that was stopped part-way: the phone still has its sound
    this.cleared = 0;
    this.turn = 0;
    this.asking = false; // a line waits for the AI to say whose it is
    this.later = []; // the lines after it, asked for meanwhile (prepare)
  }

  get accent() { return voiceById(this.narrator).accent; }

  /** Whether this line is the natural voice's to read (English words), or the phone's own voice's. */
  handles(item) {
    if (item && typeof item === 'object') return item.english !== false && speakable(item.say);
    return speakable(sayable(item));
  }

  /** A line's voice: settled in a prepared chapter; else whoever says it has it, as far as is known by now. */
  sid(item) {
    if (!item || typeof item !== 'object') return this.narrator;
    if (item.made != null) return item.sid;
    const round = this.voices?.round || 0;
    if (item.sid == null || item.round !== round) Object.assign(item, { sid: this.voices ? this.voices.voiceFor(item) : this.narrator, round });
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
  keeps(item) { return this.stored(item) || (!!item && this.kept?.item === item && this.kept.id === this.clip(item).id); }

  /** A line cut in two at a character. */
  cut(item, at) {
    const a = item.text.slice(0, at).trimEnd();
    const b = item.text.slice(at);
    const { made, chapter, asked, ...rest } = item; // neither part has a sound kept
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

  /**
   * Has the next lines made (or, from a prepared chapter, unpacked) while this one is heard. While the AI is reading only
   * the next few: it gets the phone's processor in between. None while a line waits for the AI, which begins only when the
   * voice has nothing to make: they are made after that line, by when it is known better who says them.
   */
  prepare(items, rate) {
    if (this.asking) { this.later.push([items, rate]); return; }
    const list = (this.voices?.busy ? items.slice(0, AHEAD_OF_AI) : items).filter((it) => this.handles(it)).map((it) => {
      const clip = this.clip(it, rate);
      if (typeof it !== 'object') return clip;
      if (it.asked && it.asked !== clip.id) clip.was = it.asked; // somebody else says it after all: not in that voice
      it.asked = clip.id;
      return clip;
    });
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
    const turn = ++this.turn;
    if (!this.stored(item)) this.ready().catch(() => {}); // noted as loaded; the line itself waits for it on the phone
    const wait = this.voices?.settling(item);
    if (wait) {
      this.asking = true;
      await wait;
      if (turn !== this.turn) return { outcome: 'stopped', char: from };
      this.asking = false;
    }
    const clip = this.clip(item, rate);
    if (from > 0) clip.from = partAt(text, from);
    if (begin?.hold && begin.ahead) Object.assign(clip, { hold: begin.hold, ahead: begin.ahead });
    const { cleared } = this;
    lineStarted = (id) => {
      if (id !== clip.id) return;
      this.voices?.begin();
      onStart?.();
    };
    lineAt = (id, part) => { if (id === clip.id) onAt?.(charAt(text, part)); };
    const heard = nativeVoice.play(clip).catch((e) => ({ outcome: 'failed', error: String(e?.message || e) }));
    for (const [items, at] of this.later.splice(0)) this.prepare(items, at);
    const r = await heard || { outcome: 'failed' };
    if (r.outcome === 'done' && !r.stored && r.audioMs > 400) this.noteSpeed(r.makeMs, r.audioMs);
    if (r.outcome === 'failed' && this.stored(item)) {
      // the kept sound can't be played: made afresh
      item.made = false;
      delete item.chapter;
      return this.speak(item, rate, onStart, from, onAt, begin);
    }
    if (r.outcome === 'stopped') {
      if (r.part != null) r.char = charAt(text, r.part);
      if (r.kept && cleared === this.cleared) this.kept = { item, id: clip.id };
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
    this.turn++;
    this.asking = false;
    this.later = [];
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

const PATIENCE = 15000; // ms a line may wait for the AI in all, until it has answered again
const GLANCE = { window: 700, around: 200 }; // the words around a line that waits, read before the whole passage
const CERTAIN = new Set(['ai', 'name', 'first-person', 'quoted', 'split']); // “…,” said Jane: nothing to wait for

// what analyzePage carries from one page to the next (everything but the cast, which is the book's)
const snapshot = (ctx) => ({
  open: ctx.open, cut: ctx.cut, openSpeaker: ctx.openSpeaker, recent: [...ctx.recent], lastSpeechPara: ctx.lastSpeechPara,
  paraIndex: ctx.paraIndex, mentioned: { ...ctx.mentioned }, singles: ctx.singles, pending: ctx.pending,
});

/**
 * One book's lines and voices. paragraphs(page) resolves the page's paragraphs as text. Options: narrator (a voice id),
 * characters (a voice for each character, or the narrator reads everything), smart (the AI is to work out who speaks), ai
 * (it is on the phone; it may be on its way still), pages (how many the book has), chapter(page): the chapter a page is in
 * ({ key, from, to }), or null where only a few pages at a time should be read (pages that are pictures).
 */
export class BookVoices {
  constructor({ book, paragraphs, narrator = DEFAULT_NARRATOR, characters = true, ai = false, smart = ai, pages = Infinity, chapter = null }) {
    this.bookId = book.id;
    this.cast = structuredClone(book.voices?.cast || {});
    for (const [name, c] of Object.entries(this.cast)) if (c.g !== 'm' && c.g !== 'f') c.g = genderOf(name); // (more names are known by now)
    this.paragraphs = paragraphs;
    this.narrator = narrator;
    this.characters = characters;
    this.smart = smart;
    this.ai = ai; // (until it turns out that it won't run on this phone)
    this.count = pages;
    this.chapter = chapter;
    this.nameless = new Map(); // "the girl" -> the voice she has
    this.chapters = new Map(); // chapter -> what the AI is asked about it, and has answered (see questions)
    this.round = 0; // goes up when lines may have other voices than before
    this.onVoices = null; // told then, and when the AI has read what it needs for now
    this.prepared = null; // the book's prepared chapters (chapters.js)
    this.pages = new Map(); // page -> { page, segs, items, after, english }
    this.loading = new Map();
    this.quotes = { s: 0, d: 0 }; // paragraphs opening with ‘single’ and “double” quotation marks
    this.at = 0; // the page being read
    this.busy = false; // the AI is reading
    this.looking = 0; // what it has said before is being fetched
    this.begun = false; // a line is heard, or waits: the AI may start
    this.rests = 0; // goes up when reading aloud is stopped
    this.patience = PATIENCE;
    this.news = []; // who waits for what the AI says next
    this.waiting = null; // the piece of speech that a line waits to hear the speaker of
    this.closed = false;
    this.onCast = null;
    this.dirty = false;
    this.saveTimer = 0;
  }

  /** The characters, as they are kept with the book. */
  kept() {
    const cast = {};
    for (const [name, c] of Object.entries(this.cast)) {
      if (name.startsWith('#')) continue;
      const keep = { g: c.g, n: c.n || 0 };
      for (const k of ['v', 'ai', 'ag', 'lg', 'vm', 'vf', 'fixed']) if (c[k] != null && c[k] !== 0 && c[k] !== false) keep[k] = c[k];
      cast[name] = keep;
    }
    return cast;
  }

  persist() {
    if (!this.dirty) return;
    this.dirty = false;
    if (state.books.has(this.bookId)) setBookLocal(this.bookId, { voices: { cast: this.kept() } });
  }

  /** Takes in what the AI, or a chapter prepared meanwhile, has found out about the characters: { name: { v, ai, ag } }. */
  merge(cast) {
    let news = false;
    for (const [name, c] of Object.entries(cast || {})) {
      const mine = this.cast[name] || { g: genderOf(name), n: 0 };
      const now = { ...mine, ...c, g: mine.g, n: Math.max(mine.n || 0, c.n || 0), ...(mine.fixed ? { v: mine.v, fixed: true } : {}) };
      if (now.v === this.narrator && !now.fixed) delete now.v;
      if (JSON.stringify(now) === JSON.stringify(this.cast[name])) continue;
      this.cast[name] = now;
      news = true;
    }
    if (news) this.changed();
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
    return r.items;
  }

  /** Whether the book writes its speech in ‘single’ quotation marks. */
  get singles() { return this.quotes.s > this.quotes.d * 2 && this.quotes.s >= 3; }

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
      ctx.singles = this.singles;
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
    const wrong = Object.keys(this.cast).filter((n) => {
      const c = this.cast[n];
      const g = voiceGender(c);
      return g && c.v != null && !c.fixed && voiceById(c.v).g !== g;
    });
    for (const n of wrong) delete this.cast[n].v;
    castVoices(this.cast, this.narrator, this.smart ? wrong : undefined);
    if (wrong.length) this.round++;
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
      // (a sentence the page's end cuts in two goes on without a pause)
      const cut = !next && !ends && /(?:,|(?:^|\s)\p{Ll}[\p{L}’'-]*|\p{L}[-\u2010])$/u.test(it.text);
      it.gap = !last ? (ends ? GAPS.sentence : GAPS.part) : cut ? GAPS.part : ends || it.src.text.length > 90 ? GAPS.para : GAPS.title;
    });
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
    if (isRole(who)) return this.voiceOfNameless(who, seg.g);
    let c = this.cast[who];
    if (!c) c = this.cast[who] = { g: genderOf(who), n: 1 };
    if (c.v == null || c.v === this.narrator) {
      delete c.v;
      // (without the AI everyone met so far, whoever says most first; with it, it isn't sure yet who speaks at all)
      castVoices(this.cast, this.narrator, this.smart ? [who] : undefined);
      this.changed();
    }
    return c.v;
  }

  /** The voice of someone who has no name here ("the girl", "his mother"). */
  voiceOfNameless(who, g) {
    const kind = g === 'm' || g === 'f' ? g : ['m', 'f'].includes(genderOf(who)) ? genderOf(who) : guessGender(who);
    const has = this.nameless.get(who);
    if (has != null && has !== this.narrator && voiceById(has).g === kind) return has;
    const v = namelessVoice(this.narrator, kind, new Set(this.nameless.values()));
    this.nameless.set(who, v);
    return v;
  }

  /** Someone who speaks in a prepared chapter: one of the book's characters from now on, with the voice they have there. */
  adopt(name, v) {
    if (!name || name.startsWith('#') || isRole(name) || this.cast[name]?.v != null) return;
    this.cast[name] = { ...(this.cast[name] || { g: genderOf(name), n: 1 }), v };
    this.changed();
  }

  /** The characters met so far, the ones who speak most first: [{ name, g, n, v }]. */
  characterList() {
    let names = Object.keys(this.cast).filter((n) => !n.startsWith('#'));
    // once the AI has read: the ones it has heard speak, and those the reader gave a voice
    if (this.smart && names.some((n) => this.cast[n].ai)) names = names.filter((n) => this.cast[n].ai || this.cast[n].fixed);
    castVoices(this.cast, this.narrator, names);
    return names
      .map((name) => [name, this.cast[name]])
      .map(([name, c]) => ({ name, g: voiceGender(c) || '?', n: c.ai || c.n || 0, v: c.v }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }

  /** The reader picked a voice for a character. */
  setCharacterVoice(name, v) {
    const c = this.cast[name];
    if (!c) return;
    c.v = v;
    c.fixed = true;
    this.round++;
    this.changed();
  }

  setNarrator(v) {
    this.narrator = v;
    // a character with the narrator's new voice gets another one
    const without = Object.keys(this.cast).filter((n) => this.cast[n].v === v);
    for (const n of without) delete this.cast[n].v;
    castVoices(this.cast, v, without);
    this.round++;
    this.changed();
  }

  // ---- who speaks, from the AI ---------------------------------------------------------------------------------------
  //
  // The AI reads the chapter a passage at a time, from the page being read on: about six pages in one go. Until it has
  // come to a page, the words' own guess stands for it (speakers.js), and a line they leave open waits a little.

  /** A page is about to be read: what the AI said about it before, if it did, and the AI reads on from it. */
  refine(page) {
    if (!this.ai || !this.characters || this.closed) return;
    this.at = page;
    this.looking++;
    this.spanOf(page).then((span) => this.questions(span)).catch((e) => { if (e?.code !== 'cancelled') console.warn('who speaks', e); })
      .finally(() => { this.looking--; this.tell(); });
    this.pump();
  }

  /** Before reading aloud is asked for: the AI reads the passage a page is in, so that who speaks there is known when it is. */
  early(page) {
    if (!this.ai || !this.characters || this.closed || this.prepared?.find(page)) return;
    this.at = page;
    this.pump(1);
  }

  /** A line is being heard: from now on the AI may work too (it would hold up the first line). */
  begin() {
    if (this.begun) return;
    this.begun = true;
    this.pump();
  }

  /** Reading aloud stopped: no more passages until it goes on. */
  rest() {
    this.begun = false;
    this.rests++;
    this.tell(); // no line waits for the AI any more
  }

  // reads passage after passage while reading aloud goes on; most: so many even when it doesn't
  async pump(most = 0) {
    if (this.busy || !(this.begun || most) || !this.ai || !this.at || this.closed) return;
    this.busy = true;
    clearTimeout(modelIdle);
    try {
      for (let next, k = 0; (this.begun || k < most) && !this.closed && (next = await this.nextPassage(this.at)); k++) {
        await this.glance(next);
        if (!this.closed) await this.read(next);
      }
    } catch (e) {
      if (e?.code !== 'cancelled' && !this.closed) {
        console.warn('who speaks', e);
        this.ai = false; // it won't run here: the words' own guess stands
      }
    } finally {
      this.busy = false;
      this.tell();
      if (!this.closed) {
        releaseModelSoon(); // until it is needed again
        this.onVoices?.();
      }
    }
  }

  /** The passage to read next for a page: the one it is in, those after it in its chapter, or the next chapter's first. */
  async nextPassage(page) {
    const span = await this.spanOf(page);
    const c = await this.questions(span);
    // (the page before is still being heard when the next one's lines are fetched)
    const i = c.req ? c.req.windows.findIndex((w, k) => !c.answers[k] && w.q.some(([, , p]) => c.req.segs[p].page >= page - 1)) : -1;
    if (i >= 0) return { span, c, i };
    if (page < span.to - 1 || span.to >= this.count) return null;
    const after = await this.spanOf(span.to + 1);
    const n = await this.questions(after);
    return n.req && !n.answers[0] ? { span: after, c: n, i: 0 } : null;
  }

  /** The chapter a page is in, or a few pages around it. */
  async spanOf(page) {
    const span = await this.chapter?.(page);
    if (span) return span;
    const from = Math.floor((page - 1) / 4) * 4 + 1;
    const to = Math.min(this.count, from + 3);
    return { key: `p${from}-${to}`, from, to };
  }

  /**
   * What the AI is asked about a chapter: { req (whoRequest; null when nobody speaks in it), answers: [for each passage;
   * the ones the phone has kept from before are there] }. A page before the chapter and one after it are read along.
   */
  questions(span) {
    if (!this.chapters.has(span.key)) {
      const c = this.compose(span);
      this.chapters.set(span.key, c);
      c.catch(() => this.chapters.delete(span.key));
    }
    return this.chapters.get(span.key);
  }

  async compose(span) {
    const segs = [];
    let from = 0;
    let to = 0;
    for (let p = Math.max(1, span.from - 1); p <= Math.min(this.count, span.to + 1); p++) {
      if (this.closed) throw Object.assign(new Error('closed'), { code: 'cancelled' });
      const r = await this.analyze(p).catch(() => null);
      if (p === span.from) from = segs.length;
      if (r?.english) segs.push(...r.segs);
      if (p === span.to) to = segs.length;
      await new Promise((ok) => { setTimeout(ok); }); // a page at a time, between other work
    }
    const c = { segs, to, req: whoRequest(segs, this.cast, { from, to, singles: this.singles }), answers: [] };
    if (!c.req) return c;
    const { answers } = await nativeVoice.whoKept({ book: this.bookId, chapter: span.key, keys: c.req.windows.map((w) => w.k) });
    c.answers = c.req.windows.map((w) => (answers?.[w.k] ? JSON.parse(answers[w.k]) : null));
    if (c.answers.some(Boolean)) await this.decide(c);
    return c;
  }

  /** Has the AI read a passage. The phone keeps its answer with the chapter: for the next time, and for when it is prepared. */
  async read({ span, c, i }) {
    const { k, ...request } = c.req.windows[i];
    const { answer } = await nativeVoice.whoRead({ book: this.bookId, chapter: span.key, key: k, request: JSON.stringify(request) });
    c.answers[i] = JSON.parse(answer);
    await this.decide(c);
  }

  /**
   * Reading aloud waits at a line, and the passage it is in takes the AI long: it reads the few hundred words around the
   * line first, so the line and those after it can be made. The whole passage comes next, and what it says then stands.
   */
  async glance({ span, c, i }) {
    const at = this.waiting ? c.segs.indexOf(this.waiting) : -1;
    if (at < 0) return;
    const req = whoRequest(c.segs, this.cast, { from: at, to: c.to, singles: this.singles, ...GLANCE });
    if (!req || req.windows[0].t.length * 1.5 > c.req.windows[i].t.length) return; // (no quicker)
    const { k, ...request } = req.windows[0];
    const { answer } = await nativeVoice.whoRead({ book: this.bookId, chapter: span.key, key: k, request: JSON.stringify(request) });
    await this.decide({ req, answers: req.windows.map((_, n) => (n ? null : JSON.parse(answer))) });
  }

  // who says each line of a chapter, from the AI's answers so far, and a voice for whoever turns out to speak
  async decide(c) {
    const { people, turns } = c.req;
    const r = await nativeVoice.whoDecide({
      request: JSON.stringify({ people, turns, answers: c.answers.filter(Boolean) }),
      narrator: this.narrator, pools: pools(this.narrator), cast: this.kept(), nameless: Object.fromEntries(this.nameless),
    });
    if (this.closed) return;
    applyWho(c.req, r.decision);
    c.req.windows.forEach((w, i) => { if (c.answers[i]) for (const [, , k] of w.q) c.req.segs[k].read = true; });
    if (c.answers.length && c.answers.every(Boolean)) for (const x of c.req.segs) x.read = true;
    this.nameless = new Map(Object.entries(r.nameless || {}));
    this.merge(r.cast);
    this.round++;
    this.patience = PATIENCE;
    this.tell();
    this.onVoices?.();
  }

  tell() {
    for (const ok of this.news.splice(0)) ok();
  }

  /**
   * Whether the AI has still to say who says a line the words leave open: null, or a promise for when it has (or has had
   * long enough). The line waits, so the AI needn't wait for a line to be heard first.
   */
  settling(item) {
    const seg = item?.seg;
    if (seg?.kind !== 'q' || !this.characters || !this.ai || seg.read || CERTAIN.has(seg.how)) return null;
    this.waiting = seg;
    if (!this.looking) this.begin();
    const open = () => this.ai && (this.busy || this.looking) && !this.closed && !seg.read && !CERTAIN.has(seg.how) && this.patience > 0;
    const heard = () => { if (this.waiting === seg) this.waiting = null; };
    if (!open()) { heard(); return null; }
    const { rests } = this;
    return (async () => {
      while (open()) {
        const t0 = performance.now();
        let timer = 0;
        await new Promise((ok) => { this.news.push(ok); timer = setTimeout(ok, this.patience); });
        clearTimeout(timer);
        if (rests !== this.rests) break; // reading aloud was stopped meanwhile
        if (!this.looking) this.begin(); // it hasn't been asked about this line before
        if (open()) this.patience -= performance.now() - t0;
      }
      heard();
    })();
  }

  close() {
    this.closed = true;
    if (this.busy) nativeVoice?.whoCancel();
    this.tell();
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    this.persist();
  }
}

/** The narrator's voice and the voices on offer, for menus: [{ id, name, g, accent }]. */
export { VOICES as NATURAL_VOICES } from './speakers.js';
