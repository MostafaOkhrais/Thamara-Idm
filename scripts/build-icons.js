'use strict';
// Generates brand SVGs + PNG/ICO/ICNS app icons (uses Playwright's Chromium to rasterise).
const fs = require('fs');
const path = require('path');
const { svg, appIcon, mark, GEOM } = require('./logo-svg');
const root = path.join(__dirname, '..');
const out = path.join(root, 'assets');
const brand = path.join(out, 'brand');
fs.mkdirSync(brand, { recursive: true });

const variants = {
  'thamara-mark-color': { arc: '#143326', dots: '#143326', apex: '#C85A32' },
  'thamara-mark-mono-dark': { arc: '#121916', dots: '#121916', apex: '#121916' },
  'thamara-mark-mono-light': { arc: '#FFFFFF', dots: '#FFFFFF', apex: '#FFFFFF' },
  'thamara-mark-reversed': { arc: '#F7F5F0', dots: '#F7F5F0', apex: '#C85A32' },
};
for (const [n, c] of Object.entries(variants)) fs.writeFileSync(path.join(brand, n + '.svg'), svg(c));
fs.writeFileSync(path.join(brand, 'thamara-app-icon.svg'), appIcon(1024));
fs.writeFileSync(path.join(root, 'ui', 'logo.svg'), svg(variants['thamara-mark-color']));

function ico(pngs) { // pngs: [{size, buf}]
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = 6 + 16 * pngs.length; const dir = []; const datas = [];
  for (const { size, buf } of pngs) {
    const e = Buffer.alloc(16); e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(off, 12); off += buf.length; dir.push(e); datas.push(buf);
  }
  return Buffer.concat([head, ...dir, ...datas]);
}
function icns(entries) { // [{type, buf}]
  const parts = entries.map(({ type, buf }) => { const h = Buffer.alloc(8); h.write(type, 0, 'ascii'); h.writeUInt32BE(buf.length + 8, 4); return Buffer.concat([h, buf]); });
  const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.write('icns', 0, 'ascii'); h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}

(async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  const render = async (svgStr, size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svgStr.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`)}</body></html>`);
    return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  };
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
  const png = {};
  for (const s of sizes) png[s] = await render(appIcon(s), s);
  fs.writeFileSync(path.join(out, 'icon.png'), png[512]);
  fs.writeFileSync(path.join(out, 'icon-1024.png'), png[1024]);
  fs.writeFileSync(path.join(out, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256].map((s) => ({ size: s, buf: png[s] }))));
  fs.writeFileSync(path.join(out, 'icon.icns'), icns([{ type: 'ic07', buf: png[128] }, { type: 'ic08', buf: png[256] }, { type: 'ic09', buf: png[512] }, { type: 'ic10', buf: png[1024] }]));
  // tray (transparent mark only, olive/terracotta) + extension icons
  const trayMark = svg(variants['thamara-mark-reversed'], 64).replace('viewBox="0 -4 100 114"', 'viewBox="-6 -10 112 126"');
  const trayDark = svg(variants['thamara-mark-color'], 64).replace('viewBox="0 -4 100 114"', 'viewBox="-6 -10 112 126"');
  fs.writeFileSync(path.join(out, 'tray.png'), await render(trayMark, 32));
  fs.writeFileSync(path.join(out, 'tray-dark.png'), await render(trayDark, 32));
  fs.mkdirSync(path.join(root, 'extension', 'icons'), { recursive: true });
  for (const s of [16, 32, 48, 128]) fs.writeFileSync(path.join(root, 'extension', 'icons', `icon${s}.png`), png[s]);
  await browser.close();
  console.log('icons built');
})();
