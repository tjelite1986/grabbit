'use strict';
// Grabbit 3.1 P8: Review Center view model.
//
// Pure shaping only: this file fetches nothing, stores nothing and makes no
// classification decision. hub.js loads the existing payloads
// (/api/hub/review, /groups, /creators, /items) and posts decisions to the
// existing classify endpoints with exactly their old semantics: audience is
// 'general' or 'adult', 18+ is final, a General-source suggestion still
// needs the owner's explicit confirm. There is no 'refused' classification:
// refused is a delivery outcome on items, and the Refused-only filter is
// off by default (P8 pin).
//
// Audience rule: everything in this queue is unclassified ('unknown') and
// is labelled unclassified, never general. Latest-decision entries for an
// 18+ decision carry a count, never names, so no 18+ name reaches a
// general context through this page's summary. Item pictures stay hidden
// until classified: the thumbnail route gates unknown items behind the
// confirmed 18+ view, which Review is not, so the card shows a labelled
// placeholder instead of asking for the picture.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  const TYPES = ['all', 'creators', 'items'];

  // Filter defaults. refusedOnly is NOT pre-checked: the queue opens on
  // everything unclassified, and narrowing to refused items is the
  // owner's choice each visit.
  function defaultFilters() {
    return { type: 'all', source: '', refusedOnly: false, q: '' };
  }
  function normaliseFilters(f) {
    const d = defaultFilters();
    const src = f && typeof f === 'object' ? f : {};
    return {
      type: TYPES.includes(src.type) ? src.type : d.type,
      source: typeof src.source === 'string' ? src.source : '',
      refusedOnly: src.refusedOnly === true,
      q: typeof src.q === 'string' ? src.q : '',
    };
  }
  const filtersActive = (f) => {
    const n = normaliseFilters(f);
    return n.type !== 'all' || Boolean(n.source) || n.refusedOnly || Boolean(n.q.trim());
  };

  // Only the three known audiences exist; anything else is unclassified,
  // never softened to general.
  const normaliseAudience = (a) => (a === 'adult' || a === 'general' ? a : 'unknown');
  const audienceLabel = (a) => {
    const aud = normaliseAudience(a);
    return aud === 'adult' ? '18+' : aud === 'general' ? 'general' : 'unclassified';
  };

  const countOrNull = (v) => (Number.isFinite(v) && v >= 0 ? v : null);

  // The queue summary from GET /api/hub/review, with the nav-counter
  // consistency check: the dashboard/nav review counter is
  // creatorsUnclassified from GET /api/hub/nav-counters, computed the same
  // way server-side, so the two numbers must agree. A missing payload is
  // null (unavailable), never a guessed zero.
  function queueSummary(review, counters) {
    const creators = review && review.creators ? countOrNull(review.creators.unclassified) : null;
    const items = review && review.items ? review.items : null;
    const counter = counters && Array.isArray(counters.counters)
      ? counters.counters.find((c) => c && c.key === 'review')
      : null;
    const counterValue = counter ? countOrNull(counter.value) : null;
    return {
      creators,
      itemsUnknown: items ? countOrNull(items.unknown) : null,
      itemsRefusedUnknown: items ? countOrNull(items.refusedUnknown) : null,
      counterValue,
      counterMatches: creators == null || counterValue == null ? null : creators === counterValue,
    };
  }

  // 'all-clear' only when the server totals say the whole queue is empty
  // (creators and items) and no filter is narrowing the view; a filtered
  // view with no rows is 'filtered-empty', which must never claim every
  // creator is classified. Unknown totals stay 'unknown'.
  function emptyKind({ summary, filters, creatorTotal, itemTotal } = {}) {
    const s = summary || {};
    if (s.creators === 0 && s.itemsUnknown === 0 && !filtersActive(filters)) return 'all-clear';
    const shown = [creatorTotal, itemTotal].filter((v) => v != null);
    if (shown.length && shown.every((v) => v === 0)) return 'filtered-empty';
    if (s.creators == null && s.itemsUnknown == null && !shown.length) return 'unknown';
    return 'not-empty';
  }

  // Source filter options: creator groups (by site) merged with the
  // unclassified-item site counts, so one select narrows both sections.
  // Counts stay labelled by kind; a site with no creators still lists.
  function sourceOptions(groups, itemSites) {
    const bySite = new Map();
    const row = (site) => {
      if (!bySite.has(site)) bySite.set(site, { site, creators: 0, items: 0 });
      return bySite.get(site);
    };
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const site of (g && g.sites) || []) row(String(site)).creators += Number(g.count) || 0;
    }
    for (const s of Array.isArray(itemSites) ? itemSites : []) {
      if (s && s.site) row(String(s.site)).items += Number(s.count) || 0;
    }
    return [...bySite.values()].sort((a, b) => (b.creators + b.items) - (a.creators + a.items) || a.site.localeCompare(b.site));
  }

  // Query strings for the list endpoints. Creators filter by group (site
  // + delivery history) and, additively in P8, by bare site; items by
  // site. Refused is sent only when on.
  function creatorsQuery({ q = '', group = '', site = '', limit = 50, offset = 0 } = {}) {
    const p = new URLSearchParams({ limit: String(limit), offset: String(offset), q: String(q || ''), group: String(group || '') });
    if (site) p.set('site', String(site));
    return `/api/hub/review/creators?${p}`;
  }
  function itemsQuery(filters, { limit = 50, offset = 0 } = {}) {
    const f = normaliseFilters(filters);
    const p = new URLSearchParams({
      refused: f.refusedOnly ? '1' : '0',
      limit: String(limit),
      offset: String(offset),
      q: f.q,
    });
    if (f.source) p.set('site', f.source);
    return `/api/hub/review/items?${p}`;
  }

  // Classify request bodies, exactly the existing endpoint semantics.
  // Anything that is not 'adult' is not silently general: an unrecognised
  // audience yields null and the caller must not post.
  function classifyBody({ kind, audience, ids, all, q, group, site, refused, expected, reason } = {}) {
    if (audience !== 'general' && audience !== 'adult') return null;
    if (kind === 'items') {
      // Every match: the same filter the item list was fetched with, plus
      // the count the owner saw. No count, no post.
      if (all) {
        if (!Number.isInteger(expected)) return null;
        const body = { audience, all: true, q: String(q || '').trim(), refused: Boolean(refused), expected };
        if (site) body.site = String(site);
        return body;
      }
      if (!Array.isArray(ids) || !ids.length) return null;
      return { audience, ids: ids.slice() };
    }
    if (kind !== 'creators') return null;
    if (all) {
      if (!Number.isFinite(expected)) return null;
      const body = { audience, all: true, q: String(q || ''), group: String(group || ''), expected };
      if (site) body.site = String(site);
      if (reason === 'source-suggestion') {
        if (audience !== 'general') return null;
        body.reason = reason;
      }
      return body;
    }
    if (!Array.isArray(ids) || !ids.length) return null;
    const body = { audience, ids: ids.slice() };
    if (reason === 'source-suggestion') {
      if (audience !== 'general') return null;
      body.reason = reason;
    }
    return body;
  }

  // Why a creator waits, in plain lines for the detail view. Delivery
  // history is history, not a decision, and says so.
  function creatorWhy(p, historyText) {
    const c = p || {};
    const lines = ['Not classified by hand yet, so general apps refuse this creator.'];
    const sites = Array.isArray(c.sites) ? c.sites : [];
    lines.push(sites.length ? `Seen on: ${sites.join(', ')}.` : 'No site recorded for this creator.');
    const accounts = Array.isArray(c.accounts) ? c.accounts : [];
    if (accounts.length) lines.push(`${accounts.length} linked account${accounts.length === 1 ? '' : 's'}.`);
    if (historyText) lines.push(`Files were delivered before to ${historyText}; delivered before is not a classification.`);
    if (c.suggestion) lines.push(`Suggested: General (${c.suggestion.reason || 'General source'}). A suggestion never applies itself.`);
    return lines;
  }

  // Why an item waits. A refusal is the general app's answer, kept with
  // its detail; without one the item simply has no hand classification.
  function itemWhy(r) {
    const it = r || {};
    const lines = [];
    if (it.last_refusal) lines.push(`Refused by a general app: ${it.last_refusal}`);
    else if (Number(it.refusals) > 0) lines.push('Refused by a general app.');
    else lines.push('No hand classification yet; imported from the download registry or saved without one.');
    if (it.site) lines.push(`Source: ${it.site}.`);
    if (it.creator) lines.push(`Creator: ${it.creator} (the item is classified on its own; its creator is a separate decision).`);
    lines.push('Picture hidden until classified.');
    return lines;
  }

  // One latest-decision entry, shaped for display. Server entries come
  // from the profile classify log (creators); session entries are made by
  // hub.js after a decision in this visit and labelled as such by the
  // caller. 18+ entries never carry names.
  function decisionEntry(e) {
    const src = e && typeof e === 'object' ? e : {};
    const audience = normaliseAudience(src.audience);
    if (audience === 'unknown') return null;
    const names = audience === 'adult' ? [] : (Array.isArray(src.names) ? src.names.map(String).filter(Boolean).slice(0, 5) : []);
    const count = Number.isFinite(src.count) ? src.count : names.length;
    if (!count) return null;
    return {
      at: Number(src.at) || null,
      kind: src.kind === 'items' ? 'items' : 'creators',
      audience,
      label: audienceLabel(audience),
      reason: src.reason === 'source-suggestion' ? 'source-suggestion' : 'hand',
      count,
      names,
      more: Math.max(0, count - names.length),
      session: src.session === true,
    };
  }
  function decisionText(e) {
    const d = decisionEntry(e);
    if (!d) return '';
    const what = d.kind === 'items' ? 'item' : 'creator';
    const head = `${d.count} ${what}${d.count === 1 ? '' : 's'} -> ${d.label}`;
    const named = d.names.length ? `: ${d.names.join(', ')}${d.more ? ` and ${d.more} more` : ''}` : '';
    const why = d.reason === 'source-suggestion' ? ' (confirmed General-source suggestion)' : '';
    return `${head}${named}${why}`;
  }

  // Keyboard flow on a focused queue card. Typing in a field never
  // classifies anything.
  function keyboardAction(key, { typing = false } = {}) {
    if (typing) return null;
    switch (String(key || '').toLowerCase()) {
      case 'g': return 'general';
      case 'a': return 'adult';
      case ' ': return 'toggle';
      case 'j': case 'arrowdown': return 'next';
      case 'k': case 'arrowup': return 'prev';
      case 'd': return 'details';
      default: return null;
    }
  }
  // Advance-after-decision: the next card to focus once the current one
  // leaves the queue, or the previous at the end, or null when empty.
  function nextFocusId(ids, currentId, dir = 1) {
    const list = Array.isArray(ids) ? ids : [];
    if (!list.length) return null;
    const at = list.indexOf(currentId);
    if (at < 0) return list[0];
    const next = list[at + dir];
    if (next != null) return next;
    return dir > 0 ? (list[at - 1] != null ? list[at - 1] : null) : null;
  }

  // Honest window label: server total vs the loaded page.
  function windowNote({ shown, total, filtered } = {}) {
    if (!Number.isFinite(total)) return '';
    if (!Number.isFinite(shown) || shown >= total) return `${total} in total (server count)`;
    return `showing ${shown} of ${total}${filtered ? ' matching' : ''} (server count)`;
  }

  const api = {
    TYPES, defaultFilters, normaliseFilters, filtersActive,
    normaliseAudience, audienceLabel, queueSummary, emptyKind,
    sourceOptions, creatorsQuery, itemsQuery, classifyBody,
    creatorWhy, itemWhy, decisionEntry, decisionText,
    keyboardAction, nextFocusId, windowNote,
  };
  root.GrabbitReview = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
