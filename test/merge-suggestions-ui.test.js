'use strict';
// Grabbit 3.1 P6: merge-suggestions UI in Profiles. Pure view-model, plan,
// confirm text and query building are unit-tested through the shared
// creators module; the hub wiring is pinned statically, as the other hub
// checks do. No backend change: suggestions, dismiss and the manual merge
// endpoint are the P1 contract, consumed as-is. Zero automatic merges:
// the only merge call sits behind an explicit confirm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const hubJs = read('public/hub/hub.js');
const creatorsJs = read('public/hub/shared/creators.js');
const CR = require('../public/hub/shared/creators');

// The P6 section of hub.js, from its heading to the profiles filter wiring.
const sectionStart = hubJs.indexOf('Merge suggestions (3.1 P6)');
const section = hubJs.slice(sectionStart,
  hubJs.indexOf('clearTimeout(timer); timer = setTimeout(fill, 250)', sectionStart));

const profile = (over = {}) => ({
  id: 11,
  name: 'Anna Example',
  audience: 'general',
  status: 'general',
  files: 120,
  lastAt: null,
  sites: ['tiktok'],
  aliases: [{ name: 'Anna', files: 100, lastAt: null }, { name: 'anna.example', files: 20, lastAt: null }],
  accounts: [{ platform: 'tiktok', handle: 'anna', url: null, source: 'importer' }],
  note: null,
  ...over,
});
const OTHER = profile({
  id: 12,
  name: 'Anna Examples',
  files: 30,
  aliases: [{ name: 'Anna E', files: 30, lastAt: null }],
  accounts: [{ platform: 'facebook', handle: 'anna.examples', url: null, source: 'manual' }],
});
const ITEM = {
  id: '11:12',
  score: 91.6,
  audience: 'general',
  bucket: 'general',
  reasons: [
    { code: 'name_overlap', label: 'Same name or alias', detail: '"Anna" and "Anna E"', score: 90 },
    { code: 'shared_handle', label: 'Same handle on different platforms', detail: '@anna', score: 72 },
  ],
  profiles: [profile(), OTHER],
  targetId: 12,
  sourceId: 11,
};

test('P6 view-model: target/source resolved by id, reasons and score verbatim', () => {
  const view = CR.mergeSuggestionView(ITEM);
  assert.equal(view.id, '11:12');
  assert.equal(view.score, 92);
  assert.equal(view.audience, 'general');
  assert.equal(view.target.id, 12);
  assert.equal(view.source.id, 11);
  assert.deepEqual(view.reasons.map((r) => [r.code, r.label, r.detail]),
    ITEM.reasons.map((r) => [r.code, r.label, r.detail]));
  assert.equal(view.target.href, '#/profiles?id=12');
  assert.deepEqual(view.source.counts.map((c) => [c.key, c.label, c.value]),
    [['downloaded', 'Downloaded', 120], ['aliases', 'Aliases', 2]]);
  assert.equal(view.source.accounts[0].label, 'tiktok @anna');
});

test('P6 view-model: malformed payloads drop, bogus audience is unclassified', () => {
  assert.equal(CR.mergeSuggestionView(null), null);
  assert.equal(CR.mergeSuggestionView({ profiles: [profile()] }), null);
  assert.equal(CR.mergeSuggestionView({ profiles: [profile(), profile()] }), null, 'same id twice');
  assert.equal(CR.mergeSuggestionView({ profiles: [profile(), profile({ id: 'x' })] }), null);
  const bogus = CR.mergeSuggestionView({ ...ITEM, audience: 'everyone', targetId: 99, sourceId: 98 });
  assert.equal(bogus.audience, 'unknown', 'never softened to general');
  assert.equal(bogus.target.id, 11, 'missing targetId falls back to the first profile');
  assert.equal(bogus.source.id, 12);
  assert.equal(CR.audienceLabel('adult'), '18+');
  assert.equal(CR.audienceLabel('general'), 'general');
  assert.equal(CR.audienceLabel('whatever'), 'unclassified');
});

