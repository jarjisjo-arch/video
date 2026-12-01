// Panels and floating bars used by the reader.

import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { Sheet, Segmented, Switch, pushOverlay, confirmDialog } from './overlay.js';
import { renderPageCanvas } from '../pdf.js';
import { searchDoc } from '../reader/search.js';
import { canvasToBlob, clamp, fmtShortDate } from '../util.js';
import { isTouch } from '../platform.js';
import { TEXT_MIN, TEXT_MAX } from './textmode.js';

export const HL_COLORS = [
  { id: 'yellow', label: 'Yellow' },
  { id: 'green', label: 'Green' },
  { id: 'blue', label: 'Blue' },
  { id: 'pink', label: 'Pink' },
  { id: 'purple', label: 'Purple' },
];

export const PAGE_THEMES = [
  { id: 'paper', label: 'Paper' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'dusk', label: 'Dusk' },
  { id: 'night', label: 'Night' },
];

export function chapterAt(outline, page) {
  let found = null;
  for (const item of outline || []) {
    if (item.page && item.page <= page) {
      if (!found || item.page >= found.page) found = item;
    }
  }
  return found;
}

// ---- contents: chapters, pages, bookmarks, highlights ---------------------------------------

export function ContentsPanel({ doc, outline, notes, page, pages, onClose, onGoPage, onGoItem, onEditNote, onDeleteNote, tab: initialTab }) {
  const bookmarks = notes.filter((n) => n.kind === 'bookmark').sort((a, b) => a.page - b.page);
  const highlights = notes.filter((n) => n.kind === 'highlight')
    .sort((a, b) => a.page - b.page || (a.rects?.[0]?.[2] ?? 0) - (b.rects?.[0]?.[2] ?? 0));
  const [tab, setTab] = useState(initialTab || (outline.length ? 'toc' : 'pages'));
  const tabs = [
    outline.length ? { value: 'toc', label: 'Chapters' } : null,
    { value: 'pages', label: 'Pages' },
    { value: 'marks', label: `Bookmarks${bookmarks.length ? ` ${bookmarks.length}` : ''}` },
    { value: 'notes', label: `Highlights${highlights.length ? ` ${highlights.length}` : ''}` },
  ].filter(Boolean);
  return html`
    <${Sheet} title="Contents" variant="side" onClose=${onClose} cls="contents-sheet">
      <div class="contents-tabs"><${Segmented} label="Show" value=${tab} options=${tabs} onChange=${setTab} size="full" /></div>
      ${tab === 'toc' ? html`<${TocList} outline=${outline} page=${page} onGo=${(it) => { onGoItem(it); onClose(); }} />` : null}
      ${tab === 'pages' ? html`<${Thumbs} doc=${doc} pages=${pages} page=${page} onGo=${(p) => { onGoPage(p); onClose(); }} />` : null}
      ${tab === 'marks' ? (bookmarks.length ? html`
        <ul class="plain-list">
          ${bookmarks.map((b) => html`
            <li key=${b.id} class="mark-item">
              <button class="mark-main" type="button" onClick=${() => { onGoPage(b.page); onClose(); }}>
                <span class="mark-page"><${Icon} name="bookmark-fill" />Page ${b.page}</span>
                <span class="mark-label">${b.label || b.text || ''}</span>
              </button>
              <button class="icon-btn sm" type="button" aria-label=${`Remove bookmark on page ${b.page}`} onClick=${() => onDeleteNote(b)}><${Icon} name="trash" /></button>
            </li>`)}
        </ul>` : html`<p class="panel-empty">No bookmarks yet. Tap the ribbon at the top of the reader to bookmark a page.</p>`) : null}
      ${tab === 'notes' ? (highlights.length ? html`
        <ul class="plain-list">
          ${highlights.map((h) => html`
            <li key=${h.id} class=${'note-item hlc-' + (h.color || 'yellow')}>
              <button class="note-main" type="button" onClick=${() => { onGoPage(h.page); onClose(); }}>
                <span class="note-quote">${h.text}</span>
                ${h.note ? html`<span class="note-text">${h.note}</span>` : null}
                <span class="note-meta">Page ${h.page} · ${fmtShortDate(h.createdAt)}</span>
              </button>
              <button class="icon-btn sm" type="button" aria-label="Edit note" onClick=${() => onEditNote(h)}><${Icon} name="pencil" /></button>
            </li>`)}
        </ul>` : html`<p class="panel-empty">Select text on a page to highlight it or add a note.</p>`) : null}
    </${Sheet}>`;
}

