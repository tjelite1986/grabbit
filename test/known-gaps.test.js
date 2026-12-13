'use strict';
// KNOWN GAPS. Each test states the protection we would want for an open owner
// decision (documentation/open-decisions.md, D3, D4; D1 and D2 are closed) and runs it against the
// current code. Current behaviour is pinned separately by the ordinary tests
// (guard-storage, guard-url, guard-http, guard-jobs).
//
// How a gap test reports (see documentation/test-contracts.md, "Known gaps"):
//  - the gap is still open (an assertion fails):
//      `not ok N - KNOWN GAP Dn ... # TODO Dn open owner decision`
//    node:test counts it as todo, not as a failure, and the run exits 0;
//  - the gap has closed (every assertion passes):
//      `ok N - KNOWN GAP Dn ... # TODO GAP CLOSED ...`
//    still exit 0, but the line says to remove the gap test;
//  - the harness broke (the server did not start, a precondition did not
//    hold, or any error that is not an assertion): a real failure whose
//    message starts with `HARNESS:`, and the run exits 1. A broken setup must
//    never pass for an open gap.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot, FUTURE } = require('./helpers/guard-server');

// gap(name, decision, fn): fn(t, pre) runs the desired-behaviour assertions.
// pre(condition, message) checks a precondition; when it does not hold the
// test fails as HARNESS, because the gap assertion would prove nothing.
class Harness extends Error {}
function gap(name, decision, fn) {
  test(`KNOWN GAP ${decision}: ${name}`, async (t) => {
    const pre = (ok, message) => {
      if (!ok) throw new Harness(`HARNESS: precondition failed: ${message}`);
    };
    try {
      await fn(t, pre);
    } catch (e) {
      if (e instanceof assert.AssertionError) {
        t.todo(`${decision} open owner decision`);
        throw e;
      }
      if (e instanceof Harness) throw e;
      throw new Error(`HARNESS: ${e && e.stack ? e.stack : e}`);
    }
    t.todo(`GAP CLOSED: ${decision} now behaves as desired; remove this test (see documentation/test-contracts.md)`);
  });
}

gap('route=smart is refused for the internal principal (owner web UI only)', 'D3', async (t, pre) => {
  const s = await boot(t);
  const base = { url: 'https://192.0.2.10/clip/1', dest: 'elite', channel: 'main', device: '0', at: String(FUTURE()) };
  // The internal principal must still be able to schedule an ordinary job;
  // otherwise a refusal below would prove nothing about route=smart.
  const plain = await s.call(`/api/jobs/start?${new URLSearchParams(base)}`, { headers: s.internal });
  pre(plain.status === 200, `an ordinary internal job start returned ${plain.status}: ${plain.text}`);
  const r = await s.call(`/api/jobs/start?${new URLSearchParams({ ...base, route: 'smart' })}`, { headers: s.internal });
  assert.equal(r.status, 400, `internal route=smart: ${r.status} ${r.text}`);
  assert.deepEqual(r.body, { ok: false, error: 'route=smart is only available to the owner.' });
});

gap('every smart routing decision has a matching history row', 'D4', async (t, pre) => {
  const s = await boot(t, {
    media: true,
    seed: (dataDir) => {
      const profiles = require('../profiles');
      const store = profiles.create(profiles.emptyStore(), { name: 'Jane Doe', audience: 'general' }, 1).store;
      fs.writeFileSync(path.join(dataDir, 'profiles.json'), JSON.stringify(store));
    },
  });
  const url = s.fakeUrl('video', 'tiktok', 'Jane Doe', 'gap-d4', '?w=1080&h=1920');
  // Neither routing.jsonl nor history rows carry a job id today, so each job
  // is paired with the rows and decisions it added (the delta per job).
  const rowsFor = async () => (await s.call('/api/history')).body.items.filter((h) => h.sourceUrl === url);
  const decisionsFor = () => {
    const f = path.join(s.dataDir, 'routing.jsonl');
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((d) => d.sourceUrl === url);
  };
  const deltas = [];
  for (const n of ['first', 'second']) {
    const [rows0, dec0] = [(await rowsFor()).length, decisionsFor().length];
    const r = await s.runJob({ url, dest: 'elite', route: 'smart' });
    pre(r.job && r.job.status === 'done', `${n} job did not finish as done: ${JSON.stringify(r.job || r.started)}`);
    const d = { job: n, decisions: decisionsFor().length - dec0, rows: (await rowsFor()).length - rows0 };
    pre(d.decisions === 1, `${n} job logged ${d.decisions} routing decisions, expected 1`);
    deltas.push(d);
  }
  assert.deepEqual(
    deltas.map((d) => d.rows),
    [1, 1],
    `${url}: every smart decision should add one history row; per job: ${JSON.stringify(deltas)}`
  );
  const rows = await rowsFor();
  assert.ok(rows.every((r) => r.route && r.route.route === 'shorts'), `history rows without the route: ${JSON.stringify(rows)}`);
});
