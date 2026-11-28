'use strict';
(async () => {
  const $ = (id) => document.getElementById(id);
  const cfg = await getConfig(); const L = cfg.lang;
  document.documentElement.lang = L; document.documentElement.dir = L === 'ar' ? 'rtl' : 'ltr';
  $('title').textContent = tr(L, 'title'); $('capl').textContent = tr(L, 'capture'); $('medl').textContent = tr(L, 'captureMedia'); $('mh').textContent = tr(L, 'media'); $('opts').textContent = tr(L, 'settings');
  $('cap').checked = cfg.enabled; $('med').checked = cfg.captureMedia;
  $('cap').onchange = (e) => setConfig({ enabled: e.target.checked }); $('med').onchange = (e) => setConfig({ captureMedia: e.target.checked });
  $('opts').onclick = (e) => { e.preventDefault(); api.runtime.openOptionsPage(); };
  const st = (cls, k) => { $('st').className = 'st ' + cls; $('stx').textContent = tr(L, k); };
  api.runtime.sendMessage({ type: 'ping' }, (r) => {
    if (r && r.ok) st('ok', 'connected'); else if (!cfg.token) st('bad', 'notPaired'); else if (r && r.error === 'bad-token') st('bad', 'badToken'); else st('bad', 'offline');
  });
  const [tab] = await new Promise((res) => api.tabs.query({ active: true, currentWindow: true }, res));
  api.runtime.sendMessage({ type: 'getMedia', tabId: tab.id }, (r) => {
    const list = (r && r.media) || []; const box = $('list'); box.innerHTML = '';
    if (!list.length) { box.innerHTML = `<div class="empty">${tr(L, 'none')}</div>`; return; }
    for (const m of list.slice().reverse()) {
      const el = document.createElement('div'); el.className = 'item';
      const u = document.createElement('span'); u.className = 'u'; u.textContent = m.url; u.title = m.url;
      const meta = document.createElement('span'); meta.className = 'm'; meta.textContent = m.type === 'hls' ? 'HLS' : fmtBytes(m.size);
      const b = document.createElement('button'); b.className = 'b cta'; b.textContent = tr(L, 'download');
      b.onclick = () => api.runtime.sendMessage({ type: 'sendMedia', url: m.url, referer: tab.url, title: tab.title }, () => { b.textContent = '✓'; });
      el.append(u, meta, b); box.appendChild(el);
    }
  });
})();
