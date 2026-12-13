// Extractor for xfree.com (www.xfree.com)
//
// Nuxt site behind Cloudflare with a JA3/TLS block: plain fetch gets 403, so
// pages are fetched with a Chrome-impersonating client (curl_cffi via python).
// The CDN (cdn.xfree.com) is NOT gated, so the actual file downloads with a
// normal request. Each /video?id=<id> page exposes one `full.mp4` + an og:title
// caption. Profile pages (/​<handle>) server-render only the first batch of
// video ids; the rest load via a Cloudflare-challenge-gated XHR we can't reach,
// so whole-profile is limited to the clips present in the page.

const { runBounded } = require('../bounded');
const { assertPublicUrl } = require('../url-guard');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const REFERER = 'https://www.xfree.com/';
const PYTHON = process.env.PYTHON_BIN || 'python3';

function match(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') === 'xfree.com';
  } catch {
    return false;
  }
}

function isProfile(url) {
  try {
    const p = new URL(url).pathname;
    return /^\/[A-Za-z0-9_.-]+\/?$/.test(p) && p !== '/video' && p !== '/';
  } catch {
    return false;
  }
}

// One request through a Chrome-impersonating client to clear the TLS block.
// Redirects are NOT followed here: the caller re-checks each hop against the
// URL guard, the way safeFetch does, so an open redirect on xfree.com cannot
// steer the server at an internal address. The python side prints the status
// and Location header on the first two lines, then the body.
async function impersonateOnce(url) {
  const code =
    'import sys\nfrom curl_cffi import requests\n' +
    'r=requests.get(sys.argv[1],impersonate="chrome124",timeout=30,allow_redirects=False)\n' +
    'sys.stdout.write(str(r.status_code)+"\\n"+r.headers.get("location","")+"\\n"+r.text)';
  // Bounded on top of the python timeout: a wedged interpreter must not hold
  // its job slot, and a page body is capped like every other probe.
  const r = await runBounded(PYTHON, ['-c', code, url], {
    timeoutMs: 45_000,
    maxStdoutBytes: 8 * 1024 * 1024,
  });
  if (r.timedOut) throw new Error('impersonate fetch timed out');
  if (r.code !== 0) throw new Error(r.err.trim().split('\n').pop() || `impersonate fetch exited ${r.code}`);
  const nl1 = r.out.indexOf('\n');
  const nl2 = r.out.indexOf('\n', nl1 + 1);
  if (nl1 < 0 || nl2 < 0) throw new Error('impersonate fetch returned no status');
  return { status: Number(r.out.slice(0, nl1)), location: r.out.slice(nl1 + 1, nl2), body: r.out.slice(nl2 + 1) };
}

async function impersonateFetch(url) {
  let current = String(url);
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(current);
    const r = await impersonateOnce(current);
    if (r.status < 300 || r.status >= 400 || !r.location) {
      if (r.body) return r.body;
      throw new Error(`xfree HTTP ${r.status}`);
    }
    if (hop >= 5) throw new Error('Too many redirects');
    current = new URL(r.location, current).toString();
  }
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x2F;/g, '/');
}

function videoIdFromUrl(url) {
  try {
    return new URL(url).searchParams.get('id');
  } catch {
    return null;
  }
}

// Build a job from a rendered /video page.
function jobFromVideoPage(html, idHint, fallbackCreator) {
  const mp4 = (html.match(/https:\/\/cdn\.xfree\.com\/[^"\\ )]+\.mp4/) || [])[0];
  if (!mp4) throw new Error('no video file found on page');
  const ogTitle = decodeEntities((html.match(/og:title"[^>]*content="([^"]*)"/i) || [])[1] || '');
  const poster = (html.match(/og:image"[^>]*content="([^"]*)"/i) || [])[1] || null;

  const handle = (ogTitle.match(/@([A-Za-z0-9_.]+)/) || [])[1] || fallbackCreator || 'xfree';
  // The page lists its tags as <meta name="og:video:tag" content="..."> entries.
  const tagLabels = [
    ...new Set(
      [...html.matchAll(/["'](?:og:)?video:tag["'][^>]*content="([^"]+)"/gi)]
        .map((m) => decodeEntities(m[1]).trim())
        .filter(Boolean)
    ),
  ];
  const tags = [...new Set(tagLabels.map((t) => t.toLowerCase().replace(/\s+/g, '')))];
  // og:title is "<caption> - @handle's Sex Reel On xfree.com ...". Strip the
  // generic tail; some clips have no caption (the whole title is the tail).
  let caption = ogTitle
    .replace(/\s*[-–—]\s*@[A-Za-z0-9_.][\s\S]*$/, '')
    .replace(/@[A-Za-z0-9_.]+['’]?s?\s+Sex\s+Reel[\s\S]*$/i, '')
    .replace(/\s*[-–—]?\s*On xfree\.com[\s\S]*$/i, '')
    .trim();
  if (!caption || caption.startsWith('@')) caption = '';
  const id = String(idHint || (mp4.match(/(\d{4,})/) || [])[1] || 'video');

  return {
    kind: 'direct',
    id,
    creator: handle,
    title: caption || id,
    description: caption,
    tags,
    // The site's tags as it names them, for the item store.
    sourceTags: tagLabels,
    sourceUrl: `https://www.xfree.com/video?id=${id}`,
    thumbnail: poster,
    filename: `${handle}-${id}.mp4`,
    downloadUrl: mp4,
    headers: { 'User-Agent': UA, Referer: REFERER },
  };
}

async function resolve(url) {
  const id = videoIdFromUrl(url);
  const html = await impersonateFetch(url);
  return jobFromVideoPage(html, id, null);
}

async function resolveProfile(url) {
  const creator = (new URL(url).pathname.match(/^\/([A-Za-z0-9_.-]+)/) || [])[1] || 'xfree';
  const html = await impersonateFetch(url);
  // Video ids the page exposes (5+ digits avoids junk like "1234"). The left
  // boundary matters: a bare /id=/ also matches uid=, vid=, postid= etc.
  // `;` covers HTML-escaped separators (&amp;id=...).
  const ids = [...new Set([...html.matchAll(/[?&;]id=(\d{5,})/g)].map((m) => m[1]))];
  if (!ids.length) throw new Error('no videos found on this profile page');

  const items = [];
  for (const id of ids) {
    try {
      const page = await impersonateFetch(`https://www.xfree.com/video?id=${id}`);
      items.push(jobFromVideoPage(page, id, creator));
    } catch {
      /* skip a clip that fails to resolve */
    }
  }
  if (!items.length) throw new Error('could not resolve any videos for this profile');
  return { creator, items };
}

module.exports = { name: 'xfree', domain: 'xfree.com', profiles: 'limited', match, isProfile, resolve, resolveProfile };
