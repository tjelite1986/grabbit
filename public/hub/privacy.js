'use strict';
// Grabbit 3.1.8: Privacy mode + screenshot studio.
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
  const MODES = ['visible', 'full', 'region', 'element'];
  const STYLES = ['blur', 'pixelate', 'redact'];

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
    };
  }

  function applyPreset(current, name) {
    const p = PRESETS[name];
    if (!p) return current;
    if (name === 'custom') return { ...current, preset: 'custom' };
    return { ...current, preset: name, blurMedia: p.blurMedia, blurNames: p.blurNames, blurCounts: p.blurCounts,
      placeholder: p.placeholder, hideBadges: p.hideBadges, scrubIds: p.scrubIds, feedLimit: p.feedLimit };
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
  // Context (tile/section class + nearby text) beats the bare tag.
  function mediaKind(tag, className, context) {
    const c = `${className || ''} ${context || ''}`.toLowerCase();
    if (/avatar|profile-pic|person|creator-face/.test(c)) return 'avatar';
    if (/audiobook|\bbook\b|stories|story-cover|chapter/.test(c)) return 'book';
    if (/music|song|album|artist|audio-cover|track/.test(c)) return 'music';
    if (/film|movie|adflix|poster/.test(c)) return 'film';
    if (tag === 'VIDEO' || /video|clip|reel|short/.test(c)) return 'video';
    return 'image';
  }
  const PH_LABELS = { image: 'Photo', video: 'Video', music: 'Song', book: 'Audiobook', avatar: 'Creator', film: 'Film' };
  function placeholderLabel(kind, duration) {
    const base = PH_LABELS[kind] || 'Photo';
    return duration ? `${base} ${duration}` : base;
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

  const api = { KEY_V2, KEY_V1, PRESETS, MODES, STYLES, PH_KINDS, PH_STYLES, settings, applyPreset, normalizeRegion, capturePlan, cropRect, filename, classify, mediaKind, placeholderLabel, limitPlan, scrubText };
  root.GrabbitPrivacy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  // --- Browser studio ------------------------------------------------------
  let deps = null;
  let on = false;
  let picker = false;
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

  function markAuto() {
    document.querySelectorAll('[data-privacy-auto]').forEach((n) => n.removeAttribute('data-privacy-auto'));
    if (!on || (!cfg.blurNames && !cfg.blurCounts)) return;
    const scope = document.querySelector('.app') || document.body;
    scope.querySelectorAll('span,strong,b,small,p,h1,h2,h3,figcaption,td,li,a,div').forEach((n) => {
      if (n.closest('[data-screenshot-hide="1"]') || n.children.length > 2) return;
      const kind = classify(n.className && n.className.baseVal !== undefined ? '' : n.className, n.children.length ? '' : n.textContent);
      if (kind === 'name' && cfg.blurNames) n.setAttribute('data-privacy-auto', 'name');
      if (kind === 'count' && cfg.blurCounts) n.setAttribute('data-privacy-auto', 'count');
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
  let phSwaps = [];
  function restorePlaceholders() {
    phSwaps.forEach(([ph, orig]) => { if (ph.isConnected) ph.replaceWith(orig); });
    phSwaps = [];
  }
  function applyPlaceholders() {
    restorePlaceholders();
    if (!on || !cfg.placeholder) return;
    const scope = document.querySelector('.app') || document.body;
    scope.querySelectorAll('img:not([data-no-blur]), video:not([data-no-blur]), [data-media-bg]').forEach((node) => {
      if (node.closest('[data-screenshot-hide="1"]')) return;
      const tile = node.closest('[class*="tile"],[class*="card"],[class*="row"],li,a,figure') || node.parentElement;
      const ctx = `${tile ? tile.className : ''} ${node.getAttribute('data-kind') || ''}`;
      const kind = mediaKind(node.tagName, node.className && node.className.baseVal !== undefined ? '' : node.className, ctx);
      if (cfg.phTypes[kind] === false) return;
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const dur = tile ? (tile.textContent.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/) || [])[0] : null;
      const ph = document.createElement('div');
      ph.className = `${typeof node.className === 'string' ? node.className : ''} privacy-placeholder ph-${kind} ph-style-${cfg.phStyle}`;
      ph.setAttribute('data-privacy-placeholder', kind);
      ph.style.cssText = `width:${r.width}px;height:${r.height}px;flex:none;`;
      ph.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${PH_ICONS[kind]}</svg>`
        + (cfg.phLabel && r.width >= 72 && r.height >= 56 ? `<span>${placeholderLabel(kind, kind === 'video' || kind === 'film' ? dur : null)}</span>` : '');
      node.replaceWith(ph);
      phSwaps.push([ph, node]);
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

  // Scrub raw ids/handles in text during capture only; restored after.
  function scrubScope(scope) {
    if (!cfg.scrubIds) return () => {};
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

  function reflect() {
    document.body.classList.toggle('privacy-on', on);
    document.body.classList.toggle('privacy-blur-media', on && cfg.blurMedia);
    document.body.classList.toggle('privacy-style-redact', on && cfg.blurStyle === 'redact');
    document.body.style.setProperty('--privacy-blur', `${cfg.blurStrength}px`);
    document.body.classList.toggle('privacy-hide-badges', on && cfg.hideBadges);
    markAuto();
    applyPlaceholders();
    if (deps && deps.reflectPanel) deps.reflectPanel();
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

  async function renderNode(node) {
    const tool = await loadTool();
    const rect = node.getBoundingClientRect();
    const width = Math.ceil(Math.max(node.scrollWidth, rect.width));
    const height = Math.ceil(Math.max(node.scrollHeight, rect.height));
    const plan = capturePlan(width, height, cfg.scale);
    if (plan.note) deps.toast(plan.note);
    const placeholder = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="100%" height="100%" fill="#241f3d"/></svg>');
    const canvas = await tool.toCanvas(node, {
      width: plan.width, height: plan.height,
      canvasWidth: plan.canvasWidth, canvasHeight: plan.canvasHeight,
      pixelRatio: 1, backgroundColor: '#0b0a14', cacheBust: false,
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

  // The actual capture. Full/visible/region share one expanded-layout
  // render; element renders just that element.
  async function capture(mode, extra) {
    const app = document.querySelector('.app');
    const view = document.getElementById('view');
    let node = cfg.includeNav ? app : (document.querySelector('.main') || view);
    if (mode === 'element') node = extra;
    if (!node) throw new Error('Nothing to capture here');
    const wasOn = on;
    on = true; // capture always honours the privacy settings
    reflect();
    document.body.classList.add('screenshotting', 'capture-expand');
    const unlimit = limitFeeds(node);
    const unscrub = scrubScope(node);
    const unfreeze = cfg.placeholder ? () => {} : freezeVideos(node);
    try {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const { canvas, plan, pageX, pageY } = await renderNode(node);
      let out = canvas;
      if (mode !== 'full' && mode !== 'element') {
        const viewRect = mode === 'region' ? extra
          : { x: window.scrollX, y: window.scrollY, width: window.innerWidth, height: window.innerHeight };
        out = cropCanvas(canvas, cropRect(viewRect, { x: pageX, y: pageY }, plan.scale));
      }
      if (cfg.maxHeight && out.height > cfg.maxHeight * plan.scale) {
        out = cropCanvas(out, { x: 0, y: 0, width: out.width, height: Math.round(cfg.maxHeight * plan.scale) });
        deps.toast(`Capture height capped at ${cfg.maxHeight}px`);
      }
      return drawWatermark(out);
    } finally {
      unfreeze(); unscrub(); unlimit();
      document.body.classList.remove('screenshotting', 'capture-expand');
      on = wasOn; reflect();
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
    if (!on) return deps.toast('Turn privacy mode on first');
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
      'aria-label': 'Privacy and screenshot', title: 'Privacy mode (drag to move, long-press to capture)',
    });
    fab.append(deps.icon('shield'));
    if (cfg.fabPos) { fab.style.left = `${cfg.fabPos.x}px`; fab.style.top = `${cfg.fabPos.y}px`; fab.style.bottom = 'auto'; }

    const check = (label, get, set, sub) => {
      const box = el('input', { type: 'checkbox', 'aria-label': label });
      box.addEventListener('change', () => { set(box.checked); save(); reflect(); });
      const row = el('div', { class: sub ? 'shotrow sub' : 'shotrow' }, el('span', null, label), box);
      row._sync = () => { box.checked = get(); };
      return row;
    };
    const seg = (label, options, get, set) => {
      const wrap = el('span', { class: 'shotseg' });
      const btns = options.map(([value, text]) => {
        const b = el('button', { type: 'button', onclick: () => { set(value); save(); reflect(); } }, text);
        b._value = value;
        wrap.append(b);
        return b;
      });
      const row = el('div', { class: 'shotrow sub' }, el('span', null, label), wrap);
      row._sync = () => btns.forEach((b) => b.classList.toggle('on', b._value === get()));
      return row;
    };

    const master = el('input', { type: 'checkbox', 'aria-label': 'Privacy master toggle' });
    master.addEventListener('change', () => { on = master.checked; if (!on) picker = false; reflect(); });
    const presetSel = el('select', { class: 'shotselect', 'aria-label': 'Privacy preset' },
      ...Object.entries(PRESETS).map(([v, p]) => el('option', { value: v }, p.label)));
    presetSel.addEventListener('change', () => { cfg = applyPreset(cfg, presetSel.value); save(); reflect(); });
    const strength = el('input', { type: 'range', min: '4', max: '24', step: '1', 'aria-label': 'Blur strength' });
    strength.addEventListener('input', () => { cfg.blurStrength = Number(strength.value); save(); reflect(); });
    const manualRow = el('div', { class: 'shotrow', hidden: true },
      el('span', { class: 'shotmanual' }, ''),
      el('button', {
        class: 'shotbtn', type: 'button',
        onclick: () => { document.querySelectorAll('[data-manual-blur]').forEach((n) => n.removeAttribute('data-manual-blur')); reflect(); },
      }, 'Clear'));
    const custom = () => { cfg.preset = 'custom'; };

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
      check('Floating button', () => !cfg.fabHidden, (v) => { cfg.fabHidden = !v; }),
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
      el('p', { class: 'shotnote' }, 'Privacy mode hides what is on screen only; it does not change the General/18+ view. Long-press the shield for a quick visible capture. Alt+Shift+S captures, Alt+Shift+P toggles this panel.'));
    panel.querySelector('h3').prepend(deps.icon('shield'));

    deps.reflectPanel = () => {
      fab.hidden = cfg.fabHidden;
      if (cfg.fabHidden) panel.hidden = true;
      fab.classList.toggle('on', on);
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
        runCapture('visible');
      }, 550) };
      fab.setPointerCapture(e.pointerId);
    });
    fab.addEventListener('pointermove', (e) => {
      if (!press) return;
      if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) > 8) {
        press.moved = true;
        clearTimeout(press.timer);
        const x = Math.max(0, Math.min(window.innerWidth - 44, e.clientX - 19));
        const y = Math.max(0, Math.min(window.innerHeight - 44, e.clientY - 19));
        fab.style.left = `${x}px`; fab.style.top = `${y}px`; fab.style.bottom = 'auto';
        cfg.fabPos = { x, y };
      }
    });
    let lastPointerToggle = 0;
    fab.addEventListener('pointerup', () => {
      if (!press) return;
      clearTimeout(press.timer);
      if (press.moved) save();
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
    });

    // Tap to blur (word or whole element), as before.
    document.addEventListener('click', (e) => {
      if (!on || !picker) return;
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

    // Keep auto-blur marking fresh as pages re-render.
    let markTimer = null;
    new MutationObserver(() => {
      if (!on) return;
      clearTimeout(markTimer);
      markTimer = setTimeout(() => { markAuto(); applyPlaceholders(); }, 250);
    }).observe(document.getElementById('view') || document.body, { childList: true, subtree: true });

    document.body.append(fab, panel);
    const sideBtn = document.querySelector('#privacyOpen');
    if (sideBtn) sideBtn.addEventListener('click', () => { panel.hidden = false; fab.classList.add('open'); reflect(); });
    reflect();
  }

  api.init = init;
})(typeof module !== 'undefined' ? module : undefined);
