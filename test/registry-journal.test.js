'use strict';
// The downloaded registry journals each mark (one fsynced line) and compacts
// the whole downloaded.json only when writes coalesce or at a flush point,
// instead of rewriting the unbounded registry on every mark. These tests pin
// the observable contract: replay at boot, the journal holding a mark before
// compaction, and a clean SIGTERM compacting both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./helpers/guard-server');

const journalOf = (s) => fs.readFileSync(path.join(s.dataDir, 'downloaded.journal.jsonl'), 'utf8');

test('journaled marks replay at boot over the registry, torn lines are skipped, a manual mark compacts', async (t) => {
  const s = await boot(t, {
    seed: (d) => {
      fs.writeFileSync(path.join(d, 'downloaded.json'), JSON.stringify({
        'example.com/old/1': { filename: 'Jane Doe_-_Old.mp4', at: 1, channel: null },
        'example.com/gone/1': { filename: 'Jane Doe_-_Gone.mp4', at: 1, channel: null },
      }));
      fs.writeFileSync(path.join(d, 'downloaded.journal.jsonl'), [
        JSON.stringify({ set: { 'id:youtube:new1': { filename: 'Jane Doe_-_New.mp4', at: 2, channel: null } } }),
        JSON.stringify({ del: ['example.com/gone/1'] }),
        '{"set":{"torn":', // a power cut mid-append
        '',
      ].join('\n'));
    },
  });
  // A manual mark is a flush point: after it, the file holds the replayed
  // state plus the mark, and the journal is empty.
  const mark = await s.call('/api/downloaded/mark?url=https://example.com/manual/1', { method: 'POST' });
  assert.deepEqual(mark.body, { ok: true });
  const reg = s.readJson('downloaded.json');
  assert.equal(reg['example.com/old/1'].filename, 'Jane Doe_-_Old.mp4');
  assert.equal(reg['id:youtube:new1'].filename, 'Jane Doe_-_New.mp4');
  assert.equal(reg['example.com/gone/1'], undefined);
  assert.equal(reg['example.com/manual/1'].filename, null);
  assert.equal(journalOf(s), '');
  assert.match(s.logs(), /skipped 1 torn line/);
});

test('a synchronous download journals its mark at once and SIGTERM compacts the registry', async (t) => {
  const s = await boot(t, {
    media: true,
    seed: (d) => fs.writeFileSync(path.join(d, 'downloaded.json'), '{}'),
  });
  const url = s.fakeUrl('video', 'youtube', 'Jane Doe', 'journal1', '?w=1080&h=1920&dur=20');
  const r = await s.call(`/api/download?${new URLSearchParams({ url, dest: 'server', device: '0' })}`, { headers: s.internal });
  assert.equal(r.status, 200, r.text + s.logs());
  assert.equal(r.body.saved, true);
  // The mark is durable in the journal before any compaction rewrites the
  // whole registry (compaction is seconds away; this read is immediate).
  assert.match(journalOf(s), /id:youtube:journal1/);
  assert.equal(s.readJson('downloaded.json')['id:youtube:journal1'], undefined);
  // A clean stop flushes: the registry file holds the mark, journal empty.
  const exited = new Promise((resolve) => s.proc.once('close', resolve));
  s.proc.kill('SIGTERM');
  assert.equal(await exited, 0);
  const reg = s.readJson('downloaded.json');
  assert.equal(reg['id:youtube:journal1'].filename, r.body.filename);
  assert.equal(journalOf(s), '');
});
