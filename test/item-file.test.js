'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { looseStem, kindOfFile, ItemFileIndex } = require('../item-file');

test('looseStem matches the names the apps tidy on import', () => {
  assert.strictEqual(looseStem('ecosparkdiy_-_I made my bicycle tire glow. ....mp4'), looseStem('/tikshortis-shorts/main/ecosparkdiy/ecosparkdiy_-_I made my bicycle tire glow.web.mp4'));
  assert.strictEqual(looseStem('a___b.mp4'), 'a_b');
  assert.strictEqual(looseStem('Song.M4A'), 'song');
});

test('kindOfFile', () => {
  assert.strictEqual(kindOfFile('x.web.mp4'), 'video');
  assert.strictEqual(kindOfFile('x.m4a'), 'audio');
  assert.strictEqual(kindOfFile('x.jpeg'), 'image');
  assert.strictEqual(kindOfFile('x.md'), null);
});

test('candidates: bound file first, own kind next, 18+ name clash fails closed', () => {
  const rows = [
    { root: '/navidrome-music', rel: 'A/clip.m4a' },
    { root: '/tikshortis-shorts', rel: 'main/c/clip.web.mp4' },
    { root: '/downloads', rel: 'videos/clip.mp4', item_id: 7 },
    { root: '/tikshortis-shorts', rel: 'main/c/clip.md' },
    { root: '/adults', rel: 'other.mp4' },
    { root: '/elitev2-shorts', rel: '18plus/_import/x.mp4' },
  ];
  const isAdultPath = (p) => p.startsWith('/adults/');
  const idx = new ItemFileIndex({ rows: () => rows, isAdultPath });
  assert.deepStrictEqual(idx.candidates({ id: 7, filename: 'clip.mp4', kind: 'video', audience: 'general' }),
    ['/downloads/videos/clip.mp4', '/tikshortis-shorts/main/c/clip.web.mp4', '/navidrome-music/A/clip.m4a']);
  assert.strictEqual(idx.candidates({ id: 1, filename: 'clip.m4a', kind: 'audio', audience: 'general' })[0], '/navidrome-music/A/clip.m4a');
  // A general item whose name also matches a file under an 18+ root gets nothing.
  assert.deepStrictEqual(idx.candidates({ id: 2, filename: 'other.mp4', kind: 'video', audience: 'general' }), []);
  assert.deepStrictEqual(idx.candidates({ id: 3, filename: 'x.mp4', kind: 'video', audience: 'unknown' }), []);
  // An 18+ item may use them.
  assert.deepStrictEqual(idx.candidates({ id: 2, filename: 'other.mp4', kind: 'video', audience: 'adult' }), ['/adults/other.mp4']);
  assert.deepStrictEqual(idx.candidates({ filename: null }), []);
});

test('a content hash binds a file to the item', () => {
  const rows = [
    { root: '/a', rel: 'n.mp4', sha256: 'aa' },
    { root: '/b', rel: 'n.mp4', sha256: 'bb' },
  ];
  const idx = new ItemFileIndex({ rows: () => rows });
  assert.strictEqual(idx.candidates({ id: 1, filename: 'n.mp4', kind: 'video', sha256: 'bb' })[0], '/b/n.mp4');
});

test('the index is rebuilt after its ttl', () => {
  let t = 0;
  let rows = [];
  const idx = new ItemFileIndex({ rows: () => rows, ttlMs: 10, now: () => t });
  assert.deepStrictEqual(idx.candidates({ filename: 'n.mp4', kind: 'video' }), []);
  rows = [{ root: '/d', rel: 'n.mp4' }];
  assert.deepStrictEqual(idx.candidates({ filename: 'n.mp4', kind: 'video' }), []);
  t = 11;
  assert.deepStrictEqual(idx.candidates({ filename: 'n.mp4', kind: 'video' }), ['/d/n.mp4']);
});
