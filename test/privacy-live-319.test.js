'use strict';
// 3.1.9: placeholder classification regression (dashboard video tiles
// labelled "Photo") + Live Show mode logic. Descriptors mirror the real
// tile markup shapes in hub.js / tik.js / social.js / ads.js / audio.js
// / shared/creators.js; synthetic names only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../public/hub/privacy.js');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('dashboard/media tile: data-kind + play overlay on the tile link is Video', () => {
  // hub.js tile(): <a class="tile" data-kind="video"><img data-media-bg>
  // <span class="chip site">..<span class="play">..<span class="cap">
  // The img itself has no class and no data-kind - the old bug.
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: '', tileClass: 'tile', dataKind: 'video', hasPlay: true, duration: '0:32' }), 'video');
  assert.equal(P.placeholderLabel('video', P.durationText('0:32')), 'Video 0:32');
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: '', tileClass: 'tile', dataKind: 'image', hasPlay: false }), 'image');
  // Play overlay alone (no kind attribute anywhere) is still a video.
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tile', hasPlay: true }), 'video');
  // Library row: play overlay shows for any history item, kind wins.
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'lib-thumb', dataKind: 'image', hasPlay: true }), 'image');
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'lib-thumb', dataKind: 'video', hasPlay: true, duration: '1:02:03' }), 'video');
});

test('feeds and profile grids: tik/ads/social/universal card shapes', () => {
  // tik.js tile: a.tik-tile, img, .tik-badge clock, caption.
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tik-tile', duration: '0:45' }), 'video');
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tik-tile' }), 'video');
  // ads.js tile: a.ads-tile > span.ads-thumb[data-media-bg] > img, .ads-dur.
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: '', tileClass: 'ads-tile', context: 'ads-thumb ads-tile', duration: '0:21' }), 'video');
  // hub adshortis tile.
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tile adsf-tile', dataKind: 'video', hasPlay: true }), 'video');
  // social.js tile: a.sg-tile[data-u-kind], .sg-badge play/stack icon.
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'sg-tile', uKind: 'video' }), 'video');
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'sg-tile', uKind: 'image' }), 'image');
  // shared/creators universalMediaCard: div.u-media-card[data-u-kind]
  // wrapping the tile, .u-media-duration badge.
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tile', uKind: 'video', duration: '2:10' }), 'video');
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tile', uKind: 'photos' }), 'image');
  // Inbox thumb: div.tile[data-kind][data-media-bg] > video + .play.
  assert.equal(P.tileKind({ tag: 'VIDEO', tileClass: 'tile', dataKind: 'video', hasPlay: true }), 'video');
  // Duplicate manager thumb badge carries duration or a play icon.
  assert.equal(P.tileKind({ tag: 'IMG', context: 'dm-thumb', hasPlay: true, duration: '0:09' }), 'video');
});

test('adflix, music, books, avatars keep their own kinds', () => {
  // filmTile: a.tile.film-tile[data-kind=video], .film-dur "95 min".
  assert.equal(P.tileKind({ tag: 'IMG', tileClass: 'tile film-tile', dataKind: 'video', hasPlay: true, duration: '95 min' }), 'film');
  assert.equal(P.placeholderLabel('film', P.durationText('95 min')), 'Film 95 min');
  // audio.js card(): a.tile.audio-card[href=#/music/...] img.audio-card-cover.
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'audio-card-cover', tileClass: 'tile audio-card', href: '#/music/album/x' }), 'music');
  // bookCard(): same card, cover also .audio-book-cover, href #/books/...
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'audio-card-cover audio-book-cover', tileClass: 'tile audio-card', href: '#/books/book/x' }), 'book');
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'audio-book-big', href: '#/books/book/x' }), 'book');
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'audio-row-cover', context: 'audio-row' }), 'music');
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'audio-cover' }), 'music');
  // Avatars / creator covers.
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'u-avatar-img', context: 'creator-card' }), 'avatar');
  assert.equal(P.tileKind({ tag: 'IMG', context: 'ads-cover' }), 'avatar');
  // File extensions as a last signal.
  assert.equal(P.tileKind({ tag: 'IMG', src: '/api/media?f=clip.mp4' }), 'video');
  assert.equal(P.tileKind({ tag: 'IMG', src: '/x/song.opus' }), 'music');
  assert.equal(P.tileKind({ tag: 'IMG', src: '/x/book.m4b' }), 'book');
  assert.equal(P.tileKind({ tag: 'IMG', nodeClass: 'thumb', tileClass: 'job' }), 'image');
  // mediaKind stays compatible for the old call shape.
  assert.equal(P.mediaKind('IMG', 'thumb', 'tile', { dataKind: 'video', hasPlay: true }), 'video');
  assert.equal(P.durationText('Seen 1:23'), '1:23');
  assert.equal(P.durationText('no time here'), null);
});

