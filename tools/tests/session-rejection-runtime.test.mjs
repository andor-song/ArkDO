// Exercise production auth, notification, event and Root session methods together.
// Only the device cookie/asset boundary, network responses and ArkUI storage are fake.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = (statusCode, data, loggedOutByServer, challengeState = 'none') => ({
  success: statusCode >= 200 && statusCode < 300,
  statusCode, challengeState, data, loggedOutByServer,
  error: statusCode >= 400 ? {
    code: challengeState === 'none' ? 'unexpected_response' : 'challenge_required',
    message: 'fixture response', requiresChallenge: challengeState !== 'none'
  } : undefined
});
const userPayload = '{"current_user":{"id":7,"username":"example","all_unread_notifications_count":4}}';

function fixture() {
  const jar = new Map([['_t', 'old-token'], ['_forum_session', 'old-session']]);
  const secrets = new Map();
  const prefs = new Map();
  const storage = new Map([['arkdoIsLoggedIn', true]]);
  const responses = [];
  const requests = [];
  const rejected = [];
  const handlerRuns = [];
  const timers = new Map();
  const injections = [];
  let timerId = 0;
  let now = 0;
  let reloads = 0;
  const site = { get isLinuxDo() { return this.isConfigured && this.baseUrl === 'https://linux.do'; }, host: 'linux.do', baseUrl: 'https://linux.do', isConfigured: true,
    epoch: 0, isCurrentEpoch: epoch => epoch === site.epoch };
  const context = vm.createContext({
    Log: { i() {} }, CurrentSite: site, AMBER: '#eab308', SUCCESS_GREEN: '#22c55e',
    AppConstants: { BASE_URL: 'https://linux.do' }, AUTH_COOKIE_NAME: '_t',
    PROFILE_DRAFT_COUNT_KEY: 'drafts',
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    AppSettingsStore: {
      getString: (_ctx, key) => prefs.get(key), putString: (_ctx, key, value) => prefs.set(key, value),
      putNumber: (_ctx, key, value) => prefs.set(key, value), remove: (_ctx, key) => prefs.delete(key)
    },
    AuthSecretStore: {
      load: async alias => secrets.get(alias), save: async (alias, value) => secrets.set(alias, value),
      remove: async alias => secrets.delete(alias)
    },
    NativeGuestPolicy: { remember(_context, guest) { prefs.set('linux_do_launch_mode', guest ? 'guest' : 'account'); } },
    WebSessionManager: {
      readCookieValue: (_url, name) => jar.get(name), deleteCookie: (_url, name) => jar.delete(name),
      restoreCookie: (_url, name, value) => { jar.set(name, value); return true; },
      saveCookies: async () => {}, getCookiePresenceForUrl: (_url, name) => jar.has(name) ? 'present' : 'absent'
    },
    Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, at: now + delay }); return timerId; },
    clearTimeout: id => timers.delete(id)
  });
  function load(file, names) {
    const source = read(file).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '');
    const code = stripTypeScriptTypes(`(() => {\n${source}\nreturn { ${names.join(', ')} };\n})()`, { mode: 'transform' });
    Object.assign(context, vm.runInContext(code, context));
  }
  load('services/site/SiteUrl.ets', ['SiteUrl']);
  load('services/network/NetworkTypes.ets', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']);
  load('services/network/NetworkResults.ets', ['forwardFailure', 'unexpectedResponse']);
  load('services/web/CookieProbe.ets', ['CookiePresence', 'NO_COOKIE', 'credentialFingerprint', 'presenceFromHeader']);
  load('services/auth/SessionVerdict.ets', ['judgeSession', 'isTokenDeclaredDead', 'shouldApplyAnonymous', 'nextAnonymousStrikes']);
  load('services/session/AuthTokenStore.ets', ['AuthTokenStore']);
  load('services/session/IdentitySnapshot.ets', ['identitySnapshotKey', 'serializeIdentity']);
  load('services/session/LoginGate.ets', ['LoginGate']);
  load('services/session/AppStateEventBus.ets', ['AppStateEventBus']);
  load('services/session/SessionEventBus.ets', ['SessionEventBus']);
  load('services/session/CurrentUserEventBus.ets', ['CurrentUserEventBus']);
  load('services/notification/NotificationEventBus.ets', ['NotificationEventBus']);
  load('services/challenge/ChallengeEventBus.ets', ['ChallengeEventBus']);
  load('services/message/MessageBusEventBus.ets', ['MessageBusEventBus']);
  load('services/auth/AuthService.ets', ['AuthService']);
  load('services/notification/NotificationApi.ets', ['NotificationApi']);
  load('services/notification/NotificationService.ets', ['NotificationService']);
  load('services/network/webscript/MessageBusScriptTemplate.ets', ['buildMessageBusScript', 'buildMessageBusStopScript']);
  context.logNetwork = () => {};
  const bridgeSource = read('services/network/ArkWebNetworkBridge.ets');
  const busMethods = ['startMessageBus', 'stopMessageBus', 'suspendMessageBus', 'resumeMessageBus'].flatMap(name => {
    const declaration = new RegExp(`^  ${name}\\(`, 'm').exec(bridgeSource);
    if (!declaration) return [];
    const end = bridgeSource.indexOf('\n  }', declaration.index);
    return [bridgeSource.slice(declaration.index, end + 4)];
  });
  vm.runInContext(stripTypeScriptTypes(`class NativeBusBridge {\n${busMethods.join('\n')}\n}`, { mode: 'transform' }), context);

  const pageSource = read('views/pages/RootTabPage.ets');
  const constants = pageSource.match(/^const (?:LOG_TAG|AUTH_STASH_INTERVAL_MS|SESSION_\w+|NET_SESSION_RECHECK_DEBOUNCE_MS): (?:number|string) = [^;]+;/gm);
  const methods = ['applyCurrentUserSnapshot', 'applySidebarPrefs', 'persistAuthCookies', 'handleDeadToken',
    'updateSessionWatchdog', 'updateAuthStashTimer', 'shouldRunSessionWatchdog', 'stopSessionWatchdog',
    'checkCurrentUser', 'startQueuedSessionCheckIfNeeded', 'applySessionUpgradeOnly',
    'startNotificationPolling', 'stopNotificationPolling', 'clearIdentitySnapshot', 'saveIdentitySnapshot',
    'handleSessionRejected', 'applyConfirmedAnonymous', 'readMessageCenterHostState'];
  const bodies = methods.flatMap(name => {
    const declaration = new RegExp(`^  (?:private )?(?:async )?${name}\\(`, 'm').exec(pageSource);
    // New methods intentionally do not exist during RED; the integrated assertions still run.
    if (!declaration) return [];
    const end = pageSource.indexOf('\n  }', declaration.index);
    assert.ok(end > declaration.index, `incomplete production method ${name}`);
    return [pageSource.slice(declaration.index, end + 4)];
  });
  const code = stripTypeScriptTypes(`${constants.join('\n')}\nclass RootSession {\n${bodies.join('\n')}\n}`, { mode: 'transform' });
  vm.runInContext(code, context);
  const page = vm.runInContext('new RootSession()', context);
  const bridge = vm.runInContext('new NativeBusBridge()', context);
  bridge.controller = { runJavaScript: async script => { injections.push(script); } };
  // This session fixture starts with a verified document; network requests are controlled below.
  bridge.executor = { run: async () => { throw new Error('Unexpected native fetch in session fixture'); } };
  bridge.reloading = false;
  bridge.getJson = async path => {
    requests.push(path);
    const next = responses.shift();
    return next === undefined ? response(503) : (typeof next === 'function' ? next() : next);
  };
  page.bridge = bridge;
  page.notificationService = new context.NotificationService(bridge);
  page.currentUser = { id: 7, username: 'example' };
  page.sessionCheckSequence = 0;
  page.handledRejectedVersion = 0;
  page.sessionCheckQueued = page.isCheckingSession = page.lastSessionCheckFailed = false;
  page.hasSelfHealedNetwork = false;
  page.anonymousStrikes = 0;
  page.isArkWebReady = true;
  page.activeRoot = true;
  page.notificationServiceStarted = true;
  page.authStashTimer = page.sessionWatchdogTimer = page.sessionConfirmTimer = page.netSessionRecheckTimer = -1;
  page.getUIContext = () => ({ getHostContext: () => ({}) });
  page.hostContext = () => ({});
  page.reloadHostForDoh = () => { reloads++; };
  page.pushCoordinator = { resetReconcileState() {}, async retryPendingCleanup() {}, reconcile() {} };
  const store = context.AuthTokenStore;
  secrets.set(store.secretAlias('_t'), 'old-token');
  secrets.set(store.secretAlias('_forum_session'), 'old-session');
  prefs.set(context.identitySnapshotKey(site.host), 'old-identity');
  context.NotificationEventBus.publish({ unread: 9, highPriority: 2 });
  context.CurrentUserEventBus.subscribe(user => page.applyCurrentUserSnapshot(user));
  context.SessionEventBus.subscribe(() => { handlerRuns.push(page.checkCurrentUser()); });
  if (context.SessionEventBus.subscribeRejected) {
    context.SessionEventBus.subscribeRejected(event => {
      rejected.push(event);
      handlerRuns.push(page.handleSessionRejected(event));
    });
  }
  page.notificationService.start(true);
  return {
    context, page, jar, secrets, prefs, store, site, bridge, responses, requests, rejected, timers, injections,
    get reloads() { return reloads; },
    backup: () => secrets.get(store.secretAlias('_t')),
    loggedIn: () => context.LoginGate.isLoggedIn(),
    counts: () => context.NotificationEventBus.current(),
    async settle() { await flush(); await Promise.all(handlerRuns); await flush(); },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); next[1].fn(); await flush();
      }
      now = until;
    }
  };
}

