// Exact places in a book's text: which word reading stopped at, and which line to start reading aloud from.
//
// A place is a paragraph of a page and a character in it. Reading aloud works on the text as it is spoken
// (single spaces, without the glyph characters a PDF's own font draws); the screen shows the paragraph as it
// is. spoken() keeps the two in step, so a word that is being said can be marked on the page.
//
// Pure functions over plain data (no DOM): the same code runs in the app and in tests.

import { splitSentences, chunkForSpeech } from '../util.js';

const isGlyph = (cp) => cp >= 0xF0000 && cp <= 0xFFFFD; // see withoutGlyphs in pdf.js

/** A paragraph as it is spoken: { raw, text, at }, at[i] being where text[i] stands in raw. */
export function spoken(raw) {
  const src = String(raw || '');
  let text = '';
  const at = [];
  let space = -1; // a space waiting to be written (not at the start or the end)
  for (let i = 0; i < src.length;) {
    const cp = src.codePointAt(i);
    const len = cp > 0xFFFF ? 2 : 1;
    if (isGlyph(cp)) { i += len; continue; }
    const ch = src.slice(i, i + len);
    if (/\s/.test(ch)) {
      if (text && space < 0) space = i;
      i += len;
      continue;
    }
    if (space >= 0) { text += ' '; at.push(space); space = -1; }
    text += ch;
    for (let k = 0; k < len; k++) at.push(i + k);
    i += len;
  }
  return { raw: src, text, at };
}

/** Where pieces cut from a text stand in it, in order: a function giving each piece's start. */
export function finder(text) {
  let from = 0;
  return (piece) => {
    let i = text.indexOf(piece, from);
    if (i < 0) i = Math.min(from, text.length);
    from = i + piece.length;
    return i;
  };
}

/** The lines the device's voice reads: [{ text, page, para, at, src }] for a page's paragraphs. */
export function linesOf(paras, page) {
  const out = [];
  paras.forEach((raw, para) => {
    const src = spoken(raw);
    const find = finder(src.text);
    for (const text of chunkForSpeech(splitSentences(src.text))) out.push({ text, page, para, at: find(text), src });
  });
  return out;
}

const WORD = /[\p{L}\p{N}\p{M}]/u;
const INNER = /['’‘\-‐‑_]/; // inside a word: don’t, mother-in-law
const letterAt = (s, i) => {
  const cp = s.codePointAt(i);
  return cp !== undefined && (WORD.test(String.fromCodePoint(cp)) || (cp >= 0xDC00 && cp <= 0xDFFF));
};

/** The word at a character (or the next one, when it stands between words): [start, end], or null. */
export function wordAt(text, i) {
  const n = text.length;
  let k = Math.max(0, Math.min(n - 1, Math.round(i)));
  const inWord = (j) => j >= 0 && j < n && (letterAt(text, j) || (INNER.test(text[j]) && j > 0 && j < n - 1 && letterAt(text, j - 1) && letterAt(text, j + 1)));
  if (!inWord(k)) {
    let f = k;
    while (f < n && !inWord(f)) f++;
    if (f >= n) { f = k; while (f >= 0 && !inWord(f)) f--; }
    if (f < 0) return null;
    k = f;
  }
  let a = k;
  let b = k + 1;
  while (inWord(a - 1)) a--;
  while (inWord(b)) b++;
  return [a, b];
}

/**
 * The place of the word being said: line (from linesOf or BookVoices, with page, para, at and src) and a
 * character in the line. Returns what is kept with the book: { page, para, a, b, n, word } (a and b: where the
 * word stands in the paragraph as shown; n: where it starts in the text as spoken), or null.
 */
export function placeOf(line, char = 0) {
  if (!line?.src || line.para == null) return null;
  const { text, at, raw } = line.src;
  const w = wordAt(text, line.at + Math.max(0, Math.min((line.text || '').length - 1, char)));
  if (!w) return null;
  return { page: line.page, para: line.para, a: at[w[0]], b: at[w[1] - 1] + 1, n: w[0], word: raw.slice(at[w[0]], at[w[1] - 1] + 1) };
}

/** The place of a word picked on the screen: characters a to b of a paragraph as shown. */
export function placeFromRange(raw, page, para, a, b) {
  const src = spoken(raw);
  let n = src.at.findIndex((x) => x >= a);
  if (n < 0) n = Math.max(0, src.at.length - 1);
  const w = wordAt(src.text, n);
  if (!w || src.at[w[0]] >= Math.max(b, a + 1)) return null;
  return { page, para, a: src.at[w[0]], b: src.at[w[1] - 1] + 1, n: w[0], word: raw.slice(src.at[w[0]], src.at[w[1] - 1] + 1) };
}

/** The line to start reading from for a place: the one its word is in. Lines come in reading order. */
export function lineFor(lines, place) {
  if (!place) return 0;
  let i = 0;
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    if (typeof l !== 'object' || l.para == null) continue;
    if (l.para < place.para || (l.para === place.para && l.at <= (place.n || 0))) i = k;
    else break;
  }
  return i;
}

