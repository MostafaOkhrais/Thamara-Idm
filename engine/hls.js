'use strict';
/**
 * Basic HLS (m3u8) downloader: picks the best variant of a master playlist, downloads media
 * segments in parallel, supports AES-128 and fMP4 init segments, and appends them in order to one file.
 */
const fsp = require('fs').promises;
const crypto = require('crypto');
const net = require('./net');

function parseAttrs(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(line))) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}

async function loadPlaylist(url, opts) {
  const { text } = await net.getText(url, opts);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new Error('Not an HLS playlist');
  const base = new URL(url);
  if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
    let best = null;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
        const a = parseAttrs(lines[i].slice(lines[i].indexOf(':') + 1));
        const uri = lines[i + 1];
        const bw = parseInt(a.BANDWIDTH || '0', 10);
        if (uri && !uri.startsWith('#') && (!best || bw > best.bw)) best = { bw, uri: new URL(uri, base).href };
      }
    }
    if (!best) throw new Error('No variants in master playlist');
    return loadPlaylist(best.uri, opts);
  }
  const segs = [];
  let key = null, map = null, seq = 0, dur = 0, encrypted = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = parseInt(l.split(':')[1], 10) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(l.slice(11));
      if (a.METHOD === 'NONE') key = null;
      else if (a.METHOD === 'AES-128') { key = { uri: new URL(a.URI, base).href, iv: a.IV || null }; encrypted = true; }
      else throw new Error(`Unsupported HLS encryption: ${a.METHOD}`);
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(l.slice(11));
      map = new URL(a.URI, base).href;
    } else if (l.startsWith('#EXTINF:')) {
      dur = parseFloat(l.slice(8)) || 0;
    } else if (!l.startsWith('#')) {
      segs.push({ url: new URL(l, base).href, seq: seq + segs.length, key, dur });
    }
  }
  return { segs, map, encrypted, isFmp4: !!map };
}

async function run(dl) {
  const r = dl.rec;
  const opts = { ...dl._netOpts(), headers: dl._headers() };
  await fsp.mkdir(r.dir, { recursive: true });
  const pl = await loadPlaylist(r.url, opts);
  if (!pl.segs.length) throw new Error('Empty playlist');
  if (!r.fileNameLocked || !/\.(ts|mp4|m4s)$/i.test(r.fileName)) {
    r.fileName = r.fileName.replace(/\.m3u8?$/i, '').replace(/\.[^.]+$/, (m) => (m.length < 6 ? '' : m)) + (pl.isFmp4 ? '.mp4' : '.ts');
  }
  const { uniquePath } = require('./download');
  r.fileName = uniquePath(r.dir, r.fileName, dl.ctx.takenPaths);
  r.acceptRanges = false;
  r.size = -1;
  r.segments = [{ start: 0, end: -1, pos: 0 }];
  dl.fh = await fsp.open(dl.partPath, 'w');
  dl._setStatus('downloading');

  const keyCache = new Map();
  const getKey = async (k) => {
    if (!keyCache.has(k.uri)) keyCache.set(k.uri, net.getBuffer(k.uri, opts));
    return keyCache.get(k.uri);
  };
  const fetchSeg = async (s) => {
    for (let attempt = 0; ; attempt++) {
      try {
        let buf = await net.getBuffer(s.url, opts);
        if (s.key) {
          const key = await getKey(s.key);
          const iv = s.key.iv ? Buffer.from(s.key.iv.replace(/^0x/i, '').padStart(32, '0'), 'hex')
            : Buffer.concat([Buffer.alloc(12), Buffer.from([(s.seq >>> 24) & 255, (s.seq >>> 16) & 255, (s.seq >>> 8) & 255, s.seq & 255])]);
          const d = crypto.createDecipheriv('aes-128-cbc', key, iv);
          buf = Buffer.concat([d.update(buf), d.final()]);
        }
        return buf;
      } catch (e) {
        if (dl.stopped || e.aborted) throw e;
        if (attempt >= 4) throw e;
        await net.sleep(500 * 2 ** attempt, dl.abort.signal);
      }
    }
  };

  let offset = 0;
  if (pl.map) {
    const b = await net.getBuffer(pl.map, opts);
    await dl.fh.write(b, 0, b.length, 0);
    offset = b.length;
  }
  const total = pl.segs.length;
  const conc = Math.max(1, Math.min(r.connections || 8, 16));
  const results = new Array(total);
  let next = 0, written = 0, failed = null;
  const waiters = [];
  const notify = () => waiters.splice(0).forEach((f) => f());

  const workers = Array.from({ length: conc }, async () => {
    while (!dl.stopped && !failed) {
      // keep bounded look-ahead so memory stays small
      if (next - written > conc * 2) { await new Promise((res) => waiters.push(res)); continue; }
      const i = next++;
      if (i >= total) return;
      try {
        const buf = await fetchSeg(pl.segs[i]);
        await dl.ctx.globalLimiter.take(buf.length);
        await dl.limiter.take(buf.length);
        results[i] = buf;
      } catch (e) { failed = e; }
      notify();
    }
  });
  const writer = (async () => {
    while (written < total && !failed && !dl.stopped) {
      if (results[written]) {
        const b = results[written];
        results[written] = null;
        await dl.fh.write(b, 0, b.length, offset);
        offset += b.length;
        written++;
        r.segments[0].pos = offset;
        // estimated size for progress display
        r.estSize = Math.round((offset / written) * total);
        notify();
      } else {
        await new Promise((res) => { waiters.push(res); setTimeout(res, 200); });
      }
    }
  })();
  await Promise.all([...workers, writer]);
  if (failed) throw failed;
  if (dl.stopped) throw Object.assign(new Error('paused'), { paused: true });
  r.size = offset;
  r.segments = [{ start: 0, end: offset - 1, pos: offset }];
}

module.exports = { run, loadPlaylist };
