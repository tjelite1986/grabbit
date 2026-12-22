'use strict';
// Grabbit 3.1 P3b: Classic settings parity in the System page - download
// defaults, rules, cookies, push notifications and the retry queue. The
// view model is pure (public/hub/system.js); hub.js wiring is pinned
// statically; the two genuinely new endpoints (push test, retry run-one)
// are exercised over HTTP against a temp-dir server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('child_process');
const os = require('os');
const net = require('net');

const sys = require('../public/hub/system');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const serverJs = read('server.js');
const swJs = read('public/sw.js');

test('download defaults sanitize exactly like Classic', () => {
  assert.deepEqual(sys.sanitizeDefaults(null), sys.DEFAULTS);
  assert.deepEqual(sys.sanitizeDefaults('junk'), sys.DEFAULTS);
  const d = sys.sanitizeDefaults({
    dest: 'server', channel: 'bogus', quality: '720', afmt: 'flac', aq: '999',
    folder: 'my folder/../x', device: 0, web: 1, smartRoute: 'yes', extra: 'drop me',
  });
  assert.equal(d.dest, 'server');
  assert.equal(d.channel, 'main', 'a bogus channel coerces to the default');
  assert.equal(d.quality, '720');
  assert.equal(d.aq, '', 'a bogus bitrate coerces to the default');
  assert.equal(d.folder, 'my folderx');
  assert.equal(d.device, false);
  assert.equal(d.web, true);
  assert.equal(d.smartRoute, true);
  assert.equal('extra' in d, false, 'unknown keys never accumulate');
});

test('the Hub Add destination follows the defaults, except 18+', () => {
  assert.equal(sys.hubDestForDefaults({ dest: '', channel: 'main' }), 'main');
  assert.equal(sys.hubDestForDefaults({ dest: '', channel: '18plus' }), null,
    'an 18+ default is never restored as the Add form choice');
  assert.equal(sys.hubDestForDefaults({ dest: 'server' }), 'server');
  assert.equal(sys.hubDestForDefaults({ dest: 'navidrome' }), 'navidrome');
  assert.equal(sys.hubDestForDefaults({ dest: '', smartRoute: true }), 'smart');
  assert.equal(sys.hubDestForDefaults({ dest: 'audiobooks', smartRoute: true }), 'audiobooks',
    'smart routing only steers the shorts/server destinations');
});

test('rule summaries read like Classic and draft errors are caught', () => {
  assert.equal(
    sys.ruleSummary({ match: { site: 'youtube', minDuration: 60 }, apply: { dest: 'server', quality: '720', web: true } }),
    'site youtube, ≥60s → Server library, 720p, web format');
  assert.equal(sys.ruleSummary({ match: {}, apply: {} }), 'everything → defaults');
  assert.equal(
    sys.ruleSummary({ match: { mediaType: 'video' }, apply: { dest: '', channel: '18plus', aq: '320' } }),
    'video → Shorts, 18+, 320k');
  assert.equal(sys.ruleDraftError({ match: { minDuration: 90, maxDuration: 60 } }),
    'Minimum duration is longer than the maximum.');
  assert.equal(sys.ruleDraftError({ match: { minDuration: 60, maxDuration: 90 } }), null);
  assert.equal(sys.ruleDraftError(null), null);
});

test('cookie rows carry name, status and dates only', () => {
  const rows = sys.cookieRows(
    [
      { name: 'video.example', size: 2048, updatedAt: 1000 },
      { name: 'default', size: 512, updatedAt: 2000 },
      { name: 'old.example', size: 128, updatedAt: 500 },
      { name: 'plain.example', size: 64, updatedAt: 3000 },
    ],
    [
      { name: 'video.example', cookies: 12, expiresAt: 9000, expired: false },
      { name: 'default', cookies: 3, expiresAt: null, expired: false },
      { name: 'old.example', cookies: 1, expiresAt: 4000, expired: true },
    ]);
  assert.deepEqual(rows.map((r) => r.name),
    ['default', 'old.example', 'plain.example', 'video.example']);
  const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(byName['video.example'].status, 'active');
  assert.equal(byName['video.example'].count, 12);
  assert.equal(byName.default.status, 'session');
  assert.equal(byName.default.isDefault, true);
  assert.equal(byName['old.example'].status, 'expired');
  assert.equal(byName['plain.example'].status, 'unknown', 'no health row is unknown, not a guess');
  assert.equal(byName['plain.example'].count, null);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(),
      ['count', 'expired', 'expiresAt', 'isDefault', 'name', 'size', 'status', 'updatedAt'],
      'no field that could carry a cookie value');
  }
  assert.deepEqual(sys.cookieRows(null, null), []);
});

