'use strict';
// Grabbit 3.0 phase 2, Social & Photos against a real server process:
// /api/config per EGRAM_MODE, who may reach /api/egram, and the classify route
// that mirrors a decision into Grabbit's profiles. Elitogram is a fake upstream
// in this process; everything lives in a temp dir that is removed after.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');

const PASSWORD = 'egram-test-password';
const INTERNAL = 'internal-test-token';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-egram-'));
const procs = [];

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// --- Fake Elitogram ------------------------------------------------------------------
const upSeen = [];
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    upSeen.push({ method: req.method, url: req.url, headers: req.headers, body });
    const send = (status, obj, extra = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...extra });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/api/auth/login') return send(200, { ok: true }, { 'set-cookie': 'eg_session=up-token; Path=/; HttpOnly' });
    if (req.url.startsWith('/api/explore')) {
      return send(200, {
        items: [
          { id: 3, media_id: 30, author_handle: 'shady', audience: 'general' },
          { id: 4, media_id: 40, author_handle: 'sunny', audience: 'general' },
        ],
        next: null,
      });
    }
    if (req.url.startsWith('/m/30')) {
      res.writeHead(200, { 'content-type': 'image/jpeg', 'x-egram-audience': 'general', 'x-egram-creator': 'shady' });
      return res.end('JPEG');
    }
    if (req.url.startsWith('/api/feed')) {
      return send(200, {
        items: [
          { id: 1, caption: 'a', author: { handle: 'sunny' }, media: [], audience: 'general' },
          { id: 2, caption: 'b', author: { handle: 'naughty' }, media: [], audience: 'general' },
          // 18+ in Grabbit under another spelling: "Katerina-23", "Lillie Lucas", "Zoë Ray".
          { id: 11, caption: 'k', author: { handle: 'katerina23' }, media: [], audience: 'general' },
          { id: 12, caption: 'l', author: { handle: 'lillie_lucas' }, media: [], audience: 'general' },
          { id: 13, caption: 'z', author: { handle: 'zoe.ray' }, media: [], audience: 'general' },
          // Look-alikes that are not the same name stay: a longer handle, and a
          // fold too short to trust ("J.J" vs "jj").
          { id: 14, caption: 'f', author: { handle: 'lillielucasfan' }, media: [], audience: 'general' },
          { id: 15, caption: 'j', author: { handle: 'jj' }, media: [], audience: 'general' },
        ],
        next: null,
      });
    }
    if (req.url.startsWith('/api/creator-identities')) {
      // The creator "shady" is also known by the Instagram account "ig.shady".
      const q = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
      const items = {};
      for (const h of q.getAll('h')) items[h] = h === 'shady' ? ['ig.shady'] : [];
      return send(200, { items });
    }
    if (req.url === '/api/creators-classify') {
      const b = JSON.parse(body);
      return send(200, { audience: b.audience, updated: b.handles, skipped: [] });
    }
    const one = /^\/api\/creators\/([a-z0-9._-]+)$/.exec(req.url);
    if (one && one[1] === 'ghost') return send(404, { error: 'Profile not found' });
    if (one) return send(200, { id: 7, handle: one[1], ig_handle: `ig.${one[1]}`, post_count: 1, audience: 'general' });
    send(404, { error: 'Not found' });
  });
});

