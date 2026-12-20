'use strict';
// Grabbit 3.1 P3a: Unified System page. The view model
// (public/hub/system.js) is pure, so tabs/aliases, source decisions,
// destinations, storage groups and tools are unit-tested with fixture
// payloads; hub.js wiring is pinned statically, like the other hub tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sys = require('../public/hub/system');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const hubCss = read('public/hub/hub.css');

// Sources exactly as /api/hub/sources shapes them (smart-routing
// sourceOverview + the owner's standing rule).
const SOURCES = [
  { id: 'youtube', label: 'YouTube', class: 'general', specClass: 'general', known: true, seen: true, rule: null },
  { id: 'tiktok', label: 'TikTok', class: 'general', specClass: 'general', known: true, seen: true, rule: 'general' },
  { id: 'reddit', label: 'Reddit', class: 'review', specClass: 'review', known: true, seen: false, rule: null },
  { id: 'reddclips', label: 'reddclips', class: 'review', specClass: 'review', known: false, seen: true, detected: true, rule: null },
  { id: 'noodlemagazine', label: 'noodlemagazine', class: 'review', specClass: 'review', known: false, seen: true, detected: true, rule: 'adult' },
  { id: 'redgifs', label: 'RedGIFs', class: 'adult', specClass: 'general', known: true, seen: true, rule: null },
];

const HEALTH = {
  tools: [
    { name: 'yt-dlp', version: '2026.12.12' },
    { name: 'ffmpeg', version: '5.1.9' },
    { name: 'gallery-dl', version: '1.32.22' },
  ],
  retry: { queued: 2, due: 0 },
  dests: [
    { label: 'shorts main (tikshortis)', exists: true, writable: true, entries: 0, free: 1400, size: 3600, mountPoint: '/downloads' },
    { label: 'shorts 18+ (adshortis)', exists: true, writable: true, entries: 3, free: 1100, size: 2000, mountPoint: '/shorts' },
    { label: 'platform drop folder', exists: true, writable: true, entries: 1, free: 1400, size: 3600, mountPoint: '/downloads' },
    { label: 'posts (elitogram)', exists: false, writable: false, entries: null, free: null, size: null, mountPoint: '/posts' },
    { label: 'server videos', exists: true, writable: true, entries: 9, free: 1400, size: 3600, mountPoint: '/downloads' },
    { label: 'server adults', exists: true, writable: false, entries: 4, free: 1100, size: 2000, mountPoint: '/shorts' },
    { label: 'data', exists: true, writable: true, entries: 20, free: 500, size: 1000, mountPoint: '/' },
  ],
};

test('the ten tabs, in order, with stable hrefs', () => {
  assert.deepEqual(sys.TABS.map((t) => t.id),
    ['overview', 'routing', 'downloads', 'rules', 'cookies', 'notifications', 'retry', 'destinations', 'storage', 'tools']);
  assert.deepEqual(sys.TABS.map((t) => t.label),
    ['Overview', 'Routing', 'Downloads', 'Rules', 'Cookies', 'Notifications', 'Retry', 'Destinations', 'Storage', 'Tools']);
  assert.equal(sys.href('overview'), '#/system');
  assert.equal(sys.href('routing'), '#/system/routing');
  assert.equal(sys.href('tools'), '#/system/tools');
});

test('old Settings/Distribution/Conversion addresses alias to their tab', () => {
  assert.deepEqual(sys.resolve('settings', [], null), { id: 'system', tab: 'overview', alias: 'settings' });
  assert.deepEqual(sys.resolve('distribution', [], null), { id: 'system', tab: 'destinations', alias: 'distribution' });
  assert.deepEqual(sys.resolve('conversion', [], null), { id: 'system', tab: 'tools', alias: 'conversion' });
  assert.deepEqual(sys.resolve('system', [], null), { id: 'system', tab: 'overview', alias: null });
  assert.deepEqual(sys.resolve('system', ['storage'], null), { id: 'system', tab: 'storage', alias: null });
  assert.deepEqual(sys.resolve('system', [], 'routing'), { id: 'system', tab: 'routing', alias: null });
  // An unknown tab word lands on Overview, never a blank page; other pages
  // are not the System page at all.
  assert.equal(sys.resolve('system', ['nope'], null).tab, 'overview');
  assert.equal(sys.resolve('media', [], null), null);
  assert.equal(sys.resolve('', [], null), null);
});

