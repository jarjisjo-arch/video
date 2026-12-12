// Google Drive's REST API, as much of it as Bookden's backup needs (see sync.js). Everything lives in
// Drive's hidden app folder: the reader doesn't see it among their files, and Bookden sees nothing
// else in their Drive. The access token comes from the Android app (native.js, nativeGoogle).

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FIELDS = 'id,name,size,version,modifiedTime,appProperties';
const SIMPLE_MAX = 5 * 1024 * 1024; // larger files go up in a resumable upload
const TIMEOUT = 30000; // for requests without a file in them
const STALL = 60000; // a transfer that moves no bytes for this long is given up

export class DriveError extends Error {
  /** status 0: no connection. code: offline | auth | drive-full | no-permission | api-disabled | rate | not-found | failed */
  constructor(status, reasons = [], message = '') {
    super(message || `Google Drive answered ${status}${reasons.length ? ` (${reasons.join(', ')})` : ''}`);
    this.status = status;
    this.reasons = reasons;
    this.code = codeFor(status, reasons);
  }
  /** Worth trying again in a moment. */
  get transient() { return this.code === 'rate' || this.status >= 500 || this.code === 'offline'; }
}

function codeFor(status, reasons) {
  const has = (...r) => r.some((x) => reasons.includes(x));
  if (status === 0) return 'offline';
  if (status === 401) return 'auth';
  if (status === 404) return 'not-found';
  if (has('storageQuotaExceeded', 'quotaExceeded')) return 'drive-full';
  if (has('accessNotConfigured', 'SERVICE_DISABLED')) return 'api-disabled';
  if (has('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'insufficientScopes')) return 'no-permission';
  if (status === 429 || has('userRateLimitExceeded', 'rateLimitExceeded', 'RATE_LIMIT_EXCEEDED')) return 'rate';
  if (status === 403) return 'no-permission';
  return 'failed';
}

async function errorFrom(status, text) {
  let reasons = [];
  let message = '';
  try {
    const e = JSON.parse(text)?.error || {};
    message = e.message || '';
    reasons = [...(e.errors || []).map((x) => x.reason), ...(e.details || []).map((x) => x.reason)].filter(Boolean);
  } catch { /* not JSON */ }
  return new DriveError(status, reasons, message);
}

/** fetch with the token, a time limit, and a retry or two when Google is busy. */
async function request(token, url, { method = 'GET', headers = {}, body = undefined, timeout = TIMEOUT } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const timer = timeout ? setTimeout(() => ctl.abort(), timeout) : 0;
    let res;
    try {
      res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body, signal: ctl.signal });
    } catch (e) {
      clearTimeout(timer);
      if (attempt < 1 && navigator.onLine !== false) { await wait(1500); continue; }
      throw new DriveError(0, [], e?.name === 'AbortError' ? 'Google Drive took too long to answer' : 'No connection to Google Drive');
    }
    clearTimeout(timer);
    if (res.ok) return res;
    const err = await errorFrom(res.status, await res.text().catch(() => ''));
    if (err.transient && attempt < 2) { await wait(1000 * 2 ** attempt + Math.random() * 500); continue; }
    throw err;
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const qs = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
const quote = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Who the token belongs to, and how full their Drive is. */
export async function about(token) {
  const res = await request(token, `${API}/about?${qs({ fields: 'user(emailAddress,displayName),storageQuota(limit,usage)' })}`);
  return res.json();
}

/** Files in the app folder, all of them or those with one name. */
export async function list(token, { name = '' } = {}) {
  const out = [];
  let pageToken = '';
  do {
    const q = name ? `name = ${quote(name)} and trashed = false` : 'trashed = false';
    const res = await request(token, `${API}/files?${qs({ spaces: 'appDataFolder', q, pageSize: 1000, pageToken, fields: `nextPageToken,files(${FIELDS})` })}`);
    const j = await res.json();
    out.push(...(j.files || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

/** A new file in the app folder. onProgress(sent, total) for large files. */
export function create(token, { name, blob, mime = blob.type || 'application/octet-stream', appProperties = undefined }, onProgress) {
  const meta = { name, parents: ['appDataFolder'], mimeType: mime, ...(appProperties ? { appProperties } : {}) };
  return send(token, 'POST', `${UPLOAD}/files`, meta, blob, mime, onProgress);
}

/** New contents (and, if given, properties) for a file. */
export function update(token, id, { blob, mime = blob.type || 'application/octet-stream', appProperties = undefined }, onProgress) {
  const meta = appProperties ? { appProperties } : null;
  return send(token, 'PATCH', `${UPLOAD}/files/${encodeURIComponent(id)}`, meta, blob, mime, onProgress);
}

async function send(token, method, url, meta, blob, mime, onProgress) {
  if (blob.size <= SIMPLE_MAX) {
    if (!meta) {
      const res = await request(token, `${url}?${qs({ uploadType: 'media', fields: FIELDS })}`, { method, headers: { 'Content-Type': mime }, body: blob, timeout: 0 });
      return res.json();
    }
    const b = 'folio' + Math.random().toString(36).slice(2);
    const body = new Blob([
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${b}\r\nContent-Type: ${mime}\r\n\r\n`, blob, `\r\n--${b}--`,
    ]);
    const res = await request(token, `${url}?${qs({ uploadType: 'multipart', fields: FIELDS })}`, {
      method, headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body, timeout: 0,
    });
    return res.json();
  }
  // Resumable: Google hands back an address, and the file goes there in one PUT.
  const start = await request(token, `${url}?${qs({ uploadType: 'resumable', fields: FIELDS })}`, {
    method,
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(blob.size) },
    body: JSON.stringify(meta || {}),
  });
  const session = start.headers.get('Location');
  if (!session) throw new DriveError(500, [], 'Google Drive didn’t start the upload');
  const xhr = await transfer('PUT', session, { token, body: blob, mime, onProgress, total: blob.size });
  return JSON.parse(xhr.responseText || '{}');
}

/** A file's contents as a Blob. onProgress(received, total). */
export async function download(token, id, onProgress) {
  const xhr = await transfer('GET', `${API}/files/${encodeURIComponent(id)}?alt=media`, { token, responseType: 'blob', onProgress });
  return xhr.response;
}

/** XMLHttpRequest, for the progress events fetch doesn't give. Gives up when the bytes stop moving. */
function transfer(method, url, { token, body = null, mime = '', responseType = '', onProgress = null, total = 0 }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    if (mime) xhr.setRequestHeader('Content-Type', mime);
    if (responseType) xhr.responseType = responseType;
    let stall = 0;
    const alive = () => { clearTimeout(stall); stall = setTimeout(() => xhr.abort(), STALL); };
    const progress = (e) => { alive(); onProgress?.(e.loaded, e.lengthComputable ? e.total : total); };
    (body ? xhr.upload : xhr).addEventListener('progress', progress);
    if (body) xhr.addEventListener('progress', alive);
    xhr.onload = async () => {
      clearTimeout(stall);
      if (xhr.status >= 200 && xhr.status < 300) { resolve(xhr); return; }
      const text = xhr.responseType === 'blob' ? await xhr.response?.text?.().catch(() => '') : xhr.responseText;
      reject(await errorFrom(xhr.status, text || ''));
    };
    xhr.onerror = () => { clearTimeout(stall); reject(new DriveError(0, [], 'The connection to Google Drive was lost')); };
    xhr.onabort = () => { clearTimeout(stall); reject(new DriveError(0, [], 'The transfer stopped')); };
    alive();
    xhr.send(body);
  });
}

/** Deletes a file; one that's already gone is fine. */
export async function remove(token, id) {
  try {
    await request(token, `${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) {
    if (e.code !== 'not-found') throw e;
  }
}
