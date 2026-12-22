'use strict';
// Adflix library scale fix (3.2.13): the Library filter row must
// never widen the layout viewport. Root cause was
// select.field.small { flex: 0 0 auto }, which gives a select the
// width of its longest option - a full folder path - so Android
// Chrome zoomed the whole page out and the app sat in the left half
// of the tablet screen at unreadable scale. Fixture measurements
// (headless Chrome, DPR 2, real hub.css, synthetic long folder
// options): before, folder select 752px, overflowX 376 at 390px and
// 16 at 1024px; after, select 154-176px and overflowX 0 at
// 390/768/834/1024/1180/1440, cards 1 col phone / 2 col tablet
// portrait, name 16px, buttons 40px.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const css = read('public/hub/hub.css');

test('app shell main column can shrink below content intrinsic width', () => {
  assert.match(css, /\.app \{ display: grid; grid-template-columns: var\(--side\) minmax\(0, 1fr\);/);
  assert.match(css, /html, body \{[^}]*overflow-x: clip;/);
  assert.match(css, /\.main \{ min-width: 0; max-width: 100%;/);
  assert.match(css, /\.view \{[^}]*min-width: 0; max-width: 100%;/);
  assert.match(css, /\.toolbar > \* \{ min-width: 0; max-width: 100%; \}/);
});

test('small selects shrink and ellipsize instead of longest-option width', () => {
  assert.doesNotMatch(css, /select\.field\.small \{[^}]*flex: 0 0 auto/);
  assert.match(css, /select\.field\.small \{\s*padding: 6px 10px; flex: 1 1 150px; min-width: 0; max-width: 100%;\s*min-height: 40px; text-overflow: ellipsis;\s*\}/);
  assert.match(css, /\.adflix-file-filters select\[aria-label='Folder'\] \{ flex: 2 1 220px; \}/);
  assert.match(css, /\.adflix-file-filters \.adsf-search \{ flex: 1 1 240px; min-width: 0; \}/);
});

test('sidebar is a drawer through tablet widths, capture agrees', () => {
  assert.match(css, /@media \(max-width: 1100px\) \{\s*\.app \{ grid-template-columns: 1fr; \}/);
  assert.match(css, /@media \(min-width: 1101px\) \{\s*body\.side-collapsed \.app/);
  assert.match(css, /@media \(max-width: 1100px\) \{\s*body\.capture-expand \.side, body\.capture-expand \.scrim \{ display: none !important; \}/);
});

test('library cards: 1 col phone, 2 col tablet portrait, readable text', () => {
  assert.match(css, /@media \(min-width: 701px\) and \(max-width: 1279px\) \{\s*\.adflix-file-cards \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /@media \(max-width: 700px\) \{\s*\.adflix-file-cards \{ grid-template-columns: 1fr; \}/);
  assert.match(css, /\.adflix-file-card \{ font-size: 15px; \}/);
  assert.match(css, /\.adflix-file-card \.adflix-file-name \{ font-size: 16px;/);
  assert.match(css, /\.adflix-file-card \.small \{ font-size: 14px; \}/);
});

test('touch targets at least 40px in library and tabs', () => {
  assert.match(css, /\.btn\.small \{[^}]*min-height: 40px;/);
  assert.match(css, /\.adflix-file-filters \.btn, \.adflix-library-bar \.btn,\s*\.adflix-tabs \.btn, \.adflix-file-actions \.btn \{\s*min-height: 40px; font-size: 14px;/);
});

test('version 3.2.13 and service-worker cache v58 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.13');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.13');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.13');
  assert.equal(lock.packages[''].version, '3.2.13');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v58';/);
});
