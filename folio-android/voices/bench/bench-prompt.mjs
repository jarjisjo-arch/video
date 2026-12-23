// Writes the request Bookden makes for one page of the speaker test, to time a model with.
// node bench-prompt.mjs <out prompt> <out grammar> [book] [page]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { analyzePage, newContext, usesSingleQuotes } = await import(path.join(root, 'folio/js/reader/speakers.js'));
const { buildRequest } = await import(path.join(root, 'folio/js/reader/speakers-llm.js'));
const [outPrompt, outGrammar, book = 'brown', want = '2'] = process.argv.slice(2);
const pages = JSON.parse(fs.readFileSync(path.join(root, `folio-android/voices/eval/${book}.json`), 'utf8'));
const ctx = newContext();
ctx.singles = usesSingleQuotes(pages.flatMap((p) => p.paragraphs));
let tail = [];
for (const pg of pages) {
  const segs = analyzePage(pg.paragraphs, ctx);
  if (String(pg.page) === want) {
    const req = buildRequest([...tail, ...segs], ctx.cast, { model: 'qwen3', askFrom: tail.length });
    fs.writeFileSync(outPrompt, req.prompt);
    fs.writeFileSync(outGrammar, req.grammar);
    console.log(`${book} page ${want}: ${req.ask.length} lines asked, ${req.prompt.length} characters`);
  }
  tail = segs.slice(-6);
}
