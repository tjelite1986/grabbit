'use strict';
// Runs the grouping behind Similar Photos and Similar Videos as one
// background job at a time: photos and videos share the queue, a request for
// a kind that already runs or waits gets that job back, and the API never
// waits for the result.
//
// A kind needs regrouping when its features, settings or decisions changed
// (Analyzer.dirty, stored) or when its saved groups were made by another
// GROUP_VERSION. An automatic run waits until the server has been quiet for
// QUIET_MS; the owner's button does not. Grouping writes the group table and
// its own state only: it never touches a file, the trash or a decision.

const os = require('os');

const STATE_KEY = 'dupes.regroup.state';
// Bump when the grouping of a kind changes what it finds: the saved groups
// are then made again, once.
const GROUP_VERSION = { photo: 1, video: 1 };
const KINDS = ['photo', 'video'];
const QUIET_MS = 5 * 60 * 1000;
const TICK_MS = 10 * 1000;
// An automatic run that failed, or that took the server down with it, is not
// tried again before this; one the owner cancelled waits a day.
const RETRY_MS = 60 * 60 * 1000;
const CANCEL_HOLD_MS = 24 * 60 * 60 * 1000;
// The pause after each 20 ms of work while something else needs the machine.
const YIELD_MS = 100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cancelled extends Error {
  constructor() { super('The regroup was cancelled'); this.cancelled = true; }
}

class Regrouper {
  // an: the Analyzer. opts:
  //   activity() -> null, or why the machine is busy ('downloads are running')
  //   load() -> the 1-minute system load; cpus; now; log
  constructor(an, opts = {}) {
    this.an = an;
    this.store = an.store;
    this.now = opts.now || an.now;
    this.log = opts.log || an.log;
    this.activity = opts.activity || (() => null);
    this.load = opts.load || (() => os.loadavg()[0]);
    this.cpus = opts.cpus || os.cpus().length || 1;
    this.yieldMs = opts.yieldMs != null ? opts.yieldMs : YIELD_MS;
    this.current = null;
    this.queue = [];
    this.quietSince = null;
    this.waitingFor = null;
    this.timer = null;
    this.seq = 0;
  }

  // --- what is stored -------------------------------------------------------------
  // Per kind: version + run + groups (the mark of the last saved grouping),
  // last, failure, retryAt, empty (a result of 0 groups waiting for a yes).
  stored() {
    let raw;
    try { raw = JSON.parse(this.store.setting(STATE_KEY) || '{}') || {}; } catch { raw = {}; }
    const one = (k) => (raw[k] && typeof raw[k] === 'object' && !Array.isArray(raw[k]) ? raw[k] : {});
    return { photo: one('photo'), video: one('video') };
  }

  patch(kind, change) {
    const all = this.stored();
    all[kind] = { ...all[kind], ...change };
    this.store.setSetting(STATE_KEY, JSON.stringify(all), this.now());
  }

  // Whether the saved groups come from another version of the grouping. The
  // run stamp is compared too: after a rollback the older build saves groups
  // without touching the mark.
  outdated(kind, st = this.stored()[kind]) {
    if (st.version !== GROUP_VERSION[kind]) return true;
    const { n, run } = this.an.dx.groupRun(kind);
    return n ? run !== st.run : st.groups > 0;
  }

