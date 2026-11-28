'use strict';
(async () => {
  const $ = (id) => document.getElementById(id);
  const cfg = await getConfig(); const L = cfg.lang;
  document.documentElement.lang = L; document.documentElement.dir = L === 'ar' ? 'rtl' : 'ltr';
  $('title').textContent = tr(L, 'title'); $('hint').textContent = tr(L, 'hint'); $('tl').textContent = tr(L, 'token'); $('pl').textContent = tr(L, 'port'); $('save').textContent = tr(L, 'save');
  $('token').value = cfg.token; $('port').value = cfg.port;
  const test = () => api.runtime.sendMessage({ type: 'ping' }, (r) => {
    const ok = r && r.ok; $('st').className = 'st ' + (ok ? 'ok' : 'bad');
    $('stx').textContent = ok ? tr(L, 'connected') : (r && r.error === 'bad-token' ? tr(L, 'badToken') : tr(L, 'offline'));
  });
  $('save').onclick = async () => { await setConfig({ token: $('token').value.trim(), port: Number($('port').value) || 9614 }); test(); };
  if (cfg.token) test();
})();
