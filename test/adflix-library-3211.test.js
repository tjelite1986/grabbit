'use strict';
// Adflix library hand-test fixes (3.2.12): tablet card layout, the
// literal "nullnull" queue card, orphan false positives, DVD and
// multi-part grouping, missing-queue order, playable-only
// completeness and filename cleaning. Synthetic library only; no
// network, TPDB never configured.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('../adflix-files');
const FLIX = require('../public/hub/adflix');
const { boot } = require('./helpers/guard-server');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const mk = (rel, size = 100, mtime = 1000) => {
  const segs = rel.split('/');
  const name = segs.pop();
  return {
    path: rel, name, folder: segs.join('/'),
    ext: name.split('.').pop().toLowerCase(),
    kind: files.kindOfFile(name), size, mtime, system: false,
  };
};
const byPath = (rows) => new Map(rows.map((r) => [r.path, r]));

test('orphans: copy suffix, quality tags and folder-per-film pair up', () => {
  const rows = files.classifyFiles([
    // Video renamed with a copy suffix; sidecars keep the plain stem.
    mk('adults/Studio Example/Film One/Film One (1).mp4'),
    mk('adults/Studio Example/Film One/Film One.nfo'),
    mk('adults/Studio Example/Film One/Film One.1080p.WEB-DL.x264-GRP-poster.jpg'),
    mk('adults/Studio Example/Film One/Film One-fanart.jpg'),
    // Folder-per-film: sidecar names differ from the video entirely.
    mk('adults/Studio Example/Film Two/renamed-release.mp4'),
    mk('adults/Studio Example/Film Two/Original Title.nfo'),
    mk('adults/Studio Example/Film Two/cover-art-poster.jpg'),
    // Shared folder: a leftover .nfo among several films is an orphan.
    mk('adults/Studio Example/Shared/Alpha.mp4'),
    mk('adults/Studio Example/Shared/Beta.mp4'),
    mk('adults/Studio Example/Shared/Gone Film.nfo'),
    mk('adults/Studio Example/Shared/Gone Film-poster.jpg'),
    mk('adults/Studio Example/Shared/Alpha.nfo'),
    // Artwork subfolder under a film folder pairs with the parent film.
    mk('adults/Studio Example/Film Three/Film Three.mp4'),
    mk('adults/Studio Example/Film Three/artwork/poster.jpg'),
    // A plain screenshot is a sidecar, never an orphan.
    mk('adults/Studio Example/Shared/still-01.jpg'),
  ]);
  const map = byPath(rows);
  const nfo = map.get('adults/Studio Example/Film One/Film One.nfo');
  assert.equal(nfo.orphan, false);
  assert.equal(nfo.paired, true);
  assert.equal(nfo.pairedWith, 'Film One (1).mp4');
  assert.equal(map.get('adults/Studio Example/Film One/Film One.1080p.WEB-DL.x264-GRP-poster.jpg').paired, true);
  assert.equal(map.get('adults/Studio Example/Film One/Film One-fanart.jpg').paired, true);
  assert.equal(map.get('adults/Studio Example/Film One/Film One (1).mp4').meta.fields.nfo, true,
    'paired .nfo counts for the film');
  assert.equal(map.get('adults/Studio Example/Film Two/Original Title.nfo').paired, true,
    'folder-per-film pairs despite different names');
  assert.equal(map.get('adults/Studio Example/Film Two/cover-art-poster.jpg').orphan, false);
  assert.equal(map.get('adults/Studio Example/Shared/Gone Film.nfo').orphan, true,
    'shared folder leftover stays an orphan');
  assert.equal(map.get('adults/Studio Example/Shared/Gone Film-poster.jpg').orphan, true);
  assert.equal(map.get('adults/Studio Example/Shared/Alpha.nfo').pairedWith, 'Alpha.mp4');
  assert.equal(map.get('adults/Studio Example/Film Three/artwork/poster.jpg').paired, true);
  assert.equal(map.get('adults/Studio Example/Shared/still-01.jpg').orphan, false);
  const summary = files.completenessSummary(rows);
  assert.equal(summary.orphans, 2);
  assert.ok(summary.pairedSidecars >= 6, 'paired sidecars counted separately');
  assert.ok(summary.sidecars > summary.pairedSidecars);
});

