'use strict';
// The app adapters: Grabbit asks an app to change its own files, and every
// failure says that nothing was changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AppAdapter, AdapterError, readToken, noAdapterReason } = require('../dupe-adapters');

const TOKEN = 'x'.repeat(40);

// A fetch stub that records each call and answers with `reply(url, init)`.
function stubFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    return reply(url, init);
  };
  fn.calls = calls;
  return fn;
}
// A well-formed success answer for each change (echoing the entry id).
const okReply = (url, init) => {
  const body = init.body ? JSON.parse(init.body) : {};
  if (/\/cache\/clean$/.test(url)) return jsonRes(200, { files: 0, bytes: 0 });
  if (/\/(restore|purge)$/.test(url)) return jsonRes(200, { id: body.id, bytes: 0 });
  return jsonRes(200, { ok: true });
};
const jsonRes = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => {
    if (body === undefined) throw new SyntaxError('Unexpected end of JSON input');
    return body;
  },
});

function adapter(extra = {}) {
  return new AppAdapter({
    id: 'tikshortis', app: 'TikShortis', root: '/lib/tik', url: 'http://tik.internal:3000', token: TOKEN,
    caps: ['lookup', 'link', 'cache'], ...extra,
  });
}

const rejectsAdapter = async (p, { status, message }) => {
  await assert.rejects(p, (e) => {
    assert.ok(e instanceof AdapterError, `expected AdapterError, got ${e && e.constructor && e.constructor.name}`);
    if (status != null) assert.equal(e.status, status);
    if (message) assert.match(e.message, message);
    return true;
  });
};

test('readToken accepts a trimmed secret of 32 chars or more and nothing else', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-dupe-adapters-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = (name, body) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, body);
    return p;
  };
  assert.equal(readToken(f('ok', `  ${'a'.repeat(32)}\n`)), 'a'.repeat(32));
  assert.equal(readToken(f('short', 'a'.repeat(31))), null);
  assert.equal(readToken(f('padded', `   ${'a'.repeat(31)}   \n`)), null, 'whitespace does not count toward the length');
  assert.equal(readToken(f('empty', '')), null);
  assert.equal(readToken(path.join(dir, 'missing')), null);
  assert.equal(readToken(dir), null, 'a directory is not a token');
  assert.equal(readToken(undefined), null);
  assert.equal(readToken(''), null);
});

test('ready() names what is missing and how to fix it', () => {
  assert.deepEqual(adapter().ready(), { ok: true });
  const noUrl = adapter({ url: null }).ready();
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.why, /not connected/);
  assert.match(noUrl.fix, /TIKSHORTIS_API_URL/);
  const egramNoUrl = adapter({ id: 'egram', app: 'egram', url: '' }).ready();
  assert.match(egramNoUrl.fix, /EGRAM_API_URL/);
  const noToken = adapter({ token: null }).ready();
  assert.equal(noToken.ok, false);
  assert.match(noToken.why, /share no dedupe key/);
  assert.match(noToken.fix, /GRABBIT_DEDUPE_TOKEN_FILE/);
});

