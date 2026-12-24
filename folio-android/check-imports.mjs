// Every name that one of the app's files takes from another must be there: the page loads all of them at once, so a single
// one that is missing leaves an app that doesn't open. node check-imports.mjs <folder with the app's js>
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2]);
const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.join(root, f));
const read = new Map();
const text = (f) => { if (!read.has(f)) read.set(f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '') : null); return read.get(f); };
const names = (list) => list.split(',').map((x) => x.trim()).filter(Boolean);

function gives(f, seen = new Set()) {
  const out = new Set();
  const s = text(f);
  if (s == null || seen.has(f)) return out;
  seen.add(f);
  for (const m of s.matchAll(/export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([\w$]+)/g)) out.add(m[1]);
  for (const m of s.matchAll(/export\s*\{([^}]*)\}/g)) for (const n of names(m[1])) out.add(n.split(/\s+as\s+/).pop());
  for (const m of s.matchAll(/export\s*\*\s*from\s*['"]([^'"]+)['"]/g)) for (const n of gives(path.resolve(path.dirname(f), m[1]), seen)) out.add(n);
  if (/export\s+default/.test(s)) out.add('default');
  return out;
}

const bad = [];
let checked = 0;
for (const f of files) {
  const wants = [
    ...[...text(f).matchAll(/(?:import|export)\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)].map((m) => [names(m[1]).map((n) => n.split(/\s+as\s+/)[0]), m[2]]),
    ...[...text(f).matchAll(/\{([^}]*)\}\s*=\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => [names(m[1]).map((n) => n.split(':')[0].trim()), m[2]]),
    ...[...text(f).matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => [[], m[1]]),
  ];
  for (const [list, from] of wants) {
    if (!from.startsWith('.')) continue;
    const to = path.resolve(path.dirname(f), from);
    if (text(to) == null) { bad.push(`${path.relative(root, f)}: there is no ${from}`); continue; }
    const there = gives(to);
    for (const n of list) { checked++; if (!there.has(n)) bad.push(`${path.relative(root, f)}: ${from} has no ${n}`); }
  }
}
console.log(`${files.length} files, ${checked} names taken from another`);
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
