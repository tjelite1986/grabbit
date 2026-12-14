'use strict';
// The Smart Duplicate Manager service: groups, tabs, the keep choice, actions,
// batch, trash, merges, prevention, cache and references. Real files in temp
// folders, a real item store with dupes.db attached, a real DupeTrash; app
// adapters are plain stub objects (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const itemStore = require('../item-store');
const dupeStore = require('../dupe-store');
const { DupeScanner, planRoots } = require('../dupe-scan');
const { DupeTrash } = require('../dupe-trash');
const { DupeService, DupeError } = require('../dupe-service');
const { AdapterError } = require('../dupe-adapters');
const { kindOf, audienceOf, stricterAudience } = require('../dupe-classify');

const sha = (body) => crypto.createHash('sha256').update(body).digest('hex');
const write = (file, body, mtimeSec = null) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  if (mtimeSec != null) fs.utimesSync(file, mtimeSec, mtimeSec);
};
const ino = (file) => fs.statSync(file).ino;

function setup(t, { adapters = null, extra = [] } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupesvc-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = itemStore.open(path.join(dir, 'items.db'));
  t.after(() => s.close());
  const dx = dupeStore.attach(s.raw, path.join(dir, 'dupes.db'));
  const own = path.join(dir, 'own');
  const adult = path.join(dir, 'own18');
  const tik = path.join(dir, 'tik');
  const imp = path.join(dir, 'egram-import');
  const lib = path.join(dir, 'egram-lib');
  for (const d of [own, adult, tik, imp, lib]) fs.mkdirSync(d, { recursive: true });
  const candidates = [
    { path: own, label: 'Grabbit library', owner: 'grabbit' },
    { path: adult, label: 'Grabbit 18+ library', owner: 'grabbit', adult: true },
    { path: tik, label: 'TikShortis', owner: 'app', app: 'TikShortis' },
    { path: imp, label: 'egram import', owner: 'app', app: 'egram', importFor: lib },
    { path: lib, label: 'egram library', owner: 'app', app: 'egram' },
    ...extra,
  ];
  const rootOf = (p) => candidates.find((r) => r.path === p) || null;
  // Wired as server.js wires it: 3.0.4 metadata beside each trash row, and
  // local moves and merges journaled in dupes.db.
  const trash = new DupeTrash({
    store: s,
    trashDir: path.join(dir, 'trash'),
    rootOf,
    onRemoved: (id, row, info) => {
      const r = rootOf(row.root) || {};
      const k = info.keep || {};
      // As server.js records it: adult wins across the removed copy and the
      // keeper, by folder or by the item each is linked to.
      const itemAudience = (itemId) => {
        if (itemId == null) return null;
        const it = s.raw.prepare('SELECT audience FROM items WHERE id = ?').get(itemId);
        return it ? it.audience : null;
      };
      const audience = stricterAudience(
        audienceOf(r, itemAudience(row.item_id)),
        info.keep ? audienceOf(rootOf(k.root) || {}, itemAudience(k.item_id)) : 'unknown',
      );
      dx.putTrashMeta(id, {
        reason: info.reason || 'Identical copy', app: r.app || 'Grabbit', kind: kindOf(row.rel),
        audience, keep_root: k.root || null, keep_rel: k.rel || null,
        keep_sha256: k.sha256 || null,
      });
    },
    journal: {
      begin: (payload, by, op = 'trash') => dx.opBegin('grabbit', op, payload, by, Date.now()),
      end: (id, ok, error = null) => dx.opEnd(id, ok, { error }, Date.now()),
      note: (id, result) => dx.opNote(id, result),
      tx: (fn) => dx.tx(fn),
    },
    mergeOf: (id) => {
      const m = dx.trashMeta(id);
      return m && m.reason === 'merged' ? m : null;
    },
    keepOf: (id) => dx.trashMeta(id) || null,
  });
  const svc = new DupeService({ store: s, dx, roots: candidates, rootOf, trash, adapters: adapters || new Map(), log: () => {} });
  const scan = async () => {
    const sc = new DupeScanner({ store: s, roots: planRoots(candidates), mbPerSec: 1000, pauseMs: 0, log: () => {} });
    s.setSetting('dupes.scan.state', 'running');
    assert.equal(await sc.pass(), true);
    svc.invalidate();
    // As the list route does: the apps that can merge say which posts use each copy.
    await svc.refreshAppRefs();
  };
  return { dir, s, dx, own, adult, tik, imp, lib, candidates, rootOf, trash, svc, scan, trashDir: path.join(dir, 'trash') };
}

// The state of a folder: every file with its inode, size, mtime and bytes.
function snapshot(root) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const st = fs.lstatSync(p);
        out[path.relative(root, p)] = `${st.ino}:${st.size}:${st.mtimeMs}:${st.nlink}:${sha(fs.readFileSync(p))}`;
      }
    }
  };
  walk(root);
  return out;
}

// Records any write-capable fs call aimed under one of `roots`.
function guardWrites(t, roots) {
  const offences = [];
  const hit = (p) => typeof p === 'string' && roots.some((r) => p === r || p.startsWith(r + path.sep));
  const names = ['writeFile', 'writeFileSync', 'rename', 'renameSync', 'unlink', 'unlinkSync', 'rm', 'rmSync', 'link', 'linkSync',
    'mkdir', 'mkdirSync', 'copyFile', 'copyFileSync', 'symlink', 'symlinkSync', 'truncate', 'truncateSync', 'utimes', 'utimesSync',
    'appendFile', 'appendFileSync', 'chmod', 'chmodSync'];
  const restore = [];
  for (const mod of [fs, fs.promises]) {
    for (const n of names) {
      if (typeof mod[n] !== 'function') continue;
      const orig = mod[n];
      mod[n] = function patched(...args) {
        for (const a of args.slice(0, 2)) if (hit(String(a))) offences.push(`${n} ${a}`);
        return orig.apply(this, args);
      };
      restore.push(() => { mod[n] = orig; });
    }
  }
  const undo = () => { while (restore.length) restore.pop()(); };
  t.after(undo);
  return { offences, undo };
}

const exactGroup = (svc, body, tab = 'identical') => svc.list({ tab, status: 'all', adult: 'show', limit: 200 }).items.find((g) => g.key === `exact:${sha(body)}`);
const byName = (g) => Object.fromEntries(g.members.map((m) => [m.name, m]));
// The calls that change something in the app (lookups only read).
const changes = (ad) => ad.calls.filter((c) => c[0] !== 'lookup');

function stubAdapter(o = {}) {
  const calls = [];
  const ad = {
    id: o.id || 'tikshortis',
    app: o.app || 'TikShortis',
    caps: new Set(o.caps || ['lookup', 'link']),
    calls,
    ops: [],
    async opStatus(op) { calls.push(['opStatus', op]); return o.opStatus(op); },
    ready: () => (o.ready ? o.ready() : { ok: true }),
    async link(keep, drop, sha256, op) {
      calls.push(['link', keep, drop, sha256]);
      if (op) ad.ops.push(op);
      if (o.link) return o.link(keep, drop, sha256);
      const n = calls.filter((c) => c[0] === 'link').length;
      return { id: 100 + n, uid: String(100 + n).padStart(32, '0'), bytes: 1 };
    },
    async hold(rel, twin, sha256, op) {
      calls.push(['hold', rel, twin, sha256]);
      if (op) ad.ops.push(op);
      if (o.hold) return o.hold(rel, twin, sha256);
      const n = calls.filter((c) => c[0] === 'hold').length;
      return { id: 200 + n, uid: String(200 + n).padStart(32, '0'), bytes: 1 };
    },
    async deletePost(rel, sha256, op, survivor) {
      calls.push(survivor ? ['deletePost', rel, sha256, survivor] : ['deletePost', rel, sha256]);
      if (op) ad.ops.push(op);
      if (o.deletePost) return o.deletePost(rel, sha256, survivor);
      const n = calls.filter((c) => c[0] === 'deletePost').length;
      return { id: 300 + n, uid: `u${300 + n}`, bytes: 1, postId: 900 + n };
    },
    async holdImport(rel, sha256, survivor, op) {
      calls.push(['holdImport', rel, sha256, survivor]);
      if (op) ad.ops.push(op);
      if (o.holdImport) return o.holdImport(rel, sha256, survivor);
      const n = calls.filter((c) => c[0] === 'holdImport').length;
      return { ok: true, id: 400 + n, uid: `i${400 + n}`, bytes: 1, postId: null, state: 'held', kind: 'import', alreadyGone: false, survivor: { path: survivor.rel, sha256: survivor.sha256 } };
    },
    async restore(id) { calls.push(['restore', id]); return { id: Number(String(id).split(':')[0]) }; },
    async purge(id) { calls.push(['purge', id]); return { id: Number(String(id).split(':')[0]), bytes: 1 }; },
    async lookup(rels) {
      calls.push(['lookup', rels]);
      if (o.lookup) return o.lookup(rels);
      // By default every copy is one post's file.
      return new Map(rels.map((r) => [r, { path: r, role: 'video', refs: [{ type: 'clip', id: 1, label: '#1' }] }]));
    },
    async cache() { calls.push(['cache']); if (o.cache) return o.cache(); return null; },
    async cacheClean(dryRun) { calls.push(['cacheClean', dryRun]); return { removed: dryRun ? 0 : 2, dryRun }; },
    async call(method, route, body) { calls.push(['call', method, route, body]); return { ok: true }; },
    async cacheRebuild(body) { return ad.call('POST', 'cache/rebuild', body); },
  };
  return ad;
}

// --- app-owned roots ----------------------------------------------------------

test('a copy in an app library without an adapter is never touched, and says why and what to do', async (t) => {
  const { own, tik, svc, scan, trashDir } = setup(t);
  const body = 'shared clip bytes';
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  write(path.join(tik, 'c.mp4'), body, 3000);
  write(path.join(tik, 'd.mp4'), body, 4000);
  await scan();
  const before = snapshot(tik);
  const guard = guardWrites(t, [tik]);
  const g = exactGroup(svc, body);
  const m = byName(g);
  // The app's copy is the anchor; Grabbit's extra copies can go.
  assert.equal(g.keepId, m['c.mp4'].id);
  assert.equal(m['a.mp4'].action, 'trash');
  assert.equal(m['b.mp4'].action, 'trash');
  assert.equal(m['d.mp4'].action, null);
  assert.ok(m['d.mp4'].why);
  assert.match(m['d.mp4'].fix, /Remove it in TikShortis itself/);
  // The owner keeps a Grabbit copy: the app copies are refused, with reasons.
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['a.mp4'].id] });
  assert.deepEqual(r.done.map((x) => x.name), ['b.mp4']);
  assert.deepEqual(r.refused.map((x) => x.name).sort(), ['c.mp4', 'd.mp4']);
  for (const x of r.refused) assert.ok(x.error);
  assert.ok(r.refused.find((x) => x.name === 'd.mp4').fix);
  // A batch over everything (the group is reviewed now) moves only Grabbit's
  // remaining extra.
  // A filter selects (its dry run returns the keys) but never trashes.
  await assert.rejects(svc.batch({ filter: { tab: 'identical', status: 'all' }, action: 'trash_extras', dryRun: false, expect: { files: 1 } }), /cannot move copies/);
  const sel = await svc.batch({ filter: { tab: 'identical', status: 'all' }, action: 'trash_extras', dryRun: true });
  await assert.rejects(svc.batch({ keys: sel.keys, action: 'trash_extras', dryRun: false }), /Confirm how many/);
  const b = await svc.batch({ keys: sel.keys, action: 'trash_extras', dryRun: false, expect: { files: sel.files } });
  assert.equal(b.done, 1);
  guard.undo();
  assert.deepEqual(guard.offences, []);
  assert.deepEqual(snapshot(tik), before);
  assert.ok(!fs.existsSync(path.join(own, 'a.mp4')));
  assert.ok(!fs.existsSync(path.join(own, 'b.mp4')));
  assert.equal(fs.readdirSync(trashDir).length, 2);
});

test('an app copy goes only through its adapter, which keeps both posts; Grabbit writes nothing there', async (t) => {
  const dirs = {};
  const ad = stubAdapter();
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  Object.assign(dirs, ctx);
  adapters.set(ctx.tik, ad);
  const { tik, svc, scan, dx } = ctx;
  const body = 'tik twin';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  await scan();
  const before = snapshot(tik);
  const guard = guardWrites(t, [tik]);
  const g = exactGroup(svc, body);
  const m = byName(g);
  assert.equal(m['one.mp4'].recommended, true);
  assert.equal(m['two.mp4'].action, 'link');
  assert.equal(m['two.mp4'].linkTo, m['one.mp4'].id);
  // "Move extra copies to the trash" never links in an app as a side effect.
  const none = await svc.act(g.key, 'trash_extras');
  assert.deepEqual([none.done, none.refused], [[], []]);
  assert.deepEqual(changes(ad), []);
  const r = await svc.act(exactGroup(svc, body).key, 'merge');
  assert.equal(r.done.length, 1);
  assert.match(r.done[0].trash, /^a\d+$/);
  assert.deepEqual(changes(ad), [['link', 'one.mp4', 'two.mp4', sha(body)]]);
  assert.deepEqual(dx.opsRecent().map((o) => [o.op, o.state]), [['link', 'done']]);
  // The app holds the original; Grabbit holds the record and can ask it back.
  const list = svc.trashList({ adult: 'show' });
  assert.equal(list.total, 1);
  assert.equal(list.items[0].source, 'app');
  assert.equal(list.items[0].preview, false);
  const rr = await svc.trashRestore([list.items[0].id]);
  assert.equal(rr.done.length, 1);
  assert.deepEqual(changes(ad)[1], ['restore', `101:${'101'.padStart(32, '0')}`], 'the ref carries the uid');
  assert.equal(svc.trashList({ adult: 'show' }).total, 0);
  const again = await svc.trashRestore([list.items[0].id]);
  assert.match(again.refused[0].error, /Not in the trash/);
  guard.undo();
  assert.deepEqual(guard.offences, []);
  assert.deepEqual(snapshot(tik), before);
});

// TikShortis answers per copy: `posts` names the files a clip uses.
const tikLookup = (posts) => (rels) => new Map(rels.map((r) => [r, posts.includes(r)
  ? { path: r, role: 'video', refs: [{ type: 'clip', id: 5176, label: '#5176' }] }
  : { path: r, role: 'none', refs: [] }]));

test('a copy no post uses is an orphan candidate: never merged, never the copy to keep', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { tik, svc, scan, dx } = ctx;
  // As in the 2026-11-21 report: the older file is the orphan, so the quality
  // pick alone would keep it and merge the clip's file away.
  const body = 'orphan twin';
  write(path.join(tik, 'c', 'old-orphan.web.mp4'), body, 1000);
  write(path.join(tik, 'c', 'live.web.mp4'), body, 2000);
  const ad = stubAdapter({ lookup: tikLookup([path.join('c', 'live.web.mp4')]) });
  adapters.set(tik, ad);
  await scan();
  const before = snapshot(tik);
  const g = exactGroup(svc, body);
  const m = byName(g);
  assert.equal(g.keepId, m['live.web.mp4'].id, 'the copy a post uses is kept');
  assert.equal(m['live.web.mp4'].state, 'protected');
  assert.equal(m['old-orphan.web.mp4'].state, 'orphan');
  assert.equal(m['old-orphan.web.mp4'].action, null);
  assert.match(m['old-orphan.web.mp4'].why, /No TikShortis post uses this copy/);
  assert.ok(m['old-orphan.web.mp4'].fix);
  assert.equal(g.members.filter((x) => x.action).length, 0, 'nothing to merge or trash');
  // Merge and keep_selected refuse without asking the app to change anything.
  const r = await svc.act(g.key, 'merge');
  assert.deepEqual([r.done, r.refused], [[], []]);
  const k = await svc.act(g.key, 'keep_selected', { keep: [m['old-orphan.web.mp4'].id] });
  assert.equal(k.done.length, 0);
  assert.equal(k.refused.length, 1, 'the clip\'s file is refused, not merged into the orphan');
  assert.deepEqual(changes(ad), []);
  assert.deepEqual(dx.opsRecent(), []);
  assert.deepEqual(snapshot(tik), before);
});

test('an orphan with a live twin can be held by the app, only when the owner asks', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { tik, svc, scan, dx } = ctx;
  const body = 'orphan held';
  write(path.join(tik, 'c', 'old-orphan.web.mp4'), body, 1000);
  write(path.join(tik, 'c', 'live.web.mp4'), body, 2000);
  let posts = [path.join('c', 'live.web.mp4')];
  const ad = stubAdapter({ caps: ['lookup', 'link', 'opstatus', 'hold'], lookup: (rels) => tikLookup(posts)(rels) });
  adapters.set(tik, ad);
  await scan();
  const before = snapshot(tik);
  const g = exactGroup(svc, body);
  const planned = svc.findGroup(g.key);
  const m = byName(g);
  const o = m['old-orphan.web.mp4'];
  assert.equal(o.state, 'orphan');
  assert.equal(o.action, 'hold');
  assert.equal(o.holdTo, m['live.web.mp4'].id);
  assert.ok(!o.suggested, 'a hold is never suggested');
  assert.match(o.why, /can hold it in its trash/);
  // Neither merge nor trash_extras nor a batch touches it.
  assert.deepEqual((await svc.act(g.key, 'merge')).done, []);
  assert.deepEqual((await svc.act(g.key, 'trash_extras')).done, []);
  assert.deepEqual(changes(ad), []);
  // The app is asked again first: a post that appeared meanwhile keeps it.
  posts = [path.join('c', 'live.web.mp4'), path.join('c', 'old-orphan.web.mp4')];
  const r0 = await svc.applyGroup(svc.findGroup(g.key), 'hold', {});
  assert.equal(r0.done.length, 0);
  assert.match(r0.refused[0].error, /post uses old-orphan\.web\.mp4 now/);
  // And a twin that lost its post refuses too (the orphan may be the last copy).
  // (Against the plan from before: the fresh answer above already took the
  // hold off the current one.)
  assert.equal(byName(exactGroup(svc, body))['old-orphan.web.mp4'].action, null);
  posts = [];
  const r1 = await svc.applyGroup(planned, 'hold', {});
  assert.match(r1.refused[0].error, /may be the last copy/);
  assert.deepEqual(changes(ad), []);
  assert.deepEqual(dx.opsRecent(), []);
  posts = [path.join('c', 'live.web.mp4')];
  svc.invalidate();
  await svc.refreshAppRefs();
  const r = await svc.act(g.key, 'hold');
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0].held, true);
  assert.deepEqual(changes(ad), [['hold', path.join('c', 'old-orphan.web.mp4'), path.join('c', 'live.web.mp4'), sha(body)]]);
  assert.match(ad.ops[0], /^[0-9a-f]{32}$/, 'the hold carried an op key');
  const held = dx.appTrashHeld();
  assert.equal(held.length, 1);
  assert.equal(held[0].reason, 'Held in the app (no post used it)');
  assert.equal(held[0].keep_rel, path.join('c', 'live.web.mp4'));
  const entry = svc.trashList().items.find((x) => x.id === r.done[0].trash);
  assert.ok(entry, 'listed in the trash');
  assert.equal(entry.merged, false);
  // Grabbit itself never wrote to the app's folder (the stub app did nothing).
  assert.deepEqual(snapshot(tik), before);
});

