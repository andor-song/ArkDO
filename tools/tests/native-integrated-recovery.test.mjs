import assert from 'node:assert/strict';
import test from 'node:test';
import { alice, bob, json, renderLoginPage, settle } from './helpers/native-root-account.mjs';
import { nativeRootRuntime, html } from './helpers/native-root-runtime.mjs';
import { center } from './helpers/native-integrated-runtime.mjs';
import { rootSheetDisappear, readEts } from './helpers/arkui-vm.mjs';

function loss(status, header = true) {
  const response = json({ error_type: 'not_logged_in' }, status);
  if (header) response.headers['discourse-logged-out'] = '1';
  return response;
}

for (const status of [404, 403, 503, 200, 401]) {
  test(`business ${status} rejects exactly once through live Root and closes already mounted readers`, async t => {
    const f = await nativeRootRuntime(t);
    await f.start();
    const panel = center(f), prior = f.config.nativeReply, terminal = [401, 404].includes(status);
    assert.ok(panel.find('NotificationPage'));
    f.config.nativeReply = r => r.url.endsWith('/notifications.json') ? loss(status) : prior(r);
    const result = await f.bridge.getJson('/notifications.json');
    await f.drain();
    panel.page.syncHostState(); panel.render();
    assert.equal(panel.find('NotificationPage'), undefined);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(f.rejections.length, 1);
    assert.equal(f.rejections[0].statusCode, status);
    assert.equal(f.rejections[0].loggedOutByServer, true);
    assert.equal(f.rejections[0].anonymousConfirmed, terminal);
    assert.equal(result.success, false); assert.equal(result.data, undefined);
    assert.equal(result.statusCode, status); assert.equal(result.loggedOutByServer, true);
    assert.equal(!!await f.secret(alice.id), !terminal);
    assert.equal(f.page.nativeRealtimePaused, !terminal);
    if (terminal) {
      assert.equal(f.page.currentUser, undefined);
      f.context.PUBLIC_ORIGIN = 'https://linux.do'; f.load('services/topic/PublicPageValidator', ['headerValue']);
      f.context.StrictDohRequest = class { async get() { return { responseCode: 200, header: { 'content-type': 'application/json' }, result: '{}' }; } dispose() {} };
      assert.equal((await f.bridge.getJson('/latest.json')).success, true);
    } else assert.equal(f.page.lastSessionCheckFailed, true);
    await f.foreground(false); await f.foreground(true); await f.advance(600000);
    assert.equal(f.sessionReads(), 1); assert.deepEqual(f.web, []);
  });
}

test('business mutation rejection pauses without replay, valid rotation and stale response do not revoke replacement', async t => {
  const f = await nativeRootRuntime(t);
  await f.start();
  const prior = f.config.nativeReply, held = Promise.withResolvers();
  let step = 0, posts = 0;
  f.config.nativeReply = r => {
    if (r.url.endsWith('/session/csrf.json')) return json({ csrf: 'synthetic' });
    if (r.url.endsWith('/posts')) { posts++; return loss(403); }
    if (!r.url.endsWith('/notifications.json')) return prior(r);
    if (step++) return held.promise;
    const reply = json({ notifications: [] }); reply.headers['set-cookie'] = '_t=rotation; Path=/'; return reply;
  };
  const grant = f.context.NativeAccountContext.get();
  assert.ok((await f.bridge.getJson('/notifications.json')).success); assert.ok(grant.owns());
  const old = f.bridge.getJson('/notifications.json'); await settle();
  f.config.nativeUser = bob; f.state.bootstrap = () => html(bob);
  f.page.openLoginPage(); await renderLoginPage(f).signalLoginSuccess('pageEnd'); await f.page.nativeSessionTask;
  held.resolve(loss(404)); await old; await f.drain();
  assert.equal(f.context.NativeAccountContext.get().accountId, String(bob.id)); assert.equal(f.rejections.length, 0);
  await f.bridge.postForm('/posts', 'raw=synthetic'); await f.drain();
  assert.equal(posts, 1); assert.equal(f.page.nativeRealtimePaused, true);
  await f.foreground(false); await f.foreground(true); assert.equal(posts, 1);
});

