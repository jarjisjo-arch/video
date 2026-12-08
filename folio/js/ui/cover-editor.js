// Custom covers: design one, use a photo, or pick any page of the book.

import { html, useState, useEffect, useRef } from '../lib.js';
import { Icon } from '../icons.js';
import { state, setCover, loadBookFile } from '../store.js';
import { Sheet, Segmented, pushOverlay, toast } from './overlay.js';
import { CLOTHS, TEMPLATES, drawCover, composeAutoCover, cropToCover, clothFor, COVER_W, COVER_H } from '../covers.js';
import { openPdf, renderPageCanvas } from '../pdf.js';
import { askPasswordFor, pickFiles } from '../importer.js';
import { canvasToBlob, clamp, loadImage } from '../util.js';
import { t } from '../i18n.js';

export function openCoverEditor(id) {
  pushOverlay((close) => html`<${CoverEditor} id=${id} close=${close} />`);
}

function CoverEditor({ id, close }) {
  const book = state.books.get(id);
  const prev = book?.cover || {};
  const [tab, setTab] = useState(prev.kind === 'image' ? 'photo' : prev.kind === 'page' ? 'page' : 'design');
  const [busy, setBusy] = useState(false);
  const make = useRef(null); // () => Promise<{ blob, cover }>
  if (!book) { close(); return null; }

  const save = async () => {
    if (!make.current) return;
    setBusy(true);
    try {
      const r = await make.current();
      if (!r) {
        setBusy(false);
        toast(t(tab === 'photo' ? 'Choose a picture first.' : 'The page is still loading.'));
        return;
      }
      await setCover(id, r.blob, r.cover);
      toast(t('Cover updated'), { kind: 'ok' });
      close();
    } catch (e) {
      console.error(e);
      toast(t('The cover couldn’t be saved.'), { kind: 'error' });
      setBusy(false);
    }
  };

  return html`
    <${Sheet} title=${t('Cover for “{title}”', { title: book.title })} size="lg" onClose=${close} cls="cover-sheet"
      footer=${html`
        <button class="btn" type="button" onClick=${close}>${t('Cancel')}</button>
        <button class="btn btn-primary" type="button" disabled=${busy} onClick=${save}>${busy ? html`<span class="spinner"></span>` : null}<span>${t('Use this cover')}</span></button>`}>
      <div class="ce-tabs">
        <${Segmented} label=${t('Cover source')} size="full" value=${tab} onChange=${setTab}
          options=${[{ value: 'design', label: t('Design'), icon: 'palette' }, { value: 'photo', label: t('Photo'), icon: 'image' }, { value: 'page', label: t('A page'), icon: 'single-page' }]} />
      </div>
      ${tab === 'design' ? html`<${DesignTab} book=${book} prev=${prev} setMake=${(f) => { make.current = f; }} />` : null}
      ${tab === 'photo' ? html`<${PhotoTab} book=${book} setMake=${(f) => { make.current = f; }} />` : null}
      ${tab === 'page' ? html`<${PageTab} book=${book} prev=${prev} setMake=${(f) => { make.current = f; }} />` : null}
    </${Sheet}>`;
}

// ---- design -------------------------------------------------------------------------------------

