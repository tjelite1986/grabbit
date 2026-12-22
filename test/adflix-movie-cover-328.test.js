'use strict';
// Adflix 3.2.8 movie covers: the FRONT cover is primary everywhere
// (Movies tab, library tiles, metadata candidates, video detail),
// the back cover is only a labelled fallback/secondary, movie cards
// are portrait 2:3 like TPDB, scenes stay landscape, and a v1
// performer cache (back-first tile images) migrates to stale so it
// refreshes automatically. Synthetic rows only; no live TPDB call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tpdb = require('../tpdb');
const performers = require('../adflix-performers');
const overrides = require('../adflix-overrides');
const FLIX = require('../public/hub/adflix.js');
const { boot } = require('./helpers/guard-server');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const FRONT = 'https://images.example.test/front-poster.jpg';
const WIDE = 'https://images.example.test/front-wide.jpg';
const BACK = 'https://images.example.test/back-cover.jpg';

test('cover selection: front wins over back in every field shape', () => {
  // Sizes objects: posters (portrait front) + background (wide front)
  // vs background_back/back_image (back).
  let c = performers.coverOf({
    posters: { full: FRONT, large: 'https://images.example.test/front-large.jpg' },
    background: { full: WIDE },
    background_back: { full: BACK },
    back_image: BACK,
  }, 'movie');
  assert.equal(c.imageUrl, FRONT, 'movie primary is the portrait front');
  assert.equal(c.frontUrl, FRONT);
  assert.equal(c.backUrl, BACK);
  assert.equal(c.backdropUrl, WIDE);
  assert.equal(c.coverSide, 'front');
  // Scene primary is the wide front, still never the back.
  c = performers.coverOf({
    posters: { full: FRONT }, background: { full: WIDE },
    background_back: { full: BACK },
  }, 'scene');
  assert.equal(c.imageUrl, WIDE);
  assert.equal(c.backUrl, BACK);
  // String spellings.
  c = performers.coverOf({ poster_image: FRONT, back_image: BACK }, 'movie');
  assert.equal(c.imageUrl, FRONT);
  c = performers.coverOf({ poster: FRONT, back_cover: BACK }, 'movie');
  assert.equal(c.imageUrl, FRONT);
  c = performers.coverOf({ front_image: FRONT, background_back: BACK }, 'movie');
  assert.equal(c.imageUrl, FRONT);
  assert.equal(c.backUrl, BACK, 'background_back as a plain string');
  // posters as an ordered array, with a back entry mixed in.
  c = performers.coverOf({
    posters: [
      { url: BACK, order: 1, side: 'back' },
      { url: FRONT, order: 2 },
    ],
  }, 'movie');
  assert.equal(c.imageUrl, FRONT, 'array back entry is not the front');
  assert.equal(c.backUrl, BACK);
  // posters object with front/back keys.
  c = performers.coverOf({ posters: { front: FRONT, back: BACK } }, 'movie');
  assert.equal(c.imageUrl, FRONT);
  assert.equal(c.backUrl, BACK);
  // Ambiguous `image`: front only when it differs from the back.
  c = performers.coverOf({ image: WIDE, back_image: BACK }, 'movie');
  assert.equal(c.imageUrl, WIDE);
  assert.equal(c.coverSide, 'front');
  c = performers.coverOf({ image: BACK, back_image: BACK }, 'movie');
  assert.equal(c.imageUrl, BACK);
  assert.equal(c.coverSide, 'back', 'image equal to the back is the back');
  assert.equal(c.frontUrl, null);
  // Back only: labelled fallback.
  c = performers.coverOf({ background_back: { large: BACK } }, 'movie');
  assert.equal(c.imageUrl, BACK);
  assert.equal(c.coverSide, 'back');
  // Same file front and back: one image, shown as front, no toggle.
  c = performers.coverOf({ poster_image: FRONT, back_image: FRONT }, 'movie');
  assert.equal(c.imageUrl, FRONT);
  assert.equal(c.coverSide, 'front');
  assert.equal(c.backUrl, null);
  // Nothing: honest nulls.
  c = performers.coverOf({}, 'movie');
  assert.deepEqual([c.imageUrl, c.frontUrl, c.backUrl, c.coverSide],
    [null, null, null, null]);
  // Our own stored shape re-enters unchanged.
  c = performers.coverOf({ frontUrl: FRONT, backUrl: BACK, posterUrl: FRONT }, 'movie');
  assert.equal(c.imageUrl, FRONT);
  assert.equal(c.backUrl, BACK);
});

