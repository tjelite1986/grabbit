'use strict';
// The limiter in front of /api/resolve and /api/profile (lookup-limit.js) and
// the cancel scope it uses (cancel-scope.js). The first part drives the gate
// directly; the second boots a real server with a yt-dlp that hangs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.ALLOW_PRIVATE_ADDRESSES = 'true'; // safeFetch may reach the loopback server
const { createLookupGate, LIMITS } = require('../lookup-limit');
const { allInScope, runInScope, scopeSignal } = require('../cancel-scope');
const { runBounded } = require('../bounded');
const { safeFetch } = require('../url-guard');
const { boot } = require('./helpers/guard-server');

// The gate's timers are unref'd, as the server's are; keep the loop alive here.
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));

const tick = () => new Promise((r) => setImmediate(r));
const until = async (cond, what, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
// Work that runs until finish() is called, whatever happens to its signal.
function held() {
  const h = { started: false, signal: null };
  h.promise = new Promise((r) => (h.finish = r));
  h.fn = () => {
    h.started = true;
    h.signal = scopeSignal();
    return h.promise;
  };
  return h;
}
const code = (c) => (e) => e.code === c;

test('three lookups run at once and the rest start in order', async () => {
  const gate = createLookupGate();
  const work = Array.from({ length: 5 }, held);
  const runs = work.map((w) => gate.run({}, w.fn));
  await tick();
  assert.deepEqual(work.map((w) => w.started), [true, true, true, false, false]);
  work[1].finish('b');
  assert.equal(await runs[1], 'b');
  await tick();
  assert.deepEqual(work.map((w) => w.started), [true, true, true, true, false]);
  work.forEach((w) => w.finish());
  await Promise.all(runs);
  await tick();
  assert.deepEqual(gate.stats(), { active: 0, activeInternal: 0, queued: 0 });
});

test('internal callers leave a slot and queue places for the owner', async () => {
  const gate = createLookupGate();
  const internal = Array.from({ length: LIMITS.maxInternalActive + LIMITS.maxInternalQueued }, held);
  const runs = internal.map((w) => gate.run({ internal: true }, w.fn));
  await tick();
  assert.equal(internal.filter((w) => w.started).length, 2);
  await assert.rejects(gate.run({ internal: true }, held().fn), code('LOOKUP_BUSY'));

  // The owner starts at once, past the waiting internal callers.
  const owner = held();
  const ownerRun = gate.run({}, owner.fn);
  await tick();
  assert.equal(owner.started, true);
  // And when the owner's slot frees, it does not go to a third internal call.
  owner.finish();
  await ownerRun;
  await tick();
  assert.equal(gate.stats().activeInternal, 2);
  // The owner still has queue places.
  const more = Array.from({ length: 1 + LIMITS.maxQueued - LIMITS.maxInternalQueued }, held);
  const moreRuns = more.map((w) => gate.run({}, w.fn));
  await assert.rejects(gate.run({}, held().fn), (e) => e.code === 'LOOKUP_BUSY' && e.status === 429);
  [...internal, ...more].forEach((w) => w.finish());
  await Promise.all([...runs, ...moreRuns]);
  await tick();
  assert.deepEqual(gate.stats(), { active: 0, activeInternal: 0, queued: 0 });
});

test('a failed lookup rejects with its own error and gives its slot back', async () => {
  const gate = createLookupGate({ maxActive: 1 });
  await assert.rejects(gate.run({}, () => { throw new Error('sync'); }), /^Error: sync$/);
  await assert.rejects(gate.run({}, async () => { throw new Error('async'); }), /^Error: async$/);
  assert.equal(await gate.run({}, () => 'ok'), 'ok');
});

test('work a failed lookup left running is stopped', async () => {
  // As an extractor that awaits Promise.all and fails in one of the two calls.
  const gate = createLookupGate();
  let left = null;
  await assert.rejects(gate.run({}, () => {
    left = scopeSignal();
    return Promise.all([new Promise(() => {}), Promise.reject(new Error('probe failed'))]);
  }), /probe failed/);
  await tick();
  assert.equal(left.aborted, true);
  assert.equal(gate.stats().active, 0);
});

test('a lookup that fails in one of two parallel steps keeps its slot until the other has ended', async () => {
  const gate = createLookupGate({ maxActive: 1 });
  let end;
  let signal;
  const failed = gate.run({}, () => allInScope([
    () => { signal = scopeSignal(); return new Promise((r) => { end = r; }); },
    () => { throw new Error('probe failed'); },
  ]));
  failed.catch(() => {});
  const next = held();
  const nextRun = gate.run({}, next.fn);
  await tick();
  assert.equal(signal.aborted, true, 'the other step is told to stop');
  assert.equal(next.started, false, 'the slot waits for it');
  end();
  await assert.rejects(failed, /probe failed/);
  await tick();
  assert.equal(next.started, true);
  next.finish('next');
  assert.equal(await nextRun, 'next');
  assert.deepEqual(await allInScope([() => 1, async () => 2]), [1, 2], 'outside a scope it is Promise.all');
});

test('the time limit answers the caller, but the slot waits for the work', async () => {
  const gate = createLookupGate({ maxActive: 1, maxInternalActive: 1, internalTimeoutMs: 40, ownerTimeoutMs: 5_000 });
  const slow = held();
  await assert.rejects(gate.run({ internal: true }, slow.fn), (e) => e.code === 'LOOKUP_TIMEOUT' && e.status === 422);
  assert.equal(slow.signal.aborted, true);
  assert.equal(gate.stats().active, 1);
  // A caller that only ever waited is told the gate was busy.
  await assert.rejects(gate.run({ internal: true }, held().fn), code('LOOKUP_BUSY'));
  assert.equal(gate.stats().queued, 0);
  const next = held();
  const nextRun = gate.run({}, next.fn);
  await tick();
  assert.equal(next.started, false);
  slow.finish();
  next.finish('next');
  assert.equal(await nextRun, 'next');
});

test('a disconnect aborts running work and takes waiting work out of the queue', async () => {
  const gate = createLookupGate({ maxActive: 1 });
  const a = new AbortController();
  const b = new AbortController();
  const running = held();
  const waiting = held();
  const r1 = assert.rejects(gate.run({ signal: a.signal }, running.fn), code('LOOKUP_CANCELLED'));
  const r2 = assert.rejects(gate.run({ signal: b.signal }, waiting.fn), code('LOOKUP_CANCELLED'));
  await tick();
  b.abort();
  await r2;
  assert.equal(gate.stats().queued, 0);
  a.abort();
  await r1;
  assert.equal(running.signal.aborted, true);
  running.finish();
  await tick();
  await tick();
  assert.equal(waiting.started, false);
  assert.equal(gate.stats().active, 0);
  await assert.rejects(gate.run({ signal: a.signal }, held().fn), code('LOOKUP_CANCELLED'));
});

test('runBounded: an aborted scope kills the child and starts no new one', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctrl = new AbortController();
  const mark = path.join(dir, 'started');
  await runInScope(ctrl.signal, async () => {
    const t0 = Date.now();
    setTimeout(() => ctrl.abort(), 100);
    const r = await runBounded('sleep', ['20'], { timeoutMs: 15_000 });
    assert.ok(Date.now() - t0 < 5_000, 'the child was not killed');
    assert.equal(r.cancelled, true);
    assert.equal(r.timedOut, false);
    const again = await runBounded('touch', [mark]);
    assert.equal(again.cancelled, true);
    assert.equal(fs.existsSync(mark), false);
  });
  // Outside the scope nothing has changed.
  const free = await runBounded('touch', [mark]);
  assert.deepEqual([free.code, free.cancelled], [0, false]);
});

