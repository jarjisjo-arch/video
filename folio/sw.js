// Bookden service worker: keeps the app working offline and receives PDFs
// shared to it from other apps (Android).
//
// When you change any app file, bump VERSION so installed copies update.

const VERSION = 'folio-1.15.0';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/main.js',
  './js/lib.js',
  './js/util.js',
  './js/i18n.js',
  './js/i18n-ar.js',
  './js/icons.js',
  './js/platform.js',
  './js/native.js',
  './js/store.js',
  './js/db/local.js',
  './js/db/cloud.js',
  './js/pdf.js',
  './js/ocr.js',
  './js/covers.js',
  './js/importer.js',
  './js/stats.js',
  './js/streak.js',
  './js/export.js',
  './js/zip.js',
  './js/backup.js',
  './js/gdrive.js',
  './js/sync.js',
  './js/reader/engine.js',
  './js/reader/pagesound.js',
  './js/reader/pageturn.js',
  './js/reader/search.js',
  './js/reader/tts.js',
  './js/reader/place.js',
  './js/reader/speakers.js',
  './js/reader/speakers-llm.js',
  './js/reader/natural.js',
  './js/reader/chapters.js',
  './js/ui/app.js',
  './js/ui/overlay.js',
  './js/ui/books.js',
  './js/ui/library.js',
  './js/ui/booksheet.js',
  './js/ui/cover-editor.js',
  './js/ui/reader.js',
  './js/ui/reader-panels.js',
  './js/ui/textmode.js',
  './js/ui/toread.js',
  './js/ui/ai.js',
  './js/ui/translate.js',
  './js/ui/notebook.js',
  './js/ui/stats.js',
  './js/ui/settings.js',
  './js/ui/streak.js',
  './js/ui/drive.js',
  './js/ui/voice.js',
  './js/ui/chapters.js',
  './vendor/preact-htm.mjs',
  './vendor/pdfjs/pdf.min.js',
  './vendor/pdfjs/pdf.worker.min.js',
  './vendor/pdfjs/pdf_viewer.min.js',
  './samples/reading-with-folio.pdf',
];
const FONTS = 'folio-fonts';
const SHARE = 'folio-share';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([VERSION, FONTS, SHARE]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // PDFs shared to Bookden (Android share sheet).
  if (req.method === 'POST' && url.origin === location.origin && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const form = await req.formData();
        const cache = await caches.open(SHARE);
        let i = 0;
        for (const f of form.getAll('pdf')) {
          if (!(f instanceof File)) continue;
          await cache.put(new Request(`share/${Date.now()}-${i++}-${encodeURIComponent(f.name || 'Shared.pdf')}`),
            new Response(f, { headers: { 'content-type': 'application/pdf' } }));
        }
      } catch { /* fall through to the app */ }
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }

  if (req.method !== 'GET') return;

  // Fonts: show the cached copy, refresh it in the background.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(FONTS);
      const hit = await cache.match(req);
      const net = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
      return hit || (await net) || Response.error();
    })());
    return;
  }

  if (url.origin !== location.origin) return;

  // Pages: try the network first so updates arrive, fall back to the cache.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        const cache = await caches.open(VERSION);
        cache.put('./index.html', res.clone());
        return res;
      } catch {
        return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  // App files: cache first, and remember anything new (PDF.js font maps etc.).
  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') (await caches.open(VERSION)).put(req, res.clone());
      return res;
    } catch {
      return Response.error();
    }
  })());
});
