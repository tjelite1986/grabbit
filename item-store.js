'use strict';
// Grabbit 2.0 item store: one row per downloaded item and one per delivery
// into an app, in SQLite (WAL). Profiles, rules and the downloaded registry
// stay in their JSON files; this store only reads the registry and never
// writes to any of them.
//
// Rules, each one a promise to the owner:
// - Migrations never lose rows. An existing database is copied (VACUUM INTO)
//   before its schema changes, and every migration runs in one transaction.
// - A database newer than this code is refused, not downgraded.
// - The audience of an item never drops from adult, and an item that is not
//   general can never get a "dropped" delivery into a general app. Both rules
//   are triggers, so they hold for any code path that reaches the database.
// - Only the owner's hand makes an item general on its own: classifyItems()
//   sets classified_by_hand, and the gate reads a general item as evidence only
//   with that mark. An 18+ item is never classified general (the trigger).
// - The registry import is additive and read-only: it inserts what is
//   missing and never changes an item it already has, except to tighten its
//   audience.

const fs = require('fs');
const path = require('path');
const itemMeta = require('./item-meta');
const library = require('./library');
const mediaViewer = require('./media-viewer');

const GENERAL_DESTINATIONS = ['main', 'platform', 'posts', 'egram'];
const ADULT_DESTINATIONS = ['18plus'];
// The lists as schema v1 knew them. Migrations are history: they must create
// the same schema on every run, whatever the constants above say today.
const V1_GENERAL = ['main', 'platform', 'posts'];
const V1_ADULT = ['18plus'];
const V3_DESTINATIONS = ['main', 'platform', 'posts', 'egram', '18plus'];
const V3_GENERAL = ['main', 'platform', 'posts', 'egram'];
const INBOX_STATES = ['held', 'ready', 'delivered', 'duplicate'];
const DELIVERY_STATUSES = ['dropped', 'taken', 'refused', 'failed'];

const q = (list) => list.map((v) => `'${v}'`).join(', ');