test('a call without url or token never reaches the network', async () => {
  const fetchImpl = stubFetch(() => jsonRes(200, { items: [] }));
  await rejectsAdapter(adapter({ url: null, fetchImpl }).lookup(['a.mp4']), { status: 409, message: /not connected/ });
  await rejectsAdapter(adapter({ token: null, fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), { message: /dedupe key/ });
  await rejectsAdapter(adapter({ token: '', fetchImpl }).restore(1), { message: /dedupe key/ });
  assert.equal(fetchImpl.calls.length, 0);
});

test('appPath without a prefix passes the rel through unchanged', () => {
  const a = adapter();
  assert.equal(a.appPath('main/ann/clip.mp4'), 'main/ann/clip.mp4');
});

test('appPath refuses a backslash, a legal Linux name character, instead of turning it into a slash', () => {
  for (const a of [adapter(), adapter({ prefix: 'tik' })]) {
    for (const bad of ['main\\ann\\clip.mp4', 'tik\\main\\clip.mp4', 'tik/main/a\\b.mp4']) {
      assert.throws(() => a.appPath(bad), (e) => e instanceof AdapterError && /backslash/.test(e.message), bad);
    }
  }
});

test('appPath with a prefix strips it and refuses anything outside it', () => {
  const a = adapter({ prefix: 'tik' });
  assert.equal(a.appPath('tik/main/clip.mp4'), 'main/clip.mp4');
  for (const bad of ['other/clip.mp4', 'tikshortis/clip.mp4', 'tik', 'clip.mp4', '/tik/clip.mp4', '']) {
    assert.throws(() => a.appPath(bad), (e) => e instanceof AdapterError && /Not a TikShortis library file/.test(e.message), bad);
  }
});

test('lookup sends the token header, JSON body and app paths, and maps answers back to Grabbit rels', async () => {
  const fetchImpl = stubFetch(() => jsonRes(200, { items: [
    { path: 'main/a.mp4', role: 'media', refs: [{ type: 'post', id: 7 }], nlink: 1, ino: 11 },
    { path: 'main/b.mp4', role: 'media', refs: [], nlink: 2, ino: 12 },
  ] }));
  const a = adapter({ prefix: 'tik', fetchImpl });
  const out = await a.lookup(['tik/main/a.mp4', 'tik/main/b.mp4']);
  assert.equal(fetchImpl.calls.length, 1);
  const c = fetchImpl.calls[0];
  assert.equal(c.url, 'http://tik.internal:3000/api/dedupe/v1/lookup');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers['x-grabbit-dedupe-token'], TOKEN);
  assert.equal(c.init.headers['content-type'], 'application/json');
  assert.equal(c.init.redirect, 'error', 'a redirect must not carry the token elsewhere');
  assert.ok(c.init.signal, 'every call carries an abort signal for the timeout');
  assert.deepEqual(c.body, { paths: ['main/a.mp4', 'main/b.mp4'] });
  assert.deepEqual([...out.keys()], ['tik/main/a.mp4', 'tik/main/b.mp4']);
  assert.equal(out.get('tik/main/a.mp4').refs[0].id, 7);
});

test('lookup refuses a rel outside the prefix before any request', async () => {
  const fetchImpl = stubFetch(() => jsonRes(200, { items: [] }));
  await rejectsAdapter(adapter({ prefix: 'tik', fetchImpl }).lookup(['tik/ok.mp4', 'egram/x.jpg']), { message: /Not a TikShortis library file/ });
  assert.equal(fetchImpl.calls.length, 0);
});

test('link sends keep, drop and sha256 as app paths', async () => {
  const fetchImpl = stubFetch(() => jsonRes(200, { id: 3, bytes: 99 }));
  const sha = 'a'.repeat(64);
  const j = await adapter({ prefix: 'tik', fetchImpl }).link('tik/keep.mp4', 'tik/drop.mp4', sha);
  assert.deepEqual(j, { id: 3, bytes: 99 });
  assert.equal(fetchImpl.calls[0].url, 'http://tik.internal:3000/api/dedupe/v1/link');
  assert.deepEqual(fetchImpl.calls[0].body, { keep: 'keep.mp4', drop: 'drop.mp4', sha256: sha });
});

test('hold sends path, twin, sha256 and the op key as app paths', async () => {
  const fetchImpl = stubFetch(() => jsonRes(200, { id: 4, uid: 'c'.repeat(32), bytes: 7 }));
  const sha = 'b'.repeat(64);
  const op = 'f'.repeat(32);
  const a = adapter({ prefix: 'tik', fetchImpl, caps: ['lookup', 'link', 'opstatus', 'hold'] });
  const j = await a.hold('tik/orphan.mp4', 'tik/live.mp4', sha, op);
  assert.equal(j.id, 4);
  assert.equal(fetchImpl.calls[0].url, 'http://tik.internal:3000/api/dedupe/v1/hold');
  assert.deepEqual(fetchImpl.calls[0].body, { path: 'orphan.mp4', twin: 'live.mp4', sha256: sha, op });
  await rejectsAdapter(adapter({ fetchImpl, caps: ['lookup', 'link'] }).hold('a.mp4', 'b.mp4', sha), { message: /cannot hold/ });
  // An answer without an entry id stays pending (the app may have held it).
  const bad = stubFetch(() => jsonRes(200, { ok: true }));
  await assert.rejects(adapter({ fetchImpl: bad, caps: ['hold'] }).hold('a.mp4', 'b.mp4', sha), (e) => e.stalled === true && e.status === 424);
});

