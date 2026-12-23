// App state and every change to it. Views read `state` through useStore();
// all writes go through the functions here so they are saved consistently.

import { useState, useEffect } from './lib.js';
import { LocalBackend, MemoryBackend } from './db/local.js';
import { CloudBackend } from './db/cloud.js';
import { platform, initPlatform, assetURL, MAX_ASSET_BYTES } from './platform.js';
import { uid, debounce, dayKey, clamp, sleep } from './util.js';
import { t } from './i18n.js';

export const DEFAULT_SETTINGS = {
  language: 'auto', // interface language: auto (the device's) | en | ar (see i18n.js)
  theme: 'system', // app chrome: system | light | dark
  libraryView: 'grid',
  librarySort: 'recent',
  libraryFilter: 'all',
  reader: {
    layout: 'scroll', // scroll | paged | horizontal
    spread: 'none', // none | odd
    pageTheme: 'paper', // paper | sepia | dusk | night
    brightness: 1,
    warmth: 0,
    tapZones: true,
    keepAwake: true,
    animate: true,
    bookTurn: false, // turn pages like a real book (Pages layout)
    turnSound: false, // a paper sound for each page turn
    zoom: 'auto',
    reflow: { font: 'serif', size: 19, lineHeight: 1.65, width: 'medium', align: 'left', pageNumbers: true },
    defaultMode: 'pages', // pages | text: how books open until you pick for a book
  },
  goals: { dailyMinutes: 20, yearlyBooks: 12, streakMinutes: 5 },
  // reading streak (see streak.js): days before `since` count after 1 minute, as they did before
  streak: {
    since: '', freezes: 1, frozen: [], awarded: [], banner: '', shown: '', goalDay: '', lostSeen: '',
    reminder: false, reminderTime: '19:00', asked: false,
  },
  tts: {
    voice: '',
    rate: 1,
    // the natural voice (Android app, once downloaded): narrator is a Kokoro voice (reader/speakers.js VOICES)
    natural: { enabled: true, narrator: 3, characters: true, smart: true, wifiOnly: true },
  },
  ai: { enabled: true },
  translate: { to: '' }, // '' = automatic (see ui/translate.js)
  sampleOffered: false,
  flowTipShown: false,
  stopTipShown: false, // told once that the word reading stopped at is marked
  chapterTipShown: false, // told once that the next chapters are prepared while the phone charges
};

export const state = {
  phase: 'boot', // boot | ready | error
  error: null,
  mode: 'local', // local | cloud | memory
  notice: null,
  books: new Map(),
  shelves: new Map(),
  wants: new Map(), // the To read list: books you want to read one day
  settings: structuredClone(DEFAULT_SETTINGS),
  deviceId: '',
  canUploadFiles: false,
  rev: 0,
  notesRev: 0,
  statsRev: 0,
};

// ---- change notification ---------------------------------------------------

const listeners = new Set();
let emitQueued = false;
export function emit() {
  state.rev++;
  if (emitQueued) return;
  emitQueued = true;
  queueMicrotask(() => {
    emitQueued = false;
    listeners.forEach((f) => f());
  });
}
export function subscribe(f) {
  listeners.add(f);
  return () => listeners.delete(f);
}
export function useStore() {
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((t) => t + 1)), []);
  return state;
}

let errorReporter = (msg) => console.warn(msg);
export function onStoreError(fn) { errorReporter = fn; }

function reportSaveError(e) {
  console.warn('save failed', e);
  if (e?.code === 'quota_exceeded') errorReporter(t('Your cloud library is full. Delete a few books or notes to make room.'));
  else if (e?.name === 'QuotaExceededError') errorReporter(t('This device is out of storage space for Bookden.'));
  else if (e?.code === 'revoked') errorReporter(t('Bookden lost access to your library. Reload the page to reconnect.'));
  else errorReporter(t('Couldn’t save a change. It will be retried on your next edit.'));
}

// ---- backends -------------------------------------------------------------

