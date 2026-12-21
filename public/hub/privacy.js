'use strict';
// Grabbit 3.2.5: Privacy mode + screenshot studio + Live Show mode.
// 3.2.5: capture renders the topmost visible layer (Now Playing, film/
// feed viewers, sheets over them, the mini-bar over the page) instead of
// always rendering .app/.main, which excluded every body-level player
// overlay and captured the page behind it. The shield also lifts clear
// of the Now Playing footer/volume slider while the player is open.
// 3.2.3: capture keeps each distinct cover (includeQueryParams, below).
// 3.2.4: cacheBust too, so repeated captures never reuse a cached picture.
// 3.2.2: screenshot-icon restore (no panel force-close, clamped/reset
// position, System card API, z-index above the audio player).
//
// Live Show keeps the same placeholder/blur/names/counts/badges/scrub
// treatment on screen continuously while scrolling or screen-sharing:
// an html class masks real media before it can paint, a MutationObserver
// treats newly loaded tiles incrementally, and turning it off restores
// the exact original nodes. Live state is persisted, so a reload during
// a demo comes back protected (the early script in index.html sets the
// mask class before first paint); the "Live privacy on" pill is always
// visible while it is on and tapping it turns it off. Feed limiting and
// the watermark stay capture-only. A playing video swapped for a
// placeholder is paused and not auto-resumed; audio (music/audiobook
// player) keeps playing - only its cover and titles are treated.
//
// Why full page never worked before: the old capture handed
// document.body to html-to-image, but html/body are height:100% and the
// sidebar/topbar are sticky 100vh, so the clone was exactly one viewport
// tall and everything below the fold was clipped. The fix renders the
// .app (or content) node with a temporary capture class that un-stickies
// the chrome and lets the page take its natural full height, passes the
// real scroll size to html-to-image, then crops the resulting canvas for
// the visible/region modes. No new dependency: html-to-image is already
// vendored for Classic and lazy-loaded from /vendor/.
//
// Pure helpers (settings, presets, geometry, filename) are exported for
// Node tests; the DOM studio only runs in the browser. Privacy mode hides
// what is on screen only - it changes no audience view and asks for no
// extra data.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  const KEY_V2 = 'grabbit.privacy.v2';
  const KEY_V1 = 'grabbit.privacy.v1';
  const MAX_DIM = 16384; // common canvas dimension limit
  const MAX_AREA = 64 * 1024 * 1024; // stay well under mobile canvas caps

  const PH_KINDS = ['image', 'video', 'music', 'book', 'avatar', 'film'];
  const PH_STYLES = ['icon', 'gradient', 'solid'];
  const PRESETS = {
    safe: { label: 'Safe share', blurMedia: false, blurNames: true, blurCounts: true, placeholder: true, hideBadges: true, scrubIds: true, feedLimit: 12 },
    names: { label: 'Names only', blurMedia: false, blurNames: true, blurCounts: false, placeholder: false, hideBadges: false, scrubIds: true, feedLimit: 0 },
    images: { label: 'Images only', blurMedia: false, blurNames: false, blurCounts: false, placeholder: true, hideBadges: false, scrubIds: false, feedLimit: 0 },
    custom: { label: 'Custom', blurMedia: true, blurNames: false, blurCounts: false, placeholder: false, hideBadges: false, scrubIds: false, feedLimit: 0 },
  };
  // Live Show presets: the treatment applied continuously on screen.
  // Feed limiting/watermark are capture-only and never part of these.
  const LIVE_PRESETS = {
    safe: { label: 'Safe share live', placeholder: true, blurMedia: false, blurNames: true, blurCounts: true, hideBadges: true, scrubIds: true },
    placeholders: { label: 'Placeholders only', placeholder: true, blurMedia: false, blurNames: false, blurCounts: false, hideBadges: false, scrubIds: false },
    blur: { label: 'Blur only', placeholder: false, blurMedia: true, blurNames: true, blurCounts: true, hideBadges: false, scrubIds: false },
  };
  const MODES = ['visible', 'full', 'region', 'element'];
  const STYLES = ['blur', 'pixelate', 'redact'];

  // 3.2.2: keep the floating shield fully on screen. A position saved on
  // a larger or rotated screen used to stay off-screen forever (settings()
  // only clamped >= 0 and load/resize never re-clamped), and with the
  // button hidden there was no way back at all. Pure so tests can pin it:
  // null/invalid stays null (default corner), a viewport too small for
  // size+margin clamps to the origin edge instead of going negative.
  function clampFabPos(pos, vw, vh, size = 38, margin = 8) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return null;
    const maxX = Math.max(0, (Number(vw) || 0) - size - margin);
    const maxY = Math.max(0, (Number(vh) || 0) - size - margin);
    return {
      x: Math.min(Math.max(Math.min(margin, maxX), pos.x), maxX),
      y: Math.min(Math.max(Math.min(margin, maxY), pos.y), maxY),
    };
  }

  // 3.2.5 capture layer selection. The players and sheets are fixed
  // siblings of .app on <body> (.np z70, .audio-sheet-wrap z85,
  // .audio-bar z60, .viewer z40 for the film/feed/media players,
  // .sg-viewer/.sg-reels, .tik-sheet over the TikShortis feed,
  // .dm-overlay), so rendering .app/.main alone captured the page
  // behind them. The plan is pure so tests can pin it: the topmost
  // viewport-covering base layer wins over the page; sheets and the
  // mini-bar above that base (higher z) are composited over it in
  // z/DOM order; a layer under the base (the mini-bar under Now
  // Playing) or inside it is not drawn twice. A feed that does not
  // cover the viewport (TikShortis with its nav/bar showing) stays
  // part of the page capture; immersive (inset 0) it is the base.
  const CAPTURE_BASE_LAYERS = [
    { kind: 'player', selector: '.np' },
    { kind: 'viewer', selector: '.viewer' },
    { kind: 'social-viewer', selector: '.sg-viewer' },
    { kind: 'social-reels', selector: '.sg-reels' },
    { kind: 'feed', selector: '.tik-root.is-feed' },
  ];
  const CAPTURE_OVERLAY_LAYERS = [
    { kind: 'mini-bar', selector: '.audio-bar' },
    { kind: 'sheet-scrim', selector: '.tik-scrim' },
    { kind: 'sheet', selector: '.tik-sheet' },
    { kind: 'social-sheet', selector: '.sg-sheet' },
    { kind: 'audio-sheet', selector: '.audio-sheet-wrap' },
    { kind: 'dupes-overlay', selector: '.dm-overlay' },
  ];
  function captureLayerPlan(layers) {
    const visible = (layers || []).filter((l) => l && l.visible);
    const bases = visible
      .filter((l) => l.role === 'base' && l.coversViewport)
      .sort((a, b) => (b.z - a.z) || (b.order - a.order));
    const base = bases[0] || null;
    const baseZ = base ? base.z : 0;
    const overlays = visible
      .filter((l) => l.role === 'overlay' && l.z > baseZ)
      .sort((a, b) => (a.z - b.z) || (a.order - b.order));
    return { base, overlays };
  }

  // 3.2.5: keep the shield off the Now Playing footer (queue / volume
  // slider / speed-sleep) and its controls row. Pure: given the FAB's
  // current top-left and the rects to avoid, lift it above the lowest
  // rect it overlaps (repeating, so footer-then-controls clears both),
  // or drop it below when there is no room above. The saved/dragged
  // position is never rewritten by this - it is a visual lift while
  // the player is open, and clampFabPos still bounds the result.
  function avoidFabOverlap(pos, vw, vh, avoid, size = 38, margin = 8) {
    let out = clampFabPos(pos, vw, vh, size, margin);
    if (!out) return null;
    const rects = (avoid || []).filter((r) => r
      && Number.isFinite(r.left) && Number.isFinite(r.top)
      && Number.isFinite(r.right) && Number.isFinite(r.bottom)
      && r.right > r.left && r.bottom > r.top);
    for (let pass = 0; pass < 4; pass += 1) {
      const hit = rects.find((r) => out.x < r.right + margin && out.x + size > r.left - margin
        && out.y < r.bottom + margin && out.y + size > r.top - margin);
      if (!hit) break;
      const above = hit.top - size - margin;
      out = clampFabPos({ x: out.x, y: above >= margin ? above : hit.bottom + margin },
        vw, vh, size, margin);
    }
    return out;
  }

  function settings(stored, legacy) {
    const s = stored && typeof stored === 'object' ? stored : {};
    const l = legacy && typeof legacy === 'object' ? legacy : {};
    const bool = (v, d) => (typeof v === 'boolean' ? v : d);
    const preset = PRESETS[s.preset] ? s.preset : 'custom';
    const pos = s.fabPos && Number.isFinite(s.fabPos.x) && Number.isFinite(s.fabPos.y)
      ? { x: Math.max(0, s.fabPos.x), y: Math.max(0, s.fabPos.y) } : null;
    return {
      preset,
      blurMedia: bool(s.blurMedia, bool(l.blurMedia, true)),
      blurNames: bool(s.blurNames, false),
      blurCounts: bool(s.blurCounts, false),
      blurStyle: STYLES.includes(s.blurStyle) ? s.blurStyle : 'blur',
      blurStrength: Math.min(24, Math.max(4, Number(s.blurStrength) || 12)),
      tapScope: s.tapScope === 'element' || s.tapScope === 'word' ? s.tapScope
        : (l.tapScope === 'element' ? 'element' : 'word'),
      fabHidden: bool(s.fabHidden, bool(l.fabHidden, false)),
      fabPos: pos,
      mode: MODES.includes(s.mode) ? s.mode : (l.fullPage ? 'full' : 'visible'),
      includeNav: bool(s.includeNav, bool(l.includeNav, true)),
      scale: s.scale === 1 ? 1 : 2,
      format: s.format === 'jpeg' ? 'jpeg' : 'png',
      preview: bool(s.preview, true),
      placeholder: bool(s.placeholder, false),
      phTypes: Object.fromEntries(PH_KINDS.map((k) => [k, !(s.phTypes && s.phTypes[k] === false)])),
      phStyle: PH_STYLES.includes(s.phStyle) ? s.phStyle : 'icon',
      phLabel: bool(s.phLabel, true),
      feedLimit: [0, 6, 12, 24].includes(s.feedLimit) ? s.feedLimit : 0,
      feedRows: [0, 2, 3, 4].includes(s.feedRows) ? s.feedRows : 0,
      maxHeight: [0, 2000, 4000].includes(s.maxHeight) ? s.maxHeight : 0,
      hideBadges: bool(s.hideBadges, false),
      scrubIds: bool(s.scrubIds, false),
      watermark: bool(s.watermark, false),
      // Live Show persists across navigation and reload (safe default
      // for screen-sharing); the pill turns it off.
      liveOn: bool(s.liveOn, false),
      livePreset: LIVE_PRESETS[s.livePreset] ? s.livePreset : 'safe',
    };
  }

  function applyPreset(current, name) {
    const p = PRESETS[name];
    if (!p) return current;
    if (name === 'custom') return { ...current, preset: 'custom' };
    return { ...current, preset: name, blurMedia: p.blurMedia, blurNames: p.blurNames, blurCounts: p.blurCounts,
      placeholder: p.placeholder, hideBadges: p.hideBadges, scrubIds: p.scrubIds, feedLimit: p.feedLimit };
  }

  // The effective treatment while Live Show is on.
  function liveTreatment(cfg) {
    const name = cfg && LIVE_PRESETS[cfg.livePreset] ? cfg.livePreset : 'safe';
    const t = LIVE_PRESETS[name];
    return { name, label: t.label, placeholder: t.placeholder, blurMedia: t.blurMedia,
      blurNames: t.blurNames, blurCounts: t.blurCounts, hideBadges: t.hideBadges, scrubIds: t.scrubIds };
  }

  // Region drag: any two corners -> normalized rect, clamped to bounds.
  function normalizeRegion(x1, y1, x2, y2, bounds) {
    let x = Math.min(x1, x2); let y = Math.min(y1, y2);
    let w = Math.abs(x2 - x1); let hgt = Math.abs(y2 - y1);
    if (bounds) {
      x = Math.max(0, Math.min(x, bounds.width));
      y = Math.max(0, Math.min(y, bounds.height));
      w = Math.min(w, bounds.width - x);
      hgt = Math.min(hgt, bounds.height - y);
    }
    return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(hgt) };
  }

  // Full-page capture plan: natural page size at the chosen scale, reduced
  // (with a plain message) when it would exceed canvas limits.
  function capturePlan(width, height, scale) {
    const w = Math.max(1, Math.round(width));
    const hgt = Math.max(1, Math.round(height));
    let s = scale === 1 ? 1 : 2;
    let note = '';
    while (s > 0.25 && (w * s > MAX_DIM || hgt * s > MAX_DIM || w * hgt * s * s > MAX_AREA)) {
      s /= 2;
      note = 'Page is very long, so the capture scale was reduced to fit canvas limits.';
    }
    return { width: w, height: hgt, scale: s, canvasWidth: Math.round(w * s), canvasHeight: Math.round(hgt * s), note };
  }

  // Crop rect in canvas pixels for visible/region modes: viewport rect
  // relative to the rendered node's top-left (page coordinates).
  function cropRect(view, nodePage, scale) {
    const x = Math.max(0, Math.round((view.x - nodePage.x) * scale));
    const y = Math.max(0, Math.round((view.y - nodePage.y) * scale));
    return {
      x, y,
      width: Math.max(1, Math.round(view.width * scale)),
      height: Math.max(1, Math.round(view.height * scale)),
    };
  }

  function filename(routeId, format, date) {
    const d = date || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const route = String(routeId || 'dashboard').replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
    return `grabbit-${route}-${stamp}.${format === 'jpeg' ? 'jpg' : 'png'}`;
  }

  // Heuristic classification for auto-blur marking. Names/handles/titles
  // and count/stat leaves; media is handled by CSS selectors.
  const NAME_RE = /(^|[-_\s])(name|handle|title|creator|author|artist|performer|studio|caption|cap|user)([-_\s]|$)/i;
  const COUNT_RE = /(^|[-_\s])(count|badge|stat|stats|total|plays|views|likes|followers)([-_\s]|$)/i;
  function classify(className, text) {
    const c = String(className || '');
    if (COUNT_RE.test(c)) return 'count';
    if (NAME_RE.test(c)) return 'name';
    const t = String(text || '').trim();
    if (/^[\d][\d\s.,]*\s*(files|videos|photos|posts|clips|items|audio)?$/i.test(t) && t.length <= 24) return 'count';
    if (/^@[\w.]+$/.test(t)) return 'name';
    return null;
  }

  // Placeholder classification: what fixed icon replaces this media?
  //
  // 3.1.9 root cause of the "Photo" video tiles: the hub tile puts
  // data-kind="video" and the .play overlay on the tile link, but the
  // old code read data-kind from the <img> inside it (always absent)
  // and never looked at the play overlay or duration badge, so every
  // dashboard/media video tile fell through to 'image'. tileKind now
  // takes a descriptor of the whole tile - explicit kind attributes on
  // the tile/card, play overlay, duration badge, tile classes, href
  // section and file extension - in that order of trust.
  function normKind(v) {
    const k = String(v || '').toLowerCase();
    if (['video', 'videos', 'clip', 'clips', 'reel', 'short'].includes(k)) return 'video';
    if (['image', 'images', 'photo', 'photos', 'picture'].includes(k)) return 'image';
    if (['film', 'films', 'movie', 'movies'].includes(k)) return 'film';
    if (['music', 'song', 'songs', 'audio', 'track'].includes(k)) return 'music';
    if (['book', 'books', 'audiobook', 'audiobooks', 'stories', 'story'].includes(k)) return 'book';
    if (['avatar', 'profile-pic', 'creator-face'].includes(k)) return 'avatar';
    return null;
  }
  // "0:32", "1:02:03" or a film runtime chip "95 min" -> label text.
  function durationText(text) {
    const t = String(text || '');
    const clock = t.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/);
    if (clock) return clock[0];
    const mins = t.match(/\b(\d{1,4})\s*min\b/i);
    return mins ? `${mins[1]} min` : null;
  }
  function tileKind(d) {
    const desc = d || {};
    const ctx = `${desc.nodeClass || ''} ${desc.tileClass || ''} ${desc.context || ''}`.toLowerCase();
    const href = String(desc.href || '').toLowerCase();
    const src = String(desc.src || '').toLowerCase(); // extension may sit in a query value
    const explicit = normKind(desc.dataKind) || normKind(desc.uKind);
    const filmCtx = /film-tile|adflix|(^|[\s_-])(film|movie)([\s_-]|$)/.test(ctx) || href.includes('#/adflix');
    const bookCtx = /audio-book|audiobook|book-cover|book-card|story-cover/.test(ctx) || href.includes('#/books');
    const musicCtx = /audio-cover|audio-row-cover|audio-card-cover|album-cover|(^|[\s_-])(music|song|album|track)([\s_-]|$)/.test(ctx) || href.includes('#/music');
    const avatarCtx = /avatar|profile-pic|creator-face|ads-cover|creator-tile/.test(ctx);
    if (explicit === 'avatar') return 'avatar';
    if (/\.m4b\b/.test(src) || bookCtx) return 'book';
    if (explicit === 'book' || explicit === 'music' || explicit === 'film') return explicit;
    // A film tile carries data-kind="video"; the film context wins.
    if (filmCtx) return 'film';
    if (explicit === 'video') return 'video';
    // An explicit image wins over a play overlay (library rows show a
    // play button for any history item), but not over a video file.
    if (explicit === 'image') return /\.(mp4|webm|mov|mkv|m4v)\b/.test(src) ? 'video' : 'image';
    if (avatarCtx) return 'avatar';
    if (musicCtx || /\.(mp3|opus|ogg|flac|m4a|wav)\b/.test(src)) return 'music';
    if (String(desc.tag || '').toUpperCase() === 'VIDEO' || desc.hasPlay
      || durationText(desc.duration)
      || /tik-tile|ads-tile|adsf-tile|dm-thumb|(^|[\s_-])(video|clip|reel|short)([\s_-]|$)/.test(ctx)
      || href.includes('#/adshortis') || href.includes('#/tik')
      || /\.(mp4|webm|mov|mkv|m4v)\b/.test(src)) return 'video';
    return 'image';
  }
  function mediaKind(tag, className, context, signals) {
    return tileKind({ tag, nodeClass: className, context, ...(signals || {}) });
  }
  const PH_LABELS = { image: 'Photo', video: 'Video', music: 'Song', book: 'Audiobook', avatar: 'Creator', film: 'Film' };
  function placeholderLabel(kind, duration) {
    const base = PH_LABELS[kind] || 'Photo';
    return duration ? `${base} ${duration}` : base;
  }
  // Observer roots: drop duplicates and roots already covered by an
  // ancestor root, so one mutation batch is scanned once, not per node.
  function dedupeRoots(roots) {
    const list = [...new Set((roots || []).filter(Boolean))];
    return list.filter((r) => !list.some((o) => o !== r && o.contains && o.contains(r)));
  }
  // Placeholder swaps: restore puts the exact original node back (same
  // src/attrs - the original is never mutated); swaps whose placeholder
  // left the document (route change) are pruned, never reinserted.
  function createSwapRegistry() {
    let swaps = [];
    return {
      add(ph, orig) { swaps.push([ph, orig]); },
      prune() { swaps = swaps.filter(([ph]) => ph.isConnected); },
      restore() {
        swaps.forEach(([ph, orig]) => { if (ph.isConnected) ph.replaceWith(orig); });
        swaps = [];
      },
      get size() { return swaps.length; },
    };
  }
  // Live text scrubbing: restore only while the node still holds the
  // scrubbed text, so a value the app updated meanwhile is never
  // overwritten with a stale original.
  function createScrubRegistry() {
    const map = new Map();
    return {
      add(node, scrubbed) { if (!map.has(node)) map.set(node, { orig: node.textContent, scrubbed }); },
      has(node) { return map.has(node); },
      forget(node) { map.delete(node); },
      get(node) { return map.get(node); },
      restore() {
        map.forEach(({ orig, scrubbed }, node) => { if (node.textContent === scrubbed) node.textContent = orig; });
        map.clear();
      },
      get size() { return map.size; },
    };
  }
  // Feed limiting: first N items, or first R rows at C columns, whichever
  // cap is set (both set = the smaller). Remainder collapses to +N more.
  function limitPlan(total, limit, rows, columns) {
    let shown = total;
    if (limit > 0) shown = Math.min(shown, limit);
    if (rows > 0 && columns > 0) shown = Math.min(shown, rows * columns);
    shown = Math.max(0, shown);
    return { shown, hidden: Math.max(0, total - shown) };
  }
  // Scrub raw ids/handles/urls out of visible text for sharing.
  function scrubText(text) {
    return String(text || '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/@[\w.]{2,}/g, '@\u2022\u2022\u2022')
      .replace(/\b\d{8,}\b/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  const api = { KEY_V2, KEY_V1, PRESETS, LIVE_PRESETS, MODES, STYLES, PH_KINDS, PH_STYLES, settings, applyPreset, liveTreatment, normalizeRegion, capturePlan, cropRect, filename, classify, mediaKind, tileKind, durationText, placeholderLabel, limitPlan, scrubText, dedupeRoots, createSwapRegistry, createScrubRegistry, clampFabPos, CAPTURE_BASE_LAYERS, CAPTURE_OVERLAY_LAYERS, captureLayerPlan, avoidFabOverlap };
  // 3.2.2 restore API. Guarded stubs until init() wires the real ones, so
  // the System card (or any caller) can never throw on a half-loaded hub.
  api.openPanel = () => false;
  api.setFabHidden = () => false;
  api.resetFabPos = () => false;
  api.fabHidden = () => false;
  root.GrabbitPrivacy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  // --- Browser studio ------------------------------------------------------
  let deps = null;
  let on = false;
  let picker = false;
  let live = false; // Live Show mode (persisted in cfg.liveOn)
  // Effective treatment: Live Show preset while live, else the panel
  // settings. Capture uses the same effective treatment.
  const eff = () => (live ? { ...cfg, ...liveTreatment(cfg) } : cfg);
  const active = () => on || live;
  let cfg = settings(read(KEY_V2), read(KEY_V1));
  function read(k) { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } }
  function save() {
    try {
      localStorage.setItem(KEY_V2, JSON.stringify(cfg));
      // Keep Classic's v1 shape in sync for the shared choices.
      localStorage.setItem(KEY_V1, JSON.stringify({
        blurMedia: cfg.blurMedia, fullPage: cfg.mode === 'full', fabHidden: cfg.fabHidden,
        tapScope: cfg.tapScope, includeNav: cfg.includeNav,
      }));
    } catch { /* session-only then */ }
  }
  const el = (tag, attrs, ...kids) => deps.h(tag, attrs, ...kids);

  const classStr = (n) => (n && typeof n.className === 'string' ? n.className : '');
  // Auto-blur marking. Full scan on reflect; incremental (added roots
  // only) from the observer, so infinite scroll stays smooth.
  function markAuto(roots, force) {
    const e = eff();
    if (force || !active() || (!e.blurNames && !e.blurCounts)) {
      document.querySelectorAll('[data-privacy-auto]').forEach((n) => n.removeAttribute('data-privacy-auto'));
      if (!active() || (!e.blurNames && !e.blurCounts)) return;
    }
    const scopes = roots && roots.length ? roots : [document.body];
    scopes.forEach((scope) => {
      if (!scope || !scope.querySelectorAll) return;
      const nodes = scope.matches && scope.matches('span,strong,b,small,p,h1,h2,h3,figcaption,td,li,a,div') ? [scope] : [];
      scope.querySelectorAll('span,strong,b,small,p,h1,h2,h3,figcaption,td,li,a,div').forEach((n) => nodes.push(n));
      nodes.forEach((n) => {
        if (n.closest('[data-screenshot-hide="1"]') || n.children.length > 2) return;
        const kind = classify(classStr(n), n.children.length ? '' : n.textContent);
        if (kind === 'name' && e.blurNames) n.setAttribute('data-privacy-auto', 'name');
        else if (kind === 'count' && e.blurCounts) n.setAttribute('data-privacy-auto', 'count');
        else if (force) n.removeAttribute('data-privacy-auto');
      });
    });
  }


  // --- Placeholder icons: media becomes a fixed icon tile ---------------
  const PH_ICONS = {
    image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.6"/><path d="m5 17 4.5-4.5 3 3L16 12l3 3"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
    music: '<path d="M9 18V6l10-2v11"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="15" r="2.5"/>',
    book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/>',
    avatar: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.5-3.5 4-5 7-5s5.5 1.5 7 5"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  };
  const phRegistry = createSwapRegistry();
  function restorePlaceholders() {
    phRegistry.restore();
    document.querySelectorAll('[data-privacy-live-ok]').forEach((n) => n.removeAttribute('data-privacy-live-ok'));
  }
  // Describe the whole tile around a media node (see tileKind): the
  // kind attribute, play overlay and duration badge live on the tile
  // or the universal card wrapping it, not on the img itself.
  function describeMedia(node) {
    const card = node.closest('.u-media-card');
    const tile = node.closest('[class*="tile"],[class*="card"],[class*="row"],li,a,figure') || node.parentElement;
    const scope = card || tile || node.parentElement;
    const ctx = [];
    let n = node;
    for (let i = 0; i < 5 && n; i += 1) { ctx.push(classStr(n)); n = n.parentElement; }
    const kindEl = node.closest('[data-kind],[data-u-kind]');
    const durEl = scope && (scope.querySelector('.u-media-duration,.ads-dur,.film-dur,.dm-thumb-badge')
      || [...scope.querySelectorAll('.tik-badge')].find((b) => durationText(b.textContent)));
    const durAttr = node.closest('[data-duration]');
    const inner = (node.tagName === 'IMG' || node.tagName === 'VIDEO') ? node : node.querySelector('img,video');
    return {
      tile,
      desc: {
        tag: inner ? inner.tagName : node.tagName,
        nodeClass: classStr(node),
        tileClass: tile ? classStr(tile) : '',
        context: ctx.join(' '),
        dataKind: kindEl ? (kindEl.getAttribute('data-kind') || kindEl.getAttribute('data-u-kind')) : null,
        uKind: card ? card.getAttribute('data-u-kind') : null,
        hasPlay: !!(scope && scope.querySelector('.play,.dm-thumb-badge,[data-play]')),
        duration: (durEl && durEl.textContent) || (durAttr && durAttr.getAttribute('data-duration')) || null,
        src: inner ? (inner.currentSrc || inner.getAttribute('src') || inner.getAttribute('poster')) : node.getAttribute('src'),
        href: tile && tile.getAttribute ? tile.getAttribute('href') : null,
      },
      tileText: scope ? scope.textContent : '',
    };
  }
  // Swap media for placeholder icons. Incremental by default: only the
  // given roots are scanned and existing placeholders are left alone,
  // so scrolling never re-swaps (or flashes) what is already treated.
  // force restores everything first (settings changed).
  function applyPlaceholders(roots, force) {
    const e = eff();
    if (force) restorePlaceholders();
    if (!active() || !e.placeholder) { if (!force) restorePlaceholders(); return; }
    phRegistry.prune();
    const scopes = roots && roots.length ? roots : [document.body];
    const seen = new Set();
    scopes.forEach((scope) => {
      if (!scope || !scope.querySelectorAll) return;
      const nodes = [];
      if (scope.matches && scope.matches('img,video,[data-media-bg]')) nodes.push(scope);
      scope.querySelectorAll('img:not([data-no-blur]), video:not([data-no-blur]), [data-media-bg]').forEach((n) => nodes.push(n));
      nodes.forEach((node) => {
        if (seen.has(node) || !node.isConnected) return;
        seen.add(node);
        if (node.hasAttribute('data-no-blur') || node.hasAttribute('data-privacy-placeholder')
          || node.closest('[data-screenshot-hide="1"]')) return;
        const { desc, tileText } = describeMedia(node);
        const kind = tileKind(desc);
        if (cfg.phTypes[kind] === false) { node.setAttribute('data-privacy-live-ok', '1'); return; }
        const r = node.getBoundingClientRect();
        const dur = durationText(desc.duration) || durationText(tileText);
        const ph = document.createElement('div');
        ph.className = `${classStr(node)} privacy-placeholder ph-${kind} ph-style-${cfg.phStyle}`;
        ph.setAttribute('data-privacy-placeholder', kind);
        // Sized nodes keep their exact box; unsized (hidden/lazy) nodes
        // fill their tile so the swap still happens before they show.
        ph.style.cssText = r.width && r.height
          ? `width:${r.width}px;height:${r.height}px;flex:none;`
          : 'width:100%;height:100%;min-height:44px;flex:none;';
        const label = cfg.phLabel && (r.width >= 72 && r.height >= 56 || !r.width)
          ? placeholderLabel(kind, kind === 'video' || kind === 'film' ? dur : null) : '';
        ph.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${PH_ICONS[kind]}</svg>`
          + (label ? `<span>${label}</span>` : '');
        // A swapped-out playing video is paused (audio must not leak
        // behind a placeholder) and is not auto-resumed on restore.
        node.querySelectorAll && node.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch { /* not playing */ } });
        if (node.tagName === 'VIDEO') { try { node.pause(); } catch { /* not playing */ } }
        node.replaceWith(ph);
        phRegistry.add(ph, node);
      });
    });
  }

  // --- Feed limiting for capture: first N / R rows, +N more bar ---------
  function limitFeeds(scope) {
    const restores = [];
    if (!cfg.feedLimit && !cfg.feedRows) return () => {};
    const containers = [...scope.querySelectorAll('.media-grid,.u-media-grid,.grid,.tiles,.feed,.list,ul,ol,tbody')]
      .filter((c) => !c.closest('[data-screenshot-hide="1"]'));
    const outermost = containers.filter((c) => !containers.some((o) => o !== c && o.contains(c)));
    outermost.forEach((c) => {
      const items = [...c.children].filter((n) => n.nodeType === 1 && !n.hidden);
      if (items.length < 2) return;
      const top0 = items[0].offsetTop;
      const columns = Math.max(1, items.filter((n) => Math.abs(n.offsetTop - top0) < 4).length);
      const plan = limitPlan(items.length, cfg.feedLimit, cfg.feedRows, columns);
      if (!plan.hidden) return;
      items.slice(plan.shown).forEach((n) => {
        restores.push([n, n.style.display]);
        n.style.display = 'none';
      });
      const more = document.createElement(c.tagName === 'TBODY' ? 'tr' : 'div');
      more.className = 'privacy-more';
      more.setAttribute('data-privacy-more', String(plan.hidden));
      more.textContent = `+${plan.hidden} more`;
      if (c.tagName === 'TBODY') { const td = document.createElement('td'); td.colSpan = 99; td.textContent = more.textContent; more.textContent = ''; more.append(td); }
      c.append(more);
      restores.push([more, null]);
    });
    return () => restores.forEach(([n, d]) => { if (d === null) n.remove(); else n.style.display = d; });
  }

  // Live scrubbing uses the same scrubText, kept in a registry so
  // turning Live Show off restores the exact original text.
  const scrubRegistry = createScrubRegistry();
  function scrubLive(roots, force) {
    const e = eff();
    if (force || !active() || !e.scrubIds) scrubRegistry.restore();
    if (!active() || !e.scrubIds) return;
    const scopes = roots && roots.length ? roots : [document.body];
    scopes.forEach((scope) => {
      if (!scope || scope.nodeType !== 1) return;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (!/@|\d{8,}|https?:/.test(n.textContent)) continue;
        if (n.parentElement && n.parentElement.closest('[data-screenshot-hide="1"],script,style')) continue;
        const known = scrubRegistry.get(n);
        if (known && n.textContent === known.scrubbed) continue;
        if (known) scrubRegistry.forget(n); // app wrote new text: treat as fresh original
        const next = scrubText(n.textContent);
        if (next !== n.textContent.trim()) { scrubRegistry.add(n, next); n.textContent = next; }
      }
    });
  }

  // Scrub raw ids/handles in text during capture only; restored after.
  // While Live Show scrubbing is already on, capture reuses it.
  function scrubScope(scope) {
    if (live && eff().scrubIds) { scrubLive([scope]); return () => {}; }
    if (!eff().scrubIds) return () => {};
    const changed = [];
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (!/@|\d{8,}|https?:/.test(n.textContent)) continue;
      if (n.parentElement && n.parentElement.closest('[data-screenshot-hide="1"],script,style')) continue;
      const next = scrubText(n.textContent);
      if (next !== n.textContent.trim()) { changed.push([n, n.textContent]); n.textContent = next; }
    }
    return () => changed.forEach(([node, text]) => { node.textContent = text; });
  }

  function drawWatermark(canvas) {
    if (!cfg.watermark) return canvas;
    const ctx = canvas.getContext('2d');
    const label = 'Grabbit example';
    const fs = Math.max(13, Math.round(canvas.width * 0.022));
    ctx.font = `600 ${fs}px sans-serif`;
    const w = ctx.measureText(label).width + fs * 1.4;
    const h = fs * 1.9;
    const x = canvas.width - w - fs * 0.7;
    const y = canvas.height - h - fs * 0.7;
    ctx.fillStyle = 'rgba(11,10,20,.72)';
    ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.fill();
    ctx.fillStyle = '#cfcbe8'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x + fs * 0.7, y + h / 2 + 1);
    return canvas;
  }

  // Reflect state into classes + treatment. force re-treats everything
  // (settings/preset changed); otherwise only the given roots.
  // The html class masks real media (visibility) until it is swapped,
  // so newly loaded/scrolled content never flashes unprotected.
  function reflect(force, roots) {
    const e = eff();
    const isOn = active();
    document.documentElement.classList.toggle('privacy-live', live);
    document.documentElement.classList.toggle('privacy-live-ph', live && e.placeholder);
    document.body.classList.toggle('privacy-on', isOn);
    document.body.classList.toggle('privacy-live', live);
    document.body.classList.toggle('privacy-blur-media', isOn && e.blurMedia);
    document.body.classList.toggle('privacy-style-redact', isOn && cfg.blurStyle === 'redact');
    document.body.style.setProperty('--privacy-blur', `${cfg.blurStrength}px`);
    document.body.classList.toggle('privacy-hide-badges', isOn && e.hideBadges);
    markAuto(roots, force);
    applyPlaceholders(roots, force);
    scrubLive(roots, force);
    if (deps && deps.reflectPanel) deps.reflectPanel();
  }
  function setLive(next) {
    live = !!next;
    cfg.liveOn = live;
    save();
    reflect(true);
    if (deps && deps.toast) deps.toast(live ? 'Live privacy on - tap the pill to turn it off' : 'Live privacy off');
  }

  async function loadTool() {
    if (window.htmlToImage) return window.htmlToImage;
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/html-to-image.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the screenshot tool'));
      document.head.append(s);
    });
    return window.htmlToImage;
  }

  // Swap videos for a still of the current frame (same-origin media draws
  // fine; a tainted/failed frame becomes an honest placeholder box).
  function freezeVideos(scope) {
    const swaps = [];
    scope.querySelectorAll('video').forEach((v) => {
      const r = v.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const img = document.createElement('img');
      img.className = v.className;
      img.alt = '';
      img.setAttribute('data-privacy-frame', '1');
      img.style.cssText = `width:${r.width}px;height:${r.height}px;object-fit:cover;`;
      try {
        const c = document.createElement('canvas');
        c.width = Math.min(1280, v.videoWidth || r.width);
        c.height = Math.round(c.width * ((v.videoHeight || r.height) / (v.videoWidth || r.width)));
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        img.src = c.toDataURL('image/jpeg', 0.85);
      } catch {
        img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="#241f3d"/><text x="50%" y="52%" fill="#9a97b3" font-family="sans-serif" font-size="20" text-anchor="middle">video frame unavailable</text></svg>');
      }
      v.replaceWith(img);
      swaps.push([img, v]);
    });
    return () => swaps.forEach(([img, v]) => img.replaceWith(v));
  }

  async function renderNode(node, opts = {}) {
    const tool = await loadTool();
    const rect = node.getBoundingClientRect();
    // A fixed layer (player, sheet, mini-bar) renders at exactly its
    // visible box: its scroll size can exceed the viewport (a long
    // sheet list) and must not stretch the composite.
    const width = opts.exact ? Math.ceil(opts.exact.width)
      : Math.ceil(Math.max(node.scrollWidth, rect.width));
    const height = opts.exact ? Math.ceil(opts.exact.height)
      : Math.ceil(Math.max(node.scrollHeight, rect.height));
    // An overlay composited over the base renders at the base plan's
    // scale (which may be reduced for a very long page), not its own.
    const plan = Number.isFinite(opts.scale)
      ? { width, height, scale: opts.scale,
        canvasWidth: Math.round(width * opts.scale),
        canvasHeight: Math.round(height * opts.scale), note: '' }
      : capturePlan(width, height, cfg.scale);
    if (plan.note) deps.toast(plan.note);
    const placeholder = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="100%" height="100%" fill="#241f3d"/></svg>');
    const canvas = await tool.toCanvas(node, {
      width: plan.width, height: plan.height,
      canvasWidth: plan.canvasWidth, canvasHeight: plan.canvasHeight,
      pixelRatio: 1, backgroundColor: opts.transparent ? undefined : '#0b0a14', cacheBust: true,
      // 3.2.3: html-to-image's image cache key strips the query string
      // unless includeQueryParams is set, and every Grabbit picture is
      // distinct only in its query (/api/thumb?url=...&pt=...,
      // /api/library/thumb?key=..., /api/music/cover?id=...,
      // .../file?v=poster|original). Without this the first fetched
      // picture was cached under the bare path and repeated for every
      // thumb in the capture (open playlist: one cover on every row),
      // while the live page stayed varied. The library cache persists
      // across captures, so a first parallel capture can look fine and
      // the next one collapses to the one cached picture.
      // 3.2.4: cacheBust appends a per-capture timestamp, so the cache
      // key differs on every capture as well as per picture - repeated
      // captures cannot collapse onto a picture cached by an earlier one.
      includeQueryParams: true,
      // A fixed bottom-anchored overlay (mini-bar, TikShortis sheet)
      // rendered on its own clones at its viewport offset and comes
      // out blank; pin the clone to the canvas top-left instead. The
      // composite draw puts it back at its on-screen position.
      style: opts.pinTopLeft
        ? { position: 'absolute', top: '0', left: '0', right: 'auto', bottom: 'auto', margin: '0', transform: 'none' }
        : undefined,
      imagePlaceholder: placeholder,
      filter: (n) => !(n.dataset && n.dataset.screenshotHide === '1'),
    });
    return { canvas, plan, pageX: rect.left + window.scrollX, pageY: rect.top + window.scrollY };
  }

  function cropCanvas(src, rect) {
    const c = document.createElement('canvas');
    c.width = Math.min(rect.width, src.width - rect.x);
    c.height = Math.min(rect.height, src.height - rect.y);
    c.getContext('2d').drawImage(src, rect.x, rect.y, c.width, c.height, 0, 0, c.width, c.height);
    return c;
  }

  // Find the visible body-level layers (see captureLayerPlan). The
  // shield FAB/panel and the Live pill carry data-screenshot-hide and
  // match no layer selector, so they never enter a capture.
  function captureLayers() {
    const found = [];
    const collect = (role, defs) => defs.forEach((d) => {
      document.querySelectorAll(d.selector).forEach((node) => {
        if (node.closest('[data-screenshot-hide="1"]')) return;
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        const visible = !node.hidden && rect.width > 0 && rect.height > 0
          && style.display !== 'none' && style.visibility !== 'hidden';
        found.push({
          kind: d.kind, role, el: node, rect, visible,
          z: Number.parseInt(style.zIndex, 10) || 0,
          coversViewport: rect.width >= window.innerWidth * 0.98
            && rect.height >= window.innerHeight * 0.98,
          order: 0,
        });
      });
    });
    collect('base', CAPTURE_BASE_LAYERS);
    collect('overlay', CAPTURE_OVERLAY_LAYERS);
    found.sort((a, b) => {
      const pos = a.el.compareDocumentPosition(b.el);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    found.forEach((l, i) => { l.order = i; });
    return captureLayerPlan(found);
  }

  // The actual capture. Full/visible/region render the topmost layer:
  // Now Playing (music/book, Up next panel included) or a film/feed/
  // media viewer when one covers the viewport, else the expanded page
  // with the mini-bar composited at the bottom of the visible area.
  // Sheets/menus above that base are rendered separately and drawn
  // over it at their on-screen position, so a track menu, queue or
  // playlist picker captures over the player/page behind it. Element
  // renders just that element. Privacy treatment (placeholders, blur,
  // scrub, Live Show preset) is reflected over <body> first, so it
  // applies inside the player and sheets exactly as on the page.
  async function capture(mode, extra) {
    const app = document.querySelector('.app');
    const view = document.getElementById('view');
    const pageNode = cfg.includeNav ? app : (document.querySelector('.main') || view);
    let node = pageNode;
    let overlays = [];
    let layerBase = false;
    if (mode === 'element') {
      node = extra;
    } else {
      const plan = captureLayers();
      if (plan.base) { node = plan.base.el; layerBase = true; }
      overlays = plan.overlays.map((l) => l.el);
    }
    if (!node) throw new Error('Nothing to capture here');
    const wasOn = on;
    on = true; // capture always honours the privacy settings (live preset while live)
    reflect(true);
    document.body.classList.add('screenshotting');
    // The expanded-page layout only makes sense for the page itself;
    // a fixed player/viewer already is the viewport, and un-stickying
    // its inner scrollers would break its layout in the clone.
    if (!layerBase) document.body.classList.add('capture-expand');
    const unlimit = limitFeeds(node);
    const unscrubs = [node, ...overlays].map((n) => scrubScope(n));
    const unfreezes = eff().placeholder ? [] : [node, ...overlays].map((n) => freezeVideos(n));
    // An overlay inside the base node (a social sheet inside its
    // viewer) would otherwise render twice, once in place and once
    // composited; hide it for the base render only.
    const nested = overlays.filter((o) => node.contains(o))
      .map((o) => [o, o.style.visibility]);
    nested.forEach(([o]) => { o.style.visibility = 'hidden'; });
    const restoreNested = () => nested.forEach(([o, v]) => { o.style.visibility = v; });
    try {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const baseRect = node.getBoundingClientRect();
      const { canvas, plan, pageX, pageY } = await renderNode(node, layerBase
        ? { exact: { width: baseRect.width, height: baseRect.height } } : {});
      restoreNested();
      let base = canvas;
      if (overlays.length && mode !== 'full') {
        // A short page renders shorter than the viewport (capture-expand
        // drops the min-height), but the mini-bar/sheet sit at the
        // viewport bottom: extend the canvas so the composite and the
        // visible/region crop have somewhere to land.
        const needW = Math.ceil((window.scrollX + window.innerWidth - pageX) * plan.scale);
        const needH = Math.ceil((window.scrollY + window.innerHeight - pageY) * plan.scale);
        if (needW > base.width || needH > base.height) {
          const grown = document.createElement('canvas');
          grown.width = Math.max(base.width, needW);
          grown.height = Math.max(base.height, needH);
          const g = grown.getContext('2d');
          g.fillStyle = '#0b0a14';
          g.fillRect(0, 0, grown.width, grown.height);
          g.drawImage(base, 0, 0);
          base = grown;
        }
      }
      if (overlays.length) {
        const ctx = base.getContext('2d');
        for (const overlay of overlays) {
          const r = overlay.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const { canvas: over } = await renderNode(overlay, {
            exact: { width: r.width, height: r.height },
            scale: plan.scale, transparent: true, pinTopLeft: true,
          });
          ctx.drawImage(over,
            Math.round((r.left + window.scrollX - pageX) * plan.scale),
            Math.round((r.top + window.scrollY - pageY) * plan.scale));
        }
      }
      let out = base;
      if (mode !== 'full' && mode !== 'element') {
        const viewRect = mode === 'region' ? extra
          : { x: window.scrollX, y: window.scrollY, width: window.innerWidth, height: window.innerHeight };
        out = cropCanvas(base, cropRect(viewRect, { x: pageX, y: pageY }, plan.scale));
      }
      if (cfg.maxHeight && out.height > cfg.maxHeight * plan.scale) {
        out = cropCanvas(out, { x: 0, y: 0, width: out.width, height: Math.round(cfg.maxHeight * plan.scale) });
        deps.toast(`Capture height capped at ${cfg.maxHeight}px`);
      }
      return drawWatermark(out);
    } finally {
      restoreNested();
      unfreezes.forEach((f) => f());
      unscrubs.forEach((f) => f());
      unlimit();
      document.body.classList.remove('screenshotting', 'capture-expand');
      on = wasOn; reflect(true);
    }
  }

  function toBlob(canvas, format) {
    return new Promise((resolve, reject) => canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Could not encode the image'))),
      format === 'jpeg' ? 'image/jpeg' : 'image/png', 0.92));
  }

  async function deliver(canvas) {
    const name = filename(deps.routeId(), cfg.format);
    const blob = await toBlob(canvas, cfg.format);
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    deps.toast(`Saved ${name}`);
  }
  async function share(canvas) {
    const name = filename(deps.routeId(), cfg.format);
    const file = new File([await toBlob(canvas, cfg.format)], name, { type: cfg.format === 'jpeg' ? 'image/jpeg' : 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
    } else deps.toast('Sharing files is not supported in this browser - use Download');
  }
  async function copyImage(canvas) {
    if (!navigator.clipboard || !window.ClipboardItem) return deps.toast('Copy image is not supported in this browser');
    const blob = await toBlob(canvas, 'png');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    deps.toast('Screenshot copied');
  }

  // --- Preview editor: re-blur, crop, annotate, then deliver --------------
  function openPreview(source) {
    let canvas = source;
    const undoStack = [];
    const img = el('img', { class: 'shotprev-img', alt: 'Screenshot preview' });
    const stage = el('div', { class: 'shotprev-stage' }, img);
    let toolMode = 'blur';
    const show = () => { img.src = canvas.toDataURL('image/png'); };
    const pushUndo = () => {
      const c = document.createElement('canvas');
      c.width = canvas.width; c.height = canvas.height;
      c.getContext('2d').drawImage(canvas, 0, 0);
      undoStack.push(c); if (undoStack.length > 12) undoStack.shift();
    };
    function applyRegion(r) {
      pushUndo();
      const ctx = canvas.getContext('2d');
      if (toolMode === 'crop') {
        canvas = cropCanvas(canvas, r);
      } else if (toolMode === 'box') {
        ctx.strokeStyle = '#ff5d73'; ctx.lineWidth = Math.max(3, canvas.width / 300);
        ctx.strokeRect(r.x, r.y, r.width, r.height);
      } else if (toolMode === 'arrow') {
        ctx.strokeStyle = '#ff5d73'; ctx.fillStyle = '#ff5d73';
        ctx.lineWidth = Math.max(3, canvas.width / 300);
        ctx.beginPath(); ctx.moveTo(r.x, r.y); ctx.lineTo(r.x + r.width, r.y + r.height); ctx.stroke();
        const ang = Math.atan2(r.height, r.width);
        ctx.beginPath();
        ctx.moveTo(r.x + r.width, r.y + r.height);
        ctx.lineTo(r.x + r.width - 18 * Math.cos(ang - 0.45), r.y + r.height - 18 * Math.sin(ang - 0.45));
        ctx.lineTo(r.x + r.width - 18 * Math.cos(ang + 0.45), r.y + r.height - 18 * Math.sin(ang + 0.45));
        ctx.fill();
      } else if (cfg.blurStyle === 'redact') {
        ctx.fillStyle = '#0b0a14'; ctx.fillRect(r.x, r.y, r.width, r.height);
      } else if (cfg.blurStyle === 'pixelate') {
        const px = Math.max(6, Math.round(cfg.blurStrength));
        const small = document.createElement('canvas');
        small.width = Math.max(1, Math.round(r.width / px));
        small.height = Math.max(1, Math.round(r.height / px));
        small.getContext('2d').drawImage(canvas, r.x, r.y, r.width, r.height, 0, 0, small.width, small.height);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(small, 0, 0, small.width, small.height, r.x, r.y, r.width, r.height);
        ctx.imageSmoothingEnabled = true;
      } else {
        const tmp = document.createElement('canvas');
        tmp.width = r.width; tmp.height = r.height;
        const tctx = tmp.getContext('2d');
        tctx.filter = `blur(${cfg.blurStrength}px)`;
        tctx.drawImage(canvas, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
        ctx.drawImage(tmp, r.x, r.y);
      }
      show();
    }
    let drag = null;
    const selBox = el('div', { class: 'shotprev-sel', hidden: true });
    stage.append(selBox);
    const pos = (e) => {
      const r = img.getBoundingClientRect();
      return {
        x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height,
        px: e.clientX - stage.getBoundingClientRect().left, py: e.clientY - stage.getBoundingClientRect().top,
      };
    };
    stage.addEventListener('pointerdown', (e) => { drag = pos(e); stage.setPointerCapture(e.pointerId); });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const p = pos(e);
      selBox.hidden = false;
      selBox.style.left = `${Math.min(drag.px, p.px)}px`;
      selBox.style.top = `${Math.min(drag.py, p.py)}px`;
      selBox.style.width = `${Math.abs(p.px - drag.px)}px`;
      selBox.style.height = `${Math.abs(p.py - drag.py)}px`;
    });
    stage.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const p = pos(e);
      selBox.hidden = true;
      const r = normalizeRegion(drag.x * canvas.width, drag.y * canvas.height, p.x * canvas.width, p.y * canvas.height,
        { width: canvas.width, height: canvas.height });
      drag = null;
      if (r.width < 8 || r.height < 8) return;
      if (toolMode === 'text') {
        const text = window.prompt('Annotation text');
        if (!text) return;
        pushUndo();
        const ctx = canvas.getContext('2d');
        ctx.font = `600 ${Math.max(18, canvas.width / 40)}px system-ui, sans-serif`;
        ctx.fillStyle = '#ff5d73';
        ctx.fillText(text, r.x, r.y + Math.max(18, canvas.width / 40));
        show();
        return;
      }
      applyRegion(r);
    });
    const toolBtn = (mode, label) => el('button', {
      class: 'shotbtn', type: 'button', 'data-tool': mode,
      onclick: (e) => {
        toolMode = mode;
        modal.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
      },
    }, label);
    const modal = el('div', { class: 'shotprev', 'data-screenshot-hide': '1', role: 'dialog', 'aria-label': 'Screenshot preview' },
      el('div', { class: 'shotprev-card' },
        el('h3', null, 'Screenshot preview',
          el('button', { class: 'shotx', type: 'button', 'aria-label': 'Close', onclick: () => modal.remove() }, '✕')),
        el('p', { class: 'shotnote' }, 'Drag on the image to apply the chosen tool. Blur uses your privacy style.'),
        el('div', { class: 'shotprev-tools' },
          toolBtn('blur', 'Blur region'), toolBtn('crop', 'Crop'), toolBtn('box', 'Box'),
          toolBtn('arrow', 'Arrow'), toolBtn('text', 'Text'),
          el('button', {
            class: 'shotbtn', type: 'button',
            onclick: () => { const prev = undoStack.pop(); if (prev) { canvas = prev; show(); } },
          }, 'Undo')),
        stage,
        el('div', { class: 'shotprev-actions' },
          el('button', { class: 'shotgo', type: 'button', onclick: async () => { await deliver(canvas); modal.remove(); } }, 'Download'),
          el('button', { class: 'shotbtn big', type: 'button', onclick: () => share(canvas).catch((err) => deps.toast(err.message)) }, 'Share'),
          el('button', { class: 'shotbtn big', type: 'button', onclick: () => copyImage(canvas).catch((err) => deps.toast(err.message)) }, 'Copy'))));
    modal.querySelector('[data-tool="blur"]').classList.add('on');
    document.body.append(modal);
    show();
  }

  async function runCapture(mode, extra) {
    try {
      deps.toast('Capturing…');
      const canvas = await capture(mode, extra);
      if (cfg.preview) openPreview(canvas);
      else await deliver(canvas);
    } catch (err) {
      deps.toast(err.message || 'Screenshot failed - try Visible or a smaller scale');
    }
  }

  // Region / element picking overlays (touch + mouse via pointer events).
  function pickRegion() {
    const overlay = el('div', { class: 'shotpick', 'data-screenshot-hide': '1' },
      el('p', { class: 'shotpick-hint' }, 'Drag to select the area · Esc cancels'));
    const box = el('div', { class: 'shotprev-sel', hidden: true });
    overlay.append(box);
    document.body.append(overlay);
    let start = null;
    overlay.addEventListener('pointerdown', (e) => { start = { x: e.clientX, y: e.clientY }; overlay.setPointerCapture(e.pointerId); });
    overlay.addEventListener('pointermove', (e) => {
      if (!start) return;
      box.hidden = false;
      box.style.left = `${Math.min(start.x, e.clientX)}px`;
      box.style.top = `${Math.min(start.y, e.clientY)}px`;
      box.style.width = `${Math.abs(e.clientX - start.x)}px`;
      box.style.height = `${Math.abs(e.clientY - start.y)}px`;
    });
    overlay.addEventListener('pointerup', (e) => {
      const r = normalizeRegion(start.x + window.scrollX, start.y + window.scrollY,
        e.clientX + window.scrollX, e.clientY + window.scrollY);
      overlay.remove();
      if (r.width < 12 || r.height < 12) return deps.toast('Selection too small');
      runCapture('region', r);
    });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') overlay.remove(); });
    overlay.tabIndex = -1; overlay.focus();
  }
  function pickElement() {
    deps.toast('Tap a card or section to capture it · Esc cancels');
    const handler = (e) => {
      if (e.target.closest('[data-screenshot-hide="1"]')) return;
      e.preventDefault(); e.stopPropagation();
      cleanup();
      const target = e.target.closest('section,article,.card,.tile,li,tr') || e.target;
      runCapture('element', target);
    };
    const key = (e) => { if (e.key === 'Escape') cleanup(); };
    const cleanup = () => {
      document.removeEventListener('click', handler, true);
      document.removeEventListener('keydown', key, true);
    };
    document.addEventListener('click', handler, true);
    document.addEventListener('keydown', key, true);
  }

  function blurSelection() {
    if (!active()) return deps.toast('Turn privacy mode on first');
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return deps.toast('Select some text first');
    const range = sel.getRangeAt(0);
    if (range.commonAncestorContainer.closest && range.commonAncestorContainer.closest('[data-screenshot-hide="1"]')) return;
    const span = document.createElement('span');
    span.setAttribute('data-manual-blur', '1');
    span.setAttribute('data-blur-span', '1');
    try {
      range.surroundContents(span);
      sel.removeAllRanges();
      reflect();
    } catch { deps.toast('That selection crosses elements - use Tap to blur instead'); }
  }

  function init(injected) {
    deps = injected;
    const fab = el('button', {
      class: 'shotfab', type: 'button', 'data-screenshot-hide': '1',
      'aria-label': 'Privacy and screenshot', title: 'Privacy mode (drag to move, long-press for Live Show)',
    });
    fab.append(deps.icon('shield'));
    // 3.2.2: a moved shield keeps its (clamped) coordinates; an unmoved
    // one stays in the CSS default corner, which lifts above the audio
    // mini-bar via body.has-audio-bar. Clamping runs on init and on
    // resize/rotation, and the corrected position is saved, so a spot
    // saved on a bigger screen can never strand the icon off-screen.
    const applyFabPos = () => {
      if (!cfg.fabPos) {
        fab.classList.remove('moved');
        fab.style.left = ''; fab.style.top = ''; fab.style.bottom = '';
      } else {
        const clamped = clampFabPos(cfg.fabPos, window.innerWidth, window.innerHeight);
        if (!clamped) { cfg.fabPos = null; applyFabPos(); return; }
        if (clamped.x !== cfg.fabPos.x || clamped.y !== cfg.fabPos.y) {
          cfg.fabPos = clamped;
          save();
        }
        fab.classList.add('moved');
        fab.style.left = `${clamped.x}px`; fab.style.top = `${clamped.y}px`; fab.style.bottom = 'auto';
      }
      // 3.2.5: while Now Playing is open the shield must not sit on
      // the player footer (volume slider bottom-left in landscape).
      // Lift it above the footer/controls rects visually only; the
      // saved position is untouched and returns when the player
      // closes. The CSS default corner already lifts (hub.css), this
      // covers a dragged shield and short landscape heights.
      if (fab.isConnected && document.body.classList.contains('np-open') && !fab.hidden) {
        const avoid = [...document.querySelectorAll('.np .np-foot, .np .np-controls, .np .np-progress, .np .np-actions, .np .np-meta')]
          .map((n) => n.getBoundingClientRect())
          .filter((r) => r.width && r.height);
        const r = fab.getBoundingClientRect();
        const lifted = avoidFabOverlap({ x: r.left, y: r.top },
          window.innerWidth, window.innerHeight, avoid);
        if (lifted && (Math.round(lifted.x) !== Math.round(r.left)
          || Math.round(lifted.y) !== Math.round(r.top))) {
          fab.style.left = `${lifted.x}px`;
          fab.style.top = `${lifted.y}px`;
          fab.style.bottom = 'auto';
        }
      }
    };
    applyFabPos();
    window.addEventListener('resize', applyFabPos);
    window.addEventListener('orientationchange', applyFabPos);
    // Opening/closing Now Playing toggles body.np-open; re-lift then.
    new MutationObserver(() => applyFabPos())
      .observe(document.body, { attributes: true, attributeFilter: ['class'] });

    const check = (label, get, set, sub) => {
      const box = el('input', { type: 'checkbox', 'aria-label': label });
      box.addEventListener('change', () => { set(box.checked); save(); reflect(true); });
      const row = el('div', { class: sub ? 'shotrow sub' : 'shotrow' }, el('span', null, label), box);
      row._sync = () => { box.checked = get(); };
      return row;
    };
    const seg = (label, options, get, set) => {
      const wrap = el('span', { class: 'shotseg' });
      const btns = options.map(([value, text]) => {
        const b = el('button', { type: 'button', onclick: () => { set(value); save(); reflect(true); } }, text);
        b._value = value;
        wrap.append(b);
        return b;
      });
      const row = el('div', { class: 'shotrow sub' }, el('span', null, label), wrap);
      row._sync = () => btns.forEach((b) => b.classList.toggle('on', b._value === get()));
      return row;
    };

    const master = el('input', { type: 'checkbox', 'aria-label': 'Privacy master toggle' });
    master.addEventListener('change', () => { on = master.checked; if (!on) picker = false; reflect(true); });
    const presetSel = el('select', { class: 'shotselect', 'aria-label': 'Privacy preset' },
      ...Object.entries(PRESETS).map(([v, p]) => el('option', { value: v }, p.label)));
    presetSel.addEventListener('change', () => { cfg = applyPreset(cfg, presetSel.value); save(); reflect(true); });
    const strength = el('input', { type: 'range', min: '4', max: '24', step: '1', 'aria-label': 'Blur strength' });
    strength.addEventListener('input', () => { cfg.blurStrength = Number(strength.value); save(); reflect(); });
    const manualRow = el('div', { class: 'shotrow', hidden: true },
      el('span', { class: 'shotmanual' }, ''),
      el('button', {
        class: 'shotbtn', type: 'button',
        onclick: () => { document.querySelectorAll('[data-manual-blur]').forEach((n) => n.removeAttribute('data-manual-blur')); reflect(); },
      }, 'Clear'));
    const custom = () => { cfg.preset = 'custom'; };

    const liveToggle = el('input', { type: 'checkbox', 'aria-label': 'Live Show mode' });
    liveToggle.addEventListener('change', () => setLive(liveToggle.checked));
    const liveSeg = seg('Live preset',
      [['safe', 'Safe share live'], ['placeholders', 'Placeholders only'], ['blur', 'Blur only']],
      () => cfg.livePreset, (v) => { cfg.livePreset = v; });
    const liveRows = [
      el('p', { class: 'shothead' }, 'Live Show mode'),
      el('div', { class: 'shotrow' }, el('span', null, 'Live privacy (screen-share)'), liveToggle),
      liveSeg,
      el('p', { class: 'shotnote' }, 'Keeps placeholders/blur on while you scroll and navigate. '
        + 'Stays on after a reload until you tap the "Live privacy on" pill. '
        + 'Videos are paused behind placeholders; music/audiobook audio keeps playing. '
        + 'Long-press the shield to toggle. Capture uses the same live preset.'),
    ];
    const fabNote = el('p', { class: 'shotnote', hidden: true },
      'The floating shield is hidden. This panel stays reachable from '
      + 'System > Privacy & screenshot, the menu Privacy button, or Alt+Shift+P - '
      + 'turn Floating button back on here or there to restore the icon.');
    const rows = [
      check('Blur images & video', () => cfg.blurMedia, (v) => { custom(); cfg.blurMedia = v; }, true),
      check('Blur names & titles', () => cfg.blurNames, (v) => { custom(); cfg.blurNames = v; }, true),
      check('Blur counts & stats', () => cfg.blurCounts, (v) => { custom(); cfg.blurCounts = v; }, true),
      seg('Style', [['blur', 'Blur'], ['pixelate', 'Pixel'], ['redact', 'Redact']], () => cfg.blurStyle, (v) => { cfg.blurStyle = v; }),
      el('div', { class: 'shotrow sub' }, el('span', null, 'Strength'), strength),
      check('Tap to blur (custom)', () => picker, (v) => { picker = v; }, true),
      seg('A tap blurs', [['word', 'Word'], ['element', 'Whole']], () => cfg.tapScope, (v) => { cfg.tapScope = v; }),
      el('div', { class: 'shotrow sub' }, el('span', null, 'Blur selected text'),
        el('button', { class: 'shotbtn', type: 'button', onclick: blurSelection }, 'Blur')),
      manualRow,
      el('p', { class: 'shothead' }, 'Share-safe placeholders'),
      check('Replace media with icons', () => cfg.placeholder, (v) => { custom(); cfg.placeholder = v; }, true),
      check('Photos', () => cfg.phTypes.image, (v) => { cfg.phTypes.image = v; }, true),
      check('Videos', () => cfg.phTypes.video, (v) => { cfg.phTypes.video = v; }, true),
      check('Music', () => cfg.phTypes.music, (v) => { cfg.phTypes.music = v; }, true),
      check('Audiobooks', () => cfg.phTypes.book, (v) => { cfg.phTypes.book = v; }, true),
      check('Avatars', () => cfg.phTypes.avatar, (v) => { cfg.phTypes.avatar = v; }, true),
      check('Films', () => cfg.phTypes.film, (v) => { cfg.phTypes.film = v; }, true),
      seg('Icon style', [['icon', 'Icon'], ['gradient', 'Gradient'], ['solid', 'Solid']], () => cfg.phStyle, (v) => { cfg.phStyle = v; }),
      check('Icon labels (Video 0:32)', () => cfg.phLabel, (v) => { cfg.phLabel = v; }, true),
      check('Hide source badges', () => cfg.hideBadges, (v) => { custom(); cfg.hideBadges = v; }, true),
      check('Scrub ids & handles in capture', () => cfg.scrubIds, (v) => { custom(); cfg.scrubIds = v; }, true),
      check('Watermark: Grabbit example', () => cfg.watermark, (v) => { cfg.watermark = v; }, true),
      check('Floating button', () => !cfg.fabHidden, (v) => {
        cfg.fabHidden = !v;
        // Hiding keeps this panel open (3.2.2): the note below and this
        // toast name the way back, instead of the old one-way trap.
        if (deps && deps.toast) deps.toast(cfg.fabHidden
          ? 'Screenshot button hidden - restore it in System > Privacy & screenshot, or menu Privacy'
          : 'Screenshot button shown');
      }),
      fabNote,
      el('p', { class: 'shothead' }, 'Capture'),
      seg('Mode', [['visible', 'Visible'], ['full', 'Full page'], ['region', 'Region'], ['element', 'Card']], () => cfg.mode, (v) => { cfg.mode = v; }),
      check('Include navigation', () => cfg.includeNav, (v) => { cfg.includeNav = v; }),
      seg('Scale', [[1, '1x'], [2, '2x']], () => cfg.scale, (v) => { cfg.scale = v; }),
      seg('Format', [['png', 'PNG'], ['jpeg', 'JPEG']], () => cfg.format, (v) => { cfg.format = v; }),
      check('Preview before saving', () => cfg.preview, (v) => { cfg.preview = v; }),
      seg('Feed items in capture', [[0, 'All'], [6, '6'], [12, '12'], [24, '24']], () => cfg.feedLimit, (v) => { custom(); cfg.feedLimit = v; }),
      seg('Feed rows in capture', [[0, 'All'], [2, '2'], [3, '3'], [4, '4']], () => cfg.feedRows, (v) => { cfg.feedRows = v; }),
      seg('Max capture height', [[0, 'No cap'], [2000, '2000'], [4000, '4000']], () => cfg.maxHeight, (v) => { cfg.maxHeight = v; }),
    ];
    const panel = el('div', { class: 'shotpanel', 'data-screenshot-hide': '1', hidden: true },
      el('h3', null, 'Privacy mode',
        el('button', { class: 'shotx', type: 'button', 'aria-label': 'Close', onclick: () => { panel.hidden = true; fab.classList.remove('open'); } }, '✕')),
      el('div', { class: 'shotrow' }, el('span', null, 'Master toggle'), master),
      el('div', { class: 'shotrow sub' }, el('span', null, 'Preset'), presetSel),
      ...liveRows,
      ...rows,
      el('button', {
        class: 'shotgo', type: 'button',
        onclick: () => {
          panel.hidden = true; fab.classList.remove('open');
          if (cfg.mode === 'region') pickRegion();
          else if (cfg.mode === 'element') pickElement();
          else runCapture(cfg.mode);
        },
      }, 'Capture screenshot'),
      el('p', { class: 'shotnote' }, 'Privacy mode hides what is on screen only; it does not change the General/18+ view. Long-press the shield for Live Show. Alt+Shift+S captures, Alt+Shift+P toggles this panel, Alt+Shift+L toggles Live Show.'));
    panel.querySelector('h3').prepend(deps.icon('shield'));

    const pill = el('button', {
      class: 'privacy-live-pill', type: 'button', 'data-screenshot-hide': '1', hidden: true,
      'aria-label': 'Live privacy on - tap to turn off', title: 'Live privacy on - tap to turn off',
      onclick: () => setLive(false),
    }, 'Live privacy on');
    deps.reflectPanel = () => {
      fab.hidden = cfg.fabHidden && !live;
      // 3.2.2: never force-close the panel when the button is hidden.
      // That made the only restore toggle unreachable (the sidebar
      // Privacy button opened the panel and reflect() closed it in the
      // same tick). The panel is the restore path, so it stays open.
      fabNote.hidden = !cfg.fabHidden;
      fab.classList.toggle('open', !panel.hidden);
      fab.classList.toggle('on', active());
      fab.classList.toggle('live', live);
      pill.hidden = !live;
      liveToggle.checked = live;
      if (liveSeg._sync) liveSeg._sync();
      master.checked = on;
      presetSel.value = cfg.preset;
      strength.value = String(cfg.blurStrength);
      rows.forEach((r) => { if (r._sync) r._sync(); });
      const manual = document.querySelectorAll('[data-manual-blur]').length;
      manualRow.hidden = !manual;
      manualRow.querySelector('.shotmanual').textContent = `${manual} blurred by hand`;
    };

    // FAB: tap toggles panel, drag moves (position remembered),
    // long-press quick-captures the visible viewport.
    let press = null;
    fab.addEventListener('pointerdown', (e) => {
      press = { x: e.clientX, y: e.clientY, moved: false, timer: setTimeout(() => {
        press = null;
        setLive(!live);
      }, 550) };
      fab.setPointerCapture(e.pointerId);
    });
    fab.addEventListener('pointermove', (e) => {
      if (!press) return;
      if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) > 8) {
        press.moved = true;
        clearTimeout(press.timer);
        const pos = clampFabPos({ x: e.clientX - 19, y: e.clientY - 19 }, window.innerWidth, window.innerHeight);
        fab.classList.add('moved');
        fab.style.left = `${pos.x}px`; fab.style.top = `${pos.y}px`; fab.style.bottom = 'auto';
        cfg.fabPos = pos;
      }
    });
    let lastPointerToggle = 0;
    fab.addEventListener('pointerup', () => {
      if (!press) return;
      clearTimeout(press.timer);
      if (press.moved) { save(); applyFabPos(); }
      else { panel.hidden = !panel.hidden; fab.classList.toggle('open', !panel.hidden); reflect(); lastPointerToggle = Date.now(); }
      press = null;
    });
    // Keyboard / assistive click (no pointer sequence): toggle too, but
    // ignore the synthetic click that follows a real pointer tap.
    fab.addEventListener('click', () => {
      if (Date.now() - lastPointerToggle < 400) return;
      panel.hidden = !panel.hidden; fab.classList.toggle('open', !panel.hidden); reflect();
    });

    document.addEventListener('keydown', (e) => {
      if (!e.altKey || !e.shiftKey) return;
      if (e.code === 'KeyS') { e.preventDefault(); runCapture('visible'); }
      if (e.code === 'KeyP') { e.preventDefault(); panel.hidden = !panel.hidden; reflect(); }
      if (e.code === 'KeyL') { e.preventDefault(); setLive(!live); }
    });

    // Tap to blur (word or whole element), as before.
    document.addEventListener('click', (e) => {
      if (!active() || !picker) return;
      if (e.target.closest('[data-screenshot-hide="1"]')) return;
      e.preventDefault(); e.stopPropagation();
      const blurred = e.target.closest('[data-manual-blur]');
      if (blurred) { blurred.removeAttribute('data-manual-blur'); reflect(); return; }
      if (cfg.tapScope === 'word' && e.target.tagName !== 'IMG' && e.target.tagName !== 'VIDEO') {
        const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
        const node = range && range.startContainer;
        if (node && node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent;
          let start = range.startOffset; let end = range.startOffset;
          while (start > 0 && !/\s/.test(text[start - 1])) start--;
          while (end < text.length && !/\s/.test(text[end])) end++;
          if (end > start) {
            const word = document.createRange();
            word.setStart(node, start); word.setEnd(node, end);
            const span = document.createElement('span');
            span.setAttribute('data-manual-blur', '1');
            span.setAttribute('data-blur-span', '1');
            try { word.surroundContents(span); reflect(); return; } catch { /* element fallback */ }
          }
        }
      }
      e.target.setAttribute('data-manual-blur', '1');
      reflect();
    }, true);

    // Keep treatment fresh as pages re-render: newly added subtrees
    // only (lazy grids, infinite scroll, route changes, players),
    // batched into one animation frame so scrolling stays smooth.
    // The html mask class hides real media until the swap lands, so
    // there is no flash of unprotected content between paint and swap.
    let pendingRoots = [];
    let pendingFrame = 0;
    const scheduleTreat = (roots) => {
      pendingRoots.push(...roots);
      if (pendingFrame) return;
      const run = () => {
        pendingFrame = 0;
        const batch = dedupeRoots(pendingRoots);
        pendingRoots = [];
        if (active()) reflect(false, batch.length ? batch : undefined);
      };
      // rAF lands before the next paint; the timeout covers a
      // backgrounded tab where rAF is paused (mask hides media anyway).
      pendingFrame = requestAnimationFrame(run);
      setTimeout(() => { if (pendingFrame) { cancelAnimationFrame(pendingFrame); run(); } }, 120);
    };
    new MutationObserver((records) => {
      if (!active()) return;
      const roots = [];
      records.forEach((rec) => {
        if (rec.type === 'attributes' || rec.type === 'characterData') {
          const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
          if (t && !t.closest('[data-screenshot-hide="1"]')) roots.push(t);
          return;
        }
        rec.addedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          if (n.hasAttribute('data-privacy-placeholder') || n.closest('[data-screenshot-hide="1"]')) return;
          roots.push(n);
        });
      });
      if (roots.length) scheduleTreat(roots);
    }).observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['src', 'poster'],
    });
    window.addEventListener('hashchange', () => {
      if (active()) scheduleTreat([document.getElementById('view') || document.body]);
    });

    document.body.append(fab, panel, pill);
    applyFabPos(); // lift clear of the player footer if it is already open
    // 3.2.2 restore API for the System card: the panel, the show/hide
    // switch and the position reset must all work with no FAB on screen.
    api.openPanel = () => { panel.hidden = false; reflect(); return true; };
    api.fabHidden = () => !!cfg.fabHidden;
    api.setFabHidden = (hidden) => {
      cfg.fabHidden = !!hidden;
      save();
      reflect(true); // panel deliberately left as-is when hiding
      if (deps && deps.toast) deps.toast(cfg.fabHidden
        ? 'Screenshot button hidden - restore it in System > Privacy & screenshot, or menu Privacy'
        : 'Screenshot button shown');
      return cfg.fabHidden;
    };
    api.resetFabPos = () => {
      cfg.fabPos = null;
      save();
      applyFabPos();
      reflect();
      if (deps && deps.toast) deps.toast('Screenshot icon position reset');
      return true;
    };
    const sideBtn = document.querySelector('#privacyOpen');
    if (sideBtn) sideBtn.addEventListener('click', () => api.openPanel());
    live = !!cfg.liveOn; // persisted: reload during a demo stays protected
    reflect(true);
  }

  api.init = init;
})(typeof module !== 'undefined' ? module : undefined);