for (const [name, raw, wantSuccess, wantVerdict] of [
  ['404 rejection', response(404, undefined, true), true, 'anonymous-confirmed'],
  ['403 rejection', response(403, undefined, true), false, undefined],
  ['200 anonymous rejection', response(200, '{"current_user":null}', true), true, 'anonymous-confirmed'],
  ['malformed rejection body', response(200, '{bad-json', true), false, undefined]
]) {
  test(`auth retains original server rejection evidence for ${name}`, async () => {
    const f = fixture();
    f.responses.push(raw);
    const result = await new f.context.AuthService(f.bridge).probeSession();
    assert.equal(result.success, wantSuccess);
    assert.equal(result.loggedOutByServer, true);
    assert.equal(result.data?.verdict, wantVerdict);
    if (result.success) assert.equal(result.data.tokenDeclaredDead, raw.statusCode === 404);
  });
}

test('the compatibility current-user result retains the decisive rejection header', async () => {
  const f = fixture();
  f.responses.push(response(404, undefined, true));
  const result = await new f.context.AuthService(f.bridge).getCurrentUser();
  assert.equal(result.success, true);
  assert.equal(result.data, undefined);
  assert.equal(result.loggedOutByServer, true);
});

test('a contradictory rejected user payload cannot confirm login or overwrite the backup', async () => {
  const f = fixture();
  f.jar.set('_t', 'unconfirmed-token');
  f.responses.push(response(200, userPayload, true));
  const result = await new f.context.AuthService(f.bridge).probeSession();
  assert.equal(result.success, false);
  assert.equal(result.loggedOutByServer, true);
  assert.equal(f.backup(), 'old-token');
});

