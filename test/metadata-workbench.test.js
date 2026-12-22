'use strict';
// Grabbit 3.1 P7: Metadata & Tags Workbench. The view model is pure
// (public/hub/metadata.js); the additive backend scope (audience-scoped
// counts/cloud, needs-tags/needs-caption filters, caption excerpt) is
// exercised against a temp-dir store; hub.js wiring is pinned statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const META = require('../public/hub/metadata');
const itemStore = require('../item-store');
const sourceMeta = require('../source-meta');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const serverJs = read('server.js');

function store(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-meta-p7-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = itemStore.open(path.join(dir, 'items.db'));
  t.after(() => s.close());
  return s;
}
const item = (over = {}) => ({
  id: 1, key: 'k1', audience: 'general', title: 'Clip', creator: 'ann',
  caption: null, hasDescription: false, metaRev: 0,
  tags: { site: [], categories: [], caption: [], user: [], all: [] },
  ...over,
});
const tag = (label, origins, kind = 'tag') => ({ label, norm: META.normTag(label), kind, origins });

test('suggestions: caption hashtags not yet on the item, normalised and deduped', () => {
  const it = item({
    caption: 'Sunset run #Beach #summer #beach #SUMMER and #fit-check',
    tags: { all: [tag('beach', ['caption'])] },
  });
  const sugg = META.suggestions(it, null);
  // #beach is already applied (caption origin) so it is never re-suggested:
  // the tag endpoint would refuse it as "already a caption tag".
  assert.deepEqual(sugg.map((s) => s.norm), ['summer', 'fit']);
  assert.equal(sugg[0].from, 'caption hashtag');
});

test('suggestions: compact form of a site/hashtag tag, never the applied tag itself', () => {
  const it = item({
    tags: {
      all: [
        tag('stand-up comedy', ['site']),
        tag('funny', ['site']),
        tag('People & Blogs', ['site'], 'category'),
        tag('my tag', ['user']),
      ],
    },
  });
  const sugg = META.suggestions(it, null);
  assert.deepEqual(sugg.map((s) => s.label), ['standupcomedy']);
  assert.match(sugg[0].from, /site tag/);
  // Already-applied compact form is excluded too.
  const applied = item({ tags: { all: [tag('stand-up comedy', ['site']), tag('standupcomedy', ['user'])] } });
  assert.deepEqual(META.suggestions(applied, null), []);
  // Session dismissal excludes by norm.
  assert.deepEqual(META.suggestions(it, new Set(['standupcomedy'])), []);
  // No caption and no source tags: nothing invented.
  assert.deepEqual(META.suggestions(item(), null), []);
});

test('displayTitle hides a trailing site ID for display only', () => {
  assert.deepEqual(META.displayTitle('Rate my fit [12345678901]'),
    { display: 'Rate my fit', full: 'Rate my fit [12345678901]', hiddenId: '12345678901' });
  assert.equal(META.displayTitle('Best moments [dQw4w9WgXcQ]').display, 'Best moments');
  assert.equal(META.displayTitle('Cheers, Santa - 987654321').display, 'Cheers, Santa');
  assert.equal(META.displayTitle('clip_1234567').display, 'clip');
  // A year or a short part number is part of the title, not a site ID.
  assert.equal(META.displayTitle('Live at Wembley 2024').hiddenId, null);
  assert.equal(META.displayTitle('Part - 2').hiddenId, null);
  assert.equal(META.displayTitle('[123456789]').hiddenId, null, 'never hides the whole title');
  assert.equal(META.displayTitle('').display, '');
});

test('filter chips: server counts, loaded-window count labelled, missing stays blank', () => {
  const loaded = [
    item({ id: 1, caption: 'hi #newtag' }),
    item({ id: 2 }),
  ];
  const chips = META.filterChips(
    { items: 9016, needsUserTags: 8402, needsCaption: 8317, edited: 12 }, loaded, null);
  const by = Object.fromEntries(chips.map((c) => [c.id, c]));
  assert.equal(by['needs-tags'].count, 8402);
  assert.equal(by['needs-tags'].scope, 'server');
  assert.equal(by['has-suggestions'].count, 1);
  assert.equal(by['has-suggestions'].countLabel, '1 in loaded window');
  assert.equal(by.all.count, 9016);
  const bare = META.filterChips(null, [], null);
  assert.equal(bare.find((c) => c.id === 'needs-tags').count, null, 'no payload, no invented zero');
  assert.equal(bare.find((c) => c.id === 'needs-tags').countLabel, null);
  assert.deepEqual(META.filterParams('needs-tags'), { tagged: 'no-user' });
  assert.deepEqual(META.filterParams('needs-caption'), { caption: 'none' });
  assert.deepEqual(META.filterParams('edited'), { edited: '1' });
  assert.deepEqual(META.filterParams('has-suggestions'), {});
});

