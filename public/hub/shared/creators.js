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
// - tikshortis 'tik-clips'/'tik-likes': clips/likes as TikShortis counts
//   them in the general channel, never Grabbit downloads.
// - social 'social-posts'/'social-followers': posts/followers as Social &
//   Photos counts them. A mentioned-in count is never carried: upstream it
//   may include posts Grabbit hides, so it is not a displayable number.
// - adflix 'adflix-films'/'adflix-performers'/'adflix-studios': films in
//   the 18+ film library on this server, counted by the caller from the
//   loaded film list (a studio is a folder name, a performer a cast name
//   from a film's metadata; neither has a record, picture or follow
//   state of its own, so following is null and the cover, when the caller
//   passes one, is a film frame/poster from that same library).
// A count the source did not report (or reported negative/non-finite) is
// omitted, never shown as a fake zero; a reported zero is kept.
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

  // Only the three known audiences exist. Anything else the source sent is
  // 'unknown' (unclassified), never softened to 'general' (P1 review MINOR).
  const normaliseAudience = (a) => (a === 'adult' || a === 'general' ? a : 'unknown');
  // A labelled count, or null when the source did not report a usable one.
  const labelledCount = (key, label, value, title) => (Number.isFinite(value) && value >= 0
    ? { key, label, value, title: title || null } : null);
  const countsOf = (...list) => list.filter(Boolean);
  // Same-origin gateway picture paths only (the calling module builds them
  // from numeric ids; a foreign/absolute/protocol-relative URL is dropped).
  // This shared file names no module's API (isolation S5).
  const gatewayUrl = (u) => (typeof u === 'string' && /^\/[A-Za-z0-9._~%/-]+(\?[A-Za-z0-9._~%&=/:+-]*)?$/.test(u)
    && !u.startsWith('//') && !u.includes('..') ? u : null);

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
      audience: normaliseAudience(profile.audience),
      status: normaliseAudience(profile.status || profile.audience),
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
      counts: countsOf(labelledCount('clips', 'Clips in Adshortis',
        Number.isSafeInteger(creator.count) ? creator.count : NaN,
        'Clips as Adshortis counts them, not Grabbit downloads')),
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


  // Adapter: one Adflix studio aggregate (3.1 P9) -> creator view-model.
  // The caller counted the loaded film list: { name, films, related:
  // [{ name, films }] performers, cover } and passes the already-built
  // same-origin cover path (a film frame/poster) in opts.coverUrl. Adflix
  // is the 18+ film library, so the audience is always 'adult'. There is
  // no follow state to report (following: null) and no identity beyond
  // the folder name, so no account/identityKey is invented; the href is
  // the caller's studio page address for that exact name.
  function fromAdflixStudio(s, opts = {}) {
    const studio = s || {};
    const name = String(studio.name || '');
    const performers = Array.isArray(studio.related) ? studio.related.length : null;
    return {
      key: `adflix-studio:${name}`,
      source: 'adflix-studio',
      id: name || null,
      name,
      handle: null,
      avatarUrl: null,
      coverUrl: gatewayUrl(opts.coverUrl),
      href: name ? `#/adflix/studio/${encodeURIComponent(name)}` : null,
      audience: 'adult',
      status: 'adult',
      counts: countsOf(
        labelledCount('adflix-films', 'Films in Adflix', studio.films,
          'Films in the Adflix library on this server, not downloads'),
        !performers ? null : labelledCount('adflix-performers', 'Performers named', performers,
          'Performers named in these films\' cast lists, where the library reported them')),
      aliases: [],
      accounts: [],
      sites: [],
      following: null,
      limited: false,
      note: null,
      files: 0,
      lastAt: Number.isFinite(studio.newestAt) ? studio.newestAt : null,
    };
  }

  // Adapter: one Adflix performer aggregate (3.1 P9) -> creator
  // view-model. The caller counted the loaded film list: { name, films,
  // related: [{ name, films }] studios, cover }. A performer is a cast
  // name from film metadata only: no record, picture or follow state of
  // their own (following: null, cover is a film frame the caller passes),
  // and no cross-app identity is inferred from the name.
  function fromAdflixPerformer(s, opts = {}) {
    const performer = s || {};
    const name = String(performer.name || '');
    const studios = Array.isArray(performer.related) ? performer.related.length : null;
    return {
      key: `adflix-performer:${name}`,
      source: 'adflix-performer',
      id: name || null,
      name,
      handle: null,
      avatarUrl: null,
      coverUrl: gatewayUrl(opts.coverUrl),
      href: name ? `#/adflix/performer/${encodeURIComponent(name)}` : null,
      audience: 'adult',
      status: 'adult',
      counts: countsOf(
        labelledCount('adflix-films', 'Films in Adflix', performer.films,
          'Films in the Adflix library on this server, not downloads'),
        !studios ? null : labelledCount('adflix-studios', 'Studios in Adflix', studios,
          'Studios whose films name this performer')),
      aliases: [],
      accounts: [],
      sites: [],
      following: null,
      limited: false,
      note: null,
      files: 0,
      lastAt: Number.isFinite(performer.newestAt) ? performer.newestAt : null,
    };
  }

  // Adapter: one TikShortis creator/profile/person-member record -> creator
  // view-model (3.1 P4). The gateway serves the general channel only, so an
  // absent audience is 'general' by that gating; an audience the record does
  // report is carried exactly (adult stays adult, anything unrecognised is
  // 'unknown', never general). The caller passes the already-built same-origin
  // avatar/cover paths and may override href (directory cards open the
  // profile, name links and person members open the person page); routes,
  // feeds and player routing stay the caller's. following is true/false only
  // when the record reports it, otherwise null. The tiktok account entry is
  // display-only identity (identityKey); no cross-app navigation is built.
  function fromTikCreator(c, opts = {}) {
    const creator = c || {};
    const id = Number.isSafeInteger(creator.id) && creator.id > 0 ? creator.id : null;
    const handle = String(creator.handle || creator.name || '').toLowerCase()
      .replace(/[^a-z0-9._]/g, '').replace(/^[._]+|[._]+$/g, '') || null;
    const audience = creator.audience === undefined ? 'general' : normaliseAudience(creator.audience);
    return {
      key: `tikshortis-creator:${id || handle || ''}`,
      source: 'tikshortis',
      id,
      name: String(creator.name || handle || ''),
      handle,
      avatarUrl: gatewayUrl(opts.avatarUrl),
      coverUrl: gatewayUrl(opts.coverUrl),
      href: opts.href || (id ? `#/tikshortis/profile/${id}` : handle ? `#/tikshortis/person/${handle}` : null),
      audience,
      status: audience,
      counts: countsOf(
        labelledCount('tik-clips', 'Clips in TikShortis', creator.clip_count, 'Clips as TikShortis counts them, not Grabbit downloads'),
        labelledCount('tik-likes', 'Likes in TikShortis', creator.like_count, null)),
      aliases: [],
      accounts: handle ? [normaliseAccount({ platform: 'tiktok', handle, url: creator.url || null })] : [],
      sites: [],
      following: typeof creator.following === 'boolean' ? creator.following : null,
      limited: false,
      note: null,
      files: 0,
      lastAt: null,
    };
  }

  // Adapter: one Social & Photos creator record -> creator view-model
  // (3.1 P4). The general lane is general by gateway gating; the Review lane
  // (opts.lane === 'review') and limited mention-only creators are
  // 'unknown' (unclassified), never general, and an audience the record
  // reports is carried exactly. mentioned_count is deliberately not carried
  // (see header). following is true/false only on the detail record that
  // reports it; list rows report none, so null. The caller passes the
  // already-built same-origin avatar path. The social account entry is
  // display-only identity; no cross-app navigation is built.
  function fromSocialCreator(c, opts = {}) {
    const creator = c || {};
    const rawHandle = String(creator.handle || '').toLowerCase();
    const handle = /^[a-z0-9._~-]{1,100}$/.test(rawHandle) ? rawHandle : null;
    const audience = opts.lane === 'review' || creator.limited
      ? 'unknown'
      : creator.audience === undefined ? 'general' : normaliseAudience(creator.audience);
    return {
      key: `social-creator:${handle || ''}`,
      source: 'social',
      id: handle,
      name: String(creator.display_name || handle || ''),
      handle,
      avatarUrl: gatewayUrl(opts.avatarUrl),
      coverUrl: null,
      href: handle ? `#/social/creator/${handle}${opts.lane === 'review' ? '?lane=review' : ''}` : null,
      audience,
      status: audience,
      counts: countsOf(
        labelledCount('social-posts', 'Posts in Social & Photos', creator.post_count, 'Posts as Social & Photos counts them, not Grabbit downloads'),
        labelledCount('social-followers', 'Followers in Social & Photos', creator.follower_count, null)),
      aliases: [],
      accounts: handle ? [normaliseAccount({ platform: 'social', handle, url: creator.url || null })] : [],
      sites: [],
      following: typeof creator.following === 'boolean' ? creator.following : null,
      limited: !!creator.limited,
      note: creator.bio ? String(creator.bio) : null,
      files: 0,
      lastAt: null,
    };
  }

  // 'general', 'adult' or 'unknown' (not classified by hand yet). Rendering
  // only: the caller decides whether a general badge is shown at all.
  function audienceBadge(a, opts = {}) {
    // An unrecognised status renders as unclassified, never as general.
    const aud = normaliseAudience(a);
    if (opts.hideGeneral && aud === 'general') return null;
    return el('span', { class: `chip ${aud === 'adult' ? 'adult' : aud === 'unknown' ? 'unclassified' : ''}` },
      aud === 'adult' ? '18+' : aud === 'unknown' ? 'unclassified' : 'general');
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
  // belong to the caller. P4 dropped the Aliases column (aliases stay on the
  // profile page); the count remains in the view-model.
  function creatorRow(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const ago = opts.ago || (() => '');
    return el('tr', null,
      el('td', null, opts.checkbox || null),
      el('td', null, el('span', { class: 'who' }, avatarDisc(vm), el('a', { href: vm.href }, vm.name)), ' ',
        audienceBadge(vm.status, { hideGeneral: true })),
      el('td', null, vm.accounts.length ? accountChips(vm) : el('span', { class: 'muted' }, vm.sites.join(', '))),
      el('td', { class: 'num' }, num(countOf(vm, 'downloaded'))),
      el('td', null, ago(vm.lastAt)));
  }

  // Generic creator card for directory pages (P4/P5 adoption). The caller may
  // supply its own avatar node (a gateway picture over initials), a subline
  // (handle/counts in its own words), a trailing control (copy, follow) and
  // a leading control (a review checkbox); without them the card is the
  // avatar disc, name, badge, account chips and labelled counts. opts.noLink
  // renders the name as text where the row itself is a pick target.
  function creatorCard(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const counts = (vm.counts || []).map((c) => `${num(c.value)} ${c.label.toLowerCase()}`).join(' · ');
    return el('div', { class: `creator-card${opts.className ? ` ${opts.className}` : ''}` },
      opts.leading || null,
      opts.avatarNode || avatarDisc(vm, { big: true }),
      el('div', { class: 'creator-card-main' },
        opts.noLink || !vm.href
          ? el('span', { class: 'creator-card-name' }, vm.name)
          : el('a', { class: 'creator-card-name', href: vm.href }, vm.name),
        ' ', audienceBadge(vm.status, { hideGeneral: true }),
        opts.subline ? el('div', { class: 'muted small creator-card-sub' }, opts.subline) : null,
        !opts.subline && vm.accounts.length ? el('div', { class: 'creator-card-accounts' }, accountChips(vm, { link: opts.linkAccounts })) : null,
        counts && !opts.hideCounts ? el('div', { class: 'muted small' }, counts) : null),
      opts.trailing || null);
  }

  // Directory tile card (TikShortis creators): a cover tile opening the
  // profile, the name opening the person page, labelled counts below. Cover
  // and name addresses are the caller's existing routes, passed in.
  function creatorTileCard(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const counts = (vm.counts || []).map((c) => `${num(c.value)} ${c.label.toLowerCase()}`).join(' · ');
    return el('div', { class: `creator-tile-card${opts.className ? ` ${opts.className}` : ''}` },
      el('a', { class: 'creator-tile', href: opts.tileHref || vm.href, 'aria-label': opts.tileLabel || vm.name },
        opts.coverNode || avatarDisc(vm, { big: true })),
      el('span', { class: 'creator-tile-namerow' },
        el('a', { class: 'creator-tile-name', href: vm.href }, opts.nameText || vm.name),
        ' ', audienceBadge(vm.status, { hideGeneral: true })),
      counts ? el('small', { class: 'muted' }, counts) : null);
  }

  // 3.1.1 U3: one header model for every entry. Pure: display name,
  // @handle line (only when it adds information), source label,
  // description, labelled stats (finite values only, never summed or
  // invented) and linked accounts. Follow exists only where the caller
  // passes a follow control; a source without follow reports
  // following: null and gets no button and no fake state.
  const SOURCE_LABELS = {
    'hub-profile': 'Manage Profiles',
    'tikshortis': 'TikShortis',
    'social': 'Social & Photos',
    'adshortis': 'Adshortis',
    'adflix-studio': 'Adflix studio',
    'adflix-performer': 'Adflix performer',
  };
  function universalHeaderModel(vm, opts = {}) {
    const v = vm || {};
    const name = opts.nameText || v.name || '';
    const handle = v.handle ? `@${v.handle}` : null;
    const handleLine = opts.subline || (handle && handle.slice(1) !== String(name).toLowerCase().replace(/^@/, '') ? handle : null);
    const stats = (opts.stats || v.counts || [])
      .filter((x) => x && Number.isFinite(x.value) && x.value >= 0 && x.label)
      .map((x) => ({ value: x.value, label: x.label, title: x.title || null }));
    return {
      name,
      handleLine,
      sourceLabel: opts.sourceLabel || SOURCE_LABELS[v.source] || null,
      description: opts.description !== undefined ? opts.description : (v.note || null),
      stats,
      accounts: opts.accounts && v.accounts ? v.accounts : [],
      sources: Array.isArray(opts.sources) ? opts.sources.filter((x) => x && x.label) : [],
      following: typeof v.following === 'boolean' ? v.following : null,
      audience: normaliseAudience(v.status),
    };
  }

  // Creator page header, matching the Hub profile header: avatar disc with
  // an optional picture laid over it, name + audience badge, labelled
  // stats, linked account chips, note. Stats are caller-computed because
  // only the caller knows which audience view the media came from.
  function creatorHeader(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const model = universalHeaderModel(vm, opts);
    const stat = (s) => el('div', { class: 'pf-stat', title: s.title }, el('b', null, num(s.value)), el('span', null, s.label));
    return el('div', { class: 'pf-head u-head' },
      el('div', { class: 'pf-avatar', 'data-media-bg': '1' },
        avatarDisc(vm, { big: true }),
        opts.avatarImgSrc ? el('img', { src: opts.avatarImgSrc, alt: '', 'data-media-bg': '1', onerror: opts.onAvatarError || null, onload: opts.onAvatarLoad || null }) : null),
      el('div', { class: 'pf-main' },
        el('h1', null, model.name, ' ', audienceBadge(vm.status),
          model.sourceLabel ? el('span', { class: 'chip u-source-chip' }, model.sourceLabel) : null),
        model.handleLine ? el('p', { class: 'muted pf-sub' }, model.handleLine) : null,
        model.stats.length ? el('div', { class: 'pf-stats' }, model.stats.map(stat)) : null,
        model.accounts.length ? el('div', { class: 'pf-accounts' }, accountChips(vm, { link: true })) : null,
        model.sources.length ? el('div', { class: 'pf-accounts u-sources' },
          model.sources.map((x) => (x.href
            ? el('a', { class: 'chip', href: x.href }, x.label)
            : el('span', { class: 'chip' }, x.label)))) : null,
        model.description ? el('p', { class: 'pf-note u-description' }, model.description) : null,
        opts.followNode || opts.extra
          ? el('div', { class: 'u-head-actions' }, opts.followNode || null, opts.extra || null)
          : null));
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


  // --- 3.1.1 Universal Creator Experience (U2) ----------------------------
  // One profile component for every creator entry: Manage Profile detail,
  // TikShortis profile/person, Social creator, Adshortis creator/person and
  // Adflix studio/performer. Other entries (directories, players, search,
  // Media, Library, Review) keep routing into these pages unchanged.
  //
  // The component is pure like the rest of this file: it fetches nothing,
  // stores nothing and decides no audience. The caller passes an already
  // audience-scoped view-model, capability flags for the universal tabs,
  // its own media body/panels (tiles, player routing, neighbours and paging
  // stay caller-owned) and its own actions (follow, classify, edit...).
  // Entry context is preserved by construction: routes, back links and
  // filters are the caller's, passed in as nodes/options, never rewritten.
  //
  // Capability flags: opts.tabs = { all|photos|videos|accounts|info:
  //   true | false | { available, reason, label, count } }.
  // A tab the caller does not declare is not relevant to that entry and is
  // not shown. A declared-but-unavailable tab is shown disabled with its
  // honest reason (never a fake empty list). Panels: opts.panels[key] is a
  // node (or array) shown when that tab is active; opts.body is the panel
  // for the initially active media tab. Tab switching is internal unless
  // opts.onTab(key) is given (route-driven entries keep their URLs).
  const UNIVERSAL_TABS = [
    ['all', 'All'], ['photos', 'Photos'], ['videos', 'Videos'],
    ['accounts', 'Accounts'], ['info', 'Info'],
  ];
  function universalTabModel(tabs, active) {
    const declared = tabs || {};
    const model = [];
    for (const [key, label] of UNIVERSAL_TABS) {
      if (!(key in declared)) continue;
      const spec = declared[key];
      const available = spec === true || (spec && spec.available !== false && spec !== false);
      model.push({
        key,
        label: (spec && spec.label) || label,
        available: !!available && spec !== false,
        reason: (spec && spec.reason) || null,
        count: spec && Number.isFinite(spec.count) ? spec.count : null,
      });
    }
    const usable = model.filter((t) => t.available);
    const current = usable.some((t) => t.key === active)
      ? active
      : (usable.length ? usable[0].key : null);
    return { tabs: model, active: current };
  }

  // Generic Accounts panel from the view-model: linked accounts are the
  // caller's verified/claimed records exactly as labelled by opts; this
  // builder invents no link and builds no cross-app navigation from a
  // matching handle or identityKey.
  function universalAccountsPanel(vm, opts = {}) {
    const accounts = (vm && vm.accounts) || [];
    const parts = [];
    if (opts.note) parts.push(el('p', { class: 'muted small' }, opts.note));
    if (accounts.length) {
      parts.push(el('div', { class: 'u-accounts' }, accounts.map((a) => el('div', { class: 'u-account' },
        a.url
          ? el('a', { class: 'chip', href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.label)
          : el('span', { class: 'chip' }, a.label),
        a.source ? el('span', { class: 'muted small' }, a.source) : null))));
    } else if (!opts.extra) {
      parts.push(el('p', { class: 'empty' }, opts.emptyText || 'No linked accounts are recorded for this profile.'));
    }
    if (opts.extra) parts.push(opts.extra);
    return el('div', { class: 'u-panel-body' }, parts);
  }

  // Generic Info panel: description, aliases and labelled counts exactly as
  // the source reported them. Counts are never summed across sources.
  function universalInfoPanel(vm, opts = {}) {
    const num = opts.num || ((n) => String(Number(n) || 0));
    const parts = [];
    if (vm && vm.note) parts.push(el('p', { class: 'u-description' }, vm.note));
    if (vm && vm.aliases && vm.aliases.length) {
      parts.push(el('div', { class: 'u-info-row' },
        el('span', { class: 'muted small' }, 'Also known as '), aliasChips(vm)));
    }
    if (vm && vm.counts && vm.counts.length) {
      parts.push(el('ul', { class: 'u-info-counts' }, vm.counts.map((c) => el('li', null,
        el('b', null, num(c.value)), ' ', c.label,
        c.title ? el('span', { class: 'muted small' }, ` — ${c.title}`) : null))));
    }
    if (opts.note) parts.push(el('p', { class: 'muted small' }, opts.note));
    if (opts.extra) parts.push(opts.extra);
    if (!parts.length) parts.push(el('p', { class: 'empty' }, 'No further information is recorded for this profile.'));
    return el('div', { class: 'u-panel-body' }, parts);
  }

  function universalProfile(opts = {}) {
    let current = { ...opts };
    const rootEl = el('section', {
      class: `u-profile${opts.className ? ` ${opts.className}` : ''}`,
      'data-u-profile': (opts.vm && opts.vm.source) || opts.source || '',
      'data-u-audience': opts.vm ? normaliseAudience(opts.vm.status) : null,
    });
    const headSlot = el('div', { class: 'u-head-slot' });
    const tabSlot = el('div', { class: 'u-tab-slot' });
    const panelSlot = el('div', { class: 'u-panel-slot' });
    rootEl.append(headSlot, tabSlot, panelSlot);
    let activeTab = opts.activeTab || null;

    function panelFor(key) {
      const panels = current.panels || {};
      if (key && panels[key]) return panels[key];
      if (key === 'accounts' && current.vm) return universalAccountsPanel(current.vm, current.accountsOpts || {});
      if (key === 'info' && current.vm) return universalInfoPanel(current.vm, { num: current.num, ...(current.infoOpts || {}) });
      return current.body || null;
    }
    function paint() {
      const vm = current.vm;
      rootEl.setAttribute('data-u-profile', (vm && vm.source) || current.source || '');
      if (vm) rootEl.setAttribute('data-u-audience', normaliseAudience(vm.status));
      headSlot.replaceChildren(...[
        current.back || null,
        current.cover || (current.coverSrc
          ? el('div', { class: 'u-cover', 'data-media-bg': '1' }, el('img', {
            alt: '', src: current.coverSrc, 'data-media-bg': '1',
            onerror: (e) => e.currentTarget.parentElement.remove(),
          }))
          : null),
        vm
          ? creatorHeader(vm, {
            num: current.num,
            nameText: current.nameText,
            subline: current.subline,
            stats: current.stats,
            accounts: current.showAccounts,
            sources: current.sources,
            description: current.description,
            followNode: current.followNode,
            avatarImgSrc: current.avatarImgSrc,
            onAvatarError: current.onAvatarError,
            onAvatarLoad: current.onAvatarLoad,
            extra: current.extra,
          })
          : (current.loading || el('p', { class: 'muted' }, 'Loading ...')),
      ].filter(Boolean));
      const model = universalTabModel(current.tabs, activeTab);
      activeTab = model.active;
      const unavailable = model.tabs.filter((t) => !t.available && t.reason);
      tabSlot.replaceChildren(...[
        model.tabs.length
          ? el('div', { class: 'u-tabs', role: 'tablist', 'aria-label': 'Profile sections' },
            model.tabs.map((t) => el('button', {
              class: `u-tab${t.key === activeTab ? ' on' : ''}`,
              type: 'button', role: 'tab',
              'aria-selected': String(t.key === activeTab),
              disabled: !t.available,
              title: !t.available && t.reason ? t.reason : null,
              onclick: () => {
                if (!t.available) return;
                if (current.onTab) current.onTab(t.key);
                else { activeTab = t.key; paint(); }
              },
            }, t.count !== null && current.num ? `${t.label} (${current.num(t.count)})` : t.label)))
          : null,
        unavailable.length
          ? el('p', { class: 'muted small u-tab-note' },
            unavailable.map((t) => `${t.label}: ${t.reason}`).join(' '))
          : null,
      ].filter(Boolean));
      const panel = panelFor(activeTab);
      // Flattened like el(): callers pass nested arrays (Adflix's Films
      // panel), and a nested array would otherwise be stringified.
      panelSlot.replaceChildren(...[panel].flat(Infinity).filter(Boolean));
    }
    // Async entries create the shell with their media body first and fill
    // the header when the profile arrives; body/panel nodes are preserved
    // (moved, never rebuilt) so player/paging state survives the update.
    rootEl.updateUniversal = (next = {}) => {
      current = { ...current, ...next };
      if (next.activeTab) activeTab = next.activeTab;
      paint();
      return rootEl;
    };
    paint();
    return rootEl;
  }


  // --- 3.1.1 U4: unified media grid ---------------------------------------
  // Uniform cards + Original/Portrait/Square presentation over caller
  // tiles, plus pure source/type/seen/sort filtering over already-loaded,
  // already audience-scoped items. The caller keeps tiles, viewers,
  // players, neighbours and paging; filtering here never widens a list
  // and never mixes audiences (items arrive scoped, audience is carried
  // for labelling only). Seen/duration/source badges render only where
  // the source reported the data.
  const MEDIA_LAYOUTS = [['original', 'Original'], ['portrait', 'Portrait'], ['square', 'Square']];
  const normaliseLayout = (v) => (MEDIA_LAYOUTS.some(([k]) => k === v) ? v : 'original');
  const clockText = (sec) => {
    if (!Number.isFinite(sec) || sec < 0) return null;
    const s = Math.round(sec);
    const hPart = Math.floor(s / 3600);
    const mPart = Math.floor((s % 3600) / 60);
    const sPart = String(s % 60).padStart(2, '0');
    return hPart ? `${hPart}:${String(mPart).padStart(2, '0')}:${sPart}` : `${mPart}:${sPart}`;
  };
  // One media item -> the uniform card model. kind: image|video|audio|
  // other; seen: true/false only when reported, else null; duration in
  // seconds only when reported; aspect from reported dimensions only
  // (true Original needs dimensions — without them Original keeps the
  // tile's own product shape, never an invented crop).
  function mediaItemModel(raw, defaults = {}) {
    const it = raw || {};
    const kindRaw = it.kind || defaults.kind || '';
    const kind = kindRaw === 'image' || kindRaw === 'photo' ? 'image'
      : kindRaw === 'video' || kindRaw === 'clip' || kindRaw === 'film' ? 'video'
        : kindRaw === 'audio' ? 'audio' : 'other';
    const width = Number(it.width) || null;
    const height = Number(it.height) || null;
    return {
      key: String(it.key ?? it.id ?? defaults.key ?? ''),
      kind,
      source: it.source || it.site || it.channel || it.place || defaults.source || null,
      sourceLabel: it.sourceLabel || defaults.sourceLabel || it.site || it.channel || it.place || defaults.source || null,
      duration: Number.isFinite(it.duration) && it.duration >= 0 ? it.duration : null,
      seen: typeof it.seen === 'boolean' ? it.seen
        : typeof it.viewer_seen === 'boolean' ? it.viewer_seen
          : typeof defaults.seen === 'boolean' ? defaults.seen : null,
      width, height,
      aspect: width && height ? width / height : null,
      audience: normaliseAudience(it.audience || defaults.audience),
      title: displayTitle({ caption: it.caption, title: it.title || defaults.title, filename: it.filename }),
      filename: it.filename || null,
      caption: it.caption || null,
      sourceUrl: it.sourceUrl || null,
      itemKey: it.itemKey || null,
      sourceId: it.sourceId ?? null,
      sha256: it.sha256 || null,
      thumbnail: it.thumbnail || null,
      sources: Array.isArray(it.sources) ? it.sources.slice() : null,
      time: Number.isFinite(it.time) ? it.time : Number.isFinite(it.mtime) ? it.mtime : null,
    };
  }
  // Filter + sort loaded items. kind: all|image|video|audio; source: exact
  // source value or ''; seen: all|seen|unseen (unknown seen matches only
  // 'all' — never guessed); sort: source (caller order)|new|old|duration|
  // title. Stable; returns a new array, input untouched.
  function filterMediaItems(items, opts = {}) {
    const kind = opts.kind || 'all';
    const source = opts.source || '';
    const seen = opts.seen || 'all';
    const sort = opts.sort || 'source';
    let out = (items || []).map((it, i) => [it, i]).filter(([it]) => {
      if (kind !== 'all' && it.kind !== kind) return false;
      if (source && it.source !== source) return false;
      if (seen === 'seen' && it.seen !== true) return false;
      if (seen === 'unseen' && it.seen !== false) return false;
      return true;
    });
    if (sort === 'new') out.sort((a, b) => (b[0].time || 0) - (a[0].time || 0) || a[1] - b[1]);
    else if (sort === 'old') out.sort((a, b) => (a[0].time || 0) - (b[0].time || 0) || a[1] - b[1]);
    else if (sort === 'duration') out.sort((a, b) => (b[0].duration || -1) - (a[0].duration || -1) || a[1] - b[1]);
    else if (sort === 'title') out.sort((a, b) => foldText(a[0].title).localeCompare(foldText(b[0].title)) || a[1] - b[1]);
    return out.map(([it]) => it);
  }
  // Distinct sources among loaded items, for a source filter select.
  function mediaSources(items) {
    const seen = new Map();
    for (const it of items || []) {
      if (it && it.source && !seen.has(it.source)) seen.set(it.source, it.sourceLabel || it.source);
    }
    return [...seen.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => foldText(a.label).localeCompare(foldText(b.label)));
  }
  // Wrap a caller tile in the uniform card: source symbol, duration and
  // Seen/Unseen badges over the tile, kind/audience data attributes. The
  // tile itself (link, click, player routing) is untouched inside.
  function universalMediaCard(tileNode, model) {
    const m = model || {};
    const sourceBadges = (m.sources && m.sources.length ? m.sources : [m.sourceLabel].filter(Boolean))
      .map((label) => el('span', { class: 'u-media-badge u-media-source', title: `Source: ${label}` }, label));
    const badges = [
      ...sourceBadges,
      m.seen === true ? el('span', { class: 'u-media-badge u-media-seen' }, 'Seen') : null,
      m.seen === false ? el('span', { class: 'u-media-badge u-media-unseen' }, 'Unseen') : null,
      m.duration !== null && m.duration !== undefined
        ? el('span', { class: 'u-media-badge u-media-duration' }, clockText(m.duration)) : null,
    ].filter(Boolean);
    return el('div', {
      class: 'u-media-card',
      'data-u-kind': m.kind || 'other',
      'data-u-source': m.source || null,
      'data-u-audience': m.audience || null,
      style: m.aspect ? `--u-aspect:${m.aspect}` : null,
    }, tileNode, badges.length ? el('span', { class: 'u-media-badges' }, badges) : null);
  }
  // Layout + filter controls. opts: layout, onLayout, sources, source,
  // onSource, sorts ([[value,label]]), sort, onSort, seen, onSeen,
  // note. Only controls the caller can honour are rendered.
  function universalMediaControls(opts = {}) {
    let layout = normaliseLayout(opts.layout);
    const layoutBtns = MEDIA_LAYOUTS.map(([value, label]) => el('button', {
      type: 'button', class: 'u-layout-btn', 'data-u-layout': value,
      'aria-pressed': String(value === layout),
      onclick: () => {
        layout = value;
        for (const b of layoutBtns) b.setAttribute('aria-pressed', String(b.dataset.uLayout === value));
        if (opts.onLayout) opts.onLayout(value);
      },
    }, label));
    const select = (label, options, value, onChange) => el('label', { class: 'u-media-select' },
      el('span', { class: 'muted small' }, label),
      el('select', {
        class: 'field small', 'aria-label': label,
        onchange: (e) => onChange && onChange(e.target.value),
      }, options.map(([v, l]) => el('option', { value: v, selected: v === value ? true : null }, l))));
    return el('div', { class: 'u-media-controls' },
      el('div', { class: 'u-layout-picker', role: 'group', 'aria-label': 'Grid layout' }, layoutBtns),
      opts.sources && opts.sources.length > 1
        ? select('Source', [['', 'All sources'], ...opts.sources.map((x) => [x.value, x.label])], opts.source || '', opts.onSource)
        : null,
      opts.sorts && opts.sorts.length > 1
        ? select('Sort', opts.sorts, opts.sort || opts.sorts[0][0], opts.onSort)
        : null,
      opts.onSeen
        ? select('Seen', [['all', 'Seen + unseen'], ['seen', 'Seen'], ['unseen', 'Unseen']], opts.seen || 'all', opts.onSeen)
        : null,
      opts.note ? el('span', { class: 'muted small' }, opts.note) : null);
  }
  // Stamp the unified grid presentation on a caller grid element.
  function applyMediaLayout(gridEl, layout) {
    if (!gridEl) return gridEl;
    gridEl.classList.add('u-media-grid');
    gridEl.setAttribute('data-u-layout', normaliseLayout(layout));
    return gridEl;
  }


  // --- 3.1.1 U5: combined media via verified links only -------------------
  // A group may join a combined list only when the caller marks it
  // verified (an explicit link record in its own source: hub linked
  // accounts, TikShortis person members, Adshortis person profiles) and
  // its audience matches the page audience exactly. Similar names,
  // matching handle text, identityKey, merge-suggestion scores, mentions,
  // Adflix related names and name-matched disk folders are NOT verified
  // and are refused here even if a caller passes them. Combining is
  // display-only: no data changes, nothing is deleted or merged, and the
  // same library object shown by two verified sources is deduped for
  // display (first occurrence wins, its source label stays).
  function verifiedGroups(groups, audience) {
    const aud = normaliseAudience(audience);
    return (groups || []).filter((g) => g && g.verified === true
      && normaliseAudience(g.audience) === aud && g.id !== null && g.id !== undefined);
  }
  function combineVerifiedMedia(groups, opts = {}) {
    const usable = verifiedGroups(groups, opts.audience);
    const sources = usable.map((g) => ({ id: String(g.id), label: String(g.label || g.id), count: (g.items || []).length }));
    const wanted = opts.source ? String(opts.source) : '';
    const seenKeys = new Set();
    const items = [];
    let deduped = 0;
    for (const g of usable) {
      if (wanted && String(g.id) !== wanted) continue;
      for (const item of g.items || []) {
        const key = String(item.libraryKey ?? item.key ?? '');
        if (key && seenKeys.has(key)) { deduped++; continue; }
        if (key) seenKeys.add(key);
        items.push({ ...item, groupId: String(g.id), groupLabel: String(g.label || g.id) });
      }
    }
    return { items, sources, deduped, refused: (groups || []).length - usable.length };
  }
  // All / single-source switch for a verified combined list.
  function universalSourceSwitch(sources, active, onChange) {
    const btn = (value, label) => el('button', {
      type: 'button', class: 'u-layout-btn', 'data-u-source': value,
      'aria-pressed': String(value === (active || '')),
      onclick: (e) => {
        const bar = e.currentTarget.parentElement;
        for (const b of bar.children) b.setAttribute('aria-pressed', String(b.dataset.uSource === value));
        if (onChange) onChange(value);
      },
    }, label);
    return el('div', { class: 'u-media-controls' },
      el('span', { class: 'muted small' }, 'Source'),
      el('div', { class: 'u-layout-picker', role: 'group', 'aria-label': 'Combined source' },
        btn('', 'All linked'),
        (sources || []).map((x) => btn(String(x.id), x.label))));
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

  // --- P6 merge suggestions: view-model, plan, confirm text (pure) --------
  // Suggestions come from the hub merge-suggestions endpoint (reason labels
  // render verbatim), dismissal posts back to its dismiss route, and
  // accepting must go through the existing manual merge endpoint with the
  // owner's confirm. Nothing here fetches or merges; the caller owns both.
  //
  // One endpoint item -> a view the card and the confirm text share. The
  // pair audience is normalised like every audience here (anything
  // unrecognised is 'unknown', never 'general'). Returns null for a payload
  // that is not two distinct profiles, so the caller drops it instead of
  // rendering a broken card.
  function mergeSuggestionView(item) {
    const it = item || {};
    const profiles = (Array.isArray(it.profiles) ? it.profiles : []).map(fromHubProfile);
    if (profiles.length !== 2) return null;
    const [a, b] = profiles;
    if (!Number.isSafeInteger(a.id) || !Number.isSafeInteger(b.id) || a.id === b.id) return null;
    const target = profiles.find((x) => x.id === it.targetId) || a;
    const source = profiles.find((x) => x.id === it.sourceId && x.id !== target.id)
      || (target === a ? b : a);
    const reasons = (Array.isArray(it.reasons) ? it.reasons : []).map((r) => {
      const reason = r || {};
      return {
        code: String(reason.code || ''),
        label: String(reason.label || reason.detail || reason.code || ''),
        detail: String(reason.detail || ''),
        score: Number.isFinite(reason.score) ? reason.score : null,
      };
    }).filter((r) => r.label);
    return {
      id: String(it.id || `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`),
      score: Number.isFinite(it.score) ? Math.round(it.score) : null,
      audience: normaliseAudience(it.audience),
      bucket: it.bucket === 'adult' ? 'adult' : 'general',
      reasons,
      profiles,
      target,
      source,
    };
  }

  const audienceLabel = (a) => {
    const aud = normaliseAudience(a);
    return aud === 'adult' ? '18+' : aud === 'unknown' ? 'unclassified' : 'general';
  };

  // What accepting a suggestion would do, in the chosen direction. The
  // existing manual merge keeps the target's name and classification and
  // moves the source's aliases and accounts into it; the source profile
  // then goes away. Swapping direction therefore also decides the resulting
  // name and audience, which the confirm text states before anything runs.
  function mergeSuggestionPlan(view, swapped = false) {
    const target = swapped ? view.source : view.target;
    const source = swapped ? view.target : view.source;
    return {
      target,
      source,
      swapped: !!swapped,
      resultName: target.name,
      resultStatus: target.status,
      resultAudienceLabel: audienceLabel(target.status),
      aliasesMoved: source.aliases.length,
      accountsMoved: source.accounts.length,
      aliasesAfter: target.aliases.length + source.aliases.length,
      accountsAfter: target.accounts.length + source.accounts.length,
      downloadedAfter: (target.files || 0) + (source.files || 0),
    };
  }

  // The owner's confirm, naming both profiles and the outcome. Nothing has
  // merged when this text is shown; cancelling sends nothing.
  function mergeConfirmText(plan) {
    const t = plan.target;
    const s = plan.source;
    const moved = `${plan.aliasesMoved} alias${plan.aliasesMoved === 1 ? '' : 'es'} and `
      + `${plan.accountsMoved} account${plan.accountsMoved === 1 ? '' : 's'}`;
    return [
      `Merge "${s.name}" (${audienceLabel(s.status)}) into "${t.name}" (${audienceLabel(t.status)})?`,
      '',
      `The result keeps the name "${plan.resultName}" and stays ${plan.resultAudienceLabel}. `
        + `${moved} move from "${s.name}" to "${t.name}" `
        + `(${plan.aliasesAfter} aliases and ${plan.accountsAfter} accounts in all), `
        + `and "${s.name}" goes away as its own profile.`,
      'Nothing on disk changes. A merge can be undone with split.',
    ].join('\n');
  }

  // Query for the merge-suggestions endpoint: the audience filter is one of
  // the contract values or absent (the owner's all-audiences view); anything
  // else is dropped rather than sent. Limit is clamped to the contract cap.
  function mergeSuggestionsQuery(audience, limit) {
    const aud = ['general', 'adult', 'unknown'].includes(audience) ? audience : '';
    const cap = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 50));
    return `?${aud ? `audience=${aud}&` : ''}limit=${cap}`;
  }

  // Merge-suggestion card. pair is [target, source] in the direction the
  // owner would confirm: the target stays and keeps its name, the source
  // merges into it. Score and reason labels render verbatim from the
  // payload; the pair audience badge is always shown (general included) so
  // an all-audiences list never hides which audience a pair belongs to.
  // The card itself is not focusable and has no key handler, so Enter can
  // only ever activate the button or link actually focused — never a merge
  // confirm by accident. opts: score, audience, reasons (objects or plain
  // strings), ttlDays, busy/busyAction/busyLabel, error, focusId (stamped
  // on the buttons as data-focus-key so the caller can restore focus after
  // a repaint), onAccept, onSwap, onDismiss, onRefresh (shown with error).
  function mergeSuggestionCard(pair, opts = {}) {
    const [target, source] = pair;
    const num = opts.num || ((n) => String(Number(n) || 0));
    const busy = !!opts.busy;
    const focusKey = (action) => (opts.focusId ? `${opts.focusId}:${action}` : null);
    const side = (vm, role) => {
      const counts = (vm.counts || [])
        .map((c) => `${num(c.value)} ${c.value === 1 && c.key === 'aliases' ? 'alias' : c.label.toLowerCase()}`)
        .join(' · ');
      const aliases = (vm.aliases || []).slice(0, 6);
      const moreAliases = (vm.aliases || []).length - aliases.length;
      return el('div', { class: 'creator-suggestion-side' },
        el('span', { class: 'who' }, avatarDisc(vm),
          el('a', { href: vm.href }, vm.name), ' ', audienceBadge(vm.status)),
        el('div', { class: 'muted small creator-suggestion-role' }, role),
        vm.accounts.length
          ? el('div', { class: 'creator-card-accounts' }, accountChips(vm))
          : vm.sites.length ? el('div', { class: 'muted small' }, vm.sites.join(', ')) : null,
        aliases.length
          ? el('div', { class: 'creator-card-accounts' },
            aliases.map((a) => el('span', { class: 'chip' }, a.name)),
            moreAliases > 0 ? el('span', { class: 'chip' }, `+${moreAliases} more`) : null)
          : null,
        counts ? el('div', { class: 'muted small' }, counts) : null);
    };
    const reasons = (opts.reasons || [])
      .map((r) => (typeof r === 'string' ? { label: r, detail: '' } : r))
      .filter((r) => r && r.label);
    return el('div', { class: 'creator-suggestion' },
      el('div', { class: 'creator-suggestion-head' },
        opts.score !== null && opts.score !== undefined
          ? el('span', {
            class: 'chip creator-suggestion-score',
            title: 'How strongly the names and accounts match; a suggestion, not proof',
          }, `Score ${num(opts.score)}`)
          : null,
        opts.audience ? audienceBadge(opts.audience) : null,
        el('span', { class: 'muted small' }, 'Possible duplicate — nothing merges until you confirm.')),
      el('div', { class: 'creator-suggestion-pair' },
        side(target, `Stays — keeps the name "${target.name}"`),
        el('span', { class: 'creator-suggestion-arrow', 'aria-hidden': 'true' }, '←'),
        side(source, `Merges into "${target.name}", then goes away`)),
      reasons.length
        ? el('ul', { class: 'creator-suggestion-reasons' },
          reasons.map((r) => el('li', null, r.label,
            r.detail && r.detail !== r.label
              ? el('span', { class: 'muted' }, ` — ${r.detail}`)
              : null)))
        : null,
      opts.error ? el('p', { class: 'bad-t small', role: 'alert' }, opts.error) : null,
      el('div', { class: 'toolbar creator-suggestion-actions' },
        el('button', {
          class: 'btn small', type: 'button', disabled: busy,
          'data-focus-key': focusKey('merge'), onclick: opts.onAccept || null,
        }, busy && opts.busyAction === 'merge' && opts.busyLabel ? opts.busyLabel : 'Merge…'),
        opts.onSwap
          ? el('button', {
            class: 'btn small ghost', type: 'button', disabled: busy,
            'data-focus-key': focusKey('swap'), onclick: opts.onSwap,
          }, 'Swap direction')
          : null,
        el('button', {
          class: 'btn small ghost', type: 'button', disabled: busy,
          'data-focus-key': focusKey('dismiss'), onclick: opts.onDismiss || null,
        }, busy && opts.busyAction === 'dismiss' && opts.busyLabel
          ? opts.busyLabel
          : opts.ttlDays ? `Not the same person (${opts.ttlDays} days)` : 'Not the same person'),
        opts.onRefresh && opts.error
          ? el('button', {
            class: 'btn small ghost', type: 'button', disabled: busy,
            'data-focus-key': focusKey('refresh'), onclick: opts.onRefresh,
          }, 'Refresh suggestions')
          : null));
  }


  // --- P5 pure list/detail helpers (no fetching, no audience decision) -----
  // Directory search over the already-loaded list only: the caller labels
  // it as such when its source offers no server search. Matches the name
  // and aliases, case- and accent-folded.
  const foldText = (v) => String(v || '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '').trim();
  function searchCreators(vms, words) {
    const w = foldText(words);
    if (!w) return (vms || []).slice();
    return (vms || []).filter((vm) => foldText(vm.name).includes(w)
      || (vm.aliases || []).some((a) => foldText(a.name).includes(w)));
  }
  // Sort the loaded list. 'upstream' keeps the source order; 'name' is A-Z;
  // 'clips' is most of the labelled count named by countKey first (a creator
  // without that count sorts last, never as a fake zero among real zeros
  // is not distinguished: missing counts as -1). Stable for ties.
  function sortCreators(vms, mode, countKey = 'clips') {
    const list = (vms || []).map((vm, i) => [vm, i]);
    if (mode === 'name') list.sort((a, b) => foldText(a[0].name).localeCompare(foldText(b[0].name)) || a[1] - b[1]);
    else if (mode === 'clips') {
      const val = (vm) => {
        const c = (vm.counts || []).find((x) => x.key === countKey);
        return c ? c.value : -1;
      };
      list.sort((a, b) => val(b[0]) - val(a[0]) || a[1] - b[1]);
    }
    return list.map(([vm]) => vm);
  }
  // Follow a creator detail's redirect/merged_into chain to the surviving
  // creator, bounded: at most maxHops follows, a loop or an over-long chain
  // throws { code: 'redirect-loop' } instead of rendering a merged-away
  // creator as current. load(id) resolves to the raw detail record.
  async function followCreatorRedirects(startId, load, maxHops = 5) {
    const seen = new Set();
    let id = startId;
    for (let hop = 0; ; hop++) {
      if (seen.has(id)) throw Object.assign(new Error('Creator redirect loop'), { code: 'redirect-loop' });
      seen.add(id);
      const detail = await load(id);
      const next = detail && Number.isSafeInteger(detail.redirect) && detail.redirect > 0
        ? detail.redirect
        : detail && Number.isSafeInteger(detail.merged_into) && detail.merged_into > 0
          ? detail.merged_into : null;
      if (!next || next === id) return { detail, id, hops: hop };
      if (hop >= maxHops) throw Object.assign(new Error('Too many creator redirects'), { code: 'redirect-loop' });
      id = next;
    }
  }
  // Creator detail links: https only (anything else is dropped, never
  // rendered), label falls back to kind, then the host. Duplicates by URL
  // collapse to the first.
  function httpsCreatorLinks(links) {
    const out = [];
    const seen = new Set();
    for (const l of Array.isArray(links) ? links : []) {
      const url = l && typeof l.url === 'string' ? l.url : '';
      if (!/^https:\/\/[^\s]+$/i.test(url) || seen.has(url)) continue;
      seen.add(url);
      let host = '';
      try { host = new URL(url).hostname; } catch { continue; }
      out.push({ kind: String(l.kind || ''), url, label: String(l.label || l.kind || host) });
    }
    return out;
  }
  // An opaque integer cursor from a clips page, or null when the source
  // sent none or something unusable (never invent a page).
  const cursorValue = (v) => (Number.isSafeInteger(v) ? v : null);
  // Follow toggle plan for a reported following state: the optimistic value
  // to paint at once and the method that asks the source; on failure the
  // caller paints `was` back (the feed's optimistic+rollback pattern).
  const followTogglePlan = (following) => ({
    was: !!following,
    optimistic: !following,
    method: following ? 'DELETE' : 'POST',
  });

  // --- 3.1.2: verified cross-app links + exact media dedupe -----------------
  // Pure models/panels like the rest of this file: callers fetch and confirm;
  // nothing here links, unlinks or classifies by itself. A suggestion is an
  // exact name/handle match shown for the owner's confirm, never applied.
  const LINK_APP_LABELS = { tikshortis: 'TikShortis', social: 'Social & Photos', adshortis: 'Adshortis', adflix: 'Adflix' };
  const linkLabel = (l) => `${LINK_APP_LABELS[l.app] || l.app} ${l.kind} ${l.handle ? '@' + l.handle : (l.name || l.refId)}`;
  // Audience rule mirrored for display only (server enforces on write):
  // 18+ only to 18+; general and unclassified may link, never to 18+.
  const linkAudienceOk = (a, b) => (normaliseAudience(a) === 'adult') === (normaliseAudience(b) === 'adult');

  // A title that is only a raw id (digits / hex / a long token) is not a
  // caption; a real caption from a linked source wins over it.
  const isRawIdTitle = (t) => {
    const v = String(t || '').trim();
    return !v || /^[\d][\d._-]*$/.test(v) || /^[0-9a-f]{16,}$/i.test(v) || /^\S{24,}$/.test(v);
  };
  const displayTitle = (item) => {
    const it = item || {};
    const cands = [it.caption, it.title, it.filename].filter((x) => typeof x === 'string' && x.trim());
    return cands.find((x) => !isRawIdTitle(x)) || cands[0] || '';
  };
  // Exact dedupe key, or null when nothing stable identifies the clip.
  // Sources, strongest first: sha256, an explicit source id / registry
  // itemKey (id:<site>:<id>), a long numeric id in the source URL, then a
  // long numeric id embedded in filename/title (TikTok/Facebook ids ride
  // in file names). Title text alone never makes a key: two distinct
  // clips that merely share a caption stay two clips.
  function mediaDedupeKey(item) {
    const it = item || {};
    if (typeof it.sha256 === 'string' && /^[0-9a-f]{32,}$/i.test(it.sha256)) return `sha:${it.sha256.toLowerCase()}`;
    if (typeof it.itemKey === 'string' && /^id:[^:]+:.+/.test(it.itemKey)) return `item:${it.itemKey.toLowerCase()}`;
    if (it.sourceId != null && String(it.sourceId).trim()) {
      return `src:${String(it.site || it.source || '').toLowerCase()}:${String(it.sourceId).trim().toLowerCase()}`;
    }
    const url = String(it.sourceUrl || '');
    const um = /(?:video|reel|watch|p|status)[=/](\d{8,})/i.exec(url) || /[?&]v=(\d{8,})/.exec(url);
    if (um) return `urlid:${um[1]}`;
    for (const text of [it.filename, it.title]) {
      const m = /(?:^|[^\d])(\d{10,})(?:[^\d]|$)/.exec(String(text || ''));
      if (m) return `fileid:${m[1]}`;
    }
    return null;
  }
  // Display dedupe of a combined list: the same clip from two sources is
  // shown once, carrying every source badge, the best (caption) title and
  // a thumbnail when any copy has one. Exact keys only (above); items
  // without a key are never merged. Input untouched.
  function dedupeMediaItems(items) {
    const out = [];
    const byKey = new Map();
    let deduped = 0;
    for (const raw of items || []) {
      const it = { ...raw };
      it.sources = [...new Set([...(it.sources || []), it.sourceLabel || it.source].filter(Boolean))];
      it.title = displayTitle(it);
      const key = mediaDedupeKey(it);
      it.dedupeKey = key;
      if (key && byKey.has(key)) {
        deduped++;
        const kept = byKey.get(key);
        kept.sources = [...new Set([...kept.sources, ...it.sources])];
        kept.sourceLabel = kept.sources.join(' + ');
        if (isRawIdTitle(kept.title) && !isRawIdTitle(it.title)) kept.title = it.title;
        if (!kept.thumbnail && it.thumbnail) kept.thumbnail = it.thumbnail;
        if (kept.duration == null && it.duration != null) kept.duration = it.duration;
        kept.copies = (kept.copies || 1) + 1;
        continue;
      }
      if (key) byKey.set(key, it);
      out.push(it);
    }
    return { items: out, deduped };
  }
  // Folder-source honesty label: verified only when a verified link to
  // that app exists; otherwise the name-matched wording stays.
  function folderSourceNote(verifiedApps) {
    const apps = (verifiedApps || []).map((a) => LINK_APP_LABELS[a] || a);
    return apps.length
      ? `Folder sources from ${apps.join(', ')} are verified-linked to this profile; other folder sources are name-matched, not verified. Duplicates across sources are shown once.`
      : 'Folder sources are name-matched library files, not verified links. Link this profile in Accounts to verify a source. Duplicates across sources are shown once.';
  }

  // Accounts-tab link panel. opts: links (current, with audienceOk),
  // suggestions [{label, detail, onLink}], onUnlink(link), onSearch(q)
  // -> Promise<[{label, detail, onLink}]>, searchLabel, emptyText,
  // confirmFn(text)->bool. Link/unlink always ask first; a suggestion
  // button does nothing until the owner confirms.
  function profileLinkPanel(opts = {}) {
    const confirmFn = opts.confirmFn || ((t) => typeof confirm === 'function' && confirm(t));
    const box = el('div', { class: 'u-link-panel' });
    const status = el('p', { class: 'muted small', role: 'status' });
    const resultBox = el('div', { class: 'u-link-results' });
    const candidateRow = (c, verb) => el('div', { class: 'u-link-row' },
      el('span', null, el('b', null, c.label), c.detail ? el('span', { class: 'muted small' }, ` — ${c.detail}`) : null),
      el('button', {
        type: 'button', class: 'btn small',
        onclick: async (e) => {
          if (!confirmFn(`${verb} ${c.label}? This records a verified link; no media is moved or merged.`)) return;
          e.currentTarget.disabled = true;
          try { await c.onLink(); } catch (err) { status.textContent = err.message; e.currentTarget.disabled = false; }
        },
      }, verb));
    const parts = [el('h3', { class: 'u-link-title' }, 'Verified profile links')];
    const links = opts.links || [];
    if (links.length) {
      parts.push(el('div', { class: 'u-link-list' }, links.map((l) => el('div', { class: 'u-link-row' },
        el('span', null,
          el('span', { class: 'chip' }, linkLabel(l)),
          ' ', audienceBadge(l.audience),
          l.audienceOk === false
            ? el('span', { class: 'bad-t small' }, ' audience changed since linking — not combined; unlink or re-check')
            : el('span', { class: 'muted small' }, ' verified')),
        el('button', {
          type: 'button', class: 'btn small ghost danger',
          onclick: async (e) => {
            if (!confirmFn(`Unlink ${linkLabel(l)}? The profiles and their media stay; only the verified link goes.`)) return;
            e.currentTarget.disabled = true;
            try { await opts.onUnlink(l); } catch (err) { status.textContent = err.message; e.currentTarget.disabled = false; }
          },
        }, 'Unlink')))));
    } else {
      parts.push(el('p', { class: 'muted small' }, opts.emptyText || 'No verified link yet. A matching name or handle elsewhere is only a suggestion until you confirm it.'));
    }
    if ((opts.suggestions || []).length) {
      parts.push(el('h4', { class: 'u-link-sub' }, 'Suggestions (exact name or handle — confirm to link)'));
      parts.push(el('div', { class: 'u-link-list' }, opts.suggestions.map((c) => candidateRow(c, 'Link'))));
    }
    if (opts.onSearch) {
      const input = el('input', { type: 'search', class: 'field', placeholder: opts.searchLabel || 'Search to link', 'aria-label': opts.searchLabel || 'Search to link' });
      const run = async () => {
        const q = input.value.trim();
        if (!q) return;
        status.textContent = 'Searching ...';
        try {
          const hits = await opts.onSearch(q);
          status.textContent = hits.length ? '' : 'No match. Try the exact handle or name.';
          resultBox.replaceChildren(...hits.map((c) => candidateRow(c, 'Link')));
        } catch (err) { status.textContent = err.message; }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
      parts.push(el('div', { class: 'u-link-search' }, input,
        el('button', { type: 'button', class: 'btn small ghost', onclick: run }, 'Search')));
    }
    parts.push(status, resultBox);
    box.replaceChildren(...parts);
    return box;
  }

  // Thin client for the hub link endpoints (the one fetching helper in
  // this file; everything above stays pure). Same-origin, admin session.
  async function linkApi(path, body) {
    const r = await fetch(path, {
      credentials: 'same-origin',
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.ok === false) throw new Error((d && d.error) || `HTTP ${r.status}`);
    return d;
  }
  // Accounts-tab panel for an external entry (TikShortis/Social/Adshortis/
  // Adflix): current verified link to a hub profile, exact-match
  // suggestions, search hub profiles and link, unlink. identity:
  // { app, kind, refId, handle, name, audience }. opts.onChanged(links)
  // fires after a link/unlink so the entry can repaint its header/media.
  function externalLinkPanel(identity, opts = {}) {
    const box = el('div', { class: 'u-link-wrap' }, el('p', { class: 'muted small' }, 'Loading verified links ...'));
    const q = new URLSearchParams(Object.entries(identity).filter(([, v]) => v != null && v !== ''));
    let links = [];
    let suggestions = [];
    const paint = () => {
      box.replaceChildren(profileLinkPanel({
        links,
        suggestions: suggestions.map((sg) => ({
          label: `Manage Profiles: ${sg.name}`,
          detail: `${sg.reason} (${audienceLabel(sg.status)})`,
          onLink: () => doLink(sg.profileId),
        })),
        emptyText: 'No verified link to a Manage Profiles profile yet. A matching name or handle is only a suggestion until you confirm it.',
        searchLabel: 'Search Manage Profiles to link',
        onSearch: async (term) => {
          const d = await linkApi(`/api/hub/profiles?q=${encodeURIComponent(term)}&limit=20`);
          return (d.items || [])
            .filter((pr) => linkAudienceOk(pr.status, identity.audience))
            .filter((pr) => !links.some((l) => l.profileId === pr.id))
            .map((pr) => ({
              label: `Manage Profiles: ${pr.name}`,
              detail: `${audienceLabel(pr.status)} · ${pr.files} downloaded`,
              onLink: () => doLink(pr.id),
            }));
        },
        onUnlink: async (l) => {
          await linkApi(`/api/hub/profile-links/${l.id}/unlink`, { confirm: true });
          await load();
          if (opts.onChanged) opts.onChanged(links);
        },
      }));
    };
    const doLink = async (profileId) => {
      await linkApi(`/api/hub/profiles/${profileId}/links`, { ...identity, confirm: true });
      await load();
      if (opts.onChanged) opts.onChanged(links);
    };
    const load = async () => {
      const d = await linkApi(`/api/hub/profile-links?${q}`);
      links = d.links || [];
      suggestions = d.suggestions || [];
      paint();
    };
    load().catch((e) => box.replaceChildren(el('p', { class: 'muted small' }, `Verified links unavailable: ${e.message}`)));
    return box;
  }

  const creators = {
    fromHubProfile,
    fromAdsCreator,
    fromAdflixStudio,
    fromAdflixPerformer,
    fromTikCreator,
    fromSocialCreator,
    normaliseAudience,
    audienceBadge,
    avatarDisc,
    accountChips,
    aliasChips,
    accountLabel,
    accountKey,
    identityKey,
    creatorRow,
    creatorCard,
    creatorTileCard,
    creatorHeader,
    universalProfile,
    universalTabModel,
    universalAccountsPanel,
    universalInfoPanel,
    universalHeaderModel,
    SOURCE_LABELS,
    MEDIA_LAYOUTS,
    normaliseLayout,
    clockText,
    mediaItemModel,
    filterMediaItems,
    mediaSources,
    universalMediaCard,
    universalMediaControls,
    applyMediaLayout,
    verifiedGroups,
    combineVerifiedMedia,
    universalSourceSwitch,
    UNIVERSAL_TABS,
    mediaGrid,
    fillMediaGrid,
    mergeBarParts,
    mergeSuggestionCard,
    mergeSuggestionView,
    mergeSuggestionPlan,
    mergeConfirmText,
    mergeSuggestionsQuery,
    audienceLabel,
    searchCreators,
    sortCreators,
    followCreatorRedirects,
    httpsCreatorLinks,
    cursorValue,
    followTogglePlan,
    LINK_APP_LABELS, linkLabel, linkAudienceOk, isRawIdTitle, displayTitle,
    mediaDedupeKey, dedupeMediaItems, folderSourceNote, profileLinkPanel, linkApi, externalLinkPanel,
  };
  shared.creators = creators;
  if (typeof module !== 'undefined' && module.exports) module.exports = creators;
})();