let meta = null; // books, notes, shelves, wants, days, kv
let blobs = null; // PDF files and covers kept on this device
let assets = null; // claude.ai file storage, when available
export const backends = () => ({ meta, blobs, assets });

export async function initStore() {
  try {
    blobs = await new LocalBackend().init();
  } catch (e) {
    console.warn('IndexedDB unavailable, using memory', e);
    blobs = await new MemoryBackend().init();
  }
  await initPlatform();
  const { db } = platform.caps;
  if (db && platform.uid) {
    meta = new CloudBackend(db, platform.uid);
    meta.onError = reportSaveError;
    assets = platform.caps.assets;
    state.mode = 'cloud';
    state.canUploadFiles = !!assets;
  } else {
    meta = blobs;
    state.mode = blobs.kind;
  }
  state.deviceId = await deviceId();

  if (state.mode === 'memory') {
    state.notice = { kind: 'warn', text: 'This browser isn’t letting Bookden save anything. Books you add will be gone when you close this page.' };
  } else if (platform.isArtifact && state.mode === 'local') {
    state.notice = { kind: 'info', text: 'Your library is saved in this browser only. Sign in to claude.ai to keep it in your account.' };
  }

  const settingsRec = await meta.get('kv', 'settings').catch(() => null);
  if (settingsRec?.value) state.settings = mergeDeep(structuredClone(DEFAULT_SETTINGS), settingsRec.value);
  settingsAt = settingsRec?.updatedAt || 0;

  await Promise.all([
    watchTable('books', (rows) => mergeRows(state.books, rows, normalizeBook)),
    watchTable('shelves', (rows) => mergeRows(state.shelves, rows)),
    watchTable('wants', (rows) => mergeRows(state.wants, rows)),
  ]);
  state.phase = 'ready';
  emit();
  resumeUploads();
  addEventListener('pagehide', flushAll);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });
}

async function deviceId() {
  try {
    let d = localStorage.getItem('folio.device');
    if (!d) { d = uid().slice(0, 8); localStorage.setItem('folio.device', d); }
    return d;
  } catch { /* storage blocked */ }
  try {
    const rec = await blobs.get('kv', 'device');
    if (rec?.value) return rec.value;
    const d = uid().slice(0, 8);
    await blobs.put('kv', { key: 'device', value: d });
    return d;
  } catch {
    return 'tmp' + Math.random().toString(36).slice(2, 7);
  }
}

const recentLocal = new Map(); // id -> time of a local write not yet echoed back

function watchTable(table, apply) {
  return new Promise((resolve) => {
    let first = true;
    const done = () => { if (first) { first = false; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => {
      if (!first) return;
      state.notice = { kind: 'warn', slow: true, text: 'Your library is taking a while to load. It will appear as soon as the connection is back.' };
      done();
    }, 12000);
    meta.subscribe(table, (rows, md) => {
      apply(rows);
      if (md && md.fromCache === false && state.notice?.slow) state.notice = null;
      emit();
      done();
    }, (err) => {
      console.warn('watch', table, err);
      done();
    });
  });
}

function mergeRows(map, rows, norm = (x) => x) {
  const seen = new Set();
  for (const raw of rows) {
    if (!raw?.id) continue;
    const row = norm(raw);
    seen.add(row.id);
    const cur = map.get(row.id);
    if (!cur || (row.updatedAt || 0) >= (cur.updatedAt || 0)) map.set(row.id, row);
  }
  const now = Date.now();
  for (const id of [...map.keys()]) {
    if (seen.has(id)) continue;
    const t = recentLocal.get(id);
    if (t && now - t < 15000) continue;
    map.delete(id);
  }
}

export function mergeDeep(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') mergeDeep(target[k], v);
    else if (v !== undefined) target[k] = v;
  }
  return target;
}

// ---- books -----------------------------------------------------------------

