// Sheets, dialogs, menus and toasts. Everything is drawn in the page itself:
// browsers inside some hosts block alert()/confirm()/prompt().

import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { clamp } from '../util.js';
import { t, isRTL, plural } from '../i18n.js';

// ---- overlay stack ---------------------------------------------------------

let overlays = [];
let seq = 0;
const subs = new Set();
const notify = () => subs.forEach((f) => f());

export function pushOverlay(render, { onClose } = {}) {
  const id = ++seq;
  const close = () => {
    const o = overlays.find((x) => x.id === id);
    if (!o) return;
    overlays = overlays.filter((x) => x.id !== id);
    notify();
    o.onClose?.();
  };
  overlays = [...overlays, { id, render, onClose, close }];
  notify();
  return close;
}

export const hasOverlay = () => overlays.length > 0;
export function closeTopOverlay() {
  const o = overlays[overlays.length - 1];
  if (o) o.close();
  return !!o;
}
export function closeAllOverlays() {
  [...overlays].reverse().forEach((o) => o.close());
}

export function OverlayHost() {
  const [, set] = useState(0);
  useEffect(() => {
    const f = () => set((x) => x + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return overlays.map((o) => html`<${OverlayItem} key=${o.id} o=${o} />`);
}
function OverlayItem({ o }) {
  return o.render(o.close);
}

function isTopOverlay(el) {
  const all = document.querySelectorAll('.overlay');
  return !!el && all[all.length - 1]?.contains(el);
}

// ---- sheet / dialog ----------------------------------------------------------

export function Sheet({ title, onClose, children, footer, size = 'md', variant = 'auto', cls = '', headerExtra = null, hideTitle = false }) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement;
    const el = ref.current;
    const auto = el?.querySelector('[data-autofocus]');
    (auto || el)?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === 'Escape' && isTopOverlay(el)) {
        e.stopPropagation();
        e.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (prev && document.contains(prev)) prev.focus?.({ preventScroll: true });
    };
  }, []);
  return html`
    <div class="overlay" data-variant=${variant}>
      <div class="scrim" onClick=${onClose}></div>
      <section ref=${ref} class=${`sheet sheet-${size} ${cls}`} role="dialog" aria-modal="true" aria-label=${title} tabindex="-1">
        <header class=${'sheet-head' + (hideTitle ? ' sheet-head-bare' : '')}>
          <h2 class="sheet-title">${title}</h2>
          ${headerExtra}
          <button class="icon-btn" type="button" aria-label=${t('Close')} onClick=${onClose}><${Icon} name="x" /></button>
        </header>
        <div class="sheet-body">${children}</div>
        ${footer ? html`<footer class="sheet-foot">${footer}</footer>` : null}
      </section>
    </div>`;
}

export function openSheet(render) {
  return pushOverlay(render);
}

export function confirmDialog({ title, message, confirmLabel = t('OK'), cancelLabel = t('Cancel'), danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v, close) => { if (!settled) { settled = true; resolve(v); } close(); };
    pushOverlay((close) => html`
      <${Sheet} title=${title} variant="center" size="sm" onClose=${() => finish(false, close)}
        footer=${html`
          <button class="btn" type="button" onClick=${() => finish(false, close)}>${cancelLabel}</button>
          <button class=${'btn ' + (danger ? 'btn-danger' : 'btn-primary')} type="button" data-autofocus
            onClick=${() => finish(true, close)}>${confirmLabel}</button>`}>
        ${message ? html`<p class="dialog-text">${message}</p>` : null}
      </${Sheet}>`, { onClose: () => { if (!settled) { settled = true; resolve(false); } } });
  });
}

export function alertDialog({ title, message, okLabel = t('OK') }) {
  return new Promise((resolve) => {
    pushOverlay((close) => html`
      <${Sheet} title=${title} variant="center" size="sm" onClose=${close}
        footer=${html`<button class="btn btn-primary" type="button" data-autofocus onClick=${close}>${okLabel}</button>`}>
        <p class="dialog-text">${message}</p>
      </${Sheet}>`, { onClose: () => resolve() });
  });
}

