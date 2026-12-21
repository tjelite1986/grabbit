'use strict';
// 3.1.6 Privacy studio: settings/presets, capture geometry (the full-page
// fix), region normalization, filename, auto-blur classification, wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../public/hub/privacy.js');

test('settings migrate v1 choices and clamp new fields', () => {
  const s = P.settings(null, { blurMedia: false, fullPage: true, fabHidden: true, tapScope: 'element', includeNav: false });
  assert.equal(s.blurMedia, false);
  assert.equal(s.mode, 'full');
  assert.equal(s.fabHidden, true);
  assert.equal(s.tapScope, 'element');
  assert.equal(s.includeNav, false);
  const t = P.settings({ preset: 'safe', blurStrength: 99, scale: 3, format: 'gif', mode: 'bogus', fabPos: { x: -5, y: 10 } }, null);
  assert.equal(t.preset, 'safe');
  assert.equal(t.blurStrength, 24);
  assert.equal(t.scale, 2);
  assert.equal(t.format, 'png');
  assert.equal(t.mode, 'visible');
  assert.deepEqual(t.fabPos, { x: 0, y: 10 });
});

test('presets set blur groups, custom keeps them', () => {
  const base = P.settings(null, null);
  const safe = P.applyPreset(base, 'safe');
  assert.deepEqual([safe.blurMedia, safe.blurNames, safe.blurCounts], [true, true, true]);
  const names = P.applyPreset(base, 'names');
  assert.deepEqual([names.blurMedia, names.blurNames, names.blurCounts], [false, true, false]);
  const custom = P.applyPreset(safe, 'custom');
  assert.deepEqual([custom.blurMedia, custom.blurNames, custom.blurCounts], [true, true, true]);
  assert.equal(P.applyPreset(base, 'nope'), base);
});

test('full-page plan uses natural height and caps canvas limits', () => {
  const plan = P.capturePlan(1200, 4000, 2);
  assert.deepEqual([plan.canvasWidth, plan.canvasHeight, plan.note], [2400, 8000, '']);
  const long = P.capturePlan(400, 20000, 2);
  assert.ok(long.canvasHeight <= 16384);
  assert.match(long.note, /reduced/);
  const one = P.capturePlan(800, 600, 1);
  assert.equal(one.scale, 1);
});

test('region normalization handles any drag direction and clamps', () => {
  assert.deepEqual(P.normalizeRegion(50, 80, 10, 20), { x: 10, y: 20, width: 40, height: 60 });
  assert.deepEqual(P.normalizeRegion(-10, 5, 500, 50, { width: 200, height: 100 }),
    { x: 0, y: 5, width: 200, height: 45 });
});

test('crop rect maps viewport to canvas pixels', () => {
  assert.deepEqual(P.cropRect({ x: 0, y: 900, width: 400, height: 800 }, { x: 0, y: 0 }, 2),
    { x: 0, y: 1800, width: 800, height: 1600 });
  assert.deepEqual(P.cropRect({ x: 264, y: 100, width: 800, height: 600 }, { x: 264, y: 0 }, 1),
    { x: 0, y: 100, width: 800, height: 600 });
});

test('filename carries route and date', () => {
  const d = new Date(2026, 11, 21, 10, 55);
  assert.equal(P.filename('profiles', 'png', d), 'grabbit-profiles-20261221-1055.png');
  assert.equal(P.filename('Adflix 18+', 'jpeg', d), 'grabbit-adflix-18--20261221-1055.jpg');
  assert.equal(P.filename('', 'png', d), 'grabbit-dashboard-20261221-1055.png');
});

test('auto-blur classification: names, handles, counts', () => {
  assert.equal(P.classify('creator-name', ''), 'name');
  assert.equal(P.classify('tile cap', ''), 'name');
  assert.equal(P.classify('badge', ''), 'count');
  assert.equal(P.classify('', '@somehandle'), 'name');
  assert.equal(P.classify('', '1,766 clips'), 'count');
  assert.equal(P.classify('', '3,388 files'), 'count');
  assert.equal(P.classify('nav', 'Dashboard'), null);
});

test('studio wiring: module loaded, capture modes, no body-clone full page', () => {
  const hub = fs.readFileSync(path.join(__dirname, '..', 'public/hub/hub.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public/hub/index.html'), 'utf8');
  const privacy = fs.readFileSync(path.join(__dirname, '..', 'public/hub/privacy.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/hub/hub.css'), 'utf8');
  assert.match(html, /\/hub\/privacy\.js/);
  assert.match(hub, /GrabbitPrivacy\.init/);
  assert.doesNotMatch(privacy, /toPng\(document\.body/);
  assert.match(privacy, /capture-expand/);
  assert.match(css, /body\.capture-expand \.side \{ position: static/);
  for (const mode of ['visible', 'full', 'region', 'element']) assert.ok(privacy.includes(`'${mode}'`), mode);
  assert.match(privacy, /navigator\.share/);
  assert.match(privacy, /ClipboardItem/);
  assert.match(privacy, /imagePlaceholder/);
});

test("phone full page: off-canvas drawer leaves no black spacer row", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "public/hub/hub.css"), "utf8");
  // The drawer is fixed + translated -102% at phone width; capture-expand
  // must remove it from the layout, not merely un-sticky it into a tall
  // invisible grid row above the content.
  assert.match(css, /@media \(max-width: 900px\) \{\s*body\.capture-expand \.side, body\.capture-expand \.scrim \{ display: none !important; \}/);
  assert.match(css, /\.side \{ position: fixed;[^}]*transform: translateX\(-102%\);/);
});
