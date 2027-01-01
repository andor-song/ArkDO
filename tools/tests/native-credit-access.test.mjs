import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { creditFixture, creditJson, creditIdentity, creditDeferred, creditSettle } from './helpers/native-credit-network.mjs';

function fixture() {
  const f = creditFixture();
  for (const path of ['services/session/NativeAccountContext', 'services/credit/LdcCreditSession',
    'services/credit/NativeCreditAccess']) {
    if (existsSync(new URL('../../entry/src/main/ets/' + path + '.ets', import.meta.url))) {
      f.f.load(path);
    }
  }
  const Context = f.f.run('typeof NativeAccountContext === "undefined" ? undefined : NativeAccountContext');
  const Access = f.f.run('typeof NativeCreditAccess === "undefined" ? undefined : NativeCreditAccess');
  assert.equal(typeof Context, 'function', 'verified native account context is required, not cached UI identity');
  assert.equal(typeof Access, 'function', 'Credit pages require page-owned native access without a Web host');
  const cache = f.f.run('LdcCreditSession');
  let readable = true;
  const events = [];
  const access = new Access(() => f.control.dns, () => readable, () => events.push(access.isReady()),
    callback => { f.invalidations.add(callback); return () => f.invalidations.delete(callback); });
  return { ...f, Context, cache, access, events, setReadable(value) { readable = value; } };
}

