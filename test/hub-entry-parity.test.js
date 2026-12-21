'use strict';
// Grabbit 3.1 P3d: share target, PWA, privacy mode and music library
// management in the Hub. Model unit tests (entry.js) plus static wiring
// pins: the share/paste/tab entries, the manifest, the service worker
// shell and push deep-links, the privacy panel and the music endpoints
// all land in the Hub; Classic stays served as the direct-URL fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ENTRY = require('../public/hub/entry');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const hubCss = read('public/hub/hub.css');
const swJs = read('public/sw.js');
const serverJs = read('server.js');

test('share entry: /share lands on the Hub Download form with the shared text', () => {
  const e = ENTRY.entryRoute('/share', '?url=https%3A%2F%2Fexample.com%2Fv&text=look');
  assert.equal(e.kind, 'share');
  assert.equal(e.hash, '#/download');
  assert.match(e.shared, /https:\/\/example\.com\/v/);
  // Text-only shares keep the text as the fallback (Classic behaviour).
  const t = ENTRY.entryRoute('/share', '?text=just+words');
  assert.equal(t.fallback, 'just words');
  assert.equal(ENTRY.entryRoute('/', ''), null);
});

test('paste shortcut and old ?tab= deep links map to Hub pages', () => {
  assert.deepEqual(ENTRY.entryRoute('/', '?action=paste').kind, 'paste');
  assert.equal(ENTRY.entryRoute('/', '?action=paste').hash, '#/download');
  assert.equal(ENTRY.entryRoute('/', '?tab=queue').hash, '#/queue');
  assert.equal(ENTRY.entryRoute('/', '?tab=downloads').hash, '#/queue');
  assert.equal(ENTRY.entryRoute('/', '?tab=playlists').hash, '#/download');
  assert.equal(ENTRY.entryRoute('/', '?tab=more').hash, '#/system');
  assert.equal(ENTRY.entryRoute('/', '?tab=home').hash, '#/');
  // An unknown tab/action still lands in the Hub, never Classic.
  assert.equal(ENTRY.entryRoute('/', '?tab=nope').hash, '#/');
});

