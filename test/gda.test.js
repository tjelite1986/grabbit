'use strict';
// Unit tests for gda.js: target mapping, registry validation, the scope matrix
// (every client x every target), sessions and tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gda = require('../gda');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gda-test-'));
const silent = { error() {} };
const newRegistry = (name) =>
  gda.createRegistry({ file: path.join(tmp, `${name}.json`), sessionSecret: 'test-secret', log: silent });

test('legacy dest/channel/folder map to the target Grabbit already uses', () => {
  const t = gda.targetForLegacy;
  assert.equal(t({ dest: 'elite', channel: 'main' }), 'legacy.tikshortis');
  assert.equal(t({ dest: 'elite', channel: '18plus' }), 'adshortis.inbox');
  assert.equal(t({ dest: 'server' }), 'server.downloads');
  assert.equal(t({ dest: 'server', folder: 'videos' }), 'server.downloads');
  assert.equal(t({ dest: 'server', folder: 'adults' }), 'library.adults');
  // server.js sanitizes the folder name the same way before using it.
  assert.equal(t({ dest: 'server', folder: 'Adults' }), 'library.adults');
  assert.equal(t({ dest: 'server', folder: 'adults!' }), 'library.adults');
  assert.equal(t({ dest: 'server', folder: ' .adults. ' }), 'library.adults');
  assert.equal(t({ dest: 'navidrome' }), 'library.music');
  assert.equal(t({ dest: 'audiobooks' }), 'library.audiobooks');
  assert.equal(t({ dest: 'stories' }), 'library.stories');
  assert.equal(t({ dest: 'audio' }), 'library.audio');
});

test('every target maps back to itself', () => {
  for (const [id, target] of Object.entries(gda.TARGETS)) {
    assert.equal(gda.targetForLegacy(target.legacy), id, id);
  }
});

test('a general client cannot be given an adult target, nor the reverse', () => {
  const base = { client_id: 'x1', allowed_ops: ['job'] };
  assert.match(
    gda.validateClient({ ...base, audience: 'general', allowed_targets: ['adshortis.inbox'] }).join(),
    /adult, client is general/,
  );
  assert.match(
    gda.validateClient({ ...base, audience: 'adult', allowed_targets: ['legacy.tikshortis'] }).join(),
    /general, client is adult/,
  );
  assert.match(gda.validateClient({ ...base, audience: 'admin', allowed_targets: ['legacy.tikshortis'] }).join(), /audience/);
  assert.match(gda.validateClient({ ...base, client_id: 'legacy-shared', audience: 'general', allowed_targets: ['legacy.tikshortis'] }).join(), /reserved/);
  assert.deepEqual(gda.validateClient({ ...base, audience: 'general', allowed_targets: ['legacy.tikshortis'] }), []);
});

test('a hand-edited registry entry that breaks the audience rule is not loaded', () => {
  const file = path.join(tmp, 'bad.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      clients: [
        { client_id: 'sneaky', audience: 'general', allowed_targets: ['library.adults'], allowed_ops: ['job'] },
        { client_id: 'fine', audience: 'general', allowed_targets: ['legacy.tikshortis'], allowed_ops: ['job'] },
      ],
    }),
  );
  const errors = [];
  const r = gda.createRegistry({ file, sessionSecret: 's', log: { error: (m) => errors.push(m) } });
  assert.deepEqual(r.load().map((c) => c.client_id), ['fine']);
  assert.match(errors.join(), /sneaky refused/);
});

test('an unreadable registry loads no clients', () => {
  const file = path.join(tmp, 'broken.json');
  fs.writeFileSync(file, '{not json');
  const r = gda.createRegistry({ file, sessionSecret: 's', log: silent });
  assert.deepEqual(r.load(), []);
});

// The scope matrix from the security plan (rev4.2 §4.1), as deployed in step 4.
const MATRIX = {
  elitebook: { audience: 'general', targets: ['legacy.tikshortis'] },
  elitetok: { audience: 'general', targets: ['legacy.tikshortis'] },
  'grabbit-send': {
    audience: 'general',
    targets: ['legacy.tikshortis', 'server.downloads', 'library.music', 'library.audiobooks'],
  },
  elitegifs: { audience: 'adult', targets: ['adshortis.inbox'] },
};

