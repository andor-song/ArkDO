import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { method } from './helpers/arkui-vm.mjs';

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
  return { coordinator, events, cleanups, forum, persisted, disk, preferenceStore, subscription, context, vault, asset,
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

// Run the actual Root identity transitions against the real push coordinator /
// stores. Only the session response and unrelated UI/cookie boundaries are fake.
function rootSessionFixture(f) {
  const source = readFileSync(new URL('views/pages/RootTabPage.ets', root), 'utf8');
  const results = [];
  Object.assign(f.context.CurrentSite, { isLinuxDo: true, isConfigured: true, baseUrl: 'https://linux.do' });
  Object.assign(f.context, {
    AuthService: class { async probeSession() { assert.ok(results.length, 'session response queued'); return results.shift(); } },
    shouldApplyAnonymous: verdict => verdict === 'anonymous-confirmed',
    AuthTokenStore: { clearDeadMarks() {} },
    LoginGate: { setLoggedIn() {}, clearUserPrivileges() {}, setUserPrivileges() {} },
    AppStorage: { setOrCreate() {} }, PROFILE_DRAFT_COUNT_KEY: 'drafts',
    NotificationEventBus: { publish() {} }, WebSessionManager: { saveCookies() {} }
  });
  const methods = ['checkCurrentUser', 'applyConfirmedAnonymous', 'applySessionUpgradeOnly', 'startQueuedSessionCheckIfNeeded'];
  vm.runInContext(stripTypeScriptTypes(`const LOG_TAG = '[Root push regression]';
    class RootSession { ${methods.map(name => method(source, name)).join('\n')} }`, { mode: 'transform' }), f.context);
  const page = vm.runInContext('new RootSession()', f.context);
  let user = { id: 42, username: 'test-user' };
  Object.defineProperty(page, 'currentUser', { get: () => user, set: next => { user = next; f.setUser(next); } });
  Object.assign(page, {
    pushCoordinator: f.coordinator, currentUser: user, activeRoot: true, isArkWebReady: true,
    sessionCheckSequence: 0, isCheckingSession: false, sessionCheckQueued: false, anonymousStrikes: 0,
    bridge: { suspendMessageBus() {}, stopMessageBus() {} }, hostContext: () => ({}),
    stopNotificationPolling() {}, stopSessionWatchdog() {}, clearIdentitySnapshot() {}, applySidebarPrefs() {},
    updateSessionWatchdog() {}, saveIdentitySnapshot() {}, persistAuthCookies() {}, startNotificationPolling() {},
    handleDeadToken: async () => {}
  });
  return {
    page,
    confirm: async (next, entry = 'checkCurrentUser') => {
      results.push({ success: true, statusCode: 200, data: next
        ? { verdict: 'logged-in', user: next } : { verdict: 'anonymous-confirmed', tokenDeclaredDead: false } });
      await page[entry]();
      await f.coordinator.queue; // Observe work the Root queued, without triggering cleanup from the test.
    }
  };
}

for (const entry of ['checkCurrentUser', 'applySessionUpgradeOnly']) {
  for (const next of [undefined, { id: 99, username: 'other-user' }]) {
    test(`${entry} immediately retires restored A push after authoritative ${next ? 'B without push intent' : 'anonymous'} confirmation`, async () => {
      const f = fixture({ permission: true });
      f.consent(true); await f.seed();
      const session = rootSessionFixture(f);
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
    });
  }
}

test('Root identity cleanup failure stays durable and blocks B registration until the original relay recovers', async () => {
  let offline = true;
  const f = fixture({ permission: true, relayDisable: () => { if (offline) throw new Error('synthetic offline'); } });
  f.consent(true); await f.seed();
  const session = rootSessionFixture(f);
  await f.coordinator.retryPendingCleanup();
  await session.confirm({ id: 99, username: 'other-user' });
  assert.equal(f.cleanups.length, 1, 'Root must attempt old-account cleanup even when B did not enable push');
  assert.equal(f.records()[0].active, false);
  assert.equal(f.subscription().desiredEnabled, false);
  const restarted = fixture({ disk: f.disk, permission: true, initialUser: { id: 99, username: 'other-user' },
    relayDisable: () => { if (offline) throw new Error('synthetic offline'); } });
  assert.equal(restarted.records()[0].active, false, 'retain the original source across process reconstruction');
  assert.equal((await restarted.coordinator.enable()).success, false);
  assert.equal(restarted.events.some(event => event.action === 'enable'), false);
  assert.equal(restarted.forum.length, 0);
  offline = false;
  assert.equal((await restarted.coordinator.enable()).success, true);
  assert.equal(restarted.subscription(99).desiredEnabled, true);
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
