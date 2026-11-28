'use strict';
/* Thamara DM — service worker / event page */
try { importScripts('common.js'); } catch (_) { /* Firefox event page loads it via manifest scripts */ }

const media = new Map();           // tabId -> Map(url -> item)
const ours = new Set();            // download ids we re-issued (avoid loops)
const ourUrls = new Map();         // url -> time: downloads we hand back to the browser (onCreated fires before download()'s callback)
let capCache = { at: 0, exts: [], min: 0, all: false, exclude: [] };
let bypassUntil = 0;               // Alt+click: let the browser handle the next download itself

const MEDIA_RE = /\.(m3u8|mpd|mp4|webm|mkv|mp3|m4a|aac|flac|ogg|mov)(\?|#|$)/i;
const FRAGMENT_RE = /[?&](range|rn|rbuf|bytestart|sq|segment|fragment)=/i; // player chunk requests (e.g. videoplayback?range=...)
const MEDIA_CT = /^(video\/|audio\/|application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml))/i;

async function captureRules() {
  if (Date.now() - capCache.at < 60000) return capCache;
  try { const s = await bridge('/settings'); capCache = { at: Date.now(), exts: s.captureExtensions || [], min: (s.captureMinSizeKB || 0) * 1024, all: !!s.captureAll, exclude: s.excludeSites || [] }; } catch (_) { /* keep old */ }
  return capCache;
}
function extOf(u) { try { const p = new URL(u).pathname; const i = p.lastIndexOf('.'); return i >= 0 ? p.slice(i + 1).toLowerCase() : ''; } catch (_) { return ''; } }

async function cookieHeader(url) {
  try { const cs = await api.cookies.getAll({ url }); return cs.map((c) => `${c.name}=${c.value}`).join('; '); } catch (_) { return ''; }
}
async function send(url, { referer, fileName, kind = 'add', pageTitle, size, type } = {}) {
  const cfg = await getConfig();
  return bridge(kind === 'media' ? '/media' : '/add', { method: 'POST', body: {
    url, referer, fileName, size, pageTitle, type, cookie: await cookieHeader(url), userAgent: navigator.userAgent,
  } });
}
function flash(text, color) {
  try { api.action.setBadgeText({ text }); api.action.setBadgeBackgroundColor({ color }); setTimeout(() => updateBadge(), 2500); } catch (_) { /* ignore */ }
}

// ---- 0. automatic pairing (no manual token copy) ----
async function ensurePaired({ manual = false } = {}) {
  const cfg = await getConfig();
  if (cfg.token) { try { await bridge('/ping'); return true; } catch (e) { if (e.message !== 'bad-token') return false; } }
  // After a deny / ignored prompt only an explicit click on Connect asks again (never the background alarm).
  if (cfg.declined && !manual) return false;
  if (manual) await setConfig({ declined: false });
  return autoPair();
}
api.runtime.onInstalled.addListener(() => { ensurePaired(); api.alarms.create('th-pair', { periodInMinutes: 1 }); });
api.runtime.onStartup && api.runtime.onStartup.addListener(() => { ensurePaired(); api.alarms.create('th-pair', { periodInMinutes: 1 }); });
api.alarms.onAlarm.addListener((a) => { if (a.name === 'th-pair') ensurePaired(); });

// ---- 1. intercept browser downloads ----
api.downloads.onCreated.addListener(async (item) => {
  let paused = false;
  const resume = () => { if (paused) { paused = false; try { api.downloads.resume(item.id); } catch (_) { /* gone */ } } };
  try {
    const url = item.finalUrl || item.url;
    if (ours.has(item.id)) return;
    for (const [u, t] of ourUrls) { if (Date.now() - t > 60000) ourUrls.delete(u); }
    if (ourUrls.has(item.url) || ourUrls.has(url)) { ours.add(item.id); return; }
    if (!/^https?:/i.test(url)) return; // blob:, data:, file: are handled by the browser
    // Hold the browser's own download while we decide, so small files are never saved twice.
    try { api.downloads.pause(item.id); paused = true; } catch (_) { /* cannot pause: fall through */ }
    const cfg = await getConfig();
    if (!cfg.enabled || !cfg.token || Date.now() < bypassUntil) return resume();
    const rules = await captureRules();
    try {
      const host = new URL(url).hostname; const ref = item.referrer ? new URL(item.referrer).hostname : '';
      if (rules.exclude.some((x) => x && (host === x || host.endsWith('.' + x) || ref === x || ref.endsWith('.' + x)))) return resume();
    } catch (_) { /* ignore */ }
    const e = extOf(url);
    const named = item.filename ? extOf(item.filename) : '';
    const big = item.fileSize > 0 && rules.min > 0 && item.fileSize >= rules.min;
    const wanted = rules.all || rules.exts.includes(e) || rules.exts.includes(named) || big || (item.mime && /octet-stream|zip|x-msdownload/.test(item.mime));
    if (!wanted || (rules.min && item.fileSize > 0 && item.fileSize < rules.min && !rules.exts.includes(e))) return resume();
    // Captured: remove the browser's copy first, then hand over. If the app is unreachable, give the download back.
    await new Promise((r) => api.downloads.cancel(item.id, () => { api.downloads.erase({ id: item.id }, () => r()); }));
    paused = false;
    try {
      await send(url, { referer: item.referrer, fileName: item.filename ? item.filename.split(/[\\/]/).pop() : undefined, size: item.fileSize });
    } catch (_) {
      ourUrls.set(url, Date.now());
      api.downloads.download({ url }, (id) => { if (id != null) ours.add(id); }); // app offline: the browser keeps the download
    }
  } catch (_) { resume(); /* never lose a download because of an extension error */ }
});

