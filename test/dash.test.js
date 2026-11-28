'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { Manager } = require('../engine/manager');
const { ffmpegPath } = require('../engine/ffmpeg');

const ff = ffmpegPath();
const GEN = fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : ff; // generating audio groups needs a newer ffmpeg than the bundled one
const gen = (dir, args) => execFileSync(GEN, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', GEN === ff ? 'mpeg4' : 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...args], { cwd: dir });
function serve(dir, overrides = {}) {
  const s = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (overrides[p]) { res.setHeader('Content-Type', 'application/dash+xml'); return res.end(overrides[p]); }
    const f = path.join(dir, p);
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.end(fs.readFileSync(f));
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r({ s, base: `http://127.0.0.1:${s.address().port}` })));
}
const probe = (file) => {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file]).toString();
  const j = JSON.parse(out); return { types: j.streams.map((x) => x.codec_type).sort(), duration: Number(j.format.duration) };
};
const wait = (m, id) => new Promise((res, rej) => {
  const to = setTimeout(() => rej(new Error('timeout')), 40000);
  const chk = (x) => { if (x.id === id && ['completed', 'error'].includes(x.status)) { clearTimeout(to); m.off('update', chk); res(x); } };
  m.on('update', chk); const c = m.get(id); if (c && ['completed', 'error'].includes(c.status)) chk(c);
});
async function mgr() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-dash-')); const m = new Manager({ dataDir: dir, settings: { downloadRoot: dir, autoCategorize: false, autoRetryMax: 0 } }); await m.init(); return { m, dir }; }

test('ffmpeg is bundled/available', () => assert.ok(ff, 'no ffmpeg'));

test('DASH: separate video + audio tracks are downloaded and merged into one playable mp4', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'th-dsrc-')); gen(src, ['-f', 'dash', '-seg_duration', '1', 'manifest.mpd']);
  const { s, base } = await serve(src); const { m, dir } = await mgr();
  try {
    const id = await m.add({ url: base + '/manifest.mpd' });
    const r = await wait(m, id); assert.equal(r.status, 'completed', r.error);
    assert.match(r.fileName, /\.mp4$/);
    const info = probe(path.join(r.dir, r.fileName));
    assert.deepEqual(info.types, ['audio', 'video']);
    assert.ok(Math.abs(info.duration - 4) < 0.6, 'duration ' + info.duration);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.thamara|\.v$|\.a$/.test(f)), [], 'no temp files left');
  } finally { await m.shutdown(); s.close(); }
});

test('HLS: master playlist with a separate audio rendition is merged', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'th-hsrc-'));
  gen(src, ['-map', '0:v', '-map', '1:a', '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod', '-var_stream_map', 'v:0,agroup:aud a:0,agroup:aud,default:yes', '-master_pl_name', 'master.m3u8', 'stream_%v.m3u8']);
  assert.match(fs.readFileSync(path.join(src, 'master.m3u8'), 'utf8'), /EXT-X-MEDIA:TYPE=AUDIO/);
  const { s, base } = await serve(src); const { m } = await mgr();
  try {
    const id = await m.add({ url: base + '/master.m3u8' });
    const r = await wait(m, id); assert.equal(r.status, 'completed', r.error);
    const info = probe(path.join(r.dir, r.fileName));
    assert.deepEqual(info.types, ['audio', 'video']);
    assert.ok(Math.abs(info.duration - 4) < 0.8, 'duration ' + info.duration);
  } finally { await m.shutdown(); s.close(); }
});

test('DASH: DRM (ContentProtection) and live manifests are refused with a clear error', async () => {
  const drm = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><Period><AdaptationSet contentType="video"><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/><Representation id="v" bandwidth="1" mimeType="video/mp4"><BaseURL>v.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;
  const live = drm.replace('type="static"', 'type="dynamic"').replace(/<ContentProtection[^>]*\/>/, '');
  const { s, base } = await serve('/nonexistent', { '/drm.mpd': drm, '/live.mpd': live }); const { m } = await mgr();
  try {
    const a = await wait(m, await m.add({ url: base + '/drm.mpd' })); assert.equal(a.status, 'error'); assert.match(a.error, /DRM/);
    const b = await wait(m, await m.add({ url: base + '/live.mpd' })); assert.equal(b.status, 'error'); assert.match(b.error, /Live/);
  } finally { await m.shutdown(); s.close(); }
});
