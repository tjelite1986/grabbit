'use strict';
// Removing exact duplicate copies. Nothing is deleted outright: a removed copy
// moves into Grabbit's trash folder, can be restored from there, and is
// purged only after the hold time.
//
// Which copies may go is decided here and nowhere else:
// - only copies in a folder Grabbit owns, or in an app's import folder when
//   the same bytes already sit in that app's library (the import is spent);
// - never the last copy of a group;
// - never the only copy linked to a Grabbit item (its library entry would
//   point at nothing), and a link the copy does not credibly deserve
//   never stands as the surviving linked copy for another.
// Before a copy moves, its bytes and the bytes of a copy that stays are read
// again: the copy goes only if both still hash to the group's sha256.
// A near duplicate held here (the copy kept in its place has other bytes)
// is never purged by the retention clock: only the owner deletes it for
// good, after confirming it, with the named keeper verified again.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { classify } = require('./dupe-classify');

const HOLD_MS = 30 * 24 * 60 * 60 * 1000;

class TrashError extends Error {}

// An import folder holds copies waiting for an app to take them in. It is
// marked `import` (and names its library in `importFor` when that is
// mounted); either marks it, so an unset destination still counts.
const isImport = (r) => Boolean(r && (r.import || r.importFor));

// A local near-duplicate trash entry: the copy kept in its place has other
// bytes (the recorded keep_sha256 differs from the held sha256), so the
// held file may be the last exact copy of its bytes. Entries from before
// the keeper was recorded carry only the 'Similar photo/video ...' reason:
// they count as near for expiry and the retention purge, but a manual
// permanent delete still needs the recorded keeper sha256 to verify.
const SIMILAR_REASON = /^Similar (photo|video)\b/;
function isLocalNearTrash(t, meta) {
  if (!t || !meta) return false;
  if (meta.keep_sha256) return meta.keep_sha256 !== t.sha256;
  return SIMILAR_REASON.test(meta.reason || '');
}

// rootOf(path) -> the scan root candidate ({ owner, importFor, ... }) or null.
function canRemoveFrom(member, members, rootOf) {
  const r = rootOf(member.root);
  if (!r) return { ok: false, why: 'Unknown folder' };
  if (r.owner === 'grabbit') return { ok: true };
  if (r.importFor && members.some((m) => m.id !== member.id && m.root === r.importFor)) return { ok: true };
  if (isImport(r)) return { ok: false, why: `Kept: ${r.app || 'the app'} has not imported it yet` };
  return { ok: false, why: `Kept: ${r.app || 'an app'} reads this folder` };
}

// A generated copy (thumbnail, poster, cache, an app's own file) or a
// web-optimised rendition: never the keeper, and never the surviving copy
// an original is removed against, while an original is there. The flags
// come from the caller when it has them; the folder and name decide
// otherwise, so a bare scan row is judged the same way.
function generatedOf(member, rootOf) {
  if (!member) return false;
  if (member.derivative || member.webOptimized) return true;
  if (!member.rel) return false;
  const c = classify((rootOf && rootOf(member.root)) || {}, member.rel);
  return c.cls !== 'media' || c.webOptimized;
}

// A stored filename link that can still be believed for this copy. Rows
// written before the scanner judged the link with the file in hand (and
// unchanged files, which are never rehashed) can carry a link the copy
// does not deserve: a cache copy, a copy in the 18+ library of a general
// item, or bytes the item's own hash rules out, all under the item's
// name while the real file was renamed. Such a copy must not stand as
// the item's surviving copy for the others, and must not win the keep
// choice on the link. Its own link still protects itself (checkRemoval,
// removeSimilar): only its word for the others is withdrawn. An adult
// item in a general folder is ordinary and stays credible; a general
// item in the 18+ library does not. A member with no item audience or
// hash recorded is judged on what is known, as before.
function credibleLinked(member, rootOf) {
  if (!member || member.link !== 'filename' || member.item_id == null) return false;
  if (generatedOf(member, rootOf)) return false;
  const r = (rootOf && rootOf(member.root)) || {};
  const itemAudience = member.item_audience != null ? member.item_audience
    : member.item && member.item.audience != null ? member.item.audience : null;
  if (r.adult && itemAudience === 'general') return false;
  if (member.item_sha256 && member.sha256 && member.item_sha256 !== member.sha256) return false;
  return true;
}

// The audience class a plan may rely on for one copy. A member built by
// the service carries its derived class (copy_audience: folder, item and
// the app's answer for a mixed library). A bare scan row is judged here:
// an 18+ folder, or an adult item whose hash does not rule this copy
// out, is adult (never softened); a general answer is inherited only
// through a credible link; a mixed library with no app answer counts as
// 18+, as it does for previews. Anything else is unknown.
function audienceClassOf(member, rootOf) {
  if (member && ['adult', 'general', 'unknown'].includes(member.copy_audience)) return member.copy_audience;
  const r = (rootOf && rootOf(member.root)) || {};
  if (r.adult) return 'adult';
  const itemAudience = member.item_audience != null ? member.item_audience
    : member.item && member.item.audience != null ? member.item.audience : null;
  const shaMismatch = Boolean(member.item_sha256 && member.sha256 && member.item_sha256 !== member.sha256);
  if (itemAudience === 'adult' && !shaMismatch) return 'adult';
  if (r.mixedAudience) return 'adult';
  if (itemAudience === 'general' && credibleLinked(member, rootOf)) return 'general';
  return 'unknown';
}

// Best copy to keep among removable copies: an original before a generated
// copy, credibly linked to an item, then the oldest, then the shortest
// path. A copy whose link is not credible ranks below a plain unlinked
// copy: its name claims an item its place or bytes contradict, so the
// renamed real file is kept before it whatever the dates say.
function rank(a, b) {
  const ga = a.generated ? 1 : 0;
  const gb = b.generated ? 1 : 0;
  if (ga !== gb) return ga - gb;
  const la = a.credibleLinked ? 0 : a.link === 'filename' && a.item_id != null ? 2 : 1;
  const lb = b.credibleLinked ? 0 : b.link === 'filename' && b.item_id != null ? 2 : 1;
  if (la !== lb) return la - lb;
  if (a.mtime_ms !== b.mtime_ms) return a.mtime_ms - b.mtime_ms;
  if (a.rel.length !== b.rel.length) return a.rel.length - b.rel.length;
  // Name before id: ids follow scan order, which follows the filesystem's
  // directory order, so an id tie-break flips between machines.
  if (a.rel !== b.rel) return a.rel < b.rel ? -1 : 1;
  return a.id - b.id;
}