test('notification rejection quarantines the first response without a second probe or host reload', async () => {
  const f = fixture();
  // A later request would lose the first response's only positive token-death evidence.
  f.responses.push(response(404, undefined, true), response(404, undefined, false));
  await f.page.notificationService.refresh();
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.context.SessionEventBus.getCurrentVersion(), 0);
  assert.equal(f.rejected[0]?.tokenDeclaredDead, true);
  assert.equal(f.loggedIn(), false);
  assert.equal(f.page.currentUser, undefined);
  assert.equal(f.jar.has('_t'), false);
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), true);
  assert.equal(f.prefs.has(f.context.identitySnapshotKey(f.site.host)), false);
  assert.equal(f.page.notificationServiceStarted, false);
  assert.equal(f.counts().unread, 0);
});

test('notification confirmed anonymity clears identity without declaring token death', async () => {
  const f = fixture();
  f.responses.push(response(200, '{"current_user":null}'));
  await f.page.notificationService.refresh();
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.loggedIn(), false);
  assert.equal(f.rejected[0]?.anonymousConfirmed, true);
  assert.equal(f.rejected[0]?.tokenDeclaredDead, false);
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), false);
});

test('a network recheck applies its own decisive rejection without losing evidence', async () => {
  const f = fixture();
  f.responses.push(response(404, undefined, true));
  await f.page.applySessionUpgradeOnly();
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.loggedIn(), false);
  assert.equal(f.page.currentUser, undefined);
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), true);
});

