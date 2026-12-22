'use strict';
// Adflix library manager (3.2.10): every file on disk, scan diffs,
// metadata completeness, the missing-metadata work queue, local field
// edits and file probing.
//
// The film library stays read-only: this module only ever reads it.
// Everything it persists (the scan index, seen/dismissed new files,
// queue position, local edits, probe results) lives in one additive
// JSON file in the data dir (`adflix-library.json`), written
// atomically through state-file.js like every other Grabbit state
// file. A local edit is an owner-typed override layered over the
// library/TPDB metadata at display time; it never writes the library
// and clearing it returns the film to exactly its previous metadata.
//
// Paths the browser sends are only ever matched against the server's
// own scan index (or the film scan), segment by segment, and the real
// path is re-proven inside the root before anything is probed. The
// scan is bounded (file count, depth) and incremental in effect: the
// persisted index carries size+mtime per path, so a rescan reports
// new/changed/removed instead of starting from nothing, and probe
// results are cached against size+mtime.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const stateFile = require('./state-file');
const { isPlainName, insideRoots, extOf } = require('./media-viewer');
const { titleFromName } = require('./adflix-library');

const VERSION = 1;
const MAX_FILES = 30000;
const MAX_DEPTH = 8;
// What a browser plays without help (same set as adflix-library.js).
const PLAYABLE_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov']);
// Video containers the library may hold that Adflix cannot play as-is.
const VIDEO_EXTS = new Set([...PLAYABLE_EXTS,
  'mkv', 'avi', 'wmv', 'flv', 'ts', 'm2ts', 'mts', 'vob', 'mpg', 'mpeg',
  '3gp', 'ogv', 'rm', 'rmvb', 'asf', 'divx', 'f4v']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'bmp', 'tif', 'tiff']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'opus', 'ogg', 'flac', 'wav', 'aac', 'm4b', 'wma']);
const SUBTITLE_EXTS = new Set(['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx']);
// The descriptive fields completeness is measured over, in display
// order. `everything` (no field at all) is a filter, not a field.
const META_FIELDS = ['poster', 'performers', 'studio', 'genres', 'plot', 'date', 'nfo'];
const MISSING_FILTERS = ['everything', ...META_FIELDS];
// Folders the library itself maintains; listed, but flagged system so
// they never pollute the missing/orphan queues.
const SYSTEM_DIRS = new Set(['.posters', '.actors']);

const stemOf = (name) => {
  const e = extOf(name);
  return e ? name.slice(0, -(e.length + 1)) : name;
};

function kindOfFile(name) {
  const e = extOf(name);
  if (VIDEO_EXTS.has(e)) return 'video';
  if (IMAGE_EXTS.has(e)) return 'image';
  if (AUDIO_EXTS.has(e)) return 'audio';
  if (SUBTITLE_EXTS.has(e)) return 'subtitle';
  if (e === 'nfo') return 'nfo';
  return 'other';
}

