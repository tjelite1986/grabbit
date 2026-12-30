# Feature map

Where each feature lives. Verified against commit `73547d3`; the rows for
features added since were written at 3.2.22 (146 test files). Search by symbol,
not by line number. "Test" names are files in `test/`.

## Core

| Feature | Files | Tests |
|---------|-------|-------|
| HTTP server, auth, cross-site checks, job engine, history, watcher | `server.js` | `contract.test.js`, `social-static.test.js`, `guard-http.test.js`, `guard-jobs.test.js`, `guard-storage.test.js` |
| Site extractors (resolve, profile listing) | `extractors/index.js`, `extractors/<site>.js`, `extractors/util.js`. URL rules: `CLAUDE.md` "Security" section; direct fetches use `safeFetch()` | `facebook-title-id.test.js`, `source-tags-generic.test.js` |
| URL safety (public-address guard, safe fetch) | `url-guard.js` | `guard-url.test.js`, `guard-http.test.js` |
| Link lookup limit and cancel on disconnect | `lookup-limit.js`, `cancel-scope.js` | `lookup-limit.test.js` |
| Cookies for yt-dlp | `cookies.js` | |
| Retry queue (retryable upstream failures) | `retry-queue.js`, `DATA_DIR/retry-queue.json` | `retry-queue.test.js` |
| Premium fallback (YouTube Music) | `premium-fallback.js` | |
| Safe cross-mount copy | `safe-copy.js` | `safe-copy.test.js` |
| Release SHA | `release.js` | `release.test.js` |
| Version label (single source) | `version.js` | `version-labels.test.js` |
| Start-up phases and deferred work | `boot-status.js` | `startup-3213.test.js` |
| Login sessions (server-side expiry, revocation) | `sessions.js` | `sessions.test.js`, `auth-token.test.js` |
| State files and the registry journal | `state-file.js` | `state-file.test.js`, `registry-journal.test.js` |
| Bounded child processes and response bodies | `bounded.js` | `bounded.test.js`, `lookup-limit.test.js` |
| Download option parsing, readable download errors, retry classification | `download-params.js`, `download-errors.js`, `retry-errors.js`, `media-format.js` | `download-params.test.js`, `download-errors.test.js`, `retry-errors.test.js`, `media-format.test.js` |
| Rules (field cleaning, safe regex matching) | `rule-patterns.js` | `rule-patterns.test.js` |
| Subtitle files beside a video | `subtitles.js` | `subtitles.test.js` |
| Audio-track language choice | `audio-lang.js` | `audio-lang.test.js` |
| Per-app API access (`/api/v1`) | `gda.js`, `gda-admin.js` | `gda.test.js` |
| Extra yt-dlp args allowlist (`ALLOWED_ARGS`, `parseExtraArgs`) | `server.js`: `ALLOWED_ARGS` and `parseExtraArgs()`; callers are `POST /api/templates/save` (validates on save) and `GET /api/jobs/start` (`xargs` query). Find: `rg -n -e ALLOWED_ARGS -e parseExtraArgs server.js` . Binding rule: `CLAUDE.md` "Security" (allowlist only, never a denylist). The synchronous `/api/download` and `/api/download-all` contracts take no `xargs`, so an allowlist change does not affect them; `/api/jobs/start` strips `xargs` for app clients without the admin audience, and the internal principal cannot start jobs at all | `guard-ytdlp-args.test.js` (dedicated, through HTTP); `contract.test.js` checks that an app client's `xargs` is dropped |

## Classification and routing

| Feature | Files | Tests |
|---------|-------|-------|
| Audience gate (general / adult / unknown) | `audience.js` | `audience.test.js`, `audience-gate.test.js`, `adult-separation.test.js` |
| Smart Video Routing (destination decision) | `smart-routing.js`, `smartRoute()` in `server.js` | `smart-routing.test.js` |
| Source tags and hashtags (what a source said; never decides a destination) | `source-meta.js` | `item-meta.test.js`, `source-tags-generic.test.js` |
| Routing decision log | `logRoutingDecision()` in `server.js`, `DATA_DIR/routing.jsonl` | |
| Creator profiles, merge suggestions, verified links to connected apps | `profiles.js`, `public/hub/profile-links.js`, `public/hub/shared/creators.js` | `profiles.test.js`, `merge-suggestions.test.js`, `merge-suggestions-ui.test.js`, `profile-linking.test.js`, `profile-links-client.test.js`, `profile-gallery.test.js`, `profile-stats-cache.test.js`, `universal-creator.test.js`, `hub-creators.test.js` |
| Source rules (General / 18+ / Off per source) | `source-rules.js` | `source-rules.test.js`, `audience-gate.test.js`, `hub-system.test.js` |
| Name handling (sanitizers, byte clamp, folding, list splitting) | `name-safety.js`, `name-match.js`, `name-lists.js` | `name-safety-music-part.test.js`, `name-match.test.js`, `name-lists.test.js` |
| Item and delivery store (SQLite); owner tags; finding an item's file | `item-store.js`, `item-meta.js`, `item-file.js` | `item-store.test.js`, `item-meta.test.js`, `item-file.test.js`, `item-key-merge.test.js` |

