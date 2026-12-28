// Drives Bookden on an emulated Android phone: adb for the phone, and the browser's debugging connection for what
// is inside the app. No packages needed (Node 22).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const PKG = 'com.bookden.reader';
const here = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(here, 'out');
fs.mkdirSync(OUT, { recursive: true });
const T0 = Date.now();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}]`, ...a);

const problems = [];
export function expect(ok, what) {
  log(ok ? '  ok ' : '  NOT', what);
  if (!ok) problems.push(what);
  return !!ok;
}

export const adb = (args, { timeout = 90000, encoding = 'utf8' } = {}) => execFileSync('adb', args, { timeout, encoding, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
export function sh(cmd, o) {
  try { return adb(['shell', cmd], o).replace(/\r/g, '').trim(); } catch (e) {
    if (e.stdout != null && e.status) return String(e.stdout).replace(/\r/g, '').trim(); // grep and pidof end in 1 when there is nothing
    throw e;
  }
}
export const API = Number(sh('getprop ro.build.version.sdk'));
/** The AI that works out who speaks is tried on ARM only: this build of it is not made for the emulator's processor and takes minutes for a passage. */
export const PACKS = /aarch64/.test(sh('uname -m')) ? ['kokoro-en', 'who'] : ['kokoro-en'];

let shots = 0;
export function shot(name) {
  try {
    fs.writeFileSync(path.join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`), adb(['exec-out', 'screencap', '-p'], { encoding: 'buffer' }));
  } catch (e) { log('no picture:', e.message.slice(0, 80)); }
}

// ---- the phone ----------------------------------------------------------------------------------------------------

export const screenOff = () => sh('input keyevent KEYCODE_SLEEP');
export const screenOn = async ({ unlock = true } = {}) => { sh('input keyevent KEYCODE_WAKEUP'); await sleep(1200); if (unlock) { sh('wm dismiss-keyguard'); await sleep(1200); } };
export const home = () => sh('input keyevent KEYCODE_HOME');
export const unplugged = (level = 80) => sh(`dumpsys battery unplug; dumpsys battery set status 3; dumpsys battery set level ${level}`);
/**
 * Plugged in, and a percent fuller. Android then waits a quarter of an hour before it calls the phone charging (unless
 * it is 90% full), so as not to start everyone's work at once: here, five seconds.
 */
export const charging = (level = 81) => sh(`settings put global battery_charging_state_update_delay 5000; dumpsys battery set ac 1; dumpsys battery set status 2; dumpsys battery set level ${level}`);
export const running = () => sh(`pidof ${PKG}`);
/** The phone is switched off and on again; resolves when it is up. */
export async function restart() {
  if (process.env.PHONE_CONTAINER) { // Android in a container (container.sh)
    execFileSync('docker', ['restart', 'phone'], { stdio: 'ignore', timeout: 90000 });
    await sleep(3000);
  } else {
    adb(['reboot']);
    await sleep(8000);
  }
  for (let i = 0; i < 180; i++) {
    try {
      if (process.env.PHONE_CONTAINER) { execFileSync('adb', ['disconnect'], { stdio: 'ignore', timeout: 10000 }); execFileSync('adb', ['connect', '127.0.0.1:6555'], { stdio: 'ignore', timeout: 10000 }); }
      if (sh('getprop sys.boot_completed', { timeout: 10000 }) === '1') return;
    } catch { /* not up yet */ }
    await sleep(1500);
  }
  throw new Error('the phone did not come back');
}
/** Swiped away from the recent apps. */
export function swipeAway() {
  const task = /taskId=(\d+): com\.bookden\.reader\//.exec(sh('am stack list'))?.[1];
  if (task) sh(`am stack remove ${task}`);
  return !!task;
}

