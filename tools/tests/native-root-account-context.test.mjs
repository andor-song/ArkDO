import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear } from './helpers/arkui-vm.mjs';
import { startupFixture, fixture, renderLoginPage, alice, bob, json, settle } from './helpers/native-root-account.mjs';

// All identity decisions use real Root -> session -> AuthService -> RCP/vault
// code. Only the shared helper's platform, UI and SDK boundaries are synthetic.
async function setup(t, entry = 'restore', snapshot = alice) {
  const f = entry === 'cachedSignIn' ? fixture() : await startupFixture(entry === 'signIn' ? null : snapshot);
  if (entry === 'cachedSignIn') {
    // A stale display snapshot/old installation toggle is not authority.
    // The replacement for legacy handoff is a user-completed visible sign-in.
    f.page.nativeSessionMode = false;
    f.page.currentUser = snapshot;
    f.context.LoginGate.setLoggedIn(true);
  }
  t.after(() => f.page.resetNativeAccountReads());
  f.start = async () => {
    if (entry !== 'restore') {
      if (entry === 'signIn') f.page.prepareTransport();
      f.page.openLoginPage();
      await renderLoginPage(f).signalLoginSuccess('pageEnd');
      rootSheetDisappear(f)();
      return f.page.nativeSessionTask;
    }
    f.page.prepareTransport();
    return f.page.nativeSessionTask;
  };
  return f;
}

function grant(f, id = '104', username = 'alice') {
  const value = f.context.NativeAccountContext.get();
  assert.ok(value, 'a ready independently verified native session must publish');
  assert.equal(value.accountId, id);
  assert.equal(value.username, username);
  assert.equal(value.owns(), true);
  assert.deepEqual(Object.keys(value).sort(), ['accountId', 'owns', 'username'], 'the grant is credential/client-free');
  return value;
}

function observe(f) {
  let notifications = 0;
  const unsubscribe = f.context.NativeAccountContext.subscribe(() => notifications++);
  return { count: () => notifications, unsubscribe };
}

function invalidate(f, lifecycle) {
  // A replacement restore must not hide an old grant with another successful one.
  f.config.nativeReply = () => json({}, 503);
  if (lifecycle === 'reset') f.page.resetNativeAccountReads();
  if (lifecycle === 'logout') f.page.applyLoggedOut();
  if (lifecycle === 'anonymous') return f.page.applyConfirmedAnonymous(f.page.sessionCheckSequence, false);
  if (lifecycle === 'destroy') f.page.aboutToDisappear();
  if (lifecycle === 'site') {
    f.site.epoch++;
    f.site.isLinuxDo = false;
    f.page.handleSiteChanged();
  }
  if (lifecycle === 'session') {
    f.config.legacyUser = null;
    f.page.handleSessionChanged(f.context.SessionEventBus.notifySessionChanged());
  }
}

