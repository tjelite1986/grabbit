'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planGroup, checkRemoval, credibleLinked, DupeTrash, HOLD_MS } = require('../dupe-trash');

const ROOTS = {
  '/g': { owner: 'grabbit' },
  '/g18': { owner: 'grabbit', adult: true },
  '/adapp': { owner: 'app', app: 'Adshortis', adult: true },
  '/tik': { owner: 'app', app: 'TikShortis' },
  '/egram-import': { owner: 'app', app: 'egram', importFor: '/egram-lib' },
  '/egram-lib': { owner: 'app', app: 'egram' },
};
const rootOf = (p) => ROOTS[p] || null;
const m = (id, root, extra = {}) => ({ id, root, rel: `f${id}.mp4`, mtime_ms: 1000 + id, link: 'none', item_id: null, ...extra });
const byId = (plan) => Object.fromEntries(plan.members.map((x) => [x.id, x]));

test('an import copy may go only when its app library has the bytes', () => {
  const spent = byId(planGroup([m(1, '/egram-import'), m(2, '/egram-lib')], rootOf));
  assert.equal(spent[1].suggested, true);
  assert.equal(spent[2].keep, true);
  const waiting = byId(planGroup([m(1, '/egram-import'), m(2, '/g')], rootOf));
  assert.equal(waiting[1].removable, false);
  assert.match(waiting[1].why, /has not imported it yet/);
  assert.equal(waiting[2].removable, false, 'the Grabbit copy is the last one anyone may remove');
});

test('a linked copy is kept before an older unlinked one, and the only linked copy of an item never goes', () => {
  const p = byId(planGroup([m(1, '/g'), m(2, '/g', { link: 'filename', item_id: 7 })], rootOf));
  assert.equal(p[2].keep, true);
  assert.equal(p[1].suggested, true);
  // With an app copy kept, the Grabbit copy linked to an item still stays.
  const q = byId(planGroup([m(1, '/tik'), m(2, '/g', { link: 'filename', item_id: 7 }), m(3, '/g')], rootOf));
  assert.equal(q[1].keep, true);
  assert.equal(q[2].removable, false);
  assert.match(q[2].why, /only copy linked/);
  assert.equal(q[3].suggested, true);
});

test('a non-credible link does not win the keep choice, and does not release the real copy', () => {
  // The real file was renamed; a same-named copy in the 18+ library
  // carries a general item's link from before links were judged. It is
  // older, and still the renamed copy is the keeper, not suggested.
  const renamed = m(1, '/g', { rel: 'renamed.mp4', mtime_ms: 5000 });
  const wrong = m(2, '/g18', { rel: 'clip.mp4', mtime_ms: 1000, link: 'filename', item_id: 7, item_audience: 'general' });
  assert.equal(credibleLinked(wrong, rootOf), false);
  const p = byId(planGroup([renamed, wrong], rootOf));
  assert.equal(p[1].keep, true);
  assert.equal(p[1].suggested, false);
  assert.equal(p[2].suggested, false, 'its own link still protects itself');
  assert.throws(() => checkRemoval(wrong, [renamed, wrong], rootOf), /only copy linked/);
  // Both carry the item name: the wrong link does not release the real
  // copy, while the real (credible) link releases the wrong one by hand.
  const real = m(1, '/g', { rel: 'clip.mp4', mtime_ms: 5000, link: 'filename', item_id: 7, item_audience: 'general' });
  assert.equal(credibleLinked(real, rootOf), true);
  const q = byId(planGroup([real, wrong], rootOf));
  assert.equal(q[1].keep, true);
  assert.equal(q[1].suggested, false);
  assert.throws(() => checkRemoval(real, [real, wrong], rootOf), /only copy linked/);
  checkRemoval(wrong, [real, wrong], rootOf);
  // A cache copy carrying the link is no surviving linked copy either,
  // and bytes the item hash rules out are not credible anywhere.
  const cache = m(2, '/g', { rel: 'cache/clip.mp4', link: 'filename', item_id: 7, item_audience: 'general' });
  assert.equal(credibleLinked(cache, rootOf), false);
  const plain = m(3, '/g', { rel: 'plain.mp4' });
  assert.throws(() => checkRemoval(real, [real, cache, plain], rootOf), /only copy linked/);
  const hashed = m(1, '/g', { rel: 'clip.mp4', link: 'filename', item_id: 7, sha256: 'a'.repeat(64), item_sha256: 'a'.repeat(64) });
  const otherBytes = m(2, '/g', { rel: 'clip.mp4', link: 'filename', item_id: 7, sha256: 'b'.repeat(64), item_sha256: 'a'.repeat(64) });
  assert.equal(credibleLinked(hashed, rootOf), true);
  assert.equal(credibleLinked(otherBytes, rootOf), false);
  assert.throws(() => checkRemoval(hashed, [hashed, otherBytes], rootOf), /only copy linked/);
  // The wrong copy fixed in an app's 18+ library is no anchor either:
  // the renamed Grabbit copy is kept and is the keeper.
  const appWrong = m(2, '/adapp', { rel: 'clip.mp4', mtime_ms: 1000, link: 'filename', item_id: 7, item_audience: 'general' });
  const a = byId(planGroup([renamed, appWrong], rootOf));
  assert.equal(a[1].keep, true);
  assert.equal(a[1].suggested, false);
  // An adult item in a general folder stays credible.
  const adultItem = m(3, '/g', { rel: 'adult.mp4', link: 'filename', item_id: 8, item_audience: 'adult' });
  assert.equal(credibleLinked(adultItem, rootOf), true);
});

test('a copy is not suggested for the trash when only the other audience would remain', () => {
  // General copy, only an 18+ copy would remain.
  const adultKeep = m(1, '/g18', { rel: 'clip.mp4', mtime_ms: 1000 });
  const general = m(2, '/g', { rel: 'clip.mp4', mtime_ms: 2000, copy_audience: 'general' });
  const p = byId(planGroup([adultKeep, general], rootOf));
  assert.equal(p[1].keep, true);
  assert.equal(p[2].removable, true, 'the owner may still choose it by hand');
  assert.equal(p[2].suggested, false);
  assert.match(p[2].why, /only 18\+ copies would remain/);
  // And the other way: an 18+ copy, only a general copy would remain.
  const generalKeep = m(1, '/g', { rel: 'clip.mp4', mtime_ms: 1000, copy_audience: 'general' });
  const adult = m(2, '/g18', { rel: 'clip.mp4', mtime_ms: 2000 });
  const q = byId(planGroup([generalKeep, adult], rootOf));
  assert.equal(q[1].keep, true);
  assert.equal(q[2].suggested, false);
  assert.match(q[2].why, /only general copies would remain/);
  // With two general copies, one stays and the other may still go.
  const general2 = m(3, '/g', { rel: 'clip-2.mp4', mtime_ms: 3000, copy_audience: 'general' });
  const r = byId(planGroup([adultKeep, general, general2], rootOf));
  assert.equal([r[2].suggested, r[3].suggested].filter(Boolean).length, 1);
  // Unknown is not a mismatch: an unknown copy is still suggested
  // against an 18+ keeper, as before.
  const unknown = m(2, '/g', { rel: 'clip.mp4', mtime_ms: 2000 });
  const u = byId(planGroup([adultKeep, unknown], rootOf));
  assert.equal(u[2].suggested, true);
});

test('purge deletes only trashed files past the hold time, and only while another copy remains', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-lib-'));
  test.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const sha = require('crypto').createHash('sha256').update('x').digest('hex');
  const now = 10 * HOLD_MS;
  const rows = [
    { id: 1, trash_name: 'old', at: now - HOLD_MS - 1, sha256: sha },
    { id: 2, trash_name: 'new', at: now - 1000, sha256: sha },
  ];
  for (const r of rows) fs.writeFileSync(path.join(dir, r.trash_name), 'x');
  fs.writeFileSync(path.join(lib, 'keep.mp4'), 'x');
  const purged = [];
  const store = {
    trashDue: (before) => rows.filter((r) => r.at < before && !purged.includes(r.id)),
    trashGet: (id) => rows.find((r) => r.id === id && !purged.includes(r.id)) || null,
    trashPurged: (id) => (purged.push(id), 1),
    dupeMembers: () => [{ root: lib, rel: 'keep.mp4' }],
  };
  const roots = { [lib]: { owner: 'grabbit' } };
  const t = new DupeTrash({ store, trashDir: dir, rootOf: (p) => roots[p] || null, now: () => now });
  assert.equal(await t.purge(), 1);
  assert.deepEqual(purged, [1]);
  assert.ok(!fs.existsSync(path.join(dir, 'old')));
  assert.ok(fs.existsSync(path.join(dir, 'new')));
});

