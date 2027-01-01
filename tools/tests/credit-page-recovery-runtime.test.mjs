import assert from 'node:assert/strict';
import test from 'node:test';
import { settlePage, rawEnvelope } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';
import { managedCreditPage as fixture, cachedCreditUser, creditButton, clickCredit,
  creditDetail, creditHistory, creditOrders, creditDaily, creditChallenge } from './helpers/native-credit-scenarios.mjs';

const dailyRow = { date: '2026-12-22', income: '1.20', expense: '0' };
const expiredReply = () => creditJson({}, 200, { 'set-cookie': 'linux_do_credit_session_id=; Path=/; Max-Age=0; Secure' });
const sampleHistory = (id = '123') => creditHistory([{ ...rawEnvelope(id), greeting: `记录 ${id}`,
  created_at: '2026-12-22T01:02:03Z' }], 1, 30);

test('daily refresh: explicit session expiry on 200 clears the balance and previously loaded private stats', async t => {
  const f = fixture(t); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : creditDaily([dailyRow]);
  f.mount(); await settlePage(); assert.equal(f.page.dailyStats.length, 1);
  f.control.reply = expiredReply; f.page.retryDailyStats(); await settlePage(); f.draw();
  assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.page.info, undefined);
  assert.equal(f.page.dailyStats.length, 0); assert.equal(f.page.dailyLoading, false);
  assert.match(f.labels(), /登录已失效/); assert.doesNotMatch(f.labels(), /1\.20|123456789/);
  assert.equal(f.login(), undefined); assert.equal(f.statsReads(), 2); assert.equal(f.posts(), 0);
});

for (const tab of ['已发红包', '已领红包', '红包流水']) {
  test(`${tab}: a 200 that ends the Credit session clears old rows and disables further reads`, async t => {
    const f = fixture(t, 'CreditHistoryPage'); await f.seed();
    f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) :
      req.url.endsWith('/transactions') ? creditOrders([{ id: '300', order_no: 'private-order',
        type: 'red_envelope_receive', amount: '3.45', status: 'success', created_at: '2026-12-22T01:02:03Z' }], 1, 30) : sampleHistory();
    f.mount(); await settlePage(); await clickCredit(f, tab); f.draw();
    assert.match(f.labels(), /记录 123|private-order/);
    const more = creditButton(f, '加载更多').props.onClick;
    f.control.reply = expiredReply; more(); await settlePage(); f.draw();
    assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.page.needsLogin, true);
    assert.equal(f.page.hasVerifiedOwner, false); assert.equal(f.page.loading, false);
    assert.doesNotMatch(f.labels(), /记录 123|private-order|暂无记录/); creditButton(f, '登录 / 完成验证');
    const count = f.wire.length; more(); await settlePage(); assert.equal(f.wire.length, count);
    assert.equal(f.posts(), 0); assert.equal(f.Context.get().username, 'Alice');
  });
}

for (const expired of ['401', 'ended on 200']) {
  test(`late ${expired} in a previous tab retires the same Credit session, not just the old list`, async t => {
    const f = fixture(t, 'CreditHistoryPage'), old = creditDeferred(), current = creditDeferred(); await f.seed();
    f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) :
      JSON.parse(req.body).type === 'sent' ? old.promise : current.promise;
    f.mount(); await settlePage(); await clickCredit(f, '已领红包');
    assert.equal(f.historyReads(), 2); old.resolve(expired === '401' ? creditJson({}, 401) : expiredReply());
    await settlePage(); current.resolve(sampleHistory()); await settlePage();
    assert.equal(f.page.loading, false); assert.equal(f.page.needsLogin, true);
    assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.page.hasVerifiedOwner, false);
    creditButton(f, '登录 / 完成验证'); assert.doesNotMatch(f.labels(), /记录 123/);
    assert.equal(f.historyReads(), 2); assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
  });
}

for (const action of ['more', 'row', 'trade', 'retry']) {
  test(`history ${action} from a discarded tab cannot act on the next list`, async t => {
    const f = fixture(t, 'CreditHistoryPage'), events = []; await f.seed();
    f.page.onOpenEnvelope = id => events.push(id); f.page.onOpenWeb = url => events.push(url);
    f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) :
      JSON.parse(req.body).type === 'sent' ? (action === 'retry' ? creditJson({}, 503) : sampleHistory()) : sampleHistory('456');
    f.mount(); await settlePage(); f.draw();
    const tap = action === 'row' ? f.nodes.find(n => n.props.accessibilityText?.startsWith('查看红包详情')).props.onClick :
      creditButton(f, { more: '加载更多', trade: '前往官网发红包', retry: '重试' }[action]).props.onClick;
    await clickCredit(f, '已领红包'); const count = f.wire.length; tap(); await settlePage();
    assert.deepEqual(events, []); assert.equal(f.wire.length, count); assert.equal(f.page.error, '');
    f.draw(); assert.match(f.labels(), /记录 456/);
  });
}

