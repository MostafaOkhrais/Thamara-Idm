'use strict';
// Runs INSIDE the packaged app binary (ELECTRON_RUN_AS_NODE=1): proves the bundled ffmpeg and store.json resolve from the installed layout.
const path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const [asar, resources] = process.argv.slice(2);
const ff = require(path.join(asar, 'engine', 'ffmpeg'));
const p = ff.ffmpegPath();
if (!p) { console.error('FAIL ffmpegPath() is null'); process.exit(3); }
const v = execFileSync(p, ['-version']).toString().split('\n')[0];
console.log('ffmpeg:', p, '|', v);
const inst = require(path.join(asar, 'app', 'extension-installer'));
const sp = inst.storePath(resources);
if (!fs.existsSync(sp) || sp.includes('app.asar')) { console.error('FAIL store.json not in resources/extension: ' + sp); process.exit(4); }
console.log('store.json:', sp, Object.keys(inst.loadStore(sp)).join(','));
require(path.join(asar, 'node_modules', 'ssh2')); require(path.join(asar, 'node_modules', 'fast-xml-parser'));
console.log('deps ok');