test('restore, purge and cacheClean coerce their inputs; cache is a GET without a body', async () => {
  const fetchImpl = stubFetch(okReply);
  const a = adapter({ fetchImpl });
  await a.restore('12');
  await a.purge(13);
  await a.cacheClean('yes');
  await a.cacheClean(0);
  await a.cache();
  const [r, p, c1, c2, g] = fetchImpl.calls;
  assert.deepEqual([r.url.split('/v1/')[1], r.body], ['restore', { id: 12 }]);
  assert.deepEqual([p.url.split('/v1/')[1], p.body], ['purge', { id: 13 }]);
  assert.deepEqual([c1.url.split('/v1/')[1], c1.body], ['cache/clean', { dryRun: true }]);
  assert.deepEqual(c2.body, { dryRun: false });
  assert.equal(g.init.method, 'GET');
  assert.equal(g.init.body, undefined);
  assert.equal(g.url, 'http://tik.internal:3000/api/dedupe/v1/cache');
});

test('caps gate the operations: lookup without the cap is an empty Map, link and cacheClean throw, cache is null', async () => {
  const fetchImpl = stubFetch(() => jsonRes(200, { items: [{ path: 'a.mp4' }] }));
  const a = adapter({ caps: [], fetchImpl });
  const m = await a.lookup(['a.mp4']);
  assert.ok(m instanceof Map);
  assert.equal(m.size, 0);
  await rejectsAdapter(a.link('a.mp4', 'b.mp4', 'f'.repeat(64)), { message: /cannot share one file/ });
  await assert.rejects(a.cacheClean(true), (e) => e instanceof AdapterError && /no cache cleanup/.test(e.message));
  assert.equal(await a.cache(), null);
  assert.equal(fetchImpl.calls.length, 0, 'a missing cap never reaches the app');
  // An adapter without the delete cap (egram before delete-post) refuses.
  const egram = adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete'], fetchImpl });
  await rejectsAdapter(egram.link('a.mp4', 'b.mp4', 'f'.repeat(64)), { message: /egram cannot share/ });
  assert.equal(fetchImpl.calls.length, 0);
});

test('an unreachable app is a 424 that says nothing was changed', async () => {
  // undici reports a refused connection as TypeError('fetch failed') with the code on `cause`.
  const fetchImpl = stubFetch(() => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); });
  await rejectsAdapter(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), { status: 424, message: /not reachable/ });
  try {
    await adapter({ fetchImpl }).restore(1);
  } catch (e) {
    assert.match(e.fix, /nothing was changed/);
  }
});

test('a timeout aborts the request and is a 424 that says nothing was changed', async () => {
  // Never answers until the signal aborts, like a hung app.
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const a = adapter({ fetchImpl, timeoutMs: 30 });
  const t0 = Date.now();
  await assert.rejects(a.lookup(['a.mp4']), (e) => {
    assert.ok(e instanceof AdapterError);
    assert.equal(e.status, 424);
    assert.match(e.fix, /nothing was changed/);
    return true;
  });
  assert.ok(Date.now() - t0 < 2000);
});

test('a body that stalls after the headers still times out', async () => {
  const fetchImpl = async () => ({ status: 200, ok: true, json: () => new Promise(() => {}) });
  const a = adapter({ fetchImpl, timeoutMs: 30 });
  const outcome = await Promise.race([
    a.lookup(['a.mp4']).then(() => 'resolved', (e) => (e instanceof AdapterError && e.status === 424 ? 'timed out' : `other: ${e.message}`)),
    new Promise((r) => setTimeout(() => r('hung'), 500)),
  ]);
  assert.equal(outcome, 'timed out');
});

