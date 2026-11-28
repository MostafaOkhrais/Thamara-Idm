'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { Manager } = require('../engine/manager');
const { ffmpegPath } = require('../engine/ffmpeg');

const ff = ffmpegPath();
const has = (bin) => { try { execFileSync(bin, ['-version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } };
const HAVE_PROBE = has('ffprobe');
const skipNoProbe = HAVE_PROBE ? false : 'ffprobe not installed (CI installs ffmpeg)';
const GEN = fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : ff; // generating audio groups needs a newer ffmpeg than the bundled one
const gen = (dir, args) => execFileSync(GEN, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', GEN === ff ? 'mpeg4' : 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...args], { cwd: dir });
function serve(dir, overrides = {}, delay = 0, log = []) {
  const s = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    log.push({ p, range: req.headers.range });
    if (overrides[p]) { res.setHeader('Content-Type', 'application/dash+xml'); return res.end(overrides[p]); }
    const f = path.join(dir, p);
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const buf = fs.readFileSync(f); const mm = /bytes=(\d+)-/.exec(req.headers.range || '');
    if (mm && /single/.test(p)) { const st = +mm[1]; res.writeHead(206, { 'Content-Range': `bytes ${st}-${buf.length - 1}/${buf.length}`, 'Content-Length': buf.length - st }); return setTimeout(() => res.end(buf.subarray(st)), delay); }
    if (/single/.test(p)) { res.writeHead(200, { 'Content-Length': buf.length }); const half = Math.floor(buf.length / 2); res.write(buf.subarray(0, half)); return setTimeout(() => res.end(buf.subarray(half)), delay * 3); }
    setTimeout(() => res.end(buf), delay);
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

test('DASH: separate video + audio tracks are downloaded and merged into one playable mp4', { skip: skipNoProbe }, async () => {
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

test('HLS: master playlist with a separate audio rendition is merged', { skip: skipNoProbe || (!fs.existsSync('/usr/bin/ffmpeg') && 'needs a newer ffmpeg than the bundled one to generate audio groups') }, async () => {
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

test('DASH: pause and resume continues from the written segments; result is a valid merged mp4', { skip: skipNoProbe }, async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'th-dsrc-')); gen(src, ['-f', 'dash', '-seg_duration', '0.5', 'manifest.mpd']);
  const log = []; const { s, base } = await serve(src, {}, 250, log); const { m } = await mgr();
  try {
    const id = await m.add({ url: base + '/manifest.mpd', connections: 1 });
    await new Promise((r) => setTimeout(r, 1100)); await m.pause(id);
    const rec = m.downloads.get(id).rec; assert.equal(m.get(id).status, 'paused');
    const done = rec.media.v.done; assert.ok(done >= 1, 'some segments done: ' + done);
    const fetchedBefore = log.filter((l) => /chunk-stream0/.test(l.p)).length;
    m.start(id);
    const r = await wait(m, id); assert.equal(r.status, 'completed', r.error);
    const info = probe(path.join(r.dir, r.fileName)); assert.deepEqual(info.types, ['audio', 'video']);
    const total = new Set(log.filter((l) => /chunk-stream0/.test(l.p)).map((l) => l.p)).size;
    const fetchedAfter = log.filter((l) => /chunk-stream0/.test(l.p)).length - fetchedBefore;
    assert.ok(fetchedAfter <= total - done + 1, `re-fetched finished video segments (after=${fetchedAfter}, total=${total}, done=${done})`);
  } finally { await m.shutdown(); s.close(); }
});

test('DASH: a single-file representation is streamed to disk and resumed with Range (not buffered in memory)', { skip: skipNoProbe }, async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'th-dsrc-'));
  execFileSync(GEN, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=duration=3', '-c:v', GEN === ff ? 'mpeg4' : 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', 'single.mp4'], { cwd: src });
  const mpd = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT3S"><Period><AdaptationSet contentType="video"><Representation id="v" bandwidth="500000" mimeType="video/mp4"><BaseURL>single.mp4</BaseURL><SegmentBase indexRange="0-0"/></Representation></AdaptationSet></Period></MPD>`;
  const log = []; const { s, base } = await serve(src, { '/single.mpd': mpd }, 300, log); const { m } = await mgr();
  try {
    const id = await m.add({ url: base + '/single.mpd' });
    await new Promise((r) => setTimeout(r, 450)); await m.pause(id);
    assert.ok(m.downloads.get(id).rec.media.v.bytes > 0, 'partial bytes recorded');
    m.start(id);
    const r = await wait(m, id); assert.equal(r.status, 'completed', r.error);
    assert.ok(log.some((l) => /single\.mp4/.test(l.p) && /^bytes=\d+-$/.test(l.range || '') && l.range !== 'bytes=0-'), 'resumed with a Range request: ' + JSON.stringify(log.filter((l) => /single/.test(l.p))));
    assert.deepEqual(probe(path.join(r.dir, r.fileName)).types, ['audio', 'video']);
  } finally { await m.shutdown(); s.close(); }
});
