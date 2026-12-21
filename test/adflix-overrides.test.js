'use strict';
// Adflix TPDB overrides + remote image cache (3.1.2). The override
// store is the only thing a confirm writes, in the data dir, never in
// the read-only library; the image cache fetches through a stub and
// proves the bytes before anything is served. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const overrides = require('../adflix-overrides');
const images = require('../adflix-images');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-adflix-overrides-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const FILM_CANDIDATE = {
  provider: 'tpdb', kind: 'scene', providerId: 'scene-1',
  title: 'Night Shift', year: 2024, date: '2024-06-25',
  studio: 'Studio Example', plot: 'A synthetic plot.', runtime: 31,
  genres: ['Drama'], actors: ['Jane Example'],
  imageUrl: 'https://images.example.test/scenes/night-shift.jpg',
  match: 'full', // picker-only field: must not be stored
  evil: '<script>alert(1)</script>',
};
const PERFORMER_CANDIDATE = {
  provider: 'tpdb', kind: 'performer', providerId: 'perf-1',
  name: 'Jane Example', aliases: ['J. Example'], gender: 'Female',
  birthday: '1990-01-01', nationality: 'Swedish',
  imageUrl: 'https://images.example.test/people/jane.jpg',
};

test('confirm stores a sanitised override; unlink removes it', () => {
  const file = path.join(dir, 'adflix-overrides.json');
  const store = overrides.createStore(file, { now: () => '2026-12-20T22:00:00.000Z' });
  const row = store.confirmFilm('adults/Studio A/one.mp4', FILM_CANDIDATE);
  assert.equal(row.provider, 'tpdb');
  assert.equal(row.providerId, 'scene-1');
  assert.equal(row.savedAt, '2026-12-20T22:00:00.000Z');
  assert.equal(row.match, undefined, 'picker-only fields are dropped');
  assert.equal(row.evil, undefined, 'unknown fields are dropped');
  const prow = store.confirmPerformer('Jane Example', PERFORMER_CANDIDATE);
  assert.equal(prow.kind, 'performer');

  // The file on disk is the whole state, atomically written JSON.
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.version, 2, '3.2.8 front/back cover fields');
  assert.equal(onDisk.films['adults/Studio A/one.mp4'].title, 'Night Shift');
  assert.equal(onDisk.performers['Jane Example'].providerId, 'perf-1');

  // A fresh store over the same file reads it back.
  const reread = overrides.createStore(file);
  assert.equal(reread.film('adults/Studio A/one.mp4').studio, 'Studio Example');
  assert.equal(reread.performer('Jane Example').name, 'Jane Example');
  assert.equal(reread.film('adults/Studio A/other.mp4'), null);

  assert.equal(store.unlinkFilm('adults/Studio A/one.mp4'), true);
  assert.equal(store.unlinkFilm('adults/Studio A/one.mp4'), false,
    'unlinking twice is a plain no, not an error');
  assert.equal(store.film('adults/Studio A/one.mp4'), null);
  assert.equal(store.unlinkPerformer('Jane Example'), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')),
    { version: 2, films: {}, performers: {}, studios: {} });
});

test('a candidate naming no provider record confirms nothing', () => {
  const file = path.join(dir, 'empty.json');
  const store = overrides.createStore(file);
  assert.equal(store.confirmFilm('a/b.mp4', { title: 'No id' }), null);
  assert.equal(store.confirmFilm('a/b.mp4', { providerId: 'x' }), null);
  assert.equal(store.confirmFilm('', FILM_CANDIDATE), null);
  assert.equal(store.confirmPerformer('Jane Example', null), null);
  assert.equal(fs.existsSync(file), false, 'nothing was written');
});

test('sanitising caps fields and refuses non-https images', () => {
  const row = overrides.sanitiseFilmOverride({
    providerId: 'x', title: 'T', year: 1800, date: 'not a date',
    runtime: -5, imageUrl: 'http://insecure.example.test/a.jpg',
    plot: '<b>bold</b> claim', genres: ['A', 'A', 42, ''],
  }, 'now');
  assert.equal(row.year, null);
  assert.equal(row.date, null);
  assert.equal(row.runtime, null);
  assert.equal(row.imageUrl, null);
  assert.equal(row.plot, 'bold claim');
  assert.deepEqual(row.genres, ['A']);
});

