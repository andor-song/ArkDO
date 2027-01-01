import assert from 'node:assert/strict';
import test from 'node:test';
import { creditFixture, creditJson, creditDeferred, creditSettle } from './helpers/native-credit-network.mjs';

test('native Credit identity and daily reads use only independent same-origin credentials', async () => {
  const f = creditFixture(), client = f.makeClient();
  assert.equal((await client.getCreditSession()).success, true);
  f.control.reply = () => creditJson({ error_msg: '', data: [] });
  const service = new (f.f.run('LdcCreditService'))(client);
  assert.equal((await service.getDailyStats(7)).success, true);
  assert.deepEqual(f.wire.map(request => [request.url, request.method, request.headers.Cookie, request.headers.Referer]), [
    ['https://credit.linux.do/api/v1/oauth/user-info', 'GET', 'linux_do_credit_session_id=credit-A', 'https://credit.linux.do/home'],
    ['https://credit.linux.do/api/v1/dashboard/stats/daily?days=7', 'GET', 'linux_do_credit_session_id=credit-A', 'https://credit.linux.do/home']
  ]);
  for (const request of f.wire) {
    assert.equal(request.headers['X-Requested-With'], 'XMLHttpRequest');
    assert.equal(request.headers['User-Api-Key'], undefined);
    assert.equal(request.headers['X-CSRF-Token'], undefined);
    assert.equal(request.configuration.security.remoteValidation, 'system');
    assert.equal(request.configuration.transfer.autoRedirect, false);
  }
  assert.deepEqual(f.lookups.map(item => item[1]), ['credit.linux.do', 'credit.linux.do']);
  client.dispose();
});

test('Credit envelope detail and explicit claim retain uint64 ID and issue no CSRF preflight or replay', async () => {
  const f = creditFixture(), client = f.makeClient(), id = '18446744073709551615';
  assert.equal((await client.requestRedEnvelope(id, false)).success, true);
  f.control.reply = () => creditJson({ error_msg: 'uncertain' }, 503);
  assert.equal((await client.requestRedEnvelope(id, true)).statusCode, 503);
  assert.deepEqual(f.wire.map(r => [r.method, r.url, r.body]), [
    ['GET', 'https://credit.linux.do/api/v1/redenvelope/18446744073709551615', undefined],
    ['POST', 'https://credit.linux.do/api/v1/redenvelope/claim', '{"id":"18446744073709551615"}']
  ]);
  assert.equal(f.wire[1].headers.Origin, 'https://credit.linux.do');
  assert.equal(f.wire[1].headers.Referer, 'https://credit.linux.do/redenvelope/18446744073709551615');
  client.dispose();
});

test('Credit history builds the three fixed read-only POST contracts once each', async () => {
  const f = creditFixture(), client = f.makeClient();
  for (const tab of ['sent', 'received', 'transactions']) assert.equal((await client.requestCreditHistory(tab, 2)).success, true);
  assert.deepEqual(f.wire.map(r => [r.url, JSON.parse(r.body)]), [
    ['https://credit.linux.do/api/v1/redenvelope/list', { page: 2, page_size: 20, type: 'sent' }],
    ['https://credit.linux.do/api/v1/redenvelope/list', { page: 2, page_size: 20, type: 'received' }],
    ['https://credit.linux.do/api/v1/order/transactions', { page: 2, page_size: 20,
      types: ['red_envelope_send', 'red_envelope_receive', 'red_envelope_refund'] }]
  ]);
  client.dispose();
});

test('Credit narrow API rejects invented paths, caller auth headers, referrers and malformed IDs before dispatch', async () => {
  const f = creditFixture(), client = f.makeClient();
  for (const [path, headers, referrer] of [
    ['https://linux.do/session/current.json', [], 'https://credit.linux.do/home'],
    ['/api/v1/oauth/user-info', [], 'https://credit.linux.do/home'],
    ['/api/v1/dashboard/stats/daily?days=7&evil=1', [], 'https://credit.linux.do/home'],
    ['/api/v1/dashboard/stats/daily?days=7', [{ name: 'Cookie', value: '_t=forum' }], 'https://credit.linux.do/home'],
    ['/api/v1/dashboard/stats/daily?days=7', [], 'https://linux.do/home'],
    ['/api/v1/dashboard/stats/daily?days=7', [], 'https://credit.linux.do@evil.test/home']
  ]) assert.equal((await client.getJsonWithHeaders(path, headers, referrer)).success, false);
  for (const id of ['', '0', '../1', '18446744073709551616']) assert.equal((await client.requestRedEnvelope(id, true)).success, false);
  for (const [tab, page] of [['other', 1], ['sent', 0], ['received', 1.1], ['transactions', Infinity]]) {
    assert.equal((await client.requestCreditHistory(tab, page)).success, false);
  }
  assert.equal(f.wire.length, 0);
  client.dispose();
});

for (const reply of [
  { statusCode: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
    body: new TextEncoder().encode('<html>Just a moment...</html>').buffer },
  creditJson({}, 302, { location: 'https://linux.do/login' }),
  { statusCode: 200, headers: { 'content-type': 'text/html' }, body: new TextEncoder().encode('<html>login</html>').buffer }
]) test(`Credit ${reply.statusCode}/${reply.headers['content-type']} does not follow, retry, or clear credentials`, async () => {
  const f = creditFixture(), client = f.makeClient(); f.control.reply = () => reply;
  const result = await client.getCreditSession();
  assert.equal(result.success, false); assert.equal(f.wire.length, 1); assert.equal(f.changes.length, 0);
  if (reply.statusCode === 403) assert.equal(result.error.requiresChallenge, true);
  client.dispose();
});

