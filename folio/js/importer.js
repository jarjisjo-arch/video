// Adding PDFs to the library: read metadata, make a cover, store the file.

import { openPdf, readMeta, renderPageCanvas } from './pdf.js';
import { composeAutoCover, designCoverBlob, clothFor } from './covers.js';
import { state, newBook, addBookRecord, setCover, storeBookFile, getBook, updateBook } from './store.js';
import { cleanTitle, cleanAuthor, isJunkTitle, titleFromFilename, plural } from './util.js';
import { progressToast, promptDialog, confirmDialog, toast } from './ui/overlay.js';
import { MAX_ASSET_BYTES } from './platform.js';
import { t } from './i18n.js';

const userError = (message) => Object.assign(new Error(message), { user: true });

async function looksLikePdf(file) {
  if (!file || !file.size) return false;
  try {
    const head = await file.slice(0, 1024).text();
    return head.includes('%PDF');
  } catch {
    return /\.pdf$/i.test(file.name || '') || file.type === 'application/pdf';
  }
}

export function askPasswordFor(name, onRemember) {
  return async (retry) => {
    const r = await promptDialog({
      title: t(retry ? 'That password didn’t work' : 'This PDF is locked'),
      message: t(retry ? 'Try the password for “{name}” again.' : 'Enter the password for “{name}”.', { name }),
      label: t('Password'),
      type: 'password',
      confirmLabel: t('Unlock'),
      checkbox: onRemember ? t('Remember this password') : null,
    });
    if (!r) return null;
    onRemember?.(r.checked);
    return r.value;
  };
}

function doneMessage(book) {
  if (!book) return t('Added');
  const v = { title: book.title };
  if (state.mode !== 'cloud') return t('Added “{title}”', v);
  if (book.fileState === 'cloud') return t('Added “{title}” to your library', v);
  if (book.fileNote === 'too-large') return t('Added “{title}”. Files over 20 MB stay on this device.', v);
  if (book.fileNote === 'full') return t('Added “{title}” on this device. Your cloud storage is full.', v);
  if (book.fileNote === 'no-upload') return t('Added “{title}” on this device.', v);
  return t('Added “{title}” on this device. Uploading didn’t work, so Bookden will try again next time.', v);
}

/**
 * Adds PDFs to the library. For a single file, `as` gives the book's title and author (the To read
 * list knows them better than the PDF does), and `action(book)` a button on the message that says it was added.
 */
export async function importFiles(fileList, { onAdded, as, action } = {}) {
  const files = [...(fileList || [])].filter(Boolean);
  const added = [];
  const batch = files.length > 1;
  const many = batch ? progressToast(t('Adding {books}', { books: plural(files.length, 'book', { object: true }) })) : null;
  let failed = 0;
  let dups = 0;
  for (const [i, file] of files.entries()) {
    const prog = batch ? quiet(many, t('Adding {n} of {total}: “{name}”', { n: i + 1, total: files.length, name: file.name })) : progressToast(t('Adding “{name}”', { name: file.name }));
    try {
      const r = batch ? await importOne(file, prog) : await importOne(file, prog, as, action);
      if (r?.book) {
        added.push(r.book);
        if (r.duplicate) dups++;
        onAdded?.(r.book, r.duplicate);
      }
    } catch (e) {
      failed++;
      if (e?.code === 'cancelled') prog.done(t('Skipped “{name}”', { name: file.name }));
      else if (e?.user || e?.code === 'invalid') prog.fail(e.message);
      else {
        console.error(e);
        prog.fail(t('Couldn’t add “{name}”. The file may be damaged.', { name: file.name }));
      }
    }
  }
  if (batch) {
    const n = added.length - dups;
    const parts = [];
    if (n) parts.push(t('Added {books}', { books: plural(n, 'book', { object: true }) }));
    if (dups) parts.push(t('{books} already in your library', { books: plural(dups, 'book was', 'books were') }));
    if (failed) parts.push(t('{n} couldn’t be added', { n: failed }));
    many.done(parts.join('. '));
  }
  return added;
}

// Within a batch, per-file progress updates the shared toast and only
// errors get a toast of their own.
function quiet(many, text) {
  many.update(text);
  return {
    update: (x) => many.update(x),
    done: () => {},
    fail: (x) => toast(x, { kind: 'error', duration: 8000 }),
  };
}

