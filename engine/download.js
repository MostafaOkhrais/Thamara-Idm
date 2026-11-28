'use strict';
/**
 * Segmented, resumable HTTP download with dynamic segmentation.
 *
 *  - N parallel connections, each on a byte range, writing straight into one preallocated file
 *  - when a connection finishes, the largest remaining range is split in half and handed to a new connection
 *  - segment state is part of the persisted record, so a download resumes after an app restart
 *  - falls back to a single connection when the server can't do ranges
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const http = require('http');
const https = require('https');
const net = require('./net');
const { probe, reqHeaders } = require('./probe');
const { Limiter } = require('./throttle');

const MIN_INITIAL_SEG = 128 * 1024;
const MIN_SPLIT = 256 * 1024;
const MAX_CONNECTIONS = 32;

class RestartSingle extends Error {}

const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED', 'UND_ERR_SOCKET']);
function isTransient(e) {
  if (e.code === 'ENOSPC' || e.fatal || e.expired) return false;
  if (e.status) return e.status >= 500 || [408, 425, 429].includes(e.status);
  if (e.code && TRANSIENT_CODES.has(e.code)) return true;
  return /timed out|closed early|reach server|socket hang up|aborted|ECONN/i.test(e.message || '');
}
function friendlyError(e) {
  if (e.code === 'ENOSPC') return 'Disk full — free some space and resume (ENOSPC)';
  if (e.expired) return 'Link expired — refresh the download address (HTTP ' + e.status + ')';
  return e.message || String(e);
}

/** Synchronous on purpose: check + reserve must not interleave with other downloads. */
function uniquePath(dir, name, taken = new Set()) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 10000; i++) {
    const candidate = i === 0 ? name : `${base} (${i})${ext}`;
    const full = path.join(dir, candidate);
    if (taken.has(full) || fs.existsSync(full) || fs.existsSync(full + '.thamara')) continue;
    taken.add(full);
    return candidate;
  }
  return `${base}-${Date.now()}${ext}`;
}

class Download extends EventEmitter {
  /**
   * @param {object} rec persistent record
   * @param {object} ctx { getSettings(): object, globalLimiter: Limiter, takenPaths: Set }
   */
  constructor(rec, ctx) {
    super();
    this.rec = rec;
    this.ctx = ctx;
    this.workers = new Set();
    this.fh = null;
    this.stopped = true;
    this.limiter = new Limiter((rec.speedLimit || 0) * 1024);
    this.samples = [];
    this.speed = 0;
    this._ticker = null;
    this._done = null;
    this._runPromise = null;
  }

  // ---------- public API ----------
  get id() { return this.rec.id; }
  get partPath() { return path.join(this.rec.dir, this.rec.fileName) + '.thamara'; }
  get savePath() { return path.join(this.rec.dir, this.rec.fileName); }
  get running() { return !this.stopped; }

  downloaded() {
    const r = this.rec;
    if (r.status === 'completed') return r.size >= 0 ? r.size : r.downloadedBytes || 0;
    if (!r.segments || !r.segments.length) return r.downloadedBytes || 0;
    let n = 0;
    for (const s of r.segments) n += Math.max(0, s.pos - s.start);
    return n;
  }

  snapshot() {
    const r = this.rec;
    const dl = this.downloaded();
    const remaining = r.size >= 0 ? Math.max(0, r.size - dl) : -1;
    return {
      id: r.id, url: r.url, finalUrl: r.finalUrl, fileName: r.fileName, dir: r.dir, category: r.category,
      size: r.size, downloaded: dl, status: r.status, error: r.error || null, queued: !!r.queued,
      speed: this.running ? this.speed : 0,
      eta: this.running && this.speed > 0 && remaining >= 0 ? Math.round(remaining / this.speed) : -1,
      resumable: !!r.acceptRanges, connections: this.workers.size, maxConnections: r.connections,
      createdAt: r.createdAt, completedAt: r.completedAt || null, lastTry: r.lastTry || null,
      description: r.description || '', type: r.type || 'http', speedLimit: r.speedLimit || 0,
      mime: r.contentType || null, retries: r.retries || 0, queueId: r.queueId || 'main', expired: !!r.expired, autoRetries: r.autoRetries || 0,
      segments: (r.segments || []).map((s) => ({ start: s.start, end: s.end, pos: s.pos, active: this._isActive(s) })),
    };
  }

