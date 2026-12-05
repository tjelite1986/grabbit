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

test('candidates rank the item kind first and keep 18+ roots from general items', () => {
  const rows = [
    { root: '/navidrome-music', rel: 'A/clip.m4a' },
    { root: '/tikshortis-shorts', rel: 'main/c/clip.web.mp4' },
    { root: '/adults', rel: 'clip.mp4' },
    { root: '/elitev2-shorts', rel: '18plus/_import/clip.mp4' },
    { root: '/tikshortis-shorts', rel: 'main/c/clip.md' },
  ];
  const idx = new ItemFileIndex({ rows: () => rows });
  assert.deepStrictEqual(idx.candidates({ filename: 'clip.mp4', kind: 'video', audience: 'general' }),
    ['/tikshortis-shorts/main/c/clip.web.mp4', '/navidrome-music/A/clip.m4a']);
  assert.deepStrictEqual(idx.candidates({ filename: 'clip.m4a', kind: 'audio', audience: 'general' })[0], '/navidrome-music/A/clip.m4a');
  assert.strictEqual(idx.candidates({ filename: 'clip.mp4', kind: 'video', audience: 'adult' }).length, 4);
  assert.deepStrictEqual(idx.candidates({ filename: null }), []);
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