// A filename cleaned for a metadata search: no extension, no release
// tags or quality tokens, no studio/date prefix, separators as spaces.
// "Studio.Example.2024-06-25.Night.Shift.1080p.WEB-DL.x264.mp4" with
// studio "Studio Example" -> "Night Shift". Deterministic; the owner
// can still edit the query before searching.
const RELEASE_TOKENS = new Set([
  '1080p', '720p', '480p', '2160p', '4k', 'uhd', 'hdr', 'web', 'webdl',
  'webrip', 'dl', 'bluray', 'blu', 'ray', 'brrip', 'dvdrip', 'hdtv', 'x264',
  'x265', 'h264', 'h265', 'hevc', 'avc', 'aac', 'ac3', 'dts', 'mp4',
  'mkv', 'proper', 'repack', 'internal', 'limited', 'xxx', 'sd', 'hd',
  'fhd', 'remux', 'extended', 'uncut', 'multi', 'subs', 'subbed',
]);
function cleanTitle(filename, studio) {
  let t = stemOf(String(filename || '').split('/').pop() || '');
  t = t.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  // Separators first so the studio/date prefix rules see words.
  t = t.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const fromName = titleFromName(t.replace(/ - /g, ' - '), studio);
  t = fromName.title;
  const st = String(studio || '').replace(/[._]+/g, ' ').trim().toLowerCase();
  if (st && t.toLowerCase().startsWith(st)) {
    t = t.slice(st.length).replace(/^[\s-]+/, '');
  }
  t = t.replace(/^\d{4}-\d{2}-\d{2}\s*-?\s*/, '');
  const words = t.split(/[\s-]+/).filter(Boolean)
    .filter((w) => !RELEASE_TOKENS.has(w.toLowerCase()));
  // A trailing year is search noise once the title stands alone, but
  // only drop it when real title words remain.
  if (words.length > 1 && /^(19|20)\d{2}$/.test(words[words.length - 1])) words.pop();
  const out = words.join(' ').trim();
  return out || stemOf(String(filename || '').split('/').pop() || '');
}

// One bounded walk of the whole library root. -> { files, truncated,
// scannedDirs } where files are { path, name, folder, ext, kind,
// size, mtime, system } with `/`-joined root-relative paths. Symlinks
// are never followed (a link could point out of the library), hidden
// and `_` folders are included (this view is "everything on disk")
// but the library's own `.posters`/`.actors` are flagged system.
// onProgress(count) is called as entries accumulate so the rescan UI
// can show progress; the walk yields to the event loop regularly.
async function scanAllFiles(root, {
  maxFiles = MAX_FILES,
  maxDepth = MAX_DEPTH,
  readdir = fs.promises.readdir,
  stat = fs.promises.stat,
  onProgress = null,
} = {}) {
  const files = [];
  let truncated = false;
  let scannedDirs = 0;
  const queue = [[]]; // folder paths as segment arrays
  while (queue.length) {
    const parts = queue.shift();
    let entries;
    try {
      entries = await readdir(path.join(root, ...parts), { withFileTypes: true });
    } catch {
      continue;
    }
    scannedDirs += 1;
    for (const e of entries) {
      if (!isPlainName(e.name)) continue;
      if (e.isDirectory()) {
        if (parts.length < maxDepth && e.name.toUpperCase() !== 'VIDEO_TS') {
          queue.push([...parts, e.name]);
        } else if (e.name.toUpperCase() === 'VIDEO_TS') {
          queue.push([...parts, e.name]); // listed, not playable: still on disk
        }
        continue;
      }
      if (!e.isFile()) continue; // symlinks and specials are not listed
      if (files.length >= maxFiles) { truncated = true; continue; }
      let st;
      try {
        st = await stat(path.join(root, ...parts, e.name));
      } catch {
        continue;
      }
      const rel = [...parts, e.name].join('/');
      files.push({
        path: rel,
        name: e.name,
        folder: parts.join('/'),
        ext: extOf(e.name),
        kind: kindOfFile(e.name),
        size: st.size,
        mtime: Math.round(st.mtimeMs),
        system: parts.some((seg) => SYSTEM_DIRS.has(seg)),
      });
      if (onProgress && files.length % 200 === 0) onProgress(files.length);
    }
    // Keep the server responsive on a large network share.
    if (scannedDirs % 25 === 0) await new Promise((r) => setImmediate(r));
    if (truncated && files.length >= maxFiles) break;
  }
  if (onProgress) onProgress(files.length);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated, scannedDirs };
}

// Previous index ({ path: {size, mtime} }) vs the fresh file list.
// -> { added, changed, removed } as path arrays, sorted.
function diffScans(previous, files) {
  const prev = previous && typeof previous === 'object' ? previous : {};
  const now = new Map((files || []).map((f) => [f.path, f]));
  const added = [];
  const changed = [];
  for (const f of files || []) {
    const old = prev[f.path];
    if (!old) added.push(f.path);
    else if (old.size !== f.size || old.mtime !== f.mtime) changed.push(f.path);
  }
  const removed = Object.keys(prev).filter((p) => !now.has(p));
  return {
    added: added.sort(),
    changed: changed.sort(),
    removed: removed.sort(),
  };
}

