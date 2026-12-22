'use strict';
// Adflix performers 3.2.6: TPDB performer detail parsing (stubbed,
// synthetic rows only), detail cache TTL, picture priority, list
// sort/filter, page data shaping, exact owned matching,
// favourite/follow/own-rating/primary prefs, sites sanitisation, and
// the server routes end to end with no TPDB key configured (honest
// not-configured, no request). No live TPDB call anywhere.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tpdb = require('../tpdb');
const performers = require('../adflix-performers');
const FLIX = require('../public/hub/adflix.js');
const { boot } = require('./helpers/guard-server');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('provider parses a performer detail defensively (extra, posters, sites, filmography)', () => {
  const detail = tpdb.performerDetail({
    id: 'perf-syn-1',
    name: 'Synthetic Star',
    image: 'https://images.example.test/star/main.jpg',
    posters: [
      { url: 'https://images.example.test/star/two.jpg' },
      'http://insecure.example.test/star/three.jpg',
      { full: 'https://images.example.test/star/main.jpg' },
    ],
    gallery: [{ src: 'https://images.example.test/star/four.jpg' }],
    description: '<p>A <b>synthetic</b> biography.</p>',
    extra: {
      gender: 'Female', birthday: '1992-03-04', birth_place: 'Example Town',
      nationality: 'Swedish', ethnicity: 'Example', career_start: 2015,
      height: 170, weight: 60, bust: '34B', waist: '24', hips: '34',
      hair_color: 'Brown', eye_color: 'Green', tattoos: 'Small star',
      piercings: 'Ears', rating: 92,
    },
    aliases: [{ name: 'Syn Star' }, 'S. Star'],
    sites: [
      { name: 'ExampleSite', url: 'https://example.test/star' },
      { name: 'Insecure', url: 'http://example.test/star' },
      'https://social.example.test/star',
      { name: 'Dupe', url: 'https://example.test/star' },
      { name: 'Creds', url: 'https://user:pass@example.test/star' },
    ],
    scenes: [
      { id: 'scene-syn-1', title: 'Synthetic Scene One', date: '2024-01-02', site: { name: 'Studio Example' }, image: 'https://images.example.test/scenes/one.jpg' },
      { title: 'Idless Synthetic Scene', year: 2023 },
      { id: 'scene-syn-1', title: 'Synthetic Scene One' },
      { id: 'x' },
    ],
    movies_count: 12,
  });
  assert.equal(detail.providerId, 'perf-syn-1');
  assert.equal(detail.bio, 'A synthetic biography.', 'markup stripped');
  assert.equal(detail.rating, 4.6, 'a 0-100 score reads as five stars');
  assert.deepEqual(detail.images, [
    'https://images.example.test/star/main.jpg',
    'https://images.example.test/star/two.jpg',
    'https://images.example.test/star/four.jpg',
  ], 'https only, deduped, image + posters + gallery');
  assert.equal(detail.birthplace, 'Example Town');
  assert.equal(detail.career, '2015-present');
  assert.equal(detail.height, '170 cm');
  assert.equal(detail.weight, '60 kg');
  assert.equal(detail.measurements, '34B-24-34', 'parts compose');
  assert.equal(detail.hair, 'Brown');
  assert.equal(detail.eyes, 'Green');
  assert.deepEqual(detail.aliases, ['Syn Star', 'S. Star']);
  assert.deepEqual(detail.sites, [
    { name: 'ExampleSite', url: 'https://example.test/star' },
    { name: 'social.example.test', url: 'https://social.example.test/star' },
  ], 'https only, no credentials, deduped');
  assert.equal(detail.scenes.length, 2, 'dupe and titleless rows dropped');
  assert.equal(detail.scenes[0].studio, 'Studio Example');
  assert.equal(detail.scenes[1].providerId, null, 'idless rows keep their title');
  assert.deepEqual(detail.counts, { scenes: 2, movies: 12 });
});

