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
// Rate limits are respected by stopping: a 429 is surfaced as
// `rate-limited` and never retried in a loop. One search is at most
// two requests (scenes + movies for a film), each with a timeout,
// through safeFetch so redirects cannot leave the public internet
// check behind.
const { safeFetch } = require('./url-guard');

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
    birthday: dateOf(row.birthday || row.birth_date || extra.birthday),
    nationality: clean(row.nationality || extra.nationality, 100),
    imageUrl: httpsUrl(row.image || row.poster || row.photo),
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
  async function get(pathname, params) {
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
    let body;
    try {
      body = await res.json();
    } catch {
      throw new TpdbError('bad-response', 'TPDB sent an unreadable answer');
    }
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
  };
}

module.exports = {
  BASE_URL,
  TpdbError,
  apiKey,
  isConfigured,
  sceneCandidate,
  performerCandidate,
  matchOf,
  createProvider,
};