test('same-session late revocation clears an already settled newer tab, even when no read is in flight', async t => {
  const f = fixture(t, 'CreditHistoryPage'), old = creditDeferred(); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) :
    JSON.parse(req.body).type === 'sent' ? old.promise : sampleHistory('456');
  f.mount(); await settlePage(); await clickCredit(f, '已领红包'); f.draw(); assert.match(f.labels(), /记录 456/);
  old.resolve(expiredReply()); await settlePage(); f.draw();
  assert.doesNotMatch(f.labels(), /记录 456/); assert.equal(f.page.needsLogin, true);
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.historyReads(), 2);
});

test('returning to the original history tab does not revive its old row callback', async t => {
  const f = fixture(t, 'CreditHistoryPage'), events = []; await f.seed();
  f.page.onOpenEnvelope = id => events.push(id);
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : sampleHistory();
  f.mount(); await settlePage(); f.draw();
  const row = () => f.nodes.find(n => n.props.accessibilityText?.startsWith('查看红包详情')).props.onClick;
  const retired = row(); await clickCredit(f, '已领红包'); await clickCredit(f, '已发红包'); f.draw();
  retired(); assert.deepEqual(events, []); row()(); assert.deepEqual(events, ['123']);
  assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 3);
});

for (const name of ['LdcCreditPage', 'CreditHistoryPage', 'RedEnvelopePage']) {
  test(`${name}: switching forum accounts during an expiry notice preserves the new recovery message`, async t => {
    const f = fixture(t, name); await f.seed(); f.control.reply = () => creditJson({}, 401);
    t.after(f.context.LdcCreditEventBus.subscribe(() => f.Context.publish(205, 'Bob', () => true)));
    f.mount(); await settlePage(); f.draw(); assert.match(f.labels(), /论坛账号已变化/);
    assert.doesNotMatch(f.labels(), /登录已失效/); assert.equal(f.Context.get().username, 'Bob');
    assert.equal(f.reads(), 1); assert.equal(f.wire.length, 1);
  });
}

test('a verified forum context permits stale Credit display without a vault, never native authority', async t => {
  const f = fixture(t); f.Session.setCachedInfo(cachedCreditUser()); f.Session.invalidate(); f.mount(); await settlePage();
  assert.equal(f.page.info.username, 'Alice'); assert.equal(f.page.infoStale, true);
  f.draw(); assert.match(f.labels(), /10.00/); assert.match(f.labels(), /上次|尚未建立/);
  assert.equal(f.reads(), 0); assert.equal(f.statsReads(), 0); assert.equal(f.login(), undefined);
});

test('vault or cookie appearance alone never completes visible Credit login; explicit verification does', async t => {
  const held = creditDeferred(), f = fixture(t); f.page.startLogin = true; f.mount(); await settlePage();
  const login = f.login(); assert.ok(login); await f.seed();
  for (const timer of f.timers.values()) timer.fn(); await settlePage();
  assert.equal(f.reads(), 0); assert.equal(f.Session.getCachedInfo(), undefined);
  const normal = f.control.reply; f.control.reply = req => req.url.includes('user-info') ? held.promise : normal(req);
  const verification = login.onVerify('linux_do_credit_session_id=manual'); await settlePage();
  assert.equal(f.reads(), 1); assert.ok(f.login()); assert.equal(f.statsReads(), 0);
  held.resolve(creditJson(creditIdentity())); await verification; await settlePage();
  assert.equal(f.login(), undefined); assert.equal(f.Session.getVerifiedUsername(), 'Alice'); assert.equal(f.statsReads(), 1);
  assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'manual'); assert.equal(f.timers.size, 0);
});

test('a manual OAuth verification challenge neither completes login nor deletes cached identity', async t => {
  const f = fixture(t); f.Session.setCachedInfo(cachedCreditUser()); f.page.startLogin = true;
  f.control.reply = () => creditChallenge(401); f.mount(); await settlePage();
  await f.login().onVerify('linux_do_credit_session_id=challenged'); await settlePage();
  assert.ok(f.login()); assert.equal(f.Session.getVerifiedUsername(), 'Alice');
  assert.equal(f.statsReads(), 0); assert.match(f.page.errorMessage, /验证/);
  assert.equal(await f.vault('104').load(), undefined, 'unverified visible credential must not persist');
});

