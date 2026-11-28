'use strict';
/**
 * Batch URL expansion.
 *   http://x/file[01-20].zip   -> file01.zip ... file20.zip   (zero-padding preserved)
 *   http://x/img_[a-e].png     -> img_a.png ... img_e.png
 *   http://x/part*.rar + {from,to,pad}  -> IDM-style wildcard
 */
function expandPattern(pattern, { wildcard } = {}) {
  let list = [String(pattern)];
  if (wildcard && pattern.includes('*')) {
    const { from = 1, to = 1, pad = 0 } = wildcard;
    const out = [];
    for (let i = from; i <= to; i++) out.push(pattern.replace(/\*/g, String(i).padStart(pad, '0')));
    list = out;
  }
  const re = /\[([^\]\[-]+)-([^\]\[-]+)\]/;
  for (;;) {
    const next = [];
    let expanded = false;
    for (const s of list) {
      const m = re.exec(s);
      if (!m) { next.push(s); continue; }
      expanded = true;
      const [full, a, b] = m;
      const vals = [];
      if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
        const pad = a.length > 1 && a.startsWith('0') ? a.length : 0;
        const lo = parseInt(a, 10), hi = parseInt(b, 10);
        if (hi < lo || hi - lo > 100000) { next.push(s.replace(full, '')); continue; }
        for (let i = lo; i <= hi; i++) vals.push(String(i).padStart(pad, '0'));
      } else if (a.length === 1 && b.length === 1) {
        const lo = a.charCodeAt(0), hi = b.charCodeAt(0);
        for (let c = lo; c <= hi; c++) vals.push(String.fromCharCode(c));
      } else { next.push(s.replace(full, `${a}-${b}`)); continue; }
      for (const v of vals) next.push(s.replace(full, v));
      if (next.length > 100000) throw new Error('Pattern expands to too many URLs');
    }
    list = next;
    if (!expanded) break;
  }
  return list;
}
module.exports = { expandPattern };
