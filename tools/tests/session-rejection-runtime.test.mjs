// Native auth/rejection regressions. R01..R35 map the immutable legacy tests.
// Raw AuthService tests isolate JsonNetworkClient; integration tests run real
// Root/session/vault/rcp/notification/events/identity with SDK I/O boundaries only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { TextDecoder } from 'node:util';
import test from 'node:test';
import vm from 'node:vm';
import { alice, bob, json, renderLoginPage, settle } from './helpers/native-root-account.mjs';
import { html, plain } from './helpers/native-root-runtime.mjs';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const SAVED = '{"mode":"cookie","authToken":"saved-native"}';
const ALIAS = 'arkdo.native.1.forum.104';
const response = (statusCode, data, loggedOutByServer, challengeState = 'none') => ({
  success: statusCode >= 200 && statusCode < 300,
  statusCode, challengeState, data, loggedOutByServer,
  error: statusCode >= 400 ? { code: 'unexpected_response', message: 'fixture response' } : undefined
});

// A raw NetworkResult is not an SDK HTTP reply. NativeRcpClient deliberately
// rejects all Discourse-Logged-Out responses, including a contradictory 200.
function authFixture(raw) {
  const requests = [];
  const context = vm.createContext({});
  for (const [path, names] of [
    ['network/NetworkTypes', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']],
    ['network/NetworkResults', ['forwardFailure', 'unexpectedResponse']],
    ['web/CookieProbe', ['CookiePresence']],
    ['auth/SessionVerdict', ['judgeSession', 'isTokenDeclaredDead']],
    ['auth/AuthService', ['AuthService']]
  ]) {
    const source = readFileSync(new URL(`services/${path}.ets`, root), 'utf8')
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(context, vm.runInContext(stripTypeScriptTypes(
      `(() => { ${source}; return { ${names.join(', ')} }; })()`, { mode: 'transform' }), context));
  }
  const client = { async getJson(path) { requests.push(path); return raw; } };
  return { auth: new context.AuthService(client), requests };
}

// R01..R04 preserve the exact AuthService input contract and first evidence.
for (const [name, raw, wantSuccess, wantVerdict] of [
  ['404 rejection', response(404, undefined, true), true, 'anonymous-confirmed'],
  ['403 rejection', response(403, undefined, true), false, undefined],
  ['200 anonymous rejection', response(200, '{"current_user":null}', true), true, 'anonymous-confirmed'],
  ['malformed rejection body', response(200, '{bad-json', true), false, undefined]
]) {
  test(`auth retains original server rejection evidence for ${name}`, async () => {
    const f = authFixture(raw), result = await f.auth.probeSession();
    assert.equal(result.success, wantSuccess);
    assert.equal(result.loggedOutByServer, true);
    assert.equal(result.data?.verdict, wantVerdict);
    if (result.success) assert.equal(result.data.tokenDeclaredDead, raw.statusCode === 404);
    assert.deepEqual(f.requests, ['/session/current.json']);
  });
}

// R05 compatibility facade must not drop the decisive header.
test('the compatibility current-user result retains the decisive rejection header', async () => {
  const f = authFixture(response(404, undefined, true));
  const result = await f.auth.getCurrentUser();
  assert.equal(result.success, true);
  assert.equal(result.data, undefined);
  assert.equal(result.loggedOutByServer, true);
  assert.deepEqual(f.requests, ['/session/current.json']);
});

// R06 rejects a contradictory user instead of publishing an identity.
test('a contradictory rejected user payload cannot confirm an AuthService login', async () => {
  const f = authFixture(response(200, JSON.stringify({ current_user: alice }), true));
  const result = await f.auth.probeSession();
  assert.equal(result.success, false);
  assert.equal(result.loggedOutByServer, true);
  assert.equal(result.data, undefined);
});

function rejection(status = 404, body = { error_type: 'not_logged_in' }) {
  const reply = json(body, status);
  reply.headers['discourse-logged-out'] = '1';
  return reply;
}
function rotated(user = alice, token = 'fresh-native') {
  const reply = json({ current_user: user });
  reply.headers['set-cookie'] = `_t=${token}; Path=/; Secure; HttpOnly`;
  return reply;
}
async function visibleLogin(f, user = alice, header = '_t=fresh-visible; _forum_session=fresh-session') {
  f.config.header = header;
  f.state.sessionReply = () => json({ current_user: user });
  f.state.bootstrap = () => html(user);
  f.page.openLoginPage();
  f.visibleHandoffs++;
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  await f.page.nativeSessionTask;
  await f.drain();
}
function holdAsset(f, operation, match, phase = 'before') {
  const sdk = f.context.asset, original = sdk[operation];
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let used = false;
  sdk[operation] = async (...args) => {
    const alias = new TextDecoder().decode(args[0].get('alias'));
    if (used || !match(alias)) return original(...args);
    used = true;
    const value = phase === 'after' ? await original(...args) : undefined;
    entered.resolve(alias);
    await gate.promise;
    return phase === 'after' ? value : original(...args);
  };
  return { reached: entered.promise, release() { sdk[operation] = original; gate.resolve(); } };
}
function busRejection(f, overrides = {}) {
  f.context.MessageBusEventBus.publishPayload(JSON.stringify({
    type: 'session-rejected', statusCode: 403, stage: 'poll-auth',
    siteEpoch: f.site.epoch, sessionVersion: f.context.SessionEventBus.getCurrentVersion(), ...overrides
  }));
}
async function noAutomaticAuth(f) {
  const reads = f.sessionReads(), writes = f.wire.filter(row => row.verb !== 'GET' && !row.url.includes('/message-bus/')).length;
  await f.foreground(false); await f.foreground(true);
  f.page.scheduleNetworkSessionRecheck('rejection-regression');
  f.page.recheckSessionIfNeeded(); f.page.updateSessionWatchdog();
  await f.advance(600000);
  f.page.startNotificationPolling(); f.bridge.resumeMessageBus(); f.bridge.startMessageBus();
  await f.drain();
  assert.equal(f.sessionReads(), reads, 'rejected authority must not implicitly resend credentials');
  assert.equal(f.wire.filter(row => row.verb !== 'GET' && !row.url.includes('/message-bus/')).length, writes,
    'no business write replay');
  assert.deepEqual(f.recovery, { reloads: 0, recovered: 0, windows: 0, windowEnds: 0 });
}

// Observe every host-state assignment, not just the state after an await.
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

// Native integration fixture: keep real Preferences/identity serialization and
// observe the same host-state publication that retained message pages consume.
async function nativeRejectionFixture(t, { snapshot = alice, durable, start = true } = {}) {
  const { nativeRootRuntime } = await import('./helpers/native-root-runtime.mjs');
  const { alice } = await import('./helpers/native-root-account.mjs');
  const { method, readEts } = await import('./helpers/arkui-vm.mjs');
  const f = await nativeRootRuntime(t, true, snapshot);
  const prefs = new Map();
  const host = {};
  f.site.host = 'linux.do';
  f.context.preferences = { getPreferencesSync(context, options) {
    assert.equal(context, host);
    assert.equal(options.name, 'app_settings');
    return { getSync: (key, fallback) => prefs.has(key) ? prefs.get(key) : fallback,
      putSync: (key, value) => prefs.set(key, value), deleteSync: key => prefs.delete(key), async flush() {} };
  } };
  f.load('common/prefs/AppSettingsStore', ['AppSettingsStore']);
  f.load('services/session/IdentitySnapshot', ['identitySnapshotKey', 'serializeIdentity', 'parseIdentity']);
  const source = readEts('views/pages/RootTabPage');
  const names = ['readMessageCenterHostState', 'loadIdentitySnapshot', 'saveIdentitySnapshot', 'clearIdentitySnapshot'];
  const Slice = f.run(`(() => { class IdentityRoot { ${names.map(name => method(source, name)).join('\n')} }; return IdentityRoot; })()`);
  for (const name of names) f.page[name] = Slice.prototype[name];
  f.page.getUIContext = () => ({ getHostContext: () => host });
  const identityKey = f.context.identitySnapshotKey('linux.do');
  if (snapshot) prefs.set(identityKey, f.context.serializeIdentity(snapshot));
  if (durable) {
    for (const [key, row] of durable.rows) f.rows.set(key, new Map([...row].map(([tag, value]) =>
      [tag, value instanceof Uint8Array ? new Uint8Array(value) : value])));
    for (const [key, value] of durable.prefs) prefs.set(key, value);
  }
  f.config.nativeUser = { ...alice, all_unread_notifications_count: 9, unread_high_priority_notifications: 2 };
  const unsubscribe = f.context.CurrentUserEventBus.subscribe(user => f.page.applyCurrentUserSnapshot(user));
  t.after(unsubscribe);
  f.visibleHandoffs = 0;
  t.after(() => {
    assert.deepEqual(f.web, [], 'background Web SDK is forbidden');
    assert.equal(f.effects.webInit, 0, 'native auth never initializes ArkWeb');
    assert.equal(f.effects.cookieReads, f.visibleHandoffs, 'only an explicit visible completion may read cookies');
    assert.equal(f.effects.cookieProbes, 0);
    assert.deepEqual(f.effects.cookieSaves, Array(f.visibleHandoffs).fill('LoginPage'));
    assert.deepEqual(f.effects.legacyAuth, []);
    assert.equal(f.effects.backups, 0);
  });
  if (start) await f.start();
  return Object.assign(f, { prefs, identityKey });
}

// R07: pass the FIRST decisive response to Root; a second probe loses proof.
test('native notification rejection clears identity and vault once without another probe or reload', async t => {
  const f = await nativeRejectionFixture(t), reads = f.sessionReads();
  f.state.sessionReply = () => rejection();
  await f.page.notificationService.refresh(); await f.drain();
  assert.equal(f.sessionReads(), reads + 1);
  assert.equal(f.rejections.length, 1);
  assert.equal(f.rejections[0].tokenDeclaredDead, true);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.page.currentUser, undefined);
  assert.equal(await f.secret(104), undefined);
  assert.equal(f.prefs.has(f.identityKey), false);
  assert.equal(f.page.notificationServiceStarted, false);
  assert.deepEqual(plain(f.context.NotificationEventBus.current()), { unread: 0, highPriority: 0 });
  assert.equal(f.context.SessionEventBus.getCurrentVersion(), 0, 'rejection does not mint a new login');
  await noAutomaticAuth(f);
});