for (const [label, reply, expired] of [
  ['plain 401', () => json({}, 401), true], ['401 + header', () => loss(401), true],
  ['404 + header', () => loss(404), true], ['403 + header', () => loss(403), false],
  ['not logged in', () => loss(403, false), true],
  ['other account', () => json({ current_user: { ...bob, all_unread_notifications_count: 99 } }), true]
]) test(`real notification timer: ${label} cannot publish under Alice`, async t => {
  const f = await nativeRootRuntime(t); await f.start();
  const users = [], counts = [];
  f.context.CurrentUserEventBus.subscribe(u => users.push(u.id));
  f.context.NotificationEventBus.subscribe(s => counts.push(s.unread));
  f.state.sessionReply = reply; await f.advance(300000);
  assert.deepEqual(users, []); assert.ok(!counts.includes(99)); assert.equal(f.rejections.length, 1);
  assert.equal(f.rejections[0].anonymousConfirmed, expired);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.page.notificationServiceStarted, false);
  assert.equal(!!await f.secret(alice.id), !expired);
  await f.advance(600000); assert.equal(f.sessionReads(), 2);
});

test('same-ID poll publishes once, held old probe cannot publish or be reused on replacement', async t => {
  const f = await nativeRootRuntime(t); await f.start();
  const held = Promise.withResolvers(), users = [];
  f.context.CurrentUserEventBus.subscribe(u => users.push(u.id));
  await f.advance(300000); assert.deepEqual(users, [alice.id]);
  f.state.sessionReply = () => held.promise; await f.advance(300000);
  f.state.sessionReply = () => json({ current_user: bob }); f.state.bootstrap = () => html(bob);
  f.page.openLoginPage(); await renderLoginPage(f).signalLoginSuccess('pageEnd'); await f.page.nativeSessionTask;
  await f.advance(300000); held.resolve(json({ current_user: alice })); await f.drain();
  assert.deepEqual(users, [alice.id, bob.id]); assert.equal(f.rejections.length, 0);
});

for (const kind of ['bus', 'challenge', 'poll', 'visible', 'transient']) {
  test(`rendered message center action reaches ${kind} recovery and supports cancellation`, async t => {
    const f = await nativeRootRuntime(t, kind !== 'visible');
    if (kind === 'bus') f.state.pollReply = () => loss(403, false);
    if (kind === 'challenge') f.state.pollReply = () => ({ ...json({}, 403), headers: { 'cf-mitigated': 'challenge' } });
    if (kind === 'visible') f.state.sessionReply = () => json({}, 503);
    await f.start();
    if (kind === 'poll') { f.state.sessionReply = () => loss(403); await f.advance(300000); }
    if (kind === 'transient') { f.state.sessionReply = () => json({}, 503); await f.page.checkCurrentUser(); }
    const panel = center(f), reads = f.sessionReads();
    f.state.pollReply = () => new Promise(() => {}); f.state.sessionReply = () => json({ current_user: alice });
    if (kind === 'transient') panel.find('LoadStateView').args[0].onRetry();
    else {
      const challenge = kind === 'challenge', click = panel.find('Button', challenge ? '手动验证' : '重新登录')?.props.onClick;
      assert.ok(click, 'manual action must be labeled and reachable');
      click(); click(); assert.equal(f.page.activeSheet, challenge ? 2 : 1);
      if (challenge) f.page.closeChallengePage(); else f.page.closeLoginPage();
      rootSheetDisappear(f)();
      await f.foreground(false); await f.foreground(true); assert.equal(f.sessionReads(), reads);
      click(); assert.equal(f.page.isSheetVisible, true);
      if (challenge) {
        const prior = f.config.nativeReply;
        f.config.nativeReply = request => {
          if (!request.url.endsWith('/latest.json')) return prior(request);
          assert.deepEqual({ ...request.headers }, { Accept: 'application/json',
            Cookie: 'cf_clearance=visible-manual-clearance', 'User-Agent': 'ArkWeb/fixture' });
          return json({ topic_list: { topics: [] } });
        };
        f.page.showToast = () => {};
        const clearance = f.context.NativeClearanceContext ?? f.run('NativeClearanceContext');
        await f.page.handleChallengeResolved({ ...clearance.ticket(), value: 'visible-manual-clearance', userAgent: 'ArkWeb/fixture' });
      }
      else await renderLoginPage(f).signalLoginSuccess('pageEnd');
    }
    await f.page.nativeSessionTask; await f.drain();
    if (kind === 'challenge') {
      const checks = f.wire.filter(row => row.url === 'https://linux.do/latest.json');
      assert.equal(checks.length, 1, 'a manual confirmation permits one account-free public check with the current visible proof');
      assert.deepEqual({ ...checks[0].headers }, { Accept: 'application/json',
        Cookie: 'cf_clearance=visible-manual-clearance', 'User-Agent': 'ArkWeb/fixture' });
      assert.equal(checks[0].verb, 'GET');
      assert.equal(checks[0].configuration.security.remoteValidation, 'system');
      assert.equal(checks[0].configuration.transfer.autoRedirect, false);
      const identity = f.wire.filter(row => row.url.endsWith('/session/current.json')).at(-1);
      assert.ok(f.wire.indexOf(identity) > f.wire.indexOf(checks[0]), 'restore waits for the public check');
      assert.match(identity.headers.Cookie, /cf_clearance=visible-manual-clearance/);
      assert.equal(identity.headers['User-Agent'], 'ArkWeb/fixture');
      assert.doesNotMatch(await f.secret(alice.id), /clearance|ArkWeb/);
    }
    assert.equal(f.sessionReads(), reads + 1); assert.ok(f.context.NativeAccountContext.get()?.owns());
    assert.equal(f.page.isSheetVisible, false);
    assert.ok(f.wire.every(r => r.verb === 'GET' || r.url.includes('/message-bus/')));
  });
}

