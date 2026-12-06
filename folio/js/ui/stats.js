// Stats: today's reading against the daily goal, streaks, the yearly goal,
// a reading calendar, and a range section (totals, minutes per day, top books).

import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, getDays, setSettings, state } from '../store.js';
import { aggregate } from '../stats.js';
import { Cover } from './books.js';
import { openBook } from './app.js';
import { Segmented, Sheet, pushOverlay } from './overlay.js';
import { StreakPill, Flame, Ring, WeekRow, openStreak, useStreak } from './streak.js';
import { milestoneName } from '../streak.js';
import { dayKey, addDays, parseDay, fmtDuration, plural, clamp } from '../util.js';

const nf = new Intl.NumberFormat();
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short' });
const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });

const mins = (ms) => Math.round((ms || 0) / 60000);

function useWidth(ref) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return w;
}

function niceMax(v) {
  if (v <= 5) return 5;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= v) return m * mag;
  return 10 * mag;
}

// ---- charts -------------------------------------------------------------------------------

function BarChart({ data, goal, label, unit = 'min', height = 190 }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [tip, setTip] = useState(null);
  const max = niceMax(Math.max(goal || 0, ...data.map((d) => d.value), 1));
  const ticks = [0, max / 2, max];
  const m = { l: 34, r: 8, t: 14, b: 26 };
  const pw = Math.max(0, width - m.l - m.r);
  const ph = height - m.t - m.b;
  const band = data.length ? pw / data.length : 0;
  const bw = Math.max(2, Math.min(24, band - 2, band * 0.66));
  const y = (v) => m.t + ph - (v / max) * ph;
  const bar = (x, v) => {
    const h = (v / max) * ph;
    if (h <= 0) return '';
    const r = Math.min(4, bw / 2, h);
    const top = m.t + ph - h;
    return `M${x},${m.t + ph}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${m.t + ph}Z`;
  };
  const show = (d, i, el) => {
    const x = m.l + band * i + band / 2;
    setTip({ x, y: y(d.value), d });
    el?.setAttribute?.('data-on', '1');
  };
  return html`
    <div class="chart" ref=${ref}>
      ${width ? html`
        <svg class="chart-svg" width=${width} height=${height} role="img" aria-label=${label}>
          ${ticks.map((t) => html`
            <g key=${t}>
              <line class="grid" x1=${m.l} x2=${width - m.r} y1=${y(t)} y2=${y(t)} />
              <text class="tick" x=${m.l - 6} y=${y(t) + 4} text-anchor="end">${nf.format(t)}</text>
            </g>`)}
          ${data.map((d, i) => {
            const x = m.l + band * i + (band - bw) / 2;
            return html`
              <g key=${d.key} class=${'bar-g' + (tip?.d.key === d.key ? ' on' : '') + (d.today ? ' today' : '')}>
                <path class="bar" d=${bar(x, d.value)} />
                <rect class="hit" x=${m.l + band * i} y=${m.t} width=${band} height=${ph} tabindex="0"
                  aria-label=${`${d.title}: ${d.value} ${unit}`}
                  onPointerEnter=${() => show(d, i)} onFocus=${() => show(d, i)}
                  onPointerLeave=${() => setTip(null)} onBlur=${() => setTip(null)} />
                ${d.tick ? html`<text class="tick tick-x" x=${m.l + band * i + band / 2} y=${height - 8} text-anchor="middle">${d.tick}</text>` : null}
              </g>`;
          })}
          ${goal ? html`
            <g class="goal">
              <line x1=${m.l} x2=${width - m.r} y1=${y(goal)} y2=${y(goal)} />
              <text x=${width - m.r} y=${y(goal) - 5} text-anchor="end">Goal ${goal} ${unit}</text>
            </g>` : null}
        </svg>` : null}
      ${tip ? html`
        <div class="chart-tip" style=${`left:${clamp(tip.x, 60, width - 60)}px;top:${Math.max(0, tip.y - 8)}px`}>
          <strong>${tip.d.display ?? `${tip.d.value} ${unit}`}</strong><span>${tip.d.title}</span>
        </div>` : null}
    </div>
    <details class="chart-table">
      <summary>Show as a table</summary>
      <table>
        <thead><tr><th scope="col">Day</th><th scope="col">Reading</th></tr></thead>
        <tbody>${data.map((d) => html`<tr key=${d.key}><td>${d.title}</td><td>${d.display ?? `${d.value} ${unit}`}</td></tr>`)}</tbody>
      </table>
    </details>`;
}