test('a permanent delete keeps the last copy: no verified survivor, nothing is deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-lib-'));
  test.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const imp = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-imp-'));
  test.after(() => fs.rmSync(imp, { recursive: true, force: true }));
  const crypto = require('crypto');
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  fs.writeFileSync(path.join(dir, 'held'), 'original');
  // The copy that stayed was removed by hand; another indexed copy now has
  // other bytes, and the only exact copy left waits in an import folder.
  fs.writeFileSync(path.join(lib, 'other.mp4'), 'changed');
  fs.writeFileSync(path.join(imp, 'waiting.mp4'), 'original');
  const row = { id: 1, trash_name: 'held', at: 1, sha256: sha('original'), root: lib, rel: 'gone.mp4' };
  const purged = [];
  let members = [{ root: lib, rel: 'kept.mp4' }, { root: lib, rel: 'other.mp4' }, { root: imp, rel: 'waiting.mp4' }];
  const store = {
    trashGet: () => (purged.length ? { ...row, purged_at: 2 } : row),
    trashPurged: (id) => (purged.push(id), 1),
    dupeMembers: () => members,
  };
  const roots = { [lib]: { owner: 'grabbit' }, [imp]: { owner: 'app', app: 'egram', import: true } };
  let keep = { keep_root: lib, keep_rel: 'kept.mp4', keep_sha256: sha('original') };
  const t = new DupeTrash({ store, trashDir: dir, rootOf: (p) => roots[p] || null, keepOf: () => keep });
  await assert.rejects(() => t.deletePermanently(1), /No other copy of this file could be verified/);
  assert.ok(fs.existsSync(path.join(dir, 'held')));
  assert.deepEqual(purged, []);
  // A near duplicate kept in its place never counts, not even with the very
  // bytes it had at the move: it is not a copy of what would be deleted.
  fs.writeFileSync(path.join(lib, 'similar.jpg'), 'similar v2');
  keep = { keep_root: lib, keep_rel: 'similar.jpg', keep_sha256: sha('similar v2') };
  members = [];
  await assert.rejects(() => t.deletePermanently(1), /near duplicate.*no exact copy remains/);
  assert.ok(fs.existsSync(path.join(dir, 'held')));
  // An exact copy anywhere outside an import folder does.
  fs.writeFileSync(path.join(lib, 'exact.mp4'), 'original');
  members = [{ root: lib, rel: 'exact.mp4' }];
  const r = await t.deletePermanently(1);
  assert.equal(r.bytes, 8);
  assert.ok(!fs.existsSync(path.join(dir, 'held')));
  assert.deepEqual(purged, [1]);
});

test('a move across mounts (EXDEV) copies through a .part, then unlinks the source', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-exdev-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = path.join(dir, 'g');
  fs.mkdirSync(g);
  fs.writeFileSync(path.join(g, 'a.mp4'), 'same bytes');
  fs.writeFileSync(path.join(g, 'b.mp4'), 'same bytes');
  const sha = require('crypto').createHash('sha256').update('same bytes').digest('hex');
  const rows = [
    { id: 1, root: g, rel: 'a.mp4', bytes: 10, sha256: sha, mtime_ms: 1, link: 'none', item_id: null },
    { id: 2, root: g, rel: 'b.mp4', bytes: 10, sha256: sha, mtime_ms: 2, link: 'none', item_id: null },
  ];
  const gone = new Set();
  const trash = [];
  const store = {
    dupeFile: (id) => rows.find((r) => r.id === Number(id) && !gone.has(r.id)),
    dupeMembers: () => rows.filter((r) => !gone.has(r.id)),
    trashAdd: (t) => (trash.push(t), trash.length),
    fileGoneNow: (id) => gone.add(id),
  };
  // A move is a hard link plus an unlink; across mounts the link fails with
  // EXDEV (the .part publish inside the trash folder is on one mount).
  const link = fs.linkSync;
  let exdev = 0;
  fs.linkSync = (from, to) => {
    if (!path.basename(from).startsWith('.')) { exdev++; const e = new Error('cross-device'); e.code = 'EXDEV'; throw e; }
    return link(from, to);
  };
  try {
    const t = new DupeTrash({ store, trashDir: path.join(dir, 'trash'), rootOf: () => ({ owner: 'grabbit' }), now: () => 5 });
    await t.remove(2);
  } finally {
    fs.linkSync = link;
  }
  assert.equal(exdev, 1);
  assert.ok(!fs.existsSync(path.join(g, 'b.mp4')));
  const left = fs.readdirSync(path.join(dir, 'trash'));
  assert.deepEqual(left, [trash[0].trash_name], 'no .part left behind');
  assert.equal(fs.readFileSync(path.join(dir, 'trash', left[0]), 'utf8'), 'same bytes');
});

// A tiny store and two identical files in a Grabbit folder, for merge and
// restore paths.
function mergeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-merge-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = path.join(dir, 'g');
  fs.mkdirSync(g);
  fs.writeFileSync(path.join(g, 'a.mp4'), 'same bytes');
  fs.writeFileSync(path.join(g, 'b.mp4'), 'same bytes');
  const sha = require('crypto').createHash('sha256').update('same bytes').digest('hex');
  const rows = [
    { id: 1, root: g, rel: 'a.mp4', bytes: 10, sha256: sha, mtime_ms: 1, link: 'none', item_id: null },
    { id: 2, root: g, rel: 'b.mp4', bytes: 10, sha256: sha, mtime_ms: 2, link: 'none', item_id: null },
  ];
  const trash = [];
  const store = {
    dupeFile: (id) => rows.find((r) => r.id === Number(id)),
    trashAdd: (t) => (trash.push({ ...t, id: trash.length + 1 }), trash.length),
    trashGet: (id) => trash.find((t) => t.id === Number(id)),
    trashPurged: (id) => { trash.find((t) => t.id === id).purged_at = 1; },
    trashRestored: (id) => { trash.find((t) => t.id === id).restored_at = 1; },
    fileSeen: () => {},
    fileGoneNow: () => {},
  };
  const trashDir = path.join(dir, 'trash');
  const t = new DupeTrash({
    store, trashDir, rootOf: () => ({ owner: 'grabbit' }), now: () => 5,
    mergeOf: () => ({ keep_root: g, keep_rel: 'a.mp4' }),
  });
  return { dir, g, trash, trashDir, t };
}

test('merge keeps the live name until the swap, and a failed swap puts the original back', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const link = fs.linkSync;
  const seen = [];
  // The swap takes the live name aside, then links the stage in; that link fails.
  fs.linkSync = (from, to) => {
    if (to === path.join(g, 'b.mp4') && from.includes('.merge-')) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
    if (!from.includes('.aside-')) seen.push(fs.existsSync(path.join(g, 'b.mp4')));
    return link(from, to);
  };
  try {
    await assert.rejects(t.mergeLocal(2, 1), /nothing changed/);
  } finally {
    fs.linkSync = link;
  }
  assert.ok(seen.every(Boolean), 'b.mp4 was there at every step before the swap');
  const before = fs.statSync(path.join(g, 'b.mp4'));
  assert.notEqual(before.ino, fs.statSync(path.join(g, 'a.mp4')).ino, 'b.mp4 is still its own file');
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no merge temp left behind');
  assert.deepEqual(fs.readdirSync(trashDir), [], 'no trash copy left behind');
  assert.equal(trash[0].purged_at, 1, 'the trash row is closed');

  const id = await t.mergeLocal(2, 1);
  assert.equal(fs.statSync(path.join(g, 'b.mp4')).ino, fs.statSync(path.join(g, 'a.mp4')).ino);
  const held = path.join(trashDir, trash[id - 1].trash_name);
  assert.equal(fs.readFileSync(held, 'utf8'), 'same bytes');
  assert.equal(fs.statSync(held).ino, before.ino, 'the trash holds the original file');
});

test('restoring a merged copy keeps the trash copy until the swap succeeded', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const id = await t.mergeLocal(2, 1);
  const held = path.join(trashDir, trash[id - 1].trash_name);
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    if (to === path.join(g, 'b.mp4') && from.includes('.restore-')) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
    return link(from, to);
  };
  try {
    await assert.rejects(t.restore(id), /trash still holds it/);
  } finally {
    fs.linkSync = link;
  }
  assert.ok(fs.existsSync(held), 'the trash copy is still there');
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no restore stage left behind');
  assert.equal(fs.statSync(path.join(g, 'b.mp4')).ino, fs.statSync(path.join(g, 'a.mp4')).ino, 'the link is untouched');

  const r = await t.restore(id);
  assert.equal(r.renamed, false);
  assert.ok(!fs.existsSync(held));
  assert.notEqual(fs.statSync(path.join(g, 'b.mp4')).ino, fs.statSync(path.join(g, 'a.mp4')).ino);
  assert.equal(fs.readFileSync(path.join(g, 'b.mp4'), 'utf8'), 'same bytes');
});

test('a copy across mounts is checked against the sha256 and leaves the source on a mismatch', async () => {
  const { placeCopy } = require('../dupe-trash');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-copy-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, 'payload');
  const link = fs.linkSync;
  fs.linkSync = () => { const e = new Error('cross-device'); e.code = 'EXDEV'; throw e; };
  try {
    await assert.rejects(placeCopy(src, path.join(dir, 'bad.bin'), 'f'.repeat(64)), /does not match/);
    const good = require('crypto').createHash('sha256').update('payload').digest('hex');
    await placeCopy(src, path.join(dir, 'ok.bin'), good);
  } finally {
    fs.linkSync = link;
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['ok.bin', 'src.bin'], 'no .part and no bad copy left');
  assert.equal(fs.readFileSync(path.join(dir, 'ok.bin'), 'utf8'), 'payload');
});

test('a similar copy never goes when the copy that stays is only waiting in an import folder', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-similar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = path.join(dir, 'g');
  const imp = path.join(dir, 'imp');
  fs.mkdirSync(g);
  fs.mkdirSync(imp);
  fs.writeFileSync(path.join(g, 'a.jpg'), 'picture a');
  fs.writeFileSync(path.join(imp, 'b.jpg'), 'picture b');
  const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
  const rows = [
    { id: 1, root: g, rel: 'a.jpg', bytes: 9, sha256: sha('picture a'), mtime_ms: 1, link: 'none', item_id: null },
    { id: 2, root: imp, rel: 'b.jpg', bytes: 9, sha256: sha('picture b'), mtime_ms: 2, link: 'none', item_id: null },
  ];
  const store = { dupeFile: (id) => rows.find((r) => r.id === Number(id)), trashAdd: () => 1, fileGoneNow: () => {} };
  const roots = { [g]: { owner: 'grabbit' }, [imp]: { owner: 'app', app: 'egram', importFor: '/lib' } };
  const trash = new DupeTrash({ store, trashDir: path.join(dir, 'trash'), rootOf: (p) => roots[p] || null, now: () => 5 });
  await assert.rejects(trash.removeSimilar(1, 2), /waiting in egram's import folder/);
  assert.ok(fs.existsSync(path.join(g, 'a.jpg')), 'nothing moved');
});

