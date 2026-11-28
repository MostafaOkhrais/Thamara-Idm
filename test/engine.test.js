'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createServer } = require('./server');
const { Manager } = require('../engine/manager');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thamara-test-'));

const open = [];
test.afterEach(async () => {
  while (open.length) { const e = open.pop(); await e.m.shutdown().catch(() => {}); await e.srv.close().catch(() => {}); }
});

async function setup(settings = {}) {
  const srv = await createServer();
  const dataDir = tmp();
  const root = tmp();
  const m = new Manager({ dataDir, settings: { downloadRoot: root, autoCategorize: false, retries: 4, ...settings } });
  await m.init();
  const env = { srv, m, dataDir, root };
  open.push(env);
  return env;
}
function waitFor(m, id, statuses = ['completed', 'error']) {
  return new Promise((resolve, reject) => {
    const check = (s) => { if (s.id === id && statuses.includes(s.status)) { m.off('update', check); clearTimeout(to); resolve(s); } };
    const to = setTimeout(() => { m.off('update', check); reject(new Error('timeout; status=' + m.get(id).status + ' ' + m.get(id).error)); }, 30000);
    m.on('update', check);
    const cur = m.get(id);
    if (cur && statuses.includes(cur.status)) check(cur);
  });
}
const readOut = (root, snap) => fs.readFileSync(path.join(snap.dir, snap.fileName));