for (const entry of ['restore', 'signIn', 'cachedSignIn']) {
  // Catches publication from a UI snapshot/LoginGate rather than result.user.
  test(`${entry} publishes only the verified native numeric ID and username`, async t => {
    const f = await setup(t, entry, { ...alice, username: 'cached-ui-name' });
    f.config.nativeUser = entry !== 'restore' ? bob : { ...alice, username: 'verified-name' };
    const events = observe(f);
    t.after(events.unsubscribe);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    await f.start();
    grant(f, entry !== 'restore' ? '105' : '104', entry !== 'restore' ? 'bob' : 'verified-name');
    assert.equal(events.count(), 1);
    assert.equal(f.wire.length, 1, 'one independent native identity read');
    assert.equal(f.effects.webInit, 0, 'Root success continuation never prewarms Web; actual visible-page gate is covered separately');
    assert.deepEqual(f.web, []);
    assert.equal(f.effects.cookieReads, entry === 'restore' ? 0 : 1);
    assert.ok(await f.secret(entry !== 'restore' ? 105 : 104));
  });

  // Catches publishing hints before the independent native probe completes.
  test(`${entry} publishes nothing while verification is pending, then publishes the ready result`, async t => {
    const f = await setup(t, entry);
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    t.after(() => reply.resolve(json({ current_user: alice })));
    f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
    const events = observe(f);
    t.after(events.unsubscribe);
    const pending = f.start();
    await entered.promise;
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(events.count(), 0);
    reply.resolve(json({ current_user: alice }));
    await pending;
    grant(f);
    assert.equal(events.count(), 1);
  });

  for (const [label, status, body, headers] of [
    ['unavailable', 503, {}], ['ordinary forbidden', 403, {}],
    ['expired', 401, {}], ['anonymous', 200, { current_user: null }],
    ['challenge', 403, { error_type: 'not_logged_in' }, { 'cf-mitigated': 'challenge' }],
    ['invalid numeric ID', 200, { current_user: { id: 0, username: 'alice' } }],
    ['unsafe integer ID', 200, { current_user: { id: 9007199254740992, username: 'alice' } }],
    ['missing username', 200, { current_user: { id: 104 } }],
    ['unsafe username', 200, { current_user: { id: 104, username: 'unsafe name' } }]
  ]) {
    test(`${entry} ${label} cannot publish cached UI, cookie, or LoginGate hints`, async t => {
      const f = await setup(t, entry);
      f.config.nativeReply = () => ({ ...json(body, status), headers: { 'content-type': 'application/json', ...headers } });
      const events = observe(f);
      t.after(events.unsubscribe);
      await f.start();
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      // Invalid result.user may be rejected by the context itself; never authorizes.
      assert.equal(f.effects.webInit, 0);
      await settle();
      assert.equal(f.wire.length, 1, 'failure/challenge cannot launch automatic recovery or replay');
      assert.equal(!!f.page.verificationRequired, label === 'challenge');
      assert.equal(!!f.page.pendingLogin, label === 'challenge' && entry !== 'restore');
      if (f.page.pendingLogin) assert.match(f.effects.notices.at(-1), /5 分钟.*消息.*手动验证/);
      assert.deepEqual(f.web, []);
    });
  }

  for (const lifecycle of ['reset', 'logout', 'anonymous', 'destroy', 'site', 'session']) {
    // Catches retaining an old grant/subscriber until the next context.get().
    test(`${entry} ${lifecycle} revokes an already published grant synchronously`, async t => {
      const f = await setup(t, entry);
      await f.start();
      const old = grant(f);
      const events = observe(f);
      t.after(events.unsubscribe);
      const cleanup = invalidate(f, lifecycle);
      assert.equal(old.owns(), false);
      assert.equal(events.count(), 1, 'subscribers must be told without a get()');
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      await cleanup;
      await f.page.nativeSessionTask;
      await settle();
      assert.equal(f.context.NativeAccountContext.get(), undefined);
    });
  }

  for (const lifecycle of ['reset', 'logout', 'anonymous', 'destroy', 'site', 'session']) {
    test(`${entry} late verification after ${lifecycle} never publishes`, { timeout: 5000 }, async t => {
      const f = await setup(t, entry);
      const entered = Promise.withResolvers(), reply = Promise.withResolvers();
      t.after(() => reply.resolve(json({ current_user: alice })));
      f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
      const events = observe(f);
      t.after(events.unsubscribe);
      const pending = f.start();
      await entered.promise;
      const cleanup = invalidate(f, lifecycle);
      assert.equal(f.wire[0].handle.closed, true);
      reply.resolve(json({ current_user: alice }));
      await pending;
      await cleanup;
      await f.page.nativeSessionTask;
      await settle();
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      assert.equal(events.count(), 0);
      assert.deepEqual(f.web, [], 'session changes cannot revive a retired hidden host');
    });
  }
}

