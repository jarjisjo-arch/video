// Bookden's backup in the reader's own Google Drive (the Android app only).
//
// What goes into Drive's hidden app folder, which only Bookden can open:
//   folio-library       books and where you are in them, highlights and notes, shelves, the To read
//                       list, reading time, settings, and what was deleted (gzipped JSON)
//   cover-<book id>     each book's cover
//   pdf-<book id>.pdf   each book's PDF, unless the reader turns that off
//
// Each phone keeps its whole library and merges the copy in Drive into it: for every record the
// newest change wins, a deletion wins over older changes, and reading time is kept per phone and day.
// So a phone that was offline for a week loses nothing, and a new phone gets everything back by
// connecting the same Google account. The sample guide stays on each phone and isn't backed up.

import { useState, useEffect } from './lib.js';
import {
  state, backends, getAllNotes, getDays, normalizeBook, mergeDeep, DEFAULT_SETTINGS, isLibraryEmpty,
  putSyncedRecord, dropSyncedRecord, storeCoverBlob, syncApplied, settingsUpdatedAt, replaceSettings,
  setRemoteFileSource, setBookLocal,
} from './store.js';
import * as gd from './gdrive.js';
import { nativeGoogle } from './native.js';
import { progressToast, toast } from './ui/overlay.js';
import { t } from './i18n.js';
import { hashString, plural } from './util.js';

const LIBRARY = 'folio-library';
const pdfName = (id) => `pdf-${id}.pdf`;
const coverName = (id) => `cover-${id}`;
const SYNCED = ['books', 'notes', 'shelves', 'wants', 'days'];
const KEEP_DELETIONS = 400 * 86400000; // a phone offline for longer may bring back what was deleted meanwhile
const DEBOUNCE = 45000; // after a change, wait this long for more…
const MAX_WAIT = 5 * 60000; // …but not longer than this. Leaving Bookden backs up at once.
const EVERY = 10 * 60000; // and look for changes from other phones this often while Bookden is open
const TOKEN_LIFE = 45 * 60000; // Google's tokens last an hour

// Fields that describe this phone's copy of a book, and settings that belong to one phone.
const LOCAL_BOOK = ['fileAsset', 'coverAsset', 'fileState', 'fileNote'];
const LOCAL_SETTINGS = [['tts', 'voice'], ['libraryFilter'], ['streak', 'reminder'], ['streak', 'reminderTime'], ['streak', 'asked']];

// ---- state ------------------------------------------------------------------------------------

// Saved (kv 'drive'): { account, name, pdfs, mobileData, libId, version, hash, lastSyncAt, coverWant: { bookId: coverV } }
let cfg = null;
let tombs = emptyTombs(); // saved (kv 'tombstones'): { table: { id: when it was deleted } }
const st = { busy: false, connecting: false, error: null, transfer: null, waitingWifi: false, pending: 0 };
let index = null; // name → Drive file, from the last full listing
let indexAt = 0;
let driveFull = false; // a PDF didn't fit this session
let token = '';
let tokenAt = 0;
let started = false;

const subs = new Set();
function changed() { subs.forEach((f) => f()); }