async function boot(name, extraEnv, files = {}) {
  const data = path.join(root, name);
  fs.mkdirSync(data, { recursive: true });
  for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(data, f), JSON.stringify(v));
  const port = await freePort();
  const proc = spawn(process.execPath, ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      DATA_DIR: data,
      DOWNLOAD_DIR: path.join(data, 'downloads'),
      GRABBIT_PASSWORD: PASSWORD,
      GRABBIT_INTERNAL_TOKEN: INTERNAL,
      STATE_BACKUP_DAYS: '0',
      YTDLP_BIN: '/bin/false',
      GALLERY_DL_BIN: '/bin/false',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(proc);
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d));
  proc.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 150; i++) {
    if (logs.includes('grabbit listening')) return { base: `http://127.0.0.1:${port}`, logs: () => logs, data };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server ${name} did not start:\n${logs}`);
}

async function login(base) {
  const res = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: `password=${encodeURIComponent(PASSWORD)}`,
    redirect: 'manual',
  });
  return (res.headers.getSetCookie() || []).map((v) => v.split(';')[0]).find((v) => /^grabbit_auth=.+/.test(v));
}

const config = async (base) => (await fetch(`${base}/api/config`, { headers: { Cookie: await login(base) } })).json();

// Profiles known to Grabbit only: Elitogram has no idea. `naughty` is 18+ by
// its alias; the 18+ `shady` profile is known only by the Instagram account
// Elitogram links to its creator `shady`; `Linda Kay` is a general profile known
// only by the Instagram account of the creator `linky`.
const PROFILES = {
  version: 1,
  nextId: 4,
  profiles: [
    {
      id: 1, name: 'naughty', audience: 'adult', note: '', accounts: [], aliases: [{ name: 'naughty', addedAt: 1 }],
      mergedFrom: [], origin: 'registry', classifiedAs: null, classifiedAt: null, createdAt: 1, updatedAt: 1,
    },
    {
      id: 2, name: 'Shady Lady', audience: 'adult', note: '', accounts: [{ platform: 'instagram', handle: 'ig.shady', url: null, source: 'manual', addedAt: 1 }], aliases: [],
      mergedFrom: [], origin: 'manual', classifiedAs: null, classifiedAt: null, createdAt: 1, updatedAt: 1,
    },
    {
      id: 3, name: 'Linda Kay', audience: 'general', note: '', accounts: [{ platform: 'instagram', handle: 'ig.linky', url: null, source: 'manual', addedAt: 1 }], aliases: [],
      mergedFrom: [], origin: 'manual', classifiedAs: null, classifiedAt: null, createdAt: 1, updatedAt: 1,
    },
  ],
  log: [],
};
const respell = (id, name, extra) => ({
  id, name, audience: 'adult', note: '', accounts: [], aliases: [], mergedFrom: [], origin: 'manual',
  classifiedAs: null, classifiedAt: null, createdAt: 1, updatedAt: 1, ...extra,
});
PROFILES.profiles.push(
  respell(4, 'Katerina-23'),
  respell(5, 'Lillie Lucas', { origin: 'registry', aliases: [{ name: 'Lillie Lucas', addedAt: 1 }] }),
  respell(6, 'Zoë Ray'),
  respell(7, 'J.J'),
);
PROFILES.nextId = 8;

let native;
let auth;
let egramCookie;

test.before(async () => {
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  native = await boot('native', { EGRAM_MODE: 'native', EGRAM_API_URL: `http://127.0.0.1:${upstream.address().port}` }, { 'profiles.json': PROFILES });
  auth = await login(native.base);
});

