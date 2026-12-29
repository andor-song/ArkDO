import assert from 'node:assert/strict';
import test from 'node:test';
import { creditPageFixture, creditUser, creditOk, creditFailure, creditEnvelope, deferredCredit, flushCredit } from './helpers/credit-page-vm.mjs';

test('Credit keeps a verified stale balance when the Cookie hint is absent', () => {
  const f = creditPageFixture('LdcCreditPage', { cookie: false });
  f.Session.setCachedInfo(creditUser()); f.Session.invalidate(); f.mount();
  assert.equal(f.page.phase, f.phase.READY);
  assert.equal(f.page.info.username, 'alice'); assert.equal(f.page.infoStale, true);
  assert.equal(f.page.hostActive, true);
});

test('Cookie appearance alone never completes Credit OAuth or saves it as verified', async () => {
  const wait = deferredCredit(), f = creditPageFixture('LdcCreditPage', { userInfo: () => wait.promise });
  f.mount(); f.page.beginLogin(); f.page.settleLoginIfSessionExists();
  assert.equal(f.page.phase, f.phase.LOGGING_IN); assert.equal(f.saves(), 0); assert.equal(f.reads(), 0);
  f.page.onHostReady(); await flushCredit();
  assert.equal(f.page.phase, f.phase.LOGGING_IN); assert.equal(f.statsReads(), 0);
  wait.resolve(creditOk(creditUser())); await flushCredit();
  assert.equal(f.page.phase, f.phase.READY); assert.equal(f.saves(), 1); assert.equal(f.statsReads(), 1);
  assert.equal(f.timers.size, 0);
});

test('Credit OAuth verification challenge does not become login success or logout', async () => {
  const f = creditPageFixture('LdcCreditPage', { userInfo: () => creditFailure(401, true) });
  f.Session.setCachedInfo(creditUser()); f.mount(); f.page.beginLogin(); f.page.onHostReady(); await flushCredit();
  assert.equal(f.page.phase, f.phase.LOGGING_IN); assert.equal(f.saves(), 0);
  assert.equal(f.Session.getVerifiedUsername(), 'alice'); assert.equal(f.statsReads(), 0);
  assert.match(f.page.errorMessage, /验证/);
});

test('opening Credit before authorization keeps the login page interactive through a 401 and verifies the return', async () => {
  let result = creditFailure(401);
  const f = creditPageFixture('LdcCreditPage', { cookie: false, userInfo: () => result });
  f.page.startLogin = true;
  f.mount(); f.ready(); await flushCredit();
  assert.equal(f.page.phase, f.phase.LOGGING_IN);
  assert.equal(f.Session.getVerifiedUsername(), '');
  assert.equal(f.saves(), 0);
  assert.equal(f.timers.size, 1);
  f.nodes.length = 0; f.page.build();
  const host = f.nodes.find(n => n.name === 'LdcCreditWebHost').args[0];
  assert.equal(host.interactive, true);
  host.onPageStarted();
  result = creditOk(creditUser('bob'));
  host.onReady(); await flushCredit();
  assert.equal(f.page.phase, f.phase.READY);
  assert.equal(f.Session.getVerifiedUsername(), 'bob');
  assert.equal(f.saves(), 1);
  assert.equal(f.timers.size, 0);
});

test('a stale Credit identity is cleared while login remains cancellable on repeated unauthorized checks', async () => {
  const f = creditPageFixture('LdcCreditPage', { userInfo: () => creditFailure(401) });
  f.Session.setCachedInfo(creditUser());
  f.mount(); f.page.beginLogin(); f.ready(); await flushCredit();
  assert.equal(f.Session.getVerifiedUsername(), '');
  assert.equal(f.page.info, undefined);
  assert.equal(f.page.phase, f.phase.LOGGING_IN);
  const version = f.Session.getVersion();
  [...f.timers.values()][0].fn(); await flushCredit();
  assert.equal(f.reads(), 2);
  assert.equal(f.Session.getVersion(), version);
  f.page.cancelLogin();
  assert.equal(f.page.phase, f.phase.ANON);
  assert.equal(f.timers.size, 0);
  assert.equal(f.saves(), 0);
});

test('Credit 401 without a challenge clears identity, but transport failure preserves a stale balance', async () => {
  for (const status of [401, 503]) {
    const f = creditPageFixture('LdcCreditPage', { userInfo: () => creditFailure(status) });
    f.Session.setCachedInfo(creditUser()); f.mount(); f.page.onHostReady(); await flushCredit();
    assert.equal(f.page.phase, status === 401 ? f.phase.ANON : f.phase.READY);
    assert.equal(f.Session.getVerifiedUsername(), status === 401 ? '' : 'alice');
    if (status !== 401) { assert.equal(f.page.infoStale, true); assert.match(f.page.errorMessage, /重试/); }
    assert.equal(f.statsReads(), 0);
  }
});