test('candidate, filmography and detail rows carry front/back + performers', () => {
  const row = {
    id: 'movie-1', title: 'Synthetic Movie', type: 'Movie', date: '2023-05-01',
    duration: 5400, rating: 4.4, site: { name: 'Studio Example' },
    posters: { full: FRONT }, background: { full: WIDE },
    background_back: { full: BACK }, back_image: BACK,
    performers: [
      { name: 'Syn Star', parent: { name: 'Synthetic Star', extras: { gender: 'FEMALE' } } },
      { name: 'Synthetic Partner', gender: 'MALE' },
    ],
  };
  const cand = tpdb.sceneCandidate(row, 'movie');
  assert.equal(cand.imageUrl, FRONT);
  assert.equal(cand.backUrl, BACK);
  assert.equal(cand.coverSide, 'front');
  assert.deepEqual(cand.performers, [
    { name: 'Synthetic Star', gender: 'Female' },
    { name: 'Synthetic Partner', gender: 'Male' },
  ]);
  const detail = tpdb.performerDetail({
    id: 'perf-1', name: 'Synthetic Star', movies: [row],
    scenes: [{ ...row, id: 'scene-1', type: 'Scene', title: 'Synthetic Scene' }],
  });
  assert.equal(detail.movies[0].imageUrl, FRONT, 'Movies tab tile is the front');
  assert.equal(detail.movies[0].backUrl, BACK);
  assert.equal(detail.movies[0].performers[0].gender, 'Female');
  assert.equal(detail.scenes[0].imageUrl, WIDE, 'scene tile is the wide front');
  const video = tpdb.sceneDetail(row, 'movie');
  assert.equal(video.frontUrl, FRONT);
  assert.equal(video.backUrl, BACK);
  assert.equal(video.posterUrl, FRONT);
  assert.equal(video.backdropUrl, WIDE);
  assert.equal(tpdb.backdropOf(row), WIDE, 'backdropOf is front-only');
  assert.equal(tpdb.posterOf(row), FRONT);
});

test('cache migration: v1 detail goes stale, prefs keep, refresh shape is v2', () => {
  const v1 = {
    version: 1,
    details: {
      'Synthetic Star': {
        providerId: 'perf-1', fetchedAt: '2026-12-22T00:00:00.000Z',
        detail: {
          providerId: 'perf-1', name: 'Synthetic Star',
          movies: [{ kind: 'movie', providerId: 'movie-1', title: 'Synthetic Movie', imageUrl: BACK }],
          scenes: [],
        },
      },
    },
    prefs: { 'Synthetic Star': { favourite: true } },
  };
  const migrated = performers.normalise(v1);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.details['Synthetic Star'].fetchedAt, null,
    'stale: the next view refreshes from TPDB, no manual clear');
  assert.equal(migrated.details['Synthetic Star'].detail.movies[0].coverSide, 'legacy');
  assert.equal(migrated.prefs['Synthetic Star'].favourite, true, 'prefs untouched');
  const store = performers.createStore('/nonexistent/cache.json', {
    read: () => v1, write: () => {},
  });
  assert.equal(store.isFresh('Synthetic Star', 'perf-1'), false);
  // A v2 detail stays fresh inside the TTL.
  const v2 = performers.normalise({
    version: 2,
    details: {
      'Synthetic Star': {
        providerId: 'perf-1', fetchedAt: new Date().toISOString(),
        detail: {
          providerId: 'perf-1', name: 'Synthetic Star',
          movies: [{
            kind: 'movie', providerId: 'movie-1', title: 'Synthetic Movie',
            imageUrl: FRONT, frontUrl: FRONT, backUrl: BACK, coverSide: 'front',
          }],
        },
      },
    },
    prefs: {},
  });
  assert.ok(v2.details['Synthetic Star'].fetchedAt);
  assert.equal(v2.details['Synthetic Star'].detail.movies[0].imageUrl, FRONT);
});

