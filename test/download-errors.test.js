'use strict';
// The thumbnail fallback and the plain-language failure messages. The
// wrapper is exercised with a stand-in runner that fails the way yt-dlp
// does, so no real yt-dlp and no network are involved.
const test = require('node:test');
const assert = require('node:assert');
const {
  isThumbnailFailure,
  withoutThumbnail,
  withThumbnailFallback,
  friendlyDownloadError,
} = require('../download-errors');

const UNUSUAL =
  "ERROR: The extracted extension ('v1637776920') is unusual and will be skipped for safety reasons.";
const DECODER = 'ERROR: Postprocessing: Decoder (codec none) not found for input stream #0:0';

test('isThumbnailFailure recognises the two thumbnail shapes only', () => {
  assert.strictEqual(isThumbnailFailure(new Error(UNUSUAL)), true);
  assert.strictEqual(isThumbnailFailure(DECODER), true);
  assert.strictEqual(isThumbnailFailure(new Error('ERROR: Unsupported URL: https://example.com/x')), false);
  assert.strictEqual(isThumbnailFailure(new Error('HTTP Error 403: Forbidden')), false);
  assert.strictEqual(isThumbnailFailure(null), false);
  assert.strictEqual(isThumbnailFailure(undefined), false);
});

test('withoutThumbnail strips thumbnail flags and forces the --no- forms', () => {
  const opts = {
    embedThumb: true,
    quality: 720,
    extraArgs: ['--embed-thumbnail', '--write-thumbnail', '--write-all-thumbnails', '--sub-langs', 'en'],
  };
  const out = withoutThumbnail(opts);
  assert.strictEqual(out.embedThumb, false);
  assert.strictEqual(out.quality, 720);
  assert.deepStrictEqual(out.extraArgs, [
    '--sub-langs', 'en', '--no-embed-thumbnail', '--no-write-thumbnail',
  ]);
  // The caller's opts are not mutated.
  assert.strictEqual(opts.embedThumb, true);
  assert.strictEqual(opts.extraArgs.length, 5);
  // No extraArgs at all still gains the explicit --no- forms.
  assert.deepStrictEqual(withoutThumbnail({}).extraArgs, [
    '--no-embed-thumbnail', '--no-write-thumbnail',
  ]);
  assert.deepStrictEqual(withoutThumbnail(undefined).extraArgs, [
    '--no-embed-thumbnail', '--no-write-thumbnail',
  ]);
});

test('withThumbnailFallback retries once without thumbnails and succeeds', async () => {
  const seen = [];
  const run = async (opts) => {
    seen.push(opts);
    if (seen.length === 1) throw new Error(UNUSUAL);
    return 'downloaded';
  };
  const out = await withThumbnailFallback(
    { embedThumb: true, extraArgs: ['--embed-thumbnail'] },
    run
  );
  assert.strictEqual(out, 'downloaded');
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[1].embedThumb, false);
  assert.deepStrictEqual(seen[1].extraArgs, ['--no-embed-thumbnail', '--no-write-thumbnail']);
});

test('withThumbnailFallback also covers the decoder postprocessing failure', async () => {
  let calls = 0;
  const out = await withThumbnailFallback({}, async () => {
    calls++;
    if (calls === 1) throw new Error(DECODER);
    return 'ok';
  });
  assert.strictEqual(out, 'ok');
  assert.strictEqual(calls, 2);
});

test('withThumbnailFallback does not retry other failures', async () => {
  let calls = 0;
  await assert.rejects(
    withThumbnailFallback({}, async () => {
      calls++;
      throw new Error('ERROR: Unsupported URL: https://example.com/x');
    }),
    /Unsupported URL/
  );
  assert.strictEqual(calls, 1);
});