test('startLogin remains interactive through 401, rejects another identity and accepts the matching account', async t => {
  let result = creditJson({}, 401); const f = fixture(t); const normal = f.control.reply;
  f.control.reply = req => req.url.includes('user-info') ? result : normal(req); f.page.startLogin = true; f.mount(); await settlePage();
  await f.login().onVerify('linux_do_credit_session_id=first'); await settlePage();
  assert.ok(f.login()); assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.timers.size, 0);
  result = creditJson(creditIdentity('Bob')); await f.login().onVerify('linux_do_credit_session_id=wrong'); await settlePage();
  assert.ok(f.login()); assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(await f.vault('104').load(), undefined);
  result = creditJson(creditIdentity()); await f.login().onVerify('linux_do_credit_session_id=correct'); await settlePage();
  assert.equal(f.login(), undefined); assert.equal(f.Session.getVerifiedUsername(), 'Alice'); assert.equal(f.statsReads(), 1);
});

test('repeated manual unauthorized checks clear stale identity but leave login cancellable without polling', async t => {
  const f = fixture(t); f.Session.setCachedInfo(cachedCreditUser()); f.page.startLogin = true;
  f.control.reply = () => creditJson({}, 401); f.mount(); await settlePage();
  await f.login().onVerify('linux_do_credit_session_id=first'); await settlePage();
  assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.page.info, undefined); assert.ok(f.login());
  await f.login().onVerify('linux_do_credit_session_id=second'); await settlePage();
  assert.equal(f.reads(), 2); assert.equal(f.timers.size, 0);
  f.login().onCancel(); await settlePage(); assert.equal(f.login(), undefined);
  assert.equal(f.page.info, undefined); assert.equal(await f.vault('104').load(), undefined);
});

test('plain 401 clears Credit identity; transient 503 retains an explicitly stale cached balance', async t => {
  for (const status of [401, 503]) {
    const f = fixture(t); await f.seed(); f.Session.setCachedInfo(cachedCreditUser());
    f.control.reply = () => creditJson({}, status); f.mount(); await settlePage();
    assert.equal(f.Session.getVerifiedUsername(), status === 401 ? '' : 'Alice');
    if (status === 503) { assert.equal(f.page.infoStale, true); assert.match(f.page.errorMessage, /重试/);
      f.draw(); assert.match(f.labels(), /10.00/); assert.ok(await f.vault('104').load()); }
    else { assert.equal(f.page.info, undefined); assert.equal(await f.vault('104').load(), undefined); }
    assert.equal(f.statsReads(), 0);
  }
});

test('failed daily statistics have their own retry and never render a successful zero', async t => {
  let result = creditJson({}, 503); const f = fixture(t); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : result;
  f.mount(); await settlePage(); assert.ok(f.page.dailyError); f.draw();
  assert.doesNotMatch(f.labels(), /最近没有获取记录|共 \+0/);
  result = creditDaily([dailyRow]); await clickCredit(f, '重试统计');
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 2); assert.equal(f.page.dailyError, '');
  assert.equal(f.page.dailyStats[0].income, '1.20');
});

test('a failed statistics refresh preserves previous rows with a stale label', async t => {
  let result = creditDaily([dailyRow]); const f = fixture(t); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : result;
  f.mount(); await settlePage(); result = creditJson({}, 503); f.page.retryDailyStats(); await settlePage();
  assert.equal(f.page.dailyStats[0].income, '1.20'); assert.ok(f.page.dailyError); f.draw();
  assert.match(f.labels(), /上次|未更新/); assert.doesNotMatch(f.labels(), /共 \+/);
});

test('balance invalidation wins over held verification and leaves loading settled and refresh actionable', async t => {
  const held = creditDeferred(), f = fixture(t); await f.seed(); f.Session.setCachedInfo(cachedCreditUser());
  f.control.reply = () => held.promise; f.mount(); await settlePage(); f.Session.invalidate();
  held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getCachedInfo().availableBalance, '10.00'); assert.equal(f.page.infoStale, true);
  assert.equal(f.page.isLoading, false); assert.equal(f.statsReads(), 0); assert.match(f.page.errorMessage, /状态.*变化|刷新/);
  assert.equal(creditButton(f, '刷新余额').props.enabled, true);
});

