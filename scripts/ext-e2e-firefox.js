'use strict';
// Real Firefox + the real built extension (web-ext loads it as a temporary add-on) + the real bridge.
// Needs a Firefox binary: FIREFOX_BIN or Playwright's (npx playwright install firefox).
const path = require('path'), os = require('os'), fs = require('fs');
const { spawn } = require('child_process');
const { createServer } = require('../test/server');
const { Manager } = require('../engine/manager');
const { Bridge } = require('../engine/bridge');
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) process.exitCode = 1; };
const bin = process.env.FIREFOX_BIN || fs.readdirSync('/opt/pw-browsers').filter((d) => d.startsWith('firefox-')).map((d) => `/opt/pw-browsers/${d}/firefox/firefox`)[0];
(async () => {
  require('child_process').execFileSync('node', [path.join(__dirname, 'build-extension.js')], { stdio: 'ignore' });
  const srv = await createServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-ff-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir } }); await m.init();
  const b = new Bridge(m, { port: 9614 }); await b.start();
  const reqs = []; b.on('add-request', (p) => reqs.push(p)); const pairs = []; b.on('pair-request', (p) => { pairs.push(p); b.decidePair(p.id, true); });
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'th-ffdl-'));
  const webext = spawn('npx', ['web-ext', 'run', '--source-dir', path.join(__dirname, '..', 'dist', 'extension', 'firefox'), '--firefox', bin, '--no-reload', '--no-input', '--start-url', srv.base + '/auto.html',
    '--pref', 'xpinstall.signatures.required=false', '--pref', `browser.download.dir=${dl}`, '--pref', 'browser.download.folderList=2', '--pref', 'browser.download.useDownloadDir=true'],
  { env: { ...process.env, MOZ_HEADLESS: '1', NODE_OPTIONS: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; webext.stdout.on('data', (d) => { log += d; }); webext.stderr.on('data', (d) => { log += d; });
  try {
    for (let i = 0; i < 120 && !(pairs.length && reqs.length); i++) await new Promise((r) => setTimeout(r, 500));
    ok(pairs.length > 0 && /^moz-extension:\/\//.test(pairs[0].origin), 'Firefox loaded the extension; it requested pairing (origin ' + (pairs[0] && pairs[0].origin) + ')');
    ok(reqs.length >= 1 && /dl\.zip$/.test(reqs[0].url), 'Firefox download captured and forwarded to Thamara');
    await new Promise((r) => setTimeout(r, 1500));
    ok(fs.readdirSync(dl).filter((f) => !/\.part$/.test(f)).length === 0, 'the browser did not also save the file itself');
    if (process.exitCode) console.log(log.split('\n').slice(-15).join('\n'));
  } finally { webext.kill('SIGKILL'); require('child_process').spawnSync('pkill', ['-f', 'firefox']); await b.stop(); await m.shutdown(); await srv.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