test('account grants reject unsafe identity, isolate listeners, and fence stale releases including same-account ABA', () => {
  const f = fixture(); let changes = 0, alive = true;
  f.Context.subscribe(() => { throw new Error('isolated subscriber'); });
  f.Context.subscribe(() => changes++);
  for (const id of [0, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    f.Context.publish(id, 'Alice', () => true); assert.equal(f.Context.get(), undefined);
  }
  f.Context.publish(104, 'bad username', () => true); assert.equal(f.Context.get(), undefined);
  const oldRelease = f.Context.publish(104, 'Alice', () => alive), old = f.Context.get();
  assert.equal(old.accountId, '104'); assert.equal(old.username, 'Alice');
  assert.deepEqual(Object.keys(old).sort(), ['accountId', 'owns', 'username']);
  const release = f.Context.publish(104, 'Alice', () => alive), current = f.Context.get();
  assert.equal(old.owns(), false); oldRelease(); assert.equal(f.Context.get(), current);
  alive = false; assert.equal(current.owns(), false); assert.equal(f.Context.get(), undefined);
  release(); assert.ok(changes >= 3); f.access.dispose();
});

test('no verified forum grant means no vault restore, native Credit I/O, or implicit login', async () => {
  const f = fixture();
  await f.vault('104').save('{"sessionId":"saved"}');
  assert.equal((await f.access.restore()).state, 'unavailable');
  assert.equal((await f.access.getCreditSession()).success, false);
  assert.equal((await f.access.requestRedEnvelope('42', true)).success, false);
  assert.equal(f.wire.length, 0); assert.equal(f.lookups.length, 0); f.access.dispose();
});

test('native access restores independent account partition and forwards service contracts only after verification', async () => {
  const f = fixture(); f.Context.publish(104, 'Alice', () => true);
  await f.vault('104').save('{"sessionId":"saved"}');
  assert.equal((await f.access.restore()).state, 'ready'); assert.equal(f.access.isReady(), true);
  const result = await new (f.f.run('LdcCreditService'))(f.access).getUserInfo();
  assert.equal(result.data.username, 'Alice');
  assert.equal(f.wire.length, 2); assert.ok(f.wire.every(row => row.headers.Cookie === 'linux_do_credit_session_id=saved'));
  f.access.dispose(); assert.ok(f.closed.every(Boolean));
});

test('visible native Credit adoption cannot grant an unrelated forum account', async () => {
  const f = fixture(); f.Context.publish(104, 'Alice', () => true);
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  assert.equal((await f.access.adoptVisibleLogin('linux_do_credit_session_id=other')).state, 'identity-mismatch');
  assert.equal(f.access.isReady(), false); assert.equal(await f.vault('104').load(), undefined);
  const before = f.wire.length; await f.access.requestCreditHistory('sent', 1); assert.equal(f.wire.length, before);
  f.access.dispose();
});

test('account replacement releases held native I/O immediately and clears cross-numeric-account balance cache', async () => {
  const f = fixture(); f.Context.publish(104, 'Alice', () => true);
  await f.access.adoptVisibleLogin('linux_do_credit_session_id=a');
  f.cache.setCachedInfo((await new (f.f.run('LdcCreditService'))(f.access).getUserInfo()).data);
  const held = creditDeferred(); f.control.reply = () => held.promise;
  const pending = f.access.getCreditSession(); await creditSettle();
  f.Context.publish(105, 'Bob', () => true);
  assert.equal((await pending).success, false); assert.equal(f.access.isReady(), false);
  assert.equal(f.cache.getCachedInfo(), undefined); assert.ok(f.closed.every(Boolean));
  held.resolve(creditJson(creditIdentity())); await creditSettle();
  assert.equal(f.cache.getCachedInfo(), undefined); f.access.dispose();
});

test('hidden/background access cancels pending adoption without persisting or granting late credentials', async () => {
  const f = fixture(); f.Context.publish(104, 'Alice', () => true);
  const held = creditDeferred(); f.control.reply = () => held.promise;
  const pending = f.access.adoptVisibleLogin('linux_do_credit_session_id=a'); await creditSettle();
  f.setReadable(false); f.access.pause();
  assert.equal((await pending).state, 'cancelled');
  held.resolve(creditJson(creditIdentity())); await creditSettle();
  assert.equal(f.access.isReady(), false); assert.equal(await f.vault('104').load(), undefined);
  assert.ok(f.closed.every(Boolean)); f.access.dispose();
});

test('daily/history requests never auto-restore or dispatch after page pause; explicit restore can resume reads', async () => {
  const f = fixture(); f.Context.publish(104, 'Alice', () => true);
  await f.access.adoptVisibleLogin('linux_do_credit_session_id=a'); f.access.pause();
  const count = f.wire.length;
  await f.access.getJsonWithHeaders('/api/v1/dashboard/stats/daily?days=7', [], 'https://credit.linux.do/home');
  await f.access.requestCreditHistory('received', 1);
  assert.equal(f.wire.length, count);
  assert.equal((await f.access.restore()).state, 'ready'); assert.equal(f.wire.length, count + 1); f.access.dispose();
});

test('identity drift after grant revokes access rather than exposing another account or reusing authority', async () => {
  const f = fixture(); f.Context.publish(104, 'Alice', () => true);
  await f.access.adoptVisibleLogin('linux_do_credit_session_id=a');
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  const result = await new (f.f.run('LdcCreditService'))(f.access).getUserInfo();
  assert.equal(result.success, false); assert.equal(result.data, undefined); assert.equal(f.access.isReady(), false);
  const count = f.wire.length; await f.access.requestRedEnvelope('42', true); assert.equal(f.wire.length, count);
  f.access.dispose();
});

test('account identity loss cancels a held initial restore, and cancellation cannot clear a newer native grant', async () => {
  const f = fixture(); const release = f.Context.publish(104, 'Alice', () => true);
  await f.vault('104').save('{"sessionId":"a"}');
  const held = creditDeferred(); f.control.reply = () => held.promise;
  const stale = f.access.restore(); await creditSettle(); release();
  assert.equal((await stale).state, 'cancelled');
  f.Context.publish(105, 'Bob', () => true); f.control.reply = () => creditJson(creditIdentity('Bob'));
  assert.equal((await f.access.adoptVisibleLogin('linux_do_credit_session_id=b')).state, 'ready');
  held.resolve(creditJson(creditIdentity())); await creditSettle();
  assert.equal(f.access.isReady(), true); assert.equal(JSON.parse(await f.vault('105').load()).sessionId, 'b');
  f.access.dispose();
});
