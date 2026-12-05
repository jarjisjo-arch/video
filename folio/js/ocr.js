// Reading a page's words from its picture, on this device (Tesseract), for pages whose
// PDF holds no text (scans) or only junk (old fonts that map their letters wrongly).
// The engine and language data load the first time they're needed: from the app itself
// when it ships them (vendor/tesseract/files.json lists what it has), otherwise from a CDN.

const LOCAL = new URL('vendor/tesseract/', document.baseURI).href;
const VERSION = '7.0.0';
const CDN = `https://cdn.jsdelivr.net/npm/tesseract.js@${VERSION}/dist/`;
const CDN_CORE = `https://cdn.jsdelivr.net/npm/tesseract.js-core@${VERSION}/`;

/** [code, English name, native name]: languages text can be recognized in. */
export const OCR_LANGUAGES = [
  ['ara', 'Arabic', 'العربية'],
  ['ara+eng', 'Arabic and English', 'العربية والإنجليزية'],
  ['eng', 'English', ''],
  ['fas', 'Persian', 'فارسی'],
  ['urd', 'Urdu', 'اردو'],
  ['tur', 'Turkish', 'Türkçe'],
  ['fra', 'French', 'Français'],
  ['deu', 'German', 'Deutsch'],
  ['spa', 'Spanish', 'Español'],
  ['ita', 'Italian', 'Italiano'],
  ['por', 'Portuguese', 'Português'],
  ['nld', 'Dutch', 'Nederlands'],
  ['rus', 'Russian', 'Русский'],
  ['ukr', 'Ukrainian', 'Українська'],
  ['heb', 'Hebrew', 'עברית'],
  ['hin', 'Hindi', 'हिन्दी'],
  ['ind', 'Indonesian', 'Bahasa Indonesia'],
  ['chi_sim', 'Chinese (Simplified)', '简体中文'],
  ['chi_tra', 'Chinese (Traditional)', '繁體中文'],
  ['jpn', 'Japanese', '日本語'],
  ['kor', 'Korean', '한국어'],
];
const BY_LOCALE = {
  ar: 'ara', en: 'eng', fa: 'fas', ur: 'urd', tr: 'tur', fr: 'fra', de: 'deu', es: 'spa', it: 'ita', pt: 'por',
  nl: 'nld', ru: 'rus', uk: 'ukr', he: 'heb', iw: 'heb', hi: 'hin', id: 'ind', ja: 'jpn', ko: 'kor', zh: 'chi_sim',
};

/** A language for a book with no readable text to tell by: its title's script, then the device's language. */
export function guessLanguage(hint = '') {
  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(hint)) {
    if (/[\u067E\u0686\u0698\u06AF]/.test(hint)) return 'fas'; // letters Persian has and Arabic hasn't
    return 'ara';
  }
  if (/[\u0590-\u05FF]/.test(hint)) return 'heb';
  if (/[\u0400-\u04FF]/.test(hint)) return 'rus';
  if (/[\u3040-\u30FF]/.test(hint)) return 'jpn';
  if (/[\uAC00-\uD7AF]/.test(hint)) return 'kor';
  if (/[\u4E00-\u9FFF]/.test(hint)) return 'chi_sim';
  if (/[\u0900-\u097F]/.test(hint)) return 'hin';
  for (const l of navigator.languages || [navigator.language || '']) {
    const code = BY_LOCALE[String(l).slice(0, 2).toLowerCase()];
    if (code) return code;
  }
  return 'eng';
}

// ---- the engine ----------------------------------------------------------------------

// A download that stalls fails in the end rather than leaving the page waiting.
function within(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Could not load the text recognizer in time.')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function loadScript(src) {
  return within(new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('Could not load the text recognizer.')); };
    document.head.append(s);
  }), 45000);
}

