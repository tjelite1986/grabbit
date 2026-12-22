'use strict';
// Metadata, tags and duplicate records on top of items.db (schema v4).
// item-store.js opens the database and runs the migrations; this module adds
// the statements and methods for the Metadata & tags and Duplicates pages.
//
// Promises kept here (the triggers keep the hardest two):
// - The source's title, creator, caption and tags are never overwritten by the
//   owner. Edits go to title_edit / creator_edit and to 'user' tags.
// - Nothing here touches audience, classified_by_hand or profile_id, and the
//   audience gate never reads an edited field.
// - Every edit is logged in item_edits and bumps the item's meta_rev.
// - The duplicate records describe files; nothing here deletes one.

const crypto = require('crypto');
const sourceMeta = require('./source-meta');

const TITLE_MAX = 300;
const CREATOR_MAX = 200;
const BULK_MAX = 5000;
const TAG_ORIGINS = ['site', 'caption', 'user'];
const TAG_FILTER_ORIGINS = ['any', 'source', 'site', 'caption', 'user'];

class MetaError extends Error {}

// Owner text for a title or creator: control characters out, whitespace
// collapsed, capped. '' and null both mean "no edit" (back to the source).
function editText(value, max) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new MetaError('text expected');
  const s = value.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!s) return null;
  if ([...s].length > max) throw new MetaError(`at most ${max} characters`);
  return s;
}

const likeArg = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const newBatch = (now) => `${now}-${crypto.randomBytes(4).toString('hex')}`;