// R08 and R35: explicit anonymous body invalidates native authority even when
// it is not proof of permanent token death; retired Web backup is not retained.
test('native notification confirmed anonymity clears authority without declaring token death', async t => {
  const f = await nativeRejectionFixture(t), reads = f.sessionReads();
  f.state.sessionReply = () => json({ current_user: null });
  await f.page.notificationService.refresh(); await f.drain();
  assert.equal(f.sessionReads(), reads + 1);
  assert.equal(f.rejections[0].anonymousConfirmed, true);
  assert.equal(f.rejections[0].tokenDeclaredDead, false);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(await f.secret(104), undefined);
  await noAutomaticAuth(f);
});

test('native 403 notification rejection pauses authority but retains its protected credential', async t => {
  const f = await nativeRejectionFixture(t), reads = f.sessionReads();
  f.state.sessionReply = () => rejection(403);
  await f.page.notificationService.refresh(); await f.drain();
  assert.equal(f.sessionReads(), reads + 1, 'the revoked client cannot send a second probe');
  assert.equal(f.rejections[0].tokenDeclaredDead, false);
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(await f.secret(104), SAVED);
  assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true,
    'retained display identity must not authorize private message readers after native rejection');
  assert.equal(f.page.nativeRealtimePaused, true);
  await noAutomaticAuth(f);
});

