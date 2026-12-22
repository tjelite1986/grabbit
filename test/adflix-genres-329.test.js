'use strict';
// Adflix 3.2.11 genre artwork/metadata. Synthetic library only:
// invented film titles, studios, performers and generic genre names
// with abstract pictured flags -- no real titles or names.
//
// Research conclusion pinned here in behaviour: TPDB tags carry no
// documented artwork, so tiles are local cover mosaics and a tag
// candidate never carries an image field into the mapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FLIX = require('../public/hub/adflix.js');
const genres = require('../adflix-genres.js');
const tpdb = require('../tpdb.js');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// 16 synthetic films: Space Opera (8) and Quest (12) overlap, Harbour
// (4) shares the tail, Tiny Corner has a single unpictured film.
function syntheticFilms() {
  const films = [];
  for (let i = 0; i < 16; i += 1) {
    films.push({
      id: `film-${i}`,
      title: `Synthetic Film ${i}`,
      studio: `Studio ${i % 3}`,
      actors: [`Performer ${i % 4}`],
      genres: i < 8 ? ['Space Opera', 'Quest'] : i < 12 ? ['Quest', 'Harbour'] : ['Harbour'],
      poster: true,
      thumb: true,
      runtime: 80 + i,
      mtime: 1000 + i,
      rating: 3,
      year: 2020,
    });
  }
  films.push({
    id: 'film-tiny', title: 'Synthetic Tiny', studio: 'Studio 0',
    actors: [], genres: ['Tiny Corner'], poster: false, thumb: false,
    runtime: null, mtime: 2000,
  });
  return films;
}

test('mosaic: four distinct representative covers, favourite first', () => {
  const films = syntheticFilms();
  const state = { 'film-2': { favourite: true, userRating: 5 } };
  const mosaic = FLIX.genreMosaic(films, 'Space Opera', { state });
  assert.equal(mosaic.length, 4);
  assert.equal(new Set(mosaic.map((f) => f.id)).size, 4, 'distinct covers');
  assert.equal(mosaic[0].id, 'film-2', 'favourite + own-rated film leads');
  // Deterministic: same inputs, same mosaic.
  assert.deepEqual(
    FLIX.genreMosaic(films, 'Space Opera', { state }).map((f) => f.id),
    mosaic.map((f) => f.id));
  // Shuffle artwork (reseed) is deterministic too, and can differ.
  const reseeded = FLIX.genreMosaic(films, 'Space Opera', {
    state, meta: { coverSeed: 7 },
  });
  assert.deepEqual(
    FLIX.genreMosaic(films, 'Space Opera', { state, meta: { coverSeed: 7 } })
      .map((f) => f.id),
    reseeded.map((f) => f.id));
});

test('mosaic grid: greedy dedupe across visible tiles in display order', () => {
  const films = syntheticFilms();
  const view = FLIX.genreListView(FLIX.genresFromFilms(films), films, {}, {}, {});
  const [first, second] = view.shown;
  const firstIds = new Set(first.mosaic.map((f) => f.id));
  assert.ok(second.mosaic.every((f) => !firstIds.has(f.id)),
    'second tile repeats no cover from the first while alternatives exist');
  for (const card of view.shown) {
    assert.equal(new Set(card.mosaic.map((f) => f.id)).size, card.mosaic.length,
      `${card.name} mosaic has distinct covers`);
  }
});

test('mosaic fallbacks: manual picks exact, single poster, gradient initial', () => {
  const films = syntheticFilms();
  // Manual 1-4 picks are used exactly as chosen (1 = single poster).
  assert.deepEqual(
    FLIX.genreMosaic(films, 'Quest', { meta: { coverIds: ['film-5'] } }).map((f) => f.id),
    ['film-5']);
  assert.deepEqual(
    FLIX.genreMosaic(films, 'Quest', { meta: { coverIds: ['film-5', 'film-1', 'film-5'] } })
      .map((f) => f.id),
    ['film-5', 'film-1']);
  // Stale manual ids (film left the genre) fall back to auto.
  assert.equal(
    FLIX.genreMosaic(films, 'Quest', { meta: { coverIds: ['gone'] } }).length, 4);
  // No pictured film: empty mosaic, stable gradient initial identity.
  assert.deepEqual(FLIX.genreMosaic(films, 'Tiny Corner', {}), []);
  const a = FLIX.genreInitial('Tiny Corner');
  assert.equal(a.initial, 'T');
  assert.deepEqual(FLIX.genreInitial('Tiny Corner'), a);
});