`smart-routing.js` decides destinations. `source-meta.js` only records what a
source said. `routing.jsonl` is a log. Folders are directories. Do not merge
these concepts (see `START-HERE.md`).

## Hub, apps and gateways

| Feature | Files | Tests |
|---------|-------|-------|
| Hub dashboard counts | `hub.js` (server side), `public/hub/` (browser) | `hub.test.js`, `hub-default.test.js` |
| Dashboard Action Center and nav counters | `nav-counters.js`, `public/hub/dashboard.js` | `nav-counters.test.js`, `hub-dashboard.test.js`, `hub-contracts-server.test.js` |
| System page (settings, rules, cookies, notifications, retry, destinations, storage, tools) | `public/hub/system.js` | `hub-system.test.js`, `hub-system-parity.test.js` |
| Download page (advanced options, playlists, site search) and entry points (share target, old links) | `public/hub/download.js`, `public/hub/entry.js` | `hub-download-parity.test.js`, `hub-entry-parity.test.js` |
| Review Center | `public/hub/review.js` | `review-center.test.js` |
| Metadata & Tags Workbench | `public/hub/metadata.js` | `metadata-workbench.test.js` |
| Privacy mode, screenshot studio, Live Show | `public/hub/privacy.js` | `privacy-screenshot.test.js`, `privacy-live-319.test.js`, `screenshot-icon-322.test.js`, `capture-repeat-324.test.js`, `capture-player-325.test.js` |
| Music and audiobook players, audio libraries | `audio-library.js`, `audio-state.js`, `book-metadata.js`, `music-match.js`, `public/hub/audio.js` | `audio-players.test.js`, `music-player-320.test.js`, `music-player-321.test.js`, `music-layout-323.test.js`, `music-lidarr-layout.test.js`, `music-match.test.js`, `book-metadata.test.js`, `library-audio-sections.test.js`, `audio-library-adult-refusal.test.js` |
| Adshortis gateway (`/api/ads`) and native pages | `adshortis-gateway.js`, `ads-route-matrix.js`, `ads-member-rows.js`, `ads-links.js`, `public/hub/ads/` | `ads-gateway.test.js`, `ads-gateway-member.test.js`, `ads-route-matrix.test.js`, `ads-creators-contract.test.js`, `ads-creators-ui.test.js`, `ads-genre-3217.test.js`, `ads-hub-static.test.js`, `ads-isolation.test.js`, `ads-modules.test.js`, `ads-server.test.js` |
| Adflix: film scan (worker), file index and library manager, organize, viewing state | `adflix-library.js`, `adflix-library-worker.js`, `adflix-files.js`, `adflix-organize.js`, `adflix-state.js`, `public/hub/adflix.js` | `adflix-library.test.js`, `adflix-library-3210.test.js`, `adflix-library-3211.test.js`, `adflix-library-scale-3212.test.js`, `adflix-library-scan-3215.test.js`, `adflix-organize.test.js`, `adflix-state.test.js`, `adflix-views.test.js`, `adflix-player-views.test.js` |
| Adflix: metadata provider, confirmed overrides, performers, studios, genres, picture cache | `tpdb.js`, `adflix-overrides.js`, `adflix-performers.js`, `adflix-studios.js`, `adflix-genres.js`, `adflix-images.js` | `tpdb.test.js`, `adflix-overrides.test.js`, `adflix-metadata-server.test.js`, `adflix-metadata-views.test.js`, `adflix-performer-326.test.js`, `adflix-performer-327.test.js`, `adflix-movie-cover-328.test.js`, `adflix-genres-329.test.js`, `adflix-actor-images.test.js` |
| Metadata Hub reader (read-only) | `metadata-hub.js` | `metadata-hub.test.js`, `metadata-hub-server.test.js` |
| Shared feed player and player choice per video | `public/hub/shared/feed-player.js`, `player-routing.js` | `hub-shared-static.test.js`, `player-routing.test.js`, `menu-breakpoint-3216.test.js` |
| Module registry (on/off per section) | `modules.js` | `tik-modules.test.js` |
| TikShortis gateway and embed | `tikshortis-gateway.js`, `tikshortis-embed.js`, `public/hub/tik/` | `tik-gateway.test.js`, `tik-server.test.js`, `tikshortis-embed.test.js`, `tik-player-static.test.js` |
| Social & Photos (Elitogram) gateway | `egram-gateway.js`, `public/hub/social/` | `egram-gateway.test.js`, `egram-server.test.js` |
| Posts publishing | `posts-publish.js` | `posts-publish.test.js` |
| Platform drop / import folders | `platform-drop.js` | `platform-drop.test.js` |
| Instagram inbox | `inbox.js` | `inbox.test.js`, `inbox-e2e.test.js` |
| Libraries for other apps | `adshortis-library.js`, `adflix-library.js`, `library.js` | `adshortis-library.test.js`, `adflix-library.test.js`, `library.test.js`, `library-downgrade.test.js` |
| Media viewer | `media-viewer.js` | `media-viewer.test.js`, `local-thumbs.test.js` |
| Audience gate on Grabbit's own surfaces (Media, history, dashboard, jobs, thumbnails) | `server.js` (`wantsAdultView`, `registryForView`, `viewOfJob`), `thumb-index.js` | `audience-view.test.js`, `audience-view-static.test.js`, `local-thumbs.test.js`, `thumb-index.test.js`, `audience-gate.test.js` |

