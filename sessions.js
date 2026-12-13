'use strict';
// Login sessions with a server-side lifetime and revocation.
//
// Before this, the owner cookie was a deterministic HMAC of the secret: the
// same value at every login, accepted forever (the 30-day cookie Max-Age was
// only a hint to the browser), and logout cleared the browser's copy while
// the value itself stayed valid. A leaked cookie could not be ended short
// of rotating the secret, which signed everyone out.
//
// A session value is now "gs1.<subject>.<sid>.<exp>.<mac>": subject is
// "owner" or a GDA client id, sid is 128 random bits, exp is the expiry in
// epoch seconds, and mac is HMAC-SHA256 over the grabbit-auth-v1 salt, the
// subject, the caller's key material (the owner secret itself for the
// owner, the client's current password hash for an app client), the sid and
// the expiry. Changing the password or GRABBIT_SECRET therefore ends every
// session, as before; changing an app client's password ends its sessions,
// as before. What is new: the expiry is enforced by the server, each login
// gets its own sid, and logout revokes that sid in a small state file, so
// replaying the cookie afterwards is refused.
//
// The lifetime is 30 days, the Max-Age the cookie already carried, so a
// sender app that stores its password and signs in again when a request is
// refused sees no new behaviour; it only has to sign in once more after an
// upgrade that introduces this format, because pre-upgrade cookies carry no
// sid or expiry and are not accepted.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./state-file');

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const SUBJECT_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function macFor(secret, subject, keyMaterial, sid, exp) {
  return crypto
    .createHmac('sha256', secret)
    .update(`grabbit-auth-v1|${subject}|${keyMaterial}|${sid}|${exp}`)
    .digest('hex');
}

// Parse without trusting: { subject, sid, exp, mac } or null.
function parseSession(value) {
  const m = /^gs1\.([a-z0-9][a-z0-9-]{1,39})\.([0-9a-f]{32})\.(\d{1,12})\.([0-9a-f]{64})$/.exec(String(value || ''));
  if (!m) return null;
  return { subject: m[1], sid: m[2], exp: Number(m[3]), mac: m[4] };
}

function createSessions({ file, secret, ttlMs = SESSION_TTL_MS, now = () => Date.now(), log = console }) {
  let revoked = null; // Map sid -> exp (epoch seconds), loaded lazily

  function load() {
    if (revoked) return revoked;
    revoked = new Map();
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') log.error(`sessions: ${file} unreadable (${e.message}); revoked sessions are forgotten`);
      return revoked;
    }
    const nowSec = Math.floor(now() / 1000);
    for (const [sid, exp] of Object.entries((raw && raw.revoked) || {})) {
      if (/^[0-9a-f]{32}$/.test(sid) && Number.isFinite(exp) && exp > nowSec) revoked.set(sid, exp);
    }
    return revoked;
  }

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, { revoked: Object.fromEntries(load()) }, { mode: 0o600 });
  }

  function issue(subject, keyMaterial) {
    if (!SUBJECT_RE.test(subject)) throw new Error(`bad session subject ${subject}`);
    const sid = crypto.randomBytes(16).toString('hex');
    const exp = Math.floor((now() + ttlMs) / 1000);
    return `gs1.${subject}.${sid}.${exp}.${macFor(secret, subject, keyMaterial, sid, exp)}`;
  }

  // The parsed session when the value is genuine, unexpired and not revoked
  // for exactly this subject and key material; otherwise null.
  function verify(value, subject, keyMaterial) {
    const s = parseSession(value);
    if (!s || s.subject !== subject) return null;
    if (s.exp <= Math.floor(now() / 1000)) return null;
    if (!safeEqualHex(macFor(secret, subject, keyMaterial, s.sid, s.exp), s.mac)) return null;
    if (load().has(s.sid)) return null;
    return s;
  }

  // End one session. Only a verified session is revoked by the caller, so
  // this never needs to trust the sid it is handed beyond storing it.
  function revoke(sid, exp) {
    const map = load();
    const nowSec = Math.floor(now() / 1000);
    for (const [k, v] of map) if (v <= nowSec) map.delete(k);
    map.set(sid, exp);
    save();
  }

  return { issue, verify, revoke, ttlMs };
}

module.exports = { createSessions, parseSession, SESSION_TTL_MS };
