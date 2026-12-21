'use strict';
// Adflix performer detail cache, local prefs and page shaping (3.2.6).
//
// The film library stays read-only. Everything the richer performer
// pages need beyond the library lives in one additive JSON file in the
// data dir (`adflix-performer-cache.json`), written atomically through
// state-file.js like every other Grabbit state file:
//
//   { version: 1,
//     details: { <cast name>: { providerId, fetchedAt, detail } },
//     prefs:   { <cast name>: { favourite, following, userRating,
//                               primaryImage } } }
//
// `detail` is the sanitised TPDB performer detail (tpdb.js parses the
// wire shape; this module re-sanitises on the way in and out, because
// neither the network answer nor a hand-edited file is trusted).
// `prefs` is purely local owner state: favourite/follow, the owner's
// own star rating, and the chosen primary picture. A primary picture
// is a key, never a path: 'nfo', 'actors', or 'tpdb:<https url>' where
// the url must be one the confirmed override / cached detail named --
// the server validates that before storing, so this file can never
// turn the image route into an open proxy.
//
// Owned matching is exact only, by design: a TPDB filmography row is
// "in your library" when a listed film's confirmed override carries
// the same provider id (and kind, when both sides name one), or when
// the normalised titles are exactly equal and the years do not
// disagree (both known and different = no match). No fuzzy matching,
// no substring matching: a wrong "owned" badge is worse than a
// missing one.
const stateFile = require('./state-file');

const VERSION = 1;
const DETAIL_TTL_MS = 7 * 24 * 60 * 60000; // a week; manual refresh beats it
const MAX_IMAGES = 40;
const MAX_SITES = 60;
const MAX_FILMOGRAPHY = 500;

const clean = (v, max = 300) => {
  const s = typeof v === 'string' || typeof v === 'number'
    ? String(v).replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};
const cleanText = (v, max = 4000) => {
  const s = typeof v === 'string'
    ? v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};
const httpsUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password
      ? u.toString() : null;
  } catch { return null; }
};
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
const yearOf = (v) => {
  const m = /^(\d{4})/.exec(String(v || ''));
  const y = m ? Number(m[1]) : Number(v);
  return Number.isInteger(y) && y >= 1900 && y <= 2100 ? y : null;
};
// A 0-5 rating (TPDB reports e.g. 4.6, or a 0-100 score on some rows:
// >5 up to 100 is read as a percentage of five stars). Anything else
// is unknown, never invented.
const ratingOf = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n <= 5) return Math.round(n * 10) / 10;
  if (n <= 100) return Math.round((n / 20) * 10) / 10;
  return null;
};
const countOf = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 1000000 ? n : null;
};
const namesOf = (list, max = 30) => {
  const out = [];
  for (const row of Array.isArray(list) ? list : []) {
    const name = clean(typeof row === 'string' ? row : row && row.name, 200);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= max) break;
  }
  return out;
};

// External sites: https only, no credentials in the URL, deduped by
// URL. The label is the reported name or the host -- never invented
// beyond that.
function sanitiseSites(list) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(list) ? list : []) {
    const raw = typeof row === 'string' ? row : row && (row.url || row.href || row.link);
    const url = httpsUrl(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const name = clean(row && (row.name || row.label || row.site), 120)
      || new URL(url).hostname.replace(/^www\./, '');
    out.push({ name, url });
    if (out.length >= MAX_SITES) break;
  }
  return out;
}

