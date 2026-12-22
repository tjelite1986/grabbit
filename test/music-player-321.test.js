'use strict';
// Music player 3.2.1 hand-test fixes: chip-row drag must never change the
// track, cover drag-follow changes track (YouTube Music style), the menu
// sheet must not flash the cover through it, and every transport icon is a
// proper inline SVG (no emoji/text glyphs). All fixtures are invented.
// Real touch feel and lock-screen behaviour stay the owner's hand-test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const model = require('../public/hub/audio.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('gesture model: direction needs a dominant axis', () => {
  assert.equal(model.swipeDirection(-90, 10), 'left');
  assert.equal(model.swipeDirection(90, -10), 'right');
  assert.equal(model.swipeDirection(10, 90), 'down');
  assert.equal(model.swipeDirection(-10, -90), 'up');
  // Diagonal and short drags are not swipes: a chip-row scroll that drifts
  // diagonally, or a seek drag, cannot read as a track change.
  assert.equal(model.swipeDirection(-90, 80), null);
  assert.equal(model.swipeDirection(-40, 5), null);
  assert.equal(model.swipeDirection(5, 50), null);
  assert.equal(model.dragAxis(4, 3), null, 'unlocked until clearly moved');
  assert.equal(model.dragAxis(-30, 12), 'x');
  assert.equal(model.dragAxis(12, 30), 'y');
  assert.equal(model.dragAxis(20, 20), 'x', 'tie locks horizontal');
});

test('cover drag: threshold changes track, short drag snaps, down minimises', () => {
  assert.equal(model.coverDragOutcome(-90, 6, 300), 'next');
  assert.equal(model.coverDragOutcome(90, 6, 300), 'prev');
  assert.equal(model.coverDragOutcome(-40, 6, 300), 'snap', 'short drag snaps back');
  assert.equal(model.coverDragOutcome(-55, 6, 160), 'snap', 'floor threshold');
  assert.equal(model.coverDragOutcome(-56, 6, 160), 'next');
  assert.equal(model.coverDragOutcome(-97, 6, 600), 'next', 'threshold is clamped');
  assert.equal(model.coverDragOutcome(6, 120, 300), 'minimise');
  assert.equal(model.coverDragOutcome(6, 60, 300), 'snap');
  // A mostly-vertical drag never changes track and vice versa.
  assert.equal(model.coverDragOutcome(-30, 140, 300), 'minimise');
  assert.equal(model.coverDragOutcome(-140, 30, 300), 'next');
});

