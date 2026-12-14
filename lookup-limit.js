'use strict';

// The limiter in front of GET /api/resolve and GET /api/profile.
//
// Each lookup starts a child process or a page loop. Without a limit, a caller
// in a loop could start any number of them, and they kept running after the
// caller hung up. The gate bounds three things:
//  - how many lookups run at once. Internal callers (the shared token) may use
//    only some of the slots and some of the queue, so a misbehaving app cannot
//    lock the owner out of the web UI;
//  - how long one request may take, counted from arrival, so time spent in the
//    queue is part of it;
//  - what happens when the caller goes away: the work is aborted through
//    cancel-scope.js.
//
// A slot is given back when the work has really stopped, not when the caller
// got its answer. Otherwise a caller that hangs up and retries could still
// stack processes.

const { runInScope } = require('./cancel-scope');

const LIMITS = {
  maxActive: 3,
  maxInternalActive: 2,
  maxQueued: 10,
  maxInternalQueued: 5,
  // TikShortis gives up after 120 s; answer it just before that.
  internalTimeoutMs: 110_000,
  // A large profile listing walks many pages one after another.
  ownerTimeoutMs: 10 * 60_000,
  retryAfterSeconds: 10,
};

// code: LOOKUP_BUSY (429), LOOKUP_TIMEOUT (422: a 5xx body would be replaced
// by Cloudflare) or LOOKUP_CANCELLED (the caller is gone; nothing to answer).
class LookupError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'LookupError';
    this.code = code;
    this.status = status;
  }
}

const busy = () => new LookupError('LOOKUP_BUSY', 429, 'Too many link lookups right now. Try again in a moment.');
const timedOut = () => new LookupError('LOOKUP_TIMEOUT', 422, 'The lookup took too long and was stopped.');
const cancelled = () => new LookupError('LOOKUP_CANCELLED', 499, 'The caller went away.');

function createLookupGate(overrides = {}) {
  const limits = { ...LIMITS, ...overrides };
  const active = { total: 0, internal: 0 };
  const queue = [];

  const hasSlot = (internal) =>
    active.total < limits.maxActive && (!internal || active.internal < limits.maxInternalActive);

  function take(internal) {
    active.total++;
    if (internal) active.internal++;
  }

  function release(internal) {
    active.total--;
    if (internal) active.internal--;
    // Oldest first, skipping internal callers that are at their own cap.
    for (let i = 0; i < queue.length && active.total < limits.maxActive; ) {
      if (!hasSlot(queue[i].internal)) {
        i++;
        continue;
      }
      const [next] = queue.splice(i, 1);
      take(next.internal);
      next.start();
    }
  }

  // Run fn() in a slot. Resolves or rejects as fn does, or rejects with a
  // LookupError. `signal` is aborted when the caller disconnects.
  function run({ internal = false, signal = null } = {}, fn) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(cancelled());
      const ctrl = new AbortController();
      let entry = null;
      const onGone = () => stop(cancelled());
      const timer = setTimeout(
        // Still waiting for a slot means the gate was busy, not the site slow.
        () => stop(entry && queue.includes(entry) ? busy() : timedOut()),
        internal ? limits.internalTimeoutMs : limits.ownerTimeoutMs
      );
      if (timer.unref) timer.unref();
      const settle = () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onGone);
      };
      // Answer the caller now and tell the work to stop; the slot follows when
      // the work has ended.
      function stop(error) {
        settle();
        const i = entry ? queue.indexOf(entry) : -1;
        if (i >= 0) queue.splice(i, 1);
        reject(error);
        ctrl.abort(error);
      }
      const start = () => {
        Promise.resolve()
          .then(() => runInScope(ctrl.signal, fn))
          .then(resolve, reject) // no-ops when stop() has already answered
          .finally(() => {
            settle();
            // A safety net: an extractor runs parallel steps with allInScope(),
            // which waits for them; anything else left running is told to stop.
            ctrl.abort();
            release(internal);
          });
      };

      if (hasSlot(internal)) {
        take(internal);
        start();
      } else {
        const waiting = queue.filter((q) => q.internal).length;
        if (queue.length >= limits.maxQueued || (internal && waiting >= limits.maxInternalQueued)) {
          settle();
          return reject(busy());
        }
        entry = { internal, start };
        queue.push(entry);
      }
      if (signal) signal.addEventListener('abort', onGone, { once: true });
    });
  }

  return {
    run,
    limits,
    stats: () => ({ active: active.total, activeInternal: active.internal, queued: queue.length }),
  };
}

// An abort signal that fires when the client disconnects before the response
// has been sent.
function disconnectSignal(req, res) {
  const ctrl = new AbortController();
  if (res.destroyed || (req.socket && req.socket.destroyed)) ctrl.abort();
  else res.once('close', () => { if (!res.writableFinished) ctrl.abort(); });
  return ctrl.signal;
}

// Answer a LookupError. Returns false for any other error, which the route
// then handles itself.
function sendLookupError(res, error, limits = LIMITS) {
  if (!(error instanceof LookupError)) return false;
  if (error.code === 'LOOKUP_CANCELLED' || res.headersSent || res.destroyed) return true;
  if (error.status === 429) res.setHeader('Retry-After', String(limits.retryAfterSeconds));
  res.status(error.status).json({ ok: false, error: error.message, code: error.code });
  return true;
}

module.exports = { createLookupGate, disconnectSignal, sendLookupError, LookupError, LIMITS };
