'use strict';
// Grabbit 3.1 P3c: advanced download sheet + remaining Classic functions.
// The view model is pure (public/hub/download.js); hub.js wiring is pinned
// statically, the same way P3a/P3b pinned theirs. The server endpoints
// are the existing Classic ones - their own suites cover them (extra-args
// allowlist in guard-ytdlp-args, download params in download-params).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DL = require('../public/hub/download.js');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const hubCss = read('public/hub/hub.css');

const defaults = {
  dest: 'server', channel: 'main', navLib: 'kids', folder: 'videos',
  quality: '720', device: true, web: false, afmt: 'opus', aq: '192',
  container: 'mkv', smartRoute: false,
};

test('sheet defaults come from the P3b download defaults, extras off', () => {
  const sh = DL.sheetDefaults(defaults);
  assert.equal(sh.quality, '720');
  assert.equal(sh.container, 'mkv');
  assert.equal(sh.afmt, 'opus');
  assert.equal(sh.aq, '192');
  assert.equal(sh.navLib, 'kids');
  assert.equal(sh.device, true);
  // Classic's per-download extras start off/empty.
  for (const k of ['thumb', 'subs', 'split', 'audioOnly']) assert.equal(sh[k], false, k);
  for (const k of ['sponsor', 'cuts', 'xargs', 'at', 'title', 'creator', 'tags']) assert.equal(sh[k], '', k);
  // Junk defaults coerce back, never pass through.
  const junk = DL.sheetDefaults({ quality: '9999', container: 'avi', afmt: 'xyz', aq: 'loud', navLib: 'all' });
  assert.deepEqual(
    [junk.quality, junk.container, junk.afmt, junk.aq, junk.navLib],
    ['', 'mp4', 'm4a', '', 'main']);
});

test('server-library sheet sends Classic buildQuery parameters', () => {
  const sh = {
    ...DL.sheetDefaults(defaults),
    thumb: true, subs: true, sponsor: 'remove', cuts: '0:30-1:45',
    xargs: '--write-subs --sub-langs en', title: 'My title',
    creator: 'someone', tags: '#a #b',
    at: new Date(2_000_000_000_000).toISOString(),
  };
  const { params, error } = DL.sheetParams('server', sh, { now: 1_900_000_000_000 });
  assert.equal(error, undefined);
  assert.deepEqual(params, {
    quality: '720', container: 'mkv', thumb: '1', subs: '1',
    sponsor: 'remove', folder: 'videos', title: 'My title',
    creator: 'someone', tags: '#a #b', sections: '0:30-1:45',
    xargs: '--write-subs --sub-langs en', at: '2000000000000', device: '1',
  });
});

test('fields that do not apply to a destination are never sent', () => {
  const sh = {
    ...DL.sheetDefaults(defaults),
    thumb: true, subs: true, sponsor: 'mark', cuts: '0:01-0:02',
    split: true, title: 'T', creator: 'C', tags: '#x',
  };
  // Shorts: no container/embed/folder/cuts/split (plain mp4 import).
  const shorts = DL.sheetParams('main', sh).params;
  assert.deepEqual(Object.keys(shorts).sort(), ['creator', 'device', 'quality', 'tags', 'title']);
  // 18+ shorts: same shape, nothing extra leaks in.
  assert.deepEqual(DL.sheetParams('18plus', sh).params, shorts);
  // Smart routing: quality/title/creator/tags/device, no folder promise.
  const smart = DL.sheetParams('smart', { ...sh, cuts: '', split: false }).params;
  assert.deepEqual(Object.keys(smart).sort(), ['creator', 'device', 'quality', 'tags', 'title']);
  // Smart routing with a cut is refused with a reason, not silently sent.
  assert.match(DL.sheetParams('smart', sh).error, /smart routing cannot be combined/);
  // Audio-only server save: audio format/bitrate + sponsor, no quality.
  const audio = DL.sheetParams('server', { ...sh, audioOnly: true, cuts: '', split: false }).params;
  assert.equal(audio.audio, '1');
  assert.equal(audio.afmt, 'opus');
  assert.equal(audio.sponsor, 'mark');
  assert.equal(audio.quality, undefined);
  assert.equal(audio.container, undefined);
});

