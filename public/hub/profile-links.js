'use strict';
// Grabbit 3.1.2 verified profile links: the fetching half. The pure panel
// and models live in shared/creators.js (which fetches nothing and names
// no API, isolation S5); this file only talks to the hub link endpoints
// and renders that panel for an external entry. It lives outside
// shared/ because shared code names no API at all. It names no app gateway:
// candidate search in another app stays with that app's module.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;
  const shared = (root.GrabbitShared = root.GrabbitShared || {});
  const CR = shared.creators;
  // DOM builder shared with the panel; this file has none of its own.
  const el = CR.el;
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
  const owner = () => links[0] || null;
  const asRow = (profileId, label, detail) => {
    const o = owner();
    const other = o && o.profileId !== profileId;
    return {
      label, detail,
      linkedTo: other ? { profileId: o.profileId, name: o.profileName || `#${o.profileId}`, href: `#/profiles?id=${o.profileId}` } : null,
      onMove: other ? async () => {
        await linkApi(`/api/hub/profile-links/${o.id}/move`, { toProfileId: profileId, confirm: true });
        await load();
        if (opts.onChanged) opts.onChanged(links);
      } : null,
      onLink: () => doLink(profileId),
    };
  };
  const paint = () => {
    box.replaceChildren(CR.profileLinkPanel({
      links,
      suggestions: suggestions.map((sg) => asRow(sg.profileId,
        `Manage Profiles: ${sg.name}`,
        `${sg.reason} (${CR.audienceLabel(sg.status)})`)),
      emptyText: 'No verified link to a Manage Profiles profile yet. A matching name or handle is only a suggestion until you confirm it.',
      searchLabel: 'Search Manage Profiles to link',
      onSearch: async (term) => {
        const d = await linkApi(`/api/hub/profiles?q=${encodeURIComponent(term)}&limit=20`);
        return (d.items || [])
          .filter((pr) => CR.linkAudienceOk(pr.status, identity.audience))
          .filter((pr) => !links.some((l) => l.profileId === pr.id))
          .map((pr) => asRow(pr.id,
            `Manage Profiles: ${pr.name}`,
            `${CR.audienceLabel(pr.status)} · ${pr.files} downloaded`));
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

  shared.profileLinks = { linkApi, externalLinkPanel };
  if (typeof module !== 'undefined' && module.exports) module.exports = shared.profileLinks;
})();
