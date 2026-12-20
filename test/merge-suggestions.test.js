'use strict';
// Grabbit 3.1 P1 contracts: merge suggestions (profiles.js). Read-only
// advice, same-audience only, dismissals persisted additively, accepting is
// the existing manual merge. Zero automatic merges.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../profiles');

const T0 = 1_780_000_000_000;
const NO_STATS = new Map();

function storeWith(specs) {
  let store = P.emptyStore();
  for (const spec of specs) {
    const r = P.create(store, spec, T0);
    store = r.store;
    if (spec.accounts) store = P.update(store, r.profile.id, { accounts: spec.accounts }, T0).store;
  }
  return store;
}
const general = (name, extra = {}) => ({ name, audience: 'general', ...extra });
const adult = (name, extra = {}) => ({ name, audience: 'adult', ...extra });
const ids = (r) => r.items.map((i) => i.id);

test('similar names are suggested with a verbatim reason (Quillmoravens style)', () => {
  const store = storeWith([
    general('Quillmoravenses'),
    general('Quillmoravens'),
    general('quillmorav'),
    general('Someone Else'),
  ]);
  const before = JSON.stringify(store);
  const r = P.mergeSuggestions(store, NO_STATS, { now: T0 });
  assert.equal(JSON.stringify(store), before, 'suggestions never write or merge');
  assert.equal(r.total, 3);
  assert.deepEqual(ids(r), ['1:2', '2:3', '1:3'], 'best score first, then ids');
  for (const item of r.items) {
    assert.equal(item.audience, 'general');
    assert.equal(item.bucket, 'general');
    assert.equal(item.reasons[0].code, 'similar_name');
    assert.match(item.reasons[0].label, /^Similar names: "/);
    assert.ok(item.score >= 70 && item.score <= 99);
    assert.equal(item.profiles.length, 2);
  }
  assert.equal(r.ttlDays, 90);
});

test('order is deterministic whatever the stored profile order', () => {
  const store = storeWith([general('Quillmoravenses'), general('Quillmoravens'), general('quillmorav')]);
  const shuffled = { ...store, profiles: [...store.profiles].reverse() };
  assert.deepEqual(
    ids(P.mergeSuggestions(shuffled, NO_STATS, { now: T0 })),
    ids(P.mergeSuggestions(store, NO_STATS, { now: T0 })),
  );
});

test('names differing only in punctuation or case overlap', () => {
  const store = storeWith([general('Anna-B'), general('anna b'), general('Cecil')]);
  const r = P.mergeSuggestions(store, NO_STATS, { now: T0 });
  assert.deepEqual(ids(r), ['1:2']);
  assert.equal(r.items[0].reasons[0].code, 'name_overlap');
});

test('alias overlap through the registry sync is a name_overlap reason', () => {
  const registry = {
    'id:tiktok:1': { filename: 'Anna-B_-_one 1.mp4', at: T0, channel: 'main' },
    'id:tiktok:2': { filename: 'anna b_-_two 2.mp4', at: T0, channel: 'main' },
  };
  const stats = P.aliasStats(registry);
  const { store } = P.sync(P.emptyStore(), stats, T0);
  const r = P.mergeSuggestions(store, stats, { now: T0 });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].reasons[0].code, 'name_overlap');
  assert.match(r.items[0].reasons[0].label, /written differently/);
  // Registry profiles are unclassified: the pair is labelled unknown.
  assert.equal(r.items[0].audience, 'unknown');
});

