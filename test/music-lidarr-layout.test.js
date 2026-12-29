'use strict';
// The music library is filed in Lidarr's standard layout:
//   Artist/Album (Year)/Artist - Album - NN - Title.ext
// server.js is not a module, so the two functions are lifted out of its source
// and run against the real name-safety helpers. All fixtures are invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { safeMusicPart, clampBytes } = require('../name-safety');

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const lift = (name) => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const end = src.indexOf('\n}\n', start);
  return src.slice(start, end + 3);
};
const libraryDir = (root, ...parts) => path.join(root, ...parts);
const { musicTrackNo, musicLibraryTarget, deezerTrackNo } = new Function(
  'safeMusicPart', 'clampBytes', 'libraryDir',
  `${lift('musicTrackNo')}\n${lift('musicLibraryTarget')}\n${lift('deezerTrackNo')}\nreturn { musicTrackNo, musicLibraryTarget, deezerTrackNo };`
)(safeMusicPart, clampBytes, libraryDir);

test('track number: whole numbers 1-999, also from "7/12"; everything else is unknown', () => {
  assert.equal(musicTrackNo(7), 7);
  assert.equal(musicTrackNo('7'), 7);
  assert.equal(musicTrackNo('07/12'), 7);
  assert.equal(musicTrackNo(' 3 / 10 '), 3);
  for (const v of [null, undefined, '', 0, -3, 1000, 'abc', '../1', '7abc', '7.5', '1e2', '+7']) assert.equal(musicTrackNo(v), null);
});

test('album track: Artist/Album (Year)/Artist - Album - NN - Title.ext', () => {
  const t = musicLibraryTarget('/lib', { artist: 'Band', album: 'Record', year: '2014', track: 5, title: 'Song', ext: 'opus' });
  assert.equal(t.dir, path.join('/lib', 'Band', 'Record (2014)'));
  assert.equal(t.filename, 'Band - Record - 05 - Song.opus');
});

test('no year: the album folder carries no brackets', () => {
  const t = musicLibraryTarget('/lib', { artist: 'Band', album: 'Record', year: null, track: 12, title: 'Song', ext: 'm4a' });
  assert.equal(t.dir, path.join('/lib', 'Band', 'Record'));
  assert.equal(t.filename, 'Band - Record - 12 - Song.m4a');
});

test('unknown track number is filed as 00, never dropped', () => {
  const t = musicLibraryTarget('/lib', { artist: 'Band', album: 'Record', year: '2014', title: 'Song', ext: 'opus' });
  assert.equal(t.filename, 'Band - Record - 00 - Song.opus');
});

test('three-digit track numbers are kept whole', () => {
  const t = musicLibraryTarget('/lib', { artist: 'B', album: 'R', year: '2000', track: '101', title: 'S', ext: 'mp3' });
  assert.equal(t.filename, 'B - R - 101 - S.mp3');
});

test('a long title still fits one path segment', () => {
  const t = musicLibraryTarget('/lib', { artist: 'B', album: 'R', year: '2000', track: 1, title: 'å'.repeat(400), ext: 'opus' });
  assert.ok(Buffer.byteLength(t.filename) <= 255);
});

test('Deezer: the track answer carries the position; no answer is unknown', () => {
  assert.equal(deezerTrackNo({ track_position: 4, disk_number: 2 }), 4);
  assert.equal(deezerTrackNo({}), null);
  assert.equal(deezerTrackNo(null), null);
});

test('a single is always track 1, on download and on edit', () => {
  assert.match(src, /const track = params\.release === 'single' \? 1 : /);
  assert.match(src, /const track = release === 'single' \? 1 : /);
});