test('a fresh guest with persisted LoginGate and cookie hints has no native account authority', async t => {
  const f = await setup(t, 'restore', null);
  f.context.LoginGate.setLoggedIn(true);
  f.context.LoginGate.setUserPrivileges(4, true);
  const events = observe(f);
  t.after(events.unsubscribe);
  await f.start();
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(events.count(), 0);
  assert.equal(f.wire.length, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.effects.webInit, 0);
});

test('native restore identity mismatch never publishes the cached account or the other account', async t => {
  const f = await setup(t, 'restore');
  f.config.nativeUser = bob;
  const events = observe(f);
  t.after(events.unsubscribe);
  await f.start();
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(events.count(), 0);
  assert.equal(await f.secret(104), undefined);
  assert.equal(await f.secret(105), undefined);
});

test('cached visible sign-in with missing new cookies cannot fall back to the old account vault', async t => {
  const f = await setup(t, 'cachedSignIn');
  await new f.context.NativeCredentialVault('forum', '104').save('{"mode":"cookie","authToken":"old-native"}');
  const secret = await f.secret(104);
  f.config.header = undefined;
  await f.start();
  await settle();
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.page.currentUser, undefined, 'a completed visible login discards the old display hint');
  assert.equal(f.effects.cookieReads, 1, 'only the explicit visible success may read the Web cookie header');
  assert.equal(await f.secret(104), secret, 'uncertain new login does not delete an unrelated saved credential');
  assert.equal(f.wire.length, 0, 'never silently restore the old account after an unreadable new login');
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, []);
});

for (const entry of ['restore', 'cachedSignIn']) {
  test(`${entry} same-account replacement permanently fences the old grant and its stale release`, async t => {
    const f = await setup(t, entry);
    await f.start();
    const old = grant(f), staleRelease = f.page.releaseNativeAccountContext;
    assert.equal(typeof staleRelease, 'function');
    if (entry === 'restore') await f.page.activateNativeSession();
    else await f.start();
    const current = grant(f);
    assert.notEqual(current, old);
    assert.equal(old.owns(), false);
    const events = observe(f);
    t.after(events.unsubscribe);
    staleRelease();
    assert.equal(f.context.NativeAccountContext.get(), current);
    assert.equal(events.count(), 0);
    assert.equal(current.owns(), true);
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), entry === 'restore' ? 0 : 2);
    assert.equal(f.site.epoch, 1);
  });
}

test('backgrounding Root does not revoke a verified account grant or publish a replacement', async t => {
  const f = await setup(t);
  f.load('services/session/AppStateEventBus', ['AppStateEventBus']);
  await f.start();
  const current = grant(f);
  const events = observe(f);
  t.after(events.unsubscribe);
  f.context.AppStateEventBus.notifyForegroundChanged(false);
  f.page.handleAppForegroundChanged(false);
  assert.equal(f.context.NativeAccountContext.get(), current);
  assert.equal(current.owns(), true);
  assert.equal(events.count(), 0);
  assert.equal(f.wire.length, 1);
});

