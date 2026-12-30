# Architecture

Grabbit is one Node.js (Express) process with a vanilla-JavaScript web app.
Downloads and media tools run in child processes (yt-dlp, gallery-dl, ffmpeg,
Python for tags); AI inference runs inside the server process. State lives in
`DATA_DIR`, and media lives in folders you mount. TikShortis, Elitogram and
Adshortis are **separate applications** with their own databases and media;
Grabbit talks to them through narrow gateways. On its side Grabbit keeps only
the sealed sessions and account links for those apps and a mirror of the
creator classifications it uses to filter Social & Photos.

## Overview (implemented in 3.2.22)

The first diagram shows how a request travels; the second shows where the
work runs and where data is stored.

**Requests**

```mermaid
flowchart TD
  subgraph Browser
    HUB["Hub web app<br/>public/hub/"]
    CLASSIC["Classic view<br/>/classic/"]
  end

  AUTH["Password gate · cross-site checks<br/>GDA per-app access (/api/v1)"]

  subgraph Grabbit["Grabbit server (Node.js + Express)"]
    DL["Download engine<br/>jobs · retry queue · watcher"]
    META["Item store<br/>creators · tags"]
    SDM["Duplicate Manager"]
    TIKGW["TikShortis gateway<br/>/api/tik"]
    EGGW["Social & Photos gateway<br/>/api/egram"]
    ADSGW["Adshortis gateway<br/>/api/ads"]
    PLAY["Players and viewers<br/>music · audiobooks · Adflix"]
  end

  GUARD["url-guard<br/>public-address check"]

  subgraph Apps["Separate applications (optional)"]
    TIK["TikShortis"]
    EG["Elitogram"]
    ADS["Adshortis"]
  end

  HUB --> AUTH
  CLASSIC --> AUTH
  AUTH --> DL & META & SDM & TIKGW & EGGW & ADSGW & PLAY
  DL --> GUARD
  TIKGW --> TIK
  EGGW --> EG
  ADSGW --> ADS
  SDM -. "dedupe adapters" .-> Apps
```

**Processes and storage**

```mermaid
flowchart LR
  DL["Download engine"]
  SDM["Duplicate Manager"]

  subgraph Tools["Child processes"]
    YTDLP["yt-dlp / gallery-dl"]
    FF["ffmpeg / ffprobe"]
    PY["python3 + mutagen"]
  end

  ONNX["ONNX Runtime · DINOv2<br/>(optional, in-process)"]

  subgraph Data["DATA_DIR"]
    JSON["State JSON<br/>+ daily snapshots"]
    ITEMS[("items.db")]
    DUPES[("dupes.db")]
    TRASH["dupe-trash/"]
  end

  subgraph Storage["Your media volumes"]
    LIB["Grabbit library"]
    MUSIC["Music / audiobooks"]
    APPROOT["App import folders<br/>(opt-in)"]
  end

  DL --> Tools
  DL --> Storage
  DL --> JSON & ITEMS
  SDM --> FF & ONNX
  SDM --> DUPES & TRASH
  SDM -. "read-only scan" .-> Storage
  APPROOT -. "imported by" .-> APPS["TikShortis / Elitogram"]
```

## Components

