'use strict';
/**
 * Local bridge for the browser extension.
 * Security: binds to 127.0.0.1 only, requires a pairing token (X-Thamara-Token), validates Host header
 * (DNS-rebinding), and only allows CORS from browser-extension origins — never from web pages.
 */
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const DEFAULT_PORT = 9614;

class Bridge extends EventEmitter {
  constructor(manager, { token, port = DEFAULT_PORT, version = '1.0.0' } = {}) {
    super();
    this.manager = manager;
    this.token = token || crypto.randomBytes(24).toString('hex');
    this.port = port;
    this.version = version;
    this.server = null;
    this.pairs = new Map(); // id -> { origin, status, at }
    this.pairLog = [];
    this.declined = new Map(); // origin -> time: denied or ignored, not asked again for a while
    this.declineMs = 5 * 60 * 1000;
  }

  // ---- one-click pairing: the extension asks, the user approves inside the app ----
  _pairStart(origin) {
    const now = Date.now();
    for (const [id, p] of this.pairs) if (now - p.at > 120000) { if (p.status === 'pending') this.declined.set(p.origin, now); this.pairs.delete(id); } // ignored = declined
    const d = this.declined.get(origin);
    if (d && now - d < this.declineMs) throw Object.assign(new Error('pairing was declined recently'), { code: 429 });
    this.pairLog = this.pairLog.filter((t) => now - t < 60000);
    if (this.pairLog.length >= 6) throw Object.assign(new Error('too many pairing requests'), { code: 429 });
    for (const [id, p] of this.pairs) if (p.origin === origin && p.status === 'pending') return id; // one pending per origin
    this.pairLog.push(now);
    const id = crypto.randomBytes(16).toString('hex');
    this.pairs.set(id, { origin, status: 'pending', at: now });
    this.emit('pair-request', { id, origin });
    return id;
  }

  decidePair(id, allow) {
    const p = this.pairs.get(id);
    if (!p || p.status !== 'pending') return false;
    p.status = allow ? 'approved' : 'denied';
    if (!allow) this.declined.set(p.origin, Date.now());
    return true;
  }

  _tokenOk(t) {
    if (typeof t !== 'string') return false;
    const a = Buffer.from(t), b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  start() {
    this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => {
      this._json(res, 500, { error: e.message });
    }));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  stop() { return new Promise((r) => (this.server ? this.server.close(() => r()) : r())); }

  _json(res, code, obj, cors) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...(cors || {}) });
    res.end(body);
  }

  async _body(req) {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 1024 * 1024) throw new Error('Body too large'); chunks.push(c); }
    if (!chunks.length) return {};
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  async _handle(req, res) {
    // DNS-rebinding guard
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return this._json(res, 403, { error: 'bad host' });
    const origin = req.headers.origin;
    const extOrigin = origin && /^(chrome-extension|moz-extension|safari-web-extension|edge-extension):\/\//.test(origin);
    if (origin && !extOrigin) return this._json(res, 403, { error: 'origin not allowed' });
    const cors = extOrigin ? {
      'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
      'Access-Control-Allow-Headers': 'content-type, x-thamara-token', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    } : {};
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    // Pairing endpoints are reachable without a token, but ONLY from a browser-extension origin.
    if (req.url.startsWith('/pair')) {
      // POST must carry an extension Origin. Polling is authorised by the unguessable 128-bit pairing id that only
      // the POST caller received (Chrome omits Origin on same-permission GETs from extensions, so it cannot be required).
      if (req.method === 'POST' && !extOrigin) return this._json(res, 403, { error: 'extension origin required' });
      if (req.method === 'POST' && req.url === '/pair') {
        try { return this._json(res, 200, { id: this._pairStart(origin) }, cors); } catch (e) { return this._json(res, e.code || 500, { error: e.message }, cors); }
      }
      const m = /^\/pair\/([0-9a-f]{32})$/.exec(req.url);
      const p = m && this.pairs.get(m[1]);
      if (req.method === 'GET' && p) {
        if (p.status === 'approved') { this.pairs.delete(m[1]); return this._json(res, 200, { status: 'approved', token: this.token, version: this.version }, cors); }
        if (p.status === 'denied') { this.pairs.delete(m[1]); return this._json(res, 200, { status: 'denied' }, cors); }
        return this._json(res, 200, { status: 'pending' }, cors);
      }
      return this._json(res, 404, { error: 'unknown pairing' }, cors);
    }
    if (!this._tokenOk(req.headers['x-thamara-token'])) return this._json(res, 401, { error: 'invalid token' }, cors);
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    const ok = (o) => this._json(res, 200, o, cors);

    if (req.method === 'GET' && p === '/ping') return ok({ app: 'thamara-dm', version: this.version });
    if (req.method === 'GET' && p === '/settings') {
      const s = this.manager.settings;
      return ok({ captureExtensions: s.captureExtensions, captureMinSizeKB: s.captureMinSizeKB, captureAll: !!s.captureAll, excludeSites: s.excludeSites || [], language: s.language });
    }
    if (req.method === 'GET' && p === '/downloads') return ok({ downloads: this.manager.list() });
    if (req.method === 'POST' && (p === '/add' || p === '/media')) {
      const b = await this._body(req);
      if (!/^(https?|ftps?|sftp):\/\//i.test(String(b.url || ''))) return this._json(res, 400, { error: 'invalid url' }, cors);
      const payload = {
        url: b.url, fileName: b.fileName || undefined, size: b.size,
        headers: { referer: b.referer, cookie: b.cookie, userAgent: b.userAgent },
        type: p === '/media' && ['hls', 'dash'].includes(b.type) ? b.type : undefined,
        silent: !!b.silent, kind: p === '/media' ? 'media' : 'download', pageTitle: b.pageTitle,
      };
      // "Refresh address" mode: a captured download matching a paused item whose link expired updates that item.
      const stale = this.manager.list().find((d) => d.expired && b.fileName && d.fileName === b.fileName);
      if (stale) {
        try { await this.manager.refreshUrl(stale.id, b.url, payload.headers); return ok({ ok: true, refreshed: stale.id }); } catch (e) { /* different file: fall through */ }
      }
      if (payload.silent) {
        const id = await this.manager.add({ url: payload.url, fileName: payload.fileName, headers: payload.headers, type: payload.type });
        return ok({ ok: true, id });
      }
      this.emit('add-request', payload); // UI shows the "file info" dialog
      return ok({ ok: true });
    }
    if (req.method === 'POST' && p === '/links') {
      const b = await this._body(req);
      const urls = [...new Set((b.urls || []).filter((u) => /^https?:\/\//i.test(String(u))))].slice(0, 5000);
      this.emit('links-request', { urls, referer: b.referer, pageTitle: b.pageTitle });
      return ok({ ok: true, count: urls.length });
    }
    return this._json(res, 404, { error: 'not found' }, cors);
  }
}

module.exports = { Bridge, DEFAULT_PORT };
