'use strict';
// Adflix viewing state (3.1.3): favourites, seen, resume position and
// watch history for films in the read-only library. One additive JSON
// file in the data dir (`adflix-state.json`), written atomically through
// state-file.js like every other Grabbit state file; the library itself
// is never written. This replaces the old per-browser resume map as the
// source of truth (the hub still mirrors progress locally so tiles paint
// before the list loads, and migrates old local entries on first load).
//
// Shape: { version: 1, films: { <film id>: {
//   favourite: bool, seen: bool,
//   position: seconds|null, duration: seconds|null,
//   updatedAt: ms, watchedAt: ms|null, plays: int } } }
// Unknown fields are dropped on the way in; ids are only ever stored for
// films the library lists (the route checks), so this file cannot become
// a general key/value store.
const fs = require('fs');
const stateFile = require('./state-file');

const VERSION = 1;
const MAX_FILMS = 5000;
const SEEN_FRACTION = 0.9;

const num = (v, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};

function sanitiseRow(row) {
  const r = row && typeof row === 'object' ? row : {};
  const position = num(r.position, 60 * 60 * 24);
  const duration = num(r.duration, 60 * 60 * 24);
  return {
    favourite: r.favourite === true,
    seen: r.seen === true,
    position: position === null ? null : Math.floor(position),
    duration: duration === null || duration === 0 ? null : Math.round(duration),
    updatedAt: num(r.updatedAt, Number.MAX_SAFE_INTEGER) || 0,
    watchedAt: num(r.watchedAt, Number.MAX_SAFE_INTEGER),
    plays: Math.min(100000, Math.max(0, Math.floor(Number(r.plays) || 0))),
    // 3.2.7: the owner's own 1-5 star rating on the video page.
    userRating: Number.isInteger(Number(r.userRating))
      && Number(r.userRating) >= 1 && Number(r.userRating) <= 5 ? Number(r.userRating) : null,
  };
}
const isEmpty = (r) => !r.favourite && !r.seen && !r.position && !r.watchedAt && !r.plays && !r.userRating;

function normalise(parsed) {
  const out = { version: VERSION, films: {} };
  if (!parsed || typeof parsed !== 'object') return out;
  const films = parsed.films && typeof parsed.films === 'object' ? parsed.films : {};
  for (const [id, row] of Object.entries(films)) {
    if (!id || id.length > 1000) continue;
    const clean = sanitiseRow(row);
    if (!isEmpty(clean)) out.films[id] = clean;
  }
  return out;
}

function createStore(file, { now = () => Date.now() } = {}) {
  let data = null;
  let degraded = false;
  function load() {
    if (data) return data;
    try {
      data = normalise(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      if (e && e.code !== 'ENOENT') {
        // Damaged file: keep the bytes aside, run on empty, and never
        // write the reconstruction over the original (state-file rule).
        const q = stateFile.quarantineCorrupt(file);
        degraded = !q.preserved;
        if (!degraded) degraded = false;
      }
      data = normalise(null);
    }
    return data;
  }
  function save() {
    if (degraded) return false;
    // Cap: drop oldest non-favourite rows first.
    const ids = Object.keys(data.films);
    if (ids.length > MAX_FILMS) {
      ids.sort((a, b) => (data.films[a].favourite - data.films[b].favourite)
        || (data.films[a].updatedAt - data.films[b].updatedAt));
      for (const id of ids.slice(0, ids.length - MAX_FILMS)) delete data.films[id];
    }
    stateFile.writeJsonAtomic(file, data);
    return true;
  }
  return {
    all() { return load().films; },
    get(id) { return load().films[id] || null; },
    // patch: { favourite?, seen?, position?, duration?, watched? }
    // position null clears resume; watched true stamps history + plays.
    // Reaching SEEN_FRACTION of a known duration marks seen and clears
    // resume, matching the player's threshold.
    update(id, patch) {
      if (!id || typeof id !== 'string' || id.length > 1000) return null;
      const p = patch && typeof patch === 'object' ? patch : {};
      load();
      const row = sanitiseRow(data.films[id]);
      if (typeof p.favourite === 'boolean') row.favourite = p.favourite;
      if ('userRating' in p) row.userRating = sanitiseRow(p).userRating;
      if (typeof p.seen === 'boolean') row.seen = p.seen;
      if ('duration' in p) row.duration = sanitiseRow(p).duration;
      if ('position' in p) {
        row.position = p.position === null ? null : sanitiseRow(p).position;
        if (row.position !== null && row.position < 30) row.position = null;
      }
      if (p.watched === true) { row.watchedAt = now(); row.plays += 1; }
      if (row.position && row.duration && row.position >= row.duration * SEEN_FRACTION) {
        row.seen = true;
        row.position = null;
        if (!row.watchedAt) row.watchedAt = now();
      }
      row.updatedAt = now();
      if (isEmpty(row)) delete data.films[id];
      else data.films[id] = row;
      save();
      return data.films[id] || sanitiseRow(null);
    },
    // The film's file moved (auto-organize): keep favourite, resume
    // position and history under the new id.
    renameFilm(from, to) {
      load();
      if (from === to || !data.films[from] || data.films[to]) return false;
      data.films[to] = data.films[from];
      delete data.films[from];
      save();
      return true;
    },
    clearHistory() {
      load();
      let removed = 0;
      for (const [id, row] of Object.entries(data.films)) {
        if (row.watchedAt || row.position || row.seen) {
          removed += 1;
          row.watchedAt = null; row.position = null; row.seen = false; row.plays = 0;
          if (isEmpty(row)) delete data.films[id];
        }
      }
      save();
      return removed;
    },
  };
}

module.exports = { createStore, normalise, sanitiseRow, SEEN_FRACTION, MAX_FILMS };