// Runs `fn` with fs.linkSync wrapped: after a link whose target matches
// `when`, `then()` runs, like a writer that acts while a copy is staged.
async function duringLink(when, then, fn) {
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    const r = link(from, to);
    if (when(to)) then();
    return r;
  };
  try {
    return await fn();
  } finally {
    fs.linkSync = link;
  }
}

// Runs `fn` with console.error silenced (expected "copy stays" logs).
async function quiet(fn) {
  const err = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = err; }
}

// Replaces `file` with a new inode holding `body`, as an atomic writer does.
function replaceFile(file, body) {
  const tmp = `${file}.writer`;
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, file);
}

test('merge stops and changes nothing when the file is replaced while the trash copy is placed', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const b = path.join(g, 'b.mp4');
  const original = fs.statSync(b).ino;
  await quiet(() => duringLink((to) => to.startsWith(trashDir + path.sep), () => replaceFile(b, 'newer bytes'), async () => {
    await assert.rejects(t.mergeLocal(2, 1), /changed while it was being merged/);
  }));
  assert.equal(fs.readFileSync(b, 'utf8'), 'newer bytes', 'the writer\'s file is untouched');
  assert.notEqual(fs.statSync(b).ino, fs.statSync(path.join(g, 'a.mp4')).ino);
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no merge temp left behind');
  // Round 7: the held link is now the last name of the original inode.
  const left = fs.readdirSync(trashDir);
  assert.equal(left.length, 1, 'the last name of the original stays in the trash folder');
  assert.equal(fs.statSync(path.join(trashDir, left[0])).ino, original);
  assert.equal(trash.length, 0, 'no trash row recorded');
});

test('restoring a merge refuses when the live name is replaced while the original is staged', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const id = await t.mergeLocal(2, 1);
  const held = path.join(trashDir, trash[id - 1].trash_name);
  const b = path.join(g, 'b.mp4');
  await duringLink((to) => path.basename(to).includes('.restore-'), () => replaceFile(b, 'written meanwhile'), async () => {
    await assert.rejects(t.restore(id), /changed while restoring/);
  });
  assert.equal(fs.readFileSync(b, 'utf8'), 'written meanwhile', 'the newer file is never overwritten');
  assert.ok(fs.existsSync(held), 'the trash still holds the original');
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no restore stage left behind');
  assert.equal(trash[id - 1].restored_at, undefined, 'the entry is still in the trash');
});

test('a dangling symlink counts as a taken name: moveFile refuses it and restore goes beside it', async () => {
  const { moveFile } = require('../dupe-trash');
  const { g, trash, trashDir, t } = mergeFixture();
  const src = path.join(g, 'src.bin');
  const dangling = path.join(g, 'dangling.bin');
  fs.writeFileSync(src, 'payload');
  fs.symlinkSync(path.join(g, 'nowhere'), dangling);
  await assert.rejects(moveFile(src, dangling), /already exists/);
  assert.equal(fs.readFileSync(src, 'utf8'), 'payload', 'the source stays');
  assert.ok(fs.lstatSync(dangling).isSymbolicLink() && !fs.existsSync(dangling), 'the symlink is untouched');
  fs.unlinkSync(src);
  fs.unlinkSync(dangling);

  // A merged copy whose name is now a dangling symlink comes back beside it.
  const id = await t.mergeLocal(2, 1);
  const b = path.join(g, 'b.mp4');
  fs.unlinkSync(b);
  fs.symlinkSync(path.join(g, 'nowhere'), b);
  const r = await t.restore(id);
  assert.equal(r.renamed, true);
  assert.equal(r.restoredRel, 'b (restored).mp4');
  assert.ok(fs.lstatSync(b).isSymbolicLink(), 'the symlink is left as it was');
  assert.equal(fs.readFileSync(path.join(g, 'b (restored).mp4'), 'utf8'), 'same bytes');
  assert.ok(!fs.existsSync(path.join(trashDir, trash[id - 1].trash_name)));
});

test('restore makes no folder through a symlinked parent, even when the folder is missing', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-restore-ln-')));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = path.join(dir, 'g');
  const outside = path.join(dir, 'outside');
  const trashDir = path.join(dir, 'trash');
  for (const d of [g, outside, trashDir]) fs.mkdirSync(d);
  fs.symlinkSync(outside, path.join(g, 'sub'));
  fs.writeFileSync(path.join(trashDir, 'held'), 'kept bytes');
  const entry = { id: 1, root: g, rel: path.join('sub', 'new', 'b.mp4'), trash_name: 'held', bytes: 10, sha256: require('crypto').createHash('sha256').update('kept bytes').digest('hex') };
  const store = { trashGet: () => entry, trashRestored: () => { throw new Error('must not be recorded'); }, fileSeen: () => {} };
  const t = new DupeTrash({ store, trashDir, rootOf: () => ({ owner: 'grabbit' }), now: () => 5 });
  await assert.rejects(t.restore(1), /symlink/);
  assert.deepEqual(fs.readdirSync(outside), [], 'no folder was made outside the root');
  assert.ok(fs.existsSync(path.join(trashDir, 'held')));
});

test('a name of multi-byte characters gets a trash name under the 255-byte limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-cjk-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = path.join(dir, 'g');
  fs.mkdirSync(g);
  const long = `${'動画'.repeat(40)}.mp4`; // 240 bytes of CJK + .mp4
  fs.writeFileSync(path.join(g, 'a.mp4'), 'same bytes');
  fs.writeFileSync(path.join(g, long), 'same bytes');
  const sha = require('crypto').createHash('sha256').update('same bytes').digest('hex');
  const rows = [
    { id: 1, root: g, rel: 'a.mp4', bytes: 10, sha256: sha, mtime_ms: 1, link: 'none', item_id: null },
    { id: 2, root: g, rel: long, bytes: 10, sha256: sha, mtime_ms: 2, link: 'none', item_id: null },
  ];
  const trash = [];
  const store = {
    dupeFile: (id) => rows.find((r) => r.id === Number(id)),
    dupeMembers: () => rows,
    trashAdd: (x) => (trash.push(x), trash.length),
    fileGoneNow: () => {},
  };
  const t = new DupeTrash({ store, trashDir: path.join(dir, 'trash'), rootOf: () => ({ owner: 'grabbit' }), now: () => 5 });
  await t.remove(2);
  assert.ok(Buffer.byteLength(trash[0].trash_name) <= 255, `${Buffer.byteLength(trash[0].trash_name)} bytes`);
  assert.ok(!fs.existsSync(path.join(g, long)));
});

// Round 4: a cross-mount move must not remove a file a writer published at
// the source name while the copy was being made.
test('a move across mounts keeps a source replaced during the copy, and keeps the copy too', async () => {
  const { moveFile } = require('../dupe-trash');
  const { g, dir } = mergeFixture();
  const src = path.join(g, 'b.mp4');
  const destDir = path.join(dir, 'other-mount');
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, 'held.mp4');
  const expect = fs.lstatSync(src);
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    // The source's own link fails as on another mount; the .part publish
    // inside the target folder works, and a writer replaces the source then.
    if (from === src) { const e = new Error('cross-device'); e.code = 'EXDEV'; throw e; }
    const r = link(from, to);
    if (to === dest) replaceFile(src, 'published meanwhile');
    return r;
  };
  try {
    await quiet(() => assert.rejects(moveFile(src, dest, null, expect), /changed while it was being moved/));
  } finally {
    fs.linkSync = link;
  }
  assert.equal(fs.readFileSync(src, 'utf8'), 'published meanwhile', 'the replacement is never unlinked');
  // Round 7: the verified copy may be the last copy of the hashed bytes.
  assert.deepEqual(fs.readdirSync(destDir), ['held.mp4'], 'the verified copy stays, no .part left');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'same bytes');
});

test('a move refuses a source that is no longer the file that was hashed', async () => {
  const { moveFile } = require('../dupe-trash');
  const { g, trashDir } = mergeFixture();
  const src = path.join(g, 'b.mp4');
  const expect = fs.lstatSync(src);
  replaceFile(src, 'same bytes');
  fs.mkdirSync(trashDir, { recursive: true });
  await assert.rejects(moveFile(src, path.join(trashDir, 'x.mp4'), null, expect), /changed while it was being moved/);
  assert.ok(fs.existsSync(src));
  assert.deepEqual(fs.readdirSync(trashDir), []);
});

test('merge stops when the copy that stays is replaced after it was hashed', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const a = path.join(g, 'a.mp4');
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    if (path.basename(to).includes('.merge-')) replaceFile(a, 'other bytes');
    return link(from, to);
  };
  try {
    await assert.rejects(t.mergeLocal(2, 1), /copy that stays changed/);
  } finally {
    fs.linkSync = link;
  }
  assert.equal(fs.readFileSync(path.join(g, 'b.mp4'), 'utf8'), 'same bytes', 'the drop keeps its own bytes');
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no merge temp left behind');
  assert.ok(!fs.existsSync(trashDir) || fs.readdirSync(trashDir).length === 0);
  assert.equal(trash.length, 0);
});

test('a restore beside a reused 255-byte name stays within the name limit', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const long = `${'é'.repeat(125)}x.mp4`; // 250 + 1 + 4 = 255 bytes
  assert.equal(Buffer.byteLength(long), 255);
  fs.mkdirSync(trashDir, { recursive: true });
  fs.writeFileSync(path.join(trashDir, 'held-1'), 'old bytes');
  fs.writeFileSync(path.join(g, long), 'a newer file');
  trash.push({ id: 1, root: g, rel: long, sha256: require('crypto').createHash('sha256').update('old bytes').digest('hex'), bytes: 9, trash_name: 'held-1' });
  t.mergeOf = () => null;
  const r = await t.restore(1);
  assert.equal(r.renamed, true);
  assert.ok(Buffer.byteLength(r.restoredRel) <= 255, `${Buffer.byteLength(r.restoredRel)} bytes`);
  assert.match(r.restoredRel, / \(restored\)\.mp4$/);
  assert.equal(fs.readFileSync(path.join(g, r.restoredRel), 'utf8'), 'old bytes');
  assert.equal(fs.readFileSync(path.join(g, long), 'utf8'), 'a newer file');
});

