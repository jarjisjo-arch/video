import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib.js';
import { useStore, setSettings, createShelf, dismissNotice } from '../store.js';
import { Icon } from '../icons.js';
import { OverlayHost, ToastHost, promptDialog } from './overlay.js';
import { Library } from './library.js';
import { Reader } from './reader.js';
import { Notebook } from './notebook.js';
import { Stats } from './stats.js';
import { Settings } from './settings.js';
import { StreakHost } from './streak.js';
import { refreshReminders } from '../streak.js';
import { t, applyLang, getLang } from '../i18n.js';

// ---- routing (plain #names so links survive every host) -------------------

export function parseRoute(hash = location.hash) {
  const h = decodeURIComponent((hash || '').replace(/^#/, ''));
  if (h.startsWith('read-') && h.length > 5) return { name: 'read', id: h.slice(5) };
  if (h === 'notebook' || h === 'stats' || h === 'prefs') return { name: h };
  return { name: 'library' };
}

const routeSubs = new Set();
let current = parseRoute();
function setRoute() {
  const next = parseRoute();
  if (next.name === current.name && next.id === current.id) return;
  if (current.name === 'read' && next.name !== 'read') openedFromApp = false;
  current = next;
  routeSubs.forEach((f) => f(current));
}
addEventListener('hashchange', setRoute);

export function useRoute() {
  const [r, setR] = useState(current);
  useEffect(() => { routeSubs.add(setR); return () => routeSubs.delete(setR); }, []);
  return r;
}

let openedFromApp = false;
export function go(name) {
  const hash = '#' + name;
  if (location.hash === hash) return;
  location.hash = hash;
}
export function openBook(id) {
  openedFromApp = true;
  go('read-' + id);
}

// Open a book at a specific page (from the notebook, bookmarks, search).
let pendingJump = null;
export function openBookAt(id, page) {
  pendingJump = { id, page };
  openBook(id);
}
export function takeJump(id) {
  const j = pendingJump && pendingJump.id === id ? pendingJump.page : null;
  pendingJump = null;
  return j;
}
// Open a book and start reading it aloud (Listen on the Library).
let pendingListen = null;
export function openBookListening(id) {
  pendingListen = id;
  openBook(id);
}
export function takeListen(id) {
  const yes = pendingListen === id;
  pendingListen = null;
  return yes;
}
export function leaveReader() {
  if (openedFromApp) {
    openedFromApp = false;
    const from = location.hash;
    history.back();
    // Some hosts ignore history.back(); make sure we land somewhere, but only
    // if we're still on the book we were leaving.
    setTimeout(() => { if (location.hash === from) { location.replace('#library'); setRoute(); } }, 350);
  } else {
    location.replace('#library');
    setRoute();
  }
}

export const NAV = [
  { id: 'library', label: 'Library', icon: 'library' },
  { id: 'notebook', label: 'Notebook', icon: 'notebook' },
  { id: 'stats', label: 'Stats', icon: 'stats' },
  { id: 'prefs', label: 'Settings', icon: 'settings' },
];

// ---- theme -------------------------------------------------------------------------

function useAppTheme(theme) {
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light' || theme === 'dark') root.dataset.appTheme = theme;
    else delete root.dataset.appTheme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      requestAnimationFrame(() => {
        meta.content = getComputedStyle(document.body).getPropertyValue('--band-top').trim() || '#2E3BD0';
      });
    }
  }, [theme]);
}

// ---- root --------------------------------------------------------------------------

let lastShellView = current.name === 'read' ? 'library' : current.name;

export function App() {
  const s = useStore();
  const route = useRoute();
  // The interface language: set before anything below renders, and a change rebuilds every view in it.
  applyLang(s.settings.language);
  const lang = getLang();
  useAppTheme(s.settings.theme);
  // Reminders already scheduled are worded in the old language: write them again.
  const shownLang = useRef(lang);
  useEffect(() => {
    if (shownLang.current === lang) return;
    shownLang.current = lang;
    refreshReminders().catch(() => {});
  }, [lang]);
  if (route.name !== 'read') lastShellView = route.name;
  const reading = route.name === 'read';
  return html`
    <div class="app" key=${lang} data-route=${route.name}>
      <${Shell} view=${lastShellView} hidden=${reading} />
      ${reading ? html`<${Reader} key=${route.id} bookId=${route.id} />` : null}
      <${StreakHost} reading=${reading} />
      <${OverlayHost} />
      <${ToastHost} />
    </div>`;
}

const scrollPos = new Map();

function Shell({ view, hidden }) {
  const mainRef = useRef(null);
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return undefined;
    el.scrollTop = scrollPos.get(view) || 0;
    return () => scrollPos.set(view, el.scrollTop);
  }, [view]);
  return html`
    <div class="shell" aria-hidden=${hidden ? 'true' : undefined} inert=${hidden || undefined}>
      <${Rail} view=${view} />
      <main class="main" ref=${mainRef} id="main">
        <${Notice} />
        ${view === 'notebook' ? html`<${Notebook} />`
          : view === 'stats' ? html`<${Stats} />`
            : view === 'prefs' ? html`<${Settings} />`
              : html`<${Library} />`}
      </main>
      <${TabBar} view=${view} />
    </div>`;
}

function Notice() {
  const s = useStore();
  const n = s.notice;
  if (!n) return null;
  return html`
    <div class=${'notice notice-' + n.kind} role="status">
      <${Icon} name=${n.kind === 'warn' ? 'alert' : 'info'} />
      <p>${t(n.text)}</p>
      <button class="icon-btn sm" type="button" aria-label=${t('Dismiss')} onClick=${dismissNotice}>
        <${Icon} name="x" />
      </button>
    </div>`;
}

