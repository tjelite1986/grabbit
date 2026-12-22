'use strict';
// 3.2.2: screenshot-icon restore. Root causes pinned here: (1) hiding the
// floating shield force-closed its own panel, so the only "Floating
// button" toggle was unreachable - even the sidebar Privacy button opened
// and instantly closed it; (2) a saved FAB position was never re-clamped
// on load/resize, so a spot from a larger/rotated screen stranded the
// icon off-screen; (3) fab/panel/pill z-index 55/56/57 sat under the
// audio mini-bar (60) and Now Playing (70). Synthetic fixtures only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../public/hub/privacy.js');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const privacy = read('public/hub/privacy.js');
const hubJs = read('public/hub/hub.js');
const hubCss = read('public/hub/hub.css');
const audioCss = read('public/hub/audio.css');

test('clampFabPos: on-screen position is kept, margin respected', () => {
  assert.deepEqual(P.clampFabPos({ x: 100, y: 200 }, 390, 844), { x: 100, y: 200 });
  assert.deepEqual(P.clampFabPos({ x: 8, y: 8 }, 390, 844), { x: 8, y: 8 });
});

test('clampFabPos: off-screen right/bottom (bigger screen) pulls back in', () => {
  // Saved on a desktop, reopened on a 390x844 phone: 390-38-8, 844-38-8.
  assert.deepEqual(P.clampFabPos({ x: 1800, y: 1000 }, 390, 844), { x: 344, y: 798 });
  assert.deepEqual(P.clampFabPos({ x: 389, y: 843 }, 390, 844), { x: 344, y: 798 });
});

test('clampFabPos: negative and null/invalid positions', () => {
  assert.deepEqual(P.clampFabPos({ x: -50, y: -1 }, 390, 844), { x: 8, y: 8 });
  assert.equal(P.clampFabPos(null, 390, 844), null);
  assert.equal(P.clampFabPos(undefined, 390, 844), null);
  assert.equal(P.clampFabPos({ x: NaN, y: 10 }, 390, 844), null);
  assert.equal(P.clampFabPos({ x: 10 }, 390, 844), null);
});

test('clampFabPos: small viewport never goes negative; custom size/margin', () => {
  assert.deepEqual(P.clampFabPos({ x: 100, y: 100 }, 40, 40), { x: 0, y: 0 });
  assert.deepEqual(P.clampFabPos({ x: 100, y: 100 }, 100, 100, 38, 8), { x: 54, y: 54 });
  assert.deepEqual(P.clampFabPos({ x: 0, y: 0 }, 390, 844, 38, 0), { x: 0, y: 0 });
});

test('settings: floating button shown by default; legacy hidden is respected', () => {
  assert.equal(P.settings(null, null).fabHidden, false);
  assert.equal(P.settings({}, {}).fabHidden, false);
  // A stored/legacy hidden choice still applies - 3.2.2 adds the restore
  // path instead of silently overriding the owner's setting.
  assert.equal(P.settings({ fabHidden: true }, null).fabHidden, true);
  assert.equal(P.settings(null, { fabHidden: true }).fabHidden, true);
  assert.equal(P.settings({ fabHidden: false }, { fabHidden: true }).fabHidden, false);
});

test('restore API exists and is guarded before init', () => {
  for (const name of ['openPanel', 'setFabHidden', 'resetFabPos', 'fabHidden', 'clampFabPos']) {
    assert.equal(typeof P[name], 'function', name);
  }
  // Node require: init never ran, stubs must not throw.
  assert.equal(P.openPanel(), false);
  assert.equal(P.setFabHidden(true), false);
  assert.equal(P.resetFabPos(), false);
  assert.equal(P.fabHidden(), false);
});

test('panel is never force-closed when the button is hidden', () => {
  assert.doesNotMatch(privacy, /if \(cfg\.fabHidden && !live\) panel\.hidden = true;/);
  assert.match(privacy, /fab\.hidden = cfg\.fabHidden && !live;/);
  // Restore note inside the panel + toast naming the way back.
  assert.match(privacy, /fabNote\.hidden = !cfg\.fabHidden;/);
  assert.match(privacy, /System > Privacy & screenshot, or menu Privacy/);
  assert.match(privacy, /Alt\+Shift\+P/);
});