// R09 + R12: network upgrades use the same native classification and publication.
test('native network upgrade commits its own decisive rejection before releasing readers', async t => {
  const f = await nativeRejectionFixture(t), reads = f.sessionReads();
  const readable = observeMessageReaders(f.page);
  f.state.sessionReply = () => rejection();
  await f.page.applySessionUpgradeOnly(); await f.drain();
  assert.equal(f.sessionReads(), reads + 1);
  assert.equal(f.page.currentUser, undefined);
  assert.equal(await f.secret(104), undefined);
  assert.deepEqual(readable, []);
});

test('native network upgrade publishes the same-account refreshed identity before reopening readers', async t => {
  const f = await nativeRejectionFixture(t);
  f.page.lastSessionCheckFailed = true;
  const readable = observeMessageReaders(f.page);
  f.state.sessionReply = () => json({ current_user: { ...alice, name: 'Verified refresh' } });
  await f.page.applySessionUpgradeOnly();
  assert.equal(f.page.lastSessionCheckFailed, false);
  assert.equal(f.page.currentUser.displayName, 'Verified refresh');
  assert.deepEqual([...new Set(readable)], ['alice']);
});

// R13: keep real storage deliberately slow while all UI readers are closed.
test('confirmed native anonymity hides UI before slow secure-store cleanup finishes', async t => {
  const f = await nativeRejectionFixture(t), readable = observeMessageReaders(f.page);
  const hold = holdAsset(f, 'remove', alias => alias === ALIAS);
  f.state.sessionReply = () => rejection();
  const pending = f.page.checkCurrentUser();
  try {
    await hold.reached;
    assert.equal(f.page.currentUser, undefined);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.prefs.has(f.identityKey), false);
    assert.deepEqual(readable, []);
  } finally {
    hold.release(); await pending; await f.drain();
  }
  assert.equal(await f.secret(104), undefined);
});