export function normalizeBook(b) {
  return {
    id: b.id,
    title: b.title || 'Untitled',
    author: b.author || '',
    description: b.description || '',
    tags: Array.isArray(b.tags) ? b.tags : [],
    shelves: Array.isArray(b.shelves) ? b.shelves : [],
    rating: b.rating || 0,
    favorite: !!b.favorite,
    status: b.status || 'new', // new | reading | finished | dnf (did not finish: put down for good)
    pages: b.pages || 0,
    size: b.size || 0,
    fileName: b.fileName || '',
    fingerprint: b.fingerprint || null,
    addedAt: b.addedAt || Date.now(),
    updatedAt: b.updatedAt || 0,
    openedAt: b.openedAt || 0,
    finishedAt: b.finishedAt || 0,
    dnfAt: b.dnfAt || 0, // when it went on the Did not finish shelf; its progress is where you stopped
    progress: b.progress || { page: 1, percent: 0 },
    zoom: b.zoom ?? null,
    rotation: b.rotation || 0,
    textMode: typeof b.textMode === 'boolean' ? b.textMode : null, // null: follow the default
    cover: b.cover || { kind: 'auto', page: 1 },
    coverV: b.coverV || 0,
    coverAsset: b.coverAsset || null,
    fileAsset: b.fileAsset || null,
    fileState: b.fileState || 'local', // local | cloud | uploading | device
    fileNote: b.fileNote || null,
    password: b.password || null,
    sample: !!b.sample,
    voices: b.voices && typeof b.voices === 'object' ? b.voices : null, // the natural voice's cast: { cast: { name: { g, n, v } } }
  };
}

export function newBook(fields) {
  const now = Date.now();
  return normalizeBook({ id: uid(), addedAt: now, updatedAt: now, ...fields });
}

export function bookPercent(b) {
  if (!b) return 0;
  if (b.status === 'finished') return 100;
  if (!b.pages || b.status === 'new') return 0;
  const p = typeof b.progress?.percent === 'number' ? b.progress.percent : (b.progress?.page || 1) / b.pages;
  return clamp(Math.round(p * 100), 0, 100);
}

export const getBook = (id) => state.books.get(id) || null;

function persistBook(book) {
  if (!book) return Promise.resolve();
  recentLocal.set(book.id, Date.now());
  return meta.put('books', book).catch(reportSaveError);
}

export function addBookRecord(book) {
  state.books.set(book.id, book);
  emit();
  return persistBook(book);
}

export function updateBook(id, patch) {
  const b = state.books.get(id);
  if (!b) return Promise.resolve(null);
  const next = { ...b, ...patch, updatedAt: Date.now() };
  if (patch.status === 'finished' && b.status !== 'finished') next.finishedAt = Date.now();
  if (patch.status && patch.status !== 'finished') next.finishedAt = 0;
  // an undo can bring back the day a book was put down
  if (patch.status === 'dnf' && b.status !== 'dnf') next.dnfAt = patch.dnfAt || Date.now();
  if (patch.status && patch.status !== 'dnf') next.dnfAt = 0;
  state.books.set(id, next);
  emit();
  return persistBook(next).then(() => next);
}

const progressWriters = new Map();
/** Where the reader is in a book. Written a moment later, as it changes all the time; at once with now. */
export function setProgress(id, progress, { now: atOnce = false } = {}) {
  const b = state.books.get(id);
  if (!b) return;
  const now = Date.now();
  const next = { ...b, progress: { ...b.progress, ...progress, at: now }, openedAt: now, updatedAt: now };
  if (next.status === 'new') next.status = 'reading';
  state.books.set(id, next);
  emit();
  let w = progressWriters.get(id);
  if (!w) {
    w = debounce(() => persistBook(state.books.get(id)), 1500);
    progressWriters.set(id, w);
  }
  w();
  if (atOnce) w.flush();
}

export function flushAll() {
  progressWriters.forEach((w) => w.flush());
  persistSettings.flush();
}