/** What the Settings screen shows. */
export function useDrive() {
  const [, set] = useState(0);
  useEffect(() => {
    const f = () => set((x) => x + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return driveStatus();
}

export function driveStatus() {
  return {
    available: !!nativeGoogle && state.mode === 'local',
    ready: started,
    connected: !!cfg?.account,
    account: cfg?.account || '',
    name: cfg?.name || '',
    pdfs: cfg?.pdfs !== false,
    mobileData: !!cfg?.mobileData,
    lastSyncAt: cfg?.lastSyncAt || 0,
    busy: st.busy,
    connecting: st.connecting,
    error: st.error,
    transfer: st.transfer,
    working: !!worker, // covers and PDFs being looked at or moved
    waitingWifi: st.waitingWifi,
    pending: st.pending,
  };
}

function emptyTombs() { return Object.fromEntries(SYNCED.map((k) => [k, {}])); }

async function loadSaved() {
  const { meta } = backends();
  const [c, tb] = await Promise.all([meta.get('kv', 'drive').catch(() => null), meta.get('kv', 'tombstones').catch(() => null)]);
  cfg = c?.value?.account ? { coverWant: {}, ...c.value } : null;
  tombs = emptyTombs();
  for (const k of SYNCED) Object.assign(tombs[k], tb?.value?.[k] || {});
  pruneTombs();
}

let saving = Promise.resolve();
function saveCfg() {
  const v = cfg ? structuredClone(cfg) : null;
  saving = saving.then(() => (v ? raw.put('kv', { key: 'drive', value: v }) : raw.del('kv', 'drive'))).catch((e) => console.warn('drive state', e));
  return saving;
}
function saveTombs() {
  const v = structuredClone(tombs);
  saving = saving.then(() => raw.put('kv', { key: 'tombstones', value: v })).catch((e) => console.warn('tombstones', e));
  return saving;
}
function pruneTombs() {
  const old = Date.now() - KEEP_DELETIONS;
  for (const k of SYNCED) for (const [id, ts] of Object.entries(tombs[k])) if (!(ts > old)) delete tombs[k][id];
}

// ---- noticing changes ---------------------------------------------------------------------------
// Every write to the library goes through the store's backend; watching it catches all of them,
// and a deletion is remembered so it can reach the other phones.

let raw = null; // the backend's own put and delete
let applying = 0; // writes that come from Drive aren't changes to send back
const quiet = new Set(); // 'table/id' removed because another phone deleted it

function watchWrites() {
  const { meta } = backends();
  const put = meta.put.bind(meta);
  const del = meta.delete.bind(meta);
  raw = { put, del };
  meta.put = (table, obj) => {
    const p = put(table, obj);
    if (SYNCED.includes(table) || (table === 'kv' && obj?.key === 'settings')) localChange();
    return p;
  };
  meta.delete = (table, key) => {
    const p = del(table, key);
    if (SYNCED.includes(table)) {
      if (!quiet.delete(`${table}/${key}`)) {
        tombs[table][key] = Date.now();
        saveTombs();
      }
      localChange();
    }
    return p;
  };
}

let timer = 0;
let pendingSince = 0;
function localChange() {
  if (!cfg?.account || applying) return;
  schedule(DEBOUNCE);
}
function schedule(delay) {
  const now = Date.now();
  if (!pendingSince) pendingSince = now;
  const at = Math.min(now + delay, pendingSince + MAX_WAIT);
  clearTimeout(timer);
  timer = setTimeout(fire, Math.max(0, at - now));
}
function fire() {
  clearTimeout(timer);
  timer = 0;
  pendingSince = 0;
  runSync().catch(() => {});
}

// ---- Google sign-in ---------------------------------------------------------------------------

const codeError = (code, message = code) => Object.assign(new Error(message), { code });
const sameAccount = (a, b) => (a || '').toLowerCase() === (b || '').toLowerCase();

async function newToken(interactive) {
  let r;
  try {
    r = await nativeGoogle.auth({ interactive, account: cfg?.account || '' });
  } catch (e) {
    const code = { network: 'offline', 'needs-consent': 'reconnect' }[e?.code] || e?.code || 'failed';
    throw codeError(code, e?.message);
  }
  if (!r?.token) throw codeError('failed');
  return r.token;
}

/** A token for the connected account, asking Google again when it's old. */
async function getToken() {
  if (token && Date.now() - tokenAt < TOKEN_LIFE) return token;
  const tk = await newToken(false);
  // With several Google accounts on the phone, make sure Drive is the one the backup is in.
  const who = await gd.about(tk);
  const email = who?.user?.emailAddress;
  if (email && cfg?.account && !sameAccount(email, cfg.account)) throw codeError('other-account');
  token = tk;
  tokenAt = Date.now();
  return token;
}

/** Runs fn(token); when Google turns the token down, once more with a fresh one. */
async function withDrive(fn) {
  const tk = await getToken();
  try {
    return await fn(tk);
  } catch (e) {
    if (e?.code !== 'auth') throw e;
    token = '';
    await nativeGoogle.clearToken(tk);
    return fn(await getToken());
  }
}

// ---- the library file -----------------------------------------------------------------------------

/** The same data always gives the same text, whatever order things were stored in. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined || typeof x === 'function' ? 'null' : stable(x))).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined && typeof v[k] !== 'function').map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
const fingerprint = (o) => { const s = stable(o); return `${hashString(s).toString(36)}.${s.length.toString(36)}`; };

const getPath = (o, path) => path.reduce((x, k) => (x == null ? undefined : x[k]), o);
function setPath(o, path, v) {
  let x = o;
  for (const k of path.slice(0, -1)) { if (!x[k] || typeof x[k] !== 'object') x[k] = {}; x = x[k]; }
  if (v === undefined) delete x[path[path.length - 1]]; else x[path[path.length - 1]] = v;
}
function sharedSettings(s) {
  const out = structuredClone(s || {});
  for (const p of LOCAL_SETTINGS) setPath(out, p, undefined);
  return out;
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function stripBook(b) {
  const out = normalizeBook(b);
  for (const k of LOCAL_BOOK) delete out[k];
  return out;
}

/** The library as it is stored in Drive (minus when and where it was saved). */
function canonical({ books = [], notes = [], shelves = [], wants = [], days = [], settings = null, settingsAt = 0, tombstones = {} }) {
  const bs = books.filter((b) => b?.id && !b.sample).map(stripBook).sort(byId);
  const ids = new Set(bs.map((b) => b.id));
  const old = Date.now() - KEEP_DELETIONS;
  const tb = {};
  for (const k of SYNCED) {
    tb[k] = {};
    for (const [id, ts] of Object.entries(tombstones?.[k] || {})) if (ts > old) tb[k][id] = ts;
  }
  return {
    books: bs,
    notes: notes.filter((n) => n?.id && ids.has(n.bookId)).sort(byId),
    shelves: shelves.filter((x) => x?.id).sort(byId),
    wants: wants.filter((x) => x?.id).sort(byId),
    days: days.filter((x) => x?.id && x.day).sort(byId),
    settings: settings ? sharedSettings(settings) : null,
    settingsAt: settings ? settingsAt || 0 : 0,
    tombstones: tb,
  };
}

async function localLibrary() {
  const [notes, days] = await Promise.all([getAllNotes().catch(() => []), getDays()]);
  return canonical({
    books: [...state.books.values()], notes, shelves: [...state.shelves.values()], wants: [...state.wants.values()], days,
    settings: state.settings, settingsAt: settingsUpdatedAt(), tombstones: tombs,
  });
}

async function pack(lib) {
  const json = JSON.stringify({ app: 'folio', kind: 'library', format: 1, savedAt: Date.now(), device: state.deviceId, ...lib });
  if (typeof CompressionStream === 'function') {
    try {
      const gz = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
      return new Blob([gz], { type: 'application/gzip' });
    } catch { /* send it as it is */ }
  }
  return new Blob([json], { type: 'application/json' });
}

async function unpack(blob) {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  let text;
  if (head[0] === 0x1f && head[1] === 0x8b) {
    text = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  } else text = await blob.text();
  const j = JSON.parse(text);
  if (j?.app !== 'folio' || j.kind !== 'library' || !Array.isArray(j.books)) throw codeError('bad-backup', 'This isn’t a Bookden library');
  if (j.format > 1) throw codeError('update-app', 'The backup was made by a newer Bookden');
  return j;
}

// ---- merging a library from Drive -------------------------------------------------------------------

const newerOrSame = (a, b) => (a?.updatedAt || 0) >= (b?.updatedAt || 0);
const deadAt = (table, id) => tombs[table][id] || 0;
const union = (a = [], b = [], keep) => [...new Set([...(a || []), ...(b || [])])].sort().slice(-keep);
const earliest = (a, b) => [a, b].filter(Boolean).sort()[0] || '';

function mergeSettings(local, remote, remoteWins) {
  const base = remoteWins ? mergeDeep(structuredClone(DEFAULT_SETTINGS), sharedSettings(remote)) : structuredClone(local);
  if (remoteWins) for (const p of LOCAL_SETTINGS) setPath(base, p, structuredClone(getPath(local, p)));
  const other = remoteWins ? local : remote;
  // the streak's history from both phones
  base.streak.frozen = union(base.streak?.frozen, other?.streak?.frozen, 120);
  base.streak.awarded = union(base.streak?.awarded, other?.streak?.awarded, 30);
  base.streak.since = earliest(base.streak?.since, other?.streak?.since);
  return base;
}

async function applyLibrary(r, { restore = false } = {}) {
  applying++;
  try {
    // deletions from everywhere
    let tombsChanged = false;
    for (const k of SYNCED) {
      for (const [id, ts] of Object.entries(r.tombstones?.[k] || {})) {
        if (ts > (tombs[k][id] || 0)) { tombs[k][id] = ts; tombsChanged = true; }
      }
    }
    if (tombsChanged) await saveTombs();
    const drop = async (table, id) => { quiet.add(`${table}/${id}`); await dropSyncedRecord(table, id); };

    // books
    let added = 0;
    for (const raw0 of r.books || []) {
      if (!raw0?.id || raw0.sample) continue;
      const rb = normalizeBook(raw0);
      if (deadAt('books', rb.id) >= rb.updatedAt) continue;
      const cur = state.books.get(rb.id);
      if (cur && newerOrSame(cur, rb)) continue;
      const keep = cur ? Object.fromEntries(LOCAL_BOOK.map((k) => [k, cur[k]])) : { fileAsset: null, coverAsset: null, fileState: 'local', fileNote: null };
      if (rb.coverV > (cur?.coverV || 0)) cfg.coverWant[rb.id] = rb.coverV;
      if (!cur) added++;
      await putSyncedRecord('books', { ...rb, ...keep });
    }
    for (const [id, ts] of Object.entries(tombs.books)) {
      const cur = state.books.get(id);
      if (cur && !cur.sample && ts >= (cur.updatedAt || 0)) { delete cfg.coverWant[id]; await drop('books', id); }
    }

    // shelves and the To read list
    for (const table of ['shelves', 'wants']) {
      for (const rec of r[table] || []) {
        if (!rec?.id || deadAt(table, rec.id) >= (rec.updatedAt || 0)) continue;
        const cur = state[table].get(rec.id);
        if (cur && newerOrSame(cur, rec)) continue;
        await putSyncedRecord(table, rec);
      }
      for (const [id, ts] of Object.entries(tombs[table])) {
        const cur = state[table].get(id);
        if (cur && ts >= (cur.updatedAt || 0)) await drop(table, id);
      }
    }

    // highlights, bookmarks and notes
    const notes = new Map((await getAllNotes().catch(() => [])).map((n) => [n.id, n]));
    for (const n of r.notes || []) {
      if (!n?.id || !state.books.has(n.bookId) || deadAt('notes', n.id) >= (n.updatedAt || 0)) continue;
      const cur = notes.get(n.id);
      if (cur && newerOrSame(cur, n)) continue;
      await putSyncedRecord('notes', n);
    }
    for (const [id, ts] of Object.entries(tombs.notes)) {
      const cur = notes.get(id);
      if (cur && ts >= (cur.updatedAt || 0)) await drop('notes', id);
    }

    // reading time: each phone's own record for each day
    const days = new Map((await getDays()).map((d) => [d.id, d]));
    for (const d of r.days || []) {
      if (!d?.id || !d.day || deadAt('days', d.id) >= (d.updatedAt || 0)) continue;
      const cur = days.get(d.id);
      if (cur && ((cur.updatedAt || 0) > (d.updatedAt || 0) || ((cur.updatedAt || 0) === (d.updatedAt || 0) && (cur.ms || 0) >= (d.ms || 0)))) continue;
      await putSyncedRecord('days', d);
    }
    for (const [id, ts] of Object.entries(tombs.days)) {
      const cur = days.get(id);
      if (cur && ts >= (cur.updatedAt || 0)) await drop('days', id);
    }

    // settings: the newest win (on a new phone, the backup's), keeping each phone's own
    if (r.settings) {
      const localAt = settingsUpdatedAt();
      const remoteAt = r.settingsAt || 0;
      const remoteWins = restore || remoteAt > localAt;
      const merged = mergeSettings(state.settings, r.settings, remoteWins);
      const same = (a, b) => stable(sharedSettings(a)) === stable(sharedSettings(b));
      if (remoteWins) await replaceSettings(merged, same(merged, r.settings) ? remoteAt : Date.now());
      else if (!same(merged, state.settings)) await replaceSettings(merged, Date.now());
    }
    await saveCfg();
    syncApplied();
    return { added };
  } finally {
    applying--;
  }
}

// ---- one round with Drive ---------------------------------------------------------------------------

let running = null;
let again = false;
let firstRound = true;

/** Backs up now (and picks up changes from other phones). Resolves when done; never rejects. */
export function runSync(opts = {}) {
  if (!cfg?.account) return Promise.resolve(null);
  if (running) { again = true; return running; }
  clearTimeout(timer);
  timer = 0;
  pendingSince = 0;
  running = (async () => {
    let result = null;
    try {
      do {
        again = false;
        result = await syncOnce(opts);
        opts = {};
      } while (again && cfg?.account);
    } finally {
      running = null;
    }
    return result;
  })();
  return running;
}

async function syncOnce({ restore = false, full = false } = {}) {
  if (navigator.onLine === false) { setError('offline'); return null; }
  st.busy = true;
  changed();
  try {
    const out = await withDrive(async (tk) => {
      // 1. The library in Drive: merge it in if another phone changed it.
      const found = (await gd.list(tk, { name: LIBRARY })).sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
      let lib = found[0] || null;
      const extra = found.slice(1); // two phones that connected at the same moment
      let remoteHash = lib && lib.id === cfg.libId && lib.version === cfg.version ? cfg.hash : null;
      let added = 0;
      const pulled = !!lib && (restore || remoteHash == null || extra.length > 0);
      if (pulled) {
        // Read them all before changing anything. One that can't be read is left alone, and
        // nothing is written over it: it may be the only copy of someone's library.
        const libs = [];
        for (const f of found) {
          let r = null;
          for (let attempt = 0; !r; attempt++) {
            try {
              r = await unpack(await gd.download(tk, f.id));
            } catch (e) {
              if (e instanceof gd.DriveError || e?.code === 'update-app') throw e;
              if (attempt >= 1) throw codeError('bad-backup', e?.message); // read twice, the same both times
            }
          }
          libs.push(r);
        }
        for (const [i, r] of libs.entries()) added += (await applyLibrary(r, { restore: restore && i === 0 })).added;
        remoteHash = fingerprint(canonical(libs[0]));
      }

      // 2. This phone's library, if it differs from what's in Drive.
      const local = await localLibrary();
      const hash = fingerprint(local);
      const pushed = !lib || hash !== remoteHash;
      if (pushed) {
        const blob = await pack(local);
        lib = lib ? await gd.update(tk, lib.id, { blob, mime: blob.type }) : await gd.create(tk, { name: LIBRARY, blob, mime: blob.type });
      }
      for (const f of extra) await gd.remove(tk, f.id);
      cfg.libId = lib.id;
      cfg.version = lib.version;
      cfg.hash = hash;
      cfg.lastSyncAt = Date.now();

      // 3. Covers and PDFs: what Drive has, and the files of books deleted everywhere. Listed again
      // when something changed, and now and then while a cover or PDF is still on its way.
      const waiting = (Object.keys(cfg.coverWant).length > 0 || st.pending > 0) && Date.now() - indexAt > 120000;
      if (full || firstRound || pulled || pushed || !index || waiting) {
        index = new Map();
        const dupes = [];
        const all = (await gd.list(tk)).sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
        for (const f of all) {
          if (f.name === LIBRARY) continue;
          if (index.has(f.name)) dupes.push(f); else index.set(f.name, f); // two phones uploaded the same PDF
        }
        for (const [name, f] of index) {
          const id = /^(?:pdf|cover)-(.+?)(?:\.pdf)?$/.exec(name)?.[1];
          if (id && tombs.books[id] && !state.books.has(id)) { await gd.remove(tk, f.id); index.delete(name); }
        }
        for (const f of dupes) await gd.remove(tk, f.id);
        firstRound = false;
        indexAt = Date.now();
      }
      await saveCfg();
      return { existed: found.length > 0, added, pushed };
    });
    setError(driveFull ? 'drive-full' : null);
    kickTransfers();
    return out;
  } catch (e) {
    console.warn('Drive backup', e);
    setError(e?.code || 'failed');
    return null;
  } finally {
    st.busy = false;
    changed();
  }
}

function setError(code) {
  if (code === 'auth') code = 'reconnect';
  if (st.error === code) return;
  st.error = code;
  changed();
}

// ---- covers and PDFs, one at a time ------------------------------------------------------------------

let worker = null;
let rerun = false;
const failed = new Set(); // transfers that failed: tried again after the next round with Drive
const inflight = new Map(); // book id → a PDF on its way down

const onMobileData = () => {
  const c = navigator.connection;
  return !!c && (c.type === 'cellular' || c.saveData === true);
};

function kickTransfers() {
  if (!cfg?.account || !index) return;
  if (worker) { rerun = true; return; }
  worker = (async () => {
    try {
      do {
        rerun = false;
        await transferPass();
      } while (rerun && cfg?.account);
    } finally {
      worker = null;
      st.transfer = null;
      changed();
    }
  })();
}

async function planTransfers() {
  const { blobs } = backends();
  const [files, covers] = await Promise.all([blobs.blobKeys('files'), blobs.blobKeys('covers')].map((p) => p.then((k) => new Set(k)).catch(() => new Set())));
  const books = [...state.books.values()].filter((b) => !b.sample);
  const jobs = { coverUp: [], coverDown: [], pdfUp: [], pdfDown: [] };
  for (const b of books) {
    const f = index.get(coverName(b.id));
    const v = Number(f?.appProperties?.v || 0);
    let want = cfg.coverWant[b.id];
    if (want != null && b.coverV > want) { delete cfg.coverWant[b.id]; want = undefined; } // changed here since
    if (want != null) { if (f && v >= want) jobs.coverDown.push({ b, f }); } else if (covers.has(b.id) && b.coverV > v) jobs.coverUp.push({ b, f });
    const p = index.get(pdfName(b.id));
    if (files.has(b.id)) { if (!p && cfg.pdfs !== false) jobs.pdfUp.push({ b }); } else if (p) jobs.pdfDown.push({ b, f: p });
  }
  return jobs;
}

async function transferPass() {
  const jobs = await planTransfers();
  const pdfOK = !!cfg.mobileData || !onMobileData();
  st.waitingWifi = !pdfOK && (jobs.pdfUp.length + jobs.pdfDown.length) > 0;
  const run = [
    ...jobs.coverUp.map((j) => ({ ...j, kind: 'cover-up' })),
    ...jobs.coverDown.map((j) => ({ ...j, kind: 'cover-down' })),
    ...(pdfOK ? jobs.pdfUp.map((j) => ({ ...j, kind: 'pdf-up' })) : []),
    ...(pdfOK ? jobs.pdfDown.map((j) => ({ ...j, kind: 'pdf-down' })) : []),
  ].filter((j) => !failed.has(`${j.kind}/${j.b.id}`));
  st.pending = run.length;
  changed();
  const pdfUps = run.filter((j) => j.kind === 'pdf-up').length;
  const pdfDowns = run.filter((j) => j.kind === 'pdf-down').length;
  let ups = 0;
  let downs = 0;
  for (const job of run) {
    if (!cfg?.account) return;
    if (!state.books.has(job.b.id)) continue;
    const isUp = job.kind === 'pdf-up';
    if (isUp) ups++;
    if (job.kind === 'pdf-down') downs++;
    st.transfer = job.kind.startsWith('pdf')
      ? { kind: isUp ? 'up' : 'down', n: isUp ? ups : downs, total: isUp ? pdfUps : pdfDowns, title: job.b.title, sent: 0, size: 0 }
      : { kind: 'covers' };
    changed();
    try {
      await withDrive((tk) => runJob(tk, job));
    } catch (e) {
      console.warn('Drive transfer', job.kind, e);
      failed.add(`${job.kind}/${job.b.id}`);
      if (e?.code === 'drive-full') { driveFull = true; setError('drive-full'); return; }
      if (e?.code === 'offline' || e?.code === 'reconnect' || e?.code === 'other-account' || e?.code === 'auth') { failed.delete(`${job.kind}/${job.b.id}`); setError(e.code); return; }
    }
    st.pending = Math.max(0, st.pending - 1);
  }
}

let lastTick = 0;
function progress(sent, size) {
  if (!st.transfer) return;
  st.transfer = { ...st.transfer, sent, size };
  const now = Date.now();
  if (now - lastTick > 400 || sent >= size) { lastTick = now; changed(); }
}

async function runJob(tk, { kind, b, f }) {
  const { blobs } = backends();
  if (kind === 'cover-up') {
    const blob = await blobs.getBlob('covers', b.id).catch(() => null);
    if (!blob) return;
    const appProperties = { folio: 'cover', book: b.id, v: String(b.coverV || 0) };
    const out = f ? await gd.update(tk, f.id, { blob, appProperties }) : await gd.create(tk, { name: coverName(b.id), blob, appProperties });
    index.set(coverName(b.id), { ...f, ...out, appProperties });
  } else if (kind === 'cover-down') {
    const blob = await gd.download(tk, f.id);
    if (state.books.has(b.id) && blob?.size) await storeCoverBlob(b.id, blob);
    delete cfg.coverWant[b.id];
    await saveCfg();
  } else if (kind === 'pdf-up') {
    const blob = await blobs.getBlob('files', b.id).catch(() => null);
    if (!blob) return;
    const out = await gd.create(tk, { name: pdfName(b.id), blob, mime: 'application/pdf', appProperties: { folio: 'pdf', book: b.id } }, progress);
    if (!state.books.has(b.id)) { await gd.remove(tk, out.id); return; }
    index.set(pdfName(b.id), out);
    if (driveFull) { driveFull = false; setError(null); }
  } else if (kind === 'pdf-down') {
    await fetchPdf(tk, b, f, progress);
  }
}

/** Downloads a book's PDF to this phone; a second call for the same book joins the first. */
function fetchPdf(tk, book, file, onProgress) {
  let job = inflight.get(book.id);
  if (!job) {
    const listeners = new Set();
    const promise = (async () => {
      const got = await gd.download(tk, file.id, (a, b) => listeners.forEach((fn) => fn(a, b)));
      const pdf = got.type === 'application/pdf' ? got : new Blob([got], { type: 'application/pdf' });
      if (state.books.has(book.id)) {
        await backends().blobs.putBlob('files', book.id, pdf);
        const cur = state.books.get(book.id);
        if (cur && (cur.fileState !== 'local' || cur.fileNote)) await setBookLocal(book.id, { fileState: 'local', fileNote: null });
      }
      return pdf;
    })().finally(() => inflight.delete(book.id));
    job = { promise, listeners };
    inflight.set(book.id, job);
  }
  if (onProgress) job.listeners.add(onProgress);
  return job.promise;
}

/** A book opened before its PDF came down: fetch it now, with the progress showing. */
async function pdfFromDrive(book) {
  if (!cfg?.account || book.sample) return null;
  const title = book.title;
  const prog = progressToast(t('Downloading “{title}” from Google Drive', { title }));
  try {
    const file = index?.get(pdfName(book.id)) || (await withDrive((tk) => gd.list(tk, { name: pdfName(book.id) })))[0];
    if (!file) { prog.done(); return null; }
    let last = -1;
    const blob = await withDrive((tk) => fetchPdf(tk, book, file, (got, total) => {
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct !== last) { last = pct; prog.update(t('Downloading “{title}” from Google Drive: {pct}%', { title, pct })); }
    }));
    prog.done();
    return blob;
  } catch (e) {
    prog.done();
    console.warn('PDF from Drive', e);
    throw new Error(e?.code === 'offline'
      ? t('This book’s PDF is in your Google Drive backup. Connect to the internet to download it.')
      : t('Couldn’t download this book’s PDF from Google Drive. Try again in a moment.'));
  }
}

// ---- connecting and disconnecting ------------------------------------------------------------------

/** Opens Google's account and permission screens, then backs up (or, on an empty library, restores). */
export async function connectDrive() {
  if (!nativeGoogle || st.connecting) return false;
  st.connecting = true;
  st.error = null;
  changed();
  try {
    const tk = await newToken(true);
    const who = await gd.about(tk);
    const account = who?.user?.emailAddress || cfg?.account || '';
    if (!account) throw codeError('failed');
    const same = cfg?.account && sameAccount(cfg.account, account);
    cfg = {
      pdfs: true, mobileData: false, ...(same ? cfg : {}),
      account, name: who?.user?.displayName || '', coverWant: same ? cfg.coverWant || {} : {},
      ...(same ? {} : { libId: '', version: '', hash: '', lastSyncAt: 0 }),
    };
    token = tk;
    tokenAt = Date.now();
    index = null;
    firstRound = true;
    failed.clear();
    driveFull = false;
    await saveCfg();
    const restore = isLibraryEmpty();
    const r = await runSync({ restore, full: true });
    if (!r) return true; // the error shows in Settings
    const pdfsLater = onMobileData() && !cfg.mobileData;
    if (r.added) {
      toast(t('Restored {books} from Google Drive.', { books: plural(r.added, 'book', { object: true }) }) + ' '
        + t(pdfsLater ? 'PDFs download on Wi-Fi, or when you open a book.' : 'PDFs are downloading.'), { kind: 'ok', duration: 7000 });
    } else {
      toast(r.existed && !restore ? t('Connected. Your library and the backup in Google Drive were combined.') : t('Connected. Bookden is backing up to Google Drive.'), { kind: 'ok', duration: 6000 });
    }
    return true;
  } catch (e) {
    console.warn('Drive connect', e);
    if (e?.code !== 'cancelled') setError(e?.code === 'auth' ? 'reconnect' : e?.code || 'failed');
    return false;
  } finally {
    st.connecting = false;
    changed();
  }
}

/** Stops backing up and withdraws Bookden's access to the account. The backup stays in Drive. */
export async function disconnectDrive() {
  if (!cfg) return;
  const account = cfg.account;
  const tk = token;
  cfg = null;
  token = '';
  index = null;
  st.error = null;
  st.waitingWifi = false;
  st.pending = 0;
  clearTimeout(timer);
  timer = 0;
  await saveCfg();
  changed();
  await nativeGoogle.signOut(tk, account);
}

/** Deletes everything Bookden keeps in Drive, then disconnects. */
export async function deleteDriveBackup() {
  if (!cfg?.account) return false;
  const prog = progressToast(t('Deleting the backup from Google Drive'));
  try {
    await withDrive(async (tk) => {
      const all = await gd.list(tk);
      for (const [i, f] of all.entries()) {
        prog.update(t('Deleting the backup from Google Drive: {n} of {total}', { n: i + 1, total: all.length }));
        await gd.remove(tk, f.id);
      }
    });
    await disconnectDrive();
    prog.done(t('The backup was deleted from Google Drive.'));
    return true;
  } catch (e) {
    console.warn('Drive delete', e);
    prog.fail(t('Couldn’t delete the backup. Check your internet connection and try again.'));
    return false;
  }
}

export function setDriveOptions(patch) {
  if (!cfg) return;
  cfg = { ...cfg, ...patch };
  saveCfg();
  changed();
  failed.clear();
  kickTransfers();
}

/** The Back up now button: everything again, including what failed earlier. */
export function backUpNow() {
  failed.clear();
  driveFull = false;
  return runSync({ full: true });
}

// ---- starting up --------------------------------------------------------------------------------------

export async function startDriveSync() {
  if (!nativeGoogle || state.mode !== 'local' || started) return;
  watchWrites();
  await loadSaved();
  started = true;
  setRemoteFileSource(pdfFromDrive);
  changed();
  document.addEventListener('visibilitychange', () => {
    if (!cfg?.account) return;
    if (document.visibilityState === 'hidden') { if (timer) fire(); }
    else if (Date.now() - (cfg.lastSyncAt || 0) > 60000) runSync();
  });
  addEventListener('online', () => { if (cfg?.account) { failed.clear(); schedule(1500); } });
  navigator.connection?.addEventListener?.('change', () => { if (cfg?.account) kickTransfers(); });
  setInterval(() => { if (cfg?.account && document.visibilityState === 'visible') runSync(); }, EVERY);
  if (cfg?.account) setTimeout(() => runSync(), 2500);
}

// ---- what errors say -----------------------------------------------------------------------------------

/** { text, action: 'reconnect' | 'retry' | null } for an error code. */
export function driveErrorText(code, account = '') {
  switch (code) {
    case 'offline': return { text: t('No internet connection. Bookden backs up when you’re online again.'), action: null };
    case 'reconnect': return { text: t('Google needs you to sign in again before Bookden can back up.'), action: 'reconnect' };
    case 'other-account': return { text: t('Google offered a different account than {account}. Reconnect and choose {account}.', { account }), action: 'reconnect' };
    case 'not-configured': return { text: t('Google turned down the sign-in: this copy of Bookden isn’t registered in Google Cloud yet. Follow the setup steps for the Google Drive backup, then try again.'), action: null };
    case 'api-disabled': return { text: t('The Google Drive API is turned off in Bookden’s Google Cloud project. Turn it on there, then try again.'), action: 'retry' };
    case 'no-permission': return { text: t('Bookden wasn’t given permission to keep its backup in your Drive. Connect again and allow it.'), action: 'reconnect' };
    case 'drive-full': return { text: t('Your Google Drive is full. Some PDFs weren’t backed up. Free up space in Drive, or turn off PDF backup.'), action: 'retry' };
    case 'no-play-services': return { text: t('Google sign-in needs Google Play services, which this phone doesn’t have.'), action: null };
    case 'bad-backup': return { text: t('Bookden can’t read the backup in this Google account, so it left it untouched. To start again, delete the backup from Drive, then connect again.'), action: null };
    case 'update-app': return { text: t('The backup was made by a newer version of Bookden. Update Bookden on this phone to keep backing up.'), action: null };
    default: return { text: t('Couldn’t reach Google Drive. Bookden will try again later.'), action: 'retry' };
  }
}
