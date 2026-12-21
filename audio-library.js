'use strict';
// Audiobook / Stories library scan (3.1.4). The download side files spoken
// audio as <root>/<Author>/<Book>/<parts> for audiobooks and other audio,
// and <root>/<Show>/<Story>[ - NN - <Part>] for stories (podcast layout).
// This module only reads that tree: it never writes, never follows a path
// out of its root, and groups parts into one book/story in reading order.
// No narrator/series tags are read from files here (no tag reader in the
// hub path); metadata.json (Audiobookshelf shape) may carry them and is
// surfaced when present, otherwise the fields stay null, never invented.
const fs = require('fs');
const path = require('path');

const AUDIO_RE = /\.(m4a|m4b|mp3|opus|ogg|oga|flac|wav|aac|alac|wma|webm)$/i;
const COVER_NAMES = ['cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp', 'folder.jpg', 'folder.png'];
const MAX_BOOKS = 2000;
const MAX_PARTS = 1000;

const dirsIn = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch { return []; }
};
const filesIn = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch { return []; }
};
const partSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const stem = (f) => f.slice(0, f.lastIndexOf('.'));
// "03 - Chapter title" / "Chapter title" -> display title without the number.
const partTitle = (f) => stem(f).replace(/^\d{1,4}\s*[-._]\s*/, '').trim() || stem(f);

function readMeta(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
    if (!m || typeof m !== 'object') return {};
    const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const list = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? [str(v)] : []);
    return {
      title: str(m.title), authors: list(m.authors), narrators: list(m.narrators),
      series: list(m.series)[0] || str(m.series), publishedYear: str(m.publishedYear),
      description: str(m.description),
    };
  } catch { return {}; }
}
function coverIn(dir) {
  const names = filesIn(dir);
  const lower = new Map(names.map((n) => [n.toLowerCase(), n]));
  for (const c of COVER_NAMES) if (lower.has(c)) return lower.get(c);
  return null;
}
function statOf(file) {
  try { const s = fs.statSync(file); return { size: s.size, mtime: Math.round(s.mtimeMs) }; }
  catch { return { size: 0, mtime: 0 }; }
}

// One book folder -> one entry. id is the root-relative path, stable across
// scans and safe to hand back for file/cover resolution (the route
// re-validates it inside the root).
function scanBookFolder(kind, root, author, book) {
  const dir = path.join(root, author, book);
  const parts = filesIn(dir).filter((f) => AUDIO_RE.test(f)).sort(partSort).slice(0, MAX_PARTS)
    .map((f) => ({
      id: `${kind}:${author}/${book}/${f}`,
      title: partTitle(f), file: f, ...statOf(path.join(dir, f)),
    }));
  if (!parts.length) return null;
  const meta = readMeta(dir);
  const cover = coverIn(dir);
  return {
    id: `${kind}:${author}/${book}`, kind,
    title: meta.title || book, author: (meta.authors && meta.authors[0]) || author,
    authors: meta.authors && meta.authors.length ? meta.authors : [author],
    narrator: meta.narrators && meta.narrators.length ? meta.narrators.join(', ') : null,
    series: meta.series || null, year: meta.publishedYear || null,
    description: meta.description || null,
    cover: cover ? `${kind}:${author}/${book}/${cover}` : null,
    parts, addedAt: Math.max(...parts.map((p) => p.mtime || 0)),
  };
}

// Stories: <root>/<Show>/<Story>.ext or <Story> - NN - <Part>.ext. Group the
// parts of one story under the show; a lone file is a one-part story.
function scanStories(root) {
  const out = [];
  for (const show of dirsIn(root)) {
    const dir = path.join(root, show);
    const groups = new Map();
    for (const f of filesIn(dir).filter((x) => AUDIO_RE.test(x)).sort(partSort)) {
      const m = stem(f).match(/^(.*?) - (\d{1,4}) - (.+)$/);
      const story = m ? m[1].trim() : stem(f);
      if (!groups.has(story)) groups.set(story, []);
      groups.get(story).push({
        id: `stories:${show}/${f}`,
        title: m ? m[3].trim() : story, file: f, ...statOf(path.join(dir, f)),
      });
    }
    const cover = coverIn(dir);
    for (const [story, parts] of groups) {
      out.push({
        id: `stories:${show}/${story}`, kind: 'stories', title: story,
        author: show, authors: [show], narrator: null, series: show,
        year: null, description: null,
        cover: cover ? `stories:${show}/${cover}` : null,
        parts: parts.slice(0, MAX_PARTS),
        addedAt: Math.max(...parts.map((p) => p.mtime || 0)),
      });
    }
  }
  return out;
}

// roots: { audiobooks, stories, audio } absolute dirs (may not exist).
function scanBooks(roots) {
  const out = [];
  for (const kind of ['audiobooks', 'audio']) {
    const root = roots && roots[kind];
    if (!root) continue;
    for (const author of dirsIn(root)) {
      for (const book of dirsIn(path.join(root, author))) {
        const entry = scanBookFolder(kind, root, author, book);
        if (entry) out.push(entry);
        if (out.length >= MAX_BOOKS) return out;
      }
    }
  }
  if (roots && roots.stories) out.push(...scanStories(roots.stories));
  return out.slice(0, MAX_BOOKS).sort((a, b) => b.addedAt - a.addedAt);
}

// Resolve a handed-back id to an absolute file inside its root, or null.
// The id is "<kind>:<relative path>"; traversal, absolute paths, dotfiles
// and non-audio/non-image extensions are refused.
function resolveAudioFile(roots, id, { image = false } = {}) {
  const m = String(id || '').match(/^(audiobooks|stories|audio):(.+)$/s);
  if (!m || !roots || !roots[m[1]]) return null;
  const rel = m[2];
  if (rel.includes('\0') || path.isAbsolute(rel)) return null;
  const segs = rel.split('/').filter(Boolean);
  if (!segs.length || segs.some((s) => s === '.' || s === '..' || s.startsWith('.'))) return null;
  const root = path.resolve(roots[m[1]]);
  const file = path.resolve(root, ...segs);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  const ok = image ? /\.(jpe?g|png|webp)$/i.test(file) : AUDIO_RE.test(file);
  if (!ok) return null;
  try {
    const real = fs.realpathSync(file);
    const realRoot = fs.realpathSync(root);
    if (!real.startsWith(realRoot + path.sep)) return null;
    if (!fs.statSync(real).isFile()) return null;
    return real;
  } catch { return null; }
}

module.exports = { scanBooks, resolveAudioFile, partTitle, AUDIO_RE };
