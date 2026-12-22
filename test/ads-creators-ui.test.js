'use strict';
// Grabbit 3.1 P5: Adshortis Creators (directory, creator page, person page).
// Pure helpers are unit-tested through the shared creators module; the ads
// module wiring is pinned statically, as the other ads hub checks do. No
// backend change: every call goes to the P1 gateway contract, and the held
// create/edit/avatar-upload rows stay uncalled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const adsJs = read('public/hub/ads/ads.js');
const CR = require('../public/hub/shared/creators');

const vm = (id, name, count, aliases = []) => CR.fromAdsCreator({ id, name, count, aliases });

test('P5 directory view-model: adult, labelled clips, foreign pictures dropped', () => {
  const a = CR.fromAdsCreator({
    id: 3, name: 'Synthetic One', count: 12,
    avatar: 'https://foreign.example/a.png', cover: '//foreign.example/c.png',
  });
  assert.equal(a.audience, 'adult');
  assert.equal(a.status, 'adult');
  assert.equal(a.href, '#/adshortis/creator/3');
  assert.deepEqual(a.counts.map((c) => [c.key, c.label, c.value]), [['clips', 'Clips in Adshortis', 12]]);
  assert.equal(a.avatarUrl, null);
  assert.equal(a.coverUrl, null);
  const b = CR.fromAdsCreator({ id: 4, name: 'Synthetic Two', avatar: '/api/ads/m/avatar/creator/4' });
  assert.equal(b.avatarUrl, '/api/ads/m/avatar/creator/4');
  assert.deepEqual(b.counts, []); // unreported count is omitted, never a fake zero
  assert.equal(b.following, null); // list rows report no follow state
});

