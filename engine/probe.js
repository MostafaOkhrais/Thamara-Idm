'use strict';
const net = require('./net');
const { fileNameFrom, categorize } = require('./categories');

function reqHeaders(opts = {}) {
  const h = {};
  if (opts.userAgent) h['User-Agent'] = opts.userAgent;
  else h['User-Agent'] = 'Mozilla/5.0 ThamaraDM/1.0';
  if (opts.referer) h.Referer = opts.referer;
  if (opts.cookie) h.Cookie = opts.cookie;
  if (opts.headers) Object.assign(h, opts.headers);
  return h;
}

function fromResponse(res, url) {
  const h = res.headers;
  const info = { url, status: res.statusCode, size: -1, acceptRanges: false };
  const cr = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(h['content-range'] || '');
  if (res.statusCode === 206 && cr) {
    info.acceptRanges = true;
    if (cr[3] !== '*') info.size = parseInt(cr[3], 10);
  } else if (h['content-length'] != null && !h['content-encoding']) {
    info.size = parseInt(h['content-length'], 10);
    if (Number.isNaN(info.size)) info.size = -1;
  }
  if (/bytes/i.test(h['accept-ranges'] || '')) info.acceptRanges = true;
  info.etag = h.etag || null;
  info.lastModified = h['last-modified'] || null;
  info.contentType = h['content-type'] || null;
  info.fileName = fileNameFrom({ url, contentDisposition: h['content-disposition'], contentType: h['content-type'] });
  return info;
}

/** Inspect a URL: size, range support, file name, validators. */
async function probe(url, opts = {}) {
  if (/^sftp:/i.test(url)) {
    const info = await require('./sftp').probe(url, { auth: opts.auth, timeout: opts.timeout, hostKeys: opts.hostKeys });
    info.url = url; info.finalUrl = url; info.category = categorize(info.fileName);
    return info;
  }
  if (/^ftps?:/i.test(url)) {
    const info = await require('./ftp').probe(url, { auth: opts.auth, timeout: opts.timeout, insecure: opts.insecureTls });
    info.url = url; info.finalUrl = url; info.category = categorize(info.fileName);
    return info;
  }
  const common = { proxy: opts.proxy, timeout: opts.timeout || 20000, auth: opts.auth, signal: opts.signal, rejectUnauthorized: !opts.insecureTls };
  const headers = reqHeaders(opts);
  let info = null;
  try {
    const { res, req, url: finalUrl } = await net.open(url, { ...common, method: 'HEAD', headers });
    res.resume();
    req.destroy();
    if (res.statusCode < 400) {
      info = fromResponse(res, finalUrl);
      info.finalUrl = finalUrl;
    }
  } catch (e) {
    if (e.aborted) throw e;
  }
  // Fall back to a ranged GET when HEAD is unsupported or gives incomplete answers.
  if (!info || info.size < 0 || !info.acceptRanges) {
    const { res, req, url: finalUrl } = await net.open(url, {
      ...common,
      method: 'GET',
      headers: { ...headers, Range: 'bytes=0-0' },
    });
    res.resume();
    req.destroy();
    if (res.statusCode >= 400 && res.statusCode !== 416) {
      throw new net.HttpError(res.statusCode);
    }
    const g = fromResponse(res, finalUrl);
    g.finalUrl = finalUrl;
    if (res.statusCode === 416) { g.size = 0; g.acceptRanges = true; }
    if (info) {
      // Keep file name from HEAD if better; trust GET for range support.
      info = { ...info, acceptRanges: g.acceptRanges, size: g.size >= 0 ? g.size : info.size };
      if (!info.etag) info.etag = g.etag;
      if (!info.lastModified) info.lastModified = g.lastModified;
    } else {
      info = g;
    }
  }
  info.category = categorize(info.fileName);
  return info;
}

module.exports = { probe, reqHeaders };