test('where hard links are refused, a published copy never replaces a name that appeared meanwhile', async () => {
  const { placeCopy } = require('../dupe-trash');
  const { g, dir } = mergeFixture();
  const to = path.join(dir, 'target.mp4');
  const link = fs.linkSync;
  fs.linkSync = (from, dst) => {
    // No hard links on this filesystem; a writer takes the name first.
    if (dst === to) fs.writeFileSync(to, 'writer was first');
    const e = new Error('no links'); e.code = 'EPERM'; throw e;
  };
  try {
    await assert.rejects(placeCopy(path.join(g, 'a.mp4'), to), /already exists/);
  } finally {
    fs.linkSync = link;
  }
  assert.equal(fs.readFileSync(to, 'utf8'), 'writer was first');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.part')), []);
});

// Round 8: on a read error the exclusive copy's descriptor is closed exactly
// once, by its owner, after the writer has settled (a stream destroy would
// close it too, and a later close could hit a reused descriptor number).
test('a read error during the exclusive copy closes its descriptor once', async () => {
  const { placeCopy } = require('../dupe-trash');
  const { Readable } = require('stream');
  const { g, dir } = mergeFixture();
  const to = path.join(dir, 'target-fd.mp4');
  const link = fs.linkSync, open = fs.openSync, crs = fs.createReadStream, close = fs.close, closeSync = fs.closeSync;
  let fd = null;
  const closes = [];
  fs.linkSync = () => { const e = new Error('no links'); e.code = 'EPERM'; throw e; };
  fs.openSync = (p, flags, ...rest) => { const n = open(p, flags, ...rest); if (p === to && flags === 'wx') fd = n; return n; };
  fs.createReadStream = (p, ...rest) => {
    if (String(p).endsWith('.part')) {
      return new Readable({ read() { this.push(Buffer.from('some')); this.destroy(Object.assign(new Error('EIO: read'), { code: 'EIO' })); } });
    }
    return crs(p, ...rest);
  };
  fs.close = (n, cb) => { if (n === fd) closes.push('close'); return close(n, cb); };
  fs.closeSync = (n) => { if (n === fd) closes.push('closeSync'); return closeSync(n); };
  try {
    await assert.rejects(placeCopy(path.join(g, 'a.mp4'), to), /EIO/);
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    Object.assign(fs, { linkSync: link, openSync: open, createReadStream: crs, close, closeSync });
  }
  assert.ok(fd != null, 'the exclusive create ran');
  assert.deepEqual(closes, ['closeSync'], 'closed once, by its owner');
  assert.ok(!fs.existsSync(to), 'the half copy is removed');
});

// Round 5: the directory syncs are slow disk I/O, so they come before the
// last identity check, never between it and the unlink.
test('a source replaced while the trash folder is synced is never unlinked', async () => {
  const { moveFile } = require('../dupe-trash');
  const { g, trashDir } = mergeFixture();
  fs.mkdirSync(trashDir, { recursive: true });
  const src = path.join(g, 'b.mp4');
  const dest = path.join(trashDir, 'held.mp4');
  const expect = fs.lstatSync(src);
  const open = fs.openSync;
  fs.openSync = (p, ...rest) => {
    if (p === trashDir) replaceFile(src, 'published meanwhile');
    return open(p, ...rest);
  };
  try {
    await assert.rejects(moveFile(src, dest, null, expect), /changed while it was being moved/);
  } finally {
    fs.openSync = open;
  }
  assert.equal(fs.readFileSync(src, 'utf8'), 'published meanwhile', 'the replacement stays');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'same bytes', 'the hard link is the last name of the original, so it stays');
});

test('a failed sync of the old folder after the unlink still records the trash entry', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  t.store.dupeMembers = () => [1, 2].map((id) => t.store.dupeFile(id));
  const unlink = fs.unlinkSync;
  const open = fs.openSync;
  let gone = false;
  // The source is taken aside and that name is unlinked.
  fs.unlinkSync = (p) => { const r = unlink(p); if (path.dirname(p) === g && path.basename(p).startsWith('.b.mp4.aside-')) gone = true; return r; };
  fs.openSync = (p, ...rest) => {
    if (gone && p === g) { const e = new Error('i/o error'); e.code = 'EIO'; throw e; }
    return open(p, ...rest);
  };
  const err = console.error;
  console.error = () => {};
  try {
    await t.remove(2);
  } finally {
    fs.unlinkSync = unlink;
    fs.openSync = open;
    console.error = err;
  }
  assert.ok(gone);
  assert.equal(trash.length, 1, 'the move is recorded');
  assert.ok(fs.existsSync(path.join(trashDir, trash[0].trash_name)));
});

test('a trash folder made by the first removal is synced into its parent', async () => {
  const { dir, trashDir, t } = mergeFixture();
  t.store.dupeMembers = () => [1, 2].map((id) => t.store.dupeFile(id));
  const open = fs.openSync;
  const opened = [];
  fs.openSync = (p, ...rest) => { opened.push(p); return open(p, ...rest); };
  try {
    await t.remove(2);
  } finally {
    fs.openSync = open;
  }
  const parent = opened.indexOf(dir);
  assert.ok(parent >= 0, 'the parent of the new trash folder is synced');
  assert.ok(parent < opened.indexOf(trashDir), 'before the move syncs the trash folder itself');
});

// Round 6: a directory sync that fails is never taken as durable, and a
// retry syncs again; the final check knows which file the move published.
test('fsyncDir passes only a filesystem that cannot sync a directory', () => {
  const { fsyncDir } = require('../dupe-trash');
  const open = fs.openSync;
  const sync = fs.fsyncSync;
  try {
    fs.openSync = () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; };
    assert.throws(() => fsyncDir(os.tmpdir()), /denied/);
    fs.openSync = open;
    fs.fsyncSync = () => { const e = new Error('not here'); e.code = 'EINVAL'; throw e; };
    assert.doesNotThrow(() => fsyncDir(os.tmpdir()));
    fs.fsyncSync = () => { const e = new Error('i/o error'); e.code = 'EIO'; throw e; };
    assert.throws(() => fsyncDir(os.tmpdir()), /i\/o error/);
  } finally {
    fs.openSync = open;
    fs.fsyncSync = sync;
  }
});

test('a removal after a failed sync of the new trash folder syncs its parent again', async () => {
  const { g, dir, trash, t } = mergeFixture();
  t.store.dupeMembers = () => [1, 2].map((id) => t.store.dupeFile(id));
  const open = fs.openSync;
  let fail = true;
  const opened = [];
  fs.openSync = (p, ...rest) => {
    opened.push(p);
    if (fail && p === dir) { const e = new Error('i/o error'); e.code = 'EIO'; throw e; }
    return open(p, ...rest);
  };
  try {
    await assert.rejects(t.remove(2), /i\/o error/);
    assert.ok(fs.existsSync(path.join(g, 'b.mp4')), 'nothing was moved');
    assert.equal(trash.length, 0);
    fail = false;
    opened.length = 0;
    await t.remove(2);
  } finally {
    fs.openSync = open;
  }
  assert.ok(opened.includes(dir), 'the retry syncs the parent of the trash folder');
  assert.equal(trash.length, 1);
  assert.ok(!fs.existsSync(path.join(g, 'b.mp4')));
});

test('a cross-mount move refuses when a writer replaces the published copy during the folder sync', async () => {
  const { moveFile } = require('../dupe-trash');
  const { g, dir } = mergeFixture();
  const src = path.join(g, 'b.mp4');
  const destDir = path.join(dir, 'other-mount');
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, 'held.mp4');
  const expect = fs.lstatSync(src);
  const link = fs.linkSync;
  const open = fs.openSync;
  fs.linkSync = (from, to) => {
    if (from === src) { const e = new Error('cross-device'); e.code = 'EXDEV'; throw e; }
    return link(from, to);
  };
  fs.openSync = (p, ...rest) => {
    if (p === destDir && fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === 'same bytes') replaceFile(dest, 'a writer was here');
    return open(p, ...rest);
  };
  try {
    await assert.rejects(moveFile(src, dest, null, expect), /changed while it was being moved/);
  } finally {
    fs.linkSync = link;
    fs.openSync = open;
  }
  assert.equal(fs.readFileSync(src, 'utf8'), 'same bytes', 'the original is never unlinked');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'a writer was here', "the writer's file is never removed");
});

test('a hard-link move whose new name vanishes during the sync refuses cleanly', async () => {
  const { moveFile, TrashError } = require('../dupe-trash');
  const { g, trashDir } = mergeFixture();
  fs.mkdirSync(trashDir, { recursive: true });
  const src = path.join(g, 'b.mp4');
  const dest = path.join(trashDir, 'held.mp4');
  const expect = fs.lstatSync(src);
  const open = fs.openSync;
  fs.openSync = (p, ...rest) => {
    if (p === trashDir) { try { fs.unlinkSync(dest); } catch {} }
    return open(p, ...rest);
  };
  try {
    await assert.rejects(moveFile(src, dest, null, expect), (e) => e instanceof TrashError && /changed while it was being moved/.test(e.message));
  } finally {
    fs.openSync = open;
  }
  assert.equal(fs.readFileSync(src, 'utf8'), 'same bytes');
});

