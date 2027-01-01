import assert from 'node:assert/strict';
import test from 'node:test';
import { settlePage, rawEnvelope } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';
import { managedCreditPage as fixture, cachedCreditUser, creditButton, creditDetail,
  creditHistory, creditChallenge } from './helpers/native-credit-scenarios.mjs';
import { readEts, lower, method, uiFixture } from './helpers/arkui-vm.mjs';

const pages = ['LdcCreditPage', 'RedEnvelopePage', 'CreditHistoryPage'];
const businessReads = f => f.statsReads() + f.detailReads() + f.historyReads();
for (const name of pages) {
  test(`${name}: a destination mounted in the background stays paused until foreground`, async t => {
    const f = fixture(t, name); await f.seed();
    f.appState.notifyForegroundChanged(false); f.mount(); await settlePage();
    assert.equal(f.reads(), 0); assert.equal(f.timers.size, 0);
    f.appState.notifyForegroundChanged(true); await settlePage(); assert.equal(f.reads(), 1);
    assert.equal(businessReads(f), 1); assert.equal(f.posts(), 0);
  });

  test(`${name}: destination shown and duplicate foreground coalesce into one native read`, async t => {
    const f = fixture(t, name); await f.seed(); f.mount(false); await settlePage();
    assert.equal(f.reads(), 0);
    assert.ok(f.nodes.find(n => n.name === 'NavDestination'));
    f.show(); await settlePage(); f.show(); f.appState.notifyForegroundChanged(true); await settlePage();
    assert.equal(f.reads(), 1); assert.equal(businessReads(f), 1); assert.equal(f.posts(), 0);
    f.draw(); assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost'), false);
  });

  test(`${name}: foreground and navigation resume only the visible instance, once in either order`, async t => {
    for (const foregroundFirst of [true, false]) {
      const f = fixture(t, name); await f.seed(); f.mount(); await settlePage();
      f.appState.notifyForegroundChanged(false); f.hide();
      f.appState.notifyForegroundChanged(true); await settlePage(); assert.equal(f.reads(), 1);
      f.appState.notifyForegroundChanged(false);
      if (foregroundFirst) { f.appState.notifyForegroundChanged(true); f.show(); }
      else { f.show(); f.appState.notifyForegroundChanged(true); }
      await settlePage(); f.show(); f.appState.notifyForegroundChanged(true); await settlePage();
      assert.equal(f.reads(), 2); assert.equal(businessReads(f), 2); assert.equal(f.posts(), 0);
      f.page.aboutToDisappear();
      f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); f.show(); await settlePage();
      assert.equal(f.reads(), 2); assert.equal(f.timers.size, 0); assert.ok(f.closed.every(Boolean));
    }
  });

  test(`${name}: hiding during user-info discards late 401 or identity and recovers only on show`, async t => {
    for (const response of [creditJson({}, 401), creditJson(creditIdentity('old'))]) {
      const held = creditDeferred(); let first = true;
      const f = fixture(t, name); await f.seed(); const normal = f.control.reply;
      f.control.reply = req => req.url.includes('user-info') && first ? (first = false, held.promise) : normal(req);
      f.Session.setCachedInfo(cachedCreditUser()); f.mount(); await settlePage();
      assert.equal(f.reads(), 1); f.hide(); assert.ok(f.closed.every(Boolean));
      held.resolve(response); await settlePage();
      assert.equal(f.Session.getVerifiedUsername(), 'Alice');
      assert.equal(f.Session.getCachedInfo().availableBalance, '10.00'); assert.equal(businessReads(f), 0);
      f.show(); await settlePage(); assert.equal(f.reads(), 2); assert.equal(businessReads(f), 1);
    }
  });

  test(`${name}: root search and image overlays suspend account reads through StorageProp watchers`, async t => {
    const f = fixture(t, name); await f.seed(); f.mount(); await settlePage();
    f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
    f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage();
    assert.equal(f.reads(), 1);
    f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); await settlePage(); assert.equal(f.reads(), 2);
    f.storage('IMAGE_VIEWER_VISIBLE_KEY', true);
    f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage(); assert.equal(f.reads(), 2);
    f.storage('IMAGE_VIEWER_VISIBLE_KEY', false); await settlePage(); assert.equal(f.reads(), 3);
  });
}

