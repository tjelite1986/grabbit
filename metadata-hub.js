'use strict';
// Metadata Hub reader: the shared metadata service the co-hosted
// apps read persons, studios and productions from.
//
// What this module is:
//   - a read-only client. It only ever GETs from the hub API; nothing in
//     Grabbit writes to the hub.
//   - an overlay, never a replacement. Hub data is kept in its own two
//     files in the data dir and is merged into an answer when it is
//     built. The library, the confirmed overrides, the cached TPDB
//     details, covers, ratings, favourites and viewing state are never
//     rewritten from hub data, so turning the flag off returns every
//     answer to exactly what it was.
//   - optional. METADATA_HUB_URL unset means the feature does not exist.
//     Set, it is still off until the flag is turned on.
//
// Identity: a local record is tied to a hub record by an external id the
// owner already confirmed (the TPDB id of a film, performer or studio
// override) and, once resolved, by the hub's own UUID. Names never
// identify anything: a title match is only ever reported as a suggestion.
//
// Audience: every read names the audience it is for ('adult' or
// 'general'). The audience is sent to the hub, checked again on the
// answer, and is part of the cache key, so a record of one audience can
// not surface in a view of the other. A record whose audience the hub
// does not state is refused.
//
// Fallback is the design, not an error path: flag off, hub unreachable,
// a timeout, an unexpected answer or an unknown record all answer null,
// and the caller serves the local metadata it serves today. A failure
// opens a short circuit breaker so a dead hub costs one timeout, not one
// per request; a cached record is still served while the hub is down.
//
// Files (data dir):
//   metadata-hub.json        { version, enabled, links } -- the flag and
//                            the local-record -> hub-UUID links
//   metadata-hub-cache.json  { version, records } -- fetched records;
//                            disposable, rebuilt from the hub on demand
const path = require('path');
const stateFile = require('./state-file');
const { readBodyCapped } = require('./bounded');

const VERSION = 1;
const FRESH_MS = 6 * 60 * 60000; // a cached record is served as-is for 6 h
const STALE_MS = 30 * 24 * 60 * 60000; // and as a stale fallback for 30 days
const MISSING_MS = 60 * 60000; // "the hub has no such record" is remembered for 1 h
const BREAKER_MS = 60000; // after a failure the hub is left alone for a minute
const DEFAULT_TIMEOUT_MS = 5000; // a first read of a long filmography takes about 2 s on a small host
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const RESOLVE_CHUNK = 100;
const INDEX_PAGE = 5000;
const INDEX_MAX_PAGES = 40;
const MAX_RECORDS = 400;
const MAX_SUGGESTIONS = 200;
const AUDIENCES = new Set(['adult', 'general']);
const TYPES = { person: 'persons', work: 'works', studio: 'studios' };
// Sources whose facts fill a field, best first; 'manual' is the owner's
// own hand-confirmed data and outranks every external source.
const SOURCE_PRIORITY = ['manual', 'tpdb'];
// Remote pictures named by the hub are only ever taken from these hosts.
const IMAGE_HOSTS = new Set(['cdn.theporndb.net', 'thumb.theporndb.net']);

function parseBaseUrl(raw) {
  const s = String(raw == null ? '' : raw)
    .trim()
    .replace(/\/$/, '');
  if (!s || !/^https?:\/\/[a-z0-9.\-[\]:]+$/i.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.username || u.password || (u.pathname && u.pathname !== '/')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

// METADATA_HUB_ENABLED: '1'/'on'/'true' forces the flag on, '0'/'off'/
// 'false' forces it off (the rollback switch), anything else leaves the
// decision to the stored flag.
function parseEnvFlag(raw) {
  const s = String(raw == null ? '' : raw)
    .trim()
    .toLowerCase();
  if (['1', 'on', 'true', 'yes'].includes(s)) return true;
  if (['0', 'off', 'false', 'no'].includes(s)) return false;
  return null;
}

function hubImage(url) {
  if (typeof url !== 'string' || url.length > 2048) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && IMAGE_HOSTS.has(u.hostname)
      ? u.href
      : null;
  } catch {
    return null;
  }
}

const isUuid = (v) =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text = (v) =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
const dateText = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const names = (list) => [
  ...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())),
];

// --- Hub answer -> Grabbit shapes ---------------------------------------
// The mappers return plain detail-shaped objects; the caller passes them
// through the same sanitisers a TPDB answer goes through, so nothing the
// hub says reaches a page unchecked.

/** field -> { value, source, fetchedAt } by SOURCE_PRIORITY. */
function bestFacts(facts) {
  const sources = Object.keys(facts && typeof facts === 'object' ? facts : {});
  const rank = (s) => {
    const i = SOURCE_PRIORITY.indexOf(s);
    return i === -1 ? SOURCE_PRIORITY.length : i;
  };
  sources.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const out = new Map();
  for (const source of sources) {
    for (const f of Array.isArray(facts[source]) ? facts[source] : []) {
      if (!f || typeof f.field !== 'string' || f.value === null || f.value === undefined || f.value === '') continue;
      if (!out.has(f.field)) out.set(f.field, { value: f.value, source, fetchedAt: f.fetched_at || null });
    }
  }
  return out;
}