function Heatmap({ byDay, goal, frozen = new Set() }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [tip, setTip] = useState(null);
  const labelW = 26;
  const gap = 3;
  const cols = clamp(Math.floor((width - labelW) / 16), 8, 53);
  const size = width ? Math.min(15, Math.floor((width - labelW) / cols) - gap) : 12;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dow = (today.getDay() + 6) % 7; // Monday = 0
  const start = addDays(today, -dow - (cols - 1) * 7);
  const level = (ms) => {
    const m = mins(ms);
    if (!m) return 0;
    if (m < goal / 2) return 1;
    if (m < goal) return 2;
    if (m < goal * 2) return 3;
    return 4;
  };
  const cells = [];
  const months = [];
  let readDays = 0;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < 7; r++) {
      const d = addDays(start, c * 7 + r);
      if (d > today) continue;
      const key = dayKey(d);
      const ms = byDay.get(key)?.ms || 0;
      if (ms >= 60000) readDays++;
      cells.push({ c, r, key, d, ms, lv: level(ms) });
      if (d.getDate() === 1) months.push({ c, label: monthFmt.format(d) });
    }
  }
  const step = size + gap;
  const h = 18 + 7 * step;
  return html`
    <div class="heat" ref=${ref}>
      ${width ? html`
        <svg width=${labelW + cols * step} height=${h} role="img"
          aria-label=${`Reading calendar for the last ${cols} weeks: you read on ${readDays} days.`}>
          ${months.map((mo) => html`<text key=${mo.c} class="tick" x=${labelW + mo.c * step} y="11">${mo.label}</text>`)}
          ${[0, 2, 4].map((r) => html`<text key=${r} class="tick" x="0" y=${18 + r * step + size - 2}>${weekdayFmt.format(addDays(start, r)).slice(0, 3)}</text>`)}
          ${cells.map((cl) => html`
            <rect key=${cl.key} class=${'cell lv' + cl.lv + (cl.key === dayKey(today) ? ' is-today' : '') + (!cl.lv && frozen.has(cl.key) ? ' is-frozen' : '')}
              x=${labelW + cl.c * step} y=${18 + cl.r * step} width=${size} height=${size} rx="3"
              onPointerEnter=${() => setTip({ x: labelW + cl.c * step + size / 2, y: 18 + cl.r * step, cl })}
              onPointerLeave=${() => setTip(null)} />`)}
        </svg>` : null}
      ${tip ? html`<div class="chart-tip" style=${`left:${clamp(tip.x, 70, width - 70)}px;top:${tip.y - 6}px`}>
          <strong>${tip.cl.ms ? fmtDuration(tip.cl.ms) : frozen.has(tip.cl.key) ? 'Streak freeze' : 'No reading'}</strong><span>${dayFmt.format(tip.cl.d)}</span></div>` : null}
      <div class="heat-legend" aria-hidden="true">
        <span>Less</span>${[0, 1, 2, 3, 4].map((l) => html`<i key=${l} class=${'cell-key lv' + l}></i>`)}<span>More</span>
        <span class="heat-note">Darkest means at least twice your daily goal</span>
      </div>
    </div>`;
}

function Meter({ value, max, label }) {
  const pct = max ? clamp((value / max) * 100, 0, 100) : 0;
  return html`<div class="meter" role="meter" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} aria-label=${label}><i style=${`width:${pct}%`}></i></div>`;
}

function Tile({ label, value, delta }) {
  return html`
    <div class="tile">
      <p class="tile-label">${label}</p>
      <p class="tile-value">${value}</p>
      ${delta ? html`<p class=${'tile-delta ' + delta.dir}>${delta.text}</p>` : null}
    </div>`;
}

// ---- goals ---------------------------------------------------------------------------------

export function openGoals() {
  pushOverlay((close) => html`<${GoalsSheet} close=${close} />`);
}

function GoalsSheet({ close }) {
  const g = state.settings.goals;
  const [daily, setDaily] = useState(g.dailyMinutes);
  const [yearly, setYearly] = useState(g.yearlyBooks);
  const save = () => { setSettings({ goals: { dailyMinutes: daily, yearlyBooks: yearly } }); close(); };
  return html`
    <${Sheet} title="Reading goals" size="sm" onClose=${close}
      footer=${html`<button class="btn" type="button" onClick=${close}>Cancel</button><button class="btn btn-primary" type="button" onClick=${save}>Save goals</button>`}>
      <div class="goal-edit">
        <div class="stepper-row">
          <span>Minutes a day</span>
          <div class="stepper">
            <button class="icon-btn sm" type="button" aria-label="Fewer minutes" onClick=${() => setDaily(clamp(daily - 5, 5, 300))}><${Icon} name="minus" /></button>
            <output>${daily}</output>
            <button class="icon-btn sm" type="button" aria-label="More minutes" onClick=${() => setDaily(clamp(daily + 5, 5, 300))}><${Icon} name="plus" /></button>
          </div>
        </div>
        <div class="stepper-row">
          <span>Books this year</span>
          <div class="stepper">
            <button class="icon-btn sm" type="button" aria-label="Fewer books" onClick=${() => setYearly(clamp(yearly - 1, 1, 365))}><${Icon} name="minus" /></button>
            <output>${yearly}</output>
            <button class="icon-btn sm" type="button" aria-label="More books" onClick=${() => setYearly(clamp(yearly + 1, 1, 365))}><${Icon} name="plus" /></button>
          </div>
        </div>
        <p class="disp-hint">Your streak counts a day once you read for ${state.settings.goals.streakMinutes || 5} minutes. Change it from the streak flame.</p>
      </div>
    </${Sheet}>`;
}