const deletedSubs = new Set();
/** fn(id): a book was deleted (here, or on another device). */
export function onBookDeleted(fn) {
  deletedSubs.add(fn);
  return () => deletedSubs.delete(fn);
}

export async function deleteBook(id) {
  const b = state.books.get(id);
  if (!b) return;
  deletedSubs.forEach((f) => f(id));
  state.books.delete(id);
  recentLocal.delete(id);
  progressWriters.get(id)?.cancel();
  emit();
  const notes = await meta.where('notes', 'bookId', id).catch(() => []);
  for (const n of notes) await meta.delete('notes', n.id).catch(() => {});
  await meta.delete('books', id).catch(reportSaveError);
  await blobs.deleteBlob('files', id).catch(() => {});
  await blobs.deleteBlob('covers', id).catch(() => {});
  forgetCover(id);
  if (assets) {
    for (const a of [b.fileAsset, b.coverAsset]) if (a) assets.delete(a).catch(() => {});
  }
  state.notesRev++;
  emit();
}

// ---- files -------------------------------------------------------------------

async function upload(blob, type) {
  try {
    return await assets.upload(blob, { type });
  } catch (e) {
    if (e?.code === 'store_unavailable') {
      await sleep(1500);
      return assets.upload(blob, { type });
    }
    throw e;
  }
}

export async function storeBookFile(id, blob) {
  try { await blobs.putBlob('files', id, blob); } catch (e) { console.warn('local file cache failed', e); }
  if (state.mode !== 'cloud') return updateBook(id, { fileState: 'local' });
  if (!assets) return updateBook(id, { fileState: 'device', fileNote: 'no-upload' });
  if (blob.size > MAX_ASSET_BYTES) return updateBook(id, { fileState: 'device', fileNote: 'too-large' });
  await updateBook(id, { fileState: 'uploading', fileNote: null });
  try {
    const r = await upload(blob, 'application/pdf');
    if (!state.books.has(id)) { assets.delete(r.id).catch(() => {}); return null; }
    return updateBook(id, { fileState: 'cloud', fileAsset: r.id, fileNote: null });
  } catch (e) {
    console.warn('upload failed', e);
    const note = e?.code === 'quota_or_state' ? 'full' : e?.code === 'too_large' ? 'too-large' : 'error';
    return updateBook(id, { fileState: 'device', fileNote: note });
  }
}

async function resumeUploads() {
  if (state.mode !== 'cloud' || !assets) return;
  for (const b of state.books.values()) {
    if (b.fileState !== 'uploading' && !(b.fileState === 'device' && b.fileNote === 'error')) continue;
    const blob = await blobs.getBlob('files', b.id).catch(() => null);
    if (blob) storeBookFile(b.id, blob);
  }
}

export async function hasLocalFile(id) {
  return !!(await blobs.getBlob('files', id).catch(() => null));
}

export async function loadBookFile(book) {
  const local = await blobs.getBlob('files', book.id).catch(() => null);
  if (local) return local;
  if (book.fileAsset) {
    const res = await fetch(assetURL(book.fileAsset));
    if (res.ok) {
      const blob = await res.blob();
      blobs.putBlob('files', book.id, blob).catch(() => {});
      return blob;
    }
  }
  // A book restored from the Google Drive backup whose PDF hasn't come down yet (sync.js).
  if (remoteFileSource) return remoteFileSource(book);
  return null;
}

let remoteFileSource = null;
/** fn(book) → the PDF from another source, or null. Set by the Google Drive backup. */
export function setRemoteFileSource(fn) { remoteFileSource = fn; }

// ---- covers ------------------------------------------------------------------

const coverURLs = new Map(); // id -> { v, url }
const coverLoading = new Set();