test('404 without an error body means the app lacks the dedupe routes (424)', async () => {
  for (const body of [undefined, null, {}, { message: 'Not Found' }]) {
    const fetchImpl = stubFetch(() => jsonRes(404, body));
    await rejectsAdapter(adapter({ fetchImpl }).lookup(['a.mp4']), { status: 424, message: /does not have the dedupe operations yet/ });
  }
});

test('404 with an app error is that app refusing (409, its message and fix)', async () => {
  const fetchImpl = stubFetch(() => jsonRes(404, { ok: false, error: 'No such post', fix: 'Rescan' }));
  await assert.rejects(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => {
    assert.ok(e instanceof AdapterError);
    assert.equal(e.status, 409);
    assert.equal(e.message, 'No such post');
    assert.equal(e.fix, 'Rescan');
    return true;
  });
});

test('5xx from the app is a 424, never passed through as 5xx', async () => {
  for (const [status, body, msg] of [
    [500, { error: 'db locked' }, /db locked/],
    [502, undefined, /\(HTTP 502\)/],
    [503, { ok: false }, /\(HTTP 503\)/],
  ]) {
    const fetchImpl = stubFetch(() => jsonRes(status, body));
    await rejectsAdapter(adapter({ fetchImpl }).restore(1), { status: 424, message: msg });
    // A change that met a 5xx may have happened: it stays pending (round 5).
    await assert.rejects(adapter({ fetchImpl }).restore(1), (e) => e.stalled === true);
  }
  await rejectsAdapter(adapter({ fetchImpl: stubFetch(() => jsonRes(502, undefined)), caps: ['lookup', 'cache'] }).cache(), { status: 424, message: /refused \(HTTP 502\)/ });
});

test('other refusals are 409: a 4xx with a JSON error and no mayHaveChanged', async () => {
  for (const [status, body] of [[403, { error: 'Bad token' }], [409, { error: 'Bytes differ' }]]) {
    const fetchImpl = stubFetch(() => jsonRes(status, body));
    await rejectsAdapter(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), { status: 409 });
  }
});

// Round 6: a 4xx body that could not be read may be a cut 422 that carried
// mayHaveChanged, so a change stays pending; so does a 2xx that says ok: false.
test('a change with an unreadable 4xx body, a bare 404 or ok:false on a 200 stays pending', async () => {
  for (const [status, body] of [[400, undefined], [422, undefined], [404, undefined], [422, ['x']], [422, { message: 'no error field' }], [200, { ok: false, error: 'Bytes differ' }]]) {
    const fetchImpl = stubFetch(() => jsonRes(status, body));
    await assert.rejects(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => e.stalled === true && e.status === 424, `${status} ${JSON.stringify(body)}`);
    await assert.rejects(adapter({ fetchImpl }).purge('1:' + 'a'.repeat(32)), (e) => e.stalled === true, `purge ${status}`);
  }
  // A lookup changes nothing: a bare 404 there still means "not installed".
  const bare = stubFetch(() => jsonRes(404, undefined));
  await assert.rejects(adapter({ fetchImpl: bare, caps: ['lookup'] }).lookup(['a.mp4']), (e) => !e.stalled && /does not have the dedupe operations/.test(e.message));
});

test('a change whose outcome is unknown stays open (stalled): a reset after sending, or a 2xx with no JSON', async () => {
  for (const fetchImpl of [
    stubFetch(() => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); }),
    stubFetch(() => { throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } }); }),
    stubFetch(() => jsonRes(200, undefined)),
  ]) {
    await assert.rejects(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => e.stalled === true && e.status === 424 && /may have been carried out/.test(e.fix));
    await assert.rejects(adapter({ fetchImpl }).restore('1:' + 'a'.repeat(32)), (e) => e.stalled === true);
  }
  // A lookup changes nothing, so a reset there is a plain failure.
  const reset = stubFetch(() => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); });
  await assert.rejects(adapter({ fetchImpl: reset, caps: ['lookup'] }).lookup(['a.mp4']), (e) => !e.stalled && /not reachable/.test(e.message));
});