// ---- view ---------------------------------------------------------------------------------------

export function Stats() {
  const s = useStore();
  const [days, setDays] = useState(null);
  const [range, setRange] = useState('week');
  useEffect(() => {
    let alive = true;
    getDays().then((d) => { if (alive) setDays(d); }).catch(() => { if (alive) setDays([]); });
    return () => { alive = false; };
  }, [s.statsRev]);

  const goal = s.settings.goals.dailyMinutes;
  const yearlyGoal = s.settings.goals.yearlyBooks;
  const byDay = aggregate(days || []);
  const todayKey = dayKey();
  const todayMs = byDay.get(todayKey)?.ms || 0;
  const streak = useStreak();
  const year = new Date().getFullYear();
  const books = [...s.books.values()];
  const finishedThisYear = books.filter((b) => b.status === 'finished' && b.finishedAt && new Date(b.finishedAt).getFullYear() === year)
    .sort((a, b) => b.finishedAt - a.finishedAt);

  // range section
  const today = parseDay(todayKey);
  const spanDays = range === 'week' ? 7 : range === 'month' ? 30 : 365;
  const from = addDays(today, -(spanDays - 1));
  const prevFrom = addDays(from, -spanDays);
  const sumRange = (a, b) => {
    let ms = 0; let pages = 0; let active = 0;
    const perBook = {};
    for (let d = new Date(a); d <= b; d = addDays(d, 1)) {
      const rec = byDay.get(dayKey(d));
      if (!rec) continue;
      ms += rec.ms; pages += rec.pages;
      if (rec.ms >= 60000) active++;
      for (const [id, v] of Object.entries(rec.books)) perBook[id] = (perBook[id] || 0) + v.ms;
    }
    return { ms, pages, active, perBook };
  };
  const cur = sumRange(from, today);
  const prev = sumRange(prevFrom, addDays(from, -1));
  const finishedInRange = books.filter((b) => b.status === 'finished' && b.finishedAt >= from.getTime()).length;
  const delta = prev.ms > 0 ? Math.round(((cur.ms - prev.ms) / prev.ms) * 100) : null;
  const rangeName = range === 'week' ? 'the 7 days before' : range === 'month' ? 'the 30 days before' : 'the year before';

  let chart;
  if (range === 'year') {
    chart = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
      let ms = 0;
      for (const [k, rec] of byDay) {
        const dd = parseDay(k);
        if (dd.getFullYear() === d.getFullYear() && dd.getMonth() === d.getMonth()) ms += rec.ms;
      }
      chart.push({ key: `${d.getFullYear()}-${d.getMonth()}`, value: mins(ms), display: fmtDuration(ms), title: monthYearFmt.format(d), tick: monthFmt.format(d).slice(0, 3) });
    }
  } else {
    chart = [];
    for (let i = spanDays - 1; i >= 0; i--) {
      const d = addDays(today, -i);
      const k = dayKey(d);
      const ms = byDay.get(k)?.ms || 0;
      const tick = range === 'week' ? weekdayFmt.format(d) : (d.getDate() === 1 || i % 5 === 0 ? String(d.getDate()) : '');
      chart.push({ key: k, value: mins(ms), display: fmtDuration(ms), title: dayFmt.format(d), tick, today: i === 0 });
    }
  }
  const top = Object.entries(cur.perBook).map(([id, ms]) => ({ book: s.books.get(id), ms })).filter((x) => x.book && x.ms >= 60000)
    .sort((a, b) => b.ms - a.ms).slice(0, 5);
  const topMax = top[0]?.ms || 1;
  const anyReading = days && [...byDay.values()].some((d) => d.ms > 0);

  return html`
    <div class="view stats">
      <div class="band">
      <header class="page-head">
        <div class="page-titles">
          <h1 class="page-title">Stats</h1>
          <p class="page-sub">${anyReading ? 'Time is counted while a book is open and you’re reading.' : 'Your reading time, streaks and goals.'}</p>
        </div>
        <div class="page-actions"><${StreakPill} /><button class="btn" type="button" onClick=${openGoals}><${Icon} name="target" /><span>Goals</span></button></div>
      </header>
      </div>

      <div class="stats-top">
        <section class="card-panel ring-card" aria-label="Today">
          <${Ring} value=${mins(todayMs)} max=${goal} size=${200} stroke=${15} cls="ring-xl"
            label=${`Today: ${mins(todayMs)} of ${goal} minutes`}>
            <span class="eyebrow">Today</span>
            <strong class="ring-num">${mins(todayMs)}</strong>
            <span class="ring-of">of ${goal} minutes</span>
          </${Ring}>
          <p class="card-note ring-note">${mins(todayMs) >= goal ? html`<strong>Daily goal reached.</strong> ${fmtDuration(todayMs)} today.` : `${goal - mins(todayMs)} min to your ${goal}-minute goal.`}</p>
        </section>

        <section class="card-panel streak-panel" aria-label="Reading streak">
          ${streak ? html`
            <button class="sp-main" type="button" onClick=${openStreak} aria-label=${`${plural(streak.current, 'day')} reading streak. Open streak details.`}>
              <${Flame} state=${streak.todayDone ? 'lit' : 'off'} size=${58} />
              <span class="sp-count"><strong>${streak.current}</strong><span>day streak</span></span>
              <${Icon} name="chevron-right" />
            </button>
            <${WeekRow} week=${streak.week} />
            <dl class="sp-facts">
              <div><dt>Longest</dt><dd>${plural(streak.longest, 'day')}</dd></div>
              <div><dt>Freezes</dt><dd><${Icon} name="snowflake" />${streak.freezes}</dd></div>
              <div><dt>Next</dt><dd>${milestoneName(streak.next)}</dd></div>
            </dl>` : html`<p class="card-note">Loading…</p>`}
        </section>

        <section class="card-panel year-card" aria-label=${`${year} reading goal`}>
          <p class="eyebrow">${year} goal</p>
          <p class="year-fig"><strong>${finishedThisYear.length}</strong> of ${plural(yearlyGoal, 'book')} finished</p>
          <${Meter} value=${finishedThisYear.length} max=${yearlyGoal} label="Books finished against your yearly goal" />
          ${finishedThisYear.length ? html`
            <div class="finished-row">
              ${finishedThisYear.slice(0, 8).map((b) => html`<button key=${b.id} type="button" class="finished-cover" title=${b.title} onClick=${() => openBook(b.id)}><${Cover} book=${b} size="sm" /></button>`)}
              ${finishedThisYear.length > 8 ? html`<span class="more-n">+${finishedThisYear.length - 8}</span>` : null}
            </div>` : html`<p class="card-note">Books you mark as finished this year show up here.</p>`}
        </section>
      </div>

      <section class="card-panel" aria-label="Reading calendar">
        <h2 class="panel-title">Reading calendar</h2>
        ${days ? html`<${Heatmap} byDay=${byDay} goal=${goal} frozen=${streak?.frozen} />` : html`<p class="card-note">Loading…</p>`}
      </section>

      <div class="range-row">
        <${Segmented} label="Time range" value=${range} onChange=${setRange}
          options=${[{ value: 'week', label: '7 days' }, { value: 'month', label: '30 days' }, { value: 'year', label: '12 months' }]} />
      </div>

      <div class="tiles">
        <${Tile} label="Time read" value=${fmtDuration(cur.ms, { short: true })}
          delta=${delta !== null ? { dir: delta >= 0 ? 'up' : 'down', text: `${delta >= 0 ? '+' : '−'}${Math.abs(delta)}% vs ${rangeName}` } : null} />
        <${Tile} label="Pages read" value=${nf.format(cur.pages)} />
        <${Tile} label="Days with reading" value=${`${cur.active} of ${spanDays}`} />
        <${Tile} label="Books finished" value=${nf.format(finishedInRange)} />
      </div>

      <section class="card-panel" aria-label=${range === 'year' ? 'Time read per month' : 'Minutes read per day'}>
        <h2 class="panel-title">${range === 'year' ? 'Time read per month' : 'Minutes read per day'}</h2>
        ${days ? html`<${BarChart} key=${range} data=${chart} goal=${range === 'year' ? 0 : goal}
            label=${range === 'year' ? 'Time read per month' : 'Minutes read per day'} unit="min" />` : null}
      </section>

      <section class="card-panel" aria-label="Most read">
        <h2 class="panel-title">Most read</h2>
        ${top.length ? html`
          <ul class="toplist">
            ${top.map(({ book, ms }) => html`
              <li key=${book.id}>
                <button class="top-row" type="button" onClick=${() => openBook(book.id)}>
                  <span class="top-name">${book.title}</span>
                  <span class="top-bar"><i style=${`width:${Math.max(2, (ms / topMax) * 100)}%`}></i></span>
                  <span class="top-fig">${fmtDuration(ms, { short: true })}</span>
                </button>
              </li>`)}
          </ul>` : html`<p class="card-note">Books you spend time with in this period will be ranked here.</p>`}
      </section>
    </div>`;
}
