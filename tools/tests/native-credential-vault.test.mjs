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
  const asset = {
    Tag: { ALIAS: 'alias', SECRET: 'secret', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync', RETURN_TYPE: 'result' },
    ReturnType: { ALL: 1 }, Accessibility: { DEVICE_FIRST_UNLOCKED: 2 }, SyncType: { NEVER: 0 },
    async query(attrs) {
      if (faults.query) throw Object.assign(new Error('hidden backend detail'), { code: 24000004 });
      const row = rows.get(key(attrs));
      if (!row) throw absent();
      return [row];
    },
    async add(attrs) {
      const id = key(attrs);
      if (rows.has(id)) throw Error('exists');
      await faults.add?.(id);
      assert.equal(attrs.get('access'), 2);
      assert.equal(attrs.get('sync'), 0);
      assert.ok(attrs.get('secret').length > 0 && attrs.get('secret').length <= 1024);
      rows.set(id, attrs);
    },
    async update(attrs, changes) {
      if (faults.update) throw Error('update failed');
      const row = rows.get(key(attrs));
      if (!row) throw absent();
      row.set('secret', changes.get('secret'));
    },
    async remove(attrs) {
      if (!rows.delete(key(attrs))) throw absent();
    }
  };
  const f = uiFixture({ Uint8Array, asset, util: { TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } },
    TextDecoder: { create: () => ({ decodeToString: input => bytes.decode(input) }) },
    generateRandomUUID: () => `b6faa4fe-f09a-44ee-bd3e-${String(++version).padStart(12, '0')}` } });
  f.load('services/session/NativeCredentialVault');
  return { Vault: f.run('NativeCredentialVault'), rows, faults };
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