// Each entry moves the schema from version index to index + 1.
const MIGRATIONS = [
  `
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    site TEXT,
    source_id TEXT,
    source_url TEXT,
    kind TEXT CHECK (kind IN ('video', 'image', 'audio') OR kind IS NULL),
    audience TEXT NOT NULL DEFAULT 'unknown' CHECK (audience IN ('general', 'adult', 'unknown')),
    audience_reasons TEXT,
    profile_id INTEGER,
    creator TEXT,
    title TEXT,
    filename TEXT,
    sha256 TEXT,
    bytes INTEGER,
    origin TEXT NOT NULL CHECK (origin IN ('registry', 'save')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX items_sha256 ON items (sha256) WHERE sha256 IS NOT NULL;
  CREATE INDEX items_filename ON items (filename) WHERE filename IS NOT NULL;

  CREATE TABLE deliveries (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items (id),
    destination TEXT NOT NULL CHECK (destination IN (${q([...V1_GENERAL, ...V1_ADULT])})),
    status TEXT NOT NULL CHECK (status IN (${q(DELIVERY_STATUSES)})),
    filename TEXT,
    detail TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX deliveries_item ON deliveries (item_id, destination);

  CREATE TRIGGER items_audience_never_lowered
  BEFORE UPDATE OF audience ON items
  WHEN OLD.audience = 'adult' AND NEW.audience <> 'adult'
  BEGIN
    SELECT RAISE(ABORT, 'the audience of an 18+ item cannot be lowered');
  END;

  CREATE TRIGGER deliveries_general_needs_general_item
  BEFORE INSERT ON deliveries
  WHEN NEW.status IN ('dropped', 'taken')
    AND NEW.destination IN (${q(V1_GENERAL)})
    AND (SELECT audience FROM items WHERE id = NEW.item_id) IS NOT 'general'
  BEGIN
    SELECT RAISE(ABORT, 'an item that is not classified general cannot be delivered to a general app');
  END;

  CREATE TRIGGER deliveries_adult_takes_no_images
  BEFORE INSERT ON deliveries
  WHEN NEW.status IN ('dropped', 'taken')
    AND NEW.destination IN (${q(V1_ADULT)})
    AND (SELECT kind FROM items WHERE id = NEW.item_id) = 'image'
  BEGIN
    SELECT RAISE(ABORT, 'the 18+ app takes videos only');
  END;
  `,
  // v2: the owner's hand classification of a single item (review queue).
  `
  ALTER TABLE items ADD COLUMN classified_by_hand INTEGER NOT NULL DEFAULT 0 CHECK (classified_by_hand IN (0, 1));
  CREATE INDEX items_audience ON items (audience, updated_at);
  CREATE INDEX deliveries_refused ON deliveries (item_id, at) WHERE status = 'refused';
  `,
  // v3: egram as a general destination (the destination list is a CHECK, so
  // the table is rebuilt with every row kept), and the Instagram inbox.
  `
  CREATE TABLE deliveries_v3 (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items (id),
    destination TEXT NOT NULL CHECK (destination IN (${q(V3_DESTINATIONS)})),
    status TEXT NOT NULL CHECK (status IN (${q(DELIVERY_STATUSES)})),
    filename TEXT,
    detail TEXT,
    at INTEGER NOT NULL
  );
  INSERT INTO deliveries_v3 (id, item_id, destination, status, filename, detail, at)
    SELECT id, item_id, destination, status, filename, detail, at FROM deliveries;
  DROP TABLE deliveries;
  ALTER TABLE deliveries_v3 RENAME TO deliveries;
  CREATE INDEX deliveries_item ON deliveries (item_id, destination);
  CREATE INDEX deliveries_refused ON deliveries (item_id, at) WHERE status = 'refused';

  CREATE TRIGGER deliveries_general_needs_general_item
  BEFORE INSERT ON deliveries
  WHEN NEW.status IN ('dropped', 'taken')
    AND NEW.destination IN (${q(V3_GENERAL)})
    AND (SELECT audience FROM items WHERE id = NEW.item_id) IS NOT 'general'
  BEGIN
    SELECT RAISE(ABORT, 'an item that is not classified general cannot be delivered to a general app');
  END;

  CREATE TRIGGER deliveries_adult_takes_no_images
  BEFORE INSERT ON deliveries
  WHEN NEW.status IN ('dropped', 'taken')
    AND NEW.destination IN (${q(V1_ADULT)})
    AND (SELECT kind FROM items WHERE id = NEW.item_id) = 'image'
  BEGIN
    SELECT RAISE(ABORT, 'the 18+ app takes videos only');
  END;

  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    entry TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('media', 'profile')),
    item_id INTEGER REFERENCES items (id),
    username TEXT NOT NULL,
    group_key TEXT,
    group_size INTEGER,
    media_file TEXT,
    sidecar_file TEXT,
    state TEXT NOT NULL CHECK (state IN (${q(INBOX_STATES)})),
    reason TEXT,
    received_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    settled_at INTEGER,
    purged_at INTEGER,
    CHECK (kind = 'profile' OR item_id IS NOT NULL)
  );
  CREATE INDEX inbox_state ON inbox (state, received_at);
  CREATE INDEX inbox_user ON inbox (username);
  CREATE INDEX inbox_item ON inbox (item_id) WHERE item_id IS NOT NULL;
  `,
  // v4: metadata and duplicates.
  // - The owner's title and creator live beside the source's, never over them:
  //   a later save refreshes items.title/creator from the source and leaves the
  //   edits alone. The audience gate never reads either column.
  // - Source metadata (caption, raw record) one row per item; tags one row per
  //   (item, origin, kind, norm), so a tag is stored once per origin.
  // - Source and caption tags cannot be deleted or rewritten: triggers.
  // - meta_rev counts the owner's metadata edits; meta_sync is where a later
  //   connector to the apps will record which revision it has sent.
  // - file_hashes: what the duplicate scan read, one row per file, keyed on
  //   (root, rel). It only describes files; nothing here deletes one.
  `
  ALTER TABLE items ADD COLUMN title_edit TEXT;
  ALTER TABLE items ADD COLUMN creator_edit TEXT;
  ALTER TABLE items ADD COLUMN meta_rev INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE item_source_meta (
    item_id INTEGER PRIMARY KEY REFERENCES items (id),
    extractor TEXT,
    description TEXT,
    raw TEXT,
    captured_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE item_tags (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items (id),
    origin TEXT NOT NULL CHECK (origin IN ('site', 'caption', 'user')),
    kind TEXT NOT NULL DEFAULT 'tag' CHECK (kind IN ('tag', 'category')),
    label TEXT NOT NULL,
    norm TEXT NOT NULL CHECK (length(norm) > 0),
    created_at INTEGER NOT NULL,
    UNIQUE (item_id, origin, kind, norm)
  );
  CREATE INDEX item_tags_norm ON item_tags (norm, origin);
  CREATE INDEX item_tags_item ON item_tags (item_id);

  CREATE TRIGGER item_tags_source_kept
  BEFORE DELETE ON item_tags
  WHEN OLD.origin <> 'user'
  BEGIN
    SELECT RAISE(ABORT, 'a tag from the source cannot be removed');
  END;

  CREATE TRIGGER item_tags_never_rewritten
  BEFORE UPDATE ON item_tags
  BEGIN
    SELECT RAISE(ABORT, 'a tag is added or removed, never rewritten');
  END;

  CREATE TABLE item_edits (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items (id),
    field TEXT NOT NULL CHECK (field IN ('title', 'creator', 'tag_add', 'tag_remove')),
    old_value TEXT,
    new_value TEXT,
    batch TEXT,
    by TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX item_edits_item ON item_edits (item_id, id);

  CREATE TABLE meta_sync (
    item_id INTEGER NOT NULL REFERENCES items (id),
    target TEXT NOT NULL,
    synced_rev INTEGER NOT NULL,
    synced_at INTEGER NOT NULL,
    detail TEXT,
    PRIMARY KEY (item_id, target)
  );

  CREATE TABLE file_hashes (
    id INTEGER PRIMARY KEY,
    root TEXT NOT NULL,
    rel TEXT NOT NULL,
    dev INTEGER,
    ino INTEGER,
    bytes INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    sha256 TEXT,
    item_id INTEGER REFERENCES items (id),
    link TEXT NOT NULL DEFAULT 'none' CHECK (link IN ('filename', 'ambiguous', 'none')),
    error TEXT,
    seen_at INTEGER NOT NULL,
    hashed_at INTEGER,
    gone_at INTEGER,
    UNIQUE (root, rel)
  );
  CREATE INDEX file_hashes_sha ON file_hashes (sha256) WHERE sha256 IS NOT NULL AND gone_at IS NULL;
  CREATE INDEX deliveries_filename ON deliveries (filename) WHERE filename IS NOT NULL;

  CREATE TABLE dupe_acks (
    sha256 TEXT PRIMARY KEY,
    members TEXT NOT NULL,
    note TEXT,
    by TEXT,
    at INTEGER NOT NULL
  );

  CREATE TABLE settings (
    name TEXT PRIMARY KEY,
    value TEXT,
    updated_at INTEGER NOT NULL
  );
  `,
  // v5: duplicate copies the owner removed. The file sits in Grabbit's trash
  // folder (trash_name) until it is restored or purged after the hold time.
  `
  CREATE TABLE dupe_trash (
    id INTEGER PRIMARY KEY,
    file_id INTEGER,
    root TEXT NOT NULL,
    rel TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    trash_name TEXT NOT NULL UNIQUE,
    by TEXT,
    at INTEGER NOT NULL,
    restored_at INTEGER,
    purged_at INTEGER
  );
  CREATE INDEX dupe_trash_held ON dupe_trash (at) WHERE restored_at IS NULL AND purged_at IS NULL;
  `,
  // v6: Grabbit 2.1 library. Virtual views only: categories and the owner's
  // short/long/movie correction live here, no file is moved or copied. A
  // category is general or adult, and an item joins only a category of its own
  // audience (trigger); a category never holds a file twice.
  `
  ALTER TABLE items ADD COLUMN format_override TEXT CHECK (format_override IN ('short', 'long', 'movie') OR format_override IS NULL);

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    parent_id INTEGER REFERENCES categories (id),
    name TEXT NOT NULL,
    norm TEXT NOT NULL CHECK (length(norm) > 0),
    adult INTEGER NOT NULL DEFAULT 0 CHECK (adult IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX categories_sibling ON categories (COALESCE(parent_id, 0), adult, norm);

  CREATE TABLE item_categories (
    item_id INTEGER NOT NULL REFERENCES items (id),
    category_id INTEGER NOT NULL REFERENCES categories (id),
    at INTEGER NOT NULL,
    by TEXT,
    PRIMARY KEY (item_id, category_id)
  );
  CREATE INDEX item_categories_cat ON item_categories (category_id);

  CREATE TRIGGER item_categories_audience_match
  BEFORE INSERT ON item_categories
  WHEN (SELECT adult FROM categories WHERE id = NEW.category_id) = 1
         AND (SELECT audience FROM items WHERE id = NEW.item_id) IS NOT 'adult'
    OR (SELECT adult FROM categories WHERE id = NEW.category_id) = 0
         AND (SELECT audience FROM items WHERE id = NEW.item_id) IS NOT 'general'
  BEGIN
    SELECT RAISE(ABORT, 'an item joins only a category of its own audience');
  END;

  CREATE TABLE library_log (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL,
    detail TEXT,
    by TEXT,
    at INTEGER NOT NULL
  );
  `,  // v7: which audio library a saved audio file was filed into (Navidrome
  // music or kids, audiobooks, audio stories, other audio), so the library
  // views can show each in its own section. NULL = not known (not audio, or a
  // save from before this column whose file could not be found).
  `
  ALTER TABLE items ADD COLUMN library TEXT CHECK (library IN ('music', 'kids', 'audiobooks', 'stories', 'audio') OR library IS NULL);
  `,
];
const AUDIO_LIBRARIES = ['music', 'kids', 'audiobooks', 'stories', 'audio'];
const audioLibraryOf = (v) => (typeof v === 'string' && AUDIO_LIBRARIES.includes(v) ? v : null);
// The kind a file name says (video, image or audio), or null. Registry rows
// carry only the file name, and the library places an item by its kind.
function kindOfFilename(name) {
  const k = mediaViewer.kindOfName(name);
  return k === 'other' ? null : k;
}
const CLASSIFY_MAX = 5000;

