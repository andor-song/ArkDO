import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readEts, method, uiFixture } from './helpers/arkui-vm.mjs';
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
function scripts() { const f = uiFixture({LinuxDoConstants: {CREDIT_BASE_URL: 'https://credit.linux.do'}}); f.load('models/CreditHistory'); f.load('services/network/ArkWebFetchScriptFactory'); return f; }
for (const tab of ['sent', 'received', 'transactions']) test(`real ${tab} history fetch is a fixed same-origin POST without Discourse CSRF or automatic retries`, async () => {
  const f = scripts(), calls = [], reports = [];
  const script = f.run(`createCreditHistoryScript('${tab}', 2)`);
  vm.runInNewContext(script, {window: {location: {origin: 'https://credit.linux.do'}, ArkDOBridge: {onJsonResult: (...x) => reports.push(x)}}, fetch: async (...x) => { calls.push(x); return {status: 200, headers: {get: () => 'application/json'}, text: async () => '{}'}; }});
  await new Promise(resolve => setImmediate(resolve)); assert.equal(calls.length, 1);
  const [url, opts] = calls[0]; assert.equal(url, 'https://credit.linux.do' + (tab === 'transactions' ? '/api/v1/order/transactions' : '/api/v1/redenvelope/list'));
  assert.deepEqual(JSON.parse(opts.body), tab === 'transactions' ? {page: 2, page_size: 20, types: ['red_envelope_send','red_envelope_receive','red_envelope_refund']} : {page: 2, page_size: 20, type: tab});
  assert.equal(opts.credentials, 'same-origin'); assert.equal(opts.mode, 'same-origin'); assert.equal(opts.redirect, 'error'); assert.equal(opts.cache, 'no-store'); assert.equal(opts.headers['X-Requested-With'], 'XMLHttpRequest'); assert.equal(opts.method, 'POST'); assert.equal(reports.length, 1);
});
test('history script rejects invalid parameters and never fetches from an OAuth origin', () => {
  const f = scripts(); for (const [tab, page] of [['/evil',1],['sent',0],['sent',1.5]]) assert.throws(() => f.run(`createCreditHistoryScript(${JSON.stringify(tab)}, ${page})`), /Invalid Credit history request/);
  let calls = 0, report;
  vm.runInNewContext(f.run("createCreditHistoryScript('sent', 1)"), {window: {location: {origin:'https://linux.do'}, ArkDOBridge:{onJsonResult: (_, value) => { report = JSON.parse(value); }}}, fetch: () => {calls++;}});
  assert.equal(calls, 0); assert.equal(report.failureKind, 'local_abort');
});
test('bridge exposes only fixed history requests independent of forum epoch', async () => {
  const f = uiFixture(); f.load('models/CreditHistory'); f.load('services/network/NetworkTypes'); f.load('services/network/NetworkResults');
  const calls = []; f.context.createCreditHistoryScript = (tab, page) => `${tab}:${page}`;
  const Bridge = f.run(`class Bridge {${method(readEts('services/network/ArkWebNetworkBridge'), 'requestCreditHistory')}}; Bridge`);
  const bridge = new Bridge(); bridge.execute = async (...args) => {calls.push(args); return ok('{}');};
  assert.equal((await bridge.requestCreditHistory('sent', 0)).error.failureKind, 'local_abort'); assert.equal(calls.length, 0);
  await bridge.requestCreditHistory('transactions', 1); assert.equal(calls[0][1], '/api/v1/order/transactions'); assert.equal(calls[0][2], 'POST'); assert.equal(calls[0][3](), 'transactions:1'); assert.equal(calls[0][4].notifyChallenge, false); assert.equal(calls[0][5], false);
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
