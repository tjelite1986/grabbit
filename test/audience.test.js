'use strict';
// The audience gate's rules, without a server: what an item is classified as,
// and which destination may receive it.
const test = require('node:test');
const assert = require('node:assert/strict');
const audience = require('../audience');
const profiles = require('../profiles');

const NOW = 1_700_000_000_000;
// The server's safeCreator() spelling, close enough for these names.
const keyOf = (n) => String(n || '').trim().replace(/\s+/g, '_');

function storeWith(list) {
  let store = profiles.emptyStore();
  for (const p of list) store = profiles.create(store, p, NOW).store;
  return store;
}

// A registry where `name` was saved to `channel` (null = server library).
function statsFor(entries) {
  const registry = {};
  entries.forEach(([name, channel], i) => {
    registry[`id:site:${i}`] = { filename: `${name}_-_clip ${i}.mp4`, at: NOW + i, channel };
  });
  return profiles.aliasStats(registry);
}
function synced(entries) {
  const stats = statsFor(entries);
  return { store: profiles.sync(profiles.emptyStore(), stats, NOW).store, stats };
}

// A third argument (old call sites passed registry stats) is ignored on purpose.
const classify = (input, store) => audience.classify(input, store, { keyOf });

test('a creator no profile knows is unknown, and no general app takes it', () => {
  const c = classify({ creatorKey: 'nobody' }, profiles.emptyStore(), new Map());
  assert.equal(c.audience, 'unknown');
  for (const dest of ['main', 'platform', 'posts']) {
    assert.match(audience.refusal(c, dest, { mediaType: dest === 'posts' ? 'image' : 'video' }), /not classified/);
  }
  assert.equal(audience.refusal(c, '18plus', { mediaType: 'video' }), null);
});

test('no creator at all is unknown', () => {
  for (const creatorKey of [null, '', 'unknown', 'Unknown']) {
    const c = classify({ creatorKey }, storeWith([{ name: 'unknown', audience: 'general' }]), new Map());
    assert.equal(c.audience, 'unknown', String(creatorKey));
  }
});

test('a hand-made general profile makes its creator general, by name or alias spelling', () => {
  const store = storeWith([{ name: 'Jane Doe', audience: 'general' }]);
  for (const creatorKey of ['Jane Doe', 'jane doe', 'Jane_Doe']) {
    const c = classify({ creatorKey }, store, new Map());
    assert.equal(c.audience, 'general', creatorKey);
    assert.equal(audience.refusal(c, 'main', { mediaType: 'video' }), null);
    assert.equal(audience.refusal(c, 'posts', { mediaType: 'image' }), null);
  }
});

test('an account on the same platform matches; the same handle elsewhere does not', () => {
  const store = storeWith([{ name: 'Someone', audience: 'general', accounts: [{ platform: 'tiktok', handle: 'janed' }] }]);
  assert.equal(classify({ creatorKey: 'other', handle: 'janed', site: 'tiktok' }, store, new Map()).audience, 'general');
  assert.equal(classify({ creatorKey: 'other', handle: 'janed', site: 'instagram' }, store, new Map()).audience, 'unknown');
});

test('a delivery is not a classification: registry profiles stay unknown wherever they were saved', () => {
  for (const channel of ['main', 'platform', null]) {
    const reg = synced([['alice', channel]]);
    assert.equal(reg.store.profiles[0].audience, 'general', 'the sync files the alias under general');
    assert.notEqual(reg.store.profiles[0].origin, 'manual');
    const c = classify({ creatorKey: 'alice' }, reg.store);
    assert.equal(c.audience, 'unknown', String(channel));
    assert.match(c.reasons.join(';'), /not classified by hand/);
    for (const dest of ['main', 'platform', 'posts']) assert.match(audience.refusal(c, dest), /not classified/, dest);
  }
});

test('only a profile created by hand makes a creator general', () => {
  const c = classify({ creatorKey: 'alice' }, storeWith([{ name: 'alice', audience: 'general' }]));
  assert.equal(c.audience, 'general');
  assert.match(c.reasons[0], /classified by hand/);
  assert.equal(audience.refusal(c, 'main'), null);
});

