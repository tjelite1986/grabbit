// Extractor for tik.porn
//
// Next.js site. Model/profile pages (e.g. /lillie-lucas.xuy) embed __NEXT_DATA__
// with the profile {id, type, name}. The API lists a profile's clips:
//   GET https://apiv2.tik.porn/get<type>videos?<type>id=<id>&limit=&offset=
//   -> data.videos.content[], each with a signed direct `download_url` (mp4),
//      `action_name`, `keywords`, `poster_url`. download_url is time-limited, so
//      it is always resolved fresh at download time.

const { safeFetch } = require('../url-guard');
const { capResponse } = require('../bounded');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const REFERER = 'https://tik.porn/';

function fetchT(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return safeFetch(url, { ...opts, signal: ctrl.signal })
    .then((res) => capResponse(res))
    .finally(() => clearTimeout(t));
}

function match(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') === 'tik.porn';
  } catch {
    return false;
  }
}

// Model pages used to look like /<slug>.<entropy> (e.g. /lillie-lucas.xuy);
// a site update made user profiles plain slugs (/lisacollinssw). Videos are
// /video/<id>. Treat any other single-segment path as a potential profile —
// resolveProfile fails cleanly when the page carries no profile.
const NON_PROFILE = new Set([
  'video', 'action', 'tag', 'category', 'categories', 'search', 'live',
  'login', 'signup', 'register', 'terms', 'privacy', 'dmca', 'contact', 'faq',
]);

function isProfile(url) {
  try {
    const p = new URL(url).pathname;
    const m = p.match(/^\/([A-Za-z0-9_-]+)(\.[A-Za-z0-9]+)?\/?$/);
    return !!m && !NON_PROFILE.has(m[1].toLowerCase());
  } catch {
    return false;
  }
}

function nextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('no __NEXT_DATA__ on page');
  return JSON.parse(m[1]);
}

// tik.porn has no real caption, but each clip has a descriptive SEO meta_title
// like "Lillie Lucas Teasing and Upskirt Leaked Solo PAWG | Tik.Porn". Strip the
// creator prefix and the "| Tik.Porn" suffix to get a readable title.
function metaTitle(v, creatorName) {
  const mt =
    v.video_text && v.video_text.meta_title && v.video_text.meta_title.default
      ? v.video_text.meta_title.default.text
      : '';
  let t = String(mt || '').replace(/\s*\|\s*Tik\.?\s*Porn\s*$/i, '');
  if (creatorName) {
    const esc = creatorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp('^' + esc + '\\s+', 'i'), '');
  }
  t = t.replace(/\s+/g, ' ').trim();
  return t || v.action_name || String(v.video_id);
}