const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const hasList = (v) => Array.isArray(v) && v.length > 0;

// Metadata status for one video file, from every source layered the
// way the film pages display it: local edit > confirmed TPDB override
// > library (.nfo / folder / poster file). `film` is the library scan
// row (or null when the file is not a listed film: unsupported codec
// container, too deep, hidden folder, ...). -> { fields, missing,
// completeness, badges, status }.
function metadataStatus({ film = null, override = null, local = null, hasNfo = false } = {}) {
  const pick = (localVal, overrideVal, filmVal) =>
    (localVal !== undefined && localVal !== null && localVal !== '' ? localVal
      : overrideVal !== undefined && overrideVal !== null && overrideVal !== '' ? overrideVal
        : filmVal);
  const fields = {
    poster: !!(film && (film.poster || film.thumb))
      || !!(override && (override.imageUrl || override.frontUrl || override.posterUrl)),
    performers: hasList(pick(local && local.actors, override && override.actors, film && film.actors)),
    studio: hasText(pick(local && local.studio, override && override.studio, film && film.studio)),
    genres: hasList(pick(local && local.genres, override && override.genres, film && film.genres)),
    plot: hasText(pick(local && local.plot, override && override.plot, film && film.plot)),
    date: hasText(pick(local && local.date, override && override.date, film && film.date))
      || !!(film && film.year) || !!(override && override.year),
    nfo: !!hasNfo,
  };
  const missing = META_FIELDS.filter((f) => !fields[f]);
  const completeness = Math.round(
    (META_FIELDS.length - missing.length) / META_FIELDS.length * 100);
  const badges = [];
  if (override) badges.push('tpdb');
  if (local) badges.push('override');
  if (hasNfo) badges.push('nfo');
  for (const f of missing) badges.push(`missing-${f}`);
  const status = missing.length === 0 ? 'complete'
    : missing.length === META_FIELDS.length ? 'missing' : 'partial';
  return { fields, missing, completeness, badges, status };
}