// Removing the upstream revocation subscription must fail these cases before
// any get(): a polling-only ownership predicate cannot cancel another domain's I/O.
for (const [label, status, headers, retained] of [
  ['auth cookie removal', 200, { 'set-cookie': '_t=; Path=/; Max-Age=0' }, false],
  ['server logout', 404, { 'discourse-logged-out': '1' }, false],
  ['nonterminal 200 rejection', 200, { 'discourse-logged-out': '1' }, true],
  ['uncertain 503 rejection', 503, { 'discourse-logged-out': '1' }, true]
]) {
  test(`${label} immediately cancels a captured context subscriber without a server reply or get()`, async t => {
    const f = await setup(t);
    await f.start();
    const captured = grant(f);
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    const transport = new f.context.NativeRcpTransport('https://linux.do', () => f.config.dns, captured.owns);
    t.after(() => { transport.dispose(); reply.resolve(json({ late: true })); });
    let cancellations = 0;
    const unsubscribe = f.context.NativeAccountContext.subscribe(() => {
      if (!captured.owns()) { cancellations++; transport.cancelPending(); }
    });
    t.after(unsubscribe);
    f.config.nativeReply = request => {
      if (request.url.endsWith('/context-subscriber.json')) { entered.resolve(); return reply.promise; }
      return { ...json({ notifications: [] }, status), headers: { 'content-type': 'application/json', ...headers } };
    };
    let outcome;
    const pending = transport.fetch('/context-subscriber.json', 'GET', {}, undefined, captured.owns)
      .then(value => { outcome = { value }; }, error => { outcome = { error }; });
    await entered.promise;
    const { handle: subscriberHandle, sdkRequest } = f.wire.find(row => row.url.endsWith('/context-subscriber.json'));
    assert.equal(subscriberHandle.closed, false);
    await f.bridge.nativeAccountReads.getJson('/notifications.json');
    assert.equal(captured.owns(), false, 'upstream known revocation must fence the captured grant');
    assert.equal(cancellations, 1, 'the subscriber must hear revocation before context.get()');
    assert.equal(subscriberHandle.lastCancelled, sdkRequest, 'cancel the exact subscriber request immediately');
    assert.equal(subscriberHandle.cancelled, 1);
    await settle();
    assert.equal(outcome?.error?.code, f.context.NativeTransportCode.CANCELLED, 'subscriber settles without server reply');
    await pending;
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    await settle();
    assert.equal(await f.secret(104), retained ? '{"mode":"cookie","authToken":"saved-native"}' : undefined,
      'revocation and durable credential expiry are distinct decisions');
    assert.equal(f.wire.length, 3);
    assert.equal(f.effects.webInit, 0);
    assert.deepEqual(f.web, []);
  });
}

for (const cause of ['client disposal', 'session disposal', 'upstream site invalidation', 'upstream session invalidation']) {
  test(`${cause} notifies context subscribers even without a Root reset`, async t => {
    const f = await setup(t);
    await f.start();
    const captured = grant(f);
    const events = observe(f);
    t.after(events.unsubscribe);
    const sequence = f.page.nativeSessionSequence;
    if (cause === 'client disposal') f.bridge.nativeAccountReads.dispose();
    if (cause === 'session disposal') f.page.nativeAccountSession.dispose();
    if (cause === 'upstream site invalidation') {
      f.site.epoch++;
      f.site.notify();
      f.site.epoch--; // ABA may not resurrect an old authority token.
    }
    if (cause === 'upstream session invalidation') {
      f.page.unsubscribeSessionChanged();
      f.context.SessionEventBus.notifySessionChanged();
    }
    assert.equal(f.page.nativeSessionSequence, sequence, 'Root reset is deliberately absent');
    assert.equal(captured.owns(), false);
    assert.equal(events.count(), 1, 'upstream must push revocation without a get()');
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.wire.length, 1);
    assert.deepEqual(f.web, []);
  });
}

test('an upstream-revoked client cannot mint fresh authority without a newly verified session', async t => {
  const f = await setup(t);
  await f.start();
  const client = f.bridge.nativeAccountReads;
  const authority = f.page.nativeAccountSession.verifiedAuthority(client);
  assert.ok(authority);
  assert.deepEqual(Object.keys(authority).sort(), ['owns', 'subscribeRevoked']);
  f.site.notify(); // same Root/session identity; only the upstream lifetime changed
  assert.equal(authority.owns(), false);
  assert.equal(client.captureAuthority().owns(), false, 'recapturing liveness must not heal a revoked client');
  assert.equal(f.page.nativeAccountSession.verifiedAuthority(client), undefined);
});

