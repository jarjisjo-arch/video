// Read aloud with the device's own voices (the Web Speech API in a browser, the
// phone's text-to-speech engine in the Android app), or with the natural voice
// (natural.js: Kokoro on the phone, a voice for each character). Reads sentence by
// sentence and turns pages as it goes.

import { splitSentences, chunkForSpeech } from '../util.js';
import { isNativeApp, nativeTts } from '../native.js';

export const ttsSupported = () => isNativeApp
  || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined');

function cancelSpeech() {
  if (isNativeApp) nativeTts.stop();
  else if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}

const AHEAD = 4; // lines the natural voice makes ahead of the one being heard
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
 * getPageText(page) -> Promise<string | [line]>, a line being a string or { text, … } for the natural voice;
 * onState({ status, page, sentence, index, who }); status: 'playing' | 'paused' | 'stopped'.
 * engine: the natural voice (NaturalEngine), or null for the device's voices.
 */
export class Speaker {
  constructor({ getPageText, pages, onState, onPage, engine = null }) {
    this.getPageText = getPageText;
    this.engine = engine;
    this.ahead = null; // { page, lines: Promise } the next page, read ahead for the natural voice
    this.pages = pages;
    this.onState = onState;
    this.onPage = onPage;
    this.rate = 1;
    this.voice = null;
    this.status = 'stopped';
    this.queue = [];
    this.index = 0;
    this.page = 1;
    this.token = 0;
    this.sleepAt = null;
    this.stopAtPage = null;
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
    const done = this.queue.slice(0, this.index).reduce((n, x) => n + textOf(x).length, 0);
    const token = ++this.token;
    this._loadPage(this.page).then(() => {
      if (token !== this.token) return;
      let at = 0;
      let n = 0;
      while (at < this.queue.length && n + textOf(this.queue[at]).length <= done) n += textOf(this.queue[at++]).length;
      this.index = Math.min(at, this.queue.length);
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

  async start(page, { text = null } = {}) {
    if (!ttsSupported()) return;
    this.token++;
    this._cancel(true);
    this.ahead = null;
    this.page = page;
    this.status = 'playing';
    if (text) {
      this.queue = chunkForSpeech(splitSentences(text));
      this.index = 0;
      this.selectionOnly = true;
    } else {
      this.selectionOnly = false;
      await this._loadPage(page);
    }
    this._emit();
    this._speak();
  }

  async _loadPage(page) {
    this.page = page;
    const ahead = this.ahead?.page === page ? this.ahead.lines : null;
    this.ahead = null;
    this.queue = await (ahead || this._lines(page));
    this.index = 0;
  }

  async _lines(page) {
    const text = await this.getPageText(page);
    if (Array.isArray(text) && text.some((x) => typeof x !== 'string')) return text; // the natural voice's lines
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
    const item = this.queue[this.index];
    if (this.engine?.handles(item)) { this._speakNatural(item, token); return; }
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

  _speakNatural(item, token) {
    this._emit();
    const engine = this.engine;
    const rate = this.rate;
    // the next lines, made into sound while this one is heard (from the next page near the end of this one)
    const next = this.queue.slice(this.index + 1, this.index + 1 + AHEAD);
    engine.prepare(next, rate);
    if (next.length < AHEAD) {
      this._readAhead()?.then((lines) => {
        if (token === this.token && this.engine === engine) engine.prepare(lines.slice(0, AHEAD - next.length), rate);
      }, () => {});
    }
    // the first line waits for the voice to load (a few seconds): say so
    if (!engine.warm) { this.preparing = true; this._emit(); }
    engine.speak(item, rate).then((r) => {
      if (this.preparing) { this.preparing = false; this._emit(); }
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
  }

  async _advance(token) {
    if (this.selectionOnly) { this.stop(); return; }
    let next = this.page + 1;
    // Skip pages without text (scans, blank pages), but not forever.
    for (let tries = 0; next <= this.pages && tries < 6; tries++, next++) {
      if (this.stopAtPage && next >= this.stopAtPage) { this.stop('chapter'); return; }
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
    this._emit();
  }

  resume() {
    if (this.status !== 'paused') return;
    this.token++;
    this.status = 'playing';
    this._emit();
    this._speak();
  }

  skip(delta) {
    if (this.status === 'stopped') return;
    this.token++;
    // one line on: it has been made already; anything else starts afresh
    this._cancel(delta !== 1);
    this.index = Math.max(0, Math.min(this.queue.length, this.index + delta));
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
    this.engine?.stop(clear);
  }

  stop(reason = 'user') {
    this.token++;
    clearTimeout(this.sleepTimer);
    this.sleepAt = null;
    this.stopAtPage = null;
    this.status = 'stopped';
    this.reason = reason;
    this.ahead = null;
    this._cancel(true);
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
      index: this.index,
      count: this.queue.length,
      sleepAt: this.sleepAt,
      stopAtPage: this.stopAtPage,
      reason: this.reason,
    });
  }
}
