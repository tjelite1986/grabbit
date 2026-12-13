'use strict';
// Login sessions (sessions.js): expiry enforced by the server, per-login
// ids, revocation at logout, and refusal of tampered, expired, revoked or
// pre-upgrade deterministic values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSessions, parseSession, SESSION_TTL_MS } = require('../sessions');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-sessions-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function store(name, opts = {}) {
  return createSessions({ file: path.join(tmp, name), secret: 'test-secret', log: { error() {} }, ...opts });
}

test('issue and verify: format, subject binding, key material binding', () => {
  const s = store('a.json');
  const v = s.issue('owner', 'secret-material');
  assert.match(v, /^gs1\.owner\.[0-9a-f]{32}\.\d+\.[0-9a-f]{64}$/);
  const parsed = parseSession(v);
  assert.ok(parsed.exp > Math.floor(Date.now() / 1000));
  assert.ok(parsed.exp <= Math.floor((Date.now() + SESSION_TTL_MS) / 1000) + 1);
  assert.equal(s.verify(v, 'owner', 'secret-material').sid, parsed.sid);
  assert.equal(s.verify(v, 'app-a', 'secret-material'), null, 'another subject');
  assert.equal(s.verify(v, 'owner', 'other-material'), null, 'rotated password/secret');
  assert.equal(s.verify(v.replace('owner', 'app-a'), 'app-a', 'secret-material'), null, 'tampered subject');
  assert.equal(s.verify(v.slice(0, -1) + (v.endsWith('0') ? '1' : '0'), 'owner', 'secret-material'), null, 'tampered mac');
  // The pre-upgrade deterministic cookie (a bare HMAC hex) is not a session.
  assert.equal(s.verify('a'.repeat(64), 'owner', 'secret-material'), null);
  assert.equal(s.verify('', 'owner', 'secret-material'), null);
  assert.equal(s.verify(null, 'owner', 'secret-material'), null);
});

test('every login gets its own id; revoking one leaves the other', () => {
  const s = store('b.json');
  const one = s.issue('owner', 'm');
  const two = s.issue('owner', 'm');
  assert.notEqual(one, two);
  const info = s.verify(one, 'owner', 'm');
  s.revoke(info.sid, info.exp);
  assert.equal(s.verify(one, 'owner', 'm'), null, 'revoked at logout');
  assert.ok(s.verify(two, 'owner', 'm'), 'the other login still works');
});

test('revocation survives a restart (it is a state file)', () => {
  const file = path.join(tmp, 'c.json');
  const a = createSessions({ file, secret: 'test-secret', log: { error() {} } });
  const v = a.issue('app-a', 'hash');
  const info = a.verify(v, 'app-a', 'hash');
  a.revoke(info.sid, info.exp);
  const b = createSessions({ file, secret: 'test-secret', log: { error() {} } });
  assert.equal(b.verify(v, 'app-a', 'hash'), null);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(raw.revoked), [info.sid]);
});

test('expiry is enforced by the server, not the cookie Max-Age', () => {
  let now = 1_700_000_000_000;
  const s = store('d.json', { now: () => now, ttlMs: 60_000 });
  const v = s.issue('owner', 'm');
  assert.ok(s.verify(v, 'owner', 'm'));
  now += 61_000;
  assert.equal(s.verify(v, 'owner', 'm'), null, 'expired');
});

test('a damaged revocation file forgets revocations but never opens a session', () => {
  const file = path.join(tmp, 'e.json');
  fs.writeFileSync(file, '{broken');
  const s = createSessions({ file, secret: 'test-secret', log: { error() {} } });
  const v = s.issue('owner', 'm');
  assert.ok(s.verify(v, 'owner', 'm'));
  assert.equal(s.verify('gs1.owner.' + '0'.repeat(32) + '.9999999999.' + '0'.repeat(64), 'owner', 'm'), null);
});
