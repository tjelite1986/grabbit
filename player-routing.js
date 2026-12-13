'use strict';
// Which player a video opens in, wherever it was clicked (Recently
// downloaded, Media, a profile gallery, the Library). The save channel is
// the provenance: `main` is Tikshortis, `18plus`/`adshortis` is Adshortis,
// `adflix` is the film library. Anything else (the server library, the
// platform/posts drop folders, an unknown channel) keeps the hub's own
// media viewer/feed, exactly as before.
//
// The route is one of:
//   { player, href }    the player's own address names the item already
//   { player, resolve } the hub must look the item up in that app first
//                       (its clip id is the app's, not Grabbit's); an exact
//                       match opens the app player, anything else falls
//                       back to the media viewer
//   { player: 'media' } no app player: the media viewer/feed
//
// A disk entry's id (`d-<base64url [channel, alias, filename]>`, see
// server.js diskMediaId) already names the app item: for Adflix the third
// part is the film id, for Adshortis the folder and file the folder page
// opens by.
function diskParts(id) {
  const s = String(id || '');
  if (!s.startsWith('d-')) return null;
  try {
    const v = JSON.parse(Buffer.from(s.slice(2), 'base64url').toString('utf8'));
    return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'string') ? v : null;
  } catch {
    return null;
  }
}

// The stable site id an item names, in full. Extractor titles end in it
// (the dedup rule), and source URLs carry it: TikTok /video/<id>, Facebook
// watch/?v=<id> (a long number, never an 11-character prefix of it),
// YouTube v=/shorts/ (11 characters). The app's own clip record keys on
// the same id, so this is the exact-match lookup key.
function sourceIdOf(sourceUrl, title) {
  const u = String(sourceUrl || '');
  const m = /\/video\/(\d{10,})/.exec(u)
    || /facebook\.com\/(?:watch\/?\?v=|[^?#]*\/videos\/(?:[^/?#]+\/)?)(\d{10,})/i.exec(u)
    || /(?:youtube\.com\/(?:watch\?[^#]*\bv=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i.exec(u)
    || /\b(\d{10,})\s*$/.exec(String(title || ''));
  return m ? m[1] : null;
}

// A title without the trailing stable site id extractor titles carry:
// the app's caption is the words alone.
function titleWords(title) {
  return String(title || '').replace(/\s+\d{10,}\s*$/, '').trim();
}

function routePlayer(item) {
  const it = item || {};
  if (it.kind !== 'video') return { player: 'media' };
  const channel = String(it.channel || '');
  const parts = diskParts(it.id);
  if (channel === 'adflix') {
    if (parts && parts[0] === 'adflix' && parts[2]) {
      return { player: 'adflix', href: `#/adflix?open=${encodeURIComponent(parts[2])}` };
    }
    return { player: 'adflix', resolve: 'adflix' };
  }
  if (channel === 'adshortis') {
    if (parts && parts[0] === 'adshortis' && parts[1] && parts[2]) {
      const open = `${parts[1]}/${parts[2]}`;
      return { player: 'adshortis', href: `#/adshortis?creator=${encodeURIComponent(parts[1])}&open=${encodeURIComponent(open)}` };
    }
    return { player: 'adshortis', resolve: 'adshortis' };
  }
  if (channel === 'main') return { player: 'tikshortis', resolve: 'tikshortis' };
  if (channel === '18plus') return { player: 'adshortis', resolve: 'adshortis' };
  // A Library item names no channel; its section is the format's home:
  // shorts belong to Tikshortis, movies to Adflix.
  if (!channel && it.section === 'shortis') return { player: 'tikshortis', resolve: 'tikshortis' };
  if (!channel && it.section === 'movies') return { player: 'adflix', resolve: 'adflix' };
  return { player: 'media' };
}

// The fields a list item carries for the hub: `player` always, plus the
// player's address or the lookup the hub must do first.
function playerFields(item) {
  const r = routePlayer(item);
  const out = { player: r.player };
  if (r.href) out.playerHref = r.href;
  if (r.resolve) {
    out.playerResolve = r.resolve;
    const sid = sourceIdOf(item && item.sourceUrl, item && item.title);
    if (sid) out.playerSourceId = sid;
  }
  return out;
}

module.exports = { routePlayer, playerFields, diskParts, sourceIdOf, titleWords };
