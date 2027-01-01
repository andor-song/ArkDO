import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear } from './helpers/arkui-vm.mjs';
import { renderLoginPage, alice, bob, json, settle } from './helpers/native-root-account.mjs';
import { nativeRootRuntime as fixture, html, plain } from './helpers/native-root-runtime.mjs';

const packet = (id = 9) => json([{ channel: '/notification/104', message_id: id,
  data: { all_unread_notifications_count: 3 } }]);

for (const native of [true, false]) {
  test(`${native ? 'native startup' : 'visible sign-in'} starts authenticated realtime without hidden Web`, async t => {
    const f = await fixture(t, native);
    f.state.pollReply = () => packet();
    await f.start();
    assert.equal(f.polls.length, 1, 'verified account must reach native MessageBus poll');
    assert.equal(f.polls[0].headers.Cookie, native ? '_t=saved-native' : '_t=alice-token; _forum_session=session');
    assert.equal(f.polls[0].body, '%2Flatest=-1&%2Fnew=-1&%2Fnotification%2F104=-1&__seq=1');
    assert.match(f.bridge.getMessageBusClientId(), /^[a-f0-9]{32}$/);
    assert.ok(f.events.some(event => event.type === 'message' && event.channel === '/notification/104' &&
      event.messageId === 9 && event.data.all_unread_notifications_count === 3));
    assert.ok(f.events.every(event => event.siteEpoch === 1 && event.sessionVersion === (native ? 0 : 1)));
    assert.deepEqual(f.web, []);
    assert.equal(f.effects.webInit, 0);
  });
}

test('asynchronous visible sign-in starts native realtime only after identity verification', async t => {
  const f = await fixture(t, false);
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve(json({ current_user: alice })));
  f.state.sessionReply = () => reply.promise;
  f.page.openLoginPage();
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  await settle();
  assert.equal(f.sessionReads(), 1, 'native verification is pending');
  assert.equal(f.polls.length, 0, 'Web completion alone grants no realtime authority');
  assert.notEqual(f.page.notificationServiceStarted, true);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  reply.resolve(json({ current_user: alice }));
  await f.page.nativeSessionTask;
  await settle();
  assert.equal(f.polls.length, 1, 'verified sign-in must not wait for another login or foreground event');
  assert.match(f.bridge.getMessageBusClientId(), /^[a-f0-9]{32}$/);
  assert.deepEqual(f.web, []);
});

test('guest cold start and failed identity verification cannot start realtime or expose a legacy ID', async t => {
  const f = await fixture(t, true, null);
  await f.start();
  f.bridge.startMessageBus();
  assert.equal(f.polls.length, 0);
  assert.equal(f.bridge.getMessageBusClientId(), '');
  assert.deepEqual(f.wire, []);
  assert.deepEqual(f.web, []);
});

const terminalReply = kind => kind === 'rejected' ? json({ error_type: 'not_logged_in' }, 403) :
  { ...html(), statusCode: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } };

for (const stage of ['bootstrap', 'poll']) {
  test(`ordinary ${stage} 429 keeps the account readable and resumes notification delivery once`, async t => {
    const f = await fixture(t);
    const limited = json({ error_type: 'rate_limit' }, 429);
    limited.headers['Retry-After'] = '7';
    let attempts = 0;
    f.state[stage === 'poll' ? 'pollReply' : 'bootstrap'] = () => ++attempts === 1 ? limited :
      stage === 'poll' ? packet() : html();
    if (stage === 'bootstrap') f.state.pollReply = () => packet();
    await f.start();
    const grant = f.context.NativeAccountContext.get();
    assert.equal(f.page.nativeRealtimePaused, false);
    assert.equal(grant?.owns(), true); assert.equal(f.context.LoginGate.isLoggedIn(), true);
    assert.equal(f.bridge.canFetch(), true); assert.equal(f.page.notificationServiceStarted, true);
    assert.equal(f.challenges.length + f.rejections.length, 0);
    const before = f.wire.length;
    await f.advance(6999); assert.equal(f.wire.length, before);
    await f.advance(1); assert.equal(attempts, 2);
    assert.equal(f.context.NativeAccountContext.get(), grant);
    assert.equal(f.sessionReads(), 1);
    assert.deepEqual(f.events.filter(e => e.type === 'message').map(e => e.messageId), [9]);
    assert.equal(f.context.NotificationEventBus.current().unread, 3);
    assert.ok(f.wire.every(row => row.url === 'https://linux.do/' || row.url.endsWith('/session/current.json') ||
      /\/message-bus\/[a-f0-9]{32}\/poll$/.test(row.url)));
    assert.deepEqual(f.web, []);
  });

  test(`explicit ${stage} 429 challenge still pauses the stream even with Retry-After`, async t => {
    const f = await fixture(t);
    const reply = terminalReply('challenge');
    reply.statusCode = 429; reply.headers['Retry-After'] = '2';
    f.state[stage === 'poll' ? 'pollReply' : 'bootstrap'] = () => reply;
    await f.start();
    const count = f.wire.length;
    await f.advance(31000);
    assert.equal(f.wire.length, count); assert.equal(f.challenges.length, 1);
    assert.equal(f.page.nativeRealtimePaused, true); assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(f.context.NativeAccountContext.get(), undefined); assert.deepEqual(f.web, []);
  });
}