function creditRow(c) {
  const pack = c.filmography && typeof c.filmography === 'object' ? c.filmography : {};
  const meta = pack.meta && typeof pack.meta === 'object' ? pack.meta : {};
  const date = dateText(c.release_date) || dateText(c.date);
  return {
    providerId: isUuid(pack.uuid) ? pack.uuid : isUuid(c.tpdb_uuid) ? c.tpdb_uuid : null,
    hubId: isUuid(c.work_id) ? c.work_id : null,
    title: text(c.title),
    date,
    studio: text(c.studio) || text(meta.studio),
    durationMin: Number.isFinite(c.duration_s) && c.duration_s > 0 ? Math.max(1, Math.round(c.duration_s / 60)) : null,
    posterUrl: hubImage(meta.poster),
    backdropUrl: hubImage(meta.image),
    performers: names([
      ...(Array.isArray(pack.cast) ? pack.cast : []),
      ...(Array.isArray(meta.names) ? meta.names : []),
    ]),
  };
}
const newestFirst = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));

function filmographyOf(rows) {
  const scenes = [];
  const movies = [];
  for (const c of Array.isArray(rows) ? rows : []) {
    if (!c || (c.kind !== 'scene' && c.kind !== 'movie')) continue;
    const row = creditRow(c);
    if (row.title) (c.kind === 'movie' ? movies : scenes).push(row);
  }
  return { scenes: scenes.sort(newestFirst), movies: movies.sort(newestFirst) };
}

/** A hub person answer -> a performer detail for adflix-performers.sanitiseDetail. */
function personToDetail(answer, providerId) {
  const facts = bestFacts(answer.facts);
  const val = (...fields) => {
    for (const f of fields) {
      const hit = facts.get(f);
      const v = hit ? text(hit.value) : null;
      if (v) return v;
    }
    return null;
  };
  const raw = (field) => (facts.has(field) ? facts.get(field).value : null);
  const ext = Array.isArray(answer.external_ids) ? answer.external_ids : [];
  const tpdb = (type) => {
    const hit = ext.find((e) => e && e.source === 'tpdb' && e.id_type === type);
    return hit ? text(hit.external_id) : null;
  };
  let tpdbFetchedAt = 0;
  for (const f of Array.isArray(answer.facts && answer.facts.tpdb) ? answer.facts.tpdb : []) {
    const t = Date.parse((f && f.fetched_at) || '');
    if (Number.isFinite(t) && t > tpdbFetchedAt) tpdbFetchedAt = t;
  }
  const counts = raw('counts') && typeof raw('counts') === 'object' ? raw('counts') : {};
  const image = hubImage(val('image_url'));
  const rating = Number(raw('rating'));
  return {
    detail: {
      providerId,
      uuid: tpdb('uuid'),
      numericId: tpdb('numeric'),
      slug: tpdb('slug'),
      name: val('name') || text(answer.person.display_name),
      bio: val('bio'),
      rating: Number.isFinite(rating) && raw('rating') !== null ? rating : null,
      aliases: names(raw('aliases')),
      images: image ? [image] : [],
      sites: Array.isArray(raw('sites')) ? raw('sites') : [],
      ...filmographyOf(answer.credits),
      counts: { scenes: counts.scenes ?? null, movies: counts.movies ?? null },
      gender: val('gender'),
      birthday: dateText(val('birthday')),
      deathday: dateText(val('deathday')),
      astrology: val('astrology'),
      career: val('career'),
      birthplace: val('birthplace'),
      ethnicity: val('ethnicity'),
      nationality: val('nationality'),
      cupsize: val('cupsize'),
      hair: val('hair'),
      eyes: val('eyes', 'eye'),
      height: val('height'),
      weight: val('weight'),
      measurements: val('measurements'),
      tattoos: val('tattoos'),
      piercings: val('piercings'),
      fakeBoobs: val('fake_boobs'),
      sameSexOnly: val('same_sex_only'),
    },
    sourceFetchedAt: tpdbFetchedAt || null,
  };
}

/** A hub studio answer -> a site detail for adflix-studios.sanitiseDetail. */
function studioToDetail(answer, providerId) {
  const ext = Array.isArray(answer.external_ids) ? answer.external_ids : [];
  const tpdb = (type) => ext.find((e) => e && e.source === 'tpdb' && e.id_type === type) || null;
  const url = ext.map((e) => e && e.external_url).find((u) => typeof u === 'string' && /^https:\/\//.test(u)) || null;
  const counts = answer.counts && typeof answer.counts === 'object' ? answer.counts : {};
  return {
    detail: {
      providerId,
      uuid: tpdb('uuid') ? text(tpdb('uuid').external_id) : null,
      numericId: tpdb('numeric') ? text(tpdb('numeric').external_id) : null,
      name: text(answer.studio.name),
      url,
      ...filmographyOf(
        (Array.isArray(answer.works) ? answer.works : []).map((w) => ({
          ...w,
          filmography: { uuid: w.tpdb_uuid, meta: w.meta },
        })),
      ),
      counts: {
        scenes: Number.isInteger(counts.scene) ? counts.scene : null,
        movies: Number.isInteger(counts.movie) ? counts.movie : null,
      },
    },
    sourceFetchedAt: null,
  };
}

/** A hub work answer -> the few fields a film detail can borrow. */
function workToDetail(answer) {
  const w = answer.work;
  return {
    detail: {
      kind: w.kind === 'movie' ? 'movie' : 'scene',
      title: text(w.title),
      date: dateText(w.date),
      studio: text(w.studio),
      durationSec: Number.isFinite(w.duration_s) && w.duration_s > 0 ? w.duration_s : null,
      // Adult wins: a film detail only ever names cast the hub marks adult.
      performers: names(
        (Array.isArray(answer.cast) ? answer.cast : [])
          .filter((c) => c && c.audience === 'adult')
          .map((c) => c.display_name),
      ),
      genres: names((Array.isArray(answer.tags) ? answer.tags : []).map((t) => t && t.label)),
    },
    sourceFetchedAt: null,
  };
}

const httpUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
};
const MAX_IDENTITY_ROWS = 50;