test('verified authority is unavailable to a pending candidate or an unrelated native client', async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers(), reply = Promise.withResolvers();
  t.after(() => reply.resolve(json({ current_user: alice })));
  f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
  const pending = f.start();
  await entered.promise;
  const session = f.page.nativeAccountSession;
  assert.equal(session.verifiedAuthority(session.candidate), undefined);
  reply.resolve(json({ current_user: alice }));
  await pending;
  const stranger = new f.context.NativeRcpClient({ mode: 'cookie', authToken: 'not-verified' },
    () => f.config.dns, () => true);
  t.after(() => stranger.dispose());
  assert.equal(session.verifiedAuthority(stranger), undefined);
  assert.equal(session.verifiedAuthority(f.bridge.nativeAccountReads).owns(), true);
});

test('authority revocation isolates listeners, respects unsubscribe and reports late subscribers immediately', async t => {
  const f = await setup(t);
  await f.start();
  const authority = f.page.nativeAccountSession.verifiedAuthority(f.bridge.nativeAccountReads);
  let notified = 0, removed = 0;
  authority.subscribeRevoked(() => { throw Error('subscriber disposed'); });
  authority.subscribeRevoked(() => notified++);
  authority.subscribeRevoked(() => removed++)();
  f.site.notify();
  assert.equal(notified, 1);
  assert.equal(removed, 0);
  authority.subscribeRevoked(() => notified++)();
  assert.equal(notified, 2, 'a late subscriber cannot miss an already known revocation');
  f.site.notify();
  assert.equal(notified, 2, 'revoked subscriptions are one-shot');
});

for (const [label, cookies, expected] of [
  ['auth token rotation', ['_t=rotated-token; Path=/; Secure'], { mode: 'cookie', authToken: 'rotated-token' }],
  ['session cookie rotation', ['_forum_session=rotated-session; Path=/'],
    { mode: 'cookie', authToken: 'saved-native', sessionCookie: 'rotated-session' }],
  ['auxiliary session cookie removal', ['_forum_session=; Path=/; Max-Age=0'], { mode: 'cookie', authToken: 'saved-native' }]
]) {
  test(`${label} retains the same verified grant and updates only the native vault`, async t => {
    const f = await setup(t);
    if (label === 'auxiliary session cookie removal') {
      await new f.context.NativeCredentialVault('forum', '104')
        .save(JSON.stringify({ mode: 'cookie', authToken: 'saved-native', sessionCookie: 'prior-session' }));
    }
    await f.start();
    const current = grant(f);
    const events = observe(f);
    t.after(events.unsubscribe);
    f.config.nativeReply = () => ({ ...json({ notifications: [] }),
      headers: { 'content-type': 'application/json', 'set-cookie': cookies } });
    const result = await f.bridge.nativeAccountReads.getJson('/notifications.json');
    await settle();
    assert.equal(result.success, true);
    assert.equal(current.owns(), true);
    assert.equal(events.count(), 0, 'valid rotation is not an authority revocation/renewal');
    assert.equal(f.context.NativeAccountContext.get(), current);
    assert.deepEqual(JSON.parse(await f.secret(104)), expected);
    assert.equal(f.effects.cookieReads, 0);
    assert.equal(f.effects.webInit, 0);
    assert.deepEqual(f.web, []);
  });
}

test('a challenged read cannot renew a grant or accept cookie hints from the challenge', async t => {
  const f = await setup(t);
  await f.start();
  const current = grant(f), secret = await f.secret(104);
  const events = observe(f);
  t.after(events.unsubscribe);
  f.config.nativeReply = () => ({ ...json({ error_type: 'not_logged_in' }, 403),
    headers: { 'content-type': 'application/json', 'cf-mitigated': 'challenge', 'set-cookie': '_t=; Path=/; Max-Age=0' } });
  const result = await f.bridge.nativeAccountReads.getJson('/notifications.json');
  await settle();
  assert.equal(result.error.requiresChallenge, true);
  assert.equal(f.context.NativeAccountContext.get(), current);
  assert.equal(current.owns(), true);
  assert.equal(events.count(), 0, 'a challenge is not a new verified identity');
  assert.equal(await f.secret(104), secret);
  assert.equal(f.wire.length, 2, 'no automatic verification/replay');
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, []);
});