test('music and audiobook fields map onto the tag parameters', () => {
  const base = DL.sheetDefaults(defaults);
  const music = DL.sheetParams('navidrome', {
    ...base, musicTitle: 'Song', musicArtists: 'A, B', musicRelease: 'single',
    musicAlbum: 'Ignored', musicDate: '2024', musicGenres: 'Pop',
    title: 'no', creator: 'no', tags: '#no',
  }).params;
  assert.deepEqual(music, {
    afmt: 'opus', aq: '192', lib: 'kids', title: 'Song', artists: 'A, B',
    release: 'single', date: '2024', genres: 'Pop', device: '1',
  });
  const book = DL.sheetParams('audiobooks', {
    ...base, bookAuthor: 'Author', bookTitle: 'Book', bookPart: 'Part 1',
    bookDate: '2020', bookGenres: 'Fantasy', split: true,
  }).params;
  // Chapter splitting names each part itself: no part title is sent.
  assert.deepEqual(book, {
    afmt: 'opus', aq: '192', artists: 'Author', album: 'Book',
    date: '2020', genres: 'Fantasy', split: '1', device: '1',
  });
  const story = DL.sheetParams('stories', { ...base, bookAuthor: 'A', bookTitle: 'S', bookPart: 'Ep 1' }).params;
  assert.equal(story.title, 'Ep 1');
});

test('batch parameters drop the per-clip fields, keep the shared ones', () => {
  const sh = {
    ...DL.sheetDefaults(defaults),
    title: 'T', tags: '#x', cuts: '0:01-0:02', split: true,
    at: new Date(2_000_000_000_000).toISOString(), creator: 'C',
    musicTitle: 'Song',
  };
  const batch = DL.sheetParams('server', sh, { batch: true, now: 1_900_000_000_000 }).params;
  assert.deepEqual(Object.keys(batch).sort(), ['container', 'creator', 'folder', 'quality']);
  const musicBatch = DL.sheetParams('navidrome', sh, { batch: true }).params;
  assert.equal(musicBatch.lib, 'kids');
  assert.equal(musicBatch.title, undefined, 'a previous track title must not tag the batch');
});

test('an untouched sheet and empty fields send nothing extra', () => {
  // hub.js only asks for parameters once the sheet is opened; the model
  // side of that contract is that empty extras stay absent, so a clip's
  // tags are never cleared by an empty field and no schedule is invented.
  const sh = DL.sheetDefaults({ quality: '', container: 'mp4', afmt: 'm4a', aq: '', device: false });
  const { params } = DL.sheetParams('main', sh);
  assert.deepEqual(params, { device: '0' });
  const past = DL.sheetParams('server', { ...sh, at: '2000-01-01T00:00' }, { now: 1_900_000_000_000 }).params;
  assert.equal(past.at, undefined, 'a past schedule is not sent');
});