test('position is clamped on init, resize and rotation; reset clears it', () => {
  assert.match(privacy, /clampFabPos\(cfg\.fabPos, window\.innerWidth, window\.innerHeight\)/);
  assert.match(privacy, /window\.addEventListener\('resize', applyFabPos\)/);
  assert.match(privacy, /window\.addEventListener\('orientationchange', applyFabPos\)/);
  assert.match(privacy, /api\.resetFabPos = \(\) => \{\s*\n\s*cfg\.fabPos = null;/);
  assert.match(privacy, /api\.openPanel = \(\) => \{ panel\.hidden = false;/);
  assert.match(privacy, /api\.setFabHidden = \(hidden\) => \{/);
  assert.match(privacy, /api\.fabHidden = \(\) => !!cfg\.fabHidden;/);
  // Sidebar Privacy button goes through the same open path.
  assert.match(privacy, /sideBtn\.addEventListener\('click', \(\) => api\.openPanel\(\)\)/);
  assert.match(read('public/hub/index.html'), /id="privacyOpen"/);
});

test('System card offers show/hide, open panel and reset via the API', () => {
  assert.match(hubJs, /function privacyCard\(\)/);
  assert.match(hubJs, /card\('Privacy & screenshot', 'shield', null,/);
  assert.match(hubJs, /'Show screenshot button' : 'Hide screenshot button'/);
  assert.match(hubJs, /'Open privacy panel'/);
  assert.match(hubJs, /'Reset icon position'/);
  assert.match(hubJs, /window\.GrabbitPrivacy/);
  assert.match(hubJs, /api\.setFabHidden\(!api\.fabHidden\(\)\)/);
  assert.match(hubJs, /api\.openPanel\(\)/);
  assert.match(hubJs, /api\.resetFabPos\(\)/);
  // Wired into the System overview, not just defined.
  const overview = hubJs.slice(hubJs.indexOf('function systemOverview()'));
  assert.match(overview.slice(0, 1200), /privacyCard\(\),/);
});

function zIndex(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`${escaped}\\s*\\{[^}]*z-index:\\s*(\\d+)`));
  assert.ok(m, `${selector} z-index`);
  return Number(m[1]);
}

test('z-index: fab/panel/pill above mini-bar and Now Playing, below sheets/pick/preview', () => {
  const fab = zIndex(hubCss, '.shotfab');
  const panel = zIndex(hubCss, '.shotpanel');
  const pill = zIndex(hubCss, '.privacy-live-pill');
  const bar = zIndex(audioCss, '.audio-bar');
  const np = zIndex(audioCss, '.np');
  const sheet = zIndex(audioCss, '.audio-sheet-wrap');
  const pick = zIndex(hubCss, '.shotpick');
  const prev = zIndex(hubCss, '.shotprev');
  assert.deepEqual([fab, panel, pill], [75, 76, 77]);
  assert.ok(fab > np && np > bar, `fab ${fab} > np ${np} > bar ${bar}`);
  assert.ok(pill < sheet && sheet < pick && pick < prev, 'below sheets/pick/preview');
});

test('unmoved shield and panel lift above the audio mini-bar', () => {
  assert.match(hubCss, /body\.has-audio-bar \.shotfab:not\(\.moved\) \{ bottom: calc\(84px \+ env\(safe-area-inset-bottom\)\); \}/);
  assert.match(hubCss, /body\.has-audio-bar \.shotpanel \{ bottom: calc\(130px \+ env\(safe-area-inset-bottom\)\); \}/);
  assert.match(privacy, /fab\.classList\.add\('moved'\)/);
  assert.match(privacy, /fab\.classList\.remove\('moved'\)/);
});

test('fab, panel and pill stay excluded from captures', () => {
  assert.match(privacy, /class: 'shotfab', type: 'button', 'data-screenshot-hide': '1'/);
  assert.match(privacy, /class: 'shotpanel', 'data-screenshot-hide': '1'/);
  assert.match(privacy, /class: 'privacy-live-pill', type: 'button', 'data-screenshot-hide': '1'/);
  // The capture filter honours the marker.
  assert.match(privacy, /filter: \(n\) => !\(n\.dataset && n\.dataset\.screenshotHide === '1'\)/);
});

test('version 3.2.12 and service-worker cache v57 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.12');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.12');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.12');
  assert.equal(lock.packages[''].version, '3.2.12');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v57';/);
  assert.match(read('public/sw.js'), /v47: 3\.2\.2 screenshot-icon restore/);
  assert.match(read('README.md'), /badge\/version-3\.2\.12-/);
});