// Catches routing native terminal events through legacy automatic recovery or
// session verification. Use production Root consumers, not event recorders alone.
for (const native of [true, false]) {
  for (const stage of ['bootstrap', 'poll']) {
    for (const kind of ['rejected', 'challenge']) {
      test(`${native ? 'startup' : 'handoff'} ${stage} ${kind} pauses Root without automatic recovery`, async t => {
        const f = await fixture(t, native);
        const reply = Promise.withResolvers();
        f.state[stage === 'poll' ? 'pollReply' : 'bootstrap'] = () => reply.promise;
        t.after(() => reply.resolve(terminalReply(kind)));
        await f.start();
        const stream = f.page.nativeMessageBus;
        const reads = f.sessionReads();
        const secret = await f.secret(104);
        f.context.NotificationEventBus.publish({ unread: 7, highPriority: 2 });
        reply.resolve(terminalReply(kind));
        await f.drain();

        assert.equal(f.sessionReads(), reads, 'native terminal event must not automatically read session/current');
        assert.equal(f.recovery.reloads, 0, 'native challenge must not attempt a legacy host reload');
        assert.equal(f.recovery.windows, 0, 'native challenge must not open an automatic DNS/recovery window');
        assert.deepEqual(f.intervals, [], 'native terminal event must not schedule automatic recovery intervals');
        assert.equal(f.page.notificationServiceStarted, false, 'terminal binding must stop real notification polling');
        assert.equal(f.page.notificationService.started, false);
        assert.equal(f.page.isSheetVisible, false, 'visible recovery requires user choice');
        assert.equal(f.rejections.length, kind === 'rejected' ? 1 : 0);
        assert.equal(f.challenges.length, kind === 'challenge' ? 1 : 0);
        if (kind === 'rejected') {
          assert.deepEqual(f.rejections[0], { source: 'native-message-bus', statusCode: 403,
            siteEpoch: 1, sessionVersion: native ? 0 : 1, anonymousConfirmed: false, tokenDeclaredDead: false,
            loggedOutByServer: true, version: 1 });
        } else {
          assert.equal(f.challenges[0].source, 'native-message-bus');
          assert.equal(f.page.challengeRecovery.getState(), 4, 'challenge waits for manual verification');
        }
        const terminal = f.events.filter(event => event.type === (kind === 'rejected' ? 'session-rejected' : 'challenge'));
        assert.equal(terminal.length, 1, 'native event still reaches shared MessageBus subscribers exactly once');
        assert.equal(terminal[0].siteEpoch, 1);
        assert.equal(terminal[0].sessionVersion, native ? 0 : 1);

        // Exercise failed-session retry, queued network checks, notification
        // timers and foreground independently of the engine's terminal latch.
        f.page.lastSessionCheckFailed = true;
        f.page.updateSessionWatchdog();
        f.page.scheduleNetworkSessionRecheck('test-network');
        f.page.recheckSessionIfNeeded();
        await f.foreground(false);
        await f.foreground(true);
        await f.advance(600000);
        f.page.startNotificationPolling();
        f.bridge.resumeMessageBus();
        f.bridge.startMessageBus();
        stream.startMessageBus();
        await f.drain();
        assert.equal(f.sessionReads(), reads, 'automatic entry points must stay paused for this binding');
        assert.equal(f.page.nativeMessageBus, stream);
        assert.equal(f.page.notificationServiceStarted, false, 'foreground must not restart notifications');
        assert.equal(f.page.notificationService.started, false);
        assert.equal(f.polls.length, stage === 'poll' ? 1 : 0);
        assert.equal(f.bridge.getMessageBusClientId(), '');
        assert.deepEqual(f.intervals, []);
        assert.deepEqual(f.recovery, { reloads: 0, recovered: 0, windows: 0, windowEnds: 0 });
        assert.equal(f.page.currentUser.id, 104, 'uncertain rejection preserves identity');
        assert.equal(f.context.LoginGate.isLoggedIn(), false, 'retained display identity must not open the write gate');
        assert.equal(f.bridge.canFetch(), false);
        assert.equal(f.context.NativeAccountContext.get(), undefined);
        assert.equal(await f.secret(104), secret, 'uncertain rejection does not erase the credential');
        assert.deepEqual(plain(f.context.NotificationEventBus.current()), { unread: 7, highPriority: 2 });
        assert.equal(f.effects.webInit, 0);
        assert.deepEqual(f.web, [], 'no hidden Web probe, reload or business replay');
        assert.ok(f.wire.every(row => row.verb === 'GET' ||
          (row.verb === 'POST' && /\/message-bus\/[a-f0-9]{32}\/poll$/.test(row.url))), 'no business write replay');

        if (kind === 'challenge') {
          f.context.ChallengeRecoveryEventBus.requestManual();
          assert.equal(f.page.challengeRecovery.getState(), 2);
          assert.equal(f.page.activeSheet, f.context.RootSheet.CHALLENGE);
          assert.equal(f.recovery.windows, 0, 'manual verification does not downgrade the saved DNS mode');
        } else {
          f.page.openLoginPage();
          assert.equal(f.page.activeSheet, f.context.RootSheet.LOGIN);
        }
        assert.equal(f.page.isSheetVisible, true, 'manual visible recovery remains available');
        assert.equal(f.sessionReads(), reads, 'opening manual recovery is not an automatic verification');
        assert.equal(f.recovery.reloads, 0);
        assert.deepEqual(f.intervals, []);
      });
    }
  }
}

