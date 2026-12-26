'use strict';
// Adflix performer detail cache, local prefs and page shaping (3.2.6).
//
// The film library stays read-only. Everything the richer performer
// pages need beyond the library lives in one additive JSON file in the
// data dir (`adflix-performer-cache.json`), written atomically through
// state-file.js like every other Grabbit state file:
//
//   { version: 2,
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

const VERSION = 2; // 3.2.8: front-cover filmography rows; v1 details are stale
const DETAIL_TTL_MS = 7 * 24 * 60 * 60000; // a week; manual refresh beats it
const MAX_IMAGES = 500; // 3.2.7: all reported pictures, sanity cap only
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

// --- Cover selection (3.2.8) ------------------------------------------
// TPDB artwork field mapping, from the SceneResource/MovieResource
// shape: the FRONT cover is `posters` (portrait sizes object, or an
// ordered array on some shapes), `poster_image`/`poster` (portrait
// strings) and `background` (wide sizes object); the BACK cover is
// `background_back` (sizes object) and `back_image` (string). The
// 3.2.7 code preferred the back fields for the tile image, so movie
// tiles showed the back-cover collage landscape-cropped. Now the
// front is primary everywhere and the back is only a labelled
// fallback. `image` is ambiguous (on some rows it equals the back
// image), so it counts as front only when it differs from the back.
const sizeUrl = (v) => {
  if (typeof v === 'string') return httpsUrl(v);
  if (!v || typeof v !== 'object') return null;
  return httpsUrl(v.full || v.large || v.medium || v.small || v.url || v.src
    || v.image || v.poster || v.href);
};
const sideOfEntry = (v) => {
  const t = String((v && (v.side || v.type || v.label || v.kind)) || '').toLowerCase();
  return /back|rear/.test(t) ? 'back' : /front/.test(t) ? 'front' : null;
};
const listUrl = (list, side) => {
  const rows = (Array.isArray(list) ? list : []).slice()
    .sort((a, b) => (Number(a && a.order) || 0) - (Number(b && b.order) || 0));
  for (const v of rows) {
    const sd = sideOfEntry(v);
    if (side === 'back' ? sd === 'back' : sd !== 'back') {
      const url = sizeUrl(v);
      if (url) return url;
    }
  }
  return null;
};
function coverOf(row, kind) {
  const r = row && typeof row === 'object' ? row : {};
  const posters = r.posters && typeof r.posters === 'object' && !Array.isArray(r.posters)
    ? r.posters : {};
  const back = httpsUrl(r.backUrl) || sizeUrl(r.background_back) || sizeUrl(r.back_image)
    || sizeUrl(r.back_cover) || sizeUrl(r.cover_back) || sizeUrl(r.poster_back)
    || sizeUrl(r.back_poster) || sizeUrl(posters.back) || sizeUrl(posters.back_cover)
    || listUrl(r.posters, 'back') || listUrl(r.covers, 'back');
  const poster = httpsUrl(r.posterUrl) || sizeUrl(r.front_cover) || sizeUrl(r.cover_front)
    || sizeUrl(r.front_image) || sizeUrl(posters.front) || sizeUrl(posters.front_cover)
    || sizeUrl(posters) || listUrl(r.posters, 'front') || sizeUrl(r.poster_image)
    || sizeUrl(r.poster);
  let backdrop = sizeUrl(r.background_front) || sizeUrl(r.front_background)
    || sizeUrl(r.background) || httpsUrl(r.backdropUrl) || sizeUrl(r.backdrop);
  if (backdrop && backdrop === back && poster && poster !== back) backdrop = null;
  const image = httpsUrl(r.image) || httpsUrl(r.thumb) || httpsUrl(r.thumbnail);
  if (!backdrop && image && image !== back) backdrop = image;
  const front = httpsUrl(r.frontUrl)
    || (kind === 'movie' ? (poster || backdrop) : (backdrop || poster));
  const frontDistinct = front && front !== back ? front : null;
  const sameFile = front && front === back ? front : null;
  const primary = frontDistinct || sameFile || back || image || httpsUrl(r.imageUrl);
  return {
    frontUrl: frontDistinct || sameFile || null,
    backUrl: back && back !== frontDistinct && back !== sameFile ? back : null,
    posterUrl: poster && poster !== back ? poster
      : (sameFile && poster === sameFile ? poster : null),
    backdropUrl: backdrop && backdrop !== back ? backdrop : null,
    imageUrl: primary,
    coverSide: frontDistinct || sameFile ? 'front' : primary ? 'back' : null,
  };
}
const performersOf = (row) => {
  const out = [];
  const push = (name, gender) => {
    const n = clean(name, 200);
    if (n && !out.some((x) => x.name === n)) out.push({ name: n, gender: clean(gender, 60) });
  };
  for (const perf of Array.isArray(row && row.performers) ? row.performers : []) {
    if (typeof perf === 'string') push(perf, null);
    else if (perf) {
      const parent = perf.parent && typeof perf.parent === 'object' ? perf.parent : {};
      const extra = parent.extras && typeof parent.extras === 'object' ? parent.extras : {};
      push(parent.name || perf.name, perf.gender || parent.gender || extra.gender
        || (perf.extras && perf.extras.gender));
    }
    if (out.length >= 12) break;
  }
  if (!out.length) {
    for (const a of Array.isArray(row && row.actors) ? row.actors : []) push(a, null);
  }
  return out.slice(0, 12);
};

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

