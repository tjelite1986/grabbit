'use strict';
// Grabbit music + audiobook/Stories player (3.1.4 engine, 3.2.0 player).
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

  const model = {
    fold, fmtTime, trackItem, partItem, artistsFromTracks, albumsFromTracks,
    searchAudio, bookProgress, shuffledOrder, nextIndex, prevIndex,
    canJoinQueue, playNextInQueue, addToQueueEnd, removeFromQueue,
    moveInQueue, clearQueueKeepingCurrent, similarityScore, buildMix,
    mixContinuation, homeMixes, recentlyPlayed, newAdditions,
    menuActionsFor, deepLinkFor, bufferedFraction, SLEEP_OPTIONS,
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

  let bar; let np; let sheetWrap; let els = {}; let npEls = {};
  function mountBar() {
    if (bar) return bar;
    els = {
      progressLine: h('div', { class: 'audio-mini-progress' }, h('span')),
      cover: h('img', { class: 'audio-cover', alt: '' }),
      coverEmpty: h('span', { class: 'audio-cover audio-cover-empty' }, '♪'),
      title: h('div', { class: 'audio-title' }, h('span', { class: 'audio-marquee' }, 'Nothing playing')),
      sub: h('div', { class: 'audio-sub' }, ''),
      play: btn('▶', 'Play or pause (space)', (e) => { e.stopPropagation(); toggle(); }, 'audio-mini-play'),
      next: btn('⏭', 'Next (n)', (e) => { e.stopPropagation(); step(1); }),
      queue: btn('☰', 'Queue', (e) => { e.stopPropagation(); openSheet('queue'); }),
      close: btn('✕', 'Stop and close player', (e) => { e.stopPropagation(); stop(); }),
    };
    bar = h('section', {
      class: 'audio-bar', 'aria-label': 'Audio player — tap to open Now Playing', hidden: true,
      onclick: () => openFull(true),
    },
    els.progressLine,
    h('div', { class: 'audio-main' },
      els.cover, els.coverEmpty,
      h('div', { class: 'audio-meta' }, els.title, els.sub),
      h('div', { class: 'audio-controls' }, els.play, els.next, els.queue, els.close)));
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
  // Touch swipe: horizontal = next/prev, vertical = open/minimise.
  function addSwipe(el, handlers) {
    let start = null;
    el.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      start = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!start) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - start.x; const dy = t.clientY - start.y;
      start = null;
      if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0 && handlers.left) handlers.left();
        else if (dx > 0 && handlers.right) handlers.right();
      } else if (Math.abs(dy) > 64 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        if (dy < 0 && handlers.up) handlers.up();
        else if (dy > 0 && handlers.down) handlers.down();
      }
    }, { passive: true });
  }

  // --- Full-screen Now Playing ---------------------------------------------
  function mountFull() {
    if (np) return np;
    const actionChip = (label, title, onclick, cls = '') => h('button', {
      class: `audio-chip ${cls}`, type: 'button', title, onclick,
    }, label);
    npEls = {
      backdrop: h('img', { class: 'audio-cover np-backdrop', alt: '', 'aria-hidden': 'true' }),
      cover: h('img', { class: 'audio-cover np-cover', alt: '' }),
      coverEmpty: h('div', { class: 'audio-cover np-cover audio-cover-empty' }, '♪'),
      kind: h('div', { class: 'np-kind' }, 'Now playing'),
      title: h('div', { class: 'np-title' }, ''),
      sub: h('div', { class: 'np-sub' }, ''),
      like: btn('♡', 'Like', () => toggleLike(current()), 'np-like'),
      seek: h('input', { class: 'np-seek', type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Seek' }),
      buffered: h('div', { class: 'np-buffered' }, h('span')),
      elapsed: h('span', { class: 'audio-time' }, '0:00'),
      remaining: h('span', { class: 'audio-time' }, '-0:00'),
      shuffle: btn('⇄', 'Shuffle', () => setShuffle(!player.shuffle)),
      prev: btn('⏮', 'Previous', () => step(-1), 'np-step'),
      back30: btn('−30', 'Back 30 seconds', () => seekBy(-30)),
      play: btn('▶', 'Play or pause (space)', () => toggle(), 'np-play'),
      fwd30: btn('+30', 'Forward 30 seconds', () => seekBy(30)),
      next: btn('⏭', 'Next (n)', () => step(1), 'np-step'),
      repeat: btn('↻', 'Repeat: off', () => cycleRepeat()),
      bookmark: btn('⚑', 'Bookmark this position', () => addBookmark()),
      lyricsBtn: actionChip('Lyrics', 'Lyrics', () => {
        npEls.lyrics.hidden = !npEls.lyrics.hidden;
        npEls.lyricsBtn.classList.toggle('on', !npEls.lyrics.hidden);
      }),
      lyrics: h('div', { class: 'np-lyrics', hidden: true }),
    };
    npEls.chips = h('div', { class: 'np-actions' },
      actionChip('♥ Like', 'Like', () => toggleLike(current()), 'np-chip-like'),
      actionChip('＋ Save', 'Save to playlist', () => current() && openSheet('playlist', { item: current() })),
      actionChip('Play next', 'Play next', () => current() && queueAction('play-next', current())),
      actionChip('Add to queue', 'Add to queue', () => current() && queueAction('add-queue', current())),
      actionChip('Start mix', 'Start mix from this track', () => current() && startMix(current())),
      actionChip('Artist', 'Go to artist', () => goArtist(current()), 'np-chip-artist'),
      actionChip('Album', 'Go to album', () => goAlbum(current()), 'np-chip-album'),
      actionChip('Share', 'Share', () => current() && shareItem(current())),
      actionChip('Download', 'Download file', () => current() && downloadItem(current())),
      actionChip('Sleep', 'Sleep timer', () => openSheet('sleep')),
      npEls.lyricsBtn);
    npEls.seek.addEventListener('input', () => {
      const a = player.audio;
      if (Number.isFinite(a.duration) && a.duration > 0) a.currentTime = (npEls.seek.value / 1000) * a.duration;
      paintProgress();
    });
    const head = h('div', { class: 'np-head' },
      btn('⌄', 'Minimise', () => openFull(false), 'np-min'),
      npEls.kind,
      btn('⋯', 'More actions', () => current() && openSheet('menu', { item: current(), context: { hasQueue: true } })));
    np = h('section', { class: 'np', 'aria-label': 'Now playing', hidden: true },
      npEls.backdrop,
      h('div', { class: 'np-inner' },
        head,
        h('div', { class: 'np-cover-wrap' }, npEls.cover, npEls.coverEmpty),
        h('div', { class: 'np-meta' },
          h('div', { class: 'np-meta-text' }, npEls.title, npEls.sub), npEls.like),
        npEls.chips,
        npEls.lyrics,
        h('div', { class: 'np-progress' },
          h('div', { class: 'np-seek-wrap' }, npEls.buffered, npEls.seek),
          h('div', { class: 'np-times' }, npEls.elapsed, npEls.remaining)),
        h('div', { class: 'np-controls' },
          npEls.shuffle, npEls.back30, npEls.prev, npEls.play, npEls.next, npEls.fwd30, npEls.repeat, npEls.bookmark),
        h('div', { class: 'np-foot' },
          h('button', { class: 'audio-chip', type: 'button', onclick: () => openSheet('queue') }, '☰ Queue'),
          h('button', { class: 'audio-chip', type: 'button', onclick: () => openSheet('overflow') }, 'Volume · Speed · Sleep'))));
    document.body.append(np);
    addSwipe(np, { down: () => openFull(false), left: () => step(1), right: () => step(-1) });
    return np;
  }
  function openFull(open) {
    mountBar();
    player.fullOpen = open && !!current();
    np.hidden = !player.fullOpen;
    document.body.classList.toggle('np-open', player.fullOpen);
    if (player.fullOpen) paint();
  }

  // --- Bottom sheet (menu / playlist picker / queue / sleep / overflow) ---
  let sheetState = {};
  function mountSheet() {
    if (sheetWrap) return sheetWrap;
    sheetWrap = h('div', { class: 'audio-sheet-wrap', hidden: true },
      h('div', { class: 'audio-sheet-backdrop', onclick: () => closeSheet() }),
      h('div', { class: 'audio-sheet', role: 'dialog', 'aria-modal': 'true' }));
    document.body.append(sheetWrap);
    return sheetWrap;
  }
  function openSheet(kind, state = {}) {
    mountBar();
    player.sheet = kind;
    sheetState = state;
    sheetWrap.hidden = false;
    document.body.classList.add('audio-sheet-open');
    paintSheet();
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
    btn('✕', 'Close', () => closeSheet()));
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
    play: '▶ Play', 'play-next': '⏭ Play next', 'add-queue': '＋ Add to queue',
    'save-playlist': '＋ Save to playlist', like: '♥ Like', 'start-mix': '◉ Start mix',
    share: '↗ Share', download: '↓ Download', 'go-artist': '♪ Go to artist',
    'go-album': '▦ Go to album', 'go-book': '▦ Go to book',
    'remove-playlist': '− Remove from this playlist', bookmark: '⚑ Bookmark position',
    sleep: '☾ Sleep timer', 'dismiss-queue': '✕ Dismiss queue',
  };
  function menuSheet(item, context) {
    if (!item) return [sheetHead('Nothing selected')];
    const liked = !!(data && data.state[item.id] && data.state[item.id].liked);
    const rows = menuActionsFor(item, context).map((action) => {
      const label = action === 'like' ? (liked ? '♥ Liked — tap to unlike' : '♡ Like')
        : MENU_LABELS[action];
      return h('button', {
        class: 'audio-sheet-row', type: 'button',
        onclick: () => runMenuAction(action, item, context),
      }, label);
    });
    return [
      h('div', { class: 'audio-sheet-track' },
        item.cover ? h('img', { class: 'audio-cover audio-row-cover', src: item.cover, alt: '' })
          : h('span', { class: 'audio-cover audio-row-cover audio-cover-empty' }, '♪'),
        h('div', { class: 'audio-meta' },
          h('div', { class: 'audio-title' }, item.title),
          h('div', { class: 'audio-sub' }, item.sub || '')),
        btn('✕', 'Close', () => closeSheet())),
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
    else if (action === 'go-book') { closeSheet(); openFull(false); location.hash = deepLinkFor(item); }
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
      }, h('span', null, inside ? '✓ ' : '', p.name),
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
          paint(); paintSheet(); toast('Queue cleared');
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
    }, '⠿'),
    q.cover ? h('img', { class: 'audio-cover audio-row-cover', src: q.cover, alt: '', loading: 'lazy' })
      : h('span', { class: 'audio-cover audio-row-cover audio-cover-empty' }, '♪'),
    h('button', {
      class: 'audio-row-main', type: 'button', onclick: () => { playAt(i); paintSheet(); },
    }, h('span', { class: 'audio-row-title' }, q.title),
    h('span', { class: 'audio-sub' }, q.sub || '')),
    isCurrent ? eqBars() : null,
    q.duration ? h('span', { class: 'audio-sub' }, fmtTime(q.duration)) : null,
    btn('✕', 'Remove from queue', () => removeQueueAt(i)));
    attachQueueDrag(row, i);
    attachRowSwipeRemove(row, i);
    return row;
  }
  const eqBars = () => h('span', { class: 'audio-eq', 'aria-label': 'Now playing' },
    h('span'), h('span'), h('span'), h('span'));
  function removeQueueAt(i) {
    const wasCurrent = i === player.index;
    const r = removeFromQueue(player.queue, player.index, i);
    player.queue = r.queue; player.index = r.index;
    player.order = player.shuffle ? shuffledOrder(player.queue.length, player.index) : null;
    if (!player.queue.length) { stop(); closeSheet(); return; }
    if (wasCurrent) playAt(player.index);
    else { paint(); paintSheet(); }
  }
  // Pointer drag on the handle: live-shift rows, commit on release.
  function attachQueueDrag(row, from) {
    const handle = row.querySelector('.audio-drag');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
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
        paintSheet();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  }
  function attachRowSwipeRemove(row, i) {
    let startX = null;
    row.addEventListener('touchstart', (e) => { startX = e.changedTouches[0].clientX; }, { passive: true });
    row.addEventListener('touchend', (e) => {
      if (startX === null) return;
      const dx = e.changedTouches[0].clientX - startX;
      startX = null;
      if (dx < -72) removeQueueAt(i);
    }, { passive: true });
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
        h('label', { class: 'audio-setting' }, 'Volume', volume),
        h('label', { class: 'audio-setting' }, 'Speed', speed),
        h('button', {
          class: 'audio-sheet-row', type: 'button', onclick: () => openSheet('sleep'),
        }, '☾ Sleep timer'),
        h('button', {
          class: 'audio-sheet-row', type: 'button', onclick: () => openSheet('queue'),
        }, '☰ Queue'))];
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
    if (player.sheet === 'queue') paintSheet();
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
    openFull(false);
    location.hash = `#/music/artist/${encodeURIComponent(item.artists[0])}${item.lib === 'kids' ? '?lib=kids' : ''}`;
  }
  function goAlbum(item) {
    if (!item || !item.album) return;
    openFull(false);
    const artist = (item.artists || [])[0] || 'Unknown artist';
    location.hash = `#/music/album/${encodeURIComponent(artist)}/${encodeURIComponent(item.album)}${item.lib === 'kids' ? '?lib=kids' : ''}`;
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
    els.play.textContent = player.audio.paused ? '▶' : '⏸';
    // Marquee only when the title actually overflows the mini bar.
    requestAnimationFrame(() => {
      const overflow = marquee.scrollWidth > els.title.clientWidth + 4;
      els.title.classList.toggle('marquee-on', overflow);
      if (overflow) marquee.style.setProperty('--marquee-shift', `${els.title.clientWidth - marquee.scrollWidth - 24}px`);
    });
    paintFull(item);
    paintProgress();
    if (player.sheet === 'queue') paintSheet();
    paintRowStates();
  }
  function paintFull(item) {
    if (!np) return;
    const isBook = item.kind === 'book';
    npEls.kind.textContent = isBook ? 'Audiobook' : 'Now playing';
    npEls.title.textContent = item.title;
    npEls.sub.textContent = item.sub || '';
    if (item.cover) {
      npEls.cover.src = item.cover; npEls.cover.hidden = false; npEls.coverEmpty.hidden = true;
      npEls.backdrop.src = item.cover; npEls.backdrop.hidden = false;
    } else {
      npEls.cover.hidden = true; npEls.coverEmpty.hidden = false; npEls.backdrop.hidden = true;
    }
    npEls.play.textContent = player.audio.paused ? '▶' : '⏸';
    npEls.shuffle.classList.toggle('on', player.shuffle);
    npEls.shuffle.hidden = isBook;
    npEls.repeat.classList.toggle('on', player.repeat !== 'off');
    npEls.repeat.textContent = player.repeat === 'one' ? '↻¹' : '↻';
    npEls.repeat.title = `Repeat: ${player.repeat}`;
    npEls.repeat.hidden = isBook;
    npEls.back30.hidden = !isBook;
    npEls.fwd30.hidden = !isBook;
    npEls.bookmark.hidden = !isBook;
    const st = data && data.state[item.id];
    const liked = !!(st && st.liked);
    npEls.like.textContent = liked ? '♥' : '♡';
    npEls.like.classList.toggle('on', liked);
    npEls.like.hidden = isBook;
    const chips = npEls.chips;
    chips.querySelector('.np-chip-like').textContent = liked ? '♥ Liked' : '♡ Like';
    chips.querySelector('.np-chip-like').classList.toggle('on', liked);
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
    h('button', { class: 'btn small', type: 'button', disabled: !items.length || null, onclick: () => playQueue(items) }, '▶ Play all'),
    h('button', {
      class: 'btn small ghost', type: 'button', disabled: !items.length || null,
      onclick: () => playQueue(items, Math.floor(Math.random() * items.length), { shuffle: true }),
    }, '⇄ Shuffle'));
  const coverImg = (src, cls) => (src
    ? h('img', { class: cls, src, alt: '', loading: 'lazy', onerror: (e) => e.currentTarget.remove() })
    : h('span', { class: `${cls} audio-cover-empty` }, '♪'));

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
        if (isCurrent) { openFull(true); return; }
        playQueue(list.map(trackItem), list.indexOf(t));
      },
    }, h('span', { class: 'audio-row-title' }, t.title),
    h('span', { class: 'audio-sub' }, trackSub(t))),
    h('span', { class: 'audio-eq', hidden: !(isCurrent && !player.audio.paused) || null },
      h('span'), h('span'), h('span'), h('span')),
    t.duration ? h('span', { class: 'audio-sub' }, fmtTime(t.duration)) : null,
    h('button', {
      class: `audio-btn ${st.liked ? 'on' : ''}`, type: 'button', title: 'Like', 'aria-label': 'Like',
      onclick: (e) => postState(t.id, { liked: !st.liked }).then(() => {
        const liked = data.state[t.id] && data.state[t.id].liked;
        e.currentTarget.textContent = liked ? '♥' : '♡';
        e.currentTarget.classList.toggle('on', !!liked);
      }),
    }, st.liked ? '♥' : '♡'),
    h('button', {
      class: 'audio-btn', type: 'button', title: 'More actions', 'aria-label': 'More actions',
      onclick: () => openSheet('menu', {
        item,
        context: {
          inPlaylist: !!context.playlistId, playlistId: context.playlistId,
          rerender: context.rerender, hasQueue: player.queue.length > 0,
        },
      }),
    }, '⋯'));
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
      timer = setTimeout(() => { timer = 0; fn(); }, 520);
    });
    const cancel = () => { clearTimeout(timer); timer = 0; };
    el.addEventListener('pointermove', (e) => {
      if (start && (Math.abs(e.clientX - start.x) > 12 || Math.abs(e.clientY - start.y) > 12)) cancel();
    });
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); fn(); });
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
                }, '▶ Play'),
                h('button', {
                  class: 'btn ghost', type: 'button', onclick: () => startMix(item),
                }, '◉ Start mix'),
                h('button', {
                  class: 'btn ghost', type: 'button',
                  onclick: () => openSheet('menu', { item, context: { hasQueue: player.queue.length > 0 } }),
                }, '⋯ More')))),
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
          }, '◉ Artist mix') : null),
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
            }, '＋ New playlist')),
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
          h('span', { class: 'cap' }, h('span', { class: 'film-cap-title' }, `◉ ${m.label}`),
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
      coverImg(b.cover, 'audio-cover audio-card-cover audio-book-cover'),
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
          h('div', { class: 'audio-book-head' }, coverImg(book.cover, 'audio-cover audio-book-big'),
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
              }, prog.resumePart ? `▶ Continue: ${prog.resumePart.title}` : '▶ Play'),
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
              onclick: () => playQueue(items, i),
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
            }, `⚑ ${fmtTime(bm.at)}${bm.label ? ` ${bm.label}` : ''}`)),
            h('button', {
              class: 'btn small ghost', type: 'button',
              onclick: () => postState(p.id, { finished: !st.finished }).then(rerender),
            }, st.finished ? 'Mark unfinished' : 'Mark finished'),
            h('button', {
              class: 'audio-btn', type: 'button', title: 'More actions', 'aria-label': 'More actions',
              onclick: () => openSheet('menu', {
                item: items[i], context: { hasQueue: player.queue.length > 0 },
              }),
            }, '⋯'));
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
