'use strict';
// Grabbit Connect sign-in (POST /api/v1/auth/token) against a real server
// process: the shared password is exchanged for a scoped GDA token, guesses
// share the /login failure window, and cross-site requests are refused the
// way /api/* refuses them. Jobs are only ever attempted with an invalid URL,
// so scope is proved (403 before the URL is looked at, 400 after) without
// anything being downloaded.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { boot, PASSWORD, INTERNAL_TOKEN } = require('./helpers/guard-server');
const gda = require('../gda');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// One token request, as the app sends it: JSON, no Origin, no cookie, unless
// the caller adds headers to prove they do not help.
async function tokenRequest(s, body, headers = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const r = await fetch(`${s.base}/api/v1/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: raw,
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* asserted by the caller */
  }
  return { status: r.status, body: json, text, headers: r.headers };
}

const whoami = (s, token) => s.call('/api/v1/whoami', { headers: { Authorization: `Bearer ${token}` } });

// Scope without a download: the jobs route checks the target before the URL,
// so a forbidden target answers 403 and an allowed one 400 for this URL.
const jobAttempt = (s, token, target) =>
  s.call('/api/v1/jobs', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'notaurl', target }),
  });

test('token sign-in: shared password in, scoped token out, everything else refused', async (t) => {
  // An unrelated app client with a password of its own, registered the way
  // gda-admin.js would, to prove its password mints nothing here.
  let appPassword;
  const s = await boot(t, {
    seed(dataDir) {
      const reg = gda.createRegistry({ file: path.join(dataDir, 'gda-clients.json'), sessionSecret: 'x' });
      reg.upsertClient({
        client_id: 'some-app',
        audience: 'general',
        allowed_targets: ['legacy.tikshortis'],
        allowed_ops: ['job', 'status'],
      });
      appPassword = reg.setPassword('some-app');
    },
  });
  const registryClients = () => s.readJson('gda-clients.json').clients;
  const issued = [];

  await t.test('wrong, app and missing passwords mint nothing', async () => {
    const wrong = await tokenRequest(s, { password: 'not-the-password', audience: 'general' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, {
      ok: false,
      error: { code: 'unauthorized', message: 'Wrong password.', retryable: false },
    });
    assert.equal(wrong.headers.get('cache-control'), 'no-store');

    const app = await tokenRequest(s, { password: appPassword, audience: 'general' });
    assert.equal(app.status, 401, 'an app client password must not mint a token');
    assert.equal(app.body.error.code, 'unauthorized');

    // Neither the internal token nor the owner's cookie stands in for the
    // password in the body.
    for (const headers of [{ 'X-Grabbit-Token': INTERNAL_TOKEN }, s.headers]) {
      const r = await tokenRequest(s, { audience: 'general' }, headers);
      assert.equal(r.status, 400, JSON.stringify(headers));
      assert.equal(r.body.error.code, 'invalid_request');
    }
    assert.deepEqual(registryClients().map((c) => c.client_id), ['some-app'], 'a client was created by a refusal');
  });

  await t.test('an invalid audience or body is a 400 in the v1 envelope', async () => {
    const bodies = [
      { password: PASSWORD, audience: 'admin' },
      { password: PASSWORD, audience: 'GENERAL' },
      { password: PASSWORD, audience: '' },
      { password: PASSWORD },
      { password: PASSWORD, audience: 42 },
      { audience: 'general' },
      { password: '', audience: 'general' },
      { password: 42, audience: 'general' },
      ['general'],
      {},
    ];
    for (const body of bodies) {
      const r = await tokenRequest(s, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.ok, false);
      assert.equal(r.body.error.code, 'invalid_request', JSON.stringify(body));
      assert.equal(r.body.error.retryable, false);
    }
    // Malformed JSON and a form body get the same envelope, not HTML.
    const malformed = await tokenRequest(s, '{nope');
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error.code, 'invalid_request');
    const form = await fetch(`${s.base}/api/v1/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `password=${encodeURIComponent(PASSWORD)}&audience=general`,
      redirect: 'manual',
    });
    assert.equal(form.status, 400);
    assert.equal((await form.json()).error.code, 'invalid_request');
    assert.deepEqual(registryClients().map((c) => c.client_id), ['some-app']);
  });

  await t.test('cross-site requests are refused, even with the right password, and do not count as guesses', async () => {
    const variants = [
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { Origin: 'https://attacker.example' },
      { Origin: 'null' },
    ];
    for (const headers of variants) {
      const r = await tokenRequest(s, { password: PASSWORD, audience: 'general' }, headers);
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.body.error.code, 'cross_site', JSON.stringify(headers));
    }
    // Ten more: if these counted toward the failure window, the sign-in
    // below would be rate-limited instead of succeeding.
    for (let i = 0; i < 10; i++) {
      const r = await tokenRequest(s, { password: PASSWORD, audience: 'adult' }, { 'Sec-Fetch-Site': 'cross-site' });
      assert.equal(r.status, 403);
    }
    assert.deepEqual(registryClients().map((c) => c.client_id), ['some-app']);
  });

  await t.test('general sign-in issues a token whoami accepts, scoped to the general targets', async () => {
    const r = await tokenRequest(s, { password: PASSWORD, audience: 'general' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(
      (r.headers.getSetCookie() || []).filter((v) => /^grabbit_auth=[^;]/.test(v)).length,
      0,
      'token sign-in set a session cookie',
    );
    assert.equal(r.body.ok, true);
    const d = r.body.data;
    assert.deepEqual(Object.keys(d).sort(), ['allowed_ops', 'allowed_targets', 'audience', 'client_id', 'token', 'token_id']);
    assert.match(d.token, /^gda_grabbit-connect-general_[A-Za-z0-9_-]{32}$/);
    assert.equal(d.client_id, 'grabbit-connect-general');
    assert.equal(d.audience, 'general');
    assert.deepEqual(d.allowed_ops, ['job', 'status']);
    assert.deepEqual(d.allowed_targets, ['legacy.tikshortis', 'server.downloads']);
    issued.push(d.token);

    const who = await whoami(s, d.token);
    assert.equal(who.status, 200);
    assert.equal(who.body.data.client_id, 'grabbit-connect-general');
    assert.equal(who.body.data.audience, 'general');
    assert.equal(who.body.data.auth, 'token');
    assert.deepEqual(who.body.data.allowed_targets, ['legacy.tikshortis', 'server.downloads']);

    const targets = await s.call('/api/v1/targets', { headers: { Authorization: `Bearer ${d.token}` } });
    assert.deepEqual(targets.body.data.targets.map((x) => x.id), ['legacy.tikshortis', 'server.downloads']);
    assert.ok(targets.body.data.targets.every((x) => x.audience === 'general'));

    for (const target of ['adshortis.inbox', 'library.adults']) {
      const denied = await jobAttempt(s, d.token, target);
      assert.equal(denied.status, 403, target);
      assert.equal(denied.body.error.code, 'forbidden_target', target);
    }
    for (const target of ['legacy.tikshortis', 'server.downloads', 'library.music', 'platform.inbox']) {
      const r2 = await jobAttempt(s, d.token, target);
      // Allowed targets get past the scope check to the URL check (400);
      // general targets outside the connect scope are still forbidden.
      const inScope = ['legacy.tikshortis', 'server.downloads'].includes(target);
      assert.equal(r2.status, inScope ? 400 : 403, target);
      assert.equal(r2.body.error.code, inScope ? 'invalid_request' : 'forbidden_target', target);
    }
  });

  await t.test('adult sign-in issues an adult-only token', async () => {
    // Sec-Fetch-Site: none and a matching Origin are the browser shapes that
    // pass the cross-site check; the app itself sends neither.
    const host = new URL(s.base).host;
    const r = await tokenRequest(
      s,
      { password: PASSWORD, audience: 'adult' },
      { 'Sec-Fetch-Site': 'none', Origin: `http://${host}` },
    );
    assert.equal(r.status, 201, r.text);
    const d = r.body.data;
    assert.match(d.token, /^gda_grabbit-connect-adult_[A-Za-z0-9_-]{32}$/);
    assert.equal(d.client_id, 'grabbit-connect-adult');
    assert.equal(d.audience, 'adult');
    assert.deepEqual(d.allowed_targets, ['adshortis.inbox']);
    issued.push(d.token);

    const who = await whoami(s, d.token);
    assert.equal(who.body.data.audience, 'adult');
    assert.deepEqual(who.body.data.allowed_targets, ['adshortis.inbox']);

    for (const target of ['legacy.tikshortis', 'server.downloads', 'library.adults']) {
      const denied = await jobAttempt(s, d.token, target);
      assert.equal(denied.status, 403, target);
      assert.equal(denied.body.error.code, 'forbidden_target', target);
    }
    const allowed = await jobAttempt(s, d.token, 'adshortis.inbox');
    assert.equal(allowed.status, 400, 'the adult target passes scope and fails on the URL');
    assert.equal(allowed.body.error.code, 'invalid_request');
  });

  await t.test('a second sign-in reuses the client and adds a token; only hashes are stored', async () => {
    const again = await tokenRequest(s, { password: PASSWORD, audience: 'general' });
    assert.equal(again.status, 201, again.text);
    assert.equal(again.body.data.client_id, 'grabbit-connect-general');
    assert.notEqual(again.body.data.token, issued[0]);
    issued.push(again.body.data.token);
    for (const token of issued) assert.equal((await whoami(s, token)).status, 200, 'an earlier token stopped working');

    const clients = registryClients();
    assert.deepEqual(
      clients.map((c) => c.client_id).sort(),
      ['grabbit-connect-adult', 'grabbit-connect-general', 'some-app'],
    );
    const general = clients.find((c) => c.client_id === 'grabbit-connect-general');
    assert.equal(general.tokens.length, 2);
    assert.equal(general.secret_hash, null);
    const onDisk = fs.readFileSync(path.join(s.dataDir, 'gda-clients.json'), 'utf8');
    for (const token of issued) {
      assert.ok(!onDisk.includes(token), 'a token is stored in clear');
      assert.ok(onDisk.includes(sha256(token)), 'the stored hash is not the token SHA-256');
    }
    assert.ok(!onDisk.includes(PASSWORD), 'the shared password reached the registry file');
  });

  await t.test('logs carry no password and no token', () => {
    const logs = s.logs();
    assert.ok(!logs.includes(PASSWORD), 'shared password logged');
    assert.ok(!logs.includes(appPassword), 'app password logged');
    for (const token of issued) assert.ok(!logs.includes(token), 'token logged');
    assert.match(logs, /auth\/token: token [0-9a-f]{8} issued for grabbit-connect-general/);
    assert.match(logs, /auth\/token: wrong password from /);
  });
});