function sanitiseFilmography(list, kind, { legacyCover = false } = {}) {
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
    const cover = coverOf(row, kind);
    const duration = Number(row.durationMin ?? row.duration);
    out.push({
      kind,
      providerId,
      numericId: Number.isInteger(Number(row.numericId ?? row._id)) && Number(row.numericId ?? row._id) > 0
        ? Number(row.numericId ?? row._id) : null,
      slug: clean(row.slug, 200),
      title,
      year: yearOf(row.year) || yearOf(date),
      date,
      studio: clean(row.studio && (row.studio.name || row.studio), 200)
        || clean(row.site && (row.site.name || row.site), 200),
      rating: ratingOf(row.rating),
      durationMin: Number.isFinite(duration) && duration > 0
        ? Math.round(duration > 600 ? duration / 60 : duration) : null,
      // Front cover primary (3.2.8); the back cover rides along
      // separately for the detail toggle, never as the tile image
      // when a front exists. A v1 cached row only kept the old
      // (back-first) imageUrl, so it is marked legacy and the detail
      // is stale until the automatic refresh replaces it.
      imageUrl: legacyCover && !row.frontUrl && !row.posterUrl && !row.backdropUrl
        ? httpsUrl(row.imageUrl) : cover.imageUrl,
      frontUrl: legacyCover ? null : cover.frontUrl,
      backUrl: legacyCover ? null : cover.backUrl,
      posterUrl: legacyCover ? null : cover.posterUrl,
      backdropUrl: legacyCover ? null : cover.backdropUrl,
      coverSide: legacyCover && !row.frontUrl ? (row.imageUrl ? 'legacy' : null) : cover.coverSide,
      performers: performersOf(row),
    });
    if (out.length >= MAX_FILMOGRAPHY) break;
  }
  return out;
}

const INFO_FIELDS = [
  'gender', 'birthday', 'deathday', 'astrology', 'career', 'birthplace',
  'birthplaceCode', 'ethnicity', 'nationality', 'cupsize', 'hair', 'eyes',
  'height', 'weight', 'measurements', 'tattoos', 'piercings',
  'fakeBoobs', 'sameSexOnly', 'added',
];

