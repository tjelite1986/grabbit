'use strict';
// Grabbit 3.1 P1: shared creator view-model adapter + component shells
// (public/hub/shared/creators.js). The adapter is pure data normalisation:
// it must carry Hub Profiles fields through unchanged, keep general and
// 18+ exactly as the source reported them, and never invent identity,
// audience or counts. DOM builders are checked statically here; rendering
// behaviour is pinned by the existing hub/isolation suites.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CR = require('../public/hub/shared/creators');

const GENERAL = {
  id: 7,
  name: 'Anna Example',
  audience: 'general',
  status: 'general',
  files: 321,
  lastAt: 1780000000000,
  sites: ['facebook', 'tiktok'],
  aliases: [{ name: 'Anna', files: 300, lastAt: 1780000000000 }, { name: 'anna.example', files: 21, lastAt: null }],
  accounts: [
    { platform: 'facebook', handle: 'anna.example', url: 'https://www.facebook.com/anna.example', source: 'manual' },
    { platform: 'tiktok', handle: 'anna', url: null, source: 'importer' },
  ],
  note: 'Same person on both platforms.',
};

const ADULT = {
  id: 9,
  name: 'Bert Example',
  audience: 'adult',
  status: 'adult',
  files: 84,
  lastAt: null,
  sites: ['xvideos'],
  aliases: [{ name: 'Bert', files: 84, lastAt: null }],
  accounts: [],
  note: null,
};

test('fromHubProfile normalises a general profile without changing its data', () => {
  const vm = CR.fromHubProfile(GENERAL);
  assert.equal(vm.key, 'hub-profile:7');
  assert.equal(vm.source, 'hub-profile');
  assert.equal(vm.id, 7);
  assert.equal(vm.name, 'Anna Example');
  assert.equal(vm.href, '#/profiles?id=7');
  assert.equal(vm.audience, 'general');
  assert.equal(vm.status, 'general');
  assert.equal(vm.files, 321);
  assert.equal(vm.lastAt, 1780000000000);
  assert.deepEqual(vm.sites, ['facebook', 'tiktok']);
  assert.equal(vm.note, 'Same person on both platforms.');
  assert.equal(vm.following, null);
  assert.equal(vm.limited, false);
});

test('counts are labelled, never bare numbers', () => {
  const vm = CR.fromHubProfile(GENERAL);
  assert.deepEqual(vm.counts.map((c) => [c.key, c.label, c.value]), [
    ['downloaded', 'Downloaded', 321],
    ['aliases', 'Aliases', 2],
  ]);
  assert.match(vm.counts[0].title, /including files deleted since/);
});

test('accounts keep platform, handle, label, key and safe url', () => {
  const vm = CR.fromHubProfile(GENERAL);
  assert.deepEqual(vm.accounts[0], {
    platform: 'facebook',
    handle: 'anna.example',
    label: 'facebook @anna.example',
    key: 'facebook:anna.example',
    identityKey: 'facebook:annaexample',
    url: 'https://www.facebook.com/anna.example',
    source: 'manual',
    addedAt: null,
  });
  assert.equal(vm.accounts[1].url, null);
  assert.equal(vm.handle, 'anna.example');
});

test('an 18+ profile stays 18+ and is never softened to general', () => {
  const vm = CR.fromHubProfile(ADULT);
  assert.equal(vm.audience, 'adult');
  assert.equal(vm.status, 'adult');
  assert.equal(vm.handle, null);
  assert.deepEqual(vm.accounts, []);
  assert.deepEqual(vm.sites, ['xvideos']);
});

test('status and audience are carried separately (unclassified stays visible)', () => {
  const vm = CR.fromHubProfile({ ...GENERAL, audience: 'general', status: 'unknown' });
  assert.equal(vm.audience, 'general');
  assert.equal(vm.status, 'unknown');
  const noStatus = CR.fromHubProfile({ id: 1, name: 'X', audience: 'adult' });
  assert.equal(noStatus.status, 'adult');
  const bare = CR.fromHubProfile({ id: 2, name: 'Y' });
  assert.equal(bare.audience, 'unknown');
  assert.equal(bare.status, 'unknown');
});

test('missing fields normalise to empty, not to invented values', () => {
  const vm = CR.fromHubProfile({ id: 3 });
  assert.equal(vm.name, '');
  assert.equal(vm.files, 0);
  assert.equal(vm.lastAt, null);
  assert.deepEqual(vm.aliases, []);
  assert.deepEqual(vm.accounts, []);
  assert.deepEqual(vm.sites, []);
  assert.equal(vm.note, null);
  assert.deepEqual(CR.fromHubProfile(null).aliases, []);
  assert.deepEqual(CR.fromHubProfile(undefined).accounts, []);
});

