'use strict';
// Grabbit 3.1 P2: Dashboard Action Center. The view model
// (public/hub/dashboard.js) is pure, so counters consumption, the stat
// strip, the health line and nav grouping are unit-tested with fixture
// payloads; hub.js wiring is pinned statically, like the other hub tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dash = require('../public/hub/dashboard');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const hubJs = read('public/hub/hub.js');
const hubCss = read('public/hub/hub.css');

// A general-view payload exactly as nav-counters.js shapes it: adult
// breakdown entries are null and excluded from every value.
const GENERAL = {
  ok: true,
  view: 'general',
  generatedAt: 1,
  counters: [
    { key: 'review', label: 'Review pending', scope: 'unknown', href: '#/review', value: 12, detail: { creatorsUnclassified: 12, itemsUnknown: 30, itemsRefusedUnknown: 2 } },
    { key: 'failed-retry', label: 'Failed / retry', scope: 'mixed-labelled', href: '#/queue', value: 3, detail: { failedJobs: { general: 1, unknown: 1, adult: null }, retryQueued: { general: 0, unknown: 1, adult: null } } },
    { key: 'duplicates', label: 'Duplicate groups', scope: 'mixed-labelled', href: '#/duplicates', value: 236, detail: { openGroups: { general: 200, unknown: 36, adult: null } } },
    { key: 'new-sources', label: 'New sources awaiting a decision', scope: 'unknown', href: '#/settings', value: 7, detail: { detectedWithoutRule: 7 } },
  ],
};
const ZERO = {
  ok: true,
  view: 'general',
  generatedAt: 1,
  counters: GENERAL.counters.map((c) => ({ ...c, value: 0 })),
};

test('counter cards use the payload labels, hrefs and values, in mockup order', () => {
  const model = dash.counterCards(GENERAL);
  assert.equal(model.state, 'ready');
  assert.equal(model.view, 'general');
  assert.equal(model.allClear, false);
  assert.deepEqual(model.cards.map((c) => c.key), ['new-sources', 'duplicates', 'review', 'failed-retry']);
  const byKey = Object.fromEntries(model.cards.map((c) => [c.key, c]));
  assert.equal(byKey['new-sources'].valueText, '7');
  assert.equal(byKey['new-sources'].label, 'New sources awaiting a decision');
  assert.equal(byKey['new-sources'].href, '#/settings');
  assert.equal(byKey['new-sources'].state, 'hot');
  assert.equal(byKey.duplicates.valueText, '236');
  assert.equal(byKey.duplicates.href, '#/duplicates');
  assert.equal(byKey.review.valueText, '12');
  assert.equal(byKey['failed-retry'].valueText, '3');
  assert.equal(byKey['failed-retry'].href, '#/queue');
});

test('the general view never renders an 18+ count from a breakdown', () => {
  const model = dash.counterCards(GENERAL);
  const text = model.cards.map((c) => `${c.valueText} ${c.text}`).join(' ');
  assert.doesNotMatch(text, /18\+/);
  const dupes = model.cards.find((c) => c.key === 'duplicates');
  assert.equal(dupes.text, 'general: 200 · unclassified: 36');
  const failed = model.cards.find((c) => c.key === 'failed-retry');
  assert.equal(failed.text, 'failed (general: 1 · unclassified: 1) · retry queue (general: 0 · unclassified: 1)');
});

test('an owner-all payload labels its 18+ counts instead of mixing them in', () => {
  const ownerAll = structuredClone(GENERAL);
  ownerAll.view = 'owner-all';
  ownerAll.counters[2].value = 240;
  ownerAll.counters[2].detail.openGroups.adult = 4;
  const dupes = dash.counterCards(ownerAll).cards.find((c) => c.key === 'duplicates');
  assert.equal(dupes.text, 'general: 200 · unclassified: 36 · 18+: 4');
});

test('all zero is the calm all-clear state', () => {
  const model = dash.counterCards(ZERO);
  assert.equal(model.allClear, true);
  for (const card of model.cards) {
    assert.equal(card.state, 'clear', card.key);
    assert.equal(card.valueText, '0', card.key);
  }
  assert.match(model.cards.find((c) => c.key === 'review').text, /All creators classified/);
});

test('unavailable counters are shown honestly, never as zero', () => {
  const payload = structuredClone(GENERAL);
  payload.counters[2] = { key: 'duplicates', label: 'Duplicate groups', scope: 'mixed-labelled', href: '#/duplicates', value: null, unavailable: true, detail: { openGroups: null } };
  const model = dash.counterCards(payload);
  const dupes = model.cards.find((c) => c.key === 'duplicates');
  assert.equal(dupes.state, 'unavailable');
  assert.equal(dupes.value, null);
  assert.equal(dupes.valueText, '—');
  assert.match(dupes.text, /unavailable/);
  assert.equal(model.allClear, false);
  // A missing counter and a malformed value are unavailable too.
  const missing = dash.counterCards({ view: 'general', counters: [] });
  assert.ok(missing.cards.every((c) => c.state === 'unavailable'));
  const malformed = structuredClone(ZERO);
  malformed.counters[0].value = -1;
  assert.equal(dash.counterCards(malformed).cards.find((c) => c.key === 'review').state, 'unavailable');
});

