// Stats: today's reading against the daily goal, streaks, the yearly goal,
// a reading calendar, and a range section (totals, minutes per day, top books).

import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, getDays, setSettings, state } from '../store.js';
import { aggregate } from '../stats.js';
import { Cover } from './books.js';
import { openBook, go } from './app.js';
import { Segmented, Sheet, pushOverlay } from './overlay.js';
import { StreakPill, Star, Ring, WeekRow, openStreak, useStreak } from './streak.js';
import { milestoneName, daysStreak } from '../streak.js';
import { dayKey, addDays, parseDay, fmtDuration, plural, clamp } from '../util.js';
import { t, tn, tc, getLang, dateFmt, numFmt } from '../i18n.js';

// Dates and numbers in the interface language. Arabic has no short weekday or month names,
// so its charts use the one-letter weekdays (as Arabic calendars do) and whole month names.
const nf = () => numFmt();
const isAr = () => getLang() === 'ar';
const weekdayTick = (d) => (isAr() ? dateFmt({ weekday: 'narrow' }).format(d) : dateFmt({ weekday: 'short' }).format(d).slice(0, 3));
const monthTick = (d) => (isAr() ? dateFmt({ month: 'long' }).format(d) : dateFmt({ month: 'short' }).format(d).slice(0, 3));
const dayTitle = (d) => dateFmt({ weekday: 'short', month: 'short', day: 'numeric' }).format(d);
const monthYear = (d) => dateFmt({ month: 'long', year: 'numeric' }).format(d);
const minLabel = (n) => t('{n} min', { n });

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

