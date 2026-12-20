#!/usr/bin/env node
'use strict';
// Rollback helper for the audio library sections: turns a schema v7 items.db
// back into v6 so the previous Grabbit image (which refuses a newer database)
// can open it. v7 added one column, items.library; its values are saved to
// <db>.v7-library-<stamp>.json and a full copy of the database is written
// beside it (VACUUM INTO) before the column is dropped. Running the new image
// again migrates v6 -> v7 (the column comes back empty) and
// scripts/backfill-audio-library.js fills it again.
//
// Usage (Grabbit must be STOPPED: the server holds the database open):
//   node scripts/library-downgrade-v7.js /data/items.db           dry run
//   node scripts/library-downgrade-v7.js /data/items.db --apply   downgrade

const fs = require('fs');
const path = require('path');

const stamp = (now = Date.now()) => new Date(now).toISOString().replace(/[:.]/g, '-');

function downgrade(file, { apply = false, Database = require('better-sqlite3'), now = Date.now() } = {}) {
  const db = new Database(file);
  try {
    const version = db.pragma('user_version', { simple: true });
    if (version !== 7) throw new Error(`${path.basename(file)} is schema v${version}, not v7; nothing to do.`);
    const rows = db.prepare('SELECT id, library FROM items WHERE library IS NOT NULL ORDER BY id').all();
    if (!apply) return { version, libraries: rows.length, applied: false };
    const s = stamp(now);
    const copy = `${file}.pre-downgrade-v7-${s}`;
    const json = `${file}.v7-library-${s}.json`;
    db.prepare('VACUUM INTO ?').run(copy);
    fs.writeFileSync(json, JSON.stringify({ from: 7, to: 6, at: now, library: rows }, null, 2));
    db.transaction(() => {
      db.exec('ALTER TABLE items DROP COLUMN library');
      db.pragma('user_version = 6');
    })();
    return { version, libraries: rows.length, applied: true, copy, json };
  } finally {
    db.close();
  }
}

if (require.main === module) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file || !fs.existsSync(file)) {
    console.error('usage: library-downgrade-v7.js <items.db> [--apply]');
    process.exitCode = 2;
  } else {
    try {
      const r = downgrade(file, { apply: rest.includes('--apply') });
      console.log(JSON.stringify(r, null, 2));
      if (!r.applied) console.log('Dry run: nothing changed. Add --apply to downgrade.');
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { downgrade };
