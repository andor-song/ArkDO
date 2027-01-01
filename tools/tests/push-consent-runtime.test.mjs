import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { json, renderLoginPage, settle } from './helpers/native-root-account.mjs';
import { nativeRootRuntime, html } from './helpers/native-root-runtime.mjs';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const vaults = new WeakMap();

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture({ permission = false, bundled = true, permissionCheck, relayEnsure, relayDisable, getToken,
  postForm, disk = new Map(), initialUser = { id: 42, username: 'test-user' } } = {}) {
  const persisted = new Map(disk), events = [], cleanups = [], forum = [], device = {};
  let user = initialUser, siteEpoch = 0, sessionVersion = 0, failFlush = false;
  const registration = { subId: 'synthetic-subscription', endpoint: 'https://relay.example.test/push',
    p256dh: 'synthetic-public-key', auth: 'synthetic-auth' };
  const preferenceStore = {
    getAllSync: () => Object.fromEntries(persisted),
    getSync: (key, fallback) => persisted.has(key) ? persisted.get(key) : fallback,
    putSync: (key, value) => persisted.set(key, value),
    flush: async () => {
      if (failFlush) throw new Error('synthetic disk unavailable');
      disk.clear();
      for (const [key, value] of persisted) disk.set(key, value);
    }
  };
  if (!vaults.has(disk)) vaults.set(disk, new Map());
  const vault = vaults.get(disk);
  const alias = query => new TextDecoder().decode(query.get('alias'));
  const asset = {
    Tag: { ALIAS: 'alias', SECRET: 'secret', RETURN_TYPE: 'ret', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync' },
    ReturnType: { ALL: 1 }, Accessibility: { DEVICE_FIRST_UNLOCKED: 1 }, SyncType: { NEVER: 0 },
    async add(attrs) {
      const secret = attrs.get('secret');
      assert.equal(attrs.get('sync'), 0);
      assert.equal(attrs.get('access'), 1);
      assert.ok(secret.length > 0 && secret.length <= 1024 && !vault.has(alias(attrs)));
      vault.set(alias(attrs), secret.slice());
    },
    querySync(query) {
      if (!vault.has(alias(query))) throw new Error('synthetic missing');
      return [new Map([['secret', vault.get(alias(query))]])];
    },
    async remove(query) { vault.delete(alias(query)); }
  };
  // Only OS, forum HTTP and remote relay boundaries are synthetic. Consent,
  // permission sequencing, token/registration flow and storage run real code.
  const context = vm.createContext({
    asset, Uint8Array, util: { generateRandomUUID: randomUUID,
      TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } },
      TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) } },
    Log: { i() {} }, buffer: Buffer, preferences: { getPreferencesSync: () => preferenceStore },
    AppConstants: { HOST: 'linux.do' }, LINUX_DO_HOST: 'linux.do',
    CurrentSite: { get epoch() { return siteEpoch; }, isCurrentEpoch: epoch => epoch === siteEpoch },
    SessionEventBus: { getCurrentVersion: () => sessionVersion },
    notificationManager: {
      isNotificationEnabled: async () => {
        events.push('permission:check');
        return permissionCheck ? permissionCheck() : permission;
      },
      requestEnableNotification: async () => { events.push('permission:request'); permission = true; }
    },
    HarmonyPushTokenProvider: class {
      async getToken() { return getToken ? getToken() : 'synthetic-device-token'; }
    },
    HttpPushRelayClient: class {
      constructor(baseUrl, apiKey, host = 'linux.do') { this.baseUrl = baseUrl; this.apiKey = apiKey; Object.defineProperty(this, 'host', { value: host }); }
      async ensure(_token, user, subId) {
        events.push({ action: 'enable', user: plain(user), subId, relay: plain(this) });
        const result = relayEnsure ? await relayEnsure() : undefined;
        return result ?? registration;
      }
      async disable(registration, user) {
        events.push('disable'); cleanups.push({ relay: plain(this), host: this.host, registration: plain(registration), user: plain(user) });
        if (relayDisable) await relayDisable();
      }
      async sendTest() { events.push('send-test'); }
    }
  });
  function load(file, names) {
    const source = readFileSync(new URL(file, root), 'utf8')
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '');
    const script = stripTypeScriptTypes(`(() => { ${source}\nreturn { ${names} }; })()`, { mode: 'transform' });
    Object.assign(context, vm.runInContext(script, context));
  }
  load('services/site/SiteScope.ets', 'SiteScope');
  if (existsSync(new URL('services/push/PushSecretStore.ets', root))) {
    load('services/push/PushSecretStore.ets', 'PushSecretStore');
  }
  load('services/push/PushRelayConfig.ets',
    'loadPushRelayConfigFromRawContent, saveRelayConsent, saveCustomBaseUrl, needsRelayConsent, isPushRelayConfigured, resolvePushRelayConfig');
  load('services/push/PushSubscriptionStore.ets', 'PushSubscriptionStore');
  load('services/push/PushNotificationPermissionService.ets', 'PushNotificationPermissionService');
  load('services/push/PushSubscriptionService.ets', 'PushSubscriptionService');
  if (existsSync(new URL('services/push/PushCleanupStore.ets', root))) {
    load('services/push/PushCleanupStore.ets', 'PushCleanupStore');
  }
  load('services/push/PushCoordinator.ets', 'PushCoordinator');
  if (bundled) {
    context.loadPushRelayConfigFromRawContent(Buffer.from(JSON.stringify({
      baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key'
    })));
  }
  const coordinator = new context.PushCoordinator(() => device, () => user,
    () => {
      events.push('bridge');
      return { postForm: async (...args) => {
        forum.push({ args, user: plain(user) });
        return postForm ? postForm(...args) : { success: true, statusCode: 200, data: '' };
      } };
    });
  const subscription = (id = 42) => plain(context.PushSubscriptionStore.get(device, id));
  return { coordinator, events, cleanups, forum, persisted, disk, preferenceStore, subscription, context, vault, asset, device,
    setUser: next => { user = next; }, sessionChanged: () => { sessionVersion++; }, siteChanged: () => { siteEpoch++; },
    failFlush: value => { failFlush = value; },
    records: () => context.PushCleanupStore ? plain(context.PushCleanupStore.list(device)) : [],
    consent: accepted => context.saveRelayConsent(device, accepted),
    custom: baseUrl => context.saveCustomBaseUrl(device, baseUrl),
    seed: async ({ legacy = false } = {}) => {
      await context.PushSubscriptionStore.saveEnabled(device, 42, registration);
      if (!legacy && context.PushCleanupStore) {
        await context.PushCleanupStore.remember(device, {
          config: context.resolvePushRelayConfig(device), siteHost: 'linux.do', user: { userId: 42, username: 'test-user' }
        }, registration, true);
      }
    } };

}

