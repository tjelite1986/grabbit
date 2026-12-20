'use strict';
// Grabbit 3.1 P3a/P3b: Unified System page view model.
//
// Pure shaping only: this file fetches nothing, stores nothing and makes no
// audience or classification decision. hub.js loads the existing payloads
// (/api/hub/sources, /api/health, /api/hub/summary, /api/hub/media in the
// general view) and passes them in; the rows below carry exactly what those
// payloads reported. A number the payloads cannot answer stays null and
// renders as an honest ready/unknown state, never a guessed zero.
//
// Audience rules kept from the pages this replaces (Settings, Distribution,
// Conversion): the 18+ destination is named and labelled 18+ in this owner
// view exactly as Distribution did, and an 18+ source never gets a General
// choice (18+ always wins). Delivery counts come from the general-view media
// history the hub already loads, so the 18+ destination gets no today/latest
// count here at all (deliveryKnown: false) instead of a fake zero derived
// from a list that excludes it.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  const TABS = [
    { id: 'overview', label: 'Overview' },
    { id: 'routing', label: 'Routing' },
    { id: 'downloads', label: 'Downloads' },
    { id: 'rules', label: 'Rules' },
    { id: 'cookies', label: 'Cookies' },
    { id: 'notifications', label: 'Notifications' },
    { id: 'retry', label: 'Retry' },
    { id: 'destinations', label: 'Destinations' },
    { id: 'storage', label: 'Storage' },
    { id: 'tools', label: 'Tools' },
  ];
  const TAB_IDS = TABS.map((t) => t.id);

  // The old page ids keep working as bookmarks: each lands on the System tab
  // that now holds its content. Settings held the new-source decisions, so it
  // lands on Overview, where those decisions come first.
  const ALIASES = { settings: 'overview', distribution: 'destinations', conversion: 'tools' };

  const isTab = (id) => TAB_IDS.includes(id);
  const href = (tab) => (tab && tab !== 'overview' ? `#/system/${tab}` : '#/system');

  // route id + sub path + ?tab= -> { id: 'system', tab, alias } or null when
  // the address is not the System page or one of its old names. An unknown
  // tab word falls back to Overview rather than a blank page.
  function resolve(id, sub, tabParam) {
    const alias = Object.prototype.hasOwnProperty.call(ALIASES, id) ? id : null;
    if (id !== 'system' && !alias) return null;
    const wanted = alias ? ALIASES[alias] : (Array.isArray(sub) && sub[0]) || tabParam || 'overview';
    return { id: 'system', tab: isTab(wanted) ? wanted : 'overview', alias };
  }

  // --- Sources and routing decisions ---------------------------------------
  // One source from /api/hub/sources: { id, label, class, specClass, known,
  // seen, detected?, rule }. A newly detected source with no standing rule
  // is the decision the Overview asks for first - the same definition the
  // P1 new-sources counter uses. The choices are the owner's standing rule:
  // General, 18+, or Off (back to Review). An 18+ source gets no General
  // choice, exactly as the old Settings select refused it.
  function sourceRow(src) {
    const s = src && typeof src === 'object' ? src : {};
    const rule = s.rule === 'general' || s.rule === 'adult' ? s.rule : null;
    return {
      id: String(s.id || ''),
      label: String(s.label || s.id || ''),
      class: s.class || 'review',
      specClass: s.specClass || null,
      known: !!s.known,
      seen: !!s.seen,
      detected: !!s.detected,
      rule,
      needsDecision: !!s.detected && !rule,
      choices: [
        ...(s.class === 'adult' ? [] : [{ value: 'general', label: 'General' }]),
        { value: 'adult', label: '18+' },
        { value: '', label: 'Off' },
      ],
      selected: rule || '',
    };
  }
  const sourceRows = (sources) => (Array.isArray(sources) ? sources : []).map(sourceRow);
  const decisions = (sources) => sourceRows(sources).filter((r) => r.needsDecision);

  // The Routing tab: decisions first, then the sources in use (seen in the
  // registry or carrying a standing rule), then the rest of the table.
  // hub.js collapses the long lists behind show-all toggles.
  function routing(sources) {
    const rows = sourceRows(sources);
    const need = rows.filter((r) => r.needsDecision);
    const inUse = rows.filter((r) => !r.needsDecision && (r.seen || r.rule));
    const rest = rows.filter((r) => !r.needsDecision && !r.seen && !r.rule);
    return { decisions: need, inUse, rest, total: rows.length };
  }

  // --- Destinations ---------------------------------------------------------
  // App destinations from /api/health dests (the same shorts/platform/posts
  // rows Distribution listed), with the ready state, the drop-folder entry
  // count the health probe already reports, and - for the general channels
  // only - saved-today and latest-save from the loaded media history.
  const DEST_CHANNEL = [
    [/^shorts main/, 'main'],
    [/^shorts 18\+/, '18plus'],
    [/^platform/, 'platform'],
    [/^posts/, 'elite/posts'],
  ];
  const isAppDest = (d) => d && /^(shorts|platform|posts)/.test(String(d.label || ''));
  const isAdultDest = (d) => /18\+/.test(String((d && d.label) || ''));

  function destState(d) {
    if (!d) return 'unknown';
    if (d.blocked) return 'blocked';
    if (d.unreachable) return 'unreachable';
    if (!d.exists) return 'missing';
    if (!d.writable) return 'read-only';
    return 'ready';
  }

  function startOfDay(now) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  // media: the general-view history items hub.js already holds, or null
  // while loading. Returns null when health has not loaded yet.
  function destinations(health, media, now = Date.now()) {
    if (!health || !Array.isArray(health.dests)) return null;
    const today = startOfDay(now);
    return health.dests.filter(isAppDest).map((d) => {
      const adult = isAdultDest(d);
      const hit = DEST_CHANNEL.find(([re]) => re.test(String(d.label || '')));
      const channel = hit ? hit[1] : null;
      // The loaded history is the general view: it can answer for the
      // general channels and must not be read as "nothing saved" for 18+.
      const deliveryKnown = !adult && !!channel && Array.isArray(media);
      let savedToday = null;
      let latestAt = null;
      if (deliveryKnown) {
        savedToday = 0;
        for (const it of media) {
          if (!it || it.channel !== channel || !Number.isFinite(it.time)) continue;
          if (it.time >= today) savedToday++;
          if (latestAt === null || it.time > latestAt) latestAt = it.time;
        }
      }
      return {
        label: String(d.label || ''),
        adult,
        channel,
        state: destState(d),
        blocked: d.blocked || null,
        entries: Number.isSafeInteger(d.entries) && d.entries >= 0 ? d.entries : null,
        deliveryKnown,
        savedToday,
        latestAt,
      };
    });
  }

  // --- Storage --------------------------------------------------------------
  // Every save location from /api/health, grouped by the disk it sits on
  // (mount point, falling back to the mount source, then to identical
  // free/size). Free/size are the disk's, taken from the first location on
  // it that reports them; a disk that reports neither stays null.
  function storageGroups(health) {
    if (!health || !Array.isArray(health.dests)) return null;
    const groups = new Map();
    for (const d of health.dests) {
      if (!d || !d.label) continue;
      const free = Number.isFinite(d.free) ? d.free : null;
      const size = Number.isFinite(d.size) && d.size > 0 ? d.size : null;
      const key = d.mountPoint || d.source || (size !== null ? `disk:${size}:${free}` : 'unknown');
      if (!groups.has(key)) {
        groups.set(key, {
          key: String(key),
          label: d.mountPoint || d.source || 'Save locations',
          free: null,
          size: null,
          locations: [],
        });
      }
      const g = groups.get(key);
      if (g.free === null && free !== null) g.free = free;
      if (g.size === null && size !== null) g.size = size;
      g.locations.push({
        label: String(d.label),
        adult: isAdultDest(d) || /\badults\b/.test(String(d.label)),
        state: destState(d),
        free,
      });
    }
    return [...groups.values()].map((g) => ({
      ...g,
      usedPct: g.size !== null && g.free !== null
        ? Math.min(100, Math.max(0, Math.round(((g.size - g.free) / g.size) * 100)))
        : null,
      attention: g.locations.filter((l) => l.state !== 'ready').length,
    }));
  }

  // --- Tools ----------------------------------------------------------------
  // The Conversion page's tool list, from /api/health tools (array or map
  // shape, like hub.js toolVersions). A missing tool is version null.
  const TOOL_NAMES = [
    ['ffmpeg', 'ffmpeg'],
    ['ffprobe', 'ffprobe'],
    ['ytdlp', 'yt-dlp'],
    ['gallerydl', 'gallery-dl'],
    ['mutagen', 'mutagen'],
  ];
  function tools(health) {
    if (!health || typeof health !== 'object') return null;
    const raw = {};
    if (Array.isArray(health.tools)) {
      for (const t of health.tools) {
        if (t && t.name) raw[String(t.name).replace(/-/g, '')] = t.ok === false ? null : t.version || 'ok';
      }
    } else if (health.tools && typeof health.tools === 'object') {
      Object.assign(raw, health.tools);
    }
    return {
      list: TOOL_NAMES.map(([key, label]) => ({ key, label, version: raw[key] || null })),
      retryQueued: health.retry && Number.isSafeInteger(health.retry.queued) ? health.retry.queued : null,
    };
  }


  // --- Download defaults (P3b) ---------------------------------------------
  // The Classic view's default download options, in the same stored shape
  // (localStorage grabbit.settings.v1, read/written by hub.js): there is no
  // server endpoint for them, the defaults live in the browser that set
  // them, and Classic and Hub now edit the one copy. Sanitising mirrors
  // Classic exactly: known keys only, enum values coerced back to the
  // default, folder kept a safe string.
  const DEFAULTS = { dest: '', channel: 'main', navLib: 'main', folder: 'videos', quality: '', device: true, web: false, afmt: 'm4a', aq: '', container: 'mp4', smartRoute: false };
  const DEFAULT_ENUMS = {
    dest: ['', 'server', 'navidrome', 'audiobooks', 'stories', 'audio'],
    channel: ['main', '18plus'],
    navLib: ['main', 'kids'],
    quality: ['', '2160', '1440', '1080', '720', '480', '360'],
    afmt: ['best', 'm4a', 'mp3', 'opus', 'flac', 'wav', 'vorbis', 'aac', 'alac'],
    aq: ['', '320', '256', '192', '160', '128', '96'],
    container: ['mp4', 'mkv', 'webm'],
  };
  function sanitizeDefaults(stored) {
    const out = { ...DEFAULTS };
    const src = stored && typeof stored === 'object' ? stored : {};
    for (const k of Object.keys(DEFAULTS)) if (k in src) out[k] = src[k];
    for (const [k, allowed] of Object.entries(DEFAULT_ENUMS)) {
      if (!allowed.includes(out[k])) out[k] = DEFAULTS[k];
    }
    out.folder = String(out.folder || 'videos').replace(/[^a-zA-Z0-9 _-]+/g, '').slice(0, 40) || 'videos';
    out.device = !!out.device;
    out.web = !!out.web;
    out.smartRoute = !!out.smartRoute;
    return out;
  }
  // The Hub Add form's destination value for these defaults, or null when
  // there is none to restore: an 18+ default is never restored as the Hub
  // form's choice (chosen on purpose, every time, as before), and smart
  // routing wins over the plain destination like it does in Classic.
  function hubDestForDefaults(d) {
    const s = sanitizeDefaults(d);
    if (s.smartRoute && (s.dest === '' || s.dest === 'server')) return 'smart';
    if (s.dest === '') return s.channel === '18plus' ? null : 'main';
    return s.dest;
  }

  // --- Download rules (P3b) --------------------------------------------------
  // One rule from /api/rules: { id, name, enabled, auto, match, apply }.
  // The summary is Classic's, word for word where it had words.
  const RULE_DEST_NAMES = { '': 'Shorts', server: 'Server library', navidrome: 'Navidrome', audiobooks: 'Audiobooks', stories: 'Audio stories', audio: 'Other audio' };
  function ruleSummary(r) {
    const rule = r && typeof r === 'object' ? r : {};
    const m = rule.match && typeof rule.match === 'object' ? rule.match : {};
    const a = rule.apply && typeof rule.apply === 'object' ? rule.apply : {};
    const when = [
      m.site && `site ${m.site}`,
      m.creator && `creator ${m.creator}`,
      m.title && `title ${m.title}`,
      m.mediaType,
      m.minDuration && `≥${m.minDuration}s`,
      m.maxDuration && `≤${m.maxDuration}s`,
    ].filter(Boolean).join(', ') || 'everything';
    const then = [
      'dest' in a && RULE_DEST_NAMES[a.dest],
      a.lib === 'kids' && 'kids library',
      a.channel === '18plus' ? '18+' : a.channel,
      a.folder && `/${a.folder}`,
      a.audio && 'audio',
      a.afmt,
      a.aq && `${a.aq}k`,
      a.quality && (a.quality === 'best' ? 'best quality' : `${a.quality}p`),
      a.container,
      a.web && 'web format',
      a.sponsor && `sponsor ${a.sponsor}`,
      'device' in a && (a.device === '1' ? 'to device' : 'no device'),
      a.creatorOverride && `as ${a.creatorOverride}`,
    ].filter(Boolean).join(', ') || 'defaults';
    return `${when} → ${then}`;
  }
  // The editor's client-side checks; the server re-validates every field
  // (sanitizeRules) and its error is shown verbatim when it refuses.
  function ruleDraftError(draft) {
    const d = draft && typeof draft === 'object' ? draft : {};
    const m = d.match && typeof d.match === 'object' ? d.match : {};
    if (m.minDuration && m.maxDuration && Number(m.minDuration) > Number(m.maxDuration)) {
      return 'Minimum duration is longer than the maximum.';
    }
    return null;
  }

  // --- Cookies (P3b) ---------------------------------------------------------
  // Stored cookie files from /api/cookies ({ name, size, updatedAt }),
  // enriched by /api/health's cookie rows ({ cookies, expiresAt, expired })
  // when health has loaded. Names, status and dates only: a cookie value
  // is never in either payload and never rendered. A file that exists is
  // in use - the backend has no disable switch, so none is offered.
  function cookieRows(list, healthCookies) {
    const health = new Map((Array.isArray(healthCookies) ? healthCookies : [])
      .filter((c) => c && c.name).map((c) => [String(c.name), c]));
    return (Array.isArray(list) ? list : [])
      .filter((c) => c && c.name)
      .map((c) => {
        const name = String(c.name);
        const extra = health.get(name) || null;
        const expiresAt = extra && Number.isFinite(extra.expiresAt) ? extra.expiresAt : null;
        const expired = !!(extra && extra.expired);
        return {
          name,
          isDefault: name === 'default',
          size: Number.isFinite(c.size) ? c.size : null,
          updatedAt: Number.isFinite(c.updatedAt) ? c.updatedAt : null,
          count: extra && Number.isSafeInteger(extra.cookies) ? extra.cookies : null,
          expiresAt,
          expired,
          status: expired ? 'expired' : expiresAt ? 'active' : extra ? 'session' : 'unknown',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // --- Push notifications (P3b) ----------------------------------------------
  // The honest states of this browser + server, in the order they block:
  // unsupported browser, push not configured on the server (no VAPID keys),
  // permission denied, subscribed, or ready to subscribe. configured /
  // subscribed stay null while unknown, never a guessed no.
  function pushState({ supported, permission, configured, subscribed } = {}) {
    if (!supported) return { code: 'unsupported', label: 'This browser does not support push notifications.' };
    if (configured === false) return { code: 'not-configured', label: 'Push is not configured on the server (no VAPID keys).' };
    if (permission === 'denied') return { code: 'denied', label: 'Notifications are blocked for this site in the browser.' };
    if (subscribed) return { code: 'on', label: 'Notifications are on for this browser.' };
    if (configured === null || configured === undefined || subscribed === null || subscribed === undefined) {
      return { code: 'unknown', label: 'Checking notification status ...' };
    }
    return { code: 'off', label: 'Notifications are off for this browser.' };
  }

  // --- Retry queue (P3b) -------------------------------------------------------
  // Entries from /api/retry, labelled exactly as the P1 nav counters label
  // them: 18+ when the entry targets the 18+ channel, a shorts import or
  // the adults folder; otherwise unknown - a retry entry proves no general
  // audience, so it is never labelled general. This is the owner view (the
  // same list Classic showed); nothing here feeds a general surface.
  function retryAudience(entry) {
    const e = entry && typeof entry === 'object' ? entry : {};
    return e.channel === '18plus' || e.dest === 'elite' || /^adults(\/|$)/.test(String(e.folder || ''))
      ? 'adult' : 'unknown';
  }
  function retryRows(items, now = Date.now()) {
    return (Array.isArray(items) ? items : [])
      .filter((e) => e && e.id)
      .map((e) => ({
        id: String(e.id),
        label: String(e.title || e.creator || e.url || 'Queued clip'),
        creator: e.creator ? String(e.creator) : null,
        url: e.url ? String(e.url) : null,
        audience: retryAudience(e),
        attempts: Number.isSafeInteger(e.attempts) && e.attempts >= 0 ? e.attempts : 0,
        addedAt: Number.isFinite(e.addedAt) ? e.addedAt : null,
        nextAt: Number.isFinite(e.nextAt) ? e.nextAt : null,
        due: Number.isFinite(e.nextAt) && e.nextAt <= now,
        // One line, capped: the full error belongs in the server log.
        error: e.lastError ? String(e.lastError).split('\n')[0].slice(0, 160) : null,
      }))
      .sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity));
  }

  const api = { TABS, ALIASES, isTab, href, resolve, sourceRow, decisions, routing, destState, destinations, storageGroups, tools, DEFAULTS, sanitizeDefaults, hubDestForDefaults, ruleSummary, ruleDraftError, cookieRows, pushState, retryAudience, retryRows };
  root.GrabbitSystem = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
