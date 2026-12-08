// Book details: edit title and author, rating, status, shelves, tags and
// your own notes; see this book's numbers; delete or export.

import { html, useState, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, updateBook, createShelf, getNotes, getDays, bookPercent, loadBookFile } from '../store.js';
import { Sheet, Segmented, Stars, pushOverlay, toast, promptDialog } from './overlay.js';
import { Cover, Stroke, confirmDeleteBook, openBookAction, openCoverAction, giveAnotherTry } from './books.js';
import { aggregate, bookTime, readingPace } from '../stats.js';
import { exportNotes } from '../export.js';
import { showNotebookFor } from './notebook.js';
import { go } from './app.js';
import { saveBlob, canSaveFiles } from '../platform.js';
import { fmtDate, fmtRelative, fmtDuration, fmtBytes, plural, sanitizeFilename } from '../util.js';
import { t, tc } from '../i18n.js';

export function openBookSheet(id) {
  pushOverlay((close) => html`<${BookSheet} id=${id} close=${close} />`);
}

function BookSheet({ id, close }) {
  const s = useStore();
  const book = s.books.get(id);
  const [title, setTitle] = useState(book?.title || '');
  const [author, setAuthor] = useState(book?.author || '');
  const [desc, setDesc] = useState(book?.description || '');
  const [tag, setTag] = useState('');
  const [time, setTime] = useState(null);
  const [notes, setNotes] = useState(null);

  useEffect(() => { if (!book) close(); }, [!!book]);
  useEffect(() => {
    let alive = true;
    getDays().then((d) => { if (alive) setTime(bookTime(aggregate(d), id)); }).catch(() => {});
    getNotes(id).then((n) => { if (alive) setNotes(n); }).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  if (!book) return null;

  const commit = (patch) => {
    const changed = Object.entries(patch).some(([k, v]) => book[k] !== v);
    if (changed) updateBook(id, patch);
  };
  const saveTitle = () => { const v = title.trim(); if (!v) { setTitle(book.title); return; } commit({ title: v }); };
  const addTag = (e) => {
    e?.preventDefault();
    const v = tag.trim().replace(/^#/, '');
    if (!v) return;
    if (!book.tags.some((x) => x.toLowerCase() === v.toLowerCase())) updateBook(id, { tags: [...book.tags, v] });
    setTag('');
  };
  const toggleShelf = (sid) => {
    updateBook(id, { shelves: book.shelves.includes(sid) ? book.shelves.filter((x) => x !== sid) : [...book.shelves, sid] });
  };
  const newShelf = async () => {
    const r = await promptDialog({ title: t('New shelf'), label: t('Shelf name'), placeholder: t('For example: Philosophy'), confirmLabel: t('Create') });
    if (r?.value?.trim()) {
      const sh = createShelf(r.value);
      updateBook(id, { shelves: [...book.shelves, sh.id] });
    }
  };
  const del = async () => { if (await confirmDeleteBook(book)) close(); };
  const download = async () => {
    try {
      const blob = await loadBookFile(book);
      if (!blob) { toast(t('The PDF isn’t on this device.'), { kind: 'error' }); return; }
      const name = book.fileName && /\.pdf$/i.test(book.fileName) ? book.fileName : `${sanitizeFilename(book.title)}.pdf`;
      if (await saveBlob(blob, name)) toast(t('Saved a copy of the PDF'), { kind: 'ok' });
    } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const showNotes = () => { showNotebookFor(id); close(); go('notebook'); };

  const pct = bookPercent(book);
  const shelves = [...s.shelves.values()].sort((a, b) => a.name.localeCompare(b.name));
  const highlights = notes?.filter((n) => n.kind === 'highlight').length ?? 0;
  const bookmarks = notes?.filter((n) => n.kind === 'bookmark').length ?? 0;
  const page = book.progress?.page || 1;
  const left = Math.max(0, book.pages - page);
  const fileLine = s.mode === 'cloud' ? t({
    cloud: 'The PDF is saved in your account, so it opens on all your devices.',
    uploading: 'Uploading the PDF to your account…',
    device: book.fileNote === 'too-large' ? 'This PDF is over 20 MB, so it stays on the device you added it from.' : 'This PDF is only on the device you added it from.',
  }[book.fileState] || '') : null;

  return html`
    <${Sheet} title=${t('Book details')} size="lg" onClose=${close} cls="book-sheet"
      footer=${html`
        <button class="btn btn-danger-quiet" type="button" onClick=${del}><${Icon} name="trash" /><span>${t('Delete')}</span></button>
        <span class="spacer"></span>
        ${canSaveFiles() ? html`<button class="btn btn-quiet hide-narrow" type="button" onClick=${download}><${Icon} name="download" /><span>${t('Save PDF')}</span></button>` : null}
        <button class="btn btn-primary" type="button" onClick=${() => { if (book.status === 'dnf') giveAnotherTry(book); close(); openBookAction(id); }}>
          <${Icon} name="book-open" /><span>${t(book.status === 'new' ? 'Start reading' : book.status === 'finished' ? 'Read again' : book.status === 'dnf' ? 'Give it another try' : 'Continue')}</span>
        </button>`}>
      <div class="bd">
        <div class="bd-side">
          <button class="bd-cover" type="button" onClick=${() => openCoverAction(id)} aria-label=${t('Change cover')}>
            <${Cover} book=${book} size="lg" />
            <span class="bd-cover-edit"><${Icon} name="image" />${t('Change cover')}</span>
          </button>
          <div class="bd-progress">
            <${Stroke} value=${pct} label=${t('{pct}% read', { pct })} />
            <span>${book.status === 'finished' ? t('Finished') : book.status === 'new' ? t('Not started')
              : book.status === 'dnf' ? t('Stopped at page {page} of {pages}', { page, pages: book.pages })
              : t('{pct}% · page {page} of {pages}', { pct, page, pages: book.pages })}</span>
          </div>
        </div>
        <div class="bd-main">
          <label class="field" for="bd-title">
            <span class="field-label">${t('Title')}</span>
            <input id="bd-title" class="input bd-title" value=${title} onInput=${(e) => setTitle(e.currentTarget.value)} onBlur=${saveTitle}
              onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          </label>
          <label class="field" for="bd-author">
            <span class="field-label">${t('Author')}</span>
            <input id="bd-author" class="input" value=${author} placeholder=${t('Unknown author')} onInput=${(e) => setAuthor(e.currentTarget.value)}
              onBlur=${() => commit({ author: author.trim() })} onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          </label>
          <div class="bd-inline">
            <${Stars} value=${book.rating} onChange=${(v) => updateBook(id, { rating: v })} />
            <button type="button" class=${'btn btn-sm' + (book.favorite ? ' is-fav' : '')} aria-pressed=${String(book.favorite)}
              onClick=${() => updateBook(id, { favorite: !book.favorite })}>
              <${Icon} name=${book.favorite ? 'heart-fill' : 'heart'} /><span>${t(book.favorite ? 'Favorite' : 'Add to favorites')}</span>
            </button>
          </div>
          <div class="field status-field">
            <span class="field-label">${t('Status')}</span>
            <${Segmented} label=${t('Status')} size="full status-seg" value=${book.status} onChange=${(v) => {
              const patch = { status: v };
              if (v === 'new') patch.progress = { page: 1, percent: 0 };
              updateBook(id, patch);
            }} options=${[{ value: 'new', label: t('Not started') }, { value: 'reading', label: tc('filter', 'Reading') }, { value: 'finished', label: t('Finished') }, { value: 'dnf', label: t('Did not finish') }]} />
          </div>

          <dl class="bd-facts">
            <div><dt>${t('Time spent')}</dt><dd>${time ? fmtDuration(time.ms) : '…'}</dd></div>
            <div><dt>${t('Last read')}</dt><dd>${book.openedAt ? fmtRelative(book.openedAt) : t('Not yet')}</dd></div>
            ${book.status === 'reading' && left ? html`<div><dt>${t('Time left')}</dt><dd>${t('About {time}', { time: fmtDuration(left * readingPace()) })}</dd></div>` : null}
            ${book.finishedAt ? html`<div><dt>${tc('date', 'Finished')}</dt><dd>${fmtDate(book.finishedAt)}</dd></div>` : null}
            ${book.status === 'dnf' && book.dnfAt ? html`<div><dt>${tc('date', 'Stopped')}</dt><dd>${fmtDate(book.dnfAt)}</dd></div>` : null}
            <div><dt>${t('Added')}</dt><dd>${fmtDate(book.addedAt)}</dd></div>
            <div><dt>${t('Length')}</dt><dd>${plural(book.pages, 'page')}${book.size ? ` · ${fmtBytes(book.size)}` : ''}</dd></div>
            <div><dt>${t('Your marks')}</dt><dd>${notes ? html`<button class="link-btn" type="button" onClick=${showNotes} disabled=${!highlights && !bookmarks}>${plural(highlights, 'highlight')}${t(', ')}${plural(bookmarks, 'bookmark')}</button>` : '…'}</dd></div>
          </dl>
          ${notes && highlights + bookmarks > 0 && canSaveFiles() ? html`<button class="btn btn-sm" type="button" onClick=${() => exportNotes(book, notes)}><${Icon} name="download" /><span>${t('Export highlights and notes')}</span></button>` : null}

          <div class="field">
            <span class="field-label">${t('Shelves')}</span>
            <div class="chip-set">
              ${shelves.map((sh) => html`
                <button key=${sh.id} type="button" class=${'chip' + (book.shelves.includes(sh.id) ? ' on' : '')} aria-pressed=${String(book.shelves.includes(sh.id))} onClick=${() => toggleShelf(sh.id)}>
                  ${book.shelves.includes(sh.id) ? html`<${Icon} name="check" />` : null}<span>${sh.name}</span>
                </button>`)}
              <button type="button" class="chip chip-add" onClick=${newShelf}><${Icon} name="plus" /><span>${t('New shelf')}</span></button>
            </div>
          </div>

          <div class="field">
            <span class="field-label">${t('Tags')}</span>
            <div class="chip-set">
              ${book.tags.map((tg) => html`
                <span key=${tg} class="tag">${tg}<button type="button" aria-label=${t('Remove tag {tag}', { tag: tg })} onClick=${() => updateBook(id, { tags: book.tags.filter((x) => x !== tg) })}><${Icon} name="x" /></button></span>`)}
              <form class="tag-form" onSubmit=${addTag}>
                <input id="bd-tag" class="tag-input" placeholder=${t('Add a tag')} value=${tag} onInput=${(e) => setTag(e.currentTarget.value)} onBlur=${() => tag.trim() && addTag()} />
              </form>
            </div>
          </div>

          <label class="field" for="bd-desc">
            <span class="field-label">${t('Your notes about this book')}</span>
            <textarea id="bd-desc" class="input" rows="3" placeholder=${t('Why you’re reading it, who recommended it, what you thought…')} value=${desc}
              onInput=${(e) => setDesc(e.currentTarget.value)} onBlur=${() => commit({ description: desc.trim() })}></textarea>
          </label>
          ${fileLine ? html`<p class="bd-file"><${Icon} name=${book.fileState === 'cloud' ? 'cloud' : 'device'} />${fileLine}</p>` : null}
        </div>
      </div>
    </${Sheet}>`;
}