test('aliases accept strings and objects; account urls must be http(s)', () => {
  const vm = CR.fromHubProfile({
    id: 4,
    name: 'Cecil',
    audience: 'general',
    status: 'general',
    aliases: ['Cecil', { name: 'cecil.x', files: 5 }],
    accounts: [
      { platform: 'web', handle: 'cecil', url: 'javascript:alert(1)' },
      { platform: 'web', handle: 'cecil2', url: 'ftp://example.invalid/x' },
      { platform: 'web', handle: 'cecil3', url: 'http://example.invalid/x' },
    ],
  });
  assert.deepEqual(vm.aliases, [
    { name: 'Cecil', files: 0, lastAt: null },
    { name: 'cecil.x', files: 5, lastAt: null },
  ]);
  assert.deepEqual(vm.accounts.map((a) => a.url), [null, null, 'http://example.invalid/x']);
});

test('accountLabel and accountKey match the pre-P1 hub helpers exactly', () => {
  assert.equal(CR.accountLabel({ platform: 'TikTok', handle: 'Anna' }), 'TikTok @Anna');
  assert.equal(CR.accountKey({ platform: 'TikTok', handle: 'Anna' }), 'TikTok:anna');
});

test('shared creators code fetches nothing, stores nothing, decides no audience', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/hub/shared/creators.js'), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|localStorage|sessionStorage/);
  assert.doesNotMatch(src, /innerHTML/);
  assert.doesNotMatch(src, /classify|effectiveAudience/);
});

