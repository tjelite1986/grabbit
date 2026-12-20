'use strict';
// Grabbit 3.1 P3a: Unified System page view model.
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

  const api = { TABS, ALIASES, isTab, href, resolve, sourceRow, decisions, routing, destState, destinations, storageGroups, tools };
  root.GrabbitSystem = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
