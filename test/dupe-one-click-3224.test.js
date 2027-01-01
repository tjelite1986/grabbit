'use strict';
// One-click duplicate fix (3.2.24): keep the highest resolution.
// Keeper choice is resolution-first; the fix is pre-flighted per group so
// a group that cannot be fully fixed is left untouched; protected app
// copies (TikShortis has no delete capability) skip with an honest reason;
// partial video matches are never removed. Synthetic files only.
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
const { DupeService } = require('../dupe-service');
const quality = require('../dupe-quality');
const { kindOf, audienceOf, stricterAudience } = require('../dupe-classify');

const sha = (body) => crypto.createHash('sha256').update(body).digest('hex');
const write = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };

function setup(t, { adapters = new Map() } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-oneclick-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = itemStore.open(path.join(dir, 'items.db'));
  t.after(() => s.close());
  const dx = dupeStore.attach(s.raw, path.join(dir, 'dupes.db'));
  const own = path.join(dir, 'own');
  const tik = path.join(dir, 'tik');
  for (const d of [own, tik]) fs.mkdirSync(d, { recursive: true });
  const candidates = [
    { path: own, label: 'Grabbit library', owner: 'grabbit' },
    { path: tik, label: 'TikShortis', owner: 'app', app: 'TikShortis' },
  ];
  const rootOf = (p) => candidates.find((r) => r.path === p) || null;
  const trash = new DupeTrash({
    store: s, trashDir: path.join(dir, 'trash'), rootOf,
    onRemoved: (id, row, info) => {
      const r = rootOf(row.root) || {};
      const k = info.keep || {};
      dx.putTrashMeta(id, {
        reason: info.reason || 'Identical copy', app: r.app || 'Grabbit', kind: kindOf(row.rel),
        audience: stricterAudience(audienceOf(r, null), info.keep ? audienceOf(rootOf(k.root) || {}, null) : 'unknown'),
        keep_root: k.root || null, keep_rel: k.rel || null, keep_sha256: k.sha256 || null,
      });
    },
    journal: {
      begin: (payload, by, op = 'trash') => dx.opBegin('grabbit', op, payload, by, Date.now()),
      end: (id, ok, error = null) => dx.opEnd(id, ok, { error }, Date.now()),
      note: (id, result) => dx.opNote(id, result),
      tx: (fn) => dx.tx(fn),
    },
    mergeOf: (id) => { const m = dx.trashMeta(id); return m && m.reason === 'merged' ? m : null; },
    keepOf: (id) => dx.trashMeta(id) || null,
  });
  const svc = new DupeService({ store: s, dx, roots: candidates, rootOf, trash, adapters, log: () => {} });
  const scan = async () => {
    const sc = new DupeScanner({ store: s, roots: planRoots(candidates), mbPerSec: 1000, pauseMs: 0, log: () => {} });
    s.setSetting('dupes.scan.state', 'running');
    assert.equal(await sc.pass(), true);
    svc.invalidate();
    await svc.refreshAppRefs();
  };
  return { dir, s, dx, own, tik, svc, scan, trashDir: path.join(dir, 'trash') };
}

const filesIn = (root) => {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(root, p)); } };
  walk(root);
  return out.sort();
};

// --- keeper choice (unit) ------------------------------------------------------

test('chooseHighest: resolution wins over sharpness, size and age', () => {
  const members = [
    { id: 1, rel: 'a.jpg', bytes: 900000, mtime_ms: 1000, kind: 'image', width: 800, height: 600, sharpness: 99 },
    { id: 2, rel: 'b.jpg', bytes: 1000, mtime_ms: 9000, kind: 'image', width: 1600, height: 1200, sharpness: 1 },
  ];
  assert.equal(quality.chooseHighest(members).keepId, 2);
});