test('a hold whose answer was lost is resolved with its op key', async (t) => {
  const adapters = new Map();
  const { tik, svc, scan, dx } = setup(t, { adapters });
  const body = 'orphan hold resolve';
  write(path.join(tik, 'a.web.mp4'), body, 1000);
  write(path.join(tik, 'b.web.mp4'), body, 2000);
  let clock = 1_000_000;
  svc.now = () => clock;
  let answer = null;
  const ad = stubAdapter({
    caps: ['lookup', 'link', 'opstatus', 'hold'],
    lookup: tikLookup(['b.web.mp4']),
    hold: () => { throw new AdapterError('TikShortis stopped answering half way', { status: 424, stalled: true }); },
    opStatus: (op) => answer(op),
  });
  adapters.set(tik, ad);
  await scan();
  const r = await svc.act(exactGroup(svc, body).key, 'hold');
  assert.equal(r.done.length, 0);
  clock += 3 * 60 * 1000;
  const [u] = svc.trashList().unfinished;
  assert.equal(u.op, 'hold');
  assert.equal(u.canResolve, true);
  assert.match(u.what, /Hold a\.web\.mp4/);
  answer = (op) => ({ op, found: true, inProgress: false, id: 7, uid: 'e'.repeat(32), bytes: 16, state: 'pending', stopped: true, posts: [] });
  await assert.rejects(svc.resolveOp(u.id, 'owner'), /stopped part way through this hold/);
  answer = (op) => ({ op, found: true, inProgress: false, id: 7, uid: 'e'.repeat(32), bytes: 16, state: 'linked', posts: [] });
  const res = await svc.resolveOp(u.id, 'owner');
  assert.equal(res.outcome, 'held');
  const held = dx.appTrashHeld();
  assert.equal(held.length, 1);
  assert.equal(held[0].ref, `7:${'e'.repeat(32)}`);
  assert.equal(held[0].reason, 'Held in the app (no post used it)');
});

test('without an answer from the app nothing is merged, and the copies are protected', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { tik, svc, scan } = ctx;
  const body = 'unanswered twin';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  const ad = stubAdapter({ lookup: () => { throw new AdapterError('TikShortis is not reachable right now'); } });
  adapters.set(tik, ad);
  await scan();
  const m = byName(exactGroup(svc, body));
  assert.equal(m['two.mp4'].action, null);
  assert.equal(m['two.mp4'].state, 'protected');
  assert.match(m['two.mp4'].why, /has not said yet/);
  const r = await svc.act(exactGroup(svc, body).key, 'merge');
  assert.deepEqual(r.done, []);
  assert.deepEqual(changes(ad), []);
  // An answer that leaves a copy out is no answer for that copy.
  adapters.set(tik, stubAdapter({ lookup: (rels) => new Map(rels.filter((x) => x === 'one.mp4').map((x) => [x, { path: x, role: 'video', refs: [{ type: 'clip', id: 1 }] }])) }));
  svc.invalidate();
  await svc.refreshAppRefs();
  assert.equal(byName(exactGroup(svc, body))['two.mp4'].state, 'protected');
});

test('a merge asks the app again right before it runs and refuses a copy that lost its post', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { tik, svc, scan, dx } = ctx;
  const body = 'post deleted meanwhile';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  let posts = ['one.mp4', 'two.mp4'];
  const ad = stubAdapter({ lookup: (rels) => tikLookup(posts)(rels) });
  adapters.set(tik, ad);
  await scan();
  const g = exactGroup(svc, body);
  assert.equal(byName(g)['two.mp4'].state, 'merge');
  // The plan rests on an answer up to REFS_TTL_MS old; the post goes meanwhile.
  posts = ['one.mp4'];
  const r = await svc.applyGroup(svc.findGroup(g.key), 'merge', {});
  assert.equal(r.done.length, 0);
  assert.match(r.refused[0].error, /No TikShortis post uses two\.mp4/);
  assert.deepEqual(changes(ad), []);
  assert.deepEqual(dx.opsRecent(), []);
  // The fresh answer reached the plan.
  assert.equal(byName(exactGroup(svc, body))['two.mp4'].state, 'orphan');
});

test('an app answer is dropped when the file changes', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { tik, svc, scan } = ctx;
  const body = 'answer per inode';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  adapters.set(tik, stubAdapter({ lookup: tikLookup(['one.mp4']) }));
  await scan();
  assert.equal(byName(exactGroup(svc, body))['two.mp4'].state, 'orphan');
  const two = svc.findGroup(`exact:${sha(body)}`).members.find((x) => x.name === 'two.mp4');
  assert.equal(svc.appRefsFor(two).used, 0);
  assert.equal(svc.appRefsFor({ ...two, ino: two.ino + 1 }), null, 'another inode');
  assert.equal(svc.appRefsFor({ ...two, mtime_ms: two.mtime_ms + 1 }), null, 'rewritten in place');
  const now = svc.now;
  svc.now = () => now() + 11 * 60 * 1000;
  assert.equal(svc.appRefsFor(two), null, 'too old');
  svc.now = now;
});

test('an adapter that is not ready or refuses leaves the app copy and records nothing in app trash', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { tik, svc, scan, dx } = ctx;
  const body = 'tik twin 2';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  await scan();
  const notReady = stubAdapter({ ready: () => ({ ok: false, why: 'TikShortis is not connected', fix: 'Set the URL.' }) });
  adapters.set(tik, notReady);
  svc.invalidate();
  let m = byName(exactGroup(svc, body));
  assert.equal(m['two.mp4'].action, null);
  assert.equal(m['two.mp4'].why, 'TikShortis is not connected');
  assert.equal(m['two.mp4'].fix, 'Set the URL.');
  let r = await svc.act(exactGroup(svc, body).key, 'trash_extras');
  assert.deepEqual(r.done, []);
  assert.deepEqual(notReady.calls, []);
  const refusing = stubAdapter({ link: () => { throw new AdapterError('TikShortis refused', { fix: 'Check the app.' }); } });
  adapters.set(tik, refusing);
  svc.invalidate();
  await svc.refreshAppRefs();
  m = byName(exactGroup(svc, body));
  assert.equal(m['two.mp4'].action, 'link');
  r = await svc.act(exactGroup(svc, body).key, 'merge');
  assert.deepEqual(r.done, []);
  assert.equal(r.refused[0].error, 'TikShortis refused');
  assert.equal(r.refused[0].fix, 'Check the app.');
  assert.deepEqual(dx.appTrashHeld(), []);
  assert.deepEqual(dx.opsRecent().map((o) => o.state), ['failed']);
  // An app that stops answering half way may have done the link: the journal
  // row stays pending and the trash page lists it until the owner checked it.
  let clock = 1_000_000;
  svc.now = () => clock;
  const stalled = stubAdapter({ link: () => { throw new AdapterError('TikShortis stopped answering half way', { status: 424, stalled: true }); } });
  adapters.set(tik, stalled);
  svc.invalidate();
  r = await svc.act(exactGroup(svc, body).key, 'merge');
  assert.match(r.refused[0].error, /half way/);
  assert.deepEqual(dx.opsRecent().map((o) => o.state), ['pending', 'failed']);
  assert.deepEqual(svc.trashList().unfinished, [], 'a call that may still be running is not listed');
  clock += 3 * 60 * 1000;
  const [u] = svc.trashList().unfinished;
  assert.equal(u.app, 'TikShortis');
  assert.equal(u.what, 'Share two.mp4 with one.mp4');
  assert.match(u.check, /Open two\.mp4 in TikShortis/);
  assert.deepEqual(svc.opChecked(u.id, 'owner'), { checked: u.id });
  assert.deepEqual(svc.trashList().unfinished, []);
  assert.throws(() => svc.opChecked(u.id, 'owner'), (e) => e.status === 404);
  assert.deepEqual(dx.appTrashHeld(), []);
  assert.ok(fs.existsSync(path.join(tik, 'two.mp4')));
  // Round 5: an app that says it may have merged names its held entry; the
  // pending row keeps that reference for the owner's check.
  const ref = `9:${'c'.repeat(32)}`;
  adapters.set(tik, stubAdapter({ link: () => { throw new AdapterError('Merged, but not confirmed on disk', { status: 424, stalled: true, appRef: ref }); } }));
  svc.invalidate();
  await svc.act(exactGroup(svc, body).key, 'merge');
  clock += 3 * 60 * 1000;
  const [u2] = svc.trashList().unfinished;
  assert.equal(u2.appRef, ref);
  assert.ok(u2.check.includes(`held entry ${ref}`));
});

test('a copy in an app import folder is never moved by Grabbit, even when the library already has it', async (t) => {
  const { own, imp, lib, svc, scan } = setup(t);
  const body = 'imported bytes';
  write(path.join(imp, 'new.mp4'), body, 1000);
  write(path.join(lib, 'creator', 'post.mp4'), body, 2000);
  const other = 'waiting bytes';
  write(path.join(imp, 'waiting.mp4'), other, 1000);
  write(path.join(own, 'waiting.mp4'), other, 2000);
  await scan();
  const before = { imp: snapshot(imp), lib: snapshot(lib) };
  const guard = guardWrites(t, [imp, lib]);
  const spent = byName(exactGroup(svc, body));
  assert.equal(spent['new.mp4'].action, null);
  assert.match(spent['new.mp4'].why, /import folder/);
  assert.ok(spent['new.mp4'].fix);
  const waiting = byName(exactGroup(svc, other));
  assert.equal(waiting['waiting.mp4'] && waiting['waiting.mp4'].action, null);
  const sel = await svc.batch({ filter: { tab: 'identical' }, action: 'trash_extras', dryRun: true });
  const b = await svc.batch({ keys: sel.keys, action: 'trash_extras', dryRun: false, expect: { files: sel.files } });
  assert.equal(b.done, 0);
  for (const g of [exactGroup(svc, body), exactGroup(svc, other)]) {
    const ids = g.members.map((x) => x.id);
    const r = await svc.act(g.key, 'keep_selected', { keep: [ids[ids.length - 1]] });
    assert.deepEqual(r.done, []);
  }
  guard.undo();
  assert.deepEqual(guard.offences, []);
  assert.deepEqual({ imp: snapshot(imp), lib: snapshot(lib) }, before);
  assert.ok(fs.existsSync(path.join(own, 'waiting.mp4')), 'the only lasting copy stays');
});

test('an 18+ Grabbit copy is never merged into a general app copy', async (t) => {
  const { adult, tik, svc, scan } = setup(t);
  const body = 'adult and app';
  write(path.join(tik, 'clip.mp4'), body, 1000);
  write(path.join(adult, 'clip.mp4'), body, 2000);
  await scan();
  const g = exactGroup(svc, body);
  const m = g.members.find((x) => x.audience === 'adult');
  assert.equal(m.action, null);
  assert.match(m.why, /18\+ copy is never merged/);
  assert.equal(g.crossesAudience, true);
  // Hidden by default.
  const hidden = svc.list({ tab: 'identical', status: 'all' });
  assert.equal(hidden.total, 0);
  assert.equal(hidden.hiddenAdult, 1);
  assert.equal((await svc.act(g.key, 'trash_extras')).done.length, 0);
  assert.ok(fs.existsSync(path.join(adult, 'clip.mp4')));
});

// --- hard links -----------------------------------------------------------------

test('two names of one inode are one stored copy and never offered for deletion as a duplicate of themselves', async (t) => {
  const { own, svc, scan, trash } = setup(t);
  const body = 'stored once';
  write(path.join(own, 'a.mp4'), body, 1000);
  fs.linkSync(path.join(own, 'a.mp4'), path.join(own, 'a-again.mp4'));
  await scan();
  const g = exactGroup(svc, body);
  assert.equal(g.files, 2);
  assert.equal(g.stored, Buffer.byteLength(body), 'one inode, one stored copy');
  assert.equal(g.reclaim, 0);
  assert.equal(g.deletable, false);
  const other = g.members.find((x) => !x.recommended);
  assert.equal(other.action, null);
  assert.match(other.why, /Already stored once/);
  const dry = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: true });
  assert.equal(dry.files, 0);
  assert.equal(dry.bytes, 0);
  assert.deepEqual(dry.blocked, [], 'a hard link is not reported as blocked');
  assert.deepEqual((await svc.act(g.key, 'trash_extras')).done, []);
  const ks = await svc.act(g.key, 'keep_selected', { keep: [other.id] });
  assert.deepEqual(ks.done, []);
  await assert.rejects(trash.mergeLocal(other.id, g.keepId), /Already stored once/);
  assert.ok(fs.existsSync(path.join(own, 'a.mp4')));
  assert.ok(fs.existsSync(path.join(own, 'a-again.mp4')));
  assert.equal(svc.overview().identical.duplicateBytes, 0);
});

test('two hard-linked names count as one copy towards the space a removal frees', {
}, async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'twice linked, once copied';
  const n = Buffer.byteLength(body);
  write(path.join(own, 'keep.mp4'), body, 1000);
  write(path.join(own, 'x.mp4'), body, 5000);
  fs.linkSync(path.join(own, 'x.mp4'), path.join(own, 'y.mp4'));
  await scan();
  const g = exactGroup(svc, body);
  assert.equal(g.members.find((x) => x.recommended).name, 'keep.mp4');
  assert.equal(g.stored, 2 * n);
  const dry = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: true });
  assert.equal(dry.files, 2);
  // Both names go, but they free one stored copy, not two.
  assert.equal(g.reclaim, n);
  assert.equal(dry.bytes, n);
});

// --- keep choice, tabs, review states --------------------------------------------

test('groups, tabs and review states', async (t) => {
  const { own, svc, scan, s } = setup(t);
  write(path.join(own, 'v1.mp4'), 'video bytes', 2000);
  write(path.join(own, 'v2.mp4'), 'video bytes', 1000);
  write(path.join(own, 'thumbs', 't1.jpg'), 'thumb bytes');
  write(path.join(own, 'thumbs', 't2.jpg'), 'thumb bytes');
  write(path.join(own, 'solo.mp4'), 'unique');
  await scan();
  const ident = svc.list({ tab: 'identical' });
  assert.equal(ident.total, 1);
  const g = ident.items[0];
  assert.equal(g.key, `exact:${sha('video bytes')}`);
  assert.equal(g.members.find((m) => m.recommended).name, 'v2.mp4', 'the oldest copy is kept');
  assert.equal(svc.list({ tab: 'cache' }).total, 1, 'two identical thumbnails sit in the cache tab');
  assert.equal(svc.list({ tab: 'bogus' }).tab, 'identical');
  await assert.rejects(svc.act(g.key, 'nonsense'), DupeError);
  await assert.rejects(svc.act('exact:nope', 'ignore'), (e) => e.status === 404);
  await assert.rejects(svc.act(g.key, 'keep_selected', { keep: [] }), /at least one/);
  await assert.rejects(svc.act(g.key, 'keep_selected', { keep: [99999] }), /not in this group/);
  assert.deepEqual(await svc.act(g.key, 'ignore'), { ok: true, status: 'ignored' });
  assert.equal(svc.list({ tab: 'identical' }).total, 0);
  assert.equal(svc.list({ tab: 'identical', status: 'ignored' }).total, 1);
  await svc.act(g.key, 'reopen');
  assert.equal(svc.list({ tab: 'identical' }).total, 1);
  // Keep both on an exact group acknowledges it in items.db for exactly these members.
  await svc.act(g.key, 'keep_both');
  assert.equal(svc.findGroup(g.key).status, 'known');
  assert.equal(s.dupeGroups({ state: 'acked' }).total, 1);
  await svc.act(g.key, 'reopen');
  assert.equal(s.dupeGroups({ state: 'acked' }).total, 0);
  assert.equal(svc.findGroup(g.key).status, 'open');
  // One destructive operation at a time.
  svc.busy = 'something';
  await assert.rejects(svc.act(g.key, 'trash_extras'), (e) => e.status === 409);
  svc.busy = null;
  // A batch summary that no longer matches is refused and moves nothing.
  await assert.rejects(svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: false, expect: { files: 5 } }), (e) => e.status === 409);
  assert.ok(fs.existsSync(path.join(own, 'v1.mp4')));
});

// --- trash ------------------------------------------------------------------------

test('trash: extras move, the kept copy stays, restore works, nothing is deleted unless asked', async (t) => {
  const { own, svc, scan, trash, trashDir, s } = setup(t);
  const body = 'three copies';
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  write(path.join(own, 'sub', 'c.mp4'), body, 3000);
  await scan();
  const g = exactGroup(svc, body);
  const keepIno = ino(path.join(own, 'a.mp4'));
  const r = await svc.act(g.key, 'trash_extras', { by: 'owner' });
  assert.equal(r.done.length, 2);
  assert.equal(fs.readFileSync(path.join(own, 'a.mp4'), 'utf8'), body);
  assert.equal(ino(path.join(own, 'a.mp4')), keepIno);
  assert.ok(!fs.existsSync(path.join(own, 'b.mp4')));
  assert.ok(!fs.existsSync(path.join(own, 'sub', 'c.mp4')));
  assert.equal(fs.readdirSync(trashDir).length, 2);
  const list = svc.trashList();
  assert.equal(list.total, 2);
  assert.ok(list.items.every((x) => x.reason === 'Identical copy' && x.source === 'grabbit'));
  // The hourly purge with the default hold deletes nothing fresh.
  assert.equal(await trash.purge(), 0);
  assert.equal(await svc.purgeAppTrash(), 0);
  assert.equal(await svc.purgeGrabbitTrash(), 0);
  assert.equal(fs.readdirSync(trashDir).length, 2);
  // Restore puts the copy back at its own name.
  const cEntry = list.items.find((x) => x.name === 'c.mp4');
  const rr = await svc.trashRestore([cEntry.id], 'owner');
  assert.deepEqual(rr.done.map((x) => x.rel), [path.join('sub', 'c.mp4')]);
  assert.equal(fs.readFileSync(path.join(own, 'sub', 'c.mp4'), 'utf8'), body);
  assert.equal(svc.trashList().total, 1);
  // Emptying with a stale confirmation deletes nothing.
  await assert.rejects(svc.trashEmpty({ files: 2, bytes: 0 }), (e) => e.status === 409);
  assert.equal(fs.readdirSync(trashDir).length, 1);
  await assert.rejects(svc.trashRestore(['x1']).then((o) => { if (o.refused.length) throw new Error(o.refused[0].error); }), /Not a trash entry/);
  // Deleted for good only when asked.
  const left = svc.trashList().items[0];
  const del = await svc.trashDelete([left.id], 'owner');
  assert.equal(del.done, 1);
  assert.equal(del.bytes, Buffer.byteLength(body));
  assert.deepEqual(fs.readdirSync(trashDir), []);
  assert.equal(svc.trashList().total, 0);
  assert.ok(fs.existsSync(path.join(own, 'a.mp4')));
  assert.equal(s.raw.pragma('main.user_version', { simple: true }), itemStore.SCHEMA_VERSION);
});

test('restore never overwrites a newer file in the copy\'s place', async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'restore beside';
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  await scan();
  await svc.act(exactGroup(svc, body).key, 'trash_extras');
  write(path.join(own, 'b.mp4'), 'a newer file');
  const id = svc.trashList().items[0].id;
  const r = await svc.trashRestore([id]);
  assert.equal(r.done[0].renamed, true);
  assert.equal(fs.readFileSync(path.join(own, 'b.mp4'), 'utf8'), 'a newer file');
  assert.equal(fs.readFileSync(path.join(own, 'b (restored).mp4'), 'utf8'), body);
});

// --- merge ---------------------------------------------------------------------------

test('merge stores two item-linked copies once, keeps both names working, and can be undone', async (t) => {
  const { own, svc, scan, s, trashDir } = setup(t);
  const body = 'linked twice';
  s.upsert({ key: 'id:x:1', filename: 'a.mp4', creator: 'ann' });
  s.upsert({ key: 'id:x:2', filename: 'b.mp4', creator: 'bob' });
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  await scan();
  const g = exactGroup(svc, body);
  const m = byName(g);
  assert.equal(m['a.mp4'].recommended, true);
  assert.equal(m['b.mp4'].action, 'merge', 'each is the only copy of its item, so it is merged, not trashed');
  const origB = ino(path.join(own, 'b.mp4'));
  const r = await svc.act(g.key, 'merge', { by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0].merged, true);
  assert.equal(ino(path.join(own, 'b.mp4')), ino(path.join(own, 'a.mp4')), 'one stored file, two names');
  assert.equal(fs.readFileSync(path.join(own, 'b.mp4'), 'utf8'), body);
  const entry = svc.trashList().items[0];
  assert.equal(entry.merged, true);
  assert.equal(ino(path.join(trashDir, fs.readdirSync(trashDir)[0])), origB, 'the original waits in the trash');
  // A new scan sees one stored copy.
  await scan();
  const after = exactGroup(svc, body);
  assert.equal(after.stored, Buffer.byteLength(body));
  assert.match(byName(after)['b.mp4'].why, /Already stored once/);
  // Undo: the link goes and the original comes back under its own name.
  const rr = await svc.trashRestore([entry.id]);
  assert.equal(rr.done[0].renamed, false);
  assert.equal(ino(path.join(own, 'b.mp4')), origB);
  assert.notEqual(ino(path.join(own, 'a.mp4')), origB);
  assert.equal(fs.readFileSync(path.join(own, 'a.mp4'), 'utf8'), body);
});

