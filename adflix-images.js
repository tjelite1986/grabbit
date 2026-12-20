'use strict';
// Remote performer/film pictures for Adflix, fetched server-side.
//
// A remote image is never hotlinked: the browser only ever talks to
// Grabbit. The server fetches through safeFetch (SSRF guard, redirect
// hops re-checked), verifies the bytes really are a jpeg/png/webp/gif
// by magic number -- a Content-Type header is a claim, not proof --
// caps the size, and caches the file in the data dir under the sha1
// of its URL. The library folder is never written to.
//
// Callers decide which URLs may be fetched at all (a listed film's
// .nfo thumb, a confirmed override's image, or a candidate a search
// just returned); this module only makes the fetch itself safe.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { safeFetch } = require('./url-guard');
const { writeFileAtomicSync } = require('./state-file');
const { readBodyCapped } = require('./bounded');

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15000;

// Magic bytes -> { ext, type }, or null. Enough of each format's
// signature to refuse an HTML error page wearing an image URL.
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', type: 'image/jpeg' };
  }
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', type: 'image/png' };
  }
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF'
    && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { ext: 'webp', type: 'image/webp' };
  }
  const gif = buf.subarray(0, 6).toString('latin1');
  if (gif === 'GIF87a' || gif === 'GIF89a') return { ext: 'gif', type: 'image/gif' };
  return null;
}

const cacheName = (url) =>
  crypto.createHash('sha1').update(String(url)).digest('hex');

function createImageCache(dir, {
  fetchImpl = safeFetch,
  maxBytes = MAX_BYTES,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  // The cached file for a URL, whichever extension it landed as.
  function cached(url) {
    const base = cacheName(url);
    for (const ext of ['jpg', 'png', 'webp', 'gif']) {
      const file = path.join(dir, `${base}.${ext}`);
      try {
        if (fs.statSync(file).size > 0) return file;
      } catch { /* not cached as this type */ }
    }
    return null;
  }
  // -> the cache file path, fetching first when needed. Throws with a
  // plain message (never the URL's credentials; URLs here carry none)
  // when the image cannot be had: the route answers 404 and the page
  // falls back to the initial disc.
  async function ensure(url) {
    const hit = cached(url);
    if (hit) return hit;
    const res = await fetchImpl(String(url), {
      headers: { Accept: 'image/jpeg,image/png,image/webp,image/gif' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`image fetch answered HTTP ${res.status}`);
    // Streamed under the cap (content-length is checked first as an early
    // reject): arrayBuffer() would buffer a chunked body of any size before
    // the size check ran.
    let buf;
    try {
      buf = await readBodyCapped(res, maxBytes);
    } catch (e) {
      if (e.code === 'BODY_TOO_LARGE') throw new Error('image is too large');
      throw e;
    }
    if (!buf.length) throw new Error('the fetched image is empty');
    const kind = sniffImage(buf);
    if (!kind) throw new Error('the fetched bytes are not an image');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${cacheName(url)}.${kind.ext}`);
    writeFileAtomicSync(file, buf);
    return file;
  }
  return { dir, cached, ensure };
}

module.exports = { MAX_BYTES, sniffImage, cacheName, createImageCache };