for (const result of ['challenge', 'unexpected payload', 'network change', 'session replacement']) {
  test(`paused message recovery cannot grant account access after ${result}`, async t => {
    const f = await nativeRootRuntime(t);
    f.state.pollReply = () => ({ ...json({}, 403), headers: { 'cf-mitigated': 'challenge' } });
    await f.start();
    const before = f.sessionReads(), previous = await f.secret(alice.id);
    const held = Promise.withResolvers(), notices = [];
    t.after(() => held.resolve(json({}, 403)));
    f.page.showToast = text => notices.push(text);
    f.context.ChallengeRecoveryEventBus.requestManual();
    const prior = f.config.nativeReply;
    f.config.nativeReply = r => r.url.endsWith('/latest.json') ? held.promise : prior(r);
    const proof = f.context.NativeClearanceContext;
    const pending = f.page.handleChallengeResolved({ ...proof.ticket(), value: 'current', userAgent: 'Visible UA' });
    assert.equal(f.page.isSheetVisible, true, 'keep manual verification visible while its account-free check runs');
    await f.drain();
    const checks = f.wire.filter(row => row.url.endsWith('/latest.json'));
    assert.equal(checks.length, 1);
    assert.deepEqual({ ...checks[0].headers }, { Accept: 'application/json', Cookie: 'cf_clearance=current', 'User-Agent': 'Visible UA' });
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.sessionReads(), before);
    if (result === 'network change') proof.networkChanged();
    if (result === 'session replacement') {
      f.state.pollReply = () => new Promise(() => {});
      f.context.SessionEventBus.notifySessionChanged();
      await f.page.nativeSessionTask;
      await f.drain();
    }
    const owner = f.context.NativeAccountContext.get(), reads = f.sessionReads();
    held.resolve(result === 'challenge' ? { ...json({}, 403), headers: { 'cf-mitigated': 'challenge' } }
      : json(result === 'unexpected payload' ? {} : { topic_list: { topics: [] } }));
    const diagnostic = await pending; await f.drain();
    assert.equal(f.recovery.recovered, 0);
    assert.equal(f.sessionReads(), reads);
    assert.equal(f.context.NativeAccountContext.get(), owner);
    assert.equal(await f.secret(alice.id), previous);
    assert.equal(f.wire.filter(row => row.url.endsWith('/latest.json')).length, 1);
    assert.equal(f.page.challengeRecovery.getState(), f.context.ChallengeRecoveryState.DISMISSED);
    if (result === 'session replacement') assert.deepEqual(notices, []);
    else {
      assert.equal(f.page.nativeRealtimePaused, true);
      assert.equal(f.context.LoginGate.isLoggedIn(), false);
      assert.match(diagnostic, /原生复核/);
      assert.equal(f.page.isSheetVisible, true);
      assert.deepEqual(notices, []);
    }
  });
}

