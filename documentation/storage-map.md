# Storage map

Everything Grabbit remembers lives under `DATA_DIR` (`/data` in the image,
`./data` outside Docker). Verified against commit `73547d3` by grepping
`path.join(DATA_DIR, ...)`; the entries added since were listed at 3.2.22. This file lists names and roles only; it holds no
paths from a real host and no secret values. Media directories are
configured independently of `DATA_DIR` (see `documentation/configuration.md`).

Rules that apply to all of it are in `CLAUDE.md` ("Writing files safely"):
write with `writeJsonAtomic()`, read with `readJsonState()`, quarantine
unparseable files as `.corrupt-<stamp>`, never write a rebuilt copy over the
original, and change state through the API because the server caches it.
`writeJsonAtomic()` writes a temp file in the same directory, fsyncs it, then
renames it over the target, so a process crash leaves either the old or the
new file, never a half-written one. The parent directory is not fsynced after
the rename, so the rename itself is not guaranteed to survive a power loss
(the old file can come back).

## Snapshotted JSON state (`STATE_FILES` in `server.js`)

Daily snapshots go to `DATA_DIR/backups/<YYYY-MM-DD>/`. `/api/health` reports
them.

- `STATE_BACKUP_DAYS` (default 7) counts dated folders, not calendar days; the
  oldest folders beyond the count are pruned. `0` disables snapshots.
- A day that already has a folder is skipped, so the snapshot is the state as
  of the first start that day, not of the end of the day.
- `items.db` and `dupes.db` are also copied into the dated folder, best effort
  (consistent SQLite `VACUUM INTO` copy; a failure is only logged).

| File | Owner (code) | Holds |
|------|--------------|-------|
| `downloaded.json` | `server.js` | Dedup registry (most important) |
| `music.json` | `server.js` | Music library index |
| `history.json` | `server.js` | Up to 200 recent records (finished or failed jobs, including synchronous activity) |
| `playlists.json` | `server.js` | Watched playlists |
| `rules.json` | `server.js` (`sanitizeRules`) | Download rules |
| `templates.json` | `server.js` | Output templates |
| `scheduled.json` | `server.js` | Scheduled downloads |
| `retry-queue.json` | `server.js`, `retry-queue.js` | Retryable failures with backoff |
| `genres.json` | `server.js` | Genre vocabulary |
| `push-subscriptions.json` | `server.js` | Web Push subscriptions (sensitive) |
| `gda-clients.json` | `gda.js` (registry read/write), `gda-admin.js` (CLI) | Per-app API clients (sensitive) |
| `sessions.json` | `sessions.js` | Revoked login session ids with their expiry; not snapshotted, so a restore cannot revive a revoked session |
| `profiles.json` | `profiles.js`, `server.js` | Creator profiles, including verified links to creators in the connected apps |
| `source-rules.json` | `server.js`, `source-rules.js` | The owner's General / 18+ / Off decision per source. Snapshotted daily |
| `ads-seal-key.json` | `ads-links.js` | Key that seals Adshortis account links (sensitive). Snapshotted daily |
| `inbox-settings.json` | `server.js`, `inbox.js` | Inbox settings |
| `thumb-index.json` | `thumb-index.js`, `server.js` | Thumbnail provenance: which entries, jobs, items or previews each cached picture belongs to. `/api/thumb` serves or fetches only an indexed picture, to a view its strictest provenance allows. |

## Other stores (not in `STATE_FILES`)

