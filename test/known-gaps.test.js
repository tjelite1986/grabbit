'use strict';
// KNOWN GAPS. Each test states the protection we would want for an open owner
// decision (documentation/open-decisions.md; D1-D4 are all closed) and runs it against the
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

// No open gaps: D1-D4 are all closed and pinned by ordinary tests
// (guard-storage/state-file, guard tests for safeFetch, guard-http for
// route=smart, guard-jobs for the routing/history pairing). Add a gap()
// test here when a new owner decision opens.
