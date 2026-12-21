'use strict';
// Grabbit 3.1.4: music player + audiobook/Stories player.
//
// One shared audio engine: a persistent bottom bar mounted OUTSIDE #view,
// so playback continues while the owner browses the hub. Music and book
// queues are the same queue shape ({id,title,sub,cover,src,kind,bookId})
// but never mixed by the section pages: a queue is built from one list in
// one section. Listening state lives server-side (audio-state.json via
// /api/hub/audio/state): liked, resume, history, finished, bookmarks.
// Kids tracks carry lib 'kids' and only ever list under the Kids toggle.
//
// The pure model (grouping, queue stepping, progress) is exported for
// tests; DOM code only runs in a browser.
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
    cover: t.cover || null, src: t.src, duration: t.duration || null, lib: t.lib,
  });
  const partItem = (book, part) => ({
    id: part.id, kind: 'book', bookId: book.id, title: part.title,
    sub: `${book.title} · ${book.author}`, cover: book.cover || null,
    src: part.src, duration: null,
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
  // Book progress from part state: finished parts count whole, a part with
  // resume counts its fraction when duration is known.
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
  // Queue stepping. repeat: 'off' | 'all' | 'one'. shuffleOrder is an
  // index permutation built when shuffle is switched on.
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

  const model = {
    fold, fmtTime, trackItem, partItem, artistsFromTracks, albumsFromTracks,
    searchAudio, bookProgress, shuffledOrder, nextIndex, prevIndex,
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

  const player = {
    audio: new Audio(), queue: [], index: -1, shuffle: false, order: null,
    repeat: 'off', sleepAt: 0, lastSave: 0, expanded: false,
  };
  player.audio.preload = 'metadata';
  const current = () => player.queue[player.index] || null;

  let bar; let els = {};
  function mountBar() {
    if (bar) return bar;
    const btn = (label, title, onclick, cls = '') =>
      h('button', { class: `audio-btn ${cls}`, type: 'button', title, 'aria-label': title, onclick }, label);
    els = {
      cover: h('img', { class: 'audio-cover', alt: '' }),
      title: h('div', { class: 'audio-title' }, 'Nothing playing'),
      sub: h('div', { class: 'audio-sub' }, ''),
      play: btn('▶', 'Play or pause (space)', () => toggle()),
      prev: btn('⏮', 'Previous', () => step(-1)),
      next: btn('⏭', 'Next (n)', () => step(1)),
      back30: btn('−30', 'Back 30 seconds', () => seekBy(-30)),
      fwd30: btn('+30', 'Forward 30 seconds', () => seekBy(30)),
      shuffle: btn('⇄', 'Shuffle', () => setShuffle(!player.shuffle)),
      repeat: btn('↻', 'Repeat: off', () => cycleRepeat()),
      like: btn('♡', 'Like', () => toggleLike()),
      bookmark: btn('⚑', 'Bookmark this position', () => addBookmark()),
      time: h('span', { class: 'audio-time' }, '0:00 / 0:00'),
      seek: h('input', { class: 'audio-seek', type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Seek' }),
      volume: h('input', { class: 'audio-volume', type: 'range', min: '0', max: '100', value: '100', 'aria-label': 'Volume' }),
      speed: h('select', { class: 'audio-speed', 'aria-label': 'Playback speed' },
        [0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => h('option', { value: String(s), selected: s === 1 }, `${s}×`))),
      sleep: h('select', { class: 'audio-sleep', 'aria-label': 'Sleep timer' },
        [['0', 'Sleep off'], ['15', '15 min'], ['30', '30 min'], ['45', '45 min'], ['60', '60 min']]
          .map(([v, label]) => h('option', { value: v }, label))),
      queueList: h('ol', { class: 'audio-queue' }),
      expand: btn('▴', 'Show queue', () => {
        player.expanded = !player.expanded;
        bar.classList.toggle('expanded', player.expanded);
        els.expand.textContent = player.expanded ? '▾' : '▴';
        paintQueue();
      }),
      close: btn('✕', 'Stop and close player', () => stop()),
    };
    els.seek.addEventListener('input', () => {
      const a = player.audio;
      if (Number.isFinite(a.duration) && a.duration > 0) a.currentTime = (els.seek.value / 1000) * a.duration;
    });
    els.volume.addEventListener('input', () => { player.audio.volume = els.volume.value / 100; });
    els.speed.addEventListener('change', () => { player.audio.playbackRate = Number(els.speed.value); });
    els.sleep.addEventListener('change', () => {
      const mins = Number(els.sleep.value);
      player.sleepAt = mins ? Date.now() + mins * 60000 : 0;
    });
    bar = h('section', { class: 'audio-bar', 'aria-label': 'Audio player', hidden: true },
      h('div', { class: 'audio-queue-wrap' }, h('h3', null, 'Queue'), els.queueList),
      h('div', { class: 'audio-main' },
        els.cover,
        h('div', { class: 'audio-meta' }, els.title, els.sub),
        h('div', { class: 'audio-controls' },
          els.shuffle, els.prev, els.back30, els.play, els.fwd30, els.next, els.repeat),
        h('div', { class: 'audio-progress' }, els.seek, els.time),
        h('div', { class: 'audio-extra' },
          els.like, els.bookmark, els.speed, els.sleep, els.volume, els.expand, els.close)));
    document.body.append(bar);
    document.body.classList.add('has-audio-bar');
    const a = player.audio;
    a.addEventListener('play', paint);
    a.addEventListener('pause', () => { paint(); savePosition(true); });
    a.addEventListener('timeupdate', () => { paintProgress(); savePosition(false); checkSleep(); });
    a.addEventListener('loadedmetadata', paintProgress);
    a.addEventListener('ended', () => { savePosition(true); step(1, false); });
    document.addEventListener('keydown', (e) => {
      if (!current() || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      else if (e.key === 'n') step(1);
      else if (e.key === 'ArrowRight') seekBy(10);
      else if (e.key === 'ArrowLeft') seekBy(-10);
    });
    return bar;
  }
  function paint() {
    if (!bar) return;
    const item = current();
    bar.hidden = !item;
    document.body.classList.toggle('has-audio-bar', !!item);
    if (!item) return;
    els.title.textContent = item.title;
    els.sub.textContent = item.sub || '';
    if (item.cover) { els.cover.src = item.cover; els.cover.hidden = false; }
    else els.cover.hidden = true;
    els.play.textContent = player.audio.paused ? '▶' : '⏸';
    els.shuffle.classList.toggle('on', player.shuffle);
    els.repeat.classList.toggle('on', player.repeat !== 'off');
    els.repeat.textContent = player.repeat === 'one' ? '↻¹' : '↻';
    els.repeat.title = `Repeat: ${player.repeat}`;
    const st = data && data.state[item.id];
    els.like.textContent = st && st.liked ? '♥' : '♡';
    els.like.classList.toggle('on', !!(st && st.liked));
    els.bookmark.hidden = item.kind !== 'book';
    paintProgress();
    paintQueue();
  }
  function paintProgress() {
    if (!bar) return;
    const a = player.audio;
    const dur = Number.isFinite(a.duration) ? a.duration : 0;
    els.time.textContent = `${fmtTime(a.currentTime)} / ${fmtTime(dur)}`;
    if (document.activeElement !== els.seek) {
      els.seek.value = dur ? String(Math.round((a.currentTime / dur) * 1000)) : '0';
    }
  }
  function paintQueue() {
    if (!bar || !player.expanded) return;
    els.queueList.replaceChildren(...player.queue.map((item, i) =>
      h('li', { class: i === player.index ? 'current' : '' },
        h('button', { type: 'button', class: 'audio-queue-item', onclick: () => playAt(i) },
          `${i + 1}. ${item.title}`, h('span', { class: 'audio-sub' }, item.sub || '')),
        h('button', {
          type: 'button', class: 'audio-btn', title: 'Remove from queue',
          onclick: () => {
            if (i === player.index) return;
            player.queue.splice(i, 1);
            if (i < player.index) player.index -= 1;
            player.order = player.shuffle ? shuffledOrder(player.queue.length, player.index) : null;
            paintQueue();
          },
        }, '✕'))));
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
      els.sleep.value = '0';
      player.audio.pause();
    }
  }
  function mediaSession(item) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title, artist: item.sub || 'Grabbit',
        album: item.kind === 'book' ? 'Audiobook' : 'Music',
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
    a.playbackRate = Number(els.speed.value) || 1;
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
    const next = dir > 0
      ? nextIndex(player.queue, player.index, { repeat: player.repeat, shuffle: player.shuffle, order: player.order, manual })
      : prevIndex(player.queue, player.index, { shuffle: player.shuffle, order: player.order });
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
  function toggleLike() {
    const item = current();
    if (!item) return;
    const st = data && data.state[item.id];
    postState(item.id, { liked: !(st && st.liked) }).then(paint);
  }
  function addBookmark() {
    const item = current();
    if (!item || item.kind !== 'book') return;
    const label = prompt('Bookmark label (optional)', '') ?? null;
    if (label === null) return;
    postState(item.id, { bookmark: { at: Math.floor(player.audio.currentTime), label } });
  }
  function stop() {
    savePosition(true);
    player.audio.pause();
    player.audio.removeAttribute('src');
    player.queue = []; player.index = -1;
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
    h('button', { class: 'btn small', type: 'button', disabled: !items.length, onclick: () => playQueue(items) }, '▶ Play all'),
    h('button', {
      class: 'btn small ghost', type: 'button', disabled: !items.length,
      onclick: () => playQueue(items, Math.floor(Math.random() * items.length), { shuffle: true }),
    }, '⇄ Shuffle'));
  const coverImg = (src, cls) => (src
    ? h('img', { class: cls, src, alt: '', loading: 'lazy', onerror: (e) => e.currentTarget.remove() })
    : h('span', { class: `${cls} audio-cover-empty` }, '♪'));

  function trackRow(t, list) {
    const st = (data.state || {})[t.id] || {};
    return h('div', { class: 'audio-row' },
      coverImg(t.cover, 'audio-row-cover'),
      h('button', {
        class: 'audio-row-main', type: 'button',
        onclick: () => playQueue(list.map(trackItem), list.indexOf(t)),
      }, h('span', { class: 'audio-row-title' }, t.title),
        h('span', { class: 'audio-sub' }, trackSub(t))),
      t.duration ? h('span', { class: 'audio-sub' }, fmtTime(t.duration)) : null,
      h('button', {
        class: `audio-btn ${st.liked ? 'on' : ''}`, type: 'button', title: 'Like',
        onclick: (e) => postState(t.id, { liked: !st.liked }).then(() => {
          e.currentTarget.textContent = data.state[t.id].liked ? '♥' : '♡';
          e.currentTarget.classList.toggle('on', data.state[t.id].liked);
        }),
      }, st.liked ? '♥' : '♡'),
      h('button', {
        class: 'audio-btn', type: 'button', title: 'Add to playlist',
        onclick: () => addToPlaylist(t),
      }, '＋'));
  }
  async function addToPlaylist(t) {
    const names = (data.playlists || []).map((p, i) => `${i + 1}. ${p.name}`).join('\n');
    const pick = prompt(`Add to playlist — type a number, or a new name:\n${names || '(no playlists yet)'}`, '');
    if (!pick) return;
    const n = Number(pick);
    let playlist = Number.isInteger(n) && data.playlists[n - 1] ? data.playlists[n - 1] : null;
    if (!playlist) {
      const d = await api('/api/hub/audio/playlists', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name: pick }),
      }).catch(() => null);
      if (!d) return;
      data.playlists = d.playlists;
      playlist = d.result;
    }
    const d = await api('/api/hub/audio/playlists', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add', id: playlist.id, trackId: t.id }),
    }).catch(() => null);
    if (d) data.playlists = d.playlists;
  }
  const card = (href, cover, title, sub) => h('a', { class: 'tile audio-card', href },
    coverImg(cover, 'audio-card-cover'),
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

  // Music: #/music[/songs|artists|artist/<name>|albums|album/<artist>|<name>|
  // playlists|playlist/<id>|search|log]  (log = the old music log page,
  // rendered by hub.js; lib=kids toggles the kids library)
  function viewMusic(route, rerender, logView) {
    const sub = route.sub || [];
    const tab = sub[0] || '';
    if (tab === 'log') return logView();
    return withData('Music', rerender, (d) => {
      const lib = route.params.get('lib') === 'kids' ? 'kids' : 'main';
      const tracks = d.tracks.filter((t) => t.lib === lib);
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
      if (tab === 'songs') {
        return [...head, h('h2', null, `Songs (${tracks.length}) `, playButtons(tracks.map(trackItem))),
          h('div', { class: 'audio-list' }, tracks.map((t) => trackRow(t, tracks)))];
      }
      if (tab === 'artists') {
        const artists = artistsFromTracks(tracks);
        return [...head, h('div', { class: 'media-grid audio-grid' },
          artists.map((a) => card(`#/music/artist/${encodeURIComponent(a.name)}${lib === 'kids' ? '?lib=kids' : ''}`,
            a.cover, a.name, `${a.tracks.length} songs · ${a.albums.length} albums`)))];
      }
      if (tab === 'artist') {
        const name = sub[1] || '';
        const mine = tracks.filter((t) => (t.artists || []).includes(name));
        return [...head, h('h2', null, name, ' ', playButtons(mine.map(trackItem))),
          h('div', { class: 'media-grid audio-grid' },
            albumsFromTracks(mine).map((a) => card(
              `#/music/album/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.name)}${lib === 'kids' ? '?lib=kids' : ''}`,
              a.cover, a.name, `${a.tracks.length} songs`))),
          h('div', { class: 'audio-list' }, mine.map((t) => trackRow(t, mine)))];
      }
      if (tab === 'albums') {
        return [...head, h('div', { class: 'media-grid audio-grid' },
          albumsFromTracks(tracks).map((a) => card(
            `#/music/album/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.name)}${lib === 'kids' ? '?lib=kids' : ''}`,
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
        return [...head,
          h('button', {
            class: 'btn small', type: 'button',
            onclick: async () => {
              const name = prompt('Playlist name', '');
              if (!name) return;
              const r = await api('/api/hub/audio/playlists', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'create', name }),
              }).catch(() => null);
              if (r) { data.playlists = r.playlists; rerender(); }
            },
          }, '＋ New playlist'),
          h('div', { class: 'media-grid audio-grid' },
            (d.playlists || []).map((p) => card(`#/music/playlist/${encodeURIComponent(p.id)}`,
              (tracks.find((t) => t.id === p.trackIds[0]) || {}).cover, p.name, `${p.trackIds.length} songs`)))];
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
              const r = await api('/api/hub/audio/playlists', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'delete', id: pl.id }),
              }).catch(() => null);
              if (r) { data.playlists = r.playlists; location.hash = '#/music/playlists'; }
            },
          }, 'Delete')),
          h('div', { class: 'audio-list' }, mine.map((t) => trackRow(t, mine)))];
      }
      if (tab === 'search') {
        const q = route.params.get('q') || '';
        const found = searchAudio(tracks, d.books, q);
        return [...head,
          found.tracks.length ? [h('h2', null, 'Songs ', playButtons(found.tracks.map(trackItem))),
            h('div', { class: 'audio-list' }, found.tracks.map((t) => trackRow(t, found.tracks)))] : null,
          found.artists.length ? [h('h2', null, 'Artists'),
            h('div', { class: 'media-grid audio-grid' }, found.artists.map((a) =>
              card(`#/music/artist/${encodeURIComponent(a.name)}`, a.cover, a.name, `${a.tracks.length} songs`)))] : null,
          found.albums.length ? [h('h2', null, 'Albums'),
            h('div', { class: 'media-grid audio-grid' }, found.albums.map((a) =>
              card(`#/music/album/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.name)}`,
                a.cover, a.name, a.artist)))] : null,
          !q ? h('p', { class: 'empty' }, 'Type to search songs, artists and albums.') : null];
      }
      // Home
      const recent = tracks.slice(0, 12);
      const liked = tracks.filter((t) => state[t.id] && state[t.id].liked);
      const played = tracks.filter((t) => state[t.id] && state[t.id].playedAt)
        .sort((a, b) => state[b.id].playedAt - state[a.id].playedAt).slice(0, 12);
      const row = (title, list) => (list.length ? [
        h('h2', { class: 'film-row-h' }, title, ' ', playButtons(list.map(trackItem))),
        h('div', { class: 'audio-list' }, list.map((t) => trackRow(t, list))),
      ] : null);
      return [...head,
        h('p', { class: 'lead' }, `${tracks.length} songs in the ${lib === 'kids' ? 'kids' : 'main'} library.`),
        row('Recently played', played),
        row('Liked', liked),
        row('Recently added', recent),
        h('h2', { class: 'film-row-h' }, 'Artists'),
        h('div', { class: 'media-grid audio-grid' },
          artistsFromTracks(tracks).slice(0, 12).map((a) =>
            card(`#/music/artist/${encodeURIComponent(a.name)}${lib === 'kids' ? '?lib=kids' : ''}`,
              a.cover, a.name, `${a.tracks.length} songs`)))];
    });
  }

  // Books: #/books[/audiobooks|stories|audio|book/<id>|search]
  function bookCard(b) {
    const prog = bookProgress(b, data.state || {});
    return h('a', { class: 'tile audio-card', href: `#/books/book/${encodeURIComponent(b.id)}` },
      coverImg(b.cover, 'audio-card-cover audio-book-cover'),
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
          h('div', { class: 'audio-book-head' }, coverImg(book.cover, 'audio-book-big'),
            h('div', null, h('h2', null, book.title),
              h('p', { class: 'lead' }, [book.author, book.narrator && `read by ${book.narrator}`,
                book.series && book.kind !== 'stories' && `Series: ${book.series}`, book.year]
                .filter(Boolean).join(' · ')),
              book.description ? h('p', null, book.description) : null,
              h('p', null, prog.finished ? 'Finished'
                : prog.started ? `${Math.round(prog.fraction * 100)}% listened` : 'Not started'),
              h('button', {
                class: 'btn', type: 'button',
                onclick: () => playQueue(items, resumeAt),
              }, prog.resumePart ? `▶ Continue: ${prog.resumePart.title}` : '▶ Play'),
              ' ', playButtons(items))),
          h('h3', null, 'Chapters'),
          h('div', { class: 'audio-list' }, book.parts.map((p, i) => {
            const st = (d.state || {})[p.id] || {};
            return h('div', { class: 'audio-row' },
              h('button', {
                class: 'audio-row-main', type: 'button',
                onclick: () => playQueue(items, i),
              }, h('span', { class: 'audio-row-title' }, `${i + 1}. ${p.title}`),
                h('span', { class: 'audio-sub' },
                  st.finished ? 'Finished' : st.position ? `Resume at ${fmtTime(st.position)}` : '')),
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
              }, st.finished ? 'Mark unfinished' : 'Mark finished'));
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

  root.GrabbitAudio = { viewMusic, viewBooks, playQueue, loadData };
})();