test('push states are honest in blocking order', () => {
  assert.equal(sys.pushState({ supported: false }).code, 'unsupported');
  assert.equal(sys.pushState({ supported: true, configured: false, permission: 'denied' }).code, 'not-configured');
  assert.equal(sys.pushState({ supported: true, configured: true, permission: 'denied', subscribed: true }).code, 'denied');
  assert.equal(sys.pushState({ supported: true, configured: true, permission: 'granted', subscribed: true }).code, 'on');
  assert.equal(sys.pushState({ supported: true, configured: true, permission: 'default', subscribed: false }).code, 'off');
  assert.equal(sys.pushState({ supported: true, configured: null, subscribed: null }).code, 'unknown');
});

test('retry rows label audience like the nav counters, never general', () => {
  const now = 100000;
  const rows = sys.retryRows([
    { id: 'a', title: 'Later clip', channel: 'main', dest: 'server', folder: 'videos', attempts: 2, addedAt: 1, nextAt: now + 60000, lastError: 'HTTP 404\nstack line' },
    { id: 'b', creator: 'Someone', channel: '18plus', dest: 'elite', attempts: 0, nextAt: now - 1 },
    { id: 'c', url: 'https://example.com/v', channel: 'main', dest: 'elite', attempts: 1, nextAt: now + 1000 },
    { id: 'd', title: 'Shelf clip', channel: 'main', dest: 'server', folder: 'adults/x', attempts: 0, nextAt: now + 2000 },
    { title: 'no id, dropped' },
  ], now);
  assert.deepEqual(rows.map((r) => r.id), ['b', 'c', 'd', 'a'], 'soonest first');
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.a.audience, 'unknown', 'a retry entry proves no general audience');
  assert.equal(byId.b.audience, 'adult');
  assert.equal(byId.c.audience, 'adult', 'a shorts import is labelled as the counters label it');
  assert.equal(byId.d.audience, 'adult', 'the adults folder is 18+');
  assert.equal(byId.a.error, 'HTTP 404', 'one error line, no stack');
  assert.equal(byId.b.due, true);
  assert.equal(byId.a.due, false);
  assert.equal(sys.retryRows([{ id: 'x', lastError: 'e'.repeat(500) }], now)[0].error.length, 160);
});

