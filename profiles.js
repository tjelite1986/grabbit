'use strict';
// Grabbit 2.0 profile store: one creator profile holds many platform accounts
// (TikTok, Instagram, Facebook, ...) and the creator names that appear in
// downloaded file names (aliases). Pure functions over a plain object; the
// server reads and writes it as profiles.json. Nothing here touches files on
// disk or the downloaded registry.
//
// Rules, each one a promise to the owner:
// - A file name's creator is never lost. Every alias seen in the registry
//   belongs to exactly one profile. Aliases are only ever moved (merge, split),
//   never removed, so the link filename -> creator -> profile always resolves.
// - General and adult never mix. An alias is keyed by audience + name, the
//   audience coming from the registry channel (`18plus` is adult, everything
//   else general). The same name in both channels makes two profiles, and a
//   merge across audiences is refused. A manually created profile must name its
//   audience; there is no default, because the default would be a permission.
// - Classification is by hand only. A profile is general for the audience
//   gate when the owner created it by hand or classified it general in the
//   review queue; one the registry sync created stays unclassified until then.
//   `audience` stays the registry bucket the aliases are keyed by and never
//   changes; `classifiedAs` holds the owner's decision. Anything 18+ (the
//   bucket or the decision) makes the profile 18+, and an 18+ profile is never
//   classified general again.
// - Source info is kept. Each account records where it came from (`manual`,
//   or the importer that will add it later) and when; a merge keeps every
//   account, and each profile remembers the ids merged into it.
//
// Grabbit 3.1 P1 contracts (FROZEN-BY-PIP-PENDING-REVIEW, 20 Dec 2026; Pip
// built Claude's assigned backend part at the Boss's instruction, Codex/Claude
// freeze review still owed): merge suggestions below are read-only advice.
// They never merge anything; accepting one is the existing manual merge()
// above, with its own refusals and audit log entry. A pair is suggested only
// when merge() would accept its audiences: same registry bucket, and either
// both effectively 18+ or both not. An unclassified profile may therefore be
// paired with a general or another unclassified profile of the same bucket
// (labelled 'unknown', never 'general'), and never with an 18+ one.

const hub = require('./hub');

const VERSION = 1;
const AUDIENCES = ['general', 'adult'];
const LOG_MAX = 1000;
const LIMITS = { name: 100, note: 1000, handle: 100, url: 2000, platform: 30, accounts: 50 };
// Platforms the UI offers. Any lowercase slug is accepted so a new site needs no code change.
const PLATFORMS = ['tiktok', 'instagram', 'facebook', 'youtube', 'x', 'reddit', 'snapchat', 'twitch', 'other'];

class ProfileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new ProfileError(400, msg);

function emptyStore() {
  return { version: VERSION, nextId: 1, profiles: [], log: [], mergeSuggestionDismissals: [], links: [], nextLinkId: 1 };
}

// --- Grabbit 3.1.2: verified cross-app profile links -------------------------
// One row links one hub profile to one creator record in another app
// (TikShortis person/profile, Social creator, Adshortis person/creator,
// Adflix studio/performer). A link exists only because the owner confirmed
// it by hand: exact handle/name matches are suggestions (linkSuggestions,
// read-only) and are never applied automatically. Audience rule, enforced
// here on every write: 18+ links only to 18+; general and unclassified may
// link to each other (linking never classifies anything), and neither may
// link to 18+. If a later classification makes a stored link incompatible,
// the link is kept, flagged audienceOk:false on read, and excluded from
// combined views until the owner unlinks it -- never silently deleted.
const LINK_APPS = {
  tikshortis: ['person', 'profile'],
  social: ['creator'],
  adshortis: ['person', 'creator'],
  adflix: ['studio', 'performer'],
};
const LINK_AUDIENCES = ['general', 'unknown', 'adult'];
const linkRefKey = (app, kind, refId) => `${app}:${kind}:${String(refId).toLowerCase()}`;
function linkAudienceOk(profileAudience, targetAudience) {
  const a = LINK_AUDIENCES.includes(profileAudience) ? profileAudience : 'unknown';
  const b = LINK_AUDIENCES.includes(targetAudience) ? targetAudience : 'unknown';
  return (a === 'adult') === (b === 'adult');
}
function cleanLinkRef(raw) {
  const input = raw || {};
  const app = cleanText(input.app, 30, 'app', { required: true }).toLowerCase();
  if (!Object.hasOwn(LINK_APPS, app)) throw bad(`app must be one of ${Object.keys(LINK_APPS).join(', ')}`);
  const kind = cleanText(input.kind, 30, 'kind', { required: true }).toLowerCase();
  if (!LINK_APPS[app].includes(kind)) throw bad(`kind for ${app} must be one of ${LINK_APPS[app].join(', ')}`);
  const refId = cleanText(input.refId, 200, 'refId', { required: true });
  const audience = LINK_AUDIENCES.includes(input.audience) ? input.audience : null;
  if (!audience) throw bad('audience must be general, unknown or adult');
  // The app decides its own audience where it is fixed: Adshortis and
  // Adflix are 18+ apps, TikShortis here is the general channel. A claim
  // that contradicts that is refused, never stored.
  if ((app === 'adshortis' || app === 'adflix') && audience !== 'adult') throw bad(`${app} is 18+; its links are 18+ only`);
  if (app === 'tikshortis' && audience === 'adult') throw bad('TikShortis links here are the general channel, never 18+');
  return {
    app, kind, refId, audience,
    handle: cleanText(input.handle, LIMITS.handle, 'handle').replace(/^@+/, '') || null,
    name: cleanText(input.name, LIMITS.name, 'name') || null,
  };
}
function normalizeLinks(raw, profileIds) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const l of raw) {
    // A malformed stored link is damage, like a malformed profile: refuse
    // rather than silently dropping a link the owner made by hand.
    if (!l || !Number.isInteger(l.id) || l.id < 1 || !profileIds.has(l.profileId)) throw new Error('profiles.json: a stored link is malformed');
    const ref = cleanLinkRef(l);
    const key = linkRefKey(ref.app, ref.kind, ref.refId);
    if (seen.has(key)) throw new Error(`profiles.json: link ref ${key} is linked twice`);
    seen.add(key);
    out.push({ id: l.id, profileId: l.profileId, ...ref, createdAt: Number(l.createdAt) || 0, source: 'manual' });
  }
  return out.sort((a, b) => a.id - b.id);
}
function linkView(store, link) {
  const p = store.profiles.find((x) => x.id === link.profileId) || null;
  const profileAudience = p ? effectiveAudience(p) : 'unknown';
  return {
    ...link,
    profileName: p ? p.name : null,
    profileAudience,
    audienceOk: !!p && linkAudienceOk(profileAudience, link.audience),
  };
}
const linksOfProfile = (store, profileId) =>
  (store.links || []).filter((l) => l.profileId === Number(profileId)).map((l) => linkView(store, l));