test('detail parser: variant field names, counts-only, nothing invented', () => {
  const detail = tpdb.performerDetail({
    id: 7, name: 'Variant Example',
    extra: {
      date_of_birth: '1988-12-01', place_of_birth: 'Variant Town',
      country: 'Norway', race: 'Example', years_active: '2010-2020',
      measurements: '36-26-36', hair: 'Black', eyes: 'Blue',
      total_scenes: 40, total_movies: 3,
    },
    links: [{ label: 'Link Site', href: 'https://links.example.test/variant' }],
    filmography: { movies: [{ id: 'm1', title: 'Variant Film', release_date: '2020-05-06' }] },
  });
  assert.equal(detail.providerId, '7');
  assert.equal(detail.birthday, '1988-12-01');
  assert.equal(detail.birthplace, 'Variant Town');
  assert.equal(detail.nationality, 'Norway');
  assert.equal(detail.career, '2010-2020');
  assert.equal(detail.measurements, '36-26-36');
  assert.deepEqual(detail.sites, [{ name: 'Link Site', url: 'https://links.example.test/variant' }]);
  assert.equal(detail.movies[0].year, 2020);
  assert.deepEqual(detail.counts, { scenes: 40, movies: 3 });
  assert.equal(detail.bio, null, 'absent stays absent');
  assert.equal(detail.rating, null);
  assert.equal(detail.tattoos, null);
  assert.equal(tpdb.performerDetail({ name: 'No id' }), null);
  assert.equal(tpdb.performerDetail(null), null);
});

test('provider detail fetch: envelope shapes, filmography sub-resources, 429 stops', async () => {
  const calls = [];
  const stub = (routes) => async (url) => {
    calls.push(String(url));
    const { pathname } = new URL(url);
    const route = routes[pathname];
    if (!route) return { ok: false, status: 404, json: async () => ({}) };
    return {
      ok: route.status === undefined || route.status < 300,
      status: route.status || 200,
      json: async () => route.body,
    };
  };
  const env = { TPDB_API_KEY: 'test-key-not-a-real-credential' };
  // Detail without filmography: sub-resources tried once each; the
  // movies 404 is simply "none reported".
  let p = tpdb.createProvider({
    env,
    fetchImpl: stub({
      '/performers/perf-syn-1': { body: { data: { id: 'perf-syn-1', name: 'Synthetic Star' } } },
      '/performers/perf-syn-1/scenes': { body: { data: [{ id: 's1', title: 'Synthetic Scene' }] } },
    }),
  });
  const detail = await p.performerDetail('perf-syn-1');
  assert.equal(detail.scenes.length, 1);
  assert.deepEqual(detail.movies, []);
  assert.equal(calls.length, 3);
  // Detail with embedded filmography still fetches both first pages
  // (3.2.7: true totals + distinct scenes/movies endpoints).
  calls.length = 0;
  p = tpdb.createProvider({
    env,
    fetchImpl: stub({
      '/performers/perf-syn-1': {
        body: {
          id: 'perf-syn-1', name: 'Synthetic Star',
          scenes: [{ id: 's1', title: 'Synthetic Scene' }],
          movies: [{ id: 'm1', title: 'Synthetic Film' }],
        },
      },
    }),
  });
  await p.performerDetail('perf-syn-1');
  assert.equal(calls.length, 3);
  // A 429 on a sub-resource stops everything (no retry loop).
  calls.length = 0;
  p = tpdb.createProvider({
    env,
    fetchImpl: stub({
      '/performers/perf-syn-1': { body: { data: { id: 'perf-syn-1', name: 'Synthetic Star' } } },
      '/performers/perf-syn-1/scenes': { status: 429, body: {} },
    }),
  });
  await assert.rejects(p.performerDetail('perf-syn-1'),
    (e) => e instanceof tpdb.TpdbError && e.code === 'rate-limited');
  assert.equal(calls.length, 2, 'stopped at the 429');
  // No key: honest not-configured, zero requests.
  calls.length = 0;
  p = tpdb.createProvider({ env: {}, fetchImpl: stub({}) });
  await assert.rejects(p.performerDetail('perf-syn-1'),
    (e) => e.code === 'not-configured' && /TPDB_API_KEY/.test(e.message));
  assert.equal(calls.length, 0);
});

