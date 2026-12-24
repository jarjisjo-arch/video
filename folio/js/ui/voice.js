// The natural voice's screens: its part of Settings (download, narrator, a voice for each character, the
// AI that works out who speaks), the same in a sheet from the reader, and the sheet of a book's characters and their voices.

import { html, useState, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, setSettings, state } from '../store.js';
import { Sheet, Switch, toast, confirmDialog, pushOverlay } from './overlay.js';
import { t, plural, byteUnits } from '../i18n.js';
import { nativeVoice } from '../native.js';
import {
  naturalState, onNaturalState, refreshNatural, packInfo, packStatus, isActive, voiceInstalled, speakersSupported,
  packOutdated, downloadPack, cancelPack, removePack, previewVoice, stopPreview, readerOpen, speakersInstalled, VOICE_PACK, SPEAKERS_PACK,
  DEFAULT_NARRATOR, NATURAL_VOICES,
} from '../reader/natural.js';
import { voiceById } from '../reader/speakers.js';
import { ChapterSettings } from './chapters.js';

/** The natural voice's state, kept up to date (checked afresh when a screen showing it opens). */
export function useNatural({ fresh = true } = {}) {
  const [s, setS] = useState(naturalState());
  useEffect(() => {
    const off = onNaturalState(setS);
    refreshNatural({ fresh }).catch(() => {});
    return off;
  }, []);
  return s;
}

/** The natural voice's settings, with their defaults. */
export function naturalSettings() {
  const n = state.settings.tts?.natural || {};
  return {
    enabled: n.enabled !== false,
    narrator: Number.isInteger(n.narrator) ? n.narrator : DEFAULT_NARRATOR,
    characters: n.characters !== false,
    smart: n.smart !== false,
    wifiOnly: n.wifiOnly !== false,
  };
}
const setNatural = (patch) => setSettings({ tts: { natural: patch } });

// ---- voices ---------------------------------------------------------------------------------------------

const GROUPS = [
  { accent: 'us', g: 'f', label: 'American women' },
  { accent: 'us', g: 'm', label: 'American men' },
  { accent: 'gb', g: 'f', label: 'British women' },
  { accent: 'gb', g: 'm', label: 'British men' },
];

export function voiceLabel(id) {
  const v = voiceById(id);
  return `${v.name} · ${t(v.accent === 'gb' ? (v.g === 'f' ? 'British woman' : 'British man') : (v.g === 'f' ? 'American woman' : 'American man'))}`;
}

function VoiceSelect({ id, value, onChange, label, exclude = null }) {
  return html`
    <select id=${id} class="input input-select" aria-label=${label} value=${String(value)} onChange=${(e) => onChange(Number(e.currentTarget.value))}>
      ${GROUPS.map((gr) => html`
        <optgroup key=${gr.accent + gr.g} label=${t(gr.label)}>
          ${NATURAL_VOICES.filter((v) => v.accent === gr.accent && v.g === gr.g && v.id !== exclude).map((v) => html`<option key=${v.id} value=${String(v.id)}>${v.name}</option>`)}
        </optgroup>`)}
    </select>`;
}

let previewing = null;
const previewSubs = new Set();
function setPreviewing(v) {
  previewing = v;
  previewSubs.forEach((f) => f(v));
}

/** A button that plays a few words in a voice (and stops them on a second tap). */
export function HearButton({ sid, text = undefined, label = null, onBeforePlay = null }) {
  const [on, setOn] = useState(previewing);
  useEffect(() => { previewSubs.add(setOn); return () => previewSubs.delete(setOn); }, []);
  const playing = on === sid;
  const hear = async () => {
    if (playing) { stopPreview(); setPreviewing(null); return; }
    onBeforePlay?.(); // reading aloud pauses: one voice at a time
    setPreviewing(sid);
    try {
      const r = await previewVoice(sid, { rate: state.settings.tts.rate || 1, text });
      if (r?.outcome === 'failed') toast(t('The natural voice didn’t work: {why}', { why: r.error || '' }), { kind: 'error' });
    } catch (e) {
      toast(t('The natural voice didn’t work: {why}', { why: e?.message || '' }), { kind: 'error' });
    }
    if (previewing === sid) setPreviewing(null);
  };
  return html`
    <button class=${'btn btn-sm' + (playing ? ' on' : '')} type="button" onClick=${hear} aria-label=${label || t('Hear {voice}', { voice: voiceById(sid).name })}>
      <${Icon} name=${playing ? 'stop' : 'play'} /><span>${t(playing ? 'Stop' : 'Hear it')}</span>
    </button>`;
}