test('shared account, shared handle and handle-matches-name reasons', () => {
  // The store invariant keeps one account in one profile, so shared_account
  // is defensive: score it from a hand-built store.
  const raw = {
    ...P.emptyStore(),
    nextId: 3,
    profiles: [
      { id: 1, name: 'First', audience: 'general', note: '', origin: 'manual', classifiedAs: null,
        accounts: [{ platform: 'tiktok', handle: 'anna', url: null, source: 'manual', addedAt: T0 }],
        aliases: [], mergedFrom: [], createdAt: T0, updatedAt: T0 },
      { id: 2, name: 'Second', audience: 'general', note: '', origin: 'manual', classifiedAs: null,
        accounts: [{ platform: 'tiktok', handle: '@Anna', url: null, source: 'manual', addedAt: T0 }],
        aliases: [], mergedFrom: [], createdAt: T0, updatedAt: T0 },
    ],
  };
  const shared = P.mergeSuggestions(raw, NO_STATS, { now: T0 });
  assert.equal(shared.items[0].score, 100);
  assert.equal(shared.items[0].reasons[0].code, 'shared_account');
  assert.equal(shared.items[0].reasons[0].label, 'Same account: tiktok @anna');

  const store = storeWith([
    general('Anna', { accounts: [{ platform: 'tiktok', handle: 'anna.creates' }] }),
    general('Anna Creates', { accounts: [{ platform: 'instagram', handle: 'anna_creates' }] }),
  ]);
  const r = P.mergeSuggestions(store, NO_STATS, { now: T0 });
  assert.equal(r.total, 1);
  const codes = r.items[0].reasons.map((x) => x.code);
  assert.ok(codes.includes('shared_handle'), codes.join(','));
  assert.ok(codes.includes('handle_matches_name'), codes.join(','));
});

test('mixed audiences are never suggested, in either direction', () => {
  const store = storeWith([
    general('Quillmoravens'),
    adult('Quillmoravenses'),
    adult('Quillmorav'),
  ]);
  const r = P.mergeSuggestions(store, NO_STATS, { now: T0 });
  assert.deepEqual(ids(r), ['2:3'], 'only the adult/adult pair');
  assert.equal(r.items[0].audience, 'adult');
  assert.equal(P.mergeSuggestions(store, NO_STATS, { now: T0, audience: 'general' }).total, 0);
  assert.equal(P.mergeSuggestions(store, NO_STATS, { now: T0, audience: 'adult' }).total, 1);
});

test('an 18+ classification in the general bucket is never paired with a non-18+ profile', () => {
  let store = storeWith([general('Quillmoravens'), general('Quillmoravenses')]);
  store = P.classifyProfiles(store, [2], 'adult', T0).store;
  assert.equal(P.mergeSuggestions(store, NO_STATS, { now: T0 }).total, 0);
  assert.throws(() => P.dismissMergeSuggestion(store, 1, 2, T0), /never suggested/);
});

test('unclassified pairs are labelled unknown and stay out of the general filter', () => {
  const registry = {
    'id:tiktok:1': { filename: 'Quillmoravens_-_one 1.mp4', at: T0, channel: 'main' },
    'id:tiktok:2': { filename: 'Quillmoravenses_-_two 2.mp4', at: T0, channel: 'main' },
  };
  const stats = P.aliasStats(registry);
  const { store } = P.sync(P.emptyStore(), stats, T0);
  const all = P.mergeSuggestions(store, stats, { now: T0 });
  assert.equal(all.items[0].audience, 'unknown');
  assert.equal(P.mergeSuggestions(store, stats, { now: T0, audience: 'general' }).total, 0);
  assert.equal(P.mergeSuggestions(store, stats, { now: T0, audience: 'unknown' }).total, 1);
});

test('dismissal excludes the pair until it expires, and is audited', () => {
  const store = storeWith([general('Quillmoravens'), general('Quillmoravenses')]);
  const r = P.dismissMergeSuggestion(store, 2, 1, T0);
  assert.deepEqual(r.dismissal, { a: 1, b: 2, dismissedAt: T0, expiresAt: T0 + P.MERGE_SUGGESTION_TTL_MS });
  assert.equal(P.mergeSuggestions(r.store, NO_STATS, { now: T0 + 1000 }).total, 0);
  const after = T0 + P.MERGE_SUGGESTION_TTL_MS + 1;
  assert.equal(P.mergeSuggestions(r.store, NO_STATS, { now: after }).total, 1, 'expired dismissal suggests again');
  assert.ok(r.store.log.some((e) => e.action === 'merge-suggestion-dismiss' && e.a === 1 && e.b === 2));
  // Re-dismissing refreshes instead of duplicating.
  const again = P.dismissMergeSuggestion(r.store, 1, 2, T0 + 5000);
  assert.equal(again.store.mergeSuggestionDismissals.length, 1);
  assert.equal(again.dismissal.dismissedAt, T0 + 5000);
  assert.throws(() => P.dismissMergeSuggestion(store, 1, 1, T0), /itself/);
  assert.throws(() => P.dismissMergeSuggestion(store, 1, 99, T0), /No such profile/);
});

