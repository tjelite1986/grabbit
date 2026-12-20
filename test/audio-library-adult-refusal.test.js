'use strict';
// 18+ sources never reach the music (Navidrome) or audiobook libraries.
// Regression: an adult site's mirror domain was not recognised as adult, and
// no audio-library dest refused adult sources at all.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const audience = require('../audience');
const { boot, filesUnder } = require('./helpers/guard-server');

test('xhamster mirror domains count as adult sites; look-alikes do not', () => {
  for (const u of [
    'https://xhamster2.com/videos/x-xhucFDF',
    'https://xhamster19.com/videos/x',
    'https://www.xhamster.desi/videos/x',
    'https://m.xhamster3.com/videos/x',
    'https://xhamster.com/videos/x',
    'https://xhamster2.com./videos/x',
    'https://www.pornhub.com./view_video.php',
  ]) assert.equal(audience.isAdultSite(u), true, u);
  for (const u of ['https://www.youtube.com/watch?v=xhamster2', 'https://notxhamster.com/', 'https://xhamsterfan.example.org/'])
    assert.equal(audience.isAdultSite(u), false, u);
});

test('every audio-library dest refuses an adult URL at the door (422, no job)', async (t) => {
  const s = await boot(t, { media: true });
  for (const dest of ['navidrome', 'audiobooks', 'stories', 'audio']) {
    for (const url of ['https://xhamster2.com/videos/x-1', 'https://www.pornhub.com/view_video.php?viewkey=1']) {
      const { started } = await s.runJob({ url, dest });
      assert.equal(started.status, 422, `${dest} ${url}: ${JSON.stringify(started.body)}`);
      assert.match(started.body.error, /18\+ sources cannot be saved/);
    }
  }
  const jobs = (await s.call('/api/jobs?audience=adult')).body.jobs;
  assert.equal(jobs.length, 0, JSON.stringify(jobs));
});

test('a source that resolves to an adult site is refused at run time and writes no file', async (t) => {
  const s = await boot(t, { media: true });
  // The URL itself looks harmless; the extractor reports the adult site.
  const url = s.fakeUrl('video', 'xhamster', 'Someone', 'nav1');
  const { started, job } = await s.runJob({ url, dest: 'navidrome' });
  assert.equal(started.status, 200);
  assert.equal(job.status, 'error', JSON.stringify(job) + s.logs());
  assert.match(String(job.error || job.message), /18\+ sources cannot be saved to the music library/);
  assert.deepEqual(filesUnder(s.downloads).filter((f) => /\.(opus|m4a|mp3)$/.test(f)), []);
  // Not parked for a later attempt: the file is only written when something is queued.
  const queue = fs.existsSync(path.join(s.dataDir, 'retry-queue.json')) ? s.readJson('retry-queue.json') : [];
  assert.equal(queue.length, 0, JSON.stringify(queue));
});

test('an item classified 18+ by other means (site age flag) is refused at run time', async (t) => {
  const s = await boot(t, { media: true });
  // youtube is not an adult site; ?adult=1 is the site's own 18+ flag.
  const url = s.fakeUrl('video', 'youtube', 'Someone', 'nav3', '?adult=1');
  const { job } = await s.runJob({ url, dest: 'navidrome' });
  assert.equal(job.status, 'error', JSON.stringify(job) + s.logs());
  assert.match(String(job.error || ''), /18\+ sources cannot be saved to the music library/);
});

test('a link that redirects to an adult page is refused at run time', async (t) => {
  const s = await boot(t, { media: true });
  // Neither the pasted URL nor the extractor name is adult; the landing page is.
  const url = s.fakeUrl('video', 'generic', 'Someone', 'nav4', `?resolved=${encodeURIComponent('https://xhamster2.com/videos/x-1')}`);
  const { job } = await s.runJob({ url, dest: 'navidrome' });
  assert.equal(job.status, 'error', JSON.stringify(job) + s.logs());
  assert.match(String(job.error || ''), /18\+ sources cannot be saved to the music library/);
});

test('an unreadable profile store fails closed for the audio libraries', async (t) => {
  const seed = (dataDir) => fs.writeFileSync(path.join(dataDir, 'profiles.json'), JSON.stringify({ not: 'a profile store' }));
  const s = await boot(t, { media: true, seed });
  const url = s.fakeUrl('video', 'youtube', 'Band', 'nav5');
  const { started, job } = await s.runJob({ url, dest: 'navidrome' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(job.status, 'error', JSON.stringify(job) + s.logs());
  assert.match(String(job.error || ''), /could not be checked, so nothing is saved to the music library/);
});

test('an unavailable item store fails closed for the audio libraries', async (t) => {
  // A directory where the SQLite file should be: the store cannot open.
  const seed = (dataDir) => fs.mkdirSync(path.join(dataDir, 'items.db'));
  const s = await boot(t, { media: true, seed });
  const url = s.fakeUrl('video', 'youtube', 'Band', 'nav6');
  const { started, job } = await s.runJob({ url, dest: 'navidrome' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(job.status, 'error', JSON.stringify(job) + s.logs());
  assert.match(String(job.error || ''), /could not be checked, so nothing is saved to the music library/);
});

test('a general source is not refused (it reaches the audio step)', async (t) => {
  const s = await boot(t, { media: true });
  const url = s.fakeUrl('video', 'youtube', 'Band', 'nav2');
  const { started, job } = await s.runJob({ url, dest: 'navidrome' });
  assert.equal(started.status, 200);
  // The fake clip holds no audio stream, so extraction itself fails here; what
  // matters is that it got that far and was not stopped by the 18+ refusal.
  assert.doesNotMatch(String(job.error || ''), /18\+ sources/, JSON.stringify(job));
  assert.match(String(job.error || ''), /audio extract failed/, JSON.stringify(job));
});

test('a repeated dest param (an array) is not taken for a book library', async (t) => {
  // Object.hasOwn coerces its key: ['stories'] would pass as 'stories' while
  // the GDA target mapping (===) saw an unknown dest and chose server.downloads.
  const s = await boot(t, { media: true });
  const url = s.fakeUrl('video', 'youtube', 'Band', 'arr1');
  for (const q of ['dest[]=stories', 'dest=stories&dest=stories']) {
    const r = await s.call(`/api/jobs/start?${q}&channel=main&device=0&url=${encodeURIComponent(url)}`, { headers: s.headers });
    if (r.status !== 200) continue; // refused outright is fine too
    let job = null;
    for (let i = 0; i < 150 && !job; i++) {
      const { body } = await s.call('/api/jobs?audience=adult');
      const j = body.jobs.find((x) => x.id === r.body.jobId);
      if (j && ['done', 'error', 'failed', 'cancelled'].includes(j.status)) job = j;
      else await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(typeof job.dest, 'string', `${q}: ${JSON.stringify(job)}`);
    assert.notEqual(job.dest, 'stories', `${q}: ${JSON.stringify(job)}`);
  }
  assert.deepEqual(filesUnder(path.join(s.downloads, 'audio-stories')), []);
});
