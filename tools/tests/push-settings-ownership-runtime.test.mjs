import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, uiFixture } from './helpers/arkui-vm.mjs';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture() {
  const calls = [], toasts = [], timers = new Map();
  let timerId = 0, savedBase = 'https://old.example.test';
  const f = uiFixture({
    Log: { i() {} }, LOG_TAG: 'push-ui', TEST_PUSH_COOLDOWN_SEC: 60,
    needsRelayConsent: () => false,
    saveCustomBaseUrl: (_context, base) => { calls.push('save-config'); savedBase = base; return true; },
    readCustomBaseUrl: () => savedBase,
    resolvePushRelayConfig: () => ({ baseUrl: savedBase, apiKey: '' }),
    setInterval: fn => { timers.set(++timerId, fn); return timerId; }, clearInterval: id => timers.delete(id)
  });
  f.load('services/push/PushRefreshGate');
  const source = readEts('views/pages/PushSettingsPage');
  const methods = ['aboutToAppear', 'aboutToDisappear', 'refreshRelaySummary', 'onPushAccountChanged',
    'applyRelayBaseUrl', 'setPushEnabled', 'sendTestPush', 'startTestCooldown', 'stopTestCooldown',
    'refreshPushState', 'isPushOperationCurrent'].filter(name => new RegExp(`^  (?:private )?(?:async )?${name}\\(`, 'm').test(source));
  const Page = f.run(`class Page {
    pageActive = true; currentUser = { id: 42, username: 'alice' }; isLoggedIn = true;
    pushEnabled = false; pushRegistering = false; pushTesting = false; pushStatus = '未开启';
    relaySummary = ''; testCooldownLeft = 0; testCooldownTimer = -1; pushRefreshSequence = 0; lastPushAccountKey = '42';
    hostContext() { return {}; } showToast(message) { toasts.push(message); }
    ${methods.map(name => method(source, name)).join('\n')}
  }; Page` .replace('toasts.push(message)', 'toast(message)'));
  f.context.toast = message => toasts.push(message);
  const page = new Page();
  page.onEnablePush = async () => ({ success: true, message: 'enabled' });
  page.onDisablePush = async () => { calls.push('disable'); return { success: true, message: 'disabled' }; };
  page.onRefreshPush = async () => ({ enabled: false, message: 'off' });
  page.onSendTestPush = async () => ({ enabled: true, message: 'sent' });
  return { page, calls, toasts, timers, base: () => savedBase };
}

for (const action of ['refreshPushState', 'setPushEnabled', 'sendTestPush']) {
  test(`${action}: late completion after leaving cannot update state, toast or start cooldown`, async () => {
    const f = fixture(), wait = deferred();
    f.page.pushEnabled = action === 'sendTestPush';
    f.page.onRefreshPush = f.page.onEnablePush = f.page.onSendTestPush = () => wait.promise;
    const pending = f.page[action](true);
    f.page.aboutToDisappear();
    const before = [f.page.pushEnabled, f.page.pushStatus, f.toasts.length];
    wait.resolve({ success: true, enabled: true, message: 'late' }); await pending;
    assert.deepEqual([f.page.pushEnabled, f.page.pushStatus, f.toasts.length], before);
    assert.equal(f.timers.size, 0);
  });
}

test('account change invalidates old toggle and refreshes the new account', async () => {
  const f = fixture(), wait = deferred(); f.page.onEnablePush = () => wait.promise;
  const pending = f.page.setPushEnabled(true);
  f.page.currentUser = { id: 43, username: 'bob' }; f.page.onPushAccountChanged();
  await new Promise(setImmediate);
  wait.resolve({ success: true, message: 'alice enabled' }); await pending;
  assert.equal(f.page.pushEnabled, false); assert.equal(f.page.pushStatus, 'off');
  assert.equal(f.toasts.length, 0);
});