export function coverSrc(book) {
  if (!book) return null;
  const v = book.coverV || 0;
  const c = coverURLs.get(book.id);
  if (c && c.v === v && c.url) return c.url;
  if (book.coverAsset) return assetURL(book.coverAsset);
  if (c && c.v === v) return null;
  if (!coverLoading.has(book.id)) {
    coverLoading.add(book.id);
    blobs.getBlob('covers', book.id).then((blob) => {
      coverLoading.delete(book.id);
      const prev = coverURLs.get(book.id);
      if (prev?.url) URL.revokeObjectURL(prev.url);
      coverURLs.set(book.id, { v, url: blob ? URL.createObjectURL(blob) : null });
      if (blob) emit();
    }).catch(() => coverLoading.delete(book.id));
  }
  return c?.url || null;
}

function forgetCover(id) {
  const c = coverURLs.get(id);
  if (c?.url) URL.revokeObjectURL(c.url);
  coverURLs.delete(id);
}

export async function setCover(id, blob, cover) {
  const b = state.books.get(id);
  if (!b) return;
  const v = (b.coverV || 0) + 1;
  try { await blobs.putBlob('covers', id, blob); } catch (e) { console.warn('cover cache failed', e); }
  forgetCover(id);
  coverURLs.set(id, { v, url: URL.createObjectURL(blob) });
  const patch = { coverV: v, cover: cover || b.cover };
  if (state.mode === 'cloud' && assets) {
    await updateBook(id, patch);
    try {
      const r = await upload(blob, blob.type === 'image/png' ? 'image/png' : 'image/jpeg');
      const old = state.books.get(id)?.coverAsset;
      if (!state.books.has(id)) { assets.delete(r.id).catch(() => {}); return; }
      await updateBook(id, { coverAsset: r.id });
      if (old && old !== r.id) assets.delete(old).catch(() => {});
    } catch (e) {
      console.warn('cover upload failed', e);
    }
    return;
  }
  await updateBook(id, patch);
}

export async function getCoverBlob(book) {
  const local = await blobs.getBlob('covers', book.id).catch(() => null);
  if (local) return local;
  if (book.coverAsset) {
    const res = await fetch(assetURL(book.coverAsset)).catch(() => null);
    if (res?.ok) return res.blob();
  }
  return null;
}

// ---- notes: highlights and bookmarks ---------------------------------------

export function getNotes(bookId) {
  return meta.where('notes', 'bookId', bookId).catch((e) => { console.warn(e); return []; });
}
export function getAllNotes() {
  return meta.getAll('notes');
}
export async function saveNote(note) {
  const n = { ...note, updatedAt: Date.now() };
  state.notesRev++;
  emit();
  await meta.put('notes', n).catch(reportSaveError);
  return n;
}
export async function deleteNote(id) {
  state.notesRev++;
  emit();
  await meta.delete('notes', id).catch(reportSaveError);
}

// ---- shelves -------------------------------------------------------------------

export function saveShelf(shelf) {
  const s = { createdAt: Date.now(), ...shelf, updatedAt: Date.now() };
  state.shelves.set(s.id, s);
  recentLocal.set(s.id, Date.now());
  emit();
  meta.put('shelves', s).catch(reportSaveError);
  return s;
}
export function createShelf(name) {
  return saveShelf({ id: uid(), name: name.trim() || t('New shelf') });
}
export async function deleteShelf(id) {
  state.shelves.delete(id);
  for (const b of [...state.books.values()]) {
    if (b.shelves.includes(id)) updateBook(b.id, { shelves: b.shelves.filter((x) => x !== id) });
  }
  if (state.settings.libraryFilter === 'shelf:' + id) setSettings({ libraryFilter: 'all' });
  emit();
  await meta.delete('shelves', id).catch(reportSaveError);
}

// ---- the To read list -------------------------------------------------------------
// Books you want to read but don't have yet: a title, maybe an author and a note.
// Newest first; "move to the top" gives one the highest order.

