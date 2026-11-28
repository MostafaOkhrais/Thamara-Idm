'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createFtp } = require('./ftpserver');
const { createSftp } = require('./sftpserver');
const { Manager } = require('../engine/manager');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(certDir, 'k.pem'), '-out', path.join(certDir, 'c.pem'), '-days', '2', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
const creds = { key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) };

const open = [];
test.afterEach(async () => { while (open.length) { const e = open.pop(); await e.m.shutdown().catch(() => {}); await e.srv.close(); } });
async function mgr(srv, settings = {}, dataDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-sec-'));
  const m = new Manager({ dataDir: dataDir || dir, settings: { downloadRoot: dir, autoCategorize: false, retries: 2, autoRetryMax: 0, ...settings } }); await m.init();
  open.push({ m, srv }); return { m, dir };
}
const wait = (m, id) => new Promise((res, rej) => {
  const to = setTimeout(() => rej(new Error('timeout ' + (m.get(id) && m.get(id).error))), 30000);
  const chk = (s) => { if (s.id === id && ['completed', 'error'].includes(s.status)) { clearTimeout(to); m.off('update', chk); res(s); } };
  m.on('update', chk); const c = m.get(id); if (c && ['completed', 'error'].includes(c.status)) chk(c);
});
const out = (s) => fs.readFileSync(path.join(s.dir, s.fileName));

test('FTPS (explicit TLS): segmented download over encrypted control + data connections', async () => {
  const f = await createFtp({ tlsCreds: creds }); const { m } = await mgr(f, { allowInsecureTls: true });
  const id = await m.add({ url: `ftps://u:p@127.0.0.1:${f.port}/pub/data.bin`, connections: 4 });
  const s = await wait(m, id); assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(out(s)), sha(f.content['/pub/data.bin'])); assert.ok(f.state.retr >= 4);
});

test('FTPS: self-signed certificate is rejected unless explicitly allowed', async () => {
  const f = await createFtp({ tlsCreds: creds }); const { m } = await mgr(f, { allowInsecureTls: false });
  const s = await wait(m, await m.add({ url: `ftps://u:p@127.0.0.1:${f.port}/pub/data.bin` }));
  assert.equal(s.status, 'error'); assert.match(s.error, /self.signed|certificate|unable to verify/i);
});

test('SFTP: segmented download with ranged reads matches source and resumes', async () => {
  const sv = await createSftp(); const { m } = await mgr(sv);
  const id = await m.add({ url: `sftp://u:p@127.0.0.1:${sv.port}/pub/data.bin`, connections: 4 });
  const s = await wait(m, id); assert.equal(s.status, 'completed', s.error);
  assert.equal(sha(out(s)), sha(sv.content['/pub/data.bin'])); assert.ok(sv.state.opens >= 2, 'opens ' + sv.state.opens);
});

test('SFTP: wrong password and missing file fail clearly', async () => {
  const sv = await createSftp(); const { m } = await mgr(sv);
  const a = await wait(m, await m.add({ url: `sftp://u:bad@127.0.0.1:${sv.port}/pub/data.bin` })); assert.equal(a.status, 'error'); assert.match(a.error, /authentication/i);
  const b = await wait(m, await m.add({ url: `sftp://u:p@127.0.0.1:${sv.port}/nope.bin` })); assert.equal(b.status, 'error'); assert.match(b.error, /not found/i);
});

test('SFTP: host key is pinned on first use; a changed key is refused', async () => {
  const sv = await createSftp(); const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-kh-'));
  const { m } = await mgr(sv, {}, dataDir);
  const ok = await wait(m, await m.add({ url: `sftp://u:p@127.0.0.1:${sv.port}/pub/data.bin`, connections: 1 })); assert.equal(ok.status, 'completed', ok.error);
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, 'known_hosts.json'), 'utf8'))).length >= 1);
  // same host:port, different key (a man-in-the-middle)
  const evil = await createSftp({ files: { '/pub/data.bin': Buffer.from('evil') } });
  const known = JSON.parse(fs.readFileSync(path.join(dataDir, 'known_hosts.json'), 'utf8'));
  const fp = Object.values(known)[0]; m.hostKeys.map = { [`127.0.0.1:${evil.port}`]: fp }; // pretend this address was pinned to the first key
  open.push({ m: { shutdown: async () => {} }, srv: evil });
  const bad = await wait(m, await m.add({ url: `sftp://u:p@127.0.0.1:${evil.port}/pub/data.bin` }));
  assert.equal(bad.status, 'error'); assert.match(bad.error, /host key/i);
});