test('relay migration waits for old subscription cleanup before saving the new address', async () => {
  const f = fixture(), wait = deferred(); f.page.pushEnabled = true;
  f.page.onDisablePush = () => { f.calls.push('disable'); return wait.promise; };
  const pending = f.page.applyRelayBaseUrl('https://new.example.test');
  assert.equal(f.base(), 'https://old.example.test'); assert.deepEqual(f.calls, ['disable']);
  wait.resolve({ success: true, message: 'disabled' }); await pending;
  assert.equal(f.base(), 'https://new.example.test'); assert.equal(f.page.pushEnabled, false);
});

test('failed old cleanup keeps the original relay configuration and reports pending cleanup', async () => {
  const f = fixture(); f.page.onDisablePush = async () => ({ success: false, message: '清理待重试' });
  await f.page.applyRelayBaseUrl('https://new.example.test');
  assert.equal(f.base(), 'https://old.example.test'); assert.match(f.toasts.join(' '), /清理待重试/);
});

test('relay cannot be changed while a registration owns the settings operation', async () => {
  const f = fixture(); f.page.pushRegistering = true;
  await f.page.applyRelayBaseUrl('https://new.example.test');
  assert.equal(f.base(), 'https://old.example.test'); assert.equal(f.calls.length, 0);
});

test('failed remote disable reads persisted desired state instead of switching on again', async () => {
  const f = fixture(); f.page.pushEnabled = true;
  f.page.onDisablePush = async () => ({ success: false, message: '已关闭，远端清理待重试' });
  await f.page.setPushEnabled(false);
  assert.equal(f.page.pushEnabled, false); assert.match(f.page.pushStatus, /清理待重试/);
});

test('successful toggle and test still update the live page and start exactly one timer', async () => {
  const f = fixture(); await f.page.setPushEnabled(true); await f.page.sendTestPush();
  assert.equal(f.page.pushEnabled, true); assert.equal(f.timers.size, 1);
  assert.deepEqual(f.toasts, ['enabled', 'sent']);
});

test('root cleans up after identity load on cold start and before either foreground recheck', () => {
  const source = readEts('views/pages/RootTabPage');
  const appear = method(source, 'aboutToAppear'), foreground = method(source, 'handleAppForegroundChanged');
  assert.ok(appear.indexOf('retryPendingCleanup()') > appear.indexOf('this.loadIdentitySnapshot()'));
  const f = uiFixture({ Log: { i() {} }, LOG_TAG: 'Root', LoginGate: { isLoggedIn: () => true } });
  const Root = f.run(`class Root { ${foreground} }; Root`);
  for (const failed of [false, true]) {
    const calls = [];
    const root = Object.assign(new Root(), {
      lastSessionCheckFailed: failed, currentUser: failed ? { id: 42 } : undefined, syncPresentation() {},
      pushCoordinator: { retryPendingCleanup: () => calls.push('cleanup') }, checkCurrentUser: () => calls.push('check')
    });
    root.handleAppForegroundChanged(false);
    assert.deepEqual(calls, []);
    root.handleAppForegroundChanged(true);
    assert.deepEqual(calls, ['cleanup', 'check']);
  }
});

test('relay migration cannot invalidate the busy owner of an in-flight test push', async () => {
  const f = fixture(), wait = deferred();
  f.page.pushEnabled = true;
  f.page.onSendTestPush = () => wait.promise;
  const pending = f.page.sendTestPush();
  await f.page.applyRelayBaseUrl('https://new.example.test');
  assert.equal(f.base(), 'https://old.example.test');
  assert.equal(f.calls.length, 0, 'migration must not start while the test owns the UI');
  assert.match(f.toasts.at(-1), /等待/);
  wait.resolve({ enabled: true, message: 'sent' }); await pending;
  assert.equal(f.page.pushTesting, false);
  await f.page.applyRelayBaseUrl('https://new.example.test');
  assert.equal(f.base(), 'https://new.example.test');
});
