"use strict";
// Read-only view of an 18+ film library, for the hub's film page.
//
// The library is `<root>/<section>/<studio>/...`: a film is either a loose
// video in the studio folder or a video in a folder of its own, beside a
// Kodi/Jellyfin style `<stem>.nfo` and a `<stem>-poster.png`. Folders whose
// name starts with `.` or `_` are skipped, and so is anything a browser cannot
// play (a DVD's VIDEO_TS, for one). Grabbit never writes here: mount the
// folder read-only.
//
// `<root>/.posters/<sha1 of the film's path>.jpg` is a frame the library's
// earlier player cached for every film; it is the grid thumbnail.
//
// Performer pictures come from the library itself, in this order (the
// server layers a confirmed TPDB override above all of these): an
// `<actor><thumb>` in a film's .nfo, then the Jellyfin/Kodi `.actors`
// convention (`<root>/.actors/<Name>.jpg`, also honoured at section and
// studio level). A thumb may be a path relative to the film's folder or
// an http(s) URL. A local path is only ever served after the real path
// is proven inside the root; a remote URL is never hotlinked and never
// fetched during the scan -- the server fetches it on demand through
// safeFetch into its own data-dir cache (see adflix-images.js), and
// only for a performer a listed film actually names.
//
// The browser names a film by its path inside the root, and the server only
// serves a path its own scan listed, after checking that the real path stays
// inside the root.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  isPlainName,
  insideRoots,
  kindOfName,
  extOf,
} = require("./media-viewer");

// What a browser plays without help; .mkv and DVD files are left out.
const VIDEO_EXTS = ["mp4", "m4v", "webm", "mov"];
const POSTER_EXTS = ["jpg", "jpeg", "png", "webp"];
// How deep below a section a film may sit (section/studio/film/part/x.mp4 = 3).
const MAX_DEPTH = 3;
const THUMB_DIR = ".posters";
const ACTORS_DIR = ".actors";
// Enough for any real .nfo; a bigger file is read only this far.
const NFO_BYTES = 256 * 1024;
const MAX_GENRES = 40;
const MAX_ACTORS = 30;
const MAX_PLOT = 4000;

const isListedName = (name) =>
  isPlainName(name) && !name.startsWith(".") && !name.startsWith("_");
const stemOf = (name) => {
  const e = extOf(name);
  return e ? name.slice(0, -(e.length + 1)) : name;
};

