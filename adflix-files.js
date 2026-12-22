'use strict';
// Adflix library manager (3.2.11): every file on disk, scan diffs,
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
// tags or quality tokens, no site/studio/date prefix, separators as
// spaces. "Studio.Example.2024-06-25.Night.Shift.1080p.WEB-DL.x264.mp4"
// with studio "Studio Example" -> "Night Shift". The date found in the
// name is kept as a separate hint, never folded into the query. A
// title with no usable Latin letters falls back to the film folder
// name, then the studio, so the search still has something to aim at.
// Deterministic; the owner can still edit the query before searching.
const RELEASE_TOKENS = new Set([
  '1080p', '720p', '480p', '2160p', '1440p', '576p', '540p', '360p',
  '240p', '4k', '8k', 'uhd', 'hdr', 'hdr10', 'sdr', 'dv', 'dovi',
  '10bit', '8bit', 'web', 'webdl', 'webrip', 'webhd', 'dl', 'bluray',
  'blu', 'ray', 'brrip', 'bdrip', 'dvdrip', 'dvdscr', 'hdrip', 'hdtv',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'xvid', 'divx', 'aac',
  'ac3', 'dts', 'atmos', 'truehd', 'mp4', 'mkv', 'avi', 'proper',
  'repack', 'internal', 'limited', 'xxx', 'sd', 'hd', 'fhd', 'remux',
  'extended', 'uncut', 'multi', 'subs', 'subbed', 'imax', 'reencoded',
]);
const SITE_PREFIX = /^(?:www[._ -]+)?[a-z0-9][a-z0-9-]*[._ -]+(?:com|net|org|io|tv|me|co|xyz|info|site|club)\b[._ -]*/i;
const PART_MARKER = /(?:^|[ ._-])(?:cd|dvd|disc|disk|part|pt)[ ._-]?\d{1,2}(?=$|[ ._-])/i;

function dateHintOf(text) {
  const t = String(text || '');
  let m = /\b((?:19|20)\d{2})[-._ ](0[1-9]|1[0-2])[-._ ]([0-3]\d)\b/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /\b([0-3]\d)[-._ ](0[1-9]|1[0-2])[-._ ]((?:19|20)\d{2})\b/.exec(t);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
}

const STRONG_RELEASE = new Set([
  '1080p', '720p', '480p', '2160p', '1440p', '576p', '4k', '8k', 'uhd',
  'webdl', 'webrip', 'bluray', 'brrip', 'bdrip', 'dvdrip', 'hdrip',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'xvid', 'remux',
]);
function cleanWords(raw, studio) {
  let t = String(raw || '');
  t = t.replace(/-(poster|thumb|fanart|backdrop|cover)$/i, '');
  // Dates anywhere in the name are a hint, not title words.
  t = t.replace(/\b(?:19|20)\d{2}[-._ ](?:0[1-9]|1[0-2])[-._ ][0-3]\d\b/g, ' ')
    .replace(/\b[0-3]\d[-._ ](?:0[1-9]|1[0-2])[-._ ](?:19|20)\d{2}\b/g, ' ');
  t = t.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  t = t.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(SITE_PREFIX, '');
  const fromName = titleFromName(t, studio);
  t = fromName.title;
  const st = String(studio || '').replace(/[._]+/g, ' ').trim().toLowerCase();
  if (st && t.toLowerCase().startsWith(st)) {
    t = t.slice(st.length).replace(/^[\s-]+/, '');
  }
  t = t.replace(/^\d{4}-\d{2}-\d{2}\s*-?\s*/, '');
  t = t.replace(PART_MARKER, ' ');
  // A trailing "-GROUP" release tag: only when a release token is
  // present, so a real hyphenated title word survives.
  const hadRelease = t.split(/[\s-]+/)
    .some((w) => RELEASE_TOKENS.has(w.toLowerCase()));
  if (hadRelease) t = t.replace(/-[A-Za-z0-9]{2,}$/, '');
  let split = t.split(/[\s-]+/).filter(Boolean);
  // Everything from the first strong release token on is tags/group.
  const cut = split.findIndex((w, i) => i > 0
    && (STRONG_RELEASE.has(w.toLowerCase()) || /^\d{3,4}p$/i.test(w)));
  if (cut > 0) split = split.slice(0, cut);
  const words = split
    .filter((w) => !RELEASE_TOKENS.has(w.toLowerCase())
      && !/^\d{3,4}p$/i.test(w) && !/^\d+k$/i.test(w)
      && !/^(?:19|20)\d{2}[-/]\d{2}[-/]\d{2}$/.test(w));
  if (words.length > 1 && /^(19|20)\d{2}$/.test(words[words.length - 1])) words.pop();
  return words.join(' ').trim();
}