function attach(db) {
  const st = {
    item: db.prepare('SELECT * FROM items WHERE id = ?'),
    srcGet: db.prepare('SELECT * FROM item_source_meta WHERE item_id = ?'),
    // The first caption and raw record a source gave are kept; a later save
    // only fills what is still missing.
    srcUpsert: db.prepare(`
      INSERT INTO item_source_meta (item_id, extractor, description, raw, captured_at, updated_at)
      VALUES (@item_id, @extractor, @description, @raw, @at, @at)
      ON CONFLICT (item_id) DO UPDATE SET
        extractor = COALESCE(extractor, excluded.extractor),
        description = COALESCE(description, excluded.description),
        raw = COALESCE(raw, excluded.raw),
        updated_at = CASE WHEN (description IS NULL AND excluded.description IS NOT NULL)
                            OR (raw IS NULL AND excluded.raw IS NOT NULL)
                          THEN excluded.updated_at ELSE updated_at END`),
    tagInsert: db.prepare(`
      INSERT OR IGNORE INTO item_tags (item_id, origin, kind, label, norm, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`),
    tagDeleteUser: db.prepare("DELETE FROM item_tags WHERE item_id = ? AND origin = 'user' AND norm = ?"),
    userTag: db.prepare("SELECT label FROM item_tags WHERE item_id = ? AND origin = 'user' AND norm = ? LIMIT 1"),
    tagsOf: db.prepare('SELECT origin, kind, label, norm FROM item_tags WHERE item_id = ? ORDER BY origin, kind, id'),
    hasTag: db.prepare('SELECT origin FROM item_tags WHERE item_id = ? AND norm = ? AND kind = ? ORDER BY origin'),
    setTitle: db.prepare('UPDATE items SET title_edit = ?, meta_rev = meta_rev + 1, updated_at = ? WHERE id = ?'),
    setCreator: db.prepare('UPDATE items SET creator_edit = ?, meta_rev = meta_rev + 1, updated_at = ? WHERE id = ?'),
    bumpRev: db.prepare('UPDATE items SET meta_rev = meta_rev + 1, updated_at = ? WHERE id = ?'),
    log: db.prepare(`
      INSERT INTO item_edits (item_id, field, old_value, new_value, batch, by, at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    edits: db.prepare('SELECT * FROM item_edits WHERE item_id = ? ORDER BY id DESC LIMIT 100'),
    byEffectiveCreator: db.prepare(`
      SELECT * FROM items WHERE COALESCE(creator_edit, creator) = ? ORDER BY id LIMIT ${BULK_MAX + 1}`),
    byEffectiveCreatorIn: db.prepare(`
      SELECT * FROM items WHERE COALESCE(creator_edit, creator) = ? AND audience = ? ORDER BY id LIMIT ${BULK_MAX + 1}`),
    syncOf: db.prepare('SELECT target, synced_rev, synced_at, detail FROM meta_sync WHERE item_id = ?'),
    // --- duplicates
    fileGet: db.prepare('SELECT * FROM file_hashes WHERE root = ? AND rel = ?'),
    fileInsert: db.prepare(`
      INSERT INTO file_hashes (root, rel, dev, ino, bytes, mtime_ms, seen_at)
      VALUES (@root, @rel, @dev, @ino, @bytes, @mtime_ms, @at)`),
    fileSeen: db.prepare('UPDATE file_hashes SET seen_at = ?, gone_at = NULL WHERE id = ?'),
    fileChanged: db.prepare(`
      UPDATE file_hashes SET dev = @dev, ino = @ino, bytes = @bytes, mtime_ms = @mtime_ms, sha256 = NULL,
        item_id = NULL, link = 'none', error = NULL, hashed_at = NULL, seen_at = @at, gone_at = NULL
      WHERE id = @id`),
    fileHashed: db.prepare(`
      UPDATE file_hashes SET sha256 = @sha256, item_id = @item_id, link = @link, error = @error, hashed_at = @at
      WHERE id = @id`),
    fileGone: db.prepare('UPDATE file_hashes SET gone_at = ? WHERE root = ? AND seen_at < ? AND gone_at IS NULL'),
    fileTodo: db.prepare(`SELECT * FROM file_hashes WHERE gone_at IS NULL AND sha256 IS NULL AND error IS NULL
      ORDER BY id LIMIT ?`),
    // A file belongs to an item only when exactly one item was saved or
    // delivered under that exact file name and the file is a credible copy
    // of that item (see fileLink). The item's audience, hash and size ride
    // along so a same-named file that cannot be that item is filtered out
    // before the count, not linked on the name alone.
    linkCandidates: db.prepare(`
      SELECT id, audience, sha256, bytes FROM items WHERE filename = @name
      UNION
      SELECT i.id, i.audience, i.sha256, i.bytes
        FROM deliveries d JOIN items i ON i.id = d.item_id WHERE d.filename = @name`),
    scanCounts: db.prepare(`
      SELECT root,
        COUNT(*) AS files,
        SUM(CASE WHEN sha256 IS NOT NULL THEN 1 ELSE 0 END) AS hashed,
        SUM(CASE WHEN sha256 IS NULL AND error IS NULL THEN 1 ELSE 0 END) AS todo,
        SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
        SUM(bytes) AS bytes,
        SUM(CASE WHEN sha256 IS NOT NULL THEN bytes ELSE 0 END) AS hashed_bytes,
        SUM(CASE WHEN link = 'filename' THEN 1 ELSE 0 END) AS linked,
        SUM(CASE WHEN link = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous
      FROM file_hashes WHERE gone_at IS NULL GROUP BY root ORDER BY root`),
    groupMembers: db.prepare(`
      SELECT f.id, f.root, f.rel, f.bytes, f.mtime_ms, f.sha256, f.link, f.item_id,
        i.site, i.audience, i.audience AS item_audience, i.sha256 AS item_sha256,
        i.source_url, i.kind,
        COALESCE(i.creator_edit, i.creator) AS creator, COALESCE(i.title_edit, i.title) AS title
      FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id
      WHERE f.sha256 = ? AND f.gone_at IS NULL ORDER BY f.mtime_ms, f.id`),
    ackGet: db.prepare('SELECT * FROM dupe_acks WHERE sha256 = ?'),
    ackSet: db.prepare(`INSERT INTO dupe_acks (sha256, members, note, by, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (sha256) DO UPDATE SET members = excluded.members, note = excluded.note, by = excluded.by, at = excluded.at`),
    ackDelete: db.prepare('DELETE FROM dupe_acks WHERE sha256 = ?'),
    fileById: db.prepare('SELECT * FROM file_hashes WHERE id = ? AND gone_at IS NULL'),
    fileMarkGone: db.prepare('UPDATE file_hashes SET gone_at = ? WHERE id = ? AND gone_at IS NULL'),
    settingGet: db.prepare('SELECT value FROM settings WHERE name = ?'),
    settingSet: db.prepare(`INSERT INTO settings (name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
  };

  const mustItem = (id) => {
    const row = Number.isInteger(Number(id)) ? st.item.get(Number(id)) : null;
    if (!row) throw new MetaError('no such item');
    return row;
  };

  // Tags of one item, grouped by origin, plus the combined list: one entry per
  // norm with every origin that has it.
  function tagView(rows) {
    const out = { site: [], categories: [], caption: [], user: [], all: [] };
    const all = new Map();
    for (const r of rows) {
      if (r.origin === 'site' && r.kind === 'category') out.categories.push(r.label);
      else out[r.origin].push(r.label);
      const k = `${r.kind}\u0000${r.norm}`;
      if (!all.has(k)) all.set(k, { label: r.label, norm: r.norm, kind: r.kind, origins: [] });
      const e = all.get(k);
      if (!e.origins.includes(r.origin)) e.origins.push(r.origin);
    }
    out.all = [...all.values()];
    return out;
  }

  function tagsFor(ids) {
    const map = new Map(ids.map((id) => [id, []]));
    if (!ids.length) return map;
    const rows = db.prepare(`SELECT item_id, origin, kind, label, norm FROM item_tags
      WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY item_id, origin, kind, id`).all(JSON.stringify(ids));
    for (const r of rows) map.get(r.item_id).push(r);
    return map;
  }

  const publicItem = (row, tags) => ({
    id: row.id,
    key: row.key,
    site: row.site,
    kind: row.kind,
    audience: row.audience,
    // Only a web link leaves the store as a link; a site could hand us any scheme.
    sourceUrl: /^https?:\/\//i.test(String(row.source_url || '')) ? row.source_url : null,
    filename: row.filename,
    title: row.title_edit != null ? row.title_edit : row.title,
    creator: row.creator_edit != null ? row.creator_edit : row.creator,
    source: { title: row.title, creator: row.creator },
    edited: { title: row.title_edit != null, creator: row.creator_edit != null },
    hasDescription: Boolean(row.has_description),
    // A bounded caption excerpt for the triage rows (3.1 P7): enough for the
    // excerpt and for deriving hashtag suggestions in the browser, never the
    // whole caption. The detail view still carries the full description.
    caption: row.description ? String(row.description).slice(0, 500) : null,
    metaRev: row.meta_rev,
    updatedAt: row.updated_at,
    tags: tagView(tags || []),
  });

  function changeUserTags(ids, labels, add, by, now) {
    if (!Array.isArray(ids) || !ids.length) throw new MetaError('choose at least one item');
    if (ids.length > BULK_MAX) throw new MetaError(`at most ${BULK_MAX} items at a time`);
    const tags = sourceMeta.uniqueTags(labels, 50);
    if (!tags.length) throw new MetaError('give at least one tag');
    const batch = newBatch(now);
    const changed = new Set();
    const skipped = [];
    db.transaction(() => {
      for (const id of [...new Set(ids.map(Number))]) {
        const row = Number.isInteger(id) ? st.item.get(id) : null;
        if (!row) { skipped.push({ id, reason: 'no such item' }); continue; }
        for (const t of tags) {
          if (add) {
            const have = st.hasTag.all(id, t.norm, 'tag').map((r) => r.origin);
            if (have.includes('user')) continue;
            if (have.length) { skipped.push({ id, tag: t.label, reason: `already a ${have[0]} tag` }); continue; }
            st.tagInsert.run(id, 'user', 'tag', t.label, t.norm, now);
            st.log.run(id, 'tag_add', null, t.label, batch, by, now);
          } else {
            const stored = st.userTag.get(id, t.norm);
            if (!stored || !st.tagDeleteUser.run(id, t.norm).changes) continue;
            st.log.run(id, 'tag_remove', stored.label, null, batch, by, now);
          }
          changed.add(id);
        }
        if (changed.has(id)) st.bumpRev.run(now, id);
      }
    })();
    return { changed: [...changed], skipped, batch };
  }

  const hasTrash = () => db.pragma('user_version', { simple: true }) >= 5;
  const api = {
    // --- source metadata -----------------------------------------------------
    // Stores what the source said (see source-meta.fromJob). Additive: tags
    // already there stay, the first caption and raw record stay.
    recordSourceMeta(itemId, meta, now = Date.now()) {
      if (!meta) return 0;
      let added = 0;
      db.transaction(() => {
        mustItem(itemId);
        st.srcUpsert.run({
          item_id: Number(itemId),
          extractor: meta.extractor || null,
          description: meta.description || null,
          raw: meta.raw || null,
          at: now,
        });
        for (const t of meta.tags || []) {
          if (!['site', 'caption'].includes(t.origin) || !t.norm) continue;
          added += st.tagInsert.run(Number(itemId), t.origin, t.kind === 'category' ? 'category' : 'tag', t.label, t.norm, now).changes;
        }
      })();
      return added;
    },

    // One item for the editor: effective and source fields, caption, raw
    // record, tags by origin, edit log and sync state.
    getMeta(itemId) {
      const row = mustItem(itemId);
      const src = st.srcGet.get(row.id);
      let raw = null;
      try { raw = src && src.raw ? JSON.parse(src.raw) : null; } catch { raw = null; }
      return {
        ...publicItem({ ...row, description: src ? src.description : null, has_description: src && src.description }, st.tagsOf.all(row.id)),
        description: src ? src.description : null,
        extractor: src ? src.extractor : null,
        raw,
        capturedAt: src ? src.captured_at : null,
        edits: st.edits.all(row.id),
        sync: st.syncOf.all(row.id),
      };
    },

    // Title and creator edits. A field left out is untouched; '' or null
    // removes the edit (the source value shows again).
    editItem(itemId, fields, by = null, now = Date.now()) {
      const f = fields || {};
      const out = { changed: [] };
      db.transaction(() => {
        const row = mustItem(itemId);
        const batch = newBatch(now);
        if (Object.prototype.hasOwnProperty.call(f, 'title')) {
          let v = editText(f.title, TITLE_MAX);
          if (v != null && v === row.title) v = null;
          if (v !== row.title_edit) {
            st.setTitle.run(v, now, row.id);
            st.log.run(row.id, 'title', row.title_edit != null ? row.title_edit : row.title, v != null ? v : row.title, batch, by, now);
            out.changed.push('title');
          }
        }
        if (Object.prototype.hasOwnProperty.call(f, 'creator')) {
          let v = editText(f.creator, CREATOR_MAX);
          if (v != null && v === row.creator) v = null;
          if (v !== row.creator_edit) {
            st.setCreator.run(v, now, row.id);
            st.log.run(row.id, 'creator', row.creator_edit != null ? row.creator_edit : row.creator, v != null ? v : row.creator, batch, by, now);
            out.changed.push('creator');
          }
        }
      })();
      return out;
    },

    // Every item whose shown creator is exactly `from` gets `to`. Items whose
    // source creator already is `to` lose their edit instead. With an
    // audience, only that audience's items move (3.1 P7: the owner approves a
    // rename from an audience-scoped picker, so the rename has that scope too).
    renameCreator(from, to, by = null, now = Date.now(), audience = '') {
      const src = editText(from, CREATOR_MAX);
      const dst = editText(to, CREATOR_MAX);
      if (!src || !dst) throw new MetaError('give both the current and the new creator');
      if (src === dst) throw new MetaError('the new creator is the same');
      const rows = ['general', 'adult', 'unknown'].includes(audience)
        ? st.byEffectiveCreatorIn.all(src, audience)
        : st.byEffectiveCreator.all(src);
      if (rows.length > BULK_MAX) throw new MetaError(`more than ${BULK_MAX} items; narrow it down first`);
      const batch = newBatch(now);
      db.transaction(() => {
        for (const row of rows) {
          const v = row.creator === dst ? null : dst;
          st.setCreator.run(v, now, row.id);
          st.log.run(row.id, 'creator', src, dst, batch, by, now);
        }
      })();
      return { changed: rows.length, batch };
    },

    addUserTags: (ids, labels, by = null, now = Date.now()) => changeUserTags(ids, labels, true, by, now),
    removeUserTags: (ids, labels, by = null, now = Date.now()) => changeUserTags(ids, labels, false, by, now),

    // The Metadata page's list. Filters: q (title, creator, file name, caption,
    // key), tag (a norm) with origin any|source|site|caption|user, creator
    // (exact, as shown), tagged any|none|source|user|no-user (no owner tag
    // yet: the P7 "needs tags" queue), caption any|none, edited, audience.
    listMeta({ q = '', tag = '', origin = 'any', creator = '', tagged = '', caption = '', edited = false, audience = '', limit = 50, offset = 0 } = {}) {
      const where = [];
      const args = {
        limit: Math.max(1, Math.min(500, Number(limit) || 50)),
        offset: Math.max(0, Number(offset) || 0),
      };
      const needle = String(q || '').trim();
      if (needle) {
        args.q = likeArg(needle);
        where.push(`(COALESCE(i.title_edit, i.title) LIKE @q ESCAPE '\\' OR COALESCE(i.creator_edit, i.creator) LIKE @q ESCAPE '\\'
          OR i.filename LIKE @q ESCAPE '\\' OR i.key LIKE @q ESCAPE '\\' OR m.description LIKE @q ESCAPE '\\')`);
      }
      const tagNorm = sourceMeta.tagNorm(tag);
      if (tagNorm) {
        args.tag = tagNorm;
        const o = TAG_FILTER_ORIGINS.includes(origin) ? origin : 'any';
        const originSql = o === 'any' ? '' : o === 'source' ? "AND t.origin IN ('site', 'caption')" : `AND t.origin = '${o}'`;
        where.push(`EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.norm = @tag ${originSql})`);
      }
      const who = String(creator || '').trim();
      if (who) { args.creator = who; where.push('COALESCE(i.creator_edit, i.creator) = @creator'); }
      if (tagged === 'none') where.push('NOT EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id)');
      else if (tagged === 'any') where.push('EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id)');
      else if (tagged === 'source') where.push("EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.origin IN ('site', 'caption'))");
      else if (tagged === 'user') where.push("EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.origin = 'user')");
      else if (tagged === 'no-user') where.push("NOT EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.origin = 'user')");
      if (caption === 'none') where.push("(m.description IS NULL OR TRIM(m.description) = '')");
      else if (caption === 'any') where.push("(m.description IS NOT NULL AND TRIM(m.description) <> '')");
      if (edited) where.push('(i.meta_rev > 0)');
      if (['general', 'adult', 'unknown'].includes(audience)) { args.audience = audience; where.push('i.audience = @audience'); }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const from = 'FROM items i LEFT JOIN item_source_meta m ON m.item_id = i.id';
      const total = db.prepare(`SELECT COUNT(*) AS n ${from} ${w}`).get(args).n;
      const rows = db.prepare(`SELECT i.*, m.description AS description,
          (m.description IS NOT NULL AND TRIM(m.description) <> '') AS has_description ${from} ${w}
        ORDER BY i.updated_at DESC, i.id DESC LIMIT @limit OFFSET @offset`).all(args);
      const tags = tagsFor(rows.map((r) => r.id));
      return { total, offset: args.offset, items: rows.map((r) => publicItem(r, tags.get(r.id))) };
    },

    // The most used tags, one row per norm, with the origins it has. With an
    // audience, only that audience's items count (3.1 P7: the general tag
    // cloud must not name an 18+ tag); without one, the old global list.
    tagCounts({ origin = 'any', q = '', limit = 100, audience = '' } = {}) {
      const o = TAG_FILTER_ORIGINS.includes(origin) ? origin : 'any';
      const where = [];
      const args = { limit: Math.max(1, Math.min(1000, Number(limit) || 100)) };
      if (o === 'source') where.push("t.origin IN ('site', 'caption')");
      else if (o !== 'any') where.push(`t.origin = '${o}'`);
      const needle = sourceMeta.tagNorm(q);
      if (needle) { args.q = likeArg(needle); where.push("t.norm LIKE @q ESCAPE '\\'"); }
      if (['general', 'adult', 'unknown'].includes(audience)) { args.audience = audience; where.push('i.audience = @audience'); }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      return db.prepare(`SELECT t.norm AS norm, MIN(t.label) AS label, COUNT(DISTINCT t.item_id) AS items,
          GROUP_CONCAT(DISTINCT t.origin) AS origins
        FROM item_tags t JOIN items i ON i.id = t.item_id ${w}
        GROUP BY t.norm ORDER BY items DESC, t.norm LIMIT @limit`).all(args)
        .map((r) => ({ ...r, origins: String(r.origins || '').split(',').filter(Boolean) }));
    },

    // Creators as shown, with item counts, for the bulk rename picker. With
    // an audience, only that audience's creators are offered (3.1 P7).
    creatorCounts({ q = '', limit = 50, audience = '' } = {}) {
      const args = { limit: Math.max(1, Math.min(500, Number(limit) || 50)) };
      let w = 'WHERE COALESCE(creator_edit, creator) IS NOT NULL';
      if (String(q || '').trim()) { args.q = likeArg(String(q).trim()); w += " AND COALESCE(creator_edit, creator) LIKE @q ESCAPE '\\'"; }
      if (['general', 'adult', 'unknown'].includes(audience)) { args.audience = audience; w += ' AND audience = @audience'; }
      return db.prepare(`SELECT COALESCE(creator_edit, creator) AS creator, COUNT(*) AS items,
          SUM(CASE WHEN creator_edit IS NOT NULL THEN 1 ELSE 0 END) AS edited
        FROM items ${w} GROUP BY 1 ORDER BY items DESC, 1 LIMIT @limit`).all(args);
    },

    // Overview counts. With an audience they count only that audience (3.1
    // P7: the general workbench's numbers must not include 18+ items);
    // without one they keep the old global meaning. needsUserTags and
    // needsCaption are the triage queues; noTags is no tag in any origin.
    metaCounts(audience = '') {
      const aud = ['general', 'adult', 'unknown'].includes(audience) ? audience : '';
      const itemWhere = aud ? 'WHERE i.audience = @aud' : '';
      const tagWhere = (origin) => `WHERE t.origin = '${origin}'${aud ? ' AND i.audience = @aud' : ''}`;
      return db.prepare(`SELECT
          (SELECT COUNT(*) FROM items i ${itemWhere}) AS items,
          (SELECT COUNT(*) FROM items i JOIN item_source_meta m ON m.item_id = i.id ${itemWhere}) AS withSourceMeta,
          (SELECT COUNT(*) FROM items i JOIN item_source_meta m ON m.item_id = i.id
            ${itemWhere ? `${itemWhere} AND` : 'WHERE'} m.description IS NOT NULL AND TRIM(m.description) <> '') AS withCaption,
          (SELECT COUNT(DISTINCT t.item_id) FROM item_tags t JOIN items i ON i.id = t.item_id ${tagWhere('site')}) AS withSiteTags,
          (SELECT COUNT(DISTINCT t.item_id) FROM item_tags t JOIN items i ON i.id = t.item_id ${tagWhere('caption')}) AS withCaptionTags,
          (SELECT COUNT(DISTINCT t.item_id) FROM item_tags t JOIN items i ON i.id = t.item_id ${tagWhere('user')}) AS withUserTags,
          (SELECT COUNT(*) FROM items i ${itemWhere ? `${itemWhere} AND` : 'WHERE'}
            NOT EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.origin = 'user')) AS needsUserTags,
          (SELECT COUNT(*) FROM items i LEFT JOIN item_source_meta m ON m.item_id = i.id
            ${itemWhere ? `${itemWhere} AND` : 'WHERE'} (m.description IS NULL OR TRIM(m.description) = '')) AS needsCaption,
          (SELECT COUNT(*) FROM items i ${itemWhere ? `${itemWhere} AND` : 'WHERE'}
            NOT EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id)) AS noTags,
          (SELECT COUNT(*) FROM items i ${itemWhere ? `${itemWhere} AND` : 'WHERE'} i.meta_rev > 0) AS edited`).get(aud ? { aud } : {});
    },

    // --- duplicate scan records ----------------------------------------------
    // Records a file the walk saw. Returns the row and whether its bytes must
    // be (re)hashed: new, or size, mtime or inode changed since the last read.
    // One transaction for a batch of walk records: a folder of thousands of
    // unchanged files is one WAL commit, not thousands of autocommits.
    fileSeenBatch(entries, now = Date.now()) {
      return db.transaction(() => entries.map((e) => api.fileSeen(e.root, e.rel, e.stat, now)))();
    },
    fileSeen(root, rel, stat, now = Date.now()) {
      const f = { root, rel, dev: Number(stat.dev), ino: Number(stat.ino), bytes: Number(stat.size), mtime_ms: Math.floor(Number(stat.mtimeMs)), at: now };
      const prior = st.fileGet.get(root, rel);
      if (!prior) {
        st.fileInsert.run(f);
        return { row: st.fileGet.get(root, rel), hash: true };
      }
      if (prior.bytes !== f.bytes || prior.mtime_ms !== f.mtime_ms || prior.ino !== f.ino || prior.dev !== f.dev) {
        st.fileChanged.run({ ...f, id: prior.id });
        return { row: st.fileGet.get(root, rel), hash: true };
      }
      st.fileSeen.run(now, prior.id);
      return { row: prior, hash: prior.sha256 == null && prior.error == null };
    },
    // The walk of `root` that started at `walkStartedAt` is complete: every file
    // it did not see is gone.
    filesGoneBefore(root, walkStartedAt, now = Date.now()) {
      return st.fileGone.run(now, root, walkStartedAt).changes;
    },
    filesToHash: (limit = 100) => st.fileTodo.all(limit),
    // Which item, if any, a file with this name belongs to. The name alone
    // is not proof: every file carrying the basename of a unique item used
    // to link to it, so a cache copy, a copy in the 18+ library of a
    // general item, or a different file that happens to share the name
    // could stand as the item's copy while the real (renamed) file was
    // offered for removal. Callers pass what they know about the file:
    //   ctx.sha256 / ctx.bytes: its content, when hashed
    //   ctx.derivative / ctx.webOptimized: a generated copy or rendition
    //   ctx.adultRoot: it sits in an 18+ folder
    // A candidate is dropped when the file cannot be that item: a known
    // hash differs (or, with no hash to compare, a known size differs), a
    // generated copy is never the item's file, and a general item's file
    // does not sit in the 18+ library (an adult item in a general folder
    // is ordinary, so that direction stays credible). Exactly one
    // candidate left links; a name that matched items but no credible
    // copy is 'ambiguous', as before, and belongs to none.
    fileLink(name, ctx = {}) {
      const c = st.linkCandidates.all({ name: String(name) });
      if (!c.length) return { link: 'none', itemId: null };
      const generated = Boolean(ctx && (ctx.derivative || ctx.webOptimized));
      const left = c.filter((i) => {
        if (generated) return false;
        if (ctx && ctx.adultRoot && i.audience === 'general') return false;
        if (ctx && ctx.sha256 && i.sha256) return ctx.sha256 === i.sha256;
        if (ctx && ctx.bytes != null && i.bytes != null) return Number(ctx.bytes) === Number(i.bytes);
        return true;
      });
      if (left.length === 1) return { link: 'filename', itemId: left[0].id };
      return { link: 'ambiguous', itemId: null };
    },
    fileHashed(id, { sha256 = null, link = 'none', itemId = null, error = null } = {}, now = Date.now()) {
      st.fileHashed.run({ id, sha256, link, item_id: itemId, error: error ? String(error).slice(0, 300) : null, at: now });
    },
    scanCounts: () => st.scanCounts.all(),
    // One scanned file that is still present (for the duplicate previews).
    hashedFile: (id) => (Number.isInteger(Number(id)) ? db.prepare('SELECT id, root, rel FROM file_hashes WHERE id = ? AND gone_at IS NULL').get(Number(id)) : undefined),

    // Exact duplicate groups: two or more present files with the same bytes.
    // state: open (not acknowledged, or a member changed since), acked, all.
    dupeGroups({ state = 'open', limit = 50, offset = 0, all = false } = {}) {
      const groups = db.prepare(`SELECT sha256, COUNT(*) AS n, MAX(bytes) AS bytes
        FROM file_hashes WHERE sha256 IS NOT NULL AND gone_at IS NULL
        GROUP BY sha256 HAVING COUNT(*) > 1 ORDER BY MAX(bytes) * (COUNT(*) - 1) DESC, sha256`).all();
      const out = [];
      let wasted = 0;
      for (const g of groups) {
        const members = st.groupMembers.all(g.sha256);
        const signature = members.map((m) => m.id).sort((a, b) => a - b).join(',');
        const ack = st.ackGet.get(g.sha256);
        const acked = Boolean(ack && ack.members === signature);
        const view = { sha256: g.sha256, files: g.n, bytes: g.bytes, members, ack: ack ? { ...ack, current: acked } : null };
        if (!acked) wasted += g.bytes * (g.n - 1);
        if (state === 'all' || (state === 'acked') === acked) out.push(view);
      }
      const lim = all ? out.length || 1 : Math.max(1, Math.min(500, Number(limit) || 50));
      const off = Math.max(0, Number(offset) || 0);
      return {
        total: out.length,
        groups: groups.length,
        openBytes: wasted,
        offset: off,
        items: out.slice(off, off + lim),
      };
    },
    // Marks a group known/OK for exactly its present members. A new copy later
    // reopens it.
    ackGroup(sha256, { note = null, by = null } = {}, now = Date.now()) {
      const members = st.groupMembers.all(String(sha256));
      if (members.length < 2) throw new MetaError('no duplicate group with that hash');
      const signature = members.map((m) => m.id).sort((a, b) => a - b).join(',');
      st.ackSet.run(String(sha256), signature, note ? editText(note, 500) : null, by, now);
      return { sha256: String(sha256), members: members.length };
    },
    unackGroup: (sha256) => st.ackDelete.run(String(sha256)).changes,

    // --- removing duplicate copies (trash) -------------------------------------
    dupeFile: (id) => (Number.isInteger(Number(id)) ? st.fileById.get(Number(id)) : undefined),
    dupeMembers: (sha256) => st.groupMembers.all(String(sha256)),
    // Every open group with its members, for "remove all extra copies".
    openDupeGroups() {
      return api.dupeGroups({ state: 'open', all: true }).items;
    },
    fileGoneNow: (id, now = Date.now()) => st.fileMarkGone.run(now, Number(id)).changes,
    trashAdd(t, now = Date.now()) {
      if (!hasTrash()) throw new MetaError('trash needs schema v5');
      const r = db.prepare(`INSERT INTO dupe_trash (file_id, root, rel, sha256, bytes, trash_name, by, at)
        VALUES (@file_id, @root, @rel, @sha256, @bytes, @trash_name, @by, @at)`).run({ by: null, ...t, at: now });
      return Number(r.lastInsertRowid);
    },
    trashGet: (id) => (hasTrash() ? db.prepare('SELECT * FROM dupe_trash WHERE id = ?').get(Number(id)) : undefined),
    trashHeld: () => (hasTrash() ? db.prepare('SELECT * FROM dupe_trash WHERE restored_at IS NULL AND purged_at IS NULL ORDER BY at DESC, id DESC').all() : []),
    trashDue: (before) => (hasTrash() ? db.prepare('SELECT * FROM dupe_trash WHERE restored_at IS NULL AND purged_at IS NULL AND at < ? ORDER BY at').all(before) : []),
    trashRestored: (id, now = Date.now()) => db.prepare('UPDATE dupe_trash SET restored_at = ? WHERE id = ? AND restored_at IS NULL AND purged_at IS NULL').run(now, Number(id)).changes,
    trashPurged: (id, now = Date.now()) => db.prepare('UPDATE dupe_trash SET purged_at = ? WHERE id = ? AND restored_at IS NULL AND purged_at IS NULL').run(now, Number(id)).changes,

    setting(name) {
      const r = st.settingGet.get(String(name));
      return r ? r.value : null;
    },
    setSetting: (name, value, now = Date.now()) => st.settingSet.run(String(name), value == null ? null : String(value), now),
  };
  return api;
}

module.exports = { attach, MetaError, editText, TITLE_MAX, CREATOR_MAX, BULK_MAX, TAG_ORIGINS };
