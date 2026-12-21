'use strict';
// Audio players (3.1.4): library scan/grouping, listening-state store,
// queue model, and the /api/hub/audio routes against a real server with
// synthetic libraries. Live playback, lockscreen MediaSession and touch
// are the owner's hand-test; nothing here claims them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot } = require('./helpers/guard-server');
const audioLibrary = require('../audio-library');
const audioState = require('../audio-state');
const model = require('../public/hub/audio.js');

const put = (root, rel, body = 'audio') => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
};
function seedRoots(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-audio-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const roots = {
    audiobooks: path.join(root, 'audiobooks'),
    stories: path.join(root, 'stories'),
    audio: path.join(root, 'audio-other'),
  };
  put(roots.audiobooks, 'Ada Example/The Clockwork Sea/02 - Second Tide.m4a');
  put(roots.audiobooks, 'Ada Example/The Clockwork Sea/01 - First Tide.m4a');
  put(roots.audiobooks, 'Ada Example/The Clockwork Sea/cover.jpg', 'jpeg');
  put(roots.audiobooks, 'Ada Example/The Clockwork Sea/metadata.json',
    JSON.stringify({ authors: ['Ada Example'], title: 'The Clockwork Sea', narrators: ['Nia Narrator'], series: 'Sea Trilogy' }));
  put(roots.stories, 'Night Tales/The Lighthouse - 01 - Arrival.mp3');
  put(roots.stories, 'Night Tales/The Lighthouse - 02 - The Light.mp3');
  put(roots.stories, 'Night Tales/One Short Tale.mp3');
  put(roots.audio, 'Field Notes/Rain/rain.opus');
  return { root, roots };
}

test('scan: books grouped in reading order, stories grouped by episode', (t) => {
  const { roots } = seedRoots(t);
  const books = audioLibrary.scanBooks(roots);
  const book = books.find((b) => b.kind === 'audiobooks');
  assert.equal(book.title, 'The Clockwork Sea');
  assert.equal(book.narrator, 'Nia Narrator');
  assert.equal(book.series, 'Sea Trilogy');
  assert.deepEqual(book.parts.map((p) => p.title), ['First Tide', 'Second Tide']);
  assert.ok(book.cover.endsWith('cover.jpg'));
  const story = books.find((b) => b.title === 'The Lighthouse');
  assert.equal(story.kind, 'stories');
  assert.equal(story.author, 'Night Tales');
  assert.deepEqual(story.parts.map((p) => p.title), ['Arrival', 'The Light']);
  assert.ok(books.some((b) => b.title === 'One Short Tale' && b.parts.length === 1));
  assert.ok(books.some((b) => b.kind === 'audio'));
});

test('resolve: traversal, dotfiles and wrong kinds refused', (t) => {
  const { roots } = seedRoots(t);
  const ok = audioLibrary.resolveAudioFile(roots,
    'audiobooks:Ada Example/The Clockwork Sea/01 - First Tide.m4a');
  assert.ok(ok && ok.endsWith('.m4a'));
  assert.equal(audioLibrary.resolveAudioFile(roots, 'audiobooks:../stories/Night Tales/One Short Tale.mp3'), null);
  assert.equal(audioLibrary.resolveAudioFile(roots, 'audiobooks:Ada Example/The Clockwork Sea/metadata.json'), null);
  assert.equal(audioLibrary.resolveAudioFile(roots, 'adflix:whatever.mp3'), null);
  assert.ok(audioLibrary.resolveAudioFile(roots,
    'audiobooks:Ada Example/The Clockwork Sea/cover.jpg', { image: true }));
  assert.equal(audioLibrary.resolveAudioFile(roots,
    'audiobooks:Ada Example/The Clockwork Sea/cover.jpg'), null, 'image is not audio');
});

