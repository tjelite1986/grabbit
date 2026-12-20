'use strict';
// Grabbit 3.1 P1/P2 contract: nav counters shape and audience labelling.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildNavCounters } = require('../nav-counters');

const INPUT = {
  review: { creatorsUnclassified: 7, itemsUnknown: 11, itemsRefusedUnknown: 3 },
  failedJobs: { general: 2, unknown: 1, adult: 4 },
  retryQueued: { unknown: 5, adult: 6 },
  duplicateGroups: { general: 8, unknown: 9, adult: 10 },
  newSources: 2,
};
const byKey = (r) => Object.fromEntries(r.counters.map((c) => [c.key, c]));

test('one payload, four labelled counters in a stable order', () => {
  const r = buildNavCounters(INPUT, { now: 123 });
  assert.equal(r.view, 'general');
  assert.equal(r.generatedAt, 123);
  assert.deepEqual(r.counters.map((c) => c.key), ['review', 'failed-retry', 'duplicates', 'new-sources']);
  const c = byKey(r);
  assert.equal(c.review.scope, 'unknown');
  assert.equal(c.review.value, 7);
  assert.deepEqual(c.review.detail, { creatorsUnclassified: 7, itemsUnknown: 11, itemsRefusedUnknown: 3 });
  assert.equal(c['new-sources'].scope, 'unknown');
  assert.equal(c['new-sources'].value, 2);
  for (const counter of r.counters) assert.match(counter.href, /^#\//);
});

test('the general view carries no 18+ count anywhere', () => {
  const r = buildNavCounters(INPUT, { adultView: false });
  const c = byKey(r);
  assert.equal(c['failed-retry'].scope, 'mixed-labelled');
  assert.equal(c['failed-retry'].detail.failedJobs.adult, null);
  assert.equal(c['failed-retry'].detail.retryQueued.adult, null);
  assert.equal(c['failed-retry'].value, 2 + 1 + 5, 'general + unknown only');
  assert.equal(c.duplicates.detail.openGroups.adult, null);
  assert.equal(c.duplicates.value, 8 + 9);
  assert.ok(!JSON.stringify(r).includes('"adult":4'));
  assert.ok(!JSON.stringify(r).includes('"adult":10'));
});

test('the owner-all view states itself and includes the adult counts', () => {
  const r = buildNavCounters(INPUT, { adultView: true });
  const c = byKey(r);
  assert.equal(r.view, 'owner-all');
  assert.equal(c['failed-retry'].detail.failedJobs.adult, 4);
  assert.equal(c['failed-retry'].value, 2 + 1 + 4 + 5 + 6);
  assert.equal(c.duplicates.value, 8 + 9 + 10);
});

test('retry entries are unknown, never general; unavailable is null, not zero', () => {
  const r = buildNavCounters({ ...INPUT, duplicateGroups: null, review: null });
  const c = byKey(r);
  assert.equal(c['failed-retry'].detail.retryQueued.general, 0);
  assert.equal(c.duplicates.value, null);
  assert.equal(c.duplicates.unavailable, true);
  assert.equal(c.review.value, null);
  assert.equal(c.review.unavailable, true);
});

test('garbage counts become zero, never NaN or negatives', () => {
  const r = buildNavCounters({
    review: { creatorsUnclassified: -1, itemsUnknown: 'x' },
    failedJobs: { general: 1.5 },
    retryQueued: null,
    duplicateGroups: {},
    newSources: undefined,
  });
  for (const counter of r.counters) {
    assert.ok(counter.value === null || (Number.isSafeInteger(counter.value) && counter.value >= 0));
  }
});

test('new-sources points at System; unavailable review detail is null, not zero', () => {
  const c = byKey(buildNavCounters(INPUT));
  assert.equal(c['new-sources'].href, '#/system');
  // P1 review MINOR 4: the item store cannot answer, so the detail counts
  // are null while the creator count itself stays real.
  const noItems = byKey(buildNavCounters({
    ...INPUT,
    review: { creatorsUnclassified: 7, itemsUnknown: null, itemsRefusedUnknown: null },
  }));
  assert.equal(noItems.review.value, 7);
  assert.equal(noItems.review.detail.itemsUnknown, null);
  assert.equal(noItems.review.detail.itemsRefusedUnknown, null);
});
