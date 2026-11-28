'use strict';
/**
 * HLS (m3u8): master playlist variant choice, AES-128, fMP4 init, byte ranges, and separate audio renditions
 * (merged with ffmpeg stream-copy). Encrypted with anything other than AES-128 (e.g. SAMPLE-AES/FairPlay) is refused.
 */
const fsp = require('fs').promises;
const path = require('path');
const net = require('./net');
const { ffmpegPath, mux } = require('./ffmpeg');

function parseAttrs(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(line))) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}

function drmError(msg) { return Object.assign(new Error(msg), { fatal: true, drm: true }); }

async function fetchLines(url, opts) {
  const { text } = await net.getText(url, opts);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw Object.assign(new Error('Not an HLS playlist'), { fatal: true });
  return lines;
}

function parseMedia(lines, url) {
  const base = new URL(url);
  const segs = [];
  let key = null, map = null, seq = 0, byteNext = 0, range = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = parseInt(l.split(':')[1], 10) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(l.slice(11));
      if (a.METHOD === 'NONE') key = null;
      else if (a.METHOD === 'AES-128' && (!a.KEYFORMAT || a.KEYFORMAT === 'identity')) key = { uri: new URL(a.URI, base).href, iv: a.IV || null };
      else throw drmError(`Protected stream (${a.METHOD}${a.KEYFORMAT ? ' / ' + a.KEYFORMAT : ''}): DRM-protected media cannot be downloaded`);
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(l.slice(11));
      map = { url: new URL(a.URI, base).href, range: a.BYTERANGE ? brange(a.BYTERANGE, 0).range : null };
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      const r = brange(l.slice(17), byteNext); range = r.range; byteNext = r.next;
    } else if (!l.startsWith('#')) {
      segs.push({ url: new URL(l, base).href, seq: seq + segs.length, key, range });
      range = null;
    }
  }
  return { segs, map, isFmp4: !!map };
}
function brange(v, prevEnd) {
  const [len, off] = v.split('@').map(Number);
  const start = off != null && !Number.isNaN(off) ? off : prevEnd;
  return { range: `${start}-${start + len - 1}`, next: start + len };
}

/** Returns { variants:[{url,bw,res,audio}], audios:{group:[{uri,name,lang,def}]} } for a master, or null for a media playlist. */
function parseMaster(lines, url) {
  if (!lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) return null;
  const base = new URL(url);
  const variants = []; const audios = {};
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      const a = parseAttrs(l.slice(l.indexOf(':') + 1));
      const uri = lines[i + 1];
      if (uri && !uri.startsWith('#')) variants.push({ url: new URL(uri, base).href, bw: parseInt(a.BANDWIDTH || '0', 10), res: a.RESOLUTION || '', audio: a.AUDIO || null, h: parseInt((a.RESOLUTION || '0x0').split('x')[1], 10) || 0 });
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttrs(l.slice(13));
      if (a.TYPE === 'AUDIO') (audios[a['GROUP-ID']] = audios[a['GROUP-ID']] || []).push({ uri: a.URI ? new URL(a.URI, base).href : null, name: a.NAME, lang: a.LANGUAGE, def: a.DEFAULT === 'YES' });
    }
  }
  return { variants, audios };
}

/** Variant listing for UIs (quality picker). */
async function listVariants(url, opts) {
  const m = parseMaster(await fetchLines(url, opts), url);
  return m ? m.variants.sort((a, b) => b.bw - a.bw) : [];
}

function pickVariant(variants, quality) {
  const sorted = [...variants].sort((a, b) => b.bw - a.bw);
  if (quality && quality !== 'auto') {
    const q = Number(quality);
    const exact = sorted.find((v) => v.h === q || v.bw === q);
    if (exact) return exact;
    const under = sorted.find((v) => v.h && v.h <= q);
    if (under) return under;
  }
  return sorted[0];
}

