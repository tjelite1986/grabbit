'use strict';
// Metadata Hub integration end to end: a real server process, a
// synthetic library and a fake hub on 127.0.0.1. Proves the flag (off =
// byte-identical answers and no request), the overlay, the links, the
// fallback when the hub goes away, and that no local file is rewritten.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { boot } = require('./helpers/guard-server');

const FILM_ID = 'adults/Studio Example/Night Shift/Night Shift.mp4';
const OTHER_ID = 'adults/Studio Example/Day Shift/Day Shift.mp4';
const P_TPDB = '11111111-1111-4111-8111-111111111111';
const P_HUB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const W_TPDB = '22222222-2222-4222-8222-222222222222';
const W_HUB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const W2_HUB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const S_HUB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const I_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const P2_HUB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

function seedLibrary(root) {
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put(FILM_ID, 'film');
  put(
    'adults/Studio Example/Night Shift/Night Shift.nfo',
    '<movie><title>Night Shift</title><year>2024</year><actor><name>Jane Example</name></actor></movie>',
  );
  put(OTHER_ID, 'film');
  put(
    'adults/Studio Example/Day Shift/Day Shift.nfo',
    '<movie><title>Day Shift</title><year>2023</year><actor><name>Jane Example</name></actor></movie>',
  );
  return flix;
}

