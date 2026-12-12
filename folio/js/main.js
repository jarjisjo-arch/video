import { html, render } from './lib.js';
import { initStore, onStoreError } from './store.js';
import { App, openBook, parseRoute, go } from './ui/app.js';
import { wireBookActions } from './ui/books.js';
import { openBookSheet } from './ui/booksheet.js';
import { openCoverEditor } from './ui/cover-editor.js';
import { toast } from './ui/overlay.js';
import { importFiles } from './importer.js';
import { refreshPace } from './stats.js';
import { startStreaks } from './streak.js';
import { platform } from './platform.js';
import { isNativeApp, takeIncomingFiles, onIncomingFiles, onBackButton, exitApp, watchSystemBars } from './native.js';
import { startDriveSync } from './sync.js';
import { t, applyLang } from './i18n.js';

// The language Bookden spoke last time, until the saved settings are read (App then applies them).
let lastLang = '';
try { lastLang = localStorage.getItem('folio-lang') || ''; } catch { /* storage blocked */ }
applyLang(lastLang || 'auto');

wireBookActions({ openBook, openSheet: openBookSheet, openCover: openCoverEditor });
onStoreError((msg) => toast(msg, { kind: 'error', duration: 8000 }));

function showFatal(e) {
  console.error(e);
  const root = document.getElementById('app');
  root.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'fatal';
  const h = document.createElement('h1');
  h.textContent = t('Bookden couldn’t start');
  const p = document.createElement('p');
  p.textContent = t('Something stopped your library from opening. Reload the page to try again.');
  const pre = document.createElement('pre');
  pre.textContent = String(e?.message || e);
  const b = document.createElement('button');
  b.className = 'btn btn-primary';
  b.textContent = t('Reload');
  b.onclick = () => location.reload();
  box.append(h, p, pre, b);
  root.append(box);
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (!(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) return;
  try {
    const hadController = !!navigator.serviceWorker.controller;
    await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), { scope: new URL('./', document.baseURI).pathname });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      toast(t('Bookden was updated.'), { action: { label: t('Reload'), onClick: () => location.reload() }, duration: 0 });
    });
  } catch (e) {
    console.warn('Service worker not registered', e);
  }
}

// PDFs opened with Bookden (desktop "Open with") or shared to it (Android).
async function handleIncomingFiles() {
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files?.length) return;
      const files = await Promise.all(params.files.map((h) => h.getFile()));
      importFiles(files);
    });
  }
  const url = new URL(location.href);
  if (url.searchParams.has('shared') && 'caches' in window) {
    // Files arrive through the service worker (see sw.js, share-target).
    try {
      const cache = await caches.open('folio-share');
      const keys = await cache.keys();
      const files = [];
      for (const req of keys) {
        const res = await cache.match(req);
        const blob = await res.blob();
        const raw = decodeURIComponent(new URL(req.url).pathname.split('/').pop() || 'Shared.pdf');
        const name = raw.replace(/^\d+-\d+-/, '') || 'Shared.pdf';
        files.push(new File([blob], name, { type: 'application/pdf' }));
        await cache.delete(req);
      }
      if (files.length) importFiles(files);
    } catch (e) { console.warn('share import failed', e); }
    url.searchParams.delete('shared');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
}

// ---- the Android app -------------------------------------------------------------

// Back: close whatever is open (as Esc does), then go back a screen, then leave.
function nativeBack() {
  const snap = () => `${location.hash}|${document.getElementsByTagName('*').length}|${document.getSelection()?.isCollapsed === false}`;
  const before = snap();
  // From the focused element, or the page body, like a real key press (so a panel that
  // handles Esc can stop it before the reader sees it).
  const target = document.activeElement && document.activeElement !== document.documentElement ? document.activeElement : document.body;
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  setTimeout(() => {
    if (snap() !== before) return; // something closed, or the reader went back
    if (parseRoute().name !== 'library') go('library');
    else exitApp();
  }, 160);
}

function startNativeApp() {
  document.documentElement.classList.add('native-app');
  watchSystemBars();
  onBackButton(nativeBack);
  // PDFs opened with Bookden or shared to it: add them; a single one opens straight away.
  const addIncoming = async () => {
    try {
      const files = await takeIncomingFiles();
      if (files.length) importFiles(files, { onAdded: (book) => { if (files.length === 1) openBook(book.id); } });
    } catch (e) { console.warn('incoming PDFs', e); }
  };
  onIncomingFiles(addIncoming);
  addIncoming();
  startDriveSync().catch((e) => console.warn('Drive backup', e));
}

async function boot() {
  try {
    await initStore();
  } catch (e) {
    showFatal(e);
    return;
  }
  render(html`<${App} />`, document.getElementById('app'));
  refreshPace();
  startStreaks().catch((e) => console.warn('streak', e));
  if (isNativeApp) startNativeApp();
  else if (!platform.isArtifact) {
    registerServiceWorker();
    handleIncomingFiles();
  }
}

boot();