test('detail cache: TTL, provider change, prefs, unlink clearing', () => {
  let now = Date.parse('2026-12-21T00:00:00Z');
  let stored = null;
  const store = performers.createStore('/unused.json', {
    read: () => stored,
    write: (f, v) => { stored = JSON.parse(JSON.stringify(v)); },
    now: () => now,
  });
  const detail = tpdb.performerDetail({ id: 'p1', name: 'Synthetic Star', rating: 4.5 });
  store.putDetail('Synthetic Star', detail);
  assert.equal(store.isFresh('Synthetic Star', 'p1'), true);
  assert.equal(store.isFresh('Synthetic Star', 'other'), false, 'a different record is stale at once');
  now += performers.DETAIL_TTL_MS + 1;
  assert.equal(store.isFresh('Synthetic Star', 'p1'), false, 'past the TTL is stale');
  // Prefs survive a detail clear except a TPDB primary picture.
  store.updatePrefs('Synthetic Star', {
    favourite: true, following: true, userRating: 5,
    primaryImage: 'tpdb:https://images.example.test/star/main.jpg',
  });
  assert.deepEqual(store.prefs('Synthetic Star'), {
    favourite: true, following: true, userRating: 5,
    primaryImage: 'tpdb:https://images.example.test/star/main.jpg',
  });
  store.clearDetail('Synthetic Star');
  assert.equal(store.detail('Synthetic Star'), null);
  assert.deepEqual(store.prefs('Synthetic Star'), {
    favourite: true, following: true, userRating: 5, primaryImage: null,
  }, 'local prefs stay, TPDB primary goes');
  // Sanitisation: bad ratings and arbitrary primary URLs dropped.
  assert.deepEqual(performers.sanitisePrefs({ userRating: 9, primaryImage: 'https://evil.example.test/x.jpg' }), {
    favourite: false, following: false, userRating: null, primaryImage: null,
  });
  assert.equal(performers.sanitisePrefs({ primaryImage: 'tpdb:http://insecure.example.test/x.jpg' }).primaryImage, null);
});

test('picture priority: primary > .nfo > .actors > TPDB > initial', () => {
  const all = { nfo: true, actors: true, tpdb: 'https://images.example.test/a.jpg', tpdbUrls: ['https://images.example.test/a.jpg', 'https://images.example.test/b.jpg'] };
  assert.deepEqual(performers.resolveImageTier(all, 'tpdb:https://images.example.test/b.jpg'),
    { tier: 'primary', source: 'tpdb', url: 'https://images.example.test/b.jpg' });
  assert.deepEqual(performers.resolveImageTier(all, 'actors'), { tier: 'primary', source: 'actors' });
  assert.equal(performers.resolveImageTier(all, null).tier, 'nfo');
  assert.equal(performers.resolveImageTier({ actors: true, tpdb: all.tpdb }, null).tier, 'actors');
  assert.equal(performers.resolveImageTier({ tpdb: all.tpdb }, null).tier, 'tpdb');
  assert.equal(performers.resolveImageTier({}, null).tier, null, 'initial disc');
  // A primary pointing at a vanished source falls through, never breaks.
  assert.equal(performers.resolveImageTier(all, 'tpdb:https://images.example.test/gone.jpg').tier, 'nfo');
  assert.equal(performers.resolveImageTier({ actors: true }, 'nfo').tier, 'actors');
});

test('owned matching is exact: provider id, else exact title (+year agreement)', () => {
  const owned = [
    { id: 'a.mp4', title: 'Synthetic Scene One', year: 2024, override: { providerId: 'scene-1', kind: 'scene' } },
    { id: 'b.mp4', title: 'Café Nights!', year: 2023, override: null },
    { id: 'c.mp4', title: 'Synthetic Scene One Returns', year: 2025, override: null },
  ];
  const rows = performers.matchOwned([
    { kind: 'scene', providerId: 'scene-1', title: 'Renamed Entirely', year: 1999 },
    { kind: 'scene', providerId: 'scene-9', title: 'cafe nights', year: 2023 },
    { kind: 'scene', providerId: null, title: 'Cafe Nights', year: 2020 },
    { kind: 'scene', providerId: null, title: 'Synthetic Scene', year: 2024 },
    { kind: 'movie', providerId: null, title: 'Synthetic Scene One Returns', year: null },
  ], owned);
  assert.equal(rows[0].ownedFilmId, 'a.mp4', 'provider id wins over title/year');
  assert.equal(rows[1].ownedFilmId, 'b.mp4', 'exact folded title + same year');
  assert.equal(rows[2].ownedFilmId, null, 'same title, different known year: no match');
  assert.equal(rows[3].ownedFilmId, null, 'substring is not a match');
  assert.equal(rows[4].ownedFilmId, 'c.mp4', 'exact title, unknown year still matches');
  assert.deepEqual(performers.collectionShare(3, 12), { owned: 3, total: 12, pct: 25 });
  assert.equal(performers.collectionShare(3, null), null, 'no total, no percentage');
  assert.equal(performers.collectionShare(3, 0), null);
});

