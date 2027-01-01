'use strict';
// Smart Duplicate Manager 2.0: the service behind /api/hub/dupes/v2/*.
//
// It joins the exact scan (file_hashes), the engines' groups (dupes.db), the
// item store (what a file is to Grabbit), the app adapters (what a file is to
// its app) and the trash, and it is the only place that decides what may
// happen to a copy:
//
// - Grabbit's own folders: a copy can go to Grabbit's trash, or two identical
//   copies can be merged into one stored file with two names.
// - An app's library (TikShortis): the app merges identical copies itself, so
//   both posts keep their own metadata, likes and comments.
// - Anything else is shown with the concrete reason it stays and what would
//   let it go.
//
// Destructive steps re-check the files' identity at the moment they run; a
// scan result alone never deletes anything. One destructive operation runs at
// a time.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { classify, audienceOf, stricterAudience, relatedRenditions } = require('./dupe-classify');
const quality = require('./dupe-quality');
const { TrashError, replaceWith, isLocalNearTrash, credibleLinked } = require('./dupe-trash');
const { AdapterError, noAdapterReason } = require('./dupe-adapters');
const { signatureOf } = require('./dupe-store');
const { hashFrame, hamming } = require('./dupe-phash');
const ai = require('./dupe-ai');
const { readCfg, sanitizeCfg, CFG_KEY, flags } = require('./dupe-analyzer');

function sizeText(n) {
  const u = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return i ? `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}` : `${n} bytes`;
}

class DupeError extends Error {
  constructor(message, status = 400, fix = null) {
    super(message);
    this.status = status;
    this.fix = fix;
  }
}

const TABS = ['identical', 'photos', 'videos', 'cache'];
const SORTS = ['space', 'similarity', 'size', 'newest', 'oldest', 'type'];
const MAX_BATCH_GROUPS = 2000;
// A short fingerprint of a group as the page showed it, sent back with an
// action so that it reaches what the owner saw. Two halves: the contents, all a
// decision is about, and the plan: which file stands for each content, what can
// be done with it and which copy stays. A removal needs both, so it never takes
// another file with the same bytes, or a copy the page said would stay. The
// full list grows with the group, and a batch names up to 2000 of them.
const short = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const markOf = (signature, members, keepId) => short(signature) + short(JSON.stringify([keepId, members
  .map((m) => [m.id, m.sha256, m.action || null, Boolean(m.suggested), Boolean(m.recommended), m.holdTo || m.linkTo || m.deleteTo || m.holdImportTo || null])
  .sort((a, b) => a[0] - b[0])]));
const sameContents = (a, b) => String(a).slice(0, 16) === String(b).slice(0, 16);
// Actions that take copies out of their folder.
const REMOVING = new Set(['keep_selected', 'trash_extras', 'merge', 'hold', 'delete']);
// The trash reason for an app copy no post used, held by the app on request.
const APP_HOLD_REASON = 'Held in the app (no post used it)';
// The trash reason for a post the app soft-deleted at Grabbit's request.
const APP_DELETE_REASON = 'Deleted post in the app (duplicate copy)';
// A near duplicate is a different file, so its post delete is recorded
// apart: the kept copy is named (keep_sha256) and verified again before a
// permanent delete, and the retention purge never takes it on its own.
const APP_NEAR_DELETE_REASON = 'Deleted post in the app (near duplicate, different file kept)';
// A copy the app already processed, held by the app from its import
// folder's .processed/ area against a named surviving library copy.
const APP_IMPORT_HOLD_REASON = 'Held processed import copy in the app (identical library copy kept)';
const APP_IMPORT_NEAR_HOLD_REASON = 'Held processed import copy in the app (near duplicate, different library file kept)';
const KEEPER_VERIFIED_REASONS = new Set([APP_NEAR_DELETE_REASON, APP_IMPORT_HOLD_REASON, APP_IMPORT_NEAR_HOLD_REASON]);
// An app-held entry kept against a different file: permanent deletion
// rests on that one kept copy, so only the owner purges it, never the
// retention clock.
const isNearAppEntry = (e) => Boolean(e) && (e.reason === APP_NEAR_DELETE_REASON || e.reason === APP_IMPORT_NEAR_HOLD_REASON
  || (e.keep_sha256 && e.keep_sha256 !== e.sha256));
// How many similar-group copies one refs refresh asks the apps about.
// Exact groups are asked in full, as before; similar groups can be many,
// so their refs are fetched in bounded batches (a copy without a current
// answer is simply never offered for a post delete: fail closed).
const MAX_SIMILAR_REFS = 200;
// How long an app's audience answer for one of its copies holds.
const AUD_TTL_MS = 60 * 1000;
// How long an app's answer about which posts use a copy is trusted for the
// plan. A merge always asks again right before it runs (see applyMember).
const REFS_TTL_MS = 10 * 60 * 1000;

const sha256File = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
});

// What a removing action leaves as a note. The copies that stayed were not
// judged against each other, so this review is for that exact group only.
const REMOVED_NOTE = 'Copies removed';
// What Keep leaves. Older builds left no note for either, so a 'reviewed' row
// without one may be a removal and also counts for its exact group only.
const KEPT_NOTE = 'Group reviewed';

// Reviews of one kind, for finding the ones about the same files after a
// regroup changed which files are in a group.
class ReviewIndex {
  constructor(reviews) {
    this.by = new Map(); // "prefix:sha" -> reviews naming it
    for (const r of reviews.values()) {
      if (r.decision === 'reviewed' && (!r.note || r.note === REMOVED_NOTE)) continue;
      const cut = r.signature.indexOf(':');
      const prefix = r.signature.slice(0, cut);
      const rv = { ...r, shas: new Set(r.signature.slice(cut + 1).split(',')) };
      for (const sha of rv.shas) {
        const k = `${prefix}:${sha}`;
        if (!this.by.has(k)) this.by.set(k, []);
        this.by.get(k).push(rv);
      }
    }
  }

  // The newest review of a group that held all of these files, or null: a
  // group that only lost files is still the judged one. Of two from the same
  // moment the smaller group is the more specific answer.
  covering(prefix, shas) {
    return (this.by.get(`${prefix}:${shas[0]}`) || [])
      .filter((r) => shas.every((x) => r.shas.has(x)))
      .sort((a, b) => b.at - a.at || a.shas.size - b.shas.size)[0] || null;
  }

  // The review that shares the most files (two or more) with a group that
  // also has files nobody judged: { decision, at, added }, or null.
  earlier(prefix, shas) {
    const found = new Map(); // review -> how many of the files it names
    for (const x of shas) {
      for (const r of this.by.get(`${prefix}:${x}`) || []) if (r.decision !== 'open') found.set(r, (found.get(r) || 0) + 1);
    }
    const [top] = [...found].map(([r, n]) => ({ r, n })).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n || b.r.at - a.r.at);
    return top ? { decision: top.r.decision, at: top.r.at, added: shas.length - top.n } : null;
  }
}

class DupeService {
  constructor(o) {
    this.store = o.store;
    this.db = o.store.raw;
    this.dx = o.dx;
    this.roots = o.roots;
    this.rootOf = o.rootOf;
    this.trash = o.trash;
    this.analyzer = o.analyzer || null;
    this.scanner = o.scanner || null;
    this.adapters = o.adapters || new Map(); // root path -> AppAdapter
    this.models = o.models || null;
    this.log = o.log || ((m) => console.log(`dupes: ${m}`));
    this.now = o.now || Date.now;
    this.cache = null;
    // New groups show at once, not when the cached list runs out.
    if (this.analyzer) {
      this.analyzer.onGrouped = () => this.invalidate();
      this.analyzer.actionRunning = () => Boolean(this.busy);
      this.analyzer.scanRunning = () => Boolean(this.scanner && ['walking', 'hashing'].includes(this.scanner.phase));
    }
    // What a mixed-audience app (egram) reported for its copies:
    // "root\0rel" -> { aud: 'general' | 'adult', ino, mtime, at }. An answer
    // holds for AUD_TTL_MS only: a post's audience can change in the app
    // without the media file changing, so it is asked again after that.
    this.appAud = new Map();
    this.audBusy = null;
    this.audRetryAt = new Map(); // root -> time before which a failed app is not asked again
    this.busy = null;
    this.lookupCache = new Map();
    // Which posts an app reported for its copies: "root\0rel" ->
    // { used, refs, deleted, ino, mtime, at }. used = how many live posts use
    // the copy; 0 with refs > 0 and deleted set means every post that used it
    // is soft-deleted in the app (the file stays until the app purges it).
    // Read by planExact.
    this.appRefs = new Map();
    this.refsBusy = null;
    this.refsRetryAt = new Map(); // root -> time before which a failed app is not asked again
  }

  cfg() { return readCfg(this.store); }

  setCfg(patch, by, { confirmRetention = false } = {}) {
    const before = this.cfg();
    const next = sanitizeCfg({ ...before, ...patch, prevention: { ...before.prevention, ...(patch.prevention || {}) } });
    // A shorter hold time applies at the next hourly purge, so it needs its
    // own confirmation, with the number of held copies it would delete.
    const shorter = next.trashRetentionDays && (!before.trashRetentionDays || next.trashRetentionDays < before.trashRetentionDays);
    if (shorter && !confirmRetention) {
      const cut = this.now() - next.trashRetentionDays * 86400000;
      // Near entries are never deleted by the retention clock, so they are
      // not part of what a shorter hold time would delete.
      const due = this.trashEntries().filter((t) => !t.near && t.at < cut);
      const size = sizeText(due.reduce((n, t) => n + t.bytes, 0));
      throw new DupeError(`Keeping removed copies for ${next.trashRetentionDays} days deletes ${due.length} held ${due.length === 1 ? 'copy' : 'copies'} (${size}) within the hour. Confirm the shorter time to save it.`, 409);
    }
    this.store.setSetting(CFG_KEY, JSON.stringify(next), this.now());
    if (this.analyzer) {
      const engines = ['photo', 'ai', 'video', 'model'];
      if (engines.some((k) => before[k] !== next[k])) this.analyzer.resetQueue();
      if (['mode', 'sensitivity', 'model', 'ai', 'photo'].some((k) => before[k] !== next[k])) this.analyzer.markDirty('photo');
      if (before.video !== next.video) this.analyzer.markDirty('video');
    }
    if (this.scanner && next.scanMbps !== before.scanMbps) this.scanner.setRate(next.scanMbps);
    this.invalidate();
    this.log(`settings changed by ${by || 'owner'}`);
    return next;
  }

  invalidate() { this.cache = null; }

  // An app call that failed is closed in the journal. One the app stopped
  // answering half way stays pending: the app may have carried it out, so
  // the trash page lists it until the owner has checked it in the app.
  opFailed(opId, err) {
    if (err && err.appDone) return; // the app did it; recordAppDone kept it pending
    if (err && err.stalled) {
      if (err.appRef) {
        try { this.dx.opNote(opId, { appRef: err.appRef }); } catch {}
      }
      return;
    }
    this.dx.opEnd(opId, false, { error: err && err.message }, this.now());
  }

  // The app reported the change done; Grabbit's own record of it (`write`)
  // and the journal row that closes the operation go in one transaction. A
  // local failure there is not the app refusing: the operation stays
  // pending with the app's reference noted, so the owner can find it.
  recordAppDone(opId, ad, { ref = null, result = {} }, write) {
    try {
      const run = () => {
        const out = write();
        this.dx.opEnd(opId, true, { result }, this.now());
        return out;
      };
      return this.dx.tx ? this.dx.tx(run) : run();
    } catch (e) {
      try { this.dx.opNote(opId, { appRef: ref, appDone: true }); } catch {}
      this.log(`${ad.app} carried out operation ${opId}, but Grabbit could not record it: ${e.message}`);
      throw Object.assign(new DupeError(`${ad.app} carried this out, but Grabbit could not record it (${e.message})`, 424), {
        appDone: true, fix: `It is listed under unfinished operations${ref ? ` (${ad.app} entry ${ref})` : ''}; nothing needs to be done in ${ad.app}.`,
      });
    }
  }

  // Pending journal rows older than any running call (the adapter gives up
  // after its timeout), with what the owner should look at.
  unfinishedOps() {
    const cut = this.now() - 2 * 60 * 1000;
    const apps = new Map([...this.adapters.values()].map((a) => [a.id, a.app]));
    return this.dx.opsPending().filter((o) => o.at < cut).map((o) => {
      let p = {};
      try { p = JSON.parse(o.payload) || {}; } catch {}
      let res = {};
      try { res = JSON.parse(o.result) || {}; } catch {}
      if (o.adapter === 'grabbit' && o.op === 'merge-local') {
        const where = path.join(p.root || '', p.from || '');
        const keepWhere = path.join(p.keep_root || '', p.keep_rel || '');
        const check = res.keptCopy
          ? `The merge was refused because a file changed meanwhile. ${where} was left alone, and an extra copy stays at ${res.keptCopy}; compare it with ${where} and ${keepWhere} by hand, then mark this checked. Nothing is completed or undone automatically.`
          : `Grabbit stopped while merging ${where} into ${keepWhere}. ${where} holds either its original file or a link to the kept file, and the original copy may be in the trash folder as ${p.trashName} (and may already be listed in the trash); a staging file (${p.tmp}), an .aside- name beside it, or a .part file in the trash folder may also remain. Compare them by hand, then mark this checked; nothing is completed or undone automatically.`;
        return { id: o.id, app: 'Grabbit', op: o.op, what: `Merge ${p.from} into ${p.keep_rel}`, check, appRef: null, at: o.at };
      }
      if (o.adapter === 'grabbit' && o.op === 'trash') {
        const where = path.join(p.root || '', p.from || '');
        const check = res.keptCopy
          ? `The move was refused because a file changed meanwhile. ${where} was left alone, and an extra copy of the earlier file stays at ${res.keptCopy}; delete that copy by hand once you have compared them.`
          : `Grabbit stopped while moving ${where} to the trash. If the file is gone from its folder, it is in the trash folder as ${p.trashName}; move it back by hand. If it is still in its folder, nothing happened.`;
        return { id: o.id, app: 'Grabbit', op: o.op, what: `Move ${p.from} to the trash`, check, appRef: null, at: o.at };
      }
      const app = apps.get(o.adapter) || o.adapter;
      const what = o.op === 'link' ? `Share ${p.drop} with ${p.keep}`
        : o.op === 'hold' ? `Hold ${p.drop} (no post used it)`
        : o.op === 'delete-post' ? `Delete the post using ${p.drop}${p.near ? ' (near duplicate)' : ''}`
        : o.op === 'hold-import' ? `Hold the processed import copy ${p.drop}`
        : o.op === 'restore' ? `Restore held copy ${p.ref}`
          : o.op === 'purge' ? `Delete held copy ${p.ref} for good`
            : `${o.op.replace('cache-', 'Cache ')}`;
      const check = o.op === 'link' ? `Open ${p.drop} in ${app}: if it now shows the kept file, the share went through and the copy is in ${app}'s trash.`
        : o.op === 'hold' ? `Check whether ${p.drop} is still in ${app}'s library folder; if it is gone, it is in ${app}'s dedupe trash.`
        : o.op === 'delete-post' ? `Check whether the post using ${p.drop} is deleted in ${app}; if it is, restore or purge it in ${app} itself, because Grabbit has no trash record for it.`
        : o.op === 'hold-import' ? `Check whether ${p.drop} is still in ${app}'s import folder; if it is gone, ${app} holds it, and it is restored or purged in ${app} itself, because Grabbit has no trash record for it.`
        : o.op === 'restore' ? `Check whether the item is back in ${app}; if not, restore it again.`
          : o.op === 'purge' ? `Check whether the copy is still in ${app}'s trash; if so, delete it again.`
            : `Check ${app}'s cache page.`;
      const note = res.appDone ? ` ${app} reported it done${res.appRef ? ` (held entry ${res.appRef})` : ''}, but Grabbit could not record it.`
        : res.appRef ? ` ${app} reported held entry ${res.appRef}.` : '';
      const ad = [...this.adapters.values()].find((a) => a.id === o.adapter);
      const canResolve = (o.op === 'link' || o.op === 'hold') && !!p.opKey && !!ad && ad.caps.has('opstatus');
      return { id: o.id, app, op: o.op, what, check: check + note, appRef: res.appRef || null, at: o.at, canResolve };
    });
  }

  // Asks the app what became of a merge whose answer was lost (by the op
  // key sent with it). Found: it is recorded in the trash like any merge, so
  // it can be restored or deleted from here. Not found: the app closed the
  // key and nothing changed. Still running or unclear: it stays pending.
  async resolveOp(id, by) {
    return this.exclusive('check an unfinished operation', async () => {
      const o = this.dx.opsPending().find((x) => x.id === Number(id));
      if (!o) throw new DupeError('That operation is not waiting for a check', 404);
      let p = {};
      try { p = JSON.parse(o.payload) || {}; } catch {}
      const ad = [...this.adapters.values()].find((a) => a.id === o.adapter);
      if (!['link', 'hold'].includes(o.op) || !p.opKey || !ad || !ad.caps.has('opstatus')) throw new DupeError('This operation cannot be checked automatically; check it in the app and mark it checked', 409);
      const st = await ad.opStatus(p.opKey);
      if (st.found && st.inProgress) throw new DupeError(`${ad.app} is still working on it; check again in a minute`, 409);
      if (!st.found || st.state === 'failed') {
        this.dx.opEnd(o.id, false, { error: `${ad.app} reports that nothing changed` }, this.now());
        this.log(`unfinished ${o.id}: ${ad.app} reports nothing changed`);
        return { id: o.id, outcome: 'nothing changed' };
      }
      // Only a merge the app has verified as finished ('linked': the held
      // original and the keeper in the clip's place) becomes a trash entry.
      // A merge that stopped part way stays here until the app can tell.
      if (st.state !== 'linked') {
        const why = st.stopped
          ? `${ad.app} stopped part way through this ${o.op === 'hold' ? 'hold' : 'merge'} and cannot tell safely how far it got; check it in ${ad.app}, then mark it checked`
          : `${ad.app} reports this ${o.op === 'hold' ? 'hold' : 'merge'} as ${String(st.state).slice(0, 40)}; check again later or check it in ${ad.app}`;
        throw new DupeError(why, 409);
      }
      const ref = `${st.id}:${st.uid}`;
      const tid = this.recordAppDone(o.id, ad, { ref, result: st }, () => this.dx.appTrashAdd({
        adapter: ad.id, ref, root: p.root, rel: p.drop, sha256: p.sha256, bytes: Number.isSafeInteger(p.bytes) ? p.bytes : st.bytes,
        keep_root: p.keep_root, keep_rel: p.keep, reason: o.op === 'hold' ? APP_HOLD_REASON : 'Merged in the app (both posts kept)', kind: p.kind, audience: p.audience, app: ad.app, by: o.by || by,
      }, this.now()));
      this.log(`unfinished ${o.id}: ${ad.app} ${o.op === 'hold' ? 'held' : 'merged'} it (entry ${st.id}), now in the trash`);
      return { id: o.id, outcome: o.op === 'hold' ? 'held' : 'merged', trash: `a${tid}` };
    });
  }

  opChecked(id, by) {
    if (!this.dx.opChecked(id, by, this.now())) throw new DupeError('That operation is not waiting for a check', 404);
    this.log(`unfinished ${id} checked by ${by || 'owner'}`);
    return { checked: Number(id) };
  }

  // Background work (retention purge, duplicate prevention) takes the same
  // lock as the owner's actions, but waits for no one: when the lock is held
  // it returns `busyValue` and the caller tries again later or keeps the file.
  async whenFree(what, fn, busyValue) {
    if (this.busy) return busyValue;
    return this.exclusive(what, fn);
  }

  async exclusive(what, fn) {
    if (this.busy) throw new DupeError(`Another operation is running (${this.busy})`, 409);
    this.busy = what;
    try {
      return await fn();
    } finally {
      this.busy = null;
      this.invalidate();
    }
  }

