'use strict';
(async () => {
  const $ = (id) => document.getElementById(id);
  const cfg = await getConfig(); const L = cfg.lang;
  document.documentElement.lang = L; document.documentElement.dir = L === 'ar' ? 'rtl' : 'ltr';
  $('title').textContent = tr(L, 'title'); $('capl').textContent = tr(L, 'capture'); $('medl').textContent = tr(L, 'captureMedia'); $('mh').textContent = tr(L, 'media'); $('opts').textContent = tr(L, 'settings');
  $('cap').checked = cfg.enabled; $('med').checked = cfg.captureMedia;
  $('cap').onchange = (e) => setConfig({ enabled: e.target.checked }); $('med').onchange = (e) => setConfig({ captureMedia: e.target.checked });
  $('opts').onclick = (e) => { e.preventDefault(); api.runtime.openOptionsPage(); };
  $('stx').onclick = () => { if (!$('st').classList.contains('ok')) { $('stx').textContent = tr(L, 'pairing'); api.runtime.sendMessage({ type: 'pair' }, () => location.reload()); } };
  const st = (cls, k) => { $('st').className = 'st ' + cls; $('stx').textContent = tr(L, k); };
  api.runtime.sendMessage({ type: 'ping' }, (r) => {
    if (r && r.ok) st('ok', 'connected'); else if (cfg.declined || !cfg.token) st('bad', cfg.declined ? 'connect' : 'notPaired'); else if (r && r.error === 'bad-token') st('bad', 'badToken'); else st('bad', 'offline');
  });
  const [tab] = await new Promise((res) => api.tabs.query({ active: true, currentWindow: true }, res));
  api.runtime.sendMessage({ type: 'getMedia', tabId: tab.id }, (r) => {
    const list = (r && r.media) || []; const box = $('list'); box.innerHTML = '';
    if (!list.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = tr(L, 'none'); box.appendChild(e); return; }
    for (const m of list.slice().reverse()) {
      const el = document.createElement('div'); el.className = 'item';
      const u = document.createElement('span'); u.className = 'u'; u.textContent = m.url; u.title = m.url;
      const meta = document.createElement('span'); meta.className = 'm'; meta.textContent = m.type === 'hls' ? 'HLS' : m.type === 'dash' ? 'DASH' : fmtBytes(m.size);
      const b = document.createElement('button'); b.className = 'b cta'; b.textContent = tr(L, 'download');
      const send = (url, btn) => api.runtime.sendMessage({ type: 'sendMedia', url, mtype: m.type === 'hls' || m.type === 'dash' ? m.type : undefined, referer: tab.url, title: tab.title }, () => { btn.textContent = '✓'; });
      b.onclick = async () => {
        if (m.type !== 'hls') return send(m.url, b); // DASH is sent as is: the app lets you pick the quality
        // HLS master playlist: let the user pick a quality instead of always taking the highest.
        try {
          const txt = await (await fetch(m.url)).text();
          const vs = [];
          const lines = txt.split(/\r?\n/);
          lines.forEach((l, i) => { if (l.startsWith('#EXT-X-STREAM-INF')) { const bw = /BANDWIDTH=(\d+)/.exec(l); const rs = /RESOLUTION=(\d+x\d+)/.exec(l); if (lines[i + 1]) vs.push({ url: new URL(lines[i + 1], m.url).href, bw: bw ? +bw[1] : 0, res: rs ? rs[1] : '' }); } });
          if (vs.length > 1) {
            vs.sort((x, y) => y.bw - x.bw);
            const pick = document.createElement('div'); pick.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:8px;width:100%';
            for (const v of vs) { const vb = document.createElement('button'); vb.className = 'b'; vb.textContent = `${v.res || '?'} · ${Math.round(v.bw / 1000)} kbps`; vb.onclick = () => send(v.url, vb); pick.appendChild(vb); }
            el.style.flexWrap = 'wrap'; el.appendChild(pick); b.disabled = true; return;
          }
        } catch (_) { /* fall through: send as is */ }
        send(m.url, b);
      };
      el.append(u, meta, b); box.appendChild(el);
    }
  });
})();
