'use strict';
// Minimal SFTP server (ssh2) serving in-memory files, read-only.
const { Server, utils } = require('ssh2');
const crypto = require('crypto');
const { STATUS_CODE } = utils.sftp;

function createSftp({ user = 'u', pass = 'p', files = {}, hostKey } = {}) {
  const content = { '/pub/data.bin': crypto.randomBytes(3 * 1024 * 1024), ...files };
  const key = hostKey || utils.generateKeyPairSync('ed25519').private;
  const state = { opens: 0, active: 0, maxActive: 0 };
  const server = new Server({ hostKeys: [key] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === user && ctx.password === pass ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => accept().on('sftp', (accept2) => {
      const sftp = accept2(); const handles = new Map(); let n = 0;
      sftp.on('REALPATH', (id, p) => sftp.name(id, [{ filename: p, longname: p, attrs: {} }]));
      const attrsOf = (b) => ({ mode: 0o100644, uid: 0, gid: 0, size: b.length, atime: 0, mtime: 1577836800 });
      sftp.on('STAT', (id, p) => (content[p] ? sftp.attrs(id, attrsOf(content[p])) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE)));
      sftp.on('LSTAT', (id, p) => (content[p] ? sftp.attrs(id, attrsOf(content[p])) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE)));
      sftp.on('OPEN', (id, p) => {
        if (!content[p]) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
        const h = Buffer.alloc(4); h.writeUInt32BE(++n); handles.set(h.toString('hex'), content[p]); state.opens++; state.active++; state.maxActive = Math.max(state.maxActive, state.active);
        sftp.handle(id, h);
      });
      sftp.on('FSTAT', (id, h) => { const b = handles.get(h.toString('hex')); b ? sftp.attrs(id, attrsOf(b)) : sftp.status(id, STATUS_CODE.FAILURE); });
      sftp.on('READ', (id, h, offset, length) => {
        const b = handles.get(h.toString('hex'));
        if (!b) return sftp.status(id, STATUS_CODE.FAILURE);
        if (offset >= b.length) return sftp.status(id, STATUS_CODE.EOF);
        sftp.data(id, b.subarray(offset, Math.min(b.length, offset + length)));
      });
      sftp.on('CLOSE', (id, h) => { if (handles.delete(h.toString('hex'))) state.active--; sftp.status(id, STATUS_CODE.OK); });
    })));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ server, port, content, state, key, base: `sftp://127.0.0.1:${port}`, close: () => new Promise((r) => { server.close(r); setTimeout(r, 200); }) });
  }));
}
module.exports = { createSftp };