  // --- reading the records ----------------------------------------------------
  rootInfo(p) {
    return this.rootOf(p) || { path: p, label: p, owner: null };
  }

  // A copy in a mixed-audience app library counts as 18+ until the app has
  // reported it (for this inode and mtime) as used only by general posts.
  // An app answer that is still current: for this inode and mtime, and
  // younger than AUD_TTL_MS. A stale one counts as no answer (18+).
  appAnswer(row) {
    const c = this.appAud.get(`${row.root}\0${row.rel}`);
    return c && c.ino === String(row.ino) && c.mtime === row.mtime_ms && this.now() - c.at < AUD_TTL_MS ? c : null;
  }

  audienceFor(r, row) {
    const base = audienceOf(r, row.item_audience);
    if (base === 'adult' || !r.mixedAudience) return base;
    const c = this.appAnswer(row);
    if (!c || c.aud !== 'general') return 'adult';
    // A list for a request counts only answers from the fresh run it waited for.
    if (this.audTrack && this.audTrack.run != null && c.run !== this.audTrack.run) return 'adult';
    // A list built on this answer holds only while the answer does.
    if (this.audTrack) this.audTrack.exp = Math.min(this.audTrack.exp, c.at + AUD_TTL_MS);
    return 'general';
  }

  audienceUnverified(r, row) {
    if (!r.mixedAudience) return false;
    return !this.appAnswer(row);
  }

  // --- the audience of the bytes, from every signal about them -------------
  // A member's audience (audienceFor) is about that one copy: its folder and
  // the item it is linked to. A preview or a trash entry serves the bytes
  // themselves, so it must not leak 18+ content through a copy that merely
  // sits in a general folder or has no item: adult wins when the copy's root
  // is 18+, when the item linked to the copy is adult, or when another
  // present copy of the same bytes is adult (an 18+ root, an adult item, or
  // a mixed-audience copy the app has not verified as general). Nothing
  // else changes: unknown stays unknown and is shown, as before, and a
  // general answer is kept.
  itemAudience(itemId) {
    if (itemId == null) return null;
    const r = this.db.prepare('SELECT audience FROM items WHERE id = ?').get(itemId);
    return r ? r.audience : null;
  }

  // One present copy's own audience, looking its item up when the row does
  // not already carry it (a file_hashes row names the item, not its class).
  rowAudience(row) {
    const itemAudience = row.item_audience != null ? row.item_audience : this.itemAudience(row.item_id);
    return this.audienceFor(this.rootInfo(row.root), { ...row, item_audience: itemAudience });
  }

