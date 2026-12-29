'use strict';
// Grabbit 3.1 P8: Review Center. The view model is pure
// (public/hub/review.js); the additive backend (creator site filter,
// latest-decision log shaping, item site filter/counts) is exercised
// against the real profile store and a temp-dir item store; hub.js wiring
// is pinned statically. Classification semantics are unchanged: general
// or 18+ by hand, 18+ final, no refused classification, no undo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RV = require('../public/hub/review');
const P = require('../profiles');
const itemStore = require('../item-store');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const serverJs = read('server.js');

const T0 = 1_780_000_000_000;
const REGISTRY = {
  'id:tiktok:1': { filename: 'Anna_-_first 1.mp4', at: T0 + 1, channel: 'main' },
  'id:instagram:2': { filename: 'anna_-_second 2.mp4', at: T0 + 5, channel: 'main' },
  'id:redgifs:3': { filename: 'Anna_-_other 3.mp4', at: T0 + 3, channel: '18plus' },
  'id:tiktok:4': { filename: 'Bert_-_clip 4.mp4', at: T0 + 2 },
};
function seeded() {
  const stats = P.aliasStats(REGISTRY);
  return { stats, ...P.sync(P.emptyStore(), stats, T0) };
}
const byName = (store, name, audience = 'general') =>
  store.profiles.find((p) => p.name.toLowerCase() === name.toLowerCase() && p.audience === audience);

test('filter defaults: Refused only is NOT pre-checked, queue opens unfiltered', () => {
  assert.deepEqual(RV.defaultFilters(), { type: 'all', source: '', refusedOnly: false, q: '' });
  assert.equal(RV.normaliseFilters({}).refusedOnly, false);
  assert.equal(RV.normaliseFilters({ refusedOnly: 'yes' }).refusedOnly, false);
  assert.equal(RV.filtersActive(RV.defaultFilters()), false);
  assert.match(RV.itemsQuery(RV.defaultFilters()), /refused=0/);
  assert.match(RV.itemsQuery({ refusedOnly: true }), /refused=1/);
  // Static pin: the checkbox is built from the defaults, never checked:true.
  assert.match(hubJs, /const refusedOnly = h\('input', \{ type: 'checkbox', checked: filters\.refusedOnly \}\)/);
  assert.doesNotMatch(hubJs, /refusedOnly = h\('input', \{ type: 'checkbox', checked: true \}\)/);
});

test('audience labelling: unknown is unclassified, never general', () => {
  assert.equal(RV.audienceLabel('unknown'), 'unclassified');
  assert.equal(RV.audienceLabel('adult'), '18+');
  assert.equal(RV.audienceLabel('general'), 'general');
  assert.equal(RV.audienceLabel('refused'), 'unclassified');
  assert.equal(RV.audienceLabel(undefined), 'unclassified');
});

test('queue summary: server totals, nav-counter consistency, unavailable is null', () => {
  const review = { creators: { unclassified: 7 }, items: { unknown: 12, refusedUnknown: 3 } };
  const counters = { counters: [{ key: 'review', value: 7, href: '#/review' }] };
  const s = RV.queueSummary(review, counters);
  assert.deepEqual([s.creators, s.itemsUnknown, s.itemsRefusedUnknown, s.counterMatches], [7, 12, 3, true]);
  assert.equal(RV.queueSummary(review, { counters: [{ key: 'review', value: 6 }] }).counterMatches, false);
  const missing = RV.queueSummary(null, null);
  assert.deepEqual([missing.creators, missing.itemsUnknown, missing.counterMatches], [null, null, null]);
});