function TocList({ outline, page, onGo }) {
  const current = chapterAt(outline, page);
  const ref = useRef(null);
  useEffect(() => { ref.current?.querySelector('.toc-item.on')?.scrollIntoView({ block: 'center' }); }, []);
  return html`
    <ul class="toc" ref=${ref}>
      ${outline.map((it, i) => html`
        <li key=${i}>
          <button type="button" class=${'toc-item' + (it === current ? ' on' : '')} style=${`--level:${Math.min(it.level, 5)}`}
            onClick=${() => onGo(it)} disabled=${!it.page && !it.dest && !it.url}>
            <span class="toc-title">${it.title}</span>
            ${it.page ? html`<span class="toc-page">${it.page}</span>` : null}
          </button>
        </li>`)}
    </ul>`;
}

const thumbCache = new WeakMap();

function Thumbs({ doc, pages, page, onGo }) {
  const ref = useRef(null);
  const [, force] = useState(0);
  useEffect(() => {
    let cache = thumbCache.get(doc);
    if (!cache) { cache = new Map(); thumbCache.set(doc, cache); }
    const queue = [];
    let active = 0;
    let alive = true;
    const pump = () => {
      while (alive && active < 2 && queue.length) {
        const n = queue.shift();
        if (cache.has(n)) continue;
        active++;
        cache.set(n, null);
        renderPageCanvas(doc, n, { width: Math.round(116 * Math.min(2, devicePixelRatio || 1)) })
          .then((c) => canvasToBlob(c, 'image/jpeg', 0.8))
          .then((b) => { cache.set(n, URL.createObjectURL(b)); if (alive) force((x) => x + 1); })
          .catch(() => cache.delete(n))
          .finally(() => { active--; pump(); });
      }
    };
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const n = Number(e.target.dataset.page);
        if (!cache.has(n) && !queue.includes(n)) queue.push(n);
      }
      pump();
    }, { root: ref.current?.closest('.sheet-body'), rootMargin: '400px 0px' });
    ref.current?.querySelectorAll('.thumb').forEach((el) => io.observe(el));
    ref.current?.querySelector('.thumb.on')?.scrollIntoView({ block: 'center' });
    return () => { alive = false; io.disconnect(); };
  }, [doc]);
  const cache = thumbCache.get(doc) || new Map();
  const list = [];
  for (let n = 1; n <= pages; n++) list.push(n);
  return html`
    <div class="thumbs" ref=${ref}>
      ${list.map((n) => html`
        <button key=${n} type="button" class=${'thumb' + (n === page ? ' on' : '')} data-page=${n} onClick=${() => onGo(n)}
          aria-label=${`Page ${n}`}>
          <span class="thumb-img">${cache.get(n) ? html`<img src=${cache.get(n)} alt="" />` : null}</span>
          <span class="thumb-n">${n}</span>
        </button>`)}
    </div>`;
}

// ---- display settings -------------------------------------------------------------------------------

