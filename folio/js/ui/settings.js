import { html, useState, useEffect } from '../lib.js';
import { Icon } from '../icons.js';
import { useStore, setSettings, storageInfo, requestPersistence, deleteEverything } from '../store.js';
import { Segmented, Switch, promptDialog, toast } from './overlay.js';
import { PAGE_THEMES } from './reader-panels.js';
import { openGoals } from './stats.js';
import { openStreak } from './streak.js';
import { exportBackup, importBackup } from '../backup.js';
import { pickFiles } from '../importer.js';
import { getVoices, sortVoices, ttsSupported } from '../reader/tts.js';
import {
  platform, canPromptInstall, promptInstall, onInstallChange, isIOS, isStandalone, canSaveFiles, isNativeApp,
} from '../platform.js';
import { fmtBytes, plural } from '../util.js';
import { Brand } from './app.js';
import { TEXT_MIN, TEXT_MAX } from './textmode.js';

const VERSION = '1.0.0';

function Section({ title, children, id }) {
  return html`<section class="set-section" aria-labelledby=${id}><h2 class="set-h" id=${id}>${title}</h2><div class="set-body">${children}</div></section>`;
}

export function Settings() {
  const s = useStore();
  const r = s.settings.reader;
  const setReader = (patch) => setSettings({ reader: patch });
  const [info, setInfo] = useState(null);
  const [voices, setVoices] = useState([]);
  const [, bump] = useState(0);

  useEffect(() => {
    storageInfo().then(setInfo).catch(() => setInfo({}));
    if (ttsSupported()) getVoices().then((v) => setVoices(sortVoices(v)));
    return onInstallChange(() => bump((x) => x + 1));
  }, [s.books.size]);

  const persist = async () => {
    const ok = await requestPersistence();
    toast(ok ? 'Your browser will keep Folio’s books until you delete them.' : 'Your browser didn’t allow it. Installing Folio as an app usually helps.', { kind: ok ? 'ok' : 'info', duration: 7000 });
    storageInfo().then(setInfo);
  };

  const restore = async () => {
    const [file] = await pickFiles({ accept: '.zip,application/zip', multiple: false });
    if (file) await importBackup(file);
  };

  const wipe = async () => {
    const r1 = await promptDialog({
      title: 'Delete everything?',
      message: `This removes all ${plural(s.books.size, 'book')}, covers, highlights, notes, shelves and reading stats${s.mode === 'cloud' ? ' from your account on every device' : ' from this device'}. It can’t be undone. Type DELETE to confirm.`,
      label: 'Type DELETE',
      confirmLabel: 'Delete everything',
    });
    if (r1?.value?.trim().toUpperCase() !== 'DELETE') return;
    await deleteEverything();
    toast('Everything was deleted.');
  };

  const used = info?.used;
  const quota = info?.quota;
  const cloud = info?.cloud;
  const installable = !platform.isArtifact && !isNativeApp;

  return html`
    <div class="view settings">
      <div class="band">
      <header class="page-head">
        <div class="page-titles">
          <h1 class="page-title">Settings</h1>
          <p class="page-sub">Changes are saved as you make them.</p>
        </div>
      </header>
      </div>

      <div class="set-grid">
        <${Section} title="Appearance" id="set-appearance">
          <div class="set-row">
            <span class="set-label">App theme</span>
            <${Segmented} label="App theme" value=${s.settings.theme} onChange=${(v) => setSettings({ theme: v })}
              options=${[{ value: 'system', label: 'Automatic' }, { value: 'light', label: 'Light', icon: 'sun' }, { value: 'dark', label: 'Dark', icon: 'moon' }]} />
          </div>
          <div class="set-row set-col">
            <span class="set-label">Page color when reading</span>
            <div class="theme-swatches" role="radiogroup" aria-label="Page color">
              ${PAGE_THEMES.map((t) => html`
                <button key=${t.id} type="button" role="radio" aria-checked=${String(r.pageTheme === t.id)}
                  class=${'swatch swatch-' + t.id + (r.pageTheme === t.id ? ' on' : '')} onClick=${() => setReader({ pageTheme: t.id })}>
                  <span class="swatch-chip">Aa</span><span>${t.label}</span>
                </button>`)}
            </div>
          </div>
        </${Section}>

        <${Section} title="Reading" id="set-reading">
          <div class="set-row">
            <span class="set-label">Open books in</span>
            <${Segmented} label="Open books in" value=${r.defaultMode || 'pages'} onChange=${(v) => setReader({ defaultMode: v })}
              options=${[{ value: 'pages', label: 'Original pages' }, { value: 'text', label: 'Flowing text' }]} />
          </div>
          <div class="set-row">
            <span class="set-label">Flowing text size</span>
            <div class="size-row size-row-compact">
              <button class="icon-btn sm" type="button" aria-label="Smaller text" disabled=${r.reflow.size <= TEXT_MIN}
                onClick=${() => setReader({ reflow: { size: Math.max(TEXT_MIN, r.reflow.size - 1) } })}><span class="fs-a fs-a-sm" aria-hidden="true">A</span></button>
              <input id="set-text-size" type="range" min=${TEXT_MIN} max=${TEXT_MAX} step="1" value=${r.reflow.size} aria-label="Flowing text size"
                onInput=${(e) => setReader({ reflow: { size: Number(e.currentTarget.value) } })} />
              <button class="icon-btn sm" type="button" aria-label="Larger text" disabled=${r.reflow.size >= TEXT_MAX}
                onClick=${() => setReader({ reflow: { size: Math.min(TEXT_MAX, r.reflow.size + 1) } })}><span class="fs-a fs-a-lg" aria-hidden="true">A</span></button>
              <output class="fs-val">${r.reflow.size}</output>
            </div>
          </div>
          <p class="set-text set-hint">Flowing text re-flows a PDF’s words into one column you scroll through, at the size you choose. Pictures and page layout are left out. Switch any book with the lines button at the top of the reader.</p>
          <div class="set-row">
            <span class="set-label">Original pages layout</span>
            <${Segmented} label="Layout" value=${r.layout} onChange=${(v) => setReader({ layout: v })}
              options=${[{ value: 'scroll', label: 'Scroll' }, { value: 'paged', label: 'Pages' }, { value: 'horizontal', label: 'Swipe' }]} />
          </div>
          <${Switch} id="set-spread" label="Two pages side by side" hint="Like an open book. Best on tablets and computers."
            checked=${r.spread === 'odd'} onChange=${(v) => setReader({ spread: v ? 'odd' : 'none' })} />
          <${Switch} id="set-taps" label="Tap page edges to turn" hint="In the Pages and Swipe layouts." checked=${r.tapZones} onChange=${(v) => setReader({ tapZones: v })} />
          <${Switch} id="set-anim" label="Page-turn animation" checked=${r.animate} onChange=${(v) => setReader({ animate: v })} />
          <${Switch} id="set-awake" label="Keep the screen on while reading" checked=${r.keepAwake} onChange=${(v) => setReader({ keepAwake: v })} />
        </${Section}>

        <${Section} title="Goals" id="set-goals">
          <div class="set-row">
            <span class="set-label">${s.settings.goals.dailyMinutes} minutes a day · ${plural(s.settings.goals.yearlyBooks, 'book')} a year</span>
            <button class="btn btn-sm" type="button" onClick=${openGoals}><${Icon} name="target" /><span>Change</span></button>
          </div>
          <div class="set-row">
            <span class="set-label">Reading streak<br /><span class="set-hint">Freezes, milestones, what counts as a day, and reminders</span></span>
            <button class="btn btn-sm" type="button" onClick=${openStreak}><${Icon} name="flame" /><span>Streak</span></button>
          </div>
        </${Section}>

        ${ttsSupported() ? html`
          <${Section} title="Read aloud" id="set-tts">
            <label class="set-row" for="set-voice">
              <span class="set-label">Voice</span>
              <select id="set-voice" class="input input-select" value=${s.settings.tts.voice} onChange=${(e) => setSettings({ tts: { voice: e.currentTarget.value } })}>
                <option value="">Device default</option>
                ${voices.map((v) => html`<option key=${v.voiceURI} value=${v.voiceURI}>${v.name} (${v.lang})</option>`)}
              </select>
            </label>
            <label class="set-row" for="set-rate">
              <span class="set-label">Speed</span>
              <select id="set-rate" class="input input-select" value=${String(s.settings.tts.rate)} onChange=${(e) => setSettings({ tts: { rate: Number(e.currentTarget.value) } })}>
                ${[0.8, 1, 1.15, 1.3, 1.5, 1.75, 2].map((x) => html`<option key=${x} value=${String(x)}>${x}×</option>`)}
              </select>
            </label>
          </${Section}>` : null}

        ${platform.caps.sample ? html`
          <${Section} title="Claude" id="set-ai">
            <${Switch} id="set-ai-on" label="Ask Claude while reading" hint="Explain, summarize, define or translate a passage. Each answer uses your Claude usage."
              checked=${s.settings.ai.enabled !== false} onChange=${(v) => setSettings({ ai: { enabled: v } })} />
          </${Section}>` : null}

        <${Section} title="Library and storage" id="set-storage">
          <p class="set-text">
            <${Icon} name=${s.mode === 'cloud' ? 'cloud' : s.mode === 'memory' ? 'alert' : 'device'} />
            <span>${s.mode === 'cloud'
              ? 'Your library is saved privately in your claude.ai account. Books, progress, highlights and stats follow you to your other devices. PDFs over 20 MB stay on the device you added them from.'
              : s.mode === 'memory'
                ? 'This browser isn’t letting Folio save anything. Books you add are lost when you close the page.'
                : 'Your books are saved privately in this browser on this device. Nothing is uploaded anywhere. Make a backup now and then, so you can move your library to another device.'}</span>
          </p>
          ${cloud ? html`
            <div class="usage">
              <div class="usage-top"><span>Cloud storage</span><span>${fmtBytes(cloud.bytes)} of ${fmtBytes(cloud.maxBytes)}</span></div>
              <div class="meter"><i style=${`width:${Math.min(100, (cloud.bytes / (cloud.maxBytes || 1)) * 100)}%`}></i></div>
            </div>` : null}
          ${used != null && quota ? html`
            <div class="usage">
              <div class="usage-top"><span>${s.mode === 'cloud' ? 'Saved on this device for offline reading' : 'Used on this device'}</span><span>${fmtBytes(used)}${quota ? ` of about ${fmtBytes(quota)}` : ''}</span></div>
              <div class="meter"><i style=${`width:${Math.min(100, (used / quota) * 100)}%`}></i></div>
            </div>` : null}
          ${s.mode === 'local' && info && info.persisted === false && navigator.storage?.persist ? html`
            <div class="set-row">
              <span class="set-label">Protect your books from automatic cleanup when the device is low on space</span>
              <button class="btn btn-sm" type="button" onClick=${persist}><${Icon} name="lock" /><span>Protect</span></button>
            </div>` : null}
          ${s.mode === 'local' && info?.persisted ? html`<p class="set-text set-ok"><${Icon} name="check" /><span>Protected from automatic cleanup.</span></p>` : null}
          <div class="set-actions">
            ${canSaveFiles() ? html`
              <button class="btn" type="button" onClick=${() => exportBackup({ includeFiles: true })}><${Icon} name="archive" /><span>Back up everything</span></button>
              <button class="btn btn-quiet" type="button" onClick=${() => exportBackup({ includeFiles: false })}><${Icon} name="download" /><span>Back up without PDFs</span></button>` : null}
            <button class="btn" type="button" onClick=${restore}><${Icon} name="upload" /><span>Restore a backup</span></button>
          </div>
          <p class="set-text set-hint">A backup is a single .zip file with your PDFs, covers, highlights, notes, shelves and reading time. Restoring adds it to your library without deleting anything.</p>
        </${Section}>

        ${installable ? html`
          <${Section} title="Install the app" id="set-install">
            ${isStandalone() ? html`<p class="set-text set-ok"><${Icon} name="check" /><span>Folio is installed on this device and works offline.</span></p>`
              : canPromptInstall() ? html`
                <div class="set-row">
                  <span class="set-label">Add Folio to your home screen or dock. It opens full screen and works without internet.</span>
                  <button class="btn btn-primary btn-sm" type="button" onClick=${promptInstall}><${Icon} name="download" /><span>Install</span></button>
                </div>`
                : isIOS ? html`<p class="set-text"><${Icon} name="share" /><span>On iPhone or iPad: tap the Share button in Safari, then <strong>Add to Home Screen</strong>. Installed, Folio opens full screen, works offline, and Safari keeps your books.</span></p>`
                  : html`<p class="set-text"><${Icon} name="download" /><span>Use your browser’s <strong>Install</strong> option (in the address bar or menu) to add Folio as an app. It then works offline.</span></p>`}
          </${Section}>` : null}

        <${Section} title="Keyboard shortcuts" id="set-keys">
          <dl class="keys">
            ${[['← →', 'Previous / next page'], ['Space', 'Next page (Pages layout)'], ['B', 'Bookmark this page'], ['T', 'Contents and notes'],
              ['/ or Ctrl F', 'Search the book'], ['+ −', 'Zoom in / out'], ['F', 'Full screen'], ['Esc', 'Close a panel, or go back to the library']]
              .map(([k, d]) => html`<div key=${k} class="key-row"><dt><kbd>${k}</kbd></dt><dd>${d}</dd></div>`)}
          </dl>
        </${Section}>

        <${Section} title="Danger zone" id="set-danger">
          <div class="set-row">
            <span class="set-label">Delete every book, note and statistic${s.mode === 'cloud' ? ' from your account' : ' on this device'}</span>
            <button class="btn btn-danger-quiet btn-sm" type="button" onClick=${wipe}><${Icon} name="trash" /><span>Delete everything</span></button>
          </div>
        </${Section}>

        <section class="set-about">
          <${Brand} />
          <p>Version ${VERSION}. Folio is a private reading app for your PDF books. PDFs are drawn with PDF.js (Apache 2.0) and the interface uses Preact and htm (MIT and Apache 2.0).</p>
        </section>
      </div>
    </div>`;
}