async function importOne(file, prog, extra = {}, action = null) {
  if (!(await looksLikePdf(file))) throw userError(t('“{name}” isn’t a PDF.', { name: file.name }));
  let remember = false;
  const { doc, password } = await openPdf(file, { askPassword: askPasswordFor(file.name, (v) => { remember = v; }) });
  try {
    const meta = await readMeta(doc);
    if (meta.fingerprint) {
      const dup = [...state.books.values()].find((b) => b.fingerprint === meta.fingerprint);
      if (dup) {
        prog.done(t('“{title}” is already in your library', { title: dup.title }));
        return { book: dup, duplicate: true };
      }
    }
    let title = cleanTitle(meta.title);
    if (isJunkTitle(title)) title = titleFromFilename(file.name);
    if (extra.title) title = extra.title;
    const book = newBook({
      title,
      author: cleanAuthor(meta.author),
      pages: meta.pages,
      size: file.size,
      fileName: file.name,
      fingerprint: meta.fingerprint,
      password: password && remember ? password : null,
      ...extra,
    });
    prog.update(t('Making a cover for “{title}”', { title }));
    let cover = null;
    try {
      const page = await renderPageCanvas(doc, 1, { width: 480 });
      cover = await composeAutoCover(page, book);
    } catch (e) {
      console.warn('cover render failed', e);
      cover = await designCoverBlob({ template: 'classic', clothId: clothFor(book.id).id, title, author: book.author }).catch(() => null);
    }
    await addBookRecord(book);
    if (cover) await setCover(book.id, cover, { kind: 'auto', page: 1 });
    if (state.mode === 'cloud' && state.canUploadFiles && file.size <= MAX_ASSET_BYTES) prog.update(t('Saving “{title}” to your library', { title }));
    await storeBookFile(book.id, file);
    const saved = getBook(book.id);
    prog.done(doneMessage(saved), action ? { action: action(saved) } : {});
    return { book: saved };
  } finally {
    doc.destroy();
  }
}

/** Attach a PDF to a book whose file isn't on this device. */
export async function relinkFile(book, file) {
  if (!(await looksLikePdf(file))) { toast(t('“{name}” isn’t a PDF.', { name: file.name }), { kind: 'error' }); return false; }
  const prog = progressToast(t('Checking “{name}”', { name: file.name }));
  try {
    const { doc } = await openPdf(file, { password: book.password, askPassword: askPasswordFor(file.name) });
    const meta = await readMeta(doc);
    doc.destroy();
    if (book.fingerprint && meta.fingerprint && meta.fingerprint !== book.fingerprint) {
      prog.done();
      const ok = await confirmDialog({
        title: t('This looks like a different PDF'),
        message: t('“{name}” doesn’t match “{title}”. Use it anyway? Your highlights may not line up.', { name: file.name, title: book.title }),
        confirmLabel: t('Use this file'),
      });
      if (!ok) return false;
      await updateBook(book.id, { fingerprint: meta.fingerprint, pages: meta.pages, size: file.size });
    } else prog.update(t('Saving “{title}”', { title: book.title }));
    await storeBookFile(book.id, file);
    prog.done(t('“{title}” is ready to read', { title: book.title }));
    return true;
  } catch (e) {
    if (e?.code === 'cancelled') { prog.done(); return false; }
    prog.fail(t('Couldn’t use “{name}”.', { name: file.name }));
    return false;
  }
}

export async function importSample(url) {
  const prog = progressToast(t('Adding the sample guide'));
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('missing');
    const blob = await res.blob();
    const file = new File([blob], 'Reading with Bookden.pdf', { type: 'application/pdf' });
    prog.done();
    const [book] = await importFiles([file]);
    if (book && !book.sample) await updateBook(book.id, { sample: true });
    return book ? getBook(book.id) : null;
  } catch (e) {
    prog.fail(t('The sample guide couldn’t be loaded.'));
    return null;
  }
}

export function pickFiles({ accept = 'application/pdf,.pdf', multiple = true } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); }, { once: true });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); }, { once: true });
    document.body.append(input);
    input.click();
  });
}