test('state store: liked, resume, finished threshold, bookmarks, playlists', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-audio-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = audioState.createStore(path.join(dir, 'audio-state.json'));
  store.update('music:main:1', { liked: true, played: true });
  assert.equal(store.get('music:main:1').liked, true);
  assert.equal(store.get('music:main:1').plays, 1);
  store.update('audiobooks:A/B/01.m4a', { position: 300, duration: 1000 });
  assert.equal(store.get('audiobooks:A/B/01.m4a').position, 300);
  store.update('audiobooks:A/B/01.m4a', { position: 990, duration: 1000 });
  assert.equal(store.get('audiobooks:A/B/01.m4a').finished, true);
  assert.equal(store.get('audiobooks:A/B/01.m4a').position, null);
  store.update('audiobooks:A/B/02.m4a', { bookmark: { at: 65, label: 'the twist' } });
  assert.deepEqual(store.get('audiobooks:A/B/02.m4a').bookmarks.map((b) => b.at), [65]);
  store.update('audiobooks:A/B/02.m4a', { removeBookmark: 65 });
  assert.equal(store.get('audiobooks:A/B/02.m4a'), null, 'empty row dropped');
  const pl = store.createPlaylist('Evening');
  store.playlistAction(pl.id, 'add', { trackId: 'music:main:1' });
  store.playlistAction(pl.id, 'add', { trackId: 'music:main:1' });
  assert.deepEqual(store.playlists()[0].trackIds, ['music:main:1'], 'no duplicates');
  store.playlistAction(pl.id, 'rename', { name: 'Night' });
  assert.equal(store.playlists()[0].name, 'Night');
  // Reload from disk: state survives (continue across devices).
  const again = audioState.createStore(path.join(dir, 'audio-state.json'));
  assert.equal(again.get('music:main:1').liked, true);
});

test('model: artists/albums grouping, search, book progress, queue stepping', () => {
  const tracks = [
    { id: 'music:main:1', title: 'Alpha', artists: ['The Examples'], album: 'First', cover: 'c1' },
    { id: 'music:main:2', title: 'Beta', artists: ['The Examples'], album: 'First' },
    { id: 'music:kids:3', title: 'Counting Song', artists: ['Kids Choir'], album: null },
  ];
  const artists = model.artistsFromTracks(tracks);
  assert.equal(artists.find((a) => a.name === 'The Examples').tracks.length, 2);
  assert.equal(model.albumsFromTracks(tracks).find((a) => a.name === 'Singles').tracks.length, 1);
  assert.equal(model.searchAudio(tracks, [], 'alpha').tracks.length, 1);
  const book = { parts: [{ id: 'p1' }, { id: 'p2' }] };
  const prog = model.bookProgress(book, {
    p1: { finished: true }, p2: { position: 500, duration: 1000, updatedAt: 5 },
  });
  assert.equal(prog.fraction, 0.75);
  assert.equal(prog.resumePart.id, 'p2');
  const q = [1, 2, 3];
  assert.equal(model.nextIndex(q, 2, {}), -1);
  assert.equal(model.nextIndex(q, 2, { repeat: 'all' }), 0);
  assert.equal(model.nextIndex(q, 1, { repeat: 'one' }), 1);
  assert.equal(model.nextIndex(q, 1, { repeat: 'one', manual: true }), 2);
  const order = model.shuffledOrder(3, 0, () => 0);
  assert.equal(order[0], 0);
  assert.deepEqual([...order].sort(), [0, 1, 2]);
  assert.equal(model.prevIndex(q, 0, {}), 0);
});

