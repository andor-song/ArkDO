// Execute the production backup/restore path with an in-memory device boundary.
// Regression: short foreground visits rotate _t without reaching the stash timer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function loadModule(context, file) {
  const source = read(file)
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export /gm, '');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
}

// ArkUI struct cannot be parsed by Node. Extract complete methods unchanged, then
// use the same TS transformation as the service modules; no copied implementation.
function loadMethods(context, file, methods, className) {
  const source = read(file);
  const bodies = methods.map(name => {
    const declaration = new RegExp(`^  (?:private )?(?:async )?${name}\\(`, 'm').exec(source);
    assert.ok(declaration, `missing production method ${name}`);
    const end = source.indexOf('\n  }', declaration.index);
    assert.ok(end > declaration.index);
    return source.slice(declaration.index, end + 4);
  });
  vm.runInContext(stripTypeScriptTypes(`class ${className} {\n${bodies.join('\n')}\n}`, {
    mode: 'transform'
  }), context);
  return vm.runInContext(`new ${className}()`, context);
}

function fixture() {
  const jar = new Map();
  const secrets = new Map();
  const prefs = new Map();
  const saves = [];
  const timers = new Map();
  let timerId = 0;
  let now = 0;
  let loggedIn = true;
  let onForegroundChanged = () => {};
  let resolveProbe;
  let nextBackupRead;
  let readsBeforeHold = 0;
  const restores = [];
  const probe = new Promise(resolve => { resolveProbe = resolve; });
  const site = { host: 'forum.example.test', epoch: 0, isCurrentEpoch: epoch => epoch === site.epoch };
  const context = vm.createContext({
    Log: { i() {} },
    CurrentSite: site,
    SessionEventBus: { getCurrentVersion: () => 0 },
    AppConstants: { BASE_URL: 'https://forum.example.test' },
    AppSettingsStore: {
      getString: (_ctx, key) => prefs.get(key),
      putString: (_ctx, key, value) => prefs.set(key, value),
      putNumber: (_ctx, key, value) => prefs.set(key, value),
      remove: (_ctx, key) => prefs.delete(key)
    },
    AuthSecretStore: {
      load: async alias => {
        const value = secrets.get(alias);
        const gate = nextBackupRead;
        if (gate && readsBeforeHold > 0) {
          readsBeforeHold--;
          return value;
        }
        nextBackupRead = undefined;
        if (gate) await gate;
        return value;
      },
      save: async (alias, value) => { secrets.set(alias, value); },
      remove: async alias => { secrets.delete(alias); }
    },
    DohManager: { isWebEngineReady: () => true },
    WebSessionManager: {
      readCookieValue: (_url, name) => jar.get(name),
      restoreCookie: (_url, name, value) => { restores.push({ name, value }); jar.set(name, value); return true; },
      deleteCookie: (_url, name) => jar.delete(name),
      saveCookies: async source => { saves.push(source); },
      getCookiePresenceForUrl: (_url, name) => jar.has(name) ? 'present' : 'absent'
    },
    LoginGate: {
      isLoggedIn: () => loggedIn,
      setLoggedIn: value => { loggedIn = value; },
      setUserPrivileges() {},
      clearUserPrivileges() {}
    },
    AuthService: class { probeSession() { return probe; } },
    AppStorage: { setOrCreate() {} },
    PROFILE_DRAFT_COUNT_KEY: 'drafts',
    IMAGE_VIEWER_VISIBLE_KEY: 'imageViewer', SEARCH_OVERLAY_VISIBLE_KEY: 'searchOverlay',
    HOME_COMPOSER_VISIBLE_KEY: 'homeComposer',
    NotificationEventBus: { publish() {} },
    AppStateEventBus: { notifyForegroundChanged: value => onForegroundChanged(value) },
    HoldingHandManager: { pause() {} },
    FileLogger: { flush() {} },
    hilog: { info() {} }, DOMAIN: 0,
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, at: now + delay }); return timerId; },
    clearTimeout: id => timers.delete(id)
  });
  loadModule(context, 'services/web/CookieProbe.ets');
  loadModule(context, 'services/session/AuthTokenStore.ets');
  const store = vm.runInContext('AuthTokenStore', context);
  const pageSource = read('views/pages/RootTabPage.ets');
  const constants = pageSource.match(/^const (?:AUTH_STASH_INTERVAL_MS|SESSION_WATCHDOG_\w+): number = [^;]+;/gm);
  vm.runInContext(stripTypeScriptTypes(constants.join('\n')), context);
  const page = loadMethods(context, 'views/pages/RootTabPage.ets',
    ['applyCurrentUserSnapshot', 'persistAuthCookies', 'updateSessionWatchdog', 'updateAuthStashTimer',
      'shouldRunSessionWatchdog', 'stopSessionWatchdog', 'handleAppForegroundChanged',
      'applySessionUpgradeOnly', 'handleDeadToken', 'applyLoggedOut', 'aboutToDisappear'], 'SnapshotReceiver');
  page.currentUser = { id: 7, username: 'example' };
  page.isCheckingSession = false;
  page.notificationServiceStarted = true;
  page.sessionCheckSequence = 0;
  page.isArkWebReady = true;
  page.activeRoot = true;
  page.authStashTimer = page.sessionWatchdogTimer = page.sessionConfirmTimer = page.netSessionRecheckTimer = -1;
  page.hostContext = () => ({});
  page.applySidebarPrefs = () => {};
  page.startNotificationPolling = () => { page.notificationServiceStarted = true; };
  page.stopNotificationPolling = () => { page.notificationServiceStarted = false; };
  page.stopNetworkRecoveryWatch = () => {};
  page.clearIdentitySnapshot = () => {};
  page.pushCoordinator = { resetReconcileState() {}, async retryPendingCleanup() {}, reconcile() {} };
  // The real ability publishes this event before flushing its browser cookie jar.
  onForegroundChanged = value => page.handleAppForegroundChanged(value);
  const ability = loadMethods(context, 'entryability/EntryAbility.ets', ['onBackground'], 'Ability');
  ability.context = {};
  return {
    jar, secrets, prefs, restores, saves, page, ability, store, site, resolveProbe,
    holdNextBackupRead(skip = 0) {
      let release;
      readsBeforeHold = skip;
      nextBackupRead = new Promise(resolve => { release = resolve; });
      return release;
    },
    schedule: context.setTimeout,
    setLoggedIn: value => { loggedIn = value; },
    seedBackup(value) { secrets.set(store.secretAlias('_t'), value); },
    backup() { return secrets.get(store.secretAlias('_t')); },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
        await flush();
      }
      now = until;
    },
    async coldStart() {
      await flush();
      jar.clear();
      await store.restoreIntoCookieJar({});
      return jar.get('_t');
    }
  };
}