test('a search envelope is readable only while its own overlay is visible', async t => {
  const f = fixture(t, 'RedEnvelopePage'); await f.seed(); f.page.searchHost = true; f.mount(); await settlePage();
  assert.equal(f.reads(), 0);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true); await settlePage(); assert.equal(f.reads(), 1);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true);
  await settlePage(); assert.equal(f.reads(), 1); assert.equal(f.posts(), 0); assert.equal(f.timers.size, 0);
});

for (const name of ['LdcCreditPage', 'RedEnvelopePage']) test(`${name}: explicit login never polls and hide closes it without automatic reopen`, async t => {
  const f = fixture(t, name); await f.seed(); f.control.reply = () => creditJson({}, 401);
  f.mount(); await settlePage(); f.page.beginLogin(); const login = f.login(); assert.ok(login);
  const reads = f.reads();
  for (const timer of f.timers.values()) { assert.equal(name, 'RedEnvelopePage'); assert.equal(timer.ms, 1000); timer.fn(); }
  await settlePage(); assert.equal(f.reads(), reads, 'only manual verification can request identity');
  f.hide(); assert.equal(f.login(), undefined); assert.equal(f.timers.size, 0);
  await login.onVerify('linux_do_credit_session_id=late'); await settlePage(); assert.equal(f.reads(), reads);
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage(); assert.equal(f.reads(), reads);
  f.show(); await settlePage(); assert.equal(f.login(), undefined); assert.equal(f.reads(), reads);
  assert.equal(f.posts(), 0);
});

test('history invalidation during verification settles an actionable error, never a fake empty list', async t => {
  const held = creditDeferred(), f = fixture(t, 'CreditHistoryPage'); await f.seed();
  f.control.reply = () => held.promise; f.Session.setCachedInfo(cachedCreditUser()); f.mount(); await settlePage();
  f.Session.invalidate(); held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.page.checking, false); assert.match(f.page.error, /状态.*变化|刷新/); assert.equal(f.historyReads(), 0);
  f.draw(); assert.doesNotMatch(f.labels(), /暂无记录/); assert.equal(creditButton(f, '已领红包').props.enabled, false);
});

for (const action of ['重试', '刷新']) test(`history ${action} recovers after a cancelled list and failed resumed verification`, async t => {
  const held = creditDeferred(); let accounts = 0, lists = 0;
  const f = fixture(t, 'CreditHistoryPage'); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? (++accounts === 2 ? creditJson({}, 503) : creditJson(creditIdentity())) :
    ++lists === 1 ? held.promise : creditHistory();
  f.mount(); await settlePage(); assert.equal(f.page.loading, true);
  f.hide(); f.show(); await settlePage();
  assert.equal(f.page.checking, false); assert.equal(f.page.loading, false); assert.ok(f.page.error);
  held.resolve(creditHistory([{ ...rawEnvelope(), created_at: '2026-12-22T01:02:03Z' }])); await settlePage();
  assert.equal(f.page.envelopes.length, 0);
  creditButton(f, action).props.onClick(); await settlePage();
  assert.equal(f.reads(), 3); assert.equal(f.historyReads(), 2); assert.equal(f.page.loading, false); assert.equal(f.page.error, '');
});

test('history removes private rows immediately on hide, including when resume logs the account out', async t => {
  let reads = 0; const f = fixture(t, 'CreditHistoryPage'); await f.seed();
  f.control.reply = req => req.url.includes('user-info') ? (++reads === 1 ? creditJson(creditIdentity()) : creditJson({}, 401)) :
    creditHistory([{ ...rawEnvelope(), created_at: '2026-12-22T01:02:03Z' }]);
  f.mount(); await settlePage(); assert.equal(f.page.envelopes.length, 1);
  f.hide(); assert.equal(f.page.envelopes.length, 0); f.show(); await settlePage();
  assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.page.needsLogin, true);
  assert.equal(f.page.envelopes.length, 0); assert.equal(f.page.transactions.length, 0); assert.equal(f.page.loading, false);
});

