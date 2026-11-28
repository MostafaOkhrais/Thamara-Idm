'use strict';
/** Shared segment downloader for HLS and DASH tracks. */
const fsp = require('fs').promises;
const crypto = require('crypto');
const net = require('./net');

/**
 * Download `segs` (+ optional init segment) in parallel and append them in order to `outPath`.
 * seg: { url, seq?, key?:{uri,iv}, range?:'a-b' }   prog: shared { totalSegs, doneSegs, bytes } for progress.
 */
async function downloadTrack(dl, { segs, init, outPath, prog }) {
  const opts = () => ({ ...dl._netOpts(), headers: dl._headers() });
  const keyCache = new Map();
  const getKey = (k) => { if (!keyCache.has(k.uri)) keyCache.set(k.uri, net.getBuffer(k.uri, opts())); return keyCache.get(k.uri); };
  const get = (s) => net.getBuffer(s.url, s.range ? { ...opts(), headers: { ...dl._headers(), Range: `bytes=${s.range}` } } : opts());
  const fetchSeg = async (s) => {
    for (let attempt = 0; ; attempt++) {
      try {
        let buf = await get(s);
        if (s.key) {
          const key = await getKey(s.key);
          const seq = s.seq || 0;
          const iv = s.key.iv ? Buffer.from(s.key.iv.replace(/^0x/i, '').padStart(32, '0'), 'hex')
            : Buffer.concat([Buffer.alloc(12), Buffer.from([(seq >>> 24) & 255, (seq >>> 16) & 255, (seq >>> 8) & 255, seq & 255])]);
          const d = crypto.createDecipheriv('aes-128-cbc', key, iv);
          buf = Buffer.concat([d.update(buf), d.final()]);
        }
        return buf;
      } catch (e) {
        if (dl.stopped || e.aborted) throw e;
        if (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) throw e;
        if (attempt >= 4) throw e;
        await net.sleep(500 * 2 ** attempt, dl.abort.signal);
      }
    }
  };
  const fh = await fsp.open(outPath, 'w');
  try {
    let offset = 0;
    if (init) { const b = await get(init); await fh.write(b, 0, b.length, 0); offset = b.length; prog.bytes += b.length; }
    const total = segs.length;
    const conc = Math.max(1, Math.min(dl.rec.connections || 8, 16));
    const results = new Array(total);
    let next = 0, written = 0, failed = null;
    const waiters = [];
    const notify = () => waiters.splice(0).forEach((f) => f());
    const workers = Array.from({ length: conc }, async () => {
      while (!dl.stopped && !failed) {
        if (next - written > conc * 2) { await new Promise((res) => waiters.push(res)); continue; }
        const i = next++;
        if (i >= total) return;
        try {
          const buf = await fetchSeg(segs[i]);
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
          const b = results[written]; results[written] = null;
          await fh.write(b, 0, b.length, offset);
          offset += b.length; written++; prog.doneSegs++; prog.bytes += b.length;
          prog.report();
          notify();
        } else await new Promise((res) => { waiters.push(res); setTimeout(res, 200); });
      }
    })();
    await Promise.all([...workers, writer]);
    if (failed) throw failed;
    if (dl.stopped) throw Object.assign(new Error('paused'), { paused: true });
    return offset;
  } finally { await fh.close(); }
}

/** Progress tracker for one or more tracks: estimates total size from the average segment so far. */
function makeProgress(dl, totalSegs) {
  const r = dl.rec;
  const prog = {
    totalSegs, doneSegs: 0, bytes: 0,
    report() {
      const est = this.doneSegs ? Math.max(this.bytes, Math.round((this.bytes / this.doneSegs) * this.totalSegs)) : 0;
      r.size = est || -1;
      r.segments = [{ start: 0, end: est ? est - 1 : -1, pos: Math.min(this.bytes, est || this.bytes) }];
    },
  };
  return prog;
}

module.exports = { downloadTrack, makeProgress };
