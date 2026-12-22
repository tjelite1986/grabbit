'use strict';
// Adflix library manager (3.2.10): scan diff, status classification,
// missing queue workflow, in-film search/confirm plumbing, local
// edits, export and the route gate. Synthetic library only; TPDB is
// never configured here (stubbed provider for the search-kind unit),
// so no network request is made anywhere in this file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('../adflix-files');
const tpdb = require('../tpdb');
const FLIX = require('../public/hub/adflix');
const { boot } = require('./helpers/guard-server');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const json = (s, body) => ({
  method: 'POST',
  headers: { ...s.headers, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

function seedLibrary(root) {
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  // Complete film: nfo with everything + poster.
  put('adults/Studio Example/Night Shift/Night Shift.mp4', 'film-one');
  put('adults/Studio Example/Night Shift/Night Shift.nfo', `<movie>
    <title>Night Shift</title><premiered>2024-06-25</premiered>
    <plot>A synthetic plot.</plot><studio>Studio Example</studio>
    <genre>Drama</genre><actor><name>Jane Example</name></actor>
  </movie>`);
  put('adults/Studio Example/Night Shift/Night Shift-poster.jpg', 'poster');
  // Bare film: no metadata at all.
  put('adults/Studio Example/Bare Bones.mp4', 'film-two');
  // Unsupported container + unrecognised extras + orphans.
  put('adults/Studio Example/Old Format.mkv', 'film-three');
  put('adults/Studio Example/notes.txt', 'hello');
  put('adults/Studio Example/Gone Film.nfo', '<movie><title>Gone</title></movie>');
  put('adults/Studio Example/Gone Film-poster.jpg', 'orphan-poster');
  put('adults/Studio Example/Bare Bones.srt', 'subs');
  // Exact size+name duplicate hint (same name, same bytes, two folders).
  put('adults/Other Studio/Bare Bones.mp4', 'film-two');
  put('.posters/deadbeef.jpg', 'thumb');
  return flix;
}

test('cleanTitle strips studio, date and release tokens', () => {
  assert.equal(
    files.cleanTitle('Studio.Example.2024-06-25.Night.Shift.1080p.WEB-DL.x264.mp4', 'Studio Example'),
    'Night Shift');
  assert.equal(files.cleanTitle('Night Shift [WEBDL-720p].mp4'), 'Night Shift');
  assert.equal(files.cleanTitle('Bare_Bones.mp4'), 'Bare Bones');
});

test('scan lists everything on disk, bounded, symlinks skipped', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  fs.symlinkSync('/etc/passwd', path.join(flix, 'adults/Studio Example/link.mp4'));
  const { files: scanned, truncated } = await files.scanAllFiles(flix);
  assert.equal(truncated, false);
  const paths = scanned.map((f) => f.path);
  assert.ok(paths.includes('adults/Studio Example/Old Format.mkv'), 'unsupported listed');
  assert.ok(paths.includes('adults/Studio Example/notes.txt'), 'unrecognised listed');
  assert.ok(paths.includes('.posters/deadbeef.jpg'), 'system folder listed');
  assert.ok(!paths.some((p) => p.endsWith('link.mp4')), 'symlink not followed');
  assert.equal(scanned.find((f) => f.path.startsWith('.posters')).system, true);
  const bounded = await files.scanAllFiles(flix, { maxFiles: 3 });
  assert.equal(bounded.files.length, 3);
  assert.equal(bounded.truncated, true);
});

test('diffScans reports new, changed and removed', () => {
  const prev = {
    'a.mp4': { size: 10, mtime: 100 },
    'b.mp4': { size: 10, mtime: 100 },
    'c.mp4': { size: 10, mtime: 100 },
  };
  const now = [
    { path: 'a.mp4', size: 10, mtime: 100 },
    { path: 'b.mp4', size: 11, mtime: 100 },
    { path: 'd.mp4', size: 5, mtime: 200 },
  ];
  assert.deepEqual(files.diffScans(prev, now), {
    added: ['d.mp4'], changed: ['b.mp4'], removed: ['c.mp4'],
  });
});

test('status classification: complete, missing, unsupported, orphan, dupe hint', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const { files: scanned } = await files.scanAllFiles(flix);
  const film = {
    id: 'adults/Studio Example/Night Shift/Night Shift.mp4',
    title: 'Night Shift', studio: 'Studio Example', date: '2024-06-25',
    year: 2024, plot: 'A synthetic plot.', genres: ['Drama'],
    actors: ['Jane Example'], poster: 'x.jpg', thumb: null,
  };
  const rows = files.classifyFiles(scanned, {
    filmsById: new Map([[film.id, film]]),
    overrides: {},
    locals: {},
    probes: {},
    newPaths: new Set(['adults/Studio Example/Bare Bones.mp4']),
  });
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const complete = byPath.get(film.id);
  assert.equal(complete.meta.status, 'complete');
  assert.equal(complete.meta.completeness, 100);
  assert.ok(complete.meta.badges.includes('nfo'));
  const bare = byPath.get('adults/Studio Example/Bare Bones.mp4');
  assert.equal(bare.isNew, true);
  assert.equal(bare.duplicateHint, true, 'exact size+name hint');
  assert.ok(bare.meta.missing.includes('poster'));
  assert.ok(bare.meta.missing.includes('performers'));
  assert.ok(bare.meta.missing.includes('nfo'));
  assert.equal(bare.meta.fields.studio, true, 'folder studio counts');
  const mkv = byPath.get('adults/Studio Example/Old Format.mkv');
  assert.equal(mkv.meta.status, 'unsupported');
  assert.equal(mkv.playable, false);
  assert.equal(byPath.get('adults/Studio Example/Gone Film.nfo').orphan, true);
  assert.equal(byPath.get('adults/Studio Example/Gone Film-poster.jpg').orphan, true);
  assert.equal(byPath.get('adults/Studio Example/notes.txt').meta, null);
  const summary = files.completenessSummary(rows);
  assert.equal(summary.videos, 4);
  assert.equal(summary.complete, 1);
  assert.equal(summary.orphans, 2);
  assert.equal(summary.unsupported, 1);
});

test('metadataStatus layers local over TPDB over library', () => {
  const status = files.metadataStatus({
    film: { studio: 'Folder Studio', actors: [], genres: [], poster: null, thumb: null },
    override: { imageUrl: 'https://example.invalid/front.jpg', actors: ['A Example'], genres: ['Drama'], plot: 'P', date: '2024-01-01', studio: 'TPDB Studio' },
    local: { title: 'Edited', genres: ['Comedy'] },
    hasNfo: false,
  });
  assert.equal(status.fields.poster, true);
  assert.equal(status.fields.performers, true);
  assert.ok(status.badges.includes('tpdb'));
  assert.ok(status.badges.includes('override'));
  assert.deepEqual(status.missing, ['nfo']);
  assert.equal(status.completeness, 86);
});

test('queryFiles filters, sorts and paginates', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const { files: scanned } = await files.scanAllFiles(flix);
  const rows = files.classifyFiles(scanned, {});
  const videos = files.queryFiles(rows, { kind: 'video', sort: 'name', dir: 'asc' });
  assert.equal(videos.total, 4);
  assert.equal(videos.rows[0].name, 'Bare Bones.mp4');
  const searched = files.queryFiles(rows, { q: 'gone film' });
  assert.equal(searched.total, 2);
  const missingPoster = files.queryFiles(rows, { missing: 'poster' });
  assert.ok(missingPoster.rows.every((r) => r.meta.missing.includes('poster')));
  const page = files.queryFiles(rows, { perPage: 3, page: 2 });
  assert.equal(page.rows.length, 3);
  assert.equal(page.page, 2);
  assert.ok(page.pages >= 3);
  const clamped = files.queryFiles(rows, { perPage: 9999 });
  assert.equal(clamped.perPage, 200);
});