const json = (s, body) => ({
  method: 'POST', headers: { ...s.headers, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('routes: payload, range file, state gate, playlists, kids separation', async (t) => {
  const { roots } = seedRoots(t);
  const nav = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-nav-'));
  const kids = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-kids-'));
  t.after(() => { fs.rmSync(nav, { recursive: true, force: true }); fs.rmSync(kids, { recursive: true, force: true }); });
  put(nav, 'The Examples/First/Alpha.mp3', Buffer.alloc(4096, 7));
  put(kids, 'Kids Choir/Counting Song.mp3', Buffer.alloc(1024, 3));
  const s = await boot(t, {
    env: {
      AUDIOBOOKS_DIR: roots.audiobooks, AUDIO_STORIES_DIR: roots.stories,
      AUDIO_OTHER_DIR: roots.audio, NAVIDROME_MUSIC_DIR: nav, NAVIDROME_KIDS_DIR: kids,
    },
    seed: (dataDir) => {
      fs.writeFileSync(path.join(dataDir, 'music.json'), JSON.stringify({
        lastScan: 0,
        tracks: [
          { id: 't1', lib: 'main', file: 'The Examples/First/Alpha.mp3', filename: 'Alpha.mp3', title: 'Alpha', artists: ['The Examples'], album: 'First', duration: 200, time: 2 },
          { id: 't2', lib: 'kids', file: 'Kids Choir/Counting Song.mp3', filename: 'Counting Song.mp3', title: 'Counting Song', artists: ['Kids Choir'], album: null, duration: 90, time: 1 },
        ],
      }));
    },
  });
  const list = await s.call('/api/hub/audio');
  assert.equal(list.status, 200);
  assert.equal(list.body.tracks.length, 2);
  assert.equal(list.body.tracks.find((x) => x.trackId === 't2').lib, 'kids', 'kids stays labelled');
  const book = list.body.books.find((b) => b.kind === 'audiobooks');
  assert.equal(book.parts.length, 2);
  assert.ok(book.cover.startsWith('/api/hub/audio/cover'));
  // Range request on a book part and a music track.
  const part = book.parts[0];
  const ranged = await s.call(part.src, { headers: { ...s.headers, Range: 'bytes=0-3' } });
  assert.equal(ranged.status, 206, 'range supported');
  const track = list.body.tracks.find((x) => x.trackId === 't1');
  assert.equal((await s.call(track.src, { headers: { ...s.headers, Range: 'bytes=0-3' } })).status, 206);
  // Traversal and unknown ids refused.
  assert.equal((await s.call(`/api/hub/audio/file?id=${encodeURIComponent('audiobooks:../../etc/passwd.mp3')}`)).status, 404);
  assert.equal((await s.call('/api/hub/audio/state', json(s, { id: 'music:main:nope', liked: true }))).status, 404);
  const liked = await s.call('/api/hub/audio/state', json(s, { id: track.id, liked: true, played: true }));
  assert.equal(liked.body.state.liked, true);
  const resume = await s.call('/api/hub/audio/state', json(s, { id: part.id, position: 120, duration: 900 }));
  assert.equal(resume.body.state.position, 120);
  const created = await s.call('/api/hub/audio/playlists', json(s, { action: 'create', name: 'Evening' }));
  const plId = created.body.result.id;
  const added = await s.call('/api/hub/audio/playlists', json(s, { action: 'add', id: plId, trackId: track.id }));
  assert.deepEqual(added.body.playlists[0].trackIds, [track.id]);
  assert.equal((await s.call('/api/hub/audio/playlists',
    json(s, { action: 'add', id: plId, trackId: 'music:main:ghost' }))).status, 404);
  // Nothing audio-player leaks into the general counters/dashboard payloads
  // beyond the existing audio file count: books are not 18+ and carry no
  // adult fields.
  assert.ok(!JSON.stringify(list.body).includes('adflix'));
});

test('static: shell loads audio module, bar outside #view, log tab kept', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const shell = read('public/hub/index.html');
  assert.ok(shell.includes('/hub/audio.js'));
  assert.ok(shell.includes('/hub/audio.css'));
  const hub = read('public/hub/hub.js');
  assert.ok(hub.includes("id: 'books'"));
  assert.ok(hub.includes('Library log'), 'old music log kept as a tab');
  const audio = read('public/hub/audio.js');
  assert.ok(audio.includes('document.body.append(bar)'), 'persistent bar outside #view');
  assert.ok(audio.includes('mediaSession'));
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v42';/);
});
