'use strict';
// Audio listening state (3.1.4): liked tracks, resume positions, play
// history, finished books, bookmarks and owner playlists for the music
// and audiobook/Stories players. One additive JSON file in the data dir
// (`audio-state.json`), atomic through state-file.js like adflix-state;
// library folders are never written. Ids are only stored for items the
// server lists (routes check), so this cannot become a general store.
//
// Shape: { version: 1,
//   items: { <item id>: { liked, position, duration, updatedAt, playedAt,
//                         plays, finished, bookmarks: [{at, label, addedAt}] } },
//   playlists: [{ id, name, trackIds: [], createdAt }] }
// Item ids: "music:<lib>:<track id>" for songs, the part id from
// audio-library ("audiobooks:Author/Book/01 - Part.m4a") for book parts.
const fs = require('fs');
const crypto = require('crypto');
const stateFile = require('./state-file');

const VERSION = 1;
const MAX_ITEMS = 10000;
const MAX_PLAYLISTS = 200;
const MAX_PLAYLIST_TRACKS = 2000;
const MAX_BOOKMARKS = 100;
const FINISHED_FRACTION = 0.97;

const num = (v, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};
function sanitiseBookmarks(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_BOOKMARKS).map((b) => {
    const at = b && num(b.at, 60 * 60 * 48);
    if (at === null) return null;
    return {
      at: Math.floor(at),
      label: typeof b.label === 'string' ? b.label.slice(0, 120) : '',
      addedAt: num(b.addedAt, Number.MAX_SAFE_INTEGER) || 0,
    };
  }).filter(Boolean).sort((a, b) => a.at - b.at);
}
function sanitiseRow(row) {
  const r = row && typeof row === 'object' ? row : {};
  const position = num(r.position, 60 * 60 * 48);
  const duration = num(r.duration, 60 * 60 * 48);
  return {
    liked: r.liked === true,
    finished: r.finished === true,
    position: position === null ? null : Math.floor(position),
    duration: duration === null || duration === 0 ? null : Math.round(duration),
    updatedAt: num(r.updatedAt, Number.MAX_SAFE_INTEGER) || 0,
    playedAt: num(r.playedAt, Number.MAX_SAFE_INTEGER),
    plays: Math.min(100000, Math.max(0, Math.floor(Number(r.plays) || 0))),
    bookmarks: sanitiseBookmarks(r.bookmarks),
  };
}
const isEmpty = (r) => !r.liked && !r.finished && !r.position && !r.playedAt && !r.plays && !r.bookmarks.length;