export function saveWant(want) {
  const w = { createdAt: Date.now(), order: Date.now(), author: '', note: '', ...want, updatedAt: Date.now() };
  state.wants.set(w.id, w);
  recentLocal.set(w.id, Date.now());
  emit();
  meta.put('wants', w).catch(reportSaveError);
  return w;
}
const topOrder = () => Math.max(Date.now(), ...[...state.wants.values()].map((w) => (w.order || 0) + 1));
/** Adds books to the list; several at once keep their order, the first at the top. */
export function addWants(items) {
  const out = [];
  const base = topOrder();
  items.forEach((it, i) => {
    const title = String(it.title || '').trim();
    if (!title) return;
    out.push(saveWant({ id: uid(), title, author: String(it.author || '').trim(), note: String(it.note || '').trim(), order: base + items.length - i }));
  });
  return out;
}
export function wantToTop(id) {
  const w = state.wants.get(id);
  if (w) saveWant({ ...w, order: topOrder() });
}
export async function deleteWant(id) {
  state.wants.delete(id);
  emit();
  await meta.delete('wants', id).catch(reportSaveError);
}
export const wantsInOrder = () => [...state.wants.values()].sort((a, b) => (b.order || 0) - (a.order || 0));

// ---- settings -----------------------------------------------------------------

let settingsAt = 0; // when the settings last changed on this device (or came from the Drive backup)
const persistSettings = debounce(() => {
  meta.put('kv', { key: 'settings', value: state.settings, updatedAt: settingsAt || Date.now() }).catch(reportSaveError);
}, 600);

export function setSettings(patch) {
  state.settings = mergeDeep(structuredClone(state.settings), patch);
  settingsAt = Date.now();
  emit();
  persistSettings();
}

export const settingsUpdatedAt = () => settingsAt;

/** Settings from the Google Drive backup, kept with the time they were changed. */
export function replaceSettings(next, at) {
  persistSettings.cancel();
  state.settings = next;
  settingsAt = at;
  emit();
  return meta.put('kv', { key: 'settings', value: next, updatedAt: at }).catch(reportSaveError);
}

// ---- reading time ------------------------------------------------------------

const dayCache = new Map();
let statsChain = Promise.resolve();

// Each device keeps its own record per day, so two devices never overwrite
// each other's minutes. Stats add them up.
export function addReading(bookId, ms, pages) {
  if (!(ms > 0) && !(pages > 0)) return statsChain;
  statsChain = statsChain.then(async () => {
    const day = dayKey();
    const id = `${day}_${state.deviceId}`;
    let rec = dayCache.get(id);
    if (!rec) rec = (await meta.get('days', id).catch(() => null)) || { id, day, device: state.deviceId, ms: 0, pages: 0, books: {} };
    const prevBook = rec.books?.[bookId] || { ms: 0, pages: 0 };
    rec = {
      ...rec,
      ms: (rec.ms || 0) + ms,
      pages: (rec.pages || 0) + pages,
      books: { ...(rec.books || {}), [bookId]: { ms: prevBook.ms + ms, pages: prevBook.pages + pages } },
      updatedAt: Date.now(),
    };
    dayCache.set(id, rec);
    state.statsRev++;
    emit();
    await meta.put('days', rec).catch(reportSaveError);
  }).catch((e) => console.warn(e));
  return statsChain;
}

export async function getDays() {
  const rows = await meta.getAll('days').catch(() => []);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [id, rec] of dayCache) byId.set(id, rec);
  return [...byId.values()];
}

// ---- backup restore helpers ---------------------------------------------------------

export async function restoreRecords({ notes = [], shelves = [], wants = [], days = [] }) {
  for (const w of wants) {
    if (!w?.id || !w.title) continue;
    const cur = state.wants.get(w.id);
    if (!cur || (w.updatedAt || 0) > (cur.updatedAt || 0)) saveWant(w);
  }
  for (const sh of shelves) {
    if (!sh?.id || !sh.name) continue;
    const cur = state.shelves.get(sh.id);
    if (!cur || (sh.updatedAt || 0) > (cur.updatedAt || 0)) saveShelf(sh);
  }
  for (const n of notes) {
    if (!n?.id || !state.books.has(n.bookId)) continue;
    await meta.put('notes', n).catch(reportSaveError);
  }
  for (const d of days) {
    if (!d?.id || !d.day) continue;
    const cur = dayCache.get(d.id) || await meta.get('days', d.id).catch(() => null);
    if (cur && (cur.ms || 0) >= (d.ms || 0)) continue;
    dayCache.set(d.id, d);
    await meta.put('days', d).catch(reportSaveError);
  }
  state.notesRev++;
  state.statsRev++;
  emit();
}

