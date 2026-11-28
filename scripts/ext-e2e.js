'use strict';
// End-to-end: real Chromium + real extension + real bridge. Run with: xvfb-run -a node scripts/ext-e2e.js
const { chromium } = require('playwright');
const path = require('path'), os = require('os'), fs = require('fs');
const { createServer } = require('../test/server');
const { Manager } = require('../engine/manager');
const { Bridge } = require('../engine/bridge');
(async () => {
  const srv = await createServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-e2e-'));
  const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir } }); await m.init();
  const b = new Bridge(m, { port: 0 }); const port = await b.start();
  const reqs = []; b.on('add-request', (p) => reqs.push(p));
  const ext = path.join(__dirname, '..', 'extension');
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'th-prof-')), {
    headless: false, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'], acceptDownloads: false,
  });
  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  // Pairing is automatic: no token is typed anywhere. The app side "approves" the request.
  b.on('pair-request', (p) => b.decidePair(p.id, true));
  await sw.evaluate((p) => new Promise((r) => chrome.storage.local.set({ port: p, token: '', enabled: true, captureMedia: true }, r)), port);
  const paired = await sw.evaluate(() => ensurePaired());
  const gotToken = await sw.evaluate(() => getConfig().then((c) => c.token));
  console.log((paired && gotToken === b.token ? 'PASS ' : 'FAIL ') + 'extension auto-paired (no manual token)'); if (!(paired && gotToken === b.token)) process.exitCode = 1;
  const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) process.exitCode = 1; };
  const page = await ctx.newPage();
  await page.goto(srv.base + '/page.html');
  // 1) ping through the extension
  const ping = await sw.evaluate(() => bridge('/ping'));
  ok(ping.app === 'thamara-dm', 'extension reaches bridge with token');
  // wrong token must fail
  await sw.evaluate(() => setConfig({ token: 'nope' }));
  ok(await sw.evaluate(() => bridge('/ping').then(() => false, (e) => e.message === 'bad-token')), 'wrong token rejected');
  await sw.evaluate((t) => setConfig({ token: t }), b.token);
  // 2) download interception
  await page.evaluate(() => document.getElementById('dl').click());
  for (let i = 0; i < 40 && !reqs.length; i++) await page.waitForTimeout(250);
  ok(reqs.length === 1 && /dl\.zip$/.test(reqs[0].url), 'zip download captured and forwarded to Thamara');
  ok(reqs[0] && reqs[0].headers.userAgent && /Chrome/.test(reqs[0].headers.userAgent), 'user-agent forwarded');
  // 3) media detection
  await page.evaluate(() => { const v = document.getElementById('v'); v.load(); v.play().catch(() => {}); });
  let media = [];
  for (let i = 0; i < 40 && !media.length; i++) {
    await page.waitForTimeout(250);
    const [tab] = await sw.evaluate(() => new Promise((r) => chrome.tabs.query({ url: '*://127.0.0.1/*' }, r)));
    media = await sw.evaluate((id) => [...(media.get(id) || new Map()).values()], tab.id);
  }
  ok(media.some((x) => /video\.mp4/.test(x.url)), 'video request detected by sniffer');
  // 4) fragments with range= are not offered as downloadable media
  ok(!media.some((x) => /[?&]range=/.test(x.url)), 'no fragment URLs in media list');
  // 5) excluded sites are not captured
  m.settings.excludeSites = ['127.0.0.1']; await sw.evaluate(() => { capCache.at = 0; });
  const before = reqs.length;
  await page.evaluate(() => document.getElementById('dl').click()); await page.waitForTimeout(1500);
  ok(reqs.length === before, 'excluded site is not intercepted');
  m.settings.excludeSites = []; await sw.evaluate(() => { capCache.at = 0; });
  // 6) download-all-links flows through the bridge
  const links = []; b.on('links-request', (p) => links.push(p));
  await sw.evaluate(() => bridge('/links', { method: 'POST', body: { urls: ['http://a/1.zip', 'http://a/1.zip', 'javascript:x', 'http://a/2.zip'], referer: 'http://a/' } }));
  ok(links.length === 1 && links[0].urls.length === 2, 'links list de-duplicated and validated');
  // 7) app offline: the browser must keep the download (never lose it)
  await sw.evaluate(() => { capCache.at = 0; return captureRules(); }); // refresh rules while the app is still up
  b.server.closeAllConnections(); await b.stop();
  const page2 = await ctx.newPage(); await page2.goto(srv.base + '/page.html');
  await page2.evaluate(() => document.getElementById('dl').click()); await page2.waitForTimeout(3500);
  // (Playwright itself cancels browser downloads, so check that the extension re-issued it rather than its final state)
  const kept = await sw.evaluate(() => new Promise((r) => chrome.downloads.search({}, (items) => r(items.filter((i) => ours.has(i.id)).length))));
  ok(kept >= 1, 'app offline: download handed back to the browser');
  await ctx.close(); await m.shutdown(); await srv.close();
})().catch((e) => { console.error(e); process.exit(1); });