  _isActive(seg) {
    for (const w of this.workers) if (w.seg === seg) return true;
    return false;
  }

  setSpeedLimit(kbps) {
    this.rec.speedLimit = kbps || 0;
    this.limiter.setRate((kbps || 0) * 1024);
  }

  setConnections(n) {
    this.rec.connections = Math.max(1, Math.min(MAX_CONNECTIONS, n | 0));
    if (this.running) this._schedule();
  }

  /** Start or resume. Resolves when finished/paused/failed (never rejects). */
  start() {
    // A run that is already winding down (stopped but not yet finished) is followed by a fresh start.
    if (this._runPromise) return this.stopped ? this._runPromise.then(() => this.start()) : this._runPromise;
    this.stopped = false;
    this.abort = new AbortController();
    this.rec.error = null;
    this.rec.lastTry = Date.now();
    this._setStatus('connecting');
    this._startTicker();
    this._runPromise = this._main().finally(() => {
      this._stopTicker();
      this._runPromise = null;
    });
    return this._runPromise;
  }

  async pause() {
    if (this.stopped && !this._runPromise) {
      if (!['completed', 'error'].includes(this.rec.status)) this._setStatus('paused');
      return;
    }
    this.stopped = true;
    this.pausing = true;
    if (this.abort) this.abort.abort();
    for (const w of this.workers) this._killWorker(w);
    if (this._done) this._done({ paused: true });
    if (this._runPromise) await this._runPromise;
  }

  // ---------- internals ----------
  _setStatus(s) {
    if (this.rec.status === s) return;
    this.rec.status = s;
    this.emit('status', this.snapshot());
  }

  _startTicker() {
    this.samples = [];
    this.speed = 0;
    this._ticker = setInterval(() => {
      const now = Date.now();
      this.samples.push([now, this.downloaded()]);
      while (this.samples.length > 2 && now - this.samples[0][0] > 4000) this.samples.shift();
      if (this.samples.length >= 2) {
        const [t0, b0] = this.samples[0];
        const [t1, b1] = this.samples[this.samples.length - 1];
        this.speed = t1 > t0 ? Math.max(0, ((b1 - b0) / (t1 - t0)) * 1000) : 0;
      }
      this._watchdog(now);
      this.emit('progress', this.snapshot());
    }, 500);
  }

  /** Kill connections that stopped delivering data; the worker's retry logic reconnects that range only. */
  _watchdog(now) {
    const limit = (this.ctx.getSettings().stallSeconds || 15) * 1000;
    if (this.limiter.rate || this.ctx.globalLimiter.rate) return; // throttled on purpose
    for (const w of this.workers) {
      if (w.res && now - w.lastData > limit) {
        w.lastData = now;
        const e = new Error('Connection stalled');
        try { w.res.destroy(e); } catch (_) { /* ignore */ }
      }
    }
  }

  _stopTicker() {
    if (this._ticker) clearInterval(this._ticker);
    this._ticker = null;
    this.speed = 0;
  }

  _headers() {
    const r = this.rec;
    const s = this.ctx.getSettings();
    return reqHeaders({
      userAgent: (r.headers && r.headers.userAgent) || s.userAgent,
      referer: r.headers && r.headers.referer,
      cookie: r.headers && r.headers.cookie,
      headers: r.headers && r.headers.extra,
    });
  }

