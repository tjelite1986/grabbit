'use strict';
// 3.2.3 hand-test fixes, all fixtures invented:
//  1. Screenshot capture repeated one cover on every playlist row.
//     Root cause: html-to-image's image cache key strips the query
//     string unless includeQueryParams is set, and every Grabbit picture
//     is distinct only in its query. Both capture call sites now set it.
//  2. Now Playing layout: portrait cover-led column, wide two-column
//     player with an always-visible Up next panel and honest mix modes.
//  3. Back on tablet stayed in Now Playing: opening pushes a history
//     entry so browser/Android back closes sheet, then player; the
//     chevron is a stored 48px target above the backdrop overlay.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const model = require('../public/hub/audio.js');
const privacy = require('../public/hub/privacy.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// The vendored library's cache key (html-to-image dataurl.js getCacheKey):
// query stripped unless includeQueryParams. Mirrored here so the fixture
// pins the exact collision the hand test showed.
function libraryCacheKey(url, includeQueryParams) {
  return includeQueryParams ? url : url.replace(/\?.*/, '');
}

test('capture: distinct covers stay distinct (query-only picture URLs)', () => {
  // Open-playlist rows: same path, distinct query per track.
  const covers = [1, 2, 3, 4, 5, 6].map((n) =>
    `/api/thumb?url=${encodeURIComponent(`https://example.invalid/cover-${n}.jpg`)}&v=2&pt=tok${n}`);
  // The bug: without includeQueryParams every row shares one cache key.
  // The cache persists across captures, so once one picture is cached
  // under the bare path every later capture repeats it on all rows.
  assert.equal(new Set(covers.map((u) => libraryCacheKey(u, false))).size, 1);
  // The fix: with it, each cover keeps its own key and its own picture.
  assert.equal(new Set(covers.map((u) => libraryCacheKey(u, true))).size, covers.length);
  // The same collision class across the other lists/grids: library
  // thumbs, music/book covers, poster vs original of one media file.
  const others = [
    '/api/library/thumb?key=aaa', '/api/library/thumb?key=bbb',
    '/api/music/cover?id=t1', '/api/music/cover?id=t2',
    '/api/hub/audio/cover?id=book-a', '/api/hub/audio/cover?id=book-b',
    '/api/hub/media/d-x/file?v=poster&gen=2',
    '/api/hub/media/d-x/file?v=original&gen=2',
  ];
  assert.equal(new Set(others.map((u) => libraryCacheKey(u, true))).size, others.length);
  assert.ok(new Set(others.map((u) => libraryCacheKey(u, false))).size < others.length);
  // Both capture call sites (Hub studio and Classic) pass the option.
  assert.match(read('public/hub/privacy.js'),
    /tool\.toCanvas\(node, \{[\s\S]*?includeQueryParams: true,/);
  assert.match(read('public/index.html'),
    /const opts = \{\s+cacheBust: true,[\s\S]*?includeQueryParams: true,/);
  // The vendored build really honours the option (when installed).
  const dist = path.join(__dirname, '..', 'node_modules', 'html-to-image',
    'dist', 'html-to-image.js');
  if (fs.existsSync(dist)) {
    assert.match(fs.readFileSync(dist, 'utf8'), /includeQueryParams/);
  }
});

test('capture: privacy placeholders stay distinct per type, never a real cover', () => {
  const labels = privacy.PH_KINDS.map((k) => privacy.placeholderLabel(k));
  assert.equal(new Set(labels).size, labels.length);
  const src = read('public/hub/privacy.js');
  // Placeholder swap replaces the media node itself, so no real cover can
  // leak into the clone; capture still honours the treatment.
  assert.match(src, /node\.replaceWith\(ph\)/);
  assert.match(src, /data-privacy-placeholder/);
});

const track = (id, over = {}) => ({
  id, title: `Synthetic ${id}`, artists: ['Invented Artist'], album: 'Invented Album',
  genres: ['Invented Genre'], year: 2020, lib: 'main', cover: `/api/music/cover?id=${id}`,
  src: `/synthetic/${id}.opus`, ...over,
});

test('up next mix modes filter honestly from library stats', () => {
  const seed = track('seed');
  const tracks = [
    seed,
    track('played-often'),
    track('played-once', { artists: ['Other Invented'], album: 'Elsewhere' }),
    track('liked', { artists: ['Third Invented'], album: 'Elsewhere', genres: ['Other Genre'] }),
    track('never-played'),
    track('never-other', { artists: ['Fourth Invented'], album: 'Far', genres: ['Far Genre'], year: 1990 }),
    track('kids-one', { lib: 'kids' }),
    track('queued-one'),
  ];
  const state = {
    'played-often': { plays: 9 },
    'played-once': { plays: 1 },
    liked: { liked: true, plays: 0 },
    'queued-one': { plays: 5 },
  };
  const ids = (mode) => model.upNextSuggestions(seed, tracks,
    { mode, state, excludeIds: ['queued-one'] }).map((t) => t.id);
  assert.deepEqual(model.MIX_MODES.map((m) => m.id),
    ['similar', 'familiar', 'discover', 'deep-cuts']);
  // Familiar: only liked/played, most played first; queued excluded.
  assert.deepEqual(ids('familiar'), ['played-often', 'played-once', 'liked']);
  // Discover: never played and not liked only.
  assert.deepEqual(ids('discover').sort(), ['never-other', 'never-played']);
  // Deep cuts: related but rarely played; the often-played track is out.
  assert.ok(ids('deep-cuts').includes('played-once'));
  assert.ok(!ids('deep-cuts').includes('played-often'));
  // Similar keeps the existing ranking; kids library never leaks in.
  for (const mode of ['similar', 'familiar', 'discover', 'deep-cuts']) {
    assert.ok(!ids(mode).includes('kids-one'), mode);
    assert.ok(!ids(mode).includes('seed'), mode);
    assert.ok(!ids(mode).includes('queued-one'), mode);
  }
  assert.deepEqual(model.upNextSuggestions({ kind: 'book', id: 'b1' }, tracks, {}), []);
  assert.deepEqual(ids('bogus-mode'), []);
});

test('now playing layout breakpoint mirrors the CSS', () => {
  assert.equal(model.npLayout(390, 844), 'portrait'); // phone
  assert.equal(model.npLayout(820, 1180), 'portrait'); // tablet portrait
  assert.equal(model.npLayout(1180, 820), 'wide'); // tablet landscape
  assert.equal(model.npLayout(844, 390), 'wide'); // phone landscape
  assert.equal(model.npLayout(1440, 900), 'wide'); // desktop
  assert.equal(model.npLayout(0, 0), 'portrait');
  const css = read('public/hub/audio.css');
  assert.match(css, /@media \(min-width:900px\),\(min-width:700px\) and \(orientation:landscape\)/);
  assert.match(css, /\.np-body\{display:grid;grid-template-columns:minmax\(0,1\.02fr\) minmax\(320px,\.98fr\)/);
  assert.match(css, /\.np-side\{display:none\}/, 'portrait keeps the queue sheet');
  assert.match(css, /\.np-side\{display:flex;flex-direction:column;min-height:0;/);
  assert.match(css, /\.np-side-scroll\{flex:1;min-height:0;overflow-y:auto/);
  // Cover fills the free height; no margin-top:auto dead gap remains.
  assert.match(css, /\.np-cover-wrap\{[^}]*flex:1;min-height:0/);
  assert.match(css, /\.np-cover\{[^}]*width:min\(100%,54dvh,560px\)[^}]*aspect-ratio:1/);
  assert.ok(!css.includes('.np-progress{margin-top:auto}'));
  // Chips: one scrolling row at every size, never wrapped.
  assert.match(css, /\.np-actions\{display:flex;flex-wrap:nowrap;[^}]*overflow-x:auto/);
  assert.ok(!/\.np-actions\{flex-wrap:wrap/.test(css));
  // Title clamps to two lines, artist/album line to one.
  assert.match(css, /\.np-title\{[^}]*-webkit-line-clamp:2/);
  assert.match(css, /\.np-sub\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis/);
  // Book cover keeps 2/3; ambient backdrop stays, tap-proof.
  assert.match(css, /\.np\.is-book \.np-cover[^{]*\{width:min\(72%,40dvh,380px\);aspect-ratio:2\/3\}/);
  assert.match(css, /\.np-backdrop\{[^}]*pointer-events:none/);
  assert.match(css, /\.np::after\{[^}]*pointer-events:none/);
});

test('up next panel wiring: queue rows, mix chips, suggestions, volume', () => {
  const audio = read('public/hub/audio.js');
  for (const needle of ["class: 'np-side'", "class: 'np-mix-chips'",
    "'data-mix-mode': m.id", 'function paintSideQueue()',
    'upNextSuggestions(item, data.tracks', "queueAction('add-queue', q)",
    'function refreshQueueViews()', "class: 'np-volume'",
    "npEls.sideTitle.textContent = isBook ? 'Chapters' : 'Up next'",
    'npEls.mixChips.hidden = isBook']) {
    assert.ok(audio.includes(needle), needle);
  }
  // Side rows are the sheet queue rows: current highlight, drag handle,
  // click to play, remove - one component, both views refresh together.
  assert.match(audio, /player\.queue\.map\(\(q, i\) => queueRow\(q, i\)\)/);
  assert.match(audio, /class: `audio-queue-row\$\{isCurrent \? ' current' : ''\}`/);
  assert.match(audio, /refreshQueueViews\(\)/);
  // Chip row and side panel can never change the track by dragging.
  assert.ok(model.SWIPE_EXCLUDED.includes('.np-side'));
  assert.ok(model.SWIPE_EXCLUDED.includes('.np-actions'));
});

test('back handling: sheet first, then player, playback untouched', () => {
  assert.equal(model.npBackAction({ fullOpen: true, sheet: 'queue' }), 'close-sheet');
  assert.equal(model.npBackAction({ fullOpen: true, sheet: null }), 'close-player');
  assert.equal(model.npBackAction({ fullOpen: false, sheet: null }), null);
  const audio = read('public/hub/audio.js');
  for (const needle of ["history.pushState({ grabbitNp: true }, '', location.href)",
    "window.addEventListener('popstate', onNpPopState)",
    'function onNpPopState()', 'function closeFullThen(fn)',
    'npClosing = true;', 'history.back();']) {
    assert.ok(audio.includes(needle), needle);
  }
  // Closing the player never pauses or stops playback; the mini bar is
  // the same mounted bar underneath.
  const hide = audio.slice(audio.indexOf('function hideFull()'),
    audio.indexOf('function onNpPopState()'));
  assert.ok(!/pause|stop\(\)|removeAttribute/.test(hide), hide);
  // Chevron: stored button, click cannot bubble into a gesture zone,
  // 48px target above the backdrop overlay.
  assert.match(audio, /npEls\.minimise = btn\(icon\('chevronDown', 27\), 'Minimise',\s+\(e\) => \{ e\.stopPropagation\(\); openFull\(false\); \}, 'np-min'\)/);
  const css = read('public/hub/audio.css');
  assert.match(css, /\.np-head\{position:relative;z-index:3;[^}]*pointer-events:auto/);
  assert.match(css, /\.np-min\{[^}]*min-width:48px;min-height:48px;[^}]*pointer-events:auto/);
});

test('version 3.2.13 and service-worker cache v58 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.13');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.13');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v58';/);
  assert.match(read('public/sw.js'), /v49: 3\.2\.4 SW update reliability/);
});
