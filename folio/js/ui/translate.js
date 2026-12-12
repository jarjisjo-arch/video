// Translating a passage while reading. In the Android app the phone does it offline with Google's
// ML Kit (folio-android/native/FolioNativePlugin.java): each language is a model of about 30 MB,
// downloaded once when the reader agrees, and the text never leaves the phone. Elsewhere Bookden
// asks Claude (on claude.ai) or opens Google Translate in a new tab.

import { html, useState, useEffect, useRef } from '../lib.js';
import { Icon } from '../icons.js';
import { Sheet, pushOverlay, toast } from './overlay.js';
import { state, setSettings, useStore } from '../store.js';
import { isNativeApp, nativeTranslate, nativeTts } from '../native.js';
import { t, getLang } from '../i18n.js';

export const MODEL_MB = 30;
const MAX_CHARS = 5000;

// ---- languages ---------------------------------------------------------------------------------

let info = null; // { languages: [codes], downloaded: Set }
const infoSubs = new Set();
export async function translationInfo(force = false) {
  if (!info || force) {
    const r = await nativeTranslate.info();
    info = { languages: r?.languages || [], downloaded: new Set(r?.downloaded || []) };
    infoSubs.forEach((f) => f(info));
  }
  return info;
}
function useTranslationInfo() {
  const [v, setV] = useState(info);
  useEffect(() => {
    const f = (x) => setV({ ...x });
    infoSubs.add(f);
    translationInfo(true).catch(() => setV({ languages: [], downloaded: new Set(), failed: true }));
    return () => infoSubs.delete(f);
  }, []);
  return v;
}

const names = new Map();
export function langName(code) {
  const ui = getLang();
  try {
    if (!names.has(ui)) names.set(ui, new Intl.DisplayNames([ui], { type: 'language' }));
    const n = names.get(ui).of(code);
    if (n && n !== code) return n;
  } catch { /* old WebView */ }
  return code;
}
const byName = (codes) => [...codes].sort((a, b) => langName(a).localeCompare(langName(b), getLang()));
const listNames = (codes) => {
  const ns = codes.map(langName);
  try { return new Intl.ListFormat(getLang(), { type: 'conjunction' }).format(ns); } catch { return ns.join(', '); }
};

/** Passages in Bookden's language go into the other one of Arabic and English; any other passage into Bookden's language. */
export function autoTarget(src) {
  const ui = getLang();
  return src === ui ? (ui === 'ar' ? 'en' : 'ar') : ui;
}
function pickTarget(src) {
  const chosen = state.settings.translate?.to;
  return chosen && chosen !== src ? chosen : autoTarget(src);
}

async function detect(text) {
  try {
    const r = await nativeTranslate.detect(text);
    if (r?.lang && r.confidence >= 0.3) return r.lang;
  } catch { /* fall back to the script */ }
  return /[؀-ۿ]/.test(text) ? 'ar' : 'en';
}

// Paragraph by paragraph, so a long passage doesn't go across in one piece.
async function translateText(text, from, to) {
  const parts = text.slice(0, MAX_CHARS).split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) out.push((await nativeTranslate.translate(p, from, to))?.text || '');
  return out.join('\n\n');
}

export const googleTranslateUrl = (text, from = 'auto', to = getLang()) =>
  `https://translate.google.com/?sl=${from}&tl=${to}&op=translate&text=${encodeURIComponent(text.trim().slice(0, 2000))}`;

/** Translate a passage: the phone's translator in the app, Claude or Google Translate elsewhere. */
export function openTranslate(text, { onSaveNote, askClaude } = {}) {
  if (isNativeApp && nativeTranslate) {
    pushOverlay((close) => html`<${TranslateSheet} text=${text} close=${close} onSaveNote=${onSaveNote} />`);
  } else if (askClaude) {
    askClaude();
  } else {
    open(googleTranslateUrl(text), '_blank', 'noopener');
  }
}

// ---- the panel -----------------------------------------------------------------------------------

