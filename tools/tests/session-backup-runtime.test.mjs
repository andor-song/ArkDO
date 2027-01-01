// Native replacement for the retired Web-jar backup/restore regressions.
// O01..O29 identify the immutable original tests (expanded loops included).
// Persistence is caused by real HTTP Set-Cookie, never a UI snapshot or timer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDecoder } from 'node:util';
import { method, readEts } from './helpers/arkui-vm.mjs';
import { alice, json, renderLoginPage, settle } from './helpers/native-root-account.mjs';
import { nativeRootRuntime, plain } from './helpers/native-root-runtime.mjs';

const SAVED = '{"mode":"cookie","authToken":"saved-native"}';
const BOB = '{"mode":"cookie","authToken":"bob-partition"}';
const IDENTITY = '{"id":104,"username":"alice","displayName":"alice","avatarTemplate":""}';
const ALIAS = 'arkdo.native.1.forum.104';
const identityKey = 'identity_snapshot_linux.do';
let revision = 0;

async function fixture(t, native = true, snapshot = alice) {
  const f = await nativeRootRuntime(t, native, snapshot);
  const prefs = new Map();
  const store = {
    getSync: (key, fallback) => prefs.has(key) ? prefs.get(key) : fallback,
    putSync: (key, value) => prefs.set(key, value),
    deleteSync: key => prefs.delete(key),
    async flush() {}
  };
  // Replace the shared helper's identity UI doubles with unchanged production
  // Root methods and real serialization/store, in THIS session/vault VM.
  f.context.preferences = { getPreferencesSync(_context, options) {
    assert.equal(options.name, 'app_settings'); return store;
  } };
  f.context.DohProfiles.getStore = () => store;
  f.load('common/prefs/AppSettingsStore', ['AppSettingsStore']);
  f.load('services/session/IdentitySnapshot', ['identitySnapshotKey', 'serializeIdentity', 'parseIdentity']);
  f.load('services/session/NativeGuestPolicy', ['NativeGuestPolicy']);
  const names = ['loadIdentitySnapshot', 'saveIdentitySnapshot', 'clearIdentitySnapshot', 'stopNetworkRecoveryWatch'];
  const Root = f.run(`(() => { const LOG_TAG = '[Persistence test]'; return class {
    ${names.map(name => method(readEts('views/pages/RootTabPage'), name)).join('\n')}
  }; })()`);
  for (const name of names) f.page[name] = Root.prototype[name];
  f.page.getUIContext = () => ({ getHostContext: () => ({}) });
  f.site.host = 'linux.do';
  if (snapshot) prefs.set(identityKey, JSON.stringify({ id: snapshot.id, username: snapshot.username,
    displayName: snapshot.username, avatarTemplate: '' }));
  // SDK UUIDs must remain unique even when a cold restart creates a new VM.
  f.context.util.generateRandomUUID = () => `c6faa4fe-f09a-44ee-bd3e-${String(++revision).padStart(12, '0')}`;
  const abilityEffects = [];
  Object.assign(f.context, { DOMAIN: 0, hilog: { info() {} },
    HoldingHandManager: { pause: () => abilityEffects.push('pause') },
    FileLogger: { flush: () => abilityEffects.push('flush') } });
  const Ability = f.run(`(() => { return class { ${method(readEts('entryability/EntryAbility'), 'onBackground')} }; })()`);
  const ability = new Ability();
  f.visibleHandoffs = 0;
  const start = f.start;
  f.start = async () => { if (!native) f.visibleHandoffs++; await start(); };
  t.after(() => {
    assert.deepEqual(f.web, [], 'no background Web SDK capability');
    assert.equal(f.effects.webInit, 0);
    assert.equal(f.effects.cookieReads, f.visibleHandoffs, 'only explicit visible completion may read the jar');
    assert.equal(f.effects.cookieProbes, 0);
    assert.deepEqual(f.effects.cookieSaves, Array(f.visibleHandoffs).fill('LoginPage'),
      'only explicit visible LoginPage completion may save the jar; background paths never do');
    assert.deepEqual(f.effects.legacyAuth, []);
    assert.equal(f.effects.backups, 0);
  });
  return Object.assign(f, { prefs, ability, abilityEffects });
}

