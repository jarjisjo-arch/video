"""ModernBookNLP's quote attribution model (Gaspard Michel, MIT; ModernBERT-large, Apache-2.0) for llama.cpp:
the encoder as a model folder that convert_hf_to_gguf.py reads, and the scoring head as plain numbers, with its
batch norm folded into the first layer: score(quote, mention) = w2 . gelu(W [q; m] + b) + b2, where q and m are
the vectors of a span's first and last token.
Usage: convert.py <ModernBERT_T2000.safetensors> <ModernBERT-large folder> <out folder>"""
import json
import os
import shutil
import sys

import numpy as np
import torch
from safetensors.torch import load_file, save_file

src, base, out = sys.argv[1:4]
os.makedirs(out + '/hf', exist_ok=True)
sd = load_file(src)
for k, v in sd.items():
    if not k.startswith('bert.layers.') or k.startswith('bert.layers.0.'):
        print(k, tuple(v.shape), v.dtype)
enc = {k[5:]: v.contiguous().float() for k, v in sd.items() if k.startswith('bert.')}
save_file(enc, out + '/hf/model.safetensors', metadata={'format': 'pt'})
cfg = json.load(open(base + '/config.json'))
cfg['architectures'] = ['ModernBertModel']
json.dump(cfg, open(out + '/hf/config.json', 'w'), indent=1)
print({k: cfg[k] for k in cfg if k not in ('id2label', 'label2id')})
for f in ('tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json'):
    shutil.copy(f'{base}/{f}', out + '/hf/' + f)
W, b = sd['proj.0.weight'].double(), sd['proj.0.bias'].double()
s = sd['proj.1.weight'].double() / torch.sqrt(sd['proj.1.running_var'].double() + 1e-5)
t = sd['proj.1.bias'].double() - sd['proj.1.running_mean'].double() * s
W, b = W * s[:, None], b * s + t
w2, b2 = sd['proj.3.weight'].double()[0], sd['proj.3.bias'].double()
print('head', tuple(W.shape), 'largest weight', W.abs().max().item(), 'b2', b2.item())
with open(out + '/head.f32', 'wb') as f:
    for x in (W, b, w2, b2):
        f.write(x.float().numpy().astype('<f4').tobytes())

# what the original gives for a short text, to check the converted model against
from transformers import AutoTokenizer, ModernBertModel  # noqa: E402

tok = AutoTokenizer.from_pretrained(out + '/hf')
m = ModernBertModel.from_pretrained(out + '/hf', attn_implementation='eager').eval()
text = open(os.path.dirname(os.path.abspath(__file__)) + '/check.txt').read()
e = tok(text, return_offsets_mapping=True, return_tensors='pt')
off = e.pop('offset_mapping')[0].tolist()
with torch.no_grad():
    H = m(**e).last_hidden_state[0].double()
import re  # noqa: E402
quotes = [(x.start(), x.end()) for x in re.finditer(r'" .*? "', text)]
names = [(x.start(), x.end()) for x in re.finditer(r'Marilla|Anne|Matthew|she|he|Mrs \. Rachel', text)]


def span(a, z):
    p = [i for i, (x, y) in enumerate(off) if y > x and x < z and y > a]
    return torch.cat((H[min(p)], H[max(p)]))


Q, M = [span(*q) for q in quotes], [span(*n) for n in names]
S = [[float(w2 @ torch.nn.functional.gelu(W @ torch.cat((q, k)) + b) + b2) for k in M] for q in Q]
json.dump({'ids': e['input_ids'][0].tolist(), 'offsets': off, 'quotes': quotes, 'names': names, 'scores': S,
           'first': H[1][:8].tolist(), 'last': H[-2][:8].tolist()}, open(out + '/check.json', 'w'))
for q, row in zip(quotes, S):
    k = int(np.argmax(row))
    print(repr(text[q[0]:q[1]][:60]), '->', text[names[k][0]:names[k][1]], round(row[k], 2), 'at', names[k][0])