// Root/session/vault/account authority and push coordinator/stores stay real.
// The existing push SDK fixture is retained unchanged for all standalone tests;
// this adapter supplies its coordinator with the live native Root owners/Bridge.
const outgoingUser = { id: 42, username: 'test-user' };
const incomingUser = { id: 99, username: 'other-user' };
async function rootSessionFixture(t, f, user = outgoingUser) {
  const native = await nativeRootRuntime(t, true, user);
  native.config.nativeUser = user;
  native.state.bootstrap = () => html(native.config.nativeUser);
  // VM imports are late-bound globals, just like the existing source loader.
  // These are the actual native owner's site/session buses, not counters or
  // an AuthService verdict double. The getUser closure is the real Root state.
  f.context.CurrentSite = native.context.CurrentSite;
  f.context.SessionEventBus = native.context.SessionEventBus;
  f.coordinator = new f.context.PushCoordinator(() => f.device, () => native.page.currentUser,
    () => { f.events.push('bridge'); return native.bridge; });
  native.page.pushCoordinator = f.coordinator;
  const reply = native.config.nativeReply;
  native.config.nativeReply = request => {
    if (request.url === 'https://linux.do/session/csrf.json') return json({ csrf: 'synthetic-csrf' });
    if (/^https:\/\/linux\.do\/push_notifications\/(?:un)?subscribe$/.test(request.url)) {
      f.forum.push({ args: [request.url.slice('https://linux.do'.length), request.body],
        user: plain(native.page.currentUser), cookie: request.headers.Cookie });
      return json({ success: 'OK' });
    }
    return reply(request);
  };
  async function drainPush() {
    await native.drain();
    await f.coordinator.queue;
    await native.drain();
    await f.coordinator.queue;
  }
  await native.start();
  await drainPush();
  assert.equal(native.context.NativeAccountContext.get().accountId, String(user.id));
  assert.equal(native.context.LoginGate.isLoggedIn(), true);
  return { ...native, drainPush,
    async confirm(next, entry = 'checkCurrentUser') {
      native.state.sessionReply = () => json({ current_user: next ?? null });
      await native.page[entry]();
      await drainPush(); // observe only what Root enqueued, never trigger cleanup here
    }
  };
}

function assertNativeOnly(session) {
  assert.deepEqual(session.web, []);
  assert.equal(session.effects.webInit, 0);
  assert.deepEqual(session.effects.legacyAuth, []);
  assert.equal(session.effects.backups, 0);
}

