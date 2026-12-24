// Whether the app cuts what people say out of a book's text as it should: what it takes for narration, the narrator reads,
// and the AI is never asked who says it. In the sentences below, what is said stands in [brackets].
//   node speech.mjs [<folder with the app's js>]
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { splitParts } = await import(path.join(path.resolve(process.argv[2] || path.join(here, '../../folio/js')), 'reader/speakers.js'));

const DOUBLE = [
  '[“Get up,”] she called to him. [“It’s past nine.”]',
  '[“I am doing...”] Raskolnikov began sullenly and reluctantly.',
  '[“My dear Rodya,”] wrote his mother—[“it’s two months since I last had a talk with you, in the Svidrigrailovs’ house.]',
  'He said that [“words are not deeds,”] and that, of course, is perfectly true.',
  '[“He told me, ‘Come in,’ and I came,”] said Alice.',
];
const SINGLE = [ // ‘…’, as British editions have it: the closing mark is also the apostrophe
  '[‘Get up, why are you asleep?’] she called to him. [‘It’s past nine, don’t you know?’]',
  '[‘Yes’], he said. [‘I will’].',
  '[‘I should have liked to see the servants’ hall before we went,’] said Fanny. [‘It is a pity.’]',
  '[‘My dear Rodya,’] wrote his mother—[‘it’s two months since I last had a talk with you, and what I had to put up with in the Svidrigrailovs’ house, when you wrote that, I could not tell you.]',
  '[‘Give ’em up, an’ go home wi’ me,’] said the weaver. [‘’Tis late.’]',
  '[‘I’m goin’ to the boys’ room, th’ old one,’] said Tom, and laughed.',
  'They called him the [‘duke’] and laughed. [‘Well, duke,’] said Mary, [‘come in.’]',
  '[‘He told me, “Come in,” and I came,’] said Alice.',
  '[‘Not I!’] he replied. [‘We quarrelled last March—just before he went mad, you know—’] (pointing with his tea spoon at the March Hare,) [‘—it was at the great concert.’]',
];

let bad = 0;
for (const [singles, list] of [[false, DOUBLE], [true, SINGLE]]) {
  for (const marked of list) {
    const text = marked.replace(/[[\]]/g, '');
    const want = [...marked.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);
    const got = splitParts(text, { singles }).parts.filter((p) => p.kind === 'q').map((p) => p.text);
    const same = want.length === got.length && want.every((w, i) => w === got[i]);
    if (!same) { bad++; console.error(`${text}\n  should be: ${want.join(' | ')}\n  is:        ${got.join(' | ')}`); }
  }
}
console.log(`${DOUBLE.length + SINGLE.length} sentences, ${bad} cut wrongly`);
if (bad) process.exit(1);
