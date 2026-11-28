'use strict';
/* Floating "Download with Thamara" pill on pages that play detected media. Shadow DOM; no page styles leak in. */
(() => {
  const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;
  // Alt+click on a link: skip interception so the browser downloads it normally (IDM-style modifier bypass).
  document.addEventListener('click', (e) => { if (e.altKey && e.target.closest && e.target.closest('a[href]')) api.runtime.sendMessage({ type: 'bypass' }); }, true);
  // "Download all links": links inside the selection, or all links of the page.
  api.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg.type !== 'collectLinks') return;
    let anchors = [...document.querySelectorAll('a[href]')];
    const sel = window.getSelection();
    if (msg.selectionOnly && sel && sel.rangeCount) anchors = anchors.filter((a) => sel.containsNode(a, true));
    reply({ urls: anchors.map((a) => a.href).filter((u) => /^https?:/i.test(u)) });
  });
  if (window.top !== window) return;
  let host = null, timer = null;
  function ensure(lang) {
    if (host) return host;
    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:14px;inset-inline-end:14px;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = 'button{all:initial;display:flex;gap:8px;align-items:center;cursor:pointer;background:#143326;color:#F7F5F0;border:1px solid #24382F;border-radius:999px;padding:7px 14px;font:600 13px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35)}button:hover{background:#1c4533}';
    const btn = document.createElement('button');
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 -4 100 114'); svg.setAttribute('width', '14'); svg.setAttribute('height', '16');
    const arc = document.createElementNS(NS, 'path'); arc.setAttribute('d', 'M0 60H21A29 29 0 0 0 79 60H100A50 50 0 0 1 0 60Z'); arc.setAttribute('fill', '#F7F5F0'); svg.appendChild(arc);
    for (const [cx, cy, fill] of [[32, 40, '#F7F5F0'], [68, 40, '#F7F5F0'], [50, 8.9, '#E37850']]) { const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('r', '11.5'); c.setAttribute('fill', fill); svg.appendChild(c); }
    const label = document.createElement('span'); label.textContent = lang === 'ar' ? 'تنزيل بثمرة' : 'Download with Thamara';
    btn.append(svg, label); root.append(style, btn);
    btn.addEventListener('click', () => {
      api.runtime.sendMessage({ type: 'tabMediaCount' }, (r) => {
        const it = r && r.items && r.items[r.items.length - 1];
        const v = document.querySelector('video');
        const url = (it && it.url) || (v && (v.currentSrc || v.src));
        if (url && /^https?:/.test(url)) api.runtime.sendMessage({ type: 'sendMedia', url, referer: location.href, title: document.title });
      });
    });
    document.documentElement.appendChild(host);
    return host;
  }
  function poll() {
    if (!document.querySelector('video, audio')) return;
    api.runtime.sendMessage({ type: 'tabMediaCount' }, (r) => {
      if (chrome.runtime && chrome.runtime.lastError) return;
      if (r && r.count > 0) ensure(r.lang); else if (host) { host.remove(); host = null; }
    });
  }
  timer = setInterval(poll, 2500); poll();
})();
