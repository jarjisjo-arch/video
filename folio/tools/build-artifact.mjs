// Builds the claude.ai-hosted version of Folio into a folder:
//   page.html        page content (claude.ai adds the doctype, head and body)
//   js/app.js        all app modules bundled into one file
//   samples/…        the sample guide
//   vendor/tesseract the text recognizer (Arabic and English), if vendor/tesseract exists
// PDF.js itself is loaded from jsDelivr (pinned to the vendored version),
// one of the script hosts claude.ai allows.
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
  define: { __FOLIO_PDFJS_CDN__: 'true' },
  outfile: path.join(out, 'js/app.js'),
  logLevel: 'warning',
});

const copy = (rel) => fs.cpSync(path.join(root, rel), path.join(out, rel), { recursive: true });
copy('samples/reading-with-folio.pdf');

// The text recognizer with Arabic and English, when vendor/tesseract is there (made by
// folio-android/copy-web.sh). claude.ai pages can't download data from other sites.
const tess = path.join(root, 'vendor/tesseract');
if (fs.existsSync(path.join(tess, 'tesseract-core-simd-lstm.wasm.js'))) {
  const keep = ['tesseract.min.js', 'worker.min.js', 'tesseract-core-simd-lstm.wasm.js', 'LICENSE-tesseract.js.md', 'LICENSE-tesseract-core'];
  for (const f of keep) copy(`vendor/tesseract/${f}`);
  // zipped (lang/ara.traineddata.gz), or unzipped as copy-web.sh leaves them
  const gzip = fs.existsSync(path.join(tess, 'lang/ara.traineddata.gz'));
  const ext = gzip ? '.traineddata.gz' : '.traineddata';
  const langs = ['ara', 'eng'].filter((l) => fs.existsSync(path.join(tess, `lang/${l}${ext}`)));
  for (const l of langs) copy(`vendor/tesseract/lang/${l}${ext}`);
  fs.writeFileSync(path.join(out, 'vendor/tesseract/files.json'), JSON.stringify({ core: ['tesseract-core-simd-lstm.wasm.js'], langs, gzip }));
} else {
  console.warn('vendor/tesseract is missing: reading pages from pictures will download the recognizer from a CDN');
}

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
