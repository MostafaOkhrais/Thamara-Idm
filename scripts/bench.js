'use strict';
// Loopback throughput benchmark: Thamara engine vs a plain single-stream GET.
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { Manager } = require('../engine/manager');
const SIZE = 1024 * 1024 * 1024; // 1 GiB
const chunk = Buffer.alloc(1024 * 1024, 7);
const srv = http.createServer((req, res) => {
  let s = 0, e = SIZE - 1, st = 200;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const h = { 'Accept-Ranges': 'bytes', ETag: '"b"', 'Content-Type': 'application/octet-stream' };
  if (m) { s = +m[1]; e = m[2] ? Math.min(+m[2], SIZE - 1) : SIZE - 1; st = 206; h['Content-Range'] = `bytes ${s}-${e}/${SIZE}`; }
  h['Content-Length'] = e - s + 1; res.writeHead(st, h);
  if (req.method === 'HEAD') return res.end();
  let pos = s; const go = () => { while (pos <= e) { const n = Math.min(chunk.length, e - pos + 1); pos += n; if (!res.write(n === chunk.length ? chunk : chunk.subarray(0, n))) return res.once('drain', go); } res.end(); }; go();
});
srv.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${srv.address().port}/f.bin`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'));
  let t = Date.now();
  await new Promise((r) => http.get(base, (res) => res.pipe(fs.createWriteStream(path.join(dir, 'plain.bin'))).on('finish', r)));
  const plain = SIZE / 1048576 / ((Date.now() - t) / 1000);
  console.log(`plain single stream: ${plain.toFixed(0)} MB/s`);
  for (const conns of [1, 8, 16]) {
    const m = new Manager({ dataDir: path.join(dir, 'd' + conns), settings: { downloadRoot: dir, autoCategorize: false } }); await m.init();
    t = Date.now();
    const id = await m.add({ url: base, connections: conns, fileName: `t${conns}.bin` });
    await new Promise((r) => m.on('update', (s) => { if (s.id === id && ['completed', 'error'].includes(s.status)) { if (s.error) console.log(s.error); r(); } }));
    console.log(`thamara ${conns} conn: ${(SIZE / 1048576 / ((Date.now() - t) / 1000)).toFixed(0)} MB/s`);
    fs.rmSync(path.join(dir, `t${conns}.bin`), { force: true }); await m.shutdown();
  }
  fs.rmSync(dir, { recursive: true, force: true }); srv.close(); process.exit(0);
});