async function run(dl) {
  const r = dl.rec;
  const opts = { ...dl._netOpts(), headers: dl._headers() };
  await fsp.mkdir(r.dir, { recursive: true });
  let url = r.url;
  let lines = await fetchLines(url, opts);
  let audioUrl = null;
  const master = parseMaster(lines, url);
  if (master) {
    const v = pickVariant(master.variants, r.quality);
    if (!v) throw Object.assign(new Error('No variants in master playlist'), { fatal: true });
    url = v.url;
    const group = v.audio && master.audios[v.audio];
    const aud = group && (group.find((x) => x.def && x.uri) || group.find((x) => x.uri));
    if (aud) audioUrl = aud.uri; // audio rendition lives in its own playlist: needs merging
    lines = await fetchLines(url, opts);
  }
  const video = parseMedia(lines, url);
  if (!video.segs.length) throw Object.assign(new Error('Empty playlist'), { fatal: true });
  let audio = null;
  if (audioUrl) { audio = parseMedia(await fetchLines(audioUrl, opts), audioUrl); if (!audio.segs.length) audio = null; }
  const ff = ffmpegPath();
  const wantMp4 = !!audio || video.isFmp4 || (ff && dl.ctx.getSettings().hlsToMp4 !== false);
  if (audio && !ff) throw Object.assign(new Error('This stream has separate audio and video; ffmpeg is required to merge them'), { fatal: true });

  const { downloadTrack, makeProgress, mediaState } = require('./media');
  const { uniquePath } = require('./download');
  const fresh = !r.media;
  const media = mediaState(r, [...video.segs.map((x) => x.url), ...(audio ? ['--audio--', ...audio.segs.map((x) => x.url)] : [])]);
  if (fresh || !media.nameSet) {
    const stem = r.fileName.replace(/\.(m3u8?|ts|mp4|m4s)$/i, '');
    if (!r.fileNameLocked || !/\.(ts|mp4)$/i.test(r.fileName)) r.fileName = stem + (wantMp4 ? '.mp4' : '.ts');
    r.fileName = uniquePath(r.dir, r.fileName, dl.ctx.takenPaths);
    media.nameSet = true;
  } else dl.ctx.takenPaths.add(dl.savePath); // resuming: keep the chosen name
  r.acceptRanges = false;
  const prog = makeProgress(dl, video.segs.length + (audio ? audio.segs.length : 0));
  dl._setStatus('downloading');

  const tmpV = dl.partPath + '.v', tmpA = dl.partPath + '.a';
  const toTs = !audio && !video.isFmp4 && !wantMp4; // plain HLS without remux: the single track is the output
  if (media.stage === 'download') {
    await downloadTrack(dl, { segs: video.segs, init: video.map, outPath: toTs ? dl.partPath : tmpV, prog, state: media.v });
    if (audio) await downloadTrack(dl, { segs: audio.segs, init: audio.map, outPath: tmpA, prog, state: media.a });
    media.stage = 'mux';
  }
  if (!toTs) {
    try {
      if (audio) await mux([tmpV, tmpA], dl.partPath, { format: 'mp4', signal: dl.abort.signal });
      else await mux([tmpV], dl.partPath, { format: 'mp4', extra: video.isFmp4 ? [] : ['-bsf:a', 'aac_adtstoasc'], signal: dl.abort.signal });
    } catch (e) {
      if (audio || video.isFmp4 || dl.stopped) throw e;
      // remux is only cosmetic for plain HLS: keep the raw .ts if ffmpeg objects
      try { await fsp.rm(dl.partPath, { force: true }); } catch (_) { /* ignore */ }
      dl.ctx.takenPaths.delete(dl.savePath);
      r.fileName = uniquePath(r.dir, r.fileName.replace(/\.mp4$/i, '.ts'), dl.ctx.takenPaths);
      await fsp.rename(tmpV, dl.partPath);
    }
    for (const f of [tmpV, tmpA]) { try { await fsp.rm(f, { force: true }); } catch (_) { /* ignore */ } }
  }
  const st = await fsp.stat(dl.partPath);
  r.size = st.size;
  r.segments = [{ start: 0, end: st.size - 1, pos: st.size }];
  r.media = null;
  dl.ctx.takenPaths.add(dl.savePath);
}

module.exports = { run, listVariants, parseMaster, parseMedia, path };