function rotated(user, token, session) {
  const reply = json({ current_user: user });
  reply.headers['set-cookie'] = [`_t=${token}; Path=/; Secure; HttpOnly`,
    `_forum_session=${session}; Path=/; Secure; HttpOnly`];
  return reply;
}

function notifications(f, reply) {
  const base = f.config.nativeReply;
  f.config.nativeReply = request => request.url === 'https://linux.do/notifications.json'
    ? reply(request) : base(request);
}

async function visibleLogin(f, header = '_t=fresh-token; _forum_session=fresh-session', user = alice) {
  f.config.header = header;
  f.config.nativeUser = user;
  f.state.sessionReply = () => json({ current_user: user });
  f.page.openLoginPage();
  f.visibleHandoffs++;
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  await f.page.nativeSessionTask;
  await f.drain();
}

async function coldStart(t, previous) {
  previous.page.aboutToDisappear();
  await previous.drain();
  await previous.secret(104); // a real vault queue barrier, not a cached result
  const f = await fixture(t, true, null);
  for (const [key, row] of previous.rows) f.rows.set(key, new Map([...row].map(([tag, value]) =>
    [tag, value instanceof Uint8Array ? new Uint8Array(value) : value])));
  for (const [key, value] of previous.prefs) f.prefs.set(key, value);
  // Only durable SDK rows/preferences cross this boundary: no client, grant,
  // LoginGate, session, notification service or Root instance is reused.
  await f.start();
  return f;
}

function invalidate(f, event) {
  if (event === 'logout') f.page.applyLoggedOut();
  else if (event === 'page-disappear') f.page.aboutToDisappear();
  else {
    f.site.host = 'other.example.test'; f.site.baseUrl = 'https://other.example.test';
    f.site.isLinuxDo = false; f.site.epoch++; f.site.notify(); f.page.handleSiteChanged();
  }
}

// Precisely delay ONE real SDK operation, before or after its atomic storage
// effect. Never replace vault/session/client/AuthService/Root return values.
function holdAsset(f, operation, matches, phase = 'before') {
  const sdk = f.context.asset, original = sdk[operation];
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let used = false;
  sdk[operation] = async (...args) => {
    const alias = new TextDecoder().decode(args[0].get('alias'));
    if (used || !matches(alias)) return original(...args);
    used = true;
    const value = phase === 'after' ? await original(...args) : undefined;
    entered.resolve(alias);
    await gate.promise;
    return phase === 'after' ? value : original(...args);
  };
  return { reached: entered.promise, release() { sdk[operation] = original; gate.resolve(); } };
}

function rejected() {
  const reply = json({ error_type: 'not_logged_in' }, 404);
  reply.headers['discourse-logged-out'] = '1';
  return reply;
}

async function noOldTraffic(f, oldClient) {
  const count = f.wire.length;
  if (oldClient) assert.equal((await oldClient.getJson('/notifications.json')).success, false);
  assert.equal((await f.bridge.getJson('/notifications.json')).success, false);
  await f.foreground(false); await f.foreground(true);
  f.page.scheduleNetworkSessionRecheck('persistence-regression');
  f.page.recheckSessionIfNeeded(); f.page.updateSessionWatchdog();
  await f.advance(600000);
  assert.equal(f.wire.length, count, 'revoked credentials must not dispatch or implicitly sign in');
  assert.equal(f.context.NativeAccountContext.get(), undefined);
}

