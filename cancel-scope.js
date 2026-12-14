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

module.exports = { runInScope, scopeSignal, withScopeSignal };
