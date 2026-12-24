"""Puts the last layers of the AI that works out who speaks behind its GGUF file, so the app downloads one file.
Usage: pack.py <model.gguf> <head.f32> <out.gguf>
head.f32 (convert.py): the numbers of W (2h x 4h), b (2h), w2 (2h) and b2, 32 bits each. They are written as half precision
numbers, then h and their size in bytes (uint32) and "BOOKDEN1": see load_head in native/who/who-core.cpp."""
import array
import shutil
import struct
import sys

gguf, head, out = sys.argv[1:4]
f = array.array('f')
with open(head, 'rb') as x:
    f.frombytes(x.read())
h = 1
while (2 * h) * (4 * h) + 4 * h + 1 < len(f):
    h += 1
assert (2 * h) * (4 * h) + 4 * h + 1 == len(f), f'{len(f)} numbers: not a head'
shutil.copyfile(gguf, out)
with open(out, 'ab') as x:
    for i in range(0, len(f), 1 << 16):
        part = f[i:i + (1 << 16)]
        x.write(struct.pack(f'<{len(part)}e', *part))
    x.write(struct.pack('<II', h, len(f) * 2) + b'BOOKDEN1')
print(out, h, len(f))
