'use strict';
// 3.2.6: capture must render the topmost visible layer, not the page
// behind it, and the shield must not overlap the Now Playing footer.
//
// Hand test behind this (21 Dec 2026): with the full-screen music
// player open, a Grabbit screenshot captured the Music list behind
// the player while the tablet's own screenshot showed the player.
// Root cause: capture() rendered .app/.main, and the player (.np),
// mini-bar, sheets and film/feed viewers are fixed siblings of .app
// on <body>, so none of them were in the rendered node. The shield
// FAB also sat bottom-left over the player's volume slider.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const privacy = require('../public/hub/privacy.js');
const { captureLayerPlan, avoidFabOverlap } = privacy;

// A layer descriptor as captureLayers() builds it in the browser.
const layer = (kind, role, z, extra = {}) => ({
  kind, role, z, visible: true, coversViewport: role === 'base', order: 0, ...extra,
});

test('capture root: Now Playing open captures the player, not the page', () => {
  const plan = captureLayerPlan([
    layer('mini-bar', 'overlay', 60, { order: 1 }),
    layer('player', 'base', 70, { order: 2 }),
  ]);
  assert.equal(plan.base.kind, 'player');
  // The mini-bar is under the player: not composited over it.
  assert.deepEqual(plan.overlays, []);
});

test('capture root: a sheet over the player composites over the player', () => {
  for (const kind of ['audio-sheet']) {
    const plan = captureLayerPlan([
      layer('player', 'base', 70, { order: 1 }),
      layer(kind, 'overlay', 85, { order: 2 }),
    ]);
    assert.equal(plan.base.kind, 'player');
    assert.deepEqual(plan.overlays.map((o) => o.kind), [kind]);
  }
});

test('capture root: sheet over the page, mini-bar over the page', () => {
  const sheet = captureLayerPlan([layer('audio-sheet', 'overlay', 85)]);
  assert.equal(sheet.base, null); // page is the base
  assert.deepEqual(sheet.overlays.map((o) => o.kind), ['audio-sheet']);

  const mini = captureLayerPlan([layer('mini-bar', 'overlay', 60)]);
  assert.equal(mini.base, null);
  assert.deepEqual(mini.overlays.map((o) => o.kind), ['mini-bar']);

  const plain = captureLayerPlan([]);
  assert.equal(plain.base, null);
  assert.deepEqual(plain.overlays, []);
});

test('capture root: film/feed/media viewers and social layers are bases', () => {
  for (const [kind, z] of [['viewer', 40], ['social-viewer', 70], ['social-reels', 68]]) {
    const plan = captureLayerPlan([layer(kind, 'base', z)]);
    assert.equal(plan.base.kind, kind);
  }
  // A TikShortis sheet (z51) over the clip viewer (z40) composites;
  // the mini-bar (z60) floats over the film viewer on screen too.
  const over = captureLayerPlan([
    layer('viewer', 'base', 40, { order: 1 }),
    layer('sheet-scrim', 'overlay', 50, { order: 2 }),
    layer('sheet', 'overlay', 51, { order: 3 }),
    layer('mini-bar', 'overlay', 60, { order: 4 }),
  ]);
  assert.deepEqual(over.overlays.map((o) => o.kind), ['sheet-scrim', 'sheet', 'mini-bar']);
});

test('capture root: non-immersive feed stays in the page, immersive is base', () => {
  const docked = captureLayerPlan([
    layer('feed', 'base', 6, { coversViewport: false }),
    layer('sheet', 'overlay', 51),
  ]);
  assert.equal(docked.base, null);
  assert.deepEqual(docked.overlays.map((o) => o.kind), ['sheet']);

  const immersive = captureLayerPlan([layer('feed', 'base', 40)]);
  assert.equal(immersive.base.kind, 'feed');
});

test('capture root: hidden layers never win; topmost base wins', () => {
  const plan = captureLayerPlan([
    layer('player', 'base', 70, { visible: false }),
    layer('audio-sheet', 'overlay', 85, { visible: false }),
    layer('viewer', 'base', 40, { order: 1 }),
    layer('social-reels', 'base', 68, { order: 2 }),
  ]);
  assert.equal(plan.base.kind, 'social-reels');
  assert.deepEqual(plan.overlays, []);
});

test('layer selectors cover player, sheets, mini-bar and viewers', () => {
  const base = Object.fromEntries(privacy.CAPTURE_BASE_LAYERS.map((l) => [l.kind, l.selector]));
  assert.equal(base.player, '.np');
  assert.equal(base.viewer, '.viewer'); // Adflix film, Adshortis/media feed
  assert.equal(base['social-viewer'], '.sg-viewer');
  assert.equal(base['social-reels'], '.sg-reels');
  assert.equal(base.feed, '.tik-root.is-feed');
  const over = Object.fromEntries(privacy.CAPTURE_OVERLAY_LAYERS.map((l) => [l.kind, l.selector]));
  assert.equal(over['mini-bar'], '.audio-bar');
  assert.equal(over['audio-sheet'], '.audio-sheet-wrap');
  assert.equal(over.sheet, '.tik-sheet');
  assert.equal(over['social-sheet'], '.sg-sheet');
  assert.equal(over['dupes-overlay'], '.dm-overlay');
});

