'use strict';
// Grabbit 3.1 P9: Adflix studio/performer views. The backend has no
// studio or performer entity: GET /api/hub/adflix returns every film
// with its studio (folder name) and cast names, so the directories are
// aggregations of that loaded list (public/hub/adflix.js) rendered
// through the shared creator adapters. These tests pin the aggregation
// honesty (labelled counts, no invented follow/identity, empty kinds),
// the exact-match filters the player neighbour list shares, and the
// isolation wiring (18+ page gate, nothing in general surfaces).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FLIX = require('../public/hub/adflix');
const CR = require('../public/hub/shared/creators');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// Synthetic library, newest first as the server sends it.
const FILMS = [
  { id: 'adults/Studio A/one.mp4', studio: 'Studio A', title: 'One', year: 2024, date: '2024-06-25', actors: ['Jane Doe', 'John Roe', 'Jane Doe'], genres: ['Drama'], thumb: true, poster: true, mtime: 300 },
  { id: 'adults/Studio A/two.mp4', studio: 'Studio A', title: 'Two', year: 2022, date: null, actors: ['Jane Doe'], genres: ['Drama', 'Office'], thumb: false, poster: true, mtime: 200 },
  { id: 'adults/Studio B/three.mp4', studio: 'Studio B', title: 'Three', year: 2023, date: '2023-01-01', actors: ['Åsa Example'], genres: [], thumb: false, poster: false, mtime: 100 },
  { id: 'adults/loose.mp4', studio: null, title: 'Loose', year: null, date: null, actors: [], genres: [], thumb: false, poster: false, mtime: 50 },
];

test('studios aggregate from folder names with labelled data only', () => {
  const studios = FLIX.studiosFromFilms(FILMS);
  assert.deepEqual(studios.map((s) => s.name), ['Studio A', 'Studio B'], 'no fake studio for the loose film');
  const a = studios[0];
  assert.equal(a.films, 2);
  assert.deepEqual(a.related, [{ name: 'Jane Doe', films: 2 }, { name: 'John Roe', films: 1 }],
    'a cast name listed twice on one film counts once');
  assert.deepEqual(a.genres, [{ name: 'Drama', films: 2 }, { name: 'Office', films: 1 }]);
  assert.equal(a.yearFrom, 2022);
  assert.equal(a.yearTo, 2024);
  assert.equal(a.newestAt, 300);
  assert.deepEqual(a.cover, { id: 'adults/Studio A/one.mp4', thumb: true, poster: true },
    'cover is the newest film with a picture');
  assert.equal(studios[1].cover, null, 'no picture anywhere means no cover, not a guessed one');
});

test('performers aggregate from cast names; spellings stay separate', () => {
  const performers = FLIX.performersFromFilms(FILMS);
  assert.deepEqual(performers.map((p) => [p.name, p.films]),
    [['Jane Doe', 2], ['John Roe', 1], ['Åsa Example', 1]]);
  assert.deepEqual(performers[0].related, [{ name: 'Studio A', films: 2 }]);
  const variants = FLIX.performersFromFilms([
    { id: 'x/1.mp4', studio: 'S', title: 'A', actors: ['Jane Doe'] },
    { id: 'x/2.mp4', studio: 'S', title: 'B', actors: ['jane doe'] },
  ]);
  assert.equal(variants.length, 2, 'no identity merging is invented from names');
  assert.deepEqual(FLIX.performersFromFilms([{ id: 'x/3.mp4', studio: 'S', title: 'C', actors: [] }]), [],
    'a film without cast data names nobody');
});

test('directory search and sort run over the loaded entries', () => {
  const studios = FLIX.studiosFromFilms(FILMS);
  assert.deepEqual(FLIX.directoryView(studios, { q: 'jane' }).shown.map((s) => s.name), ['Studio A'],
    'search matches related performer names');
  const performers = FLIX.performersFromFilms(FILMS);
  assert.deepEqual(FLIX.directoryView(performers, { q: 'asa' }).shown.map((p) => p.name), ['Åsa Example'],
    'search is accent-folded');
  assert.deepEqual(FLIX.directoryView(performers, { sort: 'name' }).shown.map((p) => p.name),
    ['Åsa Example', 'Jane Doe', 'John Roe'], 'A-Z is accent-folded, like the P5 directory');
  assert.deepEqual(FLIX.directoryView(performers, { sort: 'films' }).shown.map((p) => p.name),
    ['Jane Doe', 'John Roe', 'Åsa Example'], 'most films first, stable ties');
  assert.deepEqual(FLIX.directoryView(performers, { sort: 'newest' }).shown.map((p) => p.name),
    ['Jane Doe', 'John Roe', 'Åsa Example']);
  assert.equal(FLIX.directoryView([], {}).emptyKind, 'empty');
  assert.equal(FLIX.directoryView(studios, { q: 'nothing' }).emptyKind, 'no-match',
    'a narrowed directory is never the all-empty state');
  assert.equal(FLIX.directoryView(studios, { sort: 'bogus' }).sort, 'films');
});

