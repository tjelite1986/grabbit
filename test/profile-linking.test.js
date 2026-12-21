'use strict';
// Grabbit 3.1.2 verified cross-app profile links: manual-confirm only,
// audience-enforced, suggestions never auto-link, exact media dedupe.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const profiles = require('../profiles');
global.window = global;
const CR = require('../public/hub/shared/creators.js');

const NOW = 1_780_000_000_000;
function storeWith() {
  let s = profiles.emptyStore();
  s = profiles.create(s, { name: 'Synthetic Creator', audience: 'general', accounts: [{ platform: 'facebook', handle: 'synthetic.creator' }] }, NOW).store;
  s = profiles.create(s, { name: 'Adult Synthetic', audience: 'adult' }, NOW).store;
  // Registry-born (unclassified) profile via sync shape:
  const reg = profiles.normalizeStore({
    ...s,
    profiles: [...s.profiles, {
      id: 3, name: 'unclassified.synthetic', audience: 'general', note: '', accounts: [],
      aliases: [{ name: 'unclassified.synthetic', addedAt: NOW }], mergedFrom: [],
      origin: 'registry', classifiedAs: null, classifiedAt: null, createdAt: NOW, updatedAt: NOW,
    }],
    nextId: 4,
  });
  return reg;
}
const tikPerson = { app: 'tikshortis', kind: 'person', refId: 'synthetic.creator', handle: 'synthetic.creator', name: 'Synthetic Creator', audience: 'general' };

test('link needs explicit confirm and writes an audited row', () => {
  const s = storeWith();
  assert.throws(() => profiles.linkProfile(s, 1, tikPerson, NOW), /confirm/);
  assert.equal(s.links.length, 0, 'nothing linked without confirm');
  const r = profiles.linkProfile(s, 1, { ...tikPerson, confirm: true }, NOW);
  assert.equal(r.link.profileId, 1);
  assert.equal(r.link.audienceOk, true);
  assert.equal(r.store.log.at(-1).action, 'link');
  const again = profiles.linkProfile(r.store, 1, { ...tikPerson, confirm: true }, NOW);
  assert.equal(again.already, true);
  assert.equal(again.store.links.length, 1, 'idempotent');
});

test('audience: 18+ only to 18+, general/unclassified may link, never to 18+', () => {
  const s = storeWith();
  // general profile -> adshortis (18+) refused
  assert.throws(() => profiles.linkProfile(s, 1, { app: 'adshortis', kind: 'creator', refId: '9', audience: 'adult', confirm: true }, NOW), /18\+ only/);
  // adult profile -> tikshortis general refused
  assert.throws(() => profiles.linkProfile(s, 2, { ...tikPerson, confirm: true }, NOW), /18\+ only/);
  // adult -> adshortis ok; unclassified -> tikshortis general ok (no classification)
  const a = profiles.linkProfile(s, 2, { app: 'adshortis', kind: 'person', refId: '7', audience: 'adult', confirm: true }, NOW);
  assert.equal(a.link.audienceOk, true);
  const u = profiles.linkProfile(s, 3, { ...tikPerson, refId: 'unclassified.synthetic', handle: 'unclassified.synthetic', confirm: true }, NOW);
  assert.equal(u.link.profileAudience, 'unknown');
  assert.equal(profiles.effectiveAudience(u.store.profiles.find((p) => p.id === 3)), 'unknown', 'linking never classifies');
  // fixed-audience apps cannot be claimed otherwise
  assert.throws(() => profiles.linkProfile(s, 1, { app: 'adflix', kind: 'studio', refId: 'X', audience: 'general', confirm: true }, NOW), /18\+/);
  assert.throws(() => profiles.linkProfile(s, 2, { app: 'tikshortis', kind: 'person', refId: 'x', audience: 'adult', confirm: true }, NOW), /general channel/);
});