// The review queue's filter as SQL over `items i`: one audience, optionally
// only items a general app refused, one exact site, and a free-text needle.
// Shared by the list and by "classify every match", so both see the same rows.
function queueFilter({ audience = 'unknown', refused = false, q = '', site = '' } = {}) {
  const aud = ['general', 'adult', 'unknown'].includes(audience) ? audience : 'unknown';
  const where = ['i.audience = @aud'];
  const args = { aud };
  if (refused) where.push("EXISTS (SELECT 1 FROM deliveries d WHERE d.item_id = i.id AND d.status = 'refused')");
  // P8 source filter: opt-in, exact site, unknown queue only in practice.
  const siteName = String(site || '').trim();
  if (siteName) { args.site = siteName; where.push('i.site = @site'); }
  const needle = String(q || '').trim();
  if (needle) {
    args.q = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push("(i.creator LIKE @q ESCAPE '\\' OR i.filename LIKE @q ESCAPE '\\' OR i.title LIKE @q ESCAPE '\\' OR i.key LIKE @q ESCAPE '\\')");
  }
  return { where: where.join(' AND '), args };
}
const SCHEMA_VERSION = MIGRATIONS.length;

class StoreError extends Error {}

// Opens (or creates) the store. `Database` is injectable for tests; the
// server passes nothing and gets better-sqlite3.
function open(file, opts = {}) {
  return openWith(MIGRATIONS, file, opts);
}

function openWith(migrations, file, { Database = require('better-sqlite3'), now = Date.now } = {}) {
  const existed = fs.existsSync(file);
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    const backup = migrate(db, migrations, file, existed, now);
    const keyMerge = mergeAliasKeys(db, file, existed, now);
    return Object.assign(wrap(db, backup), { keyMerge });
  } catch (e) {
    try { db.close(); } catch { /* already closed */ }
    throw e;
  }
}

function migrate(db, migrations, file, existed, now) {
  const target = migrations.length;
  const version = db.pragma('user_version', { simple: true });
  if (version > target) {
    throw new StoreError(
      `${path.basename(file)} has schema version ${version}, newer than this Grabbit (${target}). ` +
      'Refusing to open it; run the newer version or restore a backup.'
    );
  }
  if (version === target) return null;
  let backup = null;
  if (existed && version > 0) {
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    backup = `${file}.pre-v${target}-${stamp}`;
    db.prepare('VACUUM INTO ?').run(backup);
  }
  db.transaction(() => {
    for (let v = version; v < target; v++) db.exec(migrations[v]);
    db.pragma(`user_version = ${target}`);
  })();
  return backup;
}

