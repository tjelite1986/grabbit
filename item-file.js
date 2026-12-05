'use strict';
// Finds a library item's file on disk by its file name, through the duplicate
// scan's file list (file_hashes). Library items carry no folder: a registry
// row knows only the name, and the apps that take a delivery rename the file
// (TikShortis drops trailing dots, squeezes `___` and keeps only `.web.mp4`).
// So names are compared on a loose stem: no media extension, no trailing
// dots, runs of underscores squeezed, case folded.

const path = require('path');

const MEDIA_EXT_RE = /\.(web\.mp4|mp4|m4v|webm|mkv|mov|avi|m4a|mp3|flac|opus|ogg|wav|aac|jpe?g|png|webp|gif|heic|avif)$/i;
const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mkv|mov|avi)$/i;
const AUDIO_EXT_RE = /\.(m4a|mp3|flac|opus|ogg|wav|aac)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|heic|avif)$/i;

function looseStem(name) {
  let s = path.basename(String(name || ''));
  s = s.replace(MEDIA_EXT_RE, '');
  s = s.replace(/[.\s]+$/, '').replace(/_{2,}/g, '_');
  return s.trim().toLowerCase();
}

function kindOfFile(name) {
  const s = String(name || '');
  if (VIDEO_EXT_RE.test(s)) return 'video';
  if (AUDIO_EXT_RE.test(s)) return 'audio';
  if (IMAGE_EXT_RE.test(s)) return 'image';
  return null;
}

// A path an item classified general must never take its picture from: the
// 18+ roots, whatever the file happens to be called.
const ADULT_PATH_RE = /^\/(adults|adshortis-library|adflix-library|libraries\/adshortis)(\/|$)|\/18plus(\/|$)/;

class ItemFileIndex {
  // rows() -> iterable of { root, rel } for files still on disk.
  constructor({ rows, ttlMs = 10 * 60 * 1000, now = Date.now } = {}) {
    this.rows = rows;
    this.ttlMs = ttlMs;
    this.now = now;
    this.byStem = null;
    this.builtAt = 0;
  }

  build() {
    const map = new Map();
    for (const r of this.rows()) {
      if (!r || !r.root || !r.rel) continue;
      const full = path.posix.join(r.root, r.rel);
      if (!kindOfFile(full)) continue;
      const stem = looseStem(full);
      if (!stem) continue;
      if (!map.has(stem)) map.set(stem, []);
      map.get(stem).push(full);
    }
    this.byStem = map;
    this.builtAt = this.now();
  }

  // The candidates for an item's file name, best first: a file of the item's
  // own kind, then video (a frame), image, audio (embedded cover art). Paths
  // under an 18+ root are left out unless the item itself is 18+.
  candidates(item) {
    if (!item || !item.filename) return [];
    if (!this.byStem || this.now() - this.builtAt > this.ttlMs) this.build();
    const list = this.byStem.get(looseStem(item.filename)) || [];
    const adultOk = item.audience === 'adult';
    const rank = (p) => {
      const k = kindOfFile(p);
      if (k === item.kind) return 0;
      return { video: 1, image: 2, audio: 3 }[k] || 9;
    };
    return list.filter((p) => adultOk || !ADULT_PATH_RE.test(p)).sort((a, b) => rank(a) - rank(b));
  }
}

module.exports = { looseStem, kindOfFile, ItemFileIndex, ADULT_PATH_RE };
