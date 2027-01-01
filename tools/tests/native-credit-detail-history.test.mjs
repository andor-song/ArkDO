import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCreditPage, settlePage, rawEnvelope } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

const detail = () => creditJson({ error_msg: '', data: { red_envelope: rawEnvelope(), claims: [] } });
const history = (page = 1, total = 1) => creditJson({ error_msg: '', data: { page, page_size: 20, total,
  red_envelopes: [{ ...rawEnvelope(String(122 + page)), created_at: '2026-12-22T01:02:03Z' }] } });
const button = (f, text) => { f.draw(); const node = f.nodes.find(n => n.name === 'Button' && n.args[0] === text);
  assert.ok(node, `rendered button: ${text}`); return node; };
const managed = (t, name, options) => { const f = nativeCreditPage(name, options);
  t.after(() => f.page.aboutToDisappear()); return f; };

test('native envelope restores only when shown, renders detail without Web, and expiry ticks never request or claim', async t => {
  const f = managed(t, 'RedEnvelopePage'); await f.seed(); f.mount(false); await settlePage();
  assert.equal(f.reads(), 0); assert.equal(f.timers.size, 0);
  f.show(); await settlePage(); f.show(); f.appState.notifyForegroundChanged(true); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
  f.draw(); assert.match(f.labels(), /好运/);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
  assert.equal(button(f, '领取红包').props.enabled, true);
  for (const timer of f.timers.values()) { assert.equal(timer.ms, 1000); timer.fn(); timer.fn(); }
  await settlePage(); assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
});

test('envelope missing session offers only explicit visible login and manual verification never auto claims', async t => {
  const f = managed(t, 'RedEnvelopePage'); f.mount(); await settlePage();
  assert.equal(f.reads(), 0); assert.equal(f.login(), undefined);
  button(f, '登录 Credit').props.onClick(); const login = f.login(); assert.ok(login);
  for (const timer of f.timers.values()) timer.fn(); await settlePage(); assert.equal(f.reads(), 0);
  await login.onVerify('linux_do_credit_session_id=manual'); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
  assert.equal(f.login(), undefined); assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'manual');
});

for (const status of [401, 503]) test(`envelope ${status} verification settles actionable recovery which survives local ticks`, async t => {
  const f = managed(t, 'RedEnvelopePage'); await f.seed(); f.control.reply = () => creditJson({ error_msg: '' }, status);
  f.mount(); await settlePage(); const message = f.page.message; assert.ok(message);
  assert.equal(f.page.loading, false); assert.equal(f.detailReads(), 0);
  for (const timer of f.timers.values()) timer.fn();
  assert.equal(f.page.message, message);
  const recovery = button(f, status === 401 ? '登录 Credit' : '重新加载'); assert.equal(recovery.props.enabled, true);
  if (status === 401) { recovery.props.onClick(); assert.ok(f.login()); }
  else { f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : detail();
    recovery.props.onClick(); await settlePage(); assert.equal(f.detailReads(), 1); }
  assert.equal(f.posts(), 0);
});

test('envelope account revocation clears private detail and discards held identity without granting or automatic retry', async t => {
  const f = managed(t, 'RedEnvelopePage'); await f.seed(); const held = creditDeferred(); f.control.reply = () => held.promise;
  f.mount(); await settlePage(); f.Context.publish(205, 'Bob', () => true);
  held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.detailReads(), 0);
  assert.equal(f.page.detail, undefined); assert.equal(f.page.loading, false);
  f.draw(); assert.match(f.labels(), /账号.*变化|当前.*账号|验证/); assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
});

test('search envelope respects its overlay and closes manual login on hide without reopening it', async t => {
  const f = managed(t, 'RedEnvelopePage'); await f.seed(); f.page.searchHost = true; f.mount(); await settlePage();
  assert.equal(f.reads(), 0); f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true); await settlePage(); assert.equal(f.reads(), 1);
  f.page.beginLogin(); assert.ok(f.login()); f.storage('IMAGE_VIEWER_VISIBLE_KEY', true); assert.equal(f.login(), undefined);
  f.storage('IMAGE_VIEWER_VISIBLE_KEY', false); await settlePage(); assert.equal(f.login(), undefined);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); const reads = f.reads();
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage();
  assert.equal(f.reads(), reads); assert.equal(f.posts(), 0);
});

for (const success of [false, true]) test(`dispatched envelope claim cancelled while hidden stays pending even after late ${success ? 'success' : 'failure'} and restart never replays`, async t => {
  const disk = new Map(); const f = managed(t, 'RedEnvelopePage', { disk }); await f.seed(); f.mount(); await settlePage();
  const held = creditDeferred(); f.control.reply = req => req.method === 'POST' ? held.promise : detail();
  button(f, '领取红包').props.onClick(); await settlePage(); assert.equal(f.posts(), 1); f.hide(); await settlePage();
  held.resolve(success ? creditJson({ error_msg: '', data: { red_envelope: rawEnvelope(), amount: '2.50' } }) : creditJson({}, 503));
  await settlePage(); assert.equal(f.Attempts.read('alice', '123').state, 'pending');
  const next = managed(t, 'RedEnvelopePage', { disk }); await next.seed(); next.mount(); await settlePage();
  assert.equal(next.page.status, 'uncertain'); assert.equal(next.posts(), 0);
  button(next, '查询领取结果').props.onClick(); await settlePage(); assert.equal(next.posts(), 0); assert.equal(next.detailReads(), 2);
});

