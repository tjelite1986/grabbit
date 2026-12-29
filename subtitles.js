'use strict';

// Subtitle sidecars: the pure half.
//
// A server-library video can be saved with its subtitles as separate files
// next to it ("<stem>.<lang>.srt"), the layout media servers pick up on their
// own. yt-dlp fetches the track in the site's own format; the WebVTT -> SRT
// conversion is done here instead of with --convert-subs, because ffmpeg
// (5.1 in the image) writes an EMPTY file, with exit code 0, for a WebVTT
// that carries STYLE blocks - which is what public-service broadcasters
// serve. Nothing in this file touches the network or the filesystem.

// Languages kept when a source offers several, in order of preference. A
// source with none of them still gets its first track (a German programme
// with German subtitles should not come back empty).
const DEFAULT_LANGS = ['sv', 'en'];
// A sign-language or commentary source can list dozens of translations.
const MAX_TRACKS = 4;
// No real cue line is longer than this; the rest of an overlong one is dropped.
const MAX_LINE = 2000;
// A subtitle track is tens of kilobytes; a larger file is not converted.
const MAX_BYTES = 2 * 1024 * 1024;

// A language tag as it may appear in argv and in a file name: letters, digits,
// "-" and "_", starting with a letter or digit. Anything else is dropped - a
// leading "-" would be read by --sub-langs as an exclusion, and the tag ends
// up in a path.
const LANG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/;
const safeLang = (lang) => (typeof lang === 'string' && LANG_RE.test(lang) ? lang : null);

// The subtitle languages of a yt-dlp info dict (manual tracks only; automatic
// captions are a different key and are not offered). "live_chat" is a chat
// replay, not a subtitle.
function listLangs(info) {
  const subs = info && info.subtitles && typeof info.subtitles === 'object' ? info.subtitles : {};
  return Object.keys(subs)
    .filter((k) => k !== 'live_chat' && Array.isArray(subs[k]) && subs[k].length)
    .map(safeLang)
    .filter(Boolean)
    .slice(0, 50);
}

function parsePreferred(value) {
  const list = String(value || '')
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z]{2,3}$/.test(s));
  return list.length ? [...new Set(list)] : DEFAULT_LANGS;
}

// Which of the source's tracks to fetch: every track in a preferred language
// ("sv" matches "sv" and "sv-SE"), in preference order; the first track when
// none matches. Capped at MAX_TRACKS.
function pickLangs(available, preferred = DEFAULT_LANGS) {
  const langs = (Array.isArray(available) ? available : []).map(safeLang).filter(Boolean);
  const out = [];
  for (const want of preferred) {
    for (const lang of langs) {
      const base = lang.toLowerCase().split(/[-_]/)[0];
      if (base === want && !out.includes(lang)) out.push(lang);
    }
  }
  if (!out.length && langs.length) out.push(langs[0]);
  return out.slice(0, MAX_TRACKS);
}

// --sub-langs takes regular expressions; a tag is matched literally.
const langPattern = (lang) => lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const pad = (n, w) => String(n).padStart(w, '0');

// "MM:SS.mmm" or "H:MM:SS.mmm" -> SRT's "HH:MM:SS,mmm"; null when it is not a
// timestamp.
function srtTime(stamp) {
  const m = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/.exec(String(stamp).trim());
  if (!m) return null;
  return `${pad(Number(m[1] || 0), 2)}:${m[2]}:${m[3]},${m[4]}`;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: ' ', lrm: '', rlm: '', quot: '"', apos: "'" };

// Cue text: italics, bold and underline survive (SRT players render them);
// class spans (<c.teletext>), voice tags, ruby and karaoke timestamps go.
function cueText(lines) {
  // The text comes from the site. A tag body excludes "<" so a line of
  // unclosed "<" cannot make the scan quadratic, and a line is cut at
  // MAX_LINE before any pattern runs.
  return lines
    .map((line) =>
      line
        .slice(0, MAX_LINE)
        .replace(/<\/?(?![ibu]>|\/[ibu]>)[^<>]*>/gi, '')
        .replace(/&(amp|lt|gt|nbsp|lrm|rlm|quot|apos);/g, (_, name) => ENTITIES[name])
        .trimEnd(),
    )
    .filter((line) => line.trim())
    .join('\n');
}

