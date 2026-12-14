'use strict';

// An abort signal that follows a piece of work through its async calls.
//
// A link lookup walks through an extractor, its page loop, safeFetch() and
// runBounded(). Passing a signal by hand would change every extractor, and a
// new one that forgot it would silently keep running. Instead the two places
// that do the actual work, safeFetch() and runBounded(), read the signal of the
// scope they run in. Work started outside a scope (the job system,
// /api/download, /api/download-all, the playlist watcher) sees no signal and
// behaves exactly as before.

const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

// Run fn() so that everything it awaits can see `signal`.
const runInScope = (signal, fn) => storage.run(signal, fn);

// The signal of the current scope, or null outside one.
const scopeSignal = () => storage.getStore() || null;

// The caller's own signal combined with the scope's. Outside a scope the
// caller's signal is handed back untouched (undefined stays undefined).
function withScopeSignal(signal) {
  const scope = scopeSignal();
  if (!scope) return signal;
  return signal ? AbortSignal.any([signal, scope]) : scope;
}

// Promise.all for an extractor that runs steps side by side. In a scope, the
// first failure stops the other steps and is passed on when they have ended, so
// a lookup never gives its slot back with work still running. Outside a scope
// it is Promise.all and nothing else.
async function allInScope(steps) {
  const scope = scopeSignal();
  if (!scope) return Promise.all(steps.map((step) => step()));
  const ctrl = new AbortController();
  const signal = AbortSignal.any([scope, ctrl.signal]);
  const running = steps.map((step) => runInScope(signal, async () => step()));
  try {
    return await Promise.all(running);
  } catch (e) {
    ctrl.abort();
    await Promise.allSettled(running);
    throw e;
  }
}

module.exports = { allInScope, runInScope, scopeSignal, withScopeSignal };
