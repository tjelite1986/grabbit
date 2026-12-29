// Generic fallback: hand the URL to yt-dlp.
//
// yt-dlp supports a huge list of sites out of the box, so any URL that no
// dedicated extractor claims is downloaded with it. The server runs yt-dlp
// (see runYtdlp in server.js); here we only probe metadata for a nice filename.

const { runBounded } = require('../bounded');
const { cleanTitle, titleFrom, parseTrackTitle } = require('./util');
const { cookieArgs } = require('../cookies');
const { isRecoverableYoutubeError, isMusicPremiumLock, findFreeAlternate } = require('../premium-fallback');
const { ytdlpRaw } = require('../source-meta');
const { listLangs } = require('../subtitles');
const { listAudioLangs } = require('../audio-lang');

const YTDLP = process.env.YTDLP_BIN || 'yt-dlp';

function match() {
  // Never auto-selected by the registry; used only as the explicit fallback.
  return false;
}

async function probe(url) {
  // `yt-dlp -j` prints a single JSON line with metadata without downloading.
  // Resolves { info, error } — error holds yt-dlp's last stderr line so the
  // caller can react to specific failures (e.g. premium-locked videos).
  const ck = cookieArgs(url);
  const args = ['-j', '--no-warnings', '--no-playlist', ...ck.args, '--', url];
  // Bounded: resolve runs in a job slot, so a hanging probe must not hold it.
  const r = await runBounded(YTDLP, args, { timeoutMs: 90_000, maxStdoutBytes: 16 * 1024 * 1024 });
  ck.cleanup();
  if (r.timedOut) return { info: null, error: 'metadata probe timed out' };
  if (r.code !== 0) return { info: null, error: r.err.trim().split('\n').pop() || `yt-dlp exited ${r.code}` };
  try {
    return { info: JSON.parse(r.out.trim().split('\n')[0]), error: null };
  } catch {
    return { info: null, error: 'metadata parse failed' };
  }
}

