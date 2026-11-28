'use strict';
/** SFTP over SSH (ssh2). Ranged reads give multi-connection + resume like HTTP ranges. Host keys: trust on first use. */
const { Client } = require('ssh2');
const { URL } = require('url');

class SftpError extends Error {
  constructor(msg, extra = {}) { super(msg); this.name = 'SftpError'; Object.assign(this, extra); }
}

function connect(urlStr, { auth, timeout = 20000, hostKeys } = {}) {
  const u = new URL(urlStr);
  const host = u.hostname.replace(/^\[|\]$/g, ''); const port = Number(u.port) || 22;
  const username = (auth && auth.user) || decodeURIComponent(u.username) || 'anonymous';
  const password = (auth && auth.user ? auth.pass : decodeURIComponent(u.password)) || '';
  return new Promise((resolve, reject) => {
    const c = new Client();
    let hostFail = null;
    c.on('ready', () => c.sftp((err, sftp) => (err ? (c.end(), reject(err)) : resolve({ c, sftp, path: decodeURIComponent(u.pathname) }))));
    c.on('error', (e) => {
      if (hostFail) return reject(hostFail);
      if (/authentication/i.test(e.message)) return reject(new SftpError('SFTP authentication failed', { fatal: true, status: 403 }));
      reject(e);
    });
    c.connect({
      host, port, username, password, readyTimeout: timeout, keepaliveInterval: 10000,
      hostHash: 'sha256',
      hostVerifier: (fp) => {
        if (!hostKeys) return true;
        const ok = hostKeys.check(`${host}:${port}`, String(fp));
        if (!ok) hostFail = new SftpError(`SSH host key for ${host}:${port} changed — refusing to connect (possible man-in-the-middle)`, { fatal: true, status: 403 });
        return ok;
      },
    });
  });
}

async function probe(urlStr, opts = {}) {
  const k = await connect(urlStr, opts);
  try {
    const st = await new Promise((res, rej) => k.sftp.stat(k.path, (e, s) => (e ? rej(e) : res(s))));
    if (typeof st.isFile === 'function' && !st.isFile()) throw new SftpError('Not a file', { fatal: true, status: 404 });
    return {
      size: st.size, acceptRanges: st.size > 0, etag: null, status: 200,
      lastModified: st.mtime ? new Date(st.mtime * 1000).toUTCString() : null, contentType: null,
      fileName: decodeURIComponent(k.path.split('/').filter(Boolean).pop() || 'download'),
    };
  } catch (e) {
    if (e.code === 2 || /no such file/i.test(e.message)) throw new SftpError('SFTP: file not found', { fatal: true, status: 404 });
    throw e;
  } finally { k.c.end(); }
}

async function open(urlStr, { pos = 0, auth, timeout = 20000, hostKeys } = {}) {
  const k = await connect(urlStr, { auth, timeout, hostKeys });
  const stream = k.sftp.createReadStream(k.path, { start: pos, highWaterMark: 256 * 1024 });
  stream.on('close', () => k.c.end());
  stream.on('error', () => k.c.end());
  return { res: stream, req: { destroy() { try { stream.destroy(); } catch (_) { /* ignore */ } k.c.end(); } }, statusCode: pos > 0 ? 206 : 200 };
}

module.exports = { probe, open, SftpError };
