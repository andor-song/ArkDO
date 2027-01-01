import assert from 'node:assert/strict';
import test from 'node:test';
import { TextEncoder, TextDecoder } from 'node:util';
import { uiFixture } from './helpers/arkui-vm.mjs';

function fixture() {
  const rows = new Map();
  const bytes = new TextDecoder();
  const key = attrs => bytes.decode(attrs.get('alias'));
  const absent = () => Object.assign(new Error('missing'), { code: 24000002 });
  let version = 0;
  const faults = {};
  const checkStorage = () => {
    if (faults.offline) throw Object.assign(new Error('hidden outage detail'), { code: 24000004 });
  };
  const asset = {
    Tag: { ALIAS: 'alias', SECRET: 'secret', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync', RETURN_TYPE: 'result' },
    ReturnType: { ALL: 1 }, Accessibility: { DEVICE_FIRST_UNLOCKED: 2 }, SyncType: { NEVER: 0 },
    async query(attrs) {
      if (faults.query) throw Object.assign(new Error('hidden backend detail'), { code: 24000004 });
      await faults.beforeQuery?.(key(attrs));
      checkStorage();
      const row = rows.get(key(attrs));
      if (!row) throw absent();
      return [row];
    },
    async add(attrs) {
      const id = key(attrs);
      if (rows.has(id)) throw Error('exists');
      await faults.add?.(id);
      checkStorage();
      assert.equal(attrs.get('access'), 2);
      assert.equal(attrs.get('sync'), 0);
      assert.ok(attrs.get('secret').length > 0 && attrs.get('secret').length <= 1024);
      rows.set(id, new Map(attrs));
    },
    async update(attrs, changes) {
      if (faults.update) throw Error('update failed');
      await faults.beforeUpdate?.(key(attrs), changes);
      checkStorage();
      const row = rows.get(key(attrs));
      if (!row) throw absent();
      row.set('secret', changes.get('secret'));
    },
    async remove(attrs) {
      await faults.beforeRemove?.(key(attrs));
      checkStorage();
      if (!rows.delete(key(attrs))) throw absent();
    }
  };
  const f = uiFixture({ Uint8Array, asset, util: { TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } },
    TextDecoder: { create: () => ({ decodeToString: input => bytes.decode(input) }) },
    generateRandomUUID: () => `b6faa4fe-f09a-44ee-bd3e-${String(++version).padStart(12, '0')}` } });
  f.load('services/session/NativeCredentialVault');
  return { Vault: f.run('NativeCredentialVault'), rows, faults };
}

function pauseAsset(matches) {
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  return {
    entered: entered.promise,
    resume: released.resolve,
    async run(id) {
      if (!matches(id)) return;
      entered.resolve();
      await released.promise;
    }
  };
}

test('native credentials preserve UTF-8 across chunks and never cross origin or owner', async () => {
  const { Vault, rows } = fixture();
  const main = new Vault('forum', '104'), credit = new Vault('credit', '104'), other = new Vault('forum', '105');
  const long = 'abc' + '通行🧪'.repeat(220);
  await main.save(long);
  await credit.save('credit-value');
  assert.equal(await main.load(), long);
  assert.equal(await credit.load(), 'credit-value');
  assert.equal(await other.load(), undefined);
  assert.ok(rows.size >= 6);
  assert.throws(() => new Vault('forum', '104/.1'));
  assert.throws(() => new Vault('other', '104'));
});

test('a failed block or manifest update leaves the old credential committed', async () => {
  const { Vault, rows, faults } = fixture();
  const v = new Vault('forum', '104');
  await v.save('old');
  const original = [...rows.keys()];
  faults.add = async id => { if (id.endsWith('.1')) throw Error('storage full'); };
  await assert.rejects(v.save('new'.repeat(512)));
  assert.equal(await v.load(), 'old');
  assert.deepEqual([...rows.keys()], original);
  delete faults.add;
  faults.update = true;
  await assert.rejects(v.save('next'));
  assert.equal(await v.load(), 'old');
  assert.deepEqual([...rows.keys()], original);
  faults.update = false;
  await v.save('next');
  assert.equal(await v.load(), 'next');
  assert.equal(rows.size, 2);
});