// Plans a group: which copy stays and which may go. A copy outside Grabbit's
// reach stays anyway, so with one of those present every removable copy can
// go, except a copy that is the only one linked to its item.
function planGroup(members, rootOf) {
  const view = members.map((m) => ({
    ...m,
    generated: generatedOf(m, rootOf),
    credibleLinked: credibleLinked(m, rootOf),
    audienceClass: audienceClassOf(m, rootOf),
    ...canRemoveFrom(m, members, rootOf),
  }));
  const fixed = view.filter((m) => !m.ok);
  const removable = view.filter((m) => m.ok).sort(rank);
  const keep = new Set(fixed.map((m) => m.id));
  // A copy waiting in an import folder is not an anchor: the app may still
  // move, reject or delete it. One copy Grabbit controls stays as well.
  const anchors = fixed.filter((m) => !isImport(rootOf(m.root))).sort(rank);
  if (!anchors.length && removable.length) keep.add(removable[0].id);
  // Generated anchors do not stand in for an original, and neither does
  // an anchor whose filename link is not credible (a same-named copy in
  // an app's 18+ library carrying a general item's link): while every
  // anchor is one of those, the best removable original stays too, and
  // it, not the anchor, is the copy to keep.
  const soundAnchors = anchors.filter((m) => !m.generated
    && !(m.link === 'filename' && m.item_id != null && !m.credibleLinked));
  if (anchors.length && !soundAnchors.length) {
    const original = removable.find((m) => !m.generated);
    if (original) keep.add(original.id);
  }
  // An item keeps at least one credibly linked copy. A copy's own link,
  // credible or not, still holds it here; what a non-credible link cannot
  // do is satisfy this for another copy.
  for (const m of removable) {
    if (keep.has(m.id) || m.link !== 'filename' || m.item_id == null) continue;
    const linkedKept = view.some((o) => keep.has(o.id) && o.credibleLinked && o.item_id === m.item_id);
    if (!linkedKept) keep.add(m.id);
  }
  const keepId = (soundAnchors[0] || removable.find((m) => !m.generated) || anchors[0] || removable[0] || fixed[0] || {}).id ?? null;
  const blockedOf = new Map();
  for (const m of view) {
    let blocked = m.ok ? null : m.why;
    if (!blocked) {
      try { checkRemoval(m, members, rootOf); } catch (e) { blocked = e.message; }
    }
    blockedOf.set(m.id, blocked);
  }
  // Audience guard, as in the similar plan: a general copy is not
  // suggested for the trash when only 18+ copies would remain, nor an
  // 18+ copy when only general ones would. Unknown is not a mismatch.
  // Only lasting originals count as remaining (not generated, import or
  // deleted copies), and a generated copy itself is never held by this:
  // cleaning a cache copy loses no original. The owner may still choose
  // the removal by hand; it is simply never suggested.
  const knownMismatch = (a, b) => (a === 'adult' || a === 'general') && (b === 'adult' || b === 'general') && a !== b;
  const suggested = new Set(view.filter((m) => !blockedOf.get(m.id) && !keep.has(m.id)).map((m) => m.id));
  const audienceKept = new Set();
  for (const m of removable) {
    if (!suggested.has(m.id) || m.generated) continue;
    if (m.audienceClass !== 'adult' && m.audienceClass !== 'general') continue;
    const remaining = view.filter((o) => o.id !== m.id && !suggested.has(o.id)
      && !o.generated && !o.deleted && !isImport(rootOf(o.root)));
    if (remaining.length && remaining.every((o) => knownMismatch(m.audienceClass, o.audienceClass))) {
      suggested.delete(m.id);
      audienceKept.add(m.id);
    }
  }
  return {
    keepId,
    members: view.map((m) => {
      const blocked = blockedOf.get(m.id);
      return {
        id: m.id,
        removable: !blocked,
        suggested: suggested.has(m.id),
        keep: m.id === keepId,
        why: blocked || (m.id === keepId ? 'Best copy to keep'
          : audienceKept.has(m.id)
            ? (m.audienceClass === 'general'
              ? 'Kept: only 18+ copies would remain'
              : 'Kept: only general copies would remain')
            : keep.has(m.id) ? 'Kept: the only copy linked to its item' : null),
      };
    }),
  };
}

// May this one copy go now, given the group as it is? Same rules as the plan,
// applied to a single owner choice.
function checkRemoval(member, members, rootOf) {
  if (members.length < 2) throw new TrashError('This is the last copy');
  const c = canRemoveFrom(member, members, rootOf);
  if (!c.ok) throw new TrashError(c.why);
  const lasting = members.filter((o) => o.id !== member.id && !isImport(rootOf(o.root)));
  if (!lasting.length) throw new TrashError('Kept: the other copies are only waiting in an import folder');
  if (!generatedOf(member, rootOf) && lasting.every((o) => generatedOf(o, rootOf))) {
    throw new TrashError('Kept: the other copies are generated files (thumbnail, poster or cache), not an original');
  }
  if (member.link === 'filename' && member.item_id != null) {
    // The copy that stays must credibly be the item's copy: a same-named
    // cache or 18+ copy carrying the link does not release this one.
    const other = members.some((o) => o.id !== member.id && o.item_id === member.item_id && credibleLinked(o, rootOf));
    if (!other) throw new TrashError('Kept: the only copy linked to its item');
  }
}

// The real path of a scanned file, refusing anything that climbs out of its
// root or runs through a symlink.
function realFileOf(row) {
  const root = path.resolve(row.root);
  const abs = path.resolve(root, row.rel);
  if (!abs.startsWith(root + path.sep)) throw new TrashError('Path outside its folder');
  const st = fs.lstatSync(abs);
  if (!st.isFile()) throw new TrashError('Not a regular file');
  const realRoot = fs.realpathSync(root);
  const realAbs = fs.realpathSync(abs);
  if (realAbs !== path.join(realRoot, path.relative(root, abs))) throw new TrashError('Path runs through a symlink');
  return { abs: realAbs, stat: st };
}

function sha256Of(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
  });
}

const rand = () => crypto.randomBytes(4).toString('hex');

// How many candidate copies a permanent delete hashes before it gives up.
const SURVIVOR_TRIES = 6;

