'use strict';
// The duplicate scan: walks Grabbit's own folders and the apps' media folders,
// reads every media file once and records its SHA-256 in items.db
// (file_hashes). Exact duplicates are then a GROUP BY.
//
// Read-only, by construction:
// - The only file system calls are opendir, lstat, realpath, open(O_RDONLY),
//   fstat, read and close. Nothing is created, renamed, chmod-ed or removed in
//   a scanned folder, and the scanner owns no folder of its own.
// - Symlinks are never followed (files or directories), and a file is opened
//   with O_NOFOLLOW and checked by inode, so a swapped path is not read.
// - O_NOATIME where the kernel allows it, so a read does not even touch atime.
//
// Gentle: one file at a time, reads throttled to `mbPerSec`, a pause between
// files, and the walk yields to the event loop. Pause stops within one chunk;
// the state ('running' / 'paused' / 'stopped') is stored in items.db, so a
// restart resumes where the owner left it. A file whose size, mtime or inode
// is unchanged since it was hashed is not read again.

const fs = require('fs');
const path = require('path');
const { classify } = require('./dupe-classify');

const VIDEO_EXT = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'vob', '3gp'];
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav', 'm4b', 'wma', 'alac', 'aiff'];
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff'];
const MEDIA_EXT = new Set([...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT]);
const VIDEO_SET = new Set(VIDEO_EXT);
const IMAGE_SET = new Set(IMAGE_EXT);
const CHUNK = 1024 * 1024;
const STATE_KEY = 'dupes.scan.state';
const LAST_PASS_KEY = 'dupes.scan.lastPassAt';
const O_NOATIME = fs.constants.O_NOATIME || 0;

const extOf = (name) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};
const stemOf = (name) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
};

// Which names in one directory are media worth hashing: media extensions only,
// no hidden or half-written files, and no poster image beside a video of the
// same stem (an app's generated thumbnail is not a second copy of anything).
function mediaNames(names) {
  const videoStems = new Set(names.filter((n) => VIDEO_SET.has(extOf(n))).map(stemOf));
  return names.filter((n) => {
    if (n.startsWith('.') || /\.(part|tmp|crdownload)$/i.test(n) || /\.part-/i.test(n)) return false;
    const ext = extOf(n);
    if (!MEDIA_EXT.has(ext)) return false;
    if (IMAGE_SET.has(ext) && videoStems.has(stemOf(n))) return false;
    return true;
  });
}

// Folders whose files are held by another app, not live copies: TikShortis
// keeps the original of a merged clip in .grabbit-dedupe-trash until it is
// purged. Scanning it would show every merge as a new duplicate.
const SKIP_DIRS = new Set(['.grabbit-dedupe-trash']);

const realOrNull = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