// WebVTT -> SRT. Returns '' when the input holds no cue, so the caller can
// tell "nothing to save" from a file. The header, STYLE, REGION and NOTE
// blocks, cue identifiers and cue settings (align/position) are dropped. A
// cue repeated back to back (segmented HLS subtitles overlap at the segment
// boundary) is written once.
function vttToSrt(input) {
  const text = String(input || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const out = [];
  let prev = '';
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [from, rest] = lines[at].split('-->');
    const start = srtTime(from);
    const end = srtTime(String(rest || '').trim().split(/\s+/)[0]);
    if (!start || !end) continue;
    const body = cueText(lines.slice(at + 1));
    if (!body) continue;
    const key = `${start}|${end}|${body}`;
    if (key === prev) continue;
    prev = key;
    out.push(`${out.length + 1}\n${start} --> ${end}\n${body}\n`);
  }
  return out.join('\n');
}

// "H:MM:SS,mmm" (SRT; hours and milliseconds may be short) -> WebVTT's
// "HH:MM:SS.mmm"; null when it is not a timestamp.
function vttTime(stamp) {
  const m = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(String(stamp).trim());
  if (!m) return null;
  return `${pad(Number(m[1]), 2)}:${m[2]}:${m[3]}.${m[4].padEnd(3, '0')}`;
}

// SRT -> WebVTT, for the browser's <track>, which reads nothing else.
// Counter lines go, the timing line is rewritten, the text is kept as it is
// (cut at MAX_LINE); a line holding "-->" inside a cue would end it in a VTT
// parser, so it is dropped. Returns '' when there is no cue.
function srtToVtt(input) {
  const text = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const out = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [from, rest] = lines[at].slice(0, 200).split('-->');
    const start = vttTime(from);
    const end = vttTime(String(rest || '').trim().split(/\s+/)[0]);
    if (!start || !end) continue;
    const body = lines
      .slice(at + 1)
      .map((l) => l.slice(0, MAX_LINE).trimEnd())
      .filter((l) => l.trim() && !l.includes('-->'))
      .join('\n');
    if (body) out.push(`${start} --> ${end}\n${body}\n`);
  }
  return out.length ? `WEBVTT\n\n${out.join('\n')}` : '';
}

// A sidecar file's text as WebVTT. A .vtt goes through the SRT form first,
// which strips its STYLE blocks, cue settings and class spans.
const toVtt = (text, ext) => srtToVtt(ext === 'vtt' ? vttToSrt(text) : text);

// The language tag of "<stem>.<lang>.srt|vtt" for this video stem, else null.
function sidecarLang(stem, name) {
  if (typeof name !== 'string' || !stem || !name.startsWith(`${stem}.`)) return null;
  const m = /^([^.]+)\.(srt|vtt)$/i.exec(name.slice(stem.length + 1));
  return m ? safeLang(m[1]) : null;
}

// The file name of a sidecar: "<stem>.<lang>.<ext>", or null when the tag is
// unusable or the name would not fit a 255-byte file name.
function sidecarName(stem, lang, ext = 'srt') {
  const tag = safeLang(lang);
  if (!tag || !stem || !/^[a-z0-9]{1,5}$/.test(ext)) return null;
  const name = `${stem}.${tag}.${ext}`;
  return Buffer.byteLength(name) <= 255 ? name : null;
}

module.exports = {
  DEFAULT_LANGS,
  MAX_TRACKS,
  MAX_BYTES,
  listLangs,
  parsePreferred,
  pickLangs,
  langPattern,
  vttToSrt,
  srtToVtt,
  toVtt,
  sidecarLang,
  srtTime,
  sidecarName,
};
