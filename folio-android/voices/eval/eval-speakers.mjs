// How often Bookden knows who says a line: its own code and the AI, as on a phone, on chapters of novels in which
// the right answers are known.
//   node eval-speakers.mjs <who-test> <model.gguf> [<folder of chapters made by novels.py>]
// SHOW=1 lists every line it gets wrong. It ends with an error when it does worse than LEAST: an AI, or a change to the
// code around it, that does worse isn't published (.github/workflows/bookden-voices.yml).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const js = path.resolve(here, '../../../folio/js/reader');
const { analyzePage, newContext, usesSingleQuotes, learnGenders } = await import(path.join(js, 'speakers.js'));
const { whoRequest } = await import(path.join(js, 'who.js'));

// how many lines in a hundred must be given to the right person at least: in novels the AI has never seen, and in the
// chapters kept here
const LEAST = { novels: 91, crime: 100, single: 100, brown: 95, alice: 95, emma: 95 };

const [bin, model, novels] = process.argv.slice(2);
if (!bin || !model) {
  console.error('node eval-speakers.mjs <who-test> <model.gguf> [<folder of chapters made by novels.py>]');
  process.exit(2);
}

// ---- chapters with their right answers ------------------------------------------------------------------------------
// { name, pages: [[paragraph, …], …], before: [paragraphs that come before], people: { name: { aliases, g } },
//   lines: [{ k (which of the pages' paragraphs, counted from the first), at (a place in it that is said), text, who }] }

// one kept here: who says the line that begins so ("*": several together)
function kept(name) {
  const pages = JSON.parse(fs.readFileSync(path.join(here, `${name}.json`), 'utf8')).map((p) => p.paragraphs);
  const gold = JSON.parse(fs.readFileSync(path.join(here, `${name}.gold.json`), 'utf8'));
  const all = pages.flat();
  const lines = gold.lines.filter((g) => g.speaker !== '*').map((g) => ({ k: g.para, at: all[g.para].indexOf(g.pre), text: g.pre, who: g.speaker }));
  return { name, pages, before: [], people: Object.fromEntries(Object.entries(gold.aliases).map(([n, aliases]) => [n, { aliases, g: gold.genders?.[n] || '' }])), lines };
}

// the same in ‘single’ quotation marks, the way British editions write speech, where the closing mark is also the
// apostrophe ("the Svidrigrailovs’ house")
function inSingles(chapter) {
  const single = (t) => t.replace(/‘([^‘’“”]*)’(?!\p{L})/gu, '\u0001$1\u0002').replace(/“/g, '‘').replace(/”/g, '’').replace(/\u0001/g, '“').replace(/\u0002/g, '”');
  return { ...chapter, name: `${chapter.name}, ‘single’ marks`, pages: chapter.pages.map((p) => p.map(single)) };
}

// ---- the AI, as the phone runs it -------------------------------------------------------------------------------------

const ai = spawn(bin, [model], { stdio: ['pipe', 'pipe', 'pipe'] });
const waiting = [];
readline.createInterface({ input: ai.stdout }).on('line', (l) => waiting.shift()(JSON.parse(l)));
const work = { ms: 0, tokens: 0 };
readline.createInterface({ input: ai.stderr }).on('line', (l) => {
  const m = /^(\d+) tokens in (\d+) ms/.exec(l);
  if (m) { work.tokens += Number(m[1]); work.ms += Number(m[2]); } else console.error('the AI:', l);
});
ai.on('exit', (code) => { if (waiting.length) { console.error(`the AI ended (${code})`); process.exit(1); } });
const ask = (o) => new Promise((ok) => { waiting.push(ok); ai.stdin.write(`${JSON.stringify(o)}\n`); });

// ---- who says each piece of speech, as the app works it out -------------------------------------------------------------

/** [{ k, a, b, name, g }]: where each piece of speech stands, who says it ('' when nobody could be named), and a man's or a woman's voice */
async function speakers(chapter) {
  const ctx = newContext();
  ctx.singles = usesSingleQuotes([...chapter.before, ...chapter.pages.flat()]);
  const read = [];
  const seen = new Map();
  const page = (paragraphs) => {
    const segs = analyzePage(paragraphs, ctx);
    read.push([read.length + 1, segs]);
    learnGenders(ctx.cast, read, seen);
    return segs;
  };
  for (let i = 0; i < chapter.before.length; i += 6) page(chapter.before.slice(i, i + 6));
  const first = ctx.paraIndex;
  const segs = [];
  for (const paragraphs of chapter.pages) {
    const n = ctx.paraIndex;
    const from = new Map(); // where in its paragraph the next piece starts
    for (const s of page(paragraphs)) {
      const text = paragraphs[s.para - n];
      const a = Math.max(0, text.indexOf(s.text, from.get(s.para) || 0));
      from.set(s.para, a + s.text.length);
      segs.push({ ...s, page: read.length, k: s.para - first, a, b: a + s.text.length });
    }
  }
  const req = whoRequest(segs, ctx.cast, { singles: ctx.singles });
  const answers = [];
  for (const { k, ...passage } of req.windows) answers.push(await ask(passage));
  const { who, g } = await ask({ people: req.people.map((p) => ({ g: p.g, r: p.r || 0 })), turns: req.turns, answers });
  const nth = new Map(req.segs.map((s, i) => [s, i]));
  return segs.filter((s) => s.kind === 'q').map((s) => {
    const p = who[nth.get(s)] ?? -1;
    return { k: s.k, a: s.a, b: s.b, name: p >= 0 ? req.people[p].n : '', g: p >= 0 ? g[p] : '' };
  });
}