test('a missing credential chunk fails closed, and logout removes the damaged record', async () => {
  const { Vault, rows } = fixture();
  const v = new Vault('forum', '104');
  await v.save('x'.repeat(3000));
  rows.delete([...rows.keys()].find(key => key.endsWith('.1')));
  await assert.rejects(v.load());
  await v.clear();
  assert.equal(await v.load(), undefined);
  assert.equal(rows.size, 0);
});

test('concurrent saves and logout serialize even across vault instances', async () => {
  const { Vault, rows, faults } = fixture();
  const a = new Vault('forum', '104'), b = new Vault('forum', '104');
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  faults.add = async id => { if (id.endsWith('.0')) await hold; };
  const saving = a.save('queued');
  const clearing = b.clear();
  resume();
  await Promise.all([saving, clearing]);
  assert.equal(await a.load(), undefined);
  assert.equal(rows.size, 0);
  assert.equal((await b.clear()), undefined);
});

test('locked or unavailable storage is not mistaken for a missing credential', async () => {
  const { Vault, rows, faults } = fixture();
  const v = new Vault('forum', '104');
  await v.save('present');
  faults.query = true;
  await assert.rejects(v.load(), /^Error: 安全存储暂不可用$/);
  await assert.rejects(v.clear(), /^Error: 安全存储暂不可用$/);
  await assert.rejects(v.save('replacement'), /^Error: 安全存储暂不可用$/);
  assert.equal(rows.size, 2);
  faults.query = false;
  assert.equal(await v.load(), 'present');
});

test('empty or oversized values do not alter an existing credential', async () => {
  const { Vault, rows } = fixture();
  const v = new Vault('forum', '104');
  await v.save('present');
  for (const value of ['', '字'.repeat(32 * 1024)]) {
    await assert.rejects(v.save(value), /^Error: 凭据大小无效$/);
  }
  assert.equal(await v.load(), 'present');
  assert.equal(rows.size, 2);
});

test('a guarded save cancelled in the global queue rejects without changing its committed credential',
  { timeout: 5000 }, async t => {
    const { Vault, rows, faults } = fixture();
    const vault = new Vault('forum', '104'), blocker = new Vault('credit', '105');
    await vault.save('committed');
    const committed = structuredClone(rows);
    const pause = pauseAsset(id => id.startsWith('arkdo.native.1.credit.105.') && id.endsWith('.0'));
    t.after(pause.resume);
    faults.add = pause.run;
    const blocking = blocker.save('independent');
    await pause.entered;
    let current = true;
    const saving = new Vault('forum', '104').save('cancelled', () => current);
    const reading = vault.load();
    current = false;
    pause.resume();
    await assert.rejects(saving, /^Error: 凭据所属会话已变化$/);
    await blocking;
    assert.equal(await reading, 'committed');
    assert.equal(await blocker.load(), 'independent');
    await blocker.clear();
    assert.deepEqual(rows, committed);
  });

test('cancellation during a chunk write discards the candidate and preserves all committed chunks',
  { timeout: 5000 }, async t => {
    const { Vault, rows, faults } = fixture();
    const vault = new Vault('forum', '104');
    await vault.save('committed通行🧪'.repeat(220));
    const committed = structuredClone(rows);
    const pause = pauseAsset(id => id.endsWith('.1'));
    t.after(pause.resume);
    faults.add = pause.run;
    let current = true;
    const saving = vault.save('cancelled'.repeat(512), () => current);
    await pause.entered;
    const reading = new Vault('forum', '104').load();
    current = false;
    pause.resume();
    await assert.rejects(saving, /^Error: 未能保存凭据$/);
    assert.equal(await reading, 'committed通行🧪'.repeat(220));
    assert.deepEqual(rows, committed);
  });