  // --- the queue ------------------------------------------------------------------
  // Starts or queues a kind and returns its job at once. allowEmpty: the owner
  // said yes to a result without any group.
  request(kind, { auto = false, by = null, allowEmpty = false } = {}) {
    if (!KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
    const known = this.current && this.current.kind === kind ? this.current : this.queue.find((j) => j.kind === kind);
    if (known) {
      if (allowEmpty) known.allowEmpty = true;
      return known;
    }
    const job = { id: ++this.seq, kind, auto, by, allowEmpty, step: 'queued', done: 0, total: 0, requestedAt: this.now(), startedAt: null, cancelled: false };
    job.finished = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    job.finished.catch(() => {}); // the outcome is stored; nobody has to wait for it
    this.queue.push(job);
    this.pump();
    return job;
  }

  pump() {
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift();
    this.current = job;
    // The slot is free before anyone hears the result: a request made right
    // after it is a new run, not this finished one.
    const free = (tell) => (x) => { this.current = null; tell(x); this.pump(); };
    this.run(job).then(free(job.resolve), free(job.reject));
  }

  async run(job) {
    const { kind } = job;
    job.startedAt = this.now();
    job.step = 'finding candidates';
    try {
      // Written before the work, so a run that takes the server down is not
      // started again as soon as it is back.
      this.patch(kind, { retryAt: this.now() + RETRY_MS });
      await new Promise((r) => setImmediate(r)); // the request is answered first
      const r = await this.an.regroupNow(kind, job, () => this.between(job));
      const ms = this.now() - job.startedAt;
      const base = { retryAt: null, failure: null };
      if (r.empty) {
        this.patch(kind, { ...base, empty: { at: this.now(), before: r.before, version: GROUP_VERSION[kind] } });
        this.log(`${kind} grouping found no groups where there were ${r.before}; the old groups are kept until the owner confirms`);
      } else {
        this.patch(kind, {
          ...base, empty: null, version: GROUP_VERSION[kind], run: r.run, groups: r.groups,
          last: { at: this.now(), groups: r.groups, compared: r.compared, candidates: r.candidates, capped: r.capped, ms, auto: job.auto },
        });
        this.log(`${kind} grouping saved ${r.groups} groups in ${Math.round(ms / 1000)} s (${job.auto ? 'automatic' : `by ${job.by || 'owner'}`})`);
      }
      return r;
    } catch (e) {
      this.fail(job, e);
      throw e;
    }
  }

  // The old groups are still in place: they are replaced in one transaction.
  fail(job, e) {
    const at = this.now();
    this.patch(job.kind, {
      retryAt: at + (e.cancelled ? CANCEL_HOLD_MS : RETRY_MS),
      failure: { at, outcome: e.cancelled ? 'cancelled' : 'failed', error: e.cancelled ? null : String(e.message || e).slice(0, 200) },
    });
    this.log(`${job.kind} grouping ${e.cancelled ? 'cancelled' : `failed: ${e.message}`}; the old groups are kept`);
  }

  // Between two slices of work: stop when asked to, slow down when something
  // else needs the machine.
  async between(job) {
    if (!job.cancelled && this.yieldMs && this.othersActive()) await sleep(this.yieldMs);
    if (job.cancelled) throw new Cancelled();
  }

  // Cancels the running and waiting jobs (of one kind when given). Saving is
  // one step that nothing can interrupt, so a job is either cancelled with
  // the old groups in place or finished. Returns how many were cancelled.
  cancel(kind = null) {
    const hit = (j) => j && !j.cancelled && (!kind || j.kind === kind);
    let n = 0;
    for (const j of this.queue.filter(hit)) {
      this.queue.splice(this.queue.indexOf(j), 1);
      const e = new Cancelled();
      this.fail(j, e);
      j.reject(e);
      n++;
    }
    if (hit(this.current)) { this.current.cancelled = true; n++; }
    return n;
  }

  // --- automatic runs ---------------------------------------------------------------
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try { this.tick(); } catch (e) { this.log(`the automatic regroup could not be checked: ${e.message}`); }
    }, TICK_MS);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  // Whether a kind is waiting for an automatic run. An empty result that
  // waits for the owner's answer is not repeated until something changes.
  needed(kind, st = this.stored()[kind]) {
    if (!this.an.enabled()[kind]) return false;
    if (this.an.dirty[kind]) return true;
    return this.outdated(kind, st) && !(st.empty && st.empty.version === GROUP_VERSION[kind]);
  }

  othersActive() {
    return this.activity() || (this.an.actionRunning && this.an.actionRunning() ? 'a duplicate action is running' : null);
  }

  // Why an automatic run may not start now, or null.
  busyReason() {
    const a = this.an;
    const other = this.othersActive();
    if (other) return other;
    if (!a.running()) return `the analysis is ${a.state}`;
    if (a.phase !== 'waiting' || a.nextFeatureWork(true)) return 'the analysis is reading files';
    if (this.load() >= this.cpus / 2) return 'the server is busy';
    return null;
  }

  tick() {
    const idle = (why = null) => { this.quietSince = null; this.waitingFor = why; };
    if (this.current || this.queue.length) return idle();
    const st = this.stored();
    const due = KINDS.filter((k) => this.needed(k, st[k]) && !(st[k].retryAt > this.now()));
    if (!due.length) return idle();
    const why = this.busyReason();
    if (why) return idle(why);
    this.waitingFor = 'a few quiet minutes';
    if (this.quietSince == null) this.quietSince = this.now();
    if (this.now() - this.quietSince < QUIET_MS) return undefined;
    idle();
    // One at a time: the other kind waits for a quiet moment of its own, since
    // the server may be busy or the analysis paused when this run is done.
    this.request(due[0], { auto: true });
    return undefined;
  }

  status() {
    const st = this.stored();
    const out = {};
    for (const kind of KINDS) {
      const s = st[kind];
      const job = this.current && this.current.kind === kind ? this.current : this.queue.find((j) => j.kind === kind);
      const needed = this.needed(kind, s);
      const postponed = needed && s.retryAt > this.now() ? s.retryAt : null;
      out[kind] = {
        state: job ? (job === this.current ? 'running' : 'queued') : needed ? 'waiting' : 'idle',
        job: job ? { id: job.id, auto: job.auto, step: job.step, done: job.done, total: job.total, startedAt: job.startedAt, cancelling: job.cancelled } : null,
        waitingFor: job || !needed || postponed ? null : this.waitingFor || 'a few quiet minutes',
        postponedUntil: job ? null : postponed,
        // Only groups someone can look at can be outdated.
        outdated: this.outdated(kind, s) && this.an.dx.groupRun(kind).n > 0,
        empty: s.empty ? { at: s.empty.at, before: s.empty.before } : null,
        last: s.last || null,
        failure: s.failure || null,
      };
    }
    return out;
  }
}

module.exports = { Regrouper, GROUP_VERSION, STATE_KEY, QUIET_MS, RETRY_MS, CANCEL_HOLD_MS };
