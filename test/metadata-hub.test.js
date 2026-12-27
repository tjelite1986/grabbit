'use strict';
// Metadata Hub client (metadata-hub.js) against an in-memory fake hub:
// flag, audience separation, cache, stale fallback, circuit breaker,
// batch resolve, title suggestions and the local-first merge. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const hub = require('../metadata-hub');
const performers = require('../adflix-performers');

const P_TPDB = '11111111-1111-4111-8111-111111111111';
const P_HUB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const W_TPDB = '22222222-2222-4222-8222-222222222222';
const W_HUB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const S_HUB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const personAnswer = (audience = 'adult') => ({
  person: { id: P_HUB, audience, display_name: 'Jane Example' },
  external_ids: [
    { source: 'tpdb', id_type: 'uuid', external_id: P_TPDB },
    { source: 'tpdb', id_type: 'slug', external_id: 'jane-example' },
  ],
  facts: {
    tpdb: [
      { field: 'name', value: 'Jane Example', fetched_at: '2026-12-20T10:00:00Z' },
      { field: 'bio', value: 'Bio from the provider', fetched_at: '2026-12-20T10:00:00Z' },
      { field: 'eye', value: 'Brown', fetched_at: '2026-12-20T10:00:00Z' },
      { field: 'image_url', value: 'https://cdn.theporndb.net/performer/a.jpg', fetched_at: '2026-12-20T10:00:00Z' },
      { field: 'aliases', value: ['J. Example'], fetched_at: '2026-12-20T10:00:00Z' },
    ],
    manual: [{ field: 'bio', value: 'Hand-written bio', fetched_at: null }],
    iafd: [
      { field: 'height', value: '170cm', fetched_at: null },
      { field: 'bio', value: 'Third bio', fetched_at: null },
    ],
  },
  credits: [
    {
      work_id: W_HUB,
      kind: 'scene',
      title: 'Night Shift',
      date: '2024-03-01T00:00:00.000Z',
      release_date: '2024-03-01',
      duration_s: 1800,
      studio: 'Studio Example',
      filmography: {
        uuid: W_TPDB,
        cast: ['Jane Example'],
        meta: {
          poster: 'https://cdn.theporndb.net/scene/p.jpg',
          image: 'https://evil.example/x.jpg',
          names: ['John Example'],
        },
      },
    },
    { work_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', kind: 'video', title: 'Not a film', date: null },
  ],
  assets: [],
});

function fakeHub(routes) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    const handler = routes[u.pathname];
    const out = typeof handler === 'function' ? await handler(u) : handler;
    if (out === undefined) return new Response('{"error":"not found"}', { status: 404 });
    if (out instanceof Error) throw out;
    if (out && out.__status) return new Response('x', { status: out.__status });
    return new Response(JSON.stringify(out), { status: 200 });
  };
  return { calls, fetchImpl };
}

function make(t, routes, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-mhub-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = fakeHub(routes);
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const logs = [];
  const build = (extra = {}) =>
    hub.createHub({
      baseUrl: 'http://hub.example:8091',
      dir,
      fetchImpl: f.fetchImpl,
      now: () => clock.t,
      log: (m) => logs.push(m),
      ...opts,
      ...extra,
    });
  return { h: build(), build, dir, clock, logs, calls: f.calls };
}
const PERSON_PATH = `/api/persons/by-external/tpdb/${P_TPDB}`;

test('configuration: URL parsing and the environment flag', () => {
  assert.equal(hub.parseBaseUrl('http://hub.example:8091/'), 'http://hub.example:8091');
  assert.equal(hub.parseBaseUrl('http://user:pw@hub.example'), null);
  assert.equal(hub.parseBaseUrl('http://hub.example/api'), null);
  assert.equal(hub.parseBaseUrl('ftp://hub.example'), null);
  assert.equal(hub.parseBaseUrl(''), null);
  assert.equal(hub.parseEnvFlag('1'), true);
  assert.equal(hub.parseEnvFlag('off'), false);
  assert.equal(hub.parseEnvFlag(''), null);
  assert.equal(hub.parseEnvFlag(undefined), null);
});

test('off by default: no request is made and every read answers null', async (t) => {
  const { h, calls } = make(t, { [PERSON_PATH]: personAnswer() });
  assert.equal(h.configured(), true);
  assert.equal(h.enabled(), false);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.equal(h.peek('person', P_TPDB, 'adult'), null);
  assert.equal(await h.resolve({ person: [P_TPDB] }, 'adult'), null);
  assert.deepEqual(calls, []);
});

test('no URL: the feature does not exist and cannot be turned on', (t) => {
  const { build } = make(t, {});
  const h = build({ baseUrl: '' });
  assert.equal(h.configured(), false);
  assert.equal(h.setEnabled(true).status, 409);
  assert.equal(h.enabled(), false);
  assert.equal(build({ baseUrl: '', envFlag: '1' }).enabled(), false, 'the env flag cannot enable an unconfigured hub');
});

