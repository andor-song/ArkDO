import assert from 'node:assert/strict';
import test from 'node:test';
import { creditPageFixture, creditUser, creditOk, creditFailure, creditEnvelope, deferredCredit, flushCredit } from './helpers/credit-page-vm.mjs';
import { readEts, lower, method, uiFixture } from './helpers/arkui-vm.mjs';

const pages = ['LdcCreditPage', 'RedEnvelopePage', 'CreditHistoryPage'];
function fixture(name, options) {
  const f = creditPageFixture(name, options);
  f.page.envelopeId = '123';
  return f;
}
for (const name of pages) {
  test(`${name}: a destination mounted in the background stays paused until foreground`, async () => {
    const f = fixture(name); f.appState.notifyForegroundChanged(false); f.mount(); f.ready(); await flushCredit();
    assert.equal(f.reads(), 0); assert.equal(f.timers.size, 0);
    f.appState.notifyForegroundChanged(true); await flushCredit(); assert.equal(f.reads(), 1);
  });

  test(`${name}: host readiness, destination shown and duplicate foreground coalesce into one read`, async () => {
    const f = fixture(name); f.mount(false); f.ready(); await flushCredit();
    assert.equal(f.reads(), 0, 'a mounted but hidden destination must not verify an account');
    assert.ok(f.nodes.find(n => n.name === 'NavDestination'), 'the component owns its per-instance destination lifecycle');
    f.show(); await flushCredit(); f.show(); f.ready(); f.appState.notifyForegroundChanged(true); await flushCredit();
    assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
    assert.equal(f.statsReads() + f.detailReads() + f.historyReads(), 1);
  });

  test(`${name}: background and navigation events resume only the visible instance, once in either order`, async () => {
    for (const foregroundFirst of [true, false]) {
      const f = fixture(name); f.mount(); f.ready(); await flushCredit();
      const first = f.reads();
      f.appState.notifyForegroundChanged(false); f.hide();
      f.appState.notifyForegroundChanged(true); await flushCredit();
      assert.equal(f.reads(), first, 'app foreground cannot refresh a covered destination');
      f.appState.notifyForegroundChanged(false);
      if (foregroundFirst) { f.appState.notifyForegroundChanged(true); f.show(); }
      else { f.show(); f.appState.notifyForegroundChanged(true); }
      await flushCredit(); f.show(); f.appState.notifyForegroundChanged(true); await flushCredit();
      assert.equal(f.reads(), first + 1); assert.equal(f.posts(), 0);
      f.page.aboutToDisappear(); const afterDestroy = f.reads();
      f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); f.show(); await flushCredit();
      assert.equal(f.reads(), afterDestroy); assert.equal(f.timers.size, 0);
    }
  });

  test(`${name}: hiding during user-info discards even a late 401 and can recover on show`, async () => {
    for (const response of [creditFailure(401), creditOk(creditUser('old', '1'))]) {
      const pending = deferredCredit(); let first = true;
      const f = fixture(name, { userInfo: () => first ? (first = false, pending.promise) : creditOk(creditUser()) });
      f.Session.setCachedInfo(creditUser()); f.mount(); f.ready(); f.hide();
      pending.resolve(response); await flushCredit();
      assert.equal(f.Session.getVerifiedUsername(), 'alice'); assert.equal(f.Session.getCachedInfo().availableBalance, '10.00');
      assert.equal(f.statsReads() + f.detailReads() + f.historyReads(), 0);
      f.show(); await flushCredit(); assert.equal(f.reads(), 2);
      assert.equal(f.statsReads() + f.detailReads() + f.historyReads(), 1);
    }
  });

  test(`${name}: root search and image overlays suspend account reads through StorageProp watchers`, async () => {
    const f = fixture(name); f.mount(); f.ready(); await flushCredit();
    f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
    f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await flushCredit();
    assert.equal(f.reads(), 1);
    f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); await flushCredit(); assert.equal(f.reads(), 2);
    f.storage('IMAGE_VIEWER_VISIBLE_KEY', true);
    f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await flushCredit(); assert.equal(f.reads(), 2);
    f.storage('IMAGE_VIEWER_VISIBLE_KEY', false); await flushCredit(); assert.equal(f.reads(), 3);
  });
}

