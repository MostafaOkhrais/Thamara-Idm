'use strict';
/**
 * One-click browser-extension installer.
 * Browsers do not allow silent installs of arbitrary extensions. The only supported silent route is an
 * administrator-installed *policy* that force-installs the extension from the official store, which this
 * module writes (elevating via UAC / pkexec / macOS admin prompt). It needs the extension to be published:
 * ids/URLs come from extension/store.json.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const BROWSERS = {
  chrome:  { name: 'Google Chrome',  kind: 'chromium', win: ['Google\\Chrome\\Application\\chrome.exe'], mac: ['/Applications/Google Chrome.app'], linux: ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'], regKey: 'SOFTWARE\\Policies\\Google\\Chrome', linuxPolicy: '/etc/opt/chrome/policies/managed' },
  edge:    { name: 'Microsoft Edge', kind: 'chromium', win: ['Microsoft\\Edge\\Application\\msedge.exe'], mac: ['/Applications/Microsoft Edge.app'], linux: ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge'], regKey: 'SOFTWARE\\Policies\\Microsoft\\Edge', linuxPolicy: '/etc/opt/edge/policies/managed' },
  brave:   { name: 'Brave',          kind: 'chromium', win: ['BraveSoftware\\Brave-Browser\\Application\\brave.exe'], mac: ['/Applications/Brave Browser.app'], linux: ['/opt/brave.com/brave/brave', '/usr/bin/brave-browser'], regKey: 'SOFTWARE\\Policies\\BraveSoftware\\Brave', linuxPolicy: '/etc/brave/policies/managed' },
  firefox: { name: 'Mozilla Firefox', kind: 'firefox', win: ['Mozilla Firefox\\firefox.exe'], mac: ['/Applications/Firefox.app'], linux: ['/usr/lib/firefox/firefox', '/usr/lib64/firefox/firefox', '/opt/firefox/firefox', '/usr/bin/firefox'] },
};

/** Packaged: extension/ is an extraResource (resources/extension), NOT inside app.asar. Dev: ../extension. */
function storePath(resourcesPath = process.resourcesPath, exists = fs.existsSync) {
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'extension', 'store.json'));
  candidates.push(path.join(__dirname, '..', 'extension', 'store.json'));
  return candidates.find((f) => exists(f)) || candidates[candidates.length - 1];
}

function loadStore(file = storePath()) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return {}; }
}

function detectBrowsers(platform = process.platform, exists = fs.existsSync, env = process.env) {
  const out = [];
  for (const [id, b] of Object.entries(BROWSERS)) {
    let found = null;
    if (platform === 'win32') {
      for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)) for (const rel of b.win) { const p = path.join(root, rel); if (exists(p)) { found = p; break; } }
    } else if (platform === 'darwin') found = b.mac.find((p) => exists(p)) || null;
    else found = b.linux.find((p) => exists(p)) || null;
    if (found) out.push({ id, name: b.name, path: found });
  }
  return out;
}

/** Pure: what would be written for this browser/platform (so it can be reviewed and tested). */
function policyPlan(browserId, platform, store, browserPath) {
  const b = BROWSERS[browserId]; const s = store && store[browserId];
  if (!b || !s) return { ok: false, reason: 'unknown browser' };
  if (b.kind === 'chromium') {
    if (!s.id) return { ok: false, reason: 'not-published', openPage: s.page || null };
    const entry = `${s.id};${s.updateUrl}`;
    if (platform === 'win32') return { ok: true, mode: 'registry', hive: 'HKLM', key: `${b.regKey}\\ExtensionInstallForcelist`, valueName: '1', value: entry };
    if (platform === 'linux') return { ok: true, mode: 'file', file: path.posix.join(b.linuxPolicy, 'thamara-dm.json'), json: { ExtensionInstallForcelist: [entry] } };
    return { ok: false, reason: 'manual', openPage: s.page || null }; // macOS needs an MDM profile; open the store page instead
  }
  // Firefox: distribution/policies.json next to the executable (all platforms)
  if (!s.xpi) return { ok: false, reason: 'not-published', openPage: s.page || null };
  const dir = platform === 'darwin' ? path.join(browserPath, 'Contents', 'Resources', 'distribution') : path.join(path.dirname(browserPath), 'distribution');
  return { ok: true, mode: 'file', file: path.join(dir, 'policies.json'), merge: true,
    json: { policies: { ExtensionSettings: { [s.id]: { installation_mode: 'force_installed', install_url: s.xpi } } } } };
}

function sh(cmd, args) { return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 120000 }, (e, so, se) => (e ? reject(Object.assign(e, { stderr: se })) : resolve(so)))); }

async function elevatedWrite(plan, platform) {
  if (plan.mode === 'registry') {
    const args = ['add', `${plan.hive}\\${plan.key}`, '/v', plan.valueName, '/t', 'REG_SZ', '/d', plan.value, '/f'];
    const ps = `Start-Process -FilePath reg.exe -ArgumentList '${args.map((a) => `"${a}"`).join(' ').replace(/'/g, "''")}' -Verb RunAs -Wait`;
    return sh('powershell.exe', ['-NoProfile', '-Command', ps]);
  }
  let json = plan.json;
  if (plan.merge) { try { const cur = JSON.parse(fs.readFileSync(plan.file, 'utf8')); json = { policies: { ...cur.policies, ExtensionSettings: { ...(cur.policies || {}).ExtensionSettings, ...plan.json.policies.ExtensionSettings } } }; } catch (_) { /* new file */ } }
  const tmp = path.join(os.tmpdir(), `thamara-policy-${Date.now()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2));
  const script = `mkdir -p '${path.dirname(plan.file)}' && cp '${tmp}' '${plan.file}' && chmod 644 '${plan.file}'`;
  if (platform === 'darwin') return sh('osascript', ['-e', `do shell script "${script.replace(/"/g, '\\"')}" with administrator privileges`]);
  if (platform === 'win32') {
    const ps = `Start-Process -FilePath cmd.exe -ArgumentList '/c mkdir "${path.dirname(plan.file)}" & copy /Y "${tmp}" "${plan.file}"' -Verb RunAs -Wait`;
    return sh('powershell.exe', ['-NoProfile', '-Command', ps]);
  }
  return sh('pkexec', ['sh', '-c', script]);
}

async function install(browserId, { platform = process.platform, store = loadStore(), browsers = detectBrowsers() } = {}) {
  const b = browsers.find((x) => x.id === browserId);
  if (!b) return { ok: false, reason: 'not-installed' };
  const plan = policyPlan(browserId, platform, store, b.path);
  if (!plan.ok) return plan;
  await elevatedWrite(plan, platform);
  return { ok: true, restartBrowser: true };
}

module.exports = { detectBrowsers, policyPlan, install, loadStore, storePath, BROWSERS };