test('missing queue is worst-first and export carries the same rows', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const { files: scanned } = await files.scanAllFiles(flix);
  const rows = files.classifyFiles(scanned, {});
  const queue = files.missingQueue(rows, 'performers');
  assert.ok(queue.length >= 3);
  assert.ok(queue[0].meta.completeness <= queue[queue.length - 1].meta.completeness);
  const csv = files.exportMissing(rows, 'csv');
  assert.ok(csv.startsWith('path,name,folder,size,modified,status,completeness,missing'));
  assert.ok(csv.includes('Bare Bones.mp4'));
  const parsed = JSON.parse(files.exportMissing(rows, 'json'));
  assert.equal(parsed.count, files.missingQueue(rows, 'everything').length);
  assert.ok(parsed.files[0].missing.length > 0);
});

test('store: baseline scan, inbox accumulates, seen/dismiss, queue resume', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const store = files.createStore(path.join(root, 'adflix-library.json'));
  const first = await files.scanAllFiles(flix);
  store.recordScan(first.files);
  assert.deepEqual(store.inboxPaths(), [], 'first scan is the baseline');
  fs.writeFileSync(path.join(flix, 'adults/Studio Example/Fresh Film.mp4'), 'new');
  const second = await files.scanAllFiles(flix);
  const diff = store.recordScan(second.files);
  assert.deepEqual(diff.added, ['adults/Studio Example/Fresh Film.mp4']);
  assert.deepEqual(store.inboxPaths(), ['adults/Studio Example/Fresh Film.mp4']);
  // A rescan with nothing new keeps the inbox entry.
  store.recordScan(second.files);
  assert.equal(store.inboxPaths().length, 1);
  store.markSeen(['adults/Studio Example/Fresh Film.mp4']);
  assert.deepEqual(store.inboxPaths(), []);
  store.setQueue({ missing: 'poster', at: 'a/b.mp4', skipped: ['a/c.mp4'] });
  const reopened = files.createStore(path.join(root, 'adflix-library.json'));
  assert.equal(reopened.queue().at, 'a/b.mp4', 'queue position persists');
  assert.deepEqual(reopened.queue().skipped, ['a/c.mp4']);
  const local = store.setLocal('a/b.mp4', {
    title: 'Edited Title', genres: 'Drama, Comedy', actors: ['Jane Example'],
    date: '2024-02-03', plot: '<b>Plot</b> text', studio: 'Local Studio',
  });
  assert.deepEqual(local.genres, ['Drama', 'Comedy']);
  assert.equal(local.plot, 'Plot text');
  assert.equal(store.setLocal('a/b.mp4', { title: '  ' }), null, 'empty edit refused');
  assert.equal(store.clearLocal('a/b.mp4'), true);
});

