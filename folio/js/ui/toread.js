// The To read list: books you want to read one day, written down before you have them.
// Each already looks like a book (a cloth cover made from its title). When you get one,
// adding its PDF moves it into the library under the title and author you wrote.

import { html, useState, useRef, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, state, saveWant, addWants, deleteWant, wantToTop, wantsInOrder } from '../store.js';
import { importFiles, pickFiles } from '../importer.js';
import { Cover, openBookAction } from './books.js';
import { pushOverlay, Sheet, openMenu, toast } from './overlay.js';
import { fold, fmtRelative } from '../util.js';
import { t, plural } from '../i18n.js';

/** A pasted list: one book per line, without the bullets or numbers in front. */
function parseLines(text) {
  return String(text || '').split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•·–]|\d+[.)\-])\s*/, '').trim())
    .filter(Boolean);
}

function addMany(lines) {
  addWants(lines.map((title) => ({ title })));
  toast(t('Added to your To read list: {books}', { books: plural(lines.length, 'book') }), { kind: 'ok' });
}

export function matchesWant(w, query) {
  const q = fold(query).trim();
  if (!q) return true;
  const hay = fold(`${w.title} ${w.author || ''} ${w.note || ''}`);
  return q.split(/\s+/).every((x) => hay.includes(x));
}

/** The list in the Library, with the box you write in at the top. */
export function ToReadList({ query = '' }) {
  useStore();
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const titleRef = useRef(null);
  const all = wantsInOrder();
  const items = all.filter((w) => matchesWant(w, query));

  const add = (e) => {
    e?.preventDefault();
    const lines = parseLines(title);
    if (lines.length === 1) addWants([{ title: lines[0], author }]);
    else if (lines.length > 1) addMany(lines);
    else return;
    setTitle('');
    setAuthor('');
    titleRef.current?.focus();
  };
  // a whole list pasted at once: every line is a book
  const onPaste = (e) => {
    const lines = parseLines(e.clipboardData?.getData('text'));
    if (lines.length < 2) return;
    e.preventDefault();
    addMany(lines);
  };

  return html`
    <section class="toread" aria-label=${t('To read')}>
      <form class="tr-add" onSubmit=${add}>
        <span class="tr-add-mark" aria-hidden="true"><${Icon} name="bookmark" /></span>
        <div class="tr-fields">
          <input ref=${titleRef} id="tr-title" class="tr-in tr-in-title" type="text" dir="auto" autocomplete="off" enterkeyhint="done"
            placeholder=${t('Add a book you want to read')} aria-label=${t('Title')} value=${title}
            onInput=${(e) => setTitle(e.currentTarget.value)} onPaste=${onPaste} />
          ${title.trim() ? html`
            <input id="tr-author" class="tr-in tr-in-author" type="text" dir="auto" autocomplete="off" enterkeyhint="done"
              placeholder=${t('Author (optional)')} aria-label=${t('Author')} value=${author}
              onInput=${(e) => setAuthor(e.currentTarget.value)} />` : null}
        </div>
        <button class="btn btn-primary tr-add-btn" type="submit" disabled=${!title.trim()}>${t('Add')}</button>
      </form>

      ${!all.length ? html`
        <div class="tr-empty">
          <span class="tr-ghosts" aria-hidden="true"><i></i><i></i><i></i></span>
          <p class="tr-empty-title">${t('Books you want to read')}</p>
          <p>${t('Write down books you want to read one day. When you get one, add its PDF and it moves into your library.')}</p>
        </div>`
      : !items.length ? html`<div class="empty-small"><p>${t('Nothing on your To read list matches “{query}”.', { query })}</p></div>`
        : html`<ol class="tr-list">${items.map((w) => html`<${WantRow} key=${w.id} w=${w} />`)}</ol>`}
    </section>`;
}

function WantRow({ w }) {
  return html`
    <li class="tr-item">
      <button class="tr-main" type="button" onClick=${() => openWant(w.id)} aria-label=${t('Edit “{title}”', { title: w.title })}>
        <${Cover} book=${w} size="sm" src=${null} />
        <span class="tr-text">
          <span class="tr-title"><bdi>${w.title}</bdi></span>
          ${w.author ? html`<span class="tr-author"><bdi>${w.author}</bdi></span>` : null}
          ${w.note ? html`<span class="tr-note"><bdi>${w.note}</bdi></span>` : null}
          <span class="tr-meta">${t('Added {when}', { when: fmtRelative(w.createdAt) })}</span>
        </span>
      </button>
      <div class="tr-actions">
        <button class="btn btn-sm tr-pdf" type="button" onClick=${() => addPdfFor(w)}
          aria-label=${t('Add the PDF of “{title}”', { title: w.title })} title=${t('Add the PDF')}>
          <${Icon} name="upload" /><span>${t('Add PDF')}</span>
        </button>
        <button class="icon-btn sm" type="button" aria-label=${t('More for {title}', { title: w.title })}
          onClick=${(e) => wantMenu(e.currentTarget, w)}><${Icon} name="more" /></button>
      </div>
    </li>`;
}