test('P5 directory search runs over the loaded list, name and aliases, folded', () => {
  const list = [vm(1, 'Åsa Synthetic', 5, ['Asa Alias']), vm(2, 'Bert Synthetic', 9), vm(3, 'Cia Synthetic', 1)];
  assert.deepEqual(CR.searchCreators(list, 'asa').map((x) => x.id), [1]);
  assert.deepEqual(CR.searchCreators(list, 'ALIAS').map((x) => x.id), [1]);
  assert.deepEqual(CR.searchCreators(list, 'synthetic').map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(CR.searchCreators(list, '  ').map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(CR.searchCreators(list, 'nobody'), []);
});

test('P5 directory sort: most clips, name A-Z, upstream order kept', () => {
  const list = [vm(1, 'Bert Synthetic', 5), vm(2, 'Åsa Synthetic', 9), vm(3, 'Cia Synthetic', null)];
  assert.deepEqual(CR.sortCreators(list, 'clips').map((x) => x.id), [2, 1, 3]);
  assert.deepEqual(CR.sortCreators(list, 'name').map((x) => x.id), [2, 1, 3]);
  assert.deepEqual(CR.sortCreators(list, 'upstream').map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(list.map((x) => x.id), [1, 2, 3]); // input untouched
});

test('P5 creator detail follows redirect and merged_into to the survivor', async () => {
  const records = {
    1: { redirect: 2 },
    2: { id: 2, name: 'Old Synthetic', merged_into: 3 },
    3: { id: 3, name: 'Survivor Synthetic', following: true },
  };
  const got = await CR.followCreatorRedirects(1, async (id) => records[id]);
  assert.equal(got.id, 3);
  assert.equal(got.hops, 2);
  assert.equal(got.detail.name, 'Survivor Synthetic');
  const direct = await CR.followCreatorRedirects(3, async (id) => records[id]);
  assert.equal(direct.hops, 0);
});

test('P5 creator redirect loop and over-long chain stop instead of rendering', async () => {
  const loop = { 1: { redirect: 2 }, 2: { redirect: 1 } };
  await assert.rejects(CR.followCreatorRedirects(1, async (id) => loop[id]),
    (e) => e.code === 'redirect-loop');
  await assert.rejects(
    CR.followCreatorRedirects(1, async (id) => ({ redirect: id + 1 }), 3),
    (e) => e.code === 'redirect-loop');
});

test('P5 creator links are https-only, labelled and deduplicated', () => {
  const links = CR.httpsCreatorLinks([
    { kind: 'x', url: 'https://x.example/synthetic', label: 'X' },
    { kind: 'other', url: 'http://plain.example/', label: 'Plain' },
    { kind: 'other', url: 'javascript:alert(1)', label: null },
    { kind: 'site', url: 'https://x.example/synthetic', label: 'Again' },
    { kind: null, url: 'https://site.example/me', label: null },
    null,
  ]);
  assert.deepEqual(links, [
    { kind: 'x', url: 'https://x.example/synthetic', label: 'X' },
    { kind: '', url: 'https://site.example/me', label: 'site.example' },
  ]);
});

test('P5 clips cursors and follow toggle plan', () => {
  assert.equal(CR.cursorValue(42), 42);
  assert.equal(CR.cursorValue(-7), -7);
  assert.equal(CR.cursorValue(null), null);
  assert.equal(CR.cursorValue('42'), null);
  assert.equal(CR.cursorValue(1.5), null);
  assert.deepEqual(CR.followTogglePlan(false), { was: false, optimistic: true, method: 'POST' });
  assert.deepEqual(CR.followTogglePlan(true), { was: true, optimistic: false, method: 'DELETE' });
});

test('P5 directory, creator and person routes are built; held rows uncalled', () => {
  assert.match(adsJs, /profiles: \{ title: 'Profiles', draw: viewProfiles \}/);
  assert.match(adsJs, /creator: \{ title: 'Creator', id: numId, draw: viewCreator \}/);
  assert.match(adsJs, /person: \{ title: 'Person', id: numId, draw: viewPerson \}/);
  assert.match(adsJs, /\['profiles', 'Profiles'\]/);
  // Directory: shared tiles, honest loaded-list labelling, no fake paging.
  assert.match(adsJs, /CR\.creatorTileCard\(vm, \{ coverNode: coverNode\(vm\)/);
  assert.match(adsJs, /Search and sorting run over this loaded list/);
  assert.match(adsJs, /no server search or paging for this directory yet/);
  assert.match(adsJs, /call\('creators'\)/);
  // Creator page: shared header, follow endpoints, person, aliases, links.
  assert.match(adsJs, /CR\.universalProfile\(\{/);
  assert.match(adsJs, /call\(`creators\/\$\{finalId\}\/follow`, \{ method: plan\.method \}\)/);
  assert.match(adsJs, /call\(`persons\/\$\{vm\.person\.id\}`\)/);
  assert.match(adsJs, /CR\.aliasChips\(vm\)/);
  assert.match(adsJs, /CR\.httpsCreatorLinks\(detail\.links\)/);
  assert.match(adsJs, /CR\.followCreatorRedirects\(startId/);
  // Clips: cursor next/prev against the existing clips row, cap via GRID_PAGE.
  assert.match(adsJs, /q\.set\('creator', String\(finalId\)\)/);
  assert.match(adsJs, /q\.set\(dir, String\(cursor\)\)/);
  assert.match(adsJs, /'Previous'/);
  assert.match(adsJs, /'Next'/);
  // Avatar pictures only via the scoped route or adapter-passed paths.
  assert.match(adsJs, /avatar.creator/);
  // Held gateway rows stay held: no create/edit/avatar-upload/all calls.
  assert.doesNotMatch(adsJs, /creators\/all/);
  // The one PATCH is the genre row A1G (3.2.17); creator edit (X7) stays held.
  const patches = adsJs.match(/call\([^\n]*method: 'PATCH'/g) || [];
  assert.deepEqual(patches, ["call(`clips/${c.s.id}/genre`, { method: 'PATCH'"]);
  assert.doesNotMatch(adsJs, /creators\/\$\{[^}]+\}\/avatar/);
});

test('P5 feed creator links use the exact numeric id; lookup name stays in the body', () => {
  assert.match(adsJs, /numId\(cr\.id\)\n\s+\? h\('a', \{ class: 'ads-who-av', href: link\(`creator\/\$\{cr\.id\}`\)/);
  assert.match(adsJs, /call\('creators\/lookup', \{ method: 'POST', body: \{ name \} \}\)/);
  assert.doesNotMatch(adsJs, /link\(`creator\/\$\{cr\.name\}`\)/);
});

test('P5 isolation: creator views sit behind the linked-session gate', () => {
  const body = adsJs.slice(adsJs.indexOf('function body(r) {'), adsJs.indexOf('let root = null;'));
  assert.ok(body.indexOf('if (!S.session.linked) return viewLink();') < body.indexOf('return drawView'));
  // The shared file still names no module API, and no creator data is
  // written to browser storage by the new views.
  assert.doesNotMatch(read('public/hub/shared/creators.js'), /\/api\/(tik|egram|ads)\b/);
  const views = adsJs.slice(adsJs.indexOf('// --- Creators:'), adsJs.indexOf('// --- Views'));
  assert.doesNotMatch(views, /localStorage|sessionStorage/);
  assert.doesNotMatch(views, /hub\.toast\([^)]*count/);
});