// Catches an older Root read finishing after the native terminal event and
// restarting notifications, or even adopting a replacement native binding.
for (const native of [true, false]) {
  for (const [kind, entry] of [
    ['rejected', 'checkCurrentUser'], ['challenge', 'checkCurrentUser'],
    ['rejected', 'applySessionUpgradeOnly'], ['challenge', 'applySessionUpgradeOnly']
  ]) {
    test(`${native ? 'startup' : 'handoff'} ${kind} invalidates in-flight ${entry}`, async t => {
      const f = await fixture(t, native);
      const poll = Promise.withResolvers(), session = Promise.withResolvers();
      t.after(() => { poll.resolve(terminalReply(kind)); session.resolve(json({ current_user: alice })); });
      f.state.pollReply = () => poll.promise;
      await f.start();
      const stream = f.page.nativeMessageBus;
      f.state.sessionReply = () => session.promise;
      const check = f.page[entry]();
      await settle();
      assert.equal(f.sessionReads(), 2, 'a real session probe is pending before the terminal event');
      const reads = f.sessionReads();
      poll.resolve(terminalReply(kind));
      // Do not await the rejection consumer until the deliberately pending
      // session probe settles: pre-fix native rejection awaits that same probe.
      await settle();
      session.resolve(json({ current_user: { ...alice, name: 'stale before terminal' } }));
      await check;
      await f.drain();
      assert.equal(f.page.notificationServiceStarted, false, 'late session success must not resume notifications');
      assert.notEqual(f.page.currentUser.displayName, 'stale before terminal');
      assert.equal(f.page.nativeMessageBus, stream, 'late success cannot replace the terminal engine');
      await f.advance(600000);
      assert.equal(f.sessionReads(), reads, 'late response must not trigger a later session read');
      assert.equal(f.recovery.reloads, 0);
      assert.deepEqual(f.intervals, []);
    });
  }
}

