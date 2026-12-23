// Chapters prepared to listen to (Android app, natural voice). Bookden reads a chapter's text here and writes a plan
// for it: every line, who says it as far as the words tell, what to ask the speaker model about the rest, and a voice
// for everyone. The phone then works through the plan by itself, with Bookden closed or the screen off
// (folio-android/native/ChapterWorker.java): the model first, over the whole chapter, then every line made into
// sound. Reading aloud plays what is prepared, without a pause and without loading the voice.

import { nativeVoice } from '../native.js';
import { onBookDeleted } from '../store.js';
import { speakable, clipBase, hash } from './natural.js';
import { buildRequest, byTurns, genderAsked } from './speakers-llm.js';
import { voiceGender, voiceById } from './speakers.js';
import { spoken } from './place.js';

export const PLAN_VERSION = 1; // goes up when a plan made by an older Bookden no longer fits
const api = nativeVoice?.chapters || null;
export const chaptersSupported = !!api;

// ---- what a chapter is ----------------------------------------------------------------------------------------

const LONG = 45; // pages: longer chapters are prepared in parts
const PART = 25;
const BLOCK = 12; // pages at a time, in books without a list of contents

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/**
 * The book cut into chapters: [{ key, name, from, to }], covering every page. From its list of contents, at the level
 * that looks like chapters (parts hold chapters, chapters hold sections); a dozen pages at a time without one.
 * label(from, to) names a run of pages; part(name, n) names part n of a long chapter.
 */
export function chapterSpans(outline, pages, { label = (a, b) => `${a}–${b}`, part = (name, n) => `${name} (${n})` } = {}) {
  const items = (outline || []).filter((it) => it.page >= 1 && it.page <= pages && String(it.title || '').trim());
  let marks = [];
  for (let level = 0; level <= 3; level++) {
    const byPage = new Map(); // two entries on a page ("Part One", "Chapter 1"): the last names it
    for (const it of items) if ((it.level || 0) <= level) byPage.set(it.page, String(it.title).replace(/\s+/g, ' ').trim());
    const now = [...byPage].sort((a, b) => a[0] - b[0]).map(([page, name]) => ({ page, name }));
    if (now.length === marks.length) continue;
    const sizes = now.map((m, i) => (now[i + 1]?.page ?? pages + 1) - m.page).filter((n) => n > 1);
    if (marks.length >= 3 && median(sizes) < 4) break; // sections, not chapters
    marks = now;
    if (now.length >= 3 && median(sizes) <= LONG) break;
  }
  const out = [];
  const add = (name, from, to) => {
    if (to < from) return;
    const n = to - from + 1;
    if (n <= LONG) { out.push({ name, from, to }); return; }
    const parts = Math.ceil(n / PART);
    for (let i = 0; i < parts; i++) out.push({ name: part(name, i + 1), from: from + Math.floor((i * n) / parts), to: from + Math.floor(((i + 1) * n) / parts) - 1 });
  };
  if (marks.length < 2) {
    for (let a = 1; a <= pages; a += BLOCK) {
      const b = pages - (a + BLOCK - 1) < BLOCK / 2 ? pages : a + BLOCK - 1; // no crumbs at the end
      out.push({ name: label(a, b), from: a, to: b });
      if (b === pages) break;
    }
  } else {
    if (marks[0].page > 1) add(label(1, marks[0].page - 1), 1, marks[0].page - 1);
    marks.forEach((m, i) => add(m.name, m.page, (marks[i + 1]?.page ?? pages + 1) - 1));
  }
  return out.map((c) => ({ ...c, key: `p${c.from}-${c.to}` }));
}

export const spanAt = (spans, page) => spans.find((c) => page >= c.from && page <= c.to) || null;

// ---- planning a chapter ------------------------------------------------------------------------------------------

const breathe = () => new Promise((r) => setTimeout(r));

/** Names the voices a book is read with: the narrator, and the ones the reader picked. A chapter planned with others is out of date. */
export const voicesKey = (bv) => hash(JSON.stringify([bv.narrator, bv.characters, !!bv.model,
  Object.entries(bv.cast).filter(([, c]) => c.fixed).map(([name, c]) => [name, c.v]).sort((a, b) => (a[0] < b[0] ? -1 : 1))]));

/**
 * The plan for a chapter (see ChapterWorker.java): { version, key, title, name, from, to, narrator, characters, accent,
 * start, lines, segs, asks, voices, genders, … }, or null when there is nothing in it the voice can read. bv: the
 * book's BookVoices. place: where the reader is (work starts there). onPage(n): progress, for books read from pictures.
 */