// `yt-dlp --flat-playlist -J <url>` -> parsed playlist JSON, or null. Lists a
// playlist/channel/profile's entries without resolving each (fast).
async function flatPlaylist(url) {
  const ck = cookieArgs(url);
  const args = ['--flat-playlist', '-J', '--no-warnings', ...ck.args, '--', url];
  // stderr discarded — a paused pipe fills the OS buffer on chatty channels
  // and blocks yt-dlp, so `close` never fires.
  const r = await runBounded(YTDLP, args, {
    timeoutMs: 120_000,
    maxStdoutBytes: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  ck.cleanup();
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

function entryThumb(e) {
  if (e.thumbnail) return e.thumbnail;
  if (Array.isArray(e.thumbnails) && e.thumbnails.length) {
    return e.thumbnails[e.thumbnails.length - 1].url || null;
  }
  return null;
}

// Whole-profile/playlist/channel support for ANY yt-dlp site. Throws when the
// URL is a single video (no multi-entry playlist) so the caller treats it as
// a single download instead.
async function resolveProfile(url) {
  const data = await flatPlaylist(url);
  const entries = data && Array.isArray(data.entries) ? data.entries.filter(Boolean) : null;
  if (!entries || entries.length < 2) throw new Error('Not a playlist/profile');
  const creator = data.uploader || data.channel || data.title || 'unknown';
  const items = entries.map((e) => {
    const vid = e.url || e.webpage_url || e.id;
    return {
      kind: 'ytdlp',
      id: String(e.id || vid),
      url: vid,
      title: cleanTitle(e.title) || String(e.id || ''),
      creator: e.uploader || e.channel || creator,
      thumbnail: entryThumb(e),
      duration: Number.isFinite(e.duration) ? e.duration : null,
      sourceUrl: e.webpage_url || vid,
    };
  });
  // title: playlist/channel display name (e.g. the playlist's own name).
  return { creator, title: data.title || null, items };
}

// Does this probe failure also doom the download? The site refusing to hand
// over the video data (Facebook's "Cannot parse data" after its payload
// endpoint answers with an error, a deleted or private clip, a login wall)
// leaves nothing for the downloader either — it runs the same extraction.
// Anything else (a timeout, a dropped connection, an unreadable field) is not
// evidence about the download.
function isFatalProbeError(message) {
  return /Cannot parse data|Unsupported URL|Video unavailable|not available|no longer available|has been removed|been deleted|private|members[- ]only|requires? (?:a )?(?:login|sign[- ]?in|authentication)|Sign in to confirm|log in|No video formats|Requested format is not available|geo[- ]?restricted|blocked in your country/i.test(
    String(message || '')
  );
}

// A release year only counts when it looks like one: leading 4 digits inside a
// sane range. Accepts both "2019" and a "20190826" date string.
function plausibleYear(v) {
  const y = Number(String(v == null ? '' : v).trim().slice(0, 4));
  const max = new Date().getFullYear() + 1;
  return y >= 1900 && y <= max ? String(y) : null;
}

// Sites that keep hashtags in the caption instead of a tags array (Facebook,
// Instagram, ...) — pull them out so clips still get keywords.
function hashtagsFrom(...texts) {
  const seen = new Set();
  for (const t of texts) {
    for (const m of String(t || '').matchAll(/#([\p{L}\p{N}_]{2,50})/gu)) {
      const tag = m[1].toLowerCase();
      if (!seen.has(tag)) seen.add(tag);
      if (seen.size >= 30) break;
    }
  }
  return [...seen];
}

// Some sites hand out a placeholder where the title should be — a logged-in
// Facebook reel is literally titled "Video", with the real caption in the
// description. Treat those as no title at all.
const PLACEHOLDER_TITLE = /^(video|reel|reels|watch|photo|post|facebook|untitled)$/i;

// The file name is the dedup key, and a page posts many clips under the same
// caption ("Cmon Barbie" twice, months apart): without the site id the second
// one gets the first one's name and every importer skips it as a repeat.
// The caption is shortened first so the id survives the name's length cap.
const ID_SUFFIX_SITES = /^facebook/i;
const ID_TITLE_CAPTION_BYTES = 80;
function withSiteId(title, info) {
  const id = info && info.id ? String(info.id) : '';
  if (!id || !ID_SUFFIX_SITES.test(String(info.extractor_key || info.extractor || ''))) return title;
  const t = String(title || '').trim();
  if (t === id || t.endsWith(` ${id}`)) return t;
  let caption = t;
  while (Buffer.byteLength(caption) > ID_TITLE_CAPTION_BYTES) caption = Array.from(caption).slice(0, -1).join('');
  caption = caption.trim();
  return caption ? `${caption} ${id}` : id;
}

// Facebook titles arrive as "<n> reactions · <n> comments | <caption> | <page>".
// Keep the caption; the engagement counts and the page name are noise (the page
// is already the creator).
function stripSocialTitleNoise(title, uploader) {
  const parts = String(title || '').split('|').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return title;
  const kept = parts.filter(
    (p, i) =>
      !/^[\d.,km]+\s*(reactions?|comments?|shares?|views?|likes?)\b/i.test(p) &&
      !(i === parts.length - 1 && uploader && p.toLowerCase() === String(uploader).toLowerCase())
  );
  return kept.length ? kept.join(' ') : title;
}

async function resolve(url) {
  const sourceUrl = url;
  let { info, error } = await probe(url);
  // YouTube intermittently reports playable videos as unavailable — re-probe
  // once before hunting for a counterpart ID (premium locks are deterministic).
  if (!info && isRecoverableYoutubeError(error) && !isMusicPremiumLock(error)) {
    await new Promise((r) => setTimeout(r, 2000));
    ({ info, error } = await probe(url));
  }
  // Premium/region-locked YouTube ID: swap in the free counterpart (when one
  // exists) so the rest of the pipeline downloads a playable video.
  if (!info && isRecoverableYoutubeError(error)) {
    const alt = await findFreeAlternate(url).catch(() => null);
    if (alt) {
      const retry = await probe(alt.url);
      if (retry.info) {
        console.warn(`unavailable-video fallback (${alt.via}): ${url} -> ${alt.url}`);
        info = retry.info;
        url = alt.url;
        // The counterpart is often a regular video upload with no music
        // metadata — carry over the locked original's clean artist/track so
        // tagging (and the genre lookup) get proper values instead of the
        // channel name and raw video title.
        if (alt.origin && !info.track && !info.artist) {
          info.track = alt.origin.title;
          info.artist = alt.origin.artist;
        }
      }
    }
  }
  let filename = 'download.mp4';
  let creator = 'unknown';
  let title;
  let description = '';
  let tags = [];
  let thumbnail;
  let duration = null;
  let music = null;
  if (info) {
    creator = info.uploader || info.channel || info.extractor || 'unknown';
    description = info.description || '';
    tags = Array.isArray(info.tags) && info.tags.length ? info.tags : hashtagsFrom(info.description, info.title);
    title = cleanTitle(stripSocialTitleNoise(info.title, info.uploader));
    // A placeholder title (or none) means the caption is the real title.
    if (!title || PLACEHOLDER_TITLE.test(title)) title = titleFrom(description, tags, info.id, info.upload_date);
    title = withSiteId(title, info);
    thumbnail = info.thumbnail;
    duration = Number.isFinite(info.duration) ? info.duration : null;
    const ext = info.ext || 'mp4';
    const base = (info.uploader ? info.uploader + '-' : '') + (info.id || info.title || 'video');
    filename = `${base}.${ext}`;
    // Music metadata when the site provides it (e.g. YouTube music videos):
    // used to pre-fill the Navidrome tag fields.
    if (info.track || info.artist || info.album) {
      music = {
        artist: info.artist || info.creator || null,
        track: info.track || null,
        // Position on the album, when the site reports one.
        trackNo: info.track_number || null,
        album: info.album || null,
        // release_date first: YouTube Music's release_year is sometimes junk
        // (a "1674" next to a 2019-08-26 release date). Anything outside a
        // plausible range is dropped rather than written into a tag.
        year: plausibleYear(info.release_date) || plausibleYear(info.release_year) || plausibleYear(info.upload_date) || null,
        // YouTube's "genre" is the video category ("Music", "Film & Animation"),
        // not a music genre — worthless as a tag, so only pass it through for
        // other sites.
        genre: /youtube/i.test(info.extractor || '') ? null : info.genre || null,
        // Straight from the site's own tags, so the sheet can say so.
        source: 'site',
      };
    } else {
      // No music tags at all — the norm for an artist or label channel
      // uploading its own release. The title is then the only credit line
      // there is ("Giannotti – Control (Official 2026)"), and reading it beats
      // tagging the file with the channel name and the whole raw title. Only
      // for something that looks like a song: the site says Music, or the
      // title carries an explicit credit dash.
      const parsed = parseTrackTitle(info.title, creator);
      const looksMusical =
        /music/i.test((info.categories || []).join(' ')) || /\S\s+[–—-]\s+\S/.test(info.title || '');
      if (parsed && looksMusical) {
        music = {
          artist: parsed.artist,
          track: parsed.track,
          album: null,
          // A self-released track has no release date beyond the upload.
          year: plausibleYear(info.release_date) || plausibleYear(info.upload_date) || null,
          genre: null,
          source: 'title',
        };
      }
    }
  }
  // sourceUrl stays the pasted URL so the downloaded-registry dedupe keys off
  // what the user actually entered, even when a premium fallback swapped url.
  // Probing can fail while the download itself still works, so a failure is not
  // fatal here — but it leaves every field at its "unknown" default, which on
  // its own looks like a broken link rather than a broken extractor. Pass the
  // reason along so the UI can say what actually went wrong.
  const probeError = info ? null : error || 'Could not read metadata for this link.';
  // A probe can fail two ways. A transient one (timeout, dropped connection)
  // says nothing about the download, which runs separately. But when the site
  // refuses the extraction itself, the download uses that same extraction and
  // cannot succeed either — the UI should say so instead of raising hope.
  const probeFatal = info ? false : isFatalProbeError(probeError);
  // The site's own id for this video, plus which site it came from. Stable
  // across the different share URLs one clip can have (a Facebook reel is
  // reachable as /share/r/<code>, /share/v/<code> and /reel/<id>), so the
  // downloaded-registry can recognise a repeat even from a brand new link.
  const mediaId = info && info.id ? String(info.id) : null;
  const site = info ? String(info.extractor_key || info.extractor || '').toLowerCase() || null : null;
  // The uploader's own page, for importers that make a profile per creator.
  const creatorUrl = info ? info.uploader_url || info.channel_url || null : null;
  // Pixel size of the format yt-dlp would pick, for smart routing's
  // orientation. Missing on some sites; routing then treats it as unknown.
  const width = info && Number.isFinite(info.width) ? info.width : null;
  const height = info && Number.isFinite(info.height) ? info.height : null;
  // Where the link landed after redirects; sourceUrl stays the pasted URL.
  const resolvedUrl = info ? info.webpage_url || info.original_url || null : null;
  const job = { kind: 'ytdlp', url, creator, title, description, tags, thumbnail, duration, width, height, filename, sourceUrl, resolvedUrl, music, probeError, probeFatal, mediaId, site, creatorUrl };
  // What the site itself said, for the item store: its explicit tags and
  // categories (not the hashtags read out of the caption above) and the
  // descriptive part of the info dict.
  if (info) {
    job.sourceTags = Array.isArray(info.tags) ? info.tags.filter((t) => typeof t === 'string') : [];
    job.categories = Array.isArray(info.categories) ? info.categories.filter((t) => typeof t === 'string') : [];
    job.sourceMeta = ytdlpRaw(info);
    // Subtitle languages on offer (manual tracks), for subtitle sidecars.
    job.subtitles = listLangs(info);
    // Audio languages, when the source has more than one to choose from.
    job.audioLangs = listAudioLangs(info);
  }
  // The site's own age gate (Reddit over_18, YouTube age restriction) is an
  // 18+ signal on the item itself. The audience gate lets it tighten an item
  // to adult; nothing here can make one general.
  if (info && Number(info.age_limit) >= 18) job.audience = 'adult';
  return job;
}

module.exports = { name: 'generic (yt-dlp)', match, resolve, resolveProfile, withSiteId };
