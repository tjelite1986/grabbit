'use strict';
// Grabbit 3.1 P7: Metadata & Tags Workbench view model.
//
// Pure shaping only: this file fetches nothing, stores nothing and makes no
// audience or classification decision. hub.js loads the existing payloads
// (/api/hub/meta, /api/hub/meta/tags, /api/hub/meta/:id) scoped to the one
// audience the owner picked and passes them in.
//
// Audience rule: the workbench shows exactly one audience at a time and
// opens on General. An 18+ or unclassified item's title, thumbnail and tags
// reach this page only when the owner explicitly picks that audience; the
// shaping below drops any row whose audience does not match the picked one
// (defence in depth behind the server filter) and never adds the adult
// thumbnail parameter in the general view.
//
// Suggestions are deterministic and local: caption hashtags that are not on
// the item yet, plus the compact (separator-free) form of a site/hashtag tag
// that is not on the item yet. A tag already on the item in any origin is
// never re-suggested: the existing tag endpoint refuses to add it again as a
// user tag ("already a site tag"), so suggesting it would be a dead button.
// Nothing is auto-applied and nothing leaves the browser to derive them.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  const AUDIENCES = ['general', 'adult', 'unknown'];
  // Anything unrecognised opens the general view, never a mixed one.
  const audienceScope = (value) => (AUDIENCES.includes(value) ? value : 'general');
  const visibleInAudience = (item, audience) =>
    Boolean(item) && item.audience === audienceScope(audience);

  // The audience-safe thumbnail route: the server gates the picture by the
  // item's own audience. This builds only the base address; hub.js adds the
  // adult-view parameter through its one H4 helper, and only while the
  // Metadata page's confirmed 18+ view is open.
  function thumbUrl(item) {
    if (!item || !item.key) return null;
    return `/api/library/thumb?key=${encodeURIComponent(item.key)}`;
  }

  // Mirrors source-meta.tagNorm: NFKC-folded, lower-cased, leading '#'
  // dropped, whitespace collapsed. Words are never joined here.
  function normTag(value) {
    return String(value == null ? '' : value)
      .normalize('NFKC')
      .replace(/^[\s#]+/u, '')
      .replace(/\s+/gu, ' ')
      .trim()
      .toLocaleLowerCase('und');
  }
  // The separator-free form: "stand-up comedy" -> "standupcomedy".
  const compactTag = (value) => normTag(value).replace(/[^\p{L}\p{N}_]+/gu, '');

  const HASHTAG_RE = /#([\p{L}\p{N}_]{1,100})/gu;
  function captionHashtags(text) {
    const out = [];
    const seen = new Set();
    for (const m of String(text || '').matchAll(HASHTAG_RE)) {
      const norm = normTag(m[1]);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push({ label: m[1], norm });
    }
    return out;
  }

  const appliedNorms = (item) => {
    const all = (item && item.tags && item.tags.all) || [];
    return new Set(all.map((t) => t.norm || normTag(t.label)).filter(Boolean));
  };
  const userTags = (item) => ((item && item.tags && item.tags.all) || [])
    .filter((t) => (t.origins || []).includes('user'));

  // One-click suggestions for one item. `dismissed` is a Set of norms the
  // owner dismissed this session (hub.js keeps it; it is never persisted).
  function suggestions(item, dismissed) {
    if (!item) return [];
    const applied = appliedNorms(item);
    const gone = dismissed instanceof Set ? dismissed : new Set(dismissed || []);
    const out = [];
    const seen = new Set();
    const offer = (label, norm, from) => {
      if (!norm || norm.length < 2 || applied.has(norm) || gone.has(norm) || seen.has(norm)) return;
      seen.add(norm);
      out.push({ label, norm, from });
    };
    // Caption hashtags the item does not carry yet (e.g. a caption captured
    // before hashtag parsing, or one the source record kept without tags).
    for (const t of captionHashtags(item.caption || item.description || '')) {
      offer(t.label, t.norm, 'caption hashtag');
    }
    // Compact forms of the site/hashtag tags already on the item. The tag
    // itself is applied, so it is not re-suggested; its separator-free
    // spelling is a different tag the owner may want as their own.
    for (const t of (item.tags && item.tags.all) || []) {
      const origins = t.origins || [];
      if (t.kind === 'category' || (!origins.includes('site') && !origins.includes('caption'))) continue;
      const compact = compactTag(t.label);
      if (compact && compact !== (t.norm || normTag(t.label)) && !/^\d+$/.test(compact)) {
        offer(compact, compact, origins.includes('site') ? `from site tag "${t.label}"` : `from hashtag "${t.label}"`);
      }
    }
    return out.slice(0, 8);
  }

  // Hide a trailing site ID for display only; the full title stays in the
  // data, the detail view and the hover text. Conservative on purpose: a
  // bracketed ID, or a separated ID of at least 8 characters containing a
  // digit. A plain trailing year or part number is left alone.
  function displayTitle(title) {
    const full = String(title || '');
    const trimmed = full.trim();
    const bracket = /^(.*?)[\s_-]*[[(]([A-Za-z0-9_-]{6,})[\])]\s*$/.exec(trimmed);
    if (bracket && /\d/.test(bracket[2]) && bracket[1].trim()) {
      return { display: bracket[1].trim(), full, hiddenId: bracket[2] };
    }
    const separated = /^(.*?)\s*[-–—|·:]\s*([A-Za-z0-9_-]{8,})\s*$/.exec(trimmed);
    if (separated && /\d/.test(separated[2]) && separated[1].trim()) {
      return { display: separated[1].trim(), full, hiddenId: separated[2] };
    }
    const underscored = /^(.*?)_(\d{6,})\s*$/.exec(trimmed);
    if (underscored && underscored[1].trim()) {
      return { display: underscored[1].trim(), full, hiddenId: underscored[2] };
    }
    return { display: trimmed, full, hiddenId: null };
  }

  const captionExcerpt = (text, max = 180) => {
    const s = String(text || '').replace(/\s+/gu, ' ').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
  };

  // Triage filters. All but "has-suggestions" are server filters with server
  // counts (scoped to the picked audience by /api/hub/meta). Suggestions are
  // derived in the browser, so that count can only ever be the loaded
  // window's count and is labelled as such, never presented as a total.
  const FILTERS = [
    { id: 'needs-tags', label: 'Needs tags', countKey: 'needsUserTags', scope: 'server' },
    { id: 'needs-caption', label: 'Needs caption', countKey: 'needsCaption', scope: 'server' },
    { id: 'has-suggestions', label: 'Has suggestions', countKey: null, scope: 'loaded' },
    { id: 'edited', label: 'Edited', countKey: 'edited', scope: 'server' },
    { id: 'all', label: 'All', countKey: 'items', scope: 'server' },
  ];
  const isFilter = (id) => FILTERS.some((f) => f.id === id);

  // Extra /api/hub/meta parameters a filter adds. "Has suggestions" adds
  // none: the loaded page is filtered in the browser and labelled a window.
  function filterParams(id) {
    if (id === 'needs-tags') return { tagged: 'no-user' };
    if (id === 'needs-caption') return { caption: 'none' };
    if (id === 'edited') return { edited: '1' };
    return {};
  }

  function matchesFilter(item, id, dismissed) {
    if (!item) return false;
    if (id === 'needs-tags') return userTags(item).length === 0;
    if (id === 'needs-caption') return !item.hasDescription && !String(item.caption || '').trim();
    if (id === 'has-suggestions') return suggestions(item, dismissed).length > 0;
    if (id === 'edited') return Number(item.metaRev) > 0;
    return true;
  }

  // Chip rows with honest counts: a server count the payload did not give
  // stays null (rendered without a number), never a guessed zero.
  function filterChips(counts, loadedItems, dismissedFor) {
    const c = counts && typeof counts === 'object' ? counts : {};
    const loaded = Array.isArray(loadedItems) ? loadedItems : [];
    return FILTERS.map((f) => {
      if (f.scope === 'loaded') {
        const n = loaded.filter((it) => matchesFilter(it, f.id, dismissedFor ? dismissedFor(it) : null)).length;
        return { ...f, count: n, countLabel: `${n} in loaded window` };
      }
      const raw = c[f.countKey];
      const n = Number.isFinite(Number(raw)) && raw != null ? Number(raw) : null;
      return { ...f, count: n, countLabel: n == null ? null : String(n) };
    });
  }

  // Row tag groups: your tags visible, site/hashtag tags collapsed behind
  // one disclosure. A tag with several origins shows once, in the first
  // group that claims it (yours first, so it stays removable).
  function tagGroups(item) {
    const groups = { user: [], site: [], caption: [], categories: [] };
    for (const t of (item && item.tags && item.tags.all) || []) {
      const origins = t.origins || [];
      if (origins.includes('user')) groups.user.push(t);
      else if (t.kind === 'category') groups.categories.push(t);
      else if (origins.includes('site')) groups.site.push(t);
      else if (origins.includes('caption')) groups.caption.push(t);
      else groups.site.push(t);
    }
    return groups;
  }

  // Tag cloud grouped user / site / hashtag. Each tag shows once, under the
  // first origin that claims it; its full origins stay in the title text.
  function cloudGroups(tags) {
    const groups = [
      { id: 'user', label: 'Your tags', tags: [] },
      { id: 'site', label: 'Site tags', tags: [] },
      { id: 'caption', label: 'Hashtags', tags: [] },
    ];
    for (const t of Array.isArray(tags) ? tags : []) {
      const origins = t.origins || [];
      const g = origins.includes('user') ? groups[0]
        : origins.includes('caption') && !origins.includes('site') ? groups[2]
          : groups[1];
      g.tags.push(t);
    }
    return groups;
  }

  function editDistance(a, b, cap) {
    if (Math.abs(a.length - b.length) > cap) return cap + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let best = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < best) best = cur[j];
      }
      if (best > cap) return cap + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  // Similar-tag pairs for display only. There is no tag-merge endpoint (site
  // and caption tags cannot be rewritten at all), so these are never merged
  // from here; hub.js labels them as suggestions with that gap stated.
  function similarTags(tags, max = 12) {
    const list = (Array.isArray(tags) ? tags : [])
      .map((t) => ({ label: t.label, norm: t.norm || normTag(t.label), items: Number(t.items) || 0 }))
      .filter((t) => t.norm.length >= 3);
    const out = [];
    for (let i = 0; i < list.length && out.length < max; i++) {
      for (let j = i + 1; j < list.length && out.length < max; j++) {
        const a = list[i];
        const b = list[j];
        if (a.norm === b.norm) continue;
        const compactSame = compactTag(a.norm) === compactTag(b.norm);
        const near = a.norm.length >= 5 && b.norm.length >= 5 && editDistance(a.norm, b.norm, 1) === 1;
        const prefix = Math.min(a.norm.length, b.norm.length) >= 4
          && (a.norm.startsWith(b.norm) || b.norm.startsWith(a.norm))
          && Math.abs(a.norm.length - b.norm.length) <= 3;
        if (!compactSame && !near && !prefix) continue;
        out.push({
          a, b,
          reason: compactSame ? 'same tag with different separators'
            : near ? 'one letter apart' : 'one is a prefix of the other',
        });
      }
    }
    return out;
  }

  // Keyboard triage: after tagging, the next row to focus, or null at the
  // end of the loaded window.
  function nextRowId(ids, currentId) {
    const list = Array.isArray(ids) ? ids : [];
    const at = list.indexOf(currentId);
    if (at < 0) return list.length ? list[0] : null;
    return at + 1 < list.length ? list[at + 1] : null;
  }

  const api = {
    AUDIENCES, audienceScope, visibleInAudience, thumbUrl,
    normTag, compactTag, captionHashtags, suggestions,
    displayTitle, captionExcerpt,
    FILTERS, isFilter, filterParams, matchesFilter, filterChips,
    tagGroups, cloudGroups, similarTags, nextRowId,
  };
  root.GrabbitMetadata = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
