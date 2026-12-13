'use strict';
// state-file.js: the shared atomic JSON writer, corrupt-file quarantine and
// snapshot restore, the registry journal, and the coalesced writer. These
// pin the semantics the five former re-implementations each had, so the
// migration to one module cannot quietly change any of them. D1 is decided
// and implemented here: a damaged file is quarantined, restored from the
// newest usable snapshot (falling back to older ones), and with no usable
// snapshot the fallback runs and the damaged bytes stay kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sf = require('../state-file');

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-state-file-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const quiet = { error: () => {} };

test('writeJsonAtomic writes compact JSON through a per-process temp and leaves none behind', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'state.json');
  sf.writeJsonAtomic(file, { a: 1 });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}');
  sf.writeJsonAtomic(file, { a: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2 });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('writeJsonAtomic honours a mode number and the pretty/newline options gda needs', (t) => {
  const dir = tmpDir(t);
  const key = path.join(dir, 'key.json');
  sf.writeJsonAtomic(key, { v: 1 }, 0o600);
  assert.equal(fs.statSync(key).mode & 0o777, 0o600);
  const clients = path.join(dir, 'clients.json');
  sf.writeJsonAtomic(clients, { clients: [] }, { mode: 0o600, space: 2, trailingNewline: true });
  assert.equal(fs.readFileSync(clients, 'utf8'), '{\n  "clients": []\n}\n');
  assert.equal(fs.statSync(clients).mode & 0o777, 0o600);
});

test('writeFileAtomicSync uses the caller temp path and cleans it up on failure', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'sidecar.json');
  const tmp = path.join(dir, '.sidecar.json.tmp-1-abcd');
  sf.writeFileAtomicSync(file, '{"v":1}', { mode: 0o644, tmpPath: tmp });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"v":1}');
  assert.equal(fs.existsSync(tmp), false);
  // A rename onto a directory fails; the temp must not be left behind.
  const asDir = path.join(dir, 'adir');
  fs.mkdirSync(asDir);
  assert.throws(() => sf.writeFileAtomicSync(asDir, 'x', { tmpPath: tmp }));
  assert.equal(fs.existsSync(tmp), false);
});

test('readJsonState: missing is fallback, valid parses, corrupt quarantines and falls back to an older usable snapshot', (t) => {
  const dir = tmpDir(t);
  const backups = path.join(dir, 'backups');
  const file = path.join(dir, 'downloaded.json');
  assert.equal(sf.readJsonState(file, null, { backupDir: backups, log: quiet }), null);
  assert.equal(sf.readJsonStateDetailed(file, null, { backupDir: backups, log: quiet }).status, 'missing');
  fs.writeFileSync(file, '{"id:x:1":{"filename":"a.mp4","at":1}}');
  assert.deepEqual(sf.readJsonState(file, null, { backupDir: backups, log: quiet }), {
    'id:x:1': { filename: 'a.mp4', at: 1 },
  });
  for (const [day, body] of [['2026-11-19', '{"old":true}'], ['2026-11-20', '{broken'], ['2026-11-21', '']]) {
    fs.mkdirSync(path.join(backups, day), { recursive: true });
    fs.writeFileSync(path.join(backups, day, 'downloaded.json'), body);
  }
  fs.writeFileSync(file, '{corrupt');
  const errors = [];
  const log = { error: (m) => errors.push(m) };
  // D1: the newest nonempty snapshot (2026-11-20) is damaged, so the older
  // usable one (2026-11-19) is restored instead of giving up.
  const read = sf.readJsonStateDetailed(file, null, { backupDir: backups, log });
  assert.equal(read.status, 'restored');
  assert.equal(read.snapshotDay, '2026-11-19');
  assert.deepEqual(read.value, { old: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { old: true });
  assert.ok(errors.some((m) => /downloaded\.json did not parse/.test(m)), errors.join('\n'));
  assert.ok(errors.some((m) => /snapshot of 2026-11-20 is damaged too/.test(m)), errors.join('\n'));
  assert.ok(errors.some((m) => /restored from the snapshot of 2026-11-19/.test(m)), errors.join('\n'));
  const kept = fs.readdirSync(dir).filter((f) => f.startsWith('downloaded.json.corrupt-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), '{corrupt');
});

test('readJsonStateDetailed: no usable snapshot is unrecoverable, the damaged bytes stay kept, nothing is written over them', (t) => {
  const dir = tmpDir(t);
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(path.join(backups, '2026-11-20'), { recursive: true });
  fs.writeFileSync(path.join(backups, '2026-11-20', 'downloaded.json'), '{broken');
  const file = path.join(dir, 'downloaded.json');
  fs.writeFileSync(file, '{corrupt');
  const errors = [];
  const read = sf.readJsonStateDetailed(file, null, { backupDir: backups, log: { error: (m) => errors.push(m) } });
  assert.equal(read.status, 'unrecoverable');
  assert.equal(read.value, null);
  assert.equal(read.preserved, true);
  // The original was quarantined, not replaced by a reconstruction.
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(read.kept, 'utf8'), '{corrupt');
  assert.ok(errors.some((m) => /no usable snapshot/.test(m)), errors.join('\n'));
});

test('readJsonStateDetailed: a value validate refuses is damage; an unreadable file is not a fresh install', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'downloaded.json');
  fs.writeFileSync(file, '["not","a","registry"]');
  const isRegistry = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const read = sf.readJsonStateDetailed(file, null, { log: quiet, validate: isRegistry });
  assert.equal(read.status, 'unrecoverable');
  assert.equal(fs.readFileSync(read.kept, 'utf8'), '["not","a","registry"]');
  const asDir = path.join(dir, 'adir.json');
  fs.mkdirSync(asDir);
  const unreadable = sf.readJsonStateDetailed(asDir, null, { log: quiet });
  assert.equal(unreadable.status, 'unreadable');
  assert.equal(unreadable.value, null);
});

test('readJsonState restores a usable newest snapshot over the quarantined file', (t) => {
  const dir = tmpDir(t);
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(path.join(backups, '2026-11-20'), { recursive: true });
  fs.writeFileSync(path.join(backups, '2026-11-20', 'templates.json'), '[{"id":"1"}]');
  const file = path.join(dir, 'templates.json');
  fs.writeFileSync(file, '[');
  assert.deepEqual(sf.readJsonState(file, [], { backupDir: backups, log: quiet }), [{ id: '1' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ id: '1' }]);
});

test('quarantineCorrupt names the kept file with a stamp and reports a failed move', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'x.json');
  fs.writeFileSync(file, '{');
  const { kept, moved } = sf.quarantineCorrupt(file, new Date('2026-12-13T20:00:00.000Z'));
  assert.equal(moved, true);
  assert.equal(path.basename(kept), 'x.json.corrupt-2026-12-13T20-00-00-000Z');
  assert.equal(fs.readFileSync(kept, 'utf8'), '{');
  assert.equal(sf.quarantineCorrupt(path.join(dir, 'missing.json')).moved, false);
});