// WebAssembly SIMD makes recognition about twice as fast; older phones lack it.
function hasSimd() {
  try {
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch { return false; }
}

let engine = null;
function loadEngine() {
  engine ||= (async () => {
    // What the app ships (listed in files.json), if anything.
    let local = null;
    try {
      const r = await fetch(LOCAL + 'files.json', { cache: 'no-cache' });
      if (r.ok) local = await r.json();
    } catch { /* not shipped: use the CDN */ }
    if (!globalThis.Tesseract) await loadScript((local ? LOCAL : CDN) + 'tesseract.min.js');
    return { T: globalThis.Tesseract, local };
  })();
  engine.catch(() => { engine = null; });
  return engine;
}

let worker = null; // { langs, promise }
let listener = null; // progress of the job running now

function getWorker(langs) {
  if (worker?.langs === langs) return worker.promise;
  if (worker) worker.promise.then((w) => w.terminate()).catch(() => {});
  const promise = (async () => {
    const { T, local } = await loadEngine();
    const core = local?.core || [];
    const simd = hasSimd();
    const coreFile = simd && core.includes('tesseract-core-simd-lstm.wasm.js') ? 'tesseract-core-simd-lstm.wasm.js'
      : core.includes('tesseract-core-lstm.wasm.js') ? 'tesseract-core-lstm.wasm.js' : '';
    const shipped = local && langs.split('+').every((l) => (local.langs || []).includes(l));
    const starting = T.createWorker(langs, 1, {
      workerPath: (local ? LOCAL : CDN) + 'worker.min.js',
      corePath: coreFile ? LOCAL + coreFile : CDN_CORE,
      langPath: shipped ? LOCAL + 'lang' : undefined, // default: the CDN, one package per language
      gzip: !shipped || local.gzip !== false, // lang/<code>.traineddata.gz, or unzipped (the Android app)
      cacheMethod: shipped ? 'none' : 'write', // downloaded language data is kept (IndexedDB)
      logger: (m) => listener?.(m),
      errorHandler: () => {},
    });
    // the engine (about 4 MB) and language data download the first time, unless shipped
    const w = await within(starting, shipped && coreFile ? 60000 : 180000).catch((e) => {
      starting.then((late) => late.terminate()).catch(() => {});
      throw e;
    });
    // One block of text: lines run across the whole page, so the two halves of a line of
    // verse stay together (and sparse pages lose fewer lines than with page analysis).
    await w.setParameters({ tessedit_pageseg_mode: '6' });
    return w;
  })();
  worker = { langs, promise };
  promise.catch(() => { if (worker?.promise === promise) worker = null; });
  return promise;
}

/** Stop the engine and free its memory (it starts again when next needed). */
export function stopOcr() {
  if (worker) worker.promise.then((w) => w.terminate()).catch(() => {});
  worker = null;
}

// ---- one job at a time -----------------------------------------------------------------

const queue = [];
const jobs = new Map();
let busy = false;

/**
 * Run task() once the jobs before it are done (an urgent one goes first). Asking again for
 * a key that is waiting or running joins that job.
 */
export function enqueueOcr(key, task, { urgent = false } = {}) {
  let job = jobs.get(key);
  if (job) {
    if (urgent && queue.includes(job)) {
      queue.splice(queue.indexOf(job), 1);
      queue.unshift(job);
    }
    return job.promise;
  }
  job = { key, task };
  job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
  jobs.set(key, job);
  if (urgent) queue.unshift(job);
  else queue.push(job);
  pump();
  return job.promise;
}

/** Leave out waiting jobs: the one for a key, or those a function picks by key. */
export function dropOcr(which) {
  const pick = typeof which === 'function' ? which : (k) => k === which;
  for (const job of [...queue]) {
    if (!pick(job.key)) continue;
    queue.splice(queue.indexOf(job), 1);
    jobs.delete(job.key);
    job.reject(Object.assign(new Error('Recognition was cancelled.'), { cancelled: true }));
  }
}

async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    job.resolve(await job.task());
  } catch (e) {
    job.reject(e);
  } finally {
    jobs.delete(job.key);
    busy = false;
    pump();
  }
}