test('scope matrix: every client x every target', () => {
  const r = newRegistry('matrix');
  for (const [id, m] of Object.entries(MATRIX)) {
    r.upsertClient({ client_id: id, audience: m.audience, allowed_targets: m.targets, allowed_ops: ['job', 'status'] });
  }
  for (const [id, m] of Object.entries(MATRIX)) {
    const who = gda.principalFor(r.byId(id), 'password');
    for (const target of Object.keys(gda.TARGETS)) {
      const allowed = m.targets.includes(target);
      if (allowed) assert.doesNotThrow(() => gda.authorize(who, target, 'job'), `${id} -> ${target}`);
      else
        assert.throws(
          () => gda.authorize(who, target, 'job'),
          (e) => e.code === 'forbidden_target' && e.status === 403,
          `${id} -> ${target}`,
        );
    }
  }
  // The shared password keeps full access; the internal principal may save
  // to any target through the download contract (the gate limits its paths).
  for (const target of Object.keys(gda.TARGETS)) {
    assert.doesNotThrow(() => gda.authorize(gda.LEGACY_SHARED, target, 'job'));
    assert.doesNotThrow(() => gda.authorize(gda.INTERNAL, target, 'job'));
  }
});

test('the audience check holds even if the in-memory client lists a foreign target', () => {
  const forged = { client_id: 'f', audience: 'general', allowed_targets: ['adshortis.inbox'], allowed_ops: ['job'] };
  assert.throws(() => gda.authorize(gda.principalFor(forged, 'password'), 'adshortis.inbox', 'job'), /may not save/);
});

test('ops are enforced', () => {
  const c = { client_id: 'o', audience: 'general', allowed_targets: ['legacy.tikshortis'], allowed_ops: ['status'] };
  assert.throws(() => gda.authorize(gda.principalFor(c, 'password'), 'legacy.tikshortis', 'job'), (e) => e.code === 'forbidden_op');
  assert.throws(() => gda.authorize(gda.LEGACY_SHARED, 'nope', 'job'), (e) => e.code === 'unknown_target');
});

test('passwords pick the client; a new password ends old sessions; revoke ends all', () => {
  const r = newRegistry('pw');
  r.upsertClient({ client_id: 'app-a', audience: 'general', allowed_targets: ['legacy.tikshortis'], allowed_ops: ['job'] });
  r.upsertClient({ client_id: 'app-b', audience: 'adult', allowed_targets: ['adshortis.inbox'], allowed_ops: ['job'] });
  const pa = r.setPassword('app-a');
  const pb = r.setPassword('app-b');
  assert.notEqual(pa, pb);
  assert.equal(r.clientForPassword(pa).client_id, 'app-a');
  assert.equal(r.clientForPassword(pb).client_id, 'app-b');
  assert.equal(r.clientForPassword('wrong'), null);

  const session = r.sessionValue(r.byId('app-a'));
  assert.equal(r.clientForSession(session).client_id, 'app-a');
  // Tampering with the id or the MAC fails.
  assert.equal(r.clientForSession(session.replace('app-a', 'app-b')), null);
  assert.equal(r.clientForSession(session.slice(0, -1) + (session.endsWith('0') ? '1' : '0')), null);

  r.setPassword('app-a');
  assert.equal(r.clientForSession(session), null, 'old session survives a password change');
  assert.equal(r.clientForPassword(pa), null, 'old password still works');

  const s2 = r.sessionValue(r.byId('app-b'));
  r.revokeClient('app-b');
  assert.equal(r.clientForSession(s2), null);
  assert.equal(r.clientForPassword(pb), null);
});

test('sessions from another server secret are refused', () => {
  const file = path.join(tmp, 'secret.json');
  const a = gda.createRegistry({ file, sessionSecret: 'one', log: silent });
  a.upsertClient({ client_id: 'app', audience: 'general', allowed_targets: ['legacy.tikshortis'], allowed_ops: ['job'] });
  a.setPassword('app');
  const b = gda.createRegistry({ file, sessionSecret: 'two', log: silent });
  assert.equal(b.clientForSession(a.sessionValue(a.byId('app'))), null);
});

