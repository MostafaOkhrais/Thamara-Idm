'use strict';
(function () {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Arabic-Indic digits are avoided on purpose: numbers use IBM Plex Mono (Latin digits) per brand guidelines.
  function fmtBytes(n) {
    if (n == null || n < 0) return t('sz_unknown');
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v.toFixed(0) : v >= 100 ? v.toFixed(0) : v.toFixed(2)) + ' ' + u[i];
  }
  function fmtSpeed(n) { return n > 0 ? fmtBytes(n) + '/s' : ''; }
  function fmtEta(s) {
    if (s == null || s < 0) return '';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
    return `${sec}s`;
  }
  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts); const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  const pct = (s) => (s.size > 0 ? Math.min(100, (s.downloaded / s.size) * 100) : s.status === 'completed' ? 100 : 0);
  function nameDir(n) { const m = /\p{L}/u.exec(n); return m && /[\u0600-\u06FF]/.test(m[0]) ? 'rtl' : 'ltr'; }
  function nameHtml(n) {
    const i = n.lastIndexOf('.');
    if (i <= 0 || n.length - i > 8) return `<bdi>${esc(n)}</bdi>`;
    return `<bdi>${esc(n.slice(0, i))}</bdi><span class="ext" dir="ltr">${esc(n.slice(i))}</span>`;
  }
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const h = (html) => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; };
  window.U = { nameDir, nameHtml, esc, fmtBytes, fmtSpeed, fmtEta, fmtDate, pct, $, $$, h };
})();