// Observe every host-state assignment, including intermediate states. A retained
// NavDestination can react to any of these before the next network await ends.
function observeMessageReaders(page) {
  const readable = [];
  for (const field of ['isCheckingSession', 'hasCheckedSession', 'currentUser', 'lastSessionCheckFailed']) {
    let value = page[field];
    Object.defineProperty(page, field, { configurable: true, get: () => value, set(next) {
      value = next;
      const state = page.readMessageCenterHostState();
      if (state.isArkWebReady && state.hasCheckedSession && !state.isCheckingSession
        && !state.sessionCheckFailed && state.isLoggedIn) readable.push(state.username);
    } });
  }
  return readable;
}

test('failed identity confirmation keeps the display snapshot but never reopens message readers', async () => {
  const f = fixture(), readable = observeMessageReaders(f.page);
  f.responses.push(response(503));
  await f.page.checkCurrentUser();
  assert.equal(f.page.currentUser.username, 'example', 'profile snapshot may survive a network error');
  assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true);
  assert.deepEqual(readable, [], 'an unconfirmed snapshot is not an account scope for private readers');
  f.responses.push(response(200, '{"current_user":{"id":8,"username":"bob"}}'));
  await f.page.checkCurrentUser();
  assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, false);
  assert.deepEqual([...new Set(readable)], ['bob']);
});

test('a successful account switch publishes the new identity before reopening message readers', async () => {
  const f = fixture(), readable = observeMessageReaders(f.page);
  f.responses.push(response(200, '{"current_user":{"id":8,"username":"bob"}}'));
  await f.page.checkCurrentUser();
  assert.deepEqual([...new Set(readable)], ['bob']);
});

test('a network upgrade reopens message readers only after committing the confirmed identity', async () => {
  const f = fixture();
  f.page.hasCheckedSession = true;
  f.page.lastSessionCheckFailed = true;
  const readable = observeMessageReaders(f.page);
  f.responses.push(response(200, '{"current_user":{"id":8,"username":"bob"}}'));
  await f.page.applySessionUpgradeOnly();
  assert.equal(f.page.lastSessionCheckFailed, false);
  assert.deepEqual([...new Set(readable)], ['bob'], 'never reopen the previous account while clearing a failed check');
});