test('restoring a merge checks the folder before it changes anything: a symlinked folder keeps its file', async (t) => {
  const { own, svc, scan, s } = setup(t);
  const body = 'merged under a folder';
  s.upsert({ key: 'id:x:11', filename: 'a.mp4', creator: 'ann' });
  s.upsert({ key: 'id:x:12', filename: 'b.mp4', creator: 'bob' });
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'sub', 'b.mp4'), body, 2000);
  await scan();
  const g = exactGroup(svc, body);
  const r = await svc.act(g.key, 'merge', { by: 'owner' });
  assert.equal(r.done.length, 1);
  const entry = svc.trashList().items[0];
  // The folder is swapped for a symlink to a folder holding the same link.
  fs.renameSync(path.join(own, 'sub'), path.join(own, 'sub-real'));
  fs.symlinkSync(path.join(own, 'sub-real'), path.join(own, 'sub'));
  const rr = await svc.trashRestore([entry.id]);
  assert.equal(rr.done.length, 0);
  assert.match(rr.refused[0].error, /symlink/);
  assert.equal(ino(path.join(own, 'sub-real', 'b.mp4')), ino(path.join(own, 'a.mp4')), 'the link behind the symlink is untouched');
  assert.equal(svc.trashList().total, 1, 'the original still waits in the trash');
});

test('merge refuses a kept copy outside Grabbit\'s folders', async (t) => {
  const { own, tik, svc, scan, trash } = setup(t);
  const body = 'merge across';
  write(path.join(tik, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  await scan();
  const m = byName(exactGroup(svc, body));
  await assert.rejects(trash.mergeLocal(m['b.mp4'].id, m['a.mp4'].id), /TikShortis owns/);
  assert.ok(fs.existsSync(path.join(own, 'b.mp4')));
});

// --- similar matches -------------------------------------------------------------------

test('similar photo matches are review-only: no action or batch removes them for the owner', async (t) => {
  const { own, tik, svc, scan, dx } = setup(t);
  write(path.join(own, 'p1.jpg'), 'picture one', 1000);
  write(path.join(own, 'p2.jpg'), 'picture two', 2000);
  write(path.join(tik, 'p3.mp4'), 'clip three', 1000);
  write(path.join(own, 'p4.mp4'), 'clip four', 2000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'similar', score: 0.93, members: [{ sha256: sha('picture one'), score: 1 }, { sha256: sha('picture two'), score: 0.93 }] }]);
  dx.replaceGroups('video', [{ match: 'reencoded', score: 0.9, members: [{ sha256: sha('clip three'), score: 1 }, { sha256: sha('clip four'), score: 0.9 }] }]);
  svc.invalidate();
  const before = { own: snapshot(own), tik: snapshot(tik) };
  const photos = svc.list({ tab: 'photos' });
  assert.equal(photos.total, 1);
  const g = photos.items[0];
  for (const m of g.members) assert.equal(m.suggested, false, 'a near match is never chosen for the owner');
  const videos = svc.list({ tab: 'videos' }).items[0];
  assert.equal(videos.members.find((m) => m.owner === 'app').action, null);
  await assert.rejects(svc.act(g.key, 'trash_extras'), /never removed for you/);
  await assert.rejects(svc.act(g.key, 'merge'), /never removed for you/);
  for (const filter of [{ tab: 'photos' }, { tab: 'videos' }]) {
    const dry = await svc.batch({ filter, action: 'trash_extras', dryRun: true });
    assert.equal(dry.files, 0);
    assert.equal(dry.similarSkipped, 1);
    const real = await svc.batch({ keys: dry.keys, action: 'trash_extras', dryRun: false, expect: { files: dry.files } });
    assert.equal(real.done, 0);
  }
  const all = await svc.batch({ keys: [g.key, videos.key], action: 'trash_extras', dryRun: false, expect: { files: 0 } });
  assert.equal(all.done, 0);
  assert.deepEqual({ own: snapshot(own), tik: snapshot(tik) }, before);
  // Keep both records the pair as different, so it is not offered again.
  await svc.act(g.key, 'keep_both');
  assert.equal(dx.decision(sha('picture one'), sha('picture two')), 'different');
  await svc.act(g.key, 'reopen');
  assert.equal(dx.decision(sha('picture one'), sha('picture two')), null);
  // Only the owner's explicit choice moves a similar copy, and only to the trash.
  const keep = g.members.find((m) => m.recommended);
  const r = await svc.act(g.key, 'keep_selected', { keep: [keep.id] });
  assert.equal(r.done.length, 1);
  const entry = svc.trashList().items[0];
  assert.match(entry.reason, /Similar photo/);
  await svc.trashRestore([entry.id]);
  assert.ok(fs.existsSync(path.join(own, 'p1.jpg')) && fs.existsSync(path.join(own, 'p2.jpg')));
});

// --- prevention ------------------------------------------------------------------------

test('prevention reviews a finished download\'s duplicate and never marks the job downloaded', async (t) => {
  const { own, svc, scan, s, dx } = setup(t);
  const body = 'already here';
  write(path.join(own, 'old.mp4'), body, 1000);
  await scan();
  const abs = path.join(own, 'new.mp4');
  write(abs, body);
  const items = s.counts().items;
  const job = { id: 'job-1', status: 'failed', saved: false, error: 'boom', savedPaths: [abs] };
  const frozen = JSON.parse(JSON.stringify(job));
  const seen = [];
  svc.onJobDuplicate = (j, hit) => seen.push([j, hit]);
  const findings = await svc.checkSaved(job);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].match, 'exact');
  assert.equal(findings[0].action, 'review');
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], job);
  assert.deepEqual(job, frozen, 'the job keeps its failed status and is not marked saved');
  assert.equal(s.counts().items, items, 'no item is recorded as downloaded');
  assert.equal(s.getByFilename('new.mp4'), null);
  assert.ok(fs.existsSync(abs), 'review leaves the new file alone');
  const log = dx.preventionForJob('job-1');
  assert.equal(log.length, 1);
  assert.equal(log[0].other_rel, 'old.mp4');
  // A file with no twin is no finding; prevention switched off checks nothing.
  write(path.join(own, 'fresh.mp4'), 'brand new');
  assert.deepEqual(await svc.checkSaved({ id: 'job-2', savedPaths: [path.join(own, 'fresh.mp4')] }), []);
  svc.setCfg({ prevention: { enabled: false } });
  assert.equal(await svc.checkSaved(job), null);
});

test('prevention skip moves a new Grabbit copy to the trash (restorable) and keeps the existing one', async (t) => {
  const { own, svc, scan, trashDir } = setup(t);
  const body = 'skip me';
  write(path.join(own, 'old.mp4'), body, 1000);
  await scan();
  svc.setCfg({ prevention: { exact: 'skip' } });
  const abs = path.join(own, 'dl', 'new.mp4');
  write(abs, body);
  // While the owner's restore or delete holds the lock, the new copy stays.
  svc.busy = 'restore';
  const [held] = await svc.checkSaved({ id: 'j0', status: 'done', savedPaths: [abs] });
  svc.busy = null;
  assert.equal(held.action, 'review');
  assert.match(held.detail, /another duplicate operation/);
  assert.ok(fs.existsSync(abs));
  const [hit] = await svc.checkSaved({ id: 'j', status: 'done', savedPaths: [abs] });
  assert.equal(hit.action, 'skip');
  assert.ok(!fs.existsSync(abs));
  assert.equal(fs.readFileSync(path.join(own, 'old.mp4'), 'utf8'), body);
  assert.equal(fs.readdirSync(trashDir).length, 1);
  const entry = svc.trashList().items[0];
  await svc.trashRestore([entry.id]);
  assert.equal(fs.readFileSync(abs, 'utf8'), body);
});

test('prevention link stores a new Grabbit copy once, with the existing file', async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'link me';
  write(path.join(own, 'old.mp4'), body, 1000);
  await scan();
  svc.setCfg({ prevention: { exact: 'link' } });
  const abs = path.join(own, 'new.mp4');
  write(abs, body);
  const [hit] = await svc.checkSaved({ id: 'j', savedPaths: [abs] });
  assert.equal(hit.action, 'link');
  assert.equal(ino(abs), ino(path.join(own, 'old.mp4')));
  assert.deepEqual(fs.readdirSync(own).sort(), ['new.mp4', 'old.mp4'], 'no temp file left behind');
});

// Round 8: the stage is hashed asynchronously; a file put at the stage name
// meanwhile is never renamed over the download, and is not removed either.
test('prevention link refuses a stage replaced while it is hashed', async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'link me too';
  write(path.join(own, 'old.mp4'), body, 1000);
  await scan();
  svc.setCfg({ prevention: { exact: 'link' } });
  const abs = path.join(own, 'new.mp4');
  write(abs, body);
  const before = ino(abs);
  const crs = fs.createReadStream;
  let intruder = null;
  fs.createReadStream = (p, ...rest) => {
    const rs = crs(p, ...rest);
    if (String(p).includes('.dedupe-') && !intruder) {
      rs.on('open', () => { fs.writeFileSync(`${p}.x`, body); fs.renameSync(`${p}.x`, p); intruder = String(p); });
    }
    return rs;
  };
  let hit;
  try {
    [hit] = await svc.checkSaved({ id: 'j', savedPaths: [abs] });
  } finally {
    fs.createReadStream = crs;
  }
  assert.ok(intruder, 'the stage was replaced during the hash');
  assert.equal(hit.action, 'review');
  assert.match(hit.detail, /changed while it was checked/);
  assert.equal(ino(abs), before, 'the download is untouched');
  assert.ok(fs.existsSync(intruder), "the stage name now holds someone else's file, which stays");
  fs.unlinkSync(intruder);
});

test('prevention never skips or links a new file in an app folder: it is a post of its own', async (t) => {
  const { own, tik, svc, scan, trashDir } = setup(t);
  const body = 'app post';
  write(path.join(own, 'old.mp4'), body, 1000);
  await scan();
  for (const exact of ['skip', 'link']) {
    svc.setCfg({ prevention: { exact, perApp: { TikShortis: { exact } } } });
    const abs = path.join(tik, `new-${exact}.mp4`);
    write(abs, body);
    const before = snapshot(tik);
    const [hit] = await svc.checkSaved({ id: `j-${exact}`, savedPaths: [abs] });
    assert.equal(hit.action, 'review');
    assert.match(hit.detail, /post of its own/);
    assert.deepEqual(snapshot(tik), before);
  }
  assert.ok(!fs.existsSync(trashDir) || fs.readdirSync(trashDir).length === 0);
});

test('prevention anchors skip/link on the original, not a cache copy scanned first', async (t) => {
  for (const exact of ['skip', 'link']) {
    const { own, svc, scan, dx, trashDir } = setup(t);
    const body = `anchored ${exact}`;
    const cache = path.join(own, 'cache', 'clip.mp4');
    const original = path.join(own, 'clip.mp4');
    write(cache, body, 1000);
    await scan();
    write(original, body, 2000);
    await scan();
    svc.setCfg({ prevention: { exact } });
    const abs = path.join(own, 'new.mp4');
    write(abs, body);
    const [hit] = await svc.checkSaved({ id: `j-${exact}`, savedPaths: [abs] });
    assert.equal(hit.action, exact);
    assert.equal(hit.other, 'Grabbit library/clip.mp4', 'the finding names the original, not the cache copy');
    assert.equal(dx.preventionForJob(`j-${exact}`)[0].other_rel, 'clip.mp4');
    assert.equal(fs.readFileSync(original, 'utf8'), body);
    assert.equal(fs.readFileSync(cache, 'utf8'), body);
    if (exact === 'skip') {
      assert.ok(!fs.existsSync(abs));
      assert.equal(fs.readdirSync(trashDir).length, 1);
    } else {
      assert.equal(ino(abs), ino(original), 'linked to the original inode');
      assert.notEqual(ino(abs), ino(cache), 'never hardlinked to the cache inode');
    }
  }
});

test('prevention with only a cache copy reviews instead of skipping or linking', async (t) => {
  for (const exact of ['skip', 'link']) {
    const { own, svc, scan, dx, trashDir } = setup(t);
    const body = `cache only ${exact}`;
    write(path.join(own, 'cache', 'clip.mp4'), body, 1000);
    await scan();
    svc.setCfg({ prevention: { exact } });
    const abs = path.join(own, 'new.mp4');
    write(abs, body);
    const before = ino(abs);
    const [hit] = await svc.checkSaved({ id: `j-${exact}`, savedPaths: [abs] });
    assert.equal(hit.action, 'review');
    assert.match(hit.detail, /no safe original copy/);
    assert.equal(dx.preventionForJob(`j-${exact}`)[0].other_rel, path.join('cache', 'clip.mp4'));
    assert.equal(ino(abs), before, 'the new file is untouched');
    assert.equal(fs.readFileSync(abs, 'utf8'), body);
    assert.ok(!fs.existsSync(trashDir) || fs.readdirSync(trashDir).length === 0);
  }
});

test('prevention never anchors across the general/18+ boundary', async (t) => {
  for (const exact of ['skip', 'link']) {
    for (const adultAnchor of [true, false]) {
      const { own, adult, svc, scan, dx, trashDir } = setup(t);
      const body = `audience ${exact} ${adultAnchor}`;
      const anchorRoot = adultAnchor ? adult : own;
      const newRoot = adultAnchor ? own : adult;
      write(path.join(anchorRoot, 'clip.mp4'), body, 1000);
      await scan();
      svc.setCfg({ prevention: { exact } });
      const abs = path.join(newRoot, 'new.mp4');
      write(abs, body);
      const before = ino(abs);
      const jobId = `j-${exact}-${adultAnchor}`;
      const [hit] = await svc.checkSaved({ id: jobId, savedPaths: [abs] });
      assert.equal(hit.action, 'review', `${exact} with adultAnchor=${adultAnchor}`);
      assert.match(hit.detail, /18\+/);
      const log = dx.preventionForJob(jobId)[0];
      assert.equal(log.other_root, anchorRoot);
      assert.equal(log.other_rel, 'clip.mp4');
      assert.equal(ino(abs), before, 'the new file is untouched');
      assert.equal(fs.readFileSync(abs, 'utf8'), body);
      assert.ok(!fs.existsSync(trashDir) || fs.readdirSync(trashDir).length === 0);
    }
  }
});

test('prevention anchors on a Grabbit original, not an import/app copy scanned first', async (t) => {
  for (const exact of ['skip', 'link']) {
    for (const source of ['import', 'app']) {
      const { own, imp, tik, svc, scan, dx } = setup(t);
      const body = `source ${exact} ${source}`;
      const sourceRoot = source === 'import' ? imp : tik;
      const sourceFile = path.join(sourceRoot, 'clip.mp4');
      const original = path.join(own, 'clip.mp4');
      write(sourceFile, body, 1000);
      await scan();
      write(original, body, 2000);
      await scan();
      svc.setCfg({ prevention: { exact } });
      const abs = path.join(own, 'new.mp4');
      write(abs, body);
      const jobId = `j-${exact}-${source}`;
      const [hit] = await svc.checkSaved({ id: jobId, savedPaths: [abs] });
      assert.equal(hit.action, exact, `${exact} with ${source} first`);
      assert.equal(hit.other, 'Grabbit library/clip.mp4');
      const log = dx.preventionForJob(jobId)[0];
      assert.equal(log.other_root, own);
      assert.equal(log.other_rel, 'clip.mp4');
      assert.equal(fs.readFileSync(sourceFile, 'utf8'), body, 'the import/app copy is untouched');
      if (exact === 'skip') assert.ok(!fs.existsSync(abs));
      else {
        assert.equal(ino(abs), ino(original), 'linked to the Grabbit original inode');
        assert.notEqual(ino(abs), ino(sourceFile));
      }
    }
  }
});

test('prevention review/keep log points at the original, not a cache copy scanned first', async (t) => {
  const { own, svc, scan, dx } = setup(t);
  const body = 'review anchor';
  write(path.join(own, 'cache', 'clip.mp4'), body, 1000);
  await scan();
  write(path.join(own, 'clip.mp4'), body, 2000);
  await scan();
  for (const exact of ['review', 'keep']) {
    svc.setCfg({ prevention: { exact } });
    const abs = path.join(own, `new-${exact}.mp4`);
    write(abs, body);
    const [hit] = await svc.checkSaved({ id: `j-${exact}`, savedPaths: [abs] });
    assert.equal(hit.action, exact);
    assert.equal(hit.other, 'Grabbit library/clip.mp4');
    const log = dx.preventionForJob(`j-${exact}`)[0];
    assert.equal(log.other_root, own);
    assert.equal(log.other_rel, 'clip.mp4');
    assert.ok(fs.existsSync(abs));
  }
});

test('prevention web-optimised anchor only anchors a web-optimised download', async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'web rendition';
  const rendition = path.join(own, 'clip.web.mp4');
  write(rendition, body, 1000);
  await scan();
  svc.setCfg({ prevention: { exact: 'link' } });
  const abs = path.join(own, 'new.mp4');
  write(abs, body);
  const before = ino(abs);
  const [held] = await svc.checkSaved({ id: 'j-plain', savedPaths: [abs] });
  assert.equal(held.action, 'review');
  assert.match(held.detail, /no safe original copy/);
  assert.equal(ino(abs), before, 'an original is never linked to a rendition');
  const webAbs = path.join(own, 'new.web.mp4');
  write(webAbs, body);
  const [hit] = await svc.checkSaved({ id: 'j-web', savedPaths: [webAbs] });
  assert.equal(hit.action, 'link');
  assert.equal(hit.other, 'Grabbit library/clip.web.mp4');
  assert.equal(ino(webAbs), ino(rendition));
});

test('prevention safe anchor rank is deterministic: the oldest original first', async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'ranked anchors';
  write(path.join(own, 'cache', 'clip.mp4'), body, 500);
  await scan();
  const oldest = path.join(own, 'long-original-name.mp4');
  write(oldest, body, 1000);
  write(path.join(own, 'a.mp4'), body, 2000);
  await scan();
  svc.setCfg({ prevention: { exact: 'link' } });
  const abs = path.join(own, 'new.mp4');
  write(abs, body);
  const [hit] = await svc.checkSaved({ id: 'j-rank', savedPaths: [abs] });
  assert.equal(hit.action, 'link');
  assert.equal(hit.other, 'Grabbit library/long-original-name.mp4', 'oldest beats the shorter, newer rel');
  assert.equal(ino(abs), ino(oldest));
});

// --- cache ------------------------------------------------------------------------------

test('cache report: generated files per app, duplicate thumbnails, and what the apps report', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { own, tik, lib, svc, scan, dx } = ctx;
  write(path.join(own, 'thumbs', 'a.jpg'), 'thumb');
  write(path.join(own, 'thumbs', 'b.jpg'), 'thumb');
  write(path.join(tik, 'poster.jpg'), 'poster');
  write(path.join(own, 'media.mp4'), 'real media');
  const egram = stubAdapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache'], cache: () => ({ files: 7, bytes: 70 }) });
  const broken = stubAdapter({ id: 'other', app: 'Other', caps: ['cache'], cache: () => { throw new AdapterError('Other is not reachable right now', { fix: 'Start it.' }); } });
  adapters.set(lib, egram);
  adapters.set(path.join(ctx.dir, 'elsewhere'), broken);
  await scan();
  await scan();
  const r = await svc.cacheReport();
  const kinds = Object.fromEntries(r.kinds.map((k) => [`${k.app}|${k.what}`, k]));
  assert.equal(kinds['Grabbit library|thumbnail'].files, 2);
  assert.equal(kinds['TikShortis|poster'].files, 1);
  assert.equal(r.files, 3);
  assert.equal(r.bytes, 2 * 'thumb'.length + 'poster'.length);
  assert.equal(r.duplicateGroups, 1);
  assert.equal(r.duplicateFiles, 1);
  assert.equal(r.duplicateBytes, 'thumb'.length);
  const apps = Object.fromEntries(r.apps.map((a) => [a.id, a]));
  assert.deepEqual({ ok: apps.egram.ok, files: apps.egram.files }, { ok: true, files: 7 });
  assert.equal(apps.other.ok, false);
  assert.equal(apps.other.fix, 'Start it.');
  const ov = svc.overview();
  assert.equal(ov.cache.files, 3);
  assert.equal(ov.cache.duplicateGroups, 1);
  assert.equal(ov.identical.groups, 0, 'thumbnails are not identical media copies');
  // Cache actions run in the app, never on Grabbit's side.
  await assert.rejects(svc.cacheAction('nope', 'clean', true), (e) => e.status === 404);
  await assert.rejects(svc.cacheAction('egram', 'wipe', true), /Unknown cache action/);
  assert.deepEqual(await svc.cacheAction('egram', 'clean', true), { removed: 0, dryRun: true });
  assert.deepEqual(dx.opsRecent(), [], 'a dry run is not journalled');
  await svc.cacheAction('egram', 'clean', false, 'owner');
  await svc.cacheAction('egram', 'rebuild', false, 'owner');
  assert.deepEqual(dx.opsRecent().map((o) => [o.op, o.state]), [['cache-rebuild', 'done'], ['cache-clean', 'done']]);
  assert.deepEqual(egram.calls.filter((c) => c[0] !== 'cache').map((c) => c[0]), ['cacheClean', 'cacheClean', 'call']);
});

