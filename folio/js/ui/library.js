import { clothFor } from '../covers.js';
import { html, useState, useRef, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, setSettings, bookPercent, createShelf, deleteShelf, saveShelf, coverSrc, updateBook } from '../store.js';
import { importFiles, importSample, pickFiles } from '../importer.js';
import { Cover, Stroke, BookCard, BookRow, openBookAction, bookMenu } from './books.js';
import { openMenu, promptDialog, confirmDialog, toast } from './overlay.js';
import { fold, fmtRelative, fmtDuration, plural } from '../util.js';
import { readingPace } from '../stats.js';
import { ttsSupported } from '../reader/tts.js';
import { openBookListening } from './app.js';
import { RestoreFromDrive } from './drive.js';
import { StreakPill } from './streak.js';
import { ToReadList } from './toread.js';
import { t, tc } from '../i18n.js';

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
  else if (filter === 'dnf') list = list.filter((b) => b.status === 'dnf');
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
  const chipsRef = useRef(null);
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
    dnf: all.filter((b) => b.status === 'dnf').length,
    favorites: all.filter((b) => b.favorite).length,
  };

  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);
  // the chosen filter stays in sight, even far along the row
  useEffect(() => { chipsRef.current?.querySelector('.chip.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [filter]);

  const chips = [
    { id: 'toread', label: t('To read'), n: s.wants.size, icon: 'bookmark', list: true },
    { id: 'all', label: t('All'), n: counts.all },
    { id: 'reading', label: tc('filter', 'Reading'), n: counts.reading },
    { id: 'new', label: t('Not started'), n: counts.new },
    { id: 'finished', label: tc('filter', 'Finished'), n: counts.finished },
    { id: 'dnf', label: t('Did not finish'), n: counts.dnf },
    { id: 'favorites', label: t('Favorites'), n: counts.favorites, icon: 'heart' },
    ...shelves.map((sh) => ({ id: 'shelf:' + sh.id, label: sh.name, n: all.filter((b) => b.shelves.includes(sh.id)).length, icon: 'shelf', shelf: sh })),
  ];

  const sortMenu = (e) => openMenu(e.currentTarget, [
    { heading: t('Sort by') },
    ...SORTS.map((o) => ({ label: t(o.label), checked: sort === o.id, onSelect: () => setSettings({ librarySort: o.id }) })),
    { divider: true },
    { heading: t('Show as') },
    { label: t('Covers'), icon: 'grid', checked: view === 'grid', onSelect: () => setSettings({ libraryView: 'grid' }) },
    { label: t('List'), icon: 'rows', checked: view === 'list', onSelect: () => setSettings({ libraryView: 'list' }) },
  ]);

  const newShelf = async () => {
    const r = await promptDialog({ title: t('New shelf'), label: t('Shelf name'), placeholder: t('For example: Philosophy'), confirmLabel: t('Create') });
    if (r?.value?.trim()) setSettings({ libraryFilter: 'shelf:' + createShelf(r.value).id });
  };

  const shelfOptions = (e, sh) => openMenu(e.currentTarget, [
    { label: t('Rename shelf'), icon: 'pencil', onSelect: async () => {
      const r = await promptDialog({ title: t('Rename shelf'), label: t('Shelf name'), value: sh.name, confirmLabel: t('Rename') });
      if (r?.value?.trim()) saveShelf({ ...sh, name: r.value.trim() });
    } },
    { label: t('Delete shelf'), icon: 'trash', danger: true, onSelect: async () => {
      const ok = await confirmDialog({ title: t('Delete the “{name}” shelf?', { name: sh.name }), message: t('Books on it stay in your library.'), confirmLabel: t('Delete shelf'), danger: true });
      if (ok) { deleteShelf(sh.id); toast(t('Deleted the “{name}” shelf', { name: sh.name })); }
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
    ? [plural(all.length, 'book'), counts.reading && t('{n} in progress', { n: counts.reading }), counts.finished && t('{n} finished', { n: counts.finished })].filter(Boolean).join(' · ')
    : t('Your PDFs, ready to read');

  return html`
    <div class=${'view library' + (dragging ? ' is-dragging' : '')}
      onDragEnter=${onDragEnter} onDragOver=${onDragOver} onDragLeave=${onDragLeave} onDrop=${onDrop}>
      <div class="band">
      <header class="page-head">
        <div class="page-titles">
          <p class="page-kicker">${greeting()}</p>
          <h1 class="page-title">${t('Library')}</h1>
          <p class="page-sub">${subtitle}</p>
        </div>
        <div class="page-actions">
          ${all.length ? html`<${StreakPill} />
            <button class=${'icon-btn glass search-toggle' + (searchOpen ? ' on' : '')} type="button" aria-label=${t('Search library')}
              aria-expanded=${String(searchOpen)} onClick=${() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery(''); }}>
              <${Icon} name="search" />
            </button>` : null}
          <button class="btn btn-primary" type="button" onClick=${addPdfs}><${Icon} name="plus" /><span>${t('Add PDF')}</span></button>
        </div>
      </header>

      ${all.length ? html`
        <div class=${'searchbar' + (searchOpen ? ' open' : '')}>
          <${Icon} name="search" />
          <input ref=${searchRef} id="library-search" type="search" class="search-input" placeholder=${t('Search titles, authors and tags')}
            value=${query} onInput=${(e) => setQuery(e.currentTarget.value)}
            onKeyDown=${(e) => { if (e.key === 'Escape') { setQuery(''); setSearchOpen(false); } }} />
          ${query ? html`<button class="icon-btn xs" type="button" aria-label=${t('Clear search')} onClick=${() => setQuery('')}><${Icon} name="x" /></button>` : null}
        </div>` : null}

      ${hero ? html`<${ContinueCard} book=${hero} />` : null}
      </div>

      ${all.length || s.wants.size || filter === 'toread' ? html`
        <div class="shelf-bar">
        <div class="chips" role="toolbar" aria-label=${t('Filter books')} ref=${chipsRef}>
          ${chips.map((c) => html`
            <span key=${c.id} class=${'chip-wrap' + (c.shelf ? ' has-menu' : '') + (c.list ? ' chip-sep' : '')}>
              <button type="button" class=${'chip' + (filter === c.id ? ' on' : '')} aria-pressed=${String(filter === c.id)}
                onClick=${() => setSettings({ libraryFilter: c.id })}>
                ${c.icon ? html`<${Icon} name=${c.icon} />` : null}<span>${c.label}</span><span class="chip-n">${c.n}</span>
              </button>
              ${c.shelf && filter === c.id ? html`<button class="icon-btn xs chip-menu" type="button" aria-label=${t('Options for {name}', { name: c.label })}
                  onClick=${(e) => shelfOptions(e, c.shelf)}><${Icon} name="more" /></button>` : null}
            </span>`)}
          <button type="button" class="chip chip-add" onClick=${newShelf}><${Icon} name="plus" /><span>${t('Shelf')}</span></button>
        </div>
        ${filter !== 'toread' ? html`<button class="icon-btn sort-btn" type="button" aria-label=${t('Sort and view')} onClick=${sortMenu}><${Icon} name="sort" /></button>` : null}
        </div>` : null}

      ${filter === 'toread' ? html`<${ToReadList} query=${query} />`
        : !all.length ? html`<${EmptyLibrary} />`
        : !list.length ? (filter === 'dnf' && !query ? html`<${EmptyDnf} />` : html`
          <div class="empty-small">
            <p>${query ? t('No books match “{query}”.', { query }) : activeShelf ? t('Nothing on “{name}” yet. Add books from their ⋯ menu.', { name: activeShelf.name }) : t('No books here yet.')}</p>
            ${query || filter !== 'all' ? html`<button class="btn" type="button" onClick=${() => { setQuery(''); setSettings({ libraryFilter: 'all' }); }}>${t('Show all books')}</button>` : null}
          </div>`)
          : view === 'list'
            ? html`<section class="book-list" aria-label=${t('Books')}>${list.map((b) => html`<${BookRow} key=${b.id} book=${b} />`)}</section>`
            : html`<section class="book-grid" aria-label=${t('Books')}>${list.map((b) => html`<${BookCard} key=${b.id} book=${b} />`)}</section>`}

      ${dragging ? html`<div class="drop-zone" aria-hidden="true"><div><${Icon} name="upload" size="40" /><p>${t('Drop PDFs to add them')}</p></div></div>` : null}
    </div>`;
}

function greeting(d = new Date()) {
  const h = d.getHours();
  return t(h < 5 ? 'Reading late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');
}

function ContinueCard({ book }) {
  const pct = bookPercent(book);
  const page = Math.min(book.progress?.page || 1, book.pages || 1);
  const pace = readingPace();
  const left = Math.max(0, (book.pages || 0) - page);
  // the cover's own colours, blurred into the light it stands in
  const src = coverSrc(book);
  const cloth = clothFor(book.id || book.title);
  const glow = src ? `background-image:url("${String(src).replace(/"/g, '%22')}")` : `background:${cloth.bg}`;
  const flowing = () => { updateBook(book.id, { textMode: true }); openBookAction(book.id); };
  return html`
    <section class="hero" aria-label=${t('Continue reading')} style=${`--glow:${cloth.bg}`}>
      <div class="hero-light" aria-hidden="true"><span style=${glow}></span></div>
      <button class="hero-cover" type="button" onClick=${() => openBookAction(book.id)} aria-label=${t('Resume {title}', { title: book.title })}>
        <span class="book3d"><${Cover} book=${book} size="lg" /></span>
        <span class="ribbon" aria-hidden="true"></span>
      </button>
      <div class="hero-body">
        <p class="eyebrow">${t('Continue reading')}</p>
        <h2 class="hero-title">${book.title}</h2>
        <p class="hero-author">${[book.author && `\u2068${book.author}\u2069`, plural(book.pages || 0, 'page')].filter(Boolean).join(' · ')}</p>
        <div class="hero-progress">
          <${Stroke} value=${pct} label=${t('{pct}% read', { pct })} />
          <p class="hero-meta">
            <span class="folio-num">${t('p. {page}', { page })} <span class="folio-of">${t('of {pages}', { pages: book.pages })}</span></span>
            <span>${left ? t('About {time} left', { time: fmtDuration(left * pace) }) : t('Last read {when}', { when: fmtRelative(book.openedAt) })}</span>
          </p>
        </div>
        <div class="hero-actions">
          <button class="btn btn-primary btn-lg" type="button" onClick=${() => openBookAction(book.id)}><${Icon} name="book-open" /><span>${t('Continue reading')}</span></button>
          <button class="icon-btn glass" type="button" aria-label=${t('Read as flowing text')} title=${t('Read as flowing text')} onClick=${flowing}><${Icon} name="text" /></button>
          ${ttsSupported() ? html`<button class="icon-btn glass" type="button" aria-label=${t('Listen')} title=${t('Listen')} onClick=${() => openBookListening(book.id)}><${Icon} name="headphones" /></button>` : null}
          <button class="icon-btn glass" type="button" aria-label=${t('More for {title}', { title: book.title })} onClick=${(e) => bookMenu(e.currentTarget, book)}><${Icon} name="more" /></button>
        </div>
      </div>
    </section>`;
}

// An empty shelf waiting for books: clothbound volumes, one leaning, a ribbon and a sprig.
const SHELF_ART = html`
  <svg viewBox="0 0 330 190" role="presentation">
    <defs>
      <linearGradient id="sa-blue" x1="0" x2="1"><stop offset="0" stop-color="#3442DD" /><stop offset="1" stop-color="#1E28A8" /></linearGradient>
      <linearGradient id="sa-red" x1="0" x2="1"><stop offset="0" stop-color="#FF6A45" /><stop offset="1" stop-color="#D9381B" /></linearGradient>
      <linearGradient id="sa-ink" x1="0" x2="1"><stop offset="0" stop-color="#2A2E5C" /><stop offset="1" stop-color="#151833" /></linearGradient>
      <linearGradient id="sa-sky" x1="0" x2="1"><stop offset="0" stop-color="#B9C2FF" /><stop offset="1" stop-color="#8F9BFF" /></linearGradient>
      <linearGradient id="sa-sand" x1="0" x2="1"><stop offset="0" stop-color="#F3E3C4" /><stop offset="1" stop-color="#DCC497" /></linearGradient>
      <radialGradient id="sa-glow" cx="0.5" cy="0.6" r="0.6"><stop offset="0" stop-color="#8F9BFF" stop-opacity="0.35" /><stop offset="1" stop-color="#8F9BFF" stop-opacity="0" /></radialGradient>
    </defs>
    <ellipse cx="165" cy="120" rx="170" ry="80" fill="url(#sa-glow)" />
    <rect x="70" y="58" width="30" height="112" rx="3" fill="url(#sa-blue)" />
    <rect x="70" y="72" width="30" height="3" fill="#F4D58D" opacity=".9" /><rect x="70" y="150" width="30" height="3" fill="#F4D58D" opacity=".9" />
    <rect x="78" y="90" width="14" height="44" rx="2" fill="#FFFFFF" opacity=".16" />
    <rect x="102" y="40" width="36" height="130" rx="3" fill="url(#sa-ink)" />
    <rect x="102" y="56" width="36" height="2.5" fill="#F4D58D" opacity=".85" /><rect x="102" y="61" width="36" height="1.5" fill="#F4D58D" opacity=".6" />
    <rect x="110" y="78" width="20" height="40" rx="2" fill="#FFFFFF" opacity=".12" />
    <path d="M128 40h7v54l-3.5-4-3.5 4z" fill="url(#sa-red)" />
    <rect x="140" y="66" width="24" height="104" rx="3" fill="url(#sa-sand)" />
    <rect x="140" y="80" width="24" height="2.5" fill="#B08A4F" opacity=".7" />
    <rect x="166" y="50" width="32" height="120" rx="3" fill="url(#sa-red)" />
    <rect x="166" y="64" width="32" height="3" fill="#FFE2D8" opacity=".75" /><rect x="166" y="152" width="32" height="3" fill="#FFE2D8" opacity=".75" />
    <rect x="174" y="84" width="16" height="42" rx="2" fill="#FFFFFF" opacity=".18" />
    <g transform="rotate(14 214 170)">
      <rect x="204" y="62" width="28" height="108" rx="3" fill="url(#sa-sky)" />
      <rect x="204" y="78" width="28" height="2.5" fill="#FFFFFF" opacity=".7" />
    </g>
    <path d="M252 170c-2-26 8-44 22-52-4 16-10 30-22 52z" fill="#3E9C7A" />
    <path d="M254 170c4-22-2-40-14-50 0 16 4 32 14 50z" fill="#5BB892" />
    <path d="M256 170c10-14 24-18 34-16-10 8-20 13-34 16z" fill="#2F7F62" />
    <rect x="22" y="170" width="286" height="7" rx="3.5" style="fill:var(--line-strong)" />
  </svg>`;

function EmptyDnf() {
  return html`
    <div class="tr-empty dnf-empty">
      <span class="dnf-mark" aria-hidden="true"><${Icon} name="book-x" /></span>
      <p class="tr-empty-title">${t('Books you stopped reading')}</p>
      <p>${t('Not every book is for you. Choose “Move to Did not finish” in a book’s ⋯ menu and it waits here, at the page where you stopped, out of your way.')}</p>
    </div>`;
}

function EmptyLibrary() {
  const s = useStore();
  const openSample = async () => {
    const book = await importSample(SAMPLE_URL);
    if (book) openBookAction(book.id);
  };
  return html`
    <section class="empty" aria-label=${t('Get started')}>
      <div class="empty-art" aria-hidden="true">${SHELF_ART}</div>
      <h2 class="empty-title">${t('Start your shelf')}</h2>
      <p class="empty-text">${t('Add PDFs from your phone or computer. Bookden remembers your page in every book, keeps your highlights and notes, and lets you give each book its own cover.')}</p>
      <div class="empty-actions">
        <button class="btn btn-primary btn-lg" type="button" onClick=${addPdfs}><${Icon} name="plus" /><span>${t('Add your first PDF')}</span></button>
        <${RestoreFromDrive} />
        <button class="btn btn-lg" type="button" onClick=${openSample}><${Icon} name="book-open" /><span>${t('Open the sample guide')}</span></button>
      </div>
      <button class="link-btn empty-toread" type="button" onClick=${() => setSettings({ libraryFilter: 'toread' })}><${Icon} name="bookmark" /><span>${t('Or start a list of books you want to read')}</span></button>
      <p class="empty-hint">${t(s.mode === 'cloud' ? 'Books are saved privately to your account and follow you to your other devices.' : 'Books are saved privately on this device. On a computer you can also drag PDFs onto this page.')}</p>
    </section>`;
}