export function DisplayPanel({ settings, set, textMode, setTextMode, zoomPct, onZoom, onRotate, onClose }) {
  const r = settings;
  const reflow = r.reflow;
  return html`
    <${Sheet} title="Display" variant="side" size="sm" onClose=${onClose} cls="display-sheet">
      <div class="disp-section">
        <h3 class="disp-h">Page color</h3>
        <div class="theme-swatches" role="radiogroup" aria-label="Page color">
          ${PAGE_THEMES.map((t) => html`
            <button key=${t.id} type="button" role="radio" aria-checked=${String(r.pageTheme === t.id)}
              class=${'swatch swatch-' + t.id + (r.pageTheme === t.id ? ' on' : '')} onClick=${() => set({ pageTheme: t.id })}>
              <span class="swatch-chip">Aa</span><span>${t.label}</span>
            </button>`)}
        </div>
        <label class="slider-row" for="rd-brightness">
          <${Icon} name="sun" /><span class="slider-label">Brightness</span>
          <input id="rd-brightness" type="range" min="35" max="100" step="1" value=${Math.round(r.brightness * 100)}
            onInput=${(e) => set({ brightness: Number(e.currentTarget.value) / 100 })} />
        </label>
        <label class="slider-row" for="rd-warmth">
          <${Icon} name="sunset" /><span class="slider-label">Warmth</span>
          <input id="rd-warmth" type="range" min="0" max="60" step="1" value=${Math.round(r.warmth * 100)}
            onInput=${(e) => set({ warmth: Number(e.currentTarget.value) / 100 })} />
        </label>
      </div>

      <div class="disp-section">
        <h3 class="disp-h">Reading mode</h3>
        <${Segmented} label="Reading mode" size="full" value=${textMode ? 'text' : 'page'} onChange=${(v) => setTextMode(v === 'text')}
          options=${[{ value: 'page', label: 'Original pages', icon: 'single-page' }, { value: 'text', label: 'Flowing text', icon: 'text' }]} />
        <p class="disp-hint">${textMode
          ? 'One continuous column you scroll through, in the text size you choose. Pictures and page layout are left out.'
          : 'Each page exactly as it was printed. Switch to flowing text to scroll and resize the words.'}</p>
        <${Switch} id="rd-default-flow" label="Open every book in flowing text" checked=${r.defaultMode === 'text'}
          onChange=${(v) => set({ defaultMode: v ? 'text' : 'pages' })} />
      </div>

      ${textMode ? html`
        <div class="disp-section">
          <h3 class="disp-h">Text size</h3>
          <div class="size-row">
            <button class="icon-btn sm" type="button" aria-label="Smaller text" disabled=${reflow.size <= TEXT_MIN}
              onClick=${() => set({ reflow: { size: clamp(reflow.size - 1, TEXT_MIN, TEXT_MAX) } })}><span class="fs-a fs-a-sm" aria-hidden="true">A</span></button>
            <input id="rd-text-size" type="range" min=${TEXT_MIN} max=${TEXT_MAX} step="1" value=${reflow.size} aria-label="Text size"
              onInput=${(e) => set({ reflow: { size: Number(e.currentTarget.value) } })} />
            <button class="icon-btn sm" type="button" aria-label="Larger text" disabled=${reflow.size >= TEXT_MAX}
              onClick=${() => set({ reflow: { size: clamp(reflow.size + 1, TEXT_MIN, TEXT_MAX) } })}><span class="fs-a fs-a-lg" aria-hidden="true">A</span></button>
            <output class="fs-val">${reflow.size}</output>
          </div>
          <p class="disp-hint">You can also pinch the text, or use Ctrl and + or − on a keyboard.</p>
          <h3 class="disp-h">Typeface</h3>
          <${Segmented} label="Font" size="full" value=${reflow.font} onChange=${(v) => set({ reflow: { font: v } })}
            options=${[{ value: 'serif', label: 'Literata' }, { value: 'sans', label: 'Figtree' }, { value: 'legible', label: 'Hyperlegible' }]} />
          <${Segmented} label="Line spacing" size="full" value=${String(reflow.lineHeight)} onChange=${(v) => set({ reflow: { lineHeight: Number(v) } })}
            options=${[{ value: '1.4', label: 'Tight' }, { value: '1.65', label: 'Normal' }, { value: '1.95', label: 'Loose' }]} />
          <${Segmented} label="Margins" size="full" value=${reflow.width} onChange=${(v) => set({ reflow: { width: v } })}
            options=${[{ value: 'narrow', label: 'Narrow column' }, { value: 'medium', label: 'Medium' }, { value: 'wide', label: 'Wide' }]} />
          <${Segmented} label="Alignment" size="full" value=${reflow.align} onChange=${(v) => set({ reflow: { align: v } })}
            options=${[{ value: 'left', label: 'Left aligned' }, { value: 'justify', label: 'Justified' }]} />
          <${Switch} id="rd-page-numbers" label="Show page numbers in the text" hint="Small numbers mark where each printed page begins."
            checked=${reflow.pageNumbers !== false} onChange=${(v) => set({ reflow: { pageNumbers: v } })} />
        </div>` : html`
        <div class="disp-section">
          <h3 class="disp-h">Layout</h3>
          <${Segmented} label="Layout" size="full" value=${r.layout} onChange=${(v) => set({ layout: v })}
            options=${[
              { value: 'scroll', label: 'Scroll', icon: 'layout-scroll' },
              { value: 'paged', label: 'Pages', icon: 'layout-page' },
              { value: 'horizontal', label: 'Swipe', icon: 'layout-horizontal' },
            ]} />
          <${Switch} id="rd-spread" label="Two pages side by side" hint="Like an open book. Best on wide screens."
            checked=${r.spread === 'odd'} onChange=${(v) => set({ spread: v ? 'odd' : 'none' })} />
          <div class="zoom-row">
            <button class="icon-btn" type="button" aria-label="Zoom out" onClick=${() => onZoom('out')}><${Icon} name="zoom-out" /></button>
            <output class="zoom-pct">${zoomPct}</output>
            <button class="icon-btn" type="button" aria-label="Zoom in" onClick=${() => onZoom('in')}><${Icon} name="zoom-in" /></button>
            <button class="btn btn-sm" type="button" onClick=${() => onZoom('page-width')}>Fit width</button>
            <button class="btn btn-sm" type="button" onClick=${() => onZoom('page-fit')}>Fit page</button>
          </div>
          <button class="btn btn-sm" type="button" onClick=${onRotate}><${Icon} name="rotate" /><span>Rotate pages</span></button>
        </div>`}

      <div class="disp-section">
        <h3 class="disp-h">Behavior</h3>
        <${Switch} id="rd-taps" label="Tap page edges to turn" hint="In Pages and Swipe layouts. Tap the middle to show or hide controls."
          checked=${r.tapZones} onChange=${(v) => set({ tapZones: v })} />
        <${Switch} id="rd-anim" label="Page-turn animation" checked=${r.animate} onChange=${(v) => set({ animate: v })} />
        <${Switch} id="rd-awake" label="Keep the screen on while reading" checked=${r.keepAwake} onChange=${(v) => set({ keepAwake: v })} />
      </div>
    </${Sheet}>`;
}

