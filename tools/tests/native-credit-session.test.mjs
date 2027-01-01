import assert from 'node:assert/strict';
import test from 'node:test';
import { creditFixture, creditJson, creditIdentity, creditDeferred, creditSettle } from './helpers/native-credit-network.mjs';

const header = 'linux_do_credit_session_id=credit-A; _t=forum-secret; cf_clearance=forbidden; partner=ignore';

test('Credit visible login verifies exact forum username before persisting only its independent cookie', async () => {
  const f = creditFixture(), session = f.makeSession();
  const result = await session.adoptVisibleLogin('104', 'alice', header);
  assert.equal(result.state, 'ready'); assert.equal(result.info.username, 'Alice');
  assert.equal(result.info.availableBalance, '12345678901234567890.01');
  assert.deepEqual(JSON.parse(await f.vault('104').load()), { sessionId: 'credit-A' });
  assert.equal(await new (f.f.run('NativeCredentialVault'))('forum', '104').load(), undefined);
  assert.equal(f.wire.length, 1);
  assert.equal(f.wire[0].headers.Cookie, 'linux_do_credit_session_id=credit-A');
  session.dispose();
});

test('Credit malformed or ambiguous visible cookies never dispatch or replace committed credentials', async () => {
  const f = creditFixture(), session = f.makeSession();
  await f.vault('104').save('{"sessionId":"saved"}');
  for (const input of [undefined, '_t=only-forum', 'linux_do_credit_session_id=',
    'linux_do_credit_session_id=a; linux_do_credit_session_id=b', 'linux_do_credit_session_id=a\r\nX-Evil: yes',
    'linux_do_credit_session_id="quoted"']) {
    assert.equal((await session.adoptVisibleLogin('104', 'alice', input)).state, 'unavailable');
  }
  assert.equal(f.wire.length, 0); assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'saved');
  session.dispose();
});

test('Credit mismatched account is never granted or persisted and does not touch another partition', async () => {
  const f = creditFixture(), session = f.makeSession();
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  await f.vault('105').save('{"sessionId":"other"}');
  assert.equal((await session.adoptVisibleLogin('104', 'alice', header)).state, 'identity-mismatch');
  assert.equal(await f.vault('104').load(), undefined);
  assert.equal(JSON.parse(await f.vault('105').load()).sessionId, 'other');
  assert.ok(f.closed.every(Boolean)); session.dispose();
});

test('Credit restore always verifies identity and preserves stored credentials on challenge or temporary failure', async () => {
  const f = creditFixture(), session = f.makeSession();
  await f.vault('104').save('{"sessionId":"saved"}');
  const result = await session.restore('104', 'alice');
  assert.equal(result.state, 'ready'); assert.equal(f.wire[0].headers.Cookie, 'linux_do_credit_session_id=saved');
  f.control.reply = () => ({ statusCode: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
    body: new TextEncoder().encode('<html>Just a moment...</html>').buffer });
  assert.equal((await session.restore('104', 'alice')).state, 'challenge');
  assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'saved');
  f.control.reply = () => creditJson({}, 503);
  assert.equal((await session.restore('104', 'alice')).state, 'unavailable');
  assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'saved'); session.dispose();
});

for (const mode of ['expired', 'mismatch']) test(`Credit restore ${mode} clears only the verified forum account partition`, async () => {
  const f = creditFixture(), session = f.makeSession();
  await f.vault('104').save('{"sessionId":"saved"}'); await f.vault('105').save('{"sessionId":"other"}');
  f.control.reply = () => mode === 'expired' ? creditJson({}, 401) : creditJson(creditIdentity('Bob'));
  assert.equal((await session.restore('104', 'alice')).state, mode === 'expired' ? 'expired' : 'identity-mismatch');
  assert.equal(await f.vault('104').load(), undefined);
  assert.equal(JSON.parse(await f.vault('105').load()).sessionId, 'other'); session.dispose();
});

test('Credit late login cannot publish or persist after cancellation and a newer account wins', async () => {
  const f = creditFixture(), session = f.makeSession(), held = creditDeferred();
  f.control.reply = () => held.promise;
  const stale = session.adoptVisibleLogin('104', 'alice', header); await creditSettle();
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  const current = await session.adoptVisibleLogin('105', 'bob', 'linux_do_credit_session_id=credit-B');
  assert.equal(current.state, 'ready');
  assert.equal((await stale).state, 'cancelled');
  held.resolve(creditJson(creditIdentity('Alice'))); await creditSettle();
  assert.equal(await f.vault('104').load(), undefined);
  assert.equal(JSON.parse(await f.vault('105').load()).sessionId, 'credit-B'); session.dispose();
});

test('Credit accepted cookie rotation persists in its own vault and logout revokes the owned client', async () => {
  const f = creditFixture(), session = f.makeSession();
  const result = await session.adoptVisibleLogin('104', 'alice', header);
  f.control.reply = () => creditJson(creditIdentity(), 200,
    { 'set-cookie': 'linux_do_credit_session_id=rotated; Path=/; Secure' });
  assert.equal((await result.client.getCreditSession()).success, true);
  await creditSettle(); assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'rotated');
  await session.logout('104'); assert.equal(await f.vault('104').load(), undefined);
  const count = f.wire.length;
  assert.equal((await result.client.getCreditSession()).success, false); assert.equal(f.wire.length, count);
});