test('swipe zones: chips, seek, controls and sheets are excluded', () => {
  for (const zone of ['.np-actions', '.audio-chip', '.np-seek-wrap',
    '.np-controls', '.np-foot', '.np-head', '.np-lyrics', '.audio-controls',
    '.audio-sheet-wrap', 'button', 'input', '[data-no-swipe]']) {
    assert.ok(model.SWIPE_EXCLUDED.includes(zone), zone);
  }
  const audio = read('public/hub/audio.js');
  // Excluded touches stop at touchstart and never bubble into a swipe.
  assert.match(audio, /e\.target\.closest\(SWIPE_EXCLUDED\)/);
  assert.match(audio, /function shieldTouch\(el\)/);
  for (const needle of ["shieldTouch(h('div', { class: 'np-actions'",
    "shieldTouch(h('div', { class: 'np-seek-wrap'",
    "shieldTouch(h('div', { class: 'np-controls'",
    "shieldTouch(h('div', { class: 'np-foot'",
    "shieldTouch(h('div', { class: 'audio-controls'",
    "shieldTouch(h('div', { class: 'audio-sheet-wrap'",
    'shieldTouch(npEls.lyrics)']) {
    assert.ok(audio.includes(needle), needle);
  }
  // Now Playing body: minimise only. Track change lives on the cover and
  // the mini bar, nowhere else.
  assert.match(audio, /addSwipe\(np, \{ down: \(\) => openFull\(false\) \}\)/);
  assert.match(audio, /addSwipe\(bar, \{\s+left: \(\) => step\(1\), right: \(\) => step\(-1\), up: \(\) => openFull\(true\),/);
  assert.ok(!audio.includes('addSwipe(np, { down: () => openFull(false), left:'),
    'no horizontal track swipe on the whole Now Playing view');
  // A fired swipe/long-press suppresses the click underneath it.
  assert.match(audio, /suppressClick\(\)/);
  assert.match(audio, /clickSuppressed\(\)/);
});

test('cover drag-follow wiring: follow, peek, snap back, minimise', () => {
  const audio = read('public/hub/audio.js');
  for (const needle of ['attachCoverDrag(npEls.coverWrap)',
    "'data-swipe-zone': 'cover'", 'np-cover-peek', 'paintPeek',
    'coverDragOutcome(dx, dy, width)', "outcome === 'minimise'",
    'reset(true); // short drag: snap back',
    'drag.dx * 0.35', // resistance at the queue ends
    "wrap.addEventListener('touchmove'",
    "wrap.addEventListener('touchcancel'",
    'e.preventDefault()']) {
    assert.ok(audio.includes(needle), needle);
  }
  const css = read('public/hub/audio.css');
  assert.match(css, /\.np-cover-wrap\{[^}]*touch-action:none/);
  assert.match(css, /\.np-cover-peek\{/);
  assert.match(css, /\.np-cover-settle\{transition:transform/);
  // Chip row scrolls horizontally only and contains its overscroll.
  assert.match(css, /\.np-actions\{[^}]*overflow-x:auto[^}]*touch-action:pan-x pan-y[^}]*overscroll-behavior-x:contain/);
  assert.match(css, /\.np-seek\{[^}]*touch-action:pan-y/);
  assert.match(css, /\.audio-queue-row\{[^}]*touch-action:pan-y/);
  assert.match(css, /\.audio-drag\{[^}]*touch-action:none/);
});

test('queue swipe-remove: leftward dominant only, handle excluded', () => {
  const audio = read('public/hub/audio.js');
  assert.match(audio, /dx < -72 && Math\.abs\(dx\) > Math\.abs\(dy\) \* 1\.4/);
  assert.match(audio, /closest\('\.audio-drag, \.audio-btn'\)/);
  assert.match(audio, /attachRowSwipeRemove\(row, i\)/);
  assert.match(audio, /handle\.addEventListener\('pointerdown'/);
});

test('sheet compositing: opaque, painted before unhide, transform only', () => {
  const audio = read('public/hub/audio.js');
  const open = audio.slice(audio.indexOf('function openSheet'),
    audio.indexOf('function closeSheet'));
  assert.ok(open.indexOf('paintSheet();') < open.indexOf('sheetWrap.hidden = false;'),
    'full sheet painted before it is shown: no empty first frame');
  const css = read('public/hub/audio.css');
  assert.match(css, /\.audio-sheet-wrap\{[^}]*z-index:85[^}]*isolation:isolate/);
  assert.match(css, /\.audio-sheet\{[^}]*background:#17142a[^}]*opacity:1[^}]*will-change:transform[^}]*contain:layout style/);
  assert.match(css, /\.audio-sheet-backdrop\{[^}]*background:rgba\(4,3,10,\.68\)/);
  const keyframes = css.match(/@keyframes audio-sheet-up\{([^}]*)\}/);
  assert.ok(keyframes, 'sheet keyframes exist');
  assert.ok(!/opacity/.test(keyframes[1]),
    'sheet entry animates transform only, never opacity (no cover bleed)');
  assert.match(keyframes[1], /translateY\(100%\)/);
  assert.match(css, /@keyframes audio-sheet-up-desktop/);
  assert.match(css, /prefers-reduced-motion[\s\S]*\.audio-sheet\{animation:none\}/);
});

test('icons: inline SVG everywhere, no emoji or text glyphs in the player', () => {
  const audio = read('public/hub/audio.js');
  // The hand-test glyphs and their neighbours are gone from the player.
  assert.ok(!/[▶⏸⏭⏮⇄↻♥♡☰✕⋯⌄⚑♪＋◉▦☾⠿]/u.test(audio),
    'no emoji/text-glyph icons left in audio.js');
  assert.match(audio, /document\.createElementNS\(SVGNS, 'svg'\)/);
  assert.match(audio, /svg\.dataset\.icon = name/);
  assert.match(audio, /svg\.style\.width = /, 'inline size beats the hub 20px svg rule');
  assert.match(audio, /'aria-hidden', 'true'/);
  for (const name of ['play', 'pause', 'prev', 'next', 'shuffle', 'repeat',
    'repeatOne', 'heart', 'heartFill', 'queue', 'more', 'back30', 'fwd30',
    'bookmark', 'music', 'book']) {
    assert.ok(model.ICON_NAMES.includes(name), name);
    assert.ok(audio.includes(`${name}:`), `path for ${name}`);
  }
  // State paints swap the SVG and keep labels/pressed state honest.
  assert.match(audio, /setIcon\(npEls\.play, player\.audio\.paused \? 'play' : 'pause', 34\)/);
  assert.match(audio, /setIcon\(els\.play, player\.audio\.paused \? 'play' : 'pause', 22\)/);
  assert.match(audio, /'aria-pressed'/);
  assert.match(audio, /npEls\.play\.setAttribute\('aria-label'/);
  const css = read('public/hub/audio.css');
  // Dark/accent play button with a light icon, pressed state, focus ring.
  assert.match(css, /\.np-play\{[^}]*linear-gradient[^}]*color:#fff/);
  assert.match(css, /\.audio-mini-play\{[^}]*linear-gradient[^}]*color:#fff/);
  assert.match(css, /\.audio-btn:active\{transform:scale/);
  assert.match(css, /:focus-visible\{outline:2px/);
  assert.match(css, /\.audio-icon\{flex:none;display:block\}/);
});

test('version 3.2.13 and service-worker cache v58 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.13');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.13');
  assert.match(read('README.md'), /version-3\.2\.13/);
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v58';/);
  assert.match(read('public/sw.js'), /v46: 3\.2\.1 music player/);
});
