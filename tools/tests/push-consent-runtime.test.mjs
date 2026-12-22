import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const plain = value => JSON.parse(JSON.stringify(value));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture({ permission = false, bundled = true, permissionCheck, relayEnsure, getToken } = {}) {
  const persisted = new Map(), events = [], device = {};
  const registration = { subId: 'synthetic-subscription', endpoint: 'https://relay.example.test/push',
    p256dh: 'synthetic-public-key', auth: 'synthetic-auth' };
  const preferenceStore = {
    getSync: (key, fallback) => persisted.has(key) ? persisted.get(key) : fallback,
    putSync: (key, value) => persisted.set(key, value), flush() {}
  };
  // Only OS, forum HTTP and remote relay boundaries are synthetic. Consent,
  // permission sequencing, token/registration flow and storage run real code.
  const context = vm.createContext({
    Log: { i() {} }, buffer: Buffer, preferences: { getPreferencesSync: () => preferenceStore },
    AppConstants: { HOST: 'linux.do' }, LINUX_DO_HOST: 'linux.do',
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
      constructor(baseUrl, apiKey) { this.baseUrl = baseUrl; this.apiKey = apiKey; }
      async ensure(_token, user, subId) {
        events.push({ action: 'enable', user: plain(user), subId, relay: plain(this) });
        if (relayEnsure) await relayEnsure();
        return registration;
      }
      async disable() { events.push('disable'); }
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
  load('services/push/PushRelayConfig.ets',
    'loadPushRelayConfigFromRawContent, saveRelayConsent, saveCustomBaseUrl, needsRelayConsent, isPushRelayConfigured, resolvePushRelayConfig');
  load('services/push/PushSubscriptionStore.ets', 'PushSubscriptionStore');
  load('services/push/PushNotificationPermissionService.ets', 'PushNotificationPermissionService');
  load('services/push/PushSubscriptionService.ets', 'PushSubscriptionService');
  load('services/push/PushCoordinator.ets', 'PushCoordinator');
  if (bundled) {
    context.loadPushRelayConfigFromRawContent(Buffer.from(JSON.stringify({
      baseUrl: 'https://relay.example.test', apiKey: 'synthetic-bundled-key'
    })));
  }
  const coordinator = new context.PushCoordinator(() => device, () => ({ id: 42, username: 'test-user' }),
    () => {
      events.push('bridge');
      return { postForm: async () => ({ success: true, statusCode: 200, data: '' }) };
    });
  const subscription = () => plain(context.PushSubscriptionStore.get(device, 42));
  return { coordinator, events, persisted, preferenceStore, subscription,
    consent: accepted => context.saveRelayConsent(device, accepted),
    custom: baseUrl => context.saveCustomBaseUrl(device, baseUrl),
    seed: () => context.PushSubscriptionStore.saveEnabled(device, 42, registration) };
}

for (const action of ['enable', 'ensure', 'reconcile', 'sendTest']) {
  test(`${action} cannot register through the bundled relay before consent or touch notification permissions`, async () => {
    const f = fixture({ permission: true });
    f.seed();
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
    f.seed(); f.consent(true);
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
    f.custom('https://personal.example.test'); f.seed();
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
    f.seed();
    await f.coordinator[action]();
    assert.deepEqual(f.events, ['bridge', 'disable']);
    assert.equal(f.subscription().desiredEnabled, false);
    assert.equal(f.subscription().subId, '');
  });
}