test('loading and error states keep the four cards without inventing numbers', () => {
  const loading = dash.counterCards(null);
  assert.equal(loading.state, 'loading');
  assert.ok(loading.cards.every((c) => c.state === 'loading' && c.value === null));
  const error = dash.counterCards({ error: true });
  assert.equal(error.state, 'error');
  assert.ok(error.cards.every((c) => c.state === 'unavailable' && c.valueText === '—'));
  assert.equal(error.allClear, false);
});

test('a counter href outside the hub pages falls back to the known page', () => {
  const payload = structuredClone(GENERAL);
  payload.counters[0].href = 'https://example.com/review';
  payload.counters[3].href = '#/settings?x=1';
  const cards = dash.counterCards(payload).cards;
  assert.equal(cards.find((c) => c.key === 'review').href, '#/review');
  assert.equal(cards.find((c) => c.key === 'new-sources').href, '#/settings');
});

test('nav badges read the counters payload; unavailable is a question mark', () => {
  assert.equal(dash.counterBadge(GENERAL, 'duplicates'), 236);
  assert.equal(dash.counterBadge(GENERAL, 'review'), 12);
  assert.equal(dash.counterBadge(ZERO, 'duplicates'), 0);
  assert.equal(dash.counterBadge(null, 'duplicates'), null);
  assert.equal(dash.counterBadge({ error: true }, 'duplicates'), null);
  const payload = structuredClone(GENERAL);
  payload.counters[2].value = null;
  payload.counters[2].unavailable = true;
  assert.equal(dash.counterBadge(payload, 'duplicates'), '?');
});