// Every scanned file enriched for the library view: film link,
// metadata status for videos, orphan flags for .nfo/poster files with
// no video beside them, the exact size+name duplicate hint (never a
// delete suggestion), probe results and new-file flags.
// ctx: { filmsById, overrides, locals, probes, newPaths }
function classifyFiles(files, ctx = {}) {
  const filmsById = ctx.filmsById || new Map();
  const overrides = ctx.overrides || {};
  const locals = ctx.locals || {};
  const probes = ctx.probes || {};
  const newPaths = ctx.newPaths || new Set();
  const list = Array.isArray(files) ? files : [];

  // Folder contents, for nfo/poster pairing and orphan detection.
  const byFolder = new Map();
  for (const f of list) {
    if (!byFolder.has(f.folder)) byFolder.set(f.folder, []);
    byFolder.get(f.folder).push(f);
  }
  const videoStemsIn = (folder) => new Set(
    (byFolder.get(folder) || []).filter((f) => f.kind === 'video')
      .map((f) => stemOf(f.name)));
  const nfoFor = (f) => {
    const siblings = byFolder.get(f.folder) || [];
    const stem = stemOf(f.name);
    if (siblings.some((s) => s.name === `${stem}.nfo`)) return true;
    const videos = siblings.filter((s) => s.kind === 'video');
    return videos.length === 1 && siblings.some((s) => s.name === 'movie.nfo');
  };

  // Exact size + name duplicates only: same name, same byte size, in
  // different folders. A hint for the owner, nothing more.
  const dupKey = (f) => `${f.name.toLowerCase()}|${f.size}`;
  const dupCounts = new Map();
  for (const f of list) {
    if (f.kind !== 'video' || f.system) continue;
    dupCounts.set(dupKey(f), (dupCounts.get(dupKey(f)) || 0) + 1);
  }

  return list.map((f) => {
    const film = filmsById.get(f.path) || null;
    const probe = probes[f.path]
      && probes[f.path].size === f.size && probes[f.path].mtime === f.mtime
      ? probes[f.path].result : null;
    const row = {
      ...f,
      filmId: film ? film.id : null,
      title: film ? film.title : null,
      studio: film ? film.studio : (f.folder.split('/')[1] || null),
      playable: f.kind === 'video' && PLAYABLE_EXTS.has(f.ext),
      isNew: newPaths.has(f.path),
      probe,
      broken: !!(probe && probe.broken),
      duplicateHint: f.kind === 'video' && !f.system && dupCounts.get(dupKey(f)) > 1,
      orphan: false,
      meta: null,
    };
    if (f.kind === 'video' && !f.system) {
      row.meta = metadataStatus({
        // An unlisted video still sits in a studio folder; that
        // folder is its studio for completeness purposes.
        film: film || { studio: row.studio },
        override: overrides[f.path] || null,
        local: locals[f.path] || null,
        hasNfo: nfoFor(f),
      });
      if (!row.playable) row.meta.status = 'unsupported';
      else if (!film) row.meta.status = 'unrecognised';
      if (row.broken) row.meta.status = 'broken';
      row.meta.badges = [
        ...(row.playable ? [] : ['unsupported']),
        ...(film ? [] : ['unrecognised']),
        ...(row.broken ? ['broken'] : []),
        ...row.meta.badges,
      ];
    }
    if (!f.system && (f.kind === 'nfo' || f.kind === 'image')) {
      const stems = videoStemsIn(f.folder);
      const stem = stemOf(f.name);
      const base = stem.replace(/-(poster|thumb|fanart|backdrop)$/i, '');
      const paired = stems.has(stem) || stems.has(base)
        || (f.name === 'movie.nfo' && stems.size === 1)
        || (['poster', 'folder', 'cover'].includes(stem.toLowerCase()) && stems.size >= 1);
      // Performer pictures in .actors are system; other images that
      // pair with nothing are orphan posters. Non-poster images are
      // only orphans when they look like artwork for a missing film.
      row.orphan = !paired && (f.kind === 'nfo'
        || /-(poster|thumb|fanart|backdrop)$/i.test(stem)
        || ['poster', 'folder', 'cover'].includes(stem.toLowerCase()));
      if (row.orphan) row.meta = { status: 'orphan', badges: ['orphan'], missing: [], completeness: null, fields: null };
    }
    return row;
  });
}

// Library-wide completeness over the recognised+unrecognised videos
// (system files and non-videos never count).
function completenessSummary(rows) {
  const videos = (rows || []).filter((r) => r.kind === 'video' && !r.system && r.meta);
  const missingCounts = { everything: 0 };
  for (const f of META_FIELDS) missingCounts[f] = 0;
  let complete = 0;
  let broken = 0;
  let unsupported = 0;
  let orphans = 0;
  let sum = 0;
  for (const r of videos) {
    sum += r.meta.completeness;
    if (r.meta.missing.length === 0) complete += 1;
    if (r.meta.missing.length === META_FIELDS.length) missingCounts.everything += 1;
    for (const f of r.meta.missing) missingCounts[f] += 1;
    if (r.broken) broken += 1;
    if (!r.playable) unsupported += 1;
  }
  for (const r of rows || []) if (r.orphan) orphans += 1;
  return {
    videos: videos.length,
    complete,
    percent: videos.length ? Math.round(sum / videos.length) : 100,
    missing: missingCounts,
    broken,
    unsupported,
    orphans,
  };
}