/** Resolves { value, checked } or null when cancelled. */
export function promptDialog({ title, message, label, value = '', type = 'text', placeholder = '', confirmLabel = t('Save'), checkbox = null, multiline = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    pushOverlay((close) => html`<${PromptBody} title=${title} message=${message} label=${label} value=${value}
        type=${type} placeholder=${placeholder} confirmLabel=${confirmLabel} checkbox=${checkbox} multiline=${multiline}
        onCancel=${() => { done(null); close(); }} onSubmit=${(v) => { done(v); close(); }} />`,
    { onClose: () => done(null) });
  });
}

function PromptBody({ title, message, label, value, type, placeholder, confirmLabel, checkbox, multiline, onCancel, onSubmit }) {
  const [v, setV] = useState(value);
  const [checked, setChecked] = useState(false);
  const submit = (e) => { e.preventDefault(); onSubmit({ value: v, checked }); };
  const field = multiline
    ? html`<textarea id="prompt-field" class="input" rows="5" value=${v} placeholder=${placeholder} data-autofocus onInput=${(e) => setV(e.currentTarget.value)}></textarea>`
    : html`<input id="prompt-field" class="input" type=${type} value=${v} placeholder=${placeholder} data-autofocus
        autocomplete=${type === 'password' ? 'current-password' : 'off'} onInput=${(e) => setV(e.currentTarget.value)} />`;
  return html`
    <${Sheet} title=${title} variant="center" size="sm" onClose=${onCancel}>
      <form class="stack" onSubmit=${submit}>
        ${message ? html`<p class="dialog-text">${message}</p>` : null}
        <label class="field"><span class="field-label">${label}</span>${field}</label>
        ${checkbox ? html`<label class="check"><input type="checkbox" checked=${checked} onChange=${(e) => setChecked(e.currentTarget.checked)} /><span>${checkbox}</span></label>` : null}
        <div class="row-end">
          <button class="btn" type="button" onClick=${onCancel}>${t('Cancel')}</button>
          <button class="btn btn-primary" type="submit">${confirmLabel}</button>
        </div>
      </form>
    </${Sheet}>`;
}

// ---- menus ---------------------------------------------------------------------

export function openMenu(anchor, items, { align = 'end' } = {}) {
  const rect = anchor.getBoundingClientRect();
  return pushOverlay((close) => html`<${Menu} rect=${rect} items=${items.filter(Boolean)} close=${close} align=${align} />`);
}

function Menu({ rect, items, close, align }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const mw = el.offsetWidth;
    const mh = el.offsetHeight;
    // "end" is the anchor's right edge, or its left edge right to left
    let left = (align === 'end') !== isRTL() ? rect.right - mw : rect.left;
    left = clamp(left, 8, innerWidth - mw - 8);
    let top = rect.bottom + 6;
    if (top + mh > innerHeight - 8) top = Math.max(8, rect.top - mh - 6);
    setPos({ left, top });
  }, []);
  // the first item takes the focus once the menu is placed and visible (a hidden one can't), so the
  // arrow keys, Escape and Tab work straight away
  useLayoutEffect(() => { if (pos) ref.current?.querySelector('.menu-item:not([disabled])')?.focus({ preventScroll: true }); }, [!!pos]);
  const onKey = (e) => {
    const btns = [...ref.current.querySelectorAll('.menu-item:not([disabled])')];
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  return html`
    <div class="overlay menu-layer">
      <div class="scrim scrim-clear" onClick=${close}></div>
      <div ref=${ref} class="menu" role="menu" onKeyDown=${onKey}
        style=${pos ? `left:${pos.left}px;top:${pos.top}px` : 'left:0;top:0;visibility:hidden'}>
        ${items.map((it, i) => it.divider
          ? html`<hr key=${'d' + i} class="menu-sep" />`
          : it.heading
            ? html`<div key=${'h' + i} class="menu-heading">${it.heading}</div>`
            : html`<button key=${it.label} type="button" role=${it.checked !== undefined ? 'menuitemradio' : 'menuitem'}
                aria-checked=${it.checked !== undefined ? String(!!it.checked) : undefined}
                class=${'menu-item' + (it.danger ? ' danger' : '')} disabled=${it.disabled}
                onClick=${() => { close(); it.onSelect?.(); }}>
                ${it.icon ? html`<${Icon} name=${it.icon} />` : html`<span class="menu-icon-gap"></span>`}
                <span class="menu-label">${it.label}</span>
                ${it.checked ? html`<${Icon} name="check" class="menu-check" />` : null}
                ${it.hint ? html`<span class="menu-hint">${it.hint}</span>` : null}
              </button>`)}
      </div>
    </div>`;
}

