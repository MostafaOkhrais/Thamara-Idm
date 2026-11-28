'use strict';
(function () {
  const { esc, fmtBytes, fmtSpeed, fmtEta, fmtDate, pct, $, $$, h, nameDir, nameHtml } = U;
  const api = (name, ...a) => window.thamara.call(name, ...a);

  const state = {
    downloads: new Map(), settings: null, filter: { type: 'all' }, search: '', selected: new Set(), anchor: null,
    sort: { key: 'createdAt', dir: 'desc' }, queueRunning: false, categories: [],
  };
  const progressRenderers = {};
  const CAT_ICON = { compressed: 'archive', documents: 'doc', music: 'music', video: 'video', programs: 'program', images: 'image', other: 'file' };
  const COLS = [
    { key: 'fileName', label: 'col_name' }, { key: 'size', label: 'col_size' }, { key: 'status', label: 'col_status' },
    { key: 'eta', label: 'col_eta' }, { key: 'speed', label: 'col_speed' }, { key: 'lastTry', label: 'col_last' }, { key: 'description', label: 'col_desc' },
  ];

  // ---------- theme / language ----------
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const th = state.settings ? state.settings.theme : 'system';
    const dark = th === 'dark' || (th === 'system' && mq.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('#btnTheme').innerHTML = window.icon(dark ? 'sun' : 'moon', 20);
  }
  mq.addEventListener('change', applyTheme);
  function applyLang() {
    I18N.set(state.settings ? state.settings.language : 'ar');
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    $$('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
    $('#langLabel').textContent = I18N.lang === 'ar' ? 'EN' : 'ع';
    document.title = I18N.lang === 'ar' ? 'مدير تنزيلات ثمرة' : 'Thamara Download Manager';
    $('#searchIcon').innerHTML = window.icon('search', 18);
    $('#dropIcon').innerHTML = window.icon('drop', 40);
    renderToolbar(); renderTree(); renderHead(); renderList(); renderStatus(); renderEmpty();
  }
  async function setSetting(patch) { state.settings = await api('setSettings', patch); applyTheme(); applyLang(); }

  // ---------- toolbar ----------
  const TOOLS = [
    { id: 'add', icon: 'add', label: 'add', accent: true, run: () => Dialogs.addDialog() },
    { id: 'resume', icon: 'play', label: 'resume', run: () => selectedIds().forEach((id) => api('start', id)), needs: 'sel' },
    { id: 'stop', icon: 'stop', label: 'stop', run: () => selectedIds().forEach((id) => api('pause', id)), needs: 'sel' },
    { id: 'stopAll', icon: 'stopAll', label: 'stopAll', run: () => api('pauseAll') },
    { id: 'remove', icon: 'trash', label: 'remove', run: () => removeSelected(), needs: 'sel' },
    { id: 'removeDone', icon: 'clean', label: 'removeDone', run: removeCompleted },
    { sep: true },
    { id: 'startQueue', icon: 'queuePlay', label: 'startQueue', run: () => api('startQueue', state.filter.type === 'queue' ? (state.filter.id || 'main') : 'main') },
    { id: 'stopQueue', icon: 'queueStop', label: 'stopQueue', run: () => api('stopQueue') },
    { id: 'scheduler', icon: 'clock', label: 'scheduler', run: () => Dialogs.schedulerDialog() },
    { id: 'grabber', icon: 'grabber', label: 'grabber', run: () => Dialogs.grabberDialog() },
    { sep: true },
    { id: 'options', icon: 'settings', label: 'options', run: () => Dialogs.optionsDialog() },
  ];
  function renderToolbar() {
    const tb = $('#toolbar'); tb.innerHTML = '';
    for (const x of TOOLS) {
      if (x.sep) { tb.appendChild(h('<div class="tb-sep"></div>')); continue; }
      const b = h(`<button class="tb ${x.accent ? 'accent' : ''}" data-tool="${x.id}">${window.icon(x.icon, 24)}<span>${esc(t(x.label))}</span></button>`);
      b.addEventListener('click', x.run); tb.appendChild(b);
    }
    updateToolbar();
  }
  function updateToolbar() {
    const sel = selectedIds();
    for (const x of TOOLS) {
      if (!x.needs) continue;
      const b = $(`[data-tool="${x.id}"]`); if (b) b.disabled = !sel.length;
    }
  }

  // ---------- filtering / sorting ----------
  const isDone = (d) => d.status === 'completed';
  function visible() {
    const f = state.filter; const q = state.search.trim().toLowerCase();
    let arr = [...state.downloads.values()].filter((d) => {
      if (f.type === 'unfinished' && isDone(d)) return false;
      if (f.type === 'finished' && !isDone(d)) return false;
      if (f.type === 'queue' && !((d.queued || d.status === 'queued') && (!f.id || (d.queueId || 'main') === f.id))) return false;
      if (f.type === 'cat' && d.category !== f.id) return false;
      if (q && !(d.fileName.toLowerCase().includes(q) || d.url.toLowerCase().includes(q) || (d.description || '').toLowerCase().includes(q))) return false;
      return true;
    });
    const { key, dir } = state.sort; const m = dir === 'asc' ? 1 : -1;
    arr.sort((a, b) => {
      let x = a[key], y = b[key];
      if (key === 'status') { x = pct(a); y = pct(b); }
      if (typeof x === 'string') return x.localeCompare(y) * m;
      return ((x ?? -1) - (y ?? -1)) * m;
    });
    return arr;
  }
  const selectedIds = () => [...state.selected].filter((id) => state.downloads.has(id));

  // ---------- tree ----------
  function counts() {
    const c = { all: 0, unfinished: 0, finished: 0, queue: 0, cat: {} };
    for (const d of state.downloads.values()) {
      c.all++; if (isDone(d)) c.finished++; else c.unfinished++;
      if (d.queued || d.status === 'queued') c.queue++;
      c.cat[d.category] = (c.cat[d.category] || 0) + 1;
    }
    return c;
  }
  function renderTree() {
    if (!state.settings) return;
    const c = counts(); const f = state.filter;
    const node = (id, icon, label, count, active, data) => `<button class="node ${active ? 'active' : ''}" ${data}>${window.icon(icon, 20)}<span>${esc(label)}</span><span class="cnt">${count}</span></button>`;
    let html = `<h6>${esc(t('sec_status'))}</h6>`;
    html += node('all', 'all', t('cat_all'), c.all, f.type === 'all', 'data-f="all"');
    html += node('unf', 'unfinished', t('cat_unfinished'), c.unfinished, f.type === 'unfinished', 'data-f="unfinished"');
    html += node('fin', 'checkCircle', t('cat_finished'), c.finished, f.type === 'finished', 'data-f="finished"');
    for (const q of state.settings.queues || []) {
      const n = [...state.downloads.values()].filter((d) => (d.queued || d.status === 'queued') && (d.queueId || 'main') === q.id).length;
      html += node('q' + q.id, 'queue', q.name[I18N.lang] || q.name.en, n, f.type === 'queue' && (f.id || 'main') === q.id, `data-f="queue" data-id="${q.id}"`);
    }
    html += `<button class="node" id="addQueue">${window.icon('add', 20)}<span>${esc(t('q_new'))}</span></button>`;
    html += `<h6>${esc(t('sec_cats'))}</h6>`;
    for (const cat of state.settings.categories) html += node(cat.id, CAT_ICON[cat.id] || 'file', cat.name[I18N.lang], c.cat[cat.id] || 0, f.type === 'cat' && f.id === cat.id, `data-f="cat" data-id="${cat.id}"`);
    $('#tree').innerHTML = html;
    $('#addQueue').addEventListener('click', () => Dialogs.queueDialog());
    $$('#tree .node[data-f]').forEach((n) => n.addEventListener('click', () => { state.filter = { type: n.dataset.f, id: n.dataset.id }; state.selected.clear(); renderTree(); renderList(); updateToolbar(); }));
  }

  // ---------- list ----------
  function renderHead() {
    const th = $('#thead'); th.innerHTML = '';
    for (const c of COLS) {
      const d = h(`<div class="${state.sort.key === c.key ? 'sorted ' + (state.sort.dir === 'desc' ? 'desc' : '') : ''}">${esc(t(c.label))}</div>`);
      d.addEventListener('click', () => { state.sort = state.sort.key === c.key ? { key: c.key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: 'asc' }; renderHead(); renderList(); });
      th.appendChild(d);
    }
  }
  function rowHtml(d) {
    const p = pct(d);
    const lbl = d.status === 'downloading' || d.status === 'connecting' ? `${t('st_' + d.status)}` : t('st_' + d.status);
    return `<div class="cell name">${window.icon(CAT_ICON[d.category] || 'file', 20)}<span class="nm" dir="${nameDir(d.fileName)}" title="${esc(d.fileName)}">${nameHtml(d.fileName)}</span></div>
      <div class="cell num">${esc(fmtBytes(d.size))}</div>
      <div class="cell status st-${d.status}"><div class="lbl"><span>${esc(lbl)}</span><span class="p">${d.status === 'completed' ? '' : p.toFixed(1) + '%'}</span></div><div class="bar"><i style="width:${p}%"></i></div></div>
      <div class="cell num">${esc(d.status === 'downloading' ? fmtEta(d.eta) : '')}</div>
      <div class="cell num">${esc(fmtSpeed(d.speed))}</div>
      <div class="cell num">${esc(fmtDate(d.lastTry))}</div>
      <div class="cell desc" title="${esc(d.description)}">${esc(d.description)}</div>`;
  }
  function renderList() {
    const body = $('#tbody'); const list = visible();
    const scroll = body.scrollTop;
    body.innerHTML = '';
    for (const d of list) {
      const r = h(`<div class="row ${state.selected.has(d.id) ? 'sel' : ''}" data-id="${d.id}">${rowHtml(d)}</div>`);
      body.appendChild(r);
    }
    body.scrollTop = scroll;
    renderEmpty(list.length);
  }
  function patchRow(d) {
    const r = $(`.row[data-id="${d.id}"]`);
    if (!r) return false;
    r.innerHTML = rowHtml(d); return true;
  }
  function renderEmpty(n) {
    const total = state.downloads.size; const e = $('#empty');
    const count = n == null ? visible().length : n;
    if (count > 0) { e.classList.remove('show'); return; }
    e.classList.add('show');
    const none = total === 0;
    e.innerHTML = `<svg class="em-mark" viewBox="0 -4 100 114"><path class="m-arc" d="M0 60 H21 A29 29 0 0 0 79 60 H100 A50 50 0 0 1 0 60 Z"/><circle class="m-dot" cx="32" cy="40" r="11.5"/><circle class="m-dot" cx="68" cy="40" r="11.5"/><circle class="m-apex" cx="50" cy="8.9" r="11.5"/></svg>
      <h3>${esc(none ? t('emptyTitle') : t('emptyFilter'))}</h3>${none ? `<p>${esc(t('emptySub'))}</p><button class="btn cta" id="emptyAdd">${window.icon('add', 18)}${esc(t('emptyBtn'))}</button>` : ''}`;
    const b = $('#emptyAdd'); if (b) b.addEventListener('click', () => Dialogs.addDialog());
  }

  // ---------- status bar ----------
  function renderStatus() {
    if (!state.settings) return;
    let speed = 0, active = 0;
    for (const d of state.downloads.values()) if (d.status === 'downloading') { speed += d.speed; active++; }
    const lim = state.settings.speedLimit;
    $('#statusbar').innerHTML = `<span class="pill ${state.queueRunning ? 'on' : ''}"><span class="dot"></span>${esc(state.queueRunning ? t('sb_queue') : t('sb_queueOff'))}</span>
      <span>${esc(t('sb_active'))}: <b>${active}</b></span><span>${esc(t('sb_total'))}: <b>${state.downloads.size}</b></span>
      <span class="sb-grow">${esc(t('sb_limit'))}: <b>${lim ? fmtBytes(lim * 1024) + '/s' : esc(t('sb_unlimited'))}</b></span>
      <span>↓ <b>${esc(fmtBytes(speed))}/s</b></span>`;
  }

  // ---------- actions ----------
  async function removeSelected() {
    const ids = selectedIds(); if (!ids.length) return;
    const nm = ids.length === 1 ? state.downloads.get(ids[0]).fileName : String(ids.length);
    const r = await Dialogs.confirmDlg({ title: t('remove'), message: t('confirmRemove', nm), withFile: true });
    if (!r) return;
    for (const id of ids) await api('remove', id, r.deleteFile);
    state.selected.clear(); updateToolbar();
  }
  async function removeCompleted() {
    const done = [...state.downloads.values()].filter(isDone); if (!done.length) return;
    const r = await Dialogs.confirmDlg({ title: t('removeDone'), message: t('confirmDone') });
    if (!r) return;
    for (const d of done) await api('remove', d.id, false);
  }
  function openProgress(id) { Dialogs.progressDialog(id); }
  function openItem(id) {
    const d = state.downloads.get(id); if (!d) return;
    if (d.status === 'completed') api('openFile', id); else openProgress(id);
  }

  // ---------- context menu ----------
  function showMenu(x, y, id) {
    const d = state.downloads.get(id); if (!d) return;
    const items = [];
    if (d.status === 'completed') items.push(['open', 'm_open', () => api('openFile', id)], ['folder', 'm_folder', () => api('showInFolder', id)]);
    else {
      if (!['downloading', 'connecting'].includes(d.status)) items.push(['play', 'm_resume', () => api('start', id)]); else items.push(['stop', 'm_stop', () => api('pause', id)]);
      if (d.status !== 'queued' && !['downloading', 'connecting'].includes(d.status)) items.push(['queue', 'm_queue', () => api('enqueue', id)]);
      items.push(['folder', 'm_folder', () => api('showInFolder', id)]);
    }
    if (d.status !== 'completed') items.push(['link', 'm_refresh', () => Dialogs.refreshDialog(id)]);
    items.push('-', ['copy', 'm_copy', () => api('copyText', d.url)], ['info', 'm_props', () => openProgress(id)], ['refresh', 'm_redo', () => api('redownload', id)]);
    if (d.status === 'completed') items.push(['shield', 'm_verify', () => openProgress(id)]);
    items.push('-', ['trash', 'm_remove', async () => { await api('remove', id, false); }], ['trash', 'm_removeFile', async () => { await api('remove', id, true); }]);
    const m = $('#menu'); m.innerHTML = '';
    for (const it of items) {
      if (it === '-') { m.appendChild(h('<hr>')); continue; }
      const b = h(`<button>${window.icon(it[0], 18)}<span>${esc(t(it[1]))}</span></button>`);
      b.addEventListener('click', () => { m.hidden = true; it[2](); }); m.appendChild(b);
    }
    m.hidden = false;
    const W = window.innerWidth, H = window.innerHeight; const r = m.getBoundingClientRect();
    m.style.left = Math.max(4, Math.min(x, W - r.width - 4)) + 'px'; m.style.top = Math.max(4, Math.min(y, H - r.height - 4)) + 'px';
  }
  document.addEventListener('click', (e) => { if (!e.target.closest('#menu')) $('#menu').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#menu').hidden = true; });

  // ---------- toasts ----------
  function toast({ kind = '', title, sub, actions = [], timeout = 6000, icon }) {
    const el = h(`<div class="toast ${kind}">${window.icon(icon || (kind === 'bad' ? 'warn' : kind === 'ok' ? 'checkCircle' : 'download'), 22)}<div class="tx"><div class="tt">${esc(title)}</div>${sub ? `<div class="ts">${esc(sub)}</div>` : ''}<div class="ta"></div></div></div>`);
    const ta = $('.ta', el);
    for (const a of actions) { const b = h(`<button class="btn sm ${a.kind || ''}">${esc(a.label)}</button>`); b.addEventListener('click', () => { el.remove(); a.onClick && a.onClick(); }); ta.appendChild(b); }
    if (!actions.length) ta.remove();
    const tc = $('#toasts'); tc.appendChild(el); while (tc.children.length > 3) tc.firstElementChild.remove();
    if (timeout) setTimeout(() => el.remove(), timeout);
    return el;
  }

  // ---------- selection / events ----------
  $('#tbody').addEventListener('click', (e) => {
    const r = e.target.closest('.row'); if (!r) { state.selected.clear(); renderList(); updateToolbar(); return; }
    const id = r.dataset.id; const rows = $$('.row').map((x) => x.dataset.id);
    if (e.shiftKey && state.anchor) { const a = rows.indexOf(state.anchor), b = rows.indexOf(id); state.selected = new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1)); }
    else if (e.ctrlKey || e.metaKey) { state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id); state.anchor = id; }
    else { state.selected = new Set([id]); state.anchor = id; }
    $$('.row').forEach((x) => x.classList.toggle('sel', state.selected.has(x.dataset.id)));
    updateToolbar();
  });
  $('#tbody').addEventListener('dblclick', (e) => { const r = e.target.closest('.row'); if (r) openItem(r.dataset.id); });
  $('#tbody').addEventListener('contextmenu', (e) => {
    const r = e.target.closest('.row'); if (!r) return; e.preventDefault();
    if (!state.selected.has(r.dataset.id)) { state.selected = new Set([r.dataset.id]); $$('.row').forEach((x) => x.classList.toggle('sel', state.selected.has(x.dataset.id))); updateToolbar(); }
    showMenu(e.clientX, e.clientY, r.dataset.id);
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select') || $('#dialogs').children.length) return;
    if (e.key === 'Delete') removeSelected();
    else if (e.key === 'Enter') { const id = selectedIds()[0]; if (id) openItem(id); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); state.selected = new Set(visible().map((d) => d.id)); renderList(); updateToolbar(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); Dialogs.addDialog(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { api('readClipboard').then((c) => { if (/^https?:\/\//i.test((c || '').trim())) Dialogs.addDialog(c.trim()); }); }
  });
  $('#search').addEventListener('input', (e) => { state.search = e.target.value; renderList(); });
  $('#btnTheme').addEventListener('click', () => { const dark = document.documentElement.dataset.theme === 'dark'; setSetting({ theme: dark ? 'light' : 'dark' }); });
  $('#btnLang').addEventListener('click', () => setSetting({ language: I18N.lang === 'ar' ? 'en' : 'ar' }));

  // drag & drop links
  let dragDepth = 0;
  const veil = $('#dropveil');
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; veil.classList.add('show'); });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) veil.classList.remove('show'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; veil.classList.remove('show');
    const txt = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
    const urls = txt.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^(https?|ftps?|sftp):\/\//i.test(s));
    if (urls.length) Dialogs.addDialog(urls.join('\n'));
  });

  // ---------- backend events ----------
  function upsert(d) {
    const isNew = !state.downloads.has(d.id);
    state.downloads.set(d.id, d);
    if (progressRenderers[d.id]) progressRenderers[d.id](d);
    return isNew;
  }
  window.thamara.on('added', (d) => { upsert(d); renderTree(); renderList(); });
  window.thamara.on('update', (d) => { const prev = state.downloads.get(d.id); upsert(d); if (!prev || prev.status !== d.status || prev.fileName !== d.fileName) { renderTree(); renderList(); } else if (!patchRow(d)) renderList(); renderStatus(); });
  window.thamara.on('progress', (d) => { upsert(d); patchRow(d); renderStatus(); });
  window.thamara.on('removed', (id) => { state.downloads.delete(id); state.selected.delete(id); renderTree(); renderList(); renderStatus(); updateToolbar(); });
  window.thamara.on('queue', (v) => { state.queueRunning = !!(v && v.running); state.runningQueues = new Set((v && v.queues) || []); renderTree(); renderStatus(); });
  window.thamara.on('settings', (s) => { state.settings = s; renderStatus(); });
  window.thamara.on('completed', (d) => toast({ kind: 'ok', title: t('t_done'), sub: d.fileName, actions: [{ label: t('m_open'), onClick: () => api('openFile', d.id) }, { label: t('m_folder'), onClick: () => api('showInFolder', d.id) }], timeout: 9000 }));
  window.thamara.on('failed', (d) => toast({ kind: 'bad', title: t('t_failed'), sub: `${d.fileName} — ${d.error || ''}`, timeout: 9000 }));
  window.thamara.on('add-request', (p) => {
    if (p.kind === 'media' && !p.type && /\.m3u8(\?|$)/i.test(p.url)) p.type = 'hls';
    Dialogs.fileInfoDialog({ url: p.url, fileName: p.fileName, type: p.type, headers: p.headers }).catch((e) => toast({ kind: 'bad', title: t('d_checkFail'), sub: p.url }));
  });
  window.thamara.on('pair-request', (p) => Dialogs.pairDialog(p));
  window.thamara.on('links-request', (p) => Dialogs.linksDialog(p));
  window.thamara.on('focus-add', () => Dialogs.addDialog());
  window.thamara.on('power-countdown', (p) => Dialogs.powerDialog(p));
  let lastClipToast = '';
  window.thamara.on('clipboard-url', (u) => {
    if (u === lastClipToast || $('#dialogs').children.length) return; lastClipToast = u;
    toast({ title: t('t_clip'), sub: u, icon: 'link', timeout: 12000, actions: [{ label: t('t_download'), kind: 'cta', onClick: () => Dialogs.fileInfoDialog({ url: u }).catch(() => Dialogs.addDialog(u)) }, { label: t('t_dismiss') }] });
  });

  // ---------- splash (2.0s) ----------
  function runSplash() {
    const sp = $('#splash');
    const end = () => { sp.classList.add('out'); setTimeout(() => sp.remove(), 400); };
    sp.addEventListener('click', end);
    if (window.__noSplash) return end();
    setTimeout(end, 2300);
  }

  // ---------- boot ----------
  window.App = { state, toast, openProgress, progressRenderers };
  (async function boot() {
    state.settings = await api('settings');
    state.queueRunning = (await api('queueState')).running;
    for (const d of await api('list')) state.downloads.set(d.id, d);
    applyTheme(); applyLang();
    const q = new URLSearchParams(location.search);
    if (q.get('nosplash')) window.__noSplash = true;
    runSplash();
    setInterval(renderStatus, 1000);
  })();
})();