test('genre list: pin first, alias search, sorts, filters, hide tiny', () => {
  const films = syntheticFilms();
  const meta = {
    'Space Opera': {
      favourite: true,
      mapping: { providerId: 'tag-1', name: 'Space Opera', aliases: ['Star Saga'] },
    },
    Harbour: { mapping: { providerId: 'tag-2', name: 'Harbour', aliases: [] } },
  };
  const state = { 'film-15': { watchedAt: 9999 }, 'film-0': { watchedAt: 10 } };
  const entries = FLIX.genresFromFilms(films);
  const all = FLIX.genreListView(entries, films, state, meta, {});
  assert.equal(all.shown[0].name, 'Space Opera', 'pinned favourite first');
  assert.equal(all.total, 4);
  assert.equal(all.mapped, 2);
  // Search finds a mapped genre by its confirmed alias.
  const byAlias = FLIX.genreListView(entries, films, state, meta, { q: 'star saga' });
  assert.deepEqual(byAlias.shown.map((c) => c.name), ['Space Opera']);
  // Recently watched: Harbour (film-15) ahead of unpinned Quest.
  const recent = FLIX.genreListView(entries, films, state, meta, { sort: 'recent' });
  assert.deepEqual(recent.shown.map((c) => c.name).slice(1, 3), ['Harbour', 'Quest']);
  const az = FLIX.genreListView(entries, films, state, meta, { sort: 'name' });
  assert.equal(az.shown[0].name, 'Space Opera', 'pin beats A-Z');
  assert.deepEqual(
    FLIX.genreListView(entries, films, state, meta, { filter: 'mapped' })
      .shown.map((c) => c.name).sort(),
    ['Harbour', 'Space Opera']);
  assert.ok(FLIX.genreListView(entries, films, state, meta, { filter: 'unmapped' })
    .shown.every((c) => !c.mapped));
  assert.deepEqual(
    FLIX.genreListView(entries, films, state, meta, { filter: 'favourites' })
      .shown.map((c) => c.name),
    ['Space Opera']);
  const noTiny = FLIX.genreListView(entries, films, state, meta, { hideTiny: true });
  assert.ok(noTiny.shown.every((c) => c.films >= 3), 'tiny genres hidden');
  assert.ok(!noTiny.shown.some((c) => c.name === 'Tiny Corner'));
});

test('genre stats and related genres are honest library counts', () => {
  const films = syntheticFilms();
  const state = {
    'film-0': { favourite: true, seen: true },
    'film-1': { seen: true },
  };
  const stats = FLIX.genreStats(films, state, 'Space Opera');
  assert.equal(stats.films, 8);
  assert.equal(stats.studios, 3);
  assert.equal(stats.performers, 4);
  assert.equal(stats.runtimeKnown, 8);
  assert.equal(stats.favourites, 1);
  assert.equal(stats.favouritePct, 13);
  assert.equal(stats.seenPct, 25);
  const related = FLIX.relatedGenres(films, 'Quest');
  assert.deepEqual(related.map((r) => [r.name, r.films]),
    [['Space Opera', 8], ['Harbour', 4]]);
});

test('mapping suggestion: exact and alias-normalised only, never auto', () => {
  assert.equal(FLIX.genreMappingSuggestion({ name: 'Sci-Fi' }, 'sci fi'), 'exact');
  assert.equal(FLIX.genreMappingSuggestion(
    { name: 'Space Opera', aliases: ['Star Saga'] }, 'Star-Saga'), 'alias');
  assert.equal(FLIX.genreMappingSuggestion({ name: 'Harbour' }, 'Quest'), null);
  assert.equal(genres.suggestionFor({ name: 'SciFi' }, 'Sci-Fi'), 'exact');
  assert.equal(genres.suggestionFor(null, 'Quest'), null);
  // Grouping suggestions: same tag / alias, shown only.
  const entries = [{ name: 'Quest', films: 12 }, { name: 'Star Saga', films: 3 }];
  const meta = {
    Quest: { mapping: { providerId: 'tag-9', name: 'Quest', aliases: ['Star Saga'] } },
    'Star Saga': { mapping: { providerId: 'tag-9', name: 'Quest', aliases: [] } },
  };
  const suggestions = FLIX.genreGroupingSuggestions(entries, meta, 'Quest');
  assert.deepEqual(suggestions, [{ name: 'Star Saga', films: 3, reason: 'same-tag' }]);
});