const SORTS = {
  name: (a, b) => a.name.localeCompare(b.name),
  path: (a, b) => a.path.localeCompare(b.path),
  size: (a, b) => a.size - b.size,
  modified: (a, b) => a.mtime - b.mtime,
  completeness: (a, b) => ((a.meta && a.meta.completeness) ?? 101)
    - ((b.meta && b.meta.completeness) ?? 101),
  duration: (a, b) => ((a.probe && a.probe.durationSec) || 0)
    - ((b.probe && b.probe.durationSec) || 0),
};

// Filter + sort + paginate classified rows. Pure; the route passes
// query params through. perPage is clamped so one answer stays small
// however large the library is.
function queryFiles(rows, {
  q = '', status = '', folder = '', ext = '', kind = '',
  minSize = null, maxSize = null, from = null, to = null,
  missing = '', sort = 'modified', dir = 'desc',
  page = 1, perPage = 50,
} = {}) {
  const needle = String(q || '').toLowerCase();
  let list = (rows || []).filter((r) => {
    if (needle && !r.path.toLowerCase().includes(needle)) return false;
    if (status && (!r.meta || r.meta.status !== status)) return false;
    if (folder && !(r.folder === folder || r.folder.startsWith(`${folder}/`))) return false;
    if (ext && r.ext !== String(ext).toLowerCase().replace(/^\./, '')) return false;
    if (kind && r.kind !== kind) return false;
    if (minSize !== null && r.size < minSize) return false;
    if (maxSize !== null && r.size > maxSize) return false;
    if (from !== null && r.mtime < from) return false;
    if (to !== null && r.mtime > to) return false;
    if (missing) {
      if (!r.meta || r.kind !== 'video') return false;
      if (missing === 'everything') {
        if (r.meta.missing.length !== META_FIELDS.length) return false;
      } else if (!r.meta.missing.includes(missing)) return false;
    }
    return true;
  });
  const cmp = SORTS[sort] || SORTS.modified;
  list = list.slice().sort((a, b) => (dir === 'asc' ? cmp(a, b) : -cmp(a, b))
    || a.path.localeCompare(b.path));
  const per = Math.max(1, Math.min(200, Math.floor(perPage) || 50));
  const pages = Math.max(1, Math.ceil(list.length / per));
  const at = Math.max(1, Math.min(pages, Math.floor(page) || 1));
  return {
    total: list.length,
    page: at,
    perPage: per,
    pages,
    rows: list.slice((at - 1) * per, at * per),
  };
}

// The missing-metadata work queue: videos missing the chosen field
// (or everything), worst completeness first, oldest first inside a
// tie, so working through it is stable and resumable.
function missingQueue(rows, missing = 'everything') {
  const want = MISSING_FILTERS.includes(missing) ? missing : 'everything';
  return (rows || [])
    .filter((r) => r.kind === 'video' && !r.system && r.meta
      && (want === 'everything'
        ? r.meta.missing.length > 0
        : r.meta.missing.includes(want)))
    .sort((a, b) => a.meta.completeness - b.meta.completeness
      || a.mtime - b.mtime || a.path.localeCompare(b.path));
}