test('tokens: stored hashed, revocable one by one', () => {
  const r = newRegistry('tok');
  r.upsertClient({ client_id: 'tok-app', audience: 'general', allowed_targets: ['legacy.tikshortis'], allowed_ops: ['job'] });
  const t1 = r.issueToken('tok-app');
  const t2 = r.issueToken('tok-app');
  assert.match(t1.token, /^gda_tok-app_[A-Za-z0-9_-]{32}$/);
  const onDisk = fs.readFileSync(path.join(tmp, 'tok.json'), 'utf8');
  // The secret is everything after the gda_<client>_ prefix. split('_').pop()
  // is wrong here: the base64url secret may itself contain '_', leaving a
  // short suffix that can occur in the file by chance (the old flake).
  const secret = t1.token.slice(`gda_tok-app_`.length);
  assert.equal(secret.length, 32);
  assert.ok(!onDisk.includes(t1.token) && !onDisk.includes(secret), 'token stored in clear');
  assert.equal(r.clientForToken(t1.token).client.client_id, 'tok-app');
  r.revokeToken('tok-app', t1.id);
  assert.deepEqual(r.clientForToken(t1.token), { revoked: true });
  assert.equal(r.clientForToken(t2.token).client.client_id, 'tok-app');
  assert.equal(r.clientForToken('gda_tok-app_' + 'A'.repeat(32)), null);
  assert.equal(r.clientForToken('garbage'), null);
});

test('upsert refuses an invalid client and leaves the file as it was', () => {
  const r = newRegistry('upsert');
  r.upsertClient({ client_id: 'ok', audience: 'general', allowed_targets: ['legacy.tikshortis'], allowed_ops: ['job'] });
  const before = fs.readFileSync(path.join(tmp, 'upsert.json'), 'utf8');
  assert.throws(() => r.upsertClient({ client_id: 'ok', audience: 'general', allowed_targets: ['library.adults'], allowed_ops: ['job'] }));
  assert.equal(fs.readFileSync(path.join(tmp, 'upsert.json'), 'utf8'), before);
});

test('v1 status mapping', () => {
  assert.equal(gda.v1Status({ status: 'scheduled' }), 'queued');
  assert.equal(gda.v1Status({ status: 'queued' }), 'queued');
  assert.equal(gda.v1Status({ status: 'running' }), 'fetching');
  assert.equal(gda.v1Status({ status: 'done', saved: true }), 'stored');
  assert.equal(gda.v1Status({ status: 'done', saved: false }), 'delivered');
  assert.equal(gda.v1Status({ status: 'error' }), 'failed');
  assert.equal(gda.v1Status({ status: 'cancelled' }), 'cancelled');
});

test('adult and general folders overlap only when one holds the other', () => {
  assert.equal(gda.pathsOverlap('/a/shorts/18plus', '/a/shorts/18plus'), true);
  assert.equal(gda.pathsOverlap('/a/shorts', '/a/shorts/18plus/_import'), true);
  assert.equal(gda.pathsOverlap('/a/shorts/18plus', '/a/shorts'), true);
  assert.equal(gda.pathsOverlap('/a/shorts/', '/a/shorts'), true);
  // A shared prefix is not a shared tree.
  assert.equal(gda.pathsOverlap('/a/shorts', '/a/shorts-posts'), false);
  assert.equal(gda.pathsOverlap('/a/shorts/18plus', '/a/shorts/main'), false);
  assert.equal(gda.pathsOverlap('/a/x', null), false);
});

test('adultOverlaps names every general destination inside the adult tree', () => {
  const general = { 'main channel': '/m/main', 'platform drop folder': '/ads/18plus/inbox', 'posts import folder': null };
  assert.deepEqual(gda.adultOverlaps('/ads/18plus', general), [{ name: 'platform drop folder', dir: '/ads/18plus/inbox' }]);
  assert.deepEqual(gda.adultOverlaps('/ads/18plus', { 'main channel': '/tik/main' }), []);
});


