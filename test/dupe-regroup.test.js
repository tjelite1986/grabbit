'use strict';
// The background regroup: one job at a time, the version mark, the quiet-time
// rule, cancel, and the check on a result without any group. Time, load and
// activity are injected; no test waits for a real quiet period.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const itemStore = require('../item-store');
const dupeStore = require('../dupe-store');
const { Analyzer, CFG_KEY, STATE_KEY: ANALYZE_KEY } = require('../dupe-analyzer');
const { GROUP_VERSION, STATE_KEY, QUIET_MS, RETRY_MS, CANCEL_HOLD_MS } = require('../dupe-regroup');

const MIN = 60 * 1000;
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');

function setup(t) {
  for (const k of ['DUPES_PHOTO', 'DUPES_AI', 'DUPES_VIDEO']) {
    const before = process.env[k];
    delete process.env[k];
    t.after(() => { if (before !== undefined) process.env[k] = before; });
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupe-regroup-'));
  const s = itemStore.open(path.join(dir, 'items.db'));
  t.after(() => { s.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const dx = dupeStore.attach(s.raw, path.join(dir, 'dupes.db'));
  const root = path.join(dir, 'media');
  fs.mkdirSync(root);
  const world = { t: 1_800_000_000_000, busy: null, load: 0, logs: [] };
  const make = () => {
    const an = new Analyzer({
      store: s, dx, rootOf: (p) => (p === root ? { path: root, label: 'media', owner: 'grabbit' } : null),
      now: () => world.t, log: (m) => world.logs.push(m),
      regroup: { activity: () => world.busy, load: () => world.load, cpus: 4, yieldMs: 1 },
    });
    an.phase = 'waiting'; // what the loop sets once it has read everything
    return an;
  };
  s.setSetting(CFG_KEY, JSON.stringify({ pauseMs: 0 }));
  s.setSetting(ANALYZE_KEY, 'running');
  // A picture the analysis has read: equal `hash` means the same picture.
  const photo = (name, hash) => {
    const file = path.join(root, `${name}.jpg`);
    fs.writeFileSync(file, name);
    const { row } = s.fileSeen(root, `${name}.jpg`, fs.statSync(file));
    s.fileHashed(row.id, { sha256: sha(name) });
    dx.putFeature({ sha256: sha(name), kind: 'image', fversion: 1, width: 64, height: 64, phash: hash, phash_rot: '', dhash: hash }, world.t);
    return { sha: sha(name), id: row.id, file };
  };
  const an = make();
  // Ticks every 10 s of fake time for `ms`; a started job finishes before the
  // next tick, so a run that should not repeat gets every chance to.
  const quiet = async (a, ms) => {
    for (let x = 0; x <= ms; x += 10_000) { a.regrouper.tick(); await settle(a); world.t += 10_000; }
  };
  const state = () => JSON.parse(s.setting(STATE_KEY) || '{}');
  return { dir, s, dx, root, world, make, an, photo, quiet, state };
}

async function settle(a) {
  const { regrouper: g } = a;
  while (g.current || g.queue.length) await (g.current || g.queue[0]).finished.catch(() => {});
}
// Counts runs per kind without changing them.
function counted(a) {
  const runs = [];
  const real = a.regroupNow.bind(a);
  a.regroupNow = (kind, ...rest) => { runs.push(kind); return real(kind, ...rest); };
  return runs;
}
const A = '0f0f0f0f0f0f0f0f';
const B = 'f0f0f0f033333333';

test('a kind without a version mark is grouped once, and not again after a restart', async (t) => {
  const { an, make, dx, photo, quiet, state } = setup(t);
  photo('a', A); photo('b', A);
  const runs = counted(an);
  await quiet(an, QUIET_MS - 20_000);
  assert.deepEqual(runs, [], 'not before five quiet minutes');
  await quiet(an, 30_000);
  assert.deepEqual(runs, ['photo']);
  await quiet(an, QUIET_MS + 20_000);
  assert.deepEqual(runs, ['photo', 'video'], 'the other kind after a quiet time of its own');
  assert.equal(dx.simGroups('photo').length, 1);
  assert.equal(state().photo.version, GROUP_VERSION.photo);
  await quiet(an, 2 * QUIET_MS);
  const next = make();
  const later = counted(next);
  await quiet(next, 2 * QUIET_MS);
  assert.equal(runs.length, 2);
  assert.deepEqual(later, []);
});

test('a new version, and groups saved by an older build, each ask for one run', async (t) => {
  const { an, dx, photo, quiet, world } = setup(t);
  const [a, b] = [photo('a', A), photo('b', A)];
  await an.regroup('photo'); await an.regroup('video');
  const runs = counted(an);
  GROUP_VERSION.photo++;
  t.after(() => { GROUP_VERSION.photo = 1; });
  assert.equal(an.status().regroup.photo.outdated, true);
  await quiet(an, 2 * QUIET_MS);
  assert.deepEqual(runs, ['photo']);
  assert.equal(an.status().regroup.photo.outdated, false);
  // A rollback: the older build replaces the groups and leaves the mark alone.
  world.t += MIN;
  dx.replaceGroups('photo', [{ match: 'near', score: 1, members: [{ sha256: a.sha }, { sha256: b.sha }] }], world.t);
  await quiet(an, 2 * QUIET_MS);
  assert.deepEqual(runs, ['photo', 'photo']);
  dx.replaceGroups('photo', [], world.t);
  await quiet(an, 2 * QUIET_MS);
  assert.equal(runs.length, 3, 'also when the older build found nothing');
  assert.equal(dx.simGroups('photo').length, 1);
});

test('two requests give one job, and photos and videos never run together', async (t) => {
  const { an, photo } = setup(t);
  photo('a', A); photo('b', A);
  let open = 0;
  const seen = [];
  const real = an.regroupNow.bind(an);
  an.regroupNow = async (kind, ...rest) => {
    seen.push(kind);
    assert.equal(++open, 1, 'one at a time');
    try { await new Promise((r) => setTimeout(r, 5)); return await real(kind, ...rest); } finally { open--; }
  };
  const g = an.regrouper;
  const first = g.request('photo');
  assert.equal(g.request('photo'), first);
  const video = g.request('video');
  assert.equal(g.request('video'), video, 'also while it waits');
  const st = an.status().regroup;
  assert.equal(st.photo.state, 'running');
  assert.equal(st.video.state, 'queued');
  await settle(an);
  assert.deepEqual(seen, ['photo', 'video']);
  assert.notEqual(g.request('photo'), first, 'a later request is a new run');
  await settle(an);
});

test('every reason to wait blocks on its own and starts the five minutes over', async (t) => {
  const { an, s, world, quiet } = setup(t);
  const runs = counted(an);
  const cases = [
    ['downloads are running', () => { world.busy = 'downloads are running'; }, () => { world.busy = null; }],
    ['a duplicate action is running', () => { an.actionRunning = () => true; }, () => { an.actionRunning = null; }],
    ['the analysis is paused', () => s.setSetting(ANALYZE_KEY, 'paused'), () => s.setSetting(ANALYZE_KEY, 'running')],
    ['the analysis is stopped', () => s.setSetting(ANALYZE_KEY, 'stopped'), () => s.setSetting(ANALYZE_KEY, 'running')],
    ['the analysis is reading files', () => { an.phase = 'videos'; }, () => { an.phase = 'waiting'; }],
    ['the analysis is reading files', () => { an.nextFeatureWork = () => ({}); }, () => { delete an.nextFeatureWork; }],
    ['the server is busy', () => { world.load = 2; }, () => { world.load = 1.9; }],
  ];
  for (const [why, on, undo] of cases) {
    await quiet(an, QUIET_MS - 30_000);
    on();
    await quiet(an, QUIET_MS + MIN);
    assert.deepEqual(runs, [], why);
    assert.equal(an.status().regroup.video.waitingFor, why);
    undo();
  }
  await quiet(an, QUIET_MS - 30_000);
  assert.deepEqual(runs, [], 'the quiet time started over');
  await quiet(an, MIN);
  assert.equal(runs.length, 1);
});

test('what changes during an automatic run holds back the next kind', async (t) => {
  const { an, s, quiet } = setup(t);
  const runs = counted(an);
  const real = an.regroupNow;
  an.regroupNow = (kind, ...rest) => {
    if (kind === 'photo') s.setSetting(ANALYZE_KEY, 'paused');
    return real(kind, ...rest);
  };
  await quiet(an, 3 * QUIET_MS);
  assert.deepEqual(runs, ['photo'], 'paused while the photos were grouped');
  s.setSetting(ANALYZE_KEY, 'running');
  await quiet(an, QUIET_MS + MIN);
  assert.deepEqual(runs, ['photo', 'video']);
});

test('the button does not wait for a quiet moment, and a switched-off engine is never run by itself', async (t) => {
  const { an, s, world, dx, photo, quiet } = setup(t);
  photo('a', A); photo('b', A);
  world.busy = 'downloads are running';
  assert.equal((await an.regroup('photo')).groups, 1, 'slower, but it runs');
  assert.equal(dx.simGroups('photo').length, 1);
  world.busy = null;
  s.setSetting(CFG_KEY, JSON.stringify({ video: false }));
  const runs = counted(an);
  an.markDirty('video');
  await quiet(an, 2 * QUIET_MS);
  assert.deepEqual(runs, []);
  assert.equal(an.status().regroup.video.state, 'idle');
});

test('a cancelled run keeps the old groups and is not restarted for a day', async (t) => {
  const { an, dx, photo, quiet, world, state } = setup(t);
  photo('a', A); photo('b', A);
  await an.regroup('photo'); await an.regroup('video');
  const old = dx.simGroups('photo');
  photo('c', B); photo('d', B);
  an.markDirty('photo');
  const run = an.regroup('photo');
  const queued = an.regroup('video');
  assert.equal(an.regrouper.cancel(), 2);
  assert.equal(an.regrouper.cancel(), 0, 'already on its way out');
  await assert.rejects(run, /cancelled/);
  await assert.rejects(queued, /cancelled/);
  assert.deepEqual(dx.simGroups('photo'), old);
  assert.equal(an.dirty.photo, true, 'the need is not forgotten');
  assert.equal(an.dirty.video, false, 'and none is invented');
  assert.equal(state().photo.failure.outcome, 'cancelled');
  const runs = counted(an);
  await quiet(an, 2 * QUIET_MS);
  assert.deepEqual(runs, []);
  assert.equal(an.status().regroup.photo.postponedUntil, state().photo.retryAt);
  world.t += CANCEL_HOLD_MS;
  await quiet(an, 2 * QUIET_MS);
  assert.deepEqual(runs, ['photo']);
  assert.equal(dx.simGroups('photo').length, 2);
  assert.equal(state().photo.failure, null);
});

test('cancel in the middle of comparing stops before anything is saved', async (t) => {
  const { an, dx, photo } = setup(t);
  // More pairs than one slice of comparisons, so there is a middle to stop in.
  for (let i = 0; i < 60; i++) photo(`p${i}`, A);
  let saved = 0;
  const save = dx.replaceGroups;
  dx.replaceGroups = (...a) => { saved++; return save(...a); };
  const g = an.regrouper;
  const between = g.between.bind(g);
  // A slice ends by the clock; this one makes every checkpoint the end of one.
  let clock = Date.now();
  t.mock.method(Date, 'now', () => (clock += 25));
  let at = null;
  g.between = async (job) => {
    if (!at && job.step === 'comparing' && job.done > 0) { at = { done: job.done, total: job.total }; g.cancel('photo'); }
    return between(job);
  };
  await assert.rejects(an.regroup('photo'), /cancelled/);
  assert.ok(at && at.done < at.total, `stopped at ${JSON.stringify(at)}`);
  assert.equal(saved, 0);
  assert.equal(an.dirty.photo, false, 'a run nobody needed leaves no need behind');
});

test('a failed run, and one that took the server down, are retried after an hour', async (t) => {
  const { an, make, dx, photo, quiet, world, state } = setup(t);
  photo('a', A); photo('b', A);
  await an.regroup('video');
  const save = dx.replaceGroups;
  dx.replaceGroups = () => { throw new Error('disk full'); };
  await assert.rejects(an.regroup('photo'), /disk full/);
  dx.replaceGroups = save;
  assert.match(state().photo.failure.error, /disk full/);
  const runs = counted(an);
  await quiet(an, 2 * QUIET_MS);
  assert.deepEqual(runs, []);
  world.t += RETRY_MS;
  // The crash: the state as it is while the run works, read by a new process.
  let during = null;
  dx.replaceGroups = (...a) => { during = state().photo; return save(...a); };
  await quiet(an, 2 * QUIET_MS);
  dx.replaceGroups = save;
  assert.deepEqual(runs, ['photo']);
  assert.ok(during.retryAt > world.t - 2 * QUIET_MS, 'stored before the work');
  assert.equal(during.version, undefined, 'no mark before the groups are saved');
  assert.equal(state().photo.retryAt, null);
  const next = make();
  const later = counted(next);
  await quiet(next, 2 * QUIET_MS);
  assert.deepEqual(later, []);
});

test('no groups where there were groups keeps the old ones until the owner confirms', async (t) => {
  const { an, dx, photo, quiet, s } = setup(t);
  photo('a', A); photo('b', A);
  await an.regroup('photo'); await an.regroup('video');
  const old = dx.simGroups('photo');
  // A fault in the engine: the hashes no longer match.
  const row = dx.feature(sha('b'));
  dx.putFeature({ ...row, phash: B }, 1);
  GROUP_VERSION.photo++;
  t.after(() => { GROUP_VERSION.photo = 1; });
  const runs = counted(an);
  await quiet(an, 3 * QUIET_MS);
  assert.deepEqual(runs, ['photo'], 'asked once, not every five minutes');
  assert.deepEqual(dx.simGroups('photo'), old);
  assert.equal(an.status().regroup.photo.empty.before, 1);
  assert.equal(JSON.parse(s.setting(STATE_KEY)).photo.version, 1, 'the mark is for saved groups only');
  assert.equal((await an.regroup('photo', { allowEmpty: true })).groups, 0);
  assert.equal(dx.simGroups('photo').length, 0);
  const st = an.status().regroup.photo;
  assert.equal(st.empty, null);
  assert.equal(st.state, 'idle');
});

test('no groups is a plain answer when the owner told them apart or the files are gone', async (t) => {
  const { an, dx, s, photo } = setup(t);
  const [a, b] = [photo('a', A), photo('b', A)];
  await an.regroup('photo');
  dx.decidePairs([a.sha, b.sha], 'different', 'owner', 1);
  assert.equal((await an.regroup('photo')).groups, 0);
  assert.equal(dx.simGroups('photo').length, 0);
  const [c] = [photo('c', B), photo('d', B)];
  await an.regroup('photo');
  assert.equal(dx.simGroups('photo').length, 1);
  s.raw.prepare('UPDATE file_hashes SET gone_at = 1 WHERE id = ?').run(c.id);
  assert.equal((await an.regroup('photo')).groups, 0);
  assert.equal(an.status().regroup.photo.empty, null);
});

test('a regroup changes no file, decision or review', async (t) => {
  const { an, dx, root, s, photo } = setup(t);
  const [a, b] = [photo('a', A), photo('b', A)];
  photo('c', A);
  dx.decidePairs([a.sha, b.sha], 'different', 'owner', 1);
  dx.setReview('sig', 'photo', 'ignored', { by: 'owner' });
  const look = () => ({
    files: fs.readdirSync(root).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8'), fs.statSync(path.join(root, f)).mtimeMs]),
    hashes: s.raw.prepare('SELECT * FROM file_hashes').all(),
    tables: s.raw.prepare("SELECT name FROM dx.sqlite_master WHERE type = 'table' AND name NOT IN ('sim_groups') AND name NOT LIKE 'sqlite_%'").all()
      .map(({ name }) => [name, s.raw.prepare(`SELECT * FROM dx."${name}"`).all()]),
  });
  const before = look();
  assert.ok(before.tables.length > 4);
  await an.regroup('photo'); await an.regroup('video');
  assert.deepEqual(look(), before);
});

test('a damaged state reads as no mark', (t) => {
  const { an, s } = setup(t);
  for (const bad of ['{', 'null', '[]', '{"photo":[],"video":7}']) {
    s.setSetting(STATE_KEY, bad);
    assert.deepEqual(an.regrouper.stored(), { photo: {}, video: {} }, bad);
    assert.equal(an.status().regroup.photo.state, 'waiting');
  }
});
