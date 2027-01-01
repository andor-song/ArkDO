// Preferences mutates a shared in-memory cache first. Any later flush may
// persist the entire cache, even if a different user initiated that flush.
import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const owner = { baseUrl: 'https://linux.do', userId: 7, draftKey: 'new_topic_recovery_slot' };
const other = { ...owner, userId: 8 };
const input = { draftKey: 'new_topic_100', sequence: 4, title: 'Original', reply: 'Unsent',
  categoryId: 2, tags: [], composerTimeMs: 900, typingTimeMs: 200 };
const key = 'draft:["https://linux.do",7,"new_topic_recovery_slot"]';
const original = JSON.stringify({ version: 1, owner, input, extension: { unknown: true } }, null, 1);
const otherSite = 'draft:["https://other.test",7,"new_topic_recovery_slot"]';

function launch(disk) {
  const cache = new Map(disk);
  const io = { failedFlushes: 0, rejectRestoration: false, flushes: 0 };
  const store = {
    getSync: (k, fallback) => cache.has(k) ? cache.get(k) : fallback,
    hasSync: k => cache.has(k),
    putSync(k, value) {
      if (io.rejectRestoration && k === key && value === original) throw new Error('cache unavailable');
      cache.set(k, value);
    },
    deleteSync: k => cache.delete(k),
    flushSync() {
      io.flushes++;
      if (io.failedFlushes > 0) { io.failedFlushes--; throw new Error('storage full'); }
      disk.clear();
      for (const [k, value] of cache) disk.set(k, value);
    }
  };
  const f = uiFixture({ preferences: { getPreferencesSync(_context, { name }) {
    assert.equal(name, 'draft_recovery_v1');
    return store;
  } } });
  f.load('services/draft/DraftRecoveryStore');
  const drafts = f.run('DraftRecoveryStore');
  drafts.init({});
  return { drafts, io, cache };
}

for (const action of ['create', 'replace', 'clear']) {
  test(`failed ${action} cannot change a recovery after a different account flushes or the app restarts`, () => {
    const disk = new Map([[otherSite, 'legacy bytes']]);
    if (action !== 'create') disk.set(key, original);
    const { drafts, io, cache } = launch(disk);
    io.failedFlushes = 1;
    const result = action === 'clear' ? drafts.clear(owner, input) : drafts.save(owner, { ...input, reply: 'rejected' });
    assert.equal(result, false);
    assert.equal(io.flushes, 1);
    assert.deepEqual(cache, disk, 'failed mutation leaked into shared preferences cache');
    assert.equal(drafts.save(other, { ...input, reply: 'other account' }), true);
    assert.equal(disk.get(key), action === 'create' ? undefined : original);
    assert.equal(disk.get(otherSite), 'legacy bytes');
    const restarted = launch(disk).drafts;
    assert.equal(restarted.read(owner)?.reply, action === 'create' ? undefined : 'Unsent');
    assert.equal(restarted.read(other)?.reply, 'other account');
    assert.equal(restarted.save(owner, { ...input, reply: 'retried' }), true);
    assert.equal(launch(disk).drafts.read(owner).reply, 'retried');
  });
}

test('failure to restore the shared cache blocks dirty reads and unrelated flushes until restoration succeeds', () => {
  const disk = new Map([[key, original]]);
  const { io, drafts } = launch(disk);
  io.rejectRestoration = true;
  io.failedFlushes = 1;
  assert.equal(drafts.clear(owner, input), false);
  drafts.init({}); // reopening an editor does not mean the SDK cache was reloaded
  assert.equal(drafts.readStatus(owner).status, 'unavailable');
  assert.equal(drafts.save(other, input), false);
  assert.equal(io.flushes, 1);
  assert.equal(disk.get(key), original);
  io.rejectRestoration = false;
  assert.equal(drafts.read(owner).reply, 'Unsent');
  assert.equal(drafts.save(other, input), true);
  assert.equal(disk.get(key), original);
});

test('a malformed topic draft cannot poison its own recovery slot or overwrite valid data', () => {
  const disk = new Map(), topic = { ...owner, draftKey: 'topic_42' };
  const { drafts } = launch(disk);
  const good = { ...input, draftKey: 'topic_42' };
  const meta = { originalText: '', postId: 0, replyToPostNumber: 3 };
  assert.equal(drafts.save(topic, good, meta), true);
  const saved = [...disk];
  for (const [bad, detail] of [[input, meta], [good, undefined], [good, { ...meta, replyToPostNumber: -1 }]]) {
    assert.equal(drafts.save(topic, bad, detail), false);
    assert.deepEqual([...disk], saved);
    assert.equal(drafts.readStatus(topic).status, 'ready');
  }
});
