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
  assert.deepEqual([safe.blurMedia, safe.blurNames, safe.blurCounts], [false, true, true]); // placeholders replace blur in Safe share
  const names = P.applyPreset(base, 'names');
  assert.deepEqual([names.blurMedia, names.blurNames, names.blurCounts], [false, true, false]);
  const custom = P.applyPreset(safe, 'custom');
  assert.deepEqual([custom.blurMedia, custom.blurNames, custom.blurCounts], [false, true, true]);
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
  assert.match(css, /@media \(max-width: 1100px\) \{\s*body\.capture-expand \.side, body\.capture-expand \.scrim \{ display: none !important; \}/);
  assert.match(css, /\.side \{ position: fixed;[^}]*transform: translateX\(-102%\);/);
});

test('placeholder classification per media type', () => {
  assert.equal(P.mediaKind('IMG', 'avatar', 'creator-card'), 'avatar');
  assert.equal(P.mediaKind('IMG', 'cover', 'audio-grid book-card'), 'book');
  assert.equal(P.mediaKind('IMG', 'cover', 'album-tile music'), 'music');
  assert.equal(P.mediaKind('IMG', 'poster', 'film-grid adflix'), 'film');
  assert.equal(P.mediaKind('VIDEO', '', ''), 'video');
  assert.equal(P.mediaKind('IMG', 'thumb', 'tile'), 'image');
  assert.equal(P.placeholderLabel('video', '0:32'), 'Video 0:32');
  assert.equal(P.placeholderLabel('music', null), 'Song');
});

test('feed limiting math and collapse count', () => {
  assert.deepEqual(P.limitPlan(40, 12, 0, 4), { shown: 12, hidden: 28 });
  assert.deepEqual(P.limitPlan(40, 0, 3, 4), { shown: 12, hidden: 28 });
  assert.deepEqual(P.limitPlan(40, 24, 2, 4), { shown: 8, hidden: 32 });
  assert.deepEqual(P.limitPlan(5, 12, 0, 2), { shown: 5, hidden: 0 });
  assert.deepEqual(P.limitPlan(40, 0, 0, 4), { shown: 40, hidden: 0 });
});

test('safe share preset: placeholders, names, badges, scrub, feed limit', () => {
  const safe = P.applyPreset(P.settings(null, null), 'safe');
  assert.deepEqual([safe.placeholder, safe.blurNames, safe.hideBadges, safe.scrubIds, safe.feedLimit],
    [true, true, true, true, 12]);
  const s = P.settings({ phTypes: { video: false }, phStyle: 'bogus', feedLimit: 7, maxHeight: 2000 }, null);
  assert.equal(s.phTypes.video, false);
  assert.equal(s.phTypes.image, true);
  assert.equal(s.phStyle, 'icon');
  assert.equal(s.feedLimit, 0);
  assert.equal(s.maxHeight, 2000);
});

test('scrub removes raw ids, handles and urls', () => {
  assert.equal(P.scrubText('Hey!! 1156815313912345 @somehandle https://x.y/z'), 'Hey!! @\u2022\u2022\u2022');
  assert.equal(P.scrubText('Normal title 2026'), 'Normal title 2026');
});

test('placeholder + limiting wiring in studio and css', () => {
  const privacy = fs.readFileSync(path.join(__dirname, '..', 'public/hub/privacy.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/hub/hub.css'), 'utf8');
  assert.match(privacy, /applyPlaceholders/);
  assert.match(privacy, /limitFeeds/);
  assert.match(privacy, /data-privacy-more/);
  assert.match(privacy, /Grabbit example/);
  assert.match(css, /\.privacy-placeholder/);
  assert.match(css, /\.privacy-more/);
});
