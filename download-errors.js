'use strict';
// Pure helpers for two download-failure shapes that used to kill jobs
// outright: a thumbnail yt-dlp cannot embed, and raw yt-dlp error
// text that means nothing in the web UI. No I/O, no requires, no state;
// server.js wires these into the yt-dlp runners and the failure paths. The
// raw error always stays in the server log — only the message shown to the
// user is translated, and classification (retry-errors.js) still reads the
// raw text.

// Some sites hand out thumbnail URLs whose last path segment ends in a
// version stamp ("1280x720.c.jpg.v1637776920"). yt-dlp reads that stamp as
// the file extension, refuses it as unsafe and aborts the whole download;
// a thumbnail it cannot decode fails the same job in postprocessing
// ("Decoder (codec none) not found"). The video itself is fine in both
// cases, so the download is worth one more attempt with thumbnail handling
// switched off.
function isThumbnailFailure(error) {
  return /extracted extension .* is unusual|Decoder \(codec none\) not found/i.test(
    String((error && error.message) || error || '')
  );
}

const THUMBNAIL_FLAGS = new Set([
  '--embed-thumbnail',
  '--write-thumbnail',
  '--write-all-thumbnails',
]);

// The same opts with every thumbnail switch off: embedThumb cleared, any
// thumbnail flag the user passed through extraArgs stripped, and the
// explicit --no- forms appended so a yt-dlp config file cannot turn
// embedding back on. The caller's opts object is left untouched.
function withoutThumbnail(opts) {
  const extraArgs = (opts && Array.isArray(opts.extraArgs) ? opts.extraArgs : []).filter(
    (arg) => !THUMBNAIL_FLAGS.has(String(arg).split('=')[0])
  );
  return {
    ...(opts || {}),
    embedThumb: false,
    extraArgs: [...extraArgs, '--no-embed-thumbnail', '--no-write-thumbnail'],
  };
}

// Run `run(opts)`; on a thumbnail failure, run it once more without
// thumbnail handling. Any other failure, and a failure of the fallback
// itself, surfaces the original error so the job reports what actually
// went wrong first.
//
// `onEvent`, if given, is told when the fallback fires and how it ended, so
// the caller can log it: { stage: 'retry', error } before the second run,
// then { stage: 'ok', error } or { stage: 'failed', error, retryError }.
// It stays a callback so this module keeps doing no I/O; a throwing
// callback is ignored and never changes the download's outcome.
async function withThumbnailFallback(opts, run, onEvent) {
  const tell = (event) => {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent(event);
    } catch {
      /* logging must not affect the download */
    }
  };
  try {
    return await run(opts);
  } catch (e) {
    if (!isThumbnailFailure(e)) throw e;
    tell({ stage: 'retry', error: e });
    let out;
    try {
      out = await run(withoutThumbnail(opts));
    } catch (retryError) {
      tell({ stage: 'failed', error: e, retryError });
      throw e;
    }
    tell({ stage: 'ok', error: e });
    return out;
  }
}

// Plain-language versions of the two yt-dlp failures a user can act on.
// Anything else passes through unchanged. `url` names the host for an
// unsupported site; without a readable one the sentence just leaves it out.
function friendlyDownloadError(message, url) {
  const text = String(message || '');
  if (/\[TikTok\][^\n]*No video formats found/i.test(text) || (/No video formats found/i.test(text) && /tiktok/i.test(String(url || '')))) {
    return 'TikTok returned no downloadable formats for this link. It may need a logged-in TikTok session (add or refresh the TikTok cookie file under More → Cookies), or it may be a photo post with no video to download.';
  }
  if (/Unsupported URL/i.test(text)) {
    let host = '';
    try {
      host = new URL(String(url || '')).hostname.replace(/^www\./, '');
    } catch {
      // The raw message carries the URL yt-dlp refused; recover the host
      // from there when the caller did not hand one over.
      const m = text.match(/Unsupported URL:\s*https?:\/\/([^/\s]+)/i);
      if (m) host = m[1].replace(/^www\./, '');
    }
    return `${host ? `${host} is` : 'This site is'} not supported by Grabbit's downloader yet, so this link cannot be downloaded.`;
  }
  return text;
}

module.exports = { isThumbnailFailure, withoutThumbnail, withThumbnailFallback, friendlyDownloadError };