test('history rows: Classic kinds, filters, sort and search', () => {
  const items = [
    { id: '3', title: 'New clip', creator: 'ann', channel: 'main', filename: 'a.mp4', time: 3, sourceUrl: 'https://example.com/3' },
    { id: '2', title: 'Song', channel: 'navidrome/music', filename: 'b.opus', time: 2 },
    { id: '1', title: 'Old fail', channel: 'server', filename: 'c.mp4', time: 1, error: 'HTTP 404' },
    { id: '0', title: 'Pic', channel: 'elite/photos', filename: 'd.jpg', time: 0, sourceUrl: 'javascript:alert(1)' },
  ];
  assert.deepEqual(DL.historyRows(items).map((r) => r.id), ['3', '2', '1', '0']);
  assert.deepEqual(DL.historyRows(items, { sort: 'old' }).map((r) => r.id), ['0', '1', '2', '3']);
  assert.deepEqual(DL.historyRows(items, { filter: 'audio' }).map((r) => r.id), ['2']);
  assert.deepEqual(DL.historyRows(items, { filter: 'image' }).map((r) => r.id), ['0']);
  assert.deepEqual(DL.historyRows(items, { filter: 'failed' }).map((r) => r.id), ['1']);
  assert.deepEqual(DL.historyRows(items, { filter: 'video' }).map((r) => r.id), ['3'],
    'type filters list real saves only');
  assert.deepEqual(DL.historyRows(items, { q: 'ann' }).map((r) => r.id), ['3']);
  const rows = DL.historyRows(items);
  assert.equal(rows[0].where, 'saved');
  assert.equal(rows[2].where, 'failed');
  assert.equal(rows[3].sourceUrl, null, 'only http(s) source links are kept');
});

test('playlist rows carry the library switch and failure counters', () => {
  const row = DL.playlistRow({ id: 'p1', name: 'Mix', lib: 'kids', watch: true, exhausted: 2 });
  assert.equal(row.libLabel, 'Kids library');
  assert.equal(row.nextLib, 'main');
  assert.equal(row.exhausted, 2);
  const plain = DL.playlistRow({ id: 'p2', name: 'Old' });
  assert.equal(plain.lib, 'main');
  assert.equal(plain.nextLib, 'kids');
  assert.equal(plain.exhausted, 0);
});

test('site search rows keep only http(s) results', () => {
  const rows = DL.searchRows([
    { title: 'A', url: 'https://example.com/a', duration: 61, channel: 'chan', views: 1200 },
    { title: 'B', url: 'javascript:alert(1)' },
    null,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].duration, 61);
  assert.equal(rows[0].views, 1200);
});

test('full health groups mirror Classic verdicts', () => {
  const now = 1_900_000_000_000;
  const groups = DL.healthGroups({
    dests: [
      { label: 'shorts main (tikshortis)', exists: true, writable: true, entries: 2, free: 100, fstype: 'nfs', source: 'nas:/x' },
      { label: 'server adults', exists: false, writable: false, free: null },
      { label: 'navidrome music', exists: true, writable: false },
    ],
    tools: [
      { name: 'yt-dlp', version: '2026.01.01' },
      { name: 'gallery-dl', version: null },
      { name: 'ffmpeg', version: null },
    ],
    state: [
      { name: 'history.json', bytes: 10, rows: 2, snapshot: '2026-12-19' },
      { name: 'rules.json', bytes: 5, rows: null, snapshot: null },
      { name: 'broken.json', corrupt: true, damaged: 'does not parse' },
    ],
    backups: { days: 7, latest: null },
    registry: { damaged: true },
    items: { ok: true, schema: 4, items: 12 },
    cookies: [{ name: 'youtube.com', cookies: 3, expiresAt: now + 3 * 86400000, expired: false }],
    jobs: { active: 2, max: 2, waiting: 1, tracked: 5 },
    retry: { queued: 1, due: 0 },
    music: { scanning: false, lastScan: now - 3600000 },
    push: { enabled: false, subscriptions: 0 },
    watchdog: { idleSec: 120, maxSec: 7200 },
    memoryMb: 80,
    startedAt: now - 3600000,
  }, now);
  assert.deepEqual(groups.map((g) => g.title), ['Destinations', 'Tools', 'State files', 'Cookies', 'Service']);
  const [dests, tools, state, cookies, service] = groups;
  assert.equal(dests.rows[0].state, '');
  assert.match(dests.rows[0].value, /nfs · 2 items/);
  assert.equal(dests.rows[1].state, 'bad');
  assert.equal(dests.rows[2].value, 'read-only');
  assert.equal(tools.rows[1].state, 'warn', 'gallery-dl missing is a warning');
  assert.equal(tools.rows[2].state, 'bad');
  assert.equal(state.rows[0].state, '');
  assert.equal(state.rows[1].state, 'warn', 'no backup is a warning');
  assert.equal(state.rows[2].state, 'bad');
  assert.ok(state.rows.some((r) => r.label === 'daily snapshots' && r.state === 'warn'));
  assert.ok(state.rows.some((r) => r.label === 'downloaded registry' && r.state === 'bad'));
  assert.ok(state.rows.some((r) => r.label === 'item store' && /schema v4/.test(r.value)));
  assert.equal(cookies.rows[0].state, 'warn', 'expiring inside a week is a warning');
  assert.equal(service.rows.find((r) => r.label === 'jobs').state, 'warn');
  assert.equal(service.rows.find((r) => r.label === 'push').state, 'warn');
  assert.equal(DL.healthGroups(null), null);
});

