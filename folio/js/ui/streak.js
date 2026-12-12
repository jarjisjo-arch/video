// The reading streak on screen: a small golden star in the corner of the Library and Stats, a
// greeting that shows the streak for a moment when you open the app (then flies into that star),
// the celebration when the day's reading extends it, the streak sheet (calendar, freezes,
// milestones, reminders) and the little banner that drops in while you read.

import { html, useState, useEffect, useRef } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, setSettings, state } from '../store.js';
import {
  streakState, loadByDay, onStreakEvent, takeStreakNews, celebrationDue, markCelebrated, peekPendingCelebration,
  refreshReminders, milestoneName, daysStreak, MILESTONES, MAX_FREEZES, FREEZE_EVERY, streakMinutes,
} from '../streak.js';
import { isNativeApp, notificationsState, requestNotifications } from '../native.js';
import { pushOverlay, hasOverlay, Sheet, Segmented, toast } from './overlay.js';
import { dayKey, addDays, parseDay, clamp } from '../util.js';
import { t, tn, plural, getLang, dateFmt } from '../i18n.js';

const weekdayNarrow = (d) => dateFmt({ weekday: 'narrow' }).format(d);
const weekdayLong = (d) => dateFmt({ weekday: 'long', month: 'short', day: 'numeric' }).format(d);
const monthName = (d) => dateFmt({ month: 'long', year: 'numeric' }).format(d);

/** The streak, worked out again whenever reading time or the streak settings change. */
export function useStreak() {
  const s = useStore();
  const [byDay, setByDay] = useState(null);
  useEffect(() => {
    let alive = true;
    loadByDay().then((m) => { if (alive) setByDay(m); });
    return () => { alive = false; };
  }, [s.statsRev]);
  return byDay ? { ...streakState(byDay, s.settings), byDay } : null;
}

// ---- pieces ------------------------------------------------------------------------------------

// A five-pointed star with softened points (the stroke rounds them), the right side of each arm
// in shade, a glint on the upper left, and a sparkle that twinkles when the star shines.
const STAR = 'M32 7.5L39.35 23.39L56.73 25.47L43.89 37.36L47.28 54.53L32 46L16.72 54.53L20.11 37.36L7.27 25.47L24.65 23.39Z';
const FACETS = 'M32 33.5L32 7.5L39.35 23.39ZM32 33.5L56.73 25.47L43.89 37.36ZM32 33.5L47.28 54.53L32 46ZM32 33.5L16.72 54.53L20.11 37.36ZM32 33.5L7.27 25.47L24.65 23.39Z';
const SPARK = 'M54 1.5c.8 4 2.2 5.4 6.2 6.2-4 .8-5.4 2.2-6.2 6.2-.8-4-2.2-5.4-6.2-6.2 4-.8 5.4-2.2 6.2-6.2z';