test('live settings persist and presets map to treatments', () => {
  const s = P.settings({ liveOn: true, livePreset: 'blur' }, null);
  assert.equal(s.liveOn, true);
  assert.equal(s.livePreset, 'blur');
  assert.equal(P.settings({ livePreset: 'bogus' }, null).livePreset, 'safe');
  assert.equal(P.settings(null, null).liveOn, false);
  const safe = P.liveTreatment({ livePreset: 'safe' });
  assert.deepEqual([safe.placeholder, safe.blurNames, safe.blurCounts, safe.hideBadges, safe.scrubIds],
    [true, true, true, true, true]);
  const ph = P.liveTreatment({ livePreset: 'placeholders' });
  assert.deepEqual([ph.placeholder, ph.blurMedia, ph.blurNames], [true, false, false]);
  const blur = P.liveTreatment({ livePreset: 'blur' });
  assert.deepEqual([blur.placeholder, blur.blurMedia, blur.blurNames], [false, true, true]);
  assert.equal(P.liveTreatment(null).name, 'safe');
});

test('observer roots dedupe and drop covered descendants', () => {
  const mk = (kids = []) => ({ kids, contains(o) { return this.kids.includes(o) || this.kids.some((k) => k.contains && k.contains(o)); } });
  const leaf = mk(); const mid = mk([leaf]); const top = mk([mid]); const other = mk();
  assert.deepEqual(P.dedupeRoots([leaf, top, mid, other, top, null]), [top, other]);
  assert.deepEqual(P.dedupeRoots([]), []);
});

test('swap registry restores exact originals and prunes detached', () => {
  const reg = P.createSwapRegistry();
  const orig = { src: '/api/thumb?id=1', attrs: { 'data-kind': 'video' } };
  let restoredWith = null;
  const ph = { isConnected: true, replaceWith(n) { restoredWith = n; } };
  const gonePh = { isConnected: false, replaceWith() { throw new Error('must not reinsert'); } };
  reg.add(ph, orig); reg.add(gonePh, { src: '/x' });
  reg.prune();
  assert.equal(reg.size, 1);
  reg.restore();
  assert.equal(restoredWith, orig); // same node object, src/attrs untouched
  assert.equal(orig.src, '/api/thumb?id=1');
  assert.equal(reg.size, 0);
});

test('scrub registry restores only unmodified scrubbed text', () => {
  const reg = P.createScrubRegistry();
  const a = { textContent: 'Hey @somehandle 12345678' };
  const scrubbed = P.scrubText(a.textContent);
  reg.add(a, scrubbed); a.textContent = scrubbed;
  const b = { textContent: 'Title @otherhandle' };
  const scrubbedB = P.scrubText(b.textContent);
  reg.add(b, scrubbedB); b.textContent = 'App wrote a new title';
  reg.restore();
  assert.equal(a.textContent, 'Hey @somehandle 12345678');
  assert.equal(b.textContent, 'App wrote a new title'); // never clobbered
});

test('live wiring: mask class, observer, pill, long-press, capture preset', () => {
  const privacy = read('public/hub/privacy.js');
  const css = read('public/hub/hub.css');
  const html = read('public/hub/index.html');
  const hub = read('public/hub/hub.js');
  const sw = read('public/sw.js');
  assert.match(privacy, /privacy-live-ph/);
  assert.match(privacy, /MutationObserver/);
  assert.match(privacy, /requestAnimationFrame/);
  assert.match(privacy, /hashchange/);
  assert.match(privacy, /Live privacy on/);
  assert.match(privacy, /setLive\(!live\)/); // long-press + Alt+Shift+L
  assert.match(privacy, /liveTreatment\(cfg\)/);
  assert.match(privacy, /describeMedia/);
  assert.match(css, /html\.privacy-live-ph \.app img/);
  assert.match(css, /\.privacy-live-pill/);
  assert.match(html, /privacy-live-ph/); // early mask before first paint
  assert.match(hub, /'data-duration': it\.duration \? clock\(it\.duration\) : null/);
  assert.match(sw, /grabbit-v44/);
});
