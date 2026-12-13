# Open decisions (D1, D3, D4; D2 closed)

Four pre-existing discrepancies found by the structure audit and re-checked
against the application code of commit `73547d3`. They are
**owner decisions, not fixes**: nothing here was changed. Line numbers drift,
so search by symbol.

| Ref | Area | Short question |
|-----|------|----------------|
| D1 | Registry recovery | Refuse to write a rebuilt registry over a damaged one? |
| D2 | Extractor fetches | Closed: every extractor uses `safeFetch()` |
| D3 | `route=smart` | Exclude the internal principal, or amend the spec? |
| D4 | Routing log | Record a history row for save-only early returns? |

## D1. Registry rebuilt from capped history after corruption

- `readJsonState()` (`server.js:647`) returns the same `fallback` for any read
  error (missing or unreadable, `server.js:649-653`) and for an unparseable
  file with no usable snapshot. It tries only the
  newest nonempty snapshot (`newestSnapshot()`, `server.js:627`); if that one
  does not parse it does not try an older day.
- `readDownloaded()` (`server.js:809`) treats that result as "nothing on disk",
  seeds the registry from `readHistory()` (history writes keep at most
  `HISTORY_MAX` = 200 rows, `server.js:513`, `:765-770`; the read itself does
  not cap) and writes it with `writeJsonAtomic()` (`server.js:606`).
- The quarantine rename in `readJsonState()` is best effort (empty `catch`,
  `server.js:~662`). If it fails, the damaged original is still in place and
  the seeded write replaces it. That is contrary to the `CLAUDE.md` rule "Never
  write a degraded reconstruction back over the original."
- Effect: a corrupt registry with no usable snapshot becomes a floor built
  from whatever `history.json` holds (normally at most 200 rows, because
  writes cap it; fewer entries when history rows lack a URL);
  older downloads look new and may re-download.
- Decision for the owner: distinguish "missing" from "unrecoverable" in
  `readJsonState()` and make `readDownloaded()` refuse to write (and fail
  loudly) in the unrecoverable case?

## D2. Extractors use plain `fetch`, not `safeFetch` — closed

Closed by migrating all eight extractors to `safeFetch()`, giving xfree's
curl_cffi fetch the same manual per-hop redirect check, and running
`assertPublicUrl()` on `enrichJob`'s pageUrl. A guard test pins the empty
plain-fetch list, so a new extractor cannot reintroduce it unreviewed.

## D3. `route=smart` admits the internal principal

- The opt-in check is `who.audience !== 'admin'` (`server.js:8615`).
  `gda.INTERNAL` has `audience: 'admin'` (`gda.js:418`) and `principalOf()`
  returns it for a valid internal header (`server.js:1421-1423`).
- So a co-hosted caller presenting `X-Grabbit-Token` can request smart routing
  on `/api/jobs/start`. The spec says "owner web UI jobs" only. The
  synchronous `/api/download*` endpoints are unaffected.
- Decision for the owner: also require `who.kind !== 'internal'`, or amend the
  spec to allow internal callers?

## D4. Smart Routing decision without a history row

- `smartRoute()` logs the decision to `routing.jsonl` before dispatch
  (`logRoutingDecision()` call at `server.js:~7882`, invoked from `server.js:~7935`).
- Save-only early returns in the job path skip `recordJobHistory()`
  (`server.js:7731`): an already imported or queued Shorts item
  (`server.js:8014-8023`, returning before the Shorts history call at
  `server.js:8041`) and an existing server-library file with no device copy
  (`server.js:8073-8074`; the device case at `:8076-8077` does record
  history). The log then shows a decision the history does not.
- Decision for the owner: treat as a separate fix job, and if so decide
  whether the history row should say "skipped (already present)".

## Other observations (not D1-D4)

| Ref | Observation | Decision needed |
|-----|-------------|-----------------|
| O1 | Node: `CLAUDE.md` and the Dockerfile disagreed. See `documentation/runtime.md`. | Decide when Node 20 support may end, and whether to add `engines`. |
| O3 | `package.json` has no `engines`; no CI workflow is tracked in this checkout. | Decide whether to pin. |
| O4 | `writeJsonAtomic()` fsyncs the file but not the parent directory after the rename (see `documentation/storage-map.md`). | Decide whether state writes must survive a power loss; that needs a code change. |

Resolved: O2 (the `README.md` test-file count) now matches `test/` (50 files).
