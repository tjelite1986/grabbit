'use strict';
// Grabbit 3.1 P3c: advanced download + remaining Classic functions model.
//
// Pure shaping only: this file fetches nothing, stores nothing and makes no
// audience or classification decision. hub.js loads the existing payloads
// (/api/jobs/start parameters, /api/history, /api/playlists, /api/search,
// /api/health, /api/sites) and passes them in. The parameter names and the
// field-visibility rules mirror Classic's download sheet (public/index.html
// buildQuery/syncSheet); the server re-validates every value (enum parsers,
// the extra-args allowlist in parseExtraArgs), so nothing here widens what
// the backend accepts. A number the payload cannot answer stays null and
// renders as an honest unknown, never a guessed zero.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  const AUDIO_DESTS = ['navidrome', 'audiobooks', 'stories', 'audio'];
  const BOOK_DESTS = ['audiobooks', 'stories', 'audio'];
  const QUALITIES = ['', '2160', '1440', '1080', '720', '480', '360'];
  const CONTAINERS = ['mp4', 'mkv', 'webm'];
  const AUDIO_FORMATS = ['best', 'm4a', 'mp3', 'opus', 'flac', 'wav', 'vorbis', 'aac', 'alac'];
  // Audio tracks one file may carry (the server's MAX_PICK).
  const MAX_AUDIO_LANGS = 4;
  const AUDIO_BITRATES = ['', '320', '256', '192', '160', '128', '96'];
  const SPONSOR_MODES = ['', 'remove', 'mark'];
  const NAV_LIBS = ['main', 'kids'];
  const RELEASES = ['album', 'single', 'ep'];

  const isAudioDest = (dest) => AUDIO_DESTS.includes(dest);
  const isBookDest = (dest) => BOOK_DESTS.includes(dest);

  // The sheet's starting values: Classic's per-download extras are off, the
  // rest comes from the P3b download defaults (the same browser storage
  // Classic reads). hub.js passes the sanitised defaults in; anything
  // missing or out of enum falls back to Classic's own default.
  function sheetDefaults(defaults) {
    const d = defaults && typeof defaults === 'object' ? defaults : {};
    const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
    return {
      quality: pick(d.quality, QUALITIES, ''),
      container: pick(d.container, CONTAINERS, 'mp4'),
      afmt: pick(d.afmt, AUDIO_FORMATS, 'm4a'),
      aq: pick(d.aq, AUDIO_BITRATES, ''),
      folder: typeof d.folder === 'string' && d.folder ? d.folder : 'videos',
      navLib: pick(d.navLib, NAV_LIBS, 'main'),
      device: d.device === undefined ? true : !!d.device,
      web: !!d.web,
      // Per-download extras, off/empty until the owner sets them (Classic).
      audioOnly: false,
      thumb: false,
      subs: false,
      alang: '',
      sponsor: '',
      cuts: '',
      split: false,
      xargs: '',
      at: '',
      title: '',
      creator: '',
      tags: '',
      newFolder: '',
      musicTitle: '',
      musicArtists: '',
      musicRelease: 'album',
      musicAlbum: '',
      musicTrack: '',
      musicDate: '',
      musicGenres: '',
      bookAuthor: '',
      bookTitle: '',
      bookPart: '',
      bookDate: '',
      bookGenres: '',
    };
  }

  // Which sheet fields apply to a Hub destination value (server, smart,
  // main, platform, 18plus, navidrome, audiobooks, stories, audio).
  // Classic's syncSheet rules, mapped onto the Hub's destination list:
  // container/embed extras only for a plain server-library video save
  // (smart routing picks its own destination, so it cannot promise them),
  // SponsorBlock for server videos and any audio extraction, cuts/split
  // for the server and book libraries on a single link, the tag fields
  // only where they name the file, scheduling/device only for one job.
  function visibleFields(dest, sheet, batch) {
    const s = sheet && typeof sheet === 'object' ? sheet : {};
    const audioDest = isAudioDest(dest);
    const bookDest = isBookDest(dest);
    const audioOnly = dest === 'server' && !!s.audioOnly;
    const audioish = audioDest || audioOnly;
    const serverVideo = dest === 'server' && !audioOnly;
    const cutsOk = !batch && (dest === 'server' || bookDest);
    return {
      audioOnly: dest === 'server',
      quality: !audioish,
      // Audio language: one resolved link only; hub.js hides it when the
      // source has no choice to offer.
      audioLang: !batch,
      container: serverVideo,
      thumb: serverVideo,
      subs: serverVideo,
      sponsor: serverVideo || audioish,
      audioFormat: audioish,
      cuts: cutsOk,
      split: cutsOk && (serverVideo || bookDest),
      xargs: true,
      at: !batch,
      title: !batch && !audioDest,
      creator: !audioDest,
      tags: !batch && !audioDest,
      folder: serverVideo,
      navLib: dest === 'navidrome',
      music: dest === 'navidrome' && !batch,
      book: bookDest && !batch,
      device: !batch,
    };
  }

  // The /api/jobs/start parameters the sheet adds, as a plain object.
  // Only fields that apply (visibleFields) and differ from "leave it to
  // the server" are sent, exactly like Classic's buildQuery: quality only
  // when capped, container only when not mp4, tags only when the owner
  // typed something (an untouched empty field must not clear a clip's
  // tags), music/book fields only when filled. `now` is injectable so the
  // schedule rule (future only) is testable. Returns { params } or
  // { error } for the one client-side refusal Classic also makes in
  // effect: smart routing cannot be combined with cutting/splitting
  // (the server refuses it too; saying so here keeps the typed sheet).
  function sheetParams(dest, sheet, { batch = false, now = Date.now() } = {}) {
    const s = sheet && typeof sheet === 'object' ? sheet : {};
    const vis = visibleFields(dest, s, batch);
    const text = (v) => String(v == null ? '' : v).trim();
    if (dest === 'smart' && (text(s.cuts) || s.split)) {
      return { error: 'Cutting or splitting needs the server library (or an audiobook library) - smart routing cannot be combined with it.' };
    }
    const p = {};
    if (vis.audioOnly && s.audioOnly) p.audio = '1';
    if (vis.quality && QUALITIES.includes(s.quality) && s.quality) p.quality = s.quality;
    if (vis.container && CONTAINERS.includes(s.container) && s.container !== 'mp4') p.container = s.container;
    if (vis.thumb && s.thumb) p.thumb = '1';
    if (vis.subs && s.subs) p.subs = '1';
    if (vis.audioLang) {
      // Ticked languages in order. Several tracks in one file is a server
      // library video save; anything else gets the first one.
      const langs = text(s.alang).split(',').map((l) => l.trim())
        .filter((l, i, all) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/.test(l) && all.indexOf(l) === i)
        .slice(0, vis.container ? MAX_AUDIO_LANGS : 1);
      if (langs.length) p.alang = langs.join(',');
    }
    if (vis.sponsor && SPONSOR_MODES.includes(s.sponsor) && s.sponsor) p.sponsor = s.sponsor;
    if (vis.audioFormat) {
      if (AUDIO_FORMATS.includes(s.afmt)) p.afmt = s.afmt;
      if (AUDIO_BITRATES.includes(s.aq) && s.aq) p.aq = s.aq;
    }
    if (vis.folder) {
      const folder = s.folder === '__new__' ? text(s.newFolder) : text(s.folder);
      if (folder) p.folder = folder;
    }
    if (vis.navLib && NAV_LIBS.includes(s.navLib)) p.lib = s.navLib;
    if (vis.title && text(s.title)) p.title = text(s.title);
    if (vis.creator && text(s.creator)) p.creator = text(s.creator);
    if (vis.tags && text(s.tags)) p.tags = text(s.tags);
    if (vis.music) {
      if (text(s.musicTitle)) p.title = text(s.musicTitle);
      if (text(s.musicArtists)) p.artists = text(s.musicArtists);
      const rel = RELEASES.includes(s.musicRelease) ? s.musicRelease : 'album';
      if (rel !== 'album') p.release = rel;
      if (rel !== 'single' && text(s.musicAlbum)) p.album = text(s.musicAlbum);
      if (rel !== 'single' && text(s.musicTrack)) p.track = text(s.musicTrack);
      if (text(s.musicDate)) p.date = text(s.musicDate);
      if (text(s.musicGenres)) p.genres = text(s.musicGenres);
    }
    if (vis.book) {
      if (text(s.bookAuthor)) p.artists = text(s.bookAuthor);
      if (text(s.bookTitle)) p.album = text(s.bookTitle);
      // With chapter splitting on, each chapter titles itself.
      if (text(s.bookPart) && !s.split) p.title = text(s.bookPart);
      if (text(s.bookDate)) p.date = text(s.bookDate);
      if (text(s.bookGenres)) p.genres = text(s.bookGenres);
    }
    if (vis.cuts && text(s.cuts)) p.sections = text(s.cuts);
    if (vis.split && s.split) p.split = '1';
    if (vis.xargs && text(s.xargs)) p.xargs = text(s.xargs);
    if (vis.at && text(s.at)) {
      const t = new Date(s.at).getTime();
      if (Number.isFinite(t) && t > now) p.at = String(t);
    }
    if (vis.device) p.device = s.device ? '1' : '0';
    return { params: p };
  }

  // --- History (Classic Downloads tab) --------------------------------------
  // Kind from the saved filename/channel, Classic's itemKind exactly.
  function historyKind(it) {
    const e = it && typeof it === 'object' ? it : {};
    const f = String(e.filename || '').toLowerCase();
    const ch = String(e.channel || '');
    if (/\.(mp3|m4a|m4b|opus|ogg|aac|flac)$/.test(f) || /^(audio|navidrome|audiobooks|audio-stories|audio-other)\//.test(ch)) return 'audio';
    if (/\.(jpg|jpeg|png|webp|gif)$/.test(f) || /photos$/.test(ch)) return 'image';
    return 'video';
  }
  const HISTORY_FILTERS = [
    { id: 'all', label: 'All' },
    { id: 'video', label: 'Video' },
    { id: 'audio', label: 'Audio' },
    { id: 'image', label: 'Images' },
    { id: 'failed', label: 'Failed' },
  ];
  // Newest first as the server sends it; sort 'old' reverses, Classic's
  // rule. Failures are their own filter; the type filters list real saves
  // only. The text search is the one addition (title/creator/channel),
  // client-side over the loaded window.
  function historyRows(items, { filter = 'all', sort = 'new', q = '' } = {}) {
    const needle = String(q || '').trim().toLowerCase();
    let rows = (Array.isArray(items) ? items : []).filter(Boolean).map((it) => ({
      id: String(it.id || ''),
      title: String(it.title || it.filename || 'download'),
      creator: it.creator ? String(it.creator) : null,
      channel: String(it.channel || ''),
      kind: historyKind(it),
      error: it.error ? String(it.error) : null,
      where: it.error ? 'failed' : it.imported ? 'imported' : it.device ? 'on device' : 'saved',
      time: Number.isFinite(it.time) ? it.time : null,
      sourceUrl: /^https?:\/\//i.test(String(it.sourceUrl || '')) ? String(it.sourceUrl) : null,
      thumbnail: it.thumbnail ? String(it.thumbnail) : null,
      adult: String(it.channel || '').includes('18plus'),
    }));
    if (filter === 'failed') rows = rows.filter((r) => r.error);
    else if (filter !== 'all') rows = rows.filter((r) => !r.error && r.kind === filter);
    if (needle) {
      rows = rows.filter((r) => [r.title, r.creator, r.channel].filter(Boolean)
        .some((v) => v.toLowerCase().includes(needle)));
    }
    if (sort === 'old') rows.reverse();
    return rows;
  }

  // --- Playlists --------------------------------------------------------------
  // The /api/music-meta query for the sheet's lookup, Classic's musicLookup:
  // artist and title from the tag fields, the channel alongside (it is often
  // the catalogue's artist name when the credit line is shorter), the source
  // title as `q` when the fields carry no credit of their own (the server
  // reads the credit line out of it), and the video's tags for the genre fallback. A typed
  // free-text query replaces all of that: it goes alone as `q`, so a search
  // for something else is not pulled back towards the source's channel.
  // Returns '' when there is nothing to search for.
  function musicMetaQuery({ query = '', artist = '', title = '', channel = '', sourceTitle = '', tags = [] } = {}) {
    const text = (v) => String(v == null ? '' : v).trim().slice(0, 200);
    const p = new URLSearchParams();
    const free = text(query);
    if (free) {
      p.set('q', free);
    } else {
      // A title field still holding the untouched source title (the sheet
      // prefills it when the source names no track) is a raw video title:
      // it goes as `q` like an empty field would, never as `title`.
      const raw = !text(artist) && text(title) === text(sourceTitle);
      if (text(artist)) p.set('artist', text(artist));
      if (text(title) && !raw) p.set('title', text(title));
      if (text(channel)) p.set('channel', text(channel));
      if (!text(artist) && (raw || !text(title)) && text(sourceTitle)) p.set('q', text(sourceTitle));
    }
    if (![...p.keys()].length) return '';
    const list = (Array.isArray(tags) ? tags : []).map(text).filter(Boolean).slice(0, 20);
    if (list.length) p.set('tags', list.join(';'));
    return p.toString();
  }

  // One saved playlist row: the music-library switch and the failure
  // counters Classic showed as chips, with the same words.
  function playlistRow(p) {
    const pl = p && typeof p === 'object' ? p : {};
    const lib = pl.lib === 'kids' ? 'kids' : 'main';
    return {
      id: String(pl.id || ''),
      name: String(pl.name || ''),
      lib,
      libLabel: lib === 'kids' ? 'Kids library' : 'My music',
      nextLib: lib === 'kids' ? 'main' : 'kids',
      watch: !!pl.watch,
      exhausted: Number.isSafeInteger(pl.exhausted) && pl.exhausted > 0 ? pl.exhausted : 0,
      lastChecked: Number.isFinite(pl.lastChecked) ? pl.lastChecked : null,
      lastQueued: Number.isSafeInteger(pl.lastQueued) ? pl.lastQueued : null,
      lastError: pl.lastError ? String(pl.lastError) : null,
    };
  }

  // --- Site search --------------------------------------------------------------
  // /api/search results (yt-dlp ytsearch, Classic's plain-words search).
  // Only http(s) result links are kept clickable/queueable.
  function searchRows(results) {
    return (Array.isArray(results) ? results : [])
      .filter((r) => r && /^https?:\/\//i.test(String(r.url || '')))
      .map((r) => ({
        title: String(r.title || 'video'),
        url: String(r.url),
        duration: Number.isFinite(r.duration) ? r.duration : null,
        channel: r.channel ? String(r.channel) : null,
        views: Number.isFinite(r.views) ? r.views : null,
        thumbnail: r.thumbnail ? String(r.thumbnail) : null,
      }));
  }

  // --- Full health / stats -------------------------------------------------------
  // Classic's renderHealth groups, from the /api/health payload the Hub
  // already loads. Each row: { label, value, state } with state
  // '' | 'warn' | 'bad', Classic's verdict rules (gallery-dl missing is a
  // warning, a state file without a backup is a warning, cookies expiring
  // inside a week are a warning). Byte/time formatting stays in hub.js.
  function healthGroups(health, now = Date.now()) {
    if (!health || typeof health !== 'object') return null;
    const groups = [];
    const dests = (Array.isArray(health.dests) ? health.dests : []).map((x) => {
      const on = x.fstype ? x.fstype + (x.source ? ` ${x.source}` : '') : null;
      let state = '';
      let note;
      if (x.blocked) { state = 'bad'; note = String(x.blocked); }
      else if (x.mounted === false) { state = 'bad'; note = on ? `wrong filesystem - on ${on}` : 'not mounted'; }
      else if (x.unreachable) { state = 'bad'; note = `unreachable (mount hung)${on ? ` · ${on}` : ''}`; }
      else if (!x.exists) { state = 'bad'; note = `missing${on ? ` · on ${on}` : ''}`; }
      else if (!x.writable) { state = 'bad'; note = 'read-only'; }
      else {
        note = `${x.fstype ? `${x.fstype} · ` : ''}${x.entries === null || x.entries === undefined ? '' : `${x.entries} items · `}`;
        note = note.replace(/ · $/, '');
      }
      return {
        label: String(x.label || ''),
        state,
        note,
        free: Number.isFinite(x.free) ? x.free : null,
        adult: /18\+|\badults\b/.test(String(x.label || '')),
      };
    });
    groups.push({ title: 'Destinations', rows: dests.map((d) => ({ label: d.label, value: d.note, state: d.state, free: d.free })) });

    const tools = (Array.isArray(health.tools) ? health.tools : []).map((t) => ({
      label: String((t && t.name) || ''),
      value: t && t.version ? String(t.version) : 'not installed',
      state: t && t.version ? '' : t && t.name === 'gallery-dl' ? 'warn' : 'bad',
    }));
    if (tools.length) groups.push({ title: 'Tools', rows: tools });

    const stateRows = (Array.isArray(health.state) ? health.state : []).map((f) => {
      if (f.corrupt) return { label: String(f.name || ''), value: String(f.damaged || 'does not parse'), state: 'bad' };
      if (f.bytes === null || f.bytes === undefined) return { label: String(f.name || ''), value: 'not written yet', state: '' };
      const rows = f.rows === null || f.rows === undefined ? '' : `${f.rows} rows · `;
      return {
        label: String(f.name || ''),
        value: `${rows}${f.snapshot ? `backup ${f.snapshot}` : 'no backup'}`,
        bytes: Number.isFinite(f.bytes) ? f.bytes : null,
        state: f.snapshot ? '' : 'warn',
      };
    });
    const b = health.backups && typeof health.backups === 'object' ? health.backups : {};
    stateRows.push({
      label: 'daily snapshots',
      value: b.days ? `keep ${b.days} days · latest ${b.latest || 'none yet'}` : 'off',
      state: b.days && b.latest ? '' : 'warn',
    });
    if (health.registry && health.registry.damaged) {
      stateRows.push({ label: 'downloaded registry', value: 'damaged', state: 'bad' });
    }
    if (health.items && typeof health.items === 'object') {
      const it = health.items;
      stateRows.push(it.ok
        ? { label: 'item store', value: `schema v${it.schema}${Number.isSafeInteger(it.items) ? ` · ${it.items} items` : ''}`, state: '' }
        : { label: 'item store', value: String(it.error || 'unavailable'), state: 'bad' });
    }
    groups.push({ title: 'State files', rows: stateRows });

    const cookieRows = (Array.isArray(health.cookies) ? health.cookies : []).map((c) => ({
      label: String(c.name || ''),
      value: `${c.cookies} ${c.cookies === 1 ? 'cookie' : 'cookies'}`,
      expiresAt: Number.isFinite(c.expiresAt) ? c.expiresAt : null,
      state: c.expired ? 'bad' : c.expiresAt && c.expiresAt - now < 7 * 86400000 ? 'warn' : '',
    }));
    groups.push({
      title: 'Cookies',
      rows: cookieRows.length ? cookieRows : [{ label: 'no cookie files', value: 'private content needs one', state: '' }],
    });

    const j = health.jobs || {};
    const r = health.retry || {};
    const m = health.music || {};
    const p = health.push || {};
    const w = health.watchdog || {};
    const service = [
      { label: 'uptime', value: Number.isFinite(health.memoryMb) ? `${health.memoryMb} MB` : '', startedAt: Number.isFinite(health.startedAt) ? health.startedAt : null, state: '' },
      {
        label: 'jobs',
        value: `${j.active ?? '?'} of ${j.max ?? '?'} running · ${j.waiting ?? '?'} waiting${Number.isSafeInteger(j.tracked) ? ` · ${j.tracked} tracked` : ''}`,
        state: Number.isFinite(j.active) && Number.isFinite(j.max) && j.active >= j.max ? 'warn' : '',
      },
      { label: 'retry queue', value: `${r.queued ?? '?'} queued · ${r.due ?? '?'} due`, state: '' },
      { label: 'music scan', value: m.scanning ? 'running now' : '', lastScan: Number.isFinite(m.lastScan) ? m.lastScan : null, state: '' },
      { label: 'push', value: p.enabled ? `${p.subscriptions ?? 0} devices` : 'no VAPID keys', state: p.enabled ? '' : 'warn' },
      {
        label: 'stall watchdog',
        value: `${Math.round((w.idleSec || 0) / 60)} min idle · ${Math.round((w.maxSec || 0) / 3600)} h max`,
        state: '',
      },
    ];
    groups.push({ title: 'Service', rows: service });
    return groups;
  }

  // --- Supported sites ------------------------------------------------------------
  // /api/sites: the built-in extractors plus the yt-dlp count, Classic's
  // list with its profile notes.
  function siteRows(payload) {
    const d = payload && typeof payload === 'object' ? payload : {};
    const rows = (Array.isArray(d.sites) ? d.sites : [])
      .filter((s) => s && (s.domain || s.name))
      .map((s) => ({
        domain: String(s.domain || s.name),
        note: s.profiles === true ? 'single + profiles'
          : s.profiles === 'limited' ? 'single + profiles (limited)' : 'single videos',
        limited: s.profiles === 'limited',
      }))
      .sort((a, b) => a.domain.localeCompare(b.domain));
    return {
      rows,
      ytdlp: Number.isSafeInteger(d.ytdlp) && d.ytdlp > 0 ? d.ytdlp : null,
    };
  }

  const api = {
    AUDIO_DESTS, BOOK_DESTS, QUALITIES, CONTAINERS, AUDIO_FORMATS, AUDIO_BITRATES, MAX_AUDIO_LANGS,
    SPONSOR_MODES, NAV_LIBS, RELEASES, HISTORY_FILTERS,
    isAudioDest, isBookDest, sheetDefaults, visibleFields, sheetParams, musicMetaQuery,
    historyKind, historyRows, playlistRow, searchRows, healthGroups, siteRows,
  };
  root.GrabbitDownload = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