test('probe parsing: tracks, resolution, broken flag', () => {
  const ok = files.parseProbe(JSON.stringify({
    format: { duration: '5400.5', format_name: 'mov,mp4' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'eng' } },
      { codec_type: 'subtitle', codec_name: 'mov_text', tags: { language: 'swe' } },
    ],
  }));
  assert.equal(ok.broken, false);
  assert.equal(ok.durationSec, 5400.5);
  assert.equal(ok.videoCodec, 'h264');
  assert.equal(ok.audio[0].language, 'eng');
  assert.equal(ok.subtitles[0].language, 'swe');
  assert.equal(files.parseProbe('{"streams":[]}').broken, true);
  assert.equal(files.parseProbe('not json').broken, true);
});

test('resolveInside refuses traversal', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'a.mp4'), 'x');
  assert.ok(files.resolveInside(root, 'a.mp4'));
  assert.equal(files.resolveInside(root, '../a.mp4'), null);
  assert.equal(files.resolveInside(root, '/etc/passwd'), null);
  assert.equal(files.resolveInside(root, 'a/../../etc/passwd'), null);
});

test('TPDB searchFilms honours the scene/movie toggle (stub fetch)', async () => {
  const seen = [];
  const provider = tpdb.createProvider({
    env: { TPDB_API_KEY: 'stub-key-for-tests' },
    fetchImpl: async (url) => {
      seen.push(new URL(url).pathname);
      return {
        ok: true, status: 200,
        json: async () => ({ data: [{ id: 'x1', title: 'Night Shift', date: '2024-06-25' }] }),
      };
    },
  });
  const scenes = await provider.searchFilms('Night Shift', { only: 'scene' });
  assert.deepEqual(seen, ['/scenes']);
  assert.equal(scenes.candidates[0].match, 'full');
  seen.length = 0;
  await provider.searchFilms('Night Shift', { only: 'movie' });
  assert.deepEqual(seen, ['/movies']);
  seen.length = 0;
  await provider.searchFilms('Night Shift');
  assert.deepEqual(seen.sort(), ['/movies', '/scenes']);
});