test('a confirmed notification snapshot refreshes the backup before a short visit ends', async () => {
  const f = fixture();
  f.seedBackup('old-session-token');
  f.jar.set('_t', 'rotated-session-token');
  f.page.applyCurrentUserSnapshot({ id: 7, username: 'example' });
  assert.equal(await f.coldStart(), 'rotated-session-token');
});

test('multiple short visits preserve the last rotation without waiting for a timer', async () => {
  const f = fixture();
  f.seedBackup('first-token');
  for (const value of ['second-token', 'third-token']) {
    f.jar.set('_t', value);
    f.page.applyCurrentUserSnapshot({ id: 7, username: 'example' });
    await flush();
  }
  assert.equal(await f.coldStart(), 'third-token');
});

test('notification polling suppresses the watchdog without cancelling periodic credential backups', async () => {
  const f = fixture();
  f.seedBackup('old-token');
  f.page.updateSessionWatchdog();
  f.jar.set('_t', 'rotation-during-reading');
  await f.advance(30_000);
  assert.equal(f.backup(), 'rotation-during-reading');
  f.jar.set('_t', 'next-rotation');
  await f.advance(30_000);
  assert.equal(f.backup(), 'next-rotation');
});

test('session teardown still cancels periodic credential backups', async () => {
  const f = fixture();
  f.seedBackup('kept-token');
  f.page.updateSessionWatchdog();
  f.page.stopSessionWatchdog();
  f.jar.set('_t', 'unconfirmed-token');
  await f.advance(60_000);
  assert.equal(f.backup(), 'kept-token');
});