test('dismissals survive a store round-trip; older and malformed shapes are safe', () => {
  const store = storeWith([general('Quillmoravens'), general('Quillmoravenses')]);
  const dismissed = P.dismissMergeSuggestion(store, 1, 2, T0).store;
  const roundTripped = P.normalizeStore(JSON.parse(JSON.stringify(dismissed)));
  assert.deepEqual(roundTripped.mergeSuggestionDismissals, dismissed.mergeSuggestionDismissals);
  // A store written by an older build has no field at all.
  const older = JSON.parse(JSON.stringify(dismissed));
  delete older.mergeSuggestionDismissals;
  assert.deepEqual(P.normalizeStore(older).mergeSuggestionDismissals, []);
  // Malformed entries drop out instead of breaking the store.
  const malformed = JSON.parse(JSON.stringify(dismissed));
  malformed.mergeSuggestionDismissals = [{ a: 'x' }, null, { a: 2, b: 2, dismissedAt: 1, expiresAt: 2 },
    { a: 2, b: 1, dismissedAt: T0, expiresAt: T0 + 10 }];
  assert.deepEqual(P.normalizeStore(malformed).mergeSuggestionDismissals,
    [{ a: 1, b: 2, dismissedAt: T0, expiresAt: T0 + 10 }]);
});

test('accepting is the existing manual merge; stale dismissals are pruned', () => {
  const store = storeWith([
    general('Quillmoravens'), general('Quillmoravenses'), general('quillmorav'),
  ]);
  const dismissed = P.dismissMergeSuggestion(store, 2, 3, T0).store;
  const suggestion = P.mergeSuggestions(dismissed, NO_STATS, { now: T0 }).items[0];
  const merged = P.merge(dismissed, suggestion.targetId, [suggestion.sourceId], T0 + 1);
  assert.equal(merged.store.profiles.length, 2);
  assert.ok(merged.store.log.some((e) => e.action === 'merge'));
  assert.deepEqual(merged.store.mergeSuggestionDismissals, [], 'dismissal naming a merged-away profile is gone');
});

test('the cap is honoured and total counts past it', () => {
  const specs = [];
  for (let i = 0; i < 12; i++) specs.push(general(`Quillmoravens${'x'.repeat(i)}`));
  const store = storeWith(specs);
  const r = P.mergeSuggestions(store, NO_STATS, { now: T0, limit: 5 });
  assert.equal(r.items.length, 5);
  assert.ok(r.total > 5);
  assert.equal(r.limit, 5);
  assert.equal(P.mergeSuggestions(store, NO_STATS, { now: T0, limit: 9999 }).limit, P.MERGE_SUGGESTION_MAX);
});

test('a duplicate-heavy 4,000-profile store answers in seconds, capped, total intact', () => {
  // Review finding (P1 contracts review): per-pair recomputation plus a
  // profile view built for every scored pair blocked the server for
  // 5-7 s on the Pi at this scale. Names/accounts are precomputed once
  // and views are built only for the returned page now.
  const first = ['Anna', 'Bert', 'Cecil', 'Dora', 'Erik', 'Fia', 'Gustav', 'Hanna', 'Ivar', 'Johanna',
    'Karl', 'Lisa', 'Mats', 'Nina', 'Olof', 'Petra', 'Rune', 'Sara', 'Tomas', 'Ulla'];
  const last = ['Andersson', 'Berg', 'Carlsson', 'Dahl', 'Ek', 'Falk', 'Gran', 'Holm', 'Ivarsson', 'Jonsson',
    'Karlsson', 'Lund', 'Malm', 'Nord', 'Olsson', 'Persson', 'Rosen', 'Soder', 'Thorn', 'Ullman'];
  const profiles = [];
  for (let i = 0; i < 4000; i++) {
    profiles.push({
      id: i + 1, name: `${first[i % 20]} ${last[(i / 20 | 0) % 20]}${i >= 400 ? ` ${i / 400 | 0}` : ''}`,
      audience: 'general', note: '', origin: 'manual', classifiedAs: 'general',
      accounts: [], aliases: [], mergedFrom: [], createdAt: T0, updatedAt: T0,
    });
  }
  const store = { ...P.emptyStore(), nextId: 4001, profiles };
  const started = Date.now();
  const r = P.mergeSuggestions(store, NO_STATS, { now: T0 });
  assert.ok(Date.now() - started < 10000, 'suggestions must not block the server at 4,000 profiles');
  assert.equal(r.items.length, 50);
  assert.ok(r.total > 10000, `total counts every scored pair, got ${r.total}`);
});

