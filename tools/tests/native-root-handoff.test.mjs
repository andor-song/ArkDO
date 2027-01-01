import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts, rootSheetDisappear, uiFixture } from './helpers/arkui-vm.mjs';
import { fixture, startupFixture, renderLoginPage, alice, bob, json, settle } from './helpers/native-root-account.mjs';

// Real user completion closes the visible sheet and starts native verification.
// Deliberately do not await nativeSessionTask here: delayed-response tests own it.
async function completeVisibleLogin(f) {
  f.page.openLoginPage();
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
}

test('explicit login verifies native identity before account topic reads without a legacy channel', async () => {
  const f = fixture();
  await completeVisibleLogin(f);
  await f.page.nativeSessionTask;
  assert.equal(f.page.currentUser.id, 104);
  const topic = await f.bridge.getJson('/t/42.json');
  assert.deepEqual(JSON.parse(topic.data), { source: 'native', id: 42 });
  assert.deepEqual(f.wire.map(request => request.url), ['https://linux.do/session/current.json', 'https://linux.do/t/42.json']);
  assert.deepEqual(f.web, []);
  assert.equal(f.effects.cookieReads, 1, 'only explicit visible completion imports a same-origin credential');
  assert.deepEqual(JSON.parse(await f.secret(104)), { mode: 'cookie', authToken: 'alice-token', sessionCookie: 'session' });
});

test('a native restore identity mismatch cannot grant cached UI authority or persist either candidate', async () => {
  const f = await startupFixture();
  f.config.nativeUser = bob;
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  await settle();
  assert.equal(f.page.currentUser, undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal((await f.bridge.postForm('/posts', 'raw=not-authorized')).success, false);
  assert.equal(await f.secret(104), undefined);
  assert.equal(await f.secret(105), undefined);
  assert.equal(f.effects.cookieReads, 0, 'restore never consults the Web jar');
  assert.deepEqual(f.wire.map(request => request.url), ['https://linux.do/session/current.json']);
  assert.deepEqual(f.web, []);
});

for (const lifecycle of ['logout', 'anonymous', 'site', 'session', 'destroy']) {
  test(`a delayed native login cannot bind after ${lifecycle}`, { timeout: 5000 }, async t => {
    const f = fixture();
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    t.after(() => reply.resolve(json({ current_user: alice })));
    f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
    await completeVisibleLogin(f);
    const adoption = f.page.nativeSessionTask;
    await entered.promise;
    if (lifecycle === 'logout') f.page.applyLoggedOut();
    if (lifecycle === 'anonymous') await f.page.applyConfirmedAnonymous(f.page.sessionCheckSequence, false);
    if (lifecycle === 'site') { f.site.epoch++; f.site.isLinuxDo = false; f.page.handleSiteChanged(); }
    if (lifecycle === 'session') {
      f.config.legacyUser = null;
      f.page.handleSessionChanged(f.context.SessionEventBus.notifySessionChanged());
    }
    if (lifecycle === 'destroy') f.page.aboutToDisappear();
    reply.resolve(json({ current_user: alice }));
    await adoption;
    await settle();
    assert.equal(await f.secret(104), undefined);
    // Topic reads are intentionally public after logout; use an account-only
    // endpoint to prove the disposed credential cannot authorize a new request.
    assert.equal((await f.bridge.getJson('/notifications.json')).success, false);
    assert.equal((await f.bridge.postForm('/posts', 'raw=not-authorized')).success, false);
    assert.equal(f.wire.length, 1, 'no account request uses the disposed native login');
    assert.equal(f.page.nativeAccountSession, undefined);
  });
}

test('same-version account replacement rejects the old delayed identity and keeps the new account native', { timeout: 5000 }, async t => {
  const f = fixture();
  const entered = Promise.withResolvers(), oldReply = Promise.withResolvers();
  t.after(() => oldReply.resolve(json({ current_user: alice })));
  f.config.nativeReply = request => request.headers.Cookie.includes('alice-token')
    ? (entered.resolve(), oldReply.promise)
    : json(request.url.endsWith('/session/current.json') ? { current_user: bob } : { source: 'bob' });
  await completeVisibleLogin(f);
  const old = f.page.nativeSessionTask;
  await entered.promise;
  const version = f.context.SessionEventBus.getCurrentVersion();
  await f.page.activateNativeSession('_t=bob-token; _forum_session=bob-session', true);
  oldReply.resolve(json({ current_user: alice }));
  await old;
  assert.deepEqual(JSON.parse((await f.bridge.getJson('/t/42.json')).data), { source: 'bob' });
  assert.equal(await f.secret(104), undefined);
  assert.equal(JSON.parse(await f.secret(105)).authToken, 'bob-token');
  assert.equal(f.context.SessionEventBus.getCurrentVersion(), version, 'replacement remains in the same session version');
  assert.equal(f.effects.cookieReads, 1, 'replacement native verification never rereads Web credentials');
  assert.deepEqual(f.web, []);
});

// A failed handoff must not latch forever or silently retry from the Web jar.
// Only a fresh, user-completed visible login may make a new credential attempt.
for (const failure of ['temporary HTTP failure', 'missing visible cookie', 'Asset failure']) {
  test(`native handoff recovers from ${failure} only after another explicit login`, async () => {
    const f = fixture();
    if (failure === 'temporary HTTP failure') f.config.nativeReply = () => json({}, 503);
    if (failure === 'missing visible cookie') f.config.header = '';
    if (failure === 'Asset failure') f.config.storageError = true;
    await completeVisibleLogin(f);
    await f.page.nativeSessionTask;
    await settle();
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(await f.secret(104), undefined);
    rootSheetDisappear(f)();
    const firstProbes = f.wire.length;
    await f.page.checkCurrentUser();
    await f.page.applySessionUpgradeOnly();
    await settle();
    assert.equal(f.wire.length, firstProbes, 'failure must not schedule its own credential retry');
    assert.equal(f.effects.cookieReads, 1, 'native rechecks cannot harvest the visible jar');
    f.config.nativeReply = request => json(request.url.endsWith('/session/current.json')
      ? { current_user: alice } : { source: 'native', id: 42 });
    f.config.header = '_t=alice-token; _forum_session=session';
    f.config.storageError = false;
    await completeVisibleLogin(f);
    await f.page.nativeSessionTask;
    assert.equal(f.wire.length, firstProbes + 1, 'fresh explicit completion makes one native identity probe');
    assert.deepEqual(JSON.parse((await f.bridge.getJson('/t/42.json')).data), { source: 'native', id: 42 });
    assert.equal(JSON.parse(await f.secret(104)).authToken, 'alice-token');
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), 2, 'each explicit login owns a distinct session version');
    assert.equal(f.effects.cookieReads, 2);
    assert.ok(f.wire.every(request => request.verb === 'GET'), 'recovery must never replay business writes');
    assert.deepEqual(f.web, []);
  });
}

