import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { creditFixture, creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';
const ID = '18446744073709551615';
const created = '2026-12-23T10:00:00+08:00';
const rawEnvelope = (id = ID) => ({ id, creator_username: 'alice', type: 'random', total_amount: '100.00', remaining_amount: '90.50', total_count: 10, remaining_count: 9, greeting: '祝好运', status: 'active', expires_at: '2099-01-01T00:00:00Z', created_at: created });
const order = (id = ID) => ({ id, order_no: '000000000000000123', order_name: '积分红包', type: 'red_envelope_send', status: 'success', amount: '100.01', created_at: created, trade_time: created });
const body = (tab = 'sent', page = 1, items = [rawEnvelope()], total = items.length) => JSON.stringify({ error_msg: '', data: { total, page, page_size: 20, [tab === 'transactions' ? 'orders' : 'red_envelopes']: items } });
const ok = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
const bad = statusCode => ({ success: false, statusCode, challengeState: 'none', error: { requiresChallenge: false, message: 'internal' } });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture() {
  const f = uiFixture({ LinuxDoConstants: { CREDIT_BASE_URL: 'https://credit.linux.do' }, WebSessionManager: {hasCookieForUrl:()=>true}, Log:{i(){}}, friendlyFailure: () => '记录加载失败，请重试' });
  for (const file of ['services/credit/LdcCreditSession', 'services/credit/LdcCreditEventBus', 'services/network/NetworkTypes', 'services/network/NetworkResults', 'services/credit/RedEnvelopeLink', 'services/credit/RedEnvelopeParser', 'models/CreditHistory', 'services/credit/CreditHistoryParser', 'services/credit/CreditHistoryService', 'services/credit/CreditHistoryController']) f.load(file);
  return { ...f, parser: f.run('CreditHistoryParser'), Service: f.run('CreditHistoryService'), Controller: f.run('CreditHistoryController'), Session:f.run('LdcCreditSession') };
}
test('history parser preserves uint64 IDs, decimal strings and creation times without inventing personal income', () => {
  const f = fixture(), result = f.parser.parse(body('received'), 'received');
  assert.equal(result.envelopes[0].envelope.id, ID);
  assert.equal(result.envelopes[0].envelope.totalAmount, '100.00');
  assert.equal(result.envelopes[0].createdAt, created);
  assert.equal(result.envelopes[0].amount, undefined);
  assert.equal(result.transactions.length, 0);
});
test('history parser rejects numeric IDs or amounts, malformed envelope dates and business errors', () => {
  const f = fixture();
  for (const patch of [{id: 123}, {total_amount: 100}, {created_at: 'today'}, {created_at: '2026-12-23'}, {remaining_count: 11}]) {
    assert.equal(f.parser.parse(body('sent', 1, [{ ...rawEnvelope(), ...patch }]), 'sent'), null);
  }
  for (const text of ['null', '<html>login</html>', body().replace('"error_msg":""', '"error_msg":"internal sql"')]) assert.equal(f.parser.parse(text, 'sent'), null);
});
test('pagination contract requires safe positive pages and fixed size, never total_pages', () => {
  const f = fixture();
  assert.equal(f.parser.parse(body('sent', 2, [], 21), 'sent').page, 2);
  for (const patch of [{page: 0}, {page: 1.2}, {page_size: 100}, {total: -1}, {total: '1'}, {red_envelopes: null}]) {
    const raw = JSON.parse(body()); Object.assign(raw.data, patch);
    assert.equal(f.parser.parse(JSON.stringify(raw), 'sent'), null);
  }
});
test('transaction parser only accepts red-envelope types and preserves order identity separately', () => {
  const f = fixture(), result = f.parser.parse(body('transactions', 1, [order()]), 'transactions');
  assert.equal(result.transactions[0].id, ID);
  assert.equal(result.transactions[0].envelopeId, undefined);
  assert.equal(result.transactions[0].amount, '100.01');
  assert.equal(result.transactions[0].createdAt, created);
  for (const patch of [{type: 'payment'}, {status: 'invented'}, {amount: 1}, {id: 12}, {created_at: ''}]) assert.equal(f.parser.parse(body('transactions', 1, [{...order(), ...patch}]), 'transactions'), null);
  assert.equal(f.parser.parse(body('transactions', 1, [{...order(), amount: '-100.01'}]), 'transactions').transactions[0].amount, '-100.01');
});
test('service refuses invalid tabs/pages without network and rejects mismatched returned page', async () => {
  const f = fixture(), calls = [], service = new f.Service({requestCreditHistory: async (...args) => { calls.push(args); return ok(body()); }});
  for (const [tab, page] of [['other', 1], ['sent', 0], ['sent', 1.5], ['sent', Infinity]]) assert.equal((await service.load(tab, page)).error.failureKind, 'local_abort');
  assert.deepEqual(calls, []);
  assert.equal((await service.load('sent', 2)).success, false);
  assert.equal((await service.load('sent', 1)).data.envelopes.length, 1);
});
test('history 401 requires independent Credit login, 403 challenge does not impersonate logout', async () => {
  const f = fixture(); let response = bad(401); const service = new f.Service({requestCreditHistory: async () => response});
  assert.equal((await service.load('received', 1)).notLoggedIn, true);
  response = {...bad(403), challengeState: 'required', error: {requiresChallenge: true}};
  const result = await service.load('received', 1); assert.notEqual(result.notLoggedIn, true); assert.equal(result.error.requiresChallenge, true);
});
test('history keeps known Credit errors and leaves private or unknown errors out of the UI', async () => {
  const f = fixture();
  let response = { ...bad(403), data: JSON.stringify({ error_msg: '红包功能未启用', data: null }) };
  const service = new f.Service({ requestCreditHistory: async () => response });
  let result = await service.load('sent', 1);
  assert.equal(result.error.userReason, '红包功能未启用');
  assert.equal(result.notLoggedIn, false);
  response = { ...response, challengeState: 'required', error: { requiresChallenge: true } };
  result = await service.load('received', 1);
  assert.equal(result.error.requiresChallenge, true);
  assert.equal(result.error.userReason, undefined);
  response = { ...bad(500), data: JSON.stringify({ error_msg: 'internal SQL error', data: null }) };
  assert.equal((await service.load('sent', 1)).error.userReason, undefined);
});
function flowFixture() {
  const f = fixture(), calls = [], waiting = [];
  const flow = new f.Controller(new f.Service({requestCreditHistory(tab, page) { const d = deferred(); calls.push([tab, page]); waiting.push(d); return d.promise; }}));
  const verify=(name)=>{f.Session.setCachedInfo({username:name,availableBalance:'10'});flow.setOwner(name,f.Session.getVersion());};
  verify('alice');
  return {...f, flow, verify, calls, answer: (i, text) => waiting[i].resolve(ok(text)), fail: (i, status = 503) => waiting[i].resolve(bad(status))};
}

test('rejected history reads end loading, retain page one and retry only the rejected page', async () => {
  const f = fixture(), calls = [];
  const flow = new f.Controller(new f.Service({ requestCreditHistory: async (tab, page) => {
    calls.push(page); if (calls.length === 2) throw new Error('internal transport failure');
    return ok(body(tab, page, [rawEnvelope(String(page))], 25));
  } }));
  f.Session.setCachedInfo({ username: 'alice' }); flow.setOwner('alice', f.Session.getVersion());
  await flow.load(); await flow.load(); assert.equal(flow.loading, false); assert.ok(flow.error);
  assert.equal(flow.envelopes.length, 1); await flow.load(); assert.equal(flow.envelopes.length, 2);
  assert.deepEqual(calls, [1, 2, 2]); assert.equal(flow.error, '');
});

for (const stage of ['start', 'refresh', 'expired']) {
  test(`history ${stage} listener cannot transfer a read or an old error to the next account`, async () => {
    const f = flowFixture(); let switched = false;
    const switchOwner = () => { if (!switched) { switched = true; f.verify('bob'); } };
    if (stage === 'expired') f.run('LdcCreditEventBus').subscribe(switchOwner);
    else f.flow.onChange = switchOwner;
    const pending = stage === 'refresh' ? f.flow.refresh() : f.flow.load();
    if (f.calls.length) f.fail(0, 401);
    await pending; assert.equal(f.calls.length, stage === 'expired' ? 1 : 0);
    assert.equal(f.flow.error, ''); assert.equal(f.flow.needsLogin, false);
    assert.equal(f.flow.hasVerifiedOwner(), true); assert.equal(f.flow.loading, false);
  });
}

test('a retired list cannot revoke the same user after a separate verification', async () => {
  const f = flowFixture(); const old = f.flow.load();
  f.flow.setOwner('', -1); f.verify('alice');
  const fresh = f.flow.refresh(); f.answer(1, body('sent', 1, [rawEnvelope('5')])); await fresh;
  f.fail(0, 401); await old;
  assert.equal(f.flow.hasVerifiedOwner(), true); assert.equal(f.flow.envelopes[0].envelope.id, '5');
  assert.equal(f.flow.needsLogin, false);
});
test('history is read-only, verifies owner before loading and ignores duplicate load taps', async () => {
  const f = flowFixture(); f.flow.setOwner('', 2); await f.flow.load(); assert.deepEqual(f.calls, []);
  f.verify('alice'); const p = f.flow.load(); await f.flow.load(); assert.equal(f.calls.length, 1); f.answer(0, body()); await p;
  assert.equal(f.flow.envelopes[0].envelope.id, ID); assert.equal(f.flow.hasMore, false);
});
test('tab switches and refreshed generations discard late pages from old requests', async () => {
  const f = flowFixture(), old = f.flow.load(); f.flow.selectTab('received'); const current = f.flow.load();
  f.answer(1, body('received', 1, [rawEnvelope('2')])); await current;
  f.answer(0, body()); await old; assert.equal(f.flow.tab, 'received'); assert.equal(f.flow.envelopes[0].envelope.id, '2');
  const stale = f.flow.refresh(), latest = f.flow.refresh(); f.answer(3, body('received', 1, [rawEnvelope('3')])); await latest;
  f.answer(2, body('received', 1, [rawEnvelope('4')])); await stale; assert.equal(f.flow.envelopes[0].envelope.id, '3');
});
test('owner/version change and disposal cannot leak old account history into a new view', async () => {
  const f = flowFixture(), old = f.flow.load(); f.verify('bob'); const next = f.flow.load();
  f.answer(0, body()); await old; assert.equal(f.flow.envelopes.length, 0); assert.equal(f.flow.loading, true);
  f.flow.dispose(); f.answer(1, body('sent', 1, [rawEnvelope('2')])); await next; assert.equal(f.flow.envelopes.length, 0);
});
test('pagination keeps rows on failure, retries the same page, deduplicates IDs and stops at empty page', async () => {
  const f = flowFixture(), first = f.flow.load(); f.answer(0, body('sent', 1, [rawEnvelope('1')], 60)); await first;
  const failed = f.flow.load(); f.fail(1); await failed; assert.equal(f.flow.envelopes.length, 1); assert.ok(f.flow.error.length > 0);
  const retry = f.flow.load(); assert.deepEqual(f.calls[2], ['sent', 2]); f.answer(2, body('sent', 2, [rawEnvelope('1'), rawEnvelope('2')], 60)); await retry;
  assert.deepEqual(Array.from(f.flow.envelopes, x => x.envelope.id), ['1', '2']); assert.equal(f.flow.error, '');
  const empty = f.flow.load(); f.answer(3, body('sent', 3, [], 60)); await empty; assert.equal(f.flow.hasMore, false); await f.flow.load(); assert.equal(f.calls.length, 4);
});
test('new account and login failure remove previous rows instead of leaving private history visible', async () => {
  const f = flowFixture(), first = f.flow.load(); f.answer(0, body('sent', 1, [rawEnvelope()], 30)); await first;
  const second = f.flow.load(); f.fail(1, 401); await second; assert.equal(f.flow.envelopes.length, 0); assert.equal(f.flow.needsLogin, true);
});
test('401 revokes history reads until reverified and the same returning account restarts at page one', async () => {
  const f = flowFixture(), first = f.flow.load(); f.answer(0, body('sent', 1, [rawEnvelope('1')], 40)); await first;
  const second = f.flow.load(); f.fail(1, 401); await second;
  // 不为一次未经重新验证的 load() 构造响应，直接观察它不得向网络发起请求。
  const blocked = f.flow.load(); assert.equal(f.calls.length, 2); await blocked;
  f.verify('alice'); const restored = f.flow.load(); assert.deepEqual(f.calls[2], ['sent', 1]);
  f.answer(2, body('sent', 1, [rawEnvelope('1')], 40)); await restored; assert.equal(f.flow.envelopes[0].envelope.id, '1');
});
// The five retired script/bridge cases below use real native session, vault,
// account grant, access, service and transport code. Only SDK storage/RCP/DoH
// lookup and platform logging are doubled by the read-only network fixture.
async function nativeHistoryFixture(t) {
  const h = creditFixture(), logs = [], web = [], sessions = [];
  const site = { epoch: 1, isLinuxDo: true, isCurrentEpoch: epoch => site.epoch === epoch };
  const forbidden = name => new Proxy(function () {}, {
    get() { web.push(name); throw Error('background Web access forbidden'); },
    apply() { web.push(name); throw Error('background Web access forbidden'); },
    construct() { web.push(name); throw Error('background Web access forbidden'); }
  });
  Object.assign(h.f.context, { CurrentSite: site,
    AppConstants: { BASE_URL: 'https://linux.do', HAS_ACTIVE_SITE: true },
    webview: forbidden('webview'), Web: forbidden('Web'), fetch: forbidden('fetch'),
    Log: { i: message => logs.push(message) } });
  const load = path => {
    const code = readEts(path);
    const names = [...code.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(h.f.context, h.f.run(`(() => { ${code
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')}
      return { ${names.join(', ')} }; })()`));
  };
  for (const path of ['services/web/CookieProbe', 'common/utils/NameCollator',
    'services/auth/SessionVerdict', 'services/auth/AuthService', 'services/network/DiscourseErrors',
    'services/network/NativeRcpClient',
    'services/session/NativeForumSession', 'services/session/SessionEventBus',
    'services/session/NativeAccountContext', 'services/network/NativeAccountReadRoute',
    'services/network/ArkWebNetworkBridge', 'services/credit/LdcCreditSession',
    'services/credit/NativeCreditAccess', 'services/credit/RedEnvelopeParser',
    'services/credit/CreditHistoryParser', 'services/credit/CreditHistoryService']) load(path);
  const Context = h.f.context.NativeAccountContext, Bus = h.f.context.SessionEventBus;
  const Vault = h.f.run('NativeCredentialVault'), bridge = new h.f.context.ArkWebNetworkBridge();
  const forumVault = new Vault('forum', '104');
  const savedForum = '{"mode":"cookie","authToken":"forum-A","sessionCookie":"session-A"}';
  await forumVault.save(savedForum);
  await h.vault('104').save('{"sessionId":"credit-A"}');
  const identityReply = request => {
    if (request.url === 'https://linux.do/session/current.json') return creditJson({ current_user: { id: 104, username: 'alice' } });
    if (request.url === 'https://credit.linux.do/api/v1/oauth/user-info') return creditJson(creditIdentity('alice'));
    throw Error('unconfigured native fixture request');
  };
  h.control.reply = identityReply;
  let release;
  const verifyForum = async () => {
    const epoch = site.epoch, version = Bus.getCurrentVersion();
    const session = new h.f.context.NativeForumSession(() => h.control.dns,
      () => site.isLinuxDo && epoch === site.epoch && version === Bus.getCurrentVersion());
    sessions.push(session);
    const ready = await session.restore('104');
    assert.equal(ready.state, 'ready');
    const authority = session.verifiedAuthority(ready.client);
    assert.equal(authority.owns(), true);
    bridge.setNativeAccountReads(ready.client);
    release?.();
    release = Context.publish(ready.user.id, ready.user.username, authority.owns);
    authority.subscribeRevoked(release);
  };
  await verifyForum();
  const access = new h.f.context.NativeCreditAccess(() => h.control.dns, () => true);
  const service = new h.f.context.CreditHistoryService(access);
  t.after(() => { access.dispose(); for (const session of sessions) session.dispose(); release?.();
    assert.deepEqual(web, []); assert.ok(h.closed.every(Boolean)); });
  assert.equal((await access.restore()).state, 'ready');
  assert.equal(bridge.canFetch(), true);
  return { ...h, access, service, Context, Bus, site, bridge, forumVault, savedForum,
    identityReply, verifyForum, logs, web };
}

// Old risk: each generated script must POST its exact tab/filter once. Native
// replacement: the actual service/access/client sends the same fixed read-only
// POST, with a Credit-only credential and fail-closed redirect/TLS/DNS policy.
for (const [tab, path, payload] of [
  ['sent', '/api/v1/redenvelope/list', '{"page":2,"page_size":20,"type":"sent"}'],
  ['received', '/api/v1/redenvelope/list', '{"page":2,"page_size":20,"type":"received"}'],
  ['transactions', '/api/v1/order/transactions', '{"page":2,"page_size":20,"types":["red_envelope_send","red_envelope_receive","red_envelope_refund"]}']
]) test(`real ${tab} history uses one fixed native POST per explicit read without forum CSRF, retries or redirects`, async t => {
  const h = await nativeHistoryFixture(t), start = h.wire.length, dnsStart = h.lookups.length;
  const replies = [
    creditJson(JSON.parse(body(tab, 2, tab === 'transactions' ? [order()] : [rawEnvelope()]))),
    creditJson({ error_msg: 'PRIVATE_SQL_SECRET', data: null }, 503),
    creditJson({ error_msg: 'PRIVATE_CHALLENGE_SECRET' }, 403, { 'cf-mitigated': 'challenge' }),
    creditJson({ error_msg: 'PRIVATE_REDIRECT_SECRET' }, 302, { location: 'https://connect.linux.do/oauth2/authorize' })
  ];
  for (const [index, reply] of replies.entries()) {
    h.control.reply = () => reply;
    const result = await h.service.load(tab, 2);
    assert.equal(result.success, index === 0);
    if (index === 0) {
      const row = tab === 'transactions' ? result.data.transactions[0] : result.data.envelopes[0].envelope;
      assert.equal(row.id, ID);
      assert.equal(tab === 'transactions' ? row.amount : row.totalAmount, tab === 'transactions' ? '100.01' : '100.00');
    } else {
      assert.equal(result.statusCode, reply.statusCode);
      assert.equal(result.data, undefined);
      assert.notEqual(result.notLoggedIn, true);
      assert.equal(result.error.requiresChallenge, index === 2);
      assert.doesNotMatch(JSON.stringify(result.error), /PRIVATE|SECRET/);
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.wire.length, start + index + 1, 'no CSRF preflight, redirect follow or retry');
  }
  for (const request of h.wire.slice(start)) {
    assert.equal(request.url, 'https://credit.linux.do' + path);
    assert.equal(request.method, 'POST');
    assert.equal(request.body, payload);
    assert.deepEqual(JSON.parse(JSON.stringify(request.headers)), {
      Accept: 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest',
      'Cache-Control': 'no-store', Cookie: 'linux_do_credit_session_id=credit-A',
      Referer: 'https://credit.linux.do/trade', Origin: 'https://credit.linux.do'
    });
    assert.equal(request.configuration.transfer.autoRedirect, false);
    assert.equal(request.configuration.security.remoteValidation, 'system');
    assert.equal(request.configuration.proxy, 'no-proxy');
    assert.deepEqual(Array.from(request.configuration.dns.dnsRules('credit.linux.do', 443)), ['192.0.2.42']);
    assert.deepEqual(Array.from(request.configuration.dns.dnsRules('connect.linux.do', 443)), []);
    assert.deepEqual(Array.from(request.configuration.dns.dnsRules('credit.linux.do', 80)), []);
  }
  assert.deepEqual(h.lookups.slice(dnsStart), Array.from({ length: 4 }, () => ['https://dns.test/dns-query', 'credit.linux.do']));
  assert.equal(await h.forumVault.load(), h.savedForum);
  assert.equal(await h.vault('104').load(), '{"sessionId":"credit-A"}');
  assert.doesNotMatch(h.logs.join('\n'), /PRIVATE|SECRET|credit-A|forum-A|session-A/);
});

// Old script parameter/origin guard -> native argument validation plus loss of
// the real forum grant on a site/OAuth transition, with zero additional I/O.
test('native history rejects invalid input and a foreign-site grant before DNS or HTTP, never targeting OAuth', async t => {
  const h = await nativeHistoryFixture(t), start = h.wire.length, dnsStart = h.lookups.length;
  for (const [tab, page] of [['/evil', 1], ['sent', 0], ['sent', 1.5], ['received', Infinity],
    ['transactions', Number.MAX_SAFE_INTEGER + 1], ['sent', '1'],
    ['https://connect.linux.do/oauth2/authorize', 1], ['https://credit.linux.do@evil.test', 1]]) {
    for (const client of [h.access, h.service]) {
      const result = client === h.service ? await client.load(tab, page) : await client.requestCreditHistory(tab, page);
      assert.equal(result.error.failureKind, 'local_abort');
      assert.equal(result.data, undefined);
    }
  }
  assert.equal(h.wire.length, start); assert.equal(h.lookups.length, dnsStart);
  for (const path of ['https://credit.linux.do/api/v1/redenvelope/list',
    'https://connect.linux.do/oauth2/authorize', '//credit.linux.do/api/v1/redenvelope/list']) {
    assert.equal((await h.bridge.getJson(path)).error.failureKind, 'local_abort');
  }
  h.site.epoch++; h.site.isLinuxDo = false;
  assert.equal(h.Context.get(), undefined);
  assert.equal((await h.access.restore()).state, 'unavailable');
  assert.equal((await h.service.load('sent', 1)).error.failureKind, 'local_abort');
  assert.equal(h.wire.length, start); assert.equal(h.lookups.length, dnsStart);
  assert.equal(await h.vault('104').load(), '{"sessionId":"credit-A"}');
});

// The old forum-independent bridge authority is intentionally NOT preserved:
// separate Credit credentials never authorize a stale/new forum generation.
test('history loses authority with the native forum generation and needs explicit matching revalidation, not bridge independence', async t => {
  const h = await nativeHistoryFixture(t), held = creditDeferred(), start = h.wire.length;
  h.control.reply = request => request.url.endsWith('/redenvelope/list') ? held.promise : h.identityReply(request);
  const pending = h.service.load('sent', 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.wire.length, start + 1);
  h.Bus.notifySessionChanged(); assert.equal(h.Context.get(), undefined);
  const stale = await pending;
  assert.equal(stale.success, false); assert.equal(stale.data, undefined);
  // POST crossed the SDK boundary: cancellation cannot claim it was unsent.
  assert.equal(stale.error.failureKind, 'transport');
  assert.equal(h.access.isReady(), false);
  assert.equal((await h.service.load('sent', 1)).error.failureKind, 'local_abort');
  assert.equal(h.wire.length, start + 1);
  assert.equal(await h.forumVault.load(), h.savedForum);
  assert.equal(await h.vault('104').load(), '{"sessionId":"credit-A"}');
  await h.verifyForum();
  const reverified = h.wire.length;
  assert.equal((await h.service.load('sent', 1)).error.failureKind, 'local_abort');
  assert.equal(h.wire.length, reverified, 'new forum grant alone must not auto-restore Credit');
  assert.equal((await h.access.restore()).state, 'ready');
  h.control.reply = () => creditJson(JSON.parse(body('sent', 1, [rawEnvelope('2')])));
  const current = await h.service.load('sent', 1);
  assert.equal(current.success, true); assert.equal(current.data.envelopes[0].envelope.id, '2');
  held.resolve(creditJson(JSON.parse(body()), 200,
    { 'set-cookie': 'linux_do_credit_session_id=late-secret; Path=/; Secure' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.data.envelopes[0].envelope.id, '2');
  assert.equal(h.wire.length, reverified + 2, 'only explicit Credit verification and the new history read dispatch');
  assert.equal(await h.vault('104').load(), '{"sessionId":"credit-A"}');
});

test('global Credit account changes revoke in-flight history and clear old private rows', async () => {
  const f=flowFixture(),first=f.flow.load();f.answer(0,body('sent',1,[rawEnvelope()],40));await first;
  const pending=f.flow.load();f.Session.setCachedInfo({username:'bob',availableBalance:'1'});
  f.answer(1,body('sent',2,[rawEnvelope('2')],40));await pending;
  assert.equal(f.flow.envelopes.length,0);assert.equal(f.flow.loading,false);
  await f.flow.load();assert.equal(f.calls.length,2);
});
test('history 401 clears global verified Credit identity, balance invalidation alone does not revoke reads', async () => {
  const f=flowFixture();f.Session.invalidate();const first=f.flow.load();f.answer(0,body('sent',1,[rawEnvelope()],40));await first;
  assert.equal(f.flow.envelopes.length,1);const pending=f.flow.load();f.fail(1,401);await pending;
  assert.equal(f.Session.getVerifiedUsername(),'');assert.equal(f.flow.needsLogin,true);
});