// ---- search ---------------------------------------------------------------------------------

export function SearchPanel({ doc, query: initial, onClose, onPick, onQuery }) {
  const [query, setQuery] = useState(initial || '');
  const [state, setState] = useState({ results: null, progress: 0, running: false, truncated: false });
  const ctl = useRef(null);
  const run = async (q) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    if (!q.trim()) { setState({ results: null, progress: 0, running: false }); return; }
    onQuery?.(q);
    setState({ results: [], progress: 0, running: true });
    const r = await searchDoc(doc, q, { signal: c.signal, onProgress: (p) => { if (!c.signal.aborted) setState((s) => ({ ...s, progress: p })); } });
    if (!c.signal.aborted) setState({ results: r.results, progress: 1, running: false, truncated: r.truncated });
  };
  useEffect(() => { if (initial) run(initial); return () => ctl.current?.abort(); }, []);
  const grouped = [];
  for (const r of state.results || []) {
    const g = grouped[grouped.length - 1];
    if (g && g.page === r.page) g.items.push(r); else grouped.push({ page: r.page, items: [r] });
  }
  return html`
    <${Sheet} title="Search this book" variant="side" onClose=${onClose} cls="search-sheet">
      <form class="search-form" onSubmit=${(e) => { e.preventDefault(); run(query); }}>
        <div class="searchbar open">
          <${Icon} name="search" />
          <input id="book-search" class="search-input" type="search" placeholder="Words or a phrase" value=${query} data-autofocus
            enterkeyhint="search" onInput=${(e) => setQuery(e.currentTarget.value)} />
        </div>
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
      ${state.running ? html`<div class="search-progress"><div class="stroke"><i style=${`width:${Math.round(state.progress * 100)}%`}></i></div><span>Searching… ${state.results?.length || 0} found</span></div>` : null}
      ${state.results && !state.running ? html`<p class="search-count">${state.results.length ? `${state.results.length}${state.truncated ? '+' : ''} ${state.results.length === 1 ? 'match' : 'matches'}` : 'No matches. Scanned pages have no searchable text.'}</p>` : null}
      <ul class="plain-list results">
        ${grouped.map((g) => html`
          <li key=${g.page} class="result-group">
            <p class="result-page">Page ${g.page}</p>
            ${g.items.map((r, i) => html`
              <button key=${i} class="result" type="button" onClick=${() => onPick(r.page, query)}>
                <span>${r.before}</span><mark>${r.match}</mark><span>${r.after}</span>
              </button>`)}
          </li>`)}
      </ul>
    </${Sheet}>`;
}