function BarChart({ data, goal, label, colLabel, height = 190 }) {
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
  // x labels that would run into the one before are left out (long month names, narrow phones)
  let lastEnd = -Infinity;
  const shown = data.map((d, i) => {
    if (!d.tick) return false;
    const cx = m.l + band * i + band / 2;
    const half = (String(d.tick).length * 6.4 + 6) / 2;
    if (cx - half < lastEnd) return false;
    lastEnd = cx + half;
    return true;
  });
  const show = (d, i, el) => {
    const x = m.l + band * i + band / 2;
    setTip({ x, y: y(d.value), d });
    el?.setAttribute?.('data-on', '1');
  };
  return html`
    <div class="chart" ref=${ref}>
      ${width ? html`
        <svg class="chart-svg" width=${width} height=${height} role="img" aria-label=${label}>
          ${ticks.map((tv) => html`
            <g key=${tv}>
              <line class="grid" x1=${m.l} x2=${width - m.r} y1=${y(tv)} y2=${y(tv)} />
              <text class="tick" x=${m.l - 6} y=${y(tv) + 4} text-anchor="end">${nf().format(tv)}</text>
            </g>`)}
          ${data.map((d, i) => {
            const x = m.l + band * i + (band - bw) / 2;
            return html`
              <g key=${d.key} class=${'bar-g' + (tip?.d.key === d.key ? ' on' : '') + (d.today ? ' today' : '')}>
                <path class="bar" d=${bar(x, d.value)} />
                <rect class="hit" x=${m.l + band * i} y=${m.t} width=${band} height=${ph} tabindex="0"
                  aria-label=${`${d.title}: ${d.display ?? minLabel(d.value)}`}
                  onPointerEnter=${() => show(d, i)} onFocus=${() => show(d, i)}
                  onPointerLeave=${() => setTip(null)} onBlur=${() => setTip(null)} />
                ${shown[i] ? html`<text class="tick tick-x" x=${m.l + band * i + band / 2} y=${height - 8} text-anchor="middle">${d.tick}</text>` : null}
              </g>`;
          })}
          ${goal ? html`
            <g class="goal">
              <line x1=${m.l} x2=${width - m.r} y1=${y(goal)} y2=${y(goal)} />
              <text x=${width - m.r} y=${y(goal) - 5} text-anchor="end">${t('Goal {value}', { value: minLabel(goal) })}</text>
            </g>` : null}
        </svg>` : null}
      ${tip ? html`
        <div class="chart-tip" style=${`left:${clamp(tip.x, 60, width - 60)}px;top:${Math.max(0, tip.y - 8)}px`}>
          <strong>${tip.d.display ?? minLabel(tip.d.value)}</strong><span>${tip.d.title}</span>
        </div>` : null}
    </div>
    <details class="chart-table">
      <summary>${t('Show as a table')}</summary>
      <table>
        <thead><tr><th scope="col">${colLabel || t('Day')}</th><th scope="col">${t('Reading')}</th></tr></thead>
        <tbody>${data.map((d) => html`<tr key=${d.key}><td>${d.title}</td><td>${d.display ?? minLabel(d.value)}</td></tr>`)}</tbody>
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
      if (d.getDate() === 1) months.push({ c, label: monthTick(d) });
    }
  }
  const step = size + gap;
  const h = 18 + 7 * step;
  return html`
    <div class="heat" ref=${ref}>
      ${width ? html`
        <svg width=${labelW + cols * step} height=${h} role="img"
          aria-label=${t('Reading calendar for the last {weeks}: you read on {days}.', { weeks: plural(cols, 'week', { object: true }), days: plural(readDays, 'day', { object: true }) })}>
          ${months.map((mo) => html`<text key=${mo.c} class="tick" x=${labelW + mo.c * step} y="11">${mo.label}</text>`)}
          ${[0, 2, 4].map((r) => html`<text key=${r} class="tick" x="0" y=${18 + r * step + size - 2}>${weekdayTick(addDays(start, r))}</text>`)}
          ${cells.map((cl) => html`
            <rect key=${cl.key} class=${'cell lv' + cl.lv + (cl.key === dayKey(today) ? ' is-today' : '') + (!cl.lv && frozen.has(cl.key) ? ' is-frozen' : '')}
              x=${labelW + cl.c * step} y=${18 + cl.r * step} width=${size} height=${size} rx="3"
              onPointerEnter=${() => setTip({ x: labelW + cl.c * step + size / 2, y: 18 + cl.r * step, cl })}
              onPointerLeave=${() => setTip(null)} />`)}
        </svg>` : null}
      ${tip ? html`<div class="chart-tip" style=${`left:${clamp(tip.x, 70, width - 70)}px;top:${tip.y - 6}px`}>
          <strong>${tip.cl.ms ? fmtDuration(tip.cl.ms) : t(frozen.has(tip.cl.key) ? 'Streak freeze' : 'No reading')}</strong><span>${dayTitle(tip.cl.d)}</span></div>` : null}
      <div class="heat-legend" aria-hidden="true">
        <span>${tc('legend', 'Less')}</span>${[0, 1, 2, 3, 4].map((l) => html`<i key=${l} class=${'cell-key lv' + l}></i>`)}<span>${tc('legend', 'More')}</span>
        <span class="heat-note">${t('Darkest means at least twice your daily goal')}</span>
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
    <${Sheet} title=${t('Reading goals')} size="sm" onClose=${close}
      footer=${html`<button class="btn" type="button" onClick=${close}>${t('Cancel')}</button><button class="btn btn-primary" type="button" onClick=${save}>${t('Save goals')}</button>`}>
      <div class="goal-edit">
        <div class="stepper-row">
          <span>${t('Minutes a day')}</span>
          <div class="stepper">
            <button class="icon-btn sm" type="button" aria-label=${t('Fewer minutes')} onClick=${() => setDaily(clamp(daily - 5, 5, 300))}><${Icon} name="minus" /></button>
            <output>${daily}</output>
            <button class="icon-btn sm" type="button" aria-label=${t('More minutes')} onClick=${() => setDaily(clamp(daily + 5, 5, 300))}><${Icon} name="plus" /></button>
          </div>
        </div>
        <div class="stepper-row">
          <span>${t('Books this year')}</span>
          <div class="stepper">
            <button class="icon-btn sm" type="button" aria-label=${t('Fewer books')} onClick=${() => setYearly(clamp(yearly - 1, 1, 365))}><${Icon} name="minus" /></button>
            <output>${yearly}</output>
            <button class="icon-btn sm" type="button" aria-label=${t('More books')} onClick=${() => setYearly(clamp(yearly + 1, 1, 365))}><${Icon} name="plus" /></button>
          </div>
        </div>
        <p class="disp-hint">${t('Your streak counts a day once you read for {time}. Change it from the streak star.', { time: plural(state.settings.goals.streakMinutes || 5, 'minute', { object: true }) })}</p>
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
  const dnfThisYear = books.filter((b) => b.status === 'dnf' && b.dnfAt && new Date(b.dnfAt).getFullYear() === year).length;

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
  const vsText = range === 'week' ? '{change} vs the 7 days before' : range === 'month' ? '{change} vs the 30 days before' : '{change} vs the year before';
  // the change stays left to right ("+12%") inside Arabic text
  const change = delta === null ? '' : `\u2066${delta >= 0 ? '+' : '−'}${Math.abs(delta)}%\u2069`;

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
      chart.push({ key: `${d.getFullYear()}-${d.getMonth()}`, value: mins(ms), display: fmtDuration(ms), title: monthYear(d), tick: monthTick(d) });
    }
  } else {
    chart = [];
    for (let i = spanDays - 1; i >= 0; i--) {
      const d = addDays(today, -i);
      const k = dayKey(d);
      const ms = byDay.get(k)?.ms || 0;
      const tick = range === 'week' ? weekdayTick(d) : (d.getDate() === 1 || i % 5 === 0 ? String(d.getDate()) : '');
      chart.push({ key: k, value: mins(ms), display: fmtDuration(ms), title: dayTitle(d), tick, today: i === 0 });
    }
  }
  const top = Object.entries(cur.perBook).map(([id, ms]) => ({ book: s.books.get(id), ms })).filter((x) => x.book && x.ms >= 60000)
    .sort((a, b) => b.ms - a.ms).slice(0, 5);
  const topMax = top[0]?.ms || 1;
  const anyReading = days && [...byDay.values()].some((d) => d.ms > 0);
  const todayMin = mins(todayMs);
  const goalMinutes = plural(goal, 'minute', { object: true });
  const chartTitle = t(range === 'year' ? 'Time read per month' : 'Minutes read per day');

  return html`
    <div class="view stats">
      <div class="band">
      <header class="page-head">
        <div class="page-titles">
          <h1 class="page-title">${t('Stats')}</h1>
          <p class="page-sub">${t(anyReading ? 'Time is counted while a book is open and you’re reading.' : 'Your reading time, streaks and goals.')}</p>
        </div>
        <div class="page-actions"><${StreakPill} /><button class="btn" type="button" onClick=${openGoals}><${Icon} name="target" /><span>${t('Goals')}</span></button></div>
      </header>
      </div>

      <div class="stats-top">
        <section class="card-panel ring-card" aria-label=${t('Today')}>
          <${Ring} value=${todayMin} max=${goal} size=${200} stroke=${15} cls="ring-xl"
            label=${t('Today: {done} of {goal}', { done: todayMin, goal: goalMinutes })}>
            <span class="eyebrow">${t('Today')}</span>
            <strong class="ring-num">${todayMin}</strong>
            <span class="ring-of">${t('of {goal}', { goal: goalMinutes })}</span>
          </${Ring}>
          <p class="card-note ring-note">${todayMin >= goal
            ? html`<strong>${t('Daily goal reached.')}</strong> ${t('{time} today.', { time: fmtDuration(todayMs, { object: true }) })}`
            : t('{left} min to your {goal}-minute goal.', { left: goal - todayMin, goal, leftT: plural(goal - todayMin, 'minute'), goalT: plural(goal, 'minute') })}</p>
        </section>

        <section class="card-panel streak-panel" aria-label=${t('Reading streak')}>
          ${streak ? html`
            <button class="sp-main" type="button" onClick=${openStreak} aria-label=${t('{streak}. Open streak details.', { streak: daysStreak(streak.current) })}>
              <${Star} state=${streak.current ? 'lit' : 'off'} size=${58} cls=${streak.todayDone ? 'shine' : ''} />
              <span class="sp-count"><strong>${streak.current}</strong><span>${t('day streak')}</span></span>
              <${Icon} name="chevron-right" class="icon-dir" />
            </button>
            <${WeekRow} week=${streak.week} />
            <dl class="sp-facts">
              <div><dt>${t('Longest')}</dt><dd>${plural(streak.longest, 'day')}</dd></div>
              <div><dt>${t('Freezes')}</dt><dd><${Icon} name="snowflake" />${streak.freezes}</dd></div>
              <div><dt>${tc('milestone', 'Next')}</dt><dd>${milestoneName(streak.next)}</dd></div>
            </dl>` : html`<p class="card-note">${t('Loading…')}</p>`}
        </section>

        <section class="card-panel year-card" aria-label=${t('{year} reading goal', { year })}>
          <p class="eyebrow">${t('{year} goal', { year })}</p>
          <p class="year-fig">${tn('{done} of {goal} finished', { done: html`<strong>${finishedThisYear.length}</strong>`, goal: plural(yearlyGoal, 'book', { object: true }) })}</p>
          <${Meter} value=${finishedThisYear.length} max=${yearlyGoal} label=${t('Books finished against your yearly goal')} />
          ${finishedThisYear.length ? html`
            <div class="finished-row">
              ${finishedThisYear.slice(0, 8).map((b) => html`<button key=${b.id} type="button" class="finished-cover" title=${b.title} onClick=${() => openBook(b.id)}><${Cover} book=${b} size="sm" /></button>`)}
              ${finishedThisYear.length > 8 ? html`<span class="more-n">+${finishedThisYear.length - 8}</span>` : null}
            </div>` : html`<p class="card-note">${t('Books you mark as finished this year show up here.')}</p>`}
          ${dnfThisYear ? html`
            <button class="link-btn year-dnf" type="button" onClick=${() => { setSettings({ libraryFilter: 'dnf' }); go('library'); }}>
              <${Icon} name="book-x" /><span>${t('Did not finish this year: {books}', { books: plural(dnfThisYear, 'book') })}</span>
            </button>` : null}
        </section>
      </div>

      <section class="card-panel" aria-label=${t('Reading calendar')}>
        <h2 class="panel-title">${t('Reading calendar')}</h2>
        ${days ? html`<${Heatmap} byDay=${byDay} goal=${goal} frozen=${streak?.frozen} />` : html`<p class="card-note">${t('Loading…')}</p>`}
      </section>

      <div class="range-row">
        <${Segmented} label=${t('Time range')} value=${range} onChange=${setRange}
          options=${[{ value: 'week', label: t('7 days') }, { value: 'month', label: t('30 days') }, { value: 'year', label: t('12 months') }]} />
      </div>

      <div class="tiles">
        <${Tile} label=${t('Time read')} value=${fmtDuration(cur.ms, { short: true })}
          delta=${delta !== null ? { dir: delta >= 0 ? 'up' : 'down', text: t(vsText, { change }) } : null} />
        <${Tile} label=${t('Pages read')} value=${nf().format(cur.pages)} />
        <${Tile} label=${t('Days with reading')} value=${t('{n} of {total}', { n: cur.active, total: spanDays })} />
        <${Tile} label=${t('Books finished')} value=${nf().format(finishedInRange)} />
      </div>

      <section class="card-panel" aria-label=${chartTitle}>
        <h2 class="panel-title">${chartTitle}</h2>
        ${days ? html`<${BarChart} key=${range} data=${chart} goal=${range === 'year' ? 0 : goal}
            label=${chartTitle} colLabel=${t(range === 'year' ? 'Month' : 'Day')} />` : null}
      </section>

      <section class="card-panel" aria-label=${t('Most read')}>
        <h2 class="panel-title">${t('Most read')}</h2>
        ${top.length ? html`
          <ul class="toplist">
            ${top.map(({ book, ms }) => html`
              <li key=${book.id}>
                <button class="top-row" type="button" onClick=${() => openBook(book.id)}>
                  <span class="top-name"><bdi>${book.title}</bdi></span>
                  <span class="top-bar"><i style=${`width:${Math.max(2, (ms / topMax) * 100)}%`}></i></span>
                  <span class="top-fig">${fmtDuration(ms, { short: true })}</span>
                </button>
              </li>`)}
          </ul>` : html`<p class="card-note">${t('Books you spend time with in this period will be ranked here.')}</p>`}
      </section>
    </div>`;
}
