'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SR = require('../source-rules');
const audience = require('../audience');

test('sanitize: known values only, never General for an 18+ site', () => {
  assert.deepEqual(SR.sanitize({ tiktok: 'general', fikfap: 'adult', redgifs: 'general', x: 'maybe', '': 'adult' }), { tiktok: 'general', fikfap: 'adult' });
  assert.deepEqual(SR.sanitize(null), {});
  assert.deepEqual(SR.sanitize([1]), {});
});

test('store: set, remove, refuse; ruleFor matches by site, host or extractor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-sr-'));
  const file = path.join(dir, 'source-rules.json');
  const store = SR.createStore(file, (f, v) => fs.writeFileSync(f, JSON.stringify(v)));
  store.set('TikTok', 'general');
  store.set('fikfap', 'adult');
  assert.throws(() => store.set('redgifs', 'general'), /18\+ site/);
  assert.throws(() => store.set('tiktok', 'bogus'), /rule must be/);
  assert.equal(store.ruleFor({ site: 'tiktok' }), 'general');
  assert.equal(store.ruleFor({ sourceUrl: 'https://www.tiktok.com/@a/video/1' }), 'general');
  assert.equal(store.ruleFor({ site: 'fikfap' }), 'adult');
  assert.equal(store.ruleFor({ site: 'youtube' }), null);
  assert.equal(store.ruleFor({ sourceUrl: 'https://tiktok.com.attacker.example/v' }), null);
  // Lookalike hosts never borrow a General rule; an 18+ rule may match loosely.
  for (const j of [{ site: 'tiktok.net' }, { sourceUrl: 'https://tiktok.net/x' }, { sourceUrl: 'https://tik-tok.com/x' }, { site: 'tik_tok' }]) {
    assert.equal(store.ruleFor(j), null, JSON.stringify(j));
  }
  assert.equal(store.ruleFor({ extractor: 'TikTok' }), 'general');
  assert.equal(store.ruleFor({ sourceUrl: 'https://vm.tiktok.com/x' }), 'general');
  assert.equal(store.ruleFor({ sourceUrl: 'https://fik-fap.net/x' }), 'adult');
  store.set('tiktok', '');
  assert.equal(store.ruleFor({ site: 'tiktok' }), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { fikfap: 'adult' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('audience.classify: a General rule never beats an 18+ signal; an 18+ rule always wins', () => {
  const store = { profiles: [] };
  const c = (input) => audience.classify(input, store).audience;
  assert.equal(c({ creatorKey: 'x', site: 'tiktok', sourceRule: 'general' }), 'general');
  assert.equal(c({ creatorKey: 'x', site: 'tiktok' }), 'unknown');
  assert.equal(c({ creatorKey: 'x', site: 'tiktok', sourceRule: 'general', prior: 'adult' }), 'adult');
  assert.equal(c({ creatorKey: 'x', site: 'tiktok', sourceRule: 'general', requested: 'adult' }), 'adult');
  assert.equal(c({ creatorKey: 'x', site: 'pornhub', sourceRule: 'general' }), 'adult');
  assert.equal(c({ creatorKey: 'x', site: 'fikfap', sourceRule: 'adult', prior: 'general', priorByHand: true }), 'adult');
});

test('ruleFor: a landing URL brings in an 18+ rule, never a General one', () => {
  const rules = SR.sanitize({ fikfap: 'adult', tiktok: 'general' });
  // A generic short link that lands on the 18+-ruled site.
  assert.equal(SR.ruleFor(rules, { site: 'generic', sourceUrl: 'https://short.example/x', resolvedUrl: 'https://fikfap.com/post/1' }), 'adult');
  // The 18+ landing rule beats a General rule for the pasted site.
  assert.equal(SR.ruleFor(rules, { site: 'tiktok', sourceUrl: 'https://vm.tiktok.com/x', resolvedUrl: 'https://fikfap.com/post/1' }), 'adult');
  // A General landing site lends nothing.
  assert.equal(SR.ruleFor(rules, { site: 'generic', sourceUrl: 'https://short.example/x', resolvedUrl: 'https://www.tiktok.com/@a/video/1' }), null);
});

test('ruleFor: an 18+ rule survives subdomains, a trailing dot and other TLDs, pasted or landed', () => {
  const rules = SR.sanitize({ fikfap: 'adult', tiktok: 'general' });
  for (const u of ['https://cdn.fikfap.com/p', 'https://fikfap.com./p', 'https://fikfap.co.uk/p', 'https://a.b.fikfap.io/p', 'https://FIKFAP.COM/p']) {
    assert.equal(SR.ruleFor(rules, { sourceUrl: u }), 'adult', `pasted ${u}`);
    assert.equal(SR.ruleFor(rules, { site: 'generic', sourceUrl: 'https://s.example/x', resolvedUrl: u }), 'adult', `landed ${u}`);
  }
  // Loose matching is for 18+ only: a General rule still needs the exact site.
  for (const u of ['https://cdn.tiktok.co.uk/x', 'https://tiktok.com./x']) {
    assert.notEqual(SR.ruleFor(rules, { site: 'generic', sourceUrl: 'https://s.example/x', resolvedUrl: u }), 'general', u);
  }
  assert.equal(SR.ruleFor(rules, { sourceUrl: 'https://www.youtube.com/watch?v=fikfap' }), null);
});
