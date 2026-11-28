'use strict';
const path = require('path');

const DEFAULT_CATEGORIES = [
  { id: 'compressed', name: { ar: 'مضغوطات', en: 'Compressed' }, folder: 'Compressed',
    exts: ['zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'bz2', 'xz', 'zst', 'iso', 'cab', 'lzh', 'arj', 'sit'] },
  { id: 'documents', name: { ar: 'مستندات', en: 'Documents' }, folder: 'Documents',
    exts: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'odt', 'ods', 'epub', 'csv', 'md', 'mobi'] },
  { id: 'music', name: { ar: 'موسيقى', en: 'Music' }, folder: 'Music',
    exts: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'oga', 'm4a', 'wma', 'opus', 'aiff', 'mid'] },
  { id: 'video', name: { ar: 'فيديو', en: 'Video' }, folder: 'Video',
    exts: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', '3gp', 'ts', 'm3u8', 'ogv'] },
  { id: 'programs', name: { ar: 'برامج', en: 'Programs' }, folder: 'Programs',
    exts: ['exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'appimage', 'bat', 'sh', 'jar', 'msix', 'run'] },
  { id: 'images', name: { ar: 'صور', en: 'Images' }, folder: 'Images',
    exts: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'svg', 'webp', 'tiff', 'ico', 'heic', 'psd', 'avif'] },
  { id: 'other', name: { ar: 'عام', en: 'General' }, folder: 'General', exts: [] },
];

function extOf(name) {
  const e = path.extname(String(name || '')).replace('.', '').toLowerCase();
  return e;
}

function categorize(fileName, categories = DEFAULT_CATEGORIES) {
  const e = extOf(fileName);
  if (e) {
    for (const c of categories) if (c.exts.includes(e)) return c.id;
  }
  return 'other';
}

/** Sanitize a file name for all major filesystems. */
function sanitizeName(name) {
  let n = String(name || '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/\s+/g, ' ').trim();
  n = n.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + n;
  if (!n) n = 'download';
  if (Buffer.byteLength(n) > 200) {
    const ext = path.extname(n);
    n = n.slice(0, 150) + ext;
  }
  return n;
}

function parseContentDisposition(v) {
  if (!v) return null;
  let m = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(v);
  if (m) {
    try {
      return decodeURIComponent(m[2].trim().replace(/^"|"$/g, ''));
    } catch (_) { /* fall through */ }
  }
  m = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(v) || /filename\s*=\s*([^;]+)/i.exec(v);
  if (m) {
    let s = m[1].trim().replace(/\\(.)/g, '$1');
    // Some servers send UTF-8 bytes interpreted as latin1.
    if (/[À-ÿ][\u0080-¿]/.test(s)) {
      try { s = Buffer.from(s, 'latin1').toString('utf8'); } catch (_) { /* ignore */ }
    }
    try { if (/%[0-9a-f]{2}/i.test(s)) s = decodeURIComponent(s); } catch (_) { /* ignore */ }
    return s;
  }
  return null;
}

const MIME_EXT = {
  'application/zip': 'zip', 'application/pdf': 'pdf', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3',
  'image/jpeg': 'jpg', 'image/png': 'png', 'application/x-7z-compressed': '7z',
  'application/vnd.apple.mpegurl': 'm3u8', 'video/webm': 'webm', 'application/gzip': 'gz',
  'application/x-msdownload': 'exe', 'text/html': 'html', 'application/json': 'json',
};

function fileNameFrom({ url, contentDisposition, contentType }) {
  let name = parseContentDisposition(contentDisposition);
  if (!name) {
    try {
      const u = new URL(url);
      const last = u.pathname.split('/').filter(Boolean).pop();
      if (last) name = decodeURIComponent(last);
      else name = u.hostname;
    } catch (_) { name = 'download'; }
  }
  name = sanitizeName(name);
  if (!path.extname(name) && contentType) {
    const e = MIME_EXT[String(contentType).split(';')[0].trim().toLowerCase()];
    if (e) name += '.' + e;
  }
  return name;
}

module.exports = { DEFAULT_CATEGORIES, categorize, sanitizeName, fileNameFrom, parseContentDisposition, extOf };