test('flag: stored toggle survives a restart; the environment overrides it', (t) => {
  const { h, build } = make(t, {});
  assert.equal(h.setEnabled(true).ok, true);
  assert.equal(build().enabled(), true, 'read back from metadata-hub.json');
  const forcedOff = build({ envFlag: '0' });
  assert.equal(forcedOff.enabled(), false, 'METADATA_HUB_ENABLED=0 is the rollback switch');
  assert.equal(forcedOff.setEnabled(true).status, 409);
  assert.equal(forcedOff.status().flag, 'environment');
  assert.equal(build({ envFlag: '1' }).enabled(), true);
});

test('person: mapped to a performer detail, cached, and one request per record', async (t) => {
  const { h, calls } = make(t, { [PERSON_PATH]: personAnswer() });
  h.setEnabled(true);
  const rec = await h.record('person', P_TPDB, 'adult');
  assert.equal(rec.hubId, P_HUB);
  assert.equal(rec.audience, 'adult');
  assert.equal(rec.stale, false);
  assert.equal(rec.sourceFetchedAt, Date.parse('2026-12-20T10:00:00Z'));
  const d = performers.sanitiseDetail(rec.detail);
  assert.equal(d.name, 'Jane Example');
  assert.equal(d.bio, 'Hand-written bio', 'manual outranks every external source');
  assert.equal(d.eyes, 'Brown', "the 'eye' fact spelling is understood");
  assert.equal(d.height, '170cm', 'a field only a lower source carries is still used');
  assert.equal(d.slug, 'jane-example');
  assert.deepEqual(d.images, ['https://cdn.theporndb.net/performer/a.jpg']);
  assert.equal(d.scenes.length, 1, "kind 'video' is not filmography");
  assert.equal(d.scenes[0].providerId, W_TPDB);
  assert.equal(d.scenes[0].date, '2024-03-01');
  assert.equal(d.scenes[0].durationMin, 30);
  assert.equal(d.scenes[0].posterUrl, 'https://cdn.theporndb.net/scene/p.jpg');
  assert.ok(!JSON.stringify(d).includes('evil.example'), 'a picture from an unlisted host is dropped');
  assert.deepEqual(
    d.scenes[0].performers.map((p) => p.name),
    ['Jane Example', 'John Example'],
  );

  await h.record('person', P_TPDB, 'adult');
  assert.ok(h.peek('person', P_TPDB, 'adult'));
  assert.equal(calls.length, 1, 'the second read is served from the cache');
  assert.equal(calls[0], `${PERSON_PATH}?audience=adult&pack=filmography`);
});

test('audience: a general read never receives an adult record, and the reverse', async (t) => {
  // An older or misbehaving API that ignores ?audience= and answers anyway.
  const { h, calls } = make(t, { [PERSON_PATH]: personAnswer('adult') }, { generalToken: 'tok-general' });
  h.setEnabled(true);
  assert.equal(await h.record('person', P_TPDB, 'general'), null, 'adult answer refused for a general read');
  assert.equal(h.peek('person', P_TPDB, 'general'), null);
  assert.ok((await h.record('person', P_TPDB, 'adult')) === null, 'the breaker is open after the refusal');
  assert.equal(calls.length, 1);
  assert.equal(await h.record('person', P_TPDB, 'everyone'), null, 'an unnamed audience is never asked for');
});

test('audience: cache entries are per audience; unknown audience is refused', async (t) => {
  const { h, clock } = make(t, {
    [PERSON_PATH]: (u) => personAnswer(u.searchParams.get('audience') === 'adult' ? 'adult' : 'unknown'),
  });
  h.setEnabled(true);
  assert.ok(await h.record('person', P_TPDB, 'adult'));
  clock.t += hub.BREAKER_MS + 1;
  assert.equal(await h.record('person', P_TPDB, 'general'), null, "'unknown' is not general");
  assert.equal(h.peek('person', P_TPDB, 'general'), null, 'the adult cache entry does not answer a general peek');
  assert.ok(h.peek('person', P_TPDB, 'adult'));
});

test('fallback: hub down -> null, one timeout, breaker, then recovery', async (t) => {
  let down = true;
  const { h, calls, clock, logs } = make(t, {
    [PERSON_PATH]: () => (down ? Object.assign(new Error('connect ECONNREFUSED'), { name: 'Error' }) : personAnswer()),
  });
  h.setEnabled(true);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.equal(calls.length, 1, 'a dead hub costs one request, not one per read');
  assert.equal(h.status().breakerOpen, true);
  assert.match(h.status().lastError.message, /ECONNREFUSED/);
  assert.equal(logs.length, 1);
  down = false;
  clock.t += hub.BREAKER_MS + 1;
  assert.ok(await h.record('person', P_TPDB, 'adult'), 'served again once the breaker closes');
});

test('fallback: HTTP 500 and a malformed answer both mean local metadata', async (t) => {
  const a = make(t, { [PERSON_PATH]: { __status: 500 } });
  a.h.setEnabled(true);
  assert.equal(await a.h.record('person', P_TPDB, 'adult'), null);
  assert.match(a.h.status().lastError.message, /HTTP 500/);
  const b = make(t, { [PERSON_PATH]: { person: { id: 'not-a-uuid', audience: 'adult' } } });
  b.h.setEnabled(true);
  assert.equal(await b.h.record('person', P_TPDB, 'adult'), null);
  assert.match(b.h.status().lastError.message, /shape/);
});