test('same-session confirmations coalesce the pending visible-login native verification', { timeout: 5000 }, async t => {
  const f = fixture();
  const entered = Promise.withResolvers(), reply = Promise.withResolvers();
  t.after(() => reply.resolve(json({ current_user: alice })));
  f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
  await completeVisibleLogin(f);
  await entered.promise;
  const activation = f.page.nativeSessionTask;
  await f.page.checkCurrentUser();
  await f.page.applySessionUpgradeOnly();
  assert.equal(f.wire.length, 1);
  assert.equal(f.context.NativeAccountContext.get(), undefined, 'pending identity is not authority');
  reply.resolve(json({ current_user: alice }));
  await activation;
  await f.page.checkCurrentUser();
  await settle();
  assert.equal(f.wire.length, 2, 'ready binding performs the requested native read, not another adoption');
  assert.equal(f.effects.cookieReads, 1, 'same-session confirmation must not reimport Web credentials');
  assert.equal(JSON.parse(await f.secret(104)).authToken, 'alice-token');
  assert.deepEqual(f.web, []);
});

test('a native challenge waits for the explicit verification action without background Web recovery', () => {
  const effects = { probes: 0, recoveries: 0 };
  const timers = new Map();
  const f = uiFixture({ Log: { i() {} },
    setTimeout(callback) { timers.set(1, callback); return 1; }, clearTimeout: id => timers.delete(id),
    setInterval(callback) { timers.set(2, callback); return 2; }, clearInterval: id => timers.delete(id) });
  for (const path of ['network/NetworkTypes', 'challenge/ChallengeRecoveryEventBus', 'challenge/ChallengeResolutionProbe',
    'challenge/ChallengeRecoveryCoordinator']) f.load('services/' + path);
  f.load('navigation/AppRoutes');
  f.context.AppStateEventBus = { isForeground: () => true };
  const source = readEts('views/pages/RootTabPage');
  const Root = f.run(`(() => { const LOG_TAG = '[Root challenge]', DIAG_TAG = '[diagnostic]';
    const RootSheet = { NONE: 0, CHALLENGE: 2 };
    class Root { ${source.match(/^  private (?:readonly )?\w+: WebFlowVisibility = .*;$/gm).join('\n')}
      ${['handleChallengeRequired', 'openChallengeSheet', 'canPresentRoute', 'syncPresentation', 'flushTopicRead']
        .map(name => method(source, name)).join('\n')} }
    return Root; })()`);
  const page = new Root();
  Object.assign(page, { activeRoot: true, nativeGuest: false, handledChallengeVersion: 0, isSheetVisible: false, activeSheet: 0,
    onLocalSettingsPage: () => false });
  const visible = [];
  page.mainWebFlow.shown({}, v => visible.push(v));
  const Coordinator = f.run('ChallengeRecoveryCoordinator');
  const coordinator = new Coordinator({ getJson() { effects.probes++; } }, () => { effects.recoveries++; });
  page.challengeRecovery = coordinator;
  const subscribe = method(source, 'aboutToAppear').match(/if \(!this\.unsubscribeManualChallenge\) \{[\s\S]*?\n    \}/);
  assert.ok(subscribe, 'Root receives manual verification requests');
  f.run(`(function() { ${subscribe[0]} })`).call(page);
  page.handleChallengeRequired({ version: 1, source: 'native-account-read', statusCode: 403, challengeState: 'required' });
  assert.equal(page.isSheetVisible, false);
  assert.equal(page.activeSheet, 0);
  assert.deepEqual(effects, { probes: 0, recoveries: 0 });
  assert.equal(timers.size, 0);
  assert.equal(f.run('ChallengeRecoveryEventBus.getCurrentState()'), f.run('ChallengeRecoveryState.DISMISSED'));
  f.run('ChallengeRecoveryEventBus.requestManual()');
  f.run('ChallengeRecoveryEventBus.requestManual()');
  assert.equal(page.isSheetVisible, true);
  assert.equal(page.activeSheet, 2);
  assert.deepEqual(visible, [true, false]);
  assert.deepEqual(effects, { probes: 0, recoveries: 0 });
  assert.equal(timers.size, 0, 'opening the visible page schedules no silent retries');
  coordinator.dispose();
});