test('DVD structure is one item titled from the parent folder', () => {
  const rows = files.classifyFiles([
    mk('adults/Studio Example/Dvd Film/VIDEO_TS/VIDEO_TS.IFO', 10),
    mk('adults/Studio Example/Dvd Film/VIDEO_TS/VIDEO_TS.BUP', 10),
    mk('adults/Studio Example/Dvd Film/VIDEO_TS/VTS_01_0.IFO', 10),
    mk('adults/Studio Example/Dvd Film/VIDEO_TS/VTS_01_1.VOB', 5000),
    mk('adults/Studio Example/Dvd Film/VIDEO_TS/VTS_01_2.VOB', 4000),
    mk('adults/Studio Example/Dvd Film/poster.jpg'),
    mk('adults/Studio Example/Dvd Film/movie.nfo'),
    mk('adults/Studio Example/Plain Film.mp4'),
  ]);
  const map = byPath(rows);
  const rep = rows.find((r) => r.groupType === 'dvd' && r.groupRepresentative);
  assert.equal(rep.displayName, 'Dvd Film');
  assert.equal(rep.searchTitle, 'Dvd Film', 'search query from folder, not VTS name');
  assert.equal(rep.meta.status, 'dvd');
  assert.equal(rep.groupCount, 5);
  assert.equal(map.get('adults/Studio Example/Dvd Film/poster.jpg').paired, true);
  assert.equal(map.get('adults/Studio Example/Dvd Film/movie.nfo').paired, true);
  const summary = files.completenessSummary(rows);
  assert.equal(summary.dvdItems, 1);
  assert.equal(summary.videos, 2, 'DVD counts once, not per VOB');
  assert.equal(summary.playableVideos, 1);
  assert.equal(summary.unsupported, 0, 'DVD is not unsupported noise');
  const listed = files.queryFiles(rows, { sort: 'name', dir: 'asc' });
  assert.equal(listed.total, 4, 'DVD members collapse to one row');
  const dvdRow = listed.rows.find((r) => r.groupType === 'dvd');
  assert.equal(dvdRow.size, 9030, 'grouped size is summed');
  assert.ok(dvdRow.groupMembers.includes('VTS_01_1.VOB'));
  assert.equal(files.queryFiles(rows, { q: 'vts_01_1' }).total, 1,
    'member names stay searchable');
  const queue = files.missingQueue(rows, 'everything');
  assert.equal(queue.filter((r) => r.groupType === 'dvd').length, 1,
    'one queue entry for the whole DVD');
  assert.equal(queue[queue.length - 1].groupType, 'dvd', 'DVD queues last');
});

test('CD1/CD2 and part1/part2 group as one item; a lone CD1 does not', () => {
  const rows = files.classifyFiles([
    mk('adults/Studio Example/Two Parter CD1.mp4'),
    mk('adults/Studio Example/Two Parter CD2.mp4'),
    mk('adults/Studio Example/Other Film.part1.mp4'),
    mk('adults/Studio Example/Other Film.part2.mp4'),
    mk('adults/Studio Example/Lone Disc CD1.mp4'),
  ]);
  const summary = files.completenessSummary(rows);
  assert.equal(summary.multipartItems, 2);
  assert.equal(summary.videos, 3);
  assert.equal(summary.playableVideos, 3);
  const reps = rows.filter((r) => r.groupType === 'multipart' && r.groupRepresentative);
  assert.deepEqual(reps.map((r) => r.displayName).sort(), ['Other Film', 'Two Parter']);
  assert.equal(files.queryFiles(rows, { kind: 'video' }).total, 3);
  assert.equal(files.missingQueue(rows, 'everything').length, 3,
    'one queue entry per multi-part film');
});