// R14..R17 preserve conservative failure behavior at the real HTTP boundary.
for (const [name, reply] of [
  ['first 404 without a header', () => json({}, 404)],
  ['ordinary 403', () => json({}, 403)],
  ['server error', () => json({}, 500)],
  ['Cloudflare', () => ({ ...rejection(), headers: { 'content-type': 'text/html',
    'discourse-logged-out': '1', 'cf-mitigated': 'challenge' } })]
]) {
  test(`native notification ${name} preserves identity, unread counts and protected credentials`, async t => {
    const f = await nativeRejectionFixture(t), reads = f.sessionReads();
    f.state.sessionReply = reply;
    await f.page.notificationService.refresh(); await f.drain();
    assert.equal(f.sessionReads(), reads + 1);
    assert.equal(f.page.currentUser.id, 104);
    assert.equal(f.context.LoginGate.isLoggedIn(), true);
    assert.equal(await f.secret(104), SAVED);
    assert.deepEqual(plain(f.context.NotificationEventBus.current()), { unread: 9, highPriority: 2 });
    assert.equal(f.rejections.length, 0);
    assert.equal(f.page.isSheetVisible, false, 'manual verification is not automatic');
  });
}

// R18: real Set-Cookie rotation, not a timer reading Chromium's cookie jar.
test('native notification broadcasts counts and durably follows the HTTP token rotation', async t => {
  const f = await nativeRejectionFixture(t);
  f.state.sessionReply = () => rotated({ ...alice, all_unread_notifications_count: 4 });
  await f.page.notificationService.refresh(); await f.drain();
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.context.NotificationEventBus.current().unread, 4);
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"fresh-native"}');
  assert.equal(f.rejections.length, 0);
});

// R19..R21: SDK late replies after new session/site/stop remain non-authoritative.
for (const invalidate of ['new-session', 'site-switch', 'stop']) {
  test(`late native notification result cannot clear identity after ${invalidate}`, async t => {
    const f = await nativeRejectionFixture(t), reply = Promise.withResolvers();
    const entered = Promise.withResolvers();
    f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
    const pending = f.page.notificationService.refresh();
    try {
      await entered.promise;
      if (invalidate === 'new-session') {
        f.state.sessionReply = () => json({ current_user: alice });
        f.context.SessionEventBus.notifySessionChanged();
        await f.page.nativeSessionTask; await f.drain();
      } else if (invalidate === 'site-switch') {
        f.site.epoch++;
      } else f.page.notificationService.stop(false);
    } finally {
      // Stop only suppresses the notification consumer, not an authoritative
      // HTTP token-death header on a still-owned client. Use anonymous body for
      // that lifecycle; replaced/epoch-cancelled clients must discard even 404.
      reply.resolve(invalidate === 'stop' ? json({ current_user: null }) : rejection());
      await pending; await f.drain();
    }
    assert.equal(f.page.currentUser.id, 104);
    assert.equal(f.context.LoginGate.isLoggedIn(), true);
    assert.equal(await f.secret(104), SAVED);
    assert.equal(f.rejections.length, 0);
  });
}

// R22: a newer same-client confirmation rotates credential revision and fences
// the earlier HTTP reply, including its stale Discourse-Logged-Out header.
test('fresh native Root confirmation fences a stale notification rejection and its storage effects', async t => {
  const f = await nativeRejectionFixture(t), old = Promise.withResolvers(), entered = Promise.withResolvers();
  f.state.sessionReply = () => { entered.resolve(); return old.promise; };
  const pending = f.page.notificationService.refresh();
  try {
    await entered.promise;
    f.state.sessionReply = () => rotated(alice, 'root-confirmed');
    await f.page.checkCurrentUser();
  } finally {
    old.resolve(rejection()); await pending; await f.drain();
  }
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '104');
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"root-confirmed"}');
  assert.equal(f.rejections.length, 0);
});

