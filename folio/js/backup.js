// Whole-library backups: one ZIP with every PDF, cover, note, shelf and
// reading-time record. Restoring merges into the current library.

import { makeZip, readZip } from './zip.js';
import {
  state, getAllNotes, getDays, loadBookFile, getCoverBlob, normalizeBook, addBookRecord,
  updateBook, storeBookFile, setCover, restoreRecords,
} from './store.js';
import { saveBlob } from './platform.js';
import { progressToast, confirmDialog } from './ui/overlay.js';
import { t } from './i18n.js';
import { dayKey, plural } from './util.js';

const MANIFEST = 'folio-backup.json';

export async function exportBackup({ includeFiles = true } = {}) {
  const prog = progressToast(t('Preparing your backup'));
  try {
    const books = [...state.books.values()];
    const [notes, days] = await Promise.all([getAllNotes(), getDays()]);
    const entries = [];
    const strip = (b) => ({ ...b, fileAsset: null, coverAsset: null, fileState: 'local', fileNote: null });
    let missing = 0;
    for (const [i, b] of books.entries()) {
      prog.update(t('Packing {n} of {total}: “{title}”', { n: i + 1, total: books.length, title: b.title }));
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
      wants: [...state.wants.values()],
      days,
      settings: state.settings,
    };
    entries.unshift({ name: MANIFEST, data: JSON.stringify(manifest) });
    prog.update(t('Writing the backup file'));
    const zip = await makeZip(entries);
    const ok = await saveBlob(zip, `Bookden backup ${dayKey()}.zip`);
    if (!ok) { prog.done(); return false; }
    prog.done(t('Backup saved: {books}, {notes}', { books: plural(books.length, 'book'), notes: plural(notes.length, 'note') })
      + (missing ? '. ' + t(missing === 1 ? '{n} PDF wasn’t on this device and was left out.' : '{n} PDFs weren’t on this device and were left out.', { n: missing }) : ''));
    return true;
  } catch (e) {
    console.error(e);
    prog.fail(e?.message || t('The backup couldn’t be created.'));
    return false;
  }
}

export async function importBackup(file) {
  let entries;
  let manifest;
  try {
    entries = await readZip(file);
    const m = entries.find((e) => e.name === MANIFEST);
    if (!m) throw new Error(t('This ZIP isn’t a Bookden backup.'));
    manifest = JSON.parse(await (await m.blob()).text());
    if (manifest?.app !== 'folio' || !Array.isArray(manifest.books)) throw new Error(t('This ZIP isn’t a Bookden backup.'));
  } catch (e) {
    await confirmDialog({ title: t('Can’t restore this file'), message: e.message || t('This file isn’t a Bookden backup.'), confirmLabel: t('OK'), cancelLabel: t('Close') });
    return false;
  }
  const incoming = manifest.books.length;
  const known = manifest.books.filter((b) => state.books.has(b.id)).length;
  const ok = await confirmDialog({
    title: t('Restore {books}?', { books: plural(incoming, 'book', { object: true }) }),
    message: (known ? t('{books} already in your library will be updated where the backup is newer.', { books: plural(known, 'book') }) + ' ' : '')
      + t('Highlights, notes, shelves, your To read list and reading time are merged in. Nothing in your library is deleted.'),
    confirmLabel: t('Restore'),
  });
  if (!ok) return false;

  const prog = progressToast(t('Restoring your backup'));
  const byName = new Map(entries.map((e) => [e.name, e]));
  let added = 0;
  let updated = 0;
  try {
    for (const [i, raw] of manifest.books.entries()) {
      const b = normalizeBook(raw);
      prog.update(t('Restoring {n} of {total}: “{title}”', { n: i + 1, total: incoming, title: b.title }));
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
    prog.update(t('Restoring highlights, notes and stats'));
    await restoreRecords({ notes: manifest.notes || [], shelves: manifest.shelves || [], wants: manifest.wants || [], days: manifest.days || [] });
    prog.done(t('Restored {books}', { books: plural(added, 'book', { object: true }) }) + (updated ? t(', updated {n}', { n: updated }) : ''));
    return true;
  } catch (e) {
    console.error(e);
    prog.fail(t('The restore stopped partway. Books restored so far were kept.'));
    return false;
  }
}
