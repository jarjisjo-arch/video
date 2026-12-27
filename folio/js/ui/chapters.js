// Chapters and chosen pages prepared to listen to (reader/chapters.js), on the screen: the sheet in the reader (what to
// prepare: a chapter, so many pages, or from one page to another; and what there is), and the part of Settings that says when chapters are prepared and what they take up.

import { html, useState, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { Sheet, toast, confirmDialog, pushOverlay, Segmented, Switch } from './overlay.js';
import { t, plural } from '../i18n.js';
import { fmtBytes, fmtDuration } from '../util.js';
import { batteryState, openAppSettings } from '../native.js';
import {
  chaptersSupported, chaptersState, onChapters, refreshChapters, planningNow, chapterOf, bookKey, fitsNow, voicesKey,
  chapterMode, setChapterMode, stopChapters, removeChapter, prepareMs, listenMinutes, listenBytes, CHARS_A_PAGE, PLAN_VERSION,
  piecesOf, coverOf, choiceOf, setChoice, setOnlyChosen, orderOf, orderKey, removeOrder, wasHeard,
} from '../reader/chapters.js';

/** What the phone has prepared and is doing, kept up to date: { info, list }, or null before the first look. */
export function useChapters() {
  const [, bump] = useState(0);
  useEffect(() => {
    const off = onChapters(() => bump((x) => x + 1));
    refreshChapters();
    return off;
  }, []);
  return chaptersState();
}

const failed = () => toast(t('That didn’t work. Try again.'), { kind: 'error' });
const about = (ms) => fmtDuration(Math.max(60000, ms));

/** What the phone is doing for the chapter it works on, and how long it will still take: "Making the voice · about 12 min left". */
function doing(now) {
  if (now.wait === 'heat') return t('Waiting for the phone to cool down');
  const left = now.leftMs > 0 ? ` · ${t('about {time} left', { time: about(now.leftMs) })}` : '';
  return t(now.phase === 'speakers' ? 'Working out who speaks' : 'Making the voice') + left;
}

// ---- one chapter -------------------------------------------------------------------------------------------------

/** What to say about a chapter: { state, line, part (0 to 1, while it is worked on) }. key: the voices of now. */
export function chapterView(bookId, span, ns, key = null) {
  const s = chaptersState();
  const c = chapterOf(bookId, span.key);
  const p = planningNow();
  if (p && p.book === bookKey(bookId) && p.key === span.key) {
    return { state: 'planning', line: t('Reading the text: page {page} of {pages}', { page: p.page - p.from + 1, pages: p.to - p.from + 1 }) };
  }
  if (!c) return { state: 'none', line: '' };
  const now = s.info.now;
  if (c.state === 'working' && now) return { state: 'working', line: doing(now), part: now.part || 0, auto: now.auto };
  if (c.version !== PLAN_VERSION) return { state: 'old', line: t('Made by an older Bookden, which knew less well who speaks') };
  if (c.state === 'failed') return { state: 'failed', line: t('It couldn’t be prepared.') };
  if (c.state === 'waiting') {
    return {
      state: 'waiting', line: t({
        charging: 'Waiting until the phone charges', battery: 'Waiting: the battery is low', snooze: 'Stopped for now', tap: 'Not prepared yet',
        ai: 'Waiting for the AI that works out who speaks to download',
      }[c.why] || 'Next in line'),
    };
  }
  if (!fitsNow(c, ns) || (key && c.voicesKey !== key)) return { state: 'old', line: t('The voices have changed since') };
  if (c.state === 'partial') return { state: 'partial', line: t('Partly prepared') };
  return readyView(c.audioMs, c.bytes);
}

/** "Pages 40–60", as chosen. */
export const pagesName = (from, to) => (from === to ? t('Page {page}', { page: from }) : t('Pages {from}–{to}', { from, to }));

/**
 * What to say about pages the reader chose (o: { from, to, none }): as chapterView, for all the pieces they are made of
 * together. { state: 'none' } when nothing is prepared of them. left: only what is still to be heard counts (the sound of
 * what was heard goes after a while).
 */
export function orderView(bookId, spans, o, ns, key = null, { model = false, left = false } = {}) {
  const p = planningNow();
  if (p && p.book === bookKey(bookId) && p.key === orderKey(o)) return chapterView(bookId, { key: p.key }, ns, key);
  const pages = (c) => c.to - c.from + 1;
  const pieces = piecesOf(spans, o.from, o.to).filter((c) => !o.none?.includes(c.key)).map((c) => {
    const has = coverOf(bookId, c, ns, key);
    return { ...c, has, view: has ? chapterView(bookId, { key: has.chapter }, ns, key) : { state: 'none', line: '' } };
  }).filter((c) => c.has || !left || !wasHeard(bookId, c.key));
  const some = (state) => pieces.find((c) => c.view.state === state);
  if (!pieces.some((c) => c.has)) return { state: 'none', line: '' };
  const busy = some('working');
  if (busy) {
    // how far all of them are, and how long what comes after this piece takes too
    const now = chaptersState().info.now;
    const all = pieces.reduce((n, c) => n + pages(c), 0);
    const done = pieces.reduce((n, c) => n + pages(c) * (c.view.state === 'ready' ? 1 : c === busy ? now.part || 0 : 0), 0);
    const later = pieces.filter((c) => c.view.state === 'waiting').reduce((n, c) => n + prepareMs(c.has.chars || pages(c) * CHARS_A_PAGE, { model }), 0);
    return { state: 'working', line: doing({ ...now, leftMs: now.leftMs > 0 ? now.leftMs + later : 0 }), part: done / all, auto: now.auto };
  }
  for (const state of ['failed', 'waiting', 'old']) if (some(state)) return some(state).view;
  if (pieces.some((c) => c.view.state !== 'ready')) return { state: 'partial', line: t('Partly prepared') };
  const sum = (k) => pieces.reduce((n, c) => n + c.has[k] * Math.min(1, pages(c) / pages(c.has)), 0); // (a chapter can hold more than these pages)
  return readyView(sum('audioMs'), sum('bytes'));
}

const readyView = (audioMs, bytes) => ({ state: 'ready', line: `${t('Ready')} · ${t('{time} to listen to', { time: about(audioMs) })} · ${fmtBytes(Math.round(bytes))}` });

// how long a chapter is to listen to and to prepare, before it has been read: from its pages
function guess(span, model) {
  const chars = (span.to - span.from + 1) * CHARS_A_PAGE;
  return { listen: listenMinutes(chars) * 60000, prepare: prepareMs(chars, { model }), bytes: listenBytes(chars) };
}

function Meter({ part }) {
  const pct = Math.round(part * 100);
  return html`<div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${pct}><i style=${`width:${Math.max(2, pct)}%`}></i></div>`;
}

const stop = () => stopChapters().catch(failed);
async function remove(book, span) {
  const ok = await confirmDialog({
    title: t('Remove the prepared chapter?'),
    message: t('“{name}” can be prepared again at any time.', { name: span.name }),
    confirmLabel: t('Remove'),
    danger: true,
  });
  if (ok) removeChapter(book.id, span.key).catch(failed);
}

async function removePages(book, order) {
  const name = pagesName(order.from, order.to);
  const ok = await confirmDialog({
    title: t('Remove the prepared pages?'),
    message: t('“{name}” can be prepared again at any time.', { name }),
    confirmLabel: t('Remove'),
    danger: true,
  });
  if (ok) removeOrder(book.id, order).catch(failed);
}

const ACTIONS = { none: 'Prepare', waiting: 'Prepare now', partial: 'Go on', old: 'Prepare again', failed: 'Try again' };

function ChapterButtons({ name, view, onPrepare, onRemove, big = '' }) {
  if (view.state === 'planning') return html`<span class="spinner"></span>`;
  if (view.state === 'working') {
    return html`<button class="btn btn-sm" type="button" onClick=${stop}><${Icon} name="stop" /><span>${t('Stop')}</span></button>`;
  }
  const bin = onRemove ? html`<button class="icon-btn sm" type="button" aria-label=${t('Remove “{name}”', { name })} onClick=${onRemove}><${Icon} name="trash" /></button>` : null;
  if (view.state === 'ready') return bin;
  return html`
    <button class=${'btn btn-sm' + (big ? ' btn-primary' : '')} type="button" onClick=${onPrepare}
      aria-label=${big ? undefined : `${t(ACTIONS[view.state])}: ${name}`}>
      <${Icon} name=${view.state === 'none' ? 'download' : 'refresh'} /><span>${big && view.state === 'none' ? big : t(ACTIONS[view.state])}</span>
    </button>${big ? null : bin}`;
}

// ---- the sheet in the reader -------------------------------------------------------------------------------------------

const COUNTS = [5, 10, 20, 50]; // pages, to tap

/**
 * What to prepare of the book, and what there is. spans: chapterSpans; page: where the reader is; pages: how many the book
 * has; settings: the natural voice's; voices: the book's BookVoices, or null; onPrepare(span), onPages(from, to),
 * onListen(from, to), onMode(): the reader's.
 */
export function openChapters(props) {
  pushOverlay((close) => html`<${ChaptersSheet} ...${props} close=${close} />`);
}

function ChaptersSheet({ book, spans, page, pages, settings, voices, onPrepare, onPages, onListen, onMode, close }) {
  const s = useChapters();
  const [all, setAll] = useState(false);
  const ns = settings;
  const key = voices ? voicesKey(voices) : null;
  const smart = !!voices?.smart;
  const i = Math.max(0, spans.findIndex((c) => page >= c.from && page <= c.to));
  const choice = choiceOf(book.id);
  const [picked, pick] = useState(spans[i].key); // the chapter
  const [count, setCount] = useState(String(choice.count));
  const [first, setFirst] = useState(String(page));
  const [last, setLast] = useState(String(Math.min(pages, page + choice.count - 1)));
  const { by } = choice;

  // what is chosen: { from, to, name }, or what is wrong with it
  const whole = (v) => (/^\s*\d+\s*$/.test(v) ? Number(v) : NaN);
  const chapter = spans.find((c) => c.key === picked) || spans[i];
  let from = chapter.from;
  let to = chapter.to;
  let wrong = '';
  if (by === 'count') {
    from = page;
    to = Math.min(pages, page + whole(count) - 1);
    if (!(whole(count) >= 1)) wrong = t('How many pages should be ready?');
  } else if (by === 'range') {
    from = whole(first);
    to = whole(last);
    if (!(from >= 1 && to >= 1 && from <= pages && to <= pages)) wrong = t('Choose pages from 1 to {total}.', { total: pages });
    else if (from > to) wrong = t('The last page comes before the first.');
  }
  const order = by === 'chapter' || wrong ? null : orderOf(book.id, from, to);
  let view = wrong ? null : by === 'chapter' ? chapterView(book.id, chapter, ns, key) : orderView(book.id, spans, order || { from, to }, ns, key, { model: smart });
  // pages nobody asked for yet: that some of them are waiting, as part of a chapter, says nothing about these
  if (by !== 'chapter' && !order && view && view.state !== 'ready' && view.state !== 'planning') view = { state: 'none', line: '' };
  const size = wrong ? null : guess({ from, to }, smart);
  const name = wrong ? '' : by === 'chapter' ? chapter.name : pagesName(from, to);

  const prepare = () => {
    if (by === 'chapter') { onPrepare(chapter); return; }
    if (by === 'count') setChoice(book.id, { count: whole(count) });
    onPages(from, to);
  };
  const buttons = view && html`<${ChapterButtons} key="prepare" name=${name} view=${view} onPrepare=${prepare}
    onRemove=${by === 'chapter' ? () => remove(book, chapter) : order?.keys.length ? () => removePages(book, order) : null}
    big=${by !== 'chapter' ? t('Prepare these pages') : chapter === spans[i] ? t('Prepare this chapter') : t('Prepare')} />`;
  const listen = view && html`
    <button key="listen" class=${'btn btn-sm' + (view.state === 'ready' ? ' btn-primary' : '')} type="button" onClick=${() => { close(); onListen(from, to); }}>
      <${Icon} name="headphones" /><span>${t('Listen')}</span>
    </button>`;

  const orders = choice.orders.filter((o) => !order || o !== order).map((o) => ({ o, v: orderView(book.id, spans, o, ns, key, { model: smart, left: true }) })).filter((x) => x.v.state !== 'none');
  const rest = spans.filter((c, k) => !(by === 'chapter' && c === chapter) && (all || (k > i && k <= i + 3) || chapterOf(book.id, c.key)));
  const row = (id, title, v, line, actions) => html`
    <li key=${id} class="ch-row">
      <span class="ch-row-main">
        <span class="ch-row-name"><bdi>${title}</bdi></span>
        <span class="ch-line">${line}</span>
        ${v.state === 'working' ? html`<${Meter} part=${v.part} />` : null}
      </span>
      ${actions}
    </li>`;
  const number = (id, label, value, set, max) => html`
    <label class="field ch-number" for=${id}><span class="field-label">${label}</span>
      <input id=${id} class="input" type="number" inputmode="numeric" min="1" max=${max} value=${value} onInput=${(e) => set(e.currentTarget.value)} /></label>`;
  return html`
    <${Sheet} title=${t('Prepare to listen')} size="sm" onClose=${close}>
      <div class="ch">
        <p class="set-text ch-what">${t('Prepared pages play without pauses. Bookden works out who speaks, then makes the voice for every line. You can leave the app or turn the screen off meanwhile.')}</p>
        <section class="ch-card" aria-label=${t('What to prepare')}>
          <${Segmented} label=${t('What to prepare')} size="full" value=${by} onChange=${(v) => setChoice(book.id, { by: v })}
            options=${[{ value: 'chapter', label: t('Chapter') }, { value: 'count', label: t('Next pages') }, { value: 'range', label: t('From–to') }]} />
          ${by === 'chapter' ? html`
            <label class="field" for="ch-pick"><span class="field-label">${chapter === spans[i] ? t('This chapter') : t('Chapter')}</span>
              <select id="ch-pick" class="input input-select ch-pick" value=${chapter.key} onChange=${(e) => pick(e.currentTarget.value)}>
                ${spans.map((c) => html`<option key=${c.key} value=${c.key}>${c.name}</option>`)}
              </select></label>` : null}
          ${by === 'count' ? html`
            <div class="ch-counts" role="group" aria-label=${t('How many pages')}>
              ${COUNTS.map((n) => html`<button key=${n} type="button" class=${'chip' + (whole(count) === n ? ' on' : '')} aria-pressed=${String(whole(count) === n)} onClick=${() => setCount(String(n))}>${n}</button>`)}
              ${number('ch-count', t('Pages'), count, setCount, pages)}
            </div>` : null}
          ${by === 'range' ? html`
            <div class="ch-range">
              ${number('ch-from', t('From page'), first, setFirst, pages)}
              ${number('ch-to', t('To page'), last, setLast, pages)}
            </div>` : null}
          ${wrong ? html`<p class="ch-line" role="alert">${wrong}</p>` : html`
            <h3 class="ch-name"><bdi>${name}</bdi></h3>
            ${view.state === 'none' ? html`<p class="ch-line">${t('{time} to listen to, ready in about {wait}', { time: about(size.listen), wait: about(size.prepare) })} · ${fmtBytes(size.bytes)}</p>`
              : html`<p class="ch-line" aria-live="polite">${view.line}</p>`}
            ${view.state === 'working' ? html`<${Meter} part=${view.part} />` : null}
            ${view.state === 'planning' ? html`<p class="ch-line">${t('Keep Bookden open until the text is read.')}</p>` : null}
            <div class="ch-actions">${view.state === 'ready' ? [listen, buttons] : [buttons, listen]}</div>`}
        </section>
        ${orders.length ? html`
          <h3 class="ch-h">${t('Pages you chose')}</h3>
          <ul class="plain-list ch-list">
            ${orders.map(({ o, v }) => row(orderKey(o), pagesName(o.from, o.to), v, v.line, html`
              <${ChapterButtons} name=${pagesName(o.from, o.to)} view=${v} onPrepare=${() => onPages(o.from, o.to)} onRemove=${() => removePages(book, o)} />`))}
          </ul>` : null}
        ${rest.length ? html`
          <h3 class="ch-h">${t('Chapters')}</h3>
          <ul class="plain-list ch-list">
            ${rest.map((c) => {
              const v = chapterView(book.id, c, ns, key);
              return row(c.key, c.name, v, v.line || t('{time} to listen to', { time: about(guess(c).listen) }), html`
                <${ChapterButtons} name=${c.name} view=${v} onPrepare=${() => onPrepare(c)} onRemove=${v.state === 'ready' ? () => remove(book, c) : null} />`);
            })}
          </ul>` : null}
        ${!all && spans.length > rest.length + (by === 'chapter' ? 1 : 0) ? html`<button class="btn btn-sm btn-quiet ch-all" type="button" onClick=${() => setAll(true)}>${t('Show all chapters')}</button>` : null}
        ${s ? html`<${ChapterSettings} onMode=${onMode} inSheet book=${book} />` : null}
      </div>
    </${Sheet}>`;
}

// ---- when, and how much room ------------------------------------------------------------------------------------------------

const HOUR_CHARS = 60 * 60 * 16; // the text of an hour's listening

/** When chapters are prepared, how fast this phone does it, what is kept (in Settings, and at the end of the sheet). */
export function ChapterSettings({ onMode = null, inSheet = false, model = false, book = null }) {
  const s = useChapters();
  const [battery, setBattery] = useState(null);
  useEffect(() => {
    const look = () => { if (!document.hidden) batteryState().then(setBattery); };
    look();
    // back from Android's settings (while Bookden reads aloud its page counts as visible all along)
    document.addEventListener('visibilitychange', look);
    window.addEventListener('focus', look);
    return () => { document.removeEventListener('visibilitychange', look); window.removeEventListener('focus', look); };
  }, []);
  if (!chaptersSupported || !s) return null;
  const { info, list } = s;
  const now = info.now && list.find((c) => c.book === info.now.book && c.chapter === info.now.chapter);
  const books = new Map(); // folder -> { title, n, bytes }
  for (const c of list) {
    const b = books.get(c.book) || books.set(c.book, { title: c.title, n: 0, bytes: 0 }).get(c.book);
    b.n++;
    b.bytes += c.bytes;
  }
  const setMode = async (mode) => {
    try {
      await setChapterMode(mode);
      onMode?.(mode);
    } catch { failed(); }
  };
  const clear = async (book, title) => {
    const ok = await confirmDialog({
      title: t('Remove prepared chapters?'),
      message: t('It frees {size} on this phone. They can be prepared again at any time.', { size: fmtBytes(book ? books.get(book)?.bytes : info.bytes) }) + (book ? ` (${title})` : ''),
      confirmLabel: t('Remove'),
      danger: true,
    });
    if (ok) removeChapter(book).catch(failed);
  };
  return html`
    <div class="ch-set">
      <h3 class="ch-h">${t(inSheet ? 'Preparing by itself' : 'Prepared chapters')}</h3>
      ${!inSheet ? html`<p class="set-text">${t('A prepared chapter plays without pauses. While you listen to a book, Bookden gets its next chapters ready in the background.')}</p>` : null}
      <div class="set-row">
        <label class="set-label" for="ch-mode">${t('Prepare the next chapters')}</label>
        <select id="ch-mode" class="input input-select" value=${chapterMode()} onChange=${(e) => setMode(e.currentTarget.value)}>
          <option value="charging">${t('While the phone charges')}</option>
          <option value="any">${t('At any time')}</option>
          <option value="tap">${t('Only when I ask')}</option>
        </select>
      </div>
      ${book && chapterMode() !== 'tap' ? html`
        <${Switch} id="ch-only" label=${t('Only what I choose in this book')} hint=${t('Its next chapters aren’t prepared by themselves.')}
          checked=${choiceOf(book.id).only} onChange=${(only) => setOnlyChosen(book.id, only).then(() => { if (!only) onMode?.(chapterMode()); }).catch(failed)} />` : null}
      ${chapterMode() === 'charging' && !(book && choiceOf(book.id).only) ? html`<p class="set-text set-hint">${t('It starts when you plug the phone in. With Bookden closed, Android waits about 15 minutes first.')}</p>` : null}
      ${now && !inSheet ? html`
        <div class="ch-card">
          <h4 class="ch-name"><bdi>${now.name}</bdi></h4>
          <p class="ch-line"><bdi>${now.title}</bdi></p>
          <p class="ch-line" aria-live="polite">${doing(info.now)}</p>
          <${Meter} part=${info.now.part || 0} />
          <div class="ch-actions"><button class="btn btn-sm" type="button" onClick=${stop}><${Icon} name="stop" /><span>${t('Stop')}</span></button></div>
        </div>` : null}
      ${info.work > 0 ? html`<p class="set-text set-hint">${t('On this phone, an hour of listening takes about {time} to prepare.', { time: about(prepareMs(HOUR_CHARS, { model })) })}</p>` : null}
      ${battery && !battery.free && (chapterMode() !== 'tap' || info.stalledMs > 0) ? html`
        <div class="ch-tip">
          <p class="set-text"><${Icon} name="info" /><span>${info.stalledMs > 0
            ? t('Your phone stopped Bookden for {time} in the last day while it was preparing chapters. To let it go on with the screen off, open its settings, tap Battery and choose Unrestricted.', { time: about(info.stalledMs) })
            : t('Your phone may stop Bookden soon after the screen turns off. To let it finish, open its settings, tap Battery and choose Unrestricted.')}</span></p>
          <button class="btn btn-sm" type="button" onClick=${openAppSettings}><${Icon} name="settings" /><span>${t('Open Bookden’s settings')}</span></button>
        </div>` : null}
      ${!inSheet ? [...books].map(([book, b]) => html`
        <div class="set-row" key=${book}>
          <span class="set-label"><bdi>${b.title || t('A book')}</bdi><br /><span class="set-hint">${plural(b.n, 'chapter')} · ${fmtBytes(b.bytes)}</span></span>
          <button class="btn btn-sm btn-quiet" type="button" aria-label=${`${t('Remove')}: ${b.title}`} onClick=${() => clear(book, b.title)}><${Icon} name="trash" /><span>${t('Remove')}</span></button>
        </div>`) : null}
      ${books.size && (inSheet || books.size > 1) ? html`
        <div class="set-row">
          <span class="set-label set-hint">${t('Prepared chapters take up {size} on this phone.', { size: fmtBytes(info.bytes) })}</span>
          <button class="btn btn-sm btn-quiet" type="button" onClick=${() => clear('', '')}><${Icon} name="trash" /><span>${t('Remove all')}</span></button>
        </div>` : null}
    </div>`;
}
