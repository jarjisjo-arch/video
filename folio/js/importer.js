// Adding PDFs to the library: read metadata, make a cover, store the file.

import { openPdf, readMeta, renderPageCanvas } from './pdf.js';
import { composeAutoCover, designCoverBlob, clothFor } from './covers.js';
import { state, newBook, addBookRecord, setCover, storeBookFile, getBook, updateBook } from './store.js';
import { cleanTitle, cleanAuthor, isJunkTitle, titleFromFilename, plural } from './util.js';
import { progressToast, promptDialog, confirmDialog, toast } from './ui/overlay.js';
import { MAX_ASSET_BYTES } from './platform.js';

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
      title: retry ? 'That password didn’t work' : 'This PDF is locked',
      message: retry ? `Try the password for “${name}” again.` : `Enter the password for “${name}”.`,
      label: 'Password',
      type: 'password',
      confirmLabel: 'Unlock',
      checkbox: onRemember ? 'Remember this password' : null,
    });
    if (!r) return null;
    onRemember?.(r.checked);
    return r.value;
  };
}

function doneMessage(book) {
  if (!book) return 'Added';
  const name = `“${book.title}”`;
  if (state.mode !== 'cloud') return `Added ${name}`;
  if (book.fileState === 'cloud') return `Added ${name} to your library`;
  if (book.fileNote === 'too-large') return `Added ${name}. Files over 20 MB stay on this device.`;
  if (book.fileNote === 'full') return `Added ${name} on this device. Your cloud storage is full.`;
  if (book.fileNote === 'no-upload') return `Added ${name} on this device.`;
  return `Added ${name} on this device. Uploading didn’t work, so Folio will try again next time.`;
}

export async function importFiles(fileList, { onAdded } = {}) {
  const files = [...(fileList || [])].filter(Boolean);
  const added = [];
  const batch = files.length > 1;
  const many = batch ? progressToast(`Adding ${plural(files.length, 'book')}`) : null;
  let failed = 0;
  let dups = 0;
  for (const [i, file] of files.entries()) {
    const t = batch ? quiet(many, `Adding ${i + 1} of ${files.length}: “${file.name}”`) : progressToast(`Adding “${file.name}”`);
    try {
      const r = await importOne(file, t);
      if (r?.book) {
        added.push(r.book);
        if (r.duplicate) dups++;
        onAdded?.(r.book, r.duplicate);
      }
    } catch (e) {
      failed++;
      if (e?.code === 'cancelled') t.done(`Skipped “${file.name}”`);
      else if (e?.user || e?.code === 'invalid') t.fail(e.message);
      else {
        console.error(e);
        t.fail(`Couldn’t add “${file.name}”. The file may be damaged.`);
      }
    }
  }
  if (batch) {
    const n = added.length - dups;
    const parts = [];
    if (n) parts.push(`Added ${plural(n, 'book')}`);
    if (dups) parts.push(`${plural(dups, 'book was', 'books were')} already in your library`);
    if (failed) parts.push(`${failed} couldn’t be added`);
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

async function importOne(file, t, extra = {}) {
  if (!(await looksLikePdf(file))) throw userError(`“${file.name}” isn’t a PDF.`);
  let remember = false;
  const { doc, password } = await openPdf(file, { askPassword: askPasswordFor(file.name, (v) => { remember = v; }) });
  try {
    const meta = await readMeta(doc);
    if (meta.fingerprint) {
      const dup = [...state.books.values()].find((b) => b.fingerprint === meta.fingerprint);
      if (dup) {
        t.done(`“${dup.title}” is already in your library`);
        return { book: dup, duplicate: true };
      }
    }
    let title = cleanTitle(meta.title);
    if (isJunkTitle(title)) title = titleFromFilename(file.name);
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
    t.update(`Making a cover for “${title}”`);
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
    if (state.mode === 'cloud' && state.canUploadFiles && file.size <= MAX_ASSET_BYTES) t.update(`Saving “${title}” to your library`);
    await storeBookFile(book.id, file);
    const saved = getBook(book.id);
    t.done(doneMessage(saved));
    return { book: saved };
  } finally {
    doc.destroy();
  }
}

/** Attach a PDF to a book whose file isn't on this device. */
export async function relinkFile(book, file) {
  if (!(await looksLikePdf(file))) { toast(`“${file.name}” isn’t a PDF.`, { kind: 'error' }); return false; }
  const t = progressToast(`Checking “${file.name}”`);
  try {
    const { doc } = await openPdf(file, { password: book.password, askPassword: askPasswordFor(file.name) });
    const meta = await readMeta(doc);
    doc.destroy();
    if (book.fingerprint && meta.fingerprint && meta.fingerprint !== book.fingerprint) {
      t.done();
      const ok = await confirmDialog({
        title: 'This looks like a different PDF',
        message: `“${file.name}” doesn’t match “${book.title}”. Use it anyway? Your highlights may not line up.`,
        confirmLabel: 'Use this file',
      });
      if (!ok) return false;
      await updateBook(book.id, { fingerprint: meta.fingerprint, pages: meta.pages, size: file.size });
    } else t.update(`Saving “${book.title}”`);
    await storeBookFile(book.id, file);
    t.done(`“${book.title}” is ready to read`);
    return true;
  } catch (e) {
    if (e?.code === 'cancelled') { t.done(); return false; }
    t.fail(`Couldn’t use “${file.name}”.`);
    return false;
  }
}

export async function importSample(url) {
  const t = progressToast('Adding the sample guide');
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('missing');
    const blob = await res.blob();
    const file = new File([blob], 'Reading with Folio.pdf', { type: 'application/pdf' });
    t.done();
    const [book] = await importFiles([file]);
    if (book && !book.sample) await updateBook(book.id, { sample: true });
    return book ? getBook(book.id) : null;
  } catch (e) {
    t.fail('The sample guide couldn’t be loaded.');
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