test('failed daily statistics are independently retryable and never shown as a successful zero', async () => {
  let result = creditFailure(); const f = creditPageFixture('LdcCreditPage', { stats: () => result });
  f.mount(); f.page.onHostReady(); await flushCredit();
  assert.equal(f.page.phase, f.phase.READY); assert.ok(f.page.dailyError.length > 0);
  f.nodes.length = 0; f.page.DailyCard();
  assert.doesNotMatch(f.labels(), /最近没有获取记录|共 \+0/);
  const retry = f.nodes.find(n => n.name === 'Button' && String(n.args[0]).includes('重试统计'));
  assert.ok(retry, 'a daily-stat failure has its own retry button');
  result = creditOk([{ date: '2026-12-22', income: '1.20', expense: '0' }]);
  retry.props.onClick(); await flushCredit();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 2); assert.equal(f.page.dailyError, '');
  assert.equal(f.page.dailyStats[0].income, '1.20');
});

test('a failed daily refresh retains the previous rows and labels them stale', async () => {
  let result = creditOk([{ date: '2026-12-22', income: '1.20', expense: '0' }]);
  const f = creditPageFixture('LdcCreditPage', { stats: () => result }); f.mount(); f.page.onHostReady(); await flushCredit();
  result = creditFailure(); f.page.retryDailyStats(); await flushCredit();
  assert.equal(f.page.dailyStats[0].income, '1.20'); assert.ok(f.page.dailyError.length > 0);
  f.nodes.length = 0; f.page.DailyCard(); assert.match(f.labels(), /上次|未更新/); assert.doesNotMatch(f.labels(), /共 \+/);
});

test('balance invalidation during Credit verification cannot restore a stale balance or strand loading', async () => {
  const wait = deferredCredit(), f = creditPageFixture('LdcCreditPage', { userInfo: () => wait.promise });
  f.Session.setCachedInfo(creditUser()); f.mount(); f.page.onHostReady(); f.Session.invalidate();
  wait.resolve(creditOk(creditUser('alice', '1'))); await flushCredit();
  assert.equal(f.Session.getCachedInfo().availableBalance, '10.00'); assert.equal(f.page.infoStale, true);
  assert.equal(f.page.isLoading, false); assert.equal(f.page.phase, f.phase.READY); assert.equal(f.statsReads(), 0);
  assert.match(f.page.errorMessage, /状态.*变化|刷新/);
});

test('late daily data and late 401 cannot overwrite a newer Credit account', async () => {
  for (const result of [creditOk([{ date: '2026-12-22', income: '99', expense: '0' }]), creditFailure(401)]) {
    const wait = deferredCredit(), f = creditPageFixture('LdcCreditPage', { stats: () => wait.promise });
    f.mount(); f.page.onHostReady(); await flushCredit(); f.Session.setCachedInfo(creditUser('bob'));
    wait.resolve(result); await flushCredit();
    assert.equal(f.Session.getVerifiedUsername(), 'bob'); assert.equal(f.page.dailyStats.length, 0);
    assert.equal(f.page.dailyLoading, false); assert.equal(f.page.info.username, 'bob');
  }
});

test('canceling OAuth restores only verified cached state, never Cookie-authenticated state', () => {
  const f = creditPageFixture(); f.mount(); f.page.beginLogin(); f.page.cancelLogin();
  assert.notEqual(f.page.phase, f.phase.READY); assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.saves(), 0);
  assert.equal(f.timers.size, 0);
});

for (const [status, challenge, label] of [
  [401, false, '登录 Credit'], [503, false, '重新加载'], [403, true, '完成访问验证']
]) test(`envelope ${status} recovery survives status ticks and its real ${label} button still works`, async () => {
  let result = creditFailure(status, challenge);
  const f = creditPageFixture('RedEnvelopePage', { userInfo: () => result }); f.page.envelopeId = '123';
  f.mount(); f.ready(); await flushCredit();
  const error = f.page.message, phase = f.page.phase;
  const tick = [...f.timers.values()].find(timer => timer.ms === 1000);
  assert.ok(tick, 'the local expiry clock is running');
  tick.fn(); tick.fn(); await flushCredit();
  assert.equal(f.page.phase, phase, 'the expiry clock must not reset identity recovery');
  assert.equal(f.page.message, error); assert.equal(f.page.needsVerification, challenge);
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 0); assert.equal(f.posts(), 0);
  f.nodes.length = 0; f.page.build();
  const action = f.nodes.find(node => node.name === 'Button' && node.args[0] === label);
  assert.ok(action, 'the actionable recovery button remains rendered after clock ticks');
  assert.equal(action.props.enabled, true);
  result = creditOk(creditUser()); action.props.onClick();
  if (status !== 503) {
    assert.equal(f.page.interactive, true, 'login and challenge actions open the interactive host');
    assert.match(f.page.navTarget, /^https:\/\/credit\.linux\.do\/home\?/);
    f.ready();
  }
  await flushCredit();
  assert.equal(f.reads(), 2); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
  assert.equal(f.page.phase, 'ready'); assert.equal(f.page.interactive, false);
  f.page.aboutToDisappear(); assert.equal(f.timers.size, 0);
});

