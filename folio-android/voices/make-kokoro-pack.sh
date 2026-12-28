#!/bin/bash
# Makes the English natural-voice pack that Bookden downloads when a reader turns the natural voice on:
# Kokoro v1.0 (an open-source voice model, Apache 2.0), quantized to int8, as sherpa-onnx packages it,
# with only what English needs: the model, its 54 voices, the US and UK word lists and espeak-ng's
# English pronunciation rules (for words the lists don't have, such as names).
# Usage: make-kokoro-pack.sh <out.zip>
set -euo pipefail
OUT=$(realpath -m "${1:?usage: make-kokoro-pack.sh <out.zip>}")
MODEL=kokoro-int8-multi-lang-v1_0
FILES=b4fc0c4ba0617e07c8952d7f066ff2993b326a98712ecc6e9bf6b6719248f572
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 -o "$work/model.tar.bz2" "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$MODEL.tar.bz2"
tar xjf "$work/model.tar.bz2" -C "$work"
src="$work/$MODEL"
pack="$work/kokoro-en"
mkdir -p "$pack/espeak-ng-data"
cp "$src"/{model.int8.onnx,voices.bin,tokens.txt,lexicon-us-en.txt,lexicon-gb-en.txt,LICENSE} "$pack/"
for f in en_dict phondata phondata-manifest phonindex phontab intonations; do cp "$src/espeak-ng-data/$f" "$pack/espeak-ng-data/"; done
cp -r "$src/espeak-ng-data/lang" "$src/espeak-ng-data/voices" "$pack/espeak-ng-data/"
# exactly the files Bookden was tried with: their makers put others in their place at times, under the same name. When that
# has happened, listen to the new ones and try them on the test phones, then change this sum (and the version in packs.json)
got=$(cd "$work" && find kokoro-en -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
if [ "$got" != "$FILES" ]; then echo "The voice's files aren't the ones that were tried: $got" >&2; exit 1; fi
rm -f "$OUT"
# the same bytes every time (fixed dates, a fixed order), so the published pack only changes when its files do
find "$pack" -exec touch -h -d '2025-01-01 00:00:00 UTC' {} +
(cd "$work" && find kokoro-en -print | LC_ALL=C sort | zip -q -X -D -@ "$OUT")
ls -l "$OUT"
sha256sum "$OUT"
