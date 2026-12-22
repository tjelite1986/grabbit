'use strict';
// 3.2.4: an old shell must never silently persist after an install, and
// repeated captures must keep every picture distinct.
//
// Hand test behind this: 3.2.3 was live, but the tablet still ran the
// v3.2.2 shell, so its captures repeated one picture on every tile; once
// the shell updated (footer v3.2.3) the same capture was correct. Two
// gaps let that happen: the build check turned itself off when the image
// carried no stamped RELEASE_SHA (build: null), and nothing ever asked
// the browser to look for a new service worker on a long-lived tab.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('version fallback: update check works without a stamped build sha', () => {
  const hub = read('public/hub/hub.js');
  // Page identity: build sha when present, release version always.
  assert.match(hub, /meta\[name="grabbit-version"\]/);
  assert.match(hub, /const PAGE_VERSION =/);
  // Either identity changing counts as an update; neither side missing
  // the sha can silence the check any more.
  assert.match(hub, /function checkBuild\(serverBuild, serverVersion\)/);
  assert.match(hub, /const buildChanged = !!\(PAGE_BUILD && srvBuild && srvBuild !== PAGE_BUILD\);/);
  assert.match(hub, /const versionChanged = !!\(PAGE_VERSION && srvVersion && srvVersion !== PAGE_VERSION\);/);
  assert.match(hub, /if \(!buildChanged && !versionChanged\) return;/);
  // Boot and the periodic/visibility checks pass the version through.
  assert.match(hub, /checkBuild\(state\.config\.build, state\.config\.version\)/);
  assert.match(hub, /checkBuild\(d && d\.build, d && d\.version\)/);
  // The footer is the same single source (server-stamped placeholder).
  assert.ok(read('public/hub/index.html')
    .includes('<span id="version">__GRABBIT_VERSION_LABEL__</span>'));
});

test('service worker: explicit update checks on load, focus, visibility, online', () => {
  const hub = read('public/hub/hub.js');
  assert.match(hub, /register\('\/sw\.js', \{ updateViaCache: 'none' \}\)/);
  assert.match(hub, /function checkForUpdate\(\)/);
  assert.match(hub, /swReg\.update\(\)/);
  assert.match(hub, /document\.addEventListener\('visibilitychange', \(\) => \{\s+if \(document\.visibilityState === 'visible'\) checkForUpdate\(\);/);
  assert.match(hub, /window\.addEventListener\('focus', checkForUpdate\);/);
  assert.match(hub, /window\.addEventListener\('pageshow', checkForUpdate\);/);
  assert.match(hub, /window\.addEventListener\('online', checkForUpdate\);/);
  // Throttled, and the minute tick asks too (long-lived tablet tab).
  assert.match(hub, /now - lastUpdateCheck < 30000/);
  assert.match(hub, /checkForUpdate\(\); \}, 60000\)/);
  // A new worker taking over surfaces the Reload banner; first install
  // claiming the page does not.
  assert.match(hub, /addEventListener\('controllerchange'/);
  assert.match(hub, /const hadController = !!navigator\.serviceWorker\.controller;/);
  assert.match(hub, /if \(hadController\) \{ checkForUpdate\(\); showBuildBanner\(\); \}/);
  assert.match(hub, /reg\.addEventListener\('updatefound'/);
  assert.match(hub, /worker\.state === 'installed' && navigator\.serviceWorker\.controller/);
  assert.match(hub, /reg\.waiting\.postMessage\(\{ type: 'SKIP_WAITING' \}\)/);
  // Boot and push settings share the one registration path.
  assert.match(hub, /registerServiceWorker\(\);/);
  assert.match(hub, /reg = await registerServiceWorker\(\);/);
  assert.ok(!/navigator\.serviceWorker\.register\('\/sw\.js'\)/.test(hub),
    'no bare registration left that skips update discipline');
});

test('service worker itself: skipWaiting, claim, shell revalidation', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /const CACHE = 'grabbit-v57';/);
  assert.match(sw, /v49: 3\.2\.4 SW update reliability/);
  assert.match(sw, /\.then\(\(\) => self\.skipWaiting\(\)\)/);
  assert.match(sw, /\.then\(\(\) => self\.clients\.claim\(\)\)/);
  assert.match(sw, /event\.data\.type === 'SKIP_WAITING'\) self\.skipWaiting\(\)/);
  // Network-first, and shell code never from a stale HTTP-cache copy.
  assert.match(sw, /fetch\(req, shellCode \? \{ cache: 'no-cache' \} : undefined\)/);
  assert.match(sw, /\['script', 'style', 'worker', 'manifest'\]\.includes\(req\.destination\)/);
  // Still never intercepts API/auth (CLAUDE.md rule).
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\) \|\| url\.pathname === '\/login'/);
});

test('classic view: same update discipline', () => {
  const classic = read('public/index.html');
  assert.match(classic, /register\('\/sw\.js', \{ updateViaCache: 'none' \}\)/);
  assert.match(classic, /addEventListener\('controllerchange'/);
  assert.match(classic, /Grabbit was updated - reload to use the new version/);
  assert.match(classic, /window\.addEventListener\('focus', ask\);/);
  assert.match(classic, /document\.visibilityState === 'visible'\) ask\(\)/);
});

// The vendored library's cache key: query stripped unless
// includeQueryParams; cacheBust appends a per-capture timestamp to the
// fetched URL, so the key differs per capture as well as per picture.
function captureKey(url, { includeQueryParams, cacheBust, stamp }) {
  const fetched = cacheBust
    ? url + (url.includes('?') ? '&' : '?') + stamp
    : url;
  return includeQueryParams ? fetched : fetched.replace(/\?.*/, '');
}

test('repeated captures: distinct pictures on capture 1, 2 and 3', () => {
  const covers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) =>
    `/api/thumb?url=${encodeURIComponent(`https://example.invalid/cover-${n}.jpg`)}&v=2&pt=tok${n}`);
  // Simulate the library cache persisting across captures: a key seen in
  // an earlier capture returns that capture's picture.
  const cache = new Map();
  const runCapture = (opts, stamp) => covers.map((u, i) => {
    const key = captureKey(u, { ...opts, stamp });
    if (!cache.has(key)) cache.set(key, i);
    return cache.get(key);
  });
  // The old shell (neither option): first capture fine, later ones repeat.
  cache.clear();
  assert.equal(new Set(runCapture({}, 1)).size, 1,
    'old options collapse even the first parallel capture onto one key');
  // 3.2.4 Hub options: every capture fully distinct, three in a row,
  // and a different page afterwards is distinct too.
  cache.clear();
  const hubOpts = { includeQueryParams: true, cacheBust: true };
  for (const stamp of [1000, 2000, 3000]) {
    assert.equal(new Set(runCapture(hubOpts, stamp)).size, covers.length,
      `capture at ${stamp}`);
  }
  // Both call sites carry both options (Hub studio and Classic).
  assert.match(read('public/hub/privacy.js'),
    /cacheBust: true,[\s\S]*?includeQueryParams: true,/);
  assert.match(read('public/index.html'),
    /const opts = \{\s+cacheBust: true,[\s\S]*?includeQueryParams: true,/);
});

test('version 3.2.12 and service-worker cache v57 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.12');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.12');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.12');
  assert.equal(lock.packages[''].version, '3.2.12');
  assert.match(read('README.md'), /badge\/version-3\.2\.12-/);
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v57';/);
});