// O01: immediate native response rotation replaces snapshot-driven Web backup.
test('notification refresh persists a short-visit rotation before any timer and survives cold restart', async t => {
  const f = await fixture(t);
  await f.start();
  f.state.sessionReply = () => rotated({ ...alice, all_unread_notifications_count: 11,
    unread_high_priority_notifications: 4 }, 'short-token', 'short-session');
  await f.page.notificationService.refresh(); await f.drain();
  assert.deepEqual(plain(f.context.NotificationEventBus.current()), { unread: 11, highPriority: 4 });
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"short-token","sessionCookie":"short-session"}');
  assert.equal(f.prefs.get(identityKey), IDENTITY);
  const cold = await coldStart(t, f);
  assert.equal(cold.wire[0].headers.Cookie, '_t=short-token; _forum_session=short-session');
  assert.equal(cold.context.NativeAccountContext.get().accountId, '104');
});

// O02: separate VM restarts rule out an in-memory "backup" passing this test.
test('multiple short native visits durably retain the latest rotation across cold restarts', async t => {
  let f = await fixture(t);
  await f.start();
  for (const [token, session, expected] of [
    ['second-token', 'second-session', '_t=second-token; _forum_session=second-session'],
    ['third-token', 'third-session', '_t=third-token; _forum_session=third-session']
  ]) {
    f.state.sessionReply = () => rotated(alice, token, session);
    await f.page.notificationService.refresh(); await f.drain();
    f = await coldStart(t, f);
    assert.equal(f.wire[0].headers.Cookie, expected);
  }
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"third-token","sessionCookie":"third-session"}');
});

// O03: no 30s stash loop; only the real 5min HTTP poll can rotate credentials.
test('notification polling suppresses watchdog probes while its HTTP rotation persists immediately', async t => {
  const f = await fixture(t); await f.start();
  f.page.updateSessionWatchdog();
  assert.equal(f.page.sessionWatchdogTimer, -1);
  f.state.sessionReply = () => rotated(alice, 'poll-token', 'poll-session');
  await f.advance(299999);
  assert.equal(f.sessionReads(), 1);
  assert.equal(await f.secret(104), SAVED);
  await f.advance(1);
  assert.equal(f.sessionReads(), 2);
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"poll-token","sessionCookie":"poll-session"}');
  assert.equal(f.page.sessionWatchdogTimer, -1);
});

// O04/O05: teardown and redundant confirmation timer suppression still matter.
test('page teardown cancels future credential traffic and preserves the committed vault', async t => {
  const f = await fixture(t); await f.start();
  const count = f.wire.length;
  f.page.aboutToDisappear(); await f.advance(600000);
  assert.equal(f.wire.length, count);
  assert.equal(f.timers.size, 0);
  assert.equal(await f.secret(104), SAVED);
});

test('active notification polling cancels pending anonymous-confirmation and network-recheck timers', async t => {
  const f = await fixture(t); await f.start();
  const probes = [];
  f.page.sessionConfirmTimer = f.context.setTimeout(() => probes.push('confirmation'), 1500);
  f.page.netSessionRecheckTimer = f.context.setTimeout(() => probes.push('network'), 3000);
  f.page.updateSessionWatchdog(); await f.advance(3000);
  assert.deepEqual(probes, []);
  assert.equal(f.page.sessionConfirmTimer, -1);
  assert.equal(f.page.netSessionRecheckTimer, -1);
  assert.equal(f.sessionReads(), 1);
});

// O06..O08: a late real HTTP response cannot publish cookies or restart polling.
for (const event of ['logout', 'site-switch', 'page-disappear']) {
  test(`an in-flight native network probe cannot persist or regrant after ${event}`, async t => {
    const f = await fixture(t); await f.start();
    const reply = Promise.withResolvers(), entered = Promise.withResolvers();
    f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
    const oldClient = f.page.nativeAccountSession.active;
    const oldGrant = f.context.NativeAccountContext.get();
    const pending = f.page.applySessionUpgradeOnly();
    try {
      await entered.promise;
      assert.equal(f.sessionReads(), 2);
      invalidate(f, event);
      assert.equal(oldGrant.owns(), false);
      assert.equal(f.context.NativeAccountContext.get(), undefined);
    } finally {
      reply.resolve(rotated(alice, 'obsolete-probe', 'obsolete-session'));
      await pending; await f.drain();
    }
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(await f.secret(104), event === 'logout' ? undefined : SAVED);
    await noOldTraffic(f, oldClient);
  });
}