// R23: no legacy automatic upgrade may supersede quarantine. A NEW explicit
// verified same-account login may; the vault queue must order old clear first.
test('late native cleanup cannot erase a newer explicit same-account verified login', async t => {
  const f = await nativeRejectionFixture(t);
  const hold = holdAsset(f, 'remove', alias => alias === ALIAS);
  f.state.sessionReply = () => rejection();
  const old = f.page.checkCurrentUser();
  let fresh;
  try {
    await hold.reached;
    assert.equal(f.page.currentUser, undefined);
    fresh = visibleLogin(f);
    await settle();
    assert.equal(f.context.NativeAccountContext.get(), undefined, 'new verification cannot publish before durable handoff');
  } finally {
    hold.release(); await old; await fresh; await f.drain();
  }
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '104');
  assert.equal(await f.secret(104), '{"mode":"cookie","authToken":"fresh-visible","sessionCookie":"fresh-session"}');
  assert.equal(f.page.notificationServiceStarted, true);
});

// R24: an authoritative in-flight check owns the result; upgrade cannot race it.
test('native network upgrade defers to an already running authoritative check', async t => {
  const f = await nativeRejectionFixture(t), reply = Promise.withResolvers(), entered = Promise.withResolvers();
  const reads = f.sessionReads();
  f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
  const pending = f.page.checkCurrentUser();
  try {
    await entered.promise;
    await f.page.applySessionUpgradeOnly();
    assert.equal(f.sessionReads(), reads + 1);
  } finally { reply.resolve(json({ current_user: alice })); await pending; await f.drain(); }
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '104');
});

// R25: an unreadable explicit handoff cannot revive the quarantined vault,
// including after a cold VM restart that copies only durable SDK data.
test('unreadable explicit login cannot restore a rejected native credential across cold restart', async t => {
  const f = await nativeRejectionFixture(t);
  f.state.sessionReply = () => rejection();
  await f.page.checkCurrentUser(); await f.drain();
  await visibleLogin(f, alice, '');
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(await f.secret(104), undefined);
  f.page.aboutToDisappear(); await f.drain();
  const cold = await nativeRejectionFixture(t, { snapshot: null, durable: f });
  assert.equal(cold.sessionReads(), 0, 'neither Web jar nor retired backup is a native restore source');
  assert.equal(cold.context.NativeAccountContext.get(), undefined);
});

// R26: old fingerprint release becomes account-scoped native authority. A new
// alice login must not release a retained/rejected bob partition or old client.
test('explicit native login grants only the verified partition and keeps old authority revoked', async t => {
  const f = await nativeRejectionFixture(t), oldClient = f.page.nativeAccountSession?.active;
  assert.ok(oldClient, 'the regression must exercise the actual prior native client');
  await new f.context.NativeCredentialVault('forum', '105').save('{"mode":"cookie","authToken":"bob-isolated"}');
  f.state.sessionReply = () => rejection();
  await f.page.checkCurrentUser(); await f.drain();
  await visibleLogin(f);
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '104');
  assert.equal(await f.secret(105), '{"mode":"cookie","authToken":"bob-isolated"}');
  const reads = f.wire.length;
  assert.equal((await oldClient.getJson('/notifications.json')).success, false);
  assert.equal(f.wire.length, reads, 'retired client cannot borrow a new grant');
});

// R27, R29: MessageBus hints are not canonical token death; canonical 403/500
// preserves the protected credential. Terminal native engines have stricter
// no-auto-recovery tests below and in native-root-realtime.test.mjs.
for (const status of [403, 500]) {
  test(`MessageBus hint ${status} cannot declare native token death or reload a host`, async t => {
    const f = await nativeRejectionFixture(t), reads = f.sessionReads();
    f.state.sessionReply = () => json({}, status);
    busRejection(f, { statusCode: status === 500 ? 404 : 403, tokenDeclaredDead: true, anonymousConfirmed: true });
    await f.drain();
    assert.equal(f.sessionReads(), reads + 1);
    assert.equal(f.rejections[0].tokenDeclaredDead, false, 'payload cannot self-promote hint authority');
    assert.equal(f.rejections[0].anonymousConfirmed, false);
    assert.equal(f.page.currentUser.id, 104);
    assert.equal(await f.secret(104), SAVED);
    assert.equal(f.context.NotificationEventBus.current().unread, 9);
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(f.recovery.reloads, 0);
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), 0);
    assert.equal(f.context.ChallengeEventBus.getCurrentVersion(), 0);
  });
}