for (const entry of ['checkCurrentUser', 'applySessionUpgradeOnly']) {
  for (const next of [undefined, incomingUser]) {
    test(`${entry} immediately retires restored A push after authoritative ${next ? 'B without push intent' : 'anonymous'} confirmation`, async t => {
      const f = fixture({ permission: true });
      await f.seed();
      // Restore the real A session without authorizing a push repair. The
      // existing registration must survive startup even before relay consent.
      const session = await rootSessionFixture(t, f);
      f.consent(true);
      const grant = session.context.NativeAccountContext.get();
      await f.coordinator.retryPendingCleanup();
      assert.equal(f.records()[0].active, true, 'startup with the restored A snapshot correctly preserves its registration');
      assert.equal(f.cleanups.length, 0);
      f.custom('https://replacement.example.test');
      await session.confirm(next, entry);
      assert.equal(f.cleanups.length, 1, 'authoritative identity transition must queue cleanup without waiting for foreground');
      assert.deepEqual(f.cleanups[0].relay, { baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key' });
      assert.deepEqual(f.cleanups[0].user, { userId: 42, username: 'test-user' });
      assert.equal(f.forum.length, 0, 'never unsubscribe A with B or anonymous forum cookies');
      assert.equal(f.records().length, 0);
      assert.equal(f.subscription().desiredEnabled, false);
      assert.equal(f.subscription(99).desiredEnabled, false);
      assert.equal(session.page.currentUser, undefined, 'different native identity revokes A, never silently adopts B');
      assert.equal(grant.owns(), false);
      assert.equal(session.context.NativeAccountContext.get(), undefined);
      assert.equal(session.context.LoginGate.isLoggedIn(), false);
      assert.equal(await session.secret(42), undefined);
      assert.equal(await session.secret(99), undefined);
      assert.equal(session.page.notificationService.started, false);
      assert.equal(session.sessionReads(), 2);
      assert.equal((await session.bridge.postForm('/posts', 'raw=never-send')).success, false);
      assertNativeOnly(session);
    });
  }
}

test('Root identity cleanup failure stays durable and blocks B registration until the original relay recovers', async t => {
  let offline = true;
  const disable = () => { if (offline) throw new Error('synthetic offline'); };
  const f = fixture({ permission: true, relayDisable: disable });
  await f.seed();
  const session = await rootSessionFixture(t, f);
  f.consent(true);
  await f.coordinator.retryPendingCleanup();
  await session.confirm(incomingUser);
  assert.equal(f.cleanups.length, 1, 'Root must attempt old-account cleanup even when B did not enable push');
  assert.equal(f.records()[0].active, false);
  assert.equal(f.subscription().desiredEnabled, false);
  const original = plain(f.records()[0].source);
  f.custom('https://replacement.example.test');
  const restarted = fixture({ disk: f.disk, permission: true, initialUser: incomingUser, relayDisable: disable });
  const owner = await rootSessionFixture(t, restarted, incomingUser);
  assert.equal(restarted.records()[0].active, false, 'retain the original source across process reconstruction');
  assert.deepEqual(restarted.records()[0].source, original);
  assert.equal((await restarted.coordinator.enable()).success, false);
  assert.equal(restarted.events.some(event => event.action === 'enable'), false);
  assert.equal(restarted.forum.length, 0);
  assert.deepEqual(restarted.cleanups.at(-1).relay, { baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key' });
  offline = false;
  assert.equal((await restarted.coordinator.enable()).success, true);
  assert.equal(restarted.subscription(99).desiredEnabled, true);
  assert.deepEqual(restarted.events.find(event => event.action === 'enable').relay,
    { baseUrl: 'https://replacement.example.test', apiKey: '' });
  assert.equal(restarted.forum.length, 1);
  assert.equal(restarted.forum[0].args[0], '/push_notifications/subscribe');
  assert.equal(restarted.forum[0].user.id, 99);
  assert.equal(restarted.forum[0].cookie, '_t=saved-native', 'registration uses only the verified B native session');
  assert.equal(owner.context.NativeAccountContext.get().accountId, '99');
  assertNativeOnly(session); assertNativeOnly(owner);
});

// Exact evidence matters: 401 and 404+reject are terminal; 403+reject and a
// contradictory 200 revoke current authority, not the protected credential.
for (const entry of ['checkCurrentUser', 'applySessionUpgradeOnly']) {
  for (const [label, status, body, rejected, terminal] of [
    ['explicit 401', 401, {}, false, true],
    ['404 + reject', 404, {}, true, true],
    ['403 + reject', 403, { error_type: 'not_logged_in' }, true, false],
    ['contradictory 200', 200, { current_user: outgoingUser }, true, false]
  ]) {
    test(`${entry} ${label} ${terminal ? 'retires outgoing push and native credentials' : 'preserves credentials without automatic resurrection'}`, async t => {
      const f = fixture({ permission: true });
      await f.seed();
      const session = await rootSessionFixture(t, f);
      f.consent(true);
      const secret = await session.secret(42), grant = session.context.NativeAccountContext.get();
      const oldStream = session.page.nativeMessageBus;
      session.state.sessionReply = () => ({ ...json(body, status), headers: { 'content-type': 'application/json',
        ...(rejected ? { 'discourse-logged-out': '1' } : {}) } });
      await session.page[entry]();
      await session.drainPush();
      assert.equal(session.context.NativeAccountContext.get(), undefined);
      assert.equal(grant.owns(), false);
      assert.equal(await session.secret(42), terminal ? undefined : secret);
      assert.equal(session.page.currentUser?.id, terminal ? undefined : 42);
      // Keep display identity and durable preferences on uncertain loss, never a live write gate.
      assert.equal(session.context.LoginGate.isLoggedIn(), false);
      assert.equal(session.bridge.canFetch(), terminal);
      assert.equal(session.page.notificationService.started, false);
      assert.equal(f.cleanups.length, terminal ? 1 : 0);
      assert.equal(f.subscription().desiredEnabled, !terminal);
      if (terminal) {
        assert.equal(f.records().length, 0);
        assert.deepEqual(f.cleanups[0].user, { userId: 42, username: 'test-user' });
        assert.equal(f.cleanups[0].relay.baseUrl, 'https://relay.example.test');
      } else {
        assert.equal(session.page.nativeRealtimePaused, true);
        assert.equal(f.records()[0].active, true, 'uncertain rejection is not a user push-disable decision');
      }
      assert.equal(f.forum.length, 0, 'no retired-owner forum cleanup or new subscription');
      const reads = session.wire.length;
      assert.equal((await session.bridge.postForm('/posts', 'raw=never-send')).success, false);
      session.page.updateSessionWatchdog();
      session.page.scheduleNetworkSessionRecheck('test-network');
      session.page.recheckSessionIfNeeded();
      await session.foreground(false);
      await session.foreground(true);
      await session.advance(600000);
      await session.page.checkCurrentUser();
      await session.page.applySessionUpgradeOnly();
      session.bridge.resumeMessageBus(); session.bridge.startMessageBus(); oldStream.startMessageBus();
      await session.drainPush();
      assert.equal(session.wire.length, reads, 'foreground, clock, network and old stream cannot retry or resurrect authority');
      assert.equal(session.page.notificationService.started, false);
      assert.equal(session.context.NativeAccountContext.get(), undefined);
      assert.equal(f.events.some(event => event.action === 'enable'), false);
      assert.equal(session.recovery.reloads, 0);
      assert.equal(session.effects.cookieReads, 0);
      assertNativeOnly(session);
    });
  }
}

test('a late A native identity response cannot retire or republish over the current visible-login B owner', async t => {
  const f = fixture({ permission: true });
  await f.seed();
  const session = await rootSessionFixture(t, f);
  f.consent(true);
  const entered = deferred(), reply = deferred();
  t.after(() => reply.resolve(json({ current_user: outgoingUser })));
  session.state.sessionReply = () => { entered.resolve(); return reply.promise; };
  const pending = session.page.checkCurrentUser();
  await entered.promise;
  session.config.nativeUser = incomingUser;
  session.config.header = '_t=incoming-native; _forum_session=incoming-session';
  session.state.sessionReply = () => json({ current_user: incomingUser });
  session.page.openLoginPage();
  await renderLoginPage(session).signalLoginSuccess('pageEnd');
  await session.page.nativeSessionTask;
  await session.drainPush();
  const grant = session.context.NativeAccountContext.get();
  assert.equal(grant.accountId, '99');
  assert.equal(f.cleanups.length, 1);
  reply.resolve(json({ current_user: { ...outgoingUser, admin: true } }));
  await pending;
  await session.drainPush();
  assert.equal(session.context.NativeAccountContext.get(), grant);
  assert.equal(grant.owns(), true);
  assert.equal(session.page.currentUser.id, 99);
  assert.equal(session.context.LoginGate.isStaff(), false);
  assert.equal(f.cleanups.length, 1, 'old A completion cannot cleanup the new B owner');
  assert.equal(f.cleanups[0].user.userId, 42);
  assert.equal(f.subscription(99).desiredEnabled, false, 'visible sign-in alone is not push intent');
  assert.equal(f.forum.length, 0);
  assert.equal(session.effects.cookieReads, 1, 'only explicit visible-login success may read cookies');
  assertNativeOnly(session);
});

test('Root account switch fences an A relay registration pending at the SDK and never subscribes B with A intent', async t => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permission: true, relayEnsure: () => { entered.resolve(); return resume.promise; } });
  const session = await rootSessionFixture(t, f);
  f.consent(true);
  const enabling = f.coordinator.enable();
  await entered.promise;
  session.config.nativeUser = incomingUser;
  session.config.header = '_t=incoming-native';
  session.page.openLoginPage();
  await renderLoginPage(session).signalLoginSuccess('pageEnd');
  await session.page.nativeSessionTask;
  resume.resolve();
  assert.equal((await enabling).success, false);
  await session.drainPush();
  assert.equal(session.context.NativeAccountContext.get().accountId, '99');
  assert.equal(f.forum.length, 0);
  assert.equal(f.subscription().desiredEnabled, false);
  assert.equal(f.subscription(99).desiredEnabled, false);
  assert.equal(f.cleanups.length, 1);
  assert.deepEqual(f.cleanups[0].user, { userId: 42, username: 'test-user' });
  assert.equal(f.cleanups[0].relay.baseUrl, 'https://relay.example.test');
  assertNativeOnly(session);
});

for (const action of ['enable', 'ensure', 'reconcile', 'sendTest']) {
  test(`${action} cannot register through the bundled relay before consent or touch notification permissions`, async () => {
    const f = fixture({ permission: true });
    await f.seed();
    const before = f.subscription();
    const result = await f.coordinator[action](false);
    if (action === 'reconcile') assert.equal(result, undefined);
    else {
      assert.equal(result.success ?? result.enabled, false);
      assert.match(result.message, /同意.*中继|中继.*同意/);
    }
    assert.deepEqual(f.events, [], 'no OS permission checks, bridge acquisition or remote registration');
    assert.deepEqual(f.subscription(), before, 'denial must not erase or rewrite the user preference');
  });
}

test('accepted relay consent allows a user-triggered permission request and persists a subscription', async () => {
  const f = fixture();
  f.consent(true);
  const result = await f.coordinator.enable();
  assert.equal(result.success, true);
  assert.deepEqual(f.events.slice(0, 4), ['permission:check', 'permission:request', 'permission:check', 'bridge']);
  assert.equal(f.events[4].action, 'enable');
  assert.deepEqual(f.events[4].relay, { baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key' });
  assert.equal(f.subscription().desiredEnabled, true);
  assert.equal(f.subscription().subId, 'synthetic-subscription');
});

for (const action of ['reconcile', 'sendTest']) {
  test(`accepted relay consent permits ${action} without requesting system permission`, async () => {
    const f = fixture({ permission: true });
    await f.seed(); f.consent(true);
    await f.coordinator[action](false);
    assert.ok(f.events.some(event => event.action === 'enable'));
    assert.ok(!f.events.includes('permission:request'));
    assert.equal(f.events.includes('send-test'), action === 'sendTest');
  });
}

test('a custom relay remains opt-in through its own setting and never receives the bundled key', async () => {
  const f = fixture({ permission: true });
  assert.equal(f.custom('https://personal.example.test'), true);
  const result = await f.coordinator.enable();
  assert.equal(result.success, true);
  assert.deepEqual(f.events.find(event => event.action === 'enable').relay,
    { baseUrl: 'https://personal.example.test', apiKey: '' });
});

test('clearing a custom relay cannot silently register the old enabled subscription with the bundled relay', async () => {
  const f = fixture({ permission: true });
  f.custom('https://personal.example.test');
  await f.coordinator.enable();
  const before = f.subscription();
  f.custom(''); f.events.length = 0;
  await f.coordinator.reconcile(true);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.subscription(), before);
});

for (const action of ['enable', 'ensure', 'reconcile', 'sendTest']) {
  test(`${action} rechecks relay consent after an in-flight permission check`, async () => {
    const entered = deferred(), resume = deferred();
    let tokenCalls = 0;
    const f = fixture({
      permissionCheck: () => { entered.resolve(); return resume.promise; },
      getToken: () => { tokenCalls++; return 'synthetic-device-token'; }
    });
    f.custom('https://personal.example.test'); await f.seed();
    const before = f.subscription();
    const pending = f.coordinator[action](false);
    await entered.promise;
    f.custom(''); resume.resolve(true);
    const result = await pending;
    assert.equal(f.events.some(event => event.action === 'enable'), false,
      'must not switch to the unconsented bundled relay after await');
    assert.equal(tokenCalls, 0, 'consent must be rechecked before obtaining a token');
    assert.deepEqual(f.subscription(), before);
    if (action !== 'reconcile') {
      assert.equal(result.success ?? result.enabled, false);
      assert.match(result.message, /同意.*中继|中继.*同意/);
    }
  });
}

test('changing between custom relays during permission checking aborts rather than retargeting registration', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permissionCheck: () => { entered.resolve(); return resume.promise; } });
  f.custom('https://personal.example.test');
  const pending = f.coordinator.enable();
  await entered.promise;
  f.custom('https://other.example.test'); resume.resolve(true);
  const result = await pending;
  assert.equal(result.success, false);
  assert.match(result.message, /中继.*变更|中继.*改变/);
  assert.equal(f.events.some(event => event.action === 'enable'), false);
});

