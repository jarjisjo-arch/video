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
import { t } from '../i18n.js';

const ONLY = { yellow: 'Only yellow highlights', green: 'Only green highlights', blue: 'Only blue highlights', pink: 'Only pink highlights', purple: 'Only purple highlights' };

let presetBook = null;

// An open book with a few passages marked: the notebook's empty state.
const NOTEBOOK_ART = html`
  <svg viewBox="0 0 330 190" role="presentation">
    <defs>
      <radialGradient id="na-glow" cx="0.5" cy="0.6" r="0.6"><stop offset="0" stop-color="#8F9BFF" stop-opacity="0.35" /><stop offset="1" stop-color="#8F9BFF" stop-opacity="0" /></radialGradient>
      <linearGradient id="na-cover" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3442DD" /><stop offset="1" stop-color="#1E28A8" /></linearGradient>
      <linearGradient id="na-left" x1="0" x2="1"><stop offset="0" stop-color="#FFFFFF" /><stop offset="0.8" stop-color="#FFFFFF" /><stop offset="1" stop-color="#DCDFF0" /></linearGradient>
      <linearGradient id="na-right" x1="1" x2="0"><stop offset="0" stop-color="#FFFFFF" /><stop offset="0.8" stop-color="#FFFFFF" /><stop offset="1" stop-color="#DCDFF0" /></linearGradient>
      <linearGradient id="na-red" x1="0" x2="1"><stop offset="0" stop-color="#FF6A45" /><stop offset="1" stop-color="#D9381B" /></linearGradient>
      <linearGradient id="na-ink" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2A2E5C" /><stop offset="1" stop-color="#151833" /></linearGradient>
    </defs>
    <ellipse cx="165" cy="118" rx="170" ry="80" fill="url(#na-glow)" />
    <ellipse cx="165" cy="174" rx="128" ry="6" style="fill:var(--line-strong)" opacity=".7" />
    <path d="M165 58C138 46 84 44 36 52L34 168C84 160 138 162 165 172C192 162 246 160 296 168L294 52C246 44 192 46 165 58Z" fill="url(#na-cover)" />
    <path d="M165 54C140 42 92 40 46 47L44 161C92 154 140 156 165 165Z" fill="#E9EBF6" />
    <path d="M165 54C190 42 238 40 284 47L286 161C238 154 190 156 165 165Z" fill="#E9EBF6" />
    <path d="M165 51C140 39 94 37 48 44L46 157C94 150 140 152 165 161Z" fill="url(#na-left)" />
    <path d="M165 51C190 39 236 37 282 44L284 157C236 150 190 152 165 161Z" fill="url(#na-right)" />
    <g fill="#D6D9EA">
      <rect x="64" y="62" width="82" height="4" rx="2" /><rect x="64" y="75" width="74" height="4" rx="2" />
      <rect x="64" y="88" width="80" height="4" rx="2" /><rect x="64" y="101" width="70" height="4" rx="2" />
      <rect x="64" y="114" width="82" height="4" rx="2" /><rect x="64" y="127" width="62" height="4" rx="2" />
      <rect x="64" y="140" width="76" height="4" rx="2" />
      <rect x="184" y="62" width="80" height="4" rx="2" /><rect x="184" y="75" width="66" height="4" rx="2" />
      <rect x="184" y="88" width="82" height="4" rx="2" /><rect x="184" y="101" width="76" height="4" rx="2" />
      <rect x="184" y="114" width="44" height="4" rx="2" />
    </g>
    <path d="M60 84.5c14-1.5 52-1 88 .5l-1 10c-30-1.5-66-1.5-87 0z" style="fill:var(--hl-yellow)" opacity=".85" />
    <rect x="64" y="88" width="80" height="4" rx="2" fill="#9A8A3C" opacity=".55" />
    <path d="M61 110.5c22-1 56-1 87 .5l-1 10c-26-1.5-62-1.5-86 0z" style="fill:var(--hl-green)" opacity=".85" />
    <rect x="64" y="114" width="82" height="4" rx="2" fill="#4E8A5E" opacity=".5" />
    <path d="M180 71.5c24-1 50-.5 74 .5l-1 10c-22-1.5-48-1.5-73 0z" style="fill:var(--hl-blue)" opacity=".85" />
    <rect x="184" y="75" width="66" height="4" rx="2" fill="#4D6FA8" opacity=".5" />
    <g transform="rotate(-7 244 136)">
      <rect x="214" y="112" width="58" height="50" rx="4" fill="#FFF1B8" />
      <rect x="214" y="112" width="58" height="9" rx="4" fill="#FFE27A" />
      <rect x="222" y="129" width="40" height="3.5" rx="1.75" fill="#D8BC5C" />
      <rect x="222" y="139" width="32" height="3.5" rx="1.75" fill="#D8BC5C" />
      <rect x="222" y="149" width="36" height="3.5" rx="1.75" fill="#D8BC5C" />
    </g>
    <path d="M196 33h11v66l-5.5-6.5-5.5 6.5z" fill="url(#na-red)" />
    <g transform="rotate(-34 290 150)">
      <rect x="248" y="145" width="78" height="10" rx="5" fill="url(#na-ink)" />
      <rect x="300" y="145" width="5" height="10" fill="#F4D58D" />
      <path d="M248 145l-12 5 12 5z" fill="#F4D58D" />
      <path d="M240 148.4l-4 1.6 4 1.6z" fill="#151833" />
    </g>
  </svg>`;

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
      .catch(() => { if (alive) setError(t('Your notes couldn’t be loaded. Check your connection and try again.')); });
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
    onDelete: async (x) => { await deleteNote(x.id); refresh(); toast(t('Highlight deleted')); },
  });
  const remove = async (n) => {
    const ok = await confirmDialog({ title: t(n.kind === 'bookmark' ? 'Remove this bookmark?' : 'Delete this highlight?'), message: n.note ? t('Its note will be deleted too.') : '', confirmLabel: t(n.kind === 'bookmark' ? 'Remove' : 'Delete'), danger: true });
    if (!ok) return;
    await deleteNote(n.id);
    refresh();
  };
  const copy = async (n) => {
    const b = s.books.get(n.bookId);
    const source = [b?.title, b?.author].filter(Boolean).join(t(', '));
    const text = `${t('“{text}”', { text: n.text })}\n— ${source}${t(', page {page}', { page: n.page })}${n.note ? `\n\n${t('Note: {note}', { note: n.note })}` : ''}`;
    try { await navigator.clipboard.writeText(text); toast(t('Copied with its source')); } catch { toast(t('Copying isn’t allowed here.')); }
  };
  const exportAll = async () => {
    const ids = bookId === 'all' ? orderedBooks : [bookId];
    if (!ids.length) { toast(t('Nothing to export yet.')); return; }
    const parts = ids.map((id) => notesMarkdown(s.books.get(id), all.filter((n) => n.bookId === id)));
    const name = ids.length === 1 ? t('{title} – notes.md', { title: s.books.get(ids[0]).title }) : t('Bookden notebook.md');
    try {
      const ok = await saveBlob(new Blob([parts.join('\n---\n\n')], { type: 'text/markdown' }), name.replace(/[\\/:*?"<>|]/g, ' '));
      if (ok) toast(t('Notebook exported'), { kind: 'ok' });
    } catch (e) { toast(e.message, { kind: 'error' }); }
  };

  const toggleColor = (c) => setColors((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const bookMenu = (e) => openMenu(e.currentTarget, [
    { label: t('All books'), checked: bookId === 'all', onSelect: () => setBookId('all') },
    ...booksWithNotes.map((b) => ({ label: b.title, checked: bookId === b.id, onSelect: () => setBookId(b.id) })),
  ], { align: 'start' });
  const currentBook = bookId !== 'all' ? s.books.get(bookId) : null;

  return html`
    <div class="view notebook">
      <div class="band">
      <header class="page-head">
        <div class="page-titles">
          <h1 class="page-title">${t('Notebook')}</h1>
          <p class="page-sub">${notes ? `${plural(counts.highlights, 'highlight')} · ${plural(counts.notes, 'note')} · ${plural(counts.bookmarks, 'bookmark')}` : t('Loading…')}</p>
        </div>
        <div class="page-actions">
          ${canSaveFiles() && all.length ? html`<button class="btn" type="button" onClick=${exportAll}><${Icon} name="download" /><span>${t('Export')}</span></button>` : null}
        </div>
      </header>
      </div>

      ${error ? html`<p class="notice notice-warn"><${Icon} name="alert" />${error}</p>` : null}

      ${all.length ? html`
        <div class="nb-tools">
          <div class="searchbar open">
            <${Icon} name="search" />
            <input id="notebook-search" class="search-input" type="search" placeholder=${t('Search your highlights and notes')} value=${query}
              onInput=${(e) => setQuery(e.currentTarget.value)} />
          </div>
          <div class="nb-filters">
            <div class="chips nb-chips" role="toolbar" aria-label=${t('Show')}>
              ${[['all', 'Everything'], ['highlights', 'Highlights'], ['notes', 'With notes'], ['bookmarks', 'Bookmarks']].map(([id, label]) => html`
                <button key=${id} type="button" class=${'chip' + (kind === id ? ' on' : '')} aria-pressed=${String(kind === id)} onClick=${() => setKind(id)}>${t(label)}</button>`)}
              <button type="button" class=${'chip' + (bookId !== 'all' ? ' on' : '')} onClick=${bookMenu}>
                <${Icon} name="book" /><span class="chip-book" dir="auto">${currentBook ? currentBook.title : t('All books')}</span><${Icon} name="chevron-down" />
              </button>
            </div>
            <div class="nb-colors" role="group" aria-label=${t('Filter by color')}>
              ${HL_COLORS.map((c) => html`<button key=${c.id} type="button" class=${'dot dot-' + c.id + (colors.includes(c.id) ? ' on' : '')}
                aria-pressed=${String(colors.includes(c.id))} aria-label=${t(ONLY[c.id] || ONLY.yellow)} onClick=${() => toggleColor(c.id)}></button>`)}
            </div>
          </div>
        </div>` : null}

      ${notes && !all.length ? html`
        <section class="empty nb-empty">
          <div class="empty-art" aria-hidden="true">${NOTEBOOK_ART}</div>
          <h2 class="empty-title">${t('Your notebook is empty')}</h2>
          <p class="empty-text">${t('While reading, select some text and pick a color to highlight it, or add a note. Tap the ribbon to bookmark a page. Everything you mark shows up here, ready to search and export.')}</p>
        </section>` : null}

      ${all.length && !list.length ? html`<div class="empty-small"><p>${t('Nothing matches these filters.')}</p>
        <button class="btn" type="button" onClick=${() => { setKind('all'); setColors([]); setBookId('all'); setQuery(''); }}>${t('Clear filters')}</button></div>` : null}

      ${orderedBooks.map((id) => {
        const b = s.books.get(id);
        const items = groups.get(id);
        return html`
          <section key=${id} class="nb-book" aria-label=${b.title}>
            <header class="nb-book-head">
              <button class="nb-book-cover" type="button" onClick=${() => openBook(id)} aria-label=${t('Open {title}', { title: b.title })}><${Cover} book=${b} size="sm" /></button>
              <div class="nb-book-text">
                <h2 dir="auto">${b.title}</h2>
                <p>${b.author ? `${b.author} · ` : ''}${plural(items.length, 'item')}</p>
              </div>
            </header>
            <ul class="nb-list">
              ${items.map((n) => html`
                <li key=${n.id} class=${'nb-item ' + (n.kind === 'bookmark' ? 'nb-mark' : 'hlc-' + (n.color || 'yellow'))}>
                  <button class="nb-main" type="button" onClick=${() => openBookAt(id, n.page)}>
                    ${n.kind === 'bookmark'
                      ? html`<span class="nb-bm"><${Icon} name="bookmark-fill" /><span>${t('Bookmark')}</span>${n.label ? html`<span class="nb-bm-label" dir="auto">${n.label}</span>` : null}</span>`
                      : html`<span class="nb-quote" dir="auto">${n.text}</span>`}
                    ${n.note ? html`<span class="nb-note"><${Icon} name="note" /><span dir="auto">${n.note}</span></span>` : null}
                    <span class="nb-meta">${t('Page {page}', { page: n.page })}${n.chapter ? html` · <bdi>${n.chapter}</bdi>` : ''} · ${fmtShortDate(n.createdAt)}</span>
                  </button>
                  <div class="nb-actions">
                    ${n.kind === 'highlight' ? html`<button class="icon-btn sm" type="button" aria-label=${t(n.note ? 'Edit note' : 'Add a note')} onClick=${() => edit(n)}><${Icon} name="pencil" /></button>
                      <button class="icon-btn sm" type="button" aria-label=${t('Copy with source')} onClick=${() => copy(n)}><${Icon} name="copy" /></button>` : null}
                    <button class="icon-btn sm" type="button" aria-label=${t('Delete')} onClick=${() => remove(n)}><${Icon} name="trash" /></button>
                  </div>
                </li>`)}
            </ul>
          </section>`;
      })}
    </div>`;
}
