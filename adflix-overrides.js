'use strict';
// Confirmed TPDB metadata overrides for Adflix (3.1.2).
//
// The film library is read-only and is never written to. When the
// owner picks a TPDB candidate in the picker and confirms it, the
// choice lands here instead: one additive JSON file in the data dir
// (`adflix-overrides.json`), written atomically through state-file.js
// like every other Grabbit state file. Nothing is auto-applied -- a
// search alone changes nothing -- and unlinking removes the entry,
// which returns the film/performer to exactly its library metadata.
//
// Shape:
//   { version: 2,
//     films:      { <film id (library-relative path)>: <film override> },
//     performers: { <performer name as the cast lists spell it>:
//                     <performer override> },
//     studios:    { <studio folder name>: <TPDB site override> } }
// Studios (3.2.8) are TPDB sites, linked only by the owner's manual
// confirm in the picker; unlinking restores the local studio.
// An override is the sanitised candidate the owner confirmed, plus
// provider/kind/providerId and savedAt. Unknown fields are dropped on
// the way in, so a hand-edited or future file degrades to the fields
// this build understands instead of breaking the page.
const stateFile = require('./state-file');

const VERSION = 2; // 3.2.8: front/back cover fields on film overrides

const clean = (v, max = 300) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};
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
const namesOf = (list) => {
  const out = [];
  for (const row of Array.isArray(list) ? list : []) {
    const name = clean(row, 200);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= 30) break;
  }
  return out;
};
const yearOf = (v) => {
  const y = Number(v);
  return Number.isInteger(y) && y >= 1900 && y <= 2100 ? y : null;
};
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);

// A film candidate as confirmed in the picker -> the stored override,
// or null when it does not name a provider record. The client sends
// back what the search returned; every field is re-sanitised here
// because the request body is not trusted just for being ours.
function sanitiseFilmOverride(candidate, savedAt) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  const providerId = clean(c.providerId === undefined ? null : String(c.providerId), 100);
  const title = clean(c.title, 300);
  if (!providerId || !title) return null;
  const runtime = Number(c.runtime);
  return {
    provider: 'tpdb',
    kind: c.kind === 'movie' ? 'movie' : 'scene',
    providerId,
    numericId: Number.isInteger(Number(c.numericId)) && Number(c.numericId) > 0 ? Number(c.numericId) : null,
    slug: clean(c.slug, 200),
    rating: (() => { const n = Number(c.rating); return Number.isFinite(n) && n > 0 && n <= 5 ? Math.round(n * 10) / 10 : null; })(),
    title,
    year: yearOf(c.year),
    date: dateOf(c.date),
    studio: clean(c.studio, 200),
    plot: cleanText(c.plot),
    runtime: Number.isFinite(runtime) && runtime > 0 && runtime <= 10000
      ? Math.round(runtime)
      : null,
    genres: namesOf(c.genres),
    actors: namesOf(c.actors),
    // Front cover primary (3.2.8): imageUrl is the front when one is
    // known; the back rides along for the detail toggle only. A
    // pre-3.2.8 override kept only the old back-first imageUrl, so
    // normalise marks it coverSide 'legacy' and the library picture
    // outranks it until the owner re-confirms the match.
    frontUrl: httpsUrl(c.frontUrl),
    backUrl: httpsUrl(c.backUrl),
    posterUrl: httpsUrl(c.posterUrl),
    backdropUrl: httpsUrl(c.backdropUrl),
    coverSide: ['front', 'back', 'legacy'].includes(c.coverSide) ? c.coverSide
      : (httpsUrl(c.frontUrl) || httpsUrl(c.posterUrl) || httpsUrl(c.backdropUrl) ? 'front'
        : httpsUrl(c.backUrl) ? 'back' : null),
    imageUrl: httpsUrl(c.frontUrl) || httpsUrl(c.posterUrl) || httpsUrl(c.backdropUrl)
      || httpsUrl(c.imageUrl) || httpsUrl(c.backUrl),
    savedAt,
  };
}

function sanitisePerformerOverride(candidate, savedAt) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  const providerId = clean(c.providerId === undefined ? null : String(c.providerId), 100);
  const name = clean(c.name, 200);
  if (!providerId || !name) return null;
  return {
    provider: 'tpdb',
    kind: 'performer',
    providerId,
    name,
    aliases: namesOf(c.aliases),
    gender: clean(c.gender, 60),
    birthday: dateOf(c.birthday),
    nationality: clean(c.nationality, 100),
    birthplace: clean(c.birthplace, 200),
    // 3.2.6: what the search candidate already reported, so the
    // performers list can show a rating before any detail fetch.
    rating: (() => { const n = Number(c.rating); return Number.isFinite(n) && n > 0 && n <= 5 ? Math.round(n * 10) / 10 : null; })(),
    bio: cleanText(c.bio),
    imageUrl: httpsUrl(c.imageUrl),
    savedAt,
  };
}