function LangSelect({ id, label, value, onChange, inf, detected }) {
  const have = byName(inf.languages.filter((l) => inf.downloaded.has(l)));
  const rest = byName(inf.languages.filter((l) => !inf.downloaded.has(l)));
  const opt = (l) => html`<option key=${l} value=${l}>${langName(l)}</option>`;
  return html`
    <label class="tl-lang" for=${id}>
      <span class="tl-lang-label">${label}${detected && value === detected ? html` <span class="tl-detected">· ${t('detected')}</span>` : null}</span>
      <select id=${id} class="input input-select" value=${value} onChange=${(e) => onChange(e.currentTarget.value)}>
        ${have.length ? html`<optgroup label=${t('On this phone')}>${have.map(opt)}</optgroup>` : null}
        <optgroup label=${t('Download (about {mb} MB each)', { mb: MODEL_MB })}>${rest.map(opt)}</optgroup>
      </select>
    </label>`;
}

function TranslateSheet({ text, close, onSaveNote }) {
  const inf = useTranslationInfo();
  const [from, setFrom] = useState('');
  const [detected, setDetected] = useState('');
  const [to, setTo] = useState('');
  const [phase, setPhase] = useState('start'); // start | need | downloading | translating | done | same | error
  const [missing, setMissing] = useState([]);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const runId = useRef(0);
  const speakId = useRef(0);

  const stopSpeaking = () => { speakId.current++; setSpeaking(false); nativeTts.stop(); };
  useEffect(() => () => { speakId.current++; nativeTts.stop(); }, []);

  const run = async (f, tgt, { download = false } = {}) => {
    const id = ++runId.current;
    const live = () => id === runId.current;
    stopSpeaking();
    setResult('');
    setError('');
    if (f === tgt) { setPhase('same'); return; }
    let need = [];
    let downloading = false;
    try {
      const i = await translationInfo();
      need = [...new Set([f, tgt])].filter((l) => !i.downloaded.has(l));
      if (need.length && !download) { if (live()) { setMissing(need); setPhase('need'); } return; }
      if (need.length) {
        setMissing(need);
        setPhase('downloading');
        downloading = true;
        for (const l of need) {
          await nativeTranslate.download(l);
          i.downloaded.add(l);
        }
        translationInfo(true).catch(() => {});
        if (!live()) return;
      }
      downloading = false;
      setPhase('translating');
      const out = await translateText(text, f, tgt);
      if (!live()) return;
      setResult(out);
      setPhase('done');
    } catch (e) {
      console.warn('translate', e);
      if (!live()) return;
      setError(downloading
        ? t('Couldn’t download {langs}. Check your internet connection and try again.', { langs: listNames(need) })
        : t('Couldn’t translate this passage. Try again, or open it in Google Translate.'));
      setPhase('error');
    }
  };

  useEffect(() => {
    let alive = true;
    detect(text).then((src) => {
      if (!alive) return;
      const tgt = pickTarget(src);
      setDetected(src);
      setFrom(src);
      setTo(tgt);
      run(src, tgt);
    });
    return () => { alive = false; runId.current++; };
  }, []);

  const changeFrom = (f) => { setFrom(f); run(f, to); };
  const changeTo = (tgt) => { setTo(tgt); setSettings({ translate: { to: tgt } }); run(from, tgt); };
  const swap = () => { const f = to; const tgt = from; setFrom(f); setTo(tgt); run(f, tgt); };

  const copy = async () => {
    try { await navigator.clipboard.writeText(result); toast(t('Copied')); } catch { toast(t('Select the text to copy it.')); }
  };
  const listen = async () => {
    if (speaking) { stopSpeaking(); return; }
    const id = ++speakId.current;
    setSpeaking(true);
    try {
      for (const p of result.split(/\n\s*\n/)) {
        if (id !== speakId.current) return;
        const r = await nativeTts.speak(p, { rate: state.settings.tts?.rate || 1, voice: { voiceURI: null, lang: to } });
        if (r?.stopped) return;
      }
    } catch {
      toast(t('This phone has no voice for {lang}. You can add one in Android’s text-to-speech settings.', { lang: langName(to) }));
    } finally {
      if (id === speakId.current) setSpeaking(false);
    }
  };
  const save = () => { stopSpeaking(); onSaveNote?.(result, to); close(); };

  const ready = inf && from && to;
  const footer = phase === 'done' ? html`
    <div class="tl-tools">
      <button class="btn btn-sm" type="button" onClick=${copy}><${Icon} name="copy" /><span>${t('Copy')}</span></button>
      <button class="btn btn-sm" type="button" aria-pressed=${String(speaking)} onClick=${listen}><${Icon} name=${speaking ? 'stop' : 'speaker'} /><span>${t(speaking ? 'Stop' : 'Listen')}</span></button>
      ${onSaveNote ? html`<button class="btn btn-sm" type="button" onClick=${save}><${Icon} name="note" /><span>${t('Save as a note')}</span></button>` : null}
    </div>` : null;

  return html`
    <${Sheet} title=${t('Translate')} size="md" onClose=${() => { stopSpeaking(); close(); }} cls="tl-sheet" footer=${footer}>
      ${ready ? html`
        <div class="tl-langs">
          <${LangSelect} id="tl-from" label=${t('From')} value=${from} onChange=${changeFrom} inf=${inf} detected=${detected} />
          <button class="icon-btn tl-swap" type="button" aria-label=${t('Swap languages')} onClick=${swap}><${Icon} name="swap" /></button>
          <${LangSelect} id="tl-to" label=${t('Into')} value=${to} onChange=${changeTo} inf=${inf} />
        </div>` : null}
      <blockquote class="quote quote-small tl-source" dir="auto" lang=${from || undefined}>${text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + '…' : text}</blockquote>
      <div class="tl-out" aria-live="polite">
        ${phase === 'start' || phase === 'translating' ? html`<p class="ai-thinking"><span class="spinner"></span>${t('Translating…')}</p>` : null}
        ${phase === 'need' ? html`
          <div class="tl-need">
            <span class="tl-need-mark" aria-hidden="true"><${Icon} name="download" /></span>
            <div>
              <p class="tl-need-title">${t('Download {langs}?', { langs: listNames(missing) })}</p>
              <p class="tl-need-text">${t('Translation happens on this phone. Each language is downloaded once (about {mb} MB), then works offline, and your text never leaves the phone.', { mb: MODEL_MB })}</p>
              <button class="btn btn-primary" type="button" onClick=${() => run(from, to, { download: true })}><${Icon} name="download" /><span>${t('Download and translate')}</span></button>
            </div>
          </div>` : null}
        ${phase === 'downloading' ? html`<p class="ai-thinking"><span class="spinner"></span>${t('Downloading {langs}… This can take a minute.', { langs: listNames(missing) })}</p>` : null}
        ${phase === 'same' ? html`<p class="tl-note">${t('This passage is already in {lang}. Choose another language to translate it into.', { lang: langName(to) })}</p>` : null}
        ${phase === 'done' ? html`<div class="tl-text ai-answer" dir="auto" lang=${to}>${result.split('\n\n').map((p, i) => html`<p key=${i}>${p}</p>`)}</div>` : null}
        ${phase === 'error' ? html`<p class="ai-error"><${Icon} name="alert" />${error}</p>` : null}
      </div>
      <a class="tl-google" href=${googleTranslateUrl(text, from || 'auto', to || getLang())} target="_blank" rel="noopener">
        <${Icon} name="external" /><span>${t('Open in Google Translate')}</span>
      </a>
    </${Sheet}>`;
}

