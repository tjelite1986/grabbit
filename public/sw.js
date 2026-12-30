// Minimal service worker: makes the app installable and keeps the static
// shell available offline. All API traffic goes straight to the network.
// v7: the icon set was replaced with the new Grabbit logo — bump so the old
// shell cache (and its stale icons) is dropped on activate. The icon URLs
// carry ?v=2 to match the manifest: Android bakes the icon into a generated
// APK at install time and only rebuilds it when the manifest itself changed,
// so an icon swapped behind an unchanged URL never reaches the home screen.
// v8: the hub became the start page (/) and Grabbit 1 moved to /classic/.
// v10: the native TikShortis pages (public/hub/tik/) joined the hub shell.
// v11: Grabbit 3.0.1 restyled the TikShortis player and the hub's menu.
// v12: Grabbit 3.0.2 (For You resume, sheets above the keyboard).
// v13: Grabbit 3.0 phase 2, the Social & Photos pages (public/hub/social/).
// v14: phase 2 final: comments, share, upload, notifications, settings, the full-screen viewer.
// v15: Grabbit 3.0.3 (wide feed, clickable @mentions, Mentioned in on profiles).
// v16: Grabbit 3.0.4, the Smart Duplicate Manager (public/hub/dupes/).
// v17: helpers and the clip player shared by the native modules (public/hub/shared/).
// v18: native Adshortis (public/hub/ads/) and the 18+ sidebar group.
// v19: the shared Lucide icons (public/hub/shared/icons.js) and the Adshortis feed.
// v20: Adshortis Explore, search and the player over a grid.
// v21: shared creator components (public/hub/shared/creators.js) for 3.1 P1.
// v22: Dashboard Action Center view model (public/hub/dashboard.js) for 3.1 P2.
// v23: Unified System page view model (public/hub/system.js) for 3.1 P3a.
// v24: push notifications land in the Hub (3.1 P3b), not the classic view.
// v25: advanced download sheet + remaining Classic functions (3.1 P3c).
// v26: share target, PWA shortcuts, privacy mode, music library (3.1 P3d).
// v30: Metadata & Tags Workbench view model (public/hub/metadata.js) for 3.1 P7.
// v31: Review Center view model (public/hub/review.js) for 3.1 P8.
// v32: Adflix studio/performer view model (public/hub/adflix.js) for 3.1 P9.
// v33: 3.1 integration R2 fixes (scoped creator rename, P6 skip note).
// v34: 3.1.1 version labels stamped from version.js (hub shell + lead).
// v35: 3.1.1 Universal Creator Experience profile component (U2-U6).
// v38: 3.1.3 Adflix home/watch player/queue.
// v41: 3.1.6 privacy screenshot studio.
// v43: 3.1.8 share-safe placeholders + feed limiting.
// v44: 3.1.9 privacy classification fix + Live Show mode.
// v45: 3.2.0 music player (Now Playing, sheets, queue, mix).
// v46: 3.2.1 music player hand-test fixes (cover drag, sheet, SVG icons).
// v47: 3.2.2 screenshot-icon restore (System card, clamped FAB, z-index).
// v48: 3.2.3 capture distinct covers, Now Playing layout, back handling.
// v49: 3.2.4 SW update reliability (update checks, version fallback).
// v50: 3.2.5 capture topmost layer (Now Playing/sheets/viewers), shield lift.
// v51: 3.2.6 Adflix performers (portrait cards, performer page, TPDB detail).
// v52: 3.2.7 Adflix performer fixes + video detail page.
// v53: 3.2.8 Adflix movie front covers + portrait movie cards.
// v54: 3.2.9 Adflix genre mosaics + TPDB tag mapping.
// v55: 3.2.10 Adflix library manager (files, scan, missing queue).
// v56: 3.2.11 Adflix library tablet cards, orphan/DVD grouping, queue order.
// v57: 3.2.12 Adflix library scale (select width, drawer to 1100px).
// v58: 3.2.13 startup: listen first, deferred dupe engines, boot phase log.
// v59: 3.2.14 Adflix auto-organize: a studio change moves the file.
// v60: 3.2.15 Adflix library scan off the request path (worker + snapshot).
// v42: 3.1.7 full-page capture black-top fix (phone drawer spacer).
// v61: 3.2.16 one menu breakpoint (1100px) for hub, feed player and TikShortis.
// v62: 3.2.17 Adshortis genre change in the native player (A1G).
// v63: 3.2.19 Review items: classify every match of a filter at once.
// v64: 3.2.20 music filed in Lidarr's layout, with a track number field.
// v65: 3.2.23 hub metadata lookup searches by itself and takes free text.
const CACHE = 'grabbit-v65';
const SHELL = [
  '/',
  '/share',
  '/classic/',
  '/hub/hub.js',
  '/hub/hub.css',
  '/hub/dashboard.js',
  '/hub/system.js',
  '/hub/metadata.js',
  '/hub/review.js',
  '/hub/adflix.js',
  '/hub/audio.js',
  '/hub/audio.css',
  '/hub/download.js',
  '/hub/entry.js',
  '/hub/privacy.js',
  '/hub/shared/links.js',
  '/hub/shared/icons.js',
  '/hub/shared/sheets.js',
  '/hub/shared/feed-player.js',
  '/hub/shared/feed-player.css',
  '/hub/shared/creators.js',
  '/hub/profile-links.js',
  '/hub/shared/creators.css',
  '/hub/tik/tik.js',
  '/hub/tik/tik.css',
  '/hub/social/social.js',
  '/hub/social/social.css',
  '/hub/dupes/dupes.js',
  '/hub/dupes/dupes.css',
  '/hub/ads/ads.js',
  '/hub/ads/ads.css',
  '/manifest.webmanifest',
  '/favicon-32.png?v=2',
  '/icon-192.png?v=2',
  '/icon-512.png?v=2',
  '/apple-touch-icon.png?v=2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // cache: 'reload' bypasses the browser's HTTP cache. Without it addAll is
      // happy to re-cache whatever stale copy the browser is still holding, so
      // bumping CACHE above would not actually pick up a changed shell or icon.
      .then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

// A waiting worker can be told to take over at once (the page sends this
// when it spots an update); install already skipWaiting()s, this covers a
// worker that somehow reached waiting anyway.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Job-finished notifications from the server. Skipped while a grabbit window
// is focused — the queue view already shows the result there.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data.json(); } catch { /* ignore malformed payloads */ }
  event.waitUntil(
    (async () => {
      const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (wins.some((w) => w.focused)) return;
      await self.registration.showNotification(d.title || 'grabbit', {
        body: d.body || '',
        icon: '/icon-192.png?v=2',
        badge: '/icon-192.png?v=2',
        tag: d.tag || undefined,
        data: { url: hubUrl(d.url) },
      });
    })()
  );
});

