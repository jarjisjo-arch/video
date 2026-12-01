// Notebook: every highlight, note and bookmark across the library.

import { html, useState, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, getAllNotes, saveNote, deleteNote } from '../store.js';
import { Cover } from './books.js';
import { openBookAt, openBook } from './app.js';
import { openNoteEditor, HL_COLORS } from './reader-panels.js';
import { toast, confirmDialog, openMenu } from './overlay.js';
import { notesMarkdown } from '../export.js';
import { saveBlob, canSaveFiles } from '../platform.js';
import { fold, fmtShortDate, plural } from '../util.js';

let presetBook = null;
export function showNotebookFor(bookId) { presetBook = bookId; }

export function Notebook() {
  const s = useStore();
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState('');
  const [kind, setKind] = useState('all');
  const [colors, setColors] = useState([]);
  const [bookId, setBookId] = useState(() => { const b = presetBook; presetBook = null; return b || 'all'; });
  const [query, setQuery] = useState('');

  useEffect(() => {
    let alive = true;
    getAllNotes().then((n) => { if (alive) { setNotes(n); setError(''); } })
      .catch(() => { if (alive) setError('Your notes couldn’t be loaded. Check your connection and try again.'); });
    return () => { alive = false; };
  }, [s.notesRev]);

  const all = (notes || []).filter((n) => s.books.has(n.bookId));
  const q = fold(query).trim();
  const list = all.filter((n) => {
    if (bookId !== 'all' && n.bookId !== bookId) return false;
    if (kind === 'highlights' && n.kind !== 'highlight') return false;
    if (kind === 'notes' && !(n.kind === 'highlight' && n.note)) return false;
    if (kind === 'bookmarks' && n.kind !== 'bookmark') return false;
    if (colors.length && (n.kind !== 'highlight' || !colors.includes(n.color || 'yellow'))) return false;
    if (q) {
      const b = s.books.get(n.bookId);
      if (!fold(`${n.text || ''} ${n.note || ''} ${n.label || ''} ${b?.title || ''} ${n.chapter || ''}`).includes(q)) return false;
    }
    return true;
  });
  const groups = new Map();
  for (const n of list) {
    if (!groups.has(n.bookId)) groups.set(n.bookId, []);
    groups.get(n.bookId).push(n);
  }
  for (const arr of groups.values()) arr.sort((a, b) => a.page - b.page || (a.rects?.[0]?.[2] ?? 0) - (b.rects?.[0]?.[2] ?? 0));
  const orderedBooks = [...groups.keys()].sort((a, b) => (s.books.get(b)?.openedAt || 0) - (s.books.get(a)?.openedAt || 0));

  const counts = {
    highlights: all.filter((n) => n.kind === 'highlight').length,
    notes: all.filter((n) => n.kind === 'highlight' && n.note).length,
    bookmarks: all.filter((n) => n.kind === 'bookmark').length,
  };
  const booksWithNotes = [...new Set(all.map((n) => n.bookId))].map((id) => s.books.get(id)).filter(Boolean)
    .sort((a, b) => a.title.localeCompare(b.title));

  const refresh = () => getAllNotes().then(setNotes).catch(() => {});
  const edit = (n) => openNoteEditor(n, {
    onSave: async (x) => { await saveNote(x); refresh(); },
    onDelete: async (x) => { await deleteNote(x.id); refresh(); toast('Highlight deleted'); },
  });
  const remove = async (n) => {
    const ok = await confirmDialog({ title: n.kind === 'bookmark' ? 'Remove this bookmark?' : 'Delete this highlight?', message: n.note ? 'Its note will be deleted too.' : '', confirmLabel: n.kind === 'bookmark' ? 'Remove' : 'Delete', danger: true });
    if (!ok) return;
    await deleteNote(n.id);
    refresh();
  };
  const copy = async (n) => {
    const b = s.books.get(n.bookId);
    const text = `“${n.text}”\n— ${b?.title || ''}${b?.author ? `, ${b.author}` : ''}, page ${n.page}${n.note ? `\n\nNote: ${n.note}` : ''}`;
    try { await navigator.clipboard.writeText(text); toast('Copied with its source'); } catch { toast('Copying isn’t allowed here.'); }
  };
  const exportAll = async () => {
    const ids = bookId === 'all' ? orderedBooks : [bookId];
    if (!ids.length) { toast('Nothing to export yet.'); return; }
    const parts = ids.map((id) => notesMarkdown(s.books.get(id), all.filter((n) => n.bookId === id)));
    const name = ids.length === 1 ? `${s.books.get(ids[0]).title} – notes.md` : 'Folio notebook.md';
    try {
      const ok = await saveBlob(new Blob([parts.join('\n---\n\n')], { type: 'text/markdown' }), name.replace(/[\\/:*?"<>|]/g, ' '));
      if (ok) toast('Notebook exported', { kind: 'ok' });
    } catch (e) { toast(e.message, { kind: 'error' }); }
  };

  const toggleColor = (c) => setColors((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const bookMenu = (e) => openMenu(e.currentTarget, [
    { label: 'All books', checked: bookId === 'all', onSelect: () => setBookId('all') },
    ...booksWithNotes.map((b) => ({ label: b.title, checked: bookId === b.id, onSelect: () => setBookId(b.id) })),
  ], { align: 'start' });
  const currentBook = bookId !== 'all' ? s.books.get(bookId) : null;

  return html`
    <div class="view notebook">
      <header class="page-head">
        <div class="page-titles">
          <h1 class="page-title">Notebook</h1>
          <p class="page-sub">${notes ? `${plural(counts.highlights, 'highlight')} · ${plural(counts.notes, 'note')} · ${plural(counts.bookmarks, 'bookmark')}` : 'Loading…'}</p>
        </div>
        <div class="page-actions">
          ${canSaveFiles() && all.length ? html`<button class="btn" type="button" onClick=${exportAll}><${Icon} name="download" /><span>Export</span></button>` : null}
        </div>
      </header>

      ${error ? html`<p class="notice notice-warn"><${Icon} name="alert" />${error}</p>` : null}

      ${all.length ? html`
        <div class="nb-tools">
          <div class="searchbar open">
            <${Icon} name="search" />
            <input id="notebook-search" class="search-input" type="search" placeholder="Search your highlights and notes" value=${query}
              onInput=${(e) => setQuery(e.currentTarget.value)} />
          </div>
          <div class="nb-filters">
            <div class="chips nb-chips" role="toolbar" aria-label="Show">
              ${[['all', 'Everything'], ['highlights', 'Highlights'], ['notes', 'With notes'], ['bookmarks', 'Bookmarks']].map(([id, label]) => html`
                <button key=${id} type="button" class=${'chip' + (kind === id ? ' on' : '')} aria-pressed=${String(kind === id)} onClick=${() => setKind(id)}>${label}</button>`)}
              <button type="button" class=${'chip' + (bookId !== 'all' ? ' on' : '')} onClick=${bookMenu}>
                <${Icon} name="book" /><span class="chip-book">${currentBook ? currentBook.title : 'All books'}</span><${Icon} name="chevron-down" />
              </button>
            </div>
            <div class="nb-colors" role="group" aria-label="Filter by color">
              ${HL_COLORS.map((c) => html`<button key=${c.id} type="button" class=${'dot dot-' + c.id + (colors.includes(c.id) ? ' on' : '')}
                aria-pressed=${String(colors.includes(c.id))} aria-label=${`Only ${c.label.toLowerCase()} highlights`} onClick=${() => toggleColor(c.id)}></button>`)}
            </div>
          </div>
        </div>` : null}

      ${notes && !all.length ? html`
        <section class="empty nb-empty">
          <div class="nb-empty-art" aria-hidden="true"><span class="mark m1"></span><span class="mark m2"></span><span class="mark m3"></span></div>
          <h2 class="empty-title">Your notebook is empty</h2>
          <p class="empty-text">While reading, select some text and pick a color to highlight it, or add a note. Tap the ribbon to bookmark a page. Everything you mark shows up here, ready to search and export.</p>
        </section>` : null}

      ${all.length && !list.length ? html`<div class="empty-small"><p>Nothing matches these filters.</p>
        <button class="btn" type="button" onClick=${() => { setKind('all'); setColors([]); setBookId('all'); setQuery(''); }}>Clear filters</button></div>` : null}

      ${orderedBooks.map((id) => {
        const b = s.books.get(id);
        const items = groups.get(id);
        return html`
          <section key=${id} class="nb-book" aria-label=${b.title}>
            <header class="nb-book-head">
              <button class="nb-book-cover" type="button" onClick=${() => openBook(id)} aria-label=${`Open ${b.title}`}><${Cover} book=${b} size="sm" /></button>
              <div class="nb-book-text">
                <h2>${b.title}</h2>
                <p>${b.author ? `${b.author} · ` : ''}${plural(items.length, 'item')}</p>
              </div>
            </header>
            <ul class="nb-list">
              ${items.map((n) => html`
                <li key=${n.id} class=${'nb-item ' + (n.kind === 'bookmark' ? 'nb-mark' : 'hlc-' + (n.color || 'yellow'))}>
                  <button class="nb-main" type="button" onClick=${() => openBookAt(id, n.page)}>
                    ${n.kind === 'bookmark'
                      ? html`<span class="nb-bm"><${Icon} name="bookmark-fill" /><span>Bookmark</span>${n.label ? html`<span class="nb-bm-label">${n.label}</span>` : null}</span>`
                      : html`<span class="nb-quote">${n.text}</span>`}
                    ${n.note ? html`<span class="nb-note"><${Icon} name="note" />${n.note}</span>` : null}
                    <span class="nb-meta">Page ${n.page}${n.chapter ? ` · ${n.chapter}` : ''} · ${fmtShortDate(n.createdAt)}</span>
                  </button>
                  <div class="nb-actions">
                    ${n.kind === 'highlight' ? html`<button class="icon-btn sm" type="button" aria-label=${n.note ? 'Edit note' : 'Add a note'} onClick=${() => edit(n)}><${Icon} name="pencil" /></button>
                      <button class="icon-btn sm" type="button" aria-label="Copy with source" onClick=${() => copy(n)}><${Icon} name="copy" /></button>` : null}
                    <button class="icon-btn sm" type="button" aria-label="Delete" onClick=${() => remove(n)}><${Icon} name="trash" /></button>
                  </div>
                </li>`)}
            </ul>
          </section>`;
      })}
    </div>`;
}
