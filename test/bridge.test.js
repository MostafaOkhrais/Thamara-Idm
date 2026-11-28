'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Manager } = require('../engine/manager');
const { Bridge } = require('../engine/bridge');

function req(port, { method = 'GET', path: p = '/ping', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: d ? JSON.parse(d) : null }));
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
}

test('bridge security: token, origin, host header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-b-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir } }); await m.init();
  const b = new Bridge(m, { port: 0 }); const port = await b.start();
  const added = []; b.on('add-request', (p) => added.push(p));
  try {
    assert.equal((await req(port)).status, 401, 'no token');
    assert.equal((await req(port, { headers: { 'x-thamara-token': 'wrong' } })).status, 401);
    const ok = await req(port, { headers: { 'x-thamara-token': b.token } });
    assert.equal(ok.status, 200); assert.equal(ok.json.app, 'thamara-dm');
    // a normal web page origin is rejected outright, even with the right token
    assert.equal((await req(port, { headers: { 'x-thamara-token': b.token, origin: 'https://evil.example' } })).status, 403);
    // extension origin gets CORS
    const ext = await req(port, { headers: { 'x-thamara-token': b.token, origin: 'chrome-extension://abc' } });
    assert.equal(ext.headers['access-control-allow-origin'], 'chrome-extension://abc');
    // DNS rebinding: wrong Host header
    assert.equal((await req(port, { headers: { 'x-thamara-token': b.token, host: 'evil.example' } })).status, 403);
    // add flows
    assert.equal((await req(port, { method: 'POST', path: '/add', headers: { 'x-thamara-token': b.token }, body: { url: 'javascript:alert(1)' } })).status, 400);
    const r = await req(port, { method: 'POST', path: '/add', headers: { 'x-thamara-token': b.token }, body: { url: 'http://example.com/a.zip', referer: 'http://example.com/', cookie: 'a=b' } });
    assert.equal(r.status, 200); assert.equal(added.length, 1); assert.equal(added[0].headers.cookie, 'a=b');
  } finally { await b.stop(); await m.shutdown(); }
});

test('one-click pairing: approval inside the app releases the token; web pages and other origins cannot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-p-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir } }); await m.init();
  const b = new Bridge(m, { port: 0 }); const port = await b.start();
  const asked = []; b.on('pair-request', (p) => asked.push(p));
  const EXT = { origin: 'chrome-extension://abcdef' };
  try {
    assert.equal((await req(port, { method: 'POST', path: '/pair' })).status, 403, 'no origin');
    assert.equal((await req(port, { method: 'POST', path: '/pair', headers: { origin: 'https://evil.example' } })).status, 403, 'web page');
    const r = await req(port, { method: 'POST', path: '/pair', headers: EXT });
    assert.equal(r.status, 200); const id = r.json.id; assert.equal(asked.length, 1);
    assert.equal((await req(port, { path: '/pair/' + id, headers: EXT })).json.status, 'pending');
    assert.equal((await req(port, { path: '/pair/' + '0'.repeat(32), headers: EXT })).status, 404, 'unknown id');
    assert.equal((await req(port, { path: '/pair/' + id, headers: { origin: 'https://evil.example' } })).status, 403, 'web page cannot poll');
    assert.equal((await req(port, { method: 'POST', path: '/pair', headers: EXT })).json.id, id, 'one pending per origin');
    b.decidePair(id, true);
    const done = await req(port, { path: '/pair/' + id, headers: EXT });
    assert.equal(done.json.status, 'approved'); assert.equal(done.json.token, b.token);
    assert.equal((await req(port, { path: '/pair/' + id, headers: EXT })).status, 404, 'single use');
    const id2 = (await req(port, { method: 'POST', path: '/pair', headers: EXT })).json.id; b.decidePair(id2, false);
    assert.equal((await req(port, { path: '/pair/' + id2, headers: EXT })).json.status, 'denied');
  } finally { await b.stop(); await m.shutdown(); }
});
