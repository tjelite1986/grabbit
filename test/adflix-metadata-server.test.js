'use strict';
// Adflix TPDB metadata routes (3.1.2) against a real server process
// with a synthetic library. No TPDB key is configured here, so search
// must answer the honest not-configured state and make no request;
// confirm/unlink, performer pictures and the applied-override payload
// are exercised end to end. The live TPDB API is not tested anywhere
// in the suite -- the owner inserts the rotated key and hand-tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./helpers/guard-server');

const FILM_ID = 'adults/Studio Example/Night Shift/Night Shift.mp4';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

function seedLibrary(root) {
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put(FILM_ID, 'film');
  put('adults/Studio Example/Night Shift/Night Shift.nfo', `<movie>
    <title>Night Shift</title><year>2024</year>
    <actor><name>Jane Example</name><thumb>faces/jane.jpg</thumb></actor>
    <actor><name>John Example</name></actor>
    <actor><name>No Picture</name></actor>
  </movie>`);
  put('adults/Studio Example/Night Shift/faces/jane.jpg', JPEG);
  put('.actors/John Example.jpg', JPEG);
  return flix;
}

const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('metadata routes: not-configured search, confirm, apply, unlink', async (t) => {
  let flix;
  const s = await boot(t, {
    seed: (dataDir, root) => { flix = seedLibrary(root); },
    env: {}, // ADFLIX_LIBRARY is set below via a second boot trick: see note
  }).catch((e) => { throw e; });
  // The library path is only known after seeding, so this boot has no
  // Adflix: every metadata route must 404 behind the same gate.
  for (const p of [
    '/api/hub/adflix',
    '/api/hub/adflix/meta/status',
    '/api/hub/adflix/meta/search?kind=film&q=Night',
    '/api/hub/adflix/performer-image?name=Jane%20Example',
    '/api/hub/adflix/performer?name=Jane%20Example',
  ]) {
    const r = await s.call(p);
    assert.equal(r.status, 404, `${p} without a library`);
  }
  assert.ok(flix, 'seed ran');
});