test('matchesFilter, tagGroups, cloudGroups, similarTags, nextRowId', () => {
  const it = item({
    caption: 'x #fresh', metaRev: 2,
    tags: { all: [tag('mine', ['user']), tag('Ocean', ['site']), tag('sea', ['caption']), tag('Music', ['site'], 'category')] },
  });
  assert.equal(META.matchesFilter(it, 'needs-tags'), false);
  assert.equal(META.matchesFilter(item(), 'needs-tags'), true);
  assert.equal(META.matchesFilter(it, 'needs-caption'), false);
  assert.equal(META.matchesFilter(item(), 'needs-caption'), true);
  assert.equal(META.matchesFilter(it, 'has-suggestions'), true);
  assert.equal(META.matchesFilter(it, 'edited'), true);
  const g = META.tagGroups(it);
  assert.deepEqual(g.user.map((t) => t.label), ['mine']);
  assert.deepEqual(g.site.map((t) => t.label), ['Ocean']);
  assert.deepEqual(g.caption.map((t) => t.label), ['sea']);
  assert.deepEqual(g.categories.map((t) => t.label), ['Music']);
  const cloud = META.cloudGroups([
    { label: 'mine', norm: 'mine', items: 3, origins: ['user'] },
    { label: 'Ocean', norm: 'ocean', items: 2, origins: ['site', 'caption'] },
    { label: 'sea', norm: 'sea', items: 1, origins: ['caption'] },
  ]);
  assert.deepEqual(cloud.map((x) => [x.id, x.tags.map((t) => t.norm)]),
    [['user', ['mine']], ['site', ['ocean']], ['caption', ['sea']]]);
  const pairs = META.similarTags([
    { label: 'stand-up', norm: 'stand-up', items: 4 },
    { label: 'standup', norm: 'standup', items: 2 },
    { label: 'beach', norm: 'beach', items: 9 },
    { label: 'beaches', norm: 'beaches', items: 1 },
  ]);
  assert.ok(pairs.some((p) => p.reason === 'same tag with different separators'));
  assert.equal(META.nextRowId([10, 11, 12], 11), 12);
  assert.equal(META.nextRowId([10, 11], 11), null);
});

test('audience separation pin: general view never carries an 18+ row or thumb parameter', () => {
  const adult = item({ id: 9, key: 'adult-key', audience: 'adult' });
  const general = item({ id: 8, key: 'general-key', audience: 'general' });
  assert.equal(META.audienceScope(''), 'general');
  assert.equal(META.audienceScope('any'), 'general', 'no mixed audience exists');
  assert.equal(META.visibleInAudience(adult, 'general'), false);
  assert.equal(META.visibleInAudience(general, 'general'), true);
  assert.equal(META.visibleInAudience(adult, 'adult'), true);
  // The view model never builds the adult-view parameter: hub.js adds it
  // through its one H4 helper while the confirmed 18+ view is open.
  assert.ok(!META.thumbUrl(general).includes('audience='));
  assert.ok(!META.thumbUrl(adult).includes('audience='));
  assert.equal(META.thumbUrl({ key: '' }), null);
  assert.match(hubJs, /adultParam\(thumbBase\)/);
  // Hub wiring: opens on General, no "any audience" option, rows re-checked.
  assert.match(hubJs, /h\('option', \{ value: 'general' \}, 'General'\)/);
  assert.ok(!hubJs.includes("h('option', { value: '' }, 'Any audience')"));
  assert.match(hubJs, /META\.visibleInAudience\(it, aud\.value\)/);
  assert.match(hubJs, /audience=\$\{META\.audienceScope\(aud\.value\)\}/);
});