for (const kind of ['rejected', 'challenge']) {
  test(`explicit sign-in after ${kind} grants a new native binding without unlatching the old engine`, async t => {
    const f = await fixture(t);
    f.state.pollReply = () => terminalReply(kind);
    await f.start();
    const stream = f.page.nativeMessageBus;
    const reads = f.sessionReads();
    assert.equal(f.page.notificationServiceStarted, false);
    f.state.pollReply = () => new Promise(() => {});
    if (kind === 'rejected') {
      f.page.openLoginPage();
      await renderLoginPage(f).signalLoginSuccess('pageEnd');
    } else {
      f.context.ChallengeRecoveryEventBus.requestManual();
      assert.equal(f.page.isSheetVisible, true);
      f.page.showToast = () => {}; // platform-only toast, not recovery/session behavior
      // An invalid completion cannot close the visible page or grant native authority.
      // The user explicitly closes it before choosing a fresh sign-in.
      const diagnostic = await f.page.handleChallengeResolved();
      assert.match(diagnostic, /验证信息已失效/);
      await f.drain();
      assert.equal(f.sessionReads(), reads);
      assert.equal(f.page.notificationServiceStarted, false);
      assert.equal(f.recovery.recovered, 0);
      assert.equal(f.page.isSheetVisible, true);
      assert.equal(f.wire.filter(request => request.url === 'https://linux.do/latest.json').length, 0);
      f.page.closeChallengePage();
      assert.equal(f.page.isSheetVisible, false);
      rootSheetDisappear(f)();
      f.page.openLoginPage();
      await renderLoginPage(f).signalLoginSuccess('pageEnd');
    }
    await f.page.nativeSessionTask;
    await f.drain();
    assert.equal(f.sessionReads(), reads + 1, 'user completion authorizes one new session confirmation');
    assert.notEqual(f.page.nativeMessageBus, stream, 'new grant creates a different engine');
    assert.equal(f.page.notificationServiceStarted, true);
    assert.equal(f.page.notificationService.started, true);
    assert.equal(f.page.isSheetVisible, false);
    assert.equal(f.polls.length, 2);
    stream.startMessageBus();
    await f.drain();
    assert.equal(f.polls.length, 2, 'old engine remains terminal even after manual recovery');
    assert.deepEqual(f.web, []);
  });
}

// Old transport hints cannot create an automatic recovery round, before or
// after a terminal native signal. All Root challenge sources are manual-only.
for (const kind of ['rejected', 'challenge']) {
  test(`legacy hints around native ${kind} cannot start automatic recovery or regrant`, async t => {
    const f = await fixture(t);
    const poll = Promise.withResolvers();
    t.after(() => poll.resolve(terminalReply(kind)));
    f.state.pollReply = () => poll.promise;
    await f.start();
    const stream = f.page.nativeMessageBus;
    const reads = f.sessionReads();
    f.context.ChallengeEventBus.notifyChallengeRequired('/legacy-request', 403, f.context.ChallengeState.REQUIRED);
    await f.advance(2000);
    assert.equal(f.page.challengeRecovery.getState(), 4);
    assert.equal(f.recovery.reloads, 0);
    assert.equal(f.wire.filter(row => row.url === 'https://linux.do/latest.json').length, 0);
    poll.resolve(terminalReply(kind));
    await f.drain();
    f.context.ChallengeEventBus.notifyChallengeRequired('/legacy-request-late', 403, f.context.ChallengeState.REQUIRED);
    await f.drain();
    await f.advance(600000);
    assert.equal(f.page.challengeRecovery.getState(), 4);
    assert.equal(f.recovery.recovered, 0, 'old source hints cannot broadcast a new session grant');
    assert.deepEqual(f.recovery, { reloads: 0, recovered: 0, windows: 0, windowEnds: 0 });
    assert.deepEqual(f.intervals, [], 'Root never creates an automatic challenge interval');
    assert.equal(f.sessionReads(), reads);
    assert.equal(f.page.nativeMessageBus, stream);
    assert.equal(f.page.notificationServiceStarted, false);
  });
}

for (const native of [true, false]) {
  test(`${native ? 'startup' : 'sign-in'} verifies nonauthoritative rejection hints natively`, async t => {
    const f = await fixture(t, native);
    await f.start();
    const reads = f.sessionReads();
    f.context.MessageBusEventBus.publishPayload(JSON.stringify({ type: 'session-rejected', statusCode: 403,
      siteEpoch: 1, sessionVersion: native ? 0 : 1 }));
    await f.drain();
    assert.equal(f.sessionReads(), reads + 1, 'a nonterminal hint still requests canonical native verification');
    assert.equal(f.rejections[0].source, '/message-bus');
    assert.equal(f.page.notificationServiceStarted, true);
    assert.equal(f.page.notificationService.started, true);
    assert.equal(f.page.currentUser.id, 104);
  });

  test(`${native ? 'startup' : 'sign-in'} keeps all nonnative challenge hints manual-only`, async t => {
    const f = await fixture(t, native);
    await f.start();
    const reads = f.sessionReads();
    f.context.MessageBusEventBus.publishPayload(JSON.stringify({ type: 'challenge', statusCode: 403 }));
    assert.equal(f.challenges[0].source, '/message-bus');
    assert.equal(f.page.challengeRecovery.getState(), 4);
    assert.equal(f.page.isSheetVisible, false);
    assert.deepEqual(f.recovery, { reloads: 0, recovered: 0, windows: 0, windowEnds: 0 });
    assert.deepEqual(f.intervals, []);
    await f.advance(12000);
    await f.drain();
    assert.equal(f.sessionReads(), reads, 'challenge hints never initiate session or latest probes');
    assert.equal(f.wire.filter(row => row.url === 'https://linux.do/latest.json').length, 0);
    assert.equal(f.page.notificationServiceStarted, true);
    assert.deepEqual(f.web, []);
  });
}

