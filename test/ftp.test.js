'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { createFtp } = require('./ftpserver');
const { Manager } = require('../engine/manager');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const open = [];
test.afterEach(async () => { while (open.length) { const e = open.pop(); await e.m.shutdown().catch(() => {}); await e.f.close(); } });
async function setup(settings = {}, ftpOpts) {
  const f = await createFtp(ftpOpts); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-ftp-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir, autoCategorize: false, retries: 2, autoRetryMax: 0, ...settings } }); await m.init();
  open.push({ m, f }); return { f, m, dir };
}
const wait = (m, id, st = ['completed', 'error']) => new Promise((res, rej) => {
  const to = setTimeout(() => rej(new Error('timeout ' + JSON.stringify(m.get(id) && m.get(id).error))), 25000);
  const chk = (s) => { if (s.id === id && st.includes(s.status)) { clearTimeout(to); m.off('update', chk); res(s); } };
  m.on('update', chk); const c = m.get(id); if (c && st.includes(c.status)) chk(c);
});

test('FTP: segmented download over multiple connections matches source', async () => {
  const { f, m, dir } = await setup();
  const id = await m.add({ url: f.base + '/pub/data.bin', auth: { user: 'u', pass: 'p' }, connections: 4 });
  const s = await wait(m, id);
  assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(fs.readFileSync(path.join(s.dir, s.fileName))), sha(f.content['/pub/data.bin']));
  assert.ok(f.state.retr >= 4, 'RETR per segment: ' + f.state.retr);
  assert.equal(s.resumable, true);
});

test('FTP: credentials in URL; wrong password fails clearly', async () => {
  const { f, m } = await setup();
  const ok = await m.add({ url: `ftp://u:p@127.0.0.1:${f.port}/pub/data.bin`, connections: 2 });
  assert.equal((await wait(m, ok)).status, 'completed');
  const bad = await m.add({ url: `ftp://u:wrong@127.0.0.1:${f.port}/pub/data.bin` });
  const s = await wait(m, bad); assert.equal(s.status, 'error'); assert.match(s.error, /530/);
});

test('FTP: server without REST falls back to one connection', async () => {
  const { f, m, dir } = await setup(); f.state.noRest = true;
  const id = await m.add({ url: `ftp://u:p@127.0.0.1:${f.port}/pub/data.bin`, connections: 4 });
  const s = await wait(m, id); assert.equal(s.status, 'completed', s.error);
  assert.equal(s.resumable, false);
  assert.equal(sha(fs.readFileSync(path.join(s.dir, s.fileName))), sha(f.content['/pub/data.bin']));
});

test('FTP: pause + resume continues with REST', async () => {
  const { f, m } = await setup(); f.state.delay = 40;
  const id = await m.add({ url: `ftp://u:p@127.0.0.1:${f.port}/pub/data.bin`, connections: 3 });
  await new Promise((r) => setTimeout(r, 600)); await m.pause(id);
  const mid = m.get(id); assert.ok(mid.downloaded > 0 && mid.downloaded < f.content['/pub/data.bin'].length);
  f.state.delay = 0; m.start(id);
  const s = await wait(m, id, ['completed']);
  assert.equal(sha(fs.readFileSync(path.join(s.dir, s.fileName))), sha(f.content['/pub/data.bin']));
});

test('FTP: missing file is a clear error', async () => {
  const { f, m } = await setup();
  const id = await m.add({ url: `ftp://u:p@127.0.0.1:${f.port}/nope.bin` });
  const s = await wait(m, id); assert.equal(s.status, 'error'); assert.match(s.error, /550/);
});