function sanitisePlaylist(p) {
  if (!p || typeof p !== 'object') return null;
  const name = typeof p.name === 'string' ? p.name.trim().slice(0, 80) : '';
  if (!name) return null;
  const trackIds = Array.isArray(p.trackIds)
    ? [...new Set(p.trackIds.filter((t) => typeof t === 'string' && t.length <= 1000))].slice(0, MAX_PLAYLIST_TRACKS)
    : [];
  return {
    id: typeof p.id === 'string' && p.id ? p.id.slice(0, 64) : crypto.randomUUID(),
    name, trackIds,
    createdAt: num(p.createdAt, Number.MAX_SAFE_INTEGER) || 0,
  };
}
function normalise(parsed) {
  const out = { version: VERSION, items: {}, playlists: [] };
  if (!parsed || typeof parsed !== 'object') return out;
  const items = parsed.items && typeof parsed.items === 'object' ? parsed.items : {};
  for (const [id, row] of Object.entries(items)) {
    if (!id || id.length > 1000) continue;
    const clean = sanitiseRow(row);
    if (!isEmpty(clean)) out.items[id] = clean;
  }
  out.playlists = (Array.isArray(parsed.playlists) ? parsed.playlists : [])
    .map(sanitisePlaylist).filter(Boolean).slice(0, MAX_PLAYLISTS);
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
        const q = stateFile.quarantineCorrupt(file);
        degraded = !q.preserved;
      }
      data = normalise(null);
    }
    return data;
  }
  function save() {
    if (degraded) return false;
    const ids = Object.keys(data.items);
    if (ids.length > MAX_ITEMS) {
      ids.sort((a, b) => (data.items[a].liked - data.items[b].liked)
        || (data.items[a].updatedAt - data.items[b].updatedAt));
      for (const id of ids.slice(0, ids.length - MAX_ITEMS)) delete data.items[id];
    }
    stateFile.writeJsonAtomic(file, data);
    return true;
  }
  return {
    all() { return load().items; },
    playlists() { return load().playlists; },
    get(id) { return load().items[id] || null; },
    // patch: { liked?, finished?, position?, duration?, played?,
    //          bookmark?: {at,label}, removeBookmark?: at }
    // position null clears resume. Near the end of a known duration the
    // item counts finished and resume clears (book parts especially).
    update(id, patch) {
      if (!id || typeof id !== 'string' || id.length > 1000) return null;
      const p = patch && typeof patch === 'object' ? patch : {};
      load();
      const row = sanitiseRow(data.items[id]);
      if (typeof p.liked === 'boolean') row.liked = p.liked;
      if (typeof p.finished === 'boolean') {
        row.finished = p.finished;
        if (p.finished) row.position = null;
      }
      if ('duration' in p) row.duration = sanitiseRow(p).duration;
      if ('position' in p) {
        row.position = p.position === null ? null : sanitiseRow(p).position;
        if (row.position !== null && row.position < 5) row.position = null;
        if (row.position !== null) row.finished = false;
      }
      if (p.played === true) { row.playedAt = now(); row.plays += 1; }
      if (p.bookmark && typeof p.bookmark === 'object') {
        const at = num(p.bookmark.at, 60 * 60 * 48);
        if (at !== null && row.bookmarks.length < MAX_BOOKMARKS) {
          row.bookmarks = sanitiseBookmarks([...row.bookmarks,
            { at, label: p.bookmark.label, addedAt: now() }]);
        }
      }
      if (typeof p.removeBookmark === 'number') {
        row.bookmarks = row.bookmarks.filter((b) => b.at !== Math.floor(p.removeBookmark));
      }
      if (row.position && row.duration && row.position >= row.duration * FINISHED_FRACTION) {
        row.finished = true;
        row.position = null;
        if (!row.playedAt) row.playedAt = now();
      }
      row.updatedAt = now();
      if (isEmpty(row)) delete data.items[id];
      else data.items[id] = row;
      save();
      return data.items[id] || sanitiseRow(null);
    },
    createPlaylist(name, trackIds = []) {
      load();
      if (data.playlists.length >= MAX_PLAYLISTS) return null;
      const pl = sanitisePlaylist({ name, trackIds, createdAt: now() });
      if (!pl) return null;
      data.playlists.push(pl);
      save();
      return pl;
    },
    // action: rename {name} | add {trackId} | remove {trackId} | delete
    playlistAction(id, action, arg = {}) {
      load();
      const i = data.playlists.findIndex((p) => p.id === id);
      if (i < 0) return null;
      const pl = data.playlists[i];
      if (action === 'delete') data.playlists.splice(i, 1);
      else if (action === 'rename') {
        const name = typeof arg.name === 'string' ? arg.name.trim().slice(0, 80) : '';
        if (!name) return null;
        pl.name = name;
      } else if (action === 'add' && typeof arg.trackId === 'string' && arg.trackId.length <= 1000) {
        if (!pl.trackIds.includes(arg.trackId) && pl.trackIds.length < MAX_PLAYLIST_TRACKS) {
          pl.trackIds.push(arg.trackId);
        }
      } else if (action === 'remove') {
        pl.trackIds = pl.trackIds.filter((t) => t !== arg.trackId);
      } else return null;
      save();
      return action === 'delete' ? { deleted: id } : pl;
    },
  };
}

module.exports = { createStore, normalise, sanitiseRow, FINISHED_FRACTION };
