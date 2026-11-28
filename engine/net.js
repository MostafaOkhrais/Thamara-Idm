'use strict';
/**
 * Low-level HTTP(S) helper: redirects, basic auth, HTTP proxy (incl. CONNECT tunnelling),
 * idle timeouts. No external dependencies.
 */
const http = require('http');
const https = require('https');
const tls = require('tls');
const { URL } = require('url');

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message || `HTTP ${status}`);
    this.name = 'HttpError';
    this.status = status;
    Object.assign(this, extra);
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });

function abortError() {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  e.aborted = true;
  return e;
}

function hostOf(u) {
  return u.hostname.replace(/^\[|\]$/g, '');
}

function connectTunnel(u, proxy, timeout) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `${u.hostname}:${u.port || 443}` };
    if (proxy.user) {
      headers['Proxy-Authorization'] =
        'Basic ' + Buffer.from(`${proxy.user}:${proxy.pass || ''}`).toString('base64');
    }
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${hostOf(u)}:${u.port || 443}`,
      headers,
      timeout,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new HttpError(res.statusCode, `Proxy CONNECT failed (${res.statusCode})`));
      }
      resolve(socket);
    });
    req.on('timeout', () => req.destroy(new Error('Proxy timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** Perform one request (no redirect handling). Resolves with { req, res } once headers arrive. */
async function openOnce(u, { method = 'GET', headers = {}, proxy, timeout = 30000, signal, rejectUnauthorized = true, agents }) {
  if (signal && signal.aborted) throw abortError();
  const isHttps = u.protocol === 'https:';
  const lib = isHttps ? https : http;
  const hdrs = { ...headers };
  const usingProxy = proxy && proxy.host && proxy.port;
  const opts = { method, headers: hdrs, timeout, agent: (!usingProxy && agents && agents[isHttps ? 'https' : 'http']) || false };

  if (usingProxy && !isHttps) {
    opts.host = proxy.host;
    opts.port = proxy.port;
    opts.path = u.href;
    hdrs.Host = u.host;
    if (proxy.user) {
      hdrs['Proxy-Authorization'] =
        'Basic ' + Buffer.from(`${proxy.user}:${proxy.pass || ''}`).toString('base64');
    }
  } else {
    opts.host = hostOf(u);
    opts.port = u.port || (isHttps ? 443 : 80);
    opts.path = (u.pathname || '/') + (u.search || '');
    if (isHttps) {
      opts.servername = hostOf(u);
      opts.rejectUnauthorized = rejectUnauthorized;
    }
    if (usingProxy && isHttps) {
      const socket = await connectTunnel(u, proxy, timeout);
      const tlsSocket = tls.connect({ socket, servername: hostOf(u), rejectUnauthorized });
      opts.createConnection = () => tlsSocket;
    }
  }

  return new Promise((resolve, reject) => {
    const req = lib.request(opts, (res) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ req, res });
    });
    const onAbort = () => req.destroy(abortError());
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => req.destroy(new Error('Connection timed out')));
    req.on('error', (e) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(e);
    });
    req.end();
  });
}

/** Strip headers that must not follow a redirect to a different origin. */
function crossOriginHeaders(h) {
  const out = { ...h };
  for (const k of Object.keys(out)) {
    const l = k.toLowerCase();
    if (l === 'cookie' || l === 'authorization') delete out[k];
  }
  return out;
}

/**
 * Open a request following redirects.
 * @returns {{res, req, url: string, redirects: number}}
 */
async function open(urlStr, opts = {}) {
  let u = new URL(urlStr);
  let headers = { 'Accept-Encoding': 'identity', Accept: '*/*', ...(opts.headers || {}) };
  if (u.username && !headers.Authorization) {
    headers.Authorization =
      'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
  } else if (opts.auth && opts.auth.user && !headers.Authorization) {
    headers.Authorization = 'Basic ' + Buffer.from(`${opts.auth.user}:${opts.auth.pass || ''}`).toString('base64');
  }
  const max = opts.maxRedirects == null ? 10 : opts.maxRedirects;
  for (let i = 0; i <= max; i++) {
    if (!/^https?:$/.test(u.protocol)) throw new Error(`Unsupported protocol: ${u.protocol}`);
    const { req, res } = await openOnce(u, { ...opts, headers });
    const sc = res.statusCode;
    if ([301, 302, 303, 307, 308].includes(sc) && res.headers.location) {
      res.resume();
      req.destroy();
      const next = new URL(res.headers.location, u);
      if (next.origin !== u.origin) headers = crossOriginHeaders(headers);
      headers.Host = undefined;
      delete headers.Host;
      u = next;
      continue;
    }
    return { req, res, url: u.href, redirects: i };
  }
  throw new Error('Too many redirects');
}

/** Read an entire (small) text response. */
async function getText(urlStr, opts = {}) {
  const { res, req } = await open(urlStr, opts);
  if (res.statusCode >= 400) {
    res.resume();
    throw new HttpError(res.statusCode);
  }
  const chunks = [];
  let n = 0;
  const limit = opts.maxBytes || 5 * 1024 * 1024;
  for await (const c of res) {
    chunks.push(c);
    n += c.length;
    if (n > limit) {
      req.destroy();
      break;
    }
  }
  return { text: Buffer.concat(chunks).toString('utf8'), headers: res.headers, status: res.statusCode };
}

async function getBuffer(urlStr, opts = {}) {
  const { res, req } = await open(urlStr, opts);
  if (res.statusCode >= 400) {
    res.resume();
    throw new HttpError(res.statusCode);
  }
  const chunks = [];
  for await (const c of res) chunks.push(c);
  req.destroy();
  return Buffer.concat(chunks);
}

module.exports = { open, getText, getBuffer, HttpError, sleep, abortError };