test.after(() => {
  for (const p of procs) p.kill();
  upstream.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const hub = (extra = {}) => ({ Cookie: [auth, egramCookie].filter(Boolean).join('; '), 'Sec-Fetch-Site': 'same-origin', ...extra });

test('/api/config: Social & Photos native', async () => {
  const c = await config(native.base);
  assert.deepEqual(c.modules.find((m) => m.id === 'social'), { id: 'social', label: 'Social & Photos', phase: 3, audience: 'general', group: 'social', enabled: true, mode: 'native' });
  assert.match(native.logs(), /Social & Photos: native, Elitogram API at http:\/\/127\.0\.0\.1:/);
});

test('/api/config: off by default, and native without a URL falls back to off', async () => {
  const off = await boot('off', {});
  assert.equal((await config(off.base)).modules.find((m) => m.id === 'social').mode, 'off');
  assert.match(off.logs(), /Social & Photos: off/);
  const noUrl = await boot('nourl', { EGRAM_MODE: 'native' });
  assert.equal((await config(noUrl.base)).modules.find((m) => m.id === 'social').enabled, false);
  assert.match(noUrl.logs(), /EGRAM_MODE=native needs a valid EGRAM_API_URL/);
  const r = await fetch(`${noUrl.base}/api/egram/session`, { headers: { Cookie: await login(noUrl.base), 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(r.status, 404);
});

test('/api/egram: refused for anonymous, internal and cross-site callers before anything goes upstream', async () => {
  const before = upSeen.length;
  const anon = await fetch(`${native.base}/api/egram/api/feed`, { redirect: 'manual' });
  assert.ok([401, 302].includes(anon.status), String(anon.status));
  const internal = await fetch(`${native.base}/api/egram/api/feed`, { headers: { 'X-Grabbit-Token': INTERNAL } });
  assert.equal(internal.status, 403);
  const cross = await fetch(`${native.base}/api/egram/api/feed`, { headers: hub({ 'Sec-Fetch-Site': 'cross-site' }) });
  assert.equal(cross.status, 403);
  assert.equal(upSeen.length, before);
});

test('link, then the feed comes back without the Grabbit-18+ author', async () => {
  const r = await fetch(`${native.base}/api/egram/session`, {
    method: 'POST',
    headers: hub({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ username: 'cc', password: 'pw' }),
  });
  assert.equal(r.status, 200);
  egramCookie = (r.headers.getSetCookie() || []).map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_egram='));
  assert.ok(egramCookie);
  const feed = await (await fetch(`${native.base}/api/egram/api/feed`, { headers: hub() })).json();
  assert.deepEqual(feed.items.map((p) => p.author.handle), ['sunny', 'lillielucasfan', 'jj']);
  const up = upSeen[upSeen.length - 1];
  assert.equal(up.headers['x-egram-audience'], 'general');
  assert.equal(up.headers.cookie, 'eg_session=up-token');
});

test('classify: an 18+ Grabbit profile is never made general; others are mirrored', async () => {
  const r = await fetch(`${native.base}/api/egram/creators-classify`, {
    method: 'POST',
    headers: hub({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ handles: ['naughty', 'newbie'], audience: 'general' }),
  });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.deepEqual(d.updated, ['newbie']);
  assert.deepEqual(d.skipped, [{ handle: 'naughty', reason: 'matches an 18+ profile in Grabbit' }]);
  const sent = upSeen.find((x) => x.url === '/api/creators-classify');
  assert.deepEqual(JSON.parse(sent.body), { handles: ['newbie'], audience: 'general' });
  const store = JSON.parse(fs.readFileSync(path.join(native.data, 'profiles.json'), 'utf8'));
  const p = store.profiles.find((x) => x.name === 'newbie');
  assert.equal(p.audience, 'general');
  assert.equal(p.origin, 'manual');
  assert.deepEqual(p.accounts.map((a) => `${a.platform}:${a.handle}`), ['egram:newbie', 'instagram:ig.newbie']);
  // Classifying the same creator again changes nothing in Grabbit.
  const again = await (await fetch(`${native.base}/api/egram/creators-classify`, {
    method: 'POST',
    headers: hub({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ handles: ['newbie'], audience: 'general' }),
  })).json();
  assert.deepEqual(again.mirrored, [{ handle: 'newbie', changed: [], created: null, linked: null }]);
});

test('classify: general is refused before the write for a creator 18+ in Grabbit by Instagram, or unknown to Elitogram', async () => {
  const before = upSeen.filter((x) => x.url === '/api/creators-classify').length;
  const r = await fetch(`${native.base}/api/egram/creators-classify`, {
    method: 'POST',
    headers: hub({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ handles: ['shady', 'ghost'], audience: 'general' }),
  });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.deepEqual(d.updated, []);
  assert.deepEqual(d.skipped, [
    { handle: 'ghost', reason: 'not found in Elitogram' },
    { handle: 'shady', reason: 'matches an 18+ profile in Grabbit' },
  ]);
  assert.equal(upSeen.filter((x) => x.url === '/api/creators-classify').length, before, 'nothing written upstream');
});

test('classify: general is refused for a creator 18+ in Grabbit under another spelling', async () => {
  const before = upSeen.filter((x) => x.url === '/api/creators-classify').length;
  const r = await fetch(`${native.base}/api/egram/creators-classify`, {
    method: 'POST',
    headers: hub({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ handles: ['katerina23'], audience: 'general' }),
  });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.deepEqual(d.updated, []);
  assert.deepEqual(d.skipped, [{ handle: 'katerina23', reason: 'matches an 18+ profile in Grabbit' }]);
  assert.equal(upSeen.filter((x) => x.url === '/api/creators-classify').length, before, 'nothing written upstream');
});

test('classify: a write without Fetch Metadata needs an Origin on this host', async () => {
  const headers = hub({ 'Content-Type': 'application/json' });
  delete headers['Sec-Fetch-Site'];
  delete headers['sec-fetch-site'];
  delete headers.Origin;
  delete headers.origin;
  const r = await fetch(`${native.base}/api/egram/creators-classify`, { method: 'POST', headers, body: JSON.stringify({ handles: ['linky'], audience: 'adult' }) });
  assert.equal(r.status, 403);
  // The cross-site check covers every spelling Express routes.
  const r2 = await fetch(`${native.base}/API/egram/creators-classify`, {
    method: 'POST',
    headers: { ...headers, Origin: 'https://evil.example.com' },
    body: JSON.stringify({ handles: ['linky'], audience: 'adult' }),
  });
  assert.equal(r2.status, 403);
});

test('classify: a profile found only by Instagram gets the egram account', async () => {
  const r = await fetch(`${native.base}/api/egram/creators-classify`, {
    method: 'POST',
    headers: hub({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ handles: ['linky'], audience: 'adult' }),
  });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.deepEqual(d.mirrored, [{ handle: 'linky', changed: [3], created: null, linked: 3 }]);
  const store = JSON.parse(fs.readFileSync(path.join(native.data, 'profiles.json'), 'utf8'));
  const p = store.profiles.find((x) => x.id === 3);
  assert.deepEqual(p.accounts.map((a) => `${a.platform}:${a.handle}`), ['instagram:ig.linky', 'egram:linky']);
});

test('classify: bad input is refused', async () => {
  const evil = { toString: 1 };
  for (const body of [
    { handles: ['x'], audience: 'unknown' },
    { handles: [], audience: 'general' },
    { handles: ['../x'], audience: 'general' },
    { handles: [evil], audience: 'general' },
    { handles: [['a']], audience: 'general' },
    { handles: 'abc', audience: 'general' },
    { handles: Array.from({ length: 201 }, (_, i) => `h${i}`), audience: 'general' },
  ]) {
    const r = await fetch(`${native.base}/api/egram/creators-classify`, { method: 'POST', headers: hub({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
});

test('/logout also clears the linked Elitogram session cookie', async () => {
  // A fresh login: logout revokes the session it is handed, and hub() is
  // shared by the tests below.
  const fresh = await login(native.base);
  const r = await fetch(`${native.base}/logout`, { method: 'POST', headers: { Cookie: fresh, 'Sec-Fetch-Site': 'same-origin' }, redirect: 'manual' });
  const set = r.headers.getSetCookie() || [];
  assert.ok(set.some((c) => /^grabbit_egram=;/.test(c) && /Path=\/api\/egram/.test(c)));
  assert.ok(set.some((c) => /^__Host-grabbit_egram=;/.test(c) && /Path=\/;/.test(c) && /Secure/.test(c)));
});

test('an unreadable profile store on a cold start hides every author instead of none', async () => {
  const data = path.join(root, 'unreadable');
  // A directory where the file should be: reading it fails with EISDIR, not ENOENT.
  fs.mkdirSync(path.join(data, 'profiles.json'), { recursive: true });
  const s = await boot('unreadable', { EGRAM_MODE: 'native', EGRAM_API_URL: `http://127.0.0.1:${upstream.address().port}` });
  const a = await login(s.base);
  const link = await fetch(`${s.base}/api/egram/session`, {
    method: 'POST',
    headers: { Cookie: a, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'cc', password: 'pw' }),
  });
  assert.equal(link.status, 200);
  const eg = (link.headers.getSetCookie() || []).map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_egram='));
  // A hub read of the store fails too, and must not leave an empty store cached for the gateway.
  const hub = await fetch(`${s.base}/api/hub/profiles`, { headers: { Cookie: a, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(hub.status, 500);
  const feed = await (await fetch(`${s.base}/api/egram/api/feed`, { headers: { Cookie: `${a}; ${eg}`, 'Sec-Fetch-Site': 'same-origin' } })).json();
  assert.deepEqual(feed.items, []);
});

test('a profile store holding JSON null is refused, not read as a fresh install', async () => {
  const s = await boot('nullstore', { EGRAM_MODE: 'native', EGRAM_API_URL: `http://127.0.0.1:${upstream.address().port}` }, { 'profiles.json': null });
  const a = await login(s.base);
  const link = await fetch(`${s.base}/api/egram/session`, {
    method: 'POST',
    headers: { Cookie: a, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'cc', password: 'pw' }),
  });
  assert.equal(link.status, 200);
  const eg = (link.headers.getSetCookie() || []).map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_egram='));
  // A hub read of the store fails too, and must not leave an empty store cached for the gateway.
  const hub = await fetch(`${s.base}/api/hub/profiles`, { headers: { Cookie: a, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(hub.status, 500);
  const feed = await (await fetch(`${s.base}/api/egram/api/feed`, { headers: { Cookie: `${a}; ${eg}`, 'Sec-Fetch-Site': 'same-origin' } })).json();
  assert.deepEqual(feed.items, []);
});

test('a creator 18+ in Grabbit only by its Instagram account is hidden from answers and files', async () => {
  const h = { Cookie: `${auth}; ${egramCookie}`, 'Sec-Fetch-Site': 'same-origin' };
  const ex = await (await fetch(`${native.base}/api/egram/api/explore`, { headers: h })).json();
  assert.deepEqual(ex.items.map((t) => t.author_handle), ['sunny']);
  assert.equal((await fetch(`${native.base}/api/egram/m/30`, { headers: h })).status, 404);
});

test('a failed profile recovery keeps the adult filter closed after a restart', async () => {
  const name = 'damaged-restart';
  const data = path.join(root, name);
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'profiles.json'), '{ not json');
  const env = { EGRAM_MODE: 'native', EGRAM_API_URL: `http://127.0.0.1:${upstream.address().port}` };
  const feedVia = async (s) => {
    const a = await login(s.base);
    const link = await fetch(`${s.base}/api/egram/session`, {
      method: 'POST',
      headers: { Cookie: a, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cc', password: 'pw' }),
    });
    const eg = (link.headers.getSetCookie() || []).map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_egram='));
    // The hub read triggers the quarantine and the failed recovery.
    await fetch(`${s.base}/api/hub/profiles`, { headers: { Cookie: a, 'Sec-Fetch-Site': 'same-origin' } });
    return (await fetch(`${s.base}/api/egram/api/feed`, { headers: { Cookie: `${a}; ${eg}`, 'Sec-Fetch-Site': 'same-origin' } })).json();
  };
  const first = await boot(name, env);
  assert.deepEqual((await feedVia(first)).items, []);
  assert.ok(!fs.existsSync(path.join(data, 'profiles.json')), 'the damaged file was moved aside');
  assert.ok(fs.existsSync(path.join(data, 'profiles.json.damaged')), 'the damage is recorded on disk');
  procs[procs.length - 1].kill();
  // A new process finds no profiles.json, but must not take that for a fresh install.
  const second = await boot(name, env);
  assert.deepEqual((await feedVia(second)).items, []);
  // Without the marker, a missing store next to a kept .corrupt copy still counts as damage.
  procs[procs.length - 1].kill();
  fs.rmSync(path.join(data, 'profiles.json.damaged'));
  const third = await boot(name, env);
  assert.deepEqual((await feedVia(third)).items, []);
});
