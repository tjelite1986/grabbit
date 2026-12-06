'use strict';
// A profile page lists the files in the creator's library folders, not the
// newest history rows: the history keeps only HISTORY_MAX entries, so a
// creator with hundreds of files showed a handful. Each listed file opens in
// the media viewer by a folder id (`d-...`) and passes the same audience gate
// as a history entry.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const profiles = require('../profiles');

const SHARED = 'profile-gallery-test-password';
const NOW = 1_700_000_000_000;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// Jane Doe (general) has three posts in the general library: a clip filed
// under a doubled creator prefix with its poster, a photo, and a clip the app
// renamed to a uuid. Ada (18+) has one clip in the 18+ library.
const JANE_FILES = [
  'jane_doe_-_Jane Doe_-_clip one 111.web.mp4',
  'jane_doe_-_Jane Doe_-_clip one 111.jpg',
  'jane_doe_-_Jane Doe_-_clip one 111.md',
  'Jane Doe_-_photo two 222.jpg',
  '0aeeb0a3-86ef-495e-abd6-16ae8e0150e7.web.mp4',
];
const ADA_FILE = 'Ada_-_adult clip 333.mp4';
// The 18+ app's own library: one creator folder per profile, spelled the way
// the app saw the creator first (here lower case), with web copy, original
// and poster per clip.
const ADS_STEM = 'Beach_day_h_summer_f_Jane_Doe_id_9a8b_';
const ADS_FILES = [`${ADS_STEM}.web.mp4`, `${ADS_STEM}.src.mp4`, `${ADS_STEM}.jpg`];

async function boot(t, { extraProfiles = [], adsLibrary = false, adflixLibrary = false, unsortedFiles = false, ffmpeg = null, frames = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-pf-gallery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  const tik = path.join(root, 'tik');
  const ads = path.join(root, 'ads');
  fs.mkdirSync(data, { recursive: true });
  const janeDir = path.join(tik, 'main', 'Jane_Doe');
  const adaDir = path.join(ads, '18plus', 'Ada');
  fs.mkdirSync(janeDir, { recursive: true });
  fs.mkdirSync(adaDir, { recursive: true });
  for (const n of JANE_FILES) fs.writeFileSync(path.join(janeDir, n), `bytes of ${n}`);
  fs.writeFileSync(path.join(adaDir, ADA_FILE), `bytes of ${ADA_FILE}`);
  const adsLib = path.join(root, 'adslib');
  if (adsLibrary) {
    for (const folder of ['jane_doe', '_unsorted']) {
      fs.mkdirSync(path.join(adsLib, folder), { recursive: true });
      for (const n of ADS_FILES) fs.writeFileSync(path.join(adsLib, folder, n), `bytes of ${folder}/${n}`);
    }
  }
  // The Adflix film library: `<section>/<studio>/...`, a loose film and a film
  // in a folder of its own, under the 18+ profile Ada's name and a stranger's.
  const flix = path.join(root, 'adflix');
  if (adflixLibrary) {
    const ada = path.join(flix, 'adults', 'Ada');
    fs.mkdirSync(path.join(ada, 'Ada - 2024-01-02 - Film Two'), { recursive: true });
    fs.writeFileSync(path.join(ada, 'Ada - 2024-01-01 - Film One.mp4'), 'bytes of film one');
    fs.writeFileSync(path.join(ada, 'Ada - 2024-01-02 - Film Two', 'Ada - 2024-01-02 - Film Two.mp4'), 'bytes of film two');
    fs.mkdirSync(path.join(flix, 'adults', 'Other Studio'), { recursive: true });
    fs.writeFileSync(path.join(flix, 'adults', 'Other Studio', 'Other.mp4'), 'bytes of other');
  }
  // The unsorted 18+ downloads: one flat folder, creator before `_-_`.
  const unsorted = path.join(root, 'downloads', 'adults', 'sortera');
  if (unsortedFiles) {
    fs.mkdirSync(unsorted, { recursive: true });
    fs.writeFileSync(path.join(unsorted, 'ada_-_Loose clip.mp4'), 'bytes of loose clip');
    fs.writeFileSync(path.join(unsorted, 'Someone_-_Other clip.mp4'), 'bytes of other clip');
    fs.writeFileSync(path.join(unsorted, 'no creator here.mp4'), 'bytes of nameless');
    if (ffmpeg) {
      execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=5:duration=3', '-pix_fmt', 'yuv420p', path.join(unsorted, 'ada_-_Real clip.mp4')]);
    }
  }
  if (frames) frames(path.join(data, 'disk-frames'));
  let store = profiles.emptyStore();
  for (const p of [{ name: 'Jane Doe', audience: 'general' }, { name: 'Ada', audience: 'adult' }, ...extraProfiles]) {
    store = profiles.create(store, p, NOW).store;
    // Each profile holds its own name as the alias its folder is named after.
    store.profiles[store.profiles.length - 1].aliases.push({ name: p.name, addedAt: NOW });
  }
  fs.writeFileSync(path.join(data, 'profiles.json'), JSON.stringify(store));
  // No history at all: everything below comes from the folders.
  fs.writeFileSync(path.join(data, 'history.json'), '[]');
  fs.writeFileSync(path.join(data, 'downloaded.json'), JSON.stringify({
    'facebook.com/reel/111': { filename: 'Jane Doe_-_clip one 111.mp4', at: NOW },
    'facebook.com/photo/222': { filename: 'Jane Doe_-_photo two 222.jpg', at: NOW },
    'tiktok.com/@ada/video/333': { filename: ADA_FILE, at: NOW, channel: '18plus' },
  }));
  const port = await freePort();
  const proc = spawn(process.execPath, ['-r', path.join(__dirname, 'fixtures', 'loopback-listen.js'), 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      PATH: process.env.PATH, TMPDIR: os.tmpdir(), PORT: String(port), DATA_DIR: data, DOWNLOAD_DIR: path.join(root, 'downloads'),
      GRABBIT_PASSWORD: SHARED, STATE_BACKUP_DAYS: '0', YTDLP_BIN: '/bin/false', GALLERY_DL_BIN: '/bin/false',
      FFMPEG_BIN: ffmpeg || '/bin/false', FFPROBE_BIN: '/bin/false', DUPES_SCAN: 'off', TIKSHORTIS_ROOT: tik, ELITE_ROOT: ads,
      ...(adsLibrary ? { ADSHORTIS_LIBRARY_DIR: adsLib } : {}),
      ...(adflixLibrary ? { ADFLIX_LIBRARY: flix } : {}),
      DISK_FRAME_PRUNE_DELAY_MS: '200',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => (logs += d));
  proc.stderr.on('data', (d) => (logs += d));
  t.after(() => proc.kill());
  for (let i = 0; i < 100 && !logs.includes('grabbit listening'); i++) await new Promise((r) => setTimeout(r, 100));
  if (!logs.includes('grabbit listening')) throw new Error(`server did not start:\n${logs}`);
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: `password=${encodeURIComponent(SHARED)}`,
    redirect: 'manual',
  });
  const cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).find((v) => v.startsWith('grabbit_auth='));
  const get = (p) => fetch(`${base}${p}`, { headers: { Cookie: cookie, Accept: 'application/json' } });
  const json = async (p) => {
    const r = await get(p);
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { get, json };
}

