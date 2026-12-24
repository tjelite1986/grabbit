'use strict';
// 3.2.15: the Adflix library walk leaves the request path -- background
// refresh, boot snapshot, targeted folder refresh.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../adflix-library');

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adflix-scan-'));
  const put = (rel, body = 'x') => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  put('adults/Studio A/Studio A - 2026-01-01 - One.mp4');
  put('adults/Studio B/Studio B - 2026-01-02 - Two.mp4');
  return { root, put };
}

test('scanLibrary only reads the listed folders, not their subfolders', () => {
  const { root, put } = makeRoot();
  put('adults/Studio A/Sub/Deep.mp4');
  const items = lib.scanLibrary(root, { only: [['adults', 'Studio A']] });
  assert.deepEqual(items.map((i) => i.id), ['adults/Studio A/Studio A - 2026-01-01 - One.mp4']);
  assert.equal(items[0].studio, 'Studio A');
  // A hidden or climbing folder is refused.
  assert.deepEqual(lib.scanLibrary(root, { only: [['..'], ['.posters']] }), []);
});

test('an expired cache is served while a background scan replaces it', async () => {
  const { root, put } = makeRoot();
  let t = 0;
  let syncScans = 0;
  let release;
  const l = lib.createLibrary(root, {
    ttlMs: 1000,
    now: () => t,
    scan: (r, o) => { if (!o) syncScans++; return lib.scanLibrary(r, o); },
    scanAsync: (r) => new Promise((res) => { release = () => res(lib.scanLibrary(r)); }),
  });
  assert.equal(l.list().length, 2); // cold: one synchronous walk
  assert.equal(syncScans, 1);
  put('adults/Studio C/Studio C - 2026-01-03 - Three.mp4');
  t = 5000;
  assert.equal(l.list().length, 2, 'stale list served at once');
  assert.equal(l.status().running, true);
  assert.equal(l.list().length, 2, 'no second scan while one runs');
  const done = l.refresh(); // joins the running one
  release();
  await done;
  assert.equal(l.list().length, 3);
  assert.equal(syncScans, 1, 'the expiry never walked on the request path');
  assert.equal(l.status().source, 'background');
});

test('a failing background scan keeps the old list', async () => {
  const { root } = makeRoot();
  let t = 0;
  const seen = [];
  const l = lib.createLibrary(root, {
    ttlMs: 1000, now: () => t,
    scanAsync: () => Promise.reject(new Error('nfs gone')),
    onScan: (e) => seen.push(e),
  });
  l.list();
  t = 5000;
  await l.refresh();
  assert.equal(l.list().length, 2);
  assert.equal(l.status().error, 'nfs gone');
  assert.equal(seen.at(-1).error, 'nfs gone');
});

test('the snapshot seeds the cache at boot without a walk', () => {
  const { root } = makeRoot();
  const saved = [];
  let walks = 0;
  const snap = { items: [{ id: 'adults/X/a.mp4', studio: 'X', video: 'adults/X/a.mp4', mtime: 1 }], at: 100 };
  const l = lib.createLibrary(root, {
    ttlMs: 1000, now: () => 200,
    scan: (r, o) => (walks++, lib.scanLibrary(r, o)),
    scanAsync: () => new Promise(() => {}),
    snapshot: { load: () => snap, save: (items, at) => saved.push({ items, at }) },
  });
  assert.deepEqual(l.list().map((i) => i.id), ['adults/X/a.mp4']);
  assert.equal(walks, 0);
  assert.equal(l.get('adults/X/a.mp4').studio, 'X');
});

test('refreshFolders swaps only the touched folders, also over a running scan', async () => {
  const { root, put } = makeRoot();
  let t = 0;
  let release;
  const l = lib.createLibrary(root, {
    ttlMs: 1000, now: () => t,
    scanAsync: (r) => {
      const before = lib.scanLibrary(r); // read before the move below
      return new Promise((res) => { release = () => res(before); });
    },
  });
  l.list();
  t = 5000;
  l.list(); // background scan starts, holding the pre-move view
  const from = 'adults/Studio A/Studio A - 2026-01-01 - One.mp4';
  const to = 'adults/Studio B/Studio A - 2026-01-01 - One.mp4';
  fs.renameSync(path.join(root, from), path.join(root, to));
  l.refreshFolders(['adults/Studio A', 'adults/Studio B']);
  assert.equal(l.get(from), null);
  assert.equal(l.get(to).studio, 'Studio B');
  release();
  await l.refresh();
  assert.equal(l.get(from), null, 'the stale scan result does not bring it back');
  assert.ok(l.get(to));
  assert.equal(l.list().length, 2);
});

