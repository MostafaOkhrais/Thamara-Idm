'use strict';
/* Dialogs: add URL, file info, progress/properties, options, scheduler, grabber, confirm, power countdown */
(function () {
  const { esc, fmtBytes, fmtSpeed, fmtEta, $, $$, h } = U;
  const api = () => window.thamara.call;
  const root = () => $('#dialogs');

  function open({ title, icon, body, buttons = [], wide = false, onClose, tabs }) {
    const ov = h(`<div class="overlay"><div class="dlg ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="dlg-head">${icon ? icon : ''}<h2>${esc(title)}</h2><button class="btn ghost icon-only" data-x aria-label="close">${icon_('x')}</button></div>
      ${tabs ? `<div class="tabs">${tabs.map((tb, i) => `<button data-tab="${i}" class="${i === 0 ? 'on' : ''}">${esc(tb)}</button>`).join('')}</div>` : ''}
      <div class="dlg-body"></div>
      <div class="dlg-foot"></div></div></div>`);
    const bodyEl = $('.dlg-body', ov);
    if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
    const foot = $('.dlg-foot', ov);
    const ctl = { el: ov, body: bodyEl, foot, close() { ov.remove(); if (onClose) onClose(); document.removeEventListener('keydown', onKey, true); } };
    for (const b of buttons) {
      const el = h(`<button class="btn ${b.kind || ''} ${b.grow ? 'grow' : ''}">${b.icon ? icon_(b.icon, 18) : ''}${esc(b.label)}</button>`);
      el.addEventListener('click', async () => { if (b.disabledWhileRunning) el.disabled = true; try { const r = b.onClick ? await b.onClick(ctl, el) : undefined; if (r !== false && b.close !== false) ctl.close(); } finally { el.disabled = false; } });
      b.el = el; foot.appendChild(el);
    }
    ctl.buttons = buttons;
    $('[data-x]', ov).addEventListener('click', () => ctl.close());
    ov.addEventListener('mousedown', (e) => { if (e.target === ov && !wide) { /* keep open: avoid accidental loss */ } });
    const onKey = (e) => { if (e.key === 'Escape' && root().lastElementChild === ov) { e.stopPropagation(); ctl.close(); } };
    document.addEventListener('keydown', onKey, true);
    root().appendChild(ov);
    const first = $('input:not([type=checkbox]), textarea, select', bodyEl);
    if (first) setTimeout(() => first.focus(), 30);
    return ctl;
  }
  const icon_ = (n, s) => window.icon(n, s);

  function confirmDlg({ title, message, okLabel, withFile }) {
    return new Promise((resolve) => {
      let file = false;
      const body = h(`<div><p style="margin:0">${esc(message)}</p>${withFile ? `<label class="check" style="margin-top:14px"><input type="checkbox" id="cf"> ${esc(t('confirmRemoveFile'))}</label>` : ''}</div>`);
      let done = false;
      open({ title, icon: icon_('trash', 22), body, onClose: () => { if (!done) resolve(null); },
        buttons: [
          { label: t('d_cancel'), onClick: () => { done = true; resolve(null); } },
          { label: okLabel || t('yes'), kind: 'cta', onClick: () => { file = !!$('#cf', body)?.checked; done = true; resolve({ deleteFile: file }); } },
        ] });
    });
  }

  // ---------- Add URL ----------
  async function addDialog(prefill = '', preset = {}) {
    const body = h(`<div class="dlg-inner" style="display:flex;flex-direction:column;gap:14px">
      <div class="field"><label>${esc(t('d_urls'))}</label><textarea id="urls" spellcheck="false" placeholder="https://example.com/file.zip"></textarea></div>
      <label class="check"><input type="checkbox" id="batch"> ${esc(t('d_batch'))}</label>
      <div class="hint" id="bhint" hidden>${esc(t('d_batchHint'))}</div>
      <details><summary class="lab" style="cursor:pointer">${esc(t('d_auth'))}</summary>
        <div class="row2" style="margin-top:10px"><div class="field"><label>${esc(t('d_user'))}</label><input type="text" id="au" autocomplete="off"></div>
        <div class="field"><label>${esc(t('d_pass'))}</label><input type="password" id="ap" autocomplete="off"></div></div></details>
      <div id="err" class="err-box" hidden></div></div>`);
    const ta = $('#urls', body);
    ta.value = prefill || '';
    $('#batch', body).addEventListener('change', (e) => { $('#bhint', body).hidden = !e.target.checked; });
    const ctl = open({ title: t('d_add'), icon: icon_('link', 22), body, buttons: [
      { label: t('fm_btn'), icon: 'globe', close: false, onClick: async () => { const u = ta.value.trim().split(/\s*\n\s*/)[0]; if (!/^https?:\/\//i.test(u)) { const err = $('#err', body); err.textContent = t('d_invalid'); err.hidden = false; return false; } await findMediaDialog(u); return false; } },
      { label: t('d_paste'), icon: 'copy', grow: true, close: false, onClick: async () => { const c = (await api()('readClipboard')) || ''; ta.value = ta.value ? ta.value + '\n' + c : c; return false; } },
      { label: t('d_cancel') },
      { label: t('d_ok'), kind: 'cta', close: false, disabledWhileRunning: true, onClick: async () => {
        const err = $('#err', body); err.hidden = true;
        let urls = ta.value.split(/\s*\n\s*/).map((s) => s.trim()).filter(Boolean);
        if (!urls.length || urls.some((u) => !/^(https?|ftps?|sftp):\/\/\S+$/i.test(u))) { err.textContent = t('d_invalid'); err.hidden = false; return false; }
        const auth = $('#au', body).value ? { user: $('#au', body).value, pass: $('#ap', body).value } : null;
        if ($('#batch', body).checked) {
          let all = [];
          for (const u of urls) all = all.concat(await api()('expand', u));
          await api()('addMany', all, { auth, start: false, queue: true, ...preset });
          ctl.close(); window.App.toast({ kind: 'ok', title: t('d_batchAdded', all.length) }); return false;
        }
        if (urls.length > 1) {
          await api()('addMany', urls, { auth, start: false, queue: true, ...preset });
          ctl.close(); window.App.toast({ kind: 'ok', title: t('d_batchAdded', urls.length) }); return false;
        }
        const btn = ctl.buttons.find((b) => b.kind === 'cta').el; btn.textContent = t('d_checking');
        try {
          await fileInfoDialog({ url: urls[0], auth, ...preset });
          ctl.close();
        } catch (e) {
          err.textContent = t('d_checkFail') + (e && e.message ? ` — ${String(e.message).replace(/^Error invoking remote method 'api': Error: /, '')}` : ''); err.hidden = false;
          btn.textContent = t('d_ok');
        }
        return false;
      } },
    ] });
    return ctl;
  }

  // ---------- File info ----------
  async function fileInfoDialog({ url, auth, headers, fileName, type, size }) {
    const variants = /\.(m3u8|mpd)(\?|$)/i.test(url) ? await api()('variants', url, headers) : [];
    const info = await api()('probe', url, { auth, referer: headers && headers.referer, cookie: headers && headers.cookie, userAgent: headers && headers.userAgent });
    const settings = await api()('settings');
    const cats = settings.categories;
    const name = fileName || info.fileName;
    const catId = info.category;
    const body = h(`<div style="display:flex;flex-direction:column;gap:14px">
      <div class="field"><label>URL</label><div class="mono hint ltr" style="overflow-wrap:anywhere;user-select:text">${esc(url)}</div></div>
      <div class="field"><label>${esc(t('d_saveAs'))}</label><input type="text" id="fname" value="${esc(name)}"></div>
      <div class="row2"><div class="field"><label>${esc(t('d_size'))}</label><div><span class="big-num">${info.size >= 0 ? esc(fmtBytes(info.size)) : esc(t('d_unknown'))}</span>
        <span class="chip ${info.acceptRanges ? 'ok' : 'warn'}" style="margin-inline-start:10px">${esc(info.acceptRanges ? t('d_resumable') : t('d_notResumable'))}</span></div></div>
        <div class="field"><label>${esc(t('d_category'))}</label><select id="cat">${cats.map((c) => `<option value="${c.id}" ${c.id === catId ? 'selected' : ''}>${esc(c.name[I18N.lang])}</option>`).join('')}</select></div></div>
      <div class="field"><label>${esc(t('d_saveTo'))}</label><div class="inline"><input type="text" id="dir" class="in ltr" value="${esc(info.dir)}"><button class="btn" id="browse">${esc(t('d_browse'))}</button></div></div>
      <div class="row2"><div class="field"><label>${esc(t('d_desc'))}</label><input type="text" id="desc"></div>
        <div class="field"><label>${esc(t('d_conns'))}</label><select id="conns">${[1, 2, 4, 8, 16, 24, 32].map((n) => `<option ${n === settings.connections ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
      <div class="field"><label>${esc(t('d_checksum'))}</label><input type="text" id="sum" class="in mono" spellcheck="false"></div>
      ${variants.length > 1 ? `<div class="field"><label>${esc(t('d_quality'))}</label><select id="qual"><option value="auto">${esc(t('d_auto'))}</option>${variants.map((v) => `<option value="${v.h || v.bw}">${esc((v.h ? v.h + 'p · ' : '') + Math.round(v.bw / 1000) + ' kbps')}</option>`).join('')}</select></div>` : ''}
      <div class="row2"><div class="field"><label>${esc(t('q_sel'))}</label><select id="qsel">${(settings.queues || []).map((q) => `<option value="${q.id}">${esc(q.name[I18N.lang] || q.name.en)}</option>`).join('')}</select></div></div>
      <div class="field"><label>${esc(t('mir'))}</label><textarea id="mir" class="ltr" spellcheck="false" style="min-height:56px"></textarea></div></div>`);
    $('#cat', body).addEventListener('change', async (e) => {
      const c = cats.find((x) => x.id === e.target.value);
      $('#dir', body).value = settings.autoCategorize ? (c.dir || (settings.downloadRoot + '/' + c.folder)) : settings.downloadRoot;
    });
    $('#browse', body).addEventListener('click', async () => { const f = await api()('pickFolder'); if (f) $('#dir', body).value = f; });
    const collect = (start) => ({
      url, auth, headers, type, start, queue: !start,
      fileName: $('#fname', body).value.trim() || undefined, dir: $('#dir', body).value.trim() || undefined, category: $('#cat', body).value,
      description: $('#desc', body).value, connections: Number($('#conns', body).value), queueId: $('#qsel', body).value, quality: $('#qual', body) ? $('#qual', body).value : 'auto',
      mirrors: $('#mir', body).value.split(/\s+/).filter((u) => /^https?:\/\//i.test(u)),
      checksum: $('#sum', body).value.trim() ? { algo: 'sha256', value: $('#sum', body).value.trim() } : null,
    });
    const nameChanged = () => $('#fname', body).value.trim() !== info.fileName;
    open({ title: t('d_fileinfo'), icon: icon_('file', 22), body, buttons: [
      { label: t('d_cancel') },
      { label: t('d_later'), onClick: async () => { const o = collect(false); if (!nameChanged()) delete o.fileName; await api()('add', o); } },
      { label: t('d_startNow'), kind: 'cta', icon: 'download', onClick: async () => { const o = collect(true); if (!nameChanged()) delete o.fileName; const id = await api()('add', o); window.App.openProgress(id); } },
    ] });
  }

  // ---------- Progress / properties ----------
  function progressDialog(id) {
    const s0 = window.App.state.downloads.get(id);
    if (!s0) return;
    const body = h(`<div style="display:flex;flex-direction:column;gap:14px">
      <div class="status st-x" id="pbarwrap"><div class="lbl"><span id="pstatus"></span><span class="p" id="ppct"></span></div><div class="bar big-bar"><i id="pbar" style="width:0%"></i></div></div>
      <dl class="kv" id="pkv"></dl>
      <div id="perr" class="err-box" hidden></div>
      <div><div class="sec-title">${esc(t('p_segments'))}</div><div class="segmap" id="segmap" style="margin-top:8px"></div></div>
      <div><div class="sec-title" style="margin-bottom:8px">${esc(t('p_connTable'))}</div><div class="conn-scroll"><table class="conn-table"><thead><tr><th>#</th><th>${esc(t('p_range'))}</th><th>${esc(t('p_downloaded'))}</th><th>${esc(t('p_status'))}</th></tr></thead><tbody id="ctb"></tbody></table></div></div>
      <div class="row2"><div class="field"><label>${esc(t('p_limit'))}</label><input type="number" id="lim" min="0" step="50" class="in"></div>
        <div class="field"><label>${esc(t('p_conns'))}</label><select id="cn">${[1, 2, 4, 8, 16, 24, 32].map((n) => `<option>${n}</option>`).join('')}</select></div></div>
      <div class="hint ltr mono" id="phash" hidden></div></div>`);
    let ctl;
    const render = (s) => {
      if (!s || !ctl || !document.body.contains(ctl.el)) return;
      const pc = U.pct(s);
      $('#pstatus', body).textContent = t('st_' + s.status);
      $('#ppct', body).textContent = pc.toFixed(1) + '%';
      $('#pbar', body).style.width = pc + '%';
      $('#pbarwrap', body).className = 'status st-' + s.status;
      const rows = [
        ['p_url', `<span class="mono ltr" style="user-select:text">${esc(s.url)}</span>`],
        ['p_size', `<span class="mono">${esc(fmtBytes(s.size))}</span>`],
        ['p_downloaded', `<span class="mono">${esc(fmtBytes(s.downloaded))}</span>`],
        ['p_speed', `<span class="mono">${esc(fmtSpeed(s.speed) || '—')}</span>`],
        ['p_eta', `<span class="mono">${esc(fmtEta(s.eta) || '—')}</span>`],
        ['p_resume', `<span class="chip ${s.resumable ? 'ok' : 'warn'}">${esc(s.resumable ? t('p_yes') : t('p_no'))}</span>`],
        ['p_conns', `<span class="mono">${s.connections} / ${s.maxConnections}</span>`],
      ];
      $('#pkv', body).innerHTML = rows.map(([k, v]) => `<dt>${esc(t(k))}</dt><dd>${v}</dd>`).join('');
      const eb = $('#perr', body); eb.hidden = !s.error; eb.textContent = s.error || '';
      const sm = $('#segmap', body);
      if (s.size > 0) {
        sm.innerHTML = s.segments.map((g) => {
          const l = (g.start / s.size) * 100, w = (Math.max(0, g.pos - g.start) / s.size) * 100;
          return `<div class="sg ${g.active ? 'act' : ''}" style="inset-inline-start:${l}%;width:${w}%"></div><div class="sgb" style="inset-inline-start:${l}%"></div>`;
        }).join('');
      } else sm.innerHTML = `<div class="sg act" style="inset-inline-start:0;width:${s.status === 'completed' ? 100 : 8}%"></div>`;
      $('#ctb', body).innerHTML = s.segments.map((g, i) => {
        const len = g.end >= 0 ? g.end - g.start + 1 : -1; const done = g.pos - g.start;
        const st = g.end >= 0 && g.pos > g.end ? t('p_done') : g.active ? t('p_recv') : t('p_idle');
        return `<tr><td class="mono">${i + 1}</td><td class="mono">${fmtBytes(g.start)} – ${g.end >= 0 ? fmtBytes(g.end + 1) : '∞'}</td><td class="mono">${fmtBytes(done)}${len > 0 ? ' / ' + fmtBytes(len) : ''}</td><td>${esc(st)}</td></tr>`;
      }).join('');
      const running = ['downloading', 'connecting'].includes(s.status);
      const pb = ctl.buttons[0].el; pb.innerHTML = `${icon_(running ? 'pause' : 'play', 18)}${esc(running ? t('p_pause') : t('p_resumeBtn'))}`;
      pb.hidden = s.status === 'completed';
      ctl.buttons[1].el.hidden = s.status !== 'completed'; ctl.buttons[2].el.hidden = s.status !== 'completed'; ctl.buttons[3].el.hidden = s.status !== 'completed';
    };
    ctl = open({ title: s0.fileName, icon: icon_('download', 22), body, wide: true, onClose: () => { delete window.App.progressRenderers[id]; }, buttons: [
      { label: t('p_pause'), kind: 'primary', close: false, onClick: async () => { const s = window.App.state.downloads.get(id); if (['downloading', 'connecting'].includes(s.status)) await api()('pause', id); else await api()('start', id); return false; } },
      { label: t('p_open'), icon: 'open', close: false, onClick: () => { api()('openFile', id); return false; } },
      { label: t('p_folder'), icon: 'folder', close: false, onClick: () => { api()('showInFolder', id); return false; } },
      { label: t('p_verify'), icon: 'shield', close: false, onClick: async (c, el) => { el.disabled = true; const hsh = await api()('verify', id, 'sha256'); const hh = $('#phash', body); hh.hidden = false; hh.textContent = 'SHA-256: ' + hsh; el.disabled = false; return false; } },
      { label: t('d_close'), onClick: () => {} },
    ] });
    { const h2 = $('h2', ctl.el); h2.dir = U.nameDir(s0.fileName); h2.innerHTML = U.nameHtml(s0.fileName); }
    $('#lim', body).value = s0.speedLimit || 0; $('#cn', body).value = String(s0.maxConnections);
    $('#lim', body).addEventListener('change', (e) => api()('setSpeedLimit', id, Math.max(0, Number(e.target.value) || 0)));
    $('#cn', body).addEventListener('change', (e) => api()('setConnections', id, Number(e.target.value)));
    window.App.progressRenderers[id] = render;
    render(s0);
    return ctl;
  }

  // ---------- Links from the browser ("Download all links") ----------
  function linksDialog({ urls, referer }) {
    const body = h(`<div style="display:flex;flex-direction:column;gap:12px"><div class="inline"><input type="text" id="lf" class="in ltr" placeholder="${esc(t('l_filter'))}"><span class="chip" id="lc"></span></div><div class="listbox" id="ll"></div></div>`);
    const draw = () => {
      const q = $('#lf', body).value.trim().toLowerCase();
      const shown = urls.filter((u) => !q || u.toLowerCase().includes(q));
      $('#ll', body).innerHTML = shown.slice(0, 1500).map((u) => `<label><input type="checkbox" data-u="${esc(u)}"><span class="mono ltr" style="overflow-wrap:anywhere">${esc(u)}</span></label>`).join('');
      $('#lc', body).textContent = t('l_found', shown.length);
    };
    $('#lf', body).addEventListener('input', draw);
    open({ title: t('l_title'), icon: icon_('link', 22), body, wide: true, buttons: [
      { label: t('g_all'), grow: true, close: false, onClick: () => { const all = $$('#ll input', body); const on = !all.every((x) => x.checked); all.forEach((x) => { x.checked = on; }); return false; } },
      { label: t('d_cancel') },
      { label: t('g_addSel'), kind: 'cta', onClick: async () => {
        const sel = $$('#ll input', body).filter((x) => x.checked).map((x) => x.dataset.u); if (!sel.length) return false;
        await api()('addMany', sel, { start: false, queue: true, headers: { referer } });
        window.App.toast({ kind: 'ok', title: t('d_batchAdded', sel.length), actions: [{ label: t('startQueue'), kind: 'cta', onClick: () => api()('startQueue') }] });
      } },
    ] });
    draw();
  }

  function queueDialog() {
    const body = h(`<div class="field"><label>${esc(t('q_name'))}</label><input type="text" id="qn"></div>`);
    open({ title: t('q_new'), icon: icon_('queue', 22), body, buttons: [
      { label: t('d_cancel') },
      { label: t('d_ok'), kind: 'cta', onClick: async () => { const n = $('#qn', body).value.trim(); if (!n) return false; await api()('addQueue', n); } },
    ] });
  }

  const openPairs = new Set();
  function pairDialog({ id, origin }) {
    if (openPairs.has(origin)) return; // never stack prompts for the same extension
    openPairs.add(origin);
    let decided = false;
    const body = h(`<div style="display:flex;flex-direction:column;gap:12px"><p style="margin:0">${esc(t('pr_msg'))}</p><div class="mono hint ltr" style="user-select:text">${esc(origin)}</div></div>`);
    open({ title: t('pr_title'), icon: icon_('shield', 22), body, onClose: () => { openPairs.delete(origin); if (!decided) api()('pairDecision', id, false); }, buttons: [
      { label: t('pr_deny'), onClick: () => { decided = true; return api()('pairDecision', id, false); } },
      { label: t('pr_allow'), kind: 'cta', onClick: () => { decided = true; return api()('pairDecision', id, true); } },
    ] });
  }

  async function findMediaDialog(pageUrl) {
    let r;
    try { r = await api()('findMedia', pageUrl); } catch (e) { window.App.toast({ kind: 'bad', title: t('d_checkFail'), sub: pageUrl }); return; }
    const items = r.items || [];
    const body = h(`<div style="display:flex;flex-direction:column;gap:12px"><div class="hint">${esc(r.title || pageUrl)}</div>${items.length ? '<div class="listbox" id="fm"></div>' : `<div class="hint">${esc(t('fm_none'))}</div>`}</div>`);
    if (items.length) $('#fm', body).innerHTML = items.map((i) => `<label><input type="radio" name="fmr" data-u="${esc(i.url)}" data-t="${i.type}"><span class="chip">${esc(i.type.toUpperCase())}</span><span class="mono ltr" style="overflow-wrap:anywhere">${esc(i.url)}</span></label>`).join('');
    open({ title: t('fm_title'), icon: icon_('globe', 22), body, wide: true, buttons: [
      { label: t('d_cancel') },
      ...(items.length ? [{ label: t('d_ok'), kind: 'cta', onClick: async () => {
        const sel = $('#fm input:checked', body); if (!sel) return false;
        await fileInfoDialog({ url: sel.dataset.u, type: ['hls', 'dash'].includes(sel.dataset.t) ? sel.dataset.t : undefined, headers: { referer: pageUrl } });
      } }] : []),
    ] });
  }

  // ---------- Refresh address ----------
  function refreshDialog(id) {
    const body = h(`<div style="display:flex;flex-direction:column;gap:14px"><div class="hint">${esc(t('rf_hint'))}</div>
      <div class="field"><label>${esc(t('rf_new'))}</label><input type="text" id="rfu" class="in ltr"></div><div id="rfe" class="err-box" hidden></div></div>`);
    open({ title: t('rf_title'), icon: icon_('link', 22), body, buttons: [
      { label: t('d_cancel') },
      { label: t('d_ok'), kind: 'cta', close: false, onClick: async (ctl) => {
        const u = $('#rfu', body).value.trim(); const e = $('#rfe', body); e.hidden = true;
        if (!/^https?:\/\//i.test(u)) { e.textContent = t('d_invalid'); e.hidden = false; return false; }
        try { await api()('refreshUrl', id, u); ctl.close(); } catch (err) { e.textContent = String(err.message).replace(/^Error invoking remote method 'api': Error: /, ''); e.hidden = false; }
        return false;
      } },
    ] });
  }

  // ---------- Options ----------
  async function optionsDialog() {
    const s = JSON.parse(JSON.stringify(await api()('settings')));
    const br = await api()('bridgeInfo');
    const ver = await api()('version');
    const pages = [
      () => `
        <div class="row2"><div class="field"><label>${esc(t('o_lang'))}</label><select id="o_lang"><option value="ar">العربية</option><option value="en">English</option></select></div>
        <div class="field"><label>${esc(t('o_theme'))}</label><select id="o_theme"><option value="system">${esc(t('o_themeSys'))}</option><option value="light">${esc(t('o_themeLight'))}</option><option value="dark">${esc(t('o_themeDark'))}</option></select></div></div>
        <label class="check"><input type="checkbox" id="o_clip"> ${esc(t('o_clip'))}</label>
        <label class="check"><input type="checkbox" id="o_notif"> ${esc(t('o_notif'))}</label>
        <label class="check"><input type="checkbox" id="o_startup"> ${esc(t('o_startup'))}</label>
        <label class="check"><input type="checkbox" id="o_tray"> ${esc(t('o_tray'))}</label>
        <label class="check"><input type="checkbox" id="o_drop"> ${esc(t('o_drop'))}</label>
        <div class="field"><label>${esc(t('o_logins'))}</label><textarea id="o_logins" class="ltr" spellcheck="false" style="min-height:70px"></textarea></div>
        <div class="field"><label>${esc(t('o_post'))}</label><input type="text" id="o_post" class="in ltr" placeholder="clamscan %FILE%"></div>`,
      () => `
        <div class="row3"><div class="field"><label>${esc(t('o_connN'))}</label><select id="o_conn">${[1, 2, 4, 8, 12, 16, 24, 32].map((n) => `<option>${n}</option>`).join('')}</select></div>
        <div class="field"><label>${esc(t('o_maxc'))}</label><input type="number" id="o_maxc" min="1" max="16" class="in"></div>
        <div class="field"><label>${esc(t('o_speed'))}</label><input type="number" id="o_speed" min="0" step="100" class="in"></div></div>
        <div class="row2"><div class="field"><label>${esc(t('o_retries'))}</label><input type="number" id="o_retries" min="0" max="30" class="in"></div>
        <div class="field"><label>${esc(t('o_timeout'))}</label><input type="number" id="o_timeout" min="5" max="300" class="in"></div></div>
        <div class="row3"><div class="field"><label>${esc(t('o_stall'))}</label><input type="number" id="o_stall" min="5" max="300" class="in"></div>
        <div class="field"><label>${esc(t('o_autoretry'))}</label><input type="number" id="o_ar" min="0" max="50" class="in"></div>
        <label class="check" style="align-self:end;min-height:38px"><input type="checkbox" id="o_rs"> ${esc(t('o_resumestart'))}</label></div>
        <div class="field"><label>${esc(t('o_ua'))}</label><input type="text" id="o_ua" class="in ltr"></div>
        <label class="check"><input type="checkbox" id="o_proxy"> ${esc(t('o_proxy'))}</label>
        <div class="row3"><div class="field"><label>${esc(t('o_phost'))}</label><input type="text" id="o_phost" class="in ltr"></div>
        <div class="field"><label>${esc(t('o_pport'))}</label><input type="number" id="o_pport" class="in"></div>
        <div class="field"><label>${esc(t('d_user'))}</label><input type="text" id="o_puser" class="in ltr"></div></div>
        <div class="field"><label>${esc(t('d_pass'))}</label><input type="password" id="o_ppass" class="in"></div>`,
      () => `
        <div class="field"><label>${esc(t('o_root'))}</label><div class="inline"><input type="text" id="o_root" class="in ltr"><button class="btn" id="o_browse">${esc(t('d_browse'))}</button></div></div>
        <label class="check"><input type="checkbox" id="o_autocat"> ${esc(t('o_autocat'))}</label>
        <div class="listbox" style="max-height:none">${s.categories.map((c) => `<label style="cursor:default"><span style="min-width:110px;font-weight:600">${esc(c.name[I18N.lang])}</span><span class="mono ltr hint">${esc(c.dir || (s.downloadRoot + '/' + c.folder))}</span></label>`).join('')}</div>`,
      () => `
        <div class="field"><label>${esc(t('o_capExt'))}</label><textarea id="o_ext" class="ltr" spellcheck="false" style="min-height:96px"></textarea></div>
        <div class="field"><label>${esc(t('o_capMin'))}</label><input type="number" id="o_min" min="0" class="in"></div>
        <label class="check"><input type="checkbox" id="o_capall"> ${esc(t('o_capAll'))}</label>
        <div class="field"><label>${esc(t('o_excl'))}</label><textarea id="o_excl" class="ltr" spellcheck="false" style="min-height:80px"></textarea></div>`,
      () => `
        <div class="sec-title">${esc(t('b_title'))}</div><div class="hint">${esc(t('b_hint'))}</div>
        <div id="o_browsers" style="display:flex;flex-direction:column;gap:8px"></div>
        <div><button class="btn sm" id="o_folder">${icon_('folder', 16)}${esc(t('b_folder'))}</button></div>
        <div class="hint">${esc(t('o_bhint'))}</div>
        <div class="row2"><div class="field"><label>${esc(t('o_bport'))}</label><input type="text" class="in mono" readonly value="${br.port}"></div></div>
        <div class="field"><label>${esc(t('o_btoken'))}</label><div class="inline"><input type="text" id="o_token" class="in mono" readonly value="${esc(br.token)}"><button class="btn" id="o_tcopy">${icon_('copy', 18)}${esc(t('o_copy'))}</button></div></div>`,
      () => `
        <div style="display:flex;gap:18px;align-items:center"><img src="../assets/brand/thamara-app-icon.svg" width="76" height="76" alt="" onerror="this.remove()">
        <div><div class="big-num" style="font-family:var(--font-ui)">${esc(I18N.lang === 'ar' ? 'مدير تنزيلات ثمرة' : 'Thamara Download Manager')}</div>
        <div class="hint" style="margin-top:4px">${esc(t('o_version'))} <span class="mono">${esc(ver)}</span> · ${esc(t('tagline'))}</div></div></div>
        <p style="margin:0;color:var(--text-2)">${esc(t('o_aboutText'))}</p>`,
    ];
    const tabNames = [t('o_general'), t('o_conn'), t('o_save'), t('o_types'), t('o_browser'), t('o_about')];
    const body = h('<div style="display:flex;flex-direction:column;gap:14px"></div>');
    let cur = 0;
    const gather = () => {
      const g = (id) => $('#' + id, body);
      if (!g) return;
      if (g('o_lang')) { s.language = g('o_lang').value; s.theme = g('o_theme').value; s.clipboardMonitor = g('o_clip').checked; s.notifications = g('o_notif').checked; s.runOnStartup = g('o_startup').checked; s.closeToTray = g('o_tray').checked; s.showDropzone = g('o_drop').checked;
        s.siteLogins = g('o_logins').value.split(/\n/).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 3).map((p) => ({ host: p[0], user: p[1], pass: p.slice(2).join(' ') })); s.postCommand = g('o_post').value.trim(); }
      if (g('o_conn')) { s.connections = Number(g('o_conn').value); s.maxConcurrent = Number(g('o_maxc').value); s.speedLimit = Math.max(0, Number(g('o_speed').value) || 0); s.retries = Number(g('o_retries').value); s.timeout = Number(g('o_timeout').value); s.userAgent = g('o_ua').value.trim(); s.stallSeconds = Number(g('o_stall').value) || 15; s.autoRetryMax = Number(g('o_ar').value); s.resumeOnStart = g('o_rs').checked;
        s.proxy = { enabled: g('o_proxy').checked, host: g('o_phost').value.trim(), port: Number(g('o_pport').value) || 0, user: g('o_puser').value, pass: g('o_ppass').value }; }
      if (g('o_root')) { s.downloadRoot = g('o_root').value.trim(); s.autoCategorize = g('o_autocat').checked; }
      if (g('o_ext')) { s.captureExtensions = g('o_ext').value.split(/[\s,]+/).map((x) => x.replace(/^\./, '').toLowerCase()).filter(Boolean); s.captureMinSizeKB = Number(g('o_min').value) || 0; s.captureAll = g('o_capall').checked; s.excludeSites = g('o_excl').value.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean); }
    };
    const fill = () => {
      const g = (id) => $('#' + id, body);
      if (g('o_lang')) { g('o_lang').value = s.language; g('o_theme').value = s.theme; g('o_clip').checked = s.clipboardMonitor; g('o_notif').checked = s.notifications; g('o_startup').checked = !!s.runOnStartup; g('o_tray').checked = s.closeToTray !== false; g('o_drop').checked = !!s.showDropzone; g('o_logins').value = (s.siteLogins || []).map((l) => `${l.host} ${l.user} ${l.pass}`).join('\n'); g('o_post').value = s.postCommand || ''; }
      if (g('o_conn')) { g('o_conn').value = String(s.connections); g('o_maxc').value = s.maxConcurrent; g('o_speed').value = s.speedLimit; g('o_retries').value = s.retries; g('o_timeout').value = s.timeout; g('o_ua').value = s.userAgent || ''; g('o_stall').value = s.stallSeconds || 15; g('o_ar').value = s.autoRetryMax; g('o_rs').checked = s.resumeOnStart !== false;
        g('o_proxy').checked = s.proxy.enabled; g('o_phost').value = s.proxy.host; g('o_pport').value = s.proxy.port || ''; g('o_puser').value = s.proxy.user || ''; g('o_ppass').value = s.proxy.pass || ''; }
      if (g('o_root')) { g('o_root').value = s.downloadRoot; g('o_autocat').checked = s.autoCategorize; g('o_browse').addEventListener('click', async () => { const f = await api()('pickFolder'); if (f) g('o_root').value = f; }); }
      if (g('o_ext')) { g('o_ext').value = s.captureExtensions.join(', '); g('o_min').value = s.captureMinSizeKB || 0; g('o_capall').checked = !!s.captureAll; g('o_excl').value = (s.excludeSites || []).join('\n'); }
      if (g('o_browsers')) fillBrowsers();
      if (g('o_folder')) g('o_folder').addEventListener('click', () => api()('openExtensionFolder'));
      if (g('o_tcopy')) g('o_tcopy').addEventListener('click', async () => { await api()('copyText', br.token); window.App.toast({ kind: 'ok', title: t('o_copied') }); });
    };
    const fillBrowsers = async () => {
      const box = $('#o_browsers', body); if (!box) return;
      const list = await api()('browsers');
      box.innerHTML = list.length ? '' : `<div class="hint">${esc(t('b_none'))}</div>`;
      for (const b of list) {
        const row = h(`<div class="item2" style="display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg)"><b style="flex:1">${esc(b.name)}</b></div>`);
        const btn = h(`<button class="btn ${b.published ? 'cta' : ''} sm" ${b.published ? '' : 'disabled'}>${esc(b.published ? t('b_install') : t('b_unpub'))}</button>`);
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try { const r = await api()('installExtension', b.id); window.App.toast({ kind: r.ok ? 'ok' : 'bad', title: r.ok ? t('b_ok') : t('b_fail'), sub: r.ok ? '' : String(r.reason || '') }); } catch (e) { window.App.toast({ kind: 'bad', title: t('b_fail'), sub: String(e.message).slice(0, 140) }); }
          btn.disabled = false;
        });
        row.appendChild(btn); box.appendChild(row);
      }
    };
    const show = (i) => { gather(); cur = i; body.innerHTML = pages[i](); fill(); $$('.tabs button', ctl.el).forEach((b, j) => b.classList.toggle('on', j === i)); };
    const ctl = open({ title: t('o_title'), icon: icon_('settings', 22), body, wide: true, tabs: tabNames, buttons: [
      { label: t('d_cancel') },
      { label: t('o_save'), kind: 'primary', onClick: async () => { gather(); await api()('setSettings', s); window.App.toast({ kind: 'ok', title: t('o_saved') }); } },
    ] });
    $$('.tabs button', ctl.el).forEach((b, i) => b.addEventListener('click', () => show(i)));
    show(0);
  }

  // ---------- Scheduler ----------
  async function schedulerDialog() {
    let list = JSON.parse(JSON.stringify(await api()('schedules')));
    const body = h('<div style="display:flex;flex-direction:column;gap:14px"></div>');
    const draw = () => {
      body.innerHTML = list.length ? '' : `<div class="hint">${esc(t('s_empty'))}</div>`;
      list.forEach((sc, i) => {
        const el = h(`<div class="sched">
          <div class="row2"><div class="field"><label>${esc(t('s_name'))}</label><input type="text" data-k="name" value="${esc(sc.name || '')}"></div>
          <label class="check" style="align-self:end;min-height:38px"><input type="checkbox" data-k="enabled" ${sc.enabled ? 'checked' : ''}> ${esc(t('s_enabled'))}</label></div>
          <div class="row3"><div class="field"><label>${esc(t('s_start'))}</label><input type="time" data-k="startTime" value="${esc(sc.startTime || '')}"></div>
          <div class="field"><label>${esc(t('s_stop'))}</label><input type="time" data-k="stopTime" value="${esc(sc.stopTime || '')}"></div>
          <div class="field"><label>${esc(t('s_finish'))}</label><select data-k="onFinish">${['none', 'exit', 'sleep', 'shutdown'].map((v) => `<option value="${v}" ${sc.onFinish === v ? 'selected' : ''}>${esc(t('s_' + v))}</option>`).join('')}</select></div></div>
          <div class="field"><label>${esc(t('s_days'))}</label><div class="days">${t('days').map((d, di) => `<label><input type="checkbox" data-day="${di}" ${(!sc.days || !sc.days.length || sc.days.includes(di)) ? 'checked' : ''}> ${esc(d)}</label>`).join('')}</div></div>
          <div><button class="btn sm danger" data-del>${icon_('trash', 16)}${esc(t('s_del'))}</button></div></div>`);
        $$('[data-k]', el).forEach((inp) => inp.addEventListener('change', () => { sc[inp.dataset.k] = inp.type === 'checkbox' ? inp.checked : inp.value; }));
        $$('[data-day]', el).forEach(() => {}); // handled below
        $$('[data-day]', el).forEach((inp) => inp.addEventListener('change', () => { const ds = $$('[data-day]', el).filter((x) => x.checked).map((x) => Number(x.dataset.day)); sc.days = ds.length === 7 ? [] : ds; }));
        $('[data-del]', el).addEventListener('click', () => { list.splice(i, 1); draw(); });
        body.appendChild(el);
      });
    };
    open({ title: t('s_title'), icon: icon_('clock', 22), body, wide: true, buttons: [
      { label: t('s_new'), icon: 'add', grow: true, close: false, onClick: () => { list.push({ name: '', enabled: true, startTime: '02:00', stopTime: '', days: [], onFinish: 'none' }); draw(); return false; } },
      { label: t('d_cancel') },
      { label: t('o_save'), kind: 'primary', onClick: async () => { await api()('setSchedules', list.filter((x) => x.startTime)); window.App.toast({ kind: 'ok', title: t('o_saved') }); } },
    ] });
    draw();
  }

  // ---------- Site grabber ----------
  function grabberDialog() {
    let found = [];
    const body = h(`<div style="display:flex;flex-direction:column;gap:14px">
      <div class="field"><label>${esc(t('g_url'))}</label><input type="text" id="gu" class="in ltr" placeholder="https://example.com/files/"></div>
      <div class="row3"><div class="field"><label>${esc(t('g_depth'))}</label><select id="gd"><option>0</option><option selected>1</option><option>2</option><option>3</option></select></div>
      <div class="field" style="grid-column:span 2"><label>${esc(t('g_ext'))}</label><input type="text" id="ge" class="in ltr" placeholder="zip, pdf, mp4"></div></div>
      <label class="check"><input type="checkbox" id="gs" checked> ${esc(t('g_same'))}</label>
      <div id="gres" hidden><div class="hint" id="gsum" style="margin-bottom:8px"></div><div class="listbox" id="glist"></div></div>
      <div id="gerr" class="err-box" hidden></div></div>`);
    const ctl = open({ title: t('g_title'), icon: icon_('grabber', 22), body, wide: true, buttons: [
      { label: t('g_all'), grow: true, close: false, onClick: () => { const all = $$('#glist input', body); const on = !all.every((x) => x.checked); all.forEach((x) => { x.checked = on; }); return false; } },
      { label: t('d_close') },
      { label: t('g_scan'), kind: 'primary', icon: 'search', close: false, onClick: async (c, el) => {
        const u = $('#gu', body).value.trim(); const err = $('#gerr', body); err.hidden = true;
        if (!/^https?:\/\//i.test(u)) { err.textContent = t('d_invalid'); err.hidden = false; return false; }
        el.textContent = t('g_scanning'); el.disabled = true;
        try {
          const r = await api()('grab', u, { depth: Number($('#gd', body).value), extensions: $('#ge', body).value.split(/[\s,]+/).filter(Boolean), sameDomain: $('#gs', body).checked });
          found = r.files; $('#gres', body).hidden = false; $('#gsum', body).textContent = t('g_found', found.length, r.pages);
          $('#glist', body).innerHTML = found.map((f, i) => `<label><input type="checkbox" data-i="${i}" checked><span class="mono ltr" style="overflow-wrap:anywhere">${esc(f.url)}</span></label>`).join('');
        } catch (e) { err.textContent = t('d_checkFail'); err.hidden = false; }
        el.innerHTML = `${icon_('search', 18)}${esc(t('g_scan'))}`; el.disabled = false; return false;
      } },
      { label: t('g_addSel'), kind: 'cta', onClick: async () => {
        const sel = $$('#glist input', body).filter((x) => x.checked).map((x) => found[Number(x.dataset.i)].url);
        if (!sel.length) return false;
        await api()('addMany', sel, { start: false, queue: true, headers: { referer: $('#gu', body).value.trim() } });
        window.App.toast({ kind: 'ok', title: t('d_batchAdded', sel.length) });
      } },
    ] });
    return ctl;
  }

  // ---------- power countdown ----------
  function powerDialog({ action, seconds }) {
    let left = seconds; let timer;
    const body = h(`<div><p id="pwm" style="margin:0;font-size:var(--fs-body-lg)"></p></div>`);
    const upd = () => { $('#pwm', body).textContent = t(action === 'sleep' ? 'pw_sleep' : 'pw_shutdown', left); };
    const ctl = open({ title: t('pw_title'), icon: icon_('power', 22), body, onClose: () => clearInterval(timer), buttons: [{ label: t('pw_cancel'), kind: 'primary' }] });
    upd();
    timer = setInterval(() => { left--; if (left <= 0) { clearInterval(timer); api()('powerExecute', action); ctl.close(); } else upd(); }, 1000);
  }

  window.Dialogs = { open, confirmDlg, addDialog, fileInfoDialog, progressDialog, findMediaDialog, pairDialog, queueDialog, linksDialog, refreshDialog, optionsDialog, schedulerDialog, grabberDialog, powerDialog };
})();
