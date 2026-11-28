'use strict';
const { spawn } = require('child_process');
const fs = require('fs');

let cached;
/** Bundled ffmpeg (@ffmpeg-installer, unpacked from asar) -> system ffmpeg -> null. */
function ffmpegPath() {
  if (cached !== undefined) return cached;
  cached = null;
  try {
    let p = require('@ffmpeg-installer/ffmpeg').path;
    p = p.replace('app.asar' + require('path').sep, 'app.asar.unpacked' + require('path').sep);
    if (fs.existsSync(p)) cached = p;
  } catch (_) { /* not installed */ }
  if (!cached) {
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    for (const dir of (process.env.PATH || '').split(require('path').delimiter)) {
      const f = require('path').join(dir, exe);
      try { if (fs.statSync(f).isFile()) { cached = f; break; } } catch (_) { /* next */ }
    }
  }
  return cached;
}

/** Stream-copy mux (no re-encoding): inputs -> one container. */
function mux(inputs, output, { format = 'mp4', extra = [], signal } = {}) {
  const bin = ffmpegPath();
  if (!bin) return Promise.reject(Object.assign(new Error('ffmpeg is required to merge audio and video tracks but was not found'), { fatal: true }));
  const args = ['-y', '-v', 'error'];
  for (const i of inputs) args.push('-analyzeduration', '20M', '-probesize', '20M', '-i', i);
  for (let k = 0; k < inputs.length; k++) args.push('-map', `${k}`);
  args.push('-c', 'copy', ...extra, '-movflags', '+faststart', '-f', format, output);
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    const abort = () => { try { p.kill('SIGKILL'); } catch (_) { /* gone */ } };
    if (signal) signal.addEventListener('abort', abort, { once: true });
    p.on('error', reject);
    p.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', abort);
      if (code === 0) resolve(); else reject(Object.assign(new Error('ffmpeg failed: ' + err.trim().split('\n').slice(-2).join(' ')), { fatal: true }));
    });
  });
}
module.exports = { ffmpegPath, mux };
