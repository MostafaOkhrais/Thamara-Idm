'use strict';
// After electron-builder: run the unpacked app as plain node and check ffmpeg + store.json + deps. Exits non-zero on failure.
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const dist = path.join(__dirname, '..', 'dist');
let exe, resources;
if (process.platform === 'win32') { const d = path.join(dist, 'win-unpacked'); exe = path.join(d, 'Thamara Download Manager.exe'); resources = path.join(d, 'resources'); }
else if (process.platform === 'darwin') {
  const dir = fs.readdirSync(dist).filter((x) => /^mac/.test(x)).map((x) => path.join(dist, x)).find((x) => fs.existsSync(path.join(x, 'Thamara Download Manager.app')));
  const app = path.join(dir, 'Thamara Download Manager.app'); exe = path.join(app, 'Contents', 'MacOS', 'Thamara Download Manager'); resources = path.join(app, 'Contents', 'Resources');
} else { const d = path.join(dist, 'linux-unpacked'); exe = path.join(d, 'thamara-download-manager'); resources = path.join(d, 'resources'); }
const asar = path.join(resources, 'app.asar');
for (const f of [exe, asar]) if (!fs.existsSync(f)) { console.error('missing', f); process.exit(2); }
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; delete env.NODE_OPTIONS;
const r = spawnSync(exe, [path.join(__dirname, 'verify-package-probe.js'), asar, resources], { env, encoding: 'utf8', timeout: 60000 });
console.log(r.stdout); if (r.stderr) console.error(r.stderr);
process.exit(r.status === 0 ? 0 : (r.status || 1));