test('connect clients: canonical scope, and no target of the other audience', () => {
  assert.deepEqual(gda.CONNECT_CLIENTS.general.allowed_targets, ['legacy.tikshortis', 'server.downloads']);
  assert.deepEqual(gda.CONNECT_CLIENTS.adult.allowed_targets, ['adshortis.inbox']);
  for (const [audience, def] of Object.entries(gda.CONNECT_CLIENTS)) {
    assert.equal(def.client_id, `grabbit-connect-${audience}`);
    assert.equal(def.audience, audience);
    assert.deepEqual(def.allowed_ops, ['job', 'status']);
    assert.deepEqual(gda.validateClient(def), [], def.client_id);
    const who = gda.principalFor(def, 'token');
    for (const target of Object.keys(gda.TARGETS)) {
      if (def.allowed_targets.includes(target)) assert.doesNotThrow(() => gda.authorize(who, target, 'job'), target);
      else
        assert.throws(
          () => gda.authorize(who, target, 'job'),
          (e) => e.code === 'forbidden_target',
          `${def.client_id} -> ${target}`,
        );
    }
  }
});

test('ensureConnectClient creates once, then reuses without killing earlier tokens', () => {
  const r = newRegistry('connect');
  const c1 = r.ensureConnectClient('general');
  assert.equal(c1.client_id, 'grabbit-connect-general');
  assert.equal(c1.secret_hash, null);
  const t1 = r.issueToken(c1.client_id);
  // A second sign-in reuses the client and adds a token; the first keeps
  // working until it is revoked by id.
  const c2 = r.ensureConnectClient('general');
  const t2 = r.issueToken(c2.client_id);
  assert.notEqual(t1.token, t2.token);
  assert.equal(r.clientForToken(t1.token).client.client_id, 'grabbit-connect-general');
  assert.equal(r.clientForToken(t2.token).client.client_id, 'grabbit-connect-general');
  assert.deepEqual(r.list().map((c) => c.client_id), ['grabbit-connect-general']);
  // Scope drift is reset to the canonical scope, nothing wider survives.
  r.upsertClient({
    client_id: 'grabbit-connect-general',
    audience: 'general',
    allowed_targets: ['legacy.tikshortis', 'server.downloads', 'library.music', 'platform.inbox'],
    allowed_ops: ['job', 'status'],
  });
  assert.deepEqual(r.ensureConnectClient('general').allowed_targets, ['legacy.tikshortis', 'server.downloads']);
  assert.equal(r.clientForToken(t1.token).client.client_id, 'grabbit-connect-general');
});

test('ensureConnectClient revives a revoked client without reviving its credentials', () => {
  const r = newRegistry('connect-revoked');
  const c = r.ensureConnectClient('adult');
  const old = r.issueToken(c.client_id);
  const pw = r.setPassword(c.client_id);
  r.revokeClient(c.client_id);
  assert.deepEqual(r.clientForToken(old.token), { revoked: true });
  // The shared-password sign-in brings the client back, but the lost
  // phone's token and password stay dead; only a fresh token works.
  const back = r.ensureConnectClient('adult');
  assert.equal(back.revoked_at, null);
  assert.deepEqual(r.clientForToken(old.token), { revoked: true });
  assert.equal(r.clientForPassword(pw), null);
  const fresh = r.issueToken(back.client_id);
  assert.equal(r.clientForToken(fresh.token).client.audience, 'adult');
});

test('ensureConnectClient refuses a foreign audience and never upgrades old tokens', () => {
  const r = newRegistry('connect-audience');
  for (const bad of ['admin', 'GENERAL', '', 'constructor', undefined, null]) {
    assert.throws(() => r.ensureConnectClient(bad), (e) => e.code === 'invalid_request' && e.status === 400, String(bad));
  }
  // A hand-edited registry where the adult connect id is a general client:
  // its tokens must not become adult tokens when the scope is reset.
  r.upsertClient({
    client_id: 'grabbit-connect-adult',
    audience: 'general',
    allowed_targets: ['legacy.tikshortis'],
    allowed_ops: ['job', 'status'],
  });
  const old = r.issueToken('grabbit-connect-adult');
  const c = r.ensureConnectClient('adult');
  assert.equal(c.audience, 'adult');
  assert.deepEqual(c.allowed_targets, ['adshortis.inbox']);
  assert.deepEqual(r.clientForToken(old.token), { revoked: true });
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
