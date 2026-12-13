'use strict';
// The one place that writes Grabbit's JSON state files.
//
// Everything Grabbit remembers between restarts is a JSON file in DATA_DIR,
// rewritten whole every time it changes. Two rules keep that safe, and they
// used to be re-implemented in server.js, gda.js, posts-publish.js,
// platform-drop.js and ads-links.js because the original could not be
// imported:
//
//  1. Write through a sibling temp file, fsync, then rename. A plain
//     writeFileSync truncates the real file before it writes, so a crash, a
//     `docker kill` or a full disk in that window leaves half a file on disk.
//     rename(2) is atomic within a directory: a reader sees either the old
//     file or the new one, never a fragment. The fsync is not decoration:
//     rename orders the directory entry, not the data behind it, so without
//     it the file can be in place while its contents are still only in the
//     page cache -- exactly the state a power cut turns into zeros.
//  2. Never quietly start over. A file that exists but does not parse is
//     damage, not a fresh install. It is set aside as `<name>.corrupt-<stamp>`
//     and, for the server's state files, restored from the newest daily
//     snapshot when there is one. Whether a degraded reconstruction may be
//     written back over the original is owner decision D1
//     (documentation/open-decisions.md); this module only makes that
//     behaviour testable, it does not change it.
//
// safe-copy.js deliberately does not use this module: copying into another
// app's tree needs O_EXCL/O_NOFOLLOW opens and descriptor pinning between
// the write and the rename, which a plain state writer must not pretend to
// offer.

const fs = require('fs');
const path = require('path');

// Write `data` (string or Buffer) to `file` atomically. Options:
//   mode    file mode for a new file, e.g. 0o600 for a key (umask still
//           applies, as it did for every caller this replaced)
//   tmpPath the sibling temp file; defaults to `<file>.tmp-<pid>`, which is
//           per process, so a caller writing from another process while the
//           server runs (the gda admin CLI) or one whose importer skips
//           dotfiles (the sidecar writers) passes its own
//   fsync   default true; only a caller that can afford to lose the write
//           in a power cut may turn it off
function writeFileAtomicSync(file, data, { mode, tmpPath, fsync = true } = {}) {
  const tmp = tmpPath || `${file}.tmp-${process.pid}`;
  try {
    const fd = mode === undefined ? fs.openSync(tmp, 'w') : fs.openSync(tmp, 'w', mode);
    try {
      fs.writeFileSync(fd, data);
      if (fsync) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ }
    throw e;
  }
}

// writeFileAtomicSync for a JSON value. The third argument is either a mode
// number (the historical server.js signature, still what ads-links.js and
// source-rules.js are handed) or an options object: { mode, tmpPath, fsync,
// space, trailingNewline }.
function writeJsonAtomic(file, value, modeOrOpts) {
  const opts = typeof modeOrOpts === 'number' ? { mode: modeOrOpts } : modeOrOpts || {};
  const text = JSON.stringify(value, null, opts.space) + (opts.trailingNewline ? '\n' : '');
  writeFileAtomicSync(file, text, opts);
}

// Move a damaged file aside as `<file>.corrupt-<stamp>`. Returns the kept
// path (whether or not the move worked) so the caller can name it in its
// log line; a failed move leaves the only copy where it was rather than
// risk deleting it, and it will be reported again on the next read.
function quarantineCorrupt(file, now = new Date()) {
  const kept = `${file}.corrupt-${now.toISOString().replace(/[:.]/g, '-')}`;
  let moved = true;
  try {
    fs.renameSync(file, kept);
  } catch {
    moved = false;
  }
  return { kept, moved };
}

// The newest daily snapshot of one state file under `backupDir`, or null
// when none exists. Empty copies are skipped: a snapshot taken while the
// file was being replaced must not win over an older whole one.
function newestSnapshot(backupDir, name) {
  try {
    const days = fs
      .readdirSync(backupDir)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()
      .reverse();
    for (const day of days) {
      const file = path.join(backupDir, day, name);
      try {
        if (fs.statSync(file).size > 0) return file;
      } catch { /* that day didn't hold this file */ }
    }
  } catch { /* no snapshots yet */ }
  return null;
}

// Read a state file. A missing file is a fresh install and returns
// `fallback` silently; a file that exists and does not parse is kept,
// reported loudly and recovered from a snapshot when possible. Without a
// `backupDir` there is no snapshot to recover from (ads-links.js keeps its
// own no-restore variant on purpose: a restored login record would bring a
// revoked link back).
function readJsonState(file, fallback, { backupDir = null, log = console } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    const name = path.basename(file);
    const { kept } = quarantineCorrupt(file);
    log.error(
      `${name} did not parse (${e.message}). The damaged file is kept as ${path.basename(kept)}.`
    );
    const snap = backupDir ? newestSnapshot(backupDir, name) : null;
    if (snap) {
      try {
        const restored = JSON.parse(fs.readFileSync(snap, 'utf8'));
        writeJsonAtomic(file, restored);
        log.error(`${name} restored from the snapshot of ${path.basename(path.dirname(snap))}.`);
        return restored;
      } catch {
        log.error(`${name}: the newest snapshot is damaged too.`);
      }
    }
    log.error(`${name}: no usable snapshot — starting empty. Repair the kept file by hand to recover it.`);
    return fallback;
  }
}