export async function planChapter(bv, span, { title = '', place = null, onPage = null, alive = () => true } = {}) {
  const pages = [];
  for (let p = span.from; p <= span.to; p++) {
    onPage?.(p);
    pages.push(await bv.analyze(p));
    if (!alive()) return null;
    await breathe();
  }
  const lines = [];
  const segs = [];
  const at = new Map(); // a piece of speech -> its place in segs
  let start = 0;
  let chars = 0;
  for (const r of pages) {
    for (const it of r.items) {
      let q = -1;
      if (it.seg?.kind === 'q' && bv.characters) {
        q = at.get(it.seg) ?? -1;
        if (q < 0) {
          const who = it.seg.speaker || '';
          q = segs.push({ v: bv.voiceFor(it), w: who.startsWith('#') ? '' : who }) - 1;
          at.set(it.seg, q);
        }
      }
      const reads = it.english !== false && speakable(it.say);
      if (reads) chars += it.say.length;
      if (place && it.page === place.page && (it.para < place.para || (it.para === place.para && it.at <= (place.n || 0)))) start = lines.length;
      else if (place && it.page < place.page) start = lines.length + 1;
      lines.push({ p: it.page, a: it.para, o: it.at, t: it.text, s: it.say, h: clipBase(it.say), q, g: it.gap, ...(reads ? {} : { x: 1 }) });
    }
  }
  if (!chars) return null;
  const asks = [];
  const voices = {};
  const genders = {};
  if (bv.model && bv.characters) {
    for (const r of pages) {
      if (!r.english) continue;
      for (const { before, part } of bv.passages(r)) {
        const req = buildRequest([...before, ...part], bv.cast, { model: bv.model, askFrom: before.length });
        if (!req) continue;
        const of = req.ask.map((s) => (byTurns(s) || !at.has(s) ? null : { q: at.get(s), g: genderAsked(s) }));
        if (!of.some(Boolean)) continue;
        for (const n of req.names) {
          voices[n] ??= bv.voiceOfName(n);
          const g = voiceGender(bv.cast[n]);
          if (g) genders[n] = g;
        }
        asks.push({ prompt: req.prompt, grammar: req.grammar, max: req.maxTokens, lines: of });
      }
      await breathe();
    }
  }
  const plan = {
    version: PLAN_VERSION, title, name: span.name, from: span.from, to: span.to, narrator: bv.narrator, characters: bv.characters,
    accent: voiceById(bv.narrator).accent, model: !!asks.length, count: lines.length, chars, segs, asks, voices, genders, lines,
  };
  plan.asksKey = hash(JSON.stringify(asks));
  plan.key = hash(JSON.stringify(plan)); // the same text, voices and questions: nothing new to do
  plan.voicesKey = voicesKey(bv);
  plan.start = Math.min(start, lines.length - 1);
  return plan;
}

// ---- how long and how large ------------------------------------------------------------------------------------------

const CHARS_A_SECOND = 16; // as the voice reads, with the pauses between lines
export const CHARS_A_PAGE = 1700; // until the page is read
const BYTES_A_SECOND = 7000;

/** Minutes of listening in a chapter of so many characters. */
export const listenMinutes = (chars) => chars / CHARS_A_SECOND / 60;
export const listenBytes = (chars) => (chars / CHARS_A_SECOND) * BYTES_A_SECOND;

/** Roughly how long a chapter takes to prepare on this phone (ms): from its size, and how fast the phone has been. */
export function prepareMs(chars, { model = false } = {}) {
  const s = chapters?.info || {};
  const voice = (chars / CHARS_A_SECOND) * 1000 * (s.work || 0.6);
  // the model reads the chapter once, with a third again for the questions, and names a line every 250 characters or so
  const asks = model ? ((chars * 1.35) / 1000) * (s.askMs || 3800) + (chars / 250) * (s.lineMs || 800) : 0;
  return voice + asks;
}

// ---- what is on the phone ----------------------------------------------------------------------------------------------

let chapters = null; // { info, list } from the phone, for every book
let planning = null; // the chapter being read through for its plan: { book, key, page, from, to }
const subs = new Set();
const publish = () => subs.forEach((f) => f(chapters));
let pending = null;
let again = false;
let ticking = 0;