for (const lifecycle of ['logout', 'destroy', 'session', 'site', 'same-account-regrant']) {
  test(`late real native MessageBus reply after ${lifecycle} cannot publish messages or auth side effects`, async t => {
    const f = await fixture(t);
    const reply = Promise.withResolvers();
    f.state.pollReply = () => reply.promise;
    t.after(() => reply.resolve(packet()));
    await f.start();
    assert.equal(f.polls.length, 1);
    const oldPoll = f.wire.find(row => row.url.includes('/message-bus/'));
    const before = f.events.length;
    if (lifecycle === 'logout') f.page.applyLoggedOut();
    if (lifecycle === 'destroy') f.page.aboutToDisappear();
    if (lifecycle === 'session') {
      f.config.nativeReply = () => json({}, 503);
      f.context.SessionEventBus.notifySessionChanged();
      await f.page.nativeSessionTask;
    }
    if (lifecycle === 'site') { f.site.epoch++; f.site.isLinuxDo = false; f.page.handleSiteChanged(); }
    if (lifecycle === 'same-account-regrant') {
      f.config.nativeReply = () => json({}, 503);
      await f.page.activateNativeSession();
    }
    reply.resolve(json({ error_type: 'not_logged_in' }, 403));
    await settle();
    assert.equal(oldPoll.handle.closed, true, 'quiet native poll must close without waiting for SDK reply');
    assert.equal(f.bridge.getMessageBusClientId(), '');
    assert.deepEqual(f.events.slice(before).filter(event => ['message', 'session-rejected', 'challenge'].includes(event.type)), []);
    assert.deepEqual(f.challenges, []);
    assert.deepEqual(f.rejections, []);
    assert.deepEqual(f.web, []);
  });
}

test('native foreground ownership stops quiet polls in background and reconfigures on return', async t => {
  const f = await fixture(t);
  await f.start();
  assert.equal(f.polls.length, 1);
  const id = f.bridge.getMessageBusClientId();
  await f.foreground(false);
  assert.equal(f.wire.find(row => row.url.includes('/message-bus/')).handle.closed, true);
  assert.equal(f.bridge.getMessageBusClientId(), '');
  await f.advance(120000);
  assert.equal(f.polls.length, 1, 'background cannot recover or start another poll');
  await f.foreground(true);
  assert.equal(f.polls.length, 2);
  assert.notEqual(f.bridge.getMessageBusClientId(), id);
  assert.equal(f.wire.filter(row => row.url === 'https://linux.do/').length, 2);
  assert.deepEqual(f.web, []);
});

// A successful native refresh used to flush Chromium's shared jar even though
// no visible Web owner existed. Reintroducing that side effect must fail here.
test('native notification timer refreshes unread counts without touching the Web cookie jar', async t => {
  const f = await fixture(t);
  await f.start();
  f.state.sessionReply = () => json({ current_user: { ...alice,
    all_unread_notifications_count: 11, unread_high_priority_notifications: 4 } });
  await f.advance(300000);
  assert.equal(f.sessionReads(), 2, 'the real notification timer performed one canonical native refresh');
  assert.deepEqual(plain(f.context.NotificationEventBus.current()), { unread: 11, highPriority: 4 });
  assert.deepEqual(f.effects.cookieSaves, [], 'native polling must never save the shared Web jar');
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, []);
});

test('login completed in background waits for foreground before starting native realtime', async t => {
  const f = await fixture(t);
  await f.foreground(false);
  await f.start();
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.polls.length, 0);
  await f.foreground(true);
  assert.equal(f.polls.length, 1);
  assert.deepEqual(f.web, []);
});

