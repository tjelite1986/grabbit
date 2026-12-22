'use strict';
// The background analysis behind Similar Photos and Similar Videos.
//
// One loop, one file at a time, at low CPU and I/O priority. It reads files
// the exact scan has already hashed, so a picture or video is analysed once
// per content (sha256), however many copies exist. State (running / paused /
// stopped) is stored, so a restart resumes where the owner left it, and the
// loop never blocks downloads or the API: every step yields.
//
// Feature flags: DUPES_PHOTO=off, DUPES_AI=off, DUPES_VIDEO=off switch an
// engine off on this server whatever the settings say. The exact scan does
// not depend on any of them.

const fs = require('fs');
const path = require('path');
const media = require('./dupe-media');
const { hashFrame } = require('./dupe-phash');
const { classify } = require('./dupe-classify');
const ai = require('./dupe-ai');
const { groupPhotosAsync } = require('./dupe-photo');
const { Regrouper } = require('./dupe-regroup');
const { groupVideosAsync, packFrames, packProbes, PROBE_AT } = require('./dupe-video');

const STATE_KEY = 'dupes.analyze.state';
const DIRTY_KEY = 'dupes.regroup_needed';
const CFG_KEY = 'dupes.cfg';
// Bump when what a feature row holds changes; older rows are redone.
const FVERSION = { image: 1, video: 1 };

