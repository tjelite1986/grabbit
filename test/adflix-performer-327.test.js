'use strict';
// Adflix 3.2.7 hand-test fixes: extras info fields, all gallery
// images, distinct scenes/movies endpoints with pagination + true
// totals + server search, exact owned matching variants, video
// detail (owned/not), gallery one-step stepper, UI polish pins.
// Synthetic rows only; no live TPDB call anywhere.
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
const UUID = '123e4567-e89b-12d3-a456-426614174000';

test('parser: extras bag, all images, links object, full info rows', () => {
  const posters = Array.from({ length: 60 }, (_, i) => ({
    url: `https://images.example.test/star/p${i}.jpg`, order: 60 - i,
  }));
  const detail = tpdb.performerDetail({
    id: UUID, _id: 42, slug: 'synthetic-star', name: 'Synthetic Star',
    rating: 4.5, created: '2020-01-02 03:04:05',
    image: 'https://images.example.test/star/main.jpg',
    posters,
    site_performers: [{ image: 'https://images.example.test/star/site.jpg' }],
    extras: {
      gender: 'FEMALE', birthday: '1992-03-04', deathday: '2099-01-01',
      astrology: 'Pisces', career_start: 2015, birthplace: 'Example Town',
      birthplace_code: 'SE', ethnicity: 'CAUCASIAN', nationality: 'Swedish',
      cupsize: '34B', hair_colour: 'BRUNETTE', eye_colour: 'GREEN',
      height: '170cm', weight: '60kg', measurements: '34B-24-34',
      tattoos: 'Small star', piercings: 'Ears', fake_boobs: false,
      same_sex_only: true,
      links: { IAFD: 'https://example.test/iafd', Empty: null, Bad: 'http://example.test/x' },
    },
    aliases: ['Syn Star'],
  });
  assert.equal(detail.images.length, 62, 'main + all 60 posters + site picture, no 40 cap');
  assert.equal(detail.images[1], 'https://images.example.test/star/p59.jpg', 'posters in order');
  assert.deepEqual(detail.sites, [{ name: 'IAFD', url: 'https://example.test/iafd' }]);
  const labels = performers.infoRows(detail, new Date('2026-12-21T00:00:00Z'))
    .map((r) => r.label);
  assert.deepEqual(labels, ['UUID', 'ID', 'Gender', 'Birthday', 'Date of death',
    'Astrology', 'Career', 'Birthplace', 'Ethnicity', 'Nationality', 'Cupsize',
    'Hair', 'Eye', 'Height', 'Weight', 'Measurements', 'Tattoos', 'Piercings',
    'Fake boobs', 'Same-sex only', 'Added', 'Aliases']);
  const rows = Object.fromEntries(performers.infoRows(detail).map((r) => [r.label, r.value]));
  assert.equal(rows.Gender, 'Female');
  assert.equal(rows.Ethnicity, 'Caucasian');
  assert.equal(rows['Fake boobs'], 'No', 'reported false is real data');
  assert.equal(rows.Added, '2020-01-02');
  assert.deepEqual(FLIX.infoRows(detail).map((r) => r.label), labels, 'client mirror agrees');
});

