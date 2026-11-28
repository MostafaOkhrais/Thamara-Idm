'use strict';
/**
 * Minimal FTP client for segmented downloads: USER/PASS, TYPE I, SIZE, REST (resume/ranges), PASV/EPSV, RETR.
 * Each segment uses its own control + data connection, like HTTP ranges. Plain FTP only (no TLS).
 */
const net = require('net');
const { URL } = require('url');

class FtpError extends Error {
  constructor(code, msg) { super(`FTP ${code} ${msg}`.trim()); this.name = 'FtpError'; this.ftpCode = code; this.status = code >= 500 ? 404 : 503; this.fatal = code >= 500; }
}

class Control {
  constructor(sock) {
    this.sock = sock; this.buf = ''; this.waiters = []; this.lines = [];
    sock.setEncoding('utf8');
    sock.on('data', (d) => { this.buf += d; this._parse(); });
    const fail = (e) => { this.error = e; for (const w of this.waiters.splice(0)) w.reject(e); };
    sock.on('error', fail);
    sock.on('close', () => fail(Object.assign(new Error('FTP control connection closed'), { code: 'ECONNRESET' })));
  }
  _parse() {
    let i;
    while ((i = this.buf.indexOf('\r\n')) >= 0) { this.lines.push(this.buf.slice(0, i)); this.buf = this.buf.slice(i + 2); }
    this._flush();
  }
  _flush() {
    while (this.waiters.length) {
      // a reply ends with a line "NNN text" (not "NNN-")
      const first = this.lines[0]; if (!first) return;
      const m = /^(\d{3})([ -])/.exec(first); if (!m) { this.lines.shift(); continue; }
      let end = -1;
      if (m[2] === ' ') end = 0;
      else for (let k = 1; k < this.lines.length; k++) if (new RegExp(`^${m[1]} `).test(this.lines[k])) { end = k; break; }
      if (end < 0) return;
      const text = this.lines.splice(0, end + 1).join('\n');
      this.waiters.shift().resolve({ code: Number(m[1]), text: text.replace(/^\d{3}[ -]/gm, '') });
    }
  }
  reply(timeout = 20000) {
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(Object.assign(new Error('FTP timed out'), { code: 'ETIMEDOUT' })), timeout);
      this.waiters.push({ resolve: (r) => { clearTimeout(to); resolve(r); }, reject: (e) => { clearTimeout(to); reject(e); } });
      this._flush();
    });
  }
  async cmd(c, ok) {
    this.sock.write(c + '\r\n');
    const r = await this.reply();
    if (ok && !ok.includes(Math.floor(r.code / 100)) && !ok.includes(r.code)) throw new FtpError(r.code, r.text);
    return r;
  }
  close() { try { this.sock.destroy(); } catch (_) { /* ignore */ } }
}

function tcp(host, port, timeout) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    s.setTimeout(timeout, () => s.destroy(Object.assign(new Error('FTP connection timed out'), { code: 'ETIMEDOUT' })));
    s.once('connect', () => { s.setTimeout(0); resolve(s); });
    s.once('error', reject);
  });
}

async function connect(urlStr, { auth, timeout = 20000 } = {}) {
  const u = new URL(urlStr);
  const ctl = new Control(await tcp(u.hostname.replace(/^\[|\]$/g, ''), Number(u.port) || 21, timeout));
  try {
    const hello = await ctl.reply(timeout);
    if (hello.code !== 220) throw new FtpError(hello.code, hello.text);
    const user = (auth && auth.user) || decodeURIComponent(u.username) || 'anonymous';
    const pass = (auth && auth.user ? auth.pass : decodeURIComponent(u.password)) || 'thamara@example.com';
    let r = await ctl.cmd(`USER ${user}`);
    if (r.code === 331) r = await ctl.cmd(`PASS ${pass}`, [2]);
    else if (r.code !== 230) throw new FtpError(r.code, r.text);
    await ctl.cmd('TYPE I', [2]);
    return { ctl, path: decodeURIComponent(u.pathname), host: u.hostname.replace(/^\[|\]$/g, '') };
  } catch (e) { ctl.close(); throw e; }
}

async function pasvSocket(c, timeout) {
  let r = await c.ctl.cmd('EPSV');
  if (r.code === 229) {
    const m = /\(\|\|\|(\d+)\|\)/.exec(r.text);
    if (m) return tcp(c.host, Number(m[1]), timeout);
  }
  r = await c.ctl.cmd('PASV', [2]);
  const m = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(r.text);
  if (!m) throw new FtpError(r.code, 'bad PASV reply');
  return tcp(c.host, Number(m[5]) * 256 + Number(m[6]), timeout); // always the control host: NAT-safe
}

/** Size + resume capability. */
async function probe(urlStr, opts = {}) {
  const c = await connect(urlStr, opts);
  try {
    let size = -1;
    const s = await c.ctl.cmd(`SIZE ${c.path}`);
    if (s.code === 213) size = parseInt(s.text.trim(), 10);
    else if (s.code === 550) throw new FtpError(550, s.text);
    const rest = await c.ctl.cmd('REST 0');
    const acceptRanges = rest.code === 350 && size > 0;
    const fileName = decodeURIComponent(c.path.split('/').filter(Boolean).pop() || 'download');
    return { size, acceptRanges, etag: null, lastModified: null, contentType: null, fileName, status: 200 };
  } finally { try { c.ctl.sock.write('QUIT\r\n'); } catch (_) { /* ignore */ } c.ctl.close(); }
}

/** Open a data stream starting at byte `pos`. Returns an async-iterable Readable and a destroy handle. */
async function open(urlStr, { pos = 0, auth, timeout = 20000 } = {}) {
  const c = await connect(urlStr, { auth, timeout });
  try {
    if (pos > 0) await c.ctl.cmd(`REST ${pos}`, [350]);
    const data = await pasvSocket(c, timeout);
    data.setTimeout(timeout, () => data.destroy(Object.assign(new Error('FTP data timed out'), { code: 'ETIMEDOUT' })));
    const r = await c.ctl.cmd(`RETR ${c.path}`);
    if (![125, 150].includes(r.code)) { data.destroy(); throw new FtpError(r.code, r.text); }
    const handle = { destroy() { try { data.destroy(); } catch (_) { /* ignore */ } c.ctl.close(); } };
    data.on('close', () => c.ctl.close());
    return { res: data, req: handle, statusCode: pos > 0 ? 206 : 200 };
  } catch (e) { c.ctl.close(); throw e; }
}

module.exports = { probe, open, FtpError };
