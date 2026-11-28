'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, dialog, shell, clipboard, Notification, nativeTheme, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Manager } = require('../engine/manager');
const { SecretBox } = require('../engine/secrets');
const { Bridge, DEFAULT_PORT } = require('../engine/bridge');
const { extOf } = require('../engine/categories');

const TEST = !!process.env.THAMARA_TEST;
if (process.env.THAMARA_DATA) app.setPath('userData', process.env.THAMARA_DATA);
if (!TEST && !app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let dropWin = null, win = null, tray = null, manager = null, bridge = null, quitting = false, lastClip = '';
const assets = (f) => path.join(__dirname, '..', 'assets', f);

function send(ev, data) { if (win && !win.isDestroyed()) win.webContents.send(ev, data); }

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1220, height: 760, minWidth: 940, minHeight: 600, show: false,
    title: 'مدير تنزيلات ثمرة — Thamara Download Manager',
    icon: assets('icon.png'), backgroundColor: dark ? '#0C1411' : '#F7F5F0', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'), process.env.THAMARA_NOSPLASH ? { query: { nosplash: '1' } } : undefined);
  win.once('ready-to-show', () => { if (!process.env.THAMARA_HIDDEN) win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!quitting && !TEST && manager.settings.closeToTray !== false) { e.preventDefault(); win.hide(); }
  });
}

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(assets(nativeTheme.shouldUseDarkColors || process.platform === 'linux' ? 'tray.png' : 'tray-dark.png')));
  } catch (_) { return; }
  const rebuild = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'فتح ثمرة', click: showWindow },
    { label: 'إضافة رابط…', click: () => { showWindow(); send('focus-add'); } },
    { type: 'separator' },
    { label: 'بدء الطابور', click: () => manager.startQueue() },
    { label: 'إيقاف الكل', click: () => manager.pauseAll() },
    { type: 'separator' },
    { label: 'خروج', click: () => { quitting = true; app.quit(); } },
  ]));
  rebuild();
  tray.setToolTip('مدير تنزيلات ثمرة');
  tray.on('click', showWindow);
}

