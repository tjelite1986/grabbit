'use strict';
// Boot phase timing and deferred start-up work (3.2.13).
//
// The server must answer requests seconds after the container starts, even
// when the disk is saturated by other work. Heavy background engines (the
// duplicate scan and analysis, thumbnail upgrades) therefore register here
// instead of starting during module load: nothing deferred runs until
// startDeferred() is called from the listen callback, and each job then
// starts after its own delay so the first requests are not competing with
// a walk of every library folder. Phase marks make the next slow boot
// diagnosable from the log alone: one line per phase with the elapsed time
// since process start and since the previous mark.

function createBootStatus({ now = Date.now, log = console.log, setTimeoutImpl = setTimeout } = {}) {
  const startedAt = now();
  let lastMarkAt = startedAt;
  const phases = [];
  const deferred = new Map(); // name -> { name, delayMs, state, startedAt, finishedAt, error }
  let released = false;

  function mark(name) {
    const at = now();
    const phase = { name, atMs: at - startedAt, sinceLastMs: at - lastMarkAt };
    lastMarkAt = at;
    phases.push(phase);
    log(`[boot] ${name} at +${phase.atMs} ms (${phase.sinceLastMs} ms since previous phase)`);
    return phase;
  }

  function schedule(entry) {
    entry.state = 'scheduled';
    const timer = setTimeoutImpl(() => {
      entry.state = 'running';
      entry.startedAt = now();
      log(`[boot] deferred ${entry.name} starting at +${entry.startedAt - startedAt} ms`);
      Promise.resolve()
        .then(entry.fn)
        .then(() => { entry.state = 'done'; })
        .catch((e) => {
          entry.state = 'error';
          entry.error = String((e && e.message) || e);
          log(`[boot] deferred ${entry.name} failed: ${entry.error}`);
        })
        .finally(() => {
          entry.finishedAt = now();
          log(`[boot] deferred ${entry.name} ${entry.state} after ${entry.finishedAt - entry.startedAt} ms`);
        });
    }, entry.delayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // Register background work. Before release it only queues; after release
  // (the server is listening) it schedules at once.
  function defer(name, fn, delayMs = 0) {
    const entry = { name, fn, delayMs: Math.max(0, Number(delayMs) || 0), state: 'pending', startedAt: null, finishedAt: null, error: null };
    deferred.set(name, entry);
    if (released) schedule(entry);
    return entry;
  }

  // Called from the listen callback: the server answers first, then the
  // deferred engines start, staggered by their delays.
  function startDeferred() {
    if (released) return false;
    released = true;
    for (const entry of deferred.values()) if (entry.state === 'pending') schedule(entry);
    return true;
  }

  function snapshot() {
    return {
      startedAt,
      listening: released,
      phases: phases.map((p) => ({ ...p })),
      deferred: [...deferred.values()].map((e) => ({
        name: e.name, state: e.state, delayMs: e.delayMs,
        startedAt: e.startedAt, finishedAt: e.finishedAt, error: e.error,
      })),
    };
  }

  return { mark, defer, startDeferred, snapshot, startedAt };
}

module.exports = { createBootStatus };
