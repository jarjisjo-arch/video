// Covers, progress strokes, book cards and the per-book menu.

import { html, useRef } from '../lib.js';
import { Icon } from '../icons.js';
import { coverSrc, bookPercent, updateBook, deleteBook, state, createShelf } from '../store.js';
import { clothFor } from '../covers.js';
import { openMenu, confirmDialog, toast, promptDialog } from './overlay.js';
import { fmtRelative, hashString } from '../util.js';
import { t, plural } from '../i18n.js';

let openBookImpl = () => {};
let openSheetImpl = () => {};
let openCoverImpl = () => {};
export function wireBookActions({ openBook, openSheet, openCover }) {
  openBookImpl = openBook;
  openSheetImpl = openSheet;
  openCoverImpl = openCover;
}
export const openBookAction = (id) => openBookImpl(id);
export const openSheetAction = (id) => openSheetImpl(id);
export const openCoverAction = (id) => openCoverImpl(id);

const DECOS = ['frame', 'stars', 'band', 'rules', 'arch'];

export function Cover({ book, size = 'md', src }) {
  const url = src === undefined ? coverSrc(book) : src;
  if (url) {
    return html`<div class=${'cover cover-' + size}><img src=${url} alt="" loading="lazy" decoding="async" draggable="false" /></div>`;
  }
  const c = clothFor(book.id || book.title);
  // a gilt decoration that differs from book to book: a frame, stars, a band, rules or an arch
  const deco = DECOS[hashString(`${book.id || book.title}~deco`) % DECOS.length];
  return html`
    <div class=${`cover cover-${size} cover-type deco-${deco}`} style=${`--cloth:${c.bg};--cloth-fg:${c.fg};--cloth-accent:${c.accent}`}>
      <span class="ct-deco" aria-hidden="true"></span>
      <span class="ct-title" dir="auto">${book.title}</span>
      ${book.author ? html`<span class="ct-author" dir="auto">${book.author}</span>` : null}
    </div>`;
}

export function Stroke({ value, label }) {
  const v = Math.max(0, Math.min(100, value || 0));
  return html`
    <div class="stroke" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${v}
      aria-label=${label || t('Progress')}>
      <i style=${`width:${v}%`}></i>
    </div>`;
}

export function statusText(book) {
  if (book.status === 'finished') return t('Finished');
  if (book.status === 'new') return book.pages ? plural(book.pages, 'page') : t('Not started');
  return `${bookPercent(book)}%`;
}

function fileBadge(book) {
  if (state.mode !== 'cloud') return null;
  if (book.fileState === 'uploading') return html`<span class="badge badge-sync" title=${t('Uploading')}><span class="spinner xs"></span></span>`;
  if (book.fileState === 'device') return html`<span class="badge badge-device" title=${t('Only on the device it was added from')}><${Icon} name="device" /></span>`;
  return null;
}