for (const entry of ['signIn', 'cachedSignIn']) {
  test(`${entry} cannot publish when verified credentials cannot be saved`, async t => {
    const f = await setup(t, entry);
    f.config.storageError = true;
    const events = observe(f);
    t.after(events.unsubscribe);
    await f.start();
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(events.count(), 0);
    assert.equal(await f.secret(104), undefined);
    assert.equal(f.wire.length, 1);
  });
}

for (const entry of ['restore', 'signIn', 'cachedSignIn']) {
  test(`${entry} upstream invalidation during verified credential persistence cannot publish`, async t => {
    const f = await setup(t, entry);
    const entered = Promise.withResolvers(), persist = Promise.withResolvers();
    t.after(() => persist.resolve());
    f.config.beforeWrite = () => { entered.resolve(); return persist.promise; };
    f.config.nativeReply = () => ({ ...json({ current_user: alice }),
      headers: { 'content-type': 'application/json', 'set-cookie': '_t=verified-rotation; Path=/' } });
    const events = observe(f);
    t.after(events.unsubscribe);
    const pending = f.start();
    await entered.promise;
    // Deliberately no Root handler/generation change: the upstream authority
    // that performed verification must itself be fenced, not recaptured later.
    f.site.notify();
    persist.resolve();
    await pending;
    assert.equal(events.count(), 0, 'a ready result must retain the authority that verified it');
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.wire.length, 1);
    assert.deepEqual(f.web, []);
  });
}

for (const [label, response, revoked] of [
  ['401', () => json({}, 401), true],
  ['not logged in', () => json({ error_type: 'not_logged_in' }, 403), true],
  ['confirmed anonymous', () => json({ current_user: null }), true],
  ['identity mismatch', () => json({ current_user: bob }), true],
  ['unavailable', () => json({}, 503), false],
  ['ordinary forbidden', () => json({}, 403), false]
]) {
  test(`native identity recheck ${label} ${revoked ? 'revokes' : 'preserves'} the verified grant`, async t => {
    const f = await setup(t);
    await f.start();
    const current = grant(f);
    const events = observe(f);
    t.after(events.unsubscribe);
    f.config.nativeReply = response;
    await f.page.checkNativeCurrentUser();
    assert.equal(current.owns(), !revoked);
    assert.equal(events.count(), revoked ? 1 : 0);
    assert.equal(f.context.NativeAccountContext.get(), revoked ? undefined : current);
    assert.equal(f.wire.length, 2);
    assert.equal(f.effects.webInit, 0);
    assert.deepEqual(f.web, []);
  });
}

const bootstrap = () => ({ statusCode: 200, headers: { 'content-type': 'text/html' },
  body: new TextEncoder().encode('<div id="data-preloaded" data-preloaded=\'' +
    JSON.stringify({ currentUser: alice, siteSettings: {} }) + '\'></div>').buffer });