export function Brand({ compact = false }) {
  return html`
    <div class=${'brand' + (compact ? ' brand-compact' : '')}>
      <svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="bm-bg" x1="0.15" y1="0" x2="0.85" y2="1"><stop offset="0" stop-color="#3D4BF2"/><stop offset=".55" stop-color="#2029B8"/><stop offset="1" stop-color="#0E115A"/></linearGradient><radialGradient id="bm-glow" cx=".5" cy=".42" r=".55"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".45"/><stop offset="1" stop-color="#AFB8FF" stop-opacity="0"/></radialGradient></defs><rect width="64" height="64" rx="15" fill="url(#bm-bg)"/><circle cx="32" cy="30" r="28" fill="url(#bm-glow)"/><path d="M32 27.3C25.8 24.3 18.5 23.3 11 24.3V45C18.5 44 25.8 45 32 48C38.2 45 45.5 44 53 45V24.3C45.5 23.3 38.2 24.3 32 27.3Z" fill="#0E1366"/><path d="M32 24.8C26.8 21.8 19.8 20.5 13.3 21.3V41.8C19.8 41 26.8 42.3 32 45Z" fill="#FFFFFF"/><path d="M32 24.8C37.2 21.8 44.2 20.5 50.7 21.3V41.8C44.2 41 37.2 42.3 32 45Z" fill="#E8E9F7"/><path d="M35.2 23.7h3.6v28l-1.8-1.8-1.8 1.8z" fill="#FF5A36"/></svg>
      <span class="brand-name">Bookden</span>
    </div>`;
}

function Rail({ view }) {
  const s = useStore();
  const shelves = [...s.shelves.values()].sort((a, b) => a.name.localeCompare(b.name));
  const filter = s.settings.libraryFilter;
  let dnfCount = 0;
  for (const b of s.books.values()) if (b.status === 'dnf') dnfCount++;
  const newShelf = async () => {
    const r = await promptDialog({ title: t('New shelf'), label: t('Shelf name'), placeholder: t('For example: Philosophy'), confirmLabel: t('Create') });
    if (r?.value?.trim()) {
      const sh = createShelf(r.value);
      setSettings({ libraryFilter: 'shelf:' + sh.id });
      go('library');
    }
  };
  return html`
    <nav class="rail" aria-label=${t('Main')}>
      <${Brand} />
      <div class="rail-nav">
        ${NAV.map((n) => html`
          <a key=${n.id} class=${'rail-link' + (view === n.id ? ' on' : '')} href=${'#' + n.id}
            aria-current=${view === n.id ? 'page' : undefined}>
            <${Icon} name=${n.icon} /><span>${t(n.label)}</span>
            ${n.id === 'library' ? html`<span class="rail-count">${s.books.size}</span>` : null}
          </a>
          ${n.id === 'library' ? html`
            <a class=${'rail-link sub rail-toread' + (view === 'library' && filter === 'toread' ? ' on' : '')} href="#library"
              onClick=${() => setSettings({ libraryFilter: 'toread' })}>
              <${Icon} name="bookmark" /><span>${t('To read')}</span><span class="rail-count">${s.wants.size}</span>
            </a>
            ${dnfCount || filter === 'dnf' ? html`
              <a class=${'rail-link sub rail-dnf' + (view === 'library' && filter === 'dnf' ? ' on' : '')} href="#library"
                onClick=${() => setSettings({ libraryFilter: 'dnf' })}>
                <${Icon} name="book-x" /><span>${t('Did not finish')}</span><span class="rail-count">${dnfCount}</span>
              </a>` : null}` : null}`)}
      </div>
      <div class="rail-section">
        <div class="rail-heading">
          <span>${t('Shelves')}</span>
          <button class="icon-btn xs" type="button" aria-label=${t('New shelf')} onClick=${newShelf}><${Icon} name="plus" /></button>
        </div>
        ${shelves.length ? shelves.map((sh) => {
          const count = [...s.books.values()].filter((b) => b.shelves.includes(sh.id)).length;
          const on = view === 'library' && filter === 'shelf:' + sh.id;
          return html`
            <a key=${sh.id} class=${'rail-link sub' + (on ? ' on' : '')} href="#library"
              onClick=${() => setSettings({ libraryFilter: 'shelf:' + sh.id })}>
              <span class="shelf-dot" aria-hidden="true"></span><span>${sh.name}</span><span class="rail-count">${count}</span>
            </a>`;
        }) : html`<p class="rail-empty">${t('Group books into shelves, like “Philosophy” or “To read next”.')}</p>`}
      </div>
      <div class="rail-foot"><${SyncBadge} /></div>
    </nav>`;
}

export function SyncBadge() {
  const s = useStore();
  const m = {
    cloud: { icon: 'cloud', text: 'Synced to your account' },
    local: { icon: 'device', text: 'Saved on this device' },
    memory: { icon: 'alert', text: 'Not being saved' },
  }[s.mode] || { icon: 'device', text: 'Saved on this device' };
  return html`<p class=${'sync-badge sync-' + s.mode}><${Icon} name=${m.icon} /><span>${t(m.text)}</span></p>`;
}

// Phones: a floating glass capsule; the open section is a pill with its name, the others just icons.
function TabBar({ view }) {
  return html`
    <nav class="tabbar" aria-label=${t('Main')}>
      ${NAV.map((n) => html`
        <a key=${n.id} class=${'tab' + (view === n.id ? ' on' : '')} href=${'#' + n.id}
          aria-current=${view === n.id ? 'page' : undefined} aria-label=${t(n.label)}>
          <${Icon} name=${n.icon} /><span class="tab-label">${t(n.label)}</span>
        </a>`)}
    </nav>`;
}
