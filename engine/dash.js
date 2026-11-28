'use strict';
/**
 * MPEG-DASH (mpd), on-demand profile: SegmentTemplate (number/time/timeline), SegmentList, BaseURL-only.
 * Picks best video + best audio representation, downloads both, merges with ffmpeg (stream copy).
 * Not supported by design: live (dynamic) manifests, multi-period splicing (first period only) and any
 * ContentProtection (DRM) — those are refused with a clear error rather than producing garbage.
 */
const fsp = require('fs').promises;
const { XMLParser } = require('fast-xml-parser');
const net = require('./net');
const { ffmpegPath, mux } = require('./ffmpeg');

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const A = (n, k) => (n ? n['@_' + k] : undefined);
const fatal = (m, extra) => Object.assign(new Error(m), { fatal: true }, extra);

function isoDuration(s) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(s || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}
const fmt = (tpl, vars) => tpl.replace(/\$(RepresentationID|Number|Bandwidth|Time)(?:%0(\d+)d)?\$/g, (_, k, w) => {
  const v = String(vars[k] ?? '');
  return w ? v.padStart(Number(w), '0') : v;
}).replace(/\$\$/g, '$');

function parseMpd(xml, mpdUrl) {
  const p = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true,
    isArray: (n) => ['Period', 'AdaptationSet', 'Representation', 'S', 'ContentProtection', 'BaseURL', 'SegmentURL'].includes(n) });
  const root = p.parse(xml).MPD;
  if (!root) throw fatal('Not a DASH manifest');
  if (A(root, 'type') === 'dynamic') throw fatal('Live (dynamic) DASH streams are not supported');
  const period = arr(root.Period)[0];
  if (!period) throw fatal('DASH manifest has no Period');
  const total = isoDuration(A(period, 'duration')) || isoDuration(A(root, 'mediaPresentationDuration'));
  const baseOf = (parent, node) => { const b = arr(node && node.BaseURL)[0]; const t = b && (typeof b === 'object' ? b['#text'] : b); return t ? new URL(String(t), parent).href : parent; };
  let b0 = baseOf(mpdUrl, root); b0 = baseOf(b0, period);
  const sets = [];
  for (const as of arr(period.AdaptationSet)) {
    const asBase = baseOf(b0, as);
    if (arr(as.ContentProtection).length) throw fatal('DRM-protected stream (ContentProtection): protected media cannot be downloaded', { drm: true });
    for (const rep of arr(as.Representation)) {
      if (arr(rep.ContentProtection).length) throw fatal('DRM-protected stream (ContentProtection): protected media cannot be downloaded', { drm: true });
      const mime = A(rep, 'mimeType') || A(as, 'mimeType') || '';
      const type = A(as, 'contentType') || (mime.split('/')[0]) || (A(rep, 'codecs') && /avc|hev|vp0?9|av01/.test(A(rep, 'codecs')) ? 'video' : '');
      sets.push({ as, rep, type, bw: Number(A(rep, 'bandwidth')) || 0, h: Number(A(rep, 'height')) || 0, lang: A(as, 'lang'), base: baseOf(asBase, rep), id: A(rep, 'id') });
    }
  }
  return { sets, total, period };
}

function buildTrack(s, total) {
  const { as, rep, base } = s;
  const tpl = { ...(as.SegmentTemplate || {}), ...(rep.SegmentTemplate || {}) };
  const tlNode = (rep.SegmentTemplate && rep.SegmentTemplate.SegmentTimeline) || (as.SegmentTemplate && as.SegmentTemplate.SegmentTimeline);
  const vars = { RepresentationID: s.id, Bandwidth: s.bw };
  if (Object.keys(tpl).length) {
    const timescale = Number(tpl['@_timescale']) || 1;
    const start = tpl['@_startNumber'] != null ? Number(tpl['@_startNumber']) : 1;
    const media = tpl['@_media']; const init = tpl['@_initialization'];
    const segs = [];
    if (tlNode) {
      let t = 0, n = start;
      for (const S of arr(tlNode.S)) {
        if (A(S, 't') != null) t = Number(A(S, 't'));
        const d = Number(A(S, 'd')); const rpt = Number(A(S, 'r')) || 0;
        for (let k = 0; k <= rpt; k++) { segs.push({ url: new URL(fmt(media, { ...vars, Number: n, Time: t }), base).href }); t += d; n++; }
      }
    } else {
      const dur = Number(tpl['@_duration']) / timescale;
      if (!dur || !total) throw fatal('DASH template without timeline needs a known duration');
      const count = Math.ceil(total / dur);
      for (let k = 0; k < count; k++) segs.push({ url: new URL(fmt(media, { ...vars, Number: start + k, Time: k * Number(tpl['@_duration']) }), base).href });
    }
    return { init: init ? { url: new URL(fmt(init, vars), base).href } : null, segs };
  }
  const list = rep.SegmentList || as.SegmentList;
  if (list) {
    const ini = list.Initialization;
    return {
      init: ini ? { url: new URL(A(ini, 'sourceURL'), base).href, range: A(ini, 'range') } : null,
      segs: arr(list.SegmentURL).map((u) => ({ url: new URL(A(u, 'media') || '', base).href, range: A(u, 'mediaRange') })),
    };
  }
  // BaseURL only / SegmentBase: the representation is one self-contained file
  return { init: null, segs: [{ url: base, single: true }] };
}