test('chooseHighest: tie on resolution falls back to the quality score, then oldest', () => {
  const members = [
    { id: 1, rel: 'a.jpg', bytes: 100, mtime_ms: 5000, kind: 'image', width: 1000, height: 1000, sharpness: 10 },
    { id: 2, rel: 'b.jpg', bytes: 100, mtime_ms: 1000, kind: 'image', width: 1000, height: 1000, sharpness: 10 },
    { id: 3, rel: 'c.jpg', bytes: 100, mtime_ms: 9000, kind: 'image', width: 1000, height: 1000, sharpness: 50 },
  ];
  assert.equal(quality.chooseHighest(members).keepId, 3, 'sharpest wins the tie');
  assert.equal(quality.chooseHighest(members.slice(0, 2)).keepId, 2, 'oldest wins when the score ties too');
});

test('chooseHighest: a derivative is never the keeper while an original is there', () => {
  const members = [
    { id: 1, rel: 'pic.jpg', bytes: 5000, mtime_ms: 1000, kind: 'image', width: 800, height: 600 },
    { id: 2, rel: 'pic_t.jpg', bytes: 9000, mtime_ms: 1000, kind: 'image', width: 4000, height: 3000, derivative: true },
  ];
  assert.equal(quality.chooseHighest(members).keepId, 1);
});

test('chooseHighest: video tie on resolution prefers the most picture data for its codec', () => {
  const members = [
    { id: 1, rel: 'a.mp4', bytes: 100, mtime_ms: 1000, kind: 'video', width: 1920, height: 1080, duration: 60, vcodec: 'h264', acodec: 'aac', bitrate: 2000000 },
    { id: 2, rel: 'b.mp4', bytes: 100, mtime_ms: 9000, kind: 'video', width: 1920, height: 1080, duration: 60, vcodec: 'h264', acodec: 'aac', bitrate: 8000000 },
  ];
  assert.equal(quality.chooseHighest(members).keepId, 2);
});

// --- the fix, end to end --------------------------------------------------------

test('fix: an identical group keeps one copy and trashes the other', async (t) => {
  const { own, svc, scan } = setup(t);
  write(path.join(own, 'one.jpg'), 'same picture bytes');
  write(path.join(own, 'two.jpg'), 'same picture bytes');
  await scan();
  const g = svc.build().groups.find((x) => x.match === 'exact');
  assert.ok(g, 'exact group exists');
  const out = await svc.fixHighest(g.key, { by: 'test' });
  assert.equal(out.fixed, true, JSON.stringify(out));
  assert.equal(out.done.length, 1);
  assert.deepEqual(filesIn(own).length, 1);
  assert.equal(svc.trashSummary().files, 1, 'the removed copy is restorable in the trash');
});

test('fix: a similar photo group keeps the highest resolution, not the biggest or oldest file', async (t) => {
  const { own, dx, svc, scan } = setup(t);
  write(path.join(own, 'small.jpg'), 'low res but bulky '.repeat(500));
  write(path.join(own, 'big.jpg'), 'high res');
  dx.putFeature({ sha256: sha('low res but bulky '.repeat(500)), kind: 'image', fversion: 1, width: 800, height: 600, sharpness: 90 });
  dx.putFeature({ sha256: sha('high res'), kind: 'image', fversion: 1, width: 2400, height: 1800, sharpness: 10 });
  await scan();
  dx.replaceGroups('photo', [{ match: 'similar', score: 0.95, members: [{ sha256: sha('low res but bulky '.repeat(500)), score: 1 }, { sha256: sha('high res'), score: 0.95 }] }]);
  svc.invalidate();
  const g = svc.build().groups.find((x) => x.key.startsWith('photo:'));
  assert.ok(g, 'photo group exists');
  const out = await svc.fixHighest(g.key, { by: 'test' });
  assert.equal(out.fixed, true, JSON.stringify(out));
  assert.equal(out.keeperName, 'big.jpg');
  assert.deepEqual(filesIn(own), ['big.jpg']);
});

