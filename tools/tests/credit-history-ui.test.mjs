import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';
import { nativeCreditPage, settlePage, rawEnvelope } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

const id = '18446744073709551614';
const createdAt = '2026-12-22T01:02:03Z';
const history = (page = 1, total = 1, envelope = rawEnvelope()) => creditJson({ error_msg: '', data: {
  page, page_size: 20, total, red_envelopes: [{ ...envelope, created_at: createdAt }]
} });
const button = (f, text) => {
  f.draw();
  const node = f.nodes.find(n => n.name === 'Button' && n.args[0] === text);
  assert.ok(node, `rendered button: ${text}`);
  assert.equal(typeof node.props.onClick, 'function');
  return node;
};
const managed = (t, name = 'CreditHistoryPage', options) => {
  const f = nativeCreditPage(name, options);
  let disposed = false;
  const disposePage = () => { if (!disposed) { disposed = true; f.page.aboutToDisappear(); } };
  t.after(disposePage);
  return { ...f, disposePage };
};
const serveHistory = f => {
  f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) : history();
};
const listBodies = f => f.wire.filter(req => req.url === 'https://credit.linux.do/api/v1/redenvelope/list')
  .map(req => req.body);
const challenge = () => ({ statusCode: 403,
  headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
  body: new TextEncoder().encode('<!doctype html><title>Just a moment...</title>').buffer });

// All business UI is built from the full production page. Only the raw SDK/OS
// boundary is substituted; no fake service, access object, controller or bridge.
test('Credit balance page exposes an explicit red-envelope center callback after native restore', async t => {
  const f = managed(t, 'LdcCreditPage');
  let opened = 0;
  f.page.onOpenHistory = () => { opened++; };
  await f.seed(); f.mount(); await settlePage();
  button(f, '红包中心').props.onClick();
  assert.equal(opened, 1);
  assert.equal(f.reads(), 1);
  assert.equal(f.posts(), 0);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost'), false);
});

test('Root per-entry callbacks route full native pages, reject invalid IDs and keep trade in-app', async t => {
  // Root registration is the only permitted method-extraction boundary. Its
  // registered arguments are then attached to actual full business pages.
  const root = uiFixture();
  root.load('services/credit/RedEnvelopeLink'); root.load('navigation/AppRoutes');
  const Registration = root.run(`class Registration {${lower(method(readEts('views/pages/RootTabPage'), 'NavDestinationBuilder'))}}; Registration`);
  for (const name of ['LdcCreditPage', 'CreditHistoryPage']) root.context[name] = root.component(name);
  root.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  const routes = [], links = [];
  const registration = Object.assign(new Registration(), {
    navPathStack: { pushPath: route => routes.push(route) }, popNavigation() {},
    openWebPage: (...args) => links.push(args)
  });
  const argsFor = (route, param, component) => {
    root.nodes.length = 0; // Never reuse callbacks from a previous destination.
    registration.NavDestinationBuilder(route, param);
    const node = root.nodes.find(n => n.name === component);
    assert.ok(node, `registered ${component}`);
    return node.args[0];
  };
  const balance = managed(t, 'LdcCreditPage');
  Object.assign(balance.page, argsFor('ldcCredit', { startLogin: false }, 'LdcCreditPage'));
  await balance.seed(); balance.mount(); await settlePage();
  button(balance, '红包中心').props.onClick();
  assert.equal(routes.length, 1); assert.equal(routes[0].name, 'creditHistory');

  const centerArgs = argsFor(routes[0].name, routes[0].param, 'CreditHistoryPage');
  const center = managed(t);
  Object.assign(center.page, centerArgs);
  center.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) : history(1, 1, rawEnvelope(id));
  await center.seed(); center.mount(); await settlePage(); center.draw();
  const row = center.nodes.find(n => n.props.accessibilityText === '查看红包详情，红包总额 20 LDC');
  assert.ok(row); row.props.onClick();
  assert.equal(routes.length, 2); assert.equal(routes[1].name, 'redEnvelope'); assert.equal(routes[1].param.id, id);
  for (const invalid of ['', '0', '1/claim', '1?claim=1', ' 123', '123\n', '18446744073709551616']) {
    centerArgs.onOpenEnvelope(invalid);
  }
  assert.equal(routes.length, 2, 'invalid IDs cannot register a detail route');
  button(center, '前往官网发红包').props.onClick();
  assert.deepEqual(links, [['https://credit.linux.do/trade', 'Credit 交易']]);
  center.control.reply = () => creditJson({ error_msg: '' }, 401);
  button(center, '刷新').props.onClick(); await settlePage();
  button(center, '登录 / 完成验证').props.onClick();
  assert.equal(routes.length, 3); assert.equal(routes[2].name, 'ldcCredit'); assert.equal(routes[2].param.startLogin, true);
  assert.equal(center.posts(), 0); assert.equal(balance.posts(), 0);
});