test('one external ref links to one hub profile; unlink needs confirm', () => {
  let s = storeWith();
  s = profiles.linkProfile(s, 1, { ...tikPerson, confirm: true }, NOW).store;
  assert.throws(() => profiles.linkProfile(s, 3, { ...tikPerson, confirm: true }, NOW), /already linked/);
  const id = s.links[0].id;
  assert.throws(() => profiles.unlinkProfile(s, id, {}, NOW), /confirm/);
  const r = profiles.unlinkProfile(s, id, { confirm: true }, NOW);
  assert.equal(r.store.links.length, 0);
  assert.equal(r.store.log.at(-1).action, 'unlink');
  assert.throws(() => profiles.unlinkProfile(r.store, id, { confirm: true }, NOW), /No such link/);
});

test('suggestions are exact-match, audience-scoped and never write', () => {
  const s = storeWith();
  const before = JSON.stringify(s);
  const sug = profiles.linkSuggestions(s, tikPerson);
  assert.deepEqual(sug.map((x) => x.profileId), [1], 'exact handle/name only');
  assert.equal(JSON.stringify(s), before, 'suggestions write nothing');
  // similar-but-not-exact is not suggested
  assert.deepEqual(profiles.linkSuggestions(s, { ...tikPerson, handle: 'synthetic.creator2', name: 'Synthetic Creator 2' }), []);
  // adult namesake never suggested for a general ref
  const adultSug = profiles.linkSuggestions(s, { app: 'adshortis', kind: 'creator', refId: '5', name: 'Synthetic Creator', audience: 'adult' });
  assert.deepEqual(adultSug, []);
});

test('stored links round-trip; malformed stored link refuses; merge carries links', () => {
  let s = storeWith();
  s = profiles.linkProfile(s, 1, { ...tikPerson, confirm: true }, NOW).store;
  const back = profiles.normalizeStore(JSON.parse(JSON.stringify(s)));
  assert.equal(back.links.length, 1);
  assert.equal(back.nextLinkId, 2);
  const bad = JSON.parse(JSON.stringify(s));
  bad.links[0].profileId = 999;
  assert.throws(() => profiles.normalizeStore(bad), /malformed/);
  // old store without links field loads empty
  const old = JSON.parse(JSON.stringify(s));
  delete old.links; delete old.nextLinkId;
  assert.deepEqual(profiles.normalizeStore(old).links, []);
  // merge source into target keeps the link on the target
  let m = profiles.create(s, { name: 'Synthetic Two', audience: 'general' }, NOW).store;
  m = profiles.merge(m, 4, [1], NOW).store;
  assert.equal(m.links[0].profileId, 4);
});

test('reclassification flags a link audienceOk:false instead of deleting it', () => {
  let s = storeWith();
  s = profiles.linkProfile(s, 3, { ...tikPerson, refId: 'unclassified.synthetic', handle: 'unclassified.synthetic', confirm: true }, NOW).store;
  s = profiles.classifyProfiles(s, [3], 'adult', NOW).store;
  const links = profiles.linksOfProfile(s, 3);
  assert.equal(links.length, 1);
  assert.equal(links[0].audienceOk, false);
});

test('dedupe: same clip across sources once, both badges, caption wins', () => {
  const out = CR.dedupeMediaItems([
    { title: '7300000000000000001', filename: 'synthetic_-_7300000000000000001.mp4', sourceLabel: 'Tikshortis library', kind: 'video' },
    { title: 'A real caption', filename: 'synthetic_-_A real caption_7300000000000000001.mp4', sourceLabel: 'tiktok', kind: 'video' },
    { title: 'A real caption', filename: 'other.mp4', sourceLabel: 'facebook', kind: 'video' },
    { title: '7300000000000000002', filename: 'synthetic_-_7300000000000000002.mp4', sourceLabel: 'tiktok', kind: 'video' },
  ]);
  assert.equal(out.deduped, 1);
  assert.equal(out.items.length, 3, 'same caption without a stable id is not merged');
  assert.deepEqual(out.items[0].sources, ['Tikshortis library', 'tiktok']);
  assert.equal(out.items[0].title, 'A real caption');
  // sha and itemKey are exact keys too
  const sha = 'a'.repeat(64);
  assert.equal(CR.dedupeMediaItems([{ sha256: sha, sourceLabel: 'a' }, { sha256: sha, sourceLabel: 'b' }]).items.length, 1);
  assert.equal(CR.mediaDedupeKey({ title: 'just a caption' }), null);
  assert.equal(CR.isRawIdTitle('7300000000000000001'), true);
  assert.equal(CR.isRawIdTitle('A real caption'), false);
});