const latinShare = (t) => {
  const letters = String(t || '').match(/\p{L}/gu) || [];
  if (!letters.length) return 0;
  const latin = letters.filter((c) => /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(c)).length;
  return latin / letters.length;
};

function cleanTitleInfo(filename, studio, folder = '') {
  const base = String(filename || '').split('/').pop() || '';
  const stem = stemOf(base);
  const dateHint = dateHintOf(stem);
  let query = cleanWords(stem, studio);
  let source = 'filename';
  const folderLeaf = String(folder || '').split('/').filter(Boolean).pop() || '';
  const usableFolder = folderLeaf && !/^(video_ts|audio_ts)$/i.test(folderLeaf)
    ? cleanWords(folderLeaf, studio) : '';
  if (!query || latinShare(query) < 0.4 || (query.match(/[A-Za-z]/g) || []).length < 2) {
    if (usableFolder && latinShare(usableFolder) >= 0.4) {
      query = usableFolder;
      source = 'folder';
    } else if (studio && String(studio).trim()) {
      query = String(studio).trim();
      source = 'studio';
    } else if (!query) {
      query = stem;
      source = 'filename';
    }
  }
  return { query, dateHint, source };
}

function cleanTitle(filename, studio, folder = '') {
  return cleanTitleInfo(filename, studio, folder).query;
}