// The roots to scan, from the configured folders: missing ones dropped and
// the same folder under two names kept once. `exclude` folders (the data
// dir, the inbox drop) are never entered.
//
// A folder inside another root is where ownership can be lost: an app
// library mounted inside Grabbit's download folder must stay the app's,
// or its copies would read as Grabbit's own and could be trashed here.
// So the most specific root wins whenever what it means differs from the
// root around it (owner, app, import, 18+, mixed audience): it is scanned
// as its own root and the outer walk does not enter it. A nested folder
// that means the same as its parent (Grabbit's videos inside Grabbit's
// library) stays part of the outer root, as before, so its files keep
// their scan records and are not hashed again. The same folder named as
// both Grabbit's and an app's is the app's.
function planRoots(candidates, exclude = []) {
  const ex = exclude.map(realOrNull).filter(Boolean);
  const list = [];
  for (const c of candidates) {
    if (!c || !c.path) continue;
    const real = realOrNull(c.path);
    if (!real) continue;
    if (ex.some((e) => inside(real, e))) continue;
    const dup = list.find((x) => x.real === real);
    if (dup) {
      const adult = Boolean(dup.adult || c.adult);
      const mixedAudience = Boolean(dup.mixedAudience || c.mixedAudience);
      if (dup.owner === 'grabbit' && c.owner && c.owner !== 'grabbit') Object.assign(dup, { ...c, real });
      dup.adult = adult || undefined;
      dup.mixedAudience = mixedAudience || undefined;
      continue;
    }
    list.push({ ...c, real });
  }
  const meaning = (r) => [r.owner || '', r.app || '', r.import ? 'import' : '', r.importFor || '', r.adult ? 'adult' : '', r.mixedAudience ? 'mixed' : ''].join('\0');
  const kept = list.filter((r) => {
    const parent = list
      .filter((o) => o !== r && o.real !== r.real && inside(r.real, o.real))
      .sort((a, b) => b.real.length - a.real.length)[0];
    return !parent || meaning(parent) !== meaning(r);
  });
  return kept.map((r) => ({
    ...r,
    excluded: [
      ...ex.filter((e) => inside(e, r.real)),
      ...kept.filter((o) => o !== r && o.real !== r.real && inside(o.real, r.real)).map((o) => o.real),
    ],
  }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class DupeScanner {
  // opts: store (item store), roots (from planRoots, or a function returning
  // them: planned again at every pass, so a folder mounted later is picked
  // up), mbPerSec, pauseMs, rescanMs, log
  constructor(opts) {
    this.store = opts.store;
    this.rootsFn = typeof opts.roots === 'function' ? opts.roots : () => opts.roots || [];
    this.roots = this.rootsFn();
    // The server's own limit (env), used again when the owner clears the setting.
    this.defaultMbPerSec = Math.max(1, Math.min(500, Number(opts.defaultMbPerSec) || 20));
    // Normalised like a live change (setRate): 1..500 MB/s, whatever the env says.
    this.mbPerSec = Math.max(1, Math.min(500, Number(opts.mbPerSec) || this.defaultMbPerSec));
    this.pauseMs = Math.max(0, Number(opts.pauseMs != null ? opts.pauseMs : 25));
    this.rescanMs = Math.max(60_000, Number(opts.rescanMs) || 6 * 3600_000);
    this.log = opts.log || ((m) => console.log(`dupes: ${m}`));
    this.now = opts.now || Date.now;
    this.loop = null;
    this.current = null;
    this.phase = null;
    this.lastError = null;
    this.readBytes = 0;
    // Throughput samples for the current speed and the time left.
    this.samples = [];
    // Called with ('start' | 'end', info) around each full pass (scan history).
    this.onPass = opts.onPass || null;
    this.passStartedAt = null;
    this.passFiles = 0;
    this.passBytes = 0;
  }

  // The read cap can change while the scan runs (Settings). An empty value
  // goes back to the server's own limit.
  setRate(mbPerSec) {
    this.mbPerSec = Math.max(1, Math.min(500, Number(mbPerSec) || this.defaultMbPerSec));
    return this.mbPerSec;
  }

  // Stop: like pause, but the next start begins a new pass from the top.
  stop() {
    this.store.setSetting(STATE_KEY, 'stopped');
    return this.status();
  }

  // Rescan now: forget when the last pass ended, so the loop walks every
  // folder again at once. Unchanged files are still not read again.
  rescan() {
    this.store.setSetting(LAST_PASS_KEY, 0);
    return this.start();
  }

  sample() {
    const t = this.now();
    this.samples.push({ t, b: this.readBytes });
    while (this.samples.length > 2 && t - this.samples[0].t > 30000) this.samples.shift();
  }

  speed() {
    if (this.samples.length < 2) return 0;
    const a = this.samples[0];
    const b = this.samples[this.samples.length - 1];
    return b.t > a.t ? ((b.b - a.b) * 1000) / (b.t - a.t) : 0;
  }

  get state() {
    return this.store.setting(STATE_KEY) || 'stopped';
  }

  // Resumes after a restart when the owner left it running.
  boot() {
    if (this.state === 'running') this.start();
  }

  start() {
    this.store.setSetting(STATE_KEY, 'running');
    if (!this.loop) {
      this.loop = this.run()
        .catch((e) => {
          this.lastError = e.message;
          this.log(`stopped on an error: ${e.message}`);
        })
        .finally(() => {
          this.loop = null;
          this.phase = null;
          this.current = null;
        });
    }
    return this.status();
  }

  pause() {
    this.store.setSetting(STATE_KEY, 'paused');
    return this.status();
  }

  running() {
    return this.state === 'running';
  }

  async run() {
    while (this.running()) {
      const last = Number(this.store.setting(LAST_PASS_KEY)) || 0;
      const todo = this.store.filesToHash(1).length;
      if (last && !todo && this.now() - last < this.rescanMs) {
        await this.idle(Math.min(60_000, this.rescanMs - (this.now() - last)));
        continue;
      }
      const complete = await this.pass();
      if (complete) this.store.setSetting(LAST_PASS_KEY, this.now());
    }
  }

  async idle(ms) {
    this.phase = 'waiting';
    const until = this.now() + ms;
    while (this.running() && this.now() < until) await sleep(Math.min(1000, ms));
  }

  // One walk of every root, then hash what is new or changed. Returns false
  // when paused part-way.
  async pass() {
    this.roots = this.rootsFn();
    this.passStartedAt = this.now();
    this.passFiles = 0;
    this.passBytes = 0;
    if (this.onPass) { try { this.onPass('start', {}); } catch {} }
    for (const r of this.roots) {
      if (!this.running()) return false;
      await this.walkRoot(r);
    }
    this.phase = 'hashing';
    for (;;) {
      if (!this.running()) return false;
      const batch = this.store.filesToHash(20);
      if (!batch.length) break;
      for (const row of batch) {
        if (!this.running()) return false;
        await this.hashRow(row);
        if (this.pauseMs) await sleep(this.pauseMs);
      }
    }
    this.phase = null;
    this.current = null;
    if (this.onPass) { try { this.onPass('end', { files: this.passFiles, bytes: this.passBytes }); } catch {} }
    return true;
  }

  // Records every media file under one root. Only a walk that finished marks
  // unseen files gone, and a root that is not there marks nothing: an
  // unmounted disk must not read as "every file deleted".
  recordSeen(entries) {
    if (typeof this.store.fileSeenBatch === 'function') this.store.fileSeenBatch(entries, this.now());
    else for (const e of entries) this.store.fileSeen(e.root, e.rel, e.stat, this.now());
  }

  async walkRoot(r) {
    this.phase = 'walking';
    this.current = { root: r.path, rel: null };
    const started = this.now();
    let st;
    try {
      st = fs.lstatSync(r.path);
    } catch {
      this.log(`${r.path} is not there; skipped this pass`);
      return;
    }
    if (!st.isDirectory()) return;
    const stack = [''];
    let n = 0;
    while (stack.length) {
      if (!this.running()) return;
      const relDir = stack.pop();
      const abs = path.join(r.path, relDir);
      let dir;
      try {
        dir = await fs.promises.opendir(abs);
      } catch (e) {
        this.log(`cannot list ${abs}: ${e.code || e.message}`);
        if (relDir === '') return;
        // A folder that cannot be read: its files are not "gone", so this
        // pass may not mark anything in this root.
        r._incomplete = true;
        continue;
      }
      const files = [];
      for await (const d of dir) {
        if (++n % 200 === 0) await new Promise((res) => setImmediate(res));
        if (d.isDirectory()) {
          if (SKIP_DIRS.has(d.name)) continue;
          const child = path.join(abs, d.name);
          if (r.excluded && r.excluded.some((e) => inside(child, e) || inside(realOrNull(child) || child, e))) continue;
          stack.push(path.join(relDir, d.name));
        } else if (d.isFile()) files.push(d.name);
        // Symlinks, sockets, FIFOs and devices are never read.
      }
      // Record the folder in batches of 200 inside one transaction, handing
      // the event loop back between batches: a flat folder of thousands of
      // files must not stall requests (or the boot that resumed the scan).
      const seen = [];
      for (const name of mediaNames(files)) {
        const rel = path.join(relDir, name);
        let fst;
        try {
          fst = fs.lstatSync(path.join(r.path, rel));
        } catch {
          continue;
        }
        if (!fst.isFile()) continue;
        seen.push({ root: r.path, rel, stat: fst });
        if (seen.length >= 200) {
          this.recordSeen(seen.splice(0));
          await new Promise((res) => setImmediate(res));
        }
      }
      if (seen.length) this.recordSeen(seen);
    }
    if (r._incomplete) {
      r._incomplete = false;
      return;
    }
    const gone = this.store.filesGoneBefore(r.path, started, this.now());
    if (gone) this.log(`${gone} file(s) no longer in ${r.path}`);
  }

  // Reads one file and records its hash. A file that changed since the walk
  // is recorded again instead (and hashed in a later batch).
  async hashRow(row) {
    const file = path.join(row.root, row.rel);
    this.current = { root: row.root, rel: row.rel };
    let fh;
    try {
      const lst = fs.lstatSync(file);
      if (!lst.isFile()) return this.store.fileHashed(row.id, { error: 'not a regular file' });
      if (lst.size !== row.bytes || Math.floor(lst.mtimeMs) !== row.mtime_ms || lst.ino !== row.ino) {
        this.store.fileSeen(row.root, row.rel, lst, this.now());
        return null;
      }
      fh = await openReadOnly(file);
      const fst = await fh.stat();
      if (fst.ino !== lst.ino || fst.dev !== lst.dev || !fst.isFile()) {
        return this.store.fileHashed(row.id, { error: 'the file changed while it was opened' });
      }
      const sha = await this.digest(fh);
      if (sha === null) return null; // paused mid-file
      const after = await fh.stat();
      if (after.size !== fst.size || after.mtimeMs !== fst.mtimeMs) {
        this.store.fileSeen(row.root, row.rel, after, this.now());
        return null;
      }
      this.passFiles++;
      this.passBytes += row.bytes;
      // The link is judged with the file in hand: its hash and size, what
      // its folder makes it (a cache copy is not the item's file), and
      // whether its root is the 18+ library. A same-named copy that
      // cannot be the item does not link to it on the name alone.
      const rootInfo = this.roots.find((r) => r.path === row.root) || {};
      const cls = classify(rootInfo, row.rel);
      const link = this.store.fileLink(path.basename(row.rel), {
        sha256: sha,
        bytes: row.bytes,
        derivative: cls.cls !== 'media',
        webOptimized: cls.webOptimized,
        adultRoot: Boolean(rootInfo.adult),
      });
      return this.store.fileHashed(row.id, { sha256: sha, link: link.link, itemId: link.itemId }, this.now());
    } catch (e) {
      if (e.code === 'ENOENT') return null; // gone; the next walk records it
      return this.store.fileHashed(row.id, { error: e.code || e.message }, this.now());
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  async digest(fh) {
    const hash = require('crypto').createHash('sha256');
    const buf = Buffer.allocUnsafe(CHUNK);
    const bytesPerMs = (this.mbPerSec * 1024 * 1024) / 1000;
    let pos = 0;
    const t0 = this.now();
    for (;;) {
      if (!this.running()) return null;
      const { bytesRead } = await fh.read(buf, 0, CHUNK, pos);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
      pos += bytesRead;
      this.readBytes += bytesRead;
      this.sample();
      const ahead = pos / bytesPerMs - (this.now() - t0);
      if (ahead > 5) await sleep(ahead);
    }
    return hash.digest('hex');
  }

  status() {
    const counts = this.store.scanCounts();
    const sum = (k) => counts.reduce((a, c) => a + (Number(c[k]) || 0), 0);
    const speed = this.state === 'running' && this.phase === 'hashing' ? this.speed() : 0;
    const left = sum('bytes') - sum('hashed_bytes');
    return {
      state: this.state,
      active: Boolean(this.loop),
      speedBps: Math.round(speed),
      etaSeconds: speed > 0 ? Math.round(left / speed) : null,
      passStartedAt: this.passStartedAt,
      phase: this.phase,
      current: this.current,
      lastPassAt: Number(this.store.setting(LAST_PASS_KEY)) || null,
      lastError: this.lastError,
      mbPerSec: this.mbPerSec,
      roots: this.roots.map((r) => {
        const c = counts.find((x) => x.root === r.path) || {};
        return {
          path: r.path,
          label: r.label,
          app: r.app || null,
          owner: r.owner,
          files: c.files || 0,
          hashed: c.hashed || 0,
          todo: c.todo || 0,
          errors: c.errors || 0,
          bytes: c.bytes || 0,
          hashedBytes: c.hashed_bytes || 0,
          linked: c.linked || 0,
          ambiguous: c.ambiguous || 0,
        };
      }),
      totals: {
        files: sum('files'),
        hashed: sum('hashed'),
        todo: sum('todo'),
        errors: sum('errors'),
        bytes: sum('bytes'),
        hashedBytes: sum('hashed_bytes'),
      },
    };
  }
}

async function openReadOnly(file) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
  if (O_NOATIME) {
    try {
      return await fs.promises.open(file, flags | O_NOATIME);
    } catch (e) {
      if (e.code !== 'EPERM') throw e;
    }
  }
  return fs.promises.open(file, flags);
}

module.exports = { DupeScanner, planRoots, mediaNames, STATE_KEY, LAST_PASS_KEY, SKIP_DIRS };