test('confirmed anonymity hides the old identity before asynchronous credential quarantine completes', async () => {
  const f = fixture(), readable = observeMessageReaders(f.page);
  const load = f.context.AuthSecretStore.load;
  let release;
  f.context.AuthSecretStore.load = async alias => {
    const value = await load(alias);
    await new Promise(resolve => { release = resolve; });
    return value;
  };
  f.responses.push(response(404, undefined, true));
  const check = f.page.checkCurrentUser();
  await flush();
  const hiddenWhileWaiting = f.page.currentUser === undefined;
  const readsWhileWaiting = readable.slice();
  f.context.AuthSecretStore.load = load;
  release();
  await check;
  assert.equal(hiddenWhileWaiting, true);
  assert.deepEqual(readsWhileWaiting, []);
});

for (const [name, raw] of [
  ['first 404 without a header', response(404)],
  ['ordinary 403', response(403)],
  ['server error', response(500)],
  ['Cloudflare', response(404, undefined, true, 'required')]
]) {
  test(`notification ${name} preserves identity, unread counts and valid backup`, async () => {
    const f = fixture();
    f.responses.push(raw);
    await f.page.notificationService.refresh();
    await f.settle();
    assert.equal(f.loggedIn(), true);
    assert.equal(f.counts().unread, 9);
    assert.equal(f.backup(), 'old-token');
    assert.equal(f.rejected.length, 0);
  });
}

test('a successful notification still broadcasts counts and follows a rotated token', async () => {
  const f = fixture();
  f.jar.set('_t', 'rotated-token');
  f.responses.push(response(200, userPayload));
  await f.page.notificationService.refresh();
  await f.settle();
  assert.equal(f.loggedIn(), true);
  assert.equal(f.counts().unread, 4);
  assert.equal(f.backup(), 'rotated-token');
  assert.equal(f.rejected.length, 0);
});

for (const invalidate of ['new-session', 'site-switch', 'stop']) {
  test(`an old notification rejection cannot clear state after ${invalidate}`, async () => {
    const f = fixture();
    let release;
    f.responses.push(() => new Promise(resolve => { release = resolve; }));
    const pending = f.page.notificationService.refresh();
    if (invalidate === 'new-session') {
      f.responses.push(response(200, userPayload));
      f.context.SessionEventBus.notifySessionChanged();
    } else if (invalidate === 'site-switch') {
      f.site.epoch++;
    } else {
      f.page.notificationService.stop();
    }
    f.jar.set('_t', 'new-token');
    release(response(404, undefined, true));
    await pending;
    await f.settle();
    assert.equal(f.loggedIn(), true);
    assert.equal(f.jar.get('_t'), 'new-token');
    assert.equal(f.store.isMarkedDead({}, '_t', 'new-token'), false);
    assert.equal(f.rejected.length, 0);
  });
}

test('a stale notification rejection after a fresh root confirmation cannot quarantine new cookies', async () => {
  const f = fixture();
  let release;
  f.responses.push(() => new Promise(resolve => { release = resolve; }));
  const oldNotification = f.page.notificationService.refresh();
  f.jar.set('_t', 'fresh-token');
  f.jar.set('_forum_session', 'fresh-session');
  f.responses.push(response(200, userPayload));
  await f.page.checkCurrentUser();
  release(response(404, undefined, true));
  await oldNotification;
  await f.settle();
  assert.equal(f.requests.length, 2);
  assert.equal(f.loggedIn(), true);
  assert.equal(f.jar.get('_t'), 'fresh-token');
  assert.equal(f.backup(), 'fresh-token');
  assert.equal(f.store.isMarkedDead({}, '_t', 'fresh-token'), false);
  assert.equal(f.rejected.length, 0);
});

