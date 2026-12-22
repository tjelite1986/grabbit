'use strict';

// Adflix auto-organize: when the owner changes a film's studio, move
// the video and its sidecars into the studio folder under a
// Whisparr-style name, the same layout Whisparr already writes into
// the library:
//
//   <section>/<Studio>/<Base>/<Base>.<ext>
//   Base = "<Studio> - <YYYY-MM-DD> - <Title> [WEBDL-<height>p]"
//
// Opt-in (ADFLIX_AUTO_ORGANIZE=1) and only with a writable library
// mount. Nothing is ever overwritten: every file is hard-linked to its
// new name first (link() fails when the name exists) and the old name
// is removed only after every link succeeded, so a refusal or an error
// halfway leaves the library as it was.

const fs = require('fs');
const path = require('path');
const { thumbName, THUMB_DIR } = require('./adflix-library');
const { clampBytes } = require('./name-safety');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.m4v', '.mov', '.avi', '.wmv', '.webm', '.ts', '.mpg', '.mpeg', '.flv']);
// Byte budgets (a path segment holds 255 bytes): the base leaves room
// for the longest sidecar suffix, e.g. "-Performer-<name>-image.png".
const MAX_BASE_BYTES = 180;
const MAX_STUDIO_BYTES = 60;
const MAX_TITLE_BYTES = 100;
// Whisparr writes the "p" only for these heights (WEBDL-720p) and the
// bare number for the rest (WEBDL-576), as seen in the library.
const P_HEIGHTS = new Set([360, 480, 720, 1080, 1440, 2160, 4320]);

// One path segment from free text: no separators or characters that
// Windows/Samba clients cannot show, no leading/trailing dots or
// spaces, never "." or "..", at most maxBytes UTF-8 bytes. Letters and
// digits of any script are kept. Returns '' when nothing usable is left.
function safeSegment(raw, maxBytes = MAX_BASE_BYTES) {
  let s = String(raw == null ? '' : raw)
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/:/g, ' -')
    .replace(/[\\/*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = clampBytes(s, maxBytes).trim();
  s = s.replace(/^[.\s]+|[.\s]+$/g, '');
  return s === '.' || s === '..' ? '' : s;
}

function qualityTag(height) {
  const h = Number(height);
  if (!Number.isInteger(h) || h <= 0 || h > 10000) return '';
  return `[WEBDL-${P_HEIGHTS.has(h) ? `${h}p` : h}]`;
}

// "Studio - 2026-12-02 - Title [WEBDL-1080p]"; date and quality are
// left out when unknown. null when studio or title is missing.
function sceneBase({ studio, date, title, height } = {}) {
  const st = safeSegment(studio, MAX_STUDIO_BYTES);
  const ti = safeSegment(title, MAX_TITLE_BYTES);
  if (!st || !ti) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : null;
  const q = qualityTag(height);
  return safeSegment([st, d, ti].filter(Boolean).join(' - ') + (q ? ` ${q}` : ''), MAX_BASE_BYTES);
}

// The studio folder to use: an existing folder in the section with the
// same name ignoring case wins, so "pervmom" lands in "PervMom".
function studioFolder(root, section, studio) {
  const wanted = safeSegment(studio, MAX_STUDIO_BYTES);
  if (!wanted) return null;
  let names = [];
  try {
    names = fs.readdirSync(path.join(root, section), { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return wanted;
  }
  return names.find((n) => n === wanted)
    || names.find((n) => n.toLowerCase() === wanted.toLowerCase())
    || wanted;
}

// The film's own files: the video plus every non-video file in the
// same folder whose name is the video's stem followed by "." or "-"
// (poster.png, .nfo, .webp, -Performer-X-image.png, .en.srt).
function sidecarsOf(root, rel) {
  const dir = path.posix.dirname(rel);
  const name = path.posix.basename(rel);
  const stem = name.slice(0, name.length - path.posix.extname(name).length);
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(root, ...dir.split('/')), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name !== name)
    .map((e) => e.name)
    .filter((n) => n.startsWith(`${stem}.`) || n.startsWith(`${stem}-`))
    .filter((n) => !VIDEO_EXTS.has(path.posix.extname(n).toLowerCase()))
    .map((n) => ({ from: `${dir}/${n}`, suffix: n.slice(stem.length) }));
}

// -> { from, to, moves: [{from, to}] } or { error } / { same: true }.
// rel and every target are root-relative POSIX paths.
function planMove(root, rel, meta) {
  const segs = String(rel || '').split('/');
  if (segs.length < 2) return { error: 'The file is not inside a library section' };
  const section = segs[0];
  const ext = path.posix.extname(rel);
  if (!VIDEO_EXTS.has(ext.toLowerCase())) return { error: 'Only video files are organized' };
  const base = sceneBase(meta);
  if (!base) return { error: 'Studio and title are needed to name the file' };
  const folder = studioFolder(root, section, meta.studio);
  const to = `${section}/${folder}/${base}/${base}${ext}`;
  if (to === rel) return { same: true, from: rel, to };
  const moves = [{ from: rel, to }];
  for (const s of sidecarsOf(root, rel)) {
    moves.push({ from: s.from, to: `${section}/${folder}/${base}/${base}${s.suffix}` });
  }
  return { from: rel, to, moves };
}

const abs = (root, rel) => path.join(root, ...rel.split('/'));

// New folders get the owner of the folder they are made in, so the
// owner's own tools (Samba, a shell) can still write there although
// the container runs as root.
function mkdirOwned(root, relDir) {
  const segs = relDir.split('/');
  for (let i = 1; i <= segs.length; i += 1) {
    const p = abs(root, segs.slice(0, i).join('/'));
    if (fs.existsSync(p)) continue;
    const parent = fs.statSync(path.dirname(p));
    fs.mkdirSync(p);
    try { fs.chownSync(p, parent.uid, parent.gid); } catch { /* not root: keep ours */ }
    try { fs.chmodSync(p, parent.mode & 0o7777); } catch { /* best effort */ }
  }
}

