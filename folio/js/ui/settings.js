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
import { TranslationSettings } from './translate.js';
import { NaturalVoiceSettings } from './voice.js';
import { nativeVoice } from '../native.js';
import { DriveSettings } from './drive.js';
import { useDrive } from '../sync.js';
import { t } from '../i18n.js';
import { playPageTurn } from '../reader/pagesound.js';

// Bookden's privacy policy (docs/privacy.html in the repository, published with GitHub Pages)
export const PRIVACY_URL = 'https://jarjisjo-arch.github.io/video/privacy.html';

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
  const drive = useDrive();

  useEffect(() => {
    storageInfo().then(setInfo).catch(() => setInfo({}));
    if (ttsSupported()) getVoices().then((v) => setVoices(sortVoices(v)));
    return onInstallChange(() => bump((x) => x + 1));
  }, [s.books.size]);

  const persist = async () => {
    const ok = await requestPersistence();
    toast(ok ? t('Your browser will keep Bookden’s books until you delete them.') : t('Your browser didn’t allow it. Installing Bookden as an app usually helps.'), { kind: ok ? 'ok' : 'info', duration: 7000 });
    storageInfo().then(setInfo);
  };

  const restore = async () => {
    const [file] = await pickFiles({ accept: '.zip,application/zip', multiple: false });
    if (file) await importBackup(file);
  };

  const wipe = async () => {
    const r1 = await promptDialog({
      title: t('Delete everything?'),
      message: t(s.mode === 'cloud'
        ? 'This removes all {books}, covers, highlights, notes, shelves and reading stats from your account on every device. It can’t be undone. Type DELETE to confirm.'
        : drive.connected
          ? 'This removes all {books}, covers, highlights, notes, shelves and reading stats from this phone and from your Google Drive backup. It can’t be undone. Type DELETE to confirm.'
          : 'This removes all {books}, covers, highlights, notes, shelves and reading stats from this device. It can’t be undone. Type DELETE to confirm.', { books: plural(s.books.size, 'book') }),
      label: t('Type DELETE'),
      confirmLabel: t('Delete everything'),
    });
    const typed = r1?.value?.trim().toUpperCase();
    if (typed !== 'DELETE' && typed !== t('DELETE')) return;
    await deleteEverything();
    toast(t('Everything was deleted.'));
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
          <h1 class="page-title">${t('Settings')}</h1>
          <p class="page-sub">${t('Changes are saved as you make them.')}</p>
        </div>
      </header>
      </div>

      <div class="set-grid">
        <${Section} title=${t('Appearance')} id="set-appearance">
          <div class="set-row">
            <span class="set-label">${t('Language')}</span>
            <${Segmented} label=${t('Language')} value=${s.settings.language || 'auto'} onChange=${(v) => setSettings({ language: v })}
              options=${[{ value: 'auto', label: t('Automatic') }, { value: 'en', label: 'English' }, { value: 'ar', label: 'العربية' }]} />
          </div>
          <div class="set-row">
            <span class="set-label">${t('App theme')}</span>
            <${Segmented} label=${t('App theme')} value=${s.settings.theme} onChange=${(v) => setSettings({ theme: v })}
              options=${[{ value: 'system', label: t('Automatic') }, { value: 'light', label: t('Light'), icon: 'sun' }, { value: 'dark', label: t('Dark'), icon: 'moon' }]} />
          </div>
          <div class="set-row set-col">
            <span class="set-label">${t('Page color when reading')}</span>
            <div class="theme-swatches" role="radiogroup" aria-label=${t('Page color')}>
              ${PAGE_THEMES.map((th) => html`
                <button key=${th.id} type="button" role="radio" aria-checked=${String(r.pageTheme === th.id)}
                  class=${'swatch swatch-' + th.id + (r.pageTheme === th.id ? ' on' : '')} onClick=${() => setReader({ pageTheme: th.id })}>
                  <span class="swatch-chip">${t('Aa')}</span><span>${t(th.label)}</span>
                </button>`)}
            </div>
          </div>
        </${Section}>

        <${Section} title=${t('Reading')} id="set-reading">
          <div class="set-row">
            <span class="set-label">${t('Open books in')}</span>
            <${Segmented} label=${t('Open books in')} value=${r.defaultMode || 'pages'} onChange=${(v) => setReader({ defaultMode: v })}
              options=${[{ value: 'pages', label: t('Original pages') }, { value: 'text', label: t('Flowing text') }]} />
          </div>
          <div class="set-row">
            <span class="set-label">${t('Flowing text size')}</span>
            <div class="size-row size-row-compact">
              <button class="icon-btn sm" type="button" aria-label=${t('Smaller text')} disabled=${r.reflow.size <= TEXT_MIN}
                onClick=${() => setReader({ reflow: { size: Math.max(TEXT_MIN, r.reflow.size - 1) } })}><span class="fs-a fs-a-sm" aria-hidden="true">A</span></button>
              <input id="set-text-size" type="range" min=${TEXT_MIN} max=${TEXT_MAX} step="1" value=${r.reflow.size} aria-label=${t('Flowing text size')}
                onInput=${(e) => setReader({ reflow: { size: Number(e.currentTarget.value) } })} />
              <button class="icon-btn sm" type="button" aria-label=${t('Larger text')} disabled=${r.reflow.size >= TEXT_MAX}
                onClick=${() => setReader({ reflow: { size: Math.min(TEXT_MAX, r.reflow.size + 1) } })}><span class="fs-a fs-a-lg" aria-hidden="true">A</span></button>
              <output class="fs-val">${r.reflow.size}</output>
            </div>
          </div>
          <p class="set-text set-hint">${t('Flowing text re-flows a PDF’s words into one column you scroll through, at the size you choose. Pictures and page layout are left out. Switch any book with the lines button at the top of the reader.')}</p>
          <div class="set-row">
            <span class="set-label">${t('Original pages layout')}</span>
            <${Segmented} label=${t('Layout')} value=${r.layout} onChange=${(v) => setReader({ layout: v })}
              options=${[{ value: 'scroll', label: t('Scroll') }, { value: 'paged', label: t('Pages') }, { value: 'horizontal', label: t('Swipe') }]} />
          </div>
          <${Switch} id="set-spread" label=${t('Two pages side by side')} hint=${t('Like an open book. Best on tablets and computers.')}
            checked=${r.spread === 'odd'} onChange=${(v) => setReader({ spread: v ? 'odd' : 'none' })} />
          <${Switch} id="set-taps" label=${t('Tap page edges to turn')} hint=${t('In the Pages and Swipe layouts.')} checked=${r.tapZones} onChange=${(v) => setReader({ tapZones: v })} />
          <${Switch} id="set-anim" label=${t('Page-turn animation')} checked=${r.animate} onChange=${(v) => setReader({ animate: v })} />
          <${Switch} id="set-book-turn" label=${t('Turn pages like a real book')} hint=${t('Uses the Pages layout: the page curls over with light and shadow, and follows your finger.')}
            checked=${r.bookTurn && r.animate} onChange=${(v) => setReader(v ? { bookTurn: true, animate: true, layout: 'paged' } : { bookTurn: false })} />
          <${Switch} id="set-turn-sound" label=${t('Page-turn sound')} hint=${t('A soft paper sound each time you turn a page.')}
            checked=${r.turnSound} onChange=${(v) => { setReader({ turnSound: v }); if (v) playPageTurn(); }} />
          <${Switch} id="set-awake" label=${t('Keep the screen on while reading')} checked=${r.keepAwake} onChange=${(v) => setReader({ keepAwake: v })} />
        </${Section}>

        <${Section} title=${t('Goals')} id="set-goals">
          <div class="set-row">
            <span class="set-label">${t('{minutes} a day · {books} a year', { minutes: plural(s.settings.goals.dailyMinutes, 'minute'), books: plural(s.settings.goals.yearlyBooks, 'book') })}</span>
            <button class="btn btn-sm" type="button" onClick=${openGoals}><${Icon} name="target" /><span>${t('Change')}</span></button>
          </div>
          <div class="set-row">
            <span class="set-label">${t('Reading streak')}<br /><span class="set-hint">${t('Freezes, milestones, what counts as a day, and reminders')}</span></span>
            <button class="btn btn-sm" type="button" onClick=${openStreak}><${Icon} name="star" /><span>${t('Streak')}</span></button>
          </div>
        </${Section}>

        ${ttsSupported() ? html`
          <${Section} title=${t('Read aloud')} id="set-tts">
            <label class="set-row" for="set-voice">
              <span class="set-label">${t('Voice')}</span>
              <select id="set-voice" class="input input-select" value=${s.settings.tts.voice} onChange=${(e) => setSettings({ tts: { voice: e.currentTarget.value } })}>
                <option value="">${t('Device default')}</option>
                ${voices.map((v) => html`<option key=${v.voiceURI} value=${v.voiceURI}>${v.name} (${v.lang})</option>`)}
              </select>
            </label>
            <label class="set-row" for="set-rate">
              <span class="set-label">${t('Speed')}</span>
              <select id="set-rate" class="input input-select" value=${String(s.settings.tts.rate)} onChange=${(e) => setSettings({ tts: { rate: Number(e.currentTarget.value) } })}>
                ${[0.8, 1, 1.15, 1.3, 1.5, 1.75, 2].map((x) => html`<option key=${x} value=${String(x)}>${x}×</option>`)}
              </select>
            </label>
          </${Section}>` : null}

        ${nativeVoice ? html`
          <${Section} title=${t('Natural voice')} id="set-natural">
            <${NaturalVoiceSettings} />
          </${Section}>` : null}

        ${isNativeApp ? html`
          <${Section} title=${t('Translation')} id="set-translate">
            <${TranslationSettings} />
          </${Section}>` : null}

        ${platform.caps.sample ? html`
          <${Section} title="Claude" id="set-ai">
            <${Switch} id="set-ai-on" label=${t('Ask Claude while reading')} hint=${t('Explain, summarize, define or translate a passage. Each answer uses your Claude usage.')}
              checked=${s.settings.ai.enabled !== false} onChange=${(v) => setSettings({ ai: { enabled: v } })} />
          </${Section}>` : null}

        ${drive.available ? html`
          <${Section} title=${t('Google Drive backup')} id="set-drive">
            <${DriveSettings} />
          </${Section}>` : null}

        <${Section} title=${t('Library and storage')} id="set-storage">
          <p class="set-text">
            <${Icon} name=${s.mode === 'cloud' ? 'cloud' : s.mode === 'memory' ? 'alert' : 'device'} />
            <span>${t(s.mode === 'cloud'
              ? 'Your library is saved privately in your claude.ai account. Books, progress, highlights and stats follow you to your other devices. PDFs over 20 MB stay on the device you added them from.'
              : s.mode === 'memory'
                ? 'This browser isn’t letting Bookden save anything. Books you add are lost when you close the page.'
                : drive.available
                  ? (drive.connected
                    ? 'Your books are saved privately on this phone and backed up to your Google Drive.'
                    : 'Your books are saved privately on this phone. Nothing is uploaded unless you connect Google Drive above, so make a backup now and then.')
                  : 'Your books are saved privately in this browser on this device. Nothing is uploaded anywhere. Make a backup now and then, so you can move your library to another device.')}</span>
          </p>
          ${cloud ? html`
            <div class="usage">
              <div class="usage-top"><span>${t('Cloud storage')}</span><span>${t('{used} of {total}', { used: fmtBytes(cloud.bytes), total: fmtBytes(cloud.maxBytes) })}</span></div>
              <div class="meter"><i style=${`width:${Math.min(100, (cloud.bytes / (cloud.maxBytes || 1)) * 100)}%`}></i></div>
            </div>` : null}
          ${used != null && quota ? html`
            <div class="usage">
              <div class="usage-top"><span>${t(s.mode === 'cloud' ? 'Saved on this device for offline reading' : 'Used on this device')}</span><span>${quota ? t('{used} of about {total}', { used: fmtBytes(used), total: fmtBytes(quota) }) : fmtBytes(used)}</span></div>
              <div class="meter"><i style=${`width:${Math.min(100, (used / quota) * 100)}%`}></i></div>
            </div>` : null}
          ${s.mode === 'local' && info && info.persisted === false && navigator.storage?.persist ? html`
            <div class="set-row">
              <span class="set-label">${t('Protect your books from automatic cleanup when the device is low on space')}</span>
              <button class="btn btn-sm" type="button" onClick=${persist}><${Icon} name="lock" /><span>${t('Protect')}</span></button>
            </div>` : null}
          ${s.mode === 'local' && info?.persisted ? html`<p class="set-text set-ok"><${Icon} name="check" /><span>${t('Protected from automatic cleanup.')}</span></p>` : null}
          <div class="set-actions">
            ${canSaveFiles() ? html`
              <button class="btn" type="button" onClick=${() => exportBackup({ includeFiles: true })}><${Icon} name="archive" /><span>${t('Back up everything')}</span></button>
              <button class="btn btn-quiet" type="button" onClick=${() => exportBackup({ includeFiles: false })}><${Icon} name="download" /><span>${t('Back up without PDFs')}</span></button>` : null}
            <button class="btn" type="button" onClick=${restore}><${Icon} name="upload" /><span>${t('Restore a backup')}</span></button>
          </div>
          <p class="set-text set-hint">${t('A backup is a single .zip file with your PDFs, covers, highlights, notes, shelves and reading time. Restoring adds it to your library without deleting anything.')}</p>
        </${Section}>

        ${installable ? html`
          <${Section} title=${t('Install the app')} id="set-install">
            ${isStandalone() ? html`<p class="set-text set-ok"><${Icon} name="check" /><span>${t('Bookden is installed on this device and works offline.')}</span></p>`
              : canPromptInstall() ? html`
                <div class="set-row">
                  <span class="set-label">${t('Add Bookden to your home screen or dock. It opens full screen and works without internet.')}</span>
                  <button class="btn btn-primary btn-sm" type="button" onClick=${promptInstall}><${Icon} name="download" /><span>${t('Install')}</span></button>
                </div>`
                : isIOS ? html`<p class="set-text"><${Icon} name="share" /><span>${t('On iPhone or iPad: tap the Share button in Safari, then Add to Home Screen. Installed, Bookden opens full screen, works offline, and Safari keeps your books.')}</span></p>`
                  : html`<p class="set-text"><${Icon} name="download" /><span>${t('Use your browser’s Install option (in the address bar or menu) to add Bookden as an app. It then works offline.')}</span></p>`}
          </${Section}>` : null}

        <${Section} title=${t('Keyboard shortcuts')} id="set-keys">
          <dl class="keys">
            ${[['← →', 'Previous / next page'], ['Space', 'Next page (Pages layout)'], ['B', 'Bookmark this page'], ['T', 'Contents and notes'],
              ['/ or Ctrl F', 'Search the book'], ['+ −', 'Zoom in / out'], ['F', 'Full screen'], ['Esc', 'Close a panel, or go back to the library']]
              .map(([k, d]) => html`<div key=${k} class="key-row"><dt><kbd dir="ltr">${t(k)}</kbd></dt><dd>${t(d)}</dd></div>`)}
          </dl>
        </${Section}>

        <${Section} title=${t('Danger zone')} id="set-danger">
          <div class="set-row">
            <span class="set-label">${t(s.mode === 'cloud' ? 'Delete every book, note and statistic from your account' : 'Delete every book, note and statistic on this device')}</span>
            <button class="btn btn-danger-quiet btn-sm" type="button" onClick=${wipe}><${Icon} name="trash" /><span>${t('Delete everything')}</span></button>
          </div>
        </${Section}>

        <section class="set-about">
          <${Brand} />
          <p>${t('Version {v}. Bookden is a private reading app for your PDF books. PDFs are drawn with PDF.js (Apache 2.0) and the interface uses Preact and htm (MIT and Apache 2.0).', { v: VERSION })}</p>
          <p><a id="set-privacy" href=${PRIVACY_URL} target="_blank" rel="noopener">${t('Privacy policy')}</a></p>
        </section>
      </div>
    </div>`;
}