test('raw received summaries render total and creation time, distinguish payout and route the exact uint64 ID', async t => {
  const f = managed(t), opened = [];
  f.page.onOpenEnvelope = target => opened.push(target);
  f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) :
    history(1, 1, { ...rawEnvelope(id), total_amount: '100.00', remaining_count: 0, status: 'expired' });
  await f.seed(); f.mount(); await settlePage();
  button(f, '已领红包').props.onClick(); await settlePage(); f.draw();
  assert.match(f.labels(), /红包总额 100\.00 LDC/);
  assert.match(f.labels(), /创建于 \d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}/);
  assert.match(f.labels(), /本人到账金额请查看红包详情/);
  assert.doesNotMatch(f.labels(), /已领.*10.*人/);
  const row = f.nodes.find(n => n.props.accessibilityText === '查看红包详情，红包总额 100.00 LDC');
  assert.ok(row); row.props.onClick();
  assert.deepEqual(opened, ['18446744073709551614']);
  assert.deepEqual(listBodies(f), ['{"page":1,"page_size":20,"type":"sent"}', '{"page":1,"page_size":20,"type":"received"}']);
  assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
});

for (const [type, rawAmount, expectedAmount, title] of [
  ['red_envelope_send', '2.10', '-2.10 LDC', '发放红包（含手续费）'],
  ['red_envelope_receive', '-2.10', '+2.10 LDC', '领取红包'],
  ['red_envelope_refund', '-2.10', '+2.10 LDC', '过期退款（不含手续费）']
]) test(`raw ${type} direction comes from type, renders pending status and has no detail action`, async t => {
  const f = managed(t), opened = [];
  f.page.onOpenEnvelope = target => opened.push(target);
  f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) :
    req.url.endsWith('/transactions') ? creditJson({ error_msg: '', data: { page: 1, page_size: 20, total: 1, orders: [{
      id: '88', order_no: 'A123', order_name: '红包', type, status: 'pending', amount: rawAmount,
      created_at: createdAt, trade_time: createdAt
    }] } }) : history();
  await f.seed(); f.mount(); await settlePage();
  button(f, '红包流水').props.onClick(); await settlePage(); f.draw();
  const labels = f.labels().split('\n');
  assert.ok(labels.includes(expectedAmount)); assert.ok(labels.includes(title)); assert.ok(labels.includes('处理中'));
  const row = f.nodes.find(n => n.name === 'Text' && n.args[0] === '订单号 A123')?.parent;
  assert.ok(row, 'parsed transaction row is rendered');
  const belongsToRow = node => { for (let p = node; p; p = p.parent) if (p === row) return true; return false; };
  assert.equal(f.nodes.filter(belongsToRow).some(n => typeof n.props.onClick === 'function'), false);
  assert.deepEqual(opened, []);
  assert.equal(f.wire.at(-1).url, 'https://credit.linux.do/api/v1/order/transactions');
  assert.equal(f.wire.at(-1).body, '{"page":1,"page_size":20,"types":["red_envelope_send","red_envelope_receive","red_envelope_refund"]}');
  assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
});

test('full history official-send button opens only the fixed in-app trade destination', async t => {
  const f = managed(t), links = [];
  f.page.onOpenWeb = (...args) => links.push(args); serveHistory(f);
  await f.seed(); f.mount(); await settlePage();
  button(f, '前往官网发红包').props.onClick();
  assert.deepEqual(links, [['https://credit.linux.do/trade', 'Credit 交易']]);
  assert.match(f.labels(), /在应用内打开 Credit 交易页/);
  assert.equal(f.posts(), 0);
});