test('token guesses and login guesses share one failure window', async (t) => {
  const s = await boot(t);
  const wrongLogin = () =>
    fetch(`${s.base}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'password=not-the-password',
      redirect: 'manual',
    }).then(async (r) => {
      await r.text();
      return r.status;
    });
  // Five of each, at once: ten failures fill the window whichever endpoint
  // they arrived at. Concurrent so the failure delays overlap.
  const attempts = await Promise.all([
    ...Array.from({ length: 5 }, wrongLogin),
    ...Array.from({ length: 5 }, () =>
      tokenRequest(s, { password: 'not-the-password', audience: 'general' }).then((r) => r.status),
    ),
  ]);
  assert.deepEqual(attempts.sort(), Array(10).fill(401));

  // The window is full: even the right password is refused, at both doors.
  const token = await tokenRequest(s, { password: PASSWORD, audience: 'general' });
  assert.equal(token.status, 429, token.text);
  assert.equal(token.body.error.code, 'rate_limited');
  assert.equal(token.body.error.retryable, true);
  assert.ok(Number(token.headers.get('retry-after')) > 0, 'no Retry-After on the 429');
  assert.equal(await s.login().then((r) => r.status), 429, 'correct /login was not rate-limited');
  assert.ok(!fs.existsSync(path.join(s.dataDir, 'gda-clients.json')), 'a rate-limited sign-in created a client');
});

test('with auth disabled on purpose, no token is issued', async (t) => {
  // The guard harness always signs the owner in, so this boot is spelled out:
  // same isolation (own DATA_DIR/DOWNLOAD_DIR, fake downloaders, loopback).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-auth-token-open-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const proc = spawn(
    process.execPath,
    ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'],
    {
      cwd: path.join(__dirname, '..'),
      env: {
        PATH: process.env.PATH,
        TMPDIR: root,
        HOME: root,
        PORT: '0',
        DATA_DIR: dataDir,
        DOWNLOAD_DIR: path.join(root, 'downloads'),
        GRABBIT_PASSWORD: '',
        GRABBIT_AUTH_DISABLED: '1',
        STATE_BACKUP_DAYS: '0',
        YTDLP_BIN: '/bin/false',
        GALLERY_DL_BIN: '/bin/false',
        FFMPEG_BIN: '/bin/false',
        FFPROBE_BIN: '/bin/false',
        PYTHON_BIN: '/bin/false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d));
  proc.stderr.on('data', (d) => (logs += d));
  t.after(async () => {
    proc.kill('SIGTERM');
    await new Promise((r) => proc.once('close', r));
    fs.rmSync(root, { recursive: true, force: true });
  });
  let base = null;
  for (let i = 0; i < 150 && !base; i++) {
    const m = /GUARD_LISTENING 127\.0\.0\.1 (\d+)/.exec(logs);
    if (m && logs.includes('grabbit listening')) base = `http://127.0.0.1:${m[1]}`;
    else await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(base, `server did not start:\n${logs}`);

  // Nothing can prove the shared password when there is none: any password
  // is wrong, and no client or token is created on the ungated service.
  const r = await tokenRequest({ base }, { password: 'anything', audience: 'general' });
  assert.equal(r.status, 401, r.text);
  assert.equal(r.body.error.code, 'unauthorized');
  assert.ok(!fs.existsSync(path.join(dataDir, 'gda-clients.json')), 'a client was created with auth disabled');
});