test('P6 plan: direction decides the resulting name, audience and counts', () => {
  const view = CR.mergeSuggestionView(ITEM);
  const plan = CR.mergeSuggestionPlan(view);
  assert.equal(plan.target.id, 12);
  assert.equal(plan.source.id, 11);
  assert.equal(plan.resultName, 'Anna Examples');
  assert.equal(plan.resultAudienceLabel, 'general');
  assert.equal(plan.aliasesMoved, 2);
  assert.equal(plan.accountsMoved, 1);
  assert.equal(plan.aliasesAfter, 3);
  assert.equal(plan.accountsAfter, 2);
  const swapped = CR.mergeSuggestionPlan(view, true);
  assert.equal(swapped.target.id, 11);
  assert.equal(swapped.resultName, 'Anna Example');
  assert.equal(swapped.aliasesMoved, 1);
});

test('P6 plan: an unclassified pair keeps the target classification', () => {
  const unknown = profile({ id: 21, name: 'Cia Example', status: 'unknown' });
  const general = profile({ id: 22, name: 'Cia Examples', status: 'general' });
  const view = CR.mergeSuggestionView({
    id: '21:22', score: 80, audience: 'unknown', bucket: 'general',
    reasons: [], profiles: [unknown, general], targetId: 21, sourceId: 22,
  });
  assert.equal(view.audience, 'unknown');
  assert.equal(CR.mergeSuggestionPlan(view).resultAudienceLabel, 'unclassified',
    'merging into the unclassified profile does not classify the result');
  assert.equal(CR.mergeSuggestionPlan(view, true).resultAudienceLabel, 'general');
});

test('P6 confirm text names both profiles and the outcome', () => {
  const text = CR.mergeConfirmText(CR.mergeSuggestionPlan(CR.mergeSuggestionView(ITEM)));
  assert.match(text, /Merge "Anna Example" \(general\) into "Anna Examples" \(general\)\?/);
  assert.match(text, /keeps the name "Anna Examples" and stays general/);
  assert.match(text, /2 aliases and 1 account move from "Anna Example" to "Anna Examples"/);
  assert.match(text, /3 aliases and 2 accounts in all/);
  assert.match(text, /"Anna Example" goes away as its own profile/);
  assert.match(text, /Nothing on disk changes\. A merge can be undone with split\./);
});

test('P6 query: audience filter is a contract value or absent, limit clamped', () => {
  assert.equal(CR.mergeSuggestionsQuery('', 50), '?limit=50');
  assert.equal(CR.mergeSuggestionsQuery('general', 50), '?audience=general&limit=50');
  assert.equal(CR.mergeSuggestionsQuery('adult', 100), '?audience=adult&limit=100');
  assert.equal(CR.mergeSuggestionsQuery('unknown', 50), '?audience=unknown&limit=50');
  assert.equal(CR.mergeSuggestionsQuery('everyone', 50), '?limit=50', 'bogus audience is dropped, never sent');
  assert.equal(CR.mergeSuggestionsQuery('general', 9999), '?audience=general&limit=200');
  assert.equal(CR.mergeSuggestionsQuery('general', 0), '?audience=general&limit=50');
  assert.equal(CR.mergeSuggestionsQuery('general', 2.7), '?audience=general&limit=2');
});

test('P6 section is lazy: fetched on first open, never polled', () => {
  assert.ok(section.length > 1000, 'section found');
  assert.match(section, /if \(sug\.open && !sug\.loaded && !sug\.loading\) loadSuggestions\(\);/);
  assert.doesNotMatch(section, /setInterval|setTimeout/, 'no polling');
  assert.match(hubJs, /mergeBar,\n\s+sugSection,\n\s+box,/, 'section sits on the Profiles page');
  assert.match(section, /'aria-expanded': 'false'/);
});

test('P6 tabs map to the endpoint audience param, General asks for general only', () => {
  assert.match(section, /\[\['', 'All'\], \['general', 'General'\], \['adult', '18\+'\], \['unknown', 'Unclassified'\]\]/);
  assert.match(section, /api\(`\/api\/hub\/profiles\/merge-suggestions\$\{CR\.mergeSuggestionsQuery\(sug\.tab, sug\.limit\)\}`\)/);
  assert.match(section, /role: 'tablist'/);
  assert.match(section, /'aria-selected': String\(sug\.tab === value\)/);
});

