'use strict';
// H4: only the hub's 18+ view asks the server for entries that are not
// classified general. The request parameter `audience=adult` is built in one
// place in the hub, and only while the Media page shows its 18+ or
// Unclassified view, the Library's 18+ scope is open, or the Queue page's 18+
// view is open; no other page in public/ sends it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');

function sources(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'vendor') out.push(...sources(p));
    } else if (/\.(js|html|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('audience=adult is built only by the hub\'s 18+ view helper', () => {
  const hits = [];
  for (const file of sources(PUBLIC)) {
    const text = fs.readFileSync(file, 'utf8');
    let i = -1;
    while ((i = text.indexOf('audience=adult', i + 1)) !== -1) hits.push({ file: path.relative(PUBLIC, file), at: i, text });
  }
  assert.equal(hits.length, 1, `expected one sender, found: ${hits.map((h) => h.file).join(', ')}`);
  const [hit] = hits;
  assert.equal(hit.file, path.join('hub', 'hub.js'));
  const line = hit.text.slice(hit.text.lastIndexOf('\n', hit.at) + 1, hit.text.indexOf('\n', hit.at));
  assert.match(line, /const adultParam = \(url\) => \(inAdultView\(\) \?/);
});

test('the 18+ view is the Media page with the 18+ or Unclassified filter, the Library\'s opened 18+ scope, or the Queue\'s opened 18+ view', () => {
  const text = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  assert.match(text, /const ADULT_AUDS = \['adult', 'unknown'\];/);
  const body = /const inAdultView = \(\) => \{\n([\s\S]*?)\n {2}\};/.exec(text);
  assert.ok(body, 'inAdultView is defined');
  assert.deepEqual(body[1].split('\n').map((l) => l.trim()), [
    'const r = route();',
    "if (r.id === 'queue') return queueAdult;",
    "if (r.id === 'metadata') return metadataAdult;",
    "if (r.id === 'profiles') return onProfileAdult(r);",
    "if (r.id === 'library') return r.params.get('scope') === 'adult' && libUi.adultOk;",
    "return r.id === 'media' && ADULT_AUDS.includes(r.params.get('aud') || '');",
  ]);
  // The Queue's 18+ view is opened only by a confirmed click and closed on
  // leaving the page.
  assert.match(text, /let queueAdult = false;/);
  assert.match(text, /if \(queueAdult && route\(\)\.id !== 'queue'\) setQueueAdult\(false\);/);
  assert.match(text, /if \(confirm\('Show 18\+ and unclassified jobs in full\?[^']*'\)\) setQueueAdult\(true\);/);
  // A profile's 18+ view is opened only by a confirmed click, for that one
  // profile, and closed on leaving its page.
  assert.match(text, /let profileAdult = 0;/);
  assert.match(text, /const onProfileAdult = \(r\) => profileAdult > 0 && r\.id === 'profiles' && Number\(r\.params\.get\('id'\)\) === profileAdult;/);
  assert.match(text, /if \(profileAdult && !onProfileAdult\(route\(\)\)\) setProfileAdult\(0\);/);
  assert.match(text, /if \(confirm\('Show this profile\\'s 18\+ and unclassified files\?[^)]*\)\) \{ setProfileAdult\(p\.id\); render\(false\); \}/);
  // The Metadata page's 18+ view is opened only by a confirmed audience
  // pick and closed on leaving the page (3.1 P7).
  assert.match(text, /let metadataAdult = false;/);
  assert.match(text, /if \(metadataAdult && route\(\)\.id !== 'metadata'\) setMetadataAdult\(false\);/);
  assert.match(text, /confirm\('Show 18\+ and unclassified items in Metadata & tags\? They are hidden again when you leave this page\.'\)/);
  // The classic page never asks for the 18+ view.
  assert.equal(fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').includes('audience=adult'), false);
});

test('hub media file URLs carry the H98 cache generation', () => {
  const text = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  assert.match(text, /const fileUrl = \(id, v, download\) => adultParam\(`\/api\/hub\/media\/\$\{encodeURIComponent\(id\)\}\/file\?v=\$\{v\}&gen=2/);
});

test('a reduced job is drawn as hidden, not as a link still resolving (H97)', () => {
  const hub = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  assert.match(hub, /j\.audienceHidden \? '18\+ or unclassified item'/);
  const classic = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.match(classic, /j\.audienceHidden \? '18\+ or unclassified item'/);
});

test('every thumbnail URL the hub and the classic page build carries v=2 (H34)', () => {
  const hub = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  assert.match(hub, /adultParam\('\/api\/thumb\?url=' \+ encodeURIComponent\(s\) \+ '&v=2'\)/);
  assert.match(hub, /adultParam\(`\$\{s\}&v=2`\)/);
  assert.equal(/thumb\?id=local-/.test(hub), false, 'the hub never builds a legacy frame URL');
  const classic = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.match(classic, /'\/api\/thumb\?url=' \+ encodeURIComponent\(s\) \+ '&v=2'/);
});

test('the hub reloads and redraws its tile pages when a classification changes (H99, B6)', () => {
  const hub = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  const block = /if \(d\.type === 'audience'\) \{\n([\s\S]*?)\n\s+return;\n\s+\}/.exec(hub);
  assert.ok(block, 'the audience event handler');
  const body = block[1];
  // Old pictures go first, then the lists, then a redraw from fresh lists.
  const order = ['audienceGen++', 'dropHubPictures()', 'state.history = null', 'state.media = null', 'state.mediaAdult = null', 'render(false)', "load(['summary', 'history', 'media', 'counters'])"];
  let at = -1;
  for (const step of order) {
    const i = body.indexOf(step, at + 1);
    assert.ok(i > at, `${step} in order`);
    at = i;
  }
  assert.match(hub, /const AUDIENCE_PAGES = \['', 'queue', 'media', 'profiles', 'library'\];/);
  // A list fetched under an older generation is never stored.
  assert.match(hub, /\.then\(\(apply\) => \{ if \(apply && gen === audienceGen\) apply\(\); \}\)/);
});

test('the classic page downloads a hidden job only in the tab that started it (B5)', () => {
  const classic = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.match(classic, /j\.deliverable && !delivered\.has\(j\.id\) && \(dkey \|\| !j\.audienceHidden\)/);
  assert.match(classic, /'\/file' \+ \(dkey \? '\?key=' \+ encodeURIComponent\(dkey\) : ''\)/);
  // Every place that starts a device job keeps its key.
  const starts = classic.split("fetchJson('/api/jobs/start?").length - 1;
  const kept = classic.split('rememberDeliverKey(d);').length - 1;
  assert.equal(starts, 3);
  assert.equal(kept, 2, 'the two device-capable starts keep the key; the audio batch is device=0');
});

test('a Library item that is not general opens the media viewer under its 18+ filter', () => {
  const hub = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  assert.match(hub, /if \(it\.audience !== 'general'\) q\.set\('aud', it\.audience === 'adult' \? 'adult' : 'unknown'\);/);
  assert.match(hub, /href: it\.historyId \? playHref\(it\) : null,/);
  assert.equal(/#\/media\?open=\$\{encodeURIComponent\(it\.historyId\)\}/.test(hub), false, 'no Library link opens the viewer without its audience');
});

test('duplicate previews ask as an 18+ view when the bytes are adult', () => {
  const dupes = fs.readFileSync(path.join(PUBLIC, 'hub', 'dupes', 'dupes.js'), 'utf8');
  // The trash preview: the entry's derived audience decides.
  assert.match(dupes, /src: `\$\{BASE\}\/trash\/\$\{t\.id\}\/file\$\{t\.audience === 'adult' \? '\?adult=1' : ''\}`/);
  // The compare preview and the thumbnails: an adult group asks as adult
  // for every copy, since the gate is on the bytes, not the one copy.
  assert.match(dupes, /const src = `\/api\/hub\/dupes\/file\/\$\{m\.id\}\$\{g\.adult \|\| m\.audience === 'adult' \? '\?adult=1' : ''\}`;/);
  assert.match(dupes, /src: `\$\{BASE\}\/thumb\/\$\{m\.id\}\$\{m\.audience === 'adult' \|\| groupAdult \? '\?adult=1' : ''\}`/);
  // The legacy duplicates page shows every group and labels its previews
  // the same way.
  const hub = fs.readFileSync(path.join(PUBLIC, 'hub', 'hub.js'), 'utf8');
  assert.match(hub, /const src = `\/api\/hub\/dupes\/file\/\$\{m\.id\}\$\{groupAdult \|\| m\.audience === 'adult' \|\| m\.adultFolder \|\| m\.mixedFolder \? '\?adult=1' : ''\}`;/);
});
