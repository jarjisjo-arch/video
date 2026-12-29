"""A stand-in for TikTok on the test computer: a page with the video in question and a suggested one,
and a video file that only opens with the page's cookie and address, as TikTok's do."""
import json, os, sys, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
MP4, BIG = (open(p, 'rb').read() for p in sys.argv[1:3])
ID, OTHER, LONG = '7300000000000000001', '7300000000000000002', '7300000000000000003'
def item(i, path):
    u = f'http://10.0.2.2:8000/{path}'
    return {'id': i, 'desc': 'Test caption: "quotes" / slash 🎮', 'author': {'uniqueId': 'tester'},
            'video': {'id': i, 'height': 1024, 'playAddr': u, 'bitrateInfo': [
                {'CodecType': 'h264', 'PlayAddr': {'DataSize': 14847923, 'Height': 1280, 'UrlList': ['http://10.0.2.2:8000/too-big']}},
                {'CodecType': 'h265_hvc1', 'PlayAddr': {'DataSize': 100, 'Height': 1024, 'UrlList': ['http://10.0.2.2:8000/wrong-codec']}},
                {'CodecType': 'h264', 'PlayAddr': {'DataSize': len(MP4), 'Height': 1024, 'UrlList': [u]}}]}}
os.makedirs('drive', exist_ok=True)
files, log, failed = {}, [], []  # the stand-in Drive
class H(BaseHTTPRequestHandler):
    def reply(self, code, body, **headers):
        body = json.dumps(body).encode(); self.send_response(code); self.send_header('Content-Type', 'application/json')
        for k, v in headers.items(): self.send_header(k, v)
        self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
    def body(self): return self.rfile.read(int(self.headers['Content-Length']))
    def path_of(self, i): return (self.path_of(files[i]['parents'][0]) + '/' if files[i].get('parents') else '') + files[i]['name']
    def do_POST(self):
        i = 'id%d' % len(files); files[i] = json.loads(self.body())
        self.reply(200, {'id': i}, Location='http://10.0.2.2:8000/put/' + i)
    def do_PUT(self):
        i = self.path.split('/')[-1]; data = self.body(); p = 'drive/' + self.path_of(i)
        if '.part02' in p and not failed: failed.append(1); return self.reply(500, {})  # the connection fails once
        assert not os.path.exists(p), 'sent twice: ' + p
        os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'wb').write(data); self.reply(200, {'id': i})
    def do_GET(self):
        if self.path.startswith('/drive/'):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)['q'][0]
            hit = [i for i, f in files.items() if f['mimeType'].endswith('folder') and "name='" + f['name'] + "'" in q
                   and all("'" + x + "' in parents" in q for x in f.get('parents', []))]
            return self.reply(200, {'files': [{'id': i} for i in hit[:1]]})
        ok = 'tt_chain_token=abc' in self.headers.get('Cookie', '') and any(i in self.headers.get('Referer', '') for i in (ID, LONG))
        if self.path.startswith('/short'):
            self.send_response(302); self.send_header('Location', f'/@tester/video/{ID}?_r=1'); self.end_headers(); return
        if self.path.startswith('/@tester/video/' + LONG): # only has a version over the limit
            u = 'http://10.0.2.2:8000/big.mp4'
            v = {'id': LONG, 'desc': 'Long one', 'author': {'uniqueId': 'tester'}, 'video': {'id': LONG, 'height': 1280, 'playAddr': u,
                 'bitrateInfo': [{'CodecType': 'h264', 'PlayAddr': {'DataSize': len(BIG), 'Height': 1280, 'UrlList': [u]}}]}}
            body = ('<!doctype html><script type="application/json">' + json.dumps(v) + '</script>').encode()
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Set-Cookie', 'tt_chain_token=abc; Path=/; HttpOnly')
        elif self.path.startswith('/@tester'):
            data = {'__DEFAULT_SCOPE__': {'related': [{'id': OTHER, 'video': item(OTHER, 'other.mp4')['video']}],
                    'webapp.video-detail': {'itemInfo': {'itemStruct': item(ID, 'video.mp4')}}}}
            body = ('<!doctype html><title>t</title><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">'
                    + json.dumps(data) + '</script>').encode()
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Set-Cookie', 'tt_chain_token=abc; Path=/; HttpOnly')
        elif self.path == '/video.mp4' and ok:
            body = MP4; self.send_response(200); self.send_header('Content-Type', 'video/mp4')
        elif self.path == '/big.mp4' and ok:
            body = BIG; self.send_response(200); self.send_header('Content-Type', 'video/mp4')
        else:
            body = b'no'; self.send_response(403)
        self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
ThreadingHTTPServer(('0.0.0.0', 8000), H).serve_forever()