const verifyReply = () => ({ ...json({}, 403), headers: { 'cf-mitigated': 'challenge' } });

async function challengedLogin(t, fromVault = false) {
  const f = await nativeRootRuntime(t, fromVault);
  const notices = [];
  f.page.showToast = value => notices.push(value);
  f.state.sessionReply = verifyReply;
  await f.start();
  assert.equal(f.page.isSheetVisible, false);
  assert.equal(f.sessionReads(), 1);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(!!await f.secret(alice.id), fromVault);
  const panel = center(f);
  const manual = panel.find('Button', '手动验证');
  assert.ok(manual, 'a challenge on the first identity read needs a visible manual action');
  await f.foreground(false); await f.foreground(true); await f.advance(1000);
  assert.equal(f.sessionReads(), 1, 'no retry on visibility change');
  manual.props.onClick();
  assert.equal(f.page.activeSheet, 2);
  const finish = () => f.page.handleChallengeResolved({ ...f.context.NativeClearanceContext.ticket(),
    value: 'after-visible-verification', userAgent: 'Human browser' });
  return { ...f, finish, notices };
}

for (const fromVault of [false, true]) {
  test(`${fromVault ? 'restoring a saved session' : 'first login'} explains the correct manual verification step`, async t => {
    const f = await nativeRootRuntime(t, fromVault);
    f.page.showToast = () => {};
    f.state.sessionReply = verifyReply;
    await f.start();
    const panel = center(f);
    assert.ok(panel.labels().includes('需要访问验证'));
    assert.match(panel.labels().join(' '), /Linux\.DO/);
    assert.equal(panel.labels().some(label => label.includes('5 分钟')), !fromVault);
    assert.ok(panel.find('Button', '手动验证'));
    assert.equal(panel.find('Button', '立即登录'), undefined);
    assert.equal(f.page.isSheetVisible, false);
    assert.equal(f.sessionReads(), 1);
  });

  test(`${fromVault ? 'stored account' : 'fresh login'} only grants access after visible verification and a new identity read`, async t => {
    const f = await challengedLogin(t, fromVault);
    const held = Promise.withResolvers();
    t.after(() => held.resolve(json({}, 401)));
    f.state.sessionReply = () => held.promise;
    f.config.header = '_t=unrelated-other-account';
    const confirmed = f.finish();
    await f.drain();
    assert.deepEqual(f.wire.map(row => row.url), ['https://linux.do/session/current.json',
      'https://linux.do/latest.json', 'https://linux.do/session/current.json']);
    assert.ok(f.wire.every(row => row.verb === 'GET'));
    assert.deepEqual({ ...f.wire[1].headers }, { Accept: 'application/json',
      Cookie: 'cf_clearance=after-visible-verification', 'User-Agent': 'Human browser' });
    assert.equal(f.wire[2].headers.Cookie, (fromVault ? '_t=saved-native' : '_t=alice-token; _forum_session=session') +
      '; cf_clearance=after-visible-verification');
    assert.equal(f.wire[2].headers['User-Agent'], 'Human browser');
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(!!await f.secret(alice.id), fromVault);
    assert.equal(f.effects.cookieReads, fromVault ? 0 : 1, 'no hidden Web cookie read on recovery');
    held.resolve(json({ current_user: alice }));
    await confirmed; await f.page.nativeSessionTask; await f.drain();
    assert.ok(f.context.NativeAccountContext.get()?.owns());
    assert.equal(f.context.LoginGate.isLoggedIn(), true);
    assert.equal(f.page.nativeRealtimePaused, false);
    assert.equal(f.sessionReads(), 2);
    assert.doesNotMatch(await f.secret(alice.id), /clearance|browser|unrelated/);
    assert.deepEqual(f.web, []);
  });
}

