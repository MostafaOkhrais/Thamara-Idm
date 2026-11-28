'use strict';
/** Shared segment downloader for HLS and DASH tracks — resumable (segment count + byte offset are persisted). */
const fsp = require('fs').promises;
const crypto = require('crypto');
const net = require('./net');

const sigOf = (urls) => crypto.createHash('sha1').update(urls.map((u) => u.split('?')[0]).join('\n')).digest('hex');

/**
 * Download `segs` (+ optional init segment) in parallel and append them in order to `outPath`.
 * seg: { url, seq?, key?:{uri,iv}, range?:'a-b', single?:true }.
 * `state` ({ done, bytes, initDone }) lives in the persisted record: on resume the file is truncated back to
 * `bytes`, finished segments are skipped, and the rest continues from there.
 */
async function downloadTrack(dl, { segs, init, outPath, prog, state }) {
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

  const total = segs.length;
  let resume = state.done > 0 || state.initDone || state.bytes > 0;
  if (resume) { try { const st = await fsp.stat(outPath); if (st.size < state.bytes) resume = false; } catch (_) { resume = false; } }
  if (!resume) { state.done = 0; state.bytes = 0; state.initDone = false; }
  const fh = await fsp.open(outPath, resume ? 'r+' : 'w');
  try {
    if (resume) await fh.truncate(state.bytes); // drop anything written after the last recorded segment
    let offset = state.bytes;
    prog.doneSegs += state.done; prog.bytes += state.bytes;

    // One self-contained file (DASH BaseURL / SegmentBase): stream to disk with Range resume, never buffer it in memory.
    if (total === 1 && segs[0].single && !init) {
      if (state.done >= 1) return offset;
      const s = segs[0];
      for (let attempt = 0; ; attempt++) {
        try {
          const headers = { ...dl._headers() };
          if (offset > 0) headers.Range = `bytes=${offset}-`;
          const { res, req } = await net.open(s.url, { ...dl._netOpts(), headers });
          if (res.statusCode >= 400) { res.resume(); throw new net.HttpError(res.statusCode); }
          if (offset > 0 && res.statusCode !== 206) { offset = 0; prog.bytes -= state.bytes; state.bytes = 0; await fh.truncate(0); } // server ignored Range: restart
          const len = parseInt(res.headers['content-length'] || '0', 10);
          if (len > 0) prog.fixedTotal = offset + len;
          try {
            for await (const chunk of res) {
              if (dl.stopped) break;
              await dl.ctx.globalLimiter.take(chunk.length); await dl.limiter.take(chunk.length);
              await fh.write(chunk, 0, chunk.length, offset);
              offset += chunk.length; state.bytes = offset; prog.bytes += chunk.length; prog.report();
            }
          } finally { try { req.destroy(); } catch (_) { /* ignore */ } }
          if (dl.stopped) throw Object.assign(new Error('paused'), { paused: true });
          state.done = 1; prog.doneSegs += 1; prog.report();
          return offset;
        } catch (e) {
          if (dl.stopped || e.aborted || e.paused) throw e;
          if (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) throw e;
          if (attempt >= 4) throw e;
          await net.sleep(500 * 2 ** attempt, dl.abort.signal);
        }
      }
    }

    if (init && !state.initDone) { const b = await get(init); await fh.write(b, 0, b.length, offset); offset += b.length; state.bytes = offset; state.initDone = true; prog.bytes += b.length; }
    const base = state.done;
    const conc = Math.max(1, Math.min(dl.rec.connections || 8, 16));
    const results = new Array(total);
    let next = base, written = base, failed = null;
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
          offset += b.length; written++;
          state.done = written; state.bytes = offset; // persisted with the record: this is the resume point
          prog.doneSegs++; prog.bytes += b.length;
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
  return {
    totalSegs, doneSegs: 0, bytes: 0, fixedTotal: 0,
    report() {
      const est = this.fixedTotal || (this.doneSegs ? Math.max(this.bytes, Math.round((this.bytes / this.doneSegs) * this.totalSegs)) : 0);
      r.size = est || -1;
      r.segments = [{ start: 0, end: est ? est - 1 : -1, pos: Math.min(this.bytes, est || this.bytes) }];
    },
  };
}

/** Persisted resume state for a media (HLS/DASH) download; reset when the playlist changed. */
function mediaState(rec, urls) {
  const sig = sigOf(urls);
  if (!rec.media || rec.media.sig !== sig) rec.media = { sig, v: { done: 0, bytes: 0, initDone: false }, a: { done: 0, bytes: 0, initDone: false }, stage: 'download' };
  return rec.media;
}

module.exports = { downloadTrack, makeProgress, mediaState, sigOf };