test('stale cache: served at once while the hub is down, refreshed when it is back', async (t) => {
  let down = false;
  let bio = 'first';
  const { h, calls, clock } = make(t, {
    [PERSON_PATH]: () => {
      if (down) return new Error('down');
      const a = personAnswer();
      a.facts.manual = [{ field: 'bio', value: bio }];
      return a;
    },
  });
  h.setEnabled(true);
  await h.record('person', P_TPDB, 'adult');
  clock.t += hub.FRESH_MS + 1;
  down = true;
  const stale = await h.record('person', P_TPDB, 'adult');
  assert.equal(stale.stale, true);
  assert.equal(stale.detail.bio, 'first');
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 2, 'one background refresh attempt');
  assert.equal((await h.record('person', P_TPDB, 'adult')).detail.bio, 'first', 'still served during the outage');
  assert.equal(calls.length, 2, 'the breaker keeps the hub alone');
  down = false;
  bio = 'second';
  clock.t += hub.BREAKER_MS + 1;
  await h.record('person', P_TPDB, 'adult');
  await new Promise((r) => setImmediate(r));
  assert.equal((await h.record('person', P_TPDB, 'adult')).detail.bio, 'second');
  clock.t += hub.STALE_MS + 1;
  assert.equal(h.peek('person', P_TPDB, 'adult'), null, 'past the stale window the record is not used');
});

test('unknown record: remembered, not asked for again within the hour', async (t) => {
  const { h, calls, clock } = make(t, {});
  h.setEnabled(true);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.equal(calls.length, 1);
  assert.equal(h.status().breakerOpen, false, 'a 404 is an answer, not a failure');
  assert.equal(h.status().cache.missing, 1);
  clock.t += hub.MISSING_MS + 1;
  await h.record('person', P_TPDB, 'adult');
  assert.equal(calls.length, 2);
});

test('concurrent first reads share one request; the cache survives a restart', async (t) => {
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const { h, build, calls } = make(t, {
    [PERSON_PATH]: async () => {
      await gate;
      return personAnswer();
    },
  });
  h.setEnabled(true);
  const both = Promise.all([h.record('person', P_TPDB, 'adult'), h.record('person', P_TPDB, 'adult')]);
  release();
  const [a, b] = await both;
  assert.equal(a.hubId, b.hubId);
  assert.equal(calls.length, 1);
  const again = build();
  assert.ok(again.peek('person', P_TPDB, 'adult'), 'read back from metadata-hub-cache.json');
});

test('resolve: many ids in chunked calls; other-audience hits are dropped', async (t) => {
  const ids = Array.from({ length: 230 }, (_, i) => `id-${i}`);
  const { h, calls } = make(t, {
    '/api/resolve': (u) => ({
      persons: Object.fromEntries(
        u.searchParams
          .getAll('person')
          .map((k) => [k, k.endsWith('-7') ? { id: P_HUB, audience: 'general' } : { id: P_HUB, audience: 'adult' }]),
      ),
      works: {},
      studios: Object.fromEntries(u.searchParams.getAll('studio').map((k) => [k, null])),
    }),
  });
  h.setEnabled(true);
  const out = await h.resolve({ person: ids, studio: ['77'] }, 'adult');
  assert.equal(calls.length, 3, '231 keys in chunks of 100');
  assert.ok(calls.every((c) => c.startsWith('/api/resolve?audience=adult&')));
  assert.equal(out.person.size, 229, 'the one id answered as general was dropped');
  assert.equal(out.person.has('id-7'), false);
  assert.equal(out.studio.size, 0);
});

test('resolve: an older hub API without the route is a failure, not an empty match', async (t) => {
  const { h } = make(t, {});
  h.setEnabled(true);
  assert.equal(await h.resolve({ person: ['x'] }, 'adult'), null);
  assert.match(h.status().lastError.message, /update the hub API/);
});

const FILMS = [
  {
    id: 'a/Studio Example/Night Shift.mp4',
    title: 'Night Shift',
    titles: ['Night Shift'],
    year: 2024,
    date: null,
    studio: 'Studio Example',
    actors: [],
    override: { providerId: W_TPDB, kind: 'scene' },
  },
  {
    id: 'a/Studio Example/Day Shift.mp4',
    title: 'Day Shift',
    titles: ['Day Shift'],
    year: 2023,
    date: null,
    studio: 'Studio Example',
    actors: [],
    override: null,
  },
  {
    id: 'a/Studio Example/Twin.mp4',
    title: 'Twin',
    titles: ['Twin'],
    year: null,
    date: null,
    studio: 'Studio Example',
    actors: [],
    override: null,
  },
  {
    id: 'a/Studio Example/Wrong Year.mp4',
    title: 'Wrong Year',
    titles: ['Wrong Year'],
    year: 2010,
    date: null,
    studio: 'Other',
    actors: [],
    override: null,
  },
  {
    id: 'a/Studio Example/Unlisted.mp4',
    title: 'Unlisted',
    titles: ['Unlisted'],
    year: null,
    date: null,
    studio: 'Studio Example',
    actors: [],
    override: { providerId: 'missing-id', kind: 'scene' },
  },
];
const INDEX = [
  {
    id: W_HUB,
    kind: 'scene',
    title: 'Night Shift',
    release_date: '2024-03-01',
    studio: 'Studio Example',
    tpdb_uuid: W_TPDB,
    audience: 'adult',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
    kind: 'scene',
    title: 'Day Shift',
    release_date: '2023-05-05',
    studio: 'Studio Example',
    tpdb_uuid: null,
    audience: 'adult',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
    kind: 'scene',
    title: 'Twin',
    release_date: '2020-01-01',
    studio: 'A',
    tpdb_uuid: null,
    audience: 'adult',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3',
    kind: 'movie',
    title: 'Twin',
    release_date: '2021-01-01',
    studio: 'B',
    tpdb_uuid: null,
    audience: 'adult',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4',
    kind: 'scene',
    title: 'Wrong Year',
    release_date: '2020-01-01',
    studio: 'Elsewhere',
    tpdb_uuid: null,
    audience: 'adult',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5',
    kind: 'scene',
    title: 'Day Shift',
    release_date: '2023-05-05',
    studio: 'Studio Example',
    tpdb_uuid: null,
    audience: 'general',
  },
];