// Round 7: no identity is ever taken by reopening a name, a copy that may be
// the last one of the hashed bytes is never undone, and the last look at
// every file a merge or a merged restore relies on comes right before the
// rename and the unlink, after the slow work.
test('where hard links are refused, the published copy is identified through its own descriptor', async () => {
  const { moveFile } = require('../dupe-trash');
  const { g, dir } = mergeFixture();
  const src = path.join(g, 'b.mp4');
  const destDir = path.join(dir, 'nolinks');
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, 'held.mp4');
  const expect = fs.lstatSync(src);
  const link = fs.linkSync;
  const open = fs.openSync;
  const reopened = [];
  fs.linkSync = () => { const e = new Error('no links'); e.code = 'EPERM'; throw e; };
  // Opening the published name again could open a file a writer put there.
  fs.openSync = (p, flags, ...rest) => {
    if (p === dest && flags !== 'wx') reopened.push(flags);
    return open(p, flags, ...rest);
  };
  try {
    await moveFile(src, dest, null, expect);
  } finally {
    fs.linkSync = link;
    fs.openSync = open;
  }
  assert.deepEqual(reopened, [], 'the copy is never opened by name after its exclusive create');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'same bytes');
  assert.ok(!fs.existsSync(src));
  assert.deepEqual(fs.readdirSync(destDir), ['held.mp4'], 'no .part left');
});

test('merge refuses when the drop is replaced while its trash row is written', async () => {
  const { g, trash, t } = mergeFixture();
  const b = path.join(g, 'b.mp4');
  const add = t.store.trashAdd;
  t.store.trashAdd = (x) => { const r = add(x); replaceFile(b, 'written meanwhile'); return r; };
  await quiet(() => assert.rejects(t.mergeLocal(2, 1), /changed while it was being merged/));
  assert.equal(fs.readFileSync(b, 'utf8'), 'written meanwhile', "the writer's file is never renamed over");
  assert.notEqual(fs.statSync(b).ino, fs.statSync(path.join(g, 'a.mp4')).ino);
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no merge temp left behind');
  assert.equal(trash[0].purged_at, 1, 'the trash row is closed');
});

test('restoring a merge refuses a stage replaced while it is synced', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const id = await t.mergeLocal(2, 1);
  const held = path.join(trashDir, trash[id - 1].trash_name);
  const original = fs.statSync(held).ino;
  const open = fs.openSync;
  fs.openSync = (p, ...rest) => {
    if (p === g) {
      const stage = fs.readdirSync(g).find((n) => n.includes('.restore-'));
      if (stage) replaceFile(path.join(g, stage), 'not the original');
    }
    return open(p, ...rest);
  };
  try {
    await assert.rejects(t.restore(id), /changed while restoring/);
  } finally {
    fs.openSync = open;
  }
  assert.equal(fs.statSync(held).ino, original, 'the trash still holds the original');
  assert.equal(fs.readFileSync(path.join(g, 'b.mp4'), 'utf8'), 'same bytes');
  assert.equal(fs.statSync(path.join(g, 'b.mp4')).ino, fs.statSync(path.join(g, 'a.mp4')).ino, 'the link is untouched');
  assert.equal(trash[id - 1].restored_at, undefined);
});

test('restoring a merge keeps the trash copy when the restored name is replaced during the record', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const id = await t.mergeLocal(2, 1);
  const held = path.join(trashDir, trash[id - 1].trash_name);
  const b = path.join(g, 'b.mp4');
  const done = t.store.trashRestored;
  t.store.trashRestored = (x) => { done(x); replaceFile(b, 'written meanwhile'); };
  await quiet(() => t.restore(id));
  assert.equal(fs.readFileSync(b, 'utf8'), 'written meanwhile');
  assert.ok(fs.existsSync(held), 'the held original stays: it is its last name');
  assert.equal(fs.readFileSync(held, 'utf8'), 'same bytes');
});

// A writer that replaces `p` with new bytes (a new inode), the way a
// downloader or an importer publishes a file: write beside it, rename over.
function writerReplaces(p, bytes) {
  fs.writeFileSync(`${p}.w`, bytes);
  fs.renameSync(`${p}.w`, p);
}

// Runs `fn` while every lstat of `p` is counted; right after call number
// `n` returns, `act()` runs (a writer acting between the last look and the
// change that follows it).
async function afterLstat(p, n, act, fn) {
  const lstat = fs.lstatSync;
  let calls = 0;
  fs.lstatSync = (q, ...rest) => {
    const r = lstat(q, ...rest);
    if (q === p && ++calls === n) act();
    return r;
  };
  try { return await fn(); } finally { fs.lstatSync = lstat; }
}

test('removeIfSame and replaceWith never lose a file a writer put at the name', () => {
  const { removeIfSame, replaceWith } = require('../dupe-trash');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-aside-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const p = path.join(dir, 'clip.mp4');
  fs.writeFileSync(p, 'old');
  const old = fs.lstatSync(p);
  const same = (s) => s.dev === old.dev && s.ino === old.ino;
  writerReplaces(p, 'new');
  const err = console.error;
  console.error = () => {};
  try {
    assert.equal(removeIfSame(p, same), false);
    assert.equal(fs.readFileSync(p, 'utf8'), 'new', 'the writer\'s file is back under its name');
    const stage = path.join(dir, 'stage');
    fs.writeFileSync(stage, 'kept');
    assert.equal(replaceWith(p, same, stage), false);
    assert.equal(fs.readFileSync(p, 'utf8'), 'new');
    assert.ok(fs.existsSync(stage), 'the stage stays for the caller to undo');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['clip.mp4', 'stage'], 'nothing left aside');
    // The file that was checked: replaced and removed as asked.
    const cur = fs.lstatSync(p);
    assert.equal(replaceWith(p, (s) => s.ino === cur.ino, stage), true);
    assert.equal(fs.readFileSync(p, 'utf8'), 'kept');
    assert.deepEqual(fs.readdirSync(dir), ['clip.mp4']);
    const now = fs.lstatSync(p);
    assert.equal(removeIfSame(p, (s) => s.ino === now.ino), true);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    console.error = err;
  }
});

test('a writer replacing the source after the last look keeps its file, and the trash keeps the original', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  t.store.dupeMembers = () => [1, 2].map((id) => t.store.dupeFile(id));
  const notes = [];
  t.journal = { begin: () => 7, end: (id, ok) => notes.push(['end', id, ok]), note: (id, r) => notes.push(['note', id, r]) };
  const b = path.join(fs.realpathSync(g), 'b.mp4');
  const err = console.error;
  console.error = () => {};
  try {
    // lstat 1: realFileOf; 2: moveFile's first look; 3: the last look.
    await assert.rejects(afterLstat(b, 3, () => writerReplaces(b, 'newer bytes'), () => t.remove(2)), /changed/);
  } finally {
    console.error = err;
  }
  assert.equal(fs.readFileSync(b, 'utf8'), 'newer bytes', 'the writer\'s file was not unlinked');
  assert.equal(trash.length, 0, 'no trash row for a refused move');
  const left = fs.readdirSync(trashDir);
  assert.equal(left.length, 1, 'the only name of the original stays in the trash folder');
  assert.equal(fs.readFileSync(path.join(trashDir, left[0]), 'utf8'), 'same bytes');
  assert.deepEqual(notes, [['note', 7, { keptCopy: path.join(trashDir, left[0]) }]], 'the kept copy is listed as unfinished');
  assert.ok(!fs.readdirSync(g).some((n) => n.includes('.aside-')));
});

test('a move is refused when the copy that stays changed after it was hashed', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  t.store.dupeMembers = () => [1, 2].map((id) => t.store.dupeFile(id));
  const a = path.join(fs.realpathSync(g), 'a.mp4');
  const b = path.join(fs.realpathSync(g), 'b.mp4');
  const err = console.error;
  console.error = () => {};
  try {
    await assert.rejects(afterLstat(b, 2, () => writerReplaces(a, 'other bytes'), () => t.remove(2, { plannedKeep: 1 })), /copy that stays changed/);
  } finally {
    console.error = err;
  }
  assert.equal(fs.readFileSync(b, 'utf8'), 'same bytes', 'the copy is still in its place');
  assert.equal(trash.length, 0);
  assert.deepEqual(fs.readdirSync(trashDir), [], 'the trash link is undone (the source still holds it)');
});

test('a move into the trash is journaled and closed with its trash row', async () => {
  const { trash, t } = mergeFixture();
  t.store.dupeMembers = () => [1, 2].map((id) => t.store.dupeFile(id));
  const calls = [];
  t.journal = {
    begin: (p) => (calls.push(['begin', p.from]), 3),
    end: (id, ok) => calls.push(['end', id, ok, trash.length]),
    note: () => calls.push(['note']),
    tx: (fn) => { calls.push(['tx']); return fn(); },
  };
  await t.remove(2);
  assert.deepEqual(calls, [['begin', 'b.mp4'], ['tx'], ['end', 3, true, 1]], 'the journal closes in the same transaction as the trash row');
});

test('a local merge is journaled before it changes anything and closed after the swap', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const calls = [];
  let payload = null;
  t.onRemoved = (id, row, info) => calls.push(['meta', id, info.reason, info.keep.rel]);
  t.journal = {
    begin: (p, by, op) => {
      payload = p;
      calls.push(['begin', op, by, p.from, p.keep_rel, fs.existsSync(trashDir), fs.readdirSync(g).sort()]);
      return 9;
    },
    // Recorded before the swap: the live name still holds its own file.
    tx: (fn) => { calls.push(['tx', fs.statSync(path.join(g, 'b.mp4')).ino === fs.statSync(path.join(g, 'a.mp4')).ino]); return fn(); },
    note: (id, r) => calls.push(['note', id, r]),
    // Closed after the swap: the live name is the kept file now.
    end: (id, ok) => calls.push(['end', id, ok, fs.statSync(path.join(g, 'b.mp4')).ino === fs.statSync(path.join(g, 'a.mp4')).ino, trash.length]),
  };
  const id = await t.mergeLocal(2, 1, { by: 'owner' });
  assert.equal(id, 1);
  assert.deepEqual(calls, [
    ['begin', 'merge-local', 'owner', 'b.mp4', 'a.mp4', false, ['a.mp4', 'b.mp4']],
    ['tx', false],
    ['meta', 1, 'merged', 'a.mp4'],
    ['end', 9, true, true, 1],
  ], 'journaled before the staging link and the held copy, recorded in its transaction, closed after the swap');
  assert.equal(payload.root, g);
  assert.equal(payload.keep_root, g);
  assert.equal(payload.trashName, trash[0].trash_name, 'the journal names the held copy');
  assert.equal(path.dirname(payload.tmp), fs.realpathSync(g));
  assert.match(path.basename(payload.tmp), /^\.b\.mp4\.merge-/, 'the journal names the staging file');
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no staging file left behind');
});

