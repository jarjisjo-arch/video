import { html, useState, useRef, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, setSettings, bookPercent, createShelf, deleteShelf, saveShelf } from '../store.js';
import { importFiles, importSample, pickFiles } from '../importer.js';
import { Cover, Stroke, BookCard, BookRow, openBookAction, bookMenu } from './books.js';
import { openMenu, promptDialog, confirmDialog, toast } from './overlay.js';
import { fold, fmtRelative, fmtDuration, plural } from '../util.js';
import { readingPace } from '../stats.js';

const SORTS = [
  { id: 'recent', label: 'Recently read' },
  { id: 'added', label: 'Recently added' },
  { id: 'title', label: 'Title' },
  { id: 'author', label: 'Author' },
  { id: 'progress', label: 'Progress' },
];

const SAMPLE_URL = new URL('samples/reading-with-folio.pdf', document.baseURI).href;

export function filterBooks(books, { query, filter, sort }) {
  let list = books;
  if (filter === 'reading') list = list.filter((b) => b.status === 'reading');
  else if (filter === 'new') list = list.filter((b) => b.status === 'new');
  else if (filter === 'finished') list = list.filter((b) => b.status === 'finished');
  else if (filter === 'favorites') list = list.filter((b) => b.favorite);
  else if (filter?.startsWith('shelf:')) { const id = filter.slice(6); list = list.filter((b) => b.shelves.includes(id)); }
  const q = fold(query).trim();
  if (q) {
    const terms = q.split(/\s+/);
    list = list.filter((b) => {
      const hay = fold(`${b.title} ${b.author} ${b.tags.join(' ')} ${b.fileName}`);
      return terms.every((t) => hay.includes(t));
    });
  }
  const by = {
    recent: (a, b) => (b.openedAt || 0) - (a.openedAt || 0) || b.addedAt - a.addedAt,
    added: (a, b) => b.addedAt - a.addedAt,
    title: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }),
    author: (a, b) => (a.author || '￿').localeCompare(b.author || '￿', undefined, { sensitivity: 'base' }) || a.title.localeCompare(b.title),
    progress: (a, b) => bookPercent(b) - bookPercent(a) || (b.openedAt || 0) - (a.openedAt || 0),
  }[sort] || ((a, b) => b.addedAt - a.addedAt);
  return [...list].sort(by);
}

export async function addPdfs() {
  const files = await pickFiles();
  if (files.length) await importFiles(files);
}