test('new-source decisions are detected sources with no standing rule', () => {
  const need = sys.decisions(SOURCES);
  assert.deepEqual(need.map((r) => r.id), ['reddclips']);
  assert.equal(need[0].needsDecision, true);
  assert.equal(need[0].selected, '');
  // A detected source the owner already ruled on needs no decision, and a
  // known table source never does.
  assert.equal(sys.decisions([{ ...SOURCES[3], rule: 'general' }]).length, 0);
  assert.equal(sys.decisions(null).length, 0);
});

test('the in-row choices are General / 18+ / Off, and 18+ sources get no General', () => {
  const review = sys.sourceRow(SOURCES[3]);
  assert.deepEqual(review.choices.map((c) => c.value), ['general', 'adult', '']);
  assert.deepEqual(review.choices.map((c) => c.label), ['General', '18+', 'Off']);
  const adult = sys.sourceRow(SOURCES[5]);
  assert.deepEqual(adult.choices.map((c) => c.value), ['adult', '']);
  const ruled = sys.sourceRow(SOURCES[1]);
  assert.equal(ruled.selected, 'general');
  // A bogus rule value is no rule, never a fourth state.
  assert.equal(sys.sourceRow({ ...SOURCES[0], rule: 'maybe' }).rule, null);
});

test('routing groups decisions, in-use and the rest of the table', () => {
  const g = sys.routing(SOURCES);
  assert.deepEqual(g.decisions.map((r) => r.id), ['reddclips']);
  assert.deepEqual(g.inUse.map((r) => r.id), ['youtube', 'tiktok', 'noodlemagazine', 'redgifs']);
  assert.deepEqual(g.rest.map((r) => r.id), ['reddit']);
  assert.equal(g.total, SOURCES.length);
});

test('destinations carry ready state, waiting entries and honest delivery counts', () => {
  const now = new Date('2026-12-20T15:00:00').getTime();
  const today = new Date('2026-12-20T12:04:00').getTime();
  const yesterday = new Date('2026-12-19T12:04:00').getTime();
  const media = [
    { channel: 'main', time: today },
    { channel: 'main', time: today - 3600e3 },
    { channel: 'main', time: yesterday },
    { channel: 'platform', time: yesterday },
    // The general-view history never carries the 18+ channel; even a stray
    // row must not become an 18+ count on this page.
    { channel: '18plus', time: today },
  ];
  const dests = sys.destinations(HEALTH, media, now);
  assert.deepEqual(dests.map((d) => d.label), [
    'shorts main (tikshortis)', 'shorts 18+ (adshortis)', 'platform drop folder', 'posts (elitogram)',
  ]);
  const byLabel = Object.fromEntries(dests.map((d) => [d.label, d]));
  assert.equal(byLabel['shorts main (tikshortis)'].state, 'ready');
  assert.equal(byLabel['shorts main (tikshortis)'].savedToday, 2);
  assert.equal(byLabel['shorts main (tikshortis)'].latestAt, today);
  assert.equal(byLabel['platform drop folder'].entries, 1);
  assert.equal(byLabel['platform drop folder'].savedToday, 0);
  assert.equal(byLabel['platform drop folder'].latestAt, yesterday);
  assert.equal(byLabel['posts (elitogram)'].state, 'missing');
  // The 18+ destination is labelled and ready, with no derived count.
  const adult = byLabel['shorts 18+ (adshortis)'];
  assert.equal(adult.adult, true);
  assert.equal(adult.state, 'ready');
  assert.equal(adult.deliveryKnown, false);
  assert.equal(adult.savedToday, null);
  assert.equal(adult.latestAt, null);
  assert.equal(adult.entries, 3);
  // No health yet is loading (null), and no media yet is unknown, not zero.
  assert.equal(sys.destinations(null, media, now), null);
  assert.equal(sys.destinations(HEALTH, null, now)[0].savedToday, null);
});

