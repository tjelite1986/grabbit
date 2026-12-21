'use strict';
// Music player 3.2.0: queue operations, deterministic mix/radio, menu
// actions, playlist picker wiring, kids/main + music/book isolation,
// Now Playing / sheet wiring, and the playlist-create-with-tracks route.
// All fixtures are invented. Live playback, swipe/drag touch behaviour
// and lockscreen controls are the owner's hand-test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot } = require('./helpers/guard-server');
const audioState = require('../audio-state');
const model = require('../public/hub/audio.js');

const track = (id, over = {}) => ({
  id: `music:${over.lib || 'main'}:${id}`, lib: 'main', title: `Song ${id}`,
  artists: ['Nova Example'], album: 'First Light', genres: ['Rock'],
  year: 2020, cover: `/cover/${id}`, src: `/file/${id}`, duration: 200,
  addedAt: Number(id) || 0, ...over,
});
const item = (id, over) => model.trackItem(track(id, over));

test('queue ops: play next, add, remove, move, clear keep index honest', () => {
  const q = [item(1), item(2), item(3)];
  let r = model.playNextInQueue(q, 0, item(9));
  assert.deepEqual(r.queue.map((x) => x.title), ['Song 1', 'Song 9', 'Song 2', 'Song 3']);
  assert.equal(r.index, 0);
  // Play-next on an already-queued track moves it, never duplicates it.
  r = model.playNextInQueue(q, 2, item(1));
  assert.deepEqual(r.queue.map((x) => x.title), ['Song 2', 'Song 3', 'Song 1']);
  assert.equal(r.index, 1, 'current track stays current after the move');
  r = model.playNextInQueue(q, 1, item(2));
  assert.equal(r.noop, true, 'play-next on the current track is a no-op');
  r = model.addToQueueEnd(q, 0, item(2));
  assert.equal(r.noop, true);
  assert.equal(r.queue.length, 3);
  r = model.addToQueueEnd(q, 0, item(7));
  assert.equal(r.queue.length, 4);
  r = model.removeFromQueue(q, 2, 0);
  assert.equal(r.index, 1);
  assert.equal(r.queue[r.index].title, 'Song 3');
  r = model.removeFromQueue(q, 1, 1);
  assert.equal(r.removedCurrent, true);
  assert.equal(r.queue[r.index].title, 'Song 3', 'removing current lands on the next track');
  r = model.removeFromQueue([item(1)], 0, 0);
  assert.deepEqual(r.queue, []);
  assert.equal(r.index, -1);
  r = model.moveInQueue(q, 0, 0, 2);
  assert.deepEqual(r.queue.map((x) => x.title), ['Song 2', 'Song 3', 'Song 1']);
  assert.equal(r.index, 2, 'dragging the current track follows it');
  r = model.moveInQueue(q, 2, 0, 2);
  assert.equal(r.index, 1, 'dragging across the current track shifts its index');
  assert.deepEqual(model.clearQueueKeepingCurrent(q, 1),
    { queue: [q[1]], index: 0 });
});

test('isolation: kids/main and music/book never share a queue or a mix', () => {
  const main = item(1);
  const kids = item(2, { lib: 'kids', artists: ['Kids Example'] });
  const book = model.partItem(
    { id: 'audiobooks:A/B', title: 'B', author: 'A', cover: null },
    { id: 'audiobooks:A/B/01.m4a', title: 'Chapter 1', src: '/x' });
  assert.equal(model.addToQueueEnd([main], 0, kids).ok, false);
  assert.equal(model.playNextInQueue([kids], 0, main).ok, false);
  assert.equal(model.addToQueueEnd([book], 0, main).ok, false);
  assert.equal(model.addToQueueEnd([main], 0, book).ok, false);
  assert.equal(model.canJoinQueue([], kids), true);
  const library = [track(1), track(2, { lib: 'kids' }), track(3)];
  const mix = model.buildMix(track(1), library, {});
  assert.ok(mix.every((t) => t.lib === 'main'), 'mix stays in the seed library');
  assert.ok(!mix.some((t) => t.id.includes('kids')));
});

