#!/bin/bash
# Makes the download with the AI that works out who says each line of a book: ModernBookNLP's model for telling who
# speaks in a novel (see "who" in packs.json), with 8 bits for each of its numbers. That halves it, and on chapters with
# known answers it does as well as the original.
# Usage: make-who-pack.sh <llama.cpp source> <who-quant> <out.gguf>   (needs Python with torch, transformers and safetensors)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
LLAMA=$(realpath "${1:?usage: make-who-pack.sh <llama.cpp source> <who-quant> <out.gguf>}")
QUANT=$(realpath "$2")
OUT=$(realpath -m "$3")
field() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["who"][sys.argv[2]])' "$here/packs.json" "$1"; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/base"
curl -fsSL --retry 3 -o "$work/m.safetensors" "$(field source)"
echo "$(field sha256)  $work/m.safetensors" | sha256sum -c -
for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json; do
  curl -fsSL --retry 3 -o "$work/base/$f" "$(field base)/$f"
done
python3 "$here/who/convert.py" "$work/m.safetensors" "$work/base" "$work"
rm "$work/m.safetensors"
python3 "$LLAMA/convert_hf_to_gguf.py" "$work/hf" --outtype f16 --outfile "$work/f16.gguf" 2>&1 | tail -3
"$QUANT" "$work/f16.gguf" "$work/q8.gguf" q8_0 2>&1 | tail -3
python3 "$here/who/pack.py" "$work/q8.gguf" "$work/head.f32" "$OUT"
ls -l "$OUT"
sha256sum "$OUT"
