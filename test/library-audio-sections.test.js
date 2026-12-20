'use strict';
// Audio library sections: registry rows get their kind from the file name and
// their audio library from the registry entry (or the one-off backfill), and
// the library shows Music, Audiobooks, Audio Stories and Audio apart. Nothing
// here may change an item's audience.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const itemStore = require('../item-store');
const backfill = require('../scripts/backfill-audio-library');
const { downgrade } = require('../scripts/library-downgrade-v7');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-audiolib-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const sectionsOf = (tree) => Object.fromEntries(tree.children.map((c) => [c.id, c]));

test('the registry import reads the kind from the file name and keeps the audience', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  const r = s.importRegistry({
    'yt:song': { filename: 'Band - Album(2014) - Song.m4a', at: 1, channel: null },
    'yt:clip': { filename: 'someone_-_clip.mp4', at: 2, channel: null },
    'yt:pic': { filename: 'someone_-_pic.jpeg', at: 3, channel: null },
    'yt:none': { filename: null, at: 4, channel: null },
    'yt:adult': { filename: 'x_-_y.opus', at: 5, channel: '18plus' },
  });
  assert.equal(r.added, 5);
  assert.equal(s.get('yt:song').kind, 'audio');
  assert.equal(s.get('yt:clip').kind, 'video');
  assert.equal(s.get('yt:pic').kind, 'image');
  assert.equal(s.get('yt:none').kind, null);
  assert.equal(s.get('yt:song').audience, 'unknown');
  assert.equal(s.get('yt:adult').audience, 'adult');
});

test('rows imported before the kind existed are filled on the next import, without touching a known kind', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  // As the old import wrote them: no kind. One was classified general by hand.
  const a = s.upsert({ key: 'yt:a', filename: 'A - B(2020) - C.opus', audience: 'unknown', origin: 'registry' });
  const b = s.upsert({ key: 'yt:b', filename: 'clip.m4a', kind: 'video', audience: 'unknown', origin: 'registry' });
  s.classifyItems([a.id], 'general');
  const registry = {
    'yt:a': { filename: 'A - B(2020) - C.opus', at: 1, channel: null },
    'yt:b': { filename: 'clip.m4a', at: 2, channel: null },
  };
  const r = s.importRegistry(registry);
  assert.deepEqual(r, { registryItems: 2, added: 0, tightened: 0, filled: 1 });
  assert.equal(s.get('yt:a').kind, 'audio');
  assert.equal(s.get('yt:a').audience, 'general', 'the hand classification stays');
  assert.equal(s.get('yt:b').kind, 'video', 'a known kind is never overwritten');
  assert.equal(s.importRegistry(registry).filled, 0, 'a second import changes nothing');
  assert.equal(b.id, s.get('yt:b').id);
});

test('the audio library comes from the registry entry; unknown values and non-audio rows get none', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  s.importRegistry({
    'yt:story': { filename: 'Show/Story.m4a', at: 1, channel: null, lib: 'stories' },
    'yt:book': { filename: 'Author/Book', at: 2, channel: null, lib: 'audiobooks' },
    'yt:kid': { filename: 'Kid - Song.opus', at: 3, channel: null, lib: 'kids' },
    'yt:odd': { filename: 'odd.opus', at: 4, channel: null, lib: '../etc' },
    'yt:arr': { filename: 'arr.opus', at: 5, channel: null, lib: ['stories'] },
    'yt:vid': { filename: 'v.mp4', at: 6, channel: null, lib: 'music' },
  });
  assert.equal(s.get('yt:story').library, 'stories');
  // A book split into a folder of chapters has no extension and is still audio.
  assert.equal(s.get('yt:book').kind, 'audio');
  assert.equal(s.get('yt:book').library, 'audiobooks');
  assert.equal(s.get('yt:kid').library, 'kids');
  assert.equal(s.get('yt:odd').library, null);
  assert.equal(s.get('yt:arr').library, null);
  assert.equal(s.get('yt:vid').library, null);
  // A later entry never moves a row that already has a library.
  s.importRegistry({ 'yt:story': { filename: 'Show/Story.m4a', at: 1, channel: null, lib: 'audio' } });
  assert.equal(s.get('yt:story').library, 'stories');
});

test('the media tree puts audio in its own sections and Navidrome kids under Music', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  const mk = (key, filename, lib, audience = 'general') => {
    const row = s.upsert({ key, filename, audience, origin: 'registry' });
    if (lib) s.fillAudioLibrary(row.id, lib);
    return row;
  };
  // The Black Tongue case: a registry row with no kind and an .m4a name.
  const song = mk('yt:song', 'Black Tongue - Born Hanged Falsifier (Redux)(2014) - Fauxhammer.m4a', null);
  mk('yt:music', 'M - A(2000) - T.opus', 'music');
  mk('yt:kids', 'K - A(2020) - T.opus', 'kids');
  mk('yt:book', 'Book.m4b', 'audiobooks');
  mk('yt:story', 'Story.m4a', 'stories');
  mk('yt:other', 'Talk.mp3', 'audio');
  mk('yt:clip', 'clip.mp4', null);
  mk('yt:adult', 'adult.opus', 'stories', 'adult');

  const g = sectionsOf(s.library.mediaTree('general'));
  assert.deepEqual(
    Object.keys(g),
    ['shortis', 'videos', 'music', 'audiobooks', 'stories', 'audio', 'movies', 'photos'],
  );
  assert.equal(g.music.count, 3);
  assert.deepEqual(g.music.children.map((c) => [c.id, c.label, c.count]), [['music:kids', 'Kids', 1]]);
  assert.equal(g.audiobooks.count, 1);
  assert.equal(g.stories.count, 1);
  assert.equal(g.stories.label, 'Audio Stories');
  assert.equal(g.audio.count, 1);
  assert.equal(g.videos.count, 1, 'only the .mp4 is a video');

  const listed = s.library.listItems({ scope: 'general', node: 'music' }).items;
  const black = listed.find((i) => i.id === song.id);
  assert.equal(black.section, 'music');
  assert.equal(black.kind, 'audio');
  assert.equal(s.library.listItems({ scope: 'general', node: 'music:kids' }).items.length, 1);

  // 18+ audio has no section of its own; it stays out of every 18+ section too.
  const a = s.library.mediaTree('adult');
  assert.equal(a.children.reduce((n, c) => n + c.count, 0), 0);
});