const diskId = (channel, alias, filename) => `d-${Buffer.from(JSON.stringify([channel, alias, filename])).toString('base64url')}`;

test('a profile lists every post in its folders, with no history behind them', async (t) => {
  const s = await boot(t);
  const r = await s.json('/api/hub/profiles/1/media');
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 3);
  assert.equal(r.body.hidden, 0);
  const byName = Object.fromEntries(r.body.items.map((it) => [it.filename, it]));
  const clip = byName['jane_doe_-_Jane Doe_-_clip one 111.web.mp4'];
  assert.ok(clip, 'the clip under a doubled prefix is listed');
  assert.equal(clip.kind, 'video');
  assert.equal(clip.title, 'clip one 111');
  assert.equal(clip.creator, 'Jane Doe');
  assert.equal(clip.profileId, 1);
  assert.match(clip.thumbnail, /^\/api\/hub\/media\/d-[A-Za-z0-9_-]+\/file\?v=poster&gen=2$/);
  assert.equal(byName['Jane Doe_-_photo two 222.jpg'].kind, 'image');
  assert.equal(byName['0aeeb0a3-86ef-495e-abd6-16ae8e0150e7.web.mp4'].thumbnail, null);
});

test('a listed file opens in the viewer and serves its web copy and poster', async (t) => {
  const s = await boot(t);
  const list = (await s.json('/api/hub/profiles/1/media')).body.items;
  const clip = list.find((it) => it.kind === 'video' && it.title === 'clip one 111');
  const d = await s.json(`/api/hub/media/${clip.id}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.item.available, true);
  assert.equal(d.body.item.poster, true);
  const web = await s.get(`/api/hub/media/${clip.id}/file?v=web&gen=2`);
  assert.equal(web.status, 200);
  assert.equal(await web.text(), 'bytes of jane_doe_-_Jane Doe_-_clip one 111.web.mp4');
  const poster = await s.get(clip.thumbnail);
  assert.equal(poster.status, 200);
  assert.equal(await poster.text(), 'bytes of jane_doe_-_Jane Doe_-_clip one 111.jpg');
});

test('an 18+ profile shows nothing in the general view and its files answer 404', async (t) => {
  const s = await boot(t);
  const plain = await s.json('/api/hub/profiles/2/media');
  assert.equal(plain.status, 200);
  assert.deepEqual(plain.body.items, []);
  assert.equal(plain.body.hidden, 1);
  const id = diskId('18plus', 'Ada', ADA_FILE);
  assert.equal((await s.json(`/api/hub/media/${id}`)).status, 404);
  const f = await s.get(`/api/hub/media/${id}/file?v=original`);
  assert.equal(f.status, 404);
  assert.equal((await f.text()).includes('bytes of'), false);
  const adult = await s.json('/api/hub/profiles/2/media?audience=adult');
  assert.deepEqual(adult.body.items.map((it) => it.id), [id]);
  assert.equal(adult.body.items[0].audience, 'adult');
  const f2 = await s.get(`/api/hub/media/${id}/file?v=original&audience=adult`);
  assert.equal(f2.status, 200);
});

test('an 18+ file named under a general alias is still 18+', async (t) => {
  const s = await boot(t);
  // The 18+ library makes a file 18+ whatever profile the id names.
  const id = diskId('18plus', 'Jane Doe', ADA_FILE);
  assert.equal((await s.get(`/api/hub/media/${id}/file?v=original`)).status, 404);
});

test('a forged folder id is refused', async (t) => {
  const s = await boot(t);
  const bad = [
    diskId('main', 'Jane Doe', '../Jane_Doe/Jane Doe_-_photo two 222.jpg'),
    diskId('platform', 'Jane Doe', 'Jane Doe_-_photo two 222.jpg'),
    diskId('main', '', 'Jane Doe_-_photo two 222.jpg'),
    diskId('main', '../..', 'passwd'),
    'd-notbase64json',
  ];
  for (const id of bad) {
    assert.equal((await s.get(`/api/hub/media/${encodeURIComponent(id)}/file?v=original`)).status, 404, id);
  }
  // The same file by a well-formed id is served.
  assert.equal((await s.get(`/api/hub/media/${diskId('main', 'Jane Doe', 'Jane Doe_-_photo two 222.jpg')}/file?v=original`)).status, 200);
});

test('in a folder two profiles map to, only files named after this profile count', async (t) => {
  // "Jane_Doe" files under the same folder slug as "Jane Doe".
  const s = await boot(t, { extraProfiles: [{ name: 'Jane_Doe', audience: 'general' }] });
  const r = await s.json('/api/hub/profiles/1/media');
  assert.deepEqual(r.body.items.map((it) => it.filename).sort(), [
    'Jane Doe_-_photo two 222.jpg',
    'jane_doe_-_Jane Doe_-_clip one 111.web.mp4',
  ]);
});

test('an unknown profile answers 404', async (t) => {
  const s = await boot(t);
  assert.equal((await s.json('/api/hub/profiles/999/media')).status, 404);
});

test('the Adshortis library adds a profile\'s 18+ clips, shown only in the 18+ view', async (t) => {
  const s = await boot(t, { adsLibrary: true });
  // General view: the folder files as before, the Adshortis clip only counted.
  const plain = await s.json('/api/hub/profiles/1/media');
  assert.equal(plain.body.items.length, 3);
  assert.equal(plain.body.items.some((it) => it.channel === 'adshortis'), false);
  assert.equal(plain.body.hidden, 1);
  const id = diskId('adshortis', 'jane_doe', `${ADS_STEM}.web.mp4`);
  for (const v of ['original', 'web', 'poster']) {
    const f = await s.get(`/api/hub/media/${id}/file?v=${v}&gen=2`);
    assert.equal(f.status, 404, v);
    assert.equal((await f.text()).includes('bytes of'), false);
  }
  assert.equal((await s.json(`/api/hub/media/${id}`)).status, 404);
  // 18+ view: one tile per clip (not the .src original), 18+, with its poster.
  const adult = await s.json('/api/hub/profiles/1/media?audience=adult');
  const ads = adult.body.items.filter((it) => it.channel === 'adshortis');
  assert.deepEqual(ads.map((it) => it.id), [id]);
  assert.equal(ads[0].audience, 'adult');
  assert.equal(ads[0].kind, 'video');
  assert.equal(ads[0].title, 'Beach day');
  assert.equal(ads[0].creator, 'jane_doe');
  assert.equal(ads[0].place, 'Adshortis library (18+)');
  assert.equal(adult.body.items.length, 4);
  const poster = await s.get(`${ads[0].thumbnail}&audience=adult`);
  assert.equal(poster.status, 200);
  assert.equal(await poster.text(), `bytes of jane_doe/${ADS_STEM}.jpg`);
  const web = await s.get(`/api/hub/media/${id}/file?v=web&gen=2&audience=adult`);
  assert.equal(await web.text(), `bytes of jane_doe/${ADS_STEM}.web.mp4`);
  const d = await s.json(`/api/hub/media/${id}?audience=adult`);
  assert.equal(d.status, 200);
  assert.equal(d.body.item.audience, 'adult');
});

test('an Adshortis folder claimed by a general and an 18+ profile of the same name is listed on both', async (t) => {
  const s = await boot(t, { adsLibrary: true, extraProfiles: [{ name: 'Jane Doe', audience: 'adult' }] });
  const id = diskId('adshortis', 'jane_doe', `${ADS_STEM}.web.mp4`);
  for (const pid of [1, 3]) {
    const r = await s.json(`/api/hub/profiles/${pid}/media?audience=adult`);
    assert.deepEqual(r.body.items.filter((it) => it.channel === 'adshortis').map((it) => it.id), [id], `profile ${pid}`);
    const plain = await s.json(`/api/hub/profiles/${pid}/media`);
    assert.equal(plain.body.items.some((it) => it.channel === 'adshortis'), false, `profile ${pid} general view`);
  }
});

test('an Adshortis folder two differently named profiles would claim is left out of both', async (t) => {
  const s = await boot(t, { adsLibrary: true, extraProfiles: [{ name: 'Jane_Doe', audience: 'adult' }] });
  for (const pid of [1, 3]) {
    const r = await s.json(`/api/hub/profiles/${pid}/media?audience=adult`);
    assert.equal(r.body.items.some((it) => it.channel === 'adshortis'), false, `profile ${pid}`);
  }
});

test('a forged Adshortis id is refused, and none is served without the library', async (t) => {
  const s = await boot(t, { adsLibrary: true });
  const bad = [
    diskId('adshortis', '..', `${ADS_STEM}.web.mp4`),
    diskId('adshortis', '_unsorted', `${ADS_STEM}.web.mp4`),
    diskId('adshortis', '.hidden', `${ADS_STEM}.web.mp4`),
    diskId('adshortis', 'jane_doe', `${ADS_STEM}.jpg`),
    diskId('adshortis', 'jane_doe', `../jane_doe/${ADS_STEM}.web.mp4`),
  ];
  for (const id of bad) {
    assert.equal((await s.get(`/api/hub/media/${encodeURIComponent(id)}/file?v=original&audience=adult`)).status, 404, id);
  }
  const off = await boot(t);
  const id = diskId('adshortis', 'jane_doe', `${ADS_STEM}.web.mp4`);
  assert.equal((await off.get(`/api/hub/media/${id}/file?v=original&audience=adult`)).status, 404);
});

test('the Adflix library adds the films of a studio named like the profile, in the 18+ view only', async (t) => {
  const s = await boot(t, { adflixLibrary: true });
  const plain = await s.json('/api/hub/profiles/2/media');
  assert.equal(plain.body.items.some((it) => it.channel === 'adflix'), false);
  const adult = await s.json('/api/hub/profiles/2/media?audience=adult');
  const films = adult.body.items.filter((it) => it.channel === 'adflix');
  assert.equal(films.length, 2);
  assert.ok(films.every((it) => it.audience === 'adult' && it.kind === 'video' && it.creator === 'Ada' && it.place === 'Adflix library (18+)'));
  const two = films.find((it) => it.filename === 'Ada - 2024-01-02 - Film Two.mp4');
  assert.ok(two, 'the film in a folder of its own is listed');
  assert.equal(two.id, diskId('adflix', 'Ada', 'adults/Ada/Ada - 2024-01-02 - Film Two/Ada - 2024-01-02 - Film Two.mp4'));
  // The general view never gets the bytes; the 18+ view plays the film.
  assert.equal((await s.get(`/api/hub/media/${two.id}/file?v=original&gen=2`)).status, 404);
  const f = await s.get(`/api/hub/media/${two.id}/file?v=original&gen=2&audience=adult`);
  assert.equal(f.status, 200);
  assert.equal(await f.text(), 'bytes of film two');
  // The general profile gets nothing from another studio.
  const jane = await s.json('/api/hub/profiles/1/media?audience=adult');
  assert.equal(jane.body.items.some((it) => it.channel === 'adflix'), false);
});

test('a forged Adflix id is refused', async (t) => {
  const s = await boot(t, { adflixLibrary: true });
  const bad = [
    diskId('adflix', 'Other Studio', 'adults/Ada/Ada - 2024-01-01 - Film One.mp4'),
    diskId('adflix', 'Ada', 'adults/Ada/../Other Studio/Other.mp4'),
    diskId('adflix', 'Ada', 'adults/Ada/missing.mp4'),
    diskId('adflix', 'Ada', '/etc/passwd'),
  ];
  for (const id of bad) {
    assert.equal((await s.get(`/api/hub/media/${encodeURIComponent(id)}/file?v=original&audience=adult`)).status, 404, id);
  }
});

test('the unsorted 18+ folder adds the files named after the profile, in the 18+ view only', async (t) => {
  const s = await boot(t, { unsortedFiles: true });
  const plain = await s.json('/api/hub/profiles/2/media');
  assert.equal(plain.body.items.some((it) => it.channel === 'unsorted'), false);
  const adult = await s.json('/api/hub/profiles/2/media?audience=adult');
  const loose = adult.body.items.filter((it) => it.channel === 'unsorted');
  assert.deepEqual(loose.map((it) => it.filename), ['ada_-_Loose clip.mp4']);
  assert.equal(loose[0].title, 'Loose clip');
  assert.equal(loose[0].audience, 'adult');
  assert.equal((await s.get(`/api/hub/media/${loose[0].id}/file?v=original&gen=2`)).status, 404);
  const f = await s.get(`/api/hub/media/${loose[0].id}/file?v=original&gen=2&audience=adult`);
  assert.equal(await f.text(), 'bytes of loose clip');
  // Forged: a creator the name does not start with, a path, a missing file.
  for (const id of [
    diskId('unsorted', 'Someone', 'ada_-_Loose clip.mp4'),
    diskId('unsorted', 'ada', '../sortera/ada_-_Loose clip.mp4'),
    diskId('unsorted', 'ada', 'ada_-_missing.mp4'),
  ]) {
    assert.equal((await s.get(`/api/hub/media/${encodeURIComponent(id)}/file?v=original&audience=adult`)).status, 404, id);
  }
});

const FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0 ? 'ffmpeg' : null;
test('an unsorted video with no poster gets a frame of its own as its picture', { skip: !FFMPEG && 'ffmpeg not installed' }, async (t) => {
  const s = await boot(t, { unsortedFiles: true, ffmpeg: FFMPEG });
  const adult = await s.json('/api/hub/profiles/2/media?audience=adult');
  const real = adult.body.items.find((it) => it.filename === 'ada_-_Real clip.mp4');
  assert.ok(real && real.thumbnail, 'the tile names a picture');
  // Never to the general view.
  assert.equal((await s.get(real.thumbnail)).status, 404);
  for (let i = 0; i < 2; i++) {
    const r = await s.get(`${real.thumbnail}&audience=adult`);
    assert.equal(r.status, 200, `try ${i}`);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xff, 0xd8, 0xff], 'a JPEG');
  }
  // A file that is no video makes no picture.
  const fake = adult.body.items.find((it) => it.filename === 'ada_-_Loose clip.mp4');
  assert.equal((await s.get(`${fake.thumbnail}&audience=adult`)).status, 404);
});

test('frames nobody asked for in 30 days and stale temp files are cleaned up at boot', async (t) => {
  const dir = { path: null };
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  const hours = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const name = (c) => c.repeat(40);
  await boot(t, {
    frames: (d) => {
      dir.path = d;
      fs.mkdirSync(d, { recursive: true });
      const put = (n, when) => {
        fs.writeFileSync(path.join(d, n), 'x');
        if (when) fs.utimesSync(path.join(d, n), when, when);
      };
      put(`${name('a')}.jpg`, old);
      put(`${name('b')}.jpg`, null);
      put(`${name('c')}.jpg.1.x.part`, hours);
      put(`${name('d')}.jpg.1.y.part`, null);
      put('keep-me.txt', old);
    },
  });
  for (let i = 0; i < 30 && fs.existsSync(path.join(dir.path, `${name('a')}.jpg`)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(fs.readdirSync(dir.path).sort(), [`${name('b')}.jpg`, `${name('d')}.jpg.1.y.part`, 'keep-me.txt']);
});