test('missing queue: playable recognised first, unsupported/DVD last or filtered', () => {
  const recognised = mk('adults/Studio Example/Known Film.mp4', 100, 3000);
  const rows = files.classifyFiles([
    mk('adults/Studio Example/Dvd Film/VIDEO_TS/VTS_01_1.VOB', 5000, 100),
    mk('adults/Studio Example/Old Format.mkv', 100, 200),
    mk('adults/Studio Example/Unknown Film.mp4', 100, 300),
    recognised,
    mk('adults/Studio Example/poster.jpg'),
  ], {
    filmsById: new Map([[recognised.path, {
      id: recognised.path, title: 'Known Film', studio: 'Studio Example',
      actors: [], genres: [], poster: null, thumb: null,
    }]]),
  });
  const queue = files.missingQueue(rows, 'everything');
  assert.deepEqual(queue.map((r) => r.displayName),
    ['Known Film.mp4', 'Unknown Film.mp4', 'Old Format.mkv', 'Dvd Film']);
  assert.deepEqual(files.missingQueue(rows, 'everything', { scope: 'playable' })
    .map((r) => r.displayName), ['Known Film.mp4', 'Unknown Film.mp4']);
  assert.deepEqual(files.missingQueue(rows, 'everything', { scope: 'unsupported' })
    .map((r) => r.displayName), ['Old Format.mkv', 'Dvd Film']);
  const summary = files.completenessSummary(rows);
  assert.equal(summary.playableVideos, 2,
    'completeness denominator is playable videos only');
  assert.equal(summary.sidecars, 1, 'images are sidecars, not missing videos');
  assert.ok(!queue.some((r) => r.kind === 'image'));
});

test('filename cleaning: site prefix, tags, date hint, non-Latin fallback', () => {
  assert.deepEqual(
    files.cleanTitleInfo('example.com - Night.Shift.2024-06-25.1080p.WEB-DL.x264-GRP.mp4', 'Studio Example'),
    { query: 'Night Shift', dateHint: '2024-06-25', source: 'filename' });
  assert.equal(files.cleanTitle('[example.net] Night Shift [720p].mp4'), 'Night Shift');
  assert.equal(files.cleanTitle('Night.Shift.25.06.2024.BluRay.x265.mkv'), 'Night Shift');
  assert.equal(files.cleanTitleInfo('Night Shift 25.06.2024.mp4').dateHint, '2024-06-25');
  assert.equal(files.cleanTitle('Two Parter CD2.mp4'), 'Two Parter');
  const folderFallback = files.cleanTitleInfo(
    '标题电影.mp4', 'Studio Example', 'adults/Studio Example/Folder Title');
  assert.equal(folderFallback.query, 'Folder Title');
  assert.equal(folderFallback.source, 'folder');
  const studioFallback = files.cleanTitleInfo('标题电影.mp4', 'Studio Example', '');
  assert.equal(studioFallback.query, 'Studio Example');
  assert.equal(studioFallback.source, 'studio');
  assert.equal(files.normalisedStem('Film One (1).nfo'),
    files.normalisedStem('Film One.1080p.WEB-DL.x264-GRP-poster.jpg'));
});

test('null rendering: model text helpers never print null/undefined', () => {
  assert.equal(FLIX.textOf(null), '');
  assert.equal(FLIX.textOf(undefined), '');
  assert.equal(FLIX.textOf('null'), '');
  assert.equal(FLIX.textOf('undefined'), '');
  assert.equal(FLIX.joinText([null, 'A', undefined, 'null', 'B']), 'A - B');
  assert.equal(FLIX.badgeLabel(null), '');
  assert.equal(FLIX.statusLabel(null), '');
  const view = FLIX.fileRowView({
    name: null, displayName: undefined, folder: null, title: null,
    studio: undefined, pairedWith: null, searchTitle: null, dateHint: null,
    meta: { status: null, completeness: null, badges: [null, undefined, 'dvd'] },
    probe: { durationSec: null, videoCodec: null, width: null, height: null },
  });
  for (const [key, value] of Object.entries(view)) {
    if (typeof value !== 'string') continue; // null data is fine; printed text is not
    assert.ok(!value.includes('null'), `${key} must not contain null`);
    assert.ok(!value.includes('undefined'), `${key} must not contain undefined`);
  }
  assert.deepEqual(view.badges, ['dvd']);
  assert.equal(view.completeness, null);
  assert.equal(view.completenessText, '');
  const hub = read('public/hub/hub.js');
  assert.ok(hub.includes('const replaceKids'), 'queue repaints filter null children');
  assert.ok(!hub.includes('workBody.replaceChildren('),
    'replaceChildren(null) printed the literal nullnull');
  assert.ok(!hub.includes('body.replaceChildren('));
  assert.ok(!hub.includes('`${current.cleanTitle}`'),
    'queue button label is null-safe');
});

