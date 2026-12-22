'use strict';
// ThePornDB (theporndb.net) metadata provider for the Adflix page.
//
// The API key comes from the environment only: TPDB_API_KEY, read at
// call time, sent as a Bearer header to api.theporndb.net, and never
// logged, stored, returned or put in an error message. Unset, the
// provider is honestly "not configured" and no request is made.
//
// Shape (public API docs and client libraries; defensive parsing
// throughout, because the live API is only exercised once the owner
// inserts a key): GET /scenes?parse=<text> and GET /movies?parse=<text>
// search scenes/films, GET /performers?q=<name> searches performers.
// Answers are a Laravel-style envelope, { data: [...], meta: {...} }.
// A scene/movie row carries id, title, date, description/details,
// duration, image/poster, site { name }, performers [{ name, parent }],
// tags [{ name }]; a performer row carries id, name, image and an
// `extra` bag (gender, birthday, nationality, ...). Every field is
// treated as optional and untrusted: strings are capped, image URLs
// must be https, ids are stringified.
//
// 3.2.9 adds tag search for genre mapping: GET /tags?q=<name>. The
// public docs expose a tags resource but no tag artwork field, so a
// tag candidate carries metadata only (id/name, aliases/description/
// category when present, parsed defensively); genre artwork is a
// local mosaic of the genre's own covers, never a scraped image.
//
// 3.2.6 added the performer detail; 3.2.7 fixes it against the live
// shape (OpenAPI PerformerResource/SceneResource): the info bag is
// `extras` (plural -- reading `extra` left every info field null),
// external sites are the `extras.links` object, pictures are `image`
// plus the full `posters` array, and ids are a uuid `id` plus a
// numeric `_id`. Filmography: scenes come from the dedicated
// GET /performers/<uuid>/scenes; movies from GET /movies filtered by
// the numeric performer_id (the /performers/<uuid>/movies route
// answered with the same scene list live, so it is only a fallback
// and its rows are type-filtered). Both paginate with meta.total and
// accept a server-side `q` title search. Video detail is
// GET /scenes/<id> or /movies/<id>. A 429 or auth failure stops
// everything; other filmography failures keep the embedded rows.
//
// Rate limits are respected by stopping: a 429 is surfaced as
// `rate-limited` and never retried in a loop. One search is at most
// two requests (scenes + movies for a film), each with a timeout,
// through safeFetch so redirects cannot leave the public internet
// check behind.
const { safeFetch } = require('./url-guard');
const performers = require('./adflix-performers');

const BASE_URL = 'https://api.theporndb.net';
const TIMEOUT_MS = 15000;
const PER_PAGE = 25; // the API rejects a larger page on /scenes and /movies
const MAX_CANDIDATES = 20;

class TpdbError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TpdbError';
    this.code = code; // not-configured | rate-limited | auth | http | network | bad-response
  }
}

const apiKey = (env = process.env) => {
  const key = String((env && env.TPDB_API_KEY) || '').trim();
  return key || null;
};
const isConfigured = (env = process.env) => apiKey(env) !== null;

const clean = (v, max = 300) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};
// Descriptions may carry markup; the page shows plain text only.
const cleanText = (v, max = 4000) => {
  const s = typeof v === 'string'
    ? v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  return s ? s.slice(0, max) : null;
};
const httpsUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password
      ? u.toString()
      : null;
  } catch {
    return null;
  }
};
const yearOf = (date) => {
  const m = /^(\d{4})/.exec(String(date || ''));
  const y = m ? Number(m[1]) : null;
  return y >= 1900 && y <= 2100 ? y : null;
};
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
const namesOf = (list, pick) => {
  const out = [];
  for (const row of Array.isArray(list) ? list : []) {
    const name = clean(pick(row), 200);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= 30) break;
  }
  return out;
};

const extrasOf = (row) => {
  const e = row && (row.extras || row.extra);
  return e && typeof e === 'object' ? e : {};
};
// SceneResource/MovieResource artwork (3.2.8 front/back mapping in
// adflix-performers.js coverOf): front = posters/poster_image/poster
// (portrait) + background (wide); back = background_back + back_image.
// The old backdropOf preferred the back fields, so movie tiles showed
// the back cover. backdropOf/posterOf are front-only now.
const coverOf = (row, kind) => performers.coverOf(row, kind);
const backdropOf = (row) => coverOf(row, 'scene').backdropUrl;
const posterOf = (row) => coverOf(row, 'movie').posterUrl;
// Enum-ish values (FEMALE, TRANSGENDER_FEMALE, CAUCASIAN) read as words.
const prettyEnum = (v) => {
  const t = asText(v, 80);
  if (!t) return null;
  return /^[A-Z][A-Z_ ]+$/.test(t)
    ? t.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : t;
};
const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : asText(v, 40));