const DEFAULT_CFG = {
  photo: true,
  ai: false,
  model: 'light',
  mode: 'balanced',
  sensitivity: ai.DEFAULT_SENSITIVITY,
  video: true,
  threads: 2,
  pauseMs: 150,
  scanMbps: null,
  trashRetentionDays: 0, // manual cleanup only (owner decision 2026-11-19)
  defaultRule: 'recommended',
  showThumbnails: false,
  prevention: {
    enabled: true,
    exact: 'review',
    perceptual: 'review',
    perApp: {},
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const off = (name) => String(process.env[name] || '').toLowerCase() === 'off';

function flags() {
  return { photo: !off('DUPES_PHOTO'), ai: !off('DUPES_AI') && !off('DUPES_PHOTO'), video: !off('DUPES_VIDEO') };
}

// Reads and validates the stored settings, filling defaults.
function readCfg(store) {
  let raw = {};
  try { raw = JSON.parse(store.setting(CFG_KEY) || '{}') || {}; } catch { raw = {}; }
  return sanitizeCfg({ ...DEFAULT_CFG, ...raw, prevention: { ...DEFAULT_CFG.prevention, ...(raw.prevention || {}) } });
}

const RETENTION = [7, 14, 30, 60, 90, 0]; // 0 = manual cleanup only
const PREVENT_ACTIONS = ['skip', 'link', 'keep', 'review'];

function sanitizeCfg(c) {
  const out = { ...DEFAULT_CFG };
  out.photo = c.photo !== false;
  out.ai = c.ai === true;
  out.model = ai.MODELS[c.model] ? c.model : 'light';
  out.mode = ['strict', 'balanced', 'relaxed', 'custom'].includes(c.mode) ? c.mode : 'balanced';
  out.sensitivity = Math.max(0, Math.min(100, Math.round(Number(c.sensitivity)))) || 0;
  if (out.mode !== 'custom') out.sensitivity = ai.MODES[out.mode];
  out.video = c.video !== false;
  out.threads = Math.max(1, Math.min(4, Math.round(Number(c.threads) || 2)));
  out.pauseMs = Math.max(0, Math.min(5000, Math.round(Number(c.pauseMs)) || 0));
  out.scanMbps = c.scanMbps == null || c.scanMbps === '' ? null : Math.max(1, Math.min(500, Math.round(Number(c.scanMbps)) || 20));
  out.trashRetentionDays = RETENTION.includes(Number(c.trashRetentionDays)) ? Number(c.trashRetentionDays) : 0;
  out.defaultRule = require('./dupe-quality').RULES.includes(c.defaultRule) ? c.defaultRule : 'recommended';
  out.showThumbnails = c.showThumbnails === true;
  const p = c.prevention || {};
  const perApp = {};
  for (const [k, v] of Object.entries(p.perApp || {})) {
    if (!/^[A-Za-z0-9 _.+-]{1,40}$/.test(k) || !v || typeof v !== 'object') continue;
    perApp[k] = {
      exact: PREVENT_ACTIONS.includes(v.exact) ? v.exact : 'review',
      perceptual: v.perceptual === 'keep' ? 'keep' : 'review',
    };
  }
  out.prevention = {
    enabled: p.enabled !== false,
    exact: PREVENT_ACTIONS.includes(p.exact) ? p.exact : 'review',
    // AI and perceptual matches always go to manual review (or are ignored).
    perceptual: p.perceptual === 'keep' ? 'keep' : 'review',
    perApp,
  };
  return out;
}

// The real path of a scanned file inside its root, or null (gone, symlinked,
// outside the root).
function safePath(root, rel) {
  try {
    const r = path.resolve(root);
    const abs = path.resolve(r, rel);
    if (!abs.startsWith(r + path.sep)) return null;
    const st = fs.lstatSync(abs);
    if (!st.isFile()) return null;
    const real = fs.realpathSync(abs);
    if (real !== path.join(fs.realpathSync(r), path.relative(r, abs))) return null;
    return real;
  } catch {
    return null;
  }
}

const SCAN_RUNNING = 'The file scan is running. Regroup when it has finished.';

class Analyzer {
  // opts: store (item store), dx (dupe store), rootOf(path) -> root candidate,
  // models (ModelManager), log, now, regroup (options of the Regrouper)
  constructor(opts) {
    this.store = opts.store;
    this.dx = opts.dx;
    this.rootOf = opts.rootOf;
    this.models = opts.models;
    this.log = opts.log || ((m) => console.log(`dupes: ${m}`));
    this.now = opts.now || Date.now;
    this.media = opts.media || media;
    this.loop = null;
    this.phase = null;
    this.current = null;
    this.lastError = null;
    this.done = { image: 0, video: 0, embed: 0 };
    this.rate = [];
    // Kinds whose groups are out of date. Stored, so a restart does not
    // forget a regroup that had not run (or not finished).
    this.dirty = this.storedDirty();
    this.onGrouped = null; // called after new groups are saved
    this.actionRunning = null; // () -> whether a duplicate action is running
    this.scanRunning = null; // () -> whether a file scan is walking or hashing
    this.lastGroupStats = { photo: null, video: null };
    this.embedder = null;
    this.historyId = null;
    this.regrouper = new Regrouper(this, opts.regroup);
  }

  get state() { return this.store.setting(STATE_KEY) || 'stopped'; }
  cfg() { return readCfg(this.store); }
  running() { return this.state === 'running'; }

  boot() {
    if (this.state === 'running') this.start();
    this.regrouper.start();
  }

  start() {
    this.store.setSetting(STATE_KEY, 'running');
    if (!this.loop) {
      this.loop = this.run()
        .catch((e) => { this.lastError = e.message; this.log(`analysis stopped on an error: ${e.message}`); })
        .finally(() => { this.loop = null; this.phase = null; this.current = null; });
    }
    return this.status();
  }

  pause() { this.store.setSetting(STATE_KEY, 'paused'); return this.status(); }
  stop() { this.store.setSetting(STATE_KEY, 'stopped'); return this.status(); }

  enabled() {
    const f = flags();
    const c = this.cfg();
    return { photo: f.photo && c.photo, ai: f.ai && c.photo && c.ai, video: f.video && c.video };
  }

  async aiReady() {
    const en = this.enabled();
    if (!en.ai || !this.models || !this.models.installed(this.cfg().model) || !ai.runtime()) return null;
    const c = this.cfg();
    if (!this.embedder || this.embedder.modelId !== c.model || this.embedder.threads !== c.threads) {
      if (this.embedder) await this.embedder.close().catch(() => {});
      this.embedder = new ai.Embedder({ modelId: c.model, file: this.models.fileOf(c.model), threads: c.threads });
    }
    return this.embedder;
  }

  // What kind a content is for the engines, looking at every present copy:
  // analysed when at least one copy is original media of an enabled kind.
  accept(row) {
    const en = this.enabled();
    const members = this.store.dupeMembers(row.sha256);
    const rows = members.length ? members : [row];
    let kind = null;
    for (const m of rows) {
      const c = classify(this.rootOf(m.root) || {}, m.rel);
      if (c.cls !== 'media') continue;
      if (c.kind === 'image' && en.photo) kind = 'image';
      if (c.kind === 'video' && en.video) kind = 'video';
      if (kind) return { kind, row: m };
    }
    return null;
  }

  async run() {
    this.historyId = this.dx.historyStart('analysis', this.now());
    let processed = 0;
    while (this.running()) {
      const en = this.enabled();
      // 1. Features for new content.
      const todo = this.nextFeatureWork();
      if (todo) {
        await this.analyse(todo);
        processed++;
        await this.breathe();
        continue;
      }
      // 2. Embeddings for pictures that have features but no current vector.
      // The todo query runs first: aiReady hashes the 44 MB model file and
      // loads the ONNX runtime synchronously, which must not happen at boot
      // (or every idle pass) when there is no embedding work waiting.
      const c = this.cfg();
      const shas = en.ai ? this.dx.embeddingTodo(c.model, ai.versionOf(c.model), 5) : [];
      const emb = shas.length ? await this.aiReady() : null;
      if (emb) {
        if (shas.length) {
          for (const sha of shas) {
            if (!this.running()) break;
            await this.embedOne(sha, emb, c);
            processed++;
            await this.breathe();
          }
          continue;
        }
      }
      // 3. Wait for more work. What changed is regrouped in the background
      // once the server is quiet (dupe-regroup.js).
      if (this.historyId) {
        // A pass that found nothing to do is not history.
        if (processed) this.dx.historyEnd(this.historyId, { files: processed, outcome: 'up to date' }, this.now());
        else this.dx.historyDrop(this.historyId);
        this.historyId = null;
        processed = 0;
      }
      this.phase = 'waiting';
      this.current = null;
      for (let i = 0; i < 60 && this.running(); i++) await sleep(1000);
      if (this.running() && this.nextFeatureWork(true)) this.historyId = this.dx.historyStart('analysis', this.now());
    }
    if (this.historyId) {
      this.dx.historyEnd(this.historyId, { files: processed, outcome: this.state }, this.now());
      this.historyId = null;
    }
  }

  async breathe() {
    const c = this.cfg();
    if (c.pauseMs) await sleep(c.pauseMs);
    else await new Promise((r) => setImmediate(r));
  }

  // The next content to analyse. Pulled from the database 50 at a time;
  // content no engine reads (audio, thumbnails, an engine that is off) gets a
  // skip mark so the query moves past it. clearSkips() undoes the marks when
  // the settings change.
  nextFeatureWork(peek = false) {
    const fver = Math.min(FVERSION.image, FVERSION.video);
    if (!this.queue || !this.queue.length) {
      this.queue = [];
      for (let round = 0; round < 10 && !this.queue.length; round++) {
        const { rows } = this.dx.featureTodo({ fversion: fver, limit: 50, accept: () => true });
        if (!rows.length) return null;
        for (const r of rows) {
          const a = this.accept(r);
          if (a) this.queue.push({ sha256: r.sha256, kind: a.kind, root: a.row.root, rel: a.row.rel });
          else {
            const c = classify(this.rootOf(r.root) || {}, r.rel);
            this.dx.skipFeature(r.sha256, c.kind === 'video' ? 'video' : 'image', fver, c.cls !== 'media' ? c.what : `${c.kind} not analysed`, this.now());
          }
        }
      }
    }
    if (!this.queue.length) return null;
    return peek ? this.queue[0] : this.queue.shift();
  }

  // Settings changed: forget skip marks and queued work so the queue is
  // rebuilt under the new settings.
  resetQueue() {
    this.queue = [];
    this.dx.clearSkips();
  }

  async analyse(t) {
    this.phase = t.kind === 'image' ? 'photos' : 'videos';
    this.current = { root: t.root, rel: t.rel };
    const file = safePath(t.root, t.rel);
    if (!file) {
      this.dx.putFeature({ sha256: t.sha256, kind: t.kind, fversion: FVERSION[t.kind], error: 'file not readable' }, this.now());
      return;
    }
    const t0 = this.now();
    try {
      const meta = await this.media.probe(file);
      if (t.kind === 'image') {
        const emb = await this.aiReady();
        const img = await this.media.readImage(file, { rgb: Boolean(emb) });
        const h = hashFrame(img.gray, { rotations: true });
        this.dx.putFeature({
          sha256: t.sha256, kind: 'image', fversion: FVERSION.image, width: meta.width, height: meta.height,
          vcodec: meta.vcodec, container: meta.container, phash: h.phash, phash_rot: h.phashRot.join(','), dhash: h.dhash, sharpness: h.sharpness,
        }, this.now());
        if (emb && img.rgb) {
          const c = this.cfg();
          // An embedding failure is the AI engine's own: the pHash row above
          // stays, so the picture keeps its perceptual matching.
          try {
            const [v] = await emb.embed(img.rgb);
            this.dx.putEmbedding(t.sha256, c.model, ai.versionOf(c.model), v, null, this.now());
            this.done.embed++;
          } catch (e) {
            this.dx.putEmbedding(t.sha256, c.model, ai.versionOf(c.model), null, String(e.message || e).slice(0, 200), this.now());
          }
        }
        this.done.image++;
        this.markDirty('photo');
      } else {
        const frames = await this.media.readVideoFrames(file);
        const packed = packFrames(frames);
        const probes = meta.duration ? packProbes(await this.media.readFramesAt(file, meta.duration, PROBE_AT)) : null;
        this.dx.putFeature({
          sha256: t.sha256, kind: 'video', fversion: FVERSION.video, width: meta.width, height: meta.height, duration: meta.duration,
          fps: meta.fps, vcodec: meta.vcodec, acodec: meta.acodec, bitrate: meta.bitrate, container: meta.container,
          sharpness: packed.sharpness, frames: packed.buf, probes, error: packed.count < 3 ? 'too few distinct frames' : null,
        }, this.now());
        this.done.video++;
        this.markDirty('video');
      }
      this.rate.push({ at: this.now(), kind: t.kind, ms: this.now() - t0 });
      if (this.rate.length > 50) this.rate.shift();
    } catch (e) {
      this.dx.putFeature({ sha256: t.sha256, kind: t.kind, fversion: FVERSION[t.kind], error: String(e.message || e).slice(0, 200) }, this.now());
    }
  }

  async embedOne(sha, emb, c) {
    this.phase = 'ai';
    const members = this.store.dupeMembers(sha);
    let file = null;
    for (const m of members) {
      if (classify(this.rootOf(m.root) || {}, m.rel).cls !== 'media') continue;
      file = safePath(m.root, m.rel);
      if (file) { this.current = { root: m.root, rel: m.rel }; break; }
    }
    if (!file) return this.dx.putEmbedding(sha, c.model, ai.versionOf(c.model), null, 'file not readable', this.now());
    try {
      const t0 = this.now();
      const img = await this.media.readImage(file, { rgb: true });
      const [v] = await emb.embed(img.rgb);
      this.dx.putEmbedding(sha, c.model, ai.versionOf(c.model), v, null, this.now());
      this.done.embed++;
      this.markDirty('photo');
      this.rate.push({ at: this.now(), kind: 'ai', ms: this.now() - t0 });
      if (this.rate.length > 50) this.rate.shift();
    } catch (e) {
      this.dx.putEmbedding(sha, c.model, ai.versionOf(c.model), null, e.message, this.now());
    }
  }

  // Groups one kind now and waits for the result. See dupe-regroup.js for the
  // queue, the automatic runs and the status.
  regroup(kind, opts) { return this.regrouper.request(kind, opts).finished; }

  // The work itself, called by the queue only. `job` carries the progress and
  // allowEmpty; `between` runs between slices and throws to cancel. Grouping
  // hands the event loop back while it works; the previous groups stay in
  // place until the new ones replace them.
  async regroupNow(kind, job = {}, between = null) {
    const c = this.cfg();
    const t0 = this.now();
    const wasDirty = this.dirty[kind];
    try {
      // While a scan runs, a moved file is gone from its old place and not yet
      // read at the new one: groups made now would miss it. The old groups
      // stay, and the kind stays marked for a run after the scan.
      if (this.scanRunning && this.scanRunning()) throw new Error(SCAN_RUNNING);
      const decisions = this.dx.allDecisions();
      const feats = this.dx.featureRows(kind === 'photo' ? 'image' : 'video');
      const vecs = new Map();
      if (kind === 'photo' && this.enabled().ai) for (const e of this.dx.embeddings(c.model, ai.versionOf(c.model))) vecs.set(e.sha256, e.vec);
      // Cleared before the work: a change while it runs marks it dirty again.
      // The stored flag stays until the new groups are saved.
      this.dirty[kind] = false;
      const opts = { decisions, progress: job, between };
      const r = kind === 'photo'
        ? await groupPhotosAsync(feats, vecs, { ...opts, mode: c.mode === 'custom' ? 'balanced' : c.mode, threshold: ai.thresholdFor(c.model, c.sensitivity) })
        : await groupVideosAsync(feats, opts);
      if (between) await between();
      // Nothing found where groups should still exist is more likely a fault
      // than an answer: keep the old ones and let the owner decide.
      const before = r.groups.length || job.allowEmpty ? 0 : this.expectedGroups(kind, feats, decisions);
      if (before) {
        if (!this.dirty[kind]) this.storeDirty(kind, false);
        return { empty: true, before, groups: 0 };
      }
      job.step = 'saving';
      const run = this.now();
      this.dx.replaceGroups(kind, r.groups, run);
      if (!this.dirty[kind]) this.storeDirty(kind, false);
      if (this.onGrouped) this.onGrouped(kind);
      // A capped candidate set means some similar pairs were not compared.
      if (r.capped) this.log(`${kind} grouping compared only the first ${r.candidates} candidate pairs (memory limit); some similar copies may be missing`);
      this.lastGroupStats[kind] = { groups: r.groups.length, compared: r.compared, candidates: r.candidates, capped: !!r.capped, ms: this.now() - t0, at: this.now(), run };
      return this.lastGroupStats[kind];
    } catch (e) {
      // A cancelled run leaves the need as it was; a failed one is tried again.
      if (!e.cancelled || wasDirty) this.markDirty(kind);
      throw e;
    }
  }

  // How many saved groups should be found again: at least two of the files
  // are still here and the owner has not told them apart.
  expectedGroups(kind, feats, decisions) {
    const here = new Set(feats.map((f) => f.sha256));
    return this.dx.simGroups(kind).filter((g) => {
      const left = g.members.map((m) => m.sha256).filter((x) => here.has(x)).sort();
      return left.some((a, i) => left.slice(i + 1).some((b) => !decisions.has(`${a}|${b}`)));
    }).length;
  }

  markDirty(kind) {
    for (const k of kind ? [kind] : ['photo', 'video']) {
      this.dirty[k] = true;
      this.storeDirty(k, true);
    }
  }

  storedDirty() {
    let raw;
    try { raw = JSON.parse(this.store.setting(DIRTY_KEY) || '{}') || {}; } catch { raw = {}; }
    return { photo: raw.photo === true, video: raw.video === true };
  }

  // Written only when it changes: every analysed file marks its kind.
  storeDirty(kind, on) {
    const cur = this.storedDirty();
    if (cur[kind] === on) return;
    this.store.setSetting(DIRTY_KEY, JSON.stringify({ ...cur, [kind]: on }), this.now());
  }

  status() {
    const counts = this.dx.featureCounts();
    const get = (k) => counts.find((c) => c.kind === k) || { n: 0, ok: 0, errors: 0 };
    const c = this.cfg();
    const recent = this.rate.filter((x) => this.now() - x.at < 10 * 60 * 1000);
    const avg = (k) => {
      const xs = recent.filter((x) => x.kind === k);
      return xs.length ? Math.round(xs.reduce((s, x) => s + x.ms, 0) / xs.length) : null;
    };
    return {
      state: this.state,
      active: Boolean(this.loop),
      phase: this.phase,
      current: this.current,
      lastError: this.lastError,
      flags: flags(),
      enabled: this.enabled(),
      model: c.model,
      aiRuntime: Boolean(ai.runtime()),
      modelInstalled: this.models ? this.models.installed(c.model) : false,
      photos: { analysed: get('image').ok, errors: get('image').errors },
      videos: { analysed: get('video').ok, errors: get('video').errors },
      embeddings: this.dx.embeddingCounts(),
      msPerImage: avg('image'),
      msPerVideo: avg('video'),
      msPerEmbedding: avg('ai'),
      done: this.done,
      grouping: this.lastGroupStats,
      regroup: this.regrouper.status(),
    };
  }
}

module.exports = { Analyzer, SCAN_RUNNING, readCfg, sanitizeCfg, DEFAULT_CFG, CFG_KEY, STATE_KEY, DIRTY_KEY, flags, safePath, FVERSION, RETENTION };