test('noAdapterReason explains why an app copy cannot go', () => {
  assert.deepEqual(noAdapterReason(null), { why: 'Unknown folder', fix: null });
  assert.equal(noAdapterReason({ owner: 'grabbit' }), null);
  assert.match(noAdapterReason({ app: 'egram', importFor: 'egram' }).why, /Waiting in egram's import folder/);
  const processed = noAdapterReason({ app: 'egram', importFor: 'egram' }, '.processed/post.jpg');
  assert.match(processed.why, /Already processed by egram/);
  assert.match(processed.fix, /can be removed here/);
  const r = noAdapterReason({ app: 'TikShortis', owner: 'tikshortis' });
  assert.match(r.why, /TikShortis owns this file/);
  assert.match(noAdapterReason({}).why, /This app owns/);
});

test('a change request that times out before the answer stays open (stalled), a lookup does not', async () => {
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const a = adapter({ fetchImpl, timeoutMs: 30 });
  for (const p of [a.link('a.mp4', 'b.mp4', 'f'.repeat(64)), a.restore('7:u1'), a.purge('7:u1')]) {
    await assert.rejects(p, (e) => {
      assert.ok(e instanceof AdapterError);
      assert.equal(e.status, 424);
      assert.equal(e.stalled, true, 'the app may have done it: the operation stays pending');
      assert.match(e.fix, /may have been carried out/);
      return true;
    });
  }
  await assert.rejects(a.lookup(['a.mp4']), (e) => e.stalled !== true && /nothing was changed/.test(e.fix));
});

test('restore and purge send the id and uid of an "id:uid" reference, and the id alone for an old one', async () => {
  const fetchImpl = stubFetch(okReply);
  const a = adapter({ fetchImpl });
  await a.restore('12:abc');
  await a.purge('13');
  assert.deepEqual(fetchImpl.calls.map((c) => c.body), [{ id: 12, uid: 'abc' }, { id: 13 }]);
});

// Round 5: only the app's own refusal closes a change as "nothing changed".
test('a 5xx, a proxy page or an app that may have acted leaves a change pending, with its held entry', async () => {
  const html = { status: 502, ok: false, json: async () => { throw new SyntaxError("Unexpected token '<'"); } };
  for (const fetchImpl of [stubFetch(() => html), stubFetch(() => jsonRes(500, { error: 'boom' }))]) {
    await assert.rejects(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => e.stalled === true && e.status === 424);
  }
  const uid = 'b'.repeat(32);
  const maybe = stubFetch(() => jsonRes(422, { error: 'Merged, but the folder could not be synced', mayHaveChanged: true, id: 7, uid }));
  await assert.rejects(adapter({ fetchImpl: maybe }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => e.stalled === true && e.appRef === `7:${uid}` && e.fix.includes(`7:${uid}`));
  // A plain refusal from the app itself is a definite "nothing changed".
  const no = stubFetch(() => jsonRes(409, { error: 'Not the same bytes' }));
  await assert.rejects(adapter({ fetchImpl: no }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => !e.stalled && e.status === 409);
  // A lookup is never pending.
  await assert.rejects(adapter({ fetchImpl: stubFetch(() => html), caps: ['lookup'] }).lookup(['a.mp4']), (e) => !e.stalled);
});

// Round 7: a 2xx closes a change only with the shape that change promises,
// and any mayHaveChanged at all keeps a refusal open.
test('a 2xx that is not the promised answer leaves a change pending', async () => {
  const ref = '12:' + 'a'.repeat(32);
  for (const body of [[], {}, { ok: true }, { id: 13 }, { id: '12' }]) {
    const fetchImpl = stubFetch(() => jsonRes(200, body));
    await assert.rejects(adapter({ fetchImpl }).restore(ref), (e) => e.stalled === true && e.status === 424, `restore ${JSON.stringify(body)}`);
    await assert.rejects(adapter({ fetchImpl }).purge(ref), (e) => e.stalled === true, `purge ${JSON.stringify(body)}`);
    await assert.rejects(adapter({ fetchImpl }).cacheClean(false), (e) => e.stalled === true, `clean ${JSON.stringify(body)}`);
  }
  for (const body of [[], {}, { id: 0 }, { id: 'x' }]) {
    const fetchImpl = stubFetch(() => jsonRes(200, body));
    await assert.rejects(adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'f'.repeat(64)), (e) => e.stalled === true, `link ${JSON.stringify(body)}`);
  }
  await assert.rejects(adapter({ fetchImpl: stubFetch(() => jsonRes(200, { id: 12, bytes: -1 })) }).purge(ref), (e) => e.stalled === true);
  // The promised answers pass.
  assert.equal((await adapter({ fetchImpl: stubFetch(() => jsonRes(200, { id: 12, restored: 'main/b.mp4' })) }).restore(ref)).id, 12);
  assert.equal((await adapter({ fetchImpl: stubFetch(() => jsonRes(200, { id: 12, bytes: 9 })) }).purge(ref)).bytes, 9);
  assert.equal((await adapter({ fetchImpl: stubFetch(() => jsonRes(200, { files: 2, bytes: 30, skipped: 0 })) }).cacheClean(false)).files, 2);
});

test('a refusal carrying mayHaveChanged in any form stays pending', async () => {
  for (const flag of [false, null, 'yes', 0]) {
    const fetchImpl = stubFetch(() => jsonRes(422, { error: 'Partly done', mayHaveChanged: flag }));
    await assert.rejects(adapter({ fetchImpl }).purge('1:' + 'a'.repeat(32)), (e) => e.stalled === true, `mayHaveChanged ${JSON.stringify(flag)}`);
  }
});

// Round 8: a rebuild answer must carry its counts and an explicit cursor
// (string or null); anything else stays pending instead of reading as done.
test('cacheRebuild accepts only an answer with counts and an explicit cursor', async () => {
  const ok = { made: 2, failed: 0, cursor: 'v1.40' };
  assert.deepEqual(await adapter({ fetchImpl: stubFetch(() => jsonRes(200, ok)) }).cacheRebuild({ dryRun: false }), ok);
  assert.equal((await adapter({ fetchImpl: stubFetch(() => jsonRes(200, { made: 0, failed: 0, cursor: null })) }).cacheRebuild({ dryRun: false })).cursor, null);
  for (const bad of [{}, [], { made: 1, failed: 0 }, { made: 1, failed: 0, cursor: 7 }, { made: -1, failed: 0, cursor: null }]) {
    await assert.rejects(adapter({ fetchImpl: stubFetch(() => jsonRes(200, bad)) }).cacheRebuild({ dryRun: false }), (e) => e.status === 424 && e.stalled === true, JSON.stringify(bad));
  }
  assert.equal((await adapter({ fetchImpl: stubFetch(() => jsonRes(200, { missing: 3, cursor: null })) }).cacheRebuild({ dryRun: true })).missing, 3);
  await assert.rejects(adapter({ fetchImpl: stubFetch(() => jsonRes(200, { missing: 3 })) }).cacheRebuild({ dryRun: true }), (e) => e.status === 424);
});

test('purge needs an integer byte count', async () => {
  const ref = '12:abc';
  for (const bad of [{ id: 12 }, { id: 12, bytes: null }, { id: 12, bytes: 1.5 }]) {
    await assert.rejects(adapter({ fetchImpl: stubFetch(() => jsonRes(200, bad)) }).purge(ref), (e) => e.status === 424, JSON.stringify(bad));
  }
});

test('link sends the op key only to an app with opstatus, and opStatus validates the answer', async () => {
  const OP = 'a'.repeat(32);
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.body ? JSON.parse(init.body) : null]);
    if (/\/link$/.test(url)) return jsonRes(200, { id: 5, uid: 'b'.repeat(32), bytes: 3 });
    return jsonRes(200, reply);
  };
  let reply = null;
  await adapter({ fetchImpl }).link('a.mp4', 'b.mp4', 'c'.repeat(64), OP);
  assert.equal(seen[0][1].op, undefined, 'no opstatus capability: no key');
  const ad = adapter({ fetchImpl, caps: ['lookup', 'link', 'opstatus'] });
  await ad.link('a.mp4', 'b.mp4', 'c'.repeat(64), OP);
  assert.equal(seen[1][1].op, OP);
  reply = { op: OP, found: false };
  assert.deepEqual(await ad.opStatus(OP), reply);
  reply = { op: OP, found: true, inProgress: false, id: 5, uid: 'b'.repeat(32), bytes: 3, state: 'linked' };
  assert.equal((await ad.opStatus(OP)).id, 5);
  for (const bad of [{ found: false }, { op: 'x', found: false }, { op: OP, found: true, id: 5 }, { op: OP, found: true, id: 5, uid: 'short', bytes: 3, state: 'linked' }, [OP]]) {
    reply = bad;
    await rejectsAdapter(ad.opStatus(OP), { status: 424, message: /does not recognise/ });
  }
  await rejectsAdapter(adapter({ fetchImpl }).opStatus(OP), { message: /cannot look up/ });
});

