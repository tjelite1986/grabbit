'use strict';
// Grabbit 2.0 hub: a second front end over the same API as the classic
// interface at /. Every number on screen comes from the server; a feature that
// is not built yet says so instead of showing a placeholder value.
(() => {
  // --- Small helpers -------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);

  // Builds DOM without innerHTML, so site-supplied text never becomes markup.
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') throw new Error('no html');
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICONS = {
    home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
    download: 'M12 3v12m0 0-5-5m5 5 5-5M4 19h16',
    queue: 'M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4',
    media: 'M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4',
    video: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4',
    audio: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
    profiles: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M17 11a3 3 0 1 0 0-6M22 21v-1a5 5 0 0 0-4-4.9',
    dupes: 'M8 8h12v12H8zM4 16V4h12',
    convert: 'M4 4h16v16H4zM4 9h16M4 15h16M9 4v16M15 4v16',
    tags: 'M3 12V3h9l9 9-9 9zM7.5 7.5h.01',
    share: 'M14 5l7 7-7 7M21 12H9a6 6 0 0 0-6 6v1',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1-2 3.4-.2-.1a1.7 1.7 0 0 0-1.9.2 7 7 0 0 1-1.6.9 1.7 1.7 0 0 0-1.1 1.5V23H9v-.2a1.7 1.7 0 0 0-1.1-1.5 7 7 0 0 1-1.6-.9 1.7 1.7 0 0 0-1.9-.2l-.2.1-2-3.4.1-.1a1.7 1.7 0 0 0 .3-1.8 7 7 0 0 1 0-1.8 1.7 1.7 0 0 0-.3-1.8l-.1-.1 2-3.4.2.1a1.7 1.7 0 0 0 1.9-.2 7 7 0 0 1 1.6-.9A1.7 1.7 0 0 0 9 1.2V1h4v.2a1.7 1.7 0 0 0 1.1 1.5 7 7 0 0 1 1.6.9 1.7 1.7 0 0 0 1.9.2l.2-.1 2 3.4-.1.1a1.7 1.7 0 0 0-.3 1.8 7 7 0 0 1 0 1.8z',
    link: 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1',
    pulse: 'M3 12h4l3-8 4 16 3-8h4',
    inbox: 'M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6H4z',
    review: 'M9 11l3 3 8-8M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11',
    sites: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
    play: 'M8 5v14l11-7z',
    pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
    close: 'M6 6l12 12M18 6 6 18',
    up: 'M5 15l7-7 7 7',
    down: 'M5 9l7 7 7-7',
    sound: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
    muted: 'M4 9h4l5-4v14l-5-4H4zM16.5 9.5l5 5M21.5 9.5l-5 5',
    prev: 'M15 5l-7 7 7 7',
    next: 'M9 5l7 7-7 7',
    info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5h.01',
    zoomin: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8 11h6M11 8v6',
    zoomout: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8 11h6',
    fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
    menu: 'M4 6h16M4 12h16M4 18h16',
    social: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    shield: 'M12 22s8-3.6 8-10V5.4L12 2 4 5.4V12c0 6.4 8 10 8 10z',
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', ICONS[name] || ICONS.media);
    svg.append(p);
    return svg;
  }

  // The release series the server stamped into this shell (version.js via
  // server.js sendShell); plain 'Grabbit' if the meta is absent, never a
  // stale hard-coded series.
  const seriesLabel = () => {
    const m = document.querySelector('meta[name="grabbit-version"]');
    const v = m && /^(\d+)\.(\d+)\.\d+$/.exec(m.getAttribute('content') || '');
    return v ? `Grabbit ${v[1]}.${v[2]}` : 'Grabbit';
  };
  const nf = new Intl.NumberFormat('en-US');
  const num = (n) => nf.format(Number(n) || 0);
  function ago(t) {
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }
  function bytes(n) {
    if (!Number.isFinite(n)) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(i >= 3 ? 1 : 0)} ${u[i]}`;
  }
  // Site thumbnails go through Grabbit's proxy: their CDNs refuse a foreign Referer.
  // A picture Grabbit took itself (a video frame) is already a local /api/thumb?id= path.
  // v=2: the thumbnail cache generation of the provenance index (H34), so a
  // picture the browser cached under the old 7-day rule is never asked for.
  // Legacy `local-` frames are never served any more and draw the placeholder.
  const thumbSrc = (u) => {
    const s = String(u || '');
    if (/^https?:\/\//i.test(s)) return adultParam('/api/thumb?url=' + encodeURIComponent(s) + '&v=2');
    if (/^\/api\/thumb\?id=f-[0-9a-f]{40}$/.test(s)) return adultParam(`${s}&v=2`);
    // A library item's picture made from its own file on first view.
    if (/^\/api\/library\/thumb\?key=[^&#]+$/.test(s)) return adultParam(s);
    // A profile file's own poster or picture, from its library folder.
    if (/^\/api\/hub\/media\/d-[A-Za-z0-9_-]+\/file\?v=(poster|original)&gen=2$/.test(s)) return adultParam(s);
    return null;
  };
  // H4: the Media page's 18+ and Unclassified views are the hub's 18+ view, the
  // only place that asks the server for entries not classified general. The
  // view is opened on purpose each visit; its list is dropped on leaving it.
  const ADULT_AUDS = ['adult', 'unknown'];
  // The Library's 18+ scope, opened on purpose each visit, is an 18+ view too.
  // The queue's 18+ view, opened on purpose each visit, is one too: it is
  // closed again as soon as the Queue page is left.
  let queueAdult = false;
  // A profile page's 18+ view: the id of the profile it was opened on, 0 when
  // closed. Opened on purpose each visit, closed on leaving that profile.
  let profileAdult = 0;
  // The Metadata page's 18+ view (3.1 P7), opened by a confirmed audience
  // pick, closed on leaving the page, like the queue's.
  let metadataAdult = false;
  const onProfileAdult = (r) => profileAdult > 0 && r.id === 'profiles' && Number(r.params.get('id')) === profileAdult;
  const inAdultView = () => {
    const r = route();
    if (r.id === 'queue') return queueAdult;
    if (r.id === 'metadata') return metadataAdult;
    if (r.id === 'profiles') return onProfileAdult(r);
    if (r.id === 'library') return r.params.get('scope') === 'adult' && libUi.adultOk;
    return r.id === 'media' && ADULT_AUDS.includes(r.params.get('aud') || '');
  };
  const adultParam = (url) => (inAdultView() ? `${url}${url.includes('?') ? '&' : '?'}audience=adult` : url);
  // A profile's files come from its library folders (/api/hub/profiles/:id/media),
  // not from the history log, which keeps only the newest downloads.
  const mediaSource = () => {
    const r = route();
    const pid = r.id === 'media' ? Number(r.params.get('profile')) || 0 : 0;
    if (pid) {
      const pm = state.profileMedia;
      return pm && pm.pid === pid && pm.adult === inAdultView() ? pm.items : null;
    }
    return inAdultView() ? state.mediaAdult : state.media;
  };
  let profileMediaLoading = null;
  // Loads one profile's files for the view on screen (general, or the Media
  // page's 18+ view); a page that needs them draws again once they are here.
  function loadProfileMedia(pid) {
    const adult = inAdultView();
    const key = `${pid}|${adult}`;
    if (profileMediaLoading && profileMediaLoading.key === key) return profileMediaLoading.job;
    const gen = audienceGen;
    const job = api(adultParam(`/api/hub/profiles/${encodeURIComponent(pid)}/media`))
      .then((d) => {
        if (gen !== audienceGen) return;
        state.profileMedia = { pid, adult, items: d.items || [], hidden: d.hidden || 0, files: d.files || 0, capped: Boolean(d.capped), verifiedApps: d.verifiedApps || [] };
      })
      .catch((e) => {
        if (gen === audienceGen) state.profileMedia = { pid, adult, items: [], hidden: 0, files: 0, error: e.message };
      })
      .finally(() => { if (profileMediaLoading && profileMediaLoading.key === key) profileMediaLoading = null; });
    profileMediaLoading = { key, job };
    return job;
  }
  // Signed CDN links expire; a picture that can no longer be fetched gives way
  // to the empty placeholder instead of a broken-image icon.
  const dropBrokenImg = (e) => {
    const img = e.currentTarget;
    const parent = img.parentNode;
    img.remove();
    if (parent && parent.classList && (parent.classList.contains('tile') || parent.classList.contains('lib-thumb'))) parent.classList.add('no-thumb');
  };
  function hostOf(u) {
    try { return new URL(u).hostname.replace(/^(www|m|music)\./, '').replace(/\.com$/, ''); } catch { return ''; }
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  async function api(path, opts) {
    const r = await fetch(path, { credentials: 'same-origin', ...opts });
    if (r.status === 401) { location.href = '/login'; throw new Error('Signed out'); }
    let d;
    try { d = await r.json(); } catch { throw new Error(`HTTP ${r.status}`); }
    // The status and the server's error code ride along for callers that
    // must tell one refusal from another.
    if (!r.ok || d.ok === false) throw Object.assign(new Error(d.error || `HTTP ${r.status}`), { status: r.status, code: (d && d.code) || null });
    return d;
  }
  const post = (path) => api(path, { method: 'POST' });

  // --- State ---------------------------------------------------------------
  const state = {
    summary: null,
    health: null,
    config: null,
    history: null,
    media: null,
    profileMedia: null,
    mediaMisses: null,
    mediaAdult: null,
    mediaAdultMisses: null,
    jobs: new Map(),
    review: null,
    inbox: null,
    ads: null,
    adsError: null,
    playlists: null,
    watchIntervalMinutes: null,
    // P2 Dashboard Action Center counters (general view; see load below).
    counters: null,
  };
  const ACTIVE = new Set(['queued', 'running', 'scheduled']);
  const activeJobs = () => [...state.jobs.values()].filter((j) => ACTIVE.has(j.status)).sort((a, b) => a.createdAt - b.createdAt);
  const allJobs = () => [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);

  // Codex phase-0 B6: bumped on every classification change. A list that was
  // asked for under an older generation is dropped when it arrives, so a slow
  // answer from before the change never puts old tiles back.
  let audienceGen = 0;
  async function load(what) {
    const gen = audienceGen;
    // Each task fetches, then hands back what to store; it is stored only if no
    // classification changed in between.
    const tasks = {
      summary: () => api('/api/hub/summary').then((d) => () => { state.summary = d; }),
      health: () => api('/api/health').then((d) => () => { state.health = d; }),
      config: () => api('/api/config').then((d) => () => { state.config = d; }),
      history: () => api('/api/history').then((d) => () => { state.history = d.items || []; }),
      media: () => api('/api/hub/media').then((d) => () => { state.media = d.items || []; state.mediaMisses = d.misses || []; }),
      mediaAdult: () => (inAdultView()
        ? api(adultParam('/api/hub/media')).then((d) => () => { state.mediaAdult = d.items || []; state.mediaAdultMisses = d.misses || []; })
        : Promise.resolve(null)),
      review: () => api('/api/hub/review').then((d) => () => { state.review = d; }),
      inbox: () => api('/api/hub/inbox?limit=1').then((d) => () => { state.inbox = d; }),
      jobs: () => {
        const adult = queueAdult;
        return api(adultParam('/api/jobs')).then((d) => () => {
          // An answer for the view that was just closed or opened is dropped.
          if (adult === queueAdult) state.jobs = new Map((d.jobs || []).map((j) => [j.id, j]));
        });
      },
      playlists: () => api('/api/playlists').then((d) => () => { setPlaylists(d, true); }),
      // P2: the Action Center counters, in the general view like the
      // dashboard summary and media (no audience parameter, so no 18+
      // count is ever asked for here). Loaded at boot, on the existing
      // 60 s refresh and after a classification change - never per render
      // or on a polling loop of its own: the endpoint loads every open
      // duplicate group. A failure is an honest unavailable state.
      counters: () => api('/api/hub/nav-counters')
        .then((d) => () => { state.counters = d; })
        .catch(() => () => { state.counters = { error: true }; }),
    };
    await Promise.all(what.map((k) => tasks[k]()
      .then((apply) => { if (apply && gen === audienceGen) apply(); })
      .catch((e) => { console.warn(`hub: ${k} failed`, e); })));
  }
  // Codex phase-0 B6: every hub picture and media file on the page lets go of
  // its address at once, before anything is fetched again. Pages are drawn
  // again from fresh lists; until those arrive they show "Loading".
  const HUB_MEDIA_RE = /\/api\/(thumb\?|hub\/media\/)/;
  function dropHubPictures() {
    for (const el of document.querySelectorAll('img[src], video[src], source[src]')) {
      if (!HUB_MEDIA_RE.test(el.getAttribute('src') || '')) continue;
      if (el.tagName === 'VIDEO') el.pause();
      el.removeAttribute('src');
      if (el.tagName === 'VIDEO') el.load();
    }
    for (const el of document.querySelectorAll('[data-media-bg="1"], [style*="/api/thumb"]')) {
      if (HUB_MEDIA_RE.test(el.style.backgroundImage || '')) el.style.backgroundImage = '';
    }
  }

  // --- Download to this device (P3c) ---------------------------------------
  // A device-bound job's finished file auto-downloads in the tab that
  // started it, exactly as Classic does: the delivery key the start
  // response handed out is kept in session storage, delivered job ids in
  // local storage (the same keys Classic uses, so the two interfaces never
  // deliver the same job twice). A reduced (18+ or unclassified) job is
  // only ever delivered to the tab holding its key.
  const DELIVERED_KEY = 'grabbit.delivered.v1';
  const DELIVER_KEYS = 'grabbit.deliverKeys.v1';
  const deliveredJobs = new Set((() => {
    try { return JSON.parse(localStorage.getItem(DELIVERED_KEY)) || []; } catch { return []; }
  })());
  const deliverKeys = new Map((() => {
    try { return Object.entries(JSON.parse(sessionStorage.getItem(DELIVER_KEYS)) || {}); } catch { return []; }
  })());
  function rememberDeliverKey(d) {
    if (!d || !d.jobId || typeof d.deliverKey !== 'string') return;
    deliverKeys.set(d.jobId, d.deliverKey);
    while (deliverKeys.size > 100) deliverKeys.delete(deliverKeys.keys().next().value);
    try { sessionStorage.setItem(DELIVER_KEYS, JSON.stringify(Object.fromEntries(deliverKeys))); } catch { /* session-only then */ }
  }
  function maybeDeliverJob(j) {
    if (!j || j.status !== 'done' || !j.device || !j.deliverable || deliveredJobs.has(j.id)) return;
    const key = deliverKeys.get(j.id);
    if (!key && j.audienceHidden) return;
    deliveredJobs.add(j.id);
    try { localStorage.setItem(DELIVERED_KEY, JSON.stringify([...deliveredJobs].slice(-200))); } catch { /* this tab still delivers */ }
    const a = h('a', { href: `/api/jobs/${encodeURIComponent(j.id)}/file${key ? `?key=${encodeURIComponent(key)}` : ''}`, download: '' });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // --- Live job stream -----------------------------------------------------
  let stream = null;
  let renderQueued = false;
  // Pages that draw history tiles, library rows or job rows; module pages are
  // left alone.
  const AUDIENCE_PAGES = ['', 'queue', 'media', 'profiles', 'library'];
  function connectStream() {
    if (stream) return;
    const es = new EventSource(adultParam('/api/jobs/stream'));
    stream = es;
    es.onmessage = (ev) => {
      // A stream replaced by a switch of the queue's audience says nothing more.
      if (stream !== es) return;
      let d;
      try { d = JSON.parse(ev.data); } catch { return; }
      // H99: a classification changed. What the hub shows is loaded again and
      // redrawn, so a tile or row drawn under the old audience is replaced,
      // its old picture address with it.
      if (d.type === 'audience') {
        audienceGen++;
        dropHubPictures();
        state.summary = null;
        state.history = null;
        state.media = null;
        state.mediaMisses = null;
        state.mediaAdult = null;
        state.mediaAdultMisses = null;
        state.profileMedia = null;
        const onPage = () => AUDIENCE_PAGES.includes(route().id);
        if (onPage()) render(false);
        load(['summary', 'history', 'media', 'counters']).then(() => { if (onPage()) render(false); updateNav(); });
        return;
      }
      if (d.type !== 'job' || !d.job) return;
      const prev = state.jobs.get(d.job.id);
      state.jobs.set(d.job.id, d.job);
      maybeDeliverJob(d.job);
      // A finished download changes the counts and the recent list.
      if (d.job.status === 'done' && prev && prev.status !== 'done') load(['summary', 'history', 'media', 'mediaAdult']).then(scheduleRender);
      scheduleRender();
    };
    // A closed stream (container restart) never reopens by itself.
    es.onerror = () => {
      if (stream !== es || es.readyState !== EventSource.CLOSED) return;
      stream = null;
      setTimeout(connectStream, 5000);
    };
  }
  // Opens (pid) or closes (0) a profile page's 18+ view. Pictures drawn under
  // the other view let go of their address and the profile's files are
  // fetched again for the new view; the caller draws the page again.
  function setProfileAdult(pid) {
    if (profileAdult === pid) return;
    profileAdult = pid;
    dropHubPictures();
    state.profileMedia = null;
  }
  // Opens or closes the Metadata page's 18+ view. Pictures drawn under the
  // other view let go of their address; the caller refetches the queue.
  function setMetadataAdult(on) {
    if (metadataAdult === on) return;
    metadataAdult = on;
    dropHubPictures();
  }
  // Opens or closes the queue's 18+ view. Every job row and picture drawn
  // under the other view lets go of its address, the list is fetched again,
  // and the live stream is reopened for the new view.
  function setQueueAdult(on) {
    if (queueAdult === on) return;
    queueAdult = on;
    // The full (18+ included) history list belongs to this view only.
    if (!on) historyAdult = null;
    dropHubPictures();
    state.jobs = new Map();
    if (stream) {
      stream.close();
      stream = null;
      connectStream();
    }
    load(['jobs']).then(() => { if (route().id === 'queue') render(false); });
  }
  // Job events arrive many times a second during a download; repaint once per frame.
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      updateNav();
      const r = route();
      if (r.live) render(false);
    });
  }

  // --- Navigation ----------------------------------------------------------
  // P2: the Dashboard Action Center view model (public/hub/dashboard.js,
  // loaded before this file): counter cards, stat strip, health line and
  // the sidebar grouping. Pure shaping; all loading stays here.
  const DASH = window.GrabbitDashboard;
  // P3a: the Unified System page view model (public/hub/system.js, loaded
  // before this file): tabs, old-page aliases, source decisions,
  // destinations, storage groups and tools. Pure shaping; loading here.
  const SYS = window.GrabbitSystem;
  // P7 Metadata & Tags Workbench view model (public/hub/metadata.js).
  const META = window.GrabbitMetadata;
  // P3c: advanced download sheet + remaining Classic functions view model
  // (public/hub/download.js, loaded before this file): sheet fields and
  // parameters, history rows, playlist rows, site-search rows, the full
  // Classic health groups and the supported-sites list. Pure shaping.
  const DL = window.GrabbitDownload;
  // P3d: share/paste/tab entry, privacy settings and the music library
  // model (public/hub/entry.js, loaded before this file). Pure shaping.
  const ENTRY = window.GrabbitEntry;
  // P9 Adflix studio/performer view model (public/hub/adflix.js, loaded
  // before this file): aggregation of the loaded film list only. Pure
  // shaping; loading and the player stay here.
  const FLIX = window.GrabbitAdflix;
  // 3.1.4 music + audiobook/Stories players (public/hub/audio.js):
  // persistent bottom bar outside #view, section pages delegate there.
  const AUDIO = window.GrabbitAudio;
  // Grouped Library / Manage / System (dashboard.js navSection). Every page
  // keeps its route id, label and href; the System group is the one System
  // page since P3a (Settings/Distribution/Conversion alias to its tabs).
  const PAGES = [
    { id: '', label: 'Dashboard', icon: 'home', live: true, view: viewDashboard },
    { id: 'download', label: 'Download', icon: 'download', view: viewDownload },
    { id: 'queue', label: 'Queue & jobs', icon: 'queue', badge: () => activeJobs().length, live: true, view: viewQueue },
    { id: 'media', label: 'Media', icon: 'media', view: viewMedia },
    { id: 'library', label: 'Library', icon: 'tags', ownData: true, view: viewLibrary },
    // P3d: Classic's music log (main/kids libraries, retag, rescan).
    { id: 'music', label: 'Music', icon: 'audio', ownData: true, view: viewMusic },
    { id: 'books', label: 'Audiobooks & Stories', icon: 'audio', ownData: true, view: viewBooks },
    // Native (Grabbit 3.0, public/hub/tik/) or framed (2.2), from TIKSHORTIS_MODE.
    { id: 'tikshortis', label: 'TikShortis', icon: 'play', ownData: true, show: () => !!tikEmbed() || tikIsNative(), view: viewTikshortisPage, subnav: () => (tikIsNative() ? tikNative.subnav(route()) : null) },
    // Grabbit 3.0 phase 2 (public/hub/social/), from EGRAM_MODE. General only.
    { id: 'social', label: 'Social & Photos', icon: 'social', ownData: true, show: () => socialOn(), view: viewSocialPage, subnav: () => (socialOn() ? socialNative.subnav(route()) : null) },
    // The 18+ group (UX 2, owner Q9): Adshortis and Adflix, below the general
    // modules under their own heading (buildNav).
    // Grabbit 3.0 (H28, H39, H53): from the effective ADSHORTIS_MODE. The entry
    // shows in native, or when the server mounts the old folder page. In embed
    // the standalone app gets its own plain link next to it (buildNav). A
    // #/adshortis bookmark without a page draws "not available here".
    { id: 'adshortis', label: 'Adshortis 18+', icon: 'video', group: '18', ownData: true, show: () => adsFolderPage() || adsMode() === 'native', view: viewAdshortisPage, subnav: () => (adsIsNative() ? adsNative.subnav(route()) : null) },
    // Listed only when the server has the 18+ film library mounted.
    { id: 'adflix', label: 'Adflix 18+', icon: 'media', group: '18', ownData: true, show: () => !!(state.config && state.config.adflixLibrary), view: viewAdflix },
    { id: 'profiles', label: 'Profiles', icon: 'profiles', view: viewProfiles },
    { id: 'review', label: 'Review', icon: 'review', badge: () => DASH.counterBadge(state.counters, 'review') ?? (state.review ? state.review.creators.unclassified : 0), view: viewReview },
    { id: 'inbox', label: 'Inbox', icon: 'inbox', badge: () => (state.inbox && state.inbox.counts ? state.inbox.counts.held || 0 : 0), view: viewInbox },
    // Grabbit 3.0.4: the Smart Duplicate Manager (public/hub/dupes/); the
    // 3.0.3 page stays as the fallback if the module did not load.
    { id: 'duplicates', label: 'Duplicates', icon: 'dupes', ownData: true, badge: () => DASH.counterBadge(state.counters, 'duplicates') ?? 0, view: viewDuplicatesPage, subnav: () => (dupesNative ? dupesNative.subnav(route()) : null) },
    { id: 'metadata', label: 'Metadata & tags', icon: 'tags', ownData: true, view: viewMetadata },
    // The new-sources counter points at System (its decision page), so its
    // badge lives here. The old Settings/Distribution/Conversion addresses
    // alias to System tabs in route() below.
    { id: 'system', label: 'System', icon: 'settings', badge: () => DASH.counterBadge(state.counters, 'new-sources') ?? 0, view: viewSystem },
  ];
  // #/<page>[/<sub>/<sub>][?query]. A module page (TikShortis native) and
  // the System page (its tab) use the sub path; the other pages ignore it.
  // The old #/settings, #/distribution and #/conversion addresses alias to
  // the System tab that holds their content, so bookmarks keep working.
  const decodeSeg = (x) => { try { return decodeURIComponent(x); } catch { return ''; } };
  function route() {
    const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
    const [id, ...sub] = path.split('/');
    const params = new URLSearchParams(query || '');
    const sys = SYS.resolve(id, sub.filter(Boolean).map(decodeSeg), params.get('tab'));
    if (sys) {
      const page = PAGES.find((p) => p.id === 'system');
      return { ...page, sub: [sys.tab], params, systemTab: sys.tab, alias: sys.alias };
    }
    const page = PAGES.find((p) => p.id === id) || PAGES[0];
    return { ...page, sub: page.id === id ? sub.filter(Boolean).map(decodeSeg) : [], params };
  }
  function buildNav() {
    const nav = $('#nav');
    nav.replaceChildren(
      ...PAGES.map((p, i) => [
        // A section heading (Library / Manage / System), before its first
        // entry (hidden in updateNav when nothing in it is listed).
        DASH.navSection(p.id) && DASH.navSection(p.id) !== DASH.navSection(PAGES[i - 1] && PAGES[i - 1].id)
          ? h('div', { class: 'nav-section', 'data-section': DASH.navSection(p.id), role: 'presentation' }, DASH.navSection(p.id)) : null,
        // A group's heading, before its first entry (hidden in updateNav when
        // nothing in the group is listed).
        p.group && (!i || PAGES[i - 1].group !== p.group) ? h('div', { class: 'nav-group', 'data-group': p.group, role: 'presentation' }, `${p.group}+`) : null,
        h('a', { href: `#/${p.id}`, 'data-page': p.id, 'data-group': p.group || null, 'data-section': DASH.navSection(p.id), hidden: p.show ? !p.show() : null }, icon(p.icon), h('span', null, p.label),
          p.badge ? h('span', { class: 'badge', hidden: true }) : null,
          p.planned ? h('span', { class: 'tag' }, 'planned') : null),
        // A module's own sections, listed under it while it is open.
        p.subnav ? h('div', { class: 'nav-sub', 'data-sub': p.id, hidden: true }) : null,
        // H53: in embed, a plain link to the standalone Adshortis (updateNav).
        p.id === 'adshortis' ? h('a', { 'data-ads-link': '1', 'data-group': p.group, 'data-section': DASH.navSection(p.id), href: '#', target: '_blank', rel: 'noopener noreferrer', hidden: true }, icon('video'), h('span', null, 'Adshortis 18+ ↗')) : null,
      ]).flat().filter(Boolean)
    );
  }
  function updateNav() {
    const cur = route().id;
    // Page links only: a module's sub links (.nav-sub) are painted below.
    for (const a of document.querySelectorAll('#nav > a[data-page]')) {
      const p = PAGES.find((x) => x.id === a.dataset.page);
      if (p.show) a.hidden = !p.show();
      if (p.id === cur) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      const b = a.querySelector('.badge');
      if (b) {
        const n = p.badge();
        b.textContent = n;
        b.hidden = !n;
      }
    }
    const adsLink = document.querySelector('#nav > a[data-ads-link]');
    if (adsLink) {
      const url = adsMode() === 'embed' ? adsStandalone() : null;
      adsLink.hidden = !url;
      if (url) adsLink.href = url;
    }
    for (const g of document.querySelectorAll('#nav > .nav-group')) {
      g.hidden = ![...document.querySelectorAll(`#nav > a[data-group="${g.dataset.group}"]`)].some((a) => !a.hidden);
    }
    for (const g of document.querySelectorAll('#nav > .nav-section')) {
      g.hidden = ![...document.querySelectorAll(`#nav > a[data-section="${g.dataset.section}"]`)].some((a) => !a.hidden);
    }
    for (const box of document.querySelectorAll('#nav .nav-sub')) {
      const p = PAGES.find((x) => x.id === box.dataset.sub);
      const items = p.id === cur && (!p.show || p.show()) ? p.subnav() : null;
      box.hidden = !items || !items.length;
      // Repainted many times a second during a download: touch the DOM only
      // when the list or the current entry changed.
      const key = items ? items.map((i) => `${i.href}${i.current ? '*' : ''}`).join('|') : '';
      if (box.dataset.key === key) continue;
      box.dataset.key = key;
      box.replaceChildren(...(items || []).map((i) => h('a', { href: i.href, 'aria-current': i.current ? 'page' : null }, i.label)));
    }
    const native = cur === 'tikshortis' && tikIsNative();
    const social = cur === 'social' && socialOn();
    const ads = cur === 'adshortis' && adsIsNative();
    $('#searchInput').placeholder = native ? 'Search TikShortis tags and creators' : social ? 'Search Social & Photos' : ads ? 'Search Adshortis' : 'Search media and creators';
  }
  // The route without the viewer's `open` parameter.
  function pageKey() {
    const r = route();
    const q = new URLSearchParams(r.params);
    q.delete('open');
    return `${r.id}/${r.sub.join('/')}?${q}`;
  }
  let renderedKey = null;
  function render(focus = true) {
    // A module page stops its players, observers and timers before the view
    // under it is replaced (also when it is redrawn in place).
    if (tikNative) tikNative.leave();
    if (socialNative) socialNative.leave();
    if (dupesNative) dupesNative.leave();
    // Adshortis keeps its browse store across its own views; leaving the page
    // id clears it (UX 10.2).
    if (adsNative) {
      if (route().id === 'adshortis') adsNative.leave();
      else adsNative.reset();
    }
    // The queue's 18+ view is closed on leaving the Queue page.
    if (queueAdult && route().id !== 'queue') setQueueAdult(false);
    // A profile's 18+ view is closed on leaving that profile's page.
    if (profileAdult && !onProfileAdult(route())) setProfileAdult(0);
    // The Metadata page's 18+ view is closed on leaving the page.
    if (metadataAdult && route().id !== 'metadata') setMetadataAdult(false);
    renderedKey = pageKey();
    const r = route();
    const view = $('#view');
    // Views return a node or a list with gaps (null/false) like h() children.
    view.replaceChildren(...[r.view(r.params, r)].flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
    // The embedded app fills the view; on a phone the hub's top bar gives way
    // (the native pages bring their own bottom bar, whose Menu is this drawer).
    const native = r.id === 'tikshortis' && tikIsNative();
    document.body.classList.toggle('embed-page', r.id === 'tikshortis' && !native);
    document.body.classList.toggle('tik-page', native);
    document.body.classList.toggle('sg-page', r.id === 'social' && socialOn());
    updateNav();
    if (focus) {
      view.focus({ preventScroll: true });
      closeMenu();
    }
  }

  // --- Shared pieces -------------------------------------------------------
  function card(title, iconName, more, ...body) {
    return h('section', { class: 'card' },
      h('h2', null, iconName ? icon(iconName) : null, title, more ? h('a', { href: more.href }, more.label) : null),
      ...body);
  }

  // Where a link can be saved, from what this deploy has configured.
  function destinations() {
    const cfg = state.config || {};
    const out = [{ value: 'server', label: 'Server library', q: { dest: 'server' } }];
    // Smart Video Routing: the server picks Shorts, Long Videos or Review for a
    // video from its orientation, source and creator (see Settings).
    out.push({ value: 'smart', label: 'Smart routing (Shorts, Long Videos or Review)', q: { dest: 'server', route: 'smart' } });
    const ch = cfg.channels || [];
    if (ch.includes('platform')) out.unshift({ value: 'platform', label: 'Platform inbox (social app)', q: { dest: 'elite', channel: 'platform' }, platform: true });
    if (ch.includes('main')) out.push({ value: 'main', label: 'Tikshortis (shorts)', q: { dest: 'elite', channel: 'main' }, shorts: true });
    out.push({ value: 'navidrome', label: 'Music library (audio)', q: { dest: 'navidrome' } });
    out.push({ value: 'audiobooks', label: 'Audiobooks (audio)', q: { dest: 'audiobooks' } });
    out.push({ value: 'stories', label: 'Audio stories (audio)', q: { dest: 'stories' } });
    out.push({ value: 'audio', label: 'Other audio (audio)', q: { dest: 'audio' } });
    // Adshortis is its own destination, listed apart from every general one
    // and only when the server reports it configured and separate.
    if (ch.includes('18plus')) out.push({ value: '18plus', label: 'Adshortis (18+ shorts)', q: { dest: 'elite', channel: '18plus' }, shorts: true, adult: true });
    return out;
  }
  // Destinations that save extracted audio only (music, books, stories, other).
  const AUDIO_DESTS = ['navidrome', 'audiobooks', 'stories', 'audio'];
  const DEST_KEY = 'grabbit.hub.dest';
  // "Download subtitles" on the Add form, and the destinations it applies to.
  const SUBFILE_KEY = 'grabbit.hub.subfile';
  const SUBFILE_DESTS = ['server', 'smart'];
  // The owner's "Classify as" choice on the Add form, kept between visits so a
  // run of downloads does not need a trip to Review for each one.
  const CLASSIFY_KEY = 'grabbit.hub.classify';
  const CLASSIFY_CHOICES = [
    { value: '', label: 'Classify: later in Review' },
    { value: 'general', label: 'Classify: General' },
    { value: 'adult', label: 'Classify: 18+' },
  ];

  // The form survives live repaints (job events re-render the dashboard), so
  // a half-typed link is not wiped. It is rebuilt on navigation only.
  let grabCache = null;
  function grabForm(opts) {
    // The destinations come from /api/config, which loads after the first
    // paint: a form built before it must be rebuilt once it is there.
    const key = `${route().id}:${state.config ? 'cfg' : 'none'}`;
    if (grabCache && grabCache.key === key) return grabCache.el;
    grabCache = { key, el: buildGrabForm(opts) };
    return grabCache.el;
  }
  // --- Advanced download sheet (P3c) ---------------------------------------
  // Classic's per-download options, in the Add form. The sheet starts
  // collapsed and untouched: until the owner opens it, a submit sends
  // exactly the parameters it sent before P3c. Opening it engages it -
  // the fields start from the P3b download defaults (the same browser
  // storage Classic reads) with Classic's per-download extras off, and
  // from then on the sheet's parameters ride along (download.js
  // sheetParams, Classic's buildQuery rules). The server re-validates
  // every value; extra yt-dlp arguments go through its existing allowlist
  // unchanged, and a refusal is shown with the sheet left as typed.
  function buildAdvancedSheet(getDestValue, getInput) {
    const sheet = DL.sheetDefaults(readDefaults());
    let engaged = false;
    let templates = null;
    let foldersLoaded = false;
    let genresLoaded = false;
    let musicCandidates = [];
    let musicLookupToken = 0;
    // The resolved link's own channel, title and tags (they widen the
    // metadata search), and the link the automatic search last ran for.
    let musicSource = { creator: '', title: '', tags: [] };
    let musicSourceFor = '';
    let musicLookedUpFor = '';
    let prefilledFor = '';
    let prefillPromise = null;
    let descText = '';
    // Audio languages of the resolved link ([{ lang, name }]); the picker
    // shows only when there are at least two.
    let audioLangs = [];
    let langsFor = '';
    let langTimer = null;
    const audioLangLabel = (lang) => {
      try {
        const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang);
        return name && name !== lang ? `${name} (${lang})` : lang;
      } catch { return lang; }
    };

    const fields = {};
    const field = (key, label, control, hint) => {
      const el = h('label', { class: 'adv-field' }, h('span', { class: 'adv-label' }, label), control,
        hint ? h('span', { class: 'adv-hint' }, hint) : null);
      fields[key] = el;
      return el;
    };
    const text = (key, label, placeholder, hint) => {
      const input = h('input', { class: 'field', type: 'text', autocomplete: 'off', placeholder: placeholder || null, 'aria-label': label });
      input.value = sheet[key] || '';
      input.addEventListener('input', () => { sheet[key] = input.value; });
      sheet[key + 'Input'] = input;
      return field(key, label, input, hint);
    };
    const select = (key, label, options, hint) => {
      const sel = h('select', { class: 'field', 'aria-label': label },
        options.map(([v, l]) => h('option', { value: v, selected: String(sheet[key]) === String(v) }, l)));
      sel.addEventListener('change', () => { sheet[key] = sel.value; sync(); });
      sheet[key + 'Input'] = sel;
      return field(key, label, sel, hint);
    };
    const check = (key, label, hint) => {
      const box = h('input', { type: 'checkbox', checked: !!sheet[key], 'aria-label': label });
      box.addEventListener('change', () => { sheet[key] = box.checked; sync(); });
      sheet[key + 'Input'] = box;
      const el = h('label', { class: 'adv-check' }, box, h('span', null, label,
        hint ? h('span', { class: 'adv-hint' }, ` - ${hint}`) : null));
      fields[key] = el;
      return el;
    };
    const setField = (key, value) => {
      sheet[key] = value;
      const input = sheet[key + 'Input'];
      if (!input) return;
      if (input.type === 'checkbox') input.checked = !!value;
      else input.value = value == null ? '' : String(value);
    };

    const qualityOpts = [['', 'Best'], ['2160', '2160p (4K)'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']];
    const afmtOpts = DL.AUDIO_FORMATS.map((f) => [f, f === 'best' ? 'Best (source)' : f]);
    const aqOpts = [['', 'Best'], ['320', '320k'], ['256', '256k'], ['192', '192k'], ['160', '160k'], ['128', '128k'], ['96', '96k']];

    // Arg templates: list/apply/save/delete on the existing endpoints.
    // Applying one only fills the extra-args field; saving validates on
    // the server against the same allowlist as a download.
    const tplSelect = h('select', { class: 'field', 'aria-label': 'Extra argument templates' },
      h('option', { value: '' }, 'Templates...'));
    const paintTemplates = () => {
      tplSelect.replaceChildren(h('option', { value: '' }, 'Templates...'),
        ...(templates || []).map((t) => h('option', { value: t.id }, t.name)));
    };
    const loadTemplates = () => {
      if (templates) return;
      templates = [];
      api('/api/templates').then((d) => { templates = d.templates || []; paintTemplates(); }).catch(() => { /* picker stays empty */ });
    };
    tplSelect.addEventListener('change', () => {
      const t = (templates || []).find((x) => String(x.id) === tplSelect.value);
      if (t) setField('xargs', t.args);
    });
    const tplSave = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: async () => {
        const args = String(sheet.xargs || '').trim();
        if (!args) return toast('Type the arguments first');
        const name = prompt('Template name:');
        if (!name || !name.trim()) return;
        try {
          const d = await post(`/api/templates/save?name=${encodeURIComponent(name.trim())}&args=${encodeURIComponent(args)}`);
          templates = d.templates || [];
          paintTemplates();
          toast('Template saved');
        } catch (err) { toast(err.message); }
      },
    }, 'Save template');
    const tplDel = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: async () => {
        if (!tplSelect.value) return toast('Pick a template to delete');
        try {
          const d = await post(`/api/templates/delete?id=${encodeURIComponent(tplSelect.value)}`);
          templates = d.templates || [];
          paintTemplates();
          toast('Template deleted');
        } catch (err) { toast(err.message); }
      },
    }, 'Delete template');

    // Music metadata lookup (iTunes + Deezer + SoundCloud), Classic's
    // picker: a candidate that matched both artist and title fills the
    // empty fields; picking one overwrites.
    const musicPick = h('select', { class: 'field', 'aria-label': 'Metadata lookup matches' },
      h('option', { value: '' }, '...'));
    const applyCandidate = (c, force) => {
      const set = (key, v) => { if (v && (force || !String(sheet[key] || '').trim())) setField(key, v); };
      set('musicTitle', c.title);
      set('musicArtists', (c.artists || []).join(', '));
      set('musicAlbum', c.album);
      // The number belongs to the picked album: a forced pick replaces it even
      // when the new row has none.
      if (force) setField('musicTrack', c.track ? String(c.track) : '');
      else set('musicTrack', c.track ? String(c.track) : '');
      set('musicDate', c.date || '');
      set('musicGenres', (c.genres || []).join(', '));
    };
    musicPick.addEventListener('change', () => {
      const c = musicCandidates[Number(musicPick.value)];
      if (c) applyCandidate(c, true);
    });
    // What the search sends is built in download.js (musicMetaQuery):
    // the tag fields plus the source's channel and tags, or the free-text
    // box alone. `auto` is the search the sheet runs by itself when it
    // opens on a music link; it stays quiet when there is nothing to send.
    const musicLookup = async ({ query = '', auto = false } = {}) => {
      const qs = DL.musicMetaQuery({
        query,
        artist: sheet.musicArtists,
        title: sheet.musicTitle,
        channel: musicSource.creator,
        sourceTitle: musicSource.title,
        tags: musicSource.tags,
      });
      if (!qs) {
        if (!auto) toast('Type a song title or artist first');
        return;
      }
      const token = ++musicLookupToken;
      musicPick.replaceChildren(h('option', { value: '' }, 'Searching...'));
      try {
        const d = await api(`/api/music-meta?${qs}`);
        if (token !== musicLookupToken) return;
        musicCandidates = d.candidates || [];
        musicPick.replaceChildren(
          h('option', { value: '' }, musicCandidates.length ? 'Pick a match...' : 'No matches'),
          ...musicCandidates.map((c, i) => {
            const mark = c.match === 'full' ? '✓ ' : c.match === 'close' ? '≈ ' : c.match === 'partial' ? '~ ' : '? ';
            const year = c.date ? ` (${String(c.date).slice(0, 4)})` : '';
            return h('option', { value: String(i) },
              `${mark}${(c.artists || []).join(', ')} - ${c.title || ''}${c.album ? ` · ${c.album}` : ''}${year} [${c.source || ''}]`);
          }));
        if (d.best) applyCandidate(d.best, false);
        if (!d.best && Array.isArray(d.tagGenres) && d.tagGenres.length && !String(sheet.musicGenres || '').trim()) {
          setField('musicGenres', d.tagGenres.join(', '));
        }
      } catch (err) {
        if (token !== musicLookupToken) return;
        musicPick.replaceChildren(h('option', { value: '' }, 'Lookup failed'));
        if (!auto) toast(err.message);
      }
    };
    // Free-text search: for when the source's own title and artist lead
    // nowhere. It never touches the tag fields; a row picked from the
    // result does. Enter must not submit the download form around it.
    const musicQuery = h('input', {
      class: 'field', type: 'search', autocomplete: 'off',
      placeholder: 'Artist - Title', 'aria-label': 'Search the music databases',
    });
    const musicQueryGo = () => {
      const query = musicQuery.value.trim();
      if (!query) return toast('Type what to search for first');
      musicLookup({ query });
    };
    musicQuery.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      musicQueryGo();
    });

    // Genre picker from the library vocabulary, Classic's chips.
    const genreBox = h('div', { class: 'adv-genres', hidden: true });
    let genreOpen = false;
    const paintGenres = (vocab) => {
      const chosen = String(sheet.musicGenres || '').toLowerCase();
      genreBox.replaceChildren(...(vocab.length
        ? vocab.map((g) => h('button', {
          class: `chip adv-genre${chosen.includes(g.name.toLowerCase()) ? ' on' : ''}`, type: 'button',
          onclick: () => {
            const list = String(sheet.musicGenres || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
            const at = list.findIndex((x) => x.toLowerCase() === g.name.toLowerCase());
            if (at >= 0) list.splice(at, 1); else list.push(g.name);
            setField('musicGenres', list.join(', '));
            paintGenres(vocab);
          },
        }, g.name, g.count ? h('span', { class: 'adv-hint' }, ` ${g.count}`) : null))
        : [h('span', { class: 'adv-hint' }, 'No genres yet - the ones you type here show up in this list.')]));
    };
    const genreBtn = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: async () => {
        genreOpen = !genreOpen;
        genreBox.hidden = !genreOpen;
        genreBtn.textContent = genreOpen ? 'Hide genre list' : 'Pick genres from list';
        if (!genreOpen || genresLoaded) return;
        genresLoaded = true;
        genreBox.replaceChildren(h('span', { class: 'adv-hint' }, 'Loading...'));
        try {
          const d = await api('/api/genres');
          paintGenres(d.genres || []);
        } catch { paintGenres([]); }
      },
    }, 'Pick genres from list');

    const descBox = h('details', { class: 'adv-desc', hidden: true },
      h('summary', null, 'Source description (real title often hides here)'),
      h('pre', null, ''));
    const ruleNote = h('p', { class: 'adv-hint adv-rule', hidden: true });

    const folderSelect = h('select', { class: 'field', 'aria-label': 'Library folder' },
      h('option', { value: sheet.folder, selected: true }, sheet.folder),
      h('option', { value: '__new__' }, 'New folder...'));
    folderSelect.addEventListener('change', () => { sheet.folder = folderSelect.value; sync(); });
    sheet.folderInput = folderSelect;
    const loadFolders = () => {
      if (foldersLoaded) return;
      foldersLoaded = true;
      api('/api/folders').then((d) => {
        const folders = Array.isArray(d.folders) && d.folders.length ? d.folders : [sheet.folder];
        if (!folders.includes(sheet.folder) && sheet.folder !== '__new__') folders.unshift(sheet.folder);
        folderSelect.replaceChildren(
          ...folders.map((f) => h('option', { value: f, selected: f === sheet.folder }, f)),
          h('option', { value: '__new__', selected: sheet.folder === '__new__' }, 'New folder...'));
      }).catch(() => { /* the default folder stays selectable */ });
    };

    const atInput = h('input', { class: 'field', type: 'datetime-local', 'aria-label': 'Schedule start' });
    atInput.addEventListener('change', () => { sheet.at = atInput.value; });
    sheet.atInput = atInput;

    // Audio language: a tick box per track of the resolved link. Nothing
    // ticked leaves the choice to the source; the first one ticked is the
    // default track, and sheet.alang keeps the order ("sv,en").
    const langBox = h('div', { class: 'adv-langs' });
    const langField = h('div', { class: 'adv-field' },
      h('span', { class: 'adv-label' }, 'Audio language'), langBox,
      h('span', { class: 'adv-hint' }, 'None ticked = the source decides. Several tracks in one file: server library video only, the first ticked is the default track; elsewhere only the first is used.'));
    fields.alang = langField;
    function paintLangs() {
      const picks = String(sheet.alang || '').split(',').filter(Boolean);
      langBox.replaceChildren(...audioLangs.map((a) => {
        const at = picks.indexOf(a.lang);
        const box = h('input', { type: 'checkbox', checked: at >= 0, disabled: at < 0 && picks.length >= DL.MAX_AUDIO_LANGS });
        box.addEventListener('change', () => {
          const next = picks.filter((l) => l !== a.lang);
          if (box.checked) next.push(a.lang);
          sheet.alang = next.join(',');
          paintLangs();
          sync();
        });
        const label = a.name ? `${a.name} (${a.lang})` : audioLangLabel(a.lang);
        return h('label', { class: 'adv-check' }, box,
          h('span', null, label, at === 0 && picks.length > 1 ? h('span', { class: 'adv-hint' }, ' - default track') : null));
      }));
    }

    const body = h('div', { class: 'adv-body', hidden: true },
      ruleNote,
      h('div', { class: 'adv-grid' },
        text('title', 'Title', null, 'Renames the saved file'),
        text('creator', 'Save under profile name'),
        text('tags', 'Hashtags (space or comma separated)', '#tag1 #tag2')),
      check('audioOnly', 'Extract audio only', 'Save the audio track instead of the video'),
      h('div', { class: 'adv-grid' },
        select('quality', 'Quality', qualityOpts, 'Resolution cap (yt-dlp sites)'),
        select('container', 'Container', DL.CONTAINERS.map((c) => [c, c])),
        select('afmt', 'Audio format', afmtOpts),
        select('aq', 'Audio bitrate', aqOpts)),
      check('thumb', 'Embed thumbnail', 'Cover art inside the file'),
      check('subs', 'Embed subtitles', 'When the source has them'),
      langField,
      select('sponsor', 'SponsorBlock', [['', 'Off'], ['remove', 'Remove segments'], ['mark', 'Keep, mark as chapters']]),
      field('folder', 'Library folder', folderSelect),
      text('newFolder', 'New folder name', 'my-folder'),
      select('navLib', 'Music library', [['main', 'My music'], ['kids', 'Kids']]),
      descBox,
      h('div', { class: 'adv-block', 'data-adv': 'music' },
        field('musicPick', 'Metadata lookup (iTunes + Deezer + SoundCloud)',
          h('span', { class: 'adv-pair' }, musicPick,
            h('button', { class: 'btn ghost small', type: 'button', onclick: () => musicLookup() }, 'Search again')),
          'Searches with the song title and artist below'),
        field('musicQuery', 'Search for something else',
          h('span', { class: 'adv-pair' }, musicQuery,
            h('button', { class: 'btn ghost small', type: 'button', onclick: musicQueryGo }, 'Search')),
          'Free text; picking a match fills the fields'),
        h('div', { class: 'adv-grid' },
          text('musicTitle', 'Song title'),
          text('musicArtists', 'Artists / group (comma-separated)', 'Artist 1, Artist 2'),
          select('musicRelease', 'Release type', [['album', 'Album'], ['single', 'Single'], ['ep', 'EP']],
            'A single has no album - it is filed under its own name'),
          text('musicAlbum', 'Album'),
          text('musicTrack', 'Track number on the album', 'e.g. 7 (blank = unknown, filed as 00)'),
          text('musicDate', 'Release date', 'YYYY or YYYY-MM-DD'),
          text('musicGenres', 'Genres (commas, spaces or #hashtags)', '#neurofunk #dnb')),
        genreBtn, genreBox),
      h('div', { class: 'adv-block', 'data-adv': 'book' },
        h('div', { class: 'adv-grid' },
          text('bookAuthor', 'Author / narrator', 'J.R.R. Tolkien'),
          text('bookTitle', 'Book / story title (its own folder)'),
          text('bookPart', 'Part title', null, 'A one-file story can keep the book title'),
          text('bookDate', 'Year', 'YYYY or YYYY-MM-DD'),
          text('bookGenres', 'Genres (commas, spaces or #hashtags)', 'Audiobook, Fantasy'))),
      h('div', { class: 'adv-grid' },
        text('cuts', 'Cut sections (start-end, comma-separated)', '0:30-1:45, 3:10-4:00'),
        field('at', 'Schedule start (optional)', atInput)),
      check('split', 'Split by chapters', 'One file per chapter'),
      text('xargs', 'Extra yt-dlp arguments', '--write-subs --sub-langs en',
        'Only a safe subset of long yt-dlp flags is accepted; the server validates them'),
      h('div', { class: 'adv-pair' }, tplSelect, tplSave, tplDel),
      check('device', 'Download to this device', 'Also save the finished file to your device'));

    function sync() {
      const dest = getDestValue();
      const vis = DL.visibleFields(dest, sheet, false);
      const show = (key, on) => { if (fields[key]) fields[key].hidden = !on; };
      show('title', vis.title);
      show('creator', vis.creator);
      show('tags', vis.tags);
      show('audioOnly', vis.audioOnly);
      show('quality', vis.quality);
      show('container', vis.container);
      show('afmt', vis.audioFormat);
      show('aq', vis.audioFormat);
      show('thumb', vis.thumb);
      show('subs', vis.subs);
      // Offered only for the link the list was read from: an edited link
      // would be asked for a track it may not have.
      const langFor = extractUrls(getInput());
      const langOk = vis.audioLang && audioLangs.length > 1 && langFor.length === 1 && langFor[0] === langsFor;
      if (!langOk && sheet.alang) { sheet.alang = ''; paintLangs(); }
      show('alang', langOk);
      show('sponsor', vis.sponsor);
      show('folder', vis.folder);
      show('newFolder', vis.folder && sheet.folder === '__new__');
      show('navLib', vis.navLib);
      show('cuts', vis.cuts);
      show('at', vis.at);
      show('split', vis.split);
      show('xargs', vis.xargs);
      show('device', vis.device);
      const musicBlock = body.querySelector('[data-adv="music"]');
      const bookBlock = body.querySelector('[data-adv="book"]');
      if (musicBlock) musicBlock.hidden = !vis.music;
      if (bookBlock) bookBlock.hidden = !vis.book;
      descBox.hidden = !descText || !(vis.music || vis.book);
      show('musicAlbum', vis.music && sheet.musicRelease !== 'single');
      show('musicTrack', vis.music && sheet.musicRelease !== 'single');
      show('bookPart', vis.book && !sheet.split);
      // Classic searched as soon as its sheet opened on a music link: once
      // per resolved link, whenever the music fields are on screen (also
      // when the destination is switched to the music library later).
      if (engaged && vis.music && musicSourceFor && musicLookedUpFor !== musicSourceFor) {
        musicLookedUpFor = musicSourceFor;
        musicLookup({ auto: true });
      }
      if (engaged && vis.folder) loadFolders();
    }

    // The audio language picker follows the link in the box: filled from
    // the resolve that prefills the sheet, and read again (languages only,
    // no other field is touched) when the link is replaced while the sheet
    // is open.
    function applyAudioLangs(url, d) {
      langsFor = url;
      audioLangs = (Array.isArray(d && d.audioLangs) ? d.audioLangs : []).filter((a) => a && typeof a.lang === 'string');
      sheet.alang = '';
      paintLangs();
    }
    function linkChanged() {
      clearTimeout(langTimer);
      if (!engaged) return;
      sync();
      const urls = extractUrls(getInput());
      if (body.hidden || urls.length !== 1 || urls[0] === langsFor) return;
      langTimer = setTimeout(async () => {
        let d = null;
        try { d = await api(`/api/resolve?url=${encodeURIComponent(urls[0])}`); } catch { return; }
        const now = extractUrls(getInput());
        if (now.length !== 1 || now[0] !== urls[0]) return;
        applyAudioLangs(urls[0], d);
        sync();
      }, 800);
    }

    // One link in the box: read its metadata once, like Classic's sheet
    // opening after a resolve - title, profile, hashtags and the music /
    // book fields prefill from the source, empty fields only, and a
    // matching download rule overlays its settings (Classic's
    // applyRuleToSheet). Nothing here queues anything.
    async function prefill() {
      const urls = extractUrls(getInput());
      if (urls.length !== 1 || prefilledFor === urls[0]) return null;
      prefilledFor = urls[0];
      let d;
      try {
        d = await api(`/api/resolve?url=${encodeURIComponent(urls[0])}`);
      } catch { return null; }
      if (!d || prefilledFor !== urls[0]) return null;
      const setEmpty = (key, v) => { if (v && !String(sheet[key] || '').trim()) setField(key, v); };
      setEmpty('title', d.title);
      setEmpty('creator', d.creator);
      if (Array.isArray(d.tags) && d.tags.length) setEmpty('tags', d.tags.join(' '));
      const m = d.music || {};
      setEmpty('musicTitle', m.track || d.title);
      setEmpty('musicArtists', m.artist);
      setEmpty('musicAlbum', m.album);
      setEmpty('musicDate', m.year ? String(m.year) : '');
      setEmpty('musicGenres', m.genre);
      setEmpty('bookAuthor', m.artist || d.creator);
      setEmpty('bookTitle', m.album || d.title);
      setEmpty('bookPart', m.track || d.title);
      setEmpty('bookDate', m.year ? String(m.year) : '');
      setEmpty('bookGenres', m.genre);
      musicSource = {
        creator: String(d.creator || ''),
        title: String(d.title || ''),
        tags: Array.isArray(d.tags) ? d.tags : [],
      };
      musicSourceFor = urls[0];
      applyAudioLangs(urls[0], d);
      descText = String(d.description || '').trim();
      if (descText) descBox.querySelector('pre').textContent = descText;
      if (d.rule && d.rule.apply) {
        const a = d.rule.apply;
        ruleNote.hidden = false;
        ruleNote.textContent = `Rule "${d.rule.name}" applied to these options.`;
        if ('quality' in a) setField('quality', a.quality === 'best' ? '' : a.quality);
        if ('afmt' in a) setField('afmt', a.afmt);
        if ('aq' in a) setField('aq', a.aq === 'best' ? '' : a.aq);
        if ('container' in a) setField('container', a.container);
        if ('sponsor' in a) setField('sponsor', a.sponsor);
        if ('device' in a) setField('device', a.device === '1');
        if ('lib' in a) setField('navLib', a.lib);
        if (a.folder) {
          loadFolders();
          setField('folder', a.folder);
          if (![...folderSelect.options].some((o) => o.value === a.folder)) {
            setField('folder', '__new__');
            setField('newFolder', a.folder);
          }
        }
        if (a.creatorOverride) setField('creator', a.creatorOverride);
        if (a.audio && getDestValue() === 'server') setField('audioOnly', true);
        if (a.web && grabCtl) grabCtl.webBox.checked = true;
        // A rule destination is the owner's standing instruction; it moves
        // the destination choice, and an 18+ rule destination still needs
        // the 18+ confirmation under the form before anything queues.
        if ('dest' in a && grabCtl) {
          const value = a.dest === '' ? (a.channel === '18plus' ? '18plus' : 'main') : a.dest;
          if ([...grabCtl.select.options].some((o) => o.value === value)) {
            grabCtl.select.value = value;
            grabCtl.select.dispatchEvent(new Event('change'));
          }
        }
      }
      sync();
      return d;
    }

    const toggle = h('button', {
      class: 'btn ghost small adv-toggle', type: 'button', 'aria-expanded': 'false',
      onclick: () => {
        const open = body.hidden;
        body.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.textContent = open ? 'Hide advanced options' : 'Advanced options';
        if (open && !engaged) {
          engaged = true;
          // The saved web-copy default joins once the sheet is engaged;
          // an untouched form keeps its previous behaviour exactly.
          if (grabCtl && sheet.web) grabCtl.webBox.checked = true;
          loadTemplates();
          sync();
          prefillPromise = prefill();
        }
      },
    }, 'Advanced options');

    sync();
    return {
      el: h('div', { class: 'adv-sheet' }, toggle, body),
      sheet,
      engaged: () => engaged,
      sync,
      linkChanged,
      // Sheet parameters for a destination, or { error }. Untouched sheet:
      // no parameters at all, the pre-P3c submit unchanged.
      paramsFor(dest, batch) {
        if (!engaged) return { params: {} };
        sync();
        return DL.sheetParams(dest, sheet, { batch });
      },
      // P3d share entry: open the sheet (engaging it like a tap would) and
      // hand back the resolve data, so an auto rule can start the job.
      openAndPrefill() {
        if (body.hidden) toggle.click();
        return prefillPromise || Promise.resolve(null);
      },
    };
  }

  function buildGrabForm({ big }) {
    const dests = destinations();
    // An 18+ destination is never restored as the default: it is chosen on
    // purpose, every time.
    const saved = localStorage.getItem(DEST_KEY);
    const opt = (d) => h('option', { value: d.value, selected: !d.adult && d.value === saved }, d.label);
    const general = dests.filter((d) => !d.adult);
    const adult = dests.filter((d) => d.adult);
    const select = h('select', { class: 'field', 'aria-label': 'Save to' },
      adult.length
        ? [h('optgroup', { label: 'General' }, general.map(opt)), h('optgroup', { label: '18+ only' }, adult.map(opt))]
        : general.map(opt));
    const webBox = h('input', { type: 'checkbox' });
    const webLabel = h('label', null, webBox, ' Web copy (H.264/AAC) next to the original');
    // Subtitles as separate .srt files next to the video. Server library
    // only (smart routing saves them when it picks the server library); the
    // choice is kept between visits, like the destination.
    const subBox = h('input', { type: 'checkbox', checked: localStorage.getItem(SUBFILE_KEY) === '1' });
    subBox.addEventListener('change', () => localStorage.setItem(SUBFILE_KEY, subBox.checked ? '1' : '0'));
    const subLabel = h('label', { title: 'Saved next to the video as <name>.<language>.srt when the source has subtitles. Server library only.' },
      subBox, ' Download subtitles (.srt file)');
    const savedClassify = localStorage.getItem(CLASSIFY_KEY) || '';
    const classify = h('select', { class: 'field', 'aria-label': 'Classify as', title: 'Classified by hand as soon as the link is resolved. 18+ always wins: an item, creator or site that is 18+ is never made General.' },
      CLASSIFY_CHOICES.map((c) => h('option', { value: c.value, selected: c.value === savedClassify }, c.label)));
    classify.addEventListener('change', () => localStorage.setItem(CLASSIFY_KEY, classify.value));
    const adultBox = h('input', { type: 'checkbox' });
    const adultLabel = h('label', { class: 'adult-confirm' }, adultBox, ' This link is 18+ content for Adshortis');
    const wantsSubFile = (d) => !!d && SUBFILE_DESTS.includes(d.value) && subBox.checked;
    let advSheet = null;
    const syncDest = () => {
      const d = dests.find((x) => x.value === select.value);
      webLabel.hidden = !(d && d.shorts);
      subLabel.hidden = !(d && SUBFILE_DESTS.includes(d.value));
      adultLabel.hidden = !(d && d.adult);
      adultBox.checked = false;
      // Audio libraries and the 18+ app have no General/18+ choice to make.
      classify.hidden = !d || !!d.adult || AUDIO_DESTS.includes(d.value);
      if (advSheet) advSheet.sync();
    };
    select.addEventListener('change', () => {
      const d = dests.find((x) => x.value === select.value);
      if (d && !d.adult) localStorage.setItem(DEST_KEY, select.value);
      syncDest();
    });
    syncDest();
    // A text box, not type=url: it takes several links at once (one per line,
    // space-separated or pasted back-to-back), and a single-line input would
    // join pasted lines into one string.
    const input = h('textarea', { class: 'grab-input', rows: 1, placeholder: 'Paste one or more links, a profile or a playlist (YouTube, TikTok, Instagram, SoundCloud ...)', 'aria-label': 'Links' });
    const button = h('button', { class: 'btn', type: 'submit' }, icon('download'), 'Add');
    // P3c: the advanced sheet replaces the old "advanced options in the
    // classic view" link; Classic stays reachable from the sidebar and
    // System, and plain-words search lives on the Download page.
    advSheet = buildAdvancedSheet(() => select.value, () => input.value);
    const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; };
    input.addEventListener('input', grow);
    input.addEventListener('input', () => advSheet.linkChanged());
    // Enter adds, Shift+Enter starts a new line.
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    });
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const urls = extractUrls(input.value);
        if (!urls.length) return toast(input.value.trim() ? 'No link found in that text' : 'Paste a link first');
        // Several links: a list to pick from, like a playlist.
        if (urls.length > 1) {
          input.value = '';
          grow();
          return openBatch({ kind: 'links', urls });
        }
        const url = urls[0];
        const d = dests.find((x) => x.value === select.value) || dests[0];
        button.disabled = true;
        input.disabled = true;
        try {
          // A profile, channel or playlist opens as a list first. Anything
          // that is not one (or a probe that fails) is a single download. A
          // busy or stopped lookup says nothing about the link, so it is shown
          // instead of queueing a whole profile as one clip.
          const pd = await api('/api/profile?url=' + encodeURIComponent(url)).catch((err) => {
            if (/^LOOKUP_/.test(err.code || '')) throw err;
            return null;
          });
          if (pd && pd.isProfile) {
            input.value = '';
            grow();
            return openBatch({ kind: 'profile', url, data: pd });
          }
          if (d.adult && !adultBox.checked) return toast('Confirm that this link is 18+ content first');
          const q = new URLSearchParams({ url, device: '0', ...d.q });
          if (d.shorts && webBox.checked) q.set('web', '1');
          if (wantsSubFile(d)) q.set('subfile', '1');
          if (!classify.hidden && classify.value) q.set('classify', classify.value);
          // Advanced sheet parameters (none until the sheet is opened).
          // Smart routing plus a cut/split is refused here with the sheet
          // left as typed; everything else the server validates.
          const adv = advSheet.paramsFor(d.value, false);
          if (adv.error) return toast(adv.error);
          for (const [k, v] of Object.entries(adv.params)) q.set(k, v);
          if (adv.params.sections || adv.params.split) q.delete('route');
          const started = await api('/api/jobs/start?' + q.toString());
          rememberDeliverKey(started);
          connectStream();
          input.value = '';
          grow();
          adultBox.checked = false;
          const cl = !classify.hidden && CLASSIFY_CHOICES.find((c) => c.value && c.value === classify.value);
          toast(started.scheduled
            ? `Scheduled for ${d.label}`
            : `Queued for ${d.label}${cl ? ` (${cl.value === 'adult' ? '18+' : 'General'})` : ''}`);
        } catch (err) {
          toast(err.message);
        } finally {
          button.disabled = false;
          input.disabled = false;
        }
      },
    }, h('span', { class: 'field-wrap', style: 'display:contents' }, input), select, classify, button);
    // The batch list reads the destination, classification, web copy and 18+
    // confirmation from this form when its download buttons are pressed.
    grabCtl = { dests, select, classify, webBox, adultBox, wantsSubFile, sheet: advSheet, input, form };
    const sites = ((state.summary && state.summary.sites) || []).slice(0, 8);
    return h('section', { class: 'card grab' },
      big ? h('h2', null, icon('link'), 'Add a link') : null,
      form,
      advSheet.el,
      h('div', { class: 'grab-foot' },
        adultLabel,
        webLabel,
        subLabel,
        sites.length ? h('span', { class: 'sites' }, 'Most used:', sites.map((s) => h('span', { class: 'chip' }, s.site))) : null));
  }

  // --- Batch list: several links, or a profile / channel / playlist --------
  // Pull every link out of pasted text, with the classic view's rules: one per
  // line, several separated by spaces, links copied without the scheme, and
  // links pasted back-to-back with no separator (the lookahead ends a link
  // where the next scheme starts). A bare domain needs a real TLD and a path,
  // so "3.5/5 stars" is not a link. Trailing prose punctuation is trimmed.
  const URL_IN_TEXT = /https?:\/\/(?:(?!https?:\/\/)[^\s"'<>])+|(?:[a-z0-9-]+\.)+[a-z]{2,24}\/(?:(?!https?:\/\/)[^\s"'<>])*/gi;
  function extractUrls(text) {
    const seen = new Set();
    for (const raw of String(text || '').match(URL_IN_TEXT) || []) {
      const trimmed = raw.replace(/[.,;:!?)\]}]+$/, '');
      if (trimmed) seen.add(/^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed);
    }
    return [...seen];
  }
  // Saved before (any destination), or the same song is in the music library.
  // A title-only ("weak") library match does not count.
  const haveIt = (it) => !!(it && (it.downloaded || (it.inLibrary && !it.inLibrary.weak)));
  const clock = (s) => {
    const n = Math.round(Number(s) || 0);
    const hh = Math.floor(n / 3600), mm = Math.floor((n % 3600) / 60), ss = String(n % 60).padStart(2, '0');
    return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  };
  // A listing's thumbnail carries a preview key the server handed out with it.
  const listThumb = (it) => {
    const src = thumbSrc(it.thumbnail);
    return src && it.thumbToken ? `${src}&pt=${encodeURIComponent(it.thumbToken)}` : src;
  };
  const MUSIC_FORMATS = [['opus', 'Opus'], ['mp3', 'MP3'], ['m4a', 'M4A (AAC)'], ['flac', 'FLAC']];
  const MUSIC_FMT_KEY = 'grabbit.hub.musicFormat';
  const HIDE_DONE_KEY = 'grabbit.hub.hideDownloaded';
  const BATCH_LOOKUPS = 3; // parallel lookups for pasted links; more only queue at the site

  // The open list lives outside the render loop (job events repaint the page
  // many times a second), like the Add form. One list at a time.
  let batch = null;
  let grabCtl = null;
  function openBatch(spec) {
    batch = { seq: (batch ? batch.seq : 0) + 1 };
    const b = batch;
    if (spec.kind === 'profile') {
      const pd = spec.data;
      const name = pd.title && pd.title !== pd.creator ? pd.title : '';
      b.title = [name, pd.creator ? '@' + pd.creator : ''].filter(Boolean).join(' - ') || spec.url;
      b.sub = `${num(pd.count)} items${pd.extractor ? ' from ' + pd.extractor : ''}`;
      b.items = (pd.items || []).map((it) => ({ ...it, url: it.sourceUrl || spec.url, state: 'ok' }));
      // A profile or playlist can be saved and watched for new tracks.
      b.url = spec.url;
      b.plName = name || (pd.creator ? '@' + pd.creator : 'Playlist');
    } else {
      b.title = `${num(spec.urls.length)} links`;
      b.sub = 'Pasted together';
      b.items = spec.urls.map((u) => ({ url: u, sourceUrl: u, title: null, mediaType: 'video', state: 'loading' }));
    }
    // Everything not saved before starts selected.
    b.picked = new Set(b.items.map((it, i) => (haveIt(it) ? -1 : i)).filter((i) => i >= 0));
    b.el = buildBatch(b);
    if (spec.kind === 'links') resolveBatch(b);
    if (route().id !== 'download') location.hash = '#/download';
    else render(false);
    requestAnimationFrame(() => b.el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  function closeBatch() {
    batch = null;
    render(false);
  }
  // Pasted links: one placeholder row each, filled in as its lookup lands.
  async function resolveBatch(b) {
    let next = 0;
    const worker = async () => {
      while (next < b.items.length && batch === b) {
        const i = next++;
        const it = b.items[i];
        try {
          const d = await api('/api/resolve?url=' + encodeURIComponent(it.url));
          Object.assign(it, d, { url: it.url, sourceUrl: it.url, state: 'ok' });
          if (haveIt(it)) b.picked.delete(i);
        } catch {
          it.state = 'nometa';
        }
        if (batch === b) b.paintRow(i);
      }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_LOOKUPS, b.items.length) }, worker));
  }
  // Saved playlists. The server re-probes the watched ones on an interval and
  // queues every new track to the music library as Opus audio.
  const savedPlaylist = (url) => (state.playlists || []).find((p) => p.url === url) || null;
  function setPlaylists(d, quiet) {
    state.playlists = d.playlists || [];
    if (d.watchIntervalMinutes) state.watchIntervalMinutes = d.watchIntervalMinutes;
    if (batch && batch.paintPl) batch.paintPl();
    if (!quiet && route().id === 'download') render(false);
  }
  function watchEvery() {
    const m = state.watchIntervalMinutes;
    if (!m) return 'every few hours';
    if (m < 60) return `every ${m} minutes`;
    const hrs = Math.round(m / 6) / 10;
    return hrs === 1 ? 'every hour' : `every ${hrs} hours`;
  }
  async function playlistAction(path, msg) {
    try {
      setPlaylists(await post(path));
      if (msg) toast(msg);
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    }
  }
  const savePlaylist = (url, name) =>
    playlistAction('/api/playlists/save?' + new URLSearchParams({ url, name }), 'Playlist saved');
  const watchPlaylist = (p, on) =>
    playlistAction('/api/playlists/watch?' + new URLSearchParams({ id: p.id, on: on ? '1' : '0' }),
      on ? `Watching - new tracks go to the music library ${watchEvery()}` : 'Stopped watching');
  const playlistLib = (p, lib) =>
    playlistAction('/api/playlists/lib?' + new URLSearchParams({ id: p.id, lib }),
      lib === 'kids' ? 'New tracks go to the kids library' : 'New tracks go to your library');
  async function clearPlaylistFailures(p) {
    try {
      const d = await post(`/api/playlists/failures/clear?id=${encodeURIComponent(p.id)}`);
      setPlaylists(d);
      toast(`${num(d.cleared || 0)} skipped track(s) will be tried again`);
    } catch (err) { toast(err.message); }
  }
  function deletePlaylist(p) {
    if (!confirm(`Remove the saved playlist "${p.name}"? Tracks already downloaded stay in the library.`)) return;
    playlistAction('/api/playlists/delete?id=' + encodeURIComponent(p.id), 'Playlist removed');
  }
  async function openSavedPlaylist(p, btn) {
    if (btn) btn.disabled = true;
    try {
      const pd = await api('/api/profile?url=' + encodeURIComponent(p.url));
      if (!pd || !pd.isProfile) throw new Error('The playlist could not be read right now');
      openBatch({ kind: 'profile', url: p.url, data: pd });
    } catch (err) {
      toast(err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  const hasMusicLibrary = () => !!(grabCtl && grabCtl.dests.some((x) => x.value === 'navidrome'));

  function buildBatch(b) {
    let hideDone = localStorage.getItem(HIDE_DONE_KEY) === '1';
    const rows = [];
    const list = h('div', { class: 'jobs batch-list' });
    const countEl = h('span', { class: 'batch-count' });
    const destBtn = h('button', { class: 'btn small', type: 'button' }, icon('download'), 'Download selected');
    const musicBtn = h('button', { class: 'btn small', type: 'button' }, icon('audio'), 'Download as music');
    const savedFmt = localStorage.getItem(MUSIC_FMT_KEY) || 'opus';
    const fmt = h('select', { class: 'field batch-fmt', 'aria-label': 'Music format', title: 'Audio format for the music library' },
      MUSIC_FORMATS.map(([v, l]) => h('option', { value: v, selected: v === savedFmt }, l)));
    fmt.addEventListener('change', () => localStorage.setItem(MUSIC_FMT_KEY, fmt.value));
    const hideBtn = h('button', { class: 'btn ghost small', type: 'button' });
    // What each button saves, in plain words: the format menu belongs to the
    // music button only, Download selected follows the Add form's destination.
    const destHint = h('span', { class: 'batch-hint' });
    const fmtLabel = h('label', { class: 'batch-hint batch-fmt-label' }, 'Music format:', fmt);
    const paintHint = () => {
      const ctl = grabCtl;
      const d = ctl && (ctl.dests.find((x) => x.value === ctl.select.value) || ctl.dests[0]);
      destHint.textContent = !d ? ''
        : d.value === 'navidrome' ? `Audio as Opus to ${d.label}`
        : AUDIO_DESTS.includes(d.value) ? `Audio as M4A to ${d.label}`
        : `Video as MP4 (images as they are) to ${d.label}`;
    };
    if (grabCtl) grabCtl.select.addEventListener('change', paintHint);

    const selectable = (i) => b.items[i].state !== 'queued';
    const sync = () => {
      const n = b.picked.size;
      const done = b.items.filter(haveIt).length;
      const loading = b.items.filter((it) => it.state === 'loading').length;
      countEl.textContent = `${num(n)} of ${num(b.items.length)} selected${done ? ` - ${num(done)} saved before` : ''}${loading ? ` - reading ${num(loading)} ...` : ''}`;
      destBtn.lastChild.textContent = n ? `Download selected (${num(n)})` : 'Download selected';
      destBtn.disabled = !n || b.busy;
      musicBtn.disabled = !n || b.busy;
      hideBtn.textContent = hideDone ? `Show all (${num(b.items.length)})` : `Hide saved before (${num(done)})`;
      hideBtn.hidden = !done && !hideDone;
      paintHint();
    };
    const paintRow = (i) => {
      const it = b.items[i];
      const box = h('input', { type: 'checkbox', 'aria-label': 'Select', disabled: !selectable(i) });
      box.checked = b.picked.has(i);
      box.addEventListener('change', () => {
        if (box.checked) b.picked.add(i);
        else b.picked.delete(i);
        sync();
      });
      const src = listThumb(it);
      const status = it.state === 'loading' ? 'Reading metadata ...'
        : it.state === 'queued' ? 'Queued'
        : it.state === 'failed' ? (it.error || 'Could not queue')
        : [
          it.duration ? clock(it.duration) : null,
          it.mediaType === 'image' ? 'image' : null,
          it.creator || it.extractor || null,
          it.state === 'nometa' ? 'no metadata - the download may still work' : null,
          it.downloaded ? 'downloaded before' : it.inLibrary && !it.inLibrary.weak ? 'in the music library' : null,
        ].filter(Boolean).join(' - ');
      // Mark/unmark downloaded (Classic's playlist toggle): the registry
      // is the dedup source of truth, so marking hides the item from
      // "download new" and unmarking makes it eligible again.
      const markBtn = h('button', {
        class: 'btn ghost small', type: 'button',
        title: it.downloaded ? 'Remove the downloaded mark' : 'Mark as downloaded (already have it)',
        onclick: async (e) => {
          e.preventDefault();
          e.stopPropagation();
          markBtn.disabled = true;
          try {
            await post(`/api/downloaded/${it.downloaded ? 'unmark' : 'mark'}?url=${encodeURIComponent(it.sourceUrl || it.url)}`);
            it.downloaded = !it.downloaded;
            if (it.downloaded) b.picked.delete(i);
            toast(it.downloaded ? 'Marked as downloaded' : 'Mark removed');
            paintRow(i);
          } catch (err) {
            toast(err.message);
            markBtn.disabled = false;
          }
        },
      }, it.downloaded ? 'Unmark' : 'Mark downloaded');
      const row = h('label', { class: `job batch-row${haveIt(it) ? ' done' : ''}`, hidden: hideDone && haveIt(it) && !b.picked.has(i) },
        src ? h('img', { class: 'thumb', src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'thumb' })) }) : h('div', { class: 'thumb' }),
        h('div', { style: 'min-width:0' },
          h('div', { class: 't' }, it.title || it.filename || it.url),
          h('div', { class: `s${it.state === 'failed' ? ' err' : ''}` }, status)),
        h('div', { class: 'acts' }, markBtn, box));
      if (rows[i]) rows[i].replaceWith(row);
      rows[i] = row;
      sync();
    };
    b.paintRow = paintRow;
    const setAll = (fn) => {
      b.picked = new Set(b.items.map((it, i) => (selectable(i) && fn(it) ? i : -1)).filter((i) => i >= 0));
      b.items.forEach((_, i) => paintRow(i));
    };
    hideBtn.addEventListener('click', () => {
      hideDone = !hideDone;
      localStorage.setItem(HIDE_DONE_KEY, hideDone ? '1' : '0');
      b.items.forEach((_, i) => paintRow(i));
    });

    // mode 'dest': the destination chosen in the Add form. mode 'music': the
    // music library as audio, tagged from the site's metadata (artist, title,
    // album, year, cover) with a genre looked up when the site has none.
    const queue = async (mode) => {
      const ctl = grabCtl;
      if (!ctl) return toast('The Add form is not ready yet');
      const d = mode === 'music'
        ? ctl.dests.find((x) => x.value === 'navidrome')
        : ctl.dests.find((x) => x.value === ctl.select.value) || ctl.dests[0];
      if (!d) return toast('The music library is not available on this server');
      if (d.adult && !ctl.adultBox.checked) return toast('Tick "This link is 18+ content" under the form first');
      const audio = AUDIO_DESTS.includes(d.value);
      const picked = [...b.picked].sort((x, y) => x - y);
      const idx = picked.filter((i) => !(audio && b.items[i].mediaType === 'image'));
      const skipped = picked.length - idx.length;
      if (!idx.length) return toast(skipped ? 'Images cannot be saved as audio' : 'Nothing selected');
      if (idx.length > 25 && !confirm(`Queue ${idx.length} downloads to ${d.label}?`)) return;
      const adv = ctl.sheet ? ctl.sheet.paramsFor(d.value, true) : { params: {} };
      if (adv.error) return toast(adv.error);
      b.busy = true;
      sync();
      let ok = 0, failed = 0, lastErr = '';
      for (const i of idx) {
        if (batch !== b) break;
        const it = b.items[i];
        const q = new URLSearchParams({ url: it.url, device: '0', ...d.q });
        for (const [k, v] of Object.entries(adv.params)) q.set(k, v);
        if (mode === 'music') q.set('afmt', fmt.value);
        if (d.shorts && ctl.webBox.checked) q.set('web', '1');
        if (ctl.wantsSubFile(d)) q.set('subfile', '1');
        if (!audio && !ctl.classify.hidden && ctl.classify.value) q.set('classify', ctl.classify.value);
        try {
          rememberDeliverKey(await api('/api/jobs/start?' + q.toString()));
          it.state = 'queued';
          b.picked.delete(i);
          ok++;
        } catch (err) {
          it.state = 'failed';
          it.error = err.message;
          lastErr = err.message;
          failed++;
        }
        paintRow(i);
      }
      b.busy = false;
      sync();
      if (ok) connectStream();
      if (d.adult) ctl.adultBox.checked = false;
      toast(`Queued ${num(ok)} for ${d.label}${failed ? ` - ${num(failed)} failed: ${lastErr}` : ''}${skipped ? ` - ${num(skipped)} images skipped` : ''}`);
    };
    destBtn.addEventListener('click', () => queue('dest'));
    musicBtn.addEventListener('click', () => queue('music'));

    // Save / watch, only for a list that came from a profile or playlist.
    let plTools = null;
    if (b.url) {
      const saveBtn = h('button', { class: 'btn ghost small', type: 'button' });
      const watchBox = h('input', { type: 'checkbox' });
      const watchLabel = h('label', { class: 'batch-watch' }, watchBox, h('span', null, 'Watch for new'));
      const plNote = h('span', { class: 'batch-count' });
      saveBtn.addEventListener('click', async () => {
        const p = savedPlaylist(b.url);
        saveBtn.disabled = true;
        if (p) deletePlaylist(p);
        else await savePlaylist(b.url, b.plName);
        saveBtn.disabled = false;
      });
      watchBox.addEventListener('change', async () => {
        const on = watchBox.checked;
        let p = savedPlaylist(b.url);
        watchBox.disabled = true;
        // Watching needs a saved playlist: save it first in the same click.
        if (!p && on && (await savePlaylist(b.url, b.plName))) p = savedPlaylist(b.url);
        if (p) await watchPlaylist(p, on);
        watchBox.disabled = false;
        b.paintPl();
      });
      b.paintPl = () => {
        const p = savedPlaylist(b.url);
        const music = hasMusicLibrary();
        saveBtn.replaceChildren(icon(p ? 'close' : 'queue'), p ? 'Remove saved playlist' : 'Save playlist');
        watchBox.checked = !!(p && p.watch);
        watchLabel.hidden = !music;
        plNote.textContent = !music ? (p ? 'Saved.' : '')
          : p && p.watch ? `Watching: new tracks are saved to the music library as Opus audio ${watchEvery()}.`
          : p ? 'Saved. Tick Watch for new to download new tracks automatically.'
          : `Watch for new saves the playlist and downloads new tracks to the music library ${watchEvery()}.`;
      };
      b.paintPl();
      plTools = h('div', { class: 'toolbar batch-tools' }, saveBtn, watchLabel, plNote);
    }

    b.items.forEach((_, i) => paintRow(i));
    const el = h('section', { class: 'card batch' },
      h('h2', null, icon(b.items.length > 1 ? 'queue' : 'link'), h('span', { class: 'batch-title' }, b.title),
        h('button', { class: 'btn ghost small', type: 'button', onclick: closeBatch, 'aria-label': 'Close list' }, icon('close'))),
      h('p', { class: 'batch-sub' }, b.sub, '. Download selected goes to the destination chosen above; Download as music saves audio to the music library with artist, title, album, year, genre and cover filled in.'),
      h('div', { class: 'toolbar batch-tools' },
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => setAll((it) => !haveIt(it)) }, 'Select new'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => setAll(() => true) }, 'Select all'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => setAll(() => false) }, 'Select none'),
        hideBtn,
        countEl),
      h('div', { class: 'toolbar batch-tools' }, destBtn, destHint),
      h('div', { class: 'toolbar batch-tools' }, musicBtn, fmtLabel),
      plTools,
      list);
    list.append(...rows);
    sync();
    return el;
  }

  function jobRow(j, withActions) {
    const pct = Number.isFinite(j.percent) ? Math.round(j.percent) : null;
    const where = j.channel && j.dest === 'elite' ? `${j.dest}/${j.channel}` : j.dest || '';
    const status =
      j.status === 'error' ? h('span', { class: 'err' }, j.error || 'Failed')
      : j.status === 'done' ? `Done ${ago(j.doneAt)}${where ? ' - ' + where : ''}`
      : j.status === 'scheduled' ? `Scheduled ${j.at ? new Date(j.at).toLocaleString() : ''}`
      : [j.phase || j.status, pct !== null ? ` ${pct} %` : '', j.speed ? ` - ${j.speed}` : '', j.eta ? ` - ${j.eta} left` : ''].join('');
    const src = thumbSrc(j.thumbnail);
    const acts = h('div', { class: 'acts' });
    if (withActions && ACTIVE.has(j.status)) {
      acts.append(h('button', { class: 'btn ghost small', onclick: () => post(`/api/jobs/${encodeURIComponent(j.id)}/cancel`).catch((e) => toast(e.message)) }, 'Cancel'));
    }
    // A general app refused it because nobody has classified the creator yet:
    // one click classifies this one item general by hand and sends it again.
    if (withActions && j.status === 'error' && / is a general app and the audience of .* is not classified/.test(j.error || '')) {
      acts.append(h('button', {
        class: 'btn small',
        title: 'Marks only this item as general (not the creator) and retries the job',
        onclick: (e) => {
          const btn = e.currentTarget; // currentTarget is gone once the promise settles
          const who = j.creator ? `"${j.creator}"` : 'this item';
          if (!confirm(`Classify this item from ${who} as general (OK for general apps) and send it again?`)) return;
          btn.disabled = true;
          jsonPost(`/api/jobs/${encodeURIComponent(j.id)}/classify-retry`, {})
            .then(() => { toast('Classified general - retrying'); return load(['review']).then(updateNav); })
            .catch((err) => { btn.disabled = false; toast(err.message); });
        },
      }, 'Classify general & retry'));
    }
    if (withActions && (j.status === 'error' || j.status === 'cancelled')) {
      acts.append(h('button', { class: 'btn small', onclick: () => post(`/api/jobs/${encodeURIComponent(j.id)}/retry`).then(() => toast('Retrying')).catch((e) => toast(e.message)) }, 'Retry'));
    }
    return h('div', { class: 'job' },
      src ? h('img', { class: 'thumb', src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'thumb' })) }) : h('div', { class: 'thumb' }),
      h('div', { style: 'min-width:0' },
        h('div', { class: 't' }, j.audienceHidden ? '18+ or unclassified item' : [j.creator, j.title].filter(Boolean).join(' - ') || 'Resolving link ...'),
        h('div', { class: 's' }, status),
        ACTIVE.has(j.status) && pct !== null ? h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })) : null),
      acts);
  }


  // --- Player routing --------------------------------------------------------
  // A video opens in its own app's player wherever it was clicked (Recently
  // downloaded, Media, a profile gallery, the Library). The server names the
  // player from the save channel (player-routing.js): `playerHref` when the
  // address already names the item, `playerResolve` when the clip id is the
  // app's and the hub must look it up first. The lookup only ever opens an
  // exact match (source id, or title and creator together); anything else
  // falls back to the media viewer the tile already points at.
  const normTitle = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // The app modules own their gateways (isolation S5): the hub only asks
  // them to resolve an item, and only in their native mode.
  async function resolveTikshortis(it) {
    return tikIsNative() && tikNative.resolveClip ? tikNative.resolveClip(it.sourceUrl, it.title, it.creator, it.playerSourceId) : null;
  }
  async function resolveAdshortis(it) {
    return adsIsNative() && adsNative.resolveClip ? adsNative.resolveClip(it.title, it.creator) : null;
  }
  async function resolveAdflix(it) {
    const d = await api('/api/hub/adflix').catch(() => null);
    const items = (d && d.items) || [];
    const hit = items.find((f) => f && ((it.filename && f.video && f.video.split('/').pop() === it.filename)
      || (normTitle(f.title) && normTitle(f.title) === normTitle(it.title)
        && (!it.creator || normTitle(f.studio) === normTitle(it.creator)))));
    return hit ? `#/adflix?open=${encodeURIComponent(hit.id)}` : null;
  }
  const PLAYER_RESOLVERS = { tikshortis: resolveTikshortis, adshortis: resolveAdshortis, adflix: resolveAdflix };
  // The click handler for a tile whose player needs a lookup: resolve, then
  // navigate; on any miss the tile's own media-viewer address is used.
  function playerClick(it, fallback) {
    if (!it.playerResolve || !PLAYER_RESOLVERS[it.playerResolve]) return null;
    return (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
      e.preventDefault();
      PLAYER_RESOLVERS[it.playerResolve](it)
        .catch(() => null)
        .then((href) => { location.hash = href || fallback; });
    };
  }

  // A tile opens the media viewer for its history entry. `query` is the Media
  // page's own filter, so next/previous in the viewer walks the same list.
  function tile(it, query) {
    const src = thumbSrc(it.thumbnail);
    const site = hostOf(it.sourceUrl);
    const q = new URLSearchParams(query || '');
    q.set('open', it.id);
    const fallback = `#/media?${q}`;
    return h('a', { class: `tile${src ? '' : ' no-thumb'}`, 'data-kind': it.kind || null, 'data-duration': it.duration ? clock(it.duration) : null, href: it.playerHref || fallback, onclick: playerClick(it, fallback), title: [it.creator, it.title].filter(Boolean).join(' - ') },
      src ? h('img', { src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg }) : null,
      site ? h('span', { class: 'chip site' }, site) : null,
      it.audience === 'adult' ? h('span', { class: 'chip adult aud' }, '18+') : null,
      it.kind === 'video' ? h('span', { class: 'play', 'aria-hidden': 'true' }, icon('play')) : null,
      h('span', { class: 'cap' }, it.title || it.filename || ''));
  }

  // /api/health sends tools as [{ name, version }]; the views look them up as
  // { ytdlp, ffmpeg, ... }. Accept both shapes.
  function toolVersions(hl) {
    const raw = hl && hl.tools;
    if (!raw) return {};
    if (!Array.isArray(raw)) return raw;
    const out = {};
    for (const t of raw) {
      if (t && t.name) out[String(t.name).replace(/-/g, '')] = t.version || (t.ok === false ? null : 'ok');
    }
    return out;
  }

  function healthRows() {
    const hl = state.health;
    if (!hl) return [h('li', { class: 'empty' }, 'Loading ...')];
    const tv = toolVersions(hl);
    const tool = (name, v) => h('li', null, h('span', { class: `dot ${v ? 'ok' : 'bad'}` }), name, h('span', { class: `v ${v ? 'ok-t' : 'bad-t'}` }, v || 'missing'));
    const badDests = (hl.dests || []).filter((d) => !d.exists || !d.writable || d.unreachable);
    const rows = [
      tool('yt-dlp', tv.ytdlp),
      tool('ffmpeg (conversion)', tv.ffmpeg),
      tool('gallery-dl', tv.gallerydl),
      h('li', null, h('span', { class: `dot ${badDests.length ? 'warn' : 'ok'}` }), 'Save locations',
        h('span', { class: `v ${badDests.length ? 'warn-t' : 'ok-t'}` }, badDests.length ? `${badDests.length} need attention` : 'all writable')),
      h('li', null, h('span', { class: `dot ${hl.retry && hl.retry.queued ? 'warn' : 'ok'}` }), 'Retry queue', h('span', { class: 'v' }, num(hl.retry && hl.retry.queued))),
      ...(hl.registry && hl.registry.damaged
        ? [h('li', null, h('span', { class: 'dot bad' }), 'Downloaded registry', h('span', { class: 'v bad-t' }, 'damaged - see health'))]
        : []),
    ];
    const st = state.summary && state.summary.storage;
    if (st && st.size) {
      const used = Math.round(((st.size - st.free) / st.size) * 100);
      rows.push(h('li', { style: 'display:block' },
        h('div', { style: 'display:flex;gap:10px;align-items:center' }, h('span', { class: `dot ${used > 90 ? 'bad' : used > 75 ? 'warn' : 'ok'}` }), 'Download storage', h('span', { class: 'v' }, `${used} %`)),
        h('div', { class: 'meter' }, h('i', { style: `width:${used}%` })),
        h('small', { style: 'color:var(--muted)' }, `${bytes(st.free)} free of ${bytes(st.size)}`)));
    }
    return rows;
  }

  // --- Views ---------------------------------------------------------------
  // P2 Dashboard Action Center: stat strip, Add, "Needs you" counters,
  // active queue and recently downloaded, one health line. The shaping is
  // dashboard.js; the Add form, job rows and tiles (with their player
  // routing) are the same builders as before.
  // --- Download history (P3c) ----------------------------------------------
  // Classic's Downloads tab in the Queue page: delete one, clear all,
  // download again, sort, type/failed filters, mark downloaded. The list
  // is the general-view history the hub already loads (the server filters
  // it by audience); the full list, 18+ entries included and labelled,
  // belongs to the Queue's 18+ view and is dropped when that view closes
  // (setQueueAdult). The card element is cached like the Add form and the
  // batch list, so live job repaints keep the filter and search text.
  let historyAdult = null;
  let historyCardCache = null;
  function historyCard() {
    if (historyCardCache) {
      historyCardCache.paint();
      return historyCardCache.el;
    }
    const ui = { filter: 'all', sort: 'new', q: '' };
    const list = h('div', { class: 'jobs' });
    const count = h('span', { class: 'batch-count' });
    const search = h('input', {
      class: 'field hist-search', type: 'search', placeholder: 'Search history',
      'aria-label': 'Search history', autocomplete: 'off',
    });
    search.addEventListener('input', () => { ui.q = search.value; paint(); });
    const filterBtns = DL.HISTORY_FILTERS.map((f) => h('button', {
      class: 'btn ghost small', type: 'button', 'data-filter': f.id,
      onclick: () => { ui.filter = f.id; paint(); },
    }, f.label));
    const sortBtn = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: () => { ui.sort = ui.sort === 'new' ? 'old' : 'new'; paint(); },
    }, 'Newest first');
    const clearBtn = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: async () => {
        if (!confirm('Clear the entire download list?')) return;
        try {
          await post('/api/history/delete');
          state.history = [];
          historyAdult = queueAdult ? [] : null;
          load(['media', 'summary']);
          paint();
          toast('Download list cleared');
        } catch (err) { toast(err.message); }
      },
    }, 'Clear all');
    const refreshBtn = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: async () => {
        await load(['history']);
        if (queueAdult) await loadHistoryAdult();
        paint();
      },
    }, 'Refresh');

    async function loadHistoryAdult() {
      try {
        const d = await api(adultParam('/api/history'));
        historyAdult = d.items || [];
      } catch { historyAdult = []; }
    }

    function paint() {
      for (const b of filterBtns) b.classList.toggle('on', b.dataset.filter === ui.filter);
      sortBtn.textContent = ui.sort === 'new' ? 'Newest first' : 'Oldest first';
      const items = queueAdult ? historyAdult : state.history;
      if (queueAdult && historyAdult === null) {
        list.replaceChildren(h('p', { class: 'empty' }, 'Loading ...'));
        loadHistoryAdult().then(() => { if (queueAdult) paint(); });
        return;
      }
      const rows = DL.historyRows(items || [], ui);
      count.textContent = items
        ? `${num(rows.length)} of ${num(items.length)}${queueAdult ? ' (18+ view: full list)' : ''}`
        : 'Loading ...';
      if (!rows.length) {
        list.replaceChildren(h('p', { class: 'empty' }, items && items.length ? 'Nothing matches.' : 'No downloads yet.'));
        return;
      }
      list.replaceChildren(...rows.map((r) => {
        const src = thumbSrc(r.thumbnail);
        const acts = h('div', { class: 'acts' });
        if (r.sourceUrl) {
          acts.append(h('button', {
            class: 'btn ghost small', type: 'button', title: 'Download again',
            onclick: () => {
              // Back through the Add form, so destination, classification
              // and the advanced sheet are the owner's choice again.
              location.hash = '#/download';
              requestAnimationFrame(() => {
                const input = document.querySelector('.grab-input');
                if (input) {
                  input.value = r.sourceUrl;
                  input.dispatchEvent(new Event('input'));
                  input.focus();
                }
              });
            },
          }, 'Download again'));
          acts.append(h('button', {
            class: 'btn ghost small', type: 'button', title: 'Mark as downloaded (already have it)',
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                await post(`/api/downloaded/mark?url=${encodeURIComponent(r.sourceUrl)}`);
                toast('Marked as downloaded');
              } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
            },
          }, 'Mark downloaded'));
        }
        acts.append(h('button', {
          class: 'btn ghost small', type: 'button', 'aria-label': `Remove ${r.title} from the list`,
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await post(`/api/history/delete?id=${encodeURIComponent(r.id)}`);
              if (state.history) state.history = state.history.filter((it) => String(it.id) !== r.id);
              if (historyAdult) historyAdult = historyAdult.filter((it) => String(it.id) !== r.id);
              paint();
            } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
          },
        }, icon('close')));
        return h('div', { class: 'job hist-row' },
          src ? h('img', { class: 'thumb', src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'thumb' })) }) : h('div', { class: 'thumb' }),
          h('div', { style: 'min-width:0' },
            h('div', { class: 't' }, r.title),
            h('div', { class: 's' },
              [r.channel || null, r.creator, r.where, r.time ? ago(r.time) : null].filter(Boolean).join(' · '),
              r.adult ? h('span', { class: 'chip adult aud' }, '18+') : null),
            r.error ? h('div', { class: 's err' }, r.error) : null),
          acts);
      }));
    }

    const el = card('Download history', 'queue', null,
      h('p', { class: 'batch-sub' }, 'The latest downloads, newest first. Removing an entry only removes it from this list - the file and the downloaded mark stay.'),
      h('div', { class: 'toolbar batch-tools' }, filterBtns, sortBtn, search, count),
      h('div', { class: 'toolbar batch-tools' }, refreshBtn, clearBtn),
      list);
    historyCardCache = { el, paint };
    paint();
    return el;
  }

  // --- Site search (P3c) -----------------------------------------------------
  // Classic's plain-words search: yt-dlp's ytsearch over the supported
  // sites (/api/search). A result queues through the same Add-form
  // destination, classification and advanced sheet as a pasted link; the
  // 18+ destination still needs its confirmation under the form.
  let searchCardCache = null;
  function siteSearchCard() {
    if (searchCardCache) return searchCardCache;
    const input = h('input', {
      class: 'field', type: 'search', placeholder: 'Search videos by words (YouTube via yt-dlp)',
      'aria-label': 'Search videos', autocomplete: 'off',
    });
    const results = h('div', { class: 'jobs' });
    const button = h('button', { class: 'btn small', type: 'submit' }, 'Search');
    const form = h('form', {
      class: 'site-search',
      onsubmit: async (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q) return toast('Type what to search for first');
        button.disabled = true;
        results.replaceChildren(h('p', { class: 'empty' }, 'Searching ...'));
        try {
          const d = await api(`/api/search?q=${encodeURIComponent(q)}`);
          const rows = DL.searchRows(d.results);
          if (!rows.length) {
            results.replaceChildren(h('p', { class: 'empty' }, `No results for "${q}".`));
            return;
          }
          results.replaceChildren(...rows.map((r) => {
            const src = thumbSrc(r.thumbnail);
            const meta = [
              r.duration ? clock(r.duration) : null,
              r.channel,
              r.views !== null ? `${num(r.views)} views` : null,
            ].filter(Boolean).join(' · ');
            return h('div', { class: 'job' },
              src ? h('img', { class: 'thumb', src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: (ev) => ev.currentTarget.replaceWith(h('div', { class: 'thumb' })) }) : h('div', { class: 'thumb' }),
              h('div', { style: 'min-width:0' },
                h('div', { class: 't' }, r.title),
                h('div', { class: 's' }, meta)),
              h('div', { class: 'acts' },
                h('button', {
                  class: 'btn small', type: 'button',
                  onclick: async (ev) => {
                    const ctl = grabCtl;
                    if (!ctl) return toast('The Add form is not ready yet');
                    const dest = ctl.dests.find((x) => x.value === ctl.select.value) || ctl.dests[0];
                    if (dest.adult && !ctl.adultBox.checked) return toast('Confirm that this link is 18+ content first');
                    const adv = ctl.sheet ? ctl.sheet.paramsFor(dest.value, false) : { params: {} };
                    if (adv.error) return toast(adv.error);
                    const query = new URLSearchParams({ url: r.url, device: '0', ...dest.q });
                    if (dest.shorts && ctl.webBox.checked) query.set('web', '1');
                    if (ctl.wantsSubFile(dest)) query.set('subfile', '1');
                    if (!ctl.classify.hidden && ctl.classify.value) query.set('classify', ctl.classify.value);
                    for (const [k, v] of Object.entries(adv.params)) query.set(k, v);
                    if (adv.params.sections || adv.params.split) query.delete('route');
                    ev.currentTarget.disabled = true;
                    try {
                      const started = await api(`/api/jobs/start?${query}`);
                      rememberDeliverKey(started);
                      connectStream();
                      toast(started.scheduled ? `Scheduled for ${dest.label}` : `Queued for ${dest.label}`);
                    } catch (err) {
                      toast(err.message);
                      ev.currentTarget.disabled = false;
                    }
                  },
                }, icon('download'), 'Download')));
          }));
        } catch (err) {
          results.replaceChildren(h('p', { class: 'err' }, err.message));
        } finally {
          button.disabled = false;
        }
      },
    }, input, button);
    searchCardCache = card('Search sites', 'sites', null,
      h('p', { class: 'batch-sub' }, 'Plain words search the supported sites, like the classic view. Results download to the destination chosen above.'),
      form, results);
    return searchCardCache;
  }

  function viewDashboard() {
    const active = activeJobs();
    const recent = (state.media || []).slice(0, 6);
    const needs = DASH.counterCards(state.counters);
    const health = DASH.healthLine(state.health, state.summary);
    const stripItem = (item) => h('a', { class: `strip-item${item.key === 'free' ? ' strip-free' : ''}`, href: item.href },
      h('b', null, item.key === 'free'
        ? (item.freeBytes === null ? '—' : bytes(item.freeBytes))
        : (item.value === null ? '—' : num(item.value))),
      ` ${item.label}`,
      item.extra ? h('span', { class: 'up' }, ` ${item.extra}`) : null);
    const needCard = (c) => h('a', { class: `need need-${c.state}`, href: c.href },
      h('span', { class: 'need-n' }, c.state === 'hot' || c.state === 'clear' ? num(c.value) : c.valueText),
      h('span', { class: 'need-t' }, c.label),
      h('span', { class: 'need-d' }, c.text),
      h('span', { class: 'need-a' }, `${c.action} →`));
    return [
      h('h1', null, 'Welcome back'),
      h('p', { class: 'lead' }, `${seriesLabel()} - one place to download, sort, convert and hand media to your apps.`),
      h('div', { class: 'dash' },
        h('div', { class: 'stat-strip' }, DASH.statStrip(state.summary).map(stripItem)),
        grabForm({ big: false }),
        h('section', { class: 'needs-wrap', 'aria-label': 'Needs you' },
          h('h2', { class: 'dash-h' }, 'Needs you',
            needs.allClear ? h('span', { class: 'all-clear' }, 'All clear') : null),
          needs.allClear
            ? h('p', { class: 'all-clear-line' }, 'Nothing needs you right now.')
            : null,
          h('div', { class: 'needs' }, needs.cards.map(needCard))),
        h('div', { class: 'dash-grid' },
          card(`Active queue (${active.length})`, 'queue', { href: '#/queue', label: 'Show all' },
            active.length
              ? h('div', { class: 'jobs' }, active.slice(0, 4).map((j) => jobRow(j, true)))
              : h('p', { class: 'empty queue-empty' }, 'Nothing downloading right now.')),
          card('Recently downloaded', 'media', { href: '#/media', label: 'Show all' },
            recent.length ? h('div', { class: 'tiles' }, recent.map((it) => tile(it))) : h('p', { class: 'empty' }, state.media ? 'No downloads in the history yet.' : 'Loading ...'))),
        h('p', { class: 'health-line' },
          h('span', { class: `dot ${health.tone === 'ok' ? 'ok' : health.tone === 'warn' ? 'warn' : health.tone === 'bad' ? 'bad' : ''}` }),
          health.parts.join(' · '),
          ' · ',
          h('a', { href: health.href }, health.linkLabel))),
    ];
  }

  function viewDownload() {
    return [
      h('h1', null, 'Download'),
      h('p', { class: 'lead' }, 'Paste one link, many links at once, or a profile, channel or playlist, and choose where it goes. A profile or playlist opens as a list to pick from, and music can be saved as tagged audio. Advanced options (formats, SponsorBlock, cuts, scheduling, extra yt-dlp arguments) are under the form.'),
      grabForm({ big: true }),
      batch ? [h('div', { style: 'height:18px' }), batch.el] : null,
      h('div', { style: 'height:18px' }),
      siteSearchCard(),
      state.playlists && state.playlists.length ? [h('div', { style: 'height:18px' }), savedPlaylistsCard()] : null,
      h('div', { style: 'height:18px' }),
      card('Supported sources in use', 'sites', null,
        state.summary && state.summary.sites.length
          ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'Source'), h('th', { class: 'num' }, 'Files'))),
            h('tbody', null, state.summary.sites.map((s) => h('tr', null, h('td', null, s.site), h('td', { class: 'num' }, num(s.count))))))
          : h('p', { class: 'empty' }, 'Nothing downloaded yet.')),
    ];
  }

  function savedPlaylistsCard() {
    const music = hasMusicLibrary();
    const rows = state.playlists.map((p) => {
      const row = DL.playlistRow(p);
      const watch = h('input', { type: 'checkbox', checked: !!p.watch, 'aria-label': `Watch ${p.name} for new tracks` });
      watch.addEventListener('change', async () => {
        watch.disabled = true;
        if (!(await watchPlaylist(p, watch.checked))) watch.checked = !watch.checked;
        watch.disabled = false;
      });
      const bits = [
        p.watch ? 'watching' : 'not watched',
        `to ${row.libLabel.toLowerCase()}`,
        row.lastChecked ? `checked ${ago(row.lastChecked)}` : null,
        row.lastQueued ? `${num(row.lastQueued)} queued last time` : null,
        row.exhausted ? `${num(row.exhausted)} skipped after repeated failures` : null,
        row.lastError ? `last check failed: ${row.lastError}` : null,
      ].filter(Boolean).join(' - ');
      return h('div', { class: 'job pl-row' },
        h('div', { style: 'min-width:0' },
          h('div', { class: 't' }, p.name),
          h('div', { class: `s${p.lastError ? ' err' : ''}` }, bits)),
        h('div', { class: 'acts' },
          h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => openSavedPlaylist(p, e.currentTarget) }, 'Open'),
          music ? h('button', {
            class: 'btn ghost small', type: 'button',
            title: 'Target music library - tap to switch',
            onclick: () => playlistLib(p, row.nextLib),
          }, row.libLabel) : null,
          row.exhausted ? h('button', {
            class: 'btn ghost small', type: 'button',
            title: `${row.exhausted} track(s) skipped after repeated failures - tap to try them again`,
            onclick: () => clearPlaylistFailures(p),
          }, `${num(row.exhausted)} skipped - retry`) : null,
          music ? h('label', { class: 'batch-watch' }, watch, h('span', null, 'Watch')) : null,
          h('button', { class: 'btn ghost small', type: 'button', 'aria-label': `Remove ${p.name}`, onclick: () => deletePlaylist(p) }, icon('close'))));
    });
    return card('Saved playlists', 'audio', null,
      h('p', { class: 'batch-sub' }, music
        ? `Watched playlists are checked ${watchEvery()}; new tracks are saved to the music library as Opus audio.`
        : 'There is no music library on this server, so playlists cannot be watched here.'),
      h('div', { class: 'jobs' }, rows));
  }

  // --- Music library (P3d) -------------------------------------------------
  // Classic's music log in the Hub: browse/search both Navidrome libraries
  // (main/kids), status filters, newest/oldest, rescan, tick off, retag/
  // rename in place and download again - all on the existing /api/music*
  // endpoints, no new backend. The shaping is entry.js; the saved-playlist
  // card from the Download page is reused below the list, not duplicated.
  // Music is general-audience library data (the kids library is a separate
  // Navidrome, not an audience view); nothing here asks for 18+ data.
  let musicCardCache = null;
  function musicCard() {
    if (musicCardCache) {
      musicCardCache.paint();
      return musicCardCache.el;
    }
    const ui = { q: '', lib: '', status: '', sort: 'new' };
    let data = null;
    let loadToken = 0;
    let searchTimer = null;
    let editing = null; // the log row being retagged, or null

    const list = h('div', { class: 'jobs' });
    const note = h('p', { class: 'batch-sub music-note' }, 'Loading ...');
    const editBox = h('div', { class: 'music-edit', hidden: true });
    const search = h('input', {
      class: 'field hist-search', type: 'search', placeholder: 'Search title, artist, album, genre',
      'aria-label': 'Search the music library', autocomplete: 'off',
    });
    search.addEventListener('input', () => {
      ui.q = search.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadMusic, 200);
    });
    const libBtn = h('button', {
      class: 'btn ghost small', type: 'button', title: 'Which library to show - tap to switch',
      onclick: () => { ui.lib = ENTRY.nextLib(ui.lib); loadMusic(); },
    }, ENTRY.libLabel(''));
    const statusBtn = h('button', {
      class: 'btn ghost small', type: 'button', title: 'Tidy-up status - tap to switch',
      onclick: () => { ui.status = ENTRY.nextStatus(ui.status); paint(); loadMusic(); },
    }, ENTRY.statusLabel('', 0));
    const sortBtn = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: () => { ui.sort = ui.sort === 'new' ? 'old' : 'new'; loadMusic(); },
    }, 'Newest first');
    const scanBtn = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: async () => {
        scanBtn.disabled = true;
        scanBtn.textContent = 'Scanning...';
        try {
          const d = await post('/api/music/scan');
          toast(`${num(d.added || 0)} new, ${num(d.missing || 0)} missing, ${num(d.total || 0)} tracks`);
        } catch (err) { toast(err.message); }
        scanBtn.disabled = false;
        scanBtn.textContent = 'Rescan libraries';
        loadMusic();
      },
    }, 'Rescan libraries');
    const refreshBtn = h('button', { class: 'btn ghost small', type: 'button', onclick: () => loadMusic() }, 'Refresh');

    async function loadMusic() {
      const token = ++loadToken;
      try {
        const d = await api(`/api/music?${new URLSearchParams(ENTRY.musicQuery(ui))}`);
        if (token !== loadToken) return;
        data = d;
        paint();
      } catch (err) {
        if (token === loadToken) toast(err.message || 'Could not load the music log');
      }
    }

    // Retag/rename form for one track (Classic's edit sheet): the same tag
    // fields as a Navidrome download, applied to the file on disk. The
    // metadata lookup and genre picker reuse the P3c endpoints; the
    // description box reads the file's own text or the source page.
    function paintEdit() {
      if (!editing) {
        editBox.hidden = true;
        editBox.replaceChildren();
        return;
      }
      const track = editing;
      const fields = ENTRY.trackEditFields(track);
      const inputs = {};
      const text = (key, label, placeholder) => {
        const input = h('input', { class: 'field', type: 'text', autocomplete: 'off', placeholder: placeholder || null, 'aria-label': label });
        input.value = fields[key];
        input.addEventListener('input', () => { fields[key] = input.value; });
        inputs[key] = input;
        return h('label', { class: 'adv-field' }, h('span', { class: 'adv-label' }, label), input);
      };
      const releaseSel = h('select', { class: 'field', 'aria-label': 'Release type' },
        [['album', 'Album'], ['single', 'Single'], ['ep', 'EP']]
          .map(([v, l]) => h('option', { value: v, selected: v === fields.release }, l)));
      const albumField = text('album', 'Album');
      const trackField = text('track', 'Track number on the album', 'e.g. 7 (blank = unknown, filed as 00)');
      releaseSel.addEventListener('change', () => {
        fields.release = releaseSel.value;
        albumField.hidden = fields.release === 'single';
        trackField.hidden = fields.release === 'single';
      });
      albumField.hidden = fields.release === 'single';
      trackField.hidden = fields.release === 'single';
      const libSel = h('select', { class: 'field', 'aria-label': 'Music library' },
        [['main', 'My music'], ['kids', 'Kids library']]
          .map(([v, l]) => h('option', { value: v, selected: v === fields.lib }, l)));
      libSel.addEventListener('change', () => { fields.lib = libSel.value; });

      const desc = h('details', { class: 'adv-desc', hidden: true },
        h('summary', null, 'Description'), h('pre', null, 'Loading...'));
      api(`/api/music/description?id=${encodeURIComponent(track.id)}`).then((d) => {
        if (editing !== track) return;
        const body = String(d.description || '').trim();
        if (!body) return;
        desc.hidden = false;
        desc.querySelector('summary').textContent = d.from === 'file'
          ? 'Description (from the file)'
          : 'Source description (real title often hides here)';
        desc.querySelector('pre').textContent = body;
      }).catch(() => { /* no description box then */ });

      const lookupBtn = h('button', {
        class: 'btn ghost small', type: 'button',
        onclick: async () => {
          const p = new URLSearchParams();
          if (fields.artists.trim()) p.set('artist', fields.artists.trim());
          if (fields.title.trim()) p.set('title', fields.title.trim());
          if (![...p.keys()].length) return toast('Type a song title or artist first');
          lookupBtn.disabled = true;
          try {
            const d = await api(`/api/music-meta?${p}`);
            const c = d.best;
            if (!c) return toast('No metadata match');
            // Classic: the lookup only fills what is still empty here.
            const setEmpty = (key, v) => {
              if (v && !String(fields[key] || '').trim()) {
                fields[key] = v;
                if (inputs[key]) inputs[key].value = v;
              }
            };
            setEmpty('title', c.title);
            setEmpty('artists', (c.artists || []).join(', '));
            setEmpty('album', c.album);
            setEmpty('track', c.track ? String(c.track) : '');
            setEmpty('date', c.date || '');
            setEmpty('genres', (c.genres || []).join(', '));
            if (Array.isArray(d.tagGenres) && d.tagGenres.length) setEmpty('genres', d.tagGenres.join(', '));
            toast('Metadata filled in - check before saving');
          } catch (err) { toast(err.message); } finally { lookupBtn.disabled = false; }
        },
      }, 'Look up metadata (iTunes + Deezer + SoundCloud)');

      const genreBox = h('div', { class: 'adv-genres', hidden: true });
      let genresLoaded = false;
      const genreBtn = h('button', {
        class: 'btn ghost small', type: 'button',
        onclick: async () => {
          genreBox.hidden = !genreBox.hidden;
          genreBtn.textContent = genreBox.hidden ? 'Pick genres from list' : 'Hide genre list';
          if (genreBox.hidden || genresLoaded) return;
          genresLoaded = true;
          genreBox.replaceChildren(h('span', { class: 'adv-hint' }, 'Loading...'));
          try {
            const d = await api('/api/genres');
            const vocab = d.genres || [];
            const paintGenres = () => {
              const chosen = fields.genres.toLowerCase();
              genreBox.replaceChildren(...(vocab.length
                ? vocab.map((g) => h('button', {
                  class: `chip adv-genre${chosen.includes(g.name.toLowerCase()) ? ' on' : ''}`, type: 'button',
                  onclick: () => {
                    const parts = fields.genres.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
                    const at = parts.findIndex((x) => x.toLowerCase() === g.name.toLowerCase());
                    if (at >= 0) parts.splice(at, 1); else parts.push(g.name);
                    fields.genres = parts.join(', ');
                    inputs.genres.value = fields.genres;
                    paintGenres();
                  },
                }, g.name, g.count ? h('span', { class: 'adv-hint' }, ` ${g.count}`) : null))
                : [h('span', { class: 'adv-hint' }, 'No genres yet - the ones you type here show up in this list.')]));
            };
            paintGenres();
          } catch { genreBox.replaceChildren(h('span', { class: 'adv-hint' }, 'Could not load genres')); }
        },
      }, 'Pick genres from list');

      const saveBtn = h('button', {
        class: 'btn small', type: 'button',
        onclick: async () => {
          saveBtn.disabled = true;
          try {
            const d = await api('/api/music/edit', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(ENTRY.musicEditPayload(track, fields)),
            });
            toast(d.moved ? 'Retagged and renamed' : 'Tags updated');
            editing = null;
            paintEdit();
            loadMusic();
          } catch (err) {
            toast(err.message || 'Could not save the changes');
            saveBtn.disabled = false;
          }
        },
      }, 'Save changes');
      const cancelBtn = h('button', {
        class: 'btn ghost small', type: 'button',
        onclick: () => { editing = null; paintEdit(); },
      }, 'Cancel');

      editBox.hidden = false;
      editBox.replaceChildren(
        h('h3', { class: 'music-edit-h' }, `Edit track - ${track.file || track.title || ''}`),
        h('p', { class: 'adv-hint' }, 'The file is retagged and re-filed in place - nothing is downloaded. Moving between My music and Kids moves the file.'),
        h('div', { class: 'adv-grid' },
          text('title', 'Song title'),
          text('artists', 'Artists / group (comma-separated)', 'Artist 1, Artist 2'),
          h('label', { class: 'adv-field' }, h('span', { class: 'adv-label' }, 'Release type'), releaseSel),
          albumField,
          trackField,
          text('date', 'Release date', 'YYYY or YYYY-MM-DD'),
          text('genres', 'Genres (commas, spaces or #hashtags)', '#neurofunk #dnb'),
          h('label', { class: 'adv-field' }, h('span', { class: 'adv-label' }, 'Music library'), libSel)),
        desc,
        h('div', { class: 'adv-pair' }, lookupBtn, genreBtn),
        genreBox,
        h('div', { class: 'adv-pair' }, saveBtn, cancelBtn));
      editBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function paint() {
      libBtn.textContent = ENTRY.libLabel(ui.lib);
      libBtn.classList.toggle('on', !!ui.lib);
      statusBtn.textContent = ENTRY.statusLabel(ui.status, data && data.missing);
      statusBtn.classList.toggle('on', !!ui.status);
      sortBtn.textContent = ui.sort === 'new' ? 'Newest first' : 'Oldest first';
      if (!data) {
        note.textContent = 'Loading ...';
        list.replaceChildren(h('p', { class: 'empty' }, 'Loading ...'));
        return;
      }
      const rows = ENTRY.musicRows(data.items);
      const scanned = data.lastScan ? `last scan ${ago(data.lastScan)}` : 'not scanned yet';
      note.textContent = `${ENTRY.musicNote(data, rows.length)} · ${data.scanning ? 'scanning...' : scanned}`;
      if (!rows.length) {
        list.replaceChildren(h('p', { class: 'empty' }, ui.q ? 'No matching tracks.' : 'No music saved yet.'));
        return;
      }
      list.replaceChildren(...rows.map((r) => {
        const acts = h('div', { class: 'acts' },
          h('button', {
            class: `btn ghost small${r.done ? ' on' : ''}`, type: 'button',
            title: r.done ? 'Ticked off - tap to undo' : 'Tick off as done',
            'aria-label': `${r.done ? 'Untick' : 'Tick off'} ${r.title}`,
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                await api('/api/music/done', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ id: r.id, done: !r.done }),
                });
                loadMusic();
              } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
            },
          }, r.done ? 'Ticked off' : 'Tick off'),
          r.canEdit ? h('button', {
            class: 'btn ghost small', type: 'button', title: 'Edit tags and file name',
            onclick: () => { editing = r.track; paintEdit(); },
          }, 'Edit tags') : null,
          r.sourceUrl ? h('button', {
            class: 'btn ghost small', type: 'button', title: 'Download again',
            onclick: () => {
              location.hash = '#/download';
              requestAnimationFrame(() => {
                const input = document.querySelector('.grab-input');
                if (input) {
                  input.value = r.sourceUrl;
                  input.dispatchEvent(new Event('input'));
                  input.focus();
                }
              });
            },
          }, 'Download again') : null);
        return h('div', { class: `job hist-row music-row${r.missing ? ' music-missing' : ''}` },
          r.cover
            ? h('img', { class: 'thumb', src: r.cover, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'thumb' })) })
            : h('div', { class: 'thumb' }),
          h('div', { style: 'min-width:0' },
            h('div', { class: 't' }, r.sourceUrl
              ? h('a', { href: r.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, r.title)
              : r.title),
            h('div', { class: 's' },
              h('span', { class: 'chip' }, r.libBadge), ' ',
              r.editedAt ? h('span', { class: 'chip' }, `edited ${ago(r.editedAt)}`) : null,
              [r.meta || null, r.time ? ago(r.time) : null].filter(Boolean).join(' · ')),
            r.missing ? h('div', { class: 's err' }, 'File is no longer in the library') : null),
          acts);
      }));
    }

    const el = card('Music library', 'audio', null,
      h('p', { class: 'batch-sub' }, 'Every track in the Navidrome libraries. Search, rescan, tick tracks off, or retag and rename a file in place.'),
      h('div', { class: 'toolbar batch-tools' }, search, libBtn, statusBtn, sortBtn),
      h('div', { class: 'toolbar batch-tools' }, scanBtn, refreshBtn),
      note,
      editBox,
      list);
    musicCardCache = { el, paint };
    paint();
    loadMusic();
    return el;
  }

  function viewMusic(params, r) {
    // 3.1.4: the player sections live in audio.js; the old music log
    // (main/kids, retag, rescan, saved download playlists) stays as its
    // Library log tab so nothing from Classic parity is lost.
    const logView = () => [
      h('h1', null, 'Music'),
      h('div', { class: 'toolbar audio-tabs', role: 'navigation' },
        h('a', { class: 'btn small ghost', href: '#/music' }, 'Home'),
        h('a', { class: 'btn small', href: '#/music/log', 'aria-current': 'page' }, 'Library log')),
      h('p', { class: 'lead' }, 'The music log: main and kids libraries, tag editing and rescans. Saved playlists below feed the same libraries.'),
      musicCard(),
      state.playlists && state.playlists.length ? [h('div', { style: 'height:18px' }), savedPlaylistsCard()] : null,
    ];
    if (!AUDIO) return logView();
    return AUDIO.viewMusic(r, () => render(false), logView);
  }
  function viewBooks(params, r) {
    if (!AUDIO) return [h('h1', null, 'Audiobooks & Stories'), h('p', { class: 'empty' }, 'Player module did not load.')];
    return AUDIO.viewBooks(r, () => render(false));
  }

  function viewQueue() {
    const jobs = allJobs();
    const finished = jobs.filter((j) => !ACTIVE.has(j.status));
    return [
      h('h1', null, 'Queue & jobs'),
      h('p', { class: 'lead' }, `${activeJobs().length} active, ${finished.length} finished in this session. Status is live.`
        + (queueAdult ? ' Showing 18+ and unclassified jobs in full until you leave this page.' : '')),
      h('div', { class: 'toolbar' },
        queueAdult
          ? h('button', { class: 'btn danger', type: 'button', onclick: () => setQueueAdult(false) }, 'Hide 18+')
          : h('button', { class: 'btn ghost', type: 'button', title: 'Show the titles and pictures of 18+ and unclassified jobs', onclick: () => {
            if (confirm('Show 18+ and unclassified jobs in full? They are hidden again when you leave the Queue page.')) setQueueAdult(true);
          } }, 'Show 18+'),
        h('button', { class: 'btn ghost', disabled: !finished.length, onclick: () => post('/api/jobs/clear').then(() => load(['jobs'])).then(() => render(false)).catch((e) => toast(e.message)) }, 'Clear finished')),
      jobs.length ? h('div', { class: 'jobs' }, jobs.map((j) => jobRow(j, true))) : h('p', { class: 'empty' }, 'No jobs since the server started.'),
      h('div', { style: 'height:18px' }),
      historyCard(),
    ];
  }

  // The Media page's list for a set of filters. The viewer steps through the
  // same list, so next/previous never leaves the audience or kind on screen.
  function mediaList(params) {
    const kind = params.get('kind') || '';
    const aud = params.get('aud') || '';
    const q = (params.get('q') || '').toLowerCase();
    const profile = Number(params.get('profile')) || 0;
    return (mediaSource() || [])
      .filter((it) => !profile || it.profileId === profile)
      .filter((it) => !kind || it.kind === kind)
      .filter((it) => !aud || it.audience === aud)
      .filter((it) => !q || [it.creator, it.title, it.filename].join(' ').toLowerCase().includes(q));
  }

  // With no audience chosen the page shows each audience in a section of its
  // own, so 18+ never sits between general items. Anything not classified as
  // general or adult gets its own section rather than joining General.
  const MEDIA_GROUPS = [['general', 'General'], ['adult', '18+'], ['unknown', 'Unclassified']];
  const mediaGroup = (it) => (it.audience === 'adult' || it.audience === 'general' ? it.audience : 'unknown');

  // A no-file entry: the error it failed with, and, when its item has been
  // classified general by hand since, a button that sends it again.
  function missState(it) {
    if (!it.resend) return h('div', { class: 'bad-t' }, it.error || 'No file was saved.');
    const button = h('button', {
      class: 'btn small',
      onclick: () => {
        button.disabled = true;
        jsonPost(`/api/hub/media/${encodeURIComponent(it.id)}/resend`, {})
          .then(() => { connectStream(); toast(`Sending again to ${it.app}`); })
          .catch((err) => { button.disabled = false; toast(err.message); });
      },
    }, `Send again to ${it.app}`);
    return h('div', null,
      h('div', { class: 'muted small' }, `${it.app} refused it as unclassified. It has been classified general by hand since, but not sent again.`),
      button);
  }

  let mediaAdultLoading = false;
  function viewMedia(params) {
    const kind = params.get('kind') || '';
    const aud = params.get('aud') || '';
    const q = (params.get('q') || '').toLowerCase();
    // History entries without a file are refused or failed attempts, not media.
    // They stay out of the grid, but the newest ones are named above it so the
    // latest download never just goes missing.
    const adultView = ADULT_AUDS.includes(aud);
    const pid = Number(params.get('profile')) || 0;
    const pm = state.profileMedia;
    if (pid && !(pm && pm.pid === pid && pm.adult === adultView)) {
      loadProfileMedia(pid).then(() => { if (route().id === 'media') render(false); });
    }
    if (!adultView) {
      state.mediaAdult = null;
      state.mediaAdultMisses = null;
    } else if (!state.mediaAdult && !mediaAdultLoading) {
      // Media is not a live page, so it is drawn again once the list is here.
      mediaAdultLoading = true;
      const gen = audienceGen;
      load(['mediaAdult']).then(() => {
        mediaAdultLoading = false;
        // An answer dropped for a newer classification is asked for again.
        if (!state.mediaAdult && gen === audienceGen) state.mediaAdult = [];
        if (inAdultView()) render(false);
      });
    }
    const misses = (adultView ? state.mediaAdultMisses : state.mediaMisses) || [];
    const items = mediaList(params);
    const query = new URLSearchParams(params);
    query.delete('open');
    const withParam = (k, v) => {
      const n = new URLSearchParams(query);
      if (v) n.set(k, v);
      else n.delete(k);
      return `#/media${n.toString() ? '?' + n : ''}`;
    };
    const tab = (k, label) => h('a', { class: `btn small ${kind === k ? '' : 'ghost'}`, href: withParam('kind', k) }, label);
    const audSelect = h('select', {
      class: 'field small',
      'aria-label': 'Audience',
      onchange: (e) => { location.hash = withParam('aud', e.currentTarget.value); },
    },
    [['', 'General'], ['adult', '18+'], ['unknown', 'Unclassified']]
      .map(([v, label]) => h('option', { value: v, selected: v === aud }, label)));
    return [
      h('h1', null, 'Media'),
      h('p', { class: 'lead' }, 'The latest downloads from the history log. Click one to play or view it here.'),
      h('div', { class: 'toolbar' }, tab('', 'All'), tab('video', 'Videos'), tab('image', 'Images'), tab('audio', 'Audio'), audSelect,
        q ? h('span', { class: 'chip' }, `Search: ${q}`) : null),
      misses.length
        ? h('div', { class: 'note warn-note' },
            h('strong', null, misses.length === 1 ? 'The newest download has no file:' : `The ${misses.length} newest downloads have no file:`),
            h('ul', null, misses.map((it) => h('li', null,
              h('span', null, [it.creator, it.title].filter(Boolean).join(' - ') || it.sourceUrl || 'Unknown item'),
              ' ', h('span', { class: 'muted' }, `(${ago(it.time)})`),
              missState(it)))))
        : null,
      !items.length
        ? h('p', { class: 'empty' }, mediaSource() ? 'Nothing matches.' : 'Loading ...')
        : aud
          ? h('div', { class: 'media-grid' }, items.map((it) => tile(it, query)))
          : h('div', { class: 'media-sections' }, MEDIA_GROUPS.map(([g, label]) => {
            const part = items.filter((it) => mediaGroup(it) === g);
            return part.length
              ? h('section', { class: `media-section aud-${g}` },
                h('h2', null, label, ' ', h('span', { class: 'muted' }, `(${part.length})`)),
                h('div', { class: 'media-grid' }, part.map((it) => tile(it, query))))
              : null;
          })),
    ];
  }

  // --- Library (Grabbit 2.1) ---------------------------------------------------
  // Media, Categories and Profiles as collapsible trees over items.db. Every
  // request names its scope; the 18+ scope is opened on purpose each visit and
  // is never remembered across reloads. Nothing here moves or copies a file.
  const LIB_MODES = [['media', 'Media'], ['categories', 'Categories'], ['profiles', 'Profiles']];
  const LIB_PAGE = 60;
  const libUi = { open: new Set(['all']), adultOk: false };
  const FORMAT_LABEL = { short: 'Short', long: 'Long', movie: 'Movie' };
  const LIB_SECTION_LABEL = {
    shortis: 'Shortis', videos: 'Videos', music: 'Music', audiobooks: 'Audiobooks', stories: 'Audio Stories', audio: 'Audio',
    movies: 'Movies', photos: 'Photos',
    'shortis-adults': 'Shortis Adults', 'videos-adults': 'Videos Adults', 'photos-adults': 'Photos Adults',
  };
  const LIB_SUB_LABEL = { tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram', other: 'Other', kids: 'Kids' };
  const libSubLabel = (s) => LIB_SUB_LABEL[s] || s.charAt(0).toUpperCase() + s.slice(1);

  function libHref(params, changes) {
    const q = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === undefined || v === '') q.delete(k);
      else q.set(k, v);
    }
    return `#/library${q.toString() ? '?' + q : ''}`;
  }

  function libTree(nodes, cur, params, depth = 0) {
    return h('ul', { class: 'lib-tree', role: depth ? 'group' : 'tree' }, nodes.map((n) => {
      const kids = n.children || [];
      const open = libUi.open.has(n.id) || kids.some((k) => k.id === cur || (k.children || []).some((g) => g.id === cur));
      const link = n.node === undefined
        ? h('span', { class: 'lib-label' }, n.label)
        : h('a', { class: 'lib-label', href: libHref(params, { node: n.node, offset: null }), 'aria-current': n.node === cur ? 'true' : null }, n.label);
      const row = h('div', { class: 'lib-row' },
        kids.length
          ? h('button', { class: 'lib-twist', type: 'button', 'aria-expanded': String(open), 'aria-label': `${open ? 'Collapse' : 'Expand'} ${n.label}`, onclick: (e) => {
            if (libUi.open.has(n.id)) libUi.open.delete(n.id); else libUi.open.add(n.id);
            const li = e.currentTarget.closest('li');
            const now = li.classList.toggle('open');
            e.currentTarget.setAttribute('aria-expanded', String(now));
          } }, icon('next'))
          : h('span', { class: 'lib-twist-gap' }),
        link,
        n.count !== undefined ? h('span', { class: 'lib-count' }, num(n.count)) : null);
      return h('li', { class: open ? 'open' : null, role: 'treeitem' }, row, kids.length ? libTree(kids, cur, params, depth + 1) : null);
    }));
  }

  // Server trees -> one node shape: { id, label, count, node, children }.
  const mediaNodes = (t) => [{ id: 'all', label: t.label, count: t.count, node: 'all',
    children: t.children.map((s) => ({ id: s.id, label: s.label, count: s.count, node: s.id,
      children: s.children.map((c) => ({ id: c.id, label: c.label, count: c.count, node: c.id })) })) }];
  const catNodes = (list) => list.map((c) => ({ id: `cat:${c.id}`, label: c.name, count: c.count, node: `cat:${c.id}`, children: catNodes(c.children) }));
  const profileNodes = (t) => [
    ...t.children.map((g) => ({ id: g.id, label: g.label, count: g.profiles.length,
      children: g.profiles.map((p) => ({ id: `${g.id}:${p.id}`, label: p.name, count: p.count, node: `profile:${p.id}` })) })),
    { id: 'profile:none', label: 'Without a profile', count: t.withoutProfile, node: 'profile:none' },
  ];
  function flatCats(list, depth = 0, out = []) {
    for (const c of list) { out.push({ ...c, depth }); flatCats(c.children, depth + 1, out); }
    return out;
  }

  function viewLibrary(params) {
    const mode = LIB_MODES.some(([m]) => m === params.get('mode')) ? params.get('mode') : 'media';
    const scope = params.get('scope') === 'adult' ? 'adult' : 'general';
    const node = params.get('node') || (mode === 'media' ? 'all' : '');
    const head = [
      h('h1', null, 'Library'),
      h('p', { class: 'lead' }, 'Every downloaded item, sorted by media type, your own categories and creator profiles. Views only: no file is moved, copied or deleted.'),
      h('div', { class: 'toolbar lib-modes' },
        LIB_MODES.map(([m, label]) => h('a', { class: `btn small ${m === mode ? '' : 'ghost'}`, href: libHref(params, { mode: m === 'media' ? null : m, node: null, offset: null }) }, label)),
        h('span', { class: 'lib-scope', role: 'group', 'aria-label': 'Audience' },
          h('a', { class: `btn small ${scope === 'general' ? '' : 'ghost'}`, href: libHref(params, { scope: null, node: null, offset: null }) }, 'General'),
          h('a', { class: `btn small ${scope === 'adult' ? 'danger' : 'ghost'}`, href: libHref(params, { scope: 'adult', node: null, offset: null }), onclick: (e) => {
            if (scope === 'adult' || libUi.adultOk) return;
            if (!confirm('Show the 18+ library? It stays open until you reload the page.')) e.preventDefault();
            else libUi.adultOk = true;
          } }, '18+'))),
    ];
    if (scope === 'adult' && !libUi.adultOk) {
      return [...head, h('section', { class: 'card' },
        h('h2', null, '18+ library'),
        h('p', null, 'The 18+ part of the library is shown only after you open it on purpose.'),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn danger', type: 'button', onclick: () => { libUi.adultOk = true; render(false); } }, 'Show 18+'),
          h('a', { class: 'btn ghost', href: libHref(params, { scope: null, node: null }) }, 'Back to general')))];
    }

    const treeBox = h('div', { class: 'lib-tree-box' }, h('p', { class: 'empty' }, 'Loading ...'));
    const listBox = h('div', { class: 'lib-list' }, h('p', { class: 'empty' }, node ? 'Loading ...' : ''));
    const tools = h('div', { class: 'lib-tools' });
    const picked = new Set();
    const bulk = h('div', { class: 'mergebar lib-bulk', hidden: true });
    let cats = [];
    let items = [];
    let total = 0;

    const search = h('input', { class: 'field', type: 'search', placeholder: 'Search this branch: title, creator, file', value: params.get('q') || '', 'aria-label': 'Search this branch' });
    const uncertain = h('input', { type: 'checkbox', checked: params.get('uncertain') === '1' });
    // Typing filters in place: the address follows without a repaint, so the
    // field keeps its focus and the tree keeps what is open.
    let qNow = params.get('q') || '';
    let timer;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        qNow = search.value.trim();
        history.replaceState(null, '', libHref(params, { q: qNow, offset: null }));
        renderedKey = pageKey();
        picked.clear();
        loadItems(0);
      }, 350);
    });
    uncertain.addEventListener('change', () => { location.hash = libHref(params, { uncertain: uncertain.checked ? '1' : null }); });

    // The folded tree on a phone still says where you are.
    function showCurrent(nodes) {
      const find = (list) => {
        for (const n of list) {
          if (n.node === node) return n;
          const hit = find(n.children || []);
          if (hit) return hit;
        }
        return null;
      };
      const hit = find(nodes);
      const el = document.querySelector('.lib-cur');
      if (el) el.textContent = hit ? ` · ${hit.label} (${num(hit.count)})` : '';
    }

    async function loadTree() {
      try {
        if (mode === 'media') {
          const d = await api(`/api/library/media-tree?scope=${scope}`);
          showCurrent(mediaNodes(d.tree));
          treeBox.replaceChildren(libTree(mediaNodes(d.tree), node, params),
            d.tree.unclassified ? h('p', { class: 'muted small' }, `${num(d.tree.unclassified)} unclassified items are in neither General nor 18+. `, h('a', { href: '#/review' }, 'Classify them in Review')) : null);
        } else if (mode === 'categories') {
          const d = await api(`/api/library/categories?scope=${scope}`);
          cats = flatCats(d.roots);
          showCurrent(catNodes(d.roots));
          treeBox.replaceChildren(
            d.roots.length ? libTree(catNodes(d.roots), node, params) : h('p', { class: 'empty' }, 'No categories yet. Create the first one below.'),
            h('p', { class: 'muted small' }, `${num(d.categorised)} items in at least one category.`),
            categoryForm());
        } else {
          const d = await api(`/api/library/profiles?scope=${scope}`);
          showCurrent(profileNodes(d.tree));
          treeBox.replaceChildren(
            h('p', { class: 'muted small' }, `${num(d.tree.count)} profiles. A creator with accounts on several platforms is listed under each of them.`),
            libTree(profileNodes(d.tree), node, params));
        }
      } catch (e) { treeBox.replaceChildren(h('p', { class: 'empty' }, e.message)); }
      paintTools();
    }

    // Create a category (top level or under the selected one); rename, move or
    // merge the selected one.
    function categoryForm() {
      const sel = node.startsWith('cat:') ? cats.find((c) => `cat:${c.id}` === node) : null;
      const name = h('input', { class: 'field', placeholder: sel ? `New category in ${sel.name}` : 'New top-level category', maxlength: 80, 'aria-label': 'Category name' });
      const create = h('form', { class: 'inline', onsubmit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) return;
        try {
          const d = await jsonPost('/api/library/categories', { scope, name: name.value, parentId: sel ? sel.id : null });
          if (sel) libUi.open.add(`cat:${sel.id}`);
          toast(`Created ${d.category.name}`);
          location.hash = libHref(params, { node: `cat:${d.category.id}`, offset: null });
        } catch (err) { toast(err.message); }
      } }, name, h('button', { class: 'btn small', type: 'submit' }, 'Create'));
      if (!sel) return h('div', { class: 'lib-catform' }, create);
      const others = cats.filter((c) => c.id !== sel.id);
      const rename = h('input', { class: 'field', value: sel.name, maxlength: 80, 'aria-label': 'New name' });
      const moveTo = h('select', { class: 'field', 'aria-label': 'Move under' }, h('option', { value: '' }, 'Top level'),
        others.map((c) => h('option', { value: c.id, selected: c.id === sel.parentId }, `${'  '.repeat(c.depth)}${c.name}`)));
      const mergeTo = h('select', { class: 'field', 'aria-label': 'Merge into' }, h('option', { value: '' }, 'Merge into ...'),
        others.map((c) => h('option', { value: c.id }, `${'  '.repeat(c.depth)}${c.name}`)));
      const act = (fn) => async (e) => {
        e.preventDefault();
        try { await fn(); } catch (err) { toast(err.message); }
      };
      return h('div', { class: 'lib-catform' },
        h('h3', null, sel.name),
        create,
        h('form', { class: 'inline', onsubmit: act(async () => {
          await jsonPost(`/api/library/categories/${sel.id}/rename`, { scope, name: rename.value });
          toast('Renamed');
          loadTree();
        }) }, rename, h('button', { class: 'btn small ghost', type: 'submit' }, 'Rename')),
        h('form', { class: 'inline', onsubmit: act(async () => {
          await jsonPost(`/api/library/categories/${sel.id}/move`, { scope, parentId: moveTo.value ? Number(moveTo.value) : null });
          toast('Moved');
          loadTree();
        }) }, moveTo, h('button', { class: 'btn small ghost', type: 'submit' }, 'Move')),
        h('form', { class: 'inline', onsubmit: act(async () => {
          if (!mergeTo.value) return;
          const target = cats.find((c) => c.id === Number(mergeTo.value));
          if (!confirm(`Merge "${sel.name}" into "${target.name}"? Its items and subcategories move there and "${sel.name}" is removed. No file changes.`)) return;
          await jsonPost(`/api/library/categories/${sel.id}/merge`, { scope, targetId: target.id });
          toast('Merged');
          location.hash = libHref(params, { node: `cat:${target.id}`, offset: null });
        }) }, mergeTo, h('button', { class: 'btn small danger', type: 'submit' }, 'Merge')),
        h('button', { class: 'btn small ghost', type: 'button', onclick: act(async () => {
          const d = await api(`/api/library/suggest?scope=${scope}&categoryId=${sel.id}`);
          if (!d.items.length) return toast('No item carries a tag with this name.');
          if (!confirm(`${d.items.length} item(s) carry a tag named like "${sel.name}". Add them to it?`)) return;
          const r = await jsonPost('/api/library/assign', { scope, ids: d.items.map((x) => x.id), categoryIds: [sel.id] });
          toast(`Added ${r.changed.length}.`);
          loadTree();
          loadItems(0);
        }) }, 'Suggest from tags'));
    }

    function paintTools() {
      tools.replaceChildren(...[search,
        mode === 'media' ? h('label', { class: 'chk' }, uncertain, ' Unsure short/long only') : null].filter(Boolean));
    }

    function paintBulk() {
      bulk.hidden = !picked.size;
      if (!picked.size) return bulk.replaceChildren();
      const catSel = h('select', { class: 'field', 'aria-label': 'Category' }, h('option', { value: '' }, cats.length ? 'Category ...' : 'No categories'),
        cats.map((c) => h('option', { value: c.id }, `${'  '.repeat(c.depth)}${c.name}`)));
      const fmtSel = h('select', { class: 'field', 'aria-label': 'Format' }, h('option', { value: '' }, 'Format ...'),
        [['short', 'Short'], ['long', 'Long'], ['movie', 'Movie'], ['auto', 'Automatic']].map(([v, l]) => h('option', { value: v }, l)));
      const ids = () => [...picked];
      const run = async (fn) => {
        try {
          const r = await fn();
          toast(`${r.changed.length} changed.${r.skipped.length ? ` ${r.skipped.length} skipped.` : ''}`);
          picked.clear();
          loadTree();
          loadItems(0);
        } catch (e) { toast(e.message); }
      };
      bulk.replaceChildren(
        h('b', null, `${picked.size} selected`),
        catSel,
        h('button', { class: 'btn small', type: 'button', onclick: () => catSel.value && run(() => jsonPost('/api/library/assign', { scope, ids: ids(), categoryIds: [Number(catSel.value)] })) }, 'Add'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => catSel.value && run(() => jsonPost('/api/library/assign', { scope, ids: ids(), categoryIds: [Number(catSel.value)], remove: true })) }, 'Remove'),
        fmtSel,
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => fmtSel.value && run(() => jsonPost('/api/library/format', { scope, ids: ids(), value: fmtSel.value === 'auto' ? null : fmtSel.value })) }, 'Set'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { picked.clear(); paintList(); } }, 'Clear'));
    }

    // The viewer asks for the entry in the Media page's own audience view: an
    // 18+ or unclassified item opens under that filter, or the server answers
    // "No such media entry" to the general view.
    const playHref = (it) => {
      if (it.playerHref) return it.playerHref;
      const q = new URLSearchParams();
      if (it.audience !== 'general') q.set('aud', it.audience === 'adult' ? 'adult' : 'unknown');
      q.set('open', it.historyId);
      return `#/media?${q}`;
    };

    function itemRow(it) {
      const src = thumbSrc(it.thumb);
      const catNames = it.categories.map((id) => (cats.find((c) => c.id === id) || {}).name).filter(Boolean);
      const where = [LIB_SECTION_LABEL[it.section] || it.section, it.sub ? libSubLabel(it.sub) : null].filter(Boolean).join(' · ');
      return h('li', { class: `lib-item${picked.has(it.id) ? ' sel' : ''}` },
        h('input', { type: 'checkbox', 'aria-label': `Select ${it.title || it.filename || it.id}`, checked: picked.has(it.id), onchange: (e) => {
          if (e.target.checked) picked.add(it.id); else picked.delete(it.id);
          e.target.closest('li').classList.toggle('sel', e.target.checked);
          paintBulk();
        } }),
        h(it.historyId ? 'a' : 'span', { class: `lib-thumb${src ? '' : ' no-thumb'}`, 'data-kind': it.kind || '', 'data-duration': it.duration ? clock(it.duration) : null,
          href: it.historyId ? playHref(it) : null, onclick: it.historyId ? playerClick(it, playHref(it)) : null, title: it.historyId ? 'Play' : null },
          src ? h('img', { src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg }) : null,
          it.historyId ? h('span', { class: 'play', 'aria-hidden': 'true' }, icon('play')) : null),
        h('span', { class: 'lib-meta' },
          h('b', { class: 'lib-title' }, it.title || it.filename || `Item ${it.id}`),
          h('span', { class: 'muted' }, [it.creator, it.site].filter(Boolean).join(' · ')),
          h('span', { class: 'lib-chips' },
            where ? h('span', { class: 'chip' }, where) : null,
            it.formatOverride ? h('span', { class: 'chip' }, `${FORMAT_LABEL[it.formatOverride]} (set by you)`) : null,
            it.formatUncertain ? h('span', { class: 'chip unclassified' }, 'Unsure short/long') : null,
            scope === 'adult' ? h('span', { class: 'chip adult' }, '18+') : null,
            catNames.map((n) => h('span', { class: 'chip cat' }, n)))),
        it.sourceUrl && /^https?:\/\//i.test(it.sourceUrl)
          ? h('a', { class: 'icon-btn', href: it.sourceUrl, target: '_blank', rel: 'noopener noreferrer', title: 'Open the source page', 'aria-label': 'Open the source page' }, icon('link'))
          : null);
    }

    function paintList() {
      if (!node) {
        listBox.replaceChildren(h('p', { class: 'empty' }, mode === 'categories' ? 'Pick a category, or create one.' : 'Pick a profile or platform in the tree.'));
        return paintBulk();
      }
      const allOnPage = items.length && items.every((it) => picked.has(it.id));
      listBox.replaceChildren(
        h('div', { class: 'lib-listhead' },
          h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!allOnPage, 'aria-label': 'Select all shown', onchange: (e) => {
            items.forEach((it) => (e.target.checked ? picked.add(it.id) : picked.delete(it.id)));
            paintList();
          } }), ` ${num(total)} item${total === 1 ? '' : 's'}`),
          node.startsWith('profile:') && node !== 'profile:none' ? h('a', { class: 'back', href: `#/profiles?id=${node.slice(8)}` }, 'Open profile') : null),
        items.length
          ? h('ul', { class: 'lib-items' }, items.map(itemRow))
          : h('p', { class: 'empty' }, qNow ? 'Nothing matches the search here.' : 'Nothing here yet.'),
        items.length < total
          ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => loadItems(items.length) }, `Show more (${num(total - items.length)} left)`)
          // replaceChildren() would print a null as the text "null".
          : '');
      paintBulk();
    }

    async function loadItems(offset) {
      if (!node) return paintList();
      const q = new URLSearchParams({ scope, node, limit: String(LIB_PAGE), offset: String(offset) });
      if (qNow) q.set('q', qNow);
      if (mode === 'media' && params.get('uncertain') === '1') q.set('uncertain', '1');
      try {
        const d = await api(`/api/library/items?${q}`);
        items = offset ? items.concat(d.items) : d.items;
        total = d.total;
        paintList();
      } catch (e) { listBox.replaceChildren(h('p', { class: 'empty' }, e.message)); }
    }

    // Category names on the item rows need the category list in every mode.
    const catsReady = mode === 'categories' ? Promise.resolve() : api(`/api/library/categories?scope=${scope}`).then((d) => { cats = flatCats(d.roots); }).catch(() => {});
    loadTree();
    catsReady.then(() => loadItems(0));
    paintTools();

    return [
      ...head,
      h('div', { class: 'lib' },
        h('details', { class: 'lib-side', open: !(node && matchMedia('(max-width: 900px)').matches) },
          h('summary', null, LIB_MODES.find(([m]) => m === mode)[1], scope === 'adult' ? ' 18+' : '', h('span', { class: 'lib-cur' })),
          treeBox),
        h('div', { class: 'lib-main' }, tools, bulk, listBox)),
    ];
  }

  // --- TikShortis (Grabbit 2.2) ----------------------------------------------
  // The TikShortis app itself, in a frame: its own pages, sign-in, database
  // and media, so For You, Explore, profiles, likes, comments, playlists,
  // upload, history and settings are the real ones. The hub keeps its own
  // navigation around it and follows the frame's path in its address, so a
  // reload or a shared link opens the same TikShortis page. Off unless the
  // server has TIKSHORTIS_EMBED_URL (state.config.tikshortisEmbed).
  const tikEmbed = () => (state.config && state.config.tikshortisEmbed) || null;
  // Mirrors tikshortis-embed.js framePath(): a plain absolute path or '/'.
  function tikPath(raw) {
    const p = String(raw == null ? '' : raw);
    if (!p.startsWith('/') || p.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(p) || p.length > 2000) return '/';
    try {
      const u = new URL(p, 'https://x.invalid');
      return u.origin === 'https://x.invalid' ? u.pathname + u.search : '/';
    } catch { return '/'; }
  }
  const tikHash = (p) => `#/tikshortis${p !== '/' ? `?path=${encodeURIComponent(p)}` : ''}`;
  window.addEventListener('message', (e) => {
    const cfg = tikEmbed();
    if (!cfg || e.origin !== cfg.origin || !e.data || e.data.type !== 'tikshortis:location') return;
    // Only the frame on this page: another TikShortis window holding a
    // reference to the hub has the right origin too.
    const shown = document.querySelector('iframe.tik-frame');
    if (!shown || e.source !== shown.contentWindow) return;
    if (route().id !== 'tikshortis') return;
    const p = tikPath(e.data.path);
    if (tikPath(route().params.get('path')) === p) return;
    // Follow the frame without rebuilding the page (which would reload it).
    history.replaceState(null, '', tikHash(p));
    renderedKey = pageKey();
    const ext = document.querySelector('.tik-bar a.tik-ext');
    if (ext) ext.href = cfg.origin + p;
  });
  // --- TikShortis, native (Grabbit 3.0) -------------------------------------
  // public/hub/tik/tik.js registers itself in window.GrabbitModules before this
  // file runs; it draws every TikShortis page from /api/tik/* (the gateway).
  // TIKSHORTIS_MODE=native turns it on; any other mode keeps the frame above.
  const tikDef = (window.GrabbitModules || []).find((m) => m && m.id === 'tikshortis');
  // A module that fails to start must not take the hub down with it: the page
  // then falls back to the frame (or stays hidden without one).
  const tikNative = (() => {
    if (!tikDef) return null;
    try {
      return tikDef.create({
        h, icon, api, toast, num, ago, bytes, $,
        route,
        // Redraw the TikShortis page, if it is still the one shown.
        rerender: () => { if (route().id === 'tikshortis') render(false); },
        // Change the address without a redraw (the feed's current clip).
        replaceHash: (hash) => { history.replaceState(history.state, '', hash); renderedKey = pageKey(); updateNav(); },
        openMenu,
        closeMenu,
        // The Grabbit menu: collapse it (wide screens) or open the drawer.
        toggleSide,
        sideOpen,
      });
    } catch (e) {
      console.error('TikShortis module failed to start', e);
      return null;
    }
  })();
  const tikIsNative = () => !!(tikNative && state.config && state.config.tikshortisMode === 'native');
  function viewTikshortisPage(params, r) {
    return tikIsNative() ? tikNative.view(r) : viewTikshortis(params);
  }

  // --- Social & Photos (Grabbit 3.0 phase 2) ---------------------------------
  // public/hub/social/social.js draws Elitogram's general posts and photos from
  // /api/egram/* (the gateway). EGRAM_MODE=native turns it on.
  const socialDef = (window.GrabbitModules || []).find((m) => m && m.id === 'social');
  const socialNative = (() => {
    if (!socialDef) return null;
    try {
      return socialDef.create({
        h, icon, api, toast, num, ago, bytes, $,
        route,
        rerender: () => { if (route().id === 'social') render(false); },
      });
    } catch (e) {
      console.error('Social & Photos module failed to start', e);
      return null;
    }
  })();
  const socialOn = () => {
    const m = state.config && (state.config.modules || []).find((x) => x.id === 'social');
    return !!(socialNative && m && m.enabled && m.mode === 'native');
  };
  function viewSocialPage(params, r) {
    if (socialOn()) return socialNative.view(r);
    return [h('h1', null, 'Social & Photos'), h('p', { class: 'empty' }, state.config ? 'Social & Photos is off on this server (EGRAM_MODE is not native).' : 'Loading ...')];
  }

  // --- Smart Duplicate Manager (Grabbit 3.0.4) --------------------------------
  const dupesDef = (window.GrabbitModules || []).find((m) => m && m.id === 'dupes');
  const dupesNative = (() => {
    if (!dupesDef) return null;
    try {
      return dupesDef.create({ h, api, toast, num, ago, bytes, route });
    } catch (e) {
      console.error('Duplicate Manager module failed to start', e);
      return null;
    }
  })();
  function viewDuplicatesPage(params, r) {
    return dupesNative ? dupesNative.view(r) : viewDuplicates();
  }

  function viewTikshortis(params) {
    const cfg = tikEmbed();
    if (!cfg) {
      return [h('h1', null, 'TikShortis'), h('p', { class: 'empty' }, state.config ? 'TikShortis is not connected to this hub (TIKSHORTIS_EMBED_URL is not set).' : 'Loading ...')];
    }
    const path = tikPath(params.get('path'));
    const frame = h('iframe', {
      class: 'tik-frame',
      src: cfg.origin + path,
      title: 'TikShortis',
      allow: 'autoplay; fullscreen; picture-in-picture; clipboard-write',
      allowfullscreen: true,
    });
    return h('div', { class: 'tik-wrap' },
      h('div', { class: 'tik-bar' },
        h('b', null, 'TikShortis'),
        h('span', { class: 'muted small' }, 'The TikShortis app, with its own sign-in and data.'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { frame.src = cfg.origin + tikPath(route().params.get('path')); } }, 'Reload'),
        h('a', { class: 'btn small ghost tik-ext', href: cfg.origin + path, target: '_blank', rel: 'noopener' }, 'Open on its own')),
      frame,
      h('button', { class: 'tik-menu', type: 'button', 'aria-label': 'Open the Grabbit menu', onclick: openMenu },
        icon('menu')));
  }

  // --- Adshortis library -----------------------------------------------------
  // The 18+ app's own library, read from its folder on this server. Every clip
  // is 18+, so the page is its own place in the menu and never mixes with the
  // Media page. Clicking a clip opens the same vertical feed, over the page's
  // current filter and order.
  const ADS_PAGE = 120;
  // r=2: a new address for every folder file, so nothing a browser cached under
  // the old max-age=3600 is reused (H46, H54).
  const adsFileUrl = (id, v, download) => `/api/hub/adshortis/file?id=${encodeURIComponent(id)}&v=${v === 'poster' ? 'poster' : 'video'}&r=2${download ? '&download=1' : ''}`;
  const adsMode = () => (state.config && state.config.adshortisMode) || 'off';
  const adsFolderPage = () => !!(state.config && state.config.adshortisLibrary);
  // The standalone app's address, https only (the server sends an origin).
  const adsStandalone = () => {
    const v = state.config && state.config.adshortisEmbed;
    return typeof v === 'string' && /^https:\/\/[a-z0-9.\-[\]:]+\/$/i.test(v) ? v : null;
  };
  // --- Adshortis, native (Grabbit 3.0 phase 3) -------------------------------
  // public/hub/ads/ads.js registers itself before this file runs and draws
  // #/adshortis/* through its own gateway. It runs only when the
  // effective mode is native (H36); a module that fails to start leaves the
  // page on "not available here".
  const adsDef = (window.GrabbitModules || []).find((m) => m && m.id === 'adshortis');
  const adsNative = (() => {
    if (!adsDef) return null;
    try {
      return adsDef.create({
        h, toast, route, updateNav,
        // The Grabbit menu, for the feed player's own menu button.
        toggleSide, sideOpen, closeMenu,
        // Change the address without a hashchange (swipes, filters, legacy links).
        replaceHash: (hash) => { history.replaceState(history.state, '', hash); renderedKey = pageKey(); updateNav(); },
        // After the module redrew itself for another view (H59, H78): the
        // hub's own steps from render(), in the same order.
        viewChanged: () => {
          renderedKey = pageKey();
          updateNav();
          $('#view').focus({ preventScroll: true });
          closeMenu();
        },
      });
    } catch (e) {
      console.error('Adshortis module failed to start', e);
      return null;
    }
  })();
  const adsIsNative = () => !!(adsNative && adsMode() === 'native');
  // #/adshortis* decides on the effective mode (H28, H36): the native module
  // only in native mode, the folder page only when the server mounts it, so
  // viewAdshortis never calls unmounted routes. The legacy links of Media's
  // Adshortis feed source (#/adshortis?creator=) need no change: native maps
  // them in ads.js (UX 9.1), the folder page reads them as before.
  function viewAdshortisPage(params, r) {
    // Redrawn by settle() once the config is in.
    if (!state.config) return [h('p', { class: 'empty', 'data-ads-wait': '1' }, 'Loading ...')];
    if (adsIsNative()) return adsNative.view(r);
    if (adsFolderPage()) return viewAdshortis(params);
    const link = adsStandalone();
    return [
      h('h1', null, 'Adshortis ', h('span', { class: 'chip adult' }, '18+')),
      h('p', { class: 'lead' }, 'Adshortis is not available here.'),
      link ? h('p', null, h('a', { class: 'btn', href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open Adshortis')) : null,
    ];
  }
  let adsLoading = null;
  function loadAds(fresh) {
    if (adsLoading) return adsLoading;
    adsLoading = api(`/api/hub/adshortis${fresh ? '?fresh=1' : ''}`)
      .then((d) => { state.ads = d.items || []; state.adsError = null; })
      .catch((e) => { state.adsError = e.message; })
      .finally(() => {
        adsLoading = null;
        if (route().id === 'adshortis') {
          render(false);
          syncViewer();
        }
      });
    return adsLoading;
  }
  // A stable order for one shuffle: the seed sits in the address, so the feed
  // and the grid agree and a reload keeps the order.
  function adsHash(str) {
    let x = 2166136261;
    for (let i = 0; i < str.length; i++) x = Math.imul(x ^ str.charCodeAt(i), 16777619);
    return x >>> 0;
  }
  function adsList(params) {
    const creator = params.get('creator') || '';
    const q = (params.get('q') || '').toLowerCase();
    const seed = params.get('seed') || '';
    const list = (state.ads || [])
      .filter((it) => !creator || it.creator === creator)
      .filter((it) => !q || [it.creator, it.title].join(' ').toLowerCase().includes(q));
    if (seed) return list.map((it) => [adsHash(seed + it.id), it]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
    return list;
  }
  function adsTile(it, query) {
    const q = new URLSearchParams(query || '');
    q.set('open', it.id);
    return h('a', { class: `tile adsf-tile${it.poster ? '' : ' no-thumb'}`, 'data-kind': 'video', 'data-duration': it.duration ? clock(it.duration) : null, href: `#/adshortis?${q}`, title: [it.creator, it.title].filter(Boolean).join(' - ') },
      it.poster ? h('img', { src: adsFileUrl(it.id, 'poster'), alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg }) : null,
      it.creator ? h('span', { class: 'chip site' }, it.creator) : null,
      h('span', { class: 'chip adult aud' }, '18+'),
      h('span', { class: 'play', 'aria-hidden': 'true' }, icon('play')),
      h('span', { class: 'cap' }, it.title || ''));
  }
  function viewAdshortis(params) {
    if (!state.ads && !state.adsError) loadAds(false);
    const query = new URLSearchParams(params);
    query.delete('open');
    const withParams = (changes) => {
      const n = new URLSearchParams(query);
      for (const [k, v] of Object.entries(changes)) {
        if (v) n.set(k, v);
        else n.delete(k);
      }
      return `#/adshortis${n.toString() ? '?' + n : ''}`;
    };
    const creator = params.get('creator') || '';
    const q = params.get('q') || '';
    const shuffled = !!params.get('seed');
    const items = adsList(params);
    const search = h('input', { class: 'field small', type: 'search', placeholder: 'Search creator or caption', value: q, 'aria-label': 'Search' });
    const grid = h('div', { class: 'media-grid adsf-grid' });
    let shown = 0;
    const more = h('button', { class: 'btn ghost', type: 'button', onclick: () => showMore() }, 'Show more');
    function showMore() {
      grid.append(...items.slice(shown, shown + ADS_PAGE).map((it) => adsTile(it, query)));
      shown = Math.min(items.length, shown + ADS_PAGE);
      more.hidden = shown >= items.length;
    }
    if (items.length) showMore();
    const creators = state.ads ? new Set(state.ads.map((it) => it.creator).filter(Boolean)).size : 0;
    return [
      h('h1', null, 'Adshortis ', h('span', { class: 'chip adult' }, '18+')),
      h('p', { class: 'lead' },
        state.ads
          ? `${state.ads.length} clips from ${creators} creators, read from the app's library folder. Click one to play the feed.`
          : 'The 18+ app\'s library, read from its folder on this server.'),
      h('div', { class: 'toolbar' },
        h('form', { class: 'adsf-search', onsubmit: (e) => { e.preventDefault(); location.hash = withParams({ q: search.value.trim() }); } }, search),
        h('a', { class: `btn small ${shuffled ? 'ghost' : ''}`, href: withParams({ seed: '' }) }, 'Newest'),
        h('a', { class: `btn small ${shuffled ? '' : 'ghost'}`, href: withParams({ seed: Math.random().toString(36).slice(2, 8) }) }, shuffled ? 'Shuffle again' : 'Shuffle'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { state.ads = null; loadAds(true); render(false); } }, 'Refresh'),
        creator ? h('a', { class: 'chip', href: withParams({ creator: '' }), title: 'Show every creator' }, `Creator: ${creator} x`) : null,
        q ? h('a', { class: 'chip', href: withParams({ q: '' }), title: 'Clear the search' }, `Search: ${q} x`) : null),
      state.adsError
        ? h('p', { class: 'err' }, `The Adshortis folder page did not load (${state.adsError}). It may have been switched off; reload the page.`)
        : !state.ads
          ? h('p', { class: 'empty' }, 'Loading ...')
          : !items.length
            ? h('p', { class: 'empty' }, 'Nothing matches.')
            : [h('p', { class: 'muted small' }, `${items.length} clips`), grid, h('p', null, more)],
    ];
  }

  // --- Adflix film library ----------------------------------------------------
  // An 18+ film library on this server: long films with .nfo metadata, so a
  // grid of frames and a plain player with seeking, not the vertical feed. The
  // player is its own layer, driven by the `open` parameter like the viewer.
  const FILM_PAGE = 60;
  const filmFileUrl = (id, v, download) => `/api/hub/adflix/file?id=${encodeURIComponent(id)}&v=${v}${download ? '&download=1' : ''}`;
  // A confirmed TPDB FRONT cover outranks the library frame/poster
  // (3.2.8). A back-only or pre-3.2.8 legacy override image does not:
  // the library picture is shown first and the override image is the
  // last resort, so a back cover never poses as the front.
  const filmImage = (it) => {
    const override = it.overrideImage
      ? `/api/hub/adflix/film-image?id=${encodeURIComponent(it.id)}` : null;
    const local = it.thumb ? filmFileUrl(it.id, 'thumb')
      : it.poster ? filmFileUrl(it.id, 'poster') : null;
    return it.overrideCoverSide === 'back' || it.overrideCoverSide === 'legacy'
      ? (local || override) : (override || local);
  };
  const performerImage = (name) => FLIX.performerImageUrl(name, state.filmPerformers);
  let filmLoading = null;
  function loadFilms(fresh) {
    if (filmLoading) return filmLoading;
    filmLoading = api(`/api/hub/adflix${fresh ? '?fresh=1' : ''}`)
      .then((d) => {
        state.films = d.items || [];
        state.filmPerformers = d.performers || {};
        state.filmStudios = d.studios || {};
        state.filmGenres = d.genres || {};
        state.filmState = d.state || {};
        migrateFilmProgress();
        state.tpdbConfigured = !!d.tpdbConfigured;
        state.filmsError = null;
      })
      .catch((e) => { state.filmsError = e.message; })
      .finally(() => {
        filmLoading = null;
        if (route().id === 'adflix') {
          render(false);
          syncViewer();
        }
      });
    return filmLoading;
  }
  function filmList(params) {
    const seed = params.get('seed') || '';
    // P9: one filter for the films page, the studio/performer pages and
    // the player's neighbour list (adflix.js filterFilms), so the list
    // tapped from is the list that plays. `actor` is the exact cast name.
    const list = FLIX.filterFilms(state.films || [], {
      studio: params.get('studio') || '',
      actor: params.get('actor') || '',
      genre: params.get('genre') || '',
      q: params.get('q') || '',
      sort: seed ? '' : params.get('sort') || '',
    });
    if (seed) return list.map((it) => [adsHash(seed + it.id), it]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
    return list;
  }
  // 3.1.3 viewing state helpers. The server store is the source of
  // truth; the old localStorage resume map is migrated once and then
  // kept only as a paint-before-load mirror.
  const filmStateOf = (id) => FLIX.stateOf(state.filmState, id);
  function filmSaveState(id, patch) {
    state.filmState = state.filmState || {};
    const row = { ...(state.filmState[id] || {}), ...patch };
    if (patch.position === null) row.position = null;
    state.filmState[id] = row;
    return api('/api/hub/adflix/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...patch }),
    }).then((d) => { state.filmState[id] = d.state; return d.state; })
      .catch((e) => { toast(`Could not save: ${e.message}`); throw e; });
  }
  let filmProgressMigrated = false;
  function migrateFilmProgress() {
    if (filmProgressMigrated) return;
    filmProgressMigrated = true;
    let local = {};
    try { local = JSON.parse(window.localStorage.getItem('grabbit.adflix.progress') || '{}'); } catch { local = {}; }
    const known = new Set((state.films || []).map((it) => it.id));
    for (const [id, p] of Object.entries(local || {})) {
      if (!known.has(id) || filmStateOf(id) || !p || !p.t) continue;
      filmSaveState(id, { position: p.t, duration: p.d || null, watched: true }).catch(() => {});
    }
  }
  // Play queue (session only): ordered film ids + current index.
  let filmQueue = { ids: [], index: -1 };
  try {
    const saved = JSON.parse(window.sessionStorage.getItem('grabbit.adflix.queue') || 'null');
    if (saved && Array.isArray(saved.ids)) filmQueue = FLIX.makeQueue(saved.ids, saved.ids[saved.index]);
  } catch { /* private mode */ }
  function filmQueueSet(q) {
    filmQueue = q;
    try { window.sessionStorage.setItem('grabbit.adflix.queue', JSON.stringify(q)); } catch { /* ignore */ }
  }
  function filmPlayList(films, { shuffle = false } = {}) {
    let ids = films.map((it) => it.id);
    if (shuffle) ids = FLIX.shuffled(ids, Math.random().toString(36).slice(2));
    if (!ids.length) return;
    filmQueueSet(FLIX.makeQueue(ids, ids[0]));
    location.hash = FLIX.watchHref(ids[0], { queue: '1' });
  }
  const filmPlayButtons = (films) => (films.length ? h('span', { class: 'adflix-play-btns' },
    h('button', { class: 'btn small', type: 'button', onclick: () => filmPlayList(films) }, 'Play all'),
    h('button', { class: 'btn small ghost', type: 'button', onclick: () => filmPlayList(films, { shuffle: true }) }, 'Shuffle')) : null);
  function filmTile(it, query, progress) {
    const ctx = {};
    const q = new URLSearchParams(query || '');
    for (const k of ['studio', 'actor', 'genre', 'q', 'sort', 'seed']) if (q.get(k)) ctx[k] = q.get(k);
    const img = filmImage(it);
    const row = filmStateOf(it.id);
    const pct = FLIX.progressPct(row)
      || (progress && progress.d ? Math.max(2, Math.min(100, Math.round((progress.t / progress.d) * 100))) : null);
    const isMovie = FLIX.isMovieRow(it);
    const sub = [it.date || it.year, it.studio, (it.actors || [])[0]]
      .filter(Boolean).join(' - ');
    return h('a', { class: `tile film-tile${isMovie ? ' film-tile-movie' : ''}${img ? '' : ' no-thumb'}`, 'data-kind': 'video', href: FLIX.videoHref({ filmId: it.id }, ctx), title: [it.studio, it.title].filter(Boolean).join(' - ') },
      pct ? h('span', { class: 'film-progress', 'aria-label': `Watched ${pct}%` }, h('span', { style: `width: ${pct}%` })) : null,
      img ? h('img', { src: img, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg }) : null,
      it.studio ? h('span', { class: 'chip site' }, it.studio) : null,
      it.metaSource === 'tpdb' ? h('span', { class: 'chip adflix-tpdb', title: 'Metadata from TPDB (confirmed by you)' }, 'TPDB') : null,
      row && row.favourite ? h('span', { class: 'chip adflix-fav', title: 'Favourite' }, 'Fav') : null,
      row && row.seen ? h('span', { class: 'chip adflix-seen', title: 'Seen' }, 'Seen') : null,
      h('span', { class: 'chip adult aud' }, '18+'),
      it.runtime ? h('span', { class: 'chip film-dur' }, `${it.runtime} min`) : null,
      it.rating ? h('span', { class: 'chip adflix-rating-chip' },
        `★ ${Number(it.rating).toFixed(1)}`) : null,
      FLIX.coverLabel(it.overrideCoverSide) && !it.thumb && !it.poster
        ? h('span', { class: 'chip adflix-back-label' },
          FLIX.coverLabel(it.overrideCoverSide)) : null,
      h('span', { class: 'play', 'aria-hidden': 'true' }, icon('play')),
      h('span', { class: 'cap' },
        h('span', { class: 'film-cap-title' }, it.year ? `${it.title} (${it.year})` : it.title),
        sub ? h('span', { class: 'film-cap-sub' }, sub) : null));
  }
  function adflixHead(current) {
    const search = h('input', { class: 'field small', type: 'search', placeholder: 'Search Adflix', 'aria-label': 'Search Adflix' });
    return [
      h('h1', null, 'Adflix ', h('span', { class: 'chip adult' }, '18+')),
      h('form', { class: 'adsf-search adflix-search', onsubmit: (e) => { e.preventDefault(); location.hash = `#/adflix/search?q=${encodeURIComponent(search.value.trim())}`; } }, search),
      adflixTabs(current),
    ];
  }
  // P9: the Adflix section tabs (Films / Studios / Performers). All three
  // live under the one 18+ page id, behind the same mounted-library gate
  // as the films page; nothing here reaches a general surface.
  function adflixTabs(current) {
    return h('div', { class: 'toolbar adflix-tabs', role: 'navigation', 'aria-label': 'Adflix sections' },
      FLIX.sectionTabs(current, { libraryNew: state.libraryNew || 0 }).map((tab) => h('a', {
        class: `btn small ${tab.current ? '' : 'ghost'}`, href: tab.href,
        'aria-current': tab.current ? 'page' : null,
      }, tab.label)));
  }
  function viewAdflix(params, r) {
    const sub = FLIX.resolveSub(r && r.sub);
    if (sub.view === 'metadata') return viewAdflixMetadata(params);
    if (sub.view === 'library') return viewAdflixLibrary(params);
    if (sub.view === 'studios' || sub.view === 'performers' || sub.view === 'genres') return viewAdflixDirectory(sub.view);
    if (sub.view === 'performer') return viewAdflixPerformer(sub.name, params);
    if (sub.view === 'studio') return viewAdflixStudio(sub.name, params);
    if (sub.view === 'genre') return viewAdflixGenre(sub.name, params);
    if (sub.view === 'watch') return viewAdflixWatch(sub.id, params);
    if (sub.view === 'video') return viewAdflixVideo(sub, params);
    if (sub.view === 'tpdb-performer') return viewAdflixTpdbPerformer(sub.providerId, params);
    if (sub.view === 'history' || sub.view === 'favourites') return viewAdflixStateList(sub.view);
    if (sub.view === 'search') return viewAdflixSearch(params);
    if (sub.view === 'films') return viewAdflixFilms(params);
    // Home, unless a legacy bare link carries film filters / open=.
    if (params.get('open') || params.get('studio') || params.get('actor') || params.get('genre')
      || params.get('q') || params.get('seed') || params.get('sort')) return viewAdflixFilms(params);
    return viewAdflixHome();
  }
  function viewAdflixHome() {
    if (!state.films && !state.filmsError) loadFilms(false);
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...adflixHead('home'), waiting];
    if (!state.films.length) return [...adflixHead('home'), h('p', { class: 'empty' }, 'No films in the Adflix library yet.')];
    const rows = FLIX.homeRows(state.films, state.filmState || {});
    const dirRow = (title, entries, hrefOf, coverOf) => (entries.length ? [
      h('h2', { class: 'film-row-h' }, title),
      h('div', { class: 'film-row adflix-dir-row' }, entries.slice(0, 12).map((e) => {
        const cover = coverOf(e);
        return h('a', { class: 'tile film-tile adflix-home-tile', href: hrefOf(e.name), title: e.name },
          cover ? h('img', { src: cover, alt: '', loading: 'lazy', onerror: dropBrokenImg }) : null,
          h('span', { class: 'cap' }, h('span', { class: 'film-cap-title' }, e.name),
            h('span', { class: 'film-cap-sub' }, `${num(e.films)} films`)));
      })),
    ] : null);
    return [
      ...adflixHead('home'),
      h('p', { class: 'lead' }, `${num(state.films.length)} films in the 18+ library on this server.`),
      adflixHomeLibraryCard(),
      rows.map((row) => [
        h('h2', { class: 'film-row-h' }, h('a', { href: row.href }, row.title), ' ', filmPlayButtons(row.films)),
        h('div', { class: 'film-row' }, row.films.map((it) => filmTile(it))),
      ]),
      (() => {
        const cards = FLIX.studioListView(FLIX.studiosFromFilms(state.films), state.filmStudios, {}).shown;
        return cards.length ? [
          h('h2', { class: 'film-row-h' }, 'Studios'),
          h('div', { class: 'film-row adflix-studio-row' }, cards.slice(0, 12).map((c) => studioCardNode(c))),
        ] : null;
      })(),
      (() => {
        const cards = FLIX.performerListView(FLIX.performersFromFilms(state.films), state.filmPerformers, {}).shown;
        return cards.length ? [
          h('h2', { class: 'film-row-h' }, 'Performers'),
          h('div', { class: 'film-row adflix-performer-row' }, cards.slice(0, 12).map(performerCardNode)),
        ] : null;
      })(),
      (() => {
        const cards = FLIX.genreListView(FLIX.genresFromFilms(state.films),
          state.films, state.filmState || {}, state.filmGenres || {}, {}).shown;
        return cards.length ? [
          h('h2', { class: 'film-row-h' }, 'Genres'),
          h('div', { class: 'film-row adflix-genre-row' },
            cards.slice(0, 12).map((c) => genreTileNode(c))),
        ] : null;
      })(),
    ];
  }
  function viewAdflixStateList(kind) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...adflixHead(kind), waiting];
    const lists = FLIX.stateLists(state.films, state.filmState || {});
    const films = kind === 'history' ? lists.history : lists.favourites;
    return [
      ...adflixHead(kind),
      h('h2', { class: 'film-row-h' }, kind === 'history' ? 'History' : 'Favourites', ' ', filmPlayButtons(films)),
      kind === 'history' && films.length ? h('p', null, h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: async () => {
          await api('/api/hub/adflix/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'clear-history' }) });
          state.films = null; loadFilms(false); render(false);
        },
      }, 'Clear history')) : null,
      films.length
        ? h('div', { class: 'media-grid film-grid' }, films.map((it) => filmTile(it)))
        : h('p', { class: 'empty' }, kind === 'history'
          ? 'Nothing watched yet. Films you play show up here.'
          : 'No favourites yet. Mark a film as favourite on its watch page.'),
    ];
  }
  function viewAdflixSearch(params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...adflixHead('search'), waiting];
    const q = params.get('q') || '';
    const r = FLIX.searchAll(state.films, q, state.filmGenres || {});
    const chips = (entries, hrefOf) => (entries.length
      ? h('div', { class: 'adflix-chips' }, entries.map((e) => h('a', { class: 'chip', href: hrefOf(e.name) }, `${e.name} (${num(e.films)})`)))
      : null);
    return [
      ...adflixHead('search'),
      h('h2', { class: 'film-row-h' }, q ? `Results for "${q}"` : 'Search Adflix'),
      !q ? h('p', { class: 'empty' }, 'Type in the search box above.')
        : (!r.films.length && !r.studios.length && !r.performers.length && !r.genres.length)
          ? h('p', { class: 'empty' }, 'Nothing matches.')
          : [
            r.studios.length ? [h('h3', null, 'Studios'), chips(r.studios, FLIX.studioHref)] : null,
            r.performers.length ? [h('h3', null, 'Performers'), chips(r.performers, FLIX.performerHref)] : null,
            r.genres.length ? [h('h3', null, 'Genres'), chips(r.genres, FLIX.genreHref)] : null,
            r.films.length ? [h('h3', null, `Films (${num(r.films.length)})`, ' ', filmPlayButtons(r.films)),
              h('div', { class: 'media-grid film-grid' }, r.films.slice(0, 120).map((it) => filmTile(it, new URLSearchParams({ q })))),
              r.films.length > 120 ? h('p', { class: 'muted small' }, 'First 120 shown; narrow the search for the rest.') : null] : null,
          ],
    ];
  }
  function viewAdflixFilms(params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const query = new URLSearchParams(params);
    query.delete('open');
    const withParams = (changes) => {
      const n = new URLSearchParams(query);
      for (const [k, v] of Object.entries(changes)) {
        if (v) n.set(k, v);
        else n.delete(k);
      }
      return `#/adflix/films${n.toString() ? '?' + n : ''}`;
    };
    const studio = params.get('studio') || '';
    const actor = params.get('actor') || '';
    const q = params.get('q') || '';
    const sort = params.get('seed') ? 'shuffle' : params.get('sort') || '';
    const items = filmList(params);
    const studios = state.films ? [...new Set(state.films.map((it) => it.studio).filter(Boolean))].sort((a, b) => a.localeCompare(b)) : [];
    const search = h('input', { class: 'field small', type: 'search', placeholder: 'Search title, studio, actor or genre', value: q, 'aria-label': 'Search' });
    const studioPick = h('select', { class: 'field small', 'aria-label': 'Studio', onchange: (e) => { location.hash = withParams({ studio: e.target.value }); } },
      h('option', { value: '' }, `All studios (${studios.length})`),
      studios.map((s) => h('option', { value: s, selected: s === studio }, s)));
    const sortBtn = (label, key, changes) => h('a', { class: `btn small ${sort === key ? '' : 'ghost'}`, href: withParams(changes) }, label);
    const grid = h('div', { class: 'media-grid film-grid' });
    let shown = 0;
    const more = h('button', { class: 'btn ghost', type: 'button', onclick: () => showMore() }, 'Show more');
    function showMore() {
      grid.append(...items.slice(shown, shown + FILM_PAGE).map((it) => filmTile(it, query)));
      shown = Math.min(items.length, shown + FILM_PAGE);
      more.hidden = shown >= items.length;
    }
    if (items.length) showMore();
    // Films left part-way, newest first; only on the unfiltered page.
    return [
      ...adflixHead('films'),
      h('p', { class: 'lead' },
        state.films
          ? `${state.films.length} films from ${studios.length} studios, read from the film library on this server. Click one to play it.`
          : 'The 18+ film library, read from its folder on this server.'),
      h('div', { class: 'toolbar' },
        h('form', { class: 'adsf-search', onsubmit: (e) => { e.preventDefault(); location.hash = withParams({ q: search.value.trim() }); } }, search),
        studioPick,
        sortBtn('Newest', '', { sort: '', seed: '' }),
        sortBtn('Release', 'year', { sort: 'year', seed: '' }),
        sortBtn('A-Z', 'title', { sort: 'title', seed: '' }),
        sortBtn(sort === 'shuffle' ? 'Shuffle again' : 'Shuffle', 'shuffle', { sort: '', seed: Math.random().toString(36).slice(2, 8) }),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { state.films = null; loadFilms(true); render(false); } }, 'Refresh'),
        h('a', { class: 'btn small ghost', href: FLIX.metadataHref({ kind: 'film' }) }, 'Metadata (TPDB)'),
        q ? h('a', { class: 'chip', href: withParams({ q: '' }), title: 'Clear the search' }, `Search: ${q} x`) : null,
        actor ? h('a', { class: 'chip', href: FLIX.performerHref(actor), title: 'Open the performer page' }, `Performer: ${actor}`) : null,
        actor ? h('a', { class: 'chip', href: withParams({ actor: '' }), title: 'Clear the performer filter' }, 'All performers x') : null,
        studio ? h('a', { class: 'chip', href: FLIX.studioHref(studio), title: 'Open the studio page' }, `Studio: ${studio}`) : null,
        params.get('genre') ? h('a', { class: 'chip', href: FLIX.genreHref(params.get('genre')) }, `Genre: ${params.get('genre')}`) : null),
      state.filmsError
        ? h('p', { class: 'err' }, state.filmsError)
        : !state.films
          ? h('p', { class: 'empty' }, 'Loading ... (the first scan of a large library takes a few seconds)')
          : !items.length
            ? h('p', { class: 'empty' }, 'Nothing matches.')
            : [h('p', { class: 'muted small' }, `${items.length} films`, ' ', filmPlayButtons(items)), grid, h('p', null, more)],
    ];
  }

  // --- Adflix studios / performers (3.1 P9) --------------------------------
  // Directories and pages aggregated from the loaded film list by
  // adflix.js: a studio is the folder name a film sits under, a performer
  // a cast name from a film's metadata. Neither has a backend record,
  // picture or follow state, so the shared creator cards carry labelled
  // film counts only, the cover is a film frame/poster from the same
  // library, and following is never shown. Search and sorting run over
  // the loaded list and say so, like the P4/P5 directories.
  const filmDirState = { studios: { q: '', sort: 'films', letter: '', view: 'cards' }, performers: { q: '', sort: 'films', filter: 'all' }, genres: { q: '', sort: 'films', filter: 'all', hideTiny: false } };
  const filmCoverUrl = (entry) => (entry && entry.cover
    ? filmFileUrl(entry.cover.id, entry.cover.thumb ? 'thumb' : 'poster') : null);
  function filmCoverNode(vm) {
    return vm.coverUrl
      ? h('img', { src: vm.coverUrl, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg })
      : CR.avatarDisc(vm, { big: true });
  }
  const filmYearSpan = (entry) => (entry.yearFrom
    ? (entry.yearFrom === entry.yearTo ? String(entry.yearFrom) : `${entry.yearFrom}-${entry.yearTo}`) : null);
  // The shared states every Adflix sub-view can be in before the list is
  // here: unavailable (with retry, never an empty list) or loading.
  function filmListState(retry) {
    if (state.filmsError) {
      return h('div', null,
        h('p', { class: 'err' }, `Adflix unavailable: ${state.filmsError}`),
        h('button', { class: 'btn small ghost', type: 'button', onclick: retry }, 'Try again'));
    }
    if (!state.films) return h('p', { class: 'empty' }, 'Loading ... (the first scan of a large library takes a few seconds)');
    return null;
  }

  // 3.2.6 portrait performer card: proper portrait picture (object-fit
  // in CSS, never stretched), rating badge, age/country/gender when
  // known, owned film count. The picture carries the creator class +
  // data-kind="avatar" so Live Show placeholders replace it like any
  // other creator face; a broken picture falls back to the initial.
  function performerCardNode(card) {
    const img = performerImage(card.name);
    const sub = [card.age !== null && card.age !== undefined ? `${card.age}` : null,
      card.country, card.gender].filter(Boolean).join(' · ');
    return h('a', {
      class: 'adflix-performer-card creator-tile-card', href: FLIX.performerHref(card.name),
      title: card.name, 'data-kind': 'avatar',
      'aria-label': `${card.name} - ${num(card.films)} films in your library`,
    },
    h('span', { class: 'adflix-performer-portrait creator-face' },
      img ? h('img', {
        class: 'creator-face', src: img, alt: '', loading: 'lazy',
        'data-kind': 'avatar', 'data-media-bg': '1', onerror: dropBrokenImg,
      }) : CR.avatarDisc(card, { big: true }),
      card.rating ? h('span', { class: 'adflix-rating-badge', title: `Rating ${card.rating} of 5` },
        `★ ${Number(card.rating).toFixed(1)}`) : null,
      card.favourite ? h('span', { class: 'adflix-card-fav', title: 'Favourite' }, '♥') : null,
      h('span', { class: 'chip adult aud' }, '18+')),
    h('span', { class: 'adflix-performer-name performer-name' }, card.name),
    sub ? h('span', { class: 'adflix-performer-sub muted small' }, sub) : null,
    h('span', { class: 'adflix-performer-count muted small' },
      `${num(card.films)} ${card.films === 1 ? 'film' : 'films'} in your library`,
      card.linked ? ' · TPDB' : ''));
  }
  // 3.2.8 studio = TPDB site logo card: site logo (proxied/cached,
  // contain, never stretched) or an initial tile, rating ribbon,
  // name, owned count. List view is the same card in a row.
  const studioLogoUrl = (name) =>
    `/api/hub/adflix/studio-image?name=${encodeURIComponent(name)}&source=logo`;
  function studioCardNode(card, listView = false) {
    const initial = (String(card.name || '?').trim()[0] || '?').toUpperCase();
    return h('a', {
      class: `adflix-studio-card${listView ? ' adflix-studio-list-row' : ''}`,
      href: FLIX.studioHref(card.name), title: card.name,
      'aria-label': `${card.name} - ${num(card.films)} films in your library`,
    },
    h('span', { class: 'adflix-studio-logo' },
      card.logo ? h('img', {
        src: studioLogoUrl(card.name), alt: '', loading: 'lazy',
        'data-media-bg': '1', onerror: dropBrokenImg,
      }) : null,
      h('span', { class: 'adflix-filmography-initial', 'aria-hidden': 'true' }, initial),
      card.rating ? h('span', { class: 'adflix-rating-badge adflix-studio-ribbon' },
        `★ ${Number(card.rating).toFixed(1)}`) : null,
      card.favourite ? h('span', { class: 'adflix-card-fav' }, '♥') : null,
      h('span', { class: 'chip adult aud' }, '18+')),
    h('span', { class: 'adflix-studio-name' }, card.name),
    h('span', { class: 'muted small' },
      `${num(card.films)} ${card.films === 1 ? 'film' : 'films'} in your library`,
      card.linked ? ' · TPDB site' : ''));
  }
  // --- Adflix genres (3.2.9) ---------------------------------------------
  // Local mosaic artwork (no documented TPDB/StashDB tag artwork):
  // 2x2 of the genre's own covers, deduped across the visible grid
  // by FLIX.genreListView/genreMosaicGrid; single cover when only one
  // pictured film, gradient + initial when none. Pin = favourite,
  // persisted server-side and pinned first.
  async function saveGenrePrefs(name, patch) {
    try {
      const d = await api('/api/hub/adflix/genre/prefs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ...patch }),
      });
      state.filmGenres = state.filmGenres || {};
      state.filmGenres[name] = d.genre;
      return d.genre;
    } catch (e) { toast(`Could not save: ${e.message}`); throw e; }
  }
  function genreMosaicNode(card, { hero = false } = {}) {
    const mosaic = (card.mosaic || []).filter((it) => filmImage(it));
    if (!mosaic.length) {
      const { initial, hue } = FLIX.genreInitial(card.name);
      return h('span', {
        class: `adflix-genre-mosaic adflix-genre-fallback${hero ? ' hero' : ''}`,
        style: `background: linear-gradient(135deg, hsl(${hue} 55% 32%), hsl(${(hue + 70) % 360} 60% 16%))`,
        'aria-hidden': 'true',
      }, h('span', { class: 'adflix-genre-initial' }, initial));
    }
    return h('span', {
      class: `adflix-genre-mosaic count-${mosaic.length}${hero ? ' hero' : ''}`,
      'aria-hidden': 'true',
    }, mosaic.map((it) => h('img', {
      src: filmImage(it), alt: '', loading: 'lazy',
      'data-media-bg': '1', onerror: dropBrokenImg,
    })));
  }
  function genreTileNode(card, { onPin = null } = {}) {
    return h('span', { class: 'adflix-genre-tile-wrap' },
      h('a', {
        class: 'adflix-genre-tile', href: FLIX.genreHref(card.name), title: card.name,
        'aria-label': `${card.name} - ${num(card.films)} films in your library`,
      },
      genreMosaicNode(card),
      h('span', { class: 'chip adult aud' }, '18+'),
      card.mapped ? h('span', { class: 'chip adflix-tpdb adflix-genre-mapped', title: 'Mapped to a TPDB tag (confirmed by you)' }, 'TPDB') : null,
      h('span', { class: 'adflix-genre-overlay' },
        h('span', { class: 'adflix-genre-name' }, card.name),
        h('span', { class: 'adflix-genre-count' },
          `${num(card.films)} ${card.films === 1 ? 'film' : 'films'} in your library`))),
      h('button', {
        class: `adflix-genre-pin${card.favourite ? ' on' : ''}`, type: 'button',
        title: card.favourite ? 'Unpin favourite genre' : 'Pin as favourite genre',
        'aria-label': `${card.favourite ? 'Unpin' : 'Pin'} genre ${card.name}`,
        'aria-pressed': String(!!card.favourite),
        onclick: async () => {
          await saveGenrePrefs(card.name, { favourite: !card.favourite }).catch(() => null);
          if (onPin) onPin(); else render(false);
        },
      }, card.favourite ? '♥' : '♡'));
  }
  // One genre: hero mosaic, mapped-tag metadata (description/aliases
  // when the confirmed TPDB tag carried them), honest library stats,
  // related genres, cover-artwork controls (manual 1-4 picks, reset
  // auto, shuffle reseed), the manual TPDB tag picker, and the films
  // with search/sort/seen filter + Play all/Shuffle over the shown
  // list. Mapping never renames or merges library genres.
  function viewAdflixGenre(name, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('genres');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const entries = FLIX.genresFromFilms(state.films);
    const entry = entries.find((e) => e.name === name);
    if (!entry) {
      return [...head,
        h('p', { class: 'empty' }, 'That genre is not named in the Adflix library any more.'),
        h('p', null, h('a', { class: 'btn small ghost', href: '#/adflix/genres' }, 'All genres'))];
    }
    const card = FLIX.genreCard(entry, state.films, state.filmState || {}, state.filmGenres || {});
    card.mosaic = FLIX.genreMosaic(state.films, name, {
      state: state.filmState || {},
      meta: FLIX.genreMetaOf(name, state.filmGenres || {}),
    });
    const stats = FLIX.genreStats(state.films, state.filmState || {}, name);
    const own = FLIX.filterFilms(state.films, { genre: name });
    const q = params.get('q') || '';
    const sort = params.get('sort') || '';
    const seenFilter = params.get('seen') || 'all';
    const pageHref = (changes) => {
      const n = new URLSearchParams();
      const merged = { q, sort, seen: seenFilter === 'all' ? '' : seenFilter, ...changes };
      for (const [k, v] of Object.entries(merged)) if (v) n.set(k, v);
      return `${FLIX.genreHref(name)}${n.toString() ? `?${n}` : ''}`;
    };
    let shownFilms = FLIX.filterFilms(own, { q, sort });
    if (seenFilter === 'seen') shownFilms = shownFilms.filter((it) => (filmStateOf(it.id) || {}).seen);
    if (seenFilter === 'unseen') shownFilms = shownFilms.filter((it) => !(filmStateOf(it.id) || {}).seen);
    if (seenFilter === 'favourites') shownFilms = shownFilms.filter((it) => (filmStateOf(it.id) || {}).favourite);
    const tileQuery = new URLSearchParams({ genre: name });
    if (q) tileQuery.set('q', q);
    if (sort) tileQuery.set('sort', sort);
    const grid = h('div', { class: 'media-grid film-grid' });
    let shownCount = 0;
    const more = h('button', { class: 'btn ghost', type: 'button', onclick: () => showMore() }, 'Show more');
    function showMore() {
      grid.append(...shownFilms.slice(shownCount, shownCount + FILM_PAGE)
        .map((it) => filmTile(it, tileQuery)));
      shownCount = Math.min(shownFilms.length, shownCount + FILM_PAGE);
      more.hidden = shownCount >= shownFilms.length;
    }
    if (shownFilms.length) showMore();
    const search = h('input', {
      class: 'field small', type: 'search', value: q,
      placeholder: 'Search these films', 'aria-label': 'Search these films',
    });
    const sortSel = h('select', {
      class: 'field small', 'aria-label': 'Sort films',
      onchange: (e) => { location.hash = pageHref({ sort: e.target.value }); },
    },
    [['', 'Newest'], ['year', 'Release'], ['title', 'A-Z'],
      ['runtime', 'Longest'], ['rating', 'Highest rating']]
      .map(([v, label]) => h('option', { value: v, selected: v === sort }, label)));
    const seenSel = h('select', {
      class: 'field small', 'aria-label': 'Filter films',
      onchange: (e) => { location.hash = pageHref({ seen: e.target.value === 'all' ? '' : e.target.value }); },
    },
    [['all', 'All films'], ['unseen', 'Unseen'], ['seen', 'Seen'], ['favourites', 'Favourites']]
      .map(([v, label]) => h('option', { value: v, selected: v === seenFilter }, label)));
    const runtimeText = stats.runtimeMin
      ? `${Math.floor(stats.runtimeMin / 60)} h ${stats.runtimeMin % 60} min total`
        + (stats.runtimeKnown < stats.films ? ` (${num(stats.runtimeKnown)} of ${num(stats.films)} films report a runtime)` : '')
      : null;
    const stat = (value, label) => h('span', { class: 'adflix-genre-stat' },
      h('strong', null, String(value)), h('span', { class: 'muted small' }, label));
    const related = FLIX.relatedGenres(state.films, name);
    const grouping = FLIX.genreGroupingSuggestions(entries, state.filmGenres || {}, name);
    // --- cover artwork controls ---
    const coverPick = new Set(card.coverIds);
    const coverGrid = h('div', { class: 'adflix-genre-cover-grid' });
    const coverNote = h('p', { class: 'muted small', role: 'status' });
    const paintCoverNote = () => {
      coverNote.textContent = coverPick.size
        ? `${coverPick.size} of 4 cover films picked. Save to use exactly these.`
        : 'No manual picks: the mosaic is automatic (favourite/rated/recent covers first). Pick 1-4 films to choose your own.';
    };
    const pictured = own.filter((it) => filmImage(it)).slice(0, 60);
    const paintCoverGrid = () => {
      coverGrid.replaceChildren(...pictured.map((it) => h('button', {
        class: `adflix-genre-cover-pick${coverPick.has(it.id) ? ' on' : ''}`,
        type: 'button', title: it.title, 'aria-pressed': String(coverPick.has(it.id)),
        onclick: () => {
          if (coverPick.has(it.id)) coverPick.delete(it.id);
          else if (coverPick.size < 4) coverPick.add(it.id);
          else { toast('At most 4 cover films'); return; }
          paintCoverGrid(); paintCoverNote();
        },
      },
      h('img', { src: filmImage(it), alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg }),
      h('span', { class: 'adflix-genre-cover-title' }, it.title))));
      paintCoverNote();
    };
    paintCoverGrid();
    // --- TPDB tag mapping picker (manual confirm only) ---
    const tagQuery = h('input', {
      class: 'field small', type: 'search', value: name,
      'aria-label': 'Search TPDB tags', placeholder: 'Search TPDB tags',
    });
    const tagResults = h('div', { class: 'adflix-genre-tag-results' });
    const searchTags = async () => {
      const query = tagQuery.value.trim();
      if (!query) return;
      tagResults.replaceChildren(h('p', { class: 'muted small' }, 'Searching TPDB tags ...'));
      try {
        const d = await api(`/api/hub/adflix/meta/search?kind=genre&q=${encodeURIComponent(query)}&target=${encodeURIComponent(name)}`);
        const candidates = d.candidates || [];
        if (!candidates.length) {
          tagResults.replaceChildren(h('p', { class: 'empty' },
            'No TPDB tags matched. The genre keeps its local name and mosaic either way.'));
          return;
        }
        tagResults.replaceChildren(...candidates.map((c) => h('div', { class: 'adflix-meta-card adflix-genre-tag-card' },
          h('div', { class: 'adflix-meta-body' },
            h('p', { class: 'adflix-meta-title' }, c.name,
              c.suggestion ? h('span', { class: 'chip adflix-exact-suggestion' },
                c.suggestion === 'exact' ? 'Exact name match' : 'Alias match') : null),
            c.aliases && c.aliases.length
              ? h('p', { class: 'muted small' }, `Also: ${c.aliases.join(', ')}`) : null,
            c.category ? h('p', { class: 'muted small' }, c.category) : null,
            c.description ? h('p', { class: 'muted small adflix-meta-plot' }, c.description) : null,
            h('button', {
              class: 'btn small', type: 'button',
              onclick: async () => {
                try {
                  await api('/api/hub/adflix/meta/confirm', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ targetType: 'genre', target: name, candidate: c }),
                  });
                  state.films = null; loadFilms(true); render(false);
                } catch (e) { toast(`Could not map: ${e.message}`); }
              },
            }, 'Map to this tag')))));
      } catch (e) {
        tagResults.replaceChildren(h('p', { class: 'err' }, `TPDB tag search failed: ${e.message}`));
      }
    };
    const mapping = card.mapping;
    return [
      ...head,
      h('div', { class: 'adflix-genre-hero' },
        genreMosaicNode(card, { hero: true }),
        h('span', { class: 'chip adult aud' }, '18+'),
        h('div', { class: 'adflix-genre-hero-bar' },
          h('h2', { class: 'adflix-genre-title' }, name),
          h('span', { class: 'adflix-genre-hero-count' },
            `${num(stats.films)} ${stats.films === 1 ? 'film' : 'films'} in your library`))),
      h('div', { class: 'toolbar' },
        h('button', {
          class: `btn small${card.favourite ? '' : ' ghost'}`, type: 'button',
          'aria-pressed': String(card.favourite),
          onclick: async () => {
            await saveGenrePrefs(name, { favourite: !card.favourite }).catch(() => null);
            render(false);
          },
        }, card.favourite ? '♥ Pinned favourite' : '♡ Pin as favourite'),
        filmPlayButtons(shownFilms)),
      mapping ? h('div', { class: 'adflix-meta-current' },
        h('p', null, h('strong', null, `TPDB tag: ${mapping.name}`),
          mapping.category ? ` · ${mapping.category}` : ''),
        mapping.aliases && mapping.aliases.length
          ? h('p', { class: 'muted small' }, `Also known as: ${mapping.aliases.join(', ')}. Aliases help search; your library genre name is unchanged.`) : null,
        mapping.description ? h('p', null, mapping.description) : null,
        h('p', { class: 'muted small' },
          'Confirmed by you. TPDB tags carry no artwork, so the mosaic above is made from your own covers.'),
        h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: async () => {
            try {
              await api('/api/hub/adflix/meta/unlink', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ targetType: 'genre', target: name }),
              });
              state.films = null; loadFilms(true); render(false);
            } catch (e) { toast(`Could not unlink: ${e.message}`); }
          },
        }, 'Unlink TPDB tag')) : null,
      h('div', { class: 'adflix-genre-stats' },
        stat(num(stats.films), 'films in your library'),
        stat(num(stats.studios), 'studios'),
        stat(num(stats.performers), 'performers named'),
        runtimeText ? stat(runtimeText, 'runtime') : null,
        stat(`${stats.favouritePct}%`, `favourites (${num(stats.favourites)})`),
        stat(`${stats.seenPct}%`, `seen (${num(stats.seen)})`)),
      grouping.length ? h('p', { class: 'muted small' },
        'Grouping suggestion only (nothing is merged automatically): ',
        grouping.map((g) => h('a', { class: 'chip', href: FLIX.genreHref(g.name) },
          `${g.name} (${num(g.films)})${g.reason === 'same-tag' ? ' · same TPDB tag' : ' · alias'}`))) : null,
      related.length ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, 'Related genres (often on the same films):'),
        related.map((rel) => h('a', {
          class: 'chip', href: FLIX.genreHref(rel.name),
          title: `${num(rel.films)} films carry both genres`,
        }, `${rel.name} (${num(rel.films)})`))) : null,
      entry.related.length ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, 'Studios:'),
        entry.related.slice(0, 24).map((rel) => h('a', {
          class: 'chip', href: FLIX.studioHref(rel.name),
        }, `${rel.name} (${num(rel.films)})`))) : null,
      h('h3', { class: 'film-row-h' }, 'Cover artwork'),
      coverNote,
      pictured.length ? coverGrid
        : h('p', { class: 'empty' }, 'No pictured films in this genre yet, so the tile uses its gradient initial.'),
      h('div', { class: 'toolbar' },
        h('button', {
          class: 'btn small', type: 'button',
          onclick: async () => {
            if (!coverPick.size) { toast('Pick 1-4 cover films first'); return; }
            await saveGenrePrefs(name, { coverIds: [...coverPick] }).catch(() => null);
            render(false);
          },
        }, 'Save cover picks'),
        h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: async () => {
            await saveGenrePrefs(name, { coverIds: [] }).catch(() => null);
            render(false);
          },
        }, 'Reset to auto'),
        h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: async () => {
            await saveGenrePrefs(name, { coverSeed: (card.coverSeed || 0) + 1 }).catch(() => null);
            render(false);
          },
        }, 'Shuffle artwork')),
      h('h3', { class: 'film-row-h' }, mapping ? 'Change TPDB tag mapping' : 'Map to a TPDB tag'),
      h('p', { class: 'muted small' },
        state.tpdbConfigured
          ? 'Search TPDB tags and confirm a match yourself. An exact or alias name match is only a suggestion; nothing is linked, renamed or merged automatically, and tags bring no artwork.'
          : 'TPDB is not configured (TPDB_API_KEY), so tag mapping is unavailable. The local mosaic and pin work without it.'),
      state.tpdbConfigured ? h('form', {
        class: 'adflix-meta-search',
        onsubmit: (e) => { e.preventDefault(); searchTags(); },
      }, tagQuery, h('button', { class: 'btn small', type: 'submit' }, 'Search tags')) : null,
      tagResults,
      h('h3', { class: 'film-row-h' }, 'Films'),
      h('div', { class: 'toolbar' },
        h('form', {
          class: 'adsf-search',
          onsubmit: (e) => { e.preventDefault(); location.hash = pageHref({ q: search.value.trim() }); },
        }, search),
        sortSel, seenSel,
        q ? h('a', { class: 'chip', href: pageHref({ q: '' }) }, `Search: ${q} x`) : null),
      shownFilms.length
        ? [h('p', { class: 'muted small' }, `${num(shownFilms.length)} of ${num(stats.films)} films in your library`), grid, h('p', null, more)]
        : h('p', { class: 'empty' }, 'No films match this filter.'),
    ];
  }
  function viewAdflixDirectory(kind) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const studios = kind === 'studios';
    const genres = kind === 'genres';
    const ctl = filmDirState[kind];
    const title = studios ? 'Studios' : genres ? 'Genres' : 'Performers';
    const entries = state.films
      ? (studios ? FLIX.studiosFromFilms(state.films)
        : genres ? FLIX.genresFromFilms(state.films) : FLIX.performersFromFilms(state.films)) : null;
    const input = h('input', {
      class: 'field', type: 'search', value: ctl.q,
      placeholder: studios ? 'Search studios or performers' : genres ? 'Search genres, aliases or studios' : 'Search performers or studios',
      'aria-label': `Search ${title.toLowerCase()}`, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    });
    const performers = kind === 'performers';
    const sortSel = genres
      ? h('select', { class: 'field', 'aria-label': 'Sort genres' },
        h('option', { value: 'films' }, 'Most films in your library'),
        h('option', { value: 'name' }, 'Name A-Z'),
        h('option', { value: 'recent' }, 'Recently watched'),
        h('option', { value: 'favourites' }, 'Favourites first'))
      : h('select', { class: 'field', 'aria-label': `Sort ${title.toLowerCase()}` },
        h('option', { value: 'films' }, performers ? 'Most films in your library' : 'Most films in Adflix'),
        h('option', { value: 'name' }, 'Name A-Z'),
        performers || studios ? h('option', { value: 'rating' }, 'Highest rating') : null,
        h('option', { value: performers ? 'recent' : 'newest' }, performers ? 'Recently added' : 'Newest film first'));
    sortSel.value = ctl.sort;
    const filterSel = genres ? h('select', { class: 'field', 'aria-label': 'Filter genres' },
      h('option', { value: 'all' }, 'All genres'),
      h('option', { value: 'favourites' }, 'Favourites (pinned)'),
      h('option', { value: 'mapped' }, 'Mapped to TPDB tag'),
      h('option', { value: 'unmapped' }, 'Not mapped'))
      : performers ? h('select', { class: 'field', 'aria-label': 'Filter performers' },
      h('option', { value: 'all' }, 'All performers'),
      h('option', { value: 'favourites' }, 'Favourites'),
      h('option', { value: 'following' }, 'Following'),
      h('option', { value: 'linked' }, 'Linked to TPDB'),
      h('option', { value: 'picture' }, 'With picture')) : null;
    if (filterSel) filterSel.value = ctl.filter || 'all';
    const hideTinyBox = genres ? h('input', {
      type: 'checkbox', checked: !!ctl.hideTiny,
      'aria-label': 'Hide genres with fewer than 3 films',
      onchange: (e) => { ctl.hideTiny = e.target.checked; paint(); },
    }) : null;
    const hideTinyLabel = genres
      ? h('label', { class: 'chk adflix-genre-hide-tiny' }, hideTinyBox, ' Hide tiny genres (<3 films)')
      : null;
    const note = h('p', { class: 'muted small', role: 'status' });
    const listEl = h('div', null);
    function paint() {
      const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
      if (waiting) { note.textContent = ''; listEl.replaceChildren(waiting); return; }
      const view = performers
        ? FLIX.performerListView(entries, state.filmPerformers, ctl)
        : studios ? FLIX.studioListView(entries, state.filmStudios, ctl)
          : FLIX.genreListView(entries, state.films, state.filmState || {},
            state.filmGenres || {}, ctl);
      if (studios) paintStudioControls(view);
      note.textContent = `${num(view.total)} ${title.toLowerCase()} in the loaded film list. `
        + 'Search and sorting run over this loaded list in your browser; '
        + (studios
          ? 'a studio is the folder its films sit under; link it to its TPDB site for the logo, rating and full filmography. '
          : genres ? 'a genre is a name in a film\'s genre list; tiles are mosaics of your own covers (TPDB tags have no artwork), pinned favourites come first. '
            : 'a performer is a name in a film\'s cast list, where the library reported one. ')
        + 'Film counts are this library only.';
      if (view.emptyKind === 'empty') {
        listEl.replaceChildren(h('p', { class: 'empty' },
          studios ? 'No studios in Adflix yet.'
            : genres ? 'No genres named in Adflix yet. Films without genre data join none.'
              : 'No performers named in Adflix yet. Films without cast data name nobody.'));
      } else if (view.emptyKind === 'no-match') {
        listEl.replaceChildren(h('p', { class: 'empty' }, `No ${title.toLowerCase()} match this search.`,
          ' ', h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => { ctl.q = ''; input.value = ''; paint(); input.focus(); },
          }, 'Clear search')));
      } else {
        listEl.replaceChildren(h('div', {
          class: performers ? 'adflix-performer-grid'
            : studios ? (ctl.view === 'list' ? 'adflix-studio-list' : 'adflix-studio-grid')
              : 'adflix-genre-grid',
        },
        view.shown.map((entry) => {
          if (performers) return performerCardNode(entry);
          if (studios) return studioCardNode(entry, ctl.view === 'list');
            if (genres) return genreTileNode(entry, { onPin: paint });
            // Studios keep the film-frame cover; a performer shows
            // their own picture (override > .nfo thumb > .actors) or
            // the initial disc -- never a film frame standing in.
            const vm = studios
              ? CR.fromAdflixStudio(entry, { coverUrl: filmCoverUrl(entry) })
              : CR.fromAdflixPerformer(entry, { coverUrl: performerImage(entry.name) });
            const span = filmYearSpan(entry);
            return CR.creatorTileCard(vm, {
              coverNode: filmCoverNode(vm), className: 'adflix-dir-tile', num,
              tileLabel: `${entry.name} - ${num(entry.films)} films in Adflix${span ? `, ${span}` : ''}`,
            });
          })));
      }
    }
    const studioControls = studios ? h('div', { class: 'adflix-studio-controls' }) : null;
    function paintStudioControls(view) {
      if (!studioControls) return;
      const letterBtn = (letter, label) => h('button', {
        class: `btn small${(ctl.letter || '') === letter ? '' : ' ghost'}`,
        type: 'button', 'aria-pressed': String((ctl.letter || '') === letter),
        onclick: () => { ctl.letter = letter; paint(); },
      }, label);
      studioControls.replaceChildren(
        h('div', { class: 'adflix-letter-filter', role: 'group', 'aria-label': 'Filter by first letter' },
          letterBtn('', 'All'),
          (view.letters || []).map((l) => letterBtn(l, l))),
        h('div', { class: 'adflix-view-toggle', role: 'group', 'aria-label': 'Studios view' },
          ['cards', 'list'].map((v) => h('button', {
            class: `btn small${ctl.view === v ? '' : ' ghost'}`, type: 'button',
            'aria-pressed': String(ctl.view === v),
            onclick: () => { ctl.view = v; paint(); },
          }, v === 'cards' ? 'Cards' : 'List'))));
    }
    input.addEventListener('input', () => { ctl.q = input.value; paint(); });
    sortSel.addEventListener('change', () => { ctl.sort = sortSel.value; paint(); });
    if (filterSel) filterSel.addEventListener('change', () => { ctl.filter = filterSel.value; paint(); });
    paint();
    return [
      ...adflixHead(kind),
      h('div', { class: 'creator-toolbar' }, input, sortSel, filterSel, hideTinyLabel),
      studioControls,
      note,
      listEl,
    ];
  }
  // --- Adflix gallery stepper + filmography cards (3.2.7) -------------
  // One image/step at a time: wheel gestures, touch swipes and mouse
  // drags all go through the pure FLIX steppers (threshold + cooldown
  // swallows momentum), arrows/dots/counter show position. The strip
  // itself is CSS scroll-snap, 4 across on tablet, fewer on phone.
  const galleryStates = {};
  function galleryStrip(gallery, key, { onPick = null, label = 'Pictures' } = {}) {
    const st = galleryStates[key] || (galleryStates[key] = { index: 0, count: gallery.length, lastAt: 0, acc: 0 });
    st.count = gallery.length;
    st.index = Math.max(0, Math.min(st.index, Math.max(0, gallery.length - 1)));
    const counter = h('span', { class: 'adflix-gallery-counter', 'aria-live': 'polite' },
      gallery.length ? `${st.index + 1} of ${gallery.length}` : '');
    const dots = gallery.length > 1 && gallery.length <= 20
      ? h('span', { class: 'adflix-gallery-dots', 'aria-hidden': 'true' },
        gallery.map((_, i) => h('span', { class: `adflix-gallery-dot${i === st.index ? ' on' : ''}` })))
      : null;
    const strip = h('div', {
      class: 'adflix-gallery creator', 'data-kind': 'avatar', 'aria-label': label, tabindex: '0',
    }, gallery.map((g, i) => h('button', {
      class: `adflix-gallery-item creator-face${g.primary ? ' primary' : ''}`,
      type: 'button', 'data-kind': 'avatar',
      title: `${g.source || 'Picture'}${g.primary ? ' (primary picture)' : ''} - tap to enlarge`,
      onclick: () => { if (!strip.dataset.dragged && onPick) onPick(i); },
    },
    h('img', {
      class: 'creator-face', src: g.src, alt: '', loading: i < 4 ? 'eager' : 'lazy',
      'data-kind': 'avatar', 'data-media-bg': '1', draggable: 'false', onerror: dropBrokenImg,
    }),
    g.primary ? h('span', { class: 'adflix-primary-badge' }, 'Primary') : null)));
    const paint = () => {
      counter.textContent = gallery.length ? `${st.index + 1} of ${gallery.length}` : '';
      if (dots) [...dots.children].forEach((d, i) => d.classList.toggle('on', i === st.index));
    };
    const goTo = (index) => {
      st.index = Math.max(0, Math.min(gallery.length - 1, index));
      const item = strip.children[st.index];
      if (item) strip.scrollTo({ left: item.offsetLeft - strip.offsetLeft, behavior: 'smooth' });
      paint();
    };
    const step = (result) => {
      Object.assign(st, result);
      if (result.moved) goTo(result.index);
      return result.moved;
    };
    strip.addEventListener('wheel', (e) => {
      // One wheel gesture = one step; never let momentum skip images.
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) && !e.shiftKey) return;
      e.preventDefault();
      step(FLIX.galleryWheel(st, e.deltaY, e.deltaX || (e.shiftKey ? e.deltaY : 0)));
    }, { passive: false });
    let drag = null;
    strip.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      delete strip.dataset.dragged;
    });
    strip.addEventListener('pointerup', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag = null;
      if (Math.abs(dx) > Math.abs(dy) && step(FLIX.galleryDrag(st, dx))) {
        strip.dataset.dragged = '1';
        setTimeout(() => delete strip.dataset.dragged, 250);
      }
    });
    strip.addEventListener('pointercancel', () => { drag = null; });
    strip.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); step(FLIX.galleryStep(st, 1)); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(FLIX.galleryStep(st, -1)); }
    });
    // Native scrollbar/keyboard scrolling still snaps; keep the
    // counter honest when it lands on a new item.
    let scrollTick = null;
    strip.addEventListener('scroll', () => {
      if (scrollTick) return;
      scrollTick = setTimeout(() => {
        scrollTick = null;
        let best = st.index;
        let bestDist = Infinity;
        [...strip.children].forEach((item, i) => {
          const dist = Math.abs((item.offsetLeft - strip.offsetLeft) - strip.scrollLeft);
          if (dist < bestDist) { bestDist = dist; best = i; }
        });
        if (best !== st.index) { st.index = best; paint(); }
      }, 120);
    });
    const prev = h('button', {
      class: 'adflix-gallery-arrow prev', type: 'button', 'aria-label': 'Previous picture',
      onclick: () => step(FLIX.galleryStep(st, -1, Date.now(), true)),
    }, '‹');
    const next = h('button', {
      class: 'adflix-gallery-arrow next', type: 'button', 'aria-label': 'Next picture',
      onclick: () => step(FLIX.galleryStep(st, 1, Date.now(), true)),
    }, '›');
    // Arrows are explicit steps and bypass the gesture cooldown.
    const wrap = h('div', { class: 'adflix-gallery-wrap' }, strip,
      gallery.length > 1 ? prev : null,
      gallery.length > 1 ? next : null,
      gallery.length > 1 ? h('div', { class: 'adflix-gallery-pos' }, dots, counter) : null);
    requestAnimationFrame(() => { if (st.index) goTo(st.index); paint(); });
    return wrap;
  }
  // One filmography row card: every row opens the video detail
  // (owned or not); a missing thumb is a title-initial placeholder,
  // never a blank box.
  function filmographyCard(row, ctx = {}) {
    const href = row.ownedFilmId
      ? FLIX.videoHref({ filmId: row.ownedFilmId }, ctx)
      : row.providerId
        ? FLIX.videoHref({ kind: row.kind, providerId: row.providerId }, ctx)
        : null;
    const initial = (String(row.title || '?').trim()[0] || '?').toUpperCase();
    const isMovie = row.kind === 'movie';
    const overlay = [row.date || row.year,
      row.durationMin ? `${row.durationMin} min` : null, row.studio]
      .filter(Boolean).join(' · ');
    const chips = (row.performers || []).slice(0, 6);
    const body = [
      h('span', {
        class: `adflix-filmography-poster${isMovie ? ' adflix-movie-poster' : ''}${row.image ? '' : ' adflix-filmography-noimg'}`,
      },
      row.image ? h('img', {
        src: row.image, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg,
      }) : null,
      h('span', { class: 'adflix-filmography-initial', 'aria-hidden': 'true' }, initial),
      row.rating ? h('span', { class: 'adflix-rating-badge' },
        `★ ${Number(row.rating).toFixed(1)}`) : null,
      FLIX.coverLabel(row.coverSide)
        ? h('span', { class: 'chip adflix-back-label' }, FLIX.coverLabel(row.coverSide))
        : null,
      overlay ? h('span', { class: 'adflix-movie-overlay' }, overlay) : null),
      h('span', { class: 'adflix-filmography-title' }, row.title),
      chips.length ? h('span', { class: 'adflix-performer-chips' },
        chips.map((perf) => h('span', {
          class: `chip adflix-performer-chip ${FLIX.genderClass(perf.gender)}`,
          title: perf.gender || undefined,
        }, perf.name))) : null,
      !isMovie ? h('span', { class: 'muted small' },
        [row.year, row.studio, row.durationMin ? `${row.durationMin} min` : null]
          .filter(Boolean).join(' · ')) : null,
      row.ownedFilmId
        ? h('span', { class: 'chip adflix-owned' }, 'In your library')
        : h('span', { class: 'chip adflix-not-owned' }, 'Not in your library'),
    ];
    const cls = `adflix-filmography-card${isMovie ? ' adflix-movie-card' : ' adflix-scene-card'}`;
    return href
      ? h('a', { class: cls, 'data-kind': 'video', href, title: row.title }, body)
      : h('div', { class: `${cls} not-owned` }, body);
  }
  const infoTableNode = (rows) => (rows && rows.length
    ? h('table', { class: 'adflix-info-table' },
      h('tbody', null, rows.map((row) => h('tr', null,
        h('th', null, row.label), h('td', null, row.value)))))
    : null);

  // Filmography tab with server pagination + server-side search
  // (3.2.7): first page from the payload, Load more fetches the next
  // TPDB page, search asks TPDB (client filter only when the route
  // refused the query, flagged by the server).
  const filmographyStates = {};
  function filmographyPanelFor({ stateKey, kind, initialRows, total, share, query, ctx, endpoint = '/api/hub/adflix/performer/filmography' }) {
    const st = filmographyStates[stateKey] || (filmographyStates[stateKey] = {
      q: '', rows: null, total: null, page: 1, hasMore: null, loading: false, error: null, searchMode: null,
    });
    if (st.rows === null && !st.q) {
      st.rows = initialRows || [];
      st.total = total;
      st.hasMore = total !== null && total !== undefined ? st.rows.length < total : st.rows.length >= 25;
    }
    const fetchPage = async (page, q, append) => {
      st.loading = true;
      st.error = null;
      render(false);
      try {
        const params = new URLSearchParams({ ...query, kind, page: String(page) });
        if (q) params.set('q', q);
        const d = await api(`${endpoint}?${params}`);
        st.rows = append ? FLIX.mergeFilmography(st.rows, d.rows) : d.rows;
        st.total = d.total;
        st.page = d.page;
        st.hasMore = d.hasMore;
        st.searchMode = d.searchMode;
      } catch (e) {
        st.error = e.message;
      } finally {
        st.loading = false;
        if (route().id === 'adflix') render(false);
      }
    };
    let debounce = null;
    const search = h('input', {
      class: 'field small', type: 'search', value: st.q,
      placeholder: `Search ${kind} on TPDB`, 'aria-label': `Search ${kind}`,
    });
    search.addEventListener('input', () => {
      st.q = search.value;
      clearTimeout(debounce);
      debounce = setTimeout(() => fetchPage(1, st.q.trim(), false), 400);
    });
    const rows = st.rows || [];
    const shownRows = st.searchMode === 'client' && st.q
      ? rows.filter((r) => FLIX.foldText(r.title).includes(FLIX.foldText(st.q))
        || FLIX.foldText(r.studio).includes(FLIX.foldText(st.q)))
      : rows;
    const ownedLoaded = rows.filter((r) => r.ownedFilmId).length;
    const ownedCount = share ? Math.max(share.owned, ownedLoaded) : ownedLoaded;
    const totalKnown = st.q ? st.total : (total ?? st.total);
    return h('div', null,
      h('div', { class: 'toolbar adflix-filmography-bar' }, search,
        h('span', { class: 'muted small' },
          totalKnown !== null && totalKnown !== undefined
            ? `${num(ownedCount)} of ${num(totalKnown)} ${kind} in your library`
              + (share && !st.q ? ` (${share.pct}%)` : '')
              + ` · showing ${num(shownRows.length)}`
            : `${num(ownedCount)} in your library · showing ${num(shownRows.length)}`)),
      st.error ? h('p', { class: 'err' }, `Could not load ${kind}: ${st.error}`,
        ' ', h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: () => fetchPage(st.page, st.q.trim(), false),
        }, 'Try again')) : null,
      st.loading ? h('p', { class: 'muted small' }, `Loading ${kind} ...`) : null,
      !shownRows.length && !st.loading
        ? h('p', { class: 'empty' }, st.q
          ? `No ${kind} match this search.`
          : `No ${kind} reported by TPDB for this performer yet. Refresh from TPDB on the Info & sites tab.`)
        : h('div', {
          class: `adflix-filmography-grid${kind === 'movies' ? ' adflix-movie-grid' : ''}`,
        }, shownRows.map((row) => filmographyCard(row, ctx))),
      st.hasMore && !st.loading ? h('p', null, h('button', {
        class: 'btn ghost', type: 'button',
        onclick: () => fetchPage(st.page + 1, st.q.trim(), true),
      }, totalKnown !== null && totalKnown !== undefined
        ? `Load more (${num(Math.max(0, totalKnown - rows.length))} more)`
        : 'Load more')) : null);
  }

  // --- Adflix performer page (3.2.6) ------------------------------------
  // TPDB-style layout in Grabbit's design: hero gallery strip with
  // lightbox + primary-picture choice, name/bio/rating, local
  // favourite/follow/own stars, info table (real data only), external
  // sites, collection share, and tabs: In your library (existing watch
  // route), Scenes, Movies (cached TPDB filmography, exact owned
  // badges, no download automation), Info & sites, Accounts (the
  // universal profile link panel + TPDB link state). The detail comes
  // from GET /api/hub/adflix/performer (server-cached, TTL + manual
  // refresh); an unlinked performer gets the existing metadata picker.
  const performerPages = {}; // name -> { loading, payload, error }
  const performerTabState = {}; // name|kind -> { q, shown, sitesExpanded }
  let performerLightbox = null; // { name, index }
  function loadPerformerPage(name, force = false) {
    const row = performerPages[name];
    if (row && (row.loading || (row.payload && !force))) return;
    performerPages[name] = { loading: true, payload: row && row.payload, error: null };
    api(`/api/hub/adflix/performer?name=${encodeURIComponent(name)}`)
      .then((d) => { performerPages[name] = { loading: false, payload: d, error: null }; })
      .catch((e) => { performerPages[name] = { loading: false, payload: null, error: e.message }; })
      .finally(() => { if (route().id === 'adflix') render(false); });
  }
  function applyPerformerPayload(name, payload) {
    performerPages[name] = { loading: false, payload, error: null };
    if (state.filmPerformers) {
      state.filmPerformers[name] = {
        image: payload.image, metaSource: payload.metaSource, override: payload.override,
        detail: payload.detail || null, favourite: payload.favourite,
        following: payload.following, userRating: payload.userRating,
        primaryImage: payload.primaryImage,
      };
    }
  }
  async function savePerformerPrefs(name, patch) {
    try {
      const d = await api('/api/hub/adflix/performer/prefs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ...patch }),
      });
      applyPerformerPayload(name, d.performer);
      render(false);
    } catch (e) { toast(`Could not save: ${e.message}`); }
  }
  function viewAdflixPerformer(name, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('performers');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const entry = FLIX.performersFromFilms(state.films).find((e) => e.name === name);
    if (!entry) {
      return [...head,
        h('p', { class: 'empty' }, 'That performer is not named in the Adflix library any more.'),
        h('p', null, h('a', { class: 'btn small ghost', href: '#/adflix/performers' }, 'All performers'))];
    }
    loadPerformerPage(name);
    const pageRow = performerPages[name] || {};
    const payload = pageRow.payload;
    const card = FLIX.performerCard(entry, state.filmPerformers);
    const ownFilms = FLIX.filterFilms(state.films, { actor: name });
    const tabStateKey = `${name}|tab`;
    const ctl = performerTabState[tabStateKey]
      || (performerTabState[tabStateKey] = { q: '', shown: 24, sitesExpanded: false, libraryQ: '' });
    const tabs = FLIX.performerTabs({
      linked: !!(payload && payload.linked),
      libraryCount: ownFilms.length,
      scenesCount: payload && payload.counts ? payload.counts.scenes : null,
      moviesCount: payload && payload.counts ? payload.counts.movies : null,
    });
    const activeTab = tabs.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'library';
    const tabHref = (id) => `${FLIX.performerHref(name)}${id === 'library' ? '' : `?tab=${id}`}`;
    const rating = payload ? payload.rating : card.rating;
    const starRow = FLIX.starText(rating)
      ? h('span', { class: 'adflix-stars', title: `TPDB rating ${rating} of 5` },
        FLIX.starText(rating), ` ${Number(rating).toFixed(1)}`)
      : null;
    const userStars = h('span', { class: 'adflix-user-stars', role: 'group', 'aria-label': 'Your rating' },
      [1, 2, 3, 4, 5].map((n) => h('button', {
        class: `adflix-star-btn${payload && payload.userRating >= n ? ' on' : ''}`,
        type: 'button', title: `Rate ${n} of 5`, 'aria-label': `Rate ${n} of 5`,
        onclick: () => savePerformerPrefs(name, {
          userRating: payload && payload.userRating === n ? null : n,
        }),
      }, '★')));
    const gallery = payload && payload.gallery && payload.gallery.length
      ? payload.gallery
      : (performerImage(name)
        ? [{ key: 'current', source: 'Library', src: performerImage(name), primary: false }] : []);
    const galleryNode = gallery.length
      ? galleryStrip(gallery, `performer:${name}`, {
        label: `${name} pictures`,
        onPick: (i) => { performerLightbox = { name, index: i }; render(false); },
      })
      : h('div', { class: 'adflix-gallery adflix-gallery-empty creator', 'data-kind': 'avatar' },
        CR.avatarDisc(card, { big: true }));
    const lightboxItem = performerLightbox && performerLightbox.name === name
      ? gallery[Math.min(performerLightbox.index, gallery.length - 1)] : null;
    const lightbox = lightboxItem ? h('div', {
      class: 'adflix-lightbox creator', role: 'dialog', 'aria-label': `${name} picture`,
      'data-kind': 'avatar',
      onclick: (e) => { if (e.target === e.currentTarget) { performerLightbox = null; render(false); } },
    },
    h('img', {
      class: 'creator-face', src: lightboxItem.src, alt: '', 'data-kind': 'avatar',
      onerror: dropBrokenImg,
    }),
    h('div', { class: 'adflix-lightbox-bar' },
      h('span', { class: 'muted small' }, `${lightboxItem.source} · ${performerLightbox.index + 1} of ${gallery.length}`),
      gallery.length > 1 ? h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: () => {
          performerLightbox.index = (performerLightbox.index - 1 + gallery.length) % gallery.length;
          render(false);
        },
      }, 'Previous') : null,
      gallery.length > 1 ? h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: () => {
          performerLightbox.index = (performerLightbox.index + 1) % gallery.length;
          render(false);
        },
      }, 'Next') : null,
      lightboxItem.key !== 'current' && !lightboxItem.primary ? h('button', {
        class: 'btn small', type: 'button',
        onclick: () => savePerformerPrefs(name, { primaryImage: lightboxItem.key }),
      }, 'Set as primary picture') : null,
      lightboxItem.primary ? h('span', { class: 'chip' }, 'Primary picture') : null,
      h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: () => { performerLightbox = null; render(false); },
      }, 'Close'))) : null;
    const collection = payload && payload.collection && payload.collection.all;
    const infoTable = payload ? infoTableNode(payload.infoRows) : null;
    const sites = payload ? FLIX.sitesView(payload.sites, { expanded: ctl.sitesExpanded }) : { shown: [], total: 0, hasMore: false };
    const sitesNode = sites.total ? h('div', { class: 'adflix-sites' },
      h('h3', null, 'External sites'),
      h('div', { class: 'adflix-chips' }, sites.shown.map((site) => h('a', {
        class: 'chip', href: site.url, target: '_blank', rel: 'noopener noreferrer',
      }, site.name))),
      sites.hasMore ? h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: () => { ctl.sitesExpanded = true; render(false); },
      }, `Show more (${num(sites.total - sites.shown.length)} more)`) : null,
      ctl.sitesExpanded && sites.total > 6 ? h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: () => { ctl.sitesExpanded = false; render(false); },
      }, 'Show less') : null) : null;
    const linkPanel = !payload ? null : payload.linked
      ? h('div', { class: 'adflix-link-panel' },
        h('p', { class: 'muted small' },
          `Linked to TPDB${payload.override ? ` as ${payload.override.name}` : ''}. `,
          payload.detailFetchedAt
            ? `Detail fetched ${payload.detailFetchedAt.slice(0, 10)}${payload.detailStale ? ' (stale)' : ''}.`
            : 'No detail cached yet.'),
        h('div', { class: 'toolbar' },
          h('button', {
            class: 'btn small', type: 'button',
            onclick: async () => {
              try {
                const d = await api('/api/hub/adflix/performer/refresh', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name }),
                });
                applyPerformerPayload(name, d);
                toast('Performer detail refreshed');
                render(false);
              } catch (e) { toast(`Refresh failed: ${e.message}`); }
            },
          }, 'Refresh from TPDB'),
          h('a', { class: 'btn small ghost', href: FLIX.metadataHref({ kind: 'performer', target: name }) },
            'Change TPDB match'),
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: async () => {
              try {
                await api('/api/hub/adflix/meta/unlink', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ targetType: 'performer', target: name }),
                });
                delete performerPages[name];
                state.films = null;
                loadFilms(false);
                toast('TPDB link removed; library metadata restored');
                render(false);
              } catch (e) { toast(`Unlink failed: ${e.message}`); }
            },
          }, 'Unlink TPDB')))
      : h('div', { class: 'adflix-link-panel' },
        h('p', { class: 'muted small' },
          'Not linked to TPDB yet. Linking adds bio, pictures, sites and filmography; ',
          'nothing is applied until you pick and confirm a match.'),
        payload.tpdbConfigured
          ? h('a', { class: 'btn small', href: FLIX.metadataHref({ kind: 'performer', target: name }) },
            'Find on TPDB')
          : h('p', { class: 'muted small' },
            'TPDB is not configured: set TPDB_API_KEY in the server environment to enable search.'));
    const identity = payload
      ? FLIX.identityView(payload.identity, { providerId: payload.override && payload.override.providerId }) : null;
    const identityNode = identity ? h('div', { class: 'adflix-link-panel' },
      h('p', { class: 'muted small' }, 'Mecloud ID ',
        h('code', { title: identity.id }, identity.shortId),
        identity.profileCount > 1 ? ` · ${num(identity.profileCount)} profiles in the Metadata Hub` : null),
      identity.hasDetails && identity.otherProfiles.length && identity.profileCount > 1
        ? h('div', { class: 'adflix-chips' }, h('span', { class: 'muted small' }, 'Other profiles:'),
          identity.otherProfiles.map((p) => h('span', { class: 'chip' }, p.kind ? `${p.name} (${p.kind})` : p.name)))
        : null,
      identity.accounts.length
        ? h('div', { class: 'adflix-chips' }, h('span', { class: 'muted small' }, 'Accounts:'),
          identity.accounts.map((a) => {
            const label = `${a.platform}: ${a.handle}${a.verified ? ' ✓' : ''}`;
            const title = a.verified ? 'Verified account' : 'Unverified account';
            return a.url
              ? h('a', { class: 'chip', href: a.url, target: '_blank', rel: 'noopener noreferrer', title }, label)
              : h('span', { class: 'chip', title }, label);
          }))
        : null) : null;
    const filmographyPanel = (kind) => filmographyPanelFor({
      stateKey: `${name}|${kind}|${payload && payload.detailFetchedAt ? payload.detailFetchedAt : ''}`,
      kind,
      initialRows: payload ? payload[kind] : [],
      total: payload && payload.counts ? payload.counts[kind] : null,
      share: payload && payload.collection ? payload.collection[kind] : null,
      query: { name },
      ctx: { actor: name },
    });
    const libraryPanel = (() => {
      const shownFilms = FLIX.filterFilms(ownFilms, { q: ctl.libraryQ });
      const search = h('input', {
        class: 'field small', type: 'search', value: ctl.libraryQ,
        placeholder: "Search this performer's films", 'aria-label': 'Search these films',
      });
      search.addEventListener('input', () => { ctl.libraryQ = search.value; render(false); });
      return h('div', null,
        h('div', { class: 'toolbar' }, search, filmPlayButtons(shownFilms),
          h('span', { class: 'muted small' }, `${num(shownFilms.length)} of ${num(ownFilms.length)} films`)),
        shownFilms.length
          ? h('div', { class: 'media-grid film-grid' },
            shownFilms.slice(0, 120).map((it) => filmTile(it, new URLSearchParams({ actor: name }))))
          : h('p', { class: 'empty' }, 'No films match this search.'),
        shownFilms.length > 120 ? h('p', { class: 'muted small' }, 'First 120 shown.') : null);
    })();
    const relatedChips = entry.related.length
      ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, 'Studios:'),
        entry.related.map((rel) => h('a', {
          class: 'chip', href: FLIX.studioHref(rel.name), title: `${num(rel.films)} films in Adflix`,
        }, `${rel.name} (${num(rel.films)})`))) : null;
    const panels = {
      library: libraryPanel,
      scenes: filmographyPanel('scenes'),
      movies: filmographyPanel('movies'),
      info: h('div', { class: 'u-panel-body' },
        infoTable || h('p', { class: 'muted small' },
          payload && payload.linked
            ? 'TPDB reported no extra info for this performer yet.'
            : 'No performer info yet. Link this performer to TPDB to add bio, details and sites.'),
        sitesNode, relatedChips, linkPanel),
      accounts: h('div', { class: 'u-panel-body' },
        h('p', { class: 'muted small' },
          payload && payload.linked
            ? `TPDB: linked${payload.override ? ` as ${payload.override.name}` : ''}. `
            : 'TPDB: not linked. ',
          h('a', { href: tabHref('info') }, 'Performer info & link state')),
        identityNode,
        PL.externalLinkPanel(
          { app: 'adflix', kind: 'performer', refId: name, name, audience: 'adult' },
          { onChanged: () => render(false) })),
    };
    return [
      ...head,
      h('section', { class: 'adflix-performer-hero creator', 'data-kind': 'avatar' },
        galleryNode,
        h('div', { class: 'adflix-performer-main' },
          h('h1', { class: 'adflix-performer-title performer-name' }, name, ' ',
            h('span', { class: 'chip adult' }, '18+'),
            payload && payload.linked ? h('span', { class: 'chip adflix-tpdb' }, 'TPDB') : null),
          h('p', { class: 'muted adflix-performer-subline' },
            [card.age !== null ? `${card.age} years` : null, card.country, card.gender,
              `${num(ownFilms.length)} ${ownFilms.length === 1 ? 'film' : 'films'} in your library`]
              .filter(Boolean).join(' · ')),
          starRow || userStars ? h('p', { class: 'adflix-performer-rating' }, starRow, ' ', userStars) : null,
          payload && payload.bio ? h('p', { class: 'adflix-performer-bio' }, payload.bio) : null,
          payload && payload.collection && (payload.collection.scenes || payload.collection.movies)
            ? h('div', { class: 'adflix-collection' },
              ['scenes', 'movies'].map((kind) => {
                const share = payload.collection[kind];
                return share ? h('span', { class: 'adflix-collection-row' },
                  h('span', { class: 'adflix-collection-bar' },
                    h('span', { style: `width: ${share.pct}%` })),
                  `You own ${num(share.owned)} of ${num(share.total)} known ${kind} (${share.pct}%)`) : null;
              }))
            : collection ? h('p', { class: 'adflix-collection' },
              `You own ${num(collection.owned)} of ${num(collection.total)} known scenes/movies (${collection.pct}%)`) : null,
          h('div', { class: 'toolbar adflix-performer-actions' },
            h('button', {
              class: `btn small${payload && payload.favourite ? '' : ' ghost'}`, type: 'button',
              'aria-pressed': payload && payload.favourite ? 'true' : 'false',
              onclick: () => savePerformerPrefs(name, { favourite: !(payload && payload.favourite) }),
            }, payload && payload.favourite ? '♥ Favourite' : '♡ Favourite'),
            h('button', {
              class: `btn small${payload && payload.following ? '' : ' ghost'}`, type: 'button',
              'aria-pressed': payload && payload.following ? 'true' : 'false',
              onclick: () => savePerformerPrefs(name, { following: !(payload && payload.following) }),
            }, payload && payload.following ? 'Following' : 'Follow'),
            filmPlayButtons(ownFilms)),
          pageRow.loading && !payload ? h('p', { class: 'muted small' }, 'Loading performer detail ...') : null,
          pageRow.error ? h('p', { class: 'err' }, `Performer detail unavailable: ${pageRow.error}`,
            ' ', h('button', {
              class: 'btn small ghost', type: 'button',
              onclick: () => { loadPerformerPage(name, true); render(false); },
            }, 'Try again')) : null,
          payload && payload.warning ? h('p', { class: 'muted small' }, payload.warning) : null)),
      h('div', { class: 'toolbar adflix-performer-tabs', role: 'navigation', 'aria-label': 'Performer sections' },
        tabs.map((tab) => h('a', {
          class: `btn small ${tab.id === activeTab ? '' : 'ghost'}`, href: tabHref(tab.id),
          'aria-current': tab.id === activeTab ? 'page' : null,
        }, tab.count !== null && tab.count !== undefined ? `${tab.label} (${num(tab.count)})` : tab.label))),
      panels[activeTab],
      lightbox,
    ];
  }

  // --- Adflix studio page = TPDB site (3.2.8) ---------------------------
  // Logo hero banner, name + site URL, TPDB + own rating, favourite,
  // info table, collection share, and tabs: In your library /
  // Scenes / Movies (distinct TPDB filmography, paged + searched,
  // owned badges, portrait front-cover movie cards, landscape
  // scenes) / Info & link. Linking is the manual picker confirm;
  // unlink restores the local studio.
  const studioPages = {};
  const studioTabState = {};
  function loadStudioPage(name, force = false) {
    const row = studioPages[name];
    if (row && (row.loading || (row.payload && !force))) return;
    studioPages[name] = { loading: true, payload: row && row.payload, error: null };
    api(`/api/hub/adflix/studio?name=${encodeURIComponent(name)}`)
      .then((d) => { studioPages[name] = { loading: false, payload: d, error: null }; })
      .catch((e) => { studioPages[name] = { loading: false, payload: null, error: e.message }; })
      .finally(() => { if (route().id === 'adflix') render(false); });
  }
  function applyStudioPayload(name, payload) {
    studioPages[name] = { loading: false, payload, error: null };
    if (state.filmStudios) {
      state.filmStudios[name] = {
        linked: payload.linked, logo: payload.logo, banner: payload.banner,
        rating: payload.rating, favourite: payload.favourite,
        userRating: payload.userRating, override: payload.override,
        detail: payload.detail || null,
      };
    }
  }
  async function saveStudioPrefs(name, patch) {
    try {
      const d = await api('/api/hub/adflix/studio/prefs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ...patch }),
      });
      applyStudioPayload(name, d.studio);
      render(false);
    } catch (e) { toast(`Could not save: ${e.message}`); }
  }
  function viewAdflixStudio(name, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('studios');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const entry = FLIX.studiosFromFilms(state.films).find((e) => e.name === name);
    if (!entry) {
      return [...head,
        h('p', { class: 'empty' }, 'That studio is not in the Adflix library any more.'),
        h('p', null, h('a', { class: 'btn small ghost', href: '#/adflix/studios' }, 'All studios'))];
    }
    loadStudioPage(name);
    const pageRow = studioPages[name] || {};
    const payload = pageRow.payload;
    const ownFilms = FLIX.filterFilms(state.films, { studio: name });
    const ctl = studioTabState[name] || (studioTabState[name] = { libraryQ: '' });
    const tab = ['library', 'scenes', 'movies', 'info'].includes(params.get('tab'))
      ? params.get('tab') : 'library';
    const tabHref = (id) => `${FLIX.studioHref(name)}${id === 'library' ? '' : `?tab=${id}`}`;
    const tabs = [
      { id: 'library', label: 'In your library', count: ownFilms.length },
      { id: 'scenes', label: 'Scenes', count: payload && payload.counts ? payload.counts.scenes : null },
      { id: 'movies', label: 'Movies', count: payload && payload.counts ? payload.counts.movies : null },
      { id: 'info', label: 'Info & link', count: null },
    ];
    const initial = (String(name).trim()[0] || '?').toUpperCase();
    const heroImg = payload && (payload.bannerImage || payload.logoImage);
    const tpdbStars = payload && FLIX.starText(payload.rating)
      ? h('span', { class: 'adflix-stars', title: `TPDB rating ${payload.rating} of 5` },
        FLIX.starText(payload.rating), ` ${Number(payload.rating).toFixed(1)} TPDB`) : null;
    const ownStars = h('span', { class: 'adflix-user-stars', role: 'group', 'aria-label': 'Your rating' },
      [1, 2, 3, 4, 5].map((n) => h('button', {
        class: `adflix-star-btn${payload && payload.userRating >= n ? ' on' : ''}`,
        type: 'button', title: `Rate ${n} of 5`, 'aria-label': `Rate ${n} of 5`,
        onclick: () => saveStudioPrefs(name, {
          userRating: payload && payload.userRating === n ? null : n,
        }),
      }, '★')), h('span', { class: 'muted small' }, 'Your rating'));
    const filmographyPanel = (kind) => (payload && payload.linked
      ? filmographyPanelFor({
        stateKey: `studio:${name}|${kind}|${payload.detailFetchedAt || ''}`,
        kind,
        initialRows: payload[kind],
        total: payload.counts ? payload.counts[kind] : null,
        share: payload.collection ? payload.collection[kind] : null,
        query: { name },
        ctx: { studio: name },
        endpoint: '/api/hub/adflix/studio/filmography',
      })
      : h('p', { class: 'empty' },
        'Link this studio to its TPDB site to see the full ',
        kind, ' filmography. ',
        h('a', { href: FLIX.metadataHref({ kind: 'studio', target: name }) }, 'Link studio')));
    const libraryPanel = (() => {
      const shownFilms = FLIX.filterFilms(ownFilms, { q: ctl.libraryQ });
      const search = h('input', {
        class: 'field small', type: 'search', value: ctl.libraryQ,
        placeholder: "Search this studio's films", 'aria-label': 'Search these films',
      });
      search.addEventListener('input', () => { ctl.libraryQ = search.value; render(false); });
      return h('div', null,
        h('div', { class: 'toolbar' }, search, filmPlayButtons(shownFilms),
          h('span', { class: 'muted small' }, `${num(shownFilms.length)} of ${num(ownFilms.length)} films`)),
        shownFilms.length
          ? h('div', { class: 'media-grid film-grid' },
            shownFilms.slice(0, 120).map((it) => filmTile(it, new URLSearchParams({ studio: name }))))
          : h('p', { class: 'empty' }, 'No films match this search.'),
        shownFilms.length > 120 ? h('p', { class: 'muted small' }, 'First 120 shown.') : null,
        entry.related.length ? h('div', { class: 'adflix-chips' },
          h('span', { class: 'muted small' }, 'Performers named:'),
          entry.related.map((rel) => h('a', {
            class: 'chip', href: FLIX.performerHref(rel.name),
            title: `${num(rel.films)} films in Adflix`,
          }, `${rel.name} (${num(rel.films)})`))) : null);
    })();
    const linkPanel = h('div', { class: 'adflix-link-panel' },
      h('h3', null, 'TPDB site link'),
      payload && payload.linked
        ? h('div', null,
          h('p', null, h('span', { class: 'chip adflix-tpdb' }, 'TPDB'),
            ` Linked as ${payload.siteName || name}`,
            payload.detailStale ? ' (detail refreshing)' : ''),
          h('div', { class: 'toolbar' },
            h('button', {
              class: 'btn small ghost', type: 'button',
              onclick: async () => {
                try {
                  const d = await api('/api/hub/adflix/studio/refresh', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name }),
                  });
                  applyStudioPayload(name, d);
                  toast('Studio refreshed from TPDB');
                } catch (e) { toast(e.message); }
                render(false);
              },
            }, 'Refresh from TPDB'),
            h('a', {
              class: 'btn small ghost',
              href: FLIX.metadataHref({ kind: 'studio', target: name }),
            }, 'Change site'),
            h('button', {
              class: 'btn small ghost', type: 'button',
              onclick: async () => {
                try {
                  await api('/api/hub/adflix/meta/unlink', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ targetType: 'studio', target: name }),
                  });
                  delete studioPages[name];
                  state.films = null;
                  loadFilms(true);
                  toast('TPDB site unlinked; local studio restored');
                } catch (e) { toast(e.message); }
                render(false);
              },
            }, 'Unlink TPDB site')))
        : h('div', null,
          h('p', { class: 'muted small' },
            'Not linked yet. Search TPDB sites and confirm the match yourself; ',
            'an exact name match is only a suggestion, nothing is auto-linked.'),
          state.tpdbConfigured
            ? h('a', {
              class: 'btn small',
              href: FLIX.metadataHref({ kind: 'studio', target: name }),
            }, 'Link to TPDB site')
            : h('p', { class: 'muted small' },
              'TPDB is not configured: set TPDB_API_KEY in the server environment to enable search.')));
    const panels = {
      library: libraryPanel,
      scenes: filmographyPanel('scenes'),
      movies: filmographyPanel('movies'),
      info: h('div', { class: 'u-panel-body' },
        (payload && infoTableNode(payload.infoRows)) || h('p', { class: 'muted small' },
          payload && payload.linked
            ? 'TPDB reported no extra info for this site yet.'
            : 'No site info yet. Link this studio to its TPDB site.'),
        linkPanel),
    };
    return [...head,
      h('section', { class: 'adflix-studio-hero' },
        heroImg ? h('img', {
          class: `adflix-studio-banner${payload.bannerImage ? '' : ' adflix-studio-banner-logo'}`,
          src: heroImg, alt: '', 'data-media-bg': '1', onerror: dropBrokenImg,
        }) : h('span', { class: 'adflix-studio-banner adflix-studio-noimg', 'aria-hidden': 'true' }, initial),
        h('div', { class: 'adflix-studio-hero-bar' },
          payload && payload.logoImage && payload.bannerImage
            ? h('img', {
              class: 'adflix-studio-hero-logo', src: payload.logoImage, alt: '',
              'data-media-bg': '1', onerror: dropBrokenImg,
            }) : null,
          h('h1', { class: 'adflix-studio-title' }, name, ' ',
            h('span', { class: 'chip adult' }, '18+'),
            payload && payload.linked ? h('span', { class: 'chip adflix-tpdb' }, 'TPDB site') : null))),
      h('p', { class: 'muted adflix-performer-subline' },
        [`${num(ownFilms.length)} ${ownFilms.length === 1 ? 'film' : 'films'} in your library`,
          payload && payload.siteName && payload.siteName !== name ? `TPDB: ${payload.siteName}` : null,
          payload && payload.shortName ? payload.shortName : null].filter(Boolean).join(' · '),
        payload && payload.url ? h('span', null, ' · ',
          h('a', { href: payload.url, target: '_blank', rel: 'noopener noreferrer' }, payload.url)) : null),
      tpdbStars || ownStars
        ? h('p', { class: 'adflix-performer-rating' }, tpdbStars, ' ', ownStars) : null,
      payload && payload.collection && (payload.collection.scenes || payload.collection.movies)
        ? h('div', { class: 'adflix-collection' },
          ['scenes', 'movies'].map((kind) => {
            const share = payload.collection[kind];
            return share ? h('span', { class: 'adflix-collection-row' },
              h('span', { class: 'adflix-collection-bar' },
                h('span', { style: `width: ${share.pct}%` })),
              `You own ${num(share.owned)} of ${num(share.total)} known ${kind} (${share.pct}%)`) : null;
          })) : null,
      h('div', { class: 'toolbar adflix-performer-actions' },
        h('button', {
          class: `btn small${payload && payload.favourite ? '' : ' ghost'}`, type: 'button',
          'aria-pressed': payload && payload.favourite ? 'true' : 'false',
          onclick: () => saveStudioPrefs(name, { favourite: !(payload && payload.favourite) }),
        }, payload && payload.favourite ? '♥ Favourite' : '♡ Favourite'),
        filmPlayButtons(ownFilms)),
      pageRow.loading && !payload ? h('p', { class: 'muted small' }, 'Loading studio detail ...') : null,
      pageRow.error ? h('p', { class: 'err' }, `Studio detail unavailable: ${pageRow.error}`,
        ' ', h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: () => { loadStudioPage(name, true); render(false); },
        }, 'Try again')) : null,
      payload && payload.warning ? h('p', { class: 'muted small' }, payload.warning) : null,
      h('div', { class: 'toolbar adflix-performer-tabs', role: 'navigation', 'aria-label': 'Studio sections' },
        tabs.map((t) => h('a', {
          class: `btn small ${t.id === tab ? '' : 'ghost'}`, href: tabHref(t.id),
          'aria-current': t.id === tab ? 'page' : null,
        }, t.count !== null && t.count !== undefined ? `${t.label} (${num(t.count)})` : t.label))),
      panels[tab],
    ];
  }
  // One studio or performer: shared header, related chips (performers on
  // a studio page, studios on a performer page, each linking to its real
  // page), genre chips into the films search, and the films grid with
  // the films page's own search/sort and Show more paging. A tile keeps
  // the films page address (?studio=/&actor= plus open), so the existing
  // player opens unchanged over exactly this list.
  function viewAdflixPage(kind, name, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const studio = kind === 'studio';
    const genre = kind === 'genre';
    const head = adflixHead(studio ? 'studios' : genre ? 'genres' : 'performers');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const q = params.get('q') || '';
    const sort = params.get('sort') || '';
    const page = FLIX.pageView(state.films, kind, name, { q, sort });
    if (!page) {
      return [...head,
        h('p', { class: 'empty' }, studio
          ? 'That studio is not in the Adflix library any more.'
          : genre ? 'That genre is not named in the Adflix library any more.'
            : 'That performer is not named in the Adflix library any more.'),
        h('p', null, h('a', { class: 'btn small ghost', href: studio ? '#/adflix/studios' : genre ? '#/adflix/genres' : '#/adflix/performers' },
          studio ? 'All studios' : genre ? 'All genres' : 'All performers'))];
    }
    const { entry } = page;
    if (genre) {
      const tileQuery = new URLSearchParams({ genre: name });
      return [...head,
        h('h2', { class: 'film-row-h' }, name, ' ', filmPlayButtons(page.films)),
        h('p', { class: 'muted small' }, `${num(page.totalFilms)} films in Adflix with this genre. Counted from the loaded film list.`),
        entry.related.length ? h('div', { class: 'adflix-chips' },
          h('span', { class: 'muted small' }, 'Studios:'),
          entry.related.map((rel) => h('a', { class: 'chip', href: FLIX.studioHref(rel.name) }, `${rel.name} (${num(rel.films)})`))) : null,
        h('div', { class: 'media-grid film-grid' }, page.films.slice(0, 120).map((it) => filmTile(it, tileQuery))),
        page.films.length > 120 ? h('p', { class: 'muted small' }, 'First 120 shown.') : null];
    }
    const vm = studio
      ? CR.fromAdflixStudio(entry, { coverUrl: filmCoverUrl(entry) })
      : CR.fromAdflixPerformer(entry, { coverUrl: performerImage(name) });
    const meta = studio ? null : FLIX.performerMeta(name, state.filmPerformers);
    const span = filmYearSpan(entry);
    const pageHref = (changes) => {
      const n = new URLSearchParams();
      if (changes.q) n.set('q', changes.q);
      if (changes.sort) n.set('sort', changes.sort);
      const base = studio ? FLIX.studioHref(name) : FLIX.performerHref(name);
      return `${base}${n.toString() ? `?${n}` : ''}`;
    };
    const search = h('input', {
      class: 'field small', type: 'search', value: q, 'aria-label': 'Search these films',
      placeholder: studio ? 'Search this studio\'s films' : 'Search this performer\'s films',
    });
    const sortBtn = (label, key) => h('a', {
      class: `btn small ${sort === key ? '' : 'ghost'}`,
      href: pageHref({ q, sort: key }), 'aria-current': sort === key ? 'true' : null,
    }, label);
    const tileQuery = new URLSearchParams();
    if (studio) tileQuery.set('studio', name); else tileQuery.set('actor', name);
    if (q) tileQuery.set('q', q);
    if (sort) tileQuery.set('sort', sort);
    const grid = CR.applyMediaLayout(h('div', { class: 'media-grid film-grid' }), 'original');
    let shown = 0;
    let watched = 'all';
    const progress = filmProgress();
    const filmModel = (it) => CR.mediaItemModel(it, {
      kind: 'video',
      source: studio ? it.studio : (it.actors || [])[0] || null,
      sourceLabel: it.studio || 'Adflix',
      duration: it.runtime ? it.runtime * 60 : null,
      seen: Boolean((filmStateOf(it.id) || {}).seen || progress[it.id]),
      audience: 'adult',
    });
    const visibleFilms = () => {
      const pairs = page.films.map((it) => [filmModel(it), it]);
      const byModel = new Map(pairs);
      return CR.filterMediaItems(pairs.map(([m]) => m), { seen: watched }).map((m) => byModel.get(m));
    };
    const more = h('button', { class: 'btn ghost', type: 'button', onclick: () => showMore() }, 'Show more');
    function showMore() {
      const films = visibleFilms();
      grid.append(...films.slice(shown, shown + FILM_PAGE)
        .map((it) => CR.universalMediaCard(filmTile(it, tileQuery, progress[it.id]), filmModel(it))));
      shown = Math.min(films.length, shown + FILM_PAGE);
      more.hidden = shown >= films.length;
    }
    const redrawFilms = () => { shown = 0; grid.replaceChildren(); showMore(); };
    if (page.films.length) showMore();
    const mediaControls = CR.universalMediaControls({
      layout: 'original',
      onLayout: (v) => CR.applyMediaLayout(grid, v),
      seen: watched,
      onSeen: (v) => { watched = v; redrawFilms(); },
      note: 'Seen state is your Adflix viewing state on this server.',
    });
    const relatedChips = entry.related.length
      ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, studio ? 'Performers named:' : 'Studios:'),
        entry.related.map((rel) => h('a', {
          class: 'chip', href: studio ? FLIX.performerHref(rel.name) : FLIX.studioHref(rel.name),
          title: `${num(rel.films)} films in Adflix`,
        }, `${rel.name} (${num(rel.films)})`)))
      : null;
    const genreChips = entry.genres.length
      ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, 'Genres:'),
        entry.genres.map((genre) => h('a', {
          class: 'chip', href: FLIX.filmsHref({ q: genre.name }),
          title: 'Search Adflix films for this genre',
        }, `${genre.name} (${num(genre.films)})`)))
      : null;
    const honesty = studio
      ? 'Counted from the loaded film list; a studio is the folder its films sit under. No follow state exists for Adflix studios.'
      : 'Counted from the loaded film list; a performer is a name in a film\'s cast list. No follow state exists for Adflix performers.';
    return [
      ...head,
      CR.universalProfile({
        vm, num,
        avatarImgSrc: vm.coverUrl,
        onAvatarError: dropBrokenImg,
        subline: [studio ? 'Studio in Adflix' : 'Performer in Adflix', span,
          meta ? FLIX.metaSourceLabel(meta.metaSource) : null].filter(Boolean).join(' - '),
        stats: [
          { value: entry.films, label: 'films in Adflix' },
          ...(entry.related.length
            ? [{ value: entry.related.length, label: studio ? 'performers named' : 'studios in Adflix' }] : []),
        ],
        extra: h('p', { class: 'muted small' }, honesty),
        tabs: {
          videos: { count: page.totalFilms },
          photos: { available: false, reason: 'Adflix holds films only.' },
          accounts: true,
          info: true,
        },
        activeTab: 'videos',
        panels: {
          accounts: PL.externalLinkPanel(
            { app: 'adflix', kind: studio ? 'studio' : 'performer', refId: name, name, audience: 'adult' },
            { onChanged: () => render(false) }),
          videos: [
            h('div', { class: 'toolbar' },
              h('form', {
                class: 'adsf-search',
                onsubmit: (e) => { e.preventDefault(); location.hash = pageHref({ q: search.value.trim(), sort }); },
              }, search),
              sortBtn('Newest', ''), sortBtn('Release', 'year'), sortBtn('A-Z', 'title'),
              filmPlayButtons(page.films),
              q ? h('a', { class: 'chip', href: pageHref({ sort }), title: 'Clear the search' }, `Search: ${q} x`) : null),
            page.emptyKind
              ? h('p', { class: 'empty' }, 'No films match this search.')
              : [mediaControls, h('p', { class: 'muted small' }, `${num(page.films.length)} of ${num(page.totalFilms)} films`), grid, h('p', null, more)],
          ],
          info: h('div', { class: 'u-panel-body' }, relatedChips, genreChips,
            meta && meta.override
              ? h('p', { class: 'muted small' },
                `TPDB: ${meta.override.name}`,
                meta.override.aliases && meta.override.aliases.length
                  ? ` (also ${meta.override.aliases.join(', ')})` : '',
                meta.override.nationality ? ` · ${meta.override.nationality}` : '',
                meta.override.birthday ? ` · born ${meta.override.birthday}` : '',
                '. Confirmed by you; unlink it on the Metadata page.')
              : null,
            studio ? null : h('p', null,
              h('a', { class: 'btn small ghost', href: FLIX.metadataHref({ kind: 'performer', target: name }) },
                meta && meta.override ? 'Change TPDB metadata' : 'Find metadata (TPDB)')),
            h('p', { class: 'muted small' }, honesty,
              ' Related names come from the same film metadata; they are navigation, not a verified identity link.')),
        },
      }),
    ];
  }

  // --- Adflix video detail (3.2.7) --------------------------------------
  // TPDB-style scene/movie page for any video, owned or not: hero
  // backdrop, studio/date/duration bar, title, TPDB + own rating,
  // performer cards, genres, plot, info table. Owned: Play (the
  // existing watch route), favourite/seen/resume. Not owned: clearly
  // marked, external TPDB link, no download automation.
  const videoPages = {};
  function loadVideoPage(key, query) {
    const row = videoPages[key];
    if (row && (row.loading || row.payload)) return;
    videoPages[key] = { loading: true, payload: null, error: null };
    api(`/api/hub/adflix/video?${query}`)
      .then((d) => { videoPages[key] = { loading: false, payload: d, error: null }; })
      .catch((e) => { videoPages[key] = { loading: false, payload: null, error: e.message }; })
      .finally(() => { if (route().id === 'adflix') render(false); });
  }
  function viewAdflixVideo(sub, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('films');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const ctx = {};
    for (const k of ['studio', 'actor', 'genre', 'q', 'sort', 'seed']) if (params.get(k)) ctx[k] = params.get(k);
    const key = sub.filmId ? `film:${sub.filmId}` : `${sub.kind}:${sub.providerId}`;
    const query = sub.filmId
      ? new URLSearchParams({ filmId: sub.filmId })
      : new URLSearchParams({ kind: sub.kind, providerId: sub.providerId });
    loadVideoPage(key, query);
    const row = videoPages[key] || {};
    if (!row.payload) {
      return [...head, row.error
        ? h('div', null, h('p', { class: 'err' }, `Video detail unavailable: ${row.error}`),
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => { delete videoPages[key]; render(false); },
          }, 'Try again'))
        : h('p', { class: 'empty' }, 'Loading video detail ...')];
    }
    const { video, owned, warning } = row.payload;
    const localFilm = owned ? state.films.find((f) => f.id === owned.filmId) : null;
    const isMovie = video.kind === 'movie';
    // Front cover large (portrait for movies); the back cover is a
    // labelled secondary behind the Front/Back toggle (3.2.8).
    const heroImg = (isMovie ? (video.front || video.poster) : (video.backdrop || video.front))
      || video.poster || (localFilm ? filmImage(localFilm) : null) || video.back;
    const coverToggle = video.back && heroImg && video.back !== heroImg
      ? (() => {
        const mk = (label, src, side) => h('button', {
          class: `adflix-cover-thumb${side === 'front' ? ' on' : ''}`,
          type: 'button', 'data-cover-side': side,
          onclick: (e) => {
            const hero = e.currentTarget.closest('.adflix-video-detail')
              .querySelector('.adflix-video-backdrop');
            if (hero && hero.tagName === 'IMG') hero.src = src;
            e.currentTarget.parentElement.querySelectorAll('.adflix-cover-thumb')
              .forEach((b) => b.classList.toggle('on', b === e.currentTarget));
          },
        }, h('img', { src, alt: '', loading: 'lazy', 'data-media-bg': '1', onerror: dropBrokenImg }),
        h('span', null, label));
        return h('div', { class: 'adflix-cover-toggle', 'aria-label': 'Front and back cover' },
          mk('Front cover', heroImg, 'front'), mk('Back cover', video.back, 'back'));
      })() : null;
    const initial = (String(video.title || '?').trim()[0] || '?').toUpperCase();
    const barBits = [video.studio, video.date || (video.year ? String(video.year) : null),
      FLIX.durationText(video.durationSec)].filter(Boolean);
    const tpdbStars = FLIX.starText(video.rating)
      ? h('span', { class: 'adflix-stars', title: `TPDB rating ${video.rating} of 5` },
        FLIX.starText(video.rating), ` ${Number(video.rating).toFixed(1)} TPDB`)
      : null;
    const ownStars = owned ? h('span', { class: 'adflix-user-stars', role: 'group', 'aria-label': 'Your rating' },
      [1, 2, 3, 4, 5].map((n) => h('button', {
        class: `adflix-star-btn${owned.userRating >= n ? ' on' : ''}`,
        type: 'button', title: `Rate ${n} of 5`, 'aria-label': `Rate ${n} of 5`,
        onclick: async () => {
          const next = owned.userRating === n ? null : n;
          await filmSaveState(owned.filmId, { userRating: next }).catch(() => {});
          owned.userRating = next;
          render(false);
        },
      }, '★')), h('span', { class: 'muted small' }, 'Your rating')) : null;
    const resume = owned && owned.position
      ? `Resume at ${FLIX.durationText(owned.position) || owned.position}` : null;
    const actions = owned
      ? h('div', { class: 'toolbar adflix-video-actions' },
        h('a', { class: 'btn', href: FLIX.watchHref(owned.filmId, ctx) },
          resume ? `▶ ${resume}` : '▶ Play'),
        resume ? h('a', { class: 'btn ghost', href: FLIX.watchHref(owned.filmId, ctx) }, 'Watch') : null,
        h('button', {
          class: `btn small${owned.favourite ? '' : ' ghost'}`, type: 'button',
          'aria-pressed': String(!!owned.favourite),
          onclick: async () => {
            const next = !owned.favourite;
            await filmSaveState(owned.filmId, { favourite: next }).catch(() => {});
            owned.favourite = next;
            render(false);
          },
        }, owned.favourite ? '♥ Favourite' : '♡ Favourite'),
        h('button', {
          class: `btn small${owned.seen ? '' : ' ghost'}`, type: 'button',
          'aria-pressed': String(!!owned.seen),
          onclick: async () => {
            const next = !owned.seen;
            await filmSaveState(owned.filmId, { seen: next, ...(next ? { position: null } : {}) }).catch(() => {});
            owned.seen = next;
            render(false);
          },
        }, owned.seen ? 'Seen' : 'Mark seen'),
        video.tpdbUrl ? h('a', {
          class: 'btn small ghost', href: video.tpdbUrl, target: '_blank', rel: 'noopener noreferrer',
        }, 'View on TPDB') : null)
      : h('div', { class: 'toolbar adflix-video-actions' },
        h('span', { class: 'chip adflix-not-owned adflix-not-owned-big' }, 'Not in your library'),
        video.tpdbUrl ? h('a', {
          class: 'btn small ghost', href: video.tpdbUrl, target: '_blank', rel: 'noopener noreferrer',
        }, 'View on TPDB') : null);
    const performerCards = (video.performers || []).length
      ? h('div', { class: 'adflix-video-performers' },
        video.performers.map((perf) => {
          const href = perf.libraryName ? FLIX.performerHref(perf.libraryName)
            : perf.providerId ? FLIX.tpdbPerformerHref(perf.providerId) : null;
          const flag = FLIX.countryFlag(perf.countryCode);
          const subBits = [
            perf.ageInScene !== null && perf.ageInScene !== undefined ? `${perf.ageInScene} in scene` : null,
            [flag, perf.countryCode || perf.nationality].filter(Boolean).join(' ') || null,
            perf.gender,
          ].filter(Boolean).join(' · ');
          const body = [
            h('span', { class: 'adflix-performer-portrait creator-face' },
              perf.image ? h('img', {
                class: 'creator-face', src: perf.image, alt: '', loading: 'lazy',
                'data-kind': 'avatar', 'data-media-bg': '1', onerror: dropBrokenImg,
              }) : h('span', { class: 'adflix-filmography-initial', 'aria-hidden': 'true' },
                (String(perf.name || '?').trim()[0] || '?').toUpperCase()),
              perf.rating ? h('span', { class: 'adflix-rating-badge' },
                `★ ${Number(perf.rating).toFixed(1)}`) : null),
            h('span', { class: 'adflix-performer-name performer-name' }, perf.name),
            subBits ? h('span', { class: 'muted small' }, subBits) : null,
            perf.character ? h('span', { class: 'muted small' }, `As: ${perf.character}`) : null,
            perf.creditedAs ? h('span', { class: 'muted small' }, `Credited as ${perf.creditedAs}`) : null,
            perf.libraryName ? h('span', { class: 'chip adflix-owned' }, 'In your library') : null,
          ];
          return href
            ? h('a', { class: 'adflix-performer-card creator-tile-card', href, 'data-kind': 'avatar', title: perf.name }, body)
            : h('div', { class: 'adflix-performer-card' }, body);
        }))
      : null;
    return [...head,
      h('div', { class: 'adflix-video-detail' },
      h('section', {
        class: `adflix-video-hero${isMovie ? ' adflix-video-hero-movie' : ''}`,
        'data-kind': 'video',
      },
      heroImg ? h('img', {
        class: 'adflix-video-backdrop', src: heroImg, alt: '', 'data-media-bg': '1',
        onerror: dropBrokenImg,
      }) : h('span', { class: 'adflix-video-backdrop adflix-video-noimg', 'aria-hidden': 'true' }, initial),
      FLIX.coverLabel(video.coverSide) && heroImg === video.back
        ? h('span', { class: 'chip adflix-back-label adflix-back-label-hero' },
          FLIX.coverLabel(video.coverSide)) : null,
      h('div', { class: 'adflix-video-bar' },
        barBits.map((bit) => h('span', null, bit)),
        h('span', { class: 'chip adult' }, '18+'),
        owned ? h('span', { class: 'chip adflix-owned' }, 'In your library')
          : h('span', { class: 'chip adflix-not-owned' }, 'Not in your library'))),
      coverToggle),
      h('h1', { class: 'adflix-video-title' }, video.title),
      tpdbStars || ownStars ? h('p', { class: 'adflix-performer-rating' }, tpdbStars, ' ', ownStars) : null,
      actions,
      warning ? h('p', { class: 'muted small' }, `TPDB detail unavailable, showing library data: ${warning}`) : null,
      performerCards ? h('section', null, h('h2', { class: 'film-row-h' }, 'Performers'), performerCards) : null,
      (video.genres || []).length ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, 'Genres:'),
        video.genres.map((g) => h('a', { class: 'chip', href: FLIX.genreHref(g) }, g))) : null,
      video.studio ? h('div', { class: 'adflix-chips' },
        h('span', { class: 'muted small' }, 'Studio:'),
        h('a', { class: 'chip', href: FLIX.studioHref(video.studio) }, video.studio),
        video.studioParent ? h('span', { class: 'muted small' }, video.studioParent) : null,
        video.studioNetwork ? h('span', { class: 'muted small' }, video.studioNetwork) : null) : null,
      video.plot ? h('p', { class: 'adflix-video-plot' }, video.plot) : null,
      owned ? filmMetaPanel(owned.filmId, localFilm) : null,
      infoTableNode(FLIX.videoInfoRows(video)),
    ];
  }

  // TPDB performer not (yet) in the library cast (3.2.7): same
  // gallery/info/filmography, plus the link flow when an exact
  // name/alias match exists in the library.
  const tpdbPerformerPages = {};
  function viewAdflixTpdbPerformer(providerId, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('performers');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const row = tpdbPerformerPages[providerId] || {};
    if (!row.payload && !row.loading && !row.error) {
      tpdbPerformerPages[providerId] = { loading: true, payload: null, error: null };
      api(`/api/hub/adflix/tpdb-performer?id=${encodeURIComponent(providerId)}`)
        .then((d) => { tpdbPerformerPages[providerId] = { loading: false, payload: d, error: null }; })
        .catch((e) => { tpdbPerformerPages[providerId] = { loading: false, payload: null, error: e.message }; })
        .finally(() => { if (route().id === 'adflix') render(false); });
    }
    const payload = row.payload;
    if (!payload) {
      return [...head, row.error
        ? h('div', null, h('p', { class: 'err' }, `Performer detail unavailable: ${row.error}`),
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => { delete tpdbPerformerPages[providerId]; render(false); },
          }, 'Try again'))
        : h('p', { class: 'empty' }, 'Loading performer detail ...')];
    }
    const tab = ['scenes', 'movies', 'info'].includes(params.get('tab')) ? params.get('tab') : 'scenes';
    const tabHref = (id) => `${FLIX.tpdbPerformerHref(providerId)}${id === 'scenes' ? '' : `?tab=${id}`}`;
    const tabs = [
      { id: 'scenes', label: 'Scenes', count: payload.counts.scenes },
      { id: 'movies', label: 'Movies', count: payload.counts.movies },
      { id: 'info', label: 'Info & sites', count: null },
    ];
    const panel = tab === 'info'
      ? h('div', { class: 'u-panel-body' },
        infoTableNode(payload.infoRows)
          || h('p', { class: 'muted small' }, 'TPDB reported no extra info for this performer yet.'),
        payload.sites && payload.sites.length ? h('div', { class: 'adflix-sites' },
          h('h3', null, 'External sites'),
          h('div', { class: 'adflix-chips' }, payload.sites.map((site) => h('a', {
            class: 'chip', href: site.url, target: '_blank', rel: 'noopener noreferrer',
          }, site.name)))) : null)
      : filmographyPanelFor({
        stateKey: `tpdb:${providerId}|${tab}`,
        kind: tab,
        initialRows: payload[tab],
        total: payload.counts[tab],
        share: payload.collection[tab],
        query: { providerId, numericId: payload.numericId || '' },
        ctx: {},
      });
    return [...head,
      h('section', { class: 'adflix-performer-hero creator', 'data-kind': 'avatar' },
        payload.gallery.length
          ? galleryStrip(payload.gallery, `tpdb-performer:${providerId}`, { label: `${payload.name} pictures` })
          : h('div', { class: 'adflix-gallery adflix-gallery-empty creator', 'data-kind': 'avatar' },
            h('span', { class: 'adflix-filmography-initial' },
              (String(payload.name || '?').trim()[0] || '?').toUpperCase())),
        h('div', { class: 'adflix-performer-main' },
          h('h1', { class: 'adflix-performer-title performer-name' }, payload.name, ' ',
            h('span', { class: 'chip adult' }, '18+'),
            h('span', { class: 'chip adflix-tpdb' }, 'TPDB')),
          FLIX.starText(payload.rating)
            ? h('p', { class: 'adflix-performer-rating' },
              h('span', { class: 'adflix-stars' }, FLIX.starText(payload.rating),
                ` ${Number(payload.rating).toFixed(1)}`)) : null,
          payload.bio ? h('p', { class: 'adflix-performer-bio' }, payload.bio) : null,
          payload.libraryName
            ? h('div', { class: 'toolbar adflix-performer-actions' },
              h('a', { class: 'btn small', href: FLIX.performerHref(payload.libraryName) },
                `Open library performer ${payload.libraryName}`),
              h('a', {
                class: 'btn small ghost',
                href: FLIX.metadataHref({ kind: 'performer', target: payload.libraryName }),
              }, 'Link this TPDB record'))
            : h('p', { class: 'muted small' },
              'Not named in your Adflix library cast yet. ',
              h('a', { href: payload.tpdbUrl, target: '_blank', rel: 'noopener noreferrer' },
                'View on TPDB')))),
      h('div', { class: 'toolbar adflix-performer-tabs', role: 'navigation', 'aria-label': 'Performer sections' },
        tabs.map((t) => h('a', {
          class: `btn small ${t.id === tab ? '' : 'ghost'}`, href: tabHref(t.id),
          'aria-current': t.id === tab ? 'page' : null,
        }, t.count !== null && t.count !== undefined ? `${t.label} (${num(t.count)})` : t.label))),
      panel];
  }

  // --- Adflix watch page (3.1.3) ---------------------------------------
  // YouTube-like: large player with custom controls over the same
  // direct file stream (Range seeking, no transcoding), title/chips/
  // actions below, Up next rail and the play queue beside it. The old
  // ?open= overlay player below stays for legacy deep links.
  function viewAdflixWatch(id, params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('films');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const it = state.films.find((f) => f.id === id);
    if (!it) return [...head, h('p', { class: 'empty' }, 'That film is not in the Adflix library any more.'),
      h('p', null, h('a', { class: 'btn small ghost', href: '#/adflix' }, 'Adflix home'))];
    const ctx = {};
    for (const k of ['studio', 'actor', 'genre', 'q', 'sort', 'seed']) if (params.get(k)) ctx[k] = params.get(k);
    const inQueue = params.get('queue') === '1' && filmQueue.ids.includes(id);
    if (inQueue && FLIX.queueCurrent(filmQueue) !== id) {
      filmQueueSet(FLIX.makeQueue(filmQueue.ids, id));
    }
    const contextList = Object.keys(ctx).length ? filmList(new URLSearchParams(ctx)) : [];
    const upNextList = FLIX.upNext(state.films, it, 20);
    const queueFilms = inQueue ? filmQueue.ids.map((qid) => state.films.find((f) => f.id === qid)).filter(Boolean) : [];
    const nextFilm = inQueue
      ? queueFilms[filmQueue.index + 1] || null
      : (contextList[contextList.findIndex((f) => f.id === id) + 1] || upNextList[0] || null);
    const prevFilm = inQueue ? queueFilms[filmQueue.index - 1] || null
      : contextList[contextList.findIndex((f) => f.id === id) - 1] || null;
    const goFilm = (film, queue) => {
      if (!film) return;
      location.hash = FLIX.watchHref(film.id, queue ? { queue: '1' } : ctx);
    };

    const row = filmStateOf(id) || {};
    const video = h('video', {
      class: 'adflix-video', src: filmFileUrl(id, 'video'),
      poster: filmImage(it) || null, playsinline: true, preload: 'metadata',
      'aria-label': it.title || 'Film',
    });
    video.muted = filmPrefs.muted;
    const fmtT = (sec) => (Number.isFinite(sec) ? fmtDuration(sec) : '0:00');
    const playBtn = h('button', { class: 'adflix-ctl', type: 'button', 'aria-label': 'Play or pause (k)' }, icon('play'));
    const timeEl = h('span', { class: 'adflix-time' }, '0:00 / 0:00');
    const bufferedEl = h('span', { class: 'adflix-buffered' });
    const playedEl = h('span', { class: 'adflix-played' });
    const seekTip = h('span', { class: 'adflix-seek-tip', hidden: true }, '0:00');
    const seek = h('input', { class: 'adflix-seek', type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Seek' });
    const seekWrap = h('div', { class: 'adflix-seek-wrap' },
      h('div', { class: 'adflix-seek-track' }, bufferedEl, playedEl), seek, seekTip);
    const vol = h('input', { class: 'adflix-vol', type: 'range', min: '0', max: '100', value: video.muted ? '0' : '100', 'aria-label': 'Volume' });
    const muteBtn = h('button', { class: 'adflix-ctl', type: 'button', 'aria-label': 'Mute (m)' }, icon(video.muted ? 'muted' : 'sound'));
    const speedSel = h('select', { class: 'adflix-speed', 'aria-label': 'Playback speed' },
      [0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => h('option', { value: String(v), selected: v === filmPrefs.speed }, `${v}x`)));
    const autoToggle = h('button', {
      class: `btn small ${filmPrefs.autoScroll ? '' : 'ghost'}`, type: 'button',
      'aria-pressed': String(filmPrefs.autoScroll), title: 'Play the next film when this one ends',
      onclick: () => {
        filmPrefs.autoScroll = !filmPrefs.autoScroll;
        filmStore.set(FILM_KEYS.autoplay, filmPrefs.autoScroll ? '1' : null);
        autoToggle.className = `btn small ${filmPrefs.autoScroll ? '' : 'ghost'}`;
        autoToggle.setAttribute('aria-pressed', String(filmPrefs.autoScroll));
      },
    }, 'Autoplay next');
    const wrap = h('div', { class: 'adflix-player' }, video);
    const ctlBtn = (label, aria, fn, disabled) => h('button', {
      class: 'adflix-ctl', type: 'button', 'aria-label': aria, title: aria,
      disabled: disabled || null, onclick: fn,
    }, label);
    const controls = h('div', { class: 'adflix-controls' },
      seekWrap,
      h('div', { class: 'adflix-ctl-row' },
        playBtn,
        ctlBtn(icon('prev'), 'Previous film', () => goFilm(prevFilm, inQueue), !prevFilm),
        ctlBtn('-10s', 'Back 10 seconds (j)', () => { video.currentTime = Math.max(0, video.currentTime - 10); }),
        ctlBtn('+10s', 'Forward 10 seconds (l)', () => { video.currentTime = Math.min(video.duration || 0, video.currentTime + 10); }),
        ctlBtn(icon('next'), 'Next film (n)', () => goFilm(nextFilm, inQueue), !nextFilm),
        muteBtn, vol, timeEl,
        h('span', { class: 'adflix-ctl-spacer' }),
        speedSel,
        document.pictureInPictureEnabled
          ? ctlBtn('PiP', 'Picture in picture', () => {
            if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
            else if (video.requestPictureInPicture) video.requestPictureInPicture().catch(() => toast('Picture in picture is not available for this film.'));
          }) : null,
        ctlBtn('Theatre', 'Theatre mode (t)', () => watchRoot.classList.toggle('theatre')),
        ctlBtn(icon('fit'), 'Fullscreen (f)', () => {
          if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
          else wrap.requestFullscreen().catch(() => toast('Fullscreen is not available.'));
        })));
    wrap.append(controls);
    video.addEventListener('click', () => (video.paused ? video.play().catch(() => {}) : video.pause()));
    playBtn.addEventListener('click', () => (video.paused ? video.play().catch(() => {}) : video.pause()));
    muteBtn.addEventListener('click', () => {
      video.muted = !video.muted;
      filmPrefs.muted = video.muted;
      filmStore.set(FILM_KEYS.sound, video.muted ? 'muted' : null);
      muteBtn.replaceChildren(icon(video.muted ? 'muted' : 'sound'));
      vol.value = video.muted ? '0' : String(Math.round(video.volume * 100));
    });
    vol.addEventListener('input', () => {
      video.volume = Number(vol.value) / 100;
      video.muted = video.volume === 0;
    });
    speedSel.addEventListener('change', () => {
      filmPrefs.speed = Number(speedSel.value) || 1;
      video.playbackRate = filmPrefs.speed;
    });
    let seeking = false;
    seek.addEventListener('input', () => {
      seeking = true;
      if (Number.isFinite(video.duration)) {
        const t = (Number(seek.value) / 1000) * video.duration;
        seekTip.hidden = false;
        seekTip.textContent = fmtT(t);
        seekTip.style.left = `${Number(seek.value) / 10}%`;
      }
    });
    seek.addEventListener('change', () => {
      if (Number.isFinite(video.duration)) video.currentTime = (Number(seek.value) / 1000) * video.duration;
      seeking = false;
      seekTip.hidden = true;
    });
    seekWrap.addEventListener('pointermove', (e) => {
      if (!Number.isFinite(video.duration)) return;
      const rect = seekWrap.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      seekTip.hidden = false;
      seekTip.textContent = fmtT(frac * video.duration);
      seekTip.style.left = `${frac * 100}%`;
    });
    seekWrap.addEventListener('pointerleave', () => { if (!seeking) seekTip.hidden = true; });

    // Resume + progress saving (server state, throttled).
    let watchedStamped = false;
    let lastSave = 0;
    const saveProgress = (force) => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      if (!force && Date.now() - lastSave < 5000) return;
      lastSave = Date.now();
      const seen = FLIX.isSeenAt(video.currentTime, video.duration);
      filmSaveState(id, {
        position: seen ? null : Math.floor(video.currentTime),
        duration: Math.round(video.duration),
        ...(seen ? { seen: true } : {}),
      }).catch(() => {});
      filmProgressSet(id, seen ? null : video.currentTime, video.duration);
    };
    video.addEventListener('loadedmetadata', () => {
      video.playbackRate = filmPrefs.speed;
      const resumeAt = row.position || (filmProgress()[id] || {}).t || 0;
      if (resumeAt >= 30 && resumeAt < video.duration * FLIX.SEEN_FRACTION) {
        video.currentTime = resumeAt;
        toast(`Resumed at ${fmtT(resumeAt)}`);
      }
      paintTime();
    });
    const paintTime = () => {
      timeEl.textContent = `${fmtT(video.currentTime)} / ${fmtT(video.duration)}`;
      if (!seeking && Number.isFinite(video.duration) && video.duration > 0) {
        const frac = video.currentTime / video.duration;
        seek.value = String(Math.round(frac * 1000));
        playedEl.style.width = `${frac * 100}%`;
        try {
          if (video.buffered.length) {
            bufferedEl.style.width = `${(video.buffered.end(video.buffered.length - 1) / video.duration) * 100}%`;
          }
        } catch { /* no buffered ranges yet */ }
      }
    };
    video.addEventListener('timeupdate', () => { paintTime(); saveProgress(false); });
    video.addEventListener('progress', paintTime);
    video.addEventListener('play', () => {
      playBtn.replaceChildren(icon('pause' in ICONS ? 'pause' : 'play'));
      playBtn.setAttribute('aria-label', 'Pause (k)');
      if (!watchedStamped) {
        watchedStamped = true;
        filmSaveState(id, { watched: true }).catch(() => {});
      }
    });
    video.addEventListener('pause', () => {
      playBtn.replaceChildren(icon('play'));
      playBtn.setAttribute('aria-label', 'Play (k)');
      saveProgress(true);
    });
    video.addEventListener('ended', () => {
      filmSaveState(id, { seen: true, position: null, duration: Math.round(video.duration || 0) || null }).catch(() => {});
      filmProgressSet(id, null);
      if (filmPrefs.autoScroll && nextFilm) goFilm(nextFilm, inQueue);
    });
    video.addEventListener('error', () => toast('This browser cannot play the film (its video codec may be unsupported). Use Download to watch it in a player.'), true);
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) && e.target !== seek) return;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'k') { e.preventDefault(); video.paused ? video.play().catch(() => {}) : video.pause(); }
      else if (k === 'arrowright' || k === 'l') video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
      else if (k === 'arrowleft' || k === 'j') video.currentTime = Math.max(0, video.currentTime - 10);
      else if (k === 'arrowup') { e.preventDefault(); video.volume = Math.min(1, video.volume + 0.1); vol.value = String(Math.round(video.volume * 100)); }
      else if (k === 'arrowdown') { e.preventDefault(); video.volume = Math.max(0, video.volume - 0.1); vol.value = String(Math.round(video.volume * 100)); }
      else if (k === 'm') muteBtn.click();
      else if (k === 'f') wrap.requestFullscreen().catch(() => {});
      else if (k === 't') watchRoot.classList.toggle('theatre');
      else if (k === 'n' && nextFilm) goFilm(nextFilm, inQueue);
    };
    document.addEventListener('keydown', onKey);
    const onLeave = () => {
      saveProgress(true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('hashchange', onLeave);
    };
    window.addEventListener('hashchange', onLeave);

    // Actions row.
    const favBtn = h('button', { class: `btn small ${row.favourite ? '' : 'ghost'}`, type: 'button', 'aria-pressed': String(!!row.favourite) },
      row.favourite ? 'Favourite' : 'Add to favourites');
    favBtn.addEventListener('click', async () => {
      const next = !(filmStateOf(id) || {}).favourite;
      await filmSaveState(id, { favourite: next }).catch(() => {});
      favBtn.textContent = next ? 'Favourite' : 'Add to favourites';
      favBtn.className = `btn small ${next ? '' : 'ghost'}`;
      favBtn.setAttribute('aria-pressed', String(next));
    });
    const seenBtn = h('button', { class: `btn small ${row.seen ? '' : 'ghost'}`, type: 'button', 'aria-pressed': String(!!row.seen) },
      row.seen ? 'Seen' : 'Mark seen');
    seenBtn.addEventListener('click', async () => {
      const next = !(filmStateOf(id) || {}).seen;
      await filmSaveState(id, { seen: next, ...(next ? { position: null } : {}) }).catch(() => {});
      seenBtn.textContent = next ? 'Seen' : 'Mark seen';
      seenBtn.className = `btn small ${next ? '' : 'ghost'}`;
      seenBtn.setAttribute('aria-pressed', String(next));
    });
    const metaBits = [it.date || (it.year ? String(it.year) : null),
      it.runtime ? `${it.runtime} min` : null,
      FLIX.metaSourceLabel(it.metaSource),
      row.plays ? `Played ${num(row.plays)}x` : null].filter(Boolean).join(' - ');
    const performerChip = (name) => {
      const img = performerImage(name);
      return h('a', { class: 'chip adflix-person-chip creator', href: FLIX.performerHref(name), 'data-kind': 'avatar' },
        img ? h('img', { class: 'creator-face', src: img, alt: '', loading: 'lazy', 'data-kind': 'avatar', onerror: dropBrokenImg }) : null, name);
    };
    const queuePanel = inQueue && queueFilms.length ? h('section', { class: 'adflix-queue-panel', 'aria-label': 'Play queue' },
      h('h3', null, `Queue (${num(queueFilms.length)})`),
      h('ol', { class: 'adflix-queue' }, queueFilms.map((f, i) => h('li', { class: f.id === id ? 'current' : '' },
        h('a', { href: FLIX.watchHref(f.id, { queue: '1' }) }, f.title),
        h('span', { class: 'adflix-queue-btns' },
          h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Move ${f.title} up`, disabled: i === 0 || null, onclick: () => { filmQueueSet(FLIX.queueMove(filmQueue, i, i - 1)); render(false); } }, 'Up'),
          h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Move ${f.title} down`, disabled: i === queueFilms.length - 1 || null, onclick: () => { filmQueueSet(FLIX.queueMove(filmQueue, i, i + 1)); render(false); } }, 'Down'),
          h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Remove ${f.title} from queue`, onclick: () => { filmQueueSet(FLIX.queueRemove(filmQueue, i)); render(false); } }, 'Remove'))))),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { filmQueueSet({ ids: [], index: -1 }); location.hash = FLIX.watchHref(id, ctx); } }, 'Clear queue'))
      : null;
    const rail = h('aside', { class: 'adflix-rail' },
      queuePanel,
      h('h3', null, 'Up next'),
      h('div', { class: 'adflix-upnext' }, upNextList.map((f) => {
        const img = filmImage(f);
        const frow = filmStateOf(f.id) || {};
        return h('a', { class: 'adflix-upnext-item', href: FLIX.watchHref(f.id, ctx) },
          h('span', { class: 'adflix-upnext-thumb' },
            img ? h('img', { src: img, alt: '', loading: 'lazy', onerror: dropBrokenImg }) : null,
            f.runtime ? h('span', { class: 'chip film-dur' }, `${f.runtime} min`) : null,
            FLIX.progressPct(frow) ? h('span', { class: 'film-progress' }, h('span', { style: `width: ${FLIX.progressPct(frow)}%` })) : null),
          h('span', { class: 'adflix-upnext-text' },
            h('strong', null, f.title),
            h('small', null, [f.studio, f.year].filter(Boolean).join(' - ')),
            frow.seen ? h('small', null, 'Seen') : null));
      })));
    const watchRoot = h('div', { class: 'adflix-watch' },
      h('div', { class: 'adflix-watch-main' },
        wrap,
        h('h2', { class: 'adflix-watch-title' }, it.title),
        metaBits ? h('p', { class: 'muted small' }, metaBits) : null,
        h('div', { class: 'toolbar adflix-actions' },
          favBtn, seenBtn, autoToggle,
          h('button', { class: 'btn small ghost', type: 'button', onclick: () => { filmQueueSet(FLIX.queueAdd(filmQueue, id)); toast('Added to queue'); } }, 'Add to queue'),
          nextFilm ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => goFilm(nextFilm, inQueue) }, 'Next') : null,
          h('a', { class: 'btn small ghost', href: filmFileUrl(id, 'video', true) }, 'Download'),
          h('a', { class: 'btn small ghost', href: FLIX.metadataHref({ kind: 'film', target: id }) }, 'Metadata')),
        it.studio ? h('div', { class: 'adflix-chips' },
          h('span', { class: 'muted small' }, 'Studio:'),
          h('a', { class: 'chip', href: FLIX.studioHref(it.studio) }, it.studio)) : null,
        (it.actors || []).length ? h('div', { class: 'adflix-chips' },
          h('span', { class: 'muted small' }, 'Performers:'),
          it.actors.map(performerChip)) : null,
        (it.genres || []).length ? h('div', { class: 'adflix-chips' },
          h('span', { class: 'muted small' }, 'Genres:'),
          it.genres.map((g) => h('a', { class: 'chip', href: FLIX.genreHref(g) }, g))) : null,
        it.plot ? h('p', { class: 'film-plot' }, it.plot) : null,
        filmMetaPanel(id, it),
        h('p', { class: 'muted small' }, 'Keyboard: space/k play, j/l or arrows seek, m mute, f fullscreen, t theatre, n next.')),
      rail);
    return [...head, watchRoot];
  }

  // --- Adflix metadata search (3.1.2, TPDB) -------------------------------
  // Search TPDB for a film or a performer, pick a candidate, confirm.
  // Searching alone changes nothing and nothing is auto-applied: the
  // confirm button is the only write, and unlink removes the override
  // again. Without TPDB_API_KEY on the server the page says so plainly
  // instead of offering a search that cannot run.
  // --- Adflix library manager (3.2.10; tablet/null/grouping 3.2.11) --------------------------------
  // Files on disk (all of them), rescan diffs, the new-files inbox
  // with a suggestion queue, the missing-metadata work queue, orphans
  // and export. The server classifies and persists; this view only
  // shapes and sends explicit owner actions. Nothing is auto-applied:
  // every confirm, bulk-exact included, is a button the owner presses.
  const libCache = { key: '', data: null, error: null, loading: false };
  const metaPanels = {}; // filmId -> panel state (survives re-render)
  const inboxWork = { index: 0, candidates: {}, exact: null, checking: false };
  let adflixSummary = null;
  let adflixSummaryLoading = false;
  function loadAdflixSummary(force) {
    if (adflixSummaryLoading || (adflixSummary && !force)) return;
    adflixSummaryLoading = true;
    api('/api/hub/adflix/library/summary')
      .then((d) => {
        adflixSummary = d.summary;
        state.libraryNew = d.summary.newCount || 0;
      })
      .catch(() => { adflixSummary = null; })
      .finally(() => {
        adflixSummaryLoading = false;
        if (route().id === 'adflix') render(false);
      });
  }
  const postJson = (path, body) => api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  // replaceChildren() prints null/undefined as literal text ("nullnull"
  // on the queue card, 3.2.11): every library repaint goes through
  // this filter instead, like the main view renderer already does.
  const replaceKids = (el, kids) => el.replaceChildren(
    ...[kids].flat(Infinity)
      .filter((k) => k !== null && k !== undefined && k !== false));
  function reloadFilmsAndLibrary() {
    state.films = null;
    libCache.key = '';
    libCache.data = null;
    for (const k of Object.keys(videoPages)) delete videoPages[k];
    loadFilms(true);
    loadAdflixSummary(true);
    render(false);
  }
  // Auto-organize (3.2.14) moved a film's file: the film id is its
  // path, so carry the open page, its metadata panel and the play
  // queue over to the new id. organize is the server's answer (or null).
  function followOrganize(organize) {
    if (!organize) return;
    if (!organize.ok) { toast(`File not moved: ${organize.error || 'unknown error'}`); return; }
    if (!organize.moved) return;
    const { from, to } = organize.moved;
    if (metaPanels[from]) {
      metaPanels[to] = { ...metaPanels[from], file: null, local: null, override: undefined };
      delete metaPanels[from];
    }
    if (filmQueue.ids.includes(from)) {
      filmQueueSet({ ...filmQueue, ids: filmQueue.ids.map((x) => (x === from ? to : x)) });
    }
    // The id rides in the hash both as a path segment and as a query
    // value (URLSearchParams spells spaces as "+").
    const forms = [
      [encodeURIComponent(from), encodeURIComponent(to)],
      [new URLSearchParams({ x: from }).toString().slice(2), new URLSearchParams({ x: to }).toString().slice(2)],
    ];
    let hash = location.hash;
    for (const [a, b] of forms) hash = hash.split(a).join(b);
    const folder = to.split('/').slice(0, -1).join('/');
    toast(`Moved to ${folder}`);
    if (hash !== location.hash) location.hash = hash;
  }
  const badgeChips = (badges) => {
    const list = (Array.isArray(badges) ? badges : [])
      .map((b) => FLIX.textOf(b)).filter(Boolean);
    return list.length
    ? h('span', { class: 'adflix-badges' }, list.map((b) => h('span', {
      class: `chip adflix-badge adflix-badge-${b.startsWith('missing-') ? 'missing' : b}`,
    }, FLIX.badgeLabel(b))))
    : null;
  };
  const completenessBar = (pct) => (!Number.isFinite(pct) ? null
    : h('span', { class: 'adflix-complete', title: `Metadata ${pct}% complete` },
      h('span', { class: 'adflix-complete-bar' },
        h('span', { style: `width: ${Math.max(0, Math.min(100, pct))}%` })),
      h('span', { class: 'muted small' }, `${pct}%`)));
  // One TPDB candidate card, front cover first (3.2.8), shared by the
  // in-film panel, the inbox and the missing queue.
  function candidateCard(c, onConfirm, label) {
    const v = FLIX.candidateView(c);
    return h('div', { class: `adflix-meta-card${v.isMovie ? ' adflix-meta-card-movie' : ''}` },
      v.image
        ? h('span', { class: 'adflix-meta-cover' },
          h('img', { src: v.image, alt: '', loading: 'lazy', onerror: dropBrokenImg }),
          v.coverLabel ? h('span', { class: 'chip adflix-back-label' }, v.coverLabel) : null)
        : h('div', { class: 'adflix-meta-noimg', 'aria-hidden': 'true' },
          v.heading.slice(0, 1).toUpperCase()),
      h('div', { class: 'adflix-meta-body' },
        h('p', { class: 'adflix-meta-title' }, `${v.mark} ${v.heading}`,
          c.match === 'full' ? h('span', { class: 'chip adflix-exact-suggestion' }, 'Exact title') : null),
        v.subline ? h('p', { class: 'muted small' }, v.subline) : null,
        v.actors.length ? h('p', { class: 'muted small' }, v.actors.join(', ')) : null,
        v.plot ? h('p', { class: 'muted small adflix-meta-plot' }, v.plot) : null,
        h('button', { class: 'btn small', type: 'button', onclick: () => onConfirm(c) },
          label || 'Use for this film')));
  }
  async function confirmFilmCandidate(filmId, candidate) {
    const d = await postJson('/api/hub/adflix/meta/confirm', {
      targetType: 'film', target: filmId, candidate,
    });
    toast('TPDB metadata saved');
    followOrganize(d && d.organize);
    reloadFilmsAndLibrary();
  }

  // In-film metadata panel (video detail + watch page): search TPDB
  // without leaving the film, unlink, edit local fields, re-scan the
  // file, and the file-info table. Local edits and overrides live on
  // the server; the library is never written.
  function filmMetaPanel(filmId, film) {
    const panel = metaPanels[filmId] || (metaPanels[filmId] = {
      open: '', query: null, only: '', candidates: null, warnings: [],
      error: null, searching: false, file: null, local: null, override: undefined,
    });
    const body = h('div', { class: 'adflix-film-meta-body' });
    const paint = () => { replaceKids(body, panelBody()); };
    const ensureFile = async () => {
      if (panel.file) return panel.file;
      const d = await api(`/api/hub/adflix/library/file?id=${encodeURIComponent(filmId)}`);
      panel.file = d.file;
      panel.local = d.local;
      panel.override = d.override;
      panel.autoOrganize = d.autoOrganize === true;
      if (panel.query === null) panel.query = d.file.cleanTitle || (film && film.title) || '';
      return d.file;
    };
    async function runSearch() {
      panel.searching = true;
      panel.error = null;
      paint();
      try {
        const q = new URLSearchParams({ id: filmId });
        if (panel.query) q.set('q', panel.query);
        if (panel.only) q.set('only', panel.only);
        const d = await api(`/api/hub/adflix/library/suggest?${q}`);
        panel.candidates = d.candidates || [];
        panel.warnings = d.warnings || [];
        panel.query = d.query;
      } catch (e) {
        panel.error = e.message;
        panel.candidates = [];
      } finally {
        panel.searching = false;
        paint();
      }
    }
    function panelBody() {
      if (!panel.open) return [];
      if (panel.open === 'search') {
        const query = h('input', {
          class: 'field', type: 'search', autocomplete: 'off',
          value: panel.query === null ? (film && film.title) || '' : panel.query,
          'aria-label': 'Metadata search',
          oninput: (e) => { panel.query = e.target.value; },
        });
        const onlyBtn = (id, label) => h('button', {
          class: `btn small ${panel.only === id ? '' : 'ghost'}`, type: 'button',
          'aria-pressed': String(panel.only === id),
          onclick: () => { panel.only = id; paint(); },
        }, label);
        return [
          h('form', {
            class: 'adsf-search adflix-meta-search',
            onsubmit: (e) => { e.preventDefault(); runSearch(); },
          }, query, h('button', { class: 'btn small', type: 'submit' }, 'Search TPDB')),
          h('div', { class: 'toolbar' },
            onlyBtn('', 'Scenes + movies'), onlyBtn('scene', 'Scenes only'),
            onlyBtn('movie', 'Movies only')),
          panel.searching ? h('p', { class: 'empty' }, 'Searching TPDB ...') : null,
          panel.error ? h('p', { class: 'err' }, panel.error) : null,
          (panel.warnings || []).map((w) => h('p', { class: 'muted small' }, w)),
          panel.candidates && !panel.candidates.length && !panel.searching && !panel.error
            ? h('p', { class: 'empty' }, 'No TPDB matches. Try a shorter or different search.')
            : null,
          panel.candidates && panel.candidates.length
            ? h('div', { class: 'adflix-meta-grid' },
              panel.candidates.map((c) => candidateCard(c,
                (cand) => confirmFilmCandidate(filmId, cand).catch((e) => toast(e.message)))))
            : null,
          panel.candidates && panel.candidates.length
            ? h('p', { class: 'muted small' }, 'Nothing is saved until you confirm a candidate.')
            : null,
        ].filter(Boolean);
      }
      if (panel.open === 'edit') {
        const local = panel.local || {};
        const field = (label, value, attrs = {}) => {
          const input = h(attrs.area ? 'textarea' : 'input', {
            class: 'field', value: value || '', 'aria-label': label, ...attrs.extra,
          });
          if (attrs.area) input.value = value || '';
          return { input, node: h('label', { class: 'adflix-edit-field' }, label, input) };
        };
        const title = field('Title', local.title || (film && film.title));
        const studio = field('Studio', local.studio || (film && (film.localStudio || film.studio)));
        const date = field('Date (YYYY-MM-DD)', local.date || (film && film.date));
        const genres = field('Genres (comma separated)',
          (local.genres || (film && film.genres) || []).join(', '));
        const actors = field('Performers (comma separated)',
          (local.actors || (film && film.actors) || []).join(', '));
        const plot = field('Plot', local.plot || (film && film.plot), { area: true });
        return [
          h('p', { class: 'muted small' }, panel.autoOrganize
            ? 'Local edits are stored on this server and layered over the library/TPDB metadata. Changing the studio moves the file into that studio folder under a Whisparr-style name.'
            : 'Local edits are stored on this server and layered over the library/TPDB metadata. The library files are never changed.'),
          title.node, studio.node, date.node, genres.node, actors.node, plot.node,
          h('div', { class: 'toolbar' },
            h('button', {
              class: 'btn small', type: 'button',
              onclick: async () => {
                try {
                  const d = await postJson('/api/hub/adflix/library/file/local', {
                    id: filmId,
                    fields: {
                      title: title.input.value, studio: studio.input.value,
                      date: date.input.value, genres: genres.input.value,
                      actors: actors.input.value, plot: plot.input.value,
                    },
                  });
                  panel.local = d.local;
                  toast('Local metadata saved');
                  followOrganize(d.organize);
                  reloadFilmsAndLibrary();
                } catch (e) { toast(e.message); }
              },
            }, 'Save local fields'),
            panel.autoOrganize ? h('button', {
              class: 'btn small ghost', type: 'button',
              title: 'Move the file into its studio folder under a Whisparr-style name',
              onclick: async () => {
                try {
                  const d = await postJson('/api/hub/adflix/library/file/organize', { id: filmId });
                  if (d.organize && d.organize.same) toast('Already in place');
                  followOrganize(d.organize);
                  reloadFilmsAndLibrary();
                } catch (e) { toast(e.message); }
              },
            }, 'Move to studio folder') : null,
            panel.local ? h('button', {
              class: 'btn small ghost', type: 'button',
              onclick: async () => {
                await postJson('/api/hub/adflix/library/file/local/clear', { id: filmId })
                  .catch((e) => toast(e.message));
                panel.local = null;
                toast('Local edit removed');
                reloadFilmsAndLibrary();
              },
            }, 'Remove local edit') : null),
        ].filter(Boolean);
      }
      if (panel.open === 'info') {
        const f = panel.file;
        if (!f) return [h('p', { class: 'empty' }, 'Loading file info ...')];
        const probe = f.probe || {};
        const rows = [
          ['Path', f.path], ['Folder', f.folder || '(root)'],
          ['Size', FLIX.formatBytes(f.size)], ['Modified', FLIX.formatDate(f.mtime)],
          ['Duration', probe.durationSec ? FLIX.durationText(probe.durationSec) : null],
          ['Video codec', probe.videoCodec],
          ['Resolution', probe.width && probe.height ? `${probe.width}x${probe.height}` : null],
          ['Audio tracks', (probe.audio || []).map((a) =>
            [a.codec, a.language, a.channels ? `${a.channels}ch` : null].filter(Boolean).join(' ')).join('; ') || null],
          ['Subtitles', (probe.subtitles || []).map((a) =>
            [a.codec, a.language].filter(Boolean).join(' ')).join('; ') || null],
          ['Format', probe.format],
          ['Probe', probe.broken ? `Broken: ${probe.error || 'unplayable'}` : probe.videoCodec ? 'OK' : 'Not probed'],
          ['Metadata', f.meta ? FLIX.joinText([FLIX.statusLabel(f.meta.status),
            Number.isFinite(f.meta.completeness) ? `${f.meta.completeness}%` : null], ' ') : null],
          ['Paired with', f.pairedWith || null],
          ['Group', f.groupType ? `${f.groupType} (${f.groupCount || 1} files)` : null],
          ['Search title', f.cleanTitle || null],
          ['Date hint', f.dateHint || null],
        ].filter(([, v]) => FLIX.textOf(v));
        return [
          h('table', { class: 'adflix-info-table' },
            rows.map(([k, v]) => h('tr', null, h('th', null, k), h('td', null, FLIX.textOf(v))))),
          badgeChips(f.meta && f.meta.badges),
        ].filter(Boolean);
      }
      return [];
    }
    const toggle = (id, label) => h('button', {
      class: `btn small ${panel.open === id ? '' : 'ghost'}`, type: 'button',
      'aria-expanded': String(panel.open === id),
      onclick: async () => {
        panel.open = panel.open === id ? '' : id;
        paint();
        if (panel.open) {
          try { await ensureFile(); } catch (e) { panel.error = e.message; }
          paint();
        }
      },
    }, label);
    const section = h('section', { class: 'adflix-film-meta', 'aria-label': 'Film metadata' },
      h('div', { class: 'toolbar adflix-film-meta-bar' },
        toggle('search', 'Search metadata'),
        toggle('edit', 'Edit local fields'),
        toggle('info', 'File info'),
        h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: async () => {
            try {
              const d = await postJson('/api/hub/adflix/library/file/rescan', { id: filmId });
              panel.file = d.file;
              toast(d.changed ? 'File changed on disk; index updated' : 'File re-scanned');
              panel.open = 'info';
              paint();
              reloadFilmsAndLibrary();
            } catch (e) { toast(e.message); }
          },
        }, 'Re-scan this file'),
        film && film.override ? h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: async () => {
            await postJson('/api/hub/adflix/meta/unlink', { targetType: 'film', target: filmId })
              .catch((e) => toast(e.message));
            toast('TPDB metadata removed');
            reloadFilmsAndLibrary();
          },
        }, 'Unlink TPDB') : null),
      body);
    paint();
    return section;
  }


  // Home dashboard card (3.2.10): metadata completeness, new files,
  // broken/orphans, and the Recently added files row.
  function adflixHomeLibraryCard() {
    loadAdflixSummary(false);
    if (!adflixSummary) return null;
    const comp = adflixSummary.completeness || {};
    const missing = comp.missing || {};
    const recent = adflixSummary.recentlyAdded || [];
    return h('section', { class: 'adflix-lib-card', 'aria-label': 'Library metadata' },
      h('div', { class: 'adflix-lib-card-main' },
        h('h2', { class: 'film-row-h' }, h('a', { href: '#/adflix/library' }, 'Library & metadata')),
        h('p', null,
          h('strong', null, `Metadata ${comp.percent ?? 100}% complete`),
          ` - ${num(comp.complete || 0)} of ${num(comp.playableVideos ?? comp.videos ?? 0)} playable videos complete, `,
          `${num(missing.everything || 0)} missing something, `,
          `${num(comp.broken || 0)} broken, ${num(comp.orphans || 0)} orphans`),
        completenessBar(comp.percent),
        h('div', { class: 'toolbar' },
          h('a', { class: 'btn small ghost', href: FLIX.libraryHref({ view: 'files' }) }, 'All files'),
          h('a', { class: 'btn small ghost', href: FLIX.libraryHref({ view: 'inbox' }) },
            adflixSummary.newCount ? `New files (${num(adflixSummary.newCount)})` : 'New files'),
          h('a', { class: 'btn small ghost', href: FLIX.libraryHref({ view: 'missing' }) },
            'Missing metadata'))),
      recent.length ? [
        h('h2', { class: 'film-row-h' }, 'Recently added files'),
        h('div', { class: 'film-row adflix-recent-files' }, recent.map((r) => {
          const film = r.filmId ? (state.films || []).find((f) => f.id === r.filmId) : null;
          const img = film ? filmImage(film) : null;
          const body = [
            img ? h('img', { src: img, alt: '', loading: 'lazy', onerror: dropBrokenImg }) : null,
            r.isNew ? h('span', { class: 'chip adflix-new' }, 'New') : null,
            h('span', { class: 'cap' },
              h('span', { class: 'film-cap-title' }, FLIX.textOf(r.title) || FLIX.textOf(r.name)),
              h('span', { class: 'film-cap-sub' },
                FLIX.joinText([r.studio, FLIX.formatDate(r.mtime),
                  Number.isFinite(r.completeness) ? `${r.completeness}% metadata` : null]))),
          ];
          return r.filmId
            ? h('a', { class: 'tile film-tile adflix-home-tile', href: FLIX.videoHref({ filmId: r.filmId }), title: r.path }, body)
            : h('a', {
              class: 'tile film-tile adflix-home-tile',
              href: `#/adflix/library?q=${encodeURIComponent(r.name)}`, title: r.path,
            }, body);
        })),
      ] : null);
  }

  function viewAdflixLibrary(params) {
    const head = adflixHead('library');
    const view = FLIX.LIBRARY_VIEWS.includes(params.get('view')) ? params.get('view') : 'files';
    const viewBtn = (id, label) => h('a', {
      class: `btn small ${view === id ? '' : 'ghost'}`,
      href: FLIX.libraryHref({ view: id }),
      'aria-current': view === id ? 'page' : null,
    }, id === 'inbox' && state.libraryNew ? `${label} (${num(state.libraryNew)})` : label);
    const scanLine = h('span', { class: 'muted small adflix-scan-line' });
    const paintScan = (scan, summary) => {
      if (!scan) return;
      if (scan.state === 'running') {
        scanLine.textContent = `Scanning ... ${num(scan.scanned)} files so far`;
      } else if (scan.state === 'done' && scan.diff) {
        scanLine.textContent = `Last scan: ${num(scan.total || 0)} files, `
          + `${num(scan.diff.added)} new, ${num(scan.diff.changed)} changed, `
          + `${num(scan.diff.removed)} removed${scan.truncated ? ' (bounded scan, truncated)' : ''}`;
      } else if (summary && summary.scannedAt) {
        scanLine.textContent = `Scanned ${summary.scannedAt.slice(0, 16).replace('T', ' ')}`
          + (summary.lastDiff
            ? ` - ${num(summary.lastDiff.added)} new, ${num(summary.lastDiff.changed)} changed, ${num(summary.lastDiff.removed)} removed`
            : '');
      }
    };
    const rescanBtn = h('button', {
      class: 'btn small', type: 'button',
      onclick: async () => {
        rescanBtn.disabled = true;
        try {
          await postJson('/api/hub/adflix/library/scan', {});
          const poll = async () => {
            const d = await api('/api/hub/adflix/library/scan/status');
            paintScan(d.scan, null);
            if (d.scan.state === 'running') { setTimeout(poll, 800); return; }
            rescanBtn.disabled = false;
            if (d.scan.state === 'error') toast(`Scan failed: ${d.scan.error}`);
            else {
              toast('Library re-scanned');
              libCache.key = '';
              libCache.data = null;
              loadAdflixSummary(true);
              render(false);
            }
          };
          poll();
        } catch (e) {
          rescanBtn.disabled = false;
          toast(e.message);
        }
      },
    }, 'Rescan for new files');
    const summary = libCache.data && libCache.data.summary;
    if (summary) paintScan(summary.scan, summary);
    const shell = [
      ...head,
      h('p', { class: 'lead' },
        'Every file in the Adflix library on disk, including unrecognised and unsupported ones. '
        + 'The library is read-only; scan state, local edits and overrides live on this server.'),
      h('div', { class: 'toolbar adflix-library-bar' },
        viewBtn('files', 'All files'), viewBtn('inbox', 'New files'),
        viewBtn('missing', 'Missing metadata'), viewBtn('orphans', 'Orphans'),
        rescanBtn, scanLine,
        h('a', { class: 'btn small ghost', href: '/api/hub/adflix/library/export?format=csv' },
          'Export missing (CSV)'),
        h('a', { class: 'btn small ghost', href: '/api/hub/adflix/library/export?format=json' },
          'Export missing (JSON)')),
    ];
    if (view === 'inbox') return [...shell, adflixInboxView()];
    if (view === 'missing') return [...shell, adflixMissingView(params)];
    return [...shell, adflixFilesView(params, view === 'orphans')];
  }

  function libFetch(key, path) {
    if (libCache.key === key && (libCache.data || libCache.loading)) {
      return libCache.data;
    }
    libCache.key = key;
    libCache.data = null;
    libCache.error = null;
    libCache.loading = true;
    api(path)
      .then((d) => {
        if (libCache.key !== key) return;
        libCache.data = d;
        if (d.summary) state.libraryNew = d.summary.newCount || 0;
        if (d.total !== undefined && path.includes('/inbox')) state.libraryNew = d.total;
      })
      .catch((e) => { if (libCache.key === key) libCache.error = e.message; })
      .finally(() => {
        libCache.loading = false;
        if (route().id === 'adflix') render(false);
      });
    return null;
  }

  function filePosterThumb(r, v) {
    const film = r.filmId ? (state.films || []).find((f) => f.id === r.filmId) : null;
    const img = film ? filmImage(film) : null;
    if (img) {
      return h('span', { class: 'adflix-file-thumb' },
        h('img', { src: img, alt: '', loading: 'lazy', onerror: dropBrokenImg }));
    }
    const label = v.groupType === 'dvd' ? 'DVD'
      : v.kind === 'video' ? 'Film' : v.kind === 'image' ? 'Image'
        : v.kind === 'nfo' ? '.nfo' : (v.ext || v.kind || 'File').toUpperCase();
    return h('span', { class: 'adflix-file-thumb adflix-file-thumb-empty', 'aria-hidden': 'true' }, label);
  }
  // Both layouts render; CSS shows cards below ~1100px (tablet
  // portrait included) and the table only on wide screens, so the
  // Metadata column can never be squeezed off a tablet (3.2.11).
  // layout 'grid' forces cards at any width.
  function fileTable(rows, layout) {
    if (!rows.length) return h('p', { class: 'empty' }, 'No files match.');
    const cards = h('div', { class: 'adflix-file-cards' }, rows.map((r) => {
      const v = FLIX.fileRowView(r);
      return h('div', { class: `adflix-file-card${v.broken ? ' adflix-row-broken' : ''}` },
        filePosterThumb(r, v),
        h('div', { class: 'adflix-file-card-main' },
          h('p', { class: 'adflix-file-name', title: v.path }, v.name,
            v.isNew ? h('span', { class: 'chip adflix-new' }, 'New') : null,
            v.duplicateHint
              ? h('span', { class: 'chip adflix-dupe-hint', title: 'Another file has the exact same name and size' }, 'Possible duplicate')
              : null),
          v.folder ? h('p', { class: 'muted small adflix-file-folder', title: v.folder }, v.folder) : null,
          h('p', { class: 'muted small' },
            FLIX.joinText([v.sizeText, v.modifiedText, v.durationText, v.codecText])),
          FLIX.joinText([v.statusText, v.completenessText, v.groupLine, v.pairedText])
            ? h('p', { class: 'small adflix-file-meta-line' },
              FLIX.joinText([v.statusText, v.completenessText, v.groupLine, v.pairedText]))
            : null,
          completenessBar(v.completeness),
          badgeChips(v.badges),
          fileRowActions(r)));
    }));
    if (layout === 'grid') return cards;
    const table = h('div', { class: 'adflix-table-wrap' },
      h('table', { class: 'adflix-file-table' },
        h('thead', null, h('tr', null,
          ['File', 'Folder', 'Size', 'Modified', 'Duration', 'Codec', 'Metadata', ''].map(
            (label) => h('th', null, label)))),
        h('tbody', null, rows.map((r) => {
          const v = FLIX.fileRowView(r);
          return h('tr', { class: v.broken ? 'adflix-row-broken' : '' },
            h('td', { class: 'adflix-file-name', title: v.path },
              v.name,
              v.isNew ? h('span', { class: 'chip adflix-new' }, 'New') : null,
              v.duplicateHint
                ? h('span', { class: 'chip adflix-dupe-hint', title: 'Another file has the exact same name and size' }, 'Possible duplicate')
                : null,
              v.groupLine ? h('span', { class: 'muted small adflix-group-line' }, v.groupLine) : null,
              v.pairedText ? h('span', { class: 'muted small adflix-group-line' }, v.pairedText) : null),
            h('td', { class: 'adflix-file-folder', title: v.folder }, v.folder || '(root)'),
            h('td', { class: 'adflix-file-num' }, v.sizeText),
            h('td', { class: 'adflix-file-num' }, v.modifiedText),
            h('td', { class: 'adflix-file-num' }, v.durationText || '-'),
            h('td', null, v.codecText || '-'),
            h('td', { class: 'adflix-file-metadata' }, v.statusText || '-',
              completenessBar(v.completeness), badgeChips(v.badges)),
            h('td', null, fileRowActions(r)));
        }))));
    return h('div', { class: 'adflix-file-listing' }, cards, table);
  }
  function fileRowActions(r) {
    const actions = [];
    if (r.filmId) {
      actions.push(h('a', { class: 'btn small ghost', href: FLIX.videoHref({ filmId: r.filmId }) }, 'Open'));
      actions.push(h('a', { class: 'btn small ghost', href: FLIX.watchHref(r.filmId) }, 'Watch'));
    }
    if (r.kind === 'video') {
      actions.push(h('a', {
        class: 'btn small ghost',
        href: FLIX.metadataHref({ kind: 'film', target: r.filmId || r.path }),
      }, 'Metadata'));
    }
    return actions.length ? h('span', { class: 'adflix-file-actions' }, actions) : null;
  }

  function adflixFilesView(params, orphansOnly) {
    const q = new URLSearchParams();
    for (const k of ['q', 'status', 'folder', 'ext', 'kind', 'missing', 'sort', 'dir', 'page', 'perPage', 'minSize', 'maxSize']) {
      if (params.get(k)) q.set(k, params.get(k));
    }
    if (orphansOnly) q.set('status', 'orphan');
    const key = `files:${q}`;
    const data = libFetch(key, `/api/hub/adflix/library/files?${q}`);
    if (!data) {
      return libCache.error
        ? h('p', { class: 'err' }, libCache.error)
        : h('p', { class: 'empty' }, 'Loading library files ... (the first scan takes a while)');
    }
    const summary = data.summary || {};
    const comp = summary.completeness || {};
    const withParams = (changes) => {
      const n = new URLSearchParams(params);
      for (const [k, v] of Object.entries(changes)) {
        if (v) n.set(k, v); else n.delete(k);
      }
      if (!('page' in changes)) n.delete('page');
      return `#/adflix/library${n.toString() ? `?${n}` : ''}`;
    };
    const search = h('input', {
      class: 'field small', type: 'search', value: params.get('q') || '',
      placeholder: 'Search filename or path', 'aria-label': 'Search files',
    });
    const pick = (name, label, options, value) => h('select', {
      class: 'field small', 'aria-label': label,
      onchange: (e) => { location.hash = withParams({ [name]: e.target.value }); },
    }, options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
    const layout = params.get('layout') === 'grid' ? 'grid' : 'table';
    return h('div', null,
      h('div', { class: 'adflix-lib-summary' },
        h('p', null,
          h('strong', null, `${num(summary.totalFiles || 0)} files`),
          ` - ${num(comp.videos || 0)} videos, metadata ${comp.percent ?? 100}% complete overall, `,
          `${num(comp.complete || 0)} complete, ${num(comp.broken || 0)} broken, `,
          `${num(comp.unsupported || 0)} unsupported, ${num(comp.orphans || 0)} orphans, `,
          `${num(summary.newCount || 0)} new`),
        h('p', { class: 'muted small' },
          FLIX.libraryCountsText(comp, summary.totalFiles)),
        completenessBar(comp.percent)),
      orphansOnly
        ? h('p', { class: 'muted small' },
          `Orphan .nfo and poster files with no video they can belong to `
          + `(${num(comp.pairedSidecars || 0)} sidecars are paired with a film and not listed here). `
          + 'Nothing is deleted; rename or remove them on disk if they are leftovers.')
        : h('div', { class: 'toolbar adflix-file-filters' },
          h('form', {
            class: 'adsf-search',
            onsubmit: (e) => { e.preventDefault(); location.hash = withParams({ q: search.value.trim() }); },
          }, search),
          pick('status', 'Metadata status', [
            ['', 'Any status'], ['complete', 'Complete'], ['partial', 'Partial'],
            ['missing', 'No metadata'], ['broken', 'Broken'],
            ['unsupported', 'Unsupported'], ['unrecognised', 'Unrecognised'],
            ['dvd', 'DVD structure'], ['orphan', 'Orphan'],
          ], params.get('status') || ''),
          pick('missing', 'Missing field', [
            ['', 'Missing: any'], ...FLIX.MISSING_FILTERS,
          ], params.get('missing') || ''),
          pick('kind', 'File kind', [
            ['', 'Any kind'], ['video', 'Video'], ['image', 'Image'],
            ['nfo', '.nfo'], ['subtitle', 'Subtitle'], ['audio', 'Audio'], ['other', 'Other'],
          ], params.get('kind') || ''),
          pick('folder', 'Folder', [
            ['', 'All folders'], ...(summary.folders || []).map((f) => [f, f]),
          ], params.get('folder') || ''),
          pick('ext', 'Extension', [
            ['', 'Any extension'], ...(summary.exts || []).map((e) => [e, `.${e}`]),
          ], params.get('ext') || ''),
          pick('sort', 'Sort', [
            ['modified', 'Modified'], ['name', 'Name'], ['path', 'Path'],
            ['size', 'Size'], ['completeness', 'Completeness'], ['duration', 'Duration'],
          ], params.get('sort') || 'modified'),
          pick('dir', 'Direction', [['desc', 'Descending'], ['asc', 'Ascending']],
            params.get('dir') || 'desc'),
          h('a', {
            class: `btn small ${layout === 'table' ? '' : 'ghost'}`,
            href: withParams({ layout: '' }),
          }, 'Table'),
          h('a', {
            class: `btn small ${layout === 'grid' ? '' : 'ghost'}`,
            href: withParams({ layout: 'grid' }),
          }, 'Grid')),
      h('p', { class: 'muted small' },
        `${num(data.total)} files - page ${num(data.page)} of ${num(data.pages)}`),
      fileTable(data.rows || [], layout),
      h('div', { class: 'toolbar' },
        data.page > 1
          ? h('a', { class: 'btn small ghost', href: withParams({ page: String(data.page - 1) }) }, 'Previous page')
          : null,
        data.page < data.pages
          ? h('a', { class: 'btn small ghost', href: withParams({ page: String(data.page + 1) }) }, 'Next page')
          : null));
  }

  function adflixInboxView() {
    const data = libFetch('inbox', '/api/hub/adflix/library/inbox');
    if (!data) {
      return libCache.error
        ? h('p', { class: 'err' }, libCache.error)
        : h('p', { class: 'empty' }, 'Loading new files ...');
    }
    const rows = data.rows || [];
    if (!rows.length) {
      return h('p', { class: 'empty' },
        'No new files. Rescan after adding films and they will land here.');
    }
    inboxWork.index = Math.max(0, Math.min(rows.length - 1, inboxWork.index));
    const current = rows[inboxWork.index];
    const exactReady = inboxWork.exact && inboxWork.exact.length;
    const workBody = h('div', { class: 'adflix-inbox-work' });
    const paintWork = () => {
      const found = inboxWork.candidates[current.path];
      replaceKids(workBody, [
        h('h3', null, `Suggestion queue: ${FLIX.queuePositionText(inboxWork.index, rows.length)}`),
        h('p', { class: 'adflix-file-name', title: current.path },
          FLIX.textOf(current.displayName) || FLIX.textOf(current.name)),
        h('p', { class: 'muted small' },
          FLIX.joinText([current.folder, FLIX.formatBytes(current.size),
            FLIX.formatDate(current.mtime),
            current.meta ? FLIX.joinText([FLIX.statusLabel(current.meta.status),
              Number.isFinite(current.meta.completeness)
                ? `${current.meta.completeness}%` : null], ' ') : null,
            current.dateHint ? `date hint ${current.dateHint}` : null])),
        badgeChips(current.meta && current.meta.badges),
        h('div', { class: 'toolbar' },
          h('button', {
            class: 'btn small ghost', type: 'button', disabled: inboxWork.index === 0 || null,
            onclick: () => { inboxWork.index -= 1; render(false); },
          }, 'Previous'),
          h('button', {
            class: 'btn small ghost', type: 'button',
            disabled: inboxWork.index >= rows.length - 1 || null,
            onclick: () => { inboxWork.index += 1; render(false); },
          }, 'Next'),
          data.tpdbConfigured && current.kind === 'video' ? h('button', {
            class: 'btn small', type: 'button',
            onclick: async () => {
              replaceKids(workBody, h('p', { class: 'empty' }, 'Searching TPDB ...'));
              try {
                const d = await api(`/api/hub/adflix/library/suggest?id=${encodeURIComponent(current.path)}`);
                inboxWork.candidates[current.path] = d;
              } catch (e) {
                inboxWork.candidates[current.path] = { error: e.message, candidates: [] };
              }
              paintWork();
            },
          }, `Find metadata for "${FLIX.textOf(current.cleanTitle) || FLIX.textOf(current.displayName) || FLIX.textOf(current.name)}"`) : null,
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: async () => {
              await postJson('/api/hub/adflix/library/inbox/seen', { paths: [current.path] });
              toast('Marked seen');
              libCache.key = ''; libCache.data = null; render(false);
            },
          }, 'Mark seen / skip'),
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: async () => {
              await postJson('/api/hub/adflix/library/inbox/dismiss', { paths: [current.path] });
              toast('Dismissed');
              libCache.key = ''; libCache.data = null; render(false);
            },
          }, 'Dismiss')),
        found && found.error ? h('p', { class: 'err' }, found.error) : null,
        found && found.candidates && found.candidates.length
          ? h('div', { class: 'adflix-meta-grid' }, found.candidates.map((c) =>
            candidateCard(c, (cand) => confirmFilmCandidate(current.path, cand)
              .catch((e) => toast(e.message)))))
          : found ? h('p', { class: 'empty' }, 'No TPDB matches for the cleaned title.') : null,
      ]);
    };
    paintWork();
    return h('div', null,
      h('p', null, h('strong', null, `${num(rows.length)} new files`),
        ' since the last scan. Confirm metadata one by one, or check for single exact-title matches first.'),
      data.tpdbConfigured ? h('div', { class: 'toolbar' },
        h('button', {
          class: 'btn small ghost', type: 'button', disabled: inboxWork.checking || null,
          onclick: async () => {
            inboxWork.checking = true;
            inboxWork.exact = [];
            render(false);
            for (const row of rows.filter((r) => r.kind === 'video' && r.filmId)) {
              try {
                const d = await api(`/api/hub/adflix/library/suggest?id=${encodeURIComponent(row.path)}`);
                inboxWork.candidates[row.path] = d;
                if (d.exactSingle) {
                  inboxWork.exact.push({
                    id: row.path,
                    candidate: d.candidates.find((c) => c.match === 'full'),
                  });
                }
              } catch { /* one failure does not stop the check */ }
            }
            inboxWork.checking = false;
            toast(inboxWork.exact.length
              ? `${inboxWork.exact.length} single exact-title matches found`
              : 'No single exact-title matches');
            render(false);
          },
        }, inboxWork.checking ? 'Checking exact matches ...' : 'Check exact-title matches'),
        exactReady ? h('button', {
          class: 'btn small', type: 'button',
          onclick: async () => {
            try {
              const d = await postJson('/api/hub/adflix/library/bulk-exact',
                { items: inboxWork.exact });
              toast(`${d.confirmed.length} exact matches confirmed`
                + (d.refused.length ? `, ${d.refused.length} refused` : ''));
              inboxWork.exact = null;
              reloadFilmsAndLibrary();
            } catch (e) { toast(e.message); }
          },
        }, `Confirm ${num(inboxWork.exact.length)} exact matches`) : null) : null,
      workBody,
      h('div', { class: 'toolbar' },
        h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: async () => {
            await postJson('/api/hub/adflix/library/inbox/seen', { all: true });
            libCache.key = ''; libCache.data = null; render(false);
          },
        }, 'Mark all seen')),
      fileTable(rows, 'table'));
  }

  function adflixMissingView(params) {
    const missing = params.get('missing') || '';
    // Playable films first by default; unsupported/DVD wait in their
    // own scope instead of blocking the queue (3.2.11).
    const scope = ['playable', 'unsupported', 'all'].includes(params.get('scope'))
      ? params.get('scope') : 'playable';
    const key = `missing:${missing}:${scope}`;
    const mq = new URLSearchParams({ scope });
    if (missing) mq.set('missing', missing);
    const data = libFetch(key, `/api/hub/adflix/library/missing?${mq}`);
    const chips = h('div', { class: 'toolbar adflix-missing-chips' },
      FLIX.MISSING_FILTERS.map(([id, label]) => h('a', {
        class: `btn small ${(data && data.missing === id) || missing === id ? '' : 'ghost'}`,
        href: `${FLIX.libraryHref({ view: 'missing', missing: id })}&scope=${scope}`,
      }, label)),
      [['playable', 'Playable first'], ['unsupported', 'Unsupported & DVD'], ['all', 'Everything']]
        .map(([id, label]) => h('a', {
          class: `btn small ${scope === id ? '' : 'ghost'}`,
          href: `${FLIX.libraryHref({ view: 'missing', missing })}${missing ? '&' : '?'}scope=${id}`,
        }, label)));
    if (!data) {
      return h('div', null, chips, libCache.error
        ? h('p', { class: 'err' }, libCache.error)
        : h('p', { class: 'empty' }, 'Loading missing-metadata queue ...'));
    }
    const comp = (data.summary && data.summary.completeness) || {};
    const current = data.current;
    const workBody = h('div', { class: 'adflix-missing-work' });
    const queueAction = async (body) => {
      await postJson('/api/hub/adflix/library/queue', body).catch((e) => toast(e.message));
      libCache.key = ''; libCache.data = null; render(false);
    };
    if (current) {
      const found = inboxWork.candidates[current.path];
      replaceKids(workBody, [
        h('h3', null, `Work queue: ${FLIX.queuePositionText(data.index, data.total)}`,
          data.skipped ? h('span', { class: 'muted small' }, ` (${num(data.skipped)} skipped)`) : null),
        h('p', { class: 'adflix-file-name', title: current.path },
          FLIX.textOf(current.displayName) || FLIX.textOf(current.name)),
        h('p', { class: 'muted small' },
          FLIX.joinText([current.folder, FLIX.formatBytes(current.size),
            FLIX.formatDate(current.mtime),
            current.groupType === 'dvd' ? `DVD structure (${current.groupCount || 1} files)` : null,
            current.groupType === 'multipart' ? `Multi-part (${current.groupCount || 1} parts)` : null,
            current.dateHint ? `date hint ${current.dateHint}` : null])),
        completenessBar(current.meta && current.meta.completeness),
        badgeChips(current.meta && current.meta.badges),
        h('div', { class: 'toolbar' },
          data.prevId ? h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => queueAction({ action: 'goto', missing: data.missing, scope, at: data.prevId }),
          }, 'Previous') : null,
          data.nextId ? h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => queueAction({ action: 'goto', missing: data.missing, scope, at: data.nextId }),
          }, 'Next') : null,
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => queueAction({ action: 'skip', missing: data.missing, scope, at: current.path }),
          }, 'Skip for now'),
          h('button', {
            class: 'btn small ghost', type: 'button',
            onclick: () => queueAction({ action: 'reset', missing: data.missing, scope }),
          }, 'Restart queue'),
          current.filmId ? h('a', {
            class: 'btn small ghost', href: FLIX.videoHref({ filmId: current.filmId }),
          }, 'Open film') : null,
          data.summary && data.summary.tpdbConfigured && current.kind === 'video'
            ? h('button', {
              class: 'btn small', type: 'button',
              onclick: async () => {
                replaceKids(workBody, h('p', { class: 'empty' }, 'Searching TPDB ...'));
                try {
                  const d = await api(`/api/hub/adflix/library/suggest?id=${encodeURIComponent(current.path)}`);
                  inboxWork.candidates[current.path] = d;
                } catch (e) {
                  inboxWork.candidates[current.path] = { error: e.message, candidates: [] };
                }
                libCache.key = ''; libCache.data = null; render(false);
              },
            }, `Find metadata for "${FLIX.textOf(current.cleanTitle) || FLIX.textOf(current.displayName) || FLIX.textOf(current.name)}"`) : null),
        found && found.error ? h('p', { class: 'err' }, found.error) : null,
        found && found.candidates && found.candidates.length
          ? h('div', { class: 'adflix-meta-grid' }, found.candidates.map((c) =>
            candidateCard(c, (cand) => confirmFilmCandidate(current.path, cand)
              .catch((e) => toast(e.message)))))
          : found ? h('p', { class: 'empty' }, 'No TPDB matches for the cleaned title.') : null,
      ]);
    }
    return h('div', null,
      chips,
      h('p', null,
        h('strong', null, `Metadata ${comp.percent ?? 100}% complete`),
        ` across ${num(comp.playableVideos ?? comp.videos ?? 0)} playable videos; ${num(data.total)} in this queue. `,
        'Position and skips are saved on the server, so the queue resumes where you left it.'),
      current ? workBody
        : h('p', { class: 'empty' },
          data.skipped
            ? 'Queue finished apart from skipped films. Restart the queue to revisit them.'
            : 'Nothing missing here. The library metadata is complete for this filter.'));
  }

  function viewAdflixMetadata(params) {
    if (!state.films && !state.filmsError) loadFilms(false);
    const head = adflixHead('metadata');
    const waiting = filmListState(() => { state.filmsError = null; loadFilms(true); render(false); });
    if (waiting) return [...head, waiting];
    const kind = params.get('kind') === 'performer' ? 'performer'
      : params.get('kind') === 'studio' ? 'studio' : 'film';
    const films = state.films || [];
    const performerNames = FLIX.performersFromFilms(films).map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    const studioNames = FLIX.studiosFromFilms(films).map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    let target = params.get('target') || '';
    if (kind === 'film' && !films.some((f) => f.id === target)) target = films.length ? films[0].id : '';
    if (kind === 'performer' && !performerNames.includes(target)) target = performerNames[0] || '';
    if (kind === 'studio' && !studioNames.includes(target)) target = studioNames[0] || '';
    const targetFilm = kind === 'film' ? films.find((f) => f.id === target) : null;
    const meta = kind === 'performer' ? FLIX.performerMeta(target, state.filmPerformers) : null;
    const studioMeta = kind === 'studio' ? FLIX.studioMeta(target, state.filmStudios) : null;
    const currentOverride = kind === 'film'
      ? (targetFilm && targetFilm.override
        ? { ...targetFilm.override, heading: targetFilm.title } : null)
      : kind === 'studio'
        ? (studioMeta && studioMeta.override
          ? { ...studioMeta.override, heading: studioMeta.override.name } : null)
        : (meta && meta.override ? { ...meta.override, heading: meta.override.name } : null);

    const kindBtn = (id, label) => h('a', {
      class: `btn small ${kind === id ? '' : 'ghost'}`,
      href: FLIX.metadataHref({ kind: id }),
      'aria-current': kind === id ? 'page' : null,
    }, label);
    const targetPick = h('select', {
      class: 'field', 'aria-label': kind === 'film' ? 'Film' : kind === 'studio' ? 'Studio' : 'Performer',
      onchange: (e) => { location.hash = FLIX.metadataHref({ kind, target: e.target.value }); },
    },
    kind === 'film'
      ? films.map((f) => h('option', { value: f.id, selected: f.id === target },
        `${f.title}${f.year ? ` (${f.year})` : ''}${f.metaSource === 'tpdb' ? ' · TPDB' : ''}`))
      : (kind === 'studio' ? studioNames : performerNames)
        .map((n) => h('option', { value: n, selected: n === target }, n)));
    const search = h('input', {
      class: 'field', type: 'search', autocomplete: 'off',
      value: kind === 'film' ? (targetFilm ? targetFilm.title : '') : target,
      placeholder: kind === 'film' ? 'Search TPDB scenes and movies'
        : kind === 'studio' ? 'Search TPDB sites' : 'Search TPDB performers',
      'aria-label': 'TPDB search',
    });
    const results = h('div', { class: 'adflix-meta-results', role: 'status' });
    const reload = () => { state.films = null; loadFilms(true); render(false); };

    async function confirm(candidate) {
      try {
        const d = await api('/api/hub/adflix/meta/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetType: kind, target, candidate }),
        });
        toast('TPDB metadata saved');
        if (kind === 'studio') delete studioPages[target];
        followOrganize(d && d.organize);
        reload();
      } catch (e) {
        toast(e.message);
      }
    }
    async function unlink() {
      try {
        await api('/api/hub/adflix/meta/unlink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetType: kind, target }),
        });
        toast('TPDB metadata removed');
        if (kind === 'studio') delete studioPages[target];
        reload();
      } catch (e) {
        toast(e.message);
      }
    }
    async function runSearch() {
      const q = search.value.trim();
      if (!q) return toast('Type a search first');
      results.replaceChildren(h('p', { class: 'empty' }, 'Searching TPDB ...'));
      try {
        const d = await api(`/api/hub/adflix/meta/search?kind=${kind}&q=${encodeURIComponent(q)}`);
        const candidates = d.candidates || [];
        if (!candidates.length) {
          results.replaceChildren(h('p', { class: 'empty' },
            'No TPDB matches. Try a shorter or different search.'));
          return;
        }
        results.replaceChildren(
          (d.warnings || []).map((w) => h('p', { class: 'muted small' }, w)),
          h('p', { class: 'muted small' },
            `${candidates.length} candidates from TPDB. Nothing is saved until you confirm one.`),
          h('div', { class: 'adflix-meta-grid' }, candidates.map((c) => {
            const v = FLIX.candidateView(c);
            return h('div', { class: `adflix-meta-card${v.isMovie ? ' adflix-meta-card-movie' : ''}` },
              v.image
                ? h('span', { class: 'adflix-meta-cover' },
                  h('img', { src: v.image, alt: '', loading: 'lazy', onerror: dropBrokenImg }),
                  v.coverLabel ? h('span', { class: 'chip adflix-back-label' }, v.coverLabel) : null)
                : h('div', { class: 'adflix-meta-noimg', 'aria-hidden': 'true' },
                  v.heading.slice(0, 1).toUpperCase()),
              v.backImage ? h('span', { class: 'adflix-meta-back' },
                h('img', { src: v.backImage, alt: '', loading: 'lazy', onerror: dropBrokenImg }),
                h('span', { class: 'chip adflix-back-label' }, 'Back cover')) : null,
              h('div', { class: 'adflix-meta-body' },
                h('p', { class: 'adflix-meta-title' }, `${v.mark} ${v.heading}`,
                  kind === 'studio' && FLIX.isExactSiteSuggestion(c, target)
                    ? h('span', { class: 'chip adflix-exact-suggestion' }, 'Exact name match')
                    : null),
                v.subline ? h('p', { class: 'muted small' }, v.subline) : null,
                v.actors.length ? h('p', { class: 'muted small' }, v.actors.join(', ')) : null,
                v.aliases.length ? h('p', { class: 'muted small' }, `Also: ${v.aliases.join(', ')}`) : null,
                v.plot ? h('p', { class: 'muted small adflix-meta-plot' }, v.plot) : null,
                h('button', {
                  class: 'btn small', type: 'button',
                  onclick: () => confirm(c),
                }, kind === 'film' ? 'Use for this film'
                  : kind === 'studio' ? 'Link this site' : 'Use for this performer')));
          })));
      } catch (e) {
        results.replaceChildren(h('p', { class: 'err' }, e.message));
      }
    }

    return [
      ...head,
      h('p', { class: 'lead' },
        'Match a film or performer against ThePornDB (TPDB). '
        + 'A confirmed match is stored on this server and labelled TPDB; '
        + 'the library files are never changed.'),
      h('div', { class: 'toolbar' }, kindBtn('film', 'Film'), kindBtn('performer', 'Performer'), kindBtn('studio', 'Studio')),
      target
        ? h('div', { class: 'creator-toolbar' }, targetPick)
        : h('p', { class: 'empty' }, kind === 'film'
          ? 'No films in the Adflix library yet.'
          : kind === 'studio' ? 'No studios in the Adflix library yet.'
            : 'No performers named in the Adflix library yet.'),
      currentOverride
        ? h('div', { class: 'adflix-meta-current' },
          h('p', null, h('span', { class: 'chip adflix-tpdb' }, 'TPDB'),
            ` ${currentOverride.heading}`,
            currentOverride.studio ? ` · ${currentOverride.studio}` : ''),
          h('p', { class: 'muted small' },
            'This metadata is applied now. Search below to replace it, or unlink to '
            + 'return to the library metadata.'),
          h('button', { class: 'btn small ghost', type: 'button', onclick: unlink }, 'Unlink TPDB metadata'))
        : null,
      state.tpdbConfigured
        ? h('form', {
          class: 'adsf-search adflix-meta-search',
          onsubmit: (e) => { e.preventDefault(); runSearch(); },
        }, search, h('button', { class: 'btn small', type: 'submit' }, 'Search TPDB'))
        : h('p', { class: 'empty' },
          'TPDB search is not configured on the server. Set TPDB_API_KEY in the '
          + 'server environment (compose env) and restart Grabbit, then this page '
          + 'can search. Library pictures and existing overrides work without it.'),
      results,
    ];
  }

  // The film player: the shared vertical player (public/hub/shared/feed-player.js)
  // that TikShortis and Adshortis use, over the page's current filter and
  // order. Swipe or arrow up/down for the next film, double tap the sides to
  // seek, autoplay of the next film, and a per-film place to resume from. It
  // is its own layer, driven by the `open` parameter like the viewer.
  const FILM_FEED_PAGE = 12;
  const FILM_SPEEDS = [1, 1.25, 1.5, 2, 0.75];
  const FILM_KEYS = { sound: 'grabbit.adflix.sound', autoplay: 'grabbit.adflix.autoplay', clean: 'grabbit.adflix.clean', progress: 'grabbit.adflix.progress' };
  // Per-viewer conveniences only, so localStorage; every access may throw.
  const filmStore = {
    get(k) {
      if (!Object.values(FILM_KEYS).includes(k)) return null;
      try { return window.localStorage.getItem(k); } catch { return null; }
    },
    set(k, v) {
      if (!Object.values(FILM_KEYS).includes(k)) return;
      // The core stores autoplay as '1' or nothing; here it is on unless
      // turned off, so "off" has to be written down.
      if (k === FILM_KEYS.autoplay) v = v === null ? '0' : '1';
      try { if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch { /* private mode */ }
    },
  };
  const filmPrefs = {
    muted: filmStore.get(FILM_KEYS.sound) === 'muted',
    speed: 1,
    autoScroll: filmStore.get(FILM_KEYS.autoplay) !== '0',
    chromeHidden: filmStore.get(FILM_KEYS.clean) === '1',
  };

  // Where each film was left: { [film id]: { t, d, at } }, seconds and ms.
  // A film watched to the end drops out; the 100 newest are kept.
  const FILM_RESUME_MIN = 30;
  function filmProgress() {
    try {
      const o = JSON.parse(filmStore.get(FILM_KEYS.progress) || '{}');
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    } catch {
      return {};
    }
  }
  function filmProgressSet(id, t, d) {
    const all = filmProgress();
    if (t === null) delete all[id];
    else if (Number.isFinite(t) && t >= FILM_RESUME_MIN) all[id] = { t: Math.floor(t), d: Number.isFinite(d) ? Math.round(d) : null, at: Date.now() };
    else return;
    for (const k of Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0)).slice(100)) delete all[k];
    filmStore.set(FILM_KEYS.progress, Object.keys(all).length ? JSON.stringify(all) : null);
  }
  function filmContinueList() {
    const all = filmProgress();
    const byId = new Map((state.films || []).map((it) => [it.id, it]));
    return Object.keys(all)
      .filter((id) => byId.has(id))
      .sort((a, b) => (all[b].at || 0) - (all[a].at || 0))
      .map((id) => ({ it: byId.get(id), p: all[id] }));
  }

  const film = { el: null, id: null, leave: [], P: null };
  function filmClose() {
    if (viewerPushed) return history.back();
    const q = new URLSearchParams(route().params);
    q.delete('open');
    location.replace(`#/adflix${q.toString() ? '?' + q : ''}`);
  }
  function filmTeardown() {
    const fns = film.leave;
    film.leave = [];
    for (const fn of fns) {
      try { fn(); } catch { /* keep tearing down */ }
    }
    if (film.el) film.el.remove();
    film.el = null;
    film.id = null;
    film.P = null;
    document.body.classList.remove('viewer-open');
  }
  function syncFilm() {
    const r = route();
    const id = r.id === 'adflix' ? r.params.get('open') : null;
    if (!id || !state.films) {
      if (film.el && !id) {
        filmTeardown();
        viewerPushed = false;
        // The page under the player shows where each film was left.
        if (r.id === 'adflix') render(false);
      }
      return;
    }
    // The player keeps `open` on the film in view; that is no new film.
    if (film.el && film.id === id) return;
    if (film.el) filmTeardown();
    film.id = id;

    // The page's list as the player's items: integer ids by position.
    const list = filmList(r.params);
    let at = list.findIndex((it) => it.id === id);
    const missing = at < 0;
    if (missing) {
      const it = state.films.find((x) => x.id === id);
      if (it) { list.unshift(it); at = 0; }
    }
    const item = (i) => ({ id: i + 1, film: list[i] });
    const range = (a, b) => { const out = []; for (let i = Math.max(0, a); i < Math.min(list.length, b); i++) out.push(item(i)); return out; };
    const startAt = Math.max(0, at);

    const shared = window.GrabbitShared;
    const lu = shared.lucide;
    const SH = shared.sheets({ h, closeIcon: () => lu('x', 20), onError: (e) => toast((e && e.message) || 'Something went wrong.') });
    const railBtn = (name, label, onclick, extra = {}) => {
      const iconBox = h('span', { class: 'tf-rb-ic' }, lu(name, 22));
      const text = h('span', { class: 'tf-rb-l' }, label);
      const el = h(extra.href ? 'a' : 'button', { type: extra.href ? null : 'button', href: extra.href || null, class: 'tf-rb', 'aria-label': extra.aria || label, onclick, 'data-sound-toggle': extra.sound ? '1' : null }, iconBox, text);
      return { el, iconBox, text };
    };
    const filterHref = (key, value) => {
      const q = new URLSearchParams();
      q.set(key, value);
      return `#/adflix?${q}`;
    };
    const speedLabel = () => `${filmPrefs.speed}x`;

    function cardBody(c) {
      const it = c.s.film;
      c.soundBtn = railBtn(filmPrefs.muted ? 'volumeX' : 'volume2', filmPrefs.muted ? 'Muted' : 'Sound', () => P.setMuted(!filmPrefs.muted), { sound: true });
      c.speedBtn = railBtn('gauge', speedLabel(), () => {
        const next = FILM_SPEEDS[(FILM_SPEEDS.indexOf(filmPrefs.speed) + 1) % FILM_SPEEDS.length];
        P.setSpeed(next);
        for (const x of P.cards) if (x.speedBtn) x.speedBtn.text.textContent = speedLabel();
      }, { aria: 'Playback speed' });
      const infoBtn = railBtn('info', 'Details', () => toggleDetails(c));
      const dl = railBtn('download', 'Save', null, { href: filmFileUrl(it.id, 'video', true), aria: 'Download the film' });
      const rail = h('div', { class: 'tf-rail' }, infoBtn.el, c.speedBtn.el, c.soundBtn.el, dl.el);

      const chips = (hrefOf, values) => (values && values.length ? h('div', { class: 'flix-chips' }, values.map((v) => h('a', { class: 'flix-chip', href: hrefOf(v) }, v))) : null);
      const meta = [it.date || (it.year ? String(it.year) : null), it.runtime ? `${it.runtime} min` : null].filter(Boolean).join(' - ');
      c.details = h('div', { class: 'flix-details', hidden: true },
        it.plot ? h('p', { class: 'flix-plot' }, it.plot) : null,
        chips((v) => FLIX.performerHref(v), it.actors),
        chips((v) => filterHref('q', v), it.genres));
      const info = h('div', { class: 'tf-info' },
        it.studio ? h('a', { class: 'tf-who', href: FLIX.studioHref(it.studio) }, h('span', { class: 'tf-name' }, it.studio)) : null,
        h('p', { class: 'tf-title' }, it.title),
        meta ? h('p', { class: 'flix-meta' }, meta) : null,
        c.details);
      return { label: it.title || 'Film', top: [], bottom: [rail, info] };
    }
    function toggleDetails(c) {
      c.details.hidden = !c.details.hidden;
      c.el.classList.toggle('flix-open', !c.details.hidden);
    }
    function paintSound(c) {
      c.soundBtn.iconBox.replaceChildren(lu(filmPrefs.muted ? 'volumeX' : 'volume2', 22));
      c.soundBtn.text.textContent = filmPrefs.muted ? 'Muted' : 'Sound';
      c.soundBtn.el.setAttribute('aria-label', filmPrefs.muted ? 'Turn sound on' : 'Mute');
    }
    const seek = (c, by) => {
      const v = c.video;
      if (!Number.isFinite(v.duration)) return;
      v.currentTime = Math.max(0, Math.min(v.duration - 0.1, v.currentTime + by));
    };

    // The place to resume: the last position seen while the film was the
    // active one. Leaving a film rewinds it, so a position read after that
    // would be 0; the core reports the leave through onWatched.
    function hook(c) {
      if (c.flixHooked) return;
      c.flixHooked = true;
      let savedAt = 0;
      c.video.addEventListener('timeupdate', () => {
        if (P.activeItem !== c.s || !c.flixReady) return;
        c.flixPos = c.video.currentTime;
        if (Date.now() - savedAt > 5000) {
          savedAt = Date.now();
          filmProgressSet(c.s.film.id, c.flixPos, c.video.duration);
        }
      });
    }
    function onActive(c) {
      const it = c.s.film;
      film.id = it.id;
      const q = new URLSearchParams(route().params);
      q.set('open', it.id);
      history.replaceState(history.state, '', `#/adflix?${q}`);
      renderedKey = pageKey();
      hook(c);
      const saved = filmProgress()[it.id];
      c.flixReady = !saved;
      c.flixPos = 0;
      if (!saved) return;
      const go = () => {
        try { c.video.currentTime = saved.t; } catch { /* not seekable yet */ }
        c.flixReady = true;
        c.flixPos = saved.t;
        P.offer(h('div', { class: 'flix-resume' },
          h('span', null, `Resumed at ${fmtDuration(saved.t)}`),
          h('button', { type: 'button', class: 'tf-resume-btn', onclick: () => { c.video.currentTime = 0; c.flixPos = 0; filmProgressSet(it.id, null); P.hideOffer(); } }, 'Start over')));
      };
      if (c.video.readyState >= 1) go();
      else c.video.addEventListener('loadedmetadata', go, { once: true });
    }
    function onWatched(c, _ms, completed) {
      if (!c.s.film) return;
      if (completed) filmProgressSet(c.s.film.id, null);
      else if (c.flixReady) filmProgressSet(c.s.film.id, c.flixPos, c.video.duration);
      c.flixReady = false;
    }

    const back = h('button', { type: 'button', class: 'tf-pill tf-back', 'aria-label': 'Close the player', onclick: () => filmClose() },
      lu('chevronLeft', 15), h('span', null, 'Adflix'));
    const P = shared.feedPlayer({
      h,
      icon: lu,
      sheets: SH,
      store: filmStore,
      storeKeys: { soundLast: FILM_KEYS.sound, autoScroll: FILM_KEYS.autoplay, chrome: FILM_KEYS.clean, resume: null },
      prefs: filmPrefs,
      side: { toggle: () => toggleSide(), isOpen: () => sideOpen() },
      closeMenu: () => closeMenu(),
      onLeave: (fn) => film.leave.push(fn),
      start: { prev: startAt > 0 ? startAt : null },
      load: async (p) => {
        if (p.after !== undefined) {
          const from = Math.max(0, p.after - FILM_FEED_PAGE);
          return { items: range(from, p.after), nextCursor: from > 0 ? from : null };
        }
        const from = p.cursor === null ? startAt : p.cursor;
        const to = from + FILM_FEED_PAGE;
        return { items: range(from, to), nextCursor: to < list.length ? to : null };
      },
      back,
      empty: () => [h('p', null, 'This film is not in the library any more.')],
      end: () => [h('p', null, 'That was the last film in this list.'), h('button', { type: 'button', class: 'tf-sbtn', onclick: () => filmClose() }, 'Back to Adflix')],
      card: cardBody,
      paintSound,
      videoSrc: (s) => filmFileUrl(s.film.id, 'video'),
      poster: (s) => filmImage(s.film) || '',
      onDoubleTap: () => P.toggleFullscreen(),
      onLongPress: (c) => toggleDetails(c),
      onActive,
      onWatched,
      onTabHidden: () => {
        const c = P.cards.find((x) => x.s === P.activeItem);
        if (c && c.flixReady) filmProgressSet(c.s.film.id, c.flixPos, c.video.duration);
      },
      onVideoError: () => toast('This browser cannot play the film (its video codec may be unsupported). Use Save to watch it in a player.'),
      keys: {
        ArrowRight: (c) => seek(c, 10),
        ArrowLeft: (c) => seek(c, -10),
        i: (c) => toggleDetails(c),
      },
    });
    film.P = P;
    const el = h('div', { class: 'viewer flix-viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Film player', 'data-feed-player': '' }, P.root);
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || SH.count() || P.fullscreen) return;
      if (document.querySelector('[role=dialog][aria-modal=true]:not([data-feed-player])')) return;
      e.preventDefault();
      filmClose();
    };
    document.addEventListener('keydown', onKey);
    film.leave.push(() => document.removeEventListener('keydown', onKey));
    document.body.append(el);
    film.el = el;
    document.body.classList.add('viewer-open');
    // The tile that opened the player keeps the focus otherwise, and the core
    // leaves the arrows to a focused link.
    const scroller = P.root.querySelector('.tf-scroll');
    if (scroller) scroller.focus({ preventScroll: true });
  }

  // --- Media viewer --------------------------------------------------------
  // A full-screen layer over the Media page, driven by the `open` parameter:
  // the back button closes it, and a link to it opens the same item. The file
  // is fetched by entry id and variant; the server decides where it lives.
  const viewer = { el: null, id: null, mode: null, detail: null, variant: null, seq: 0, zoom: null };
  const fmtDuration = (s) => {
    if (!Number.isFinite(s)) return '';
    const m = Math.floor(s / 60);
    const sec = Math.round(s % 60);
    return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  };
  // gen=2: the cache generation of H98 (general files revalidate, 18+ files are never stored).
  const fileUrl = (id, v, download) => adultParam(`/api/hub/media/${encodeURIComponent(id)}/file?v=${v}&gen=2${download ? '&download=1' : ''}`);

  // Subtitle files saved beside a video ("Download subtitles" on the Add
  // form), offered in the viewer. The choice (a language, or off) is kept.
  const SUBS_KEY = 'grabbit.hub.subs';
  const subsUrl = (id, lang) => adultParam(`/api/hub/media/${encodeURIComponent(id)}/subs?lang=${encodeURIComponent(lang)}`);
  const langLabel = (lang) => {
    try {
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang);
      return name && name !== lang ? name : lang;
    } catch { return lang; }
  };
  // The language to show for these tracks: the kept choice when this video
  // has it, nothing when the owner turned subtitles off, else the first.
  const subsStart = (langs) => {
    const saved = localStorage.getItem(SUBS_KEY);
    return saved === 'off' ? '' : (langs.includes(saved) ? saved : langs[0] || '');
  };
  const subsShow = (video, lang) => {
    for (const t of video.textTracks) t.mode = t.language === lang ? 'showing' : 'disabled';
  };
  // One <track> per language on a video that has none yet. `line` (percent
  // from the top) lifts the cues where a player draws its own text over the
  // bottom of the picture.
  function subsAttach(video, id, langs, line) {
    if (video.querySelector('track')) return;
    const start = subsStart(langs);
    for (const lang of langs) {
      const el = h('track', { kind: 'subtitles', srclang: lang, label: langLabel(lang), src: subsUrl(id, lang), default: lang === start ? '' : null });
      if (line) el.addEventListener('load', () => {
        for (const c of el.track.cues || []) { c.snapToLines = false; c.line = line; }
      });
      video.append(el);
    }
    subsShow(video, start);
  }
  function subtitlePicker(video, id, langs) {
    const start = subsStart(langs);
    subsAttach(video, id, langs);
    const show = (lang) => subsShow(video, lang);
    const sel = h('select', { class: 'field v-subs', style: 'flex:none;width:auto;max-width:46vw;padding:6px 8px;font-size:13px', 'aria-label': 'Subtitles', title: 'Subtitles' },
      h('option', { value: '', selected: !start }, 'Subtitles off'),
      langs.map((lang) => h('option', { value: lang, selected: lang === start }, `Subtitles: ${langLabel(lang)}`)));
    sel.addEventListener('change', () => {
      localStorage.setItem(SUBS_KEY, sel.value || 'off');
      show(sel.value);
    });
    video.addEventListener('loadedmetadata', () => show(sel.value), { once: true });
    return sel;
  }

  function viewerNeighbours() {
    const r = route();
    let list = mediaList(r.params);
    // Under "All audiences" next/previous stays inside the item's own section.
    const cur = list.find((it) => it.id === viewer.id);
    if (cur && !r.params.get('aud')) list = list.filter((it) => mediaGroup(it) === mediaGroup(cur));
    const i = list.findIndex((it) => it.id === viewer.id);
    return { list, i, prev: i > 0 ? list[i - 1] : null, next: i >= 0 && i < list.length - 1 ? list[i + 1] : null };
  }
  // Stepping replaces the history entry, so one back press closes the viewer.
  function viewerGo(it) {
    if (!it) return;
    const r = route();
    const q = new URLSearchParams(r.params);
    q.set('open', it.id);
    location.replace(`#/media?${q}`);
  }
  let viewerPushed = false;
  function viewerClose() {
    if (viewerPushed) return history.back();
    const q = new URLSearchParams(route().params);
    q.delete('open');
    location.replace(`#/${route().id}${q.toString() ? '?' + q : ''}`);
  }

  function syncViewer() {
    syncFilm();
    const r = route();
    const id = r.id === 'media' || r.id === 'adshortis' ? r.params.get('open') : null;
    if (!id) {
      if (viewer.el) {
        feedTeardown();
        viewer.el.remove();
        viewer.el = null;
        viewer.id = null;
        document.body.classList.remove('viewer-open');
        viewerPushed = false;
      }
      return;
    }
    // The library list loads on its own; the feed opens once it is here.
    if (r.id === 'adshortis' && !state.ads) return;
    // A video opens the vertical feed; pictures and audio the plain viewer.
    // Every Adshortis clip is a video.
    const listed = r.id === 'media' ? (mediaSource() || []).find((it) => it.id === id) : null;
    const mode = r.id === 'adshortis' || (listed && listed.kind === 'video') ? 'feed' : 'plain';
    const source = FEED_SOURCES[r.id];
    if (viewer.el && viewer.mode === 'feed' && mode === 'feed' && feed.src === source && feed.slides.has(id)) {
      if (feed.active !== id) feedScrollTo(id, 'auto');
      return;
    }
    if (viewer.el && viewer.id === id && viewer.mode === mode) return;
    if (viewer.el && (viewer.mode !== mode || (mode === 'feed' && feed.src !== source))) {
      feedTeardown();
      viewer.el.remove();
      viewer.el = null;
    }
    viewer.mode = mode;
    viewer.id = id;
    viewer.detail = null;
    viewer.variant = null;
    if (mode === 'feed') {
      if (!viewer.el) {
        viewer.el = h('div', { class: 'viewer feed', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Video feed' });
        document.body.append(viewer.el);
        document.body.classList.add('viewer-open');
      }
      buildFeed(id, source);
      return;
    }
    if (!viewer.el) {
      viewer.el = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Media viewer' });
      document.body.append(viewer.el);
      document.body.classList.add('viewer-open');
    }
    drawViewer();
    const seq = ++viewer.seq;
    api(adultParam(`/api/hub/media/${encodeURIComponent(id)}`))
      .then((d) => {
        if (seq !== viewer.seq) return;
        viewer.detail = d.item;
        viewer.variant = pickVariant(d.item.variants || []);
        drawViewer();
      })
      .catch((e) => {
        if (seq !== viewer.seq) return;
        viewer.detail = { error: e.message };
        drawViewer();
      });
  }

  // The web copy is made for browsers and phones; the original is the choice
  // when there is no copy, or when the original plays as it is.
  function pickVariant(vs) {
    const web = vs.find((v) => v.variant === 'web');
    const orig = vs.find((v) => v.variant === 'original');
    return (web && (!orig || orig.playable !== 'yes' || orig.bytes > web.bytes * 1.5) ? web : orig || web || {}).variant || null;
  }

  function drawViewer() {
    const el = viewer.el;
    if (!el) return;
    const fromList = (mediaSource() || []).find((it) => it.id === viewer.id) || null;
    const d = viewer.detail;
    const it = (d && !d.error ? d : null) || fromList || {};
    const nb = viewerNeighbours();
    const title = [it.creator, it.title].filter(Boolean).join(' - ') || it.filename || 'Media';
    const btn = (label, iconName, onclick, attrs) =>
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick, ...(attrs || {}) }, icon(iconName));
    const prevBtn = btn('Previous', 'prev', () => viewerGo(nb.prev), { class: 'icon-btn nav-btn prev', disabled: !nb.prev });
    const nextBtn = btn('Next', 'next', () => viewerGo(nb.next), { class: 'icon-btn nav-btn next', disabled: !nb.next });

    const stage = h('div', { class: 'v-stage' });
    let subsSel = null;
    viewer.zoom = null;
    if (!d) {
      stage.append(h('p', { class: 'muted' }, 'Loading ...'));
    } else if (d.error) {
      stage.append(h('p', { class: 'bad-t' }, d.error));
    } else {
      const cur = (d.variants || []).find((v) => v.variant === viewer.variant);
      const poster = d.poster ? fileUrl(d.id, 'poster') : thumbSrc(d.thumbnail);
      if (!cur) {
        stage.append(h('div', { class: 'v-missing' },
          poster ? h('img', { src: poster, alt: '', 'data-media-bg': '1', onerror: (e) => e.currentTarget.remove() }) : null,
          h('p', null, 'The file is not on this server any more.'),
          h('p', { class: 'muted' }, d.channel === '18plus' || d.channel === 'platform'
            ? 'This app takes the file out of its drop folder when it imports it.'
            : d.kind === 'audio' ? 'Audio is played in the music or audiobook library.' : 'It was moved or deleted after the download.')));
      } else if (cur.kind === 'video') {
        const video = h('video', {
          src: fileUrl(d.id, cur.variant),
          controls: true,
          playsinline: true,
          preload: 'metadata',
          poster: poster || null,
          'data-media-bg': '1',
        });
        video.addEventListener('error', () => {
          if (!video.error) return;
          const other = (d.variants || []).find((v) => v.variant !== cur.variant && v.kind === 'video');
          stage.append(h('p', { class: 'v-err' }, 'This browser cannot play this file.', other ? ' Try the other copy below.' : ' Download it to play it elsewhere.'));
        });
        if (Array.isArray(d.subtitles) && d.subtitles.length) subsSel = subtitlePicker(video, d.id, d.subtitles);
        stage.append(video);
        if (cur.playable === 'no') stage.append(h('p', { class: 'v-err' }, `${cur.format.toUpperCase()} with ${cur.videoCodec || 'this codec'} may not play in a browser.`));
        // Autoplay only with sound off is allowed everywhere; leave it to the user.
      } else if (cur.kind === 'image') {
        stage.append(imageZoom(fileUrl(d.id, cur.variant), title));
      } else if (cur.kind === 'audio') {
        stage.append(h('div', { class: 'v-audio' },
          poster ? h('img', { src: poster, alt: '', 'data-media-bg': '1', onerror: (e) => e.currentTarget.remove() }) : icon('audio'),
          h('audio', { src: fileUrl(d.id, cur.variant), controls: true, preload: 'metadata' })));
      }
    }
    swipe(stage);

    el.replaceChildren(
      h('header', { class: 'v-top' },
        btn('Close', 'close', viewerClose),
        h('div', { class: 'v-title' }, h('strong', null, title),
          h('small', null, nb.i >= 0 ? `${nb.i + 1} of ${nb.list.length}` : '', it.audience === 'adult' ? ' - 18+' : '')),
        viewer.zoom ? h('div', { class: 'v-zoom' },
          btn('Zoom out', 'zoomout', () => viewer.zoom.step(1 / 1.5)),
          btn('Reset zoom', 'fit', () => viewer.zoom.reset()),
          btn('Zoom in', 'zoomin', () => viewer.zoom.step(1.5))) : null,
        subsSel,
        btn('Details', 'info', () => el.classList.toggle('info-open'), { class: 'icon-btn info-btn' })),
      h('div', { class: 'v-body' },
        h('div', { class: 'v-media' }, prevBtn, stage, nextBtn),
        h('aside', { class: 'v-info' }, d && !d.error ? viewerInfo(d) : null)));
  }

  function viewerInfo(d) {
    const cur = (d.variants || []).find((v) => v.variant === viewer.variant);
    const row = (k, ...v) => (v.flat().some((x) => x !== null && x !== undefined && x !== '') ? h('div', { class: 'kv' }, h('dt', null, k), h('dd', null, ...v)) : null);
    const res = cur && cur.width && cur.height ? `${cur.width} x ${cur.height}` : '';
    const profile = d.creatorHref
      ? h('a', { href: d.creatorHref }, 'All clips')
      : d.profileId
      ? h('a', { href: `#/profiles?id=${d.profileId}` }, 'Open profile')
      : d.creator ? h('a', { href: `#/profiles?q=${encodeURIComponent(d.creator)}` }, 'Find profile') : null;
    return [
      h('dl', null,
        row('Creator', d.creator || '', profile ? [' ', profile] : null),
        row('Title', d.title || ''),
        row('Platform', d.site || d.extractor || ''),
        row('Original URL', d.sourceUrl ? h('a', { href: d.sourceUrl, target: '_blank', rel: 'noopener noreferrer', class: 'break' }, d.sourceUrl) : ''),
        row('Saved to', d.place || ''),
        row('Downloaded', d.time ? new Date(d.time).toLocaleString() : ''),
        row('Classification', audienceChip(d.audience), d.reasons && d.reasons.length ? h('div', { class: 'muted small' }, d.reasons.join('; ')) : null),
        cur ? [
          row('File', h('span', { class: 'break' }, cur.name)),
          row('Format', [cur.format.toUpperCase(), cur.videoCodec, cur.audioCodec].filter(Boolean).join(' / ')),
          row('Size', bytes(cur.bytes)),
          row('Resolution', res),
          cur.kind === 'image' ? null : row('Duration', fmtDuration(cur.duration)),
        ] : null),
      (d.variants || []).length > 1
        ? h('div', { class: 'v-variants' }, h('span', { class: 'muted' }, 'Copy:'),
            d.variants.map((v) => h('button', {
              type: 'button',
              class: `btn small ${v.variant === viewer.variant ? '' : 'ghost'}`,
              onclick: () => {
                viewer.variant = v.variant;
                if (viewer.mode === 'feed') feedVariant(d.id, v.variant);
                else drawViewer();
              },
            }, v.variant === 'web' ? `Web copy (${bytes(v.bytes)})` : `Original (${bytes(v.bytes)})`)))
        : null,
      cur ? h('p', null, h('a', { class: 'btn small ghost', href: feedFileUrl(d.id, cur.variant, true) }, 'Download file')) : null,
    ];
  }

  // Zoom and pan for a picture: wheel, double click or double tap, pinch, drag.
  function imageZoom(src, alt) {
    const img = h('img', { src, alt, draggable: 'false', 'data-media-bg': '1' });
    const box = h('div', { class: 'v-zoombox' }, img);
    let scale = 1;
    let x = 0;
    let y = 0;
    const apply = () => {
      if (scale <= 1.001) { scale = 1; x = 0; y = 0; }
      img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      box.classList.toggle('zoomed', scale > 1);
    };
    // Zoom around a point given in box coordinates (the centre when omitted).
    const zoomAt = (factor, cx, cy) => {
      const rect = box.getBoundingClientRect();
      const px = (cx === undefined ? rect.width / 2 : cx) - rect.width / 2;
      const py = (cy === undefined ? rect.height / 2 : cy) - rect.height / 2;
      const next = Math.min(8, Math.max(1, scale * factor));
      const k = next / scale;
      x = px - (px - x) * k;
      y = py - (py - y) * k;
      scale = next;
      apply();
    };
    viewer.zoom = { step: (f) => zoomAt(f), reset: () => { scale = 1; apply(); }, zoomed: () => scale > 1 };
    box.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = box.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    // A double tap is handled in pointerdown; the dblclick the browser then
    // synthesises from the same taps would undo it.
    let lastPointer = 'mouse';
    box.addEventListener('dblclick', (e) => {
      if (lastPointer === 'touch') return;
      const r = box.getBoundingClientRect();
      if (scale > 1) { scale = 1; apply(); } else zoomAt(2.5, e.clientX - r.left, e.clientY - r.top);
    });
    // Pointer events cover mouse, pen and touch: one pointer pans, two pinch.
    const pts = new Map();
    let pinch = null;
    let lastTap = 0;
    box.addEventListener('pointerdown', (e) => {
      lastPointer = e.pointerType;
      box.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale };
      }
      if (e.pointerType === 'touch' && pts.size === 1) {
        const now = Date.now();
        if (now - lastTap < 300) {
          const r = box.getBoundingClientRect();
          if (scale > 1) { scale = 1; apply(); } else zoomAt(2.5, e.clientX - r.left, e.clientY - r.top);
          lastTap = 0;
        } else lastTap = now;
      }
    });
    box.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        const r = box.getBoundingClientRect();
        const target = pinch.scale * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist);
        zoomAt(target / scale, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      } else if (pts.size === 1 && scale > 1) {
        x += dx;
        y += dy;
        apply();
      }
    });
    const up = (e) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
    };
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    return box;
  }

  // --- Video feed ------------------------------------------------------------
  // A video opens full screen in a vertical feed of the videos in the list the
  // Media page shows: swipe, scroll or use the arrow keys to move up and down,
  // and the video in view plays on a loop. Only the active video and its two
  // neighbours carry a src, so a long list never holds dozens of open streams.
  const FEED_MUTE_KEY = 'grabbit.feedMuted';
  const feed = { slides: new Map(), order: [], active: null, observer: null, muted: true, details: new Map(), chrome: null, src: null };
  // Where a feed's clips come from. Each source names its page, its list, the
  // details of one clip and its file URLs; the feed itself is the same.
  const FEED_SOURCES = {
    media: {
      page: 'media',
      list: (id) => {
        const list = viewerNeighbours().list.filter((it) => it.kind === 'video');
        return list.some((it) => it.id === id) ? list : (mediaSource() || []).filter((it) => it.id === id);
      },
      detail: (id) => api(adultParam(`/api/hub/media/${encodeURIComponent(id)}`)).then((d) => d.item),
      fileUrl,
      poster: (it) => thumbSrc(it.thumbnail),
      creatorHref: (it) => (it.profileId ? `#/profiles?id=${it.profileId}` : it.creator ? `#/profiles?q=${encodeURIComponent(it.creator)}` : null),
    },
    adshortis: {
      page: 'adshortis',
      list: () => adsList(route().params),
      // The list already says all there is; no round trip per clip.
      detail: (id) => {
        const it = (state.ads || []).find((x) => x.id === id);
        if (!it) return Promise.reject(new Error('The clip is not in the library any more.'));
        const name = id.slice(id.indexOf('/') + 1);
        return Promise.resolve({
          id,
          creator: it.creator,
          title: it.title,
          audience: 'adult',
          place: 'Adshortis library',
          time: it.mtime,
          poster: it.poster,
          creatorHref: it.creator ? `#/adshortis?creator=${encodeURIComponent(it.creator)}` : null,
          variants: [{ variant: 'web', kind: 'video', name, format: (/\.([a-z0-9]+)$/i.exec(name) || [, 'mp4'])[1], bytes: it.bytes, playable: 'yes' }],
        });
      },
      fileUrl: adsFileUrl,
      poster: (it) => (it.poster ? adsFileUrl(it.id, 'poster') : null),
      creatorHref: (it) => (it.creator ? `#/adshortis?creator=${encodeURIComponent(it.creator)}` : null),
    },
  };
  // A feed holds at most this many clips around the one opened, so a library
  // of thousands does not become thousands of video elements.
  const FEED_WINDOW = 150;
  const feedFileUrl = (id, v, download) => (feed.src ? feed.src.fileUrl : fileUrl)(id, v, download);
  try { feed.muted = localStorage.getItem(FEED_MUTE_KEY) !== '0'; } catch { /* storage blocked: start muted */ }

  function buildFeed(id, source) {
    feedTeardown();
    feed.src = source || FEED_SOURCES.media;
    let list = feed.src.list(id);
    const at = list.findIndex((it) => it.id === id);
    if (at >= 0 && list.length > FEED_WINDOW * 2 + 1) list = list.slice(Math.max(0, at - FEED_WINDOW), at + FEED_WINDOW + 1);
    const scroller = h('div', { class: 'f-scroll' });
    // One wheel gesture moves one video. A trackpad sends a burst of events,
    // so the rest of the burst is swallowed until it pauses.
    let wheelUntil = 0;
    scroller.addEventListener('wheel', (e) => {
      if (e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      const now = Date.now();
      const quiet = now > wheelUntil;
      wheelUntil = now + 350;
      if (quiet && Math.abs(e.deltaY) >= 4) feedStep(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    for (const it of list) {
      const slide = feedSlide(it);
      feed.slides.set(it.id, slide);
      feed.order.push(it.id);
      scroller.append(slide.el);
    }
    const btn = (label, iconName, onclick, cls) =>
      h('button', { class: `icon-btn ${cls || ''}`, type: 'button', 'aria-label': label, title: label, onclick }, icon(iconName));
    const counter = h('small', { class: 'f-count' });
    const muteBtn = btn('Sound', 'muted', () => feedSetMuted(!feed.muted, true), 'f-mute');
    // Subtitles: shown only for a clip that has subtitle files; each press
    // steps to the next language, then off.
    const subsBtn = h('button', {
      class: 'icon-btn', type: 'button', hidden: true, style: 'font-weight:700;font-size:13px',
      onclick: () => {
        const s = feed.slides.get(feed.active);
        const langs = (s && s.subs) || [];
        if (!langs.length) return;
        const next = ['', ...langs][(['', ...langs].indexOf(subsStart(langs)) + 1) % (langs.length + 1)];
        localStorage.setItem(SUBS_KEY, next || 'off');
        feedSubsSync();
        toast(next ? `Subtitles: ${langLabel(next)}` : 'Subtitles off');
      },
    }, 'CC');
    const info = h('aside', { class: 'v-info f-info' });
    feed.chrome = { counter, muteBtn, subsBtn, info };
    viewer.el.classList.remove('info-open');
    viewer.el.replaceChildren(
      scroller,
      h('header', { class: 'f-top' },
        btn('Close', 'close', viewerClose),
        counter,
        h('span', { class: 'f-spacer' }),
        subsBtn,
        muteBtn,
        btn('Details', 'info', () => viewer.el.classList.toggle('info-open'))),
      h('div', { class: 'f-nav' },
        btn('Previous video', 'up', () => feedStep(-1)),
        btn('Next video', 'down', () => feedStep(1))),
      info);
    feedSetMuted(feed.muted, false);
    feedScrollTo(id, 'auto');
    feedActivate(id);
    feed.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting && e.intersectionRatio >= 0.6) feedActivate(e.target.dataset.id);
      }
    }, { root: scroller, threshold: [0.6] });
    for (const s of feed.slides.values()) feed.observer.observe(s.el);
  }

  function feedSlide(it) {
    const video = h('video', { playsinline: true, loop: true, preload: 'none', 'data-media-bg': '1' });
    video.muted = feed.muted;
    // The poster is set when the slide loads: a poster attribute fetches at
    // once, and a long feed would pull every picture up front.
    const poster = feed.src.poster(it);
    const bar = h('i');
    const progress = h('div', { class: 'f-progress', role: 'slider', 'aria-label': 'Seek' }, h('div', { class: 'f-track' }, bar));
    const note = h('p', { class: 'f-note', hidden: true });
    const profile = feed.src.creatorHref(it);
    const el = h('section', { class: 'f-slide paused', 'data-id': it.id },
      video,
      h('span', { class: 'f-paused', 'aria-hidden': 'true' }, icon('play')),
      note,
      h('div', { class: 'f-meta' },
        it.creator ? (profile ? h('a', { class: 'f-creator', href: profile }, it.creator) : h('strong', { class: 'f-creator' }, it.creator)) : null,
        it.audience === 'adult' ? h('span', { class: 'chip adult' }, '18+') : null,
        it.title ? h('p', { class: 'f-title' }, it.title) : null),
      progress);
    const slide = { id: it.id, el, video, note, progress, poster, variant: null, loaded: false };

    video.addEventListener('click', () => {
      if (video.paused) feedPlay(it.id);
      else video.pause();
    });
    video.addEventListener('play', () => el.classList.remove('paused'));
    video.addEventListener('pause', () => el.classList.add('paused'));
    video.addEventListener('timeupdate', () => {
      bar.style.width = video.duration ? `${(video.currentTime / video.duration) * 100}%` : '0';
    });
    video.addEventListener('error', () => {
      if (!video.error || !video.getAttribute('src')) return;
      const d = feed.details.get(it.id);
      const other = d && (d.variants || []).some((v) => v.variant !== slide.variant && v.kind === 'video');
      feedNote(slide, `This browser cannot play this file.${other ? ' Try the other copy under Details.' : ''}`);
    });
    // Tap or drag along the bar to seek.
    const seek = (e) => {
      const r = progress.getBoundingClientRect();
      if (video.duration && r.width) video.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * video.duration;
    };
    progress.addEventListener('pointerdown', (e) => {
      progress.setPointerCapture(e.pointerId);
      progress.classList.add('seeking');
      seek(e);
    });
    progress.addEventListener('pointermove', (e) => { if (progress.hasPointerCapture(e.pointerId)) seek(e); });
    const release = () => progress.classList.remove('seeking');
    progress.addEventListener('pointerup', release);
    progress.addEventListener('pointercancel', release);
    return slide;
  }

  function feedNote(slide, text) {
    slide.note.textContent = text;
    slide.note.hidden = !text;
  }

  function feedActivate(id) {
    if (feed.active === id || !feed.slides.has(id)) return;
    feed.active = id;
    viewer.id = id;
    const i = feed.order.indexOf(id);
    feed.order.forEach((oid, j) => {
      const s = feed.slides.get(oid);
      if (oid !== id) s.video.pause();
      if (Math.abs(j - i) <= 1) feedLoad(oid);
      else feedUnload(oid);
    });
    const s = feed.slides.get(id);
    s.video.preload = 'auto';
    if (s.video.readyState > 0) s.video.currentTime = 0;
    feedPlay(id);
    feed.chrome.counter.textContent = `${i + 1} of ${feed.order.length}`;
    feedInfo();
    feedSubsSync();
    // Stepping replaces the history entry, so one back press closes the feed.
    const q = new URLSearchParams(route().params);
    q.set('open', id);
    location.replace(`#/${feed.src.page}?${q}`);
  }

  // The subtitle button and the active clip's tracks follow the kept choice.
  function feedSubsSync() {
    const s = feed.slides.get(feed.active);
    const b = feed.chrome && feed.chrome.subsBtn;
    if (!b) return;
    const langs = (s && s.subs) || [];
    b.hidden = !langs.length;
    if (!langs.length) return;
    const lang = subsStart(langs);
    subsShow(s.video, lang);
    const label = lang ? `Subtitles: ${langLabel(lang)}` : 'Subtitles off';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(!!lang));
    b.style.opacity = lang ? '1' : '.5';
  }

  function feedLoad(id) {
    const s = feed.slides.get(id);
    if (!s || s.loaded) return;
    s.loaded = true;
    if (s.poster && !s.video.poster) s.video.poster = s.poster;
    const apply = (d) => {
      if (!s.loaded) return;
      const vs = (d && d.variants) || [];
      s.variant = s.variant || pickVariant(vs);
      const cur = vs.find((v) => v.variant === s.variant);
      if (!cur) {
        s.el.classList.add('missing');
        feedNote(s, d && d.error ? d.error : 'The file is not on this server any more.');
      } else {
        if (d.poster) s.video.poster = feed.src.fileUrl(id, 'poster');
        if (cur.playable === 'no') feedNote(s, `${cur.format.toUpperCase()} with ${cur.videoCodec || 'this codec'} may not play in a browser.`);
        s.video.preload = id === feed.active ? 'auto' : 'metadata';
        s.video.src = feed.src.fileUrl(id, cur.variant);
        s.subs = Array.isArray(d.subtitles) ? d.subtitles : [];
        if (s.subs.length) subsAttach(s.video, id, s.subs, 76);
        if (id === feed.active) feedPlay(id);
      }
      if (id === feed.active) { feedInfo(); feedSubsSync(); }
    };
    const known = feed.details.get(id);
    if (known) return apply(known);
    feed.src.detail(id)
      .then((d) => { feed.details.set(id, d); apply(d); })
      .catch((e) => apply({ error: e.message }));
  }

  // Drop the stream of a slide far from view; its details stay cached.
  function feedUnload(id) {
    const s = feed.slides.get(id);
    if (!s || !s.loaded) return;
    s.loaded = false;
    s.video.pause();
    if (s.video.getAttribute('src')) {
      s.video.removeAttribute('src');
      s.video.load();
    }
  }

  // Sound on is remembered, but a browser may refuse to start a video with
  // sound before the page has had a tap; then it plays muted for now.
  function feedPlay(id) {
    const s = feed.slides.get(id);
    if (!s || !s.video.getAttribute('src')) return;
    s.video.muted = feed.muted;
    s.video.play().catch((e) => {
      if (e && e.name === 'NotAllowedError' && !s.video.muted && feed.active === id) {
        feedSetMuted(true, false);
        s.video.play().catch(() => {});
      }
    });
  }

  function feedSetMuted(muted, remember) {
    feed.muted = muted;
    for (const s of feed.slides.values()) s.video.muted = muted;
    if (feed.chrome) {
      const b = feed.chrome.muteBtn;
      b.replaceChildren(icon(muted ? 'muted' : 'sound'));
      b.setAttribute('aria-label', muted ? 'Turn sound on' : 'Turn sound off');
      b.title = b.getAttribute('aria-label');
    }
    if (remember) {
      try { localStorage.setItem(FEED_MUTE_KEY, muted ? '1' : '0'); } catch { /* storage blocked */ }
    }
    // Turning sound on is a tap, so a video paused by the browser can start now.
    if (!muted && feed.active) {
      const s = feed.slides.get(feed.active);
      if (s && s.video.paused) feedPlay(feed.active);
    }
  }

  function feedInfo() {
    if (!feed.chrome) return;
    const d = feed.details.get(feed.active);
    const s = feed.slides.get(feed.active);
    viewer.detail = d || null;
    viewer.variant = s ? s.variant : null;
    feed.chrome.info.replaceChildren(...(d && !d.error ? viewerInfo(d).flat().filter(Boolean) : [h('p', { class: 'muted' }, 'Loading ...')]));
  }

  // The copy buttons under Details switch the stream and keep the position.
  function feedVariant(id, variant) {
    const s = feed.slides.get(id);
    if (!s) return;
    const t = s.video.currentTime;
    s.variant = variant;
    feedNote(s, '');
    s.video.src = feed.src.fileUrl(id, variant);
    s.video.addEventListener('loadedmetadata', () => { s.video.currentTime = t; }, { once: true });
    if (id === feed.active) feedPlay(id);
    feedInfo();
  }

  function feedScrollTo(id, behavior) {
    const s = feed.slides.get(id);
    if (s) s.el.scrollIntoView({ behavior: behavior || 'smooth', block: 'start' });
  }

  function feedStep(delta) {
    const i = feed.order.indexOf(feed.active);
    const next = feed.order[i + delta];
    if (next) feedScrollTo(next);
  }

  function feedKey(e) {
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowRight' || k === 'PageDown' || k === 'j') { e.preventDefault(); feedStep(1); }
    else if (k === 'ArrowUp' || k === 'ArrowLeft' || k === 'PageUp' || k === 'k') { e.preventDefault(); feedStep(-1); }
    else if (k === ' ') {
      e.preventDefault();
      const s = feed.slides.get(feed.active);
      if (s) { if (s.video.paused) feedPlay(s.id); else s.video.pause(); }
    } else if (k === 'm') feedSetMuted(!feed.muted, true);
  }

  // A detached video can keep playing its sound, so every stream is stopped
  // before the feed leaves the page.
  function feedTeardown() {
    if (feed.observer) feed.observer.disconnect();
    feed.observer = null;
    for (const id of feed.order) feedUnload(id);
    feed.slides.clear();
    feed.details.clear();
    feed.order = [];
    feed.active = null;
    feed.chrome = null;
    feed.src = null;
  }

  // A horizontal swipe on the stage steps to the next or previous item, unless
  // a picture is zoomed in (then the finger pans) or the touch starts on the
  // video's own control bar.
  function swipe(stage) {
    let start = null;
    stage.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || (viewer.zoom && viewer.zoom.zoomed())) { start = null; return; }
      const t = e.touches[0];
      const v = stage.querySelector('video');
      if (v) {
        const r = v.getBoundingClientRect();
        if (t.clientY > r.bottom - 70) { start = null; return; }
      }
      start = { x: t.clientX, y: t.clientY, at: Date.now() };
    }, { passive: true });
    stage.addEventListener('touchend', (e) => {
      if (!start || e.changedTouches.length !== 1) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      const quick = Date.now() - start.at < 600;
      start = null;
      if (!quick || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const nb = viewerNeighbours();
      viewerGo(dx < 0 ? nb.next : nb.prev);
    }, { passive: true });
  }

  document.addEventListener('keydown', (e) => {
    if (!viewer.el || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag)) return;
    if (e.key === 'Escape') { e.preventDefault(); viewerClose(); return; }
    if (viewer.mode === 'feed') { feedKey(e); return; }
    // On a focused video the arrows seek; elsewhere they step through the list.
    if (tag === 'VIDEO' || tag === 'AUDIO') return;
    const nb = viewerNeighbours();
    if (e.key === 'ArrowRight') { e.preventDefault(); viewerGo(nb.next); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); viewerGo(nb.prev); }
    else if (viewer.zoom && (e.key === '+' || e.key === '=')) viewer.zoom.step(1.5);
    else if (viewer.zoom && e.key === '-') viewer.zoom.step(1 / 1.5);
    else if (viewer.zoom && e.key === '0') viewer.zoom.reset();
  });
  // A click on a tile pushes the viewer's history entry; close then goes back.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a.tile');
    if (a && !e.defaultPrevented && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey) viewerPushed = true;
  });

  // --- Profiles ------------------------------------------------------------
  // Creator rendering lives in public/hub/shared/creators.js (3.1 P1): pure
  // DOM builders + the Hub Profiles view-model adapter. Behaviour, data and
  // audience separation stay exactly as before the extraction.
  const CR = window.GrabbitShared.creators;
  const PL = window.GrabbitShared.profileLinks;
  const jsonPost = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  // 'general', 'adult' or 'unknown' (not classified by hand yet).
  const audienceChip = (a) => CR.audienceBadge(a);
  const webHref = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
  function skippedNote(r) {
    if (!r.skipped || !r.skipped.length) return '';
    const why = [...new Set(r.skipped.map((x) => x.reason))].join('; ');
    return ` ${r.skipped.length} skipped (${why}).`;
  }
  const accountLabel = CR.accountLabel;
  const accountKey = CR.accountKey;

  function viewProfiles(params) {
    if (params.get('id')) return viewProfile(params.get('id'));
    // Search first (3.1 P4): the filter, audience, sort and the Create
    // button lead; creating is behind its button, the explanation follows
    // the list. Selection, merge and classify behaviour are unchanged.
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const input = h('input', { class: 'field', type: 'search', placeholder: 'Filter by name, alias or handle', 'aria-label': 'Filter profiles', value: params.get('q') || '' });
    const aud = h('select', { class: 'field', 'aria-label': 'Audience' },
      h('option', { value: '' }, 'All audiences'), h('option', { value: 'general' }, 'General'), h('option', { value: 'adult' }, '18+'));
    const sort = h('select', { class: 'field', 'aria-label': 'Sort profiles' },
      h('option', { value: 'downloaded' }, 'Most downloaded'), h('option', { value: 'name' }, 'Name A-Z'), h('option', { value: 'latest' }, 'Latest first'));
    const createBox = h('div', { class: 'toolbar', hidden: true }, newProfileForm());
    const createBtn = h('button', { class: 'btn small ghost', type: 'button', 'aria-expanded': 'false', onclick: () => {
      createBox.hidden = !createBox.hidden;
      createBtn.setAttribute('aria-expanded', String(!createBox.hidden));
      if (!createBox.hidden) createBox.querySelector('input').focus();
    } }, 'New profile');
    const picked = new Map(); // id -> profile
    const mergeBar = h('div', { class: 'mergebar', hidden: true });
    let timer;
    let last = null; // last profiles answer, re-sorted without a refetch

    function paintMergeBar() {
      const list = [...picked.values()];
      mergeBar.hidden = list.length < 2;
      if (list.length < 2) return mergeBar.replaceChildren();
      const mixed = new Set(list.map((p) => p.audience)).size > 1;
      const target = h('select', { class: 'field' }, list.map((p) => h('option', { value: p.id }, `${p.name} (#${p.id})`)));
      const go = h('button', { class: 'btn small', type: 'button', disabled: mixed, onclick: async () => {
        const t = Number(target.value);
        const sources = list.map((p) => p.id).filter((id) => id !== t);
        if (!confirm(`Merge ${sources.length} profile(s) into "${picked.get(t).name}"? Their aliases and accounts move; nothing on disk changes. A merge can be undone with split.`)) return;
        go.disabled = true;
        try {
          await jsonPost('/api/hub/profiles/merge', { target: t, sources });
          toast('Merged');
          picked.clear();
          location.hash = `#/profiles?id=${t}`;
        } catch (e) { toast(e.message); go.disabled = false; }
      } }, 'Merge');
      mergeBar.replaceChildren(...CR.mergeBarParts({
        count: list.length, mixed, targetSelect: target, mergeButton: go,
        onClear: () => { picked.clear(); paint(); },
      }).filter(Boolean));
    }

    function paint() {
      if (!last) return;
      const d = last;
      const items = d.items.slice();
      if (sort.value === 'name') items.sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id - b.id);
      else if (sort.value === 'latest') items.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0) || a.id - b.id);
      else items.sort((a, b) => (b.files || 0) - (a.files || 0) || a.id - b.id);
      box.replaceChildren(
        h('p', { class: 'empty' }, `${num(d.total)} profiles${d.total > d.items.length ? `, showing the top ${d.items.length}` : ''}. ${num(d.counts.general)} general, ${num(d.counts.adult)} 18+, ${num(d.counts.linked)} with linked accounts.`),
        items.length
          ? h('div', { class: 'scroll-x' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Profile'), h('th', null, 'Accounts'), h('th', { class: 'num', title: 'Downloads remembered by the registry, including files deleted since' }, 'Downloaded'), h('th', null, 'Latest'))),
            h('tbody', null, items.map((p) => CR.creatorRow(CR.fromHubProfile(p), {
              num, ago,
              checkbox: h('input', { type: 'checkbox', 'aria-label': `Select ${p.name}`, checked: picked.has(p.id), onchange: (e) => { if (e.target.checked) picked.set(p.id, p); else picked.delete(p.id); paintMergeBar(); } }),
            })))))
          : h('p', { class: 'empty' }, input.value.trim() || aud.value ? 'No profile matches. Clear the filter to see every profile.' : 'No profiles yet. Create one with New profile, or download something and its creator appears here.'));
      paintMergeBar();
    }

    const fill = async () => {
      try {
        last = await api(`/api/hub/profiles?limit=300&audience=${aud.value}&q=${encodeURIComponent(input.value)}`);
        paint();
      } catch (e) {
        // Unavailable is said plainly, never as an empty/zero list.
        last = null;
        box.replaceChildren(h('p', { class: 'empty' }, `Profiles unavailable: ${e.message}`));
      }
    };

    // --- Merge suggestions (3.1 P6) ---------------------------------------
    // Possible duplicates from GET /api/hub/profiles/merge-suggestions,
    // fetched lazily the first time the section is opened (the endpoint
    // takes a moment with thousands of profiles; no polling, and nothing
    // is added to the dashboard or nav counters). Suggestions are advice
    // only: every merge goes through the existing manual merge endpoint
    // after an explicit confirm naming both profiles, and "Not the same
    // person" dismisses the pair for 90 days. General and 18+ profiles are
    // never suggested together (enforced server-side); each card is
    // labelled with its pair audience anyway, and the General tab only
    // ever asks the server for general pairs.
    const SUGGESTION_TABS = [['', 'All'], ['general', 'General'], ['adult', '18+'], ['unknown', 'Unclassified']];
    const sug = {
      open: false, loaded: false, loading: false, error: null,
      tab: '', limit: 50, total: 0, ttlDays: 90, items: [],
      busyId: null, busyAction: '', busyLabel: '', notice: '',
      cardErrors: new Map(), swapped: new Set(),
    };
    const sugBody = h('div', { hidden: true });
    const sugToggle = h('button', {
      class: 'btn small ghost', type: 'button', 'aria-expanded': 'false',
      onclick: () => {
        sug.open = !sug.open;
        sugToggle.setAttribute('aria-expanded', String(sug.open));
        sugBody.hidden = !sug.open;
        // Lazy: the count and the cards are fetched on first open only.
        if (sug.open && !sug.loaded && !sug.loading) loadSuggestions();
        else if (sug.open) paintSuggestions();
      },
    }, 'Possible duplicates (merge suggestions)');
    const sugSection = h('section', { class: 'card sug-section', 'aria-label': 'Merge suggestions' },
      h('div', { class: 'toolbar sug-head' }, sugToggle,
        h('span', { class: 'muted small' }, 'Profiles that might be the same creator. Nothing merges automatically.')),
      sugBody);

    async function loadSuggestions() {
      sug.loading = true;
      sug.error = null;
      paintSuggestions();
      try {
        const d = await api(`/api/hub/profiles/merge-suggestions${CR.mergeSuggestionsQuery(sug.tab, sug.limit)}`);
        sug.items = (d.items || []).map((it) => CR.mergeSuggestionView(it)).filter(Boolean);
        sug.total = Number(d.total) || 0;
        sug.ttlDays = Number(d.ttlDays) || 90;
        sug.skippedBuckets = Number(d.skippedBuckets) || 0;
        sug.bucketMax = Number(d.bucketMax) || 500;
        sug.loaded = true;
        sug.cardErrors.clear();
      } catch (e) {
        // Unavailable is said plainly, never as "no suggestions".
        sug.error = e.message;
        sug.loaded = false;
      } finally {
        sug.loading = false;
        paintSuggestions();
      }
    }

    function suggestionCard(view) {
      const plan = CR.mergeSuggestionPlan(view, sug.swapped.has(view.id));
      return CR.mergeSuggestionCard([plan.target, plan.source], {
        num,
        score: view.score,
        audience: view.audience,
        reasons: view.reasons,
        ttlDays: sug.ttlDays,
        busy: sug.busyId === view.id,
        busyAction: sug.busyAction,
        busyLabel: sug.busyLabel,
        error: sug.cardErrors.get(view.id) || null,
        focusId: view.id,
        onSwap: () => {
          if (sug.swapped.has(view.id)) sug.swapped.delete(view.id);
          else sug.swapped.add(view.id);
          paintSuggestions(`${view.id}:swap`);
        },
        onAccept: () => acceptSuggestion(view, plan),
        onDismiss: () => dismissSuggestion(view),
        onRefresh: loadSuggestions,
      });
    }

    // The one and only suggestion merge path: an explicit confirm naming
    // both profiles and the outcome, then the existing manual merge
    // endpoint. Cancelling the confirm sends nothing; there is no bulk or
    // automatic merge anywhere in this section.
    async function acceptSuggestion(view, plan) {
      if (sug.busyId) return;
      if (!confirm(CR.mergeConfirmText(plan))) return;
      sug.busyId = view.id;
      sug.busyAction = 'merge';
      sug.busyLabel = 'Merging…';
      sug.cardErrors.delete(view.id);
      paintSuggestions();
      try {
        await jsonPost('/api/hub/profiles/merge', { target: plan.target.id, sources: [plan.source.id] });
        // The card goes at once, together with any other card naming the
        // merged-away profile; then suggestions and the profiles list are
        // refreshed so totals and cards are exact again.
        sug.items = sug.items.filter((it) => it.profiles.every((x) => x.id !== plan.source.id));
        sug.swapped.delete(view.id);
        sug.notice = `Merged "${plan.source.name}" into "${plan.target.name}". `
          + `The result keeps the name "${plan.resultName}" and stays ${plan.resultAudienceLabel}.`;
        toast('Merged');
        fill();
        loadSuggestions();
      } catch (e) {
        // A stale card (merged or deleted elsewhere) or a refusal: the card
        // stays, with the server's message and a refresh path on the card.
        sug.cardErrors.set(view.id,
          `Merge failed: ${e.message} This suggestion may be out of date — refresh to check.`);
      } finally {
        sug.busyId = null;
        sug.busyAction = '';
        sug.busyLabel = '';
        paintSuggestions(sug.cardErrors.has(view.id) ? `${view.id}:merge` : null);
      }
    }

    async function dismissSuggestion(view) {
      if (sug.busyId) return;
      sug.busyId = view.id;
      sug.busyAction = 'dismiss';
      sug.busyLabel = 'Dismissing…';
      sug.cardErrors.delete(view.id);
      paintSuggestions();
      try {
        const d = await jsonPost('/api/hub/profiles/merge-suggestions/dismiss',
          { a: view.profiles[0].id, b: view.profiles[1].id });
        sug.items = sug.items.filter((it) => it.id !== view.id);
        sug.total = Math.max(sug.items.length, sug.total - 1);
        sug.swapped.delete(view.id);
        const until = d.dismissal && d.dismissal.expiresAt
          ? new Date(d.dismissal.expiresAt).toLocaleDateString() : null;
        sug.notice = `"${view.profiles[0].name}" and "${view.profiles[1].name}" `
          + `will not be suggested as a merge again for ${sug.ttlDays} days`
          + `${until ? ` (until ${until})` : ''}.`;
      } catch (e) {
        sug.cardErrors.set(view.id,
          `Dismiss failed: ${e.message} This suggestion may be out of date — refresh to check.`);
      } finally {
        sug.busyId = null;
        sug.busyAction = '';
        sug.busyLabel = '';
        paintSuggestions(sug.cardErrors.has(view.id) ? `${view.id}:dismiss` : null);
      }
    }

    function paintSuggestions(focusKey) {
      if (!sug.open) return;
      const tabs = h('div', { class: 'pf-tabs sug-tabs', role: 'tablist', 'aria-label': 'Suggestion audience' },
        SUGGESTION_TABS.map(([value, label]) => h('button', {
          class: `pf-tab${sug.tab === value ? ' on' : ''}`,
          type: 'button', role: 'tab', 'aria-selected': String(sug.tab === value),
          disabled: sug.loading || !!sug.busyId,
          onclick: () => {
            if (sug.tab === value) return;
            sug.tab = value;
            sug.limit = 50;
            sug.notice = '';
            loadSuggestions();
          },
        }, label)));
      const parts = [tabs];
      if (sug.notice) parts.push(h('p', { class: 'note sug-notice', role: 'status' }, sug.notice));
      if (sug.loading) {
        parts.push(h('p', { class: 'empty', role: 'status' },
          'Looking for possible duplicates… with many profiles this can take a few seconds.'));
      } else if (sug.error) {
        parts.push(
          h('p', { class: 'empty', role: 'alert' }, `Merge suggestions unavailable: ${sug.error}`),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small ghost', type: 'button', onclick: loadSuggestions }, 'Try again')));
      } else if (sug.loaded) {
        const tabLabel = SUGGESTION_TABS.find(([v]) => v === sug.tab)[1];
        parts.push(h('p', { class: 'empty', role: 'status' },
          sug.total
            ? `Showing ${num(sug.items.length)} of ${num(sug.total)} `
              + `suggestion${sug.total === 1 ? '' : 's'}`
              + `${sug.tab ? ` (${tabLabel})` : ' (all audiences, each card labelled)'}, best matches first. `
              + 'The score is how strongly the names and accounts match — check both profiles before merging.'
            : sug.tab === 'general'
              ? 'No general-audience merge suggestions. General profiles whose names or accounts look alike will appear here.'
              : sug.tab === 'adult'
                ? 'No 18+ merge suggestions. 18+ profiles whose names or accounts look alike will appear here.'
                : sug.tab === 'unknown'
                  ? 'No merge suggestions involving unclassified profiles.'
                  : 'No possible duplicates found. Profiles whose names or accounts look alike will appear here.'));
        if (sug.skippedBuckets > 0) {
          parts.push(h('p', { class: 'note sug-skipped', role: 'note' },
            `This list may be incomplete: ${num(sug.skippedBuckets)} very common name or account `
            + `part${sug.skippedBuckets === 1 ? ' is' : 's are'} shared by more than ${num(sug.bucketMax)} profiles `
            + `and ${sug.skippedBuckets === 1 ? 'was' : 'were'} not compared pair by pair. Search the profile list by name to check those by hand.`));
        }
        parts.push(...sug.items.map(suggestionCard));
        if (sug.items.length < sug.total) {
          parts.push(sug.limit < 200
            ? h('div', { class: 'toolbar' },
              h('button', {
                class: 'btn small ghost', type: 'button',
                onclick: () => { sug.limit = Math.min(200, sug.limit + 50); loadSuggestions(); },
              }, `Show more (${num(sug.total - sug.items.length)} more)`))
            : h('p', { class: 'muted small' },
              `Only the first ${num(sug.items.length)} are shown; merge or dismiss some, then refresh.`));
        }
        parts.push(h('div', { class: 'toolbar sug-foot' },
          h('button', {
            class: 'btn small ghost', type: 'button', disabled: !!sug.busyId,
            onclick: loadSuggestions,
          }, 'Refresh suggestions')));
      }
      sugBody.replaceChildren(...parts);
      if (focusKey) {
        const btn = sugBody.querySelector(`[data-focus-key="${focusKey}"]`);
        if (btn) btn.focus();
      }
    }

    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(fill, 250); });
    aud.addEventListener('change', fill);
    sort.addEventListener('change', paint);
    fill();
    return [
      h('h1', null, 'Profiles'),
      h('div', { class: 'creator-toolbar' }, input, aud, sort, createBtn),
      createBox,
      mergeBar,
      sugSection,
      box,
      h('p', { class: 'note' }, 'One profile per creator: linked platform accounts plus the creator names found in downloaded files. Every creator name in a file name belongs to exactly one profile. Merge and split only move names and accounts between profiles; no file is renamed or moved. General and 18+ profiles are kept apart.'),
    ];
  }

  function newProfileForm() {
    const name = h('input', { class: 'field', placeholder: 'New profile name', maxlength: 100 });
    // No default audience: choosing one is a permission decision.
    const aud = h('select', { class: 'field', 'aria-label': 'Audience' },
      h('option', { value: '' }, 'Audience ...'), h('option', { value: 'general' }, 'General'), h('option', { value: 'adult' }, '18+'));
    return h('form', { class: 'inline', onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim() || !aud.value) return toast('Give the profile a name and choose its audience');
      try {
        const d = await jsonPost('/api/hub/profiles', { name: name.value, audience: aud.value });
        location.hash = `#/profiles?id=${d.profile.id}`;
      } catch (err) { toast(err.message); }
    } }, name, aud, h('button', { class: 'btn small ghost', type: 'submit' }, 'Create'));
  }

  function viewProfile(id) {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    (async () => {
      try {
        const [d] = await Promise.all([
          api(`/api/hub/profiles/${encodeURIComponent(id)}`),
          loadProfileMedia(Number(id)),
        ]);
        box.replaceChildren(...profileDetail(d.profile, d.platforms));
      } catch (e) {
        box.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    })();
    return [h('p', null, h('a', { class: 'back', href: '#/profiles' }, '← All profiles')), box];
  }


  // 3.1.2 Accounts-tab verified links for a hub profile: current links,
  // exact-match suggestions from the other apps' directories, and search.
  // Audience-scoped by construction: an 18+ profile only ever searches
  // Adshortis, a general/unclassified one only TikShortis and Social.
  function hubLinkPanel(p) {
    const box = h('div', { class: 'u-link-wrap' }, h('p', { class: 'muted small' }, 'Loading verified links ...'));
    let links = p.links || [];
    let suggestions = [];
    const adult = p.status === 'adult';
    const exact = (v) => String(v || '').toLowerCase().replace(/^@+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
    const wanted = new Set([p.name, ...p.aliases.map((a) => a.name), ...p.accounts.map((a) => a.handle)].map(exact).filter(Boolean));
    async function candidates(term) {
      const out = [];
      const jobs = [];
      if (!adult) {
        jobs.push(api('/api/tik/shorts/creators').then((d) => {
          for (const c of d.creators || []) {
            const handle = String(c.name || '').toLowerCase().replace(/[^a-z0-9._]/g, '');
            if (!handle) continue;
            out.push({ app: 'tikshortis', kind: 'person', refId: handle, handle, name: c.name, audience: 'general',
              label: `TikShortis person @${handle}`, detail: `${num(c.clip_count || 0)} clips in TikShortis` });
          }
        }).catch(() => {}));
        jobs.push(api(`/api/egram/api/creators?q=${encodeURIComponent(term)}`).then((d) => {
          for (const c of d.items || []) {
            if (!c.handle) continue;
            out.push({ app: 'social', kind: 'creator', refId: c.handle, handle: c.handle, name: c.display_name || c.handle, audience: 'general',
              label: `Social & Photos @${c.handle}`, detail: `${num(c.post_count || 0)} posts in Social & Photos` });
          }
        }).catch(() => {}));
      } else if (adsNative && adsNative.linkCandidates) {
        // Isolation S5: hub.js names no Adshortis API; the module fetches
        // its own directory and returns plain candidate records.
        jobs.push(adsNative.linkCandidates().then((list) => out.push(...list)).catch(() => {}));
      }
      await Promise.all(jobs);
      const linkedRefs = new Set(links.map((l) => `${l.app}:${l.kind}:${String(l.refId).toLowerCase()}`));
      const fresh = out.filter((c) => !linkedRefs.has(`${c.app}:${c.kind}:${String(c.refId).toLowerCase()}`));
      // Mark candidates already linked to a different hub profile, so the
      // row offers move/open instead of a Link button that 409s.
      try {
        const d = await PL.linkApi('/api/hub/profile-links/lookup', {
          refs: fresh.slice(0, 50).map((c) => ({ app: c.app, kind: c.kind, refId: c.refId, audience: c.audience })),
        });
        (d.owners || []).forEach((o, i) => {
          if (o && o.profileId && o.profileId !== p.id && fresh[i]) {
            fresh[i].owner = { linkId: o.linkId, profileId: o.profileId, name: o.profileName || `#${o.profileId}` };
          }
        });
      } catch { /* marking is best-effort; the server still guards the write */ }
      return fresh;
    }
    const similarProfile = (name) => {
      const a = exact(p.name); const b = exact(name);
      return a && b && a !== b && (a.startsWith(b) || b.startsWith(a)
        || a.slice(0, 6) === b.slice(0, 6));
    };
    const asCandidate = (c) => ({
      label: c.label, detail: c.detail,
      linkedTo: c.owner ? { profileId: c.owner.profileId, name: c.owner.name, href: `#/profiles?id=${c.owner.profileId}` } : null,
      mergeHint: c.owner && similarProfile(c.owner.name)
        ? 'These hub profiles look like duplicates — merging them (Profiles → merge suggestions) may be better than moving the link.'
        : null,
      onMove: c.owner ? async () => {
        await PL.linkApi(`/api/hub/profile-links/${c.owner.linkId}/move`, { toProfileId: p.id, confirm: true });
        render(false);
      } : null,
      onLink: async () => {
        await PL.linkApi(`/api/hub/profiles/${p.id}/links`, { app: c.app, kind: c.kind, refId: c.refId, handle: c.handle, name: c.name, audience: c.audience, confirm: true });
        render(false);
      },
    });
    const paint = () => box.replaceChildren(CR.profileLinkPanel({
      links,
      suggestions: suggestions.map(asCandidate),
      emptyText: 'No verified link to another app yet. Confirm a suggestion or search below; nothing links itself.',
      searchLabel: adult ? 'Search Adshortis creators to link' : 'Search TikShortis / Social & Photos to link',
      onSearch: async (term) => {
        const t = exact(term);
        return (await candidates(term)).filter((c) => exact(c.handle).includes(t) || exact(c.name).includes(t)).slice(0, 20).map(asCandidate);
      },
      onUnlink: async (l) => { await PL.linkApi(`/api/hub/profile-links/${l.id}/unlink`, { confirm: true }); render(false); },
    }));
    paint();
    candidates(p.name).then((all) => {
      suggestions = all.filter((c) => wanted.has(exact(c.handle)) || wanted.has(exact(c.name))).slice(0, 10);
      if (suggestions.length) paint();
    }).catch(() => {});
    return box;
  }

  function profileDetail(p, platforms) {
    const datalist = h('datalist', { id: 'platformList' }, platforms.map((x) => h('option', { value: x })));
    const name = h('input', { class: 'field', value: p.name, maxlength: 100, 'aria-label': 'Name' });
    const note = h('textarea', { class: 'field', rows: 3, maxlength: 1000, placeholder: 'Note (who this is, why profiles were merged ...)', 'aria-label': 'Note' }, p.note || '');
    const rows = h('div', { class: 'acc-rows' });
    const addRow = (a = {}) => {
      const row = h('div', { class: 'acc-row' },
        h('input', { class: 'field plat', list: 'platformList', placeholder: 'platform', value: a.platform || '', 'aria-label': 'Platform' }),
        h('input', { class: 'field', placeholder: 'handle', value: a.handle || '', 'aria-label': 'Handle' }),
        h('input', { class: 'field', type: 'url', placeholder: 'https://profile link (optional)', value: a.url || '', 'aria-label': 'Profile link' }),
        a.source ? h('small', { class: 'muted', title: a.addedAt ? new Date(a.addedAt).toLocaleString() : '' }, a.source) : h('small', { class: 'muted' }, 'new'),
        h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Remove account', onclick: () => row.remove() }, 'Remove'));
      rows.append(row);
    };
    p.accounts.forEach(addRow);
    const save = h('button', { class: 'btn', type: 'submit' }, 'Save');
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault();
      const accounts = [...rows.children].map((r) => {
        const [plat, handle, url] = r.querySelectorAll('input');
        return { platform: plat.value.trim(), handle: handle.value.trim(), url: url.value.trim() || null };
      }).filter((a) => a.platform || a.handle || a.url);
      save.disabled = true;
      try {
        const d = await jsonPost(`/api/hub/profiles/${p.id}`, { name: name.value, note: note.value, accounts });
        toast('Saved');
        $('#view').replaceChildren(h('p', null, h('a', { class: 'back', href: '#/profiles' }, '← All profiles')), ...profileDetail(d.profile, platforms));
      } catch (err) { toast(err.message); save.disabled = false; }
    } },
      h('h2', null, icon('link'), 'Profile and linked accounts'),
      h('label', { class: 'lbl' }, 'Name', name),
      h('label', { class: 'lbl' }, 'Note', note),
      h('div', { class: 'lbl' }, 'Accounts'),
      rows,
      datalist,
      h('div', { class: 'toolbar', style: 'margin-top:10px' },
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => addRow() }, 'Add account'),
        save));

    // Split: pick aliases and accounts to move to a new profile.
    const splitName = h('input', { class: 'field', placeholder: 'Name of the new profile', maxlength: 100 });
    const aliasBoxes = p.aliases.map((a) => ({ a, box: h('input', { type: 'checkbox', 'aria-label': `Move ${a.name}` }) }));
    const accBoxes = p.accounts.map((a) => ({ a, box: h('input', { type: 'checkbox', 'aria-label': `Move ${accountLabel(a)}` }) }));
    const splitBtn = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      const aliases = aliasBoxes.filter((x) => x.box.checked).map((x) => x.a.name);
      const accounts = accBoxes.filter((x) => x.box.checked).map((x) => accountKey(x.a));
      if (!aliases.length && !accounts.length) return toast('Tick the names or accounts to move');
      if (!splitName.value.trim()) return toast('Name the new profile');
      splitBtn.disabled = true;
      try {
        const d = await jsonPost(`/api/hub/profiles/${p.id}/split`, { name: splitName.value, aliases, accounts });
        toast(`Split into #${d.profile.id}`);
        location.hash = `#/profiles?id=${d.profile.id}`;
      } catch (err) { toast(err.message); splitBtn.disabled = false; }
    } }, 'Split off');

    const lead = h('p', { class: 'lead' },
      `#${p.id} · ${num(p.files)} downloaded · ${libraryCount(p)} · ${p.sites.length ? p.sites.join(', ') : 'no files yet'}`,
      p.lastAt ? ` · latest ${ago(p.lastAt)}` : '',
      p.origin === 'registry' ? ' · created from file names' : p.origin === 'manual' ? ' · created by hand' : p.origin.startsWith('split:') ? ` · split from #${p.origin.slice(6)}` : '',
      p.mergedFrom.length ? ` · merged from #${p.mergedFrom.join(', #')}` : '');
    const manage = h('div', { class: 'two' },
        form,
        card('Names in file names', 'profiles', null,
          p.aliases.length
            ? h('ul', { class: 'rows' }, aliasBoxes.map(({ a, box }) => h('li', null, h('label', { class: 'pick' }, box, a.name), h('span', { class: 'v' }, `${num(a.files)} downloaded${a.lastAt ? ' · ' + ago(a.lastAt) : ''}`))))
            : h('p', { class: 'empty' }, 'None. Merge a profile in to give this one its files.'),
          accBoxes.length ? h('ul', { class: 'rows', style: 'margin-top:8px' }, accBoxes.map(({ a, box }) => h('li', null, h('label', { class: 'pick' }, box, accountLabel(a)), h('span', { class: 'v' }, a.source)))) : null,
          h('p', { class: 'empty' }, 'Tick names or accounts that belong to someone else and split them into a new profile. At least one must stay here.'),
          h('div', { class: 'toolbar' }, splitName, splitBtn)));
    return [CR.universalProfile({
      ...profileHeaderOpts(p),
      extra: classifyBar(p),
      tabs: {
        all: { count: profileItems(p).length },
        photos: { count: profileItems(p).filter((it) => it.kind === 'image').length },
        videos: { count: profileItems(p).filter((it) => it.kind === 'video').length },
        accounts: true, info: true,
      },
      activeTab: 'all',
      panels: {
        all: profileGallery(p, 'all'),
        photos: profileGallery(p, 'image'),
        videos: profileGallery(p, 'video'),
        accounts: h('div', null,
          h('p', { class: 'muted small' }, 'Linked accounts are the verified records on this profile (recorded by you or an importer). Matching handle text elsewhere is not merged automatically. A verified profile link below is your confirmed record that this is the same creator in another app; folder sources of a linked app are then labelled verified.'),
          hubLinkPanel(p),
          manage),
        info: h('div', { class: 'u-panel-body' }, lead,
          h('p', { class: 'muted small' }, 'Media on this page comes from the library folders matched to this profile\'s names. Folder matching by name is labelled as such and is not a verified identity link to Adshortis or Adflix.')),
      },
    })];
  }

  // Instagram-style header: avatar (first picture of the profile laid over the
  // same coloured initial badge the list uses; no profile picture is stored), name, audience and the post counts.
  // The profile's files in the view on screen, as loaded with its page.
  function profileItems(p) {
    const pm = state.profileMedia;
    if (!pm || pm.pid !== p.id || pm.adult !== inAdultView()) return [];
    // 3.1.2 display dedupe: the same clip in the Tikshortis library and a
    // tiktok/facebook folder is one post with both source badges; counts
    // on this page are the deduped counts. Exact keys only (creators.js).
    if (!pm.dedupedItems) {
      const seenIds = new Set();
      const unique = pm.items.filter((it) => {
        const key = String(it.id || '');
        if (!key || seenIds.has(key)) return !key;
        seenIds.add(key);
        return true;
      });
      pm.dedupedItems = CR.dedupeMediaItems(unique.map((it) => ({
        ...it,
        sourceLabel: it.site || it.place || it.channel || null,
      }))).items;
    }
    return pm.dedupedItems;
  }

  // `p.files` counts every download the registry remembers, including files
  // deleted from the library since; this is what the library holds now.
  function libraryCount(p) {
    const pm = state.profileMedia;
    if (!pm || pm.pid !== p.id || pm.adult !== inAdultView()) return '… in the library';
    if (pm.error) return 'library unavailable';
    const n = profileItems(p).length + (pm.hidden || 0);
    return `${num(n)}${pm.capped ? '+' : ''} in the library (duplicates shown once)`;
  }

  function profileHeaderOpts(p) {
    const mine = profileItems(p);
    const count = (k) => mine.filter((it) => it.kind === k).length;
    const first = mine.find((it) => it.kind === 'image' && thumbSrc(it.thumbnail)) || mine.find((it) => thumbSrc(it.thumbnail));
    const src = first ? thumbSrc(first.thumbnail) : null;
    return {
      vm: CR.fromHubProfile(p),
      num,
      showAccounts: true,
      sources: (p.sites || []).map((site) => ({ label: site })),
      avatarImgSrc: src,
      onAvatarError: dropBrokenImg,
      stats: [
        { value: mine.length, label: 'posts in this view' },
        { value: count('image'), label: 'photos' },
        { value: count('video'), label: 'videos' },
        { value: p.aliases.length, label: 'names' },
      ],
    };
  }

  // Photos and Videos in separate tabs, as on a creator page. Tiles open the
  // media viewer, which then steps through the same tab.
  const PF_PAGE = 60;
  // Universal media panel for one kind (all/image/video). Tiles keep the
  // existing viewer routing; the viewer neighbour list is the same
  // profile/kind/audience list as before (All omits kind). Source and
  // sort filters run over the loaded, audience-scoped items only. Folder
  // sources (Adshortis/Adflix/unsorted) are name-matched library files,
  // labelled as such — not a verified identity link (U5).
  function profileGallery(p, kindFilter = 'all') {
    // Display dedupe: the same library object matched via two names or
    // folders is shown once (U5). Nothing on disk changes.
    const mine = profileItems(p);
    const pm = state.profileMedia || {};
    const adult = inAdultView();
    let shown = PF_PAGE;
    let layout = 'square';
    let source = '';
    let sort = 'source';
    const models = new Map(mine.map((it) => [it, CR.mediaItemModel(it, {
      source: it.site || it.channel || it.place || null,
      sourceLabel: it.site || it.place || it.channel || null,
    })]));
    for (const [it, m] of models) if (it.sources) m.sources = it.sources;
    const grid = CR.applyMediaLayout(h('div', { class: 'pf-grid' }), layout);
    const more = h('div', { class: 'toolbar' });
    const draw = () => {
      const scoped = mine.filter((it) => kindFilter === 'all' || it.kind === kindFilter);
      const byModel = new Map(scoped.map((it) => [models.get(it), it]));
      const ordered = CR.filterMediaItems(scoped.map((it) => models.get(it)), { source, sort })
        .map((m) => byModel.get(m));
      const query = new URLSearchParams({ profile: String(p.id) });
      if (kindFilter !== 'all') query.set('kind', kindFilter);
      // The viewer opens in the Media page's 18+ view when this page is in one.
      if (adult) query.set('aud', 'adult');
      CR.fillMediaGrid(grid, ordered.slice(0, shown),
        (it) => CR.universalMediaCard(tile(it, query), models.get(it)),
        h('p', { class: 'empty' }, pm.error || (mine.length
          ? `No ${kindFilter === 'image' ? 'photos' : kindFilter === 'video' ? 'videos' : 'media'} for this profile${source ? ' from this source' : ''} yet.`
          : 'No media for this profile in the library folders.')));
      more.replaceChildren(...(ordered.length > shown
        ? [h('button', { class: 'btn small ghost', type: 'button', onclick: () => { shown += PF_PAGE; draw(); } }, `Show more (${num(ordered.length - shown)} left)`)]
        : []));
    };
    const controls = CR.universalMediaControls({
      layout,
      onLayout: (v) => { layout = v; CR.applyMediaLayout(grid, v); },
      sources: CR.mediaSources([...models.values()]),
      source,
      onSource: (v) => { source = v; shown = PF_PAGE; draw(); },
      sorts: [['source', 'Newest first'], ['old', 'Oldest first'], ['title', 'Title A-Z']],
      sort,
      onSort: (v) => { sort = v; shown = PF_PAGE; draw(); },
      note: CR.folderSourceNote(pm.verifiedApps || (p.links || []).filter((l) => l.audienceOk).map((l) => l.app)),
    });
    draw();
    const notes = [];
    if (adult) notes.push('Showing 18+ and unclassified files until you leave this profile.');
    if (pm.hidden) notes.push(`${num(pm.hidden)} ${pm.hidden === 1 ? 'file is' : 'files are'} 18+ or not classified and not shown here.`);
    if (pm.capped) notes.push('Only the newest files are listed.');
    const audio = mine.filter((it) => it.kind !== 'image' && it.kind !== 'video').length;
    if (kindFilter === 'all' && audio) notes.push(`${num(audio)} audio file${audio === 1 ? '' : 's'} included in All.`);
    const toggle = adult
      ? h('button', { class: 'btn small danger', type: 'button', onclick: () => { setProfileAdult(0); render(false); } }, 'Hide 18+')
      : h('button', { class: 'btn small ghost', type: 'button', title: 'Show this profile\'s 18+ and unclassified files', onclick: () => {
        if (confirm('Show this profile\'s 18+ and unclassified files? They are hidden again when you leave this profile.')) { setProfileAdult(p.id); render(false); }
      } }, 'Show 18+');
    return h('div', { class: 'pf-gallery' }, h('div', { class: 'toolbar' }, toggle), controls, grid, more,
      notes.length ? h('p', { class: 'muted' }, notes.join(' ')) : null);
  }

  // The owner's decision for one profile, from its own page.
  function classifyBar(p) {
    const set = async (aud) => {
      const msg = aud === 'adult'
        ? `Classify "${p.name}" as 18+? This cannot be undone: an 18+ creator is never classified general again.`
        : `Classify "${p.name}" as general? Its files may then go to the general apps.`;
      if (!confirm(msg)) return;
      try {
        const r = await jsonPost('/api/hub/review/creators', { audience: aud, ids: [p.id] });
        toast(`${r.changed.length ? 'Classified' : 'Nothing changed'}.${skippedNote(r)}`);
        load(['review']).then(updateNav);
        render(false);
      } catch (e) { toast(e.message); }
    };
    if (p.status === 'adult') return h('p', { class: 'note' }, '18+: never delivered to a general app, and never classified general again.');
    return h('div', { class: 'toolbar' },
      p.status === 'unknown' ? h('span', { class: 'muted' }, 'Not classified: general apps refuse this creator.') : h('span', { class: 'muted' }, p.classifiedReason === 'source-suggestion' ? 'General (you confirmed a General-source suggestion).' : 'General (classified by hand).'),
      p.status === 'unknown' ? h('button', { class: 'btn small', type: 'button', onclick: () => set('general') }, 'Classify general') : null,
      h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => set('adult') }, 'Classify 18+'));
  }

  // --- Review Center (3.1 P8) ------------------------------------------------
  // A work queue over the existing classification backend: unclassified
  // creators grouped by source, unclassified items, every decision by hand
  // through the existing endpoints with their old semantics (general or
  // 18+, 18+ final, a General-source suggestion still needs the owner's
  // confirm). Shaping lives in public/hub/review.js; loading and writes
  // stay here. Refused is an item delivery outcome, not a classification,
  // and its filter is off by default. There is no undo button: the backend
  // has no revert (18+ is final by policy, and no endpoint returns a
  // general decision to unclassified), so latest decisions are listed
  // without a fake undo.
  const RV = window.GrabbitReview;
  // Decisions made in this visit, labelled as session decisions next to
  // the server's creator classify log. Never persisted in the browser.
  const reviewSessionDecisions = [];

  function viewReview() {
    const filters = RV.defaultFilters();
    const ctl = { group: null, groupLabel: '', refresh: () => {} };
    const summaryBox = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const decisionsBox = h('div');
    const groups = reviewGroups(ctl, filters);
    const creators = reviewCreators(ctl, filters);
    const items = reviewItems(filters);
    ctl.refresh = () => { groups.fill(); creators.fill(); items.fill(); fillSummary(); };
    ctl.applyFilters = () => {
      groups.fill(); creators.reset(); items.reset(); fillSummary();
      groups.box.hidden = filters.type === 'items';
      creators.box.hidden = filters.type === 'items';
      items.box.hidden = filters.type === 'creators';
    };

    async function fillSummary() {
      try {
        const d = await api('/api/hub/review');
        state.review = d;
        const s = RV.queueSummary(d, state.counters);
        const kind = RV.emptyKind({ summary: s, filters });
        const stat = (value, label) => h('div', { class: 'pf-stat' },
          h('b', null, value == null ? '-' : num(value)), h('span', null, label));
        const parts = [
          h('div', { class: 'pf-stats review-stats' },
            stat(s.creators, 'creators unclassified'),
            stat(s.itemsUnknown, 'items unclassified'),
            stat(s.itemsRefusedUnknown, 'of them refused by a general app')),
        ];
        if (s.counterMatches === false) {
          parts.push(h('p', { class: 'note' }, `The nav counter says ${num(s.counterValue)} creators; this page says ${num(s.creators)}. Reload to resync.`));
        }
        if (kind === 'all-clear') {
          parts.push(h('div', { class: 'review-allclear' },
            h('p', { class: 'review-allclear-title' }, 'Every creator is classified.'),
            h('p', { class: 'muted' }, 'No unclassified items are waiting either. New downloads that need a decision will appear here.')));
        }
        summaryBox.replaceChildren(...parts);
        decisionsBox.replaceChildren(reviewDecisions(d.recent));
        updateNav();
      } catch (e) {
        summaryBox.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }

    const search = h('input', { class: 'field', type: 'search', placeholder: 'Search creators and items', 'aria-label': 'Search the review queue' });
    let searchTimer;
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { filters.q = search.value; ctl.applyFilters(); }, 250);
    });
    const typeBar = h('div', { class: 'toolbar review-types', role: 'tablist', 'aria-label': 'Queue type' },
      RV.TYPES.map((t) => h('button', {
        class: `btn small${t === filters.type ? ' on' : ' ghost'}`, type: 'button', role: 'tab',
        'aria-selected': String(t === filters.type),
        onclick: (e) => {
          filters.type = t;
          for (const b of typeBar.children) { b.classList.toggle('on', b === e.currentTarget); b.classList.toggle('ghost', b !== e.currentTarget); b.setAttribute('aria-selected', String(b === e.currentTarget)); }
          ctl.applyFilters();
        },
      }, t === 'all' ? 'All' : t === 'creators' ? 'Creators' : 'Items')));
    const sourceSel = h('select', { class: 'field', 'aria-label': 'Filter by source' },
      h('option', { value: '' }, 'All sources'));
    sourceSel.addEventListener('change', () => { filters.source = sourceSel.value; ctl.applyFilters(); });
    // Refused only: off by default (P8). It narrows the items section.
    const refusedOnly = h('input', { type: 'checkbox', checked: filters.refusedOnly });
    refusedOnly.addEventListener('change', () => { filters.refusedOnly = refusedOnly.checked; items.reset(); });
    ctl.fillSources = (groupRows, itemSites) => {
      const keep = sourceSel.value;
      sourceSel.replaceChildren(h('option', { value: '' }, 'All sources'),
        ...RV.sourceOptions(groupRows, itemSites).map((o) => h('option', { value: o.site },
          `${o.site} (${num(o.creators)} creators, ${num(o.items)} items)`)));
      sourceSel.value = [...sourceSel.options].some((o) => o.value === keep) ? keep : '';
      filters.source = sourceSel.value;
    };

    fillSummary();
    return [
      h('h1', null, 'Review'),
      h('p', { class: 'lead' }, 'General apps only take creators and items you classified by hand. Everything else waits here.'),
      summaryBox,
      h('div', { class: 'toolbar review-filters' }, typeBar, sourceSel, search,
        h('label', { class: 'muted' }, refusedOnly, ' Refused only (items)')),
      h('p', { class: 'muted small' }, 'On a focused card: G general, A 18+, Space select, D details, J/K move. Focus advances after a decision.'),
      groups.box,
      creators.box,
      items.box,
      decisionsBox,
      h('details', { class: 'review-explain' },
        h('summary', null, 'How classification works'),
        h('p', { class: 'note' }, 'Having been delivered before is not a classification. 18+ always wins and is final: an 18+ creator or item is never classified general again.'),
        h('p', { class: 'note' }, 'Grouped by the exact sites and the exact channels their files were delivered to. Delivered before is not a classification: look at a group before you classify it.'),
        h('p', { class: 'note' }, 'TikTok, Facebook, Instagram and YouTube are General sources: a group from only those sites is suggested General. A suggestion never applies itself; Confirm records that you accepted it.'),
        h('p', { class: 'note' }, 'Refused means a general app turned an unclassified item away; it is not a classification of its own. Item pictures stay hidden until the item is classified.')),
    ];
  }

  // Latest decisions: the server's creator classify log plus this
  // session's decisions (items included, labelled). No undo: the backend
  // cannot revert a classification, and 18+ is final by policy.
  function reviewDecisions(recent) {
    const server = (Array.isArray(recent) ? recent : []).map((e) => RV.decisionEntry(e)).filter(Boolean);
    const session = reviewSessionDecisions.map((e) => RV.decisionEntry(e)).filter(Boolean);
    const row = (d, tag) => h('li', null,
      h('span', { class: `chip ${d.audience === 'adult' ? 'adult' : ''}` }, d.label),
      ' ', RV.decisionText(d),
      d.at ? h('span', { class: 'muted' }, ` · ${ago(d.at)}`) : null,
      tag ? h('span', { class: 'muted' }, ` · ${tag}`) : null);
    const body = [];
    if (session.length) body.push(h('h3', null, 'This session'), h('ul', { class: 'review-decisions' }, session.map((d) => row(d, 'this session'))));
    if (server.length) body.push(h('h3', null, 'Latest creator decisions (server log)'), h('ul', { class: 'review-decisions' }, server.map((d) => row(d))));
    if (!body.length) body.push(h('p', { class: 'empty' }, 'No classification decisions recorded yet.'));
    body.push(h('p', { class: 'muted small' }, 'No undo here: 18+ is final, and the backend has no revert for a general decision yet.'));
    return card('Latest decisions', 'review', null, ...body);
  }
  function noteSessionDecision(kind, audience, changed, names, reason) {
    if (!changed || !changed.length) return;
    reviewSessionDecisions.unshift(RV.decisionEntry({
      kind, audience, count: changed.length, names: names || [], reason, at: Date.now(), session: true,
    }));
    if (reviewSessionDecisions.length > 10) reviewSessionDecisions.length = 10;
  }

  // Where a group's files went before. Delivery is history, not a decision.
  const HISTORY_LABEL = { main: 'main (Tikshortis)', platform: 'Platform', none: 'server library only' };
  const historyLabel = (hist) => (hist.length ? hist.map((c) => HISTORY_LABEL[c] || c).join(' + ') : 'no files');

  // Unclassified creators grouped by site and delivery history. A group is
  // classified only by an explicit click, a confirm naming its count, and a
  // server check that the count is still the same.
  function reviewGroups(ctl, filters) {
    const inner = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));

    // `suggested`: the owner confirms the group's General-source suggestion,
    // which the server records as the reason for the decision.
    async function decide(aud, g, suggested) {
      const where = `${g.sites.length ? g.sites.join(', ') : 'no site'}, delivered to ${historyLabel(g.history)}`;
      const msg = aud === 'adult'
        ? `Classify all ${num(g.count)} creators in the group "${where}" (${num(g.files)} files) as 18+? This cannot be undone.`
        : `${suggested ? `Confirm the suggestion (${g.suggestion.reason}): c` : 'C'}lassify all ${num(g.count)} creators in the group "${where}" (${num(g.files)} files) as general? Their files may then go to Tikshortis, Platform and the posts library.`;
      if (!confirm(msg)) return;
      try {
        const body = RV.classifyBody({ kind: 'creators', audience: aud, all: true, q: '', group: g.group, expected: g.count, reason: suggested ? 'source-suggestion' : undefined });
        const r = await jsonPost('/api/hub/review/creators', body);
        toast(`${num(r.changed.length)} classified ${aud === 'adult' ? '18+' : 'general'}.${skippedNote(r)}`);
        noteSessionDecision('creators', aud, r.changed, [], suggested ? 'source-suggestion' : 'hand');
        load(['review', 'counters']).then(updateNav);
        ctl.refresh();
      } catch (e) { toast(e.message); }
    }

    async function fill() {
      try {
        const d = await api('/api/hub/review/groups');
        if (ctl.fillSources) ctl.fillSources(d.groups, (state.review && state.review.itemSites) || []);
        const rows = filters.source ? d.groups.filter((g) => g.sites.includes(filters.source)) : d.groups;
        if (!d.groups.length) return inner.replaceChildren(h('p', { class: 'empty' }, 'Every creator is classified.'));
        if (!rows.length) return inner.replaceChildren(h('p', { class: 'empty' }, `No unclassified creator group from ${filters.source}.`));
        inner.replaceChildren(h('div', { class: 'scroll-x' }, h('table', { class: 'groups' },
          h('thead', null, h('tr', null, h('th', null, 'Sources'), h('th', null, 'Delivered before to'), h('th', { class: 'num' }, 'Creators'), h('th', { class: 'num' }, 'Files'), h('th', null, 'Latest'), h('th', null, ''))),
          h('tbody', null, rows.map((g) => h('tr', { class: ctl.group === g.group ? 'selected' : null },
            h('td', null, g.sites.length ? g.sites.join(', ') : h('span', { class: 'muted' }, 'no site'),
              g.suggestion ? h('div', { class: 'muted' }, 'Suggested: General') : null),
            h('td', { class: 'muted' }, historyLabel(g.history)),
            h('td', { class: 'num', 'data-label': 'Creators' }, num(g.count)),
            h('td', { class: 'num', 'data-label': 'Files' }, num(g.files)),
            h('td', { 'data-label': 'Latest' }, g.lastAt ? ago(g.lastAt) : ''),
            h('td', null, h('div', { class: 'toolbar' },
              h('button', { class: 'btn small ghost', type: 'button', onclick: () => ctl.show(ctl.group === g.group ? null : g) }, ctl.group === g.group ? 'Showing' : 'Show'),
              g.suggestion
                ? h('button', { class: 'btn small', type: 'button', title: g.suggestion.reason, onclick: () => decide('general', g, true) }, `Confirm General (${num(g.count)})`)
                : h('button', { class: 'btn small', type: 'button', onclick: () => decide('general', g) }, `General (${num(g.count)})`),
              h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decide('adult', g) }, `18+ (${num(g.count)})`)))))))));
      } catch (e) {
        inner.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }
    fill();
    return { box: card('Creators by source and history', 'profiles', null, inner), fill };
  }

  function pager(page, total, size, go) {
    if (total <= size) return null;
    const last = Math.max(0, Math.ceil(total / size) - 1);
    return h('div', { class: 'toolbar' },
      h('button', { class: 'btn small ghost', type: 'button', disabled: page <= 0, onclick: () => go(page - 1) }, 'Previous'),
      h('span', { class: 'muted' }, `Page ${page + 1} of ${last + 1}`),
      h('button', { class: 'btn small ghost', type: 'button', disabled: page >= last, onclick: () => go(page + 1) }, 'Next'));
  }

  // One queue card's keyboard flow and focus advance, shared by creators
  // and items. `decide(aud)` posts the single-card decision.
  function reviewCardKeys(el, { ids, id, decide, toggle, details }) {
    el.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|SELECT|TEXTAREA)$/.test((e.target && e.target.tagName) || '');
      const action = RV.keyboardAction(e.key, { typing });
      if (!action) return;
      e.preventDefault();
      if (action === 'general' || action === 'adult') decide(action);
      else if (action === 'toggle') toggle();
      else if (action === 'details') details();
      else {
        const target = RV.nextFocusId(ids(), id, action === 'next' ? 1 : -1);
        const node = target == null ? null : el.parentNode && el.parentNode.querySelector(`[data-review-id="${target}"]`);
        if (node) node.focus();
      }
    });
  }
  function focusNextCard(container, idsBefore, decidedId) {
    const target = RV.nextFocusId(idsBefore, decidedId, 1);
    const node = target == null ? null : container.querySelector(`[data-review-id="${target}"]`);
    if (node) node.focus();
  }

  function reviewCreators(ctl, filters) {
    const SIZE = 50;
    const inner = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const picked = new Set();
    let page = 0;
    let total = 0;
    let loadedIds = [];

    async function decide(aud, ids, all, names) {
      const n = all ? total : ids.length;
      if (!n) return toast('Tick the creators first');
      const what = all
        ? `all ${num(n)} unclassified creators${ctl.groupLabel ? ` in the group "${ctl.groupLabel}"` : ''}${filters.q.trim() ? ` matching "${filters.q.trim()}"` : ''}`
        : `${num(n)} creator(s)${names && names.length === 1 ? ` (${names[0]})` : ''}`;
      const msg = aud === 'adult'
        ? `Classify ${what} as 18+? This cannot be undone.`
        : `Classify ${what} as general? Their files may then go to Tikshortis, Platform and the posts library.`;
      if (!confirm(msg)) return false;
      try {
        const body = RV.classifyBody(all
          ? { kind: 'creators', audience: aud, all: true, q: filters.q, group: ctl.group || '', site: filters.source, expected: total }
          : { kind: 'creators', audience: aud, ids });
        const r = await jsonPost('/api/hub/review/creators', body);
        toast(`${num(r.changed.length)} classified ${aud === 'adult' ? '18+' : 'general'}.${skippedNote(r)}`);
        noteSessionDecision('creators', aud, r.changed, names);
        picked.clear();
        load(['review', 'counters']).then(updateNav);
        ctl.refresh();
        return true;
      } catch (e) { toast(e.message); return false; }
    }

    function detailBox(p) {
      const box = h('div', { class: 'review-detail', hidden: true });
      let filled = false;
      const toggle = async () => {
        box.hidden = !box.hidden;
        if (box.hidden || filled) return;
        filled = true;
        const lines = RV.creatorWhy(p, historyLabel(p.history || []));
        box.replaceChildren(
          ...lines.map((line) => h('p', { class: 'muted small' }, line)),
          p.accounts && p.accounts.length ? h('div', { class: 'chips' }, CR.accountChips(CR.fromHubProfile(p), { link: true })) : null,
          h('p', { class: 'muted small' }, `${num(p.files)} downloaded file(s) remembered by the registry${p.lastAt ? `, latest ${ago(p.lastAt)}` : ''}.`),
          h('div', { class: 'review-samples' }, h('p', { class: 'muted small' }, 'Loading sample items ...')),
          h('a', { href: `#/profiles?id=${p.id}` }, 'Open profile'));
        try {
          const d = await api(RV.itemsQuery({ q: p.name }, { limit: 6 }));
          const samples = (d.items || []).filter((r) => (r.creator || '').toLowerCase() === p.name.toLowerCase());
          const slot = box.querySelector('.review-samples');
          slot.replaceChildren(
            h('p', { class: 'muted small' }, samples.length ? 'Sample unclassified items (pictures hidden until classified):' : 'No unclassified sample items under this exact creator name.'),
            ...samples.map((r) => h('div', { class: 'review-sample' },
              h('span', { class: 'review-thumb', 'aria-hidden': 'true' }, '?'),
              h('span', null, r.title || r.filename || r.key, r.site ? h('small', { class: 'muted' }, ` · ${r.site}`) : null))));
        } catch (e) {
          const slot = box.querySelector('.review-samples');
          if (slot) slot.replaceChildren(h('p', { class: 'muted small' }, e.message));
        }
      };
      return { box, toggle };
    }

    async function fill() {
      try {
        const d = await api(RV.creatorsQuery({ q: filters.q, group: ctl.group || '', site: filters.source, limit: SIZE, offset: page * SIZE }));
        total = d.total;
        loadedIds = d.items.map((p) => p.id);
        const groupChip = ctl.group
          ? h('div', { class: 'toolbar' },
            h('span', null, 'Group: ', h('b', null, ctl.groupLabel)),
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => ctl.show(null) }, 'Show every group'))
          : null;
        if (!d.total) {
          return inner.replaceChildren(groupChip || '',
            h('p', { class: 'empty' }, filters.q || ctl.group || filters.source ? 'No unclassified creator matches.' : 'Every creator is classified.'));
        }
        const cards = d.items.map((p) => {
          const detail = detailBox(p);
          const check = h('input', { type: 'checkbox', 'aria-label': `Select ${p.name}`, checked: picked.has(p.id),
            onchange: (e) => { if (e.target.checked) picked.add(p.id); else picked.delete(p.id); fill(); } });
          const decideOne = async (aud) => {
            const before = loadedIds.slice();
            if (await decide(aud, [p.id], false, [p.name])) focusNextCard(inner, before, p.id);
          };
          const cardEl = CR.creatorCard(CR.fromHubProfile(p), {
            num,
            leading: check,
            subline: `${p.accounts.length ? p.accounts.map(accountLabel).join(', ') : p.sites.join(', ') || 'no site'} · ${num(p.files)} downloaded${p.lastAt ? ` · ${ago(p.lastAt)}` : ''}${p.suggestion ? ' · Suggested: General' : ''}`,
            hideCounts: true,
            trailing: h('div', { class: 'toolbar review-card-actions' },
              h('button', { class: 'btn small', type: 'button', onclick: () => decideOne('general') }, 'General'),
              h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decideOne('adult') }, '18+'),
              h('button', { class: 'btn small ghost', type: 'button', onclick: detail.toggle }, 'Details')),
          });
          const wrap = h('div', { class: 'review-card', tabindex: '0', 'data-review-id': String(p.id), 'aria-label': `${p.name}, unclassified creator` }, cardEl, detail.box);
          reviewCardKeys(wrap, {
            ids: () => loadedIds, id: p.id, decide: decideOne,
            toggle: () => { check.checked = !check.checked; check.dispatchEvent(new Event('change')); },
            details: detail.toggle,
          });
          return wrap;
        });
        inner.replaceChildren(
          groupChip || '',
          h('div', { class: 'toolbar' },
            h('b', null, `${num(d.total)} unclassified creators`),
            h('span', { class: 'muted' }, RV.windowNote({ shown: d.items.length, total: d.total, filtered: Boolean(filters.q || ctl.group || filters.source) })),
            h('button', { class: 'btn small', type: 'button', onclick: () => decide('general', [...picked]) }, `General (${picked.size})`),
            h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decide('adult', [...picked]) }, `18+ (${picked.size})`),
            h('span', { class: 'muted' }, 'or every match:'),
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => decide('general', null, true) }, `All ${num(d.total)} general`),
            h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decide('adult', null, true) }, `All ${num(d.total)} 18+`)),
          h('div', { class: 'review-queue' }, cards),
          pager(page, d.total, SIZE, (n) => { page = n; fill(); }) || '');
      } catch (e) {
        inner.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }
    ctl.show = (g) => {
      ctl.group = g ? g.group : null;
      ctl.groupLabel = g ? `${g.sites.length ? g.sites.join(', ') : 'no site'}, delivered to ${historyLabel(g.history)}` : '';
      page = 0;
      picked.clear();
      ctl.refresh();
    };
    fill();
    return {
      box: card('Creators', 'profiles', null, inner),
      fill,
      reset: () => { page = 0; picked.clear(); fill(); },
    };
  }

  function reviewItems(filters) {
    const SIZE = 50;
    const inner = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const picked = new Set();
    let page = 0;
    let total = 0;
    let loadedIds = [];

    // `all` classifies every item the current filter matches, on every page,
    // not only the ticked ones; the server checks the count shown here.
    async function decide(aud, ids, names, all) {
      const n = all ? total : ids.length;
      if (!n) return toast(all ? 'No item matches' : 'Tick the items first'), false;
      const f = RV.normaliseFilters(filters);
      const what = all
        ? `all ${num(n)} unclassified items${f.source ? ` from ${f.source}` : ''}${f.refusedOnly ? ' refused by a general app' : ''}${f.q ? ` matching "${f.q}"` : ''}`
        : `${num(n)} item(s)`;
      const msg = aud === 'adult'
        ? `Classify ${what} as 18+? This cannot be undone.`
        : `Classify ${what} as general? Only these items, not their creators.`;
      if (!confirm(msg)) return false;
      try {
        const body = RV.classifyBody(all
          ? { kind: 'items', audience: aud, all: true, q: f.q, site: f.source, refused: f.refusedOnly, expected: total }
          : { kind: 'items', audience: aud, ids });
        const r = await jsonPost('/api/hub/review/items', body);
        toast(`${num(r.changed.length)} classified ${aud === 'adult' ? '18+' : 'general'}.${skippedNote(r)}`);
        noteSessionDecision('items', aud, r.changed, names);
        picked.clear();
        load(['review', 'counters']).then(updateNav);
        fill();
        return true;
      } catch (e) { toast(e.message); return false; }
    }

    async function fill() {
      try {
        const d = await api(RV.itemsQuery(filters, { limit: SIZE, offset: page * SIZE }));
        loadedIds = d.items.map((r) => r.id);
        total = d.total;
        if (!d.total) {
          return inner.replaceChildren(h('p', { class: 'empty' },
            filters.refusedOnly ? 'No refused item is waiting.' : filters.q || filters.source ? 'No unclassified item matches.' : 'No unclassified item.'));
        }
        const pageAllPicked = loadedIds.length > 0 && loadedIds.every((id) => picked.has(id));
        const cards = d.items.map((r) => {
          const label = r.title || r.filename || r.key;
          const href = webHref(r.source_url);
          const detail = h('div', { class: 'review-detail', hidden: true },
            ...RV.itemWhy(r).map((line) => h('p', { class: 'muted small' }, line)),
            r.last_refused_at ? h('p', { class: 'muted small' }, `Last refused ${ago(r.last_refused_at)}${r.refusals > 1 ? ` (${r.refusals} times)` : ''}.`) : null,
            href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Source page') : null);
          const check = h('input', { type: 'checkbox', 'aria-label': `Select ${label}`, checked: picked.has(r.id),
            onchange: (e) => { if (e.target.checked) picked.add(r.id); else picked.delete(r.id); fill(); } });
          const decideOne = async (aud) => {
            const before = loadedIds.slice();
            if (await decide(aud, [r.id], [label])) focusNextCard(inner, before, r.id);
          };
          const wrap = h('div', { class: 'review-card', tabindex: '0', 'data-review-id': String(r.id), 'aria-label': `${label}, unclassified item` },
            h('div', { class: 'creator-card' },
              check,
              h('span', { class: 'review-thumb', 'aria-hidden': 'true', title: 'Picture hidden until classified' }, '?'),
              h('div', { class: 'creator-card-main' },
                href ? h('a', { class: 'creator-card-name', href, target: '_blank', rel: 'noopener noreferrer' }, label) : h('span', { class: 'creator-card-name' }, label),
                ' ', CR.audienceBadge('unknown'),
                r.refusals ? h('span', { class: 'chip' }, `refused${r.refusals > 1 ? ` ${r.refusals}x` : ''}`) : null,
                h('div', { class: 'muted small creator-card-sub' },
                  `${r.creator || 'no creator'}${r.site ? ` · ${r.site}` : ''}${r.last_refused_at ? ` · refused ${ago(r.last_refused_at)}` : ''}`)),
              h('div', { class: 'toolbar review-card-actions' },
                h('button', { class: 'btn small', type: 'button', onclick: () => decideOne('general') }, 'General'),
                h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decideOne('adult') }, '18+'),
                h('button', { class: 'btn small ghost', type: 'button', onclick: () => { detail.hidden = !detail.hidden; } }, 'Details'))),
            detail);
          reviewCardKeys(wrap, {
            ids: () => loadedIds, id: r.id, decide: decideOne,
            toggle: () => { check.checked = !check.checked; check.dispatchEvent(new Event('change')); },
            details: () => { detail.hidden = !detail.hidden; },
          });
          return wrap;
        });
        inner.replaceChildren(
          h('div', { class: 'toolbar' },
            h('b', null, `${num(d.total)} unclassified items${filters.refusedOnly ? ', refused by a general app' : ''}`),
            h('span', { class: 'muted' }, RV.windowNote({ shown: d.items.length, total: d.total, filtered: RV.filtersActive(filters) })),
            h('label', { class: 'review-pick-page' },
              h('input', { type: 'checkbox', checked: pageAllPicked,
                onchange: (e) => { for (const id of loadedIds) { if (e.target.checked) picked.add(id); else picked.delete(id); } fill(); } }),
              ' Select this page'),
            h('button', { class: 'btn small', type: 'button', onclick: () => decide('general', [...picked]) }, `General (${picked.size})`),
            h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decide('adult', [...picked]) }, `18+ (${picked.size})`),
            h('span', { class: 'muted' }, 'or every match:'),
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => decide('general', null, null, true) }, `All ${num(d.total)} general`),
            h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => decide('adult', null, null, true) }, `All ${num(d.total)} 18+`)),
          h('div', { class: 'review-queue' }, cards),
          pager(page, d.total, SIZE, (n) => { page = n; fill(); }) || '');
      } catch (e) {
        inner.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }
    fill();
    return {
      box: card('Items', 'media', null, inner),
      fill,
      reset: () => { page = 0; picked.clear(); fill(); },
    };
  }

  // --- Instagram inbox -------------------------------------------------------
  // What the patched Instagram app saved, before it reaches any app. Creators
  // are classified here with one click; a general creator's items go out to
  // the apps switched on below, now and from then on.
  const INBOX_APPS = [['egram', 'egram'], ['main', 'Tikshortis'], ['platform', 'Platform']];
  const INBOX_DEST_LABEL = { egram: 'egram', main: 'Tikshortis', platform: 'Platform', '18plus': 'Adshortis' };
  function viewInbox() {
    const head = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const settingsBox = h('div');
    const waitingBox = h('div');
    const doneBox = h('div');
    const shadowBox = h('div');
    let donePage = 0;

    function modeNote(d) {
      if (d.mode === 'off') return h('p', { class: 'note' }, 'The inbox is off on this server (INBOX_MODE / INBOX_DROP_DIR). Nothing is read from the drop folder.');
      if (d.mode === 'shadow') return h('p', { class: 'note' }, 'Shadow mode: the drop folder is only read, nothing is moved or delivered. The old bridge still delivers.');
      return null;
    }
    function lastRun(r) {
      if (!r) return h('span', { class: 'muted' }, 'No run yet.');
      if (r.error) return h('span', { class: 'muted' }, `Last run ${ago(r.at)} failed: ${r.error}`);
      const rel = r.release || {};
      return h('span', { class: 'muted' },
        `Last run ${ago(r.at)}: ${num(r.staged || 0)} new, ${num(rel.delivered || 0)} delivered, ${num(r.waiting || 0)} still uploading` +
        (r.ignoredTotal ? `, ${num(r.ignoredTotal)} left in the drop folder` : ''));
    }

    function settingsCard(d) {
      const boxes = {};
      const rows = INBOX_APPS.map(([id, label]) => {
        boxes[id] = h('input', { type: 'checkbox', checked: d.settings.auto[id], disabled: !d.available[id] });
        return h('label', { class: 'muted', style: 'display:block;margin:4px 0' }, boxes[id], ` ${label}`,
          d.available[id] ? (id === 'egram' ? '' : ' (videos only)') : ' (not configured on this server)');
      });
      const keep = h('input', { class: 'field', type: 'number', min: 1, max: 90, value: d.settings.keepDays, style: 'width:80px', 'aria-label': 'Days to keep staged files' });
      const save = async () => {
        try {
          const auto = {};
          for (const [id] of INBOX_APPS) auto[id] = boxes[id].checked;
          await jsonPost('/api/hub/inbox/settings', { auto, keepDays: Number(keep.value) });
          toast('Inbox settings saved');
          fill();
        } catch (e) { toast(e.message); }
      };
      settingsBox.replaceChildren(card('Automatic delivery', 'share', null,
        h('p', { class: 'muted' }, 'A creator classified general sends its items to the apps ticked here. Unclassified and 18+ creators always wait.'),
        ...rows,
        h('div', { class: 'toolbar' },
          h('label', { class: 'muted' }, 'Remove Grabbit\'s staged copy after ', keep, ' days'),
          h('button', { class: 'btn small', type: 'button', onclick: save }, 'Save'))));
    }

    async function classify(username, aud) {
      const msg = aud === 'adult'
        ? `Classify @${username} as 18+? Nothing of theirs will reach a general app, and this cannot be undone.`
        : `Classify @${username} as general? Their waiting items and every later one go to the apps switched on.`;
      if (!confirm(msg)) return;
      try {
        const r = await jsonPost('/api/hub/inbox/creators', { username, audience: aud });
        const rel = r.run && r.run.release;
        toast(`@${username} classified ${aud === 'adult' ? '18+' : 'general'}${rel ? `; ${num(rel.delivered)} delivered` : ''}`);
        fill();
      } catch (e) { toast(e.message); }
    }
    async function deliver(row, dest) {
      try {
        const r = await jsonPost(`/api/hub/inbox/${row.id}/deliver`, { destination: dest });
        const ok = r.results.filter((x) => x.ok).length;
        toast(`${num(ok)} sent to ${INBOX_DEST_LABEL[dest]}${r.error ? ` (${r.error})` : ''}`);
        fill();
      } catch (e) { toast(e.message); }
    }

    function thumb(row) {
      const src = `/api/hub/inbox/${row.id}/file`;
      const media = row.kind === 'profile' ? null
        : row.item_kind === 'video'
          ? h('video', { src, muted: true, preload: 'metadata', playsinline: true })
          : h('img', { src, alt: '', loading: 'lazy', onerror: dropBrokenImg });
      return h('div', { class: `tile${media ? '' : ' no-thumb'}`, 'data-kind': row.kind === 'profile' ? 'profile' : row.item_kind || 'media', 'data-media-bg': '1' },
        media, row.item_kind === 'video' ? h('span', { class: 'play' }, icon('play')) : null);
    }

    function creatorBlock(username, rows, available) {
      const held = rows.filter((r) => r.state === 'held');
      const ready = rows.filter((r) => r.state === 'ready');
      const adult = rows.some((r) => r.audience === 'adult');
      const unknown = rows.some((r) => r.audience === 'unknown' || (r.kind === 'profile' && /not|no profile/.test(r.reason || '')));
      const reason = (held[0] || ready[0] || {}).reason || '';
      const media = rows.filter((r) => r.kind === 'media');
      const destSel = h('select', { class: 'field', 'aria-label': `Send @${username}'s items to` },
        ...['egram', 'main', 'platform', '18plus'].filter((d) => available[d]).map((d) => h('option', { value: d }, INBOX_DEST_LABEL[d])));
      const sendAll = async () => {
        const dest = destSel.value;
        for (const r of media.filter((x) => !x.deliveries.some((y) => y.destination === dest && y.status === 'dropped'))) await deliver(r, dest);
      };
      return h('section', { class: 'card' },
        h('h2', null, icon('profiles'),
          h('a', { href: `https://www.instagram.com/${encodeURIComponent(username)}/`, target: '_blank', rel: 'noopener noreferrer' }, `@${username}`),
          h('span', { class: `chip ${adult ? 'adult' : unknown ? 'unclassified' : ''}` }, adult ? '18+' : unknown ? 'unclassified' : 'general')),
        h('p', { class: 'muted' }, `${num(media.length)} item(s) waiting`, reason ? ` - ${reason}` : ''),
        media.length ? h('div', { class: 'inbox-grid' }, media.slice(0, 8).map(thumb)) : null,
        media.length > 8 ? h('p', { class: 'muted' }, `and ${num(media.length - 8)} more`) : null,
        h('div', { class: 'toolbar' },
          adult ? null : h('button', { class: 'btn small', type: 'button', onclick: () => classify(username, 'general') }, 'General'),
          adult ? null : h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => classify(username, 'adult') }, '18+'),
          media.length && (ready.length || adult) ? h('span', { class: 'toolbar' }, destSel,
            h('button', { class: 'btn small ghost', type: 'button', onclick: sendAll }, 'Send by hand')) : null));
    }

    async function fillWaiting(d) {
      const [held, ready] = await Promise.all([
        api('/api/hub/inbox?state=held&limit=1000'),
        api('/api/hub/inbox?state=ready&limit=1000'),
      ]);
      const rows = [...held.items, ...ready.items];
      if (!rows.length) return waitingBox.replaceChildren(card('Waiting', 'review', null, h('p', { class: 'empty' }, 'Nothing waits in the inbox.')));
      const by = new Map();
      for (const r of rows) (by.get(r.username) || by.set(r.username, []).get(r.username)).push(r);
      const users = [...by.keys()].sort((a, b) => by.get(b).length - by.get(a).length || a.localeCompare(b));
      waitingBox.replaceChildren(
        h('h2', { class: 'section' }, `Waiting: ${num(rows.length)} from ${num(users.length)} creator(s)`),
        ...users.map((u) => creatorBlock(u, by.get(u), d.available)));
    }

    async function fillDone() {
      const SIZE = 50;
      const d = await api(`/api/hub/inbox?limit=${SIZE}&offset=${donePage * SIZE}`);
      const rows = d.items.filter((r) => r.state === 'delivered' || r.state === 'duplicate');
      doneBox.replaceChildren(card('Recent', 'media', null,
        rows.length ? h('div', { class: 'scroll-x' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', null, 'Creator'), h('th', null, 'State'), h('th', null, 'Delivered to'), h('th', null, 'Received'))),
          h('tbody', null, rows.map((r) => {
            const href = webHref(r.source_url);
            const label = r.title || r.entry;
            return h('tr', null,
              h('td', null, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label) : label),
              h('td', null, `@${r.username}`),
              h('td', null, h('span', { class: 'clamp', title: r.reason || '' }, r.state)),
              h('td', null, r.deliveries.filter((x) => x.status === 'dropped').map((x) => INBOX_DEST_LABEL[x.destination] || x.destination).join(', ') || (r.kind === 'profile' ? 'profile' : '')),
              h('td', { class: 'muted' }, ago(r.received_at)));
          })))) : h('p', { class: 'empty' }, 'Nothing delivered yet.'),
        pager(donePage, d.total, SIZE, (n) => { donePage = n; fillDone(); }) || ''));
    }

    async function fillShadow() {
      const s = await api('/api/hub/inbox/shadow');
      const unknownCreators = Object.entries(s.creators).filter(([, c]) => c.audience !== 'general');
      shadowBox.replaceChildren(card('Shadow run', 'pulse', null,
        h('p', null, `${num(s.entries)} drops seen${s.first ? ` since ${new Date(s.first).toLocaleString()}` : ''}: ` +
          `${num(s.audience.general)} general, ${num(s.audience.unknown)} unclassified, ${num(s.audience.adult)} 18+, ${num(s.duplicates)} duplicates.`),
        h('p', { class: 'muted' }, 'Would deliver: ' + (Object.entries(s.wouldDeliver).map(([k, v]) => `${INBOX_DEST_LABEL[k] || k} ${num(v)}`).join(', ') || 'nothing')),
        unknownCreators.length ? h('p', { class: 'muted' }, `${num(unknownCreators.length)} creator(s) would wait for a classification: ` +
          unknownCreators.slice(0, 30).map(([u, c]) => `@${u} (${c.media})`).join(', ')) : null));
    }

    async function fill() {
      try {
        const d = await api('/api/hub/inbox?limit=1');
        state.inbox = d;
        updateNav();
        const c = d.counts || {};
        head.replaceChildren(
          modeNote(d) || '',
          h('p', null, `${num(c.held || 0)} waiting for a decision, ${num(c.ready || 0)} general but not sent, ${num(c.delivered || 0)} delivered, ${num(c.duplicate || 0)} duplicates. `, lastRun(d.lastRun)),
          d.mode === 'off' ? '' : h('div', { class: 'toolbar' }, h('button', { class: 'btn small ghost', type: 'button', onclick: async () => {
            try { await post('/api/hub/inbox/run'); fill(); } catch (e) { toast(e.message); }
          } }, 'Check the drop folder now')));
        settingsCard(d);
        if (d.mode === 'shadow') await fillShadow(); else shadowBox.replaceChildren();
        await fillWaiting(d);
        await fillDone();
      } catch (e) {
        head.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }
    fill();
    return [
      h('h1', null, 'Inbox'),
      h('p', { class: 'lead' }, 'What the Instagram app saved. Classify a creator once; their items then go to the apps you switched on.'),
      head, shadowBox, waitingBox, settingsBox, doneBox,
    ];
  }

  // --- Duplicates ----------------------------------------------------------
  // The scan reads Grabbit's folders and the apps' media folders (never
  // writing to them) and lists files with the same bytes. Nothing is deleted
  // here: a group can only be marked known/OK.
  function viewDuplicates() {
    const scanBox = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const groupBox = h('div', null);
    const which = h('select', { class: 'field', 'aria-label': 'Which groups' },
      h('option', { value: 'open' }, 'Open groups'),
      h('option', { value: 'acked' }, 'Marked known/OK'),
      h('option', { value: 'all' }, 'All groups'));
    const SIZE = 25;
    let page = 0;
    let poll;

    async function scanAction(action) {
      try {
        await jsonPost('/api/hub/dupes/scan', { action });
        fill();
      } catch (e) { toast(e.message); }
    }
    async function ack(g) {
      const note = prompt(`Mark these ${g.files} copies as known/OK? Nothing is deleted. A note (optional):`, '');
      if (note === null) return;
      try {
        await jsonPost(`/api/hub/dupes/${g.sha256}/ack`, { note });
        toast('Marked known/OK. A new copy opens the group again.');
        fill();
      } catch (e) { toast(e.message); }
    }
    async function removeOne(m) {
      if (!confirm(`Move this copy to the trash?\n\n${m.rel}\n\nThe other copy stays. You can restore it for 30 days.`)) return;
      try {
        await jsonPost('/api/hub/dupes/remove', { id: m.id });
        toast('Moved to the trash.');
        fill();
      } catch (e) { toast(e.message); }
    }
    async function removeGroup(g) {
      if (!confirm(`Move the ${g.removable} extra ${g.removable === 1 ? 'copy' : 'copies'} of this group to the trash? The copy marked Keep stays. You can restore for 30 days.`)) return;
      try {
        const r = await jsonPost('/api/hub/dupes/remove-all', { sha256: g.sha256, confirm: true });
        toast(r.failed.length ? `${r.files} moved, ${r.failed.length} refused: ${r.failed[0].error}` : `${r.files} moved to the trash.`);
        fill();
      } catch (e) { toast(e.message); }
    }
    async function removeAll() {
      try {
        const p = await jsonPost('/api/hub/dupes/remove-all', {});
        if (!p.files) return toast('No extra copy can be removed. The rest sit in app folders.');
        if (!confirm(`Move ${p.files} extra copies in ${p.groups} groups (${bytes(p.bytes)}) to the trash?\n\nOne copy of each group stays: the one an app reads, else the one linked to an item, else the oldest. Groups marked known/OK are left alone. You can restore for 30 days.`)) return;
        removeAllBtn.disabled = true;
        removeAllBtn.textContent = 'Removing ...';
        const r = await jsonPost('/api/hub/dupes/remove-all', { confirm: true, expect: { files: p.files, bytes: p.bytes, fingerprint: p.fingerprint } });
        toast(`${r.files} copies (${bytes(r.bytes)}) moved to the trash${r.failed.length ? `; ${r.failed.length} refused (${r.failed[0].error})` : ''}.`);
      } catch (e) { toast(e.message); }
      removeAllBtn.disabled = false;
      removeAllBtn.textContent = 'Remove all extra copies';
      fill();
    }
    const removeAllBtn = h('button', { class: 'btn small ghost danger', type: 'button', onclick: removeAll }, 'Remove all extra copies');
    const trashBox = h('div', null);
    async function fillTrash() {
      try {
        const t = await api('/api/hub/dupes/trash');
        if (!t.items.length) return trashBox.replaceChildren(h('p', { class: 'empty' }, 'The trash is empty.'));
        trashBox.replaceChildren(
          h('p', { class: 'note' }, `${num(t.items.length)} copies, ${bytes(t.bytes)}. Each is deleted for good 30 days after it was removed.`),
          h('ul', { class: 'rows' }, t.items.map((x) => h('li', null,
            h('div', null, h('b', null, x.rootLabel), h('span', { class: 'muted' }, ` · ${bytes(x.bytes)} · removed ${ago(x.at)}, deleted ${new Date(x.purgeAt).toLocaleDateString()}`)),
            h('div', { class: 'break mono' }, x.rel),
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => restore(x) }, 'Restore')))));
      } catch (e) { trashBox.replaceChildren(h('p', { class: 'empty' }, e.message)); }
    }
    async function restore(x) {
      try {
        await jsonPost(`/api/hub/dupes/trash/${x.id}/restore`, {});
        toast('Restored. The scan reads it again.');
        fill();
      } catch (e) { toast(e.message); }
    }
    async function unack(g) {
      try {
        await jsonPost(`/api/hub/dupes/${g.sha256}/unack`, {});
        fill();
      } catch (e) { toast(e.message); }
    }

    function scanView(s) {
      if (s.state === 'off') return [h('p', { class: 'empty' }, `The scan is switched off on this server (${s.reason}).`)];
      const t = s.totals || {};
      const pct = t.bytes ? Math.floor((100 * (t.hashedBytes || 0)) / t.bytes) : 0;
      const label = s.state === 'running'
        ? (s.phase === 'walking' ? 'Listing files' : s.phase === 'hashing' ? 'Reading files' : s.phase === 'waiting' ? 'Up to date; checks again later' : 'Running')
        : s.state === 'paused' ? 'Paused' : 'Not started';
      return [
        h('div', { class: 'toolbar' },
          h('b', null, label),
          s.state === 'running'
            ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => scanAction('pause') }, 'Pause')
            : h('button', { class: 'btn small', type: 'button', onclick: () => scanAction('start') }, s.state === 'paused' ? 'Resume' : 'Start scan'),
          h('span', { class: 'muted' }, `${num(t.hashed)} of ${num(t.files)} files read (${bytes(t.hashedBytes || 0)} of ${bytes(t.bytes || 0)}, ${pct}%)`),
          s.lastPassAt ? h('span', { class: 'muted' }, `last full pass ${ago(s.lastPassAt)}`) : null),
        s.current && s.current.rel ? h('p', { class: 'note' }, `Now: ${s.current.rel}`) : null,
        s.lastError ? h('p', { class: 'err' }, s.lastError) : null,
        h('div', { class: 'scroll-x' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Folder'), h('th', null, 'Belongs to'), h('th', { class: 'num' }, 'Files'), h('th', { class: 'num' }, 'Read'), h('th', { class: 'num' }, 'Linked to an item'), h('th', { class: 'num' }, 'Errors'))),
          h('tbody', null, (s.roots || []).map((r) => h('tr', null,
            h('td', null, r.label, h('div', { class: 'muted' }, r.path)),
            h('td', { class: 'muted' }, r.owner === 'app' ? `${r.app} (read only)` : r.app ? `Grabbit, for ${r.app}` : 'Grabbit'),
            h('td', { class: 'num' }, num(r.files)),
            h('td', { class: 'num' }, num(r.hashed)),
            h('td', { class: 'num' }, num(r.linked), r.ambiguous ? h('div', { class: 'muted' }, `${num(r.ambiguous)} ambiguous`) : null),
            h('td', { class: 'num' }, num(r.errors))))))),
        h('p', { class: 'note' }, `Reads at most ${s.mbPerSec} MB/s, one file at a time. A file is read again only when its size, date or inode changes. Pausing stops within a second; the scan resumes after a restart only if it was running.`),
      ];
    }

    // One copy: where it is, then what Grabbit knows about it. A list, not a
    // table: long file paths must wrap on a phone.
    function memberRow(m, groupAdult = false) {
      const who = m.item_id
        ? [m.creator ? h('b', null, m.creator) : null, m.title ? ` ${m.title}` : null, m.site ? h('span', { class: 'muted' }, ` · ${m.site}`) : null, ' ', m.audience ? audienceChip(m.audience) : null]
        : h('span', { class: 'muted' }, m.link === 'ambiguous' ? 'Not linked: this file name does not identify one item copy' : 'Not linked to an item');
      const ext = ((/\.([a-z0-9]+)$/i.exec(m.rel) || [])[1] || '').toLowerCase();
      const src = `/api/hub/dupes/file/${m.id}${groupAdult || m.audience === 'adult' || m.adultFolder || m.mixedFolder ? '?adult=1' : ''}`;
      const preview = ['mp4', 'm4v', 'mov', 'webm', 'mkv'].includes(ext)
        ? h('video', { class: 'dupe-preview', src: `${src}#t=0.1`, controls: true, preload: 'metadata', muted: true, playsinline: true })
        : ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'].includes(ext)
          ? h('img', { class: 'dupe-preview', src, loading: 'lazy', alt: '' })
          : ['mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav'].includes(ext)
            ? h('audio', { class: 'dupe-audio', src, controls: true, preload: 'none' })
            : null;
      return h('li', { class: `dupe-member${m.suggested ? ' dupe-extra' : ''}` },
        preview,
        h('div', null, h('b', null, m.rootLabel), m.adultFolder ? h('span', { class: 'chip adult' }, '18+') : null,
          m.mtime_ms ? h('span', { class: 'muted' }, ` · ${new Date(m.mtime_ms).toLocaleDateString()}`) : null),
        h('div', { class: 'break mono' }, m.rel),
        h('div', null, who),
        h('div', { class: 'toolbar dupe-actions' },
          m.keep ? h('span', { class: 'chip keep' }, 'Keep') : null,
          m.removable
            ? h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => removeOne(m) }, 'Remove')
            : null,
          m.why && !m.keep ? h('span', { class: 'muted' }, m.why) : null));
    }

    // The scan poll refreshes only the scan box and the summary line. The
    // list is rebuilt when the owner acts, never under them: a rebuild
    // reloads every video preview. A changed list is offered with a button.
    const groupHead = h('div', null);
    let shownSig = '';
    const sigOf = (d) => JSON.stringify([d.total, d.items.map((g) => [g.sha256, Boolean(g.ack && g.ack.current), g.members.map((m) => m.id)])]);

    let seq = 0;
    async function fill(opts = {}) {
      clearTimeout(poll);
      const mine = ++seq;
      try {
        const d = await api(`/api/hub/dupes?state=${which.value}&limit=${SIZE}&offset=${page * SIZE}`);
        if (mine !== seq) return; // a newer fill owns the view
        scanBox.replaceChildren(...scanView(d.scan).filter(Boolean));
        const sig = sigOf(d);
        const keepList = opts.poll && shownSig;
        removeAllBtn.hidden = !d.canRemove;
        if (!keepList && d.canRemove) fillTrash();
        groupHead.replaceChildren(h('p', { class: 'note' },
          `${num(d.groups)} groups of identical files in all; ${bytes(d.openBytes)} in extra copies across the open ones.`),
        keepList && sig !== shownSig
          ? h('p', { class: 'note' }, 'The scan changed this list. ',
            h('button', { class: 'btn small', type: 'button', onclick: () => fill() }, 'Show the new list'))
          : '');
        if (keepList) {
          // Leave the rendered groups alone.
        } else if (!d.items.length) {
          shownSig = sig;
          groupBox.replaceChildren(h('p', { class: 'empty' }, d.scan.totals && d.scan.totals.files ? 'No group in this list.' : 'Nothing read yet. Start the scan above.'));
        } else {
          shownSig = sig;
          groupBox.replaceChildren(...d.items.map((g) => h('div', { class: 'dupe-group' },
            h('div', { class: 'toolbar' },
              h('b', null, `${g.files} copies, ${bytes(g.bytes)} each`),
              h('span', { class: 'muted mono' }, g.sha256.slice(0, 16)),
              g.crossesAudience ? h('span', { class: 'chip adult' }, 'In an 18+ folder and a general app') : null,
              g.ack && g.ack.current
                ? [h('span', { class: 'chip' }, `Known/OK ${ago(g.ack.at)}${g.ack.note ? `: ${g.ack.note}` : ''}`),
                  h('button', { class: 'btn small ghost', type: 'button', onclick: () => unack(g) }, 'Open again')]
                : [g.ack ? h('span', { class: 'muted' }, 'Changed since it was marked') : null,
                  h('button', { class: 'btn small ghost', type: 'button', onclick: () => ack(g) }, 'Mark known/OK')],
              g.removable && !(g.ack && g.ack.current)
                ? h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => removeGroup(g) }, `Remove ${g.removable} extra`)
                : null),
            h('ul', { class: 'rows dupe-grid' }, g.members.map((m) => memberRow(m, g.members.some((x) => x.audience === 'adult' || x.adultFolder || x.mixedFolder)))))),
          pager(page, d.total, SIZE, (n) => { page = n; fill(); }) || '');
        }
        if (d.scan.state === 'running' && location.hash.startsWith('#/duplicates')) poll = setTimeout(() => fill({ poll: true }), 4000);
      } catch (e) {
        scanBox.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }
    which.addEventListener('change', () => { page = 0; fill(); });
    fill();
    return [
      h('h1', null, 'Duplicates'),
      h('p', { class: 'lead' }, 'Files with exactly the same bytes, in Grabbit\'s folders and the apps\' media folders.'),
      h('p', { class: 'note' }, 'Remove moves a copy to Grabbit\'s trash; it can be restored for 30 days and is deleted after that. Only copies in Grabbit\'s own folders, or in an app\'s import folder when the app\'s library already has the same bytes, can be removed. Copies an app reads stay, and so does the last copy linked to an item. All copies in a group have exactly the same bytes, so the quality is the same; the one marked Keep is the one an app reads, else the one linked to an item, else the oldest. A file is linked to an item only when exactly one item was saved under that file name.'),
      card('Scan', 'pulse', null, scanBox),
      card('Identical files', 'dupes', null, h('div', { class: 'toolbar' }, which, removeAllBtn), groupHead, groupBox),
      card('Trash', 'dupes', null, trashBox),
    ];
  }

  // --- Metadata & tags -------------------------------------------------------
  // 3.1 P7 workbench: a triage queue over the existing metadata backend
  // (public/hub/metadata.js shapes it; loading and writes stay here). The
  // source's title, creator, caption and tags stay as they came; the owner's
  // title, creator and tags sit beside them. None of it changes an item's
  // audience. The page shows one audience at a time and opens on General, so
  // an 18+ title, thumbnail or tag appears only after the owner explicitly
  // picks that audience; counts and the tag cloud are scoped the same way.
  const TAG_ORIGIN_LABEL = { site: 'from the site', category: 'site category', caption: 'from the caption', user: 'your tag' };
  // One chip per tag. Its colour says where it came from; a tag the site and
  // the caption both have shows once, as the site's. Only your own tags can
  // be removed.
  function tagChips(tags, onRemove) {
    const chips = (tags.all || []).map((t) => {
      const k = t.kind === 'category' ? 'category' : t.origins.includes('site') ? 'site' : t.origins.includes('caption') ? 'caption' : 'user';
      const title = t.origins.map((o) => (t.kind === 'category' ? TAG_ORIGIN_LABEL.category : TAG_ORIGIN_LABEL[o])).join(', ');
      return h('span', { class: `chip t-${k}`, title },
        k === 'category' ? t.label : `#${t.label}`,
        k === 'user' && onRemove ? h('button', { class: 'x', type: 'button', 'aria-label': `Remove ${t.label}`, onclick: () => onRemove(t.label) }, '×') : null);
    });
    return chips.length ? h('div', { class: 'chips' }, chips) : h('span', { class: 'muted' }, 'No tags');
  }

  function viewMetadata(params) {
    const SIZE = 50;
    const startTag = (params && params.get && params.get('tag')) || '';
    let filter = startTag ? 'all' : 'needs-tags';
    let mode = 'queue';
    let page = 0;
    let timer;
    let lastCounts = null;
    let lastItems = [];
    let lastTotal = 0;
    // Dismissed suggestions live in memory only: labelled session-only in
    // the UI, gone on reload, never sent anywhere.
    const dismissed = new Map();
    const dismissedFor = (it) => dismissed.get(it.id) || null;
    const picked = new Set();

    const q = h('input', { class: 'field', type: 'search', placeholder: 'Search title, creator, caption, file name', 'aria-label': 'Search' });
    const tag = h('input', { class: 'field', type: 'search', placeholder: 'Tag', 'aria-label': 'Tag', value: startTag });
    const origin = h('select', { class: 'field', 'aria-label': 'Tag origin' },
      h('option', { value: 'any' }, 'Any origin'), h('option', { value: 'source' }, 'From the source'),
      h('option', { value: 'site' }, 'From the site'), h('option', { value: 'caption' }, 'From the caption'),
      h('option', { value: 'user' }, 'Your tags'));
    // One audience at a time, General first: there is deliberately no
    // "any audience" choice mixing 18+ rows into the general queue.
    const aud = h('select', { class: 'field', 'aria-label': 'Audience' },
      h('option', { value: 'general' }, 'General'), h('option', { value: 'adult' }, '18+'),
      h('option', { value: 'unknown' }, 'Unclassified'));
    const advance = h('input', { type: 'checkbox', checked: true });
    const chipsBox = h('div', { class: 'meta-chips', role: 'group', 'aria-label': 'Triage filters' });
    const countsBox = h('div', null);
    const cloud = h('div', null);
    const similarBox = h('div', null);
    const listBox = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const detail = h('div', null);
    const modeBox = h('div', { class: 'meta-modes', role: 'group', 'aria-label': 'List mode' });

    const audienceLabel = () => (aud.value === 'adult' ? '18+' : aud.value === 'unknown' ? 'Unclassified' : 'General');
    const query = () => {
      const p = new URLSearchParams({
        q: q.value, tag: tag.value, origin: origin.value, audience: META.audienceScope(aud.value),
        ...META.filterParams(filter),
      });
      return p.toString();
    };

    function renderChips() {
      chipsBox.replaceChildren(...META.filterChips(lastCounts, lastItems, dismissedFor).map((c) =>
        h('button', {
          class: `chip pick meta-chip${filter === c.id ? ' on' : ''}`, type: 'button',
          'aria-pressed': String(filter === c.id),
          title: c.scope === 'loaded'
            ? 'Suggestions are derived in your browser, so this counts only the loaded window, not every item.'
            : `Server count for the ${audienceLabel()} audience.`,
          onclick: () => { filter = c.id; page = 0; renderChips(); fill(); },
        }, c.label, c.countLabel ? h('span', { class: 'muted' }, ` · ${c.countLabel}`) : null)));
      modeBox.replaceChildren(...[['queue', 'Triage queue'], ['table', 'Table']].map(([id, label]) =>
        h('button', {
          class: `chip pick${mode === id ? ' on' : ''}`, type: 'button', 'aria-pressed': String(mode === id),
          onclick: () => { mode = id; renderChips(); renderList(); },
        }, label)));
    }

    function renderCounts() {
      const c = lastCounts || {};
      const row = (label, value) => h('li', null, label,
        h('span', { class: 'v' }, value == null ? '—' : num(value)));
      countsBox.replaceChildren(
        h('p', { class: 'note' }, `Server counts for the ${audienceLabel()} audience only.`),
        h('ul', { class: 'rows' },
          row('Items', c.items),
          row('Needs tags (no tag of yours yet)', c.needsUserTags),
          row('Needs caption', c.needsCaption),
          row('With a caption from the source', c.withCaption),
          row('With tags from the site', c.withSiteTags),
          row('With hashtags from the caption', c.withCaptionTags),
          row('With your tags', c.withUserTags),
          row('Edited by you', c.edited)));
    }

    // One tag write through the existing endpoint. Honest states: the row
    // says Saving / Saved / the server's error, the typed input is kept on
    // error and cleared only after a save the server confirmed.
    async function changeTags(ids, add, remove, opts = {}) {
      const status = opts.status || null;
      if (status) status.textContent = 'Saving ...';
      try {
        const r = await jsonPost('/api/hub/meta/tags', { ids, add, remove });
        const a = r.added ? r.added.changed.length : 0;
        const rm = r.removed ? r.removed.changed.length : 0;
        const skipped = [...(r.added ? r.added.skipped : []), ...(r.removed ? r.removed.skipped : [])];
        const msg = `${add.length ? `Tagged ${num(a)} item(s). ` : ''}${remove.length ? `Removed from ${num(rm)} item(s). ` : ''}${skipped.length ? `${skipped.length} skipped (${[...new Set(skipped.map((x) => x.reason))].join('; ')}).` : ''}`;
        toast(msg);
        if (status) status.textContent = skipped.length ? msg : 'Saved.';
        if (opts.input) opts.input.value = '';
        const beforeIds = lastItems.map((it) => it.id);
        await fill();
        if (detail.dataset.id) openItem(Number(detail.dataset.id));
        if (advance.checked && opts.focusFrom != null) {
          const next = META.nextRowId(beforeIds, opts.focusFrom);
          const el = next != null
            ? listBox.querySelector(`[data-meta-row="${next}"]`)
            : listBox.querySelector('[data-meta-row]');
          if (el) el.focus();
        }
        return true;
      } catch (e) {
        toast(e.message);
        if (status) status.textContent = `Not saved: ${e.message} Your input is kept.`;
        return false;
      }
    }

    async function openItem(id) {
      detail.dataset.id = String(id);
      try {
        const { item: it } = await api(`/api/hub/meta/${id}`);
        if (!META.visibleInAudience(it, aud.value)) {
          detail.replaceChildren(h('p', { class: 'empty' },
            `That item is not in the ${audienceLabel()} audience, so it is not shown here. Pick its audience above to edit it.`));
          return;
        }
        const title = h('input', { class: 'field', value: it.title || '', 'aria-label': 'Title' });
        const creator = h('input', { class: 'field', value: it.creator || '', 'aria-label': 'Creator' });
        const newTag = h('input', { class: 'field', placeholder: 'Add your tags (space or comma separated)', 'aria-label': 'New tags' });
        const status = h('span', { class: 'muted', role: 'status' });
        const save = async () => {
          status.textContent = 'Saving ...';
          try {
            const r = await jsonPost(`/api/hub/meta/${id}`, { title: title.value, creator: creator.value });
            toast(r.changed.length ? `Saved ${r.changed.join(' and ')}.` : 'Nothing changed.');
            status.textContent = r.changed.length ? 'Saved.' : 'Nothing changed.';
            fill();
            openItem(id);
          } catch (e) { toast(e.message); status.textContent = `Not saved: ${e.message} Your input is kept.`; }
        };
        detail.replaceChildren(h('div', { class: 'meta-edit' }, card(`Item ${it.id}`, 'tags', null,
          h('div', { class: 'toolbar' }, audienceChip(it.audience), it.site ? h('span', { class: 'chip' }, it.site) : null,
            webHref(it.sourceUrl) ? h('a', { href: webHref(it.sourceUrl), target: '_blank', rel: 'noopener noreferrer' }, 'Source page') : null,
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => { detail.replaceChildren(); delete detail.dataset.id; } }, 'Close')),
          h('label', { class: 'lbl' }, 'Title (full title, site ID included)', it.edited.title ? h('span', { class: 'muted' }, ` (source: ${it.source.title || 'none'})`) : null), title,
          h('label', { class: 'lbl' }, 'Creator', it.edited.creator ? h('span', { class: 'muted' }, ` (source: ${it.source.creator || 'none'})`) : null), creator,
          h('div', { class: 'toolbar' }, h('button', { class: 'btn small', type: 'button', onclick: save }, 'Save'), status,
            h('span', { class: 'muted' }, 'Empty a field to show the source value again. This never changes who may see the item.')),
          h('h3', null, 'Tags'),
          tagChips(it.tags, (label) => changeTags([id], [], [label], { status })),
          h('div', { class: 'toolbar' }, newTag,
            h('button', { class: 'btn small', type: 'button', onclick: () => { const l = splitTags(newTag.value); if (l.length) changeTags([id], l, [], { status, input: newTag }); } }, 'Add')),
          h('h3', null, 'Caption from the source'),
          it.description ? h('p', { class: 'caption' }, it.description) : h('p', { class: 'muted' }, 'The source gave no caption.'),
          h('p', { class: 'note' }, 'The caption cannot be edited here: there is no caption-edit endpoint, so the source caption is kept as it came.'),
          it.raw ? h('details', null, h('summary', null, `Raw source record${it.extractor ? ` (${it.extractor})` : ''}`), h('pre', { class: 'raw' }, JSON.stringify(it.raw, null, 2))) : null,
          it.edits.length ? h('details', null, h('summary', null, `Change log (${it.edits.length})`),
            h('ul', { class: 'rows' }, it.edits.map((e) => h('li', null, `${e.field.replace('_', ' ')}: ${e.old_value || '—'} → ${e.new_value || '—'}`, h('span', { class: 'v' }, ago(e.at)))))) : null)));
        detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) { toast(e.message); }
    }

    async function fillCloud() {
      try {
        const d = await api(`/api/hub/meta/tags?origin=${origin.value === 'any' ? 'any' : origin.value}&limit=60&audience=${META.audienceScope(aud.value)}`);
        if (!d.tags.length) {
          cloud.replaceChildren(h('p', { class: 'empty' }, `No tags in the ${audienceLabel()} audience yet. New downloads bring the source's tags along.`));
          similarBox.replaceChildren();
          return;
        }
        const cloudGroups = META.cloudGroups(d.tags).filter((g) => g.tags.length).map((g) =>
          h('div', { class: 'meta-cloud-group' }, h('h3', null, g.label),
            h('div', { class: 'chips' }, g.tags.map((t) => h('button', {
              class: `chip pick${tag.value && t.norm === tag.value.replace(/^#/, '').toLowerCase() ? ' on' : ''}`,
              type: 'button', title: t.origins.map((o) => TAG_ORIGIN_LABEL[o]).join(', '),
              onclick: () => { tag.value = tag.value === t.norm ? '' : t.norm; page = 0; fill(); fillCloud(); },
            }, `#${t.label} `, h('span', { class: 'muted' }, num(t.items)))))));
        cloud.replaceChildren(...cloudGroups);
        const pairs = META.similarTags(d.tags);
        similarBox.replaceChildren(pairs.length
          ? h('div', null, h('h3', null, 'Similar tags (display only)'),
            h('ul', { class: 'rows' }, pairs.map((p) => h('li', null,
              `#${p.a.label} ~ #${p.b.label}`, h('span', { class: 'v' }, p.reason)))),
            h('p', { class: 'note' }, 'Not merged from here: there is no tag-merge endpoint, and site/caption tags cannot be rewritten. Add your preferred spelling as your tag on the items you triage.'))
          : h('p', { class: 'note' }, 'No similar-tag pairs in this cloud.'));
      } catch (e) { cloud.replaceChildren(h('p', { class: 'empty' }, e.message)); }
    }

    function queueRow(it) {
      const status = h('span', { class: 'muted meta-status', role: 'status' });
      const shown = META.displayTitle(it.title || it.filename || it.key || '');
      const groups = META.tagGroups(it);
      const sourceTags = [...groups.site, ...groups.caption, ...groups.categories];
      const sugg = META.suggestions(it, dismissedFor(it));
      const addInput = h('input', {
        class: 'field meta-add', placeholder: 'Add your tag…', 'aria-label': `Add a tag to ${shown.display || it.id}`,
        onkeydown: (e) => {
          if (e.key !== 'Enter') return;
          const l = splitTags(addInput.value);
          if (l.length) changeTags([it.id], l, [], { status, input: addInput, focusFrom: it.id });
        },
      });
      const thumbBase = META.thumbUrl(it);
      const thumb = thumbBase ? adultParam(thumbBase) : null;
      const row = h('article', {
        class: 'meta-row', tabindex: '-1', 'data-meta-row': String(it.id),
        'aria-label': shown.display || `Item ${it.id}`,
        onkeydown: (e) => {
          if (e.target !== row) return;
          const k = e.key.toLowerCase();
          if (k === 'a' && sugg.length) changeTags([it.id], sugg.map((s) => s.label), [], { status, focusFrom: it.id });
          else if (k === 's') {
            const next = META.nextRowId(lastItems.map((x) => x.id), it.id);
            const el = next != null && listBox.querySelector(`[data-meta-row="${next}"]`);
            if (el) el.focus();
          } else if (k === 't') addInput.focus();
        },
      },
      thumb
        ? h('img', {
          class: 'meta-thumb', src: thumb, alt: '', loading: 'lazy', 'data-media-bg': '1',
          onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'meta-thumb meta-thumb-empty' }, it.site || it.kind || '')),
        })
        : h('div', { class: 'meta-thumb meta-thumb-empty' }, it.site || it.kind || ''),
      h('div', { class: 'meta-grow' },
        h('div', { class: 'meta-title', title: shown.full || undefined },
          shown.display || h('span', { class: 'muted' }, it.filename || it.key),
          it.edited.title ? h('span', { class: 'chip' }, 'edited') : null,
          shown.hiddenId ? h('span', { class: 'chip', title: `Full title: ${shown.full}` }, 'site ID hidden') : null),
        h('div', { class: 'muted meta-sub' },
          [it.creator, it.site, it.kind].filter(Boolean).join(' · '), ' ', audienceChip(it.audience),
          it.edited.creator ? h('span', { class: 'chip' }, 'creator edited') : null),
        it.caption
          ? h('p', { class: 'meta-caption' }, META.captionExcerpt(it.caption))
          : h('p', { class: 'muted meta-caption' }, 'No caption from the source.'),
        groups.user.length
          ? h('div', { class: 'chips' }, groups.user.map((t) => h('span', { class: 'chip t-user', title: 'your tag' },
            `#${t.label}`,
            h('button', { class: 'x', type: 'button', 'aria-label': `Remove ${t.label}`, onclick: () => changeTags([it.id], [], [t.label], { status, focusFrom: it.id }) }, '×'))))
          : h('span', { class: 'muted' }, 'No tags of yours yet.'),
        sourceTags.length
          ? h('details', { class: 'meta-source-tags' },
            h('summary', null, `Site & hashtag tags (${sourceTags.length})`),
            tagChips({ all: sourceTags }, null))
          : null,
        sugg.length
          ? h('div', { class: 'meta-sugg' },
            h('span', { class: 'muted' }, 'Suggestions: '),
            sugg.map((s) => h('span', { class: 'meta-sugg-one' },
              h('button', {
                class: 'chip pick t-sugg', type: 'button', title: `Add as your tag (${s.from})`,
                onclick: () => changeTags([it.id], [s.label], [], { status, focusFrom: it.id }),
              }, `+ #${s.label}`),
              h('button', {
                class: 'chip pick meta-dismiss', type: 'button',
                'aria-label': `Dismiss suggestion ${s.label} for this session`,
                title: 'Dismiss for this session only (not saved)',
                onclick: () => {
                  if (!dismissed.has(it.id)) dismissed.set(it.id, new Set());
                  dismissed.get(it.id).add(s.norm);
                  renderChips();
                  renderList();
                },
              }, '×'))),
            sugg.length > 1
              ? h('button', { class: 'btn small', type: 'button', onclick: () => changeTags([it.id], sugg.map((s) => s.label), [], { status, focusFrom: it.id }) }, 'Accept all')
              : null)
          : null,
        h('div', { class: 'toolbar meta-row-tools' }, addInput,
          h('button', { class: 'btn small', type: 'button', onclick: () => { const l = splitTags(addInput.value); if (l.length) changeTags([it.id], l, [], { status, input: addInput, focusFrom: it.id }); } }, 'Add'),
          h('button', { class: 'btn small ghost', type: 'button', onclick: () => openItem(it.id) }, 'Edit'),
          status)));
      return row;
    }

    function renderList() {
      const shownItems = filter === 'has-suggestions'
        ? lastItems.filter((it) => META.matchesFilter(it, filter, dismissedFor(it)))
        : lastItems;
      const windowNote = filter === 'has-suggestions'
        ? `${num(shownItems.length)} with suggestions in this loaded window of ${num(lastItems.length)} `
          + `(server total for the search: ${num(lastTotal)}; suggestions are derived in your browser, so there is no server total for them).`
        : `Showing ${num(shownItems.length)} of ${num(lastTotal)} items, page ${page + 1} (server-paged, ${SIZE} at a time).`;
      if (mode === 'table') {
        const bulkTag = h('input', { class: 'field', placeholder: 'Tags for the ticked items', 'aria-label': 'Tags for the ticked items' });
        const all = h('input', {
          type: 'checkbox', 'aria-label': 'Select every item on this page',
          onchange: (e) => {
            for (const it of shownItems) { if (e.target.checked) picked.add(it.id); else picked.delete(it.id); }
            renderList();
          },
        });
        listBox.replaceChildren(
          h('p', { class: 'note' }, windowNote),
          h('div', { class: 'toolbar' },
            h('b', null, `${num(lastTotal)} items`),
            bulkTag,
            h('button', { class: 'btn small', type: 'button', onclick: () => { const l = splitTags(bulkTag.value); if (!picked.size) return toast('Tick the items first'); if (l.length) changeTags([...picked], l, [], { input: bulkTag }); } }, `Add to ${picked.size}`),
            h('button', { class: 'btn small ghost', type: 'button', onclick: () => { const l = splitTags(bulkTag.value); if (!picked.size) return toast('Tick the items first'); if (l.length) changeTags([...picked], [], l, { input: bulkTag }); } }, `Remove from ${picked.size}`)),
          shownItems.length ? h('div', { class: 'scroll-x' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, all), h('th', null, 'Title'), h('th', null, 'Creator'), h('th', null, 'Tags'), h('th', null, ''))),
            h('tbody', null, shownItems.map((it) => {
              const shown = META.displayTitle(it.title || '');
              return h('tr', { 'data-meta-row': String(it.id) },
                h('td', null, h('input', { type: 'checkbox', 'aria-label': `Select item ${it.id}`, checked: picked.has(it.id), onchange: (e) => { if (e.target.checked) picked.add(it.id); else picked.delete(it.id); } })),
                h('td', null, h('span', { title: shown.full || undefined }, shown.display || it.filename || it.key),
                  it.edited.title ? h('span', { class: 'chip' }, 'edited') : null,
                  h('div', { class: 'muted' }, [it.site, it.kind].filter(Boolean).join(' · '), ' ', audienceChip(it.audience))),
                h('td', null, it.creator || '', it.edited.creator ? h('span', { class: 'chip' }, 'edited') : null),
                h('td', null, tagChips(it.tags, (label) => changeTags([it.id], [], [label]))),
                h('td', null, h('button', { class: 'btn small ghost', type: 'button', onclick: () => openItem(it.id) }, 'Edit')));
            })))) : h('p', { class: 'empty' }, 'No item matches.'),
          pager(page, lastTotal, SIZE, (n) => { page = n; fill(); }) || '');
        return;
      }
      listBox.replaceChildren(
        h('p', { class: 'note' }, windowNote),
        h('p', { class: 'note' }, 'Suggestions come from caption hashtags and site/hashtag tags already on the item; '
          + 'nothing is applied until you click. Dismissing a suggestion lasts this session only. '
          + 'Keyboard on a focused row: A accept suggestions, S skip, T add tag.'),
        shownItems.length
          ? h('div', { class: 'meta-queue' }, shownItems.map(queueRow))
          : h('p', { class: 'empty' }, filter === 'has-suggestions'
            ? 'No suggestions in this loaded window. Page on, or pick another filter.'
            : 'No item matches.'),
        pager(page, lastTotal, SIZE, (n) => { page = n; fill(); }) || '');
    }

    async function fill() {
      try {
        const d = await api(`/api/hub/meta?${query()}&limit=${SIZE}&offset=${page * SIZE}`);
        lastCounts = d.counts || null;
        lastTotal = Number(d.total) || 0;
        // Defence in depth behind the server filter: a row from another
        // audience is dropped here, never rendered in this view.
        lastItems = (d.items || []).filter((it) => META.visibleInAudience(it, aud.value));
        renderChips();
        renderCounts();
        renderList();
      } catch (e) {
        listBox.replaceChildren(h('p', { class: 'empty' }, e.message));
      }
    }

    // Bulk creator rename: pick a creator as shown, give the new name, confirm
    // the count. Profile merges stay on the Profiles page. Picker and rename
    // share the picked audience: only that audience's items are renamed.
    function renameCard() {
      const from = h('input', { class: 'field', type: 'search', placeholder: 'Find a creator', 'aria-label': 'Creator to rename' });
      const to = h('input', { class: 'field', placeholder: 'New creator name', 'aria-label': 'New creator name' });
      const box = h('div', null);
      let chosen = null;
      let t2;
      async function find() {
        if (!from.value.trim()) return box.replaceChildren();
        try {
          const d = await api(`/api/hub/meta/creators?q=${encodeURIComponent(from.value)}&limit=20&audience=${META.audienceScope(aud.value)}`);
          box.replaceChildren(d.creators.length ? h('div', { class: 'chips' }, d.creators.map((c) => h('button', { class: `chip pick${chosen && chosen.creator === c.creator ? ' on' : ''}`, type: 'button', onclick: () => { chosen = c; find(); } }, `${c.creator} `, h('span', { class: 'muted' }, num(c.items))))) : h('p', { class: 'empty' }, 'No creator matches.'));
        } catch (e) { box.replaceChildren(h('p', { class: 'empty' }, e.message)); }
      }
      async function go() {
        if (!chosen) return toast('Pick a creator first');
        if (!to.value.trim()) return toast('Give the new name');
        if (!confirm(`Show all ${num(chosen.items)} ${audienceLabel()} items of "${chosen.creator}" under "${to.value.trim()}"? The source names are kept and this can be undone the same way. It does not change who may see the items.`)) return;
        try {
          const r = await jsonPost('/api/hub/meta/creator-rename', { from: chosen.creator, to: to.value.trim(), expected: chosen.items, audience: META.audienceScope(aud.value) });
          toast(`${num(r.changed)} item(s) renamed.`);
          chosen = null;
          from.value = '';
          to.value = '';
          box.replaceChildren();
          fill();
        } catch (e) { toast(e.message); }
      }
      from.addEventListener('input', () => { clearTimeout(t2); chosen = null; t2 = setTimeout(find, 250); });
      return card('Rename a creator', 'profiles', { href: '#/profiles', label: 'Profiles' },
        h('div', { class: 'toolbar' }, from, to, h('button', { class: 'btn small', type: 'button', onclick: go }, 'Rename')),
        box,
        h('p', { class: 'note' }, 'Changes the creator shown on the items of that name in the picked audience, in Grabbit only. Items of the same name in another audience keep their name. To join or split creator profiles (and their audience), use the Profiles page.'));
    }

    for (const el of [q, tag]) el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { page = 0; fill(); }, 250); });
    origin.addEventListener('change', () => { page = 0; fill(); fillCloud(); });
    aud.addEventListener('change', () => {
      // A non-general audience is this page's 18+ view (H4): confirmed on
      // opening, closed again on leaving the page (render()).
      if (aud.value !== 'general' && !metadataAdult
        && !confirm('Show 18+ and unclassified items in Metadata & tags? They are hidden again when you leave this page.')) {
        aud.value = 'general';
        return;
      }
      setMetadataAdult(aud.value !== 'general');
      page = 0;
      picked.clear();
      detail.replaceChildren();
      delete detail.dataset.id;
      fill();
      fillCloud();
    });
    renderChips();
    fill();
    fillCloud();
    return [
      h('h1', null, 'Metadata & tags'),
      h('p', { class: 'lead' }, 'A work queue, not just a table. Suggestions come from the caption and the site tags — one click accepts them.'),
      h('p', { class: 'note' }, 'Changes stay in Grabbit: files the apps already imported are not touched. Nothing here changes whether an item is general or 18+. One audience at a time: this page opens on General, and 18+ rows appear only when you pick 18+ above.'),
      chipsBox,
      h('div', { class: 'two' },
        card('Overview', 'tags', null, countsBox),
        card('Tag cloud', 'tags', null, cloud, similarBox)),
      detail,
      card('Items', 'media', null,
        h('div', { class: 'toolbar' }, q, tag, origin, aud,
          h('label', null, advance, ' Advance after tagging'), modeBox),
        listBox),
      renameCard(),
    ];
  }
  const splitTags = (s) => String(s || '').split(/[\s,;]+/).map((t) => t.replace(/^#+/, '').trim()).filter(Boolean);

  // --- Unified System page (3.1 P3a/P3b) ---------------------------------------
  // One System page replacing the Settings, Distribution and Conversion
  // pages, in tabs: Overview, Routing, Destinations, Storage, Tools. The old
  // addresses (#/settings, #/distribution, #/conversion) alias to the tab
  // that holds their content (system.js resolve, wired in route()). Every
  // function of the three old pages lives in a tab below; the shaping is
  // public/hub/system.js, the loading and the writes stay here. P3b added
  // the Classic settings tabs (Downloads, Rules, Cookies, Notifications,
  // Retry) on the existing endpoints. Classic view remains the fallback
  // for what is not ported yet (P3c-P3d).
  const SOURCE_CLASS_LABEL = { general: 'General (suggestion)', review: 'Review', adult: '18+' };
  // Cached for a minute, as the old Settings card did: repaints rebuild this
  // page, and the sources list does not change under the owner.
  let sourcesCache = null;
  function loadSources() {
    const fresh = sourcesCache && Date.now() - sourcesCache.at < 60000;
    if (fresh) return Promise.resolve(sourcesCache.d);
    return api('/api/hub/sources').then((d) => { sourcesCache = { at: Date.now(), d }; return d; });
  }
  // A box that fills from the sources payload; an error says so in place.
  function sourcesBox(fill) {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    loadSources()
      .then((d) => box.replaceChildren(...[fill(d.sources || [])].flat(Infinity).filter(Boolean)))
      .catch((e) => box.replaceChildren(h('p', { class: 'empty' }, e.message)));
    return box;
  }
  // The owner's standing rule for one source as a General / 18+ / Off
  // segmented control (the mockup's in-row decision). Same write and same
  // General confirmation as the old Settings select; an 18+ source is never
  // offered General (system.js choices). The row updates in place so the
  // owner keeps their place in the list.
  function sourceSeg(raw) {
    const row = SYS.sourceRow(raw);
    const seg = h('span', { class: 'sys-seg', role: 'group', 'aria-label': `Auto-classify ${row.label}` });
    const paint = () => {
      for (const b of seg.children) {
        const on = b.dataset.rule === (raw.rule || '');
        b.classList.toggle('on', on);
        b.classList.toggle('on-adult', on && b.dataset.rule === 'adult');
        b.setAttribute('aria-pressed', String(on));
      }
    };
    for (const choice of row.choices) {
      seg.append(h('button', {
        type: 'button',
        'data-rule': choice.value,
        onclick: async (e) => {
          const rule = choice.value;
          if (rule === (raw.rule || '')) return;
          if (rule === 'general' && !confirm(`Classify everything downloaded from ${row.label} from now on as General? It can then go to Tikshortis, Platform and the posts library without Review.`)) return;
          const btns = [...seg.children];
          btns.forEach((b) => { b.disabled = true; });
          try {
            await jsonPost('/api/hub/source-rules', { source: raw.id, rule });
            raw.rule = rule || null;
            paint();
            toast(rule ? `${row.label}: ${rule === 'adult' ? '18+' : 'General'} from now on` : `${row.label}: back to Review`);
            // The decision count and the nav badge follow the rule just set.
            const left = sourcesCache ? SYS.decisions(sourcesCache.d.sources || []).length : null;
            for (const el of document.querySelectorAll('[data-decision-count]')) {
              el.textContent = left === 1 ? '1 new source needs a decision' : `${left} new sources need a decision`;
            }
            load(['counters']).then(updateNav);
          } catch (err) {
            toast(err.message);
          } finally {
            btns.forEach((b) => { b.disabled = false; });
            void e;
          }
        },
      }, choice.label));
    }
    paint();
    return seg;
  }
  function sourceRowEl(raw, note) {
    const row = SYS.sourceRow(raw);
    return h('div', { class: 'sys-row' },
      h('span', { class: 'sys-grow' },
        h('b', null, row.label),
        h('span', { class: 'muted' }, ` · ${SOURCE_CLASS_LABEL[row.class] || row.class}`),
        row.specClass && row.specClass !== row.class
          ? h('span', { class: 'muted' }, ` (table: ${SOURCE_CLASS_LABEL[row.specClass]}; 18+ site, so 18+ wins)`) : null,
        note ? h('span', { class: 'muted' }, ` · ${note}`) : null),
      sourceSeg(raw));
  }
  // New-source decisions first (Overview and Routing share the card).
  function decisionsCard() {
    return sourcesBox((sources) => {
      const need = SYS.decisions(sources);
      const byId = new Map(sources.map((s) => [s.id, s]));
      if (!need.length) {
        return h('section', { class: 'card' },
          h('h2', null, icon('review'), 'New sources'),
          h('p', { class: 'empty' }, 'No new sources need a decision. Everything detected already has a routing rule or a class.'),
          h('p', null, h('a', { class: 'sys-link', href: SYS.href('routing') }, `Show all ${num(sources.length)} sources →`)));
      }
      return h('section', { class: 'card sys-hot' },
        h('h2', null, icon('review'),
          h('span', { 'data-decision-count': '1' },
            need.length === 1 ? '1 new source needs a decision' : `${need.length} new sources need a decision`)),
        h('p', { class: 'muted sys-sub' }, 'Everything else is already classified. 18+ always wins over General, and Off leaves a source in Review.'),
        need.map((r) => sourceRowEl(byId.get(r.id), 'new source')),
        h('p', { class: 'sys-more' }, h('a', { class: 'sys-link', href: SYS.href('routing') }, `Show all ${num(sources.length)} sources →`)));
    });
  }
  // One destination row: ready state first, then what the data can honestly
  // say - saved today and latest save for the general channels (from the
  // loaded general-view history), drop-folder entries waiting, and for the
  // 18+ destination the ready state alone (no count is derived for it here).
  function destRowEl(d) {
    const bits = [];
    if (d.deliveryKnown) {
      bits.push(`${num(d.savedToday)} saved today`);
      bits.push(d.latestAt ? `last ${ago(d.latestAt)}` : 'no saves in the loaded history');
    }
    if (d.entries !== null && d.entries > 0) bits.push(`${num(d.entries)} waiting in the drop folder`);
    if (!bits.length) bits.push(d.state === 'ready' ? 'ready' : d.state);
    return h('div', { class: 'sys-row', title: d.blocked || null },
      h('span', { class: `dot ${d.state === 'ready' ? 'ok' : 'bad'}` }),
      h('span', { class: 'sys-grow' }, d.label,
        d.state !== 'ready' ? h('span', { class: 'bad-t' }, ` · ${d.state}`) : null),
      h('span', { class: 'sys-right' }, bits.join(' · ')));
  }
  function destinationsCard(adultOnly, linkDetails = true) {
    const dests = SYS.destinations(state.health, state.media);
    const title = adultOnly ? '18+ destination (Adshortis)' : 'Destinations';
    const more = adultOnly || !linkDetails ? null : { href: SYS.href('destinations'), label: 'Details →' };
    if (!dests) return card(title, 'share', more, h('p', { class: 'empty' }, 'Loading ...'));
    const rows = dests.filter((d) => (adultOnly ? d.adult : !d.adult));
    return card(title, 'share', more,
      rows.length ? rows.map(destRowEl)
        : h('p', { class: 'empty' }, adultOnly ? 'Adshortis is not configured on this server.' : 'No app destinations are configured on this server.'),
      adultOnly
        ? h('p', { class: 'note' }, 'Kept apart from every general app: its folder may not share a tree with them, only the owner session and 18+ app clients can save to it, and it is never the default choice.')
        : null,
      adultOnly && state.config && state.config.adultBlocked ? h('p', { class: 'err' }, state.config.adultBlocked) : null);
  }
  // Storage per disk, compact (Overview) or with every location (Storage).
  function storageCard(full) {
    const groups = SYS.storageGroups(state.health);
    const more = full ? null : { href: SYS.href('storage'), label: 'Details →' };
    if (!groups) return card('Storage', 'pulse', more, h('p', { class: 'empty' }, 'Loading ...'));
    const total = groups.reduce((n, g) => n + g.locations.length, 0);
    const attention = groups.reduce((n, g) => n + g.attention, 0);
    return card('Storage', 'pulse', more,
      groups.map((g) => h('div', { class: 'sys-disk' },
        h('div', { class: 'sys-row sys-disk-head' },
          h('span', { class: 'sys-grow' }, g.label),
          h('span', { class: 'sys-right' },
            g.free !== null && g.size !== null ? `${bytes(g.free)} free of ${bytes(g.size)}`
              : g.free !== null ? `${bytes(g.free)} free` : 'free space unknown')),
        g.usedPct !== null ? h('div', { class: 'meter' }, h('i', { style: `width:${g.usedPct}%` })) : null,
        full
          ? h('ul', { class: 'rows' }, g.locations.map((l) => h('li', null,
            h('span', { class: `dot ${l.state === 'ready' ? 'ok' : 'bad'}` }), l.label,
            h('span', { class: `v ${l.state === 'ready' ? 'ok-t' : 'bad-t'}` }, l.state),
            l.free !== null ? h('span', { class: 'v' }, `${bytes(l.free)} free`) : null)))
          : h('p', { class: 'muted sys-sub' }, g.locations.map((l) => l.label).join(' · ')))),
      h('p', { class: 'muted sys-sub' },
        attention ? `${attention} of ${total} save locations need attention.` : `All ${total} save locations writable.`));
  }
  function toolsLine() {
    const t = SYS.tools(state.health);
    if (!t) return 'Checking tools ...';
    const bits = t.list.filter((x) => x.version).map((x) => `${x.label} ${x.version}`);
    const missing = t.list.filter((x) => !x.version).map((x) => x.label);
    if (missing.length) bits.push(`${missing.join(', ')} missing`);
    if (t.retryQueued !== null) bits.push(`retry queue ${num(t.retryQueued)}`);
    return bits.join(' · ');
  }
  function classicNote() {
    return h('section', { class: 'card' },
      h('h2', null, icon('settings'), 'Classic view (fallback)'),
      h('p', { class: 'muted sys-sub' }, 'Everything Classic does now lives in the Hub: advanced per-download options, history, playlists, site search, health, supported sites, cookies, rules, download defaults, notifications, the retry queue, the music library, the share target and privacy mode. Classic stays reachable by its direct address as a fallback.'),
      h('p', null, h('a', { class: 'btn ghost', href: '/classic/' }, 'Open the classic view')));
  }
  // 3.2.2: restore path for the floating privacy/screenshot shield. The
  // icon can be hidden from its own panel or stranded off-screen by a
  // position saved on another screen size; this card always brings it
  // back (show/hide, open the panel, reset the position) through the
  // GrabbitPrivacy API, and degrades to a plain note if that is absent.
  function privacyCard() {
    const api = window.GrabbitPrivacy;
    const available = !!(api && api.setFabHidden && api.openPanel && api.resetFabPos && api.fabHidden);
    const status = h('p', { class: 'muted sys-sub' }, '');
    const paintStatus = () => {
      status.textContent = !available
        ? 'The privacy panel is not loaded in this view. The menu Privacy button and Alt+Shift+P open it in the Hub.'
        : api.fabHidden()
          ? 'The floating shield button is hidden right now. Show it here, or open the panel and turn Floating button back on.'
          : 'The floating shield button is shown (bottom-left; drag it to move, long-press for Live Show). If it ever disappears, restore it here.';
    };
    const toggle = h('button', { class: 'btn ghost small', type: 'button' }, '');
    const paintToggle = () => {
      toggle.textContent = available && api.fabHidden() ? 'Show screenshot button' : 'Hide screenshot button';
      toggle.disabled = !available;
    };
    toggle.addEventListener('click', () => {
      if (!available) return;
      api.setFabHidden(!api.fabHidden());
      paintToggle();
      paintStatus();
    });
    const open = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: () => { if (available) api.openPanel(); },
    }, 'Open privacy panel');
    open.disabled = !available;
    const reset = h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: () => { if (available) api.resetFabPos(); },
    }, 'Reset icon position');
    reset.disabled = !available;
    paintToggle();
    paintStatus();
    return card('Privacy & screenshot', 'shield', null,
      h('p', { class: 'muted sys-sub' },
        'Privacy mode and the screenshot studio live behind the floating shield icon. '
        + 'Hiding it, or a position saved on a larger screen, must never strand it: '
        + 'restore it from this card, the menu Privacy button, or Alt+Shift+P.'),
      status,
      h('div', { class: 'sys-actions' }, toggle, open, reset));
  }
  function systemOverview() {
    const health = DASH.healthLine(state.health, state.summary);
    const dests = SYS.destinations(state.health, state.media);
    return [
      decisionsCard(),
      h('div', { class: 'two sys-two' },
        card('Destinations', 'share', { href: SYS.href('destinations'), label: 'Details →' },
          !dests ? h('p', { class: 'empty' }, 'Loading ...')
            : dests.length ? dests.map(destRowEl)
              : h('p', { class: 'empty' }, 'No app destinations are configured on this server.')),
        h('div', { class: 'col sys-col' },
          storageCard(false),
          card('Tools', 'convert', { href: SYS.href('tools'), label: 'Details →' },
            h('p', { class: 'muted sys-sub' }, toolsLine())))),
      h('p', { class: 'health-line' },
        h('span', { class: `dot ${health.tone === 'ok' ? 'ok' : health.tone === 'warn' ? 'warn' : health.tone === 'bad' ? 'bad' : ''}` }),
        health.parts.join(' · ')),
      privacyCard(),
      classicNote(),
    ];
  }
  // A long source list behind a show-all toggle: the first rows are shown,
  // the rest one click away, nothing is hidden from the owner.
  function sourceListCard(title, raws, firstShown) {
    const rows = raws.map((raw) => sourceRowEl(raw, raw.detected ? 'new source' : raw.seen ? 'in use' : null));
    if (rows.length <= firstShown) {
      return card(title, 'share', null,
        rows.length ? rows : h('p', { class: 'empty' }, 'None.'));
    }
    const rest = h('div', { hidden: true }, rows.slice(firstShown));
    const btn = h('button', {
      class: 'btn ghost small', type: 'button', 'aria-expanded': 'false',
      onclick: () => {
        rest.hidden = !rest.hidden;
        btn.setAttribute('aria-expanded', String(!rest.hidden));
        btn.textContent = rest.hidden ? `Show all ${num(rows.length)}` : 'Show fewer';
      },
    }, `Show all ${num(rows.length)}`);
    return card(title, 'share', null, rows.slice(0, firstShown), rest, h('p', { class: 'sys-more' }, btn));
  }
  function systemRouting() {
    return [
      h('p', null, 'Auto-classify: everything downloaded from a source from now on is classified the way you choose, so it does not wait in Review. 18+ still wins over General, and nothing already downloaded changes.'),
      h('p', null, 'Pick "Smart routing" as the destination when you add a link. Portrait goes to Shorts at any length, landscape to Long Videos (the server library), square and unknown orientation to Review (the server-library folder "review", which no app imports from).'),
      h('p', { class: 'note' }, '18+ always wins: an 18+ site, creator or item goes to the 18+ libraries. A General source is only a suggestion: a creator reaches Shorts after you classify them General in Review. New sources start as Review, and nothing already downloaded is reclassified. Every routing decision is logged in routing.jsonl in the data folder.'),
      decisionsCard(),
      sourcesBox((sources) => {
        const groups = SYS.routing(sources);
        const byId = new Map(sources.map((s) => [s.id, s]));
        const raws = (rows) => rows.map((r) => byId.get(r.id));
        return [
          sourceListCard(`In use (${num(groups.inUse.length)})`, raws(groups.inUse), 8),
          sourceListCard(`All other sources (${num(groups.rest.length)})`, raws(groups.rest), 0),
        ];
      }),
    ];
  }
  function systemDestinations() {
    const s = state.summary;
    return [
      h('p', { class: 'lead sys-lead' }, 'Where Grabbit hands media to other apps. Each app imports from its own drop folder under its own rules.'),
      h('div', { class: 'two sys-two' },
        h('div', { class: 'col sys-col' }, destinationsCard(false, false), destinationsCard(true)),
        card('Downloads by source', 'sites', null,
          s ? h('ul', { class: 'rows' }, s.sites.map((x) => h('li', null, x.site, h('span', { class: 'v' }, num(x.count))))) : h('p', { class: 'empty' }, 'Loading ...'))),
    ];
  }
  function systemStorage() {
    return [
      h('p', { class: 'lead sys-lead' }, 'Every save location, grouped by the disk it sits on.'),
      storageCard(true),
    ];
  }
  // Full Classic health (P3c): every group Classic's More tab showed -
  // destinations with filesystem and free space, tools, state files with
  // backups, cookies, service - from the same /api/health payload, plus a
  // refresh that re-probes. The shaping is download.js healthGroups.
  function fullHealthCard() {
    const box = h('div', null);
    const paint = () => {
      const groups = DL.healthGroups(state.health);
      if (!groups) {
        box.replaceChildren(h('p', { class: 'empty' }, 'Loading ...'));
        return;
      }
      box.replaceChildren(...groups.map((g) => h('div', { class: 'health-group' },
        h('h3', { class: 'sys-h' }, g.title),
        h('ul', { class: 'rows' }, g.rows.map((r) => {
          const bits = [r.value];
          if (r.free !== null && r.free !== undefined && r.state === '') bits.push(`${bytes(r.free)} free`);
          if (r.bytes !== null && r.bytes !== undefined) bits.splice(1, 0, bytes(r.bytes));
          if (r.expiresAt) {
            const days = Math.round((r.expiresAt - Date.now()) / 86400000);
            bits.push(days < 0 ? 'expired' : days < 1 ? 'expires today' : `expires in ${days} d`);
          } else if (g.title === 'Cookies' && r.label !== 'no cookie files') bits.push('session cookies only');
          if (r.startedAt) bits.unshift(ago(r.startedAt).replace(' ago', ''));
          if (r.lastScan !== undefined && !r.value) bits.push(r.lastScan ? ago(r.lastScan) : 'never');
          return h('li', null,
            h('span', { class: `dot ${r.state === 'bad' ? 'bad' : r.state === 'warn' ? 'warn' : 'ok'}` }),
            r.label,
            h('span', { class: `v ${r.state === 'bad' ? 'bad-t' : r.state === 'warn' ? 'warn-t' : ''}` },
              bits.filter(Boolean).join(' · ')));
        })))));
    };
    paint();
    return card('Health', 'pulse', null,
      h('p', { class: 'muted sys-sub' }, 'The libraries live on ubu-desk and are mounted over NFS. A mount that is not there does not fail a download - it writes into an empty folder nothing imports, which is what this panel is for.'),
      box,
      h('div', { class: 'sys-actions' },
        h('button', {
          class: 'btn ghost small', type: 'button',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            await load(['health']);
            paint();
            e.currentTarget.disabled = false;
          },
        }, 'Refresh')));
  }
  // Supported sites (P3c): Classic's list from /api/sites - the built-in
  // extractors with their profile notes, plus the yt-dlp count.
  function supportedSitesCard() {
    return card('Supported sites', 'sites', null,
      sysBox(() => api('/api/sites'), (d) => {
        const { rows, ytdlp } = DL.siteRows(d);
        return h('div', { class: 'sites' },
          rows.map((r) => h('span', { class: 'chip' },
            h('span', { class: `dot ${r.limited ? 'warn' : 'ok'}` }), ` ${r.domain} `,
            h('small', { class: 'muted' }, r.note))),
          h('span', { class: 'chip' },
            h('span', { class: 'dot ok' }), ' + yt-dlp ',
            h('small', { class: 'muted' }, ytdlp ? `~${num(ytdlp)} more · single + playlists` : 'many sites')));
      }));
  }

  function systemTools() {
    const t = SYS.tools(state.health);
    return [
      h('p', { class: 'lead sys-lead' }, 'Originals are kept. A web copy (H.264/AAC) can be made next to them for shorts saves.'),
      card('Tools', 'convert', null,
        t ? h('ul', { class: 'rows' }, t.list.map((x) =>
          h('li', null, h('span', { class: `dot ${x.version ? 'ok' : 'bad'}` }), x.label,
            h('span', { class: 'v' }, x.version || 'missing'))))
          : h('p', { class: 'empty' }, 'Loading ...'),
        t && t.retryQueued !== null
          ? h('p', { class: 'muted sys-sub' }, `Retry queue: ${num(t.retryQueued)} waiting. `,
            h('a', { class: 'sys-link', href: SYS.href('retry') }, 'Open the retry queue →'))
          : null),
      h('p', { class: 'note' }, 'Today: tick "Web copy" when adding a shorts link. Planned: a conversion queue for files already in the library.'),
      card('System status', 'pulse', null, h('ul', { class: 'rows' }, healthRows())),
      fullHealthCard(),
      supportedSitesCard(),
      classicNote(),
    ];
  }
  // --- Classic settings parity (3.1 P3b) -----------------------------------
  // Cookies, download rules, download defaults, push notifications and the
  // retry queue, ported from Classic's More tab onto the existing
  // endpoints. Classic stays as the fallback; nothing here removes it.
  function sysBox(load, fill) {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    load()
      .then((d) => box.replaceChildren(...[fill(d)].flat(Infinity).filter(Boolean)))
      .catch((e) => box.replaceChildren(h('p', { class: 'err' }, e.message)));
    return box;
  }
  const fmtDate = (ts) => (ts ? new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const fmtWhen = (ts) => {
    if (!ts) return '';
    const d = ts - Date.now();
    if (d <= 0) return 'due now';
    const m = Math.round(d / 60000);
    return m < 60 ? `in ${m} min` : m < 2880 ? `in ${Math.round(m / 60)} h` : `on ${fmtDate(ts)}`;
  };
  function sysSelect(label, desc, value, options, onchange) {
    const sel = h('select', { class: 'field sys-field', 'aria-label': label },
      options.map(([v, l]) => h('option', { value: v, selected: String(value) === String(v) }, l)));
    sel.addEventListener('change', () => onchange(sel.value));
    const row = h('div', { class: 'sys-row' },
      h('span', { class: 'sys-grow' }, h('b', null, label),
        desc ? h('span', { class: 'muted' }, ` · ${desc}`) : null),
      sel);
    return { row, sel };
  }
  function sysCheck(label, desc, checked, onchange) {
    const box = h('input', { type: 'checkbox', checked: !!checked, 'aria-label': label });
    box.addEventListener('change', () => onchange(box.checked));
    const row = h('div', { class: 'sys-row' },
      h('span', { class: 'sys-grow' }, h('b', null, label),
        desc ? h('span', { class: 'muted' }, ` · ${desc}`) : null),
      h('label', { class: 'sys-switch' }, box, h('span', null, checked ? 'On' : 'Off')));
    box.addEventListener('change', () => { row.querySelector('.sys-switch span').textContent = box.checked ? 'On' : 'Off'; });
    return { row, box };
  }

  // Download defaults: the Classic view's settings, in the same browser
  // storage (grabbit.settings.v1) Classic reads - there is no server
  // endpoint for them, they belong to this browser. Editing them here
  // edits the one copy both interfaces use; the Hub Add form's restored
  // destination follows (except an 18+ default, never restored).
  const SETTINGS_KEY = 'grabbit.settings.v1';
  function readDefaults() {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { /* defaults */ }
    return SYS.sanitizeDefaults(stored);
  }
  function saveDefaults(d) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(d)); } catch { /* storage blocked */ }
    const hubDest = SYS.hubDestForDefaults(d);
    try {
      if (hubDest) localStorage.setItem(DEST_KEY, hubDest);
      else localStorage.removeItem(DEST_KEY);
    } catch { /* storage blocked */ }
    grabCache = null; // the Add form rebuilds with the new default
  }
  function systemDownloads() {
    const d = readDefaults();
    const save = () => { saveDefaults(d); syncRows(); };
    const dest = sysSelect('Save to', 'Where new downloads go by default', d.dest, [
      ['', 'Shorts'], ['server', 'Server library'], ['navidrome', 'Navidrome (music)'],
      ['audiobooks', 'Audiobooks'], ['stories', 'Audio stories'], ['audio', 'Other audio'],
    ], (v) => { d.dest = v; save(); });
    const channel = sysSelect('Channel', 'main goes to Tikshortis, 18+ to Adshortis', d.channel, [
      ['main', 'main'], ['18plus', '18+'],
    ], (v) => { d.channel = v; save(); });
    const navLib = sysSelect('Music library', 'Which Navidrome new music goes to', d.navLib, [
      ['main', 'My music'], ['kids', 'Kids'],
    ], (v) => { d.navLib = v; save(); });
    const folder = sysSelect('Library folder', 'Server-library video target', d.folder,
      [[d.folder, d.folder]], (v) => { d.folder = v; save(); });
    api('/api/folders').then((r) => {
      const folders = Array.isArray(r.folders) && r.folders.length ? r.folders : [d.folder];
      if (!folders.includes(d.folder)) folders.unshift(d.folder);
      folder.sel.replaceChildren(...folders.map((f) => h('option', { value: f, selected: f === d.folder }, f)));
    }).catch(() => { /* the current folder stays selectable */ });
    const quality = sysSelect('Quality', 'Resolution cap (yt-dlp sites)', d.quality, [
      ['', 'Best'], ['2160', '2160p (4K)'], ['1440', '1440p'], ['1080', '1080p'],
      ['720', '720p'], ['480', '480p'], ['360', '360p'],
    ], (v) => { d.quality = v; save(); });
    const container = sysSelect('Video container', 'Server-library output (mkv/webm need yt-dlp)', d.container, [
      ['mp4', 'mp4'], ['mkv', 'mkv'], ['webm', 'webm'],
    ], (v) => { d.container = v; save(); });
    const afmt = sysSelect('Audio format', 'Default for audio downloads', d.afmt,
      ['best', 'm4a', 'mp3', 'opus', 'flac', 'wav', 'vorbis', 'aac', 'alac']
        .map((f) => [f, f === 'best' ? 'Best (source)' : f]),
      (v) => { d.afmt = v; save(); });
    const aq = sysSelect('Audio bitrate', 'Default for lossy audio', d.aq, [
      ['', 'Best'], ['320', '320k'], ['256', '256k'], ['192', '192k'],
      ['160', '160k'], ['128', '128k'], ['96', '96k'],
    ], (v) => { d.aq = v; save(); });
    const device = sysCheck('Download to this device', 'Also stream the file to your device', d.device,
      (v) => { d.device = v; save(); });
    const web = sysCheck('Convert to web format', 'Save a web-optimized .web.mp4 (skips the transcoder)', d.web,
      (v) => { d.web = v; save(); });
    const smart = sysCheck('Smart video routing', 'Portrait to Shorts, landscape to Long Videos, square and unknown to Review. 18+ always to the 18+ libraries', d.smartRoute,
      (v) => { d.smartRoute = v; save(); });
    function syncRows() {
      channel.row.hidden = d.dest !== '';
      navLib.row.hidden = d.dest !== 'navidrome';
      folder.row.hidden = d.dest !== 'server';
    }
    syncRows();
    return [
      h('p', { class: 'lead sys-lead' }, 'Default download options, shared with the classic view in this browser. Changes save at once.'),
      card('Default download options', 'download', null,
        dest.row, channel.row, navLib.row, folder.row, quality.row, container.row,
        afmt.row, aq.row, device.row, web.row, smart.row,
        h('p', { class: 'muted sys-sub' },
          'An 18+ channel default is never restored as the Add form\'s choice; it is picked on purpose there. These defaults start the advanced options sheet on the Download page.')),
      h('p', null,
        h('a', { class: 'sys-link', href: SYS.href('rules') }, 'Download rules →'), '  ',
        h('a', { class: 'sys-link', href: SYS.href('retry') }, 'Retry queue →')),
    ];
  }

  // Download rules: the whole ordered list is saved at once through
  // /api/rules; the server enum-validates it and a refused pattern comes
  // back as an error that is shown with the editor left open.
  let sysRules = null;
  let sysRuleEdit = -1; // index, or sysRules.length while composing a new rule
  function systemRules() {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const channels = (state.config && state.config.channels) || ['main', '18plus'];
    async function persist(next) {
      const d = await jsonPost('/api/rules', { rules: next });
      sysRules = d.rules || next;
      return sysRules;
    }
    function field(label, input) {
      return h('label', { class: 'lbl sys-lbl' }, label, input);
    }
    function textInput(value, placeholder) {
      return h('input', { class: 'field', type: 'text', autocomplete: 'off', value: value || '', placeholder: placeholder || null });
    }
    function selectInput(value, options) {
      return h('select', { class: 'field' },
        options.map(([v, l]) => h('option', { value: v, selected: String(value ?? '') === String(v) }, l)));
    }
    function editor(rule, isNew) {
      const m = rule.match || {};
      const a = rule.apply || {};
      const name = textInput(rule.name, 'Rule name');
      const site = textInput(m.site, 'youtube');
      const creator = textInput(m.creator);
      const title = textInput(m.title, 'text or /regex/');
      const type = selectInput(m.mediaType || '', [['', 'Any'], ['video', 'Video'], ['image', 'Image']]);
      const min = h('input', { class: 'field', type: 'number', min: 1, placeholder: 'min', value: m.minDuration || '', 'aria-label': 'Minimum duration seconds' });
      const max = h('input', { class: 'field', type: 'number', min: 1, placeholder: 'max', value: m.maxDuration || '', 'aria-label': 'Maximum duration seconds' });
      const dest = selectInput('dest' in a ? a.dest : '-', [
        ['-', "Don't change"], ['', 'Shorts'], ['server', 'Server library'], ['navidrome', 'Navidrome (music)'],
        ['audiobooks', 'Audiobooks'], ['stories', 'Audio stories'], ['audio', 'Other audio'],
      ]);
      const channel = selectInput('channel' in a ? a.channel : '-',
        [['-', "Don't change"], ...channels.map((c) => [c, c === '18plus' ? '18+' : c])]);
      const lib = selectInput('lib' in a ? a.lib : '-', [['-', "Don't change"], ['main', 'My music'], ['kids', 'Kids']]);
      const folder = textInput(a.folder, 'videos');
      const quality = selectInput(a.quality || '', [['', "Don't change"], ['best', 'Best'],
        ...['2160', '1440', '1080', '720', '480', '360'].map((q) => [q, `${q}p`])]);
      const afmt = selectInput(a.afmt || '', [['', "Don't change"],
        ...['best', 'm4a', 'mp3', 'opus', 'flac', 'wav', 'vorbis', 'aac', 'alac'].map((f) => [f, f])]);
      const aq = selectInput(a.aq || '', [['', "Don't change"], ['best', 'Best'],
        ...['320', '256', '192', '160', '128', '96'].map((b) => [b, `${b}k`])]);
      const container = selectInput(a.container || '', [['', "Don't change"], ['mp4', 'mp4'], ['mkv', 'mkv'], ['webm', 'webm']]);
      const sponsor = selectInput(a.sponsor || '', [['', "Don't change"], ['remove', 'Remove segments'], ['mark', 'Mark segments']]);
      const device = selectInput('device' in a ? a.device : '', [['', "Don't change"], ['1', 'On'], ['0', 'Off']]);
      const creatorO = textInput(a.creatorOverride);
      const audio = h('input', { type: 'checkbox', checked: !!a.audio });
      const webCopy = h('input', { type: 'checkbox', checked: !!a.web });
      const auto = h('input', { type: 'checkbox', checked: !!rule.auto });
      const err = h('p', { class: 'err', hidden: true });
      const collect = () => {
        const r = {
          id: rule.id || '', name: name.value.trim() || 'Rule',
          enabled: rule.enabled !== false, auto: auto.checked, match: {}, apply: {},
        };
        if (site.value.trim()) r.match.site = site.value.trim();
        if (creator.value.trim()) r.match.creator = creator.value.trim();
        if (title.value.trim()) r.match.title = title.value.trim();
        if (type.value) r.match.mediaType = type.value;
        if (Number(min.value) > 0) r.match.minDuration = Number(min.value);
        if (Number(max.value) > 0) r.match.maxDuration = Number(max.value);
        if (dest.value !== '-') r.apply.dest = dest.value;
        if (channel.value !== '-') r.apply.channel = channel.value;
        if (lib.value !== '-') r.apply.lib = lib.value;
        if (folder.value.trim()) r.apply.folder = folder.value.trim();
        if (quality.value) r.apply.quality = quality.value;
        if (audio.checked) r.apply.audio = true;
        if (afmt.value) r.apply.afmt = afmt.value;
        if (aq.value) r.apply.aq = aq.value;
        if (container.value) r.apply.container = container.value;
        if (sponsor.value) r.apply.sponsor = sponsor.value;
        if (webCopy.checked) r.apply.web = true;
        if (device.value) r.apply.device = device.value;
        if (creatorO.value.trim()) r.apply.creatorOverride = creatorO.value.trim();
        return r;
      };
      const saveBtn = h('button', {
        class: 'btn small', type: 'button',
        onclick: async () => {
          const draft = collect();
          const local = SYS.ruleDraftError(draft);
          if (local) { err.textContent = local; err.hidden = false; return; }
          const next = sysRules.slice();
          if (isNew) next.push(draft); else next[sysRuleEdit] = draft;
          saveBtn.disabled = true;
          try {
            await persist(next);
            sysRuleEdit = -1;
            toast('Rule saved');
            paint();
          } catch (e) {
            // The server refused (e.g. a bad pattern): say so here and keep
            // the editor, and everything typed in it, exactly as it is.
            err.textContent = e.message;
            err.hidden = false;
            saveBtn.disabled = false;
          }
        },
      }, 'Save rule');
      return h('div', { class: 'sys-rule-edit' },
        field('Rule name', name),
        h('h3', { class: 'sys-h' }, 'When'),
        h('div', { class: 'sys-grid' },
          field('Site', site), field('Creator', creator), field('Title contains', title),
          field('Type', type),
          field('Duration (s, min-max)', h('span', { class: 'sys-pair' }, min, max))),
        h('h3', { class: 'sys-h' }, 'Then'),
        h('div', { class: 'sys-grid' },
          field('Save to', dest), field('Channel', channel), field('Music library', lib),
          field('Library folder', folder), field('Quality', quality), field('Audio format', afmt),
          field('Audio bitrate', aq), field('Video container', container),
          field('SponsorBlock', sponsor), field('Save to this device', device),
          field('Save under profile name', creatorO)),
        h('label', { class: 'sys-check' }, audio, ' Extract audio only'),
        h('label', { class: 'sys-check' }, webCopy, ' Convert to web format'),
        h('label', { class: 'sys-check' }, auto, ' Fully automatic (shared links start without the options sheet)'),
        err,
        h('div', { class: 'sys-actions' }, saveBtn,
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { sysRuleEdit = -1; paint(); } }, 'Cancel'),
          isNew ? null : h('button', {
            class: 'btn ghost small danger', type: 'button',
            onclick: async () => {
              if (!confirm(`Delete the rule "${rule.name || 'Rule'}"?`)) return;
              try {
                await persist(sysRules.filter((_, i) => i !== sysRuleEdit));
                sysRuleEdit = -1;
                toast('Rule deleted');
                paint();
              } catch (e) { err.textContent = e.message; err.hidden = false; }
            },
          }, 'Delete')));
    }
    function paint() {
      const rows = sysRules.map((r, i) => {
        if (i === sysRuleEdit) return editor(r, false);
        const toggle = h('input', { type: 'checkbox', checked: r.enabled !== false, 'aria-label': `Enable ${r.name || 'rule'}` });
        toggle.addEventListener('change', async () => {
          const next = sysRules.map((x, j) => (j === i ? { ...x, enabled: toggle.checked } : x));
          try { await persist(next); } catch (e) { toast(e.message); }
          paint();
        });
        const move = (dir) => async () => {
          const j = i + dir;
          if (j < 0 || j >= sysRules.length) return;
          const next = sysRules.slice();
          [next[i], next[j]] = [next[j], next[i]];
          try { await persist(next); } catch (e) { toast(e.message); }
          paint();
        };
        return h('div', { class: 'sys-row' },
          h('span', { class: 'sys-grow' },
            h('b', null, r.name || 'Rule'),
            r.auto ? h('span', { class: 'chip' }, 'auto') : null,
            r.enabled === false ? h('span', { class: 'muted' }, ' (off)') : null,
            h('span', { class: 'muted sys-block' }, SYS.ruleSummary(r))),
          h('button', { class: 'btn ghost small', type: 'button', 'aria-label': 'Move up', disabled: i === 0, onclick: move(-1) }, '↑'),
          h('button', { class: 'btn ghost small', type: 'button', 'aria-label': 'Move down', disabled: i === sysRules.length - 1, onclick: move(1) }, '↓'),
          h('button', {
            class: 'btn ghost small', type: 'button',
            onclick: () => { sysRuleEdit = i; paint(); },
          }, 'Edit'),
          h('label', { class: 'sys-switch' }, toggle, h('span', null, r.enabled === false ? 'Off' : 'On')));
      });
      if (sysRuleEdit === sysRules.length) {
        rows.push(editor({ name: '', enabled: true, auto: false, match: {}, apply: {} }, true));
      }
      box.replaceChildren(card('Rules', 'review', null,
        h('p', { class: 'muted sys-sub' },
          'Auto-apply settings when a link matches. The top rule wins. Matching is case-insensitive; wrap a pattern in /slashes/ for regex. An automatic rule starts shared links without opening the options sheet.'),
        rows.length ? rows : h('p', { class: 'empty' }, 'No rules yet.'),
        sysRuleEdit === -1
          ? h('p', { class: 'sys-more' }, h('button', {
            class: 'btn ghost small', type: 'button',
            onclick: () => { sysRuleEdit = sysRules.length; paint(); },
          }, '+ New rule'))
          : null));
    }
    api('/api/rules')
      .then((d) => { sysRules = d.rules || []; if (sysRuleEdit > sysRules.length) sysRuleEdit = -1; paint(); })
      .catch((e) => box.replaceChildren(h('p', { class: 'err' }, e.message)));
    return [
      h('p', { class: 'lead sys-lead' }, 'Deterministic download rules: when a link matches, its settings are pre-filled.'),
      box,
    ];
  }

  // Cookies: stored cookies.txt files per site. Names, status and dates
  // only - a cookie value is never shown, and the pasted or picked file
  // content is cleared as soon as it is saved.
  function systemCookies() {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    let pickedText = '';
    let pickedName = '';
    const nameInput = h('input', {
      class: 'field', type: 'text', autocomplete: 'off', autocapitalize: 'off',
      spellcheck: 'false', placeholder: 'youtube.com', 'aria-label': 'Site domain',
    });
    const textInputEl = h('textarea', {
      class: 'field sys-cookie-text', rows: 4, spellcheck: 'false',
      placeholder: '# Netscape HTTP Cookie File', 'aria-label': 'cookies.txt content',
    });
    const fileInput = h('input', { type: 'file', accept: '.txt,text/plain', 'aria-label': 'Pick a cookies.txt file' });
    const pickedNote = h('p', { class: 'muted sys-sub', hidden: true });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      pickedText = '';
      pickedName = '';
      if (!file) { pickedNote.hidden = true; return; }
      // Kept in a variable, never rendered back into the page.
      pickedText = await file.text();
      pickedName = file.name;
      pickedNote.textContent = `${file.name} (${bytes(file.size)}) ready to save. Its content is not shown.`;
      pickedNote.hidden = false;
    });
    const err = h('p', { class: 'err', hidden: true });
    const statusText = (r) => (r.status === 'expired' ? `expired ${fmtDate(r.expiresAt)}`
      : r.status === 'active' ? `active, earliest expiry ${fmtDate(r.expiresAt)}`
        : r.status === 'session' ? 'session cookies only' : 'stored');
    function paint(list) {
      const rows = SYS.cookieRows(list, state.health && state.health.cookies);
      const existing = new Set(rows.map((r) => r.name));
      const saveBtn = h('button', {
        class: 'btn small', type: 'button',
        onclick: async () => {
          const text = textInputEl.value.trim() ? textInputEl.value : pickedText;
          if (!text.trim()) { err.textContent = 'Paste the cookies.txt content or pick a file first.'; err.hidden = false; return; }
          const wanted = nameInput.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '') || 'default';
          if (existing.has(wanted) && !confirm(`Replace the stored "${wanted}" cookie file?`)) return;
          saveBtn.disabled = true;
          err.hidden = true;
          try {
            const d = await api(`/api/cookies/save?name=${encodeURIComponent(nameInput.value.trim())}`, {
              method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text,
            });
            textInputEl.value = '';
            nameInput.value = '';
            pickedText = '';
            pickedName = '';
            fileInput.value = '';
            pickedNote.hidden = true;
            toast('Cookies saved - matching sites use them automatically');
            paint(d.cookies || []);
          } catch (e) {
            err.textContent = e.message;
            err.hidden = false;
          } finally { saveBtn.disabled = false; }
        },
      }, 'Save cookies');
      box.replaceChildren(card('Cookies for private content', 'sites', null,
        h('p', { class: 'muted sys-sub' },
          'Netscape cookies.txt files for logged-in or private content: one default file plus optional per-domain files, picked automatically per download. Values are never shown here.'),
        rows.length ? rows.map((r) => h('div', { class: 'sys-row' },
          h('span', { class: `dot ${r.expired ? 'bad' : 'ok'}` }),
          h('span', { class: 'sys-grow' }, h('b', null, r.name),
            h('span', { class: 'muted' },
              ` · ${statusText(r)}${r.count !== null ? ` · ${num(r.count)} cookies` : ''}${r.size !== null ? ` · ${bytes(r.size)}` : ''}${r.updatedAt ? ` · updated ${fmtDate(r.updatedAt)}` : ''}`)),
          h('span', { class: 'chip' }, 'in use'),
          h('button', {
            class: 'btn ghost small danger', type: 'button',
            onclick: async () => {
              if (!confirm(`Delete the "${r.name}" cookie file? Downloads for that site lose the logged-in session.`)) return;
              try {
                const d = await post(`/api/cookies/delete?name=${encodeURIComponent(r.name)}`);
                toast(`Deleted the "${r.name}" cookie file`);
                paint(d.cookies || []);
              } catch (e) { err.textContent = e.message; err.hidden = false; }
            },
          }, 'Delete')))
          : h('p', { class: 'empty' }, 'No cookie files yet. Export cookies.txt from a browser extension and paste it below - downloads then use it automatically.'),
        h('label', { class: 'lbl sys-lbl' }, 'Site domain (leave empty for a default used on all sites)', nameInput),
        h('label', { class: 'lbl sys-lbl' }, 'cookies.txt content (Netscape format, from a browser export)', textInputEl),
        h('label', { class: 'lbl sys-lbl' }, 'Or pick a cookies.txt file', fileInput),
        pickedNote,
        err,
        h('div', { class: 'sys-actions' }, saveBtn)));
      void pickedName;
    }
    api('/api/cookies')
      .then((d) => paint(d.cookies || []))
      .catch((e) => box.replaceChildren(h('p', { class: 'err' }, e.message)));
    return [
      h('p', { class: 'lead sys-lead' }, 'Cookie files for private content, per site.'),
      box,
    ];
  }

  // Push notifications: this browser's subscription, the server's VAPID
  // state, and a test send. The service worker is registered here (the
  // classic view registered it before); a click lands in the Hub.
  function vapidKeyBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const b = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(b, (c) => c.charCodeAt(0));
  }
  function systemNotifications() {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    async function paint() {
      let configured = null;
      let key = null;
      let subscribed = null;
      let reg = null;
      if (supported) {
        try {
          const d = await api('/api/push/key');
          configured = !!(d.ok && d.key);
          key = d.key || null;
        } catch { configured = false; }
        try {
          reg = await registerServiceWorker();
          subscribed = !!(await reg.pushManager.getSubscription());
        } catch { subscribed = false; }
      }
      const stateNow = SYS.pushState({
        supported,
        permission: supported ? Notification.permission : null,
        configured,
        subscribed,
      });
      const err = h('p', { class: 'err', hidden: true });
      const fail = (e) => { err.textContent = e.message; err.hidden = false; };
      const actions = [];
      if (stateNow.code === 'off') {
        actions.push(h('button', {
          class: 'btn small', type: 'button',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              const perm = await Notification.requestPermission();
              if (perm !== 'granted') throw new Error('Notifications are blocked in the browser.');
              const sub = await reg.pushManager.subscribe({
                userVisibleOnly: true, applicationServerKey: vapidKeyBytes(key),
              });
              await jsonPost('/api/push/subscribe', { subscription: sub.toJSON() });
              toast('Notifications on');
              paint();
            } catch (ex) { fail(ex); e.currentTarget.disabled = false; }
          },
        }, 'Turn on notifications'));
      }
      if (stateNow.code === 'on') {
        actions.push(h('button', {
          class: 'btn ghost small', type: 'button',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              const sub = await reg.pushManager.getSubscription();
              if (sub) {
                await jsonPost('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
                await sub.unsubscribe();
              }
              toast('Notifications off');
              paint();
            } catch (ex) { fail(ex); e.currentTarget.disabled = false; }
          },
        }, 'Turn off notifications'));
        actions.push(h('button', {
          class: 'btn small', type: 'button',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              const d = await jsonPost('/api/push/test', {});
              toast(`Test notification sent to ${num(d.subscriptions)} subscribed browser${d.subscriptions === 1 ? '' : 's'}`);
            } catch (ex) { fail(ex); } finally { e.currentTarget.disabled = false; }
          },
        }, 'Send a test notification'));
      }
      const server = state.health && state.health.push;
      box.replaceChildren(card('Push notifications', 'pulse', null,
        h('div', { class: 'sys-row' },
          h('span', { class: `dot ${stateNow.code === 'on' ? 'ok' : stateNow.code === 'off' ? 'warn' : 'bad'}` }),
          h('span', { class: 'sys-grow' }, h('b', null, 'Notify when a download finishes'),
            h('span', { class: 'muted sys-block' }, stateNow.label))),
        server
          ? h('p', { class: 'muted sys-sub' },
            server.enabled
              ? `Server: push configured, ${num(server.subscriptions)} subscribed browser${server.subscriptions === 1 ? '' : 's'} in total.`
              : 'Server: no VAPID keys, so nothing can be sent.')
          : null,
        h('p', { class: 'muted sys-sub' },
          'A notification names a general item only; 18+ or unclassified downloads are announced without their title. Tapping one opens the Hub queue.'),
        err,
        actions.length ? h('div', { class: 'sys-actions' }, actions) : null));
    }
    paint().catch((e) => box.replaceChildren(h('p', { class: 'err' }, e.message)));
    return [
      h('p', { class: 'lead sys-lead' }, 'Push notifications for finished downloads, on this browser.'),
      box,
    ];
  }

  // Retry queue: clips parked until their file is published upstream,
  // labelled 18+ or unknown exactly as the nav counters label them.
  function systemRetry() {
    const box = h('div', null, h('p', { class: 'empty' }, 'Loading ...'));
    const urlInput = h('input', {
      class: 'field', type: 'url', autocomplete: 'off', spellcheck: 'false',
      placeholder: 'https://example.com/video', 'aria-label': 'Video URL to retry later',
    });
    const adultBox = h('input', { type: 'checkbox' });
    const err = h('p', { class: 'err', hidden: true });
    async function reload() {
      const d = await api('/api/retry');
      paint(d.items || []);
    }
    function paint(items) {
      const rows = SYS.retryRows(items);
      const addBtn = h('button', {
        class: 'btn small', type: 'button',
        onclick: async () => {
          const url = urlInput.value.trim();
          if (!url) { err.textContent = 'Paste a video URL first.'; err.hidden = false; return; }
          addBtn.disabled = true;
          err.hidden = true;
          try {
            const ch = adultBox.checked ? '18plus' : 'main';
            const d = await post(`/api/retry/add?channel=${ch}&url=${encodeURIComponent(url)}`);
            urlInput.value = '';
            toast(d.added ? 'Queued - downloads automatically once available' : 'Already queued');
            await reload();
          } catch (e) { err.textContent = e.message; err.hidden = false; }
          finally { addBtn.disabled = false; }
        },
      }, 'Schedule retry');
      box.replaceChildren(card('Scheduled retries', 'queue', null,
        h('p', { class: 'muted sys-sub' },
          'Clips whose file is not published upstream yet are parked here and downloaded automatically once ready. A failed profile download queues them for you; you can also add one by hand. Entries are labelled 18+ or unknown, never assumed general.'),
        rows.length ? rows.map((r) => h('div', { class: 'sys-row' },
          h('span', { class: `dot ${r.due ? 'warn' : 'ok'}` }),
          h('span', { class: 'sys-grow' },
            h('b', null, r.label),
            h('span', { class: `chip ${r.audience === 'adult' ? 'adult' : 'unclassified'}` },
              r.audience === 'adult' ? '18+' : 'unknown'),
            h('span', { class: 'muted sys-block' },
              `try ${num(r.attempts + 1)} · next ${fmtWhen(r.nextAt)}${r.addedAt ? ` · queued ${fmtDate(r.addedAt)}` : ''}${r.error ? ` · ${r.error}` : ''}`)),
          h('button', {
            class: 'btn ghost small', type: 'button',
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                await post(`/api/retry/run-one?id=${encodeURIComponent(r.id)}`);
                toast('Retry started');
                await reload();
              } catch (ex) { err.textContent = ex.message; err.hidden = false; e.currentTarget.disabled = false; }
            },
          }, 'Retry now'),
          h('button', {
            class: 'btn ghost small danger', type: 'button',
            onclick: async () => {
              if (!confirm(`Cancel the scheduled retry for "${r.label}"?`)) return;
              try {
                await post(`/api/retry/remove?id=${encodeURIComponent(r.id)}`);
                toast('Retry cancelled');
                await reload();
              } catch (ex) { err.textContent = ex.message; err.hidden = false; }
            },
          }, 'Cancel')))
          : h('p', { class: 'empty' }, 'Nothing queued. Failed downloads of not-yet-published clips land here automatically.'),
        h('label', { class: 'lbl sys-lbl' }, 'Video URL to retry later', urlInput),
        h('label', { class: 'sys-check' }, adultBox, ' Save to 18+ channel'),
        err,
        h('div', { class: 'sys-actions' }, addBtn,
          h('button', {
            class: 'btn ghost small', type: 'button',
            onclick: async () => {
              try { await post('/api/retry/run'); toast('Retry sweep started'); await reload(); }
              catch (e) { err.textContent = e.message; err.hidden = false; }
            },
          }, 'Run due retries now'))));
    }
    reload().catch((e) => box.replaceChildren(h('p', { class: 'err' }, e.message)));
    return [
      h('p', { class: 'lead sys-lead' }, 'The scheduled retry queue.'),
      box,
    ];
  }

  function viewSystem(_params, r) {
    const tab = (r && r.systemTab) || 'overview';
    const body = {
      overview: systemOverview,
      routing: systemRouting,
      downloads: systemDownloads,
      rules: systemRules,
      cookies: systemCookies,
      notifications: systemNotifications,
      retry: systemRetry,
      destinations: systemDestinations,
      storage: systemStorage,
      tools: systemTools,
    }[tab]();
    return [
      h('h1', null, 'System'),
      h('p', { class: 'lead' }, 'Settings, distribution, conversion and the classic settings in one place. Only what needs a decision is shown first.'),
      h('nav', { class: 'sys-tabs', 'aria-label': 'System sections' },
        SYS.TABS.map((t) => h('a', {
          href: SYS.href(t.id),
          class: `sys-tab${t.id === tab ? ' on' : ''}`,
          'aria-current': t.id === tab ? 'page' : null,
        }, t.label))),
      h('div', { class: 'sys-body' }, body),
    ];
  }

  // --- Menu, search, boot --------------------------------------------------
  // On a wide screen the menu is a column that can be collapsed (Grabbit
  // 3.0.1, remembered per browser); on a narrow one it is a drawer. Either
  // change fires 'grabbit:side' so a page with its own menu button (the
  // TikShortis feed) can repaint it.
  const SIDE_KEY = 'grabbit.hub.sideCollapsed';
  // Must match hub.css: the menu is a drawer up to 1100px (3.2.12).
  const wideQuery = matchMedia('(min-width: 1101px)');
  const sideEvent = () => window.dispatchEvent(new Event('grabbit:side'));
  function sideOpen() {
    // The immersive player hides the menu whatever its state.
    if (document.body.classList.contains('tik-immersive')) return false;
    return wideQuery.matches ? !document.body.classList.contains('side-collapsed') : $('#side').classList.contains('open');
  }
  function paintSideBtn() {
    const open = !document.body.classList.contains('side-collapsed');
    const btn = $('#sideBtn');
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? 'Hide the menu' : 'Show the menu');
    btn.title = open ? 'Hide the menu' : 'Show the menu';
  }
  function setCollapsed(collapsed) {
    document.body.classList.toggle('side-collapsed', collapsed);
    try { if (collapsed) localStorage.setItem(SIDE_KEY, '1'); else localStorage.removeItem(SIDE_KEY); } catch { /* storage blocked */ }
    paintSideBtn();
    sideEvent();
  }
  function openMenu() {
    $('#side').classList.add('open');
    $('#scrim').hidden = false;
    sideEvent();
  }
  function closeMenu() {
    const was = $('#side').classList.contains('open');
    $('#side').classList.remove('open');
    $('#scrim').hidden = true;
    if (was) sideEvent();
  }
  function toggleSide() {
    if (wideQuery.matches) setCollapsed(!document.body.classList.contains('side-collapsed'));
    else if ($('#side').classList.contains('open')) closeMenu();
    else openMenu();
  }
  try { document.body.classList.toggle('side-collapsed', localStorage.getItem(SIDE_KEY) === '1'); } catch { /* storage blocked */ }
  paintSideBtn();
  // Crossing the breakpoint (a tablet turned) changes what the menu is.
  wideQuery.addEventListener('change', () => { closeMenu(); sideEvent(); });
  $('#sideBtn').addEventListener('click', toggleSide);
  $('#menuBtn').addEventListener('click', openMenu);
  $('#scrim').addEventListener('click', closeMenu);
  // Signing out of Grabbit also signs this browser out of TikShortis. The
  // linked session's cookie is scoped to /api/tik, so /logout cannot see it to
  // end it upstream; do that first, then sign out as before (a TikShortis that
  // does not answer within two seconds does not hold up the sign-out).
  const logoutForm = document.querySelector('form.logout');
  // Social & Photos' Elitogram session ends the same way.
  if (logoutForm) logoutForm.addEventListener('submit', (e) => {
    const adsNative = adsMode() === 'native';
    if ((!tikIsNative() && !socialOn() && !adsNative) || logoutForm.dataset.tikDone) return;
    e.preventDefault();
    logoutForm.dataset.tikDone = '1';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2000);
    const ends = [];
    if (tikIsNative()) ends.push(fetch('/api/tik/session', { method: 'DELETE', credentials: 'same-origin', signal: ctl.signal }).catch(() => {}));
    if (socialOn()) ends.push(fetch('/api/egram/session', { method: 'DELETE', credentials: 'same-origin', signal: ctl.signal }).catch(() => {}));
    // Native Adshortis: /logout drops the link too; this also ends the upstream
    // session while the browser still holds the cookie (FS m1).
    if (adsNative) ends.push(fetch('/api/ads/session', { method: 'DELETE', credentials: 'same-origin', signal: ctl.signal }).catch(() => {}));
    Promise.all(ends).finally(() => { clearTimeout(timer); logoutForm.submit(); });
  });

  $('#searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#searchInput').value.trim();
    if (route().id === 'tikshortis' && tikIsNative()) location.hash = `#/tikshortis/search${q ? `?q=${encodeURIComponent(q)}` : ''}`;
    else if (route().id === 'social' && socialOn()) location.hash = socialNative.searchHash(q);
    // Adshortis: Explore's own search; the words never reach an address (3a review H-M1).
    else if (route().id === 'adshortis' && adsIsNative()) { $('#searchInput').value = ''; adsNative.search(q); }
    else location.hash = q ? `#/media?q=${encodeURIComponent(q)}` : '#/media';
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      // Not behind an open dialog: the search would sit under its scrim.
      if (document.querySelector('[role=dialog][aria-modal=true]')) return;
      e.preventDefault();
      $('#searchInput').focus();
    }
  });
  // The page id of an address from a hashchange event (oldURL, newURL).
  const pageIdOf = (url) => {
    const i = String(url || '').indexOf('#');
    return i < 0 ? '' : String(url).slice(i).replace(/^#\/?/, '').split(/[/?]/)[0];
  };
  // --- Privacy mode + screenshot studio (3.1.6) ---------------------------
  // The studio lives in privacy.js (presets, capture modes incl. a working
  // full page, preview editor); hub.js only injects its helpers.
  function initPrivacy() {
    if (window.GrabbitPrivacy) {
      window.GrabbitPrivacy.init({ h, icon, toast, routeId: () => route().id || "dashboard" });
    }
  }

  // --- Share target / shortcut entry (P3d) ---------------------------------
  // /share (the PWA share target), ?action=paste and old ?tab= deep links
  // land in the Hub now (entry.js entryRoute). Share and paste prefill the
  // Download Add form with the destination and classify choice in front of
  // the owner, exactly the choice Classic's sheet offered. A fully-
  // automatic download rule on a shared link starts the job with zero
  // decisions, as in Classic - except an 18+ rule destination, which
  // still needs the Hub's 18+ confirmation before anything queues.
  async function handleEntry() {
    const entry = ENTRY.entryRoute(location.pathname, location.search);
    if (!entry) return;
    history.replaceState(null, '', `/${entry.hash}`);
    render(false);
    if (entry.kind === 'tab') return;
    let shared = entry.shared;
    if (entry.kind === 'paste') {
      try {
        shared = await navigator.clipboard.readText();
      } catch {
        const input = document.querySelector('.grab-input');
        if (input) input.focus();
        return;
      }
    }
    const value = extractUrls(shared)[0] || (entry.kind === 'share' ? entry.fallback : '');
    const input = document.querySelector('.grab-input');
    if (!input) return;
    if (!value) {
      input.focus();
      return;
    }
    input.value = value;
    input.dispatchEvent(new Event('input'));
    const urls = extractUrls(value);
    if (urls.length !== 1) {
      input.focus();
      return;
    }
    // A profile, channel or playlist opens as a list first (Classic and
    // the Add form both do this); an auto rule never starts a batch.
    const pd = await api(`/api/profile?url=${encodeURIComponent(urls[0])}`).catch((err) => {
      if (/^LOOKUP_/.test(err.code || '')) toast(err.message);
      return null;
    });
    if (pd && pd.isProfile) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
      openBatch({ kind: 'profile', url: urls[0], data: pd });
      return;
    }
    // Open the advanced sheet: it prefills from the resolve and overlays a
    // matching rule (destination included), the Hub form of Classic's
    // sheet. Without an auto rule the owner decides and presses Add.
    const ctl = grabCtl;
    if (!ctl || !ctl.sheet) return;
    const resolved = await ctl.sheet.openAndPrefill();
    if (!resolved || !resolved.rule || !resolved.rule.auto) {
      toast('Shared link ready - choose where it goes, then Add');
      return;
    }
    const dest = ctl.dests.find((x) => x.value === ctl.select.value);
    if (dest && dest.adult && !ctl.adultBox.checked) {
      toast(`Rule "${resolved.rule.name}" wants the 18+ destination - confirm it is 18+ content, then Add`);
      return;
    }
    toast(`Rule "${resolved.rule.name}" started this download`);
    ctl.form.requestSubmit();
  }

  window.addEventListener('hashchange', (e) => {
    // H51, H59: one native Adshortis address to another is the module's
    // (clip change, close, view change); entering or leaving the page id goes
    // through render() below.
    if (adsIsNative() && pageIdOf(e.oldURL) === 'adshortis' && route().id === 'adshortis' && document.querySelector('#view > .ads-root')) {
      return adsNative.onHash(e.oldURL, e.newURL);
    }
    // Opening, closing or stepping in the viewer changes only `open`: the page
    // under it keeps its scroll position and is not rebuilt.
    if (pageKey() === renderedKey) return syncViewer();
    grabCache = null;
    render();
    syncViewer();
  });

  // Repaint after the boot loads, except a page that fetches its own data:
  // rebuilding it would throw away what the owner already opened or typed.
  function settle() {
    // The TikShortis page needs the config to know the app's address; once
    // its frame exists it is never rebuilt by a refresh (that would reload it).
    // The native page is drawn once the config says native, then redraws itself.
    if (route().id === 'tikshortis' && !document.querySelector('.tik-frame, .tik-root')) render(false);
    else if (route().id === 'tikshortis') updateNav();
    else if (route().id === 'social' && !document.querySelector('.sg-root')) render(false);
    // The Adshortis page drawn before the config knew the mode.
    else if (route().id === 'adshortis' && document.querySelector('[data-ads-wait]')) render(false);
    else if (route().ownData) updateNav();
    else render(false);
  }

  // --- Build check (H63, H74, H75, H85, H88) ---------------------------------
  // The server writes its build id into this page (<meta name="grabbit-build">)
  // and returns it in /api/config. They differ once a new image is running.
  // Checked on boot and when the tab becomes visible again, never on
  // hashchange. A missing id on either side turns the check off.
  const BUILD_RE = /^[0-9a-f]{40}$/;
  const PAGE_BUILD = (() => {
    const m = document.querySelector('meta[name="grabbit-build"]');
    const v = m ? m.getAttribute('content') : null;
    return BUILD_RE.test(v || '') ? v : null;
  })();
  // 3.2.4: the release version is the fallback identity. Images built
  // without a stamped RELEASE_SHA report build: null, which used to turn
  // this whole check off - an old shell then persisted silently after an
  // install (tablet on v3.2.2 while 3.2.3 was live). The version meta is
  // always stamped (version.js, the one source; the footer reads it too).
  const VERSION_RE = /^\d+\.\d+\.\d+$/;
  const PAGE_VERSION = (() => {
    const m = document.querySelector('meta[name="grabbit-version"]');
    const v = m ? m.getAttribute('content') : null;
    return VERSION_RE.test(v || '') ? v : null;
  })();
  // One automatic reload per new build: if the page still carries the old id
  // afterwards, the banner shows instead of a reload loop.
  const BUILD_RELOAD_KEY = 'grabbit.hub.buildReload';
  // Idle: nothing open or kept that a reload would throw away (H75): no
  // player or sheet, no playing video, no typed text, and an empty Adshortis
  // browse store. Almost every open Adshortis page is not idle (H88).
  function buildIdle() {
    if (adsNative && !adsNative.idle()) return false;
    if (document.querySelector('[role=dialog], .tik-sheet, .sg-sheet-panel, .dm-overlay')) return false;
    for (const v of document.querySelectorAll('video')) if (!v.paused) return false;
    for (const f of document.querySelectorAll('#view input, #view textarea')) {
      if (f.type !== 'checkbox' && f.type !== 'radio' && f.type !== 'hidden' && f.value) return false;
    }
    return true;
  }
  let buildBanner = null;
  // "Grabbit was updated. Reload" (H63): role=status, never a dialog, so the
  // Ctrl+K and player key guards ignore it. It sits below the safe area and
  // below the player's top row (.f-top, .tf-side/.tf-ctl/.tf-resume), so
  // "clip N of M" stays visible; inside the fullscreen element when one is
  // open (hub.css .build-banner).
  function placeBuildBanner() {
    if (!buildBanner) return;
    const host = document.fullscreenElement || document.body;
    if (buildBanner.parentNode !== host) host.append(buildBanner);
  }
  function showBuildBanner() {
    if (!buildBanner) {
      buildBanner = h('div', { class: 'build-banner', role: 'status', 'aria-live': 'polite' },
        h('span', null, 'Grabbit was updated.'),
        h('button', { type: 'button', class: 'btn', onclick: () => location.reload() }, 'Reload'));
      document.addEventListener('fullscreenchange', placeBuildBanner);
    }
    placeBuildBanner();
  }
  function checkBuild(serverBuild, serverVersion) {
    const srvBuild = BUILD_RE.test(serverBuild || '') ? serverBuild : null;
    const srvVersion = VERSION_RE.test(serverVersion || '') ? serverVersion : null;
    const buildChanged = !!(PAGE_BUILD && srvBuild && srvBuild !== PAGE_BUILD);
    const versionChanged = !!(PAGE_VERSION && srvVersion && srvVersion !== PAGE_VERSION);
    if (!buildChanged && !versionChanged) return;
    const srv = srvBuild || srvVersion;
    if (buildIdle()) {
      let done = null;
      try { done = sessionStorage.getItem(BUILD_RELOAD_KEY); } catch { /* storage blocked */ }
      if (done !== srv) {
        let marked = false;
        try { sessionStorage.setItem(BUILD_RELOAD_KEY, srv); marked = true; } catch { /* no loop guard: banner */ }
        if (marked) { location.reload(); return; }
      }
    }
    showBuildBanner();
  }

  // --- Service-worker update checks (3.2.4) -------------------------------
  // Registration alone does not make a browser look for a new worker
  // promptly on a long-lived tablet tab. Ask explicitly on load, focus,
  // visibility return and reconnect (throttled), bypassing the HTTP cache
  // for sw.js itself (updateViaCache: 'none'). A new worker taking over
  // (controllerchange) or finishing install while this page is controlled
  // means the shell under the page changed: reload when idle (one guarded
  // attempt per identity, via checkBuild), else the Reload banner.
  let swReg = null;
  let lastUpdateCheck = 0;
  function checkForUpdate() {
    const now = Date.now();
    if (now - lastUpdateCheck < 30000) return;
    lastUpdateCheck = now;
    if (swReg) swReg.update().catch(() => { /* offline: next trigger retries */ });
    api('/api/config').then((d) => checkBuild(d && d.build, d && d.version)).catch(() => {});
  }
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // First install claiming the page is not an update.
      if (hadController) { checkForUpdate(); showBuildBanner(); }
    });
    return navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        swReg = reg;
        if (reg.waiting && hadController) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          showBuildBanner();
        }
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              showBuildBanner();
            }
          });
        });
        reg.update().catch(() => {});
        return reg;
      })
      .catch(() => null /* install is a bonus, never a blocker */);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  window.addEventListener('focus', checkForUpdate);
  window.addEventListener('pageshow', checkForUpdate);
  window.addEventListener('online', checkForUpdate);

  async function boot() {
    buildNav();
    initPrivacy();
    // PWA: the Hub shell registers the service worker itself (installable
    // from the start page, share route in the shell cache). Push reuses
    // the same registration.
    registerServiceWorker();
    render();
    await load(['config', 'summary', 'history', 'media', 'jobs', 'review', 'inbox', 'playlists', 'counters']);
    const apps = (state.summary && state.summary.apps) || [];
    if (state.summary && state.summary.brand) $('#brandSub').textContent = state.summary.brand;
    if (apps.length) {
      $('#appsList').replaceChildren(...apps.map((a) => h('li', null, h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.name, h('span', { 'aria-hidden': 'true' }, '↗')))));
      $('#appsBox').hidden = false;
    }
    settle();
    syncViewer();
    // Share/paste/tab entries act once destinations are known.
    handleEntry().catch(() => { /* the prefilled form stays for the owner */ });
    if (state.config) checkBuild(state.config.build, state.config.version);
    connectStream();
    // The health probe touches every mount; it can take a moment.
    await load(['health']);
    settle();
    // Refresh the numbers; repaint only pages without inputs of their own.
    setInterval(() => { load(['health', 'summary', 'counters']).then(() => { updateNav(); if (route().live) render(false); }); checkForUpdate(); }, 60000);
  }
  boot();
})();
