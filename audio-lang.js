'use strict';

// Audio language choice for yt-dlp sources that carry several audio tracks
// (a dubbed film, an "enhanced speech" mix). The probe lists the languages,
// the Add sheet offers them, and the chosen tag becomes a format filter.

// A language tag as it is allowed into a yt-dlp format filter: letters,
// digits, "-" and "_", starting with a letter or digit. The filter is one
// argv element, so nothing else (brackets, quotes, slashes) may get in.
const LANG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/;
const MAX_LANGS = 30;
// How many tracks one file may be asked to carry.
const MAX_PICK = 4;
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

// The alang= request parameter: one tag or a comma-separated list of them
// (several tracks in one file, the first is the default track), normalised to
// "a,b,c"; null for "the source's default". Entries that are not a plain tag
// are dropped.
function parseAudioLang(value) {
  if (typeof value !== 'string') return null;
  const out = [];
  for (const part of value.split(',')) {
    const l = safeLang(part.trim());
    if (l && !out.includes(l)) out.push(l);
  }
  return out.length ? out.slice(0, MAX_PICK).join(',') : null;
}

// A parsed choice as a list, and its first (default) track.
const pickList = (lang) => (parseAudioLang(lang) || '').split(',').filter(Boolean);
const first = (lang) => pickList(lang)[0] || null;
const isMulti = (lang) => pickList(lang).length > 1;

// -f for a video download. Without a language this is the selector Grabbit
// has always used. With one, the video part is video-only ("bv", not "bv*"):
// yt-dlp keeps only the first audio stream of a merge, so a video format that
// already carries audio would silently win over the chosen track. There is
// no fallback to another language - a track that is not there fails the job
// instead of saving the wrong one.
//
// Several languages become one merge of the video and each track, in the
// order picked; it needs --audio-multistreams (multiArgs) or yt-dlp keeps
// only the first.
function videoFormat(quality, lang) {
  const cap = quality ? `[height<=${quality}]` : '';
  const picks = pickList(lang);
  if (!picks.length) return quality ? `bv*${cap}+ba/b${cap}/bv*+ba/b` : 'bv*+ba/b';
  if (picks.length > 1) {
    const tracks = picks.map((l) => `ba[language=${l}]`).join('+');
    return quality ? `bv${cap}+${tracks}/bv+${tracks}` : `bv+${tracks}`;
  }
  const sel = `[language=${picks[0]}]`;
  const any = `bv+ba${sel}/b${sel}`;
  return quality ? `bv${cap}+ba${sel}/b${cap}${sel}/${any}` : any;
}

// Extra yt-dlp arguments a video download with several tracks needs.
const multiArgs = (lang) => (isMulti(lang) ? ['--audio-multistreams'] : []);

// -f for an audio extraction: one track, the first picked.
function audioFormat(lang) {
  const l = first(lang);
  return l ? `ba[language=${l}]/b[language=${l}]` : 'ba/b';
}

module.exports = { listAudioLangs, parseAudioLang, videoFormat, audioFormat, multiArgs, first, isMulti, MAX_LANGS, MAX_PICK };
