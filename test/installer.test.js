'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectBrowsers, policyPlan, storePath } = require('../app/extension-installer');
const path = require('path');

const store = {
  chrome: { id: 'abcdefghijklmnopabcdefghijklmnop', updateUrl: 'https://clients2.google.com/service/update2/crx', page: 'https://chromewebstore.google.com/detail/x' },
  edge: { id: '', updateUrl: 'u', page: '' },
  firefox: { id: 'dm@thamara.tech', xpi: 'https://addons.mozilla.org/firefox/downloads/latest/thamara/latest.xpi', page: '' },
};

test('policy plans: Chrome on Linux/Windows force-install from the store; unpublished ids are refused; macOS falls back to the store page', () => {
  const lin = policyPlan('chrome', 'linux', store);
  assert.equal(lin.file, '/etc/opt/chrome/policies/managed/thamara-dm.json');
  assert.deepEqual(lin.json.ExtensionInstallForcelist, [`${store.chrome.id};${store.chrome.updateUrl}`]);
  const win = policyPlan('chrome', 'win32', store);
  assert.equal(win.mode, 'registry'); assert.equal(win.key, 'SOFTWARE\\Policies\\Google\\Chrome\\ExtensionInstallForcelist'); assert.equal(win.value, `${store.chrome.id};${store.chrome.updateUrl}`);
  assert.equal(policyPlan('edge', 'win32', store).reason, 'not-published');
  const mac = policyPlan('chrome', 'darwin', store); assert.equal(mac.ok, false); assert.equal(mac.openPage, store.chrome.page);
});

test('policy plan: Firefox force_installed via distribution/policies.json', () => {
  const p = policyPlan('firefox', 'linux', store, '/usr/lib/firefox/firefox');
  assert.equal(p.file, '/usr/lib/firefox/distribution/policies.json');
  assert.equal(p.json.policies.ExtensionSettings['dm@thamara.tech'].installation_mode, 'force_installed');
  assert.equal(policyPlan('firefox', 'linux', { firefox: { id: 'x', xpi: '' } }, '/f').reason, 'not-published');
});

test('store.json is found in resources/extension when packaged (not inside app.asar), else in the dev tree', () => {
  const res = '/opt/app/resources';
  assert.equal(storePath(res, (f) => f === path.join(res, 'extension', 'store.json')), path.join(res, 'extension', 'store.json'));
  assert.ok(storePath('/nonexistent', () => false).endsWith(path.join('extension', 'store.json')));
  assert.ok(require('fs').existsSync(storePath(undefined)), 'dev tree has it');
});

test('browser detection uses the right per-OS locations', () => {
  const seen = detectBrowsers('linux', (p) => p === '/usr/bin/google-chrome' || p === '/usr/bin/firefox');
  assert.deepEqual(seen.map((b) => b.id), ['chrome', 'firefox']);
  const win = detectBrowsers('win32', (p) => /Microsoft[\\/]Edge[\\/]Application[\\/]msedge\.exe$/.test(p), { ProgramFiles: 'C:\\Program Files' });
  assert.deepEqual(win.map((b) => b.id), ['edge']);
});
