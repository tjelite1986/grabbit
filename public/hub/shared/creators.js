'use strict';
// Grabbit 3.1 P1: shared creator components and view-model adapters.
//
// Pure DOM builders plus data normalisation. This file fetches nothing,
// stores nothing and makes no audience or classification decision: callers
// pass already-scoped data in, and tiles (with their player routing) stay
// with the calling module. General and 18+ data are never mixed here; a
// view-model carries exactly the audience/status its source reported.
//
// View-model contract FROZEN-BY-PIP-PENDING-REVIEW (P1 contracts, 20 Dec
// 2026; Pip built Claude's assigned backend part at the Boss's instruction,
// Codex/Claude freeze review still owed):
//   { key, source, id, name, handle, avatarUrl, coverUrl, href,
//     audience, status, counts: [{ key, label, value, title }],
//     aliases: [{ name, files, lastAt }],
//     accounts: [{ platform, handle, label, key, identityKey, url, source }],
//     sites, following, limited, note, files, lastAt,
//     person?, mergedInto?, redirect? }   (Adshortis detail only)
// audience is the source's effective audience ('general' | 'adult' |
// 'unknown'); status is what a badge shows (Hub Profiles: classification
// status, which may differ). following is true/false only when the source
// reported it, otherwise null (an Adshortis list row reports no follow
// state; its detail and clip rows do). Adapters never infer identity across
// sources and never mix audiences in one list, counter or neighbour set.
//
// Labelled counts, per source (never compare unlike numbers):
// - hub-profile 'downloaded': registry downloads remembered, including files
//   deleted since; 'aliases': creator names held. Library-now counts come
//   from the profile media endpoint, not this adapter.
// - adshortis 'clips': the upstream creator count (clips in Adshortis as
//   upstream counts them), not downloads and not Grabbit library files.
// - tik/social adapters (P4) must label gateway posts/clips and followers
//   as their own keys, never as 'downloaded'.
//
// Cross-app identity: account.identityKey is the stable display-only key
// 'platform:handle' with both parts normalised (lowercase, leading @ and
// punctuation removed). It may be shown and matched for display; it is not
// navigable (Boss decision still open) and no href is ever built from it.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;
  const shared = (root.GrabbitShared = root.GrabbitShared || {});

  // Builds DOM without innerHTML, so site-supplied text never becomes markup.
  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'html') throw new Error('no html');
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }

  const safeUrl = (u) => {
    if (typeof shared.safeHref === 'function') return shared.safeHref(u);
    return /^https?:\/\//i.test(String(u || '')) ? String(u) : null;
  };

  const accountLabel = (a) => `${a.platform} @${a.handle}`;
  const accountKey = (a) => `${a.platform}:${String(a.handle || '').toLowerCase()}`;
  // Display-only cross-app identity key (see header): normalised on both
  // sides, so "TikTok @Anna.B" and "tiktok annab" share a key. Matching keys
  // are a display hint, never proof two profiles are one person.
  const identityKey = (a) => {
    const fold = (v) => String(v || '').toLowerCase().normalize('NFKD')
      .replace(/[\u0300-\u036f]+/g, '').replace(/^@+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
    const platform = fold(a && a.platform);
    const handle = fold(a && a.handle);
    return platform && handle ? `${platform}:${handle}` : null;
  };

  function normaliseAccount(a) {
    const account = a || {};
    return {
      platform: String(account.platform || ''),
      handle: String(account.handle || ''),
      label: accountLabel(account),
      key: accountKey(account),
      identityKey: identityKey(account),
      url: safeUrl(account.url),
      source: account.source || null,
      addedAt: account.addedAt || null,
    };
  }

  function normaliseAlias(a) {
    if (typeof a === 'string') return { name: a, files: 0, lastAt: null };
    const alias = a || {};
    return { name: String(alias.name || ''), files: Number(alias.files) || 0, lastAt: alias.lastAt || null };
  }

  // Adapter: one Hub Profiles list/detail record -> creator view-model.
  // Behaviour-preserving: every field the Profiles pages show today is
  // carried through; nothing is inferred about audience or identity.
  function fromHubProfile(p) {
    const profile = p || {};
    const aliases = (Array.isArray(profile.aliases) ? profile.aliases : []).map(normaliseAlias);
    const accounts = (Array.isArray(profile.accounts) ? profile.accounts : []).map(normaliseAccount);
    const files = Number(profile.files) || 0;
    return {
      key: `hub-profile:${profile.id}`,
      source: 'hub-profile',
      id: profile.id,
      name: String(profile.name || ''),
      handle: accounts.length ? accounts[0].handle : null,
      avatarUrl: null,
      coverUrl: null,
      href: `#/profiles?id=${profile.id}`,
      audience: profile.audience || 'unknown',
      status: profile.status || profile.audience || 'unknown',
      counts: [
        { key: 'downloaded', label: 'Downloaded', value: files, title: 'Downloads remembered by the registry, including files deleted since' },
        { key: 'aliases', label: 'Aliases', value: aliases.length, title: null },
      ],
      aliases,
      accounts,
      sites: Array.isArray(profile.sites) ? profile.sites.slice() : [],
      following: null,
      limited: false,
      note: profile.note || null,
      files,
      lastAt: profile.lastAt || null,
    };
  }

  // Adapter: one Adshortis creator card (list/lookup) or detail record ->
  // creator view-model. Adshortis is the 18+ app, so the audience is always
  // 'adult' whatever the record says. Picture URLs pass only as same-origin
  // paths: the 18+ module hands in gateway URLs (the gateway projection has
  // already rewritten or dropped the upstream value, and the gateway itself
  // answers only the owner's linked session), while a foreign, absolute or
  // protocol-relative avatar URL is dropped here. This shared file names no
  // module's API (isolation S5). List rows carry no follow state
  // (following: null); detail rows do.
  function fromAdsCreator(c) {
    const creator = c || {};
    const id = Number.isSafeInteger(creator.id) && creator.id > 0 ? creator.id : null;
    const gatewayUrl = (u) => (typeof u === 'string' && /^\/[A-Za-z0-9._~/-]+$/.test(u)
      && !u.startsWith('//') && !u.includes('..') ? u : null);
    const aliases = (Array.isArray(creator.aliases) ? creator.aliases : []).map(normaliseAlias);
    return {
      key: `adshortis-creator:${id}`,
      source: 'adshortis',
      id,
      name: String(creator.name || ''),
      handle: null,
      avatarUrl: gatewayUrl(creator.avatar),
      coverUrl: gatewayUrl(creator.cover),
      href: id ? `#/adshortis/creator/${id}` : null,
      audience: 'adult',
      status: 'adult',
      counts: Number.isSafeInteger(creator.count)
        ? [{ key: 'clips', label: 'Clips in Adshortis', value: creator.count, title: 'Clips as Adshortis counts them, not Grabbit downloads' }]
        : [],
      aliases,
      accounts: [],
      sites: [],
      following: typeof creator.following === 'boolean' ? creator.following : null,
      limited: false,
      note: null,
      files: 0,
      lastAt: null,
      person: creator.person && Number.isSafeInteger(creator.person.id)
        ? { id: creator.person.id, name: String(creator.person.name || '') }
        : null,
      mergedInto: Number.isSafeInteger(creator.merged_into) ? creator.merged_into : null,
      redirect: Number.isSafeInteger(creator.redirect) ? creator.redirect : null,
    };
  }

  // 'general', 'adult' or 'unknown' (not classified by hand yet). Rendering
  // only: the caller decides whether a general badge is shown at all.
  function audienceBadge(a, opts = {}) {
    if (opts.hideGeneral && a === 'general') return null;
    return el('span', { class: `chip ${a === 'adult' ? 'adult' : a === 'unknown' ? 'unclassified' : ''}` },
      a === 'adult' ? '18+' : a === 'unknown' ? 'unclassified' : 'general');
  }

  // No picture is stored for a Hub profile, so show a round badge: the first
  // letter of the name on a colour derived from it. Same name, same look.
  function avatarDisc(vmOrName, opts = {}) {
    const raw = typeof vmOrName === 'string' ? vmOrName : (vmOrName && vmOrName.name) || '?';
    const name = String(raw || '?').trim();
    let hash = 0;
    for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    const letter = (Array.from(name.replace(/^[^\p{L}\p{N}]+/u, ''))[0] || '?').toUpperCase();
    return el('span', { class: `avatar${opts.big ? ' big' : ''}`, style: `background:hsl(${hash % 360} 45% 38%)`, 'aria-hidden': 'true' }, letter);
  }

  function accountChips(vm, opts = {}) {
    return (vm.accounts || []).map((a) => (opts.link && a.url
      ? el('a', { class: 'chip', href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.label)
      : el('span', { class: 'chip' }, a.label)));
  }

  function aliasChips(vm) {
    return (vm.aliases || []).map((a) => el('span', { class: 'chip' }, a.name));
  }

  const countOf = (vm, key) => {
    const c = (vm.counts || []).find((x) => x.key === key);
    return c ? c.value : 0;
  };

  // One Hub Profiles table row. The checkbox and the number/date formatters
  // belong to the caller; layout, classes and text match the pre-P1 row.
  function creatorRow(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const ago = opts.ago || (() => '');
    return el('tr', null,
      el('td', null, opts.checkbox || null),
      el('td', null, el('span', { class: 'who' }, avatarDisc(vm), el('a', { href: vm.href }, vm.name)), ' ',
        audienceBadge(vm.status, { hideGeneral: true })),
      el('td', null, vm.accounts.length ? accountChips(vm) : el('span', { class: 'muted' }, vm.sites.join(', '))),
      el('td', { class: 'num' }, num(countOf(vm, 'aliases'))),
      el('td', { class: 'num' }, num(countOf(vm, 'downloaded'))),
      el('td', null, ago(vm.lastAt)));
  }

  // Generic creator card for directory pages (P4/P5 adoption). Not used by
  // Hub Profiles in P1, whose table row above keeps today's layout.
  function creatorCard(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    return el('div', { class: 'creator-card' },
      avatarDisc(vm, { big: true }),
      el('div', { class: 'creator-card-main' },
        el('a', { class: 'creator-card-name', href: vm.href }, vm.name),
        ' ', audienceBadge(vm.status, { hideGeneral: true }),
        vm.accounts.length ? el('div', { class: 'creator-card-accounts' }, accountChips(vm, { link: opts.linkAccounts })) : null,
        el('div', { class: 'muted small' }, (vm.counts || []).map((c) => `${num(c.value)} ${c.label.toLowerCase()}`).join(' · '))));
  }

  // Creator page header, matching the Hub profile header: avatar disc with
  // an optional picture laid over it, name + audience badge, labelled
  // stats, linked account chips, note. Stats are caller-computed because
  // only the caller knows which audience view the media came from.
  function creatorHeader(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const stat = (s) => el('div', { class: 'pf-stat' }, el('b', null, num(s.value)), el('span', null, s.label));
    return el('div', { class: 'pf-head' },
      el('div', { class: 'pf-avatar', 'data-media-bg': '1' },
        avatarDisc(vm, { big: true }),
        opts.avatarImgSrc ? el('img', { src: opts.avatarImgSrc, alt: '', onerror: opts.onAvatarError || null }) : null),
      el('div', { class: 'pf-main' },
        el('h1', null, vm.name, ' ', audienceBadge(vm.status)),
        el('div', { class: 'pf-stats' }, (opts.stats || []).map(stat)),
        vm.accounts.length ? el('div', { class: 'pf-accounts' }, accountChips(vm, { link: true })) : null,
        vm.note ? el('p', { class: 'pf-note' }, vm.note) : null));
  }

  // Media grid shell. Tile rendering stays with the caller so player
  // routing, audience-scoped neighbour lists and exact-match resolution
  // pass through untouched.
  function fillMediaGrid(grid, items, tileFn, emptyNode) {
    grid.replaceChildren(...(items.length ? items.map(tileFn) : [emptyNode].filter(Boolean)));
    return grid;
  }
  function mediaGrid(items, tileFn, emptyNode) {
    return fillMediaGrid(el('div', { class: 'pf-grid' }), items, tileFn, emptyNode);
  }

  // Merge bar assembly for a manual multi-select merge. The caller owns
  // selection state, the target select, the merge button and the confirm;
  // mixed-audience selections are refused here in text and by the caller
  // disabling the button. Nothing merges automatically, ever.
  function mergeBarParts(opts) {
    const { count, mixed, targetSelect, mergeButton, onClear } = opts;
    return [
      el('b', null, `${count} selected`),
      mixed ? el('span', { class: 'bad-t' }, 'General and 18+ profiles are never merged.') : el('span', null, 'Merge into'),
      mixed ? null : targetSelect,
      mixed ? null : mergeButton,
      el('button', { class: 'btn small ghost', type: 'button', onclick: onClear }, 'Clear'),
    ];
  }

  // Merge-suggestion card shell for P6. UI only: suggestions come from
  // GET /api/hub/profiles/merge-suggestions (reason labels render verbatim),
  // dismissal posts to .../merge-suggestions/dismiss, and accepting must go
  // through the existing manual merge endpoint with the owner's confirm.
  function mergeSuggestionCard(pair, opts = {}) {
    const [a, b] = pair;
    const side = (vm) => el('span', { class: 'who' }, avatarDisc(vm),
      el('a', { href: vm.href }, vm.name), ' ', audienceBadge(vm.status, { hideGeneral: true }));
    return el('div', { class: 'creator-suggestion' },
      el('div', { class: 'creator-suggestion-pair' }, side(a), el('span', { class: 'muted' }, ' + '), side(b)),
      opts.reasons && opts.reasons.length
        ? el('p', { class: 'muted small' }, opts.reasons.join(' · '))
        : null,
      el('div', { class: 'toolbar' },
        el('button', { class: 'btn small', type: 'button', onclick: opts.onAccept || null }, 'Merge…'),
        el('button', { class: 'btn small ghost', type: 'button', onclick: opts.onDismiss || null }, 'Not the same person')));
  }

  const creators = {
    fromHubProfile,
    fromAdsCreator,
    audienceBadge,
    avatarDisc,
    accountChips,
    aliasChips,
    accountLabel,
    accountKey,
    identityKey,
    creatorRow,
    creatorCard,
    creatorHeader,
    mediaGrid,
    fillMediaGrid,
    mergeBarParts,
    mergeSuggestionCard,
  };
  shared.creators = creators;
  if (typeof module !== 'undefined' && module.exports) module.exports = creators;
})();
