// Checks extract.js against pages shaped like Instagram's and TikTok's. Needs node only.
import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert';
const js = fs.readFileSync(new URL('../app/src/main/assets/extract.js', import.meta.url), 'utf8').trim();
const run = (href, scripts, want, video) => JSON.parse(vm.runInNewContext(js + '(' + JSON.stringify(want) + ')', {
  location: { href, pathname: new URL(href).pathname },
  document: { querySelectorAll: () => scripts.map(([type, textContent]) => ({ type, textContent })), querySelector: () => video || null } }));
const media = (code, n) => ({ code, user: { username: 'u' + n }, caption: { text: 'cap' + n }, video_versions: [{ url: 'https://cdn/' + n, height: 1280 }] });
let r = run('https://www.instagram.com/reel/AAAAA1/', [['application/json', JSON.stringify({ a: [media('BBBBB2', 2), { x: media('AAAAA1', 1) }] })]], 'AAAAA1');
assert.equal(r.state, 'ok'); assert.equal(r.videos[0].url, 'https://cdn/1'); assert.equal(r.author, 'u1'); assert.equal(r.caption, 'cap1');
const inner = JSON.stringify({ context: { media: { shortcode: 'AAAAA1', video_url: 'https://cdn/e?a=1&b="2', owner: { username: 'me' }, edge_media_to_caption: { edges: [{ node: { text: 'hi' } }] } } } });
r = run('https://www.instagram.com/reel/AAAAA1/embed/captioned/', [['', 'x({"contextJSON":' + JSON.stringify(inner) + ',"z":1})']], 'AAAAA1');
assert.equal(r.videos[0].url, 'https://cdn/e?a=1&b="2'); assert.equal(r.caption, 'hi');
r = run('https://www.instagram.com/reel/AAAAA1/', [['application/json', JSON.stringify(media('BBBBB2', 2))]], 'AAAAA1'); assert.equal(r.state, 'wait'); // only a suggested one
assert.equal(run('https://www.instagram.com/accounts/login/?next=x', [], 'AAAAA1').state, 'login');
r = run('https://www.tiktok.com/@a/photo/7300000000000000009', [['application/json', JSON.stringify({ id: '7300000000000000009', video: { playAddr: '' }, imagePost: {} })]], ''); assert.equal(r.state, 'photo');
r = run('https://www.instagram.com/reel/AAAAA1/embed/captioned/', [['', 'x({"contextJSON":' + JSON.stringify('{"context":{"shortcode":"AAAAA1","copyright_blocked":true}}') + '})']], 'AAAAA1'); assert.equal(r.state, 'blocked');
r = run('https://www.tiktok.com/@a/video/7300000000000000009', [['application/json', JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 10204 } }, id: '7300000000000000009' })]], ''); assert.equal(r.state, 'gone');
console.log('extract.js ok');