function sanitiseFilmography(list, kind) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(list) ? list : []) {
    if (!row || typeof row !== 'object') continue;
    const title = clean(row.title || row.name, 300);
    if (!title) continue;
    const providerId = row.providerId === undefined || row.providerId === null
      ? (row.id === undefined || row.id === null ? null : clean(String(row.id), 100))
      : clean(String(row.providerId), 100);
    const key = providerId ? `${kind}:${providerId}` : `${kind}:${title.toLowerCase()}:${row.year || row.date || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const date = dateOf(row.date || row.release_date);
    out.push({
      kind,
      providerId,
      title,
      year: yearOf(row.year) || yearOf(date),
      date,
      studio: clean(row.studio && (row.studio.name || row.studio), 200)
        || clean(row.site && (row.site.name || row.site), 200),
      imageUrl: httpsUrl(row.imageUrl || row.image || row.poster || row.background),
    });
    if (out.length >= MAX_FILMOGRAPHY) break;
  }
  return out;
}

const INFO_FIELDS = [
  'gender', 'birthday', 'birthplace', 'nationality', 'ethnicity',
  'career', 'height', 'weight', 'measurements', 'hair', 'eyes',
  'tattoos', 'piercings',
];

// One performer detail (tpdb.js output or a stored row) -> the stored
// shape, or null when it names no provider record. Unknown fields are
// dropped; missing fields stay null/absent, never filled in.
function sanitiseDetail(detail) {
  const d = detail && typeof detail === 'object' ? detail : {};
  const providerId = d.providerId === undefined || d.providerId === null
    ? null : clean(String(d.providerId), 100);
  const name = clean(d.name, 200);
  if (!providerId || !name) return null;
  const out = {
    provider: 'tpdb',
    providerId,
    name,
    bio: cleanText(d.bio || d.description),
    rating: ratingOf(d.rating),
    aliases: namesOf(d.aliases),
    images: [],
    sites: sanitiseSites(d.sites),
    scenes: sanitiseFilmography(d.scenes, 'scene'),
    movies: sanitiseFilmography(d.movies, 'movie'),
    counts: {
      scenes: countOf(d.counts && d.counts.scenes),
      movies: countOf(d.counts && d.counts.movies),
    },
  };
  for (const f of INFO_FIELDS) {
    out[f] = f === 'birthday' ? dateOf(d[f]) : clean(d[f], 300);
  }
  const seen = new Set();
  for (const raw of Array.isArray(d.images) ? d.images : []) {
    const url = httpsUrl(typeof raw === 'string' ? raw : raw && (raw.url || raw.src || raw.image));
    if (url && !seen.has(url)) { seen.add(url); out.images.push(url); }
    if (out.images.length >= MAX_IMAGES) break;
  }
  if (!out.images.length && httpsUrl(d.imageUrl)) out.images.push(httpsUrl(d.imageUrl));
  return out;
}

function sanitisePrefs(prefs) {
  const p = prefs && typeof prefs === 'object' ? prefs : {};
  const userRating = Number(p.userRating);
  const primary = typeof p.primaryImage === 'string' ? p.primaryImage : null;
  return {
    favourite: p.favourite === true,
    following: p.following === true,
    userRating: Number.isInteger(userRating) && userRating >= 1 && userRating <= 5
      ? userRating : null,
    primaryImage: primary === 'nfo' || primary === 'actors'
      || (primary && primary.startsWith('tpdb:') && httpsUrl(primary.slice(5)))
      ? primary : null,
  };
}
const prefsEmpty = (p) => !p.favourite && !p.following && !p.userRating && !p.primaryImage;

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
      const row = load().details[name];
      return row || null;
    },
    // Fresh = cached, for the same provider record the owner confirmed,
    // and inside the TTL. A re-confirm to a different record makes the
    // old detail stale at once.
    isFresh(name, providerId, at = now()) {
      const row = load().details[name];
      if (!row || (providerId && row.providerId !== String(providerId))) return false;
      const fetched = Date.parse(row.fetchedAt || '');
      return Number.isFinite(fetched) && at - fetched < DETAIL_TTL_MS;
    },
    putDetail(name, detail) {
      const cleanDetail = sanitiseDetail(detail);
      if (!name || !cleanDetail) return null;
      const row = {
        providerId: cleanDetail.providerId,
        fetchedAt: new Date(now()).toISOString(),
        detail: cleanDetail,
      };
      load().details[name] = row;
      save();
      return row;
    },
    // Unlinking the TPDB record drops its cached detail and any primary
    // picture that pointed at TPDB; purely local prefs (favourite,
    // follow, own rating, a library primary) stay, they are the
    // owner's, not the provider's.
    clearDetail(name) {
      const data = load();
      let changed = false;
      if (data.details[name]) { delete data.details[name]; changed = true; }
      const prefs = data.prefs[name];
      if (prefs && prefs.primaryImage && prefs.primaryImage.startsWith('tpdb:')) {
        prefs.primaryImage = null;
        if (prefsEmpty(prefs)) delete data.prefs[name];
        changed = true;
      }
      if (changed) save();
      return changed;
    },
    prefs: (name) => sanitisePrefs(load().prefs[name]),
    // Patch local prefs; unknown keys are dropped by sanitisePrefs.
    // Returns the stored prefs.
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

// Picture priority (3.2.6): the owner's chosen primary, then the
// library's own pictures (.nfo thumb, then .actors), then the
// confirmed TPDB picture, then no picture (the initial disc).
// `sources` names what exists: { nfo, actors, tpdb } booleans (or
// truthy descriptors); `primaryImage` is the prefs key. A primary
// pointing at a source that no longer exists falls through to the
// next tier instead of breaking the card.
// -> 'primary' | 'nfo' | 'actors' | 'tpdb' | null, plus which concrete
// source to serve when it is 'primary'.
function resolveImageTier(sources, primaryImage) {
  const s = sources || {};
  if (primaryImage === 'nfo' && s.nfo) return { tier: 'primary', source: 'nfo' };
  if (primaryImage === 'actors' && s.actors) return { tier: 'primary', source: 'actors' };
  if (typeof primaryImage === 'string' && primaryImage.startsWith('tpdb:')) {
    const url = primaryImage.slice(5);
    const known = Array.isArray(s.tpdbUrls) ? s.tpdbUrls : (s.tpdb ? [s.tpdb] : []);
    if (known.includes(url)) return { tier: 'primary', source: 'tpdb', url };
  }
  if (s.nfo) return { tier: 'nfo', source: 'nfo' };
  if (s.actors) return { tier: 'actors', source: 'actors' };
  if (s.tpdb) return { tier: 'tpdb', source: 'tpdb', url: typeof s.tpdb === 'string' ? s.tpdb : null };
  return { tier: null, source: null };
}

// Exact-title normalisation for owned matching: case, accents and
// punctuation folded, whitespace collapsed. Equality after this is
// the whole rule -- no containment, no edit distance.
const foldTitle = (v) => String(v || '').toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]+/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Filmography rows + the owned films (each { id, title, year,
// override: { providerId, kind } | null }) -> rows annotated with
// `ownedFilmId` (the library film to jump to) or null.
function matchOwned(rows, ownedFilms) {
  const films = (Array.isArray(ownedFilms) ? ownedFilms : [])
    .filter((f) => f && typeof f.id === 'string');
  const byProvider = new Map();
  const byTitle = new Map();
  for (const f of films) {
    const o = f.override;
    if (o && o.providerId) {
      byProvider.set(`${o.kind || ''}:${o.providerId}`, f);
      if (!byProvider.has(`:${o.providerId}`)) byProvider.set(`:${o.providerId}`, f);
    }
    const key = foldTitle(f.title);
    if (key && !byTitle.has(key)) byTitle.set(key, []);
    if (key) byTitle.get(key).push(f);
  }
  return (Array.isArray(rows) ? rows : []).map((row) => {
    let owned = null;
    if (row.providerId) {
      owned = byProvider.get(`${row.kind || ''}:${row.providerId}`)
        || byProvider.get(`:${row.providerId}`) || null;
      // A provider id that matched a film confirmed as the other kind
      // is still the same provider record; kinds only disambiguate
      // when both sides carry one and they differ AND an exact-kind
      // row exists -- handled by trying the exact key first.
    }
    if (!owned) {
      const candidates = byTitle.get(foldTitle(row.title)) || [];
      owned = candidates.find((f) => !row.year || !f.year || row.year === f.year) || null;
    }
    return { ...row, ownedFilmId: owned ? owned.id : null };
  });
}

// Collection share: owned rows over the known total (the TPDB count
// when reported, else the filmography length). Null when no total is
// known -- a percentage of an unknown is not shown.
function collectionShare(ownedCount, total) {
  const t = countOf(total);
  if (!t) return null;
  const owned = Math.max(0, Math.min(Number(ownedCount) || 0, t));
  return { owned, total: t, pct: Math.round((owned / t) * 100) };
}

const ageOf = (birthday, at = new Date()) => {
  const date = dateOf(birthday);
  if (!date) return null;
  const [y, m, d] = date.split('-').map(Number);
  let age = at.getFullYear() - y;
  if (at.getMonth() + 1 < m || (at.getMonth() + 1 === m && at.getDate() < d)) age -= 1;
  return age >= 0 && age <= 130 ? age : null;
};

// The info table rows: only fields with real data, in a stable order.
// `detail` is a sanitised detail (or an override-shaped subset).
function infoRows(detail, at = new Date()) {
  const d = detail || {};
  const age = ageOf(d.birthday, at);
  const rows = [
    ['Gender', d.gender],
    ['Birthday', d.birthday ? (age !== null ? `${d.birthday} (age ${age})` : d.birthday) : null],
    ['Birthplace', d.birthplace],
    ['Nationality', d.nationality],
    ['Ethnicity', d.ethnicity],
    ['Career', d.career],
    ['Height', d.height],
    ['Weight', d.weight],
    ['Measurements', d.measurements],
    ['Hair', d.hair],
    ['Eyes', d.eyes],
    ['Tattoos', d.tattoos],
    ['Piercings', d.piercings],
    ['Aliases', Array.isArray(d.aliases) && d.aliases.length ? d.aliases.join(', ') : null],
  ];
  return rows.filter(([, v]) => clean(v, 500)).map(([label, value]) => ({ label, value: clean(value, 500) }));
}

module.exports = {
  VERSION,
  DETAIL_TTL_MS,
  MAX_IMAGES,
  MAX_SITES,
  MAX_FILMOGRAPHY,
  httpsUrl,
  ratingOf,
  sanitiseSites,
  sanitiseFilmography,
  sanitiseDetail,
  sanitisePrefs,
  normalise,
  createStore,
  resolveImageTier,
  foldTitle,
  matchOwned,
  collectionShare,
  ageOf,
  infoRows,
};