test('push deep-links land in the Hub and cannot leave the origin', () => {
  assert.equal(ENTRY.pushHubUrl('/classic/?tab=queue'), '/#/queue');
  assert.equal(ENTRY.pushHubUrl('/#/queue'), '/#/queue');
  assert.equal(ENTRY.pushHubUrl('//evil.example/x'), '/#/queue');
  assert.equal(ENTRY.pushHubUrl('https://evil.example/x'), '/#/queue');
  assert.equal(ENTRY.pushHubUrl(''), '/#/queue');
  // The service worker carries the same rule; the server payload is Hub.
  assert.match(swJs, /if \(u\.startsWith\('\/classic'\)\) return '\/#\/queue';/);
  assert.match(serverJs, /url: '\/#\/queue'/);
  assert.doesNotMatch(serverJs, /url: '\/classic/);
});

test('privacy settings keep Classic defaults and storage shape', () => {
  assert.equal(ENTRY.PRIVACY_KEY, 'grabbit.privacy.v1');
  assert.deepEqual(ENTRY.privacySettings(null), {
    blurMedia: true, fullPage: false, fabHidden: false, tapScope: 'word', includeNav: true,
  });
  const s = ENTRY.privacySettings({ blurMedia: false, tapScope: 'element', fullPage: true, junk: 1 });
  assert.equal(s.blurMedia, false);
  assert.equal(s.tapScope, 'element');
  assert.equal(s.fullPage, true);
  assert.equal('junk' in s, false);
  // The master toggle is session-only: it is never in the stored shape.
  assert.equal('privacyOn' in s, false);
});

test('music query mirrors Classic parameters', () => {
  assert.deepEqual(ENTRY.musicQuery({}), { limit: '500' });
  assert.deepEqual(
    ENTRY.musicQuery({ q: ' abba ', lib: 'kids', status: 'todo', sort: 'old' }),
    { limit: '500', sort: 'old', q: 'abba', lib: 'kids', status: 'todo' });
  assert.deepEqual(ENTRY.musicQuery({ lib: 'bogus', status: 'bogus' }), { limit: '500' });
  assert.equal(ENTRY.nextLib(''), 'main');
  assert.equal(ENTRY.nextLib('kids'), '');
  assert.equal(ENTRY.nextStatus('missing'), '');
  assert.equal(ENTRY.statusLabel('missing', 3), 'Missing (3)');
});

test('music rows: cover stamp, missing has no cover/edit, http-only source', () => {
  const r = ENTRY.musicRow({
    id: 't1', title: 'Song', artists: ['A', 'B'], album: 'Alb', year: 2024,
    lib: 'kids', time: 100, editedAt: 200, sourceUrl: 'https://example.com/s',
  });
  assert.equal(r.libBadge, 'navidrome/kids');
  assert.equal(r.meta, 'A, B · Alb (2024)');
  assert.equal(r.cover, '/api/music/cover?id=t1&v=200');
  assert.equal(r.canEdit, true);
  const m = ENTRY.musicRow({ id: 't2', missing: true, sourceUrl: 'javascript:alert(1)' });
  assert.equal(m.cover, null);
  assert.equal(m.canEdit, false);
  assert.equal(m.sourceUrl, null);
  assert.equal(ENTRY.musicNote({ total: 3, done: 1, edited: 0, missing: 0 }, 3),
    '3 tracks · 1 ticked off · 0 edited');
  assert.match(ENTRY.musicNote({ total: 10, done: 1, edited: 2, missing: 1 }, 4), /showing 4.*1 missing/);
});

test('track edit fields and payload mirror Classic saveTrackEdit', () => {
  const f = ENTRY.trackEditFields({ title: 'S', album: 'S', artists: ['A'], lib: 'kids', year: 2020 });
  assert.equal(f.release, 'single');
  assert.equal(f.album, '');
  assert.equal(f.lib, 'kids');
  const p = ENTRY.musicEditPayload({ id: 't1' }, { ...f, title: ' S2 ', genres: ' Pop ' });
  assert.deepEqual(p, {
    id: 't1', title: 'S2', artists: 'A', release: 'single', album: '',
    date: '2020', genres: 'Pop', lib: 'kids',
  });
});

test('manifest: identity and share target preserved, shortcuts in the Hub', () => {
  const m = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(m.id, '/');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  assert.deepEqual(m.share_target, {
    action: '/share', method: 'GET', params: { title: 'title', text: 'text', url: 'url' },
  });
  assert.ok(m.icons.some((i) => i.sizes === '192x192'));
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  for (const s of m.shortcuts) assert.doesNotMatch(s.url, /classic/);
  assert.deepEqual(m.shortcuts.map((s) => s.url), ['/?action=paste', '/#/queue', '/#/music']);
});

test('server: /share and deep links serve the Hub shell, Classic stays', () => {
  assert.match(serverJs, /app\.get\('\/share', \(_req, res\) => sendShell\(res, 'hub\/index\.html'\)\);/);
  assert.doesNotMatch(serverJs, /app\.get\('\/', \(req, res\) => \{\n  if \(req\.query\.tab/);
  assert.match(serverJs, /app\.get\('\/classic'/);
  assert.match(serverJs, /sendShell\(res, 'index\.html'\)/);
  assert.match(serverJs, /'entry\.js',/);
});

test('service worker shell covers the Hub share route and entry model', () => {
  assert.match(swJs, /const CACHE = 'grabbit-v40';/);
  assert.match(swJs, /'\/share',/);
  assert.match(swJs, /'\/hub\/entry\.js',/);
  assert.match(swJs, /'\/classic\/',/);
  // Unique share URLs are still never cached.
  assert.match(swJs, /url\.pathname !== '\/share'/);
});

test('hub shell links the manifest and registers the service worker', () => {
  const html = read('public/hub/index.html');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  assert.match(html, /apple-touch-icon/);
  const at = html.indexOf('<script src="/hub/entry.js">');
  assert.ok(at > 0 && at < html.indexOf('<script src="/hub/hub.js">'));
  assert.match(html, /href="\/classic\/"/);
  assert.match(html, /id="privacyOpen"/);
  assert.match(hubJs, /navigator\.serviceWorker\.register\('\/sw\.js'\)/);
});

test('hub.js wires share entry, auto rule with 18+ confirm, and privacy', () => {
  assert.match(hubJs, /ENTRY\.entryRoute\(location\.pathname, location\.search\)/);
  assert.match(hubJs, /handleEntry\(\)/);
  assert.match(hubJs, /resolved\.rule\.auto/);
  assert.match(hubJs, /wants the 18\+ destination - confirm it is 18\+ content/);
  assert.match(hubJs, /ctl\.form\.requestSubmit\(\)/);
  assert.match(hubJs, /navigator\.clipboard\.readText\(\)/);
  // Privacy: Classic storage key via the model, one body blur class.
  assert.match(hubJs, /localStorage\.getItem\(ENTRY\.PRIVACY_KEY\)/);
  assert.match(hubJs, /classList\.toggle\('privacy-blur-media', privacyOn && privacy\.blurMedia\)/);
  assert.match(hubJs, /data-manual-blur/);
  assert.match(hubJs, /\/vendor\/html-to-image\.js/);
  assert.match(hubCss, /body\.privacy-blur-media img:not\(\[data-no-blur\]\)/);
  assert.match(hubCss, /\[data-manual-blur\] \{ filter: blur\(8px\) !important;/);
});

test('hub.js wires the music library on the existing endpoints only', () => {
  assert.match(hubJs, /\{ id: 'music', label: 'Music', icon: 'audio', ownData: true, view: viewMusic \}/);
  for (const ep of ['/api/music?', '/api/music/scan', '/api/music/done', '/api/music/edit',
    '/api/music/description?id=', '/api/music-meta?', '/api/genres']) {
    assert.ok(hubJs.includes(ep), ep);
  }
  assert.match(hubJs, /ENTRY\.musicEditPayload\(track, fields\)/);
  // Playlists are reused, not duplicated, on the music page.
  assert.match(hubJs, /function viewMusic\(params, r\) \{[\s\S]*?savedPlaylistsCard\(\)/);
  // No audience parameter is ever asked for music data.
  assert.doesNotMatch(hubJs, /api\/music[^']*audience=adult/);
});

test('entry.js is a pure model', () => {
  const src = read('public/hub/entry.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /fetch\(|localStorage|sessionStorage|innerHTML/);
});