test('page view: own films, chips data, honest dead end', () => {
  const studio = FLIX.pageView(FILMS, 'studio', 'Studio A');
  assert.equal(studio.totalFilms, 2);
  assert.deepEqual(studio.films.map((f) => f.title), ['One', 'Two'], 'library order by default');
  assert.deepEqual(FLIX.pageView(FILMS, 'studio', 'Studio A', { sort: 'title' }).films.map((f) => f.title),
    ['One', 'Two']);
  assert.deepEqual(FLIX.pageView(FILMS, 'studio', 'Studio A', { q: 'two' }).films.map((f) => f.title), ['Two']);
  assert.equal(FLIX.pageView(FILMS, 'studio', 'Studio A', { q: 'zzz' }).emptyKind, 'no-match');
  const performer = FLIX.pageView(FILMS, 'performer', 'Jane Doe');
  assert.equal(performer.totalFilms, 2);
  assert.deepEqual(performer.entry.related, [{ name: 'Studio A', films: 2 }]);
  assert.equal(FLIX.pageView(FILMS, 'studio', 'Studio Z'), null, 'unknown studio is a dead end, not an empty page');
  assert.equal(FLIX.pageView(FILMS, 'performer', 'Nobody'), null);
  assert.equal(FLIX.pageView(FILMS, 'bogus', 'Studio A'), null);
});

test('film filter is exact for studio/actor and shared with the player list', () => {
  assert.deepEqual(FLIX.filterFilms(FILMS, { actor: 'Jane Doe' }).map((f) => f.title), ['One', 'Two']);
  assert.deepEqual(FLIX.filterFilms(FILMS, { actor: 'Jane' }), [], 'actor is an exact cast name, not a substring');
  assert.deepEqual(FLIX.filterFilms(FILMS, { studio: 'Studio A', q: 'office' }).map((f) => f.title), ['Two']);
  assert.deepEqual(FLIX.filterFilms(FILMS, { sort: 'year' }).map((f) => f.title),
    ['One', 'Three', 'Two', 'Loose']);
  assert.deepEqual(FLIX.filterFilms(null, {}), []);
});

test('fromAdflixStudio: adult, labelled counts, following unreported', () => {
  const entry = FLIX.studiosFromFilms(FILMS)[0];
  const vm = CR.fromAdflixStudio(entry, { coverUrl: '/api/hub/adflix/file?id=x&v=thumb' });
  assert.equal(vm.source, 'adflix-studio');
  assert.equal(vm.audience, 'adult');
  assert.equal(vm.status, 'adult');
  assert.equal(vm.following, null, 'no follow state exists to report');
  assert.deepEqual(vm.accounts, [], 'no identity is invented from a folder name');
  assert.equal(vm.href, '#/adflix/studio/Studio%20A');
  assert.equal(vm.coverUrl, '/api/hub/adflix/file?id=x&v=thumb');
  assert.deepEqual(vm.counts.map((c) => [c.key, c.label, c.value]), [
    ['adflix-films', 'Films in Adflix', 2],
    ['adflix-performers', 'Performers named', 2],
  ]);
  const bare = CR.fromAdflixStudio({ name: 'Studio B' }, { coverUrl: 'https://evil.example/x.jpg' });
  assert.deepEqual(bare.counts, [], 'an unreported count is omitted, never a fake zero');
  assert.equal(bare.coverUrl, null, 'a foreign cover URL is dropped');
});

test('fromAdflixPerformer: adult, labelled counts, following unreported', () => {
  const entry = FLIX.performersFromFilms(FILMS)[0];
  const vm = CR.fromAdflixPerformer(entry, {});
  assert.equal(vm.source, 'adflix-performer');
  assert.equal(vm.audience, 'adult');
  assert.equal(vm.following, null);
  assert.deepEqual(vm.accounts, [], 'no cross-app identity from a cast name');
  assert.equal(vm.href, '#/adflix/performer/Jane%20Doe');
  assert.deepEqual(vm.counts.map((c) => [c.key, c.label, c.value]), [
    ['adflix-films', 'Films in Adflix', 2],
    ['adflix-studios', 'Studios in Adflix', 1],
  ]);
  assert.deepEqual(CR.fromAdflixPerformer({ name: 'X', films: 1, related: [] }).counts.map((c) => c.key),
    ['adflix-films'], 'zero related studios is not shown as a count');
});