// O09: the current native probe still updates identity, gate and durable token.
test('a current native network probe persists its HTTP rotation and the actual identity snapshot', async t => {
  const f = await fixture(t); await f.start();
  f.state.sessionReply = () => rotated({ ...alice, name: 'Alice Updated' }, 'network-token', 'network-session');
  await f.page.applySessionUpgradeOnly(); await f.drain();
  assert.equal(f.page.notificationServiceStarted, true);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.context.NativeAccountContext.get().accountId, '104');
  assert.equal(f.prefs.get(identityKey), '{"id":104,"username":"alice","displayName":"Alice Updated","avatarTemplate":""}');
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"network-token","sessionCookie":"network-session"}');
  const cold = await coldStart(t, f);
  assert.equal(cold.wire[0].headers.Cookie, '_t=network-token; _forum_session=network-session');
});

// O10..O12: UI publication is NOT a credential or persisted identity trigger.
for (const state of ['different-user', 'anonymous', 'checking-session']) {
  test(`an ignored ${state} snapshot cannot replace native credentials or persisted identity`, async t => {
    const f = await fixture(t, true, state === 'anonymous' ? null : alice);
    if (state === 'anonymous') await new f.context.NativeCredentialVault('forum', '104').save(SAVED);
    await f.start();
    const reply = Promise.withResolvers(), entered = Promise.withResolvers();
    let pending;
    try {
      if (state === 'checking-session') {
        f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
        pending = f.page.checkCurrentUser(); await entered.promise;
        assert.equal(f.page.isCheckingSession, true);
      }
      f.config.header = '_t=unconfirmed-web; _forum_session=unconfirmed-web-session';
      f.page.applyCurrentUserSnapshot({ id: state === 'different-user' ? 105 : 104,
        username: 'unconfirmed', displayName: 'Must not persist', sidebarCategoryIds: [999] });
      await settle();
      assert.equal(await f.secret(104), SAVED);
      assert.equal(f.prefs.get(identityKey), state === 'anonymous' ? undefined : IDENTITY);
      assert.deepEqual(plain(f.page.sidebarCategoryIds ?? []), []);
      if (state === 'anonymous') assert.equal(f.context.NativeAccountContext.get(), undefined);
    } finally {
      reply.resolve(json({ current_user: alice }));
      await pending; await f.drain();
    }
  });
}

// O13: an ordinary native response persists BEFORE background, without a
// current-user publication. The real Ability only publishes pause/log effects.
test('other native responses persist immediately and real Ability background performs zero Web backup', async t => {
  const f = await fixture(t); await f.start();
  notifications(f, () => {
    const response = json({ notifications: [] });
    response.headers['set-cookie'] = ['_t=other-token; Path=/; Secure', '_forum_session=other-session; Path=/; Secure'];
    return response;
  });
  assert.equal((await f.bridge.getJson('/notifications.json')).success, true);
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"other-token","sessionCookie":"other-session"}');
  assert.equal(f.sessionReads(), 1, 'not caused by current-user polling or publication');
  f.ability.onBackground(); await f.drain();
  assert.deepEqual(f.abilityEffects, ['pause', 'flush']);
  const cold = await coldStart(t, f);
  assert.equal(cold.wire[0].headers.Cookie, '_t=other-token; _forum_session=other-session');
});

// O14: old Web cookies cannot revive a logged-out native account, even cold.
test('logout then background cannot persist leftover Web cookies or resurrect on cold start', async t => {
  const f = await fixture(t); await f.start();
  const oldClient = f.page.nativeAccountSession.active;
  f.config.header = '_t=leftover-web; _forum_session=leftover-web-session';
  f.page.applyLoggedOut(); f.ability.onBackground(); await f.drain();
  assert.equal(f.prefs.get(identityKey), undefined);
  assert.equal(await f.secret(104), undefined);
  await noOldTraffic(f, oldClient);
  const cold = await coldStart(t, f);
  assert.equal(cold.context.NativeAccountContext.get(), undefined);
  assert.equal(cold.context.LoginGate.isLoggedIn(), false);
  assert.deepEqual(cold.wire, []);
});