// --- references ---------------------------------------------------------------------------

test('references ask each app about its own copies only, and report a failing app per copy', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const { own, tik, lib, svc, scan } = ctx;
  const body = 'referenced clip';
  write(path.join(own, 'g.mp4'), body, 1000);
  write(path.join(tik, 'creator', 't.mp4'), body, 2000);
  write(path.join(lib, 'e.mp4'), body, 3000);
  const tikAd = stubAdapter({
    lookup: (rels) => new Map(rels.map((r) => [r, { path: r, role: 'post', refs: [{ type: 'post', id: 5, label: 'A post' }] }])),
  });
  const egramAd = stubAdapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache'], lookup: () => { throw new AdapterError('egram is not reachable right now'); } });
  adapters.set(tik, tikAd);
  adapters.set(lib, egramAd);
  await scan();
  const g = exactGroup(svc, body);
  const m = byName(g);
  tikAd.calls.length = 0;
  const refs = await svc.references(g.key);
  assert.equal(refs[m['g.mp4'].id], undefined, 'Grabbit\'s own copy is not an app question');
  assert.deepEqual(refs[m['t.mp4'].id].refs, [{ type: 'post', id: 5, label: 'A post' }]);
  assert.equal(refs[m['t.mp4'].id].app, 'TikShortis');
  assert.equal(refs[m['e.mp4'].id].error, 'egram is not reachable right now');
  assert.deepEqual(tikAd.calls, [['lookup', [path.join('creator', 't.mp4')]]]);
});

// --- settings ---------------------------------------------------------------------------------

test('the trash defaults to manual cleanup, and a time limit needs its own confirmation', async (t) => {
  const { svc } = setup(t);
  assert.equal(svc.cfg().trashRetentionDays, 0);
  assert.equal(await svc.purgeGrabbitTrash(), 0);
  assert.equal(await svc.purgeAppTrash(), 0);
  assert.throws(() => svc.setCfg({ trashRetentionDays: 90 }), (e) => e.status === 409 && /deletes 0 held copies/.test(e.message));
  assert.equal(svc.cfg().trashRetentionDays, 0, 'nothing saved');
  assert.equal(svc.setCfg({ trashRetentionDays: 30 }, 'owner', { confirmRetention: true }).trashRetentionDays, 30);
  assert.equal(svc.setCfg({ trashRetentionDays: 60 }).trashRetentionDays, 60, 'longer needs no confirmation');
  assert.throws(() => svc.setCfg({ trashRetentionDays: 7 }), /Confirm the shorter time/);
  svc.trashEntries = () => [{ at: 0, bytes: 3 * 1024 * 1024 }, { at: 0, bytes: 1024 * 1024 }, { at: svc.now(), bytes: 1 }];
  assert.throws(() => svc.setCfg({ trashRetentionDays: 14 }), /deletes 2 held copies \(4\.0 MB\) within the hour/);
  delete svc.trashEntries;
  assert.equal(svc.setCfg({ trashRetentionDays: 0 }).trashRetentionDays, 0, 'back to manual needs none');
});

test('clearing the read speed limit goes back to the server limit without a restart', async (t) => {
  const { svc, s, candidates } = setup(t);
  svc.scanner = new DupeScanner({ store: s, roots: planRoots(candidates), mbPerSec: 20, defaultMbPerSec: 20, pauseMs: 0, log: () => {} });
  svc.setCfg({ scanMbps: 5 });
  assert.equal(svc.scanner.mbPerSec, 5);
  svc.setCfg({ scanMbps: null });
  assert.equal(svc.cfg().scanMbps, null);
  assert.equal(svc.scanner.mbPerSec, 20, 'the old 5 MB/s cap is gone');
  delete svc.scanner;
});

// Codex r9 (R9-03): an env limit above 500 is clamped at boot, not only on clear.
test('the scan read limit is clamped to 500 MB/s from the start', (t) => {
  const { s, candidates } = setup(t);
  const sc = new DupeScanner({ store: s, roots: planRoots(candidates), mbPerSec: 650, defaultMbPerSec: 650, pauseMs: 0, log: () => {} });
  assert.equal(sc.mbPerSec, 500);
  assert.equal(sc.defaultMbPerSec, 500);
  assert.equal(sc.setRate(null), 500, 'clearing keeps the same limit');
});

test('settings are sanitised and stored in items.db settings, not as a schema change', async (t) => {
  const { svc, s } = setup(t);
  const next = svc.setCfg({ trashRetentionDays: 3, defaultRule: 'bogus', prevention: { exact: 'explode', perceptual: 'delete' } });
  assert.equal(next.trashRetentionDays, 0, 'an unknown hold time falls back to manual cleanup');
  assert.equal(next.defaultRule, 'recommended');
  assert.equal(next.prevention.exact, 'review');
  assert.equal(next.prevention.perceptual, 'review', 'a perceptual match only ever goes to review');
  assert.deepEqual(svc.cfg(), next);
  assert.equal(s.raw.pragma('main.user_version', { simple: true }), itemStore.SCHEMA_VERSION);
});

test('empty trash deletes only the exact entries the owner saw, not another set of the same count and size', async (t) => {
  const { own, svc, scan, trashDir } = setup(t);
  const body = 'same size';
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  write(path.join(own, 'c.mp4'), body, 3000);
  await scan();
  await svc.act(exactGroup(svc, body).key, 'trash_extras', { by: 'owner' });
  const seen = svc.trashSummary();
  assert.equal(seen.files, 2);
  assert.match(seen.fingerprint, /^[0-9a-f]{32}$/);
  // One copy comes back and goes again: same count and bytes, another entry.
  const c = svc.trashList().items.find((x) => x.name === 'c.mp4');
  await svc.trashRestore([c.id], 'owner');
  await scan();
  await svc.act(exactGroup(svc, body).key, 'trash_extras', { by: 'owner' });
  const now = svc.trashSummary();
  assert.equal(now.files, seen.files);
  assert.equal(now.bytes, seen.bytes);
  assert.notEqual(now.fingerprint, seen.fingerprint);
  await assert.rejects(svc.trashEmpty(seen, 'owner'), (e) => e.status === 409);
  await assert.rejects(svc.trashEmpty({ files: now.files, bytes: now.bytes }, 'owner'), (e) => e.status === 409, 'no fingerprint is no confirmation');
  assert.equal(fs.readdirSync(trashDir).length, 2, 'nothing was deleted');
  await svc.trashEmpty(now, 'owner');
  assert.deepEqual(fs.readdirSync(trashDir), []);
});

test('a restore that arrives while another operation holds the lock is refused with 409 and changes nothing', async (t) => {
  const { own, svc, scan } = setup(t);
  const body = 'locked restore';
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  await scan();
  await svc.act(exactGroup(svc, body).key, 'trash_extras', { by: 'owner' });
  const entry = svc.trashList().items[0];
  let release;
  const held = svc.exclusive('delete', () => new Promise((r) => { release = r; }));
  // The legacy route runs DupeTrash.restore through this same lock.
  await assert.rejects(svc.exclusive('restore', () => svc.trash.restore(Number(entry.id.replace(/^\D+/, '')))), (e) => e.status === 409 && /Another operation is running \(delete\)/.test(e.message));
  await assert.rejects(svc.trashRestore([entry.id], 'owner'), (e) => e.status === 409);
  release();
  await held;
  assert.ok(!fs.existsSync(path.join(own, 'b.mp4')), 'nothing came back while locked');
  const rr = await svc.trashRestore([entry.id], 'owner');
  assert.equal(rr.done.length, 1);
  assert.ok(fs.existsSync(path.join(own, 'b.mp4')));
});

test('the batch summary counts only copies that move to the trash; merges and app links are listed apart', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const ad = stubAdapter();
  adapters.set(ctx.tik, ad);
  const { own, tik, svc, scan } = ctx;
  const body = 'one grabbit, two tik';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  write(path.join(own, 'g.mp4'), body, 3000);
  await scan();
  const g = exactGroup(svc, body);
  const m = byName(g);
  assert.equal(m['g.mp4'].action, 'trash');
  assert.equal(m['two.mp4'].action, 'link');
  const s = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: true });
  assert.equal(s.files, 1, 'only the Grabbit copy moves');
  assert.equal(s.otherActions, 1);
  assert.deepEqual(s.apps, ['Grabbit'], 'TikShortis is not named: nothing moves there');
  const r = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: false, expect: { files: 1 } });
  assert.equal(r.files, 1);
  assert.deepEqual(changes(ad), [], 'no app link as a side effect');
  assert.ok(!fs.existsSync(path.join(own, 'g.mp4')));
  assert.ok(fs.existsSync(path.join(tik, 'two.mp4')));
});

test('an app that answers a merge without a usable id leaves the operation pending and records nothing', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  adapters.set(ctx.tik, stubAdapter({ link: () => ({ ok: true }) }));
  const { tik, svc, scan, dx } = ctx;
  const body = 'answer without id';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  await scan();
  const r = await svc.act(exactGroup(svc, body).key, 'merge');
  assert.equal(r.done.length, 0);
  assert.match(r.refused[0].error, /without a valid entry id/);
  assert.deepEqual(dx.opsRecent().map((o) => o.state), ['pending']);
  assert.deepEqual(dx.appTrashHeld(), []);
});

test('a merged name keeps its hash and its library link without waiting for a new hash pass', async (t) => {
  const { own, svc, scan, s } = setup(t);
  const body = 'merged keeps link';
  s.upsert({ key: 'id:x:21', filename: 'a.mp4', creator: 'ann' });
  s.upsert({ key: 'id:x:22', filename: 'b.mp4', creator: 'bob' });
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  await scan();
  const row = () => s.raw.prepare('SELECT sha256, link, item_id FROM file_hashes WHERE rel = ? AND gone_at IS NULL').get('b.mp4');
  const before = row();
  assert.equal(before.link, 'filename');
  const r = await svc.act(exactGroup(svc, body).key, 'merge', { by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.deepEqual(row(), before, 'same hash and item link right after the merge');
});

// Round 7: once the app has done a change, a local write failure is not the
// app refusing. The operation stays pending with the app's reference.
test('a local write failure after the app merged or restored keeps the operation pending with its reference', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const ad = stubAdapter();
  adapters.set(ctx.tik, ad);
  const { tik, svc, scan, dx } = ctx;
  const body = 'local write fails';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  await scan();
  const add = dx.appTrashAdd;
  dx.appTrashAdd = () => { throw new Error('database is locked'); };
  const r = await svc.act(exactGroup(svc, body).key, 'merge');
  dx.appTrashAdd = add;
  assert.equal(r.done.length, 0);
  assert.match(r.refused[0].error, /carried this out, but Grabbit could not record it/);
  const ops = dx.opsRecent();
  assert.deepEqual(ops.map((o) => o.state), ['pending'], 'never closed as failed');
  const note = JSON.parse(ops[0].result);
  assert.equal(note.appRef, `101:${'101'.padStart(32, '0')}`, 'the returned reference is kept');
  assert.equal(note.appDone, true);

  // A restore the app carried out: the trash row and the journal close
  // together, or neither does.
  const r2 = await svc.act(exactGroup(svc, body).key, 'merge');
  assert.equal(r2.done.length, 1);
  const item = svc.trashList({ adult: 'show' }).items[0];
  const done = dx.appTrashDone;
  dx.appTrashDone = () => { throw new Error('disk I/O error'); };
  const rr = await svc.trashRestore([item.id]);
  dx.appTrashDone = done;
  assert.equal(rr.done.length, 0);
  assert.match(rr.refused[0].error, /could not record it/);
  const restoreOp = dx.opsRecent().find((o) => o.op === 'restore');
  assert.equal(restoreOp.state, 'pending');
  assert.equal(JSON.parse(restoreOp.result).appDone, true);
});

test('the journal row and the trash update are written in one transaction', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  adapters.set(ctx.tik, stubAdapter());
  const { tik, svc, scan, dx } = ctx;
  const body = 'one transaction';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  await scan();
  await svc.act(exactGroup(svc, body).key, 'merge');
  const item = svc.trashList({ adult: 'show' }).items[0];
  // The journal write fails after the trash row was updated: both roll back.
  const end = dx.opEnd;
  dx.opEnd = () => { throw new Error('disk I/O error'); };
  const rr = await svc.trashRestore([item.id]);
  dx.opEnd = end;
  assert.equal(rr.done.length, 0);
  assert.equal(svc.trashList({ adult: 'show' }).total, 1, 'the trash row was rolled back with the journal');
});

test('only a cursor the app rejects as invalid is reported as bad_cursor; other rebuild failures are not', async (t) => {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  let reply = null;
  const egram = stubAdapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache'] });
  egram.call = async () => { throw reply; };
  adapters.set(ctx.lib, egram);
  const { svc } = ctx;
  await assert.rejects(svc.cacheAction('egram', 'rebuild', false, 'owner', { cursor: 'bad cursor!' }), (e) => e.code === 'bad_cursor' && e.status === 400);
  reply = new AdapterError('Invalid cursor', { status: 409 });
  await assert.rejects(svc.cacheAction('egram', 'rebuild', false, 'owner', { cursor: 'm:12' }), (e) => e.code === 'bad_cursor');
  for (const err of [
    new AdapterError('egram did not answer in time', { status: 424, stalled: true }),
    new AdapterError('egram is not reachable right now', { status: 424 }),
    new AdapterError('Another rebuild is running', { status: 409 }),
  ]) {
    reply = err;
    await assert.rejects(svc.cacheAction('egram', 'rebuild', false, 'owner', { cursor: 'm:12' }), (e) => e.code !== 'bad_cursor', err.message);
  }
});

test('a local move cut short is listed as an unfinished operation with both places', (t) => {
  const { svc, dx, own } = setup(t);
  let clock = 1_000_000;
  svc.now = () => clock;
  dx.opBegin('grabbit', 'trash', { from: 'clip.mp4', root: own, trashName: '5-1-ab-clip.mp4' }, 'owner', clock);
  const kept = dx.opBegin('grabbit', 'trash', { from: 'b.mp4', root: own, trashName: '5-2-cd-b.mp4' }, 'owner', clock);
  dx.opNote(kept, { keptCopy: '/trash/5-2-cd-b.mp4' });
  clock += 3 * 60 * 1000;
  const [a, b] = svc.trashList().unfinished;
  assert.equal(a.app, 'Grabbit');
  assert.equal(a.what, 'Move clip.mp4 to the trash');
  assert.match(a.check, /in the trash folder as 5-1-ab-clip\.mp4/);
  assert.match(b.check, /extra copy of the earlier file stays at \/trash\/5-2-cd-b\.mp4/);
});

test('a local merge cut short is listed as an unfinished operation, never as a move to undo by hand', (t) => {
  const { svc, dx, own } = setup(t);
  let clock = 1_000_000;
  svc.now = () => clock;
  dx.opBegin('grabbit', 'merge-local', {
    from: 'b.mp4', root: own, trashName: '5-2-ab-b.mp4',
    keep_root: own, keep_rel: 'a.mp4', tmp: path.join(own, '.b.mp4.merge-ab'),
  }, 'owner', clock);
  const kept = dx.opBegin('grabbit', 'merge-local', {
    from: 'c.mp4', root: own, trashName: '5-3-cd-c.mp4',
    keep_root: own, keep_rel: 'a.mp4', tmp: path.join(own, '.c.mp4.merge-cd'),
  }, 'owner', clock);
  dx.opNote(kept, { keptCopy: '/trash/5-3-cd-c.mp4' });
  clock += 3 * 60 * 1000;
  const [a, b] = svc.trashList().unfinished;
  assert.equal(a.app, 'Grabbit');
  assert.equal(a.op, 'merge-local');
  assert.equal(a.what, 'Merge b.mp4 into a.mp4');
  assert.match(a.check, /holds either its original file or a link to the kept file/);
  assert.match(a.check, /in the trash folder as 5-2-ab-b\.mp4/);
  assert.match(a.check, /\.part file in the trash folder may also remain/);
  assert.match(a.check, /mark this checked; nothing is completed or undone automatically/);
  assert.doesNotMatch(a.check, /move it back by hand/);
  assert.equal(b.what, 'Merge c.mp4 into a.mp4');
  assert.match(b.check, /extra copy stays at \/trash\/5-3-cd-c\.mp4/);
  assert.match(b.check, /mark this checked/);
  assert.match(b.check, /Nothing is completed or undone automatically/);
});

test('a metadata write failure refuses a local merge before the swap and leaves no trash row', async (t) => {
  const { own, svc, scan, s, dx, trashDir } = setup(t);
  const body = 'merge meta fails';
  s.upsert({ key: 'id:x:31', filename: 'a.mp4', creator: 'ann' });
  s.upsert({ key: 'id:x:32', filename: 'b.mp4', creator: 'bob' });
  write(path.join(own, 'a.mp4'), body, 1000);
  write(path.join(own, 'b.mp4'), body, 2000);
  await scan();
  const before = snapshot(own);
  const put = dx.putTrashMeta;
  let fail = true;
  dx.putTrashMeta = (...args) => {
    if (fail) { fail = false; throw new Error('meta boom'); }
    return put(...args);
  };
  const r = await svc.act(exactGroup(svc, body).key, 'merge', { by: 'owner' });
  assert.equal(r.done.length, 0);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0].error, /meta boom/);
  assert.deepEqual(snapshot(own), before, 'both live files are untouched, no staging file left');
  assert.equal(svc.trashList().total, 0, 'the trash row rolled back with the metadata');
  assert.equal(dx.allTrashMeta().size, 0);
  assert.deepEqual(fs.readdirSync(trashDir), [], 'the held copy was undone');
  const ops = dx.opsRecent();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].adapter, 'grabbit');
  assert.equal(ops[0].op, 'merge-local');
  assert.equal(ops[0].state, 'failed', 'nothing was left behind, so the journal closes');
  assert.match(ops[0].error, /meta boom/);
  const payload = JSON.parse(ops[0].payload);
  assert.equal(payload.from, 'b.mp4');
  assert.equal(payload.keep_rel, 'a.mp4');
  assert.ok(payload.trashName && payload.tmp, 'the journal named the held and staging files');
  // The failure was once only: the same merge now goes through and its
  // journal row closes as done.
  const r2 = await svc.act(exactGroup(svc, body).key, 'merge', { by: 'owner' });
  assert.equal(r2.done.length, 1);
  assert.equal(svc.trashList().items[0].merged, true);
  assert.equal(dx.opsRecent()[0].op, 'merge-local');
  assert.equal(dx.opsRecent()[0].state, 'done');
});