test('a challenge-shaped 401 preserves the cached envelope owner and secured session', async t => {
  const f = fixture(t, 'RedEnvelopePage'); await f.seed(); f.Session.setCachedInfo(cachedCreditUser());
  f.control.reply = () => creditChallenge(401); f.mount(); await settlePage();
  assert.equal(f.Session.getVerifiedUsername(), 'Alice'); assert.equal(f.page.needsVerification, true);
  assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'saved-credit'); assert.equal(f.detailReads(), 0);
});

for (const success of [false, true]) test(`late claim ${success ? 'success' : 'failure'} after hide remains pending; resume only reconciles`, async t => {
  const held = creditDeferred(), f = fixture(t, 'RedEnvelopePage'); await f.seed(); f.mount(); await settlePage();
  const normal = f.control.reply; f.control.reply = req => req.url.endsWith('/claim') ? held.promise : normal(req);
  creditButton(f, '领取红包').props.onClick(); await settlePage(); assert.equal(f.posts(), 1);
  f.hide(); const details = f.detailReads();
  held.resolve(success ? creditJson({ error_msg: '', data: { red_envelope: rawEnvelope(), amount: '2.50' } }) : creditJson({}, 503));
  await settlePage(); assert.equal(f.detailReads(), details); assert.equal(f.Session.isCacheFresh(), false);
  assert.equal(f.Attempts.read('alice', '123').state, 'pending');
  f.show(); await settlePage(); assert.equal(f.detailReads(), details + 1); assert.equal(f.page.status, 'uncertain');
  creditButton(f, '查询领取结果').props.onClick(); await settlePage(); assert.equal(f.posts(), 1);
});

test('balance refresh renders loading, disables its actual control and coalesces duplicate taps', async t => {
  const held = creditDeferred(), f = fixture(t); await f.seed();
  f.Session.setCachedInfo(cachedCreditUser()); f.control.reply = () => held.promise; f.mount(); await settlePage();
  f.draw(); assert.match(f.labels(), /正在刷新余额/); const refresh = creditButton(f, '刷新余额'); assert.equal(refresh.props.enabled, false);
  refresh.props.onClick(); refresh.props.onClick(); await settlePage(); assert.equal(f.reads(), 1);
  f.control.reply = () => creditJson({ error_msg: '', data: [] }); held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(creditButton(f, '刷新余额').props.enabled, true); assert.equal(f.statsReads(), 1);
  assert.doesNotMatch(f.labels(), /正在刷新余额/);
});

test('root and search delegate to per-page destinations in their own stacks', () => {
  const f = uiFixture(); f.load('services/credit/RedEnvelopeLink'); f.load('navigation/AppRoutes');
  for (const name of pages) f.context[name] = f.component(name);
  const root = readEts('views/pages/RootTabPage'), search = readEts('views/components/SearchFlow');
  f.context.SEARCH_FLOW_RED_ENVELOPE = 'searchRedEnvelope'; f.context.SEARCH_FLOW_TOPIC_DETAIL = 'topic';
  for (const key of ['USER_PROFILE', 'ACTIVITY', 'BADGES', 'SOLVED', 'USER_HISTORY', 'FOLLOW_LIST']) f.context[`SEARCH_FLOW_${key}`] = key;
  for (const [source, routes] of [[root, ['redEnvelope', 'creditHistory', 'ldcCredit']], [search, ['searchRedEnvelope']]]) {
    const Page = f.run(`(() => { class Page {${lower(method(source, 'NavDestinationBuilder'))}} return Page; })()`), page = new Page();
    for (const name of routes) {
      f.nodes.length = 0; page.NavDestinationBuilder(name, name === 'ldcCredit' ? { startLogin: false } : { id: '123' });
      assert.equal(f.nodes.filter(n => n.name === 'NavDestination').length, 0);
      const node = f.nodes.find(n => pages.includes(n.name)); assert.ok(node);
      if (name === 'searchRedEnvelope') assert.equal(node.args[0].searchHost, true);
    }
  }
});
