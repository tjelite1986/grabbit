'use strict';
// Grabbit 3.1 P1/P2: the Dashboard Action Center nav counters, as one pure
// shaping function. FROZEN-BY-PIP-PENDING-REVIEW (20 Dec 2026; Pip built
// Claude's assigned backend part at the Boss's instruction, Codex/Claude
// freeze review still owed). server.js gathers the raw counts from the
// existing sources (profile store, item store, job map, retry queue,
// duplicate groups, source overview) and this module labels them; it reads
// nothing itself, so the shape and the audience rules are unit-testable.
//
// Audience rules (the contract):
// - Every counter carries a `scope`: the audience its value counts.
//   'unknown' means unclassified work waiting for the owner's decision
//   (review, new sources); it is not 18+ and it names nothing, which is why
//   the existing Review badge already shows it in the general nav.
// - 'mixed-labelled' counters carry a per-audience breakdown in `detail`.
// - The general view (no `audience=adult` on the request, the hub's H4
//   convention) never carries an 18+ count: adult breakdown entries are
//   null and excluded from `value`. Unknown work stays counted, labelled.
// - The owner-all view (`audience=adult`, the hub's 18+ view) is the owner
//   seeing everything, stated in `view`, with adult counts present.
// - A source that cannot answer gives value null and `unavailable: true`,
//   never a guessed zero.

const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const breakdown = (raw, adultView) => ({
  general: count(raw && raw.general),
  unknown: count(raw && raw.unknown),
  adult: adultView ? count(raw && raw.adult) : null,
});
const visibleTotal = (b) => b.general + b.unknown + (b.adult || 0);

// input: {
//   review: { creatorsUnclassified, itemsUnknown, itemsRefusedUnknown } | null,
//   failedJobs: { general, unknown, adult },
//   retryQueued: { unknown, adult },   // a retry entry proves no general
//                                      // audience, so non-18+ entries are
//                                      // 'unknown', never 'general'
//   duplicateGroups: { general, unknown, adult } | null,  // open groups by
//                                      // the strictest member audience
//   newSources: number,                // detected sources awaiting a rule
// }
function buildNavCounters(input, { adultView = false, now = Date.now() } = {}) {
  const src = input || {};
  const review = src.review && typeof src.review === 'object' ? src.review : null;
  const failed = breakdown(src.failedJobs, adultView);
  const retry = {
    general: 0,
    unknown: count(src.retryQueued && src.retryQueued.unknown),
    adult: adultView ? count(src.retryQueued && src.retryQueued.adult) : null,
  };
  const dupes = src.duplicateGroups && typeof src.duplicateGroups === 'object'
    ? breakdown(src.duplicateGroups, adultView)
    : null;

  const counters = [
    {
      key: 'review',
      label: 'Review pending',
      scope: 'unknown',
      href: '#/review',
      value: review ? count(review.creatorsUnclassified) : null,
      ...(review ? {} : { unavailable: true }),
      detail: {
        creatorsUnclassified: review ? count(review.creatorsUnclassified) : null,
        // Null stays null: an unavailable item store is not a zero count
        // (P1 review MINOR 4).
        itemsUnknown: review && review.itemsUnknown != null ? count(review.itemsUnknown) : null,
        itemsRefusedUnknown: review && review.itemsRefusedUnknown != null ? count(review.itemsRefusedUnknown) : null,
      },
    },
    {
      key: 'failed-retry',
      label: 'Failed / retry',
      scope: 'mixed-labelled',
      href: '#/queue',
      value: visibleTotal(failed) + visibleTotal(retry),
      detail: { failedJobs: failed, retryQueued: retry },
    },
    {
      key: 'duplicates',
      label: 'Duplicate groups',
      scope: 'mixed-labelled',
      href: '#/duplicates',
      value: dupes ? visibleTotal(dupes) : null,
      ...(dupes ? {} : { unavailable: true }),
      detail: { openGroups: dupes },
    },
    {
      key: 'new-sources',
      label: 'New sources awaiting a decision',
      scope: 'unknown',
      href: '#/system',
      value: count(src.newSources),
      detail: { detectedWithoutRule: count(src.newSources) },
    },
  ];
  return { view: adultView ? 'owner-all' : 'general', generatedAt: now, counters };
}

module.exports = { buildNavCounters };
