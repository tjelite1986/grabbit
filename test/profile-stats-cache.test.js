'use strict';
// readProfiles() used to recount the whole registry (aliasStats) on every
// request. The stats and the profile sync are now cached against the
// registry and profile-store versions; these tests pin that the cache
// invalidates exactly when the registry changes, so counts never go stale.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./helpers/guard-server');

const profilesOf = async (s) => {
  const r = await s.call('/api/hub/profiles');
  assert.equal(r.status, 200, r.text + s.logs());
  return r.body.items;
};

test('profile counts follow registry marks and stay correct across cached reads', async (t) => {
  const s = await boot(t, {
    media: true,
    seed: (d) => fs.writeFileSync(path.join(d, 'downloaded.json'), JSON.stringify({
      'id:youtube:seed1': { filename: 'Jane Doe_-_Seed.mp4', at: 1, channel: null },
    })),
  });
  let list = await profilesOf(s);
  assert.deepEqual(list.map((p) => [p.name, p.files]), [['Jane Doe', 1]]);
  // A second read is served from the cache and must answer identically.
  list = await profilesOf(s);
  assert.deepEqual(list.map((p) => [p.name, p.files]), [['Jane Doe', 1]]);

  // A new download marks the registry: the next read must recount, not
  // serve the cached stats, and the sync must give the new creator a
  // profile.
  const url = s.fakeUrl('video', 'youtube', 'John Roe', 'cache1', '?w=1080&h=1920&dur=20');
  const r = await s.call(`/api/download?${new URLSearchParams({ url, dest: 'server', device: '0' })}`, { headers: s.internal });
  assert.equal(r.status, 200, r.text + s.logs());
  assert.equal(r.body.saved, true);
  list = await profilesOf(s);
  const byName = Object.fromEntries(list.map((p) => [p.name, p.files]));
  assert.deepEqual(byName, { 'Jane Doe': 1, 'John Roe': 1 });
  // And the read after that (cache hit again) still agrees.
  list = await profilesOf(s);
  assert.deepEqual(Object.fromEntries(list.map((p) => [p.name, p.files])), byName);
});
