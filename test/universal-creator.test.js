'use strict';
// Grabbit 3.1.1 Universal Creator Experience: shared profile component
// contract (U2), header/tab rules (U3), media grid helpers (U4) and
// verified-link combining (U5). Pure helpers run directly; DOM adoption is
// pinned statically per entry, as in the earlier creator suites. Synthetic
// fixtures only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CR = require('../public/hub/shared/creators');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('U2: universal tab model shows declared tabs only, unavailable with reason', () => {
  const m = CR.universalTabModel({
    videos: { label: 'Clips', count: 12 },
    photos: { available: false, reason: 'clips only.' },
    accounts: true,
    info: true,
  }, 'photos');
  assert.deepEqual(m.tabs.map((t) => t.key), ['photos', 'videos', 'accounts', 'info']);
  assert.equal(m.tabs[0].available, false);
  assert.equal(m.tabs[0].reason, 'clips only.');
  assert.equal(m.tabs[1].label, 'Clips');
  assert.equal(m.tabs[1].count, 12);
  // An unavailable or undeclared active tab falls to the first usable tab.
  assert.equal(m.active, 'videos');
  assert.equal(CR.universalTabModel({ all: true }, 'videos').active, 'all');
  assert.equal(CR.universalTabModel({}, 'all').active, null);
  assert.deepEqual(CR.universalTabModel({ info: false }).tabs,
    [{ key: 'info', label: 'Info', available: false, reason: null, count: null }]);
});