// ---- 2. context menus ----
function buildMenus() {
  api.contextMenus.removeAll(() => {
    getConfig().then((cfg) => {
      api.contextMenus.create({ id: 'th-link', title: tr(cfg.lang, 'ctx'), contexts: ['link', 'image', 'video', 'audio'] });
      api.contextMenus.create({ id: 'th-links', title: tr(cfg.lang, 'ctxLinks'), contexts: ['page', 'selection'] });
      api.contextMenus.create({ id: 'th-page', title: tr(cfg.lang, 'ctxPage'), contexts: ['page'] });
    });
  });
}
api.runtime.onInstalled.addListener(buildMenus);
api.runtime.onStartup && api.runtime.onStartup.addListener(buildMenus);
api.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === 'th-link') {
      const url = info.linkUrl || info.srcUrl;
      if (url) await send(url, { referer: info.pageUrl || (tab && tab.url) });
    } else if (info.menuItemId === 'th-links' && tab) {
      api.tabs.sendMessage(tab.id, { type: 'collectLinks', selectionOnly: !!info.selectionText }, async (r) => {
        const urls = (r && r.urls) || [];
        if (urls.length) await bridge('/links', { method: 'POST', body: { urls, referer: tab.url, pageTitle: tab.title } });
        else flash('0', '#B92B27');
      });
    } else if (info.menuItemId === 'th-page' && tab) {
      const list = [...(media.get(tab.id) || new Map()).values()];
      if (list.length) await send(list[list.length - 1].url, { referer: tab.url, kind: 'media', pageTitle: tab.title, type: list[list.length - 1].type });
      else flash('0', '#B92B27');
    }
  } catch (_) { flash('!', '#B92B27'); }
});

// ---- 3. media sniffing ----
function addMedia(tabId, item) {
  if (tabId < 0) return;
  if (!media.has(tabId)) media.set(tabId, new Map());
  const m = media.get(tabId);
  if (m.has(item.url)) return;
  m.set(item.url, item);
  if (m.size > 40) m.delete(m.keys().next().value);
  updateBadge(tabId);
}
api.webRequest.onHeadersReceived.addListener((d) => {
  getConfig().then((cfg) => {
    if (!cfg.captureMedia || !cfg.token || d.tabId < 0) return;
    const h = Object.fromEntries((d.responseHeaders || []).map((x) => [x.name.toLowerCase(), x.value]));
    const ct = (h['content-type'] || '').split(';')[0].trim();
    const len = parseInt((h['content-range'] || '').split('/')[1] || h['content-length'] || '0', 10) || 0;
    const isHls = /\.m3u8(\?|$)/i.test(d.url) || /mpegurl/i.test(ct);
    const isDash = /\.mpd(\?|$)/i.test(d.url) || /dash\+xml/i.test(ct);
    const looks = MEDIA_CT.test(ct) || MEDIA_RE.test(d.url);
    if (!looks) return;
    if (!isHls && !isDash && len > 0 && len < 300 * 1024) return; // tracking pixels, short UI sounds
    if (/\.(ts|m4s)(\?|$)/i.test(d.url) || FRAGMENT_RE.test(d.url)) return; // HLS/DASH fragments & ranged player chunks
    addMedia(d.tabId, { url: d.url, type: isHls ? 'hls' : isDash ? 'dash' : ct, size: len, at: Date.now() });
  });
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] }, ['responseHeaders']);
api.tabs.onRemoved.addListener((id) => media.delete(id));
api.tabs.onUpdated.addListener((id, ch) => { if (ch.status === 'loading' && ch.url) { media.delete(id); updateBadge(id); } });

function updateBadge(tabId) {
  const set = (id) => { const n = (media.get(id) || new Map()).size; try { api.action.setBadgeText({ tabId: id, text: n ? String(n) : '' }); api.action.setBadgeBackgroundColor({ tabId: id, color: '#A84320' }); } catch (_) { /* ignore */ } };
  if (tabId != null) return set(tabId);
  api.tabs.query({ active: true, currentWindow: true }, (t) => t[0] && set(t[0].id));
}

// ---- 4. messages from popup / content script ----
api.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === 'bypass') { bypassUntil = Date.now() + 6000; return reply({ ok: true }); }
    if (msg.type === 'getMedia') return reply({ media: [...(media.get(msg.tabId) || new Map()).values()] });
    if (msg.type === 'sendMedia') { await send(msg.url, { referer: msg.referer, kind: 'media', pageTitle: msg.title, type: msg.mtype }); return reply({ ok: true }); }
    if (msg.type === 'pair') { return reply({ ok: await ensurePaired({ manual: true }) }); }
    if (msg.type === 'ping') { try { const r = await bridge('/ping'); return reply({ ok: true, version: r.version }); } catch (e) { return reply({ ok: false, error: e.message }); } }
    if (msg.type === 'tabMediaCount') { const id = sender.tab && sender.tab.id; return reply({ count: (media.get(id) || new Map()).size, lang: (await getConfig()).lang, items: [...(media.get(id) || new Map()).values()] }); }
    reply({});
  })().catch((e) => reply({ ok: false, error: e.message }));
  return true;
});