test('a metadata write failure refuses a near-duplicate removal with no trash row and a pending journal', async (t) => {
  const { own, svc, scan, dx, trashDir } = setup(t);
  write(path.join(own, 'p1.jpg'), 'picture one', 1000);
  write(path.join(own, 'p2.jpg'), 'picture two', 2000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'similar', score: 0.93, members: [{ sha256: sha('picture one'), score: 1 }, { sha256: sha('picture two'), score: 0.93 }] }]);
  svc.invalidate();
  const g = svc.list({ tab: 'photos' }).items[0];
  const keep = g.members.find((m) => m.recommended);
  const drop = g.members.find((m) => m.id !== keep.id);
  const keepBody = fs.readFileSync(path.join(own, keep.name), 'utf8');
  const dropBody = fs.readFileSync(path.join(own, drop.name), 'utf8');
  const put = dx.putTrashMeta;
  let fail = true;
  dx.putTrashMeta = (...args) => {
    if (fail) { fail = false; throw new Error('meta boom'); }
    return put(...args);
  };
  const r = await svc.act(g.key, 'keep_selected', { keep: [keep.id] });
  assert.equal(r.done.length, 0);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0].error, /meta boom/);
  assert.equal(fs.readFileSync(path.join(own, keep.name), 'utf8'), keepBody, 'the kept copy is untouched');
  assert.equal(svc.trashList().total, 0, 'no trash row without the near-duplicate metadata');
  assert.equal(dx.allTrashMeta().size, 0);
  // The copy had already moved when recording failed: its bytes wait in the
  // trash folder under the name the pending journal row carries, to be
  // moved back by hand. It is never an entry that could be purged as an
  // exact duplicate.
  const held = fs.readdirSync(trashDir);
  assert.equal(held.length, 1);
  assert.equal(fs.readFileSync(path.join(trashDir, held[0]), 'utf8'), dropBody, 'the refused copy is preserved');
  assert.ok(!fs.existsSync(path.join(own, drop.name)));
  const ops = dx.opsRecent();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].op, 'trash');
  assert.equal(ops[0].state, 'pending', 'the journal stays open for the owner to check');
  assert.equal(JSON.parse(ops[0].payload).trashName, held[0]);
  svc.now = () => Date.now() + 3 * 60 * 1000;
  const [u] = svc.trashList().unfinished;
  assert.equal(u.what, `Move ${drop.name} to the trash`);
  assert.match(u.check, new RegExp(`in the trash folder as ${held[0].replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&')}`));
});

test('a merge whose answer was lost is resolved by asking the app with its op key', async (t) => {
  const adapters = new Map();
  const { tik, svc, scan, dx } = setup(t, { adapters });
  const body = 'tik twin resolve';
  write(path.join(tik, 'one.mp4'), body, 1000);
  write(path.join(tik, 'two.mp4'), body, 2000);
  await scan();
  let clock = 1_000_000;
  svc.now = () => clock;
  let answer = null;
  const ad = stubAdapter({
    caps: ['lookup', 'link', 'opstatus'],
    link: () => { throw new AdapterError('TikShortis stopped answering half way', { status: 424, stalled: true }); },
    opStatus: (op) => answer(op),
  });
  adapters.set(tik, ad);
  svc.invalidate();
  await svc.act(exactGroup(svc, body).key, 'merge');
  assert.equal(ad.ops.length, 1);
  assert.match(ad.ops[0], /^[0-9a-f]{32}$/, 'the link call carried an op key');
  clock += 3 * 60 * 1000;
  let [u] = svc.trashList().unfinished;
  assert.equal(u.canResolve, true);
  // Still running in the app: stays pending.
  answer = (op) => ({ op, found: true, inProgress: true });
  await assert.rejects(svc.resolveOp(u.id, 'owner'), /still working/);
  assert.equal(svc.trashList().unfinished.length, 1);
  // The app stopped part way and cannot tell: no trash entry, stays pending.
  answer = (op) => ({ op, found: true, inProgress: false, id: 42, uid: 'd'.repeat(32), bytes: 16, state: 'pending', stopped: true, posts: [1] });
  await assert.rejects(svc.resolveOp(u.id, 'owner'), (e) => e.status === 409 && /stopped part way/.test(e.message));
  assert.equal(dx.appTrashHeld().length, 0, 'a stopped merge is no restorable entry');
  assert.equal(svc.trashList().unfinished.length, 1);
  // The app merged it: recorded like any merge, so it can be restored.
  const uid = 'd'.repeat(32);
  answer = (op) => ({ op, found: true, inProgress: false, id: 42, uid, bytes: 16, state: 'linked', posts: [1] });
  const r = await svc.resolveOp(u.id, 'owner');
  assert.equal(r.outcome, 'merged');
  const held = dx.appTrashHeld();
  assert.equal(held.length, 1);
  assert.equal(held[0].ref, `42:${uid}`);
  assert.equal(held[0].rel, 'two.mp4');
  assert.deepEqual(svc.trashList().unfinished, []);
  // What the toast promises: the trash page lists it and counts it.
  assert.ok(svc.trashList().items.some((x) => x.id === r.trash), 'listed in the trash');
  assert.ok(svc.trashSummary().files >= 1, 'counted in the trash summary');
  // A second merge the app never received: closed as nothing changed.
  write(path.join(tik, 'three.mp4'), body, 3000);
  await scan();
  svc.invalidate();
  await svc.act(exactGroup(svc, body).key, 'merge');
  clock += 3 * 60 * 1000;
  answer = (op) => ({ op, found: false });
  const left = svc.trashList().unfinished;
  assert.ok(left.length >= 1);
  for (const x of left) assert.equal((await svc.resolveOp(x.id, 'owner')).outcome, 'nothing changed');
  assert.deepEqual(svc.trashList().unfinished, []);
  assert.equal(dx.appTrashHeld().length, 1, 'only the merge the app reported is in the trash');
  await assert.rejects(svc.resolveOp(left[0].id, 'owner'), (e) => e.status === 404);
});

test('copies in a mixed-audience app library stay hidden as 18+ until the app reports them general', async (t) => {
  const adapters = new Map();
  const mixedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupesvc-mixed-')));
  t.after(() => fs.rmSync(mixedDir, { recursive: true, force: true }));
  const ctx = setup(t, { adapters, extra: [{ path: mixedDir, label: 'egram library', owner: 'app', app: 'egram', mixedAudience: true }] });
  const { own, svc, scan } = ctx;
  write(path.join(own, 'a.jpg'), 'adult post bytes', 1000);
  write(path.join(mixedDir, 'adult.jpg'), 'adult post bytes', 2000);
  write(path.join(own, 'b.jpg'), 'general post bytes', 1000);
  write(path.join(mixedDir, 'general.jpg'), 'general post bytes', 2000);
  let reachable = false;
  const aud = { 'adult.jpg': 'adult', 'general.jpg': 'general' };
  adapters.set(mixedDir, stubAdapter({
    id: 'egram', app: 'egram', caps: ['lookup', 'cache'],
    lookup: (rels) => {
      if (!reachable) throw new AdapterError('egram is not reachable right now');
      return new Map(rels.map((r) => [r, { path: r, role: 'media', refs: [{ type: 'post', id: 1, audience: aud[r] }] }]));
    },
  }));
  await scan();
  let clock = Date.now();
  svc.now = () => clock;
  const hidden = () => svc.list({ tab: 'identical', status: 'all', adult: 'hide', limit: 200 });
  // egram not reachable: both groups count as 18+ and stay out of the default view.
  await svc.refreshAppAudience();
  assert.equal(hidden().items.length, 0);
  assert.equal(hidden().hiddenAdult, 2);
  // egram answers: only the general one shows, the adult one stays hidden.
  reachable = true;
  svc.audRetryAt.clear(); // the one-minute pause after the failure
  await svc.refreshAppAudience();
  const shown = hidden().items;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].key, `exact:${sha('general post bytes')}`);
  assert.ok(shown[0].members.every((m) => m.preview !== false || m.kind !== 'image'));
  // A post in egram turns 18+ while the media file stays the same: once the
  // answer is a minute old the app is asked again, and the copy is hidden.
  aud['general.jpg'] = 'adult';
  clock += 30 * 1000;
  await svc.refreshAppAudience();
  assert.equal(hidden().items.length, 1, 'a fresh answer still holds');
  clock += 31 * 1000;
  await svc.refreshAppAudience();
  assert.equal(hidden().items.length, 0, 'an expired answer is asked again');
  // An expired answer the app cannot confirm counts as 18+ (fail closed).
  aud['general.jpg'] = 'general';
  clock += 61 * 1000;
  await svc.refreshAppAudience();
  assert.equal(hidden().items.length, 1);
  const gen = svc.build().groups.flatMap((g) => g.members).find((m) => m.rel === 'general.jpg');
  assert.equal(svc.audienceFor(svc.rootInfo(gen.root), { ...gen, item_audience: null }), 'general');
  reachable = false;
  clock += 61 * 1000;
  await svc.refreshAppAudience();
  assert.equal(hidden().items.length, 0);
  assert.equal(svc.audienceFor(svc.rootInfo(gen.root), { ...gen, item_audience: null }), 'adult', 'a preview of a stale answer is refused');
  svc.audRetryAt.clear();
  reachable = true;
  // A rewritten file is unverified again.
  write(path.join(mixedDir, 'general.jpg'), 'general post bytes', 5000);
  await scan();
  reachable = false;
  await svc.refreshAppAudience();
  assert.equal(hidden().items.length, 0);
  assert.ok(svc.audRetryAt.size === 1, 'a failed app is paused for a minute');
});

// A mixed-audience fixture: one group whose egram copy egram calls general.
async function mixedFixture(t) {
  const adapters = new Map();
  const mixedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupesvc-mixed-')));
  t.after(() => fs.rmSync(mixedDir, { recursive: true, force: true }));
  const ctx = setup(t, { adapters, extra: [{ path: mixedDir, label: 'egram library', owner: 'app', app: 'egram', mixedAudience: true }] });
  write(path.join(ctx.own, 'b.jpg'), 'general post bytes', 1000);
  write(path.join(mixedDir, 'general.jpg'), 'general post bytes', 2000);
  const state = { reachable: true, aud: 'general', asked: 0 };
  adapters.set(mixedDir, stubAdapter({
    id: 'egram', app: 'egram', caps: ['lookup', 'cache'],
    lookup: (rels) => {
      state.asked++;
      if (!state.reachable) throw new AdapterError('egram is not reachable right now');
      const answer = new Map(rels.map((r) => [r, { path: r, role: 'media', refs: [{ type: 'post', id: 1, audience: state.aud }] }]));
      // state.hold: the reply is decided now and delivered later.
      return state.hold ? state.hold.then(() => answer) : answer;
    },
  }));
  await ctx.scan();
  let clock = Date.now();
  ctx.svc.now = () => clock;
  const shown = () => ctx.svc.list({ tab: 'identical', status: 'all', adult: 'hide', limit: 200 }).items.length;
  return { ...ctx, state, shown, tick: (ms) => { clock += ms; } };
}

test('a cached list never outlives the general app answer it was built on', async (t) => {
  const { svc, shown, tick } = await mixedFixture(t);
  await svc.refreshAppAudience();
  assert.equal(shown(), 1);
  // The list is built again just before the answer expires...
  tick(59 * 1000);
  svc.invalidate();
  assert.equal(shown(), 1);
  // ...and is still inside its 15 s cache when the answer expires: the copy
  // counts as 18+ again, without waiting for the cache.
  tick(2 * 1000);
  assert.equal(shown(), 0, 'the cached list is not served past the answer it rests on');
});

test('every list asks the app again, and a copy it does not confirm now is 18+', async (t) => {
  const { svc, state, shown, tick } = await mixedFixture(t);
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(shown(), 1);
  // The post turns 18+ in egram ten seconds later; the earlier answer is
  // still young, but the next list asks again.
  state.aud = 'adult';
  tick(10 * 1000);
  const before = state.asked;
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(state.asked, before + 1, 'a verified copy is asked again for a list');
  assert.equal(shown(), 0, 'the reclassified copy is hidden at once');
  // General again, then egram goes down: the list fails closed although the
  // earlier answer is a second old.
  state.aud = 'general';
  tick(1000);
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(shown(), 1);
  state.reachable = false;
  tick(1000);
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(shown(), 0, 'an app that cannot answer now leaves its copies 18+');
  // In its retry pause the app is not asked, and its copies stay 18+.
  state.reachable = true;
  const asked = state.asked;
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(state.asked, asked);
  assert.equal(shown(), 0);
});

test('a list counts only answers given during its request: a copy outside every group at refresh time is 18+', async (t) => {
  const { own, svc, scan, state, shown, tick } = await mixedFixture(t);
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(shown(), 1);
  // The Grabbit copy goes away: the egram copy is in no group, so a fresh
  // refresh does not ask about it, and its earlier 'general' answer stays.
  const b = path.join(own, 'b.jpg');
  fs.renameSync(b, `${b}.away`);
  await scan();
  state.aud = 'adult'; // reclassified in egram meanwhile
  tick(5 * 1000);
  const asked = state.asked;
  const run = await svc.refreshAppAudience({ fresh: true });
  assert.equal(state.asked, asked, 'nothing in a group to ask about');
  // The copy comes back before the list is built.
  fs.renameSync(`${b}.away`, b);
  await scan();
  svc.invalidate();
  const list = svc.list({ tab: 'identical', status: 'all', adult: 'hide', limit: 200 }, { audRun: run });
  assert.equal(list.items.length, 0, 'an answer from before the request does not show the copy');
});

test('a list counts only the answers of the fresh run it waited for, never a late reply of an earlier run', async (t) => {
  const { own, svc, scan, state } = await mixedFixture(t);
  let release;
  state.hold = new Promise((r) => { release = r; });
  // Run A asks egram while the post is general; its reply is held.
  const a = svc.refreshAppAudience();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.asked, 1);
  // The post turns 18+ and the Grabbit twin goes away (the egram copy is in
  // no group). List request B starts and waits for A.
  state.aud = 'adult';
  const b = path.join(own, 'b.jpg');
  fs.renameSync(b, `${b}.away`);
  await scan();
  const runB = svc.refreshAppAudience({ fresh: true });
  // A's general reply lands after B began.
  release();
  await a;
  state.hold = null;
  const run = await runB;
  // The twin comes back before B's list is built.
  fs.renameSync(`${b}.away`, b);
  await scan();
  svc.invalidate();
  const list = svc.list({ tab: 'identical', status: 'all', adult: 'hide', limit: 200 }, { audRun: run });
  assert.equal(list.items.length, 0, 'an answer of run A does not count for request B');
  assert.equal(svc.list({ tab: 'identical', status: 'all', adult: 'hide', limit: 200 }, { audRun: 0 }).items.length, 0, 'a failed refresh counts no answer');
});

test('two list requests in the same clock tick never share a run: the later one asks again', async (t) => {
  const { svc, state, shown } = await mixedFixture(t);
  let release;
  state.hold = new Promise((r) => { release = r; });
  // Request A sends its lookup while the post is general (the clock does not move).
  const a = svc.refreshAppAudience({ fresh: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(state.asked, 1);
  // The post turns 18+, then request B arrives in the same tick.
  state.aud = 'adult';
  const b = svc.refreshAppAudience({ fresh: true });
  release();
  const runA = await a;
  state.hold = null;
  const runB = await b;
  assert.notEqual(runB, runA, 'B runs its own refresh');
  assert.equal(state.asked, 2, 'B asks egram itself');
  const list = svc.list({ tab: 'identical', status: 'all', adult: 'hide', limit: 200 }, { audRun: runB });
  assert.equal(list.items.length, 0, 'B never lists on the answer to A\'s question');
  assert.equal(shown(), 0);
});

// --- soft-deleted app copies --------------------------------------------------
// egram's delete is soft: the post is gone, the file stays until egram
// purges it (Admin > Cleaning). Lookup reports that with a deleted flag.

async function deletedFixture(t, lookup) {
  const adapters = new Map();
  const mixedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupesvc-mixed-')));
  t.after(() => fs.rmSync(mixedDir, { recursive: true, force: true }));
  const ctx = setup(t, { adapters, extra: [{ path: mixedDir, label: 'egram library', owner: 'app', app: 'egram', mixedAudience: true }] });
  adapters.set(mixedDir, stubAdapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache'], lookup }));
  return { ...ctx, mixedDir };
}
const egramRefs = (state) => (rels) => new Map(rels.map((r) => [r, {
  path: r, role: 'media',
  refs: [{ type: 'post', id: 7, audience: 'general', ...(state[r] ? { deleted: 1 } : {}) }],
}]));

test('a group left with one live copy after a soft delete in egram is not shown', async (t) => {
  const state = { 'gone.jpg': true };
  const { own, mixedDir, svc, scan } = await deletedFixture(t, egramRefs(state));
  write(path.join(own, 'a.jpg'), 'resolved bytes', 1000);
  write(path.join(mixedDir, 'gone.jpg'), 'resolved bytes', 2000);
  write(path.join(mixedDir, 'live1.jpg'), 'still duplicated', 1000);
  write(path.join(mixedDir, 'live2.jpg'), 'still duplicated', 2000);
  write(path.join(mixedDir, 'gone2.jpg'), 'still duplicated', 3000);
  state['gone2.jpg'] = true;
  await scan();
  // Before egram answers, both groups show.
  assert.ok(exactGroup(svc, 'resolved bytes'));
  await svc.refreshAppAudience({ fresh: true });
  assert.equal(exactGroup(svc, 'resolved bytes'), undefined, 'one live copy left: already resolved, only the purge is pending');
  const g = exactGroup(svc, 'still duplicated');
  assert.ok(g, 'two live copies still show');
  const m = byName(g);
  assert.equal(m['gone2.jpg'].deleted, true);
  assert.equal(m['gone2.jpg'].state, 'deleted');
  assert.equal(m['gone2.jpg'].action, null);
  assert.match(m['gone2.jpg'].why, /Already deleted in egram: the post is gone, but the file stays until egram purges it/);
  assert.match(m['gone2.jpg'].fix, /Admin > Cleaning/);
  assert.notEqual(g.keepId, m['gone2.jpg'].id, 'a soft-deleted copy is never the keeper');
  // Restoring the post in egram brings the resolved group back once the
  // deleted answer is a minute old and egram is asked again.
  let clock = Date.now();
  svc.now = () => clock;
  state['gone.jpg'] = false;
  clock += 61 * 1000;
  await svc.refreshAppAudience({ fresh: true });
  assert.ok(exactGroup(svc, 'resolved bytes'), 'the restored post is a live duplicate again');
});

test('a soft-deleted copy is never the keeper, and a live post sharing the file wins over the flag', async (t) => {
  // Item-level flag, plus a copy one live and one deleted post share.
  const lookup = (rels) => new Map(rels.map((r) => [r, r === 'shared.jpg'
    ? { path: r, role: 'media', deleted: 1, refs: [{ type: 'post', id: 1, audience: 'general', deleted: 1 }, { type: 'post', id: 2, audience: 'general' }] }
    : { path: r, role: 'media', deleted: true, refs: [{ type: 'post', id: 3, audience: 'general', deleted: true }] }]));
  const { own, mixedDir, svc, scan } = await deletedFixture(t, lookup);
  // The deleted copy is the oldest, so the plan alone would anchor on it.
  write(path.join(mixedDir, 'gone.jpg'), 'keeper bytes', 1000);
  write(path.join(own, 'a.jpg'), 'keeper bytes', 2000);
  write(path.join(own, 'b.jpg'), 'keeper bytes', 3000);
  write(path.join(mixedDir, 'shared.jpg'), 'shared bytes', 1000);
  write(path.join(own, 'c.jpg'), 'shared bytes', 2000);
  await scan();
  await svc.refreshAppAudience({ fresh: true });
  const g = exactGroup(svc, 'keeper bytes');
  const m = byName(g);
  assert.equal(m['gone.jpg'].deleted, true);
  assert.notEqual(g.keepId, m['gone.jpg'].id);
  assert.equal(m['b.jpg'].action, 'trash', 'the live extra can still go');
  const shared = exactGroup(svc, 'shared bytes');
  assert.ok(shared, 'a live post uses the shared file, so the group stands');
  assert.equal(byName(shared)['shared.jpg'].deleted, false);
});

test('a derivative identical to the original is never the exact keeper, and the original is protected', async (t) => {
  const { own, lib, svc, scan } = setup(t);
  const body = 'thumb identical bytes';
  // The thumbnail is the oldest copy, so the app anchor alone would keep it.
  write(path.join(lib, '_thumbs', 't.jpg'), body, 1000);
  write(path.join(own, 'original.jpg'), body, 2000);
  write(path.join(own, 'extra.jpg'), body, 3000);
  write(path.join(own, 'clip.web.mp4'), 'rendition bytes', 1000);
  write(path.join(own, 'clip.mp4'), 'rendition bytes', 2000);
  await scan();
  const g = exactGroup(svc, body);
  const m = byName(g);
  assert.equal(g.keepId, m['original.jpg'].id);
  assert.equal(m['original.jpg'].recommended, true);
  assert.equal(m['original.jpg'].action, null);
  assert.equal(m['t.jpg'].action, null);
  assert.match(m['t.jpg'].why, /generated thumbnail copy: it is never the copy to keep/);
  assert.match(m['t.jpg'].fix, /Cache & Thumbnails/);
  assert.equal(m['extra.jpg'].action, 'trash');
  // Keep-selected cannot remove the original against the thumbnail either:
  // keeping only the thumbnail refuses the original with the reason.
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['t.jpg'].id] });
  assert.ok(r.refused.some((x) => x.name === 'original.jpg' && /generated|Recommended/.test(x.error)));
  assert.ok(fs.existsSync(path.join(own, 'original.jpg')));
  const w = exactGroup(svc, 'rendition bytes');
  assert.equal(byName(w)['clip.mp4'].recommended, true, 'the original beats its web rendition');
  assert.equal(byName(w)['clip.web.mp4'].recommended, false);
});

