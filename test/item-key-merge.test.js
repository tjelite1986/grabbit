'use strict';
// A YouTube video's two registry keys (`yt:<id>` and `id:youtube:<id>`) name
// one item. New writes land on the site-id key, and rows written before that
// are merged at open, with everything that points at them moved along.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const itemStore = require('../item-store');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-keymerge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('canonicalItemKey maps the YouTube URL key to the site-id key only', () => {
  assert.equal(itemStore.canonicalItemKey('yt:abc'), 'id:youtube:abc');
  assert.equal(itemStore.canonicalItemKey('id:youtube:abc'), 'id:youtube:abc');
  assert.equal(itemStore.canonicalItemKey('id:tiktok:1'), 'id:tiktok:1');
  assert.equal(itemStore.canonicalItemKey('example.com/v/1'), 'example.com/v/1');
  assert.equal(itemStore.canonicalItemKey('yt:'), 'yt:');
});

test('a save under both YouTube keys makes one item, found by either key', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  const entry = { filename: 'jawed - Me at the zoo.opus', at: 10, channel: null, lib: 'music' };
  const set = { 'yt:zoo': entry, 'id:youtube:zoo': entry };
  assert.equal(itemStore.registryItems(set).length, 1);
  const r = s.importRegistry(set);
  assert.equal(r.added, 1);
  // The same save imported again (boot after markDownloaded) adds nothing.
  assert.equal(s.importRegistry(set).added, 0);
  const n = s.db.prepare("SELECT COUNT(*) AS n FROM items WHERE filename = 'jawed - Me at the zoo.opus'").get().n;
  assert.equal(n, 1);
  const row = s.get('yt:zoo');
  assert.equal(row.key, 'id:youtube:zoo');
  assert.equal(row.site, 'youtube');
  assert.equal(row.source_id, 'zoo');
  assert.equal(row.library, 'music');
  assert.equal(s.get('id:youtube:zoo').id, row.id);
});

test('a registry holding only the URL key still gets the site-id item key', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  s.importRegistry({ 'yt:old': { filename: 'a_-_b.mp4', at: 1, channel: null } });
  assert.equal(s.get('id:youtube:old').filename, 'a_-_b.mp4');
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM items WHERE key LIKE 'yt:%'").get().n, 0);
});