// Removing the Root -> Session -> RCP lifecycle subscription must leave the
// quiet native handle open here. No response/data callback can clean it up.
for (const change of ['session', 'DoH', 'site']) {
  test(`production ${change} invalidation closes quiet native I/O before the server responds`, { timeout: 5000 }, async t => {
    const f = fixture();
    await completeVisibleLogin(f);
    await f.page.nativeSessionTask;
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    t.after(() => reply.resolve(json({ source: 'too-late' })));
    f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
    const pending = f.bridge.getJson('/t/42.json');
    await entered.promise;
    const request = f.wire.at(-1);
    assert.equal(request.handle.closed, false);
    if (change === 'DoH') f.config.dns = { endpoint: 'https://other-dns.test/dns-query' };
    if (change === 'site') { f.site.epoch++; f.site.notify(); }
    else f.context.SessionEventBus.notifySessionChanged();
    assert.equal(request.handle.lastCancelled, request.sdkRequest, 'invalidation must not wait for receive/timeout');
    assert.equal(request.handle.cancelled, 1);
    if (change === 'DoH') f.config.dns = { endpoint: 'https://dns.test/dns-query' };
    const result = await pending;
    assert.equal(result.success, false);
    assert.equal(result.error.failureKind, 'local_abort');
    assert.equal(f.wire.length, 2, 'invalidated operations are never replayed');
    reply.resolve(json({ source: 'too-late' }));
    await settle();
    assert.equal(f.wire.length, 2);
    f.page.resetNativeAccountReads();
  });
}
