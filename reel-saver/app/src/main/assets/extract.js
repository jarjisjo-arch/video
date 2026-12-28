// Runs in the opened TikTok or Instagram page and returns, as JSON text, the video that page is about:
// { state: 'ok' | 'wait' | 'login' | 'photo' | 'gone' | 'blocked', author, caption, videos: [{ url, size, h, codec }] }
// Only the video whose id is in the link counts, never a suggested one next to it.
(function (want) {
  var out = { state: 'wait', author: '', caption: '', videos: [] };
  var here = location.href;
  var m = here.match(/\/(?:video|photo)\/(\d+)/);
  var id = want || (m && m[1]) || '';
  function add(url, size, h, codec) {
    if (typeof url === 'string' && /^https?:/.test(url)) out.videos.push({ url: url, size: +size || 0, h: +h || 0, codec: String(codec || '') });
  }
  function tiktok(o) {
    var v = o.video;
    out.author = (o.author && (o.author.uniqueId || o.author)) || '';
    out.caption = o.desc || '';
    (v.bitrateInfo || []).forEach(function (b) {
      var p = b.PlayAddr || {};
      (p.UrlList || []).forEach(function (u) { add(u, p.DataSize, p.Height, b.CodecType); });
    });
    add(typeof v.playAddr === 'string' ? v.playAddr : '', v.size, v.height, v.codecType || 'h264');
    if (!out.videos.length && o.imagePost) out.state = 'photo';
  }
  function instagram(o) {
    var u = o.user || o.owner || {};
    out.author = u.username || '';
    var c = o.caption;
    var e = o.edge_media_to_caption && o.edge_media_to_caption.edges && o.edge_media_to_caption.edges[0];
    out.caption = (c && c.text) || (typeof c === 'string' ? c : '') || (e && e.node && e.node.text) || '';
    (o.video_versions || []).forEach(function (v) { add(v.url, 0, v.height, 'h264'); });
    if (o.video_url) add(o.video_url, 0, 0, 'h264');
    if (!out.videos.length) (o.carousel_media || []).some(function (x) { (x.video_versions || []).forEach(function (v) { add(v.url, 0, v.height, 'h264'); }); return out.videos.length; });
  }
  function walk(o, depth) {
    if (!o || typeof o !== 'object' || depth > 60 || out.videos.length) return;
    if (o['webapp.video-detail'] && o['webapp.video-detail'].statusCode > 0) out.state = 'gone'; // TikTok: private or deleted
    if (id && String(o.id) === id && o.video && typeof o.video === 'object') tiktok(o);
    else if (id && (o.code === id || o.shortcode === id) && (o.video_versions || o.video_url || o.carousel_media)) instagram(o);
    for (var k in o) { if (out.videos.length) return; walk(o[k], depth + 1); }
  }
  var scripts = document.querySelectorAll('script');
  for (var i = 0; i < scripts.length && !out.videos.length; i++) {
    var t = scripts[i].textContent || '';
    if (/json/.test(scripts[i].type)) {
      if (t.indexOf(id) >= 0) { try { walk(JSON.parse(t), 0); } catch (e) {} }
    } else if (t.indexOf('contextJSON') >= 0) { // Instagram's embed page: JSON inside JSON
      var c = t.match(/"contextJSON":("(?:[^"\\]|\\.)*")/);
      if (c) { try { walk(JSON.parse(JSON.parse(c[1])), 0); } catch (e) {} }
      if (!out.videos.length && t.indexOf('copyright_blocked') >= 0 && /copyright_blocked\\*":true/.test(t)) out.state = 'blocked'; // not in embeds
    }
  }
  // the page's own player, on a page that shows only this video (the embed page)
  if (!out.videos.length && /\/embed\//.test(here)) {
    var v = document.querySelector('video');
    if (v) add(v.currentSrc || v.src, 0, 0, 'h264');
  }
  if (out.videos.length) out.state = 'ok';
  else if (out.state === 'wait' && /\/accounts\/login|\/login/.test(location.pathname)) out.state = 'login';
  return JSON.stringify(out);
})