test('sendTest cannot change recipients while registration is in flight', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permission: true, relayEnsure: () => { entered.resolve(); return resume.promise; } });
  f.custom('https://personal.example.test');
  const pending = f.coordinator.sendTest();
  await entered.promise;
  f.custom(''); resume.resolve();
  const result = await pending;
  assert.equal(result.enabled, false);
  assert.match(result.message, /同意.*中继|中继.*同意/);
  assert.equal(f.events.includes('send-test'), false);
  assert.deepEqual(f.events.find(event => event.action === 'enable').relay,
    { baseUrl: 'https://personal.example.test', apiKey: '' });
});

for (const action of ['enable', 'sendTest']) {
  test(`${action} checks the pinned relay again after obtaining a device token`, async () => {
    const entered = deferred(), resume = deferred();
    let tokenCalls = 0;
    const f = fixture({ permission: true, getToken: () => {
      if (++tokenCalls === (action === 'enable' ? 1 : 2)) {
        entered.resolve(); return resume.promise;
      }
      return 'synthetic-device-token';
    } });
    f.custom('https://personal.example.test');
    const pending = f.coordinator[action]();
    await entered.promise;
    f.custom(''); resume.resolve('synthetic-device-token');
    const result = await pending;
    assert.equal(result.success ?? result.enabled, false);
    assert.match(result.message, /同意.*中继|中继.*同意/);
    assert.equal(f.events.includes('send-test'), false);
    assert.equal(f.events.filter(event => event.action === 'enable').length, action === 'enable' ? 0 : 1,
      'only the already-authorized first registration may have been sent');
  });
}