const linksOfRef = (store, app, kind, refId) =>
  (store.links || []).filter((l) => linkRefKey(l.app, l.kind, l.refId) === linkRefKey(app, kind, refId))
    .map((l) => linkView(store, l));
// Exact-match suggestions only: a hub profile whose name, alias or account
// handle equals the candidate's handle or name (case/accents/punctuation
// folded), audience-compatible and not already linked to this ref. Read
// only -- nothing here writes, links or classifies.
function linkSuggestions(store, raw) {
  const ref = cleanLinkRef(raw);
  const wanted = new Set([ref.handle, ref.name].filter(Boolean).map(compactName).filter(Boolean));
  if (!wanted.size) return [];
  const linked = new Set(linksOfRef(store, ref.app, ref.kind, ref.refId).map((l) => l.profileId));
  const out = [];
  for (const p of store.profiles) {
    if (linked.has(p.id)) continue;
    if (!linkAudienceOk(effectiveAudience(p), ref.audience)) continue;
    const names = [p.name, ...(p.aliases || []).map((a) => a.name), ...(p.accounts || []).map((a) => a.handle)];
    const hit = names.find((n) => wanted.has(compactName(n)));
    if (hit) out.push({ profileId: p.id, name: p.name, status: effectiveAudience(p), matched: hit, reason: 'exact name or handle match' });
  }
  return out.sort((a, b) => a.profileId - b.profileId).slice(0, 20);
}
function linkProfile(store, profileId, raw, now) {
  if (!raw || raw.confirm !== true) throw bad('linking needs the owner\'s explicit confirm');
  const ref = cleanLinkRef(raw);
  const next = clone(store);
  next.links = Array.isArray(next.links) ? next.links : [];
  const p = findProfile(next, profileId);
  if (!linkAudienceOk(effectiveAudience(p), ref.audience)) {
    throw new ProfileError(409,
      `"${p.name}" is ${effectiveAudience(p) === 'adult' ? '18+' : effectiveAudience(p)} and this ${ref.app} ${ref.kind} is ${ref.audience === 'adult' ? '18+' : ref.audience}; 18+ only links to 18+`);
  }
  const key = linkRefKey(ref.app, ref.kind, ref.refId);
  const existing = next.links.find((l) => linkRefKey(l.app, l.kind, l.refId) === key);
  if (existing) {
    if (existing.profileId === p.id) return { store, link: linkView(store, existing), already: true };
    const other = next.profiles.find((x) => x.id === existing.profileId);
    throw new ProfileError(409, `this ${ref.app} ${ref.kind} is already linked to profile "${other ? other.name : existing.profileId}"; unlink it there first`);
  }
  const link = { id: next.nextLinkId || 1, profileId: p.id, ...ref, createdAt: now, source: 'manual' };
  next.nextLinkId = link.id + 1;
  next.links.push(link);
  logEntry(next, now, 'link', { id: p.id, linkId: link.id, app: ref.app, kind: ref.kind, refId: ref.refId });
  const problems = check(next);
  if (problems.length) throw new Error(`link broke the store: ${problems.join('; ')}`);
  return { store: next, link: linkView(next, link), already: false };
}
// Move a verified link to another hub profile in one store write (the
// owner confirmed; audit-logged). Used when a suggestion turns out to be
// linked to a near-duplicate profile: no unlink-then-relink window where
// the link is missing, and the audience rule is re-checked for the target.
function moveLink(store, linkId, raw, now) {
  if (!raw || raw.confirm !== true) throw bad('moving a link needs the owner\'s explicit confirm');
  const next = clone(store);
  next.links = Array.isArray(next.links) ? next.links : [];
  const link = next.links.find((l) => l.id === Number(linkId));
  if (!link) throw new ProfileError(404, 'No such link');
  const target = findProfile(next, raw.toProfileId);
  if (target.id === link.profileId) return { store, link: linkView(store, link), already: true };
  if (!linkAudienceOk(effectiveAudience(target), link.audience)) {
    throw new ProfileError(409,
      `"${target.name}" is ${effectiveAudience(target) === 'adult' ? '18+' : effectiveAudience(target)} and this ${link.app} ${link.kind} is ${link.audience === 'adult' ? '18+' : link.audience}; 18+ only links to 18+`);
  }
  const from = link.profileId;
  link.profileId = target.id;
  logEntry(next, now, 'move-link', { id: target.id, from, linkId: link.id, app: link.app, kind: link.kind, refId: link.refId });
  const problems = check(next);
  if (problems.length) throw new Error(`move-link broke the store: ${problems.join('; ')}`);
  return { store: next, link: linkView(next, link), already: false };
}
// Ownership of candidate refs, for marking already-linked suggestions
// before the owner clicks into a 409. Read only; capped like suggestions.
function linkOwners(store, rawRefs) {
  const refs = (Array.isArray(rawRefs) ? rawRefs : []).slice(0, 50);
  return refs.map((raw) => {
    const ref = cleanLinkRef(raw);
    const hit = linksOfRef(store, ref.app, ref.kind, ref.refId)[0] || null;
    return {
      app: ref.app, kind: ref.kind, refId: ref.refId,
      linkId: hit ? hit.id : null,
      profileId: hit ? hit.profileId : null,
      profileName: hit ? hit.profileName : null,
    };
  });
}
function unlinkProfile(store, linkId, raw, now) {
  if (!raw || raw.confirm !== true) throw bad('unlinking needs the owner\'s explicit confirm');
  const next = clone(store);
  next.links = Array.isArray(next.links) ? next.links : [];
  const i = next.links.findIndex((l) => l.id === Number(linkId));
  if (i < 0) throw new ProfileError(404, 'No such link');
  const [gone] = next.links.splice(i, 1);
  logEntry(next, now, 'unlink', { id: gone.profileId, linkId: gone.id, app: gone.app, kind: gone.kind, refId: gone.refId });
  return { store: next, link: linkView(next, gone) };
}

const CLASSIFY_MAX = 5000;
// Why a classification was made, kept on the profile and in its log entry so
// every decision can be traced.
const CLASSIFY_REASONS = ['hand', 'source-suggestion'];

// The audience the gate reads for a profile: 'adult', 'general' or 'unknown'.
function effectiveAudience(p) {
  if (!p) return 'unknown';
  if (p.audience === 'adult' || p.classifiedAs === 'adult') return 'adult';
  if (p.audience === 'general' && (p.origin === 'manual' || p.classifiedAs === 'general')) return 'general';
  return 'unknown';
}

