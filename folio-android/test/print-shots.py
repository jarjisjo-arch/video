"""Prints the pictures of the emulated phone into the log, small, as lines of base64 (read-shots.py puts them back)."""
import base64
import glob
import io
import os
from PIL import Image

for p in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out', '*.png'))):
    try:
        im = Image.open(p).convert('RGB')
    except Exception as e:
        print('no picture', p, e)
        continue
    im.thumbnail((400, 900))
    b = io.BytesIO()
    im.save(b, 'JPEG', quality=62)
    s = base64.b64encode(b.getvalue()).decode()
    name = os.path.basename(p)[:-4]
    for i in range(0, len(s), 3000):
        print(f'SHOT {name} {i // 3000} {s[i:i + 3000]}')
    print(f'SHOT {name} end')