test('provider: scenes and movies are distinct endpoints, paginated, counted, searchable', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    const page = Number(u.searchParams.get('page') || 1);
    if (u.pathname === `/performers/${UUID}`) {
      return { ok: true, status: 200, json: async () => ({ data: {
        id: UUID, _id: 42, name: 'Synthetic Star', extras: { gender: 'FEMALE' },
      } }) };
    }
    if (u.pathname === `/performers/${UUID}/scenes`) {
      return { ok: true, status: 200, json: async () => ({
        data: [{ id: `scene-${page}`, title: `Synthetic Scene ${page}`, type: 'Scene',
          date: '2024-01-01', site: { name: 'Studio Example' },
          background: { full: 'https://images.example.test/bg.jpg' } }],
        meta: { total: 321, current_page: page, last_page: 13 },
      }) };
    }
    if (u.pathname === '/movies') {
      assert.equal(u.searchParams.get('performer_id'), '42', 'movies filter by numeric id');
      return { ok: true, status: 200, json: async () => ({
        data: [{ id: `movie-${page}`, title: `Synthetic Movie ${page}`, type: 'Movie',
          date: '2023-01-01', poster_image: 'https://images.example.test/poster.jpg' }],
        meta: { total: 45, current_page: page, last_page: 2 },
      }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const p = tpdb.createProvider({ fetchImpl, env: { TPDB_API_KEY: 'synthetic-key' } });
  const detail = await p.performerDetail(UUID);
  assert.deepEqual(detail.counts, { scenes: 321, movies: 45 }, 'true totals from meta');
  assert.notEqual(detail.scenes[0].providerId, detail.movies[0].providerId);
  assert.equal(detail.scenes[0].imageUrl, 'https://images.example.test/bg.jpg', 'backdrop fallback');
  assert.equal(detail.movies[0].imageUrl, 'https://images.example.test/poster.jpg', 'poster fallback');
  const page2 = await p.performerFilmography({
    providerId: UUID, numericId: 42, kind: 'scene', page: 2, q: 'Synthetic',
  });
  assert.equal(page2.rows[0].title, 'Synthetic Scene 2');
  assert.equal(page2.hasMore, true);
  assert.equal(page2.searchMode, 'server');
  assert.match(calls[calls.length - 1], /q=Synthetic/);
  // Type guard: a movies route answering Scene rows yields no movies.
  const guarded = tpdb.performerDetail({
    id: UUID, name: 'Synthetic Star',
    movies: [{ id: 's1', title: 'A Scene', type: 'Scene' }],
    scenes: [{ id: 'm1', title: 'A Movie', type: 'Movie' }],
  });
  assert.deepEqual(guarded.movies, []);
  assert.deepEqual(guarded.scenes, []);
});

test('owned matching: provider id, title variants, studio/date corroboration, no fuzzy', () => {
  const films = [
    { id: 'f1', title: 'Studio Example - Synthetic Scene One (2024) [1080p]',
      titles: ['Synthetic Scene One'], year: 2024, date: '2024-01-02',
      studio: 'Studio Example', actors: ['Synthetic Star'], override: null },
    { id: 'f2', title: 'Another Synthetic Film', year: 2023,
      studio: 'Studio Example', actors: [], override: { providerId: 'movie-9', kind: 'movie' } },
    { id: 'f3', title: 'Synthetic Scene One Part 2', year: 2024,
      studio: 'Studio Example', actors: [], override: null },
  ];
  const rows = performers.matchOwned([
    { kind: 'scene', providerId: 'scene-1', title: 'Synthetic Scene One', year: 2024, studio: 'Studio Example' },
    { kind: 'movie', providerId: 'movie-9', title: 'Renamed Entirely', year: 2020 },
    { kind: 'scene', providerId: 'scene-2', title: 'Synthetic Scene One Returns', year: 2024, studio: 'Studio Example' },
    { kind: 'scene', providerId: 'scene-3', title: 'Synthetic Scene One', year: 2010, studio: 'Other Studio' },
  ], films);
  assert.equal(rows[0].ownedFilmId, 'f1', 'decoration-stripped exact variant');
  assert.equal(rows[1].ownedFilmId, 'f2', 'provider id wins over title');
  assert.equal(rows[2].ownedFilmId, null, 'no containment/fuzzy match');
  assert.equal(rows[3].ownedFilmId, null, 'year+studio contradiction refused');
  assert.deepEqual(performers.collectionShare(3, 321), { owned: 3, total: 321, pct: 1 });
  assert.deepEqual(performers.collectionShare(2, 45), { owned: 2, total: 45, pct: 4 });
});

test('video detail parser: hero, bar fields, performer cards, info', () => {
  const detail = tpdb.sceneDetail({
    id: UUID, _id: 7, slug: 'synthetic-scene', title: 'Synthetic Scene',
    type: 'Scene', date: '2024-06-01', duration: 3725, rating: 4.2,
    description: '<p>A synthetic plot.</p>', sku: 'SKU-1', created: '2024-06-02 00:00:00',
    site: { name: 'Studio Example', parent: { name: 'Parent Example' }, network: { name: 'Network Example' } },
    background: { full: 'https://images.example.test/backdrop.jpg' },
    posters: { full: 'https://images.example.test/poster.jpg' },
    tags: [{ name: 'Genre Example' }],
    directors: [{ name: 'Director Example' }],
    performers: [{
      name: 'Syn Star', as: 'Character Example',
      parent: {
        id: 'perf-1', _id: 42, slug: 'synthetic-star', name: 'Synthetic Star',
        rating: 4.5, image: 'https://images.example.test/star.jpg',
        extras: { gender: 'FEMALE', birthday: '1992-03-04', birthplace_code: 'SE', nationality: 'Swedish' },
      },
    }],
  }, 'scene');
  assert.equal(detail.backdropUrl, 'https://images.example.test/backdrop.jpg');
  assert.equal(detail.posterUrl, 'https://images.example.test/poster.jpg');
  assert.equal(detail.durationSec, 3725);
  assert.equal(detail.studioCode, 'SKU-1');
  assert.equal(detail.performers[0].character, 'Character Example');
  assert.equal(detail.performers[0].creditedAs, 'Syn Star');
  assert.equal(detail.performers[0].ageInScene, 32);
  assert.equal(detail.performers[0].countryCode, 'SE');
  assert.equal(FLIX.countryFlag('SE'), '🇸🇪');
  assert.equal(FLIX.durationText(3725), '1:02:05');
  assert.deepEqual(FLIX.videoInfoRows(detail).map((r) => r.label),
    ['UUID', 'ID', 'Studio', 'Studio code', 'Director', 'Date', 'Duration', 'Added']);
  assert.match(detail.tpdbUrl, /theporndb\.net\/scenes\/synthetic-scene$/);
});

test('gallery stepper: wheel, swipe and arrows advance exactly one step', () => {
  let st = { index: 0, count: 12, lastAt: 0, acc: 0 };
  st = FLIX.galleryWheel(st, 120, 0, 1000);
  assert.equal(st.index, 1, 'one wheel gesture = one step');
  st = FLIX.galleryWheel(st, 900, 0, 1100);
  assert.equal(st.index, 1, 'momentum tail swallowed by cooldown');
  st = FLIX.galleryWheel(st, 900, 0, 2000);
  assert.equal(st.index, 2, 'next gesture steps once more');
  st = FLIX.galleryDrag(st, -30, 3000);
  assert.equal(st.index, 2, 'below drag threshold: snap back');
  st = FLIX.galleryDrag(st, -240, 3000);
  assert.equal(st.index, 3, 'swipe advances exactly one');
  st = FLIX.galleryDrag(st, 240, 3100);
  assert.equal(st.index, 3, 'immediate reverse swipe is momentum, swallowed');
  const forced = FLIX.galleryStep(st, 1, 3100, true);
  assert.equal(forced.index, 4, 'arrow is an explicit step');
  const hub = read('public/hub/hub.js');
  const css = read('public/hub/hub.css');
  assert.match(hub, /galleryStrip/);
  assert.match(hub, /adflix-gallery-arrow/);
  assert.match(hub, /adflix-gallery-counter/);
  assert.match(css, /\.adflix-gallery-item \{ flex: 0 0 calc\(\(100% - 30px\) \/ 4\)/,
    '4 across on tablet');
  assert.match(css, /flex-basis: calc\(\(100% - 14px\) \/ 2\.35\)/, 'responsive fewer on phone');
  assert.match(css, /scroll-snap-stop: always/);
  assert.match(css, /\.adflix-performer-tabs, \.adflix-tabs \{[^}]*flex-wrap: nowrap/);
  assert.match(css, /kbd \{ white-space: nowrap/);
});

test('routes and tiles: detail first, watch preserved', () => {
  assert.deepEqual(FLIX.resolveSub(['film', 'a/b.mp4']), { view: 'video', filmId: 'a/b.mp4' });
  assert.deepEqual(FLIX.resolveSub(['video', 'movie', 'm1']),
    { view: 'video', kind: 'movie', providerId: 'm1' });
  assert.deepEqual(FLIX.resolveSub(['tpdb-performer', 'p1']),
    { view: 'tpdb-performer', providerId: 'p1' });
  const hub = read('public/hub/hub.js');
  assert.match(hub, /href: FLIX\.videoHref\(\{ filmId: it\.id \}, ctx\)/, 'tiles open detail');
  assert.match(hub, /FLIX\.watchHref\(owned\.filmId, ctx\)/, 'Play keeps the watch route');
  assert.match(hub, /Not in your library/);
  assert.match(hub, /viewAdflixVideo/);
  assert.match(hub, /viewAdflixTpdbPerformer/);
  assert.ok(!/download/i.test(hub.slice(hub.indexOf('function viewAdflixVideo'),
    hub.indexOf('TPDB performer not'))), 'video detail offers no download automation');
});

// --- Server: video detail owned/not-owned without a TPDB key ----------
const FILM_ID = 'adults/Studio Example/Synthetic Scene One/Synthetic Scene One.mp4';
test('server: owned video detail from library, own rating, not-owned honesty', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-327-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put(FILM_ID, 'film');
  put('adults/Studio Example/Synthetic Scene One/Synthetic Scene One.nfo', `<movie>
    <title>Synthetic Scene One</title><year>2024</year><plot>Synthetic plot.</plot>
    <genre>Genre Example</genre>
    <actor><name>Synthetic Star</name></actor>
  </movie>`);
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });
  let r = await s.call(`/api/hub/adflix/video?filmId=${encodeURIComponent(FILM_ID)}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.video.title, 'Synthetic Scene One');
  assert.equal(r.body.video.studio, 'Studio Example');
  assert.equal(r.body.owned.filmId, FILM_ID);
  assert.equal(r.body.video.performers[0].libraryName, 'Synthetic Star');
  // Own rating persists through the state route.
  r = await s.call('/api/hub/adflix/state', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: FILM_ID, userRating: 4, favourite: true }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.userRating, 4);
  r = await s.call(`/api/hub/adflix/video?filmId=${encodeURIComponent(FILM_ID)}`);
  assert.equal(r.body.owned.userRating, 4);
  assert.equal(r.body.owned.favourite, true);
  r = await s.call('/api/hub/adflix/state', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: FILM_ID, userRating: 9 }),
  });
  assert.equal(r.status, 400);
  // Not-owned TPDB video without a key: honest 503, no fake detail.
  r = await s.call('/api/hub/adflix/video?kind=scene&providerId=scene-syn-1');
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'not-configured');
  r = await s.call('/api/hub/adflix/video?filmId=nope.mp4');
  assert.equal(r.status, 404);
  // Filmography paging for an unlinked performer is refused honestly.
  r = await s.call('/api/hub/adflix/performer/filmography?name=Synthetic%20Star&kind=scenes&page=1');
  assert.equal(r.status, 400);
});