test('a bootstrap for a different account cannot authorize notification subscriptions', async t => {
  const f = await fixture(t);
  f.state.bootstrap = () => html(bob);
  await f.start();
  assert.equal(f.wire.filter(row => row.url === 'https://linux.do/').length, 1);
  assert.equal(f.polls.length, 0);
  assert.equal(f.rejections.length, 1);
  assert.equal(f.bridge.getMessageBusClientId(), '');
  assert.deepEqual(f.web, []);
});

// Exercise the actual native bus + Root + notification subscription. Only the wire
// and clock are fakes. The service must fence the fallback *when the timer fires*.
const unreadEvent = (overrides = {}) => ({ type: 'message', channel: `/notification/${alice.id}`,
  messageId: 27, siteEpoch: 1, sessionVersion: 0, data: { all_unread_notifications_count: 7,
    unread_high_priority_notifications: 2 }, ...overrides });

async function badgeFixture(t) {
  const f = await fixture(t);
  await f.start();
  const badge = f.context.NotificationEventBus;
  badge.publish({ unread: 3, highPriority: 1 });
  return { f, badge, send: overrides => f.context.MessageBusEventBus.publish(unreadEvent(overrides)),
    before: f.sessionReads(), snapshot: () => plain(badge.current()) };
}

for (const [label, overrides] of [
  ['different user', { channel: `/notification/${bob.id}` }],
  ['id prefix', { channel: `/notification/${alice.id}0` }],
  ['subchannel', { channel: `/notification/${alice.id}/other` }],
  ['unscoped', { siteEpoch: undefined, sessionVersion: undefined }],
  ['stale site', { siteEpoch: 2 }], ['stale session', { sessionVersion: 9 }]
]) test(`notification ${label} cannot replace the badge or schedule a session read`, async t => {
  const { f, before, snapshot, send, badge } = await badgeFixture(t);
  const version = badge.authoritativeVersion();
  send(overrides); send({ ...overrides, data: {} });
  await f.advance(1800);
  assert.deepEqual(snapshot(), { unread: 3, highPriority: 1 });
  assert.equal(badge.authoritativeVersion(), version);
  assert.equal(f.sessionReads(), before);
});

for (const [label, total, high] of [ ['negative', -3, 0], ['fractional', 2.5, 1],
  ['unsafe', 2 ** 53, 1], ['not finite', Infinity, 1], ['invalid priority', 7, -2],
  ['impossible subset', 2, 3], ['string priority', 1, '1'] ]) {
  test(`notification ${label} counts preserve the last snapshot and request one correction`, async t => {
    const { f, before, snapshot, send } = await badgeFixture(t);
    const data = { all_unread_notifications_count: total, unread_high_priority_notifications: high };
    f.state.sessionReply = () => json({ current_user: { ...alice, all_unread_notifications_count: 4,
      unread_high_priority_notifications: 1 } });
    send({ data }); send({ data });
    assert.deepEqual(snapshot(), { unread: 3, highPriority: 1 });
    await f.advance(1600);
    assert.equal(f.sessionReads(), before + 1);
    assert.deepEqual(snapshot(), { unread: 4, highPriority: 1 });
  });
}

for (const step of ['background', 'newer count', 'new session snapshot', 'revoked', 'new grant', 'new account', 'stop']) {
  test(`native missing-count fallback cannot escape ${step}`, async t => {
    const f = await fixture(t);
    const response = Promise.withResolvers();
    f.state.pollReply = () => response.promise;
    await f.start();
    f.state.pollReply = () => new Promise(() => {});
    response.resolve(json([{ channel: `/notification/${alice.id}`, message_id: 27, data: { unread_notifications: 9 } }]));
    await f.drain();
    const service = f.page.notificationService;
    assert.ok(f.events.some(e => e.type === 'message' && e.messageId === 27));
    assert.notEqual(service.messageBusRefreshTimer, -1, 'real initial message queued one fallback');
    if (step === 'background') await f.foreground(false);
    if (step === 'newer count') f.context.MessageBusEventBus.publish(unreadEvent({ messageId: 28 }));
    if (step === 'new session snapshot') service.start(true, alice.id);
    if (step === 'revoked') f.page.revokeNativeAccountContext();
    if (step === 'new grant') f.context.NativeAccountContext.publish(alice.id, alice.username, () => true);
    if (step === 'new account') service.start(true, bob.id);
    if (step === 'stop') service.stop(false);
    const reads = f.sessionReads();
    await f.advance(2000);
    assert.equal(f.sessionReads(), reads, 'stale timer did not reach the transport');
    assert.equal(service.messageBusRefreshTimer, -1);
    if (step === 'newer count') assert.deepEqual(plain(f.context.NotificationEventBus.current()), { unread: 7, highPriority: 2 });
    if (step === 'background') {
      await f.foreground(true);
      assert.equal(f.sessionReads(), reads + 1, 'one foreground resync');
    }
  });
}

