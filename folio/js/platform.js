// Where Bookden is running and what the host lets it do.
//
// Self-hosted (any static web server): books live in this browser's IndexedDB,
// a service worker makes the app work offline, and it can be installed.
// Hosted on claude.ai: `window.claude.use()` exposes a private cloud database,
// file storage, downloads and Claude itself, so the library follows the reader
// between devices.
// Android app (folio-android/): like self-hosted, plus a native helper for
// saving files, reading aloud and PDFs opened from other apps (see native.js).

import { isNativeApp, nativeSave } from './native.js';
import { t } from './i18n.js';

export { isNativeApp };

export const platform = {
  isArtifact: false,
  caps: { db: null, user: null, assets: null, downloads: null, sample: null },
  uid: null,
};

export async function initPlatform() {
  const c = globalThis.claude;
  platform.isArtifact = !!(c && typeof c.use === 'function');
  if (!platform.isArtifact) return platform;
  const names = Object.keys(platform.caps);
  const results = await Promise.all(names.map((n) => Promise.resolve().then(() => c.use(n)).catch(() => null)));
  names.forEach((n, i) => { platform.caps[n] = results[i] || null; });
  if (platform.caps.user) {
    try { platform.uid = await platform.caps.user.id(); } catch { platform.uid = null; }
  }
  return platform;
}

const ua = navigator.userAgent || '';
export const isIOS = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
export const isAndroid = /Android/.test(ua);
export const isTouch = matchMedia('(pointer: coarse)').matches;
export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- install prompt (self-hosted PWA only) ---------------------------------

let deferredInstall = null;
const installListeners = new Set();
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  installListeners.forEach((f) => f());
});
addEventListener('appinstalled', () => { deferredInstall = null; installListeners.forEach((f) => f()); });
export const canPromptInstall = () => !!deferredInstall;
export const onInstallChange = (f) => { installListeners.add(f); return () => installListeners.delete(f); };
export async function promptInstall() {
  if (!deferredInstall) return false;
  deferredInstall.prompt();
  const choice = await deferredInstall.userChoice.catch(() => null);
  deferredInstall = null;
  installListeners.forEach((f) => f());
  return choice?.outcome === 'accepted';
}

// ---- saving files ------------------------------------------------------------

export function canSaveFiles() {
  if (isNativeApp) return true;
  return platform.isArtifact ? !!platform.caps.downloads : true;
}

// Returns true when saved, false when the person declined. Throws with a
// readable message otherwise.
export async function saveBlob(blob, filename) {
  if (isNativeApp) {
    try {
      return await nativeSave(blob, filename);
    } catch (e) {
      console.warn('save failed', e);
      throw new Error(t('The file couldn’t be saved.'));
    }
  }
  if (platform.isArtifact) {
    const dl = platform.caps.downloads;
    if (!dl) throw new Error(t('Saving files isn’t available in this view.'));
    try {
      await dl.save({ filename, data: blob });
      return true;
    } catch (e) {
      if (e?.code === 'declined') return false;
      if (e?.code === 'host_unavailable') throw new Error(t('This app can’t save files here. Open Bookden in a browser to save it.'));
      if (e?.code === 'rate_limited') throw new Error(t('A save is already waiting for your answer.'));
      throw new Error(t('The file couldn’t be saved.'));
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

// ---- asset URLs (claude.ai file storage) -------------------------------------

export const assetURL = (id) => (id ? '/_blob/' + id : null);
export const MAX_ASSET_BYTES = 20 * 1024 * 1024;