// R28: verified user action creates a NEW native binding, never unlatches the old.
test('manual visible sign-in recovers a rejected native bus without reviving its old engine', async t => {
  const f = await nativeRejectionFixture(t, { start: false });
  f.state.pollReply = () => json({ error_type: 'not_logged_in' }, 403);
  await f.start();
  const old = f.page.nativeMessageBus;
  assert.equal(f.page.nativeRealtimePaused, true);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  await noAutomaticAuth(f);
  f.state.pollReply = () => new Promise(() => {});
  await visibleLogin(f);
  const polls = f.polls.length;
  old.startMessageBus(); await f.drain();
  assert.equal(f.polls.length, polls);
  assert.notEqual(f.page.nativeMessageBus, old);
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '104');
  assert.equal(f.page.notificationServiceStarted, true);
});

// R30,R31: canonical rejection revokes native clients even when an unrelated
// legacy Web jar is inaccessible; there is no cookie-delete capability here.
test('canonical MessageBus loss clears native authority once and cannot restart rejected traffic', async t => {
  const f = await nativeRejectionFixture(t), reads = f.sessionReads();
  f.state.sessionReply = () => rejection();
  busRejection(f); await f.drain();
  assert.equal(f.sessionReads(), reads + 1);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(await f.secret(104), undefined);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  for (let i = 0; i < 3; i++) f.bridge.startMessageBus();
  await noAutomaticAuth(f);
});

// R32..R34: each metadata fence is independent and tested with real Root handler.
for (const metadata of [
  { siteEpoch: -1, sessionVersion: 0 },
  { siteEpoch: 1, sessionVersion: -1 },
  { siteEpoch: undefined, sessionVersion: undefined }
]) {
  test(`stale or unscoped MessageBus rejection is ignored: ${JSON.stringify(metadata)}`, async t => {
    const f = await nativeRejectionFixture(t), reads = f.sessionReads();
    const handled = f.page.handledRejectedVersion;
    busRejection(f, metadata); await f.drain();
    assert.equal(f.sessionReads(), reads);
    assert.equal(f.page.handledRejectedVersion, handled);
    assert.equal(f.context.LoginGate.isLoggedIn(), true);
    assert.equal(await f.secret(104), SAVED);
    assert.equal(f.page.notificationServiceStarted, true);
    assert.equal(f.rejections.length, 0, 'SessionEventBus rejects stale or unscoped evidence before publication');
  });
}

// R35 native transport retains the header from a 200 anonymous payload without
// calling it token death; unlike raw AuthService input, it is a failed HTTP read.
for (const [name, user] of [['anonymous', null], ['contradictory user', alice]]) {
  test(`native 200 rejection with ${name} cannot keep private readers or silently reacquire authority`, async t => {
    const f = await nativeRejectionFixture(t);
    f.state.sessionReply = () => rejection(200, { current_user: user });
    await f.page.notificationService.refresh(); await f.drain();
    assert.equal(f.rejections[0].anonymousConfirmed, false);
    assert.equal(f.rejections[0].tokenDeclaredDead, false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.page.currentUser.id, 104, 'retain only the display identity');
    assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true);
    assert.equal(f.page.nativeRealtimePaused, true);
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(await f.secret(104), SAVED, 'a nonterminal 200 rejection must preserve the protected credential');
    await noAutomaticAuth(f);
    assert.equal(await f.secret(104), SAVED, 'blocked automatic recovery must not discard the retained credential');
  });
}

// The same 200 evidence must retain the vault when it arrives through Root's
// explicit native recheck rather than the notification consumer (R35).
for (const [name, user] of [['anonymous', null], ['contradictory user', alice]]) {
  test(`Root active 200 rejection with ${name} preserves the vault without retaining authority`, async t => {
    const f = await nativeRejectionFixture(t), readable = observeMessageReaders(f.page);
    f.state.sessionReply = () => rejection(200, { current_user: user });
    await f.page.checkCurrentUser(); await f.drain();
    assert.equal(await f.secret(104), SAVED);
    assert.equal(f.page.currentUser.id, 104, 'the cached display identity grants no access');
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.page.nativeRealtimePaused, true);
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true);
    assert.deepEqual(readable, [], 'a rejected recheck must never reopen private readers');
    await noAutomaticAuth(f);
    assert.equal(await f.secret(104), SAVED);
  });
}