test('mix: deterministic ranking, artist interleave, liked boost, exclusions', () => {
  const seed = track(1);
  const library = [
    seed,
    track(2, { title: 'Same Album' }),
    track(3, { title: 'Same Artist', album: 'Other', genres: ['Pop'] }),
    track(4, { title: 'Same Genre', artists: ['Echo Example'], album: 'Far', year: 2019 }),
    track(5, { title: 'Unrelated', artists: ['Far Example'], album: 'Away', genres: ['Jazz'], year: 1990 }),
    track(6, { title: 'Also Nova', album: 'Third', genres: ['Pop'] }),
    track(7, { title: 'Nova Again', album: 'Fourth', genres: ['Pop'] }),
  ];
  const a = model.buildMix(seed, library, { limit: 10 });
  const b = model.buildMix(seed, library.slice().reverse(), { limit: 10 });
  assert.deepEqual(a.map((t) => t.id), b.map((t) => t.id),
    'same library builds the same mix regardless of input order');
  assert.equal(a[0].title, 'Same Album', 'same artist + album + genre ranks first');
  assert.ok(a.findIndex((t) => t.title === 'Same Genre')
    < a.findIndex((t) => t.title === 'Unrelated'));
  const firstArtists = a.map((t) => t.artists[0]);
  for (let i = 2; i < firstArtists.length; i++) {
    assert.ok(!(firstArtists[i] === firstArtists[i - 1]
      && firstArtists[i] === firstArtists[i - 2]
      && a.length - i > 1), 'never three in a row by one artist while others remain');
  }
  const unrelated = library.find((t) => t.title === 'Unrelated');
  assert.ok(model.similarityScore(seed, unrelated,
    { [unrelated.id]: { liked: true, plays: 10 } })
    > model.similarityScore(seed, unrelated, {}), 'liked/played boost applies');
  const cont = model.mixContinuation([item(1), item(2)], library, { state: {} });
  assert.ok(cont.length > 0);
  assert.ok(cont.every((x) => x.kind === 'music'
    && x.id !== item(1).id && x.id !== item(2).id), 'autoplay excludes the queue');
  assert.deepEqual(model.mixContinuation(
    [model.partItem({ id: 'b', title: 'B', author: 'A' }, { id: 'p', title: 'C', src: '/x' })],
    library, {}), [], 'no autoplay mix after a book');
});

test('menu actions: only working actions, context-gated', () => {
  const full = model.menuActionsFor(item(1), { inPlaylist: true, hasQueue: true });
  for (const want of ['play', 'play-next', 'add-queue', 'save-playlist', 'like',
    'start-mix', 'share', 'download', 'go-artist', 'go-album',
    'remove-playlist', 'sleep', 'dismiss-queue']) {
    assert.ok(full.includes(want), want);
  }
  const bare = model.menuActionsFor(
    model.trackItem({ id: 'music:main:x', lib: 'main', title: 'Loose', artists: [], album: null }),
    {});
  assert.ok(!bare.includes('go-artist') && !bare.includes('go-album')
    && !bare.includes('remove-playlist') && !bare.includes('dismiss-queue'));
  const book = model.menuActionsFor(
    model.partItem({ id: 'b', title: 'B', author: 'A' }, { id: 'p', title: 'C', src: '/x' }),
    { hasQueue: true });
  assert.ok(book.includes('bookmark') && book.includes('go-book'));
  assert.ok(!book.includes('start-mix') && !book.includes('save-playlist'));
  assert.equal(model.deepLinkFor(item(3)), '#/music/track/music%3Amain%3A3');
  assert.equal(model.deepLinkFor(item(3, { lib: 'kids' })),
    '#/music/track/music%3Akids%3A3?lib=kids');
});

test('home model: mixes, recently played, new additions', () => {
  const library = [
    track(1, { addedAt: 10 }), track(2, { addedAt: 30 }),
    track(3, { artists: ['Echo Example'], genres: ['Rock'], addedAt: 20 }),
    track(4, { artists: ['Echo Example'], genres: ['Rock'], addedAt: 40 }),
    track(5, { artists: ['Echo Example'], genres: ['Rock'], addedAt: 50 }),
  ];
  const state = {
    [track(2).id]: { playedAt: 100, liked: true },
    [track(1).id]: { playedAt: 200 },
  };
  assert.deepEqual(model.recentlyPlayed(library, state).map((t) => t.title),
    ['Song 1', 'Song 2'], 'most recently played first');
  assert.deepEqual(model.newAdditions(library, 2).map((t) => t.addedAt), [50, 40]);
  const mixes = model.homeMixes(library, state);
  assert.ok(mixes.some((m) => m.kind === 'artist'));
  assert.ok(mixes.some((m) => m.kind === 'genre' && m.label === 'Rock mix'));
  assert.ok(mixes.every((m) => library.some((t) => t.id === m.seedId)));
});