// O15: SDK query really read the old committed row; background cannot replace
// it with an anonymous Web bootstrap while restore is waiting to continue.
test('background during a slow cold restore preserves the confirmed credential without granting cached identity', async t => {
  const f = await fixture(t);
  f.config.header = '_t=anonymous-web-bootstrap; _forum_session=anonymous-web-session';
  const hold = holdAsset(f, 'query', alias => alias === ALIAS, 'after');
  const pending = f.start();
  try {
    await hold.reached;
    assert.equal(f.page.currentUser.id, 104, 'snapshot is display-only');
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    f.ability.onBackground(); await settle();
    assert.deepEqual(f.wire, []);
    assert.equal(f.prefs.get(identityKey), IDENTITY);
  } finally {
    hold.release(); await pending;
  }
  assert.equal(f.wire[0].headers.Cookie, '_t=saved-native');
  assert.equal(await f.secret(104), SAVED);
  assert.equal(f.context.NativeAccountContext.get().accountId, '104');
});

// O16: even a cached true Gate cannot authorize Web->vault backup or HTTP.
test('cached identity and a persisted true gate cannot create authority or borrow the Web jar', async t => {
  const f = await fixture(t);
  f.rows.clear(); // SDK has no credential although the UI snapshot survived
  f.context.LoginGate.setLoggedIn(true);
  f.config.header = '_t=web-only-token; _forum_session=web-only-session';
  await f.start();
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  f.ability.onBackground();
  await noOldTraffic(f);
  assert.equal(await f.secret(104), undefined);
  assert.deepEqual(f.wire, []);
});

// O17: late shutdown/other-response cookies cannot write across site epochs;
// single-site runtime preserves an unrelated account's durable partition.
test('site switch immediately fences a late other-response rotation and preserves both account partitions', async t => {
  const f = await fixture(t); await f.start();
  await new f.context.NativeCredentialVault('forum', '105').save(BOB);
  const reply = Promise.withResolvers(), entered = Promise.withResolvers();
  notifications(f, () => { entered.resolve(); return reply.promise; });
  const grant = f.context.NativeAccountContext.get(), oldClient = f.page.nativeAccountSession.active;
  const pending = f.bridge.getJson('/notifications.json');
  try {
    await entered.promise; invalidate(f, 'site-switch');
    assert.equal(grant.owns(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    f.ability.onBackground();
  } finally {
    reply.resolve(rotated(alice, 'late-other-token', 'late-other-session'));
    assert.equal((await pending).success, false); await f.drain();
  }
  assert.equal(await f.secret(104), SAVED);
  assert.equal(await f.secret(105), BOB);
  await noOldTraffic(f, oldClient);
});

// O18: retired fingerprint exclusion becomes credential/grant fencing plus no
// implicit re-login; a cold guest cannot import the rejected Web jar either.
test('a terminal native rejection cannot be resurrected by snapshots background foreground timers or cold start', async t => {
  const f = await fixture(t); await f.start();
  const oldClient = f.page.nativeAccountSession.active, oldGrant = f.context.NativeAccountContext.get();
  f.state.sessionReply = rejected;
  await f.page.notificationService.refresh(); await f.drain();
  assert.equal(oldGrant.owns(), false);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.prefs.get(identityKey), undefined);
  f.config.header = '_t=saved-native; _forum_session=rejected-web-session';
  f.page.applyCurrentUserSnapshot(alice); f.ability.onBackground();
  await noOldTraffic(f, oldClient);
  assert.equal(await f.secret(104), undefined);
  const cold = await coldStart(t, f);
  assert.equal(cold.context.NativeAccountContext.get(), undefined);
  assert.deepEqual(cold.wire, []);
});

// O19: no background jar deletion contract remains. Revoke the REAL native
// client (both cookies), gate and grant before secure-storage I/O can finish.
test('server rejection revokes both native cookies and grant before a held secure-store query', async t => {
  const f = await fixture(t, false); await f.start();
  const oldClient = f.page.nativeAccountSession.active, oldGrant = f.context.NativeAccountContext.get();
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"alice-token","sessionCookie":"session"}');
  const hold = holdAsset(f, 'query', alias => alias === ALIAS);
  f.state.sessionReply = rejected;
  const pending = f.page.notificationService.refresh();
  try {
    await hold.reached;
    assert.equal(oldGrant.owns(), false);
    assert.equal(oldClient.credential.authToken, undefined);
    assert.equal(oldClient.credential.sessionCookie, undefined);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    // The SDK continuation is still blocked. Let NotificationService deliver
    // its result to Root before checking UI/gate/identity cleanup as well.
    await pending; await f.drain();
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.page.currentUser, undefined);
    assert.equal(f.prefs.get(identityKey), undefined);
    const count = f.wire.length;
    assert.equal((await oldClient.getJson('/notifications.json')).success, false);
    assert.equal((await f.bridge.getJson('/notifications.json')).success, false);
    assert.equal(f.wire.length, count, 'no rejected credential dispatch while storage is blocked');
  } finally {
    hold.release(); await pending; await f.drain();
  }
  assert.equal(await f.secret(104), undefined);
});