test('native history verifies once then requests exact tabs and order filters, preserving in-app trade and detail routing', async t => {
  const f = managed(t, 'CreditHistoryPage'); await f.seed(); let opened, envelope;
  f.page.onOpenWeb = (...args) => { opened = args; }; f.page.onOpenEnvelope = id => { envelope = id; };
  f.control.reply = req => {
    if (req.url.includes('user-info')) return creditJson(creditIdentity());
    if (req.url.endsWith('/transactions')) return creditJson({ error_msg: '', data: { page: 1, page_size: 20, total: 1,
      orders: [{ id: '88', order_no: 'A123', order_name: '红包', type: 'red_envelope_receive', status: 'success', amount: '1.20',
        created_at: '2026-12-22T01:02:03Z', trade_time: '2026-12-22T01:02:03Z' }] } });
    return history();
  };
  f.mount(false); await settlePage(); assert.equal(f.reads(), 0); f.show(); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 1); assert.equal(f.page.envelopes.length, 1);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost'), false);
  f.draw(); f.nodes.find(n => n.props.accessibilityText === '查看红包详情，红包总额 20 LDC').props.onClick(); assert.equal(envelope, '123');
  button(f, '前往官网发红包').props.onClick(); assert.deepEqual(opened, ['https://credit.linux.do/trade', 'Credit 交易']);
  button(f, '已领红包').props.onClick(); await settlePage(); assert.equal(f.reads(), 1);
  assert.equal(f.wire.at(-1).body, '{"page":1,"page_size":20,"type":"received"}');
  button(f, '红包流水').props.onClick(); await settlePage(); f.draw(); assert.match(f.labels(), /\+1.20 LDC/);
  assert.equal(f.wire.at(-1).body, '{"page":1,"page_size":20,"types":["red_envelope_send","red_envelope_receive","red_envelope_refund"]}');
  assert.equal(f.posts(), 0);
});

test('history immediately clears private rows on hide and failure after resume remains actionable rather than fake empty', async t => {
  const f = managed(t, 'CreditHistoryPage'); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : history();
  f.mount(); await settlePage(); assert.equal(f.page.envelopes.length, 1); f.hide();
  assert.equal(f.page.envelopes.length, 0); assert.equal(f.page.transactions.length, 0);
  f.control.reply = () => creditJson({}, 503); f.show(); await settlePage();
  assert.equal(f.page.checking, false); assert.equal(f.page.loading, false); assert.ok(f.page.error);
  f.draw(); assert.doesNotMatch(f.labels(), /暂无记录/);
  assert.equal(button(f, '已领红包').props.enabled, false);
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : history();
  button(f, '重试').props.onClick(); await settlePage(); assert.equal(f.page.envelopes.length, 1); assert.equal(f.page.error, '');
});

test('history pagination retry preserves verified rows, repeats only failed page and never re-verifies or claims', async t => {
  const f = managed(t, 'CreditHistoryPage'); await f.seed(); let failed = true;
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) :
    JSON.parse(req.body).page === 2 && failed ? creditJson({}, 503) : history(JSON.parse(req.body).page, 40);
  f.mount(); await settlePage(); button(f, '加载更多').props.onClick(); await settlePage();
  assert.equal(f.page.envelopes.length, 1); assert.ok(f.page.error); failed = false;
  button(f, '重试').props.onClick(); await settlePage();
  assert.equal(f.page.envelopes.length, 2); assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 3);
  assert.equal(f.wire.at(-1).body, '{"page":2,"page_size":20,"type":"sent"}'); assert.equal(f.posts(), 0);
});

test('history revocation during a held list immediately settles loading and rejects late previous-account rows', async t => {
  const f = managed(t, 'CreditHistoryPage'); await f.seed(); const held = creditDeferred();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : held.promise;
  f.mount(); await settlePage(); assert.equal(f.page.loading, true); f.Context.publish(205, 'Bob', () => true);
  assert.equal(f.page.loading, false); assert.equal(f.page.checking, false); assert.equal(f.page.envelopes.length, 0);
  held.resolve(history()); await settlePage(); assert.equal(f.page.envelopes.length, 0); assert.equal(f.reads(), 1);
  f.draw(); assert.doesNotMatch(f.labels(), /暂无记录/); assert.match(f.labels(), /账号.*变化|当前.*账号|验证/);
});
