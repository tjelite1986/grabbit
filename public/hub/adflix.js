'use strict';
// Grabbit 3.1 P9: Adflix studio/performer view model.
//
// Pure shaping only: this file fetches nothing and stores nothing. hub.js
// loads the existing film list (GET /api/hub/adflix: every film with
// studio, title, year/date, runtime, genres, actors and poster/thumb
// flags, newest first) and hands it in. There is no studio or performer
// entity, endpoint, follow state or picture of its own in the backend:
// a studio is the film's folder name and a performer is a name in a
// film's .nfo cast list, so both directories are honest aggregations of
// the loaded list, labelled as such. Counts are films in this library
// only, never summed with any other source; following is unreported
// (null in the shared adapters), never invented.
//
// Everything here is 18+ by construction: the Adflix page exists only
// when the server has the film library mounted, and nothing from this
// model reaches the dashboard, general search or the nav counters.
//
// 3.1.2 adds performer pictures and TPDB metadata: the server payload
// carries a `performers` map (picture tier override > .nfo thumb >
// .actors, and any confirmed TPDB override) beside the film list, and
// a film whose metadata came from a confirmed TPDB pick is labelled
// metaSource 'tpdb'. The picker model below only shapes candidates;
// confirming is an explicit owner action in hub.js, never automatic.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  const foldText = (v) => String(v || '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '').trim();
  const cleanName = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const namesOf = (list) => (Array.isArray(list) ? list.map(cleanName).filter(Boolean) : []);

  // One film's searchable text, the films page's own fields.
  const filmText = (it) => [it && it.studio, it && it.title, it && it.year,
    ...namesOf(it && it.actors), ...namesOf(it && it.genres)].join(' ').toLowerCase();

  // The films page filter, shared with the studio/performer pages so the
  // player's neighbour list is exactly the list the owner tapped from.
  // studio/actor are exact name matches (the names the library reported);
  // q is the page's substring search; sort is '' (library order, newest
  // first), 'year' (release) or 'title' (A-Z). Shuffle stays in hub.js.
  function filterFilms(films, { studio = '', actor = '', genre = '', q = '', sort = '' } = {}) {
    const needle = String(q || '').toLowerCase();
    const list = (Array.isArray(films) ? films : [])
      .filter((it) => it && typeof it === 'object')
      .filter((it) => !studio || it.studio === studio)
      .filter((it) => !actor || namesOf(it.actors).includes(actor))
      .filter((it) => !genre || namesOf(it.genres).includes(genre))
      .filter((it) => !needle || filmText(it).includes(needle));
    if (sort === 'title') return list.slice().sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    if (sort === 'year') {
      return list.slice().sort((a, b) => String(b.date || b.year || '').localeCompare(String(a.date || a.year || ''))
        || String(a.title || '').localeCompare(String(b.title || '')));
    }
    return list;
  }

  // Aggregate one name-keyed directory from the loaded films. `namesOfFilm`
  // yields the directory names a film belongs to (its studio, or its cast);
  // `relatedOfFilm` yields the other side's names for chips. A film with no
  // usable name joins no entry (never a fake "Unknown" studio/performer).
  // Entries keep first-seen (newest-film) order; the cover is the newest
  // film that has a picture, so the caller can build its file address.
  function aggregate(films, namesOfFilm, relatedOfFilm) {
    const byName = new Map();
    for (const it of Array.isArray(films) ? films : []) {
      if (!it || typeof it !== 'object') continue;
      for (const name of new Set(namesOfFilm(it))) {
        let entry = byName.get(name);
        if (!entry) {
          entry = {
            name, films: 0, related: new Map(), genres: new Map(),
            years: [], newestAt: null, cover: null,
          };
          byName.set(name, entry);
        }
        entry.films += 1;
        for (const rel of new Set(relatedOfFilm(it))) {
          if (rel !== name) entry.related.set(rel, (entry.related.get(rel) || 0) + 1);
        }
        for (const genre of new Set(namesOf(it.genres))) {
          entry.genres.set(genre, (entry.genres.get(genre) || 0) + 1);
        }
        if (Number.isFinite(it.year)) entry.years.push(it.year);
        if (Number.isFinite(it.mtime)) {
          entry.newestAt = entry.newestAt === null ? it.mtime : Math.max(entry.newestAt, it.mtime);
        }
        if (!entry.cover && (it.thumb || it.poster) && typeof it.id === 'string') {
          entry.cover = { id: it.id, thumb: !!it.thumb, poster: !!it.poster };
        }
      }
    }
    const ranked = (map) => [...map.entries()]
      .map(([name, films]) => ({ name, films }))
      .sort((a, b) => b.films - a.films || a.name.localeCompare(b.name));
    return [...byName.values()].map((entry) => ({
      name: entry.name,
      films: entry.films,
      related: ranked(entry.related),
      genres: ranked(entry.genres),
      yearFrom: entry.years.length ? Math.min(...entry.years) : null,
      yearTo: entry.years.length ? Math.max(...entry.years) : null,
      newestAt: entry.newestAt,
      cover: entry.cover,
    }));
  }

  // Studios: the folder name each film sits under. Related = performers
  // named in those films' cast lists (only where an .nfo reported them).
  const studiosFromFilms = (films) => aggregate(films,
    (it) => { const s = cleanName(it.studio); return s ? [s] : []; },
    (it) => namesOf(it.actors));

  // Performers: names in films' .nfo cast lists. A film without cast data
  // contributes nobody; there is no performer record beyond the name, so
  // two spellings stay two entries (no identity merging is invented).
  // Related = the studios those films sit under.
  const performersFromFilms = (films) => aggregate(films,
    (it) => namesOf(it.actors),
    (it) => { const s = cleanName(it.studio); return s ? [s] : []; });

  // Genres: names in films' genre lists, aggregated like the other
  // directories. Related = studios; a film without genres joins none.
  const genresFromFilms = (films) => aggregate(films,
    (it) => namesOf(it.genres),
    (it) => { const s = cleanName(it.studio); return s ? [s] : []; });

  const SORTS = ['films', 'name', 'newest'];
  // Directory search/sort over the loaded entries only (the caller labels
  // it): search matches the name and its related names, accent-folded;
  // 'films' is most films first, 'name' A-Z, 'newest' latest film first
  // (an entry with no reported time sorts last, never as a fake epoch).
  function directoryView(entries, { q = '', sort = 'films' } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const needle = foldText(q);
    const shown = needle
      ? list.filter((e) => foldText(e.name).includes(needle)
        || (e.related || []).some((r) => foldText(r.name).includes(needle)))
      : list.slice();
    const mode = SORTS.includes(sort) ? sort : 'films';
    const indexed = shown.map((entry, i) => [entry, i]);
    if (mode === 'name') indexed.sort((a, b) => foldText(a[0].name).localeCompare(foldText(b[0].name)) || a[1] - b[1]);
    else if (mode === 'newest') {
      indexed.sort((a, b) => (b[0].newestAt ?? -1) - (a[0].newestAt ?? -1) || a[1] - b[1]);
    } else indexed.sort((a, b) => b[0].films - a[0].films || a[1] - b[1]);
    return {
      shown: indexed.map(([entry]) => entry),
      total: list.length,
      // 'empty' is the library holding none at all; 'no-match' is the
      // search narrowing a non-empty directory. Never conflated.
      emptyKind: !list.length ? 'empty' : !shown.length ? 'no-match' : null,
      sort: mode,
    };
  }

  // One studio/performer page from the loaded films, or null when the
  // name is not in the library (an honest dead end, never an empty page
  // pretending the studio exists). Films keep library order unless a
  // sort is asked for; chips carry their film counts within this page.
  function pageView(films, kind, name, { q = '', sort = '' } = {}) {
    const wanted = cleanName(name);
    if (!wanted || (kind !== 'studio' && kind !== 'performer' && kind !== 'genre')) return null;
    const entries = kind === 'studio' ? studiosFromFilms(films)
      : kind === 'genre' ? genresFromFilms(films) : performersFromFilms(films);
    const entry = entries.find((e) => e.name === wanted);
    if (!entry) return null;
    const own = kind === 'studio'
      ? filterFilms(films, { studio: wanted })
      : kind === 'genre' ? filterFilms(films, { genre: wanted })
        : filterFilms(films, { actor: wanted });
    const shown = filterFilms(own, { q, sort });
    return { kind, entry, films: shown, totalFilms: own.length, emptyKind: shown.length ? null : 'no-match' };
  }

  // Addresses. The name rides in the hash exactly as the existing studio
  // filter already puts it there (?studio=); nothing is written to
  // browser storage. Film tiles keep the films page address so the
  // existing player opens unchanged over the same filtered list.
  const studioHref = (name) => `#/adflix/studio/${encodeURIComponent(name)}`;
  const performerHref = (name) => `#/adflix/performer/${encodeURIComponent(name)}`;
  const genreHref = (name) => `#/adflix/genre/${encodeURIComponent(name)}`;
  function filmsHref({ studio = '', actor = '', genre = '', q = '', sort = '' } = {}) {
    const params = new URLSearchParams();
    if (studio) params.set('studio', studio);
    if (actor) params.set('actor', actor);
    if (genre) params.set('genre', genre);
    if (q) params.set('q', q);
    if (sort) params.set('sort', sort);
    return `#/adflix/films${params.toString() ? `?${params}` : ''}`;
  }
  // The watch page (3.1.3): the film id is one encoded segment; context
  // params (studio/actor/genre/q/seed/from) ride along so Up next and
  // Back keep the list the owner came from.
  // Video detail (3.2.7): owned films by library id, TPDB rows by
  // kind + provider id. Play from the detail keeps watchHref.
  function videoHref(target, context = {}) {
    const params = new URLSearchParams();
    for (const k of ['studio', 'actor', 'genre', 'q', 'sort', 'seed', 'from']) {
      if (context[k]) params.set(k, context[k]);
    }
    const base = target && target.filmId
      ? `#/adflix/film/${encodeURIComponent(target.filmId)}`
      : `#/adflix/video/${target && target.kind === 'movie' ? 'movie' : 'scene'}/${encodeURIComponent(target ? target.providerId : '')}`;
    return `${base}${params.toString() ? `?${params}` : ''}`;
  }
  const tpdbPerformerHref = (providerId) => `#/adflix/tpdb-performer/${encodeURIComponent(providerId)}`;
  function watchHref(id, context = {}) {
    const params = new URLSearchParams();
    for (const k of ['studio', 'actor', 'genre', 'q', 'sort', 'seed', 'from', 'queue']) {
      if (context[k]) params.set(k, context[k]);
    }
    return `#/adflix/watch/${encodeURIComponent(id)}${params.toString() ? `?${params}` : ''}`;
  }

  // The Adflix section tabs, current one marked. Films is the existing
  // page; Studios/Performers are the P9 directories; Metadata is the
  // 3.1.2 TPDB search/picker.
  function sectionTabs(current) {
    return [
      { id: 'home', label: 'Home', href: '#/adflix' },
      { id: 'films', label: 'Films', href: '#/adflix/films' },
      { id: 'studios', label: 'Studios', href: '#/adflix/studios' },
      { id: 'performers', label: 'Performers', href: '#/adflix/performers' },
      { id: 'genres', label: 'Genres', href: '#/adflix/genres' },
      { id: 'history', label: 'History', href: '#/adflix/history' },
      { id: 'favourites', label: 'Favourites', href: '#/adflix/favourites' },
      { id: 'metadata', label: 'Metadata', href: '#/adflix/metadata' },
    ].map((tab) => ({ ...tab, current: tab.id === current }));
  }

  // A performer's picture address from the server payload's performers
  // map, or null (the caller shows the initial disc). The tier the
  // server resolved -- override, nfo or actors -- is not re-decided
  // here; presence in the map with an image tier is the whole rule.
  function performerImageUrl(name, performers) {
    const row = performers && typeof performers === 'object' ? performers[name] : null;
    return row && row.image
      ? `/api/hub/adflix/performer-image?name=${encodeURIComponent(name)}`
      : null;
  }
  const performerMeta = (name, performers) =>
    (performers && typeof performers === 'object' && performers[name]) || null;

  // The metadata page address, optionally aimed at one film (target =
  // film id) or performer (target = cast name).
  function metadataHref({ kind = 'film', target = '' } = {}) {
    const params = new URLSearchParams();
    params.set('kind', kind === 'performer' ? 'performer' : kind === 'studio' ? 'studio' : 'film');
    if (target) params.set('target', target);
    return `#/adflix/metadata?${params}`;
  }

  // Cover side label (3.2.8): the back cover is only ever shown
  // labelled, and a pre-3.2.8 cached image is honest about possibly
  // being the back until the automatic refresh replaces it.
  const coverLabel = (side) => (side === 'back' ? 'Back cover only'
    : side === 'legacy' ? 'Cover refreshing' : null);
  // Performer chip colour by reported gender (TPDB-style): female
  // pink, male blue, trans purple, anything else/unknown neutral.
  const genderClass = (gender) => {
    const g = String(gender || '').toLowerCase();
    if (/trans/.test(g)) return 'gender-trans';
    if (/female|woman/.test(g)) return 'gender-female';
    if (/male|man/.test(g)) return 'gender-male';
    return 'gender-unknown';
  };
  const isMovieRow = (row) => !!row && (row.kind === 'movie'
    || (row.override && row.override.kind === 'movie'));

  // One TPDB candidate as the picker shows it: a heading, a subline
  // (year, studio, kind), the match mark the music picker uses, and
  // the proxied picture address the server gave it (never a hotlink).
  const MATCH_MARKS = { full: '✓', close: '≈', partial: '~', none: '?' };
  function candidateView(c) {
    const cand = c && typeof c === 'object' ? c : {};
    const heading = cleanName(cand.title) || cleanName(cand.name) || 'Untitled';
    const bits = [];
    if (Number.isFinite(cand.year)) bits.push(String(cand.year));
    if (cleanName(cand.studio)) bits.push(cand.studio);
    if (cleanName(cand.nationality)) bits.push(cand.nationality);
    if (cand.kind) bits.push(cand.kind === 'performer' ? 'Performer' : cand.kind === 'movie' ? 'Movie' : cand.kind === 'studio' ? 'Site' : 'Scene');
    if (cleanName(cand.shortName)) bits.push(cand.shortName);
    if (cleanName(cand.parent)) bits.push(cand.parent);
    if (cleanName(cand.network)) bits.push(cand.network);
    return {
      heading,
      subline: bits.join(' · '),
      mark: MATCH_MARKS[cand.match] || '?',
      match: cand.match || 'none',
      image: typeof cand.image === 'string' && cand.image ? cand.image : null,
      backImage: typeof cand.backImage === 'string' && cand.backImage ? cand.backImage : null,
      coverSide: cand.coverSide || null,
      coverLabel: coverLabel(cand.coverSide),
      isMovie: cand.kind === 'movie',
      actors: namesOf(cand.actors),
      aliases: namesOf(cand.aliases),
      plot: cleanName(cand.plot),
    };
  }

  // The label applied metadata carries wherever it shows.
  const metaSourceLabel = (source) => (source === 'tpdb' ? 'Metadata: TPDB' : null);

  // Which P9 view a sub path asks for: the films page (no sub), a
  // directory, or one studio/performer page. Anything else is the films
  // page, as unknown sub paths behaved before P9.
  function resolveSub(sub) {
    const [head, name] = Array.isArray(sub) ? sub : [];
    if (head === 'films') return { view: 'films' };
    if (head === 'studios') return { view: 'studios' };
    if (head === 'performers') return { view: 'performers' };
    if (head === 'genres') return { view: 'genres' };
    if (head === 'history') return { view: 'history' };
    if (head === 'favourites') return { view: 'favourites' };
    if (head === 'search') return { view: 'search' };
    if (head === 'metadata') return { view: 'metadata' };
    if (head === 'studio' && cleanName(name)) return { view: 'studio', name: cleanName(name) };
    if (head === 'performer' && cleanName(name)) return { view: 'performer', name: cleanName(name) };
    if (head === 'genre' && cleanName(name)) return { view: 'genre', name: cleanName(name) };
    if (head === 'watch' && typeof name === 'string' && name) return { view: 'watch', id: name };
    if (head === 'film' && typeof name === 'string' && name) return { view: 'video', filmId: name };
    if (head === 'video' && (name === 'scene' || name === 'movie')
      && typeof sub[2] === 'string' && sub[2]) {
      return { view: 'video', kind: name, providerId: sub[2] };
    }
    if (head === 'tpdb-performer' && typeof name === 'string' && name) {
      return { view: 'tpdb-performer', providerId: name };
    }
    // No sub path is Home (3.1.3); hub.js still routes a bare
    // #/adflix?studio=/open= link to Films/the legacy player so old
    // bookmarks keep working. Unknown sub paths are Home too.
    return { view: 'home' };
  }

  // --- 3.1.3 viewing state, home rows, up next, queue -------------------
  // state: { [film id]: { favourite, seen, position, duration,
  // updatedAt, watchedAt, plays } } from the server payload.
  const stateOf = (state, id) => (state && typeof state === 'object' && state[id]) || null;
  function progressPct(row) {
    if (!row || !row.position || !row.duration) return null;
    return Math.max(2, Math.min(100, Math.round((row.position / row.duration) * 100)));
  }
  const SEEN_FRACTION = 0.9;
  const isSeenAt = (t, d) => Number.isFinite(t) && Number.isFinite(d) && d > 0 && t >= d * SEEN_FRACTION;
  function stateLists(films, state) {
    const byId = new Map((Array.isArray(films) ? films : []).map((it) => [it.id, it]));
    const rows = Object.entries(state && typeof state === 'object' ? state : {})
      .filter(([id]) => byId.has(id));
    const pick = (fn, key) => rows.filter(([, r]) => fn(r))
      .sort((a, b) => (b[1][key] || 0) - (a[1][key] || 0))
      .map(([id]) => byId.get(id));
    return {
      continueWatching: pick((r) => r.position > 0 && !r.seen, 'updatedAt'),
      history: pick((r) => r.watchedAt, 'watchedAt'),
      favourites: pick((r) => r.favourite, 'updatedAt'),
    };
  }
  // Home rows: only rows with something in them, in YouTube order.
  function homeRows(films, state, limit = 12) {
    const lists = stateLists(films, state);
    const rows = [];
    if (lists.continueWatching.length) rows.push({ id: 'continue', title: 'Continue watching', films: lists.continueWatching.slice(0, limit), href: '#/adflix/history' });
    const recent = (Array.isArray(films) ? films : []).slice(0, limit);
    if (recent.length) rows.push({ id: 'recent', title: 'Recently added', films: recent, href: '#/adflix/films' });
    if (lists.favourites.length) rows.push({ id: 'favourites', title: 'Favourites', films: lists.favourites.slice(0, limit), href: '#/adflix/favourites' });
    return rows;
  }
  // Up next: same studio first, then shared performer, then shared
  // genre, then the rest of the library; deterministic within a tier
  // (library order). The current film never appears.
  function upNext(films, current, limit = 20) {
    if (!current) return [];
    const cast = new Set(namesOf(current.actors));
    const genres = new Set(namesOf(current.genres));
    const tier = (it) => {
      if (current.studio && it.studio === current.studio) return 0;
      if (namesOf(it.actors).some((a) => cast.has(a))) return 1;
      if (namesOf(it.genres).some((g) => genres.has(g))) return 2;
      return 3;
    };
    return (Array.isArray(films) ? films : [])
      .filter((it) => it && it.id !== current.id)
      .map((it, i) => [tier(it), i, it])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .slice(0, limit).map((p) => p[2]);
  }
  // Search results grouped like the other sections: films, studios,
  // performers, genres. Empty query groups nothing.
  function searchAll(films, q) {
    const needle = foldText(q);
    if (!needle) return { films: [], studios: [], performers: [], genres: [] };
    const match = (entries) => entries.filter((e) => foldText(e.name).includes(needle));
    return {
      films: filterFilms(films, { q }),
      studios: match(studiosFromFilms(films)),
      performers: match(performersFromFilms(films)),
      genres: match(genresFromFilms(films)),
    };
  }
  // Play queue: an ordered id list plus the current index. Pure ops so
  // reorder/remove/next are testable; hub.js owns persistence of the
  // queue itself (session only -- a queue is not history).
  function makeQueue(ids, startId) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && x))];
    const index = Math.max(0, list.indexOf(startId));
    return { ids: list, index: list.length ? index : -1 };
  }
  const queueCurrent = (q) => (q && q.index >= 0 ? q.ids[q.index] || null : null);
  function queueStep(q, by) {
    if (!q || !q.ids.length) return q;
    const index = Math.min(q.ids.length - 1, Math.max(0, q.index + by));
    return { ids: q.ids.slice(), index };
  }
  function queueMove(q, from, to) {
    if (!q || from < 0 || from >= q.ids.length || to < 0 || to >= q.ids.length) return q;
    const ids = q.ids.slice();
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id);
    return { ids, index: ids.indexOf(queueCurrent(q)) };
  }
  function queueRemove(q, at) {
    if (!q || at < 0 || at >= q.ids.length) return q;
    const current = queueCurrent(q);
    const ids = q.ids.filter((_, i) => i !== at);
    let index = ids.indexOf(current);
    if (index < 0) index = Math.min(at, ids.length - 1);
    return { ids, index };
  }
  function queueAdd(q, id) {
    if (!id) return q;
    if (!q || !q.ids.length) return { ids: [id], index: 0 };
    if (q.ids.includes(id)) return q;
    return { ids: [...q.ids, id], index: q.index };
  }
  // Deterministic shuffle from a seed string (same seed, same order),
  // matching the films page's existing seed shuffle idea.
  function shuffled(ids, seed) {
    const hash = (str) => { let h = 2166136261; for (const c of String(str)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
    return (Array.isArray(ids) ? ids : []).slice()
      .sort((a, b) => hash(seed + a) - hash(seed + b) || String(a).localeCompare(String(b)));
  }


  // --- 3.2.6 performers -------------------------------------------------
  // The server payload's performers map now names every cast member
  // (picture tier, confirmed override summary, cached-detail summary,
  // local favourite/follow/own rating). These helpers shape the list
  // cards and the performer page tabs; nothing here invents a field
  // the payload did not carry.
  const ageOf = (birthday, at = new Date()) => {
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(birthday || ''))) return null;
    const [y, m, d] = String(birthday).slice(0, 10).split('-').map(Number);
    let age = at.getFullYear() - y;
    if (at.getMonth() + 1 < m || (at.getMonth() + 1 === m && at.getDate() < d)) age -= 1;
    return age >= 0 && age <= 130 ? age : null;
  };
  // 0-5 rating -> five star slots ('full' | 'half' | 'empty'), or null
  // when no rating is known (no empty stars pretending a zero).
  function stars(rating) {
    const n = Number(rating);
    if (!Number.isFinite(n) || n <= 0 || n > 5) return null;
    return [1, 2, 3, 4, 5].map((i) => (n >= i - 0.25 ? 'full' : n >= i - 0.75 ? 'half' : 'empty'));
  }
  const starText = (rating) => {
    const slots = stars(rating);
    return slots ? slots.map((s) => (s === 'full' ? '★' : s === 'half' ? '⯨' : '☆')).join('') : null;
  };

  // One directory entry + its payload row -> a list card model.
  function performerCard(entry, performers) {
    const row = performerMeta(entry && entry.name, performers) || {};
    const detail = row.detail || {};
    const override = row.override || {};
    const rating = detail.rating ?? override.rating ?? row.userRating ?? null;
    const birthday = detail.birthday || override.birthday || null;
    return {
      ...entry,
      image: row.image || null,
      linked: !!row.override,
      favourite: !!row.favourite,
      following: !!row.following,
      userRating: row.userRating || null,
      rating,
      gender: detail.gender || override.gender || null,
      country: detail.nationality || override.nationality || null,
      age: ageOf(birthday),
      aliases: detail.aliases && detail.aliases.length ? detail.aliases : (override.aliases || []),
    };
  }
  const PERFORMER_SORTS = ['films', 'name', 'rating', 'recent'];
  const PERFORMER_FILTERS = ['all', 'favourites', 'following', 'linked', 'picture'];
  // Search (name, aliases, studios), filter and sort for the
  // performers list. Unknown rating/age sorts last, never as zero
  // pretending to be a real value; ties keep library order.
  function performerListView(entries, performers, { q = '', sort = 'films', filter = 'all' } = {}) {
    const cards = (Array.isArray(entries) ? entries : []).map((e) => performerCard(e, performers));
    const needle = foldText(q);
    const mode = PERFORMER_SORTS.includes(sort) ? sort : 'films';
    const keep = PERFORMER_FILTERS.includes(filter) ? filter : 'all';
    const shown = cards.filter((c) => {
      if (keep === 'favourites' && !c.favourite) return false;
      if (keep === 'following' && !c.following) return false;
      if (keep === 'linked' && !c.linked) return false;
      if (keep === 'picture' && !c.image) return false;
      if (!needle) return true;
      return foldText(c.name).includes(needle)
        || c.aliases.some((a) => foldText(a).includes(needle))
        || (c.related || []).some((r) => foldText(r.name).includes(needle))
        || foldText(c.country).includes(needle);
    });
    const indexed = shown.map((card, i) => [card, i]);
    if (mode === 'name') indexed.sort((a, b) => foldText(a[0].name).localeCompare(foldText(b[0].name)) || a[1] - b[1]);
    else if (mode === 'rating') indexed.sort((a, b) => (b[0].rating ?? -1) - (a[0].rating ?? -1) || b[0].films - a[0].films || a[1] - b[1]);
    else if (mode === 'recent') indexed.sort((a, b) => (b[0].newestAt ?? -1) - (a[0].newestAt ?? -1) || a[1] - b[1]);
    else indexed.sort((a, b) => b[0].films - a[0].films || a[1] - b[1]);
    return {
      shown: indexed.map(([card]) => card),
      total: cards.length,
      emptyKind: !cards.length ? 'empty' : !indexed.length ? 'no-match' : null,
      sort: mode,
      filter: keep,
    };
  }

  // Filmography tab (Scenes / Movies): client-side search over the
  // cached rows plus paging. Owned rows keep their library jump;
  // not-owned rows are marked, never given a download action.
  function filmographyView(rows, { q = '', shown = 24 } = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const needle = foldText(q);
    const matched = needle
      ? list.filter((r) => foldText(r.title).includes(needle) || foldText(r.studio).includes(needle)
        || String(r.year || '').includes(needle))
      : list.slice();
    const limit = Math.max(1, Math.min(Number(shown) || 24, matched.length || 1));
    return {
      shown: matched.slice(0, limit),
      total: list.length,
      matched: matched.length,
      owned: list.filter((r) => r.ownedFilmId).length,
      hasMore: matched.length > limit,
      emptyKind: !list.length ? 'empty' : !matched.length ? 'no-match' : null,
    };
  }

  // External sites with a show-more cut. Only https rows the server
  // already sanitised are linked; anything else is dropped here too.
  function sitesView(sites, { expanded = false, limit = 6 } = {}) {
    const list = (Array.isArray(sites) ? sites : [])
      .filter((s) => s && typeof s.url === 'string' && s.url.startsWith('https://'));
    return {
      shown: expanded ? list : list.slice(0, limit),
      total: list.length,
      hasMore: !expanded && list.length > limit,
    };
  }

  // Info table rows from a detail/override summary (3.2.7): every
  // reported field in reference order, real data only.
  function infoRows(detail, at = new Date()) {
    const d = detail || {};
    const age = ageOf(d.birthday, at);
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
    return rows.filter(([, v]) => cleanName(v)).map(([label, value]) => ({ label, value: cleanName(value) }));
  }

  // Gallery stepper (3.2.7): one image/step at a time. Pure decisions
  // hub.js wires to wheel/touch/drag/arrows: a gesture must pass the
  // threshold, then exactly one step, then a cooldown swallows the
  // momentum tail so a flick never skips images.
  const GALLERY_STEP = { wheelThreshold: 24, dragThreshold: 48, cooldownMs: 350 };
  function galleryStep(state, delta, now = Date.now(), force = false) {
    const st = state || { index: 0, count: 0, lastAt: 0 };
    if (!st.count || (!force && now - (st.lastAt || 0) < GALLERY_STEP.cooldownMs)) {
      return { index: st.index || 0, moved: false, lastAt: st.lastAt || 0 };
    }
    const dir = delta > 0 ? 1 : delta < 0 ? -1 : 0;
    if (!dir) return { index: st.index || 0, moved: false, lastAt: st.lastAt || 0 };
    const index = Math.max(0, Math.min(st.count - 1, (st.index || 0) + dir));
    return { index, moved: index !== (st.index || 0), lastAt: index !== (st.index || 0) ? now : (st.lastAt || 0) };
  }
  // Wheel: accumulate small deltas until the threshold, one step per
  // gesture; the accumulator resets on direction change and after a step.
  function galleryWheel(state, deltaY, deltaX, now = Date.now()) {
    const st = state || { index: 0, count: 0, lastAt: 0, acc: 0 };
    const delta = Math.abs(deltaX || 0) > Math.abs(deltaY || 0) ? deltaX : deltaY;
    if (!delta) return { ...st, moved: false };
    const acc = (Math.sign(delta) === Math.sign(st.acc || 0) ? (st.acc || 0) : 0) + delta;
    if (Math.abs(acc) < GALLERY_STEP.wheelThreshold) return { ...st, acc, moved: false };
    const stepped = galleryStep(st, acc, now);
    return { ...st, ...stepped, acc: stepped.moved ? 0 : acc };
  }
  // Drag/swipe: below the threshold nothing moves (snap back); past
  // it exactly one step in the swipe direction.
  function galleryDrag(state, dx, now = Date.now()) {
    const st = state || { index: 0, count: 0, lastAt: 0 };
    if (Math.abs(dx || 0) < GALLERY_STEP.dragThreshold) return { ...st, moved: false };
    const stepped = galleryStep(st, dx < 0 ? 1 : -1, now);
    return { ...st, ...stepped };
  }

  // Video detail helpers (3.2.7).
  const countryFlag = (code) => (/^[A-Za-z]{2}$/.test(String(code || ''))
    ? String(code).toUpperCase().replace(/./g, (c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65))
    : null);
  function durationText(sec) {
    const n = Math.round(Number(sec));
    if (!Number.isFinite(n) || n <= 0) return null;
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }
  function videoInfoRows(video) {
    const v = video || {};
    const rows = [
      ['UUID', v.uuid],
      ['ID', v.numericId !== null && v.numericId !== undefined ? String(v.numericId) : null],
      ['Studio', v.studio],
      ['Studio code', v.studioCode],
      ['Director', Array.isArray(v.directors) && v.directors.length ? v.directors.join(', ') : null],
      ['Date', v.date],
      ['Duration', durationText(v.durationSec)],
      ['Added', v.added],
    ];
    return rows.filter(([, val]) => cleanName(val)).map(([label, value]) => ({ label, value: cleanName(value) }));
  }
  // Merge a fetched filmography page into the loaded rows (dedupe by
  // provider id, else title+year), keeping order.
  function mergeFilmography(rows, pageRows) {
    const out = (Array.isArray(rows) ? rows : []).slice();
    const keyOf = (r) => (r.providerId ? `id:${r.providerId}` : `t:${foldText(r.title)}:${r.year || ''}`);
    const seen = new Set(out.map(keyOf));
    for (const row of Array.isArray(pageRows) ? pageRows : []) {
      if (!seen.has(keyOf(row))) { seen.add(keyOf(row)); out.push(row); }
    }
    return out;
  }

  // Performer page tabs. Scenes/Movies exist only with a confirmed
  // TPDB link (their counts may still be unknown); Info & sites and
  // Accounts always exist so the link state is reachable.
  function performerTabs({ linked = false, libraryCount = 0, scenesCount = null, moviesCount = null } = {}) {
    return [
      { id: 'library', label: 'In your library', count: libraryCount },
      ...(linked ? [
        { id: 'scenes', label: 'Scenes', count: scenesCount },
        { id: 'movies', label: 'Movies', count: moviesCount },
      ] : []),
      { id: 'info', label: 'Info & sites', count: null },
      { id: 'accounts', label: 'Accounts', count: null },
    ];
  }


  // --- 3.2.8 studios = TPDB sites ---------------------------------------
  // The server payload's studios map names every library studio
  // (linked site summary, logo/banner presence, rating, local
  // favourite/own rating). Cards are logo cards like TPDB's sites
  // list; an unlinked studio keeps an honest initial tile.
  const studioMeta = (name, studios) =>
    (studios && typeof studios === 'object' ? studios[name] : null) || null;
  function studioCard(entry, studios) {
    const row = studioMeta(entry && entry.name, studios) || {};
    const detail = row.detail || {};
    const override = row.override || {};
    return {
      ...entry,
      linked: !!row.linked,
      logo: !!row.logo,
      banner: !!row.banner,
      rating: row.rating ?? null,
      favourite: !!row.favourite,
      userRating: row.userRating || null,
      siteName: override.name || null,
      shortName: override.shortName || null,
      counts: detail.counts || { scenes: null, movies: null },
      stale: !!detail.stale,
    };
  }
  const STUDIO_SORTS = ['films', 'name', 'rating', 'newest'];
  const STUDIO_LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const studioLetter = (name) => {
    const first = foldText(name).charAt(0).toUpperCase();
    return /[A-Z]/.test(first) ? first : '#';
  };
  function studioListView(entries, studios, { q = '', sort = 'films', letter = '' } = {}) {
    const cards = (Array.isArray(entries) ? entries : []).map((e) => studioCard(e, studios));
    const needle = foldText(q);
    const mode = STUDIO_SORTS.includes(sort) ? sort : 'films';
    const shown = cards.filter((c) => {
      if (letter && studioLetter(c.name) !== letter) return false;
      if (!needle) return true;
      return foldText(c.name).includes(needle)
        || foldText(c.siteName).includes(needle)
        || foldText(c.shortName).includes(needle)
        || (c.related || []).some((r) => foldText(r.name).includes(needle));
    });
    const indexed = shown.map((card, i) => [card, i]);
    if (mode === 'name') indexed.sort((a, b) => foldText(a[0].name).localeCompare(foldText(b[0].name)) || a[1] - b[1]);
    else if (mode === 'rating') indexed.sort((a, b) => (b[0].rating ?? -1) - (a[0].rating ?? -1) || b[0].films - a[0].films || a[1] - b[1]);
    else if (mode === 'newest') indexed.sort((a, b) => (b[0].newestAt ?? -1) - (a[0].newestAt ?? -1) || a[1] - b[1]);
    else indexed.sort((a, b) => b[0].films - a[0].films || a[1] - b[1]);
    return {
      shown: indexed.map(([card]) => card),
      total: cards.length,
      letters: STUDIO_LETTERS.filter((l) => cards.some((c) => studioLetter(c.name) === l)),
      emptyKind: !cards.length ? 'empty' : !indexed.length ? 'no-match' : null,
      sort: mode,
      letter: letter || '',
    };
  }
  function studioInfoRows(detail) {
    const d = detail || {};
    const rows = [
      ['UUID', d.uuid || (/^[0-9a-f-]{36}$/i.test(String(d.providerId || '')) ? d.providerId : null)],
      ['ID', d.numericId !== null && d.numericId !== undefined ? String(d.numericId) : null],
      ['Short name', d.shortName],
      ['Parent', d.parent],
      ['Network', d.network],
      ['Site', d.url],
    ];
    return rows.filter(([, v]) => cleanName(v))
      .map(([label, value]) => ({ label, value: cleanName(value) }));
  }
  // Exact-name suggestion only: a candidate whose folded name or
  // short name equals the studio name is marked, never auto-linked.
  const isExactSiteSuggestion = (candidate, studioName) => {
    const wanted = foldText(studioName);
    return !!wanted && [candidate && candidate.name, candidate && candidate.shortName]
      .some((n) => foldText(n) === wanted);
  };

  const api = {
    foldText, filmText, filterFilms, studiosFromFilms, performersFromFilms,
    genresFromFilms, directoryView, pageView, studioHref, performerHref,
    genreHref, filmsHref, watchHref, sectionTabs, resolveSub, SORTS,
    performerImageUrl, performerMeta, metadataHref, candidateView,
    metaSourceLabel, MATCH_MARKS, coverLabel, genderClass, isMovieRow,
    stateOf, progressPct, isSeenAt, SEEN_FRACTION, stateLists, homeRows,
    upNext, searchAll, makeQueue, queueCurrent, queueStep, queueMove,
    queueRemove, queueAdd, shuffled,
    ageOf, stars, starText, performerCard, performerListView,
    videoHref, tpdbPerformerHref, GALLERY_STEP, galleryStep, galleryWheel, galleryDrag,
    countryFlag, durationText, videoInfoRows, mergeFilmography,
    PERFORMER_SORTS, PERFORMER_FILTERS, filmographyView, sitesView,
    infoRows, performerTabs, studioMeta, studioCard, studioListView,
    STUDIO_SORTS, STUDIO_LETTERS, studioLetter, studioInfoRows, isExactSiteSuggestion,
  };
  root.GrabbitAdflix = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