test('list view: cards, search, filters, sorts (rating/recent last when unknown)', () => {
  const entries = [
    { name: 'Synthetic Star', films: 4, related: [{ name: 'Studio Example', films: 4 }], newestAt: 300 },
    { name: 'Second Example', films: 9, related: [], newestAt: 100 },
    { name: 'Third Example', films: 1, related: [], newestAt: 200 },
  ];
  const map = {
    'Synthetic Star': {
      image: 'nfo', override: { providerId: 'p1', rating: 4.6, nationality: 'Swedish', gender: 'Female', birthday: '1992-03-04', aliases: ['Syn Star'] },
      detail: null, favourite: true, following: false, userRating: null,
    },
    'Second Example': { image: null, override: null, detail: null, favourite: false, following: true, userRating: 3 },
    'Third Example': { image: 'actors', override: null, detail: null, favourite: false, following: false, userRating: null },
  };
  const byFilms = FLIX.performerListView(entries, map, {});
  assert.deepEqual(byFilms.shown.map((c) => c.name),
    ['Second Example', 'Synthetic Star', 'Third Example']);
  const star = byFilms.shown.find((c) => c.name === 'Synthetic Star');
  assert.equal(star.rating, 4.6);
  assert.equal(star.country, 'Swedish');
  assert.equal(star.linked, true);
  assert.ok(star.age >= 33 && star.age <= 35);
  assert.deepEqual(FLIX.performerListView(entries, map, { sort: 'rating' }).shown.map((c) => c.name),
    ['Synthetic Star', 'Second Example', 'Third Example'], 'unknown rating sorts last');
  assert.deepEqual(FLIX.performerListView(entries, map, { sort: 'recent' }).shown.map((c) => c.name),
    ['Synthetic Star', 'Third Example', 'Second Example']);
  assert.deepEqual(FLIX.performerListView(entries, map, { sort: 'name' }).shown.map((c) => c.name),
    ['Second Example', 'Synthetic Star', 'Third Example']);
  assert.deepEqual(FLIX.performerListView(entries, map, { filter: 'favourites' }).shown.map((c) => c.name),
    ['Synthetic Star']);
  assert.deepEqual(FLIX.performerListView(entries, map, { filter: 'following' }).shown.map((c) => c.name),
    ['Second Example']);
  assert.deepEqual(FLIX.performerListView(entries, map, { filter: 'linked' }).shown.map((c) => c.name),
    ['Synthetic Star']);
  assert.deepEqual(FLIX.performerListView(entries, map, { filter: 'picture' }).shown.map((c) => c.name),
    ['Synthetic Star', 'Third Example']);
  assert.deepEqual(FLIX.performerListView(entries, map, { q: 'syn star' }).shown.map((c) => c.name),
    ['Synthetic Star'], 'alias search');
  assert.equal(FLIX.performerListView(entries, map, { q: 'nothing' }).emptyKind, 'no-match');
  assert.equal(FLIX.performerListView([], map, {}).emptyKind, 'empty');
});

test('page shaping: stars, filmography paging/search, sites, info, tabs', () => {
  assert.deepEqual(FLIX.stars(4.6), ['full', 'full', 'full', 'full', 'half']);
  assert.equal(FLIX.starText(5), '★★★★★');
  assert.equal(FLIX.stars(null), null, 'unknown rating shows no stars');
  assert.equal(FLIX.stars(0), null);
  const rows = Array.from({ length: 30 }, (_, i) => ({
    title: `Synthetic Scene ${i + 1}`, year: 2020 + (i % 5), studio: 'Studio Example',
    ownedFilmId: i < 3 ? `film-${i}.mp4` : null,
  }));
  const page = FLIX.filmographyView(rows, { shown: 24 });
  assert.equal(page.shown.length, 24);
  assert.equal(page.hasMore, true);
  assert.equal(page.owned, 3);
  assert.equal(FLIX.filmographyView(rows, { q: 'scene 7' }).matched, 1);
  assert.equal(FLIX.filmographyView([], {}).emptyKind, 'empty');
  const sites = Array.from({ length: 9 }, (_, i) => ({ name: `Site ${i}`, url: `https://example.test/${i}` }));
  sites.push({ name: 'Bad', url: 'http://example.test/bad' });
  assert.equal(FLIX.sitesView(sites, {}).shown.length, 6);
  assert.equal(FLIX.sitesView(sites, {}).hasMore, true);
  assert.equal(FLIX.sitesView(sites, { expanded: true }).shown.length, 9, 'http dropped');
  const info = FLIX.infoRows({
    gender: 'Female', birthday: '1992-03-04', nationality: 'Swedish',
    aliases: ['Syn Star'], tattoos: null,
  }, new Date('2026-12-21T00:00:00Z'));
  assert.deepEqual(info.map((r) => r.label), ['Gender', 'Birthday', 'Nationality', 'Aliases']);
  assert.match(info[1].value, /age 34/);
  assert.deepEqual(FLIX.performerTabs({ linked: false, libraryCount: 2 }).map((t) => t.id),
    ['library', 'info', 'accounts']);
  assert.deepEqual(FLIX.performerTabs({ linked: true, libraryCount: 2, scenesCount: 40, moviesCount: 3 })
    .map((t) => t.id), ['library', 'scenes', 'movies', 'info', 'accounts']);
});