  _netOpts() {
    const s = this.ctx.getSettings();
    if (!this._agents) {
      const o = { keepAlive: true, maxSockets: (this.rec.connections || 8) + 2, keepAliveMsecs: 15000 };
      this._agents = { http: new http.Agent(o), https: new https.Agent(o) };
    }
    return {
      agents: this._agents,
      rejectUnauthorized: !this.ctx.getSettings().allowInsecureTls,
      proxy: s.proxy && s.proxy.enabled ? s.proxy : null,
      auth: this.rec.auth,
      timeout: (s.timeout || 30) * 1000,
      signal: this.abort.signal,
    };
  }

  async _main() {
    const r = this.rec;
    try {
      if (r.type === 'hls' || r.type === 'dash') {
        await require(r.type === 'dash' ? './dash' : './hls').run(this);
      } else {
        await this._prepare();
        if (this.stopped) throw Object.assign(new Error('paused'), { paused: true });
        await this._run();
      }
      if (this.stopped) throw Object.assign(new Error('paused'), { paused: true });
      await this._finalize();
    } catch (e) {
      const wasPause = this.stopped || e.paused || e.aborted;
      // Stop everything still running (an error in one worker must not leave others downloading).
      this.stopped = true;
      if (this.abort) this.abort.abort();
      for (const w of this.workers) this._killWorker(w);
      for (let i = 0; this.workers.size && i < 300; i++) await new Promise((r) => setTimeout(r, 10));
      await this._closeFile();
      if (wasPause) {
        this._setStatus('paused');
      } else {
        r.error = friendlyError(e);
        r.transient = isTransient(e);
        r.expired = !!e.expired;
        r.retries = (r.retries || 0) + 1;
        const st = this.ctx.getSettings();
        const willRetry = r.transient && (r.autoRetries || 0) < (st.autoRetryMax == null ? 8 : st.autoRetryMax) && !(this.ctx.closing && this.ctx.closing());
        this._setStatus(willRetry ? 'retrying' : 'error');
      }
    } finally {
      this.stopped = true;
      this.pausing = false;
      for (const a of Object.values(this._agents || {})) { try { a.destroy(); } catch (_) { /* ignore */ } }
      this._agents = null;
      this.emit('progress', this.snapshot());
      this.emit('end', this.snapshot());
    }
  }

  async _prepare() {
    const r = this.rec;
    const settings = this.ctx.getSettings();
    await fsp.mkdir(r.dir, { recursive: true });

    const resuming = r.segments && r.segments.length > 0;
    let info = null;
    if (!resuming || r.needsProbe) {
      info = await probe(r.url, { ...this._netOptsForProbe(), ...this._probeHeaderOpts() });
    } else {
      // Re-validate on resume so a changed remote file is never glued to old bytes.
      try {
        info = await probe(r.finalUrl || r.url, { ...this._netOptsForProbe(), ...this._probeHeaderOpts() });
      } catch (e) {
        if (e.aborted) throw e;
        if (e.status && e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) {
          if ([401, 403, 404, 410].includes(e.status) && r.segments.some((x) => x.pos > x.start)) e.expired = true;
          throw e;
        }
        info = null; // network trouble: try to resume with what we know
      }
    }

    if (resuming && info) {
      const sizeChanged = r.size >= 0 && info.size >= 0 && info.size !== r.size;
      const etagChanged = r.etag && info.etag && r.etag !== info.etag;
      const lmChanged = !r.etag && r.lastModified && info.lastModified && r.lastModified !== info.lastModified;
      let partMissing = false;
      try { await fsp.access(this.partPath); } catch (_) { partMissing = true; }
      if (sizeChanged || etagChanged || lmChanged || partMissing) {
        r.segments = [];
        r.restartedBecauseChanged = true;
        this.ctx.takenPaths.delete(this.savePath);
        try { await fsp.rm(this.partPath, { force: true }); } catch (_) { /* ignore */ }
      }
      if (!info.acceptRanges && r.acceptRanges) r.acceptRanges = false;
    }

    if (!r.segments || !r.segments.length) {
      if (!info) throw new Error('Unable to reach server');
      r.size = info.size;
      r.acceptRanges = info.acceptRanges && info.size > 0;
      r.etag = info.etag;
      r.lastModified = info.lastModified;
      r.contentType = info.contentType;
      r.finalUrl = info.finalUrl || r.url;
      if (!r.fileNameLocked) {
        let name = info.fileName;
        if (!r.categoryLocked && !r.dirLocked && this.ctx.resolveDir) {
          const c = this.ctx.resolveDir(name);
          r.category = c.category;
          r.dir = c.dir;
          await fsp.mkdir(r.dir, { recursive: true });
        }
        r.fileName = uniquePath(r.dir, name, this.ctx.takenPaths);
      } else if (!r.overwrite) {
        r.fileName = uniquePath(r.dir, r.fileName, this.ctx.takenPaths);
      } else this.ctx.takenPaths.add(this.savePath);
      r.downloadedBytes = 0;
      r.segments = this._initialSegments(r.size, r.acceptRanges ? r.connections : 1);
      r.needsProbe = false;
      await this._checkDisk(r.size);
      // allocate the target file
      const fh = await fsp.open(this.partPath, 'w');
      if (r.size > 0) await fh.truncate(r.size);
      this.fh = fh;
      this.emit('info', this.snapshot());
    } else {
      this.ctx.takenPaths.add(this.savePath);
      this.fh = await fsp.open(this.partPath, 'r+');
    }
    this._active = r.segments;
  }