test('frontend model: library tab, labels, row view', () => {
  const tabs = FLIX.sectionTabs('library', { libraryNew: 3 });
  assert.equal(tabs.find((tab) => tab.id === 'library').label, 'Library (3 new)');
  assert.equal(tabs.find((tab) => tab.id === 'library').current, true);
  assert.deepEqual(FLIX.resolveSub(['library']), { view: 'library' });
  assert.equal(FLIX.libraryHref({ view: 'missing', missing: 'poster' }),
    '#/adflix/library?view=missing&missing=poster');
  assert.equal(FLIX.badgeLabel('missing-poster'), 'No poster');
  assert.equal(FLIX.statusLabel('broken'), 'Broken / unplayable');
  assert.equal(FLIX.formatBytes(1536), '1.5 KB');
  assert.equal(FLIX.queuePositionText(1, 5), '2 of 5');
});

test('version 3.2.10 and service-worker cache v55 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.10');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.10');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.10');
  assert.equal(lock.packages[''].version, '3.2.10');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v55';/);
});

test('library routes: gate, scan, files, inbox, queue, local edit, export', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3210-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = seedLibrary(root);
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });

  const list = await s.call('/api/hub/adflix/library/files?kind=video&sort=name&dir=asc');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 4);
  assert.equal(list.body.summary.completeness.videos, 4);
  assert.equal(list.body.summary.newCount, 0, 'baseline scan, empty inbox');
  const bare = list.body.rows.find((r) => r.path === 'adults/Studio Example/Bare Bones.mp4');
  assert.ok(bare.meta.missing.includes('poster'));
  assert.equal(bare.duplicateHint, true);

  // Add a file, rescan, and watch the diff + inbox.
  fs.writeFileSync(path.join(flix, 'adults/Studio Example/Fresh Film.mp4'), 'brand-new');
  const started = await s.call('/api/hub/adflix/library/scan', json(s, {}));
  assert.equal(started.status, 200);
  let scan = started.body.scan;
  for (let i = 0; i < 50 && scan.state === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    scan = (await s.call('/api/hub/adflix/library/scan/status')).body.scan;
  }
  assert.equal(scan.state, 'done');
  assert.equal(scan.diff.added, 1);
  const inbox = await s.call('/api/hub/adflix/library/inbox');
  assert.equal(inbox.body.total, 1);
  assert.equal(inbox.body.rows[0].cleanTitle, 'Fresh Film');
  assert.equal(inbox.body.tpdbConfigured, false);

  // Suggestion search without a key: honest not-configured, no request.
  const suggest = await s.call(
    `/api/hub/adflix/library/suggest?id=${encodeURIComponent('adults/Studio Example/Fresh Film.mp4')}`);
  assert.equal(suggest.status, 503);
  assert.equal(suggest.body.code, 'not-configured');

  // Bulk exact refuses anything that is not a single exact match.
  const bulk = await s.call('/api/hub/adflix/library/bulk-exact', json(s, {
    items: [{
      id: 'adults/Studio Example/Fresh Film.mp4',
      candidate: { providerId: 'x1', title: 'Fresh Film', match: 'close' },
    }],
  }));
  assert.equal(bulk.body.confirmed.length, 0);
  assert.equal(bulk.body.refused.length, 1);

  // Missing queue workflow: current, skip, resume.
  const missing = await s.call('/api/hub/adflix/library/missing?missing=poster');
  assert.equal(missing.status, 200);
  assert.ok(missing.body.total >= 2);
  assert.ok(missing.body.current.meta.missing.includes('poster'));
  const skippedPath = missing.body.current.path;
  await s.call('/api/hub/adflix/library/queue',
    json(s, { action: 'skip', missing: 'poster', at: skippedPath }));
  const afterSkip = await s.call('/api/hub/adflix/library/missing?missing=poster');
  assert.equal(afterSkip.body.skipped, 1);
  assert.notEqual(afterSkip.body.current.path, skippedPath);

  // In-film confirm applies immediately; unlink restores.
  const filmId = 'adults/Studio Example/Bare Bones.mp4';
  const confirm = await s.call('/api/hub/adflix/meta/confirm', json(s, {
    targetType: 'film', target: filmId,
    candidate: {
      providerId: 'stub-1', kind: 'scene', title: 'Bare Bones',
      date: '2024-01-02', studio: 'Studio Example', plot: 'Confirmed plot.',
      genres: ['Drama'], actors: ['Jane Example'],
      frontUrl: 'https://example.invalid/front.jpg', match: 'full',
    },
  }));
  assert.equal(confirm.status, 200);
  const films = await s.call('/api/hub/adflix');
  const confirmed = films.body.items.find((i) => i.id === filmId);
  assert.equal(confirmed.metaSource, 'tpdb');
  assert.equal(confirmed.plot, 'Confirmed plot.');

  // Local edit layers over the override and never writes the library.
  const before = fs.readFileSync(path.join(flix, filmId), 'utf8');
  const local = await s.call('/api/hub/adflix/library/file/local', json(s, {
    id: filmId,
    fields: { title: 'Bare Bones (local)', genres: 'Comedy', actors: 'John Example' },
  }));
  assert.equal(local.status, 200);
  const after = await s.call('/api/hub/adflix');
  const edited = after.body.items.find((i) => i.id === filmId);
  assert.equal(edited.title, 'Bare Bones (local)');
  assert.deepEqual(edited.genres, ['Comedy']);
  assert.equal(fs.readFileSync(path.join(flix, filmId), 'utf8'), before,
    'library file untouched');
  await s.call('/api/hub/adflix/library/file/local/clear', json(s, { id: filmId }));
  await s.call('/api/hub/adflix/meta/unlink', json(s, { targetType: 'film', target: filmId }));

  // File info + probe (ffprobe is /bin/false in the harness: broken).
  const info = await s.call(
    `/api/hub/adflix/library/file?id=${encodeURIComponent(filmId)}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.file.cleanTitle, 'Bare Bones');
  assert.equal(info.body.file.probe.broken, true);
  const traversal = await s.call(
    `/api/hub/adflix/library/file?id=${encodeURIComponent('../../etc/passwd')}`);
  assert.equal(traversal.status, 404);

  // Re-scan one file after it changes on disk.
  fs.writeFileSync(path.join(flix, filmId), 'film-two-longer');
  const rescan = await s.call('/api/hub/adflix/library/file/rescan', json(s, { id: filmId }));
  assert.equal(rescan.status, 200);
  assert.equal(rescan.body.changed, true);

  // Export downloads.
  const csv = await s.call('/api/hub/adflix/library/export?format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /adflix-missing-metadata\.csv/);
  assert.ok(csv.text.includes('Bare Bones.mp4'));
  const jsonExport = await s.call('/api/hub/adflix/library/export?format=json');
  assert.ok(JSON.parse(jsonExport.text).count >= 1);

  // Mark the inbox seen; summary reflects it.
  await s.call('/api/hub/adflix/library/inbox/seen', json(s, { all: true }));
  const summary = await s.call('/api/hub/adflix/library/summary');
  assert.equal(summary.body.summary.newCount, 0);
  assert.ok(summary.body.summary.recentlyAdded.length >= 1);
});

test('library routes 404 without a mounted library (18+ gate)', async (t) => {
  const s = await boot(t, { env: {} });
  for (const p of [
    '/api/hub/adflix/library/files',
    '/api/hub/adflix/library/summary',
    '/api/hub/adflix/library/inbox',
    '/api/hub/adflix/library/missing',
    '/api/hub/adflix/library/export?format=csv',
    '/api/hub/adflix/library/scan/status',
  ]) {
    const r = await s.call(p);
    assert.equal(r.status, 404, `${p} without a library`);
  }
  const scan = await s.call('/api/hub/adflix/library/scan', json(s, {}));
  assert.equal(scan.status, 404);
});
