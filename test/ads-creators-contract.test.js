'use strict';
// Grabbit 3.1 P1 contract: Adshortis creators consumption, pinned without a
// live Adshortis. The gateway allowlist (ads-route-matrix.js), the member
// row projections/query rules (ads-member-rows.js) and the shared creator
// adapter are the contract P5 builds on; these tests freeze their shape.
// Held rows (creator create/edit, avatar upload, creators/all, user
// avatars) stay held.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const matrix = require('../ads-route-matrix');
const rows = require('../ads-member-rows');
const gateway = require('../adshortis-gateway');
const CR = require('../public/hub/shared/creators');

const PHASE = '3'; // the phase server.js mounts the gateway at
const live = (method, path) => matrix.matchRoute(method, path, PHASE, new Set());

test('creator read + follow rows are live at phase 3; held rows are not', () => {
  assert.equal(live('GET', '/api/ads/creators').row.row, 'M13');
  assert.equal(live('POST', '/api/ads/creators/lookup').row.row, 'M14');
  assert.equal(live('GET', '/api/ads/creators/3').row.row, 'M15');
  assert.equal(live('POST', '/api/ads/creators/3/follow').row.row, 'M16');
  assert.equal(live('DELETE', '/api/ads/creators/3/follow').row.row, 'M16');
  assert.equal(live('GET', '/api/ads/persons/2').row.row, 'M17');
  assert.equal(live('GET', '/api/ads/m/avatar/creator/3').row.row, 'D3');
  assert.equal(live('GET', '/api/ads/clips').row.row, 'M1');
  // Held: create, edit, avatar upload, creators/all, user avatars.
  assert.equal(live('POST', '/api/ads/creators'), null);
  assert.equal(live('PATCH', '/api/ads/creators/3'), null);
  assert.equal(live('POST', '/api/ads/creators/3/avatar'), null);
  assert.equal(live('GET', '/api/ads/creators/all'), null);
  assert.equal(live('GET', '/api/ads/m/avatar/user/3'), null);
  // Non-numeric ids never reach upstream.
  assert.equal(live('GET', '/api/ads/creators/anna'), null);
});

test('directory list: whole list, no pagination or search query, no follow state', () => {
  const spec = rows.ROWS.M13;
  assert.deepEqual(rows.rowQuery(spec, [['limit', '10'], ['offset', '5']]), { qs: '' },
    'unknown query keys drop: the gateway offers no paging on M13');
  assert.equal(rows.rowQuery(spec, [['q', 'ann']]).status, 400, 'search words never travel in a URL');
  const out = spec.project([
    { id: 3, name: 'Ann', count: 4, avatar: '/m/avatar/creator/3', cover: '/m/poster/9', cover_clip: 9, following: true, secret: 1 },
    { id: 4, name: 'Anna', count: 1, avatar: 'https://evil.example/a.jpg', cover: null, cover_clip: null },
    { nope: true },
  ]);
  assert.deepEqual(out, {
    items: [
      { id: 3, name: 'Ann', count: 4, avatar: '/api/ads/m/avatar/creator/3', cover: '/api/ads/m/poster/9', cover_clip: 9 },
      { id: 4, name: 'Anna', count: 1, avatar: null, cover: null, cover_clip: null },
    ],
  });
  assert.equal(spec.project({ items: [] }), undefined, 'a non-array upstream answer is a 424 shape');
});

test('lookup is exact-name only, words in the POST body', () => {
  const q = rows.lookupQuery({ name: ' Ann ' });
  assert.equal(q.name, 'Ann');
  assert.equal(new URLSearchParams(q.qs).get('q'), 'Ann');
  assert.equal(rows.lookupQuery({ name: '' }).status, 400);
  const list = { items: [{ id: 3, name: 'Ann' }, { id: 4, name: 'Anna' }, { id: 5, name: 'ann' }] };
  assert.deepEqual(rows.lookupFilter(list, 'Ann').items.map((c) => c.id), [3]);
});

test('creator detail: redirect, merged_into, person, follow state, https links only', () => {
  const spec = rows.ROWS.M15;
  assert.deepEqual(spec.project({ redirect: 3 }), { redirect: 3 });
  assert.equal(spec.project({ redirect: 'x' }), undefined);
  const out = spec.project({
    id: 3, name: 'Ann', avatar: '/m/avatar/creator/3', has_avatar: true,
    links: [
      { kind: 'x', url: 'https://x.example/ann', label: 'X', source: 'secret' },
      { kind: 'other', url: 'http://plain.example/', label: null },
      { kind: 'other', url: 'javascript:alert(1)', label: null },
    ],
    aliases: ['A', 42], person: { id: 2, name: 'P', extra: 1 },
    merged_into: 9, following: true, source: { url: 'https://src.example/secret' },
  });
  assert.deepEqual(out, {
    id: 3, name: 'Ann', avatar: '/api/ads/m/avatar/creator/3', has_avatar: true,
    links: [{ kind: 'x', url: 'https://x.example/ann', label: 'X' }],
    aliases: ['A'], person: { id: 2, name: 'P' }, merged_into: 9, following: true,
  });
});

