import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts } from './helpers/arkui-vm.mjs';
import { startupFixture, alice, bob, json, settle } from './helpers/native-root-account.mjs';

async function ready(user = alice) {
  const f = await startupFixture();
  f.config.nativeUser = user;
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  return f;
}

// A recheck must update the verified account, never Chromium's stale cookie jar.
for (const entry of ['checkCurrentUser', 'applySessionUpgradeOnly']) {
  test(`${entry} refreshes native identity and persists a rotated native token without Web cookie access`, async () => {
    const f = await ready();
    f.config.nativeReply = () => ({ ...json({ current_user: { ...alice, trust_level: 2, admin: true, name: 'Alice refreshed' } }),
      headers: { 'content-type': 'application/json', 'set-cookie': '_t=rotated-native; Path=/; Secure; HttpOnly' } });
    await f.page[entry]();
    await settle();
    assert.equal(f.page.currentUser.displayName, 'Alice refreshed');
    assert.equal(f.context.LoginGate.trustLevel(), 2);
    assert.equal(f.context.LoginGate.isStaff(), true);
    assert.equal(JSON.parse(await f.secret(104)).authToken, 'rotated-native');
    assert.equal(f.effects.cookieReads, 0);
    assert.equal(f.effects.backups, 0);
    assert.deepEqual(f.effects.cookieSaves, []);
    assert.deepEqual(f.wire.map(r => r.url), Array(2).fill('https://linux.do/session/current.json'));
    assert.deepEqual(f.web, []);
  });
}

test('a changed native identity cannot silently switch the UI or retain the old account grant', async () => {
  const f = await ready();
  f.config.nativeReply = () => json({ current_user: bob });
  await f.page.checkCurrentUser();
  await settle();
  assert.equal(f.page.currentUser, undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.page.nativeAccountSession, undefined);
  assert.equal(await f.secret(104), undefined);
  assert.equal(await f.secret(105), undefined);
  assert.equal((await f.bridge.postForm('/posts', 'raw=must-not-send')).success, false);
  assert.equal(f.wire.length, 2);
});

for (const [label, status, body, expired] of [
  ['unauthorized', 401, {}, true], ['confirmed anonymous', 200, { current_user: null }, true],
  ['unavailable', 503, {}, false], ['ordinary forbidden', 403, {}, false], ['ordinary missing', 404, {}, false],
  ['explicit not_logged_in', 403, { error_type: 'not_logged_in', errors: ['You need to be logged in to do that.'] }, true],
  ['network failure', 0, undefined, false]
]) {
  test(`native account recheck ${label}/${status} ${expired ? 'expires' : 'preserves'} the verified account without hidden recovery`, async () => {
    const f = await ready({ ...alice, trust_level: 3, admin: true });
    const session = f.page.nativeAccountSession;
    f.config.nativeReply = () => {
      if (status === 0) throw Object.assign(Error('offline'), { code: 2300006 });
      return json(body, status);
    };
    await f.page.checkCurrentUser();
    await settle();
    assert.equal(f.context.LoginGate.isLoggedIn(), !expired);
    assert.equal(f.context.LoginGate.isStaff(), !expired);
    assert.equal(f.context.LoginGate.trustLevel(), expired ? -1 : 3);
    assert.equal(f.page.currentUser?.id, expired ? undefined : 104);
    assert.equal(f.page.nativeAccountSession, expired ? undefined : session);
    assert.equal(!!(await f.secret(104)), !expired);
    assert.equal(f.page.lastSessionCheckFailed, !expired);
    assert.equal(f.effects.cookieReads, 0);
    assert.equal(f.effects.webInit, 0);
    assert.equal(f.effects.backups, 0);
    assert.notEqual(f.page.isSheetVisible, true);
    if (expired) assert.equal((await f.bridge.postForm('/posts', 'raw=must-not-send')).success, false);
    assert.equal(f.wire.length, 2, 'no retry or write replay');
    assert.ok(f.wire.every(request => request.verb === 'GET'));
  });
}

