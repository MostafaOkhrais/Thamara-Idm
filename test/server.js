'use strict';
// Test HTTP server with range support, throttling, drops, redirects, etc.
const http = require('http');
const crypto = require('crypto');

function createServer() {
  const files = {
    big: crypto.randomBytes(6 * 1024 * 1024),
    small: crypto.randomBytes(50 * 1024),
    changing: crypto.randomBytes(2 * 1024 * 1024),
    changing2: crypto.randomBytes(2 * 1024 * 1024),
    capped: crypto.randomBytes(2 * 1024 * 1024),
  };
  const state = { token: 'ok1', failN: 0, stalled: false, dropOnce: new Set(), changed: false, hits: [], limitConns: 0, active: 0, throttle: {}, maxActive: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    state.hits.push({ method: req.method, path: p, range: req.headers.range, ifRange: req.headers['if-range'], auth: req.headers.authorization, cookie: req.headers.cookie, referer: req.headers.referer });
    if (p === '/page.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html><body><a id="dl" href="/dl.zip" download>get</a><video id="v" src="/video.mp4" controls muted></video></body></html>'); }
    if (p === '/media-page.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(`<html><head><title>Demo &amp; Page</title><meta property="og:video" content="/video.mp4"></head><body><video><source src="clips/a.webm" type="video/webm"></video><script>var cfg={"hls":"http:\\/\\/127.0.0.1:1\\/live\\/master.m3u8?t=1\\u0026x=2"};</script><a href="/drm-file.mpd">x</a><img src="/pic.png"></body></html>`); }
    if (p === '/auto.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html><body><a id="dl" href="/dl.zip" download>get</a><script>setTimeout(()=>document.getElementById("dl").click(),7000)</script></body></html>'); }
    if (p === '/redirect') { res.writeHead(302, { Location: '/big.bin' }); return res.end(); }
    if (p === '/redirect-loop') { res.writeHead(302, { Location: '/redirect-loop' }); return res.end(); }
    if (p === '/404') { res.writeHead(404); return res.end('nope'); }
    if (p === '/auth.bin') {
      if (req.headers.authorization !== 'Basic ' + Buffer.from('u:p').toString('base64')) { res.writeHead(401); return res.end(); }
    }
    const m0 = !!req.headers.range;
    let key = { '/big.bin': 'big', '/auth.bin': 'small', '/small.bin': 'small', '/norange.bin': 'big', '/nohead.bin': 'big',
      '/drop.bin': 'big', '/changing.bin': state.changed ? 'changing2' : 'changing', '/slow.bin': 'big', '/cd.bin': 'small', '/limit.bin': 'big', '/unknown.bin': 'small', '/dl.zip': 'big', '/video.mp4': 'big', '/lie.bin': 'big', '/capped.bin': 'capped', '/deny.bin': 'big', '/stall.bin': 'big', '/token.bin': 'changing', '/token2.bin': 'small', '/flaky.bin': 'small' }[p];
    if (!key) { res.writeHead(404); return res.end(); }
    if (p === '/token.bin' || p === '/token2.bin') { if (url.searchParams.get('t') !== state.token) { res.writeHead(403); return res.end(); } }
    if (p === '/flaky.bin' && state.failN > 0) { state.failN--; res.writeHead(503); return res.end(); }
    if (p === '/deny.bin' && m0 && state.active >= (state.denyAbove || 2) && !/bytes=0-/.test(req.headers.range)) { res.writeHead(403); return res.end(); }
    const body = files[key];
    const etag = `"${key}"`;
    const norange = p === '/norange.bin' || p === '/unknown.bin';
    if (req.method === 'HEAD' && p === '/nohead.bin') { res.writeHead(405); return res.end(); }
    const headers = { 'Content-Type': 'application/octet-stream', ETag: etag, 'Last-Modified': 'Wed, 01 Jan 2020 00:00:00 GMT' };
    if (p === '/cd.bin') headers['Content-Disposition'] = "attachment; filename*=UTF-8''%D9%85%D9%84%D9%81%20%D8%AB%D9%85%D8%B1%D8%A9.zip";
    if (p === '/dl.zip') { headers['Content-Type'] = 'application/zip'; headers['Content-Disposition'] = 'attachment; filename="pack.zip"'; }
    if (p === '/video.mp4') headers['Content-Type'] = 'video/mp4';
    if (!norange) headers['Accept-Ranges'] = 'bytes';
    let start = 0, end = body.length - 1, status = 200;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    let ifRangeOk = !req.headers['if-range'] || req.headers['if-range'] === etag || req.headers['if-range'] === headers['Last-Modified'];
    const lie = p === '/lie.bin' && req.method === 'GET';
    if (m && !norange && ifRangeOk && !lie) {
      start = parseInt(m[1], 10);
      end = m[2] ? Math.min(parseInt(m[2], 10), body.length - 1) : body.length - 1;
      if (start >= body.length) { res.writeHead(416, { 'Content-Range': `bytes */${body.length}` }); return res.end(); }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${body.length}`;
    }
    if (p !== '/unknown.bin') headers['Content-Length'] = end - start + 1;
    if (p === '/limit.bin') {
      if (state.limitConns && state.active >= state.limitConns) { res.writeHead(429, { 'Retry-After': '1' }); return res.end(); }
    }
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    state.active++; state.maxActive = Math.max(state.maxActive, state.active);
    req.on('close', () => { state.active--; });
    let pos = start;
    const dropAt = p === '/drop.bin' && !state.dropOnce.has(req.headers.range || 'all') ? start + 400 * 1024 : -1;
    const chunk = 64 * 1024;
    const delay = state.onlyFirst && start > 0 ? 0 : (state.throttle[p] || 0);
    const tick = () => {
      if (res.destroyed) return;
      if (dropAt >= 0 && pos >= dropAt) { state.dropOnce.add(req.headers.range || 'all'); return res.destroy(); }
      if (p === '/stall.bin' && !state.stalled && pos >= start + 300 * 1024) { state.stalled = true; return; } // goes silent, never closes
      if (pos > end) return res.end();
      const next = Math.min(end + 1, pos + chunk);
      const ok = res.write(body.subarray(pos, next));
      pos = next;
      if (delay) setTimeout(tick, delay); else if (ok) setImmediate(tick); else res.once('drain', tick);
    };
    tick();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ server, port, base: `http://127.0.0.1:${port}`, files, state, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) });
  }));
}
module.exports = { createServer };