test('scanInWorker returns the same films as the in-thread walk', async () => {
  const { root } = makeRoot();
  const a = await lib.scanInWorker(root);
  assert.deepEqual(a, lib.scanLibrary(root));
});

// 3.2.18: the `.actors` walk no longer runs on the calling thread when a
// worker scan or a snapshot already carries it.
test('a background scan and a snapshot seed never walk .actors on the main thread', async () => {
  const { root, put } = makeRoot();
  put('adults/.actors/Jane Doe.jpg');
  const real = fs.readdirSync;
  let actorReads = 0;
  fs.readdirSync = function (p, ...a) {
    if (String(p).endsWith('.actors')) actorReads++;
    return real.call(this, p, ...a);
  };
  try {
    let saved = null;
    let t = 0;
    const l = lib.createLibrary(root, {
      ttlMs: 1000,
      now: () => t,
      scanAsync: (r) => lib.scanInWorkerFull(r),
      snapshot: { load: () => saved, save: (items, at, actors) => { saved = { items, at, actors }; } },
    });
    l.list(); // cold: one synchronous walk, including .actors
    const cold = actorReads;
    assert.ok(cold > 0);
    t = 5000;
    l.list();
    await l.refresh();
    assert.equal(actorReads, cold, 'worker result swapped in without a main-thread .actors read');
    assert.ok(l.performerImageSource, 'api present');
    assert.deepEqual(saved.actors, [['jane doe', 'adults/.actors/Jane Doe.jpg']]);
    // Boot from the snapshot: no walk at all.
    const l2 = lib.createLibrary(root, { ttlMs: 1000, now: () => t, scanAsync: () => new Promise(() => {}), snapshot: { load: () => saved, save() {} } });
    assert.equal(l2.list().length, 2);
    assert.equal(actorReads, cold);
    // An older snapshot without actors is seeded expired, still no walk.
    const l3 = lib.createLibrary(root, { ttlMs: 1000, now: () => t, scanAsync: () => new Promise(() => {}), snapshot: { load: () => ({ items: saved.items, at: t }), save() {} } });
    assert.equal(l3.list().length, 2);
    assert.equal(l3.status().running, true, 'background refresh started');
    assert.equal(actorReads, cold);
  } finally {
    fs.readdirSync = real;
  }
});

test('a scan worker stuck on a dead share is killed after the timeout', async () => {
  const { root } = makeRoot();
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adflix-hang-')), 'hang.js');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);');
  const t0 = Date.now();
  await assert.rejects(lib.scanInWorkerFull(root, { timeoutMs: 200, script }), /timed out/);
  assert.ok(Date.now() - t0 < 5000);
  await new Promise((r) => setTimeout(r, 300)); // let terminate() finish: the slot frees on real exit
});

// A worker that ignores terminate(): the slot stays taken until the real
// exit, repeated refreshes do not spawn more workers, the last good
// snapshot keeps being served, and the library recovers after the exit.
test('a stuck worker keeps its slot until it really exits', async () => {
  const { EventEmitter } = require('node:events');
  const { root } = makeRoot();
  const spawned = [];
  const createWorker = () => {
    const w = new EventEmitter();
    w.terminate = () => Promise.resolve(); // ignored: no exit emitted
    spawned.push(w);
    return w;
  };
  let t = 0;
  const l = lib.createLibrary(root, {
    ttlMs: 1000,
    now: () => t,
    scanAsync: (r) => lib.scanInWorkerFull(r, { timeoutMs: 30, createWorker }),
  });
  const keepAlive = setInterval(() => {}, 1000); // the scan timer is unref'd
  const first = l.list().length; // cold sync scan
  t = 5000;
  l.list();
  await l.refresh();
  assert.equal(spawned.length, 1);
  assert.match(l.status().error, /timed out/);
  assert.equal(l.list().length, first, 'last good snapshot still served');
  for (let i = 0; i < 3; i++) {
    t += 5000;
    l.list();
    await l.refresh();
  }
  assert.equal(spawned.length, 1, 'no new worker while the old one is alive');
  assert.match(l.status().error, /not exited/);
  spawned[0].emit('exit', 1); // the thread finally dies
  t += 5000;
  l.list(); // starts the next background scan
  assert.equal(spawned.length, 2, 'slot released after the real exit');
  const pending = l.refresh();
  spawned[1].emit('message', { ok: true, items: l.list(), actorImages: [] });
  spawned[1].emit('exit', 0);
  await pending;
  clearInterval(keepAlive);
  assert.equal(l.status().error, null);
});
