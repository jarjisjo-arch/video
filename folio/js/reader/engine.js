// ReaderEngine: PDF.js's viewer plus everything Bookden adds on top of it —
// layouts, zoom gestures, taps and swipes, saved positions, highlights,
// bookmarks and in-book search.

import { clamp } from '../util.js';
import { prefersReducedMotion } from '../platform.js';

const MIN_SCALE = 0.25;
const MAX_SCALE = 6;
const MOBILE = matchMedia('(pointer: coarse)').matches;

// ---- rect helpers (fractions of the page box) ------------------------------------

// Turn a rect drawn on a page rotated by `rot` degrees back into the upright page.
export function unrotateRect([x, y, w, h], rot) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [y, 1 - x - w, h, w];
    case 180: return [1 - x - w, 1 - y - h, w, h];
    case 270: return [1 - y - h, x, h, w];
    default: return [x, y, w, h];
  }
}
export function rotateRect([x, y, w, h], rot) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [1 - y - h, x, h, w];
    case 180: return [1 - x - w, 1 - y - h, w, h];
    case 270: return [y, 1 - x - w, h, w];
    default: return [x, y, w, h];
  }
}

export function mergeLineRects(rects) {
  const out = [];
  const sorted = [...rects].sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && last[0] === r[0]) {
      const [, lx, ly, lw, lh] = last;
      const [, x, y, w, h] = r;
      const overlapY = Math.min(ly + lh, y + h) - Math.max(ly, y);
      if (overlapY > Math.min(lh, h) * 0.5 && x <= lx + lw + 0.015 && x + w >= lx - 0.015) {
        const nx = Math.min(lx, x);
        const ny = Math.min(ly, y);
        last[1] = nx;
        last[2] = ny;
        last[3] = Math.max(lx + lw, x + w) - nx;
        last[4] = Math.max(ly + lh, y + h) - ny;
        continue;
      }
    }
    out.push([...r]);
  }
  return out.map(([p, x, y, w, h]) => [p, +x.toFixed(4), +y.toFixed(4), +w.toFixed(4), +h.toFixed(4)]);
}

