import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear } from './helpers/arkui-vm.mjs';
import { startupFixture, renderLoginPage, alice, bob, json, settle } from './helpers/native-root-account.mjs';

test('old installation flags and persisted LoginGate cannot initialize Web or authorize a fresh native launcher', async () => {
  const f = await startupFixture(null);
  f.context.LoginGate.setLoggedIn(true);
  f.context.LoginGate.setUserPrivileges(4, true);
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.equal(f.effects.webInit, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.context.LoginGate.isStaff(), false);
  assert.equal(f.page.nativeGuest, true);
  assert.equal(f.page.hasCheckedSession, true);
  assert.equal(f.bridge.canFetch(), true);
  assert.deepEqual(f.wire, []);
  assert.deepEqual(f.web, []);
});

test('cold startup verifies the vault identity natively, then binds account requests without any Web callback', async () => {
  const f = await startupFixture();
  f.config.nativeUser = { ...alice, trust_level: 3, moderator: true, draft_count: 2 };
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.equal(f.effects.webInit, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.context.LoginGate.trustLevel(), 3);
  assert.equal(f.context.LoginGate.isStaff(), true);
  assert.equal(f.page.nativeGuest, false);
  assert.equal(f.page.currentUser.draftCount, 2);
  assert.equal(f.page.isCheckingSession, false);
  assert.equal(f.page.hasCheckedSession, true);
  assert.equal(f.bridge.canFetch(), true);
  assert.deepEqual(JSON.parse((await f.bridge.getJson('/t/42.json')).data), { source: 'native', id: 42 });
  assert.deepEqual(f.wire.map(r => r.url), ['https://linux.do/session/current.json', 'https://linux.do/t/42.json']);
  assert.deepEqual(f.web, []);
});

test('a cached snapshot remains display-only while the native identity read is pending', async t => {
  const f = await startupFixture();
  const entered = Promise.withResolvers(), reply = Promise.withResolvers();
  t.after(() => reply.resolve(json({ current_user: alice })));
  f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
  f.context.LoginGate.setLoggedIn(true);
  f.page.prepareTransport();
  assert.equal(f.context.LoginGate.isLoggedIn(), false, 'cached identity cannot grant writes');
  await entered.promise;
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(f.page.isCheckingSession, true);
  assert.equal(f.page.nativeGuest, true);
  assert.equal((await f.bridge.postForm('/posts', 'raw=never-send')).success, false);
  assert.equal(f.wire.length, 1);
  reply.resolve(json({ current_user: alice }));
  await f.page.nativeSessionTask;
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
});

for (const [status, body, state] of [[503, {}, 'unavailable'], [403, {}, 'unavailable'],
  [401, {}, 'expired'], [200, { current_user: null }, 'expired'], [200, { current_user: bob }, 'identity-mismatch']]) {
  test(`native startup ${state}/${status} never falls back to hidden Web or grants cached privileges`, async () => {
    const f = await startupFixture();
    f.config.nativeReply = () => json(body, status);
    f.page.prepareTransport();
    await f.page.nativeSessionTask;
    assert.equal(f.effects.webInit, 0);
    assert.equal(f.effects.cookieReads, 0);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.page.nativeGuest, true);
    assert.equal(f.page.isCheckingSession, false);
    assert.equal(f.page.hasCheckedSession, true);
    assert.equal(f.wire.length, 1);
    await settle();
    assert.equal(f.wire.length, 1, 'no autonomous login retry');
    assert.equal(!!(await f.secret(104)), state === 'unavailable');
    assert.deepEqual(f.web, []);
  });
}

for (const lifecycle of ['logout', 'anonymous', 'destroy', 'site', 'session']) {
  test(`late startup identity cannot resurrect a session after ${lifecycle}`, { timeout: 5000 }, async t => {
    const f = await startupFixture();
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    t.after(() => reply.resolve(json({ current_user: alice })));
    f.config.nativeReply = () => { entered.resolve(); return reply.promise; };
    f.page.prepareTransport();
    await settle();
    assert.equal(f.wire.length, 1, 'startup must dispatch native verification without a Web callback');
    await entered.promise;
    const pending = f.page.nativeSessionTask;
    f.config.nativeReply = () => json({}, 503);
    if (lifecycle === 'logout') f.page.applyLoggedOut();
    if (lifecycle === 'anonymous') await f.page.applyConfirmedAnonymous(f.page.sessionCheckSequence, false);
    if (lifecycle === 'destroy') f.page.aboutToDisappear();
    if (lifecycle === 'site') { f.site.epoch++; f.site.isLinuxDo = false; f.page.handleSiteChanged(); }
    if (lifecycle === 'session') f.context.SessionEventBus.notifySessionChanged();
    reply.resolve(json({ current_user: alice }));
    await pending;
    await f.page.nativeSessionTask;
    await settle();
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.page.nativeAccountSession?.active, undefined);
    assert.equal(f.wire[0].handle.closed, true);
    assert.equal(f.effects.webInit, 0);
    assert.deepEqual(f.web, []);
  });
}

test('successful visible login discovers a new account and disposes the visible page before native completion', async () => {
  const f = await startupFixture(null);
  f.page.prepareTransport();
  f.page.openLoginPage();
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  await f.page.nativeSessionTask;
  assert.equal(f.page.isSheetVisible, false);
  rootSheetDisappear(f)();
  assert.equal(f.page.activeSheet, 0);
  assert.equal(f.effects.cookieReads, 1);
  assert.equal(f.effects.webInit, 0, 'Root continuation does not prewarm Web; actual visible-page gate is covered separately');
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(JSON.parse(await f.secret(104)).authToken, 'alice-token');
  assert.equal(f.wire.length, 1);
  assert.deepEqual(f.web, []);
  assert.deepEqual(JSON.parse((await f.bridge.getJson('/t/42.json')).data), { source: 'native', id: 42 });
});

test('DoH change restores the verified vault session with a fresh policy, not a hidden host or a write replay', async () => {
  const f = await startupFixture();
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  f.config.dns = { endpoint: 'https://new-dns.test/dns-query' };
  f.page.reloadHostForDoh();
  await f.page.nativeSessionTask;
  assert.equal(f.effects.webInit, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.wire.length, 2);
  assert.ok(f.wire.every(r => r.verb === 'GET'));
  assert.equal(f.wire[0].handle.closed, true);
  assert.deepEqual(f.web, []);
});