const audienceOfChannel = (channel) => (channel === '18plus' ? 'adult' : 'general');
const aliasKey = (audience, name) => `${audience}:${String(name).toLowerCase()}`;
const accountKey = (a) => `${a.platform}:${a.handle.toLowerCase()}`;

// Control characters and surrounding space out; length capped.
function cleanText(v, max, field, { required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${field} must be text`);
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (required && !s) throw bad(`${field} is required`);
  if (s.length > max) throw bad(`${field} is longer than ${max} characters`);
  return s;
}

function cleanAccount(raw, now) {
  if (!raw || typeof raw !== 'object') throw bad('an account must be an object');
  const platform = cleanText(raw.platform, LIMITS.platform, 'platform', { required: true }).toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(platform)) throw bad('platform must be a lowercase name such as tiktok');
  const handle = cleanText(raw.handle, LIMITS.handle, 'handle', { required: true }).replace(/^@+/, '');
  if (!handle) throw bad('handle is required');
  let url = cleanText(raw.url, LIMITS.url, 'url') || null;
  if (url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      throw bad('url is not a valid address');
    }
    // Only web links, so an edited profile cannot carry a javascript: link.
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad('url must start with https://');
    url = u.href;
  }
  const source = raw.source === undefined ? 'manual' : cleanText(raw.source, 40, 'source', { required: true });
  const addedAt = Number.isFinite(raw.addedAt) ? raw.addedAt : now;
  return { platform, handle, url, source, addedAt };
}

const DISMISS_MAX = 1000;

// Dismissed merge-suggestion pairs, sanitised on read: malformed entries are
// dropped (a dismissal is advice state, never identity data, so dropping one
// only makes a suggestion reappear). One entry per unordered pair, newest
// dismissal wins, capped at DISMISS_MAX.
function normalizeDismissals(raw) {
  if (!Array.isArray(raw)) return [];
  const byPair = new Map();
  for (const d of raw) {
    if (!d || !Number.isInteger(d.a) || !Number.isInteger(d.b) || d.a < 1 || d.b < 1 || d.a === d.b) continue;
    if (!Number.isFinite(d.dismissedAt) || !Number.isFinite(d.expiresAt)) continue;
    const a = Math.min(d.a, d.b);
    const b = Math.max(d.a, d.b);
    const entry = { a, b, dismissedAt: d.dismissedAt, expiresAt: d.expiresAt };
    const prev = byPair.get(`${a}:${b}`);
    if (!prev || entry.dismissedAt >= prev.dismissedAt) byPair.set(`${a}:${b}`, entry);
  }
  return [...byPair.values()]
    .sort((x, y) => x.dismissedAt - y.dismissedAt || x.a - y.a || x.b - y.b)
    .slice(-DISMISS_MAX);
}

// A stored file read back in. Anything malformed is a bug or hand-editing,
// and refusing to start beats silently dropping a profile.
function normalizeStore(raw) {
  if (raw === null || raw === undefined) return emptyStore();
  if (typeof raw !== 'object' || !Array.isArray(raw.profiles)) throw new Error('profiles.json: not a profile store');
  const store = {
    version: VERSION,
    nextId: Number.isInteger(raw.nextId) && raw.nextId > 0 ? raw.nextId : 1,
    profiles: raw.profiles.map((p) => ({
      id: p.id,
      name: String(p.name || ''),
      audience: p.audience,
      note: String(p.note || ''),
      accounts: Array.isArray(p.accounts) ? p.accounts : [],
      aliases: Array.isArray(p.aliases) ? p.aliases : [],
      mergedFrom: Array.isArray(p.mergedFrom) ? p.mergedFrom : [],
      origin: p.origin || 'manual',
      classifiedAs: p.classifiedAs === undefined ? null : p.classifiedAs,
      classifiedAt: Number(p.classifiedAt) || null,
      // How the owner's decision was made ('hand', or 'source-suggestion' when
      // the owner confirmed a General-source suggestion). Absent on older rows.
      classifiedReason: CLASSIFY_REASONS.includes(p.classifiedReason) ? p.classifiedReason : null,
      createdAt: Number(p.createdAt) || 0,
      updatedAt: Number(p.updatedAt) || 0,
    })),
    log: Array.isArray(raw.log) ? raw.log.slice(-LOG_MAX) : [],
    mergeSuggestionDismissals: normalizeDismissals(raw.mergeSuggestionDismissals),
    links: [],
    nextLinkId: Number.isInteger(raw.nextLinkId) && raw.nextLinkId > 0 ? raw.nextLinkId : 1,
  };
  store.links = normalizeLinks(raw.links, new Set(store.profiles.map((p) => p.id)));
  for (const l of store.links) if (l.id >= store.nextLinkId) store.nextLinkId = l.id + 1;
  for (const p of store.profiles) if (Number.isInteger(p.id) && p.id >= store.nextId) store.nextId = p.id + 1;
  const problems = check(store);
  if (problems.length) throw new Error(`profiles.json: ${problems.join('; ')}`);
  return store;
}

// The invariants. Returns a list of problems; empty means sound.
function check(store) {
  const problems = [];
  const ids = new Set();
  const aliases = new Map();
  const accounts = new Map();
  for (const p of store.profiles) {
    if (!Number.isInteger(p.id) || p.id < 1) problems.push(`bad id ${p.id}`);
    if (ids.has(p.id)) problems.push(`duplicate id ${p.id}`);
    ids.add(p.id);
    if (!AUDIENCES.includes(p.audience)) problems.push(`profile ${p.id} has no audience`);
    if (p.classifiedAs != null && !AUDIENCES.includes(p.classifiedAs)) problems.push(`profile ${p.id} has a bad classification`);
    if (p.audience === 'adult' && p.classifiedAs === 'general') problems.push(`18+ profile ${p.id} is classified general`);
    if (!p.name) problems.push(`profile ${p.id} has no name`);
    for (const a of p.aliases) {
      const k = aliasKey(p.audience, a.name);
      if (aliases.has(k)) problems.push(`alias ${k} is in profiles ${aliases.get(k)} and ${p.id}`);
      aliases.set(k, p.id);
    }
    for (const a of p.accounts) {
      const k = accountKey(a);
      if (accounts.has(k)) problems.push(`account ${k} is in profiles ${accounts.get(k)} and ${p.id}`);
      accounts.set(k, p.id);
    }
  }
  const linkRefs = new Set();
  for (const l of store.links || []) {
    if (!ids.has(l.profileId)) problems.push(`link ${l.id} points at missing profile ${l.profileId}`);
    const k = linkRefKey(l.app, l.kind, l.refId);
    if (linkRefs.has(k)) problems.push(`link ref ${k} is linked twice`);
    linkRefs.add(k);
  }
  return problems;
}

// What the registry knows per alias: { 'general:name' -> { audience, name, files, sites, channels, lastAt } }.
// `channels` holds the registry channels the alias was saved to (null for the
// plain server library); the audience gate reads it, nothing displays it.
// Files are counted once by filename, as in hub.summarize.
function aliasStats(registry) {
  const out = new Map();
  const seen = new Set();
  for (const [key, entry] of Object.entries(registry || {})) {
    const filename = entry && entry.filename;
    if (!filename || seen.has(filename)) continue;
    seen.add(filename);
    const name = hub.creatorOf(filename);
    if (!name) continue;
    const audience = audienceOfChannel(entry.channel);
    const k = aliasKey(audience, name);
    let s = out.get(k);
    if (!s) out.set(k, (s = { audience, name, files: 0, sites: new Set(), channels: new Set(), lastAt: 0 }));
    s.files++;
    s.channels.add(entry.channel || null);
    s.sites.add(hub.siteOf(key));
    s.lastAt = Math.max(s.lastAt, Number(entry.at) || 0);
  }
  return out;
}

function logEntry(store, now, action, detail) {
  store.log.push({ at: now, action, ...detail });
  if (store.log.length > LOG_MAX) store.log.splice(0, store.log.length - LOG_MAX);
}

const clone = (store) => JSON.parse(JSON.stringify(store));

function indexAliases(store) {
  const m = new Map();
  for (const p of store.profiles) for (const a of p.aliases) m.set(aliasKey(p.audience, a.name), p.id);
  return m;
}

// Gives every alias the registry knows and no profile holds a profile of its
// own. Existing profiles are never changed. Returns the same store object when
// nothing was added, so the caller can skip the write.
function sync(store, stats, now) {
  const have = indexAliases(store);
  const missing = [...stats.entries()].filter(([k]) => !have.has(k));
  if (!missing.length) return { store, added: 0 };
  const next = clone(store);
  // Oldest activity first, so ids follow the order creators first appeared.
  missing.sort((a, b) => a[1].lastAt - b[1].lastAt || a[0].localeCompare(b[0]));
  for (const [, s] of missing) {
    next.profiles.push({
      id: next.nextId++,
      name: s.name,
      audience: s.audience,
      note: '',
      accounts: [],
      aliases: [{ name: s.name, addedAt: now }],
      mergedFrom: [],
      origin: 'registry',
      classifiedAs: null,
      classifiedAt: null,
      classifiedReason: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  logEntry(next, now, 'sync', { added: missing.length });
  return { store: next, added: missing.length };
}

function findProfile(store, id) {
  const n = Number(id);
  const p = Number.isInteger(n) ? store.profiles.find((x) => x.id === n) : null;
  if (!p) throw new ProfileError(404, 'No such profile');
  return p;
}

// Accounts for one profile, checked against every other profile.
function cleanAccounts(store, list, ownerId, now) {
  if (!Array.isArray(list)) throw bad('accounts must be a list');
  if (list.length > LIMITS.accounts) throw bad(`at most ${LIMITS.accounts} accounts per profile`);
  const taken = new Map();
  for (const p of store.profiles) if (p.id !== ownerId) for (const a of p.accounts) taken.set(accountKey(a), p);
  const out = [];
  const mine = new Set();
  for (const raw of list) {
    const a = cleanAccount(raw, now);
    const k = accountKey(a);
    if (mine.has(k)) throw bad(`${a.platform} @${a.handle} is listed twice`);
    const other = taken.get(k);
    if (other) throw new ProfileError(409, `${a.platform} @${a.handle} already belongs to profile "${other.name}" (#${other.id}); merge the two instead`);
    mine.add(k);
    out.push(a);
  }
  return out;
}

function create(store, input, now) {
  input = input || {};
  const name = cleanText(input.name, LIMITS.name, 'name', { required: true });
  if (!AUDIENCES.includes(input.audience)) throw bad('audience must be general or adult');
  const next = clone(store);
  const p = {
    id: next.nextId++,
    name,
    audience: input.audience,
    note: cleanText(input.note, LIMITS.note, 'note'),
    accounts: [],
    aliases: [],
    mergedFrom: [],
    origin: 'manual',
    classifiedAs: null,
    classifiedAt: null,
    classifiedReason: null,
    createdAt: now,
    updatedAt: now,
  };
  p.accounts = cleanAccounts(next, input.accounts || [], p.id, now);
  next.profiles.push(p);
  logEntry(next, now, 'create', { id: p.id });
  return { store: next, profile: p };
}

// Edits name, note and accounts. Aliases and audience are not editable here:
// an alias moves only by merge or split, and the audience is fixed.
function update(store, id, input, now) {
  input = input || {};
  if ('audience' in input) throw bad('the audience of a profile cannot be changed');
  if ('aliases' in input) throw bad('aliases move only by merge or split');
  const next = clone(store);
  const p = findProfile(next, id);
  if ('name' in input) p.name = cleanText(input.name, LIMITS.name, 'name', { required: true });
  if ('note' in input) p.note = cleanText(input.note, LIMITS.note, 'note');
  if ('accounts' in input) {
    // An account that is kept keeps its original source and date.
    const before = new Map(p.accounts.map((a) => [accountKey(a), a]));
    p.accounts = cleanAccounts(next, input.accounts, p.id, now).map((a) => {
      const old = before.get(accountKey(a));
      return old ? { ...a, source: old.source, addedAt: old.addedAt } : a;
    });
  }
  p.updatedAt = now;
  logEntry(next, now, 'update', { id: p.id });
  return { store: next, profile: p };
}

// Moves every alias and account of `sourceIds` into `targetId` and removes the
// emptied source profiles. The target keeps its own name.
function merge(store, targetId, sourceIds, now) {
  if (!Array.isArray(sourceIds) || !sourceIds.length) throw bad('choose at least one profile to merge in');
  const next = clone(store);
  const target = findProfile(next, targetId);
  const sources = [...new Set(sourceIds.map(Number))].map((id) => findProfile(next, id));
  if (sources.some((s) => s.id === target.id)) throw bad('a profile cannot be merged into itself');
  for (const s of sources) {
    if (s.audience !== target.audience) {
      throw new ProfileError(409, `"${s.name}" is ${s.audience} and "${target.name}" is ${target.audience}; general and adult profiles are never merged`);
    }
    if ((effectiveAudience(s) === 'adult') !== (effectiveAudience(target) === 'adult')) {
      const which = effectiveAudience(s) === 'adult' ? s : target;
      throw new ProfileError(409, `"${which.name}" is classified 18+; it is never merged with a profile that is not`);
    }
  }
  if (target.accounts.length + sources.reduce((n, s) => n + s.accounts.length, 0) > LIMITS.accounts) {
    throw bad(`the merged profile would have more than ${LIMITS.accounts} accounts`);
  }
  for (const s of sources) {
    target.aliases.push(...s.aliases);
    target.accounts.push(...s.accounts);
    target.mergedFrom.push(s.id, ...s.mergedFrom);
    if (s.note && !target.note.includes(s.note)) target.note = `${target.note}\n${s.note}`.trim().slice(0, LIMITS.note);
  }
  const gone = new Set(sources.map((s) => s.id));
  // Verified cross-app links follow the merged profile.
  for (const l of next.links || []) if (gone.has(l.profileId)) l.profileId = target.id;
  next.profiles = next.profiles.filter((p) => !gone.has(p.id));
  next.mergeSuggestionDismissals = (next.mergeSuggestionDismissals || [])
    .filter((d) => !gone.has(d.a) && !gone.has(d.b));
  target.updatedAt = now;
  logEntry(next, now, 'merge', { id: target.id, merged: [...gone] });
  const problems = check(next);
  if (problems.length) throw new Error(`merge broke the store: ${problems.join('; ')}`);
  return { store: next, profile: target };
}

// The owner's decision for many profiles at once (the review queue).
// General is refused for anything 18+; 18+ may be set on any profile. Returns
// the profiles changed and, per refused id, why.
function classifyProfiles(store, ids, audience, now, { reason = 'hand' } = {}) {
  if (!AUDIENCES.includes(audience)) throw bad('audience must be general or adult');
  if (!CLASSIFY_REASONS.includes(reason)) throw bad(`reason must be one of ${CLASSIFY_REASONS.join(', ')}`);
  if (!Array.isArray(ids) || !ids.length) throw bad('choose at least one profile');
  if (ids.length > CLASSIFY_MAX) throw bad(`at most ${CLASSIFY_MAX} profiles at a time`);
  const next = clone(store);
  const changed = [];
  const skipped = [];
  for (const id of [...new Set(ids.map(Number))]) {
    const p = next.profiles.find((x) => x.id === id);
    if (!p) { skipped.push({ id, reason: 'no such profile' }); continue; }
    if (audience === 'general' && effectiveAudience(p) === 'adult') {
      skipped.push({ id, reason: 'an 18+ profile is never classified general' });
      continue;
    }
    if (p.classifiedAs === audience || (audience === 'general' && effectiveAudience(p) === 'general')) {
      skipped.push({ id, reason: `already ${audience}` });
      continue;
    }
    p.classifiedAs = audience;
    p.classifiedAt = now;
    p.classifiedReason = reason;
    p.updatedAt = now;
    changed.push(p.id);
  }
  if (changed.length) logEntry(next, now, 'classify', { audience, ids: changed, reason });
  const problems = check(next);
  if (problems.length) throw new Error(`classify broke the store: ${problems.join('; ')}`);
  return { store: changed.length ? next : store, changed, skipped };
}

// Moves the chosen aliases and accounts of one profile into a new profile of
// the same audience. Both halves must hold something afterwards, so a split
// can never leave an alias without a profile or make an empty copy.
function split(store, id, input, now) {
  input = input || {};
  const name = cleanText(input.name, LIMITS.name, 'name', { required: true });
  const pickAliases = new Set((Array.isArray(input.aliases) ? input.aliases : []).map((a) => String(a).toLowerCase()));
  const pickAccounts = new Set((Array.isArray(input.accounts) ? input.accounts : []).map((a) => String(a).toLowerCase()));
  if (!pickAliases.size && !pickAccounts.size) throw bad('choose the aliases or accounts to move');
  const next = clone(store);
  const from = findProfile(next, id);
  const moveAliases = from.aliases.filter((a) => pickAliases.has(a.name.toLowerCase()));
  const moveAccounts = from.accounts.filter((a) => pickAccounts.has(accountKey(a)));
  if (moveAliases.length !== pickAliases.size || moveAccounts.length !== pickAccounts.size) {
    throw bad('some of the chosen aliases or accounts are not in this profile');
  }
  const keepAliases = from.aliases.filter((a) => !moveAliases.includes(a));
  const keepAccounts = from.accounts.filter((a) => !moveAccounts.includes(a));
  if (!keepAliases.length && !keepAccounts.length) throw bad('a split must leave something in the original profile; rename it instead');
  const p = {
    id: next.nextId++,
    name,
    audience: from.audience,
    note: '',
    accounts: moveAccounts,
    aliases: moveAliases,
    mergedFrom: [],
    origin: `split:${from.id}`,
    // An 18+ decision travels with the names; a general one does not, so the
    // new profile is classified again before a general app takes it.
    classifiedAs: from.classifiedAs === 'adult' ? 'adult' : null,
    classifiedAt: from.classifiedAs === 'adult' ? from.classifiedAt : null,
    classifiedReason: from.classifiedAs === 'adult' ? from.classifiedReason || null : null,
    createdAt: now,
    updatedAt: now,
  };
  from.aliases = keepAliases;
  from.accounts = keepAccounts;
  from.updatedAt = now;
  next.profiles.push(p);
  logEntry(next, now, 'split', { id: from.id, into: p.id, aliases: moveAliases.length, accounts: moveAccounts.length });
  const problems = check(next);
  if (problems.length) throw new Error(`split broke the store: ${problems.join('; ')}`);
  return { store: next, profile: p, from };
}

// Where a profile's files were delivered, from the registry channel of each
// file: 'main', 'platform', 'none' (the plain server library) and so on,
// sorted. Having been delivered is history, never a classification.
function historyOf(p, stats) {
  const out = new Set();
  for (const a of p.aliases) {
    const s = stats.get(aliasKey(p.audience, a.name));
    if (s) s.channels.forEach((c) => out.add(c || 'none'));
  }
  return [...out].sort();
}

// The review group of a profile: the exact set of sites and the exact
// delivery history. Two profiles share a group only when both match.
const groupKey = (sites, history) => `${sites.length ? sites.join('+') : 'no site'} | ${history.length ? history.join('+') : 'no files'}`;

// A profile with what the registry says about its aliases.
function view(p, stats) {
  let files = 0;
  let lastAt = 0;
  const sites = new Set();
  const aliases = p.aliases.map((a) => {
    const s = stats.get(aliasKey(p.audience, a.name));
    if (s) {
      files += s.files;
      lastAt = Math.max(lastAt, s.lastAt);
      s.sites.forEach((x) => sites.add(x));
    }
    return { name: a.name, files: s ? s.files : 0, lastAt: (s && s.lastAt) || null };
  });
  const sitesSorted = [...sites].sort();
  const history = historyOf(p, stats);
  return {
    id: p.id,
    name: p.name,
    audience: p.audience,
    note: p.note,
    origin: p.origin,
    classifiedAs: p.classifiedAs || null,
    classifiedAt: p.classifiedAt || null,
    classifiedReason: p.classifiedReason || null,
    status: effectiveAudience(p),
    accounts: p.accounts,
    aliases,
    mergedFrom: p.mergedFrom,
    files,
    sites: sitesSorted,
    history,
    group: groupKey(sitesSorted, history),
    lastAt: lastAt || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

// The profiles a list shows. `status` filters on the gate's audience
// ('general', 'adult', 'unknown'); `audience` on the registry bucket.
// `group` (a groupKey) needs `stats`, since sites and history come from the registry.
// `except(view)` drops a profile the caller does not want listed (the review
// queue leaves out creators the owner's source rules already cover); it needs
// `stats` too.
function matching(store, { q = '', audience = '', status = '', group = '', site = '', stats = null, except = null } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  if (group && !stats) throw new Error('matching on a group needs the registry stats');
  if (site && !stats) throw new Error('matching on a site needs the registry stats');
  if (except && !stats) throw new Error('matching with except needs the registry stats');
  return store.profiles
    .filter((p) => !group || view(p, stats).group === group)
    .filter((p) => !site || view(p, stats).sites.includes(site))
    .filter((p) => !except || !except(view(p, stats)))
    .filter((p) => !audience || p.audience === audience)
    .filter((p) => !status || effectiveAudience(p) === status)
    .filter((p) => !needle
      || p.name.toLowerCase().includes(needle)
      || p.aliases.some((a) => a.name.toLowerCase().includes(needle))
      || p.accounts.some((a) => a.handle.toLowerCase().includes(needle)));
}

function list(store, stats, { q = '', audience = '', status = '', group = '', site = '', limit = 200, offset = 0, except = null } = {}) {
  const all = matching(store, { q, audience, status, group, site, stats, except })
    .map((p) => view(p, stats))
    .sort((a, b) => b.files - a.files || (b.lastAt || 0) - (a.lastAt || 0) || a.id - b.id);
  return {
    total: all.length,
    counts: {
      general: store.profiles.filter((p) => p.audience === 'general').length,
      adult: store.profiles.filter((p) => p.audience === 'adult').length,
      linked: store.profiles.filter((p) => p.accounts.length).length,
      unclassified: store.profiles.filter((p) => effectiveAudience(p) === 'unknown').length,
    },
    offset: Math.max(0, Number(offset) || 0),
    items: all.slice(Math.max(0, Number(offset) || 0)).slice(0, Math.max(1, Math.min(1000, Number(limit) || 200))),
  };
}

// The profiles with this gate status, grouped by groupKey, biggest group first:
// [{ group, sites, history, count, files, lastAt }].
function groups(store, stats, { status = 'unknown', q = '', except = null } = {}) {
  const out = new Map();
  for (const p of matching(store, { q, status, stats, except })) {
    const v = view(p, stats);
    let g = out.get(v.group);
    if (!g) out.set(v.group, (g = { group: v.group, sites: v.sites, history: v.history, count: 0, files: 0, lastAt: null }));
    g.count++;
    g.files += v.files;
    if (v.lastAt) g.lastAt = Math.max(g.lastAt || 0, v.lastAt);
  }
  return [...out.values()].sort((a, b) => b.count - a.count || b.files - a.files || (a.group < b.group ? -1 : 1));
}

// --- Grabbit 3.1 P1: merge suggestions (read-only) ---------------------------
// Candidate pairs that might be the same creator, with reason codes the UI
// renders verbatim. Nothing here merges, classifies or writes: the owner
// accepts through merge() (manual confirm, existing endpoint) or dismisses
// through dismissMergeSuggestion(). Zero automatic merges, ever.
//
// Reason codes (stable contract): shared_account, name_overlap,
// handle_matches_name, shared_handle, similar_name. Each reason carries a
// ready-to-render `label`, a structured `detail`, and its own `score`;
// the pair score is the best reason plus a small bonus per extra reason.
//
// Note on shared_account / exact alias overlap: the store invariants above
// make one account (and one alias per audience) belong to exactly one
// profile, so those reasons cannot arise from a store this build wrote.
// They are scored anyway, defensively, for a hand-edited or future-imported
// store, and the realistic in-store forms (same handle on another platform,
// a handle that equals the other profile's name, names that differ only in
// punctuation/case/accents) have their own codes.
const MERGE_SUGGESTION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MERGE_SUGGESTION_MAX = 200;
const MERGE_SUGGESTION_MIN_SCORE = 70;
// Candidate blocking: pairs are only compared when they share a blocking key
// (name/handle prefix or suffix, exact handle, exact account), so a large
// store does not cost a full O(n^2) comparison. A blocking bucket larger
// than this is skipped rather than compared pair by pair.
const MERGE_SUGGESTION_BUCKET_MAX = 500;

// The comparison form of a name or handle: lowercase, accents folded, every
// non-letter/digit removed ("Anna-B." and "anna b" both become "annab").
function compactName(v) {
  return String(v || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
const tokenKey = (v) => String(v || '').toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]+/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');

// Edit distance, giving up above 2 (the only range scoring uses). Banded:
// only cells within 2 of the diagonal can hold a value <= 2, so long names
// cost O(length), not O(length^2), per compared pair. Exact for distances
// 0-2, returns 3 for anything larger, exactly as a full table would.
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const INF = 3;
  let prev = new Int8Array(b.length + 1);
  let cur = new Int8Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = Math.min(j, INF);
  for (let i = 1; i <= a.length; i++) {
    cur.fill(INF);
    cur[0] = Math.min(i, INF);
    let best = cur[0];
    const lo = Math.max(1, i - 2);
    const hi = Math.min(b.length, i + 2);
    for (let j = lo; j <= hi; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), INF);
      if (cur[j] < best) best = cur[j];
    }
    if (best > 2) return 3;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

// Whether merge() would accept this pair's audiences, and the audience label
// the pair carries: 'adult' only when both are effectively 18+, 'general'
// only when both are classified general, otherwise 'unknown' (at least one
// side unclassified, so the pair must never render as general).
function suggestionAudience(a, b) {
  if (a.audience !== b.audience) return null;
  const ea = effectiveAudience(a);
  const eb = effectiveAudience(b);
  if ((ea === 'adult') !== (eb === 'adult')) return null;
  if (ea === 'adult') return 'adult';
  return ea === 'general' && eb === 'general' ? 'general' : 'unknown';
}

function suggestionNames(p) {
  const out = [];
  const seen = new Set();
  const add = (raw, kind) => {
    const compact = compactName(raw);
    if (!compact || seen.has(compact)) return;
    seen.add(compact);
    out.push({ raw: String(raw), compact, tokens: tokenKey(raw), kind });
  };
  add(p.name, 'name');
  for (const a of p.aliases || []) add(a.name, 'alias');
  return out;
}
const suggestionAccounts = (p) => (p.accounts || []).map((a) => ({
  platform: String(a.platform || '').toLowerCase(),
  handle: String(a.handle || ''),
  compact: compactName(String(a.handle || '').replace(/^@+/, '')),
})).filter((a) => a.platform && a.compact);

// The reasons one pair might be the same creator, best first. Names and
// accounts are precomputed once per profile by mergeSuggestions: recomputing
// them per pair made a 4,000-profile store block the server for seconds.
function suggestionReasons(a, b, preA, preB) {
  const byCode = new Map();
  const add = (code, label, detail, score) => {
    const prev = byCode.get(code);
    if (!prev || score > prev.score) byCode.set(code, { code, label, detail, score });
  };
  const namesA = preA.names;
  const namesB = preB.names;
  const accountsA = preA.accounts;
  const accountsB = preB.accounts;

  for (const x of accountsA) for (const y of accountsB) {
    if (x.platform === y.platform && x.compact === y.compact) {
      add('shared_account', `Same account: ${x.platform} @${x.handle}`,
        { platform: x.platform, handle: x.handle }, 100);
    } else if (x.compact === y.compact && x.compact.length >= 3) {
      add('shared_handle', `Same handle on different platforms: @${x.handle}`,
        { handle: x.handle, platforms: [x.platform, y.platform].sort() }, 72);
    }
  }
  const handleVsName = (accounts, names) => {
    for (const acc of accounts) for (const n of names) {
      if (acc.compact.length >= 3 && acc.compact === n.compact) {
        add('handle_matches_name', `Account ${acc.platform} @${acc.handle} matches the name "${n.raw}"`,
          { platform: acc.platform, handle: acc.handle, name: n.raw }, 78);
      }
    }
  };
  handleVsName(accountsA, namesB);
  handleVsName(accountsB, namesA);

  for (const x of namesA) for (const y of namesB) {
    if (x.compact.length >= 3 && x.compact === y.compact) {
      add('name_overlap',
        x.raw === y.raw ? `Same name: "${x.raw}"` : `Same name, written differently: "${x.raw}" / "${y.raw}"`,
        { a: x.raw, b: y.raw }, 92);
      continue;
    }
    if (x.tokens && x.tokens === y.tokens && x.tokens.includes(' ')) {
      add('name_overlap', `Same name, words reordered: "${x.raw}" / "${y.raw}"`,
        { a: x.raw, b: y.raw }, 90);
      continue;
    }
    const [short, long] = x.compact.length <= y.compact.length ? [x, y] : [y, x];
    if (short.compact.length >= 4 && long.compact.startsWith(short.compact)) {
      const ratio = short.compact.length / long.compact.length;
      if (ratio >= 0.6) {
        add('similar_name', `Similar names: "${x.raw}" / "${y.raw}"`,
          { a: x.raw, b: y.raw, match: 'prefix' }, 58 + Math.round(30 * ratio));
        continue;
      }
    }
    const maxLen = Math.max(x.compact.length, y.compact.length);
    if (maxLen >= 5 && Math.abs(x.compact.length - y.compact.length) <= 2) {
      const dist = editDistance(x.compact, y.compact);
      const ratio = 1 - dist / maxLen;
      if (dist <= (maxLen >= 8 ? 2 : 1) && ratio >= 0.8) {
        add('similar_name', `Similar names: "${x.raw}" / "${y.raw}"`,
          { a: x.raw, b: y.raw, match: 'spelling' }, 58 + Math.round(30 * ratio));
      }
    }
  }
  return [...byCode.values()].sort((r, q) => q.score - r.score || (r.code < q.code ? -1 : 1));
}

// Suggested pairs, best first, deterministic (score, then the lower profile
// id, then the higher). `audience` filters on the pair label ('general',
// 'adult', 'unknown'); '' is the owner's management view of every pair, each
// labelled. Dismissed pairs stay out until their dismissal expires
// (MERGE_SUGGESTION_TTL_MS after the dismissal). `limit` is capped at
// MERGE_SUGGESTION_MAX; `total` counts every pair that passed, before the cap.
// `skippedBuckets` counts the oversized blocking buckets left uncompared.
function mergeSuggestions(store, stats, { limit = 50, audience = '', now = Date.now() } = {}) {
  const statMap = stats instanceof Map ? stats : new Map();
  const dismissed = new Set((store.mergeSuggestionDismissals || [])
    .filter((d) => d.expiresAt > now)
    .map((d) => `${Math.min(d.a, d.b)}:${Math.max(d.a, d.b)}`));

  const precomputed = new Map(store.profiles.map((p) => [p.id, {
    names: suggestionNames(p),
    accounts: suggestionAccounts(p),
  }]));
  const buckets = new Map();
  const block = (key, p) => {
    let set = buckets.get(key);
    if (!set) buckets.set(key, (set = new Set()));
    set.add(p);
  };
  for (const p of store.profiles) {
    const pre = precomputed.get(p.id);
    for (const n of pre.names) {
      if (n.compact.length >= 3) {
        block(`p:${n.compact.slice(0, 3)}`, p);
        block(`s:${n.compact.slice(-3)}`, p);
      }
    }
    for (const acc of pre.accounts) {
      block(`h:${acc.compact}`, p);
      block(`acct:${acc.platform}:${acc.compact}`, p);
      if (acc.compact.length >= 3) block(`p:${acc.compact.slice(0, 3)}`, p);
    }
  }
  // A profile that could be in a pair of the requested scope: the skip
  // signal below counts only buckets the scope's own profiles were left out
  // of, so a scoped view never reports a bucket for another audience's sake.
  const inScope = (p) => {
    if (!audience) return true;
    const ea = effectiveAudience(p);
    return audience === 'adult' ? ea === 'adult' : audience === 'general' ? ea === 'general' : ea !== 'adult';
  };
  const pairs = new Map();
  let skippedBuckets = 0;
  for (const set of buckets.values()) {
    if (set.size < 2) continue;
    if (set.size > MERGE_SUGGESTION_BUCKET_MAX) {
      let n = 0;
      for (const p of set) if (inScope(p) && ++n >= 2) break;
      if (n >= 2) skippedBuckets++;
      continue;
    }
    const sorted = [...set].sort((x, y) => x.id - y.id);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        pairs.set(`${sorted[i].id}:${sorted[j].id}`, [sorted[i], sorted[j]]);
      }
    }
  }

  const scored = [];
  for (const [key, [a, b]] of pairs) {
    if (dismissed.has(key)) continue;
    const pairAudience = suggestionAudience(a, b);
    if (!pairAudience) continue;
    if (audience && pairAudience !== audience) continue;
    const reasons = suggestionReasons(a, b, precomputed.get(a.id), precomputed.get(b.id));
    if (!reasons.length) continue;
    const score = reasons[0].score >= 100
      ? 100
      : Math.min(99, reasons[0].score + Math.min(6, 3 * (reasons.length - 1)));
    if (score < MERGE_SUGGESTION_MIN_SCORE) continue;
    scored.push({ id: key, score, audience: pairAudience, bucket: a.audience, reasons, a, b });
  }
  scored.sort((x, y) => y.score - x.score || x.a.id - y.a.id || x.b.id - y.b.id);
  const n = Math.floor(Number(limit));
  const cap = Math.max(1, Math.min(MERGE_SUGGESTION_MAX, Number.isFinite(n) ? n : 50));
  // Profile views are built only for the page returned: a duplicate-heavy
  // store can score tens of thousands of pairs, and view() per pair (with
  // its history walk) was most of the endpoint's cost.
  const items = scored.slice(0, cap).map(({ a, b, ...rest }) => {
    const views = [view(a, statMap), view(b, statMap)];
    const target = [...views].sort((x, y) => y.files - x.files
      || y.aliases.length - x.aliases.length || x.id - y.id)[0];
    return { ...rest, profiles: views, targetId: target.id, sourceId: target.id === a.id ? b.id : a.id };
  });
  // skippedBuckets: blocking buckets over MERGE_SUGGESTION_BUCKET_MAX that
  // were not compared pair by pair, so `total` may miss duplicates; the UI
  // states this when it is above zero (3.1 R2 fix 5).
  return {
    items, total: scored.length, limit: cap, ttlDays: MERGE_SUGGESTION_TTL_MS / 86400000,
    skippedBuckets, bucketMax: MERGE_SUGGESTION_BUCKET_MAX,
  };
}

// "Not the same person": remember the pair for MERGE_SUGGESTION_TTL_MS, then
// it may be suggested again (the profiles may have changed meanwhile).
// Additive store field only; audited in the store log like every other
// profile decision. Re-dismissing refreshes the expiry.
// A profile id as the dismiss body may carry it: a positive whole number,
// or its decimal digits as a string. true, [1], '0x2', ' 2', 1.5 and the
// like are refused rather than coerced by Number() into some profile id.
function dismissId(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^[1-9]\d{0,15}$/.test(v)) return Number(v);
  throw bad('a and b must be profile ids');
}