test('P6 zero automatic merges: the only merge call is behind the confirm', () => {
  const merges = [...section.matchAll(/jsonPost\('\/api\/hub\/profiles\/merge'/g)];
  assert.equal(merges.length, 1, 'one merge call in the section');
  const confirmAt = section.indexOf('if (!confirm(CR.mergeConfirmText(plan))) return;');
  assert.ok(confirmAt > 0 && confirmAt < merges[0].index, 'confirm runs before the merge call');
  assert.match(section, /\{ target: plan\.target\.id, sources: \[plan\.source\.id\] \}/,
    'existing manual merge endpoint, chosen target (swap direction works)');
  const allMerges = [...hubJs.matchAll(/jsonPost\('\/api\/hub\/profiles\/merge'/g)];
  assert.equal(allMerges.length, 2, 'manual merge bar + suggestion confirm, nothing else');
  assert.doesNotMatch(section, /mergeAll|bulkMerge|autoMerge/);
});

test('P6 dismiss posts the pair and notes the 90-day expiry', () => {
  assert.match(section, /jsonPost\('\/api\/hub\/profiles\/merge-suggestions\/dismiss',\n\s+\{ a: view\.profiles\[0\]\.id, b: view\.profiles\[1\]\.id \}\)/);
  assert.match(section, /will not be suggested as a merge again for \$\{sug\.ttlDays\} days/);
  assert.match(section, /d\.dismissal\.expiresAt/);
  assert.match(creatorsJs, /Not the same person \(\$\{opts\.ttlDays\} days\)/);
});

test('P6 honest states: loading, unavailable, empty per tab, showing X of Y', () => {
  assert.match(section, /Looking for possible duplicates… with many profiles this can take a few seconds\./);
  assert.match(section, /Merge suggestions unavailable: \$\{sug\.error\}/);
  assert.match(section, /'Try again'/);
  assert.match(section, /Showing \$\{num\(sug\.items\.length\)\} of \$\{num\(sug\.total\)\}/);
  assert.match(section, /all audiences, each card labelled/);
  assert.match(section, /No general-audience merge suggestions/);
  assert.match(section, /No 18\+ merge suggestions/);
  assert.match(section, /No merge suggestions involving unclassified profiles/);
  assert.match(section, /No possible duplicates found/);
  assert.match(section, /sug\.limit = Math\.min\(200, sug\.limit \+ 50\)/, 'load more raises the limit to the cap');
});

test('P6 success removes the card and refreshes; failure keeps it with a way out', () => {
  assert.match(section, /sug\.items = sug\.items\.filter\(\(it\) => it\.profiles\.every\(\(x\) => x\.id !== plan\.source\.id\)\)/);
  assert.match(section, /toast\('Merged'\);\n\s+fill\(\);\n\s+loadSuggestions\(\);/,
    'profiles list and suggestions refreshed after a merge');
  assert.match(section, /Merge failed: \$\{e\.message\} This suggestion may be out of date — refresh to check\./);
  assert.match(section, /Dismiss failed: \$\{e\.message\}/);
  assert.match(section, /onRefresh: loadSuggestions/);
});

test('P6 card: verbatim score/reasons, direction, keyboard-safe buttons', () => {
  const card = creatorsJs.slice(creatorsJs.indexOf('function mergeSuggestionCard'), creatorsJs.indexOf('// --- 3.1.2'));
  assert.match(card, /Score \$\{num\(opts\.score\)\}/);
  assert.match(card, /audienceBadge\(opts\.audience\)/, 'pair audience always labelled');
  assert.match(card, /Stays — keeps the name/);
  assert.match(card, /Merges into/);
  assert.match(card, /'Swap direction'/);
  assert.match(card, /r\.label/, 'reason label verbatim');
  assert.doesNotMatch(card, /tabindex|onkeydown|onkeypress/,
    'card is not focusable: Enter cannot trigger a merge confirm by accident');
  assert.equal((card.match(/type: 'button'/g) || []).length, 4, 'native buttons only');
  assert.match(card, /'data-focus-key': focusKey\('merge'\)/, 'focus can be restored after a repaint');
});

test('P6 stays off the dashboard and nav counters', () => {
  assert.doesNotMatch(read('public/hub/dashboard.js'), /merge-suggestions/);
  assert.doesNotMatch(hubJs.slice(0, hubJs.indexOf('Merge suggestions (3.1 P6)')),
    /merge-suggestions/, 'no nav-counter or dashboard fetch before the Profiles section');
});
