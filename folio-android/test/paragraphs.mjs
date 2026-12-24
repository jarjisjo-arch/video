// Whether the app still finds the paragraphs of a page. Who speaks hangs on them: two joined into one are two people's
// lines in one voice. paragraphs.json has where the lines of four chapters (voices/eval) stand on the page in five ways
// books are laid out: { chapter, layout, height, pages: [[[start, end, height, size (tenths of a point), characters of the
// chapter in it, less than none when a word is cut at its end], …], …] }.
//   node paragraphs.mjs [<folder with the app's js>]   SHOW=1 lists the mistakes
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const js = path.resolve(process.argv[2] || path.join(here, '../../folio/js'));
const quiet = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : quiet), apply: () => quiet, construct: () => quiet });
globalThis.window = globalThis;
globalThis.document = new Proxy({ baseURI: 'http://localhost/', documentElement: { style: {}, setAttribute() {}, classList: quiet } }, { get: (t, k) => t[k] ?? quiet });
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.addEventListener ||= () => {};
globalThis.location ||= { href: 'http://localhost/', hash: '', search: '' };
const { buildParagraphs } = await import(path.join(js, 'pdf.js'));

const letters = (s) => s.replace(/[^\p{L}\p{N}]/gu, '').length;
let all = 0;
const bad = [];
for (const { chapter, layout, height, pages } of JSON.parse(fs.readFileSync(path.join(here, 'paragraphs.json'), 'utf8'))) {
  const real = JSON.parse(fs.readFileSync(path.join(here, `../voices/eval/${chapter}.json`), 'utf8')).reduce((all, { paragraphs: [first, ...rest] }) => {
    if (all.length && /^\p{Ll}/u.test(first)) all.push(`${all.pop()} ${first}`, ...rest); // (a page's end cut it in two)
    else all.push(first, ...rest);
    return all;
  }, []);
  const truth = new Map(); // letters up to the end of a paragraph -> the paragraph
  let n = 0;
  for (const p of real) if (letters(p)) truth.set(n += letters(p), p);
  const found = new Set();
  const cuts = [];
  let k = 0;
  let at = 0;
  let seen = 0;
  for (const page of pages) {
    const lines = page.map(([x, endX, y, size, count], i) => {
      while (!real[k].slice(at).trim()) { k++; at = 0; }
      while (/\s/.test(real[k][at])) at++;
      const text = real[k].slice(at, at += Math.abs(count)) + (count < 0 ? '-' : '');
      return { x: x / 10, endX: endX / 10, y: y / 10, size: size / 10, text, dir: 'ltr', order: [i] };
    });
    const paras = buildParagraphs([], [0, 0, 600, height / 10], { lines });
    paras.forEach((p, i) => {
      seen += letters(p.text);
      found.add(seen);
      if (!truth.has(seen) && i < paras.length - 1) cuts.push(`cut in two: …${p.text.slice(-60)}`); // (a page's end cuts them)
    });
  }
  const joined = [...truth].filter(([e]) => !found.has(e)).map(([, p]) => `joined to the next: …${p.slice(-60)}`);
  all += truth.size;
  bad.push(...joined, ...cuts);
  console.log(`${chapter}, ${layout}: ${truth.size} paragraphs, ${joined.length} joined to the next, ${cuts.length} cut in two${seen === n ? '' : ` (${seen} letters of ${n})`}`);
  if (seen !== n) bad.push(...Array(100).fill('the text itself'));
  if (process.env.SHOW) for (const x of [...joined, ...cuts]) console.log(`    ${x}`);
}
const share = (100 * bad.length) / all;
console.log(`${bad.length} mistakes in ${all} paragraphs (${share.toFixed(1)}%)`);
if (share > 1) { console.error('::error::The app finds the paragraphs of a page worse than before.'); process.exit(1); }
