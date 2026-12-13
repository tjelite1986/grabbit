'use strict';
// Bounded probes: a hanging or flooding child/body must not hold a job slot
// or the process memory. Children here are this Node binary running inline
// scripts, so no network and no yt-dlp are involved.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runBounded, readBodyCapped, capResponse } = require('../bounded');

test('runBounded returns output and exit code for a normal child', async () => {
  const r = await runBounded(process.execPath, ['-e', 'process.stdout.write("hi"); process.stderr.write("warn")']);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'hi');
  assert.equal(r.err, 'warn');
  assert.equal(r.timedOut, false);
  assert.equal(r.overflow, false);
});

test('runBounded kills a hanging child at the timeout', async () => {
  const started = Date.now();
  const r = await runBounded(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { timeoutMs: 300 });
  assert.equal(r.timedOut, true);
  assert.notEqual(r.code, 0);
  assert.ok(Date.now() - started < 10_000, 'the hang must end at the timeout, not the child lifetime');
});

test('runBounded kills a flooding child at the stdout cap and stops accumulating', async () => {
  const r = await runBounded(
    process.execPath,
    ['-e', 'const b = Buffer.alloc(65536, 120); const w = () => { if (process.stdout.write(b)) setImmediate(w); else process.stdout.once("drain", w); }; w();'],
    { timeoutMs: 10_000, maxStdoutBytes: 100_000 }
  );
  assert.equal(r.overflow, true);
  assert.ok(r.out.length <= 100_000, `accumulated ${r.out.length} bytes past the cap`);
});

test('runBounded reports a spawn failure instead of rejecting', async () => {
  const r = await runBounded('grabbit-no-such-binary-xyz', []);
  assert.equal(r.code, null);
  assert.match(r.err, /ENOENT/);
});

test('readBodyCapped streams under the cap and refuses over it', async () => {
  const ok = await readBodyCapped(new Response('hello'), 10);
  assert.equal(ok.toString(), 'hello');
  await assert.rejects(readBodyCapped(new Response('x'.repeat(100)), 10), (e) => e.code === 'BODY_TOO_LARGE');
  // A declared length over the cap is refused before reading.
  const declared = new Response('x', { headers: { 'content-length': '999999' } });
  await assert.rejects(readBodyCapped(declared, 10), (e) => e.code === 'BODY_TOO_LARGE');
});

test('capResponse keeps status/headers and a readable body', async () => {
  const res = await capResponse(new Response('{"a":1}', { status: 201, headers: { 'content-type': 'application/json' } }), 100);
  assert.equal(res.status, 201);
  assert.equal(res.ok, true);
  assert.deepEqual(await res.json(), { a: 1 });
  await assert.rejects(capResponse(new Response('x'.repeat(100)), 10), (e) => e.code === 'BODY_TOO_LARGE');
});