// A push payload may only deep-link inside this origin, and old payloads
// that still point at the classic queue land in the Hub queue instead.
function hubUrl(url) {
  const u = String(url || '');
  if (u.startsWith('/classic')) return '/#/queue';
  if (u.startsWith('/') && !u.startsWith('//')) return u;
  return '/#/queue';
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = hubUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (wins.length) {
        const win = wins[0];
        // Focus alone would leave the owner wherever the window already
        // was; navigate it to the notification's page first.
        if (win.navigate) {
          try { await win.navigate(url); } catch { /* focus below still helps */ }
        }
        return win.focus();
      }
      return clients.openWindow(url);
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Never touch API calls (incl. the SSE job stream), auth, or cross-origin.
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/login') return;

  // Network-first so the UI is always fresh; fall back to cache offline.
  // Shell code revalidates against the network (cache: 'no-cache'), never
  // a stale HTTP-cache copy: an old shell must not silently persist after
  // an install (3.2.4 - the tablet kept v3.2.2 while 3.2.3 was live).
  const shellCode = req.mode === 'navigate'
    || ['script', 'style', 'worker', 'manifest'].includes(req.destination);
  event.respondWith(
    fetch(req, shellCode ? { cache: 'no-cache' } : undefined)
      .then((res) => {
        // res.redirected guards the shell: an expired session 302s '/' to
        // /login, and caching that followed response would replace the offline
        // app shell with the login form. /share?... is unique per share —
        // caching it grows the cache without bound and is never needed.
        if (res.ok && res.type === 'basic' && !res.redirected && url.pathname !== '/share') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches
          .match(req)
          .then((hit) => hit || (req.mode === 'navigate' ? caches.match('/') : Response.error()))
      )
  );
});