function useLongPress(onLong) {
  const timer = useRef(null);
  const fired = useRef(false);
  const start = useRef(null);
  const clear = () => { clearTimeout(timer.current); timer.current = null; };
  return {
    onPointerDown: (e) => {
      if (e.pointerType !== 'touch') return;
      fired.current = false;
      start.current = [e.clientX, e.clientY];
      const target = e.currentTarget;
      timer.current = setTimeout(() => { fired.current = true; navigator.vibrate?.(8); onLong(target); }, 520);
    },
    onPointerMove: (e) => {
      if (!timer.current || !start.current) return;
      if (Math.hypot(e.clientX - start.current[0], e.clientY - start.current[1]) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e) => { if (fired.current || timer.current) e.preventDefault(); },
    onClickCapture: (e) => { if (fired.current) { e.preventDefault(); e.stopPropagation(); fired.current = false; } },
  };
}

export function BookCard({ book }) {
  const pct = bookPercent(book);
  const lp = useLongPress((el) => bookMenu(el, book));
  return html`
    <article class="card" data-status=${book.status}>
      <button class="card-cover" type="button" aria-label=${t('Open {title}', { title: book.title })} onClick=${() => openBookAction(book.id)} ...${lp}>
        <${Cover} book=${book} />
        <span class="card-badges">
          ${book.favorite ? html`<span class="badge badge-fav" title=${t('Favorite')}><${Icon} name="heart-fill" /></span>` : null}
          ${fileBadge(book)}
        </span>
        ${book.status === 'finished' ? html`<span class="ribbon-done"><${Icon} name="check" /> ${t('Finished')}</span>`
          : book.status === 'dnf' ? html`<span class="ribbon-done ribbon-dnf"><${Icon} name="book-x" /> ${t('Did not finish')}</span>` : null}
      </button>
      <div class="card-meta">
        <div class="card-text">
          <h3 class="card-title" dir="auto" title=${book.title}>${book.title}</h3>
          <p class="card-author" dir="auto">${book.author || t('Unknown author')}</p>
        </div>
        <button class="icon-btn sm card-more" type="button" aria-label=${t('More for {title}', { title: book.title })}
          onClick=${(e) => bookMenu(e.currentTarget, book)}><${Icon} name="more" /></button>
      </div>
      <div class="card-progress">
        <${Stroke} value=${pct} label=${t('{pct}% read', { pct })} />
        <span class="card-pct">${statusText(book)}</span>
      </div>
    </article>`;
}

export function BookRow({ book }) {
  const pct = bookPercent(book);
  const lp = useLongPress((el) => bookMenu(el, book));
  return html`
    <article class="row-book" data-status=${book.status}>
      <button class="row-main" type="button" onClick=${() => openBookAction(book.id)} ...${lp}>
        <${Cover} book=${book} size="sm" />
        <span class="row-text">
          <span class="row-title" dir="auto">${book.title}</span>
          <span class="row-author" dir="auto">${book.author || t('Unknown author')}</span>
          <span class="row-meta">
            ${book.status === 'finished' ? t('Finished') : book.status === 'new' ? t('Not started')
              : book.status === 'dnf' ? t('Stopped at page {page} of {pages}', { page: book.progress?.page || 1, pages: book.pages })
              : t('Page {page} of {pages}', { page: book.progress?.page || 1, pages: book.pages })}
            ${book.status === 'dnf' && book.dnfAt ? ` · ${fmtRelative(book.dnfAt)}` : book.openedAt ? ` · ${fmtRelative(book.openedAt)}` : ''}
          </span>
        </span>
      </button>
      <div class="row-progress">
        <${Stroke} value=${pct} label=${t('{pct}% read', { pct })} />
        <span class="card-pct">${statusText(book)}</span>
      </div>
      <button class="icon-btn sm" type="button" aria-label=${t('More for {title}', { title: book.title })}
        onClick=${(e) => bookMenu(e.currentTarget, book)}><${Icon} name="more" /></button>
    </article>`;
}

export async function confirmDeleteBook(book) {
  const ok = await confirmDialog({
    title: t('Delete “{title}”?', { title: book.title }),
    message: t(state.mode === 'cloud'
      ? 'The PDF, its cover and all its highlights and notes will be removed from your library on every device.'
      : 'The PDF, its cover and all its highlights and notes will be removed from this device.'),
    confirmLabel: t('Delete book'),
    danger: true,
  });
  if (!ok) return false;
  await deleteBook(book.id);
  toast(t('Deleted “{title}”', { title: book.title }));
  return true;
}

export function toggleFinished(book) {
  if (book.status === 'finished') {
    updateBook(book.id, { status: 'reading' });
    toast(t('Moved “{title}” back to Reading', { title: book.title }));
  } else {
    updateBook(book.id, { status: 'finished' });
    toast(t('Marked “{title}” as finished', { title: book.title }), { kind: 'ok' });
  }
}

/** Put a book down for good: it leaves Reading for the Did not finish shelf, keeping the page you stopped on. */
export function markDnf(book) {
  const prev = book.status;
  updateBook(book.id, { status: 'dnf' });
  toast(t('Moved “{title}” to Did not finish', { title: book.title }), {
    action: { label: t('Undo'), onClick: () => updateBook(book.id, { status: prev }) },
  });
}

/** Off the Did not finish shelf and back to Reading, at the page where you stopped. */
export function giveAnotherTry(book) {
  const { dnfAt } = book;
  updateBook(book.id, { status: 'reading' });
  toast(t('Moved “{title}” back to Reading', { title: book.title }), {
    kind: 'ok',
    action: { label: t('Undo'), onClick: () => updateBook(book.id, { status: 'dnf', dnfAt }) },
  });
}

/** The menu item that moves a book onto the Did not finish shelf, or off it. A finished book has none. */
export function dnfMenuItem(book) {
  if (book.status === 'dnf') return { label: t('Give it another try'), icon: 'book-open', onSelect: () => giveAnotherTry(book) };
  if (book.status === 'finished') return null;
  return { label: t('Move to Did not finish'), icon: 'book-x', onSelect: () => markDnf(book) };
}

export function shelfMenu(anchor, book) {
  const shelves = [...state.shelves.values()].sort((a, b) => a.name.localeCompare(b.name));
  openMenu(anchor, [
    { heading: t('Shelves') },
    ...shelves.map((sh) => ({
      label: sh.name,
      icon: 'shelf',
      checked: book.shelves.includes(sh.id),
      onSelect: () => {
        const cur = state.books.get(book.id);
        const has = cur.shelves.includes(sh.id);
        updateBook(book.id, { shelves: has ? cur.shelves.filter((x) => x !== sh.id) : [...cur.shelves, sh.id] });
        toast(t(has ? 'Removed from {name}' : 'Added to {name}', { name: sh.name }));
      },
    })),
    shelves.length ? { divider: true } : null,
    {
      label: t('New shelf…'),
      icon: 'plus',
      onSelect: async () => {
        const r = await promptDialog({ title: t('New shelf'), label: t('Shelf name'), placeholder: t('For example: To read next'), confirmLabel: t('Create') });
        if (!r?.value?.trim()) return;
        const sh = createShelf(r.value);
        const cur = state.books.get(book.id);
        updateBook(book.id, { shelves: [...cur.shelves, sh.id] });
        toast(t('Added to {name}', { name: sh.name }));
      },
    },
  ]);
}

export function bookMenu(anchor, book) {
  openMenu(anchor, [
    { label: t(book.status === 'new' ? 'Start reading' : 'Continue reading'), icon: 'book-open', onSelect: () => openBookAction(book.id) },
    { label: t('Details and notes'), icon: 'info', onSelect: () => openSheetAction(book.id) },
    { label: t('Change cover'), icon: 'image', onSelect: () => openCoverAction(book.id) },
    { label: t('Shelves…'), icon: 'shelf', onSelect: () => shelfMenu(anchor, state.books.get(book.id) || book) },
    { label: t(book.favorite ? 'Remove from favorites' : 'Add to favorites'), icon: book.favorite ? 'heart-fill' : 'heart',
      onSelect: () => updateBook(book.id, { favorite: !book.favorite }) },
    { label: t(book.status === 'finished' ? 'Mark as not finished' : 'Mark as finished'), icon: 'check', onSelect: () => toggleFinished(book) },
    dnfMenuItem(book),
    { divider: true },
    { label: t('Delete'), icon: 'trash', danger: true, onSelect: () => confirmDeleteBook(book) },
  ]);
}
