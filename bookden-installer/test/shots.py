import base64, glob, io, os
from PIL import Image
for p in sorted(glob.glob('shots/*.png')):
    try: im = Image.open(p).convert('RGB')
    except Exception as e: print('no picture', p, e); continue
    im.thumbnail((420, 920)); b = io.BytesIO(); im.save(b, 'JPEG', quality=60); s = base64.b64encode(b.getvalue()).decode(); n = os.path.basename(p)[:-4]
    for i in range(0, len(s), 3000): print(f'SHOT {n} {i // 3000} {s[i:i + 3000]}')