// ---- marks --------------------------------------------------------------------------------------------------------------

const bare = (s) => s.replace(/(?<![A-Za-z])((?:[A-Z]\.\s*)+)(?=[A-Z][a-z])/g, '').toLowerCase().replace(/[.’']/g, '').replace(/^the /, '').replace(/\s+/g, ' ').trim();
/** The same person told of in two ways ("Christopher Robin - Story"). */
const same = (c) => c.replace(/ - .*$/, '');

/** Which of the novel's characters a name means, or null. */
function person(name, chapter) {
  const { people, lines } = chapter;
  if (name.startsWith('#') && name !== '#narrator') return null;
  if (name === '#narrator') return Object.keys(people).find((c) => people[c].aliases.includes('_narr')) || null;
  if (!name) return null;
  const want = bare(name);
  const words = want.split(' ');
  const last = words[words.length - 1];
  const find = (list) => {
    const whole = list.find((c) => bare(same(c)) === want) || list.find((c) => people[c]?.aliases.some((a) => bare(a) === want));
    if (whole) return whole;
    const near = list.filter((c) => people[c]?.aliases.some((a) => { const w = bare(a).split(' '); return w[w.length - 1] === last || (words.length === 1 && w[0] === last); }));
    return near.length === 1 ? near[0] : null;
  };
  const speak = [...new Set(lines.map((l) => l.who))];
  return find(speak) || find(Object.keys(people).filter((c) => !speak.includes(c)));
}

async function mark(chapter) {
  const said = await speakers(chapter);
  const r = { name: chapter.name, n: 0, right: 0, nobody: 0, voices: 0, voice: 0 };
  for (const l of chapter.lines) {
    const s = said.find((x) => x.k === l.k && x.a <= l.at && l.at < x.b);
    const is = person(s?.name || '', chapter);
    r.n++;
    if (is && same(is) === same(l.who)) r.right++;
    else if (process.env.SHOW) console.log(`    ${chapter.name}: “${l.text}” given to ${s?.name || 'nobody'} (it is ${l.who})`);
    if (!s?.name) r.nobody++;
    const g = (chapter.people[l.who]?.g || '').toLowerCase();
    if ((g === 'm' || g === 'f') && s?.g) { r.voices++; if (s.g === g) r.voice++; }
  }
  return r;
}

const share = (a, b) => (b ? Math.floor((1000 * a) / b) / 10 : 100);
const print = (r) => console.log(`${r.name.padEnd(28)} ${String(r.n).padStart(5)} lines  right person ${String(share(r.right, r.n)).padStart(5)}%  a man’s or a woman’s voice ${String(share(r.voice, r.voices)).padStart(5)}%  nobody named ${r.nobody}`);
const sum = (name, rows) => rows.reduce((t, r) => ({ name, n: t.n + r.n, right: t.right + r.right, nobody: t.nobody + r.nobody, voices: t.voices + r.voices, voice: t.voice + r.voice }), { n: 0, right: 0, nobody: 0, voices: 0, voice: 0 });

const bad = [];
const least = (what, r) => { if (share(r.right, r.n) < LEAST[what]) bad.push(`${what}: ${share(r.right, r.n)}%, not ${LEAST[what]}%`); };

console.log('== chapters kept here');
for (const name of ['crime', 'brown', 'alice', 'emma']) {
  const r = await mark(kept(name));
  print(r);
  least(name, r);
  if (name !== 'crime') continue;
  const single = await mark(inSingles(kept(name)));
  print(single);
  least('single', single);
}
if (novels) {
  console.log('== chapters of novels the AI has never seen');
  const rows = [];
  for (const f of fs.readdirSync(novels).filter((x) => x.endsWith('.json')).sort()) {
    const r = await mark(JSON.parse(fs.readFileSync(path.join(novels, f), 'utf8')));
    print(r);
    rows.push(r);
  }
  const all = sum('all of them', rows);
  print(all);
  least('novels', all);
}
console.log(`the AI read ${work.tokens} word pieces in ${Math.round(work.ms / 1000)} s`);
ai.stdin.end();
if (bad.length) {
  console.log(`::error::worse than it was: ${bad.join('; ')}`);
  process.exit(1);
}