for (const reason of ['dismiss', 'swipe', 'timeout', 'network', 'logout', 'settings', 'site', 'failed public check', 'second challenge']) {
  test(`fresh login cannot resume a discarded candidate after ${reason}`, async t => {
    const f = await challengedLogin(t);
    if (reason === 'dismiss') f.page.closeChallengePage();
    if (reason === 'swipe') rootSheetDisappear(f)();
    if (reason === 'timeout') await f.advance(301000);
    if (reason === 'network') f.context.NativeClearanceContext.networkChanged();
    if (reason === 'site') f.site.epoch++;
    if (reason === 'logout') f.page.applyLoggedOut();
    if (reason === 'settings') f.context.SessionEventBus.notifySessionChanged('doh-settings');
    if (reason === 'failed public check') {
      const prior = f.config.nativeReply;
      f.config.nativeReply = r => r.url.endsWith('/latest.json') ? verifyReply() : prior(r);
      await f.finish(); f.config.nativeReply = prior;
    }
    if (reason === 'second challenge') {
      await f.finish(); await f.page.nativeSessionTask; await f.drain();
      assert.equal(f.sessionReads(), 2);
    }
    if (!f.page.isSheetVisible) {
      if (f.page.activeSheet !== 0) rootSheetDisappear(f)();
      f.context.ChallengeRecoveryEventBus.requestManual();
    }
    f.state.sessionReply = () => json({ current_user: alice });
    await f.finish(); await f.page.nativeSessionTask; await f.drain();
    assert.equal(f.sessionReads(), reason === 'second challenge' ? 2 : 1);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(await f.secret(alice.id), undefined);
    assert.equal(f.effects.cookieReads, 1);
    assert.equal(f.wire.some(row => row.verb !== 'GET'), false);
  });
}

for (const during of ['public request', 'identity request', 'vault write']) {
  test(`network changes during ${during} cannot publish a resumed login`, async t => {
    const f = await challengedLogin(t);
    const held = Promise.withResolvers(), entered = Promise.withResolvers();
    t.after(() => held.resolve());
    const pause = async () => { entered.resolve(); await held.promise; };
    const prior = f.config.nativeReply;
    if (during === 'public request') f.config.nativeReply = async r => {
      if (r.url.endsWith('/latest.json')) await pause();
      return prior(r);
    };
    f.state.sessionReply = async () => {
      if (during === 'identity request') await pause();
      return json({ current_user: alice });
    };
    if (during === 'vault write') f.config.beforeWrite = pause;
    const finished = f.finish();
    rootSheetDisappear(f)();
    await entered.promise;
    f.context.NativeClearanceContext.networkChanged();
    held.resolve();
    await finished; await f.page.nativeSessionTask; await f.drain();
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(await f.secret(alice.id), undefined);
    assert.equal(f.page.pendingLogin, undefined);
    assert.equal(f.sessionReads(), during === 'public request' ? 1 : 2);
  });
}

for (const during of ['original sign-in', 'verified resume']) {
  for (const interruption of ['session', 'logout', 'proof replacement']) {
    test(`${interruption} during ${during} event prevents dispatch of the stale identity read`, async t => {
      const f = during === 'original sign-in' ? await nativeRootRuntime(t, false) : await challengedLogin(t);
      const bus = f.context.SessionEventBus, proof = f.context.NativeClearanceContext;
      f.state.sessionReply = () => json({ current_user: alice });
      const reads = f.sessionReads();
      const stop = bus.subscribe(() => {
        stop();
        if (interruption === 'session') bus.notifySessionChanged('doh-settings');
        if (interruption === 'logout') f.page.applyLoggedOut();
        if (interruption === 'proof replacement') proof.accept({ ...proof.ticket(), value: 'other', userAgent: 'other browser' });
      });
      if (during === 'original sign-in') await f.start();
      else await f.finish();
      await f.page.nativeSessionTask; await f.drain();
      assert.equal(f.sessionReads(), reads);
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      assert.equal(f.page.pendingLogin, undefined);
      assert.equal(await f.secret(alice.id), undefined);
    });
  }
}