function dismissMergeSuggestion(store, aId, bId, now) {
  aId = dismissId(aId);
  bId = dismissId(bId);
  const a = findProfile(store, aId);
  const b = findProfile(store, bId);
  if (a.id === b.id) throw bad('a profile cannot be dismissed against itself');
  if (!suggestionAudience(a, b)) {
    throw new ProfileError(409, 'These profiles are never suggested as a merge (different audiences), so there is nothing to dismiss');
  }
  const lo = Math.min(a.id, b.id);
  const hi = Math.max(a.id, b.id);
  const next = clone(store);
  const dismissal = { a: lo, b: hi, dismissedAt: now, expiresAt: now + MERGE_SUGGESTION_TTL_MS };
  next.mergeSuggestionDismissals = normalizeDismissals([
    ...(next.mergeSuggestionDismissals || []).filter((d) => d.expiresAt > now
      && !(Math.min(d.a, d.b) === lo && Math.max(d.a, d.b) === hi)),
    dismissal,
  ]);
  logEntry(next, now, 'merge-suggestion-dismiss', { a: lo, b: hi });
  return { store: next, dismissal };
}


// The latest creator classification decisions from the store log, newest
// first (3.1 P8 Review Center). Read-only shaping. The Review page is a
// general context with no confirmed 18+ view, so by default nothing 18+
// reaches it: 18+ decisions are left out, and so is every profile that is
// 18+ NOW (a creator classified general and later 18+ must not stay named,
// or counted, under the old general entry), as is a profile that no longer
// exists, whose audience cannot be checked. includeAdult keeps 18+ entries,
// as counts only; names are never given for a profile that is 18+ now.
// There is no revert here: 18+ is final and no endpoint returns a general
// decision to unclassified.
function recentClassifyDecisions(store, limit = 10, { includeAdult = false } = {}) {
  const byId = new Map((store.profiles || []).map((p) => [p.id, p]));
  const adultNow = (id) => { const p = byId.get(Number(id)); return Boolean(p) && effectiveAudience(p) === 'adult'; };
  const cap = Math.max(1, Math.min(50, Number(limit) || 10));
  return (Array.isArray(store.log) ? store.log : [])
    .filter((e) => e && e.action === 'classify' && AUDIENCES.includes(e.audience) && Array.isArray(e.ids) && e.ids.length)
    .map((e) => {
      if (e.audience === 'adult' || includeAdult) return { e, ids: e.ids };
      return { e, ids: e.ids.filter((id) => byId.has(Number(id)) && !adultNow(id)) };
    })
    .filter(({ e, ids }) => ids.length && (includeAdult || e.audience !== 'adult'))
    .slice(-cap)
    .reverse()
    .map(({ e, ids }) => {
      const names = e.audience === 'adult' ? []
        : ids.filter((id) => !adultNow(id)).map((id) => byId.get(Number(id))).filter(Boolean).map((p) => p.name).slice(0, 5);
      return {
        at: Number(e.at) || null,
        kind: 'creators',
        audience: e.audience,
        reason: CLASSIFY_REASONS.includes(e.reason) ? e.reason : 'hand',
        count: ids.length,
        names,
        more: Math.max(0, ids.length - names.length),
      };
    });
}

module.exports = {
  VERSION, AUDIENCES, PLATFORMS, LIMITS, ProfileError,
  emptyStore, normalizeStore, check, aliasStats, audienceOfChannel, aliasKey, accountKey,
  sync, create, update, merge, split, view, list, findProfile,
  effectiveAudience, classifyProfiles, matching, groups, groupKey, historyOf, CLASSIFY_MAX, CLASSIFY_REASONS, recentClassifyDecisions,
  mergeSuggestions, dismissMergeSuggestion, compactName, normalizeDismissals,
  MERGE_SUGGESTION_TTL_MS, MERGE_SUGGESTION_MAX,
  LINK_APPS, LINK_AUDIENCES, linkAudienceOk, cleanLinkRef, linkView, linksOfProfile, linksOfRef, linkSuggestions, linkProfile, unlinkProfile, moveLink, linkOwners,
};
