'use strict';
// Tiny FTP server for tests: USER/PASS/TYPE/SIZE/REST/PASV/RETR/QUIT.
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

function createFtp({ user = 'u', pass = 'p', files = {}, tlsCreds = null } = {}) {
  const state = { retr: 0, maxActive: 0, active: 0, noRest: false, delay: 0 };
  const content = { '/pub/data.bin': crypto.randomBytes(3 * 1024 * 1024), ...files };
  const ctx = tlsCreds ? tls.createSecureContext(tlsCreds) : null;
  const server = net.createServer((sock) => {
    let prot = false;
    let rest = 0, pendingData = null, dataWaiter = null, dataServer = null, authed = false, gotUser = false;
    let buf = '';
    const onData = (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); handle(line); }
    };
    const attach = (s) => { s.setEncoding('utf8'); s.on('error', () => {}); s.on('close', () => { if (dataServer) dataServer.close(); }); s.on('data', onData); };
    attach(sock); sock.write('220 test ftp\r\n');
    function handle(line) {
      const [cmd, ...rest_] = line.split(' '); const arg = rest_.join(' ');
      switch (cmd.toUpperCase()) {
        case 'USER': gotUser = arg === user; return sock.write('331 need pass\r\n');
        case 'PASS': authed = gotUser && arg === pass; return sock.write(authed ? '230 ok\r\n' : '530 bad login\r\n');
        case 'AUTH': {
          if (!ctx || !/^TLS/i.test(arg)) return sock.write('504 no\r\n');
          sock.write('234 go\r\n'); sock.removeAllListeners('data');
          const t = new tls.TLSSocket(sock, { isServer: true, secureContext: ctx }); sock = t; attach(t); return;
        }
        case 'PBSZ': return sock.write('200 pbsz ok\r\n');
        case 'PROT': prot = arg === 'P'; return sock.write('200 prot ok\r\n');
        case 'TYPE': return sock.write('200 type\r\n');
        case 'EPSV': return sock.write('500 no epsv\r\n');
        case 'SIZE': return content[arg] ? sock.write(`213 ${content[arg].length}\r\n`) : sock.write('550 not found\r\n');
        case 'REST': if (state.noRest) return sock.write('502 no rest\r\n'); rest = parseInt(arg, 10) || 0; return sock.write('350 rest ok\r\n');
        case 'PASV': {
          if (dataServer) dataServer.close();
          dataServer = net.createServer((raw) => { const ds = prot && ctx ? new tls.TLSSocket(raw, { isServer: true, secureContext: ctx }) : raw; if (dataWaiter) { const w = dataWaiter; dataWaiter = null; w(ds); } else pendingData = ds; });
          pendingData = null; dataServer.listen(0, '127.0.0.1', () => {
            const p = dataServer.address().port; sock.write(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})\r\n`);
          }); return;
        }
        case 'RETR': {
          if (!authed) return sock.write('530 login first\r\n');
          const body = content[arg]; if (!body) return sock.write('550 not found\r\n');
          state.retr++;
          const withData = (cb) => { if (pendingData) { const d = pendingData; pendingData = null; cb(d); } else dataWaiter = cb; };
          withData((ds) => {
            state.active++; state.maxActive = Math.max(state.maxActive, state.active);
            ds.on('error', () => {}); ds.on('close', () => { state.active--; });
            sock.write('150 opening\r\n');
            let pos = rest; const end = body.length; const chunk = 64 * 1024;
            const tick = () => {
              if (ds.destroyed) return;
              if (pos >= end) { ds.end(); sock.write('226 done\r\n'); return; }
              const n = Math.min(end, pos + chunk); const ok = ds.write(body.subarray(pos, n)); pos = n;
              if (state.delay) setTimeout(tick, state.delay); else if (ok) setImmediate(tick); else ds.once('drain', tick);
            }; tick();
          });
          return;
        }
        case 'QUIT': sock.write('221 bye\r\n'); return sock.end();
        default: return sock.write('502 not implemented\r\n');
      }
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ server, state, content, port, base: `ftp://127.0.0.1:${port}`, close: () => new Promise((r) => { server.close(r); server.closeAllConnections && server.closeAllConnections(); setTimeout(r, 200); }) });
  }));
}
module.exports = { createFtp };