// ---- recognizing -------------------------------------------------------------------------

const MARKS_ONLY = /^[\p{M}\u0640]+$/u;
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;

/**
 * Lines of text in a grey image (a PGM: "P5" header then one byte a pixel), top to
 * bottom: { text, conf, x0, y0, x1, y1, base } in pixels, base the baseline's height.
 * Two parts of a line far apart (the halves of a line of verse) are joined by an em
 * space. report(progress, stage) follows the work.
 */
export async function recognizeImage(pgm, { langs, dpi = 200, report = () => {} }) {
  listener = (m) => {
    if (m.status === 'recognizing text') report(0.1 + m.progress * 0.9, 'reading');
    else if (/loading|initializ/.test(m.status || '')) report(0.1 * (m.progress || 0), 'preparing');
  };
  try {
    report(0, 'preparing');
    const w = await getWorker(langs);
    await w.setParameters({ user_defined_dpi: String(Math.round(dpi)) });
    const { data } = await w.recognize(pgm, {}, { blocks: true, text: false, hocr: false, tsv: false });
    const lines = [];
    for (const b of data.blocks || []) {
      for (const p of b.paragraphs || []) {
        for (const l of p.lines || []) {
          const line = lineOf(l);
          if (line) lines.push(line);
        }
      }
    }
    lines.sort((a, b) => a.base - b.base);
    fixCommas(lines);
    return { lines, conf: data.confidence || 0 };
  } finally {
    listener = null;
  }
}

function lineOf(l) {
  // Specks and stray marks read as letters: lone marks, and short words read with little
  // confidence.
  const words = (l.words || []).filter((w) => {
    const t = (w.text || '').trim();
    if (!t || MARKS_ONLY.test(t)) return false;
    const core = t.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '');
    if (w.confidence < 30 && [...core].length <= 2 && !/^\d+$/.test(core)) return false;
    if (w.confidence < 20 && PUNCT_ONLY.test(t)) return false;
    return true;
  });
  if (!words.length) return null;
  const chars = words.reduce((n, w) => n + w.text.length, 0);
  const conf = words.reduce((n, w) => n + w.confidence * w.text.length, 0) / (chars || 1);
  if (conf < 25) return null; // a picture read as letters
  const { x0, y0, x1, y1 } = l.bbox;
  const em = (y1 - y0) / 1.3;
  const bl = l.baseline && l.baseline.has_baseline !== false ? (l.baseline.y0 + l.baseline.y1) / 2 : y1 - em * 0.25;
  // words come in reading order; a gap of several letters between two is a break in the
  // line (the halves of a line of verse)
  let text = '';
  words.forEach((w, i) => {
    if (i) {
      const prev = words[i - 1].bbox;
      const cur = w.bbox;
      const gap = Math.max(cur.x0 - prev.x1, prev.x0 - cur.x1);
      text += gap > em * 2.2 ? '\u2003' : ' ';
    }
    text += w.text;
  });
  // the size of the letters: the middle word's height (a line's height depends on which
  // tall and deep letters it happens to have)
  const hs = words.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
  return { text, conf, x0, y0, x1, y1, base: Math.min(y1, Math.max(y0, bl)), size: hs[Math.floor(hs.length / 2)] };
}

// The recognizer reads an Arabic comma after a word as a closing quote ("الكتاب»"): one
// that closes nothing is a comma.
function fixCommas(lines) {
  let open = 0;
  for (const l of lines) {
    l.text = l.text.replace(/[«»]/g, (q, at) => {
      if (q === '\u00AB') { open++; return q; }
      if (open > 0) { open--; return q; }
      return /[\u0620-\u064A\u066E-\u06D3]$/.test(l.text.slice(0, at)) ? '\u060C' : q;
    });
  }
}