test('a successful network upgrade supersedes quarantine waiting on the secure store', async () => {
  const f = fixture();
  const originalLoad = f.context.AuthSecretStore.load;
  let release;
  let first = true;
  f.context.AuthSecretStore.load = async alias => {
    const value = await originalLoad(alias);
    if (first) {
      first = false;
      await new Promise(resolve => { release = resolve; });
    }
    return value;
  };
  f.responses.push(response(404, undefined, true));
  const oldCheck = f.page.checkCurrentUser();
  await flush();
  const oldSequence = f.page.sessionCheckSequence;
  f.jar.set('_t', 'fresh-token');
  f.jar.set('_forum_session', 'fresh-session');
  f.responses.push(response(200, userPayload));
  await f.page.applySessionUpgradeOnly();
  const sequenceAdvanced = f.page.sessionCheckSequence > oldSequence;
  release();
  await oldCheck;
  await f.settle();
  assert.equal(sequenceAdvanced, true);
  assert.equal(f.loggedIn(), true);
  assert.equal(f.jar.get('_t'), 'fresh-token');
  assert.equal(f.backup(), 'fresh-token');
  assert.equal(f.store.isMarkedDead({}, '_forum_session', 'fresh-session'), false);
});

test('a network upgrade defers to an already running authoritative check', async () => {
  const f = fixture();
  let release;
  f.responses.push(() => new Promise(resolve => { release = resolve; }));
  const authoritative = f.page.checkCurrentUser();
  f.responses.push(response(200, userPayload));
  await f.page.applySessionUpgradeOnly();
  const requestCount = f.requests.length;
  release(response(200, userPayload));
  await authoritative;
  await f.settle();
  assert.equal(requestCount, 1, 'do not let a concurrent upgrade race the authority');
  assert.equal(f.loggedIn(), true);
});

test('confirmed login with unreadable new cookies cannot restore a quarantined old backup', async () => {
  const f = fixture();
  f.store.markRejectedValue({}, '_t', 'old-token', true);
  f.store.markRejectedValue({}, '_forum_session', 'old-session', true);
  f.jar.set('_t', 'fresh-token');
  f.jar.set('_forum_session', 'fresh-session');
  // The browser has fresh HttpOnly cookies, but the device read API cannot see them.
  f.context.WebSessionManager.readCookieValue = () => undefined;
  f.responses.push(response(200, userPayload));
  await f.page.checkCurrentUser();
  await f.settle();
  f.jar.clear();
  await f.store.restoreIntoCookieJar({});
  assert.equal(f.jar.has('_t'), false, 'never replay a known-dead backup after successful identity confirmation');
  assert.equal(f.jar.has('_forum_session'), false);
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), true);
});

test('authentication releases only visible current cookie fingerprints and keeps older rejected values isolated', async () => {
  const f = fixture();
  f.store.markRejectedValue({}, '_t', 'old-token', true);
  f.store.markRejectedValue({}, '_t', 'fresh-token', true);
  f.jar.set('_t', 'fresh-token');
  f.responses.push(response(200, userPayload));
  await f.page.checkCurrentUser();
  await f.settle();
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), true);
  assert.equal(f.store.isMarkedDead({}, '_t', 'fresh-token'), false);
  assert.equal(f.backup(), 'fresh-token');
});

function busRejection(f, overrides = {}) {
  f.context.MessageBusEventBus.publishPayload(JSON.stringify({
    type: 'session-rejected', statusCode: 403, stage: 'poll-auth',
    siteEpoch: f.site.epoch, sessionVersion: f.context.SessionEventBus.getCurrentVersion(), ...overrides
  }));
}

test('a MessageBus rejection suspends auth polling without a host reload or forced logout', async () => {
  const f = fixture();
  f.responses.push(response(403));
  busRejection(f);
  await f.settle();
  assert.equal(f.rejected.length, 1);
  assert.equal(f.rejected[0].anonymousConfirmed, false);
  assert.equal(f.rejected[0].tokenDeclaredDead, false);
  assert.equal(f.requests.length, 1);
  assert.equal(f.context.SessionEventBus.getCurrentVersion(), 0);
  assert.equal(f.context.ChallengeEventBus.getCurrentVersion(), 0);
  assert.equal(f.loggedIn(), true);
  assert.equal(f.counts().unread, 9);
  assert.equal(f.backup(), 'old-token');
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), false);
  assert.equal(f.page.notificationServiceStarted, false);
  const before = f.injections.length;
  f.bridge.startMessageBus(); // Simulate the host foreground gate trying to restart.
  assert.equal(f.injections.length, before);
  await f.advance(299_999);
  assert.equal(f.requests.length, 1);
  f.responses.push(response(403));
  await f.advance(1);
  await f.settle();
  assert.equal(f.requests.length, 2, 'only the low-frequency watchdog may confirm again');
});