test('suppressing redundant session probes still cancels their pending confirmation timers', async () => {
  const f = fixture();
  const probes = [];
  f.page.sessionConfirmTimer = f.schedule(() => probes.push('anonymous-confirmation'), 1500);
  f.page.netSessionRecheckTimer = f.schedule(() => probes.push('network-recheck'), 3000);
  f.page.updateSessionWatchdog();
  await f.advance(3000);
  assert.deepEqual(probes, []);
});

for (const event of ['logout', 'site-switch', 'page-disappear']) {
  test(`an in-flight network probe cannot restart backups after ${event}`, async () => {
    const f = fixture();
    f.seedBackup('kept-token');
    const pending = f.page.applySessionUpgradeOnly();
    if (event === 'page-disappear') f.page.aboutToDisappear();
    else {
      if (event === 'site-switch') f.site.epoch++;
      else f.page.sessionCheckSequence++;
      f.page.notificationServiceStarted = false;
      f.page.currentUser = undefined;
      f.setLoggedIn(false);
    }
    f.jar.set('_t', 'unconfirmed-token');
    f.resolveProbe({ success: true, statusCode: 200, data: {
      verdict: 'logged-in', user: { id: 7, username: 'example' }
    } });
    await pending;
    await flush();
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(f.backup(), 'kept-token');
    assert.equal(f.page.authStashTimer, -1);
  });
}

test('a current successful network probe can still upgrade the session and back up its token', async () => {
  const f = fixture();
  f.setLoggedIn(false);
  f.page.currentUser = undefined;
  f.page.notificationServiceStarted = false;
  f.jar.set('_t', 'confirmed-after-network-change');
  const pending = f.page.applySessionUpgradeOnly();
  f.resolveProbe({ success: true, statusCode: 200, data: {
    verdict: 'logged-in', user: { id: 7, username: 'example' }
  } });
  await pending;
  await flush();
  assert.equal(f.page.notificationServiceStarted, true);
  assert.equal(f.backup(), 'confirmed-after-network-change');
  assert.notEqual(f.page.authStashTimer, -1);
});

for (const state of ['different-user', 'anonymous', 'checking-session']) {
  test(`an ignored ${state} snapshot cannot replace the backup`, async () => {
    const f = fixture();
    f.seedBackup('kept-token');
    f.jar.set('_t', 'unconfirmed-token');
    if (state === 'anonymous') f.page.currentUser = undefined;
    if (state === 'checking-session') f.page.isCheckingSession = true;
    f.page.applyCurrentUserSnapshot({ id: state === 'different-user' ? 8 : 7 });
    await flush();
    assert.equal(f.backup(), 'kept-token');
  });
}

test('backgrounding saves a rotation from other requests to the recovery backup', async () => {
  const f = fixture();
  f.seedBackup('old-session-token');
  f.jar.set('_t', 'last-visible-token');
  f.ability.onBackground();
  assert.equal(await f.coldStart(), 'last-visible-token');
  assert.deepEqual(f.saves, ['onBackground']);
});

test('backgrounding while logged out does not create an authentication backup', async () => {
  const f = fixture();
  f.setLoggedIn(false);
  f.page.notificationServiceStarted = false;
  f.page.currentUser = undefined;
  f.jar.set('_t', 'unconfirmed-token');
  f.ability.onBackground();
  await flush();
  assert.equal(f.backup(), undefined);
});

test('backgrounding before cold-start authentication preserves the confirmed session backup', async () => {
  const f = fixture();
  // The persisted LoginGate/UI snapshot is true, but no runtime check has succeeded yet.
  f.page.notificationServiceStarted = false;
  f.seedBackup('confirmed-auth-token');
  f.secrets.set(f.store.secretAlias('_forum_session'), 'confirmed-session');
  f.jar.set('_forum_session', 'anonymous-bootstrap-session');
  f.ability.onBackground();
  await f.coldStart();
  assert.equal(f.jar.get('_forum_session'), 'confirmed-session');
});