export function Library() {
  const s = useStore();
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const searchRef = useRef(null);
  const dragDepth = useRef(0);
  const { libraryView: view, librarySort: sort } = s.settings;
  let filter = s.settings.libraryFilter;
  if (filter?.startsWith('shelf:') && !s.shelves.has(filter.slice(6))) filter = 'all';

  const all = [...s.books.values()];
  const list = filterBooks(all, { query, filter, sort });
  const reading = all.filter((b) => b.status === 'reading').sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
  const hero = !query && filter === 'all' && reading[0];
  const shelves = [...s.shelves.values()].sort((a, b) => a.name.localeCompare(b.name));
  const counts = {
    all: all.length,
    reading: reading.length,
    new: all.filter((b) => b.status === 'new').length,
    finished: all.filter((b) => b.status === 'finished').length,
    favorites: all.filter((b) => b.favorite).length,
  };

  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);

  const chips = [
    { id: 'all', label: 'All', n: counts.all },
    { id: 'reading', label: 'Reading', n: counts.reading },
    { id: 'new', label: 'Not started', n: counts.new },
    { id: 'finished', label: 'Finished', n: counts.finished },
    { id: 'favorites', label: 'Favorites', n: counts.favorites, icon: 'heart' },
    ...shelves.map((sh) => ({ id: 'shelf:' + sh.id, label: sh.name, n: all.filter((b) => b.shelves.includes(sh.id)).length, icon: 'shelf', shelf: sh })),
  ];

  const sortMenu = (e) => openMenu(e.currentTarget, [
    { heading: 'Sort by' },
    ...SORTS.map((o) => ({ label: o.label, checked: sort === o.id, onSelect: () => setSettings({ librarySort: o.id }) })),
    { divider: true },
    { heading: 'Show as' },
    { label: 'Covers', icon: 'grid', checked: view === 'grid', onSelect: () => setSettings({ libraryView: 'grid' }) },
    { label: 'List', icon: 'rows', checked: view === 'list', onSelect: () => setSettings({ libraryView: 'list' }) },
  ]);

  const newShelf = async () => {
    const r = await promptDialog({ title: 'New shelf', label: 'Shelf name', placeholder: 'For example: Philosophy', confirmLabel: 'Create' });
    if (r?.value?.trim()) setSettings({ libraryFilter: 'shelf:' + createShelf(r.value).id });
  };

  const shelfOptions = (e, sh) => openMenu(e.currentTarget, [
    { label: 'Rename shelf', icon: 'pencil', onSelect: async () => {
      const r = await promptDialog({ title: 'Rename shelf', label: 'Shelf name', value: sh.name, confirmLabel: 'Rename' });
      if (r?.value?.trim()) saveShelf({ ...sh, name: r.value.trim() });
    } },
    { label: 'Delete shelf', icon: 'trash', danger: true, onSelect: async () => {
      const ok = await confirmDialog({ title: `Delete the “${sh.name}” shelf?`, message: 'Books on it stay in your library.', confirmLabel: 'Delete shelf', danger: true });
      if (ok) { deleteShelf(sh.id); toast(`Deleted the “${sh.name}” shelf`); }
    } },
  ]);

  const onDragEnter = (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault();
    dragDepth.current++;
    setDragging(true);
  };
  const onDragOver = (e) => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const onDragLeave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); };
  const onDrop = (e) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) importFiles(files);
  };

  const activeShelf = filter.startsWith('shelf:') ? s.shelves.get(filter.slice(6)) : null;
  const subtitle = all.length
    ? `${plural(all.length, 'book')}${counts.reading ? ` · ${counts.reading} in progress` : ''}${counts.finished ? ` · ${counts.finished} finished` : ''}`
    : 'Your PDFs, ready to read';

  return html`
    <div class=${'view library' + (dragging ? ' is-dragging' : '')}
      onDragEnter=${onDragEnter} onDragOver=${onDragOver} onDragLeave=${onDragLeave} onDrop=${onDrop}>
      <header class="page-head">
        <div class="page-titles">
          <h1 class="page-title">Library</h1>
          <p class="page-sub">${subtitle}</p>
        </div>
        <div class="page-actions">
          ${all.length ? html`
            <button class=${'icon-btn search-toggle' + (searchOpen ? ' on' : '')} type="button" aria-label="Search library"
              aria-expanded=${String(searchOpen)} onClick=${() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery(''); }}>
              <${Icon} name="search" />
            </button>
            <button class="icon-btn" type="button" aria-label="Sort and view" onClick=${sortMenu}><${Icon} name="sort" /></button>` : null}
          <button class="btn btn-primary" type="button" onClick=${addPdfs}><${Icon} name="plus" /><span>Add PDF</span></button>
        </div>
      </header>

      ${all.length ? html`
        <div class=${'searchbar' + (searchOpen ? ' open' : '')}>
          <${Icon} name="search" />
          <input ref=${searchRef} id="library-search" type="search" class="search-input" placeholder="Search titles, authors and tags"
            value=${query} onInput=${(e) => setQuery(e.currentTarget.value)}
            onKeyDown=${(e) => { if (e.key === 'Escape') { setQuery(''); setSearchOpen(false); } }} />
          ${query ? html`<button class="icon-btn xs" type="button" aria-label="Clear search" onClick=${() => setQuery('')}><${Icon} name="x" /></button>` : null}
        </div>` : null}

      ${hero ? html`<${ContinueCard} book=${hero} />` : null}

      ${all.length ? html`
        <div class="chips" role="toolbar" aria-label="Filter books">
          ${chips.map((c) => html`
            <span key=${c.id} class=${'chip-wrap' + (c.shelf ? ' has-menu' : '')}>
              <button type="button" class=${'chip' + (filter === c.id ? ' on' : '')} aria-pressed=${String(filter === c.id)}
                onClick=${() => setSettings({ libraryFilter: c.id })}>
                ${c.icon ? html`<${Icon} name=${c.icon} />` : null}<span>${c.label}</span><span class="chip-n">${c.n}</span>
              </button>
              ${c.shelf && filter === c.id ? html`<button class="icon-btn xs chip-menu" type="button" aria-label=${`Options for ${c.label}`}
                  onClick=${(e) => shelfOptions(e, c.shelf)}><${Icon} name="more" /></button>` : null}
            </span>`)}
          <button type="button" class="chip chip-add" onClick=${newShelf}><${Icon} name="plus" /><span>Shelf</span></button>
        </div>` : null}

      ${!all.length ? html`<${EmptyLibrary} />`
        : !list.length ? html`
          <div class="empty-small">
            <p>${query ? `No books match “${query}”.` : activeShelf ? `Nothing on “${activeShelf.name}” yet. Add books from their ⋯ menu.` : 'No books here yet.'}</p>
            ${query || filter !== 'all' ? html`<button class="btn" type="button" onClick=${() => { setQuery(''); setSettings({ libraryFilter: 'all' }); }}>Show all books</button>` : null}
          </div>`
          : view === 'list'
            ? html`<section class="book-list" aria-label="Books">${list.map((b) => html`<${BookRow} key=${b.id} book=${b} />`)}</section>`
            : html`<section class="book-grid" aria-label="Books">${list.map((b) => html`<${BookCard} key=${b.id} book=${b} />`)}</section>`}

      ${dragging ? html`<div class="drop-zone" aria-hidden="true"><div><${Icon} name="upload" size="40" /><p>Drop PDFs to add them</p></div></div>` : null}
    </div>`;
}

