'use strict';
// Adflix viewing state (3.1.3): favourites/seen/resume/history store
// and its route, synthetic library only. The store lives in the data
// dir; the film library is never written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../adflix-state');
const { boot } = require('./helpers/guard-server');

test('store: favourite, resume, seen threshold, history, clear', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adflix-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'adflix-state.json');
  let clock = 1000;
  const store = createStore(file, { now: () => clock });
  assert.deepEqual(store.all(), {});
  let row = store.update('a/one.mp4', { favourite: true });
  assert.equal(row.favourite, true);
  row = store.update('a/one.mp4', { position: 120, duration: 600, watched: true });
  assert.equal(row.position, 120);
  assert.equal(row.plays, 1);
  assert.equal(row.watchedAt, 1000);
  // Under the resume minimum nothing is kept as a position.
  assert.equal(store.update('a/two.mp4', { position: 10, duration: 600 }).position, null);
  // 90% marks seen and clears resume.
  clock = 2000;
  row = store.update('a/one.mp4', { position: 560, duration: 600 });
  assert.equal(row.seen, true);
  assert.equal(row.position, null);
  // Persisted and reloaded; unknown fields dropped.
  const again = createStore(file);
  assert.equal(again.get('a/one.mp4').favourite, true);
  assert.equal(again.get('a/one.mp4').evil, undefined);
  // Clear history keeps favourites.
  assert.equal(again.clearHistory(), 1);
  assert.equal(again.get('a/one.mp4').favourite, true);
  assert.equal(again.get('a/one.mp4').seen, false);
  // Unfavouriting the last flag removes the row.
  again.update('a/one.mp4', { favourite: false });
  assert.equal(again.get('a/one.mp4'), null);
});

test('store: damaged file is quarantined, not overwritten blindly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adflix-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'adflix-state.json');
  fs.writeFileSync(file, '{broken');
  const store = createStore(file);
  assert.deepEqual(store.all(), {});
  assert.ok(fs.readdirSync(dir).some((n) => n.includes('.corrupt-')), 'bytes kept aside');
});

test('route: gated without library, listed films only, payload state', async (t) => {
  const noLib = await boot(t, { env: {} });
  const gated = await noLib.call('/api/hub/adflix/state', {
    method: 'POST',
    headers: { ...noLib.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'x.mp4', favourite: true }),
  });
  assert.equal(gated.status, 404, 'no library, no state route');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = path.join(root, 'adflix');
  const film = path.join(flix, 'adults/Studio Example/One/One.mp4');
  fs.mkdirSync(path.dirname(film), { recursive: true });
  fs.writeFileSync(film, Buffer.alloc(4096, 7));
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });
  const id = 'adults/Studio Example/One/One.mp4';
  const post = (body) => s.call('/api/hub/adflix/state', {
    method: 'POST',
    headers: { ...s.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal((await post({ id: 'adults/Nope/x.mp4', favourite: true })).status, 404,
    'unknown film refused');
  const fav = await post({ id, favourite: true, position: 300, duration: 900, watched: true });
  assert.equal(fav.status, 200);
  assert.equal(fav.body.state.favourite, true);
  assert.equal(fav.body.state.position, 300);
  const list = await s.call('/api/hub/adflix');
  assert.equal(list.body.state[id].favourite, true, 'state rides the list payload');
  // Range support on the film file route (seeking): sendFile answers 206.
  const ranged = await s.call(`/api/hub/adflix/file?id=${encodeURIComponent(id)}&v=video`, {
    headers: { ...s.headers, Range: 'bytes=0-99' },
  });
  assert.equal(ranged.status, 206, 'direct file streaming keeps Range');
  const cleared = await post({ action: 'clear-history' });
  assert.equal(cleared.body.removed, 1);
  const after = await s.call('/api/hub/adflix');
  assert.equal(after.body.state[id].favourite, true, 'clear-history keeps favourites');
  assert.equal(after.body.state[id].position, null);
});