// O20..O22: delayed rejection cleanup may clear the rejected partition, never
// a new same-account publication or a different account's committed credential.
for (const event of ['new-login', 'site-switch', 'page-disappear']) {
  test(`rejection cleanup held in secure storage cannot corrupt credentials after ${event}`, async t => {
    const f = await fixture(t); await f.start();
    await new f.context.NativeCredentialVault('forum', '105').save(BOB);
    const hold = holdAsset(f, 'query', alias => alias === ALIAS);
    f.state.sessionReply = rejected;
    const pending = f.page.notificationService.refresh();
    let login;
    try {
      await hold.reached;
      // Invalidate AFTER the real terminal event has reached Root, but BEFORE
      // either SDK cleanup has finished. Otherwise this is stale evidence,
      // not delayed cleanup of an already-confirmed rejection.
      await pending; await f.drain();
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      if (event === 'new-login') {
        login = visibleLogin(f);
        await settle();
        assert.equal(f.sessionReads(), 3, 'explicit replacement is natively verified but storage is queued');
        assert.equal(f.context.NativeAccountContext.get(), undefined, 'no grant before durable replacement');
      } else invalidate(f, event);
    } finally {
      hold.release(); await pending; await login; await f.drain();
    }
    assert.equal(await f.secret(105), BOB);
    if (event === 'new-login') {
      assert.equal(f.context.NativeAccountContext.get().accountId, '104');
      assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"fresh-token","sessionCookie":"fresh-session"}');
      assert.equal(f.prefs.get(identityKey), IDENTITY);
      const cold = await coldStart(t, f);
      assert.equal(cold.wire[0].headers.Cookie, '_t=fresh-token; _forum_session=fresh-session');
    } else {
      assert.equal(await f.secret(104), undefined);
      await noOldTraffic(f);
    }
  });
}

// O23: obsolete quarantine is now obsolete rejection evidence, not a jar API.
test('obsolete site rejection evidence cannot revoke the current grant or touch its native vault', async t => {
  const f = await fixture(t); await f.start();
  const grant = f.context.NativeAccountContext.get(), count = f.wire.length;
  f.context.SessionEventBus.notifySessionRejected({ source: 'notification-poll', statusCode: 404,
    siteEpoch: 0, sessionVersion: 0, anonymousConfirmed: true, tokenDeclaredDead: true, loggedOutByServer: true });
  await f.drain();
  assert.equal(f.context.NativeAccountContext.get(), grant);
  assert.equal(grant.owns(), true);
  assert.equal(await f.secret(104), SAVED);
  assert.equal(f.wire.length, count);
  assert.equal(f.prefs.get(identityKey), IDENTITY);
});