function sanitiseStudioOverride(candidate, savedAt) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  const providerId = clean(c.providerId === undefined ? null : String(c.providerId), 100);
  const name = clean(c.name, 200);
  if (!providerId || !name) return null;
  return {
    provider: 'tpdb',
    kind: 'studio',
    providerId,
    numericId: Number.isInteger(Number(c.numericId)) && Number(c.numericId) > 0 ? Number(c.numericId) : null,
    slug: clean(c.slug, 200),
    name,
    shortName: clean(c.shortName || c.short_name, 100),
    url: httpsUrl(c.url),
    rating: (() => { const n = Number(c.rating); return Number.isFinite(n) && n > 0 && n <= 5 ? Math.round(n * 10) / 10 : null; })(),
    parent: clean(c.parent && (c.parent.name || c.parent), 200),
    network: clean(c.network && (c.network.name || c.network), 200),
    logoUrl: httpsUrl(c.logoUrl || c.imageUrl),
    bannerUrl: httpsUrl(c.bannerUrl),
    imageUrl: httpsUrl(c.logoUrl || c.imageUrl),
    savedAt,
  };
}

// A stored file -> the in-memory shape, dropping anything unusable.
// savedAt is kept as stored (it is display data, not a decision).
function normalise(parsed) {
  const out = { version: VERSION, films: {}, performers: {}, studios: {} };
  if (!parsed || typeof parsed !== 'object') return out;
  const legacy = Number(parsed.version) < VERSION;
  for (const [id, row] of Object.entries(
    parsed.films && typeof parsed.films === 'object' ? parsed.films : {})) {
    const cleanRow = sanitiseFilmOverride(
      legacy && row && !row.frontUrl && !row.posterUrl && !row.backdropUrl && !row.backUrl
        ? { ...row, coverSide: row.imageUrl ? 'legacy' : null } : row,
      clean(row && row.savedAt, 40));
    if (cleanRow && id) out.films[id] = cleanRow;
  }
  for (const [name, row] of Object.entries(
    parsed.performers && typeof parsed.performers === 'object' ? parsed.performers : {})) {
    const cleanRow = sanitisePerformerOverride(row, clean(row && row.savedAt, 40));
    if (cleanRow && name) out.performers[name] = cleanRow;
  }
  for (const [name, row] of Object.entries(
    parsed.studios && typeof parsed.studios === 'object' ? parsed.studios : {})) {
    const cleanRow = sanitiseStudioOverride(row, clean(row && row.savedAt, 40));
    if (cleanRow && name) out.studios[name] = cleanRow;
  }
  return out;
}

function createStore(file, {
  read = (f, fallback) => stateFile.readJsonState(f, fallback),
  write = (f, value) => stateFile.writeJsonAtomic(f, value),
  now = () => new Date().toISOString(),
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
    film: (id) => load().films[id] || null,
    performer: (name) => load().performers[name] || null,
    studio: (name) => load().studios[name] || null,
    // Confirm = the owner's explicit pick. Returns the stored
    // override, or null when the candidate names no provider record
    // (nothing is written then).
    confirmFilm(id, candidate) {
      if (typeof id !== 'string' || !id) return null;
      const row = sanitiseFilmOverride(candidate, now());
      if (!row) return null;
      load().films[id] = row;
      save();
      return row;
    },
    confirmPerformer(name, candidate) {
      if (typeof name !== 'string' || !name.trim()) return null;
      const row = sanitisePerformerOverride(candidate, now());
      if (!row) return null;
      load().performers[name] = row;
      save();
      return row;
    },
    // Unlink removes the entry; true when one was there.
    // The film's file moved (auto-organize): keep its override.
    renameFilm(from, to) {
      const data = load();
      if (from === to || !data.films[from] || data.films[to]) return false;
      data.films[to] = data.films[from];
      delete data.films[from];
      save();
      return true;
    },
    unlinkFilm(id) {
      if (!load().films[id]) return false;
      delete load().films[id];
      save();
      return true;
    },
    confirmStudio(name, candidate) {
      if (typeof name !== 'string' || !name.trim()) return null;
      const row = sanitiseStudioOverride(candidate, now());
      if (!row) return null;
      load().studios[name] = row;
      save();
      return row;
    },
    unlinkStudio(name) {
      if (!load().studios[name]) return false;
      delete load().studios[name];
      save();
      return true;
    },
    unlinkPerformer(name) {
      if (!load().performers[name]) return false;
      delete load().performers[name];
      save();
      return true;
    },
  };
}

module.exports = {
  VERSION,
  sanitiseFilmOverride,
  sanitisePerformerOverride,
  sanitiseStudioOverride,
  normalise,
  createStore,
};