// ---- for the Google Drive backup (sync.js) ---------------------------------------------------
// Records from the backup are stored as they come: their updatedAt is kept, so wherever a
// record goes, its newest copy keeps winning.

/** Nothing of the reader's own yet: no books (the sample guide aside) and no To read list. */
export const isLibraryEmpty = () => ![...state.books.values()].some((b) => !b.sample) && state.wants.size === 0;

/** Stores a record from the backup without touching its updatedAt. Call syncApplied() after. */
export async function putSyncedRecord(table, rec) {
  if (table === 'books' || table === 'shelves' || table === 'wants') {
    state[table].set(rec.id, rec);
    recentLocal.set(rec.id, Date.now());
  } else if (table === 'days') {
    dayCache.set(rec.id, rec);
  }
  await meta.put(table, rec).catch(reportSaveError);
}

/** Removes a record that was deleted on another device; a book goes with its notes, PDF and cover. */
export async function dropSyncedRecord(table, id) {
  if (table === 'books') return deleteBook(id);
  if (table === 'shelves' || table === 'wants') state[table].delete(id);
  else if (table === 'days') dayCache.delete(id);
  await meta.delete(table, id).catch(() => {});
  return undefined;
}

/** Fields that only describe this device's copy (where its PDF is): no new updatedAt. */
export function setBookLocal(id, patch) {
  const b = state.books.get(id);
  if (!b) return Promise.resolve();
  const next = { ...b, ...patch };
  state.books.set(id, next);
  emit();
  return persistBook(next);
}

/** A cover image from the backup: shown at once, without changing the book's record. */
export async function storeCoverBlob(id, blob) {
  await blobs.putBlob('covers', id, blob);
  forgetCover(id);
  emit();
}

export function syncApplied() {
  state.notesRev++;
  state.statsRev++;
  emit();
}

export function dismissNotice() {
  state.notice = null;
  emit();
}

// ---- storage info --------------------------------------------------------------

export async function storageInfo() {
  const out = { mode: state.mode };
  try {
    const e = await navigator.storage?.estimate?.();
    if (e) { out.used = e.usage; out.quota = e.quota; }
  } catch { /* not supported */ }
  try { out.persisted = await navigator.storage?.persisted?.(); } catch { /* not supported */ }
  if (assets) {
    try { out.cloud = (await assets.list()).usage; } catch { /* not available */ }
  }
  return out;
}

export async function requestPersistence() {
  try { return !!(await navigator.storage?.persist?.()); } catch { return false; }
}

export async function deleteEverything() {
  const books = [...state.books.values()];
  for (const b of books) await deleteBook(b.id);
  for (const s of [...state.shelves.keys()]) await deleteShelf(s);
  for (const w of [...state.wants.keys()]) await deleteWant(w);
  const notes = await meta.getAll('notes').catch(() => []);
  for (const n of notes) await meta.delete('notes', n.id).catch(() => {});
  const days = await meta.getAll('days').catch(() => []);
  for (const d of days) await meta.delete('days', d.id).catch(() => {});
  dayCache.clear();
  persistSettings.cancel();
  state.settings = structuredClone(DEFAULT_SETTINGS);
  settingsAt = Date.now();
  await meta.put('kv', { key: 'settings', value: state.settings, updatedAt: settingsAt }).catch(() => {});
  if (blobs !== meta) await blobs.clear().catch(() => {});
  state.notesRev++;
  state.statsRev++;
  emit();
}
