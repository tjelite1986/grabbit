'use strict';
// Subtitle sidecars: the pure half (subtitles.js) and its wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../subtitles');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// The shape a broadcaster serves: STYLE blocks, cue identifiers, cue settings
// and class spans. ffmpeg turns this into an empty file.
const VTT = [
  'WEBVTT',
  '',
  'STYLE',
  '::cue {',
  '    color: #DFDFDF;',
  '}',
  '::cue(.sang) {',
  '    color: #00FF00;',
  '}',
  '',
  'cc066a262fd846c58ffba530819f6311',
  '00:00:01.560 --> 00:00:05.720 align:left position:18%',
  '<c.teletext.sang><c.sang>Good morning! Are you awake?</c>',
  '<c.sang>Morning...</c></c>',
  '',
  'NOTE a comment block',
  '',
  'd4239b83e78b4a9aa650314821b78de3',
  '00:00:05.880 --> 00:00:12.080 align:left position:18%',
  '<c.teletext><i>Tom &amp; Jerry &lt;3</i></c>',
  '',
  '01:02:03.004 --> 01:02:05.000',
  '<v Speaker>Last line</v>',
  '',
].join('\r\n');

test('WebVTT with STYLE blocks, ids, settings and class spans becomes SRT', () => {
  assert.equal(S.vttToSrt(VTT), [
    '1',
    '00:00:01,560 --> 00:00:05,720',
    'Good morning! Are you awake?',
    'Morning...',
    '',
    '2',
    '00:00:05,880 --> 00:00:12,080',
    '<i>Tom & Jerry <3</i>',
    '',
    '3',
    '01:02:03,004 --> 01:02:05,000',
    'Last line',
    '',
  ].join('\n'));
});

test('short timestamps, a BOM and a repeated cue', () => {
  const vtt = '﻿WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:02.500\nHi\n\n00:01.000 --> 00:02.500\nHi\n\n00:03.000 --> 00:04.000\n<c.x></c>\n';
  assert.equal(S.vttToSrt(vtt), '1\n00:00:01,000 --> 00:00:02,500\nHi\n');
});

test('no cue means nothing to save', () => {
  assert.equal(S.vttToSrt('WEBVTT\n\nSTYLE\n::cue { color: red; }\n'), '');
  assert.equal(S.vttToSrt(''), '');
  assert.equal(S.vttToSrt(null), '');
});

test('languages: preferred first, first track as the fallback, capped', () => {
  assert.deepEqual(S.pickLangs(['de', 'en-US', 'sv', 'fi', 'en']), ['sv', 'en-US', 'en']);
  assert.deepEqual(S.pickLangs(['de', 'fr']), ['de']);
  assert.deepEqual(S.pickLangs([]), []);
  assert.deepEqual(S.pickLangs(undefined), []);
  assert.deepEqual(S.pickLangs(['de', 'fr'], ['fr']), ['fr']);
  const many = ['en', 'en-GB', 'en-US', 'en-AU', 'en-CA', 'en-IN'];
  assert.equal(S.pickLangs(many).length, S.MAX_TRACKS);
});

test('a language tag that could steer argv or a path is dropped', () => {
  assert.deepEqual(S.pickLangs(['-all', '../x', 'a b', 'sv/..', 'sv']), ['sv']);
  assert.deepEqual(S.pickLangs(['--exec', 'x.y']), []);
  assert.equal(S.sidecarName('Creator_-_Title', '../../etc', 'srt'), null);
  assert.equal(S.sidecarName('Creator_-_Title', 'sv', 'srt'), 'Creator_-_Title.sv.srt');
  assert.equal(S.sidecarName('Creator_-_Title', 'sv', '../x'), null);
  assert.equal(S.sidecarName('x'.repeat(250), 'sv', 'srt'), null);
  assert.equal(S.langPattern('en-US'), 'en-US');
});

test('info dict: manual tracks only, no chat replay', () => {
  assert.deepEqual(S.listLangs({ subtitles: { sv: [{ ext: 'vtt' }], live_chat: [{}], de: [], 'bad lang': [{}] } }), ['sv']);
  assert.deepEqual(S.listLangs({ automatic_captions: { en: [{}] } }), []);
  assert.deepEqual(S.listLangs(null), []);
});

test('SUBTITLE_LANGS parsing', () => {
  assert.deepEqual(S.parsePreferred('fi, sv EN'), ['fi', 'sv', 'en']);
  assert.deepEqual(S.parsePreferred(''), S.DEFAULT_LANGS);
  assert.deepEqual(S.parsePreferred('.*'), S.DEFAULT_LANGS);
});

test('wiring: subfile=1 reaches the server-library save, from every Add path', () => {
  const server = read('server.js');
  assert.match(server, /subsFile: req\.query\.subfile === '1'/);
  assert.match(server, /async function saveSubtitleSidecars\(meta, dir, stem\)/);
  // Fetched in the site's own format; never ffmpeg's conversion.
  assert.match(server, /'--skip-download', '--write-subs'/);
  assert.doesNotMatch(server.slice(server.indexOf('async function saveSubtitleSidecars'), server.indexOf('async function produceServerVideo')), /--convert-subs/);
  assert.match(server, /subtitles: Array\.isArray\(job\.subtitles\)/);
  assert.match(read('extractors/generic.js'), /job\.subtitles = listLangs\(info\)/);
  const hub = read('public/hub/hub.js');
  assert.ok(hub.includes('Download subtitles (.srt file)'));
  assert.equal(hub.match(/\.set\('subfile', '1'\)/g).length, 3);
});

test('a hostile cue line converts in linear time', () => {
  const vtt = `WEBVTT\n\n00:01.000 --> 00:02.000\n${'<'.repeat(1_500_000)}\n`;
  const t0 = Date.now();
  const out = S.vttToSrt(vtt);
  assert.ok(Date.now() - t0 < 2000, 'took too long');
  assert.ok(out.length < 2200);
  assert.ok(S.MAX_BYTES <= 2 * 1024 * 1024);
});