function decodeXml(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => safeCodePoint(parseInt(h, 16), m))
    .replace(/&#(\d+);/g, (m, d) => safeCodePoint(parseInt(d, 10), m))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
function safeCodePoint(n, fallback) {
  try {
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback;
  } catch {
    return fallback;
  }
}
const clean = (s) => decodeXml(s).replace(/\s+/g, " ").trim();

// Every `<tag>text</tag>` directly holding text, in order.
function tagValues(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi");
  let m;
  while ((m = re.exec(xml))) {
    const v = clean(m[1]);
    if (v && !v.includes("<")) out.push(v);
  }
  return out;
}

// One `<actor><thumb>` value, classified, or null when it is not usable.
// Remote: an http(s) URL with a host and an image-looking path (the query
// may carry the real name, so an extensionless path is allowed too; the
// fetch side re-checks the bytes). Local: a relative path of plain
// segments (`..` allowed -- Jellyfin writes `../../.actors/Name.jpg`),
// ending in an image extension. Absolute paths, drive letters, other
// schemes and anything with a backslash are dropped, never guessed at.
function classifyActorThumb(value) {
  const v = String(value || "").trim();
  if (!v || v.length > 2048) return null;
  if (/^https?:\/\//i.test(v)) {
    let u;
    try {
      u = new URL(v);
    } catch {
      return null;
    }
    if (!u.hostname || u.username || u.password) return null;
    const ext = extOf(u.pathname.split("/").pop() || "");
    if (ext && !POSTER_EXTS.includes(ext) && ext !== "gif") return null;
    return { kind: "remote", url: u.toString() };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith("/") || v.includes("\\"))
    return null;
  const segs = v.split("/").filter((seg) => seg && seg !== ".");
  if (!segs.length || segs.length > 8) return null;
  if (!segs.every((seg) => seg === ".." || isPlainName(seg))) return null;
  if (!POSTER_EXTS.includes(extOf(segs[segs.length - 1]))) return null;
  return { kind: "local", path: segs.join("/") };
}

// The parts of an .nfo the page shows. -> {} when nothing is usable.
function parseNfo(xml) {
  const text = String(xml || "");
  if (!/<(movie|episodedetails|video)\b/i.test(text)) return {};
  const first = (tag) => tagValues(text, tag)[0] || "";
  const out = {};
  const title = first("title");
  if (title) out.title = title;
  const year = parseInt(first("year"), 10);
  if (year >= 1900 && year <= 2100) out.year = year;
  const date = first("premiered") || first("aired") || first("releasedate");
  if (/^\d{4}-\d{2}-\d{2}/.test(date)) out.date = date.slice(0, 10);
  const plot = first("plot") || first("outline");
  if (plot) out.plot = plot.slice(0, MAX_PLOT);
  const runtime = parseInt(first("runtime"), 10);
  if (runtime > 0) out.runtime = runtime;
  const studio = first("studio");
  if (studio) out.studio = studio;
  const genres = [
    ...new Set([...tagValues(text, "genre"), ...tagValues(text, "tag")]),
  ];
  if (genres.length) out.genres = genres.slice(0, MAX_GENRES);
  const actors = [];
  const actorThumbs = {};
  const re = /<actor\b[^>]*>([\s\S]*?)<\/actor>/gi;
  let m;
  while ((m = re.exec(text)) && actors.length < MAX_ACTORS) {
    const name = tagValues(m[1], "name")[0];
    if (!name || actors.includes(name)) continue;
    actors.push(name);
    const thumb = classifyActorThumb(tagValues(m[1], "thumb")[0]);
    if (thumb) actorThumbs[name] = thumb;
  }
  if (actors.length) out.actors = actors;
  if (Object.keys(actorThumbs).length) out.actorThumbs = actorThumbs;
  return out;
}

// `Studio - 2024-06-25 - Some Title [WEBDL-720p]` -> { title, date }.
function titleFromName(stem, studio) {
  let t = String(stem || "");
  const low = t.toLowerCase();
  const st = String(studio || "").toLowerCase();
  if (st && (low.startsWith(`${st} - `) || low.startsWith(`${st}_-_`)))
    t = t.slice(st.length + 3);
  let date;
  const d = /^(\d{4}-\d{2}-\d{2}) - (.+)$/.exec(t);
  if (d) {
    date = d[1];
    t = d[2];
  }
  t = t
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { title: t || String(stem || ""), date };
}

function readHead(
  file,
  max,
  { open = fs.openSync, read = fs.readSync, close = fs.closeSync } = {},
) {
  let fd;
  try {
    fd = open(file, "r");
    const buf = Buffer.alloc(max);
    const n = read(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString("utf8").replace(/^﻿/, "");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        close(fd);
      } catch {}
    }
  }
}

// The poster that belongs to `stem` in a folder's file list, or null. A
// folder holding a single film may also use poster.jpg / folder.jpg.
function posterFor(stem, files, single) {
  const has = new Set(files);
  const tries = [];
  for (const e of POSTER_EXTS)
    tries.push(`${stem}-poster.${e}`, `${stem}.${e}`, `${stem}-thumb.${e}`);
  if (single)
    for (const base of ["poster", "folder", "cover"])
      for (const e of POSTER_EXTS) tries.push(`${base}.${e}`);
  return tries.find((n) => has.has(n)) || null;
}

const thumbName = (rel) =>
  `${crypto.createHash("sha1").update(rel).digest("hex")}.jpg`;

