'use strict';
// Source rules: the owner's own standing classification per source, set in
// the hub's Settings ("everything from TikTok is General, everything from
// FikFap is 18+"). Stored in DATA_DIR/source-rules.json as { <sourceId>:
// 'general' | 'adult' }.
//
// Rules, each one a promise to the owner:
// - A rule exists only because the owner set it. The file starts empty and
//   the code ships no defaults: the approved source table stays a suggestion.
// - 18+ always wins. An adult rule adds an 18+ signal; a General rule is the
//   weakest General evidence and never outranks an 18+ site, creator or item.
//   An 18+ site cannot be given a General rule at all.
// - A rule applies to what is downloaded while it is set. Nothing already
//   recorded is reclassified, and removing a rule stops it at once.

const fs = require('fs');
const smartRouting = require('./smart-routing');
const { platformOfSite } = require('./audience');

const RULES = ['general', 'adult'];
const MAX_RULES = 200;

function sanitize(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const id = smartRouting.sourceIdOf(k);
    if (!id || id === 'unknown' || !RULES.includes(v)) continue;
    if (v === 'general' && smartRouting.classifySource({ site: id }).class === 'adult') continue;
    out[id] = v;
    if (Object.keys(out).length >= MAX_RULES) break;
  }
  return out;
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

// The ids a job names exactly: a platform recognised by its own domain or
// subdomain (platformOfSite), or a site slug / extractor key that already is
// the bare id. The loose slug sourceIdOf builds ("tik-tok.net" -> "tiktok")
// is never exact.
function exactIds({ site, extractor, sourceUrl }) {
  const out = new Set();
  for (const v of [site, extractor, hostOf(sourceUrl)]) {
    const s = String(v || '').trim().toLowerCase();
    if (!s) continue;
    const p = platformOfSite(s);
    if (p) out.add(p);
    if (/^[a-z0-9]+$/.test(s)) out.add(s);
  }
  return out;
}

// The rule for one job's source, or null. An 18+ rule may match loosely, since
// that only ever tightens. A General rule applies only to an exact match, so a
// lookalike host (tiktok.net, tik-tok.com) never borrows a General rule.
// The ids an 18+ rule may be filed under for one URL: every label of its
// hostname and every dotted suffix of it, each through the same sourceIdOf
// the Settings list uses (cdn.fikfap.co.uk -> fikfap, fikfapcouk, ...).
function looseIdsOfUrl(url) {
  let host = '';
  try {
    host = new URL(String(url)).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return [];
  }
  const labels = host.split('.').filter(Boolean);
  const ids = new Set();
  for (let i = 0; i < labels.length; i++) {
    ids.add(smartRouting.sourceIdOf(labels.slice(i).join('.')));
    ids.add(smartRouting.sourceIdOf(labels[i]));
  }
  ids.delete('');
  return [...ids];
}

function adultRuleHit(rules, urls) {
  for (const url of urls) {
    if (!url) continue;
    for (const id of looseIdsOfUrl(url)) {
      if (Object.prototype.hasOwnProperty.call(rules, id) && rules[id] === 'adult') return true;
    }
  }
  return false;
}

function ruleFor(rules, { site, extractor, sourceUrl, resolvedUrl } = {}) {
  if (!rules) return null;
  // An 18+ rule matches loosely, on the pasted URL and on where a redirecting
  // link landed (yt-dlp's webpage_url): a subdomain, a trailing dot or another
  // TLD must not dodge it. Over-matching only tightens. A landing page never
  // supplies a General rule.
  if (adultRuleHit(rules, [sourceUrl, resolvedUrl])) return 'adult';
  const id = smartRouting.classifySource({ site, extractor, sourceUrl }).id;
  if (!Object.prototype.hasOwnProperty.call(rules, id)) return null;
  const rule = rules[id];
  if (rule === 'general' && !exactIds({ site, extractor, sourceUrl }).has(id)) return null;
  return rule;
}

// A file-backed store. `writeJsonAtomic(file, value)` is the server's own.
function createStore(file, writeJsonAtomic) {
  let cache = null;
  function read() {
    if (cache) return cache;
    try {
      cache = sanitize(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`source rules: ${file} could not be read (${e.message}); no rules apply`);
      cache = {};
    }
    return cache;
  }
  // rule: 'general' | 'adult' | '' (remove). Throws on a refused value.
  function set(source, rule) {
    const id = smartRouting.sourceIdOf(source);
    if (!id || id === 'unknown') throw new Error('Unknown source');
    if (rule && !RULES.includes(rule)) throw new Error('rule must be general, adult or empty');
    if (rule === 'general' && smartRouting.classifySource({ site: id }).class === 'adult') {
      throw new Error('An 18+ site cannot be classified General');
    }
    const next = { ...read() };
    if (rule) next[id] = rule;
    else delete next[id];
    if (Object.keys(next).length > MAX_RULES) throw new Error(`at most ${MAX_RULES} rules`);
    writeJsonAtomic(file, next);
    cache = next;
    return { id, rule: rule || null };
  }
  return { read, set, ruleFor: (job) => ruleFor(read(), job) };
}

module.exports = { RULES, sanitize, ruleFor, createStore };