test('a registry row with no kind can now be given a video format', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  const v = s.upsert({ key: 'yt:v', filename: 'long.mp4', audience: 'general', origin: 'registry' });
  const song = s.upsert({ key: 'yt:s', filename: 'song.opus', audience: 'general', origin: 'registry' });
  const r = s.library.setFormat({ scope: 'general', ids: [v.id, song.id], value: 'movie' });
  assert.deepEqual(r.skipped, [{ id: song.id, reason: 'only videos have a format' }]);
});

test('the backfill matches exact names, then loose ones, and leaves ambiguous and missing names alone', (t) => {
  const dir = tmpDir(t);
  const roots = {};
  for (const lib of ['music', 'kids', 'audiobooks', 'stories', 'audio']) roots[lib] = path.join(dir, lib);
  const put = (lib, rel) => {
    const f = path.join(roots[lib], rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '');
  };
  put('music', 'Band/Album(2014)/Band - Album(2014) - Song.m4a');
  put('kids', 'Kid/Kid - Tune.opus');
  put('stories', 'Show/The Story, Part One.opus');
  put('music', 'Twice/Same.opus');
  put('stories', 'Twice/Same.opus');
  put('music', 'Band/cover.jpg');
  // A link out of a library is not followed.
  fs.mkdirSync(path.join(dir, 'outside'));
  fs.writeFileSync(path.join(dir, 'outside', 'Linked.opus'), '');
  fs.mkdirSync(roots.audio, { recursive: true });
  fs.symlinkSync(path.join(dir, 'outside'), path.join(roots.audio, 'link'));

  const index = backfill.indexLibraries(roots);
  const rows = [
    { id: 1, filename: 'Band - Album(2014) - Song.m4a' },
    { id: 2, filename: 'Kid - Tune.opus' },
    { id: 3, filename: 'the story part one.m4a' },
    { id: 4, filename: 'Same.opus' },
    { id: 5, filename: 'Gone - Away.opus' },
    { id: 6, filename: 'Linked.opus' },
  ];
  const p = backfill.plan(rows, index);
  assert.deepEqual(p.sets, [
    { id: 1, lib: 'music', how: 'exact' },
    { id: 2, lib: 'kids', how: 'exact' },
    { id: 3, lib: 'stories', how: 'loose' },
  ]);
  assert.equal(p.counts.ambiguous, 1);
  assert.equal(p.counts.notFound, 2);
  assert.equal(backfill.looseName('Åsa — Låt (Live).opus'), 'åsalåtlive');
});

test('fillAudioLibrary never overwrites a library and never touches the audience', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  const row = s.upsert({ key: 'yt:x', filename: 'x.opus', audience: 'unknown', origin: 'registry' });
  assert.equal(s.fillAudioLibrary(row.id, 'stories'), true);
  assert.equal(s.fillAudioLibrary(row.id, 'music'), false);
  assert.equal(s.fillAudioLibrary(row.id, 'nope'), false);
  const after = s.get('yt:x');
  assert.equal(after.library, 'stories');
  assert.equal(after.kind, 'audio');
  assert.equal(after.audience, 'unknown');
  const vid = s.upsert({ key: 'yt:v', filename: 'v.mp4', kind: 'video', audience: 'unknown', origin: 'registry' });
  assert.equal(s.fillAudioLibrary(vid.id, 'music'), false, 'a video gets no audio library');
});

test('downgrade v7 -> v6 saves the libraries and the previous release opens the result', (t) => {
  const file = path.join(tmpDir(t), 'items.db');
  let s = itemStore.open(file);
  const row = s.upsert({ key: 'yt:x', filename: 'x.opus', audience: 'general', origin: 'registry' });
  s.fillAudioLibrary(row.id, 'stories');
  s.close();

  assert.deepEqual(downgrade(file), { version: 7, libraries: 1, applied: false });
  const r = downgrade(file, { apply: true });
  assert.equal(r.applied, true);
  assert.ok(fs.existsSync(r.copy));
  assert.deepEqual(JSON.parse(fs.readFileSync(r.json, 'utf8')).library, [{ id: row.id, library: 'stories' }]);

  const v6 = itemStore.__withMigrations(itemStore.__MIGRATIONS.slice(0, 6)).open(file);
  assert.equal(v6.db.pragma('user_version', { simple: true }), 6);
  assert.equal(v6.get('yt:x').kind, 'audio');
  assert.equal(v6.library.mediaTree('general').children.find((c) => c.id === 'music').count, 1);
  v6.close();
  assert.throws(() => downgrade(file), /not v7/);

  // Rolling forward again brings the column back, empty.
  s = itemStore.open(file);
  t.after(() => s.close());
  assert.equal(s.get('yt:x').library, null);
});