// O24: immediate revocation precedes a slow SDK remove; queue ordering protects
// the replacement even when logout has already selected the old index.
test('explicit logout revokes immediately while late index removal preserves a new same-account login', async t => {
  const f = await fixture(t); await f.start();
  const grant = f.context.NativeAccountContext.get(), oldClient = f.page.nativeAccountSession.active;
  const hold = holdAsset(f, 'remove', alias => alias === ALIAS);
  f.page.applyLoggedOut();
  let login;
  try {
    assert.equal(grant.owns(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.prefs.get(identityKey), undefined);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    await hold.reached;
    const count = f.wire.length;
    assert.equal((await oldClient.getJson('/notifications.json')).success, false);
    assert.equal(f.wire.length, count);
    login = visibleLogin(f); await settle();
    assert.equal(f.context.NativeAccountContext.get(), undefined);
  } finally {
    hold.release(); await login; await f.drain();
  }
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"fresh-token","sessionCookie":"fresh-session"}');
  assert.equal(f.context.NativeAccountContext.get().accountId, '104');
  const cold = await coldStart(t, f);
  assert.equal(cold.wire[0].headers.Cookie, '_t=fresh-token; _forum_session=fresh-session');
});

// O25, strengthened with logout/destroy: late SDK restore reads cannot verify
// or publish once Root's real ownership predicates have been invalidated.
for (const event of ['site-switch', 'page-disappear', 'logout']) {
  test(`an in-flight native restore cannot verify or publish old credentials after ${event}`, async t => {
    const f = await fixture(t);
    const hold = holdAsset(f, 'query', alias => alias === ALIAS, 'after');
    const pending = f.start();
    try {
      await hold.reached; invalidate(f, event);
      assert.equal(f.context.NativeAccountContext.get(), undefined);
    } finally {
      hold.release(); await pending; await f.drain();
    }
    assert.equal(f.sessionReads(), 0);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(await f.secret(104), event === 'logout' ? undefined : SAVED);
    await noOldTraffic(f);
  });
}

// O06..O08/O26: test a harder interleaving than a late HTTP reply. The real
// Asset update has ALREADY published its index, but its promise is still held;
// vault's post-publication guard must roll back after Root invalidates it.
for (const event of ['logout', 'site-switch', 'page-disappear']) {
  test(`a late native rotation index publication is rolled back after ${event}`, async t => {
    const f = await fixture(t); await f.start();
    const hold = holdAsset(f, 'update', alias => alias === ALIAS, 'after');
    f.state.sessionReply = () => rotated(alice, 'cancelled-token', 'cancelled-session');
    const pending = f.page.notificationService.refresh();
    try {
      await hold.reached; invalidate(f, event);
      assert.equal(f.context.NativeAccountContext.get(), undefined);
    } finally {
      hold.release(); await pending; await f.drain();
    }
    assert.equal(await f.secret(104), event === 'logout' ? undefined : SAVED);
    assert.equal(f.page.notificationServiceStarted, false);
    await noOldTraffic(f);
  });
}

// O26: cancelled publication + logout cleanup + fresh SAME alias publication.
test('cancelled rotation rollback and late logout cleanup cannot delete a fresh same-alias replacement', async t => {
  const f = await fixture(t); await f.start();
  const hold = holdAsset(f, 'update', alias => alias === ALIAS, 'after');
  f.state.sessionReply = () => rotated(alice, 'cancelled-token', 'cancelled-session');
  const pending = f.page.notificationService.refresh();
  let login;
  try {
    await hold.reached; f.page.applyLoggedOut();
    login = visibleLogin(f); await settle();
    assert.equal(f.context.NativeAccountContext.get(), undefined);
  } finally {
    hold.release(); await pending; await login; await f.drain();
  }
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"fresh-token","sessionCookie":"fresh-session"}');
  assert.equal(f.context.NativeAccountContext.get().accountId, '104');
  const cold = await coldStart(t, f);
  assert.equal(cold.wire[0].headers.Cookie, '_t=fresh-token; _forum_session=fresh-session');
});

