'use strict';
// Grabbit 3.1.1 U1: one source for the release version label (version.js).
//
// Root cause this guards: the label was copied by hand into the hub shell
// (title, brand, footer), the dashboard lead and the README badge, and the
// copies stayed at 3.0 / v3.0.4 through the 3.1 release while package.json
// said 0.1.0. These tests pin every copy to version.js and check the
// served shell, /api/config and /api/health over HTTP, so a bump that
// misses a copy fails here instead of on the owner's phone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const { VERSION, SERIES_LABEL, VERSION_LABEL } = require('../version');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('version.js is a plain semver label and its series', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(VERSION_LABEL, `v${VERSION}`);
  assert.equal(SERIES_LABEL, `Grabbit ${VERSION.split('.').slice(0, 2).join('.')}`);
});

test('package.json and package-lock.json carry the same version', () => {
  assert.equal(JSON.parse(read('package.json')).version, VERSION);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[''].version, VERSION);
});

test('the README badge carries the same version', () => {
  const readme = read('README.md');
  assert.ok(readme.includes(`badge/version-${VERSION}-`), 'badge url');
  assert.ok(readme.includes(`alt="Version ${VERSION}"`), 'badge alt');
});

test('the hub shell holds placeholders, no hard-coded release', () => {
  const shell = read('public/hub/index.html');
  assert.ok(shell.includes('<title>__GRABBIT_SERIES__</title>'));
  assert.ok(shell.includes('<strong>__GRABBIT_SERIES__</strong>'));
  assert.ok(shell.includes('<span id="version">__GRABBIT_VERSION_LABEL__</span>'));
  assert.doesNotMatch(shell, /Grabbit \d+\.\d+|v\d+\.\d+\.\d+/);
});

test('the dashboard lead reads the stamped meta, not a literal series', () => {
  const hubJs = read('public/hub/hub.js');
  assert.match(hubJs, /meta\[name="grabbit-version"\]/);
  assert.doesNotMatch(hubJs, /'Grabbit \d+\.\d+ - one place/);
});

test('the service worker cache moved with the stamped shell', () => {
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v56';/);
});

// --- Over HTTP: the shell the owner actually opens -------------------------
const FAKE_TOOLS = { YTDLP_BIN: '/bin/false', GALLERY_DL_BIN: '/bin/false', FFMPEG_BIN: '/bin/false', FFPROBE_BIN: '/bin/false', PYTHON_BIN: '/bin/false' };
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('served shell, /api/config and /api/health report the version', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const mk = (n) => { const p = path.join(dir, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const proc = spawn('node', ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH, PORT: String(port), DATA_DIR: mk('data'), DOWNLOAD_DIR: mk('dl'),
      GRABBIT_AUTH_DISABLED: '1', RELEASE_SHA_FILE: path.join(dir, 'missing'),
      TMPDIR: mk('tmp'), HOME: mk('home'), ...FAKE_TOOLS,
    },
    stdio: 'ignore',
  });
  t.after(async () => { if (proc.exitCode === null) { proc.kill(); await once(proc, 'close'); } });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    try { await fetch(base + '/api/health/release'); up = true; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  assert.ok(up, 'server did not start');

  const shell = await (await fetch(base + '/')).text();
  assert.ok(shell.includes(`<title>${SERIES_LABEL}</title>`), 'title');
  assert.ok(shell.includes(`<strong>${SERIES_LABEL}</strong>`), 'brand');
  assert.ok(shell.includes(`<span id="version">${VERSION_LABEL}</span>`), 'footer');
  assert.ok(shell.includes(`<meta name="grabbit-version" content="${VERSION}">`), 'meta');
  assert.ok(!shell.includes('__GRABBIT_'), 'no placeholder left');

  const config = await (await fetch(base + '/api/config')).json();
  assert.equal(config.version, VERSION);

  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(Object.keys(health)[0], 'sha', 'sha stays the first key');
  assert.equal(health.version, VERSION);
});