test('genre store: pin, cover picks, seed and mapping persist; unlink keeps local', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-genres-'));
  const file = path.join(dir, 'adflix-genres.json');
  const store = genres.createStore(file, { now: () => 1700000000000 });
  store.update('Quest', { favourite: true, coverIds: ['film-1', 'film-2'], coverSeed: 3 });
  const mapping = store.confirmMapping('Quest', {
    providerId: 'tag-1', numericId: 42, name: 'Quest',
    aliases: ['Adventure Quest', { name: 'Voyage' }],
    description: '<b>A journey</b> genre',
    imageUrl: 'https://example.invalid/never-stored.jpg',
  });
  assert.equal(mapping.name, 'Quest');
  assert.deepEqual(mapping.aliases, ['Adventure Quest', 'Voyage']);
  assert.equal(mapping.description, 'A journey genre');
  assert.ok(!('imageUrl' in mapping), 'tag artwork is never stored');
  // A fresh store over the same file reads it back.
  const reopened = genres.createStore(file);
  const row = reopened.get('Quest');
  assert.equal(row.favourite, true);
  assert.deepEqual(row.coverIds, ['film-1', 'film-2']);
  assert.equal(row.coverSeed, 3);
  assert.equal(row.mapping.providerId, 'tag-1');
  // Reset covers to auto + unlink: local pin/seed survive unlink.
  reopened.update('Quest', { coverIds: [] });
  assert.equal(reopened.unlinkMapping('Quest'), true);
  const after = genres.createStore(file).get('Quest');
  assert.equal(after.mapping, null);
  assert.deepEqual(after.coverIds, []);
  assert.equal(after.favourite, true);
  assert.equal(after.coverSeed, 3);
  // A candidate naming no provider record writes nothing.
  assert.equal(reopened.confirmMapping('Quest', { name: 'Quest' }), null);
  assert.equal(genres.createStore(file).get('Quest').mapping, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tpdb tags: defensive candidate, stubbed /tags search, no artwork', async () => {
  const candidate = tpdb.tagCandidate({
    id: 'tag-uuid-1', _id: 7, name: 'Space Opera', slug: 'space-opera',
    aliases: ['Star Saga', { name: 'Cosmic Voyage' }],
    description: 'Stories among the <i>stars</i>',
    category: { name: 'Setting' },
    image: 'https://example.invalid/tag.jpg',
  });
  assert.equal(candidate.kind, 'genre');
  assert.equal(candidate.numericId, 7);
  assert.deepEqual(candidate.aliases, ['Star Saga', 'Cosmic Voyage']);
  assert.equal(candidate.description, 'Stories among the stars');
  assert.equal(candidate.category, 'Setting');
  assert.ok(!('image' in candidate) && !('imageUrl' in candidate));
  assert.equal(tpdb.tagCandidate({ name: 'No id' }), null);
  assert.equal(tpdb.tagCandidate(null), null);

  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return {
      ok: true, status: 200,
      json: async () => ({
        data: [
          { id: 'tag-1', name: 'Space Opera', aliases: ['Star Saga'] },
          { id: 'tag-2', name: 'Harbour' },
          { name: 'broken row' },
        ],
      }),
    };
  };
  const provider = tpdb.createProvider({
    fetchImpl, env: { TPDB_API_KEY: 'synthetic-key' },
  });
  const { candidates } = await provider.searchTags('space opera');
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].name, 'Space Opera');
  assert.equal(candidates[0].match, 'full');
  assert.ok(seen[0].includes('/tags?'), 'searches the TPDB /tags resource');
  assert.ok(seen[0].includes('q=space+opera'));
});

test('server wiring: gated genre routes, payload map, manual confirm only', () => {
  const server = read('server.js');
  assert.ok(server.includes("require('./adflix-genres')"));
  assert.ok(server.includes("'adflix-genres.json'"));
  assert.ok(server.includes("app.get('/api/hub/adflix/genre'"));
  assert.ok(server.includes("app.post('/api/hub/adflix/genre/prefs'"));
  assert.ok(server.includes('searchTags(q)'), 'meta search kind=genre uses /tags');
  assert.ok(server.includes("body.targetType === 'genre'"));
  assert.ok(server.includes('ADFLIX_GENRES.confirmMapping'));
  assert.ok(server.includes('ADFLIX_GENRES.unlinkMapping'));
  assert.ok(server.includes('adflixGenres.suggestionFor'),
    'exact/alias suggestion badge computed server-side');
  // Every new route sits behind the mounted-library (18+) gate.
  for (const route of ["app.get('/api/hub/adflix/genre'",
    "app.post('/api/hub/adflix/genre/prefs'"]) {
    const at = server.indexOf(route);
    assert.ok(server.slice(at, at + 220).includes('if (!ADFLIX_LIBRARY)'),
      `${route} is gated`);
  }
});