| Component | Where | What it does |
|---|---|---|
| Hub web app | `public/hub/` | The interface: Dashboard, Download, Queue & jobs, Media, Library, Music, Audiobooks & Stories, Profiles, Review, Inbox, Duplicates, Metadata & tags and System, plus TikShortis, Social & Photos, Adshortis 18+ and Adflix 18+ when they are switched on. System replaced the earlier Settings, Distribution and Conversion pages. Privacy mode and the screenshot studio (`privacy.js`) work on every page. |
| Classic view | `public/index.html`, served at `/classic/` | The 2.x single-page app, kept as a fallback. Every setting it has is also in the hub; subtitle files and the audio-language choice exist only in the hub. |
| Download engine | `server.js`, `extractors/`, `premium-fallback.js`, `retry-queue.js` | Resolves links with site extractors and falls back to yt-dlp. The web UI runs downloads as background jobs with progress over Server-Sent Events, at most `MAX_ACTIVE_JOBS` at a time. The exception is the classic view's playlist and profile batch, which streams `/api/download-all` and downloads inside that request. The synchronous `/api/download` and `/api/download-all` endpoints for co-hosted apps also run in the request. |
| URL guard | `url-guard.js` | Submitted URLs must resolve to a public address unless `ALLOW_PRIVATE_ADDRESSES=1`. Guarded fetches (`safeFetch`) follow redirects by hand and re-check each hop; every extractor uses them. |
| Lookup limiter | `lookup-limit.js`, `cancel-scope.js` | `/api/resolve` and `/api/profile` run at most three lookups at a time (two for internal callers) with a short queue; a full queue answers 429 with `Retry-After`. When the caller disconnects or the time limit passes, `safeFetch` and `runBounded` stop the work. Other endpoints are not limited. |
| Item store | `item-store.js`, `item-meta.js`, `source-meta.js` | SQLite (`items.db`, WAL) with one row per downloaded item: audience, creator, source record, tags and an edit log. |
| Profiles and audience | `profiles.js`, `audience.js` | Creator profiles with several platform accounts and aliases. Audience (general or 18+) is set by hand and only ever tightens. |
| Source rules | `source-rules.js` | The owner's General / 18+ / Off decision per source, made on the System page. A rule affects later downloads only. |
| Audio libraries and players | `audio-library.js`, `audio-state.js`, `book-metadata.js`, `music-match.js`, `public/hub/audio.js` | Read-only scans of the music, audiobook, audio-story and other-audio folders for the hub's players, with likes, resume positions, bookmarks and playlists in `audio-state.json`. 18+ sources are refused for these libraries. |
| Subtitles and audio language | `subtitles.js`, `audio-lang.js` | Subtitle language pick and VTT to SRT conversion for files saved beside a video; the audio-track choice passed to yt-dlp. |
| Smart Duplicate Manager | `dupe-*.js`, `public/hub/dupes/` | Read-only scanner, photo/AI/video analysis, review UI, Smart Trash and restore. See the README section. |
| TikShortis gateway | `tikshortis-gateway.js`, `public/hub/tik/` | Native TikShortis pages. Requests pass a method and path allowlist to the TikShortis API; the TikShortis session is sealed in an HttpOnly cookie. |
| Social & Photos gateway | `egram-gateway.js`, `public/hub/social/` | Native pages over the Elitogram API. A request uses the general lane, or the review lane for unclassified content (`X-Egram-Audience`). Answers in both lanes are checked again against Grabbit's own 18+ profiles, and adult records are dropped. |
| Adshortis gateway | `adshortis-gateway.js`, `ads-route-matrix.js`, `ads-member-rows.js`, `ads-links.js`, `public/hub/ads/` | Native 18+ short-video pages. Requests pass a route allowlist to the Adshortis API; each login links its own Adshortis account, sealed on the server. |
| Adflix | `adflix-*.js`, `tpdb.js`, `metadata-hub.js`, `public/hub/adflix.js` | 18+ film library viewer over the `ADFLIX_LIBRARY` mount: scan in a worker thread, viewing state, library manager, owner-confirmed metadata from an optional provider, and the optional read-only Metadata Hub client. Read-only towards the library unless `ADFLIX_AUTO_ORGANIZE=1`. |
| Shared player | `public/hub/shared/feed-player.js`, `player-routing.js` | One vertical swipe player for TikShortis, Adshortis and Adflix; `player-routing.js` picks the player a video opens in from its save channel. |
| Start-up | `boot-status.js` | Listen first, then deferred jobs with a phase log. See [runtime](runtime.md#start-up-order). |
| GDA (per-app access) | `gda.js`, `gda-admin.js` | Passwords or bearer tokens per co-hosted app, each tied to an audience, targets and operations (`/api/v1/*`). |
| Module registry | `modules.js` | One list of hub modules, their audience and their switch. Planned modules are listed but never served. |

## Separate applications

| Application | Repository | Needed for | Without it |
|---|---|---|---|
| TikShortis | [tjelite1986/tikshortis](https://github.com/tjelite1986/tikshortis) | The native TikShortis pages (`TIKSHORTIS_MODE=native`) or the framed view (`embed`) | The TikShortis menu entry is hidden and `/api/tik` is not mounted. |
| Elitogram | [tjelite1986/elitogram](https://github.com/tjelite1986/elitogram) | Social & Photos (`EGRAM_MODE=native`) | The Social & Photos menu entry is hidden. |
| Adshortis | (separate application) | The Adshortis 18+ pages (`ADSHORTIS_MODE=native`) | The Adshortis menu entry is hidden and `/api/ads` is not mounted. |

Each is installed and run on its own. Grabbit can also drop finished files
into their import folders (`TIKSHORTIS_ROOT`, `EGRAM_IMPORT_DIR` with
`POSTS_TO_EGRAM=1`). The duplicate manager can ask them about shared copies
once each adapter has its three prerequisites: the shared token file
(`GRABBIT_DEDUPE_TOKEN_FILE`), the app's API URL and its library root. See
[the adapter settings](configuration.md#smart-duplicate-manager) in the configuration guide.

## Outbound network traffic

Grabbit contacts:

- the sites you download from (through yt-dlp, gallery-dl and the extractors);
- iTunes Search, Deezer and SoundCloud (a yt-dlp search), for music metadata
  lookups, and YouTube search for the YouTube Music fallback;
- GitHub, when you press **Get model** for the AI Photo Engine (if the
  model file goes missing or fails its check, press **Get model** again);
- your browser's push service, if you enable web-push notifications;
- TikShortis, Elitogram and Adshortis, if you configure them;
- `api.theporndb.net`, only when `TPDB_API_KEY` is set (Adflix metadata: the
  key, a search text and ids are sent, never media);
- picture hosts named by a film's `.nfo` or by that provider, fetched on the
  server and cached for Adflix;
- your Metadata Hub, only when `METADATA_HUB_URL` is set and the integration
  is turned on (read-only).

The duplicate analysis itself runs on your server. No media is uploaded for
analysis.

## Planned, not built

These are listed in `modules.js` with `planned: true`. They have no menu
entry and no routes in 3.2.22. Adshortis 18+ is no longer planned: it is a
module of its own. Adflix 18+ is not in the registry; it is switched on by
its library mount.

| Module | Audience |
|---|---|
| Videos (native) | General |
| Movies & music | General |
| Home | General |
| Adult videos & photos | 18+, isolated from general modules by design |

System → Tools lists the tools it found. A conversion queue is planned.
Adshortis tags, playlists and upload have gateway routes but no hub page yet.
