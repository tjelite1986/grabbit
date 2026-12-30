# Runtime

Which Node.js Grabbit runs on, and how it starts. The Node table was verified
against commit `73547d3`; the `package.json`, CI and start-up parts were
re-checked at 3.2.22.

## The truth

| Source | Says |
|--------|------|
| Production container (owner-reported, `RELEASE_SHA` 73547d3) | `node -v` prints **v22.23.5**. Verified by the owner on the running container. |
| `Dockerfile` | `FROM node:22-slim`. Its comment says yt-dlp needs Node 22+ as its JS runtime for YouTube challenges, and `/etc/yt-dlp.conf` sets `--js-runtimes node`. |
| `README.md`, `documentation/installation.md` | Node.js 22 or newer. |
| `package.json` | `engines.node` is `>=20`. |
| CI | `.github/workflows/ci.yml` runs `npm test` on Node 20 and Node 22, and `npm audit` on Node 22. |
| `CLAUDE.md` ("Target platform") | States that the image runs Node 22 and that code must build and run on linux/arm64 with Node 20 until the owner decides otherwise. |
| Development sandbox | May run Node 20 (for example v20.20.2). A tooling sandbox, not the deployed runtime. |

Both facts hold:

1. **The deployed runtime is Node 22** (image and running production
   container, linux/arm64 on a Raspberry Pi and x86 Linux behind a reverse
   proxy).
2. **Code must build and run on linux/arm64 with Node 20 until the owner
   decides otherwise.** This keeps the `CLAUDE.md` rule in force. Do not use APIs newer
   than Node 20 without checking both versions.

Practical consequences:

- Tests may run in a Node 20 sandbox. A green run there says nothing about
  Node 22, and a green run on Node 22 says nothing about Node 20.
- Any new native dependency must ship linux/arm64 builds (`better-sqlite3`
  and optional `onnxruntime-node` are the existing ones).

## Start-up order

Since 3.2.13 the server listens before it does slow work, so a large library
does not delay the first page.

1. Module load is still synchronous. It logs `[boot]` marks as it goes:
   `items-db`, `dupes-setup` and `routes-ready`.
2. `app.listen` follows. Its callback marks `listening` and starts the
   deferred jobs.
3. Deferred jobs run after the port is open: `thumbs-upgrade` at once,
   `dupe-scan` after 5 seconds and `dupe-analysis` after 8 seconds. The two
   duplicate jobs exist only when those engines are set up.
4. Each deferred job logs its start, result and duration. An error is caught
   and recorded as state `error`; it does not stop the server.
5. `GET /api/config` returns the snapshot under `boot` (`startedAt`,
   `listening`, `phases`, `deferred`). `/api/health` reports `ok`, `uptimeSec`
   and `startedAt` and carries no phase data.

The code is in `boot-status.js`, pinned by `test/startup-3213.test.js`. The
Adflix film scan is separate: it runs in a worker thread
(`adflix-library-worker.js`) and serves the last list meanwhile.

## External tools

Provided by the image (see `Dockerfile`):

- yt-dlp, installed as `yt-dlp[default]` **unpinned**: the version is whatever
  pip resolves at build time, and the pip layer is cached. Reproduce a site
  failure with a current yt-dlp before changing extractor code.
- gallery-dl, curl_cffi and mutagen, pinned in the `Dockerfile`.
- ffmpeg and ffprobe, and Python 3.

Outside Docker (`documentation/installation.md`) the tools are installed by
hand and some may be left out. Override binaries with `YTDLP_BIN`,
`FFMPEG_BIN`, `FFPROBE_BIN`, `PYTHON_BIN`. See `documentation/configuration.md`.

## Decisions

Open owner decisions, including the Node follow-up (O1), are in
`documentation/open-decisions.md`.