test('fix: a similar video group keeps the highest resolution', async (t) => {
  const { own, dx, svc, scan } = setup(t);
  write(path.join(own, 'sd.mp4'), 'standard def clip');
  write(path.join(own, 'hd.mp4'), 'high def clip');
  dx.putFeature({ sha256: sha('standard def clip'), kind: 'video', fversion: 1, width: 1280, height: 720, duration: 30, vcodec: 'h264', acodec: 'aac', bitrate: 9000000 });
  dx.putFeature({ sha256: sha('high def clip'), kind: 'video', fversion: 1, width: 1920, height: 1080, duration: 30, vcodec: 'h264', acodec: 'aac', bitrate: 2000000 });
  await scan();
  dx.replaceGroups('video', [{ match: 'reencoded', score: 0.95, members: [{ sha256: sha('standard def clip'), score: 1 }, { sha256: sha('high def clip'), score: 0.95 }] }]);
  svc.invalidate();
  const g = svc.build().groups.find((x) => x.key.startsWith('video:'));
  assert.ok(g, 'video group exists');
  const out = await svc.fixHighest(g.key, { by: 'test' });
  assert.equal(out.fixed, true, JSON.stringify(out));
  assert.equal(out.keeperName, 'hd.mp4');
  assert.deepEqual(filesIn(own), ['hd.mp4']);
});

test('fix: a derivative thumbnail is never the keeper in a service plan', async (t) => {
  const { own, svc } = setup(t);
  const base = { root: own, owner: 'grabbit', deleted: false, webOptimized: false, item_id: null, link: null, action: 'trash', bytes: 100, mtime_ms: 1000 };
  const g = {
    key: 'photo:99', match: 'similar', keepId: 2,
    members: [
      { ...base, id: 1, name: 'pic.jpg', rel: 'pic.jpg', dev: 1, ino: 11, width: 800, height: 600, derivative: false, sha256: 'a'.repeat(64) },
      { ...base, id: 2, name: 'pic_t.jpg', rel: 'pic_t.jpg', dev: 1, ino: 22, width: 4000, height: 3000, derivative: true, sha256: 'b'.repeat(64) },
    ],
  };
  const plan = svc.planOneClick(g);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.keeper.id, 1, 'the original stays, not its thumbnail');
});

// --- pre-flight: nothing moves when a group cannot be fully fixed --------------

test('pre-flight: a protected TikShortis copy skips the whole group, untouched', async (t) => {
  const { own, tik, dx, svc, scan } = setup(t);
  write(path.join(own, 'mine.mp4'), 'grabbit video');
  write(path.join(tik, 'theirs.mp4'), 'app video');
  dx.putFeature({ sha256: sha('grabbit video'), kind: 'video', fversion: 1, width: 1920, height: 1080, duration: 30, vcodec: 'h264', acodec: 'aac', bitrate: 5000000 });
  dx.putFeature({ sha256: sha('app video'), kind: 'video', fversion: 1, width: 1280, height: 720, duration: 30, vcodec: 'h264', acodec: 'aac', bitrate: 5000000 });
  await scan();
  dx.replaceGroups('video', [{ match: 'reencoded', score: 0.9, members: [{ sha256: sha('grabbit video'), score: 1 }, { sha256: sha('app video'), score: 0.9 }] }]);
  svc.invalidate();
  const g = svc.build().groups.find((x) => x.key.startsWith('video:'));
  assert.ok(g, 'video group exists');
  const before = [...filesIn(own), ...filesIn(tik)];
  const out = await svc.fixHighest(g.key, { by: 'test' });
  assert.equal(out.fixed, false);
  assert.match(out.reason, /Protected/);
  assert.match(out.reason, /TikShortis/);
  assert.deepEqual([...filesIn(own), ...filesIn(tik)], before, 'nothing moved');
  assert.equal(svc.trashSummary().files, 0);
});

test('pre-flight: a partial video match is never fixed', async (t) => {
  const { own, dx, svc, scan } = setup(t);
  write(path.join(own, 'clip.mp4'), 'short clip');
  write(path.join(own, 'full.mp4'), 'full video');
  dx.putFeature({ sha256: sha('short clip'), kind: 'video', fversion: 1, width: 1920, height: 1080, duration: 20, vcodec: 'h264', acodec: 'aac', bitrate: 5000000 });
  dx.putFeature({ sha256: sha('full video'), kind: 'video', fversion: 1, width: 1280, height: 720, duration: 120, vcodec: 'h264', acodec: 'aac', bitrate: 5000000 });
  await scan();
  dx.replaceGroups('video', [{ match: 'partial', score: 0.8, members: [{ sha256: sha('short clip'), score: 1 }, { sha256: sha('full video'), score: 0.8 }] }]);
  svc.invalidate();
  const g = svc.build().groups.find((x) => x.key.startsWith('video:'));
  assert.ok(g, 'video group exists');
  const out = await svc.fixHighest(g.key, { by: 'test' });
  assert.equal(out.fixed, false);
  assert.match(out.reason, /different videos/);
  assert.deepEqual(filesIn(own), ['clip.mp4', 'full.mp4']);
});