for (const stage of ['bootstrap', 'poll']) {
  test(`a terminal native ${stage} rejection revokes context without launching recovery`, async t => {
    const f = await setup(t);
    for (const [path, names] of [
      ['services/session/AppStateEventBus', ['AppStateEventBus']],
      ['services/network/NativeRcpTransport', ['NativeMessageBusTarget', 'NativeRcpTransport', 'NativeTransportCode',
        'NativeTransportError', 'nativeRelativePath', 'nativeHeaderValues']],
      ['services/message/ForumBootstrapParser', ['parseForumBootstrap']],
      ['services/network/NativeMessageBusRcpPort', ['NativeMessageBusRcpPort']]
    ]) f.load(path, names);
    await f.start();
    const current = grant(f), secret = await f.secret(104);
    const events = observe(f);
    t.after(events.unsubscribe);
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    t.after(() => reply.resolve(json({ error_type: 'not_logged_in' }, 403)));
    f.config.nativeReply = request => {
      if (stage === 'poll' && request.url === 'https://linux.do/') return bootstrap();
      entered.resolve(); return reply.promise;
    };
    f.bridge.startMessageBus();
    await entered.promise;
    reply.resolve(json({ error_type: 'not_logged_in' }, 403));
    await settle();
    assert.equal(current.owns(), false);
    assert.equal(events.count(), 1, 'Root terminal boundary releases before context.get()');
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.page.nativeRealtimePaused, true);
    assert.equal(f.page.currentUser.id, 104, 'context revocation does not erase the accepted UI snapshot');
    assert.equal(await f.secret(104), secret, 'uncertain bus rejection preserves the vault');
    const reads = f.wire.length;
    f.page.recheckSessionIfNeeded();
    f.bridge.resumeMessageBus();
    f.bridge.startMessageBus();
    await settle();
    assert.equal(f.wire.length, reads, 'no automatic probe/replay on a terminal binding');
    assert.equal(f.effects.webInit, 0);
    assert.deepEqual(f.web, []);
  });
}

test('the native terminal rejection consumer revokes only current epoch/version evidence', async t => {
  const f = await setup(t);
  await f.start();
  const current = grant(f);
  const events = observe(f);
  t.after(events.unsubscribe);
  const evidence = { source: 'native-message-bus', statusCode: 401, anonymousConfirmed: false,
    tokenDeclaredDead: false, loggedOutByServer: true, siteEpoch: 1, sessionVersion: 0 };
  await f.page.handleSessionRejected({ ...evidence, siteEpoch: 0, version: 1 });
  await f.page.handleSessionRejected({ ...evidence, sessionVersion: 1, version: 2 });
  assert.equal(current.owns(), true);
  assert.equal(events.count(), 0);
  await f.page.handleSessionRejected({ ...evidence, version: 3 });
  assert.equal(current.owns(), false);
  assert.equal(events.count(), 1);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.wire.length, 1);
  assert.deepEqual(f.web, []);
});

test('synchronous publication listeners can reset Root without leaving a stale grant or release', async t => {
  const f = await setup(t);
  let notifications = 0;
  const unsubscribe = f.context.NativeAccountContext.subscribe(() => {
    if (++notifications === 1) f.page.resetNativeAccountReads();
  });
  t.after(unsubscribe);
  await f.start();
  assert.equal(notifications, 2, 'publication invalidated reentrantly must release without a get()');
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.page.releaseNativeAccountContext, undefined);
  assert.equal(f.page.nativeAccountSession, undefined);
  assert.equal(f.page.nativeMessageBus, undefined, 'the ready frame must not rebind realtime after reset');
  assert.equal(f.page.currentUser, alice, 'reset must leave the cached snapshot, not apply the stale verified user');
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.page.hostReadyEpoch, 0);
});