test('sync: links by confirmed external id only; titles are suggestions', async (t) => {
  const { h, build, calls } = make(t, {
    '/api/resolve': () => ({
      persons: { [`tpdb:${P_TPDB}`]: { id: P_HUB, audience: 'adult' } },
      works: { [`tpdb:${W_TPDB}`]: { id: W_HUB, audience: 'adult' }, 'tpdb:missing-id': null },
      studios: { 'tpdb:77': { id: S_HUB, audience: 'adult' } },
    }),
    '/api/works/index': () => ({ audience: 'adult', works: INDEX, next: null }),
  });
  assert.equal((await h.sync({ films: FILMS }, 'adult', performers)).ok, false, 'refused while the flag is off');
  h.setEnabled(true);
  const out = await h.sync(
    {
      films: FILMS,
      performers: [{ name: 'Jane Example', providerId: P_TPDB }],
      studios: [
        { name: 'Studio Example', providerId: '77' },
        { name: 'Other', providerId: '78' },
      ],
    },
    'adult',
    performers,
  );
  assert.equal(out.ok, true);
  const r = out.report;
  assert.deepEqual([r.films.total, r.films.withExternalId, r.films.linked], [5, 2, 1]);
  assert.deepEqual(r.films.notInHub, ['a/Studio Example/Unlisted.mp4']);
  assert.deepEqual(
    r.films.suggested.map((s) => [s.filmId, s.hubId]),
    [['a/Studio Example/Day Shift.mp4', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1']],
    'one exact title with a matching year; the general twin of it was dropped',
  );
  assert.equal(r.films.ambiguous, 1, 'a title matching two works is not suggested');
  assert.equal(r.films.unmatched, 2, 'the year-conflict film and the film the hub does not know');
  assert.deepEqual([r.performers.linked, r.studios.linked], [1, 1]);
  assert.deepEqual(r.studios.notInHub, ['Other']);
  assert.equal(calls.filter((c) => c.startsWith('/api/resolve')).length, 1, 'one batch call for the whole library');
  assert.equal(calls.filter((c) => c.startsWith('/api/works/index')).length, 1);

  assert.equal(h.linkOf('films', FILMS[0].id, W_TPDB), W_HUB);
  assert.equal(h.linkOf('films', FILMS[0].id, 'another-record'), null, 'a re-confirmed override invalidates the link');
  assert.equal(h.linkOf('films', FILMS[1].id, ''), null, 'a suggestion links nothing');
  assert.equal(build().linkOf('performers', 'Jane Example', P_TPDB), P_HUB, 'links persist');
  assert.equal(build({ envFlag: '0' }).linkOf('performers', 'Jane Example', P_TPDB), null, 'flag off hides them');
  assert.deepEqual(h.status().links, { films: 1, performers: 1, studios: 1 });
});

test('reset: drops the fetched records, keeps links unless asked', async (t) => {
  const { h } = make(t, {
    [PERSON_PATH]: personAnswer(),
    '/api/resolve': () => ({
      persons: { [`tpdb:${P_TPDB}`]: { id: P_HUB, audience: 'adult' } },
      works: {},
      studios: {},
    }),
  });
  h.setEnabled(true);
  await h.record('person', P_TPDB, 'adult');
  await h.sync({ films: [], performers: [{ name: 'Jane Example', providerId: P_TPDB }] }, 'adult', performers);
  h.reset();
  assert.equal(h.peek('person', P_TPDB, 'adult'), null);
  assert.equal(h.status().links.performers, 1);
  h.reset({ links: true });
  assert.equal(h.status().links.performers, 0);
});

test('mergeDetail: local fields win, the hub fills gaps and adds rows', () => {
  const local = performers.sanitiseDetail({
    providerId: P_TPDB,
    name: 'Jane Example',
    bio: 'Local bio',
    nationality: null,
    images: ['https://cdn.theporndb.net/performer/local.jpg'],
    scenes: [{ providerId: W_TPDB, title: 'Night Shift (local title)', date: '2024-03-01' }],
    counts: { scenes: 40 },
  });
  const fromHub = performers.sanitiseDetail({
    providerId: P_TPDB,
    name: 'Jane E.',
    bio: 'Hub bio',
    nationality: 'Exampleland',
    images: ['https://cdn.theporndb.net/performer/a.jpg'],
    scenes: [
      { providerId: W_TPDB, title: 'Night Shift', date: '2024-03-01' },
      { providerId: '33333333-3333-4333-8333-333333333333', title: 'Extra', date: '2022-01-01' },
    ],
    counts: { scenes: 2, movies: 5 },
  });
  const m = hub.mergeDetail(local, fromHub);
  assert.equal(m.name, 'Jane Example');
  assert.equal(m.bio, 'Local bio');
  assert.equal(m.nationality, 'Exampleland');
  assert.deepEqual(
    m.scenes.map((r) => r.title),
    ['Night Shift (local title)', 'Extra'],
  );
  assert.deepEqual(m.images, [
    'https://cdn.theporndb.net/performer/local.jpg',
    'https://cdn.theporndb.net/performer/a.jpg',
  ]);
  assert.deepEqual(m.counts, { scenes: 40, movies: 5 });
  assert.equal(hub.mergeDetail(local, null), local, 'no hub record: the local detail itself');
  assert.equal(hub.mergeDetail(null, fromHub), fromHub);
  assert.equal(hub.mergeDetail(null, null), null);
  assert.equal(local.bio, 'Local bio', 'the local detail is not mutated');
  assert.equal(local.scenes.length, 1);
});

test('hubImage: https on a listed host only', () => {
  assert.equal(hub.hubImage('https://cdn.theporndb.net/a/b.jpg'), 'https://cdn.theporndb.net/a/b.jpg');
  assert.equal(hub.hubImage('http://cdn.theporndb.net/a.jpg'), null);
  assert.equal(hub.hubImage('https://cdn.theporndb.net:8443/a.jpg'), null);
  assert.equal(hub.hubImage('https://cdn.theporndb.net.evil.example/a.jpg'), null);
  assert.equal(hub.hubImage('https://user@cdn.theporndb.net/a.jpg'), null);
  assert.equal(hub.hubImage('/mnt/media/a.jpg'), null);
});

test('stored files: a damaged or foreign shape degrades to empty, never throws', () => {
  assert.deepEqual(hub.normaliseState('nonsense').links, { films: {}, performers: {}, studios: {} });
  assert.equal(hub.normaliseState({ enabled: 'yes' }).enabled, false, 'only a literal true enables');
  assert.deepEqual(hub.normaliseCache({ version: 99, records: { a: { at: 1, missing: true } } }).records, {});
  assert.deepEqual(
    hub.normaliseCache({ version: 1, records: { a: { at: 1, hubId: 'x', audience: 'adult', detail: {} } } }).records,
    {},
  );
});

test('matchOwned: the indexed title match answers exactly what the pairwise scan does', () => {
  const titles = [
    'Night Shift',
    'Day Shift',
    'The Long Road',
    'Long Road',
    'Twin',
    'Twin',
    'Studio Example - Sunset',
    'Sunset',
  ];
  const films = titles.map((title, i) => ({
    id: `f${i}`,
    title,
    titles: [title, `${title} 1080p`],
    year: 2018 + (i % 4),
    date: null,
    studio: i % 2 ? 'Studio Example' : 'Other Studio',
    actors: ['Jane Example'],
    override: null,
  }));
  const rows = [];
  for (const title of [...titles, 'Unknown', 'night shift', 'Sunset XXX']) {
    for (const year of [null, 2018, 2019, 2020, 2021, 2030]) {
      rows.push({ kind: 'scene', providerId: null, title, year, date: null, studio: 'Studio Example' });
    }
  }
  const expected = rows.map((row) => (films.find((f) => performers.titleMatch(row, f)) || { id: null }).id);
  assert.deepEqual(
    performers.matchOwned(rows, films).map((r) => r.ownedFilmId),
    expected,
  );
  assert.ok(expected.some(Boolean) && expected.some((x) => !x), 'the fixture exercises both outcomes');
});

test('an oversized answer is cut off while reading and means local metadata', async (t) => {
  let pulled = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  const { h } = make(
    t,
    {},
    {
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              pulled++;
              if (pulled > 200) c.close();
              else c.enqueue(chunk);
            },
          }),
          { status: 200 },
        ),
    },
  );
  h.setEnabled(true);
  assert.equal(await h.record('person', P_TPDB, 'adult'), null);
  assert.match(h.status().lastError.message, /over \d+ bytes/);
  assert.ok(pulled < 40, `the read stopped near the cap (${pulled} MiB pulled of 200)`);
});