test('a merge whose journal cannot be closed after the swap still stands', async () => {
  const { g, trash, t } = mergeFixture();
  t.journal = {
    begin: () => 4,
    tx: (fn) => fn(),
    note: () => { throw new Error('must not be noted'); },
    end: () => { throw new Error('disk I/O error'); },
  };
  const id = await quiet(() => t.mergeLocal(2, 1));
  assert.equal(id, 1, 'the id is still returned; the pending journal row is the truth to check');
  assert.equal(fs.statSync(path.join(g, 'b.mp4')).ino, fs.statSync(path.join(g, 'a.mp4')).ino, 'the swap happened');
  assert.equal(trash.length, 1);
  assert.equal(trash[0].purged_at, undefined, 'the trash entry stands');
});

test('load-bearing trash metadata failure refuses a merge and cleans up; exact-copy metadata failure only logs', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const calls = [];
  t.onRemoved = () => { throw new Error('meta boom'); };
  t.journal = {
    begin: (p, by, op) => (calls.push(['begin', op]), 5),
    tx: (fn) => fn(),
    note: (id, r) => calls.push(['note', id, r]),
    end: (id, ok, error) => calls.push(['end', id, ok, error]),
  };
  await assert.rejects(t.mergeLocal(2, 1), /meta boom/);
  assert.notEqual(fs.statSync(path.join(g, 'b.mp4')).ino, fs.statSync(path.join(g, 'a.mp4')).ino, 'the live name was never swapped');
  assert.deepEqual(fs.readdirSync(g).sort(), ['a.mp4', 'b.mp4'], 'no staging file left behind');
  assert.deepEqual(fs.readdirSync(trashDir), [], 'the held copy was undone');
  assert.equal(trash[0].purged_at, 1, 'no trash entry without its merged metadata');
  assert.deepEqual(calls, [['begin', 'merge-local'], ['end', 5, false, 'meta boom']], 'the journal is closed as failed, nothing left to list');

  // An exact copy needs no metadata to be restored or purged safely, so the
  // same failure is logged and the entry stands.
  const exact = mergeFixture();
  exact.t.store.dupeMembers = () => [1, 2].map((id) => exact.t.store.dupeFile(id));
  exact.t.onRemoved = () => { throw new Error('meta boom'); };
  const exactCalls = [];
  exact.t.journal = {
    begin: (p, by, op) => (exactCalls.push(['begin', op]), 6),
    tx: (fn) => fn(),
    note: (id, r) => exactCalls.push(['note', id, r]),
    end: (id, ok) => exactCalls.push(['end', id, ok]),
  };
  const id = await quiet(() => exact.t.remove(2));
  assert.equal(id, 1);
  assert.ok(!fs.existsSync(path.join(exact.g, 'b.mp4')), 'the exact copy still moved to the trash');
  assert.equal(exact.trash.length, 1);
  assert.equal(exact.trash[0].purged_at, undefined, 'the trash entry stands');
  assert.deepEqual(exactCalls, [['begin', 'trash'], ['end', 6, true]]);
});

test('a merge refused by a writer leaves its held copy listed as unfinished', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const notes = [];
  t.journal = {
    begin: () => 7,
    tx: (fn) => fn(),
    end: (id, ok) => notes.push(['end', id, ok]),
    note: (id, r) => notes.push(['note', id, r]),
  };
  const b = path.join(fs.realpathSync(g), 'b.mp4');
  // lstat 1: realFileOf; 2 and 3: the two intact() looks.
  await quiet(() => assert.rejects(afterLstat(b, 3, () => writerReplaces(b, 'newer bytes'), () => t.mergeLocal(2, 1)), /changed/));
  assert.equal(fs.readFileSync(b, 'utf8'), 'newer bytes', "the writer's file was not overwritten");
  assert.equal(trash[0].purged_at, 1, 'the trash row is closed');
  const left = fs.readdirSync(trashDir);
  assert.equal(left.length, 1, 'the held original stays (its live name holds other bytes now)');
  assert.deepEqual(notes, [['note', 7, { keptCopy: path.join(trashDir, left[0]) }]],
    'the journal stays pending, naming the kept copy, instead of closing over it');
});

test('merge puts back a file a writer put at the live name after the last look', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const b = path.join(fs.realpathSync(g), 'b.mp4');
  const err = console.error;
  console.error = () => {};
  try {
    // lstat 1: realFileOf; 2 and 3: the two intact() looks.
    await assert.rejects(afterLstat(b, 3, () => writerReplaces(b, 'newer bytes'), () => t.mergeLocal(2, 1)), /changed/);
  } finally {
    console.error = err;
  }
  assert.equal(fs.readFileSync(b, 'utf8'), 'newer bytes', 'the writer\'s file was not overwritten');
  assert.equal(trash[0].purged_at, 1, 'the trash row is closed');
  assert.ok(!fs.readdirSync(g).some((n) => n.startsWith('.')), 'no stage or aside name left');
  assert.equal(fs.readdirSync(trashDir).length, 1, 'the held original stays (its live name holds other bytes now)');
});

test('restore refuses a held file whose bytes are not the ones moved to the trash', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const id = await t.mergeLocal(2, 1);
  const held = path.join(trashDir, trash[id - 1].trash_name);
  // Same size, other bytes, written in place: a same-disk restore would
  // otherwise publish it by a hard link without reading it.
  const before = fs.readFileSync(held, 'utf8');
  fs.writeFileSync(held, before.replace(/./, (c) => (c === 'X' ? 'Y' : 'X')));
  const b = path.join(g, 'b.mp4');
  fs.unlinkSync(b);
  await assert.rejects(t.restore(id), /no longer matches what was moved to the trash/);
  assert.ok(!fs.existsSync(b), 'nothing was published');
  assert.ok(fs.existsSync(held), 'the held file stays');
  assert.equal(trash[id - 1].restored_at || null, null);
});

test('a permanent delete authenticates the held file: a substitute at the held name is never deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-lib-'));
  test.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const crypto = require('crypto');
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  // The trashed bytes A still have an exact live copy, but the held name now
  // holds unrelated bytes B (whose only copy this is).
  fs.writeFileSync(path.join(lib, 'a.mp4'), 'bytes A');
  fs.writeFileSync(path.join(dir, 'held'), 'bytes B, unique');
  const row = { id: 1, trash_name: 'held', at: 1, sha256: sha('bytes A'), root: lib, rel: 'gone.mp4' };
  const purged = [];
  const store = {
    trashGet: () => (purged.length ? { ...row, purged_at: 2 } : row),
    trashPurged: (id) => (purged.push(id), 1),
    dupeMembers: () => [{ root: lib, rel: 'a.mp4' }],
  };
  const t = new DupeTrash({ store, trashDir: dir, rootOf: (p) => (p === lib ? { owner: 'grabbit' } : null) });
  await assert.rejects(() => t.deletePermanently(1), /no longer matches what was moved to the trash/);
  assert.equal(fs.readFileSync(path.join(dir, 'held'), 'utf8'), 'bytes B, unique');
  assert.deepEqual(purged, []);
  // Swapped after the hash: the post-hash identity no longer matches the name.
  fs.writeFileSync(path.join(dir, 'held'), 'bytes A');
  const real = t.heldIntact.bind(t);
  t.heldIntact = async (tt, f) => {
    const st = await real(tt, f);
    fs.rmSync(path.join(dir, 'held'));
    fs.writeFileSync(path.join(dir, 'held'), 'bytes B, unique');
    return st;
  };
  await assert.rejects(() => t.deletePermanently(1), /changed meanwhile; nothing was deleted/);
  assert.equal(fs.readFileSync(path.join(dir, 'held'), 'utf8'), 'bytes B, unique');
  assert.deepEqual(purged, []);
});

test('a purge rechecks the retention and the row after hashing: manual cleanup or a restore stops it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-trash-lib-'));
  test.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const sha = require('crypto').createHash('sha256').update('x').digest('hex');
  const now = 10 * HOLD_MS;
  const rows = [
    { id: 1, trash_name: 'a', at: 1, sha256: sha },
    { id: 2, trash_name: 'b', at: 2, sha256: sha },
  ];
  for (const r of rows) fs.writeFileSync(path.join(dir, r.trash_name), 'x');
  fs.writeFileSync(path.join(lib, 'keep.mp4'), 'x');
  const purged = [];
  let hold = HOLD_MS;
  const store = {
    trashDue: (before) => rows.filter((r) => r.at < before && !purged.includes(r.id)),
    trashGet: (id) => rows.find((r) => r.id === id) || null,
    trashPurged: (id) => (purged.push(id), 1),
    dupeMembers: () => [{ root: lib, rel: 'keep.mp4' }],
  };
  const t = new DupeTrash({ store, trashDir: dir, rootOf: (p) => (p === lib ? { owner: 'grabbit' } : null), now: () => now, holdMs: () => hold });
  // The owner switches to manual cleanup while the first survivor is hashed.
  const real = t.survivorOf.bind(t);
  t.survivorOf = async (tt) => {
    const s = await real(tt);
    hold = 0;
    return s;
  };
  assert.equal(await t.purge(), 0);
  assert.deepEqual(purged, []);
  assert.ok(fs.existsSync(path.join(dir, 'a')) && fs.existsSync(path.join(dir, 'b')));
  // A restore recorded while hashing stops the delete too.
  hold = HOLD_MS;
  t.survivorOf = async (tt) => {
    const s = await real(tt);
    rows[0].restored_at = 5;
    return s;
  };
  await assert.rejects(() => t.deletePermanently(1), /Not in the trash/);
  assert.ok(fs.existsSync(path.join(dir, 'a')));
});