test('every adult signal wins over a general profile', () => {
  const store = storeWith([{ name: 'alice', audience: 'general' }]);
  const signals = [
    { requested: 'adult' },
    { prior: 'adult' },
    { site: 'redgifs.com' },
    { site: 'RedGifs' },
    { extractor: 'erome' },
    { sourceUrl: 'https://www.xxxfollow.com/u/x' },
    { site: 'cdn.tik.porn' },
  ];
  for (const s of signals) {
    const c = classify({ creatorKey: 'alice', ...s }, store, new Map());
    assert.equal(c.audience, 'adult', JSON.stringify(s));
    for (const dest of ['main', 'platform', 'posts']) assert.match(audience.refusal(c, dest), /18\+/, dest);
  }
});

test('a general profile matched every way at once still loses to one adult signal', () => {
  const store = storeWith([
    { name: 'alice', audience: 'general', accounts: [{ platform: 'tiktok', handle: 'alice' }] },
  ]);
  const base = { creatorKey: 'alice', handle: 'alice', site: 'tiktok' };
  assert.equal(classify(base, store).audience, 'general');
  for (const s of [{ requested: 'adult' }, { prior: 'adult' }, { sourceUrl: 'https://redgifs.com/watch/x' }]) {
    const c = classify({ ...base, ...s }, store);
    assert.equal(c.audience, 'adult', JSON.stringify(s));
    assert.notEqual(c.profileId, store.profiles[0].id, 'the general profile is not credited');
  }
  // An adult profile that holds the handle on another platform wins too.
  const both = storeWith([
    { name: 'alice', audience: 'general', accounts: [{ platform: 'tiktok', handle: 'alice' }] },
    { name: 'Al', audience: 'adult', accounts: [{ platform: 'onlyfans', handle: 'alice' }] },
  ]);
  assert.equal(classify(base, both).audience, 'adult');
  // And stricter() never lets a general look outvote an adult one.
  const adult = classify({ ...base, requested: 'adult' }, store);
  assert.equal(audience.stricter(classify(base, store), adult).audience, 'adult');
  assert.equal(audience.stricter(adult, classify(base, store)).audience, 'adult');
});

test('a lookalike host is not an adult site, and a general profile still decides', () => {
  const store = storeWith([{ name: 'alice', audience: 'general' }]);
  for (const site of ['notredgifs.com', 'redgifs.com.example.com', 'example.com']) {
    assert.equal(classify({ creatorKey: 'alice', site }, store, new Map()).audience, 'general', site);
  }
});

test('the same name with an adult profile is adult, even when a general one exists too', () => {
  const store = storeWith([
    { name: 'sam', audience: 'general' },
    { name: 'sam', audience: 'adult' },
  ]);
  const c = classify({ creatorKey: 'sam' }, store, new Map());
  assert.equal(c.audience, 'adult');
  assert.ok(c.profileId);
});

test('a job can tighten to adult but nothing it says lowers the audience', () => {
  const store = storeWith([{ name: 'alice', audience: 'adult' }]);
  for (const requested of ['general', 'unknown', null, undefined, 'GENERAL', true]) {
    assert.equal(classify({ creatorKey: 'alice', requested }, store, new Map()).audience, 'adult', String(requested));
  }
  for (const prior of ['general', 'unknown', null]) {
    assert.equal(classify({ creatorKey: 'nobody', prior }, store, new Map()).audience, 'unknown', String(prior));
  }
});

test('stricter(): adult if either look is adult, general only if both are', () => {
  const g = { audience: 'general', reasons: ['g'], profileId: 1 };
  const a = { audience: 'adult', reasons: ['a'], profileId: 2 };
  const u = { audience: 'unknown', reasons: ['u'], profileId: null };
  assert.equal(audience.stricter(g, g).audience, 'general');
  assert.equal(audience.stricter(g, a).audience, 'adult');
  assert.equal(audience.stricter(a, g).audience, 'adult');
  assert.equal(audience.stricter(g, u).audience, 'unknown');
  assert.equal(audience.stricter(u, g).audience, 'unknown');
  assert.equal(audience.stricter(u, a).audience, 'adult');
});

test('Adshortis takes adult videos, never images', () => {
  const adult = { audience: 'adult', reasons: [] };
  assert.equal(audience.refusal(adult, '18plus', { mediaType: 'video' }), null);
  assert.match(audience.refusal(adult, '18plus', { mediaType: 'image' }), /videos only/);
});

test('refusal fails closed on bad input', () => {
  assert.match(audience.refusal({ audience: 'general' }, 'nowhere'), /Unknown destination/);
  for (const c of [null, undefined, {}, { audience: 'GENERAL' }, { audience: 'safe' }]) {
    assert.match(audience.refusal(c, 'main'), /not classified/, JSON.stringify(c));
  }
});