test('capture composites overlays and excludes shield chrome', () => {
  const js = read('public/hub/privacy.js');
  // The old page-only root selection is gone.
  assert.ok(!js.includes("let node = cfg.includeNav ? app"));
  assert.match(js, /const plan = captureLayers\(\);/);
  assert.match(js, /if \(plan\.base\) \{ node = plan\.base\.el; layerBase = true; \}/);
  // Overlays render transparent at the base scale and draw over it.
  assert.match(js, /transparent: true/);
  assert.match(js, /ctx\.drawImage\(over,/);
  // A fixed bottom-anchored overlay clones blank at its viewport
  // offset, so the overlay clone is pinned to the canvas top-left
  // and the composite draw restores its on-screen position.
  assert.match(js, /pinTopLeft: true/);
  assert.match(js, /position: 'absolute', top: '0', left: '0'/);
  // A short page canvas grows to the viewport bottom so the
  // mini-bar/sheet composite has somewhere to land.
  assert.match(js, /const needH = Math\.ceil\(\(window\.scrollY \+ window\.innerHeight - pageY\) \* plan\.scale\);/);
  // A fixed layer renders at exactly its visible box.
  assert.match(js, /exact: \{ width: baseRect\.width, height: baseRect\.height \}/);
  // Shield FAB/panel/pill stay screenshot-hidden and match no layer.
  assert.match(js, /class: 'shotfab', type: 'button', 'data-screenshot-hide': '1'/);
  assert.match(js, /class: 'shotpanel', 'data-screenshot-hide': '1'/);
  assert.match(js, /class: 'privacy-live-pill', type: 'button', 'data-screenshot-hide': '1'/);
  assert.match(js, /node\.closest\('\[data-screenshot-hide="1"\]'\)/);
  // Treatment scopes to <body> so placeholders/blur/scrub reach the
  // player and sheets, not just .app.
  assert.ok(!js.includes("querySelector('.app') || document.body"));
  assert.match(js, /const scopes = roots && roots\.length \? roots : \[document\.body\];/);
  // Live mask covers body-level covers, never the preview chrome.
  const css = read('public/hub/hub.css');
  assert.match(css, /html\.privacy-live-ph body img/);
  assert.match(css, /\[data-screenshot-hide="1"\] img/);
});

test('FAB lift: shield clears the player footer and controls', () => {
  // Landscape tablet: footer (queue/volume/speed) near the bottom,
  // controls row above it. FAB default bottom-left overlaps both.
  const foot = { left: 28, top: 712, right: 1252, bottom: 752 };
  const controls = { left: 28, top: 628, right: 1252, bottom: 702 };
  const lifted = avoidFabOverlap({ x: 14, y: 800 - 84 - 38 }, 1280, 800, [foot, controls]);
  assert.ok(lifted.y + 38 <= controls.top - 8, `lifted to ${lifted.y}`);
  assert.equal(lifted.x, 14);
});

test('FAB lift: no overlap keeps the position; clamp still bounds it', () => {
  const foot = { left: 28, top: 712, right: 1252, bottom: 752 };
  assert.deepEqual(avoidFabOverlap({ x: 14, y: 200 }, 1280, 800, [foot]), { x: 14, y: 200 });
  assert.deepEqual(avoidFabOverlap({ x: 14, y: 700 }, 1280, 800, []), { x: 14, y: 700 });
  // Off-screen saved positions clamp exactly as clampFabPos did.
  assert.deepEqual(avoidFabOverlap({ x: 9999, y: 9999 }, 1280, 800, []),
    privacy.clampFabPos({ x: 9999, y: 9999 }, 1280, 800));
  assert.equal(avoidFabOverlap(null, 1280, 800, [foot]), null);
  // No room above (footer at the top): drop below it instead.
  const top = { left: 0, top: 0, right: 400, bottom: 60 };
  const below = avoidFabOverlap({ x: 14, y: 14 }, 1280, 800, [top]);
  assert.ok(below.y >= top.bottom + 8);
});

test('FAB lift is wired to np-open and never rewrites the saved pos', () => {
  const js = read('public/hub/privacy.js');
  assert.match(js, /document\.body\.classList\.contains\('np-open'\)/);
  assert.match(js, /querySelectorAll\('\.np \.np-foot, \.np \.np-controls, \.np \.np-progress, \.np \.np-actions, \.np \.np-meta'\)/);
  assert.match(js, /avoidFabOverlap\(\{ x: r\.left, y: r\.top \}/);
  // Opening/closing the player re-applies the lift.
  assert.match(js, /new MutationObserver\(\(\) => applyFabPos\(\)\)/);
  const css = read('public/hub/hub.css');
  assert.match(css, /body\.np-open \.shotfab:not\(\.moved\) \{ bottom: calc\(148px/);
  assert.match(css, /body\.np-open \.privacy-live-pill \{ bottom: calc\(148px/);
});

test('version 3.2.12 and service-worker cache v57 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.12');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.12');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.12');
  assert.equal(lock.packages[''].version, '3.2.12');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v57';/);
  assert.match(read('public/sw.js'), /v50: 3\.2\.5 capture topmost layer/);
  assert.match(read('README.md'), /version-3\.2\.12-/);
});