// Missing Root sequence invalidation would leave an in-flight check's spinner
// and publication ownership alive after the notification revoked its client.
test('native notification rejection closes private readers before an older Root check completes', async t => {
  const f = await nativeRejectionFixture(t), reply = Promise.withResolvers(), entered = Promise.withResolvers();
  f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
  const pending = f.page.checkCurrentUser();
  const readable = observeMessageReaders(f.page);
  try {
    await entered.promise;
    const reads = f.sessionReads();
    f.state.sessionReply = () => rejection(403);
    await f.page.notificationService.refresh(); await f.drain();
    assert.equal(f.sessionReads(), reads + 1, 'consume first evidence without another probe');
    assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true);
    assert.equal(f.page.isCheckingSession, false, 'revocation releases the spinner without awaiting old HTTP');
    assert.equal(f.page.nativeRealtimePaused, true);
    assert.deepEqual(readable, [], 'closing checking must not transiently reopen retained identity');
  } finally {
    reply.resolve(json({ current_user: alice })); await pending; await f.drain();
  }
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.page.lastSessionCheckFailed, true);
  assert.equal(await f.secret(104), SAVED);
  assert.deepEqual(readable, [], 'late success cannot reopen the revoked private reader');
  await noAutomaticAuth(f);
});

// Terminal native bus callbacks must close the same private-reader gate, not
// merely stop their engine/timers. Catch checking=false published too early.
for (const kind of ['rejected', 'challenge']) {
  test(`native bus ${kind} closes private readers while an older Root confirmation is pending`, async t => {
    const f = await nativeRejectionFixture(t, { start: false });
    const poll = Promise.withResolvers(), reply = Promise.withResolvers(), entered = Promise.withResolvers();
    f.state.pollReply = () => poll.promise;
    await f.start();
    f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
    const pending = f.page.checkCurrentUser();
    const readable = observeMessageReaders(f.page);
    try {
      await entered.promise;
      poll.resolve(kind === 'rejected' ? json({ error_type: 'not_logged_in' }, 403) :
        { ...html(), statusCode: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } });
      await f.drain();
      assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true,
        'terminal realtime state is not a current verified message identity');
      assert.equal(f.page.isCheckingSession, false, 'release spinner only after closing private readers');
      assert.deepEqual(readable, []);
    } finally {
      poll.resolve(json({ error_type: 'not_logged_in' }, 403));
      reply.resolve(json({ current_user: { ...alice, name: 'late untrusted identity' } }));
      await pending; await f.drain();
    }
    assert.equal(f.page.currentUser.id, 104);
    assert.notEqual(f.page.currentUser.displayName, 'late untrusted identity');
    assert.deepEqual(readable, [], 'late Root success remains fenced');
    assert.equal(await f.secret(104), SAVED);
    await noAutomaticAuth(f);
  });
}

// Regression: a native recheck must not promote an IP-limited rejection body
// into permanent credential loss after the transport correctly retains it.
test('Root active 403 with rejection header and not_logged_in preserves the protected credential', async t => {
  const { nativeRootRuntime } = await import('./helpers/native-root-runtime.mjs');
  const { json } = await import('./helpers/native-root-account.mjs');
  const f = await nativeRootRuntime(t);
  await f.start();
  const credential = await f.secret(104);
  f.state.sessionReply = () => {
    const reply = json({ error_type: 'not_logged_in' }, 403);
    reply.headers['discourse-logged-out'] = '1';
    return reply;
  };
  await f.page.checkCurrentUser();
  await f.drain();
  assert.equal(await f.secret(104), credential, '403 body must not erase a potentially valid protected credential');
  assert.equal(f.page.currentUser?.id, 104, 'retain the display identity without retaining active authority');
  assert.equal(f.page.nativeRealtimePaused, true);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.page.notificationServiceStarted, false);
  const reads = f.sessionReads();
  await f.foreground(false);
  await f.foreground(true);
  await f.advance(600000);
  assert.equal(f.sessionReads(), reads, 'rejected authority cannot automatically resend retained credentials');
  assert.deepEqual(f.web, []);
  assert.equal(f.effects.cookieReads, 0);
});