## Duplicate Manager

Files `dupe-*.js` (service, scan, store, analyzer, regroup, trash, adapters, routes,
media, photo, video, phash, ai, classify, group, quality), UI in
`public/hub/dupes/`. Tests: `dupe-adapters.test.js`, `dupe-ai.test.js`,
`dupe-analyzer.test.js`, `dupe-classify.test.js`, `dupe-group.test.js`,
`dupe-media.test.js`, `dupe-phash.test.js`, `dupe-photo.test.js`,
`dupe-quality.test.js`, `dupe-regroup.test.js`, `dupe-routes.test.js`, `dupe-scan.test.js`,
`dupe-service.test.js`, `dupe-store.test.js`, `dupe-trash.test.js`,
`dupe-video.test.js` and `meta-dupes-e2e.test.js`.
Data: `dupes.db`, `dupe-trash/`, `dupe-thumbs/`, `models/`.

## Front ends

| Surface | Path |
|---------|------|
| Hub (`/`) | `public/hub/index.html`, `public/hub/hub.js`, `public/hub/hub.css`, one view model per page beside them, shared components in `public/hub/shared/` (`creators.js`, `feed-player.js`, `sheets.js`, `icons.js`, `links.js`) |
| Classic (`/classic/`) | `public/index.html` |
| Share target (`/share`) | served by the hub; a shared link fills the Add form |
| Service worker | `public/sw.js` (must never intercept `/api/` or `/login`) |

## Selected prefix map (not a complete route list)

`/api/hub/*` (most routes, including `/api/hub/audio`, `/api/hub/adflix`,
`/api/hub/sources`, `/api/hub/source-rules` and `/api/hub/nav-counters`),
`/api/ads` (Adshortis gateway, native mode only), `/api/library`, `/api/playlists`, `/api/music`,
`/api/jobs/*`, `/api/v1/*` (GDA), `/api/retry`, `/api/templates`, `/api/push`,
`/api/health`, `/api/cookies`, `/api/tik`, `/api/egram`, `/api/rules`,
`/api/history`, `/api/downloaded`, `/api/resolve`, `/api/profile`,
`/api/download` and `/api/download-all` (synchronous contracts for co-hosted
callers, keep their shape), `/api/thumb`, `/api/media`, `/api/folders`,
`/api/egram/creators-classify`, `/api/config`, `/api/sites`, `/api/search`.

Route discovery needs both direct routes and mounts:

```bash
rg -n "app\.(get|post|put|delete|patch)\(" server.js
rg -n "app\.use\(['\"]/api" server.js     # Tik, Elitogram, Duplicate Manager, /api/v1
```

Tik (`/api/tik`), Elitogram (`/api/egram`) and the Duplicate Manager
(`/api/hub/dupes/v2`, `dupe-routes.js` `createRouter`) are mounted with
`app.use`, so many of their sub-routes do not appear in the first command.