// ---- downloads --------------------------------------------------------------------------------------------

const mb = (bytes) => Math.max(1, Math.round((bytes || 0) / 1e6));
// sizes as Android shows them (1 MB = 1,000,000 bytes): "119 MB", "1.1 GB"
const size = (bytes) => {
  const u = byteUnits();
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} ${u[3]}` : `${mb(bytes)} ${u[2]}`;
};

function stateText(st, d) {
  switch (st.state) {
    case 'queued': return t('Starting the download…');
    case 'downloading': return st.total ? t('{done} of {total} MB', { done: Math.round((st.done || 0) / 1e6), total: mb(st.total || d?.bytes) }) : t('Downloading…');
    case 'waiting-wifi': return t('Waiting for Wi-Fi');
    case 'waiting-network': return t('Waiting for an internet connection');
    case 'installing': return t('Getting it ready…');
    default: return '';
  }
}

function failText(reason) {
  if (reason === 'space') return t('There isn’t enough free space on this phone.');
  if (reason === 'checksum' || reason === 'size') return t('The download was damaged. Try again.');
  return t('The download didn’t finish. Check your connection and try again.');
}

/** A pack's download: the button, its progress, cancel, the failure and how to try again. */
function PackDownload({ pack, label, hint }) {
  const s = useStore();
  const ns = naturalSettings();
  const st = packStatus(pack);
  const d = packInfo(pack);
  const [busy, setBusy] = useState(false);
  const start = async (wifiOnly = ns.wifiOnly) => {
    setBusy(true);
    try {
      await downloadPack(pack, { wifiOnly });
    } catch (e) {
      if (e?.code === 'space') toast(t('There isn’t enough free space on this phone. It needs about {size}.', { size: size(e.need) }), { kind: 'error', duration: 8000 });
      else if (e?.code === 'no-list') toast(t('Couldn’t reach the download. Check your internet connection and try again.'), { kind: 'error' });
      else toast(t('Couldn’t start the download. Try again.'), { kind: 'error' });
    }
    setBusy(false);
  };
  if (isActive(st)) {
    const pct = st.total ? Math.min(100, Math.round((100 * (st.done || 0)) / st.total)) : 0;
    return html`
      <div class="nv-pack">
        <div class="nv-pack-head">
          <span class="set-label">${label}<br /><span class="set-hint" aria-live="polite">${stateText(st, d)}</span></span>
          <button class="btn btn-sm" type="button" onClick=${() => cancelPack(pack)}>${t('Cancel')}</button>
        </div>
        ${st.state === 'downloading' || st.state === 'installing' ? html`<div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${st.state === 'installing' ? 100 : pct}><i style=${`width:${st.state === 'installing' ? 100 : Math.max(2, pct)}%`}></i></div>` : null}
        ${st.state === 'waiting-wifi' ? html`
          <button class="btn btn-sm btn-quiet nv-mobile" type="button" onClick=${async () => { await cancelPack(pack); start(false); }}>${t('Download now on mobile data')}</button>` : null}
      </div>`;
  }
  return html`
    <div class="nv-pack">
      ${st.state === 'failed' ? html`<p class="set-text nv-fail"><${Icon} name="alert" /><span>${failText(st.reason)}</span></p>` : null}
      <div class="set-row">
        <span class="set-label">${label}<br /><span class="set-hint">${hint}</span></span>
        <button class="btn btn-sm btn-primary" type="button" disabled=${busy} onClick=${() => start()}>
          ${busy ? html`<span class="spinner xs"></span>` : html`<${Icon} name="download" />`}
          <span>${d?.bytes ? t('Download · {size}', { size: size(d.bytes) }) : t('Download')}</span>
        </button>
      </div>
      <${Switch} id=${'nv-wifi-' + pack} label=${t('Only on Wi-Fi')} checked=${s.settings.tts?.natural?.wifiOnly !== false} onChange=${(v) => setNatural({ wifiOnly: v })} />
    </div>`;
}

async function remove(pack, name) {
  const ok = await confirmDialog({
    title: t('Remove {name}?', { name }),
    message: t('It frees {size} on this phone. You can download it again at any time.', { size: size(packStatus(pack).bytes || packInfo(pack)?.installed || packInfo(pack)?.bytes) }),
    confirmLabel: t('Remove'),
    danger: true,
  });
  if (!ok) return;
  try {
    await removePack(pack);
    toast(t('Removed {name}', { name }));
  } catch {
    toast(t('Couldn’t remove it. Try again.'), { kind: 'error' });
  }
}

// ---- Settings ---------------------------------------------------------------------------------------------

/** The natural voice's part of Settings (only in the Android app). */
export function NaturalVoiceSettings() {
  useStore();
  const nat = useNatural();
  const ns = naturalSettings();
  // Hear it loads the voice (a few hundred MB of memory): let it go again on leaving, unless a book is open
  useEffect(() => () => {
    stopPreview();
    if (!/^#read-/.test(location.hash)) readerOpen(false);
  }, []);
  if (!nativeVoice) return null;
  if (!nat) return html`<p class="set-text set-hint"><span class="spinner xs"></span><span>${t('Loading…')}</span></p>`;
  if (!nat.info?.engine) return html`<p class="set-text set-hint">${t('The natural voice doesn’t work on this phone.')}</p>`;
  const installed = voiceInstalled();
  const vst = packStatus(VOICE_PACK);
  const sst = packStatus(SPEAKERS_PACK);
  const vpack = packInfo(VOICE_PACK);
  const spack = packInfo(SPEAKERS_PACK);
  return html`
    <div class="nv">
      <p class="set-text">${t('A human-sounding voice that reads on your phone, with a voice of its own for each character. It’s free and works without the internet. English books only, for now.')}</p>
      ${!installed ? html`
        <${PackDownload} pack=${VOICE_PACK} label=${t('Natural voice')}
          hint=${t('About {size} once it’s set up', { size: size(vpack?.installed || 157e6) })} />` : html`
        <${Switch} id="nv-on" label=${t('Read aloud with the natural voice')} hint=${t('English books. Others use your phone’s voice.')}
          checked=${ns.enabled} onChange=${(v) => setNatural({ enabled: v })} />
        <div class="set-row">
          <label class="set-label" for="nv-narrator">${t('Narrator')}</label>
          <div class="nv-voice">
            <${VoiceSelect} id="nv-narrator" label=${t('Narrator')} value=${ns.narrator} onChange=${(v) => setNatural({ narrator: v })} />
            <${HearButton} sid=${ns.narrator} />
          </div>
        </div>
        <${Switch} id="nv-chars" label=${t('A voice for each character')} hint=${t('Men’s and women’s voices for the people in the story; the narrator reads the rest.')}
          checked=${ns.characters} onChange=${(v) => setNatural({ characters: v })} />
        ${ns.characters && speakersSupported() ? html`
          <div class="nv-smart">
            ${sst.state === 'installed' ? html`
              <${Switch} id="nv-smart" label=${t('AI reads the story first')}
                hint=${t('It works out who says each line, so the right voice reads it. Off, Bookden goes by the words next to a line and is often wrong.')}
                checked=${ns.smart} onChange=${(v) => setNatural({ smart: v })} />
              <div class="set-row">
                <span class="set-label set-hint">${t('The AI · {size} on this phone', { size: size(sst.bytes || spack?.bytes) })}</span>
                <button class="btn btn-sm btn-quiet" type="button" onClick=${() => remove(SPEAKERS_PACK, t('the AI that works out who speaks'))}><${Icon} name="trash" /><span>${t('Remove')}</span></button>
              </div>` : spack ? html`
              <${PackDownload} pack=${SPEAKERS_PACK} label=${t('AI that works out who speaks')}
                hint=${t('It reads the story first, on your phone, so each line gets the right voice. Without it Bookden goes by the words next to a line and is often wrong.')} />` : null}
          </div>` : null}
        <div class="set-row">
          <span class="set-label set-hint">${t('Natural voice · {size} on this phone', { size: size(vst.bytes) })}${packOutdated(VOICE_PACK) ? html`<br />${t('A newer version is available.')}` : null}</span>
          <span class="nv-actions">
            ${packOutdated(VOICE_PACK) ? html`<button class="btn btn-sm" type="button" onClick=${() => downloadPack(VOICE_PACK, { wifiOnly: ns.wifiOnly }).catch(() => toast(t('Couldn’t start the download. Try again.'), { kind: 'error' }))}><${Icon} name="download" /><span>${t('Update')}</span></button>` : null}
            <button class="btn btn-sm btn-quiet" type="button" onClick=${() => remove(VOICE_PACK, t('the natural voice'))}><${Icon} name="trash" /><span>${t('Remove')}</span></button>
          </span>
        </div>`}
      ${isActive(vst) && installed ? html`<${PackDownload} pack=${VOICE_PACK} label=${t('Natural voice')} hint="" />` : null}
      ${installed && ns.enabled ? html`<${ChapterSettings} model=${ns.characters && ns.smart && speakersInstalled()} />` : null}
      <p class="set-text set-hint nv-credits">${t('The voice is Kokoro (Apache 2.0), played by sherpa-onnx and eSpeak NG (GPL 3.0). The AI is ModernBookNLP by Gaspard Michel (MIT), built on ModernBERT (Apache 2.0), run by llama.cpp (MIT) and trained on the Project Dialogism Novel Corpus by Vishnubhotla, Hammond and Hirst (CC BY 4.0). Everything runs on your phone; nothing you read is sent anywhere.')}</p>
    </div>`;
}

/** The natural voice's settings in a sheet, from the reader. */
export function openNaturalSheet() {
  pushOverlay((close) => html`
    <${Sheet} title=${t('Natural voice')} size="sm" onClose=${close}>
      <${NaturalVoiceSettings} />
    </${Sheet}>`);
}

// ---- a book's voices --------------------------------------------------------------------------------------

/**
 * The characters of the book being read aloud and their voices. voices: the book's BookVoices; onChange()
 * after a voice changed (the reader goes on with the new voices).
 */
export function openBookVoices({ voices, onChange, onPreview = null }) {
  pushOverlay((close) => html`<${BookVoicesSheet} voices=${voices} onChange=${onChange} onPreview=${onPreview} close=${close} />`);
}

const display = (name) => name.charAt(0).toUpperCase() + name.slice(1);

function BookVoicesSheet({ voices, onChange, onPreview, close }) {
  const [, bump] = useState(0);
  const list = voices.characterList();
  const narrator = voices.narrator;
  const set = (name, v) => {
    voices.setCharacterVoice(name, v);
    bump((x) => x + 1);
    onChange?.();
  };
  const setNarrator = (v) => {
    setNatural({ narrator: v });
    voices.setNarrator(v);
    bump((x) => x + 1);
    onChange?.();
  };
  return html`
    <${Sheet} title=${t('Voices in this book')} size="sm" onClose=${() => { stopPreview(); close(); }}>
      <div class="nv-cast">
        <div class="nv-cast-row">
          <label class="nv-cast-name" for="nv-cast-narrator">${t('Narrator')}</label>
          <${VoiceSelect} id="nv-cast-narrator" label=${t('Narrator')} value=${narrator} onChange=${setNarrator} />
          <${HearButton} sid=${narrator} onBeforePlay=${onPreview} />
        </div>
        ${list.length ? list.map((c, i) => html`
          <div class="nv-cast-row" key=${c.name}>
            <label class="nv-cast-name" for=${'nv-cast-' + i}>
              <bdi>${display(c.name)}</bdi>
              <small>${t(c.g === 'm' ? 'a man' : c.g === 'f' ? 'a woman' : 'not sure')} · ${plural(c.n, 'line')}</small>
            </label>
            <${VoiceSelect} id=${'nv-cast-' + i} label=${display(c.name)} value=${c.v} onChange=${(v) => set(c.name, v)} exclude=${narrator} />
            <${HearButton} sid=${c.v} onBeforePlay=${onPreview} />
          </div>`) : html`<p class="set-text set-hint">${t('No one has spoken yet. Characters appear here as the book is read aloud.')}</p>`}
      </div>
    </${Sheet}>`;
}