// A fake hub speaking the read API. `state.audience` is what it claims
// its records are; `state.requests` counts every call.
async function fakeHub(t) {
  const state = { requests: [], audience: 'adult' };
  const person = () => ({
    person: { id: P_HUB, audience: state.audience, display_name: 'Jane Example' },
    external_ids: [{ source: 'tpdb', id_type: 'uuid', external_id: P_TPDB }],
    facts: {
      tpdb: [
        { field: 'name', value: 'Jane Example', fetched_at: new Date().toISOString() },
        { field: 'bio', value: 'Bio from the hub', fetched_at: new Date().toISOString() },
        { field: 'nationality', value: 'Exampleland', fetched_at: new Date().toISOString() },
      ],
    },
    credits: [
      {
        work_id: W_HUB,
        kind: 'scene',
        title: 'Night Shift',
        release_date: '2024-03-01',
        duration_s: 1800,
        studio: 'Studio Example',
        filmography: { uuid: W_TPDB, cast: ['Jane Example'] },
      },
      {
        work_id: W2_HUB,
        kind: 'scene',
        title: 'Elsewhere',
        release_date: '2022-01-01',
        duration_s: 600,
        studio: 'Other Studio',
        filmography: {
          uuid: '33333333-3333-4333-8333-333333333333',
          cast: ['Jane Example'],
          meta: { image: 'https://cdn.theporndb.net/scene/elsewhere.jpg' },
        },
      },
    ],
    assets: [],
  });
  const routes = {
    '/api/health': () => ({ status: 'ok', db: 'ok', features: ['audience', 'resolve'] }),
    [`/api/persons/by-external/tpdb/${P_TPDB}`]: person,
    [`/api/works/by-external/tpdb/${W_TPDB}`]: () => ({
      work: {
        id: W_HUB,
        kind: 'scene',
        audience: state.audience,
        title: 'Night Shift',
        date: '2024-03-01T00:00:00.000Z',
        duration_s: 1800,
        studio: 'Studio Example',
      },
      external_ids: [],
      cast: [{ display_name: 'Jane Example', audience: 'adult' }],
      tags: [{ label: 'Drama' }, { label: 'Night' }],
      assets: [],
    }),
    '/api/studios/by-external/tpdb/77': () => ({
      studio: { id: S_HUB, name: 'Studio Example Network', audience: state.audience, extras: {} },
      external_ids: [
        { source: 'tpdb', id_type: 'numeric', external_id: '77', external_url: 'https://studio.example/' },
      ],
      counts: { scene: 2 },
      works: [
        {
          work_id: W_HUB,
          kind: 'scene',
          title: 'Night Shift',
          release_date: '2024-03-01',
          duration_s: 1800,
          audience: 'adult',
          tpdb_uuid: W_TPDB,
          meta: null,
        },
      ],
    }),
    '/api/resolve': () => ({
      persons: { [`tpdb:${P_TPDB}`]: { id: P_HUB, audience: state.audience } },
      works: { [`tpdb:${W_TPDB}`]: { id: W_HUB, audience: state.audience } },
      studios: { 'tpdb:77': { id: S_HUB, audience: state.audience } },
    }),
    '/api/v1/identities/resolve': () => ({
      identities: { [`tpdb:${P_TPDB}`]: { identity_id: I_ID, person_id: P_HUB, member_count: 2 } },
    }),
    [`/api/v1/identities/${I_ID}`]: () => ({
      identity: { id: I_ID, display_name: 'Jane Example', kind: 'person', member_count: 2 },
      members: [
        {
          person_id: P_HUB,
          kind: 'performer',
          audience: state.audience,
          display_name: 'Jane Example',
          external_ids: [{ source: 'tpdb', id_type: 'uuid', external_id: P_TPDB, external_url: null }],
          accounts: [
            { platform: 'instagram', id_type: 'handle', account_id: 'jane', url: 'https://instagram.example/jane', kind: 'external', verified: true },
            { platform: 'site', id_type: 'handle', account_id: 'jane-x', url: 'javascript:alert(1)', kind: 'external', verified: false },
          ],
        },
        { person_id: P2_HUB, kind: 'creator', audience: 'general', display_name: 'Jane Daytime', external_ids: [], accounts: [] },
      ],
    }),
    '/api/works/index': () => ({
      audience: 'adult',
      next: null,
      works: [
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
          id: W2_HUB,
          kind: 'scene',
          title: 'Day Shift',
          release_date: '2023-04-04',
          studio: 'Studio Example',
          tpdb_uuid: null,
          audience: 'adult',
        },
      ],
    }),
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.requests.push(`${req.method} ${u.pathname}${u.search}`);
    const handler = routes[decodeURIComponent(u.pathname)];
    res.setHeader('Content-Type', 'application/json');
    if (!handler) {
      res.statusCode = 404;
      return res.end('{"error":"not found"}');
    }
    res.end(JSON.stringify(handler()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let open = true;
  const close = () =>
    new Promise((r) => {
      if (!open) return r();
      open = false;
      server.closeAllConnections();
      server.close(r);
    });
  t.after(close);
  return { state, close, url: `http://127.0.0.1:${server.address().port}` };
}

const post = (s, p, body) =>
  s.call(p, {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
const confirm = (s, targetType, target, candidate) =>
  post(s, '/api/hub/adflix/meta/confirm', { targetType, target, candidate });

async function setup(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-mhub-srv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const hub = await fakeHub(t);
  const s = await boot(t, {
    env: { ADFLIX_LIBRARY: flix, METADATA_HUB_URL: hub.url, METADATA_HUB_TIMEOUT_MS: '1500', ...env },
  });
  for (const [type, target, candidate] of [
    [
      'film',
      FILM_ID,
      {
        provider: 'tpdb',
        kind: 'scene',
        providerId: W_TPDB,
        title: 'Night Shift',
        year: 2024,
        actors: ['Jane Example'],
      },
    ],
    ['performer', 'Jane Example', { provider: 'tpdb', kind: 'performer', providerId: P_TPDB, name: 'Jane Example' }],
    ['studio', 'Studio Example', { provider: 'tpdb', kind: 'studio', providerId: '77', name: 'Studio Example' }],
  ]) {
    const r = await confirm(s, type, target, candidate);
    assert.equal(r.status, 200, `confirm ${type}: ${r.text}`);
  }
  return { s, hub, flix };
}

const PERFORMER = '/api/hub/adflix/performer?name=Jane%20Example';
const STUDIO = '/api/hub/adflix/studio?name=Studio%20Example';
const VIDEO = `/api/hub/adflix/video?filmId=${encodeURIComponent(FILM_ID)}`;
const LOCAL_FILES = [
  'adflix-overrides.json',
  'adflix-performer-cache.json',
  'adflix-studio-cache.json',
  'adflix-state.json',
];
const localBytes = (s) =>
  Object.fromEntries(
    LOCAL_FILES.map((f) => {
      try {
        return [f, fs.readFileSync(path.join(s.dataDir, f), 'utf8')];
      } catch {
        return [f, null];
      }
    }),
  );

test('flag off (default): no hub request, and the hub adds nothing to any answer', async (t) => {
  const { s, hub } = await setup(t);
  const status = await s.call('/api/hub/adflix/metadata-hub');
  assert.equal(status.status, 200);
  assert.equal(status.body.configured, true);
  assert.equal(status.body.enabled, false);
  assert.ok(!status.text.includes('127.0.0.1'), 'the hub address is never reported');
  for (const p of ['/api/hub/adflix', PERFORMER, STUDIO, VIDEO]) {
    const r = await s.call(p);
    assert.equal(r.status, 200, p);
    assert.ok(!/metadataHub/.test(r.text), `${p} carries no hub field`);
    assert.ok(!r.text.includes('Bio from the hub'), p);
  }
  const sync = await post(s, '/api/hub/adflix/metadata-hub/sync');
  assert.equal(sync.status, 422);
  assert.deepEqual(hub.state.requests, [], 'the hub was never contacted');
});

test('flag on: overlay, links, fallback, and off again restores every answer', async (t) => {
  const { s, hub } = await setup(t);
  const paths = ['/api/hub/adflix', PERFORMER, STUDIO, VIDEO];
  const baseline = {};
  for (const p of paths) baseline[p] = (await s.call(p)).body;
  const filesBefore = localBytes(s);
  assert.equal(baseline[PERFORMER].bio, null);
  assert.deepEqual(baseline[PERFORMER].scenes, []);

  const on = await post(s, '/api/hub/adflix/metadata-hub', { enabled: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.enabled, true);
  assert.equal((await post(s, '/api/hub/adflix/metadata-hub', { enabled: 'yes' })).status, 400);

  const ping = await s.call('/api/hub/adflix/metadata-hub?ping=1');
  assert.equal(ping.body.health.reachable, true);

  // Sync: one batch call links all three confirmed records; the second
  // film has no external id and is only suggested by its exact title.
  const sync = await post(s, '/api/hub/adflix/metadata-hub/sync');
  assert.equal(sync.status, 200, sync.text);
  const r = sync.body.report;
  assert.deepEqual([r.films.linked, r.performers.linked, r.studios.linked], [1, 1, 1]);
  assert.deepEqual(
    r.films.suggested.map((x) => [x.filmId, x.hubId]),
    [[OTHER_ID, W2_HUB]],
  );
  assert.equal(hub.state.requests.filter((q) => q.includes('/api/resolve')).length, 1);
  assert.ok(hub.state.requests.filter((q) => q.includes('/api/resolve')).every((q) => q.includes('audience=adult')));

  // Performer page: the hub fills the missing bio and filmography; the
  // owned match still works on the hub rows; local identity is kept.
  const perf = await s.call(PERFORMER);
  assert.equal(perf.status, 200);
  assert.equal(perf.body.bio, 'Bio from the hub');
  assert.equal(perf.body.metadataHub.id, P_HUB);
  assert.equal(perf.body.metadataHub.detailSource, 'hub');
  assert.deepEqual(
    perf.body.scenes.map((x) => [x.title, x.ownedFilmId]),
    [
      ['Night Shift', FILM_ID],
      ['Elsewhere', null],
    ],
  );
  assert.equal(perf.body.override.providerId, P_TPDB);
  assert.ok(perf.body.infoRows.some((row) => JSON.stringify(row).includes('Exampleland')));
  assert.ok(
    !perf.text.includes('"https://cdn.theporndb.net'),
    'a remote picture is only addressed through the gated route',
  );
  assert.match(perf.body.scenes[1].image, /^\/api\/hub\/adflix\/performer-image\?/);
  // The picture route stays closed for a URL the hub detail did not name.
  const stray = await s.call(
    `/api/hub/adflix/performer-image?name=Jane%20Example&source=filmography&url=${encodeURIComponent('https://cdn.theporndb.net/scene/other.jpg')}`,
  );
  assert.equal(stray.status, 404);

  const before = hub.state.requests.length;
  await s.call(PERFORMER);
  await s.call(PERFORMER);
  assert.equal(hub.state.requests.length, before, 'repeat views are served from the cache');

  const studio = await s.call(STUDIO);
  assert.equal(studio.body.metadataHub.id, S_HUB);
  assert.equal(studio.body.siteName, 'Studio Example', 'the confirmed local name wins over the hub name');
  assert.deepEqual(
    studio.body.scenes.map((x) => x.ownedFilmId),
    [FILM_ID],
  );

  const video = await s.call(VIDEO);
  assert.equal(video.status, 200);
  assert.equal(video.body.video.title, 'Night Shift');
  assert.equal(video.body.video.durationMin ?? video.body.video.runtime ?? 30, 30);
  assert.ok(video.text.includes('Drama'), 'hub tags fill the empty genre list');

  const list = await s.call('/api/hub/adflix');
  const film = list.body.items.find((i) => i.id === FILM_ID);
  assert.equal(film.metadataHubId, W_HUB);
  assert.equal(list.body.items.find((i) => i.id === OTHER_ID).metadataHubId, undefined, 'a suggestion links nothing');
  assert.equal(film.title, baseline['/api/hub/adflix'].items.find((i) => i.id === FILM_ID).title);
  assert.equal(list.body.performers['Jane Example'].metadataHub.id, P_HUB);

  // Hub data is an overlay: not one local file changed.
  assert.deepEqual(localBytes(s), filesBefore);

  // The hub goes away: cached records keep serving.
  await hub.close();
  const cached = await s.call(PERFORMER);
  assert.equal(cached.status, 200);
  assert.equal(cached.body.bio, 'Bio from the hub');

  // With the cache dropped as well there is nothing but local metadata,
  // and the page answers promptly with exactly the baseline.
  assert.equal((await post(s, '/api/hub/adflix/metadata-hub/reset')).status, 200);
  const started = Date.now();
  const down = await s.call(PERFORMER);
  assert.equal(down.status, 200);
  assert.deepEqual(down.body, baseline[PERFORMER]);
  await s.call(PERFORMER);
  await s.call(STUDIO);
  assert.ok(Date.now() - started < 5000, 'a dead hub costs at most one timeout');
  const st = await s.call('/api/hub/adflix/metadata-hub');
  assert.equal(st.body.breakerOpen, true);
  assert.ok(st.body.lastError.message);
  const failedSync = await post(s, '/api/hub/adflix/metadata-hub/sync');
  assert.equal(failedSync.status, 422);
  assert.equal(failedSync.body.ok, false);

  // Flag off: every answer is the baseline again.
  assert.equal((await post(s, '/api/hub/adflix/metadata-hub', { enabled: false })).body.enabled, false);
  for (const p of paths) assert.deepEqual((await s.call(p)).body, baseline[p], `${p} after turning the flag off`);
  assert.deepEqual(localBytes(s), filesBefore);
});

test('identity: the performer page carries the Mecloud ID, and still answers when the hub is gone', async (t) => {
  const { s, hub } = await setup(t);
  const baseline = (await s.call(PERFORMER)).body;
  assert.equal('identity' in baseline, false, 'flag off: no identity');
  assert.equal(hub.state.requests.length, 0);
  const filesBefore = localBytes(s);
  await post(s, '/api/hub/adflix/metadata-hub', { enabled: true });

  const perf = await s.call(PERFORMER);
  assert.equal(perf.status, 200);
  assert.equal(perf.body.identity.id, I_ID);
  assert.equal(perf.body.identity.memberCount, 1);
  assert.deepEqual(perf.body.identity.profiles.map((p) => p.personId), [P_HUB]);
  assert.deepEqual(perf.body.identity.profiles[0].accounts, [
    { platform: 'instagram', accountId: 'jane', url: 'https://instagram.example/jane', verified: true, kind: 'external' },
    { platform: 'site', accountId: 'jane-x', url: null, verified: false, kind: 'external' },
  ]);
  assert.ok(!perf.text.includes('Jane Daytime') && !perf.text.includes('javascript:'));
  assert.equal(perf.body.metadataHub.id, P_HUB);
  assert.equal(perf.body.metadataHub.mecloudId, I_ID);
  const identityCalls = hub.state.requests.filter((q) => q.includes('/api/v1/identities/'));
  assert.equal(identityCalls.length, 2);
  assert.ok(identityCalls.every((q) => q.includes('audience=adult')));
  await s.call(PERFORMER);
  assert.equal(hub.state.requests.filter((q) => q.includes('/api/v1/identities/')).length, 2, 'cached');
  assert.deepEqual(localBytes(s), filesBefore, 'nothing local is rewritten');

  // The hub goes away: the cached identity keeps serving; with the cache
  // dropped the page answers promptly without one.
  await hub.close();
  const cached = await s.call(PERFORMER);
  assert.equal(cached.status, 200);
  assert.equal(cached.body.identity.id, I_ID);
  assert.equal((await post(s, '/api/hub/adflix/metadata-hub/reset')).status, 200);
  const started = Date.now();
  const down = await s.call(PERFORMER);
  await s.call(PERFORMER);
  assert.equal(down.status, 200);
  assert.deepEqual(down.body, baseline);
  assert.ok(Date.now() - started < 5000, 'a dead hub costs at most one timeout');
});

test('audience: a hub answering with another audience is ignored', async (t) => {
  const { s, hub } = await setup(t);
  hub.state.audience = 'general';
  const baseline = (await s.call(PERFORMER)).body;
  await post(s, '/api/hub/adflix/metadata-hub', { enabled: true });
  const sync = await post(s, '/api/hub/adflix/metadata-hub/sync');
  assert.deepEqual(
    [sync.body.report.films.linked, sync.body.report.performers.linked, sync.body.report.studios.linked],
    [0, 0, 0],
  );
  const perf = await s.call(PERFORMER);
  assert.deepEqual(perf.body, baseline, 'a general record never reaches the 18+ page');
  assert.ok(
    hub.state.requests.every((q) => !q.includes('/api/') || q.includes('/api/health') || q.includes('audience=adult')),
  );
});

test('environment: METADATA_HUB_ENABLED=0 forces off; no URL means not configured; no library means no routes', async (t) => {
  const forced = await setup(t, { METADATA_HUB_ENABLED: '0' });
  const refuse = await post(forced.s, '/api/hub/adflix/metadata-hub', { enabled: true });
  assert.equal(refuse.status, 409);
  assert.match(refuse.body.error, /METADATA_HUB_ENABLED/);
  assert.equal((await forced.s.call('/api/hub/adflix/metadata-hub')).body.flag, 'environment');
  assert.deepEqual(forced.hub.state.requests, []);

  const none = await setup(t, { METADATA_HUB_URL: '' });
  assert.equal((await none.s.call('/api/hub/adflix/metadata-hub')).body.configured, false);
  assert.equal((await post(none.s, '/api/hub/adflix/metadata-hub', { enabled: true })).status, 409);

  const bare = await boot(t, { env: { METADATA_HUB_URL: 'http://127.0.0.1:9' } });
  assert.equal((await bare.call('/api/hub/adflix/metadata-hub')).status, 404);
  assert.equal((await post(bare, '/api/hub/adflix/metadata-hub/sync')).status, 404);
  // The management routes are owner-only like the rest of /api/hub.
  const anon = await fetch(`${bare.base}/api/hub/adflix/metadata-hub`, { redirect: 'manual' });
  assert.equal(anon.status, 401);
  if (bare.internal) {
    const internal = await bare.call('/api/hub/adflix/metadata-hub', { headers: bare.internal });
    assert.equal(internal.status, 403);
  }
});