test('responsive CSS: cards below 1100px, sticky-header table above', () => {
  const css = read('public/hub/hub.css');
  assert.match(css, /\.adflix-file-cards \{ display: grid;/);
  assert.match(css, /@media \(min-width: 1280px\) \{\s*\.adflix-file-listing \.adflix-file-cards \{ display: none; \}/);
  assert.match(css, /\.adflix-file-listing \.adflix-table-wrap \{ display: block; \}/);
  assert.match(css, /\.adflix-table-wrap \{\s*display: none;\s*overflow: auto;/,
    'horizontal scroll stays inside the table wrapper');
  assert.match(css, /\.adflix-file-table thead th \{[^}]*position: sticky;/);
  assert.match(css, /-webkit-line-clamp: 2;/, 'card filename clamps to two lines');
  assert.match(css, /\.adflix-file-thumb \{/);
  assert.match(css, /\.adflix-file-card \.adflix-badges \{ margin-left: 0; \}/);
  const hub = read('public/hub/hub.js');
  assert.ok(hub.includes("class: 'adflix-file-cards'"));
  assert.ok(hub.includes('filePosterThumb'));
  assert.ok(hub.includes('adflix-file-metadata'), 'metadata column is labelled');
});

test('version 3.2.12 and service-worker cache v57 are pinned together', () => {
  assert.equal(require('../version.js').VERSION, '3.2.12');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.12');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '3.2.12');
  assert.equal(lock.packages[''].version, '3.2.12');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v57';/);
});

test('library routes: grouped counts, queue scope, paired sidecars', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-lib3211-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flix = path.join(root, 'adflix');
  const put = (rel, body) => {
    const file = path.join(flix, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  put('adults/Studio Example/Plain Film.mp4', 'film');
  put('adults/Studio Example/Plain Film.nfo', '<movie><title>Plain Film</title></movie>');
  put('adults/Studio Example/Old Format.mkv', 'old');
  put('adults/Studio Example/Dvd Film/VIDEO_TS/VTS_01_1.VOB', 'vob-one');
  put('adults/Studio Example/Dvd Film/VIDEO_TS/VTS_01_0.IFO', 'ifo');
  put('adults/Studio Example/Dvd Film/poster.jpg', 'poster');
  put('adults/Studio Example/Two Parter CD1.mp4', 'part-one');
  put('adults/Studio Example/Two Parter CD2.mp4', 'part-two');
  const s = await boot(t, { env: { ADFLIX_LIBRARY: flix } });

  const list = await s.call('/api/hub/adflix/library/files?sort=name&dir=asc');
  assert.equal(list.status, 200);
  const comp = list.body.summary.completeness;
  assert.equal(comp.dvdItems, 1);
  assert.equal(comp.multipartItems, 1);
  assert.equal(comp.playableVideos, 2, 'plain film + two-parter');
  assert.equal(comp.unsupported, 1);
  assert.equal(comp.orphans, 0, 'poster/nfo sidecars are paired');
  assert.ok(comp.pairedSidecars >= 2);
  const dvdRow = list.body.rows.find((r) => r.groupType === 'dvd');
  assert.equal(dvdRow.displayName, 'Dvd Film');
  assert.equal(dvdRow.searchTitle, 'Dvd Film');
  assert.equal(list.body.rows.filter((r) => r.groupType === 'multipart').length, 1);

  const playable = await s.call('/api/hub/adflix/library/missing?scope=playable');
  assert.equal(playable.status, 200);
  assert.equal(playable.body.scope, 'playable');
  assert.ok(playable.body.current.playable, 'queue starts on a playable film');
  assert.equal(playable.body.queueCounts.unsupported, 2, 'mkv + DVD wait separately');
  const unsupported = await s.call('/api/hub/adflix/library/missing?scope=unsupported');
  assert.equal(unsupported.body.total, 2);
  assert.ok(!unsupported.body.current.playable);

  const info = await s.call(
    `/api/hub/adflix/library/file?id=${encodeURIComponent(dvdRow.path)}&probe=0`);
  assert.equal(info.status, 200);
  assert.equal(info.body.file.cleanTitle, 'Dvd Film');
  assert.equal(info.body.file.groupType, 'dvd');
});