// Promoted from the F1 real-chain review probe. Continuing after publish()
// notifies a teardown subscriber must fail these cases, even with the same ID.
for (const entry of ['restore', 'signIn', 'cachedSignIn']) {
  for (const terminal of ['logout', 'disposal']) {
    test(`${entry} publication reentry through ${terminal} aborts the ready continuation`, async t => {
      const f = await setup(t, entry);
      f.config.nativeUser = { ...alice, username: 'verified-after-publication' };
      let notifications = 0, afterTeardown;
      const unsubscribe = f.context.NativeAccountContext.subscribe(() => {
        if (++notifications !== 1) return;
        if (terminal === 'logout') f.page.applyLoggedOut();
        else f.page.aboutToDisappear();
        afterTeardown = { user: f.page.currentUser, loggedIn: f.context.LoginGate.isLoggedIn() };
      });
      t.after(unsubscribe);
      await f.start();
      await settle();
      t.diagnostic(JSON.stringify({ entry, terminal, notifications,
        currentUserId: f.page.currentUser?.id ?? null, username: f.page.currentUser?.username ?? null,
        loggedIn: f.context.LoginGate.isLoggedIn(), activeRoot: f.page.activeRoot,
        hasSession: !!f.page.nativeAccountSession, hasRealtime: !!f.page.nativeMessageBus,
        nativeReads: f.wire.length, webReads: f.web.length }));
      assert.ok(afterTeardown, 'the synchronous teardown must complete before the ready frame resumes');
      assert.equal(notifications, 2, 'the grant is revoked synchronously without a context.get()');
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      assert.equal(f.page.releaseNativeAccountContext, undefined);
      assert.equal(f.page.nativeAccountSession, undefined);
      assert.equal(f.page.currentUser, afterTeardown.user, 'the ready frame must not replace the post-teardown identity');
      assert.equal(f.context.LoginGate.isLoggedIn(), afterTeardown.loggedIn, 'the ready frame must not reopen LoginGate');
      if (terminal === 'logout') {
        assert.equal(f.page.currentUser, undefined, 'the actual logged-out identity must remain cleared');
        assert.equal(f.context.LoginGate.isLoggedIn(), false, 'the actual logged-out gate must remain cleared');
      } else {
        assert.equal(f.page.activeRoot, false);
        assert.equal(f.page.isArkWebReady, false);
        assert.equal(f.page.currentUser, entry === 'restore' ? alice : undefined,
          'disposal preserves the pre-publication snapshot, not the uncommitted verified user');
        assert.equal(f.context.LoginGate.isLoggedIn(), false,
          'cached UI/login hints cannot survive explicit sign-in as account authority');
      }
      assert.equal(f.page.nativeMessageBus, undefined, 'no realtime binding may be reinstalled after teardown');
      assert.equal(f.page.hostReadyEpoch, 0, 'the stale ready frame must not advance readiness');
      assert.equal(f.wire.length, 1, 'teardown cannot launch another verification or replay');
      assert.deepEqual(f.web, []);
      assert.equal(f.effects.webInit, 0, 'Root does not initialize Web before or after visible-login completion');
    });
  }

  test(`${entry} upstream-only revocation during publication aborts the ready continuation`, async t => {
    const f = await setup(t, entry);
    f.config.nativeUser = { ...alice, username: 'verified-after-publication' };
    let notifications = 0, publishedSession, publishedClient, sequence, user, loggedIn;
    const unsubscribe = f.context.NativeAccountContext.subscribe(() => {
      if (++notifications !== 1) return;
      publishedSession = f.page.nativeAccountSession;
      publishedClient = f.bridge.nativeAccountReads;
      sequence = f.page.nativeSessionSequence;
      user = f.page.currentUser;
      loggedIn = f.context.LoginGate.isLoggedIn();
      f.site.notify(); // Same epoch/Root/session/account: only upstream authority is revoked.
    });
    t.after(unsubscribe);
    await f.start();
    await settle();
    assert.ok(publishedSession);
    assert.ok(publishedClient);
    assert.equal(f.page.activeRoot, true);
    assert.equal(f.page.nativeSessionSequence, sequence, 'no Root reset is involved');
    assert.equal(f.page.nativeAccountSession, publishedSession);
    assert.equal(f.site.epoch, 1);
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), entry === 'restore' ? 0 : 1);
    assert.equal(publishedSession.verifiedAuthority(publishedClient), undefined);
    assert.equal(notifications, 2, 'upstream revocation releases the grant before context.get()');
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.page.releaseNativeAccountContext, undefined);
    assert.equal(f.page.currentUser, user, 'a stale authority must not apply its verified user');
    assert.equal(f.context.LoginGate.isLoggedIn(), loggedIn);
    assert.equal(f.page.nativeMessageBus, undefined, 'Root identity alone cannot authorize a new realtime binding');
    assert.equal(f.page.hostReadyEpoch, 0);
    assert.equal(f.wire.length, 1);
    assert.deepEqual(f.web, []);
    assert.equal(f.effects.webInit, 0);
  });
}