// --- egram post delete ---------------------------------------------------------
// egram cannot merge posts, so an extra egram copy goes by deleting its
// post in egram (soft delete, restorable from the trash, purge frees it).

function egramDeleteSetup(t, o = {}) {
  const adapters = new Map();
  const ctx = setup(t, { adapters });
  const ad = stubAdapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete', 'hold-import'], ...o });
  adapters.set(ctx.lib, ad);
  return { ...ctx, ad };
}

test('an extra egram copy is offered as a post delete, journaled, restorable and purgeable', async (t) => {
  const { lib, svc, scan, dx, ad } = egramDeleteSetup(t);
  const body = 'egram twin bytes';
  write(path.join(lib, 'keep.jpg'), body, 1000);
  write(path.join(lib, 'extra.jpg'), body, 2000);
  await scan();
  const before = snapshot(lib);
  const guard = guardWrites(t, [lib]);
  const g = exactGroup(svc, body);
  const m = byName(g);
  assert.equal(g.keepId, m['keep.jpg'].id);
  assert.equal(m['extra.jpg'].action, 'delete');
  assert.equal(m['extra.jpg'].state, 'delete');
  assert.equal(m['extra.jpg'].suggested, false, 'deleting a post is never suggested');
  assert.equal(m['extra.jpg'].deleteTo, m['keep.jpg'].id);
  assert.match(m['extra.jpg'].why, /Delete the egram post: the same bytes stay in egram/);
  assert.match(m['extra.jpg'].fix, /several media files/);
  // Trash-extras and batch never delete a post as a side effect.
  assert.deepEqual((await svc.act(g.key, 'trash_extras')).done, []);
  const batch = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: true });
  assert.equal(batch.files, 0);
  assert.equal(batch.otherActions, 1);
  assert.deepEqual(changes(ad), []);
  const r = await svc.act(g.key, 'delete', { by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0].deletedPost, true);
  assert.deepEqual(changes(ad), [['deletePost', 'extra.jpg', sha(body)]]);
  assert.match(ad.ops[0], /^[0-9a-f]{32}$/, 'the delete carried an op key');
  assert.deepEqual(dx.opsRecent().map((o) => [o.adapter, o.op, o.state]), [['egram', 'delete-post', 'done']]);
  const held = dx.appTrashHeld();
  assert.equal(held.length, 1);
  assert.equal(held[0].reason, 'Deleted post in the app (duplicate copy)');
  assert.equal(held[0].keep_rel, 'keep.jpg');
  const list = svc.trashList({ adult: 'show' });
  assert.equal(list.items[0].deletedPost, true);
  assert.equal(list.items[0].merged, false);
  // Restore goes through the adapter with the held ref.
  const rr = await svc.trashRestore([list.items[0].id]);
  assert.equal(rr.done.length, 1);
  assert.deepEqual(changes(ad)[1], ['restore', '301:u301']);
  assert.equal(svc.trashList({ adult: 'show' }).total, 0);
  // Delete again and purge: the keeper is verified before egram is asked.
  svc.invalidate();
  await svc.refreshAppRefs({ members: svc.findGroup(g.key).members });
  const r2 = await svc.act(g.key, 'delete', { by: 'owner' });
  assert.equal(r2.done.length, 1);
  const entry = svc.trashList({ adult: 'show' }).items[0];
  const del = await svc.trashDelete([entry.id], 'owner');
  assert.equal(del.done, 1);
  assert.deepEqual(changes(ad).at(-1), ['purge', '302:u302']);
  assert.equal(svc.trashList({ adult: 'show' }).total, 0);
  guard.undo();
  assert.deepEqual(guard.offences, [], 'Grabbit wrote nothing in egram folder');
  assert.deepEqual(snapshot(lib), before);
});

test('a multi-media refusal is logged and returned with its fix, and nothing is recorded', async (t) => {
  const { lib, svc, scan, dx } = egramDeleteSetup(t, {
    deletePost: () => { throw new AdapterError('The post has several media files', { status: 409, fix: 'Remove the post in egram itself, or split it first.' }); },
  });
  const logs = [];
  svc.log = (msg) => logs.push(msg);
  const body = 'carousel bytes';
  write(path.join(lib, 'keep.jpg'), body, 1000);
  write(path.join(lib, 'extra.jpg'), body, 2000);
  await scan();
  const r = await svc.act(exactGroup(svc, body).key, 'delete', { by: 'owner' });
  assert.equal(r.done.length, 0);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0].error, /several media/);
  assert.match(r.refused[0].fix, /split it/);
  assert.ok(logs.some((l) => /delete refused for extra\.jpg: The post has several media files/.test(l)), logs.join('\n'));
  assert.deepEqual(dx.appTrashHeld(), []);
  assert.deepEqual(dx.opsRecent().map((o) => [o.op, o.state]), [['delete-post', 'failed']]);
});

test('the last live copy can never have its post deleted', async (t) => {
  const { lib, imp, svc, scan, ad } = egramDeleteSetup(t);
  // One egram copy and one waiting in the import folder: the import copy
  // is no survivor, so no delete is offered.
  write(path.join(lib, 'only.jpg'), 'import twin', 1000);
  write(path.join(imp, 'only.jpg'), 'import twin', 2000);
  // Two live copies and one soft-deleted: keeping only the deleted copy
  // must not delete both live posts.
  write(path.join(lib, 'a.jpg'), 'trio bytes', 1000);
  write(path.join(lib, 'b.jpg'), 'trio bytes', 2000);
  write(path.join(lib, 'gone.jpg'), 'trio bytes', 3000);
  ad.lookup = async (rels) => new Map(rels.map((r) => [r, {
    path: r, role: 'media',
    refs: [{ type: 'post', id: 1, audience: 'general', ...(r === 'gone.jpg' ? { deleted: 1 } : {}) }],
  }]));
  await scan();
  const g1 = exactGroup(svc, 'import twin');
  assert.equal(byName(g1)['only.jpg'].action, null);
  assert.deepEqual((await svc.act(g1.key, 'delete')).done, []);
  const g2 = exactGroup(svc, 'trio bytes');
  const m2 = byName(g2);
  assert.equal(m2['gone.jpg'].deleted, true);
  const r = await svc.act(g2.key, 'keep_selected', { keep: [m2['gone.jpg'].id] });
  assert.equal(r.done.length, 0);
  assert.equal(r.refused.length, 2);
  assert.ok(r.refused.every((x) => /last copy/.test(x.error)), JSON.stringify(r.refused));
  assert.deepEqual(changes(ad), [], 'no post delete was asked for');
  // But the owner may keep the newer copy and delete the recommended one.
  const r2 = await svc.act(g2.key, 'keep_selected', { keep: [m2['b.jpg'].id] });
  assert.equal(r2.done.length, 1);
  assert.deepEqual(changes(ad), [['deletePost', 'a.jpg', sha('trio bytes')]]);
});

test('no post, several posts and no answer each keep the egram copy, with the reason', async (t) => {
  const answers = {
    'orphan.jpg': [],
    'shared.jpg': [{ type: 'post', id: 1 }, { type: 'post', id: 2 }],
  };
  const { lib, svc, scan } = egramDeleteSetup(t, {
    lookup: (rels) => new Map(rels.filter((r) => r !== 'unknown.jpg')
      .map((r) => [r, { path: r, role: 'media', refs: answers[r] || [{ type: 'post', id: 3 }] }])),
  });
  for (const [name, body] of [['orphan.jpg', 'orphan egram'], ['shared.jpg', 'shared egram'], ['unknown.jpg', 'unknown egram']]) {
    write(path.join(lib, `keep-${name}`), body, 1000);
    write(path.join(lib, name), body, 2000);
  }
  await scan();
  const orphan = byName(exactGroup(svc, 'orphan egram'))['orphan.jpg'];
  assert.equal(orphan.action, null);
  assert.equal(orphan.state, 'orphan');
  assert.match(orphan.why, /No egram post uses this copy, so there is no post to delete/);
  const shared = byName(exactGroup(svc, 'shared egram'))['shared.jpg'];
  assert.equal(shared.action, null);
  assert.match(shared.why, /egram has 2 posts using this copy/);
  const unknown = byName(exactGroup(svc, 'unknown egram'))['unknown.jpg'];
  assert.equal(unknown.action, null);
  assert.match(unknown.why, /has not said yet which posts use this copy/);
});

test('a purge refuses when the surviving copy is gone, and goes ahead when it is back', async (t) => {
  const { lib, svc, scan, ad } = egramDeleteSetup(t);
  const body = 'purge survivor bytes';
  write(path.join(lib, 'keep.jpg'), body, 1000);
  write(path.join(lib, 'extra.jpg'), body, 2000);
  await scan();
  await svc.act(exactGroup(svc, body).key, 'delete', { by: 'owner' });
  const entry = svc.trashList({ adult: 'show' }).items[0];
  fs.unlinkSync(path.join(lib, 'keep.jpg'));
  const refused = await svc.trashDelete([entry.id], 'owner');
  assert.equal(refused.done, 0);
  assert.match(refused.refused[0].error, /No other copy of this file could be verified/);
  assert.deepEqual(changes(ad).filter((c) => c[0] === 'purge'), [], 'egram was not asked to purge');
  assert.equal(svc.trashList({ adult: 'show' }).total, 1, 'the entry stays in the trash');
  write(path.join(lib, 'keep.jpg'), body, 1000);
  const del = await svc.trashDelete([entry.id], 'owner');
  assert.equal(del.done, 1);
  assert.deepEqual(changes(ad).at(-1), ['purge', '301:u301']);
});

test('18+ egram posts are deleted explicitly, never merged into a general copy', async (t) => {
  const adapters = new Map();
  const mixedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupesvc-mixed-')));
  t.after(() => fs.rmSync(mixedDir, { recursive: true, force: true }));
  const ctx = setup(t, { adapters, extra: [{ path: mixedDir, label: 'egram library', owner: 'app', app: 'egram', mixedAudience: true }] });
  const aud = { 'general.jpg': 'general', 'adult.jpg': 'adult', 'adult-keep.jpg': 'adult', 'general-extra.jpg': 'general' };
  const ad = stubAdapter({
    id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete'],
    lookup: (rels) => new Map(rels.map((r) => [r, { path: r, role: 'media', refs: [{ type: 'post', id: 1, audience: aud[r] }] }])),
  });
  adapters.set(mixedDir, ad);
  write(path.join(mixedDir, 'general.jpg'), 'mixed audience bytes', 1000);
  write(path.join(mixedDir, 'adult.jpg'), 'mixed audience bytes', 2000);
  write(path.join(mixedDir, 'adult-keep.jpg'), 'adult keeper bytes', 1000);
  write(path.join(mixedDir, 'general-extra.jpg'), 'adult keeper bytes', 2000);
  await ctx.scan();
  await ctx.svc.refreshAppAudience({ fresh: true });
  const g = exactGroup(ctx.svc, 'mixed audience bytes');
  const m = byName(g);
  assert.equal(m['adult.jpg'].audience, 'adult');
  assert.equal(m['adult.jpg'].action, 'delete');
  assert.equal(m['adult.jpg'].suggested, false);
  assert.match(m['adult.jpg'].why, /An 18\+ post in egram: deleting it keeps the general copy/);
  const g2 = exactGroup(ctx.svc, 'adult keeper bytes');
  const extra = byName(g2)['general-extra.jpg'];
  assert.equal(extra.action, 'delete');
  assert.match(extra.why, /keeps only the 18\+ copy/);
  const r = await ctx.svc.act(g.key, 'delete', { by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.deepEqual(changes(ad), [['deletePost', 'adult.jpg', sha('mixed audience bytes')]]);
});

// --- near duplicates and processed import copies ------------------------------
// A near match is a different file: an app post (or a processed import
// copy) goes only through Keep selected, one at a time, with the surviving
// library copy explicitly kept and verified on both sides.

const similarGroup = (svc, tab = 'photos') => svc.list({ tab, status: 'all', adult: 'show', limit: 200 }).items[0];
const byRel = (g) => Object.fromEntries(g.members.map((m) => [m.rel, m]));

test('a near egram copy is offered as a post delete against a different kept file, journaled, restorable and purge-guarded', async (t) => {
  const state = { survivorLive: true };
  const { lib, svc, scan, dx, ad, s } = egramDeleteSetup(t, {
    lookup: (rels) => new Map(rels.map((r) => [r, {
      path: r, role: 'media',
      refs: r === 'keep.jpg' && !state.survivorLive ? [] : [{ type: 'post', id: 1, audience: 'general' }],
    }])),
  });
  write(path.join(lib, 'keep.jpg'), 'near picture two', 1000);
  write(path.join(lib, 'extra.jpg'), 'near picture one', 2000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'near', score: 0.97, members: [{ sha256: sha('near picture one'), score: 1 }, { sha256: sha('near picture two'), score: 0.97 }] }]);
  svc.invalidate();
  await svc.refreshAppRefs();
  assert.ok(ad.calls.some((c) => c[0] === 'lookup' && c[1].includes('extra.jpg')), 'similar members are asked about, bounded');
  const g = similarGroup(svc);
  const m = byName(g);
  assert.equal(m['extra.jpg'].action, 'delete');
  assert.equal(m['extra.jpg'].state, 'delete');
  assert.equal(m['extra.jpg'].suggested, false, 'a near delete is never suggested');
  assert.equal(m['extra.jpg'].deleteTo, m['keep.jpg'].id);
  assert.match(m['extra.jpg'].why, /not identical; the kept copy \(keep\.jpg\) is a different file/);
  assert.equal(m['keep.jpg'].action, 'delete', 'the recommended copy can go when the other is kept instead');
  // Standalone and batch actions never take a near copy.
  await assert.rejects(svc.act(g.key, 'delete'), /never removed for you/);
  await assert.rejects(svc.act(g.key, 'trash_extras'), /never removed for you/);
  const dry = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: true });
  assert.equal(dry.similarSkipped, 1);
  const batch = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: false, expect: { files: 0 } });
  assert.equal(batch.done, 0);
  assert.deepEqual(changes(ad), []);
  const guard = guardWrites(t, [lib]);
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['keep.jpg'].id], by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0].deletedPost, true);
  assert.equal(r.done[0].near, true);
  assert.deepEqual(changes(ad), [['deletePost', 'extra.jpg', sha('near picture one'), { rel: 'keep.jpg', sha256: sha('near picture two') }]]);
  const op = dx.opsRecent()[0];
  assert.deepEqual([op.adapter, op.op, op.state], ['egram', 'delete-post', 'done']);
  assert.equal(JSON.parse(op.payload).keep_sha256, sha('near picture two'));
  assert.equal(JSON.parse(op.payload).near, true);
  const held = dx.appTrashHeld()[0];
  assert.equal(held.keep_sha256, sha('near picture two'));
  assert.match(held.reason, /near duplicate, different file kept/);
  const entry = svc.trashList({ adult: 'show' }).items[0];
  assert.equal(entry.deletedPost, true);
  assert.equal(entry.merged, false);
  assert.equal(entry.near, true);
  assert.equal(entry.expiresAt, null, 'a near entry has no retention expiry');
  // Restore is the existing adapter call, unchanged.
  const rr = await svc.trashRestore([entry.id], 'owner');
  assert.equal(rr.done.length, 1);
  assert.deepEqual(changes(ad).at(-1), ['restore', held.ref]);
  assert.deepEqual(dx.appTrashHeld(), []);
  // Delete again, then the retention clock must skip the near entry.
  const r2 = await svc.act(g.key, 'keep_selected', { keep: [m['keep.jpg'].id], by: 'owner' });
  assert.equal(r2.done.length, 1);
  const held2 = dx.appTrashHeld()[0];
  s.raw.prepare('UPDATE dx.app_trash SET at = 0 WHERE id = ?').run(held2.id);
  assert.equal(await svc.purgeAppTrash(), 0, 'retention never purges a near entry');
  assert.equal(dx.appTrashHeld().length, 1);
  guard.undo();
  assert.deepEqual(guard.offences, [], 'Grabbit wrote nothing in the egram folder');
  // Purge verifies the named keeper: its bytes, then its live post.
  const entry2 = svc.trashList({ adult: 'show' }).items[0];
  write(path.join(lib, 'keep.jpg'), 'tampered keeper', 1000);
  const refused = await svc.trashDelete([entry2.id], 'owner');
  assert.equal(refused.done, 0);
  assert.match(refused.refused[0].error, /copy kept in its place could not be verified/);
  assert.deepEqual(changes(ad).filter((c) => c[0] === 'purge'), [], 'egram was not asked to purge');
  write(path.join(lib, 'keep.jpg'), 'near picture two', 1000);
  state.survivorLive = false;
  const refused2 = await svc.trashDelete([entry2.id], 'owner');
  assert.equal(refused2.done, 0, 'no live post on the keeper, no purge');
  assert.deepEqual(changes(ad).filter((c) => c[0] === 'purge'), []);
  state.survivorLive = true;
  const del = await svc.trashDelete([entry2.id], 'owner');
  assert.equal(del.done, 1);
  assert.deepEqual(changes(ad).at(-1), ['purge', held2.ref]);
});

test('two near goers in one Keep selected call refuse everything before anything changes', async (t) => {
  const { lib, own, svc, scan, dx, ad } = egramDeleteSetup(t);
  write(path.join(lib, 'a.jpg'), 'near a', 1000);
  write(path.join(lib, 'b.jpg'), 'near b', 2000);
  write(path.join(lib, 'c.jpg'), 'near c', 3000);
  write(path.join(own, 'd.jpg'), 'near d', 4000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'similar', score: 0.9, members: ['near a', 'near b', 'near c', 'near d'].map((x) => ({ sha256: sha(x), score: 0.9 })) }]);
  svc.invalidate();
  await svc.refreshAppRefs();
  const g = similarGroup(svc);
  const m = byName(g);
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['d.jpg'].id] });
  assert.deepEqual(r.done, []);
  assert.equal(r.refused.length, 3);
  assert.match(r.refused[0].error, /Only one near-duplicate app copy can go at a time/);
  const r2 = await svc.act(g.key, 'keep_selected', { keep: [m['a.jpg'].id, m['d.jpg'].id] });
  assert.deepEqual(r2.done, [], 'two near goers refuse even the rest of the call');
  assert.deepEqual(changes(ad), [], 'nothing was asked of egram');
});

