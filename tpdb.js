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
// 3.2.6 adds the performer detail: GET /performers/<id> for a record
// the owner already confirmed, parsed just as defensively (the detail
// shape is the least certain part of the API: fields may sit at the
// top level or in `extra`, pictures under image/posters/gallery,
// sites under sites/links, filmography as scenes/movies arrays or
// only counts). When the detail carries no filmography arrays, the
// /performers/<id>/scenes and /movies sub-resources are tried once
// each; a 404 there is simply "no filmography", while a 429 or auth
// failure stops everything. The parsed detail is re-sanitised by
// adflix-performers.js before it is cached or shown.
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
    title,
    year: yearOf(date),
    date,
    studio: clean(row.site && row.site.name, 200)
      || clean(row.studio && (row.studio.name || row.studio), 200),
    plot: cleanText(row.description || row.details || row.synopsis),
    runtime: Number.isFinite(duration) && duration > 0
      ? Math.round(duration > 600 ? duration / 60 : duration)
      : null,
    genres: namesOf(row.tags, (t) => t && (t.name || t)),
    actors: namesOf(row.performers, (p) => p && (p.name || (p.parent && p.parent.name))),
    imageUrl: httpsUrl(row.image || row.poster || row.background || row.backdrop),
  };
}

// One performer row -> a picker candidate, or null.
function performerCandidate(row) {
  if (!row || typeof row !== 'object') return null;
  const providerId = row.id === undefined || row.id === null ? null : String(row.id).slice(0, 100);
  const name = clean(row.name, 200);
  if (!providerId || !name) return null;
  const extra = row.extra && typeof row.extra === 'object' ? row.extra : {};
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
    imageUrl: httpsUrl(row.image || row.poster || row.photo),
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
  for (const src of [row, extra]) {
    if (!src) continue;
    push(src.image); push(src.poster); push(src.photo); push(src.avatar);
    for (const k of ['images', 'posters', 'gallery', 'photos', 'pictures']) {
      for (const v of Array.isArray(src[k]) ? src[k] : []) push(v);
    }
  }
  return out.slice(0, performers.MAX_IMAGES);
}
function filmographyRows(row, extra, kind) {
  const filmography = (row && row.filmography) || (extra && extra.filmography) || {};
  const list = (row && row[kind === 'scene' ? 'scenes' : 'movies'])
    || filmography[kind === 'scene' ? 'scenes' : 'movies']
    || (extra && extra[kind === 'scene' ? 'scenes' : 'movies']);
  // Reuse the scene/movie candidate shaping, then keep the filmography
  // fields; rows without a title are dropped there.
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((r) => {
      const c = sceneCandidate(
        r && r.id === undefined && r.providerId !== undefined ? { ...r, id: r.providerId } : r, kind);
      return c ? {
        kind, providerId: c.providerId, title: c.title, year: c.year,
        date: c.date, studio: c.studio, imageUrl: c.imageUrl,
      } : (r && clean(r.title || r.name, 300) ? {
        kind, providerId: null, title: clean(r.title || r.name, 300),
        year: yearOf(r.year) || yearOf(dateOf(r.date)), date: dateOf(r.date),
        studio: clean(r.site && r.site.name, 200) || clean(r.studio, 200),
        imageUrl: httpsUrl(r.image || r.poster),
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
  const extra = row.extra && typeof row.extra === 'object' ? row.extra : {};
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
    name,
    bio: cleanText(pick(row, extra, ['bio', 'description', 'about', 'biography'])),
    rating: pick(row, extra, ['rating', 'score', 'average_rating']),
    aliases: namesOf(row.aliases || extra.aliases || row.aka || extra.aka,
      (a) => (typeof a === 'string' ? a : a && a.name)),
    gender: asText(pick(row, extra, ['gender', 'sex']), 60),
    birthday: dateOf(pick(row, extra, ['birthday', 'birth_date', 'date_of_birth', 'born'])),
    birthplace: asText(pick(row, extra, ['birthplace', 'birth_place', 'place_of_birth', 'born_in']), 200),
    nationality: asText(pick(row, extra, ['nationality', 'country', 'citizenship']), 100),
    ethnicity: asText(pick(row, extra, ['ethnicity', 'race']), 100),
    career,
    height: typeof heightRaw === 'number' && heightRaw > 0 ? `${Math.round(heightRaw)} cm` : asText(heightRaw, 60),
    weight: typeof weightRaw === 'number' && weightRaw > 0 ? `${Math.round(weightRaw)} kg` : asText(weightRaw, 60),
    measurements,
    hair: asText(pick(row, extra, ['hair', 'hair_color', 'hair_colour']), 100),
    eyes: asText(pick(row, extra, ['eyes', 'eye_color', 'eye_colour']), 100),
    tattoos: asText(pick(row, extra, ['tattoos', 'tattoo'])),
    piercings: asText(pick(row, extra, ['piercings', 'piercing'])),
    images: imageUrlsOf(row, extra),
    sites: pick(row, extra, ['sites', 'links', 'urls', 'socials', 'external_links', 'websites']) || [],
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

  return {
    isConfigured: () => isConfigured(env),
    // Films: scenes and movies in one picker list, each row labelled
    // with its kind. If one side fails the other still answers, with
    // the failure named in `warnings`; a rate limit or a missing key
    // stops the whole search instead of spending more requests.
    async searchFilms(query) {
      const q = clean(query, 200);
      if (!q) return { candidates: [], warnings: [] };
      const sides = [
        ['scene', '/scenes', { parse: q, per_page: String(PER_PAGE) }],
        ['movie', '/movies', { parse: q, per_page: String(PER_PAGE) }],
      ];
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
    // Detail for one confirmed performer record. The envelope may be
    // { data: {...} }, { data: [...] } or the row itself. Missing
    // filmography arrays trigger one try each at the sub-resources;
    // their 404 is "none reported", a 429/auth/not-configured stops.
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
      for (const [kind, key] of [['scene', 'scenes'], ['movie', 'movies']]) {
        if (detail[key].length) continue;
        try {
          const rows = await get(`/performers/${encodeURIComponent(id)}/${key}`,
            { per_page: String(PER_PAGE) });
          detail[key] = filmographyRows({ [key]: rows }, {}, kind);
          if (detail[key].length && !detail.counts[key]) detail.counts[key] = detail[key].length;
        } catch (e) {
          if (e instanceof TpdbError
            && ['rate-limited', 'auth', 'not-configured'].includes(e.code)) throw e;
          // 404 / unexpected shape: no filmography from this route.
        }
      }
      return performers.sanitiseDetail(detail) || detail;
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
  matchOf,
  createProvider,
};