export const chaptersState = () => chapters;
export const planningNow = () => planning;
export function onChapters(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

/** Looks at what the phone has and is doing. Calls while one is under way are answered by the next. */
export function refreshChapters() {
  if (!api) return Promise.resolve(null);
  if (pending) { again = true; return pending; }
  pending = (async () => {
    do {
      again = false;
      const r = await api.list().catch(() => null);
      if (r) chapters = { info: r, list: r.chapters || [] };
      publish();
    } while (again);
    return chapters;
  })().finally(() => { pending = null; });
  return pending;
}
api?.onChange(() => {
  // progress comes a few times a second: once a second is plenty for the screens
  if (!ticking) ticking = setTimeout(() => { ticking = 0; refreshChapters(); }, 900);
});

/** The folder name the phone uses for a book (ChapterStore.safe). */
export const bookKey = (id) => String(id).toLowerCase().replace(/[^a-z0-9_-]/g, '');
/** What the phone has for a chapter: { state: ready | working | waiting | partial | failed, … } or null. */
export const chapterOf = (bookId, key) => chapters?.list.find((c) => c.book === bookKey(bookId) && c.chapter === key) || null;
/** Whether a prepared chapter was made with the narrator and the choices of now. */
export const fitsNow = (c, ns) => !!c && c.version === PLAN_VERSION && c.narrator === ns.narrator && c.characters === ns.characters;

export const chapterMode = () => chapters?.info.mode || 'charging';
export async function setChapterMode(mode) {
  await api.mode(mode);
  return refreshChapters();
}
export async function stopChapters() {
  await api.stop();
  return refreshChapters();
}
export async function removeChapter(bookId, key = '') {
  await api.remove({ book: bookId, chapter: key });
  return refreshChapters();
}

/** Has the phone prepare a chapter. asked: the reader asked for it (it starts at once, on battery too). */
export async function putChapter(bookId, span, plan, { asked = false } = {}) {
  await api.put({ book: bookId, chapter: span.key, plan, asked });
  return refreshChapters();
}

if (api) onBookDeleted((id) => removeChapter(id).catch(() => {}));

// Chapters heard to their end: their sound goes once the reader is two chapters on.
const HEARD_KEY = 'bookden-heard-chapters';
let heard = null;
function heardChapters() {
  if (!heard) {
    try { heard = new Set(JSON.parse(localStorage.getItem(HEARD_KEY)) || []); } catch { heard = new Set(); }
  }
  return heard;
}
export function noteHeard(bookId, key, yes = true) {
  const id = `${bookKey(bookId)}/${key}`;
  const set = heardChapters();
  if (yes === set.has(id)) return;
  if (yes) set.add(id); else set.delete(id);
  try { localStorage.setItem(HEARD_KEY, JSON.stringify([...set].slice(-200))); } catch { /* storage blocked */ }
}

// ---- reading what is prepared -------------------------------------------------------------------------------------------

/** The prepared chapters of one book, for BookVoices.pageItems: their lines, settled voices and kept sounds. */
export class PreparedChapters {
  constructor({ bookId, settings }) {
    this.bookId = bookId;
    this.settings = settings; // () -> { narrator, characters } as they are now
    this.open = new Map(); // chapter key -> { plan, lines, made: Set, whole }
  }

  /** The chapter a page is in, when it is prepared far enough to read from (who speaks is settled). */
  find(page) {
    const book = bookKey(this.bookId);
    const ns = this.settings();
    return chapters?.list.find((c) => c.book === book && c.settled && page >= c.from && page <= c.to && fitsNow(c, ns)) || null;
  }

  /** Whether the phone is preparing the chapter a page is in right now. */
  working(page) {
    const book = bookKey(this.bookId);
    return !!chapters?.list.some((c) => c.book === book && c.state === 'working' && page >= c.from && page <= c.to);
  }

  async load(c) {
    let o = this.open.get(c.chapter);
    if (!o || o.key !== c.key) {
      const r = await api.read({ book: this.bookId, chapter: c.chapter });
      if (!r?.plan || !r.lines) return null;
      o = { key: c.key, plan: r.plan, lines: r.lines, made: new Set(r.made), whole: c.state === 'ready', byPage: new Map() };
      r.plan.lines.forEach((l, i) => {
        if (!o.byPage.has(l.p)) o.byPage.set(l.p, []);
        o.byPage.get(l.p).push(i);
      });
      this.open.set(c.chapter, o);
    } else if (!o.whole) {
      // still being prepared: which sounds there are by now
      const r = await api.read({ book: this.bookId, chapter: c.chapter, brief: true });
      o.made = new Set(r?.made || []);
      o.whole = c.state === 'ready';
    }
    return o;
  }

  async pageItems(page, bv) {
    if (!chapters) await refreshChapters();
    const c = this.find(page);
    const o = c && await this.load(c);
    if (!o) return null;
    const raws = await bv.paragraphs(page);
    const src = new Map();
    const items = [];
    for (const i of o.byPage.get(page) || []) {
      const l = o.plan.lines[i];
      if (!src.has(l.a)) src.set(l.a, spoken(raws[l.a]));
      const from = src.get(l.a);
      if (from.text.slice(l.o, l.o + l.t.length) !== l.t) return null; // the text is read another way now: not this one
      const who = o.lines.w[i] || '';
      let sid = o.lines.v[i];
      if (who) {
        bv.adopt(who, sid);
        const cast = bv.cast[who];
        if (cast?.fixed && cast.v != null) sid = cast.v; // the reader picked another voice for them since
      }
      items.push({
        text: l.t, say: l.s, page, para: l.a, at: l.o, src: from, gap: l.g, english: !l.x, sid, who,
        made: !l.x && o.made.has(`${l.h}.${sid}`), chapter: { book: this.bookId, key: c.chapter },
      });
    }
    return items;
  }

  /** Forgets what was read, after a change to the voices. */
  forget() { this.open.clear(); }
}

// ---- the next chapters, by themselves ----------------------------------------------------------------------------------------

const AHEAD_MINUTES = 60; // of listening, at least, and
const AHEAD_CHAPTERS = 2; // chapters after the one you are in, at least one, at most four

/**
 * Which chapters to have ready for someone at this page: the one they are in and the next ones, up to an hour of
 * listening. sizes(span) gives a chapter's characters when known.
 */
export function chaptersAhead(spans, page, sizes = () => 0) {
  const i = spans.findIndex((c) => page >= c.from && page <= c.to);
  if (i < 0) return [];
  const out = [spans[i]];
  let minutes = listenMinutes((spans[i].to - page + 1) * CHARS_A_PAGE);
  for (let k = i + 1; k < spans.length && k <= i + 4; k++) {
    if (k > i + 1 && minutes >= AHEAD_MINUTES) break;
    if (k > i + AHEAD_CHAPTERS && minutes >= AHEAD_MINUTES / 2) break;
    out.push(spans[k]);
    minutes += listenMinutes(sizes(spans[k]) || (spans[k].to - spans[k].from + 1) * CHARS_A_PAGE);
  }
  return out;
}

// Chapters are read through one at a time; one the reader asks for goes before the ones planned by themselves.
let last = Promise.resolve();
let asking = 0;
function inTurn(fn) {
  const p = last.then(fn);
  last = p.catch(() => {});
  return p;
}
function setPlanning(p) {
  planning = p;
  publish();
}

/**
 * The reader asked for a chapter: reads it through and has the phone prepare it at once. Resolves false when there is
 * nothing in it the natural voice can read, null when the book was closed on the way.
 */
export async function prepareChapter({ book, bv, span, place = null, alive = () => true }) {
  asking++;
  const now = { book: bookKey(book.id), key: span.key, page: span.from, from: span.from, to: span.to };
  setPlanning(now);
  try {
    return await inTurn(async () => {
      const plan = await planChapter(bv, span, { title: book.title, place, alive, onPage: (page) => setPlanning({ ...now, page }) });
      if (!alive()) return null;
      if (!plan) return false;
      noteHeard(book.id, span.key, false);
      await putChapter(book.id, span, plan, { asked: true });
      return true;
    });
  } finally {
    asking--;
    setPlanning(null);
  }
}

/**
 * Plans the chapters ahead and hands them to the phone, which prepares them when it may (while it charges, unless the
 * reader chose otherwise). Chapters already there are left alone, unless the reader has picked other voices since;
 * ones two chapters behind are removed (those the reader asked for, once they have been heard). A page at a time
 * between other work, until alive() says the book was closed.
 * readable(span): whether its pages have text (pages that are pictures are only read when the reader asks).
 */
export function planAhead({ book, bv, spans, page, place = null, readable = null, alive = () => true }) {
  if (!api) return Promise.resolve();
  const go = () => alive() && !asking;
  return inTurn(async () => {
    if (!go()) return;
    await refreshChapters();
    const ns = { narrator: bv.narrator, characters: bv.characters };
    const key = voicesKey(bv);
    const i = spans.findIndex((c) => page >= c.from && page <= c.to);
    for (const c of chapters?.list || []) {
      if (c.book !== bookKey(book.id) || i < 2 || c.to >= spans[i - 1].from || c.state === 'working') continue;
      if (!c.asked || heardChapters().has(`${c.book}/${c.chapter}`)) await removeChapter(book.id, c.chapter);
    }
    if (chapterMode() === 'tap') return;
    if (!(await bv.analyze(page)).english) return; // not a book for this voice
    for (const span of chaptersAhead(spans, page, (c) => chapterOf(book.id, c.key)?.chars || 0)) {
      if (!go()) return;
      const c = chapterOf(book.id, span.key);
      if (c && c.state !== 'partial' && c.state !== 'failed' && fitsNow(c, ns) && c.voicesKey === key) continue;
      if (c?.state === 'failed' && fitsNow(c, ns)) continue; // the reader can try it again
      if (readable && !(await readable(span))) continue;
      const here = page >= span.from && page <= span.to;
      const plan = await planChapter(bv, span, { title: book.title, place: here ? place || { page, para: 0, n: 0 } : null, alive: go });
      if (!go()) return;
      if (plan) await putChapter(book.id, span, plan);
    }
  });
}