// Writes rows the way the store did before keys were canonical.
function seedLegacy(file) {
  const s = itemStore.open(file);
  const db = s.db;
  const ins = db.prepare(`INSERT INTO items (key, site, source_id, kind, audience, audience_reasons, filename, title,
    origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const alias = ins.run('yt:pair', 'youtube', 'pair', 'audio', 'general', '["by hand"]', 'Song.opus', 'Alias title',
    'registry', 5, 5).lastInsertRowid;
  const canon = ins.run('id:youtube:pair', 'youtube', 'pair', 'audio', 'unknown', '["registry channel none"]', 'Song.opus', null,
    'registry', 9, 9).lastInsertRowid;
  const lone = ins.run('yt:lone', null, null, 'video', 'unknown', null, 'Lone.mp4', null, 'registry', 3, 3).lastInsertRowid;
  db.prepare("UPDATE items SET library = 'music' WHERE id = ?").run(alias);
  db.prepare("INSERT INTO deliveries (item_id, destination, status, filename, at) VALUES (?, 'main', 'dropped', 'Song.opus', 6)").run(alias);
  const tag = db.prepare('INSERT INTO item_tags (item_id, origin, kind, label, norm, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  tag.run(alias, 'site', 'tag', 'Rock', 'rock', 6);
  tag.run(alias, 'site', 'tag', 'Live', 'live', 6);
  tag.run(canon, 'site', 'tag', 'Rock', 'rock', 7);
  db.prepare("INSERT INTO item_source_meta (item_id, extractor, description, captured_at, updated_at) VALUES (?, 'youtube', 'from alias', 6, 6)").run(alias);
  db.prepare("INSERT INTO meta_sync (item_id, target, synced_rev, synced_at) VALUES (?, 'navidrome', 1, 6)").run(alias);
  db.prepare("INSERT INTO file_hashes (root, rel, bytes, mtime_ms, item_id, link, seen_at) VALUES ('music', 'Song.opus', 1, 1, ?, 'filename', 6)").run(alias);
  const cat = db.prepare("INSERT INTO categories (name, norm, adult, created_at, updated_at) VALUES ('Fav', 'fav', 0, 1, 1)").run().lastInsertRowid;
  db.prepare('INSERT INTO item_categories (item_id, category_id, at) VALUES (?, ?, 6)').run(alias, cat);
  s.close();
  return { alias, canon, lone };
}

test('open merges a legacy URL-key row into its site-id row and moves what points at it', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'items.db');
  const ids = seedLegacy(file);
  const s = itemStore.open(file, { now: () => Date.UTC(2026, 11, 20) });
  t.after(() => s.close());
  assert.equal(s.keyMerge.merged, 1);
  assert.equal(s.keyMerge.renamed, 1);
  assert.ok(s.keyMerge.backup && fs.existsSync(s.keyMerge.backup), 'a copy is kept before the repair');

  const db = s.db;
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items WHERE key LIKE 'yt:%'").get().n, 0);
  assert.equal(s.getById(ids.alias), null);
  const row = s.get('yt:pair');
  assert.equal(row.id, ids.canon);
  // Tighter audience wins with its reason; the known values fill the gaps.
  assert.equal(row.audience, 'general');
  assert.equal(row.audience_reasons, '["by hand"]');
  assert.equal(row.library, 'music');
  assert.equal(row.title, 'Alias title');
  assert.equal(row.created_at, 5);

  const count = (sql) => db.prepare(sql).all(ids.canon);
  assert.equal(count('SELECT * FROM deliveries WHERE item_id = ?').length, 1);
  assert.deepEqual(count('SELECT norm FROM item_tags WHERE item_id = ? ORDER BY norm').map((r) => r.norm), ['live', 'rock']);
  assert.equal(count('SELECT * FROM item_source_meta WHERE item_id = ?')[0].description, 'from alias');
  assert.equal(count('SELECT * FROM meta_sync WHERE item_id = ?').length, 1);
  assert.equal(count('SELECT * FROM file_hashes WHERE item_id = ?').length, 1);
  assert.equal(count('SELECT * FROM item_categories WHERE item_id = ?').length, 1);

  const lone = s.get('yt:lone');
  assert.equal(lone.id, ids.lone);
  assert.equal(lone.key, 'id:youtube:lone');
  assert.equal(lone.site, 'youtube');
  assert.equal(lone.source_id, 'lone');

  // The tag guards came back.
  assert.throws(() => db.prepare("DELETE FROM item_tags WHERE origin = 'site'").run(), /cannot be removed/);
  assert.throws(() => db.prepare("UPDATE item_tags SET label = 'x'").run(), /never rewritten/);
  assert.equal(db.pragma('foreign_key_check').length, 0);
});

test('the repair is a no-op on the next open and never lowers an 18+ audience', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'items.db');
  const s0 = itemStore.open(file);
  const ins = s0.db.prepare(`INSERT INTO items (key, kind, audience, filename, origin, created_at, updated_at)
    VALUES (?, 'video', ?, 'X.mp4', 'registry', 1, 1)`);
  ins.run('yt:adult', 'general');
  ins.run('id:youtube:adult', 'adult');
  s0.close();

  const s1 = itemStore.open(file);
  assert.equal(s1.keyMerge.merged, 1);
  assert.equal(s1.get('yt:adult').audience, 'adult');
  s1.close();

  const s2 = itemStore.open(file);
  t.after(() => s2.close());
  assert.equal(s2.keyMerge, null);
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('pre-keymerge')).length, 1);
});

test('a folded key keeps its 18+ channel and audio library on the kept item', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  const registry = {
    'id:youtube:mix': { filename: 'Mix.mp4', at: 1, channel: null },
    'yt:mix': { filename: 'Mix.mp4', at: 2, channel: '18plus', lib: 'music' },
    'id:youtube:url': { filename: 'U.mp4', at: 3, channel: null },
    'example.com/watch/url': { filename: 'U.mp4', at: 3, channel: '18plus' },
  };
  const before = JSON.stringify(registry);
  const list = itemStore.registryItems(registry);
  assert.equal(list.length, 2);
  assert.equal(JSON.stringify(registry), before, 'the registry itself is not changed');
  s.importRegistry(registry);
  assert.equal(s.get('yt:mix').audience, 'adult');
  assert.equal(s.get('id:youtube:url').audience, 'adult');
});

test('the audience index finds an item by either YouTube key', (t) => {
  const s = itemStore.open(path.join(tmpDir(t), 'items.db'));
  t.after(() => s.close());
  s.importRegistry({ 'id:youtube:a18': { filename: 'Stored name.mp4', at: 1, channel: '18plus' } });
  const idx = s.audienceIndex();
  assert.equal(idx.get('yt:a18').audience, 'adult');
  assert.equal(idx.get('id:youtube:a18').audience, 'adult');
});
