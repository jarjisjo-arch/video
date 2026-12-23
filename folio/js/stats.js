// Reading time: tracking while a book is open, and the numbers behind Stats.

import { getDays, addReading } from './store.js';
import { dayKey, addDays, parseDay, clamp } from './util.js';

const DEFAULT_PACE = 80_000; // ms per page until we know the reader's own pace
let pace = null;

export const readingPace = () => pace || DEFAULT_PACE;

export async function refreshPace() {
  try {
    const days = await getDays();
    let ms = 0;
    let pages = 0;
    for (const d of days) { ms += d.ms || 0; pages += d.pages || 0; }
    if (pages >= 12 && ms > 0) pace = clamp(ms / pages, 12_000, 600_000);
  } catch { /* keep the default */ }
}

/** Sum the per-device records into one record per day. */
export function aggregate(days) {
  const byDay = new Map();
  for (const d of days) {
    if (!d?.day) continue;
    const cur = byDay.get(d.day) || { day: d.day, ms: 0, pages: 0, books: {} };
    cur.ms += d.ms || 0;
    cur.pages += d.pages || 0;
    for (const [id, v] of Object.entries(d.books || {})) {
      const b = cur.books[id] || { ms: 0, pages: 0 };
      b.ms += v.ms || 0;
      b.pages += v.pages || 0;
      cur.books[id] = b;
    }
    byDay.set(d.day, cur);
  }
  return byDay;
}

export function streakInfo(byDay, minMs = 60_000) {
  const has = (d) => (byDay.get(dayKey(d))?.ms || 0) >= minMs;
  const today = new Date();
  let cursor = has(today) ? today : addDays(today, -1);
  let current = 0;
  while (has(cursor)) { current++; cursor = addDays(cursor, -1); }
  const keys = [...byDay.keys()].filter((k) => byDay.get(k).ms >= minMs).sort();
  let longest = 0;
  let run = 0;
  let prev = null;
  for (const k of keys) {
    run = prev && dayKey(addDays(parseDay(prev), 1)) === k ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = k;
  }
  return { current, longest, readToday: has(today) };
}

export function bookTime(byDay, bookId) {
  let ms = 0;
  let pages = 0;
  for (const d of byDay.values()) {
    const b = d.books[bookId];
    if (b) { ms += b.ms; pages += b.pages; }
  }
  return { ms, pages };
}

/**
 * Counts active reading time and pages actually read (a page counts once you
 * have spent 4 seconds on it). Idle time after 2.5 minutes without input is not
 * counted unless something is reading to you or scrolling for you.
 */
export class ReadingTracker {
  constructor(bookId, { isBusy = () => false, isListening = () => false } = {}) {
    this.bookId = bookId;
    this.isBusy = isBusy;
    this.isListening = isListening; // being read to: that counts with the phone locked too
    this.lastTick = Date.now();
    this.lastActivity = Date.now();
    this.pendingMs = 0;
    this.pendingPages = 0;
    this.counted = new Set();
    this.dwell = new Map();
    this.page = null;
    this.pageSince = Date.now();
    this.tickTimer = setInterval(() => this.tick(), 5000);
    this.flushTimer = setInterval(() => this.flush(), 45000);
    this.onVis = () => {
      if (document.visibilityState === 'hidden') { this.flush(); return; }
      if (this.isListening()) this.tick(); // heard while the phone was locked
      this.lastTick = Date.now();
      this.lastActivity = Date.now();
      this.pageSince = Date.now();
    };
    document.addEventListener('visibilitychange', this.onVis);
  }

  activity() { this.lastActivity = Date.now(); }

  engaged(now = Date.now()) {
    return this.isListening() || (document.visibilityState === 'visible' && (now - this.lastActivity < 150_000 || this.isBusy()));
  }

  setPage(n) {
    this.tick();
    this.page = n;
    this.pageSince = Date.now();
    this.activity();
  }

  tick() {
    const now = Date.now();
    // (with the phone locked, timers come only once a minute)
    const dt = Math.min(now - this.lastTick, this.isListening() ? 90_000 : 15_000);
    this.lastTick = now;
    if (this.engaged(now)) {
      this.pendingMs += dt;
      if (this.page != null) {
        const d = (this.dwell.get(this.page) || 0) + Math.min(now - this.pageSince, 15_000);
        this.dwell.set(this.page, d);
        if (d >= 4000 && !this.counted.has(this.page)) { this.counted.add(this.page); this.pendingPages++; }
      }
    }
    this.pageSince = now;
  }

  flush() {
    this.tick();
    if (this.pendingMs < 1000 && !this.pendingPages) return;
    const ms = this.pendingMs;
    const pages = this.pendingPages;
    this.pendingMs = 0;
    this.pendingPages = 0;
    addReading(this.bookId, ms, pages);
  }

  stop() {
    this.flush();
    clearInterval(this.tickTimer);
    clearInterval(this.flushTimer);
    document.removeEventListener('visibilitychange', this.onVis);
    refreshPace();
  }
}
