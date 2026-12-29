'use strict';

// Audio language choice for yt-dlp sources that carry several audio tracks
// (a dubbed film, an "enhanced speech" mix). The probe lists the languages,
// the Add sheet offers them, and the chosen tag becomes a format filter.

// A language tag as it is allowed into a yt-dlp format filter: letters,
// digits, "-" and "_", starting with a letter or digit. The filter is one
// argv element, so nothing else (brackets, quotes, slashes) may get in.
const LANG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/;
const MAX_LANGS = 30;
const MAX_NAME = 60;

const safeLang = (lang) => (typeof lang === 'string' && LANG_RE.test(lang) ? lang : null);

// format_note often starts with the track's own name ("Svenska (Tydligare
// tal)", "English original, medium"); a bare quality word is not a name.
const QUALITY_NOTE = /^(ultralow|low|medium|high|default|original|premium|drc|\d+p?\d*|\d+k)$/i;
function trackName(note) {
  const first = String(note || '').split(',')[0].trim();
  if (!first || QUALITY_NOTE.test(first) || !/\p{L}/u.test(first)) return null;
  return first.slice(0, MAX_NAME);
}

// The audio languages of a yt-dlp info dict, as [{ lang, name }], the
// source's own language first. Empty unless there is a real choice (two or
// more), so a single-language source shows no picker.
function listAudioLangs(info) {
  const formats = info && Array.isArray(info.formats) ? info.formats : [];
  const seen = new Map();
  for (const f of formats) {
    if (!f || typeof f !== 'object') continue;
    // HLS audio renditions report vcodec "none" and no acodec at all.
    const hasAudio = f.vcodec === 'none' || (f.acodec && f.acodec !== 'none');
    const lang = hasAudio ? safeLang(f.language) : null;
    if (!lang) continue;
    const name = trackName(f.format_note);
    if (!seen.has(lang)) seen.set(lang, name);
    else if (!seen.get(lang) && name) seen.set(lang, name);
  }
  if (seen.size < 2) return [];
  const own = safeLang(info.language);
  const langs = [...seen.keys()];
  if (own && seen.has(own)) langs.sort((a, b) => (b === own) - (a === own));
  return langs.slice(0, MAX_LANGS).map((lang) => ({ lang, name: seen.get(lang) || null }));
}

// The alang= request parameter: a safe tag, or null for "the source's default".
const parseAudioLang = (value) => safeLang(typeof value === 'string' ? value.trim() : value);

// -f for a video download. Without a language this is the selector Grabbit
// has always used. With one, the video part is video-only ("bv", not "bv*"):
// yt-dlp keeps only the first audio stream of a merge, so a video format that
// already carries audio would silently win over the chosen track. There is
// no fallback to another language - a track that is not there fails the job
// instead of saving the wrong one.
function videoFormat(quality, lang) {
  const cap = quality ? `[height<=${quality}]` : '';
  const l = safeLang(lang);
  if (!l) return quality ? `bv*${cap}+ba/b${cap}/bv*+ba/b` : 'bv*+ba/b';
  const sel = `[language=${l}]`;
  const any = `bv+ba${sel}/b${sel}`;
  return quality ? `bv${cap}+ba${sel}/b${cap}${sel}/${any}` : any;
}

// -f for an audio extraction.
function audioFormat(lang) {
  const l = safeLang(lang);
  return l ? `ba[language=${l}]/b[language=${l}]` : 'ba/b';
}

module.exports = { listAudioLangs, parseAudioLang, videoFormat, audioFormat, MAX_LANGS };