test('hub.js wires every parity tab to the existing endpoints', () => {
  for (const fn of ['systemDownloads', 'systemRules', 'systemCookies', 'systemNotifications', 'systemRetry']) {
    assert.match(hubJs, new RegExp(`function ${fn}\\(`), fn);
    assert.match(hubJs, new RegExp(`: ${fn},`), `${fn} in the tab map`);
  }
  // Defaults: the one browser copy Classic reads, Hub dest follows.
  assert.match(hubJs, /const SETTINGS_KEY = 'grabbit\.settings\.v1';/);
  assert.match(hubJs, /SYS\.sanitizeDefaults\(stored\)/);
  assert.match(hubJs, /SYS\.hubDestForDefaults\(d\)/);
  assert.match(hubJs, /api\('\/api\/folders'\)/);
  // Rules: whole-list save, server error kept with the editor open.
  assert.match(hubJs, /jsonPost\('\/api\/rules', \{ rules: next \}\)/);
  assert.match(hubJs, /api\('\/api\/rules'\)/);
  assert.match(hubJs, /Delete the rule/);
  // Cookies: save/delete on the existing endpoints, destructive confirms,
  // content cleared and never rendered back.
  assert.match(hubJs, /\/api\/cookies\/save\?name=/);
  assert.match(hubJs, /\/api\/cookies\/delete\?name=/);
  assert.match(hubJs, /Replace the stored/);
  assert.match(hubJs, /textInputEl\.value = '';/);
  assert.doesNotMatch(hubJs, /pickedNote\.textContent = .*pickedText/);
  // Push: status, subscribe, unsubscribe, test; SW registered from the tab.
  assert.match(hubJs, /api\('\/api\/push\/key'\)/);
  assert.match(hubJs, /jsonPost\('\/api\/push\/subscribe'/);
  assert.match(hubJs, /jsonPost\('\/api\/push\/unsubscribe'/);
  assert.match(hubJs, /jsonPost\('\/api\/push\/test', \{\}\)/);
  assert.match(hubJs, /navigator\.serviceWorker\.register\('\/sw\.js', \{ updateViaCache: 'none' \}\)/);
  // Retry: list, add, cancel, retry now, sweep.
  assert.match(hubJs, /api\('\/api\/retry'\)/);
  assert.match(hubJs, /\/api\/retry\/add\?channel=/);
  assert.match(hubJs, /\/api\/retry\/remove\?id=/);
  assert.match(hubJs, /\/api\/retry\/run-one\?id=/);
  assert.match(hubJs, /post\('\/api\/retry\/run'\)/);
  assert.match(hubJs, /Cancel the scheduled retry/);
});

test('push payloads and the service worker land in the Hub', () => {
  assert.doesNotMatch(serverJs, /\/classic\/\?tab=queue/);
  assert.match(serverJs, /url: '\/#\/queue'/);
  assert.match(serverJs, /url: '\/#\/system\/notifications'/);
  assert.doesNotMatch(swJs, /\/classic\/\?tab=queue/);
  assert.match(swJs, /function hubUrl\(url\)/);
  assert.match(swJs, /win\.navigate\(url\)/, 'a click navigates the open window, not just focuses it');
  assert.match(swJs, /const CACHE = 'grabbit-v57';/);
});

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

test('push test and retry run-one answer over HTTP, owner only', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-p3b-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'downloaded.json'), '{}');
  fs.writeFileSync(path.join(data, 'history.json'), '[]');
  const retryAt = Date.now() + 3600e3;
  fs.writeFileSync(path.join(data, 'retry-queue.json'), JSON.stringify([{
    id: 'retry-fixture-1', url: 'https://example.com/video', dest: 'server',
    channel: 'main', folder: 'videos', web: false, quality: null,
    creator: null, title: 'Fixture clip', thumbnail: null,
    attempts: 1, addedAt: Date.now() - 60000, nextAt: retryAt, lastError: 'HTTP 404',
  }]));
  // A throwaway VAPID pair and one fake subscription, so the test send has
  // somewhere to be handed to; delivery itself is not asserted.
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  const b64 = (s) => Buffer.from(s, 'base64url');
  const vapidPublic = Buffer.concat([Buffer.from([4]), b64(jwk.x), b64(jwk.y)]).toString('base64url');
  fs.writeFileSync(path.join(data, 'push-subscriptions.json'), JSON.stringify([{
    endpoint: 'https://example.com/push/fixture',
    keys: {
      p256dh: Buffer.concat([Buffer.from([4]), crypto.randomBytes(64)]).toString('base64url'),
      auth: crypto.randomBytes(16).toString('base64url'),
    },
  }]));

  const port = await freePort();
  const proc = spawn(process.execPath, ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      PATH: process.env.PATH, TMPDIR: os.tmpdir(), PORT: String(port), DATA_DIR: data,
      DOWNLOAD_DIR: path.join(root, 'downloads'), GRABBIT_PASSWORD: 'p3b-test-password',
      GRABBIT_VAPID_PUBLIC: vapidPublic, GRABBIT_VAPID_PRIVATE: priv.d,
      FFMPEG_BIN: '/bin/false', FFPROBE_BIN: '/bin/false', YTDLP_BIN: '/bin/false', DUPES_SCAN: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d));
  proc.stderr.on('data', (d) => (logs += d));
  t.after(() => proc.kill());
  for (let i = 0; i < 100 && !logs.includes('grabbit listening'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(logs.includes('grabbit listening'), logs);
  const base = `http://127.0.0.1:${port}`;

  for (const p of ['/api/push/test', '/api/retry/run-one?id=retry-fixture-1']) {
    const unauth = await fetch(`${base}${p}`, { method: 'POST' });
    assert.equal(unauth.status, 401, `${p} is owner only`);
  }

  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: `password=${encodeURIComponent('p3b-test-password')}`,
    redirect: 'manual',
  });
  const cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_auth='));
  assert.ok(cookie, 'login cookie');
  const postJson = async (p) => {
    const r = await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{}',
    });
    return { status: r.status, body: await r.json() };
  };

  const pushTest = await postJson('/api/push/test');
  assert.equal(pushTest.status, 200);
  assert.deepEqual(pushTest.body, { ok: true, subscriptions: 1 });

  const missing = await postJson('/api/retry/run-one?id=nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);

  const before = Date.now();
  const runOne = await postJson('/api/retry/run-one?id=retry-fixture-1');
  assert.equal(runOne.status, 200);
  assert.equal(runOne.body.ok, true);
  // The entry was made due (the sweep then attempts it; whatever the
  // attempt's outcome, it no longer waits for the original time).
  let moved = false;
  for (let i = 0; i < 50 && !moved; i++) {
    const list = JSON.parse(fs.readFileSync(path.join(data, 'retry-queue.json'), 'utf8'));
    const entry = list.find((e) => e.id === 'retry-fixture-1');
    moved = !entry || entry.nextAt < retryAt || entry.attempts > 1;
    if (!moved) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(moved, `retry entry made due after ${Date.now() - before}ms`);
});
