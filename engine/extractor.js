'use strict';
/**
 * Generic page media finder: looks for media that the page itself serves openly
 * (og:video, <video>/<source>, JSON-LD contentUrl, direct .m3u8/.mpd/.mp4/... links in markup or inline scripts).
 * Deliberately generic: no per-site cipher/signature handling and nothing for DRM-protected or access-controlled streams.
 */
const net = require('./net');
const { reqHeaders } = require('./probe');

const EXT = 'm3u8|mpd|mp4|m4v|webm|mkv|mov|mp3|m4a|aac|flac|ogg|opus|wav';
const decode = (s) => s.replace(/\\u0026/gi, '&').replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
const kind = (u) => (/\.m3u8(\?|$)/i.test(u) ? 'hls' : /\.mpd(\?|$)/i.test(u) ? 'dash' : /\.(mp3|m4a|aac|flac|ogg|opus|wav)(\?|$)/i.test(u) ? 'audio' : 'video');

async function extract(pageUrl, opts = {}) {
  const { text, headers } = await net.getText(pageUrl, { proxy: opts.proxy, timeout: 20000, maxBytes: 4 * 1024 * 1024, auth: opts.auth, headers: reqHeaders({ referer: opts.referer, cookie: opts.cookie, userAgent: opts.userAgent }) });
  const ct = String(headers['content-type'] || '');
  if (!/html|xml|text/i.test(ct)) return { title: '', items: [{ url: pageUrl, type: kind(pageUrl) }] }; // already a media URL
  const found = new Map();
  const add = (raw, from) => {
    try {
      const u = new URL(decode(String(raw).trim()), pageUrl);
      if (!/^https?:$/.test(u.protocol)) return;
      if (/^(blob|data):/i.test(raw)) return;
      u.hash = '';
      if (!found.has(u.href)) found.set(u.href, { url: u.href, type: kind(u.href), from });
    } catch (_) { /* skip */ }
  };
  let m;
  const metaRe = /<meta[^>]+(?:property|name)=["'](?:og:video(?::url|:secure_url)?|og:audio(?::url)?|twitter:player:stream)["'][^>]*content=["']([^"']+)["']/gi;
  while ((m = metaRe.exec(text))) add(m[1], 'meta');
  const tagRe = /<(?:video|audio|source)\b[^>]*?\ssrc=["']([^"']+)["']/gi;
  while ((m = tagRe.exec(text))) add(m[1], 'tag');
  const ldRe = /"contentUrl"\s*:\s*"([^"]+)"/g;
  while ((m = ldRe.exec(text))) add(m[1], 'json-ld');
  const urlRe = new RegExp(`https?:(?:\\\\?/){2}[^"'\\s<>)]+?\\.(?:${EXT})(?:\\?[^"'\\s<>)]*)?`, 'gi');
  while ((m = urlRe.exec(text))) add(m[0], 'script');
  const t = /<title[^>]*>([^<]*)<\/title>/i.exec(text);
  const items = [...found.values()].filter((i) => !/\.(?:ts|m4s)(\?|$)/i.test(i.url));
  return { title: t ? decode(t[1]).trim() : '', items };
}
module.exports = { extract };