test('overrides: front stored as primary, legacy image marked', () => {
  const row = overrides.sanitiseFilmOverride({
    providerId: 'movie-1', kind: 'movie', title: 'Synthetic Movie',
    frontUrl: FRONT, backUrl: BACK, posterUrl: FRONT, imageUrl: BACK,
  }, 'now');
  assert.equal(row.imageUrl, FRONT, 'even if the client sent the back as imageUrl');
  assert.equal(row.coverSide, 'front');
  assert.equal(row.backUrl, BACK);
  const legacy = overrides.normalise({
    version: 1,
    films: { f1: { providerId: 'movie-1', kind: 'movie', title: 'Synthetic Movie', imageUrl: BACK } },
    performers: {},
  });
  assert.equal(legacy.version, 2);
  assert.equal(legacy.films.f1.coverSide, 'legacy');
});

test('portrait movie cards: markup, overlay, chips, CSS; scenes landscape', () => {
  const hub = read('public/hub/hub.js');
  const css = read('public/hub/hub.css');
  assert.match(hub, /adflix-movie-card/, 'movie card class');
  assert.match(hub, /adflix-movie-poster/);
  assert.match(hub, /adflix-movie-overlay/, 'date/duration/studio overlay');
  assert.match(hub, /adflix-performer-chip \$\{FLIX\.genderClass/);
  assert.match(hub, /adflix-movie-grid/, 'responsive movie grid');
  assert.match(hub, /film-tile-movie/, 'library movie tiles portrait');
  assert.match(hub, /adflix-cover-toggle/, 'detail front/back toggle');
  assert.match(hub, /Front cover/);
  assert.match(hub, /Back cover/);
  assert.match(css, /\.adflix-filmography-poster\.adflix-movie-poster \{ aspect-ratio: 2 \/ 3;/);
  assert.match(css, /\.film-tile-movie \{ aspect-ratio: 2 \/ 3; \}/);
  assert.match(css, /\.adflix-filmography-poster \{[^}]*aspect-ratio: 16 \/ 9;/,
    'scenes stay landscape');
  assert.match(css, /\.adflix-movie-grid \{ grid-template-columns: repeat\(auto-fill, minmax\(150px, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 560px\) \{\n  \.adflix-movie-grid \{ grid-template-columns: repeat\(2,/,
    'phone grid');
  assert.match(css, /\.chip\.gender-female/);
  assert.match(css, /\.chip\.gender-male/);
  assert.equal(FLIX.genderClass('Female'), 'gender-female');
  assert.equal(FLIX.genderClass('Male'), 'gender-male');
  assert.equal(FLIX.genderClass('Transgender Female'), 'gender-trans');
  assert.equal(FLIX.genderClass(null), 'gender-unknown');
  assert.equal(FLIX.coverLabel('back'), 'Back cover only');
  assert.equal(FLIX.coverLabel('front'), null);
  const view = FLIX.candidateView({
    kind: 'movie', title: 'Synthetic Movie', image: '/img/front',
    backImage: '/img/back', coverSide: 'front',
  });
  assert.equal(view.isMovie, true);
  assert.equal(view.image, '/img/front');
  assert.equal(view.backImage, '/img/back');
});

test('version 3.2.11 and service-worker cache v56 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.11');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.11');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.11');
  assert.equal(lock.packages[''].version, '3.2.11');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v56';/);
});

const FILM_ID = 'adults/Studio Example/Synthetic Movie/Synthetic Movie.mp4';
test('server: confirmed movie override reports front cover side', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-328-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put(FILM_ID, 'film');
  put('adults/Studio Example/Synthetic Movie/Synthetic Movie.nfo', `<movie>
    <title>Synthetic Movie</title><year>2023</year>
    <actor><name>Synthetic Star</name></actor>
  </movie>`);
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });
  let r = await s.call('/api/hub/adflix/meta/confirm', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetType: 'film', target: FILM_ID,
      candidate: {
        providerId: 'movie-1', kind: 'movie', title: 'Synthetic Movie',
        year: 2023, studio: 'Studio Example', rating: 4.4,
        frontUrl: FRONT, backUrl: BACK, posterUrl: FRONT, imageUrl: BACK,
        coverSide: 'front', actors: ['Synthetic Star'],
      },
    }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.override.imageUrl, FRONT);
  r = await s.call('/api/hub/adflix');
  const item = r.body.items.find((i) => i.id === FILM_ID);
  assert.equal(item.override.kind, 'movie');
  assert.equal(item.overrideCoverSide, 'front');
  assert.equal(item.overrideBackImage, true);
  // Video detail without a TPDB key falls back to the override front.
  r = await s.call(`/api/hub/adflix/video?filmId=${encodeURIComponent(FILM_ID)}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.video.coverSide, 'front');
  assert.ok(r.body.video.front, 'front cover addressed through the proxy');
  assert.ok(r.body.video.back, 'back cover secondary');
  assert.notEqual(r.body.video.front, r.body.video.back);
});

const studios = require('../adflix-studios');
const LOGO = 'https://images.example.test/site-logo.png';
const BANNER = 'https://images.example.test/site-banner.jpg';

test('site candidate/detail: logo, short name, parent/network, counts', () => {
  const cand = tpdb.siteCandidate({
    id: 'site-1', _id: 9, slug: 'studio-example', name: 'Studio Example',
    short_name: 'SE', url: 'https://example.test/', rating: 4.6,
    logo: LOGO, background: { full: BANNER },
    parent: { name: 'Parent Example' }, network: { name: 'Network Example' },
  });
  assert.equal(cand.kind, 'studio');
  assert.equal(cand.logoUrl, LOGO);
  assert.equal(cand.imageUrl, LOGO);
  assert.equal(cand.bannerUrl, BANNER);
  assert.equal(cand.shortName, 'SE');
  const detail = tpdb.siteDetail({
    id: 'site-1', _id: 9, name: 'Studio Example', short_name: 'SE',
    logo: { full: LOGO }, rating: 4.6,
    parent: { name: 'Parent Example' }, network: { name: 'Network Example' },
    scenes_count: 321, movies_count: 45,
    movies: [{
      id: 'movie-1', title: 'Synthetic Movie', type: 'Movie',
      posters: { full: FRONT }, background_back: { full: BACK },
    }],
  });
  assert.equal(detail.counts.scenes, 321);
  assert.equal(detail.counts.movies, 45);
  assert.equal(detail.movies[0].imageUrl, FRONT, 'site movies front cover');
  assert.deepEqual(studios.infoRows(detail).map((r) => r.label),
    ['ID', 'Short name', 'Parent', 'Network']);
  const clean = studios.sanitiseDetail(detail);
  assert.equal(clean.logoUrl, LOGO);
  assert.equal(clean.movies[0].coverSide, 'front');
});

test('provider: site search, distinct scenes/movies by site_id, totals', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    if (u.pathname === '/sites') {
      return { ok: true, status: 200, json: async () => ({ data: [
        { id: 'site-1', _id: 9, name: 'Studio Example', short_name: 'SE', logo: LOGO },
        { id: 'site-2', _id: 10, name: 'Other Example', logo: LOGO },
      ] }) };
    }
    if (u.pathname === '/sites/site-1') {
      return { ok: true, status: 200, json: async () => ({ data: {
        id: 'site-1', _id: 9, name: 'Studio Example', logo: LOGO,
      } }) };
    }
    if (u.pathname === '/scenes' || u.pathname === '/movies') {
      assert.equal(u.searchParams.get('site_id'), '9');
      const kind = u.pathname === '/movies' ? 'Movie' : 'Scene';
      return { ok: true, status: 200, json: async () => ({
        data: [{ id: `${kind.toLowerCase()}-1`, title: `Synthetic ${kind}`, type: kind,
          posters: { full: FRONT }, background: { full: WIDE },
          background_back: { full: BACK } }],
        meta: { total: kind === 'Movie' ? 45 : 321, current_page: 1, last_page: 2 },
      }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const p = tpdb.createProvider({ fetchImpl, env: { TPDB_API_KEY: 'synthetic-key' } });
  const found = await p.searchSites('Studio Example');
  assert.equal(found.candidates[0].name, 'Studio Example');
  assert.equal(FLIX.isExactSiteSuggestion(found.candidates[0], 'studio example'), true);
  assert.equal(FLIX.isExactSiteSuggestion(found.candidates[1], 'Studio Example'), false);
  const detail = await p.siteDetail('site-1');
  assert.deepEqual(detail.counts, { scenes: 321, movies: 45 });
  assert.equal(detail.scenes[0].imageUrl, WIDE);
  assert.equal(detail.movies[0].imageUrl, FRONT);
  assert.notEqual(detail.scenes[0].providerId, detail.movies[0].providerId);
});

test('studio list view: search, letter filter, sort; logo card markup', () => {
  const entries = [
    { name: 'Studio Example', films: 12, related: [], newestAt: 3 },
    { name: 'Alpha Example', films: 30, related: [], newestAt: 1 },
    { name: '9 Example', films: 2, related: [], newestAt: 2 },
  ];
  const map = {
    'Studio Example': { linked: true, logo: true, rating: 4.6, favourite: true },
    'Alpha Example': { linked: false, logo: false, rating: null },
  };
  let view = FLIX.studioListView(entries, map, {});
  assert.equal(view.shown[0].name, 'Alpha Example', 'most films first');
  assert.deepEqual(view.letters, ['#', 'A', 'S']);
  view = FLIX.studioListView(entries, map, { letter: 'S' });
  assert.deepEqual(view.shown.map((c) => c.name), ['Studio Example']);
  assert.equal(view.shown[0].logo, true);
  view = FLIX.studioListView(entries, map, { sort: 'rating' });
  assert.equal(view.shown[0].name, 'Studio Example', 'rated first, unrated last');
  view = FLIX.studioListView(entries, map, { q: 'alpha' });
  assert.equal(view.shown.length, 1);
  const hub = read('public/hub/hub.js');
  const css = read('public/hub/hub.css');
  assert.match(hub, /adflix-studio-card/);
  assert.match(hub, /adflix-letter-filter/);
  assert.match(hub, /adflix-view-toggle/);
  assert.match(hub, /viewAdflixStudio/);
  assert.match(hub, /adflix-studio-hero/);
  assert.match(hub, /Exact name match/);
  assert.match(css, /\.adflix-studio-logo \{/);
  assert.match(css, /object-fit: contain/);
  assert.match(css, /\.adflix-studio-grid \{/);
  assert.match(css, /\.adflix-studio-list-row \{/);
});

test('server: link studio to site, payload, prefs, unlink restores local', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-studio-328-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put(FILM_ID, 'film');
  put('adults/Studio Example/Synthetic Movie/Synthetic Movie.nfo',
    '<movie><title>Synthetic Movie</title><year>2023</year></movie>');
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });
  let r = await s.call('/api/hub/adflix/studio?name=Studio%20Example');
  assert.equal(r.status, 200);
  assert.equal(r.body.linked, false);
  assert.deepEqual(r.body.libraryFilmIds, [FILM_ID]);
  r = await s.call('/api/hub/adflix/meta/confirm', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetType: 'studio', target: 'Studio Example',
      candidate: {
        providerId: 'site-1', numericId: 9, kind: 'studio',
        name: 'Studio Example', shortName: 'SE', rating: 4.6,
        url: 'https://example.test/', logoUrl: LOGO, bannerUrl: BANNER,
        parent: 'Parent Example', network: 'Network Example',
      },
    }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.override.logoUrl, LOGO);
  r = await s.call('/api/hub/adflix');
  assert.equal(r.body.studios['Studio Example'].linked, true);
  assert.equal(r.body.studios['Studio Example'].logo, true);
  assert.equal(r.body.studios['Studio Example'].rating, 4.6);
  r = await s.call('/api/hub/adflix/studio?name=Studio%20Example');
  assert.equal(r.body.linked, true);
  assert.equal(r.body.siteName, 'Studio Example');
  assert.ok(r.body.logoImage.includes('studio-image'));
  assert.ok(r.body.infoRows.some((row) => row.label === 'Short name'));
  // Filmography for a linked studio without a key: honest refusal.
  r = await s.call('/api/hub/adflix/studio/filmography?name=Studio%20Example&kind=movies&page=1');
  assert.equal(r.status, 503);
  // Prefs persist; unlink restores the local studio, prefs stay.
  r = await s.call('/api/hub/adflix/studio/prefs', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Studio Example', favourite: true, userRating: 5 }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.studio.favourite, true);
  r = await s.call('/api/hub/adflix/meta/unlink', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetType: 'studio', target: 'Studio Example' }),
  });
  assert.equal(r.body.removed, true);
  r = await s.call('/api/hub/adflix/studio?name=Studio%20Example');
  assert.equal(r.body.linked, false);
  assert.equal(r.body.favourite, true, 'local prefs survive unlink');
  assert.equal(r.body.logoImage, null);
  r = await s.call('/api/hub/adflix/studio?name=Nope%20Example');
  assert.equal(r.status, 404);
});