test('journal: append, replay in order, torn lines skipped, clear empties', (t) => {
  const dir = tmpDir(t);
  const journal = path.join(dir, 'downloaded.journal.jsonl');
  assert.deepEqual(sf.readJournal(journal), { records: [], torn: 0 });
  sf.appendJournalSync(journal, { set: { 'a/1': { filename: 'a.mp4', at: 1 }, 'id:x:1': { filename: 'a.mp4', at: 1 } } });
  sf.appendJournalSync(journal, { del: ['a/1'] });
  sf.appendJournalSync(journal, { set: { 'a/1': { filename: 'b.mp4', at: 2 } } });
  fs.appendFileSync(journal, '{"set":{"torn":'); // a power cut mid-append
  const { records, torn } = sf.readJournal(journal);
  assert.equal(torn, 1);
  const map = { 'a/1': { filename: 'old.mp4', at: 0 }, keep: { filename: 'k.mp4', at: 0 } };
  assert.equal(sf.applyJournalRecords(map, records), 3);
  assert.deepEqual(map, {
    'a/1': { filename: 'b.mp4', at: 2 },
    'id:x:1': { filename: 'a.mp4', at: 1 },
    keep: { filename: 'k.mp4', at: 0 },
  });
  // Replaying the same records over the compacted state lands identically:
  // a crash between compaction and journal truncation loses nothing.
  const again = JSON.parse(JSON.stringify(map));
  sf.applyJournalRecords(again, records);
  assert.deepEqual(again, map);
  sf.clearJournalSync(journal);
  assert.equal(fs.readFileSync(journal, 'utf8'), '');
  assert.deepEqual(sf.readJournal(journal), { records: [], torn: 0 });
});

test('applyJournalRecords ignores malformed records instead of trusting them', () => {
  const map = { a: 1 };
  const applied = sf.applyJournalRecords(map, [null, 'x', { set: [1] }, { del: 'a' }, { del: [42] }, { set: { b: 2 } }]);
  assert.equal(applied, 1);
  assert.deepEqual(map, { a: 1, b: 2 });
});

test('coalesced writer: a burst becomes one write, flush writes now, the cap flushes at once', async () => {
  let writes = 0;
  const w = sf.createCoalescedWriter({ delayMs: 20, maxPending: 3, write: () => writes++ });
  w.note();
  w.note();
  assert.equal(w.pending, 2);
  assert.equal(writes, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(writes, 1);
  assert.equal(w.pending, 0);
  assert.equal(w.flush(), false); // nothing pending: no write
  assert.equal(writes, 1);
  w.note();
  assert.equal(w.flush(), true);
  assert.equal(writes, 2);
  w.note();
  w.note();
  w.note(); // cap reached
  assert.equal(writes, 3);
  assert.equal(w.pending, 0);
});

test('coalesced writer: a failed write keeps pending and retries on the timer', async () => {
  let attempts = 0;
  const errors = [];
  const w = sf.createCoalescedWriter({
    delayMs: 15,
    write: () => {
      attempts++;
      if (attempts === 1) throw new Error('disk full');
    },
    onError: (e) => errors.push(e.message),
  });
  w.note();
  assert.equal(w.flush(), false);
  assert.equal(w.pending, 1);
  assert.deepEqual(errors, ['disk full']);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(attempts, 2);
  assert.equal(w.pending, 0);
});