for (const transition of ['background', 'revoked', 'other owner', 'same user new grant']) {
  test(`real-time events after ${transition} are silent`, async t => {
    const { f, before, snapshot, send } = await badgeFixture(t);
    if (transition === 'background') await f.foreground(false);
    else if (transition === 'revoked') f.page.revokeNativeAccountContext();
    else f.context.NativeAccountContext.publish(transition === 'other owner' ? bob.id : alice.id, 'replacement', () => true);
    send(); send({ data: {} });
    await f.advance(2000);
    assert.deepEqual(snapshot(), { unread: 3, highPriority: 1 });
    assert.equal(f.sessionReads(), before);
  });
}

test('valid foreground bursts coalesce and zero is authoritative, not a missing count', async t => {
  const { f, before, snapshot, send } = await badgeFixture(t);
  send({ data: {} }); send({ data: { unread_notifications: 11 } });
  await f.advance(1499); assert.equal(f.sessionReads(), before);
  await f.advance(2); assert.equal(f.sessionReads(), before + 1);
  send({ data: { all_unread_notifications_count: 0 } });
  await f.advance(1800);
  assert.equal(f.sessionReads(), before + 1);
  assert.deepEqual(snapshot(), { unread: 0, highPriority: 0 });
});

test('replayed debounce callback cannot consume a replacement timer after restart', async t => {
  const { f, send, before } = await badgeFixture(t);
  const svc = f.page.notificationService;
  send({ data: {} });
  const late = f.timers.get(svc.messageBusRefreshTimer).fn;
  svc.stop(false); svc.start(true, alice.id); send({ data: {} });
  const replacement = svc.messageBusRefreshTimer;
  late(); await f.drain();
  assert.equal(svc.messageBusRefreshTimer, replacement);
  assert.equal(f.sessionReads(), before);
  await f.advance(1600); assert.equal(f.sessionReads(), before + 1);
});

for (const step of ['revoked', 'replaced', 'background', 'new badge']) {
  test(`a session poll returning after ${step} cannot publish stale counts`, async t => {
    const { f, snapshot, badge } = await badgeFixture(t);
    const delayed = Promise.withResolvers();
    f.state.sessionReply = () => delayed.promise;
    const poll = f.page.notificationService.refresh(); await f.drain();
    if (step === 'revoked') f.page.revokeNativeAccountContext();
    if (step === 'replaced') f.context.NativeAccountContext.publish(alice.id, alice.username, () => true);
    if (step === 'background') await f.foreground(false);
    if (step === 'new badge') badge.publish({ unread: 0, highPriority: 0 });
    const expected = snapshot();
    delayed.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 42 } }));
    await poll; await f.drain();
    assert.deepEqual(snapshot(), expected);
  });
}

test('a current grant can replace the same user without joining an old poll', async t => {
  const { f, snapshot, before } = await badgeFixture(t);
  const delayed = Promise.withResolvers();
  f.state.sessionReply = () => delayed.promise;
  const svc = f.page.notificationService;
  const old = svc.refresh(); await f.drain();
  f.context.NativeAccountContext.publish(alice.id, alice.username, () => true);
  f.state.sessionReply = () => json({ current_user: { ...alice, all_unread_notifications_count: 8 } });
  svc.start(false, alice.id); await f.drain();
  delayed.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 2 } }));
  await old; await f.drain();
  assert.equal(f.sessionReads(), before + 2);
  assert.deepEqual(snapshot(), { unread: 8, highPriority: 0 });
});

for (const local of [true, false]) {
  test(`an older session count cannot undo a ${local ? 'confirmed read' : 'realtime snapshot'} during a poll`, async t => {
    const { f, send, badge, snapshot } = await badgeFixture(t);
    const delayed = Promise.withResolvers();
    f.state.sessionReply = () => delayed.promise;
    const poll = f.page.notificationService.refresh(); await f.drain();
    if (local) badge.decrementUnread(false); else send();
    const expected = snapshot();
    delayed.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 30 } }));
    await poll; await f.drain();
    assert.deepEqual(snapshot(), expected);
  });
}