test('a red envelope in the search navigation is readable only while its own overlay is visible', async () => {
  const f = fixture('RedEnvelopePage'); f.page.searchHost = true; f.mount(); f.ready(); await flushCredit();
  assert.equal(f.reads(), 0);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true); await flushCredit(); assert.equal(f.reads(), 1);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true);
  await flushCredit(); assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
});

for (const name of ['LdcCreditPage', 'RedEnvelopePage']) test(`${name}: hidden login polling pauses and foreground never renews its retry budget`, async () => {
  const f = fixture(name, { userInfo: () => creditFailure(401, true) }); f.mount();
  const interval = name === 'LdcCreditPage' ? 1000 : 2000;
  f.page.beginLogin(); f.ready(); await flushCredit(); assert.ok([...f.timers.values()].some(t => t.ms === interval));
  const pollKey = name === 'LdcCreditPage' ? 'loginPollCount' : 'loginPolls';
  f.page[pollKey] = 89; f.hide(); assert.equal(f.timers.size, 0);
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await flushCredit();
  assert.equal(f.timers.size, 0); f.show(); await flushCredit(); assert.equal(f.page[pollKey], 89);
  assert.ok([...f.timers.values()].some(t => t.ms === interval));
  f.page[pollKey] = name === 'LdcCreditPage' ? 180 : 90;
  f.hide(); f.show(); await flushCredit();
  assert.equal([...f.timers.values()].some(t => t.ms === interval), false);
  f.page.aboutToDisappear(); assert.equal(f.timers.size, 0);
});

test('history invalidation during verification settles an actionable error instead of a fake empty list', async () => {
  const pending = deferredCredit(), f = fixture('CreditHistoryPage', { userInfo: () => pending.promise });
  f.Session.setCachedInfo(creditUser()); f.mount(); f.ready(); f.Session.invalidate();
  pending.resolve(creditOk(creditUser('alice', '1'))); await flushCredit();
  assert.equal(f.page.checking, false); assert.match(f.page.error, /状态.*变化|刷新/); assert.equal(f.historyReads(), 0);
  f.nodes.length = 0; f.page.build(); assert.doesNotMatch(f.labels(), /暂无记录/);
});

for (const action of ['retry', 'refresh']) test(`history can ${action} after pausing an in-flight list and failing resumed verification`, async () => {
  const pending = deferredCredit(); let accountReads = 0, listReads = 0;
  const empty = { envelopes: [], transactions: [], page: 1, pageSize: 20, total: 0 };
  const f = fixture('CreditHistoryPage', {
    userInfo: () => ++accountReads === 2 ? creditFailure(503) : creditOk(creditUser()),
    history: () => ++listReads === 1 ? pending.promise : creditOk(empty)
  });
  f.mount(); f.ready(); await flushCredit(); assert.equal(f.page.loading, true);
  f.hide(); f.show(); await flushCredit();
  assert.equal(f.page.checking, false); assert.equal(f.page.loading, false, 'discarded list loading must not lock recovery');
  assert.ok(f.page.error); assert.equal(f.page.envelopes.length, 0);
  pending.resolve(creditOk({ ...empty, envelopes: [{ envelope: creditEnvelope(), createdAt: '' }], total: 1 }));
  await flushCredit(); assert.equal(f.page.envelopes.length, 0, 'late hidden-account rows must remain discarded');
  f.page[action](); await flushCredit();
  assert.equal(f.reads(), 3); assert.equal(f.historyReads(), 2); assert.equal(f.page.loading, false); assert.equal(f.page.error, '');
});

