'use strict';
// Adflix genre local state + TPDB tag mapping (3.2.9).
//
// A genre in the library is a name in films' genre lists; there is no
// genre entity or artwork source for it. Research for 3.2.9 (see the
// release report) found no tag artwork in TPDB's public API docs and
// no artwork on StashDB/Stash-Box tags, so genre artwork is local:
// a 2x2 mosaic of the genre's own film covers (public/hub/adflix.js).
// What TPDB can supply is tag metadata (id/name, possibly aliases and
// a description), mapped only by the owner's manual confirm in the
// genre-page picker -- an exact/alias-normalised name match is a
// suggestion badge, never an automatic link, rename or merge.
//
// Stored in the data dir (`adflix-genres.json`), atomically through
// state-file.js, keyed by the library genre name exactly as reported:
//
//   { version: 1, genres: { <genre name>: {
//       favourite: bool,                 // pinned first in the grid
//       coverIds: [film id, ...<=4],     // manual cover picks; [] = auto
//       coverSeed: int,                  // shuffle-artwork reseed
//       mapping: { provider:'tpdb', providerId, numericId, slug, name,
//                  aliases: [...], description, category, savedAt } | null
//   } } }
//
// Rows with nothing set are dropped, so the file only holds genres the
// owner actually touched. Routes only ever write for a genre the
// loaded library names, and coverIds only for films in that genre.
const stateFile = require('./state-file');

const VERSION = 1;
const MAX_GENRES = 2000;
const MAX_COVERS = 4;

const clean = (v, max = 300) => {
  const s = typeof v === 'string' || typeof v === 'number'
    ? String(v).replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};
const cleanText = (v, max = 2000) => {
  const s = typeof v === 'string'
    ? v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};

// One TPDB tag candidate (tpdb.js tagCandidate output, or a stored
// mapping) -> the stored mapping shape, or null when it names no
// provider record. Defensive: aliases may be strings or {name}
// objects, description may arrive as description/details/bio, and
// any artwork field a future API adds is deliberately NOT stored --
// genre artwork stays local (see header).
function sanitiseMapping(candidate, { savedAt = null } = {}) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  const providerId = c.providerId === undefined || c.providerId === null
    ? (c.id === undefined || c.id === null ? null : clean(String(c.id), 100))
    : clean(String(c.providerId), 100);
  const name = clean(c.name || c.title, 200);
  if (!providerId || !name) return null;
  const aliases = [];
  for (const a of Array.isArray(c.aliases) ? c.aliases : []) {
    const alias = clean(typeof a === 'string' ? a : a && a.name, 200);
    if (alias && alias !== name && !aliases.includes(alias)) aliases.push(alias);
    if (aliases.length >= 30) break;
  }
  const numeric = Number(c.numericId ?? c._id);
  return {
    provider: 'tpdb',
    providerId,
    numericId: Number.isInteger(numeric) && numeric > 0 ? numeric : null,
    slug: clean(c.slug, 200),
    name,
    aliases,
    description: cleanText(c.description || c.details || c.bio),
    category: clean(c.category && (c.category.name || c.category), 100)
      || clean(c.type, 100),
    savedAt: clean(savedAt || c.savedAt, 40),
  };
}

function sanitiseRow(row) {
  const r = row && typeof row === 'object' ? row : {};
  const coverIds = [];
  for (const id of Array.isArray(r.coverIds) ? r.coverIds : []) {
    if (typeof id === 'string' && id && id.length <= 1000 && !coverIds.includes(id)) {
      coverIds.push(id);
    }
    if (coverIds.length >= MAX_COVERS) break;
  }
  const seed = Number(r.coverSeed);
  return {
    favourite: r.favourite === true,
    coverIds,
    coverSeed: Number.isInteger(seed) && seed >= 0 && seed <= 1000000000 ? seed : 0,
    mapping: sanitiseMapping(r.mapping),
  };
}
const isEmpty = (r) => !r.favourite && !r.coverIds.length && !r.coverSeed && !r.mapping;

function normalise(parsed) {
  const out = { version: VERSION, genres: {} };
  if (!parsed || typeof parsed !== 'object') return out;
  const genres = parsed.genres && typeof parsed.genres === 'object' ? parsed.genres : {};
  for (const [name, row] of Object.entries(genres)) {
    if (!name || name.length > 300) continue;
    const cleanRow = sanitiseRow(row);
    if (!isEmpty(cleanRow)) out.genres[name] = cleanRow;
    if (Object.keys(out.genres).length >= MAX_GENRES) break;
  }
  return out;
}

// Normalised name for suggestion matching: accent-folded, lowercased,
// punctuation/space removed, so "Sci-Fi", "sci fi" and "SciFi" meet.
const normName = (v) => String(v || '').toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]+/g, '').replace(/[^a-z0-9]+/g, '');

// How a TPDB tag candidate relates to a library genre name:
// 'exact' (normalised name equal), 'alias' (an alias equals it) or
// null. Suggestion only -- confirming is always a manual action, and
// a confirmed mapping never renames or merges library genres.
function suggestionFor(candidate, genreName) {
  const wanted = normName(genreName);
  if (!wanted || !candidate) return null;
  if (normName(candidate.name || candidate.title) === wanted) return 'exact';
  const aliases = Array.isArray(candidate.aliases) ? candidate.aliases : [];
  return aliases.some((a) => normName(typeof a === 'string' ? a : a && a.name) === wanted)
    ? 'alias' : null;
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
  const put = (name, row) => {
    if (isEmpty(row)) delete load().genres[name];
    else load().genres[name] = row;
    save();
    return sanitiseRow(load().genres[name]);
  };
  return {
    file,
    all: () => load().genres,
    get: (name) => sanitiseRow(load().genres[name]),
    // patch: { favourite?, coverIds?, coverSeed? } -- coverIds [] is
    // the reset-to-auto action; the route validates ids against the
    // genre's films before they reach here.
    update(name, patch) {
      if (typeof name !== 'string' || !name.trim() || name.length > 300) return null;
      const p = patch && typeof patch === 'object' ? patch : {};
      const row = sanitiseRow(load().genres[name]);
      if (typeof p.favourite === 'boolean') row.favourite = p.favourite;
      if (Array.isArray(p.coverIds)) row.coverIds = sanitiseRow(p).coverIds;
      if ('coverSeed' in p) row.coverSeed = sanitiseRow(p).coverSeed;
      return put(name, row);
    },
    // Manual confirm only: store the picked TPDB tag as this genre's
    // mapping. Returns the stored mapping, or null for a candidate
    // naming no provider record (nothing written then).
    confirmMapping(name, candidate) {
      if (typeof name !== 'string' || !name.trim() || name.length > 300) return null;
      const mapping = sanitiseMapping(candidate, {
        savedAt: new Date(now()).toISOString(),
      });
      if (!mapping) return null;
      const row = sanitiseRow(load().genres[name]);
      row.mapping = mapping;
      put(name, row);
      return mapping;
    },
    // Unlink drops the mapping only; pin/covers/seed stay local.
    unlinkMapping(name) {
      const row = sanitiseRow(load().genres[name]);
      if (!row.mapping) return false;
      row.mapping = null;
      put(name, row);
      return true;
    },
  };
}

module.exports = {
  VERSION,
  MAX_COVERS,
  sanitiseMapping,
  sanitiseRow,
  normalise,
  normName,
  suggestionFor,
  createStore,
};
