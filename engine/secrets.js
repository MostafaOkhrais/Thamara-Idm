'use strict';
/**
 * Encrypts secrets (site passwords, proxy password, cookies) before they touch disk.
 *  - default: AES-256-GCM with a random key kept in a 0600 key file next to the data
 *  - optional OS backend (Electron safeStorage -> Keychain / DPAPI / libsecret) can be supplied
 * Honest scope: protects against casual reads, backups, sync and file sharing of settings.json —
 * not against malware running as the same user.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

class SecretBox {
  constructor({ keyFile, os } = {}) {
    this.keyFile = keyFile;
    this.os = os || null; // { encrypt(str)->Buffer, decrypt(Buffer)->str }
    this._key = null;
  }
  _getKey() {
    if (this._key) return this._key;
    try {
      const k = Buffer.from(fs.readFileSync(this.keyFile, 'utf8').trim(), 'base64');
      if (k.length === 32) return (this._key = k);
    } catch (_) { /* create below */ }
    const k = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, k.toString('base64'), { mode: 0o600 });
    return (this._key = k);
  }
  isEncrypted(v) { return typeof v === 'string' && /^(enc1|os1):/.test(v); }
  encrypt(plain) {
    if (plain == null || plain === '' || this.isEncrypted(plain)) return plain;
    if (this.os) {
      try { return 'os1:' + this.os.encrypt(String(plain)).toString('base64'); } catch (_) { /* fall back */ }
    }
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this._getKey(), iv);
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return 'enc1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  decrypt(v) {
    if (!this.isEncrypted(v)) return v; // legacy plaintext is accepted, re-encrypted on next save
    try {
      if (v.startsWith('os1:')) return this.os.decrypt(Buffer.from(v.slice(4), 'base64'));
      const raw = Buffer.from(v.slice(5), 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', this._getKey(), raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch (_) { return ''; } // key lost / tampered: treat as missing, never crash
  }
}
module.exports = { SecretBox };
