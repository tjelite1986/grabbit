'use strict';
// Direct tests for the pure parsers in download-params.js. These values end
// up in yt-dlp argv, so the bounds are the contract: anything outside them
// must come back null/default, never a pass-through.
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../download-params.js');

test('parseQuality accepts sane heights only', () => {
  assert.equal(p.parseQuality('1080'), 1080);
  assert.equal(p.parseQuality(720), 720);
  assert.equal(p.parseQuality('144'), 144);
  assert.equal(p.parseQuality('4320'), 4320);
  assert.equal(p.parseQuality('143'), null);
  assert.equal(p.parseQuality('4321'), null);
  assert.equal(p.parseQuality('abc'), null);
  assert.equal(p.parseQuality(''), null);
  assert.equal(p.parseQuality(undefined), null);
});

test('parseAudioQuality maps best and bounded kbps', () => {
  assert.equal(p.parseAudioQuality('best'), '0');
  assert.equal(p.parseAudioQuality('0'), '0');
  assert.equal(p.parseAudioQuality('128'), '128K');
  assert.equal(p.parseAudioQuality('320'), '320K');
  assert.equal(p.parseAudioQuality('31'), null);
  assert.equal(p.parseAudioQuality('321'), null);
  assert.equal(p.parseAudioQuality('loud'), null);
});

test('parseContainer defaults to mp4', () => {
  assert.equal(p.parseContainer('mkv'), 'mkv');
  assert.equal(p.parseContainer('webm'), 'webm');
  assert.equal(p.parseContainer('avi'), 'mp4');
  assert.equal(p.parseContainer(undefined), 'mp4');
});

test('sponsor modes and their yt-dlp flags', () => {
  assert.equal(p.parseSponsor('1'), 'remove');
  assert.equal(p.parseSponsor('remove'), 'remove');
  assert.equal(p.parseSponsor('mark'), 'mark');
  assert.equal(p.parseSponsor('yes'), null);
  assert.deepEqual(p.sponsorArgs('remove'), ['--sponsorblock-remove', 'all']);
  assert.deepEqual(p.sponsorArgs('mark'), ['--sponsorblock-mark', 'all']);
  assert.deepEqual(p.sponsorArgs(null), []);
});

test('parseSections prefixes valid ranges and throws on junk', () => {
  assert.deepEqual(p.parseSections('0:30-1:45, 90-120'), ['*0:30-1:45', '*90-120']);
  assert.deepEqual(p.parseSections('1:02:03.5-1:03:00'), ['*1:02:03.5-1:03:00']);
  assert.deepEqual(p.parseSections(''), []);
  assert.deepEqual(p.parseSections(undefined), []);
  assert.throws(() => p.parseSections('soon-later'), /Bad cut section/);
  assert.throws(() => p.parseSections('1:30'), /Bad cut section/);
  assert.throws(() => p.parseSections(Array(21).fill('0-1').join(',')), /Too many cut sections/);
});

test('parseAt rejects past and caps a year ahead', () => {
  const now = Date.now();
  assert.equal(p.parseAt(''), null);
  assert.equal(p.parseAt('not a date'), null);
  assert.equal(p.parseAt(String(now - 60_000)), null);
  const soon = p.parseAt(String(now + 3600_000));
  assert.ok(soon >= now + 3600_000 - 1000 && soon <= now + 3600_000 + 1000);
  const capped = p.parseAt(String(now + 10 * 365 * 24 * 3600_000));
  assert.ok(capped <= now + 366 * 24 * 3600_000 + 1000);
});

test('mime helpers fall back to mp3/mp4', () => {
  assert.equal(p.audioMime('opus'), 'audio/ogg');
  assert.equal(p.audioMime('flac'), 'audio/flac');
  assert.equal(p.audioMime('xyz'), 'audio/mpeg');
  assert.equal(p.videoMime('webm'), 'video/webm');
  assert.equal(p.videoMime('mkv'), 'video/x-matroska');
  assert.equal(p.videoMime('mp4'), 'video/mp4');
  assert.equal(p.videoMime(undefined), 'video/mp4');
});