// Carry out a plan. Every link is made before any old name is removed;
// on a failure the links made so far are removed again and nothing
// else has changed. -> { ok, moved: {from,to}, map, emptied } | { ok:false, error }
function executeMove(root, plan, { log = () => {} } = {}) {
  if (!plan || !Array.isArray(plan.moves) || !plan.moves.length) {
    return { ok: false, error: 'Nothing to move' };
  }
  for (const m of plan.moves) {
    if (fs.existsSync(abs(root, m.to))) {
      return { ok: false, error: `The target already exists: ${m.to}` };
    }
  }
  const linked = [];
  try {
    mkdirOwned(root, path.posix.dirname(plan.to));
    for (const m of plan.moves) {
      fs.linkSync(abs(root, m.from), abs(root, m.to));
      linked.push(m);
    }
  } catch (e) {
    for (const m of linked) {
      try { fs.unlinkSync(abs(root, m.to)); } catch { /* best effort */ }
    }
    return { ok: false, error: `Could not move the file: ${e.code || e.message}` };
  }
  for (const m of plan.moves) {
    try { fs.unlinkSync(abs(root, m.from)); } catch (e) {
      log(`adflix organize: could not remove old name ${m.from}: ${e.code || e.message}`);
    }
  }
  // The scene folder the file came from, when it is now empty and is
  // not a section or studio folder.
  let emptied = null;
  const oldDir = path.posix.dirname(plan.from);
  if (oldDir.split('/').length >= 3) {
    try { fs.rmdirSync(abs(root, oldDir)); emptied = oldDir; } catch { /* not empty */ }
  }
  moveThumbs(root, plan.from, plan.to, log);
  const map = Object.fromEntries(plan.moves.map((m) => [m.from, m.to]));
  return { ok: true, moved: { from: plan.from, to: plan.to }, map, emptied };
}

// The generated thumbnails are named by a hash of the video path
// (<sha1>.jpg plus _meta/_sb variants); rename them along with it so
// the poster does not have to be generated again. Best effort.
function moveThumbs(root, fromRel, toRel, log) {
  const dir = path.join(root, THUMB_DIR);
  const oldHash = thumbName(fromRel).replace(/\.jpg$/, '');
  const newHash = thumbName(toRel).replace(/\.jpg$/, '');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!n.startsWith(oldHash)) continue;
    const next = newHash + n.slice(oldHash.length);
    try {
      fs.linkSync(path.join(dir, n), path.join(dir, next));
      fs.unlinkSync(path.join(dir, n));
    } catch (e) {
      log(`adflix organize: thumbnail ${n} kept: ${e.code || e.message}`);
    }
  }
}

module.exports = {
  safeSegment,
  qualityTag,
  sceneBase,
  studioFolder,
  sidecarsOf,
  planMove,
  executeMove,
};