test('supported sites list with Classic profile notes', () => {
  const { rows, ytdlp } = DL.siteRows({
    sites: [
      { domain: 'youtube.com', profiles: true },
      { domain: 'example.com', profiles: 'limited' },
      { domain: 'plain.example', profiles: false },
    ],
    ytdlp: 1700,
  });
  assert.deepEqual(rows.map((r) => [r.domain, r.note]), [
    ['example.com', 'single + profiles (limited)'],
    ['plain.example', 'single videos'],
    ['youtube.com', 'single + profiles'],
  ]);
  assert.equal(ytdlp, 1700);
  assert.equal(DL.siteRows({}).ytdlp, null);
});

test('hub.js wires the sheet, history, playlists, search, health and sites', () => {
  // Advanced sheet in the Add form, untouched = no parameters.
  assert.match(hubJs, /buildAdvancedSheet\(\(\) => select\.value, \(\) => input\.value\)/);
  assert.match(hubJs, /if \(!engaged\) return \{ params: \{\} \};/);
  assert.match(hubJs, /advSheet\.paramsFor\(d\.value, false\)/);
  assert.match(hubJs, /ctl\.sheet\.paramsFor\(d\.value, true\)/);
  assert.doesNotMatch(hubJs, /Advanced options in the classic view/);
  // Templates, folders, genres, music lookup, resolve prefill + rule.
  for (const text of [
    '/api/templates', '/api/templates/save?', '/api/templates/delete?id=',
    '/api/folders', '/api/genres', '/api/music-meta?', '/api/resolve?url=',
    'Extra yt-dlp arguments', 'SponsorBlock', 'Cut sections', 'Split by chapters',
    'Embed thumbnail', 'Embed subtitles', 'Schedule start (optional)',
    'Download to this device', 'Save under profile name', 'Hashtags',
  ]) assert.ok(hubJs.includes(text), text);
  // Device delivery with Classic's storage keys and key gate.
  assert.match(hubJs, /grabbit\.delivered\.v1/);
  assert.match(hubJs, /grabbit\.deliverKeys\.v1/);
  assert.match(hubJs, /maybeDeliverJob\(d\.job\)/);
  assert.match(hubJs, /rememberDeliverKey\(started\)/);
  // History actions in the Queue page.
  for (const text of [
    'Download history', '/api/history/delete', '/api/history/delete?id=',
    'adultParam(\'/api/history\')', 'Download again', 'Mark downloaded',
    'Clear the entire download list?',
  ]) assert.ok(hubJs.includes(text), text);
  // Mark/unmark in the batch list.
  assert.match(hubJs, /\/api\/downloaded\/\$\{it\.downloaded \? 'unmark' : 'mark'\}/);
  // Playlist library switch + failure counters.
  assert.match(hubJs, /\/api\/playlists\/lib\?/);
  assert.match(hubJs, /\/api\/playlists\/failures\/clear\?id=/);
  // Site search, full health, supported sites.
  assert.match(hubJs, /\/api\/search\?q=/);
  assert.match(hubJs, /Search sites/);
  assert.match(hubJs, /fullHealthCard\(\)/);
  assert.match(hubJs, /supportedSitesCard\(\)/);
  assert.match(hubJs, /api\('\/api\/sites'\)/);
  assert.match(hubJs, /Everything Classic does now lives in the Hub/);
});

