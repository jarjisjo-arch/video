"""Writes manifest.json, the list of downloads behind Bookden's natural voice that the app reads from the bookden-voices
release: each pack's address, size, SHA-256 and version (packs.json).
Usage: manifest.py <repo owner/name> <out dir> <published manifest.json> <pack>=<its file> ...
A pack without a file is on the release already and stays as it is. Prints the files to upload: each pack whose SHA-256
differs from the one already published, and manifest.json."""
import hashlib
import json
import os
import shutil
import sys

repo, out_dir, published_file = sys.argv[1:4]
made = dict(x.split('=', 1) for x in sys.argv[4:])
try:
    published = json.load(open(published_file)).get('packs', {})
except (OSError, ValueError):
    published = {}
cfg = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'packs.json')))
base = f'https://github.com/{repo}/releases/download/bookden-voices/'
os.makedirs(out_dir, exist_ok=True)


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


packs = {}
upload = []
for name, c in cfg.items():
    if name in ('comment', 'older'):
        continue
    if name not in made:
        if published.get(name, {}).get('version') != c['version']:
            sys.exit(f'{name} {c["version"]} is neither made nor on the release')
        packs[name] = {**published[name], 'license': c['license']}
        continue
    path = made[name]
    entry = {'url': base + c['file'], 'bytes': os.path.getsize(path), 'sha256': sha256(path), 'version': c['version'], 'kind': c['kind']}
    if 'installs' in c:
        entry['file'] = c['installs']
    if 'installed' in c:
        entry['installed'] = c['installed']
    packs[name] = {**entry, 'license': c['license']}
    old = published.get(name, {})
    if (old.get('sha256'), old.get('url')) != (entry['sha256'], entry['url']):
        shutil.copy(path, os.path.join(out_dir, c['file']))
        upload.append(c['file'])
for name, entry in cfg['older'].items():
    packs[name] = {**entry, 'url': base + entry['url']}
with open(os.path.join(out_dir, 'manifest.json'), 'w') as f:
    json.dump({'version': 1, 'packs': packs}, f, indent=1)
print('\n'.join(upload + ['manifest.json']))