test('the read token is sent as a bearer header, only when it is one printable word', async (t) => {
  const seen = [];
  const run = async (token) => {
    const { h, logs } = make(
      t,
      {},
      {
        token,
        fetchImpl: async (url, init) => {
          seen.push({ url: String(url), headers: init.headers, redirect: init.redirect });
          return new Response('{"error":"not found"}', { status: 404 });
        },
      },
    );
    h.setEnabled(true);
    await h.record('person', P_TPDB, 'adult');
    return { last: seen[seen.length - 1], logs, status: JSON.stringify(h.status()) };
  };
  const SECRET = 'mh1.c_0123abcd.S3cretPartOfTheToken';
  const sent = await run(`  ${SECRET}\n`);
  assert.equal(sent.last.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(sent.last.redirect, 'error', 'a redirect cannot carry the token to another host');
  assert.ok(sent.last.url.startsWith('http://hub.example:8091/'), 'the token goes to the configured origin only');
  assert.ok(!sent.logs.join('\n').includes(SECRET) && !sent.status.includes(SECRET), 'the token is neither logged nor in the status');
  for (const bad of [undefined, null, '', '   ', 'two words', 'line\nbreak', 'x'.repeat(301), 42]) {
    const r = await run(bad);
    assert.deepEqual(Object.keys(r.last.headers), ['accept'], `no authorization header for ${JSON.stringify(bad)}`);
  }
});

// --- Unified Identity (hub 1.2) ------------------------------------------------
const I_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const P2_HUB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const P3_HUB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const RESOLVE_PATH = '/api/v1/identities/resolve';
const VIEW_PATH = `/api/v1/identities/${I_ID}`;
const resolveAnswer = (hit = { identity_id: I_ID, person_id: P_HUB, member_count: 2 }) => ({
  identities: { [`tpdb:${P_TPDB}`]: hit },
});
const identityAnswer = () => ({
  identity: { id: I_ID, display_name: 'Jane Example', kind: 'person', member_count: 3 },
  members: [
    {
      person_id: P_HUB,
      kind: 'performer',
      audience: 'adult',
      display_name: 'Jane Example',
      external_ids: [
        { source: 'tpdb', id_type: 'uuid', external_id: P_TPDB, external_url: 'https://tpdb.example/p/jane' },
      ],
      accounts: [
        {
          platform: 'instagram',
          id_type: 'handle',
          account_id: 'jane',
          url: 'https://instagram.example/jane',
          kind: 'external',
          audience: 'adult',
          verified: true,
        },
        { platform: 'site', account_id: 'jane-x', url: 'javascript:alert(1)', kind: 'external', verified: false },
        { platform: 'ftp', account_id: 'jane-f', url: 'ftp://files.example/jane', kind: 'external', verified: 'yes' },
      ],
    },
    {
      person_id: P2_HUB,
      kind: 'creator',
      audience: 'adult',
      display_name: 'Jane E',
      external_ids: [{ source: 'elitogram', id_type: 'local', external_id: '42', external_url: null }],
      accounts: [],
    },
    { person_id: P3_HUB, kind: 'creator', audience: 'general', display_name: 'Jane Daytime', external_ids: [], accounts: [] },
  ],
});

test('identity: resolve then view, normalised, cached, one audience only', async (t) => {
  const { h, calls, build } = make(t, { [RESOLVE_PATH]: () => resolveAnswer(), [VIEW_PATH]: identityAnswer });
  h.setEnabled(true);
  const id = await h.identity('adult', 'tpdb', P_TPDB);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], `${RESOLVE_PATH}?audience=adult&key=tpdb%3A${P_TPDB}`);
  assert.equal(calls[1], `${VIEW_PATH}?audience=adult`);
  assert.equal(id.id, I_ID);
  assert.equal(id.displayName, 'Jane Example');
  assert.deepEqual(
    id.profiles.map((p) => [p.personId, p.name, p.kind, p.audience]),
    [
      [P_HUB, 'Jane Example', 'performer', 'adult'],
      [P2_HUB, 'Jane E', 'creator', 'adult'],
    ],
    'the member of another audience is dropped',
  );
  assert.equal(id.memberCount, 2, 'the count is of the profiles kept, not the number the hub states');
  assert.ok(!JSON.stringify(id).includes('Jane Daytime'));
  assert.deepEqual(id.profiles[0].externalIds, [
    { source: 'tpdb', idType: 'uuid', externalId: P_TPDB, url: 'https://tpdb.example/p/jane' },
  ]);
  assert.deepEqual(id.profiles[0].accounts, [
    { platform: 'instagram', accountId: 'jane', url: 'https://instagram.example/jane', verified: true, kind: 'external' },
    { platform: 'site', accountId: 'jane-x', url: null, verified: false, kind: 'external' },
    { platform: 'ftp', accountId: 'jane-f', url: null, verified: false, kind: 'external' },
  ]);
  assert.deepEqual(await h.identity('adult', 'tpdb', P_TPDB), id);
  assert.deepEqual(h.peekIdentity('adult', 'tpdb', P_TPDB), id);
  assert.equal(calls.length, 2, 'the second read is served from the cache');
  assert.equal(h.peekIdentity('general', 'tpdb', P_TPDB), null, 'the cache is per audience');
  assert.deepEqual(await build().identity('adult', 'tpdb', P_TPDB), id, 'the cache survives a restart');
  assert.equal(calls.length, 2);
  assert.equal(await h.identity('everyone', 'tpdb', P_TPDB), null);
  assert.equal(await h.identity('adult', 'not a source', P_TPDB), null);
  assert.equal(await h.identity('adult', 'tpdb', ''), null);
  assert.equal(calls.length, 2, 'a refused argument makes no request');
});

