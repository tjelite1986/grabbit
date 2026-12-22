'use strict';
// Adflix 3.1.3 view model: home rows, genres, search groups, up next,
// queue ops, viewing-state lists. Synthetic films only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const FLIX = require('../public/hub/adflix');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

const FILMS = [
  { id: 's1/a.mp4', studio: 'Studio A', title: 'Alpha', year: 2024, runtime: 31, actors: ['Jane Example'], genres: ['Drama'], thumb: true, mtime: 400 },
  { id: 's1/b.mp4', studio: 'Studio A', title: 'Beta', year: 2023, runtime: 42, actors: ['John Example'], genres: ['Comedy'], thumb: true, mtime: 300 },
  { id: 's2/c.mp4', studio: 'Studio B', title: 'Gamma', year: 2024, runtime: 25, actors: ['Jane Example'], genres: ['Comedy'], thumb: false, poster: true, mtime: 200 },
  { id: 's3/d.mp4', studio: 'Studio C', title: 'Delta', year: 2022, runtime: 50, actors: ['Pat Example'], genres: ['Drama'], thumb: true, mtime: 100 },
  { id: 's4/e.mp4', studio: 'Studio D', title: 'Epsilon', year: 2021, runtime: 20, actors: [], genres: [], thumb: false, mtime: 50 },
];
const STATE = {
  's1/a.mp4': { favourite: true, seen: false, position: 300, duration: 1860, updatedAt: 30, watchedAt: 30, plays: 1 },
  's2/c.mp4': { favourite: false, seen: true, position: null, duration: 1500, updatedAt: 20, watchedAt: 20, plays: 2 },
  'gone.mp4': { favourite: true, seen: false, position: 100, duration: 600, updatedAt: 99, watchedAt: 99, plays: 1 },
};

test('tabs and routes cover every Adflix page', () => {
  assert.deepEqual(FLIX.sectionTabs('home').map((t) => t.id),
    ['home', 'films', 'studios', 'performers', 'genres', 'history', 'favourites', 'library', 'metadata']);
  assert.equal(FLIX.sectionTabs('watch').some((t) => t.current), false);
  assert.deepEqual(FLIX.resolveSub([]), { view: 'home' });
  assert.deepEqual(FLIX.resolveSub(['films']), { view: 'films' });
  assert.deepEqual(FLIX.resolveSub(['genres']), { view: 'genres' });
  assert.deepEqual(FLIX.resolveSub(['genre', 'Drama']), { view: 'genre', name: 'Drama' });
  assert.deepEqual(FLIX.resolveSub(['history']), { view: 'history' });
  assert.deepEqual(FLIX.resolveSub(['favourites']), { view: 'favourites' });
  assert.deepEqual(FLIX.resolveSub(['search']), { view: 'search' });
  assert.deepEqual(FLIX.resolveSub(['watch', 's1/a.mp4']), { view: 'watch', id: 's1/a.mp4' });
  assert.equal(FLIX.watchHref('s1/a b.mp4', { studio: 'Studio A' }),
    '#/adflix/watch/s1%2Fa%20b.mp4?studio=Studio+A');
  assert.equal(FLIX.genreHref('Sci Fi'), '#/adflix/genre/Sci%20Fi');
  assert.equal(FLIX.filmsHref({ genre: 'Drama' }), '#/adflix/films?genre=Drama');
});

test('genres aggregate and page like studios', () => {
  assert.deepEqual(FLIX.genresFromFilms(FILMS).map((g) => [g.name, g.films]),
    [['Drama', 2], ['Comedy', 2]]);
  const page = FLIX.pageView(FILMS, 'genre', 'Drama');
  assert.deepEqual(page.films.map((f) => f.title), ['Alpha', 'Delta']);
  assert.equal(FLIX.pageView(FILMS, 'genre', 'Nope'), null);
  assert.deepEqual(FLIX.filterFilms(FILMS, { genre: 'Dram' }), [], 'genre is exact');
});

test('state lists: continue, history, favourites; gone films dropped', () => {
  const lists = FLIX.stateLists(FILMS, STATE);
  assert.deepEqual(lists.continueWatching.map((f) => f.title), ['Alpha']);
  assert.deepEqual(lists.history.map((f) => f.title), ['Alpha', 'Gamma']);
  assert.deepEqual(lists.favourites.map((f) => f.title), ['Alpha']);
  assert.equal(FLIX.progressPct(STATE['s1/a.mp4']), 16);
  assert.equal(FLIX.progressPct(null), null);
  assert.equal(FLIX.isSeenAt(540, 600), true);
  assert.equal(FLIX.isSeenAt(539, 600), false);
});

test('home rows only when they have content', () => {
  const rows = FLIX.homeRows(FILMS, STATE);
  assert.deepEqual(rows.map((r) => r.id), ['continue', 'recent', 'favourites']);
  assert.deepEqual(FLIX.homeRows(FILMS, {}).map((r) => r.id), ['recent']);
  assert.deepEqual(FLIX.homeRows([], {}), []);
});

test('up next: studio, then performer, then genre, deterministic', () => {
  const next = FLIX.upNext(FILMS, FILMS[0]);
  assert.deepEqual(next.map((f) => f.title), ['Beta', 'Gamma', 'Delta', 'Epsilon']);
  assert.deepEqual(FLIX.upNext(FILMS, null), []);
});

test('search groups films, studios, performers, genres', () => {
  const r = FLIX.searchAll(FILMS, 'jane');
  assert.deepEqual(r.films.map((f) => f.title), ['Alpha', 'Gamma']);
  assert.deepEqual(r.performers.map((p) => p.name), ['Jane Example']);
  assert.deepEqual(FLIX.searchAll(FILMS, 'drama').genres.map((g) => g.name), ['Drama']);
  assert.deepEqual(FLIX.searchAll(FILMS, ''), { films: [], studios: [], performers: [], genres: [] });
});

test('queue ops keep current, clamp steps, dedupe adds', () => {
  let q = FLIX.makeQueue(['a', 'b', 'c', 'b'], 'b');
  assert.deepEqual(q, { ids: ['a', 'b', 'c'], index: 1 });
  q = FLIX.queueStep(q, 5);
  assert.equal(FLIX.queueCurrent(q), 'c');
  q = FLIX.queueMove(q, 2, 0);
  assert.deepEqual(q.ids, ['c', 'a', 'b']);
  assert.equal(FLIX.queueCurrent(q), 'c', 'reorder keeps the playing film');
  q = FLIX.queueRemove(q, 0);
  assert.equal(FLIX.queueCurrent(q), 'a', 'removing current lands on the next');
  assert.equal(FLIX.queueAdd(q, 'a'), q, 'no duplicates');
  assert.deepEqual(FLIX.queueAdd(q, 'd').ids, ['a', 'b', 'd']);
  assert.deepEqual(FLIX.shuffled(['a', 'b', 'c', 'd'], 'seed1'),
    FLIX.shuffled(['a', 'b', 'c', 'd'], 'seed1'), 'same seed, same order');
});

test('hub wiring: watch page, queue, state route, isolation', () => {
  const hub = read('public/hub/hub.js');
  assert.match(hub, /function viewAdflixHome/);
  assert.match(hub, /function viewAdflixWatch/);
  assert.match(hub, /function viewAdflixSearch/);
  assert.match(hub, /\/api\/hub\/adflix\/state/);
  assert.match(hub, /requestPictureInPicture/);
  assert.match(hub, /adflix-queue|filmQueue/);
  const server = read('server.js');
  assert.match(server, /app\.post\('\/api\/hub\/adflix\/state'/);
  assert.match(server, /adflix-state\.json/);
});
