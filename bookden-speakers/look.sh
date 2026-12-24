#!/bin/bash
# What the speaker models on Hugging Face say about themselves: licence, files and sizes, model card.
for r in gasmichel/ModernBookNLP chakibmed/literary-speaker-attribution-ettin-150m raounassef/vesper-speaker-encoder zloezlo/modernbooknlp-gguf hmarchant/speaker-names-attr-ettin-150m; do
  echo "######## $r"
  curl -fsSL --retry 3 "https://huggingface.co/api/models/$r?blobs=true" > /tmp/m.json || { echo "not there"; continue; }
  python3 - <<'PY'
import json
m = json.load(open('/tmp/m.json'))
c = m.get('cardData') or {}
print('licence:', c.get('license'), '| base:', c.get('base_model'), '| data:', c.get('datasets'), '| gated:', m.get('gated'), '| changed:', m.get('lastModified'), '| downloads:', m.get('downloads'), '| tags:', [t for t in m.get('tags', []) if 'license' in t or 'dataset' in t])
for s in m.get('siblings', []): print('  ', s['rfilename'], s.get('size'))
PY
  echo "---- card"
  curl -fsSL --retry 3 "https://huggingface.co/$r/raw/main/README.md" | head -c 14000
  echo
done
