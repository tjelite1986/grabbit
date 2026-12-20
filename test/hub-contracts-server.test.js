'use strict';
// Grabbit 3.1 P1 contracts over HTTP: merge suggestions + dismiss and the
// nav counters, against a server booted in a temp dir (no production data).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const profiles = require('../profiles');

const SHARED = 'hub-contracts-test-password';
const NOW = 1_780_000_000_000;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

test('merge suggestions, dismiss and nav counters answer over HTTP', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-hub-contracts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  let store = profiles.emptyStore();
  for (const p of [
    { name: 'Quillmoravens', audience: 'general' },
    { name: 'Quillmoravenses', audience: 'general' },
    { name: 'Quillmorav', audience: 'adult' },
  ]) store = profiles.create(store, p, NOW).store;
  fs.writeFileSync(path.join(data, 'profiles.json'), JSON.stringify(store));
  fs.writeFileSync(path.join(data, 'downloaded.json'), '{}');
  fs.writeFileSync(path.join(data, 'history.json'), '[]');

  const port = await freePort();
  const proc = spawn(process.execPath, ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      PATH: process.env.PATH, TMPDIR: os.tmpdir(), PORT: String(port), DATA_DIR: data,
      DOWNLOAD_DIR: path.join(root, 'downloads'), GRABBIT_PASSWORD: SHARED,
      FFMPEG_BIN: '/bin/false', FFPROBE_BIN: '/bin/false', YTDLP_BIN: '/bin/false', DUPES_SCAN: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d));
  proc.stderr.on('data', (d) => (logs += d));
  t.after(() => proc.kill());
  for (let i = 0; i < 100 && !logs.includes('grabbit listening'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(logs.includes('grabbit listening'), logs);
  const base = `http://127.0.0.1:${port}`;

  const unauth = await fetch(`${base}/api/hub/profiles/merge-suggestions`);
  assert.equal(unauth.status, 401);

  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: `password=${encodeURIComponent(SHARED)}`,
    redirect: 'manual',
  });
  const cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_auth='));
  assert.ok(cookie, 'login cookie');
  const get = async (p) => {
    const r = await fetch(`${base}${p}`, { headers: { Cookie: cookie, Accept: 'application/json' } });
    return { status: r.status, body: await r.json() };
  };

  const all = await get('/api/hub/profiles/merge-suggestions');
  assert.equal(all.status, 200);
  assert.equal(all.body.ok, true);
  assert.deepEqual(all.body.items.map((i) => i.id), ['1:2'], 'the adult namesake is never paired with the general pair');
  assert.equal(all.body.items[0].audience, 'general');
  assert.equal(all.body.items[0].reasons[0].code, 'similar_name');
  assert.equal((await get('/api/hub/profiles/merge-suggestions?audience=adult')).body.total, 0);
  assert.equal((await get('/api/hub/profiles/merge-suggestions?audience=bogus')).status, 400);
  // limit: one plain whole number, clamped; anything else is refused (R2 fix 6).
  assert.equal((await get('/api/hub/profiles/merge-suggestions?limit=1')).body.limit, 1);
  assert.equal((await get('/api/hub/profiles/merge-suggestions?limit=9999')).body.limit, 200);
  assert.equal((await get('/api/hub/profiles/merge-suggestions?limit=0')).body.limit, 1);
  for (const bad of ['abc', '-5', '1e3', '0x10', '2.5', '', '1&limit=2']) {
    const r = await get(`/api/hub/profiles/merge-suggestions?limit=${bad}`);
    assert.equal(r.status, 400, `limit=${bad}: ${JSON.stringify(r.body)}`);
  }
  const post = async (body) => {
    const r = await fetch(`${base}/api/hub/profiles/merge-suggestions/dismiss`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  // Dismiss ids: a positive whole number or its digits; never coerced.
  for (const [a, b] of [[true, 2], [[1], 2], ['0x1', 2], [' 1', 2], [1.5, 2], [null, 2], [1, {}], [-1, 2], [0, 2], ['01', 2]]) {
    const r = await post({ a, b });
    assert.equal(r.status, 400, `${JSON.stringify({ a, b })}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await post({ a: 1, b: 999 })).status, 404, 'a well-formed unknown id is still 404');
  assert.equal((await get('/api/hub/profiles/merge-suggestions')).body.total, 1, 'refused input dismissed nothing');

  const dismiss = await fetch(`${base}/api/hub/profiles/merge-suggestions/dismiss`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ a: 1, b: 2 }),
  });
  assert.equal(dismiss.status, 200);
  const dismissed = await dismiss.json();
  assert.equal(dismissed.dismissal.a, 1);
  assert.ok(dismissed.dismissal.expiresAt > dismissed.dismissal.dismissedAt);
  assert.equal((await get('/api/hub/profiles/merge-suggestions')).body.total, 0, 'dismissed pair stays out');

  const general = await get('/api/hub/nav-counters');
  assert.equal(general.status, 200);
  assert.equal(general.body.view, 'general');
  assert.deepEqual(general.body.counters.map((c) => c.key),
    ['review', 'failed-retry', 'duplicates', 'new-sources']);
  const dupes = general.body.counters.find((c) => c.key === 'duplicates');
  assert.equal(dupes.detail.openGroups.adult, null, 'no 18+ count in the general view');
  const ownerAll = await get('/api/hub/nav-counters?audience=adult');
  assert.equal(ownerAll.body.view, 'owner-all');
  assert.equal(typeof ownerAll.body.counters.find((c) => c.key === 'duplicates').detail.openGroups.adult, 'number');
});
