'use strict';
// Grabbit music + audiobook/Stories player (3.1.4 engine, 3.2.3 player).
//
// One shared audio engine: a persistent mini bar and a full-screen Now
// Playing view, both mounted OUTSIDE #view, so playback continues while
// the owner browses the hub. Music and book queues share one queue shape
// ({id,title,sub,cover,src,kind,lib,...}) but are never mixed: a queue is
// built from one list in one section, kids tracks (lib 'kids') never join
// a main-library queue or mix, and book parts never join a music queue.
// Listening state lives server-side (audio-state.json via
// /api/hub/audio/state): liked, resume, history, finished, bookmarks,
// playlists. The design is Grabbit's own (dark violet, cover-led).
//
// Privacy: covers keep the audio-cover class family and titles stay in
// plain text nodes, so Live Show placeholder/blur treatment applies to
// the mini bar, Now Playing, sheets and queue exactly as elsewhere.
//
// The pure model (grouping, queue ops, mix ranking, menu actions) is
// exported for tests; DOM code only runs in a browser.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  // --- Pure model ---------------------------------------------------------
  const fold = (v) => String(v || '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '').trim();
  const fmtTime = (s) => {
    if (!Number.isFinite(s) || s < 0) return '0:00';
    const t = Math.floor(s);
    const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const sec = t % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
      : `${m}:${String(sec).padStart(2, '0')}`;
  };
  const trackSub = (t) => [...(t.artists || []), t.album].filter(Boolean).join(' · ');
  const trackItem = (t) => ({
    id: t.id, kind: 'music', title: t.title || 'Unknown track', sub: trackSub(t),
    cover: t.cover || null, src: t.src, duration: t.duration || null, lib: t.lib || 'main',
    artists: t.artists || [], album: t.album || null, genres: t.genres || [],
    year: t.year || null, lyrics: typeof t.lyrics === 'string' && t.lyrics.trim() ? t.lyrics : null,
  });
  const partItem = (book, part) => ({
    id: part.id, kind: 'book', bookId: book.id, title: part.title,
    sub: `${book.title} · ${book.author}`, cover: book.cover || null,
    src: part.src, duration: null, bookTitle: book.title, author: book.author,
  });

  function artistsFromTracks(tracks) {
    const by = new Map();
    for (const t of tracks || []) {
      for (const name of t.artists && t.artists.length ? t.artists : ['Unknown artist']) {
        if (!by.has(name)) by.set(name, { name, tracks: [], albums: new Set(), cover: t.cover || null });
        const e = by.get(name);
        e.tracks.push(t);
        if (t.album) e.albums.add(t.album);
        if (!e.cover && t.cover) e.cover = t.cover;
      }
    }
    return [...by.values()].map((e) => ({ ...e, albums: [...e.albums] }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  function albumsFromTracks(tracks) {
    const by = new Map();
    for (const t of tracks || []) {
      const name = t.album || 'Singles';
      const key = `${fold((t.artists || [])[0] || '')}|${fold(name)}`;
      if (!by.has(key)) {
        by.set(key, {
          name, artist: (t.artists || [])[0] || 'Unknown artist', year: t.year || null,
          tracks: [], cover: t.cover || null,
        });
      }
      const e = by.get(key);
      e.tracks.push(t);
      if (!e.cover && t.cover) e.cover = t.cover;
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  function searchAudio(tracks, books, q) {
    const needle = fold(q);
    if (!needle) return { tracks: [], artists: [], albums: [], books: [] };
    const hit = (...vals) => vals.some((v) => fold(v).includes(needle));
    const foundTracks = (tracks || []).filter((t) => hit(t.title, t.album, ...(t.artists || []), ...(t.genres || [])));
    return {
      tracks: foundTracks,
      artists: artistsFromTracks(tracks).filter((a) => hit(a.name)),
      albums: albumsFromTracks(tracks).filter((a) => hit(a.name, a.artist)),
      books: (books || []).filter((b) => hit(b.title, b.author, b.narrator, b.series)),
    };
  }
  function bookProgress(book, state) {
    const parts = (book && book.parts) || [];
    if (!parts.length) return { fraction: 0, finished: false, started: false, resumePart: null };
    let done = 0; let started = false; let resumePart = null; let lastPlayed = 0;
    for (const p of parts) {
      const s = (state || {})[p.id];
      if (!s) continue;
      if (s.finished) { done += 1; started = true; }
      else if (s.position) {
        started = true;
        done += s.duration ? Math.min(0.99, s.position / s.duration) : 0;
        if ((s.updatedAt || 0) >= lastPlayed) { lastPlayed = s.updatedAt || 0; resumePart = p; }
      } else if (s.playedAt) started = true;
    }
    const fraction = Math.min(1, done / parts.length);
    return { fraction, finished: fraction >= 0.999, started, resumePart };
  }
  // Queue stepping. repeat: 'off' | 'all' | 'one'.
  function shuffledOrder(length, current, rand = Math.random) {
    const order = Array.from({ length }, (_, i) => i).filter((i) => i !== current);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return current >= 0 ? [current, ...order] : order;
  }
  function nextIndex(queue, index, { repeat = 'off', shuffle = false, order = null, manual = false } = {}) {
    if (!queue.length) return -1;
    if (repeat === 'one' && !manual) return index;
    if (shuffle && order && order.length === queue.length) {
      const at = order.indexOf(index);
      if (at >= 0 && at < order.length - 1) return order[at + 1];
      return repeat === 'all' ? order[0] : -1;
    }
    if (index < queue.length - 1) return index + 1;
    return repeat === 'all' ? 0 : -1;
  }
  function prevIndex(queue, index, { shuffle = false, order = null } = {}) {
    if (!queue.length) return -1;
    if (shuffle && order && order.length === queue.length) {
      const at = order.indexOf(index);
      return at > 0 ? order[at - 1] : index;
    }
    return index > 0 ? index - 1 : index;
  }

  // --- Queue operations (pure; each returns a fresh {queue, index}) -------
  // A queue holds one kind and, for music, one library. Anything else is
  // refused so kids/main and music/book can never end up mixed.
  function canJoinQueue(queue, item) {
    if (!item) return false;
    if (!queue.length) return true;
    const head = queue[0];
    if (head.kind !== item.kind) return false;
    if ((head.lib || 'main') !== (item.lib || 'main') && (head.kind === 'music' || head.lib || item.lib)) return false;
    return true;
  }
  function playNextInQueue(queue, index, item) {
    if (!canJoinQueue(queue, item)) return { queue: queue.slice(), index, ok: false };
    const next = queue.slice();
    let at = index;
    const existing = next.findIndex((q) => q.id === item.id);
    if (existing === at) return { queue: next, index: at, ok: true, noop: true };
    if (existing >= 0) { next.splice(existing, 1); if (existing < at) at -= 1; }
    next.splice(at + 1, 0, item);
    return { queue: next, index: at, ok: true };
  }
  function addToQueueEnd(queue, index, item) {
    if (!canJoinQueue(queue, item)) return { queue: queue.slice(), index, ok: false };
    if (queue.some((q) => q.id === item.id)) {
      return { queue: queue.slice(), index, ok: true, noop: true };
    }
    return { queue: [...queue, item], index, ok: true };
  }
  function removeFromQueue(queue, index, at) {
    const next = queue.slice();
    if (at < 0 || at >= next.length) return { queue: next, index, removedCurrent: false };
    next.splice(at, 1);
    let idx = index;
    if (at < index) idx -= 1;
    else if (at === index) idx = Math.min(index, next.length - 1);
    return { queue: next, index: idx, removedCurrent: at === index };
  }
  function moveInQueue(queue, index, from, to) {
    const next = queue.slice();
    if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) {
      return { queue: next, index };
    }
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    let idx = index;
    if (from === index) idx = to;
    else if (from < index && to >= index) idx -= 1;
    else if (from > index && to <= index) idx += 1;
    return { queue: next, index: idx };
  }
  const clearQueueKeepingCurrent = (queue, index) => (
    queue[index] ? { queue: [queue[index]], index: 0 } : { queue: [], index: -1 }
  );

  // --- Mix / radio ---------------------------------------------------------
  // Deterministic similarity: same artist and album weigh most, shared
  // genres next, liked and often-played tracks get a small boost. Ties
  // break on title then id, so the same library always builds the same
  // mix. Only the seed's own library is eligible.
  function similarityScore(seed, t, state = {}) {
    if (!seed || !t || seed.id === t.id) return -Infinity;
    if ((seed.lib || 'main') !== (t.lib || 'main')) return -Infinity;
    let score = 0;
    const seedArtists = new Set((seed.artists || []).map(fold));
    for (const a of t.artists || []) if (seedArtists.has(fold(a))) score += 40;
    if (seed.album && t.album && fold(seed.album) === fold(t.album)) score += 25;
    const seedGenres = new Set((seed.genres || []).map(fold));
    let genreHits = 0;
    for (const g of t.genres || []) if (seedGenres.has(fold(g))) genreHits += 1;
    score += Math.min(genreHits, 3) * 12;
    if (seed.year && t.year && Math.abs(Number(seed.year) - Number(t.year)) <= 2) score += 4;
    const st = state[t.id] || {};
    if (st.liked) score += 6;
    score += Math.min(st.plays || 0, 10);
    return score;
  }
  function buildMix(seed, tracks, { limit = 25, state = {}, excludeIds = [] } = {}) {
    if (!seed) return [];
    const excluded = new Set([seed.id, ...excludeIds]);
    const ranked = (tracks || [])
      .filter((t) => !excluded.has(t.id))
      .map((t) => ({ t, score: similarityScore(seed, t, state) }))
      .filter((r) => r.score > -Infinity)
      .sort((a, b) => (b.score - a.score)
        || String(a.t.title || '').localeCompare(String(b.t.title || ''))
        || String(a.t.id).localeCompare(String(b.t.id)));
    // Interleave: never more than two in a row by the same first artist
    // when other candidates remain, so a mix does not become one album.
    const picked = [];
    const pool = ranked.slice();
    while (pool.length && picked.length < limit) {
      let at = 0;
      const lastTwo = picked.slice(-2).map((t) => fold((t.artists || [])[0] || ''));
      if (lastTwo.length === 2 && lastTwo[0] && lastTwo[0] === lastTwo[1]) {
        const other = pool.findIndex((r) => fold((r.t.artists || [])[0] || '') !== lastTwo[0]);
        if (other > 0) at = other;
      }
      picked.push(pool.splice(at, 1)[0].t);
    }
    return picked;
  }
  // Autoplay continuation: more like the last queued track, excluding
  // everything already queued.
  function mixContinuation(queue, tracks, { limit = 15, state = {} } = {}) {
    const last = queue[queue.length - 1];
    if (!last || last.kind !== 'music') return [];
    return buildMix(last, tracks, { limit, state, excludeIds: queue.map((q) => q.id) })
      .map(trackItem);
  }
  // Home mixes: one per most-played/liked artist and per biggest genre.
  function homeMixes(tracks, state = {}, { max = 6 } = {}) {
    const artistScore = new Map(); const genreCount = new Map();
    for (const t of tracks || []) {
      const st = state[t.id] || {};
      const weight = 1 + (st.liked ? 3 : 0) + Math.min(st.plays || 0, 5);
      for (const a of t.artists || []) artistScore.set(a, (artistScore.get(a) || 0) + weight);
      for (const g of t.genres || []) genreCount.set(g, (genreCount.get(g) || 0) + 1);
    }
    const mixes = [];
    const artists = [...artistScore.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [name] of artists.slice(0, 3)) {
      const seed = (tracks || []).find((t) => (t.artists || []).includes(name));
      if (seed) mixes.push({ kind: 'artist', label: `${name} mix`, seedId: seed.id, cover: seed.cover || null });
    }
    const genres = [...genreCount.entries()].filter(([, n]) => n >= 3)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [name] of genres.slice(0, 3)) {
      const seed = (tracks || []).find((t) => (t.genres || []).includes(name));
      if (seed) mixes.push({ kind: 'genre', label: `${name} mix`, seedId: seed.id, cover: seed.cover || null });
    }
    return mixes.slice(0, max);
  }
  // Up next mix modes (3.2.3). Each is an honest filter/ranking over the
  // library data Grabbit actually has (artist/album/genre/year, liked,
  // play count) - no invented scores or external data:
  //  similar   - the existing similarity ranking (buildMix);
  //  familiar  - liked or already played, most played first;
  //  discover  - never played and not liked, shared genre first;
  //  deep-cuts - related (similarity > 0) but rarely played (<= 1 play).
  // Only the seed's own library is eligible; seed and queued ids excluded.
  const MIX_MODES = [
    { id: 'similar', label: 'Similar' },
    { id: 'familiar', label: 'Familiar' },
    { id: 'discover', label: 'Discover' },
    { id: 'deep-cuts', label: 'Deep cuts' },
  ];
  function upNextSuggestions(seed, tracks, { mode = 'similar', state = {}, excludeIds = [], limit = 12 } = {}) {
    if (!seed || seed.kind === 'book') return [];
    if (mode === 'similar') return buildMix(seed, tracks, { limit, state, excludeIds });
    const excluded = new Set([seed.id, ...excludeIds]);
    const rows = (tracks || [])
      .filter((t) => !excluded.has(t.id) && (seed.lib || 'main') === (t.lib || 'main'))
      .map((t) => {
        const st = state[t.id] || {};
        return { t, plays: st.plays || 0, liked: !!st.liked, score: similarityScore(seed, t, state) };
      });
    const byTitle = (a, b) => String(a.t.title || '').localeCompare(String(b.t.title || ''))
      || String(a.t.id).localeCompare(String(b.t.id));
    let picked;
    if (mode === 'familiar') {
      picked = rows.filter((r) => r.liked || r.plays > 0)
        .sort((a, b) => (b.plays - a.plays) || (Number(b.liked) - Number(a.liked))
          || (b.score - a.score) || byTitle(a, b));
    } else if (mode === 'discover') {
      picked = rows.filter((r) => !r.liked && r.plays === 0)
        .sort((a, b) => (b.score - a.score) || byTitle(a, b));
    } else if (mode === 'deep-cuts') {
      picked = rows.filter((r) => r.score > 0 && r.plays <= 1)
        .sort((a, b) => (b.score - a.score) || (a.plays - b.plays) || byTitle(a, b));
    } else return [];
    return picked.slice(0, limit).map((r) => r.t);
  }
  // Now Playing layout (3.2.3): wide gets the two-column player with an
  // always-visible Up next panel; portrait keeps the single column with
  // the queue as a sheet. Mirrors the audio.css media queries.
  function npLayout(width, height) {
    const w = Number(width) || 0; const hgt = Number(height) || 0;
    return (w >= 900 || (w >= 700 && w > hgt)) ? 'wide' : 'portrait';
  }
  // Browser/Android back while Now Playing is open (3.2.3): an open sheet
  // closes first, then the player itself; playback never stops either way.
  function npBackAction({ fullOpen = false, sheet = null } = {}) {
    if (!fullOpen) return null;
    return sheet ? 'close-sheet' : 'close-player';
  }
  const recentlyPlayed = (tracks, state = {}, limit = 12) => (tracks || [])
    .filter((t) => state[t.id] && state[t.id].playedAt)
    .sort((a, b) => state[b.id].playedAt - state[a.id].playedAt).slice(0, limit);
  const newAdditions = (tracks, limit = 12) => (tracks || []).slice()
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)
      || String(a.title || '').localeCompare(String(b.title || ''))).slice(0, limit);

  // --- Menu actions ---------------------------------------------------------
  // The single source for which actions a track/part menu offers, so the
  // sheet never shows a dead button. Context: {inPlaylist, isCurrent,
  // inQueue, hasQueue}.
  function menuActionsFor(item, context = {}) {
    if (!item) return [];
    if (item.kind === 'book') {
      return ['play', 'play-next', 'add-queue', 'bookmark', 'go-book',
        'download', 'sleep', ...(context.hasQueue ? ['dismiss-queue'] : [])];
    }
    const actions = ['play', 'play-next', 'add-queue', 'save-playlist', 'like',
      'start-mix', 'share', 'download'];
    if ((item.artists || []).length) actions.push('go-artist');
    if (item.album) actions.push('go-album');
    if (context.inPlaylist) actions.push('remove-playlist');
    actions.push('sleep');
    if (context.hasQueue) actions.push('dismiss-queue');
    return actions;
  }
  const deepLinkFor = (item) => {
    if (!item) return '#/music';
    if (item.kind === 'book') return `#/books/book/${encodeURIComponent(item.bookId || '')}`;
    const lib = item.lib === 'kids' ? '?lib=kids' : '';
    return `#/music/track/${encodeURIComponent(item.id)}${lib}`;
  };
  const bufferedFraction = (ranges, duration) => {
    if (!ranges || !duration || !Number.isFinite(duration) || duration <= 0) return 0;
    let end = 0;
    try {
      for (let i = 0; i < ranges.length; i++) end = Math.max(end, ranges.end(i));
    } catch { return 0; }
    return Math.min(1, end / duration);
  };
  const SLEEP_OPTIONS = [0, 5, 15, 30, 45, 60, 90];

  // --- Gesture model (3.2.1) ------------------------------------------------
  // Track-change swipe lives ONLY on the cover (drag-follow, below) and the
  // mini bar. Every interactive or scrollable zone is excluded, so dragging
  // the action-chip row scrolls the chips and can never change the track,
  // and seek/menu/queue drags never leak into a track change. Direction is
  // locked by dominant axis, so a downward minimise never fights a
  // horizontal track change.
  const SWIPE_EXCLUDED = 'button, input, select, textarea, a, label, '
    + '.np-actions, .audio-chip, .np-seek-wrap, .np-controls, .np-foot, '
    + '.np-head, .np-lyrics, .np-side, .audio-controls, .audio-sheet-wrap, [data-no-swipe]';
  function swipeDirection(dx, dy) {
    if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      return dx < 0 ? 'left' : 'right';
    }
    if (Math.abs(dy) > 64 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      return dy < 0 ? 'up' : 'down';
    }
    return null;
  }
  // Axis lock for the cover drag: null until the finger has clearly moved,
  // then the dominant axis wins for the rest of the gesture.
  function dragAxis(dx, dy, lock = 10) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < lock) return null;
    return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
  }
  // Cover release outcome: past the threshold (about a quarter of the cover,
  // clamped) changes track, a clear downward drag minimises, anything
  // shorter snaps back.
  function coverDragOutcome(dx, dy, coverWidth = 300) {
    const axis = dragAxis(dx, dy, 10);
    if (axis === 'x') {
      const threshold = Math.min(96, Math.max(56, coverWidth * 0.28));
      if (Math.abs(dx) >= threshold) return dx < 0 ? 'next' : 'prev';
    } else if (axis === 'y' && dy >= 90) return 'minimise';
    return 'snap';
  }
  // Every player icon is an inline SVG (see ICON_PATHS in the DOM section);
  // no emoji or text-glyph transport icons anywhere in the player.
  const ICON_NAMES = ['play', 'pause', 'prev', 'next', 'shuffle', 'repeat',
    'repeatOne', 'heart', 'heartFill', 'queue', 'listPlus', 'more', 'close',
    'chevronDown', 'plus', 'minus', 'check', 'grip', 'music', 'book', 'disc',
    'user', 'moon', 'mic', 'bookmark', 'share', 'download', 'sparkles',
    'back30', 'fwd30', 'volume', 'sliders'];

  const model = {
    fold, fmtTime, trackItem, partItem, artistsFromTracks, albumsFromTracks,
    searchAudio, bookProgress, shuffledOrder, nextIndex, prevIndex,
    canJoinQueue, playNextInQueue, addToQueueEnd, removeFromQueue,
    moveInQueue, clearQueueKeepingCurrent, similarityScore, buildMix,
    mixContinuation, homeMixes, MIX_MODES, upNextSuggestions, npLayout,
    npBackAction, recentlyPlayed, newAdditions,
    menuActionsFor, deepLinkFor, bufferedFraction, SLEEP_OPTIONS,
    SWIPE_EXCLUDED, swipeDirection, dragAxis, coverDragOutcome, ICON_NAMES,
  };
  root.GrabbitAudioModel = model;
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  if (typeof document === 'undefined') return;

  // --- DOM engine ---------------------------------------------------------
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat(9)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  };
  const api = async (path, opts) => {
    const r = await fetch(path, { credentials: 'same-origin', ...opts });
    if (r.status === 401) { location.href = '/login'; throw new Error('Signed out'); }
    const d = await r.json().catch(() => { throw new Error(`HTTP ${r.status}`); });
    if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
  };
  const postState = (id, patch) => api('/api/hub/audio/state', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...patch }),
  }).then((d) => { if (data) data.state[id] = d.state; return d; }).catch(() => null);
  const playlistApi = (body) => api('/api/hub/audio/playlists', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((d) => { if (data) data.playlists = d.playlists; return d; }).catch(() => null);

  let data = null; // { tracks, books, state, playlists }
  let dataPromise = null;
  function loadData(fresh = false) {
    if (data && !fresh) return Promise.resolve(data);
    if (!dataPromise) {
      dataPromise = api(`/api/hub/audio${fresh ? '?fresh=1' : ''}`)
        .then((d) => { data = d; return d; })
        .finally(() => { dataPromise = null; });
    }
    return dataPromise;
  }
  const trackById = (id) => (data && data.tracks.find((t) => t.id === id)) || null;

  const prefs = (() => {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('grabbit-audio-prefs') || '{}'); } catch { saved = {}; }
    return {
      autoplay: saved.autoplay !== false,
      volume: Number.isFinite(saved.volume) ? saved.volume : 1,
      speed: Number.isFinite(saved.speed) ? saved.speed : 1,
      save() {
        try {
          localStorage.setItem('grabbit-audio-prefs', JSON.stringify(
            { autoplay: this.autoplay, volume: this.volume, speed: this.speed }));
        } catch { /* private mode: prefs just do not persist */ }
      },
    };
  })();

  const player = {
    audio: new Audio(), queue: [], index: -1, shuffle: false, order: null,
    repeat: 'off', sleepAt: 0, sleepEndOfTrack: false, lastSave: 0,
    fullOpen: false, sheet: null, // sheet: 'menu'|'playlist'|'queue'|'sleep'|'overflow'
    mixMode: 'similar', // Up next suggestion mode (MIX_MODES)
  };
  player.audio.preload = 'metadata';
  player.audio.volume = prefs.volume;
  const current = () => player.queue[player.index] || null;

  let toastEl; let toastTimer = 0;
  function toast(message) {
    if (!toastEl) {
      toastEl = h('div', { class: 'audio-toast', role: 'status', 'aria-live': 'polite' });
      document.body.append(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
  }

  const btn = (label, title, onclick, cls = '') =>
    h('button', { class: `audio-btn ${cls}`, type: 'button', title, 'aria-label': title, onclick }, label);

  // --- Inline SVG icons (3.2.1) ---------------------------------------------
  // One consistent set: 24x24, stroke currentColor, width 2, round caps;
  // play/pause/skip/heart-filled are filled shapes in the same geometry.
  // Replaces every emoji/text glyph (the yellow pause emoji in a white
  // circle was the hand-test complaint). Buttons keep their aria-labels;
  // the svg itself is aria-hidden decoration.
  const ICON_PATHS = {
    play: '<path d="M8 5.14v13.72c0 .8.87 1.3 1.56.88l10.7-6.86a1.04 1.04 0 0 0 0-1.76L9.56 4.26A1.04 1.04 0 0 0 8 5.14z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
    prev: '<path d="M19 20.14v-16.28c0-.8-.87-1.3-1.56-.88L9.2 8.24a1.04 1.04 0 0 0 0 1.76l8.24 5.26c.69.42 1.56-.08 1.56-.88z" fill="currentColor" stroke="none" transform="translate(1.5 0)"/><path d="M5.5 5v14"/>',
    next: '<path d="M5 3.86v16.28c0 .8.87 1.3 1.56.88l8.24-5.26a1.04 1.04 0 0 0 0-1.76L6.56 4.74A1.04 1.04 0 0 0 5 3.86z" fill="currentColor" stroke="none" transform="translate(-1.5 0)"/><path d="M18.5 5v14"/>',
    shuffle: '<path d="m18 14 4 4-4 4"/><path d="m18 2 4 4-4 4"/><path d="M2 18h1.97a4 4 0 0 0 3.3-1.7l5.45-7.6a4 4 0 0 1 3.3-1.7H22"/><path d="M2 6h1.97a4 4 0 0 1 3.27 1.7l.5.7"/><path d="M22 18h-6.04a4 4 0 0 1-3.3-1.8l-.36-.45"/>',
    repeat: '<path d="m17 1.5 4 4-4 4"/><path d="M3 11V9.5a4 4 0 0 1 4-4h14"/><path d="m7 22.5-4-4 4-4"/><path d="M21 13v1.5a4 4 0 0 1-4 4H3"/>',
    repeatOne: '<path d="m17 1.5 4 4-4 4"/><path d="M3 11V9.5a4 4 0 0 1 4-4h14"/><path d="m7 22.5-4-4 4-4"/><path d="M21 13v1.5a4 4 0 0 1-4 4H3"/><text x="12" y="15.6" text-anchor="middle" font-size="8.5" font-weight="700" fill="currentColor" stroke="none">1</text>',
    heart: '<path d="M2 9.5a5.5 5.5 0 0 1 9.59-3.68.56.56 0 0 0 .82 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.49 5.31a2 2 0 0 1-3 .02L5 15c-1.5-1.5-3-3.21-3-5.5"/>',
    heartFill: '<path d="M2 9.5a5.5 5.5 0 0 1 9.59-3.68.56.56 0 0 0 .82 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.49 5.31a2 2 0 0 1-3 .02L5 15c-1.5-1.5-3-3.21-3-5.5z" fill="currentColor"/>',
    queue: '<path d="M3 5.5h11"/><path d="M3 10.5h11"/><path d="M3 15.5h7"/><path d="M15.5 13.2v7.6c0 .66.72 1.07 1.29.72l5.9-3.8a.86.86 0 0 0 0-1.44l-5.9-3.8a.86.86 0 0 0-1.29.72z" fill="currentColor" stroke="none"/>',
    listPlus: '<path d="M3 5.5h12"/><path d="M3 10.5h12"/><path d="M3 15.5h7"/><path d="M17.5 14v7"/><path d="M14 17.5h7"/>',
    more: '<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    chevronDown: '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    check: '<path d="M20 6.5 9.5 17 4 11.5"/>',
    grip: '<circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none"/>',
    music: '<path d="M9 18.5V5.8L20 3.5v12.7"/><circle cx="6" cy="18.5" r="3"/><circle cx="17" cy="16.2" r="3"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/>',
    user: '<circle cx="12" cy="8" r="4.4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
    moon: '<path d="M20.6 13.2A8.6 8.6 0 1 1 10.8 3.4a7 7 0 0 0 9.8 9.8z"/>',
    mic: '<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3.5"/>',
    bookmark: '<path d="M17 3.5a2 2 0 0 1 2 2V20a1 1 0 0 1-1.5.87L12.9 18.2a2 2 0 0 0-1.8 0L6.5 20.87A1 1 0 0 1 5 20V5.5a2 2 0 0 1 2-2z"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4"/><path d="m15.4 6.5-6.8 4"/>',
    download: '<path d="M12 15V3.5"/><path d="M20.5 15v3.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V15"/><path d="m7 10.5 5 5 5-5"/>',
    sparkles: '<path d="M11 3.5l1.7 4.8a2 2 0 0 0 1.3 1.3L18.8 11l-4.8 1.7a2 2 0 0 0-1.3 1.3L11 18.8l-1.7-4.8a2 2 0 0 0-1.3-1.3L3.2 11l4.8-1.4a2 2 0 0 0 1.3-1.3z"/><path d="M18.5 3v3"/><path d="M20 4.5h-3"/>',
    back30: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/><text x="12.4" y="15.4" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">30</text>',
    fwd30: '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1l2.6 2.6"/><path d="M20.5 3.5v5h-5"/><text x="11.6" y="15.4" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">30</text>',
    volume: '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M15.5 9.5a3.8 3.8 0 0 1 0 5"/><path d="M18.4 7a7.4 7.4 0 0 1 0 10"/>',
    sliders: '<path d="M4 7h9"/><path d="M17.5 7H20"/><circle cx="15" cy="7" r="2.3"/><path d="M4 17h3.5"/><path d="M12 17h8"/><circle cx="9.5" cy="17" r="2.3"/>',
  };
  const SVGNS = 'http://www.w3.org/2000/svg';
  function icon(name, size = 22) {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    // Inline size too: hub.css gives every svg 20px, which would flatten
    // the transport hierarchy (34px play vs 23px shuffle) without this.
    svg.style.width = `${size}px`;
    svg.style.height = `${size}px`;
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'audio-icon');
    svg.dataset.icon = name;
    svg.innerHTML = ICON_PATHS[name] || ICON_PATHS.music;
    return svg;
  }
  const iconLabel = (name, label, size = 17) =>
    [icon(name, size), h('span', { class: 'audio-icon-text' }, label)];
  function setIcon(button, name, size) {
    if (!button) return;
    button.replaceChildren(icon(name, size));
    button.dataset.icon = name;
  }
  // A drag that ends in a swipe/long-press must not also fire the click
  // underneath it (mini-bar open, row play).
  let suppressClickUntil = 0;
  const suppressClick = () => { suppressClickUntil = Date.now() + 400; };
  const clickSuppressed = () => Date.now() < suppressClickUntil;
  // Scrollable/interactive zones swallow their own touches: a chip-row,
  // seek, controls or sheet drag can never bubble into a track change.
  function shieldTouch(el) {
    if (!el) return el;
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      el.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    }
    return el;
  }

  let bar; let np; let sheetWrap; let els = {}; let npEls = {};
  function mountBar() {
    if (bar) return bar;
    els = {
      progressLine: h('div', { class: 'audio-mini-progress' }, h('span')),
      cover: h('img', { class: 'audio-cover', alt: '' }),
      coverEmpty: h('span', { class: 'audio-cover audio-cover-empty' }, icon('music', 24)),
      title: h('div', { class: 'audio-title' }, h('span', { class: 'audio-marquee' }, 'Nothing playing')),
      sub: h('div', { class: 'audio-sub' }, ''),
      play: btn(icon('play', 22), 'Play (space)', (e) => { e.stopPropagation(); toggle(); }, 'audio-mini-play'),
      next: btn(icon('next', 24), 'Next (n)', (e) => { e.stopPropagation(); step(1); }),
      queue: btn(icon('queue', 22), 'Queue', (e) => { e.stopPropagation(); openSheet('queue'); }),
      close: btn(icon('close', 20), 'Stop and close player', (e) => { e.stopPropagation(); stop(); }),
    };
    bar = h('section', {
      class: 'audio-bar', 'aria-label': 'Audio player — tap to open Now Playing', hidden: true,
      onclick: () => { if (!clickSuppressed()) openFull(true); },
    },
    els.progressLine,
    h('div', { class: 'audio-main' },
      els.cover, els.coverEmpty,
      h('div', { class: 'audio-meta' }, els.title, els.sub),
      shieldTouch(h('div', { class: 'audio-controls' }, els.play, els.next, els.queue, els.close))));
    document.body.append(bar);
    document.body.classList.add('has-audio-bar');
    addSwipe(bar, {
      left: () => step(1), right: () => step(-1), up: () => openFull(true),
    });
    mountFull();
    mountSheet();
    const a = player.audio;
    a.addEventListener('play', paint);
    a.addEventListener('pause', () => { paint(); savePosition(true); });
    a.addEventListener('timeupdate', () => { paintProgress(); savePosition(false); checkSleep(); });
    a.addEventListener('loadedmetadata', paintProgress);
    a.addEventListener('progress', paintProgress);
    a.addEventListener('ended', () => {
      savePosition(true);
      if (player.sleepEndOfTrack) {
        player.sleepEndOfTrack = false; toast('Sleep timer: stopped at end of track'); paint(); return;
      }
      step(1, false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeSheet(); if (player.fullOpen) openFull(false); return; }
      if (!current() || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      else if (e.key === 'n') step(1);
      else if (e.key === 'ArrowRight') seekBy(10);
      else if (e.key === 'ArrowLeft') seekBy(-10);
    });
    return bar;
  }
  // Touch swipe on an intended zone only (mini bar; Now Playing body for
  // minimise). A touch that starts on a button, input, chip row, seek bar,
  // controls, lyrics or a sheet is excluded at touchstart and stopped from
  // bubbling, so it can never become a track change. Direction comes from
  // the pure swipeDirection model (dominant axis), and a fired swipe
  // suppresses the click that follows it.
  function addSwipe(el, handlers) {
    let start = null;
    el.addEventListener('touchstart', (e) => {
      if (e.target.closest && e.target.closest(SWIPE_EXCLUDED)) {
        start = null;
        e.stopPropagation();
        return;
      }
      const t = e.changedTouches[0];
      start = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!start) return;
      const t = e.changedTouches[0];
      const dir = swipeDirection(t.clientX - start.x, t.clientY - start.y);
      start = null;
      if (dir && handlers[dir]) {
        suppressClick();
        handlers[dir]();
      }
    }, { passive: true });
    el.addEventListener('touchcancel', () => { start = null; }, { passive: true });
  }

  // --- Full-screen Now Playing ---------------------------------------------
  function mountFull() {
    if (np) return np;
    const actionChip = (iconName, label, title, onclick, cls = '') => h('button', {
      class: `audio-chip ${cls}`, type: 'button', title, 'aria-label': title, onclick,
    }, iconLabel(iconName, label, 16));
    npEls = {
      backdrop: h('img', { class: 'audio-cover np-backdrop', alt: '', 'aria-hidden': 'true' }),
      cover: h('img', { class: 'audio-cover np-cover', alt: '', draggable: 'false' }),
      coverEmpty: h('div', { class: 'audio-cover np-cover audio-cover-empty' }, icon('music', 72)),
      coverPeek: h('div', { class: 'np-cover-peek', 'aria-hidden': 'true', hidden: true },
        h('img', { class: 'audio-cover np-cover-peek-img', alt: '', draggable: 'false' }),
        h('span', { class: 'np-cover-peek-empty' }, icon('music', 56))),
      kind: h('div', { class: 'np-kind' }, 'Now playing'),
      title: h('div', { class: 'np-title' }, ''),
      sub: h('div', { class: 'np-sub' }, ''),
      like: btn(icon('heart', 27), 'Like', () => toggleLike(current()), 'np-like'),
      seek: h('input', { class: 'np-seek', type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Seek' }),
      buffered: h('div', { class: 'np-buffered' }, h('span')),
      elapsed: h('span', { class: 'audio-time' }, '0:00'),
      remaining: h('span', { class: 'audio-time' }, '-0:00'),
      shuffle: btn(icon('shuffle', 23), 'Shuffle', () => setShuffle(!player.shuffle), 'np-toggle'),
      prev: btn(icon('prev', 31), 'Previous', () => step(-1), 'np-step'),
      back30: btn(icon('back30', 27), 'Back 30 seconds', () => seekBy(-30)),
      play: btn(icon('play', 34), 'Play (space)', () => toggle(), 'np-play'),
      fwd30: btn(icon('fwd30', 27), 'Forward 30 seconds', () => seekBy(30)),
      next: btn(icon('next', 31), 'Next (n)', () => step(1), 'np-step'),
      repeat: btn(icon('repeat', 23), 'Repeat: off', () => cycleRepeat(), 'np-toggle'),
      bookmark: btn(icon('bookmark', 23), 'Bookmark this position', () => addBookmark()),
      lyricsBtn: actionChip('mic', 'Lyrics', 'Lyrics', () => {
        npEls.lyrics.hidden = !npEls.lyrics.hidden;
        npEls.lyricsBtn.classList.toggle('on', !npEls.lyrics.hidden);
      }),
      lyrics: h('div', { class: 'np-lyrics', hidden: true }),
      volume: h('input', {
        class: 'np-volume', type: 'range', min: '0', max: '100',
        value: String(Math.round(prefs.volume * 100)), 'aria-label': 'Volume',
      }),
      sideTitle: h('div', { class: 'np-side-title' }, 'Up next'),
      sideSub: h('div', { class: 'audio-sub np-side-sub' }, ''),
      sideList: h('div', { class: 'audio-sheet-list np-side-list' }),
      suggestTitle: h('div', { class: 'np-suggest-title' }, ''),
      suggestList: h('div', { class: 'audio-sheet-list np-suggest-list' }),
    };
    npEls.volume.addEventListener('input', () => {
      prefs.volume = npEls.volume.value / 100;
      player.audio.volume = prefs.volume;
      prefs.save();
    });
    npEls.mixChips = h('div', { class: 'np-mix-chips', role: 'group', 'aria-label': 'Up next mix mode' },
      MIX_MODES.map((m) => h('button', {
        class: 'audio-chip np-mix-chip', type: 'button', 'data-mix-mode': m.id,
        'aria-pressed': String(player.mixMode === m.id),
        onclick: () => { player.mixMode = m.id; paintSideQueue(); },
      }, m.label)));
    npEls.sideScroll = h('div', { class: 'np-side-scroll' },
      npEls.sideList, npEls.suggestTitle, npEls.suggestList);
    npEls.side = shieldTouch(h('aside', {
      class: 'np-side', 'data-no-swipe': '', 'aria-label': 'Up next',
    },
    h('div', { class: 'np-side-head' },
      h('div', null, npEls.sideTitle, npEls.sideSub)),
    npEls.mixChips,
    npEls.sideScroll));
    npEls.likeChip = actionChip('heart', 'Like', 'Like',
      () => toggleLike(current()), 'np-chip-like');
    npEls.chips = shieldTouch(h('div', { class: 'np-actions', 'data-no-swipe': '' },
      npEls.likeChip,
      actionChip('plus', 'Save', 'Save to playlist', () => current() && openSheet('playlist', { item: current() })),
      actionChip('next', 'Play next', 'Play next', () => current() && queueAction('play-next', current())),
      actionChip('listPlus', 'Add to queue', 'Add to queue', () => current() && queueAction('add-queue', current())),
      actionChip('sparkles', 'Start mix', 'Start mix from this track', () => current() && startMix(current())),
      actionChip('user', 'Artist', 'Go to artist', () => goArtist(current()), 'np-chip-artist'),
      actionChip('disc', 'Album', 'Go to album', () => goAlbum(current()), 'np-chip-album'),
      actionChip('share', 'Share', 'Share', () => current() && shareItem(current())),
      actionChip('download', 'Download', 'Download file', () => current() && downloadItem(current())),
      actionChip('moon', 'Sleep', 'Sleep timer', () => openSheet('sleep')),
      npEls.lyricsBtn));
    npEls.seek.addEventListener('input', () => {
      const a = player.audio;
      if (Number.isFinite(a.duration) && a.duration > 0) a.currentTime = (npEls.seek.value / 1000) * a.duration;
      paintProgress();
    });
    // Minimise (3.2.3): stored, stopPropagation, and a 48px target above
    // the backdrop/overlay in CSS, so a tablet tap or mouse click can
    // never be swallowed by the ambient backdrop or a gesture zone.
    npEls.minimise = btn(icon('chevronDown', 27), 'Minimise',
      (e) => { e.stopPropagation(); openFull(false); }, 'np-min');
    const head = shieldTouch(h('div', { class: 'np-head' },
      npEls.minimise,
      npEls.kind,
      btn(icon('more', 25), 'More actions', () => current() && openSheet('menu', { item: current(), context: { hasQueue: true } }))));
    np = h('section', { class: 'np', 'aria-label': 'Now playing', hidden: true },
      npEls.backdrop,
      h('div', { class: 'np-inner' },
        head,
        h('div', { class: 'np-body' },
        h('div', { class: 'np-main' },
        npEls.coverWrap = h('div', {
          class: 'np-cover-wrap', 'data-swipe-zone': 'cover',
          'aria-label': 'Cover — swipe sideways for next or previous track, down to minimise',
        }, npEls.coverPeek, npEls.cover, npEls.coverEmpty),
        h('div', { class: 'np-meta' },
          h('div', { class: 'np-meta-text' }, npEls.title, npEls.sub), npEls.like),
        npEls.chips,
        shieldTouch(npEls.lyrics),
        h('div', { class: 'np-progress' },
          shieldTouch(h('div', { class: 'np-seek-wrap', 'data-no-swipe': '' },
            npEls.buffered, npEls.seek)),
          h('div', { class: 'np-times' }, npEls.elapsed, npEls.remaining)),
        shieldTouch(h('div', { class: 'np-controls', 'data-no-swipe': '' },
          npEls.shuffle, npEls.back30, npEls.prev, npEls.play, npEls.next,
          npEls.fwd30, npEls.repeat, npEls.bookmark)),
        shieldTouch(h('div', { class: 'np-foot', 'data-no-swipe': '' },
          h('button', {
            class: 'audio-chip np-foot-queue', type: 'button', 'aria-label': 'Queue',
            onclick: () => openSheet('queue'),
          }, iconLabel('queue', 'Queue', 16)),
          h('label', { class: 'np-volume-wrap' }, icon('volume', 19), npEls.volume),
          h('button', {
            class: 'audio-chip', type: 'button', 'aria-label': 'Speed and sleep',
            onclick: () => openSheet('overflow'),
          }, iconLabel('sliders', 'Speed · Sleep', 16))))),
        npEls.side)));
    document.body.append(np);
    // Track change by swipe lives on the cover only (drag-follow below).
    // The rest of Now Playing keeps swipe-down-to-minimise and nothing
    // horizontal, so chips/seek/menus can never change the track.
    attachCoverDrag(npEls.coverWrap);
    addSwipe(np, { down: () => openFull(false) });
    window.addEventListener('popstate', onNpPopState);
    return np;
  }
  // Cover drag-follow: the cover follows the finger sideways, the next or
  // previous cover peeks in from the edge it will come from, a short drag
  // snaps back, and a clear downward drag minimises. Axis is locked by
  // dominant direction (dragAxis), so horizontal and minimise never fight.
  // This is the ONLY horizontal track-change zone in Now Playing.
  function attachCoverDrag(wrap) {
    let drag = null;
    const coverEl = () => (npEls.cover.hidden ? npEls.coverEmpty : npEls.cover);
    const adjacent = (dir) => {
      // dir -1 = dragging left (next), +1 = dragging right (previous).
      // Previous past 5 s restarts the track from the button, so the cover
      // does not preview a previous cover it would not actually show.
      const idx = dir < 0
        ? nextIndex(player.queue, player.index, {
          repeat: player.repeat, shuffle: player.shuffle, order: player.order, manual: true,
        })
        : (player.audio.currentTime > 5 ? -1
          : prevIndex(player.queue, player.index,
            { shuffle: player.shuffle, order: player.order }));
      return idx >= 0 ? player.queue[idx] : null;
    };
    const paintPeek = (item, dir, dx, width) => {
      const peek = npEls.coverPeek;
      if (!item) { peek.hidden = true; return; }
      const img = peek.querySelector('.np-cover-peek-img');
      const empty = peek.querySelector('.np-cover-peek-empty');
      if (item.cover) { img.src = item.cover; img.hidden = false; empty.hidden = true; }
      else { img.hidden = true; empty.hidden = false; }
      peek.hidden = false;
      const pull = Math.min(Math.abs(dx), 96) * 0.35;
      const offset = -dir * (width + 28 - pull) + dx;
      peek.style.transform = `translateX(${offset}px) scale(0.96)`;
      peek.style.opacity = String(Math.min(1, Math.abs(dx) / 90));
    };
    const reset = (animate) => {
      for (const el of [npEls.cover, npEls.coverEmpty, npEls.coverPeek]) {
        el.classList.toggle('np-cover-settle', !!animate);
        el.style.transform = '';
        el.style.opacity = '';
      }
      if (animate) {
        setTimeout(() => {
          npEls.coverPeek.hidden = true;
          for (const el of [npEls.cover, npEls.coverEmpty, npEls.coverPeek]) {
            el.classList.remove('np-cover-settle');
          }
        }, 260);
      } else {
        npEls.coverPeek.hidden = true;
      }
    };
    const begin = (x, y) => {
      drag = { x, y, axis: null, dx: 0, dy: 0, item: null, dir: 0 };
      for (const el of [npEls.cover, npEls.coverEmpty, npEls.coverPeek]) {
        el.classList.remove('np-cover-settle');
      }
    };
    const move = (x, y) => {
      if (!drag) return false;
      drag.dx = x - drag.x; drag.dy = y - drag.y;
      if (!drag.axis) drag.axis = dragAxis(drag.dx, drag.dy);
      if (!drag.axis) return false;
      const el = coverEl();
      const width = el.offsetWidth || 300;
      if (drag.axis === 'x') {
        drag.dir = drag.dx < 0 ? -1 : 1;
        drag.item = adjacent(drag.dir);
        const shown = drag.item ? drag.dx : drag.dx * 0.35; // resistance at the ends
        const scale = 1 - Math.min(Math.abs(shown) / width, 1) * 0.04;
        el.style.transform = `translateX(${shown}px) scale(${scale})`;
        paintPeek(drag.item, drag.dir, shown, width);
        return true;
      }
      if (drag.dy > 0) {
        el.style.transform = `translateY(${drag.dy * 0.55}px) scale(${1 - Math.min(drag.dy / 900, 0.06)})`;
        return true;
      }
      return false; // upward: leave it to page scroll
    };
    const end = () => {
      if (!drag) return;
      const { dx, dy, item } = drag;
      const width = coverEl().offsetWidth || 300;
      drag = null;
      const outcome = coverDragOutcome(dx, dy, width);
      if ((outcome === 'next' || outcome === 'prev') && item) {
        suppressClick();
        reset(false);
        step(outcome === 'next' ? 1 : -1);
        // The new cover settles in from the side it was previewed on.
        const el = coverEl();
        el.style.transform = `translateX(${outcome === 'next' ? 44 : -44}px)`;
        requestAnimationFrame(() => {
          el.classList.add('np-cover-settle');
          el.style.transform = '';
          setTimeout(() => el.classList.remove('np-cover-settle'), 260);
        });
      } else if (outcome === 'minimise') {
        suppressClick();
        reset(false);
        openFull(false);
      } else {
        reset(true); // short drag: snap back
      }
    };
    const cancel = () => { if (drag) { drag = null; reset(true); } };
    wrap.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      const t = e.changedTouches[0];
      begin(t.clientX, t.clientY);
    }, { passive: true });
    wrap.addEventListener('touchmove', (e) => {
      e.stopPropagation();
      const t = e.changedTouches[0];
      if (move(t.clientX, t.clientY)) e.preventDefault();
    }, { passive: false });
    wrap.addEventListener('touchend', (e) => {
      e.stopPropagation();
      end();
    }, { passive: true });
    wrap.addEventListener('touchcancel', (e) => {
      e.stopPropagation();
      cancel();
    }, { passive: true });
    // Mouse drag on desktop follows the same rules.
    wrap.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      e.preventDefault();
      wrap.setPointerCapture(e.pointerId);
      begin(e.clientX, e.clientY);
    });
    wrap.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && drag) move(e.clientX, e.clientY);
    });
    wrap.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'mouse' && drag) end();
    });
    wrap.addEventListener('pointercancel', cancel);
  }
  // Now Playing history (3.2.3). Opening pushes one same-URL entry, so
  // browser/Android back closes the player (sheet first, then player)
  // instead of navigating the route behind it while the player stayed
  // stuck on screen - the tablet hand-test fault. Playback continues and
  // the mini bar is already there underneath. A programmatic close
  // (chevron, swipe down, go to artist/album) hides at once and consumes
  // the pushed entry with history.back(); navigation that must follow
  // the close waits for that popstate (closeFullThen), so the queued
  // traversal can never undo the new route.
  let npPushed = false;
  let npClosing = false;
  let afterNpClose = null;
  function hideFull() {
    player.fullOpen = false;
    if (np) np.hidden = true;
    document.body.classList.remove('np-open');
  }
  function onNpPopState() {
    if (npClosing) {
      npClosing = false;
      const fn = afterNpClose; afterNpClose = null;
      if (fn) fn();
      return;
    }
    const action = npBackAction({ fullOpen: player.fullOpen, sheet: player.sheet });
    if (action === 'close-sheet') {
      closeSheet();
      try { history.pushState({ grabbitNp: true }, '', location.href); npPushed = true; }
      catch { npPushed = false; }
    } else if (action === 'close-player') {
      npPushed = false;
      hideFull();
    }
  }
  function openFull(open) {
    mountBar();
    const want = !!(open && current());
    if (want === player.fullOpen) { if (want) paint(); return; }
    if (want) {
      player.fullOpen = true;
      np.hidden = false;
      document.body.classList.add('np-open');
      try { history.pushState({ grabbitNp: true }, '', location.href); npPushed = true; }
      catch { npPushed = false; }
      paint();
      if (current() && current().kind === 'music' && !data) {
        loadData().then(() => paintSideQueue()).catch(() => {});
      }
    } else {
      hideFull();
      if (npPushed) {
        npPushed = false;
        npClosing = true;
        history.back();
      } else if (afterNpClose) {
        const fn = afterNpClose; afterNpClose = null; fn();
      }
    }
  }
  function closeFullThen(fn) {
    if (player.fullOpen && npPushed) { afterNpClose = fn; openFull(false); }
    else { openFull(false); if (fn) fn(); }
  }

  // --- Bottom sheet (menu / playlist picker / queue / sleep / overflow) ---
  let sheetState = {};
  function mountSheet() {
    if (sheetWrap) return sheetWrap;
    sheetWrap = shieldTouch(h('div', { class: 'audio-sheet-wrap', hidden: true },
      h('div', { class: 'audio-sheet-backdrop', onclick: () => closeSheet() }),
      h('div', {
        class: 'audio-sheet', role: 'dialog', 'aria-modal': 'true',
        onclick: (e) => e.stopPropagation(),
      })));
    document.body.append(sheetWrap);
    return sheetWrap;
  }
  function openSheet(kind, state = {}) {
    mountBar();
    player.sheet = kind;
    sheetState = state;
    // Paint the full, opaque sheet BEFORE unhiding it, so the first frame
    // shown is the finished sheet — no empty/translucent frame with the
    // cover flashing through as it pops up (3.2.1 hand-test fault).
    paintSheet();
    sheetWrap.hidden = false;
    document.body.classList.add('audio-sheet-open');
  }
  function closeSheet() {
    player.sheet = null;
    if (sheetWrap) sheetWrap.hidden = true;
    document.body.classList.remove('audio-sheet-open');
  }
  const sheetBox = () => sheetWrap.querySelector('.audio-sheet');
  const sheetHead = (title, sub) => h('div', { class: 'audio-sheet-head' },
    h('div', null, h('div', { class: 'audio-sheet-title' }, title),
      sub ? h('div', { class: 'audio-sub' }, sub) : null),
    btn(icon('close', 21), 'Close', () => closeSheet()));
  function paintSheet() {
    if (!player.sheet || !sheetWrap) return;
    const box = sheetBox();
    if (player.sheet === 'menu') box.replaceChildren(...menuSheet(sheetState.item, sheetState.context || {}));
    else if (player.sheet === 'playlist') box.replaceChildren(...playlistSheet(sheetState.item));
    else if (player.sheet === 'queue') box.replaceChildren(...queueSheet());
    else if (player.sheet === 'sleep') box.replaceChildren(...sleepSheet());
    else if (player.sheet === 'overflow') box.replaceChildren(...overflowSheet());
  }

  const MENU_LABELS = {
    play: ['play', 'Play'], 'play-next': ['next', 'Play next'],
    'add-queue': ['listPlus', 'Add to queue'],
    'save-playlist': ['plus', 'Save to playlist'], like: ['heart', 'Like'],
    'start-mix': ['sparkles', 'Start mix'], share: ['share', 'Share'],
    download: ['download', 'Download'], 'go-artist': ['user', 'Go to artist'],
    'go-album': ['disc', 'Go to album'], 'go-book': ['book', 'Go to book'],
    'remove-playlist': ['minus', 'Remove from this playlist'],
    bookmark: ['bookmark', 'Bookmark position'], sleep: ['moon', 'Sleep timer'],
    'dismiss-queue': ['close', 'Dismiss queue'],
  };
  function menuSheet(item, context) {
    if (!item) return [sheetHead('Nothing selected')];
    const liked = !!(data && data.state[item.id] && data.state[item.id].liked);
    const rows = menuActionsFor(item, context).map((action) => {
      const [iconName, label] = action === 'like'
        ? [liked ? 'heartFill' : 'heart', liked ? 'Liked — tap to unlike' : 'Like']
        : MENU_LABELS[action];
      return h('button', {
        class: 'audio-sheet-row', type: 'button',
        onclick: () => runMenuAction(action, item, context),
      }, iconLabel(iconName, label, 20));
    });
    return [
      h('div', { class: 'audio-sheet-track' },
        item.cover ? h('img', { class: 'audio-cover audio-row-cover', src: item.cover, alt: '' })
          : h('span', { class: 'audio-cover audio-row-cover audio-cover-empty' },
            icon(item.kind === 'book' ? 'book' : 'music', 22)),
        h('div', { class: 'audio-meta' },
          h('div', { class: 'audio-title' }, item.title),
          h('div', { class: 'audio-sub' }, item.sub || '')),
        btn(icon('close', 21), 'Close', () => closeSheet())),
      h('div', { class: 'audio-sheet-list' }, rows),
    ];
  }
  function runMenuAction(action, item, context = {}) {
    if (action === 'play') { closeSheet(); playQueue([item]); }
    else if (action === 'play-next' || action === 'add-queue') { queueAction(action, item); closeSheet(); }
    else if (action === 'save-playlist') openSheet('playlist', { item });
    else if (action === 'like') { toggleLike(item); paintSheet(); }
    else if (action === 'start-mix') { closeSheet(); startMix(item); }
    else if (action === 'share') { closeSheet(); shareItem(item); }
    else if (action === 'download') { closeSheet(); downloadItem(item); }
    else if (action === 'go-artist') { closeSheet(); goArtist(item); }
    else if (action === 'go-album') { closeSheet(); goAlbum(item); }
    else if (action === 'go-book') { closeSheet(); closeFullThen(() => { location.hash = deepLinkFor(item); }); }
    else if (action === 'bookmark') { closeSheet(); addBookmark(); }
    else if (action === 'sleep') openSheet('sleep');
    else if (action === 'dismiss-queue') { closeSheet(); stop(); toast('Queue dismissed'); }
    else if (action === 'remove-playlist' && context.playlistId) {
      playlistApi({ action: 'remove', id: context.playlistId, trackId: item.id })
        .then(() => { closeSheet(); toast('Removed from playlist'); if (context.rerender) context.rerender(); });
    }
  }
  function playlistSheet(item) {
    if (!item) return [sheetHead('Save to playlist')];
    const playlists = (data && data.playlists) || [];
    const rows = playlists.map((p) => {
      const inside = p.trackIds.includes(item.id);
      return h('button', {
        class: 'audio-sheet-row', type: 'button',
        onclick: async () => {
          const d = await playlistApi({
            action: inside ? 'remove' : 'add', id: p.id, trackId: item.id,
          });
          if (d) { toast(inside ? `Removed from ${p.name}` : `Saved to ${p.name}`); paintSheet(); }
          else toast('Could not update playlist');
        },
      }, h('span', { class: 'audio-sheet-row-label' },
        inside ? icon('check', 18) : h('span', { class: 'audio-icon-spacer' }),
        h('span', null, p.name)),
      h('span', { class: 'audio-sub' }, `${p.trackIds.length} songs`));
    });
    const nameInput = h('input', {
      class: 'field audio-sheet-input', type: 'text', placeholder: 'New playlist name',
      'aria-label': 'New playlist name', maxlength: '80',
    });
    const create = h('button', {
      class: 'btn small', type: 'button',
      onclick: async () => {
        const name = nameInput.value.trim();
        if (!name) { nameInput.focus(); return; }
        const d = await playlistApi({ action: 'create', name, trackIds: [item.id] });
        if (d) { toast(`Saved to ${name}`); paintSheet(); }
        else toast('Could not create playlist');
      },
    }, 'Create and save');
    return [
      sheetHead('Save to playlist', item.title),
      h('div', { class: 'audio-sheet-list' },
        rows.length ? rows : h('p', { class: 'empty' }, 'No playlists yet — create the first one below.')),
      h('div', { class: 'audio-sheet-form' }, nameInput, create),
    ];
  }
  function queueSheet() {
    const item = current();
    const isBook = item && item.kind === 'book';
    const head = sheetHead(isBook ? 'Chapters' : 'Queue',
      player.queue.length ? `${player.queue.length} ${isBook ? 'chapters' : 'songs'}` : 'Nothing queued');
    const autoplayToggle = h('label', { class: 'audio-toggle' },
      h('input', {
        type: 'checkbox', checked: prefs.autoplay || null,
        onchange: (e) => { prefs.autoplay = e.currentTarget.checked; prefs.save(); },
      }), ' Autoplay mix when the queue ends');
    const nameInput = h('input', {
      class: 'field audio-sheet-input', type: 'text', placeholder: 'Playlist name for this queue',
      'aria-label': 'Playlist name for this queue', maxlength: '80',
    });
    const tools = h('div', { class: 'audio-sheet-tools' },
      isBook ? null : autoplayToggle,
      h('button', {
        class: 'btn small ghost', type: 'button', disabled: player.queue.length <= 1 || null,
        onclick: () => {
          const r = clearQueueKeepingCurrent(player.queue, player.index);
          player.queue = r.queue; player.index = r.index; player.order = null;
          paint(); refreshQueueViews(); toast('Queue cleared');
        },
      }, 'Clear queue'));
    const saveRow = isBook ? null : h('div', { class: 'audio-sheet-form' }, nameInput,
      h('button', {
        class: 'btn small', type: 'button', disabled: !player.queue.length || null,
        onclick: async () => {
          const name = nameInput.value.trim() || 'Saved queue';
          const ids = player.queue.filter((q) => q.kind === 'music').map((q) => q.id);
          const d = await playlistApi({ action: 'create', name, trackIds: ids });
          if (d) { toast(`Queue saved as ${name}`); paintSheet(); }
          else toast('Could not save queue');
        },
      }, 'Save queue as playlist'));
    const rows = player.queue.map((q, i) => queueRow(q, i));
    return [head, tools, saveRow,
      h('div', { class: 'audio-sheet-list audio-queue-list' },
        rows.length ? rows : h('p', { class: 'empty' }, 'The queue is empty.'))];
  }
  function queueRow(q, i) {
    const isCurrent = i === player.index;
    const row = h('div', {
      class: `audio-queue-row${isCurrent ? ' current' : ''}`, 'data-index': String(i),
    },
    h('button', {
      class: 'audio-drag', type: 'button', title: 'Drag to reorder', 'aria-label': 'Drag to reorder',
    }, icon('grip', 20)),
    q.cover ? h('img', { class: 'audio-cover audio-row-cover', src: q.cover, alt: '', loading: 'lazy' })
      : h('span', { class: 'audio-cover audio-row-cover audio-cover-empty' },
        icon(q.kind === 'book' ? 'book' : 'music', 22)),
    h('button', {
      class: 'audio-row-main', type: 'button',
      onclick: () => { if (!clickSuppressed()) { playAt(i); refreshQueueViews(); } },
    }, h('span', { class: 'audio-row-title' }, q.title),
    h('span', { class: 'audio-sub' }, q.sub || '')),
    isCurrent ? eqBars() : null,
    q.duration ? h('span', { class: 'audio-sub' }, fmtTime(q.duration)) : null,
    btn(icon('close', 19), 'Remove from queue', () => removeQueueAt(i)));
    attachQueueDrag(row, i);
    attachRowSwipeRemove(row, i);
    return row;
  }
  const eqBars = () => h('span', { class: 'audio-eq', 'aria-label': 'Now playing' },
    h('span'), h('span'), h('span'), h('span'));
  // Wide-layout Up next panel (3.2.3): the same queue rows as the sheet
  // (current highlighted, drag handle, click to play, remove), plus mix
  // mode chips filtering honest library suggestions below. Books show
  // chapters and no mix chips. Portrait hides the panel in CSS and keeps
  // the queue sheet; both views refresh together.
  function paintSideQueue() {
    if (!npEls.sideList) return;
    const item = current();
    const scrollTop = npEls.sideScroll ? npEls.sideScroll.scrollTop : 0;
    if (!item) {
      npEls.sideList.replaceChildren();
      npEls.suggestTitle.textContent = '';
      npEls.suggestList.replaceChildren();
      return;
    }
    const isBook = item.kind === 'book';
    npEls.sideTitle.textContent = isBook ? 'Chapters' : 'Up next';
    npEls.sideSub.textContent = `${player.queue.length} ${isBook ? 'chapters' : 'songs'}`;
    npEls.mixChips.hidden = isBook;
    npEls.mixChips.querySelectorAll('.np-mix-chip').forEach((chip) => {
      const on = chip.dataset.mixMode === player.mixMode;
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', String(on));
    });
    npEls.sideList.replaceChildren(...(player.queue.length
      ? player.queue.map((q, i) => queueRow(q, i))
      : [h('p', { class: 'empty' }, 'The queue is empty.')]));
    if (isBook || !data) {
      npEls.suggestTitle.textContent = '';
      npEls.suggestList.replaceChildren();
    } else {
      const mode = MIX_MODES.find((m) => m.id === player.mixMode) || MIX_MODES[0];
      const suggestions = upNextSuggestions(item, data.tracks, {
        mode: player.mixMode, state: data.state,
        excludeIds: player.queue.map((q) => q.id), limit: 8,
      });
      npEls.suggestTitle.textContent = suggestions.length
        ? `${mode.label} suggestions - tap to add to queue`
        : `No ${mode.label.toLowerCase()} suggestions in this library yet`;
      npEls.suggestList.replaceChildren(...suggestions.map((t) => {
        const q = trackItem(t);
        return h('button', {
          class: 'audio-queue-row np-suggest-row', type: 'button',
          title: 'Add to queue', 'aria-label': `Add ${q.title} to queue`,
          onclick: () => queueAction('add-queue', q),
        },
        q.cover ? h('img', { class: 'audio-cover audio-row-cover', src: q.cover, alt: '', loading: 'lazy' })
          : h('span', { class: 'audio-cover audio-row-cover audio-cover-empty' }, icon('music', 22)),
        h('span', { class: 'audio-row-main' },
          h('span', { class: 'audio-row-title' }, q.title),
          h('span', { class: 'audio-sub' }, q.sub || '')),
        icon('plus', 19));
      }));
    }
    if (npEls.sideScroll) npEls.sideScroll.scrollTop = scrollTop;
  }
  function refreshQueueViews() {
    if (player.sheet === 'queue') paintSheet();
    paintSideQueue();
  }
  function removeQueueAt(i) {
    const wasCurrent = i === player.index;
    const r = removeFromQueue(player.queue, player.index, i);
    player.queue = r.queue; player.index = r.index;
    player.order = player.shuffle ? shuffledOrder(player.queue.length, player.index) : null;
    if (!player.queue.length) { stop(); closeSheet(); return; }
    if (wasCurrent) playAt(player.index);
    else { paint(); refreshQueueViews(); }
  }
  // Pointer drag on the handle: live-shift rows, commit on release.
  function attachQueueDrag(row, from) {
    const handle = row.querySelector('.audio-drag');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const list = row.parentElement;
      const rows = [...list.children];
      const height = row.offsetHeight || 56;
      const startY = e.clientY;
      row.classList.add('dragging');
      const move = (ev) => {
        const dy = ev.clientY - startY;
        row.style.transform = `translateY(${dy}px)`;
        row.dataset.target = String(Math.max(0, Math.min(rows.length - 1,
          from + Math.round(dy / height))));
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        row.classList.remove('dragging');
        row.style.transform = '';
        const to = Number(row.dataset.target || from);
        if (to !== from) {
          const r = moveInQueue(player.queue, player.index, from, to);
          player.queue = r.queue; player.index = r.index;
          player.order = player.shuffle ? shuffledOrder(player.queue.length, player.index) : null;
          paint();
        }
        refreshQueueViews();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  }
  // Queue swipe-remove: a clear leftward, horizontally dominant drag on the
  // row body only — never from the drag handle or the remove button, never
  // on a vertical scroll, and it suppresses the row click that follows.
  function attachRowSwipeRemove(row, i) {
    let start = null;
    row.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      if (e.target.closest && e.target.closest('.audio-drag, .audio-btn')) {
        start = null;
        return;
      }
      const t = e.changedTouches[0];
      start = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    row.addEventListener('touchend', (e) => {
      e.stopPropagation();
      if (!start) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - start.x; const dy = t.clientY - start.y;
      start = null;
      if (dx < -72 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        suppressClick();
        removeQueueAt(i);
      }
    }, { passive: true });
    row.addEventListener('touchcancel', () => { start = null; }, { passive: true });
  }
  function sleepSheet() {
    const remaining = player.sleepAt ? Math.max(0, Math.round((player.sleepAt - Date.now()) / 60000)) : 0;
    const rows = SLEEP_OPTIONS.map((mins) => h('button', {
      class: 'audio-sheet-row', type: 'button',
      onclick: () => {
        player.sleepAt = mins ? Date.now() + mins * 60000 : 0;
        player.sleepEndOfTrack = false;
        toast(mins ? `Sleep timer: ${mins} min` : 'Sleep timer off');
        closeSheet();
      },
    }, mins === 0 ? 'Off' : `${mins} minutes`));
    rows.push(h('button', {
      class: 'audio-sheet-row', type: 'button',
      onclick: () => {
        player.sleepAt = 0; player.sleepEndOfTrack = true;
        toast('Sleep timer: end of this track'); closeSheet();
      },
    }, 'End of this track'));
    return [sheetHead('Sleep timer',
      player.sleepEndOfTrack ? 'Stops at the end of this track'
        : remaining ? `Stops in about ${remaining} min` : 'Playback keeps going'),
    h('div', { class: 'audio-sheet-list' }, rows)];
  }
  function overflowSheet() {
    const volume = h('input', {
      class: 'audio-volume-wide', type: 'range', min: '0', max: '100',
      value: String(Math.round(prefs.volume * 100)), 'aria-label': 'Volume',
    });
    volume.addEventListener('input', () => {
      prefs.volume = volume.value / 100;
      player.audio.volume = prefs.volume;
      prefs.save();
    });
    const speed = h('select', { class: 'audio-speed', 'aria-label': 'Playback speed' },
      [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((s) =>
        h('option', { value: String(s), selected: s === prefs.speed || null }, `${s}×`)));
    speed.addEventListener('change', () => {
      prefs.speed = Number(speed.value);
      player.audio.playbackRate = prefs.speed;
      prefs.save();
    });
    return [sheetHead('Player settings'),
      h('div', { class: 'audio-sheet-list' },
        h('label', { class: 'audio-setting' },
          h('span', { class: 'audio-sheet-row-label' }, iconLabel('volume', 'Volume', 19)), volume),
        h('label', { class: 'audio-setting' },
          h('span', { class: 'audio-sheet-row-label' }, iconLabel('sliders', 'Speed', 19)), speed),
        h('button', {
          class: 'audio-sheet-row', type: 'button', onclick: () => openSheet('sleep'),
        }, iconLabel('moon', 'Sleep timer', 20)),
        h('button', {
          class: 'audio-sheet-row', type: 'button', onclick: () => openSheet('queue'),
        }, iconLabel('queue', 'Queue', 20)))];
  }

  // --- Actions ---------------------------------------------------------------
  function queueAction(action, item) {
    mountBar();
    if (!player.queue.length) { playQueue([item]); return; }
    const r = action === 'play-next'
      ? playNextInQueue(player.queue, player.index, item)
      : addToQueueEnd(player.queue, player.index, item);
    if (!r.ok) { toast('That does not belong in this queue'); return; }
    player.queue = r.queue; player.index = r.index;
    player.order = player.shuffle ? shuffledOrder(player.queue.length, player.index) : null;
    toast(r.noop ? 'Already in the queue'
      : action === 'play-next' ? 'Playing next' : 'Added to queue');
    paint();
    refreshQueueViews();
  }
  async function startMix(item) {
    if (!item || item.kind !== 'music') return;
    await loadData().catch(() => null);
    const libTracks = (data ? data.tracks : []).filter((t) => t.lib === (item.lib || 'main'));
    const seed = trackById(item.id) || item;
    const mix = buildMix(seed, libTracks, { limit: 24, state: data ? data.state : {} });
    if (!mix.length) { toast('Not enough similar songs for a mix yet'); return; }
    playQueue([trackItem(seed), ...mix.map(trackItem)], 0);
    openFull(true);
    toast('Mix started');
  }
  function goArtist(item) {
    if (!item || !(item.artists || []).length) return;
    closeFullThen(() => {
      location.hash = `#/music/artist/${encodeURIComponent(item.artists[0])}${item.lib === 'kids' ? '?lib=kids' : ''}`;
    });
  }
  function goAlbum(item) {
    if (!item || !item.album) return;
    const artist = (item.artists || [])[0] || 'Unknown artist';
    closeFullThen(() => {
      location.hash = `#/music/album/${encodeURIComponent(artist)}/${encodeURIComponent(item.album)}${item.lib === 'kids' ? '?lib=kids' : ''}`;
    });
  }
  async function shareItem(item) {
    const url = `${location.origin}${location.pathname}${deepLinkFor(item)}`;
    const payload = { title: item.title, text: `${item.title} — ${item.sub || 'Grabbit'}`, url };
    if (navigator.share) {
      try { await navigator.share(payload); return; } catch { /* fall through to copy */ }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch { toast(url); }
  }
  function downloadItem(item) {
    const a = h('a', {
      href: item.src,
      download: `${String(item.title || 'track').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'track'}`,
    });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // --- Painting ---------------------------------------------------------------
  function paint() {
    if (!bar) return;
    const item = current();
    bar.hidden = !item;
    document.body.classList.toggle('has-audio-bar', !!item);
    if (!item) { openFull(false); closeSheet(); return; }
    const marquee = els.title.firstChild;
    marquee.textContent = item.title;
    els.sub.textContent = item.sub || '';
    if (item.cover) { els.cover.src = item.cover; els.cover.hidden = false; els.coverEmpty.hidden = true; }
    else { els.cover.hidden = true; els.coverEmpty.hidden = false; }
    setIcon(els.play, player.audio.paused ? 'play' : 'pause', 22);
    els.play.title = player.audio.paused ? 'Play (space)' : 'Pause (space)';
    els.play.setAttribute('aria-label', els.play.title);
    // Marquee only when the title actually overflows the mini bar.
    requestAnimationFrame(() => {
      const overflow = marquee.scrollWidth > els.title.clientWidth + 4;
      els.title.classList.toggle('marquee-on', overflow);
      if (overflow) marquee.style.setProperty('--marquee-shift', `${els.title.clientWidth - marquee.scrollWidth - 24}px`);
    });
    paintFull(item);
    paintProgress();
    paintSideQueue();
    if (player.sheet === 'queue') paintSheet();
    paintRowStates();
  }
  function paintFull(item) {
    if (!np) return;
    const isBook = item.kind === 'book';
    np.classList.toggle('is-book', isBook);
    if (document.activeElement !== npEls.volume) {
      npEls.volume.value = String(Math.round(prefs.volume * 100));
    }
    npEls.kind.textContent = isBook ? 'Audiobook' : 'Now playing';
    npEls.title.textContent = item.title;
    npEls.sub.textContent = item.sub || '';
    if (item.cover) {
      npEls.cover.src = item.cover; npEls.cover.hidden = false; npEls.coverEmpty.hidden = true;
      npEls.backdrop.src = item.cover; npEls.backdrop.hidden = false;
    } else {
      npEls.cover.hidden = true; npEls.coverEmpty.hidden = false; npEls.backdrop.hidden = true;
      npEls.coverEmpty.replaceChildren(icon(isBook ? 'book' : 'music', 72));
    }
    setIcon(npEls.play, player.audio.paused ? 'play' : 'pause', 34);
    npEls.play.title = player.audio.paused ? 'Play (space)' : 'Pause (space)';
    npEls.play.setAttribute('aria-label', npEls.play.title);
    npEls.shuffle.classList.toggle('on', player.shuffle);
    npEls.shuffle.setAttribute('aria-pressed', String(player.shuffle));
    npEls.shuffle.hidden = isBook;
    npEls.repeat.classList.toggle('on', player.repeat !== 'off');
    setIcon(npEls.repeat, player.repeat === 'one' ? 'repeatOne' : 'repeat', 23);
    npEls.repeat.title = `Repeat: ${player.repeat}`;
    npEls.repeat.setAttribute('aria-label', npEls.repeat.title);
    npEls.repeat.setAttribute('aria-pressed', String(player.repeat !== 'off'));
    npEls.repeat.hidden = isBook;
    npEls.back30.hidden = !isBook;
    npEls.fwd30.hidden = !isBook;
    npEls.bookmark.hidden = !isBook;
    const st = data && data.state[item.id];
    const liked = !!(st && st.liked);
    setIcon(npEls.like, liked ? 'heartFill' : 'heart', 27);
    npEls.like.classList.toggle('on', liked);
    npEls.like.setAttribute('aria-pressed', String(liked));
    npEls.like.title = liked ? 'Liked — tap to unlike' : 'Like';
    npEls.like.setAttribute('aria-label', npEls.like.title);
    npEls.like.hidden = isBook;
    const chips = npEls.chips;
    npEls.likeChip.replaceChildren(...iconLabel(
      liked ? 'heartFill' : 'heart', liked ? 'Liked' : 'Like', 16));
    npEls.likeChip.classList.toggle('on', liked);
    npEls.likeChip.setAttribute('aria-pressed', String(liked));
    chips.querySelector('.np-chip-artist').hidden = isBook || !(item.artists || []).length;
    chips.querySelector('.np-chip-album').hidden = isBook || !item.album;
    chips.hidden = isBook;
    const hasLyrics = !isBook && !!item.lyrics;
    npEls.lyricsBtn.hidden = !hasLyrics;
    npEls.lyrics.textContent = hasLyrics ? item.lyrics : '';
    if (!hasLyrics) npEls.lyrics.hidden = true;
  }
  function paintProgress() {
    if (!bar) return;
    const a = player.audio;
    const dur = Number.isFinite(a.duration) ? a.duration : 0;
    const frac = dur ? Math.min(1, a.currentTime / dur) : 0;
    els.progressLine.firstChild.style.width = `${frac * 100}%`;
    if (np) {
      npEls.elapsed.textContent = fmtTime(a.currentTime);
      npEls.remaining.textContent = dur ? `-${fmtTime(Math.max(0, dur - a.currentTime))}` : '-0:00';
      if (document.activeElement !== npEls.seek) {
        npEls.seek.value = dur ? String(Math.round(frac * 1000)) : '0';
      }
      npEls.seek.style.setProperty('--seek-fill', `${frac * 100}%`);
      npEls.buffered.firstChild.style.width = `${bufferedFraction(a.buffered, dur) * 100}%`;
    }
  }
  // Rows anywhere in the hub reflect the playing track without a rerender.
  function paintRowStates() {
    const item = current();
    document.querySelectorAll('.audio-row[data-track-id]').forEach((row) => {
      const isCurrent = !!item && row.dataset.trackId === item.id;
      row.classList.toggle('playing', isCurrent);
      const eq = row.querySelector('.audio-eq');
      if (eq) eq.hidden = !isCurrent || player.audio.paused;
    });
  }
  function savePosition(force) {
    const item = current();
    if (!item) return;
    const now = Date.now();
    if (!force && now - player.lastSave < 10000) return;
    player.lastSave = now;
    const a = player.audio;
    postState(item.id, {
      position: a.ended ? null : Math.floor(a.currentTime),
      duration: Number.isFinite(a.duration) ? Math.round(a.duration) : undefined,
      finished: a.ended ? true : undefined,
    });
  }
  function checkSleep() {
    if (player.sleepAt && Date.now() >= player.sleepAt) {
      player.sleepAt = 0;
      player.audio.pause();
      toast('Sleep timer: playback stopped');
    }
  }
  function mediaSession(item) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title, artist: item.sub || 'Grabbit',
        album: item.album || (item.kind === 'book' ? 'Audiobook' : 'Music'),
        artwork: item.cover ? [{ src: item.cover }] : [],
      });
      navigator.mediaSession.setActionHandler('play', () => player.audio.play());
      navigator.mediaSession.setActionHandler('pause', () => player.audio.pause());
      navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
      navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-30));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(30));
    } catch { /* lockscreen controls are best-effort */ }
  }
  function playAt(index, { resume = true } = {}) {
    const item = player.queue[index];
    if (!item) return;
    mountBar();
    savePosition(true);
    player.index = index;
    const a = player.audio;
    a.src = item.src;
    a.playbackRate = prefs.speed || 1;
    a.volume = prefs.volume;
    const st = data && data.state[item.id];
    if (resume && st && st.position && !st.finished) {
      a.addEventListener('loadedmetadata', function once() {
        a.removeEventListener('loadedmetadata', once);
        if (current() === item && st.position < a.duration - 5) a.currentTime = st.position;
      });
    }
    postState(item.id, { played: true });
    mediaSession(item);
    paint();
    a.play().catch(() => paint());
  }
  function playQueue(items, start = 0, { shuffle = false } = {}) {
    if (!items.length) return;
    player.queue = items.slice();
    player.shuffle = shuffle;
    player.order = shuffle ? shuffledOrder(items.length, start) : null;
    playAt(start);
  }
  function toggle() {
    if (!current()) return;
    if (player.audio.paused) player.audio.play().catch(() => {});
    else player.audio.pause();
  }
  function seekBy(sec) {
    const a = player.audio;
    if (Number.isFinite(a.duration)) a.currentTime = Math.min(a.duration, Math.max(0, a.currentTime + sec));
  }
  function step(dir, manual = true) {
    if (dir < 0 && player.audio.currentTime > 5) { player.audio.currentTime = 0; return; }
    let next = dir > 0
      ? nextIndex(player.queue, player.index, { repeat: player.repeat, shuffle: player.shuffle, order: player.order, manual })
      : prevIndex(player.queue, player.index, { shuffle: player.shuffle, order: player.order });
    if (next < 0 && dir > 0 && !manual && prefs.autoplay && current() && current().kind === 'music' && data) {
      const more = mixContinuation(player.queue,
        data.tracks.filter((t) => t.lib === (current().lib || 'main')),
        { state: data.state });
      if (more.length) {
        player.queue = [...player.queue, ...more];
        next = player.index + 1;
        toast('Autoplay mix continues');
      }
    }
    if (next < 0) { player.audio.pause(); paint(); return; }
    playAt(next);
  }
  function setShuffle(on) {
    player.shuffle = on;
    player.order = on ? shuffledOrder(player.queue.length, player.index) : null;
    paint();
  }
  function cycleRepeat() {
    player.repeat = player.repeat === 'off' ? 'all' : player.repeat === 'all' ? 'one' : 'off';
    paint();
  }
  function toggleLike(item) {
    if (!item) return;
    const st = data && data.state[item.id];
    postState(item.id, { liked: !(st && st.liked) }).then(() => { paint(); });
  }
  function addBookmark() {
    const item = current();
    if (!item || item.kind !== 'book') return;
    const at = Math.floor(player.audio.currentTime);
    postState(item.id, { bookmark: { at, label: '' } })
      .then(() => toast(`Bookmarked at ${fmtTime(at)}`));
  }
  function stop() {
    savePosition(true);
    player.audio.pause();
    player.audio.removeAttribute('src');
    player.queue = []; player.index = -1; player.order = null;
    paint();
  }

  // --- Section pages --------------------------------------------------------
  const tabs = (base, currentTab, list) => h('div', { class: 'toolbar audio-tabs', role: 'navigation' },
    list.map(([id, label]) => h('a', {
      class: `btn small ${id === currentTab ? '' : 'ghost'}`,
      href: id ? `#/${base}/${id}` : `#/${base}`,
      'aria-current': id === currentTab ? 'page' : null,
    }, label)));
  const playButtons = (items) => h('span', { class: 'audio-play-btns' },
    h('button', {
      class: 'btn small', type: 'button', disabled: !items.length || null,
      onclick: () => playQueue(items),
    }, iconLabel('play', 'Play all', 15)),
    h('button', {
      class: 'btn small ghost', type: 'button', disabled: !items.length || null,
      onclick: () => playQueue(items, Math.floor(Math.random() * items.length), { shuffle: true }),
    }, iconLabel('shuffle', 'Shuffle', 15)));
  const coverImg = (src, cls, kind = 'music') => (src
    ? h('img', { class: cls, src, alt: '', loading: 'lazy', onerror: (e) => e.currentTarget.remove() })
    : h('span', { class: `${cls} audio-cover-empty` },
      icon(kind === 'book' ? 'book' : 'music', cls.includes('big') ? 56 : 24)));

  function trackRow(t, list, context = {}) {
    const st = (data.state || {})[t.id] || {};
    const item = trackItem(t);
    const isCurrent = current() && current().id === t.id;
    const row = h('div', {
      class: `audio-row${isCurrent ? ' playing' : ''}`, 'data-track-id': t.id,
    },
    coverImg(t.cover, 'audio-cover audio-row-cover'),
    h('button', {
      class: 'audio-row-main', type: 'button',
      onclick: () => {
        if (clickSuppressed()) return;
        if (isCurrent) { openFull(true); return; }
        playQueue(list.map(trackItem), list.indexOf(t));
      },
    }, h('span', { class: 'audio-row-title' }, t.title),
    h('span', { class: 'audio-sub' }, trackSub(t))),
    h('span', { class: 'audio-eq', hidden: !(isCurrent && !player.audio.paused) || null },
      h('span'), h('span'), h('span'), h('span')),
    t.duration ? h('span', { class: 'audio-sub' }, fmtTime(t.duration)) : null,
    h('button', {
      class: `audio-btn ${st.liked ? 'on' : ''}`, type: 'button', title: 'Like',
      'aria-label': 'Like', 'aria-pressed': String(!!st.liked),
      onclick: (e) => postState(t.id, { liked: !st.liked }).then(() => {
        const liked = data.state[t.id] && data.state[t.id].liked;
        setIcon(e.currentTarget, liked ? 'heartFill' : 'heart', 21);
        e.currentTarget.classList.toggle('on', !!liked);
        e.currentTarget.setAttribute('aria-pressed', String(!!liked));
      }),
    }, icon(st.liked ? 'heartFill' : 'heart', 21)),
    h('button', {
      class: 'audio-btn', type: 'button', title: 'More actions', 'aria-label': 'More actions',
      onclick: () => openSheet('menu', {
        item,
        context: {
          inPlaylist: !!context.playlistId, playlistId: context.playlistId,
          rerender: context.rerender, hasQueue: player.queue.length > 0,
        },
      }),
    }, icon('more', 22)));
    attachLongPress(row, () => openSheet('menu', {
      item,
      context: {
        inPlaylist: !!context.playlistId, playlistId: context.playlistId,
        rerender: context.rerender, hasQueue: player.queue.length > 0,
      },
    }));
    return row;
  }
  function attachLongPress(el, fn) {
    let timer = 0; let start = null;
    el.addEventListener('pointerdown', (e) => {
      start = { x: e.clientX, y: e.clientY };
      timer = setTimeout(() => { timer = 0; suppressClick(); fn(); }, 520);
    });
    const cancel = () => { clearTimeout(timer); timer = 0; };
    el.addEventListener('pointermove', (e) => {
      if (start && (Math.abs(e.clientX - start.x) > 12 || Math.abs(e.clientY - start.y) > 12)) cancel();
    });
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('pointerleave', cancel);
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); suppressClick(); fn(); });
  }
  const card = (href, cover, title, sub) => h('a', { class: 'tile audio-card', href },
    coverImg(cover, 'audio-cover audio-card-cover'),
    h('span', { class: 'cap' }, h('span', { class: 'film-cap-title' }, title),
      h('span', { class: 'film-cap-sub' }, sub)));
  const searchBox = (base, q) => h('form', {
    class: 'audio-search',
    onsubmit: (e) => {
      e.preventDefault();
      const v = e.currentTarget.querySelector('input').value.trim();
      location.hash = `#/${base}/search${v ? `?q=${encodeURIComponent(v)}` : ''}`;
    },
  }, h('input', { class: 'field', type: 'search', placeholder: 'Search…', value: q || '', 'aria-label': 'Search audio' }),
  h('button', { class: 'btn small', type: 'submit' }, 'Search'));

  function loadingView(title) {
    return [h('h1', null, title), h('p', { class: 'empty' }, 'Loading …')];
  }
  function withData(title, rerender, build) {
    if (!data) {
      loadData().then(rerender).catch(() => {});
      return loadingView(title);
    }
    return build(data);
  }

  // Music: #/music[/songs|artists|artist/<name>|albums|album/<artist>/<name>|
  // playlists|playlist/<id>|track/<id>|search|log]
  function viewMusic(route, rerender, logView) {
    const sub = route.sub || [];
    const tab = sub[0] || '';
    if (tab === 'log') return logView();
    return withData('Music', rerender, (d) => {
      const lib = route.params.get('lib') === 'kids' ? 'kids' : 'main';
      const tracks = d.tracks.filter((t) => t.lib === lib);
      const libQ = lib === 'kids' ? '?lib=kids' : '';
      const head = [
        h('h1', null, 'Music'),
        tabs('music', tab, [['', 'Home'], ['songs', 'Songs'], ['artists', 'Artists'],
          ['albums', 'Albums'], ['playlists', 'Playlists'], ['search', 'Search'], ['log', 'Library log']]),
        h('div', { class: 'toolbar' },
          h('a', { class: `btn small ${lib === 'main' ? '' : 'ghost'}`, href: `#/music${tab ? `/${tab}` : ''}` }, 'My music'),
          h('a', { class: `btn small ${lib === 'kids' ? '' : 'ghost'}`, href: `#/music${tab ? `/${tab}` : ''}?lib=kids` }, 'Kids'),
          searchBox('music', route.params.get('q'))),
      ];
      const state = d.state || {};
      if (tab === 'track') {
        const t = tracks.find((x) => x.id === sub[1])
          || d.tracks.find((x) => x.id === sub[1] && x.lib === lib);
        if (!t) return [...head, h('p', { class: 'empty' }, 'Song not found in this library.')];
        const item = trackItem(t);
        const similar = buildMix(t, tracks, { limit: 10, state });
        return [...head,
          h('div', { class: 'audio-book-head' }, coverImg(t.cover, 'audio-cover audio-track-big'),
            h('div', null, h('h2', null, t.title),
              h('p', { class: 'lead' }, trackSub(t)),
              h('div', { class: 'toolbar' },
                h('button', {
                  class: 'btn', type: 'button',
                  onclick: () => { playQueue([item]); openFull(true); },
                }, iconLabel('play', 'Play', 16)),
                h('button', {
                  class: 'btn ghost', type: 'button', onclick: () => startMix(item),
                }, iconLabel('sparkles', 'Start mix', 16)),
                h('button', {
                  class: 'btn ghost', type: 'button',
                  onclick: () => openSheet('menu', { item, context: { hasQueue: player.queue.length > 0 } }),
                }, iconLabel('more', 'More', 16))))),
          similar.length ? h('h2', { class: 'film-row-h' }, 'More like this') : null,
          similar.length ? h('div', { class: 'audio-list' },
            similar.map((s) => trackRow(s, [t, ...similar]))) : null];
      }
      if (tab === 'songs') {
        return [...head, h('h2', null, `Songs (${tracks.length}) `, playButtons(tracks.map(trackItem))),
          h('div', { class: 'audio-list' }, tracks.map((t) => trackRow(t, tracks)))];
      }
      if (tab === 'artists') {
        const artists = artistsFromTracks(tracks);
        return [...head, h('div', { class: 'media-grid audio-grid' },
          artists.map((a) => card(`#/music/artist/${encodeURIComponent(a.name)}${libQ}`,
            a.cover, a.name, `${a.tracks.length} songs · ${a.albums.length} albums`)))];
      }
      if (tab === 'artist') {
        const name = sub[1] || '';
        const mine = tracks.filter((t) => (t.artists || []).includes(name));
        return [...head, h('h2', null, name, ' ', playButtons(mine.map(trackItem)),
          mine.length ? h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => startMix(trackItem(mine[0])),
          }, iconLabel('sparkles', 'Artist mix', 15)) : null),
        h('div', { class: 'media-grid audio-grid' },
          albumsFromTracks(mine).map((a) => card(
            `#/music/album/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.name)}${libQ}`,
            a.cover, a.name, `${a.tracks.length} songs`))),
        h('div', { class: 'audio-list' }, mine.map((t) => trackRow(t, mine)))];
      }
      if (tab === 'albums') {
        return [...head, h('div', { class: 'media-grid audio-grid' },
          albumsFromTracks(tracks).map((a) => card(
            `#/music/album/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.name)}${libQ}`,
            a.cover, a.name, `${a.artist} · ${a.tracks.length} songs`)))];
      }
      if (tab === 'album') {
        const mine = tracks.filter((t) => ((t.artists || [])[0] || 'Unknown artist') === (sub[1] || '')
          && (t.album || 'Singles') === (sub[2] || ''));
        return [...head, h('h2', null, sub[2] || '', ' ', playButtons(mine.map(trackItem))),
          h('p', { class: 'lead' }, sub[1] || ''),
          h('div', { class: 'audio-list' }, mine.map((t) => trackRow(t, mine)))];
      }
      if (tab === 'playlists') {
        const nameInput = h('input', {
          class: 'field', type: 'text', placeholder: 'New playlist name',
          'aria-label': 'New playlist name', maxlength: '80',
        });
        return [...head,
          h('div', { class: 'toolbar' }, nameInput,
            h('button', {
              class: 'btn small', type: 'button',
              onclick: async () => {
                const name = nameInput.value.trim();
                if (!name) { nameInput.focus(); return; }
                const r = await playlistApi({ action: 'create', name });
                if (r) rerender();
              },
            }, iconLabel('plus', 'New playlist', 15))),
          h('div', { class: 'media-grid audio-grid' },
            (d.playlists || []).map((p) => card(`#/music/playlist/${encodeURIComponent(p.id)}`,
              (d.tracks.find((t) => t.id === p.trackIds[0]) || {}).cover, p.name, `${p.trackIds.length} songs`)))];
      }
      if (tab === 'playlist') {
        const pl = (d.playlists || []).find((p) => p.id === sub[1]);
        if (!pl) return [...head, h('p', { class: 'empty' }, 'Playlist not found.')];
        const mine = pl.trackIds.map((id) => d.tracks.find((t) => t.id === id)).filter(Boolean);
        return [...head, h('h2', null, pl.name, ' ', playButtons(mine.map(trackItem)),
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: async () => {
              if (!confirm(`Delete playlist "${pl.name}"?`)) return;
              const r = await playlistApi({ action: 'delete', id: pl.id });
              if (r) location.hash = '#/music/playlists';
            },
          }, 'Delete')),
        h('div', { class: 'audio-list' },
          mine.map((t) => trackRow(t, mine, { playlistId: pl.id, rerender })))];
      }
      if (tab === 'search') {
        const q = route.params.get('q') || '';
        const found = searchAudio(tracks, d.books, q);
        return [...head,
          found.tracks.length ? [h('h2', null, 'Songs ', playButtons(found.tracks.map(trackItem))),
            h('div', { class: 'audio-list' }, found.tracks.map((t) => trackRow(t, found.tracks)))] : null,
          found.artists.length ? [h('h2', null, 'Artists'),
            h('div', { class: 'media-grid audio-grid' }, found.artists.map((a) =>
              card(`#/music/artist/${encodeURIComponent(a.name)}${libQ}`, a.cover, a.name, `${a.tracks.length} songs`)))] : null,
          found.albums.length ? [h('h2', null, 'Albums'),
            h('div', { class: 'media-grid audio-grid' }, found.albums.map((a) =>
              card(`#/music/album/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.name)}${libQ}`,
                a.cover, a.name, a.artist)))] : null,
          !q ? h('p', { class: 'empty' }, 'Type to search songs, artists and albums.') : null];
      }
      // Home: mixes, recently played, liked, new additions, artists.
      const played = recentlyPlayed(tracks, state);
      const liked = tracks.filter((t) => state[t.id] && state[t.id].liked);
      const fresh = newAdditions(tracks);
      const mixes = homeMixes(tracks, state);
      const row = (title, list) => (list.length ? [
        h('h2', { class: 'film-row-h' }, title, ' ', playButtons(list.map(trackItem))),
        h('div', { class: 'audio-list' }, list.map((t) => trackRow(t, list))),
      ] : null);
      return [...head,
        h('p', { class: 'lead' }, `${tracks.length} songs in the ${lib === 'kids' ? 'kids' : 'main'} library.`),
        mixes.length ? h('h2', { class: 'film-row-h' }, 'Mixes for you') : null,
        mixes.length ? h('div', { class: 'media-grid audio-grid' },
          mixes.map((m) => h('button', {
            class: 'tile audio-card audio-mix-card', type: 'button',
            onclick: () => { const seed = trackById(m.seedId); if (seed) startMix(trackItem(seed)); },
          }, coverImg(m.cover, 'audio-cover audio-card-cover'),
          h('span', { class: 'cap' },
            h('span', { class: 'film-cap-title audio-icon-line' },
              icon('sparkles', 15), h('span', null, m.label)),
            h('span', { class: 'film-cap-sub' }, 'Tap to play'))))) : null,
        row('Recently played', played),
        row('Liked', liked),
        row('New additions', fresh),
        h('h2', { class: 'film-row-h' }, 'Artists'),
        h('div', { class: 'media-grid audio-grid' },
          artistsFromTracks(tracks).slice(0, 12).map((a) =>
            card(`#/music/artist/${encodeURIComponent(a.name)}${libQ}`,
              a.cover, a.name, `${a.tracks.length} songs`)))];
    });
  }

  // Books: #/books[/audiobooks|stories|audio|book/<id>|search]
  function bookCard(b) {
    const prog = bookProgress(b, data.state || {});
    return h('a', { class: 'tile audio-card', href: `#/books/book/${encodeURIComponent(b.id)}` },
      coverImg(b.cover, 'audio-cover audio-card-cover audio-book-cover', 'book'),
      h('span', { class: 'cap' }, h('span', { class: 'film-cap-title' }, b.title),
        h('span', { class: 'film-cap-sub' },
          `${b.author} · ${b.parts.length} part${b.parts.length === 1 ? '' : 's'}${prog.finished ? ' · Finished' : ''}`)),
      prog.started && !prog.finished
        ? h('span', { class: 'audio-progress-bar' }, h('span', { style: `width:${Math.round(prog.fraction * 100)}%` }))
        : null);
  }
  function viewBooks(route, rerender) {
    const sub = route.sub || [];
    const tab = sub[0] || '';
    return withData('Audiobooks & Stories', rerender, (d) => {
      const head = [
        h('h1', null, 'Audiobooks & Stories'),
        tabs('books', tab, [['', 'Home'], ['audiobooks', 'Audiobooks'], ['stories', 'Stories'],
          ['audio', 'Other audio'], ['search', 'Search']]),
        h('div', { class: 'toolbar' }, searchBox('books', route.params.get('q'))),
      ];
      if (tab === 'book') {
        const book = d.books.find((b) => b.id === sub[1]);
        if (!book) return [...head, h('p', { class: 'empty' }, 'Book not found.')];
        const prog = bookProgress(book, d.state || {});
        const items = book.parts.map((p) => partItem(book, p));
        const resumeAt = prog.resumePart ? book.parts.indexOf(prog.resumePart) : 0;
        return [...head,
          h('div', { class: 'audio-book-head' }, coverImg(book.cover, 'audio-cover audio-book-big', 'book'),
            h('div', null, h('h2', null, book.title),
              h('p', { class: 'lead' }, [book.author, book.narrator && `read by ${book.narrator}`,
                book.series && book.kind !== 'stories' && `Series: ${book.series}`, book.year]
                .filter(Boolean).join(' · ')),
              book.description ? h('p', null, book.description) : null,
              h('p', null, prog.finished ? 'Finished'
                : prog.started ? `${Math.round(prog.fraction * 100)}% listened` : 'Not started'),
              h('button', {
                class: 'btn', type: 'button',
                onclick: () => { playQueue(items, resumeAt); openFull(true); },
              }, iconLabel('play',
                prog.resumePart ? `Continue: ${prog.resumePart.title}` : 'Play', 16)),
              ' ', playButtons(items))),
          h('h3', null, 'Chapters'),
          h('div', { class: 'audio-list' }, book.parts.map((p, i) => {
            const st = (d.state || {})[p.id] || {};
            const isCurrent = current() && current().id === p.id;
            return h('div', {
              class: `audio-row${isCurrent ? ' playing' : ''}`, 'data-track-id': p.id,
            },
            h('button', {
              class: 'audio-row-main', type: 'button',
              onclick: () => { if (!clickSuppressed()) playQueue(items, i); },
            }, h('span', { class: 'audio-row-title' }, `${i + 1}. ${p.title}`),
            h('span', { class: 'audio-sub' },
              st.finished ? 'Finished' : st.position ? `Resume at ${fmtTime(st.position)}` : '')),
            h('span', { class: 'audio-eq', hidden: !(isCurrent && !player.audio.paused) || null },
              h('span'), h('span'), h('span'), h('span')),
            (st.bookmarks || []).map((bm) => h('button', {
              class: 'btn small ghost', type: 'button', title: 'Play from bookmark',
              onclick: () => {
                playQueue(items, i, {});
                const seek = () => {
                  player.audio.currentTime = bm.at;
                  player.audio.removeEventListener('loadedmetadata', seek);
                };
                player.audio.addEventListener('loadedmetadata', seek);
              },
            }, iconLabel('bookmark',
              `${fmtTime(bm.at)}${bm.label ? ` ${bm.label}` : ''}`, 14))),
            h('button', {
              class: 'btn small ghost', type: 'button',
              onclick: () => postState(p.id, { finished: !st.finished }).then(rerender),
            }, st.finished ? 'Mark unfinished' : 'Mark finished'),
            h('button', {
              class: 'audio-btn', type: 'button', title: 'More actions', 'aria-label': 'More actions',
              onclick: () => openSheet('menu', {
                item: items[i], context: { hasQueue: player.queue.length > 0 },
              }),
            }, icon('more', 22)));
          }))];
      }
      if (tab === 'search') {
        const q = route.params.get('q') || '';
        const found = searchAudio([], d.books, q);
        return [...head, q
          ? h('div', { class: 'media-grid audio-grid' }, found.books.map(bookCard))
          : h('p', { class: 'empty' }, 'Type to search books, stories, authors and series.')];
      }
      const kind = ['audiobooks', 'stories', 'audio'].includes(tab) ? tab : null;
      const list = kind ? d.books.filter((b) => b.kind === kind) : d.books;
      if (kind) {
        return [...head, h('p', { class: 'lead' }, `${list.length} in this library.`),
          list.length ? h('div', { class: 'media-grid audio-grid' }, list.map(bookCard))
            : h('p', { class: 'empty' }, 'Nothing here yet — downloads to this destination will appear.')];
      }
      const continuing = d.books.filter((b) => {
        const p = bookProgress(b, d.state || {});
        return p.started && !p.finished;
      });
      const section = (title, books) => (books.length ? [
        h('h2', { class: 'film-row-h' }, title),
        h('div', { class: 'media-grid audio-grid' }, books.slice(0, 12).map(bookCard)),
      ] : null);
      return [...head,
        section('Continue listening', continuing),
        section('Audiobooks', d.books.filter((b) => b.kind === 'audiobooks')),
        section('Stories', d.books.filter((b) => b.kind === 'stories')),
        section('Other audio', d.books.filter((b) => b.kind === 'audio')),
        d.books.length ? null : h('p', { class: 'empty' },
          'No audiobooks or stories yet — downloads to those destinations will appear here.')];
    });
  }

  root.GrabbitAudio = { viewMusic, viewBooks, playQueue, loadData, openFull, openSheet };
})();