// One performer detail (tpdb.js output or a stored row) -> the stored
// shape, or null when it names no provider record. Unknown fields are
// dropped; missing fields stay null/absent, never filled in.
function sanitiseDetail(detail, opts = {}) {
  const d = detail && typeof detail === 'object' ? detail : {};
  const providerId = d.providerId === undefined || d.providerId === null
    ? null : clean(String(d.providerId), 100);
  const name = clean(d.name, 200);
  if (!providerId || !name) return null;
  const out = {
    provider: 'tpdb',
    providerId,
    uuid: clean(d.uuid, 100) || (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(providerId) ? providerId : null),
    numericId: Number.isInteger(Number(d.numericId ?? d._id)) && Number(d.numericId ?? d._id) > 0
      ? Number(d.numericId ?? d._id) : null,
    slug: clean(d.slug, 200),
    name,
    bio: cleanText(d.bio || d.description),
    rating: ratingOf(d.rating),
    aliases: namesOf(d.aliases),
    images: [],
    sites: sanitiseSites(d.sites),
    scenes: sanitiseFilmography(d.scenes, 'scene', opts),
    movies: sanitiseFilmography(d.movies, 'movie', opts),
    counts: {
      scenes: countOf(d.counts && d.counts.scenes),
      movies: countOf(d.counts && d.counts.movies),
    },
    // Owned membership proven by the server-side title search during
    // refresh (3.2.7): library film ids per kind, so the collection
    // share uses true totals even when the owned film is not on the
    // first filmography page.
    owned: {
      scenes: [...new Set((Array.isArray(d.owned?.scenes) ? d.owned.scenes : [])
        .filter((x) => typeof x === 'string' && x).slice(0, 500))],
      movies: [...new Set((Array.isArray(d.owned?.movies) ? d.owned.movies : [])
        .filter((x) => typeof x === 'string' && x).slice(0, 500))],
    },
  };
  for (const f of INFO_FIELDS) {
    out[f] = ['birthday', 'deathday', 'added'].includes(f) ? dateOf(d[f]) : clean(d[f], 300);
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
  // Cache migration (3.2.8): a pre-v2 file kept only the old
  // back-first tile image per filmography row. Keep the detail (so
  // the page still works offline) but mark it stale -- fetchedAt
  // cleared -- so the next performer view refreshes it from TPDB
  // automatically, no manual cache clear. Prefs are untouched.
  const legacy = Number(parsed.version) < VERSION;
  for (const [name, row] of Object.entries(
    parsed.details && typeof parsed.details === 'object' ? parsed.details : {})) {
    const detail = sanitiseDetail(row && row.detail, { legacyCover: legacy });
    if (!name || !detail) continue;
    out.details[name] = {
      providerId: detail.providerId,
      fetchedAt: legacy ? null : clean(row.fetchedAt, 40),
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

// Exact-title normalisation for owned matching (3.2.7, documented):
// case, accents and punctuation folded, whitespace collapsed. Title
// VARIANTS additionally strip only known library decorations, each
// deterministically: bracketed segments, a leading studio name, a
// leading/trailing date or year, quality/codec/release tokens
// (1080p, xxx, web-dl, ...), a trailing part/disc marker is KEPT
// (part 1 is not part 2), and leading/trailing cast names. Equality
// of any variant pair is the whole title rule -- no containment, no
// edit distance, no fuzzy guess. Studio/date corroborate: an exact
// variant match is refused only when both years are known and differ
// by more than one year, or differ by one year without an exact
// folded studio match; an exact date match always corroborates.
const foldTitle = (v) => String(v || '').toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]+/g, '').replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, ' ').trim();
const DECOR_TOKENS = new Set(['xxx', '1080p', '720p', '2160p', '4k', 'uhd', 'hd', 'sd',
  'web', 'webdl', 'webrip', 'bluray', 'blu', 'ray', 'dvdrip', 'x264', 'x265', 'hevc',
  'h264', 'h265', 'mp4', 'mkv', 'avi', 'wmv', 'mov', 'remux', 'repack', 'proper',
  'internal', 'limited', 'uncut', 'unrated']);
function titleVariants(title, { studio = null, actors = [] } = {}) {
  const raw = String(title || '');
  const out = new Set();
  const add = (v) => { const f = foldTitle(v); if (f) out.add(f); };
  add(raw);
  add(raw.replace(/\[[^\]]*\]|\([^)]*\)/g, ' '));
  for (const base of [...out]) {
    let t = ` ${base} `;
    const studioFold = foldTitle(studio);
    if (studioFold && t.startsWith(` ${studioFold} `)) t = ` ${t.slice(studioFold.length + 2)}`;
    for (const actor of Array.isArray(actors) ? actors : []) {
      const a = foldTitle(actor);
      if (!a) continue;
      if (t.startsWith(` ${a} `)) t = ` ${t.slice(a.length + 2)}`;
      if (t.endsWith(` ${a} `)) t = `${t.slice(0, -(a.length + 1))} `;
    }
    t = t.replace(/^\s*(?:19|20)\d{2}(?:\s+\d{1,2}\s+\d{1,2})?\s+/, ' ')
      .replace(/\s+(?:19|20)\d{2}(?:\s+\d{1,2}\s+\d{1,2})?\s*$/, ' ');
    const words = t.trim().split(/\s+/).filter((w) => w && !DECOR_TOKENS.has(w));
    add(words.join(' '));
    if (words[0] === 'the') add(words.slice(1).join(' '));
  }
  return [...out];
}
function titleMatch(row, film) {
  const filmTitles = [film.title, ...(Array.isArray(film.titles) ? film.titles : [])].filter(Boolean);
  const rowVariants = new Set(titleVariants(row.title, { studio: row.studio }));
  let matched = false;
  for (const t of filmTitles) {
    for (const v of titleVariants(t, { studio: film.studio, actors: film.actors })) {
      if (rowVariants.has(v)) { matched = true; break; }
    }
    if (matched) break;
  }
  if (!matched) return false;
  if (row.date && film.date && row.date === film.date) return true;
  const rowYear = row.year || yearOf(row.date);
  const filmYear = film.year || yearOf(film.date);
  if (!rowYear || !filmYear || rowYear === filmYear) return true;
  if (Math.abs(rowYear - filmYear) === 1
    && row.studio && film.studio && foldTitle(row.studio) === foldTitle(film.studio)) return true;
  return false;
}