/**
 * A hub identity view -> { id, displayName, memberCount, profiles } for one
 * audience, or null when the answer is not an identity of that audience.
 * A member the hub states for another audience is dropped here as well as
 * on the hub, and so is an adult account in a general view; the count is
 * of the profiles kept, never the hub's own number.
 */
function identityToDetail(answer, audience) {
  const identity = answer && answer.identity;
  if (!identity || !isUuid(identity.id)) return null;
  const rows = (list) => (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object');
  const profiles = rows(answer.members)
    .filter((m) => m.audience === audience && isUuid(m.person_id))
    .slice(0, MAX_IDENTITY_ROWS)
    .map((m) => ({
      personId: m.person_id,
      name: text(m.display_name),
      kind: text(m.kind),
      audience,
      externalIds: rows(m.external_ids)
        .filter((e) => text(e.source) && text(e.external_id))
        .slice(0, MAX_IDENTITY_ROWS)
        .map((e) => ({
          source: text(e.source),
          idType: text(e.id_type),
          externalId: text(e.external_id),
          url: httpUrl(e.external_url),
        })),
      accounts: rows(m.accounts)
        .filter((a) => text(a.platform) && text(a.account_id) && !(audience === 'general' && a.audience === 'adult'))
        .slice(0, MAX_IDENTITY_ROWS)
        .map((a) => ({
          platform: text(a.platform),
          accountId: text(a.account_id),
          url: httpUrl(a.url),
          verified: a.verified === true,
          kind: text(a.kind),
        })),
    }));
  if (!profiles.length) return null;
  return {
    id: identity.id.toLowerCase(),
    displayName: text(identity.display_name) || profiles[0].name,
    memberCount: profiles.length,
    profiles,
  };
}

const MAPPERS = { person: personToDetail, studio: studioToDetail, work: workToDetail };
const SUBJECT = { person: 'person', studio: 'studio', work: 'work' };

// --- Merging: local first --------------------------------------------------
const rowKey = (r) =>
  r.providerId ? `id:${r.providerId}` : `t:${String(r.title || '').toLowerCase()}:${r.date || r.year || ''}`;
function mergeRows(local, hub) {
  const out = [...(local || [])];
  const seen = new Set(out.map(rowKey));
  for (const r of hub || []) {
    const k = rowKey(r);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(r);
    }
  }
  return out;
}
const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/**
 * A sanitised local detail and a sanitised hub detail -> the detail a page
 * shows. Every field the local detail carries wins; the hub only fills
 * what is missing and adds filmography rows the local detail does not
 * list. With one side missing the other is returned unchanged.
 */
function mergeDetail(local, hub) {
  if (!hub) return local || null;
  if (!local) return hub;
  const out = { ...local };
  for (const [k, v] of Object.entries(hub)) {
    if (['scenes', 'movies', 'counts', 'owned', 'images', 'provider', 'providerId'].includes(k)) continue;
    if (empty(out[k]) && !empty(v)) out[k] = v;
  }
  out.scenes = mergeRows(local.scenes, hub.scenes);
  out.movies = mergeRows(local.movies, hub.movies);
  if (Array.isArray(local.images) || Array.isArray(hub.images)) {
    out.images = [...new Set([...(local.images || []), ...(hub.images || [])])];
  }
  out.counts = {
    scenes: (local.counts && local.counts.scenes) ?? (hub.counts && hub.counts.scenes) ?? null,
    movies: (local.counts && local.counts.movies) ?? (hub.counts && hub.counts.movies) ?? null,
  };
  return out;
}

// --- Title suggestions -------------------------------------------------------
/**
 * Unlinked library films against the hub's title index -> one-to-one
 * suggestions. `match` is { titleVariants, titleMatch } from
 * adflix-performers.js, so a suggestion follows exactly the rule the
 * "owned" badge follows (exact normalised title, years must not
 * disagree). A film that matches several works, or a work that matches
 * several films, is counted as ambiguous and not suggested.
 */