// One scene/movie row -> a picker candidate, or null when it has no
// usable id or title. `kind` is 'scene' or 'movie'.
function sceneCandidate(row, kind) {
  if (!row || typeof row !== 'object') return null;
  const providerId = row.id === undefined || row.id === null ? null : String(row.id).slice(0, 100);
  const title = clean(row.title, 300);
  if (!providerId || !title) return null;
  const date = dateOf(row.date || row.release_date);
  const duration = Number(row.duration);
  return {
    provider: 'tpdb',
    kind,
    providerId,
    numericId: Number.isInteger(Number(row._id)) && Number(row._id) > 0 ? Number(row._id) : null,
    slug: clean(row.slug, 200),
    type: clean(row.type, 40),
    title,
    year: yearOf(date),
    date,
    studio: clean(row.site && row.site.name, 200)
      || clean(row.studio && (row.studio.name || row.studio), 200),
    plot: cleanText(row.description || row.details || row.synopsis),
    runtime: Number.isFinite(duration) && duration > 0
      ? Math.round(duration > 600 ? duration / 60 : duration)
      : null,
    durationSec: Number.isFinite(duration) && duration > 0
      ? Math.round(duration > 600 ? duration : duration * 60) : null,
    rating: performers.ratingOf(row.rating ?? row.score),
    genres: namesOf(row.tags, (t) => t && (t.name || t)),
    actors: namesOf(row.performers, (p) => p && (p.name || (p.parent && p.parent.name))),
    performers: performers.performersOf(row).map((perf) => ({
      name: perf.name,
      gender: perf.gender ? prettyEnum(perf.gender) : null,
    })),
    // Front cover primary; back only as a labelled fallback.
    ...coverOf(row, kind),
  };
}

// One performer row -> a picker candidate, or null.
function performerCandidate(row) {
  if (!row || typeof row !== 'object') return null;
  const providerId = row.id === undefined || row.id === null ? null : String(row.id).slice(0, 100);
  const name = clean(row.name, 200);
  if (!providerId || !name) return null;
  const extra = extrasOf(row);
  return {
    provider: 'tpdb',
    kind: 'performer',
    providerId,
    name,
    aliases: namesOf(row.aliases || extra.aliases, (a) => (typeof a === 'string' ? a : a && a.name)),
    gender: clean(row.gender || extra.gender, 60),
    birthday: dateOf(row.birthday || row.birth_date || extra.birthday || extra.birth_date),
    nationality: clean(row.nationality || extra.nationality, 100),
    birthplace: clean(row.birthplace || row.birth_place || extra.birthplace || extra.birth_place, 200),
    rating: performers.ratingOf(row.rating ?? row.score ?? extra.rating ?? extra.score),
    bio: cleanText(row.bio || row.description || extra.bio || extra.description),
    imageUrl: httpsUrl(row.image || row.poster || row.photo)
      || httpsUrl(Array.isArray(row.posters) && row.posters[0] && row.posters[0].url),
  };
}

