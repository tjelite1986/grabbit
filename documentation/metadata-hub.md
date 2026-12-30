# Metadata Hub

The Metadata Hub is a separate, shared metadata service: one store of persons,
studios and productions, keyed by external ids, that several co-hosted apps read
from. Grabbit can read it for the Adflix library and for the identity shown on
creator profiles. It is optional, read-only and off by default.

## What it does

- **Identity.** A film, performer or studio you have confirmed against TPDB is
  tied to the hub record with the same external id, and from then on also
  carries the hub's own UUID (`metadataHubId` on a film, `metadataHub.id` on a
  performer or studio). Names never identify anything.
- **Profiles and filmography.** A performer or studio page is filled from the
  hub where the local detail has nothing: bio, info fields, aliases, sites and
  filmography rows. A film TPDB cannot describe borrows runtime and genres.
- **Person identity.** The hub's identity for a person (shown as *Mecloud
  ID*) appears read-only on the Adflix performer page, together with the other
  profiles and accounts the hub knows for that person. The hub's Profiles list
  shows it too, for profiles classified general or 18+; an unclassified
  profile is never looked up. General-audience lookups use a token of their
  own (`METADATA_HUB_TOKEN_GENERAL`) and are not made when it is unset.
- **Matching.** `POST /api/hub/adflix/metadata-hub/sync` links every confirmed
  record in one batched call and compares the remaining films with the hub's
  titles. A title match is a suggestion in the report only: it links nothing
  and changes nothing.
- **Fewer calls.** A hub record is cached for 6 hours and served as a stale
  fallback for 30 days. When the hub's own TPDB facts are less than a week old,
  the automatic TPDB refresh of that performer is skipped. A manual refresh
  still asks TPDB.

## What it never does

- It never writes to the hub.
- It never rewrites a local file. The library, your confirmed overrides, the
  cached TPDB details, covers, ratings, favourites, viewing state and the scan
  index are untouched. Hub data lives in two files of its own and is merged
  into an answer when the answer is built.
- It never overrules local data. Every field the local detail or your
  confirmed override carries wins; the hub only fills what is missing.
- It never crosses audiences. Every read names its audience (`adult` for
  Adflix), the audience is sent to the hub, checked again on the answer and is
  part of the cache key. A record whose audience the hub does not state is
  refused.
- It never hotlinks. A picture the hub names is only accepted from a short
  list of hosts and is served through the same gated image routes as before.

## Turning it on and off

| Step | How |
| --- | --- |
| Configure | `METADATA_HUB_URL=http://host:port` in the server environment |
| Read token | `METADATA_HUB_TOKEN=<token>` when the hub requires authenticated reads |
| General reads | `METADATA_HUB_TOKEN_GENERAL=<token>` for general-audience identity lookups; unset, none are made |
| Time limit | `METADATA_HUB_TIMEOUT_MS` (default 5000, at most 30000) |
| Turn on | `POST /api/hub/adflix/metadata-hub` with `{"enabled": true}`, or `METADATA_HUB_ENABLED=1` |
| Match the library | `POST /api/hub/adflix/metadata-hub/sync` |
| Look | `GET /api/hub/adflix/metadata-hub` (add `?ping=1` to ask the hub's health) |
| Turn off | `{"enabled": false}`, or `METADATA_HUB_ENABLED=0`, which wins over the stored flag |
| Reset | `POST /api/hub/adflix/metadata-hub/reset` drops the fetched records; `{"links": true}` drops the links too |

With the flag off no request is made and every Adflix answer is exactly what
it is without the integration. To remove every trace, turn it off and delete
`metadata-hub.json` and `metadata-hub-cache.json` from the data dir.

The management routes sit behind the same gate as the rest of Adflix: owner
sign-in, and no Adflix library means no routes.

## When the hub is away

A timeout, a refused connection, an error status or an unexpected answer all
mean "use the local metadata". The failure opens a one-minute circuit breaker,
so a dead hub costs one timeout rather than one per page view, and a cached
record keeps being served meanwhile. The status route reports the last error.

## Hub API this build expects

`GET /api/health`, `/api/persons/by-external/:source/:id`,
`/api/works/by-external/:source/:id`, `/api/studios/by-external/:source/:id`
(each with `?audience=`), `/api/resolve`, `/api/works/index`,
`/api/v1/identities/resolve` and `/api/v1/identities/:id`. Against an
older hub API without the audience field on works and studios, or without
`/api/resolve`, those reads fail closed and Grabbit serves local metadata.
