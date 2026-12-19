// How well Bookden names who speaks each line: the rules alone, then with a model's help.
// node eval-speakers.mjs [<llm-test binary> <model.gguf> <qwen3|qwen2>]   (run from the repository root)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const { analyzePage, newContext, usesSingleQuotes, learnGenders } = await import(path.join(root, 'folio/js/reader/speakers.js'));
const { buildRequest, applyAnswer } = await import(path.join(root, 'folio/js/reader/speakers-llm.js'));

const [bin, model, family = 'qwen3'] = process.argv.slice(2);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'speakers-'));
const totals = { right: 0, wrong: 0, unknown: 0, ms: 0, asked: 0 };

for (const book of ['emma', 'alice', 'brown']) {
  const pages = JSON.parse(fs.readFileSync(path.join(here, `${book}.json`), 'utf8'));
  const gold = JSON.parse(fs.readFileSync(path.join(here, `${book}.gold.json`), 'utf8'));
  const alias = new Map();
  for (const [canon, list] of Object.entries(gold.aliases)) for (const a of list) alias.set(a.toLowerCase(), canon);
  const canon = (n) => (n ? alias.get(n.toLowerCase()) || n : n);
  const ctx = newContext();
  ctx.singles = usesSingleQuotes(pages.flatMap((p) => p.paragraphs));
  const guesses = [];
  const read = []; // pages so far, for learning who is a man or a woman (as the app does)
  const seen = new Map();
  let tail = [];
  for (const pg of pages) {
    const segs = analyzePage(pg.paragraphs, ctx);
    read.push([pg.page, segs]);
    learnGenders(ctx.cast, read, seen);
    if (bin) {
      const window = [...tail, ...segs];
      const req = buildRequest(window, ctx.cast, { model: family, askFrom: tail.length });
      if (req) {
        fs.writeFileSync(path.join(tmp, 'p.txt'), req.prompt);
        fs.writeFileSync(path.join(tmp, 'g.gbnf'), req.grammar);
        const t0 = Date.now();
        let out = '';
        try {
          out = execFileSync(bin, [model, path.join(tmp, 'p.txt'), path.join(tmp, 'g.gbnf'), String(req.maxTokens)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
          console.log(`  ${book} p${pg.page}: the model failed: ${String(e.stderr || e).slice(0, 200)}`);
        }
        totals.ms += Date.now() - t0;
        totals.asked += req.ask.length;
        const named = applyAnswer(req, out.trim(), ctx.cast);
        if (process.env.SHOW) console.log(`  ${book} p${pg.page}: asked ${req.ask.length}, named ${named}: ${out.trim().slice(0, 300)}`);
      }
    }
    for (const s of segs) if (s.kind === 'q') guesses.push({ para: s.para, pre: s.text.replace(/^[“"‘«\s]+/, '').slice(0, 24), guess: s.speaker });
    tail = segs.slice(-6);
  }
  let right = 0, wrong = 0, unknown = 0;
  for (const g of gold.lines) {
    if (g.speaker === '*') continue;
    const v = guesses.find((x) => x.para === g.para && x.pre === g.pre)?.guess;
    if (!v || v.startsWith('#')) unknown++;
    else if (canon(v) === g.speaker) right++;
    else {
      wrong++;
      if (process.env.SHOW) console.log(`    wrong: ${g.para} ${g.pre} -> ${v} (is ${g.speaker})`);
    }
  }
  const n = right + wrong + unknown;
  totals.right += right;
  totals.wrong += wrong;
  totals.unknown += unknown;
  console.log(`${book.padEnd(6)} right ${String(right).padStart(3)}/${n} (${Math.round((100 * right) / n)}%)  wrong ${wrong}  unknown ${unknown}`);
}
const n = totals.right + totals.wrong + totals.unknown;
console.log(`all    right ${totals.right}/${n} (${Math.round((100 * totals.right) / n)}%)  wrong ${totals.wrong}  unknown ${totals.unknown}` +
  (bin ? `  | model: ${path.basename(model)}, ${totals.asked} lines asked, ${(totals.ms / 1000).toFixed(0)} s` : '  | rules only'));