// ---- toasts ------------------------------------------------------------------------

let toasts = [];
const toastSubs = new Set();
const notifyToasts = () => toastSubs.forEach((f) => f());

export function dismissToast(id) {
  toasts = toasts.filter((t) => t.id !== id);
  notifyToasts();
}

export function toast(text, { action = null, kind = 'info', duration = 4200 } = {}) {
  const id = 't' + (++seq);
  toasts = [...toasts, { id, text, action, kind }].slice(-4);
  notifyToasts();
  if (duration) setTimeout(() => dismissToast(id), duration);
  return id;
}

export function progressToast(text) {
  const id = 'p' + (++seq);
  toasts = [...toasts, { id, text, kind: 'progress' }].slice(-5);
  notifyToasts();
  return {
    update(t) { toasts = toasts.map((x) => (x.id === id ? { ...x, text: t } : x)); notifyToasts(); },
    done(t, opts = {}) { dismissToast(id); if (t) toast(t, { kind: 'ok', ...opts }); },
    fail(t) { dismissToast(id); toast(t, { kind: 'error', duration: 8000 }); },
  };
}

export function ToastHost() {
  const [, set] = useState(0);
  useEffect(() => {
    const f = () => set((x) => x + 1);
    toastSubs.add(f);
    return () => toastSubs.delete(f);
  }, []);
  const dismissLabel = t('Dismiss');
  return html`
    <div class="toasts" role="status" aria-live="polite">
      ${toasts.map((t) => html`
        <div key=${t.id} class=${'toast toast-' + t.kind}>
          ${t.kind === 'progress' ? html`<span class="spinner" aria-hidden="true"></span>` : null}
          ${t.kind === 'ok' ? html`<${Icon} name="check" />` : null}
          ${t.kind === 'error' ? html`<${Icon} name="alert" />` : null}
          <span class="toast-text">${t.text}</span>
          ${t.action ? html`<button class="toast-action" type="button"
              onClick=${() => { dismissToast(t.id); t.action.onClick(); }}>${t.action.label}</button>` : null}
          ${t.kind !== 'progress' ? html`<button class="toast-close" type="button" aria-label=${dismissLabel}
              onClick=${() => dismissToast(t.id)}><${Icon} name="x" /></button>` : null}
        </div>`)}
    </div>`;
}

// ---- small controls ----------------------------------------------------------------

export function Segmented({ value, options, onChange, label, size = '' }) {
  return html`
    <div class=${'segmented ' + size} role="radiogroup" aria-label=${label}>
      ${options.map((o) => html`
        <button key=${o.value} type="button" role="radio" aria-checked=${String(o.value === value)}
          class=${o.value === value ? 'on' : ''} title=${o.title || undefined} onClick=${() => onChange(o.value)}>
          ${o.icon ? html`<${Icon} name=${o.icon} />` : null}${o.label ? html`<span>${o.label}</span>` : null}
        </button>`)}
    </div>`;
}

export function Switch({ checked, onChange, label, id, hint }) {
  return html`
    <label class="switch-row" for=${id}>
      <span class="switch-text"><span>${label}</span>${hint ? html`<small>${hint}</small>` : null}</span>
      <input id=${id} type="checkbox" role="switch" class="switch" checked=${checked}
        onChange=${(e) => onChange(e.currentTarget.checked)} />
    </label>`;
}

export function Stars({ value, onChange, size = 22 }) {
  return html`
    <div class="stars" role="radiogroup" aria-label=${t('Rating')}>
      ${[1, 2, 3, 4, 5].map((n) => html`
        <button key=${n} type="button" role="radio" aria-checked=${String(n === value)} aria-label=${plural(n, 'star')}
          class=${n <= value ? 'on' : ''} onClick=${() => onChange(n === value ? 0 : n)}>
          <${Icon} name=${n <= value ? 'star-fill' : 'star'} size=${size} />
        </button>`)}
    </div>`;
}