function wantMenu(anchor, w) {
  openMenu(anchor, [
    { label: t('Add the PDF'), icon: 'upload', onSelect: () => addPdfFor(w) },
    { label: t('Edit'), icon: 'pencil', onSelect: () => openWant(w.id) },
    { label: t('Move to the top'), icon: 'sort', onSelect: () => wantToTop(w.id) },
    { divider: true },
    { label: t('Remove from the list'), icon: 'trash', danger: true, onSelect: () => removeWant(w) },
  ]);
}

export function removeWant(w) {
  deleteWant(w.id);
  toast(t('Removed “{title}” from your To read list', { title: w.title }), { action: { label: t('Undo'), onClick: () => saveWant(w) } });
}

/** You got the book: its PDF joins the library under the title and author you wrote, and leaves the list. */
export async function addPdfFor(w) {
  const files = await pickFiles({ multiple: false });
  if (!files.length) return;
  let added = false;
  await importFiles(files.slice(0, 1), {
    as: { title: w.title, ...(w.author ? { author: w.author } : {}) },
    action: (book) => ({ label: t('Read'), onClick: () => openBookAction(book.id) }),
    onAdded: () => { added = true; },
  });
  if (added) deleteWant(w.id);
}

// ---- one book on the list, to edit ---------------------------------------------------------------

export function openWant(id) {
  pushOverlay((close) => html`<${WantSheet} id=${id} close=${close} />`);
}

function WantSheet({ id, close }) {
  useStore();
  const w = state.wants.get(id);
  const [draft, setDraft] = useState(() => ({ title: w?.title || '', author: w?.author || '', note: w?.note || '' }));
  const latest = useRef(draft);
  latest.current = draft;
  // what you typed is kept however the sheet closes
  const commit = () => {
    const cur = state.wants.get(id);
    const d = latest.current;
    if (!cur) return null;
    const next = { title: d.title.trim() || cur.title, author: d.author.trim(), note: d.note.trim() };
    if (next.title === cur.title && next.author === (cur.author || '') && next.note === (cur.note || '')) return cur;
    return saveWant({ ...cur, ...next });
  };
  useEffect(() => () => { commit(); }, []);
  useEffect(() => { if (!w) close(); }, [!w]);
  if (!w) return null;
  const set = (k) => (e) => setDraft({ ...latest.current, [k]: e.currentTarget.value });
  return html`
    <${Sheet} title=${t('Book to read')} onClose=${close} size="sm" cls="want-sheet"
      footer=${html`
        <button class="btn btn-danger-quiet" type="button" onClick=${() => { removeWant(w); close(); }}><${Icon} name="trash" /><span>${t('Remove')}</span></button>
        <span class="spacer"></span>
        <button class="btn" type="button" onClick=${() => { const cur = commit() || w; close(); addPdfFor(cur); }}><${Icon} name="upload" /><span>${t('Add PDF')}</span></button>
        <button class="btn btn-primary" type="button" onClick=${close}>${t('Done')}</button>`}>
      <div class="want-form">
        <div class="want-preview" aria-hidden="true"><${Cover} book=${{ id, title: draft.title.trim() || w.title, author: draft.author.trim() }} size="sm" src=${null} /></div>
        <label class="field" for="tw-title">
          <span class="field-label">${t('Title')}</span>
          <input id="tw-title" class="input" dir="auto" value=${draft.title} onInput=${set('title')} data-autofocus />
        </label>
        <label class="field" for="tw-author">
          <span class="field-label">${t('Author')}</span>
          <input id="tw-author" class="input" dir="auto" value=${draft.author} placeholder=${t('Unknown author')} onInput=${set('author')} />
        </label>
        <label class="field" for="tw-note">
          <span class="field-label">${t('Note')}</span>
          <textarea id="tw-note" class="input" dir="auto" rows="3" value=${draft.note}
            placeholder=${t('Why you want to read it, or who recommended it')} onInput=${set('note')}></textarea>
        </label>
        <p class="want-added">${t('Added {when}', { when: fmtRelative(w.createdAt) })}</p>
      </div>
    </${Sheet}>`;
}