test('a near delete without the survivor explicitly kept is refused', async (t) => {
  const { lib, own, svc, scan, dx, ad } = egramDeleteSetup(t, {
    lookup: (rels) => new Map(rels.map((r) => [r, {
      path: r, role: 'media',
      refs: r === 'b.jpg' ? [{ type: 'post', id: 1 }, { type: 'post', id: 2 }] : [{ type: 'post', id: 3 }],
    }])),
  });
  write(path.join(lib, 'a.jpg'), 'solo near a', 1000);
  write(path.join(lib, 'b.jpg'), 'solo near b', 2000);
  write(path.join(own, 'd.jpg'), 'solo near d', 3000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'near', score: 0.97, members: ['solo near a', 'solo near b', 'solo near d'].map((x) => ({ sha256: sha(x), score: 0.97 })) }]);
  svc.invalidate();
  await svc.refreshAppRefs();
  const g = similarGroup(svc);
  const m = byName(g);
  assert.equal(m['a.jpg'].action, 'delete');
  assert.equal(m['a.jpg'].deleteTo, m['b.jpg'].id);
  assert.equal(m['b.jpg'].action, null, 'two posts use the survivor, so it has no delete of its own');
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['d.jpg'].id] });
  assert.deepEqual(r.done, []);
  assert.match(r.refused.find((x) => x.name === 'a.jpg').error, /no surviving egram copy is explicitly kept/);
  assert.deepEqual(changes(ad), []);
  // Keeping the survivor as well lets the one near copy go.
  const r2 = await svc.act(g.key, 'keep_selected', { keep: [m['b.jpg'].id, m['d.jpg'].id] });
  assert.equal(r2.done.length, 1);
  assert.deepEqual(changes(ad), [['deletePost', 'a.jpg', sha('solo near a'), { rel: 'b.jpg', sha256: sha('solo near b') }]]);
});

test('a near copy without refs, or across the 18+ line, is never offered', async (t) => {
  const noRefs = egramDeleteSetup(t, { lookup: () => new Map() });
  write(path.join(noRefs.lib, 'a.jpg'), 'unanswered a', 1000);
  write(path.join(noRefs.lib, 'b.jpg'), 'unanswered b', 2000);
  await noRefs.scan();
  noRefs.dx.replaceGroups('photo', [{ match: 'near', score: 0.97, members: [{ sha256: sha('unanswered a'), score: 1 }, { sha256: sha('unanswered b'), score: 0.97 }] }]);
  noRefs.svc.invalidate();
  await noRefs.svc.refreshAppRefs();
  const m1 = byName(similarGroup(noRefs.svc));
  assert.equal(m1['a.jpg'].action, null, 'fail closed without refs');
  assert.match(m1['b.jpg'].why, /has not said yet which posts use this copy/);

  const aud = { 'a.jpg': 'general', 'b.jpg': 'adult' };
  const crossed = egramDeleteSetup(t, {
    lookup: (rels) => new Map(rels.map((r) => [r, { path: r, role: 'media', refs: [{ type: 'post', id: 1, audience: aud[r] }] }])),
  });
  write(path.join(crossed.lib, 'a.jpg'), 'crossed a', 1000);
  write(path.join(crossed.lib, 'b.jpg'), 'crossed b', 2000);
  await crossed.scan();
  crossed.dx.replaceGroups('photo', [{ match: 'near', score: 0.97, members: [{ sha256: sha('crossed a'), score: 1 }, { sha256: sha('crossed b'), score: 0.97 }] }]);
  crossed.svc.invalidate();
  await crossed.svc.refreshAppRefs();
  const m2 = byName(similarGroup(crossed.svc));
  assert.equal(m2['a.jpg'].action, null);
  assert.equal(m2['b.jpg'].action, null);
  assert.match(m2['b.jpg'].why, /never matched across 18\+ and general/);
});

test('a processed import copy with identical library bytes is held by the app; a waiting import copy is untouched', async (t) => {
  const { imp, lib, own, svc, scan, dx, ad } = egramDeleteSetup(t);
  const body = 'processed import bytes';
  write(path.join(lib, 'post.jpg'), body, 1000);
  write(path.join(imp, '.processed', 'post.jpg'), body, 2000);
  write(path.join(imp, 'waiting.jpg'), body, 3000);
  write(path.join(own, 'copy.jpg'), body, 4000);
  await scan();
  const g = exactGroup(svc, body);
  const m = byRel(g);
  const processed = m[path.join('.processed', 'post.jpg')];
  assert.equal(processed.action, 'hold-import');
  assert.equal(processed.state, 'hold-import');
  assert.equal(processed.suggested, false);
  assert.equal(processed.holdImportTo, m['post.jpg'].id);
  assert.match(processed.why, /Already processed by egram: this import copy can be removed here; the same bytes stay/);
  assert.equal(m['waiting.jpg'].action, null);
  assert.match(m['waiting.jpg'].why, /Waiting in egram's import folder/);
  // No standalone or batch path takes it.
  assert.deepEqual((await svc.act(g.key, 'delete')).done, []);
  const dry = await svc.batch({ keys: [g.key], action: 'trash_extras', dryRun: true });
  assert.equal(dry.otherActions, 1, 'the processed import copy is counted apart, never batched');
  assert.deepEqual(changes(ad), []);
  const before = { imp: snapshot(imp), lib: snapshot(lib) };
  const guard = guardWrites(t, [imp, lib]);
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['post.jpg'].id, m['copy.jpg'].id], by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0].heldImport, true);
  assert.deepEqual(r.refused.map((x) => x.name), ['waiting.jpg']);
  assert.deepEqual(changes(ad), [['holdImport', path.join('.processed', 'post.jpg'), sha(body), { rel: 'post.jpg', sha256: sha(body) }]]);
  const held = dx.appTrashHeld()[0];
  assert.equal(held.root, imp);
  assert.equal(held.keep_sha256, sha(body));
  assert.match(held.reason, /processed import copy.*identical library copy kept/);
  const op = dx.opsRecent()[0];
  assert.deepEqual([op.op, op.state], ['hold-import', 'done']);
  assert.equal(JSON.parse(op.payload).keep_sha256, sha(body));
  const entry = svc.trashList({ adult: 'show' }).items[0];
  assert.equal(entry.heldImport, true);
  assert.equal(entry.merged, false);
  // Restore moves it back through the app; Grabbit wrote nothing itself.
  const rr = await svc.trashRestore([entry.id], 'owner');
  assert.equal(rr.done.length, 1);
  assert.deepEqual(changes(ad).at(-1), ['restore', held.ref]);
  guard.undo();
  assert.deepEqual(guard.offences, [], 'Grabbit wrote nothing in the import or library folder');
  assert.deepEqual({ imp: snapshot(imp), lib: snapshot(lib) }, before, 'the waiting copy and everything else stayed');
  // Hold it again and purge: the keeper is verified first.
  const r2 = await svc.act(g.key, 'keep_selected', { keep: [m['post.jpg'].id, m['copy.jpg'].id], by: 'owner' });
  assert.equal(r2.done.length, 1);
  const entry2 = svc.trashList({ adult: 'show' }).items[0];
  write(path.join(lib, 'post.jpg'), 'tampered library copy', 1000);
  const refused = await svc.trashDelete([entry2.id], 'owner');
  assert.equal(refused.done, 0);
  assert.deepEqual(changes(ad).filter((c) => c[0] === 'purge'), []);
  write(path.join(lib, 'post.jpg'), body, 1000);
  const del = await svc.trashDelete([entry2.id], 'owner');
  assert.equal(del.done, 1);
  assert.equal(changes(ad).at(-1)[0], 'purge');
});

test('a near processed import copy is held against a different library file, one near copy at a time', async (t) => {
  const state = { survivorLive: true };
  const { imp, lib, svc, scan, dx, ad, s } = egramDeleteSetup(t, {
    lookup: (rels) => new Map(rels.map((r) => [r, {
      path: r, role: 'media',
      refs: r === 'keep.jpg' && !state.survivorLive ? [] : [{ type: 'post', id: 1, audience: 'general' }],
    }])),
  });
  write(path.join(lib, 'keep.jpg'), 'import near keep', 1000);
  write(path.join(imp, '.processed', 'near.jpg'), 'import near copy', 2000);
  write(path.join(lib, 'extra.jpg'), 'import near extra', 3000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'near', score: 0.97, members: ['import near keep', 'import near copy', 'import near extra'].map((x) => ({ sha256: sha(x), score: 0.97 })) }]);
  svc.invalidate();
  await svc.refreshAppRefs();
  const g = similarGroup(svc);
  const m = byName(g);
  assert.equal(m['near.jpg'].action, 'hold-import');
  assert.equal(m['near.jpg'].suggested, false);
  assert.match(m['near.jpg'].why, /Already processed by egram.*not identical; the kept egram library copy \(keep\.jpg\) is a different file/);
  assert.equal(m['extra.jpg'].action, 'delete');
  // The import copy and the near post delete together refuse the call.
  const both = await svc.act(g.key, 'keep_selected', { keep: [m['keep.jpg'].id] });
  assert.deepEqual(both.done, []);
  assert.match(both.refused[0].error, /Only one near-duplicate app copy can go at a time/);
  assert.deepEqual(changes(ad), []);
  const guard = guardWrites(t, [imp, lib]);
  const r = await svc.act(g.key, 'keep_selected', { keep: [m['keep.jpg'].id, m['extra.jpg'].id], by: 'owner' });
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0].heldImport, true);
  assert.equal(r.done[0].near, true);
  assert.deepEqual(changes(ad), [['holdImport', path.join('.processed', 'near.jpg'), sha('import near copy'), { rel: 'keep.jpg', sha256: sha('import near keep') }]]);
  const held = dx.appTrashHeld()[0];
  assert.equal(held.keep_sha256, sha('import near keep'));
  assert.match(held.reason, /near duplicate, different library file kept/);
  const entry = svc.trashList({ adult: 'show' }).items[0];
  assert.equal(entry.near, true);
  assert.equal(entry.expiresAt, null);
  s.raw.prepare('UPDATE dx.app_trash SET at = 0 WHERE id = ?').run(held.id);
  assert.equal(await svc.purgeAppTrash(), 0, 'retention never purges a near import entry');
  guard.undo();
  assert.deepEqual(guard.offences, []);
  state.survivorLive = false;
  const refused = await svc.trashDelete([entry.id], 'owner');
  assert.equal(refused.done, 0, 'no live post on the keeper, no purge');
  assert.deepEqual(changes(ad).filter((c) => c[0] === 'purge'), []);
  state.survivorLive = true;
  const rr = await svc.trashRestore([entry.id], 'owner');
  assert.equal(rr.done.length, 1, 'restore still works through the app');
});

test('an import copy already gone is done without a trash record, and only with a verified survivor', async (t) => {
  const state = { cLive: true };
  const { imp, lib, svc, scan, dx, ad } = egramDeleteSetup(t, {
    lookup: (rels) => new Map(rels.map((r) => [r, {
      path: r, role: 'media',
      refs: r === 'c.jpg' && !state.cLive ? [] : [{ type: 'post', id: 1, audience: 'general' }],
    }])),
    holdImport: () => ({ ok: true, alreadyGone: true, id: null }),
  });
  write(path.join(lib, 'a.jpg'), 'gone import a', 1000);
  write(path.join(imp, '.processed', 'a.jpg'), 'gone import a', 2000);
  write(path.join(lib, 'b.jpg'), 'gone import b', 1000);
  write(path.join(imp, '.processed', 'b.jpg'), 'gone import b', 2000);
  write(path.join(lib, 'c.jpg'), 'gone import c', 1000);
  write(path.join(imp, '.processed', 'c.jpg'), 'gone import c', 2000);
  await scan();
  // The file is still there when Grabbit verifies it; the app finds it
  // gone and verifies the survivor itself.
  const ga = exactGroup(svc, 'gone import a');
  const ra = await svc.act(ga.key, 'keep_selected', { keep: [byRel(ga)['a.jpg'].id] });
  assert.equal(ra.done.length, 1);
  assert.equal(ra.done[0].alreadyGone, true);
  assert.equal(ra.bytes, 0, 'nothing was freed by this call');
  assert.deepEqual(dx.appTrashHeld(), [], 'no trash record for a copy nothing holds');
  assert.deepEqual(dx.opsRecent().map((o) => [o.op, o.state]), [['hold-import', 'done']]);
  // The file went before Grabbit verified it: still asked, still done.
  fs.unlinkSync(path.join(imp, '.processed', 'b.jpg'));
  const gb = exactGroup(svc, 'gone import b');
  const rb = await svc.act(gb.key, 'keep_selected', { keep: [byRel(gb)['b.jpg'].id] });
  assert.equal(rb.done.length, 1);
  assert.equal(rb.done[0].alreadyGone, true);
  assert.deepEqual(dx.appTrashHeld(), []);
  assert.equal(changes(ad).filter((c) => c[0] === 'holdImport').length, 2);
  // Without a verifiable survivor the copy is refused and the app is
  // never asked to hold it.
  state.cLive = false;
  const gc = exactGroup(svc, 'gone import c');
  const rc = await svc.act(gc.key, 'keep_selected', { keep: [byRel(gc)['c.jpg'].id] });
  assert.deepEqual(rc.done, []);
  assert.equal(changes(ad).filter((c) => c[0] === 'holdImport').length, 2, 'egram was not asked without a survivor');
  assert.ok(fs.existsSync(path.join(imp, '.processed', 'c.jpg')), 'the import copy stayed');
});

test('a similar group is represented by the library copy, not the processed import copy of the same bytes', async (t) => {
  const { imp, lib, svc, scan, dx } = egramDeleteSetup(t);
  write(path.join(imp, '.processed', 'x.jpg'), 'represented x', 1000);
  write(path.join(lib, 'x.jpg'), 'represented x', 2000);
  write(path.join(lib, 'y.jpg'), 'represented y', 3000);
  await scan();
  dx.replaceGroups('photo', [{ match: 'near', score: 0.97, members: [{ sha256: sha('represented x'), score: 1 }, { sha256: sha('represented y'), score: 0.97 }] }]);
  svc.invalidate();
  await svc.refreshAppRefs();
  const g = similarGroup(svc);
  assert.equal(g.members.length, 2);
  const x = g.members.find((m) => m.sha256 === sha('represented x'));
  assert.equal(x.rel, 'x.jpg');
  assert.equal(x.rootLabel, 'egram library');
  assert.equal(x.copies, 2);
  assert.equal(x.action, 'delete', 'the library copy can stand as survivor or go itself');
});

test('partial matches and related renditions never offer a near delete', async (t) => {
  const { lib, svc, scan, dx, ad } = egramDeleteSetup(t);
  write(path.join(lib, 'source.mp4'), 'partial source', 1000);
  write(path.join(lib, 'clip.mp4'), 'partial clip', 2000);
  write(path.join(lib, 'movie.mp4'), 'rendition original', 1000);
  write(path.join(lib, 'movie.web.mp4'), 'rendition web', 2000);
  await scan();
  dx.replaceGroups('video', [
    { match: 'partial', score: 0.9, members: [{ sha256: sha('partial source'), score: 1 }, { sha256: sha('partial clip'), score: 0.9 }] },
    { match: 'reencoded', score: 0.9, members: [{ sha256: sha('rendition original'), score: 1 }, { sha256: sha('rendition web'), score: 0.9 }] },
  ]);
  svc.invalidate();
  await svc.refreshAppRefs();
  const groups = svc.list({ tab: 'videos', status: 'all', adult: 'show', limit: 200 }).items;
  assert.equal(groups.length, 2);
  for (const g of groups) {
    for (const m of g.members) assert.equal(m.action, null, `${g.match} ${m.name} has no action`);
  }
  const partial = groups.find((g) => g.match === 'partial');
  assert.match(partial.members.find((m) => !m.recommended).why, /different videos: nothing to remove/);
  const rendition = groups.find((g) => g.match === 'reencoded');
  assert.match(byName(rendition)['movie.web.mp4'].why, /related versions, both stay/);
  assert.deepEqual(changes(ad), []);
});

// A near duplicate in Grabbit's own trash mirrors the app-held model: no
// retention expiry, the retention purge and emptying leave it, and only a
// confirmed delete with the named keeper verified removes it. A legacy
// entry with only the Similar reason counts as near, but has no recorded
// keeper to verify, so even a confirmed delete refuses it.
test('a local near trash entry has no expiry and deletes only with near confirmation', async (t) => {
  const { own, svc, scan, s, dx, trash, trashDir } = setup(t);
  write(path.join(own, 'keep.jpg'), 'local keeper', 1000);
  write(path.join(own, 'extra.jpg'), 'local near copy', 2000);
  await scan();
  const extraId = s.dupeMembers(sha('local near copy'))[0].id;
  const keepId = s.dupeMembers(sha('local keeper'))[0].id;
  const tid = await trash.removeSimilar(extraId, keepId, { by: 'owner', reason: 'Similar photo (near)' });
  const nearEntryId = `g${tid}`;
  // A legacy entry from before the keeper was recorded.
  write(path.join(trashDir, 'held-legacy'), 'legacy near copy');
  const legacyId = s.trashAdd({
    file_id: null, root: own, rel: 'legacy.jpg', sha256: sha('legacy near copy'),
    bytes: Buffer.byteLength('legacy near copy'), trash_name: 'held-legacy', by: 'owner',
  }, 0);
  dx.putTrashMeta(legacyId, {
    reason: 'Similar video (similar)', app: 'Grabbit', kind: 'video', audience: 'unknown',
    keep_root: null, keep_rel: null, keep_sha256: null,
  });
  // Both long past any hold time.
  s.raw.prepare('UPDATE dupe_trash SET at = 0 WHERE id = ?').run(tid);

  const entries = svc.trashEntries();
  assert.equal(entries.length, 2);
  for (const e of entries) {
    assert.equal(e.source, 'grabbit');
    assert.equal(e.near, true, `${e.name} is a near entry`);
    assert.equal(e.expiresAt, null, 'a near entry has no retention expiry');
  }
  assert.equal(svc.trashSummary().nearFiles, 2);
  // Retention leaves both, and a shorter hold time counts neither as due.
  assert.equal(await svc.purgeGrabbitTrash(), 0, 'retention never purges a local near entry');
  assert.equal(svc.trashEntries().length, 2);
  assert.throws(() => svc.setCfg({ trashRetentionDays: 7 }), /deletes 0 held copies/);
  // A plain delete, and a confirmation that is not the boolean true, refuse.
  const refused = await svc.trashDelete([nearEntryId], 'owner');
  assert.equal(refused.done, 0);
  assert.match(refused.refused[0].error, /near duplicate.*no exact copy remains/);
  const refused2 = await svc.trashDelete([nearEntryId], 'owner', { confirmNear: 'yes' });
  assert.equal(refused2.done, 0);
  // Emptying never carries the confirmation: both stay, counted refused.
  const summary = svc.trashSummary();
  const emptied = await svc.trashEmpty({ files: summary.files, bytes: summary.bytes, fingerprint: summary.fingerprint }, 'owner');
  assert.equal(emptied.done, 0);
  assert.equal(emptied.refused.length, 2);
  assert.equal(svc.trashEntries().length, 2);
  // Confirmed: the entry with a recorded, intact keeper goes; the legacy
  // entry has no keeper to verify and stays.
  const del = await svc.trashDelete([nearEntryId, `g${legacyId}`], 'owner', { confirmNear: true });
  assert.equal(del.done, 1);
  assert.equal(del.refused.length, 1);
  assert.match(del.refused[0].error, /no kept copy was recorded/);
  assert.equal(fs.readFileSync(path.join(own, 'keep.jpg'), 'utf8'), 'local keeper');
  const left = svc.trashEntries();
  assert.equal(left.length, 1);
  assert.equal(left[0].id, `g${legacyId}`);
  assert.equal(svc.trashSummary().nearFiles, 1);
});