test('deletePost sends path, sha256 and the op key, and requires the held entry in the answer', async () => {
  const sha = 'd'.repeat(64);
  const op = 'e'.repeat(32);
  const fetchImpl = stubFetch(() => jsonRes(200, { id: 9, uid: 'u1', bytes: 123, postId: 42 }));
  const a = adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete'], fetchImpl });
  const j = await a.deletePost('creator/post.jpg', sha, op);
  assert.deepEqual(j, { id: 9, uid: 'u1', bytes: 123, postId: 42 });
  assert.equal(fetchImpl.calls[0].url, 'http://tik.internal:3000/api/dedupe/v1/delete-post');
  assert.equal(fetchImpl.calls[0].init.headers['x-grabbit-dedupe-token'], TOKEN);
  assert.deepEqual(fetchImpl.calls[0].body, { path: 'creator/post.jpg', sha256: sha, op });
  // No delete cap: never reaches the app.
  await rejectsAdapter(adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache'], fetchImpl }).deletePost('a.jpg', sha),
    { message: /egram cannot delete a post/ });
  assert.equal(fetchImpl.calls.length, 1);
  // An answer without the promised shape stays pending (the app may have
  // soft-deleted the post).
  for (const bad of [{ ok: true }, { id: 9, bytes: 1 }, { id: 9, bytes: 1, postId: 0 }, { id: 9, bytes: -1, postId: 2 }]) {
    const badFetch = stubFetch(() => jsonRes(200, bad));
    await assert.rejects(adapter({ id: 'egram', app: 'egram', caps: ['delete'], fetchImpl: badFetch }).deletePost('a.jpg', sha),
      (e) => e.stalled === true && e.status === 424, JSON.stringify(bad));
  }
});