test('identity refs: one batched lookup per chunk, per audience, each with its own token', async (t) => {
  const seen = [];
  const routes = {
    [RESOLVE_PATH]: (u) => {
      const out = {};
      for (const k of u.searchParams.getAll('key')) out[k] = k.endsWith(':7') ? null : { identity_id: I_ID, person_id: P_HUB, member_count: k.endsWith(':2') ? 3 : 1 };
      return { audience: u.searchParams.get('audience'), identities: out };
    },
  };
  const { calls, build } = make(t, routes, { envFlag: '1' });
  const f = (headers) => async (url, init) => { seen.push({ url, auth: init.headers.authorization || null }); return headers(url, init); };
  const base = build();
  // No general token: no general request is made at all, and the 18+ token is never used for one.
  const only18 = hub.createHub({ baseUrl: 'http://hub.example:8091', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-mhub-')), envFlag: '1', token: 'tok-adult',
    fetchImpl: f(async () => new Response('{}', { status: 200 })) });
  assert.equal((await only18.identityRefs('general', ['grabbit:1'])).size, 0);
  assert.equal(seen.length, 0, 'a general read without a general client is not sent');

  const keys = Array.from({ length: 230 }, (_, i) => `grabbit:${i + 1}`);
  const got = await base.identityRefs('general', keys);
  assert.equal(got.size, 0, 'the plain test hub has no general token either');
  assert.equal(calls.length, 0);

  const both = hub.createHub({ baseUrl: 'http://hub.example:8091', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-mhub-')), envFlag: '1', token: 'tok-adult', generalToken: 'tok-general',
    fetchImpl: f(async (url) => { const u = new URL(url); return new Response(JSON.stringify(routes[RESOLVE_PATH](u)), { status: 200 }); }) });
  const g = await both.identityRefs('general', keys);
  assert.equal(seen.length, 3, '230 keys travel in three requests');
  assert.ok(seen.every((c) => c.auth === 'Bearer tok-general' && c.url.includes('audience=general')));
  assert.equal(g.size, 229, 'a key the hub does not know is left out');
  assert.deepEqual(g.get('grabbit:2'), { id: I_ID, profileCount: 3 });
  assert.deepEqual(g.get('grabbit:1'), { id: I_ID, profileCount: 1 });
  assert.equal(g.has('grabbit:7'), false);
  await both.identityRefs('general', keys);
  assert.equal(seen.length, 3, 'answers, and misses, are remembered');
  seen.length = 0;
  await both.identityRefs('adult', ['grabbit:900']);
  assert.deepEqual(seen.map((c) => c.auth), ['Bearer tok-adult']);
  assert.ok(seen[0].url.includes('audience=adult'));
  assert.equal((await both.identityRefs('everyone', keys)).size, 0);
  assert.equal((await both.identityRefs('general', ['not a key', 'a:b c', 42])).size, 0);
});