function suggestByTitle(films, index, match) {
  const byVariant = new Map();
  for (const film of films) {
    const titles = [film.title, ...(Array.isArray(film.titles) ? film.titles : [])].filter(Boolean);
    for (const t of titles) {
      for (const v of match.titleVariants(t, { studio: film.studio, actors: film.actors })) {
        if (!byVariant.has(v)) byVariant.set(v, new Set());
        byVariant.get(v).add(film);
      }
    }
  }
  const perFilm = new Map();
  const perWork = new Map();
  for (const w of index) {
    const row = {
      kind: w.kind,
      providerId: w.tpdb_uuid || null,
      title: w.title,
      date: dateText(w.release_date),
      year: w.release_date ? Number(String(w.release_date).slice(0, 4)) || null : null,
      studio: w.studio || null,
    };
    const candidates = new Set();
    for (const v of match.titleVariants(row.title, { studio: row.studio })) {
      for (const film of byVariant.get(v) || []) candidates.add(film);
    }
    for (const film of candidates) {
      if (!match.titleMatch(row, film)) continue;
      if (!perFilm.has(film.id)) perFilm.set(film.id, []);
      perFilm.get(film.id).push(w);
      perWork.set(w.id, (perWork.get(w.id) || 0) + 1);
    }
  }
  const suggested = [];
  let ambiguous = 0;
  for (const film of films) {
    const hits = perFilm.get(film.id);
    if (!hits) continue;
    if (hits.length !== 1 || perWork.get(hits[0].id) !== 1) {
      ambiguous++;
      continue;
    }
    const w = hits[0];
    suggested.push({
      filmId: film.id,
      title: film.title,
      hubId: w.id,
      hubTitle: w.title,
      kind: w.kind,
      date: dateText(w.release_date),
      studio: w.studio || null,
      tpdbId: w.tpdb_uuid || null,
    });
  }
  return { suggested, ambiguous };
}

// --- Stored state -----------------------------------------------------------
function normaliseState(parsed) {
  const p = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const links = { films: {}, performers: {}, studios: {} };
  for (const bucket of Object.keys(links)) {
    const src = p.links && typeof p.links === 'object' && p.links[bucket];
    for (const [name, link] of Object.entries(src && typeof src === 'object' ? src : {})) {
      if (link && isUuid(link.hubId) && typeof link.key === 'string' && link.key) {
        links[bucket][name] = { hubId: link.hubId, key: link.key.slice(0, 300), at: Number(link.at) || 0 };
      }
    }
  }
  return { version: VERSION, enabled: p.enabled === true, links, syncedAt: Number(p.syncedAt) || null };
}
function normaliseCache(parsed) {
  const p = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const records = {};
  if (p.version === VERSION && p.records && typeof p.records === 'object') {
    for (const [key, r] of Object.entries(p.records)) {
      if (!r || typeof r !== 'object' || !Number.isFinite(r.at)) continue;
      if (r.missing === true) records[key] = { at: r.at, missing: true };
      else if (isUuid(r.hubId) && AUDIENCES.has(r.audience) && r.detail && typeof r.detail === 'object') {
        records[key] = {
          at: r.at,
          hubId: r.hubId,
          audience: r.audience,
          detail: r.detail,
          sourceFetchedAt: Number(r.sourceFetchedAt) || null,
        };
      }
    }
  }
  return { version: VERSION, records };
}

/**
 * createHub({ baseUrl, token, generalToken, dir, envFlag, timeoutMs, fetchImpl, now, log })
 * baseUrl/envFlag are the raw environment values.
 */
