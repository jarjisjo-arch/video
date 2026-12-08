// Reading streaks: a day counts once you have read for a few minutes (settings.goals.streakMinutes).
// Every 7 days in a row earns a streak freeze (you can hold 2); a freeze covers a day you miss, so
// one busy day doesn't wipe out weeks of reading. The first time each day the streak grows it is
// celebrated, milestone days get a badge, and the Android app can remind you before the day ends.
//
// The streak is worked out from the reading-time records (so it follows you across devices and
// backups); only the freezes, the days they covered and what has been shown live in settings.

import { state, setSettings, getDays, subscribe } from './store.js';
import { aggregate } from './stats.js';
import { dayKey, addDays, parseDay } from './util.js';
import { isNativeApp, setReminders } from './native.js';
import { t, plural } from './i18n.js';

export const MILESTONES = [3, 7, 14, 30, 50, 75, 100, 150, 200, 250, 300, 365, 500, 730, 1000];
export const MAX_FREEZES = 2;
export const FREEZE_EVERY = 7;
const LEGACY_MS = 60_000; // before the streak feature, any minute of reading counted

export const streakMinutes = (st = state.settings) => Math.max(1, Number(st.goals?.streakMinutes) || 5);

function rules(st) {
  const s = st.streak || {};
  const min = streakMinutes(st) * 60_000;
  return { since: s.since || '', min, frozen: new Set(s.frozen || []) };
}

/** Did this day's reading count toward the streak? */
function counted(byDay, key, r) {
  const ms = byDay.get(key)?.ms || 0;
  return ms >= (r.since && key >= r.since ? r.min : LEGACY_MS);
}

/** The streak that ends on `key` (counting only days you read; covered days keep it joined). */
function runEndingAt(byDay, key, r) {
  let n = 0;
  for (let d = parseDay(key), i = 0; i < 4000; i++, d = addDays(d, -1)) {
    const k = dayKey(d);
    const read = counted(byDay, k, r);
    if (!read && !r.frozen.has(k)) break;
    if (read) n++;
  }
  return n;
}

export function milestoneFor(n) { return MILESTONES.includes(n) ? n : 0; }
export function nextMilestone(n) { return MILESTONES.find((m) => m > n) || Math.ceil((n + 1) / 100) * 100; }

export function milestoneName(m) {
  if (m === 7) return t('One week');
  if (m === 14) return t('Two weeks');
  if (m === 30) return t('One month');
  if (m === 365) return t('One year');
  if (m === 730) return t('Two years');
  return plural(m, 'day');
}

/** "12-day streak" (in Arabic the number of days takes the noun form it needs). */
export const daysStreak = (n) => t('{n}-day streak', { n, days: plural(n, 'day', { object: true }) });

/**
 * Everything the screens show about the streak.
 * week: Monday to Sunday of this week, each { key, label, state: done | frozen | missed | today | future }.
 */
export function streakState(byDay, st = state.settings, now = new Date()) {
  const r = rules(st);
  const today = dayKey(now);
  const todayMs = byDay.get(today)?.ms || 0;
  const todayDone = counted(byDay, today, r);
  const yesterday = dayKey(addDays(now, -1));
  const current = todayDone ? runEndingAt(byDay, today, r) : runEndingAt(byDay, yesterday, r);

  // longest run, and every day you have kept it
  const keys = new Set([...byDay.keys()].filter((k) => counted(byDay, k, r)));
  const total = keys.size;
  for (const k of r.frozen) keys.add(k);
  let longest = 0;
  let run = 0;
  let prev = null;
  for (const k of [...keys].sort()) {
    const joined = prev && dayKey(addDays(parseDay(prev), 1)) === k;
    const read = counted(byDay, k, r) ? 1 : 0;
    run = joined ? run + read : read;
    longest = Math.max(longest, run);
    prev = k;
  }
  longest = Math.max(longest, current);

  const monday = addDays(parseDay(today), -((parseDay(today).getDay() + 6) % 7));
  const week = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const k = dayKey(d);
    let s = 'missed';
    if (k > today) s = 'future';
    else if (counted(byDay, k, r)) s = 'done';
    else if (r.frozen.has(k)) s = 'frozen';
    else if (k === today) s = 'today';
    week.push({ key: k, date: d, state: s });
  }
  const end = parseDay(today);
  end.setDate(end.getDate() + 1);
  const minsLeftToday = Math.max(0, Math.round((end - now) / 60000));
  return {
    current, longest, total, today, todayMs, todayDone,
    minMs: r.min,
    needMs: Math.max(0, r.min - todayMs),
    atRisk: !todayDone && current > 0,
    minsLeftToday,
    freezes: Math.min(MAX_FREEZES, Number(st.streak?.freezes) || 0),
    frozen: r.frozen,
    week,
    next: nextMilestone(current),
    isDone: (k) => counted(byDay, k, r),
  };
}