test('same-origin Credit cookie rotates but parent-domain, scoped and Cloudflare cookies are ignored', async () => {
  const f = creditFixture(), client = f.makeClient();
  f.control.reply = () => creditJson({}, 200, { 'set-cookie': [
    'linux_do_credit_session_id=rotated; Path=/; Domain=credit.linux.do; Secure',
    '_t=forum-secret; Path=/; Secure', 'cf_clearance=forbidden; Path=/; Secure',
    'linux_do_credit_session_id=parent; Path=/; Domain=linux.do; Secure',
    'linux_do_credit_session_id=scoped; Path=/api; Secure'
  ] });
  assert.equal((await client.getCreditSession()).success, true);
  f.control.reply = () => creditJson({});
  await client.getCreditSession();
  assert.equal(f.wire[1].headers.Cookie, 'linux_do_credit_session_id=rotated');
  assert.deepEqual(JSON.parse(JSON.stringify(f.changes)), [{ sessionId: 'rotated' }]);
  client.dispose();
});

for (const revoked of [creditJson({}, 401), creditJson({}, 200,
  { 'set-cookie': 'linux_do_credit_session_id=; Path=/; Max-Age=0; Secure' })]) {
  test(`Credit credential revocation ${revoked.statusCode} cancels a concurrent held claim without replay`, async () => {
    const f = creditFixture(), client = f.makeClient(), held = creditDeferred();
    f.control.reply = r => r.method === 'POST' ? held.promise : revoked;
    let completed = false;
    const claim = client.requestRedEnvelope('42', true).then(result => { completed = true; return result; });
    await creditSettle(); assert.equal(f.wire.length, 1);
    const result = await client.getCreditSession();
    assert.equal(result.success, false); assert.equal(result.notLoggedIn, true);
    await creditSettle(); assert.equal(completed, true);
    assert.equal((await claim).success, false);
    held.resolve(creditJson({}, 200, { 'set-cookie': 'linux_do_credit_session_id=late; Path=/; Secure' }));
    await creditSettle();
    assert.equal((await client.getCreditSession()).success, false);
    assert.equal(f.wire.length, 2); assert.equal(f.changes.length, 1); assert.equal(f.changes[0], undefined);
    client.dispose();
  });
}

test('Credit invalidation immediately releases held DNS and old responses cannot mutate credentials', async () => {
  const f = creditFixture(), client = f.makeClient(), held = creditDeferred();
  f.control.resolve = () => held.promise;
  let completed = false;
  const pending = client.getCreditSession().then(result => { completed = true; return result; });
  await creditSettle(); f.invalidate(); await creditSettle();
  assert.equal(completed, true); assert.equal((await pending).success, false); assert.equal(f.wire.length, 0);
  held.resolve(['192.0.2.42']); await creditSettle(); assert.equal(f.wire.length, 0);
  client.dispose(); assert.equal(f.invalidations.size, 0);
});

for (const mode of ['empty', 'reject']) test(`strict Credit DoH ${mode} never dispatches via system DNS`, async () => {
  const f = creditFixture(), client = f.makeClient();
  f.control.resolve = async () => { if (mode === 'reject') throw new Error('resolver offline'); return []; };
  assert.equal((await client.getCreditSession()).success, false); assert.equal(f.wire.length, 0);
  client.dispose();
});

for (const [label, policy, expectedLookups] of [
  ['off', '', 0], ['automatic', 'https://dns.test/dns-query', 1]
]) test(`Credit honors explicitly selected ${label} DNS without weakening TLS`, async () => {
  const f = creditFixture(), client = f.makeClient();
  f.control.dns = policy; f.control.resolve = async () => [];
  assert.equal((await client.getCreditSession()).success, true);
  assert.equal(f.lookups.length, expectedLookups);
  assert.equal(f.wire.length, 1);
  assert.equal(f.wire[0].configuration.dns, undefined);
  assert.equal(f.wire[0].configuration.security.remoteValidation, 'system');
  assert.equal(f.wire[0].configuration.transfer.autoRedirect, false);
  client.dispose();
});

for (const claim of [false, true]) test(`valid Credit rotation promptly cancels an older held ${claim ? 'claim' : 'read'} without replay`, async () => {
  const f = creditFixture(), client = f.makeClient(), held = creditDeferred();
  f.control.reply = request => request.url.endsWith('/api/v1/oauth/user-info') ?
    creditJson({}, 200, { 'set-cookie': 'linux_do_credit_session_id=rotated; Path=/; Secure' }) : held.promise;
  let complete = false;
  const pending = client.requestRedEnvelope('42', claim).then(result => { complete = true; return result; });
  await creditSettle(); assert.equal(f.wire.length, 1);
  assert.equal((await client.getCreditSession()).success, true, 'rotation response itself must remain usable');
  await creditSettle();
  assert.equal(complete, true, 'obsolete operation must settle before held response is released');
  assert.equal(f.wire[0].sdkRequest.cancelled, true, 'only the previous request is cancelled');
  assert.equal(f.wire[1].sdkRequest.cancelled, undefined);
  assert.deepEqual(f.closed, [false], 'valid same-account rotation keeps the session');
  const failed = await pending;
  assert.equal(failed.success, false);
  assert.equal(failed.error.failureKind, claim ? 'transport' : 'local_abort');
  held.resolve(creditJson({}, 200, { 'set-cookie': 'linux_do_credit_session_id=late; Path=/; Secure' }));
  await creditSettle();
  f.control.reply = () => creditJson({});
  assert.equal((await client.getCreditSession()).success, true);
  assert.equal(f.wire.length, 3);
  assert.equal(f.wire[2].headers.Cookie, 'linux_do_credit_session_id=rotated');
  assert.equal(f.closed.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.changes)), [{ sessionId: 'rotated' }]);
  client.dispose();
});