  // Which of these contents have a present copy that is adult, by any of
  // the signals above. Batched, so a whole trash list costs a few queries.
  adultShas(shas) {
    const list = [...new Set((shas || []).filter(Boolean).map(String))];
    const out = new Set();
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500);
      const rows = this.db.prepare(`SELECT f.root, f.rel, f.ino, f.mtime_ms, f.sha256, i.audience AS item_audience
        FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id
        WHERE f.gone_at IS NULL AND f.sha256 IN (${part.map(() => '?').join(',')})`).all(...part);
      for (const row of rows) {
        if (this.audienceFor(this.rootInfo(row.root), row) === 'adult') out.add(row.sha256);
      }
    }
    return out;
  }

  // The audience to gate a preview of this present copy on (thumbnail,
  // compare): the copy's own answer, tightened by its identical twins.
  copyAudience(row) {
    if (!row) return 'unknown';
    const own = this.rowAudience(row);
    if (own === 'adult' || !row.sha256) return own;
    return this.adultShas([row.sha256]).has(row.sha256) ? 'adult' : own;
  }

  // The signals a trash list needs, gathered once for all its entries:
  // which contents are adult somewhere present, the item class behind each
  // trashed copy (dupe_trash.file_id -> file_hashes.item_id), and the
  // audience of each recorded keeper copy (by its root and rel; the keeper
  // row is read whether or not it is still present, so a keeper that has
  // since gone still names its item).
  trashAudienceBatch(pairs) {
    const shas = [];
    const fileIds = [];
    const keepRels = new Set();
    for (const { t, m } of pairs) {
      shas.push(t.sha256, m.keep_sha256);
      if (t.file_id != null) fileIds.push(t.file_id);
      if (m.keep_root && m.keep_rel) keepRels.add(m.keep_rel);
    }
    const itemByFileId = new Map();
    const ids = [...new Set(fileIds)];
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const rows = this.db.prepare(`SELECT f.id, i.audience AS item_audience
        FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id
        WHERE f.id IN (${part.map(() => '?').join(',')})`).all(...part);
      for (const row of rows) itemByFileId.set(row.id, row.item_audience);
    }
    const keeperByPath = new Map();
    const rels = [...keepRels];
    for (let i = 0; i < rels.length; i += 500) {
      const part = rels.slice(i, i + 500);
      const rows = this.db.prepare(`SELECT f.root, f.rel, f.ino, f.mtime_ms, f.item_id, i.audience AS item_audience
        FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id
        WHERE f.rel IN (${part.map(() => '?').join(',')})`).all(...part);
      for (const row of rows) keeperByPath.set(`${row.root}\0${row.rel}`, this.rowAudience(row));
    }
    return { adultShas: this.adultShas(shas), itemByFileId, keeperByPath };
  }

  // The audience of a held trash entry: the recorded metadata merged with
  // every signal still readable now, never softening either side. That
  // repairs entries recorded before the item was looked up (an adult item
  // in a general folder was stored as unknown) and entries from before
  // 3.0.4 with no metadata at all, without rewriting either. The trashed
  // copy itself is judged by its root and its item, not by a mixed root's
  // missing app answer: the file is gone, so no answer can be current, and
  // the recorded class is what the app said when it held the copy. The
  // keeper and any present twin are judged in full, unverified mixed
  // copies included. `meta` is the trash_meta row for Grabbit's own trash
  // (fetched here when not given) and the app_trash row itself for an
  // app-held entry; `batch` is a trashAudienceBatch result, when listing.
  trashAudience(t, meta, batch = null) {
    const m = (meta === undefined ? ('file_id' in t && this.dx && this.dx.trashMeta ? this.dx.trashMeta(t.id) : null) : meta) || {};
    let aud = stricterAudience(m.audience, audienceOf(this.rootInfo(t.root), null));
    let itemAud = null;
    if (t.file_id != null) {
      if (batch) itemAud = batch.itemByFileId.get(t.file_id) ?? null;
      else {
        const row = this.db.prepare(`SELECT i.audience AS item_audience
          FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id WHERE f.id = ?`).get(t.file_id);
        itemAud = row ? row.item_audience : null;
      }
    }
    aud = stricterAudience(aud, audienceOf(null, itemAud));
    if (m.keep_root) {
      aud = stricterAudience(aud, audienceOf(this.rootInfo(m.keep_root), null));
      let keepAud = null;
      if (batch) keepAud = batch.keeperByPath.get(`${m.keep_root}\0${m.keep_rel}`) ?? null;
      else if (m.keep_rel) {
        const row = this.db.prepare(`SELECT f.root, f.rel, f.ino, f.mtime_ms, f.item_id, i.audience AS item_audience
          FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id WHERE f.root = ? AND f.rel = ?`).get(m.keep_root, m.keep_rel);
        keepAud = row ? this.rowAudience(row) : null;
      }
      aud = stricterAudience(aud, keepAud);
    }
    const shas = [t.sha256, m.keep_sha256].filter(Boolean);
    const adult = batch ? batch.adultShas : this.adultShas(shas);
    if (shas.some((sha) => adult.has(sha))) return 'adult';
    return aud;
  }

  // Asks the mixed-audience apps about every copy of theirs in a group that
  // they have not reported on yet. Best effort: an app that does not answer
  // leaves its copies counted as 18+.
  //
  // fresh: the list a person is about to see. Every copy of theirs is asked
  // again, not only the unverified ones, and only answers given after this
  // call began count: a copy the app does not answer for now (the app is
  // down, in its retry pause, or leaves it out) loses its earlier answer and
  // counts as 18+. An earlier answer still serves a preview for up to
  // AUD_TTL_MS; the list itself never rests on one.
  async refreshAppAudience({ fresh = false } = {}) {
    // One run at a time. A fresh call never joins a run: a run may have sent
    // its lookups before this call began (clock ticks are too coarse to
    // tell), so it waits for the run in progress and starts its own.
    while (this.audBusy) {
      const cur = this.audBusy;
      if (!fresh) return cur.p;
      try { await cur.p; } catch {}
    }
    this.audSeq = (this.audSeq || 0) + 1;
    const run = { id: this.audSeq, fresh, startedAt: this.now(), p: null };
    this.audBusy = run;
    run.p = (async () => {
      // Expired answers go first; a cached list built on a 'general' one is
      // rebuilt, so the copy counts as 18+ until the app confirms it again.
      let expired = false;
      for (const [k, c] of this.appAud) {
        if (this.now() - c.at < AUD_TTL_MS) continue;
        this.appAud.delete(k);
        if (c.aud === 'general') expired = true;
      }
      if (expired) this.invalidate();
      const byRoot = new Map();
      let changed = false;
      // Drops an earlier answer: the copy counts as 18+ until asked again.
      const forget = (m) => {
        const k = `${m.root}\0${m.rel}`;
        const c = this.appAud.get(k);
        if (!c) return;
        this.appAud.delete(k);
        if (c.aud === 'general') changed = true;
      };
      for (const g of this.build().groups) {
        for (const m of g.members) {
          if (fresh ? !this.rootInfo(m.root).mixedAudience : !m.audienceUnverified) continue;
          const ad = this.adapters.get(m.root);
          if (!ad || !ad.caps.has('lookup')) { if (fresh) forget(m); continue; }
          if ((this.audRetryAt.get(m.root) || 0) > this.now()) { if (fresh) forget(m); continue; }
          if (!byRoot.has(m.root)) byRoot.set(m.root, { ad, members: new Map() });
          byRoot.get(m.root).members.set(m.rel, m);
        }
      }
      for (const [root, { ad, members }] of byRoot) {
        const list = [...members.values()];
        for (let i = 0; i < list.length; i += 200) {
          const part = list.slice(i, i + 200);
          let r;
          // An answer is as old as the question: it is stamped with the time
          // the lookup was sent, so a reply that arrives during a later
          // request never passes that request's cutoff (or a longer TTL).
          const askedAt = this.now();
          try {
            r = await ad.lookup(part.map((m) => m.rel));
          } catch {
            // Not asked again for a minute, so a down app does not slow every list.
            this.audRetryAt.set(root, this.now() + 60000);
            if (fresh) list.slice(i).forEach(forget);
            break;
          }
          // The same answer says whether the copy's posts are soft-deleted.
          if (this.noteRefs(part, r, askedAt)) changed = true;
          for (const m of part) {
            const it = r.get(m.rel);
            if (!it) { if (fresh) forget(m); continue; }
            const refs = Array.isArray(it.refs) ? it.refs : [];
            const liveRefs = refs.filter((x) => x && !(x.deleted === true || x.deleted === 1 || x.deleted === '1'));
            const aud = liveRefs.length && liveRefs.every((x) => x.audience === 'general') ? 'general' : 'adult';
            const k = `${m.root}\0${m.rel}`;
            const was = this.appAud.get(k);
            this.appAud.set(k, { aud, ino: String(m.ino), mtime: m.mtime_ms, at: askedAt, run: run.id });
            if (!was || was.aud !== aud || was.ino !== String(m.ino) || was.mtime !== m.mtime_ms) changed = true;
          }
        }
      }
      if (changed) this.invalidate();
      return run.id;
    })().finally(() => { if (this.audBusy === run) this.audBusy = null; });
    return run.p;
  }

  // --- which posts use an app copy ---------------------------------------------
  // Apps that can merge or delete a post are asked: a merge keeps two posts,
  // so it needs a post on each side, and a post delete needs exactly one
  // live post on the copy that goes and a live copy that stays.
  refsAdapter(root) {
    const ad = this.adapters.get(root);
    return ad && ad.caps.has('lookup') && (ad.caps.has('link') || ad.caps.has('delete') || ad.caps.has('hold-import')) ? ad : null;
  }

  // A copy waiting in (or already processed into) an app's import folder.
  // The adapter for it is the library's adapter: the app owns both folders,
  // and Grabbit itself never writes in either.
  isImportMember(m) {
    const r = this.rootOf(m.root) || {};
    return Boolean(r.import || r.importFor);
  }

  // Already processed by its app and left under .processed/ in the import
  // folder, with the library it was imported into named. A copy anywhere
  // else in the import folder is still waiting and is never touched.
  isProcessedImport(m) {
    const r = this.rootOf(m.root) || {};
    if (!r.importFor) return false;
    const segs = String(m.rel).split(/[\\/]/);
    return segs[0] === '.processed' && segs.length > 1;
  }

  importAdapter(m) {
    const r = this.rootOf(m.root) || {};
    if (!r.importFor) return null;
    const ad = this.adapters.get(r.importFor);
    return ad && ad.caps.has('lookup') && ad.caps.has('hold-import') ? ad : null;
  }

  // The audience class a plan may rely on for an app copy: what the app
  // itself reported for its live posts when that is known, else the
  // member's audience (a mixed-audience copy counts as 18+ until the app
  // reports it general, so an unverified copy never reads as general).
  audienceClass(m) {
    const a = this.appRefsFor(m);
    if (a && (a.aud === 'general' || a.aud === 'adult')) return a.aud;
    return m.audience;
  }

  // The app's answer for this copy, when it is still current (same inode and
  // mtime, younger than REFS_TTL_MS); null means "not known".
  appRefsFor(row) {
    const c = this.appRefs.get(`${row.root}\0${row.rel}`);
    if (!c || c.ino !== String(row.ino) || c.mtime !== row.mtime_ms) return null;
    // A soft-deleted answer holds only as long as an audience answer: the
    // group it suppresses is asked about again after that, so a post the
    // owner restored in the app brings its group back.
    const ttl = c.deleted ? AUD_TTL_MS : REFS_TTL_MS;
    return this.now() - c.at < ttl ? c : null;
  }

  // Records a lookup answer for the given copies. A copy the app left out of
  // its answer is unknown, not unused: its earlier answer goes. Returns true
  // when anything the plan reads changed.
  noteRefs(members, answer, at) {
    let changed = false;
    for (const m of members) {
      const k = `${m.root}\0${m.rel}`;
      const it = answer.get(m.rel);
      const was = this.appRefs.get(k);
      if (!it || !Array.isArray(it.refs)) {
        if (was) { this.appRefs.delete(k); changed = true; }
        continue;
      }
      const isDeleted = (x) => x && (x.deleted === true || x.deleted === 1 || x.deleted === '1');
      const liveRefs = it.refs.filter((x) => x && !isDeleted(x));
      const live = liveRefs.length;
      // Deleted means no live post uses the copy and the app says the post
      // (or every post) that used it is soft-deleted. A live post always
      // wins over a deleted flag on another post sharing the file.
      const deleted = live === 0 && (isDeleted(it) || it.refs.length > 0);
      // The audience class of the live posts, when the app reports one:
      // general only when every live post is general.
      const aud = live && liveRefs.every((x) => x.audience === 'general') ? 'general'
        : liveRefs.some((x) => x.audience === 'adult') ? 'adult' : 'unknown';
      const next = { used: live, refs: it.refs.length, deleted, aud, ino: String(m.ino), mtime: m.mtime_ms, at };
      if (!was || was.used !== next.used || was.refs !== next.refs || was.deleted !== next.deleted || was.aud !== next.aud || was.ino !== next.ino || was.mtime !== next.mtime) changed = true;
      this.appRefs.set(k, next);
    }
    return changed;
  }

  // Asks the apps that can merge or delete which posts use their copies.
  // Best effort: a copy without a current answer is never merged, and a
  // near duplicate without one is never offered for a post delete.
  // members: only these copies, asked again even when an answer is current
  // (used right before a group action); otherwise every identical-group
  // copy without one, plus a bounded batch of similar-group copies (the
  // next refresh takes the next batch, as answered copies drop out).
  async refreshAppRefs({ members = null } = {}) {
    if (!members && this.refsBusy) return this.refsBusy;
    const run = (async () => {
      let list = members;
      if (!list) {
        const groups = this.build().groups;
        const exact = groups.filter((g) => g.match === 'exact').flatMap((g) => g.members)
          .filter((m) => !this.appRefsFor(m));
        const seen = new Set(exact.map((m) => `${m.root}\0${m.rel}`));
        const similar = [];
        for (const g of groups) {
          if (g.match === 'exact' || g.match === 'partial') continue;
          for (const m of g.members) {
            if (similar.length >= MAX_SIMILAR_REFS) break;
            const k = `${m.root}\0${m.rel}`;
            if (seen.has(k) || !this.refsAdapter(m.root) || this.appRefsFor(m)) continue;
            seen.add(k);
            similar.push(m);
          }
          if (similar.length >= MAX_SIMILAR_REFS) break;
        }
        list = exact.concat(similar);
      }
      const byRoot = new Map();
      for (const m of list) {
        const ad = this.refsAdapter(m.root);
        if (!ad || !ad.ready().ok) continue;
        if (!members && (this.refsRetryAt.get(m.root) || 0) > this.now()) continue;
        if (!byRoot.has(m.root)) byRoot.set(m.root, { ad, members: new Map() });
        byRoot.get(m.root).members.set(m.rel, m);
      }
      let changed = false;
      for (const [root, { ad, members: ms }] of byRoot) {
        const all = [...ms.values()];
        for (let i = 0; i < all.length; i += 200) {
          const part = all.slice(i, i + 200);
          const askedAt = this.now();
          let r;
          try {
            r = await ad.lookup(part.map((m) => m.rel));
          } catch {
            this.refsRetryAt.set(root, this.now() + 60000);
            break;
          }
          if (this.noteRefs(part, r, askedAt)) changed = true;
        }
      }
      if (changed) this.invalidate();
    })();
    if (members) return run;
    this.refsBusy = run.finally(() => { this.refsBusy = null; });
    return this.refsBusy;
  }

  // Every present file that has a twin with the same bytes, plus Grabbit's
  // view of it, in one query.
  exactRows() {
    return this.db.prepare(`SELECT f.id, f.root, f.rel, f.dev, f.ino, f.bytes, f.mtime_ms, f.sha256, f.link, f.item_id,
        i.site, i.audience AS item_audience, i.sha256 AS item_sha256, i.source_url, COALESCE(i.creator_edit, i.creator) AS creator,
        COALESCE(i.title_edit, i.title) AS title, i.created_at AS item_created
      FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id
      WHERE f.gone_at IS NULL AND f.sha256 IN (
        SELECT sha256 FROM file_hashes WHERE sha256 IS NOT NULL AND gone_at IS NULL GROUP BY sha256 HAVING COUNT(*) > 1)
      ORDER BY f.sha256, f.mtime_ms, f.id`).all();
  }

  filesOfShas(shas) {
    if (!shas.length) return [];
    const out = [];
    for (let i = 0; i < shas.length; i += 500) {
      const part = shas.slice(i, i + 500);
      out.push(...this.db.prepare(`SELECT f.id, f.root, f.rel, f.dev, f.ino, f.bytes, f.mtime_ms, f.sha256, f.link, f.item_id,
          i.site, i.audience AS item_audience, i.sha256 AS item_sha256, i.source_url, COALESCE(i.creator_edit, i.creator) AS creator,
          COALESCE(i.title_edit, i.title) AS title
        FROM file_hashes f LEFT JOIN items i ON i.id = f.item_id
        WHERE f.gone_at IS NULL AND f.sha256 IN (${part.map(() => '?').join(',')})
        ORDER BY f.mtime_ms, f.id`).all(...part));
    }
    return out;
  }

  member(row) {
    const r = this.rootInfo(row.root);
    const c = classify(r, row.rel);
    const f = row.sha256 ? this.dx.feature(row.sha256) : null;
    const feat = f && !f.error ? f : null;
    // A stored filename link the copy does not deserve (a cache copy, a
    // copy in the 18+ library of a general item, bytes the item's hash
    // rules out) earns it nothing here: not referenced, not the original,
    // no item shown, and no general audience inherited through it. The
    // raw link and item id stay on the member, so the trash plan can
    // still let the copy's own link protect itself while withdrawing
    // its word for the others. An adult audience is never softened by
    // this: unless the item's hash proves these are other bytes, an
    // adult item's name on the copy keeps it adult, and the preview and
    // trash gates (copyAudience, trashAudience) are untouched.
    const credible = credibleLinked(
      { ...row, derivative: c.cls !== 'media', webOptimized: c.webOptimized },
      (root) => this.rootInfo(root),
    );
    const shaMismatch = Boolean(row.item_sha256 && row.sha256 && row.item_sha256 !== row.sha256);
    const itemAudience = credible ? row.item_audience
      : row.item_audience === 'adult' && !shaMismatch ? 'adult' : null;
    const audience = this.audienceFor(r, { ...row, item_audience: itemAudience });
    return {
      id: row.id,
      sha256: row.sha256,
      root: row.root,
      rel: row.rel,
      name: path.basename(row.rel),
      rootLabel: r.label || row.root,
      app: r.app || (r.owner === 'grabbit' ? 'Grabbit' : null),
      owner: r.owner || null,
      bytes: row.bytes,
      mtime_ms: row.mtime_ms,
      dev: row.dev,
      ino: row.ino,
      kind: c.kind,
      cls: c.cls,
      what: c.what,
      webOptimized: c.webOptimized,
      derivative: c.cls !== 'media',
      audience,
      // The same derived class, named for the trash plan, whose bare
      // scan rows carry the item's audience in `audience` instead.
      copy_audience: audience,
      audienceUnverified: this.audienceUnverified(r, row),
      // The app reported every post using this copy soft-deleted: the file
      // is still there, but no live post stands behind it.
      deleted: Boolean((this.appRefsFor(row) || {}).deleted),
      adultFolder: Boolean(r.adult),
      link: row.link,
      item_id: row.item_id,
      item_audience: row.item_audience != null ? row.item_audience : null,
      item_sha256: row.item_sha256 != null ? row.item_sha256 : null,
      item: credible ? { creator: row.creator, title: row.title, site: row.site, audience: row.item_audience } : null,
      referenced: credible,
      original: credible,
      width: feat ? feat.width : null,
      height: feat ? feat.height : null,
      duration: feat ? feat.duration : null,
      fps: feat ? feat.fps : null,
      vcodec: feat ? feat.vcodec : null,
      acodec: feat ? feat.acodec : null,
      bitrate: feat ? feat.bitrate : null,
      sharpness: feat ? feat.sharpness : null,
      container: feat ? feat.container : null,
    };
  }

  // What may happen to each copy of an exact group, and which one to keep.
  planExact(members) {
    const units = new Map();
    for (const m of members) {
      const k = `${m.dev}:${m.ino}`;
      if (!units.has(k)) units.set(k, []);
      units.get(k).push(m.id);
    }
    const grabbitPlan = this.trash ? this.trash.plan(members.map((m) => ({ ...m }))) : null;
    const gp = new Map(grabbitPlan ? grabbitPlan.members.map((p) => [p.id, p]) : []);
    const rec = quality.choose(members, this.cfg().defaultRule === 'manual' ? 'recommended' : this.cfg().defaultRule);
    // The copy to keep: Grabbit's safe plan decides among its own folders and
    // app anchors; the quality pick breaks ties.
    const keepId = grabbitPlan && grabbitPlan.keepId != null ? grabbitPlan.keepId : rec.keepId;
    // used(m): true when the app reported a post using the copy, false when
    // it reported none, null when it has not answered (or cannot be asked).
    const used = (m) => {
      if (!this.refsAdapter(m.root)) return null;
      const a = this.appRefsFor(m);
      return a ? a.used > 0 : null;
    };
    let keep = members.find((m) => m.id === keepId) || members[0];
    // A copy no post uses is never the one to keep while a copy a post uses
    // is there: merging into it would leave that post on the extra copy.
    if (used(keep) === false) {
      const alt = members.filter((x) => used(x) === true && !x.deleted)
        .sort((a, b) => (Number(b.root === keep.root) - Number(a.root === keep.root))
          || (rec.scores.get(b.id).score - rec.scores.get(a.id).score) || (a.mtime_ms - b.mtime_ms))[0];
      if (alt) keep = alt;
    }
    // A soft-deleted copy, a generated copy (thumbnail, poster, cache, an
    // app's own file) and a web-optimised rendition are never the one to
    // keep while a live original is there: keeping one would offer the
    // original for removal against a copy that may vanish as cache.
    // A web-optimised name is a rendition only beside an original: an
    // app whose clips are all named that way (TikShortis .web.mp4) has
    // no rendition/original pair in the group.
    const hasOriginal = members.some((x) => !x.deleted && !x.derivative && !x.webOptimized);
    const generated = (m) => m.derivative || (m.webOptimized && hasOriginal);
    if (keep.deleted || generated(keep)) {
      const alt = members.filter((x) => !x.deleted && !generated(x))
        .sort((a, b) => (Number(used(b) === true) - Number(used(a) === true))
          || (rec.scores.get(b.id).score - rec.scores.get(a.id).score) || (a.mtime_ms - b.mtime_ms))[0];
      if (alt) keep = alt;
    }
    // A copy that can stand as the surviving copy for a post delete: live,
    // an original, not waiting in an import folder, and not the same file.
    const isImportRoot = (m) => { const r = this.rootOf(m.root) || {}; return Boolean(r.import || r.importFor); };
    const survivorFor = (m) => members
      .filter((x) => x.id !== m.id && !x.deleted && !generated(x) && !isImportRoot(x) && !(x.dev === m.dev && x.ino === m.ino))
      .sort((a, b) => (Number(b.id === keep.id) - Number(a.id === keep.id))
        || (rec.scores.get(b.id).score - rec.scores.get(a.id).score) || (a.mtime_ms - b.mtime_ms))[0] || null;
    // Whether the app may be asked to delete the post using m, and why not
    // when it may not. Never suggested: deleting a post is the owner's
    // explicit choice for the group, like a hold.
    const deletePlan = (m, ad) => {
      const ready = ad.ready();
      if (!ready.ok) return { why: ready.why, fix: ready.fix };
      const a = this.appRefsFor(m);
      if (!a) return { why: `${ad.app} has not said yet which posts use this copy`, fix: 'Open the list again in a moment. Nothing is deleted until it has.' };
      if (a.used === 0) {
        return { state: 'orphan', why: `No ${ad.app} post uses this copy, so there is no post to delete`, fix: `Check it in ${ad.app}: it may be left over from an earlier import. Grabbit never removes an app's files.` };
      }
      if (a.used > 1) {
        return { why: `${ad.app} has ${a.used} posts using this copy; Grabbit deletes only a copy one post uses`, fix: `Remove the extra posts in ${ad.app} itself.` };
      }
      const survivor = survivorFor(m);
      if (!survivor) {
        return { why: 'Kept: no other live copy could stand as the surviving copy', fix: 'Keep both copies, or keep a live original first.' };
      }
      const where = survivor.app || survivor.rootLabel;
      const why = m.audience === 'adult' && survivor.audience !== 'adult'
        ? `An 18+ post in ${ad.app}: deleting it keeps the general copy in ${where}; it is never merged into it`
        : m.audience !== 'adult' && survivor.audience === 'adult'
          ? `Deleting this ${ad.app} post keeps only the 18+ copy in ${where}`
          : `Delete the ${ad.app} post: the same bytes stay in ${where}; the post can be restored from the trash until it is purged`;
      return { survivor, why, fix: `${ad.app} refuses a post with several media files; remove such a post in ${ad.app} itself.` };
    };
    // Whether a copy in an app's import folder may go, and why not when it
    // may not. Only a copy the app already processed (under .processed/)
    // may go, held by the app against a surviving library copy a live post
    // uses; a copy still waiting to be imported is never touched. Never
    // suggested, and only ever through Keep selected.
    const importPlan = (m) => {
      const r = this.rootOf(m.root) || {};
      if (!r.importFor) return null;
      const app = r.app || 'The app';
      if (!this.isProcessedImport(m)) {
        return { why: `Waiting in ${app}'s import folder`, fix: `${app} has not imported it yet; leave it there.` };
      }
      const ad = this.importAdapter(m);
      if (!ad) {
        return {
          why: `Already processed by ${app}: this copy is left in its import folder`,
          fix: `${app} cannot hold a processed import copy from Grabbit yet; remove it in ${app} itself, or mark the group known/OK.`,
        };
      }
      if (m.derivative || m.webOptimized) {
        return { why: `A generated ${m.what} copy: it is never the copy to keep and never counts as the surviving copy`, fix: 'Clean it up from Cache & Thumbnails, or keep it; the original stays.' };
      }
      const ready = ad.ready();
      if (!ready.ok) return { why: ready.why, fix: ready.fix };
      const cands = members.filter((x) => x.root === r.importFor && x.id !== m.id && !x.deleted && !x.derivative && !x.webOptimized
        && !(x.dev === m.dev && x.ino === m.ino));
      if (!cands.length) {
        return {
          why: `Already processed by ${app}, but no live ${app} library copy could stand as the surviving copy`,
          fix: 'Keep it, or keep a live library original first.',
        };
      }
      const survivor = cands.filter((x) => used(x) === true)
        .sort((a, b) => (Number(b.id === keep.id) - Number(a.id === keep.id))
          || (rec.scores.get(b.id).score - rec.scores.get(a.id).score) || (a.mtime_ms - b.mtime_ms))[0] || null;
      if (!survivor) {
        const unknown = cands.some((x) => used(x) == null);
        return unknown
          ? { why: `${ad.app} has not said yet which posts use the library copy`, fix: 'Open the list again in a moment. Nothing is removed until it has.' }
          : { why: `Already processed by ${app}, but no live ${app} post uses the library copy`, fix: 'Keep it; the library copy may be left over too.' };
      }
      return {
        survivor,
        why: `Already processed by ${app}: this import copy can be removed here; the same bytes stay in the ${app} library copy (${survivor.name}), and ${app} holds this copy restorable until it is purged`,
        fix: `Keep the library copy selected. Grabbit never writes in ${app}'s import folder itself; ${app} moves the copy.`,
      };
    };
    for (const m of members) {
      const sharing = units.get(`${m.dev}:${m.ino}`);
      m.recommended = m.id === keep.id;
      m.score = rec.scores.get(m.id).score;
      m.reasons = rec.scores.get(m.id).reasons;
      m.action = null;
      // merge | trash | delete | protected | orphan | deleted: the review screen.
      m.state = 'protected';
      const ad = this.refsAdapter(m.root);
      if (m.id === keep.id) {
        m.why = 'Recommended copy to keep';
        if (used(m) === false) {
          m.state = 'orphan';
          m.why = `Recommended copy to keep, but no ${ad.app} post uses it`;
          m.fix = `Check it in ${ad.app}. Grabbit never removes an app's files.`;
        } else if (ad && ad.caps.has('delete') && !ad.caps.has('link') && !m.deleted && !generated(m)) {
          // The owner may still choose another copy to keep and delete
          // this post instead; the group delete action never takes the
          // recommended copy, and applying re-checks the survivor.
          const plan = deletePlan(m, ad);
          if (plan.survivor) {
            m.action = 'delete';
            m.deleteTo = plan.survivor.id;
            m.suggested = false;
          }
        } else if (!m.deleted && !generated(m)) {
          // The owner may keep the library copy instead and let the app
          // hold this processed import copy; applying re-checks it.
          const plan = importPlan(m);
          if (plan && plan.survivor) {
            m.action = 'hold-import';
            m.state = 'hold-import';
            m.holdImportTo = plan.survivor.id;
            m.suggested = false;
          }
        }
        continue;
      }
      if (sharing.length > 1 && sharing.includes(keep.id)) {
        m.why = 'Already stored once: this name and the kept copy are the same file (hard link)';
        continue;
      }
      if (m.deleted) {
        const app = m.app || m.rootLabel || 'The app';
        m.state = 'deleted';
        m.why = `Already deleted in ${app}: the post is gone, but the file stays until ${app} purges it`;
        m.fix = app === 'egram'
          ? 'Purge it in egram (Admin > Cleaning) to free the space. Nothing to do here.'
          : `Purge it in ${app} to free the space. Nothing to do here.`;
        continue;
      }
      if (generated(m) && m.owner !== 'grabbit') {
        m.why = m.cls === 'app'
          ? `The app's own ${m.what} file, not a post copy: it is never the copy to keep`
          : `A generated ${m.what} copy: it is never the copy to keep and never counts as the surviving copy`;
        m.fix = m.cls === 'app' ? 'Keep it; the original stays.' : 'Clean it up from Cache & Thumbnails, or keep it; the original stays.';
        continue;
      }
      const impPlan = importPlan(m);
      if (impPlan) {
        m.why = impPlan.why;
        m.fix = impPlan.fix;
        if (impPlan.survivor) {
          m.action = 'hold-import';
          m.state = 'hold-import';
          m.holdImportTo = impPlan.survivor.id;
          m.suggested = false;
        }
        continue;
      }
      if (m.audience === 'adult' && keep.audience !== 'adult' && keep.owner === 'app'
        && !(ad && ad.caps.has('delete') && !ad.caps.has('link'))) {
        m.why = 'Kept: the other copy sits in a general app; an 18+ copy is never merged into it';
        m.fix = 'Keep both, or remove it in that app.';
        continue;
      }
      const p = gp.get(m.id);
      if (m.owner === 'grabbit' && p && p.removable) {
        m.action = 'trash';
        m.state = 'trash';
        m.suggested = p.suggested;
        m.why = p.suggested ? 'Extra copy: can go to the trash' : p.why || 'Can go to the trash';
        continue;
      }
      if (m.owner === 'grabbit' && keep.owner === 'grabbit' && m.dev === keep.dev) {
        m.action = 'merge';
        m.state = 'merge';
        // A merge keeps the name, so a credibly linked copy may be
        // suggested for it; a copy whose link is not credible is not
        // suggested for anything on the strength of that link.
        m.suggested = !(m.link === 'filename' && m.item_id != null && !m.referenced);
        m.why = p && p.why ? `${p.why}. Merge stores it once and keeps every library entry working` : 'Can be merged with the kept copy';
        continue;
      }
      if (ad) {
        if (ad.caps.has('delete') && !ad.caps.has('link')) {
          const plan = deletePlan(m, ad);
          m.why = plan.why;
          m.fix = plan.fix;
          if (plan.state) m.state = plan.state;
          if (plan.survivor) {
            m.action = 'delete';
            m.state = 'delete';
            m.deleteTo = plan.survivor.id;
            m.suggested = false;
          }
          continue;
        }
        // Other names of these bytes in the same app (a hard link to this copy is the same file).
        const peers = members.filter((x) => x.root === m.root && x.id !== m.id && !x.deleted && !generated(x) && !(x.dev === m.dev && x.ino === m.ino));
        if (!peers.length) {
          m.why = `The other copy is outside ${ad.app}: each app keeps its own file`;
          m.fix = 'Keep both, or delete the post in the app that should not have it.';
          continue;
        }
        const ready = ad.ready();
        if (!ready.ok) {
          m.why = ready.why;
          m.fix = ready.fix;
          continue;
        }
        const mine = used(m);
        if (mine === false) {
          m.state = 'orphan';
          // A copy a post uses keeps the bytes, so the app can hold this one
          // in its own trash (restorable; it deletes it only while that twin
          // still has the bytes). Never suggested: the owner asks for it.
          const twin = ad.caps.has('hold')
            ? (peers.includes(keep) && used(keep) === true ? keep : null)
              || peers.filter((x) => used(x) === true).sort((a, b) => (b.score - a.score) || (a.mtime_ms - b.mtime_ms))[0]
            : null;
          if (twin) {
            m.action = 'hold';
            m.holdTo = twin.id;
            m.why = `No ${ad.app} post uses this copy; ${ad.app} can hold it in its trash, where it stays restorable`;
            m.fix = `${ad.app} refuses a file less than a day old, because an import may still be adding its post.`;
            continue;
          }
          m.why = `No ${ad.app} post uses this copy, so there is nothing to merge`;
          m.fix = `Check it in ${ad.app}: it may be left over from an earlier import. Grabbit never removes an app's files.`;
          continue;
        }
        if (mine == null) {
          m.why = `${ad.app} has not said yet which posts use this copy`;
          m.fix = 'Open the list again in a moment. Nothing is merged until it has.';
          continue;
        }
        // The copy to keep wins when a post uses it; otherwise the best peer a post uses.
        const target = (peers.includes(keep) && used(keep) === true ? keep : null)
          || peers.filter((x) => used(x) === true).sort((a, b) => (b.score - a.score) || (a.mtime_ms - b.mtime_ms))[0];
        if (!target) {
          const unknown = peers.some((x) => used(x) == null);
          m.why = unknown ? `${ad.app} has not said yet which posts use the other copy` : `No ${ad.app} post uses the other copy, so there is nothing to merge into`;
          m.fix = unknown ? 'Open the list again in a moment. Nothing is merged until it has.' : 'Keep this copy.';
          continue;
        }
        m.action = 'link';
        m.state = 'merge';
        m.linkTo = target.id;
        m.suggested = true;
        m.why = `${ad.app} keeps both posts and stores the file once`;
        continue;
      }
      const na = noAdapterReason(this.rootOf(m.root), m.rel) || { why: (p && p.why) || 'Kept', fix: null };
      m.why = (p && p.why) || na.why;
      m.fix = na.fix;
    }
    const actionable = members.filter((m) => m.action);
    // Bytes come back once per inode: two hard-linked names free one copy.
    const freed = new Map();
    for (const m of actionable) {
      if (m.id === keep.id) continue;
      if (m.dev === keep.dev && m.ino === keep.ino) continue;
      freed.set(`${m.dev}:${m.ino}`, m.bytes);
    }
    const reclaim = [...freed.values()].reduce((n, b) => n + b, 0);
    return { keepId: keep.id, reclaim, units: units.size, recommendation: { rule: rec.rule, reasons: keep.reasons || [] } };
  }

  planSimilar(members, match) {
    // One picture or video per content; several files of one content are
    // identical copies (the Identical tab handles those).
    const rec = quality.choose(members, this.cfg().defaultRule === 'manual' ? 'recommended' : this.cfg().defaultRule);
    let keep = members.find((m) => m.id === rec.keepId) || members[0];
    // For an app copy or its survivor, a web-optimised rendition counts
    // as generated outright: neither side of a near delete or an import
    // hold may be a rendition the app can rebuild or drop as cache.
    const generated = (m) => m.derivative || m.webOptimized;
    // A copy in an import folder is never the recommended keeper while a
    // lasting copy is there: the app may still move or delete it, and a
    // processed one is a leftover, not the copy to stand behind.
    if (this.isImportMember(keep)) {
      const alt = members.filter((x) => !this.isImportMember(x) && !x.deleted && !generated(x))
        .sort((a, b) => (rec.scores.get(b.id).score - rec.scores.get(a.id).score) || (a.mtime_ms - b.mtime_ms))[0];
      if (alt) keep = alt;
    }
    const related = (a, b) => relatedRenditions(
      { ...a, rootInfo: this.rootOf(a.root) }, { ...b, rootInfo: this.rootOf(b.root) });
    const liveUsed = (x) => {
      const a = this.appRefsFor(x);
      return a ? a.used : null;
    };
    const knownMismatch = (a, b) => (a === 'adult' || a === 'general') && (b === 'adult' || b === 'general') && a !== b;
    // Copies in `root` that could stand as the surviving copy for m: live,
    // originals, not in an import folder, another file (another inode, and
    // for a near match another content), and not a rendition of m.
    const survivorCandidates = (m, root, sameSha) => members
      .filter((x) => x.root === root && x.id !== m.id && !x.deleted && !generated(x) && !this.isImportMember(x)
        && !(x.dev === m.dev && x.ino === m.ino) && (sameSha ? x.sha256 === m.sha256 : x.sha256 !== m.sha256)
        && !related(m, x))
      .sort((a, b) => (Number(b.id === keep.id) - Number(a.id === keep.id))
        || (rec.scores.get(b.id).score - rec.scores.get(a.id).score) || (a.mtime_ms - b.mtime_ms));
    // What may happen to an app copy in a similar group. A near match is
    // never suggested and only ever goes through Keep selected, one such
    // copy per call, with the surviving copy explicitly kept: either the
    // app deletes the post using this copy (the kept copy is a different
    // file), or it holds a processed import copy against a library copy.
    // Without the app's word on which posts use these copies, nothing is
    // offered (fail closed).
    const appPlan = (m) => {
      const r = this.rootOf(m.root) || {};
      const app = r.app || 'An app';
      if (this.isImportMember(m)) {
        if (!r.importFor || !this.isProcessedImport(m)) {
          return { why: `Waiting in ${app}'s import folder`, fix: `${app} has not imported it yet; leave it there.` };
        }
        if (generated(m)) {
          return { why: `A generated ${m.what} copy: it is never the copy to keep and never counts as the surviving copy`, fix: 'Clean it up from Cache & Thumbnails, or keep it; the original stays.' };
        }
        const ad = this.importAdapter(m);
        if (!ad) {
          return {
            why: `Already processed by ${app}: this copy is left in its import folder`,
            fix: `${app} cannot hold a processed import copy from Grabbit yet; remove it in ${app} itself, or mark the group known/OK.`,
          };
        }
        const ready = ad.ready();
        if (!ready.ok) return { why: ready.why, fix: ready.fix };
        const exact = survivorCandidates(m, r.importFor, true);
        const near = survivorCandidates(m, r.importFor, false);
        if (!exact.length && !near.length) {
          return {
            why: `Already processed by ${app}, but no live ${app} library copy could stand as the surviving copy`,
            fix: 'Keep it, or keep a live library original first.',
          };
        }
        // An identical library copy first; a near one only in the same
        // audience class (an import copy's class is often unknown, which
        // is not a mismatch, but a known 18+/general crossing is).
        const exactLive = exact.filter((x) => (liveUsed(x) || 0) >= 1);
        const nearOk = near.filter((x) => !knownMismatch(m.audience, this.audienceClass(x)));
        const nearLive = nearOk.filter((x) => (liveUsed(x) || 0) >= 1);
        const survivor = exactLive[0] || nearLive[0] || null;
        if (!survivor) {
          if (near.some((x) => (liveUsed(x) || 0) >= 1) && !nearOk.some((x) => (liveUsed(x) || 0) >= 1) && !exactLive.length) {
            return { why: 'Kept: never matched across 18+ and general', fix: 'Keep both, or remove it in the app.' };
          }
          const unknown = exact.concat(nearOk).some((x) => liveUsed(x) == null);
          return unknown
            ? { why: `${ad.app} has not said yet which posts use the library copy`, fix: 'Open the list again in a moment. Nothing is removed until it has.' }
            : { why: `Already processed by ${app}, but no live ${app} post uses the library copy`, fix: 'Keep it; the library copy may be left over too.' };
        }
        const sameSha = survivor.sha256 === m.sha256;
        return {
          survivor,
          action: 'hold-import',
          why: sameSha
            ? `Already processed by ${app}: this import copy can be removed here; the same bytes stay in the ${app} library copy (${survivor.name}), and ${app} holds this copy restorable until it is purged`
            : `Already processed by ${app}: this import copy can be removed here, but these files are not identical; the kept ${app} library copy (${survivor.name}) is a different file, and ${app} holds this copy restorable until it is purged`,
          fix: `Keep the library copy selected. Grabbit never writes in ${app}'s import folder itself; ${app} moves the copy.`,
        };
      }
      const ad = this.refsAdapter(m.root);
      if (!ad || !ad.caps.has('delete') || ad.caps.has('link')) {
        return { why: `${app} owns this file`, fix: `Delete the post in ${app} if it is not wanted.` };
      }
      if (m.deleted) {
        return {
          state: 'deleted',
          why: `Already deleted in ${app}: the post is gone, but the file stays until ${app} purges it`,
          fix: app === 'egram' ? 'Purge it in egram (Admin > Cleaning) to free the space. Nothing to do here.' : `Purge it in ${app} to free the space. Nothing to do here.`,
        };
      }
      if (generated(m)) {
        return {
          why: m.cls === 'app'
            ? `The app's own ${m.what} file, not a post copy: it is never the copy to keep`
            : `A generated ${m.what} copy: it is never the copy to keep and never counts as the surviving copy`,
          fix: m.cls === 'app' ? 'Keep it; the original stays.' : 'Clean it up from Cache & Thumbnails, or keep it; the original stays.',
        };
      }
      const ready = ad.ready();
      if (!ready.ok) return { why: ready.why, fix: ready.fix };
      const a = this.appRefsFor(m);
      if (!a) return { why: `${ad.app} has not said yet which posts use this copy`, fix: 'Open the list again in a moment. Nothing is deleted until it has.' };
      if (a.used === 0) {
        return { state: 'orphan', why: `No ${ad.app} post uses this copy, so there is no post to delete`, fix: `Check it in ${ad.app}: it may be left over from an earlier import. Grabbit never removes an app's files.` };
      }
      if (a.used > 1) {
        return { why: `${ad.app} has ${a.used} posts using this copy; Grabbit deletes only a copy one post uses`, fix: `Remove the extra posts in ${ad.app} itself.` };
      }
      const cands = survivorCandidates(m, m.root, false);
      if (!cands.length) {
        return {
          why: `Kept: no other live ${ad.app} copy could stand as the surviving copy`,
          fix: `Keep both, or delete the post in ${ad.app} itself if it is not wanted.`,
        };
      }
      const sameClass = cands.filter((x) => this.audienceClass(x) === this.audienceClass(m));
      if (!sameClass.length) {
        return { why: 'Kept: never matched across 18+ and general', fix: 'Keep both, or remove it in the app.' };
      }
      const survivor = sameClass.find((x) => (liveUsed(x) || 0) >= 1) || null;
      if (!survivor) {
        const unknown = sameClass.some((x) => liveUsed(x) == null);
        return unknown
          ? { why: `${ad.app} has not said yet which posts use the copy that would stay`, fix: 'Open the list again in a moment. Nothing is deleted until it has.' }
          : { why: `Kept: no live ${ad.app} post uses the copy that would stay`, fix: 'Keep both copies, or keep a live original first.' };
      }
      return {
        survivor,
        action: 'delete',
        why: `Delete the ${ad.app} post: these files are not identical; the kept copy (${survivor.name}) is a different file that stays, and the post can be restored from the trash until it is purged`,
        fix: `${ad.app} refuses a post with several media files; remove such a post in ${ad.app} itself.`,
      };
    };
    for (const m of members) {
      m.recommended = m.id === keep.id;
      m.score = rec.scores.get(m.id).score;
      m.reasons = rec.scores.get(m.id).reasons;
      m.action = null;
      m.state = 'protected';
      if (match === 'partial') {
        m.why = m.recommended ? 'Recommended to keep' : 'A clip and its source are different videos: nothing to remove';
        continue;
      }
      if (m.id === keep.id) {
        m.why = 'Recommended to keep';
        if (m.owner !== 'grabbit') {
          // The owner may still keep another copy and let this one go;
          // applying re-checks the surviving copy in the keep selection.
          const plan = appPlan(m);
          if (plan.survivor) {
            m.action = plan.action;
            m.state = plan.action;
            if (plan.action === 'delete') m.deleteTo = plan.survivor.id;
            else m.holdImportTo = plan.survivor.id;
            m.suggested = false;
          }
        }
        continue;
      }
      if (m.sha256 === keep.sha256 && !this.isProcessedImport(m)) { m.why = 'Identical to the kept copy (see the Identical tab)'; continue; }
      if (related(m, keep)) {
        m.why = 'An original and its web-optimised rendition: related versions, both stay';
        m.related = true;
        continue;
      }
      if (m.audience === 'adult' && keep.audience !== 'adult') { m.why = 'Kept: never matched across 18+ and general'; continue; }
      if (m.owner !== 'grabbit') {
        const plan = appPlan(m);
        m.why = plan.why;
        m.fix = plan.fix;
        if (plan.state) m.state = plan.state;
        if (plan.survivor) {
          m.action = plan.action;
          m.state = plan.action;
          if (plan.action === 'delete') m.deleteTo = plan.survivor.id;
          else m.holdImportTo = plan.survivor.id;
          m.suggested = false; // never chosen for the owner: a near match is not proof
        }
        continue;
      }
      // A copy's own link protects itself here even when the link is not
      // credible enough to count as referenced: removeSimilar refuses
      // any linked copy, so the plan offers nothing it would refuse.
      if (m.link === 'filename' && m.item_id != null) {
        m.why = 'A library item uses this file';
        m.fix = 'Keep it, or remove the item in Library first.';
        continue;
      }
      m.action = 'trash';
      m.state = 'trash';
      m.suggested = false; // never chosen for the owner: a near match is not proof
      m.why = 'Can go to the trash if you decide it is not needed';
    }
    const reclaim = members.filter((m) => m.action && !m.recommended).reduce((n, m) => n + m.bytes, 0);
    return { keepId: keep.id, reclaim, recommendation: { rule: rec.rule, reasons: keep.reasons || [] } };
  }

  // All groups, built once and cached for a short while.
  // run: count only app answers from this refresh run (the fresh run a list
  // request waited for: refreshAppAudience({ fresh: true }) resolves to its
  // id); a copy without an answer from that run counts as 18+. Without a
  // run, every current answer counts.
  build({ run = null } = {}) {
    // A cached list holds for 15 s, never past the first 'general' app
    // answer it rests on (after that the copy counts as 18+ again), and for
    // a request only when it was built for that same run.
    const c = this.cache;
    if (c && this.now() - c.at < 15000 && this.now() < c.audExp && (run == null || c.run === run)) return c;
    const t0 = this.now();
    this.audTrack = { exp: Infinity, run };
    try {
      return this.buildFresh(t0);
    } finally {
      this.audTrack = null;
    }
  }

  buildFresh(t0) {
    const groups = [];
    // Exact.
    const rows = this.exactRows();
    const acks = new Map(this.db.prepare('SELECT * FROM dupe_acks').all().map((a) => [a.sha256, a]));
    const reviews = this.dx.reviewsFor('exact');
    let i = 0;
    while (i < rows.length) {
      let j = i;
      while (j < rows.length && rows[j].sha256 === rows[i].sha256) j++;
      const members = rows.slice(i, j).map((r) => this.member(r));
      i = j;
      if (members.length < 2) continue;
      // Copies whose posts are all soft-deleted in their app are already
      // resolved: only the app's purge frees the file, so a group with
      // fewer than two live copies is not shown as a duplicate to act on.
      if (members.filter((m) => !m.deleted).length < 2) continue;
      const sha = members[0].sha256;
      const plan = this.planExact(members);
      const ack = acks.get(sha);
      const sig = members.map((m) => m.id).sort((a, b) => a - b).join(',');
      const acked = Boolean(ack && ack.members === sig);
      const rv = reviews.get(signatureOf('exact', [sha]));
      groups.push(this.groupView({
        key: `exact:${sha}`, tab: members.every((m) => m.derivative) ? 'cache' : 'identical', match: 'exact', score: 1,
        members, plan, ack: ack ? { at: ack.at, note: ack.note, current: acked } : null,
        status: acked ? 'known' : rv ? rv.decision : 'open',
      }));
    }
    // Similar photos and videos.
    for (const [kind, tab] of [['photo', 'photos'], ['video', 'videos']]) {
      const sims = this.dx.simGroups(kind);
      const files = this.filesOfShas([...new Set(sims.flatMap((g) => g.members.map((m) => m.sha256)))]);
      const bySha = new Map();
      for (const f of files) {
        if (!bySha.has(f.sha256)) bySha.set(f.sha256, []);
        bySha.get(f.sha256).push(f);
      }
      const revs = new Map([...this.dx.reviewsFor(kind), ...this.dx.reviewsFor(`${kind}-partial`)]);
      const index = new ReviewIndex(revs);
      for (const g of sims) {
        const members = [];
        for (const sm of g.members) {
          // One file per content: the best-placed copy (Grabbit's own first).
          const fs2 = (bySha.get(sm.sha256) || []).map((r) => this.member(r)).filter((m) => !m.derivative);
          if (!fs2.length) continue;
          // A live copy stands for the content; content whose copies are
          // all soft-deleted in their app has no live copy to compare.
          // Grabbit's own first, then an app library copy, then an import
          // copy: a library copy can stand as the surviving copy for a
          // near duplicate, an import copy cannot.
          const place = (m) => (m.owner === 'grabbit' ? 0 : this.isImportMember(m) ? 2 : 1);
          fs2.sort((a, b) => (a.deleted ? 1 : 0) - (b.deleted ? 1 : 0) || place(a) - place(b) || a.id - b.id);
          if (fs2[0].deleted) continue;
          const m = fs2[0];
          m.similarity = sm.score;
          m.distance = sm.distance;
          m.cosine = sm.cosine;
          m.rotated = sm.rotated;
          m.role = sm.role || null;
          m.offset = sm.offset;
          m.matchWhy = sm.why || [];
          m.copies = fs2.length;
          members.push(m);
        }
        if (members.length < 2) continue;
        const plan = this.planSimilar(members, g.match);
        const prefix = g.match === 'partial' ? `${kind}-partial` : kind;
        const shas = members.map((m) => m.sha256);
        const sig = signatureOf(prefix, shas);
        const rv = revs.get(sig) || index.covering(prefix, shas);
        groups.push(this.groupView({
          key: `${kind}:${g.id}`, tab, match: g.match, score: g.score, members, plan, explain: g.explain,
          status: rv ? rv.decision : 'open', signature: sig, earlier: rv ? null : index.earlier(prefix, shas),
        }));
      }
    }
    this.cache = { at: this.now(), groups, ms: this.now() - t0, audExp: this.audTrack.exp, run: this.audTrack.run };
    return this.cache;
  }

  groupView(g) {
    const members = g.members;
    const kinds = new Set(members.map((m) => m.kind));
    const auds = new Set(members.map((m) => m.audience));
    const apps = [...new Set(members.map((m) => m.app || m.rootLabel))];
    const size = members.reduce((n, m) => n + m.bytes, 0);
    const units = new Set(members.map((m) => `${m.dev}:${m.ino}`)).size;
    return {
      key: g.key,
      tab: g.tab,
      match: g.match,
      score: g.score,
      mediaType: kinds.size === 1 ? [...kinds][0] : 'mixed',
      files: members.length,
      bytes: Math.max(...members.map((m) => m.bytes)),
      size,
      stored: g.match === 'exact' ? members[0].bytes * units : size,
      reclaim: g.plan.reclaim,
      apps,
      audience: auds.has('adult') ? (auds.size > 1 ? 'mixed' : 'adult') : auds.has('general') && auds.size === 1 ? 'general' : 'unknown',
      adult: members.some((m) => m.audience === 'adult'),
      crossesAudience: members.some((m) => m.audience === 'adult') && members.some((m) => m.audience !== 'adult'),
      deletable: members.some((m) => m.action),
      protected: members.some((m) => !m.action && !m.recommended),
      newest: Math.max(...members.map((m) => m.mtime_ms || 0)),
      oldest: Math.min(...members.map((m) => m.mtime_ms || 0)),
      status: g.status,
      ack: g.ack || null,
      keepId: g.plan.keepId,
      recommendation: g.plan.recommendation,
      explain: g.explain || null,
      signature: g.signature || null,
      earlier: g.earlier || null,
      mark: markOf(g.signature || g.key, members, g.plan.keepId),
      members,
    };
  }

  // --- listing ------------------------------------------------------------------
  // audRun: see build().
  list(q = {}, { audRun = null } = {}) {
    const tab = TABS.includes(q.tab) ? q.tab : 'identical';
    const adult = ['hide', 'show', 'only'].includes(q.adult) ? q.adult : 'hide';
    const built = this.build({ run: audRun });
    let gs = built.groups.filter((g) => g.tab === tab);
    const hiddenAdult = adult === 'hide' ? gs.filter((g) => g.adult).length : 0;
    if (adult === 'hide') gs = gs.filter((g) => !g.adult);
    if (adult === 'only') gs = gs.filter((g) => g.adult);
    const status = ['open', 'reviewed', 'ignored', 'known', 'keep_all', 'all'].includes(q.status) ? q.status : 'open';
    if (status !== 'all') gs = gs.filter((g) => (status === 'reviewed' ? ['reviewed', 'keep_all', 'known'].includes(g.status) : g.status === status));
    if (q.app) gs = gs.filter((g) => g.apps.includes(String(q.app)));
    if (q.type) gs = gs.filter((g) => g.mediaType === q.type);
    if (q.match) gs = gs.filter((g) => g.match === q.match);
    if (q.deletable === '1') gs = gs.filter((g) => g.deletable);
    if (q.protected === '1') gs = gs.filter((g) => g.protected);
    const minBytes = Number(q.minBytes) || 0;
    if (minBytes) gs = gs.filter((g) => g.bytes >= minBytes);
    const minScore = Number(q.minSimilarity) || 0;
    if (minScore) gs = gs.filter((g) => g.score >= minScore);
    const sort = SORTS.includes(q.sort) ? q.sort : 'space';
    const cmp = {
      space: (a, b) => b.reclaim - a.reclaim || b.size - a.size,
      similarity: (a, b) => b.score - a.score,
      size: (a, b) => b.files - a.files || b.size - a.size,
      newest: (a, b) => b.newest - a.newest,
      oldest: (a, b) => a.oldest - b.oldest,
      type: (a, b) => a.mediaType.localeCompare(b.mediaType) || b.reclaim - a.reclaim,
    }[sort];
    gs = [...gs].sort((a, b) => cmp(a, b) || a.key.localeCompare(b.key));
    const total = gs.length;
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 24));
    const offset = Math.max(0, Number(q.offset) || 0);
    const apps = [...new Set(built.groups.filter((g) => g.tab === tab).flatMap((g) => g.apps))].sort();
    return {
      tab, total, offset, limit, sort, status, hiddenAdult, apps,
      reclaim: gs.reduce((n, g) => n + g.reclaim, 0),
      items: gs.slice(offset, offset + limit).map((g) => this.publicGroup(g, adult)),
    };
  }

  // The keys of every group matching a filter (Select all matching filter).
  matchingKeys(q) {
    const all = this.list({ ...q, limit: 200, offset: 0 });
    // Never a silent cut: the owner would act on part of what they selected.
    if (all.total > MAX_BATCH_GROUPS) throw new DupeError(`${all.total} groups match; narrow the filter to at most ${MAX_BATCH_GROUPS}`);
    const keys = [];
    for (let off = 0; off < all.total && keys.length < MAX_BATCH_GROUPS; off += 200) {
      keys.push(...this.list({ ...q, limit: 200, offset: off }).items.map((g) => g.key));
    }
    return keys;
  }

  publicGroup(g, adult = 'hide') {
    let oneClick = { ok: false, reason: 'Cannot be fixed with one click', keeperId: null };
    try {
      const p = this.planOneClick(g);
      oneClick = { ok: p.ok, reason: p.ok ? null : p.reason, keeperId: p.ok ? p.keeper.id : (p.keeperId || null) };
    } catch {}
    return {
      ...g,
      oneClick,
      members: g.members.map((m) => ({
        id: m.id, sha256: m.sha256, name: m.name, rel: m.rel, rootLabel: m.rootLabel, app: m.app, owner: m.owner,
        bytes: m.bytes, mtime_ms: m.mtime_ms, kind: m.kind, what: m.what, derivative: m.derivative, webOptimized: m.webOptimized,
        audience: m.audience, adultFolder: m.adultFolder, deleted: Boolean(m.deleted),
        // A preview of an 18+ file is offered only when the owner chose to see 18+.
        preview: m.audience === 'adult' && adult === 'hide' ? false : ['image', 'video', 'audio'].includes(m.kind),
        item: m.audience === 'adult' && adult === 'hide' ? null : m.item,
        width: m.width, height: m.height, duration: m.duration, fps: m.fps, vcodec: m.vcodec, acodec: m.acodec,
        bitrate: m.bitrate, container: m.container,
        recommended: m.recommended, score: m.score, reasons: m.reasons, action: m.action, suggested: Boolean(m.suggested),
        state: m.state || (m.action === 'trash' ? 'trash' : m.action ? 'merge' : 'protected'),
        linkTo: m.linkTo || null, holdTo: m.holdTo || null, deleteTo: m.deleteTo || null, holdImportTo: m.holdImportTo || null, why: m.why || null, fix: m.fix || null, related: Boolean(m.related),
        similarity: m.similarity, distance: m.distance, cosine: m.cosine, rotated: m.rotated, role: m.role, offset: m.offset,
        matchWhy: m.matchWhy || null, copies: m.copies || 1,
      })),
    };
  }

  findGroup(key) {
    const g = this.build().groups.find((x) => x.key === String(key));
    if (!g) throw new DupeError('That group is no longer there; refresh the list', 404);
    return g;
  }

  // Refuses an action on a group that is not as the page showed it. An exact
  // group's key is its content, so a decision about it needs no mark; removing
  // copies does, since a scan can have added or replaced one. `mark` undefined
  // is a call from inside Grabbit; null is a page that sent none.
  checkMark(key, g, mark, action) {
    const removing = REMOVING.has(action);
    if (mark === undefined || (String(key).startsWith('exact:') && !removing)) return;
    if (!g || !(removing ? g.mark === mark : sameContents(g.mark, mark))) throw Object.assign(new DupeError('This group has changed. Refresh the list.', 409), { code: 'group_changed' });
  }

  findMarked(key, mark, action) {
    this.checkMark(key, this.build().groups.find((x) => x.key === String(key)), mark, action);
    return this.findGroup(key);
  }

  // --- overview -----------------------------------------------------------------
  overview() {
    const b = this.build();
    const scan = this.scanner ? this.scanner.status() : null;
    const totals = this.db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM file_hashes WHERE gone_at IS NULL').get();
    const by = (tab) => b.groups.filter((g) => g.tab === tab);
    const open = (gs) => gs.filter((g) => g.status === 'open');
    const identical = by('identical');
    const sum = (gs, k) => gs.reduce((n, g) => n + g[k], 0);
    const trash = this.trashSummary();
    const derivs = this.db.prepare(`SELECT root, rel, bytes FROM file_hashes WHERE gone_at IS NULL`).iterate();
    let cacheFiles = 0;
    let cacheBytes = 0;
    for (const r of derivs) {
      const c = classify(this.rootInfo(r.root), r.rel);
      if (c.cls === 'derivative') { cacheFiles++; cacheBytes += r.bytes; }
    }
    const extra = (gs) => gs.reduce((n, g) => n + (g.match === 'exact' ? g.stored - g.bytes : 0), 0);
    return {
      totals: { files: totals.files, bytes: totals.bytes },
      identical: {
        groups: identical.length,
        open: open(identical).length,
        adultGroups: identical.filter((g) => g.adult).length,
        duplicateBytes: extra(identical),
        reclaimable: sum(open(identical), 'reclaim'),
      },
      photos: { groups: by('photos').length, open: open(by('photos')).length, reclaimable: sum(open(by('photos')), 'reclaim') },
      videos: {
        groups: by('videos').filter((g) => g.match !== 'partial').length,
        partial: by('videos').filter((g) => g.match === 'partial').length,
        open: open(by('videos')).length,
      },
      cache: { files: cacheFiles, bytes: cacheBytes, duplicateGroups: by('cache').length, duplicateBytes: extra(by('cache')) },
      trash,
      scan,
      analysis: this.analyzer ? this.analyzer.status() : null,
      history: this.dx.history(10),
      busy: this.busy,
      builtMs: b.ms,
    };
  }

  libraryStatus() {
    const scan = this.scanner ? this.scanner.status() : { roots: [] };
    return scan.roots.map((r) => {
      const ad = this.adapters.get(r.path);
      const info = this.rootOf(r.path) || {};
      return {
        ...r,
        access: info.owner === 'grabbit' ? 'Grabbit' : ad ? (ad.ready().ok ? `${ad.app} (app-owned operations)` : `${ad.app} (not connected: ${ad.ready().why})`) : `${info.app || 'App'} (read only)`,
        adult: Boolean(info.adult),
      };
    });
  }

  // --- actions on one group -----------------------------------------------------
  // action: keep | keep_both | keep_selected | trash_extras | mark_known |
  //         ignore | reopen | merge | hold | delete
  // mark: see checkMark.
  async act(key, action, { keep = [], by = null, note = null, mark = undefined } = {}) {
    // An action that asks the apps first is held to the whole mark after their
    // answer: until then the plan may rest on answers that have run out.
    const asks = REMOVING.has(action) && action !== 'trash_extras';
    const g = this.findMarked(key, mark, asks ? null : action);
    const kind = g.key.split(':')[0];
    const sig = g.match === 'exact' ? signatureOf('exact', [g.members[0].sha256]) : g.signature;
    switch (action) {
      case 'keep':
      case 'reviewed':
        this.dx.setReview(sig, kind, 'reviewed', { keep: keep.length ? keep : [g.keepId], by, note: note || KEPT_NOTE });
        this.invalidate();
        return { ok: true, status: 'reviewed' };
      case 'keep_both':
        if (g.match !== 'exact') this.dx.decidePairs(g.members.map((m) => m.sha256), 'different', by, this.now());
        else this.store.ackGroup(g.members[0].sha256, { note: note || 'Keep all copies', by });
        this.dx.setReview(sig, kind, 'keep_all', { by, note });
        this.invalidate();
        if (this.analyzer && g.match !== 'exact') this.analyzer.markDirty(kind);
        return { ok: true, status: 'keep_all' };
      case 'mark_known':
        if (g.match === 'exact') this.store.ackGroup(g.members[0].sha256, { note, by });
        this.dx.setReview(sig, kind, 'reviewed', { by, note: note || 'Known/OK' });
        this.invalidate();
        return { ok: true, status: 'known' };
      case 'ignore':
        this.dx.setReview(sig, kind, 'ignored', { by, note });
        this.invalidate();
        return { ok: true, status: 'ignored' };
      case 'reopen':
        this.dx.dropReview(sig);
        // A decision that followed along from a larger group stays, since it
        // also speaks for that group's other files; this group is noted as
        // open again on its own.
        if (g.match !== 'exact') {
          const prefix = sig.slice(0, sig.indexOf(':'));
          const from = new ReviewIndex(this.dx.reviewsFor(prefix)).covering(prefix, g.members.map((m) => m.sha256));
          if (from && from.decision !== 'open') this.dx.reopen(sig);
        }
        if (g.match === 'exact') this.store.unackGroup(g.members[0].sha256);
        else this.dx.undecidePairs(g.members.map((m) => m.sha256));
        this.invalidate();
        return { ok: true, status: 'open' };
      case 'keep_selected':
      case 'merge':
      case 'hold':
      case 'delete': {
        // The plan must rest on what the app says now about these copies.
        await this.refreshAppRefs({ members: g.members.filter((m) => this.refsAdapter(m.root)) });
        // It must also still be the plan the owner confirmed: a regroup or a
        // scan may have run meanwhile, and an app's answer can turn a copy that
        // was to stay into one that can go.
        // A call from inside Grabbit confirmed no plan, only these contents.
        const fresh = mark === undefined ? this.findMarked(key, g.mark, null) : this.findMarked(key, mark, action);
        return this.exclusive(`${action} ${fresh.key}`, () => this.applyGroup(fresh, action, { keep, by }));
      }
      case 'trash_extras':
        return this.exclusive(`${action} ${g.key}`, () => this.applyGroup(g, action, { keep, by }));
      default:
        throw new DupeError('Unknown action');
    }
  }

  // Which members go, for a removing action. keep_selected: everything not in
  // `keep` that has an action; trash_extras/merge: the suggested ones.
  selectionOf(g, action, keep) {
    const keepSet = new Set((keep || []).map(Number));
    if (action === 'keep_selected') {
      if (!keepSet.size) throw new DupeError('Choose at least one copy to keep');
      if (![...keepSet].every((id) => g.members.some((m) => m.id === id))) throw new DupeError('A chosen copy is not in this group');
      return g.members.filter((m) => !keepSet.has(m.id));
    }
    if (g.match !== 'exact') throw new DupeError('Choose the copies to keep yourself: a similarity match is never removed for you');
    // hold: the copies no post uses, which the owner asked the app to hold.
    if (action === 'hold') return g.members.filter((m) => m.action === 'hold');
    // delete: the extra app posts the owner asked the app to delete. The
    // recommended copy is never taken by this action; deleting it takes
    // keep_selected with another copy chosen to stay.
    if (action === 'delete') return g.members.filter((m) => m.action === 'delete' && !m.recommended);
    // trash_extras moves copies to the trash and nothing else: a merge or an
    // app link is its own confirmed action, never a side effect of this one.
    const kinds = action === 'merge' ? ['merge', 'link'] : ['trash'];
    return g.members.filter((m) => m.suggested && kinds.includes(m.action));
  }

  async applyGroup(g, action, { keep, by, oneClick = false }) {
    const go = this.selectionOf(g, action, keep);
    const goIds = new Set(go.map((m) => m.id));
    const staying = g.members.filter((m) => !goIds.has(m.id));
    const keepSet = new Set((keep || []).map(Number));
    const keepId = action === 'keep_selected'
      ? (g.members.find((m) => keepSet.has(m.id) && m.recommended) || g.members.find((m) => keepSet.has(m.id))).id
      : g.keepId;
    const out = { done: [], refused: [], bytes: 0 };
    // A near duplicate goes one at a time: these files are not identical,
    // so one Keep selected call removes at most one app post or processed
    // import copy from a similar group. More than one refuses the whole
    // call before anything changes.
    const nearGoers = action === 'keep_selected' && g.match !== 'exact'
      ? go.filter((m) => m.action === 'delete' || m.action === 'hold-import') : [];
    if (nearGoers.length > 1 && !oneClick) {
      const error = 'Only one near-duplicate app copy can go at a time: these files are not identical, so keep the others selected and remove them one by one; nothing changed';
      for (const m of go) {
        out.refused.push({ id: m.id, name: m.name, error: m.action ? error : m.why || 'Kept', fix: m.action ? 'Keep all but one of the near-duplicate app copies selected.' : m.fix || null });
      }
      for (const r of out.refused) this.log(`${action} refused for ${r.name}: ${r.error}`);
      this.log(`${action} on ${g.key} by ${by || 'owner'}: 0 done, ${out.refused.length} refused`);
      return out;
    }
    for (const m of go) {
      if (!m.action) {
        out.refused.push({ id: m.id, name: m.name, error: m.why || 'Kept', fix: m.fix || null });
        continue;
      }
      try {
        const r = await this.applyMember(g, m, keepId, by, staying, { action, keepSet: action === 'keep_selected' ? keepSet : null });
        out.done.push({ id: m.id, name: m.name, ...r });
        out.bytes += Number.isSafeInteger(r.bytes) ? r.bytes : m.bytes;
      } catch (e) {
        out.refused.push({ id: m.id, name: m.name, error: e.message, fix: e.fix || null });
      }
    }
    if (out.done.length) this.dx.setReview(g.match === 'exact' ? signatureOf('exact', [g.members[0].sha256]) : g.signature, g.key.split(':')[0], 'reviewed', { keep: [keepId], by, note: REMOVED_NOTE });
    for (const r of out.refused) this.log(`${action} refused for ${r.name}: ${r.error}${r.fix ? ` (${r.fix})` : ''}`);
    this.log(`${action} on ${g.key} by ${by || 'owner'}: ${out.done.length} done, ${out.refused.length} refused`);
    return out;
  }

  async applyMember(g, m, keepId, by, staying = [], ctx = {}) {
    const reason = g.match === 'exact' ? 'Identical copy' : g.tab === 'photos' ? `Similar photo (${g.match})` : `Similar video (${g.match})`;
    if (m.action === 'trash') {
      if (g.match === 'exact') {
        const id = await this.trash.remove(m.id, { by, plannedKeep: keepId, reason, expectSha: m.sha256 || null });
        return { trash: `g${id}` };
      }
      const kept = g.members.find((x) => x.id === keepId);
      const id = await this.trash.removeSimilar(m.id, keepId, { by, reason, expectSha: m.sha256, expectKeepSha: kept ? kept.sha256 : null });
      return { trash: `g${id}` };
    }
    if (m.action === 'merge') {
      const keepM = g.members.find((x) => x.id === keepId);
      if (!keepM || keepM.owner !== 'grabbit') throw new DupeError('The kept copy is not in a Grabbit folder; choose another to keep');
      const id = await this.trash.mergeLocal(m.id, keepId, { by });
      return { trash: `g${id}`, merged: true };
    }
    if (m.action === 'link') {
      const ad = this.adapters.get(m.root);
      // The copy the owner keeps wins when it is in the same app; the
      // suggested target is only used when it is not.
      const target = g.members.find((x) => x.id === keepId && x.root === m.root) || g.members.find((x) => x.id === m.linkTo && x.root === m.root);
      if (!ad || !target) throw new DupeError('No copy in the same app to share with');
      await this.confirmPosts(ad, target, m);
      // Everything needed to record the merge later, should the answer be
      // lost: the op key lets the app say what became of it (resolveOp).
      const opKey = crypto.randomBytes(16).toString('hex');
      const opId = this.dx.opBegin(ad.id, 'link', {
        keep: target.rel, drop: m.rel, sha256: m.sha256, opKey,
        root: m.root, bytes: m.bytes, keep_root: target.root, kind: m.kind, audience: m.audience,
      }, by, this.now());
      try {
        const r = await ad.link(target.rel, m.rel, m.sha256, opKey);
        // The answer names the held entry. Without a usable id there is
        // nothing to restore or purge later, yet the app may have merged:
        // the operation stays pending for the owner to check.
        // TikShortis always answers with a 32-hex uid; the other apps may omit it.
        const badUid = ad.id === 'tikshortis' ? !/^[0-9a-f]{32}$/i.test(String(r && r.uid)) : (r && r.uid != null && !/^[A-Za-z0-9_-]{1,64}$/.test(String(r.uid)));
        if (!r || !Number.isSafeInteger(r.id) || r.id < 1 || badUid) {
          throw new AdapterError(`${ad.app} answered the merge without a valid entry id`, { status: 424, stalled: true, fix: `Check the item in ${ad.app}; it may have been merged.` });
        }
        const ref = r.uid ? `${r.id}:${r.uid}` : String(r.id);
        const tid = this.recordAppDone(opId, ad, { ref, result: r }, () => this.dx.appTrashAdd({
          adapter: ad.id, ref, root: m.root, rel: m.rel, sha256: m.sha256, bytes: m.bytes,
          keep_root: target.root, keep_rel: target.rel, reason: 'Merged in the app (both posts kept)', kind: m.kind, audience: m.audience, app: ad.app, by,
        }, this.now()));
        // The app merged but could not confirm its folder reached the disk.
        if (r.durable === false) this.log(`${ad.app} merged ${m.rel} (entry ${r.id}) without confirming it on disk`);
        return { trash: `a${tid}`, merged: true };
      } catch (e) {
        this.opFailed(opId, e);
        throw e;
      }
    }
    if (m.action === 'hold') {
      const ad = this.adapters.get(m.root);
      const twin = g.members.find((x) => x.id === m.holdTo && x.root === m.root);
      if (!ad || !ad.caps.has('hold') || !twin) throw new DupeError('No copy a post uses in the same app');
      await this.confirmOrphan(ad, twin, m);
      const opKey = crypto.randomBytes(16).toString('hex');
      const opId = this.dx.opBegin(ad.id, 'hold', {
        drop: m.rel, keep: twin.rel, sha256: m.sha256, opKey,
        root: m.root, bytes: m.bytes, keep_root: twin.root, kind: m.kind, audience: m.audience,
      }, by, this.now());
      try {
        const r = await ad.hold(m.rel, twin.rel, m.sha256, opKey);
        if (!r || !Number.isSafeInteger(r.id) || r.id < 1 || !/^[0-9a-f]{32}$/i.test(String(r.uid))) {
          throw new AdapterError(`${ad.app} answered the hold without a valid entry id`, { status: 424, stalled: true, fix: `Check the item in ${ad.app}; it may have been held.` });
        }
        const ref = `${r.id}:${r.uid}`;
        const tid = this.recordAppDone(opId, ad, { ref, result: r }, () => this.dx.appTrashAdd({
          adapter: ad.id, ref, root: m.root, rel: m.rel, sha256: m.sha256, bytes: m.bytes,
          keep_root: twin.root, keep_rel: twin.rel, reason: APP_HOLD_REASON, kind: m.kind, audience: m.audience, app: ad.app, by,
        }, this.now()));
        if (r.durable === false) this.log(`${ad.app} held ${m.rel} (entry ${r.id}) without confirming it on disk`);
        return { trash: `a${tid}`, held: true };
      } catch (e) {
        this.opFailed(opId, e);
        throw e;
      }
    }
    if (m.action === 'delete') {
      const ad = this.adapters.get(m.root);
      if (!ad || !ad.caps.has('delete') || typeof ad.deletePost !== 'function') {
        throw new DupeError('This app cannot delete a post from Grabbit', 409);
      }
      const near = g.match !== 'exact';
      if (m.deleted || m.derivative || (near && m.webOptimized) || this.isImportMember(m)) {
        throw new DupeError('Only a live, original copy can have its post deleted', 409);
      }
      if (near && g.match === 'partial') {
        throw new DupeError('A clip and its source are different videos: nothing to remove', 409);
      }
      // The surviving copy must be one that stays in this operation: live,
      // an original, not waiting in an import folder, not the same file.
      // For a near duplicate it must also be explicitly kept, in the same
      // library, a different file, and in the same audience class: the
      // kept copy is a different file, so it is the only thing standing
      // in this copy's place.
      const generatedOf = (x) => x.derivative || x.webOptimized;
      const survivor = staying
        .filter((x) => x.id !== m.id && !x.deleted && !x.derivative
          && !(x.dev === m.dev && x.ino === m.ino)
          && !this.isImportMember(x)
          && (!near || (ctx.keepSet && ctx.keepSet.has(x.id) && x.root === m.root && x.sha256 !== m.sha256
            && !generatedOf(x) && this.audienceClass(x) === this.audienceClass(m)
            && !relatedRenditions({ ...m, rootInfo: this.rootOf(m.root) }, { ...x, rootInfo: this.rootOf(x.root) }))))
        .sort((a, b) => Number(b.id === keepId) - Number(a.id === keepId) || Number(b.id === m.deleteTo) - Number(a.id === m.deleteTo))[0];
      if (!survivor) {
        throw new DupeError(near
          ? `Kept: no surviving ${ad.app} copy is explicitly kept, so this may be the last copy; nothing changed`
          : 'Kept: no other live copy stays, so this may be the last copy; nothing changed', 409,
        near ? 'Keep the surviving library copy selected as well.' : null);
      }
      await this.confirmDelete(ad, survivor, m, { near });
      // Both files are verified by their bytes (and pinned to their
      // inodes) right before the ask, so a post is never deleted against
      // a copy that is no longer there, or for a file that changed.
      if (near && !await this.verifyCopyFile(m.root, m.rel, m.sha256, m)) {
        throw new DupeError(`Kept: this copy (${m.name}) could not be verified; nothing changed`, 409);
      }
      if (!await this.verifyCopyFile(survivor.root, survivor.rel, near ? survivor.sha256 : m.sha256, survivor)) {
        throw new DupeError(`Kept: the copy that stays (${survivor.name}) could not be verified; nothing changed`, 409);
      }
      const opKey = crypto.randomBytes(16).toString('hex');
      const opId = this.dx.opBegin(ad.id, 'delete-post', {
        drop: m.rel, keep: survivor.rel, sha256: m.sha256, opKey,
        root: m.root, bytes: m.bytes, keep_root: survivor.root, kind: m.kind, audience: m.audience,
        ...(near ? { near: true, match: g.match, keep_sha256: survivor.sha256 } : {}),
      }, by, this.now());
      try {
        const r = near
          ? await ad.deletePost(m.rel, m.sha256, opKey, { rel: survivor.rel, sha256: survivor.sha256 })
          : await ad.deletePost(m.rel, m.sha256, opKey);
        const badUid = r && r.uid != null && !/^[A-Za-z0-9_-]{1,64}$/.test(String(r.uid));
        if (!r || !Number.isSafeInteger(r.id) || r.id < 1 || badUid || !Number.isSafeInteger(r.bytes) || r.bytes < 0 || r.postId == null) {
          throw new AdapterError(`${ad.app} answered the post delete without a valid entry id`, { status: 424, stalled: true, fix: `Check the post in ${ad.app}; it may have been deleted.` });
        }
        const ref = r.uid ? `${r.id}:${r.uid}` : String(r.id);
        const tid = this.recordAppDone(opId, ad, { ref, result: r }, () => this.dx.appTrashAdd({
          adapter: ad.id, ref, root: m.root, rel: m.rel, sha256: m.sha256, bytes: r.bytes,
          keep_root: survivor.root, keep_rel: survivor.rel, keep_sha256: near ? survivor.sha256 : null,
          reason: near ? APP_NEAR_DELETE_REASON : APP_DELETE_REASON, kind: m.kind, audience: m.audience, app: ad.app, by,
        }, this.now()));
        return { trash: `a${tid}`, deletedPost: true, postId: r.postId, ...(near ? { near: true } : {}) };
      } catch (e) {
        this.opFailed(opId, e);
        throw e;
      }
    }
    if (m.action === 'hold-import') {
      // Only Keep selected, with the surviving library copy explicitly
      // kept: never a batch, never a side effect of another action.
      const rootInfo = this.rootOf(m.root) || {};
      const ad = this.importAdapter(m);
      if (!ad || typeof ad.holdImport !== 'function') {
        throw new DupeError('This app cannot hold a processed import copy from Grabbit', 409);
      }
      if (!this.isProcessedImport(m) || m.deleted || m.derivative || m.webOptimized || g.match === 'partial') {
        throw new DupeError('Only a processed import copy can be held by the app; a copy still waiting to be imported stays', 409);
      }
      const survivor = staying
        .filter((x) => x.id !== m.id && x.root === rootInfo.importFor && !x.deleted && !x.derivative && !x.webOptimized
          && !this.isImportMember(x) && !(x.dev === m.dev && x.ino === m.ino)
          && ctx.keepSet && ctx.keepSet.has(x.id)
          && (g.match === 'exact' ? x.sha256 === m.sha256 : true)
          && !relatedRenditions({ ...m, rootInfo }, { ...x, rootInfo: this.rootOf(x.root) }))
        .sort((a, b) => Number(b.id === keepId) - Number(a.id === keepId) || Number(b.id === m.holdImportTo) - Number(a.id === m.holdImportTo)
          || Number(b.sha256 === m.sha256) - Number(a.sha256 === m.sha256))[0];
      if (!survivor) {
        throw new DupeError(`Kept: no surviving ${ad.app} library copy is explicitly kept, so this may be the last copy; nothing changed`, 409,
          'Keep the surviving library copy selected as well.');
      }
      const differentFile = survivor.sha256 !== m.sha256;
      if (differentFile && g.match === 'exact') {
        throw new DupeError('Kept: the surviving library copy does not have the same bytes; nothing changed', 409);
      }
      await this.confirmImportSurvivor(ad, survivor, m, { near: differentFile });
      // The survivor is verified by its bytes and pinned to its inode
      // right before the ask. The import copy is verified the same way
      // when it is still there; when it is already gone, the app is still
      // asked, so it can verify the survivor itself and answer
      // alreadyGone. Grabbit never writes in the import folder.
      if (!await this.verifyCopyFile(survivor.root, survivor.rel, survivor.sha256, survivor)) {
        throw new DupeError(`Kept: the copy that stays (${survivor.name}) could not be verified; nothing changed`, 409);
      }
      let offerGone = false;
      try {
        fs.lstatSync(path.join(m.root, m.rel));
      } catch (e) {
        if (e && e.code === 'ENOENT') offerGone = true;
        else throw new DupeError(`Kept: this import copy (${m.name}) could not be verified; nothing changed`, 409);
      }
      if (!offerGone && !await this.verifyCopyFile(m.root, m.rel, m.sha256, m)) {
        throw new DupeError(`Kept: this import copy (${m.name}) could not be verified; nothing changed`, 409);
      }
      const opKey = crypto.randomBytes(16).toString('hex');
      const opId = this.dx.opBegin(ad.id, 'hold-import', {
        drop: m.rel, keep: survivor.rel, sha256: m.sha256, keep_sha256: survivor.sha256, opKey,
        root: m.root, bytes: m.bytes, keep_root: survivor.root, kind: m.kind, audience: m.audience,
        near: differentFile, match: g.match,
      }, by, this.now());
      try {
        const r = await ad.holdImport(m.rel, m.sha256, { rel: survivor.rel, sha256: survivor.sha256 }, opKey);
        const badUid = !r || typeof r.uid !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.uid);
        const gone = r && r.alreadyGone === true && r.id == null;
        const held = r && r.alreadyGone === false && Number.isSafeInteger(r.id) && r.id > 0 && !badUid
          && Number.isSafeInteger(r.bytes) && r.bytes >= 0 && r.postId == null
          && (r.state == null || r.state === 'held') && (r.kind == null || r.kind === 'import');
        if (!gone && !held) {
          throw new AdapterError(`${ad.app} answered the processed import hold without a valid entry id`, { status: 424, stalled: true, fix: `Check the import copy in ${ad.app}; it may have been held.` });
        }
        if (gone) {
          // Nothing is held, so there is no trash record: the survivor
          // was verified here and again by the app.
          this.recordAppDone(opId, ad, { result: r }, () => null);
          return { heldImport: true, alreadyGone: true, bytes: 0 };
        }
        const ref = r.uid ? `${r.id}:${r.uid}` : String(r.id);
        const tid = this.recordAppDone(opId, ad, { ref, result: r }, () => this.dx.appTrashAdd({
          adapter: ad.id, ref, root: m.root, rel: m.rel, sha256: m.sha256, bytes: r.bytes,
          keep_root: survivor.root, keep_rel: survivor.rel, keep_sha256: survivor.sha256,
          reason: differentFile ? APP_IMPORT_NEAR_HOLD_REASON : APP_IMPORT_HOLD_REASON,
          kind: m.kind, audience: m.audience, app: ad.app, by,
        }, this.now()));
        return { trash: `a${tid}`, heldImport: true, ...(differentFile ? { near: true } : {}) };
      } catch (e) {
        this.opFailed(opId, e);
        throw e;
      }
    }
    throw new DupeError('Nothing to do for this copy');
  }

  // Reads one copy back and checks it still holds exactly these bytes, in
  // its own root and not through a symlink. `expect` (a scan member) also
  // pins the inode, so a different file at the name is not the survivor.
  async verifyCopyFile(root, rel, sha256, expect = null) {
    try {
      const rootAbs = path.resolve(root);
      const abs = path.resolve(rootAbs, rel);
      if (!abs.startsWith(rootAbs + path.sep)) return null;
      const st = fs.lstatSync(abs);
      if (!st.isFile()) return null;
      if (expect && (Number(st.dev) !== Number(expect.dev) || Number(st.ino) !== Number(expect.ino))) return null;
      const realRoot = fs.realpathSync(rootAbs);
      if (fs.realpathSync(abs) !== path.join(realRoot, path.relative(rootAbs, abs))) return null;
      if (await sha256File(abs) !== sha256) return null;
      const after = fs.lstatSync(abs);
      if (!after.isFile() || after.dev !== st.dev || after.ino !== st.ino || after.size !== st.size || after.mtimeMs !== st.mtimeMs) return null;
      return after;
    } catch {
      return null;
    }
  }

  // Right before a post delete: the app is asked again. The copy must
  // still be used by exactly one live post, and a survivor in the same
  // app must still have a live post. A refusal from the app itself (a
  // multi-media post) is logged by the caller and shown to the owner.
  async confirmDelete(ad, survivor, m, { near = false } = {}) {
    if (!ad.caps.has('lookup')) throw new DupeError(`${ad.app} cannot say which posts use these copies, so Grabbit does not delete a post`, 409);
    const askedAt = this.now();
    const sameApp = survivor.root === m.root;
    let r;
    try {
      r = await ad.lookup(sameApp ? [m.rel, survivor.rel] : [m.rel]);
    } catch (e) {
      throw new DupeError(`${ad.app} could not say which posts use these copies (${e.message}); nothing changed`, 409);
    }
    if (this.noteRefs(sameApp ? [m, survivor] : [m], r, askedAt)) this.invalidate();
    const live = (x) => {
      const it = r.get(x.rel);
      if (!it || !Array.isArray(it.refs)) return null;
      const isDeleted = (ref) => ref && (ref.deleted === true || ref.deleted === 1 || ref.deleted === '1');
      const liveRefs = it.refs.filter((ref) => ref && !isDeleted(ref));
      const aud = liveRefs.length && liveRefs.every((ref) => ref.audience === 'general') ? 'general'
        : liveRefs.some((ref) => ref.audience === 'adult') ? 'adult' : 'unknown';
      return { n: liveRefs.length, aud, deleted: liveRefs.length === 0 && (isDeleted(it) || it.refs.length > 0) };
    };
    const mine = live(m);
    if (!mine) throw new DupeError(`${ad.app} did not report on this copy; nothing changed`, 409);
    if (mine.deleted) throw new DupeError(`The post using ${m.name} is already deleted in ${ad.app}; purge it there (Admin > Cleaning) to free the space`, 409);
    if (mine.n === 0) throw new DupeError(`No ${ad.app} post uses ${m.name}, so there is no post to delete`, 409);
    if (mine.n > 1) throw new DupeError(`${ad.app} has ${mine.n} posts using ${m.name}; Grabbit deletes only a copy one post uses`, 409, `Remove the extra posts in ${ad.app} itself.`);
    if (sameApp) {
      const kept = live(survivor);
      if (!kept || kept.n === 0) throw new DupeError(`No live ${ad.app} post uses ${survivor.name} any more, so ${m.name} may be the last copy; nothing changed`, 409);
      // A near duplicate is a different file: it is never deleted across
      // the 18+/general line, whichever way the posts now read.
      if (near && mine.aud !== kept.aud) {
        throw new DupeError(`Kept: ${m.name} and the copy that stays are not in the same audience class in ${ad.app}; a near duplicate is never matched across 18+ and general; nothing changed`, 409);
      }
    } else if (near) {
      throw new DupeError(`Kept: the surviving copy is not in ${ad.app}'s library; nothing changed`, 409);
    }
  }

  // Right before a processed import copy is held: the app is asked again
  // about the surviving library copy. It must still have a live post,
  // and for a near match it must not cross a known 18+/general line.
  async confirmImportSurvivor(ad, survivor, m, { near = false } = {}) {
    if (!ad.caps.has('lookup')) throw new DupeError(`${ad.app} cannot say which posts use these copies, so Grabbit does not ask it to hold an import copy`, 409);
    const askedAt = this.now();
    let r;
    try {
      r = await ad.lookup([survivor.rel]);
    } catch (e) {
      throw new DupeError(`${ad.app} could not say which posts use the surviving copy (${e.message}); nothing changed`, 409);
    }
    if (this.noteRefs([survivor], r, askedAt)) this.invalidate();
    const it = r.get(survivor.rel);
    if (!it || !Array.isArray(it.refs)) throw new DupeError(`${ad.app} did not report on the surviving copy; nothing changed`, 409);
    const isDeleted = (ref) => ref && (ref.deleted === true || ref.deleted === 1 || ref.deleted === '1');
    const liveRefs = it.refs.filter((ref) => ref && !isDeleted(ref));
    if (!liveRefs.length) throw new DupeError(`No live ${ad.app} post uses ${survivor.name} any more, so ${m.name} may be the last copy; nothing changed`, 409);
    if (near) {
      const aud = liveRefs.every((ref) => ref.audience === 'general') ? 'general'
        : liveRefs.some((ref) => ref.audience === 'adult') ? 'adult' : 'unknown';
      const mine = m.audience;
      if ((mine === 'adult' || mine === 'general') && (aud === 'adult' || aud === 'general') && mine !== aud) {
        throw new DupeError(`Kept: ${m.name} and the copy that stays are not in the same audience class; a near duplicate is never matched across 18+ and general; nothing changed`, 409);
      }
    }
  }

  // --- batch ----------------------------------------------------------------------
  // action: trash_extras | mark_reviewed | ignore | keep_both
  // marks: group key -> mark, for the groups in `keys` (see checkMark).

  // --- one-click fix: keep the highest resolution --------------------------------
  // The one-click rule (2027-01-01): one button fixes a whole group. The
  // keeper is the copy with the highest resolution; every other copy goes
  // through its own existing safe route (Grabbit trash, app post delete,
  // app hold, merge/link). Nothing is ever deleted permanently here.
  //
  // Pre-flight is atomic: every non-keeper copy is checked BEFORE anything
  // moves. If any copy cannot go (protected with no delete capability, a
  // partial video match, a copy whose removal depends on a different copy
  // staying, a rendition relationship, an 18+/general crossing), the whole
  // group is left untouched and the reason is returned. The keeper file is
  // verified on disk before and its scan row after the removals; the
  // per-copy routes themselves re-verify hashes/survivors as they run.
  planOneClick(g) {
    if (g.match === "partial") {
      return { ok: false, reason: "A clip and its source are different videos: nothing to remove", blocked: [] };
    }
    const members = g.members;
    const hasOriginal = members.some((x) => !x.deleted && !x.derivative && !x.webOptimized);
    const generated = (m) => m.derivative || (m.webOptimized && hasOriginal);
    const candidates = members.filter((m) => !m.deleted && !generated(m) && !this.isImportMember(m));
    if (!candidates.length) return { ok: false, reason: "No copy in this group can stand as the keeper", blocked: [] };
    const pick = quality.chooseHighest(candidates);
    const keeper = candidates.find((m) => m.id === pick.keepId);
    const blocked = [];
    const goers = [];
    const synth = [];
    for (const m of members) {
      if (m.id === keeper.id) continue;
      if (m.dev === keeper.dev && m.ino === keeper.ino) continue; // another name for the keeper file itself
      const fail = (error) => blocked.push({ id: m.id, name: m.name, error });
      if (!m.action && m.id === g.keepId && m.owner === "grabbit" && !m.deleted && !generated(m) && !m.item_id && (!m.link || m.link === "none")) {
        // The plan's own keeper, in a Grabbit folder, with nothing using
        // it: it can go to Grabbit's trash like any other local copy when
        // the highest-resolution copy is a different one. fixHighest sets
        // the trash action on a clone before applying.
        goers.push(m);
        synth.push(m.id);
        continue;
      }
      if (!m.action) {
        const ad = this.adapters.get(m.root);
        const appName = (ad && ad.app) || (this.rootOf(m.root) || {}).app || null;
        fail(m.owner !== "grabbit" && !(ad && ad.caps.has("delete")) && appName ? `Protected \u2013 delete in ${appName}` : (m.why || "Protected: this copy cannot be removed here"));
        continue;
      }
      if (m.action === "hold" && m.holdTo !== keeper.id) { fail("This copy can only be held against a different copy staying"); continue; }
      if (m.action === "hold-import" && m.holdImportTo !== keeper.id) { fail("This import copy can only be held against a different copy staying"); continue; }
      if (m.action === "merge" && keeper.owner !== "grabbit") { fail("The highest-resolution copy is not in a Grabbit folder, so references cannot be merged into it"); continue; }
      if (m.action === "link" && keeper.root !== m.root) { fail("The highest-resolution copy is in another app, so this copy cannot be merged into it"); continue; }
      if (m.action === "delete" && g.match !== "exact") {
        if (keeper.root !== m.root) { fail("The highest-resolution copy is in another app, so this post cannot be deleted against it"); continue; }
        if (keeper.sha256 === m.sha256) { fail("Identical to the kept copy (see the Identical tab)"); continue; }
        if (this.audienceClass(keeper) !== this.audienceClass(m)) { fail("Kept: never matched across 18+ and general"); continue; }
        if (relatedRenditions({ ...m, rootInfo: this.rootOf(m.root) }, { ...keeper, rootInfo: this.rootOf(keeper.root) })) { fail("An original and its web-optimised rendition: related versions, both stay"); continue; }
      }
      goers.push(m);
    }
    if (blocked.length) return { ok: false, reason: blocked[0].error, blocked, keeperId: keeper.id };
    if (!goers.length) return { ok: false, reason: "Nothing to remove in this group", blocked: [], keeperId: keeper.id };
    return { ok: true, keeper, goers, synth, reasons: pick.reasons };
  }

  keeperOnDisk(m) {
    try { return fs.statSync(path.join(m.root, m.rel)).isFile(); } catch { return false; }
  }

  async fixHighest(key, { by = null, mark = undefined } = {}) {
    const first = this.findMarked(key, mark, "keep_selected");
    await this.refreshAppRefs({ members: first.members.filter((m) => this.refsAdapter(m.root)) });
    const g = this.findMarked(key, mark, "keep_selected");
    return this.exclusive(`fix_highest ${g.key}`, async () => {
      const plan = this.planOneClick(g);
      if (!plan.ok) return { fixed: false, reason: plan.reason, blocked: plan.blocked || [], keeperId: plan.keeperId || null };
      if (!this.keeperOnDisk(plan.keeper)) {
        return { fixed: false, reason: "The highest-resolution copy is not on disk; nothing changed", blocked: [], keeperId: plan.keeper.id };
      }
      const target = plan.synth && plan.synth.length
        ? { ...g, members: g.members.map((m) => (plan.synth.includes(m.id) ? { ...m, action: "trash", state: "trash" } : m)) }
        : g;
      const out = await this.applyGroup(target, "keep_selected", { keep: [plan.keeper.id], by, oneClick: true });
      if (out.refused.length) {
        return { fixed: false, partial: out.done.length > 0, reason: "Some copies could not be removed; the group was not fully fixed", done: out.done, refused: out.refused, keeperId: plan.keeper.id };
      }
      const row = this.db.prepare("SELECT id FROM file_hashes WHERE id = ? AND gone_at IS NULL").get(plan.keeper.id);
      if (!row || !this.keeperOnDisk(plan.keeper)) {
        return { fixed: false, partial: true, reason: "The keeper copy could not be verified after the fix", done: out.done, refused: [], keeperId: plan.keeper.id };
      }
      this.invalidate();
      return { fixed: true, keeperId: plan.keeper.id, keeperName: plan.keeper.name, done: out.done, bytes: out.bytes, reasons: plan.reasons };
    });
  }

  // The selected-groups run: same rules per group, sequential, with an
  // honest per-group outcome. A group that fails pre-flight is skipped
  // untouched; nothing is hidden.
  async fixHighestMany(keys, { by = null, marks = new Map() } = {}) {
    const out = { fixed: [], skipped: [], failed: [] };
    for (const key of keys) {
      try {
        const r = await this.fixHighest(key, { by, mark: marks.get(key) });
        if (r.fixed) out.fixed.push({ key, keeperId: r.keeperId, removed: r.done.length, bytes: r.bytes });
        else if (r.partial) out.failed.push({ key, reason: r.reason, refused: r.refused || [] });
        else out.skipped.push({ key, reason: r.reason });
      } catch (e) {
        out.failed.push({ key, reason: e.message });
      }
    }
    return out;
  }

  async batch({ keys = [], marks = undefined, filter = null, action, dryRun = true, by = null, expect = null }) {
    if (!['trash_extras', 'mark_reviewed', 'ignore', 'keep_both'].includes(action)) throw new DupeError('Unknown batch action');
    // Copies move to the trash only from groups the owner picked one by one
    // and only after confirming the count the summary showed: a filter can
    // select groups (its dry run returns their keys) but never trash them.
    if (action === 'trash_extras' && !dryRun) {
      if (filter) throw new DupeError('Select the groups first: a filter cannot move copies to the trash');
      if (!expect || !Number.isFinite(Number(expect.files))) throw new DupeError('Confirm how many copies move to the trash');
    }
    let list = filter ? this.matchingKeys(filter) : [...new Set(keys.map(String))];
    if (list.length > MAX_BATCH_GROUPS) throw new DupeError(`At most ${MAX_BATCH_GROUPS} groups at once`);
    const all = new Map(this.build().groups.map((g) => [g.key, g]));
    // One changed group refuses the whole batch, before anything is done.
    if (marks !== undefined && !filter) for (const k of list) this.checkMark(k, all.get(k), marks.get(k) ?? null, action);
    const groups = list.map((k) => all.get(k)).filter(Boolean);
    const summary = { groups: groups.length, files: 0, bytes: 0, apps: new Set(), blocked: [], similarSkipped: 0, otherActions: 0 };
    for (const g of groups) {
      if (action !== 'trash_extras') { summary.files += g.files; continue; }
      if (g.match !== 'exact') { summary.similarSkipped++; continue; }
      const kept = g.members.find((x) => x.id === g.keepId);
      const counted = new Set(kept ? [`${kept.dev}:${kept.ino}`] : []);
      for (const m of g.members) {
        if (m.recommended) continue;
        // Only copies this action moves are counted: a suggested merge or
        // app link is its own confirmed action and is listed apart.
        if (m.action && m.action !== 'trash' && (m.suggested || m.action === 'delete' || m.action === 'hold' || m.action === 'hold-import')) {
          summary.otherActions++;
        } else if (m.suggested && m.action) {
          summary.files++;
          const unit = `${m.dev}:${m.ino}`;
          if (!counted.has(unit)) {
            counted.add(unit);
            summary.bytes += m.bytes;
          }
          summary.apps.add(m.app || m.rootLabel);
        } else if (!m.action && !(m.why || '').startsWith('Already stored once')) {
          summary.blocked.push({ group: g.key, name: m.name, why: m.why, fix: m.fix || null });
        }
      }
    }
    const pub = { ...summary, apps: [...summary.apps], blocked: summary.blocked.slice(0, 50), blockedTotal: summary.blocked.length };
    if (dryRun) return { dryRun: true, ...pub, ...(filter ? { keys: groups.map((g) => g.key), marks: Object.fromEntries(groups.filter((g) => g.mark).map((g) => [g.key, g.mark])) } : {}) };
    if (action === 'trash_extras' && Number(expect.files) !== pub.files) {
      throw new DupeError('The selection changed since the summary; review it again', 409);
    }
    if (action !== 'trash_extras') {
      const map = { mark_reviewed: 'reviewed', ignore: 'ignore', keep_both: 'keep_both' };
      for (const g of groups) await this.act(g.key, map[action], { by });
      return { dryRun: false, ...pub, done: groups.length };
    }
    return this.exclusive(`batch ${action}`, async () => {
      const out = { dryRun: false, ...pub, done: 0, doneBytes: 0, refused: [] };
      for (const g of groups) {
        if (g.match !== 'exact') continue;
        const r = await this.applyGroup(g, 'trash_extras', { by });
        out.done += r.done.length;
        out.doneBytes += r.bytes;
        out.refused.push(...r.refused.map((x) => ({ group: g.key, ...x })));
      }
      out.refused = out.refused.slice(0, 100);
      return out;
    });
  }

  // --- trash --------------------------------------------------------------------
  trashEntries() {
    const meta = this.dx.allTrashMeta();
    const held = this.trash ? this.trash.held() : [];
    const appHeld = this.dx.appTrashHeld();
    // Every entry's audience is derived afresh (trashAudience), merged with
    // what was recorded when the copy was removed and never softened: an
    // entry recorded as unknown for an adult item in a general folder, or
    // with no metadata at all, is still hidden as 18+ while the signals
    // say so. The preview flag follows the same answer in trashList.
    const batch = this.trashAudienceBatch([
      ...held.map((t) => ({ t, m: meta.get(t.id) || {} })),
      ...appHeld.map((t) => ({ t, m: t })),
    ]);
    const own = held.map((t) => {
      const m = meta.get(t.id) || {};
      const r = this.rootInfo(t.root);
      const c = classify(r, t.rel);
      // A local near entry rests on a different kept file: the retention
      // clock never purges it (see DupeTrash.purge), so it shows no expiry
      // date, like an app-held near entry.
      const near = isLocalNearTrash(t, m);
      return {
        id: `g${t.id}`, source: 'grabbit', app: m.app || r.app || 'Grabbit', name: path.basename(t.rel), rel: t.rel, rootLabel: r.label || t.root,
        bytes: t.bytes, at: t.at, by: t.by, expiresAt: near ? null : t.purgeAt, reason: m.reason || 'Identical copy (before 3.0.4)', kind: m.kind || c.kind,
        audience: this.trashAudience(t, m, batch), merged: m.reason === 'merged', near, preview: true,
      };
    });
    const days = this.cfg().trashRetentionDays;
    const apps = appHeld.map((t) => {
      const r = this.rootInfo(t.root);
      return {
        id: `a${t.id}`, source: 'app', app: t.app || r.app, name: path.basename(t.rel), rel: t.rel, rootLabel: r.label || t.root,
        // A near entry is never purged by the retention clock (see
        // purgeAppTrash), so it shows no expiry date.
        bytes: t.bytes, at: t.at, by: t.by, expiresAt: days && !isNearAppEntry(t) ? t.at + days * 86400000 : null, reason: t.reason, kind: t.kind,
        audience: this.trashAudience(t, t, batch),
        merged: t.reason !== APP_HOLD_REASON && t.reason !== APP_DELETE_REASON && !KEEPER_VERIFIED_REASONS.has(t.reason),
        deletedPost: t.reason === APP_DELETE_REASON || t.reason === APP_NEAR_DELETE_REASON,
        heldImport: t.reason === APP_IMPORT_HOLD_REASON || t.reason === APP_IMPORT_NEAR_HOLD_REASON,
        near: isNearAppEntry(t), preview: false,
      };
    });
    return own.concat(apps).sort((a, b) => b.at - a.at);
  }

  trashSummary() {
    const all = this.trashEntries();
    // The exact set of entries, so "empty" deletes only what the owner saw:
    // another set with the same count and size gives another fingerprint.
    const fingerprint = crypto.createHash('sha256').update(all.map((t) => t.id).sort().join(',')).digest('hex').slice(0, 32);
    // nearFiles counts Grabbit's own near entries: emptying the trash
    // never deletes those (only a confirmed delete of their own does), so
    // the empty dialog can say how many will stay.
    const nearFiles = all.filter((t) => t.near && t.source === 'grabbit').length;
    return { files: all.length, bytes: all.reduce((n, t) => n + t.bytes, 0), fingerprint, retentionDays: this.cfg().trashRetentionDays, nearFiles };
  }

  trashList(q = {}) {
    const adult = ['hide', 'show', 'only'].includes(q.adult) ? q.adult : 'hide';
    let all = this.trashEntries();
    const hiddenAdult = adult === 'hide' ? all.filter((t) => t.audience === 'adult').length : 0;
    if (adult === 'hide') all = all.filter((t) => t.audience !== 'adult');
    if (adult === 'only') all = all.filter((t) => t.audience === 'adult');
    if (q.app) all = all.filter((t) => t.app === q.app);
    if (q.type) all = all.filter((t) => t.kind === q.type);
    if (q.q) {
      const s = String(q.q).toLowerCase().slice(0, 200);
      all = all.filter((t) => t.rel.toLowerCase().includes(s) || (t.reason || '').toLowerCase().includes(s));
    }
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 50));
    const offset = Math.max(0, Number(q.offset) || 0);
    return {
      total: all.length,
      bytes: all.reduce((n, t) => n + t.bytes, 0),
      hiddenAdult,
      apps: [...new Set(this.trashEntries().map((t) => t.app))].sort(),
      summary: this.trashSummary(),
      unfinished: this.unfinishedOps(),
      offset,
      limit,
      items: all.slice(offset, offset + limit).map((t) => ({ ...t, preview: t.preview && !(t.audience === 'adult' && adult === 'hide') })),
    };
  }

  parseTrashId(id) {
    const m = /^([ga])([1-9][0-9]{0,15})$/.exec(String(id));
    if (!m) throw new DupeError('Not a trash entry');
    return { source: m[1] === 'g' ? 'grabbit' : 'app', id: Number(m[2]) };
  }

  async trashRestore(ids, by) {
    return this.exclusive('restore', async () => {
      const out = { done: [], refused: [] };
      for (const raw of ids) {
        try {
          const t = this.parseTrashId(raw);
          if (t.source === 'grabbit') {
            const r = await this.trash.restore(t.id);
            out.done.push({ id: raw, rel: r.restoredRel, renamed: r.renamed });
          } else {
            const e = this.dx.appTrashGet(t.id);
            if (!e || e.restored_at || e.purged_at) throw new DupeError('Not in the trash');
            const ad = [...this.adapters.values()].find((a) => a.id === e.adapter);
            if (!ad) throw new DupeError(`${e.app} is not connected`);
            const opId = this.dx.opBegin(ad.id, 'restore', { ref: e.ref }, by, this.now());
            try {
              const r = await ad.restore(e.ref);
              this.recordAppDone(opId, ad, { ref: e.ref, result: r }, () => this.dx.appTrashDone(t.id, 'restored_at', this.now()));
            } catch (err) {
              this.opFailed(opId, err);
              throw err;
            }
            out.done.push({ id: raw, rel: e.rel });
          }
        } catch (e) {
          out.refused.push({ id: raw, error: e.message, fix: e.fix || null });
        }
      }
      this.log(`trash restore by ${by || 'owner'}: ${out.done.length} restored, ${out.refused.length} refused`);
      return out;
    });
  }

  // confirmNear is the owner's explicit confirmation, from the delete
  // dialog, that near-duplicate copies in Grabbit's own trash may go even
  // though the copy kept in their place is a different file. Only the
  // boolean true counts; app-held entries ignore it (their keeper check
  // already rests on the named kept copy).
  async trashDelete(ids, by, { confirmNear = false } = {}) {
    return this.exclusive('delete', async () => {
      const out = { done: 0, bytes: 0, refused: [] };
      for (const raw of ids) {
        try {
          const r = await this.deleteOne(raw, by, { confirmNear: confirmNear === true });
          out.done++;
          out.bytes += r.bytes;
        } catch (e) {
          out.refused.push({ id: raw, error: e.message, fix: e.fix || null });
        }
      }
      this.log(`trash delete by ${by || 'owner'}: ${out.done} deleted (${out.bytes} bytes), ${out.refused.length} refused`);
      return out;
    });
  }

  async deleteOne(raw, by, { confirmNear = false } = {}) {
    const t = this.parseTrashId(raw);
    if (t.source === 'grabbit') return this.trash.deletePermanently(t.id, { confirmNear: confirmNear === true });
    const e = this.dx.appTrashGet(t.id);
    if (!e || e.restored_at || e.purged_at) throw new DupeError('Not in the trash');
    const ad = [...this.adapters.values()].find((a) => a.id === e.adapter);
    if (!ad) throw new DupeError(`${e.app} is not connected`);
    // A permanent delete only goes ahead with a verified copy remaining:
    // the copy kept in its place (or another live original with the same
    // bytes) is read back first. The held copy itself never counts.
    if (!await this.verifyAppSurvivor(e)) {
      throw new DupeError(KEEPER_VERIFIED_REASONS.has(e.reason)
        ? 'The copy kept in its place could not be verified, so it stays in the trash; restore it if you still need it'
        : 'No other copy of this file could be verified, so it stays in the trash; restore it if you still need it', 409);
    }
    const opId = this.dx.opBegin(ad.id, 'purge', { ref: e.ref }, by, this.now());
    try {
      const r = await ad.purge(e.ref);
      this.recordAppDone(opId, ad, { ref: e.ref, result: r }, () => this.dx.appTrashDone(t.id, 'purged_at', this.now()));
      return { bytes: e.bytes };
    } catch (err) {
      this.opFailed(opId, err);
      throw err;
    }
  }

  // Whether a verified copy of an app-held entry's bytes remains outside
  // the entry itself: the recorded keeper first, then other scan rows
  // with the same bytes. Import folders and generated files do not count
  // for an original, and a name for the same file does not count either.
  async verifyAppSurvivor(e) {
    // A near-duplicate post delete and a processed import copy rest on
    // one named surviving copy: that exact keeper, with the bytes
    // recorded for it, outside an import folder, not generated, another
    // file than the held one, and still used by a live post in the app.
    // Anything else (another copy with the same bytes, a keeper the app
    // no longer reports a post for, no recorded keeper bytes) does not
    // count: the entry stays until the keeper verifies or it is restored.
    if (KEEPER_VERIFIED_REASONS.has(e.reason) || (e.keep_sha256 && e.keep_sha256 !== e.sha256)) {
      if (!e.keep_root || !e.keep_rel || !e.keep_sha256) return false;
      if (e.keep_root === e.root && e.keep_rel === e.rel) return false;
      const info = this.rootInfo(e.keep_root);
      if (info.import || info.importFor) return false;
      const cls = classify(info, e.keep_rel);
      if (cls.cls !== 'media' || cls.webOptimized) return false;
      const st = await this.verifyCopyFile(e.keep_root, e.keep_rel, e.keep_sha256);
      if (!st) return false;
      let entryStat = null;
      try { entryStat = fs.lstatSync(path.join(e.root, e.rel)); } catch {}
      if (entryStat && st.dev === entryStat.dev && st.ino === entryStat.ino) return false;
      const ad = this.adapters.get(e.keep_root) || [...this.adapters.values()].find((a) => a.id === e.adapter);
      if (!ad || !ad.caps.has('lookup') || typeof ad.lookup !== 'function') return false;
      let r;
      try {
        r = await ad.lookup([e.keep_rel]);
      } catch {
        return false;
      }
      const it = r && r.get(e.keep_rel);
      if (!it || !Array.isArray(it.refs)) return false;
      const isDeleted = (ref) => ref && (ref.deleted === true || ref.deleted === 1 || ref.deleted === '1');
      return it.refs.some((ref) => ref && !isDeleted(ref));
    }
    const entryCls = classify(this.rootInfo(e.root), e.rel);
    const entryGenerated = entryCls.cls !== 'media' || entryCls.webOptimized;
    let entryStat = null;
    try { entryStat = fs.lstatSync(path.join(e.root, e.rel)); } catch {}
    const cands = [];
    if (e.keep_root && e.keep_rel) cands.push({ root: e.keep_root, rel: e.keep_rel });
    try {
      for (const m of this.store.dupeMembers(e.sha256) || []) cands.push({ root: m.root, rel: m.rel });
    } catch {}
    const seen = new Set();
    for (const c of cands) {
      const key = `${c.root}\0${c.rel}`;
      if (seen.has(key) || (c.root === e.root && c.rel === e.rel)) continue;
      seen.add(key);
      const info = this.rootInfo(c.root);
      if (info.import || info.importFor) continue;
      const cls = classify(info, c.rel);
      if (!entryGenerated && (cls.cls !== 'media' || cls.webOptimized)) continue;
      const st = await this.verifyCopyFile(c.root, c.rel, e.sha256);
      if (!st) continue;
      if (entryStat && st.dev === entryStat.dev && st.ino === entryStat.ino) continue;
      return true;
    }
    return false;
  }

  // Empties the whole trash, if it still holds what the owner confirmed.
  async trashEmpty(expect, by) {
    const s = this.trashSummary();
    if (!expect || Number(expect.files) !== s.files || Number(expect.bytes) !== s.bytes || expect.fingerprint !== s.fingerprint) {
      throw new DupeError('The trash changed since you opened it; check it again', 409);
    }
    const ids = this.trashEntries().map((t) => t.id);
    // Emptying never carries a near confirmation: Grabbit's own near
    // entries with no exact copy left are refused and counted, and stay
    // for a confirmed delete of their own.
    const r = await this.trashDelete(ids, by);
    this.log(`trash emptied by ${by || 'owner'}: ${r.done} files, ${r.bytes} bytes`);
    return r;
  }

  // App entries past the retention time are purged by the app (best effort;
  // an unreachable app is tried again next hour). Runs under the lock that
  // restore and delete use, so an entry is never purged while it is restored;
  // when that lock is held, the purge waits for the next hour.
  async purgeAppTrash() {
    const days = this.cfg().trashRetentionDays;
    if (!days) return 0;
    return this.whenFree('retention purge', async () => {
      let n = 0;
      for (const e of this.dx.appTrashHeld()) {
        // Re-read each time: switching to manual cleanup during a slow purge
        // stops the remaining requests.
        const d = this.cfg().trashRetentionDays;
        if (!d) break;
        if (e.at + d * 86400000 > this.now()) continue;
        // A near entry rests on a different kept file: only the owner
        // purges it, never the retention clock.
        if (isNearAppEntry(e)) continue;
        try {
          await this.deleteOne(`a${e.id}`, 'retention');
          n++;
        } catch {
          // retried next time
        }
      }
      return n;
    }, 0);
  }

  // Grabbit's own held copies past the hold time, under the same lock.
  async purgeGrabbitTrash() {
    if (!this.trash) return 0;
    return this.whenFree('retention purge', async () => this.trash.purge(), 0);
  }

  // --- cache & thumbnails ---------------------------------------------------------
  async cacheReport() {
    const per = new Map();
    for (const r of this.db.prepare('SELECT root, rel, bytes, sha256 FROM file_hashes WHERE gone_at IS NULL').iterate()) {
      const info = this.rootInfo(r.root);
      const c = classify(info, r.rel);
      if (c.cls !== 'derivative') continue;
      const k = `${info.app || info.label}|${c.what}`;
      if (!per.has(k)) per.set(k, { app: info.app || info.label, what: c.what, files: 0, bytes: 0, regenerable: c.regenerable });
      const e = per.get(k);
      e.files++;
      e.bytes += r.bytes;
    }
    const dupGroups = this.build().groups.filter((g) => g.tab === 'cache');
    const apps = [];
    for (const ad of new Set(this.adapters.values())) {
      if (!ad.caps.has('cache')) continue;
      try {
        const r = await ad.cache();
        apps.push({ app: ad.app, id: ad.id, ok: true, ...r });
      } catch (e) {
        apps.push({ app: ad.app, id: ad.id, ok: false, error: e.message, fix: e.fix || null });
      }
    }
    return {
      kinds: [...per.values()].sort((a, b) => b.bytes - a.bytes),
      files: [...per.values()].reduce((n, e) => n + e.files, 0),
      bytes: [...per.values()].reduce((n, e) => n + e.bytes, 0),
      duplicateGroups: dupGroups.length,
      duplicateFiles: dupGroups.reduce((n, g) => n + g.files - 1, 0),
      duplicateBytes: dupGroups.reduce((n, g) => n + g.stored - g.bytes, 0),
      apps,
    };
  }

  // retryFailed (rebuild only): egram retries the thumbnails that failed in
  // the last 30 minutes instead of skipping them. cursor (rebuild only):
  // egram's own resume point from its previous answer, passed back verbatim.
  async cacheAction(appId, action, dryRun, by, { retryFailed = false, cursor = null } = {}) {
    const ad = [...new Set(this.adapters.values())].find((a) => a.id === appId);
    if (!ad) throw new DupeError('Unknown app', 404);
    if (!['clean', 'rebuild'].includes(action)) throw new DupeError('Unknown cache action');
    // A resume point that is not (or no longer) valid is the one error that
    // tells the page to forget it: code 'bad_cursor'. Any other failure
    // (a timeout, an outage, a busy app) keeps the saved place.
    const badCursor = () => Object.assign(new DupeError('The saved rebuild position is no longer valid; start the rebuild again', 400), { code: 'bad_cursor' });
    if (cursor != null && !(typeof cursor === 'string' ? /^[A-Za-z0-9_:.-]{1,200}$/.test(cursor) : Number.isSafeInteger(cursor) && cursor >= 0)) {
      throw badCursor();
    }
    const body = { dryRun: Boolean(dryRun), retryFailed: Boolean(retryFailed), ...(cursor != null ? { cursor } : {}) };
    const run = () => (action === 'clean' ? ad.cacheClean(dryRun) : ad.cacheRebuild(body).catch((e) => {
      // egram answers a cursor it did not hand out with 400 "Invalid cursor".
      if (cursor != null && e instanceof AdapterError && !e.stalled && /^Invalid cursor$/i.test(e.message)) throw badCursor();
      throw e;
    }));
    if (dryRun) return run();
    return this.exclusive(`cache ${action}`, async () => {
      const opId = this.dx.opBegin(ad.id, `cache-${action}`, {}, by, this.now());
      try {
        const r = await run();
        this.recordAppDone(opId, ad, { result: r }, () => null);
        this.log(`cache ${action} in ${ad.app} by ${by || 'owner'}: ${JSON.stringify(r).slice(0, 200)}`);
        return r;
      } catch (e) {
        this.opFailed(opId, e);
        throw e;
      }
    });
  }

  // Right before a merge: the app is asked again which posts use the two
  // copies. A merge keeps two posts, so each copy needs one; otherwise the
  // app would refuse anyway, and Grabbit says why without asking it to.
  async confirmPosts(ad, target, m) {
    if (!ad.caps.has('lookup')) throw new DupeError(`${ad.app} cannot say which posts use these copies, so Grabbit does not merge them`, 409);
    const askedAt = this.now();
    let r;
    try {
      r = await ad.lookup([target.rel, m.rel]);
    } catch (e) {
      throw new DupeError(`${ad.app} could not say which posts use these copies (${e.message}); nothing changed`, 409);
    }
    if (this.noteRefs([target, m], r, askedAt)) this.invalidate();
    const count = (x) => {
      const it = r.get(x.rel);
      return it && Array.isArray(it.refs) ? it.refs.length : null;
    };
    const drop = count(m);
    const kept = count(target);
    if (drop == null || kept == null) throw new DupeError(`${ad.app} did not report on these copies; nothing changed`, 409);
    if (drop === 0) {
      throw new DupeError(`No ${ad.app} post uses ${m.name}, so there is nothing to merge`, 409, `Check it in ${ad.app}: it may be left over from an earlier import.`);
    }
    if (kept === 0) {
      throw new DupeError(`No ${ad.app} post uses the copy to keep (${target.name})`, 409, 'Keep a copy that a post uses.');
    }
  }

  // Right before a hold: the app is asked again. The copy must still have no
  // post and the twin must still have one (it keeps the bytes).
  async confirmOrphan(ad, twin, m) {
    if (!ad.caps.has('lookup')) throw new DupeError(`${ad.app} cannot say which posts use these copies, so Grabbit does not ask it to hold one`, 409);
    const askedAt = this.now();
    let r;
    try {
      r = await ad.lookup([twin.rel, m.rel]);
    } catch (e) {
      throw new DupeError(`${ad.app} could not say which posts use these copies (${e.message}); nothing changed`, 409);
    }
    if (this.noteRefs([twin, m], r, askedAt)) this.invalidate();
    const count = (x) => {
      const it = r.get(x.rel);
      return it && Array.isArray(it.refs) ? it.refs.length : null;
    };
    const mine = count(m);
    const kept = count(twin);
    if (mine == null || kept == null) throw new DupeError(`${ad.app} did not report on these copies; nothing changed`, 409);
    if (mine > 0) throw new DupeError(`A ${ad.app} post uses ${m.name} now, so it stays`, 409);
    if (kept === 0) throw new DupeError(`No ${ad.app} post uses ${twin.name} any more, so ${m.name} may be the last copy; nothing changed`, 409);
  }

  // --- app references ----------------------------------------------------------------
  // What the apps say about the copies of one group (posts, likes, comments).
  async references(key) {
    const g = this.findGroup(key);
    const out = {};
    const byRoot = new Map();
    for (const m of g.members) {
      const ad = this.adapters.get(m.root);
      if (!ad || !ad.caps.has('lookup')) continue;
      if (!byRoot.has(m.root)) byRoot.set(m.root, { ad, members: [] });
      byRoot.get(m.root).members.push(m);
    }
    for (const { ad, members } of byRoot.values()) {
      try {
        const askedAt = this.now();
        const r = await ad.lookup(members.map((m) => m.rel));
        if (this.noteRefs(members, r, askedAt)) this.invalidate();
        // A copy the app left out of its answer is unknown, not unused.
        for (const m of members) out[m.id] = { app: ad.app, ...(r.get(m.rel) || { error: `${ad.app} did not report on this copy` }) };
      } catch (e) {
        for (const m of members) out[m.id] = { app: ad.app, error: e.message };
      }
    }
    return out;
  }

  // --- duplicate prevention --------------------------------------------------------------
  // After a job saved a file: is it already somewhere? Exact bytes first, then
  // (pictures) a perceptual match. Never blocks the job; the finding lands on
  // the job and in the prevention log.
  async checkSaved(job) {
    const cfg = this.cfg();
    if (!cfg.prevention.enabled) return null;
    const findings = [];
    for (const abs of job.savedPaths.slice(0, 20)) {
      const hit = await this.checkFile(abs, job, cfg);
      if (hit) findings.push(hit);
    }
    if (findings.length && this.onJobDuplicate) this.onJobDuplicate(job, findings[0], findings);
    return findings;
  }

  rootForAbs(abs) {
    const real = (() => { try { return fs.realpathSync(abs); } catch { return null; } })();
    if (!real) return null;
    // The most specific root wins, as in the scan plan: a file in an app
    // library nested inside a Grabbit folder is the app's, not Grabbit's.
    // `roots` may be the scan plan itself (a function), so the folder a
    // file is recorded under here is the one the scan records it under.
    const roots = typeof this.roots === 'function' ? this.roots() : this.roots || [];
    let best = null;
    for (const r of roots) {
      if (!r.path) continue;
      let rr;
      try { rr = fs.realpathSync(r.path); } catch { continue; }
      if (real.startsWith(rr + path.sep) && (!best || rr.length > best.rr.length)) best = { root: r, rr };
    }
    return best ? { root: best.root, rel: path.relative(best.rr, real), real } : null;
  }

  // The other copies of a prevention match, as members (owner, derivative,
  // web-optimised, audience, deleted, link), never the new file itself.
  // filesOfShas orders by mtime/id only; which copy may anchor the action
  // is decided by the ranks below, never by scan order.
  preventionOthers(sha, where, st) {
    return this.filesOfShas([sha]).map((row) => this.member(row))
      .filter((m) => !(where && m.root === where.root.path && m.rel === where.rel)
        && !(m.dev === st.dev && m.ino === st.ino));
  }

  // A copy a skip/link may rest on: a live original in Grabbit's own
  // library, outside any import folder, in the same audience as the new
  // file. A cache/thumbnail/poster copy may vanish when regenerated, an
  // app or import copy is not Grabbit's to rest on, and a web-optimised
  // rendition anchors only a web-optimised download. Audience is as
  // member() reports it: an 18+ root, an adult-classified item, or a
  // mixed-audience copy not verified general is adult, so an 18+ download
  // needs an adult anchor and a general download an anchor outside the
  // 18+ side; neither direction crosses.
  isSafePreventionAnchor(m, where) {
    if (!where || where.root.owner !== 'grabbit') return false;
    if (m.owner !== 'grabbit' || this.isImportMember(m) || m.deleted || m.derivative) return false;
    if (m.webOptimized && !classify(where.root, where.rel).webOptimized) return false;
    const newAdult = Boolean(where.root.adult || where.root.mixedAudience);
    return newAdult === (m.audience === 'adult');
  }

  // Safe anchors, best first, deterministically: the linked/original copy,
  // then oldest, shortest rel, name, rel, id. (Scan order / id alone would
  // flip between machines; id only breaks a full tie.)
  preventionSafeAnchors(members, where) {
    return members.filter((m) => this.isSafePreventionAnchor(m, where)).sort((a, b) =>
      (Number(!(a.original || a.referenced)) - Number(!(b.original || b.referenced)))
      || (a.mtime_ms - b.mtime_ms)
      || (a.rel.length - b.rel.length)
      || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)
      || (a.id - b.id));
  }

  // The copy a review/keep finding points at: a live original outside an
  // import folder before a generated, import or deleted copy, Grabbit's
  // own before an app's, then the same deterministic tie-breaks as above.
  preventionDisplayAnchor(members) {
    return [...members].sort((a, b) =>
      (Number(a.deleted) - Number(b.deleted))
      || (Number(a.derivative) - Number(b.derivative))
      || (Number(a.webOptimized) - Number(b.webOptimized))
      || (Number(this.isImportMember(a)) - Number(this.isImportMember(b)))
      || (Number(a.owner !== 'grabbit') - Number(b.owner !== 'grabbit'))
      || (Number(!(a.original || a.referenced)) - Number(!(b.original || b.referenced)))
      || (a.mtime_ms - b.mtime_ms)
      || (a.rel.length - b.rel.length)
      || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)
      || (a.id - b.id))[0] || null;
  }

  // Why a skip/link became a review for want of a safe anchor.
  preventionNoAnchorDetail(members, where) {
    if (!members.length) return 'Kept: the existing copy is gone; sent to review';
    const otherwise = members.filter((m) => m.owner === 'grabbit' && !this.isImportMember(m) && !m.deleted && !m.derivative
      && !(m.webOptimized && !classify(where.root, where.rel).webOptimized));
    if (otherwise.length) {
      return where.root.adult || where.root.mixedAudience
        ? 'Kept: the existing original copy is outside the 18+ side, so it cannot anchor an 18+ download; sent to review'
        : 'Kept: the existing original copy is 18+, so it cannot anchor a general download; sent to review';
    }
    return 'Kept: no safe original copy to anchor on (the existing copies are generated, app, import or deleted copies); sent to review';
  }

  async checkFile(abs, job, cfg) {
    const where = this.rootForAbs(abs);
    let st;
    try { st = fs.lstatSync(abs); } catch { return null; }
    if (!st.isFile()) return null;
    const sha = await sha256File(abs);
    const others = this.preventionOthers(sha, where, st);
    const app = where ? where.root.app || 'Grabbit' : 'Grabbit';
    const kindRule = cfg.prevention.perApp[app] || cfg.prevention;
    if (others.length) {
      // Review/keep points at the best display copy; a skip/link re-points
      // at its safe anchor below. Neither is simply the first scanned copy:
      // that may be cache, an app/import copy, deleted, or the other
      // audience, none of which may anchor (or usefully label) the finding.
      let o = this.preventionDisplayAnchor(others);
      let oInfo = this.rootInfo(o.root);
      let action = kindRule.exact || 'review';
      let detail = null;
      // Exact physical dedup never destroys a new post: in an app folder the
      // copy stays (the app imports it as its own post), and only a copy in
      // Grabbit's own library is skipped or linked.
      if ((action === 'skip' || action === 'link') && !(where && where.root.owner === 'grabbit')) {
        detail = where && where.root.app
          ? 'Kept: the new file is a post of its own in an app'
          : "Kept: the new file is outside Grabbit's own library";
        action = 'review';
      } else if (action === 'skip' || action === 'link') {
        const safe = this.preventionSafeAnchors(others, where);
        if (!safe.length) {
          action = 'review';
          detail = this.preventionNoAnchorDetail(others, where);
        } else {
          o = safe[0];
          oInfo = this.rootInfo(o.root);
        }
      }
      // Linking or skipping changes files, so it takes the lock the owner's
      // actions use; while one of those runs, the new copy simply stays.
      if ((action === 'link' || action === 'skip') && where) {
        const done = await this.whenFree(`prevention ${job.id}`, async () => {
          // Re-select the anchor under the lock: the records (or an app's
          // audience answer) may have changed since the first look, and the
          // copy acted against must still be a safe anchor now. The link
          // and trash paths below then re-hash that copy before acting.
          const fresh = this.preventionOthers(sha, where, st);
          const safe = this.preventionSafeAnchors(fresh, where);
          if (!safe.length) {
            action = 'review';
            detail = this.preventionNoAnchorDetail(fresh, where);
            if (fresh.length) {
              o = this.preventionDisplayAnchor(fresh);
              oInfo = this.rootInfo(o.root);
            }
            return { action, detail };
          }
          o = safe[0];
          oInfo = this.rootInfo(o.root);
          if (action === 'link' && where) {
            try {
              const keepAbs = path.join(o.root, o.rel);
              // The copy linked in must be a plain file inside its own folder:
              // never a symlink, and never reached through one.
              const ks = fs.lstatSync(keepAbs);
              if (!ks.isFile()) throw new Error('the existing copy is not a plain file');
              const realRoot = fs.realpathSync(o.root);
              if (fs.realpathSync(keepAbs) !== path.join(realRoot, path.relative(o.root, keepAbs))) throw new Error('the existing copy is reached through a symlink');
              if (ks.dev !== st.dev) throw new Error('different disks');
              const tmp = `${abs}.dedupe-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
              fs.linkSync(keepAbs, tmp);
              // The stage is the existing copy's inode; it is removed again
              // only while it still is that inode.
              const ss = fs.lstatSync(tmp);
              const drop = () => { try { const n = fs.lstatSync(tmp); if (n.dev === ss.dev && n.ino === ss.ino) fs.unlinkSync(tmp); } catch {} };
              if (ss.dev !== ks.dev || ss.ino !== ks.ino) { drop(); throw new Error('the existing copy changed'); }
              let hashed;
              try { hashed = await sha256File(tmp); } catch (e) { drop(); throw e; }
              if (hashed !== sha) { drop(); throw new Error('the existing copy changed'); }
              // The hash was slow: right before the rename the stage must
              // still be the inode that was hashed (unchanged), and the
              // download still the file that was hashed. A newer file in
              // either place is never renamed or overwritten.
              let stage = null;
              let now = null;
              try { stage = fs.lstatSync(tmp); } catch {}
              try { now = fs.lstatSync(abs); } catch {}
              if (!stage || !stage.isFile() || stage.dev !== ss.dev || stage.ino !== ss.ino || stage.size !== ss.size || stage.mtimeMs !== ss.mtimeMs) {
                drop();
                throw new Error('the existing copy changed while it was checked');
              }
              if (!now || !now.isFile() || now.dev !== st.dev || now.ino !== st.ino || now.size !== st.size || now.mtimeMs !== st.mtimeMs) {
                drop();
                throw new Error('the new file changed while it was checked');
              }
              // The download is taken aside first: a file a writer put at its
              // name after the look above goes back instead of being replaced.
              let swapped = false;
              try {
                swapped = replaceWith(abs, (n) => n.dev === st.dev && n.ino === st.ino && n.size === st.size && n.mtimeMs === st.mtimeMs, tmp);
              } catch (e) { drop(); throw e; }
              if (!swapped) { drop(); throw new Error('the new file changed while it was checked'); }
              detail = `Now stored once with ${oInfo.label}/${o.rel}`;
            } catch (e) {
              action = 'review';
              detail = `Could not link (${e.message}); kept`;
            }
          }
          if (action === 'skip' && where && this.trash) {
            try {
              // The new copy goes to the trash (restorable), the library keeps the
              // existing one. The scan has not seen the new file yet: record it.
              this.store.fileSeen(where.root.path, where.rel, st, this.now());
              const row = this.db.prepare('SELECT * FROM file_hashes WHERE root = ? AND rel = ?').get(where.root.path, where.rel);
              const cls = classify(where.root, where.rel);
              this.store.fileHashed(row.id, {
                sha256: sha,
                ...this.store.fileLink(path.basename(where.rel), {
                  sha256: sha,
                  bytes: st.size,
                  derivative: cls.cls !== 'media',
                  webOptimized: cls.webOptimized,
                  adultRoot: Boolean(where.root.adult),
                }),
              }, this.now());
              const fresh = this.store.dupeFile(row.id);
              await this.trash.remove(fresh.id, { by: 'prevention', plannedKeep: o.id, reason: 'Duplicate prevention: already in the library' });
              detail = `Moved to the trash: identical to ${oInfo.label}/${o.rel}`;
            } catch (e) {
              action = 'review';
              detail = `Kept (${e.message})`;
            }
          }
          return { action, detail };
        }, null);
        if (done) ({ action, detail } = done);
        else { action = 'review'; detail = 'Kept: another duplicate operation was running'; }
      }
      const p = { job_id: job.id, root: where ? where.root.path : null, rel: where ? where.rel : path.basename(abs), sha256: sha, match: 'exact', other_root: o.root, other_rel: o.rel, action, detail };
      this.dx.preventionAdd(p, this.now());
      this.invalidate();
      return { match: 'exact', action, other: `${oInfo.label}/${o.rel}`, detail };
    }
    // Pictures: perceptual match against the analysed library (review only).
    if (where && classify(where.root, where.rel).kind === 'image' && flags().photo && cfg.photo) {
      try {
        const media = require('./dupe-media');
        const img = await media.readImage(abs);
        const h = hashFrame(img.gray, { rotations: true });
        const near = this.findNearPicture(h);
        if (near && cfg.prevention.perceptual !== 'keep') {
          // The same display anchor as an exact match: a live original
          // outside an import folder, not the first scanned copy.
          const files = this.filesOfShas([near.sha256]).map((row) => this.member(row))
            .filter((m) => !(m.root === where.root.path && m.rel === where.rel) && !(m.dev === st.dev && m.ino === st.ino));
          const o = this.preventionDisplayAnchor(files);
          if (o) {
            const oInfo = this.rootInfo(o.root);
            this.dx.preventionAdd({ job_id: job.id, root: where.root.path, rel: where.rel, sha256: sha, match: 'photo', other_root: o.root, other_rel: o.rel, action: 'review', detail: `Perceptual hash within ${near.d} bits` }, this.now());
            if (this.analyzer) this.analyzer.markDirty('photo');
            return { match: 'photo', action: 'review', other: `${oInfo.label}/${o.rel}`, detail: 'Looks like a picture already in the library; sent to review' };
          }
        }
      } catch {
        // A picture that cannot be read is simply not checked.
      }
    }
    return null;
  }

  findNearPicture(h) {
    const now = this.now();
    if (!this.phIndex || now - this.phIndex.at > 10 * 60 * 1000) {
      this.phIndex = { at: now, rows: this.dx.featureRows('image').filter((f) => f.phash).map((f) => ({ sha256: f.sha256, hs: [f.phash, ...(f.phash_rot ? f.phash_rot.split(',') : [])] })) };
    }
    let best = null;
    for (const r of this.phIndex.rows) {
      for (const x of r.hs) {
        const d = hamming(h.phash, x);
        if (d <= 5 && (!best || d < best.d)) best = { sha256: r.sha256, d };
      }
    }
    return best;
  }

  // --- AI model --------------------------------------------------------------------------
  modelStatus() {
    return {
      runtime: Boolean(ai.runtime()),
      flags: flags(),
      models: this.models ? this.models.status() : [],
      thresholds: Object.fromEntries(Object.keys(ai.MODELS).map((k) => [k, ai.thresholdFor(k, this.cfg().sensitivity)])),
    };
  }
}

module.exports = { DupeService, DupeError, TABS, SORTS, AdapterError, TrashError };
