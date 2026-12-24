// Read aloud with the device's own voices (the Web Speech API in a browser, the
// phone's text-to-speech engine in the Android app), or with the natural voice
// (natural.js: Kokoro on the phone, a voice for each character). Reads sentence by
// sentence and turns pages as it goes.

import { splitSentences, chunkForSpeech } from '../util.js';
import { isNativeApp, nativeTts } from '../native.js';
import { lineFor, startIn } from './place.js';

export const ttsSupported = () => isNativeApp
  || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined');

function cancelSpeech() {
  if (isNativeApp) nativeTts.stop();
  else if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}

const AHEAD = 10; // lines the natural voice makes ahead of the one being heard
const textOf = (item) => (typeof item === 'string' ? item : item?.text || '');

export function getVoices() {
  if (isNativeApp) return nativeTts.voices().catch(() => []);
  if (!ttsSupported()) return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

export function sortVoices(voices) {
  const lang = (navigator.language || 'en').slice(0, 2);
  return [...voices].sort((a, b) => {
    const al = a.lang?.startsWith(lang) ? 0 : 1;
    const bl = b.lang?.startsWith(lang) ? 0 : 1;
    if (al !== bl) return al - bl;
    // The Android app's voices: the ones on the phone before the ones that need internet.
    if (a.native && b.native && a.localService !== b.localService) return a.localService ? -1 : 1;
    const an = /natural|neural|premium|enhanced|siri|google/i.test(a.name) ? 0 : 1;
    const bn = /natural|neural|premium|enhanced|siri|google/i.test(b.name) ? 0 : 1;
    return an - bn || a.name.localeCompare(b.name);
  });
}

/**
 * getPageText(page) -> Promise<[line]>, a line being { text, page, para, at, src } (place.js linesOf), with more for
 * the natural voice (BookVoices), or a plain string;
 * onState({ status, page, sentence, index, who }); status: 'playing' | 'paused' | 'stopped';
 * onPlace(line, char, final): where reading is: as each line starts, every two seconds in a long one, and (final) the
 * character that was being said when it stopped or paused.
 * engine: the natural voice (NaturalEngine), or null for the device's voices.
 */
export class Speaker {
  constructor({ getPageText, pages, onState, onPage, onPlace = null, engine = null }) {
    this.getPageText = getPageText;
    this.engine = engine;
    this.ahead = null; // { page, lines: Promise } the next page, read ahead for the natural voice
    this.pages = pages;
    this.onState = onState;
    this.onPage = onPage;
    this.onPlace = onPlace;
    this.rate = 1;
    this.voice = null;
    this.status = 'stopped';
    this.queue = [];
    this.index = 0;
    this.char = 0; // the character of the current line being said, as far as the device's voice tells
    this.from = 0; // the character the natural voice is to say the current line from, in a sound it has kept
    this.cold = true; // none of the next lines has been made yet by the natural voice
    this.placed = 0; // when onPlace was last told
    this.page = 1;
    this.token = 0;
    this.sleepAt = null;
    this.stopAtPage = null;
    if (isNativeApp) nativeTts.onWord((d) => { if (this.status === 'playing' && !this.natural) this._word(d?.start || 0); });
  }

  setVoice(voice) { this.voice = voice || null; this._restartSentence(); }
  setRate(rate) { this.rate = rate; this._restartSentence(true); }

  /** Switches between the natural voice and the device's, and where lines come from; goes on from the same line. */
  setEngine(engine, getPageText = this.getPageText) {
    const reload = getPageText !== this.getPageText;
    this._cancel(true);
    this.engine = engine || null;
    this.getPageText = getPageText;
    this.ahead = null;
    if (this.status === 'stopped' || this.selectionOnly || !reload) {
      if (this.status === 'playing') { this.token++; this._speak(); }
      return;
    }
    // the same place on the page, in the new lines
    const cur = this.queue[this.index];
    const from = cur?.para != null ? { para: cur.para, n: cur.at } : null;
    const over = !cur && this.queue.length > 0; // between two pages
    const token = ++this.token;
    this._loadPage(this.page).then(() => {
      if (token !== this.token) return;
      this.index = over ? this.queue.length : from ? lineFor(this.queue, from) : 0;
      if (from && !over) this._startFrom(from);
      if (this.status === 'playing') this._speak(); else this._emit();
    });
  }

  setSleep(minutes) {
    clearTimeout(this.sleepTimer);
    this.stopAtPage = null;
    this.sleepAt = minutes ? Date.now() + minutes * 60000 : null;
    if (minutes) this.sleepTimer = setTimeout(() => this.stop('sleep'), minutes * 60000);
    this._emit();
  }

  setStopAtPage(page) {
    clearTimeout(this.sleepTimer);
    this.sleepAt = null;
    this.stopAtPage = page;
    this._emit();
  }

  /** Starts reading: a page from its top, from a place on it (place.js), or a passage of text on its own. */
  async start(page, { text = null, from = null } = {}) {
    if (!ttsSupported()) return;
    const token = ++this.token;
    this._cancel(true);
    this.ahead = null;
    this.page = page;
    this.status = 'playing';
    this.char = 0;
    if (text) {
      this.queue = chunkForSpeech(splitSentences(text));
      this.index = 0;
      this.selectionOnly = true;
    } else {
      this.selectionOnly = false;
      this.queue = [];
      this.preparing = !!this.engine;
      this._emit();
      await this._loadPage(page);
      if (token !== this.token) return;
      this.preparing = false;
      this.index = from ? lineFor(this.queue, from) : 0;
      if (from) this._startFrom(from);
    }
    this._emit();
    this._speak();
  }

  // Starts from a place on the page (place.js), in the line it is in: from the word itself, not the line's beginning.
  _startFrom(place) {
    const item = this.queue[this.index];
    if (item?.para !== place.para || item.at == null || !(place.n > item.at)) return;
    if (place.n >= item.at + item.text.length) { if (this.index < this.queue.length - 1) this.index++; return; } // just after it
    this._startAt(place.n - item.at);
  }

  // The current line, from the word at a character. The natural voice goes into its sound, if it has kept that;
  // otherwise the line is cut in two and the second part is said.
  _startAt(char) {
    const item = this.queue[this.index];
    const text = textOf(item);
    const cut = startIn(text, char);
    this.from = 0;
    if (!cut) return;
    if (this.engine?.handles(item) && this.engine.keeps?.(item)) { this.from = cut; return; }
    const parts = typeof item === 'string' ? [text.slice(0, cut).trimEnd(), text.slice(cut)]
      : this.engine?.cut?.(item, cut) || [{ ...item, text: text.slice(0, cut).trimEnd() }, { ...item, text: text.slice(cut), at: (item.at || 0) + cut }];
    this.queue.splice(this.index, 1, ...parts);
    this.index++;
  }

  // The first lines have to be made while the reader waits: how the natural voice begins best (natural.js).
  _quickStart() {
    const lines = this.queue.slice(this.index, this.index + AHEAD);
    const { items = lines, ...begin } = this.engine.quickStart?.(lines, this.rate) || {};
    this.queue.splice(this.index, lines.length, ...items);
    return begin;
  }

  async _loadPage(page) {
    this.page = page;
    const ahead = this.ahead?.page === page ? this.ahead.lines : null;
    this.ahead = null;
    this.queue = [...await (ahead || this._lines(page))];
    this.index = 0;
  }

  async _lines(page) {
    const text = await this.getPageText(page);
    if (Array.isArray(text) && text.some((x) => typeof x !== 'string')) return text;
    return chunkForSpeech(Array.isArray(text) ? text : splitSentences(text));
  }

  // The natural voice: the next page's lines, so its first lines are made before this page ends.
  _readAhead() {
    const next = this.page + 1;
    if (this.selectionOnly || next > this.pages || (this.stopAtPage && next >= this.stopAtPage)) return null;
    if (this.ahead?.page !== next) {
      const lines = this._lines(next);
      lines.catch(() => {});
      this.ahead = { page: next, lines };
    }
    return this.ahead.lines;
  }

  _speak() {
    const token = this.token;
    if (this.status !== 'playing') return;
    if (this.index >= this.queue.length) { this._advance(token); return; }
    const begin = this.cold && this.engine?.handles(this.queue[this.index]) ? this._quickStart() : null;
    if (begin) this.cold = false;
    const item = this.queue[this.index];
    const from = this.from;
    this.from = 0;
    this.char = from;
    this._place(false);
    if (this.engine?.handles(item)) { this.natural = true; this._speakNatural(item, token, from, begin); return; }
    this.natural = false;
    const text = textOf(item);
    const started = performance.now();
    // A device without a working voice ends every sentence at once; don't
    // race through the whole book when that happens.
    const checkFast = () => {
      if (performance.now() - started < 40) this.fastFails = (this.fastFails || 0) + 1;
      else this.fastFails = 0;
      if (this.fastFails >= 6) { this.fastFails = 0; this.stop('failed'); return true; }
      return false;
    };
    const next = () => {
      if (checkFast()) return;
      this.index++;
      this._speak();
    };
    if (isNativeApp) {
      this._emit();
      nativeTts.speak(text, { rate: this.rate, voice: this.voice }).then((r) => {
        if (token !== this.token || this.status !== 'playing' || r?.stopped) return;
        next();
      }, (e) => {
        if (token !== this.token) return;
        if (/engine/i.test(String(e?.message || e))) { this.stop('failed'); return; }
        next();
      });
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.rate = this.rate;
    if (this.voice) { u.voice = this.voice; u.lang = this.voice.lang; }
    u.onboundary = (e) => { if (token === this.token && this.status === 'playing') this._word(e.charIndex || 0); };
    u.onend = () => {
      if (token !== this.token || this.status !== 'playing') return;
      next();
    };
    u.onerror = (e) => {
      if (token !== this.token) return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      if (e.error === 'not-allowed') { this.stop('blocked'); return; }
      next();
    };
    this._emit();
    speechSynthesis.speak(u);
  }

  _speakNatural(item, token, from = 0, begin = null) {
    this._emit();
    const engine = this.engine;
    const rate = this.rate;
    // a line that doesn't start at once (the voice is loading, or making it): say so
    const waiting = setTimeout(() => { if (token === this.token && this.status === 'playing') { this.preparing = true; this._emit(); } }, 350);
    const started = () => {
      clearTimeout(waiting);
      if (this.preparing && token === this.token) { this.preparing = false; this._emit(); }
    };
    const word = (char) => { if (token === this.token && this.status === 'playing') this._word(char); };
    engine.speak(item, rate, started, from, word, begin).then((r) => {
      started();
      // stopped or paused part-way: the word it had come to
      if (r.outcome === 'stopped' && r.char != null && this.status !== 'playing' && this.queue[this.index] === item) {
        this.char = r.char;
        this._place(true);
      }
      if (token !== this.token || this.status !== 'playing') return;
      if (r.outcome === 'failed') {
        this.naturalFails = (this.naturalFails || 0) + 1;
        console.warn('natural voice', r.error);
        // it doesn't work here: the device's voice takes over
        if (this.naturalFails >= 3) {
          this.naturalFails = 0;
          this.engine = null;
          this.onEngineFailed?.(r.error);
          this._speak();
          return;
        }
      } else this.naturalFails = 0;
      if (r.outcome === 'stopped') return; // paused, skipped, or another app took the sound
      this.index++;
      this._speak();
    });
    // Only then the next lines, made into sound while this one is heard: the phone makes one line at a time, in the order
    // they are asked for, and this one is waited for.
    this._prepareNext(token);
  }

  // The next lines, from the next page near the end of this one.
  _prepareNext(token) {
    const { engine, rate } = this;
    const next = this.queue.slice(this.index + 1, this.index + 1 + AHEAD);
    engine.prepare(next, rate);
    if (next.length < AHEAD) {
      this._readAhead()?.then((lines) => {
        if (token === this.token && this.engine === engine) engine.prepare(lines.slice(0, AHEAD - next.length), rate);
      }, () => {});
    }
  }

  /** The next lines may have other voices now (the AI has read on): they are made anew while this one is heard. */
  voicesChanged() {
    if (this.status === 'playing' && this.natural && this.engine) this._prepareNext(this.token);
  }

  // The word a line has come to. Told now and then, so that little is lost if Bookden is closed in the middle of a line.
  _word(char) {
    this.char = char;
    if (Date.now() - this.placed > 1500) this._place(false);
  }

  // Where reading is: kept with the book, so it can go on from the same word another day.
  _place(final) {
    this.placed = Date.now();
    const item = this.queue[this.index];
    if (this.selectionOnly || !item || typeof item === 'string' || item.para == null) return;
    this.onPlace?.(item, this.char, final);
  }

  async _advance(token) {
    if (this.selectionOnly) { this.stop(); return; }
    let next = this.page + 1;
    // Skip pages without text (scans, blank pages), but not forever.
    for (let tries = 0; next <= this.pages && tries < 6; tries++, next++) {
      if (this.stopAtPage && next >= this.stopAtPage) {
        this.stop('chapter');
        // next time, on from the new chapter
        this._lines(next).then((lines) => { if (token + 1 === this.token && lines[0]?.para != null) this.onPlace?.(lines[0], 0, true); }, () => {});
        return;
      }
      await this._loadPage(next);
      if (token !== this.token) return;
      if (this.queue.length) {
        this.onPage?.(next);
        this._speak();
        return;
      }
    }
    this.stop('end');
  }

  pause() {
    if (this.status !== 'playing') return;
    this.token++;
    this.status = 'paused';
    this._cancel(false);
    this._place(true);
    this._emit();
  }

  /** Goes on from the word it was paused at. */
  resume() {
    if (this.status !== 'paused') return;
    this.token++;
    this.status = 'playing';
    if (this.char > 0 && this.index < this.queue.length) this._startAt(this.char);
    this._emit();
    this._speak();
  }

  skip(delta) {
    if (this.status === 'stopped') return;
    this.token++;
    // one line on: it has been made already; anything else starts afresh
    this._cancel(delta !== 1);
    this.index = Math.max(0, Math.min(this.queue.length, this.index + delta));
    this.char = 0;
    if (this.status === 'playing') this._speak(); else this._emit();
  }

  _restartSentence(clear = false) {
    if (this.status !== 'playing') return;
    this.token++;
    this._cancel(clear);
    this._speak();
  }

  // Stops what is being said, by either voice. clear: also forget the lines the natural voice made ahead.
  _cancel(clear) {
    if (ttsSupported()) cancelSpeech();
    if (clear) this.cold = true;
    this.engine?.stop(clear);
  }

  stop(reason = 'user') {
    this.token++;
    const was = this.status;
    clearTimeout(this.sleepTimer);
    this.sleepAt = null;
    this.stopAtPage = null;
    this.status = 'stopped';
    this.reason = reason;
    this.ahead = null;
    this.preparing = false;
    this._cancel(true);
    if (was === 'playing') this._place(true);
    this._emit();
  }

  _emit() {
    this.onState?.({
      status: this.status,
      page: this.page,
      sentence: textOf(this.queue[this.index]),
      who: (this.engine && this.engine.who?.(this.queue[this.index])) || '',
      natural: !!this.engine,
      preparing: !!this.preparing && this.status === 'playing',
      asking: !!this.engine?.asking, // that is, the AI is working out who says the line
      index: this.index,
      count: this.queue.length,
      sleepAt: this.sleepAt,
      stopAtPage: this.stopAtPage,
      reason: this.reason,
    });
  }
}