// O27: single-site native credentials are per ACCOUNT, not host-cookie aliases.
// A skipped write must retain the old partition and not touch the other one.
test('a cancelled chunk write retains the old committed partition without touching another account', async t => {
  const f = await fixture(t); await f.start();
  await new f.context.NativeCredentialVault('forum', '105').save(BOB);
  const hold = holdAsset(f, 'add', alias => alias.startsWith(ALIAS + '.'));
  f.state.sessionReply = () => rotated(alice, 'cancelled-token', 'cancelled-session');
  const pending = f.page.notificationService.refresh();
  try {
    await hold.reached; invalidate(f, 'site-switch');
  } finally {
    hold.release(); await pending; await f.drain();
  }
  assert.equal(await f.secret(104), SAVED);
  assert.equal(await f.secret(105), BOB);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
});

// O28: retired fingerprint diagnostics have no active native role, but cleanup
// must not erase unrelated old-site data, drafts/model state or preferences.
test('late logout cleanup cannot erase another account or unrelated site diagnostics drafts and preferences', async t => {
  const f = await fixture(t); await f.start();
  await new f.context.NativeCredentialVault('forum', '105').save(BOB);
  const hold = holdAsset(f, 'remove', alias => alias === ALIAS);
  f.page.applyLoggedOut();
  try {
    await hold.reached; invalidate(f, 'site-switch');
    f.prefs.set('auth_token_last_reject_at_other.example.test', 123);
    f.prefs.set('draft_other.example.test_7', '{"raw":"unsent draft"}');
    f.prefs.set('font_scale', 1.25);
  } finally {
    hold.release(); await f.drain();
  }
  assert.equal(await f.secret(104), undefined);
  assert.equal(await f.secret(105), BOB);
  assert.equal(f.prefs.get('auth_token_last_reject_at_other.example.test'), 123);
  assert.equal(f.prefs.get('draft_other.example.test_7'), '{"raw":"unsent draft"}');
  assert.equal(f.prefs.get('font_scale'), 1.25);
});

// O29 explicit contract replacement: legacy Web auth migration is RETIRED,
// not moved behind a compatibility shim. Preserve user data, never restore it
// into native authority on startup/background/foreground or a cold restart.
test('legacy Web auth state is never restored or migrated in the background and user model data survives', async t => {
  const f = await fixture(t, true, null);
  f.prefs.set('auth_cookie_linux.do__t', 'legacy-token');
  f.prefs.set('auth_cookie_linux.do__forum_session', 'legacy-session');
  f.prefs.set('draft_linux.do_42', '{"raw":"keep my draft"}');
  f.prefs.set('model_config', '{"model":"local-choice"}');
  f.prefs.set('font_scale', 1.25);
  f.config.header = '_t=legacy-web-token; _forum_session=legacy-web-session';
  await f.start(); f.ability.onBackground();
  await f.foreground(true); await f.advance(600000);
  assert.equal(await f.secret(104), undefined);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.deepEqual(f.wire, []);
  const cold = await coldStart(t, f);
  assert.equal(await cold.secret(104), undefined);
  assert.equal(cold.context.NativeAccountContext.get(), undefined);
  assert.deepEqual(cold.wire, []);
  assert.equal(cold.prefs.get('draft_linux.do_42'), '{"raw":"keep my draft"}');
  assert.equal(cold.prefs.get('model_config'), '{"model":"local-choice"}');
  assert.equal(cold.prefs.get('font_scale'), 1.25);
  assert.equal(cold.prefs.get('auth_cookie_linux.do__t'), 'legacy-token', 'inert old data is not migrated');
});