for (const unauthorized of [false, true]) test(`late old-account daily ${unauthorized ? '401' : 'rows'} cannot overwrite a newly verified account`, async t => {
  const held = creditDeferred(), f = fixture(t); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : held.promise;
  f.mount(); await settlePage(); assert.equal(f.page.dailyLoading, true);
  f.Context.publish(205, 'Bob', () => true); await f.vault('205').save('{"sessionId":"bob-credit"}');
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity('Bob')) : creditDaily();
  f.hide(); f.show(); await settlePage(); assert.equal(f.Session.getVerifiedUsername(), 'Bob');
  held.resolve(unauthorized ? creditJson({}, 401) : creditDaily([{ ...dailyRow, income: '99' }])); await settlePage();
  assert.equal(f.Session.getVerifiedUsername(), 'Bob'); assert.equal(f.page.info.username, 'Bob');
  assert.equal(f.page.dailyStats.length, 0); assert.equal(f.page.dailyLoading, false);
  assert.equal(JSON.parse(await f.vault('205').load()).sessionId, 'bob-credit');
});

test('cancelled OAuth restores only owned cached display, never credentials or another account', async t => {
  for (const cached of [false, true]) {
    const f = fixture(t); if (cached) f.Session.setCachedInfo(cachedCreditUser());
    f.page.startLogin = true; f.mount(); await settlePage(); f.login().onCancel(); await settlePage();
    assert.equal(f.login(), undefined); assert.equal(f.Session.getVerifiedUsername(), cached ? 'Alice' : '');
    assert.equal(f.reads(), 0); assert.equal(f.statsReads(), 0); assert.equal(await f.vault('104').load(), undefined);
  }
});

for (const [status, challenge, label] of [[401, false, '登录 Credit'], [503, false, '重新加载'], [403, true, '完成访问验证']]) {
  test(`envelope ${status} recovery survives expiry ticks and its real ${label} control works`, async t => {
    const f = fixture(t, 'RedEnvelopePage'); await f.seed();
    f.control.reply = () => challenge ? creditChallenge() : creditJson({}, status); f.mount(); await settlePage();
    const message = f.page.message, phase = f.page.phase; assert.ok(message);
    const tick = [...f.timers.values()].find(timer => timer.ms === 1000); assert.ok(tick); tick.fn(); tick.fn(); await settlePage();
    assert.equal(f.page.message, message); assert.equal(f.page.phase, phase); assert.equal(f.page.needsVerification, challenge);
    assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 0); assert.equal(f.posts(), 0);
    const action = creditButton(f, label); assert.equal(action.props.enabled, true);
    f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : creditDetail();
    action.props.onClick(); await settlePage();
    if (status !== 503) { assert.ok(f.login()); assert.equal(f.reads(), 1);
      await f.login().onVerify('linux_do_credit_session_id=manual'); await settlePage(); }
    assert.equal(f.reads(), 2); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
    assert.equal(f.page.phase, 'ready'); assert.equal(f.login(), undefined);
  });
}

test('the local clock expires a ready envelope without any network request or claim', async t => {
  let now = Date.parse('2026-12-23T00:00:00Z'); const f = fixture(t, 'RedEnvelopePage'); await f.seed();
  f.context.Date = class extends Date { static now() { return now; } };
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) :
    creditDetail({ ...rawEnvelope(), expires_at: new Date(now + 500).toISOString() });
  f.mount(); await settlePage(); assert.equal(f.page.status, 'active');
  now += 1000; [...f.timers.values()].find(timer => timer.ms === 1000).fn();
  assert.equal(f.page.status, 'expired'); assert.equal(creditButton(f, '已过期').props.enabled, false);
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
});

for (const [status, challenge] of [[401, false], [503, false], [403, true]]) {
  test(`history ${status} verification remains actionable after real disabled tab callbacks`, async t => {
    const f = fixture(t, 'CreditHistoryPage'); await f.seed(); let logins = 0;
    f.page.onLogin = () => { logins++; }; f.control.reply = () => challenge ? creditChallenge() : creditJson({}, status);
    f.mount(); await settlePage(); const error = f.page.error; assert.ok(error);
    for (const label of ['已领红包', '红包流水', '已发红包']) {
      const tab = creditButton(f, label); assert.equal(tab.props.enabled, false); tab.props.onClick(); await settlePage();
      assert.equal(f.page.error, error); assert.equal(f.page.needsLogin, status === 401); assert.equal(f.page.needsVerification, challenge);
      assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 0); f.draw(); assert.doesNotMatch(f.labels(), /暂无记录/);
    }
    f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : creditHistory();
    await clickCredit(f, status === 401 || challenge ? '登录 / 完成验证' : '重试');
    if (status === 401 || challenge) {
      assert.equal(logins, 1); await f.seed(); f.hide(); f.show(); await settlePage();
    }
    assert.equal(f.reads(), 2); assert.equal(f.historyReads(), 1); assert.equal(f.page.error, '');
    assert.equal(creditButton(f, '已领红包').props.enabled, true); await clickCredit(f, '已领红包');
    assert.equal(f.page.tab, 'received'); assert.equal(f.historyReads(), 2); assert.equal(f.posts(), 0);
  });
}