export async function loadByDay() {
  try { return aggregate(await getDays()); } catch { return new Map(); }
}

// ---- keeping the streak: freezes for missed days -------------------------------------------------

/**
 * Covers missed days with freezes, if there are enough of them, or notes that the streak ended.
 * Returns what happened for the screens to tell you: { type: 'saved' | 'lost', streak, used }.
 */
export function reconcile(byDay, now = new Date()) {
  const st = state.settings;
  const s = st.streak || {};
  const r = rules(st);
  const kept = (k) => counted(byDay, k, r) || r.frozen.has(k);
  const y = addDays(now, -1);
  if (kept(dayKey(y))) return null;
  let gap = 1;
  let d = addDays(y, -1);
  for (; gap <= 400; gap++, d = addDays(d, -1)) if (kept(dayKey(d))) break;
  if (gap > 400) return null;
  const lastKey = dayKey(d);
  const streak = runEndingAt(byDay, lastKey, r);
  if (!streak) return null;
  const freezes = Math.min(MAX_FREEZES, Number(s.freezes) || 0);
  if (gap <= freezes) {
    const days = [];
    for (let i = 1; i <= gap; i++) days.push(dayKey(addDays(d, i)));
    setSettings({ streak: { freezes: freezes - gap, frozen: [...(s.frozen || []), ...days].slice(-120) } });
    return { type: 'saved', streak, used: gap };
  }
  // only tell about a streak that just ended, not one from long ago or a single day
  if (s.lostSeen === lastKey || streak < 2 || gap > 30) return null;
  setSettings({ streak: { lostSeen: lastKey } });
  return { type: 'lost', streak, missed: gap };
}

// ---- the moment the streak grows -----------------------------------------------------------------

const subs = new Set();
/** Listen for streak moments: { type: 'extended' | 'goal' | 'saved' | 'lost', ... }. */
export function onStreakEvent(fn) { subs.add(fn); return () => subs.delete(fn); }
const fire = (ev) => subs.forEach((f) => { try { f(ev); } catch (e) { console.warn(e); } });

let pending = null; // the celebration waiting to be shown in full
export const takePendingCelebration = () => { const p = pending; pending = null; return p; };
export const peekPendingCelebration = () => pending;

function celebration(info) {
  const st = state.settings.streak;
  const n = info.current;
  let freezeEarned = false;
  if (n > 0 && n % FREEZE_EVERY === 0 && (st.freezes || 0) < MAX_FREEZES && !(st.awarded || []).includes(info.today)) {
    freezeEarned = true;
    setSettings({ streak: { freezes: (st.freezes || 0) + 1, awarded: [...(st.awarded || []), info.today].slice(-30) } });
  }
  return { type: 'extended', streak: n, milestone: milestoneFor(n), freezeEarned, best: n >= info.longest && n > 1, first: n === 1, week: info.week };
}

let checking = false;
let again = false;

/** Looks at today's reading after each change and raises the streak and goal moments once a day. */
export async function checkToday() {
  if (checking) { again = true; return; }
  checking = true;
  try {
    do {
      again = false;
      const byDay = await loadByDay();
      const info = streakState(byDay);
      const st = state.settings.streak;
      if (info.todayDone && st.banner !== info.today) {
        setSettings({ streak: { banner: info.today } });
        pending = celebration(info);
        fire(pending);
        scheduleReminders(info);
      }
      const goalMs = (state.settings.goals.dailyMinutes || 20) * 60_000;
      if (info.todayMs >= goalMs && st.goalDay !== info.today) {
        setSettings({ streak: { goalDay: info.today } });
        fire({ type: 'goal', minutes: state.settings.goals.dailyMinutes });
      }
    } while (again);
  } finally { checking = false; }
}