// The registry's audience for a channel. Only the 18+ channel says anything:
// a save into a general app is a delivery, not a classification, so every
// other channel (and the plain server library) leaves the item unknown.
function audienceOfRegistryChannel(channel) {
  return channel === '18plus' ? 'adult' : 'unknown';
}

// The item key for a registry key: the site-native id key when there is one
// (`id:<site>:<id>`, `yt:<id>`), else the URL key.
function siteOfKey(key) {
  if (key.startsWith('id:')) return key.split(':')[1] || null;
  if (key.startsWith('yt:')) return 'youtube';
  return null;
}
function sourceIdOfKey(key) {
  if (key.startsWith('id:')) return key.split(':').slice(2).join(':') || null;
  if (key.startsWith('yt:')) return key.slice(3) || null;
  return null;
}

// A YouTube video has two registry keys: its URL key `yt:<id>` (mediaKey) and
// its site-id key `id:youtube:<id>`. Both name one item, and the item key is
// always the site-id form, so a lookup or a write under either finds one row.
function canonicalItemKey(key) {
  const k = String(key);
  return k.startsWith('yt:') && k.length > 3 ? `id:youtube:${k.slice(3)}` : k;
}

// Groups the registry's keys into items. A save writes the same entry under
// its URL key and its id key, so a URL key whose (filename, at) matches an id
// key is the same item, and `yt:<id>` beside `id:youtube:<id>` is one item.
function registryItems(registry) {
  const byEntry = new Map();
  const byKey = new Map();
  const items = [];
  const ident = (e) => `${e.filename || ''}\u0000${Number(e.at) || 0}`;
  const keys = Object.keys(registry || {});
  const isId = (k) => k.startsWith('id:') || k.startsWith('yt:');
  // A key folded into an item already kept still carries its signals: an 18+
  // channel makes the kept item 18+, and a known audio library fills a gap.
  // The entry is copied, never changed in the registry.
  const absorb = (item, e) => {
    const adult = audienceOfRegistryChannel(e.channel) === 'adult' && audienceOfRegistryChannel(item.entry.channel) !== 'adult';
    const lib = !item.entry.lib && e.lib;
    if (adult || lib) item.entry = { ...item.entry, ...(adult ? { channel: e.channel } : {}), ...(lib ? { lib: e.lib } : {}) };
  };
  // `id:` keys before `yt:` keys, so the site-id entry is the one kept.
  const idKeys = keys.filter((k) => k.startsWith('id:')).concat(keys.filter((k) => k.startsWith('yt:')));
  for (const k of idKeys.concat(keys.filter((k) => !isId(k)))) {
    const e = registry[k];
    if (!e || typeof e !== 'object') continue;
    const key = canonicalItemKey(k);
    if (byKey.has(key)) {
      absorb(byKey.get(key), e);
      continue;
    }
    const id = ident(e);
    if (!isId(k) && e.filename && byEntry.has(id)) {
      absorb(byKey.get(byEntry.get(id)), e);
      continue;
    }
    if (e.filename) byEntry.set(id, key);
    const item = { key, entry: e };
    byKey.set(key, item);
    items.push(item);
  }
  return items;
}

// One-off repair for rows written before keys were canonical: a `yt:<id>`
// row beside an `id:youtube:<id>` row is merged into the latter (everything
// that points at it moves along), and a `yt:<id>` row on its own takes the
// site-id key. Idempotent; finds nothing to do once run. The tables it
// touches depend on the schema, so each is handled only when it exists.
function mergeAliasKeys(db, file, existed, now) {
  const aliases = db.prepare("SELECT * FROM items WHERE key LIKE 'yt:_%'").all();
  if (!aliases.length) return null;
  let backup = null;
  if (existed) {
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    backup = `${file}.pre-keymerge-${stamp}`;
    db.prepare('VACUUM INTO ?').run(backup);
  }
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const cols = new Set(db.prepare("SELECT name FROM pragma_table_info('items')").all().map((c) => c.name));
  const rank = { adult: 2, general: 1, unknown: 0 };
  const fill = ['kind', 'filename', 'title', 'creator', 'source_url', 'profile_id', 'sha256', 'bytes',
    'title_edit', 'creator_edit', 'library'].filter((c) => cols.has(c));
  const byKey = db.prepare('SELECT * FROM items WHERE key = ?');
  const moveSimple = ['deliveries', 'inbox', 'item_edits', 'file_hashes'].filter(has)
    .map((t) => db.prepare(`UPDATE ${t} SET item_id = ? WHERE item_id = ?`));
  // Rows keyed on the item: the canonical row's own wins on a clash.
  const moveKeyed = [
    ['item_source_meta', '1 = 1'],
    ['meta_sync', 'target = o.target'],
    ['item_categories', 'category_id = o.category_id'],
    ['item_tags', 'origin = o.origin AND kind = o.kind AND norm = o.norm'],
  ].filter(([t]) => has(t)).map(([t, same]) => [
    db.prepare(`DELETE FROM ${t} AS o WHERE item_id = @from
      AND EXISTS (SELECT 1 FROM ${t} WHERE item_id = @to AND ${same})`),
    db.prepare(`UPDATE ${t} SET item_id = @to WHERE item_id = @from`),
  ]);
  const del = db.prepare('DELETE FROM items WHERE id = ?');
  const rename = db.prepare(`UPDATE items SET key = @key, site = COALESCE(site, 'youtube'),
    source_id = COALESCE(source_id, @sourceId) WHERE id = @id`);
  // item_tags forbids rewriting or deleting a source tag; moving one to the
  // row it was always about is neither, so the guards step aside here and
  // come back unchanged in the same transaction.
  const tagGuards = has('item_tags')
    ? db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'item_tags'").all()
    : [];
  let merged = 0;
  let renamed = 0;
  db.transaction(() => {
    for (const g of tagGuards) db.exec(`DROP TRIGGER ${g.name}`);
    for (const a of aliases) {
      const key = canonicalItemKey(a.key);
      const c = byKey.get(key);
      if (!c) {
        rename.run({ key, sourceId: a.key.slice(3), id: a.id });
        renamed++;
        continue;
      }
      const set = {};
      for (const f of fill) if (c[f] == null && a[f] != null) set[f] = a[f];
      if (rank[a.audience] > rank[c.audience]) {
        set.audience = a.audience;
        set.audience_reasons = a.audience_reasons;
      }
      if (cols.has('meta_rev') && (a.meta_rev || 0) > (c.meta_rev || 0)) set.meta_rev = a.meta_rev;
      if (a.origin === 'save' && c.origin !== 'save') set.origin = 'save';
      if (a.created_at < c.created_at) set.created_at = a.created_at;
      const names = Object.keys(set);
      if (names.length) {
        db.prepare(`UPDATE items SET ${names.map((n) => `${n} = @${n}`).join(', ')}, updated_at = @now WHERE id = @id`)
          .run({ ...set, now: now(), id: c.id });
      }
      for (const st of moveSimple) st.run(c.id, a.id);
      for (const [drop, move] of moveKeyed) {
        drop.run({ from: a.id, to: c.id });
        move.run({ from: a.id, to: c.id });
      }
      del.run(a.id);
      merged++;
    }
    for (const g of tagGuards) db.exec(g.sql);
  })();
  return { merged, renamed, backup };
}