  async _checkDisk(needed) {
    if (!(needed > 0)) return;
    try {
      const st = await fsp.statfs(this.rec.dir);
      const free = Number(st.bavail) * Number(st.bsize);
      if (free < needed + 8 * 1024 * 1024) {
        const e = new Error(`Not enough disk space: need ${needed} bytes, ${free} free`);
        e.code = 'ENOSPC';
        throw e;
      }
    } catch (e) { if (e.code === 'ENOSPC') throw e; /* statfs unsupported: carry on */ }
  }

  _probeHeaderOpts() {
    const h = this._headers();
    return { headers: h, userAgent: undefined };
  }

  _netOptsForProbe() {
    const o = this._netOpts();
    return { proxy: o.proxy, auth: o.auth, timeout: o.timeout, signal: o.signal, hostKeys: this.ctx.hostKeys, insecureTls: !!this.ctx.getSettings().allowInsecureTls };
  }

  _initialSegments(size, conns) {
    if (size === 0) return [];
    if (size < 0) return [{ start: 0, end: -1, pos: 0, tries: 0 }];
    const n = Math.max(1, Math.min(conns, Math.floor(size / MIN_INITIAL_SEG) || 1));
    const part = Math.floor(size / n);
    const segs = [];
    for (let i = 0; i < n; i++) {
      const start = i * part;
      const end = i === n - 1 ? size - 1 : start + part - 1;
      segs.push({ start, end, pos: start, tries: 0 });
    }
    return segs;
  }

  _run() {
    const r = this.rec;
    r.segments.forEach((s) => { s.tries = 0; });
    this._maxConns = r.acceptRanges ? r.connections : 1;
    this._setStatus('downloading');
    return new Promise((resolve, reject) => {
      this._done = (res) => {
        this._done = null;
        if (res && res.error) reject(res.error);
        else resolve(res);
      };
      this._schedule();
    });
  }

  _remaining(seg) { return seg.end < 0 ? Infinity : seg.end - seg.pos + 1; }