// Filmography rows + the owned films (each { id, title, titles, year,
// date, studio, actors, override: { providerId, kind } | null }) ->
// rows annotated with `ownedFilmId` (the library film) or null.
function matchOwned(rows, ownedFilms) {
  const films = (Array.isArray(ownedFilms) ? ownedFilms : [])
    .filter((f) => f && typeof f.id === 'string');
  const byProvider = new Map();
  for (const f of films) {
    const o = f.override;
    if (o && o.providerId) {
      byProvider.set(`${o.kind || ''}:${o.providerId}`, f);
      if (!byProvider.has(`:${o.providerId}`)) byProvider.set(`:${o.providerId}`, f);
    }
  }
  // A title match needs one shared normalised variant, so each row is
  // only compared with the films indexed under one of its variants
  // (built once, on first need) instead of with every film. The first
  // matching film in library order still wins.
  let byVariant = null;
  const candidatesOf = (row) => {
    if (!byVariant) {
      byVariant = new Map();
      films.forEach((f, i) => {
        for (const t of [f.title, ...(Array.isArray(f.titles) ? f.titles : [])].filter(Boolean)) {
          for (const v of titleVariants(t, { studio: f.studio, actors: f.actors })) {
            if (!byVariant.has(v)) byVariant.set(v, new Set());
            byVariant.get(v).add(i);
          }
        }
      });
    }
    const hits = new Set();
    for (const v of titleVariants(row.title, { studio: row.studio })) {
      for (const i of byVariant.get(v) || []) hits.add(i);
    }
    return [...hits].sort((x, y) => x - y).map((i) => films[i]);
  };
  return (Array.isArray(rows) ? rows : []).map((row) => {
    let owned = null;
    if (row.providerId) {
      owned = byProvider.get(`${row.kind || ''}:${row.providerId}`)
        || byProvider.get(`:${row.providerId}`) || null;
    }
    if (!owned) owned = candidatesOf(row).find((f) => titleMatch(row, f)) || null;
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

// Age at a date (birthday -> scene date for "age in scene", or today).
function ageAt(birthday, at = new Date()) {
  const date = dateOf(birthday);
  if (!date) return null;
  const when = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  const [y, m, d] = date.split('-').map(Number);
  let age = when.getFullYear() - y;
  if (when.getMonth() + 1 < m || (when.getMonth() + 1 === m && when.getDate() < d)) age -= 1;
  return age >= 0 && age <= 130 ? age : null;
}

// The info table rows (3.2.7): every field TPDB reports, in the
// reference order, only when real data is present. `detail` is a
// sanitised detail (or an override-shaped subset).
function infoRows(detail, at = new Date()) {
  const d = detail || {};
  const age = ageAt(d.birthday, at);
  const rows = [
    ['UUID', d.uuid || (/^[0-9a-f-]{36}$/i.test(String(d.providerId || '')) ? d.providerId : null)],
    ['ID', d.numericId !== null && d.numericId !== undefined ? String(d.numericId) : null],
    ['Gender', d.gender],
    ['Birthday', d.birthday ? (age !== null ? `${d.birthday} (age ${age})` : d.birthday) : null],
    ['Date of death', d.deathday],
    ['Astrology', d.astrology],
    ['Career', d.career],
    ['Birthplace', d.birthplace],
    ['Ethnicity', d.ethnicity],
    ['Nationality', d.nationality],
    ['Cupsize', d.cupsize],
    ['Hair', d.hair],
    ['Eye', d.eyes],
    ['Height', d.height],
    ['Weight', d.weight],
    ['Measurements', d.measurements],
    ['Tattoos', d.tattoos],
    ['Piercings', d.piercings],
    ['Fake boobs', d.fakeBoobs],
    ['Same-sex only', d.sameSexOnly],
    ['Added', d.added],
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
  coverOf,
  performersOf,
  sanitiseFilmography,
  sanitiseDetail,
  sanitisePrefs,
  normalise,
  createStore,
  resolveImageTier,
  foldTitle,
  titleVariants,
  titleMatch,
  matchOwned,
  collectionShare,
  ageOf,
  ageAt,
  infoRows,
};