// Normalised stem for sidecar pairing: artwork suffixes, copy numbers
// ("Film (1)"), part markers, quality/codec/group tags and separators
// all fold away, so "Film.1080p.WEB-DL.x264-GRP-poster.jpg" pairs with
// "Film (1).mp4".
function normalisedStem(name) {
  let stem = stemOf(String(name || '').split('/').pop() || '');
  stem = stem.replace(/-(poster|thumb|fanart|backdrop|cover|folder)$/i, '');
  return cleanWords(stem, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// "Film CD1" / "Film.part2" / "Film - Disc 1" -> { base, part }.
function partInfo(name) {
  const stem = stemOf(String(name || '').split('/').pop() || '');
  const m = /(?:^|[ ._-])(cd|dvd|disc|disk|part|pt)[ ._-]?(\d{1,2})(?=$|[ ._-])/i.exec(stem);
  if (!m) return null;
  const base = stem.slice(0, m.index).replace(/[ ._-]+$/, '').trim();
  if (!base) return null;
  return { base, part: Number(m[2]), marker: m[1].toLowerCase() };
}

// DVD structure: a VIDEO_TS folder (VTS_*.VOB/.IFO/.BUP inside), or
// loose VTS/VIDEO_TS system files in the film folder itself. Returns
// the film folder the DVD belongs to, or null.
function dvdFolderOf(file) {
  const segs = String(file.folder || '').split('/').filter(Boolean);
  const at = segs.findIndex((seg) => /^video_ts$/i.test(seg));
  if (at >= 0) return segs.slice(0, at).join('/');
  if (/^(video_ts|vts_\d+(_\d+)?)\.(vob|ifo|bup)$/i.test(file.name || '')) {
    return file.folder || '';
  }
  return null;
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
//
// Grouping (3.2.11): a DVD structure (VIDEO_TS/VTS_*.VOB, .IFO, .BUP)
// is ONE item titled from its parent film folder, and CD1/CD2 /
// part1/part2 files are one item. Members keep their own rows (the
// file view can still name them) but only the representative counts
// in completeness, the missing queue and the collapsed file list.
//
// Orphans (3.2.11): a sidecar (.nfo / artwork image) is an orphan only
// when no video can be its film: no normalised-stem match (copy
// numbers, quality/codec/group tags and -poster/-fanart suffixes fold
// away) in its folder, its parent film folder or a child folder, and
// its folder is not a folder-per-film folder holding exactly one
// video item. Paired sidecars name the video they pair with.
// ctx: { filmsById, overrides, locals, probes, newPaths }
function classifyFiles(files, ctx = {}) {
  const filmsById = ctx.filmsById || new Map();
  const overrides = ctx.overrides || {};
  const locals = ctx.locals || {};
  const probes = ctx.probes || {};
  const newPaths = ctx.newPaths || new Set();
  const list = Array.isArray(files) ? files : [];

  // --- groups ---------------------------------------------------------
  const groups = new Map(); // key -> { type, title, folder, members }
  const groupKeyOf = new Map(); // path -> key
  for (const f of list) {
    if (f.system) continue;
    const dvdFolder = dvdFolderOf(f);
    if (dvdFolder !== null) {
      const key = `dvd:${dvdFolder}`;
      if (!groups.has(key)) {
        const leaf = dvdFolder.split('/').filter(Boolean).pop() || 'DVD';
        groups.set(key, {
          type: 'dvd', title: cleanWords(leaf, '') || leaf,
          folder: dvdFolder, members: [],
        });
      }
      groups.get(key).members.push(f);
      groupKeyOf.set(f.path, key);
    }
  }
  const partCandidates = new Map();
  for (const f of list) {
    if (f.system || f.kind !== 'video' || groupKeyOf.has(f.path)) continue;
    const part = partInfo(f.name);
    if (!part) continue;
    const key = `part:${f.folder}|${normalisedStem(part.base)}`;
    if (!partCandidates.has(key)) partCandidates.set(key, []);
    partCandidates.get(key).push({ file: f, part });
  }
  for (const [key, rows] of partCandidates) {
    const distinct = new Set(rows.map((r) => r.part.part));
    if (distinct.size < 2) continue; // a lone CD1 stays a plain file
    rows.sort((a, b) => a.part.part - b.part.part
      || a.file.path.localeCompare(b.file.path));
    groups.set(key, {
      type: 'multipart',
      title: cleanTitle(rows[0].file.name, '', rows[0].file.folder),
      folder: rows[0].file.folder,
      members: rows.map((r) => r.file),
      parts: rows.map((r) => r.part.part),
    });
    for (const r of rows) groupKeyOf.set(r.file.path, key);
  }
  const representativeOf = new Map(); // key -> path
  for (const [key, group] of groups) {
    let rep;
    if (group.type === 'dvd') {
      const vobs = group.members.filter((m) => m.ext === 'vob');
      rep = (vobs.length ? vobs : group.members)
        .slice().sort((a, b) => b.size - a.size
          || a.path.localeCompare(b.path))[0];
    } else {
      rep = group.members[0]; // lowest part number
    }
    representativeOf.set(key, rep.path);
    group.representative = rep.path;
    group.totalSize = group.members.reduce((sum, m) => sum + m.size, 0);
  }

  // Exact size + name duplicates only: same name, same byte size, in
  // different folders. A hint for the owner, nothing more.
  const dupKey = (f) => `${f.name.toLowerCase()}|${f.size}`;
  const dupCounts = new Map();
  for (const f of list) {
    if (f.kind !== 'video' || f.system) continue;
    dupCounts.set(dupKey(f), (dupCounts.get(dupKey(f)) || 0) + 1);
  }

  // --- base rows --------------------------------------------------------
  const rows = list.map((f) => {
    const film = filmsById.get(f.path) || null;
    const probe = probes[f.path]
      && probes[f.path].size === f.size && probes[f.path].mtime === f.mtime
      ? probes[f.path].result : null;
    const key = groupKeyOf.get(f.path) || null;
    const group = key ? groups.get(key) : null;
    const isRep = !key || representativeOf.get(key) === f.path;
    const studio = film ? film.studio : (f.folder.split('/')[1] || null);
    const info = group && group.type === 'dvd'
      ? { query: group.title, dateHint: dateHintOf(group.title), source: 'folder' }
      : cleanTitleInfo(f.name, studio, f.folder);
    return {
      ...f,
      filmId: film ? film.id : null,
      title: film ? film.title : null,
      studio,
      playable: f.kind === 'video' && PLAYABLE_EXTS.has(f.ext)
        && !(group && group.type === 'dvd'),
      isNew: newPaths.has(f.path),
      probe,
      broken: !!(probe && probe.broken),
      duplicateHint: f.kind === 'video' && !f.system && dupCounts.get(dupKey(f)) > 1,
      orphan: false,
      paired: false,
      pairedWith: null,
      pairedWithPath: null,
      groupType: group ? group.type : null,
      groupKey: key,
      groupTitle: group ? group.title : null,
      groupCount: group ? group.members.length : 1,
      groupTotalSize: group ? group.totalSize : f.size,
      groupRepresentative: isRep,
      displayName: group && isRep ? group.title : f.name,
      searchTitle: info.query,
      dateHint: info.dateHint,
      searchSource: info.source,
      meta: null,
    };
  });
  const byPath = new Map(rows.map((r) => [r.path, r]));

  // Video items (representatives + ungrouped videos) per folder, for
  // sidecar pairing. A DVD item sits in its film folder, not VIDEO_TS.
  const itemFolderOf = (r) => (r.groupType === 'dvd'
    ? (groups.get(r.groupKey) || {}).folder ?? r.folder : r.folder);
  const items = rows.filter((r) => !r.system && r.groupRepresentative
    && (r.kind === 'video' || r.groupType === 'dvd'));
  const itemsIn = (folder) => items.filter((r) => itemFolderOf(r) === folder);
  const itemsUnder = (folder) => items.filter((r) => {
    const at = itemFolderOf(r);
    return folder === '' ? at !== '' : at.startsWith(`${folder}/`);
  });

  // --- sidecar pairing --------------------------------------------------
  const GENERIC_SIDECARS = new Set(['movie', 'poster', 'folder', 'cover', 'fanart', 'backdrop', 'thumb']);
  const isSidecar = (r) => !r.system && (r.kind === 'nfo' || r.kind === 'image');
  const isArtwork = (r) => r.kind === 'nfo'
    || /-(poster|thumb|fanart|backdrop)$/i.test(stemOf(r.name))
    || GENERIC_SIDECARS.has(stemOf(r.name).toLowerCase());
  for (const r of rows) {
    if (!isSidecar(r) || r.groupType === 'dvd') continue;
    const parent = r.folder.split('/').slice(0, -1).join('/');
    const stemKey = normalisedStem(r.name);
    const generic = GENERIC_SIDECARS.has(stemOf(r.name).toLowerCase());
    const pools = [itemsIn(r.folder), itemsIn(parent), itemsUnder(r.folder)];
    let match = null;
    for (const pool of pools) {
      match = pool.find((v) => normalisedStem(v.name) === stemKey
        || (v.groupTitle && normalisedStem(v.groupTitle) === stemKey)) || null;
      if (match) break;
    }
    if (!match && generic) {
      const depth = r.folder.split('/').filter(Boolean).length;
      match = pools[0][0] || pools[1][0]
        || (depth >= 3 ? pools[2][0] : null) || null;
    }
    if (!match) {
      // Folder-per-film: exactly one video item beside it means this
      // sidecar belongs to that film, whatever either file is called.
      // Above it only counts inside a film folder (depth, or an
      // artwork/extras subfolder), never at studio level where a
      // leftover .nfo would pair with an unrelated lone video; below
      // it only when every child item sits in one subfolder (the
      // VIDEO_TS / single-film-subfolder layout).
      const leaf = r.folder.split('/').filter(Boolean).pop() || '';
      const parentDepth = parent.split('/').filter(Boolean).length;
      if (pools[0].length === 1) match = pools[0][0];
      else if (pools[1].length === 1
        && (parentDepth >= 3 || /^(artwork|extras|backdrops|images)$/i.test(leaf))) {
        match = pools[1][0];
      } else if (pools[2].length >= 1
        && r.folder.split('/').filter(Boolean).length >= 3) {
        const childSegs = new Set(pools[2].map((v) => itemFolderOf(v)
          .slice(r.folder ? r.folder.length + 1 : 0).split('/')[0]));
        if (childSegs.size === 1 && pools[2].length === 1) match = pools[2][0];
      }
    }
    if (match) {
      r.paired = true;
      r.pairedWith = match.displayName || match.name;
      r.pairedWithPath = match.path;
    } else if (isArtwork(r)) {
      r.orphan = true;
      r.meta = { status: 'orphan', badges: ['orphan'], missing: [], completeness: null, fields: null };
    }
  }
  const nfoPairedTo = new Set(rows
    .filter((r) => r.kind === 'nfo' && r.pairedWithPath)
    .map((r) => r.pairedWithPath));

  // --- metadata status ----------------------------------------------------
  for (const row of rows) {
    const f = row;
    if (f.system) continue;
    const isVideoItem = f.groupRepresentative
      && (f.kind === 'video' || f.groupType === 'dvd');
    if (!isVideoItem) {
      if (f.groupType && !f.groupRepresentative) {
        row.meta = {
          status: f.groupType === 'dvd' ? 'dvd' : 'multipart',
          badges: [f.groupType], missing: [], completeness: null, fields: null,
        };
      }
      continue;
    }
    const film = filmsById.get(f.path) || null;
    row.meta = metadataStatus({
      // An unlisted video still sits in a studio folder; that
      // folder is its studio for completeness purposes.
      film: film || { studio: row.studio },
      override: overrides[f.path] || null,
      local: locals[f.path] || null,
      hasNfo: nfoPairedTo.has(f.path),
    });
    if (f.groupType === 'dvd') row.meta.status = 'dvd';
    else if (!row.playable) row.meta.status = 'unsupported';
    else if (!film) row.meta.status = 'unrecognised';
    if (row.broken && f.groupType !== 'dvd') row.meta.status = 'broken';
    row.meta.badges = [
      ...(f.groupType ? [f.groupType] : []),
      ...(f.groupType === 'dvd' || row.playable ? [] : ['unsupported']),
      ...(film || f.groupType === 'dvd' ? [] : ['unrecognised']),
      ...(row.broken && f.groupType !== 'dvd' ? ['broken'] : []),
      ...row.meta.badges,
    ];
    // Queue tier: playable recognised first, then playable
    // unrecognised, then unsupported containers, DVD/system last.
    row.queueTier = f.groupType === 'dvd' ? 3
      : !row.playable ? 2 : film ? 0 : 1;
  }
  for (const row of rows) {
    if (row.queueTier === undefined) row.queueTier = 3;
  }
  return rows;
}

// Library-wide completeness. The denominator is playable video items
// only (3.2.11): unsupported containers, DVD structures, sidecars
// (images/.nfo) and system files never drag the percentage, and a
// grouped DVD/multi-part film counts once. `videos` keeps counting
// every video item so the UI can explain files vs videos vs sidecars.
function completenessSummary(rows) {
  const all = rows || [];
  const items = all.filter((r) => !r.system && r.groupRepresentative !== false
    && (r.kind === 'video' || r.groupType === 'dvd') && r.meta
    && r.meta.completeness !== null && r.meta.completeness !== undefined);
  const playable = items.filter((r) => r.playable);
  const missingCounts = { everything: 0 };
  for (const f of META_FIELDS) missingCounts[f] = 0;
  let complete = 0;
  let broken = 0;
  let sum = 0;
  for (const r of playable) {
    sum += r.meta.completeness;
    if (r.meta.missing.length === 0) complete += 1;
    if (r.meta.missing.length === META_FIELDS.length) missingCounts.everything += 1;
    for (const f of r.meta.missing) missingCounts[f] += 1;
    if (r.broken) broken += 1;
  }
  const sidecars = all.filter((r) => !r.system
    && (r.kind === 'nfo' || r.kind === 'image') && r.groupType !== 'dvd');
  return {
    files: all.length,
    videos: items.length,
    playableVideos: playable.length,
    complete,
    percent: playable.length ? Math.round(sum / playable.length) : 100,
    missing: missingCounts,
    broken,
    unsupported: items.filter((r) => !r.playable && r.groupType !== 'dvd').length,
    dvdItems: items.filter((r) => r.groupType === 'dvd').length,
    multipartItems: items.filter((r) => r.groupType === 'multipart').length,
    unrecognised: playable.filter((r) => !r.filmId).length,
    sidecars: sidecars.length,
    pairedSidecars: sidecars.filter((r) => r.paired).length,
    orphans: all.filter((r) => r.orphan).length,
  };
}

const SORTS = {
  name: (a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name),
  path: (a, b) => a.path.localeCompare(b.path),
  size: (a, b) => (a.groupTotalSize || a.size) - (b.groupTotalSize || b.size),
  modified: (a, b) => a.mtime - b.mtime,
  completeness: (a, b) => ((a.meta && a.meta.completeness) ?? 101)
    - ((b.meta && b.meta.completeness) ?? 101),
  duration: (a, b) => ((a.probe && a.probe.durationSec) || 0)
    - ((b.probe && b.probe.durationSec) || 0),
};

// Filter + sort + paginate classified rows. Pure; the route passes
// query params through. perPage is clamped so one answer stays small
// however large the library is. Grouped DVD/multi-part members
// collapse into their representative (one item, summed size, member
// names still searchable) unless a member itself is asked for by an
// exact status/kind/ext filter that only it matches.
function queryFiles(rows, {
  q = '', status = '', folder = '', ext = '', kind = '',
  minSize = null, maxSize = null, from = null, to = null,
  missing = '', sort = 'modified', dir = 'desc',
  page = 1, perPage = 50,
} = {}) {
  const needle = String(q || '').toLowerCase();
  const membersOf = new Map();
  for (const r of rows || []) {
    if (r.groupKey) {
      if (!membersOf.has(r.groupKey)) membersOf.set(r.groupKey, []);
      membersOf.get(r.groupKey).push(r);
    }
  }
  const collapsed = (rows || []).filter((r) => r.groupRepresentative !== false)
    .map((r) => (r.groupKey ? {
      ...r,
      size: r.groupTotalSize || r.size,
      groupMembers: (membersOf.get(r.groupKey) || []).map((m) => m.name),
    } : r));
  let list = collapsed.filter((r) => {
    if (needle && !r.path.toLowerCase().includes(needle)
      && !(r.displayName || '').toLowerCase().includes(needle)
      && !(r.groupMembers || []).some((n) => n.toLowerCase().includes(needle))) return false;
    if (status && (!r.meta || r.meta.status !== status)) return false;
    if (folder && !(r.folder === folder || r.folder.startsWith(`${folder}/`)
      || (r.groupType === 'dvd' && r.folder.startsWith(`${folder}/`)))) return false;
    if (ext) {
      const wanted = String(ext).toLowerCase().replace(/^\./, '');
      const exts = r.groupKey
        ? (membersOf.get(r.groupKey) || []).map((m) => m.ext) : [r.ext];
      if (!exts.includes(wanted)) return false;
    }
    if (kind && r.kind !== kind
      && !(kind === 'video' && r.groupType === 'dvd')) return false;
    if (minSize !== null && r.size < minSize) return false;
    if (maxSize !== null && r.size > maxSize) return false;
    if (from !== null && r.mtime < from) return false;
    if (to !== null && r.mtime > to) return false;
    if (missing) {
      if (!r.meta || (r.kind !== 'video' && r.groupType !== 'dvd')) return false;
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

// The missing-metadata work queue (3.2.11): playable recognised
// videos first, then playable unrecognised, unsupported containers
// after that and DVD structures last; worst completeness first
// inside a tier, oldest first inside a tie, so working through it is
// stable and resumable. scope 'playable' hides unsupported/DVD
// entirely, 'unsupported' shows only those, 'all' keeps the order.
const QUEUE_SCOPES = ['all', 'playable', 'unsupported'];
function missingQueue(rows, missing = 'everything', { scope = 'all' } = {}) {
  const want = MISSING_FILTERS.includes(missing) ? missing : 'everything';
  const inScope = (r) => scope === 'playable' ? r.playable
    : scope === 'unsupported' ? !r.playable : true;
  return (rows || [])
    .filter((r) => !r.system && r.groupRepresentative !== false
      && (r.kind === 'video' || r.groupType === 'dvd') && r.meta
      && r.meta.completeness !== null && r.meta.completeness !== undefined
      && inScope(r)
      && (want === 'everything'
        ? r.meta.missing.length > 0
        : r.meta.missing.includes(want)))
    .sort((a, b) => (a.queueTier ?? 3) - (b.queueTier ?? 3)
      || a.meta.completeness - b.meta.completeness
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
    name: r.displayName || r.name,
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
    // A file moved on disk (auto-organize): carry every path-keyed row
    // over to its new path. map: { oldPath: newPath }. -> rows moved.
    renamePaths(map) {
      const state = load();
      const to = (p) => (Object.prototype.hasOwnProperty.call(map, p) ? map[p] : p);
      let n = 0;
      for (const key of ['index', 'seen', 'dismissed', 'locals', 'probes']) {
        for (const [from, dest] of Object.entries(map)) {
          if (from !== dest && state[key][from] !== undefined) {
            state[key][dest] = state[key][from];
            delete state[key][from];
            n += 1;
          }
        }
      }
      state.inbox = state.inbox.map(to);
      state.queue.at = state.queue.at === null ? null : to(state.queue.at);
      state.queue.skipped = state.queue.skipped.map(to);
      if (state.lastDiff) {
        for (const key of ['added', 'changed', 'removed']) {
          state.lastDiff[key] = state.lastDiff[key].map(to);
        }
      }
      save();
      return n;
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
  cleanTitleInfo,
  normalisedStem,
  partInfo,
  dvdFolderOf,
  QUEUE_SCOPES,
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
