'use strict';
// Thamara symbol geometry (see brand guidelines, section 02): 12x12 construction grid, equilateral (60deg) dot triangle,
// half-ring arc with horizontal sharp ends. No gradients, shadows or outlines.
const GEOM = { vb: '0 -4 100 114', arc: 'M0 60 H21 A29 29 0 0 0 79 60 H100 A50 50 0 0 1 0 60 Z', dots: [[32, 40, 11.5], [68, 40, 11.5]], apex: [50, 8.9, 11.5] };

function mark({ arc = '#143326', dots = '#143326', apex = '#C85A32' } = {}) {
  const d = GEOM.dots.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${dots}"/>`).join('');
  const [ax, ay, ar] = GEOM.apex;
  return `<path d="${GEOM.arc}" fill="${arc}"/>${d}<circle cx="${ax}" cy="${ay}" r="${ar}" fill="${apex}"/>`;
}
function svg(colors, size) {
  const wh = size ? ` width="${size}" height="${Math.round(size * 1.14)}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${GEOM.vb}"${wh}>${mark(colors)}</svg>`;
}
/** App icon: mark at 56% occupancy inside a rounded Deep Olive square. */
function appIcon(size = 1024) {
  const s = 100 * 0.56 / 1; // mark width as share of 100-unit tile
  const w = s; const h = s * 1.14; const x = (100 - w) / 2; const y = (100 - h) / 2 + 1.5;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">
<rect width="100" height="100" rx="22" fill="#143326"/>
<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${GEOM.vb}">${mark({ arc: '#F7F5F0', dots: '#F7F5F0', apex: '#C85A32' })}</svg></svg>`;
}
module.exports = { GEOM, mark, svg, appIcon };