function pick(sets, type, quality) {
  const c = sets.filter((s) => s.type === type).sort((a, b) => b.bw - a.bw);
  if (!c.length) return null;
  if (type === 'video' && quality && quality !== 'auto') {
    const q = Number(quality);
    return c.find((s) => s.h === q || s.bw === q) || c.find((s) => s.h && s.h <= q) || c[0];
  }
  return c[0];
}

async function listRepresentations(url, opts) {
  const { text } = await net.getText(url, opts);
  const { sets } = parseMpd(text, url);
  return sets.filter((s) => s.type === 'video').map((s) => ({ id: s.id, bw: s.bw, h: s.h })).sort((a, b) => b.bw - a.bw);
}

async function run(dl) {
  const r = dl.rec;
  const opts = { ...dl._netOpts(), headers: dl._headers() };
  await fsp.mkdir(r.dir, { recursive: true });
  const { text, headers } = await net.getText(r.url, opts);
  const { sets, total } = parseMpd(text, r.url);
  const v = pick(sets, 'video', r.quality), a = pick(sets, 'audio');
  if (!v && !a) throw fatal('No downloadable video/audio representation in the manifest');
  const vt = v && buildTrack(v, total), at = a && buildTrack(a, total);
  if ((v && a) && !ffmpegPath()) throw fatal('This stream has separate audio and video; ffmpeg is required to merge them');
  const { uniquePath } = require('./download');
  const { downloadTrack, makeProgress, mediaState } = require('./media');
  const fresh = !r.media;
  const media = mediaState(r, [...(vt ? vt.segs.map((x) => x.url) : []), '--audio--', ...(at ? at.segs.map((x) => x.url) : [])]);
  if (fresh || !media.nameSet) {
    const stem = r.fileName.replace(/\.(mpd|mp4|m4s|webm)$/i, '');
    if (!r.fileNameLocked || !/\.(mp4|mka|m4a)$/i.test(r.fileName)) r.fileName = stem + (v ? '.mp4' : '.m4a');
    r.fileName = uniquePath(r.dir, r.fileName, dl.ctx.takenPaths);
    media.nameSet = true;
  } else dl.ctx.takenPaths.add(dl.savePath);
  r.acceptRanges = false;
  const prog = makeProgress(dl, (vt ? vt.segs.length : 0) + (at ? at.segs.length : 0));
  dl._setStatus('downloading');
  const tmpV = dl.partPath + '.v', tmpA = dl.partPath + '.a';
  if (media.stage === 'download') {
    if (vt) await downloadTrack(dl, { segs: vt.segs, init: vt.init, outPath: tmpV, prog, state: media.v });
    if (at) await downloadTrack(dl, { segs: at.segs, init: at.init, outPath: tmpA, prog, state: media.a });
    media.stage = 'mux';
  }
  const inputs = [vt && tmpV, at && tmpA].filter(Boolean);
  await mux(inputs, dl.partPath, { format: v ? 'mp4' : 'ipod', signal: dl.abort.signal });
  for (const f of [tmpV, tmpA]) { try { await fsp.rm(f, { force: true }); } catch (_) { /* ignore */ } }
  const st = await fsp.stat(dl.partPath);
  r.size = st.size;
  r.segments = [{ start: 0, end: st.size - 1, pos: st.size }];
  r.media = null;
  void headers;
}

module.exports = { run, parseMpd, listRepresentations };