/** Full celebration for a day whose streak grew but was not celebrated yet (for example the app was closed). */
export async function celebrationDue() {
  if (pending) return pending;
  const byDay = await loadByDay();
  const info = streakState(byDay);
  const st = state.settings.streak;
  if (!info.todayDone || st.shown === info.today) return null;
  if (st.banner !== info.today) setSettings({ streak: { banner: info.today } });
  pending = celebration(info);
  return pending;
}

export function markCelebrated() {
  pending = null;
  setSettings({ streak: { shown: dayKey(), banner: dayKey() } });
}

// ---- start-up and the day changing ---------------------------------------------------------------------

let started = false;
let dayTimer = 0;
let lastDay = dayKey();
let lastRev = -1;
let lastEvent = null;
export const takeStreakNews = () => { const e = lastEvent; lastEvent = null; return e; };

async function newDay() {
  lastDay = dayKey();
  const byDay = await loadByDay();
  const ev = reconcile(byDay);
  if (ev) { lastEvent = ev; fire(ev); }
  scheduleReminders(streakState(byDay));
}

function armMidnight() {
  clearTimeout(dayTimer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  dayTimer = setTimeout(() => { newDay(); armMidnight(); }, Math.min(next - now, 2 ** 31 - 1));
}

export async function startStreaks() {
  if (started) return;
  started = true;
  if (!state.settings.streak?.since) setSettings({ streak: { since: dayKey() } });
  await newDay();
  armMidnight();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (dayKey() !== lastDay) newDay();
    armMidnight();
  });
  subscribe(() => {
    if (state.statsRev === lastRev) return;
    lastRev = state.statsRev;
    checkToday();
  });
  lastRev = state.statsRev;
  checkToday();
}

// ---- reminders (Android app) --------------------------------------------------------------------------

function at(day, hhmm) {
  const [h, m] = String(hhmm || '19:00').split(':').map(Number);
  const d = new Date(day);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}

/** What the reminders for the next few days say, given where the streak stands now. */
export function reminderPlan(info, st = state.settings, now = new Date()) {
  const s = st.streak || {};
  if (!s.reminder) return [];
  const time = s.reminderTime || '19:00';
  const mins = streakMinutes(st);
  const n = info.current;
  const items = [];
  const add = (id, when, title, body) => { if (when > now.getTime() + 30_000) items.push({ id, at: when, title, body }); };
  const today = parseDay(info.today);
  const tomorrow = addDays(today, 1);
  const late = time < '21:00'; // a last call in the evening, unless the reminder is already late
  const keep = (k) => t('Keep your {streak} going', { streak: daysStreak(k) });
  const grows = (k) => t('Read for {minutes} today and it grows to {next}.', { minutes: plural(mins, 'minute', { object: true }), next: k + 1 });
  const ends = (k) => t('Your {streak} ends at midnight', { streak: daysStreak(k) });
  const still = t('There’s still time: {minutes} of reading keeps it alive.', { minutes: plural(mins, 'minute') });
  if (!info.todayDone) {
    add(1, at(today, time), n ? keep(n) : t('A few pages today?'), n ? grows(n) : t('Read for {minutes} to start a new streak.', { minutes: plural(mins, 'minute', { object: true }) }));
    if (n >= 1 && late) add(2, at(today, '21:30'), ends(n), still);
  }
  if (info.todayDone) {
    add(3, at(tomorrow, time), keep(n), grows(n));
    if (n >= 3 && late) add(4, at(tomorrow, '21:30'), ends(n), still);
  } else {
    add(3, at(tomorrow, time), t('Your books miss you'), t('A few minutes of reading today keeps your streak going.'));
  }
  add(5, at(addDays(today, 2), time), t('Time for a chapter?'), t('Pick up where you left off. Your page is saved.'));
  add(6, at(addDays(today, 4), time), t('Your library is waiting'), t('Start a new reading streak with a few pages today.'));
  return items;
}

let lastPlan = '';
export function scheduleReminders(info) {
  if (!isNativeApp) return;
  const plan = reminderPlan(info);
  const sig = JSON.stringify(plan);
  if (sig === lastPlan) return;
  lastPlan = sig;
  setReminders(plan);
}

export async function refreshReminders() {
  lastPlan = '';
  scheduleReminders(streakState(await loadByDay()));
}