function wrap(db, migrationBackup) {
  const st = {
    get: db.prepare('SELECT * FROM items WHERE key = ?'),
    byId: db.prepare('SELECT * FROM items WHERE id = ?'),
    byFilename: db.prepare('SELECT * FROM items WHERE filename = ? ORDER BY id DESC LIMIT 1'),
    // A site-id key is the item's real identity; a URL key is what a failed
    // resolve leaves behind, so it only answers when there is no id-keyed row.
    bySourceUrl: db.prepare(`SELECT * FROM items WHERE source_url = ?
      ORDER BY (key LIKE 'id:%') DESC, id DESC LIMIT 1`),
    insert: db.prepare(`
      INSERT INTO items (key, site, source_id, source_url, kind, audience, audience_reasons, profile_id,
                         creator, title, filename, origin, created_at, updated_at)
      VALUES (@key, @site, @source_id, @source_url, @kind, @audience, @audience_reasons, @profile_id,
              @creator, @title, @filename, @origin, @at, @at)`),
    update: db.prepare(`
      UPDATE items SET audience = @audience, audience_reasons = @audience_reasons,
        profile_id = COALESCE(@profile_id, profile_id), kind = COALESCE(@kind, kind),
        creator = COALESCE(@creator, creator), title = COALESCE(@title, title),
        filename = COALESCE(@filename, filename), source_url = COALESCE(@source_url, source_url),
        updated_at = @at
      WHERE id = @id`),
    hash: db.prepare('UPDATE items SET sha256 = ?, bytes = ?, updated_at = ? WHERE id = ?'),
    sameHash: db.prepare('SELECT * FROM items WHERE sha256 = ? AND id <> ? ORDER BY id LIMIT 1'),
    deliver: db.prepare(`
      INSERT INTO deliveries (item_id, destination, status, filename, detail, at)
      VALUES (?, ?, ?, ?, ?, ?)`),
    deliveries: db.prepare('SELECT * FROM deliveries WHERE item_id = ? ORDER BY id'),
    counts: db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM items) AS items,
        (SELECT COUNT(*) FROM items WHERE audience = 'general') AS general,
        (SELECT COUNT(*) FROM items WHERE audience = 'adult') AS adult,
        (SELECT COUNT(*) FROM items WHERE audience = 'unknown') AS unknown,
        (SELECT COUNT(*) FROM deliveries) AS deliveries,
        (SELECT COUNT(*) FROM deliveries WHERE status = 'refused') AS refused,
        (SELECT COUNT(DISTINCT item_id) FROM deliveries WHERE status = 'refused'
           AND item_id IN (SELECT id FROM items WHERE audience = 'unknown')) AS refusedUnknown`),
    inboxById: db.prepare('SELECT * FROM inbox WHERE id = ?'),
    inboxByEntry: db.prepare('SELECT * FROM inbox WHERE entry = ?'),
    inboxInsert: db.prepare(`
      INSERT INTO inbox (source, entry, kind, item_id, username, group_key, group_size, media_file, sidecar_file,
                         state, reason, received_at, updated_at)
      VALUES (@source, @entry, @kind, @item_id, @username, @group_key, @group_size, @media_file, @sidecar_file,
              @state, @reason, @at, @at)`),
    inboxState: db.prepare(`
      UPDATE inbox SET state = @state, reason = @reason, updated_at = @at,
        settled_at = CASE WHEN @settled IS NULL THEN NULL ELSE COALESCE(settled_at, @settled) END
      WHERE id = @id`),
    inboxOpen: db.prepare("SELECT * FROM inbox WHERE state IN ('held', 'ready') ORDER BY received_at, id"),
    inboxGroup: db.prepare('SELECT * FROM inbox WHERE username = ? AND group_key = ? ORDER BY id'),
    inboxPurgeDue: db.prepare(`SELECT * FROM inbox WHERE state IN ('delivered', 'duplicate')
      AND purged_at IS NULL AND settled_at IS NOT NULL AND settled_at < ? ORDER BY id`),
    inboxPurged: db.prepare('UPDATE inbox SET purged_at = ?, updated_at = ? WHERE id = ?'),
    inboxCounts: db.prepare('SELECT state, COUNT(*) AS n FROM inbox GROUP BY state'),
    deliveredTo: db.prepare(`SELECT 1 FROM deliveries WHERE item_id = ? AND destination = ?
      AND status IN ('dropped', 'taken') LIMIT 1`),
    everDelivered: db.prepare("SELECT 1 FROM deliveries WHERE item_id = ? AND status IN ('dropped', 'taken') LIMIT 1"),
    classify: db.prepare(`
      UPDATE items SET audience = @audience, classified_by_hand = 1,
        audience_reasons = @reasons, updated_at = @at
      WHERE id = @id`),
  };

  const tighter = (prior, next) => {
    if (prior === 'adult' || next === 'adult') return 'adult';
    if (prior === 'general' || next === 'general') return 'general';
    return 'unknown';
  };

  // Inserts or updates an item. The audience only ever moves toward adult;
  // a general item is never made unknown again by a later, weaker look.
  // Fills an item's kind and audio library where the row has none; never
  // overwrites a known value. The library column exists from schema v7 (the
  // migration tests open older schemas). Returns whether the row changed.
  const hasLibraryColumn = db.prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'library'").get() !== undefined;
  const fillKindSt = db.prepare('UPDATE items SET kind = ? WHERE id = ? AND kind IS NULL');
  const fillLibSt = hasLibraryColumn
    ? db.prepare("UPDATE items SET library = ? WHERE id = ? AND library IS NULL AND (kind = 'audio' OR kind IS NULL)")
    : null;
  function fillKnown(row, kind, lib) {
    if (!row) return false;
    let changed = false;
    if (kind && !row.kind) changed = fillKindSt.run(kind, row.id).changes > 0 || changed;
    if (lib && fillLibSt && !row.library) changed = fillLibSt.run(lib, row.id).changes > 0 || changed;
    return changed;
  }

  function upsert(fields, now = Date.now()) {
    if (!fields || !fields.key) throw new StoreError('an item needs a key');
    const row = {
      key: canonicalItemKey(fields.key),
      site: fields.site || null,
      source_id: fields.sourceId != null ? String(fields.sourceId) : null,
      source_url: fields.sourceUrl || null,
      kind: ['video', 'image', 'audio'].includes(fields.kind) ? fields.kind : null,
      audience: ['general', 'adult', 'unknown'].includes(fields.audience) ? fields.audience : 'unknown',
      audience_reasons: fields.reasons ? JSON.stringify(fields.reasons) : null,
      profile_id: Number.isInteger(fields.profileId) ? fields.profileId : null,
      creator: fields.creator || null,
      title: fields.title || null,
      filename: fields.filename || null,
      origin: fields.origin === 'registry' ? 'registry' : 'save',
      at: now,
    };
    const prior = st.get.get(row.key);
    if (!prior) {
      st.insert.run(row);
      return st.get.get(row.key);
    }
    const audience = tighter(prior.audience, row.audience);
    st.update.run({
      ...row,
      id: prior.id,
      audience,
      audience_reasons: audience === prior.audience && audience !== row.audience ? prior.audience_reasons : row.audience_reasons,
    });
    return st.byId.get(prior.id);
  }

  return {
    SCHEMA_VERSION,
    migrationBackup,
    db,
    get: (key) => st.get.get(canonicalItemKey(key)) || null,
    getById: (id) => st.byId.get(Number(id)) || null,
    // The newest row saved under this file name (the media viewer's lookup).
    getByFilename: (name) => st.byFilename.get(String(name)) || null,
    // Every item's audience by key and by file name, in one read, for a caller
    // that classifies thousands of registry rows at once. A file name names
    // its newest item, like getByFilename().
    audienceIndex() {
      const byKey = new Map();
      const byFilename = new Map();
      for (const r of db.prepare('SELECT key, filename, audience, audience_reasons, classified_by_hand FROM items ORDER BY id').all()) {
        byKey.set(r.key, r);
        if (r.filename) byFilename.set(r.filename, r);
      }
      return { get: (key) => byKey.get(canonicalItemKey(key)) || null, getByFilename: (name) => byFilename.get(String(name)) || null };
    },
    // Every item that has a file: name, source and audience, for the review
    // queue's source-rule check (one read per request).
    fileAudiences: () => db.prepare("SELECT filename, site, source_url, audience, audience_reasons FROM items WHERE filename IS NOT NULL AND filename <> ''").all(),
    // The newest row saved from this source URL (a no-file history entry's lookup).
    getBySourceUrl: (url) => st.bySourceUrl.get(String(url)) || null,
    upsert,
    // One delivery row. Throws (from the trigger) when the item may not go
    // to that destination: the caller treats that as a refusal.
    recordDelivery(itemId, destination, status, { filename = null, detail = null, at = Date.now() } = {}) {
      st.deliver.run(itemId, destination, status, filename, detail, at);
    },
    deliveries: (itemId) => st.deliveries.all(itemId),
    // Stores the content hash and returns the oldest other item with the same
    // bytes, or null. Report-only: nothing is refused on a match yet.
    recordHash(itemId, sha256, bytes, now = Date.now()) {
      st.hash.run(sha256, bytes, now, itemId);
      return st.sameHash.get(sha256, itemId) || null;
    },
    counts: () => st.counts.get(),
    // Unclassified items per site, for the Review Center source filter
    // (3.1 P8). Counts only; no titles or creators leave through here.
    unknownSites: () => db.prepare(
      "SELECT site, COUNT(*) AS count FROM items WHERE audience = 'unknown' AND site IS NOT NULL AND site <> '' GROUP BY site ORDER BY count DESC, site",
    ).all(),
    // The owner's decision for many items at once. 18+ items are never made
    // general (skipped with a reason; the trigger would refuse it anyway).
    classifyItems(ids, audience, now = Date.now()) {
      if (audience !== 'general' && audience !== 'adult') throw new StoreError('audience must be general or adult');
      if (!Array.isArray(ids) || !ids.length) throw new StoreError('choose at least one item');
      if (ids.length > CLASSIFY_MAX) throw new StoreError(`at most ${CLASSIFY_MAX} items at a time`);
      const changed = [];
      const skipped = [];
      db.transaction(() => {
        for (const id of [...new Set(ids.map(Number))]) {
          const row = Number.isInteger(id) ? st.byId.get(id) : null;
          if (!row) { skipped.push({ id, reason: 'no such item' }); continue; }
          if (audience === 'general' && row.audience === 'adult') {
            skipped.push({ id, reason: 'an 18+ item is never classified general' });
            continue;
          }
          if (row.audience === audience && row.classified_by_hand) {
            skipped.push({ id, reason: `already ${audience}` });
            continue;
          }
          st.classify.run({ id, audience, reasons: JSON.stringify([`classified ${audience} by hand`]), at: now });
          changed.push(id);
        }
      })();
      return { changed, skipped };
    },
    // The owner's decision for every unclassified item the review queue shows
    // under one filter (refused, q, site), all pages of it. `expected` is the
    // count the owner saw: when the queue holds another number now, nothing is
    // classified and `mismatch` carries the current count. The filter and the
    // write share one transaction, so the ids classified are the ids counted.
    // Only 'unknown' items are ever matched; an 18+ item is out of reach here.
    classifyMatching({ refused = false, q = '', site = '' } = {}, audience, expected, now = Date.now()) {
      if (audience !== 'general' && audience !== 'adult') throw new StoreError('audience must be general or adult');
      const f = queueFilter({ audience: 'unknown', refused, q, site });
      const changed = [];
      let mismatch = null;
      db.transaction(() => {
        const ids = db.prepare(`SELECT i.id FROM items i WHERE ${f.where} ORDER BY i.id`).all(f.args).map((r) => r.id);
        if (!Number.isInteger(expected) || expected !== ids.length) { mismatch = ids.length; return; }
        const reasons = JSON.stringify([`classified ${audience} by hand`]);
        for (const id of ids) {
          st.classify.run({ id, audience, reasons, at: now });
          changed.push(id);
        }
      })();
      return mismatch == null ? { changed, skipped: [] } : { changed: [], skipped: [], mismatch };
    },
    // The review queue: items of one audience, the ones a general app refused
    // first (latest refusal first), then the most recently touched.
    listItems({ audience = 'unknown', refused = false, q = '', site = '', limit = 100, offset = 0 } = {}) {
      const f = queueFilter({ audience, refused, q, site });
      const w = f.where;
      const args = {
        ...f.args,
        limit: Math.max(1, Math.min(1000, Number(limit) || 100)),
        offset: Math.max(0, Number(offset) || 0),
      };
      const total = db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${w}`).get(args).n;
      const rows = db.prepare(`
        SELECT i.*, r.refusals, r.last_refused_at,
          (SELECT detail FROM deliveries d WHERE d.item_id = i.id AND d.status = 'refused' ORDER BY d.id DESC LIMIT 1) AS last_refusal
        FROM items i
        LEFT JOIN (SELECT item_id, COUNT(*) AS refusals, MAX(at) AS last_refused_at
                   FROM deliveries WHERE status = 'refused' GROUP BY item_id) r ON r.item_id = i.id
        WHERE ${w}
        ORDER BY r.last_refused_at IS NULL, r.last_refused_at DESC, i.updated_at DESC, i.id DESC
        LIMIT @limit OFFSET @offset`).all(args);
      return { total, offset: args.offset, items: rows };
    },
    // Phase A: every registry item that has no row yet gets one. Read-only on
    // the registry. Returns how many registry items there are and how many
    // rows were added, so the caller can compare them.
    importRegistry(registry, now = Date.now()) {
      const list = registryItems(registry);
      let added = 0;
      let tightened = 0;
      let filled = 0;
      db.transaction(() => {
        for (const { key, entry } of list) {
          const prior = st.get.get(key);
          const audience = audienceOfRegistryChannel(entry.channel);
          // Kind and audio library only fill what a row does not know yet;
          // neither touches the audience.
          // A save into an audio library is audio even when its name has no
          // audio extension (a book split into a folder of chapters).
          const libOfEntry = audioLibraryOf(entry.lib);
          const kind = kindOfFilename(entry.filename) || (libOfEntry ? 'audio' : null);
          const lib = kind === 'audio' ? libOfEntry : null;
          if (prior && tighter(prior.audience, audience) === prior.audience) {
            if (fillKnown(prior, kind, lib)) filled++;
            continue;
          }
          const row = upsert({
            key,
            site: siteOfKey(key),
            sourceId: sourceIdOfKey(key),
            kind,
            filename: entry.filename || null,
            audience,
            reasons: [`registry channel ${entry.channel || 'none'}`],
            origin: 'registry',
          }, Number(entry.at) || now);
          fillKnown(row, null, lib);
          if (prior) tightened++;
          else added++;
        }
      })();
      return { registryItems: list.length, added, tightened, filled };
    },
    // Sets an item's audio library when it has none yet (the one-off backfill
    // from the files on disk). Returns whether the row changed.
    fillAudioLibrary(id, lib) {
      const row = st.byId.get(Number(id));
      if (!row || !audioLibraryOf(lib)) return false;
      return fillKnown(row, kindOfFilename(row.filename) || row.kind, lib);
    },
    // --- Instagram inbox ------------------------------------------------------
    // One row per staged drop (a media file with its sidecar, or a profile
    // sidecar). A row is added once and keeps its entry name for good, so a
    // file that is dropped again under the same name is recognised.
    inboxGet: (id) => st.inboxById.get(Number(id)) || null,
    inboxByEntry: (entry) => st.inboxByEntry.get(String(entry)) || null,
    inboxAdd(fields, now = Date.now()) {
      const row = {
        source: String(fields.source || 'instagram'),
        entry: String(fields.entry),
        kind: fields.kind === 'profile' ? 'profile' : 'media',
        item_id: Number.isInteger(fields.itemId) ? fields.itemId : null,
        username: String(fields.username),
        group_key: fields.groupKey || null,
        group_size: Number.isInteger(fields.groupSize) && fields.groupSize > 0 ? fields.groupSize : null,
        media_file: fields.mediaFile || null,
        sidecar_file: fields.sidecarFile || null,
        state: INBOX_STATES.includes(fields.state) ? fields.state : 'held',
        reason: fields.reason || null,
        at: now,
      };
      st.inboxInsert.run(row);
      return st.inboxByEntry.get(row.entry);
    },
    inboxSetState(id, state, reason, now = Date.now()) {
      if (!INBOX_STATES.includes(state)) throw new StoreError(`unknown inbox state "${state}"`);
      const settled = state === 'delivered' || state === 'duplicate' ? now : null;
      st.inboxState.run({ id: Number(id), state, reason: reason || null, settled, at: now });
      return st.inboxById.get(Number(id));
    },
    // Rows still waiting for a decision or a delivery, oldest first.
    inboxOpen: () => st.inboxOpen.all(),
    inboxGroup: (username, groupKey) => st.inboxGroup.all(String(username), String(groupKey)),
    // Settled rows whose staged files are older than the cut-off and not yet removed.
    inboxPurgeDue: (before) => st.inboxPurgeDue.all(Number(before)),
    inboxMarkPurged: (id, now = Date.now()) => st.inboxPurged.run(now, now, Number(id)),
    inboxCounts: () => st.inboxCounts.all().reduce((o, r) => ({ ...o, [r.state]: r.n }), {}),
    inboxList({ state = '', q = '', limit = 200, offset = 0 } = {}) {
      const where = [];
      const args = {
        limit: Math.max(1, Math.min(1000, Number(limit) || 200)),
        offset: Math.max(0, Number(offset) || 0),
      };
      if (INBOX_STATES.includes(state)) { where.push('x.state = @state'); args.state = state; }
      const needle = String(q || '').trim();
      if (needle) {
        args.q = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        where.push("(x.username LIKE @q ESCAPE '\\' OR x.entry LIKE @q ESCAPE '\\')");
      }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = db.prepare(`SELECT COUNT(*) AS n FROM inbox x ${w}`).get(args).n;
      const rows = db.prepare(`
        SELECT x.*, i.key AS item_key, i.kind AS item_kind, i.audience, i.audience_reasons, i.source_url, i.title
        FROM inbox x LEFT JOIN items i ON i.id = x.item_id
        ${w}
        ORDER BY x.received_at DESC, x.id DESC
        LIMIT @limit OFFSET @offset`).all(args);
      return { total, offset: args.offset, items: rows };
    },
    // Whether this item already reached this app (dropped or taken).
    deliveredTo: (itemId, destination) => Boolean(st.deliveredTo.get(itemId, destination)),
    // Any successful delivery of the item, to any app.
    everDelivered: (itemId) => Boolean(st.everDelivered.get(itemId)),
    // Site-native ids of every item known as adult. Grabbit 3.0's TikShortis
    // gateway refuses a clip whose source id is in here, whatever channel
    // TikShortis files it under. Uses the items_audience index.
    adultSourceIds: () => new Set(
      db.prepare("SELECT source_id FROM items WHERE audience = 'adult' AND source_id IS NOT NULL").pluck().all().map(String)
    ),
    // Whether one site-native id is known as adult, read fresh from the
    // database. The gateway's per-clip gate uses this on every request so a
    // reclassification takes effect at once (the Set above is cached).
    isAdultSourceId: (sid) => Boolean(
      db.prepare("SELECT 1 FROM items WHERE audience = 'adult' AND source_id = ? LIMIT 1").pluck().get(String(sid))
    ),
    // A consistent copy of the database, for the daily state snapshot.
    snapshotTo(file) {
      const part = `${file}.part`;
      fs.rmSync(part, { force: true });
      db.prepare('VACUUM INTO ?').run(part);
      fs.renameSync(part, file);
    },
    close: () => db.close(),
    // The connection itself, for dupe-store.js (it ATTACHes dupes.db here).
    raw: db,
    // Metadata, tags and duplicate records (schema v4): item-meta.js.
    // Only on a v4 database (the migration tests open older schemas).
    ...(db.pragma('user_version', { simple: true }) >= 4 ? itemMeta.attach(db) : {}),
    // Library views, categories (schema v6): library.js.
    ...(db.pragma('user_version', { simple: true }) >= 6 ? { library: library.attach(db) } : {}),
  };
}

module.exports = {
  SCHEMA_VERSION,
  AUDIO_LIBRARIES,
  kindOfFilename,
  CLASSIFY_MAX,
  GENERAL_DESTINATIONS,
  ADULT_DESTINATIONS,
  INBOX_STATES,
  StoreError,
  open,
  registryItems,
  canonicalItemKey,
  audienceOfRegistryChannel,
  // For the migration tests only: the same store with another migration list.
  __MIGRATIONS: MIGRATIONS,
  __withMigrations: (migrations) => ({ open: (file, opts) => openWith(migrations, file, opts) }),
};