test('deletePost surfaces a multi-media refusal with its fix, as a definite refusal', async () => {
  const fetchImpl = stubFetch(() => jsonRes(409, {
    error: 'The post has several media files',
    fix: 'Remove the post in egram itself, or split it first.',
  }));
  const a = adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete'], fetchImpl });
  await assert.rejects(a.deletePost('creator/post.jpg', 'd'.repeat(64)), (e) => {
    assert.ok(e instanceof AdapterError);
    assert.equal(e.status, 409);
    assert.equal(e.stalled, false, 'a 409 refusal changed nothing');
    assert.match(e.message, /several media/);
    assert.match(e.fix, /split it/);
    return true;
  });
  // Restore and purge name the held entry by id and uid.
  const fetch2 = stubFetch(okReply);
  const b = adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete'], fetchImpl: fetch2 });
  await b.restore('9:u1');
  await b.purge('9:u1');
  assert.deepEqual(fetch2.calls.map((c) => [c.url.split('/v1/')[1], c.body]),
    [['restore', { id: 9, uid: 'u1' }], ['purge', { id: 9, uid: 'u1' }]]);
});

test('deletePost names the surviving copy for a near duplicate', async () => {
  const sha = 'd'.repeat(64);
  const keepSha = 'e'.repeat(64);
  const op = 'f'.repeat(32);
  const fetchImpl = stubFetch(() => jsonRes(200, { id: 9, uid: 'u1', bytes: 123, postId: 42 }));
  const a = adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete', 'hold-import'], fetchImpl });
  await a.deletePost('creator/extra.jpg', sha, op, { rel: 'creator/keep.jpg', sha256: keepSha });
  assert.deepEqual(fetchImpl.calls[0].body, {
    path: 'creator/extra.jpg', sha256: sha, op, survivor: { path: 'creator/keep.jpg', sha256: keepSha },
  });
});