test('a cached identity cannot start periodic backups before authentication is confirmed', async () => {
  const f = fixture();
  f.page.notificationServiceStarted = false;
  f.seedBackup('confirmed-auth-token');
  f.secrets.set(f.store.secretAlias('_forum_session'), 'confirmed-session');
  f.jar.set('_forum_session', 'anonymous-bootstrap-session');
  f.page.updateAuthStashTimer();
  await f.advance(30_000);
  assert.equal(f.secrets.get(f.store.secretAlias('_forum_session')), 'confirmed-session');
});

test('switching sites revokes backup permission even while the previous notification service is stopping', async () => {
  const f = fixture();
  f.setLoggedIn(false);
  // SiteSwitchCoordinator clears LoginGate before the new site's session probe completes.
  f.seedBackup('confirmed-auth-token');
  f.secrets.set(f.store.secretAlias('_forum_session'), 'confirmed-session');
  f.jar.set('_forum_session', 'anonymous-bootstrap-session');
  f.page.updateAuthStashTimer();
  f.page.applyCurrentUserSnapshot({ id: 7 });
  f.ability.onBackground();
  await f.advance(30_000);
  assert.equal(f.secrets.get(f.store.secretAlias('_forum_session')), 'confirmed-session');
});

test('a rejected token remains excluded from the new immediate backup paths', async () => {
  const f = fixture();
  f.jar.set('_t', 'rejected-token');
  // The production quarantine records the value fingerprint in this same ledger.
  f.store.markRejectedValue({}, '_t', 'rejected-token', false);
  f.page.applyCurrentUserSnapshot({ id: 7 });
  f.ability.onBackground();
  await flush();
  assert.equal(f.backup(), undefined);
});

function seedRejectedSession(f) {
  f.jar.set('_t', 'rejected-token');
  f.jar.set('_forum_session', 'rejected-session');
  f.seedBackup('rejected-token');
  f.secrets.set(f.store.secretAlias('_forum_session'), 'rejected-session');
}

test('server rejection removes both jar cookies before a slow secure-store read', async () => {
  const f = fixture();
  seedRejectedSession(f);
  f.prefs.set(f.store.legacyCookieKey('_t'), 'legacy-token');
  f.prefs.set(f.store.legacyCookieKey('_forum_session'), 'legacy-session');
  const release = f.holdNextBackupRead();
  const pending = f.page.handleDeadToken(0);
  try {
    assert.equal(f.jar.has('_t'), false, 'rejected token must stop being sent immediately');
    assert.equal(f.jar.has('_forum_session'), false, 'clear the full old session before waiting');
    assert.equal(f.prefs.has(f.store.legacyCookieKey('_t')), false);
    assert.equal(f.prefs.has(f.store.legacyCookieKey('_forum_session')), false);
  } finally {
    release();
    await pending;
  }
});

for (const invalidate of ['new-login', 'site-switch', 'page-disappear']) {
  test(`rejection awaiting the secure store cannot clear or quarantine credentials after ${invalidate}`, async () => {
    const f = fixture();
    seedRejectedSession(f);
    const release = f.holdNextBackupRead();
    const pending = f.page.handleDeadToken(0);
    if (invalidate === 'site-switch') {
      f.site.host = 'other.example.test';
      f.site.epoch++;
    } else if (invalidate === 'page-disappear') {
      f.page.aboutToDisappear();
    } else {
      f.page.sessionCheckSequence++;
    }
    f.store.clearDeadMarks({});
    f.jar.set('_t', 'new-login-token');
    f.jar.set('_forum_session', 'new-login-session');
    f.seedBackup('new-login-token');
    f.secrets.set(f.store.secretAlias('_forum_session'), 'new-login-session');
    release();
    await pending;
    assert.equal(f.jar.get('_t'), 'new-login-token');
    assert.equal(f.jar.get('_forum_session'), 'new-login-session');
    assert.equal(f.backup(), 'new-login-token');
    assert.equal(f.store.isMarkedDead({}, '_t', 'new-login-token'), false);
    assert.equal(f.store.isMarkedDead({}, '_forum_session', 'new-login-session'), false);
  });
}

