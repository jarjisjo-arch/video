// Builds the claude.ai-hosted version of Folio into a folder:
//   page.html        page content (claude.ai adds the doctype, head and body)
//   js/app.js        all app modules bundled into one file
//   vendor/pdfjs/…   PDF.js, its worker, character maps and fonts
//   samples/…        the sample guide
//
// Usage: npm i -D esbuild && node tools/build-artifact.mjs [outDir]

import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist-artifact'));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'js'), { recursive: true });

await build({
  entryPoints: [path.join(root, 'js/main.js')],
  bundle: true,
  format: 'esm',
  minify: true,
  target: ['es2020', 'safari14'],
  legalComments: 'eof',
  outfile: path.join(out, 'js/app.js'),
  logLevel: 'warning',
});

const copy = (rel) => fs.cpSync(path.join(root, rel), path.join(out, rel), { recursive: true });
for (const rel of [
  'vendor/pdfjs/pdf.min.js', 'vendor/pdfjs/pdf.worker.min.js', 'vendor/pdfjs/pdf_viewer.min.js', 'vendor/pdfjs/pdf_viewer.css',
  'vendor/pdfjs/images', 'vendor/pdfjs/cmaps', 'vendor/pdfjs/standard_fonts', 'samples/reading-with-folio.pdf',
]) copy(rel);

// The page: title, viewport promise, fonts, inlined styles, the splash, and the app.
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css/app.css'), 'utf8');
const fonts = html.match(/<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^>]*>/)[0];
const splash = html.match(/<div id="app">[\s\S]*?<\/div>\s*<\/div>/)[0];
const page = [
  '<title>Folio Reader</title>',
  '<meta name="claude:viewport-fit-sides" content="cover">',
  '<link rel="preconnect" href="https://fonts.googleapis.com">',
  '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
  fonts,
  `<style>\n${css}\n</style>`,
  splash,
  '<script type="module" src="js/app.js"></script>',
  '',
].join('\n');
fs.writeFileSync(path.join(out, 'page.html'), page);

const files = [];
const walk = (dir) => {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (f !== 'page.html') files.push(path.relative(out, p));
  }
};
walk(out);
fs.writeFileSync(path.join(out, 'files.json'), JSON.stringify(files, null, 1));
const size = files.reduce((s, f) => s + fs.statSync(path.join(out, f)).size, 0);
console.log(`Built ${out}: page.html + ${files.length} files, ${(size / 1048576).toFixed(1)} MB`);