const csvCell = (v) => {
  const s = String(v === null || v === undefined ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// The missing-metadata list as a download. CSV for a spreadsheet,
// JSON for anything else; same rows either way.
function exportMissing(rows, format = 'csv') {
  const list = missingQueue(rows, 'everything').map((r) => ({
    path: r.path,
    name: r.name,
    folder: r.folder,
    size: r.size,
    modified: new Date(r.mtime).toISOString(),
    status: r.meta.status,
    completeness: r.meta.completeness,
    missing: r.meta.missing,
  }));
  if (format === 'json') return JSON.stringify({ count: list.length, files: list }, null, 2);
  const head = 'path,name,folder,size,modified,status,completeness,missing';
  const lines = list.map((r) => [r.path, r.name, r.folder, r.size, r.modified,
    r.status, r.completeness, r.missing.join(' ')].map(csvCell).join(','));
  return [head, ...lines].join('\n') + '\n';
}

// A local field edit as typed in the film panel -> the stored shape,
// or null when nothing usable was sent. Empty string clears a field
// back to the layer below; lists accept arrays or comma text.
function sanitiseLocalEdit(input, savedAt) {
  const c = input && typeof input === 'object' ? input : {};
  const text = (v, max) => {
    if (typeof v !== 'string') return undefined;
    const s = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return s ? s.slice(0, max) : null;
  };
  const list = (v) => {
    const raw = Array.isArray(v) ? v
      : typeof v === 'string' ? v.split(',') : null;
    if (!raw) return undefined;
    const out = [];
    for (const row of raw) {
      const s = typeof row === 'string' ? row.replace(/\s+/g, ' ').trim() : '';
      if (s && !out.includes(s)) out.push(s.slice(0, 200));
      if (out.length >= 30) break;
    }
    return out.length ? out : null;
  };
  const out = {};
  const title = text(c.title, 300);
  if (title !== undefined) out.title = title;
  const studio = text(c.studio, 200);
  if (studio !== undefined) out.studio = studio;
  const plot = text(c.plot, 4000);
  if (plot !== undefined) out.plot = plot;
  if (typeof c.date === 'string') {
    out.date = /^\d{4}-\d{2}-\d{2}/.test(c.date.trim()) ? c.date.trim().slice(0, 10) : null;
  }
  const genres = list(c.genres);
  if (genres !== undefined) out.genres = genres;
  const actors = list(c.actors);
  if (actors !== undefined) out.actors = actors;
  const kept = Object.fromEntries(
    Object.entries(out).filter(([, v]) => v !== null));
  if (!Object.keys(kept).length) return null;
  return { ...kept, savedAt };
}

// ffprobe JSON -> duration/codec/resolution plus audio and subtitle
// tracks. A video file with no video stream, or unparseable output,
// is broken/unplayable.
function parseProbe(json, kind = 'video') {
  let d;
  try {
    d = typeof json === 'string' ? JSON.parse(json) : json;
  } catch {
    return { broken: true, error: 'ffprobe sent unreadable output' };
  }
  const streams = d && Array.isArray(d.streams) ? d.streams : [];
  const v = streams.find((s) => s && s.codec_type === 'video' && Number(s.width) > 0);
  const dur = Number(d && d.format && d.format.duration);
  const track = (s) => ({
    codec: s.codec_name || null,
    language: (s.tags && (s.tags.language || s.tags.LANGUAGE)) || null,
    title: (s.tags && (s.tags.title || s.tags.TITLE)) || null,
    channels: Number(s.channels) || null,
  });
  const result = {
    broken: kind === 'video' && !v,
    durationSec: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 10) / 10 : null,
    videoCodec: v ? v.codec_name || null : null,
    width: v ? Number(v.width) : null,
    height: v ? Number(v.height) : null,
    audio: streams.filter((s) => s && s.codec_type === 'audio').map(track),
    subtitles: streams.filter((s) => s && s.codec_type === 'subtitle').map(track),
    format: (d && d.format && d.format.format_name) || null,
  };
  if (result.broken) result.error = 'No video stream found';
  return result;
}

// Probe one file with ffprobe, bounded in time and output. The file
// path is an argv entry after `--`, never shell text. A failure is a
// broken flag, not an exception.
function probeFile(file, kind = 'video', {
  spawnImpl = spawn,
  bin = process.env.FFPROBE_BIN || 'ffprobe',
  timeoutMs = 15000,
} = {}) {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-print_format', 'json', '-show_entries',
      'format=duration,format_name:stream=codec_type,codec_name,width,height,channels:stream_tags=language,title',
      '--', file];
    let p;
    try {
      p = spawnImpl(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve({ broken: true, error: 'ffprobe could not start' });
    }
    let out = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch {}
      finish({ broken: true, error: 'ffprobe timed out' });
    }, timeoutMs);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (chunk) => { if (out.length < 262144) out += chunk; });
    p.on('error', () => finish({ broken: true, error: 'ffprobe could not start' }));
    p.on('close', (code) => finish(code === 0
      ? parseProbe(out, kind)
      : { broken: true, error: `ffprobe failed (exit ${code})` }));
  });
}

