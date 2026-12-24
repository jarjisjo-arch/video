"""The AI that works out who says each line of a novel, for llama.cpp: ModernBookNLP's quotation attribution model by Gaspard
Michel (MIT), built on ModernBERT-large (Apache 2.0). Writes the encoder as a folder that convert_hf_to_gguf.py reads,
and its last layers as plain numbers, with their batch norm folded into the first one:
score(speech, place) = w2 . gelu(W [speech; place] + b) + b2, the vectors being those of a span's first and last token.
Usage: convert.py <ModernBERT_T2000.safetensors> <folder with ModernBERT-large's config and tokenizer> <out folder>"""
import json
import os
import shutil
import sys

import numpy as np
from safetensors.torch import load_file, save_file

src, base, out = sys.argv[1:4]
os.makedirs(out + '/hf', exist_ok=True)
sd = load_file(src)
save_file({k[5:]: v.contiguous().float() for k, v in sd.items() if k.startswith('bert.')}, out + '/hf/model.safetensors', metadata={'format': 'pt'})
cfg = json.load(open(base + '/config.json'))
cfg['architectures'] = ['ModernBertModel']
json.dump(cfg, open(out + '/hf/config.json', 'w'), indent=1)
for f in ('tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json'):
    shutil.copy(f'{base}/{f}', out + '/hf/' + f)

n = {k: v.double().numpy() for k, v in sd.items() if k.startswith('proj.')}
s = n['proj.1.weight'] / np.sqrt(n['proj.1.running_var'] + 1e-5)
t = n['proj.1.bias'] - n['proj.1.running_mean'] * s
head = (n['proj.0.weight'] * s[:, None], n['proj.0.bias'] * s + t, n['proj.3.weight'][0], n['proj.3.bias'])
with open(out + '/head.f32', 'wb') as f:
    for x in head:
        f.write(x.astype('<f4').tobytes())
