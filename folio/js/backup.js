// Whole-library backups: one ZIP with every PDF, cover, note, shelf and
// reading-time record. Restoring merges into the current library.

import { makeZip, readZip } from './zip.js';
import {
  state, getAllNotes, getDays, loadBookFile, getCoverBlob, normalizeBook, addBookRecord,
  updateBook, storeBookFile, setCover, restoreRecords,
} from './store.js';
import { saveBlob } from './platform.js';
import { progressToast, confirmDialog } from './ui/overlay.js';
import { dayKey, plural } from './util.js';

const MANIFEST = 'folio-backup.json';

export async function exportBackup({ includeFiles = true } = {}) {
  const t = progressToast('Preparing your backup');
  try {
    const books = [...state.books.values()];
    const [notes, days] = await Promise.all([getAllNotes(), getDays()]);
    const entries = [];
    const strip = (b) => ({ ...b, fileAsset: null, coverAsset: null, fileState: 'local', fileNote: null });
    let missing = 0;
    for (const [i, b] of books.entries()) {
      t.update(`Packing ${i + 1} of ${books.length}: “${b.title}”`);
      if (includeFiles) {
        const file = await loadBookFile(b).catch(() => null);
        if (file) entries.push({ name: `files/${b.id}.pdf`, data: file });
        else missing++;
      }
      const cover = await getCoverBlob(b).catch(() => null);
      if (cover) entries.push({ name: `covers/${b.id}.${cover.type === 'image/png' ? 'png' : 'jpg'}`, data: cover });
    }
    const manifest = {
      app: 'folio',
      version: 1,
      exportedAt: Date.now(),
      includesFiles: includeFiles,
      books: books.map(strip),
      notes,
      shelves: [...state.shelves.values()],
      days,
      settings: state.settings,
    };
    entries.unshift({ name: MANIFEST, data: JSON.stringify(manifest) });
    t.update('Writing the backup file');
    const zip = await makeZip(entries);
    const ok = await saveBlob(zip, `Folio backup ${dayKey()}.zip`);
    if (!ok) { t.done(); return false; }
    t.done(`Backup saved: ${plural(books.length, 'book')}, ${plural(notes.length, 'note')}${missing ? `. ${missing} PDF${missing === 1 ? ' wasn’t' : 's weren’t'} on this device and ${missing === 1 ? 'was' : 'were'} left out.` : ''}`);
    return true;
  } catch (e) {
    console.error(e);
    t.fail(e?.message || 'The backup couldn’t be created.');
    return false;
  }
}

export async function importBackup(file) {
  let entries;
  let manifest;
  try {
    entries = await readZip(file);
    const m = entries.find((e) => e.name === MANIFEST);
    if (!m) throw new Error('This ZIP isn’t a Folio backup.');
    manifest = JSON.parse(await (await m.blob()).text());
    if (manifest?.app !== 'folio' || !Array.isArray(manifest.books)) throw new Error('This ZIP isn’t a Folio backup.');
  } catch (e) {
    await confirmDialog({ title: 'Can’t restore this file', message: e.message || 'This file isn’t a Folio backup.', confirmLabel: 'OK', cancelLabel: 'Close' });
    return false;
  }
  const incoming = manifest.books.length;
  const known = manifest.books.filter((b) => state.books.has(b.id)).length;
  const ok = await confirmDialog({
    title: `Restore ${plural(incoming, 'book')}?`,
    message: `${known ? `${plural(known, 'book')} already in your library will be updated where the backup is newer. ` : ''}Highlights, notes, shelves and reading time are merged in. Nothing in your library is deleted.`,
    confirmLabel: 'Restore',
  });
  if (!ok) return false;

  const t = progressToast('Restoring your backup');
  const byName = new Map(entries.map((e) => [e.name, e]));
  let added = 0;
  let updated = 0;
  try {
    for (const [i, raw] of manifest.books.entries()) {
      const b = normalizeBook(raw);
      t.update(`Restoring ${i + 1} of ${incoming}: “${b.title}”`);
      const cur = state.books.get(b.id);
      const fp = !cur && b.fingerprint ? [...state.books.values()].find((x) => x.fingerprint === b.fingerprint) : null;
      if (fp) continue; // same PDF already here under another id
      if (cur) {
        if ((b.updatedAt || 0) > (cur.updatedAt || 0)) {
          const { fileAsset, coverAsset, fileState, fileNote, ...meta } = b;
          await updateBook(b.id, meta);
          updated++;
        }
        continue;
      }
      await addBookRecord({ ...b, fileState: 'local' });
      added++;
      const coverEntry = byName.get(`covers/${b.id}.jpg`) || byName.get(`covers/${b.id}.png`);
      if (coverEntry) {
        const blob = await coverEntry.blob();
        await setCover(b.id, new Blob([blob], { type: coverEntry.name.endsWith('.png') ? 'image/png' : 'image/jpeg' }), b.cover);
      }
      const fileEntry = byName.get(`files/${b.id}.pdf`);
      if (fileEntry) {
        const blob = await fileEntry.blob();
        await storeBookFile(b.id, new File([blob], b.fileName || `${b.title}.pdf`, { type: 'application/pdf' }));
      } else {
        await updateBook(b.id, { fileState: 'device', fileNote: 'missing' });
      }
    }
    t.update('Restoring highlights, notes and stats');
    await restoreRecords({ notes: manifest.notes || [], shelves: manifest.shelves || [], days: manifest.days || [] });
    t.done(`Restored ${plural(added, 'book')}${updated ? `, updated ${updated}` : ''}`);
    return true;
  } catch (e) {
    console.error(e);
    t.fail('The restore stopped partway. Books restored so far were kept.');
    return false;
  }
}