test('withdrawing consent while a token is pending prevents registration with the bundled relay', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permission: true, getToken: () => { entered.resolve(); return resume.promise; } });
  f.consent(true);
  const pending = f.coordinator.enable();
  await entered.promise;
  f.consent(false); resume.resolve('synthetic-device-token');
  assert.equal((await pending).success, false);
  assert.equal(f.events.some(event => event.action === 'enable'), false);
});

test('an unreadable consent preference fails closed before OS or network activity', async () => {
  const f = fixture({ permission: true });
  const get = f.preferenceStore.getSync;
  f.preferenceStore.getSync = (key, fallback) => {
    if (key === 'push_relay_consent_v1') throw new Error('synthetic preferences failure');
    return get(key, fallback);
  };
  assert.equal((await f.coordinator.enable()).success, false);
  assert.deepEqual(f.events, []);
});

test('missing relay configuration still reports its configuration error before asking for consent', async () => {
  const f = fixture({ bundled: false });
  const result = await f.coordinator.enable();
  assert.equal(result.success, false);
  assert.match(result.message, /未配置推送中继/);
  assert.deepEqual(f.events, []);
});

test('reconcile never enables a subscription the user did not enable', async () => {
  const f = fixture({ permission: true });
  f.consent(true);
  await f.coordinator.reconcile(true);
  assert.deepEqual(f.events, []);
  assert.equal(f.subscription().desiredEnabled, false);
});

for (const action of ['disable', 'disableForLogout']) {
  test(`${action} can remove an existing subscription even without relay consent`, async () => {
    const f = fixture();
    await f.seed();
    await f.coordinator[action]();
    assert.deepEqual(f.events, ['bridge', 'disable']);
    assert.equal(f.subscription().desiredEnabled, false);
    assert.equal(f.subscription().subId, '');
  });
}

// Audit O01/O02: these execute the production coordinator, service and stores.
// The regression is an ownership or durability assertion, not source text matching.
test('disable invalidates enable already awaiting system permission', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permissionCheck: () => { entered.resolve(); return resume.promise; } });
  f.consent(true);
  const enabling = f.coordinator.enable();
  await entered.promise;
  const disabling = f.coordinator.disable();
  resume.resolve(true);
  assert.equal((await enabling).success, false);
  assert.equal((await disabling).success, true);
  assert.equal(f.subscription().desiredEnabled, false);
  assert.equal(f.events.some(event => event.action === 'enable'), false);
});

for (const change of ['account', 'session', 'site']) {
  test(`enable cannot register after ${change} changes while device token is pending`, async () => {
    const entered = deferred(), resume = deferred();
    const f = fixture({ permission: true, getToken: () => { entered.resolve(); return resume.promise; } });
    f.consent(true);
    const pending = f.coordinator.enable();
    await entered.promise;
    if (change === 'account') f.setUser({ id: 99, username: 'other-user' });
    if (change === 'session') f.sessionChanged();
    if (change === 'site') f.siteChanged();
    resume.resolve('synthetic-device-token');
    assert.equal((await pending).success, false);
    assert.equal(f.events.some(event => event.action === 'enable'), false);
    assert.equal(f.subscription().desiredEnabled, false);
    assert.equal(f.subscription(99).desiredEnabled, false);
  });
}

test('late relay registration is compensated and never subscribes after disable', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permission: true, relayEnsure: () => { entered.resolve(); return resume.promise; } });
  f.consent(true);
  const enabling = f.coordinator.enable();
  await entered.promise;
  const disabling = f.coordinator.disable();
  resume.resolve();
  assert.equal((await enabling).success, false);
  assert.equal((await disabling).success, true);
  assert.equal(f.forum.some(call => call.args[0].endsWith('/subscribe')), false);
  assert.equal(f.cleanups.length, 1);
  assert.equal(f.subscription().desiredEnabled, false);
});

