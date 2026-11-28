'use strict';
/** Simple site grabber: crawl pages to a depth and collect downloadable files. */
const net = require('./net');
const { reqHeaders } = require('./probe');
const { extOf } = require('./categories');

function extractLinks(html, base) {
  const out = [];
  const re = /(?:href|src|data-src|poster)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (!raw || /^(javascript:|mailto:|tel:|data:|#)/i.test(raw)) continue;
    try { const u = new URL(raw.replace(/&amp;/g, '&'), base); u.hash = ''; if (/^https?:$/.test(u.protocol)) out.push(u.href); } catch (_) { /* skip */ }
  }
  return out;
}

/**
 * @param opts { depth=1, extensions:[], sameDomain=true, maxPages=50, maxResults=2000, pattern? (regex string), headers }
 * @returns {Promise<{files: {url,name,from}[], pages: number}>}
 */
async function crawl(startUrl, opts = {}) {
  const depth = Math.max(0, opts.depth == null ? 1 : opts.depth);
  const exts = new Set((opts.extensions || []).map((e) => e.toLowerCase().replace(/^\./, '')));
  const sameDomain = opts.sameDomain !== false;
  const maxPages = opts.maxPages || 50;
  const maxResults = opts.maxResults || 2000;
  const pattern = opts.pattern ? new RegExp(opts.pattern, 'i') : null;
  const origin = new URL(startUrl);
  const seen = new Set([startUrl]);
  const files = new Map();
  let frontier = [startUrl];
  let pages = 0;
  const isFile = (u) => {
    const e = extOf(new URL(u).pathname);
    return e && (exts.size ? exts.has(e) : !['html', 'htm', 'php', 'asp', 'aspx', 'jsp', ''].includes(e));
  };
  for (let d = 0; d <= depth && frontier.length && pages < maxPages; d++) {
    const nextFrontier = [];
    for (const pageUrl of frontier) {
      if (pages >= maxPages || files.size >= maxResults) break;
      let html;
      try {
        const r = await net.getText(pageUrl, { proxy: opts.proxy, timeout: 15000, headers: reqHeaders({ referer: pageUrl, ...opts }), maxBytes: 3 * 1024 * 1024 });
        if (!/text\/html|xml/i.test(r.headers['content-type'] || 'text/html')) continue;
        html = r.text;
      } catch (_) { continue; }
      pages++;
      for (const link of extractLinks(html, pageUrl)) {
        if (seen.has(link)) continue;
        seen.add(link);
        if (isFile(link)) {
          if (!pattern || pattern.test(link)) files.set(link, { url: link, name: decodeURIComponent(new URL(link).pathname.split('/').pop() || ''), from: pageUrl });
        } else if (d < depth && (!sameDomain || new URL(link).hostname === origin.hostname)) {
          nextFrontier.push(link);
        }
      }
    }
    frontier = nextFrontier;
  }
  return { files: [...files.values()].slice(0, maxResults), pages };
}
module.exports = { crawl, extractLinks };