test('holdImport sends the processed import path and the survivor, and reads held and alreadyGone answers', async () => {
  const sha = 'a'.repeat(64);
  const keepSha = 'b'.repeat(64);
  const op = 'c'.repeat(32);
  const held = { ok: true, id: 12, uid: 'i12', bytes: 55, postId: null, state: 'held', kind: 'import', alreadyGone: false, survivor: { path: 'creator/keep.jpg', sha256: keepSha } };
  const fetchImpl = stubFetch(() => jsonRes(200, held));
  const a = adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete', 'hold-import'], fetchImpl });
  const j = await a.holdImport('.processed/post.jpg', sha, { rel: 'creator/keep.jpg', sha256: keepSha }, op);
  assert.deepEqual(j, held);
  assert.equal(fetchImpl.calls[0].url, 'http://tik.internal:3000/api/dedupe/v1/hold-import');
  assert.deepEqual(fetchImpl.calls[0].body, {
    path: '.processed/post.jpg', sha256: sha, survivor: { path: 'creator/keep.jpg', sha256: keepSha }, op,
  });
  // Already gone, with the survivor verified by the app: no held entry.
  const goneFetch = stubFetch(() => jsonRes(200, { ok: true, alreadyGone: true, id: null }));
  const gone = await adapter({ id: 'egram', app: 'egram', caps: ['hold-import'], fetchImpl: goneFetch })
    .holdImport('.processed/post.jpg', sha, { rel: 'creator/keep.jpg', sha256: keepSha }, op);
  assert.deepEqual(gone, { ok: true, alreadyGone: true, id: null });
  // No hold-import cap: never reaches the app.
  await rejectsAdapter(adapter({ id: 'egram', app: 'egram', caps: ['lookup', 'cache', 'delete'], fetchImpl })
    .holdImport('.processed/post.jpg', sha, { rel: 'creator/keep.jpg', sha256: keepSha }),
  { message: /cannot hold a processed import copy/ });
  assert.equal(fetchImpl.calls.length, 1);
  // An answer without the promised shape stays pending (the app may
  // have held the copy).
  for (const bad of [{ ok: true }, { ok: true, alreadyGone: true, id: 12 },
    { ok: true, alreadyGone: false, id: 12, bytes: 1, postId: 3, state: 'held', kind: 'import' },
    { ok: true, alreadyGone: false, id: 12, bytes: 1, postId: null, state: 'held', kind: 'post' },
    { ok: true, alreadyGone: false, id: 12, bytes: 1, postId: null, state: 'held', kind: 'import' }]) {
    const badFetch = stubFetch(() => jsonRes(200, bad));
    await assert.rejects(adapter({ id: 'egram', app: 'egram', caps: ['hold-import'], fetchImpl: badFetch })
      .holdImport('.processed/post.jpg', sha, { rel: 'creator/keep.jpg', sha256: keepSha }),
    (e) => e.stalled === true && e.status === 424, JSON.stringify(bad));
  }
});
