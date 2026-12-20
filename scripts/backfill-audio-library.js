#!/usr/bin/env node
'use strict';
// One-off backfill for items.db schema v7: sets items.library (music, kids,
// audiobooks, stories, audio) on audio rows saved before the column existed,
// by finding each row's file in the audio library folders.
//
// A row is matched by its file name: first the exact name, then the name with
// case, punctuation and spacing ignored. A name found in more than one library,
// or not found at all, is left alone (the library shows it under Music). Only
// rows with no library yet are touched; kind and audience are never changed,
// apart from filling a missing kind of 'audio' on a matched row.
//
// Usage, inside the Grabbit container (the folders come from the same
// environment variables the server reads):
//   node scripts/backfill-audio-library.js /data/items.db           dry run
//   node scripts/backfill-audio-library.js /data/items.db --apply   write
// Safe while the server runs (WAL); it refuses a database older than v7.

const fs = require('fs');
const path = require('path');

const AUDIO_EXT = /\.(mp3|m4a|m4b|opus|ogg|flac|wav|aac)$/i;

// The library folders, from the server's environment.
function libraryRoots(env = process.env) {
  return {
    music: env.NAVIDROME_MUSIC_DIR,
    kids: env.NAVIDROME_KIDS_DIR,
    audiobooks: env.AUDIOBOOKS_DIR,
    stories: env.AUDIO_STORIES_DIR,
    audio: env.AUDIO_OTHER_DIR,
  };
}

// Case, punctuation and spacing ignored; letters and digits of any script kept.
function looseName(name) {
  return String(name || '')
    .replace(AUDIO_EXT, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

// name -> Set of libraries, for exact and loose names. Symlinks are not
// followed, so a link cannot pull another tree into a library.
function indexLibraries(roots) {
  const exact = new Map();
  const loose = new Map();
  const add = (map, key, lib) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(lib);
  };
  for (const [lib, root] of Object.entries(roots)) {
    if (!root) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.isDirectory()) stack.push(path.join(dir, e.name));
        else if (e.isFile() && AUDIO_EXT.test(e.name)) {
          add(exact, e.name, lib);
          add(loose, looseName(e.name), lib);
        }
      }
    }
  }
  return { exact, loose };
}

// The library of one file name, or null with the reason.
function libraryOf(filename, index) {
  const base = path.basename(String(filename || ''));
  if (!base) return { lib: null, why: 'no file name' };
  for (const [how, set] of [['exact', index.exact.get(base)], ['loose', index.loose.get(looseName(base))]]) {
    if (!set) continue;
    if (set.size > 1) return { lib: null, why: `in ${[...set].sort().join(' and ')}` };
    return { lib: [...set][0], how };
  }
  return { lib: null, why: 'not found' };
}

// What the backfill would do for these rows: [{ id, lib, how }] plus counts.
function plan(rows, index) {
  const sets = [];
  const counts = { rows: rows.length, exact: 0, loose: 0, ambiguous: 0, notFound: 0, byLibrary: {} };
  for (const r of rows) {
    const m = libraryOf(r.filename, index);
    if (m.lib) {
      sets.push({ id: r.id, lib: m.lib, how: m.how });
      counts[m.how]++;
      counts.byLibrary[m.lib] = (counts.byLibrary[m.lib] || 0) + 1;
    } else if (m.why.startsWith('in ')) counts.ambiguous++;
    else counts.notFound++;
  }
  return { sets, counts };
}

function main(argv) {
  const file = argv[0];
  const apply = argv.includes('--apply');
  if (!file || !fs.existsSync(file)) {
    console.error('usage: backfill-audio-library.js <items.db> [--apply]');
    return 2;
  }
  const Database = require('better-sqlite3');
  const probe = new Database(file, { readonly: true });
  const version = probe.pragma('user_version', { simple: true });
  probe.close();
  if (version < 7) {
    console.error(`${path.basename(file)} is schema v${version}; this backfill needs v7 (start the new Grabbit first).`);
    return 1;
  }
  const itemStore = require('../item-store');
  const store = itemStore.open(file);
  try {
    const rows = store.raw
      .prepare('SELECT id, kind, filename FROM items WHERE library IS NULL AND filename IS NOT NULL')
      .all()
      .filter((r) => r.kind === 'audio' || (!r.kind && itemStore.kindOfFilename(r.filename) === 'audio'));
    const roots = libraryRoots();
    const p = plan(rows, indexLibraries(roots));
    console.log(JSON.stringify({ roots, ...p.counts }, null, 2));
    if (!apply) {
      console.log('Dry run: nothing written. Add --apply to write.');
      return 0;
    }
    let written = 0;
    store.raw.transaction(() => {
      for (const s of p.sets) if (store.fillAudioLibrary(s.id, s.lib)) written++;
    })();
    console.log(`${written} rows given a library.`);
    return 0;
  } finally {
    store.close();
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { looseName, indexLibraries, libraryOf, plan, libraryRoots };