// One pass over the library. -> [{ id, section, studio, title, year, date,
// plot, runtime, genres, actors, video, poster, thumb, bytes, mtime }] newest
// first; `id`, `video`, `poster` and `thumb` are paths relative to the root,
// with `/`.
function scanLibrary(
  root,
  {
    readdir = fs.readdirSync,
    stat = fs.statSync,
    readText = (f) => readHead(f, NFO_BYTES),
    // 3.2.15: `only` lists folders (segment arrays below the root) to
    // read instead of the whole library, without descending into their
    // subfolders -- the targeted refresh after a move or a rescan.
    only = null,
  } = {},
) {
  let thumbs = new Set();
  const items = [];
  if (only) {
    try {
      thumbs = new Set(readdir(path.join(root, THUMB_DIR)));
    } catch {}
    for (const parts of only) {
      if (!parts.length || !parts.every(isListedName)) continue;
      walk(parts, Infinity);
    }
    return items.sort((a, b) => b.mtime - a.mtime || a.id.localeCompare(b.id));
  }
  let sections;
  try {
    sections = readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  try {
    thumbs = new Set(readdir(path.join(root, THUMB_DIR)));
  } catch {}
  for (const s of sections) {
    if (!s.isDirectory() || !isListedName(s.name)) continue;
    walk([s.name], 0);
  }
  // `parts` is the folder's path below the root, one segment per entry.
  function walk(parts, depth) {
    let entries;
    try {
      entries = readdir(path.join(root, ...parts), { withFileTypes: true });
    } catch {
      return;
    }
    // Regular files and folders only: a symlink could point out of the library.
    const files = entries
      .filter((e) => e.isFile() && isPlainName(e.name))
      .map((e) => e.name);
    const videos = files.filter(
      (n) => VIDEO_EXTS.includes(extOf(n)) && !n.startsWith("."),
    );
    for (const name of videos) {
      const rel = [...parts, name];
      let st;
      try {
        st = stat(path.join(root, ...rel));
      } catch {
        continue;
      }
      const stem = stemOf(name);
      const studio = parts[1] || null;
      const thumb = thumbName(rel.join("/"));
      const nfoName = files.includes(`${stem}.nfo`)
        ? `${stem}.nfo`
        : videos.length === 1 && files.includes("movie.nfo")
          ? "movie.nfo"
          : null;
      const nfo = nfoName
        ? parseNfo(readText(path.join(root, ...parts, nfoName)))
        : {};
      const fromName = titleFromName(stem, studio);
      const poster = posterFor(stem, files, videos.length === 1);
      // Cast with pictures: a local thumb is stored root-relative (the
      // .nfo names it relative to the film's folder); one that would
      // climb out of the root is dropped here, and the real path is
      // re-proven inside the root again when served.
      const actorDetails = (nfo.actors || []).map((name) => {
        const thumb = nfo.actorThumbs && nfo.actorThumbs[name];
        let thumbLocal = null;
        let thumbRemote = null;
        if (thumb && thumb.kind === "remote") thumbRemote = thumb.url;
        if (thumb && thumb.kind === "local") {
          const segs = [...parts];
          let inside = true;
          for (const seg of thumb.path.split("/")) {
            if (seg === "..") {
              if (!segs.length) { inside = false; break; }
              segs.pop();
            } else segs.push(seg);
          }
          if (inside && segs.length) thumbLocal = segs.join("/");
        }
        return { name, thumbLocal, thumbRemote };
      });
      items.push({
        id: rel.join("/"),
        section: parts[0],
        studio,
        title: nfo.title || fromName.title,
        year:
          nfo.year ||
          (fromName.date ? Number(fromName.date.slice(0, 4)) : null),
        date: nfo.date || fromName.date || null,
        plot: nfo.plot || null,
        runtime: nfo.runtime || null,
        genres: nfo.genres || [],
        actors: nfo.actors || [],
        actorDetails,
        video: rel.join("/"),
        poster: poster ? [...parts, poster].join("/") : null,
        thumb: thumbs.has(thumb) ? `${THUMB_DIR}/${thumb}` : null,
        bytes: st.size,
        mtime: Math.round(st.mtimeMs),
      });
    }
    if (depth > MAX_DEPTH) return;
    for (const e of entries) {
      if (
        e.isDirectory() &&
        isListedName(e.name) &&
        e.name.toUpperCase() !== "VIDEO_TS"
      )
        walk([...parts, e.name], depth + 1);
    }
  }
  return items.sort((a, b) => b.mtime - a.mtime || a.id.localeCompare(b.id));
}

// The `.actors` convention: `<Name>.jpg` (jpeg/png/webp too) in a
// `.actors` folder at the root, in a section, or in a studio folder.
// -> Map of lower-cased performer name to the root-relative path; the
// most specific folder wins (studio over section over root), and only
// plain file names are listed, so nothing here can name a path out.
function scanActorImages(root, { readdir = fs.readdirSync } = {}) {
  const byName = new Map();
  const take = (parts) => {
    let entries;
    try {
      entries = readdir(path.join(root, ...parts, ACTORS_DIR), {
        withFileTypes: true,
      });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isFile() || !isPlainName(e.name)) continue;
      if (!POSTER_EXTS.includes(extOf(e.name))) continue;
      const name = stemOf(e.name).trim().toLowerCase();
      if (name) byName.set(name, [...parts, ACTORS_DIR, e.name].join("/"));
    }
  };
  take([]);
  let sections;
  try {
    sections = readdir(root, { withFileTypes: true });
  } catch {
    return byName;
  }
  for (const sec of sections) {
    if (!sec.isDirectory() || !isListedName(sec.name)) continue;
    take([sec.name]);
    let studios;
    try {
      studios = readdir(path.join(root, sec.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const st of studios) {
      if (st.isDirectory() && isListedName(st.name)) take([sec.name, st.name]);
    }
  }
  return byName;
}

// The scan is cached: the library is a finished collection that changes
// rarely, and it sits on a network share where a full walk takes a while.
//
// 3.2.15: the walk is synchronous (readdir/stat/.nfo reads) and took
// 1-7 s over NFS, which froze every request each time the ttl ran out.
// With `scanAsync` (root -> Promise<items>, e.g. scanInWorker) an
// expired cache is served as it is while a background scan replaces it;
// `snapshot` ({ load() -> {items, at} | null, save(items, at) }) seeds the
// cache at boot so not even the first request has to walk the share.
// Changes Grabbit makes itself go through refreshFolders, which re-reads
// only the folders involved. Without scanAsync the old synchronous
// behaviour is kept.
function createLibrary(
  root,
  {
    ttlMs = 10 * 60000,
    now = Date.now,
    scan = scanLibrary,
    realpath = fs.realpathSync,
    scanAsync = null,
    snapshot = null,
    onScan = null,
  } = {},
) {
  let cache = null;
  let inflight = null;
  // Folders patched while a background scan was running: its result was
  // read before the patch, so they are re-read on top of it.
  let patchedDuring = null;
  const stats = {
    running: false, lastAt: null, lastMs: null, films: null,
    source: null, error: null, scans: 0,
  };
  // `actors` (Map or [name, rel] entries) comes from a worker scan or a
  // snapshot; only without it is the `.actors` walk done here, on the
  // calling thread (3.2.18: it used to run on every swap, over the share).
  function setItems(items, at, actors) {
    cache = {
      at,
      items,
      byId: new Map(items.map((i) => [i.id, i])),
      actorImages: actors ? new Map(actors) : scanActorImages(root),
    };
    stats.films = items.length;
  }
  function report(source, ms, error) {
    stats.lastAt = new Date(now()).toISOString();
    stats.lastMs = ms;
    stats.source = source;
    stats.error = error || null;
    stats.scans += 1;
    if (onScan) {
      try {
        onScan({ source, ms, films: stats.films, error: error || null });
      } catch {}
    }
  }
  function scanSync() {
    const t0 = Date.now();
    setItems(scan(root), now());
    report("sync", Date.now() - t0);
    saveSnapshot();
  }
  function saveSnapshot() {
    if (!snapshot) return;
    try { snapshot.save(cache.items, cache.at, [...cache.actorImages]); } catch {}
  }
  // Start (or join) a background scan. -> Promise that settles when the
  // cache holds its result; it never rejects.
  function refresh() {
    if (!scanAsync) {
      scanSync();
      return Promise.resolve(cache.items);
    }
    if (inflight) return inflight;
    stats.running = true;
    patchedDuring = new Set();
    const t0 = Date.now();
    inflight = (async () => {
      try {
        const res = await scanAsync(root);
        const items = Array.isArray(res) ? res : res && res.items;
        if (!Array.isArray(items)) throw new Error("scan returned no list");
        setItems(items, now(), Array.isArray(res) ? null : res.actorImages);
        const again = [...patchedDuring];
        patchedDuring = null;
        if (again.length) patch(again);
        report("background", Date.now() - t0);
        saveSnapshot();
      } catch (e) {
        patchedDuring = null;
        // Keep serving what we have; try again after another ttl.
        if (cache) cache.at = now();
        report("background", Date.now() - t0, String((e && e.message) || e));
      } finally {
        stats.running = false;
        inflight = null;
      }
      return cache ? cache.items : [];
    })();
    return inflight;
  }
  function load(fresh) {
    const t = now();
    if (!cache && snapshot) {
      let snap = null;
      try { snap = snapshot.load(); } catch {}
      if (snap && Array.isArray(snap.items)) {
        // A snapshot without the performer pictures (3.2.15-3.2.17) is
        // seeded as already expired: no walk here, a background scan
        // fills them in.
        const hasActors = Array.isArray(snap.actors);
        setItems(snap.items, hasActors ? Number(snap.at) || 0 : 0, hasActors ? snap.actors : []);
        stats.source = "snapshot";
      }
    }
    if (fresh || !cache) scanSync();
    else if (t - cache.at > ttlMs) {
      if (scanAsync) refresh();
      else scanSync();
    }
    return cache;
  }
  // Re-read only these folders (root-relative, `/`-joined) and swap
  // their films in the cache. Cheap: one readdir per folder.
  function patch(folders) {
    const wanted = [...new Set(folders.filter((f) => typeof f === "string" && f))];
    if (!wanted.length || !cache) return;
    const fresh = scan(root, { only: wanted.map((f) => f.split("/")) });
    const drop = new Set(wanted);
    const dirOf = (id) => id.split("/").slice(0, -1).join("/");
    const items = cache.items
      .filter((i) => !drop.has(dirOf(i.id)))
      .concat(fresh)
      .sort((a, b) => b.mtime - a.mtime || a.id.localeCompare(b.id));
    cache = {
      ...cache,
      items,
      byId: new Map(items.map((i) => [i.id, i])),
    };
    stats.films = items.length;
  }
  function refreshFolders(folders) {
    if (!cache) {
      load(false);
      return;
    }
    if (patchedDuring) for (const f of folders) patchedDuring.add(f);
    patch(folders);
    if (!inflight) saveSnapshot();
  }
  // Where a performer's library picture comes from, or null. Priority
  // inside the library: a local .nfo thumb, then a remote .nfo thumb,
  // then the `.actors` folder. (A confirmed TPDB override, held by the
  // server, outranks all three; no picture means the initial disc.)
  // Only a name a listed film's cast actually reports can resolve.
  // Every library picture source a named performer has (3.2.6):
  // { named, nfo, actors } where each source is { kind, rel|url, via }
  // or null. The gallery and the primary-picture choice need the
  // tiers separately; performerImageSource keeps the old best-of.
  function performerImageSources(name) {
    if (typeof name !== "string" || !name.trim()) return { named: false, nfo: null, actors: null };
    const { items, actorImages } = load(false);
    let nfoLocal = null;
    let nfoRemote = null;
    let named = false;
    for (const it of items) {
      for (const d of it.actorDetails || []) {
        if (d.name !== name) continue;
        named = true;
        if (!nfoLocal && d.thumbLocal) nfoLocal = d.thumbLocal;
        if (!nfoRemote && d.thumbRemote) nfoRemote = d.thumbRemote;
      }
    }
    if (!named) return { named: false, nfo: null, actors: null };
    const rel = actorImages.get(name.trim().toLowerCase());
    return {
      named: true,
      nfo: nfoLocal ? { kind: "local", rel: nfoLocal, via: "nfo" }
        : nfoRemote ? { kind: "remote", url: nfoRemote, via: "nfo" } : null,
      actors: rel ? { kind: "local", rel, via: "actors" } : null,
    };
  }
  function performerImageSource(name) {
    const sources = performerImageSources(name);
    return sources.nfo || sources.actors || null;
  }
  return {
    root,
    list: ({ fresh = false } = {}) => load(fresh).items,
    // 3.2.15: background refresh (awaitable), targeted refresh, status.
    refresh,
    refreshFolders,
    status: () => ({ ...stats, cachedAt: cache ? new Date(cache.at).toISOString() : null, ttlMs }),
    // One listed film by its id, or null.
    get: (id) => (typeof id === "string" && load(false).byId.get(id)) || null,
    // A film id from the browser and 'video', 'poster' or 'thumb' -> the real
    // path of that file, or null. Only what the scan listed is ever served.
    resolve(id, want = "video") {
      if (
        typeof id !== "string" ||
        !["video", "poster", "thumb"].includes(want)
      )
        return null;
      const it = load(false).byId.get(id);
      const rel = it && it[want];
      if (!rel) return null;
      const segs = rel.split("/");
      if (!segs.every(isPlainName)) return null;
      if (kindOfName(rel) !== (want === "video" ? "video" : "image"))
        return null;
      return insideRoots(path.join(root, ...segs), [root], realpath);
    },
    performerImageSource,
    performerImageSources,
    // One named tier ('nfo' | 'actors') as a real path inside the
    // root, or null (absent, or remote -- the server fetches that
    // through its cache instead).
    resolvePerformerImageTier(name, tier) {
      const src = performerImageSources(name)[tier];
      if (!src || src.kind !== "local") return null;
      const segs = src.rel.split("/");
      if (!segs.every((seg) => seg === ACTORS_DIR || isPlainName(seg))) return null;
      if (kindOfName(src.rel) !== "image") return null;
      return insideRoots(path.join(root, ...segs), [root], realpath);
    },
    // A performer's local library picture as a real path inside the
    // root, or null (no picture, or a remote one the server fetches
    // into its cache instead). The `.actors` segment is the one dot
    // folder allowed here, exactly as `.posters` is for film frames.
    resolvePerformerImage(name) {
      const src = performerImageSource(name);
      if (!src || src.kind !== "local") return null;
      const segs = src.rel.split("/");
      if (!segs.every((seg) => seg === ACTORS_DIR || isPlainName(seg)))
        return null;
      if (kindOfName(src.rel) !== "image") return null;
      return insideRoots(path.join(root, ...segs), [root], realpath);
    },
    // Every named performer with a library picture: name -> 'nfo' |
    // 'actors', for the list payload. Names without one are absent.
    performerImageKinds() {
      const out = {};
      for (const it of load(false).items) {
        for (const d of it.actorDetails || []) {
          if (d.name in out) continue;
          const src = performerImageSource(d.name);
          if (src) out[d.name] = src.via;
        }
      }
      return out;
    },
  };
}

// One full scan in a worker thread. -> Promise<items>.
// -> Promise<{ items, actorImages: [[name, rel], ...] }>. A walk stuck
// on a dead share is killed after `timeoutMs`, so `inflight` never
// stays set for good and the next ttl can try again.
// A timed-out worker may ignore terminate() while it is blocked in a
// syscall on a dead share. Its slot is held until the thread has really
// exited, so repeated refreshes can never pile up live workers.
let liveWorkers = 0;
const MAX_LIVE_WORKERS = 1;

function scanInWorkerFull(root, { timeoutMs = 10 * 60000, script, createWorker } = {}) {
  return new Promise((resolve, reject) => {
    if (liveWorkers >= MAX_LIVE_WORKERS) {
      reject(new Error("a previous scan worker has not exited yet"));
      return;
    }
    const w = createWorker
      ? createWorker(root)
      : new (require("worker_threads").Worker)(script || path.join(__dirname, "adflix-library-worker.js"), {
          workerData: { root },
        });
    liveWorkers++;
    let settled = false;
    let released = false;
    const release = () => {
      if (!released) { released = true; liveWorkers--; }
    };
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };
    const timer = setTimeout(() => {
      // Timed out: reject now, but keep the slot until the real exit.
      done(reject, new Error(`scan timed out after ${timeoutMs} ms`));
      try { Promise.resolve(w.terminate()).catch(() => {}); } catch {}
    }, timeoutMs);
    if (timer.unref) timer.unref();
    w.once("message", (m) => {
      if (settled) return;
      release(); // the work is finished; exit follows at once
      if (m && m.ok) done(resolve, { items: m.items, actorImages: m.actorImages });
      else done(reject, new Error((m && m.error) || "scan failed"));
    });
    w.once("error", (e) => { if (!settled) release(); done(reject, e); });
    // The only place the slot is released: the thread is really gone.
    w.once("exit", (code) => {
      release();
      done(reject, new Error(`scan worker exited with ${code}`));
    });
  });
}

function scanInWorker(root, opts) {
  return scanInWorkerFull(root, opts).then((r) => r.items);
}

module.exports = {
  scanInWorker,
  scanInWorkerFull,
  THUMB_DIR,
  ACTORS_DIR,
  thumbName,
  classifyActorThumb,
  parseNfo,
  titleFromName,
  posterFor,
  scanLibrary,
  scanActorImages,
  createLibrary,
};