export function cleanSelectedText(s) {
  return (s || '')
    .replace(/­/g, '')
    .replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---- engine -------------------------------------------------------------------------------

export class ReaderEngine {
  constructor({ container, viewerEl, onPage, onLocation, onScale, onTap, onHighlightTap, onReady, onFind, onUserScroll, onPagesLoaded }) {
    const V = globalThis.pdfjsViewer;
    const lib = globalThis.pdfjsLib;
    this.V = V;
    this.lib = lib;
    this.container = container;
    this.viewerEl = viewerEl;
    this.cb = { onPage, onLocation, onScale, onTap, onHighlightTap, onReady, onFind, onUserScroll, onPagesLoaded };
    this.highlights = new Map(); // page -> [{ id, color, note, rects: [[x,y,w,h]] }]
    this.bookmarks = new Set();
    this.layout = 'scroll';
    this.spread = 'none';
    this.destroyed = false;

    this.eventBus = new V.EventBus();
    this.linkService = new V.PDFLinkService({
      eventBus: this.eventBus,
      externalLinkTarget: V.LinkTarget.BLANK,
      externalLinkRel: 'noopener noreferrer nofollow',
    });
    this.findController = new V.PDFFindController({ eventBus: this.eventBus, linkService: this.linkService });
    this.viewer = new V.PDFViewer({
      container,
      viewer: viewerEl,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.findController,
      removePageBorders: true,
      annotationMode: lib.AnnotationMode.ENABLE,
      annotationEditorMode: lib.AnnotationEditorType.DISABLE,
      imageResourcesPath: '', // note icons are drawn by css/app.css
      maxCanvasPixels: MOBILE ? 5_242_880 : 16_777_216,
      l10n: V.NullL10n,
    });
    this.linkService.setViewer(this.viewer);

    const bus = this.eventBus;
    bus.on('pagesinit', () => this._onPagesInit());
    bus.on('pagesloaded', () => this.cb.onPagesLoaded?.());
    bus.on('pagechanging', ({ pageNumber }) => {
      this.cb.onPage?.(pageNumber, this.viewer.pagesCount);
      if (this.layout === 'paged') this._animateTurn(pageNumber);
      this._lastPage = pageNumber;
    });
    bus.on('updateviewarea', ({ location }) => { if (this.ready) this.cb.onLocation?.(location, this.fraction(location)); });
    bus.on('scalechanging', ({ scale, presetValue }) => this.cb.onScale?.(scale, presetValue));
    bus.on('pagerendered', ({ pageNumber }) => this.decoratePage(pageNumber));
    bus.on('textlayerrendered', ({ pageNumber }) => this.decoratePage(pageNumber));
    bus.on('updatefindmatchescount', ({ matchesCount }) => this.cb.onFind?.({ matchesCount }));
    bus.on('updatefindcontrolstate', ({ state, matchesCount }) => this.cb.onFind?.({ state, matchesCount }));

    this._bindInput();
  }

  // ---- document -----------------------------------------------------------------------------

  open(doc, { page = 1, top = null, left = null, zoom = 'auto', layout = 'scroll', spread = 'none', rotation = 0 } = {}) {
    this.doc = doc;
    this._initial = { page, top, left, zoom, rotation };
    this._setLayoutModes(layout, spread);
    this.viewer.setDocument(doc);
    this.linkService.setDocument(doc, null);
  }

  _onPagesInit() {
    if (this.destroyed) return;
    const { page, top, left, zoom, rotation } = this._initial;
    if (rotation) this.viewer.pagesRotation = rotation;
    this.viewer.currentScaleValue = this._zoomFor(zoom);
    const n = clamp(page || 1, 1, this.viewer.pagesCount);
    if (top != null && this.layout !== 'paged') {
      this.viewer.scrollPageIntoView({ pageNumber: n, destArray: [null, { name: 'XYZ' }, left ?? 0, top, null], allowNegativeOffset: true });
    } else {
      this.viewer.currentPageNumber = n;
    }
    this.ready = true;
    this.cb.onReady?.();
    this.cb.onPage?.(this.viewer.currentPageNumber, this.viewer.pagesCount);
  }

  get page() { return this.viewer.currentPageNumber; }
  /** The page filling most of the screen (not just the first one peeking in). */
  mostVisiblePage() {
    try {
      const vis = this.viewer._getVisiblePages();
      let best = null;
      let bestPx = -1;
      for (const v of vis.views) {
        const px = (v.percent / 100) * (v.view?.height || 1);
        if (px > bestPx) { bestPx = px; best = v.id; }
      }
      return best || this.page;
    } catch {
      return this.page;
    }
  }

  /** { pageNumber, top, left, scale } of the top-left of the view, in PDF units. */
  get location() { return this.viewer._location || null; }
  get pages() { return this.viewer.pagesCount; }
  get rotation() { return this.viewer.pagesRotation || 0; }
  get scale() { return this.viewer.currentScale; }
  get scaleValue() { return this.viewer.currentScaleValue; }

  fraction(location) {
    if (!location) return 0;
    const pv = this.viewer.getPageView(location.pageNumber - 1);
    const vb = pv?.viewport?.viewBox;
    if (!vb || location.top == null) return 0;
    const h = vb[3] - vb[1];
    return clamp((vb[3] - location.top) / (h || 1), 0, 1);
  }

  // ---- navigation ------------------------------------------------------------------------------

  goTo(page) {
    if (!this.ready) return;
    this.viewer.currentPageNumber = clamp(Math.round(page), 1, this.pages);
  }

  /** Scroll so a point on a page (PDF units from the bottom) sits at the top. */
  scrollToTop(page, top) {
    if (!this.ready) return;
    const n = clamp(Math.round(page), 1, this.pages);
    if (top == null) { this.viewer.currentPageNumber = n; return; }
    this.viewer.scrollPageIntoView({ pageNumber: n, destArray: [null, { name: 'XYZ' }, null, top, null], allowNegativeOffset: true });
  }

  goToDest(dest) {
    if (dest) this.linkService.goToDestination(dest).catch(() => {});
  }

  next() {
    if (this.layout === 'scroll') return this.scrollScreen(1);
    this._dir = 1;
    return this.viewer.nextPage();
  }

  prev() {
    if (this.layout === 'scroll') return this.scrollScreen(-1);
    this._dir = -1;
    return this.viewer.previousPage();
  }

  nextPage() { this._dir = 1; return this.viewer.nextPage(); }
  prevPage() { this._dir = -1; return this.viewer.previousPage(); }

  scrollScreen(dir) {
    const c = this.container;
    const delta = (c.clientHeight - 64) * dir;
    c.scrollBy({ top: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    return true;
  }

  // ---- layout and zoom ------------------------------------------------------------------------

  _zoomFor(zoom) {
    if (typeof zoom === 'number') return String(zoom);
    if (zoom && /^[\d.]+$/.test(zoom)) return zoom;
    if (zoom === 'page-width' || zoom === 'page-fit') return zoom;
    // auto: paged and side-by-side layouts show whole pages
    return this.layout === 'scroll' ? 'auto' : 'page-fit';
  }

  _setLayoutModes(layout, spread) {
    const { ScrollMode, SpreadMode } = this.V;
    this.layout = layout;
    this.spread = spread;
    this.container.dataset.layout = layout;
    this.viewer.scrollMode = layout === 'paged' ? ScrollMode.PAGE : layout === 'horizontal' ? ScrollMode.HORIZONTAL : ScrollMode.VERTICAL;
    this.viewer.spreadMode = spread === 'odd' ? SpreadMode.ODD : SpreadMode.NONE;
  }

  setLayout(layout, spread = this.spread, zoom) {
    const page = this.page;
    this._setLayoutModes(layout, spread);
    if (this.ready) {
      const v = this.viewer.currentScaleValue;
      if (zoom !== undefined) this.viewer.currentScaleValue = this._zoomFor(zoom);
      else if (v === 'auto' || v === 'page-fit' || v === 'page-width') this.viewer.currentScaleValue = this._zoomFor('auto');
      this.viewer.currentPageNumber = page;
    }
  }

  setZoom(zoom) {
    if (!this.ready) return;
    this.viewer.currentScaleValue = this._zoomFor(zoom);
  }

  zoomBy(factor, clientX, clientY) {
    if (!this.ready) return;
    this.zoomTo(this.viewer.currentScale * factor, clientX, clientY);
  }

  zoomTo(scale, clientX, clientY) {
    if (!this.ready) return;
    const next = clamp(scale, MIN_SCALE, MAX_SCALE);
    const c = this.container;
    const rect = c.getBoundingClientRect();
    const cx = clientX ?? rect.left + rect.width / 2;
    const cy = clientY ?? rect.top + rect.height / 2;
    const hit = this._pagePointAt(cx, cy);
    this.viewer.currentScale = next;
    if (!hit) return;
    const pv = this.viewer.getPageView(hit.page - 1);
    const [vx, vy] = pv.viewport.convertToViewportPoint(hit.x, hit.y);
    const d = pv.div.getBoundingClientRect();
    c.scrollLeft += d.left + vx - cx;
    c.scrollTop += d.top + vy - cy;
  }

  rotate(delta = 90) {
    if (!this.ready) return 0;
    const page = this.page;
    this.viewer.pagesRotation = ((this.viewer.pagesRotation || 0) + delta + 360) % 360;
    this.viewer.currentPageNumber = page;
    return this.viewer.pagesRotation;
  }

  _pagePointAt(cx, cy) {
    const el = document.elementFromPoint(cx, cy)?.closest?.('.page');
    const div = el && this.container.contains(el) ? el : null;
    if (!div) return null;
    const page = Number(div.dataset.pageNumber);
    const pv = this.viewer.getPageView(page - 1);
    if (!pv?.viewport) return null;
    const d = div.getBoundingClientRect();
    const [x, y] = pv.viewport.convertToPdfPoint(cx - d.left, cy - d.top);
    return { page, x, y };
  }

  _animateTurn(pageNumber) {
    if (!this.animate || prefersReducedMotion()) return;
    const dir = this._dir ?? (pageNumber >= (this._lastPage || 0) ? 1 : -1);
    this._dir = null;
    const el = this.viewerEl;
    el.classList.remove('turn-next', 'turn-prev');
    void el.offsetWidth;
    el.classList.add(dir > 0 ? 'turn-next' : 'turn-prev');
    clearTimeout(this._turnT);
    this._turnT = setTimeout(() => el.classList.remove('turn-next', 'turn-prev'), 320);
  }

  // ---- input ---------------------------------------------------------------------------------

  _bindInput() {
    const c = this.container;
    this._handlers = [];
    const on = (el, type, fn, opts) => { el.addEventListener(type, fn, opts); this._handlers.push([el, type, fn, opts]); };

    const mark = () => { this.lastInputAt = Date.now(); };
    on(c, 'wheel', mark, { passive: true });
    on(c, 'touchstart', mark, { passive: true });
    on(c, 'pointerdown', mark, { passive: true });
    on(document, 'keydown', mark);
    on(c, 'click', (e) => this._onClick(e));
    on(c, 'wheel', (e) => this._onWheel(e), { passive: false });
    on(c, 'touchstart', (e) => this._onTouchStart(e), { passive: false });
    on(c, 'touchmove', (e) => this._onTouchMove(e), { passive: false });
    on(c, 'touchend', (e) => this._onTouchEnd(e), { passive: true });
    on(c, 'touchcancel', () => this._endPinch(false), { passive: true });
    on(c, 'gesturestart', (e) => e.preventDefault());
    on(c, 'scroll', () => {
      if (!this.ready) return;
      // Only scrolling the reader caused (not jumps from the slider or contents).
      this.cb.onUserScroll?.(Date.now() - (this.lastInputAt || 0) < 1200);
    }, { passive: true });
  }

  _onClick(e) {
    if (!this.ready || e.defaultPrevented) return;
    if (Date.now() < (this._suppressClickUntil || 0)) return;
    if (e.target.closest('a, button, input, textarea, select, .annotationLayer section')) return;
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    const hit = this.highlightAt(e.clientX, e.clientY);
    if (hit) { this.cb.onHighlightTap?.(hit, e); return; }
    const rect = this.container.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width;
    const zone = fx < 0.28 ? 'left' : fx > 0.72 ? 'right' : 'center';
    this.cb.onTap?.(zone, e);
  }

  _onWheel(e) {
    if (!(e.ctrlKey || e.metaKey) || !this.ready) return;
    e.preventDefault();
    this._wheelAcc = (this._wheelAcc || 1) * Math.exp(-e.deltaY / 240);
    this._wheelPos = [e.clientX, e.clientY];
    if (this._wheelRaf) return;
    this._wheelRaf = requestAnimationFrame(() => {
      this._wheelRaf = null;
      const f = this._wheelAcc;
      this._wheelAcc = 1;
      if (Math.abs(f - 1) > 0.005) this.zoomBy(f, ...this._wheelPos);
    });
  }

  _onTouchStart(e) {
    if (!this.ready) return;
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      this._swipe = null;
      this._pinch = {
        d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
        cx: (a.clientX + b.clientX) / 2,
        cy: (a.clientY + b.clientY) / 2,
        ratio: 1,
      };
      const c = this.container;
      const r = c.getBoundingClientRect();
      const ox = c.scrollLeft + this._pinch.cx - r.left - this.viewerEl.offsetLeft;
      const oy = c.scrollTop + this._pinch.cy - r.top - this.viewerEl.offsetTop;
      this.viewerEl.style.transformOrigin = `${ox}px ${oy}px`;
      e.preventDefault();
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      this._swipe = { x: t.clientX, y: t.clientY, t: Date.now() };
    }
  }

  _onTouchMove(e) {
    if (this._pinch && e.touches.length === 2) {
      e.preventDefault();
      const [a, b] = e.touches;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const cur = this.viewer.currentScale;
      const ratio = clamp(d / this._pinch.d0, MIN_SCALE / cur, MAX_SCALE / cur);
      this._pinch.ratio = ratio;
      this.viewerEl.style.transform = `scale(${ratio})`;
    }
  }

  _onTouchEnd(e) {
    if (this._pinch) {
      if (e.touches.length < 2) this._endPinch(true);
      return;
    }
    const s = this._swipe;
    this._swipe = null;
    if (!s || this.layout !== 'paged' || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Date.now() - s.t > 700 || Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx) * 0.7) return;
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) return;
    const c = this.container;
    const canPan = c.scrollWidth > c.clientWidth + 4;
    if (canPan) {
      const atLeft = c.scrollLeft <= 2;
      const atRight = c.scrollLeft + c.clientWidth >= c.scrollWidth - 2;
      if ((dx < 0 && !atRight) || (dx > 0 && !atLeft)) return;
    }
    this._suppressClickUntil = Date.now() + 400;
    // right to left (Arabic), the next page is the one to the left, as in an Arabic book
    if ((dx < 0) !== (document.documentElement.dir === 'rtl')) this.nextPage(); else this.prevPage();
  }

  _endPinch(apply) {
    const p = this._pinch;
    this._pinch = null;
    this.viewerEl.style.transform = '';
    this.viewerEl.style.transformOrigin = '';
    this._suppressClickUntil = Date.now() + 450;
    if (apply && p && Math.abs(p.ratio - 1) > 0.02) this.zoomBy(p.ratio, p.cx, p.cy);
  }

  // ---- highlights and bookmarks ---------------------------------------------------------------------

  setHighlights(list) {
    this.highlights = new Map();
    for (const h of list) {
      for (const [page, x, y, w, hh] of h.rects || []) {
        if (!this.highlights.has(page)) this.highlights.set(page, []);
        const arr = this.highlights.get(page);
        let item = arr.find((i) => i.id === h.id);
        if (!item) { item = { id: h.id, color: h.color || 'yellow', note: !!h.note, rects: [] }; arr.push(item); }
        item.rects.push([x, y, w, hh]);
      }
    }
    this.redecorate();
  }

  setBookmarks(pages) {
    this.bookmarks = new Set(pages);
    this.redecorate();
  }

  redecorate() {
    if (!this.viewer?.pagesCount) return;
    for (let i = 0; i < this.viewer.pagesCount; i++) {
      const pv = this.viewer.getPageView(i);
      if (pv?.div?.querySelector('.canvasWrapper, canvas')) this.decoratePage(i + 1);
    }
  }

  decoratePage(n) {
    const pv = this.viewer.getPageView(n - 1);
    const div = pv?.div;
    if (!div) return;
    let layer = div.querySelector(':scope > .hl-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'hl-layer';
      layer.setAttribute('aria-hidden', 'true');
      div.insertBefore(layer, div.querySelector(':scope > .textLayer'));
    }
    const rot = this.viewer.pagesRotation || 0;
    const frag = document.createDocumentFragment();
    for (const item of this.highlights.get(n) || []) {
      item.rects.forEach((r, i) => {
        const [x, y, w, h] = rotateRect(r, rot);
        const el = document.createElement('div');
        el.className = `hl hl-${item.color}`;
        el.dataset.id = item.id;
        el.style.left = `${x * 100}%`;
        el.style.top = `${y * 100}%`;
        el.style.width = `${w * 100}%`;
        el.style.height = `${h * 100}%`;
        frag.append(el);
        if (item.note && i === item.rects.length - 1) {
          const dot = document.createElement('div');
          dot.className = 'hl-note-dot';
          dot.style.left = `calc(${(x + w) * 100}% - 3px)`;
          dot.style.top = `calc(${y * 100}% - 5px)`;
          frag.append(dot);
        }
      });
    }
    if (this.bookmarks.has(n)) {
      const rib = document.createElement('div');
      rib.className = 'page-ribbon';
      frag.append(rib);
    }
    layer.replaceChildren(frag);
  }

  highlightAt(cx, cy) {
    const el = document.elementFromPoint(cx, cy)?.closest?.('.page');
    if (!el || !this.container.contains(el)) return null;
    const page = Number(el.dataset.pageNumber);
    const items = this.highlights.get(page);
    if (!items?.length) return null;
    const d = el.getBoundingClientRect();
    const fx = (cx - d.left) / d.width;
    const fy = (cy - d.top) / d.height;
    const rot = this.viewer.pagesRotation || 0;
    for (const item of items) {
      for (const r of item.rects) {
        const [x, y, w, h] = rotateRect(r, rot);
        if (fx >= x - 0.004 && fx <= x + w + 0.004 && fy >= y - 0.004 && fy <= y + h + 0.004) return { id: item.id, page };
      }
    }
    return null;
  }

  /** The current text selection inside the book, as page-relative rects. */
  selection() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!this.container.contains(range.commonAncestorContainer)) return null;
    const text = cleanSelectedText(sel.toString());
    if (!text) return null;
    const rot = this.viewer.pagesRotation || 0;
    const rects = [];
    const nodes = [];
    const root = range.commonAncestorContainer;
    if (root.nodeType === Node.TEXT_NODE) nodes.push(root);
    else {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (range.intersectsNode(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
      });
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    }
    const pageBoxes = new Map();
    for (const node of nodes) {
      const span = node.parentElement;
      if (!span?.closest('.textLayer') || !node.textContent.trim()) continue;
      const pageDiv = span.closest('.page');
      if (!pageDiv) continue;
      const page = Number(pageDiv.dataset.pageNumber);
      if (!pageBoxes.has(page)) pageBoxes.set(page, pageDiv.getBoundingClientRect());
      const b = pageBoxes.get(page);
      const r = document.createRange();
      r.selectNodeContents(node);
      if (node === range.startContainer) r.setStart(node, range.startOffset);
      if (node === range.endContainer) r.setEnd(node, range.endOffset);
      for (const cr of r.getClientRects()) {
        if (cr.width < 1 || cr.height < 1) continue;
        const raw = [(cr.left - b.left) / b.width, (cr.top - b.top) / b.height, cr.width / b.width, cr.height / b.height];
        const [x, y, w, h] = unrotateRect(raw, rot);
        if (w <= 0 || h <= 0 || h > 0.2) continue;
        rects.push([page, x, y, w, h]);
      }
    }
    if (!rects.length) return null;
    const merged = mergeLineRects(rects);
    return { text, rects: merged, page: merged[0][0], bounds: range.getBoundingClientRect() };
  }

  // ---- search -----------------------------------------------------------------------------------------

  find(query, { again = false, previous = false } = {}) {
    if (!query) { this.clearFind(); return; }
    this.eventBus.dispatch('find', {
      source: this,
      type: again ? 'again' : '',
      query,
      phraseSearch: true,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: false,
    });
  }

  clearFind() {
    this.eventBus.dispatch('findbarclose', { source: this });
  }

  // ---- auto-scroll --------------------------------------------------------------------------------------

  startAutoScroll(speed, onEnd) {
    this.stopAutoScroll();
    this._auto = new AutoScroller(this.container, speed, () => { this._auto = null; onEnd?.(); });
  }
  setAutoScrollSpeed(speed) { this._auto?.setSpeed(speed); }
  get autoScrolling() { return !!this._auto; }
  stopAutoScroll() { this._auto?.stop(); this._auto = null; }

  // ---- teardown ------------------------------------------------------------------------------------------

  destroy() {
    this.destroyed = true;
    this.stopAutoScroll();
    clearTimeout(this._turnT);
    for (const [el, type, fn, opts] of this._handlers || []) el.removeEventListener(type, fn, opts);
    try { this.viewer.setDocument(null); } catch { /* already torn down */ }
    try { this.linkService.setDocument(null); } catch { /* already torn down */ }
  }
}

