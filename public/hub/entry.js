'use strict';
// Grabbit 3.1 P3d: entry points, privacy mode and music library model.
//
// Pure shaping only: this file fetches nothing and makes no audience or
// classification decision. hub.js owns the DOM, storage and the existing
// endpoints (/share entry, /api/music*, /api/resolve rule overlay). The
// shapes mirror Classic (public/index.html handleEntryParams, the privacy
// panel and the music log) so the Hub lands where Classic landed, with the
// same storage key for the privacy settings both interfaces share.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  // --- Share target / shortcut entry -------------------------------------
  // Classic's handleEntryParams: a share (/share?url=&text=&title=) or the
  // paste shortcut (?action=paste) prefills the grab box and auto-submits;
  // old ?tab= deep links open that tab. The Hub keeps the same entries:
  // share and paste land on the Download page's Add form, tabs map to the
  // Hub page that holds their content (playlists live on Download, the
  // downloads history in Queue & jobs, More is System).
  const TAB_HASH = {
    home: '#/',
    playlists: '#/download',
    downloads: '#/queue',
    queue: '#/queue',
    more: '#/system',
  };
  // pathname + query string -> { kind, hash, shared } or null when this is
  // an ordinary Hub visit. `shared` is the raw shared text; hub.js pulls
  // the first link out of it with the same extractor as the Add form.
  function entryRoute(pathname, search) {
    const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    if (pathname === '/share') {
      const shared = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
      return { kind: 'share', hash: '#/download', shared, fallback: String(q.get('text') || q.get('title') || '').trim() };
    }
    if (q.get('action') === 'paste') return { kind: 'paste', hash: '#/download', shared: '', fallback: '' };
    const tab = q.get('tab');
    if (tab && TAB_HASH[tab]) return { kind: 'tab', hash: TAB_HASH[tab], shared: '', fallback: '' };
    if (tab || q.get('action')) return { kind: 'tab', hash: '#/', shared: '', fallback: '' };
    return null;
  }

  // A push payload may only deep-link inside this origin, and old payloads
  // that still point at the classic queue land in the Hub queue instead.
  // public/sw.js carries the same rule (a service worker cannot load this
  // file before it is registered); the parity test pins both copies.
  function pushHubUrl(url) {
    const u = String(url || '');
    if (u.startsWith('/classic')) return '/#/queue';
    if (u.startsWith('/') && !u.startsWith('//')) return u;
    return '/#/queue';
  }

  // --- Privacy mode --------------------------------------------------------
  // Classic's screenshot-privacy settings, same storage key and defaults:
  // blurMedia on, the floating button shown, a tap blurs one word. The
  // master toggle itself is session-only in Classic (never persisted), so
  // it is not part of the stored shape here either. fullPage/includeNav
  // ride along untouched so Classic keeps its screenshot options when the
  // owner switches back.
  const PRIVACY_KEY = 'grabbit.privacy.v1';
  function privacySettings(stored) {
    const s = stored && typeof stored === 'object' ? stored : {};
    return {
      blurMedia: typeof s.blurMedia === 'boolean' ? s.blurMedia : true,
      fullPage: typeof s.fullPage === 'boolean' ? s.fullPage : false,
      fabHidden: typeof s.fabHidden === 'boolean' ? s.fabHidden : false,
      tapScope: s.tapScope === 'element' || s.tapScope === 'word' ? s.tapScope : 'word',
      includeNav: typeof s.includeNav === 'boolean' ? s.includeNav : true,
    };
  }

  // --- Music library -------------------------------------------------------
  // Classic's music log over /api/music: browse/search both Navidrome
  // libraries (main/kids), status filters, newest/oldest, rescan, tick
  // off, retag/rename in place (/api/music/edit), download again.
  const MUSIC_LIBS = ['', 'main', 'kids'];
  const MUSIC_STATUSES = ['', 'todo', 'done', 'edited', 'missing'];
  const nextIn = (list, v) => list[(list.indexOf(v) + 1) % list.length] || '';
  const nextLib = (v) => nextIn(MUSIC_LIBS, MUSIC_LIBS.includes(v) ? v : '');
  const nextStatus = (v) => nextIn(MUSIC_STATUSES, MUSIC_STATUSES.includes(v) ? v : '');
  const libLabel = (lib) => (lib === 'main' ? 'Main library' : lib === 'kids' ? 'Kids library' : 'All libraries');
  const statusLabel = (status, missing) => (status === 'todo' ? 'Needs a look'
    : status === 'done' ? 'Ticked off'
      : status === 'edited' ? 'Edited here'
        : status === 'missing' ? `Missing (${missing || 0})`
          : 'All tracks');

  // The /api/music query for the list state, Classic's parameters exactly.
  function musicQuery(ui) {
    const u = ui && typeof ui === 'object' ? ui : {};
    const p = { limit: '500' };
    if (u.sort === 'old') p.sort = 'old';
    if (String(u.q || '').trim()) p.q = String(u.q).trim();
    if (u.lib === 'main' || u.lib === 'kids') p.lib = u.lib;
    if (MUSIC_STATUSES.includes(u.status) && u.status) p.status = u.status;
    return p;
  }

  const httpOnly = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
  // One log row, shaped for the list. The cover stamp busts the server
  // cover cache when the track is retagged (Classic); a missing file has
  // no cover and no edit action.
  function musicRow(t) {
    const track = t && typeof t === 'object' ? t : {};
    const artists = Array.isArray(track.artists) ? track.artists.filter(Boolean) : [];
    const album = [track.album, track.year ? `(${track.year})` : ''].filter(Boolean).join(' ');
    return {
      id: String(track.id || ''),
      title: String(track.title || track.filename || 'track'),
      artist: artists.join(', '),
      album,
      meta: [artists.join(', '), album].filter(Boolean).join(' · '),
      lib: track.lib === 'kids' ? 'kids' : 'main',
      libBadge: track.lib === 'kids' ? 'navidrome/kids' : 'navidrome/music',
      missing: !!track.missing,
      done: !!track.done,
      editedAt: track.editedAt || null,
      time: track.time || null,
      sourceUrl: httpOnly(track.sourceUrl),
      cover: track.missing || !track.id ? null
        : `/api/music/cover?id=${encodeURIComponent(track.id)}&v=${track.editedAt || track.time || 0}`,
      canEdit: !track.missing && !!track.id,
      track,
    };
  }
  const musicRows = (items) => (Array.isArray(items) ? items.filter(Boolean).map(musicRow) : []);

  // The counters line under the music bar (Classic's reflectMusicNote,
  // minus the relative scan time hub.js formats). `missing` only appears
  // when there is something to report.
  function musicNote(data, shown) {
    const d = data && typeof data === 'object' ? data : {};
    const total = Number(d.total) || 0;
    const parts = [
      `${total} track${total === 1 ? '' : 's'}${shown < total ? ` (showing ${shown})` : ''}`,
      `${Number(d.done) || 0} ticked off`,
      `${Number(d.edited) || 0} edited`,
    ];
    if (Number(d.missing)) parts.push(`${Number(d.missing)} missing`);
    return parts.join(' · ');
  }

  // The edit form's starting fields from a log row (Classic's
  // openSheetEdit): a single was filed under its own name, which is how
  // it reads back; the album field stays empty for a single.
  function trackEditFields(track) {
    const t = track && typeof track === 'object' ? track : {};
    const release = ['album', 'single', 'ep'].includes(t.release)
      ? t.release
      : (t.album && t.title && t.album === t.title ? 'single' : 'album');
    return {
      title: String(t.title || ''),
      artists: (Array.isArray(t.artists) ? t.artists : []).join(', '),
      release,
      album: release === 'single' ? '' : String(t.album || ''),
      track: release === 'single' || !t.track ? '' : String(t.track),
      date: t.year ? String(t.year) : '',
      genres: (Array.isArray(t.genres) ? t.genres : []).join(', '),
      lib: t.lib === 'kids' ? 'kids' : 'main',
    };
  }

  // The /api/music/edit body, Classic's saveTrackEdit exactly: raw field
  // strings, the server parses artists/genres and re-files the track.
  function musicEditPayload(track, fields) {
    const f = fields && typeof fields === 'object' ? fields : {};
    return {
      id: String((track && track.id) || ''),
      title: String(f.title || '').trim(),
      artists: String(f.artists || '').trim(),
      release: ['album', 'single', 'ep'].includes(f.release) ? f.release : 'album',
      album: String(f.album || '').trim(),
      track: String(f.track || '').trim(),
      date: String(f.date || '').trim(),
      genres: String(f.genres || '').trim(),
      lib: f.lib === 'kids' ? 'kids' : 'main',
    };
  }

  const api = {
    TAB_HASH, entryRoute, pushHubUrl,
    PRIVACY_KEY, privacySettings,
    MUSIC_LIBS, MUSIC_STATUSES, nextLib, nextStatus, libLabel, statusLabel,
    musicQuery, musicRow, musicRows, musicNote, trackEditFields, musicEditPayload,
  };
  root.GrabbitEntry = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