test('every destination is listed with an audience, and only Adshortis is adult', () => {
  const adult = Object.values(audience.DESTINATIONS).filter((d) => d.audience === 'adult').map((d) => d.id);
  assert.deepEqual(adult, ['18plus']);
  assert.ok(Object.values(audience.DESTINATIONS).every((d) => ['general', 'adult'].includes(d.audience)));
});

test('storedAudience never lowers', () => {
  assert.equal(audience.storedAudience('adult', 'general'), 'adult');
  assert.equal(audience.storedAudience('adult', 'unknown'), 'adult');
  assert.equal(audience.storedAudience('general', 'adult'), 'adult');
  assert.equal(audience.storedAudience('general', 'unknown'), 'general');
  assert.equal(audience.storedAudience(null, 'unknown'), 'unknown');
});

test('platforms match exactly; lookalike sites match no account', () => {
  const store = storeWith([{ name: 'Someone', audience: 'general', accounts: [{ platform: 'tiktok', handle: 'janed' }] }]);
  for (const site of ['tiktok', 'tiktok.com', 'www.tiktok.com', 'vm.tiktok.com']) {
    assert.equal(audience.platformOfSite(site), 'tiktok', site);
    assert.equal(classify({ creatorKey: 'other', handle: 'janed', site }, store, new Map()).audience, 'general', site);
  }
  for (const site of ['nottiktok.com', 'tiktok.com.example.com', 'tiktokclips', 'mytiktok', 'evil-tiktok.net']) {
    assert.equal(audience.platformOfSite(site), null, site);
    assert.equal(classify({ creatorKey: 'other', handle: 'janed', site }, store, new Map()).audience, 'unknown', site);
  }
  assert.equal(audience.platformOfSite('x'), 'x');
  assert.equal(audience.platformOfSite('box.com'), null);
});

test('an adult account matches its handle on any site, so an unknown site never drops the adult signal', () => {
  const store = storeWith([
    { name: 'Jane Doe', audience: 'general' },
    { name: 'Ada', audience: 'adult', accounts: [{ platform: 'tiktok', handle: 'ada99' }] },
  ]);
  for (const site of ['tiktok', 'tiktokuser', 'youtubetab', 'example.com', null]) {
    const c = classify({ creatorKey: 'Jane Doe', handle: 'ada99', site }, store, new Map());
    assert.equal(c.audience, 'adult', String(site));
  }
});

test('a registry profile classified general in the review queue is general; classified 18+ is adult', () => {
  const reg = synced([['alice', 'main'], ['bob', null]]);
  const [alice, bob] = ['alice', 'bob'].map((n) => reg.store.profiles.find((p) => p.name === n));
  const s1 = profiles.classifyProfiles(reg.store, [alice.id], 'general', NOW).store;
  assert.equal(classify({ creatorKey: 'alice' }, s1).audience, 'general');
  assert.equal(classify({ creatorKey: 'bob' }, s1).audience, 'unknown');
  const s2 = profiles.classifyProfiles(s1, [alice.id, bob.id], 'adult', NOW).store;
  for (const n of ['alice', 'bob']) assert.equal(classify({ creatorKey: n }, s2).audience, 'adult', n);
});

test('an item classified general by hand is general, but never against an adult signal', () => {
  const store = storeWith([{ name: 'ada', audience: 'adult' }]);
  const byHand = { prior: 'general', priorByHand: true };
  assert.equal(classify({ creatorKey: 'nobody', ...byHand }, store).audience, 'general');
  assert.equal(classify({ creatorKey: 'nobody', prior: 'general' }, store).audience, 'unknown', 'general without the hand mark is no evidence');
  assert.equal(classify({ creatorKey: 'nobody', prior: 'general', priorByHand: 'yes' }, store).audience, 'unknown');
  for (const s of [{ creatorKey: 'ada' }, { creatorKey: 'x', site: 'redgifs.com' }, { creatorKey: 'x', requested: 'adult' }]) {
    assert.equal(classify({ ...s, ...byHand }, store).audience, 'adult', JSON.stringify(s));
  }
});

