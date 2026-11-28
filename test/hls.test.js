'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Manager } = require('../engine/manager');

function hlsServer(delay = 0) {
  const key = crypto.randomBytes(16);
  const segs = Array.from({ length: 7 }, () => crypto.randomBytes(40000));
  const enc = segs.map((s, i) => {
    const iv = Buffer.concat([Buffer.alloc(12), Buffer.from([0, 0, 0, i])]);
    const c = crypto.createCipheriv('aes-128-cbc', key, iv); return Buffer.concat([c.update(s), c.final()]);
  });
  const server = http.createServer((req, res) => {
    const p = req.url;
    if (p === '/master.m3u8') { res.setHeader('Content-Type', 'application/vnd.apple.mpegurl'); return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nplain.m3u8\n'); }
    if (p === '/plain.m3u8') return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:0\n' + segs.map((_, i) => `#EXTINF:4,\nseg${i}.ts`).join('\n') + '\n#EXT-X-ENDLIST\n');
    if (p === '/enc.m3u8') return res.end('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n' + segs.map((_, i) => `#EXTINF:4,\nenc${i}.ts`).join('\n') + '\n#EXT-X-ENDLIST\n');
    if (p === '/key.bin') return res.end(key);
    let m = /^\/seg(\d+)\.ts$/.exec(p); if (m) return setTimeout(() => res.end(segs[+m[1]]), delay);
    m = /^\/enc(\d+)\.ts$/.exec(p); if (m) return res.end(enc[+m[1]]);
    res.writeHead(404); res.end();
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, segs, base: `http://127.0.0.1:${server.address().port}` })));
}
const wait = (m, id) => new Promise((resolve, reject) => {
  const to = setTimeout(() => reject(new Error('timeout ' + JSON.stringify(m.get(id)))), 20000);
  const chk = (s) => { if (s.id === id && ['completed', 'error'].includes(s.status)) { clearTimeout(to); m.off('update', chk); resolve(s); } };
  m.on('update', chk); const c = m.get(id); if (c && ['completed', 'error'].includes(c.status)) chk(c);
});

test('HLS: master playlist picks best variant, segments concatenated in order', async () => {
  const h = await hlsServer(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-hls-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir, autoCategorize: false } }); await m.init();
  try {
    const id = await m.add({ url: h.base + '/master.m3u8' });
    const s = await wait(m, id);
    assert.equal(s.status, 'completed', s.error);
    assert.ok(s.fileName.endsWith('.ts'));
    assert.ok(Buffer.concat(h.segs).equals(fs.readFileSync(path.join(s.dir, s.fileName))));
  } finally { await m.shutdown(); h.server.close(); }
});

test('HLS: AES-128 encrypted segments are decrypted', async () => {
  const h = await hlsServer(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-hls-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir, autoCategorize: false } }); await m.init();
  try {
    const id = await m.add({ url: h.base + '/enc.m3u8' });
    const s = await wait(m, id);
    assert.equal(s.status, 'completed', s.error);
    assert.ok(Buffer.concat(h.segs).equals(fs.readFileSync(path.join(s.dir, s.fileName))));
  } finally { await m.shutdown(); h.server.close(); }
});

test('HLS: pause mid-way and resume continues from the written segments (byte-identical, finished segments not re-fetched)', async () => {
  const h = await hlsServer(200); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-hls-'));
  const hits = []; h.server.on('request', (rq) => hits.push(rq.url));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir, autoCategorize: false, connections: 1 } }); await m.init();
  try {
    const id = await m.add({ url: h.base + '/plain.m3u8', connections: 1 });
    await new Promise((r) => setTimeout(r, 750)); await m.pause(id);
    const mid = m.get(id); assert.equal(mid.status, 'paused');
    const doneBefore = m.downloads.get(id).rec.media.v.done; assert.ok(doneBefore >= 1 && doneBefore < 7, 'segments done before pause: ' + doneBefore);
    const before = hits.filter((u) => /seg\d+\.ts/.test(u)).length;
    m.start(id);
    const s = await wait(m, id); assert.equal(s.status, 'completed', s.error);
    assert.ok(Buffer.concat(h.segs).equals(fs.readFileSync(path.join(s.dir, s.fileName))));
    const after = hits.filter((u) => /seg\d+\.ts/.test(u)).length - before;
    assert.ok(after <= 7 - doneBefore + 1, `re-fetched finished segments: fetched ${after} after resume, ${doneBefore} were done`);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.(thamara|v|a)$/.test(f)), [], 'temp files cleaned');
  } finally { await m.shutdown(); h.server.close(); }
});
