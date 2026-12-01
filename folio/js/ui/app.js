import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib.js';
import { useStore, setSettings, createShelf, dismissNotice } from '../store.js';
import { Icon } from '../icons.js';
import { OverlayHost, ToastHost, promptDialog } from './overlay.js';
import { Library } from './library.js';
import { Reader } from './reader.js';
import { Notebook } from './notebook.js';
import { Stats } from './stats.js';
import { Settings } from './settings.js';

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
        meta.content = getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#F5F6F8';
      });
    }
  }, [theme]);
}

// ---- root --------------------------------------------------------------------------

let lastShellView = current.name === 'read' ? 'library' : current.name;

export function App() {
  const s = useStore();
  const route = useRoute();
  useAppTheme(s.settings.theme);
  if (route.name !== 'read') lastShellView = route.name;
  const reading = route.name === 'read';
  return html`
    <div class="app" data-route=${route.name}>
      <${Shell} view=${lastShellView} hidden=${reading} />
      ${reading ? html`<${Reader} key=${route.id} bookId=${route.id} />` : null}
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
      <p>${n.text}</p>
      <button class="icon-btn sm" type="button" aria-label="Dismiss" onClick=${dismissNotice}>
        <${Icon} name="x" />
      </button>
    </div>`;
}

export function Brand({ compact = false }) {
  return html`
    <div class=${'brand' + (compact ? ' brand-compact' : '')}>
      <svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
        <rect x="5" y="4" width="20" height="25" rx="2.5" fill="var(--accent)" />
        <rect x="8" y="4" width="17" height="25" rx="1.5" fill="var(--accent-deep)" />
        <path d="M18 4h5v12l-2.5-2-2.5 2z" fill="var(--marker)" />
        <rect x="11" y="20" width="10" height="2" rx="1" fill="var(--accent-ink)" opacity=".75" />
      </svg>
      <span class="brand-name">Folio</span>
    </div>`;
}

function Rail({ view }) {
  const s = useStore();
  const shelves = [...s.shelves.values()].sort((a, b) => a.name.localeCompare(b.name));
  const filter = s.settings.libraryFilter;
  const newShelf = async () => {
    const r = await promptDialog({ title: 'New shelf', label: 'Shelf name', placeholder: 'For example: Philosophy', confirmLabel: 'Create' });
    if (r?.value?.trim()) {
      const sh = createShelf(r.value);
      setSettings({ libraryFilter: 'shelf:' + sh.id });
      go('library');
    }
  };
  return html`
    <nav class="rail" aria-label="Main">
      <${Brand} />
      <div class="rail-nav">
        ${NAV.map((n) => html`
          <a key=${n.id} class=${'rail-link' + (view === n.id ? ' on' : '')} href=${'#' + n.id}
            aria-current=${view === n.id ? 'page' : undefined}>
            <${Icon} name=${n.icon} /><span>${n.label}</span>
            ${n.id === 'library' ? html`<span class="rail-count">${s.books.size}</span>` : null}
          </a>`)}
      </div>
      <div class="rail-section">
        <div class="rail-heading">
          <span>Shelves</span>
          <button class="icon-btn xs" type="button" aria-label="New shelf" onClick=${newShelf}><${Icon} name="plus" /></button>
        </div>
        ${shelves.length ? shelves.map((sh) => {
          const count = [...s.books.values()].filter((b) => b.shelves.includes(sh.id)).length;
          const on = view === 'library' && filter === 'shelf:' + sh.id;
          return html`
            <a key=${sh.id} class=${'rail-link sub' + (on ? ' on' : '')} href="#library"
              onClick=${() => setSettings({ libraryFilter: 'shelf:' + sh.id })}>
              <span class="shelf-dot" aria-hidden="true"></span><span>${sh.name}</span><span class="rail-count">${count}</span>
            </a>`;
        }) : html`<p class="rail-empty">Group books into shelves, like “Philosophy” or “To read next”.</p>`}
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
  return html`<p class=${'sync-badge sync-' + s.mode}><${Icon} name=${m.icon} /><span>${m.text}</span></p>`;
}

function TabBar({ view }) {
  return html`
    <nav class="tabbar" aria-label="Main">
      ${NAV.map((n) => html`
        <a key=${n.id} class=${'tab' + (view === n.id ? ' on' : '')} href=${'#' + n.id}
          aria-current=${view === n.id ? 'page' : undefined}>
          <${Icon} name=${n.icon} /><span>${n.label}</span>
        </a>`)}
    </nav>`;
}