for (const operation of ['add', 'update']) {
  test(`cancellation during asynchronous manifest ${operation} rolls back before a queued load`,
    { timeout: 5000 }, async t => {
      const { Vault, rows, faults } = fixture();
      const vault = new Vault('forum', '104');
      const previous = operation === 'update' ? 'committed通行🧪'.repeat(220) : undefined;
      if (previous !== undefined) await vault.save(previous);
      const committed = structuredClone(rows);
      const pause = pauseAsset(id => id === 'arkdo.native.1.forum.104');
      t.after(pause.resume);
      faults[operation === 'add' ? 'add' : 'beforeUpdate'] = pause.run;
      let current = true;
      const saving = vault.save('cancelled'.repeat(512), () => current);
      await pause.entered;
      const reading = new Vault('forum', '104').load();
      current = false;
      pause.resume();
      await assert.rejects(saving, /^Error: 未能保存凭据$/);
      assert.equal(await reading, previous);
      assert.deepEqual(rows, committed);
      await new Vault('forum', '104').save('new-login', () => true);
      assert.equal(await vault.load(), 'new-login');
      assert.equal(rows.size, 2);
    });
}

test('a stale clear queued before a new login is a no-op and cannot reorder the new save',
  { timeout: 5000 }, async t => {
    const { Vault, rows, faults } = fixture();
    const old = new Vault('forum', '104'), blocker = new Vault('connect', '105');
    await old.save('committed');
    const pause = pauseAsset(id => id.startsWith('arkdo.native.1.connect.105.') && id.endsWith('.0'));
    t.after(pause.resume);
    faults.add = pause.run;
    const blocking = blocker.save('independent');
    await pause.entered;
    let generation = 0;
    const clearing = old.clear(() => generation === 0);
    const beforeLogin = new Vault('forum', '104').load();
    generation++;
    const login = new Vault('forum', '104').save('new-login', () => generation === 1);
    pause.resume();
    assert.equal(await clearing, undefined);
    assert.equal(await beforeLogin, 'committed');
    await Promise.all([blocking, login]);
    assert.equal(await old.load(), 'new-login');
    assert.equal(await blocker.load(), 'independent');
    assert.equal(rows.size, 4);
  });

test('a guarded clear cancelled during manifest lookup leaves the old secret for the next login',
  { timeout: 5000 }, async t => {
    const { Vault, rows, faults } = fixture();
    const vault = new Vault('forum', '104');
    await vault.save('committed');
    const committed = structuredClone(rows);
    const pause = pauseAsset(id => id === 'arkdo.native.1.forum.104');
    t.after(pause.resume);
    faults.beforeQuery = pause.run;
    let current = true;
    const clearing = vault.clear(() => current);
    await pause.entered;
    current = false;
    const reading = new Vault('forum', '104').load();
    pause.resume();
    assert.equal(await clearing, undefined);
    assert.equal(await reading, 'committed');
    assert.deepEqual(rows, committed);
    await new Vault('forum', '104').save('new-login', () => true);
    assert.equal(await vault.load(), 'new-login');
  });

test('a stale clear queued after a new login cannot remove the newly committed secret',
  { timeout: 5000 }, async t => {
    const { Vault, rows, faults } = fixture();
    const vault = new Vault('forum', '104');
    await vault.save('committed');
    const pause = pauseAsset(id => id === 'arkdo.native.1.forum.104');
    t.after(pause.resume);
    faults.beforeUpdate = pause.run;
    const login = new Vault('forum', '104').save('new-login', () => true);
    await pause.entered;
    const clearing = vault.clear(() => false);
    const reading = new Vault('forum', '104').load();
    pause.resume();
    await login;
    assert.equal(await clearing, undefined);
    assert.equal(await reading, 'new-login');
    assert.equal(rows.size, 2);
  });