test('link panel model helpers: audience mirror + folder note', () => {
  assert.equal(CR.linkAudienceOk('general', 'unknown'), true);
  assert.equal(CR.linkAudienceOk('general', 'adult'), false);
  assert.equal(CR.linkAudienceOk('adult', 'adult'), true);
  assert.match(CR.folderSourceNote(['tikshortis']), /verified-linked/);
  assert.match(CR.folderSourceNote([]), /not verified/);
});

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

test('link endpoints over HTTP: auth, suggestions no-auto, link, unlink', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-linking-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'profiles.json'), JSON.stringify(storeWith()));
  fs.writeFileSync(path.join(data, 'downloaded.json'), '{}');
  fs.writeFileSync(path.join(data, 'history.json'), '[]');
  const port = await freePort();
  const proc = spawn(process.execPath, ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      PATH: process.env.PATH, TMPDIR: os.tmpdir(), PORT: String(port), DATA_DIR: data,
      DOWNLOAD_DIR: path.join(root, 'downloads'), GRABBIT_PASSWORD: 'linking-test-password',
      FFMPEG_BIN: '/bin/false', FFPROBE_BIN: '/bin/false', YTDLP_BIN: '/bin/false', DUPES_SCAN: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d));
  proc.stderr.on('data', (d) => (logs += d));
  t.after(() => proc.kill());
  for (let i = 0; i < 100 && !logs.includes('grabbit listening'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(logs.includes('grabbit listening'), logs);
  const base = `http://127.0.0.1:${port}`;
  const q = 'app=tikshortis&kind=person&refId=synthetic.creator&handle=synthetic.creator&audience=general';
  assert.equal((await fetch(`${base}/api/hub/profile-links?${q}`)).status, 401, 'unauthenticated refused');
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: 'password=linking-test-password',
    redirect: 'manual',
  });
  const cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_auth='));
  assert.ok(cookie);
  const req = async (p, body) => {
    const r = await fetch(`${base}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: cookie, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  const before = await req(`/api/hub/profile-links?${q}`);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body.links, [], 'suggestion did not auto-link');
  assert.deepEqual(before.body.suggestions.map((x) => x.profileId), [1]);
  assert.equal((await req('/api/hub/profiles/1/links', tikPerson)).status, 400, 'no confirm, no link');
  assert.equal((await req('/api/hub/profiles/2/links', { ...tikPerson, confirm: true })).status, 409, 'adult profile refused');
  const linked = await req('/api/hub/profiles/1/links', { ...tikPerson, confirm: true });
  assert.equal(linked.status, 200);
  assert.equal(linked.body.link.audienceOk, true);
  const after = await req(`/api/hub/profile-links?${q}`);
  assert.equal(after.body.links.length, 1);
  assert.deepEqual(after.body.suggestions, []);
  const media = await req('/api/hub/profiles/1/media');
  assert.deepEqual(media.body.verifiedApps, ['tikshortis']);
  const unlinked = await req(`/api/hub/profile-links/${linked.body.link.id}/unlink`, { confirm: true });
  assert.equal(unlinked.status, 200);
  assert.deepEqual((await req(`/api/hub/profile-links?${q}`)).body.links, []);
});

test('moveLink: atomic move with confirm, audience re-check and audit; linkOwners marks rows', () => {
  const s = storeWith();
  const linked = profiles.linkProfile(s, 1, { ...tikPerson, confirm: true }, NOW);
  const id = linked.link.id;
  // Ownership lookup (suggestion marking) names the owning profile.
  const owners = profiles.linkOwners(linked.store, [
    { app: 'tikshortis', kind: 'person', refId: 'synthetic.creator', audience: 'general' },
    { app: 'social', kind: 'creator', refId: 'nobody.synthetic', audience: 'general' },
  ]);
  assert.equal(owners[0].profileId, 1);
  assert.equal(owners[0].linkId, id);
  assert.equal(owners[1].profileId, null);
  // No confirm, no move; adult target refused for a general ref.
  assert.throws(() => profiles.moveLink(linked.store, id, { toProfileId: 3 }, NOW), /confirm/);
  assert.throws(() => profiles.moveLink(linked.store, id, { toProfileId: 2, confirm: true }, NOW), /18\+ only/);
  assert.throws(() => profiles.moveLink(linked.store, 999, { toProfileId: 3, confirm: true }, NOW), /No such link/);
  // Same-profile move is an idempotent no-op.
  const same = profiles.moveLink(linked.store, id, { toProfileId: 1, confirm: true }, NOW);
  assert.equal(same.already, true);
  // Real move: one row, new owner, audit entry, old profile empty.
  const moved = profiles.moveLink(linked.store, id, { toProfileId: 3, confirm: true }, NOW);
  assert.equal(moved.link.profileId, 3);
  assert.equal(moved.store.links.length, 1, 'moved, not duplicated');
  assert.deepEqual(profiles.linksOfProfile(moved.store, 1), []);
  assert.equal(profiles.linksOfProfile(moved.store, 3).length, 1);
  assert.equal(moved.store.log.at(-1).action, 'move-link');
  assert.equal(moved.store.log.at(-1).from, 1);
});

test('fillMediaGrid wiring: TikShortis All tab passes items + tileFn (3.1.4 crash regression)', () => {
  // The live crash: tik.js passed prebuilt tiles as items and the empty
  // node as tileFn, so items.map(tileFn) called a DOM node. Pin the call
  // shape in the real source and execute the real shared function both
  // ways with a minimal fake DOM.
  const tik = fs.readFileSync(path.join(__dirname, '..', 'public/hub/tik/tik.js'), 'utf8');
  assert.match(tik, /CR\.fillMediaGrid\(gridEl, shownItems, \(it\) => \{/);
  assert.doesNotMatch(tik, /fillMediaGrid\(gridEl, shownItems\.map/);
  class FakeNode {
    constructor(tag) { this.tag = tag; this.children = []; }
    replaceChildren(...kids) { this.children = kids; }
  }
  global.Node = FakeNode;
  global.document = {
    createElement: (t) => new FakeNode(t),
    createTextNode: (t) => ({ text: t }),
  };
  const grid = new FakeNode('div');
  const items = [{ id: 1 }, { id: 2 }];
  CR.fillMediaGrid(grid, items, (it) => ({ tile: it.id }), { empty: true });
  assert.deepEqual(grid.children, [{ tile: 1 }, { tile: 2 }]);
  // Old (broken) shape no longer throws: prebuilt nodes + empty node.
  const tiles = [new FakeNode('a'), new FakeNode('a')];
  CR.fillMediaGrid(grid, tiles, new FakeNode('p'));
  assert.deepEqual(grid.children, tiles);
  CR.fillMediaGrid(grid, [], (it) => it, { empty: true });
  assert.deepEqual(grid.children, [{ empty: true }]);
  // Panel + routes for already-linked rows are wired.
  const creators = fs.readFileSync(path.join(__dirname, '..', 'public/hub/shared/creators.js'), 'utf8');
  assert.match(creators, /already linked to profile/);
  assert.match(creators, /Move link here/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /profile-links\/:linkId\/move/);
  assert.match(server, /profile-links\/lookup/);
});