// A browser-named path -> the real path inside the root, or null.
// Every segment must be a plain name and the real path must stay
// inside; the caller additionally matches it against the scan index.
function resolveInside(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 4096) return null;
  const segs = rel.split('/');
  if (!segs.every(isPlainName)) return null;
  return insideRoots(path.join(root, ...segs), [root]);
}

function normaliseStore(parsed) {
  const out = {
    version: VERSION,
    scannedAt: null,
    truncated: false,
    index: {},
    seen: {},
    dismissed: {},
    inbox: [],
    locals: {},
    probes: {},
    queue: { missing: 'everything', at: null, skipped: [] },
    lastDiff: null,
  };
  if (!parsed || typeof parsed !== 'object') return out;
  if (typeof parsed.scannedAt === 'string') out.scannedAt = parsed.scannedAt;
  out.truncated = !!parsed.truncated;
  const mapOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  for (const [p, row] of Object.entries(mapOf(parsed.index))) {
    if (row && Number.isFinite(row.size) && Number.isFinite(row.mtime)) {
      out.index[p] = { size: row.size, mtime: row.mtime };
    }
  }
  out.inbox = Array.isArray(parsed.inbox)
    ? parsed.inbox.filter((p) => typeof p === 'string').slice(0, MAX_FILES) : [];
  for (const key of ['seen', 'dismissed']) {
    for (const [p, at] of Object.entries(mapOf(parsed[key]))) {
      if (typeof at === 'string') out[key][p] = at;
    }
  }
  for (const [p, row] of Object.entries(mapOf(parsed.locals))) {
    const clean = sanitiseLocalEdit(row, row && row.savedAt);
    if (clean) out.locals[p] = clean;
  }
  for (const [p, row] of Object.entries(mapOf(parsed.probes))) {
    if (row && Number.isFinite(row.size) && Number.isFinite(row.mtime)
      && row.result && typeof row.result === 'object') {
      out.probes[p] = { size: row.size, mtime: row.mtime, result: row.result };
    }
  }
  const q = mapOf(parsed.queue);
  out.queue = {
    missing: MISSING_FILTERS.includes(q.missing) ? q.missing : 'everything',
    at: typeof q.at === 'string' ? q.at : null,
    skipped: Array.isArray(q.skipped)
      ? q.skipped.filter((p) => typeof p === 'string').slice(0, 500) : [],
  };
  if (parsed.lastDiff && typeof parsed.lastDiff === 'object') {
    const paths = (v) => (Array.isArray(v)
      ? v.filter((p) => typeof p === 'string').slice(0, MAX_FILES) : []);
    out.lastDiff = {
      at: typeof parsed.lastDiff.at === 'string' ? parsed.lastDiff.at : null,
      added: paths(parsed.lastDiff.added),
      changed: paths(parsed.lastDiff.changed),
      removed: paths(parsed.lastDiff.removed),
    };
  }
  return out;
}

