'use strict';
// Startup 3.2.13: listen first, heavy background engines deferred, boot
// phase timing in the log. Evidence for the fault: container logs showed a
// 293 s silent gap between the items.db line and the dupes line while the
// disk was saturated (IO pressure full avg300 above 50%), so every
// synchronous filesystem/database step before listen queued behind other
// work and the root answered 000/502 for minutes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { createBootStatus } = require('../boot-status');

test('deferred work does not run before release, then runs staggered', async () => {
  let t = 1000;
  const timers = [];
  const boot = createBootStatus({
    now: () => t,
    log: () => {},
    setTimeoutImpl: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
  });
  const ran = [];
  boot.defer('scan', () => ran.push('scan'), 5000);
  boot.defer('analysis', () => ran.push('analysis'), 8000);
  assert.deepEqual(ran, []);
  assert.equal(timers.length, 0);
  assert.equal(boot.snapshot().listening, false);
  assert.equal(boot.startDeferred(), true);
  assert.equal(boot.startDeferred(), false);
  assert.deepEqual(timers.map((x) => x.ms), [5000, 8000]);
  assert.deepEqual(ran, []);
  t = 6000;
  timers[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, ['scan']);
  const snap = boot.snapshot();
  assert.equal(snap.listening, true);
  assert.equal(snap.deferred.find((d) => d.name === 'scan').state, 'done');
  assert.equal(snap.deferred.find((d) => d.name === 'analysis').state, 'scheduled');
});

test('deferred errors are captured, not thrown into boot', async () => {
  const timers = [];
  const boot = createBootStatus({ log: () => {}, setTimeoutImpl: (fn, ms) => { timers.push(fn); return { unref() {} }; } });
  boot.defer('boom', () => { throw new Error('nope'); }, 0);
  boot.startDeferred();
  timers[0]();
  await new Promise((r) => setImmediate(r));
  const entry = boot.snapshot().deferred[0];
  assert.equal(entry.state, 'error');
  assert.equal(entry.error, 'nope');
});

test('phase marks record elapsed and since-last timings', () => {
  let t = 0;
  const lines = [];
  const boot = createBootStatus({ now: () => t, log: (m) => lines.push(m) });
  t = 120; boot.mark('items-db');
  t = 450; boot.mark('listening');
  assert.deepEqual(boot.snapshot().phases, [
    { name: 'items-db', atMs: 120, sinceLastMs: 120 },
    { name: 'listening', atMs: 450, sinceLastMs: 330 },
  ]);
  assert.match(lines[1], /\[boot\] listening at \+450 ms/);
});

test('server defers dupe engines and thumbs until after listen', () => {
  const server = read('server.js');
  assert.match(server, /BOOT\.defer\('dupe-scan', \(\) => DUPE_SCANNER\.boot\(\), 5000\)/);
  assert.match(server, /BOOT\.defer\('dupe-analysis', \(\) => DUPE_ANALYZER\.boot\(\), 8000\)/);
  assert.match(server, /BOOT\.defer\('thumbs-upgrade'/);
  assert.doesNotMatch(server, /^\s*DUPE_SCANNER\.boot\(\);/m);
  assert.doesNotMatch(server, /^\s*DUPE_ANALYZER\.boot\(\);/m);
  const listenAt = server.indexOf('app.listen(PORT');
  const releaseAt = server.indexOf('BOOT.startDeferred()');
  assert.ok(listenAt > 0 && releaseAt > listenAt, 'deferred work releases inside the listen callback');
  assert.match(server, /boot: BOOT\.snapshot\(\)/);
  for (const phase of ['items-db', 'dupes-setup', 'routes-ready', 'listening']) {
    assert.match(server, new RegExp(`BOOT\\.mark\\('${phase}'\\)`));
  }
});

test('analyzer checks embedding work before hashing/loading the model', () => {
  const src = read('dupe-analyzer.js');
  const todoAt = src.indexOf('this.dx.embeddingTodo');
  const readyAt = src.indexOf('await this.aiReady()', todoAt);
  assert.ok(todoAt > 0 && readyAt > todoAt, 'embeddingTodo runs before aiReady');
  assert.match(src, /const emb = shas\.length \? await this\.aiReady\(\) : null;/);
});

test('scanner walk batches fileSeen and yields between batches', () => {
  const scan = read('dupe-scan.js');
  assert.match(scan, /recordSeen\(seen\.splice\(0\)\)/);
  assert.match(scan, /await new Promise\(\(res\) => setImmediate\(res\)\);/);
  assert.match(read('item-meta.js'), /fileSeenBatch\(entries, now = Date\.now\(\)\) \{\s*return db\.transaction/);
});

test('version 3.2.16 and service-worker cache v61 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.16');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.16');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.16');
  assert.equal(lock.packages[''].version, '3.2.16');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v61';/);
});