/** Bookden's notifications: [{ id, title, text, sub, progress, ongoing, channel }] */
export function notes() {
  const all = sh('dumpsys notification --noredact');
  const out = [];
  for (const part of all.split(/\n\s*NotificationRecord\(/).slice(1)) {
    if (!part.includes(`pkg=${PKG}`)) continue;
    const get = (k) => new RegExp(`android\\.${k}=(?:String|Integer|SpannableString|Boolean) \\((.*)\\)`).exec(part)?.[1] ?? '';
    const id = Number(/ id=(\d+)/.exec(part)?.[1]);
    if (out.some((n) => n.id === id)) continue;
    out.push({ id, title: get('title'), text: get('text'), sub: get('subText'), progress: Number(get('progress') || 0), channel: /channel=(\w+)/.exec(part)?.[1] || '' });
  }
  return out;
}
/** What Android says of one of Bookden's services: { foreground, types } or null when it isn't running. */
export function service(name) {
  const s = sh(`dumpsys activity services ${PKG}/.${name}`);
  if (!/ServiceRecord\{/.test(s)) return null;
  return { foreground: /isForeground=true/.test(s), types: parseInt(/(?:types|foregroundServiceType)=(?:0x)?([0-9a-fA-F]+)/.exec(s)?.[1] || '0', 16) };
}
/** Bookden's player: { state, text } */
export function player() {
  const s = sh('dumpsys media_session');
  const at = s.indexOf(`package=${PKG}`);
  if (at < 0) return null;
  const mine = s.slice(at, at + 2500);
  const st = /state=PlaybackState \{state=(\w+)/.exec(mine)?.[1] || '';
  return { state: { 3: 'PLAYING', 2: 'PAUSED' }[st] || st, text: /metadata: ?size=\d+, description=(.*)/.exec(mine)?.[1]?.trim() || '' };
}

/** Bookden's own lines in Android's log since the last call, and anything that went badly wrong. */
export function logcat() {
  const all = sh('logcat -d -v time');
  sh('logcat -c');
  fs.appendFileSync(path.join(OUT, 'logcat.txt'), all + '\n');
  // Bookden's own, or its page's (an app that crashes is named in the lines below the first; Android's Bluetooth crashes
  // on a phone without any)
  const bad = all.split('\n').filter((l, i, a) => /FATAL EXCEPTION|Fatal signal|ANR in|ForegroundServiceDidNot|ForegroundServiceStartNot|MissingForegroundServiceType|has died: fg/.test(l)
    && /bookden|sandboxed|webview/i.test(/FATAL EXCEPTION/.test(l) ? a.slice(i, i + 4).join(' ') : l));
  return { mine: all.split('\n').filter((l) => /\/Bookden\w*\(/.test(l)).map((l) => l.slice(6)), bad };
}

// ---- inside the app ---------------------------------------------------------------------------------------------------

/** Whether the screen is on: Awake, Dozing or Asleep. */
export const wakefulness = () => /mWakefulness=(\w+)/.exec(sh('dumpsys power'))?.[1] || '?';
/** Whether any of Bookden's sound is playing (a player that was started and not stopped). */
export function sounding() {
  const uid = /\buid:(\d+)/.exec(sh(`cmd package list packages -U ${PKG}`))?.[1];
  return sh('dumpsys audio').split('\n').some((l) => l.includes(`u/pid:${uid}/`) && /state:started/.test(l));
}

/** What keeps the phone's processor busy, over the next two seconds: the busiest threads, in percent of one core. */
export function busy(n = 9) {
  const all = sh(`top -H -b -n 2 -d 2 -m ${n} -s 1 -o %CPU,CMD,NAME`).split('\n');
  return all.slice(all.findLastIndex((l) => /%CPU/.test(l)) + 1).map((l) => l.trim().split(/\s+/)).filter((l) => l.length > 2)
    .map(([cpu, ...rest]) => `${cpu}% ${rest.slice(0, -1).join(' ')} (${rest.at(-1).split('/').pop()})`).join(', ');
}

/** How much of one processor Bookden takes, its page included, in percent. */
export async function processor(seconds = 15) {
  const ticks = () => {
    const pids = sh("ps -A -o PID,NAME | grep -E 'com.bookden.reader|sandboxed_process'").split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    return sh(`cat ${pids.map((p) => `/proc/${p}/stat`).join(' ')} 2>/dev/null`).split('\n').reduce((n, l) => { const f = l.slice(l.lastIndexOf(')') + 2).split(' '); return n + Number(f[11] || 0) + Number(f[12] || 0); }, 0);
  };
  const t = Date.now();
  const a = ticks();
  await sleep(seconds * 1000);
  return Math.round((ticks() - a) / ((Date.now() - t) / 1000)); // a hundred ticks are a second of work
}

// what was written to the console: text, or an object's own fields
const said = (a) => a.value ?? (a.preview?.properties?.length ? `{${a.preview.properties.map((p) => `${p.name}: ${p.value}`).join(', ')}}` : a.description);

export class App {
  constructor() { this.errors = []; this.calls = new Map(); this.seq = 0; }

  async connect({ timeout = 90000 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      try {
        const pid = running().split(/\s+/)[0];
        if (!pid) throw new Error('Bookden is not running');
        const port = adb(['forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`]).trim();
        const pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) })).json();
        const page = pages.find((x) => x.type === 'page' && x.url.startsWith('https://localhost'));
        if (!page) throw new Error('its page is not there yet');
        await this.open(page.webSocketDebuggerUrl);
        return this;
      } catch (e) {
        if (Date.now() > end) throw e;
        await sleep(700);
      }
    }
  }

  open(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const late = setTimeout(() => { ws.close(); reject(new Error('the debugging connection did not open')); }, 8000);
      ws.onerror = () => reject(new Error('the debugging connection failed'));
      ws.onclose = () => { for (const c of this.calls.values()) c.reject(new Error('disconnected')); this.calls.clear(); };
      ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.id) {
          const c = this.calls.get(d.id);
          this.calls.delete(d.id);
          if (d.error) c?.reject(new Error(d.error.message)); else c?.resolve(d.result);
        } else if (d.method === 'Runtime.exceptionThrown') this.errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
        else if (d.method === 'Runtime.consoleAPICalled') {
          // Capacitor writes the answer to a call in a group named after the call: result FolioNative.voiceLoad (#12)
          const { type, args } = d.params;
          if (/^startGroup/.test(type)) this.group = String(args[0]?.value || '').replace(/%c/g, '').trim();
          else if (type === 'endGroup') this.group = '';
          else if (type === 'error') this.errors.push((this.group ? this.group + ': ' : '') + args.map(said).join(' '));
        }
      };
      ws.onopen = () => { clearTimeout(late); this.ws = ws; this.send('Runtime.enable').then(() => resolve(this), reject); };
    });
  }

  send(method, params = {}, timeout = 60000) {
    if (this.ws?.readyState !== 1) return Promise.reject(new Error('the connection is not open'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.calls.delete(id); reject(new Error(`${method}: no answer`)); }, timeout);
      this.calls.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  disconnect() { this.ws?.close(); this.ws = null; }

  /** Runs a function inside the app and gives back what it returns. */
  async run(fn, ...args) {
    return this.runIn(60000, fn, ...args);
  }

  async runIn(ms, fn, ...args) {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn})(${args.map((a) => JSON.stringify(a ?? null)).join(',')})`, awaitPromise: true, returnByValue: true, userGesture: true }, ms);
    if (r.exceptionDetails) throw new Error(`in the app: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }

  /** Asks until the answer is something. A connection that was lost meanwhile is made again (the screen was rebuilt). */
  async until(what, fn, { timeout = 60000, every = 300 } = {}, ...args) {
    const end = Date.now() + timeout;
    for (;;) {
      let v;
      try { v = await this.run(fn, ...args); } catch (e) {
        if (!/disconnected|no answer|not open/.test(e.message) || Date.now() > end) throw e;
        log(`  (${e.message}: connecting again)`);
        this.disconnect();
        await sleep(1000);
        await this.connect();
        if (this.recording) await this.run(RECORD);
      }
      if (v) return v;
      if (Date.now() > end) {
        shot('waited-in-vain');
        throw new Error(`waited ${Math.round(timeout / 1000)} s for ${what}; on the screen: ${(await this.run(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 300)).catch(() => '?'))}`);
      }
      await sleep(every);
    }
  }

  async tap(selector, text = '') {
    await this.until(`“${text || selector}”`, (s, t) => {
      const el = [...document.querySelectorAll(s)].find((e) => !t || e.innerText.includes(t));
      if (el) el.click();
      return !!el;
    }, { timeout: 15000, every: 200 }, selector, text);
  }

  // ---- Bookden ----

  /** Opens Bookden and gets inside. */
  async start() {
    sh(`am start -W -n ${PKG}/.MainActivity`);
    const end = Date.now() + 120000;
    for (let last = ''; ;) {
      try {
        await this.connect({ timeout: 60000 });
        // up, and still the same page a little later
        const up = () => (document.querySelector('.library, .reader') ? performance.timeOrigin : 0);
        const a = await this.runIn(8000, up);
        await sleep(1500);
        if (a && a === await this.runIn(8000, up)) break;
        last = 'not up yet';
      } catch (e) { last = e.message; }
      if (Date.now() > end) throw new Error('Bookden did not start: ' + last);
      log(`  (${last}: once more)`);
      this.disconnect();
      await sleep(1500);
    }
    this.recording = true;
    await this.run(RECORD);
    await this.carryOn();
    log('  Bookden is up');
    return this;
  }

  /** Taps Continue where Bookden celebrates the day's reading (it may, half a second after it is opened). */
  async carryOn() {
    for (let i = 0; i < 8; i++) {
      if (await this.run(() => { const b = document.querySelector('.cel-go'); b?.click(); return !!b; })) {
        log('  (a day more in the streak: Continue)');
        await sleep(900);
        return;
      }
      await sleep(250);
    }
  }

  /** Downloads voice packs the way Settings does. */
  async download(...packs) {
    await this.run(async (names) => { const n = await import('/js/reader/natural.js'); await n.refreshNatural({ force: true }); for (const p of names) await n.downloadPack(p, { wifiOnly: false }); }, packs);
    const t = Date.now();
    let said = 0;
    for (;;) {
      const st = await this.run(async (names) => { const n = await import('/js/reader/natural.js'); await n.refreshNatural({ force: true }); return names.map((p) => ({ pack: p, ...n.packStatus(p) })); }, packs);
      if (st.every((s) => s.state === 'installed')) break;
      const failed = st.find((s) => /fail/.test(s.state) || s.reason);
      if (failed) throw new Error('download: ' + JSON.stringify(failed));
      if (Date.now() - t > 15 * 60000) throw new Error('the downloads take too long: ' + JSON.stringify(st));
      if (Date.now() - said > 20000) { said = Date.now(); log('  downloading:', st.map((s) => `${s.pack} ${s.state} ${Math.round((s.done || 0) / 1e6)} of ${Math.round((s.total || s.bytes || 0) / 1e6)} MB`).join(', ')); }
      await sleep(1500);
    }
    const which = await this.run(async (names) => { const n = await import('/js/reader/natural.js'); return names.map((p) => `${p} ${(n.packInfo(p)?.sha256 || '?').slice(0, 8)}`); }, packs);
    log(`  on the phone after ${Math.round((Date.now() - t) / 1000)} s: ${which.join(', ')}`);
  }

  /** Adds the test book and opens it. Resolves its id. */
  async addBook() {
    await this.run(async () => (await import('/js/store.js')).setSettings({ language: 'en', flowTipShown: true, stopTipShown: true, chapterTipShown: true }));
    const id = await this.run(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const [book] = await (await import('/js/importer.js')).importFiles([new File([bytes], 'novel.pdf', { type: 'application/pdf' })]);
      return book.id;
    }, fs.readFileSync(path.join(here, 'novel.pdf')).toString('base64'));
    await this.openBook(id);
    return id;
  }

  async openBook(id) {
    await this.run((x) => { location.hash = '#read-' + x; }, id);
    await this.until('the book', () => !!document.querySelector('.pdfViewer .page .textLayer span'));
    await sleep(800);
  }

  async goPage(n) {
    await this.run((k) => document.querySelector(`.pdfViewer .page[data-page-number="${k}"]`).scrollIntoView({ block: 'start' }), n);
    await sleep(1200);
  }

  async more(label) {
    if (await this.run(() => !!document.querySelector('.reader.chrome-off'))) {
      sh('input tap 360 700'); // the middle of the page brings the bars back
      await sleep(700);
    }
    await this.tap('.r-top .icon-btn:last-child');
    await this.tap('.menu-item', label);
  }

  /** What the phone has prepared: the plugin's own answer. */
  chapters() { return this.run(async () => window.Capacitor.nativePromise('FolioNative', 'chapterList', { book: '' })); }

  /** A prepared chapter: { lines (how many), without (how many of them have no sound), sounds, named, asks }. */
  chapter(book, chapter) {
    return this.run(async (b, c) => {
      const r = await window.Capacitor.nativePromise('FolioNative', 'chapterRead', { book: b, chapter: c });
      const made = new Set(r.made);
      const lines = r.plan.lines;
      return { lines: lines.length, without: lines.filter((l, i) => !l.x && !made.has(`${l.h}.${r.lines.v[i]}`)).length, sounds: made.size, who: r.lines.w, voices: new Set(r.lines.v).size, named: r.lines.named };
    }, book, chapter);
  }

  /** Every line played since the recorder went in. */
  plays() { return this.run(() => window.__rec.plays); }
}