// --- Append-only journal + coalesced compaction ---------------------------
//
// The downloaded registry is unbounded, so rewriting it whole on every mark
// costs time proportional to everything ever downloaded. Instead each
// mutation is appended to a journal as one small fsynced line -- the same
// durability the whole-file write gave, for a fixed small cost -- and the
// whole file is rewritten (compacted) only when writes coalesce: a few
// seconds after the first pending mark, at a pending cap, or on an explicit
// flush (shutdown, a snapshot, a batch draining, a manual mark).
//
// Crash semantics, stated plainly:
//  - Process crash or power cut after a mark returns: the journal line was
//    fsynced before the mark returned, so the mark survives and is replayed
//    at the next boot. Nothing is lost that the old whole-file write kept.
//  - A power cut in the middle of the append itself can tear the last line;
//    replay skips an unparseable line, so at most that one mark is lost --
//    the file it described is already saved, so the worst case is the item
//    being offered (and possibly fetched) once more, never data loss.
//  - Compaction writes the whole registry first and truncates the journal
//    second. A crash between the two replays records the registry already
//    holds; set/delete records are absolute per key and replay in order, so
//    replaying them lands on the same state.

// Fsync a directory so a rename or a new file inside it survives a power
// cut, not just the file's contents. Best effort: some filesystems refuse,
// and the write it guards has already happened either way.
function fsyncDirSync(dir) {
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch { /* best effort */ } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function appendJournalSync(journalFile, record) {
  const existed = fs.existsSync(journalFile);
  const fd = fs.openSync(journalFile, 'a');
  try {
    fs.writeSync(fd, JSON.stringify(record) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // The first append creates the journal; make its directory entry durable
  // too, or a power cut could keep the fsynced contents and lose the name.
  if (!existed) fsyncDirSync(path.dirname(journalFile));
}

// The records in a journal file, oldest first. A missing file is an empty
// journal. Unparseable lines (a torn final append) are counted in `torn`
// and skipped; the records around them are still applied.
function readJournal(journalFile) {
  let raw;
  try {
    raw = fs.readFileSync(journalFile, 'utf8');
  } catch {
    return { records: [], torn: 0 };
  }
  const records = [];
  let torn = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      torn++;
    }
  }
  return { records, torn };
}

// Apply journal records to a registry map: { set: { key: entry } } and
// { del: [key] }. Malformed records are ignored rather than trusted -- the
// journal is Grabbit's own file, but a torn or hand-edited line must not
// take the registry down with it. Returns how many records applied.
function applyJournalRecords(map, records) {
  let applied = 0;
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    let touched = false;
    if (r.set && typeof r.set === 'object' && !Array.isArray(r.set)) {
      for (const [k, v] of Object.entries(r.set)) {
        map[k] = v;
        touched = true;
      }
    }
    if (Array.isArray(r.del)) {
      for (const k of r.del) {
        if (typeof k === 'string') {
          delete map[k];
          touched = true;
        }
      }
    }
    if (touched) applied++;
  }
  return applied;
}

// Truncate a journal after its records have been compacted into the main
// file, fsynced so a power cut cannot resurrect records whose compaction
// the same power cut kept (replay would be harmless anyway, see above).
function clearJournalSync(journalFile) {
  const fd = fs.openSync(journalFile, 'w');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Coalesce a burst of "something changed" notes into one write: the first
// note arms a timer `delayMs` out (later notes do not push it back, so the
// file on disk is never more than delayMs behind), `maxPending` notes flush
// at once, and flush() writes now. A failed write keeps the pending count
// and re-arms the timer, so a transient failure retries instead of silently
// dropping the change; onError reports each failure.
function createCoalescedWriter({ delayMs, maxPending = Infinity, write, onError = () => {} }) {
  let pending = 0;
  let timer = null;
  const arm = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, delayMs);
    if (timer.unref) timer.unref();
  };
  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return false;
    try {
      write();
    } catch (e) {
      onError(e);
      arm();
      return false;
    }
    pending = 0;
    return true;
  }
  return {
    note(n = 1) {
      pending += n;
      if (pending >= maxPending) flush();
      else arm();
    },
    flush,
    get pending() {
      return pending;
    },
  };
}

module.exports = {
  writeFileAtomicSync,
  writeJsonAtomic,
  quarantineCorrupt,
  newestSnapshot,
  readJsonState,
  fsyncDirSync,
  appendJournalSync,
  readJournal,
  applyJournalRecords,
  clearJournalSync,
  createCoalescedWriter,
};