test('empty state: all-clear only on server-zero queue with no filters', () => {
  const clear = { creators: 0, itemsUnknown: 0 };
  assert.equal(RV.emptyKind({ summary: clear, filters: RV.defaultFilters() }), 'all-clear');
  assert.equal(RV.emptyKind({ summary: clear, filters: { q: 'anna' }, creatorTotal: 0, itemTotal: 0 }), 'filtered-empty');
  assert.equal(RV.emptyKind({ summary: { creators: 0, itemsUnknown: 2 }, filters: RV.defaultFilters(), creatorTotal: 0 }), 'filtered-empty');
  assert.equal(RV.emptyKind({ summary: { creators: 1, itemsUnknown: 0 }, filters: RV.defaultFilters(), creatorTotal: 1 }), 'not-empty');
  assert.equal(RV.emptyKind({ summary: {}, filters: RV.defaultFilters() }), 'unknown');
  // The empty state is truly empty: one line plus collapsed explanations.
  assert.match(hubJs, /Every creator is classified\./);
  assert.match(hubJs, /h\('details', \{ class: 'review-explain' \}/);
  assert.match(hubJs, /How classification works/);
});

test('classify bodies keep existing semantics; refused/unknown never post', () => {
  assert.deepEqual(RV.classifyBody({ kind: 'creators', audience: 'general', ids: [1, 2] }), { audience: 'general', ids: [1, 2] });
  assert.deepEqual(
    RV.classifyBody({ kind: 'creators', audience: 'adult', all: true, q: 'a', group: 'g', site: 'tiktok', expected: 3 }),
    { audience: 'adult', all: true, q: 'a', group: 'g', expected: 3, site: 'tiktok' });
  assert.deepEqual(RV.classifyBody({ kind: 'items', audience: 'general', ids: [9] }), { audience: 'general', ids: [9] });
  assert.equal(RV.classifyBody({ kind: 'creators', audience: 'refused', ids: [1] }), null);
  assert.equal(RV.classifyBody({ kind: 'items', audience: 'unknown', ids: [1] }), null);
  assert.equal(RV.classifyBody({ kind: 'creators', audience: 'adult', ids: [1], reason: 'source-suggestion' }), null);
  assert.equal(RV.classifyBody({ kind: 'creators', audience: 'general', all: true, q: '', group: '' }), null, 'all-matching needs the expected count');
  assert.equal(RV.classifyBody({ kind: 'items', audience: 'general', ids: [] }), null);
  // Items, every match: the list's own filter plus the count that was shown.
  assert.deepEqual(
    RV.classifyBody({ kind: 'items', audience: 'general', all: true, q: ' cat ', site: 'facebook', refused: true, expected: 12 }),
    { audience: 'general', all: true, q: 'cat', refused: true, expected: 12, site: 'facebook' });
  assert.deepEqual(
    RV.classifyBody({ kind: 'items', audience: 'adult', all: true, expected: 0 }),
    { audience: 'adult', all: true, q: '', refused: false, expected: 0 });
  assert.equal(RV.classifyBody({ kind: 'items', audience: 'general', all: true, site: 'facebook' }), null, 'every match needs the expected count');
  assert.equal(RV.classifyBody({ kind: 'items', audience: 'unknown', all: true, expected: 3 }), null);
});

test('keyboard flow and advance-after-decision', () => {
  assert.equal(RV.keyboardAction('g'), 'general');
  assert.equal(RV.keyboardAction('A'), 'adult');
  assert.equal(RV.keyboardAction(' '), 'toggle');
  assert.equal(RV.keyboardAction('j'), 'next');
  assert.equal(RV.keyboardAction('g', { typing: true }), null, 'typing never classifies');
  assert.equal(RV.nextFocusId([1, 2, 3], 1), 2);
  assert.equal(RV.nextFocusId([1, 2, 3], 3), 2, 'at the end focus falls back');
  assert.equal(RV.nextFocusId([], 1), null);
  assert.match(hubJs, /focusNextCard\(inner, before, p\.id\)/);
  assert.match(hubJs, /focusNextCard\(inner, before, r\.id\)/);
});

test('source options merge creator groups and item sites with labelled counts', () => {
  const opts = RV.sourceOptions(
    [{ sites: ['tiktok', 'instagram'], count: 4 }, { sites: ['tiktok'], count: 2 }],
    [{ site: 'tiktok', count: 9 }, { site: 'redgifs', count: 1 }]);
  assert.deepEqual(opts, [
    { site: 'tiktok', creators: 6, items: 9 },
    { site: 'instagram', creators: 4, items: 0 },
    { site: 'redgifs', creators: 0, items: 1 },
  ]);
  assert.match(RV.creatorsQuery({ site: 'tiktok' }), /site=tiktok/);
  assert.match(RV.itemsQuery({ source: 'tiktok' }), /site=tiktok/);
  assert.doesNotMatch(RV.itemsQuery(RV.defaultFilters()), /site=/);
});

test('why lines: delivery is not a classification, refusal is not a class', () => {
  const why = RV.creatorWhy({ sites: ['tiktok'], accounts: [{}], suggestion: { reason: 'General source' } }, 'main (Tikshortis)');
  assert.match(why.join(' '), /general apps refuse/);
  assert.match(why.join(' '), /delivered before is not a classification/);
  assert.match(why.join(' '), /never applies itself/);
  const item = RV.itemWhy({ site: 'tiktok', creator: 'Anna', last_refusal: 'creator not classified', refusals: 2 });
  assert.match(item.join(' '), /Refused by a general app: creator not classified/);
  assert.match(item.join(' '), /Picture hidden until classified/);
});

test('latest decisions: 18+ entries carry counts, never names; no fake undo', () => {
  const adult = RV.decisionEntry({ kind: 'creators', audience: 'adult', count: 2, names: ['Anna', 'Bert'], at: T0 });
  assert.deepEqual(adult.names, []);
  assert.equal(RV.decisionText(adult), '2 creators -> 18+');
  const general = RV.decisionEntry({ kind: 'items', audience: 'general', count: 1, names: ['Clip'], session: true, at: T0 });
  assert.equal(RV.decisionText(general), '1 item -> general: Clip');
  assert.equal(RV.decisionEntry({ audience: 'unknown', count: 1 }), null);
  assert.match(hubJs, /No undo here: 18\+ is final/);
  const reviewSection = hubJs.slice(hubJs.indexOf('Review Center (3.1 P8)'), hubJs.indexOf('Instagram inbox'));
  assert.doesNotMatch(reviewSection, /'Undo'/);
});

test('backend: recentClassifyDecisions reads the log, adult names withheld', () => {
  const { store } = seeded();
  const anna = byName(store, 'anna');
  const bert = byName(store, 'bert');
  let s = P.classifyProfiles(store, [anna.id], 'general', T0 + 10).store;
  s = P.classifyProfiles(s, [bert.id], 'adult', T0 + 11).store;
  // The Review page is general: no 18+ decision at all by default.
  const recent = P.recentClassifyDecisions(s);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].audience, 'general');
  assert.deepEqual(recent[0].names, [anna.name]);
  // Ten newer adult decisions do not push the general one out of the list.
  const crowded = { ...s, log: [...s.log, ...Array.from({ length: 10 }, (_, i) => ({ at: T0 + 20 + i, action: 'classify', audience: 'adult', ids: [bert.id] }))] };
  assert.equal(P.recentClassifyDecisions(crowded, 50, { includeAdult: true }).length, 12);
  assert.deepEqual(P.recentClassifyDecisions(crowded, 1).map((e) => e.audience), ['general']);
  assert.deepEqual(P.recentClassifyDecisions(s, 1).map((e) => e.audience), ['general']);
  // Asked for explicitly, an 18+ entry still carries a count, never names.
  const all = P.recentClassifyDecisions(s, 2, { includeAdult: true });
  assert.equal(all.length, 2);
  assert.equal(all[0].audience, 'adult');
  assert.deepEqual(all[0].names, [], 'no 18+ name in the review summary');
  assert.equal(all[0].count, 1);
  // Policy unchanged: the adult decision still cannot go back.
  assert.deepEqual(P.classifyProfiles(s, [bert.id], 'general', T0 + 12).changed, []);
});

