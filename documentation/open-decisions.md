# Open decisions (none; D1-D4 closed)

Four pre-existing discrepancies found by the structure audit and re-checked
against the application code of commit `73547d3`. They are
**owner decisions, not fixes**: nothing here was changed. Line numbers drift,
so search by symbol.

| Ref | Area | Short question |
|-----|------|----------------|
| D1 | Registry recovery | Closed: quarantine, restore newest usable snapshot, never write a reconstruction over the damaged original |
| D2 | Extractor fetches | Closed: every extractor uses `safeFetch()` |
| D3 | `route=smart` | Closed: owner web UI only; the internal principal is refused |
| D4 | Routing log | Closed: save-only early returns record a history row |

## D1. Registry rebuilt from capped history after corruption — closed

Closed by the owner's decision: a damaged `downloaded.json` is quarantined
as `.corrupt-<stamp>` (copied aside when the rename fails) and restored from
the newest usable daily snapshot, falling back to older snapshots when the
newest is damaged too. With no usable snapshot the damaged bytes stay kept,
no history reconstruction is written over them, the damage is reported in
the log and on `GET /api/health` (`registry.damaged` plus the state row),
and the server runs with an empty registry until the owner repairs the kept
file and restarts. A missing registry next to a kept `.corrupt-*` copy
counts as unrepaired damage, not a fresh install; only a genuinely missing
registry is seeded from history. If the damaged original could not be
preserved elsewhere, compaction writes to `downloaded.json` are held back
so it is never overwritten (marks keep journaling). Implemented in
`state-file.js` (`readJsonStateDetailed`, `restoreFromSnapshots`) and
`readDownloaded()` in `server.js`; pinned by `test/guard-storage.test.js`
and `test/state-file.test.js`. See `documentation/storage-map.md` for the
precise recovery rules.

## D2. Extractors use plain `fetch`, not `safeFetch` — closed

Closed by migrating all eight extractors to `safeFetch()`, giving xfree's
curl_cffi fetch the same manual per-hop redirect check, and running
`assertPublicUrl()` on `enrichJob`'s pageUrl. A guard test pins the empty
plain-fetch list, so a new extractor cannot reintroduce it unreviewed.

## D3. `route=smart` admits the internal principal — closed

Closed by the owner's decision: `route=smart` is owner web UI only. The
internal token is limited to the synchronous download contract
(`GET /api/download`, `GET /api/download-all`, and the lookups `GET /api/sites`,
`GET /api/resolve` and `GET /api/profile`) at the gate, so it cannot
reach `/api/jobs/start` at all, and the opt-in check in `startJobFromQuery()`
also refuses `who.kind === 'internal'` outright, so the rule holds even if
the gate changes. Pinned by `test/guard-http.test.js`.

## D4. Smart Routing decision without a history row — closed

Closed by the owner's decision: every smart routing decision has a matching
history row. The save-only early returns (an already imported or queued
Shorts item, an existing server-library file with no device copy) record a
history row with `note: "skipped (already present)"` and the route decision,
exactly like a save that wrote a file. Pinned by `test/guard-jobs.test.js`.

## Other observations (not D1-D4)

| Ref | Observation | Decision needed |
|-----|-------------|-----------------|
| O1 | Node: `CLAUDE.md` and the Dockerfile disagreed. See `documentation/runtime.md`. `package.json` now has `engines.node >=20`. | Decide when Node 20 support may end. |
| O3 | Overtaken: `package.json` has `engines`, and `.github/workflows/ci.yml` runs the suite on Node 20 and 22. | None. |
| O4 | `writeJsonAtomic()` fsyncs the file but not the parent directory after the rename (see `documentation/storage-map.md`). | Decide whether state writes must survive a power loss; that needs a code change. |

Resolved: O2 (the `README.md` test-file count) matched `test/` when it was resolved (50 files then; 146 at 3.2.22).