test('a damaged or foreign file degrades to usable entries only', () => {
  assert.deepEqual(overrides.normalise(null),
    { version: 2, films: {}, performers: {}, studios: {} });
  assert.deepEqual(overrides.normalise('junk'),
    { version: 2, films: {}, performers: {}, studios: {} });
  const out = overrides.normalise({
    version: 99,
    films: {
      'a/b.mp4': FILM_CANDIDATE,
      'a/c.mp4': { title: 'no id' },
    },
    performers: { 'Jane Example': PERFORMER_CANDIDATE, Bad: 42 },
  });
  assert.deepEqual(Object.keys(out.films), ['a/b.mp4']);
  assert.deepEqual(Object.keys(out.performers), ['Jane Example']);
});

// --- image cache -----------------------------------------------------------

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);

function imageStub(body, { status = 200, headers = {} } = {}, calls = []) {
  return async (url, opts) => {
    calls.push({ url: String(url), opts });
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => headers[k.toLowerCase()] || null },
      body: new Response(body).body,
      arrayBuffer: async () => { throw new Error('the cache must stream, not buffer'); },
    };
  };
}

test('sniffImage knows the four formats and refuses markup', () => {
  assert.equal(images.sniffImage(JPEG).ext, 'jpg');
  assert.equal(images.sniffImage(PNG).ext, 'png');
  assert.equal(images.sniffImage(Buffer.from('GIF89a......')).ext, 'gif');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
  assert.equal(images.sniffImage(webp).ext, 'webp');
  assert.equal(images.sniffImage(Buffer.from('<html>not an image</html>')), null);
  assert.equal(images.sniffImage(Buffer.alloc(4)), null);
  assert.equal(images.sniffImage(null), null);
});

test('the cache fetches once, verifies bytes, then serves from disk', async () => {
  const cacheDir = path.join(dir, 'image-cache');
  const calls = [];
  const cache = images.createImageCache(cacheDir, { fetchImpl: imageStub(JPEG, {}, calls) });
  const url = 'https://images.example.test/people/jane.jpg';
  const file = await cache.ensure(url);
  assert.ok(file.endsWith('.jpg'));
  assert.deepEqual(fs.readFileSync(file), JPEG);
  const again = await cache.ensure(url);
  assert.equal(again, file);
  assert.equal(calls.length, 1, 'the second read is the cache, not the network');
  assert.ok(calls[0].opts.signal, 'the fetch carries a timeout');
});

test('the cache refuses non-images, oversize and http failures', async () => {
  const cacheDir = path.join(dir, 'image-cache-2');
  const html = images.createImageCache(cacheDir,
    { fetchImpl: imageStub(Buffer.from('<html>error page</html>')) });
  await assert.rejects(html.ensure('https://images.example.test/x.jpg'),
    /not an image/);
  const big = images.createImageCache(cacheDir, {
    fetchImpl: imageStub(JPEG, { headers: { 'content-length': String(99 * 1024 * 1024) } }),
  });
  await assert.rejects(big.ensure('https://images.example.test/big.jpg'), /too large/);
  // No content-length (chunked): the stream is cut at the cap, not buffered.
  let pulled = 0;
  const endless = new ReadableStream({
    pull(c) { pulled += 1; c.enqueue(new Uint8Array(1024 * 1024).fill(0xff)); },
  });
  const chunked = images.createImageCache(cacheDir, {
    maxBytes: 4 * 1024 * 1024,
    fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: endless }),
  });
  await assert.rejects(chunked.ensure('https://images.example.test/endless.jpg'), /too large/);
  assert.ok(pulled <= 8, `the reader stopped near the cap (pulled ${pulled} MiB)`);
  const gone = images.createImageCache(cacheDir,
    { fetchImpl: imageStub(JPEG, { status: 404 }) });
  await assert.rejects(gone.ensure('https://images.example.test/gone.jpg'), /404/);
  assert.equal(fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).length : 0, 0,
    'nothing refused was cached');
});