test('pre-flight: a keeper that is not on disk aborts before anything moves', async (t) => {
  const { own, svc, scan } = setup(t);
  write(path.join(own, 'one.jpg'), 'twin bytes');
  write(path.join(own, 'two.jpg'), 'twin bytes');
  await scan();
  const g = svc.build().groups.find((x) => x.match === 'exact');
  const keeper = svc.planOneClick(g).keeper;
  assert.ok(keeper, 'a keeper is planned');
  fs.unlinkSync(path.join(own, keeper.name));
  const out = await svc.fixHighest(g.key, { by: 'test' });
  assert.equal(out.fixed, false);
  assert.match(out.reason, /not on disk/);
  assert.equal(filesIn(own).length, 1, 'the other copy is untouched');
  assert.equal(svc.trashSummary().files, 0);
});

// --- bulk ------------------------------------------------------------------------

test('bulk: groups run sequentially with a fixed/skipped report, no silent partials', async (t) => {
  const { own, dx, svc, scan } = setup(t);
  write(path.join(own, 'a1.jpg'), 'pair one bytes');
  write(path.join(own, 'a2.jpg'), 'pair one bytes');
  write(path.join(own, 'clip.mp4'), 'short clip bulk');
  write(path.join(own, 'full.mp4'), 'full video bulk');
  dx.putFeature({ sha256: sha('short clip bulk'), kind: 'video', fversion: 1, width: 1920, height: 1080, duration: 20, vcodec: 'h264', acodec: 'aac', bitrate: 5000000 });
  dx.putFeature({ sha256: sha('full video bulk'), kind: 'video', fversion: 1, width: 1280, height: 720, duration: 120, vcodec: 'h264', acodec: 'aac', bitrate: 5000000 });
  await scan();
  dx.replaceGroups('video', [{ match: 'partial', score: 0.8, members: [{ sha256: sha('short clip bulk'), score: 1 }, { sha256: sha('full video bulk'), score: 0.8 }] }]);
  svc.invalidate();
  const groups = svc.build().groups;
  const exact = groups.find((x) => x.match === 'exact');
  const video = groups.find((x) => x.key.startsWith('video:'));
  const marks = new Map(groups.map((x) => [x.key, x.mark]));
  const out = await svc.fixHighestMany([exact.key, video.key], { by: 'test', marks });
  assert.equal(out.fixed.length, 1, JSON.stringify(out));
  assert.equal(out.fixed[0].key, exact.key);
  assert.equal(out.skipped.length, 1);
  assert.equal(out.skipped[0].key, video.key);
  assert.match(out.skipped[0].reason, /different videos/);
  assert.equal(out.failed.length, 0);
});

// --- wiring ------------------------------------------------------------------------

test('wiring: routes, service plan field and UI buttons exist; version pins', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  assert.match(read('dupe-routes.js'), /groups\/fix-highest/);
  assert.match(read('dupe-routes.js'), /groups\/fix-highest-batch/);
  assert.match(read('dupe-service.js'), /oneClick/);
  const ui = read('public/hub/dupes/dupes.js');
  assert.match(ui, /Fix \u2013 keep highest resolution/);
  assert.match(ui, /Fix selected \u2013 keep highest resolution/);
  assert.match(ui, /groups\/fix-highest/);
  assert.equal(require('../version.js').VERSION, '3.2.24');
  assert.equal(JSON.parse(read('package.json')).version, '3.2.24');
  assert.match(read('public/sw.js'), /const CACHE = 'grabbit-v66';/);
});
