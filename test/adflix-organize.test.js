'use strict';
// Adflix auto-organize (3.2.14): a studio change moves the video and
// its sidecars to <section>/<Studio>/<Base>/<Base>.<ext> under a
// Whisparr-style name, never overwrites, and every path-keyed store
// row follows the file. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const organize = require('../adflix-organize');
const adflixFiles = require('../adflix-files');
const adflixOverrides = require('../adflix-overrides');
const adflixState = require('../adflix-state');
const { thumbName, THUMB_DIR } = require('../adflix-library');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-organize-'));
process.on('exit', () => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
function library(files) {
  n += 1;
  const root = path.join(base, `lib${n}`);
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return root;
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const exists = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));

test('sceneBase builds the Whisparr-style name', () => {
  assert.equal(organize.sceneBase({ studio: 'Studio Example', date: '2026-12-02', title: 'Night Shift', height: 1080 }),
    'Studio Example - 2026-12-02 - Night Shift [WEBDL-1080p]');
  assert.equal(organize.sceneBase({ studio: 'Studio Example', title: 'Night Shift' }),
    'Studio Example - Night Shift');
  assert.equal(organize.sceneBase({ studio: 'Studio', date: 'soon', title: 'T', height: 576 }), 'Studio - T [WEBDL-576]');
  assert.equal(organize.sceneBase({ studio: '', title: 'T' }), null);
  assert.equal(organize.sceneBase({ studio: 'S', title: '  ' }), null);
});

test('safeSegment keeps letters of any script and drops what a path cannot hold', () => {
  assert.equal(organize.safeSegment('Åsa: Del 2/3 "x"?'), 'Åsa - Del 2 3 x');
  assert.equal(organize.safeSegment('...'), '');
  assert.equal(organize.safeSegment('..'), '');
  assert.equal(organize.safeSegment(' .hidden. '), 'hidden');
  const long = organize.safeSegment('ö'.repeat(300), 61);
  assert.ok(Buffer.byteLength(long) <= 61);
  assert.equal(long, 'ö'.repeat(30));
});

test('qualityTag follows the library spelling', () => {
  assert.equal(organize.qualityTag(720), '[WEBDL-720p]');
  assert.equal(organize.qualityTag(400), '[WEBDL-400]');
  assert.equal(organize.qualityTag(null), '');
  assert.equal(organize.qualityTag(-1), '');
});

test('an existing studio folder wins regardless of case', () => {
  const root = library({ 'adults/StudioExample/a.mp4': 'v' });
  assert.equal(organize.studioFolder(root, 'adults', 'studioexample'), 'StudioExample');
  assert.equal(organize.studioFolder(root, 'adults', 'New Studio'), 'New Studio');
});

test('planMove takes the sidecars but not another video with the same stem', () => {
  const root = library({
    'adults/inbox/clip one.mp4': 'video',
    'adults/inbox/clip one.webp': 'webp',
    'adults/inbox/clip one-poster.png': 'poster',
    'adults/inbox/clip one.nfo': 'nfo',
    'adults/inbox/clip one-2.mp4': 'other video',
    'adults/inbox/clip onex.jpg': 'unrelated',
  });
  const plan = organize.planMove(root, 'adults/inbox/clip one.mp4',
    { studio: 'Studio Example', date: '2026-12-02', title: 'Night Shift', height: 720 });
  const b = 'Studio Example - 2026-12-02 - Night Shift [WEBDL-720p]';
  assert.equal(plan.to, `adults/Studio Example/${b}/${b}.mp4`);
  assert.deepEqual(plan.moves.map((m) => m.to).sort(), [
    `adults/Studio Example/${b}/${b}-poster.png`,
    `adults/Studio Example/${b}/${b}.mp4`,
    `adults/Studio Example/${b}/${b}.nfo`,
    `adults/Studio Example/${b}/${b}.webp`,
  ]);
});

test('planMove refuses non-video files and reports a file already in place', () => {
  const root = library({ 'adults/S/S - T/S - T.mp4': 'v', 'adults/x.nfo': 'n' });
  assert.ok(organize.planMove(root, 'adults/x.nfo', { studio: 'S', title: 'T' }).error);
  assert.equal(organize.planMove(root, 'adults/S/S - T/S - T.mp4', { studio: 'S', title: 'T' }).same, true);
  assert.ok(organize.planMove(root, 'x.mp4', { studio: 'S', title: 'T' }).error);
});

