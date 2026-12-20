'use strict';
// Grabbit 3.1 P2: Dashboard Action Center view model.
//
// Pure shaping only: this file fetches nothing, stores nothing and makes no
// audience or classification decision. hub.js loads the counters payload
// (the general view, like every other dashboard number) and passes it in;
// the cards below carry exactly the labels, hrefs and values the payload
// reported. An unavailable counter stays unavailable (value null), never a
// guessed zero, and a general-view payload carries no 18+ count to show:
// adult breakdown entries are null there and are dropped, not rendered.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;

  // The four counters, in the order the dashboard shows them (the approved
  // mockup's order). label/href are fallbacks for the loading and error
  // states only; a loaded payload's own label and href win.
  const COUNTERS = [
    { key: 'new-sources', label: 'New sources awaiting a decision', href: '#/settings', action: 'Decide', clear: 'No new sources waiting for a routing decision' },
    { key: 'duplicates', label: 'Duplicate groups', href: '#/duplicates', action: 'Open Duplicates', clear: 'No duplicate groups open' },
    { key: 'review', label: 'Review pending', href: '#/review', action: 'Open Review', clear: 'All creators classified' },
    { key: 'failed-retry', label: 'Failed / retry', href: '#/queue', action: 'Open Queue', clear: 'No failed jobs, retry queue empty' },
  ];

  const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
  // A counter href is a hub page address; anything else falls back.
  const safeHref = (href, fallback) => (/^#\/[a-z-]*$/.test(String(href || '')) ? String(href) : fallback);

  // One breakdown entry, labelled. Null (the general view's adult entry) and
  // missing values render nothing at all.
  function part(label, value) {
    return isCount(value) ? `${label}: ${value}` : null;
  }
  function breakdownText(b) {
    if (!b || typeof b !== 'object') return null;
    const bits = [part('general', b.general), part('unclassified', b.unknown), part('18+', b.adult)].filter(Boolean);
    return bits.length ? bits.join(' · ') : null;
  }

  // The descriptive line under a card's number, from the payload's detail.
  function detailText(key, counter) {
    const d = (counter && counter.detail) || {};
    if (key === 'duplicates') return breakdownText(d.openGroups);
    if (key === 'failed-retry') {
      const failed = breakdownText(d.failedJobs);
      const retry = breakdownText(d.retryQueued);
      const bits = [failed ? `failed (${failed})` : null, retry ? `retry queue (${retry})` : null].filter(Boolean);
      return bits.length ? bits.join(' · ') : null;
    }
    if (key === 'review') return 'creators waiting to be classified';
    if (key === 'new-sources') return 'detected sources with no routing rule yet';
    return null;
  }

  // payload: the counters response, null while loading, or { error: true }
  // when the load failed. Returns { state, allClear, cards } where state is
  // 'loading' | 'error' | 'ready' and each card is
  // { key, label, href, value, valueText, state, text, action } with card
  // state 'hot' | 'clear' | 'unavailable' | 'loading'.
  function counterCards(payload) {
    const loading = !payload;
    const failed = !loading && (payload.error === true || !Array.isArray(payload.counters));
    const byKey = new Map();
    if (!loading && !failed) {
      for (const c of payload.counters) if (c && c.key) byKey.set(c.key, c);
    }
    const cards = COUNTERS.map((spec) => {
      const c = byKey.get(spec.key) || null;
      const label = (c && typeof c.label === 'string' && c.label) || spec.label;
      const href = safeHref(c && c.href, spec.href);
      if (loading) {
        return { key: spec.key, label, href, value: null, valueText: '…', state: 'loading', text: 'Loading…', action: spec.action };
      }
      if (failed || !c || c.unavailable === true || !isCount(c.value)) {
        return { key: spec.key, label, href, value: null, valueText: '—', state: 'unavailable', text: 'Count unavailable right now', action: spec.action };
      }
      const hot = c.value > 0;
      return {
        key: spec.key,
        label,
        href,
        value: c.value,
        valueText: String(c.value),
        state: hot ? 'hot' : 'clear',
        text: hot ? detailText(spec.key, c) || spec.label : spec.clear,
        action: hot ? spec.action : 'Open',
      };
    });
    return {
      state: loading ? 'loading' : failed ? 'error' : 'ready',
      view: (!loading && !failed && payload.view) || null,
      allClear: cards.every((c) => c.state === 'clear'),
      cards,
    };
  }

  // The nav badge for one counter key: its value, '?' when the payload says
  // unavailable, or null before the first load (no badge, no fake zero).
  function counterBadge(payload, key) {
    if (!payload || payload.error === true || !Array.isArray(payload.counters)) return null;
    const c = payload.counters.find((x) => x && x.key === key);
    if (!c) return null;
    if (c.unavailable === true || !isCount(c.value)) return '?';
    return c.value;
  }

  // Sidebar grouping (P2): every existing page keeps its route id and href;
  // the groups only order and head the list. The 18+ pages stay under their
  // own heading inside Library. System points at the existing Conversion,
  // Distribution and Settings pages until P3 builds the System page.
  const NAV_SECTIONS = ['Library', 'Manage', 'System'];
  const NAV_SECTION_OF = {
    media: 'Library',
    library: 'Library',
    tikshortis: 'Library',
    social: 'Library',
    adshortis: 'Library',
    adflix: 'Library',
    profiles: 'Manage',
    review: 'Manage',
    inbox: 'Manage',
    duplicates: 'Manage',
    metadata: 'Manage',
    conversion: 'System',
    distribution: 'System',
    settings: 'System',
  };
  const navSection = (pageId) => NAV_SECTION_OF[pageId] || null;

  // The stat strip, from the existing dashboard summary payload. Values are
  // raw numbers (hub.js formats them); null means the summary has not
  // loaded or cannot answer, and renders as a dash, never zero.
  function statStrip(summary) {
    const s = summary && typeof summary === 'object' ? summary : null;
    const kinds = (s && s.kinds) || {};
    const value = (v) => (isCount(v) ? v : null);
    const storage = s && s.storage && Number.isFinite(s.storage.free) ? s.storage : null;
    return [
      { key: 'files', label: 'files', href: '#/media', value: value(s && s.files), extra: s && isCount(s.addedToday) && s.addedToday > 0 ? `+${s.addedToday} today` : null },
      { key: 'videos', label: 'videos', href: '#/media?kind=video', value: value(kinds.video), extra: null },
      { key: 'audio', label: 'audio', href: '#/media?kind=audio', value: value(kinds.audio), extra: null },
      { key: 'creators', label: 'creators', href: '#/profiles', value: value(s && s.creators), extra: null },
      { key: 'free', label: 'free', href: '#/settings', value: null, freeBytes: storage ? storage.free : null, extra: null },
    ];
  }

  // One health line replacing the old App routing and System status cards:
  // destinations, tools and storage in a sentence, with the details link.
  // Destinations are counted, not named, so the line shows less than the
  // card it replaces (which listed the 18+ destination by name).
  function healthLine(health, summary) {
    const hl = health && typeof health === 'object' ? health : null;
    if (!hl) return { tone: 'loading', parts: ['Checking destinations and tools…'], href: '#/settings', linkLabel: 'System details' };
    const parts = [];
    let tone = 'ok';
    const dests = (Array.isArray(hl.dests) ? hl.dests : [])
      .filter((d) => d && /^(shorts|platform|posts)/.test(String(d.label || '')));
    if (dests.length) {
      const ready = dests.filter((d) => d.exists && d.writable && !d.unreachable && !d.blocked).length;
      parts.push(ready === dests.length ? 'All destinations ready' : `${ready} of ${dests.length} destinations ready`);
      if (ready < dests.length) tone = 'warn';
    } else {
      parts.push('No app destinations configured');
    }
    const tools = {};
    if (Array.isArray(hl.tools)) {
      for (const t of hl.tools) if (t && t.name) tools[String(t.name).replace(/-/g, '')] = t.ok === false ? null : t.version || 'ok';
    } else if (hl.tools && typeof hl.tools === 'object') {
      Object.assign(tools, hl.tools);
    }
    if (tools.ytdlp) parts.push(`yt-dlp ${tools.ytdlp}`);
    else { parts.push('yt-dlp missing'); tone = 'bad'; }
    const missing = ['ffmpeg', 'gallerydl'].filter((name) => !tools[name]);
    if (missing.length) {
      parts.push(`${missing.map((n) => (n === 'gallerydl' ? 'gallery-dl' : n)).join(', ')} missing`);
      if (tone === 'ok') tone = 'warn';
    }
    const storage = summary && summary.storage && Number.isFinite(summary.storage.size) && summary.storage.size > 0
      ? summary.storage : null;
    if (storage) {
      const used = Math.round(((storage.size - storage.free) / storage.size) * 100);
      parts.push(`storage ${used}% used`);
      if (used > 90) tone = 'bad';
      else if (used > 75 && tone === 'ok') tone = 'warn';
    }
    if (hl.registry && hl.registry.damaged) {
      parts.push('downloaded registry damaged');
      tone = 'bad';
    }
    return { tone, parts, href: '#/settings', linkLabel: 'System details' };
  }

  const api = { COUNTERS, NAV_SECTIONS, navSection, counterCards, counterBadge, statStrip, healthLine };
  root.GrabbitDashboard = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