test('every existing page keeps its route id and lands in one nav section', () => {
  const pagesBlock = hubJs.slice(hubJs.indexOf('const PAGES = ['), hubJs.indexOf('];', hubJs.indexOf('const PAGES = [')));
  const ids = [...pagesBlock.matchAll(/\{ id: '([^']*)', label: '([^']+)'/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(ids.map(([id]) => id), [
    '', 'download', 'queue',
    'media', 'library', 'tikshortis', 'social', 'adshortis', 'adflix',
    'profiles', 'review', 'inbox', 'duplicates', 'metadata',
    'conversion', 'distribution', 'settings',
  ]);
  // Labels unchanged, so every page is reachable under its old name.
  assert.deepEqual(Object.fromEntries(ids), {
    '': 'Dashboard', download: 'Download', queue: 'Queue & jobs',
    media: 'Media', library: 'Library', tikshortis: 'TikShortis',
    social: 'Social & Photos', adshortis: 'Adshortis 18+', adflix: 'Adflix 18+',
    profiles: 'Profiles', review: 'Review', inbox: 'Inbox',
    duplicates: 'Duplicates', metadata: 'Metadata & tags',
    conversion: 'Conversion', distribution: 'Distribution', settings: 'Settings',
  });
  assert.equal(dash.navSection(''), null);
  assert.equal(dash.navSection('download'), null);
  assert.equal(dash.navSection('queue'), null);
  for (const id of ['media', 'library', 'tikshortis', 'social', 'adshortis', 'adflix']) {
    assert.equal(dash.navSection(id), 'Library', id);
  }
  for (const id of ['profiles', 'review', 'inbox', 'duplicates', 'metadata']) {
    assert.equal(dash.navSection(id), 'Manage', id);
  }
  for (const id of ['conversion', 'distribution', 'settings']) {
    assert.equal(dash.navSection(id), 'System', id);
  }
  assert.deepEqual(dash.NAV_SECTIONS, ['Library', 'Manage', 'System']);
  // The 18+ pages keep their own group heading inside Library.
  assert.match(hubJs, /id: 'adshortis'.*group: '18'/);
  assert.match(hubJs, /id: 'adflix'.*group: '18'/);
  // Nav hrefs are still built from the page id, unchanged.
  assert.match(hubJs, /href: `#\/\$\{p\.id\}`, 'data-page': p\.id/);
});

test('the stat strip reads the existing summary; missing data is a dash', () => {
  const strip = dash.statStrip({
    files: 3349, kinds: { video: 3271, image: 0, audio: 78 }, creators: 1593,
    addedToday: 4, storage: { size: 2000, free: 800 },
  });
  assert.deepEqual(strip.map((s) => [s.key, s.value, s.href]), [
    ['files', 3349, '#/media'],
    ['videos', 3271, '#/media?kind=video'],
    ['audio', 78, '#/media?kind=audio'],
    ['creators', 1593, '#/profiles'],
    ['free', null, '#/settings'],
  ]);
  assert.equal(strip[0].extra, '+4 today');
  assert.equal(strip[4].freeBytes, 800);
  const empty = dash.statStrip(null);
  assert.ok(empty.every((s) => s.value === null && s.extra === null));
  assert.equal(empty[4].freeBytes, null);
  const noStorage = dash.statStrip({ files: 1, kinds: {}, creators: 0, addedToday: 0, storage: null });
  assert.equal(noStorage[4].freeBytes, null);
  assert.equal(noStorage[0].extra, null);
});

test('the health line summarises destinations, tools and storage', () => {
  const ok = dash.healthLine({
    dests: [
      { label: 'shorts (main)', exists: true, writable: true },
      { label: 'platform', exists: true, writable: true },
      { label: 'downloads', exists: false, writable: false },
    ],
    tools: [{ name: 'yt-dlp', version: '2026.12.12' }, { name: 'ffmpeg', version: '7' }, { name: 'gallery-dl', version: '1' }],
  }, { storage: { size: 100, free: 40 } });
  assert.equal(ok.tone, 'ok');
  assert.deepEqual(ok.parts, ['All destinations ready', 'yt-dlp 2026.12.12', 'storage 60% used']);
  assert.equal(ok.href, '#/settings');

  const bad = dash.healthLine({
    dests: [{ label: 'shorts (main)', exists: false, writable: false }],
    tools: [{ name: 'yt-dlp', ok: false }],
    registry: { damaged: true },
  }, { storage: { size: 100, free: 5 } });
  assert.equal(bad.tone, 'bad');
  assert.match(bad.parts.join(' · '), /0 of 1 destinations ready/);
  assert.match(bad.parts.join(' · '), /yt-dlp missing/);
  assert.match(bad.parts.join(' · '), /storage 95% used/);
  assert.match(bad.parts.join(' · '), /registry damaged/);

  const loading = dash.healthLine(null, null);
  assert.equal(loading.tone, 'loading');
});

test('hub.js loads the counters once at boot and on the existing refresh cadence', () => {
  // The general view, like the dashboard summary and media: no audience
  // parameter, so the dashboard never asks for an 18+ count.
  assert.match(hubJs, /counters: \(\) => api\('\/api\/hub\/nav-counters'\)/);
  assert.doesNotMatch(hubJs, /nav-counters\?audience=adult/);
  assert.match(hubJs, /load\(\['config', 'summary', 'history', 'media', 'jobs', 'review', 'inbox', 'playlists', 'counters'\]\)/);
  assert.match(hubJs, /setInterval\(\(\) => load\(\['health', 'summary', 'counters'\]\)/);
  // No polling loop of its own and no fetch per dashboard render: the
  // counters endpoint loads every duplicate group, so it must stay cheap.
  assert.equal((hubJs.match(/nav-counters/g) || []).length, 1);
  const dashboard = hubJs.slice(hubJs.indexOf('function viewDashboard()'), hubJs.indexOf('function viewDownload()'));
  assert.doesNotMatch(dashboard, /api\(|load\(|setInterval|setTimeout/);
});

test('the dashboard keeps the Add form and Recently downloaded wiring', () => {
  const dashboard = hubJs.slice(hubJs.indexOf('function viewDashboard()'), hubJs.indexOf('function viewDownload()'));
  assert.match(dashboard, /grabForm\(\{ big: false \}\)/);
  assert.match(dashboard, /recent\.map\(\(it\) => tile\(it\)\)/);
  assert.match(dashboard, /active\.slice\(0, 4\)\.map\(\(j\) => jobRow\(j, true\)\)/);
  // The duplicated cards and Workflow tiles are gone from the dashboard.
  assert.doesNotMatch(dashboard, /Workflow in Grabbit|App routing|System status|flowStep/);
  assert.match(dashboard, /Needs you/);
  assert.match(dashboard, /All clear/);
});

test('dashboard.js is in the shell, revalidated and loaded before hub.js', () => {
  const html = read('public/hub/index.html');
  const at = html.indexOf('<script src="/hub/dashboard.js">');
  assert.ok(at > 0 && at < html.indexOf('<script src="/hub/hub.js">'));
  assert.match(read('public/sw.js'), /'\/hub\/dashboard\.js'/);
  assert.match(read('server.js'), /'dashboard\.js',/);
  // Pure model: no fetching, no storage, no markup building.
  const src = read('public/hub/dashboard.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /fetch\(|localStorage|sessionStorage|innerHTML/);
});

test('the dashboard CSS wraps instead of overflowing at phone width', () => {
  assert.match(hubCss, /\.needs \{ display: grid; grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
  assert.match(hubCss, /@media \(max-width: 1180px\) \{[^}]*\.needs \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/s);
  assert.match(hubCss, /\.stat-strip \{ display: flex; flex-wrap: wrap;/);
  assert.match(hubCss, /\.dash-grid \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 2fr\);/);
});
