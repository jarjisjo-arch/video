#!/usr/bin/env bash
# Copies the Bookden web app into www/ for Capacitor to bundle into the Android app, with the
# on-device text recognizer (Tesseract) and its Arabic and English data, so pages can be read
# from their pictures offline. Run `npm ci` first: those come from node_modules.
# The service worker, web manifest and build tools stay out: the app has its files already.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf www && mkdir -p www
cp -r ../folio/index.html ../folio/css ../folio/js ../folio/vendor ../folio/icons ../folio/samples www/

T=www/vendor/tesseract
rm -rf "$T" && mkdir -p "$T/lang"
cp node_modules/tesseract.js/dist/tesseract.min.js node_modules/tesseract.js/dist/worker.min.js "$T/"
# WebAssembly SIMD build only: Android's WebView has had SIMD since 2021 (others use the CDN)
cp node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js "$T/"
# Unzipped: Android's packaging unzips any .gz asset and drops the extension, so the app
# couldn't find them by their .gz names (files.json tells the app with "gzip": false).
for l in ara eng; do gunzip -c "node_modules/@tesseract.js-data/$l/4.0.0_best_int/$l.traineddata.gz" > "$T/lang/$l.traineddata"; done
cp node_modules/tesseract.js/LICENSE.md "$T/LICENSE-tesseract.js.md"
cp node_modules/tesseract.js-core/LICENSE "$T/LICENSE-tesseract-core"
cat > "$T/files.json" <<'JSON'
{
  "core": ["tesseract-core-simd-lstm.wasm.js"],
  "langs": ["ara", "eng"],
  "gzip": false
}
JSON