  _schedule() {
    if (this.stopped || !this._done || this._restarting) return;
    const r = this.rec;
    // 1) start pending segments
    while (this.workers.size < this._maxConns) {
      const pending = r.segments.find((s) => this._remaining(s) > 0 && !this._isActive(s));
      if (pending) { this._startWorker(pending); continue; }
      // 2) dynamic segmentation: split the biggest running range
      if (!r.acceptRanges || r.size < 0) break;
      let best = null;
      for (const w of this.workers) {
        const rem = this._remaining(w.seg);
        if (!best || rem > this._remaining(best.seg)) best = w;
      }
      if (!best || this._remaining(best.seg) < MIN_SPLIT * 2) break;
      const seg = best.seg;
      const mid = seg.pos + Math.floor(this._remaining(seg) / 2);
      const ns = { start: mid, end: seg.end, pos: mid, tries: 0 };
      seg.end = mid - 1;
      r.segments.splice(r.segments.indexOf(seg) + 1, 0, ns);
      this._startWorker(ns);
    }
    if (this.workers.size === 0 && !r.segments.some((s) => this._remaining(s) > 0)) {
      this._done({ complete: true });
    }
  }

  _startWorker(seg) {
    const w = { seg, req: null, res: null, killed: false, lastData: Date.now(), sawData: false };
    this.workers.add(w);
    this._worker(w)
      .catch((e) => {
        if (this.stopped || e.aborted || w.killed) return;
        if (e instanceof RestartSingle) {
          // Drop this worker *before* restarting, otherwise _restartSingle would wait on it forever.
          this.workers.delete(w);
          this._restartSingle();
          return;
        }
        if (this._done) this._done({ error: e });
      })
      .finally(() => {
        this.workers.delete(w);
        this._schedule();
      });
  }

  _killWorker(w) {
    w.killed = true;
    try { if (w.res) w.res.destroy(); } catch (_) { /* ignore */ }
    try { if (w.req) w.req.destroy(); } catch (_) { /* ignore */ }
  }