function DesignTab({ book, prev, setMake }) {
  const d = prev.kind === 'design' ? prev.design || {} : {};
  const [template, setTemplate] = useState(d.template || 'classic');
  const [clothId, setCloth] = useState(d.clothId || clothFor(book.id).id);
  const [font, setFont] = useState(d.font || 'serif');
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const ref = useRef(null);

  useEffect(() => {
    let alive = true;
    const opts = { template, clothId, font, title, author };
    const raf = requestAnimationFrame(() => { if (alive && ref.current) drawCover(ref.current, opts); });
    setMake(async () => {
      const c = document.createElement('canvas');
      await drawCover(c, opts);
      return { blob: await canvasToBlob(c, 'image/jpeg', 0.9), cover: { kind: 'design', design: { template, clothId, font } } };
    });
    return () => { alive = false; cancelAnimationFrame(raf); };
  }, [template, clothId, font, title, author]);

  return html`
    <div class="ce-body">
      <div class="ce-preview"><canvas ref=${ref} width=${COVER_W} height=${COVER_H} aria-label=${t('Cover preview')}></canvas></div>
      <div class="ce-controls">
        <div class="field">
          <span class="field-label">${t('Style')}</span>
          <div class="chip-set">
            ${TEMPLATES.map((tp) => html`<button key=${tp.id} type="button" class=${'chip' + (template === tp.id ? ' on' : '')} aria-pressed=${String(template === tp.id)} onClick=${() => setTemplate(tp.id)}>${t(tp.label)}</button>`)}
          </div>
        </div>
        <div class="field">
          <span class="field-label">${t('Cloth')}</span>
          <div class="cloths" role="radiogroup" aria-label=${t('Cloth color')}>
            ${CLOTHS.map((c) => html`<button key=${c.id} type="button" role="radio" aria-checked=${String(clothId === c.id)} aria-label=${t(c.name)} title=${t(c.name)}
              class=${'cloth' + (clothId === c.id ? ' on' : '')} style=${`--c:${c.bg};--a:${c.accent}`} onClick=${() => setCloth(c.id)}></button>`)}
          </div>
        </div>
        <div class="field">
          <span class="field-label">${t('Lettering')}</span>
          <${Segmented} label=${t('Lettering')} value=${font} onChange=${setFont} options=${[{ value: 'serif', label: t('Serif') }, { value: 'sans', label: t('Sans') }]} />
        </div>
        <label class="field" for="ce-title"><span class="field-label">${t('Title on the cover')}</span>
          <input id="ce-title" class="input" dir="auto" value=${title} onInput=${(e) => setTitle(e.currentTarget.value)} /></label>
        <label class="field" for="ce-author"><span class="field-label">${t('Author on the cover')}</span>
          <input id="ce-author" class="input" dir="auto" value=${author} placeholder=${t('Optional')} onInput=${(e) => setAuthor(e.currentTarget.value)} /></label>
      </div>
    </div>`;
}

// ---- photo --------------------------------------------------------------------------------------

const FW = 240;
const FH = 360;

function PhotoTab({ setMake }) {
  const [img, setImg] = useState(null);
  const [view, setView] = useState(null);
  const [zoom, setZoom] = useState(1);
  const drag = useRef(null);
  const pointers = useRef(new Map());

  useEffect(() => { setMake(async () => null); }, []);

  const choose = async () => {
    const [file] = await pickFiles({ accept: 'image/*', multiple: false });
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const im = await loadImage(url);
      setImg(im);
      setZoom(1);
      const base = Math.max(FW / im.naturalWidth, FH / im.naturalHeight);
      const w = im.naturalWidth * base;
      const h = im.naturalHeight * base;
      setView({ x: (FW - w) / 2, y: (FH - h) / 2, w, h, base });
    } catch {
      toast(t('That image couldn’t be opened. Try a JPEG or PNG.'), { kind: 'error' });
    }
  };

  const fit = (v) => ({ ...v, x: clamp(v.x, FW - v.w, 0), y: clamp(v.y, FH - v.h, 0) });
  const applyZoom = (z, cx = FW / 2, cy = FH / 2) => {
    if (!img || !view) return;
    const nz = clamp(z, 1, 5);
    const w = img.naturalWidth * view.base * nz;
    const h = img.naturalHeight * view.base * nz;
    const k = w / view.w;
    setZoom(nz);
    setView(fit({ ...view, w, h, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k }));
  };

  useEffect(() => {
    if (!img || !view) return;
    setMake(async () => ({ blob: await cropToCover(img, { fw: FW, fh: FH, ...view }), cover: { kind: 'image' } }));
  }, [img, view]);

  const onDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.current.size === 1) drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      drag.current = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]), z: zoom };
    }
  };
  const onMove = (e) => {
    if (!drag.current || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (drag.current.pinch && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      applyZoom(drag.current.z * (Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.current.pinch));
    } else if (!drag.current.pinch) {
      setView((v) => fit({ ...v, x: drag.current.vx + e.clientX - drag.current.x, y: drag.current.vy + e.clientY - drag.current.y }));
    }
  };
  const onUp = (e) => { pointers.current.delete(e.pointerId); if (!pointers.current.size) drag.current = null; };

  if (!img) {
    return html`
      <div class="ce-empty">
        <div class="ce-frame ce-frame-empty"><${Icon} name="image" size="36" /></div>
        <p>${t('Use a photo of the printed book, artwork you like, or any picture. You can move and zoom it to fit.')}</p>
        <button class="btn btn-primary" type="button" onClick=${choose}><${Icon} name="upload" /><span>${t('Choose a picture')}</span></button>
      </div>`;
  }
  return html`
    <div class="ce-body">
      <div class="ce-preview">
        <div class="ce-frame" style=${`width:${FW}px;height:${FH}px`} onPointerDown=${onDown} onPointerMove=${onMove} onPointerUp=${onUp} onPointerCancel=${onUp}
          onWheel=${(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); applyZoom(zoom * Math.exp(-e.deltaY / 400), e.clientX - r.left, e.clientY - r.top); }}>
          <img src=${img.src} alt="" draggable="false" style=${`left:${view.x}px;top:${view.y}px;width:${view.w}px;height:${view.h}px`} />
        </div>
        <p class="ce-hint">${t('Drag to move. Pinch, scroll or use the slider to zoom.')}</p>
      </div>
      <div class="ce-controls">
        <label class="slider-row" for="ce-zoom"><${Icon} name="zoom-in" /><span class="slider-label">${t('Zoom')}</span>
          <input id="ce-zoom" type="range" min="1" max="5" step="0.01" value=${zoom} onInput=${(e) => applyZoom(Number(e.currentTarget.value))} /></label>
        <button class="btn" type="button" onClick=${choose}><${Icon} name="image" /><span>${t('Choose a different picture')}</span></button>
      </div>
    </div>`;
}

