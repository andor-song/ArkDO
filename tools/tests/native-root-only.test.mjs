import assert from 'node:assert/strict';
import test from 'node:test';
import { startupFixture, alice, json, settle } from './helpers/native-root-account.mjs';
import { rootSheetDisappear, method, readEts } from './helpers/arkui-vm.mjs';

// Mutations caught: retaining legacy jar quarantine, background Cookie backup,
// and rechecking a permanently rejected current token via an old Web session.
function noBackgroundWeb(f) {
  assert.deepEqual(f.effects.legacyAuth, [], 'native lifecycle must not call the retired Web auth store');
  assert.equal(f.effects.cookieReads, 0, 'native lifecycle must not read shared Web cookies');
  assert.equal(f.effects.cookieProbes, 0, 'native watchdog must not probe shared Web cookies');
  assert.deepEqual(f.effects.cookieSaves, []);
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, [], 'Web SDK access records and throws even if production catches the error');
}

async function signedIn() {
  const f = await startupFixture();
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  return f;
}

test('confirmed native logout revokes the grant and vault without touching legacy Web credentials', async () => {
  const f = await signedIn();
  assert.equal(f.context.NativeAccountContext.get().accountId, '104');
  f.page.applyLoggedOut();
  await settle();
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.page.currentUser, undefined);
  assert.equal(f.page.nativeGuest, true);
  assert.equal(await f.secret(104), undefined, 'clear actual native vault, not only the login flag');
  noBackgroundWeb(f);
});

test('confirmed dead native token clears native authority without invoking a Web-jar quarantine', async () => {
  const f = await signedIn();
  await assert.doesNotReject(() => f.page.applyConfirmedAnonymous(f.page.sessionCheckSequence, true),
    'native token death must not require the retired Web auth store');
  await settle();
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.page.currentUser, undefined);
  assert.equal(await f.secret(104), undefined);
  noBackgroundWeb(f);
});

test('native backgrounding and account snapshots never stash Web cookies', async () => {
  const f = await signedIn();
  f.page.notificationServiceStarted = true;
  f.page.handleAppForegroundChanged(false);
  f.page.applyCurrentUserSnapshot({ ...alice, sidebarTags: [{ name: 'native' }] });
  noBackgroundWeb(f);
  assert.deepEqual(JSON.parse(JSON.stringify(f.page.sidebarTags)), [{ name: 'native' }]);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
});

test('native watchdog eligibility does not depend on Cookie visibility', async () => {
  const f = await startupFixture(null);
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.equal(f.page.shouldRunSessionWatchdog(), false);
  noBackgroundWeb(f);
});

for (const [status, dead] of [[403, false], [404, true]]) {
  test(`${status} rejection carries its exact permanent-death evidence into native cleanup`, async () => {
    const f = await signedIn();
    f.config.nativeReply = () => ({ ...json({}, status), headers: {
      'content-type': 'application/json', 'discourse-logged-out': '1'
    } });
    const cleanup = [];
    const real = f.page.applyConfirmedAnonymous.bind(f.page);
    f.page.applyConfirmedAnonymous = async (requestId, tokenDead) => {
      cleanup.push(tokenDead);
      return real(requestId, tokenDead);
    };
    await f.page.checkCurrentUser();
    await settle();
    assert.deepEqual(cleanup, dead ? [true] : [], '403 must not permanently kill a token; 404 refusal must retain dead=true');
    if (dead) {
      assert.equal(f.page.currentUser, undefined);
      assert.equal(await f.secret(104), undefined);
    } else {
      assert.equal(f.page.currentUser.id, 104);
      assert.ok(await f.secret(104));
    }
    noBackgroundWeb(f);
  });
}

// A retired compatibility toggle must never select a hidden Web host on a new launcher.
test('a legacy transport toggle cannot bypass native verification or enable a hidden host', async () => {
  const f = await startupFixture();
  f.page.nativeSessionMode = false;
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.equal(f.context.LoginGate.isLoggedIn(), true, 'native restore must not be conditional on a legacy toggle');
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(f.wire.length, 1);
  noBackgroundWeb(f);
});

// The visible page owns its engine gate. Prewarming here can issue work before
// that gate and hides a strict-DoH configuration failure from the page.
test('opening the login sheet does not prewarm an engine outside the visible page gate', async () => {
  const f = await startupFixture(null);
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  f.page.openLoginPage();
  assert.equal(f.page.isSheetVisible, true);
  assert.equal(f.page.activeSheet, 1);
  noBackgroundWeb(f);
});

function challengeCoordinator(f, onRecovered = () => { f.effects.unsolicitedRecovery = true; }) {
  for (const [path, names] of [
    ['navigation/AppRoutes', ['AppRouteName']],
    ['services/challenge/ChallengeRecoveryEventBus', ['ChallengeRecoveryEventBus', 'ChallengeRecoveryState']],
    ['services/topic/PublicPageValidator', ['headerValue']],
    ['services/network/StrictDohRequest', ['StrictDohRequest']],
    ['services/challenge/ChallengeResolutionProbe', ['ChallengeResolutionProbe']],
    ['services/challenge/ChallengeRecoveryCoordinator', ['ChallengeRecoveryCoordinator']]
  ]) f.load(path, names);
  f.context.PUBLIC_ORIGIN = 'https://linux.do';
  f.context.clearInterval = f.context.clearTimeout;
  f.context.setInterval = () => { f.effects.silentPolls = (f.effects.silentPolls ?? 0) + 1; return 90; };
  f.page.challengeRecovery = new f.context.ChallengeRecoveryCoordinator(f.bridge, onRecovered);
}

