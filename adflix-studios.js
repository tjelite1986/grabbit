'use strict';
// Adflix studio = TPDB site detail cache + local prefs (3.2.8).
//
// A studio in the library is the folder name its films sit under.
// When the owner manually confirms a TPDB site for that studio in
// the picker (exact-name suggestion only, never auto-applied), the
// sanitised site detail is cached here, in the data dir
// (`adflix-studio-cache.json`), written atomically through
// state-file.js:
//
//   { version: 1,
//     details: { <studio name>: { providerId, fetchedAt, detail } },
//     prefs:   { <studio name>: { favourite, userRating } } }
//
// `detail` carries the site logo/banner URLs, rating, short name,
// parent/network, scene/movie totals and the first filmography
// pages (front-cover rows, adflix-performers.js sanitises them).
// Unlinking drops the detail; local prefs stay. Logo/banner/row
// pictures are only ever served through the gated studio-image
// route, which checks the URL against this cache / the confirmed
// override -- never hotlinked, never an open proxy.
const stateFile = require('./state-file');
const performers = require('./adflix-performers');

const VERSION = 1;
const DETAIL_TTL_MS = 7 * 24 * 60 * 60000; // a week; manual refresh beats it

const clean = (v, max = 300) => {
  const s = typeof v === 'string' || typeof v === 'number'
    ? String(v).replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};
const httpsUrl = performers.httpsUrl;
const countOf = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 1000000 ? n : null;
};

// One TPDB site detail (tpdb.js output or a stored row) -> the
// stored shape, or null when it names no provider record.
function sanitiseDetail(detail) {
  const d = detail && typeof detail === 'object' ? detail : {};
  const providerId = d.providerId === undefined || d.providerId === null
    ? null : clean(String(d.providerId), 100);
  const name = clean(d.name, 200);
  if (!providerId || !name) return null;
  return {
    provider: 'tpdb',
    providerId,
    uuid: clean(d.uuid, 100) || (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(providerId) ? providerId : null),
    numericId: Number.isInteger(Number(d.numericId ?? d._id)) && Number(d.numericId ?? d._id) > 0
      ? Number(d.numericId ?? d._id) : null,
    slug: clean(d.slug, 200),
    name,
    shortName: clean(d.shortName || d.short_name, 100),
    url: httpsUrl(d.url),
    logoUrl: httpsUrl(d.logoUrl || d.logo),
    bannerUrl: httpsUrl(d.bannerUrl || d.banner),
    rating: performers.ratingOf(d.rating),
    parent: clean(d.parent && (d.parent.name || d.parent), 200),
    network: clean(d.network && (d.network.name || d.network), 200),
    scenes: performers.sanitiseFilmography(d.scenes, 'scene'),
    movies: performers.sanitiseFilmography(d.movies, 'movie'),
    counts: {
      scenes: countOf(d.counts && d.counts.scenes),
      movies: countOf(d.counts && d.counts.movies),
    },
    owned: {
      scenes: [...new Set((Array.isArray(d.owned?.scenes) ? d.owned.scenes : [])
        .filter((x) => typeof x === 'string' && x).slice(0, 500))],
      movies: [...new Set((Array.isArray(d.owned?.movies) ? d.owned.movies : [])
        .filter((x) => typeof x === 'string' && x).slice(0, 500))],
    },
  };
}

function sanitisePrefs(prefs) {
  const p = prefs && typeof prefs === 'object' ? prefs : {};
  const userRating = Number(p.userRating);
  return {
    favourite: p.favourite === true,
    userRating: Number.isInteger(userRating) && userRating >= 1 && userRating <= 5
      ? userRating : null,
  };
}
const prefsEmpty = (p) => !p.favourite && !p.userRating;

function normalise(parsed) {
  const out = { version: VERSION, details: {}, prefs: {} };
  if (!parsed || typeof parsed !== 'object') return out;
  for (const [name, row] of Object.entries(
    parsed.details && typeof parsed.details === 'object' ? parsed.details : {})) {
    const detail = sanitiseDetail(row && row.detail);
    if (!name || !detail) continue;
    out.details[name] = {
      providerId: detail.providerId,
      fetchedAt: clean(row.fetchedAt, 40),
      detail,
    };
  }
  for (const [name, row] of Object.entries(
    parsed.prefs && typeof parsed.prefs === 'object' ? parsed.prefs : {})) {
    const prefs = sanitisePrefs(row);
    if (name && !prefsEmpty(prefs)) out.prefs[name] = prefs;
  }
  return out;
}

function createStore(file, {
  read = (f, fallback) => stateFile.readJsonState(f, fallback),
  write = (f, value) => stateFile.writeJsonAtomic(f, value),
  now = () => Date.now(),
} = {}) {
  let cache = null;
  const load = () => {
    if (!cache) cache = normalise(read(file, null));
    return cache;
  };
  const save = () => write(file, load());
  return {
    file,
    all: () => load(),
    detail(name) {
      return load().details[name] || null;
    },
    isFresh(name, providerId, at = now()) {
      const row = load().details[name];
      if (!row || (providerId && row.providerId !== String(providerId))) return false;
      const fetched = Date.parse(row.fetchedAt || '');
      return Number.isFinite(fetched) && at - fetched < DETAIL_TTL_MS;
    },
    putDetail(name, detail, { keepFetchedAt = false } = {}) {
      const cleanDetail = sanitiseDetail(detail);
      if (!name || !cleanDetail) return null;
      const previous = load().details[name];
      const row = {
        providerId: cleanDetail.providerId,
        fetchedAt: keepFetchedAt && previous && previous.fetchedAt
          ? previous.fetchedAt : new Date(now()).toISOString(),
        detail: cleanDetail,
      };
      load().details[name] = row;
      save();
      return row;
    },
    clearDetail(name) {
      const data = load();
      if (!data.details[name]) return false;
      delete data.details[name];
      save();
      return true;
    },
    prefs: (name) => sanitisePrefs(load().prefs[name]),
    updatePrefs(name, patch) {
      if (typeof name !== 'string' || !name.trim()) return null;
      const next = sanitisePrefs({ ...sanitisePrefs(load().prefs[name]), ...(patch || {}) });
      if (prefsEmpty(next)) delete load().prefs[name];
      else load().prefs[name] = next;
      save();
      return next;
    },
  };
}

// Info table rows for a site detail/override summary: real data only.
function infoRows(detail) {
  const d = detail || {};
  const rows = [
    ['UUID', d.uuid || (/^[0-9a-f-]{36}$/i.test(String(d.providerId || '')) ? d.providerId : null)],
    ['ID', d.numericId !== null && d.numericId !== undefined ? String(d.numericId) : null],
    ['Short name', d.shortName],
    ['Parent', d.parent],
    ['Network', d.network],
    ['Site', d.url],
  ];
  return rows.filter(([, v]) => clean(v, 500))
    .map(([label, value]) => ({ label, value: clean(value, 500) }));
}

module.exports = {
  VERSION,
  DETAIL_TTL_MS,
  sanitiseDetail,
  sanitisePrefs,
  normalise,
  createStore,
  infoRows,
};