test('successful session confirmation releases the native gate and restarts notifications', async () => {
  const f = fixture();
  f.responses.push(response(403));
  busRejection(f);
  await f.settle();
  const before = f.injections.length;
  f.jar.set('_t', 'fresh-token');
  f.responses.push(response(200, userPayload));
  await f.page.checkCurrentUser();
  await f.settle();
  assert.equal(f.loggedIn(), true);
  assert.equal(f.page.notificationServiceStarted, true);
  assert.equal(f.counts().unread, 4);
  assert.equal(f.backup(), 'fresh-token');
  assert.notEqual(f.page.authStashTimer, -1);
  assert.ok(f.injections.length > before, 'verified success must restart a formerly suspended bus');
});

test('a MessageBus 404 is only a hint, not proof that the auth token is dead', async () => {
  const f = fixture();
  f.responses.push(response(500));
  busRejection(f, { statusCode: 404, tokenDeclaredDead: true });
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.loggedIn(), true);
  assert.equal(f.backup(), 'old-token');
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), false);
});

test('canonical confirmation of MessageBus loss quarantines once and keeps rejected traffic stopped', async () => {
  const f = fixture();
  f.responses.push(response(404, undefined, true));
  busRejection(f);
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.loggedIn(), false);
  assert.equal(f.jar.has('_t'), false);
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), true);
  const before = f.injections.length;
  f.bridge.startMessageBus();
  // Cookie deletion is not verifiable for HttpOnly values; only new verified login resumes this gate.
  assert.equal(f.injections.length, before);
});

test('failed Cookie deletion cannot restart a rejected guest bus or create a request loop', async () => {
  const f = fixture();
  f.context.WebSessionManager.deleteCookie = () => false;
  f.responses.push(response(404, undefined, true));
  busRejection(f);
  await f.settle();
  assert.equal(f.loggedIn(), false);
  assert.equal(f.jar.get('_t'), 'old-token');
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), true);
  const before = f.injections.length;
  for (let i = 0; i < 3; i++) f.bridge.startMessageBus();
  assert.equal(f.injections.length, before);
  await f.advance(60_000);
  assert.equal(f.requests.length, 1);
});

for (const metadata of [
  { siteEpoch: -1, sessionVersion: 0 },
  { siteEpoch: 0, sessionVersion: -1 },
  { siteEpoch: undefined, sessionVersion: undefined }
]) {
  test(`stale or unscoped MessageBus rejection is ignored: ${JSON.stringify(metadata)}`, async () => {
    const f = fixture();
    busRejection(f, metadata);
    await f.settle();
    assert.equal(f.rejected.length, 0);
    assert.equal(f.requests.length, 0);
    assert.equal(f.loggedIn(), true);
    assert.equal(f.jar.get('_t'), 'old-token');
  });
}

test('a 200 anonymous rejection pauses traffic without quarantining a potentially valid backup', async () => {
  const f = fixture();
  f.responses.push(response(200, '{"current_user":null}', true));
  await f.page.notificationService.refresh();
  await f.settle();
  assert.equal(f.loggedIn(), false);
  assert.equal(f.backup(), 'old-token');
  assert.equal(f.store.isMarkedDead({}, '_t', 'old-token'), false);
  const before = f.injections.length;
  f.bridge.startMessageBus();
  assert.equal(f.injections.length, before);
});