test('identity refs: a hub that is down or refuses the token leaves the list alone', async (t) => {
  let mode = 'down';
  const fetchImpl = async () => { if (mode === 'down') throw new Error('connect ECONNREFUSED'); return new Response('x', { status: mode }); };
  const mk = () => hub.createHub({ baseUrl: 'http://hub.example:8091', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-mhub-')), envFlag: '1', token: 'a', generalToken: 'g', fetchImpl, log: () => {} });
  const down = mk();
  assert.equal((await down.identityRefs('general', ['grabbit:1', 'grabbit:2'])).size, 0);
  assert.ok(down.status().lastError, 'a hub that is down opens the breaker');
  mode = 403;
  const refused = mk();
  assert.equal((await refused.identityRefs('general', ['grabbit:1'])).size, 0);
  assert.equal(refused.status().lastError, null, 'a refused token does not pause the reads that work');
  mode = 404;
  assert.equal((await mk().identityRefs('general', ['grabbit:1'])).size, 0, 'a hub without identities');
});

test('identity: an answer with no member of the asked audience is refused', async (t) => {
  const { h } = make(t, {
    [RESOLVE_PATH]: () => resolveAnswer(),
    [VIEW_PATH]: () => ({ ...identityAnswer(), members: identityAnswer().members.slice(2) }),
  });
  h.setEnabled(true);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(h.status().breakerOpen, true);
  assert.match(h.status().lastError.message, /adult identity/);
});

test('identity: a null key is null and remembered; no view request', async (t) => {
  const { h, calls, clock } = make(t, { [RESOLVE_PATH]: () => resolveAnswer(null), [VIEW_PATH]: identityAnswer });
  h.setEnabled(true);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.deepEqual(calls.length, 1);
  assert.equal(h.status().breakerOpen, false);
  assert.equal(h.status().cache.missing, 1);
  clock.t += hub.MISSING_MS + 1;
  await h.identity('adult', 'tpdb', P_TPDB);
  assert.equal(calls.length, 2);
});

test('identity: an older hub (404) is null, remembered as missing, and pauses nothing', async (t) => {
  const { h, calls } = make(t, { [PERSON_PATH]: () => personAnswer() });
  h.setEnabled(true);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(calls.length, 1, 'not asked again within the hour');
  assert.equal(h.status().cache.missing, 1);
  assert.equal(h.status().breakerOpen, false, 'a 404 is an answer, not a failure');
  assert.ok(await h.record('person', P_TPDB, 'adult'), 'record reads go on');
});

test('identity: a token that may not read identities does not pause record reads', async (t) => {
  const { h, calls } = make(t, { [RESOLVE_PATH]: { __status: 403 }, [PERSON_PATH]: () => personAnswer() });
  h.setEnabled(true);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(await h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(calls.length, 1);
  assert.equal(h.status().breakerOpen, false);
  assert.ok(await h.record('person', P_TPDB, 'adult'));
});

test('identity: hub disabled or unconfigured -> no request; hub down -> null and the shared pause', async (t) => {
  const off = make(t, { [RESOLVE_PATH]: () => resolveAnswer(), [VIEW_PATH]: identityAnswer });
  assert.equal(await off.h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(off.h.peekIdentity('adult', 'tpdb', P_TPDB), null);
  const none = make(t, { [RESOLVE_PATH]: () => resolveAnswer() }, { baseUrl: '' });
  assert.equal(await none.h.identity('adult', 'tpdb', P_TPDB), null);
  const forcedOff = make(t, { [RESOLVE_PATH]: () => resolveAnswer() }, { envFlag: '0' });
  assert.equal(await forcedOff.h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(off.calls.length + none.calls.length + forcedOff.calls.length, 0);

  const down = make(t, { [RESOLVE_PATH]: () => new Error('connect ECONNREFUSED'), [PERSON_PATH]: () => personAnswer() });
  down.h.setEnabled(true);
  assert.equal(await down.h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(await down.h.identity('adult', 'tpdb', P_TPDB), null);
  assert.equal(await down.h.record('person', P_TPDB, 'adult'), null);
  assert.equal(down.calls.length, 1, 'a dead hub costs one request');
  assert.equal(down.h.status().breakerOpen, true);
});

test('identity: the read token is sent on both requests, redirects refused', async (t) => {
  const seen = [];
  const { h } = make(
    t,
    {},
    {
      token: 'mh1.c_0123abcd.S3cretPartOfTheToken',
      fetchImpl: async (url, init) => {
        seen.push({ url: String(url), auth: init.headers.authorization, redirect: init.redirect });
        const body = new URL(url).pathname === RESOLVE_PATH ? resolveAnswer() : identityAnswer();
        return new Response(JSON.stringify(body), { status: 200 });
      },
    },
  );
  h.setEnabled(true);
  assert.ok(await h.identity('adult', 'tpdb', P_TPDB));
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.equal(s.auth, 'Bearer mh1.c_0123abcd.S3cretPartOfTheToken');
    assert.equal(s.redirect, 'error');
    assert.ok(s.url.startsWith('http://hub.example:8091/api/v1/identities/'));
  }
});

test('identity: a general view drops an account the hub marks adult', () => {
  const answer = identityAnswer();
  answer.members = [{ ...answer.members[0], audience: 'general' }];
  const out = hub.identityToDetail(answer, 'general');
  assert.deepEqual(out.profiles[0].accounts.map((a) => a.accountId), ['jane-x', 'jane-f']);
  assert.equal(hub.identityToDetail({ identity: { id: 'nope' }, members: answer.members }, 'general'), null);
  assert.equal(hub.identityToDetail(null, 'adult'), null);
});

test('identityView: short id, other profiles, accounts once, http(s) links only', () => {
  const FLIX = require('../public/hub/adflix');
  assert.equal(FLIX.identityView(null), null);
  assert.equal(FLIX.identityView({}), null);
  const identity = hub.identityToDetail(identityAnswer(), 'adult');
  identity.profiles[1].accounts = [
    { platform: 'Instagram', accountId: 'JANE', url: 'https://instagram.example/jane', verified: false },
    { platform: 'x', accountId: 'bad', url: 'javascript:alert(1)', verified: true },
  ];
  const v = FLIX.identityView(identity, { providerId: P_TPDB });
  assert.equal(v.id, I_ID);
  assert.equal(v.shortId, 'dddddddd');
  assert.equal(v.hasDetails, true);
  assert.deepEqual(v.otherProfiles, [{ name: 'Jane E', kind: 'creator' }]);
  assert.deepEqual(
    v.accounts.map((a) => [a.platform, a.handle, a.url, a.verified]),
    [
      ['instagram', 'jane', 'https://instagram.example/jane', true],
      ['site', 'jane-x', null, false],
      ['ftp', 'jane-f', null, false],
      ['x', 'bad', null, true],
    ],
  );
  const alone = FLIX.identityView({ id: I_ID, profiles: [{ personId: P_HUB, name: 'Jane', externalIds: [], accounts: [] }] });
  assert.equal(alone.hasDetails, false);
  assert.deepEqual(alone.accounts, []);
});

test('identity view: a later verified duplicate upgrades the row; self needs the TPDB source', () => {
  const FLIX = require('../public/hub/adflix');
  const v = FLIX.identityView({
    id: '99999999-9999-4999-8999-999999999999',
    profiles: [
      { name: 'A', externalIds: [{ source: 'iafd', externalId: 'same-id' }], accounts: [{ platform: 'instagram', accountId: 'dup', verified: false }] },
      { name: 'B', externalIds: [{ source: 'tpdb', externalId: 'same-id' }], accounts: [{ platform: 'Instagram', accountId: 'DUP', verified: true, url: 'https://instagram.com/dup' }] },
    ],
  }, { providerId: 'same-id' });
  assert.equal(v.accounts.length, 1);
  assert.equal(v.accounts[0].verified, true);
  assert.equal(v.accounts[0].url, 'https://instagram.com/dup');
  assert.deepEqual(v.otherProfiles.map((p) => p.name), ['A'], 'only the profile holding the TPDB id is this performer');
});