test('a same-disk move whose source is swapped before the link leaves no substitute at the target', async () => {
  const { moveFile } = require('../dupe-trash');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-move-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const from = path.join(dir, 'src.mp4');
  const to = path.join(dir, 'dst.mp4');
  fs.writeFileSync(from, 'hashed');
  const expect = fs.lstatSync(from);
  // A writer swaps the source in the moment between the look and the link.
  const realLink = fs.linkSync;
  let swapped = false;
  fs.linkSync = (a, b) => {
    if (!swapped && a === from) {
      swapped = true;
      // Renamed, not removed: the hashed inode stays alive, so the new file
      // cannot reuse its number.
      fs.renameSync(from, path.join(dir, 'hashed.mp4'));
      fs.writeFileSync(from, 'substitute');
    }
    return realLink(a, b);
  };
  try {
    await assert.rejects(() => moveFile(from, to, null, expect), /changed while it was being moved/);
  } finally {
    fs.linkSync = realLink;
  }
  assert.ok(!fs.existsSync(to), 'the substitute is not left at the target');
  assert.equal(fs.readFileSync(from, 'utf8'), 'substitute', 'the writer keeps its file');
});

test('remove all moves nothing when the plan changed, even with the same counts', async () => {
  const sha = 'a'.repeat(64);
  let members = [m(1, '/g', { sha256: sha, bytes: 5 }), m(2, '/g', { sha256: sha, bytes: 5 })];
  const removed = [];
  const store = { openDupeGroups: () => [{ sha256: sha, members }] };
  const t = new DupeTrash({ store, trashDir: '/nonexistent', rootOf });
  t.remove = async (id) => { removed.push(id); return 1; };
  const dry = await t.removeAll({ dryRun: true });
  assert.deepEqual([dry.files, dry.bytes], [1, 5]);
  assert.match(dry.fingerprint, /^[0-9a-f]{64}$/);
  // The other copy is now the older one: it is kept, and the first would go.
  members = [m(1, '/g', { sha256: sha, bytes: 5, mtime_ms: 9000 }), m(2, '/g', { sha256: sha, bytes: 5, mtime_ms: 10 })];
  const again = await t.removeAll({ dryRun: true });
  assert.deepEqual([again.files, again.bytes], [1, 5]);
  assert.notEqual(again.fingerprint, dry.fingerprint);
  await assert.rejects(() => t.removeAll({ fingerprint: dry.fingerprint }), (e) => e.stale === true);
  assert.deepEqual(removed, []);
  const ok = await t.removeAll({ fingerprint: again.fingerprint });
  assert.deepEqual([ok.files, removed], [1, [1]]);
});

test('undoing a refused move never unlinks a file a writer put at the target meanwhile', async () => {
  const { moveFile } = require('../dupe-trash');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-undo-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const from = path.join(dir, 'src.mp4');
  const to = path.join(dir, 'dst.mp4');
  const keep = path.join(dir, 'keep.mp4');
  fs.writeFileSync(from, 'hashed');
  fs.writeFileSync(keep, 'hashed');
  const expect = fs.lstatSync(from);
  const keepStat = fs.lstatSync(keep);
  // The copy that stays changes, so the move is refused and its link undone.
  fs.renameSync(keep, path.join(dir, 'keep-old.mp4'));
  fs.writeFileSync(keep, 'other bytes');
  // lstat of the source: 1 the first look, 2 the last look, 3 the undo's
  // redundancy check. Right after that check a writer puts its file at the
  // target name.
  await quiet(() => afterLstat(from, 3, () => writerReplaces(to, 'writer'), () => assert.rejects(
    moveFile(from, to, null, expect, { abs: keep, stat: keepStat }), /copy that stays changed/)));
  assert.equal(fs.readFileSync(to, 'utf8'), 'writer', 'the writer\'s file at the target survives the undo');
  assert.equal(fs.readFileSync(from, 'utf8'), 'hashed', 'the source is untouched');
  assert.ok(!fs.readdirSync(dir).some((n) => n.includes('.aside-')), 'nothing is left aside');
});

// A group of three identical copies (a kept, b and c to go) plus d, which
// has other bytes. dupeMembers reads the rows as they are now.
function threeFixture() {
  const fx = mergeFixture();
  const crypto = require('crypto');
  const rows = [1, 2].map((id) => fx.t.store.dupeFile(id));
  fs.writeFileSync(path.join(fx.g, 'c.mp4'), 'same bytes');
  fs.writeFileSync(path.join(fx.g, 'd.mp4'), 'other bytes');
  const sha2 = crypto.createHash('sha256').update('other bytes').digest('hex');
  rows.push({ ...rows[1], id: 3, rel: 'c.mp4', mtime_ms: 3 });
  rows.push({ ...rows[1], id: 4, rel: 'd.mp4', mtime_ms: 4, bytes: 11, sha256: sha2 });
  fx.t.store.dupeFile = (id) => rows.find((r) => r.id === Number(id));
  fx.t.store.dupeMembers = (s) => rows.filter((r) => r.sha256 === s);
  fx.t.store.openDupeGroups = () => [{ sha256: rows[0].sha256, members: rows.filter((r) => r.sha256 === rows[0].sha256) }];
  // c is rehashed to d's bytes (a writer rewrote it): a new row object, as
  // the store returns after a rescan.
  const rehashC = () => {
    fs.writeFileSync(path.join(fx.g, 'c.mp4'), 'other bytes');
    rows[2] = { ...rows[2], bytes: 11, sha256: sha2 };
  };
  return { ...fx, rows, rehashC };
}

test('remove all refuses a planned copy that moved to another group meanwhile; nothing else moves', async () => {
  const { g, trash, t, rehashC } = threeFixture();
  const move = t.moveToTrash.bind(t);
  let first = true;
  t.moveToTrash = async (...a) => {
    const r = await move(...a);
    if (first) { first = false; rehashC(); }
    return r;
  };
  const out = await quiet(() => t.removeAll({ by: 'test' }));
  assert.equal(out.files, 1);
  assert.deepEqual(out.failed.map((f) => f.id), [3], 'the rehashed copy is refused');
  assert.equal(trash.length, 1);
  assert.equal(fs.readFileSync(path.join(g, 'c.mp4'), 'utf8'), 'other bytes', 'c stays');
  assert.equal(fs.readFileSync(path.join(g, 'd.mp4'), 'utf8'), 'other bytes', 'd stays');
  assert.ok(fs.existsSync(path.join(g, 'a.mp4')), 'the kept copy stays');
});

test('a planned keeper that left the group is never replaced by another copy', async () => {
  const { g, trash, t, rows } = threeFixture();
  // Plan: keep a, remove c. a is gone from the group by the time c moves.
  rows[0] = { ...rows[0], sha256: 'f'.repeat(64) };
  await assert.rejects(t.remove(3, { plannedKeep: 1 }), /changed since the plan/);
  assert.equal(trash.length, 0);
  assert.ok(fs.existsSync(path.join(g, 'c.mp4')));
});

test('a removal rechecks its rows after hashing: a row rehashed meanwhile is refused', async () => {
  const { g, trash, t, rehashC } = threeFixture();
  const read = fs.createReadStream;
  let fired = false;
  fs.createReadStream = (p, ...rest) => {
    const s = read(p, ...rest);
    if (!fired && String(p).endsWith('c.mp4')) { fired = true; s.on('end', rehashC); }
    return s;
  };
  try {
    await assert.rejects(t.remove(3, { plannedKeep: 1 }), /changed since the plan/);
  } finally {
    fs.createReadStream = read;
  }
  assert.equal(trash.length, 0);
  assert.equal(fs.readFileSync(path.join(g, 'c.mp4'), 'utf8'), 'other bytes');
});

test('a cross-disk move rechecks the removal rules after the copy: a copy that became the only linked one stays', async () => {
  const { g, trash, trashDir, t } = mergeFixture();
  const rows = [1, 2].map((id) => ({ ...t.store.dupeFile(id), link: 'filename', item_id: 7 }));
  t.store.dupeFile = (id) => rows.find((r) => r.id === Number(id));
  t.store.dupeMembers = (s) => rows.filter((r) => r.sha256 === s);
  const b = path.join(fs.realpathSync(g), 'b.mp4');
  const link = fs.linkSync;
  const read = fs.createReadStream;
  let reads = 0;
  // The trash is on another disk: every link into it fails with EXDEV.
  fs.linkSync = (from, to) => {
    if (String(to).startsWith(trashDir)) { const e = new Error('cross-device'); e.code = 'EXDEV'; throw e; }
    return link(from, to);
  };
  // Read 1 of b is the hash; read 2 is the copy into the trash. While it
  // runs, a's library link goes away: b is now the only copy linked to item 7.
  fs.createReadStream = (p, ...rest) => {
    const s = read(p, ...rest);
    if (String(p) === b && ++reads === 2) s.on('end', () => { rows[0] = { ...rows[0], link: 'none', item_id: null }; });
    return s;
  };
  try {
    await quiet(() => assert.rejects(t.remove(2, { plannedKeep: 1 }), /changed since the plan|only copy linked/));
  } finally {
    fs.linkSync = link;
    fs.createReadStream = read;
  }
  assert.equal(reads, 2, 'the copy ran');
  assert.equal(fs.readFileSync(b, 'utf8'), 'same bytes', 'the newly protected copy stays in place');
  assert.equal(trash.length, 0);
  assert.deepEqual(fs.readdirSync(trashDir).filter((n) => !n.startsWith('.')), [], 'the trash copy is undone');
});