test('safeFetch: an aborted scope ends a running request and the page loop after it', async (t) => {
  let hits = 0;
  let onHang = () => {};
  const srv = http.createServer((req, res) => {
    hits++;
    if (req.url === '/ok') res.end('ok');
    else onHang(); // never answered
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ctrl = new AbortController();
  await runInScope(ctrl.signal, async () => {
    onHang = () => ctrl.abort(new Error('gone'));
    // The caller's own timeout signal is combined with the scope, not replaced.
    await assert.rejects(safeFetch(`${base}/hang`, { signal: AbortSignal.timeout(15_000) }), /gone/);
    await assert.rejects(safeFetch(`${base}/ok`), /gone/);
  });
  assert.equal(hits, 1);
  onHang = () => {};
  await runInScope(new AbortController().signal, () =>
    assert.rejects(safeFetch(`${base}/hang`, { signal: AbortSignal.timeout(100) }), { name: 'TimeoutError' }));
  assert.equal(await (await safeFetch(`${base}/ok`)).text(), 'ok');
});

// --- Over HTTP, with a yt-dlp that hangs until it is killed -----------------

async function hangingServer(t) {
  const pids = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-pids-'));
  const bin = path.join(pids, 'hang');
  fs.writeFileSync(bin, `#!/bin/sh\ncase "$*" in *--list-extractors*) exit 0;; esac\necho "$*" > "${pids}/$$.pid"\nexec sleep 60\n`, { mode: 0o755 });
  const s = await boot(t, { env: { YTDLP_BIN: bin, ALLOW_PRIVATE_ADDRESSES: 'true' } });
  const started = () => fs.readdirSync(pids).filter((f) => f.endsWith('.pid')).map((f) => Number(f.slice(0, -4)));
  const alive = () => started().filter((pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  });
  t.after(() => {
    for (const pid of alive()) process.kill(pid, 'SIGKILL');
    fs.rmSync(pids, { recursive: true, force: true });
  });
  // One request that can be hung up on.
  let n = 0;
  const open = (endpoint, headers) => {
    const ctrl = new AbortController();
    const url = `${s.base}/api/${endpoint}?url=${encodeURIComponent(`http://127.0.0.1:9/clip-${n++}`)}`;
    const done = fetch(url, { headers, signal: ctrl.signal })
      .then(async (r) => ({ status: r.status, retryAfter: r.headers.get('retry-after'), body: await r.json() }))
      .catch((e) => ({ hungUp: e.name }));
    return { done, hangUp: () => ctrl.abort() };
  };
  return { s, open, started, alive };
}

test('HTTP: a flood of internal lookups starts two processes, and hanging up stops them', async (t) => {
  const { s, open, started, alive } = await hangingServer(t);
  const flood = Array.from({ length: 40 }, (_, i) => open(i % 2 ? 'resolve' : 'profile', s.internal));
  const refused = [];
  flood.forEach((f) => f.done.then((r) => { if (r.status) refused.push(r); }));
  await until(() => refused.length === 33, '33 refusals');
  for (const r of refused) {
    assert.equal(r.status, 429);
    assert.equal(r.retryAfter, '10');
    assert.equal(r.body.ok, false);
    assert.equal(r.body.code, 'LOOKUP_BUSY');
    assert.ok(r.body.error);
  }
  await until(() => alive().length === 2, 'two processes');

  // The owner still gets a slot.
  const owner = open('resolve', s.headers);
  await until(() => alive().length === 3, "the owner's process");
  // The frozen contract is not behind the limiter.
  const save = new AbortController();
  fetch(`${s.base}/api/download?device=0&channel=main&url=${encodeURIComponent('http://127.0.0.1:9/save')}`, { headers: s.internal, signal: save.signal }).catch(() => {});
  await until(() => alive().length === 4, 'the /api/download process');
  fetch(`${s.base}/api/download-all?channel=main&url=${encodeURIComponent('http://127.0.0.1:9/save-all')}`, { headers: s.internal, signal: save.signal }).catch(() => {});
  await until(() => alive().length === 5, 'the /api/download-all process');
  save.abort();

  flood.forEach((f) => f.hangUp());
  owner.hangUp();
  await Promise.all([...flood, owner].map((f) => f.done));
  // Only the saves survive their caller, as they did before; the queued lookups
  // never became processes.
  await until(() => alive().length === 2, 'the lookups to stop');
  assert.equal(started().length, 5);

  // The gate is usable again.
  const after = open('profile', s.internal);
  await until(() => alive().length === 3, 'a lookup after the flood');
  after.hangUp();
  await until(() => alive().length === 2, 'it to stop');
});