// An adult item's file in a general folder: the folder says nothing, so the
// trash entry must take its class from the item (and the keeper), both when
// it is recorded and when it is listed. Recorded as unknown it was listed
// in the hide view with a preview of the original bytes.
test('a trashed copy of an adult item in general folders is hidden as 18+, even with unknown or missing metadata', async (t) => {
  const { own, svc, scan, s, dx, trash } = setup(t);
  const body = 'adult item bytes';
  s.upsert({ key: 'id:x:adult1', filename: 'clip.jpg', creator: 'ann', audience: 'adult', kind: 'image' });
  write(path.join(own, 'clip.jpg'), body, 1000);
  write(path.join(own, 'sub', 'clip.jpg'), body, 2000);
  await scan();
  const members = s.dupeMembers(sha(body));
  assert.equal(members.length, 2);
  assert.ok(members.every((m) => m.item_id != null && m.audience === 'adult'), 'both copies link to the adult item');
  const tid = await trash.remove(members[1].id, { by: 'owner', plannedKeep: members[0].id, reason: 'Identical copy' });
  // The write path records the item's class, not the folder's silence.
  assert.equal(dx.trashMeta(tid).audience, 'adult');
  const hidden = svc.trashList({ adult: 'hide' });
  assert.equal(hidden.total, 0);
  assert.equal(hidden.hiddenAdult, 1);
  const shown = svc.trashList({ adult: 'show' });
  assert.equal(shown.total, 1);
  assert.equal(shown.items[0].id, `g${tid}`);
  assert.equal(shown.items[0].audience, 'adult');
  assert.equal(shown.items[0].preview, true, 'the 18+ view may preview it');
  // An entry recorded before the item was looked up: the listing derives
  // the class again and still hides it.
  const meta = dx.trashMeta(tid);
  dx.putTrashMeta(tid, { ...meta, audience: 'unknown' });
  assert.equal(svc.trashList({ adult: 'hide' }).total, 0, 'unknown metadata does not soften an adult item');
  assert.equal(svc.trashList({ adult: 'hide' }).hiddenAdult, 1);
  // And an entry with no metadata at all (before 3.0.4) is hidden the same.
  s.raw.prepare('DELETE FROM dx.trash_meta WHERE trash_id = ?').run(tid);
  assert.equal(svc.trashList({ adult: 'hide' }).total, 0, 'missing metadata does not soften an adult item');
  assert.equal(svc.trashList({ adult: 'hide' }).hiddenAdult, 1);
  assert.equal(svc.trashAudience(s.trashGet(tid)), 'adult');
  // Unknown is still shown: a copy with no item and no adult signal is
  // listed in the hide view, preview and all, as before.
  write(path.join(own, 'plain.jpg'), 'plain bytes', 1000);
  write(path.join(own, 'sub', 'plain.jpg'), 'plain bytes', 2000);
  await scan();
  const plain = s.dupeMembers(sha('plain bytes'));
  await trash.remove(plain[1].id, { by: 'owner', plannedKeep: plain[0].id, reason: 'Identical copy' });
  const list = svc.trashList({ adult: 'hide' });
  assert.equal(list.total, 1);
  assert.equal(list.hiddenAdult, 1);
  assert.equal(list.items[0].audience, 'unknown');
  assert.equal(list.items[0].preview, true);
});

// A stored filename link from before links were judged with the file in
// hand: the real file was renamed, and a same-named copy in the 18+
// library (or in cache) carries a general item's link. The wrong copy
// must not become the keeper or count as referenced/original, and the
// renamed real copy must not be suggested for the trash.
test('a wrong copy carrying the item name does not take the keep choice from the renamed real copy', async (t) => {
  const { own, adult, svc, scan, s, trash } = setup(t);
  const cases = [
    { body: 'renamed versus adult', real: path.join(own, 'renamed-a.mp4'), wrong: path.join(adult, 'clip-a.mp4'), name: 'clip-a.mp4' },
    { body: 'renamed versus cache', real: path.join(own, 'renamed-b.mp4'), wrong: path.join(own, 'cache', 'clip-b.mp4'), name: 'clip-b.mp4' },
  ];
  for (const c of cases) {
    c.item = s.upsert({ key: `id:x:${c.name}`, filename: c.name, creator: 'ann', audience: 'general' });
    write(c.real, c.body, 5000);
    write(c.wrong, c.body, 1000);
  }
  await scan();
  // The scanner no longer links the wrong copies; put the legacy link
  // back, as an unchanged file scanned before would still carry it.
  for (const c of cases) {
    const row = s.dupeMembers(sha(c.body)).find((m) => path.join(m.root, m.rel) === c.wrong);
    assert.equal(row.link, 'ambiguous', c.name);
    s.raw.prepare("UPDATE file_hashes SET link = 'filename', item_id = ? WHERE id = ?").run(c.item.id, row.id);
  }
  svc.invalidate();
  for (const c of cases) {
    const g = svc.build().groups.find((x) => x.key === `exact:${sha(c.body)}`);
    const real = g.members.find((m) => path.join(m.root, m.rel) === c.real);
    const wrong = g.members.find((m) => path.join(m.root, m.rel) === c.wrong);
    assert.equal(g.keepId, real.id, c.name);
    assert.equal(real.recommended, true, c.name);
    assert.ok(!real.suggested, c.name);
    assert.equal(wrong.referenced, false, c.name);
    assert.equal(wrong.original, false, c.name);
    assert.equal(wrong.item, null, c.name);
    assert.ok(!wrong.suggested, c.name);
    assert.ok(!(wrong.reasons || []).some((r) => /In use|original download/.test(r)), c.name);
    const pub = exactGroup(svc, c.body);
    assert.equal(pub.keepId, real.id, c.name);
    assert.ok(!pub.members.find((m) => m.id === real.id).suggested, c.name);
  }
  // Both copies carry the item name: the wrong link does not release
  // the real copy for removal.
  const body = 'both carry the name';
  const item = s.upsert({ key: 'id:x:clip-c', filename: 'clip-c.mp4', creator: 'ann', audience: 'general' });
  write(path.join(own, 'clip-c.mp4'), body, 5000);
  write(path.join(adult, 'clip-c.mp4'), body, 1000);
  await scan();
  const rows = s.dupeMembers(sha(body));
  const realRow = rows.find((m) => m.root === own);
  const wrongRow = rows.find((m) => m.root === adult);
  assert.equal(realRow.link, 'filename');
  assert.equal(realRow.item_id, item.id);
  s.raw.prepare("UPDATE file_hashes SET link = 'filename', item_id = ? WHERE id = ?").run(item.id, wrongRow.id);
  svc.invalidate();
  const g = exactGroup(svc, body);
  assert.equal(g.keepId, realRow.id);
  assert.ok(!g.members.find((m) => m.id === realRow.id).suggested);
  await assert.rejects(
    trash.remove(realRow.id, { by: 'owner', plannedKeep: wrongRow.id, reason: 'Identical copy' }),
    /only copy linked/,
  );
  assert.ok(fs.existsSync(path.join(own, 'clip-c.mp4')));
});

// --- a group that changed while its page was open ----------------------------------

async function changedGroup(t) {
  const env = setup(t);
  const { own, scan, dx, svc } = env;
  for (const n of ['a', 'b', 'x', 'y']) write(path.join(own, `${n}.jpg`), `picture ${n}`, 1000);
  await scan();
  const put = (...names) => {
    dx.replaceGroups('photo', [{ match: 'similar', score: 0.9, members: names.map((n) => ({ sha256: sha(`picture ${n}`), score: 0.9 })) }]);
    svc.invalidate();
  };
  put('a', 'b');
  return { ...env, put, shown: svc.list({ tab: 'photos' }).items[0] };
}
const decisionsOf = (dx) => ({ pairs: [...dx.allDecisions()], reviews: [...dx.reviewsFor('photo').keys()] });

test('every action on a similar group is refused when the group is not the one the page showed', async (t) => {
  const { own, dx, svc, put, shown } = await changedGroup(t);
  assert.match(shown.mark, /^[0-9a-f]{32}$/);
  const files = snapshot(own);
  const refused = async (label, mark) => {
    for (const action of ['keep', 'keep_both', 'keep_selected', 'trash_extras', 'mark_known', 'ignore', 'reopen', 'merge', 'hold', 'delete']) {
      await assert.rejects(svc.act(shown.key, action, { keep: [shown.members[0].id], mark }),
        (e) => e.status === 409 && e.code === 'group_changed' && /This group has changed/.test(e.message), `${action}, ${label}`);
    }
    for (const dryRun of [true, false]) {
      await assert.rejects(svc.batch({ keys: [shown.key], marks: new Map(mark ? [[shown.key, mark]] : []), action: 'mark_reviewed', dryRun }),
        (e) => e.code === 'group_changed', `batch, ${label}`);
    }
  };
  await refused('no mark sent', null);
  // The old numbering gave the same number to other files. Forced here: the
  // mark must hold on its own.
  dx.replaceGroups('photo', []);
  const at = (names) => JSON.stringify(names.map((n) => ({ sha256: sha(`picture ${n}`), score: 0.9 })));
  svc.db.prepare(`INSERT INTO dx.sim_groups (id, kind, match, score, signature, members, run, at) VALUES (?, 'photo', 'similar', 0.9, 'photo:forced', ?, 1, 1)`)
    .run(Number(shown.key.split(':')[1]), at(['x', 'y']));
  svc.invalidate();
  assert.equal(svc.list({ tab: 'photos' }).items[0].key, shown.key, 'the number now names other files');
  await refused('the number names other files', shown.mark);
  put('x', 'y');
  await refused('the number is retired', shown.mark);
  assert.deepEqual(decisionsOf(dx), { pairs: [], reviews: [] });
  assert.deepEqual(snapshot(own), files);
});

test('an unchanged group still takes its actions after a regroup, also in a batch', async (t) => {
  const { dx, svc, put, shown } = await changedGroup(t);
  put('b', 'a');
  assert.equal((await svc.act(shown.key, 'ignore', { mark: shown.mark })).status, 'ignored');
  assert.equal((await svc.act(shown.key, 'reopen', { mark: shown.mark })).status, 'open');
  const pick = await svc.batch({ filter: { tab: 'photos' }, action: 'mark_reviewed', dryRun: true });
  assert.deepEqual(pick.marks, { [shown.key]: shown.mark });
  const out = await svc.batch({ keys: pick.keys, marks: new Map(Object.entries(pick.marks)), action: 'mark_reviewed', dryRun: false });
  assert.equal(out.done, 1);
  assert.equal((await svc.act(shown.key, 'keep_both', { mark: shown.mark })).status, 'keep_all');
  assert.equal(dx.allDecisions().size, 1);
});

test('one changed group refuses a whole batch before anything is marked', async (t) => {
  const { own, scan, dx, svc, shown } = await changedGroup(t);
  write(path.join(own, 'same1.jpg'), 'same bytes', 1000);
  write(path.join(own, 'same2.jpg'), 'same bytes', 2000);
  await scan();
  svc.invalidate();
  const exact = svc.list({ tab: 'identical' }).items[0];
  assert.match(exact.mark, /^[0-9a-f]{32}$/);
  // An exact key is its content, so a decision about it needs no mark.
  await assert.rejects(svc.batch({ keys: [exact.key, shown.key], marks: new Map([[shown.key, '0'.repeat(32)]]), action: 'ignore', dryRun: false }), (e) => e.status === 409);
  assert.equal(svc.findGroup(exact.key).status, 'open');
  assert.equal((await svc.batch({ keys: [exact.key, shown.key], marks: new Map([[shown.key, shown.mark]]), action: 'ignore', dryRun: false })).done, 2);
  assert.equal(dx.reviewsFor('photo').size, 1);
});

test('a regroup while a removing action asks the app stops that action', async (t) => {
  const { own, svc, put, shown } = await changedGroup(t);
  const files = snapshot(own);
  const ask = svc.refreshAppRefs;
  svc.refreshAppRefs = async (...a) => { const r = await ask.apply(svc, a); put('a', 'b', 'x'); return r; };
  await assert.rejects(svc.act(shown.key, 'keep_selected', { keep: [shown.members[0].id], mark: shown.mark }), (e) => e.code === 'group_changed');
  assert.deepEqual(snapshot(own), files);
});

// --- decisions when a regroup changes the files of a group -------------------------

const photoGroup = (svc) => svc.list({ tab: 'photos', status: 'all' }).items[0];

test('a decision follows a group that lost a file, and reopen takes it back', async (t) => {
  for (const [action, status] of [['keep', 'reviewed'], ['ignore', 'ignored'], ['mark_known', 'reviewed']]) {
    const { dx, svc, put } = await changedGroup(t);
    put('a', 'b', 'x');
    let g = photoGroup(svc);
    await svc.act(g.key, action, { mark: g.mark });
    put('a', 'b');
    g = photoGroup(svc);
    assert.equal(g.status, status, action);
    assert.equal(g.earlier, null);
    await svc.act(g.key, 'reopen', { mark: g.mark });
    g = photoGroup(svc);
    assert.equal(g.status, 'open', `${action}: reopened`);
    assert.equal(g.earlier, null, 'reopened on purpose: no word about the old decision');
    assert.deepEqual([...dx.reviewsFor('photo').values()].map((r) => r.decision).sort(), ['open', status].sort());
    // Another decision replaces the note that it was reopened.
    await svc.act(g.key, 'ignore', { mark: g.mark });
    assert.equal(photoGroup(svc).status, 'ignored');
  }
});

test('reopening one part of a split group leaves the decision about the other part', async (t) => {
  const { dx, svc, put } = await changedGroup(t);
  const pair = (...names) => ({ match: 'similar', score: 0.9, members: names.map((n) => ({ sha256: sha(`picture ${n}`), score: 0.9 })) });
  const statusOf = (n) => svc.list({ tab: 'photos', status: 'all' }).items.find((g) => g.members.some((m) => m.name === `${n}.jpg`)).status;
  put('a', 'b', 'x', 'y');
  let g = photoGroup(svc);
  await svc.act(g.key, 'ignore', { mark: g.mark });
  dx.replaceGroups('photo', [pair('a', 'b'), pair('x', 'y')]);
  svc.invalidate();
  assert.deepEqual([statusOf('a'), statusOf('x')], ['ignored', 'ignored']);
  g = svc.list({ tab: 'photos', status: 'all' }).items.find((z) => z.members.some((m) => m.name === 'a.jpg'));
  await svc.act(g.key, 'reopen', { mark: g.mark });
  assert.deepEqual([statusOf('a'), statusOf('x')], ['open', 'ignored']);
});

test('a reviewed row without a note, as older builds left after a removal, judges only its own group', async (t) => {
  const { dx, svc, put } = await changedGroup(t);
  put('a', 'b', 'x');
  dx.setReview(photoGroup(svc).signature, 'photo', 'reviewed', { by: 'owner' });
  svc.invalidate();
  assert.equal(photoGroup(svc).status, 'reviewed');
  put('a', 'b');
  const g = photoGroup(svc);
  assert.equal(g.status, 'open');
  assert.equal(g.earlier, null);
});

// --- removing actions and copies the page never showed ------------------------------

test('a removing action is refused when another file with the same bytes took a copy\'s place', async (t) => {
  const { own, scan, svc, shown } = await changedGroup(t);
  const a = shown.members.find((m) => m.name === 'a.jpg');
  // Same contents, another file: the group number and the contents still match.
  fs.rmSync(path.join(own, 'b.jpg'));
  write(path.join(own, 'elsewhere', 'b2.jpg'), 'picture b', 1000);
  await scan();
  const now = svc.list({ tab: 'photos' }).items[0];
  assert.equal(now.key, shown.key);
  assert.equal(now.signature, shown.signature);
  const files = snapshot(own);
  await assert.rejects(svc.act(shown.key, 'keep_selected', { keep: [a.id], mark: shown.mark }), (e) => e.code === 'group_changed');
  assert.deepEqual(snapshot(own), files);
  assert.equal((await svc.act(now.key, 'keep_selected', { keep: [a.id], mark: now.mark })).done.length, 1);
});

test('a file that got other contents in the same place is never removed on an old choice', async (t) => {
  const { s, own, svc, shown } = await changedGroup(t);
  const stays = shown.members.find((m) => m.id === shown.keepId);
  const goes = shown.members.find((m) => m.id !== shown.keepId);
  // The scan has read new contents into a row while the list is still cached.
  const replace = (m, body) => {
    write(path.join(own, m.name), body, 3000);
    const st = fs.statSync(path.join(own, m.name));
    s.raw.prepare('UPDATE file_hashes SET sha256 = ?, bytes = ?, mtime_ms = ?, ino = ? WHERE id = ?').run(sha(body), st.size, st.mtimeMs, st.ino, m.id);
  };
  for (const changed of [goes, stays]) {
    for (const m of [goes, stays]) replace(m, `picture ${m.name[0]}`);
    svc.invalidate();
    const g = svc.build().groups.find((x) => x.key === shown.key);
    replace(changed, 'something else entirely');
    const files = snapshot(own);
    const out = await svc.applyGroup(g, 'keep_selected', { keep: [stays.id] });
    assert.equal(out.done.length, 0);
    assert.match(out.refused[0].error, /changed since you chose/, `${goes.name} goes, ${changed.name} changed`);
    assert.deepEqual(snapshot(own), files);
  }
});

test('a copy the page said would stay is not removed when the app\'s fresh answer allows it', async (t) => {
  const { svc, shown } = await changedGroup(t);
  const stays = shown.keepId;
  const applied = [];
  svc.applyMember = async (g, m) => { applied.push(m.name); return {}; };
  // What was shown: the second copy stays whatever is chosen.
  const plan = svc.planSimilar;
  let allowed = false;
  svc.planSimilar = (members, match) => {
    const p = plan.call(svc, members, match);
    if (!allowed) for (const m of members) if (m.id !== stays) { m.action = null; m.why = 'Kept'; }
    return p;
  };
  svc.invalidate();
  const g = svc.list({ tab: 'photos' }).items[0];
  svc.refreshAppRefs = async () => { allowed = true; svc.invalidate(); };
  await assert.rejects(svc.act(g.key, 'keep_selected', { keep: [stays], mark: g.mark }), (e) => e.code === 'group_changed');
  assert.deepEqual(applied, []);
  // A decision is about the contents only, so it is still taken.
  assert.equal((await svc.act(g.key, 'ignore', { mark: g.mark })).status, 'ignored');
  const now = svc.list({ tab: 'photos', status: 'all' }).items[0];
  await svc.act(now.key, 'keep_selected', { keep: [stays], mark: now.mark });
  assert.equal(applied.length, 1);
});

test('removing identical copies needs the mark of the group as shown, one by one and in a batch', async (t) => {
  const { own, scan, svc } = setup(t);
  for (const n of ['one', 'two']) write(path.join(own, `${n}.jpg`), 'same bytes', 1000);
  await scan();
  const shown = svc.list({ tab: 'identical' }).items[0];
  write(path.join(own, 'three.jpg'), 'same bytes', 1000);
  await scan();
  const files = snapshot(own);
  const changed = (e) => e.status === 409 && e.code === 'group_changed';
  for (const mark of [shown.mark, null]) {
    for (const action of ['keep_selected', 'trash_extras', 'merge', 'hold', 'delete']) {
      await assert.rejects(svc.act(shown.key, action, { keep: [shown.members[0].id], mark }), changed, `${action}, ${mark}`);
    }
    for (const dryRun of [true, false]) {
      await assert.rejects(svc.batch({ keys: [shown.key], marks: new Map(mark ? [[shown.key, mark]] : []), action: 'trash_extras', dryRun, expect: { files: 2 } }), changed);
    }
  }
  assert.deepEqual(snapshot(own), files);
  const now = svc.list({ tab: 'identical' }).items[0];
  const out = await svc.batch({ keys: [now.key], marks: new Map([[now.key, now.mark]]), action: 'trash_extras', dryRun: false, expect: { files: 2 } });
  assert.equal(out.done, 2);
});

test('a group with a new file opens again and says it was judged before', async (t) => {
  const { svc, put } = await changedGroup(t);
  let g = photoGroup(svc);
  await svc.act(g.key, 'ignore', { mark: g.mark });
  put('a', 'b', 'x');
  g = photoGroup(svc);
  assert.equal(g.status, 'open');
  assert.equal(g.earlier.decision, 'ignored');
  assert.equal(g.earlier.added, 1);
  put('a', 'b', 'x', 'y');
  assert.equal(photoGroup(svc).earlier.added, 2);
  // One shared file says nothing about the others.
  put('a', 'x');
  g = photoGroup(svc);
  assert.equal(g.status, 'open');
  assert.equal(g.earlier, null);
  put('a', 'b');
  assert.equal(photoGroup(svc).status, 'ignored', 'the judged group itself');
});

test('removing one copy does not judge the copies that stay', async (t) => {
  const { svc, dx, put } = await changedGroup(t);
  put('a', 'b', 'x');
  let g = photoGroup(svc);
  const keep = g.members.slice(0, 2).map((m) => m.id);
  const out = await svc.act(g.key, 'keep_selected', { keep, mark: g.mark });
  assert.equal(out.done.length, 1);
  assert.equal(dx.reviewsFor('photo').size, 1);
  g = photoGroup(svc);
  assert.equal(g.files, 2);
  assert.equal(g.status, 'open');
  assert.equal(g.earlier, null);
});
