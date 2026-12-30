'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../audio-lang');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// The shape of a multi-language HLS source: audio renditions with vcodec
// "none" and no acodec, video-only formats without a language.
const info = {
  language: 'sv',
  formats: [
    { format_id: 'a-en', vcodec: 'none', language: 'en', format_note: 'Engelska' },
    { format_id: 'a-en-clear', vcodec: 'none', language: 'en-x-clear', format_note: 'Engelska (Tydligare tal)' },
    { format_id: 'a-sv-low', vcodec: 'none', language: 'sv', format_note: 'low' },
    { format_id: 'a-sv', vcodec: 'none', language: 'sv', format_note: 'Svenska, high' },
    { format_id: 'v-1080', vcodec: 'avc1', acodec: 'none', height: 1080, language: 'de' },
    { format_id: 'bad', vcodec: 'none', language: 'en][x' },
  ],
};

test('listAudioLangs: distinct audio languages, the source language first', () => {
  assert.deepEqual(A.listAudioLangs(info), [
    { lang: 'sv', name: 'Svenska' },
    { lang: 'en', name: 'Engelska' },
    { lang: 'en-x-clear', name: 'Engelska (Tydligare tal)' },
  ]);
});

test('listAudioLangs: no choice, no list', () => {
  assert.deepEqual(A.listAudioLangs({ formats: [{ vcodec: 'none', language: 'en' }, { acodec: 'aac', vcodec: 'avc1', language: 'en' }] }), []);
  assert.deepEqual(A.listAudioLangs({ formats: [{ vcodec: 'avc1', acodec: 'none', language: 'en' }, { vcodec: 'avc1', acodec: 'none', language: 'sv' }] }), []);
  assert.deepEqual(A.listAudioLangs(null), []);
  assert.deepEqual(A.listAudioLangs({ formats: 'x' }), []);
});

test('listAudioLangs: a quality word is not a track name', () => {
  const r = A.listAudioLangs({ formats: [
    { vcodec: 'none', language: 'en', format_note: 'medium' },
    { vcodec: 'none', language: 'fr', format_note: '128k' },
  ] });
  assert.deepEqual(r, [{ lang: 'en', name: null }, { lang: 'fr', name: null }]);
});

test('parseAudioLang accepts a plain tag only', () => {
  assert.equal(A.parseAudioLang('en'), 'en');
  assert.equal(A.parseAudioLang(' sv-x-tydligaretal '), 'sv-x-tydligaretal');
  for (const bad of ['', undefined, null, 'en]/b', '-en', 'en/b', 'en"', 'a'.repeat(36), ['en']]) {
    assert.equal(A.parseAudioLang(bad), null);
  }
});

test('videoFormat: unchanged without a language', () => {
  assert.equal(A.videoFormat(null, null), 'bv*+ba/b');
  assert.equal(A.videoFormat(1080, null), 'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b');
  assert.equal(A.videoFormat(1080, 'en]/b'), 'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b');
});

test('videoFormat: a language pins the audio track and never falls back to another', () => {
  assert.equal(A.videoFormat(null, 'en'), 'bv+ba[language=en]/b[language=en]');
  assert.equal(
    A.videoFormat(720, 'en'),
    'bv[height<=720]+ba[language=en]/b[height<=720][language=en]/bv+ba[language=en]/b[language=en]',
  );
  for (const alt of A.videoFormat(720, 'en').split('/')) assert.match(alt, /\[language=en\]/);
});

test('several languages: one merge, in the order picked, and only with --audio-multistreams', () => {
  assert.equal(A.parseAudioLang('sv, en,sv,x]y'), 'sv,en');
  assert.equal(A.parseAudioLang('a,b,c,d,e,f'), 'a,b,c,d');
  assert.equal(A.videoFormat(null, 'sv,en'), 'bv+ba[language=sv]+ba[language=en]');
  assert.equal(
    A.videoFormat(720, 'sv,en'),
    'bv[height<=720]+ba[language=sv]+ba[language=en]/bv+ba[language=sv]+ba[language=en]',
  );
  assert.deepEqual(A.multiArgs('sv,en'), ['--audio-multistreams']);
  assert.deepEqual(A.multiArgs('sv'), []);
  assert.deepEqual(A.multiArgs(null), []);
  assert.equal(A.first('sv,en'), 'sv');
  assert.equal(A.first(null), null);
  assert.equal(A.isMulti('sv,en'), true);
  assert.equal(A.isMulti('sv'), false);
  // An audio extraction is one track.
  assert.equal(A.audioFormat('en,sv'), 'ba[language=en]/b[language=en]');
});

test('audioFormat', () => {
  assert.equal(A.audioFormat(null), 'ba/b');
  assert.equal(A.audioFormat('en'), 'ba[language=en]/b[language=en]');
});

test('wiring: alang reaches every params-driven yt-dlp download', () => {
  const server = read('server.js');
  assert.match(server, /audioLang: AUDIO_LANG\.parseAudioLang\(req\.query\.alang\)/);
  assert.match(server, /audioLangs: Array\.isArray\(job\.audioLangs\) \? job\.audioLangs : \[\]/);
  // The server-library save and the audio extraction get the pick as given;
  // the paths that remux the file themselves get its first track only.
  assert.equal(server.match(/audioLang: params\.audioLang/g).length, 2);
  assert.equal(server.match(/audioLang: AUDIO_LANG\.first\(params\.audioLang\)/g).length, 3);
  assert.match(server, /\|\| AUDIO_LANG\.isMulti\(params\.audioLang\)\);/);
  assert.match(server, /\.\.\.AUDIO_LANG\.multiArgs\(opts\.audioLang\),/);
  assert.equal(server.match(/AUDIO_LANG\.videoFormat\(q, opts\.audioLang\)/g).length, 2);
  assert.equal(server.match(/AUDIO_LANG\.audioFormat\(opts\.audioLang\)/g).length, 2);
  assert.match(read('extractors/generic.js'), /job\.audioLangs = listAudioLangs\(info\)/);
});

test('hub sheet: alang is sent for one link, never for a batch', () => {
  const DL = require('../public/hub/download.js');
  const sheet = { ...DL.sheetDefaults({}), alang: 'en' };
  assert.equal(DL.sheetParams('server', sheet).params.alang, 'en');
  assert.equal(DL.sheetParams('navidrome', sheet).params.alang, 'en');
  assert.equal('alang' in DL.sheetParams('server', sheet, { batch: true }).params, false);
  assert.equal('alang' in DL.sheetParams('server', DL.sheetDefaults({})).params, false);
  assert.equal('alang' in DL.sheetParams('server', { ...sheet, alang: 'en]/b' }).params, false);
  // Several tracks: a server-library video only, the first pick elsewhere.
  const multi = { ...sheet, alang: 'sv,en,sv,a,b,c' };
  assert.equal(DL.sheetParams('server', multi).params.alang, 'sv,en,a,b');
  assert.equal(DL.sheetParams('smart', multi).params.alang, 'sv');
  assert.equal(DL.sheetParams('main', multi).params.alang, 'sv');
  assert.equal(DL.sheetParams('server', { ...multi, audioOnly: true }).params.alang, 'sv');
  assert.equal(DL.MAX_AUDIO_LANGS, A.MAX_PICK);
});
