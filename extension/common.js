'use strict';
/* Shared helpers (extension pages + service worker) */
const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;
const DEFAULTS = { declined: false, pairState: '', token: '', port: 9614, enabled: true, captureMedia: true, lang: (navigator.language || 'ar').startsWith('ar') ? 'ar' : 'en' };

async function getConfig() {
  const s = await new Promise((r) => api.storage.local.get(DEFAULTS, r));
  return { ...DEFAULTS, ...s };
}
function setConfig(patch) { return new Promise((r) => api.storage.local.set(patch, r)); }

async function bridge(path, { method = 'GET', body } = {}) {
  const cfg = await getConfig();
  if (!cfg.token) throw new Error('not-paired');
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
      method, signal: ctl.signal,
      headers: { 'X-Thamara-Token': cfg.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) throw new Error('bad-token');
    if (!res.ok) throw new Error('http-' + res.status);
    return await res.json();
  } finally { clearTimeout(to); }
}

/** One-click pairing: ask the app, the user approves inside the app, we receive the token. */
let _pairPromise = null;
function autoPair(opts) {
  // concurrent callers (install event, alarm, popup) share one pairing attempt
  if (!_pairPromise) _pairPromise = _autoPair(opts || {}).finally(() => { _pairPromise = null; });
  return _pairPromise;
}
async function _autoPair({ timeoutMs = 120000 }) {
  try {
    await setConfig({ pairState: 'asking' });
    const cfg = await getConfig();
    const base = `http://127.0.0.1:${cfg.port}`;
    const r = await fetch(base + '/pair', { method: 'POST' });
    if (r.status === 429) { await setConfig({ declined: true, pairState: 'declined' }); return false; }
    if (!r.ok) return false;
    const { id } = await r.json();
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await new Promise((res) => setTimeout(res, 1500));
      const s = await (await fetch(`${base}/pair/${id}`)).json();
      if (s.status === 'approved') { await setConfig({ token: s.token, declined: false, pairState: 'paired' }); return true; }
      if (s.status === 'denied') { await setConfig({ declined: true, pairState: 'declined' }); return false; }
    }
    await setConfig({ declined: true, pairState: 'declined' }); // nobody answered: stop nagging
    return false;
  } catch (_) { return false; }
}

const STR = {
  ar: { connected: 'متصل بتطبيق ثمرة', offline: 'التطبيق غير متصل — افتح ثمرة', notPaired: 'لم يتم الاقتران بعد — أدخل الرمز في الإعدادات', badToken: 'رمز الاقتران غير صحيح',
    capture: 'التقاط التنزيلات تلقائياً', captureMedia: 'اكتشاف الفيديو والصوت', media: 'وسائط مكتشفة في هذه الصفحة', none: 'لا توجد وسائط مكتشفة', download: 'تنزيل', settings: 'الإعدادات', sent: 'تم الإرسال إلى ثمرة',
    title: 'مدير تنزيلات ثمرة', pairing: 'تم إرسال طلب الاقتران — وافق عليه داخل تطبيق ثمرة', connect: 'اتصال بتطبيق ثمرة', ctx: 'التنزيل باستخدام ثمرة', ctxLinks: 'تنزيل كل الروابط بثمرة…', quality: 'اختر الجودة', auto: 'تلقائي', ctxPage: 'تنزيل الفيديو في هذه الصفحة باستخدام ثمرة', port: 'المنفذ', token: 'رمز الاقتران', save: 'حفظ واختبار الاتصال', saved: 'تم الحفظ', hint: 'افتح تطبيق ثمرة ← الخيارات ← المتصفح ← انسخ رمز الاقتران والصقه هنا.', floating: 'تنزيل بثمرة' },
  en: { connected: 'Connected to Thamara', offline: 'App not running — open Thamara', notPaired: 'Not paired — enter the token in settings', badToken: 'Pairing token is incorrect',
    capture: 'Capture downloads automatically', captureMedia: 'Detect video & audio', media: 'Media detected on this page', none: 'No media detected', download: 'Download', settings: 'Settings', sent: 'Sent to Thamara',
    title: 'Thamara Download Manager', pairing: 'Pairing request sent — approve it inside the Thamara app', connect: 'Connect to Thamara', ctx: 'Download with Thamara', ctxLinks: 'Download all links with Thamara…', quality: 'Choose quality', auto: 'Auto', ctxPage: 'Download video on this page with Thamara', port: 'Port', token: 'Pairing token', save: 'Save & test connection', saved: 'Saved', hint: 'Open Thamara → Options → Browser → copy the pairing token and paste it here.', floating: 'Download with Thamara' },
};
const tr = (lang, k) => (STR[lang] || STR.en)[k] || k;
function fmtBytes(n) { if (!(n >= 0)) return ''; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return (i ? n.toFixed(1) : n) + ' ' + u[i]; }

if (typeof module !== 'undefined') module.exports = { DEFAULTS, tr, fmtBytes };
