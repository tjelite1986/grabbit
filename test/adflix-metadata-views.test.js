'use strict';
// Adflix metadata UI model + isolation (3.1.2): performer picture
// addressing, picker candidate shaping, the Metadata tab/route, and
// source-level pins that TPDB stays inside the 18+ Adflix page --
// nothing in the dashboard, general search or nav counters, the key
// read from the environment only, and no auto-apply path.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FLIX = require('../public/hub/adflix');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('performer picture address follows the server payload map', () => {
  const performers = {
    'Jane Example': { image: 'nfo', metaSource: null, override: null },
    'John Example': { image: 'actors', metaSource: null, override: null },
    'Tpdb Person': { image: 'override', metaSource: 'tpdb', override: { providerId: '1' } },
    'Override No Image': { image: null, metaSource: 'tpdb', override: { providerId: '2' } },
  };
  assert.equal(FLIX.performerImageUrl('Jane Example', performers),
    '/api/hub/adflix/performer-image?name=Jane%20Example');
  assert.equal(FLIX.performerImageUrl('Tpdb Person', performers),
    '/api/hub/adflix/performer-image?name=Tpdb%20Person');
  assert.equal(FLIX.performerImageUrl('Override No Image', performers), null,
    'an override without an image still falls back to the initial disc');
  assert.equal(FLIX.performerImageUrl('No Picture', performers), null);
  assert.equal(FLIX.performerImageUrl('Jane Example', null), null);
  assert.equal(FLIX.performerImageUrl('Jane Example', undefined), null);
});

test('metadata tab, route and aimed addresses', () => {
  assert.deepEqual(FLIX.sectionTabs('metadata').map((t) => [t.id, t.current]),
    [['home', false], ['films', false], ['studios', false], ['performers', false], ['genres', false], ['history', false], ['favourites', false], ['library', false], ['metadata', true]]);
  assert.deepEqual(FLIX.resolveSub(['metadata']), { view: 'metadata' });
  assert.equal(FLIX.metadataHref({ kind: 'film', target: 'adults/S/one.mp4' }),
    '#/adflix/metadata?kind=film&target=adults%2FS%2Fone.mp4');
  assert.equal(FLIX.metadataHref({ kind: 'performer', target: 'Jane Example' }),
    '#/adflix/metadata?kind=performer&target=Jane+Example');
  assert.equal(FLIX.metadataHref({}), '#/adflix/metadata?kind=film');
});

test('candidate view: heading, subline, match mark, proxied image', () => {
  const film = FLIX.candidateView({
    kind: 'scene', title: 'Night Shift', year: 2024, studio: 'Studio Example',
    match: 'full', image: '/api/hub/adflix/meta/candidate-image?url=x',
    actors: ['Jane Example'], plot: 'A synthetic plot.',
  });
  assert.equal(film.heading, 'Night Shift');
  assert.equal(film.subline, '2024 · Studio Example · Scene');
  assert.equal(film.mark, '✓');
  assert.match(film.image, /^\/api\/hub\/adflix\/meta\/candidate-image/);
  const person = FLIX.candidateView({
    kind: 'performer', name: 'Jane Example', nationality: 'Swedish',
    match: 'close', aliases: ['J. Example'],
  });
  assert.equal(person.heading, 'Jane Example');
  assert.equal(person.subline, 'Swedish · Performer');
  assert.equal(person.mark, '≈');
  assert.equal(person.image, null);
  assert.deepEqual(person.aliases, ['J. Example']);
  assert.equal(FLIX.candidateView(null).heading, 'Untitled');
  assert.equal(FLIX.metaSourceLabel('tpdb'), 'Metadata: TPDB');
  assert.equal(FLIX.metaSourceLabel(null), null);
});

test('hub wiring: picker confirms explicitly, pictures by priority', () => {
  const hub = read('public/hub/hub.js');
  assert.match(hub, /viewAdflixMetadata/, 'the metadata page exists');
  assert.match(hub, /\/api\/hub\/adflix\/meta\/search\?kind=/, 'search goes to the gated route');
  assert.match(hub, /\/api\/hub\/adflix\/meta\/confirm/, 'confirm is an explicit POST');
  assert.match(hub, /\/api\/hub\/adflix\/meta\/unlink/, 'unlink is offered');
  assert.match(hub, /Nothing is saved until you confirm one/,
    'the picker says search alone saves nothing');
  assert.match(hub, /TPDB search is not configured on the server\. Set TPDB_API_KEY/,
    'the not-configured state names the env var, not a key');
  assert.match(hub, /performerImage\(entry\.name\)/,
    'performer tiles use the performer picture');
  assert.match(hub, /coverUrl: filmCoverUrl\(entry\)/,
    'studio tiles keep the film-frame cover');
  assert.match(hub, /metaSource === 'tpdb'/, 'applied metadata is labelled on tiles');
});

test('isolation: TPDB lives only behind the Adflix gate', () => {
  for (const rel of ['public/hub/dashboard.js', 'nav-counters.js', 'hub.js']) {
    assert.ok(!/tpdb|theporndb/i.test(read(rel)), `${rel} mentions no TPDB`);
  }
  const server = read('server.js');
  const adflixBlock = server.slice(
    server.indexOf('// --- Adflix film library'),
    server.indexOf("app.get('/api/folders'"));
  assert.match(adflixBlock, /\/api\/hub\/adflix\/meta\/search/);
  assert.ok(!/tpdb/i.test(server.replace(adflixBlock, '')
    .replace(/const tpdb = require\('\.\/tpdb'\);/, '')),
  'no TPDB route or reference outside the Adflix block');
  // The key: environment only, in the provider module.
  const provider = read('tpdb.js');
  assert.match(provider, /env\.TPDB_API_KEY|TPDB_API_KEY.*process\.env|process\.env/);
  assert.ok(!/TPDB_API_KEY\s*=\s*['"]/.test(provider), 'no key literal is assigned');
  assert.ok(!/console\.(log|warn|error)/.test(provider), 'the provider logs nothing');
  assert.ok(!/Bearer|Authorization/.test(adflixBlock),
    'the Adflix routes build no auth header; only tpdb.js does');
  for (const rel of ['public/hub/hub.js', 'public/hub/adflix.js',
    'adflix-overrides.js', 'adflix-images.js']) {
    assert.ok(!/Bearer|Authorization/.test(read(rel)), `${rel} builds no auth header`);
  }
});