test('person shape and follow answer', () => {
  assert.deepEqual(rows.ROWS.M17.project({
    id: 2, name: 'P', aliases: ['A'],
    profiles: [{ id: 3, name: 'Ann', avatar: '/m/avatar/creator/3', x: 1 }, { bad: 1 }],
  }), { id: 2, name: 'P', profiles: [{ id: 3, name: 'Ann', avatar: '/api/ads/m/avatar/creator/3' }], aliases: ['A'] });
  assert.deepEqual(rows.ROWS.M16.project({ following: true, extra: 1 }), { following: true });
  assert.equal(rows.ROWS.M16.project({ following: 'yes' }), undefined);
});

test('clips by creator or person: cursor paging, limit capped at 60', () => {
  const spec = rows.ROWS.M1;
  const ok = rows.rowQuery(spec, [['creator', '3'], ['limit', '500'], ['next', '42']]);
  const params = new URLSearchParams(ok.qs);
  assert.equal(params.get('creator'), '3');
  assert.equal(params.get('limit'), '60');
  assert.equal(params.get('next'), '42');
  assert.equal(new URLSearchParams(rows.rowQuery(spec, [['person', '2']]).qs).get('person'), '2');
  assert.equal(rows.rowQuery(spec, [['creator', 'anna']]).status, 400);
  assert.equal(rows.rowQuery(spec, [['q', 'words']]).status, 400);
  const page = spec.project({
    items: [{
      id: 1, title: 'Clip', creator: { id: 3, name: 'Ann', avatar: '/m/avatar/creator/3', following: true },
      poster: '/m/poster/1', video: '/m/video/1', deleted: false, status: 'ready', error: 'secret',
    }],
    next: 1, prev: null, total: 9,
  });
  assert.equal(page.next, 1);
  assert.equal(page.total, 9);
  assert.equal(page.items[0].creator.following, true, 'clip rows do carry follow state');
  assert.equal(page.items[0].creator.avatar, '/api/ads/m/avatar/creator/3');
  assert.ok(!('error' in page.items[0]));
});

test('an 18+ avatar cannot resolve outside the owner-session gateway', async () => {
  const call = async (isOwner) => {
    const gw = gateway.createGateway({
      apiUrl: 'http://127.0.0.1:9', // unreachable: a refusal must come first
      appOrigin: 'https://ads.example.com',
      publicOrigin: 'https://grabbit.example.com',
      links: { loginValid: () => false, open: () => null },
      isOwner: () => isOwner,
      phase: PHASE,
      log: { log() {}, warn() {}, error() {} },
    });
    const req = { method: 'GET', path: '/m/avatar/creator/3', headers: {}, secure: true, resume() {} };
    const res = new EventEmitter();
    res.headersSent = false;
    res.setHeader = () => {};
    res.append = () => {};
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    await gw.handle(req, res);
    return res;
  };
  // A general-context caller (app password, internal token, signed out) is
  // not the owner: refused before routing, nothing sent upstream.
  assert.equal((await call(false)).statusCode, 403);
  // The owner without a linked Adshortis session gets no avatar either.
  assert.equal((await call(true)).statusCode, 401);
  // And the adapter drops any avatar that is not a gateway URL.
  assert.equal(CR.fromAdsCreator({ id: 3, name: 'Ann', avatar: 'https://evil.example/a.jpg' }).avatarUrl, null);
  assert.equal(CR.fromAdsCreator({ id: 3, name: 'Ann', avatar: '//evil.example/a.jpg' }).avatarUrl, null);
  assert.equal(CR.fromAdsCreator({ id: 3, name: 'Ann', avatar: 'javascript:alert(1)' }).avatarUrl, null);
});

test('fromAdsCreator: adult always, labelled clips, follow state only when reported', () => {
  const card = CR.fromAdsCreator({
    id: 3, name: 'Ann', count: 4, avatar: '/api/ads/m/avatar/creator/3', cover: '/api/ads/m/poster/9',
  });
  assert.equal(card.source, 'adshortis');
  assert.equal(card.audience, 'adult');
  assert.equal(card.status, 'adult');
  assert.equal(card.href, '#/adshortis/creator/3');
  assert.equal(card.avatarUrl, '/api/ads/m/avatar/creator/3');
  assert.equal(card.following, null, 'list rows report no follow state');
  assert.deepEqual(card.counts.map((c) => [c.key, c.label, c.value]), [['clips', 'Clips in Adshortis', 4]]);
  const detail = CR.fromAdsCreator({
    id: 3, name: 'Ann', following: true, aliases: ['A'],
    person: { id: 2, name: 'P' }, merged_into: 9,
  });
  assert.equal(detail.following, true);
  assert.deepEqual(detail.counts, [], 'detail carries no count, so none is invented');
  assert.deepEqual(detail.person, { id: 2, name: 'P' });
  assert.equal(detail.mergedInto, 9);
});

test('identityKey is the normalised display-only platform:handle key', () => {
  assert.equal(CR.identityKey({ platform: 'TikTok', handle: '@Anna.B' }), 'tiktok:annab');
  assert.equal(CR.identityKey({ platform: 'tiktok', handle: 'anna_b' }), 'tiktok:annab');
  assert.equal(CR.identityKey({ platform: '', handle: 'anna' }), null);
  assert.equal(CR.identityKey(null), null);
});