test('an obsolete quarantine cannot touch the cookie jar', async () => {
  const f = fixture();
  f.jar.set('_t', 'valid-token');
  f.jar.set('_forum_session', 'valid-session');
  await f.store.rejectAll({}, () => false);
  assert.equal(f.jar.get('_t'), 'valid-token');
  assert.equal(f.jar.get('_forum_session'), 'valid-session');
});

test('explicit logout clears immediately but its late cleanup preserves a new login', async () => {
  const f = fixture();
  seedRejectedSession(f);
  const release = f.holdNextBackupRead();
  f.page.applyLoggedOut();
  const clearedImmediately = !f.jar.has('_t') && !f.jar.has('_forum_session');
  f.page.sessionCheckSequence++;
  f.store.clearDeadMarks({});
  f.jar.set('_t', 'new-login-token');
  f.jar.set('_forum_session', 'new-login-session');
  f.seedBackup('new-login-token');
  f.secrets.set(f.store.secretAlias('_forum_session'), 'new-login-session');
  release();
  await flush();
  assert.equal(clearedImmediately, true);
  assert.equal(f.jar.get('_t'), 'new-login-token');
  assert.equal(f.jar.get('_forum_session'), 'new-login-session');
  assert.equal(f.store.isMarkedDead({}, '_forum_session', 'new-login-session'), false);
});

test('an in-flight restore cannot write old credentials after a site switch', async () => {
  const f = fixture();
  f.seedBackup('old-site-token');
  const release = f.holdNextBackupRead();
  const pending = f.store.restoreIntoCookieJar({});
  f.site.host = 'other.example.test';
  f.site.epoch++;
  release();
  await pending;
  assert.deepEqual(f.restores, []);
});

test('dead-backup cleanup cannot delete a fresh replacement on the same alias', async () => {
  const f = fixture();
  f.seedBackup('old-token');
  f.store.markRejectedValue({}, '_t', 'old-token', false);
  const release = f.holdNextBackupRead(1);
  const pending = f.store.restoreIntoCookieJar({});
  await flush();
  f.jar.set('_t', 'fresh-token');
  f.store.backupCurrentCookies({});
  await flush();
  release();
  await pending;
  assert.equal(f.backup(), 'fresh-token');
  assert.equal(f.jar.get('_t'), 'fresh-token');
});

test('a skipped dead backup is retained without touching another site backup', async () => {
  const f = fixture();
  f.seedBackup('old-site-token');
  f.store.markRejectedValue({}, '_t', 'old-site-token', false);
  const oldAlias = f.store.secretAlias('_t');
  const release = f.holdNextBackupRead(1);
  const pending = f.store.restoreIntoCookieJar({});
  await flush();
  f.site.host = 'other.example.test';
  f.site.epoch++;
  f.seedBackup('new-site-token');
  release();
  await pending;
  assert.equal(f.backup(), 'new-site-token');
  assert.equal(f.secrets.get(oldAlias), 'old-site-token');
});

test('late explicit logout cleanup cannot erase another site rejection diagnostics', async () => {
  const f = fixture();
  seedRejectedSession(f);
  const release = f.holdNextBackupRead();
  const pending = f.store.revokeLocalSession({});
  f.site.host = 'other.example.test';
  f.site.epoch++;
  const key = 'auth_token_last_reject_at_other.example.test';
  f.prefs.set(key, 123);
  release();
  await pending;
  assert.equal(f.prefs.get(key), 123);
});

test('legacy migration remains available to a normal current-site backup read', async () => {
  const f = fixture();
  f.prefs.set(f.store.legacyCookieKey('_t'), 'legacy-token');
  assert.equal(await f.store.loadBackup({}, '_t'), 'legacy-token');
  assert.equal(f.backup(), 'legacy-token');
  assert.equal(f.prefs.has(f.store.legacyCookieKey('_t')), false);
});
