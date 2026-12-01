// Read aloud with the device's own voices (the Web Speech API in a browser, the
// phone's text-to-speech engine in the Android app). Reads sentence by sentence
// and turns pages as it goes.

import { splitSentences, chunkForSpeech } from '../util.js';
import { isNativeApp, nativeTts } from '../native.js';

export const ttsSupported = () => isNativeApp
  || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined');

function cancelSpeech() {
  if (isNativeApp) nativeTts.stop();
  else if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}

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
 * getPageText(page) -> Promise<string>; onState({ status, page, sentence, index })
 * status: 'playing' | 'paused' | 'stopped'
 */
export class Speaker {
  constructor({ getPageText, pages, onState, onPage }) {
    this.getPageText = getPageText;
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
  setRate(rate) { this.rate = rate; this._restartSentence(); }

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
    cancelSpeech();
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
    const text = await this.getPageText(page);
    this.queue = chunkForSpeech(Array.isArray(text) ? text : splitSentences(text));
    this.index = 0;
  }

  _speak() {
    const token = this.token;
    if (this.status !== 'playing') return;
    if (this.index >= this.queue.length) { this._advance(token); return; }
    const text = this.queue[this.index];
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
    cancelSpeech();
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
    cancelSpeech();
    this.index = Math.max(0, Math.min(this.queue.length, this.index + delta));
    if (this.status === 'playing') this._speak(); else this._emit();
  }

  _restartSentence() {
    if (this.status !== 'playing') return;
    this.token++;
    cancelSpeech();
    this._speak();
  }

  stop(reason = 'user') {
    this.token++;
    clearTimeout(this.sleepTimer);
    this.sleepAt = null;
    this.stopAtPage = null;
    this.status = 'stopped';
    this.reason = reason;
    if (ttsSupported()) cancelSpeech();
    this._emit();
  }

  _emit() {
    this.onState?.({
      status: this.status,
      page: this.page,
      sentence: this.queue[this.index] || '',
      index: this.index,
      count: this.queue.length,
      sleepAt: this.sleepAt,
      stopAtPage: this.stopAtPage,
      reason: this.reason,
    });
  }
}
