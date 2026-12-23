"""Lets the voice library (sherpa-onnx) run on a newer ONNX Runtime than the one it was built with.

The library asks for one function, OrtGetApiBase, by name and by the version of ONNX Runtime it was linked to
("VERS_1.24.3"). A newer runtime offers the same function under its own version, and keeps every older interface
working behind it, so all there is to change is the version's name in the library's list of what it needs, and the
checksum of that name. Usage: rebind-ort.py <library.so> <libonnxruntime.so>"""
import re
import struct
import sys


def elf_hash(name):
    h = 0
    for c in name:
        h = (h << 4) + c
        g = h & 0xF0000000
        if g:
            h ^= g >> 24
        h &= ~g & 0xFFFFFFFF
    return h


lib, runtime = sys.argv[1:3]
data = bytearray(open(lib, 'rb').read())
want = sorted(set(re.findall(rb'VERS_1\.\d+\.\d+', bytes(data))))
have = sorted(set(re.findall(rb'VERS_1\.\d+\.\d+', open(runtime, 'rb').read())))
assert len(want) == 1 and len(have) == 1, f'expected one version each: {want} {have}'
old, new = want[0], have[0]
if old == new:
    print(f'{lib}: already asks for {new.decode()}')
    sys.exit()
assert len(old) == len(new), 'the version names differ in length'

# the section listing the versions a library needs (.gnu.version_r), and the strings it points into
u16, u32, u64 = (lambda o, f=f: struct.unpack_from(f, data, o)[0] for f in ('<H', '<I', '<Q'))
assert data[:5] == b'\x7fELF\x02', 'not a 64-bit library'
table, size, count = u64(0x28), u16(0x3A), u16(0x3C)
sections = [table + i * size for i in range(count)]
need = next(o for o in sections if u32(o + 4) == 0x6FFFFFFE)
entry, strings = u64(need + 0x18), u64(sections[u32(need + 0x28)] + 0x18)
done = 0
for _ in range(u32(need + 0x2C)):
    aux = entry + u32(entry + 8)
    for _ in range(u16(entry + 2)):
        name = strings + u32(aux + 8)
        if data[name:name + len(old) + 1] == old + b'\0':
            assert u32(aux) == elf_hash(old), 'the checksum is not the name\'s'
            struct.pack_into('<I', data, aux, elf_hash(new))
            data[name:name + len(old)] = new
            done += 1
        aux += u32(aux + 12)
    entry += u32(entry + 12)
assert done == 1, f'the version was found {done} times'
open(lib, 'wb').write(data)
print(f'{lib}: {old.decode()} -> {new.decode()}')