test('state store: playlist create carries validated initial tracks', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-pl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = audioState.createStore(path.join(dir, 'audio-state.json'));
  const pl = store.createPlaylist('Queue save', ['music:main:1', 'music:main:1', 'music:main:2']);
  assert.deepEqual(pl.trackIds, ['music:main:1', 'music:main:2'], 'deduped');
  assert.equal(store.createPlaylist('   '), null, 'blank name refused');
});

test('wiring: Now Playing, sheets, gestures, privacy classes, no prompt picker', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const audio = read('public/hub/audio.js');
  const css = read('public/hub/audio.css');
  for (const needle of ['openFull', 'np-backdrop', 'audio-sheet', 'playlistSheet',
    'queueSheet', 'menuSheet', 'sleepSheet', 'overflowSheet', 'startMix',
    'shareItem', 'downloadItem', 'attachQueueDrag', 'attachLongPress',
    'addSwipe', 'mixContinuation', 'document.body.append(bar)',
    'document.body.append(np)', 'mediaSession']) {
    assert.ok(audio.includes(needle), needle);
  }
  assert.ok(!audio.includes("prompt('Add to playlist"), 'prompt picker replaced');
  assert.ok(!audio.includes("prompt('Playlist name'"), 'prompt playlist create replaced');
  assert.ok(!audio.includes("prompt('Bookmark"), 'bookmark prompt replaced');
  // Privacy Live Show: every cover keeps the audio-cover class family the
  // classifier treats as music, and titles are plain text nodes.
  assert.match(audio, /class: 'audio-cover np-cover'/);
  assert.match(audio, /class: 'audio-cover np-backdrop'/);
  assert.match(audio, /class: 'audio-cover audio-row-cover'/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.audio-eq/);
  assert.match(css, /@keyframes audio-marquee/);
  assert.match(css, /\.np\{position:fixed/);
  // Lyrics render only when data exists.
  assert.match(audio, /npEls\.lyricsBtn\.hidden = !hasLyrics/);
});

const json = (s, body) => ({
  method: 'POST', headers: { ...s.headers, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('routes: create playlist with queue tracks, unknown ids dropped, lyrics passthrough', async (t) => {
  const nav = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-nav320-'));
  const kids = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-kids320-'));
  t.after(() => { fs.rmSync(nav, { recursive: true, force: true }); fs.rmSync(kids, { recursive: true, force: true }); });
  for (const [root, rel] of [[nav, 'Nova Example/First Light/Song 1.mp3'],
    [nav, 'Nova Example/First Light/Song 2.mp3'], [kids, 'Kids Example/Counting.mp3']]) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(1024, 5));
  }
  const s = await boot(t, {
    env: { NAVIDROME_MUSIC_DIR: nav, NAVIDROME_KIDS_DIR: kids },
    seed: (dataDir) => {
      fs.writeFileSync(path.join(dataDir, 'music.json'), JSON.stringify({
        lastScan: 0,
        tracks: [
          { id: 't1', lib: 'main', file: 'Nova Example/First Light/Song 1.mp3', filename: 'Song 1.mp3', title: 'Song 1', artists: ['Nova Example'], album: 'First Light', genres: ['Rock'], duration: 200, time: 2, lyrics: 'Invented first line\nInvented second line' },
          { id: 't2', lib: 'main', file: 'Nova Example/First Light/Song 2.mp3', filename: 'Song 2.mp3', title: 'Song 2', artists: ['Nova Example'], album: 'First Light', genres: ['Rock'], duration: 180, time: 3 },
          { id: 't3', lib: 'kids', file: 'Kids Example/Counting.mp3', filename: 'Counting.mp3', title: 'Counting', artists: ['Kids Example'], album: null, duration: 90, time: 1 },
        ],
      }));
    },
  });
  const list = await s.call('/api/hub/audio');
  assert.equal(list.status, 200);
  const t1 = list.body.tracks.find((x) => x.trackId === 't1');
  const t2 = list.body.tracks.find((x) => x.trackId === 't2');
  assert.match(t1.lyrics, /Invented first line/);
  assert.equal(t2.lyrics, null, 'no lyrics data, no lyrics button');
  const created = await s.call('/api/hub/audio/playlists', json(s, {
    action: 'create', name: 'Saved queue',
    trackIds: [t1.id, t2.id, 'music:main:ghost', 42],
  }));
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.result.trackIds, [t1.id, t2.id],
    'unknown and non-string ids dropped, known queue kept');
  const pickerAdd = await s.call('/api/hub/audio/playlists', json(s, {
    action: 'add', id: created.body.result.id, trackId: t1.id,
  }));
  assert.deepEqual(pickerAdd.body.playlists[0].trackIds, [t1.id, t2.id], 'no duplicate on re-add');
});