test('hub wiring: mosaic tiles, genre page, picker, cover controls', () => {
  const hub = read('public/hub/hub.js');
  const css = read('public/hub/hub.css');
  assert.ok(hub.includes('genreTileNode'));
  assert.ok(hub.includes('viewAdflixGenre'));
  assert.ok(hub.includes('FLIX.genreListView'));
  assert.ok(hub.includes('meta/search?kind=genre'));
  assert.ok(hub.includes("targetType: 'genre'"));
  assert.ok(hub.includes('Shuffle artwork'));
  assert.ok(hub.includes('Reset to auto'));
  assert.ok(hub.includes('Hide tiny genres'));
  assert.ok(hub.includes('Recently watched'));
  assert.ok(css.includes('.adflix-genre-mosaic.count-4'));
  assert.ok(css.includes('.adflix-genre-hero'));
});

test('version 3.2.11 and service-worker cache v56 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.11');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.11');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.11');
  assert.equal(lock.packages[''].version, '3.2.11');
  assert.ok(read('public/sw.js').includes("const CACHE = 'grabbit-v56'"));
});

test('server: genre payload, prefs validation, manual mapping, unlink', async (t) => {
  const { boot } = require('./helpers/guard-server');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-329-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  for (const n of ['One', 'Two']) {
    put(`adults/Studio Example/Synthetic ${n}/Synthetic ${n}.mp4`, 'film');
    put(`adults/Studio Example/Synthetic ${n}/Synthetic ${n}.nfo`, `<movie>
      <title>Synthetic ${n}</title><year>2023</year>
      <genre>Space Opera</genre><genre>Quest</genre>
      <actor><name>Synthetic Star</name></actor>
    </movie>`);
  }
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });
  const post = (url, body) => s.call(url, {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let r = await s.call('/api/hub/adflix');
  assert.equal(r.status, 200);
  assert.ok(r.body.genres['Space Opera'], 'payload carries genre state map');
  assert.equal(r.body.genres['Space Opera'].mapped, false);
  const filmId = r.body.items[0].id;
  // Pin + manual cover + seed persist through prefs.
  r = await post('/api/hub/adflix/genre/prefs', {
    name: 'Space Opera', favourite: true, coverIds: [filmId], coverSeed: 2,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.genre.favourite, true);
  assert.deepEqual(r.body.genre.coverIds, [filmId]);
  // Cover picks outside the genre and unknown genres are refused.
  r = await post('/api/hub/adflix/genre/prefs', {
    name: 'Space Opera', coverIds: ['not-a-film'],
  });
  assert.equal(r.status, 400);
  r = await post('/api/hub/adflix/genre/prefs', { name: 'Nope', favourite: true });
  assert.equal(r.status, 404);
  // Manual confirm maps the tag; search without a key stays honest.
  r = await s.call('/api/hub/adflix/meta/search?kind=genre&q=Space%20Opera&target=Space%20Opera');
  assert.equal(r.status, 503, 'no TPDB key configured in the fixture');
  r = await post('/api/hub/adflix/meta/confirm', {
    targetType: 'genre', target: 'Space Opera',
    candidate: {
      providerId: 'tag-1', kind: 'genre', name: 'Space Opera',
      aliases: ['Star Saga'], description: 'Synthetic description.',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.override.providerId, 'tag-1');
  r = await s.call('/api/hub/adflix/genre?name=Space%20Opera');
  assert.equal(r.body.genre.mapped, true);
  assert.deepEqual(r.body.genre.mapping.aliases, ['Star Saga']);
  // Unlink drops the mapping, keeps pin/covers/seed.
  r = await post('/api/hub/adflix/meta/unlink', {
    targetType: 'genre', target: 'Space Opera',
  });
  assert.equal(r.body.removed, true);
  r = await s.call('/api/hub/adflix/genre?name=Space%20Opera');
  assert.equal(r.body.genre.mapped, false);
  assert.equal(r.body.genre.favourite, true);
  assert.deepEqual(r.body.genre.coverIds, [filmId]);
  assert.equal(r.body.genre.coverSeed, 2);
});