test('static UI: portrait cards, gallery/lightbox, tabs, privacy classes, no hotlinks', () => {
  const hub = read('public/hub/hub.js');
  const css = read('public/hub/hub.css');
  assert.match(hub, /adflix-performer-card creator-tile-card/);
  assert.match(hub, /adflix-rating-badge/);
  assert.match(hub, /viewAdflixPerformer/);
  assert.match(hub, /adflix-gallery-item creator-face/);
  assert.match(hub, /Set as primary picture/);
  assert.match(hub, /In your library/);
  assert.match(hub, /Not in your library/);
  assert.match(hub, /Refresh from TPDB/);
  assert.match(hub, /Find on TPDB/);
  assert.match(hub, /'data-kind': 'avatar'/);
  assert.ok(!/download/i.test(hub.slice(hub.indexOf('function filmographyPanelFor'),
    hub.indexOf('Adflix performer page'))),
    'filmography offers no download automation');
  assert.match(css, /\.adflix-performer-portrait \{[^}]*aspect-ratio: 3 \/ 4/);
  assert.match(css, /\.adflix-performer-portrait img \{[^}]*object-fit: cover/);
  assert.match(css, /\.adflix-gallery-item img \{[^}]*object-fit: cover/);
  assert.match(css, /\.adflix-lightbox img \{[^}]*object-fit: contain/);
  assert.match(css, /privacy-placeholder/);
  const server = read('server.js');
  assert.match(server, /\/api\/hub\/adflix\/performer'/);
  assert.match(server, /\/api\/hub\/adflix\/performer\/refresh/);
  assert.match(server, /\/api\/hub\/adflix\/performer\/prefs/);
  assert.match(server, /adflix-performer-cache\.json/);
});

test('version 3.2.17 and service-worker cache v62 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.17');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.17');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.17');
  assert.equal(lock.packages[''].version, '3.2.17');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v62';/);
  assert.match(read('public/sw.js'), /v51: 3\.2\.6 Adflix performers/);
});

