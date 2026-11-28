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
  const m2 = new Manager({ dataDir, settings: { downloadRoot: root, autoCategorize: false } });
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