  async _restartSingle() {
    if (this._restarting) return;
    this._restarting = true;
    try {
      for (const w of this.workers) this._killWorker(w);
      // wait for the other workers to unwind (bounded, they were just destroyed)
      for (let i = 0; this.workers.size && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
      if (this.stopped) return;
      const r = this.rec;
      r.acceptRanges = false;
      r.segments = [{ start: 0, end: r.size >= 0 ? r.size - 1 : -1, pos: 0, tries: 0 }];
      this._maxConns = 1;
      this.samples = [];
    } finally {
      this._restarting = false;
    }
    this._schedule();
  }

  async _worker(w) {
    const seg = w.seg;
    const maxRetries = this.ctx.getSettings().retries == null ? 6 : this.ctx.getSettings().retries;
    for (;;) {
      if (this.stopped || w.killed) throw Object.assign(new Error('killed'), { aborted: true });
      try {
        await this._fetchSegment(w);
        seg.softTries = 0;
        return;
      } catch (e) {
        if (e instanceof RestartSingle || e.aborted || this.stopped || w.killed) throw e;
        const limited = [403, 429, 503].includes(e.status) && this.workers.size > 1 && this._maxConns > 1 && !w.sawData;
        if (limited) {
          // The server dislikes this many parallel sockets: give this slot up and keep the range for later.
          this._maxConns = Math.max(1, this.workers.size - 1);
          this.emit('retry', { id: this.id, error: `connection limit (${e.status}) -> ${this._maxConns} connections`, tries: seg.tries });
          await net.sleep(250, this.abort.signal);
          return;
        }
        // A 403 can be a connection limit or our own just-closed sockets still being counted: retry a few times
        // before concluding the link is really forbidden/expired.
        if (e.status === 403 && (seg.softTries || 0) < 3) {
          seg.softTries = (seg.softTries || 0) + 1;
          this.emit('retry', { id: this.id, error: 'HTTP 403, retrying', tries: seg.softTries });
          await net.sleep(400 * 2 ** seg.softTries, this.abort.signal);
          continue;
        }
        if (e.fatal) throw e;
        if (e.progress) seg.tries = 0;
        seg.tries++;
        if (seg.tries > maxRetries) throw e;
        this.emit('retry', { id: this.id, error: e.message, tries: seg.tries });
        const retryAfter = e.retryAfter ? e.retryAfter * 1000 : 0;
        await net.sleep(Math.min(20000, Math.max(retryAfter, 400 * 2 ** (seg.tries - 1))), this.abort.signal);
      }
    }
  }

  async _fetchSegment(w) {
    const r = this.rec;
    const seg = w.seg;
    const ranged = r.acceptRanges && r.size > 0;
    const headers = this._headers();
    if (ranged) {
      headers.Range = `bytes=${seg.pos}-${seg.end}`;
      const validator = r.etag && !/^W\//.test(r.etag) ? r.etag : r.lastModified;
      if (validator && seg.pos > 0) headers['If-Range'] = validator;
    } else {
      seg.pos = seg.start; // a non-ranged GET always starts at the beginning
    }
    w.lastData = Date.now();
    const curUrl = r.finalUrl || r.url;
    const isFtp = /^(ftps?|sftp):/i.test(curUrl);
    const st0 = this.ctx.getSettings();
    const { res, req, statusCode: ftpStatus } = isFtp
      ? await (/^sftp:/i.test(curUrl) ? require('./sftp') : require('./ftp')).open(curUrl, { pos: ranged ? seg.pos : 0, auth: this.rec.auth, timeout: this._netOpts().timeout, insecure: !!st0.allowInsecureTls, hostKeys: this.ctx.hostKeys })
      : await net.open(r.finalUrl || r.url, { ...this._netOpts(), headers });
    w.lastData = Date.now();
    w.res = res;
    w.req = req;
    const sc = isFtp ? ftpStatus : res.statusCode;
    if (sc >= 400 || sc === 416) {
      res.resume();
      const e = new net.HttpError(sc);
      const ra = parseInt(res.headers['retry-after'], 10);
      if (ra > 0) e.retryAfter = Math.min(ra, 60);
      if (sc === 416 && ranged) throw new RestartSingle();
      if ([401, 403, 404, 410].includes(sc) && (seg.pos > seg.start || this.rec.downloadedBytes > 0 || this.rec.segments.some((x) => x.pos > x.start))) e.expired = true;
      if (sc >= 400 && sc < 500 && ![408, 425, 429].includes(sc)) e.fatal = true;
      throw e;
    }
    if (ranged && !isFtp) {
      if (sc === 200) {
        // server ignored the range, or the file changed under If-Range
        res.destroy();
        throw new RestartSingle();
      }
      const m = /bytes\s+(\d+)-/.exec(res.headers['content-range'] || '');
      if (sc === 206 && m && parseInt(m[1], 10) !== seg.pos) throw new Error('Unexpected range offset');
    } else if (sc !== 200 && sc !== 206) {
      res.destroy();
      throw new Error(`Unexpected status ${sc}`);
    }

    let got = 0;
    // Coalesce small network chunks into large sequential writes (big throughput win).
    const FLUSH_AT = 1024 * 1024;
    let pending = [], pendingLen = 0, lastFlush = Date.now();
    const flush = async () => {
      if (!pendingLen) return;
      let buf = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingLen);
      pending = []; pendingLen = 0; lastFlush = Date.now();
      if (seg.end >= 0) {
        const room = seg.end - seg.pos + 1; // range may have shrunk after a dynamic split
        if (room <= 0) return;
        if (buf.length > room) buf = buf.subarray(0, room);
      }
      await this.fh.write(buf, 0, buf.length, seg.pos);
      // A split may have shrunk seg.end while the write was in flight: never count past the range.
      seg.pos = seg.end >= 0 ? Math.min(seg.pos + buf.length, seg.end + 1) : seg.pos + buf.length;
      got += buf.length;
      this.rec.downloadedBytes = (this.rec.downloadedBytes || 0) + buf.length;
    };
    try {
      for await (const chunk of res) {
        if (this.stopped || w.killed) break;
        let buf = chunk;
        if (seg.end >= 0) {
          const room = seg.end - (seg.pos + pendingLen) + 1;
          if (room <= 0) break;
          if (buf.length > room) buf = buf.subarray(0, room);
        }
        if (this.ctx.globalLimiter.rate) await this.ctx.globalLimiter.take(buf.length);
        if (this.limiter.rate) await this.limiter.take(buf.length);
        if (this.stopped || w.killed) break;
        pending.push(buf); pendingLen += buf.length;
        this._lastData = Date.now(); w.lastData = this._lastData; w.sawData = true;
        const slow = this.ctx.globalLimiter.rate || this.limiter.rate;
        if (pendingLen >= (slow ? 64 * 1024 : FLUSH_AT) || Date.now() - lastFlush > 250) await flush(); // time-based flush keeps resume state fresh
        if (seg.end >= 0 && seg.pos > seg.end) break;
      }
      await flush(); // also on pause: keep every received byte
    } catch (e) {
      try { await flush(); } catch (_) { /* ignore */ }
      if (this.stopped || w.killed) throw Object.assign(new Error('killed'), { aborted: true });
      e.progress = got > 0;
      throw e;
    } finally {
      try { res.destroy(); } catch (_) { /* ignore */ }
    }
    if (this.stopped || w.killed) throw Object.assign(new Error('killed'), { aborted: true });
    if (seg.end >= 0) {
      if (seg.pos <= seg.end) {
        const e = new Error('Connection closed early');
        e.progress = got > 0;
        throw e;
      }
    } else {
      // unknown length: whatever arrived is the file
      r.size = seg.pos;
      seg.end = seg.pos - 1;
    }
    return got;
  }