// ---- Settings → Translation -------------------------------------------------------------------------

export function TranslationSettings() {
  const s = useStore();
  const inf = useTranslationInfo();
  const [busy, setBusy] = useState({}); // lang → 'down' | 'del'
  const ui = getLang();
  const other = ui === 'ar' ? 'en' : 'ar';
  if (!inf) return html`<p class="set-text set-hint"><span class="spinner xs"></span><span>${t('Loading…')}</span></p>`;
  if (inf.failed) return html`<p class="set-text set-hint">${t('The phone’s translator isn’t available right now.')}</p>`;
  const have = byName([...inf.downloaded]);
  const rest = byName(inf.languages.filter((l) => !inf.downloaded.has(l) && !busy[l]));
  const pending = Object.keys(busy).filter((l) => busy[l] === 'down' && !inf.downloaded.has(l));

  const download = async (l) => {
    if (!l) return;
    setBusy((b) => ({ ...b, [l]: 'down' }));
    try {
      await nativeTranslate.download(l);
      toast(t('{lang} is ready for translation', { lang: langName(l) }), { kind: 'ok' });
    } catch {
      toast(t('Couldn’t download {langs}. Check your internet connection and try again.', { langs: langName(l) }));
    }
    setBusy((b) => { const n = { ...b }; delete n[l]; return n; });
    translationInfo(true).catch(() => {});
  };
  const remove = async (l) => {
    setBusy((b) => ({ ...b, [l]: 'del' }));
    try {
      await nativeTranslate.remove(l);
      toast(t('Removed {lang}', { lang: langName(l) }), { action: { label: t('Undo'), onClick: () => download(l) } });
    } catch {
      toast(t('Couldn’t remove {lang}. Try again.', { lang: langName(l) }));
    }
    setBusy((b) => { const n = { ...b }; delete n[l]; return n; });
    translationInfo(true).catch(() => {});
  };

  return html`
    <label class="set-row" for="set-tl-to">
      <span class="set-label">${t('Translate into')}</span>
      <select id="set-tl-to" class="input input-select" value=${s.settings.translate?.to || ''} onChange=${(e) => setSettings({ translate: { to: e.currentTarget.value } })}>
        <option value="">${t('Automatic')}</option>
        ${byName(inf.languages).map((l) => html`<option key=${l} value=${l}>${langName(l)}</option>`)}
      </select>
    </label>
    ${!s.settings.translate?.to ? html`<p class="set-text set-hint">${t('Passages in {a} are translated into {b}, and passages in other languages into {a}.', { a: langName(ui), b: langName(other) })}</p>` : null}
    <div class="tl-installed">
      <p class="tl-installed-h">${t('Languages on this phone')}</p>
      ${have.length || pending.length ? html`
        <ul class="tl-list">
          ${have.map((l) => html`
            <li key=${l}>
              <span class="tl-list-name">${langName(l)}</span>
              <span class="tl-list-size">${t('about {mb} MB', { mb: MODEL_MB })}</span>
              <button class="icon-btn sm" type="button" aria-label=${t('Remove {lang}', { lang: langName(l) })} disabled=${!!busy[l]} onClick=${() => remove(l)}>
                ${busy[l] ? html`<span class="spinner xs"></span>` : html`<${Icon} name="trash" />`}
              </button>
            </li>`)}
          ${pending.map((l) => html`
            <li key=${l} class="tl-list-pending">
              <span class="tl-list-name">${langName(l)}</span>
              <span class="tl-list-size">${t('Downloading…')}</span>
              <span class="spinner xs" aria-hidden="true"></span>
            </li>`)}
        </ul>` : html`<p class="set-text set-hint">${t('None yet. A language downloads the first time you translate with it, or add one here.')}</p>`}
    </div>
    <label class="set-row" for="set-tl-add">
      <span class="set-label">${t('Add a language')}<br /><span class="set-hint">${t('About {mb} MB each, then it works offline', { mb: MODEL_MB })}</span></span>
      <select id="set-tl-add" class="input input-select" value="" onChange=${(e) => { const l = e.currentTarget.value; e.currentTarget.value = ''; download(l); }}>
        <option value="">${t('Choose…')}</option>
        ${rest.map((l) => html`<option key=${l} value=${l}>${langName(l)}</option>`)}
      </select>
    </label>`;
}