// keeps, inside the app, when every line was asked for, was heard and ended, whoever is watching
const RECORD = () => {
  if (window.__rec) return;
  const rec = { plays: [], calls: [] };
  window.__rec = rec;
  const cap = window.Capacitor;
  const was = cap.nativePromise;
  cap.nativePromise = function (plugin, method, o) {
    const p = was.call(this, plugin, method, o);
    if (method === 'voicePlay') {
      const r = { id: o.id, text: o.text, from: o.from || 0, chapter: o.chapter || '', call: Date.now(), hidden: document.hidden };
      rec.plays.push(r);
      p.then((x) => Object.assign(r, { end: Date.now(), outcome: x.outcome, stored: x.stored, kept: x.kept, makeMs: x.makeMs, audioMs: x.audioMs, part: x.part }), (e) => Object.assign(r, { end: Date.now(), outcome: 'failed', error: String(e?.message || e) }));
    } else if (/^(voiceLoad|who|chapterPut|voiceStop)/.test(method)) {
      const r = { method, call: Date.now() };
      rec.calls.push(r);
      p.then((x) => { r.end = Date.now(); r.loadMs = x?.loadMs; }, (e) => { r.end = Date.now(); r.error = String(e?.message || e); });
    }
    return p;
  };
  cap.nativeCallback('FolioNative', 'addListener', { eventName: 'voiceLine' }, (d) => {
    const r = rec.plays.findLast((x) => x.id === d.id);
    if (r && !r.start) r.start = Date.now();
  });
};