test('backend: triage filters, scoped counts/cloud/creators, caption excerpt', (t) => {
  const s = store(t);
  const g1 = s.upsert({ key: 'g1', creator: 'ann', title: 'Alpha [123456789]', audience: 'general' }, 1);
  const g2 = s.upsert({ key: 'g2', creator: 'bob', title: 'Beta', audience: 'general' }, 2);
  const a1 = s.upsert({ key: 'a1', creator: 'adult_creator', title: 'Adult title', audience: 'adult' }, 3);
  s.recordSourceMeta(g1.id, sourceMeta.fromJob({
    description: `by the sea #beach ${'x'.repeat(900)}`, sourceTags: ['Ocean Life'],
  }));
  s.recordSourceMeta(a1.id, sourceMeta.fromJob({ description: 'adult caption #secret', sourceTags: ['SecretTag'] }));
  s.addUserTags([g2.id], ['mine']);
  s.addUserTags([a1.id], ['adultonly']);

  const keys = (r) => r.items.map((x) => x.key).sort();
  assert.deepEqual(keys(s.listMeta({ audience: 'general', tagged: 'no-user' })), ['g1']);
  assert.deepEqual(keys(s.listMeta({ audience: 'general', caption: 'none' })), ['g2']);
  assert.deepEqual(keys(s.listMeta({ audience: 'general', caption: 'any' })), ['g1']);
  const row = s.listMeta({ audience: 'general' }).items.find((x) => x.key === 'g1');
  assert.ok(row.caption.startsWith('by the sea #beach'));
  assert.ok(row.caption.length <= 500, 'list caption is a bounded excerpt');
  assert.equal(row.hasDescription, true);

  const general = s.metaCounts('general');
  assert.equal(general.items, 2);
  assert.equal(general.needsUserTags, 1);
  assert.equal(general.needsCaption, 1);
  assert.equal(general.withUserTags, 1);
  const global = s.metaCounts();
  assert.equal(global.items, 3, 'no audience keeps the old global meaning');
  assert.equal(global.needsUserTags, 1);

  const cloudGeneral = s.tagCounts({ audience: 'general' }).map((x) => x.norm);
  assert.ok(cloudGeneral.includes('ocean life'));
  assert.ok(!cloudGeneral.includes('secrettag'), 'general cloud names no 18+ tag');
  assert.ok(!cloudGeneral.includes('adultonly'));
  assert.ok(s.tagCounts({}).map((x) => x.norm).includes('secrettag'), 'unscoped cloud unchanged');
  assert.deepEqual(s.creatorCounts({ audience: 'general' }).map((c) => c.creator).sort(), ['ann', 'bob']);
});

test('accept and remove flows use the existing tag endpoint semantics', (t) => {
  const s = store(t);
  const g1 = s.upsert({ key: 'g1', creator: 'ann', title: 'Alpha', audience: 'general' }, 1);
  s.recordSourceMeta(g1.id, sourceMeta.fromJob({ description: 'sea #beach', sourceTags: ['Ocean Life'] }));
  const row = s.listMeta({ audience: 'general' }).items[0];
  const sugg = META.suggestions(row, null);
  assert.deepEqual(sugg.map((x) => x.label), ['oceanlife']);
  // Accept: applies as a user tag through addUserTags (the endpoint's store call).
  assert.deepEqual(s.addUserTags([g1.id], sugg.map((x) => x.label)).changed, [g1.id]);
  assert.deepEqual(s.getMeta(g1.id).tags.user, ['oceanlife']);
  // Accepting again is a no-op, and an already-applied source tag is skipped
  // with the existing reason (why it is never suggested).
  assert.deepEqual(s.addUserTags([g1.id], ['oceanlife']).changed, []);
  const skipped = s.addUserTags([g1.id], ['beach']);
  assert.ok(skipped.skipped.some((x) => /already a caption tag/.test(x.reason)));
  // Remove: only the user tag goes; source tags stay.
  assert.deepEqual(s.removeUserTags([g1.id], ['oceanlife']).changed, [g1.id]);
  assert.deepEqual(s.getMeta(g1.id).tags.user, []);
  assert.deepEqual(s.getMeta(g1.id).tags.site, ['Ocean Life']);
  // Metadata edits never change the audience.
  assert.equal(s.getById(g1.id).audience, 'general');
});

test('hub wiring: queue, table, honest states, gaps stated, shell updated', () => {
  assert.match(hubJs, /window\.GrabbitMetadata/);
  assert.match(hubJs, /Triage queue/);
  assert.match(hubJs, /in this loaded window/);
  assert.match(hubJs, /Dismiss for this session only \(not saved\)/);
  assert.match(hubJs, /Advance after tagging/);
  assert.match(hubJs, /Your input is kept/);
  assert.match(hubJs, /no caption-edit endpoint/);
  assert.match(hubJs, /no tag-merge endpoint/);
  assert.match(hubJs, /site ID hidden/);
  assert.match(serverJs, /store\.metaCounts\(q\.audience\)/);
  assert.match(serverJs, /caption: q\.caption/);
  assert.match(read('public/hub/index.html'), /\/hub\/metadata\.js/);
  const sw = read('public/sw.js');
  assert.match(sw, /const CACHE = 'grabbit-v58';/);
  assert.match(sw, /'\/hub\/metadata\.js',/);
});