  async _closeFile() {
    if (this.fh) {
      try { await this.fh.close(); } catch (_) { /* ignore */ }
      this.fh = null;
    }
  }

  async _finalize() {
    const r = this.rec;
    if (r.size >= 0) {
      const total = r.segments.reduce((a, s) => a + Math.max(0, s.pos - s.start), 0);
      if (total !== r.size) throw new Error(`Size mismatch (${total} of ${r.size})`);
    } else {
      r.size = r.segments.reduce((a, s) => a + Math.max(0, s.pos - s.start), 0);
    }
    if (this.fh) {
      try { await this.fh.sync(); } catch (_) { /* ignore */ }
    }
    await this._closeFile();
    if (r.checksum && r.checksum.value) {
      const actual = await hashFile(this.partPath, r.checksum.algo || 'sha256');
      if (actual.toLowerCase() !== String(r.checksum.value).toLowerCase()) {
        throw new Error(`Checksum mismatch (${r.checksum.algo || 'sha256'})`);
      }
    }
    let target = this.savePath;
    if (r.overwrite) {
      try { await fsp.rm(target, { force: true }); } catch (_) { /* ignore */ }
    } else {
      try {
        await fsp.access(target);
        this.ctx.takenPaths.delete(target);
        r.fileName = uniquePath(r.dir, r.fileName, this.ctx.takenPaths);
        target = this.savePath;
      } catch (_) { /* free */ }
    }
    await fsp.rename(this.partPath, target);
    if (r.lastModified) {
      const d = new Date(r.lastModified);
      if (!Number.isNaN(d.getTime())) { try { await fsp.utimes(target, new Date(), d); } catch (_) { /* ignore */ } }
    }
    this.ctx.takenPaths.delete(target);
    r.completedAt = Date.now();
    r.queued = false;
    r.segments = r.segments.map((s) => ({ ...s, pos: s.end + 1 }));
    this._setStatus('completed');
  }
}

function hashFile(file, algo) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

module.exports = { Download, hashFile, uniquePath, MAX_CONNECTIONS };