// ---- page ----------------------------------------------------------------------------------------

function PageTab({ book, prev, setMake }) {
  const [doc, setDoc] = useState(null);
  const [err, setErr] = useState('');
  const [page, setPage] = useState(prev.page || 1);
  const [thumbs, setThumbs] = useState({});
  const ref = useRef(null);

  useEffect(() => {
    let alive = true;
    let d = null;
    setMake(async () => null);
    (async () => {
      try {
        const blob = await loadBookFile(book);
        if (!blob) { setErr(t('The PDF isn’t on this device, so its pages can’t be shown here.')); return; }
        const r = await openPdf(blob, { password: book.password, askPassword: askPasswordFor(book.title) });
        if (!alive) { r.doc.destroy(); return; }
        d = r.doc;
        setDoc(r.doc);
        for (let n = 1; n <= Math.min(12, r.doc.numPages); n++) {
          const c = await renderPageCanvas(r.doc, n, { width: 150 });
          const url = URL.createObjectURL(await canvasToBlob(c, 'image/jpeg', 0.8));
          if (!alive) return;
          setThumbs((prev) => ({ ...prev, [n]: url }));
        }
      } catch (e) {
        if (alive) setErr(t(e?.code === 'cancelled' ? 'This PDF is locked.' : 'The pages couldn’t be loaded.'));
      }
    })();
    return () => { alive = false; d?.destroy(); };
  }, []);

  useEffect(() => {
    if (!doc) return undefined;
    let alive = true;
    const n = clamp(page, 1, doc.numPages);
    renderPageCanvas(doc, n, { width: 480 }).then((c) => {
      if (!alive || !ref.current) return;
      const ctx = ref.current.getContext('2d');
      ref.current.width = c.width;
      ref.current.height = c.height;
      ctx.drawImage(c, 0, 0);
    }).catch(() => {});
    setMake(async () => {
      const c = await renderPageCanvas(doc, n, { width: 600 });
      return { blob: await composeAutoCover(c, book), cover: { kind: 'page', page: n } };
    });
    return () => { alive = false; };
  }, [doc, page]);

  if (err) return html`<p class="panel-empty">${err}</p>`;
  if (!doc) return html`<p class="ce-loading"><span class="spinner"></span>${t('Loading pages…')}</p>`;
  return html`
    <div class="ce-body">
      <div class="ce-preview"><canvas class="ce-page" ref=${ref} aria-label=${t('Page {page}', { page })}></canvas></div>
      <div class="ce-controls">
        <label class="field" for="ce-page"><span class="field-label">${t('Page number (1–{total})', { total: doc.numPages })}</span>
          <input id="ce-page" class="input" type="number" min="1" max=${doc.numPages} value=${page}
            onChange=${(e) => setPage(clamp(parseInt(e.currentTarget.value, 10) || 1, 1, doc.numPages))} /></label>
        <div class="ce-thumbs">
          ${Object.entries(thumbs).map(([n, url]) => html`
            <button key=${n} type="button" class=${'ce-thumb' + (Number(n) === page ? ' on' : '')} onClick=${() => setPage(Number(n))} aria-label=${t('Page {page}', { page: n })}>
              <img src=${url} alt="" /><span>${n}</span>
            </button>`)}
        </div>
      </div>
    </div>`;
}