test('download.js is in the shell, revalidated and loaded before hub.js', () => {
  const html = read('public/hub/index.html');
  const at = html.indexOf('<script src="/hub/download.js">');
  assert.ok(at > 0 && at < html.indexOf('<script src="/hub/hub.js">'));
  assert.match(read('public/sw.js'), /'\/hub\/download\.js'/);
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v65';/);
  assert.match(read('server.js'), /'download\.js',/);
  // Pure model: no fetching, no storage, no markup building.
  const src = read('public/hub/download.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /fetch\(|localStorage|sessionStorage|innerHTML/);
});

test('the P3c CSS wraps instead of overflowing at phone width', () => {
  assert.match(hubCss, /\.adv-grid \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(200px, 1fr\)\);/);
  assert.match(hubCss, /\.adv-pair \{ display: flex; flex-wrap: wrap;/);
  assert.match(hubCss, /\.site-search \{ display: flex; flex-wrap: wrap;/);
  assert.match(hubCss, /@media \(max-width: 560px\) \{\n  \.adv-grid \{ grid-template-columns: 1fr; \}/);
});

test('metadata lookup query: fields, channel and tags like Classic, free text alone', () => {
  const q = (o) => Object.fromEntries(new URLSearchParams(DL.musicMetaQuery(o)));
  // Fields filled: artist + title, the channel alongside, tags capped at 20.
  assert.deepEqual(
    q({ artist: ' Some Artist ', title: 'Some Song', channel: 'SOME ARTIST MUSIC', sourceTitle: 'x', tags: ['dnb', '', 'neurofunk'] }),
    { artist: 'Some Artist', title: 'Some Song', channel: 'SOME ARTIST MUSIC', tags: 'dnb;neurofunk' });
  const many = Array.from({ length: 30 }, (_, i) => `t${i}`);
  assert.equal(q({ title: 'Song', tags: many }).tags.split(';').length, 20);
  // No credit in the fields: the source title goes as q, never as title.
  assert.deepEqual(
    q({ channel: 'Chan', sourceTitle: 'Artist - Song (Official Video)' }),
    { channel: 'Chan', q: 'Artist - Song (Official Video)' });
  assert.deepEqual(
    q({ title: 'Artist - Song (Official Video)', channel: 'Chan', sourceTitle: 'Artist - Song (Official Video)' }),
    { channel: 'Chan', q: 'Artist - Song (Official Video)' });
  // An edited title is the user's own and goes as title.
  assert.deepEqual(q({ title: 'Song', sourceTitle: 'Artist - Song (Official Video)' }), { title: 'Song' });
  // Free text replaces fields and channel; the tags still ride along.
  assert.deepEqual(
    q({ query: ' Other Artist - Other Song ', artist: 'A', title: 'B', channel: 'C', sourceTitle: 'D', tags: ['pop'] }),
    { q: 'Other Artist - Other Song', tags: 'pop' });
  // Nothing to search for: no request at all, tags alone do not count.
  assert.equal(DL.musicMetaQuery({ tags: ['pop'] }), '');
  assert.equal(DL.musicMetaQuery(), '');
});

test('hub.js wires the automatic lookup and the free-text search box', () => {
  assert.match(hubJs, /DL\.musicMetaQuery\(\{/);
  assert.match(hubJs, /musicLookup\(\{ auto: true \}\)/);
  assert.match(hubJs, /musicLookedUpFor !== musicSourceFor/);
  // Enter in the search box must not submit the download form.
  assert.match(hubJs, /musicQuery\.addEventListener\('keydown'[\s\S]{0,120}e\.preventDefault\(\)/);
  assert.match(hubJs, /field\('musicQuery', 'Search for something else'/);
});