test('an oversized blocking bucket is reported as skipped, per audience scope', () => {
  // 3.1 R2 fix 5: a bucket over MERGE_SUGGESTION_BUCKET_MAX is not compared,
  // and the payload says so instead of a silently smaller total.
  const raw = (id, name, audience, classifiedAs) => ({
    id, name, audience, note: '', origin: 'manual', classifiedAs,
    accounts: [], aliases: [], mergedFrom: [], createdAt: T0, updatedAt: T0,
  });
  const profiles = [];
  // 501 general-bucket profiles share the prefix "zzq": one bucket, skipped.
  for (let i = 0; i < 499; i++) profiles.push(raw(i + 1, `zzq${i}abc`, 'general', 'general'));
  profiles.push(raw(500, 'zzqadultone', 'adult', 'adult'), raw(501, 'zzqadulttwo', 'adult', 'adult'));
  const store = { ...P.emptyStore(), nextId: 502, profiles };
  const all = P.mergeSuggestions(store, NO_STATS, { now: T0 });
  assert.ok(all.skippedBuckets >= 1, `skipped ${all.skippedBuckets}`);
  assert.equal(all.bucketMax, 500);
  assert.ok(P.mergeSuggestions(store, NO_STATS, { now: T0, audience: 'general' }).skippedBuckets >= 1);
  // 18+ scope: the two adult profiles were left out of the zzq bucket too.
  assert.equal(P.mergeSuggestions(store, NO_STATS, { now: T0, audience: 'adult' }).skippedBuckets, 1);
  // A small store skips nothing.
  const small = storeWith([general('Quillmoravens'), general('Quillmoravns')]);
  assert.equal(P.mergeSuggestions(small, NO_STATS, { now: T0 }).skippedBuckets, 0);
});

test('a bucket skipped only for other audiences is not reported in a scoped view', () => {
  const raw = (id, name, audience, classifiedAs) => ({
    id, name, audience, note: '', origin: 'manual', classifiedAs,
    accounts: [], aliases: [], mergedFrom: [], createdAt: T0, updatedAt: T0,
  });
  const profiles = [];
  for (let i = 0; i < 501; i++) profiles.push(raw(i + 1, `qqx${i}def`, 'adult', 'adult'));
  profiles.push(raw(502, 'qqxgeneral', 'general', 'general'));
  const store = { ...P.emptyStore(), nextId: 503, profiles };
  assert.equal(P.mergeSuggestions(store, NO_STATS, { now: T0, audience: 'general' }).skippedBuckets, 0,
    'a general view never reports a bucket skipped for 18+ profiles');
  assert.ok(P.mergeSuggestions(store, NO_STATS, { now: T0, audience: 'adult' }).skippedBuckets >= 1);
});

test('the P6 card states the skip when the payload reports one', () => {
  const hubJs = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'hub', 'hub.js'), 'utf8');
  assert.match(hubJs, /sug\.skippedBuckets = Number\(d\.skippedBuckets\) \|\| 0;/);
  assert.match(hubJs, /if \(sug\.skippedBuckets > 0\) \{[\s\S]{0,200}This list may be incomplete/);
});