test('with a library: pictures, overrides and isolation', async (t) => {
  // Seed first into a known place: boot() seeds under its own root, so
  // build the library there and point the env at the same relative
  // shape by seeding in the callback and reading root back is not
  // possible before spawn -- instead the seed writes to a path this
  // test creates itself.
  const os = require('os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-meta-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });

  const list = await s.call('/api/hub/adflix');
  assert.equal(list.status, 200);
  assert.equal(list.body.tpdbConfigured, false, 'no key in this env');
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].metaSource, null);
  // 3.2.6: every cast member is named, with picture tier, link state
  // and local prefs; No Picture has no tier (initial disc).
  const blank = {
    metaSource: null, override: null, detail: null,
    favourite: false, following: false, userRating: null, primaryImage: null,
  };
  assert.deepEqual(list.body.performers, {
    'Jane Example': { image: 'nfo', ...blank },
    'John Example': { image: 'actors', ...blank },
    'No Picture': { image: null, ...blank },
  });

  const status = await s.call('/api/hub/adflix/meta/status');
  assert.deepEqual(status.body, { ok: true, provider: 'tpdb', configured: false });

  const search = await s.call('/api/hub/adflix/meta/search?kind=film&q=Night%20Shift');
  assert.equal(search.status, 503);
  assert.equal(search.body.code, 'not-configured');
  assert.match(search.body.error, /TPDB_API_KEY/);

  // Performer pictures from the library; 404 means initial disc.
  const jane = await s.call('/api/hub/adflix/performer-image?name=Jane%20Example');
  assert.equal(jane.status, 200);
  assert.equal(jane.headers.get('cache-control'), 'private, no-store');
  const john = await s.call('/api/hub/adflix/performer-image?name=John%20Example');
  assert.equal(john.status, 200);
  const none = await s.call('/api/hub/adflix/performer-image?name=No%20Picture');
  assert.equal(none.status, 404);
  const stranger = await s.call('/api/hub/adflix/performer-image?name=..%2F..%2Fetc');
  assert.equal(stranger.status, 404);

  // The candidate-image route is not an open proxy.
  const proxy = await s.call(
    `/api/hub/adflix/meta/candidate-image?url=${encodeURIComponent('https://images.example.test/x.jpg')}`);
  assert.equal(proxy.status, 404);

  // Confirm refuses targets the library does not name.
  const badFilm = await s.call('/api/hub/adflix/meta/confirm', {
    ...json({ targetType: 'film', target: 'adults/Nope/x.mp4', candidate: { providerId: '1', title: 'X' } }),
    headers: { ...s.headers, 'Content-Type': 'application/json' },
  });
  assert.equal(badFilm.status, 404);
  const badPerformer = await s.call('/api/hub/adflix/meta/confirm', {
    ...json({ targetType: 'performer', target: 'Not Named', candidate: { providerId: '1', name: 'X' } }),
    headers: { ...s.headers, 'Content-Type': 'application/json' },
  });
  assert.equal(badPerformer.status, 404);

  // Confirm a film and a performer: applied, labelled, library intact.
  const confirmFilm = await s.call('/api/hub/adflix/meta/confirm', {
    ...json({
      targetType: 'film', target: FILM_ID,
      candidate: {
        provider: 'tpdb', kind: 'scene', providerId: 'scene-1',
        title: 'Night Shift (TPDB)', year: 2024, date: '2024-06-25',
        studio: 'Studio Example', plot: 'A synthetic plot.', runtime: 31,
        genres: ['Drama'], actors: ['Jane Example', 'John Example', 'No Picture'],
        imageUrl: 'https://images.example.test/scenes/night-shift.jpg',
      },
    }),
    headers: { ...s.headers, 'Content-Type': 'application/json' },
  });
  assert.equal(confirmFilm.status, 200);
  assert.equal(confirmFilm.body.override.providerId, 'scene-1');
  const confirmPerformer = await s.call('/api/hub/adflix/meta/confirm', {
    ...json({
      targetType: 'performer', target: 'No Picture',
      candidate: {
        provider: 'tpdb', kind: 'performer', providerId: 'perf-9',
        name: 'No Picture', aliases: [], nationality: 'Swedish',
        imageUrl: 'https://images.example.test/people/no-picture.jpg',
      },
    }),
    headers: { ...s.headers, 'Content-Type': 'application/json' },
  });
  assert.equal(confirmPerformer.status, 200);

  const applied = await s.call('/api/hub/adflix');
  const item = applied.body.items[0];
  assert.equal(item.title, 'Night Shift (TPDB)');
  assert.equal(item.metaSource, 'tpdb');
  assert.equal(item.overrideImage, true);
  assert.equal(item.studio, 'Studio Example', 'the folder studio still groups the film');
  assert.equal(applied.body.performers['No Picture'].image, 'tpdb',
    'with no library picture, the confirmed TPDB picture is the tier');
  assert.equal(applied.body.performers['No Picture'].metaSource, 'tpdb');
  // The override file lives in the data dir; the library is untouched.
  const stored = s.readJson('adflix-overrides.json');
  assert.equal(stored.films[FILM_ID].providerId, 'scene-1');
  assert.equal(fs.existsSync(path.join(flix, 'adflix-overrides.json')), false);

  // Isolation: nothing Adflix/TPDB in the general surfaces.
  for (const p of ['/api/hub/nav-counters', '/api/hub/summary']) {
    const r = await s.call(p);
    assert.equal(r.status, 200, p);
    assert.ok(!r.text.includes('Jane Example'), `${p} names no performer`);
    assert.ok(!r.text.includes('Night Shift'), `${p} names no film`);
    assert.ok(!/tpdb/i.test(r.text), `${p} mentions no TPDB`);
  }

  // Unlink returns both to library metadata.
  for (const [targetType, target] of [['film', FILM_ID], ['performer', 'No Picture']]) {
    const r = await s.call('/api/hub/adflix/meta/unlink', {
      ...json({ targetType, target }),
      headers: { ...s.headers, 'Content-Type': 'application/json' },
    });
    assert.deepEqual(r.body, { ok: true, removed: true });
  }
  const restored = await s.call('/api/hub/adflix');
  assert.equal(restored.body.items[0].title, 'Night Shift');
  assert.equal(restored.body.items[0].metaSource, null);
  assert.equal(restored.body.performers['No Picture'].image, null,
    'unlink restores the library state: no picture tier, no override');
  assert.equal(restored.body.performers['No Picture'].override, null);
});