function createStore(file, {
  read = (f, fallback) => stateFile.readJsonState(f, fallback),
  write = (f, value) => stateFile.writeJsonAtomic(f, value),
  now = () => new Date().toISOString(),
} = {}) {
  let cache = null;
  const load = () => {
    if (!cache) cache = normaliseStore(read(file, null));
    return cache;
  };
  const save = () => write(file, load());
  return {
    file,
    all: () => load(),
    // Record a finished scan: new index, the diff against the old
    // one, and pruning of seen/dismissed/probe rows for files that
    // are gone. Returns the diff.
    recordScan(files, { truncated = false } = {}) {
      const state = load();
      const baseline = !state.scannedAt && !Object.keys(state.index).length;
      const diff = diffScans(state.index, files);
      state.index = Object.fromEntries(
        files.map((f) => [f.path, { size: f.size, mtime: f.mtime }]));
      state.scannedAt = now();
      state.truncated = !!truncated;
      state.lastDiff = { at: state.scannedAt, ...diff };
      const alive = new Set(files.map((f) => f.path));
      // The inbox accumulates across scans until seen/dismissed; the
      // very first scan is the baseline, not a flood of "new" files.
      state.inbox = [...new Set([
        ...state.inbox.filter((p) => alive.has(p)),
        ...(baseline ? [] : diff.added),
      ])].filter((p) => !state.seen[p] && !state.dismissed[p]);
      for (const key of ['seen', 'dismissed', 'probes']) {
        for (const p of Object.keys(state[key])) {
          if (!alive.has(p)) delete state[key][p];
        }
      }
      save();
      return diff;
    },
    // New files still waiting in the inbox: added by the last scan,
    // not seen, not dismissed, still on disk.
    inboxPaths() {
      const state = load();
      return state.inbox.filter((p) =>
        state.index[p] && !state.seen[p] && !state.dismissed[p]);
    },
    markSeen(paths) {
      const state = load();
      let n = 0;
      for (const p of paths || []) {
        if (typeof p === 'string' && state.index[p] && !state.seen[p]) {
          state.seen[p] = now();
          n += 1;
        }
      }
      if (n) { state.inbox = state.inbox.filter((p) => !state.seen[p]); save(); }
      return n;
    },
    dismiss(paths) {
      const state = load();
      let n = 0;
      for (const p of paths || []) {
        if (typeof p === 'string' && state.index[p] && !state.dismissed[p]) {
          state.dismissed[p] = now();
          n += 1;
        }
      }
      if (n) { state.inbox = state.inbox.filter((p) => !state.dismissed[p]); save(); }
      return n;
    },
    local: (p) => load().locals[p] || null,
    locals: () => load().locals,
    setLocal(p, input) {
      if (typeof p !== 'string' || !p) return null;
      const row = sanitiseLocalEdit(input, now());
      if (!row) return null;
      load().locals[p] = row;
      save();
      return row;
    },
    clearLocal(p) {
      if (!load().locals[p]) return false;
      delete load().locals[p];
      save();
      return true;
    },
    probe: (p) => load().probes[p] || null,
    probes: () => load().probes,
    putProbe(p, size, mtime, result) {
      load().probes[p] = { size, mtime, result };
      save();
    },
    // Re-scan of one file: refresh its index entry (and drop a stale
    // probe) without walking the whole library.
    updateIndexEntry(p, size, mtime) {
      const state = load();
      const old = state.index[p];
      state.index[p] = { size, mtime };
      if (old && (old.size !== size || old.mtime !== mtime)) delete state.probes[p];
      save();
      return { changed: !old || old.size !== size || old.mtime !== mtime };
    },
    queue: () => load().queue,
    setQueue(patch) {
      const state = load();
      const q = { ...state.queue, ...(patch || {}) };
      state.queue = {
        missing: MISSING_FILTERS.includes(q.missing) ? q.missing : 'everything',
        at: typeof q.at === 'string' ? q.at : null,
        skipped: Array.isArray(q.skipped)
          ? [...new Set(q.skipped.filter((p) => typeof p === 'string'))].slice(0, 500)
          : [],
      };
      save();
      return state.queue;
    },
  };
}

module.exports = {
  VERSION,
  MAX_FILES,
  MAX_DEPTH,
  PLAYABLE_EXTS,
  VIDEO_EXTS,
  META_FIELDS,
  MISSING_FILTERS,
  kindOfFile,
  cleanTitle,
  scanAllFiles,
  diffScans,
  metadataStatus,
  classifyFiles,
  completenessSummary,
  queryFiles,
  missingQueue,
  exportMissing,
  sanitiseLocalEdit,
  parseProbe,
  probeFile,
  resolveInside,
  normaliseStore,
  createStore,
};