// --- Performer detail (3.2.6) ----------------------------------------
// First usable value among the named keys, top level then `extra`.
function pick(row, extra, keys) {
  for (const src of [row, extra]) {
    for (const k of keys) {
      const v = src && src[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
  }
  return null;
}
const asText = (v, max = 300) => {
  if (Array.isArray(v)) {
    const parts = v.map((x) => clean(typeof x === 'string' ? x : x && x.name, 120)).filter(Boolean);
    return parts.length ? parts.join(', ').slice(0, max) : null;
  }
  if (typeof v === 'boolean') return v ? 'Yes' : null;
  return clean(typeof v === 'number' ? String(v) : v, max);
};
function imageUrlsOf(row, extra) {
  const out = [];
  const push = (v) => {
    const url = httpsUrl(typeof v === 'string' ? v
      : v && (v.url || v.src || v.image || v.poster || v.full || v.large || v.medium));
    if (url && !out.includes(url)) out.push(url);
  };
  const pushList = (list) => {
    const rows = (Array.isArray(list) ? list : []).slice()
      .sort((a, b) => (Number(a && a.order) || 0) - (Number(b && b.order) || 0));
    for (const v of rows) push(v);
  };
  for (const src of [row, extra]) {
    if (!src) continue;
    push(src.image); push(src.poster); push(src.photo); push(src.avatar);
    for (const k of ['posters', 'images', 'gallery', 'photos', 'pictures']) pushList(src[k]);
  }
  // Site-performer pictures too (3.2.7 "all performer images"),
  // after the main gallery, deduped by exact URL.
  for (const sp of Array.isArray(row && row.site_performers) ? row.site_performers : []) {
    if (!sp || typeof sp !== 'object') continue;
    push(sp.image); push(sp.poster);
    pushList(sp.posters); pushList(sp.images);
  }
  return out.slice(0, performers.MAX_IMAGES);
}
function filmographyRows(row, extra, kind) {
  const filmography = (row && row.filmography) || (extra && extra.filmography) || {};
  const list = (row && row[kind === 'scene' ? 'scenes' : 'movies'])
    || filmography[kind === 'scene' ? 'scenes' : 'movies']
    || (extra && extra[kind === 'scene' ? 'scenes' : 'movies']);
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    // Type guard (3.2.7): a scenes list must not carry Movie rows and
    // a movies list must not carry Scene rows -- the live identical
    // tabs came from an unfiltered route answering both.
    .filter((r) => {
      const type = clean(r && r.type, 40);
      if (!type) return true;
      return kind === 'scene' ? /^scene$/i.test(type) : /^movie$/i.test(type);
    })
    .map((r) => {
      const c = sceneCandidate(
        r && r.id === undefined && r.providerId !== undefined ? { ...r, id: r.providerId } : r, kind);
      return c ? {
        kind, providerId: c.providerId, numericId: c.numericId, slug: c.slug,
        title: c.title, year: c.year, date: c.date, studio: c.studio,
        rating: c.rating, durationMin: c.runtime, performers: c.performers,
        imageUrl: c.imageUrl, frontUrl: c.frontUrl, backUrl: c.backUrl,
        posterUrl: c.posterUrl, backdropUrl: c.backdropUrl, coverSide: c.coverSide,
      } : (r && clean(r.title || r.name, 300) ? {
        kind, providerId: null, title: clean(r.title || r.name, 300),
        year: yearOf(r.year) || yearOf(dateOf(r.date)), date: dateOf(r.date),
        studio: clean(r.site && r.site.name, 200) || clean(r.studio, 200),
        performers: performers.performersOf(r),
        ...coverOf(r, kind),
      } : null);
    })
    .filter(Boolean)
    .filter((row) => {
      const key = row.providerId ? `${kind}:${row.providerId}`
        : `${kind}:${row.title.toLowerCase()}:${row.year || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, performers.MAX_FILMOGRAPHY);
}
// External sites: extras.links is an object { label: url|null };
// older shapes carry sites/links arrays. Both normalise to rows.
function sitesOf(row, extra) {
  const out = [];
  const push = (name, url) => {
    const u = httpsUrl(url);
    if (u && !out.some((x) => x.url === u)) out.push({ name: clean(name, 120) || new URL(u).hostname, url: u });
  };
  for (const src of [extra, row]) {
    const links = src && src.links;
    if (links && typeof links === 'object' && !Array.isArray(links)) {
      for (const [name, url] of Object.entries(links)) push(name, url);
    }
  }
  const listed = pick(row, extra, ['sites', 'urls', 'socials', 'external_links', 'websites']);
  for (const item of Array.isArray(listed) ? listed : []) {
    if (typeof item === 'string') push(null, item);
    else if (item) push(item.name || item.label || item.site, item.url || item.href || item.link);
  }
  const linksArr = (extra && Array.isArray(extra.links) && extra.links)
    || (row && Array.isArray(row.links) && row.links) || [];
  for (const item of linksArr) {
    if (typeof item === 'string') push(null, item);
    else if (item) push(item.name || item.label, item.url || item.href);
  }
  return out;
}
const countPick = (row, extra, keys) => {
  const v = pick(row, extra, keys);
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

// One performer detail row (any of the shapes above) -> the sanitised
// detail adflix-performers.js caches, or null. Only reported data:
// a field the API did not send stays null, never a guess.
function performerDetail(row) {
  if (!row || typeof row !== 'object') return null;
  const extra = extrasOf(row);
  const providerId = row.id === undefined || row.id === null
    ? (row.providerId === undefined || row.providerId === null ? null : String(row.providerId).slice(0, 100))
    : String(row.id).slice(0, 100);
  const name = clean(row.name, 200);
  if (!providerId || !name) return null;
  const careerStart = pick(row, extra, ['career_start', 'careerStart', 'active_from', 'debut']);
  const careerEnd = pick(row, extra, ['career_end', 'careerEnd', 'active_to', 'retired']);
  const career = asText(pick(row, extra, ['career', 'years_active', 'active_years']))
    || (careerStart ? `${asText(careerStart, 40)}${careerEnd ? `-${asText(careerEnd, 40)}` : '-present'}` : null);
  const bust = asText(pick(row, extra, ['bust', 'cup']), 40);
  const waist = asText(pick(row, extra, ['waist']), 40);
  const hips = asText(pick(row, extra, ['hips', 'hip']), 40);
  const measurements = asText(pick(row, extra, ['measurements', 'measurement', 'figure']))
    || (bust && waist && hips ? `${bust}-${waist}-${hips}` : null);
  const heightRaw = pick(row, extra, ['height', 'height_cm']);
  const weightRaw = pick(row, extra, ['weight', 'weight_kg']);
  const counts = (row.counts && typeof row.counts === 'object' ? row.counts : {})
    || {};
  const scenes = filmographyRows(row, extra, 'scene');
  const movies = filmographyRows(row, extra, 'movie');
  return performers.sanitiseDetail({
    providerId,
    uuid: clean(row.uuid, 100) || (/^[0-9a-f-]{36}$/i.test(providerId) ? providerId : null),
    numericId: Number.isInteger(Number(row._id)) && Number(row._id) > 0 ? Number(row._id) : null,
    slug: clean(row.slug, 200),
    name,
    bio: cleanText(pick(row, extra, ['bio', 'description', 'about', 'biography'])),
    rating: pick(row, extra, ['rating', 'score', 'average_rating']),
    aliases: namesOf(row.aliases || extra.aliases || row.aka || extra.aka,
      (a) => (typeof a === 'string' ? a : a && a.name)),
    gender: prettyEnum(pick(row, extra, ['gender', 'sex'])),
    deathday: dateOf(pick(row, extra, ['deathday', 'death_date', 'date_of_death', 'died'])),
    astrology: asText(pick(row, extra, ['astrology', 'zodiac', 'star_sign']), 60),
    birthday: dateOf(pick(row, extra, ['birthday', 'birth_date', 'date_of_birth', 'born'])),
    birthplace: asText(pick(row, extra, ['birthplace', 'birth_place', 'place_of_birth', 'born_in']), 200),
    nationality: asText(pick(row, extra, ['nationality', 'country', 'citizenship']), 100),
    birthplaceCode: asText(pick(row, extra, ['birthplace_code', 'birthplaceCode', 'country_code']), 60),
    ethnicity: prettyEnum(pick(row, extra, ['ethnicity', 'race'])),
    cupsize: asText(pick(row, extra, ['cupsize', 'cup_size', 'cupSize', 'cup']), 40),
    career,
    height: typeof heightRaw === 'number' && heightRaw > 0 ? `${Math.round(heightRaw)} cm` : asText(heightRaw, 60),
    weight: typeof weightRaw === 'number' && weightRaw > 0 ? `${Math.round(weightRaw)} kg` : asText(weightRaw, 60),
    measurements,
    hair: prettyEnum(pick(row, extra, ['hair', 'hair_color', 'hair_colour'])),
    eyes: prettyEnum(pick(row, extra, ['eyes', 'eye_color', 'eye_colour'])),
    tattoos: asText(pick(row, extra, ['tattoos', 'tattoo'])),
    piercings: asText(pick(row, extra, ['piercings', 'piercing'])),
    fakeBoobs: yesNo(pick(row, extra, ['fake_boobs', 'fakeBoobs', 'implants'])),
    sameSexOnly: yesNo(pick(row, extra, ['same_sex_only', 'sameSexOnly'])),
    added: dateOf(pick(row, extra, ['created', 'created_at', 'added', 'added_at', 'date_added'])),
    images: imageUrlsOf(row, extra),
    sites: sitesOf(row, extra),
    scenes,
    movies,
    counts: {
      scenes: countPick(row, extra, ['scenes_count', 'scene_count', 'total_scenes'])
        ?? (Number.isInteger(counts.scenes) ? counts.scenes : null)
        ?? (scenes.length || null),
      movies: countPick(row, extra, ['movies_count', 'movie_count', 'total_movies'])
        ?? (Number.isInteger(counts.movies) ? counts.movies : null)
        ?? (movies.length || null),
    },
  });
}

// One performer as credited on a scene/movie -> a card model. The
// canonical record is `parent`; the credit name may be an alias and
// `as`/`character` the role, when TPDB reports them.
function scenePerformer(row, sceneDate) {
  if (!row || typeof row !== 'object') return null;
  const parent = row.parent && typeof row.parent === 'object' ? row.parent : row;
  const extra = extrasOf(parent);
  const name = clean(parent.name || row.name, 200);
  if (!name) return null;
  const birthday = dateOf(parent.birthday || extra.birthday);
  const code = asText(extra.birthplace_code || parent.birthplace_code, 10);
  return {
    providerId: parent.id === undefined || parent.id === null ? null : String(parent.id).slice(0, 100),
    numericId: Number.isInteger(Number(parent._id)) && Number(parent._id) > 0 ? Number(parent._id) : null,
    slug: clean(parent.slug, 200),
    name,
    creditedAs: clean(row.name, 200) && clean(row.name, 200) !== name ? clean(row.name, 200) : null,
    character: clean(row.as || row.character || row.role
      || (row.extras && (row.extras.as || row.extras.character)), 200),
    rating: performers.ratingOf(parent.rating ?? extra.rating),
    gender: prettyEnum(parent.gender || extra.gender),
    birthday,
    ageInScene: birthday && sceneDate ? performers.ageAt(birthday, new Date(`${sceneDate}T00:00:00Z`)) : null,
    nationality: asText(parent.nationality || extra.nationality, 100),
    birthplace: asText(parent.birthplace || extra.birthplace, 200),
    countryCode: code && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null,
    imageUrl: httpsUrl(parent.image || parent.poster)
      || httpsUrl(Array.isArray(parent.posters) && parent.posters[0] && parent.posters[0].url),
  };
}

// One scene/movie detail row -> the video detail model, or null.
function sceneDetail(row, kind) {
  const c = sceneCandidate(row, kind);
  if (!c) return null;
  const site = row.site && typeof row.site === 'object' ? row.site : {};
  const parentSite = site.parent && typeof site.parent === 'object' ? site.parent : {};
  const network = site.network && typeof site.network === 'object' ? site.network : {};
  return {
    provider: 'tpdb',
    kind,
    providerId: c.providerId,
    uuid: clean(row.uuid, 100) || (/^[0-9a-f-]{36}$/i.test(c.providerId) ? c.providerId : null),
    numericId: c.numericId,
    slug: c.slug,
    type: c.type || (kind === 'movie' ? 'Movie' : 'Scene'),
    title: c.title,
    date: c.date,
    year: c.year,
    studio: c.studio,
    studioParent: clean(parentSite.name, 200),
    studioNetwork: clean(network.name, 200),
    studioCode: clean(row.sku || row.external_id || row.code, 100),
    plot: c.plot,
    durationSec: c.durationSec,
    durationMin: c.runtime,
    rating: c.rating,
    genres: c.genres,
    directors: namesOf(row.directors, (d) => d && (d.name || d)),
    performers: (Array.isArray(row.performers) ? row.performers : [])
      .map((r) => scenePerformer(r, c.date)).filter(Boolean).slice(0, 40),
    backdropUrl: c.backdropUrl,
    posterUrl: c.posterUrl,
    frontUrl: c.frontUrl,
    backUrl: c.backUrl,
    coverSide: c.coverSide,
    imageUrl: c.imageUrl,
    added: dateOf(row.created || row.created_at || row.added),
    sourceUrl: httpsUrl(row.url),
    tpdbUrl: `https://theporndb.net/${kind === 'movie' ? 'movies' : 'scenes'}/${encodeURIComponent(c.slug || c.providerId)}`,
  };
}


// --- Sites = studios (3.2.8) ------------------------------------------
// A library studio links to a TPDB site. SiteResource shape: id
// (uuid), _id, name, short_name, slug, url, logo (the site logo
// image; poster/image spellings on some shapes), background/banner,
// rating, parent/network { name }, scenes/movies counts. Defensive
// parsing like everywhere else; only https pictures.
const siteLogoOf = (row) => {
  const r = row && typeof row === 'object' ? row : {};
  const extra = extrasOf(r);
  const pickImg = (v) => (typeof v === 'string' ? httpsUrl(v)
    : v && typeof v === 'object'
      ? httpsUrl(v.full || v.large || v.medium || v.url || v.src || v.image) : null);
  return pickImg(r.logo) || pickImg(r.logo_url) || pickImg(extra.logo)
    || pickImg(r.poster) || pickImg(r.image) || pickImg(extra.image);
};
const siteBannerOf = (row) => {
  const r = row && typeof row === 'object' ? row : {};
  const pickImg = (v) => (typeof v === 'string' ? httpsUrl(v)
    : v && typeof v === 'object'
      ? httpsUrl(v.full || v.large || v.medium || v.url || v.src || v.image) : null);
  return pickImg(r.banner) || pickImg(r.background) || pickImg(r.cover);
};
function siteCandidate(row) {
  if (!row || typeof row !== 'object') return null;
  const providerId = row.id === undefined || row.id === null ? null : String(row.id).slice(0, 100);
  const name = clean(row.name, 200);
  if (!providerId || !name) return null;
  const extra = extrasOf(row);
  return {
    provider: 'tpdb',
    kind: 'studio',
    providerId,
    numericId: Number.isInteger(Number(row._id)) && Number(row._id) > 0 ? Number(row._id) : null,
    slug: clean(row.slug, 200),
    name,
    shortName: clean(row.short_name || row.shortName || extra.short_name, 100),
    url: httpsUrl(row.url || extra.url),
    rating: performers.ratingOf(row.rating ?? row.score ?? extra.rating),
    parent: clean(row.parent && (row.parent.name || row.parent), 200),
    network: clean(row.network && (row.network.name || row.network), 200),
    imageUrl: siteLogoOf(row),
    logoUrl: siteLogoOf(row),
    bannerUrl: siteBannerOf(row),
  };
}
function siteDetail(row) {
  const c = siteCandidate(row);
  if (!c) return null;
  const extra = extrasOf(row);
  const scenes = filmographyRows(row, extra, 'scene');
  const movies = filmographyRows(row, extra, 'movie');
  const counts = row.counts && typeof row.counts === 'object' ? row.counts : {};
  return {
    ...c,
    uuid: clean(row.uuid, 100) || (/^[0-9a-f-]{36}$/i.test(c.providerId) ? c.providerId : null),
    scenes,
    movies,
    counts: {
      scenes: countPick(row, extra, ['scenes_count', 'scene_count', 'total_scenes'])
        ?? (Number.isInteger(counts.scenes) ? counts.scenes : null)
        ?? (scenes.length || null),
      movies: countPick(row, extra, ['movies_count', 'movie_count', 'total_movies'])
        ?? (Number.isInteger(counts.movies) ? counts.movies : null)
        ?? (movies.length || null),
    },
    tpdbUrl: `https://theporndb.net/sites/${encodeURIComponent(c.slug || c.providerId)}`,
  };
}


// --- Tags = genres (3.2.9) -------------------------------------------
// One TPDB tag row -> a picker candidate, or null. The live /tags
// shape is unconfirmed (public docs name the resource, not every
// field), so every field is optional and several spellings are read:
// id/_id, name/title, aliases (strings or {name}, top level or in
// extras), description/details/bio, category/type, slug. Any image
// field is deliberately ignored: no tag artwork is documented, and
// genre tiles use local covers only.
function tagCandidate(row) {
  if (!row || typeof row !== 'object') return null;
  const providerId = row.id === undefined || row.id === null
    ? null : String(row.id).slice(0, 100);
  const name = clean(row.name || row.title, 200);
  if (!providerId || !name) return null;
  const extra = extrasOf(row);
  const aliases = namesOf(row.aliases || extra.aliases,
    (a) => (typeof a === 'string' ? a : a && a.name))
    .filter((a) => a !== name);
  return {
    provider: 'tpdb',
    kind: 'genre',
    providerId,
    numericId: Number.isInteger(Number(row._id)) && Number(row._id) > 0
      ? Number(row._id) : null,
    slug: clean(row.slug, 200),
    name,
    aliases,
    description: cleanText(row.description || row.details || row.bio
      || extra.description || extra.bio),
    category: clean(row.category && (row.category.name || row.category), 100)
      || clean(row.type || extra.category, 100),
  };
}

// How well a candidate answers the query, the music picker's marks:
// full (same folded text), close (one contains the other), partial
// (shares a word), none. Ranking only; nothing is auto-applied.
const fold = (v) => String(v || '').toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]+/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function matchOf(candidateText, query) {
  const a = fold(candidateText);
  const b = fold(query);
  if (!a || !b) return 'none';
  if (a === b) return 'full';
  if (a.includes(b) || b.includes(a)) return 'close';
  const words = new Set(a.split(' '));
  return b.split(' ').some((w) => w.length > 2 && words.has(w)) ? 'partial' : 'none';
}
const MATCH_RANK = { full: 0, close: 1, partial: 2, none: 3 };
function ranked(candidates, query, textOf) {
  return candidates
    .map((c) => ({ ...c, match: matchOf(textOf(c), query) }))
    .sort((x, y) => MATCH_RANK[x.match] - MATCH_RANK[y.match])
    .slice(0, MAX_CANDIDATES);
}

function createProvider({
  fetchImpl = safeFetch,
  env = process.env,
  baseUrl = BASE_URL,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  async function getRaw(pathname, params = {}) {
    const key = apiKey(env);
    if (!key) {
      throw new TpdbError('not-configured',
        'TPDB is not configured: set TPDB_API_KEY in the server environment');
    }
    const url = new URL(pathname, baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    let res;
    try {
      res = await fetchImpl(url.toString(), {
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          'User-Agent': 'Grabbit Adflix metadata',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // The message never carries the request (or its header) with it.
      const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new TpdbError('network', timedOut
        ? 'TPDB did not answer in time'
        : 'TPDB could not be reached');
    }
    if (res.status === 429) {
      throw new TpdbError('rate-limited',
        'TPDB rate limit reached; wait a while before searching again');
    }
    if (res.status === 401 || res.status === 403) {
      throw new TpdbError('auth',
        'TPDB refused the configured API key (check TPDB_API_KEY)');
    }
    if (!res.ok) {
      throw new TpdbError('http', `TPDB answered HTTP ${res.status}`);
    }
    try {
      return await res.json();
    } catch {
      throw new TpdbError('bad-response', 'TPDB sent an unreadable answer');
    }
  }
  async function get(pathname, params) {
    const body = await getRaw(pathname, params);
    const rows = Array.isArray(body) ? body : body && body.data;
    if (!Array.isArray(rows)) {
      throw new TpdbError('bad-response', 'TPDB sent an unexpected answer shape');
    }
    return rows;
  }
  async function getPage(pathname, params) {
    const body = await getRaw(pathname, params);
    const rows = Array.isArray(body) ? body : body && body.data;
    if (!Array.isArray(rows)) {
      throw new TpdbError('bad-response', 'TPDB sent an unexpected answer shape');
    }
    const meta = body && body.meta && typeof body.meta === 'object' ? body.meta : {};
    const total = Number(meta.total);
    const page = Number(meta.current_page ?? meta.page);
    const last = Number(meta.last_page ?? meta.last);
    return {
      rows,
      total: Number.isInteger(total) && total >= 0 ? total : null,
      page: Number.isInteger(page) && page > 0 ? page : Number(params && params.page) || 1,
      lastPage: Number.isInteger(last) && last > 0 ? last : null,
    };
  }
  const stopError = (e) => e instanceof TpdbError
    && ['rate-limited', 'auth', 'not-configured'].includes(e.code);

  return {
    isConfigured: () => isConfigured(env),
    // Films: scenes and movies in one picker list, each row labelled
    // with its kind. If one side fails the other still answers, with
    // the failure named in `warnings`; a rate limit or a missing key
    // stops the whole search instead of spending more requests.
    // only: 'scene' | 'movie' searches one side (3.2.10 in-film
    // toggle); anything else searches both, as before.
    async searchFilms(query, { only = null } = {}) {
      const q = clean(query, 200);
      if (!q) return { candidates: [], warnings: [] };
      const sides = [
        ['scene', '/scenes', { parse: q, per_page: String(PER_PAGE) }],
        ['movie', '/movies', { parse: q, per_page: String(PER_PAGE) }],
      ].filter(([kind]) => !only || kind === only);
      const settled = await Promise.allSettled(
        sides.map(([kind, pathname, params]) => get(pathname, params)
          .then((rows) => rows.map((r) => sceneCandidate(r, kind)).filter(Boolean))),
      );
      const candidates = [];
      const warnings = [];
      for (const [i, result] of settled.entries()) {
        if (result.status === 'fulfilled') candidates.push(...result.value);
        else if (result.reason instanceof TpdbError
          && (result.reason.code === 'rate-limited' || result.reason.code === 'not-configured')) {
          throw result.reason;
        } else {
          warnings.push(`${sides[i][0]} search failed: ${result.reason.message || result.reason}`);
        }
      }
      if (!candidates.length && warnings.length === sides.length) {
        throw new TpdbError('http', warnings.join('; '));
      }
      return { candidates: ranked(candidates, q, (c) => c.title), warnings };
    },
    async searchPerformers(query) {
      const q = clean(query, 200);
      if (!q) return { candidates: [], warnings: [] };
      const rows = await get('/performers', { q, per_page: String(PER_PAGE) });
      const candidates = rows.map(performerCandidate).filter(Boolean);
      // Match against the name and each alias separately, best mark
      // wins: joining them would demote an exact name to 'close'.
      const marked = candidates.map((c) => {
        const marks = [c.name, ...(c.aliases || [])].map((t) => matchOf(t, q));
        const match = marks.sort((a, b) => MATCH_RANK[a] - MATCH_RANK[b])[0];
        return { ...c, match };
      }).sort((a, b) => MATCH_RANK[a.match] - MATCH_RANK[b.match]).slice(0, MAX_CANDIDATES);
      return { candidates: marked, warnings: [] };
    },
    // One filmography page for a performer (3.2.7). Scenes: the
    // dedicated sub-resource. Movies: /movies filtered by the numeric
    // performer_id (distinct from scenes; the uuid sub-resource
    // answered with the scene list live). Without a numeric id the
    // sub-resource is tried and its rows type-filtered, so the tabs
    // can never show the identical list. `q` searches server-side;
    // a route that refuses it falls back to an unfiltered page the
    // caller filters, flagged searchMode:'client'. 429/auth stop.
    async performerFilmography({ providerId, numericId = null, kind = 'scene', page = 1, q = '' } = {}) {
      const id = clean(providerId === undefined || providerId === null ? null : String(providerId), 100);
      if (!id) throw new TpdbError('bad-response', 'No TPDB performer id to fetch');
      const key = kind === 'movie' ? 'movies' : 'scenes';
      const pageNum = Math.max(1, Math.min(10000, Math.floor(Number(page)) || 1));
      const query = clean(q, 200);
      const attempt = async (withQuery) => {
        const params = { per_page: String(PER_PAGE), page: String(pageNum) };
        if (withQuery && query) params.q = query;
        if (kind === 'movie' && Number.isInteger(Number(numericId)) && Number(numericId) > 0) {
          return getPage('/movies', { ...params, performer_id: String(Number(numericId)) });
        }
        return getPage(`/performers/${encodeURIComponent(id)}/${key}`, params);
      };
      let result;
      let searchMode = query ? 'server' : null;
      try {
        result = await attempt(true);
      } catch (e) {
        if (stopError(e) || !query) throw e;
        result = await attempt(false);
        searchMode = 'client';
      }
      const rows = filmographyRows({ [key]: result.rows }, {}, kind);
      return {
        kind, rows,
        total: result.total,
        page: result.page,
        perPage: PER_PAGE,
        hasMore: result.lastPage ? result.page < result.lastPage
          : result.total !== null ? result.page * PER_PAGE < result.total
            : result.rows.length >= PER_PAGE,
        searchMode,
      };
    },
    // Detail for one confirmed performer record, with the first
    // scenes/movies pages and their true totals. A filmography
    // failure (not 429/auth) keeps whatever the detail embedded.
    async performerDetail(providerId) {
      const id = clean(providerId === undefined || providerId === null ? null : String(providerId), 100);
      if (!id) throw new TpdbError('bad-response', 'No TPDB performer id to fetch');
      const body = await getRaw(`/performers/${encodeURIComponent(id)}`);
      const row = Array.isArray(body) ? body[0]
        : body && Array.isArray(body.data) ? body.data[0]
          : body && body.data && typeof body.data === 'object' ? body.data
            : body;
      const detail = performerDetail(row);
      if (!detail) throw new TpdbError('bad-response', 'TPDB sent no usable performer detail');
      for (const kind of ['scene', 'movie']) {
        const key = kind === 'scene' ? 'scenes' : 'movies';
        try {
          const page = await this.performerFilmography({
            providerId: id, numericId: detail.numericId, kind, page: 1,
          });
          if (page.rows.length || page.total === 0) detail[key] = page.rows;
          if (page.total !== null) detail.counts[key] = page.total;
          else if (page.rows.length && !detail.counts[key]) detail.counts[key] = page.rows.length;
        } catch (e) {
          if (stopError(e)) throw e;
        }
      }
      return performers.sanitiseDetail(detail) || detail;
    },
    // Sites (studios): search, detail, filmography (3.2.8). Search
    // only suggests; linking is the owner's manual confirm.
    async searchSites(query) {
      const q = clean(query, 200);
      if (!q) return { candidates: [], warnings: [] };
      const rows = await get('/sites', { q, per_page: String(PER_PAGE) });
      const candidates = rows.map(siteCandidate).filter(Boolean);
      return {
        candidates: ranked(candidates, q,
          (c) => [c.name, c.shortName].filter(Boolean).join(' ')),
        warnings: [],
      };
    },
    // Tags (genres): search only suggests; mapping a library genre
    // to a tag is the owner's manual confirm (3.2.9). Match marks
    // consider the name and each alias, best mark wins.
    async searchTags(query) {
      const q = clean(query, 200);
      if (!q) return { candidates: [], warnings: [] };
      const rows = await get('/tags', { q, per_page: String(PER_PAGE) });
      const candidates = rows.map(tagCandidate).filter(Boolean);
      const marked = candidates.map((c) => {
        const marks = [c.name, ...(c.aliases || [])].map((t) => matchOf(t, q));
        const match = marks.sort((a, b) => MATCH_RANK[a] - MATCH_RANK[b])[0];
        return { ...c, match };
      }).sort((a, b) => MATCH_RANK[a.match] - MATCH_RANK[b.match])
        .slice(0, MAX_CANDIDATES);
      return { candidates: marked, warnings: [] };
    },
    // One site filmography page: /scenes|/movies filtered by the
    // numeric site_id, the /sites/<uuid>/... sub-resource as a
    // type-filtered fallback. Distinct kinds, true totals, server
    // search with a flagged client fallback; 429/auth stop.
    async siteFilmography({ providerId, numericId = null, kind = 'scene', page = 1, q = '' } = {}) {
      const id = clean(providerId === undefined || providerId === null ? null : String(providerId), 100);
      if (!id) throw new TpdbError('bad-response', 'No TPDB site id to fetch');
      const key = kind === 'movie' ? 'movies' : 'scenes';
      const pageNum = Math.max(1, Math.min(10000, Math.floor(Number(page)) || 1));
      const query = clean(q, 200);
      const attempt = async (withQuery) => {
        const params = { per_page: String(PER_PAGE), page: String(pageNum) };
        if (withQuery && query) params.q = query;
        if (Number.isInteger(Number(numericId)) && Number(numericId) > 0) {
          return getPage(`/${key}`, { ...params, site_id: String(Number(numericId)) });
        }
        return getPage(`/sites/${encodeURIComponent(id)}/${key}`, params);
      };
      let result;
      let searchMode = query ? 'server' : null;
      try {
        result = await attempt(true);
      } catch (e) {
        if (stopError(e) || !query) throw e;
        result = await attempt(false);
        searchMode = 'client';
      }
      const rows = filmographyRows({ [key]: result.rows }, {}, kind);
      return {
        kind, rows,
        total: result.total,
        page: result.page,
        perPage: PER_PAGE,
        hasMore: result.lastPage ? result.page < result.lastPage
          : result.total !== null ? result.page * PER_PAGE < result.total
            : result.rows.length >= PER_PAGE,
        searchMode,
      };
    },
    async siteDetail(providerId) {
      const id = clean(providerId === undefined || providerId === null ? null : String(providerId), 100);
      if (!id) throw new TpdbError('bad-response', 'No TPDB site id to fetch');
      const body = await getRaw(`/sites/${encodeURIComponent(id)}`);
      const row = Array.isArray(body) ? body[0]
        : body && Array.isArray(body.data) ? body.data[0]
          : body && body.data && typeof body.data === 'object' ? body.data
            : body;
      const detail = siteDetail(row);
      if (!detail) throw new TpdbError('bad-response', 'TPDB sent no usable site detail');
      for (const kind of ['scene', 'movie']) {
        const key = kind === 'scene' ? 'scenes' : 'movies';
        try {
          const page = await this.siteFilmography({
            providerId: id, numericId: detail.numericId, kind, page: 1,
          });
          if (page.rows.length || page.total === 0) detail[key] = page.rows;
          if (page.total !== null) detail.counts[key] = page.total;
          else if (page.rows.length && !detail.counts[key]) detail.counts[key] = page.rows.length;
        } catch (e) {
          if (stopError(e)) throw e;
        }
      }
      return detail;
    },
    // One scene/movie detail by provider id (3.2.7 video page).
    async videoDetail(kind, providerId) {
      const id = clean(providerId === undefined || providerId === null ? null : String(providerId), 100);
      if (!id) throw new TpdbError('bad-response', 'No TPDB video id to fetch');
      const key = kind === 'movie' ? 'movies' : 'scenes';
      const body = await getRaw(`/${key}/${encodeURIComponent(id)}`);
      const row = Array.isArray(body) ? body[0]
        : body && Array.isArray(body.data) ? body.data[0]
          : body && body.data && typeof body.data === 'object' ? body.data
            : body;
      const detail = sceneDetail(row, kind === 'movie' ? 'movie' : 'scene');
      if (!detail) throw new TpdbError('bad-response', 'TPDB sent no usable video detail');
      return detail;
    },
  };
}

module.exports = {
  BASE_URL,
  TpdbError,
  apiKey,
  isConfigured,
  sceneCandidate,
  performerCandidate,
  performerDetail,
  sceneDetail,
  scenePerformer,
  siteCandidate,
  siteDetail,
  tagCandidate,
  backdropOf,
  posterOf,
  coverOf,
  matchOf,
  createProvider,
};