// Catches publishing checking=false before a failed check has closed the
// private-reader gate. Every assignment is observable, not only final state.
test('native failed identity confirmation never republishes an unconfirmed message account', async t => {
  const { json } = await import('./helpers/native-root-account.mjs');
  const f = await nativeRejectionFixture(t);
  const readable = observeMessageReaders(f.page);
  f.state.sessionReply = () => json({ errors: ['unavailable'] }, 503);
  await f.page.checkCurrentUser();
  assert.equal(f.page.currentUser.username, 'alice', 'a display snapshot may survive a temporary failure');
  assert.equal(f.page.readMessageCenterHostState().sessionCheckFailed, true);
  assert.deepEqual(readable, [], 'an in-flight/failed check must not transiently reopen private readers');
});

test('native explicit account switch publishes the new identity before reopening message readers', async t => {
  const { bob, json, renderLoginPage } = await import('./helpers/native-root-account.mjs');
  const f = await nativeRejectionFixture(t);
  const readable = observeMessageReaders(f.page);
  f.config.header = '_t=bob-visible; _forum_session=bob-session';
  f.state.sessionReply = () => json({ current_user: bob });
  const { html } = await import('./helpers/native-root-runtime.mjs');
  f.state.bootstrap = () => html(bob);
  f.page.openLoginPage();
  f.visibleHandoffs++;
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  await f.page.nativeSessionTask;
  await f.drain();
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '105');
  assert.deepEqual([...new Set(readable)], ['bob'], 'old account must never regain a reader during new-login publication');
});


for (const outcome of ['terminal', 'identity-mismatch']) {
  test(`native ${outcome} closes the old message identity before releasing the checking gate`, async t => {
    const { bob, json } = await import('./helpers/native-root-account.mjs');
    const f = await nativeRejectionFixture(t);
    const readable = observeMessageReaders(f.page);
    f.state.sessionReply = () => {
      if (outcome === 'identity-mismatch') return json({ current_user: bob });
      const reply = json({ error_type: 'not_logged_in' }, 404);
      reply.headers['discourse-logged-out'] = '1';
      return reply;
    };
    await f.page.checkCurrentUser();
    await f.drain();
    assert.equal(f.page.currentUser, undefined);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.deepEqual(readable, [], 'neither rejected nor mismatched identity may briefly reopen private readers');
  });
}

test('native failed credential restore does not republish the retained display snapshot', async t => {
  const { json } = await import('./helpers/native-root-account.mjs');
  const f = await nativeRejectionFixture(t);
  f.state.sessionReply = () => json({ errors: ['unavailable'] }, 503);
  await f.page.checkCurrentUser();
  const readable = observeMessageReaders(f.page);
  f.page.reloadHostForDoh();
  await f.page.nativeSessionTask;
  await f.drain();
  assert.equal(f.page.currentUser.username, 'alice');
  assert.equal(f.page.lastSessionCheckFailed, true);
  assert.equal(f.page.hasCheckedSession, true);
  assert.equal(f.page.isCheckingSession, false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.deepEqual(readable, [], 'restore must classify its outcome before reopening the reader gate');
});

test('native credential restore keeps readers closed while verification is pending then publishes success', async t => {
  const { alice, json } = await import('./helpers/native-root-account.mjs');
  const f = await nativeRejectionFixture(t);
  f.state.sessionReply = () => json({ errors: ['unavailable'] }, 503);
  await f.page.checkCurrentUser();
  const readable = observeMessageReaders(f.page);
  let release;
  let entered;
  const awaitingRequest = new Promise(resolve => { entered = resolve; });
  f.state.sessionReply = () => new Promise(resolve => { release = resolve; entered(); });
  f.page.reloadHostForDoh();
  try {
    await awaitingRequest;
    assert.equal(f.page.isCheckingSession, true);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.deepEqual(readable, [], 'clearing last failure cannot reopen the previous account before verification');
  } finally {
    release(json({ current_user: alice }));
    await f.page.nativeSessionTask;
    await f.drain();
  }
  assert.equal(f.context.NativeAccountContext.get()?.accountId, '104');
  assert.equal(f.page.isCheckingSession, false);
  assert.equal(f.page.hasCheckedSession, true);
  assert.equal(f.page.lastSessionCheckFailed, false);
  assert.deepEqual([...new Set(readable)], ['alice']);
});