test('a failing fallback surfaces the original error, once', async () => {
  let calls = 0;
  await assert.rejects(
    withThumbnailFallback({ embedThumb: true }, async () => {
      calls++;
      throw new Error(calls === 1 ? UNUSUAL : 'ERROR: HTTP Error 503');
    }),
    /extracted extension/
  );
  assert.strictEqual(calls, 2);
});

test('friendlyDownloadError translates the TikTok no-formats failure', () => {
  const raw =
    'ERROR: [TikTok] 7699333494933146893: No video formats found!; please report this issue on https://github.com/yt-dlp/yt-dlp/issues';
  const out = friendlyDownloadError(raw, 'https://www.tiktok.com/@someone/video/7699333494933146893');
  assert.match(out, /^TikTok returned no downloadable formats/);
  assert.match(out, /logged-in TikTok session/);
  assert.match(out, /photo post/);
  assert.doesNotMatch(out, /please report this issue/);
});

test('friendlyDownloadError names the unsupported host', () => {
  const out = friendlyDownloadError(
    'ERROR: Unsupported URL: https://www.example.com/watch/1',
    'https://www.example.com/watch/1'
  );
  assert.strictEqual(
    out,
    "example.com is not supported by Grabbit's downloader yet, so this link cannot be downloaded."
  );
  // Without a caller URL the host is recovered from the raw message.
  assert.match(
    friendlyDownloadError('ERROR: Unsupported URL: https://videos.example.org/x'),
    /^videos\.example\.org is not supported/
  );
  // And with neither, the sentence still reads.
  assert.match(friendlyDownloadError('ERROR: Unsupported URL'), /^This site is not supported/);
});

test('friendlyDownloadError passes other failures through unchanged', () => {
  assert.strictEqual(friendlyDownloadError('HTTP Error 403: Forbidden'), 'HTTP Error 403: Forbidden');
  assert.strictEqual(friendlyDownloadError(''), '');
  // A no-formats failure from another site is not relabelled as TikTok's.
  const other = 'ERROR: [SomeSite] 1: No video formats found!';
  assert.strictEqual(friendlyDownloadError(other, 'https://example.com/x'), other);
});

test('withThumbnailFallback reports retry then ok to the event callback', async () => {
  const events = [];
  let calls = 0;
  const out = await withThumbnailFallback(
    {},
    async () => {
      calls++;
      if (calls === 1) throw new Error(UNUSUAL);
      return 'ok';
    },
    (ev) => events.push(ev)
  );
  assert.strictEqual(out, 'ok');
  assert.deepStrictEqual(events.map((e) => e.stage), ['retry', 'ok']);
  assert.match(events[0].error.message, /extracted extension/);
});

test('withThumbnailFallback reports a failed retry with both errors', async () => {
  const events = [];
  let calls = 0;
  await assert.rejects(
    withThumbnailFallback(
      {},
      async () => {
        calls++;
        throw new Error(calls === 1 ? DECODER : 'ERROR: HTTP Error 503');
      },
      (ev) => events.push(ev)
    ),
    /Decoder/
  );
  assert.deepStrictEqual(events.map((e) => e.stage), ['retry', 'failed']);
  assert.match(events[1].retryError.message, /503/);
});

test('withThumbnailFallback stays silent when the fallback never fires', async () => {
  const events = [];
  assert.strictEqual(await withThumbnailFallback({}, async () => 'ok', (ev) => events.push(ev)), 'ok');
  await assert.rejects(
    withThumbnailFallback({}, async () => { throw new Error('ERROR: HTTP Error 404'); }, (ev) => events.push(ev)),
    /404/
  );
  assert.deepStrictEqual(events, []);
});

test('a throwing event callback does not change the outcome', async () => {
  let calls = 0;
  const out = await withThumbnailFallback(
    {},
    async () => {
      calls++;
      if (calls === 1) throw new Error(UNUSUAL);
      return 'ok';
    },
    () => { throw new Error('logger broke'); }
  );
  assert.strictEqual(out, 'ok');
  assert.strictEqual(calls, 2);
});