test('U2: every creator entry renders through universalProfile', () => {
  const hub = read('public/hub/hub.js');
  const tik = read('public/hub/tik/tik.js');
  const social = read('public/hub/social/social.js');
  const ads = read('public/hub/ads/ads.js');
  // Manage Profile detail + Adflix studio/performer live in hub.js.
  assert.ok((hub.match(/CR\.universalProfile\(/g) || []).length >= 2, 'hub: profile + adflix');
  // TikShortis profile + person.
  assert.ok((tik.match(/CR\.universalProfile\(/g) || []).length >= 2, 'tik: profile + person');
  // Social creator.
  assert.ok((social.match(/CR\.universalProfile\(/g) || []).length >= 1, 'social creator');
  // Adshortis creator + person.
  assert.ok((ads.match(/CR\.universalProfile\(/g) || []).length >= 2, 'ads: creator + person');
  // No entry keeps its own creatorHeader copy; the header lives in shared.
  for (const [name, src] of [['hub', hub], ['tik', tik], ['social', social], ['ads', ads]]) {
    assert.doesNotMatch(src, /CR\.creatorHeader\(/, `${name} must not bypass the universal component`);
  }
  const shared = read('public/hub/shared/creators.js');
  assert.match(shared, /function universalProfile\(/);
  assert.match(shared, /creatorHeader\(vm, \{/);
  // Isolation: the shared file names no module API and fetches nothing.
  assert.doesNotMatch(shared, /\/api\/(tik|egram|ads|hub)\b/);
  assert.doesNotMatch(shared, /\bfetch\(/);
});

test('U2: entry context is preserved (routes, back, filters, players)', () => {
  const hub = read('public/hub/hub.js');
  const tik = read('public/hub/tik/tik.js');
  const social = read('public/hub/social/social.js');
  const ads = read('public/hub/ads/ads.js');
  assert.match(hub, /'← All profiles'/);
  assert.match(hub, /tileQuery\.set\('studio', name\)/);
  assert.match(tik, /All handles of this person/);
  assert.match(tik, /lengthControls\(r\)/);
  assert.match(social, /\['all', 'All'\], \['posts', `Published/);
  assert.match(social, /lane === 'review'/);
  assert.match(ads, /CR\.followCreatorRedirects\(startId/);
  assert.match(ads, /q\.set\('creator', String\(finalId\)\)/);
});

test('U3: header model labels stats, handle, source; never invents follow', () => {
  const social = CR.universalHeaderModel(
    CR.fromSocialCreator({ handle: 'anna', display_name: 'Anna Example', bio: 'Synthetic bio', post_count: 3, follower_count: 9, following: true }),
    { accounts: true });
  assert.equal(social.handleLine, '@anna');
  assert.equal(social.sourceLabel, 'Social & Photos');
  assert.equal(social.description, 'Synthetic bio');
  assert.deepEqual(social.stats.map((x) => x.label),
    ['Posts in Social & Photos', 'Followers in Social & Photos']);
  assert.equal(social.following, true);
  // No follow state reported -> null, and no stats are invented or summed.
  const studio = CR.universalHeaderModel(CR.fromAdflixStudio({ name: 'Studio Example', films: 4, related: [] }));
  assert.equal(studio.following, null);
  assert.deepEqual(studio.stats, [{ value: 4, label: 'Films in Adflix', title: 'Films in the Adflix library on this server, not downloads' }]);
  const bare = CR.universalHeaderModel(CR.fromTikCreator({ name: 'bert' }), { stats: [{ value: NaN, label: 'x' }, { value: -1, label: 'y' }] });
  assert.deepEqual(bare.stats, []);
  assert.equal(bare.handleLine, null); // name already is the handle
  // Unclassified stays unclassified in the header model.
  assert.equal(CR.universalHeaderModel(CR.fromSocialCreator({ handle: 'x', limited: true })).audience, 'unknown');
});

test('U3: follow controls only where the source supports them', () => {
  assert.match(read('public/hub/social/social.js'), /followNode: follow,/);
  assert.match(read('public/hub/ads/ads.js'), /followNode: followBtn,/);
  // TikShortis/Adflix/Hub pass no followNode: no fake follow button.
  assert.doesNotMatch(read('public/hub/tik/tik.js'), /followNode/);
  assert.doesNotMatch(read('public/hub/hub.js'), /followNode/);
});

test('U4: media item model carries only reported kind/source/duration/seen', () => {
  const img = CR.mediaItemModel({ id: 1, kind: 'image', site: 'example', time: 2, width: 800, height: 600 });
  assert.equal(img.kind, 'image');
  assert.equal(img.sourceLabel, 'example');
  assert.equal(img.duration, null);
  assert.equal(img.seen, null); // unknown, never guessed
  assert.equal(img.aspect, 800 / 600);
  const clip = CR.mediaItemModel({ id: 2, kind: 'video', duration: 65, viewer_seen: true });
  assert.equal(clip.seen, true);
  assert.equal(CR.clockText(65), '1:05');
  assert.equal(CR.clockText(3661), '1:01:01');
  assert.equal(CR.clockText(NaN), null);
  assert.equal(CR.normaliseLayout('portrait'), 'portrait');
  assert.equal(CR.normaliseLayout('wide'), 'original');
});

test('U4: source/type/seen/sort filters over loaded items, stable, no widening', () => {
  const items = [
    CR.mediaItemModel({ id: 1, kind: 'image', site: 'a', time: 2, title: 'Beta' }),
    CR.mediaItemModel({ id: 2, kind: 'video', site: 'b', duration: 65, seen: true, time: 3, title: 'Alpha' }),
    CR.mediaItemModel({ id: 3, kind: 'video', site: 'a', duration: 5, seen: false, time: 1, title: 'Gamma' }),
  ];
  assert.deepEqual(CR.filterMediaItems(items, { kind: 'video' }).map((x) => x.key), ['2', '3']);
  assert.deepEqual(CR.filterMediaItems(items, { source: 'a' }).map((x) => x.key), ['1', '3']);
  assert.deepEqual(CR.filterMediaItems(items, { seen: 'unseen' }).map((x) => x.key), ['3']);
  assert.deepEqual(CR.filterMediaItems(items, { seen: 'seen' }).map((x) => x.key), ['2']);
  assert.deepEqual(CR.filterMediaItems(items, { sort: 'duration' }).map((x) => x.key), ['2', '3', '1']);
  assert.deepEqual(CR.filterMediaItems(items, { sort: 'title' }).map((x) => x.key), ['2', '1', '3']);
  assert.deepEqual(CR.filterMediaItems(items, { sort: 'old' }).map((x) => x.key), ['3', '1', '2']);
  assert.deepEqual(items.map((x) => x.key), ['1', '2', '3']); // input untouched
  assert.deepEqual(CR.mediaSources(items), [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }]);
});

test('U4: every entry grid uses the unified layout controls', () => {
  for (const f of ['public/hub/hub.js', 'public/hub/tik/tik.js', 'public/hub/social/social.js', 'public/hub/ads/ads.js']) {
    assert.match(read(f), /CR\.universalMediaControls\(/, f);
    assert.match(read(f), /CR\.applyMediaLayout\(/, f);
  }
  const css = read('public/hub/shared/creators.css');
  assert.match(css, /data-u-layout="portrait"/);
  assert.match(css, /data-u-layout="square"/);
  assert.match(css, /data-u-layout="original"/);
  // Honest filter scope labels.
  assert.match(read('public/hub/ads/ads.js'), /Sort runs over this loaded page only/);
  assert.match(read('public/hub/social/social.js'), /Photos\/Videos filter the loaded posts/);
  assert.match(read('public/hub/hub.js'), /CR\.folderSourceNote\(/);
  assert.match(read('public/hub/shared/creators.js'), /name-matched library files, not verified links/);
});

test('U5: combined media only from verified, same-audience groups, deduped', () => {
  const groups = [
    { id: 'a', label: 'A', audience: 'adult', verified: true, items: [{ key: '1', libraryKey: 'lib:1' }, { key: '2' }] },
    { id: 'b', label: 'B', audience: 'adult', verified: true, items: [{ key: 'x', libraryKey: 'lib:1' }, { key: '3' }] },
    { id: 'c', label: 'C', audience: 'general', verified: true, items: [{ key: '9' }] },
    { id: 'd', label: 'D', audience: 'adult', verified: false, items: [{ key: '8' }] },
    { id: 'e', label: 'E', audience: 'unknown', verified: true, items: [{ key: '7' }] },
  ];
  const out = CR.combineVerifiedMedia(groups, { audience: 'adult' });
  assert.deepEqual(out.items.map((x) => x.key), ['1', '2', '3']);
  assert.equal(out.deduped, 1);
  assert.equal(out.refused, 3); // general, unverified and unclassified never join an 18+ list
  assert.deepEqual(out.sources.map((x) => x.id), ['a', 'b']);
  assert.deepEqual(CR.combineVerifiedMedia(groups, { audience: 'adult', source: 'b' }).items.map((x) => x.key), ['x', '3']);
  // A general page likewise refuses adult and unclassified groups.
  assert.deepEqual(CR.combineVerifiedMedia(groups, { audience: 'general' }).items.map((x) => x.key), ['9']);
});

test('U5: entries combine only via their verified link records', () => {
  assert.match(read('public/hub/tik/tik.js'), /Combined from the handles TikShortis links under this person only/);
  assert.match(read('public/hub/ads/ads.js'), /CR\.combineVerifiedMedia\(groups, \{ audience: 'adult', source \}\)/);
  assert.match(read('public/hub/ads/ads.js'), /verified: true,/);
  // Hub disk folders stay labelled name-matched unless a verified link
  // to that app exists (3.1.2); dedupe is exact-key display dedupe.
  assert.match(read('public/hub/hub.js'), /folder sources of a linked app are then labelled verified/);
  assert.match(read('public/hub/hub.js'), /3\.1\.2 display dedupe/);
  // Social combines only via a confirmed verified link; mentions alone
  // never combine.
  assert.match(read('public/hub/social/social.js'), /Mentions prove only a mention/);
  assert.match(read('public/hub/social/social.js'), /PL\.externalLinkPanel\(/);
  assert.match(read('public/hub/hub.js'), /they are navigation, not a verified identity link/);
});

test('U6: U1 entry checklist — nothing lost, source functions intact', () => {
  const hub = read('public/hub/hub.js');
  const tik = read('public/hub/tik/tik.js');
  const social = read('public/hub/social/social.js');
  const ads = read('public/hub/ads/ads.js');
  // Manage Profile: classify/edit/split/adult toggle/back.
  for (const re of [/classifyBar\(p\)/, /profileGallery\(p, 'all'\)/, /'Show 18\+'/, /Split off/, /'← All profiles'/]) assert.match(hub, re);
  // TikShortis: links, candidates, person, length/unseen, player scope.
  for (const re of [/linksRow\(id/, /Source videos/, /All handles of this person/, /lengthControls\(r\)/, /universalSourceSwitch/]) assert.match(tik, re);
  // Social: follow, review classify, All/Published/Mentioned, limited.
  for (const re of [/followNode: follow/, /classifyCreatorButtons/, /Mentioned in/, /Known only from mentions/]) assert.match(social, re);
  // Adshortis: follow, person, redirect, cursor paging, combined.
  for (const re of [/followNode: followBtn/, /followCreatorRedirects/, /combineVerifiedMedia/, /'Previous'/, /'Next'/]) assert.match(ads, re);
  // Adflix: related/genre chips, search/sort, honesty, film player tiles.
  for (const re of [/relatedChips/, /genreChips/, /Counted from the loaded film list/, /filmTile\(it, tileQuery/]) assert.match(hub, re);
});

test('U6: isolation and version labels', () => {
  const shared = read('public/hub/shared/creators.js');
  assert.doesNotMatch(shared, /\/api\//);
  assert.doesNotMatch(shared, /localStorage|sessionStorage/);
  // Audience is carried, never softened, in the universal layer.
  assert.match(shared, /normaliseAudience\(vm\.status\)/);
  assert.match(shared, /normaliseAudience\(g\.audience\) === aud/);
  const version = read('version.js');
  assert.match(version, /3\.2\.11/);
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v56';/);
});

test('U6 fix: panel content is flattened like el(), so nested arrays render', () => {
  // Adflix's Films panel passes [toolbar, [controls, count, grid, more]];
  // a one-level spread stringified the inner array and hid the film grid.
  const shared = read('public/hub/shared/creators.js');
  assert.match(shared, /panelSlot\.replaceChildren\(\.\.\.\[panel\]\.flat\(Infinity\)\.filter\(Boolean\)\)/);
  assert.doesNotMatch(shared, /panelSlot\.replaceChildren\(\.\.\.\(Array\.isArray\(panel\)/);
});

test('Social Photos/Videos tab scopes the post viewer to that kind', () => {
  // Hiding tiles with CSS left the viewer walking the whole loaded list,
  // so a photo opened under Photos could swipe on into videos.
  const social = read('public/hub/social/social.js');
  assert.match(social, /const kind = body && body\.dataset\.uKind;/);
  assert.match(social, /Boolean\(ctx\.src\.items\[i\]\.has_video\) === want/);
  assert.match(social, /done: true, more: \(\) => Promise\.resolve\(\)/);
});

test('TikShortis person keeps the chosen source across filters and Back', () => {
  const tik = read('public/hub/tik/tik.js');
  assert.match(tik, /S\.personSource && S\.personSource\.person === handle/);
  assert.match(tik, /CR\.universalSourceSwitch\([^\n]*, active, pickSource\)/);
  // A source that is no longer a verified member falls back to all.
  assert.match(tik, /members\.includes\(kept\) \? kept : ''/);
});
