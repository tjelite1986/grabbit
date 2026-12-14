# node >= 22: also serves as yt-dlp's JS runtime for YouTube's JS challenges
# (extraction without one is deprecated and flaky; yt-dlp requires node 22+).
FROM node:22-slim

# yt-dlp (generic video fallback) needs python3 + ffmpeg for merging; the
# [default] extra bundles yt-dlp-ejs (YouTube JS challenge solver scripts);
# gallery-dl powers image-gallery extractors (e.g. imagefap); mutagen is
# yt-dlp's tag writer for embedding cover art into opus/ogg audio.
# yt-dlp is deliberately unpinned: sites change under it, and a weekly job
# rebuilds this image without cache when PyPI has a newer release. A pin would
# make that job rebuild every week and never upgrade. The rest is pinned to the
# versions verified in production; bump those deliberately, one at a time.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip ffmpeg ca-certificates \
  && pip3 install --no-cache-dir --break-system-packages \
      "yt-dlp[default]" "curl_cffi==0.17.1" "gallery-dl==1.32.22" "mutagen==1.48.1" \
  && rm -rf /var/lib/apt/lists/*

# Only deno is enabled as a JS runtime by default; point yt-dlp at node for
# every invocation (system-wide config).
RUN printf -- "--js-runtimes node\n" > /etc/yt-dlp.conf

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
# The image's own paths for the two volumes. server.js defaults both to a
# repo-relative directory so a plain `npm start` works for a normal user; these
# are what make the container use /data and /downloads instead.
ENV DATA_DIR=/data
ENV DOWNLOAD_DIR=/downloads

# Install exactly what package-lock.json pins, so every build of a commit gets
# the same dependency tree (npm ci fails if the lockfile and package.json disagree).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /data /downloads

# Release identity, set late so it never busts the npm ci layer. Also written to
# a file, which wins over the env var, so a compose env override cannot change it.
ARG RELEASE_SHA=unknown
ENV RELEASE_SHA=$RELEASE_SHA
RUN echo "$RELEASE_SHA" > /app/RELEASE_SHA
EXPOSE 3000
CMD ["node", "server.js"]