let markSeq = 0;
/** The streak's star: lit (gold), off (grey), or ice (a day a freeze covered). */
export function Star({ state: st = 'lit', size = 28, cls = '' }) {
  const id = useRef(`sm${++markSeq}`).current;
  const c = st === 'lit' ? ['#FFF1B5', '#FFC83A', '#E58E0C']
    : st === 'ice' ? ['#E6F8FF', '#8FD6F6', '#3D8FD6']
      : ['var(--star-off-1)', 'var(--star-off-2)', 'var(--star-off-3)'];
  return html`
    <svg class=${`star-mark star-${st} ${cls}`} width=${size} height=${size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id=${id} x1="0.25" y1="0" x2="0.7" y2="1">
          <stop offset="0" stop-color=${c[0]} /><stop offset=".5" stop-color=${c[1]} /><stop offset="1" stop-color=${c[2]} />
        </linearGradient>
      </defs>
      <path class="star-body" d=${STAR} fill=${`url(#${id})`} stroke=${`url(#${id})`} stroke-width="5" stroke-linejoin="round" />
      <path class="star-facets" d=${FACETS} />
      ${st === 'lit' ? html`<path class="star-glint" d="M30.4 14.2L28.2 19.2M20.8 26.6L13.6 27.4" />` : null}
      ${st === 'lit' ? html`<path class="star-spark" d=${SPARK} />` : null}
    </svg>`;
}

/** A ring that fills toward a goal; children sit in the middle. */
export function Ring({ value, max, size = 56, stroke = 6, cls = '', children, label }) {
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  const f = max ? clamp(value / max, 0, 1) : 0;
  const id = useRef(`rg${++markSeq}`).current;
  return html`
    <div class=${'ring ' + cls} style=${`width:${size}px;height:${size}px`} role=${label ? 'img' : undefined} aria-label=${label}>
      <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true">
        <defs><linearGradient id=${id} x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="ring-a" /><stop offset=".6" class="ring-b" /><stop offset="1" class="ring-c" /></linearGradient></defs>
        <circle class="ring-track" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${stroke} fill="none" />
        <circle class="ring-fill" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${stroke} fill="none" stroke=${`url(#${id})`}
          stroke-linecap="round" stroke-dasharray=${`${len} ${len}`} stroke-dashoffset=${len * (1 - f)}
          transform=${`rotate(-90 ${size / 2} ${size / 2})`} style=${f === 0 ? 'opacity:0' : ''} />
      </svg>
      ${children ? html`<div class="ring-mid">${children}</div>` : null}
    </div>`;
}

const dayWord = (st) => ({ done: t('read'), frozen: t('covered by a streak freeze'), missed: t('no reading'), today: t('not yet'), future: '' }[st]);

/** Monday to Sunday: stars for days you read, ice for days a freeze covered. */
export function WeekRow({ week, animateToday = false }) {
  return html`
    <ol class="week" aria-label=${t('This week')}>
      ${week.map((d) => html`
        <li key=${d.key} class=${`wd wd-${d.state}${animateToday && d.key === dayKey() ? ' wd-pop' : ''}`}
          aria-label=${`${weekdayLong(d.date)}: ${dayWord(d.state)}`}>
          <span class="wd-name" aria-hidden="true">${weekdayNarrow(d.date)}</span>
          <span class="wd-dot" aria-hidden="true">
            ${d.state === 'done' ? html`<${Star} state="lit" size=${18} />` : d.state === 'frozen' ? html`<${Icon} name="snowflake" />` : null}
          </span>
        </li>`)}
    </ol>`;
}

/** The golden star and count in the corner of the Library and Stats. It shines once today counts. */
export function StreakPill() {
  const info = useStreak();
  if (!info) return html`<span class="streak-pill is-loading" aria-hidden="true"></span>`;
  const label = t(info.todayDone ? '{streak}, done for today' : info.atRisk ? '{streak}, read today to keep it' : '{streak}',
    { streak: daysStreak(info.current) });
  return html`
    <button class=${'streak-pill' + (info.todayDone ? ' is-done' : info.atRisk ? ' is-risk' : ' is-out')} type="button"
      onClick=${openStreak} aria-label=${label} title=${label}>
      <${Star} state=${info.current ? 'lit' : 'off'} size=${21} cls=${info.todayDone ? 'shine' : ''} />
      <span class="sp-n">${info.current}</span>
    </button>`;
}

/** "2 h 5 min", "45 min": what is left of today. */
function timeLeft(m) {
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (getLang() === 'ar') {
    if (m < 60) return plural(Math.max(1, m), 'minute');
    return h >= 3 || !r ? plural(h, 'hour') : `${plural(h, 'hour')} و${plural(r, 'minute')}`;
  }
  if (m < 60) return `${Math.max(1, m)} min`;
  return h >= 3 || !r ? `${h} h` : `${h} h ${r} min`;
}

function statusLine(info) {
  const need = Math.max(1, Math.ceil(info.needMs / 60000));
  if (info.todayDone) return { tone: 'done', text: t('Done for today. Come back tomorrow for day {n}.', { n: info.current + 1 }) };
  if (info.atRisk) {
    const late = new Date().getHours() >= 18;
    const minutes = plural(need, 'more minute', { object: true });
    return {
      tone: late ? 'risk' : 'todo',
      text: late ? t('Read {minutes} today to keep your streak · it ends in {time}.', { minutes, time: timeLeft(info.minsLeftToday) })
        : t('Read {minutes} today to keep your streak.', { minutes }),
    };
  }
  const minutes = plural(need, 'minute', { object: true });
  return { tone: 'todo', text: t(info.longest ? 'Read {minutes} today to start a new streak.' : 'Read {minutes} today to start your first streak.', { minutes }) };
}

// ---- the streak sheet ---------------------------------------------------------------------------

export function openStreak() {
  pushOverlay((close) => html`<${StreakSheet} close=${close} />`);
}

function MonthCalendar({ info }) {
  const [offset, setOffset] = useState(0);
  const today = parseDay(info.today);
  const first = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= days; d++) {
    const date = new Date(first.getFullYear(), first.getMonth(), d);
    const k = dayKey(date);
    const st = k > info.today ? 'future' : info.isDone(k) ? 'done' : info.frozen.has(k) ? 'frozen' : k === info.today ? 'today' : 'missed';
    cells.push({ d, k, st, date });
  }
  const names = [0, 1, 2, 3, 4, 5, 6].map((i) => weekdayNarrow(addDays(new Date(2024, 0, 1), i)));
  return html`
    <div class="cal">
      <div class="cal-head">
        <button class="icon-btn sm" type="button" aria-label=${t('Previous month')} onClick=${() => setOffset(offset - 1)}><${Icon} name="chevron-left" class="icon-dir" /></button>
        <span class="cal-title">${monthName(first)}</span>
        <button class="icon-btn sm" type="button" aria-label=${t('Next month')} disabled=${offset >= 0} onClick=${() => setOffset(offset + 1)}><${Icon} name="chevron-right" class="icon-dir" /></button>
      </div>
      <div class="cal-grid" role="grid" aria-label=${monthName(first)}>
        ${names.map((n, i) => html`<span key=${'n' + i} class="cal-dow" aria-hidden="true">${n}</span>`)}
        ${cells.map((c, i) => (c ? html`
          <span key=${c.k} class=${'cal-day cd-' + c.st} role="gridcell"
            aria-label=${`${weekdayLong(c.date)}: ${c.st === 'today' ? t('today') : dayWord(c.st)}`}>
            ${c.st === 'done' ? html`<${Star} state="lit" size=${16} />` : c.st === 'frozen' ? html`<${Icon} name="snowflake" />` : null}
            <i>${c.d}</i>
          </span>` : html`<span key=${'e' + i} class="cal-day cd-empty"></span>`))}
      </div>
    </div>`;
}

const noNotify = () => t('Bookden isn’t allowed to show notifications. You can allow them in Android’s settings for Bookden.');
const willRemind = (hhmm) => t('Bookden will remind you at {time} if you haven’t read yet', { time: fmtTime(hhmm) });

function ReminderRow() {
  const s = useStore();
  const st = s.settings.streak;
  const [perm, setPerm] = useState(null);
  useEffect(() => { if (isNativeApp) notificationsState().then(setPerm); }, []);
  if (!isNativeApp) {
    return html`<p class="sk-note"><${Icon} name="bell" /><span>${t('Install the Bookden Android app to get a reminder before your streak ends.')}</span></p>`;
  }
  const toggle = async (on) => {
    if (on) {
      const r = await requestNotifications();
      setPerm(r);
      setSettings({ streak: { reminder: true, asked: true } });
      if (!r?.granted) toast(noNotify(), { kind: 'error', duration: 8000 });
      else toast(willRemind(st.reminderTime), { kind: 'ok' });
    } else setSettings({ streak: { reminder: false, asked: true } });
    refreshReminders();
  };
  return html`
    <div class="sk-remind">
      <label class="switch-row" for="sk-reminder">
        <span class="switch-text"><span>${t('Daily reminder')}</span><small>${st.reminder && perm && !perm.granted
          ? t('Notifications are turned off for Bookden in Android’s settings.')
          : t('Only if you haven’t read yet that day, plus a last call in the evening.')}</small></span>
        <input id="sk-reminder" class="switch" type="checkbox" role="switch" checked=${!!st.reminder} onChange=${(e) => toggle(e.currentTarget.checked)} />
      </label>
      ${st.reminder ? html`
        <label class="set-row" for="sk-time">
          <span class="set-label">${t('Remind me at')}</span>
          <input id="sk-time" class="input input-time" type="time" value=${st.reminderTime || '19:00'}
            onChange=${(e) => { if (e.currentTarget.value) { setSettings({ streak: { reminderTime: e.currentTarget.value } }); refreshReminders(); } }} />
        </label>` : null}
    </div>`;
}

function fmtTime(hhmm = '19:00') {
  const [h, m] = hhmm.split(':').map(Number);
  return dateFmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(2024, 0, 1, h, m));
}

const badgeSpan = (m) => (m === 7 ? t('1 week') : m === 14 ? t('2 weeks') : m === 30 ? t('1 month') : m === 365 ? t('1 year') : plural(m, 'day'));

function StreakSheet({ close }) {
  const s = useStore();
  const info = useStreak();
  const minutes = streakMinutes(s.settings);
  if (!info) return html`<${Sheet} title=${t('Reading streak')} onClose=${close} cls="streak-sheet"><p class="card-note">${t('Loading…')}</p></${Sheet}>`;
  const next = info.next;
  const prevM = [...MILESTONES].reverse().find((m) => m <= info.current) || 0;
  const toNext = next - info.current;
  const line = statusLine(info);
  return html`
    <${Sheet} title=${t('Reading streak')} onClose=${close} cls="streak-sheet" hideTitle=${true}>
      <div class=${'sk-hero' + (info.todayDone ? ' is-done' : info.current ? ' is-on' : '')}>
        <div class="sk-glow" aria-hidden="true"></div>
        <${Star} state=${info.current ? 'lit' : 'off'} size=${96} cls=${'sk-star' + (info.todayDone ? ' shine' : '')} />
        <p class="sk-num">${info.current}</p>
        <p class="sk-unit">${t('day streak')}</p>
        <p class=${'sk-line tone-' + line.tone}>${line.text}</p>
      </div>

      <div class="sk-stats">
        <div><strong>${info.longest}</strong><span>${t('Longest streak')}</span></div>
        <div><strong>${info.total}</strong><span>${t('Days you read')}</span></div>
        <div><strong class="sk-ice">${info.freezes}<small>/${MAX_FREEZES}</small></strong><span>${t('Streak freezes')}</span></div>
      </div>

      <section class="sk-card sk-next" aria-label=${t('Next milestone')}>
        <div class="sk-next-top">
          <span class="sk-medal" aria-hidden="true"><${Icon} name="trophy" /></span>
          <span>${tn('{milestone} in {days}', { milestone: html`<strong>${milestoneName(next)}</strong>`, days: plural(toNext, 'day', { object: true }) })}</span>
        </div>
        <div class="sk-bar"><i style=${`width:${clamp(((info.current - prevM) / Math.max(1, next - prevM)) * 100, 3, 100)}%`}></i></div>
      </section>

      <section class="sk-card" aria-label=${t('Calendar')}><${MonthCalendar} info=${info} /></section>

      <section class="sk-card sk-freeze" aria-label=${t('Streak freezes')}>
        <div class="sk-ices" aria-hidden="true">
          ${Array.from({ length: MAX_FREEZES }, (_, i) => html`<span key=${i} class=${'sk-ice-slot' + (i < info.freezes ? ' on' : '')}><${Icon} name="snowflake" /></span>`)}
        </div>
        <div>
          <h3>${t('Streak freezes')}</h3>
          <p>${t('A freeze covers a day you miss, so your streak carries on. You earn one every {every} days in a row and can hold {max}.', { every: FREEZE_EVERY, max: MAX_FREEZES })}</p>
        </div>
      </section>

      <section class="sk-card" aria-label=${t('Milestones')}>
        <h3 class="sk-h">${t('Milestones')}</h3>
        <ol class="badges">
          ${MILESTONES.slice(0, 12).map((m) => html`
            <li key=${m} class=${'badge-m' + (info.longest >= m ? ' got' : '')} aria-label=${info.longest >= m ? t('{name}, reached', { name: milestoneName(m) }) : milestoneName(m)}>
              <span class="bm-disc"><span>${m}</span></span><small>${badgeSpan(m)}</small>
            </li>`)}
        </ol>
      </section>

      <section class="sk-card" aria-label=${t('Streak settings')}>
        <h3 class="sk-h">${t('A day counts after')}</h3>
        <${Segmented} label=${t('A day counts toward your streak after')} size="full" value=${minutes}
          onChange=${(v) => { setSettings({ goals: { streakMinutes: v } }); refreshReminders(); }}
          options=${[1, 5, 10, 15].map((v) => ({ value: v, label: t('{n} min', { n: v }) }))} />
        <${ReminderRow} />
      </section>
    </${Sheet}>`;
}

// ---- the celebration --------------------------------------------------------------------------------

function headline(ev) {
  if (ev.milestone) return { big: `${milestoneName(ev.milestone)}!`, small: t('{days} of reading in a row.', { days: plural(ev.streak, 'day') }) };
  if (ev.first) return { big: t('Day one!'), small: t('A new streak begins. Read tomorrow to make it two.') };
  if (ev.best) return { big: t('Your longest streak yet!'), small: t('Every day you read, it grows.') };
  if (ev.streak === 2) return { big: t('Two days in a row!'), small: t('Come back tomorrow to keep it going.') };
  const lines = ['You’re on a roll!', 'Another day, another chapter.', 'Keep the pages turning.', 'The habit is forming.'];
  return { big: t(lines[ev.streak % lines.length]), small: t('Come back tomorrow to keep it going.') };
}

// Confetti for milestones: each piece's place, colour, size, fall time, drift and spin (steady, not random per show).
const CONFETTI_COLORS = ['#FFD45C', '#F2A81D', '#6E7BFF', '#7CCBF5', '#FFF0B3', '#FF5A36', '#B4BBFF'];
const CONFETTI = Array.from({ length: 30 }, (_, i) => {
  const r = (n) => (Math.sin((i + 1) * n) + 1) / 2;
  return `--l:${(i * 3.3 + r(7) * 3).toFixed(1)}%;--c:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]};--w:${6 + Math.round(r(17) * 5)}px;`
    + `--d:${(2.4 + r(3) * 1.6).toFixed(2)}s;--dl:${(r(5) * 0.9).toFixed(2)}s;--x:${Math.round((r(11) - 0.5) * 160)}px;--r:${Math.round(360 + r(13) * 540)}deg`;
});

let celebrating = false;
/** Shows today's celebration if it is due; true when it is showing. */
export async function showCelebration(ev) {
  if (celebrating) return true;
  ev = ev || await celebrationDue();
  if (!ev || state.settings.streak.shown === dayKey()) return false;
  celebrating = true;
  markCelebrated();
  pushOverlay((close) => html`<${Celebration} ev=${ev} close=${close} />`, { onClose: () => { celebrating = false; } });
  return true;
}

function Celebration({ ev, close }) {
  const [n, setN] = useState(Math.max(0, ev.streak - 1));
  const ref = useRef(null);
  const s = useStore();
  const h = headline(ev);
  const askReminder = isNativeApp && !s.settings.streak.reminder && !s.settings.streak.asked;
  useEffect(() => {
    const timer = setTimeout(() => setN(ev.streak), 650);
    navigator.vibrate?.([18, 60, 28]);
    ref.current?.querySelector('[data-autofocus]')?.focus({ preventScroll: true });
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(timer); document.removeEventListener('keydown', onKey, true); };
  }, []);
  const remind = async () => {
    const r = await requestNotifications();
    setSettings({ streak: { reminder: true, asked: true } });
    refreshReminders();
    if (r?.granted) toast(willRemind(s.settings.streak.reminderTime), { kind: 'ok' });
    else toast(noNotify(), { kind: 'error', duration: 8000 });
    close();
  };
  return html`
    <div class=${'overlay celebrate' + (ev.milestone ? ' is-milestone' : '')} ref=${ref} role="dialog" aria-modal="true" aria-label=${daysStreak(ev.streak)}>
      <div class="cel-bg" aria-hidden="true"></div>
      ${ev.milestone || ev.first ? html`<div class="confetti" aria-hidden="true">${CONFETTI.map((c, i) => html`<i key=${i} style=${c}></i>`)}</div>` : null}
      <div class="cel-body">
        <div class="cel-star">
          <span class="cel-halo" aria-hidden="true"></span>
          <span class="cel-rays" aria-hidden="true"></span>
          <${Star} state="lit" size=${150} cls="shine" />
        </div>
        <p class="cel-num" aria-live="polite"><span key=${n} class="cel-digits">${n}</span></p>
        <p class="cel-unit">${t('day streak')}</p>
        <h2 class="cel-big">${h.big}</h2>
        <p class="cel-small">${h.small}</p>
        ${ev.week ? html`<div class="cel-week"><${WeekRow} week=${ev.week} animateToday=${true} /></div>` : null}
        ${ev.freezeEarned ? html`
          <div class="cel-gift">
            <span class="cel-gift-ice"><${Icon} name="snowflake" /></span>
            <p><strong>${t('You earned a streak freeze.')}</strong> ${t('If you miss a day, it keeps your streak going.')}</p>
          </div>` : null}
        <div class="cel-actions">
          <button class="btn btn-primary btn-lg cel-go" type="button" data-autofocus onClick=${close}>${t('Continue')}</button>
          ${askReminder ? html`<button class="btn btn-lg btn-quiet cel-remind" type="button" onClick=${remind}><${Icon} name="bell" /><span>${t('Remind me so I don’t lose it')}</span></button>` : null}
        </div>
      </div>
    </div>`;
}

// ---- news: a freeze used, a streak ended -----------------------------------------------------------------

/** Shows the news, if there is any; true when it did. */
export function showStreakNews(ev) {
  if (!ev) return false;
  const streak = html`<strong>${daysStreak(ev.streak)}</strong>`;
  pushOverlay((close) => html`
    <${Sheet} title=${ev.type === 'saved' ? t('Your streak is safe') : t('Your streak ended')} variant="center" size="sm" onClose=${close} cls="news-sheet"
      footer=${html`<button class="btn btn-primary" type="button" data-autofocus onClick=${close}>${ev.type === 'saved' ? t('Keep reading') : t('Start a new streak')}</button>`}>
      <div class=${'news news-' + ev.type}>
        ${ev.type === 'saved' ? html`<span class="news-ice"><${Icon} name="snowflake" /></span>` : html`<${Star} state="off" size=${64} />`}
        <p>${ev.type === 'saved'
          ? tn(ev.used > 1 ? '{n} streak freezes covered the {n} days you missed, so your {streak} carries on. Read today to keep it growing.'
            : 'A streak freeze covered the day you missed, so your {streak} carries on. Read today to keep it growing.', { n: ev.used, streak })
          : tn('Your {streak} ended. Every reader misses a day. Read for {minutes} today to start a new one.', { streak, minutes: plural(streakMinutes(), 'minute', { object: true }) })}</p>
      </div>
    </${Sheet}>`);
  return true;
}

// ---- hello: the streak for a moment when you open the app ----------------------------------------------

let helloDue = true; // opening the app
let hiddenAt = 0;
const helloSubs = new Set();
const AWAY_MS = 30 * 60_000;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  // coming back after a while counts as opening the app again
  if (hiddenAt && Date.now() - hiddenAt >= AWAY_MS) { helloDue = true; helloSubs.forEach((f) => f()); }
  hiddenAt = 0;
});

/** The corner star the greeting flies into, if this screen shows one. */
function cornerStar() {
  return [...document.querySelectorAll('.shell .streak-pill:not(.is-loading)')].find((el) => el.getClientRects().length && el.getBoundingClientRect().width > 0);
}

function StreakHello({ info, onDone }) {
  const ref = useRef(null);
  const [phase, setPhase] = useState('in'); // in | fly | out
  const timer = useRef(0);
  const line = statusLine(info);
  const leave = () => {
    clearTimeout(timer.current);
    const el = ref.current;
    if (!el || phase !== 'in') return;
    const target = cornerStar();
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!target || still) { setPhase('out'); setTimeout(onDone, 320); return; }
    const a = el.querySelector('.sh-star').getBoundingClientRect();
    const b = (target.querySelector('.star-mark') || target).getBoundingClientRect();
    el.style.setProperty('--fx', `${b.left + b.width / 2 - (a.left + a.width / 2)}px`);
    el.style.setProperty('--fy', `${b.top + b.height / 2 - (a.top + a.height / 2)}px`);
    el.style.setProperty('--fs', String(b.width / a.width));
    setPhase('fly');
    setTimeout(() => {
      target.classList.add('is-arriving');
      setTimeout(() => target.classList.remove('is-arriving'), 1100);
      onDone();
    }, 640);
  };
  const wait = (ms) => { clearTimeout(timer.current); timer.current = setTimeout(leave, ms); };
  useEffect(() => { wait(4600); return () => clearTimeout(timer.current); }, []);
  const open = () => { clearTimeout(timer.current); onDone(); openStreak(); };
  // a flick upward puts it away
  const start = useRef(null);
  const onDown = (e) => { start.current = e.clientY; };
  const onUp = (e) => { if (start.current != null && start.current - e.clientY > 24) { e.preventDefault(); leave(); } start.current = null; };
  const title = info.current ? daysStreak(info.current) : t('Start a new streak today');
  return html`
    <div class=${'streak-hello is-' + phase + (info.todayDone ? ' is-done' : '')} ref=${ref} role="status" aria-live="polite">
      <button class="sh-card" type="button" onClick=${open} onPointerDown=${onDown} onPointerUp=${onUp}
        onPointerEnter=${() => clearTimeout(timer.current)} onPointerLeave=${() => phase === 'in' && wait(2200)}
        aria-label=${`${title}. ${line.text}`}>
        <span class="sh-star"><${Star} state=${info.current ? 'lit' : 'off'} size=${46} cls="shine" /></span>
        <span class="sh-text">
          <strong>${title}</strong>
          <span class=${'tone-' + line.tone}>${line.text}</span>
        </span>
      </button>
    </div>`;
}

// ---- the banner while reading, and wiring it all to the app ------------------------------------------

/** Mounted once in the app: shows the right streak moment for where you are. */
export function StreakHost({ reading }) {
  const [banner, setBanner] = useState(null);
  const [hello, setHello] = useState(null);
  const [tick, setTick] = useState(0);
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const newsShown = useRef(false);
  useEffect(() => {
    newsShown.current = showStreakNews(takeStreakNews());
    let timer = 0;
    const off = onStreakEvent((ev) => {
      if (ev.type === 'saved' || ev.type === 'lost') { showStreakNews(takeStreakNews()); return; }
      if (ev.type === 'extended') {
        setHello(null);
        if (readingRef.current) { setBanner(ev); clearTimeout(timer); timer = setTimeout(() => setBanner(null), 5200); } else showCelebration(ev);
      } else if (ev.type === 'goal') {
        if (readingRef.current) { setBanner((b) => b || ev); clearTimeout(timer); timer = setTimeout(() => setBanner(null), 4200); } else toast(t('Daily goal reached: {minutes}', { minutes: plural(ev.minutes, 'minute') }), { kind: 'ok' });
      }
    });
    const again = () => setTick((x) => x + 1);
    helloSubs.add(again);
    return () => { off(); clearTimeout(timer); helloSubs.delete(again); };
  }, []);
  // Leaving the reader (or opening the app) shows the full celebration once a day. Opening the app
  // otherwise shows the streak for a moment; it isn't shown over a book you opened straight into.
  useEffect(() => {
    if (reading) { helloDue = false; setHello(null); return undefined; }
    let alive = true;
    const timer = setTimeout(async () => {
      const celebrated = await showCelebration(peekPendingCelebration());
      if (!alive || celebrated || !helloDue) return;
      helloDue = false;
      if (newsShown.current || hasOverlay()) { newsShown.current = false; return; }
      const info = streakState(await loadByDay());
      if (alive && !readingRef.current && (info.current || info.total)) setHello(info);
    }, 450);
    return () => { alive = false; clearTimeout(timer); };
  }, [reading, tick]);
  return html`
    ${hello && !reading ? html`<${StreakHello} key=${tick} info=${hello} onDone=${() => setHello(null)} />` : null}
    ${banner && reading ? html`
      <div class=${'streak-banner sb-' + banner.type} role="status">
        ${banner.type === 'extended' ? html`<${Star} state="lit" size=${28} cls="shine" />` : html`<${Icon} name="target" />`}
        <span>${banner.type === 'extended'
          ? html`<strong>${daysStreak(banner.streak)}!</strong> ${banner.milestone ? milestoneName(banner.milestone) : banner.first ? t('Day one') : t('Extended')}`
          : html`<strong>${t('Daily goal reached')}</strong> ${plural(banner.minutes, 'minute')}`}</span>
      </div>` : null}`;
}
