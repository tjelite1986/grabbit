'use strict';

// Bounded child processes and response bodies.
//
// Resolve runs inside an active job slot (MAX_ACTIVE_JOBS is 2), so a probe
// that hangs on a dead upstream holds its slot until the container restarts —
// two of them stop the whole queue. The download children have the server.js
// watchdog; the metadata probes (yt-dlp -j, gallery-dl -g, the xfree python
// fetch, the premium fallback) had neither a timeout nor a cap on how much
// stdout they would accumulate. These helpers give every such call both:
// SIGKILL after timeoutMs, and the child is killed as soon as stdout/stderr
// passes its byte cap instead of being buffered without limit.

const { spawn } = require('child_process');
const { scopeSignal } = require('./cancel-scope');

// runBounded(cmd, args, { timeoutMs, maxStdoutBytes, maxStderrBytes, env,
// stdio }) -> { code, out, err, timedOut, overflow, cancelled }
// Never rejects for a child that ran: a spawn failure reports code null and
// the error message in err, matching how the probe callers already treat a
// failed child as "no metadata" rather than a fatal error. Inside a cancel
// scope (cancel-scope.js) the child is also killed when the scope is aborted,
// and none is started once it has been.
function runBounded(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || 60_000;
  const maxOut = opts.maxStdoutBytes || 16 * 1024 * 1024;
  const maxErr = opts.maxStderrBytes || 1024 * 1024;
  const scope = scopeSignal();
  if (scope && scope.aborted) {
    return Promise.resolve({ code: null, out: '', err: 'cancelled', timedOut: false, overflow: false, cancelled: true });
  }
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: opts.env, stdio: opts.stdio });
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let overflow = false;
    let settled = false;
    const kill = () => {
      try {
        p.kill('SIGKILL');
      } catch { /* already gone */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    if (timer.unref) timer.unref();
    if (scope) scope.addEventListener('abort', kill, { once: true });
    const collect = (chunks, cap, isOut) => (d) => {
      const n = isOut ? (outBytes += d.length) : (errBytes += d.length);
      if (n > cap) {
        if (!overflow) {
          overflow = true;
          kill();
        }
        return; // stop accumulating; the kill is already on its way
      }
      chunks.push(d);
    };
    if (p.stdout) p.stdout.on('data', collect(outChunks, maxOut, true));
    if (p.stderr) p.stderr.on('data', collect(errChunks, maxErr, false));
    const done = (code, errText) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (scope) scope.removeEventListener('abort', kill);
      resolve({
        code,
        out: Buffer.concat(outChunks).toString('utf8'),
        err: errText !== undefined ? errText : Buffer.concat(errChunks).toString('utf8'),
        timedOut,
        overflow,
        cancelled: !!(scope && scope.aborted),
      });
    };
    p.on('error', (e) => done(null, e.message));
    p.on('close', (code) => done(code));
  });
}

// Read a fetch Response body with a byte cap, aborting the stream as soon as
// the cap is passed instead of buffering the whole body first. Returns a
// Buffer; throws an Error with code 'BODY_TOO_LARGE' over the cap.
async function readBodyCapped(res, maxBytes) {
  const declared = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    if (res.body) res.body.cancel().catch(() => {});
    const e = new Error(`response body over ${maxBytes} bytes`);
    e.code = 'BODY_TOO_LARGE';
    throw e;
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) {
      res.body.cancel().catch(() => {});
      const e = new Error(`response body over ${maxBytes} bytes`);
      e.code = 'BODY_TOO_LARGE';
      throw e;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readTextCapped(res, maxBytes) {
  return (await readBodyCapped(res, maxBytes)).toString('utf8');
}

// Buffer a fetch Response under a byte cap and hand back an equivalent
// Response, so callers keep using .ok/.json()/.text() while a hostile or
// broken upstream cannot make the process buffer an unbounded body.
async function capResponse(res, maxBytes = 16 * 1024 * 1024) {
  const buf = await readBodyCapped(res, maxBytes);
  return new Response(buf.length ? buf : null, { status: res.status, headers: res.headers });
}

module.exports = { runBounded, readBodyCapped, readTextCapped, capResponse };