test('verified history owners switch tabs after a transient list failure without re-verification', async t => {
  const f = fixture(t, 'CreditHistoryPage'); await f.seed(); let result = creditJson({}, 503);
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : result;
  f.mount(); await settlePage(); assert.ok(f.page.error); assert.equal(creditButton(f, '红包流水').props.enabled, true);
  result = creditOrders(); await clickCredit(f, '红包流水');
  assert.equal(f.page.tab, 'transactions'); assert.equal(f.page.error, '');
  assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 2); assert.equal(f.posts(), 0);
});

test('the exact disabled-feature response shows guidance; explicit refresh recovers', async t => {
  const f = fixture(t, 'CreditHistoryPage'); await f.seed(); let result = creditJson({ error_msg: '红包功能未启用' }, 403);
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : result;
  f.mount(); await settlePage(); f.draw(); assert.match(f.labels(), /红包功能未启用/); assert.match(f.labels(), /积分乐园/);
  assert.equal(f.nodes.find(n => n.name === 'Scroll').props.align, 'Top');
  for (const label of ['重试', '前往官网发红包', '暂无记录']) assert.equal(f.nodes.some(n => n.args[0] === label), false);
  result = creditHistory(); await clickCredit(f, '刷新'); f.draw();
  assert.doesNotMatch(f.labels(), /红包功能未启用/); assert.match(f.labels(), /暂无记录/);
  assert.ok(creditButton(f, '前往官网发红包')); assert.equal(f.posts(), 0);
});

test('reselecting the visible tab does not request or scroll; disabled envelopes do not block orders', async t => {
  const f = fixture(t, 'CreditHistoryPage'); await f.seed(); const pages = [];
  f.control.reply = req => {
    if (req.url.includes('user-info')) return creditJson(creditIdentity());
    const body = JSON.parse(req.body), orders = req.url.endsWith('/transactions'); pages.push([orders ? 'transactions' : body.type, body.page]);
    return orders ? creditOrders([{ id: String(body.page), order_no: 'A'.repeat(60), order_name: '红包',
      type: 'red_envelope_receive', amount: '125.00', status: 'success', created_at: '2026-12-22T01:02:03Z',
      trade_time: '2026-12-22T01:02:03Z' }], body.page, 21) : creditJson({ error_msg: '红包功能未启用' }, 403);
  };
  f.mount(); await settlePage(); await clickCredit(f, '已发红包'); assert.equal(f.page.recordsScroller.offset, undefined);
  await clickCredit(f, '红包流水'); assert.equal(f.page.recordsScroller.offset.yOffset, 0);
  f.page.recordsScroller.offset = { yOffset: 90 }; await clickCredit(f, '红包流水');
  assert.equal(f.page.recordsScroller.offset.yOffset, 90); assert.deepEqual(pages, [['sent', 1], ['transactions', 1]]);
  f.draw(); assert.doesNotMatch(f.labels(), /红包功能未启用/); assert.match(f.labels(), /\+125.00 LDC/);
  await clickCredit(f, '加载更多'); assert.deepEqual(pages.at(-1), ['transactions', 2]); assert.equal(f.posts(), 0);
});

test('one accessible refresh button sits beside the balance label, including stale cached display', async t => {
  const f = fixture(t); f.Session.setCachedInfo(cachedCreditUser()); f.Session.invalidate(); f.mount(); await settlePage(); f.draw();
  assert.equal(f.page.infoStale, true); assert.match(f.labels(), /10.00/);
  const controls = f.nodes.filter(n => n.name === 'Button' && n.args[0] === '刷新余额'); assert.equal(controls.length, 1);
  const refresh = controls[0]; assert.equal(refresh.parent.name, 'Row');
  assert.ok(f.nodes.some(n => n.args[0] === '可用余额' && n.parent === refresh.parent)); assert.ok(refresh.props.height >= 44);
});

test('authentication and challenge take priority over a disabled-feature message in history', async t => {
  for (const challenge of [false, true]) {
    const f = fixture(t, 'CreditHistoryPage'); await f.seed();
    f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : challenge ?
      creditChallenge() : creditJson({ error_msg: '红包功能未启用' }, 401);
    f.mount(); await settlePage(); f.draw(); assert.doesNotMatch(f.labels(), /红包功能未启用/);
    assert.ok(creditButton(f, '登录 / 完成验证')); assert.equal(f.posts(), 0);
  }
});