test('a later visible sign-in supersedes a first login whose public confirmation is still in flight', async t => {
  const f = await challengedLogin(t);
  const held = Promise.withResolvers(), prior = f.config.nativeReply;
  t.after(() => held.resolve(json({}, 403)));
  f.config.nativeReply = r => r.url.endsWith('/latest.json') ? held.promise : prior(r);
  const old = f.finish();
  rootSheetDisappear(f)(); await f.drain();
  f.config.header = '_t=bob-token; _forum_session=bob-session';
  f.state.sessionReply = () => json({ current_user: bob });
  f.state.bootstrap = () => html(bob);
  await f.start();
  held.resolve(json({ topic_list: { topics: [] } }));
  await old; await f.drain();
  assert.equal(f.context.NativeAccountContext.get().accountId, String(bob.id));
  assert.equal(f.sessionReads(), 2);
  assert.equal(await f.secret(alice.id), undefined);
  assert.equal(JSON.parse(await f.secret(bob.id)).authToken, 'bob-token');
  assert.equal(f.effects.cookieReads, 2);
});

function liveCenter(f) {
  const panel = center(f);
  // Deliver synchronous changes of watched fields only, never pull state after the event.
  for (const [, key] of readEts('views/pages/RootTabPage').matchAll(/@Watch\('onMessageCenterHostChanged'\) private (\w+)/g)) {
    let value = f.page[key];
    Object.defineProperty(f.page, key, { get: () => value, set(next) {
      if (value !== next) { value = next; panel.page.syncHostState(); }
    } });
  }
  return panel;
}

for (const reason of ['timeout', 'network change']) {
  test(`mounted first-login prompt releases the pending credential and offers sign-in on ${reason}`, async t => {
    const f = await nativeRootRuntime(t, false);
    f.page.showToast = () => {};
    f.state.sessionReply = verifyReply;
    await f.start();
    const pending = f.page.pendingLogin, panel = liveCenter(f);
    assert.ok(pending && panel.find('Button', '手动验证'));
    if (reason === 'timeout') await f.advance(300001);
    else f.context.NativeClearanceContext.networkChanged();
    assert.equal(f.page.pendingLogin, undefined, 'do not retain a login for an invalid network');
    assert.equal(pending.credential, undefined);
    panel.render();
    assert.equal(panel.find('Button', '手动验证'), undefined);
    assert.ok(panel.labels().includes('登录状态未确认'));
    assert.doesNotMatch(panel.labels().join(' '), /5 分钟/);
    assert.equal(f.page.isSheetVisible, false);
    assert.equal(f.sessionReads(), 1);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(await f.secret(alice.id), undefined);
    panel.find('Button', '重新登录').props.onClick();
    assert.equal(f.page.activeSheet, 1);
  });
}

for (const failed of [false, true]) test(`mounted center observes revocation even if already failed=${failed}`, async t => {
  const f = await nativeRootRuntime(t); await f.start();
  if (failed) { f.state.sessionReply = () => json({}, 503); await f.page.checkCurrentUser(); }
  const panel = liveCenter(f);
  const prior = f.config.nativeReply;
  f.config.nativeReply = r => r.url.endsWith('/notifications.json') ? loss(403) : prior(r);
  await f.bridge.getJson('/notifications.json'); await f.drain(); panel.render();
  assert.equal(panel.find('NotificationPage'), undefined);
  const login = panel.find('Button', '重新登录'); assert.ok(login);
  login.props.onClick(); assert.equal(f.page.activeSheet, 1);
});

for (const source of ['native-account-read', 'notification-poll']) {
  test(`direct ${source} logout signal also fences a still attached reader and stale write`, async t => {
    const f = await nativeRootRuntime(t); await f.start();
    const previous = f.bridge.bindAudience(), bus = f.context.SessionEventBus, wire = f.wire.length;
    bus.notifySessionRejected({ source, statusCode: 403, loggedOutByServer: true, anonymousConfirmed: false,
      tokenDeclaredDead: false, siteEpoch: f.context.CurrentSite.epoch, sessionVersion: bus.getCurrentVersion() });
    assert.equal(previous.audienceCurrent(), false); assert.equal(f.bridge.canFetch(), false);
    assert.equal((await previous.postForm('/posts', 'raw=old')).success, false);
    await f.foreground(false); await f.foreground(true); assert.equal(f.wire.length, wire);
    assert.equal(f.context.LoginGate.isLoggedIn(), false); assert.ok(await f.secret(alice.id));
  });
}