for (const change of ['hide', 'destroy', 'account replacement']) {
  test(`history held user-info cannot load private rows or cache after ${change}`, async t => {
    const f = managed(t), held = creditDeferred();
    f.control.reply = () => held.promise;
    await f.seed(); f.mount(); await settlePage();
    assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 0); assert.equal(f.page.checking, true);
    if (change === 'hide') f.hide();
    else if (change === 'destroy') f.disposePage();
    else f.Context.publish(205, 'Bob', () => true);
    held.resolve(creditJson(creditIdentity())); await settlePage();
    assert.equal(f.Session.getCachedInfo(), undefined);
    assert.equal(f.historyReads(), 0); assert.equal(f.page.envelopes.length, 0); assert.equal(f.page.transactions.length, 0);
    assert.equal(f.page.checking, false); assert.equal(f.page.loading, false); assert.equal(f.posts(), 0);
    assert.ok(f.closed.length > 0 && f.closed.every(Boolean), 'native request sessions are cancelled');
  });
}

for (const failure of ['401', 'challenge']) {
  test(`history refresh ${failure} clears old private rows and preserves explicit actionable recovery`, async t => {
    const f = managed(t); serveHistory(f);
    let logins = 0; f.page.onLogin = () => { logins++; };
    await f.seed(); f.mount(); await settlePage(); assert.equal(f.page.envelopes.length, 1);
    const held = creditDeferred(); f.control.reply = () => held.promise;
    button(f, '刷新').props.onClick();
    assert.equal(f.page.envelopes.length, 0); assert.equal(f.page.transactions.length, 0);
    await settlePage(); held.resolve(failure === '401' ? creditJson({ error_msg: '' }, 401) : challenge());
    await settlePage();
    assert.equal(f.page.checking, false); assert.equal(f.page.loading, false);
    assert.equal(f.page.needsLogin, failure === '401'); assert.equal(f.page.needsVerification, failure === 'challenge');
    if (failure === '401') assert.equal(f.Session.getCachedInfo(), undefined);
    assert.equal(f.historyReads(), 1); assert.equal(f.reads(), 2); assert.equal(logins, 0);
    const recovery = button(f, '登录 / 完成验证');
    assert.notEqual(recovery.props.enabled, false); // ArkUI's default is enabled.
    assert.match(f.labels(), /需要验证 Credit 账号/); assert.doesNotMatch(f.labels(), /暂无记录|红包总额/);
    assert.equal(button(f, '已领红包').props.enabled, false);
    recovery.props.onClick(); assert.equal(logins, 1); assert.equal(f.posts(), 0);
    assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
  });
}

test('history page2 failure preserves rows and retries only page2 without re-verification', async t => {
  const f = managed(t); let failed = true;
  f.control.reply = req => {
    if (req.url.endsWith('/user-info')) return creditJson(creditIdentity());
    const { page } = JSON.parse(req.body);
    return page === 2 && failed ? creditJson({ error_msg: '' }, 503) : history(page, 40, rawEnvelope(page === 1 ? '123' : '124'));
  };
  await f.seed(); f.mount(); await settlePage();
  button(f, '加载更多').props.onClick(); await settlePage(); f.draw();
  assert.equal(f.page.envelopes.length, 1); assert.equal(f.page.envelopes[0].envelope.id, '123');
  assert.match(f.labels(), /红包总额 20 LDC/); assert.ok(f.page.error);
  failed = false; button(f, '重试').props.onClick(); await settlePage();
  assert.deepEqual(Array.from(f.page.envelopes, row => row.envelope.id), ['123', '124']);
  assert.equal(f.page.error, ''); assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 3);
  assert.deepEqual(listBodies(f), ['{"page":1,"page_size":20,"type":"sent"}', '{"page":2,"page_size":20,"type":"sent"}', '{"page":2,"page_size":20,"type":"sent"}']);
  assert.equal(f.posts(), 0);
});

for (const change of ['invalidate', 'clearCache']) {
  test(`history global ${change} wins over held native identity and cannot restore stale balance or list ownership`, async t => {
    const f = managed(t), held = creditDeferred();
    f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
    f.control.reply = () => held.promise;
    await f.seed(); f.mount(); await settlePage(); assert.equal(f.reads(), 1);
    f.Session[change](); held.resolve(creditJson(creditIdentity())); await settlePage();
    assert.equal(f.Session.getCachedInfo()?.availableBalance, change === 'invalidate' ? '10.00' : undefined);
    assert.equal(f.Session.isCacheFresh(), false);
    assert.equal(f.historyReads(), 0); assert.equal(f.page.checking, false); assert.equal(f.page.loading, false);
    assert.equal(f.page.envelopes.length, 0); assert.equal(f.page.transactions.length, 0);
    button(f, '重试'); assert.match(f.labels(), /Credit 状态已变化/);
    assert.equal(button(f, '已领红包').props.enabled, false); assert.equal(f.posts(), 0);
  });
}