test('a challenge-marked 403 is not explicit authentication rejection and never opens a visible page automatically', async () => {
  const f = await ready();
  const session = f.page.nativeAccountSession;
  f.config.nativeReply = () => ({ ...json({ error_type: 'not_logged_in' }, 403),
    headers: { 'content-type': 'application/json', 'cf-mitigated': 'challenge' } });
  await f.page.checkCurrentUser();
  await settle();
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(f.page.nativeAccountSession, session);
  assert.equal(JSON.parse(await f.secret(104)).authToken, 'saved-native');
  assert.equal(f.page.lastSessionCheckFailed, true);
  assert.notEqual(f.page.isSheetVisible, true);
  assert.equal(f.effects.webInit, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.deepEqual(f.wire.map(request => request.verb), ['GET', 'GET']);
});

for (const entry of ['foreground', 'refresh']) {
  test(`${entry} retries a failed native restore using only the vault`, async () => {
    const f = await startupFixture();
    f.config.nativeReply = () => json({}, 503);
    f.page.prepareTransport();
    await f.page.nativeSessionTask;
    assert.equal(f.page.nativeGuest, true);
    f.config.nativeReply = () => json({ current_user: alice });
    if (entry === 'foreground') f.page.handleAppForegroundChanged(true);
    else f.page.recheckSessionIfNeeded();
    await f.page.nativeSessionTask;
    await settle();
    assert.equal(f.context.LoginGate.isLoggedIn(), true);
    assert.equal(f.wire.length, 2);
    assert.ok(f.wire.every(r => r.verb === 'GET'));
    assert.equal(f.effects.cookieReads, 0);
    assert.equal(f.effects.webInit, 0);
  });
}

// Use the actual Root scheduling methods rather than the shared fixture's
// unrelated UI-effect doubles. Only the host's clock is synthetic.
function realWatchdog(f) {
  const source = readEts('views/pages/RootTabPage');
  const constants = source.match(/^const SESSION_WATCHDOG_[^\n]+/gm).join('\n');
  const Watchdog = f.run(`(() => { const LOG_TAG = '[Root watchdog]'; ${constants}
    return class Watchdog { ${['updateSessionWatchdog', 'stopSessionWatchdog']
      .map(name => method(source, name)).join('\n')} }; })()`);
  for (const name of ['updateSessionWatchdog', 'stopSessionWatchdog']) {
    f.page[name] = Watchdog.prototype[name];
  }
  f.page.sessionWatchdogTimer = -1;
}

test('native background and account maintenance never schedule a Web cookie backup', async () => {
  const f = await ready();
  realWatchdog(f);
  f.page.notificationServiceStarted = true;
  f.page.handleAppForegroundChanged(false);
  f.page.applyCurrentUserSnapshot({ ...alice, displayName: 'Native refreshed' });
  f.page.updateSessionWatchdog();
  assert.equal(f.timers.size, 0, 'fresh native identity with notifications needs no secondary watchdog');
  assert.equal(f.effects.backups, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.effects.cookieProbes, 0);
  assert.deepEqual(f.effects.cookieSaves, []);
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, []);
  f.page.notificationServiceStarted = false;
  f.page.currentUser = undefined;
  assert.equal(f.page.shouldRunSessionWatchdog(), false);
});

test('native teardown cancels the real watchdog and queued network recheck without starting Web backup', async () => {
  const f = await ready();
  realWatchdog(f);
  f.page.notificationServiceStarted = false;
  f.page.lastSessionCheckFailed = true;
  f.page.updateSessionWatchdog();
  assert.equal(f.timers.size, 1, 'a failed confirmed native session owns one recovery watchdog');
  const watcher = f.page.sessionWatchdogTimer;
  f.timers.set(77, () => assert.fail('cancelled network recheck executed'));
  f.page.netSessionRecheckTimer = 77;
  f.page.aboutToDisappear();
  assert.equal(f.page.sessionWatchdogTimer, -1);
  assert.equal(f.page.netSessionRecheckTimer, -1);
  assert.equal(f.timers.has(watcher), false);
  assert.equal(f.timers.has(77), false);
  assert.equal(f.timers.size, 0);
  assert.equal(f.effects.backups, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.deepEqual(f.effects.cookieSaves, []);
  assert.deepEqual(f.web, []);
});

test('overlapping native rechecks coalesce one read rather than queueing a stale identity publication', async t => {
  const f = await ready();
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve(json({ current_user: alice })));
  f.config.nativeReply = () => reply.promise;
  const first = f.page.checkCurrentUser();
  await settle();
  assert.equal(f.wire.length, 2);
  await f.page.checkCurrentUser();
  await f.page.applySessionUpgradeOnly();
  reply.resolve(json({ current_user: alice }));
  await first;
  await settle();
  assert.equal(f.page.sessionCheckQueued, false);
  assert.equal(f.wire.length, 2);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
});

for (const lifecycle of ['logout', 'destroy', 'site', 'session']) {
  test(`delayed native recheck cannot publish identity after ${lifecycle}`, async t => {
    const f = await ready();
    const reply = Promise.withResolvers();
    t.after(() => reply.resolve(json({ current_user: alice })));
    f.config.nativeReply = () => reply.promise;
    const pending = f.page.checkCurrentUser();
    await settle();
    assert.equal(f.wire.length, 2);
    f.config.nativeReply = () => json({}, 503);
    if (lifecycle === 'logout') f.page.applyLoggedOut();
    if (lifecycle === 'destroy') f.page.aboutToDisappear();
    if (lifecycle === 'site') { f.site.epoch++; f.site.isLinuxDo = false; f.page.handleSiteChanged(); }
    if (lifecycle === 'session') f.context.SessionEventBus.notifySessionChanged();
    reply.resolve(json({ current_user: { ...alice, admin: true } }));
    await pending;
    await f.page.nativeSessionTask;
    assert.notEqual(f.context.LoginGate.isStaff(), true);
    assert.equal(f.page.nativeAccountSession, undefined);
    assert.equal(f.effects.backups, 0);
  });
}
