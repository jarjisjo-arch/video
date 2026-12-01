import { html, render } from './lib.js';
import { initStore, onStoreError } from './store.js';
import { App, openBook } from './ui/app.js';
import { wireBookActions } from './ui/books.js';
import { openBookSheet } from './ui/booksheet.js';
import { openCoverEditor } from './ui/cover-editor.js';
import { toast } from './ui/overlay.js';
import { importFiles } from './importer.js';
import { refreshPace } from './stats.js';
import { platform } from './platform.js';

wireBookActions({ openBook, openSheet: openBookSheet, openCover: openCoverEditor });
onStoreError((msg) => toast(msg, { kind: 'error', duration: 8000 }));

function showFatal(e) {
  console.error(e);
  const root = document.getElementById('app');
  root.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'fatal';
  const h = document.createElement('h1');
  h.textContent = 'Folio couldn’t start';
  const p = document.createElement('p');
  p.textContent = 'Something stopped your library from opening. Reload the page to try again.';
  const pre = document.createElement('pre');
  pre.textContent = String(e?.message || e);
  const b = document.createElement('button');
  b.className = 'btn btn-primary';
  b.textContent = 'Reload';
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
      toast('Folio was updated.', { action: { label: 'Reload', onClick: () => location.reload() }, duration: 0 });
    });
  } catch (e) {
    console.warn('Service worker not registered', e);
  }
}

// PDFs opened with Folio (desktop "Open with") or shared to it (Android).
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

async function boot() {
  try {
    await initStore();
  } catch (e) {
    showFatal(e);
    return;
  }
  render(html`<${App} />`, document.getElementById('app'));
  refreshPace();
  if (!platform.isArtifact) {
    registerServiceWorker();
    handleIncomingFiles();
  }
}

boot();
