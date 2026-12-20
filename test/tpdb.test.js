'use strict';
// TPDB provider (Adflix 3.1.2): stubbed fetch, synthetic rows in the
// documented envelope shape, a fake key that exists only in this
// test's env object. No live TPDB call is made anywhere in the suite;
// the owner inserts the real (rotated) key in the compose env and
// hand-tests against the live API.
const test = require('node:test');
const assert = require('node:assert/strict');
const tpdb = require('../tpdb');

const FAKE_KEY = 'test-key-not-a-real-credential';

// Recorded-shape fixtures: { data: [...] } with the fields the public
// API shape carries. All names, studios and titles are invented.
const SCENES = {
  data: [
    {
      id: '11111111-2222-3333-4444-555555555555',
      title: 'Night Shift',
      date: '2024-06-25',
      description: '<p>A <b>synthetic</b> plot.</p>',
      duration: 1860,
      image: 'https://images.example.test/scenes/night-shift.jpg',
      site: { id: 7, name: 'Studio Example' },
      performers: [
        { id: 1, name: 'Jane Example', parent: { id: 'p-1', name: 'Jane Example' } },
        { id: 2, name: 'John Example' },
      ],
      tags: [{ name: 'Drama' }, { name: 'Office' }],
    },
    { id: 42, title: 'Night Shift Returns', date: '2025-01-02', site: { name: 'Studio Example' } },
    { title: 'No id row' },
    { id: 'x', title: '' },
    null,
  ],
  meta: { current_page: 1, last_page: 1, per_page: 25, total: 5 },
};
const MOVIES = {
  data: [{
    id: 'movie-1',
    title: 'The Long Synthetic Film',
    date: '2023-03-04',
    duration: 94,
    poster: 'https://images.example.test/movies/long.jpg',
    site: { name: 'Example Films' },
    performers: [{ name: 'Jane Example' }],
    tags: [{ name: 'Feature' }],
  }],
};
const PERFORMERS = {
  data: [
    {
      id: 'perf-1',
      name: 'Jane Example',
      image: 'https://images.example.test/people/jane.jpg',
      extra: { gender: 'Female', birthday: '1990-01-01', nationality: 'Swedish' },
      aliases: ['J. Example'],
    },
    { id: 'perf-2', name: 'Janet Example', image: 'http://insecure.example.test/j.jpg' },
  ],
};

function stubFetch(routes, calls = []) {
  return async (url, opts) => {
    calls.push({ url: String(url), opts });
    const { pathname } = new URL(url);
    const route = routes[pathname];
    if (!route) return { ok: false, status: 404, json: async () => ({}) };
    if (route.throw) throw route.throw;
    return {
      ok: route.status === undefined || (route.status >= 200 && route.status < 300),
      status: route.status || 200,
      json: async () => {
        if (route.badJson) throw new Error('nope');
        return route.body;
      },
    };
  };
}
const provider = (routes, calls, env = { TPDB_API_KEY: FAKE_KEY }) =>
  tpdb.createProvider({ fetchImpl: stubFetch(routes, calls), env });

test('film search reads scenes and movies, ranks, and labels kinds', async () => {
  const calls = [];
  const p = provider({ '/scenes': { body: SCENES }, '/movies': { body: MOVIES } }, calls);
  const { candidates, warnings } = await p.searchFilms('Night Shift');
  assert.deepEqual(warnings, []);
  assert.equal(candidates.length, 3, 'rows without id or title are dropped');
  const [first, second, third] = candidates;
  assert.equal(first.title, 'Night Shift');
  assert.equal(first.match, 'full');
  assert.equal(first.kind, 'scene');
  assert.equal(first.provider, 'tpdb');
  assert.equal(first.year, 2024);
  assert.equal(first.date, '2024-06-25');
  assert.equal(first.studio, 'Studio Example');
  assert.equal(first.plot, 'A synthetic plot.', 'markup is stripped to plain text');
  assert.equal(first.runtime, 31, 'seconds become minutes');
  assert.deepEqual(first.actors, ['Jane Example', 'John Example']);
  assert.deepEqual(first.genres, ['Drama', 'Office']);
  assert.equal(first.imageUrl, 'https://images.example.test/scenes/night-shift.jpg');
  assert.equal(second.title, 'Night Shift Returns');
  assert.equal(second.match, 'close');
  assert.equal(second.providerId, '42', 'numeric ids are stringified');
  assert.equal(third.kind, 'movie');
  assert.equal(third.runtime, 94, 'a minutes value stays minutes');
  // The wire shape: parse= on both, page capped at what the API allows.
  assert.equal(calls.length, 2);
  for (const call of calls) {
    const u = new URL(call.url);
    assert.equal(u.origin, 'https://api.theporndb.net');
    assert.equal(u.searchParams.get('parse'), 'Night Shift');
    assert.equal(u.searchParams.get('per_page'), '25');
    assert.equal(call.opts.headers.Authorization, `Bearer ${FAKE_KEY}`);
    assert.ok(call.opts.signal, 'every request carries a timeout signal');
  }
});