test('storage groups save locations by disk with free space and attention', () => {
  const groups = sys.storageGroups(HEALTH);
  assert.deepEqual(groups.map((g) => g.label), ['/downloads', '/shorts', '/posts', '/']);
  const downloads = groups[0];
  assert.deepEqual(downloads.locations.map((l) => l.label), ['shorts main (tikshortis)', 'platform drop folder', 'server videos']);
  assert.equal(downloads.free, 1400);
  assert.equal(downloads.size, 3600);
  assert.equal(downloads.usedPct, 61);
  assert.equal(downloads.attention, 0);
  const shorts = groups[1];
  assert.equal(shorts.attention, 1, 'server adults is read-only');
  assert.equal(shorts.locations.find((l) => l.label === 'server adults').adult, true);
  assert.equal(groups[2].usedPct, null, 'a disk with no size stays unknown');
  assert.equal(sys.storageGroups(null), null);
});

test('tools list versions and missing tools honestly', () => {
  const t = sys.tools(HEALTH);
  assert.deepEqual(t.list.map((x) => [x.label, x.version]), [
    ['ffmpeg', '5.1.9'],
    ['ffprobe', null],
    ['yt-dlp', '2026.12.12'],
    ['gallery-dl', '1.32.22'],
    ['mutagen', null],
  ]);
  assert.equal(t.retryQueued, 2);
  assert.equal(sys.tools(null), null);
  assert.equal(sys.tools({ tools: { ffmpeg: '7' } }).list[0].version, '7');
});

test('hub.js wires one System page, the aliases and the same source-rule write', () => {
  // One nav entry in the System group; the old pages are gone as pages.
  assert.match(hubJs, /\{ id: 'system', label: 'System', icon: 'settings', badge: \(\) => DASH\.counterBadge\(state\.counters, 'new-sources'\)/);
  assert.doesNotMatch(hubJs, /id: '(settings|distribution|conversion)', label:/);
  assert.doesNotMatch(hubJs, /function view(Settings|Distribution|Conversion)\(/);
  // route() resolves the aliases through the model.
  assert.match(hubJs, /SYS\.resolve\(id, sub\.filter\(Boolean\)\.map\(decodeSeg\), params\.get\('tab'\)\)/);
  // The decision write is the existing endpoint, with the General confirm.
  assert.match(hubJs, /jsonPost\('\/api\/hub\/source-rules', \{ source: raw\.id, rule \}\)/);
  assert.match(hubJs, /Classify everything downloaded from \$\{row\.label\} from now on as General\?/);
  assert.match(hubJs, /api\('\/api\/hub\/sources'\)/);
  // Every old function has a tab home: destinations + downloads by source,
  // save locations, tools + web-copy note, system status, classic link.
  for (const text of [
    'Downloads by source', '18+ destination (Adshortis)', 'Kept apart from every general app',
    'grouped by the disk it sits on', 'Web copy', 'System status',
    'Advanced per-download options, playlists and music management are still in the classic view.',
    "href: '/classic/'", 'routing.jsonl',
  ]) {
    assert.ok(hubJs.includes(text), text);
  }
  // The classic view link stays in the sidebar shell too.
  assert.match(read('public/hub/index.html'), /href="\/classic\/"/);
});

test('system.js is in the shell, revalidated and loaded before hub.js', () => {
  const html = read('public/hub/index.html');
  const at = html.indexOf('<script src="/hub/system.js">');
  assert.ok(at > 0 && at < html.indexOf('<script src="/hub/hub.js">'));
  assert.match(read('public/sw.js'), /'\/hub\/system\.js'/);
  assert.match(read('server.js'), /'system\.js',/);
  // Pure model: no fetching, no storage, no markup building.
  const src = read('public/hub/system.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /fetch\(|localStorage|sessionStorage|innerHTML/);
});

test('the System CSS wraps instead of overflowing at phone width', () => {
  assert.match(hubCss, /\.sys-tabs \{ display: flex; flex-wrap: wrap;/);
  assert.match(hubCss, /\.sys-row \{ display: flex; align-items: center; flex-wrap: wrap;/);
  assert.match(hubCss, /\.sys-body \{ display: flex; flex-direction: column; gap: 14px; max-width: 1080px; min-width: 0; \}/);
  assert.match(hubCss, /\.sys-seg button\.on-adult \{ background: #b91c1c; \}/);
});
