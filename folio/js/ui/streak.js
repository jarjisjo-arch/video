// The reading streak on screen: the flame in the page headers, the Today card on the Library,
// the celebration when the day's reading extends it, the streak sheet (calendar, freezes,
// milestones, reminders) and the little banner that drops in while you read.

import { html, useState, useEffect, useRef } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, setSettings, state } from '../store.js';
import {
  streakState, loadByDay, onStreakEvent, takeStreakNews, celebrationDue, markCelebrated, peekPendingCelebration,
  refreshReminders, milestoneName, MILESTONES, MAX_FREEZES, FREEZE_EVERY, streakMinutes,
} from '../streak.js';
import { isNativeApp, notificationsState, requestNotifications } from '../native.js';
import { pushOverlay, Sheet, Segmented, toast } from './overlay.js';
import { dayKey, addDays, parseDay, plural, clamp } from '../util.js';

const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const mins = (ms) => Math.round((ms || 0) / 60000);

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

let flameSeq = 0;
/** A flame: lit (orange and gold), out (grey), or frozen (ice). */
export function Flame({ state: st = 'lit', size = 28, cls = '' }) {
  const id = useRef(`fl${++flameSeq}`).current;
  const c = st === 'lit' ? ['#FFB13D', '#FF6A2B', '#E8442A', '#FFF1B8', '#FFC94A']
    : st === 'ice' ? ['#BDEBFF', '#6CC6F2', '#3D8FD6', '#FFFFFF', '#CFF3FF']
      : ['var(--flame-off-1)', 'var(--flame-off-2)', 'var(--flame-off-3)', 'var(--flame-off-4)', 'var(--flame-off-4)'];
  return html`
    <svg class=${`flame flame-${st} ${cls}`} width=${size} height=${size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id=${id + 'o'} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color=${c[0]} /><stop offset=".55" stop-color=${c[1]} /><stop offset="1" stop-color=${c[2]} />
        </linearGradient>
        <linearGradient id=${id + 'i'} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color=${c[3]} /><stop offset="1" stop-color=${c[4]} />
        </linearGradient>
      </defs>
      <path class="flame-outer" fill=${`url(#${id}o)`}
        d="M32 3c3.2 9.4 10.3 14.4 15.4 21.6C52 31 54 36.8 54 42.8 54 54.8 44.4 62 32 62S10 54.8 10 42.8c0-7.3 3.4-13 7.8-16.9.3 5.2 2.7 8.9 6.6 9.9C23.2 23.9 27 12.9 32 3z" />
      <path class="flame-inner" fill=${`url(#${id}i)`}
        d="M32.4 29.5c2.1 5.7 6.2 8.3 8.8 12.4 1.7 2.7 2.4 5.2 2.4 7.6C43.6 56.2 38.6 60 32.4 60s-11.2-3.8-11.2-10.5c0-4.1 2-7.6 4.6-9.7.5 2.7 1.9 4.5 3.9 5-.6-5.8 1-10.8 2.7-15.3z" />
    </svg>`;
}

/** A ring that fills toward a goal; children sit in the middle. */
export function Ring({ value, max, size = 56, stroke = 6, cls = '', children, label }) {
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  const f = max ? clamp(value / max, 0, 1) : 0;
  const id = useRef(`rg${++flameSeq}`).current;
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

/** Monday to Sunday: flames for days you read, ice for days a freeze covered. */
export function WeekRow({ week, animateToday = false }) {
  return html`
    <ol class="week" aria-label="This week">
      ${week.map((d) => html`
        <li key=${d.key} class=${`wd wd-${d.state}${animateToday && d.key === dayKey() ? ' wd-pop' : ''}`}
          aria-label=${`${weekdayLong.format(d.date)}: ${{ done: 'read', frozen: 'covered by a streak freeze', missed: 'no reading', today: 'not yet', future: '' }[d.state]}`}>
          <span class="wd-name" aria-hidden="true">${weekdayFmt.format(d.date)}</span>
          <span class="wd-dot" aria-hidden="true">
            ${d.state === 'done' ? html`<${Flame} state="lit" size=${18} />` : d.state === 'frozen' ? html`<${Icon} name="snowflake" />` : null}
          </span>
        </li>`)}
    </ol>`;
}

/** The flame and count at the top of the Library and Stats. */
export function StreakPill() {
  const info = useStreak();
  if (!info) return html`<span class="streak-pill is-loading" aria-hidden="true"></span>`;
  const st = info.todayDone ? 'lit' : info.current ? 'off' : 'off';
  return html`
    <button class=${'streak-pill' + (info.todayDone ? ' is-done' : info.atRisk ? ' is-risk' : '')} type="button" onClick=${openStreak}
      aria-label=${`${plural(info.current, 'day')} reading streak${info.todayDone ? ', done for today' : info.atRisk ? ', read today to keep it' : ''}`}>
      <${Flame} state=${st} size=${22} /><span>${info.current}</span>
    </button>`;
}

/** "2 h 5 min", "45 min": what is left of today. */
function timeLeft(m) {
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h >= 3 || !r ? `${h} h` : `${h} h ${r} min`;
}

function statusLine(info) {
  const need = Math.max(1, Math.ceil(info.needMs / 60000));
  if (info.todayDone) return { tone: 'done', text: `Done for today. Come back tomorrow for day ${info.current + 1}.` };
  if (info.atRisk) {
    const late = new Date().getHours() >= 18;
    return { tone: late ? 'risk' : 'todo', text: `Read ${plural(need, 'more minute')} today to keep your streak${late ? ` · it ends in ${timeLeft(info.minsLeftToday)}` : ''}.` };
  }
  return { tone: 'todo', text: `Read ${plural(need, 'minute')} today to ${info.longest ? 'start a new streak' : 'start your first streak'}.` };
}

/** The Library's Today card: streak, minutes against the daily goal, and this week. */
export function TodayCard({ goal }) {
  const info = useStreak();
  if (!info) return html`<section class="today-card is-loading" aria-label="Today"></section>`;
  const line = statusLine(info);
  const m = mins(info.todayMs);
  return html`
    <section class=${'today-card' + (info.todayDone ? ' is-done' : info.atRisk ? ' is-risk' : '')} aria-label="Today">
      <button class="tc-main" type="button" onClick=${openStreak} aria-label=${`${plural(info.current, 'day')} reading streak. Open streak details.`}>
        <span class="tc-flame"><${Flame} state=${info.todayDone ? 'lit' : 'off'} size=${54} /></span>
        <span class="tc-count">
          <span class="tc-num">${info.current}</span>
          <span class="tc-unit">day streak</span>
        </span>
      </button>
      <${Ring} value=${m} max=${goal} size=${64} stroke=${6} cls="tc-ring" label=${`${m} of ${goal} minutes read today`}>
        <strong>${m}</strong><small>/${goal} min</small>
      </${Ring}>
      <${WeekRow} week=${info.week} />
      <p class=${'tc-status tone-' + line.tone}>
        ${line.tone === 'done' ? html`<${Icon} name="check" />` : line.tone === 'risk' ? html`<${Icon} name="clock" />` : null}
        <span>${line.text}</span>
        ${info.freezes ? html`<span class="tc-freeze" title="Streak freezes"><${Icon} name="snowflake" />${info.freezes}</span>` : null}
      </p>
    </section>`;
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
  const names = [0, 1, 2, 3, 4, 5, 6].map((i) => weekdayFmt.format(addDays(new Date(2024, 0, 1), i)));
  return html`
    <div class="cal">
      <div class="cal-head">
        <button class="icon-btn sm" type="button" aria-label="Previous month" onClick=${() => setOffset(offset - 1)}><${Icon} name="chevron-left" /></button>
        <span class="cal-title">${monthFmt.format(first)}</span>
        <button class="icon-btn sm" type="button" aria-label="Next month" disabled=${offset >= 0} onClick=${() => setOffset(offset + 1)}><${Icon} name="chevron-right" /></button>
      </div>
      <div class="cal-grid" role="grid" aria-label=${monthFmt.format(first)}>
        ${names.map((n, i) => html`<span key=${'n' + i} class="cal-dow" aria-hidden="true">${n}</span>`)}
        ${cells.map((c, i) => (c ? html`
          <span key=${c.k} class=${'cal-day cd-' + c.st} role="gridcell"
            aria-label=${`${weekdayLong.format(c.date)}: ${{ done: 'read', frozen: 'covered by a streak freeze', missed: 'no reading', today: 'today', future: '' }[c.st]}`}>
            ${c.st === 'done' ? html`<${Flame} state="lit" size=${16} />` : c.st === 'frozen' ? html`<${Icon} name="snowflake" />` : null}
            <i>${c.d}</i>
          </span>` : html`<span key=${'e' + i} class="cal-day cd-empty"></span>`))}
      </div>
    </div>`;
}

const NO_NOTIFY = 'Folio isn’t allowed to show notifications. You can allow them in Android’s settings for Folio.';

function ReminderRow() {
  const s = useStore();
  const st = s.settings.streak;
  const [perm, setPerm] = useState(null);
  useEffect(() => { if (isNativeApp) notificationsState().then(setPerm); }, []);
  if (!isNativeApp) {
    return html`<p class="sk-note"><${Icon} name="bell" /><span>Install the Folio Android app to get a reminder before your streak ends.</span></p>`;
  }
  const toggle = async (on) => {
    if (on) {
      const r = await requestNotifications();
      setPerm(r);
      setSettings({ streak: { reminder: true, asked: true } });
      if (!r?.granted) toast(NO_NOTIFY, { kind: 'error', duration: 8000 });
      else toast(`Folio will remind you at ${fmtTime(st.reminderTime)} if you haven’t read yet`, { kind: 'ok' });
    } else setSettings({ streak: { reminder: false, asked: true } });
    refreshReminders();
  };
  return html`
    <div class="sk-remind">
      <label class="switch-row" for="sk-reminder">
        <span class="switch-text"><span>Daily reminder</span><small>${st.reminder && perm && !perm.granted ? 'Notifications are turned off for Folio in Android’s settings.' : 'Only if you haven’t read yet that day, plus a last call in the evening.'}</small></span>
        <input id="sk-reminder" class="switch" type="checkbox" role="switch" checked=${!!st.reminder} onChange=${(e) => toggle(e.currentTarget.checked)} />
      </label>
      ${st.reminder ? html`
        <label class="set-row" for="sk-time">
          <span class="set-label">Remind me at</span>
          <input id="sk-time" class="input input-time" type="time" value=${st.reminderTime || '19:00'}
            onChange=${(e) => { if (e.currentTarget.value) { setSettings({ streak: { reminderTime: e.currentTarget.value } }); refreshReminders(); } }} />
        </label>` : null}
    </div>`;
}

function fmtTime(hhmm = '19:00') {
  const [h, m] = hhmm.split(':').map(Number);
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(2024, 0, 1, h, m));
}

function StreakSheet({ close }) {
  const s = useStore();
  const info = useStreak();
  const minutes = streakMinutes(s.settings);
  if (!info) return html`<${Sheet} title="Reading streak" onClose=${close} cls="streak-sheet"><p class="card-note">Loading…</p></${Sheet}>`;
  const next = info.next;
  const prevM = [...MILESTONES].reverse().find((m) => m <= info.current) || 0;
  const toNext = next - info.current;
  const line = statusLine(info);
  return html`
    <${Sheet} title="Reading streak" onClose=${close} cls="streak-sheet" hideTitle=${true}>
      <div class=${'sk-hero' + (info.todayDone ? ' is-done' : '')}>
        <div class="sk-glow" aria-hidden="true"></div>
        <${Flame} state=${info.todayDone ? 'lit' : 'off'} size=${96} cls="sk-flame" />
        <p class="sk-num">${info.current}</p>
        <p class="sk-unit">day streak</p>
        <p class=${'sk-line tone-' + line.tone}>${line.text}</p>
      </div>

      <div class="sk-stats">
        <div><strong>${info.longest}</strong><span>Longest streak</span></div>
        <div><strong>${info.total}</strong><span>Days you read</span></div>
        <div><strong class="sk-ice">${info.freezes}<small>/${MAX_FREEZES}</small></strong><span>Streak freezes</span></div>
      </div>

      <section class="sk-card sk-next" aria-label="Next milestone">
        <div class="sk-next-top">
          <span class="sk-medal" aria-hidden="true"><${Icon} name="trophy" /></span>
          <span><strong>${milestoneName(next)}</strong> in ${plural(toNext, 'day')}</span>
        </div>
        <div class="sk-bar"><i style=${`width:${clamp(((info.current - prevM) / Math.max(1, next - prevM)) * 100, 3, 100)}%`}></i></div>
      </section>

      <section class="sk-card" aria-label="Calendar"><${MonthCalendar} info=${info} /></section>

      <section class="sk-card sk-freeze" aria-label="Streak freezes">
        <div class="sk-ices" aria-hidden="true">
          ${Array.from({ length: MAX_FREEZES }, (_, i) => html`<span key=${i} class=${'sk-ice-slot' + (i < info.freezes ? ' on' : '')}><${Icon} name="snowflake" /></span>`)}
        </div>
        <div>
          <h3>Streak freezes</h3>
          <p>A freeze covers a day you miss, so your streak carries on. You earn one every ${FREEZE_EVERY} days in a row and can hold ${MAX_FREEZES}.</p>
        </div>
      </section>

      <section class="sk-card" aria-label="Milestones">
        <h3 class="sk-h">Milestones</h3>
        <ol class="badges">
          ${MILESTONES.slice(0, 12).map((m) => html`
            <li key=${m} class=${'badge-m' + (info.longest >= m ? ' got' : '')} aria-label=${`${milestoneName(m)}${info.longest >= m ? ', reached' : ''}`}>
              <span class="bm-disc"><span>${m}</span></span><small>${m === 7 ? '1 week' : m === 14 ? '2 weeks' : m === 30 ? '1 month' : m === 365 ? '1 year' : `${m} days`}</small>
            </li>`)}
        </ol>
      </section>

      <section class="sk-card" aria-label="Streak settings">
        <h3 class="sk-h">A day counts after</h3>
        <${Segmented} label="A day counts toward your streak after" size="full" value=${minutes}
          onChange=${(v) => { setSettings({ goals: { streakMinutes: v } }); refreshReminders(); }}
          options=${[1, 5, 10, 15].map((v) => ({ value: v, label: `${v} min` }))} />
        <${ReminderRow} />
      </section>
    </${Sheet}>`;
}

// ---- the celebration --------------------------------------------------------------------------------

function headline(ev) {
  if (ev.milestone) return { big: `${milestoneName(ev.milestone)}!`, small: `${ev.streak} days of reading in a row.` };
  if (ev.first) return { big: 'Day one!', small: 'A new streak begins. Read tomorrow to make it two.' };
  if (ev.best) return { big: 'Your longest streak yet!', small: 'Every day you read, it grows.' };
  if (ev.streak === 2) return { big: 'Two days in a row!', small: 'Come back tomorrow to keep it going.' };
  const lines = ['You’re on fire!', 'Another day, another chapter.', 'Keep the pages turning.', 'The habit is forming.'];
  return { big: lines[ev.streak % lines.length], small: 'Come back tomorrow to keep it going.' };
}

// Confetti for milestones: each piece's place, colour, size, fall time, drift and spin (steady, not random per show).
const CONFETTI_COLORS = ['#FFB13D', '#FF6A2B', '#6E7BFF', '#7CCBF5', '#E7BF6F', '#FF5A36', '#B4BBFF'];
const CONFETTI = Array.from({ length: 30 }, (_, i) => {
  const r = (n) => (Math.sin((i + 1) * n) + 1) / 2;
  return `--l:${(i * 3.3 + r(7) * 3).toFixed(1)}%;--c:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]};--w:${6 + Math.round(r(17) * 5)}px;`
    + `--d:${(2.4 + r(3) * 1.6).toFixed(2)}s;--dl:${(r(5) * 0.9).toFixed(2)}s;--x:${Math.round((r(11) - 0.5) * 160)}px;--r:${Math.round(360 + r(13) * 540)}deg`;
});

let celebrating = false;
export async function showCelebration(ev) {
  if (celebrating) return;
  ev = ev || await celebrationDue();
  if (!ev || state.settings.streak.shown === dayKey()) return;
  celebrating = true;
  markCelebrated();
  pushOverlay((close) => html`<${Celebration} ev=${ev} close=${close} />`, { onClose: () => { celebrating = false; } });
}

function Celebration({ ev, close }) {
  const [n, setN] = useState(Math.max(0, ev.streak - 1));
  const ref = useRef(null);
  const s = useStore();
  const h = headline(ev);
  const askReminder = isNativeApp && !s.settings.streak.reminder && !s.settings.streak.asked;
  useEffect(() => {
    const t = setTimeout(() => setN(ev.streak), 650);
    navigator.vibrate?.([18, 60, 28]);
    ref.current?.querySelector('[data-autofocus]')?.focus({ preventScroll: true });
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(t); document.removeEventListener('keydown', onKey, true); };
  }, []);
  const remind = async () => {
    const r = await requestNotifications();
    setSettings({ streak: { reminder: true, asked: true } });
    refreshReminders();
    if (r?.granted) toast(`Folio will remind you at ${fmtTime(s.settings.streak.reminderTime)} if you haven’t read yet`, { kind: 'ok' });
    else toast(NO_NOTIFY, { kind: 'error', duration: 8000 });
    close();
  };
  return html`
    <div class=${'overlay celebrate' + (ev.milestone ? ' is-milestone' : '')} ref=${ref} role="dialog" aria-modal="true" aria-label=${`${ev.streak}-day streak`}>
      <div class="cel-bg" aria-hidden="true"></div>
      ${ev.milestone || ev.first ? html`<div class="confetti" aria-hidden="true">${CONFETTI.map((c, i) => html`<i key=${i} style=${c}></i>`)}</div>` : null}
      <div class="cel-body">
        <div class="cel-flame">
          <span class="cel-halo" aria-hidden="true"></span>
          <${Flame} state="lit" size=${150} />
        </div>
        <p class="cel-num" aria-live="polite"><span key=${n} class="cel-digits">${n}</span></p>
        <p class="cel-unit">day streak</p>
        <h2 class="cel-big">${h.big}</h2>
        <p class="cel-small">${h.small}</p>
        ${ev.week ? html`<div class="cel-week"><${WeekRow} week=${ev.week} animateToday=${true} /></div>` : null}
        ${ev.freezeEarned ? html`
          <div class="cel-gift">
            <span class="cel-gift-ice"><${Icon} name="snowflake" /></span>
            <p><strong>You earned a streak freeze.</strong> If you miss a day, it keeps your streak going.</p>
          </div>` : null}
        <div class="cel-actions">
          <button class="btn btn-primary btn-lg cel-go" type="button" data-autofocus onClick=${close}>Continue</button>
          ${askReminder ? html`<button class="btn btn-lg btn-quiet cel-remind" type="button" onClick=${remind}><${Icon} name="bell" /><span>Remind me so I don’t lose it</span></button>` : null}
        </div>
      </div>
    </div>`;
}

// ---- news: a freeze used, a streak ended -----------------------------------------------------------------

export function showStreakNews(ev) {
  if (!ev) return;
  pushOverlay((close) => html`
    <${Sheet} title=${ev.type === 'saved' ? 'Your streak is safe' : 'Your streak ended'} variant="center" size="sm" onClose=${close} cls="news-sheet"
      footer=${html`<button class="btn btn-primary" type="button" data-autofocus onClick=${close}>${ev.type === 'saved' ? 'Keep reading' : 'Start a new streak'}</button>`}>
      <div class=${'news news-' + ev.type}>
        ${ev.type === 'saved' ? html`<span class="news-ice"><${Icon} name="snowflake" /></span>` : html`<${Flame} state="off" size=${64} />`}
        ${ev.type === 'saved'
          ? html`<p>${ev.used > 1 ? `${ev.used} streak freezes` : 'A streak freeze'} covered the ${ev.used > 1 ? `${ev.used} days` : 'day'} you missed, so your <strong>${ev.streak}-day streak</strong> carries on. Read today to keep it growing.</p>`
          : html`<p>Your <strong>${ev.streak}-day streak</strong> ended. Every reader misses a day. Read for ${streakMinutes()} minutes today to start a new one.</p>`}
      </div>
    </${Sheet}>`);
}

// ---- the banner while reading, and wiring it all to the app ------------------------------------------

/** Mounted once in the app: shows the right streak moment for where you are. */
export function StreakHost({ reading }) {
  const [banner, setBanner] = useState(null);
  const readingRef = useRef(reading);
  readingRef.current = reading;
  useEffect(() => {
    showStreakNews(takeStreakNews());
    let timer = 0;
    const off = onStreakEvent((ev) => {
      if (ev.type === 'saved' || ev.type === 'lost') { showStreakNews(takeStreakNews()); return; }
      if (ev.type === 'extended') {
        if (readingRef.current) { setBanner(ev); clearTimeout(timer); timer = setTimeout(() => setBanner(null), 5200); } else showCelebration(ev);
      } else if (ev.type === 'goal') {
        if (readingRef.current) { setBanner((b) => b || ev); clearTimeout(timer); timer = setTimeout(() => setBanner(null), 4200); } else toast(`Daily goal reached: ${ev.minutes} minutes`, { kind: 'ok' });
      }
    });
    return () => { off(); clearTimeout(timer); };
  }, []);
  // leaving the reader (or opening the app) shows the full celebration once a day
  useEffect(() => {
    if (reading) return undefined;
    const t = setTimeout(() => showCelebration(peekPendingCelebration()), 450);
    return () => clearTimeout(t);
  }, [reading]);
  if (!banner || !reading) return null;
  return html`
    <div class=${'streak-banner sb-' + banner.type} role="status">
      ${banner.type === 'extended' ? html`<${Flame} state="lit" size=${30} />` : html`<${Icon} name="target" />`}
      <span>${banner.type === 'extended'
        ? html`<strong>${banner.streak}-day streak!</strong> ${banner.milestone ? milestoneName(banner.milestone) : banner.first ? 'Day one' : 'Extended'}`
        : html`<strong>Daily goal reached</strong> ${banner.minutes} minutes`}</span>
    </div>`;
}