test('performer search by name, https images only', async () => {
  const calls = [];
  const p = provider({ '/performers': { body: PERFORMERS } }, calls);
  const { candidates } = await p.searchPerformers('Jane Example');
  assert.equal(candidates[0].name, 'Jane Example');
  assert.equal(candidates[0].match, 'full');
  assert.equal(candidates[0].kind, 'performer');
  assert.deepEqual(candidates[0].aliases, ['J. Example']);
  assert.equal(candidates[0].birthday, '1990-01-01');
  assert.equal(candidates[0].nationality, 'Swedish');
  assert.equal(candidates[1].imageUrl, null, 'a plain-http image is dropped, never hotlinked');
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, '/performers');
  assert.equal(u.searchParams.get('q'), 'Jane Example');
});

test('no key configured: honest state, no request is made', async () => {
  const calls = [];
  const p = provider({ '/scenes': { body: SCENES } }, calls, {});
  assert.equal(p.isConfigured(), false);
  assert.equal(tpdb.isConfigured({ TPDB_API_KEY: '  ' }), false);
  await assert.rejects(p.searchFilms('Night Shift'),
    (e) => e instanceof tpdb.TpdbError && e.code === 'not-configured'
      && /TPDB_API_KEY/.test(e.message));
  await assert.rejects(p.searchPerformers('Jane Example'),
    (e) => e.code === 'not-configured');
  assert.equal(calls.length, 0);
});

test('429 stops the search: surfaced once, never retried', async () => {
  const calls = [];
  const p = provider({
    '/scenes': { status: 429, body: {} },
    '/movies': { body: MOVIES },
  }, calls);
  await assert.rejects(p.searchFilms('Night Shift'),
    (e) => e.code === 'rate-limited' && !e.message.includes(FAKE_KEY));
  assert.equal(calls.length, 2, 'the two parallel sides, and no retry loop');
});

test('auth and http failures surface without the key', async () => {
  const p401 = provider({ '/performers': { status: 401, body: {} } }, []);
  await assert.rejects(p401.searchPerformers('Jane'),
    (e) => e.code === 'auth' && !e.message.includes(FAKE_KEY));
  const p500 = provider({ '/performers': { status: 500, body: {} } }, []);
  await assert.rejects(p500.searchPerformers('Jane'),
    (e) => e.code === 'http' && /500/.test(e.message) && !e.message.includes(FAKE_KEY));
  const pNet = provider({ '/performers': { throw: new Error('boom') } }, []);
  await assert.rejects(pNet.searchPerformers('Jane'),
    (e) => e.code === 'network' && !e.message.includes(FAKE_KEY) && !/boom/.test(e.message));
  const pBad = provider({ '/performers': { badJson: true } }, []);
  await assert.rejects(pBad.searchPerformers('Jane'), (e) => e.code === 'bad-response');
  const pShape = provider({ '/performers': { body: { nope: true } } }, []);
  await assert.rejects(pShape.searchPerformers('Jane'), (e) => e.code === 'bad-response');
});

test('one film side failing still answers, with the failure named', async () => {
  const p = provider({
    '/scenes': { body: SCENES },
    '/movies': { status: 500, body: {} },
  }, []);
  const { candidates, warnings } = await p.searchFilms('Night Shift');
  assert.equal(candidates.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /movie search failed/);
});

test('empty query makes no request', async () => {
  const calls = [];
  const p = provider({}, calls);
  assert.deepEqual(await p.searchFilms('  '), { candidates: [], warnings: [] });
  assert.deepEqual(await p.searchPerformers(''), { candidates: [], warnings: [] });
  assert.equal(calls.length, 0);
});

test('match marks fold accents and case', () => {
  assert.equal(tpdb.matchOf('Åsa Example', 'asa example'), 'full');
  assert.equal(tpdb.matchOf('Night Shift Returns', 'night shift'), 'close');
  assert.equal(tpdb.matchOf('Shift Work', 'night shift'), 'partial');
  assert.equal(tpdb.matchOf('Other Film', 'night shift'), 'none');
});