/**
 * Finds a kept place again in the page's paragraphs (as shown): the same characters when they still hold the
 * same word; else the nearest place of that word (a new version of Bookden may cut paragraphs another way).
 */
export function findPlace(place, paras) {
  if (!place || !paras?.length) return null;
  const raw = paras[place.para];
  if (raw !== undefined && raw.slice(place.a, place.b) === place.word) return place;
  let best = null;
  paras.forEach((text, para) => {
    for (let i = text.indexOf(place.word); place.word && i !== -1; i = text.indexOf(place.word, i + 1)) {
      const found = placeFromRange(text, place.page, para, i, i + place.word.length);
      if (!found || found.word !== place.word) continue;
      const far = Math.abs(para - place.para) * 10000 + Math.abs(i - place.a);
      if (!best || far < best.far) best = { far, found };
    }
  });
  if (best) return { ...place, ...best.found };
  // the word is gone: the start of the paragraph it was in, or the nearest one there is
  const para = Math.max(0, Math.min(paras.length - 1, place.para));
  const start = placeFromRange(paras[para], place.page, para, 0, paras[para].length);
  return start ? { ...place, ...start } : null;
}

// ---- a word's place in the natural voice's sound ---------------------------------------------------------------------
//
// The natural voice doesn't say when each word is spoken, so it is worked out from how long words take: their
// syllables and consonants, little words said quickly, the last word before a mark drawn out, and the pause after it.
// Fitted to 52 lines of its speech in ten voices, lined up with their text by a speech recogniser (1,083 words): the
// word found is the one being said two times in three, and one of the words beside it nearly always otherwise.

const LITTLE = new Set(('a an the of to and in on at as is was it he his him her she i you we they that this for with be but or so if from by '
  + 'not had has have were are would could should there their them my me your do did what who when then than which all no up out into').split(' '));
const PIECE = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

function syllables(w) {
  const n = (w.match(/[aeiouy]+/g) || []).length;
  return Math.max(1, n > 1 && /[^aeiouylr]e$|[^td]ed$|[^aeioucsgxzh]es$/.test(w) ? n - 1 : n);
}

function seconds(word) {
  const digits = (word.match(/\p{N}/gu) || []).length;
  if (digits) return 0.15 + digits * 0.25;
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0.15 + word.length * 0.06; // another alphabet
  return Math.max(0.05, 0.145 + syllables(w) * 0.07 + (w.match(/[^aeiouy]/g) || []).length * 0.034 - (LITTLE.has(w) ? 0.148 : 0));
}

// The words of a line and when they are said, from 0 (the first starts) to 1 (the last ends): [{ a, b, from, to }].
function wordTimes(text) {
  const words = [...text.matchAll(PIECE)].map((m) => ({ a: m.index, b: m.index + m[0].length, long: seconds(m[0]) }));
  let t = 0;
  words.forEach((w, k) => {
    const after = text.slice(w.b, words[k + 1]?.a ?? text.length);
    const mark = /[.!?…؟]/.test(after) ? 0.42 : /[;:؛]/.test(after) ? 0.06 : /[,،]/.test(after) ? 0.05 : /[—–]/.test(after) ? 0.01 : 0;
    w.from = t;
    w.to = t += w.long + (mark || k === words.length - 1 ? 0.127 : 0);
    if (k < words.length - 1) t += mark;
  });
  for (const w of words) { w.from /= t; w.to /= t; }
  return words;
}

/** The character a voice has reached when it is this far (0 to 1) through saying a line. */
export function charAt(text, part) {
  const words = wordTimes(text);
  if (!(part > 0) || !words.length) return 0;
  const w = words.find((x, k) => part < x.to || (words[k + 1] && part < (x.to + words[k + 1].from) / 2)) || words[words.length - 1];
  const f = Math.max(0, Math.min(1, (part - w.from) / (w.to - w.from)));
  return Math.min(w.b - 1, w.a + Math.floor(f * (w.b - w.a)));
}

/** How far through saying a line (0 to 1) the word at a character starts: the other way round. */
export function partAt(text, char) {
  const words = wordTimes(text);
  return (words.find((w) => char < w.b) || words[words.length - 1])?.from || 0;
}

const NEAR = 24; // characters: about a second and a half
const LEAST = 16; // a single word on its own sounds odd
const OPENS = /["“‘'«([]/;

/**
 * The character to start a line from so that it is heard from the word at `char`: that word, or the pause just before
 * it (the start of the line, a comma) when it is only a few words back, which sounds better. 0: the whole line.
 */
export function startIn(text, char) {
  const w = char > 0 ? wordAt(text, char) : null;
  if (!w) return 0;
  let at = w[0];
  while (at > 0 && text.length - at < LEAST) at = Math.max(0, text.lastIndexOf(' ', at - 2) + 1);
  while (at > 0 && OPENS.test(text[at - 1])) at--;
  if (at <= NEAR) return 0;
  const pause = [...text.slice(at - NEAR, at).matchAll(/[,;:.!?…،؛؟][”’"'»)\]]*\s+|\s*[—–]\s*/g)].pop();
  return pause ? at - NEAR + pause.index + pause[0].length : at;
}