// The site's real (displayed) description is a template with dynamic tokens —
// "Video sent by @{{creator:123}} & #{{tag:63}} ... | Tik.Porn" — resolved
// against the video's creator/action/tag collections. Token names are
// space-stripped so multi-word tags render as site-style hashtags
// (#SmallTits). Unresolvable tokens vanish along with their @/# prefix.
function renderDescription(text, lookups) {
  if (!text) return '';
  return String(text)
    .replace(/\{\{(\w+):(\d+)\}\}/g, (_, type, id) => {
      const name = (lookups[type] && lookups[type][String(id)]) || '';
      return String(name).replace(/[^\p{L}\p{N}]+/gu, '');
    })
    .replace(/\s*\|\s*Tik\.?\s*Porn\s*$/i, '')
    .replace(/[@#](?=\s|$)/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// {creator: {id: name}, action: {...}, tag: {...}, pornstar: {...}} from the
// video's own collections (works for both the page shape and apiv2 objects).
function tokenLookups({ creators = [], user = null, action = null, tags = [], pornstars = [] }) {
  const byId = (list) => {
    const out = {};
    for (const e of list || []) if (e && e.id != null && e.name) out[String(e.id)] = e.name;
    return out;
  };
  const creator = byId(creators);
  if (user && user.id != null && user.name) creator[String(user.id)] = user.name;
  const act = {};
  if (action && action.id != null && action.name) act[String(action.id)] = action.name;
  return { creator, action: act, tag: byId(tags), pornstar: byId(pornstars) };
}

// Build a job from an apiv2 video object. creatorName is the original profile
// name (used only to strip it out of the meta title).
function jobFromApiVideo(v, creator, creatorName) {
  const id = String(v.video_id);
  const keywords = Array.isArray(v.keywords) ? v.keywords : [];
  const tags = keywords.map((k) => '#' + String(k).toLowerCase().replace(/[^a-z0-9]+/g, ''));
  const vt = v.video_text || {};
  const template =
    vt.display_video_title && vt.display_video_title.default
      ? vt.display_video_title.default.text
      : '';
  const rendered = renderDescription(
    template,
    tokenLookups({
      creators: Array.isArray(v.creator) ? v.creator : [],
      user: v.user_account_id != null && v.user_name ? { id: v.user_account_id, name: v.user_name } : null,
      action: v.action_id != null && v.action_name ? { id: v.action_id, name: v.action_name } : null,
      tags: v.tags,
      pornstars: v.pornstars,
    })
  );
  const metaDesc =
    vt.meta_description && vt.meta_description.default ? String(vt.meta_description.default.text || '') : '';
  return {
    kind: 'direct',
    id,
    creator,
    title: metaTitle(v, creatorName || creator),
    description: rendered || metaDesc,
    tags,
    // The site's keywords as it names them, for the item store.
    sourceTags: keywords.map(String),
    sourceUrl: `https://tik.porn/video/${id}`,
    thumbnail: v.poster_url || v.medium_thumb || null,
    // Seconds, and only for clips the encoder has measured — the field is
    // present but null on most of a listing. null means "unknown", which the
    // server treats as "do not apply the length cap", the same as before.
    duration: Number.isFinite(v.duration) ? v.duration : null,
    filename: `${creator}-${id}.mp4`,
    downloadUrl: v.download_url || v.mp4_url,
    headers: { 'User-Agent': UA, Referer: REFERER },
  };
}

async function fetchProfile(url) {
  const res = await fetchT(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`page fetch failed: HTTP ${res.status}`);
  const data = nextData(await res.text());
  const profile = data && data.props && data.props.pageProps && data.props.pageProps.profile;
  if (!profile || !profile.id || !profile.type) throw new Error('no profile found on page');
  return profile;
}

async function resolveProfile(url) {
  const profile = await fetchProfile(url);
  const type = profile.type;
  const creator = profile.name || profile.slug || 'tikporn';

  const items = [];
  const limit = 60;
  let offset = 0;
  for (let page = 0; page < 50; page++) {
    const api =
      `https://apiv2.tik.porn/get${type}videos` +
      `?${type}id=${encodeURIComponent(profile.id)}&limit=${limit}&offset=${offset}&sort=recent`;
    const res = await fetchT(api, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!res.ok) break;
    const j = await res.json();
    const content = (j && j.data && j.data.videos && j.data.videos.content) || [];
    for (const v of content) if (v.download_url || v.mp4_url) items.push(jobFromApiVideo(v, creator, creator));
    offset += content.length;
    if (content.length < limit) break;
  }
  if (!items.length) throw new Error('no videos found for this profile');

  // Only append the video id where two clips would otherwise share a title.
  const counts = {};
  for (const it of items) counts[it.title] = (counts[it.title] || 0) + 1;
  for (const it of items) if (counts[it.title] > 1) it.title = `${it.title} ${it.id}`;

  return { creator, items };
}

// Build a job from the post-2026-07 __NEXT_DATA__ video shape
// (pageProps.firstVideo): plain `id`, signed `downloadLink` (full quality,
// `source.src` is the lower-res player stream), tag objects, and SEO titles
// under texts.profile.<user|pornstar|producer>.default.text.
// The actual downloadable URL in a firstVideo object, or undefined. Shared by
// the resolve() guard and jobFromNextVideo so a video that merely *has* a
// sources array (possibly empty) doesn't produce a job without a downloadUrl.
function nextVideoSource(fv) {
  return (
    fv.downloadLink ||
    (fv.source && fv.source.src) ||
    (Array.isArray(fv.sources) && (fv.sources.find((s) => s && s.type === 'video/mp4') || {}).src) ||
    undefined
  );
}

function jobFromNextVideo(fv) {
  const id = String(fv.id);
  const creator =
    (fv.user && fv.user.name) ||
    (Array.isArray(fv.creator) && fv.creator[0] && fv.creator[0].name) ||
    (Array.isArray(fv.pornstars) && fv.pornstars[0] && fv.pornstars[0].name) ||
    'tikporn';
  const tp = (fv.texts && fv.texts.profile) || {};
  let title = '';
  for (const k of ['pornstar', 'user', 'producer']) {
    if (tp[k] && tp[k].default && tp[k].default.text) {
      title = tp[k].default.text;
      break;
    }
  }
  title = String(title).replace(/\s*\|\s*Tik\.?\s*Porn\s*$/i, '').replace(/\s+/g, ' ').trim()
    || (fv.action && fv.action.name) || id;
  const tagNames = Array.isArray(fv.tags) ? fv.tags.map((t) => t && t.name).filter(Boolean) : [];
  const mp4Source = nextVideoSource(fv);
  return {
    kind: 'direct',
    id,
    creator,
    title,
    description:
      renderDescription(
        fv.texts && fv.texts.video && fv.texts.video.text,
        tokenLookups({
          creators: Array.isArray(fv.creator) ? fv.creator : [],
          user: fv.user,
          action: fv.action,
          tags: fv.tags,
          pornstars: fv.pornstars,
        })
      ) || (fv.metadata && fv.metadata.description) || '',
    tags: tagNames.map((k) => '#' + String(k).toLowerCase().replace(/[^a-z0-9]+/g, '')),
    // The site's tags as it names them, for the item store.
    sourceTags: tagNames.map(String),
    sourceUrl: `https://tik.porn/video/${id}`,
    thumbnail: fv.poster || null,
    duration: Number.isFinite(fv.duration) ? fv.duration : null,
    filename: `${creator}-${id}.mp4`,
    downloadUrl: mp4Source,
    headers: { 'User-Agent': UA, Referer: REFERER },
  };
}

// Single video page /video/<id>: find the clip in the page's __NEXT_DATA__.
async function resolve(url) {
  const res = await fetchT(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`page fetch failed: HTTP ${res.status}`);
  const html = await res.text();
  const wantId = (new URL(url).pathname.match(/\/video\/(\d+)/) || [])[1];

  // Current site: the clip sits in pageProps.firstVideo with the new field
  // names (id/downloadLink instead of video_id/download_url).
  const data = nextData(html);
  const fv = data && data.props && data.props.pageProps && data.props.pageProps.firstVideo;
  if (fv && fv.id != null && (!wantId || String(fv.id) === wantId) && nextVideoSource(fv)) {
    return jobFromNextVideo(fv);
  }

  // Walk __NEXT_DATA__ for a video object carrying a downloadable URL.
  let found = null;
  (function walk(o) {
    if (found || !o || typeof o !== 'object') return;
    const id = o.video_id != null ? String(o.video_id) : null;
    const dl = o.download_url || o.downloadLink || (o.source && o.source.src);
    if (id && dl && (!wantId || id === wantId)) {
      found = o;
      return;
    }
    for (const k of Object.keys(o)) walk(o[k]);
  })(data);

  if (!found) throw new Error('could not find video on page');
  // Normalise to the apiv2 shape jobFromApiVideo expects.
  const creator =
    (found.pornstars && found.pornstars[0] && found.pornstars[0].name) ||
    (found.user && found.user.name) ||
    'tikporn';
  return jobFromApiVideo(
    {
      video_id: found.video_id,
      action_name: found.action_name || (found.action && found.action.name) || '',
      keywords: found.keywords || [],
      poster_url: found.poster_url || found.poster || null,
      duration: found.duration,
      download_url: found.download_url || found.downloadLink || (found.source && found.source.src),
      video_text: found.video_text,
    },
    creator,
    creator
  );
}

module.exports = { name: 'tikporn', domain: 'tik.porn', profiles: true, match, isProfile, resolve, resolveProfile };