test('backend: a creator classified general and later 18+ leaves the general summary', () => {
  const { store } = seeded();
  const anna = byName(store, 'anna');
  const bert = byName(store, 'bert');
  let s = P.classifyProfiles(store, [anna.id, bert.id], 'general', T0 + 10).store;
  s = P.classifyProfiles(s, [bert.id], 'adult', T0 + 11).store;
  const recent = P.recentClassifyDecisions(s);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].audience, 'general');
  assert.deepEqual(recent[0].names, [anna.name], 'the now-18+ creator is not named');
  assert.equal(recent[0].count, 1, 'nor counted');
  assert.equal(recent[0].more, 0);
  // Only that creator in the entry: the entry goes away.
  let t2 = P.classifyProfiles(store, [bert.id], 'general', T0 + 10).store;
  t2 = P.classifyProfiles(t2, [bert.id], 'adult', T0 + 11).store;
  assert.deepEqual(P.recentClassifyDecisions(t2), []);
  // Opted in, the name is still withheld.
  const all = P.recentClassifyDecisions(s, 10, { includeAdult: true });
  assert.ok(all.every((e) => !e.names.includes(bert.name)));
  // A profile that no longer exists is neither named nor counted.
  const gone = { ...s, profiles: s.profiles.filter((p) => p.id !== anna.id) };
  assert.deepEqual(P.recentClassifyDecisions(gone), []);
});