function toggleDropzone(on) {
  if (!on) { if (dropWin && !dropWin.isDestroyed()) dropWin.close(); dropWin = null; return false; }
  if (dropWin && !dropWin.isDestroyed()) return true;
  const { screen } = require('electron');
  const wa = screen.getPrimaryDisplay().workArea;
  dropWin = new BrowserWindow({
    width: 92, height: 92, x: wa.x + wa.width - 120, y: wa.y + wa.height - 130, frame: false, transparent: true, resizable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false, title: 'Thamara DropZone',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  dropWin.setMenu(null);
  dropWin.loadFile(path.join(__dirname, '..', 'ui', 'dropzone.html'));
  dropWin.once('ready-to-show', () => dropWin.showInactive());
  dropWin.on('closed', () => { dropWin = null; });
  return true;
}

function ownDownload(id) {
  const s = manager.get(id);
  if (!s) throw new Error('unknown download');
  return s;
}

const api = {
  list: () => manager.list(),
  settings: () => manager.settings,
  setSettings: (patch) => manager.updateSettings(patch).then((s) => { applySettingsSideEffects(); return s; }),
  probe: (url, opts) => manager.probe(url, opts || {}),
  add: (o) => manager.add(o),
  addMany: (urls, common) => manager.addMany(urls, common),
  expand: (pattern, wildcard) => manager.expand(pattern, wildcard),
  start: (id) => manager.start(id),
  pause: (id) => manager.pause(id),
  pauseAll: () => manager.pauseAll(),
  enqueue: (id) => manager.enqueue(id),
  startQueue: (id) => manager.startQueue(id),
  stopQueue: (id) => manager.stopQueue(id),
  queueState: () => manager.queueState(),
  addQueue: (name) => manager.addQueue(name),
  removeQueue: (id) => manager.removeQueue(id),
  setQueue: (id, q) => manager.setQueue(id, q),
  remove: (id, deleteFile) => manager.remove(id, { deleteFile: !!deleteFile }),
  redownload: (id) => manager.redownload(id),
  refreshUrl: (id, url, headers) => manager.refreshUrl(id, url, headers),
  setSpeedLimit: (id, kbps) => manager.setSpeedLimit(id, kbps),
  setConnections: (id, n) => manager.setConnections(id, n),
  verify: (id, algo) => manager.verify(id, algo),
  grab: (url, opts) => manager.grab(url, opts),
  findMedia: (url, headers) => require('../engine/extractor').extract(url, { proxy: manager.settings.proxy.enabled ? manager.settings.proxy : null, auth: manager.loginFor(url), ...(headers || {}) }),
  variants: async (url, headers) => {
    const o = { proxy: manager.settings.proxy.enabled ? manager.settings.proxy : null, headers: require('../engine/probe').reqHeaders({ referer: headers && headers.referer, cookie: headers && headers.cookie, userAgent: headers && headers.userAgent }) };
    try {
      if (/\.m3u8(\?|$)/i.test(url)) return (await require('../engine/hls').listVariants(url, o)).map((v) => ({ h: v.h, bw: v.bw, res: v.res }));
      if (/\.mpd(\?|$)/i.test(url)) return (await require('../engine/dash').listRepresentations(url, o)).map((v) => ({ h: v.h, bw: v.bw, res: v.h ? `x${v.h}` : '' }));
    } catch (_) { /* no list */ }
    return [];
  },
  schedules: () => manager.schedules,
  setSchedules: (l) => manager.setSchedules(l),
  bridgeInfo: () => ({ port: bridge.port, token: bridge.token }),
  openFile: async (id) => { const s = ownDownload(id); if (s.status === 'completed') return shell.openPath(path.join(s.dir, s.fileName)); },
  showInFolder: (id) => { const s = ownDownload(id); const f = path.join(s.dir, s.fileName + (s.status === 'completed' ? '' : '.thamara')); shell.showItemInFolder(fs.existsSync(f) ? f : s.dir); },
  pickFolder: async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; },
  dropzone: (on) => toggleDropzone(on),
  readClipboard: () => clipboard.readText(),
  copyText: (t) => clipboard.writeText(String(t)),
  browsers: () => {
    const inst = require('./extension-installer'); const store = inst.loadStore();
    return inst.detectBrowsers().map((b) => ({ ...b, published: b.id === 'firefox' ? !!(store.firefox && store.firefox.xpi) : !!(store[b.id] && store[b.id].id) }));
  },
  installExtension: async (id) => {
    const inst = require('./extension-installer'); const store = inst.loadStore();
    const r = await inst.install(id, { store });
    if (!r.ok && r.openPage) shell.openExternal(r.openPage);
    return r;
  },
  openExtensionFolder: () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(__dirname, '..', 'extension')),
  openExternal: (u) => { if (/^https?:\/\//.test(u)) shell.openExternal(u); },
  dropUrls: (urls) => {
    const list = (urls || []).filter((u) => /^https?:\/\//i.test(String(u))).slice(0, 5000);
    showWindow();
    if (list.length === 1) send('add-request', { url: list[0], kind: 'download' }); else if (list.length) send('links-request', { urls: list });
  },
  showMain: () => showWindow(),
  pairDecision: (id, allow) => bridge.decidePair(id, !!allow),
  powerExecute: (action) => require('./power').execute(action),
  quit: () => { quitting = true; app.quit(); },
  version: () => app.getVersion(),
};

ipcMain.handle('api', async (_e, name, ...args) => {
  if (!Object.prototype.hasOwnProperty.call(api, name)) throw new Error('unknown api ' + name);
  return api[name](...args);
});

function applySettingsSideEffects() {
  try { app.setLoginItemSettings({ openAtLogin: !!manager.settings.runOnStartup }); } catch (_) { /* unsupported */ }
  if (manager.settings.showDropzone) toggleDropzone(true); else toggleDropzone(false);
}

function isCapturable(u) {
  if (!/^https?:\/\/\S+$/i.test(u)) return false;
  try {
    const url = new URL(u);
    const e = extOf(url.pathname);
    return manager.settings.captureExtensions.includes(e) || /\.m3u8$/i.test(url.pathname);
  } catch (_) { return false; }
}

function startClipboardWatch() {
  setInterval(() => {
    if (!manager.settings.clipboardMonitor) return;
    let t = '';
    try { t = clipboard.readText().trim(); } catch (_) { return; }
    if (t && t !== lastClip) { lastClip = t; if (isCapturable(t)) { send('clipboard-url', t); } }
  }, 1200);
}

async function boot() {
  const { safeStorage } = require('electron');
  const dataDir = path.join(app.getPath('userData'), 'data');
  let osBackend = null;
  try { if (!TEST && safeStorage.isEncryptionAvailable()) osBackend = { encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) }; } catch (_) { /* keep file-key backend */ }
  manager = new Manager({ dataDir, secrets: new SecretBox({ keyFile: path.join(dataDir, 'secret.key'), os: osBackend }) });
  await manager.init();
  let token;
  const tokenFile = path.join(app.getPath('userData'), 'bridge-token');
  try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch (_) { /* first run */ }
  if (!token) { token = crypto.randomBytes(24).toString('hex'); fs.mkdirSync(path.dirname(tokenFile), { recursive: true }); fs.writeFileSync(tokenFile, token, { mode: 0o600 }); }
  bridge = new Bridge(manager, { token, port: Number(process.env.THAMARA_PORT) || DEFAULT_PORT, version: app.getVersion() });
  try { await bridge.start(); } catch (_) { bridge.port = 0; await bridge.start(); }
  bridge.on('add-request', (p) => { showWindow(); send('add-request', p); });
  bridge.on('pair-request', (p) => { showWindow(); send('pair-request', p); });
  bridge.on('links-request', (p) => { showWindow(); send('links-request', p); });

  for (const ev of ['added', 'update', 'progress', 'removed', 'queue', 'settings', 'queue-finished']) manager.on(ev, (d) => send(ev, d));
  manager.on('completed', (s) => {
    send('completed', s);
    if (manager.settings.notifications && Notification.isSupported() && !TEST) {
      const n = new Notification({ title: 'اكتمل التنزيل · Download complete', body: s.fileName, icon: assets('icon.png') });
      n.on('click', () => { showWindow(); });
      n.show();
    }
  });
  manager.on('failed', (s) => send('failed', s));
  manager.on('queue-finished', () => {
    const sch = manager.activeSchedule;
    if (!sch || !sch.onFinish || sch.onFinish === 'none') return;
    if (sch.onFinish === 'exit') { quitting = true; app.quit(); return; }
    showWindow();
    send('power-countdown', { action: sch.onFinish, seconds: 30 });
  });

  createWindow();
  if (!TEST) createTray();
  applySettingsSideEffects();
  if (manager.settings.showDropzone) toggleDropzone(true);
  startClipboardWatch();
}

app.on('second-instance', (_e, argv) => {
  showWindow();
  const url = argv.find((a) => /^https?:\/\//i.test(a));
  if (url) send('add-request', { url, kind: 'download' });
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (TEST || process.platform !== 'darwin') { /* tray keeps app alive unless quitting */ if (quitting || TEST) app.quit(); } });
app.whenReady().then(boot);
app.on('will-quit', () => { try { manager.saveNow(); } catch (_) { /* ignore */ } });