test('the envelope status clock still expires a ready envelope without any network or claim', async () => {
  let now = Date.parse('2026-12-23T00:00:00Z');
  const envelope = { ...creditEnvelope(), expiresAt: new Date(now + 500).toISOString() };
  const f = creditPageFixture('RedEnvelopePage', { detail: () => creditOk({ envelope, claims: [] }) });
  f.context.Date = class extends Date { static now() { return now; } };
  f.page.envelopeId = '123'; f.mount(); f.ready(); await flushCredit();
  assert.equal(f.page.status, 'active');
  now += 1000; [...f.timers.values()].find(timer => timer.ms === 1000).fn();
  assert.equal(f.page.status, 'expired');
  f.nodes.length = 0; f.page.build();
  const action = f.nodes.find(node => node.name === 'Button' && node.args[0] === '已过期');
  assert.ok(action); assert.equal(action.props.enabled, false);
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
  f.page.aboutToDisappear();
});

for (const [status, challenge] of [[401, false], [503, false], [403, true]]) {
  test(`history ${status} verification failure remains actionable after real tab callbacks`, async () => {
    let result = creditFailure(status, challenge), loginClicks = 0;
    const f = creditPageFixture('CreditHistoryPage', { userInfo: () => result });
    f.page.onLogin = () => { loginClicks++; };
    f.mount(); f.ready(); await flushCredit();
    const error = f.page.error;
    assert.ok(error); assert.equal(f.page.needsLogin, status === 401); assert.equal(f.page.needsVerification, challenge);
    for (const label of ['已领红包', '红包流水', '已发红包']) {
      f.nodes.length = 0; f.page.build();
      const tab = f.nodes.find(node => node.name === 'Button' && node.args[0] === label);
      assert.ok(tab); tab.props.onClick(); await flushCredit();
      assert.equal(f.page.error, error, 'a tab cannot turn failed verification into an empty successful list');
      assert.equal(f.page.needsLogin, status === 401); assert.equal(f.page.needsVerification, challenge);
      assert.equal(tab.props.enabled, false, 'private-list tabs communicate that verification is required');
      assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 0); assert.equal(f.posts(), 0);
      f.nodes.length = 0; f.page.build(); assert.doesNotMatch(f.labels(), /暂无记录/);
    }
    const recoveryLabel = status === 401 || challenge ? '登录 / 完成验证' : '重试';
    const recovery = f.nodes.find(node => node.name === 'Button' && node.args[0] === recoveryLabel);
    assert.ok(recovery, 'tab clicks retain the rendered recovery action');
    result = creditOk(creditUser()); recovery.props.onClick();
    if (status === 401 || challenge) {
      assert.equal(loginClicks, 1); f.hide(); f.show();
    }
    await flushCredit();
    assert.equal(f.reads(), 2); assert.equal(f.historyReads(), 1); assert.equal(f.page.error, '');
    f.nodes.length = 0; f.page.build();
    const tab = f.nodes.find(node => node.name === 'Button' && node.args[0] === '已领红包');
    assert.equal(tab.props.enabled, true); tab.props.onClick(); await flushCredit();
    assert.equal(f.page.tab, 'received'); assert.equal(f.historyReads(), 2); assert.equal(f.posts(), 0);
    f.page.aboutToDisappear();
  });
}

test('verified history owners can switch tabs after a list transport error without re-verifying', async () => {
  let result = creditFailure(503);
  const f = creditPageFixture('CreditHistoryPage', { history: () => result });
  f.mount(); f.ready(); await flushCredit(); assert.ok(f.page.error);
  f.nodes.length = 0; f.page.build();
  const tab = f.nodes.find(node => node.name === 'Button' && node.args[0] === '红包流水');
  assert.notEqual(tab.props.enabled, false);
  result = creditOk({ envelopes: [], transactions: [], page: 1, pageSize: 20, total: 0 });
  tab.props.onClick(); await flushCredit();
  assert.equal(f.page.tab, 'transactions'); assert.equal(f.page.error, '');
  assert.equal(f.reads(), 1); assert.equal(f.historyReads(), 2); assert.equal(f.posts(), 0);
  f.page.aboutToDisappear();
});

