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
  function filterFilms(films, { studio = '', actor = '', q = '', sort = '' } = {}) {
    const needle = String(q || '').toLowerCase();
    const list = (Array.isArray(films) ? films : [])
      .filter((it) => it && typeof it === 'object')
      .filter((it) => !studio || it.studio === studio)
      .filter((it) => !actor || namesOf(it.actors).includes(actor))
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
    if (!wanted || (kind !== 'studio' && kind !== 'performer')) return null;
    const entries = kind === 'studio' ? studiosFromFilms(films) : performersFromFilms(films);
    const entry = entries.find((e) => e.name === wanted);
    if (!entry) return null;
    const own = kind === 'studio'
      ? filterFilms(films, { studio: wanted })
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
  function filmsHref({ studio = '', actor = '', q = '', sort = '' } = {}) {
    const params = new URLSearchParams();
    if (studio) params.set('studio', studio);
    if (actor) params.set('actor', actor);
    if (q) params.set('q', q);
    if (sort) params.set('sort', sort);
    return `#/adflix${params.toString() ? `?${params}` : ''}`;
  }

  // The Adflix section tabs, current one marked. Films is the existing
  // page; Studios/Performers are the P9 directories; Metadata is the
  // 3.1.2 TPDB search/picker.
  function sectionTabs(current) {
    return [
      { id: 'films', label: 'Films', href: '#/adflix' },
      { id: 'studios', label: 'Studios', href: '#/adflix/studios' },
      { id: 'performers', label: 'Performers', href: '#/adflix/performers' },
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
    params.set('kind', kind === 'performer' ? 'performer' : 'film');
    if (target) params.set('target', target);
    return `#/adflix/metadata?${params}`;
  }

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
    if (cand.kind) bits.push(cand.kind === 'performer' ? 'Performer' : cand.kind === 'movie' ? 'Movie' : 'Scene');
    return {
      heading,
      subline: bits.join(' · '),
      mark: MATCH_MARKS[cand.match] || '?',
      match: cand.match || 'none',
      image: typeof cand.image === 'string' && cand.image ? cand.image : null,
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
    if (head === 'studios') return { view: 'studios' };
    if (head === 'performers') return { view: 'performers' };
    if (head === 'metadata') return { view: 'metadata' };
    if (head === 'studio' && cleanName(name)) return { view: 'studio', name: cleanName(name) };
    if (head === 'performer' && cleanName(name)) return { view: 'performer', name: cleanName(name) };
    return { view: 'films' };
  }

  const api = {
    foldText, filmText, filterFilms, studiosFromFilms, performersFromFilms,
    directoryView, pageView, studioHref, performerHref, filmsHref,
    sectionTabs, resolveSub, SORTS,
    performerImageUrl, performerMeta, metadataHref, candidateView,
    metaSourceLabel, MATCH_MARKS,
  };
  root.GrabbitAdflix = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