test('a generated copy is never the keeper and never stands in for the original', () => {
  // The oldest copy is a thumbnail in the app library; the original is in
  // Grabbit's folder. The thumbnail anchors nothing.
  const p = planGroup([
    m(1, '/egram-lib', { rel: '_thumbs/f1.jpg' }),
    m(2, '/g', { rel: 'original.jpg' }),
    m(3, '/g', { rel: 'extra.jpg' }),
  ], rootOf);
  const q = byId(p);
  assert.equal(p.keepId, 2);
  assert.equal(q[2].suggested, false, 'the original is not offered against a thumbnail');
  assert.match(q[2].why, /Best copy to keep/);
  assert.equal(q[3].suggested, true, 'the extra Grabbit copy can still go');
  // A web-optimised rendition in Grabbit's folder does not beat the original.
  const w = planGroup([
    m(1, '/g', { rel: 'clip.web.mp4' }),
    m(2, '/g', { rel: 'clip.mp4' }),
  ], rootOf);
  assert.equal(w.keepId, 2);
  assert.equal(byId(w)[1].suggested, true);
  // Cache copies alone still plan among themselves.
  const c = planGroup([
    m(1, '/g', { rel: 'cache/a.jpg' }),
    m(2, '/g', { rel: 'cache/b.jpg' }),
  ], rootOf);
  assert.equal(c.keepId, 1);
  assert.equal(byId(c)[2].suggested, true);
});

test('checkRemoval refuses the original when only generated copies would remain', () => {
  const original = m(1, '/g', { rel: 'original.jpg' });
  const thumb = m(2, '/egram-lib', { rel: '_thumbs/t.jpg' });
  assert.throws(() => checkRemoval(original, [original, thumb], rootOf), /generated files/);
  const extra = m(3, '/g', { rel: 'extra.jpg' });
  assert.doesNotThrow(() => checkRemoval(extra, [original, thumb, extra], rootOf));
});

// --- local near-duplicate trash entries --------------------------------------
// The copy kept in its place has other bytes, so the held file may be the
// last exact copy: retention never purges it, emptying never deletes it,
// and a manual permanent delete needs the owner's explicit near
// confirmation plus the named keeper verified again.

function nearFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-near-trash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = path.join(dir, 'lib');
  const imp = path.join(dir, 'import');
  const trashDir = path.join(dir, 'trash');
  for (const d of [lib, imp, trashDir]) fs.mkdirSync(d, { recursive: true });
  const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
  fs.writeFileSync(path.join(trashDir, 'held'), 'near original');
  fs.writeFileSync(path.join(lib, 'keep.jpg'), 'keeper bytes');
  const row = { id: 1, trash_name: 'held', at: 1, sha256: sha('near original'), root: lib, rel: 'gone.jpg', bytes: 13 };
  const purged = [];
  let meta = { keep_root: lib, keep_rel: 'keep.jpg', keep_sha256: sha('keeper bytes'), reason: 'Similar photo (near)' };
  let members = [];
  const store = {
    trashGet: (id) => (purged.includes(id) ? { ...row, purged_at: 2 } : row),
    trashPurged: (id) => (purged.push(id), 1),
    trashHeld: () => (purged.length ? [] : [row]),
    dupeMembers: () => members,
  };
  const roots = { [lib]: { owner: 'grabbit' }, [imp]: { owner: 'app', app: 'egram', import: true } };
  const trash = new DupeTrash({ store, trashDir, rootOf: (p) => roots[p] || null, keepOf: () => meta });
  return {
    dir, lib, imp, trashDir, row, purged, trash, sha,
    heldFile: path.join(trashDir, 'held'),
    setMeta: (m) => { meta = m; },
    setMembers: (m) => { members = m; },
  };
}

test('a local near entry deletes for good only with explicit near confirmation and an intact keeper', async (t) => {
  const fx = nearFixture(t);
  // Without the confirmation, and with anything but the boolean true, the
  // last exact copy stays.
  await assert.rejects(() => fx.trash.deletePermanently(1), /near duplicate.*no exact copy remains/);
  await assert.rejects(() => fx.trash.deletePermanently(1, { confirmNear: 'yes' }), /near duplicate.*no exact copy remains/);
  // Emptying the trash never carries the confirmation: refused and counted.
  const emptied = await fx.trash.emptyAll({ files: 1, bytes: 13 });
  assert.equal(emptied.files, 0);
  assert.equal(emptied.failed.length, 1);
  assert.match(emptied.failed[0].error, /near duplicate/);
  assert.ok(fs.existsSync(fx.heldFile));
  assert.deepEqual(fx.purged, []);
  // Confirmed, with the keeper still the recorded different file: it goes,
  // and the keeper stays untouched.
  const r = await fx.trash.deletePermanently(1, { confirmNear: true });
  assert.equal(r.bytes, 13);
  assert.ok(!fs.existsSync(fx.heldFile));
  assert.equal(fs.readFileSync(path.join(fx.lib, 'keep.jpg'), 'utf8'), 'keeper bytes');
  assert.deepEqual(fx.purged, [1]);
});

test('a confirmed near delete refuses when the keeper cannot be verified', async (t) => {
  const scenarios = [
    ['keeper changed', (fx) => fs.writeFileSync(path.join(fx.lib, 'keep.jpg'), 'tampered keeper'), /could not be verified.*bytes no longer match/],
    ['keeper gone', (fx) => fs.unlinkSync(path.join(fx.lib, 'keep.jpg')), /could not be verified.*missing/],
    ['keeper in an import folder', (fx) => {
      fs.writeFileSync(path.join(fx.imp, 'keep.jpg'), 'keeper bytes');
      fx.setMeta({ keep_root: fx.imp, keep_rel: 'keep.jpg', keep_sha256: fx.sha('keeper bytes'), reason: 'Similar photo (near)' });
    }, /could not be verified.*import folder/],
    ['keeper is a generated file', (fx) => {
      fs.mkdirSync(path.join(fx.lib, 'thumbs'));
      fs.writeFileSync(path.join(fx.lib, 'thumbs', 'keep.jpg'), 'keeper bytes');
      fx.setMeta({ keep_root: fx.lib, keep_rel: 'thumbs/keep.jpg', keep_sha256: fx.sha('keeper bytes'), reason: 'Similar photo (near)' });
    }, /could not be verified.*generated file/],
    ['keeper folder no longer scanned', (fx) => {
      fx.setMeta({ keep_root: path.join(fx.dir, 'nowhere'), keep_rel: 'keep.jpg', keep_sha256: fx.sha('keeper bytes'), reason: 'Similar photo (near)' });
    }, /could not be verified.*no longer scanned/],
    ['legacy entry without a recorded keeper', (fx) => {
      fx.setMeta({ reason: 'Similar video (similar)' });
    }, /could not be verified.*no kept copy was recorded/],
    ['metadata missing entirely', (fx) => fx.setMeta(null), /No other copy of this file could be verified/],
  ];
  for (const [name, setup, error] of scenarios) {
    const fx = nearFixture(t);
    setup(fx);
    await assert.rejects(() => fx.trash.deletePermanently(1, { confirmNear: true }), error, name);
    assert.ok(fs.existsSync(fx.heldFile), `${name}: the entry stays`);
    assert.deepEqual(fx.purged, [], name);
  }
});

test('retention purge never touches a due near entry and does not hash it', async (t) => {
  const fx = nearFixture(t);
  // An exact copy has turned up since, and a legacy near entry (reason
  // only, no recorded keeper) is due as well: neither is retention's to take.
  fs.writeFileSync(path.join(fx.lib, 'exact.jpg'), 'near original');
  fs.writeFileSync(path.join(fx.trashDir, 'held-legacy'), 'legacy original');
  fx.setMembers([{ root: fx.lib, rel: 'exact.jpg' }]);
  const legacy = { id: 2, trash_name: 'held-legacy', at: 1, sha256: fx.sha('legacy original'), root: fx.lib, rel: 'legacy-gone.jpg', bytes: 15 };
  const metas = new Map([
    [1, { keep_root: fx.lib, keep_rel: 'keep.jpg', keep_sha256: fx.sha('keeper bytes'), reason: 'Similar photo (near)' }],
    [2, { reason: 'Similar photo (similar)' }],
  ]);
  const rows = [fx.row, legacy];
  fx.trash.store.trashDue = () => rows.filter((r) => !fx.purged.includes(r.id));
  fx.trash.store.trashGet = (id) => rows.find((r) => r.id === id && !fx.purged.includes(r.id)) || null;
  fx.trash.keepOf = (id) => metas.get(id) || null;
  fx.trash.holdFn = () => 1000;
  fx.trash.now = () => 100000;
  const read = fs.createReadStream;
  let streams = 0;
  fs.createReadStream = (...args) => { streams++; return read(...args); };
  try {
    assert.equal(await fx.trash.purge(), 0, 'retention purges no near entry');
    // The auto guard in deleteRow itself refuses before any hashing too.
    await assert.rejects(() => fx.trash.deleteRow(fx.row, { auto: true }), /retention purge never deletes it/);
    assert.equal(streams, 0, 'a due near entry is not hashed at all');
  } finally {
    fs.createReadStream = read;
  }
  assert.ok(fs.existsSync(fx.heldFile));
  assert.ok(fs.existsSync(path.join(fx.trashDir, 'held-legacy')));
  assert.deepEqual(fx.purged, []);
  // Manually, the exact copy that remains is enough, with no near
  // confirmation needed: the exact-survivor path comes first.
  const r = await fx.trash.deletePermanently(1);
  assert.equal(r.bytes, 13);
  assert.ok(!fs.existsSync(fx.heldFile));
  assert.deepEqual(fx.purged, [1]);
});