test('executeMove moves video, sidecars and thumbnails and removes the empty scene folder', () => {
  const from = 'adults/Old/Old - T/Old - T.mp4';
  const thumb = thumbName(from).replace(/\.jpg$/, '');
  const root = library({
    [from]: 'video',
    'adults/Old/Old - T/Old - T.nfo': 'nfo',
    [`${THUMB_DIR}/${thumb}.jpg`]: 'thumb',
    [`${THUMB_DIR}/${thumb}_sb.jpg`]: 'sb',
  });
  const plan = organize.planMove(root, from, { studio: 'New', title: 'T' });
  const done = organize.executeMove(root, plan);
  assert.equal(done.ok, true);
  assert.equal(read(root, 'adults/New/New - T/New - T.mp4'), 'video');
  assert.equal(read(root, 'adults/New/New - T/New - T.nfo'), 'nfo');
  assert.equal(exists(root, from), false);
  assert.equal(done.emptied, 'adults/Old/Old - T');
  assert.equal(exists(root, 'adults/Old'), true, 'the studio folder itself stays');
  const newThumb = thumbName(plan.to).replace(/\.jpg$/, '');
  assert.equal(read(root, `${THUMB_DIR}/${newThumb}.jpg`), 'thumb');
  assert.equal(read(root, `${THUMB_DIR}/${newThumb}_sb.jpg`), 'sb');
  assert.equal(done.map[from], plan.to);
});

test('executeMove never overwrites: an existing target refuses the whole move', () => {
  const root = library({
    'adults/in/a.mp4': 'mine',
    'adults/in/a.webp': 'mine webp',
    'adults/S/S - T/S - T.webp': 'theirs',
  });
  const plan = organize.planMove(root, 'adults/in/a.mp4', { studio: 'S', title: 'T' });
  const done = organize.executeMove(root, plan);
  assert.equal(done.ok, false);
  assert.match(done.error, /already exists/);
  assert.equal(read(root, 'adults/in/a.mp4'), 'mine');
  assert.equal(read(root, 'adults/in/a.webp'), 'mine webp');
  assert.equal(read(root, 'adults/S/S - T/S - T.webp'), 'theirs');
  assert.equal(exists(root, 'adults/S/S - T/S - T.mp4'), false);
});

test('executeMove rolls back the links it made when one fails', () => {
  const root = library({ 'adults/in/a.mp4': 'v', 'adults/in/a.nfo': 'n' });
  const plan = organize.planMove(root, 'adults/in/a.mp4', { studio: 'S', title: 'T' });
  // A source that vanishes between plan and move makes the second link fail.
  fs.unlinkSync(path.join(root, 'adults', 'in', 'a.nfo'));
  const done = organize.executeMove(root, plan);
  assert.equal(done.ok, false);
  assert.equal(read(root, 'adults/in/a.mp4'), 'v');
  assert.equal(exists(root, 'adults/S/S - T/S - T.mp4'), false);
});

test('the files store carries every path-keyed row to the new path', () => {
  const file = path.join(base, 'files-store.json');
  const store = adflixFiles.createStore(file);
  const files = [{ path: 'adults/in/a.mp4', size: 1, mtime: 1 }, { path: 'adults/in/a.webp', size: 1, mtime: 1 }];
  store.recordScan([]);
  store.recordScan(files);
  store.setLocal('adults/in/a.mp4', { studio: 'S', title: 'T' });
  store.putProbe('adults/in/a.mp4', 1, 1, { height: 720 });
  store.setQueue({ at: 'adults/in/a.mp4', skipped: ['adults/in/a.mp4'] });
  store.renamePaths({ 'adults/in/a.mp4': 'adults/S/T/T.mp4', 'adults/in/a.webp': 'adults/S/T/T.webp' });
  const fresh = adflixFiles.createStore(file).all();
  assert.equal(fresh.locals['adults/S/T/T.mp4'].studio, 'S');
  assert.equal(fresh.locals['adults/in/a.mp4'], undefined);
  assert.equal(fresh.probes['adults/S/T/T.mp4'].result.height, 720);
  assert.ok(fresh.index['adults/S/T/T.webp']);
  assert.equal(fresh.index['adults/in/a.mp4'], undefined);
  assert.ok(fresh.inbox.includes('adults/S/T/T.mp4'));
  assert.equal(fresh.queue.at, 'adults/S/T/T.mp4');
  assert.deepEqual(fresh.queue.skipped, ['adults/S/T/T.mp4']);
});

test('overrides and watch state follow the film, and never clobber a row', () => {
  const ov = adflixOverrides.createStore(path.join(base, 'ov.json'));
  ov.confirmFilm('a.mp4', { providerId: 'scene-1', title: 'Night Shift', studio: 'S' });
  assert.equal(ov.renameFilm('a.mp4', 'b.mp4'), true);
  assert.equal(ov.film('b.mp4').providerId, 'scene-1');
  assert.equal(ov.film('a.mp4'), null);
  ov.confirmFilm('c.mp4', { providerId: 'scene-2', title: 'Other' });
  assert.equal(ov.renameFilm('b.mp4', 'c.mp4'), false);
  assert.equal(ov.film('c.mp4').providerId, 'scene-2');

  const st = adflixState.createStore(path.join(base, 'st.json'));
  st.update('a.mp4', { favourite: true });
  assert.equal(st.renameFilm('a.mp4', 'b.mp4'), true);
  assert.equal(st.get('b.mp4').favourite, true);
  assert.equal(st.get('a.mp4'), null);
});
