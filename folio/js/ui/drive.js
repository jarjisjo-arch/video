// Settings → Google Drive backup, and the restore button on an empty library (Android app).
// The backup itself is sync.js.

import { html } from '../lib.js';
import { Icon } from '../icons.js';
import { Switch, confirmDialog } from './overlay.js';
import {
  useDrive, connectDrive, disconnectDrive, deleteDriveBackup, setDriveOptions, backUpNow, driveErrorText,
} from '../sync.js';
import { t, dateFmt } from '../i18n.js';
import { fmtBytes, fmtDate, startOfDay } from '../util.js';

function when(ts) {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86400000);
  const time = dateFmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
  if (days <= 0) return t('today at {time}', { time });
  if (days === 1) return t('yesterday at {time}', { time });
  return fmtDate(ts);
}

function statusLine(d) {
  const tr = d.transfer;
  if (tr && tr.kind !== 'covers') {
    const pct = tr.size ? Math.floor((tr.sent / tr.size) * 100) : 0;
    return {
      text: t(tr.kind === 'up' ? 'Uploading PDFs: {n} of {total}' : 'Downloading PDFs: {n} of {total}', { n: tr.n, total: tr.total }),
      detail: tr.size ? `${tr.title} · ${fmtBytes(tr.sent)} / ${fmtBytes(tr.size)}` : tr.title,
      pct,
      busy: true,
    };
  }
  if (d.busy || d.connecting || tr) return { text: t('Backing up…'), busy: true };
  if (d.waitingWifi) return { text: t('Your library is backed up. PDFs wait for Wi-Fi.') };
  if (d.lastSyncAt) return { text: t('Backed up {when}', { when: when(d.lastSyncAt) }), ok: !d.error };
  return { text: t('Not backed up yet') };
}

function ErrorNote({ d }) {
  if (!d.error) return null;
  const { text, action } = driveErrorText(d.error, d.account);
  return html`
    <div class="drive-error" role="alert">
      <${Icon} name="alert" />
      <div>
        <p>${text}</p>
        ${action === 'reconnect' && d.connected ? html`<button class="btn btn-sm" type="button" onClick=${() => connectDrive()}><span>${t('Reconnect')}</span></button>` : null}
        ${action === 'retry' && d.connected ? html`<button class="btn btn-sm" type="button" onClick=${() => backUpNow()}><${Icon} name="refresh" /><span>${t('Try again')}</span></button>` : null}
      </div>
    </div>`;
}

export function DriveSettings() {
  const d = useDrive();
  if (!d.available) return null;

  if (!d.connected) {
    return html`
      <p class="set-text"><${Icon} name="cloud" /><span>${t('Keep a copy of your library in your own Google Drive: your books and their PDFs, covers, where you are in each book, highlights and notes, shelves, your To read list and reading time. On a new phone, connect the same Google account to get it all back.')}</span></p>
      <${ErrorNote} d=${d} />
      <div class="set-actions">
        <button class="btn btn-primary" type="button" disabled=${d.connecting} onClick=${() => connectDrive()}>
          ${d.connecting ? html`<span class="spinner xs"></span>` : html`<${Icon} name="cloud" />`}<span>${t('Connect Google Drive')}</span>
        </button>
      </div>
      <p class="set-text set-hint">${t('The backup goes into a hidden folder in your Drive that only Bookden can open, and counts toward your Google storage. Bookden can’t see your other files.')}</p>`;
  }

  const line = statusLine(d);
  const disconnect = async () => {
    const ok = await confirmDialog({
      title: t('Disconnect Google Drive?'),
      message: t('Bookden stops backing up to {account}. The backup stays in your Drive, so you can connect again, or restore it on another phone.', { account: d.account }),
      confirmLabel: t('Disconnect'),
    });
    if (ok) disconnectDrive();
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: t('Delete the backup from Google Drive?'),
      message: t('This deletes Bookden’s backup from {account}, PDFs included, and disconnects. Your library on this phone stays as it is. A phone that’s still connected to this account starts a new backup.', { account: d.account }),
      confirmLabel: t('Delete backup'),
      danger: true,
    });
    if (ok) deleteDriveBackup();
  };

  return html`
    <div class="drive-account">
      <span class="drive-badge" aria-hidden="true"><${Icon} name="cloud" /></span>
      <div class="drive-who">
        <strong dir="auto">${d.account}</strong>
        <span class=${'drive-status' + (line.ok ? ' ok' : '')}>
          ${line.busy ? html`<span class="spinner xs"></span>` : line.ok ? html`<${Icon} name="check" />` : null}
          <span>${line.text}</span>
        </span>
      </div>
    </div>
    ${line.detail ? html`
      <div class="usage">
        <div class="usage-top"><span class="drive-file" dir="auto">${line.detail}</span>${line.pct ? html`<span>${line.pct}%</span>` : null}</div>
        <div class="meter"><i style=${`width:${line.pct || 0}%`}></i></div>
      </div>` : null}
    <${ErrorNote} d=${d} />
    <${Switch} id="set-drive-pdfs" label=${t('Back up PDFs')} checked=${d.pdfs} onChange=${(v) => setDriveOptions({ pdfs: v })}
      hint=${t('PDFs take the most space. With this off, everything else is still backed up, and PDFs already in Drive stay there.')} />
    <${Switch} id="set-drive-data" label=${t('Use mobile data for PDFs')} checked=${d.mobileData} onChange=${(v) => setDriveOptions({ mobileData: v })}
      hint=${t('Otherwise PDFs upload and download on Wi-Fi only. Your progress, notes and the rest back up on any connection.')} />
    <div class="set-actions">
      <button class="btn" type="button" disabled=${d.busy} onClick=${() => backUpNow()}><${Icon} name="refresh" /><span>${t('Back up now')}</span></button>
      <button class="btn btn-quiet" type="button" onClick=${disconnect}><${Icon} name="cloud-off" /><span>${t('Disconnect')}</span></button>
      <button class="btn btn-danger-quiet" type="button" onClick=${remove}><${Icon} name="trash" /><span>${t('Delete backup')}</span></button>
    </div>
    <p class="set-text set-hint">${t('Changes are backed up within a few minutes, and when you leave Bookden. On another phone, connect the same account to get your library there too.')}</p>`;
}

/** On an empty library: bring back a library backed up from another phone. */
export function RestoreFromDrive() {
  const d = useDrive();
  if (!d.available) return null;
  if (d.connected) {
    return d.busy || d.transfer
      ? html`<p class="empty-hint drive-restoring"><span class="spinner xs"></span><span>${t('Looking for your library in Google Drive…')}</span></p>`
      : null;
  }
  return html`
    <button class="btn btn-lg" type="button" disabled=${d.connecting} onClick=${() => connectDrive()}>
      ${d.connecting ? html`<span class="spinner xs"></span>` : html`<${Icon} name="cloud" />`}<span>${t('Restore from Google Drive')}</span>
    </button>`;
}