test('kids library rule: only general passes; unknown, 18+ and anything malformed are refused', () => {
  const store = storeWith([{ name: 'alice', audience: 'general' }, { name: 'ada', audience: 'adult' }]);
  assert.equal(audience.kidsRefusal(classify({ creatorKey: 'alice' }, store)), null);
  assert.match(audience.kidsRefusal(classify({ creatorKey: 'nobody' }, store)), /only takes items classified general/);
  assert.match(audience.kidsRefusal(classify({ creatorKey: 'ada' }, store)), /never takes 18\+/);
  assert.match(audience.kidsRefusal(classify({ creatorKey: 'alice', site: 'redgifs.com' }, store)), /never takes 18\+/);
  for (const c of [null, undefined, {}, { audience: 'GENERAL' }, { audience: 'kids' }, 'general']) {
    assert.ok(audience.kidsRefusal(c), JSON.stringify(c));
  }
});

test('reddclips is never general by itself: no creator, a listing, or an alias once delivered all stay unknown', () => {
  const reg = synced([['someuser', 'main']]);
  for (const input of [
    { creatorKey: null, site: 'reddclips.com', sourceUrl: 'https://reddclips.com/r/pics' },
    { creatorKey: 'unknown', site: 'reddclips', sourceUrl: 'https://reddclips.com/r/pics/abc' },
    { creatorKey: 'someuser', handle: 'someuser', site: 'reddclips.com', sourceUrl: 'https://reddclips.com/r/pics/abc' },
  ]) {
    const c = classify(input, reg.store);
    assert.equal(c.audience, 'unknown', JSON.stringify(input));
    assert.ok(audience.refusal(c, 'main'));
  }
  // Only the owner's hand makes it general.
  const s = profiles.classifyProfiles(reg.store, [reg.store.profiles[0].id], 'general', NOW).store;
  assert.equal(classify({ creatorKey: 'someuser', site: 'reddclips.com' }, s).audience, 'general');
});

test('indexProfiles narrows matchProfiles and classify without changing an answer', () => {
  const { safeCreator } = require('../name-safety');
  const profiles = require('../profiles');
  let store = profiles.emptyStore();
  const names = ['Jane Doe', 'jane doe', 'Ada', 'Twin', 'Twin', 'Bob', 'Zed'];
  const auds = ['general', 'adult'];
  names.forEach((name, i) => {
    store = profiles.create(store, {
      name,
      audience: auds[i % 2],
      accounts: i % 2 ? [{ platform: i % 4 ? 'tiktok' : 'instagram', handle: name.toLowerCase() }] : [],
    }, 1).store;
  });
  // Registry-synced profiles carry aliases and no manual name.
  store = profiles.sync(store, new Map([['Ada', { name: 'Ada', lastAt: 1 }], ['Ghost', { name: 'Ghost', lastAt: 2 }]]), 3).store;
  const index = audience.indexProfiles(store, safeCreator);
  const creators = ['Jane Doe', 'jane doe', 'Ada', 'Twin', 'Ghost', 'Bob', 'nobody', '', 'unknown'];
  for (const c of creators) {
    for (const site of ['tiktok.com', 'instagram.com', 'redgifs.com', null]) {
      for (const prior of [null, 'general', 'adult']) {
        const input = { creatorKey: c, handle: c, site, prior, priorByHand: prior === 'general' };
        assert.deepEqual(
          audience.classify(input, store, { keyOf: safeCreator, index }),
          audience.classify(input, store, { keyOf: safeCreator }),
          JSON.stringify(input)
        );
      }
    }
  }
  // An index built for another store is ignored, not trusted.
  const other = audience.indexProfiles(profiles.emptyStore(), safeCreator);
  assert.deepEqual(
    audience.matchProfiles(store, { creatorKey: 'ada', handle: 'ada', platform: 'tiktok' }, safeCreator, other),
    audience.matchProfiles(store, { creatorKey: 'ada', handle: 'ada', platform: 'tiktok' }, safeCreator)
  );
});

test('a landing URL on an 18+ site makes the item adult, even for a general creator', () => {
  const store = storeWith([{ name: 'Jane Doe', audience: 'general' }]);
  const c = classify({ creatorKey: 'Jane Doe', handle: 'Jane Doe', site: 'generic', sourceUrl: 'https://short.example/x', resolvedUrl: 'https://xhamster2.com/videos/x-1' }, store);
  assert.equal(c.audience, 'adult');
  assert.match(c.reasons.join(' '), /18\+ site/);
  const plain = classify({ creatorKey: 'Jane Doe', handle: 'Jane Doe', site: 'generic', sourceUrl: 'https://short.example/x', resolvedUrl: 'https://www.youtube.com/watch?v=x' }, store);
  assert.equal(plain.audience, 'general');
});
