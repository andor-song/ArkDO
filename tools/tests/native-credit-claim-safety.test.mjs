import assert from 'node:assert/strict';
import test from 'node:test';
import { creditFixture, creditJson, creditDeferred, creditSettle } from './helpers/native-credit-network.mjs';
import { readEts } from './helpers/arkui-vm.mjs';

const envelope = { id: '42', creator_username: 'author', type: 'random', total_amount: '20', remaining_amount: '10',
  total_count: 10, remaining_count: 5, greeting: '好运', status: 'active', expires_at: '2099-01-01T00:00:00Z' };
const detail = () => creditJson({ error_msg: '', data: { red_envelope: envelope, claims: [] } });
function fixture(disk) {
  const f = creditFixture({ attemptDisk: disk });
  f.f.context.friendlyFailure = () => '请求未完成';
  for (const path of ['services/credit/LdcCreditSession', 'services/credit/LdcCreditEventBus',
    'services/credit/RedEnvelopeAttemptStore', 'services/credit/RedEnvelopeParser',
    'services/credit/RedEnvelopeService', 'services/credit/RedEnvelopeController']) {
    // These are distinct module-local bindings in ArkTS, but share the fixture's VM context.
    f.f.run(readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '').replace(/\bLOG_TAG\b/g, path.split('/').at(-1) + '_LOG_TAG'));
  }
  const cache = f.f.run('LdcCreditSession'), store = f.f.run('RedEnvelopeAttemptStore');
  store.init({}); cache.setCachedInfo({ username: 'Alice' });
  const client = f.makeClient();
  const flow = new (f.f.run('RedEnvelopeController'))('42', new (f.f.run('RedEnvelopeService'))(client));
  flow.setOwner('Alice', cache.getVersion()); f.control.reply = detail;
  return { ...f, client, flow, store };
}

// A cancellation after SDK dispatch cannot prove the server did not credit the claim.
// Mutating that result to LOCAL_ABORT must fail these real client -> service -> durable controller tests.
for (const stop of ['dispose', 'network-change', 'credential-revoked', 'credential-rotated', 'too-large']) {
  test(`a dispatched native claim ${stop} keeps a restart-safe pending lock and never replays`, async () => {
    const f = fixture(), held = creditDeferred();
    await f.flow.load(); assert.equal(f.flow.canClaim(), true);
    f.control.reply = request => request.method === 'POST' ? held.promise : creditJson({}, 401);
    const pending = f.flow.claim();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.wire.filter(r => r.method === 'POST').length, 1);
    assert.equal(f.store.read('alice', '42').state, 'pending');
    if (stop === 'dispose') { f.flow.invalidateRead(); f.client.dispose(); }
    else if (stop === 'network-change') f.invalidate();
    else if (stop === 'credential-revoked') await f.client.getCreditSession();
    else if (stop === 'credential-rotated') {
      f.control.reply = request => request.method === 'POST' ? held.promise :
        creditJson({}, 200, { 'set-cookie': 'linux_do_credit_session_id=rotated; Path=/; Secure' });
      await f.client.getCreditSession();
    }
    else held.resolve({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: new ArrayBuffer(5 * 1024 * 1024 + 1) });
    await pending;
    assert.equal(f.store.read('alice', '42')?.state, 'pending', 'uncertain POST must not be unlocked as not-sent');
    const reopened = fixture(f.attemptDisk); await reopened.flow.load(); await reopened.flow.claim();
    assert.equal(reopened.flow.status(), 'uncertain');
    assert.equal(reopened.wire.filter(r => r.method === 'POST').length, 0);
    held.resolve(creditJson({ error_msg: '', data: { red_envelope: envelope, amount: '2.50' } }));
    await creditSettle(); assert.equal(f.store.read('alice', '42').state, 'pending');
    f.client.dispose(); reopened.client.dispose();
  });
}

test('cancelling native claim DNS before dispatch may safely release and allow a new manual claim', async () => {
  const f = fixture(), held = creditDeferred(); await f.flow.load();
  f.control.resolve = () => held.promise;
  const pending = f.flow.claim(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.wire.filter(r => r.method === 'POST').length, 0);
  f.invalidate(); await creditSettle();
  // The controller's reconciliation GET is also held; release it with an explicit client shutdown.
  f.client.dispose(); await pending;
  assert.equal(f.store.read('alice', '42'), undefined);
  held.resolve(['192.0.2.42']); await creditSettle();
  const reopened = fixture(f.attemptDisk); await reopened.flow.load(); assert.equal(reopened.flow.canClaim(), true);
  reopened.client.dispose();
});

for (const phase of ['detail', 'claim']) {
  test(`Credit ${phase} with an expired session on a 200 reply requires login, not an unusable retry`, async () => {
    const f = fixture();
    if (phase === 'claim') await f.flow.load();
    f.control.reply = () => creditJson({}, 200, { 'set-cookie': 'linux_do_credit_session_id=; Path=/; Max-Age=0; Secure' });
    if (phase === 'claim') await f.flow.claim(); else await f.flow.load();
    assert.equal(f.flow.phase, 'login'); assert.equal(f.flow.canClaim(), false);
    assert.equal(f.f.run('LdcCreditSession').getVerifiedUsername(), '');
    assert.equal(f.store.read('alice', '42')?.state, phase === 'claim' ? 'pending' : undefined);
    f.client.dispose();
  });
}

for (const knownRejection of [false, true]) {
  test(`claim 401 requests login but clears pending only for the Credit auth rejection (${knownRejection})`, async () => {
    const f = fixture(); await f.flow.load();
    f.control.reply = () => creditJson(knownRejection ? { error_msg: '未登录', data: null } : {}, 401);
    await f.flow.claim();
    assert.equal(f.flow.phase, 'login'); assert.equal(f.flow.canClaim(), false);
    assert.equal(f.store.read('alice', '42')?.state, knownRejection ? undefined : 'pending');
    assert.deepEqual(f.wire.map(r => r.method), ['GET', 'POST']);
    f.client.dispose();
  });
}

for (const read of ['account', 'detail']) {
  test(`Credit ${read} 401 still revokes the session without forwarding the response body`, async () => {
    const f = fixture();
    f.control.reply = () => creditJson({ error_msg: '未登录', data: null }, 401);
    const result = await (read === 'account' ? f.client.getCreditSession() : f.client.requestRedEnvelope('42', false));
    assert.equal(result.notLoggedIn, true);
    assert.equal(result.data, undefined);
    await f.client.getCreditSession();
    assert.equal(f.wire.length, 1);
    f.client.dispose();
  });
}

for (const stop of ['controller disposed', 'same-name new session']) {
  test(`Credit checks ${stop} after DNS even when the underlying client remains open`, async () => {
    const f = fixture(), held = creditDeferred(); await f.flow.load();
    f.control.resolve = () => held.promise;
    const pending = f.flow.claim(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.lookups.length, 2); assert.equal(f.store.read('alice', '42').state, 'pending');
    if (stop === 'controller disposed') f.flow.dispose();
    else {
      const cache = f.f.run('LdcCreditSession'); cache.clearCache(); cache.setCachedInfo({ username: 'Alice' });
    }
    held.resolve(['192.0.2.42']); await pending;
    assert.deepEqual(f.wire.map(r => r.method), ['GET']); assert.equal(f.store.read('alice', '42'), undefined);
    f.client.dispose();
  });
}