/** Text with every apostrophe alike (the page has ’, a line that is read has '). */
export const plain = (s) => String(s || '').replace(/[’‘]/g, "'");

/** The silences between lines, as heard: { lines, longest, over1s, all } in ms. */
export function silences(plays) {
  const gaps = [];
  for (let i = 1; i < plays.length; i++) {
    const a = plays[i - 1];
    const b = plays[i];
    if (a.outcome === 'done' && a.end && b.start) gaps.push(b.start - a.end);
  }
  gaps.sort((x, y) => x - y);
  return { lines: plays.length, longest: gaps[gaps.length - 1] ?? 0, middle: gaps[gaps.length >> 1] ?? 0, over1s: gaps.filter((g) => g > 1000).length };
}

// ---- a test --------------------------------------------------------------------------------------------------------------

export async function test(name, fn) {
  log(`${name}, on Android ${sh('getprop ro.build.version.release')} (API ${API}), ${sh('getprop ro.product.cpu.abilist')}`);
  log('processor:', sh('grep -m1 -E "model name|CPU part" /proc/cpuinfo'), '| cores:', sh('grep -c ^processor /proc/cpuinfo'), '| features:', (sh('grep -m1 -E "^(flags|Features)" /proc/cpuinfo').match(/\b(asimddp|i8mm|avx2|sse4_2)\b/g) || []).join(' '), '| memory:', sh('grep MemTotal /proc/meminfo'));
  log('browser:', sh('dumpsys webviewupdate | grep -m1 "Current WebView package"'));
  const app = new App();
  sh('logcat -G 8M; logcat -c');
  sh('settings put global stay_on_while_plugged_in 0; settings put system screen_off_timeout 1800000');
  // Here the processor draws the screen too (a phone has a graphics chip), so anything moving on it, like the sign that a
  // voice is loading, takes time from the voice. MOTION=1 leaves it as it is.
  if (!process.env.MOTION) sh('settings put global animator_duration_scale 0');
  adb(['install', '-r', path.join(here, '..', 'Bookden-test.apk')], { timeout: 300000 });
  log('installed');
  let stopped = false;
  try { await fn(app); } catch (e) {
    stopped = true;
    problems.push(e.message);
    log('STOPPED:', e.stack);
    shot('stopped');
    console.log(sh('top -b -n 1 -m 12 | cut -c1-120'));
  }
  const l = logcat();
  if (stopped) {
    const about = fs.readFileSync(path.join(OUT, 'logcat.txt'), 'utf8').split('\n').filter((x) => /bookden|chromium|cr_|ActivityTaskManager|ActivityManager: (Kill|Process|ANR|Force)|Relaunch|WebView/i.test(x) && !/JobScheduler|Finsky/.test(x));
    console.log(`what Android wrote down (${about.length} lines, the last 150):\n` + about.slice(-150).map((x) => x.slice(0, 260)).join('\n'));
  }
  for (const line of l.mine) log('  log:', line.slice(0, 220));
  expect(!l.bad.length, `no crash and nothing hanging${l.bad.length ? ': ' + l.bad.join(' | ').slice(0, 1500) : ''}`);
  if (l.bad.length) console.log(fs.readFileSync(path.join(OUT, 'logcat.txt'), 'utf8').split('\n').filter((x) => /AndroidRuntime|DEBUG|libc/.test(x)).slice(0, 80).join('\n'));
  // (the last two: Capacitor tries before there is a page, and again when there is one; and these phones have no voice of
  // their own, which Bookden is told when it asks for the voices)
  // (some test phones have no text-to-speech engine; written before we were connected, the answer is only "Object")
  const errors = app.errors.filter((e) => !/net::ERR|favicon|Error injecting safe area CSS|No text-to-speech engine on this phone|FolioNative\.getVoices \(#\d+\): Object$/.test(e));
  expect(!errors.length, `no errors inside the app${errors.length ? ': ' + errors.slice(0, 6).join(' | ').slice(0, 1500) : ''}`);
  log(problems.length ? `PROBLEMS (${problems.length}):\n- ${problems.join('\n- ')}` : 'ALL GOOD');
  process.exit(problems.length ? 1 : 0);
}