export function FindBar({ query, find, onPrev, onNext, onClose, onOpen }) {
  const total = find?.matchesCount?.total || 0;
  const cur = find?.matchesCount?.current || 0;
  return html`
    <div class="findbar" role="search">
      <button class="findbar-q" type="button" onClick=${onOpen}><${Icon} name="search" /><span>${query}</span></button>
      <span class="findbar-n">${total ? `${cur} of ${total}` : find?.state === 3 ? 'Searching…' : 'No matches'}</span>
      <button class="icon-btn sm" type="button" aria-label="Previous match" onClick=${onPrev}><${Icon} name="chevron-up" /></button>
      <button class="icon-btn sm" type="button" aria-label="Next match" onClick=${onNext}><${Icon} name="chevron-down" /></button>
      <button class="icon-btn sm" type="button" aria-label="Close search" onClick=${onClose}><${Icon} name="x" /></button>
    </div>`;
}

// ---- notes ------------------------------------------------------------------------------------------

export function openNoteEditor(note, { onSave, onDelete, canAsk, onAsk } = {}) {
  pushOverlay((close) => html`<${NoteSheet} note=${note} close=${close} onSave=${onSave} onDelete=${onDelete} canAsk=${canAsk} onAsk=${onAsk} />`);
}

function NoteSheet({ note, close, onSave, onDelete, canAsk, onAsk }) {
  const [text, setText] = useState(note.note || '');
  const [color, setColor] = useState(note.color || 'yellow');
  const save = () => { onSave?.({ ...note, note: text.trim(), color }); close(); };
  const del = async () => {
    const ok = await confirmDialog({ title: 'Delete this highlight?', message: note.note ? 'Its note will be deleted too.' : '', confirmLabel: 'Delete', danger: true });
    if (ok) { onDelete?.(note); close(); }
  };
  return html`
    <${Sheet} title=${note.note ? 'Edit note' : 'Add a note'} size="md" onClose=${save}
      footer=${html`
        <button class="btn btn-danger-quiet" type="button" onClick=${del}><${Icon} name="trash" /><span>Delete</span></button>
        <span class="spacer"></span>
        ${canAsk ? html`<button class="btn" type="button" onClick=${() => { close(); onAsk?.(note); }}><${Icon} name="sparkles" /><span>Ask Claude</span></button>` : null}
        <button class="btn btn-primary" type="button" onClick=${save}>Save</button>`}>
      <blockquote class=${'quote hlc-' + color}>${note.text}</blockquote>
      <div class="color-row" role="radiogroup" aria-label="Highlight color">
        ${HL_COLORS.map((c) => html`
          <button key=${c.id} type="button" role="radio" aria-checked=${String(color === c.id)} aria-label=${c.label}
            class=${'dot dot-' + c.id + (color === c.id ? ' on' : '')} onClick=${() => setColor(c.id)}></button>`)}
      </div>
      <label class="field" for="note-text">
        <span class="field-label">Your note</span>
        <textarea id="note-text" class="input" rows="5" placeholder="What do you think about this passage?" value=${text}
          data-autofocus=${isTouch ? undefined : ''} onInput=${(e) => setText(e.currentTarget.value)}></textarea>
      </label>
      <p class="disp-hint">Page ${note.page}${note.chapter ? ` · ${note.chapter}` : ''}</p>
    </${Sheet}>`;
}