test('hub Profiles renders through the shared components', () => {
  const hub = fs.readFileSync(path.join(__dirname, '..', 'public/hub/hub.js'), 'utf8');
  assert.match(hub, /const CR = window\.GrabbitShared\.creators;/);
  assert.match(hub, /CR\.creatorRow\(CR\.fromHubProfile\(p\)/);
  assert.match(hub, /CR\.creatorHeader\(CR\.fromHubProfile\(p\)/);
  assert.match(hub, /CR\.fillMediaGrid\(grid, items\.slice\(0, shown\), \(it\) => tile\(it, query\)/);
  assert.match(hub, /CR\.mergeBarParts\(/);
  // The pre-P1 copies are gone, not duplicated.
  assert.doesNotMatch(hub, /function avatar\(p, big\)/);
});

// --- 3.1 P4: TikShortis + Social adapters, badge MINOR, list parity ---

test('fromTikCreator labels TikShortis counts and never calls them downloads', () => {
  const vm = CR.fromTikCreator({ id: 3, name: 'Anna.B', clip_count: 12, like_count: 40 });
  assert.equal(vm.key, 'tikshortis-creator:3');
  assert.equal(vm.source, 'tikshortis');
  assert.equal(vm.handle, 'anna.b');
  assert.equal(vm.href, '#/tikshortis/profile/3');
  assert.equal(vm.audience, 'general'); // gateway serves the general channel only
  assert.deepEqual(vm.counts.map((c) => [c.key, c.label, c.value]), [
    ['tik-clips', 'Clips in TikShortis', 12],
    ['tik-likes', 'Likes in TikShortis', 40],
  ]);
  assert.equal(vm.following, null); // not reported, never invented
  assert.equal(vm.accounts[0].identityKey, 'tiktok:annab');
});

test('fromTikCreator carries a reported audience exactly and drops bad counts/urls', () => {
  assert.equal(CR.fromTikCreator({ id: 1, name: 'x', audience: 'adult' }).audience, 'adult');
  assert.equal(CR.fromTikCreator({ id: 1, name: 'x', audience: 'bogus' }).audience, 'unknown');
  assert.equal(CR.fromTikCreator({ id: 1, name: 'x', following: true }).following, true);
  assert.equal(CR.fromTikCreator({ id: 1, name: 'x', following: 'yes' }).following, null);
  const vm = CR.fromTikCreator(
    { id: 1, name: 'x', clip_count: -2, like_count: 'many', url: 'javascript:alert(1)' },
    { avatarUrl: 'https://evil.example/a.png', coverUrl: '//evil.example/c.png' });
  assert.deepEqual(vm.counts, []); // unavailable, never a fake zero
  assert.equal(vm.avatarUrl, null);
  assert.equal(vm.coverUrl, null);
  assert.equal(vm.accounts[0].url, null);
  assert.deepEqual(CR.fromTikCreator({ id: 1, name: 'x', clip_count: 0 }).counts.map((c) => c.value), [0]);
  const ok = CR.fromTikCreator({ id: 1, name: 'x', url: 'https://www.tiktok.com/@x' },
    { avatarUrl: '/api/tik/shorts/profiles/1/avatar?v=2026-12-20T10:00:00Z' });
  assert.equal(ok.accounts[0].url, 'https://www.tiktok.com/@x');
  assert.match(ok.avatarUrl, /avatar\?v=/);
  // Person member: handle only, no counts, person href.
  const member = CR.fromTikCreator({ name: 'Other.Handle' }, { href: '#/tikshortis/person/other.handle' });
  assert.equal(member.id, null);
  assert.deepEqual(member.counts, []);
  assert.equal(member.href, '#/tikshortis/person/other.handle');
});

test('fromSocialCreator labels Social counts, keeps following null in lists, drops mentioned', () => {
  const vm = CR.fromSocialCreator({ handle: 'Anna', display_name: 'Anna Example', post_count: 5, mentioned_count: 99 });
  assert.equal(vm.key, 'social-creator:anna');
  assert.equal(vm.name, 'Anna Example');
  assert.equal(vm.href, '#/social/creator/anna');
  assert.equal(vm.audience, 'general');
  assert.deepEqual(vm.counts.map((c) => [c.key, c.label, c.value]), [
    ['social-posts', 'Posts in Social & Photos', 5],
  ]); // mentioned_count is never a displayable count
  assert.equal(vm.following, null);
  const detail = CR.fromSocialCreator({ handle: 'anna', post_count: 5, follower_count: 7, following: false, bio: 'Hi' });
  assert.deepEqual(detail.counts.map((c) => c.key), ['social-posts', 'social-followers']);
  assert.equal(detail.following, false);
  assert.equal(detail.note, 'Hi');
});

test('fromSocialCreator: review lane and limited are unknown, never general', () => {
  const review = CR.fromSocialCreator({ handle: 'anna', post_count: 5 }, { lane: 'review' });
  assert.equal(review.audience, 'unknown');
  assert.equal(review.status, 'unknown');
  assert.equal(review.href, '#/social/creator/anna?lane=review');
  const limited = CR.fromSocialCreator({ handle: 'anna', limited: true });
  assert.equal(limited.audience, 'unknown');
  assert.equal(limited.limited, true);
  assert.equal(CR.fromSocialCreator({ handle: 'anna', audience: 'adult' }).audience, 'adult');
  assert.equal(CR.fromSocialCreator({ handle: 'anna', audience: 'bogus' }).audience, 'unknown');
  const bad = CR.fromSocialCreator({ handle: '../etc', post_count: -1, url: 'ftp://x' }, { avatarUrl: 'https://evil.example/a' });
  assert.equal(bad.handle, null);
  assert.equal(bad.href, null);
  assert.deepEqual(bad.counts, []);
  assert.equal(bad.avatarUrl, null);
});

test('unknown status never renders as general (P1 review MINOR)', () => {
  assert.equal(CR.normaliseAudience('general'), 'general');
  assert.equal(CR.normaliseAudience('adult'), 'adult');
  assert.equal(CR.normaliseAudience('unknown'), 'unknown');
  assert.equal(CR.normaliseAudience('bogus'), 'unknown');
  assert.equal(CR.normaliseAudience(undefined), 'unknown');
  assert.equal(CR.fromHubProfile({ id: 1, name: 'X', audience: 'bogus', status: 'weird' }).status, 'unknown');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/hub/shared/creators.js'), 'utf8');
  assert.match(src, /const aud = normaliseAudience\(a\);/);
  // Negative Adshortis counts are dropped too (same MINOR family).
  assert.deepEqual(CR.fromAdsCreator({ id: 2, name: 'X', count: -3 }).counts, []);
});

test('P4 surfaces render through the shared components; aliases column is gone', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const hub = read('public/hub/hub.js');
  const tik = read('public/hub/tik/tik.js');
  const social = read('public/hub/social/social.js');
  const creators = read('public/hub/shared/creators.js');
  // Profiles: search first, Create behind a button, sort, no Aliases column.
  assert.match(hub, /class: 'creator-toolbar'/);
  assert.match(hub, /'New profile'/);
  assert.doesNotMatch(hub, /'Aliases'\)/);
  assert.doesNotMatch(creators, /countOf\(vm, 'aliases'\)/);
  // TikShortis directory/profile/person and Social creators/review adopt.
  assert.match(tik, /CR\.fromTikCreator\(c,/);
  assert.match(tik, /CR\.creatorTileCard\(vm,/);
  assert.match(tik, /CR\.creatorHeader\(vm,/);
  assert.match(tik, /'Linked profiles'/);
  assert.match(social, /CR\.fromSocialCreator\(c,/);
  assert.match(social, /CR\.creatorCard\(vm,/);
  assert.match(social, /CR\.creatorHeader\(vm,/);
  assert.match(social, /lane: 'review'/);
  // The shared file names no module API (isolation).
  assert.doesNotMatch(creators, /\/api\/(tik|egram|ads)\b/);
  // Header avatar-disc offset fix is in the shared CSS.
  assert.match(read('public/hub/shared/creators.css'), /\.pf-avatar \.avatar\.big \{ width: 100%; height: 100%;/);
});