for (const source of ['native-account-read', 'native-message-bus', 'notification', 'topic-read', 'download']) {
  test(`${source} challenge waits for user choice without a hidden recovery window`, async () => {
    const f = await signedIn();
    challengeCoordinator(f);
    const requests = f.wire.length;
    f.page.handleChallengeRequired({ version: 1, source, statusCode: 403, challengeState: f.context.ChallengeState.REQUIRED });
    assert.equal(f.effects.unsolicitedRecovery, undefined, 'challenge must never confirm itself');
    assert.equal(f.effects.silentPolls ?? 0, 0, 'challenge must not schedule silent recovery');
    assert.equal(f.page.challengeRecovery.getState(), f.context.ChallengeRecoveryState.DISMISSED);
    assert.equal(f.page.isSheetVisible, false);
    assert.equal(f.wire.length, requests, 'failed work is not retried on a challenge signal');
    noBackgroundWeb(f);
  });
}

test('visible challenge stays open until the real anonymous native probe confirms manual clearance', async () => {
  const f = await signedIn();
  const recovered = [];
  challengeCoordinator(f, () => recovered.push([f.page.isSheetVisible, f.page.activeSheet]));
  f.page.activeSheet = 2;
  f.page.isSheetVisible = true;
  const reply = Promise.withResolvers();
  f.config.nativeReply = request => {
    assert.equal(request.url, 'https://linux.do/latest.json', 'confirmation uses the public native probe');
    assert.equal(request.headers.Cookie, 'cf_clearance=visible-manual-clearance', 'probe must exclude account credentials');
    assert.equal(request.headers['User-Agent'], 'ArkWeb/fixture');
    assert.equal(request.configuration.security.remoteValidation, 'system');
    assert.equal(request.configuration.transfer.autoRedirect, false);
    return reply.promise;
  };
  const clearance = f.context.NativeClearanceContext ?? f.run('NativeClearanceContext');
  const confirmation = f.page.handleChallengeResolved({
    ...clearance.ticket(), value: 'visible-manual-clearance', userAgent: 'ArkWeb/fixture'
  });
  await settle();
  assert.equal(f.page.challengeRecovery.getState(), f.context.ChallengeRecoveryState.CONFIRMING);
  assert.equal(f.page.isSheetVisible, true, 'visible page remains available while native confirmation is pending');
  assert.deepEqual(recovered, [], 'manual evidence alone cannot report successful recovery');
  reply.resolve(json({ topic_list: { topics: [] } }));
  assert.equal(await confirmation, '');
  assert.deepEqual(recovered, [[true, 2]], 'recovery observers run only after valid public JSON is confirmed');
  assert.equal(f.page.isSheetVisible, false);
  assert.equal(f.page.activeSheet, 2, 'sheet identity is retained until actual UI disappearance');
  rootSheetDisappear(f)();
  assert.equal(f.page.activeSheet, 0);
  f.page.challengeRecovery.dispose();
  noBackgroundWeb(f);
});

// Actual Profile -> AuthService -> native RCP DELETE -> actual Root cleanup.
// UI notifications and the OS push cleanup callback are the only local doubles.
test('profile logout sends one native DELETE, then clears Root before session refresh without a host API', async () => {
  const f = await signedIn();
  const source = readEts('views/pages/ProfilePage');
  const Profile = f.run(`(() => { const LOG_TAG = '[Profile logout]'; return class Profile { ${method(source, 'performLogout')} }; })()`);
  const order = [];
  const page = Object.assign(new Profile(), {
    bridge: f.bridge, getUsername: () => 'alice', isLoggingOut: false, showToast() {},
    async onLogoutCleanup() { order.push('push'); },
    onLoggedOut() { order.push('clear'); f.page.applyLoggedOut(); }
  });
  f.context.SessionEventBus.subscribe(() => {
    order.push('refresh');
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
  });
  f.config.nativeReply = request => {
    if (request.verb === 'DELETE') { order.push('delete'); return json({}); }
    return json({ current_user: null });
  };
  // AuthService must obtain CSRF once; this must not be mistaken for logout replay.
  const base = f.config.nativeReply;
  f.config.nativeReply = request => request.url.endsWith('/session/csrf.json') ? json({ csrf: 'csrf-value' }) : base(request);
  await assert.doesNotReject(() => page.performLogout());
  await settle();
  assert.equal(f.wire.filter(request => request.verb === 'DELETE').length, 1);
  assert.deepEqual(order, ['push', 'delete', 'clear', 'refresh']);
  assert.equal(await f.secret(104), undefined);
  noBackgroundWeb(f);
});

test('nonterminal native refusal keeps the durable credential but pauses every automatic recheck', async () => {
  const f = await signedIn();
  f.config.nativeReply = () => ({ ...json({}, 403), headers: { 'discourse-logged-out': '1' } });
  await f.page.checkCurrentUser();
  assert.equal(f.page.nativeRealtimePaused, true, 'a rejected active binding must require explicit recovery');
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.ok(await f.secret(104));
  const count = f.wire.length;
  await f.page.checkCurrentUser();
  await f.page.applySessionUpgradeOnly();
  f.page.handleAppForegroundChanged(true);
  await settle();
  assert.equal(f.wire.length, count, 'foreground/network/watchdog must not revive a rejected binding');
  noBackgroundWeb(f);
});