test('segmented download matches source and uses multiple connections', async () => {
  const { srv, m, root } = await setup();
  srv.state.throttle['/big.bin'] = 2;
  const id = await m.add({ url: srv.base + '/big.bin', connections: 8 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  const ranged = srv.state.hits.filter((h) => h.method === 'GET' && h.range).length;
  assert.ok(ranged >= 8, `expected >=8 ranged GETs, got ${ranged}`);
  assert.ok(srv.state.maxActive >= 2, 'parallel connections: ' + srv.state.maxActive);
  assert.ok(!fs.existsSync(path.join(s.dir, s.fileName + '.thamara')), 'part file renamed');
  await m.shutdown(); await srv.close();
});

test('dynamic segmentation: finished connections split remaining ranges', async () => {
  const { srv, m, root } = await setup();
  srv.state.throttle['/slow.bin'] = 4; srv.state.onlyFirst = true;
  const id = await m.add({ url: srv.base + '/slow.bin', connections: 2 });
  const s = await waitFor(m, id);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  assert.ok(s.segments.length > 2, 'segments were split dynamically: ' + s.segments.length);
  await m.shutdown(); await srv.close();
});

test('server without range support falls back to a single connection', async () => {
  const { srv, m, root } = await setup();
  const id = await m.add({ url: srv.base + '/norange.bin' });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(s.resumable, false);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await m.shutdown(); await srv.close();
});

test('server advertises ranges but answers 200 to ranged GET: falls back to single connection (no hang)', async () => {
  const { srv, m, root } = await setup();
  const id = await m.add({ url: srv.base + '/lie.bin', connections: 4 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(s.resumable, false);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(m._runningCount(), 0);
  await m.shutdown(); await srv.close();
});

test('fallback download can be paused and resumed without a stale connection blocking it', async () => {
  const { srv, m, root } = await setup();
  srv.state.throttle['/lie.bin'] = 30;
  const id = await m.add({ url: srv.base + '/lie.bin', connections: 4 });
  await new Promise((r) => setTimeout(r, 700));
  await m.pause(id);
  assert.equal(m.get(id).status, 'paused');
  assert.equal(m.get(id).segments.filter((x) => x.active).length, 0);
  srv.state.throttle['/lie.bin'] = 0;
  m.start(id);
  const s = await waitFor(m, id);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await m.shutdown(); await srv.close();
});

test('unknown content-length streams until the end', async () => {
  const { srv, m, root } = await setup();
  const id = await m.add({ url: srv.base + '/unknown.bin' });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(sha(readOut(root, s)), sha(srv.files.small));
  assert.equal(s.size, srv.files.small.length);
  await m.shutdown(); await srv.close();
});

test('HEAD rejected: ranged GET probe still works', async () => {
  const { srv, m, root } = await setup();
  const id = await m.add({ url: srv.base + '/nohead.bin' });
  const s = await waitFor(m, id);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await m.shutdown(); await srv.close();
});

test('mid-stream connection drops are retried and resumed', async () => {
  const { srv, m, root } = await setup();
  const id = await m.add({ url: srv.base + '/drop.bin', connections: 4 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  assert.ok(srv.state.dropOnce.size > 0);
  await m.shutdown(); await srv.close();
});

test('redirects are followed; file name comes from Content-Disposition (UTF-8)', async () => {
  const { srv, m, root } = await setup();
  const id1 = await m.add({ url: srv.base + '/redirect', connections: 2 });
  const s1 = await waitFor(m, id1);
  assert.equal(sha(readOut(root, s1)), sha(srv.files.big));
  const id2 = await m.add({ url: srv.base + '/cd.bin' });
  const s2 = await waitFor(m, id2);
  assert.equal(s2.fileName, 'ملف ثمرة.zip');
  await m.shutdown(); await srv.close();
});

test('HTTP errors and redirect loops fail cleanly', async () => {
  const { srv, m } = await setup();
  const a = await m.add({ url: srv.base + '/404' });
  assert.equal((await waitFor(m, a)).status, 'error');
  const b = await m.add({ url: srv.base + '/redirect-loop' });
  const sb = await waitFor(m, b);
  assert.equal(sb.status, 'error');
  assert.match(sb.error, /redirect/i);
  await m.shutdown(); await srv.close();
});

test('basic auth from URL credentials and explicit auth; cookie + referer forwarded', async () => {
  const { srv, m, root } = await setup();
  const id = await m.add({ url: srv.base + '/auth.bin', auth: { user: 'u', pass: 'p' }, headers: { cookie: 'sid=abc', referer: 'http://ref.example/' }, connections: 1 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(sha(readOut(root, s)), sha(srv.files.small));
  const hit = srv.state.hits.find((h) => h.path === '/auth.bin' && h.cookie);
  assert.equal(hit.cookie, 'sid=abc');
  assert.equal(hit.referer, 'http://ref.example/');
  const bad = await m.add({ url: srv.base + '/auth.bin' });
  assert.equal((await waitFor(m, bad)).status, 'error');
  await m.shutdown(); await srv.close();
});

test('pause then resume completes with identical bytes (uses If-Range)', async () => {
  const { srv, m, root } = await setup();
  srv.state.throttle['/slow.bin'] = 40;
  const id = await m.add({ url: srv.base + '/slow.bin', connections: 4 });
  await new Promise((r) => setTimeout(r, 500));
  await m.pause(id);
  const mid = m.get(id);
  assert.equal(mid.status, 'paused');
  assert.ok(mid.downloaded > 0 && mid.downloaded < srv.files.big.length, 'partial: ' + mid.downloaded);
  srv.state.throttle['/slow.bin'] = 0;
  m.start(id);
  const s = await waitFor(m, id);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  assert.ok(srv.state.hits.some((h) => h.ifRange), 'If-Range sent on resume');
  await m.shutdown(); await srv.close();
});

test('kill and restart (new Manager on same data dir) resumes from persisted segments', async () => {
  const { srv, m, dataDir, root } = await setup();
  srv.state.throttle['/slow.bin'] = 40;
  const id = await m.add({ url: srv.base + '/slow.bin', connections: 4 });
  await new Promise((r) => setTimeout(r, 500));
  await m.saveNow(); // simulate periodic persistence, then "crash"
  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8'));
  await m.pause(id); // stop sockets of the old instance (a real kill drops them anyway)
  // restore the crash-time snapshot
  fs.writeFileSync(path.join(dataDir, 'downloads.json'), JSON.stringify(persisted));
  srv.state.throttle['/slow.bin'] = 0;
  const m2 = new Manager({ dataDir, settings: { downloadRoot: root, autoCategorize: false, resumeOnStart: false } });
  await m2.init();
  const restored = m2.get(id);
  assert.equal(restored.status, 'paused');
  assert.ok(restored.downloaded > 0);
  m2.start(id);
  const s = await waitFor(m2, id);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await m2.shutdown(); await srv.close();
});

test('remote file changed between pause and resume => restarts, never corrupts', async () => {
  const { srv, m, root } = await setup();
  srv.state.throttle['/changing.bin'] = 150;
  const id = await m.add({ url: srv.base + '/changing.bin', connections: 4 });
  await new Promise((r) => setTimeout(r, 500));
  await m.pause(id);
  srv.state.changed = true; srv.state.throttle['/changing.bin'] = 0;
  m.start(id);
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(sha(readOut(root, s)), sha(srv.files.changing2));
  await m.shutdown(); await srv.close();
});

test('per-download speed limit is honoured', async () => {
  const { srv, m } = await setup();
  const id = await m.add({ url: srv.base + '/big.bin', connections: 4, speedLimit: 1500 }); // 1500 KB/s for 6MB => ~3s
  const t0 = Date.now();
  await waitFor(m, id);
  const dt = (Date.now() - t0) / 1000;
  assert.ok(dt > 2, `finished too fast: ${dt}s`);
  await m.shutdown(); await srv.close();
});

test('global speed limit is honoured', async () => {
  const { srv, m } = await setup({ speedLimit: 2000 });
  const id = await m.add({ url: srv.base + '/big.bin', connections: 4 });
  const t0 = Date.now();
  await waitFor(m, id);
  assert.ok((Date.now() - t0) / 1000 > 1.5);
  await m.shutdown(); await srv.close();
});

test('server refusing parallel connections (429) degrades to fewer connections but completes', async () => {
  const { srv, m, root } = await setup();
  srv.state.limitConns = 2;
  srv.state.throttle['/limit.bin'] = 2;
  const id = await m.add({ url: srv.base + '/limit.bin', connections: 8 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed');
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await m.shutdown(); await srv.close();
});

test('queue honours maxConcurrent', async () => {
  const { srv, m } = await setup({ maxConcurrent: 2 });
  srv.state.throttle['/slow.bin'] = 6;
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await m.add({ url: srv.base + '/slow.bin', start: false, queue: true, connections: 1 }));
  m.startQueue();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(m._runningCount(), 2);
  srv.state.throttle['/slow.bin'] = 0;
  for (const id of ids) await waitFor(m, id);
  assert.deepEqual(ids.map((id) => m.get(id).status + (m.get(id).error || '')), ids.map(() => 'completed'));
  await m.shutdown(); await srv.close();
});

test('checksum verification flags corrupted downloads', async () => {
  const { srv, m } = await setup();
  const good = await m.add({ url: srv.base + '/small.bin', checksum: { algo: 'sha256', value: sha(srv.files.small) } });
  assert.equal((await waitFor(m, good)).status, 'completed');
  const bad = await m.add({ url: srv.base + '/small.bin', checksum: { algo: 'sha256', value: 'deadbeef' } });
  const s = await waitFor(m, bad);
  assert.equal(s.status, 'error');
  assert.match(s.error, /Checksum/);
  await m.shutdown(); await srv.close();
});

test('name collisions get unique names; auto-categorisation picks folder', async () => {
  const { srv, m, root } = await setup({ autoCategorize: true });
  const a = await m.add({ url: srv.base + '/cd.bin' });
  const b = await m.add({ url: srv.base + '/cd.bin' });
  const [sa, sb] = [await waitFor(m, a), await waitFor(m, b)];
  assert.notEqual(sa.fileName, sb.fileName);
  assert.equal(sa.category, 'compressed');
  assert.ok(sa.dir.endsWith('Compressed'));
  await m.shutdown(); await srv.close();
});

test('batch pattern expansion + scheduler tick starts queue', async () => {
  const { srv, m } = await setup();
  assert.equal(m.expand(srv.base + '/f[01-12].zip').length, 12);
  m.setSchedules([{ enabled: true, startTime: '03:30', days: [], onFinish: 'none' }]);
  let started = false; m.on('schedule-start', () => { started = true; });
  m._tickScheduler(new Date(2026, 0, 5, 3, 30));
  assert.ok(started && m.queueRunning);
  await m.shutdown(); await srv.close();
});

test('SPEED: with a per-connection cap, 8 connections are >=3x faster than 1', async () => {
  const { srv, m } = await setup();
  srv.state.throttle['/capped.bin'] = 62; // ~1 MB/s per socket
  const run = async (conns) => {
    const t0 = Date.now();
    const id = await m.add({ url: srv.base + '/capped.bin', connections: conns, fileName: `c${conns}.bin` });
    const s = await waitFor(m, id); assert.equal(s.status, 'completed');
    return (Date.now() - t0) / 1000;
  };
  const one = await run(1); const eight = await run(8);
  console.log(`# capped-link: 1 conn ${one.toFixed(2)}s, 8 conn ${eight.toFixed(2)}s, speedup x${(one / eight).toFixed(1)}`);
  assert.ok(one / eight >= 3, `speedup was only x${(one / eight).toFixed(1)}`);
  await m.shutdown(); await srv.close();
});

test('server denies extra sockets with 403: download still completes, sockets all closed after', async () => {
  const { srv, m, root } = await setup();
  srv.state.throttle['/deny.bin'] = 3; srv.state.denyAbove = 2;
  const id = await m.add({ url: srv.base + '/deny.bin', connections: 8 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  assert.ok(srv.state.hits.some((h) => h.path === '/deny.bin'));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(srv.state.active, 0);
  await m.shutdown(); await srv.close();
});

test('stalled connection is detected by the watchdog and only that range reconnects', async () => {
  const { srv, m, root } = await setup({ stallSeconds: 1 });
  const id = await m.add({ url: srv.base + '/stall.bin', connections: 4 });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  assert.ok(srv.state.stalled);
  await m.shutdown(); await srv.close();
});

test('expired link (403 on resume) -> refresh address keeps progress; wrong file is rejected', async () => {
  const { srv, m, root } = await setup({ autoRetryMax: 0 });
  srv.state.token = 'a'; srv.state.throttle['/token.bin'] = 150;
  const id = await m.add({ url: srv.base + '/token.bin?t=a', connections: 4 });
  await new Promise((r) => setTimeout(r, 500));
  await m.pause(id);
  const before = m.get(id).downloaded; assert.ok(before > 0 && before < srv.files.changing.length);
  srv.state.token = 'b'; srv.state.throttle['/token.bin'] = 0;
  m.start(id);
  const failed = await waitFor(m, id, ['error', 'completed']);
  assert.equal(failed.status, 'error'); assert.equal(failed.expired, true);
  assert.ok(m.get(id).downloaded >= before, 'progress kept');
  await assert.rejects(m.refreshUrl(id, srv.base + '/token2.bin?t=b'), /different file/);
  await m.refreshUrl(id, srv.base + '/token.bin?t=b');
  const s = await waitFor(m, id, ['completed', 'error']);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(readOut(root, s)), sha(srv.files.changing));
  await m.shutdown(); await srv.close();
});

test('transient server errors trigger automatic retry (retrying state) and then succeed', async () => {
  const { srv, m, root } = await setup({ retries: 0, autoRetryDelayMs: 100, autoRetryMax: 6 });
  srv.state.failN = 3;
  const id = await m.add({ url: srv.base + '/flaky.bin', connections: 1 });
  const seen = new Set(); m.on('update', (x) => seen.add(x.status));
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed', s.error);
  assert.ok(seen.has('retrying'), 'went through retrying: ' + [...seen]);
  assert.equal(sha(readOut(root, s)), sha(srv.files.small));
  await m.shutdown(); await srv.close();
});

test('not enough disk space: clear error, no corrupt file, resumable after freeing space', async () => {
  const { srv, m } = await setup({ autoRetryMax: 0 });
  const fsp = require('fs').promises; const orig = fsp.statfs;
  fsp.statfs = async () => ({ bavail: 1, bsize: 1024 });
  try {
    const id = await m.add({ url: srv.base + '/big.bin' });
    const s = await waitFor(m, id);
    assert.equal(s.status, 'error'); assert.match(s.error, /disk/i);
    fsp.statfs = orig;
    m.start(id);
    assert.equal((await waitFor(m, id, ['completed'])).status, 'completed');
  } finally { fsp.statfs = orig; }
  await m.shutdown(); await srv.close();
});

test('resumeOnStart: downloads running at shutdown continue on next launch', async () => {
  const { srv, m, dataDir, root } = await setup();
  srv.state.throttle['/slow.bin'] = 40;
  const id = await m.add({ url: srv.base + '/slow.bin', connections: 4 });
  await new Promise((r) => setTimeout(r, 400));
  await m.saveNow(); await m.pause(id);
  const snap = JSON.parse(fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8'));
  snap.downloads[0].status = 'downloading'; fs.writeFileSync(path.join(dataDir, 'downloads.json'), JSON.stringify(snap));
  srv.state.throttle['/slow.bin'] = 0;
  const m2 = new Manager({ dataDir, settings: { downloadRoot: root, autoCategorize: false } }); await m2.init();
  open.push({ m: m2, srv: { close: async () => {} } });
  const s = await waitFor(m2, id);
  assert.equal(sha(readOut(root, s)), sha(srv.files.big));
  await srv.close();
});

test('multiple queues: starting one queue leaves the other untouched', async () => {
  const { srv, m } = await setup({ maxConcurrent: 3 });
  const qb = m.addQueue('B');
  const a = await m.add({ url: srv.base + '/small.bin', start: false, queue: true, fileName: 'a.bin' });
  const b = await m.add({ url: srv.base + '/small.bin', start: false, queue: true, fileName: 'b.bin', queueId: qb });
  m.startQueue(qb);
  assert.equal((await waitFor(m, b)).status, 'completed');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(m.get(a).status, 'queued', 'main queue not started');
  m.startQueue('main');
  assert.equal((await waitFor(m, a)).status, 'completed');
  await m.shutdown(); await srv.close();
});

test('site logins are applied automatically to matching hosts', async () => {
  const { srv, m, root } = await setup({ siteLogins: [{ host: '127.0.0.1', user: 'u', pass: 'p' }] });
  const id = await m.add({ url: srv.base + '/auth.bin' });
  const s = await waitFor(m, id);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(readOut(root, s)), sha(srv.files.small));
  await m.shutdown(); await srv.close();
});

test('mirrors: when the main URL fails permanently, the download continues from a mirror', async () => {
  const { srv, m, root } = await setup({ autoRetryMax: 0 });
  const id = await m.add({ url: srv.base + '/404', mirrors: [srv.base + '/small.bin'], fileName: 'mirrored.bin' });
  const s = await waitFor(m, id, ['completed']);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(readOut(root, s)), sha(srv.files.small));
  await m.shutdown(); await srv.close();
});

test('secrets are encrypted on disk (settings + downloads) and restored on load', async () => {
  const { srv, m, dataDir, root } = await setup({ siteLogins: [{ host: '127.0.0.1', user: 'u', pass: 'S3cretPass-ZZ' }], proxy: { enabled: false, host: '', port: 0, user: 'x', pass: 'ProxyPw-QQ' } });
  await m.saveSettings();
  const id = await m.add({ url: srv.base + '/auth.bin', start: false, auth: { user: 'u', pass: 'p' }, headers: { cookie: 'session=CookieVal-YY' } });
  await m.saveNow();
  const raw = fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8') + fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8');
  for (const secret of ['S3cretPass-ZZ', 'ProxyPw-QQ', 'CookieVal-YY']) assert.ok(!raw.includes(secret), 'plaintext leaked: ' + secret);
  assert.ok(raw.includes('enc1:'));
  const m2 = new Manager({ dataDir, settings: { downloadRoot: root, autoCategorize: false, resumeOnStart: false } }); await m2.init();
  open.push({ m: m2, srv: { close: async () => {} } });
  assert.equal(m2.settings.siteLogins[0].pass, 'S3cretPass-ZZ');
  assert.equal(m2.settings.proxy.pass, 'ProxyPw-QQ');
  assert.equal(m2.downloads.get(id).rec.headers.cookie, 'session=CookieVal-YY');
  assert.equal(m2.downloads.get(id).rec.auth.pass, 'p');
  assert.equal(fs.statSync(path.join(dataDir, 'secret.key')).mode & 0o077, 0, 'key file is private');
  await srv.close();
});

test('page media finder: og:video, <source>, escaped script URLs; ignores images', async () => {
  const { srv } = await setup();
  const { extract } = require('../engine/extractor');
  const r = await extract(srv.base + '/media-page.html');
  const urls = r.items.map((i) => i.url);
  assert.equal(r.title, 'Demo & Page');
  assert.ok(urls.includes(srv.base + '/video.mp4'));
  assert.ok(urls.includes(srv.base + '/clips/a.webm'));
  assert.ok(urls.includes('http://127.0.0.1:1/live/master.m3u8?t=1&x=2'), urls.join(','));
  assert.ok(urls.includes(srv.base + '/drm-file.mpd') === false, 'plain <a> links are not scraped');
  assert.ok(!urls.some((u) => /pic\.png/.test(u)));
  assert.equal(r.items.find((i) => /m3u8/.test(i.url)).type, 'hls');
  await srv.close();
});