function ContinueCard({ book }) {
  const pct = bookPercent(book);
  const page = Math.min(book.progress?.page || 1, book.pages || 1);
  const pace = readingPace();
  const left = Math.max(0, (book.pages || 0) - page);
  return html`
    <section class="hero" aria-label="Continue reading">
      <button class="hero-cover" type="button" onClick=${() => openBookAction(book.id)} aria-label=${`Resume ${book.title}`}>
        <${Cover} book=${book} size="lg" />
        <span class="ribbon" aria-hidden="true"></span>
      </button>
      <div class="hero-body">
        <p class="eyebrow">Continue reading</p>
        <h2 class="hero-title">${book.title}</h2>
        ${book.author ? html`<p class="hero-author">${book.author}</p>` : null}
        <p class="folio"><span class="folio-num">p. ${page}</span><span class="folio-of">of ${book.pages}</span></p>
        <${Stroke} value=${pct} label=${`${pct}% read`} />
        <p class="hero-meta">
          <span>${pct}% read</span>
          ${left ? html`<span>About ${fmtDuration(left * pace)} left</span>` : null}
          <span>Last read ${fmtRelative(book.openedAt)}</span>
        </p>
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" onClick=${() => openBookAction(book.id)}><${Icon} name="book-open" /><span>Resume</span></button>
          <button class="icon-btn" type="button" aria-label=${`More for ${book.title}`} onClick=${(e) => bookMenu(e.currentTarget, book)}><${Icon} name="more" /></button>
        </div>
      </div>
    </section>`;
}

function EmptyLibrary() {
  const s = useStore();
  const openSample = async () => {
    const book = await importSample(SAMPLE_URL);
    if (book) openBookAction(book.id);
  };
  return html`
    <section class="empty" aria-label="Get started">
      <div class="empty-art" aria-hidden="true">
        <span class="spine s1"></span><span class="spine s2"></span><span class="spine s3"></span><span class="spine s4"></span><span class="spine s5"></span>
      </div>
      <h2 class="empty-title">Start your shelf</h2>
      <p class="empty-text">Add PDFs from your phone or computer. Folio remembers your page in every book, keeps your highlights and notes, and lets you give each book its own cover.</p>
      <div class="empty-actions">
        <button class="btn btn-primary btn-lg" type="button" onClick=${addPdfs}><${Icon} name="plus" /><span>Add your first PDF</span></button>
        <button class="btn btn-lg" type="button" onClick=${openSample}><${Icon} name="book-open" /><span>Open the sample guide</span></button>
      </div>
      <p class="empty-hint">${s.mode === 'cloud' ? 'Books are saved privately to your account and follow you to your other devices.' : 'Books are saved privately on this device. On a computer you can also drag PDFs onto this page.'}</p>
    </section>`;
}
