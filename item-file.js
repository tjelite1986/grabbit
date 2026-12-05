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

// The fallback test for a path under an 18+ root. The server passes its own
// test, built from the scan roots' configuration (`isAdultPath`); this one
// only backs it up for the 18+ app's `18plus` folders.
const ADULT_SEGMENT_RE = /\/18plus(\/|$)/;

class ItemFileIndex {
  // rows() -> iterable of { root, rel, item_id, sha256 } for files still on disk.
  // isAdultPath(fullPath) -> true for a file under an 18+ or mixed-audience root.
  constructor({ rows, isAdultPath = () => false, ttlMs = 10 * 60 * 1000, now = Date.now } = {}) {
    this.rows = rows;
    this.isAdultPath = (p) => ADULT_SEGMENT_RE.test(p) || Boolean(isAdultPath(p));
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
      map.get(stem).push({ path: full, itemId: r.item_id == null ? null : Number(r.item_id), sha: r.sha256 || null, adult: this.isAdultPath(full) });
    }
    this.byStem = map;
    this.builtAt = this.now();
  }

  // The candidates for an item's file, best first. A file the scan tied to
  // this item (by id or content hash) comes before a match on the name alone,
  // then the item's own kind, then video (a frame), image, audio (cover).
  // An item that is not 18+ fails closed: if its name also matches a file
  // under an 18+ root, the name is ambiguous and nothing is offered.
  candidates(item) {
    if (!item || !item.filename) return [];
    if (!this.byStem || this.now() - this.builtAt > this.ttlMs) this.build();
    const list = this.byStem.get(looseStem(item.filename)) || [];
    const adultOk = item.audience === 'adult';
    if (!adultOk && list.some((f) => f.adult)) return [];
    const bound = (f) => (item.id != null && f.itemId === Number(item.id)) || (item.sha256 && f.sha === item.sha256);
    const rank = (f) => {
      const k = kindOfFile(f.path);
      const byKind = k === item.kind ? 0 : { video: 1, image: 2, audio: 3 }[k] || 9;
      return (bound(f) ? 0 : 10) + byKind;
    };
    return list.slice().sort((a, b) => rank(a) - rank(b)).map((f) => f.path);
  }
}

module.exports = { looseStem, kindOfFile, ItemFileIndex };