| Path | Owner | Notes |
|------|-------|-------|
| `audio-state.json` | `server.js`, `audio-state.js` | Music and audiobook player state: likes, resume positions, history, bookmarks, playlists |
| `ads-logins.json`, `ads-mode.json` | `ads-links.js` | Adshortis links per login and the stored mode |
| `adflix-state.json` | `server.js`, `adflix-state.js` | Adflix favourites, seen, resume positions, history |
| `adflix-overrides.json`, `adflix-genres.json`, `adflix-library.json` | `server.js`, `adflix-overrides.js`, `adflix-genres.js`, `adflix-files.js` | Owner-confirmed metadata matches, genre preferences and local library edits |
| `metadata-hub.json`, `metadata-hub-cache.json` | `metadata-hub.js` | Metadata Hub flag, links and fetched records. See `metadata-hub.md` |
| `adflix-library-scan.json`, `adflix-performer-cache.json`, `adflix-studio-cache.json`, `adflix-image-cache/` | `server.js`, `adflix-*.js` | Regenerable Adflix caches: the last film scan, fetched performer and studio details, fetched pictures (5 MB per picture, no total limit) |
| `disk-frames/` | `server.js` | Regenerable frames cut from local videos for profile galleries; unused ones are pruned after `DISK_FRAME_MAX_DAYS` (default 30) |
| `downloaded.journal.jsonl` | `server.js`, `state-file.js` | Registry marks since the last compaction of `downloaded.json`, one fsynced JSON line each (`{"set":{...}}` / `{"del":[...]}`), replayed at boot and truncated when the registry is compacted (5 s after the first pending mark, at 500 pending, or on shutdown/snapshot/batch drain/manual mark). Not snapshotted: a snapshot compacts first, so it holds the whole registry. Holds source URLs and file names: **treat as sensitive**. |
| `items.db` | `item-store.js` | SQLite (WAL). Migrations copy the DB first (`VACUUM INTO`). A newer DB than the code is refused. |
| `dupes.db` | `dupe-store.js` | SQLite for the Duplicate Manager |
| `dupe-trash/` | `dupe-trash.js` | Duplicates set aside, restorable |
| `dupe-thumbs/` | `dupe-routes.js` | Regenerable thumbnail cache |
| `thumbs/`, `covers/` | `server.js` | Regenerable caches. In `thumbs/`, `<sha1>.<ext>` is a picture fetched from its site URL, `keep-<tag>-<sha1>.<ext>` one made again from an entry's own file, and `f-<sha1>.<ext>` a frame Grabbit took for one entry. The first start with `thumb-index.json` moved every older file into `thumbs/quarantine-<stamp>/`; those files are never served and can be deleted by hand. |
| `models/` | `dupe-ai.js` | Optional AI model files |
| `routing.jsonl` (+ `.1`) | `server.js` (`logRoutingDecision()`) | Smart Routing log. Best effort (a write failure is only a warning). Holds source URLs and creator names: **treat as sensitive**. A logged decision can lack a history row (open decision D4). |
| `server.log` (+ `.1`) | `server.js` | Server log |
| `cookies/` | `cookies.js` | yt-dlp cookie files (sensitive). Defaults to `/data/cookies` unless configured, so set it explicitly outside Docker. |
| `egram-seal.key` | `server.js` (`egramSealSecret()`) | Session sealing key (sensitive). Created only when the native Elitogram gateway initialises, neither `GRABBIT_SECRET` nor a password is set, and the file does not exist. |
| `inbox/` | `server.js`, `inbox.js` | `staged/` staged files, `redrops/`, and `shadow.jsonl` (shadow log) |
| `backups/` | `server.js` | Dated snapshot folders |

Both logs rotate the same way: when the existing file is larger than 5 MiB
before an append, it is renamed to `.1` (replacing an older `.1`) and a new
file starts.

## What happens when a state file does not parse

Precisely, from `readJsonState()`:

1. A missing file is a fresh install and returns the fallback silently. A
   file that exists but cannot be read is reported as unreadable, not
   treated as missing (`readJsonStateDetailed()` in `state-file.js`).
2. An unparseable file (or one holding a value the caller refuses) is
   renamed to `<name>.corrupt-<stamp>`; if the rename fails, the bytes are
   copied there instead. Only when both fail does the original stay in
   place unpreserved, and then nothing is written over it.
3. Snapshots are tried newest first, **falling back to older dated folders**
   when the newest copy is damaged too (empty copies are skipped).
4. A snapshot that parses is written back to the original path with
   `writeJsonAtomic()` and logged as "restored from the snapshot of
   YYYY-MM-DD". If the damaged original could not be preserved, the
   snapshot is restored in memory only and the file is left untouched.
5. With no usable snapshot the fallback is returned ("starting empty") and
   no reconstruction is written over the damaged original (D1, closed).

Exceptions:

- `downloaded.json` (D1, closed): only a genuinely missing registry with no
  kept `.corrupt-*` copy beside it is a fresh install, seeded from
  `history.json` (best effort; history writes keep at most 200 rows,
  `HISTORY_MAX`). A damaged or unreadable registry, or a missing one next
  to a kept `.corrupt-*` copy, is never replaced by that history floor: the
  damaged bytes stay kept, the server runs with an empty registry, and the
  damage is reported in the log and on `GET /api/health`
  (`registry.damaged`, and the `downloaded.json` state row flagged
  `corrupt` with a `damaged` reason) until the owner repairs the kept file,
  renames it back to `downloaded.json` and restarts (or removes the
  `.corrupt-*` copies for a fresh start). If the damaged original could not
  be moved or copied aside, compaction writes to `downloaded.json` are held
  back so it is never overwritten; marks keep journaling.
  Either way, `downloaded.journal.jsonl` is then replayed over the result:
  journaled marks are fsynced facts, newer than the file, a restored
  snapshot and the fresh-install seed alike. A torn final journal line (a
  power cut mid-append) is skipped and logged; at most that one mark is
  lost.
- `profiles.json` fails closed. After a failed recovery it writes
  `profiles.json.damaged` and refuses every read until the owner repairs the
  kept `.corrupt` file, removes the marker and restarts. The read-only path
  (`readProfilesReadOnly()`) never restores from a snapshot; it throws.
- `gda-clients.json` is read by `gda.js`, not `readJsonState()`. An unparseable
  file loads no app clients (the shared password still works) and is logged.
  It is not quarantined or restored.

## After a crash, check first

1. Before restarting, copy the damaged file and any `*.corrupt-*` copy to a
   safe place outside `DATA_DIR`. The damaged bytes are preserved as
   `.corrupt-<stamp>` (renamed, or copied when the rename fails) and are
   never written over by a reconstruction; if they could not be preserved
   at all, writes to that path are held back and the log and
   `GET /api/health` say so.
2. `ls DATA_DIR/*.corrupt-* DATA_DIR/*.damaged` (any hit means damage was seen).
3. `server.log` (and `.1`): search for `did not parse`, `restored from the
   snapshot`, `no usable snapshot`, `snapshot failed`.
4. `routing.jsonl` (sensitive) for the last routing decisions, if the issue
   is about where a video went.
5. `GET /api/health` for snapshot status.

## Backup and rollback

- Preferred consistent backup: stop the container, then copy the whole
  `DATA_DIR`. Alternatively use the dated snapshot folders, whose SQLite
  copies are consistent. **Do not copy a live `items.db`, `dupes.db` or their
  `-wal`/`-shm` files as a backup**: a live copy can be inconsistent.
- Restore a JSON file by copying it from a `DATA_DIR/backups/YYYY-MM-DD/`
  folder with the container stopped. The newest folder may not hold the file,
  and automatic recovery may have used an older retained folder, so a restored
  copy can be several days old: registry entries added after that date are
  lost, and those items may download again. Check the date of the folder the
  file came from (for a manual restore, the folder you copied from; after
  automatic recovery, `server.log` names it: "restored from the snapshot of
  YYYY-MM-DD"), and before relying on a folder check that the expected SQLite
  copies (`items.db`, `dupes.db`) exist there, because those copies are best
  effort.
- After a restore, check: the container starts without `.corrupt-*` or
  `.damaged` messages in `server.log`; `/api/health` is ok; and a known
  downloaded URL is still reported as downloaded. Signed in, open
  `/api/resolve?url=<a URL you downloaded>` and check that the JSON field
  `downloaded` is `true` (this resolves the URL online through its extractor).
- Rolling back to an older image: `items.db` is refused if newer than the
  code. The item schema is v7. `scripts/library-downgrade-v7.js` downgrades it from
  v7 to v6 and `scripts/library-downgrade-v6.js` from v6 to v5 (the latter is
  covered by `test/library-downgrade.test.js`). Take a copy of
  `DATA_DIR` before upgrading.
- Never delete or blanket-clean `DATA_DIR` to tidy after a test; remove only
  files the test created.
- Media folders (`DOWNLOAD_DIR`, music, audiobooks, app import folders) are
  outside `DATA_DIR` and are not covered by snapshots.