/** Scrolls an element at a steady speed (px/s). Holding a finger or the mouse
 * on it pauses; it resumes shortly after release. */
export class AutoScroller {
  constructor(el, speed, onEnd) {
    this.el = el;
    this.speed = speed;
    this.onEnd = onEnd;
    this.held = false;
    this.carry = 0;
    this.last = performance.now();
    this.hold = () => { this.held = true; };
    this.release = () => { setTimeout(() => { this.held = false; this.last = performance.now(); }, 900); };
    el.addEventListener('pointerdown', this.hold);
    el.addEventListener('pointerup', this.release);
    el.addEventListener('pointercancel', this.release);
    this.raf = requestAnimationFrame((t) => this.step(t));
  }

  setSpeed(s) { this.speed = s; }

  step(t) {
    const dt = Math.min(t - this.last, 100);
    this.last = t;
    if (!this.held && !this.paused) {
      this.carry += (this.speed * dt) / 1000;
      const px = Math.floor(this.carry);
      if (px >= 1) { this.el.scrollTop += px; this.carry -= px; }
      if (this.el.scrollTop + this.el.clientHeight >= this.el.scrollHeight - 2) {
        const end = this.onEnd;
        this.stop();
        end?.();
        return;
      }
    }
    this.raf = requestAnimationFrame((x) => this.step(x));
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.el.removeEventListener('pointerdown', this.hold);
    this.el.removeEventListener('pointerup', this.release);
    this.el.removeEventListener('pointercancel', this.release);
    this.onEnd = null;
  }
}