// The first `max` BYTES of a name, cut on a code-point boundary: file systems
// limit a name to 255 bytes, and a CJK or emoji name is three to four bytes a
// character, so a cut by characters can still be too long.
function clampName(name, max) {
  if (Buffer.byteLength(name) <= max) return name;
  let out = '';
  let used = 0;
  for (const ch of name) {
    const n = Buffer.byteLength(ch);
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
}

// Makes a directory's entries durable (a new, renamed or removed name).
// Only a filesystem that cannot fsync a directory at all is let through
// (EINVAL, EISDIR, ENOTSUP); an open error (EACCES, ...) or EIO throws, so a
// caller never goes on as if the name were durable.
function fsyncDir(dir) {
  let fd = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (e) {
    if (!['EINVAL', 'EISDIR', 'ENOTSUP'].includes(e.code)) throw e;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

// Same file and, as far as stat can tell, same contents as when it was looked at.
const sameStat = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
const sameNode = (a, b) => a.dev === b.dev && a.ino === b.ino;
// The same scanned row: same group, place, size and library link.
const sameRow = (x, y) => !!x && x.sha256 === y.sha256 && x.root === y.root && x.rel === y.rel && x.bytes === y.bytes
  && (x.link || 'none') === (y.link || 'none') && (x.item_id ?? null) === (y.item_id ?? null);

// Writes `from` into a new file `to` that this call creates exclusively
// ('wx'), all through the one descriptor that create returned: the bytes, the
// flush and the identity. The name is never opened a second time, so a file
// a writer puts at `to` later can never be taken for this copy. The bytes are
// hashed again and must match `sha256`. On failure the new name is removed
// only while it still is this file.
async function streamExclusive(from, to, sha256) {
  let fd;
  try {
    fd = fs.openSync(to, 'wx');
  } catch (e) {
    if (e.code === 'EEXIST') throw new TrashError('Target already exists');
    throw e;
  }
  let made = null;
  try {
    const st0 = fs.fstatSync(fd);
    made = { dev: st0.dev, ino: st0.ino };
    const h = crypto.createHash('sha256');
    // The descriptor belongs to this function alone: the write stream never
    // closes it (autoClose: false, and it is never destroyed, since destroy
    // closes even then). On a read error the pipe is cut and the writer is
    // ended, and the promise settles only once every pending write has
    // finished or failed; only then does `finally` close the descriptor.
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(null, { fd, autoClose: false });
      const src = fs.createReadStream(from);
      let readErr = null;
      src.on('error', (e) => {
        readErr = e;
        src.unpipe(out);
        out.end();
      });
      out.on('error', (e) => reject(readErr || e));
      src.on('data', (c) => h.update(c));
      out.on('finish', () => (readErr ? reject(readErr) : resolve()));
      src.pipe(out);
    });
    if (sha256 && h.digest('hex') !== sha256) throw new TrashError('The copy does not match the original; nothing changed');
    fs.fsyncSync(fd);
    const st = fs.fstatSync(fd);
    return { dev: st.dev, ino: st.ino };
  } catch (e) {
    if (made) {
      try { if (sameNode(fs.lstatSync(to), made)) fs.unlinkSync(to); } catch {}
    }
    throw e;
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

// Copies `from` to a new file `to` without blocking the event loop: streamed
// to a .part beside the target, flushed, hashed on the way and compared with
// `sha256` (when given), then published without clobbering. The source is
// not touched. Returns the published file's identity ({ dev, ino }), so a
// caller can tell it from a file a writer put at that name later.
async function copyVerified(from, to, sha256 = null) {
  const part = path.join(path.dirname(to), `.${clampName(path.basename(to), 180)}.${rand()}.part`);
  try {
    const h = crypto.createHash('sha256');
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(part, { flags: 'wx' });
      const src = fs.createReadStream(from);
      src.on('error', (e) => { out.destroy(); reject(e); });
      out.on('error', reject);
      src.on('data', (c) => h.update(c));
      out.on('finish', resolve);
      src.pipe(out);
    });
    let published = null;
    const fd = fs.openSync(part, 'r');
    try {
      fs.fsyncSync(fd);
      const st = fs.fstatSync(fd);
      published = { dev: st.dev, ino: st.ino };
    } finally { fs.closeSync(fd); }
    const digest = h.digest('hex');
    if (sha256 && digest !== sha256) throw new TrashError('The copy does not match the original; nothing changed');
    // Publish without clobbering: a link fails on an existing name. Where
    // the filesystem refuses hard links, an exclusive create stands in; an
    // overwriting rename is never used.
    try {
      fs.linkSync(part, to);
      fs.unlinkSync(part);
    } catch (e) {
      if (e.code === 'EEXIST') throw new TrashError('Target already exists');
      if (e.code !== 'EPERM' && e.code !== 'ENOTSUP' && e.code !== 'EXDEV') throw e;
      published = await streamExclusive(part, to, digest);
      fs.unlinkSync(part);
    }
    fsyncDir(path.dirname(to));
    return published;
  } catch (e) {
    try { fs.unlinkSync(part); } catch {}
    throw e;
  }
}

// Puts a second copy of `from` at the new path `to` and leaves `from` where
// it is: a hard link on the same disk, else a verified copy. Bind mounts make
// a link across folders fail with EXDEV even on one disk. Returns the
// identity of the file now at `to` ({ dev, ino, linked }); for a link that is
// whatever inode the name `from` held at the moment of linking, so a caller
// compares it with the file it hashed.
async function placeCopy(from, to, sha256 = null) {
  let linked = false;
  try {
    fs.linkSync(from, to);
    linked = true;
  } catch (e) {
    if (e.code === 'EEXIST') throw new TrashError('Target already exists');
    if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
  }
  if (linked) {
    // Only this call can have made the name, and nothing has run since the
    // link: lstat sees the linked inode.
    const st = fs.lstatSync(to);
    fsyncDir(path.dirname(to));
    return { dev: st.dev, ino: st.ino, linked: true };
  }
  return { ...(await copyVerified(from, to, sha256)), linked: false };
}

// Undoes a copy this code put at `copy` ({ dev, ino } in `made`) only while
// it is redundant: the name `orig` still holds the very inode (a hard link),
// or still holds the file as it was hashed (`origStat`). Otherwise the copy
// may be the last one of those bytes, so it stays and its place is logged:
// an extra file, never a lost one.
//
// The copy is never unlinked by name: it is taken aside first (only while
// the name still holds `made`), and `orig` is judged after that, so a file a
// writer puts at `copy` between the look and the unlink goes back, and the
// original is checked as late as it can be. A copy that is not redundant is
// put back under its name.
function undoCopy(copy, made, orig, origStat, what) {
  if (!made) return;
  let aside = null;
  try { aside = takeAside(copy, (st) => sameNode(st, made)); } catch {}
  if (!aside) return; // not ours (any more), or already gone
  let now = null;
  try { now = fs.lstatSync(orig); } catch {}
  const redundant = !!now && now.isFile() && (sameNode(now, made) || (!!origStat && sameStat(now, origStat)));
  if (redundant) {
    try { fs.unlinkSync(aside); } catch {}
    try { fsyncDir(path.dirname(copy)); } catch {}
    return;
  }
  const back = putBack(aside, copy);
  const at = back ? copy : aside;
  console.error(`dupes: ${what} changed meanwhile; its earlier copy stays at ${at}`);
  return at;
}

// Linux has no unlink-if-inode and Node has no renameat2, so the last check
// and the change after it are two system calls, and a writer can replace a
// name in between. A name is therefore never removed or replaced blind: it
// is first renamed aside, to a random name in the same folder (atomic, never
// across disks, a name no one else knows), and only what was taken aside is
// judged. If that is not the file the caller checked (`match(stat)`), it goes
// back under its name; the writer's file is never lost. Returns the aside
// path, or null when the name held another file (now back in place).
function takeAside(p, match) {
  const aside = path.join(path.dirname(p), `.${clampName(path.basename(p), 180)}.aside-${rand()}`);
  fs.renameSync(p, aside);
  let st = null;
  try { st = fs.lstatSync(aside); } catch {}
  if (st && st.isFile() && match(st)) return aside;
  putBack(aside, p);
  return null;
}

// Puts a file taken aside back under its name without clobbering: a name
// made again meanwhile wins, and the aside file then stays where it is.
function putBack(aside, p) {
  try {
    fs.linkSync(aside, p);
  } catch (e) {
    console.error(`dupes: ${path.basename(p)} changed again meanwhile; the file that held its name stays at ${aside} (${e.code || e.message})`);
    return false;
  }
  try { fs.unlinkSync(aside); } catch {}
  return true;
}

// Removes `p` only if it is the file `match` accepts. Returns false (and
// changes nothing) when another file has the name.
function removeIfSame(p, match) {
  const aside = takeAside(p, match);
  if (!aside) return false;
  fs.unlinkSync(aside);
  return true;
}

// Puts `stage` under the name `p`, but only while `p` is the file `match`
// accepts. The new name is made with a link, which never clobbers, so a file
// that appears at `p` in the moment between is never overwritten either;
// the name is absent only for that moment. Returns false when `p` held
// another file (put back; `stage` stays for the caller to undo).
function replaceWith(p, match, stage) {
  const aside = takeAside(p, match);
  if (!aside) return false;
  try {
    fs.linkSync(stage, p);
  } catch (e) {
    putBack(aside, p);
    throw e;
  }
  try { fs.unlinkSync(stage); } catch {}
  try { fs.unlinkSync(aside); } catch {}
  return true;
}

// Moves `from` to `to`: a hard link and an unlink where possible, else a
// verified copy and an unlink. The source goes last, so a failure at any
// step leaves it in place. `expect` is the source's stat from before it was
// hashed: a file a writer put at that name since then is never removed.
// `keep` ({ abs, stat, still? }) is the copy that stays: it must still be
// that file at the last look, so a move never takes what became the last
// copy. `keep.still()` (synchronous, throws to refuse) rechecks the caller's
// rules on its records right before that look.
async function moveFile(from, to, sha256 = null, expect = null, keep = null) {
  if (taken(to)) throw new TrashError('Target already exists');
  const before = fs.lstatSync(from);
  const changed = () => new TrashError('The file changed while it was being moved; nothing changed, scan again');
  if (!before.isFile() || (expect && !sameStat(before, expect))) throw changed();
  // A hard link never replaces an existing name (EEXIST), unlike rename,
  // so a file or symlink that appears at `to` meanwhile is never clobbered.
  let linked = false;
  try {
    fs.linkSync(from, to);
    linked = true;
  } catch (e) {
    if (e.code === 'EEXIST') throw new TrashError('Target already exists');
    if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
  }
  // The file now at `to` must be the one this move put there: the source's
  // inode for a link, the published copy's inode for a copy.
  if (linked) {
    // The link is made by name: a writer can swap the source between the
    // look above and the link, and the new name then holds the substitute.
    // It must be the very file that was looked at; otherwise only the name
    // this call made is undone (while the source name still holds that
    // inode), so the substitute never stays at the target.
    let st = null;
    try { st = fs.lstatSync(to); } catch {}
    if (!st || !st.isFile() || !sameStat(st, before)) {
      const err = changed();
      const kept = st ? undoCopy(to, { dev: st.dev, ino: st.ino }, from, null, path.basename(from)) : null;
      if (kept) err.keptCopy = kept;
      throw err;
    }
  }
  const placed = linked ? { dev: before.dev, ino: before.ino } : await copyVerified(from, to, sha256);
  // Its new name is durable before the old one goes. The sync is slow disk
  // I/O, so it comes before the last look, never between it and the unlink.
  fsyncDir(path.dirname(to));
  // The last look before the source goes: still the file that was hashed
  // (a cross-disk copy can take minutes), and on the same disk the new name
  // still points at it. Otherwise the copy is undone.
  // The caller's rules first (synchronous database reads, nothing slow),
  // then the files, then the change.
  let policy = null;
  if (keep && keep.still) {
    try { keep.still(); } catch (e) { policy = e instanceof TrashError ? e : new TrashError(`The duplicates changed meanwhile (${e.message}); nothing changed, scan again`); }
  }
  let now = null;
  let dest = null;
  try { now = fs.lstatSync(from); } catch {}
  try { dest = fs.lstatSync(to); } catch {}
  const destOk = !!dest && dest.isFile() && sameNode(dest, placed);
  let keepOk = true;
  if (keep) {
    let k = null;
    try { k = fs.lstatSync(keep.abs); } catch {}
    keepOk = !!k && k.isFile() && sameStat(k, keep.stat);
  }
  const refuse = (err) => {
    // Only the name this move made is ever removed again, and only while the
    // source still holds the same bytes. A hard link whose source name now
    // holds another file is the last name of the original, and a verified
    // copy of a source that changed or vanished may be the last copy of the
    // hashed bytes: either stays (an extra copy in the trash folder).
    const kept = destOk ? undoCopy(to, placed, from, before, path.basename(from)) : null;
    if (kept) err.keptCopy = kept;
    return err;
  };
  if (policy) throw refuse(policy);
  if (!keepOk) throw refuse(new TrashError('The copy that stays changed while this one was being moved; nothing changed, scan again'));
  if (!now || !sameStat(now, before) || !destOk) {
    throw refuse(changed());
  }
  // Taken aside first, so a file a writer put at the source name after the
  // look above goes back instead of being unlinked.
  if (!removeIfSame(from, (s) => sameStat(s, before))) throw refuse(changed());
  // The move is done: a failed sync of the old folder must not keep the
  // caller from recording it (the trash row, the restore).
  try { fsyncDir(path.dirname(from)); } catch (e) { console.error(`dupes: moved ${path.basename(from)}, but its old folder could not be synced (${e.code || e.message})`); }
}

// True when the name exists in any form, a dangling symlink included
// (existsSync follows links and reports those as free).
function taken(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

class DupeTrash {
  // holdMs: a number, or a function returning one (the retention setting);
  // 0 means manual cleanup only, nothing is purged automatically.
  // onRemoved(trashId, row, info): lets the caller record 3.0.4 metadata.
  constructor({ store, trashDir, rootOf, now = Date.now, holdMs = HOLD_MS, onRemoved = null, mergeOf = null, keepOf = null, journal = null }) {
    this.store = store;
    this.dir = trashDir;
    this.rootOf = rootOf;
    this.now = now;
    this.holdFn = typeof holdMs === 'function' ? holdMs : () => holdMs;
    this.onRemoved = onRemoved;
    // mergeOf(trashId) -> { keep_root, keep_rel } for a merged copy, else null.
    this.mergeOf = mergeOf;
    // keepOf(trashId) -> { keep_root, keep_rel, keep_sha256 } of the copy kept
    // in its place, else null (entries from before 3.0.4 have none).
    this.keepOf = keepOf;
    // journal: { begin(payload, by, op) -> id, end(id, ok, error),
    // note(id, result), tx(fn) } for local moves and merges. It (and
    // onRemoved) is optional only for the legacy exact-copy trash without
    // dupes.db: the service that offers merges and near-duplicate removals
    // exists only when dupes.db opened, and server.js then always wires
    // both. When they are present, a failure to write load-bearing metadata
    // (record()) or to journal a merge refuses the operation; it is never
    // silently dropped.
    this.journal = journal;
    this.busy = false;
  }

  get holdMs() {
    const v = Number(this.holdFn());
    return Number.isFinite(v) && v >= 0 ? v : HOLD_MS;
  }

  plan(members) {
    return planGroup(members, this.rootOf);
  }

  // Removes one copy. Returns the trash entry id.
  // plannedKeep: the copy the caller's plan keeps. When given it must still
  // be in the group; there is no stand-in, so a plan made for other copies
  // never moves this one. expectSha: the group the caller planned for; a row
  // that was rehashed to other bytes since is refused.
  async remove(fileId, { by = null, plannedKeep = null, reason = null, expectSha = null } = {}) {
    const row = this.store.dupeFile(fileId);
    if (!row || !row.sha256) throw new TrashError('No such file in a duplicate group');
    const stale = () => new TrashError('The duplicates changed since the plan was made; check them again');
    if (expectSha != null && row.sha256 !== expectSha) throw stale();
    const members = this.store.dupeMembers(row.sha256);
    const member = members.find((m) => m.id === row.id);
    if (!member) throw new TrashError('No such file in a duplicate group');
    checkRemoval(member, members, this.rootOf);
    // A copy that stays must still be there with the same bytes.
    const others = members.filter((m) => m.id !== row.id);
    const keeper = plannedKeep != null ? others.find((m) => m.id === plannedKeep) : others[0];
    if (!keeper) throw stale();
    const keepRow = this.store.dupeFile(keeper.id);
    if (!keepRow || keepRow.sha256 !== row.sha256) throw new TrashError('The copy that stays is gone');
    if (!generatedOf(row, this.rootOf) && generatedOf(keepRow, this.rootOf)) {
      throw new TrashError('Kept: the copy that stays is a generated file, not an original');
    }
    const kept = realFileOf(keepRow);
    const doomed = realFileOf(row);
    if (doomed.stat.size !== row.bytes || kept.stat.size !== keepRow.bytes) throw new TrashError('A file changed since the scan; scan again first');
    const [a, b] = await Promise.all([sha256Of(doomed.abs), sha256Of(kept.abs)]);
    if (a !== row.sha256 || b !== row.sha256) throw new TrashError('The bytes no longer match; scan again first');
    // Hashing awaited: the rows may have changed meanwhile (a rescan, another
    // removal, a relink). Both rows must still be the ones checked, in the
    // same group, and the removal must still be allowed in the group as it
    // is now. This runs again inside the move, right before its last look
    // (a copy to another disk can take minutes).
    const still = () => {
      const row2 = this.store.dupeFile(row.id);
      const keep2 = this.store.dupeFile(keepRow.id);
      if (!sameRow(row2, row) || !sameRow(keep2, keepRow)) throw stale();
      const members2 = this.store.dupeMembers(row.sha256);
      const member2 = members2.find((m) => m.id === row.id);
      if (!member2 || !members2.some((m) => m.id === keepRow.id)) throw stale();
      checkRemoval(member2, members2, this.rootOf);
    };
    still();
    return this.moveToTrash(row, doomed, { by, keepRow, reason, kept: { ...kept, still } });
  }

  // Removes one copy of a picture or video whose bytes differ from the copy
  // that stays (a near duplicate the owner chose). Same safety as remove():
  // only Grabbit's own folders, never a copy linked to a library item, and
  // both files are read again and must still have the bytes the scan saw.
  // expectSha and expectKeepSha: the contents the caller chose between; a row
  // that has got other contents since then, in the same place, is refused.
  async removeSimilar(fileId, keepId, { by = null, reason = null, expectSha = null, expectKeepSha = null } = {}) {
    const row = this.store.dupeFile(fileId);
    const keepRow = this.store.dupeFile(keepId);
    if (!row || !row.sha256) throw new TrashError('That copy is no longer there; scan again');
    if (!keepRow || !keepRow.sha256) throw new TrashError('The copy that stays is gone; scan again');
    if (row.id === keepRow.id) throw new TrashError('Choose another copy to keep');
    if ((expectSha != null && row.sha256 !== expectSha) || (expectKeepSha != null && keepRow.sha256 !== expectKeepSha)) {
      throw new TrashError('The copies changed since you chose; check them again');
    }
    const r = this.rootOf(row.root);
    if (!r || r.owner !== 'grabbit') throw new TrashError(r && r.app ? `${r.app} owns this file` : 'Unknown folder');
    if (row.link === 'filename' && row.item_id != null) throw new TrashError('Kept: a library item uses this file');
    // A copy waiting in an import folder may still be moved, rejected or
    // deleted by its app, so it cannot be the copy that stays.
    const kr = this.rootOf(keepRow.root);
    if (!kr) throw new TrashError('The copy that stays is in an unknown folder');
    if (isImport(kr)) throw new TrashError(`The copy that stays is only waiting in ${kr.app || 'an app'}'s import folder; keep another copy`);
    const doomed = realFileOf(row);
    const kept = realFileOf(keepRow);
    if (doomed.stat.size !== row.bytes || kept.stat.size !== keepRow.bytes) throw new TrashError('A file changed since the scan; scan again first');
    const [a, b] = await Promise.all([sha256Of(doomed.abs), sha256Of(kept.abs)]);
    if (a !== row.sha256 || b !== keepRow.sha256) throw new TrashError('The bytes no longer match; scan again first');
    // The same rules on the rows as they are after hashing, and again inside
    // the move right before its last look.
    const still = () => {
      const row2 = this.store.dupeFile(row.id);
      const keep2 = this.store.dupeFile(keepRow.id);
      if (!sameRow(row2, row) || !sameRow(keep2, keepRow)) throw new TrashError('The copies changed since you chose; check them again');
      if (row2.link === 'filename' && row2.item_id != null) throw new TrashError('Kept: a library item uses this file');
      const r2 = this.rootOf(row2.root);
      if (!r2 || r2.owner !== 'grabbit') throw new TrashError('Unknown folder');
      const kr2 = this.rootOf(keep2.root);
      if (!kr2 || isImport(kr2)) throw new TrashError('The copy that stays is only waiting in an import folder; keep another copy');
    };
    still();
    return this.moveToTrash(row, doomed, { by, keepRow, reason, kept: { ...kept, still } });
  }

  // Records a name whose inode changed but whose bytes are known (the
  // verified sha256): the row keeps its hash and its library link, instead
  // of dropping out of its group until the next hash pass.
  seenSame(row, rel, abs) {
    try {
      const seen = this.store.fileSeen(row.root, rel, fs.statSync(abs), this.now());
      if (seen && seen.hash && seen.row && row.sha256 && this.store.fileHashed) {
        this.store.fileHashed(seen.row.id, { sha256: row.sha256, link: row.link || 'none', itemId: row.item_id ?? null }, this.now());
      }
    } catch {}
  }

  ensureTrashDir() {
    // A trash folder made here is a new entry in its parent: that entry is
    // durable before any move can unlink a source into it. Until that sync
    // has succeeded once, every removal retries it (a first attempt that
    // failed left the folder in place, unsynced), up to the highest folder
    // that was made.
    const dir = path.resolve(this.dir);
    const made = fs.mkdirSync(dir, { recursive: true });
    if (made) {
      const top = path.resolve(made);
      if (!this.syncTop || top.length < this.syncTop.length) this.syncTop = top;
      this.dirDurable = false;
    }
    if (!this.dirDurable) {
      const top = this.syncTop || dir;
      for (let d = dir; ; d = path.dirname(d)) {
        fsyncDir(path.dirname(d));
        if (d === top || d === path.dirname(d)) break;
      }
      this.dirDurable = true;
      this.syncTop = null;
    }
  }

  // The name alone, with no filesystem change: a merge journals it (and its
  // staging name) before the first change it makes.
  newTrashName(row) {
    return `${this.now()}-${row.id}-${rand()}-${clampName(path.basename(row.rel), 150)}`;
  }

  trashNameFor(row) {
    this.ensureTrashDir();
    return this.newTrashName(row);
  }

  record(row, trashName, { by, keepRow, reason }) {
    const id = this.store.trashAdd({ file_id: row.id, root: row.root, rel: row.rel, sha256: row.sha256, bytes: row.bytes, trash_name: trashName, by }, this.now());
    if (this.onRemoved) {
      // The metadata is load-bearing when restore or the permanent-delete
      // guard reads it back: a merged copy is recognised only by
      // reason 'merged', and a near duplicate only by a kept sha256 that
      // differs from the held one. Losing either would silently change what
      // restore and purge do, so that failure refuses the operation. For an
      // exact copy the trash row alone is enough, so a metadata failure is
      // logged and the entry stands.
      const loadBearing = reason === 'merged'
        || !!(keepRow && keepRow.sha256 && row.sha256 && keepRow.sha256 !== row.sha256);
      try {
        this.onRemoved(id, row, { keep: keepRow, reason });
      } catch (e) {
        if (!loadBearing) {
          console.error(`dupes: trash metadata for ${row.rel} could not be recorded (${e.message}); the trash entry itself stands`);
          return id;
        }
        // No entry without its metadata: close the row just written. Inside
        // the journal transaction this rolls back with everything else;
        // without one, the closed row can neither be restored nor purged,
        // and the journal (when present) is what lists the held copy.
        try { this.store.trashPurged(id, this.now()); } catch {}
        throw e;
      }
    }
    return id;
  }

  // The move is journaled before it starts and closed once the trash row is
  // written: a crash in between, or a copy left behind by a refused move,
  // stays listed as an unfinished operation that names both places, instead
  // of a file in the trash folder that nothing lists.
  async moveToTrash(row, doomed, { by, keepRow, reason, kept = null }) {
    const trashName = this.trashNameFor(row);
    const j = this.journal ? this.journal.begin({ from: row.rel, root: row.root, trashName }, by, 'trash') : null;
    try {
      await moveFile(doomed.abs, path.join(this.dir, trashName), row.sha256, doomed.stat, kept);
    } catch (e) {
      if (j != null) {
        try {
          if (e.keptCopy) this.journal.note(j, { keptCopy: e.keptCopy });
          else this.journal.end(j, false, e.message);
        } catch {}
      }
      throw e;
    }
    // The trash row and the journal's close go in one transaction. If
    // recording load-bearing metadata fails there, both roll back and the
    // journal stays pending: the copy is in the trash folder under
    // trashName, listed as an unfinished operation to move back by hand,
    // with no trash row that could be restored or purged without its
    // metadata.
    const write = () => {
      const tid = this.record(row, trashName, { by, keepRow, reason });
      if (j != null) this.journal.end(j, true);
      return tid;
    };
    const id = j != null && this.journal.tx ? this.journal.tx(write) : write();
    this.store.fileGoneNow(row.id, this.now());
    return id;
  }

  // Merge references inside Grabbit's own folders: two identical files become
  // one stored file with two names (a hard link), so every library entry that
  // uses either name keeps working. The extra copy's original goes to the
  // trash (restorable); the space comes back when the trash is emptied.
  //
  // The merge is journaled as its own operation before its first change,
  // naming the live name, the kept copy, the held copy's trash name and the
  // staging name, and closed only after the swap: a crash at any step, or a
  // copy a refused merge had to leave behind, stays listed as an unfinished
  // operation instead of an orphan file nothing lists. The trash row and its
  // metadata are written (in the journal transaction, when there is one)
  // before the swap, so a metadata failure aborts the merge with the live
  // name untouched.
  async mergeLocal(dropId, keepId, { by = null } = {}) {
    const row = this.store.dupeFile(dropId);
    const keepRow = this.store.dupeFile(keepId);
    if (!row || !keepRow || !row.sha256 || row.sha256 !== keepRow.sha256) throw new TrashError('These copies are not identical any more; scan again');
    for (const x of [row, keepRow]) {
      const r = this.rootOf(x.root);
      if (!r || r.owner !== 'grabbit') throw new TrashError(r && r.app ? `${r.app} owns ${path.basename(x.rel)}` : 'Unknown folder');
    }
    const doomed = realFileOf(row);
    const kept = realFileOf(keepRow);
    if (doomed.stat.dev !== kept.stat.dev) throw new TrashError('The copies are on different disks, so they cannot share one file');
    if (doomed.stat.ino === kept.stat.ino) throw new TrashError('Already stored once');
    const [a, b] = await Promise.all([sha256Of(doomed.abs), sha256Of(kept.abs)]);
    if (a !== row.sha256 || b !== row.sha256) throw new TrashError('The bytes no longer match; scan again first');
    // The live name is never missing: a link to the kept file waits beside
    // it, the trash gets its own copy of the original (the original stays),
    // and one rename swaps the name over to the kept file. Both names are
    // chosen first, so the journal can name them before either exists.
    const tmp = path.join(path.dirname(doomed.abs), `.${clampName(path.basename(doomed.abs), 180)}.merge-${rand()}`);
    const trashName = this.newTrashName(row);
    const held = path.join(this.dir, trashName);
    const j = this.journal ? this.journal.begin({
      from: row.rel, root: row.root, trashName, keep_root: keepRow.root, keep_rel: keepRow.rel, tmp,
    }, by, 'merge-local') : null;
    let tmpMade = false;
    let heldId = null;
    let placeTried = false;
    // Undoes the staging and reports what had to stay. The merge temp is a
    // link to the kept file and can go while it still is that link; the held
    // copy goes only while the live name still holds the same bytes
    // (undoCopy), since otherwise it may be their last copy. A held name
    // whose placing failed part way (its identity never came back) is never
    // removed blind either. Whatever stays is returned, so the journal can
    // list it instead of closing over it.
    const undo = () => {
      let left = null;
      if (tmpMade) {
        let removed = false;
        let gone = false;
        try { removed = removeIfSame(tmp, (st) => sameNode(st, kept.stat)); } catch (e) { gone = e.code === 'ENOENT'; }
        // Not removed and not simply gone: the staging name, or the aside
        // name it was taken to, is still there to be compared by hand.
        if (!removed && !gone) left = tmp;
      }
      if (heldId) {
        const at = undoCopy(held, heldId, doomed.abs, doomed.stat, row.rel);
        if (at) left = at;
      } else if (placeTried) {
        let st = null;
        try { st = fs.lstatSync(held); } catch {}
        if (st) left = held;
      }
      return left;
    };
    // A handled failure: undo, close the trash row if one was recorded, and
    // close the journal only when nothing was left behind. A copy that had
    // to stay keeps the operation pending, noted with its place.
    const fail = (err, id = null) => {
      const left = undo();
      if (id != null) {
        try { this.store.trashPurged(id, this.now()); } catch {}
      }
      if (j != null) {
        try {
          if (left) this.journal.note(j, { keptCopy: left });
          else this.journal.end(j, false, err.message);
        } catch (e) {
          console.error(`dupes: merge of ${row.rel} failed and its journal could not be closed (${e.message}); it stays listed as unfinished`);
        }
      }
      return err;
    };
    try {
      this.ensureTrashDir();
    } catch (e) {
      throw fail(e);
    }
    try {
      fs.linkSync(kept.abs, tmp);
      tmpMade = true;
    } catch (e) {
      throw fail(new TrashError(`The files could not share one copy (${e.code || e.message}); nothing changed`));
    }
    // The link is made by name: it must be the very file that was hashed,
    // not one a writer put in the keeper's place meanwhile.
    let staged = null;
    try { staged = fs.lstatSync(tmp); } catch {}
    if (!staged || !staged.isFile() || !sameStat(staged, kept.stat)) {
      // Take the staging name away only while it still holds that file; if
      // another file has the name now, undo() leaves it and the journal
      // lists it.
      if (staged) {
        try { removeIfSame(tmp, (st) => sameNode(st, staged)); } catch {}
      }
      throw fail(new TrashError('The copy that stays changed while it was being merged; nothing changed, scan again'));
    }
    placeTried = true;
    try {
      heldId = await placeCopy(doomed.abs, held, row.sha256);
    } catch (e) {
      throw fail(e instanceof TrashError ? e : new TrashError(`The original could not be kept in the trash (${e.code || e.message}); nothing changed`));
    }
    // The live drop, the staged link and the held copy must all still be
    // the files this merge hashed and made. Copying to another disk and the
    // database write both take time, so this runs again right before the
    // rename, with nothing slow in between.
    const intact = () => {
      let now = null;
      let st = null;
      let h = null;
      try { now = fs.lstatSync(doomed.abs); } catch {}
      try { st = fs.lstatSync(tmp); } catch {}
      try { h = fs.lstatSync(held); } catch {}
      return !!now && now.isFile() && sameStat(now, doomed.stat)
        && !!st && st.isFile() && sameStat(st, kept.stat)
        && !!h && h.isFile() && sameNode(h, heldId) && (!heldId.linked || sameNode(h, doomed.stat));
    };
    const changed = () => new TrashError('The file changed while it was being merged; nothing changed, scan again');
    if (!intact()) throw fail(changed());
    // Recorded before the swap, in the journal transaction when there is
    // one: a metadata failure rolls the trash row back and aborts here,
    // with the live name still holding its original file.
    let id;
    try {
      const write = () => this.record(row, trashName, { by, keepRow, reason: 'merged' });
      id = j != null && this.journal.tx ? this.journal.tx(write) : write();
    } catch (e) {
      throw fail(e);
    }
    // The record is written: the last look comes right before the rename.
    if (!intact()) throw fail(changed(), id);
    // The swap takes the live name aside first: a file a writer put there
    // after the look above goes back instead of being overwritten.
    let swapped = false;
    try {
      swapped = replaceWith(doomed.abs, (st) => sameStat(st, doomed.stat), tmp);
    } catch (e) {
      throw fail(new TrashError(`The files could not share one copy (${e.code || e.message}); nothing changed`), id);
    }
    if (!swapped) throw fail(changed(), id);
    try { fsyncDir(path.dirname(doomed.abs)); } catch (e) { console.error(`dupes: merged ${row.rel}, but its folder could not be synced (${e.code || e.message})`); }
    this.seenSame(row, row.rel, doomed.abs);
    // Closed only now that the swap has happened. If closing fails, the
    // merge still stands and its id is still the answer: the pending
    // journal row is the truth the owner checks, not a reason to report a
    // merge that happened as refused.
    if (j != null) {
      try {
        this.journal.end(j, true);
      } catch (e) {
        console.error(`dupes: merged ${row.rel}, but its journal could not be closed (${e.message}); it stays listed as unfinished`);
      }
    }
    return id;
  }

  // Removes the suggested extra copies of the given groups (all open groups
  // when none are named). One file at a time; a failure skips that copy only.
  // The whole plan is made first; its `fingerprint` (a hash of every group,
  // kept copy and copy to move) comes back from a dry run, and a run given
  // `fingerprint` moves nothing unless the plan is still exactly that one.
  async removeAll({ by = null, dryRun = false, sha256s = null, reason = null, fingerprint = null } = {}) {
    const groups = sha256s
      ? sha256s.map((s) => ({ sha256: s, members: this.store.dupeMembers(s) })).filter((g) => g.members.length > 1)
      : this.store.openDupeGroups();
    const plan = [];
    for (const g of groups) {
      const p = planGroup(g.members, this.rootOf);
      const go = p.members.filter((m) => m.suggested);
      if (!go.length) continue;
      plan.push({ sha256: g.sha256, keepId: p.keepId, rows: go.map((m) => g.members.find((x) => x.id === m.id)) });
    }
    const keys = plan.flatMap((g) => g.rows.map((r) => `${g.sha256}:${g.keepId}:${r.id}:${r.bytes}`)).sort();
    const fp = crypto.createHash('sha256').update(keys.join('\n')).digest('hex');
    if (!dryRun && fingerprint != null && fingerprint !== fp) {
      throw Object.assign(new TrashError('The duplicates changed since you confirmed; check them again'), { stale: true });
    }
    const out = { groups: plan.length, files: 0, bytes: 0, failed: [], fingerprint: fp };
    for (const g of plan) {
      for (const row of g.rows) {
        if (dryRun) {
          out.files++;
          out.bytes += row.bytes;
          continue;
        }
        try {
          await this.remove(row.id, { by, plannedKeep: g.keepId, reason, expectSha: g.sha256 });
          out.files++;
          out.bytes += row.bytes;
        } catch (e) {
          out.failed.push({ id: row.id, rel: row.rel, error: e.message });
        }
      }
    }
    return out;
  }

  held() {
    const hold = this.holdMs;
    return this.store.trashHeld().map((t) => ({ ...t, purgeAt: hold ? t.at + hold : null }));
  }

  // The trashed file of an entry, checked: the stored name must be a plain
  // file name, and its real path must sit directly in the trash folder. A
  // database row can never point this at another path.
  trashedFile(t) {
    const name = String(t.trash_name || '');
    if (!name || name !== path.basename(name) || name === '.' || name === '..' || name.includes('\0')) {
      throw new TrashError('Not a trash entry');
    }
    const abs = path.join(this.dir, name);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    if (!st.isFile()) throw new TrashError('Not a regular file in the trash');
    const realDir = fs.realpathSync(this.dir);
    if (path.dirname(fs.realpathSync(abs)) !== realDir) throw new TrashError('Outside the trash folder');
    return { abs, stat: st };
  }

  // The recorded metadata of a held entry (reason and the copy kept in its
  // place), or null when there is none.
  metaOf(t) {
    return this.keepOf ? this.keepOf(t.id) : null;
  }

  // Deletes one held entry for good. Only a file inside the trash folder,
  // recorded in the trash table, not restored and not purged, can go. A file
  // whose bytes are back in service under its original path is refused: the
  // restore did not get recorded, and deleting it could take a live copy.
  // confirmNear is the owner's explicit confirmation for a near duplicate
  // with no exact copy left; only the boolean true counts.
  async deletePermanently(trashId, { confirmNear = false } = {}) {
    const t = this.store.trashGet(trashId);
    if (!t || t.restored_at || t.purged_at) throw new TrashError('Not in the trash');
    return this.deleteRow(t, { confirmNear: confirmNear === true });
  }

  // Another copy that is known to remain: a file outside import folders
  // (their app may still reject or delete it) that hashes to the held bytes,
  // with its stat taken after the hash. A near duplicate kept in its place
  // has other bytes, so it never counts. Returns { abs, stat } or null.
  async survivorOf(t) {
    if (!t.sha256) return null;
    const cands = [];
    const keep = this.keepOf ? this.keepOf(t.id) : null;
    if (keep && keep.keep_root && keep.keep_rel) cands.push({ root: keep.keep_root, rel: keep.keep_rel });
    if (t.root && t.rel) cands.push({ root: t.root, rel: t.rel });
    let members = [];
    try { members = this.store.dupeMembers(t.sha256) || []; } catch {}
    for (const m of members) cands.push({ root: m.root, rel: m.rel });
    const seen = new Set();
    let tried = 0;
    for (const c of cands) {
      const key = `${c.root}\0${c.rel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const r = this.rootOf(c.root);
      if (!r || isImport(r)) continue;
      // A generated file is no surviving copy for an original: cache
      // cleanup may take it at any time.
      if (!generatedOf(t, this.rootOf) && generatedOf(c, this.rootOf)) continue;
      if (++tried > SURVIVOR_TRIES) break;
      let rf;
      try { rf = realFileOf(c); } catch { continue; }
      let h;
      try { h = await sha256Of(rf.abs); } catch { continue; }
      let after = null;
      try { after = fs.lstatSync(rf.abs); } catch {}
      if (!after || !after.isFile() || !sameStat(after, rf.stat) || h !== t.sha256) continue;
      return { abs: rf.abs, stat: after };
    }
    return null;
  }

  // The held file, authenticated: it must still hash to the bytes that went
  // into the trash. Returns its stat taken after the hash, or null.
  async heldIntact(t, f) {
    try {
      const h = await sha256Of(f.abs);
      const after = fs.lstatSync(f.abs);
      return h === t.sha256 && after.isFile() && sameStat(after, f.stat) ? after : null;
    } catch {
      return null;
    }
  }

  // The named keeper of a near-duplicate entry, verified for a manual
  // permanent delete the owner confirmed: a recorded keeper with other
  // bytes than the held file, in a known folder outside the import folders,
  // not a generated file standing in for an original, a real file (no
  // symlink on the way), still hashing to the recorded keep_sha256 with its
  // stat unchanged after the hash, and another inode than the held file.
  // Anything else refuses and the entry stays. Returns { abs, stat }; the
  // caller looks at the stat once more right before the removal.
  async nearKeeper(t, meta, held) {
    const refuse = (why) => new TrashError(`This was a near duplicate, and the copy kept in its place could not be verified (${why}), so it stays in the trash; restore it if you still need it`);
    if (!meta || !meta.keep_sha256 || meta.keep_sha256 === t.sha256 || !meta.keep_root || !meta.keep_rel) {
      throw refuse('no kept copy was recorded for it');
    }
    const r = this.rootOf(meta.keep_root);
    if (!r) throw refuse('its folder is no longer scanned');
    if (isImport(r)) throw refuse('it is only waiting in an import folder');
    if (!generatedOf(t, this.rootOf) && generatedOf({ root: meta.keep_root, rel: meta.keep_rel }, this.rootOf)) {
      throw refuse('it is a generated file, not an original');
    }
    let rf;
    try {
      rf = realFileOf({ root: meta.keep_root, rel: meta.keep_rel });
    } catch {
      throw refuse('it is missing, or not a regular file in its folder');
    }
    if (held && sameNode(rf.stat, held)) throw refuse('it is the same file as the held copy');
    let h;
    try {
      h = await sha256Of(rf.abs);
    } catch {
      throw refuse('it could not be read');
    }
    let after = null;
    try { after = fs.lstatSync(rf.abs); } catch {}
    if (!after || !after.isFile() || !sameStat(after, rf.stat)) throw refuse('it changed while it was being checked');
    if (h !== meta.keep_sha256) throw refuse('its bytes no longer match the copy that was kept');
    if (held && sameNode(after, held)) throw refuse('it is the same file as the held copy');
    return { abs: rf.abs, stat: after };
  }

  // A held copy goes only while it is still the bytes that were trashed and
  // another verified copy of exactly those bytes remains: the owner's
  // confirmation alone never deletes what may be the last copy. The one
  // exception is a near duplicate the owner confirmed explicitly
  // (confirmNear): then the named keeper, a different file, is verified
  // instead, and the last exact copy goes with the owner's word. `auto`
  // marks the retention purge, which never touches a near entry, not even
  // when an exact copy has turned up since. `still(row)` is asked again
  // after the slow hashing (a purge passes the current retention), so a
  // setting changed meanwhile stops the delete.
  async deleteRow(t, { still = null, auto = false, confirmNear = false } = {}) {
    const meta = this.metaOf(t);
    const near = isLocalNearTrash(t, meta);
    if (auto && near) {
      throw new TrashError('This was a near duplicate: the retention purge never deletes it, only the owner can, after confirming it');
    }
    const f = this.trashedFile(t);
    // Set when the confirmed near path is taken: the recorded keeper it
    // verified must still be the recorded keeper after the hashing.
    let nearConfirmed = false;
    const metaKey = (m) => (m ? [m.keep_root, m.keep_rel, m.keep_sha256, m.reason].join('\0') : '');
    const current = () => {
      const cur = this.store.trashGet(t.id);
      if (!cur || cur.restored_at || cur.purged_at || cur.trash_name !== t.trash_name) throw new TrashError('Not in the trash');
      if (still && !still(cur)) throw new TrashError('No longer due for deletion');
      if (nearConfirmed && metaKey(this.metaOf(t)) !== metaKey(meta)) throw new TrashError('The copy kept in its place changed meanwhile; nothing was deleted, try again');
    };
    // The refusal for a near entry deleted without the owner's explicit
    // near confirmation (emptying the trash never carries one).
    const unconfirmedNear = () => new TrashError('This was a near duplicate: the copy kept in its place has other bytes, so no exact copy remains. It stays in the trash unless the near-duplicate delete is confirmed; restore it if you still need it');
    if (f) {
      if (!t.sha256) throw new TrashError('No hash was recorded for this file, so it stays in the trash; restore it if you still need it');
      const [s, held] = await Promise.all([this.survivorOf(t), this.heldIntact(t, f)]);
      if (!held) throw new TrashError('The trashed file no longer matches what was moved to the trash; nothing was deleted, check the trash folder by hand');
      // An exact copy that remains is enough, as before, near or not. With
      // none, a near entry goes only on the owner's explicit confirmation,
      // with the named keeper verified in its place.
      let stays = s;
      if (!stays) {
        if (!near) throw new TrashError('No other copy of this file could be verified, so it stays in the trash; restore it if you still need it');
        if (confirmNear !== true) throw unconfirmedNear();
        nearConfirmed = true;
        stays = await this.nearKeeper(t, meta, held);
      }
      // The row and the retention may have changed while hashing (a restore,
      // a switch to manual cleanup). Read before the last looks, which are
      // stats only: nothing slow, no write, between them and the removal.
      current();
      if (t.root && t.rel) {
        try {
          const live = fs.statSync(path.resolve(t.root, t.rel));
          if (live.ino === held.ino && live.dev === held.dev) throw new TrashError('This file is in use at its original place');
        } catch (e) {
          if (e instanceof TrashError) throw e;
        }
      }
      let now = null;
      try { now = fs.lstatSync(stays.abs); } catch {}
      if (!now || !sameStat(now, stays.stat)) throw new TrashError('The copy that stays changed meanwhile; nothing was deleted, try again');
      if (!removeIfSame(f.abs, (x) => x.isFile() && sameStat(x, held))) {
        throw new TrashError('The trashed file changed meanwhile; nothing was deleted');
      }
    } else if (near) {
      // The held file is already gone, but a near entry is still only
      // closed on the owner's explicit confirmation, with the keeper
      // verified: emptying the trash leaves it listed and refused.
      if (confirmNear !== true) throw unconfirmedNear();
      nearConfirmed = true;
      const keeper = await this.nearKeeper(t, meta, null);
      current();
      let now = null;
      try { now = fs.lstatSync(keeper.abs); } catch {}
      if (!now || !sameStat(now, keeper.stat)) throw new TrashError('The copy that stays changed meanwhile; nothing was deleted, try again');
    } else {
      current();
    }
    this.store.trashPurged(t.id, this.now());
    return { id: t.id, bytes: f ? f.stat.size : 0 };
  }

  // Empties the whole trash. `expect` ({ files, bytes }) is what the owner
  // confirmed; if the trash changed since, nothing is deleted. Emptying
  // never carries a near confirmation, so a near entry with no exact copy
  // left is refused and counted in `failed`, never deleted here.
  async emptyAll(expect) {
    const held = this.store.trashHeld();
    const bytes = held.reduce((n, t) => n + t.bytes, 0);
    if (!expect || Number(expect.files) !== held.length || Number(expect.bytes) !== bytes) {
      throw new TrashError('The trash changed since you opened it; check it again');
    }
    const out = { files: 0, bytes: 0, failed: [] };
    for (const t of held) {
      try {
        const r = await this.deletePermanently(t.id);
        out.files++;
        out.bytes += r.bytes;
      } catch (e) {
        out.failed.push({ id: t.id, error: e.message });
      }
    }
    return out;
  }

  async restore(trashId) {
    const t = this.store.trashGet(trashId);
    if (!t || t.restored_at || t.purged_at) throw new TrashError('Not in the trash');
    const r = this.rootOf(t.root);
    if (!r) throw new TrashError('Its folder is no longer scanned');
    const root = path.resolve(t.root);
    const abs = path.resolve(root, t.rel);
    if (!abs.startsWith(root + path.sep)) throw new TrashError('Path outside its folder');
    const f0 = this.trashedFile(t);
    if (!f0) throw new TrashError('The trashed file is missing');
    const from = f0.abs;
    // The held file must still be the bytes that went into the trash: a
    // same-disk restore publishes it by a hard link, which reads nothing, so
    // the hash is checked here. Its stat after the hash is the identity every
    // later look compares with.
    let held = null;
    try {
      const h = t.sha256 ? await sha256Of(from) : null;
      const after = fs.lstatSync(from);
      if (h && h === t.sha256 && after.isFile() && sameStat(after, f0.stat)) held = after;
    } catch {}
    if (!held) throw new TrashError('The trashed file no longer matches what was moved to the trash; nothing changed, check the trash folder by hand');
    const f = { abs: from, stat: held };
    // Every check comes before the first change: the folder must be inside
    // the root without a symlink on the way. A missing folder is checked at
    // its nearest existing parent, so no folder is made through a symlink.
    const realRoot = fs.realpathSync(root);
    const inside = (dir) => {
      try { return fs.realpathSync(dir) === path.join(realRoot, path.relative(root, dir)); } catch { return false; }
    };
    let probe = path.dirname(abs);
    while (probe !== root && !taken(probe)) probe = path.dirname(probe);
    if (!inside(probe)) throw new TrashError('Path runs through a symlink');
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (!inside(path.dirname(abs))) throw new TrashError('Path runs through a symlink');
    // Each folder made here is a new entry in its parent: sync those too.
    // Every restore syncs the whole chain below the root, not only what this
    // call made, so a retry after a failed sync still makes it durable.
    for (let d = path.dirname(abs); d !== root && d.startsWith(root + path.sep); d = path.dirname(d)) fsyncDir(path.dirname(d));
    // A merged copy: its name now points at the kept file (a hard link). The
    // original replaces that link in one rename, so the name never goes
    // missing; it is staged beside it first (the trash may be on another disk).
    const meta = this.mergeOf ? this.mergeOf(t.id) : null;
    let replaceLink = false;
    let live = null;
    if (meta && meta.keep_root && meta.keep_rel) {
      try {
        live = fs.lstatSync(abs);
        const keep = fs.statSync(path.resolve(meta.keep_root, meta.keep_rel));
        replaceLink = live.isFile() && sameNode(live, keep);
      } catch {}
    }
    let target = abs;
    if (replaceLink) {
      // The trash keeps its copy until the original is back under its name:
      // a crash at any step leaves at worst one extra copy, never none.
      const stage = path.join(path.dirname(abs), `.${clampName(path.basename(abs), 180)}.restore-${rand()}`);
      const staged = await placeCopy(from, stage, t.sha256);
      // The stage is removed again only while it is the file placed here;
      // the trash still holds the original in every failure below.
      const dropStage = () => { try { if (sameNode(fs.lstatSync(stage), staged)) fs.unlinkSync(stage); } catch {} };
      // The staging may have taken a while: a file written to that name
      // meanwhile is newer than the link we checked and must not be replaced,
      // and the stage itself must still be the copy of the held original
      // (for a link: the held inode itself). Nothing slow follows this look.
      let now = null;
      let st = null;
      try { now = fs.lstatSync(abs); } catch {}
      try { st = fs.lstatSync(stage); } catch {}
      const stageOk = !!st && st.isFile() && sameNode(st, staged) && (!staged.linked || sameStat(st, f.stat));
      if (!now || !sameNode(now, live) || !stageOk) {
        dropStage();
        throw new TrashError('The file in its place changed while restoring; the trash still holds the original, try again');
      }
      // The link in its place is taken aside first, so a file written there
      // after the look above goes back instead of being overwritten.
      let swapped = false;
      try {
        swapped = replaceWith(abs, (s) => sameNode(s, live), stage);
      } catch (e) {
        dropStage();
        throw new TrashError(`The original could not be put back (${e.code || e.message}); the trash still holds it`);
      }
      if (!swapped) {
        dropStage();
        throw new TrashError('The file in its place changed while restoring; the trash still holds the original, try again');
      }
      // The name is durable before the held copy goes.
      fsyncDir(path.dirname(abs));
      // Recorded before the held copy goes, so a crash in between leaves an
      // extra copy in the trash folder rather than an active row with none.
      this.store.trashRestored(t.id, this.now());
      // The sync and the database write took time: the held copy goes only
      // while the name shows the restored file and the held name is still
      // the original. Otherwise it stays, as an extra copy.
      let pub = null;
      let hold = null;
      try { pub = fs.lstatSync(abs); } catch {}
      try { hold = fs.lstatSync(from); } catch {}
      if (!pub || !pub.isFile() || !sameNode(pub, staged) || !hold || !hold.isFile() || !sameNode(hold, f.stat)) {
        console.error(`dupes: restored trash entry ${t.id}, but its place changed meanwhile; the trash copy stays at ${from}`);
      } else {
        try {
          fs.unlinkSync(from);
        } catch (e) {
          console.error(`dupes: restored trash entry ${t.id}, but its trash copy stayed (${e.code || e.message})`);
        }
      }
    } else {
      // A newer file in its place is never overwritten: the copy comes back
      // beside it as "name (restored).ext", "name (restored 2).ext", ...
      // The name stays within 255 bytes with the suffix added.
      for (let n = 1; taken(target); n++) {
        if (n > 50) throw new TrashError('Too many files with that name are back in its place');
        let ext = path.extname(abs);
        if (Buffer.byteLength(ext) > 32) ext = '';
        const suffix = ` (restored${n > 1 ? ` ${n}` : ''})${ext}`;
        const base = ext ? path.basename(abs, ext) : path.basename(abs);
        target = path.join(path.dirname(abs), `${clampName(base, 255 - Buffer.byteLength(suffix))}${suffix}`);
      }
      await moveFile(from, target, t.sha256, f.stat);
    }
    const restoredRel = path.relative(root, target);
    if (!replaceLink) this.store.trashRestored(t.id, this.now());
    try { this.store.fileSeen(t.root, restoredRel, fs.statSync(target), this.now()); } catch {}
    return { ...t, restoredRel, renamed: target !== abs };
  }

  // Deletes trashed files past the hold time. Returns how many.
  async purge() {
    const hold = this.holdMs;
    if (!hold) return 0; // manual cleanup only
    let n = 0;
    // Retention is read again for every row, after its hashing: switching to
    // manual cleanup, or a longer hold, stops a purge that is under way.
    const still = (cur) => {
      const h = this.holdMs;
      return h > 0 && cur.at < this.now() - h;
    };
    for (const t of this.store.trashDue(this.now() - hold)) {
      if (!still(t)) continue;
      try {
        // A near entry is never purged by the retention clock, not even
        // when an exact copy has turned up since: only the owner deletes
        // it, after confirming it. Skipped before any hashing, so a due
        // near entry is not re-read every hour either.
        if (isLocalNearTrash(t, this.metaOf(t))) continue;
        await this.deleteRow(t, { still, auto: true });
        n++;
      } catch {
        // Left for the owner to look at.
      }
    }
    return n;
  }
}

module.exports = { DupeTrash, TrashError, planGroup, checkRemoval, credibleLinked, HOLD_MS, realFileOf, sha256Of, placeCopy, moveFile, fsyncDir, removeIfSame, replaceWith, isLocalNearTrash };