test('backend: creator site filter narrows matching and list, opt-in only', () => {
  const { store, stats } = seeded();
  const all = P.list(store, stats, { status: 'unknown' });
  const tiktok = P.list(store, stats, { status: 'unknown', site: 'tiktok' });
  assert.ok(tiktok.total < all.total || tiktok.items.every((p) => p.sites.includes('tiktok')));
  assert.ok(tiktok.items.every((p) => p.sites.includes('tiktok')));
  assert.equal(P.list(store, stats, { status: 'unknown', site: 'no-such-site' }).total, 0);
  assert.throws(() => P.matching(store, { site: 'tiktok' }), /needs the registry stats/);
});

test('backend: item site filter and unknownSites counts', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-review-p8-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = itemStore.open(path.join(dir, 'items.db'));
  t.after(() => s.close());
  s.upsert({ key: 'id:tiktok:1', site: 'tiktok', audience: 'unknown', creator: 'Anna', title: 'One' });
  s.upsert({ key: 'id:tiktok:2', site: 'tiktok', audience: 'unknown', creator: 'Bert', title: 'Two' });
  s.upsert({ key: 'id:redgifs:3', site: 'redgifs', audience: 'unknown', creator: 'Anna', title: 'Three' });
  s.upsert({ key: 'id:tiktok:4', site: 'tiktok', audience: 'general', creator: 'Anna', title: 'Four' });
  assert.equal(s.listItems({ audience: 'unknown' }).total, 3);
  assert.equal(s.listItems({ audience: 'unknown', site: 'tiktok' }).total, 2);
  assert.equal(s.listItems({ audience: 'unknown', site: 'nope' }).total, 0);
  assert.deepEqual(s.unknownSites(), [
    { site: 'tiktok', count: 2 },
    { site: 'redgifs', count: 1 },
  ]);
  // Classify flow through the store keeps its semantics.
  const one = s.listItems({ audience: 'unknown', site: 'tiktok' }).items[0];
  assert.deepEqual(s.classifyItems([one.id], 'general').changed, [one.id]);
  assert.equal(s.listItems({ audience: 'unknown', site: 'tiktok' }).total, 1);
  assert.throws(() => s.classifyItems([one.id], 'refused'), /general or adult/);
});

test('wiring: shared creator cards, existing endpoints, counter href, sw precache', () => {
  assert.match(hubJs, /CR\.creatorCard\(CR\.fromHubProfile\(p\)/);
  assert.match(hubJs, /jsonPost\('\/api\/hub\/review\/creators', body\)/);
  assert.match(hubJs, /jsonPost\('\/api\/hub\/review\/items', body\)/);
  assert.match(hubJs, /load\(\['review', 'counters'\]\)/);
  const dashboard = read('public/hub/dashboard.js');
  assert.match(dashboard, /key: 'review'.*href: '#\/review'/);
  const nav = read('nav-counters.js');
  assert.match(nav, /key: 'review',[\s\S]*?href: '#\/review'/);
  assert.match(serverJs, /recent: profiles\.recentClassifyDecisions\(store\)/);
  // The general Review payload carries no adult item count.
  const reviewRoute = serverJs.slice(serverJs.indexOf("app.get('/api/hub/review',"), serverJs.indexOf("app.get('/api/hub/review/groups'"));
  assert.doesNotMatch(reviewRoute, /items: ITEM_STORE \? ITEM_STORE\.counts\(\)/);
  assert.doesNotMatch(reviewRoute, /counts\.adult|counts\.items\b/);
  // The behaviour itself is checked over HTTP in audience-gate.test.js.
  assert.match(serverJs, /itemSites: ITEM_STORE && ITEM_STORE\.unknownSites/);
  assert.match(read('public/hub/index.html'), /<script src="\/hub\/review\.js"><\/script>/);
  const sw = read('public/sw.js');
  assert.match(sw, /const CACHE = 'grabbit-v64';/);
  assert.match(sw, /'\/hub\/review\.js',/);
  // Review never asks for the adult view: no adultParam on review paths.
  assert.doesNotMatch(hubJs, /adultParam\([^)]*review/);
});