// ---- look up -------------------------------------------------------------------------------------------

export function openLookup(text, { canAsk, onAsk } = {}) {
  pushOverlay((close) => html`<${LookupSheet} text=${text} close=${close} canAsk=${canAsk} onAsk=${onAsk} />`);
}

function LookupSheet({ text, close, canAsk, onAsk }) {
  const word = text.trim().split(/\s+/).length <= 3 ? text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : '';
  const [def, setDef] = useState(word ? { loading: true } : null);
  useEffect(() => {
    if (!word || globalThis.claude) { setDef(null); return; }
    let alive = true;
    fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive) return;
        const e = Array.isArray(j) ? j[0] : null;
        const meanings = (e?.meanings || []).slice(0, 3).map((m) => ({ pos: m.partOfSpeech, defs: (m.definitions || []).slice(0, 2).map((d) => d.definition) }));
        setDef(meanings.length ? { word: e.word, phonetic: e.phonetic, meanings } : null);
      })
      .catch(() => alive && setDef(null));
    return () => { alive = false; };
  }, [word]);
  const q = encodeURIComponent(text.trim().slice(0, 200));
  return html`
    <${Sheet} title=${word ? `Look up “${word}”` : 'Look up'} size="md" onClose=${close}>
      ${def?.loading ? html`<p class="disp-hint">Looking it up…</p>` : null}
      ${def?.meanings ? html`
        <div class="definition">
          <p class="def-word">${def.word} ${def.phonetic ? html`<span>${def.phonetic}</span>` : null}</p>
          ${def.meanings.map((m, i) => html`<div key=${i}><p class="def-pos">${m.pos}</p><ol>${m.defs.map((d, j) => html`<li key=${j}>${d}</li>`)}</ol></div>`)}
        </div>` : null}
      ${!word ? html`<blockquote class="quote">${text}</blockquote>` : null}
      <div class="lookup-links">
        ${canAsk ? html`<button class="btn btn-primary" type="button" onClick=${() => { close(); onAsk?.(); }}><${Icon} name="sparkles" /><span>Explain with Claude</span></button>` : null}
        <a class="btn" href=${`https://www.google.com/search?q=${word ? 'define+' + encodeURIComponent(word) : q}`} target="_blank" rel="noopener"><${Icon} name="search" /><span>Search the web</span></a>
        <a class="btn" href=${`https://en.wikipedia.org/w/index.php?search=${q}`} target="_blank" rel="noopener"><${Icon} name="book" /><span>Wikipedia</span></a>
        <a class="btn" href=${`https://translate.google.com/?sl=auto&op=translate&text=${q}`} target="_blank" rel="noopener"><${Icon} name="globe" /><span>Translate</span></a>
      </div>
    </${Sheet}>`;
}

// ---- selection toolbar and highlight popover ---------------------------------------------------------------

function Floating({ anchor, children, cls }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = clamp(anchor.left + anchor.width / 2 - w / 2, 8, innerWidth - w - 8);
    let top = anchor.top - h - 10;
    if (top < 64) top = Math.min(anchor.bottom + 10, innerHeight - h - 8);
    setPos({ left, top });
  }, [anchor?.left, anchor?.top, anchor?.width, anchor?.bottom]);
  return html`<div ref=${ref} class=${'floating ' + cls} style=${pos ? `left:${pos.left}px;top:${pos.top}px` : 'left:-9999px;top:0'}>${children}</div>`;
}

export function SelectionBar({ sel, onColor, onNote, onCopy, onLookup, onSearch, onSpeak, onAsk }) {
  const body = html`
    <div class="selbar-colors" role="group" aria-label="Highlight">
      ${HL_COLORS.map((c) => html`<button key=${c.id} type="button" class=${'dot dot-' + c.id} aria-label=${`Highlight ${c.label.toLowerCase()}`}
        onMouseDown=${(e) => e.preventDefault()} onClick=${() => onColor(c.id)}></button>`)}
    </div>
    <div class="selbar-actions">
      <button type="button" class="selbar-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${onNote}><${Icon} name="note" /><span>Note</span></button>
      <button type="button" class="selbar-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${onCopy}><${Icon} name="copy" /><span>Copy</span></button>
      <button type="button" class="selbar-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${onLookup}><${Icon} name="book" /><span>Look up</span></button>
      <button type="button" class="selbar-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${onSearch}><${Icon} name="search" /><span>Find</span></button>
      ${onSpeak ? html`<button type="button" class="selbar-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${onSpeak}><${Icon} name="speaker" /><span>Read</span></button>` : null}
      ${onAsk ? html`<button type="button" class="selbar-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${onAsk}><${Icon} name="sparkles" /><span>Ask</span></button>` : null}
    </div>`;
  if (isTouch) return html`<div class="selbar selbar-dock" role="toolbar" aria-label="Selected text">${body}</div>`;
  return html`<${Floating} anchor=${sel.bounds} cls="selbar" >${body}</${Floating}>`;
}

export function HighlightPopover({ note, at, onColor, onNote, onCopy, onDelete, onAsk, onClose }) {
  useEffect(() => {
    const off = (e) => { if (!e.target.closest('.hl-pop')) onClose(); };
    const t = setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', off, true); };
  }, []);
  const anchor = { left: at.x - 1, top: at.y - 8, width: 2, bottom: at.y + 8 };
  return html`
    <${Floating} anchor=${anchor} cls="selbar hl-pop">
      <div class="selbar-colors" role="radiogroup" aria-label="Highlight color">
        ${HL_COLORS.map((c) => html`<button key=${c.id} type="button" role="radio" aria-checked=${String(note.color === c.id)}
          class=${'dot dot-' + c.id + (note.color === c.id ? ' on' : '')} aria-label=${c.label} onClick=${() => onColor(c.id)}></button>`)}
      </div>
      <div class="selbar-actions">
        <button type="button" class="selbar-btn" onClick=${onNote}><${Icon} name="note" /><span>${note.note ? 'Note' : 'Add note'}</span></button>
        <button type="button" class="selbar-btn" onClick=${onCopy}><${Icon} name="copy" /><span>Copy</span></button>
        ${onAsk ? html`<button type="button" class="selbar-btn" onClick=${onAsk}><${Icon} name="sparkles" /><span>Ask</span></button>` : null}
        <button type="button" class="selbar-btn danger" onClick=${onDelete}><${Icon} name="trash" /><span>Delete</span></button>
      </div>
    </${Floating}>`;
}