// --- Server routes with a synthetic library, no TPDB key --------------
const FILM_ID = 'adults/Studio Example/Synthetic Scene One/Synthetic Scene One.mp4';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
function seedLibrary(root) {
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put(FILM_ID, 'film');
  put('adults/Studio Example/Synthetic Scene One/Synthetic Scene One.nfo', `<movie>
    <title>Synthetic Scene One</title><year>2024</year>
    <actor><name>Synthetic Star</name><thumb>faces/star.jpg</thumb></actor>
    <actor><name>Second Example</name></actor>
  </movie>`);
  put('adults/Studio Example/Synthetic Scene One/faces/star.jpg', JPEG);
  put('.actors/Synthetic Star.jpg', JPEG);
  return flix;
}
const jsonPost = (s, body) => ({
  method: 'POST',
  headers: { ...s.headers, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('server: performer payload, prefs, primary validation, refresh honesty, unlink', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-326-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });

  // Unlinked payload: library data only, honest TPDB state.
  let r = await s.call('/api/hub/adflix/performer?name=Synthetic%20Star');
  assert.equal(r.status, 200);
  assert.equal(r.body.linked, false);
  assert.equal(r.body.tpdbConfigured, false);
  assert.equal(r.body.image, 'nfo', '.nfo outranks .actors');
  assert.deepEqual(r.body.libraryFilmIds, [FILM_ID]);
  assert.deepEqual(r.body.gallery.map((g) => g.key), ['nfo', 'actors']);
  assert.deepEqual(r.body.scenes, []);
  r = await s.call('/api/hub/adflix/performer?name=Not%20Named');
  assert.equal(r.status, 404);

  // Prefs: favourite/follow/own rating/primary, persisted in data dir.
  r = await s.call('/api/hub/adflix/performer/prefs',
    jsonPost(s, { name: 'Synthetic Star', favourite: true, following: true, userRating: 5, primaryImage: 'actors' }));
  assert.equal(r.status, 200);
  assert.equal(r.body.performer.image, 'primary');
  assert.equal(r.body.performer.favourite, true);
  const cacheFile = s.readJson('adflix-performer-cache.json');
  assert.equal(cacheFile.prefs['Synthetic Star'].primaryImage, 'actors');
  assert.equal(fs.existsSync(path.join(flix, 'adflix-performer-cache.json')), false,
    'library stays read-only');
  // Primary must name an existing picture; arbitrary URLs refused.
  r = await s.call('/api/hub/adflix/performer/prefs',
    jsonPost(s, { name: 'Synthetic Star', primaryImage: 'tpdb:https://evil.example.test/x.jpg' }));
  assert.equal(r.status, 400);
  r = await s.call('/api/hub/adflix/performer/prefs',
    jsonPost(s, { name: 'Synthetic Star', userRating: 9 }));
  assert.equal(r.status, 400);
  r = await s.call('/api/hub/adflix/performer/prefs',
    jsonPost(s, { name: 'Not Named', favourite: true }));
  assert.equal(r.status, 404);

  // Gallery tiers serve; the tpdb/filmography sources are allowlisted.
  r = await s.call('/api/hub/adflix/performer-image?name=Synthetic%20Star&source=actors');
  assert.equal(r.status, 200);
  r = await s.call(`/api/hub/adflix/performer-image?name=Synthetic%20Star&source=tpdb&url=${encodeURIComponent('https://evil.example.test/x.jpg')}`);
  assert.equal(r.status, 404, 'not an open proxy');
  r = await s.call(`/api/hub/adflix/performer-image?name=Synthetic%20Star&source=filmography&url=${encodeURIComponent('https://evil.example.test/x.jpg')}`);
  assert.equal(r.status, 404);

  // Refresh unlinked: refused; linked without a key: honest 503.
  r = await s.call('/api/hub/adflix/performer/refresh', jsonPost(s, { name: 'Synthetic Star' }));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'not-linked');
  r = await s.call('/api/hub/adflix/meta/confirm', jsonPost(s, {
    targetType: 'performer', target: 'Synthetic Star',
    candidate: {
      provider: 'tpdb', kind: 'performer', providerId: 'perf-syn-1',
      name: 'Synthetic Star', aliases: ['Syn Star'], gender: 'Female',
      birthday: '1992-03-04', nationality: 'Swedish', rating: 4.6,
      imageUrl: 'https://images.example.test/star/main.jpg',
    },
  }));
  assert.equal(r.status, 200);
  r = await s.call('/api/hub/adflix/performer/refresh', jsonPost(s, { name: 'Synthetic Star' }));
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'not-configured');
  // Linked payload: override info + TPDB gallery entry, warning named.
  r = await s.call('/api/hub/adflix/performer?name=Synthetic%20Star');
  assert.equal(r.body.linked, true);
  assert.equal(r.body.rating, 4.6);
  assert.match(r.body.warning, /TPDB_API_KEY/);
  assert.deepEqual(r.body.gallery.map((g) => g.key),
    ['nfo', 'actors', 'tpdb:https://images.example.test/star/main.jpg']);
  assert.ok(r.body.infoRows.some((row) => row.label === 'Nationality' && row.value === 'Swedish'));
  // List payload carries the summary for the portrait cards.
  r = await s.call('/api/hub/adflix');
  assert.equal(r.body.performers['Synthetic Star'].favourite, true);
  assert.equal(r.body.performers['Synthetic Star'].override.rating, 4.6);
  assert.equal(r.body.performers['Second Example'].image, null);

  // Unlink restores library metadata; local prefs stay.
  r = await s.call('/api/hub/adflix/meta/unlink',
    jsonPost(s, { targetType: 'performer', target: 'Synthetic Star' }));
  assert.deepEqual(r.body, { ok: true, removed: true });
  r = await s.call('/api/hub/adflix/performer?name=Synthetic%20Star');
  assert.equal(r.body.linked, false);
  assert.equal(r.body.rating, null);
  assert.equal(r.body.favourite, true, 'local favourite survives unlink');
  assert.deepEqual(r.body.gallery.map((g) => g.key), ['nfo', 'actors']);
});