for (const verdict of ['anonymous', 'different user']) {
  test(`a late ${verdict} verdict still reaches Root after a valid realtime count`, async t => {
    const { f, send, snapshot } = await badgeFixture(t);
    const pending = Promise.withResolvers(); f.state.sessionReply = () => pending.promise;
    const poll = f.page.notificationService.refresh(); await f.drain();
    send(); assert.equal(snapshot().unread, 7);
    pending.resolve(json({ current_user: verdict === 'anonymous' ? null : bob }));
    await poll; await f.drain();
    assert.equal(f.rejections.filter(e => e.anonymousConfirmed).length, 1);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.page.currentUser, undefined);
    assert.equal(snapshot().unread, 0);
  });
}

for (const change of ['confirmed read', 'realtime snapshot', 'fresh session']) {
  test(`a second refresh after a ${change} cannot rebase the old poll onto the new badge`, async t => {
    const { f, send, badge, snapshot, before } = await badgeFixture(t);
    const first = Promise.withResolvers(), svc = f.page.notificationService;
    f.state.sessionReply = () => first.promise;
    const old = svc.refresh(); await f.drain();
    if (change === 'confirmed read') badge.decrementUnread(false);
    if (change === 'realtime snapshot') send();
    if (change === 'fresh session') { badge.publish({ unread: 1, highPriority: 0 }); svc.start(true, alice.id); }
    f.state.sessionReply = () => json({ current_user: { ...alice, all_unread_notifications_count: 8 } });
    const next = svc.refresh(); await f.drain();
    first.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 30 } }));
    await Promise.all([old, next]); await f.drain();
    assert.equal(snapshot().unread, 8);
    assert.equal(f.sessionReads(), before + 2);
  });
}

test('two refresh requests without an intervening change still coalesce', async t => {
  const { f, snapshot, before } = await badgeFixture(t);
  const pending = Promise.withResolvers(), svc = f.page.notificationService;
  f.state.sessionReply = () => pending.promise;
  const old = svc.refresh(); await f.drain(); const next = svc.refresh(); await f.drain();
  pending.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 5 } }));
  await Promise.all([old, next]); await f.drain();
  assert.equal(f.sessionReads(), before + 1); assert.equal(snapshot().unread, 5);
});

test('a second correction must not mask a still-current session loss from the first poll', async t => {
  const { f, send, snapshot } = await badgeFixture(t);
  const first = Promise.withResolvers(), second = Promise.withResolvers(), svc = f.page.notificationService;
  f.state.sessionReply = () => first.promise;
  const a = svc.refresh(); await f.drain(); send();
  f.state.sessionReply = () => second.promise;
  const b = svc.refresh(); await f.drain();
  first.resolve(json({ current_user: null })); await f.drain();
  second.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 30 } }));
  await Promise.all([a, b]); await f.drain();
  assert.equal(f.rejections.filter(e => e.anonymousConfirmed).length, 1);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(snapshot().unread, 0);
});

test('a stale session loss cannot revoke a replacement grant of the same user', async t => {
  const { f, snapshot } = await badgeFixture(t);
  const first = Promise.withResolvers(); f.state.sessionReply = () => first.promise;
  const a = f.page.notificationService.refresh(); await f.drain();
  f.context.NativeAccountContext.publish(alice.id, alice.username, () => true);
  const grant = f.context.NativeAccountContext.get();
  first.resolve(json({ current_user: null })); await a; await f.drain();
  assert.equal(f.rejections.length, 0);
  assert.equal(f.context.NativeAccountContext.get(), grant);
  assert.equal(snapshot().unread, 3);
});

test('returning from background never reuses a poll that predates the pause', async t => {
  const { f, snapshot, before } = await badgeFixture(t);
  const first = Promise.withResolvers(); f.state.sessionReply = () => first.promise;
  const prior = f.page.notificationService.refresh(); await f.drain();
  await f.foreground(false);
  f.state.sessionReply = () => json({ current_user: { ...alice, all_unread_notifications_count: 8 } });
  const seen = []; f.context.NotificationEventBus.subscribe(b => seen.push(b.unread));
  await f.foreground(true); first.resolve(json({ current_user: { ...alice, all_unread_notifications_count: 30 } }));
  await prior; await f.drain();
  assert.deepEqual(seen, [8]); assert.equal(snapshot().unread, 8); assert.equal(f.sessionReads(), before + 2);
});