function createHub({
  baseUrl = null,
  token = null,
  generalToken = null,
  dir,
  envFlag = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = (...a) => fetch(...a),
  now = () => Date.now(),
  log = (msg) => console.warn(msg),
  read = (f, fallback) => stateFile.readJsonState(f, fallback),
  write = (f, value) => stateFile.writeJsonAtomic(f, value),
} = {}) {
  const base = parseBaseUrl(baseUrl);
  const forced = parseEnvFlag(envFlag);
  // The hub's read token (Metadata Hub 1.1). Sent only to the configured
  // origin; get() never follows a redirect, so it cannot travel further.
  // Anything that is not one printable word is ignored, never sent.
  const word = (t) => (typeof t === 'string' && /^[\x21-\x7e]{1,300}$/.test(t.trim()) ? t.trim() : null);
  const headersWith = (b) => (b ? { accept: 'application/json', authorization: `Bearer ${b}` } : { accept: 'application/json' });
  const requestHeaders = headersWith(word(token));
  // General reads have a client of their own (the hub pins each client to
  // one audience). Without it no general read is sent at all: the 18+
  // token never travels on a general request, and the other way round.
  const generalBearer = word(generalToken);
  const generalHeaders = headersWith(generalBearer);
  const isGeneral = (pathAndQuery) => /[?&]audience=general(&|$)/.test(pathAndQuery);
  const file = path.join(dir, 'metadata-hub.json');
  const cacheFile = path.join(dir, 'metadata-hub-cache.json');
  const timeout = Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 30000) : DEFAULT_TIMEOUT_MS;
  let state = null;
  let cache = null;
  let downUntil = 0;
  let lastError = null;
  let lastOkAt = null;
  let lastLogAt = 0;
  const inFlight = new Map();
  const stats = { requests: 0, cacheHits: 0, staleServed: 0, failures: 0 };

  const loadState = () => state || (state = normaliseState(read(file, null)));
  const loadCache = () => cache || (cache = normaliseCache(read(cacheFile, null)));
  const saveState = () => write(file, loadState());
  const saveCache = () => {
    const records = loadCache().records;
    const keys = Object.keys(records);
    if (keys.length > MAX_RECORDS) {
      keys.sort((a, b) => records[a].at - records[b].at);
      for (const k of keys.slice(0, keys.length - MAX_RECORDS)) delete records[k];
    }
    try {
      write(cacheFile, loadCache());
    } catch (e) {
      // The cache is disposable: a failed write costs a refetch, nothing else.
      log(`[metadata-hub] cache not saved: ${e.message}`);
    }
  };

  const configured = () => !!base;
  const enabled = () => configured() && (forced === null ? loadState().enabled : forced);

  function fail(why) {
    stats.failures++;
    lastError = { at: now(), message: why };
    downUntil = now() + BREAKER_MS;
    if (now() - lastLogAt > 30000) {
      lastLogAt = now();
      log(`[metadata-hub] falling back to local metadata: ${why}`);
    }
  }

  // Why a request failed, for the log and the status route. Node's fetch
  // says only "fetch failed"; the cause carries the errno name.
  const reasonOf = (e) =>
    e && e.name === 'TimeoutError'
      ? `timeout after ${timeout} ms`
      : `${String((e && e.message) || e)}${e && e.cause && e.cause.code ? ` (${e.cause.code})` : ''}`.slice(0, 200);

  // One GET. Resolves { status, body } for 200/404, throws on anything
  // else; never follows a redirect and never reads an unbounded body.
  async function get(pathAndQuery) {
    const general = isGeneral(pathAndQuery);
    if (general && !generalBearer) return { status: 404, body: null };
    stats.requests++;
    const res = await fetchImpl(`${base}${pathAndQuery}`, {
      method: 'GET',
      redirect: 'error',
      headers: general ? generalHeaders : requestHeaders,
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status === 404) {
      if (res.body) res.body.cancel().catch(() => {});
      return { status: 404, body: null };
    }
    if (res.status !== 200) {
      if (res.body) res.body.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    // Capped while reading: the read stops once the cap is passed.
    const buf = await readBodyCapped(res, MAX_BODY_BYTES);
    const body = JSON.parse(buf.toString('utf8'));
    if (!body || typeof body !== 'object') throw new Error('unexpected answer shape');
    lastOkAt = now();
    return { status: 200, body };
  }

  const cacheKey = (type, source, externalId, audience) => `${audience}:${type}:${source}:${externalId}`;
  const publicRecord = (r, stale) =>
    r && !r.missing
      ? {
          hubId: r.hubId,
          audience: r.audience,
          detail: r.detail,
          fetchedAt: new Date(r.at).toISOString(),
          sourceFetchedAt: r.sourceFetchedAt,
          stale,
        }
      : null;

  async function load(type, source, externalId, audience, key) {
    let got;
    try {
      const q = `?audience=${audience}${type === 'person' ? '&pack=filmography' : ''}`;
      got = await get(
        `/api/${TYPES[type]}/by-external/${encodeURIComponent(source)}/${encodeURIComponent(externalId)}${q}`,
      );
      if (got.status === 200) {
        const subject = got.body[SUBJECT[type]];
        if (!subject || !isUuid(subject.id)) throw new Error('unexpected answer shape');
        // The audience is checked here as well as asked for: an older API
        // build ignores the parameter, and its answer must not be trusted.
        if (subject.audience !== audience) throw new Error(`the hub did not confirm the ${audience} audience`);
        const mapped = MAPPERS[type](got.body, externalId);
        loadCache().records[key] = {
          at: now(),
          hubId: subject.id,
          audience,
          detail: mapped.detail,
          sourceFetchedAt: mapped.sourceFetchedAt,
        };
      } else {
        loadCache().records[key] = { at: now(), missing: true };
      }
    } catch (e) {
      fail(reasonOf(e));
      return null;
    }
    saveCache();
    return loadCache().records[key];
  }

  /**
   * The hub record behind an external id, or null (always meaning "use
   * the local metadata"). A fresh cached record answers at once; a stale
   * one answers at once too and is refreshed in the background; only a
   * record never seen before waits for the hub, for at most the timeout.
   */
  async function record(type, externalId, audience, { source = 'tpdb' } = {}) {
    if (!enabled() || !TYPES[type] || !AUDIENCES.has(audience)) return null;
    const id = text(externalId);
    if (!id || id.length > 300) return null;
    const key = cacheKey(type, source, id, audience);
    return cached(key, () => load(type, source, id, audience, key));
  }

  // The cache rules every read shares: fresh answers at once, stale
  // answers at once and refreshes behind, unseen waits for `loader`
  // unless the breaker is open. One request per key at a time.
  async function cached(key, loader) {
    const hit = loadCache().records[key];
    const age = hit ? now() - hit.at : Infinity;
    if (hit && age < (hit.missing ? MISSING_MS : FRESH_MS)) {
      stats.cacheHits++;
      return publicRecord(hit, false);
    }
    const refresh = () => {
      if (now() < downUntil) return Promise.resolve(null);
      if (!inFlight.has(key)) {
        inFlight.set(
          key,
          loader().finally(() => inFlight.delete(key)),
        );
      }
      return inFlight.get(key);
    };
    if (hit && !hit.missing && age < STALE_MS) {
      stats.staleServed++;
      refresh().catch(() => null);
      return publicRecord(hit, true);
    }
    const loaded = await refresh();
    return publicRecord(loaded, false);
  }

  async function loadIdentity(source, externalId, audience, key) {
    let rec = { at: now(), missing: true };
    try {
      const lookup = `${source}:${externalId}`;
      const got = await get(`/api/v1/identities/resolve?${new URLSearchParams({ audience, key: lookup })}`);
      // A 404 is a hub without identities (before 1.2): remembered as missing.
      if (got.status === 200) {
        const map = got.body.identities;
        if (!map || typeof map !== 'object') throw new Error('unexpected answer shape');
        const hit = map[lookup];
        if (hit) {
          if (!isUuid(hit.identity_id)) throw new Error('unexpected answer shape');
          const view = await get(`/api/v1/identities/${hit.identity_id}?audience=${audience}`);
          if (view.status === 200) {
            const detail = identityToDetail(view.body, audience);
            if (!detail) throw new Error(`the hub did not confirm an ${audience} identity`);
            if (detail.id !== hit.identity_id.toLowerCase()) throw new Error('the hub answered with another identity');
            rec = { at: now(), hubId: detail.id, audience, detail, sourceFetchedAt: null };
          }
        }
      }
    } catch (e) {
      // A token that may not read identities must not pause the record
      // reads that do work: remembered as missing, the breaker stays shut.
      if (!/^HTTP 40[13]$/.test(String(e && e.message))) {
        fail(reasonOf(e));
        return null;
      }
      rec = { at: now(), missing: true };
    }
    loadCache().records[key] = rec;
    saveCache();
    return rec;
  }

  const identityKey = (audience, source, externalId) => {
    const src = text(source);
    const id = text(externalId);
    if (!enabled() || !AUDIENCES.has(audience) || !src || !id) return null;
    if (!/^[a-z0-9._-]{1,60}$/i.test(src) || id.length > 300) return null;
    return { src, id, key: cacheKey('identity', src, id, audience) };
  };

  /**
   * The person identity (the canonical "Mecloud ID") behind an external id
   * or a verified account, with its profiles of this audience:
   * { id, displayName, memberCount, profiles: [{ personId, name, kind,
   * audience, externalIds, accounts }] }, or null. Read-only and cached
   * exactly like record(); nothing local is linked or merged from it.
   */
  async function identity(audience, source, externalId) {
    const k = identityKey(audience, source, externalId);
    if (!k) return null;
    const rec = await cached(k.key, () => loadIdentity(k.src, k.id, audience, k.key));
    return rec ? rec.detail : null;
  }

  // Identity references for a list: many keys, one request per REF_CHUNK.
  // Kept in memory only (a list of thousands must not push the record
  // cache out), with the same freshness rules as a record.
  const refs = new Map();
  const REF_CHUNK = 100;
  const MAX_REFS = 20000;
  const refKey = (audience, key) => `${audience}|${key}`;
  const refsInFlight = new Map();

  /**
   * The Mecloud ID behind each of many keys ("source:id") of one audience:
   * Map key -> { id, profileCount }, holding only the keys the hub knows.
   * profileCount is the hub's count of profiles of this audience. Read-only;
   * a hub that is off, down, without identities or without a token for this
   * audience yields an empty map, never an error. Nothing local is linked.
   */
  async function identityRefs(audience, keys) {
    const out = new Map();
    if (!enabled() || !AUDIENCES.has(audience) || !Array.isArray(keys)) return out;
    if (audience === 'general' && !generalBearer) return out;
    const wanted = [...new Set(keys.filter((k) => typeof k === 'string' && /^[a-z0-9._-]{1,60}:[^\s&]{1,200}$/i.test(k)))].slice(0, 2000);
    const todo = [];
    for (const k of wanted) {
      const hit = refs.get(refKey(audience, k));
      if (hit && now() - hit.at < (hit.ref ? FRESH_MS : MISSING_MS)) {
        if (hit.ref) out.set(k, hit.ref);
      } else todo.push(k);
    }
    for (let i = 0; i < todo.length && now() >= downUntil; i += REF_CHUNK) {
      const chunk = todo.slice(i, i + REF_CHUNK);
      const flightKey = `${audience}|${chunk.join(',')}`;
      if (!refsInFlight.has(flightKey)) {
        refsInFlight.set(flightKey, loadRefs(audience, chunk).finally(() => refsInFlight.delete(flightKey)));
      }
      const got = await refsInFlight.get(flightKey);
      if (!got) break;
      for (const k of chunk) if (got.get(k)) out.set(k, got.get(k));
    }
    return out;
  }

  async function loadRefs(audience, chunk) {
    const q = new URLSearchParams({ audience });
    for (const k of chunk) q.append('key', k);
    let map = null;
    try {
      const got = await get(`/api/v1/identities/resolve?${q}`);
      // A 404 is a hub without identities (before 1.2): every key is unknown.
      map = got.status === 200 ? got.body.identities : {};
      if (!map || typeof map !== 'object') throw new Error('unexpected answer shape');
    } catch (e) {
      if (!/^HTTP 40[13]$/.test(String(e && e.message))) {
        fail(reasonOf(e));
        return null;
      }
      map = {};
    }
    const out = new Map();
    for (const k of chunk) {
      const hit = map[k];
      const ref = hit && isUuid(hit.identity_id)
        ? { id: hit.identity_id.toLowerCase(), profileCount: Number.isInteger(hit.member_count) && hit.member_count > 0 ? hit.member_count : 1 }
        : null;
      if (refs.size >= MAX_REFS) refs.clear();
      refs.set(refKey(audience, k), { at: now(), ref });
      out.set(k, ref);
    }
    return out;
  }

  /** The cached identity only: never waits, never calls the hub. */
  function peekIdentity(audience, source, externalId) {
    const k = identityKey(audience, source, externalId);
    const hit = k ? loadCache().records[k.key] : null;
    return hit && !hit.missing && now() - hit.at < STALE_MS ? hit.detail : null;
  }

  /** The cached record only: never waits, never calls the hub. */
  function peek(type, externalId, audience, { source = 'tpdb' } = {}) {
    if (!enabled() || !AUDIENCES.has(audience)) return null;
    const hit = loadCache().records[cacheKey(type, source, text(externalId) || '', audience)];
    if (!hit || hit.missing || now() - hit.at >= STALE_MS) return null;
    return publicRecord(hit, now() - hit.at >= FRESH_MS);
  }

  /**
   * Many external ids -> hub ids in as few calls as possible.
   * keys: { person: [externalId], work: [...], studio: [...] } (TPDB ids).
   * -> { person: Map(externalId -> { id, ... }), work: Map, studio: Map },
   * or null when the hub could not be asked.
   */
  async function resolve(keys, audience) {
    if (!enabled() || !AUDIENCES.has(audience) || now() < downUntil) return null;
    const all = [];
    for (const type of Object.keys(TYPES)) {
      for (const id of new Set((keys[type] || []).map(text).filter(Boolean))) all.push([type, id]);
    }
    const out = { person: new Map(), work: new Map(), studio: new Map() };
    try {
      for (let i = 0; i < all.length; i += RESOLVE_CHUNK) {
        const q = new URLSearchParams({ audience });
        for (const [type, id] of all.slice(i, i + RESOLVE_CHUNK)) q.append(type, `tpdb:${id}`);
        const got = await get(`/api/resolve?${q}`);
        if (got.status !== 200) throw new Error('the hub API has no /api/resolve (update the hub API first)');
        for (const type of Object.keys(TYPES)) {
          const bucket = got.body[TYPES[type]];
          for (const [key, hit] of Object.entries(bucket && typeof bucket === 'object' ? bucket : {})) {
            if (hit && isUuid(hit.id) && hit.audience === audience && key.startsWith('tpdb:')) {
              out[type].set(key.slice(5), hit);
            }
          }
        }
      }
    } catch (e) {
      fail(reasonOf(e));
      return null;
    }
    return out;
  }

  /** The hub's whole title index for one audience (paged), or null. */
  async function worksIndex(audience) {
    if (!enabled() || !AUDIENCES.has(audience) || now() < downUntil) return null;
    const rows = [];
    try {
      let after = '';
      for (let page = 0; page < INDEX_MAX_PAGES; page++) {
        const got = await get(
          `/api/works/index?audience=${audience}&limit=${INDEX_PAGE}${after ? `&after=${after}` : ''}`,
        );
        if (got.status !== 200 || !Array.isArray(got.body.works))
          throw new Error('the hub API has no /api/works/index');
        for (const w of got.body.works) {
          if (w && isUuid(w.id) && w.audience === audience && typeof w.title === 'string') rows.push(w);
        }
        if (!isUuid(got.body.next)) break;
        after = got.body.next;
      }
    } catch (e) {
      fail(reasonOf(e));
      return null;
    }
    return rows;
  }

  /**
   * Match the library against the hub and store the links.
   * library: { films: [{ id, title, titles, year, date, studio, actors,
   *   override: { providerId, kind } | null }],
   *   performers: [{ name, providerId }], studios: [{ name, providerId }] }
   * Links come from confirmed external ids only. Films without one are
   * compared by title and reported as suggestions; nothing is linked or
   * changed from a suggestion.
   */
  async function sync(library, audience, match) {
    if (!enabled()) return { ok: false, error: 'The Metadata Hub integration is off' };
    downUntil = 0; // an explicit sync is the owner asking: try the hub now
    const films = Array.isArray(library.films) ? library.films : [];
    const linkedFilms = films.filter((f) => f.override && f.override.providerId);
    const resolved = await resolve(
      {
        work: linkedFilms.map((f) => f.override.providerId),
        person: (library.performers || []).map((p) => p.providerId),
        studio: (library.studios || []).map((s) => s.providerId),
      },
      audience,
    );
    if (!resolved)
      return { ok: false, error: `The Metadata Hub did not answer: ${lastError ? lastError.message : 'unknown'}` };
    const at = now();
    const links = { films: {}, performers: {}, studios: {} };
    const link = (bucket, name, map, providerId) => {
      const hit = map.get(String(providerId));
      if (hit) links[bucket][name] = { hubId: hit.id, key: `tpdb:${providerId}`, at };
      return !!hit;
    };
    const report = {
      films: { total: films.length, withExternalId: linkedFilms.length, linked: 0, notInHub: [] },
      performers: { withExternalId: (library.performers || []).length, linked: 0, notInHub: [] },
      studios: { withExternalId: (library.studios || []).length, linked: 0, notInHub: [] },
    };
    for (const f of linkedFilms) {
      if (link('films', f.id, resolved.work, f.override.providerId)) report.films.linked++;
      else report.films.notInHub.push(f.id);
    }
    for (const p of library.performers || []) {
      if (link('performers', p.name, resolved.person, p.providerId)) report.performers.linked++;
      else report.performers.notInHub.push(p.name);
    }
    for (const s of library.studios || []) {
      if (link('studios', s.name, resolved.studio, s.providerId)) report.studios.linked++;
      else report.studios.notInHub.push(s.name);
    }
    loadState().links = links;
    loadState().syncedAt = at;
    saveState();
    const unlinked = films.filter((f) => !links.films[f.id]);
    report.films.suggested = [];
    report.films.ambiguous = 0;
    report.films.suggestionsAvailable = false;
    if (match && unlinked.length) {
      const index = await worksIndex(audience);
      if (index) {
        const linkedHubIds = new Set(Object.values(links.films).map((l) => l.hubId));
        const s = suggestByTitle(
          unlinked,
          index.filter((w) => !linkedHubIds.has(w.id)),
          match,
        );
        report.films.suggestionsAvailable = true;
        report.films.suggestedTotal = s.suggested.length;
        report.films.suggested = s.suggested.slice(0, MAX_SUGGESTIONS);
        report.films.ambiguous = s.ambiguous;
        report.films.hubWorks = index.length;
      }
    }
    report.films.unmatched = unlinked.length - (report.films.suggestedTotal || 0) - report.films.ambiguous;
    return { ok: true, syncedAt: new Date(at).toISOString(), report };
  }

  /**
   * The hub UUID stored for a local record, or null. `providerId` is the
   * external id the local record carries now: a link made for another id
   * (the owner re-confirmed a different record) no longer applies.
   */
  function linkOf(bucket, name, providerId) {
    if (!enabled()) return null;
    const link = (loadState().links[bucket] || {})[name];
    return link && link.key === `tpdb:${providerId}` ? link.hubId : null;
  }

  function setEnabled(value) {
    if (!configured())
      return { ok: false, status: 409, error: 'METADATA_HUB_URL is not set in the server environment' };
    if (forced !== null && forced !== !!value) {
      return {
        ok: false,
        status: 409,
        error: `METADATA_HUB_ENABLED forces the integration ${forced ? 'on' : 'off'}; change the environment instead`,
      };
    }
    loadState().enabled = !!value;
    saveState();
    downUntil = 0;
    return { ok: true };
  }

  /** Drop the fetched records, and with { links: true } the links too. */
  function reset({ links = false } = {}) {
    loadCache().records = {};
    saveCache();
    if (links) {
      loadState().links = { films: {}, performers: {}, studios: {} };
      loadState().syncedAt = null;
      saveState();
    }
    downUntil = 0;
    lastError = null;
    return { ok: true };
  }

  async function ping() {
    if (!configured()) return { reachable: false, features: [] };
    try {
      const got = await get('/api/health');
      if (got.status !== 200 || got.body.status !== 'ok') throw new Error('unexpected health answer');
      downUntil = 0;
      return {
        reachable: true,
        features: Array.isArray(got.body.features) ? got.body.features.filter((f) => typeof f === 'string') : [],
      };
    } catch (e) {
      fail(reasonOf(e));
      return { reachable: false, features: [] };
    }
  }

  function status() {
    const s = loadState();
    const records = Object.values(loadCache().records);
    return {
      configured: configured(),
      enabled: enabled(),
      flag: forced === null ? 'stored' : 'environment',
      storedFlag: s.enabled,
      breakerOpen: now() < downUntil,
      lastOkAt: lastOkAt ? new Date(lastOkAt).toISOString() : null,
      lastError: lastError ? { at: new Date(lastError.at).toISOString(), message: lastError.message } : null,
      syncedAt: s.syncedAt ? new Date(s.syncedAt).toISOString() : null,
      links: {
        films: Object.keys(s.links.films).length,
        performers: Object.keys(s.links.performers).length,
        studios: Object.keys(s.links.studios).length,
      },
      cache: { records: records.filter((r) => !r.missing).length, missing: records.filter((r) => r.missing).length },
      stats: { ...stats },
    };
  }

  return {
    configured,
    enabled,
    record,
    peek,
    identity,
    peekIdentity,
    identityRefs,
    resolve,
    worksIndex,
    sync,
    linkOf,
    setEnabled,
    reset,
    ping,
    status,
    file,
    cacheFile,
  };
}

module.exports = {
  VERSION,
  FRESH_MS,
  STALE_MS,
  MISSING_MS,
  BREAKER_MS,
  DEFAULT_TIMEOUT_MS,
  IMAGE_HOSTS,
  parseBaseUrl,
  parseEnvFlag,
  hubImage,
  bestFacts,
  personToDetail,
  studioToDetail,
  workToDetail,
  identityToDetail,
  mergeDetail,
  suggestByTitle,
  normaliseState,
  normaliseCache,
  createHub,
};