test('account change during site subscribe cannot commit enabled and cleans only the old relay account', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permission: true, postForm: path => {
    if (path.endsWith('/subscribe')) { entered.resolve(); return resume.promise; }
    return { success: true, statusCode: 200, data: '' };
  } });
  f.consent(true);
  const enabling = f.coordinator.enable();
  await entered.promise;
  f.setUser({ id: 99, username: 'other-user' });
  f.coordinator.resetReconcileState();
  resume.resolve({ success: true, statusCode: 200, data: '' });
  assert.equal((await enabling).success, false);
  assert.equal(f.subscription().desiredEnabled, false);
  assert.equal(f.subscription(99).desiredEnabled, false);
  assert.equal(f.cleanups.length, 1);
  assert.deepEqual(f.cleanups[0].user, { userId: 42, username: 'test-user' });
  assert.equal(f.forum.filter(call => call.args[0].endsWith('/unsubscribe')).length, 0,
    'old cleanup must not use the new account cookie');
});

test('changing relay after registration cleans the original recipient and prevents site subscribe', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permission: true, relayEnsure: () => { entered.resolve(); return resume.promise; } });
  f.consent(true);
  const pending = f.coordinator.enable();
  await entered.promise;
  f.custom('https://replacement.example.test'); resume.resolve();
  assert.equal((await pending).success, false);
  assert.equal(f.forum.some(call => call.args[0].endsWith('/subscribe')), false);
  assert.deepEqual(f.cleanups.map(call => call.relay), [
    { baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key' }
  ]);
});

