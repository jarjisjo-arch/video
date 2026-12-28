"""A stand-in for TikTok on the test computer: a page with the video in question and a suggested one,
and a video file that only opens with the page's cookie and address, as TikTok's do."""
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
MP4 = open(sys.argv[1], 'rb').read()
ID, OTHER = '7300000000000000001', '7300000000000000002'
def item(i, path):
    u = f'http://10.0.2.2:8000/{path}'
    return {'id': i, 'desc': 'Test caption: "quotes" / slash 🎮', 'author': {'uniqueId': 'tester'},
            'video': {'id': i, 'height': 1024, 'playAddr': u, 'bitrateInfo': [
                {'CodecType': 'h265_hvc1', 'PlayAddr': {'DataSize': 100, 'Height': 1024, 'UrlList': ['http://10.0.2.2:8000/wrong-codec']}},
                {'CodecType': 'h264', 'PlayAddr': {'DataSize': len(MP4), 'Height': 1024, 'UrlList': [u]}}]}}
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        ok = 'tt_chain_token=abc' in self.headers.get('Cookie', '') and ID in self.headers.get('Referer', '')
        if self.path.startswith('/short'):
            self.send_response(302); self.send_header('Location', f'/@tester/video/{ID}?_r=1'); self.end_headers(); return
        if self.path.startswith('/@tester'):
            data = {'__DEFAULT_SCOPE__': {'related': [{'id': OTHER, 'video': item(OTHER, 'other.mp4')['video']}],
                    'webapp.video-detail': {'itemInfo': {'itemStruct': item(ID, 'video.mp4')}}}}
            body = ('<!doctype html><title>t</title><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">'
                    + json.dumps(data) + '</script>').encode()
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Set-Cookie', 'tt_chain_token=abc; Path=/; HttpOnly')
        elif self.path == '/video.mp4' and ok:
            body = MP4; self.send_response(200); self.send_header('Content-Type', 'video/mp4')
        else:
            body = b'no'; self.send_response(403)
        self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
ThreadingHTTPServer(('0.0.0.0', 8000), H).serve_forever()
