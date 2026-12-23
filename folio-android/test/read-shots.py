"""Takes the pictures out of a job's log: read-shots.py <log> <folder>"""
import base64
import os
import re
import sys

log, folder = sys.argv[1:3]
os.makedirs(folder, exist_ok=True)
parts = {}
for line in open(log, errors='replace'):
    m = re.search(r'SHOT (\S+) (\d+) (\S+)', line)
    if m:
        parts.setdefault(m[1], {})[int(m[2])] = m[3]
for name, p in parts.items():
    with open(os.path.join(folder, name + '.jpg'), 'wb') as f:
        f.write(base64.b64decode(''.join(p[i] for i in sorted(p))))
print(len(parts), 'pictures')