test('history removes old private rows on resume even when re-verification logs the account out', async () => {
  let accountReads = 0;
  const f = fixture('CreditHistoryPage', {
    userInfo: () => ++accountReads === 1 ? creditOk(creditUser()) : creditFailure(401),
    history: () => creditOk({ envelopes: [{ envelope: creditEnvelope(), createdAt: '' }], transactions: [], page: 1, pageSize: 20, total: 1 })
  });
  f.mount(); f.ready(); await flushCredit(); assert.equal(f.page.envelopes.length, 1);
  f.hide(); f.show(); await flushCredit();
  assert.equal(f.Session.getVerifiedUsername(), ''); assert.equal(f.page.needsLogin, true);
  assert.equal(f.page.envelopes.length, 0, 'logged-out owner records must not remain in rendered page state');
  assert.equal(f.page.transactions.length, 0); assert.equal(f.page.loading, false); assert.equal(f.posts(), 0);
});

test('challenge-shaped 401 without the convenience error flag never logs out a verified envelope owner', async () => {
  const result = creditFailure(401); result.challengeState = 'required';
  const f = fixture('RedEnvelopePage', { userInfo: () => result }); f.Session.setCachedInfo(creditUser());
  f.mount(); f.ready(); await flushCredit(); assert.equal(f.Session.getVerifiedUsername(), 'alice');
});

for (const success of [false, true]) test(`late ${success ? 'successful' : 'ambiguous'} claim while hidden remains durable and show only queries`, async () => {
  const pending = deferredCredit(), f = fixture('RedEnvelopePage', { claim: () => pending.promise });
  f.mount(); f.ready(); await flushCredit(); f.page.performAction(); await flushCredit(); assert.equal(f.posts(), 1);
  f.hide(); const reads = f.detailReads(); f.Session.setCachedInfo(creditUser());
  pending.resolve(success ? creditOk({ envelope: creditEnvelope(), amount: '2.50' }) : creditFailure()); await flushCredit();
  assert.equal(f.detailReads(), reads); assert.equal(f.Session.isCacheFresh(), false);
  const record = f.context.RedEnvelopeAttemptStore.read('alice', '123');
  assert.equal(record.state, success ? 'confirmed' : 'pending');
  f.show(); await flushCredit(); assert.equal(f.posts(), 1); assert.equal(f.detailReads(), reads + 1);
  assert.equal(f.page.status, success ? 'claimed' : 'uncertain');
  f.page.performAction(); await flushCredit(); assert.equal(f.posts(), 1);
});

test('Credit refresh loading is observable ArkUI state, not only an in-flight flag', () => {
  assert.match(readEts('views/pages/LdcCreditPage'), /@State\s+private isLoading: boolean/);
});

test('root and search instantiate per-page destinations without shared resume counters or nested destinations', () => {
  const f = uiFixture(); f.load('services/credit/RedEnvelopeLink'); f.load('navigation/AppRoutes');
  for (const name of pages) f.context[name] = f.component(name);
  const root = readEts('views/pages/RootTabPage'), search = readEts('views/components/SearchFlow');
  f.context.SEARCH_FLOW_RED_ENVELOPE = 'searchRedEnvelope'; f.context.SEARCH_FLOW_TOPIC_DETAIL = 'topic';
  for (const key of ['USER_PROFILE', 'ACTIVITY', 'BADGES', 'SOLVED', 'USER_HISTORY', 'FOLLOW_LIST']) f.context[`SEARCH_FLOW_${key}`] = key;
  for (const [source, routes] of [[root, ['redEnvelope', 'creditHistory', 'ldcCredit']], [search, ['searchRedEnvelope']]]) {
    const Page = f.run(`(() => { class Page {${lower(method(source, 'NavDestinationBuilder'))}} return Page; })()`), page = new Page();
    for (const name of routes) {
      f.nodes.length = 0; page.NavDestinationBuilder(name, name === 'ldcCredit' ? { startLogin: false } : { id: '123' });
      assert.equal(f.nodes.filter(n => n.name === 'NavDestination').length, 0, 'the page owns its destination, the caller must not nest one');
      const node = f.nodes.find(n => pages.includes(n.name)); assert.ok(node);
      if (name === 'searchRedEnvelope') assert.equal(node.args[0].searchHost, true);
    }
    assert.doesNotMatch(source, /redEnvelopeResumeTick|creditHistoryResumeTick/);
  }
});