test('disabled official envelopes show guidance instead of retry, issue or empty state; refresh recovers', async () => {
  let result = creditFailure(403);
  result.error.userReason = '红包功能未启用';
  const f = creditPageFixture('CreditHistoryPage', { history: () => result });
  const render = () => { f.nodes.length = 0; f.page.build(); return f.nodes.map(n => n.args[0]); };
  f.mount(); f.ready(); await flushCredit();
  const labels = render();
  assert.ok(labels.includes('红包功能未启用'));
  assert.equal(f.nodes.find(n => n.name === 'Scroll').props.align, 'Top');
  assert.ok(labels.some(label => typeof label === 'string' && label.includes('积分乐园')));
  for (const label of ['重试', '前往官网发红包', '暂无记录']) assert.ok(!labels.includes(label));
  result = creditOk({ envelopes: [], transactions: [], page: 1, pageSize: 20, total: 0 });
  f.nodes.find(n => n.args[0] === '刷新').props.onClick(); await flushCredit();
  const recovered = render();
  assert.ok(!recovered.includes('红包功能未启用'));
  assert.ok(recovered.includes('暂无记录'));
  assert.ok(recovered.indexOf('前往官网发红包') > recovered.indexOf('暂无记录'));
  assert.equal(f.posts(), 0); f.page.aboutToDisappear();
});

test('reselecting the visible history tab never requests a page; a disabled tab does not block transactions', async () => {
  const pages = [];
  const f = creditPageFixture('CreditHistoryPage', { history: (tab, page) => {
    pages.push([tab, page]);
    if (tab !== 'transactions') {
      const failure = creditFailure(403); failure.error.userReason = '红包功能未启用'; return failure;
    }
    return creditOk({ envelopes: [], transactions: [{ id: '1', type: 'red_envelope_receive', amount: '125.00',
      status: 'success', orderNo: 'A'.repeat(60), createdAt: '', tradeTime: '' }], page, pageSize: 1, total: 2 });
  } });
  f.mount(); f.ready(); await flushCredit();
  const click = async label => {
    f.nodes.length = 0; f.page.build();
    f.nodes.find(n => n.name === 'Button' && n.args[0] === label).props.onClick(); await flushCredit();
  };
  await click('已发红包');
  assert.equal(f.page.recordsScroller.offset, undefined);
  await click('红包流水');
  assert.equal(f.page.recordsScroller.offset.yOffset, 0);
  f.page.recordsScroller.offset = { yOffset: 90 };
  await click('红包流水');
  assert.equal(f.page.recordsScroller.offset.yOffset, 90);
  assert.deepEqual(pages, [['sent', 1], ['transactions', 1]]);
  assert.ok(!f.nodes.some(n => n.args[0] === '红包功能未启用'));
  assert.ok(f.nodes.some(n => n.args[0] === '+125.00 LDC'));
  await click('加载更多'); assert.deepEqual(pages.at(-1), ['transactions', 2]);
  assert.equal(f.posts(), 0); f.page.aboutToDisappear();
});

test('the single refresh control sits next to the Credit balance label, including for cached balances', async () => {
  const f = creditPageFixture('LdcCreditPage');
  f.Session.setCachedInfo(creditUser()); f.Session.invalidate(); f.mount();
  assert.equal(f.page.infoStale, true);
  assert.ok(f.labels().includes('余额待刷新'));
  f.ready(); await flushCredit();
  f.nodes.length = 0; f.page.build();
  const controls = f.nodes.filter(n => n.args[0] === '刷新余额');
  assert.equal(controls.length, 1);
  assert.equal(controls[0].parent.name, 'Row');
  assert.ok(f.nodes.some(n => n.args[0] === '可用余额' && n.parent === controls[0].parent));
  assert.ok(controls[0].props.height >= 44);
  f.page.aboutToDisappear();
});

test('login and verification keep priority over the disabled-envelope reason', async () => {
  for (const challenge of [false, true]) {
    const result = creditFailure(challenge ? 403 : 401, challenge);
    result.notLoggedIn = !challenge; result.error.userReason = '红包功能未启用';
    const f = creditPageFixture('CreditHistoryPage', { history: () => result });
    f.mount(); f.ready(); await flushCredit();
    f.nodes.length = 0; f.page.build();
    assert.ok(!f.labels().includes('红包功能未启用'));
    assert.ok(f.nodes.some(n => n.name === 'Button' && n.args[0] === '登录 / 完成验证'));
    assert.equal(f.posts(), 0); f.page.aboutToDisappear();
  }
});
