'use strict';
// Builds store-ready packages: dist/extension/thamara-dm-chrome.zip (Chrome/Edge/Brave) and thamara-dm-firefox.xpi
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const src = path.join(__dirname, '..', 'extension');
const out = path.join(__dirname, '..', 'dist', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });

function build(name, mf, ext) {
  const dir = path.join(out, name); fs.cpSync(src, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(mf, null, 2));
  const file = path.join(out, `thamara-dm-${name}.${ext}`);
  execFileSync('zip', ['-qr', file, '.', '-x', '*.DS_Store'], { cwd: dir });
  console.log('built', path.relative(process.cwd(), file));
}
const chrome = JSON.parse(JSON.stringify(manifest));
chrome.background = { service_worker: 'background.js' };
delete chrome.browser_specific_settings;
build('chrome', chrome, 'zip');
const ff = JSON.parse(JSON.stringify(manifest));
ff.background = { scripts: ['common.js', 'background.js'] };
ff.browser_specific_settings = { gecko: { id: 'dm@thamara.tech', strict_min_version: '140.0', data_collection_permissions: { required: ['none'] } }, gecko_android: { strict_min_version: '140.0' } };
build('firefox', ff, 'xpi');