test('unguarded logout followed by a guarded save keeps call order across instances and origins', async () => {
  const { Vault, rows } = fixture();
  const vault = new Vault('forum', '104'), credit = new Vault('credit', '104');
  const other = new Vault('forum', '105');
  await vault.save('committed');
  await credit.save('credit-secret');
  await other.save('other-account');
  const clearing = vault.clear();
  const afterLogout = new Vault('forum', '104').load();
  const login = new Vault('forum', '104').save('new-login', () => true);
  assert.equal(await clearing, undefined);
  assert.equal(await afterLogout, undefined);
  await login;
  assert.equal(await vault.load(), 'new-login');
  assert.equal(await credit.load(), 'credit-secret');
  assert.equal(await other.load(), 'other-account');
  assert.equal(rows.size, 6);
  await vault.clear(() => true);
  assert.equal(await vault.load(), undefined);
  assert.equal(await credit.load(), 'credit-secret');
  assert.equal(await other.load(), 'other-account');
  assert.equal(rows.size, 4);
});

for (const previous of [undefined, 'committed通行🧪'.repeat(220)]) {
  for (const outage of [false, true]) {
    for (const resolution of ['login', 'logout']) {
      const kind = previous === undefined ? 'first' : 'replacement';
      const failure = outage ? 'rollback and cleanup outage' : 'rollback failure with cleanup available';
      test(`${kind} save with ${failure} stays quarantined across instances until valid ${resolution}`,
        { timeout: 5000 }, async t => {
          const { Vault, rows, faults } = fixture();
          const alias = 'arkdo.native.1.forum.104';
          const vault = new Vault('forum', '104'), reader = new Vault('forum', '104');
          const credit = new Vault('credit', '104'), other = new Vault('forum', '105');
          await credit.save('credit-secret');
          await other.save('other-account');
          const independent = structuredClone(rows);
          if (previous !== undefined) await vault.save(previous);
          const decoder = new TextDecoder();
          const oldManifest = previous === undefined ? undefined : decoder.decode(rows.get(alias).get('secret'));
          const pause = pauseAsset(id => id === alias);
          t.after(pause.resume);
          const failRollback = () => {
            faults.offline = outage;
            throw Error('hidden rollback detail');
          };
          if (previous === undefined) {
            faults.add = pause.run;
            faults.beforeRemove = async id => { if (id === alias) failRollback(); };
          } else {
            faults.beforeUpdate = async (id, changes) => {
              if (id === alias && decoder.decode(changes.get('secret')) === oldManifest) failRollback();
              await pause.run(id);
            };
          }
          let current = true;
          const saving = vault.save('cancelled'.repeat(512), () => current);
          await pause.entered;
          const queuedRead = outage ? undefined : reader.load();
          current = false;
          pause.resume();
          await assert.rejects(saving, /^Error: 未能保存凭据$/);
          if (!outage) assert.equal(await queuedRead, previous);
          if (outage) {
            await assert.rejects(new Vault('forum', '104').save('offline-login', () => true));
            await assert.rejects(new Vault('forum', '104').clear());
          }
          faults.offline = false;
          await assert.rejects(new Vault('forum', '104').save('stale-login', () => false),
            /^Error: 凭据所属会话已变化$/);
          assert.equal(await new Vault('forum', '104').clear(() => false), undefined);
          assert.equal(await new Vault('forum', '104').load(), previous);

          // A possibly live manifest must retain its chunks until a valid write/remove resolves it.
          const manifest = JSON.parse(decoder.decode(rows.get(alias).get('secret')));
          for (let offset = 0; offset < manifest.size; offset += 1024) {
            assert.ok(rows.has(`${alias}.${manifest.id}.${offset / 1024}`));
          }
          assert.equal(await credit.load(), 'credit-secret');
          assert.equal(await other.load(), 'other-account');
          if (resolution === 'login') {
            // A new login may supersede the candidate even while restoring the old index still fails.
            await new Vault('forum', '104').save('new-login', () => true);
            assert.equal(await reader.load(), 'new-login');
          } else {
            delete faults.beforeRemove;
            await new Vault('forum', '104').clear(() => true);
            assert.equal(await reader.load(), undefined);
          }
          delete faults.beforeRemove;
          delete faults.beforeUpdate;
          await vault.clear();
          assert.deepEqual(rows, independent);
          await new Vault('forum', '104').save('after-resolution', () => true);
          assert.equal(await reader.load(), 'after-resolution');
        });
    }
  }
}
