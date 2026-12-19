"""Writes manifest.json, the list of downloads behind Bookden's natural voice that the app reads from the
bookden-voices release: each pack's address, size, SHA-256 and version.
Usage: manifest.py <repo owner/name> <kokoro zip> <models dir> <out dir> [published manifest.json]
Prints the files to upload: each pack whose SHA-256 differs from the one already published, and manifest.json."""
import hashlib
import json
import os
import shutil
import sys

repo, kokoro_zip, models_dir, out_dir = sys.argv[1:5]
published = {}
if len(sys.argv) > 5 and os.path.exists(sys.argv[5]):
    try:
        published = json.load(open(sys.argv[5])).get('packs', {})
    except ValueError:
        published = {}
cfg = json.load(open(os.path.join(os.path.dirname(__file__), 'packs.json')))
base = f'https://github.com/{repo}/releases/download/bookden-voices/'
os.makedirs(out_dir, exist_ok=True)


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


packs = {}
files = []
if 'kokoro-en' in cfg['publish']:
    name = 'kokoro-en-v1.zip'
    shutil.copy(kokoro_zip, os.path.join(out_dir, name))
    packs['kokoro-en'] = {
        'url': base + name, 'bytes': os.path.getsize(kokoro_zip), 'sha256': sha256(kokoro_zip),
        'version': 'kokoro-v1.0-int8-en', 'kind': 'zip', 'installed': 157_000_000,
        'license': 'Kokoro-82M (Apache-2.0), packaged by sherpa-onnx (Apache-2.0); espeak-ng data (GPL-3.0)',
    }
    files.append(name)
if 'speakers' in cfg['publish']:
    m = cfg['models'][cfg['speakers']]
    src = os.path.join(models_dir, m['file'])
    shutil.copy(src, os.path.join(out_dir, m['file']))
    packs['speakers'] = {
        'url': base + m['file'], 'bytes': os.path.getsize(src), 'sha256': sha256(src), 'version': cfg['speakers'],
        'kind': 'file', 'file': 'model.gguf', 'family': m['family'], 'license': 'Qwen (Apache-2.0)',
    }
    files.append(m['file'])
# a pack already on the release with the same contents isn't uploaded again
for pack, entry in packs.items():
    old = published.get(pack)
    if old and old.get('sha256') == entry['sha256'] and old.get('url') == entry['url']:
        files.remove(entry['url'].rsplit('/', 1)[1])
json.dump({'version': 1, 'packs': packs}, open(os.path.join(out_dir, 'manifest.json'), 'w'), indent=1)
files.append('manifest.json')
print('\n'.join(files))
