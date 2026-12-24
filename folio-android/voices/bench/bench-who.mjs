// How long the AI that works out who speaks takes for a passage of about 2,000 words, as it is given on the phone.
// node bench-who.mjs <who-test> <model.gguf> <threads>
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { analyzePage, newContext, usesSingleQuotes } = await import(path.join(root, 'folio/js/reader/speakers.js'));
const { whoRequest } = await import(path.join(root, 'folio/js/reader/who.js'));
const [bin, model, threads] = process.argv.slice(2);
const pages = JSON.parse(fs.readFileSync(path.join(root, 'folio-android/voices/eval/brown.json'), 'utf8')).map((p) => p.paragraphs);
const ctx = newContext();
ctx.singles = usesSingleQuotes(pages.flat());
const segs = pages.flatMap((p, i) => analyzePage(p, ctx).map((s) => ({ ...s, page: i + 1 })));
const { windows } = whoRequest(segs, ctx.cast, { singles: ctx.singles });
const { k, ...passage } = windows[0];
const r = spawnSync(bin, [model, threads], { input: `${JSON.stringify(passage)}\n`.repeat(3), encoding: 'utf8', maxBuffer: 1 << 28 });
const times = [...r.stderr.matchAll(/^(\d+) tokens in (\d+) ms/gm)].map((m) => [Number(m[1]), Number(m[2])]);
if (!times.length) throw new Error(r.stderr.slice(-2000));
console.log(`${threads} threads: ${times.map(([, ms]) => (ms / 1000).toFixed(1)).join(', ')} s for ${times[0][0]} word pieces (${passage.t.length} letters), ${(times.at(-1)[1] / (passage.t.length / 1000)).toFixed(0)} ms for 1000 letters; ${r.stderr.split('\n').filter((l) => /memory/i.test(l)).join(' ')}`);
