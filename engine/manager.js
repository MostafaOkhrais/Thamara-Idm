'use strict';
/**
 * Download manager: persistence, queue, categories, global speed limit, scheduler, batch + site grabber.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Download, hashFile, MAX_CONNECTIONS } = require('./download');
const { Limiter } = require('./throttle');
const { probe } = require('./probe');
const { DEFAULT_CATEGORIES, categorize, sanitizeName, fileNameFrom } = require('./categories');
const { expandPattern } = require('./batch');
const { SecretBox } = require('./secrets');

const DEFAULT_SETTINGS = {
  language: 'ar',
  theme: 'system', // light | dark | system
  downloadRoot: path.join(os.homedir(), 'Downloads', 'Thamara'),
  autoCategorize: true,
  connections: 8,
  maxConcurrent: 3,
  speedLimit: 0, // KB/s, 0 = unlimited
  retries: 6,
  timeout: 30,
  stallSeconds: 15,
  autoRetryMax: 8,        // automatic re-attempts after transient failures (network, 5xx)
  autoRetryDelayMs: 5000, // base delay, doubles each attempt (max 2 min)
  resumeOnStart: true,    // resume downloads that were running when the app closed
  userAgent: '',
  proxy: { enabled: false, host: '', port: 0, user: '', pass: '' },
  clipboardMonitor: true,
  notifications: true,
  captureExtensions: ['zip', 'rar', '7z', 'gz', 'tgz', 'bz2', 'xz', 'tar', 'iso', 'img', 'exe', 'msi', 'msix', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'appimage', 'jar', 'pdf', 'epub', 'mp3', 'm4a', 'wav', 'flac', 'ogg', 'mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'csv', 'torrent', 'bin'],
  captureMinSizeKB: 0,
  queues: [{ id: 'main', name: { ar: 'الطابور الرئيسي', en: 'Main queue' } }],
  allowInsecureTls: false, // accept self-signed certificates for FTPS (off by default)
  siteLogins: [], // [{ host, user, pass }] applied automatically to matching hosts
  captureAll: false,      // capture every http(s) download, not just the listed types
  excludeSites: [],       // hosts the extension must never intercept (suffix match)
  runOnStartup: false,
  postCommand: '', // optional command run after completion; %FILE% is replaced
  categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
};

function newId() { return crypto.randomBytes(6).toString('hex'); }

class Manager extends EventEmitter {
  constructor({ dataDir, settings, secrets } = {}) {
    super();
    this.dataDir = dataDir || path.join(os.homedir(), '.thamara-dm');
    this.secrets = secrets || new SecretBox({ keyFile: path.join(this.dataDir, 'secret.key') });
    this.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    this.downloads = new Map();
    this.globalLimiter = new Limiter(0);
    this.takenPaths = new Set();
    this.queueRunning = false;
    this.runningQueues = new Set();
    this.hostKeys = {
      file: path.join(this.dataDir, 'known_hosts.json'), map: {},
      /** Trust on first use: remember the SSH host key fingerprint, refuse if it later changes. */
      check: (id, fp) => {
        const k = this.hostKeys.map[id];
        if (!k) { this.hostKeys.map[id] = fp; try { fs.writeFileSync(this.hostKeys.file, JSON.stringify(this.hostKeys.map, null, 2), { mode: 0o600 }); } catch (_) { /* ignore */ } return true; }
        return k === fp;
      },
    };
    this.schedules = [];
    this._saveTimer = null;
    this._lastScheduleKey = {};
    this._emitTimers = new Map();
  }

  // ---------- lifecycle ----------
  async init() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    try {
      const s = JSON.parse(await fsp.readFile(path.join(this.dataDir, 'settings.json'), 'utf8'));
      this.settings = { ...DEFAULT_SETTINGS, ...s, proxy: { ...DEFAULT_SETTINGS.proxy, ...(s.proxy || {}) } };
      this._decryptSettings(this.settings);
    } catch (_) { /* first run */ }
    try { this.hostKeys.map = JSON.parse(await fsp.readFile(this.hostKeys.file, 'utf8')); } catch (_) { /* none yet */ }
    this.globalLimiter.setRate(this.settings.speedLimit * 1024);
    try {
      const data = JSON.parse(await fsp.readFile(path.join(this.dataDir, 'downloads.json'), 'utf8'));
      for (const rec of data.downloads || []) {
        // anything that was running when the app died becomes "paused" and can be resumed
        if (['downloading', 'connecting', 'retrying'].includes(rec.status)) { rec.status = 'paused'; rec.wasRunning = true; }
        this._decryptRec(rec);
        this._register(rec);
      }
      this.schedules = data.schedules || [];
    } catch (_) { /* nothing persisted yet */ }
    if (this.settings.resumeOnStart) {
      for (const d of this.downloads.values()) if (d.rec.wasRunning) { d.rec.wasRunning = false; d.start(); }
    }
    this._scheduler = setInterval(() => this._tickScheduler(), 15000);
    if (this._scheduler.unref) this._scheduler.unref();
    return this;
  }

  async shutdown() {
    this._closing = true;
    clearInterval(this._scheduler);
    for (const d of this.downloads.values()) if (d._retryTimer) clearTimeout(d._retryTimer);
    await this.pauseAll();
    await this.saveNow();
  }

  _ctx() {
    return {
      hostKeys: this.hostKeys,
      getSettings: () => this.settings, closing: () => this._closing, globalLimiter: this.globalLimiter, takenPaths: this.takenPaths,
      resolveDir: (name) => { const category = categorize(name, this.settings.categories); return { category, dir: this.categoryDir(category) }; },
    };
  }

  _register(rec) {
    const dl = new Download(rec, this._ctx());
    this.downloads.set(rec.id, dl);
    dl.on('progress', (snap) => this._emitThrottled('progress', snap));
    dl.on('status', (snap) => this.emit('update', snap));
    dl.on('info', (snap) => { this.emit('update', snap); this._scheduleSave(); });
    dl.on('end', (snap) => this._onEnd(dl, snap));
    return dl;
  }

  _emitThrottled(ev, snap) {
    this.emit(ev, snap);
    this._scheduleSave();
  }

  _scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => { this._saveTimer = null; this.saveNow().catch(() => {}); }, 1500);
  }

  async saveNow() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    const data = { version: 2, downloads: [...this.downloads.values()].map((d) => this._encryptedRec(d.rec)), schedules: this.schedules };
    const file = path.join(this.dataDir, 'downloads.json');
    await fsp.writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
    await fsp.rename(file + '.tmp', file);
  }

  async saveSettings() {
    const s = JSON.parse(JSON.stringify(this.settings));
    if (s.proxy) s.proxy.pass = this.secrets.encrypt(s.proxy.pass);
    s.siteLogins = (s.siteLogins || []).map((l) => ({ ...l, pass: this.secrets.encrypt(l.pass) }));
    const file = path.join(this.dataDir, 'settings.json');
    await fsp.writeFile(file + '.tmp', JSON.stringify(s, null, 2), { mode: 0o600 });
    await fsp.rename(file + '.tmp', file);
  }

  _decryptSettings(s) {
    if (s.proxy) s.proxy.pass = this.secrets.decrypt(s.proxy.pass);
    s.siteLogins = (s.siteLogins || []).map((l) => ({ ...l, pass: this.secrets.decrypt(l.pass) }));
  }

  _encryptedRec(rec) {
    const c = { ...rec };
    if (c.auth) c.auth = { ...c.auth, pass: this.secrets.encrypt(c.auth.pass) };
    if (c.headers && c.headers.cookie) c.headers = { ...c.headers, cookie: this.secrets.encrypt(c.headers.cookie) };
    return c;
  }

  _decryptRec(rec) {
    if (rec.auth) rec.auth.pass = this.secrets.decrypt(rec.auth.pass);
    if (rec.headers && rec.headers.cookie) rec.headers.cookie = this.secrets.decrypt(rec.headers.cookie);
  }

  async updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    if (patch.proxy) this.settings.proxy = { ...DEFAULT_SETTINGS.proxy, ...patch.proxy };
    this.settings.connections = Math.max(1, Math.min(MAX_CONNECTIONS, this.settings.connections | 0 || 8));
    this.settings.maxConcurrent = Math.max(1, Math.min(16, this.settings.maxConcurrent | 0 || 3));
    this.globalLimiter.setRate((this.settings.speedLimit || 0) * 1024);
    await this.saveSettings();
    this.emit('settings', this.settings);
    this._pump();
    return this.settings;
  }

  // ---------- helpers ----------
  categoryDir(categoryId) {
    const c = this.settings.categories.find((x) => x.id === categoryId);
    const base = this.settings.downloadRoot;
    if (!this.settings.autoCategorize || !c) return base;
    return c.dir || path.join(base, c.folder);
  }

  async probe(url, opts = {}) {
    const s = this.settings;
    const info = await probe(url, {
      hostKeys: this.hostKeys, insecureTls: !!this.settings.allowInsecureTls,
      auth: this.loginFor(url),
      ...opts,
      proxy: s.proxy.enabled ? s.proxy : null,
      userAgent: opts.userAgent || s.userAgent || undefined,
    });
    info.dir = this.categoryDir(info.category);
    return info;
  }

  // ---------- add / control ----------
  /**
   * @param {object} o { url, dir, fileName, category, headers:{referer,cookie,userAgent,extra}, auth, start, queue,
   *                     connections, speedLimit, description, checksum, overwrite, type }
   */
  async add(o) {
    const url = String(o.url || '').trim();
    if (!/^(https?|ftps?|sftp):\/\//i.test(url)) throw new Error('Unsupported or invalid URL');
    const isDash = o.type === 'dash' || /\.mpd(\?|$)/i.test(url);
    const isHls = !isDash && (o.type === 'hls' || /\.m3u8(\?|$)/i.test(url));
    let fileName = o.fileName ? sanitizeName(o.fileName) : fileNameFrom({ url });
    if (isHls && !o.fileName) fileName = fileName.replace(/\.m3u8?$/i, '') + '.ts';
    if (isDash && !o.fileName) fileName = fileName.replace(/\.mpd$/i, '') + '.mp4';
    const category = o.category || categorize(fileName, this.settings.categories);
    const rec = {
      id: newId(), url, finalUrl: null, fileName, fileNameLocked: !!o.fileName,
      dir: o.dir || this.categoryDir(category), category, categoryLocked: !!o.category, dirLocked: !!o.dir,
      size: -1, status: 'paused', error: null, etag: null, lastModified: null, acceptRanges: false,
      segments: [], headers: o.headers || {}, auth: o.auth || this.loginFor(url),
      connections: Math.max(1, Math.min(MAX_CONNECTIONS, o.connections || this.settings.connections)),
      speedLimit: o.speedLimit || 0, createdAt: Date.now(), description: o.description || '',
      queued: false, quality: o.quality || 'auto', queueId: o.queueId || 'main', mirrors: (o.mirrors || []).filter((u) => /^https?:\/\//i.test(u)), mirrorTries: 0, type: isDash ? 'dash' : isHls ? 'hls' : 'http', checksum: o.checksum || null, overwrite: !!o.overwrite,
      downloadedBytes: 0,
    };
    if (o.start === false) {
      rec.queued = !!o.queue;
      rec.status = rec.queued ? 'queued' : 'paused';
    }
    const dl = this._register(rec);
    this.emit('added', dl.snapshot());
    this._scheduleSave();
    if (o.start !== false) this.start(rec.id);
    else this._pump();
    return rec.id;
  }

  /** Add many URLs (e.g. from a batch pattern). */
  async addMany(urls, common = {}) {
    const ids = [];
    for (const url of urls) ids.push(await this.add({ ...common, url, fileName: undefined }));
    return ids;
  }

  expand(pattern, wildcard) { return expandPattern(pattern, { wildcard }); }

  start(id) {
    const dl = this.downloads.get(id);
    if (!dl) throw new Error('Unknown download');
    if (dl.running || dl.rec.status === 'completed') return;
    if (dl._retryTimer) { clearTimeout(dl._retryTimer); dl._retryTimer = null; }
    dl.rec.queued = false;
    dl.rec.autoRetries = 0;
    dl.start();
  }

  async pause(id) {
    const dl = this.downloads.get(id);
    if (!dl) return;
    if (dl._retryTimer) { clearTimeout(dl._retryTimer); dl._retryTimer = null; }
    if (dl.rec.status === 'retrying') { dl._setStatus('paused'); return; }
    if (dl.rec.status === 'queued') { dl.rec.queued = false; dl._setStatus('paused'); return; }
    await dl.pause();
  }

  async pauseAll() {
    await Promise.all([...this.downloads.values()].map((d) => (['queued', 'retrying'].includes(d.rec.status) ? this.pause(d.id) : d.pause())));
  }

  /** Move a download to the queue (status queued) — processed by startQueue. */
  enqueue(id) {
    const dl = this.downloads.get(id);
    if (!dl || dl.running || dl.rec.status === 'completed') return;
    dl.rec.queued = true;
    dl._setStatus('queued');
    this._pump();
  }

  startQueue(id = 'main') {
    this.runningQueues.add(id);
    this.queueRunning = this.runningQueues.size > 0;
    this.emit('queue', this.queueState());
    this._pump();
  }

  async stopQueue(id) {
    if (id) this.runningQueues.delete(id); else this.runningQueues.clear();
    this.queueRunning = this.runningQueues.size > 0;
    this.emit('queue', this.queueState());
  }

  queueState() { return { running: this.queueRunning, queues: [...this.runningQueues] }; }

  addQueue(name) {
    const id = newId();
    this.settings.queues = [...this.settings.queues, { id, name: { ar: name, en: name } }];
    this.saveSettings().catch(() => {});
    this.emit('settings', this.settings);
    return id;
  }

  async removeQueue(id) {
    if (id === 'main') return;
    this.settings.queues = this.settings.queues.filter((q) => q.id !== id);
    for (const d of this.downloads.values()) if (d.rec.queueId === id) d.rec.queueId = 'main';
    this.runningQueues.delete(id);
    await this.saveSettings();
    this.emit('settings', this.settings);
  }

  setQueue(id, queueId) { const d = this.downloads.get(id); if (d) { d.rec.queueId = queueId; this._scheduleSave(); this.emit('update', d.snapshot()); } }

  loginFor(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      const l = (this.settings.siteLogins || []).find((x) => x.host && (host === x.host.toLowerCase() || host.endsWith('.' + x.host.toLowerCase())));
      return l ? { user: l.user, pass: l.pass } : null;
    } catch (_) { return null; }
  }

  _runningCount() { return [...this.downloads.values()].filter((d) => d.running).length; }

  _pump() {
    if (!this.runningQueues.size) return;
    let free = this.settings.maxConcurrent - this._runningCount();
    for (const d of this.downloads.values()) {
      if (free <= 0) break;
      if (d.rec.queued && !d.running && d.rec.status === 'queued' && this.runningQueues.has(d.rec.queueId || 'main')) { d.rec.queued = false; d.start(); free--; }
    }
  }

  async remove(id, { deleteFile = false } = {}) {
    const dl = this.downloads.get(id);
    if (!dl) return;
    await dl.pause();
    this.downloads.delete(id);
    this.takenPaths.delete(dl.savePath);
    const targets = [dl.partPath, dl.partPath + '.v', dl.partPath + '.a'];
    if (deleteFile) targets.push(dl.savePath);
    for (const t of targets) { try { await fsp.rm(t, { force: true }); } catch (_) { /* ignore */ } }
    this.emit('removed', id);
    this._scheduleSave();
  }

  async redownload(id) {
    const dl = this.downloads.get(id);
    if (!dl) return;
    await dl.pause();
    for (const f of [dl.partPath, dl.partPath + '.v', dl.partPath + '.a']) { try { await fsp.rm(f, { force: true }); } catch (_) { /* ignore */ } }
    const r = dl.rec;
    r.media = null;
    r.segments = []; r.downloadedBytes = 0; r.completedAt = null; r.error = null; r.needsProbe = true;
    r.status = 'paused';
    this.start(id);
  }

  /**
   * IDM-style "refresh download address": give an expired/changed link a new URL while keeping the
   * already downloaded segments. Accepted only if it is the same file (size + ETag/Last-Modified).
   */
  async refreshUrl(id, newUrl, headers) {
    const dl = this.downloads.get(id);
    if (!dl) throw new Error('Unknown download');
    if (dl.rec.status === 'completed') throw new Error('Already completed');
    await dl.pause();
    const r = dl.rec;
    const info = await this.probe(newUrl, { referer: headers && headers.referer, cookie: headers && headers.cookie, userAgent: headers && headers.userAgent, auth: r.auth });
    if (r.size >= 0 && info.size >= 0 && info.size !== r.size) throw new Error('The new address points to a different file (size differs)');
    if (r.etag && info.etag && r.etag !== info.etag) throw new Error('The new address points to a different file (ETag differs)');
    if (!r.etag && r.lastModified && info.lastModified && r.lastModified !== info.lastModified) throw new Error('The new address points to a different file (date differs)');
    r.url = newUrl; r.finalUrl = info.finalUrl || newUrl; r.expired = false; r.error = null; r.autoRetries = 0;
    if (headers) r.headers = { ...r.headers, ...headers };
    r.status = 'paused';
    this._scheduleSave();
    this.start(id);
    return true;
  }

  async verify(id, algo = 'sha256') {
    const dl = this.downloads.get(id);
    if (!dl) throw new Error('Unknown download');
    const file = dl.rec.status === 'completed' ? dl.savePath : dl.partPath;
    return hashFile(file, algo);
  }

  setSpeedLimit(id, kbps) { const d = this.downloads.get(id); if (d) d.setSpeedLimit(kbps); }
  setConnections(id, n) { const d = this.downloads.get(id); if (d) d.setConnections(n); }

  list() { return [...this.downloads.values()].map((d) => d.snapshot()); }
  get(id) { const d = this.downloads.get(id); return d ? d.snapshot() : null; }

  _onEnd(dl, snap) {
    this.emit('update', snap);
    this._scheduleSave();
    if (snap.status === 'completed') {
      this.emit('completed', snap);
      dl.rec.autoRetries = 0;
      this._runPostCommand(dl);
    } else if (snap.status === 'retrying') {
      const n = dl.rec.autoRetries = (dl.rec.autoRetries || 0) + 1;
      const delay = Math.min(120000, this.settings.autoRetryDelayMs * 2 ** (n - 1));
      dl._retryTimer = setTimeout(() => { dl._retryTimer = null; if (dl.rec.status === 'retrying') dl.start(); }, delay);
      if (dl._retryTimer.unref) dl._retryTimer.unref();
    } else if (snap.status === 'error') {
      if (!this._tryMirror(dl)) this.emit('failed', snap);
    }
    this._pump();
    if (this.runningQueues.size && this._runningCount() === 0 && ![...this.downloads.values()].some((d) => d.rec.status === 'queued' && this.runningQueues.has(d.rec.queueId || 'main'))) {
      this.runningQueues.clear();
      this.queueRunning = false;
      this.emit('queue', this.queueState());
      this.emit('queue-finished');
    }
  }

  /** On permanent failure, rotate to the next mirror (same size/ETag required, progress is kept). */
  _tryMirror(dl) {
    const r = dl.rec;
    if (!r.mirrors || !r.mirrors.length || (r.mirrorTries || 0) >= r.mirrors.length * 2) return false;
    r.mirrorTries = (r.mirrorTries || 0) + 1;
    const next = r.mirrors.shift();
    r.mirrors.push(r.url);
    this.refreshUrl(dl.id, next).catch(() => { dl._setStatus('error'); this.emit('failed', dl.snapshot()); });
    return true;
  }

  _runPostCommand(dl) {
    const cmd = this.settings.postCommand;
    if (!cmd) return;
    const { execFile } = require('child_process');
    const parts = cmd.split(' ').map((p) => p.replace('%FILE%', dl.savePath));
    execFile(parts[0], parts.slice(1), { timeout: 600000 }, (err) => {
      if (err) this.emit('hook-error', { id: dl.id, error: err.message });
    });
  }

  // ---------- site grabber ----------
  async grab(startUrl, opts = {}) {
    return require('./grabber').crawl(startUrl, {
      proxy: this.settings.proxy.enabled ? this.settings.proxy : null, ...opts,
    });
  }

  // ---------- scheduler ----------
  /** schedule: {id,name,enabled,startTime:'HH:MM',stopTime?:'HH:MM',days:[0-6],onFinish:'none'|'exit'|'sleep'|'shutdown'} */
  setSchedules(list) {
    this.schedules = (list || []).map((s) => ({ ...s, id: s.id || newId() }));
    this._scheduleSave();
    return this.schedules;
  }

  _tickScheduler(now = new Date()) {
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const day = now.getDay();
    const stamp = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${hhmm}`;
    for (const s of this.schedules) {
      if (!s.enabled) continue;
      if (s.days && s.days.length && !s.days.includes(day)) continue;
      if (s.startTime === hhmm && this._lastScheduleKey[s.id + 's'] !== stamp) {
        this._lastScheduleKey[s.id + 's'] = stamp;
        this.activeSchedule = s;
        this.emit('schedule-start', s);
        this.startQueue(s.queueId || 'main');
      }
      if (s.stopTime && s.stopTime === hhmm && this._lastScheduleKey[s.id + 'e'] !== stamp) {
        this._lastScheduleKey[s.id + 'e'] = stamp;
        this.emit('schedule-stop', s);
        this.stopQueue(s.queueId || 'main');
        this.pauseAll();
      }
    }
  }
}

module.exports = { Manager, DEFAULT_SETTINGS };
