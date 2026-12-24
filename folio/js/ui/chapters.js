// Chapters prepared to listen to (reader/chapters.js), on the screen: the sheet in the reader (this chapter, the
// next ones), and the part of Settings that says when chapters are prepared and what they take up.

import { html, useState, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { Sheet, toast, confirmDialog, pushOverlay } from './overlay.js';
import { t, plural } from '../i18n.js';
import { fmtBytes, fmtDuration } from '../util.js';
import { batteryState, openAppSettings } from '../native.js';
import {
  chaptersSupported, chaptersState, onChapters, refreshChapters, planningNow, chapterOf, bookKey, fitsNow, voicesKey,
  chapterMode, setChapterMode, stopChapters, removeChapter, prepareMs, listenMinutes, CHARS_A_PAGE, PLAN_VERSION,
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
  return { state: 'ready', line: `${t('Ready')} · ${t('{time} to listen to', { time: about(c.audioMs) })} · ${fmtBytes(c.bytes)}` };
}

// how long a chapter is to listen to and to prepare, before it has been read: from its pages
function guess(span, model) {
  const chars = (span.to - span.from + 1) * CHARS_A_PAGE;
  return { listen: listenMinutes(chars) * 60000, prepare: prepareMs(chars, { model }) };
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

const ACTIONS = { none: 'Prepare', waiting: 'Prepare now', partial: 'Go on', old: 'Prepare again', failed: 'Try again' };

function ChapterButtons({ book, span, view, onPrepare, big = false }) {
  if (view.state === 'planning') return html`<span class="spinner"></span>`;
  if (view.state === 'working') {
    return html`<button class="btn btn-sm" type="button" onClick=${stop}><${Icon} name="stop" /><span>${t('Stop')}</span></button>`;
  }
  if (view.state === 'ready') {
    return html`<button class="icon-btn sm" type="button" aria-label=${t('Remove “{name}”', { name: span.name })} onClick=${() => remove(book, span)}><${Icon} name="trash" /></button>`;
  }
  return html`
    <button class=${'btn btn-sm' + (big ? ' btn-primary' : '')} type="button" onClick=${() => onPrepare(span)}
      aria-label=${big ? undefined : `${t(ACTIONS[view.state])}: ${span.name}`}>
      <${Icon} name=${view.state === 'none' ? 'download' : 'refresh'} /><span>${t(big && view.state === 'none' ? 'Prepare this chapter' : ACTIONS[view.state])}</span>
    </button>`;
}

// ---- the sheet in the reader -------------------------------------------------------------------------------------------

/**
 * The book's chapters and what is prepared of them. spans: chapterSpans; page: where the reader is; settings: the
 * natural voice's; voices: the book's BookVoices, or null; onPrepare(span), onListen(), onMode(): the reader's.
 */
export function openChapters(props) {
  pushOverlay((close) => html`<${ChaptersSheet} ...${props} close=${close} />`);
}

function ChaptersSheet({ book, spans, page, settings, voices, onPrepare, onListen, onMode, close }) {
  const s = useChapters();
  const [all, setAll] = useState(false);
  const ns = settings;
  const key = voices ? voicesKey(voices) : null;
  const i = Math.max(0, spans.findIndex((c) => page >= c.from && page <= c.to));
  const here = spans[i];
  const view = chapterView(book.id, here, ns, key);
  const size = guess(here, !!voices?.smart);
  const buttons = html`<${ChapterButtons} key="prepare" book=${book} span=${here} view=${view} onPrepare=${onPrepare} big />`;
  const listen = html`
    <button key="listen" class=${'btn btn-sm' + (view.state === 'ready' ? ' btn-primary' : '')} type="button" onClick=${() => { close(); onListen(); }}>
      <${Icon} name="headphones" /><span>${t('Listen')}</span>
    </button>`;
  const rest = spans.filter((c, k) => c !== here && (all || (k > i && k <= i + 3) || chapterOf(book.id, c.key)));
  return html`
    <${Sheet} title=${t('Chapters to listen to')} size="sm" onClose=${close}>
      <div class="ch">
        <p class="set-text ch-what">${t('A prepared chapter plays without pauses. Bookden works out who speaks, then makes the voice for every line. You can leave the app or turn the screen off meanwhile.')}</p>
        <section class="ch-card" aria-label=${t('This chapter')}>
          <span class="ch-kicker">${t('This chapter')}</span>
          <h3 class="ch-name"><bdi>${here.name}</bdi></h3>
          ${view.state === 'none' ? html`<p class="ch-line">${t('{time} to listen to, ready in about {wait}', { time: about(size.listen), wait: about(size.prepare) })}</p>`
            : html`<p class="ch-line" aria-live="polite">${view.line}</p>`}
          ${view.state === 'working' ? html`<${Meter} part=${view.part} />` : null}
          ${view.state === 'planning' ? html`<p class="ch-line">${t('Keep Bookden open until the text is read.')}</p>` : null}
          <div class="ch-actions">${view.state === 'ready' ? [listen, buttons] : [buttons, listen]}</div>
        </section>
        ${rest.length ? html`
          <ul class="plain-list ch-list">
            ${rest.map((c) => {
              const v = chapterView(book.id, c, ns, key);
              return html`
                <li key=${c.key} class="ch-row">
                  <span class="ch-row-main">
                    <span class="ch-row-name"><bdi>${c.name}</bdi></span>
                    <span class="ch-line">${v.line || t('{time} to listen to', { time: about(guess(c).listen) })}</span>
                    ${v.state === 'working' ? html`<${Meter} part=${v.part} />` : null}
                  </span>
                  <${ChapterButtons} book=${book} span=${c} view=${v} onPrepare=${onPrepare} />
                </li>`;
            })}
          </ul>` : null}
        ${!all && spans.length > rest.length + 1 ? html`<button class="btn btn-sm btn-quiet ch-all" type="button" onClick=${() => setAll(true)}>${t('Show all chapters')}</button>` : null}
        ${s ? html`<${ChapterSettings} onMode=${onMode} inSheet />` : null}
      </div>
    </${Sheet}>`;
}

// ---- when, and how much room ------------------------------------------------------------------------------------------------

const HOUR_CHARS = 60 * 60 * 16; // the text of an hour's listening

/** When chapters are prepared, how fast this phone does it, what is kept (in Settings, and at the end of the sheet). */
export function ChapterSettings({ onMode = null, inSheet = false, model = false }) {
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
      ${chapterMode() === 'charging' ? html`<p class="set-text set-hint">${t('It starts when you plug the phone in. With Bookden closed, Android waits about 15 minutes first.')}</p>` : null}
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