test('addresses, tabs and sub-route resolution', () => {
  assert.equal(FLIX.studioHref('Studio Å'), '#/adflix/studio/Studio%20%C3%85');
  assert.equal(FLIX.performerHref('Jane Doe'), '#/adflix/performer/Jane%20Doe');
  assert.equal(FLIX.filmsHref({ actor: 'Jane Doe' }), '#/adflix/films?actor=Jane+Doe');
  assert.equal(FLIX.filmsHref({}), '#/adflix/films');
  assert.deepEqual(FLIX.sectionTabs('studios').map((t) => [t.id, t.current]),
    [['home', false], ['films', false], ['studios', true], ['performers', false], ['genres', false], ['history', false], ['favourites', false], ['library', false], ['metadata', false]]);
  assert.deepEqual(FLIX.resolveSub([]), { view: 'home' });
  assert.deepEqual(FLIX.resolveSub(['studios']), { view: 'studios' });
  assert.deepEqual(FLIX.resolveSub(['performers']), { view: 'performers' });
  assert.deepEqual(FLIX.resolveSub(['studio', 'Studio A']), { view: 'studio', name: 'Studio A' });
  assert.deepEqual(FLIX.resolveSub(['performer', 'Jane Doe']), { view: 'performer', name: 'Jane Doe' });
  assert.deepEqual(FLIX.resolveSub(['bogus']), { view: 'home' }, 'unknown sub paths land on Home (3.1.3)');
  assert.deepEqual(FLIX.resolveSub(['studio']), { view: 'home' });
});

test('hub wiring: gated 18+ page, tabs, directories, player untouched', () => {
  const hub = read('public/hub/hub.js');
  assert.match(hub, /\{ id: 'adflix', label: 'Adflix 18\+', icon: 'media', group: '18', ownData: true, show: \(\) => !!\(state\.config && state\.config\.adflixLibrary\), view: viewAdflix \}/,
    'the one mounted-library gate still decides whether Adflix exists');
  assert.match(hub, /const FLIX = window\.GrabbitAdflix;/);
  assert.match(hub, /function viewAdflixDirectory\(kind\)/);
  assert.match(hub, /function viewAdflixPage\(kind, name, params\)/);
  assert.match(hub, /CR\.fromAdflixStudio\(entry, \{ coverUrl: filmCoverUrl\(entry\) \}\)/);
  // 3.1.2: a performer tile shows the performer's own picture
  // (override > .nfo thumb > .actors) or the initial disc, not a
  // film frame; studios keep the film-frame cover above.
  assert.match(hub, /CR\.fromAdflixPerformer\(entry, \{ coverUrl: performerImage\(entry\.name\) \}\)/);
  assert.match(hub, /CR\.creatorTileCard\(vm, \{/);
  assert.match(hub, /CR\.universalProfile\(\{/);
  // Film tiles keep the films-page address so the existing player opens
  // over the same filtered list; the player itself is not reworked.
  assert.match(hub, /tileQuery\.set\('studio', name\)/);
  assert.match(hub, /tileQuery\.set\('actor', name\)/);
  assert.match(hub, /const list = filmList\(r\.params\);/, 'player neighbour list still comes from filmList');
  assert.match(hub, /FLIX\.filterFilms\(state\.films \|\| \[\], \{/);
  assert.match(hub, /actor: params\.get\('actor'\) \|\| ''/);
  // Player navigation chips land on the new pages; genres keep search.
  assert.match(hub, /chips\(\(v\) => FLIX\.performerHref\(v\), it\.actors\)/);
  assert.match(hub, /href: FLIX\.studioHref\(it\.studio\)/);
  // Honest states: unavailable is not empty, loaded-list labelling.
  assert.match(hub, /Adflix unavailable:/);
  assert.match(hub, /Search and sorting run over this loaded list in your browser;/);
  assert.match(hub, /No follow state exists for Adflix studios\./);
});

test('isolation: nothing Adflix in general surfaces, shared file names no API', () => {
  const dashboard = read('public/hub/dashboard.js');
  assert.doesNotMatch(dashboard, /studio|performer/i, 'no studio/performer data on the dashboard');
  assert.doesNotMatch(read('nav-counters.js'), /adflix/i, 'no Adflix nav counter');
  const creators = read('public/hub/shared/creators.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(creators, /\/api\//, 'shared creators code names no module API');
  const model = read('public/hub/adflix.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(model, /fetch\(|localStorage|sessionStorage/, 'the view model loads and stores nothing');
});

test('shell: model loads before hub.js, service worker and revalidate carry it', () => {
  const html = read('public/hub/index.html');
  const at = html.indexOf('<script src="/hub/adflix.js"></script>');
  assert.ok(at > 0 && at < html.indexOf('<script src="/hub/hub.js"></script>'));
  const sw = read('public/sw.js');
  assert.match(sw, /const CACHE = 'grabbit-v55';/);
  assert.match(sw, /'\/hub\/adflix\.js',/);
  assert.match(read('server.js'), /'adflix\.js',/, 'the model file is revalidated like its neighbours');
});