test('disable uses saved registration origin rather than a newly selected relay', async () => {
  const f = fixture({ permission: true });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  f.custom('https://replacement.example.test');
  assert.equal((await f.coordinator.disable()).success, true);
  assert.deepEqual(f.cleanups.map(call => call.relay), [
    { baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key' }
  ]);
});

test('offline logout retains durable original-source cleanup and retries without an authenticated forum', async () => {
  const f = fixture({ permission: true, relayDisable: () => { throw new Error('synthetic offline'); } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  f.custom('https://replacement.example.test');
  await f.coordinator.disableForLogout();
  assert.equal(f.subscription().desiredEnabled, false);
  assert.equal(f.records().length, 1, 'keep the only retry credentials after logout');
  assert.equal(f.records()[0].active, false);
  const restarted = fixture({ disk: f.disk, initialUser: undefined });
  // fixture has a default logged-in user unless explicitly set after construction.
  restarted.setUser(undefined);
  assert.equal(typeof restarted.coordinator.retryPendingCleanup, 'function');
  await restarted.coordinator.retryPendingCleanup();
  assert.equal(restarted.records().length, 0);
  assert.equal(restarted.forum.length, 0, 'background retry is relay-only, never another account cookie');
  assert.deepEqual(restarted.cleanups[0].relay,
    { baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key' });
  assert.deepEqual(restarted.cleanups[0].user, { userId: 42, username: 'test-user' });
  assert.equal(JSON.stringify([...f.disk]).includes('synthetic-device-token'), false, 'do not persist device token');
});

test('site subscribe failure compensates relay registration and keeps failed compensation across restart', async () => {
  const f = fixture({ permission: true,
    postForm: () => ({ success: false, statusCode: 503, error: { message: 'synthetic unavailable' } }),
    relayDisable: () => { throw new Error('synthetic offline'); } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, false);
  assert.equal(f.records().length, 1);
  const restarted = fixture({ disk: f.disk }); restarted.setUser(undefined);
  await restarted.coordinator.retryPendingCleanup();
  assert.equal(restarted.records().length, 0);
  assert.equal(restarted.cleanups.length, 1);
});

test('failed durable checkpoint prevents forum registration and attempts immediate relay compensation', async () => {
  const f = fixture({ permission: true, relayEnsure: () => { f.failFlush(true); } });
  f.consent(true);
  const result = await f.coordinator.enable();
  assert.equal(result.success, false);
  assert.equal(f.forum.some(call => call.args[0].endsWith('/subscribe')), false);
  assert.equal(f.cleanups.length, 1);
  assert.equal(f.subscription().desiredEnabled, false);
});

test('cleanup failure blocks a new registration from overtaking the old subscription', async () => {
  let offline = false;
  const f = fixture({ permission: true, relayDisable: () => { if (offline) throw new Error('synthetic offline'); } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  offline = true;
  await f.coordinator.disableForLogout();
  f.events.length = 0;
  assert.equal((await f.coordinator.enable()).success, false);
  assert.equal(f.events.some(event => event.action === 'enable'), false);
  offline = false;
  assert.equal((await f.coordinator.enable()).success, true);
  assert.equal(f.subscription().desiredEnabled, true);
});

test('a late reconcile cannot reset the retry budget of a newer account generation', async () => {
  const entered = deferred(), resume = deferred();
  const f = fixture({ permissionCheck: () => { entered.resolve(); return resume.promise; } });
  f.consent(true); await f.seed();
  const pending = f.coordinator.reconcile(true);
  await entered.promise;
  f.coordinator.resetReconcileState();
  f.coordinator.reconcileAccountKey = 'new-generation';
  f.coordinator.reconcileAttempts = 2;
  resume.resolve(false); await pending;
  assert.equal(f.coordinator.reconcileAttempts, 2);
  assert.equal(f.coordinator.reconcileAccountKey, 'new-generation');
});

for (const change of ['disable', 'account', 'session', 'site']) {
test(`test push token await is invalidated by ${change}`, async () => {
  const entered = deferred(), resume = deferred(); let tokens = 0;
  const f = fixture({ permission: true, getToken: () => {
    if (++tokens === 2) { entered.resolve(); return resume.promise; }
    return 'synthetic-device-token';
  } });
  f.consent(true);
  const sending = f.coordinator.sendTest();
  await entered.promise;
  let disabling;
  if (change === 'disable') disabling = f.coordinator.disable();
  if (change === 'account') f.setUser({ id: 99, username: 'other-user' });
  if (change === 'session') f.sessionChanged();
  if (change === 'site') f.siteChanged();
  resume.resolve('synthetic-device-token');
  assert.equal((await sending).enabled, false);
  await disabling;
  assert.equal(f.events.includes('send-test'), false);
});
}

test('legacy records with no provenance are retained rather than sent to an arbitrary replacement relay', async () => {
  const f = fixture({ permission: true });
  await f.seed({ legacy: true });
  f.custom('https://replacement.example.test');
  const result = await f.coordinator.disable();
  assert.equal(result.success, false);
  assert.match(result.message, /来源|旧版|原中继/);
  assert.equal(f.cleanups.length, 0);
  assert.equal(f.subscription().subId, 'synthetic-subscription', 'do not erase the only legacy reference');
});

test('startup cleanup retires managed subscriptions belonging to a different account without forum writes', async () => {
  const f = fixture({ permission: true });
  f.consent(true); assert.equal((await f.coordinator.enable()).success, true);
  const restarted = fixture({ disk: f.disk, initialUser: { id: 99, username: 'other-user' } });
  assert.equal(typeof restarted.coordinator.retryPendingCleanup, 'function');
  await restarted.coordinator.retryPendingCleanup();
  assert.equal(restarted.records().length, 0);
  assert.equal(restarted.forum.length, 0);
  assert.equal(restarted.subscription().desiredEnabled, false);
});

test('transient forum repair failure retains an unchanged active registration and its enable intent', async () => {
  let unavailable = false;
  const f = fixture({ permission: true, postForm: () => unavailable
    ? { success: false, statusCode: 503, error: { message: 'synthetic unavailable' } }
    : { success: true, statusCode: 200, data: '' } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  unavailable = true;
  await f.coordinator.reconcile(true);
  assert.equal(f.subscription().desiredEnabled, true, 'repair failure is not a user decision to disable');
  assert.equal(f.records()[0].active, true, 'do not demote an unchanged active registration to pending cleanup');
  assert.equal(f.cleanups.length, 0, 'temporary site failure must not retire the working relay');
  unavailable = false;
  const before = f.events.filter(event => event.action === 'enable').length;
  await f.coordinator.reconcile(false);
  assert.equal(f.events.filter(event => event.action === 'enable').length, before + 1, 'retry remains eligible');
  assert.equal(f.subscription().desiredEnabled, true);
  assert.equal(f.coordinator.reconcileAttempts, 0);
});

test('reusing an endpoint with changed credentials is not mistaken for a safe active registration', async () => {
  let changed = false;
  const f = fixture({ permission: true,
    relayEnsure: () => changed ? { subId: 'synthetic-subscription', endpoint: 'https://relay.example.test/push',
      p256dh: 'synthetic-rotated-key', auth: 'synthetic-rotated-auth' } : undefined,
    postForm: () => changed ? { success: false, statusCode: 503 } : { success: true, statusCode: 200, data: '' } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  changed = true;
  assert.equal((await f.coordinator.ensure(false)).success, false);
  assert.equal(f.subscription().desiredEnabled, false);
  assert.equal(f.cleanups.at(-1).registration.auth, 'synthetic-rotated-auth');
});

test('an invalidated repair still compensates the old active registration rather than preserving it', async () => {
  const entered = deferred(), resume = deferred();
  let repairing = false;
  const f = fixture({ permission: true, postForm: () => {
    if (repairing) { entered.resolve(); return resume.promise; }
    return { success: true, statusCode: 200, data: '' };
  } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  repairing = true;
  const pending = f.coordinator.ensure(false);
  await entered.promise;
  f.setUser({ id: 99, username: 'other-user' });
  resume.resolve({ success: false, statusCode: 503 });
  assert.equal((await pending).success, false);
  assert.equal(f.subscription().desiredEnabled, false);
  assert.equal(f.cleanups.length, 1);
  assert.equal(f.cleanups[0].user.userId, 42);
});

test('disable cannot report success while the only cleanup source is still in emergency memory', async () => {
  const f = fixture({ permission: true,
    relayEnsure: () => { f.failFlush(true); },
    relayDisable: () => { throw new Error('synthetic offline'); } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, false);
  assert.equal(f.records().length, 0);
  assert.equal(f.coordinator.emergencyCleanup.length, 1);
  f.failFlush(false);
  assert.equal((await f.coordinator.disable()).success, false, 'remote still offline; this is not a safe shutdown');
  assert.equal(f.records().length, 1, 'recover disk first and retain a durable pending source');
  const restarted = fixture({ disk: f.disk });
  restarted.setUser(undefined);
  await restarted.coordinator.retryPendingCleanup();
  assert.equal(restarted.cleanups.length, 1);
  assert.equal(restarted.cleanups[0].user.userId, 42);
  assert.equal(restarted.records().length, 0);
});

test('unretired old-account relay cleanup blocks new-account registration even with another relay selected', async () => {
  let offline = false;
  const f = fixture({ permission: true, relayDisable: () => { if (offline) throw new Error('synthetic offline'); } });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  offline = true;
  await f.coordinator.disableForLogout();
  f.setUser({ id: 99, username: 'other-user' });
  f.custom('https://other.example.test');
  f.events.length = 0;
  assert.equal((await f.coordinator.enable()).success, false, 'privacy-first: complete old cleanup before any new binding');
  assert.equal(f.events.some(event => event.action === 'enable'), false);
  assert.equal(f.cleanups.at(-1).relay.baseUrl, 'https://relay.example.test');
  assert.equal(f.cleanups.at(-1).user.userId, 42);
  offline = false;
  assert.equal((await f.coordinator.enable()).success, true);
  assert.equal(f.subscription(99).desiredEnabled, true);
});

test('reading a bare legacy reference is side-effect free and never clears its only durable source', () => {
  const raw = JSON.stringify({ desiredEnabled: true, subId: 'legacy-only', endpoint: 'https://old.example.test/push',
    p256dh: 'old-key', auth: 'old-auth', updatedAt: 1 });
  const disk = new Map([['push_subscription_user_42', raw]]);
  const f = fixture({ disk });
  assert.equal(f.subscription().subId, 'legacy-only');
  assert.equal(f.persisted.get('push_subscription_user_42'), raw, 'a synchronous read cannot confirm a migration flush');
  assert.equal(f.persisted.has('push_subscription_user_42@linux.do'), false);
  const restarted = fixture({ disk });
  restarted.preferenceStore.putSync = () => { throw new Error('read must not write'); };
  assert.equal(restarted.subscription().subId, 'legacy-only', 'read-only storage still exposes the reference for manual cleanup');
});

const accountKey = 'push_subscription_user_42@linux.do';
const journalKey = 'push_registration_journal_v1';

test('long relay registrations survive restart without leaving credentials in preferences or aliases', async () => {
  const auth = 'synthetic-auth-' + '跨字节边界'.repeat(184);
  const f = fixture({ permission: true, relayEnsure: () => ({ subId: 'synthetic-subscription',
    endpoint: 'https://relay.example.test/push', p256dh: 'synthetic-public-key', auth }) });
  f.consent(true);
  assert.equal((await f.coordinator.enable()).success, true);
  assert.doesNotMatch(JSON.stringify([...f.disk, ...f.vault.keys()]), /synthetic-|test-user|relay\.example|跨字节/);
  const next = fixture({ disk: f.disk });
  assert.equal(next.subscription().auth, auth);
  assert.equal(next.records()[0].registration.auth, auth);
  assert.equal((await next.coordinator.disable()).success, true);
  assert.equal(next.cleanups[0].relay.apiKey, 'synthetic-bundled-key');
  assert.equal(f.vault.size, 0);
});

test('startup moves old journal and subscriptions in place, without adopting or deleting unscoped accounts', async () => {
  const old = fixture(); await old.seed();
  const bare = 'push_subscription_user_77';
  const disk = new Map([[journalKey, JSON.stringify(old.records())], [accountKey, JSON.stringify(old.subscription())],
    [bare, JSON.stringify({ ...old.subscription(), auth: 'legacy-private' })]]);
  const f = fixture({ disk });
  await f.coordinator.retryPendingCleanup();
  assert.doesNotMatch(JSON.stringify([...disk]), /synthetic-|legacy-private|test-user/);
  const next = fixture({ disk });
  assert.equal(next.records()[0].active, true);
  assert.equal(next.subscription(77).auth, 'legacy-private');
  assert.equal(next.context.PushSubscriptionStore.get({}, 77, 'other.test').desiredEnabled, false);
  assert.equal(f.cleanups.length, 0);
});

test('unreadable or mismatched references block repair and cleanup without mutating the original subscription', async () => {
  const f = fixture({ permission: true }); f.consent(true); await f.seed();
  const original = [...f.disk];
  f.preferenceStore.putSync('push_subscription_user_77@linux.do', f.disk.get(accountKey));
  assert.throws(() => f.subscription(77));
  f.asset.querySync = () => { throw new Error('synthetic-private'); };
  await f.coordinator.reconcile(true);
  await f.coordinator.retryPendingCleanup();
  assert.match((await f.coordinator.refreshStatus()).message, /失败/);
  const result = await f.coordinator.disable();
  assert.equal(result.success, false);
  assert.doesNotMatch(result.message, /synthetic/);
  assert.deepEqual([...f.disk], original);
  assert.equal(f.cleanups.length + f.forum.length, 0);
});

test('partial asset writes and preferences flush failures preserve the previous readable version', async () => {
  const f = fixture(); await f.seed();
  const before = [...f.vault.keys()];
  const original = f.asset.add;
  let count = 0;
  f.asset.add = async attrs => { if (++count === 2) throw new Error('synthetic failure'); await original(attrs); };
  const save = () => f.context.PushSubscriptionStore.saveEnabled({}, 42, { ...f.subscription(), auth: 'x'.repeat(2600) });
  await assert.rejects(save());
  assert.deepEqual([...f.vault.keys()], before);
  f.asset.add = original;
  f.failFlush(true);
  await assert.rejects(save());
  assert.deepEqual([...f.vault.keys()], before);
  assert.equal(f.subscription().auth, 'synthetic-auth');
  assert.equal(fixture({ disk: f.disk }).subscription().auth, 'synthetic-auth');
});

test('asset access lost during repair cannot turn an unchanged active subscription into a remote disable', async () => {
  const f = fixture({ permission: true, relayEnsure: () => {
    f.asset.querySync = () => { throw new Error('synthetic device locked'); };
  } });
  f.consent(true); await f.seed();
  const before = [...f.disk];
  assert.equal((await f.coordinator.ensure(false)).success, false);
  assert.equal(f.cleanups.length, 0);
  assert.deepEqual([...f.disk], before);
  assert.equal(fixture({ disk: f.disk }).records()[0].active, true);
});

test('failed migration keeps the original source and retries successfully on the next foreground', async () => {
  const old = fixture(); await old.seed();
  const disk = new Map([[journalKey, JSON.stringify(old.records())], [accountKey, JSON.stringify(old.subscription())]]);
  const before = [...disk];
  const f = fixture({ disk });
  f.failFlush(true);
  await f.coordinator.retryPendingCleanup();
  assert.deepEqual([...disk], before);
  assert.equal(f.vault.size, 0);
  assert.equal(f.cleanups.length, 0);
  f.failFlush(false);
  await f.coordinator.retryPendingCleanup();
  assert.doesNotMatch(JSON.stringify([...disk]), /synthetic-/);
  assert.equal(fixture({ disk }).records()[0].source.config.apiKey, 'synthetic-bundled-key');
});
