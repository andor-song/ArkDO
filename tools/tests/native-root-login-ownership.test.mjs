import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear } from './helpers/arkui-vm.mjs';
import { startupFixture, renderLoginPage, alice, bob, json, settle } from './helpers/native-root-account.mjs';

async function guest() {
  const f = await startupFixture(null);
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  f.page.openLoginPage();
  return f;
}

// Each case catches a stale save continuation being promoted into a fresh native
// login before the Root has checked the attempt's original owner.
for (const lifecycle of ['cancel', 'cancel-disappear', 'session', 'site', 'replacement', 'destroy', 'logout', 'anonymous']) {
  test(`real LoginPage save completion cannot import cookies or authorize after ${lifecycle}`, async t => {
    const f = await guest();
    const login = renderLoginPage(f);
    const saved = Promise.withResolvers();
    t.after(() => saved.resolve());
    f.context.WebSessionManager.saveCookies = reason => {
      f.effects.cookieSaves.push(reason);
      return saved.promise;
    };
    const pending = login.signalLoginSuccess('cookiePoll');
    assert.deepEqual(f.effects.cookieSaves, ['LoginPage']);
    assert.equal(f.effects.cookieReads, 0);
    if (lifecycle === 'cancel' || lifecycle === 'cancel-disappear') f.page.closeLoginPage();
    if (lifecycle === 'cancel-disappear') { login.aboutToDisappear(); rootSheetDisappear(f)(); }
    if (lifecycle === 'session') f.context.SessionEventBus.notifySessionChanged();
    if (lifecycle === 'site') { f.site.epoch++; f.page.handleSiteChanged(); }
    if (lifecycle === 'replacement') {
      f.page.closeLoginPage();
      rootSheetDisappear(f)();
      f.page.openLoginPage();
      // ArkUI can refresh a child's props while its earlier async method waits.
      // Reading this.loginAttempt/this.onLoginSuccess after await is not ownership.
      renderLoginPage(f, login);
    }
    if (lifecycle === 'destroy') f.page.aboutToDisappear();
    if (lifecycle === 'logout') f.page.applyLoggedOut();
    if (lifecycle === 'anonymous') await f.page.applyConfirmedAnonymous(f.page.sessionCheckSequence, false);
    await f.page.nativeSessionTask;
    const version = f.context.SessionEventBus.getCurrentVersion();
    const sheet = { visible: f.page.isSheetVisible, active: f.page.activeSheet };
    const session = f.page.nativeAccountSession;
    const currentUser = f.page.currentUser;
    saved.resolve();
    await pending;
    await f.page.nativeSessionTask;
    await settle();
    assert.equal(f.effects.cookieReads, 0, 'reject the old owner before accessing Chromium cookies');
    assert.equal(f.wire.length, 0, 'no native identity request for an invalidated login');
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), version, 'no authority broadcast');
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.page.currentUser, currentUser, 'no authority mutation');
    assert.equal(f.page.nativeAccountSession, session);
    assert.equal(await f.secret(104), undefined);
    assert.deepEqual({ visible: f.page.isSheetVisible, active: f.page.activeSheet }, sheet,
      'an obsolete completion cannot close a replacement sheet');
    assert.deepEqual(f.web, []);
  });
}

test('an old real LoginPage continuation cannot replace or revoke a newer verified login', async t => {
  const f = await guest();
  const oldLogin = renderLoginPage(f);
  const saved = Promise.withResolvers();
  t.after(() => saved.resolve());
  f.context.WebSessionManager.saveCookies = () => saved.promise;
  const oldPending = oldLogin.signalLoginSuccess('cookiePoll');
  f.page.closeLoginPage();
  oldLogin.aboutToDisappear();
  rootSheetDisappear(f)();
  f.page.openLoginPage();
  const newLogin = renderLoginPage(f);
  f.context.WebSessionManager.saveCookies = async () => {};
  f.config.header = '_t=bob-token; _forum_session=bob-session';
  f.config.nativeUser = { ...bob, name: 'Bob', trust_level: 3, moderator: true };
  await newLogin.signalLoginSuccess('pageEnd');
  await f.page.nativeSessionTask;
  assert.equal(f.page.currentUser.id, 105);
  const owner = f.page.nativeAccountSession;
  const version = f.context.SessionEventBus.getCurrentVersion();
  f.config.header = '_t=stale-alice; _forum_session=stale-session';
  f.config.nativeUser = alice;
  saved.resolve();
  await oldPending;
  await f.page.nativeSessionTask;
  assert.equal(f.effects.cookieReads, 1);
  assert.equal(f.wire.length, 1);
  assert.equal(f.context.SessionEventBus.getCurrentVersion(), version);
  assert.equal(f.page.nativeAccountSession, owner);
  assert.equal(f.page.currentUser.id, 105);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.context.LoginGate.isStaff(), true);
  assert.equal(JSON.parse(await f.secret(105)).authToken, 'bob-token');
  assert.equal(await f.secret(104), undefined);
});

test('valid real LoginPage completion releases the visible host before native full-identity verification', async t => {
  const f = await guest();
  const images = f.bridge.publicImages();
  const login = renderLoginPage(f);
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve(json({ current_user: alice })));
  const user = { ...alice, name: 'Alice verified', avatar_template: '/avatar/alice/{size}.png',
    animated_avatar: '/avatar/alice.gif', all_unread_notifications_count: 7,
    unread_high_priority_notifications: 2, draft_count: 4, trust_level: 3, moderator: true,
    sidebar_tags: [{ id: 9, name: 'arkts', slug: 'arkts' }], sidebar_category_ids: [3, 5] };
  f.config.nativeReply = () => reply.promise;
  await login.signalLoginSuccess('pageEnd');
  login.aboutToDisappear();
  assert.equal(f.page.isSheetVisible, false);
  rootSheetDisappear(f)();
  assert.equal(f.page.activeSheet, 0);
  assert.equal(f.context.LoginGate.isLoggedIn(), false, 'Web success is not an account grant');
  assert.equal(await f.secret(104), undefined);
  assert.equal(images.closed, true);
  reply.resolve(json({ current_user: user }));
  await f.page.nativeSessionTask;
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.context.LoginGate.trustLevel(), 3);
  assert.equal(f.context.LoginGate.isStaff(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.page.currentUser)), {
    id: 104, username: 'alice', displayName: 'Alice verified', avatarTemplate: '/avatar/alice/{size}.png',
    animatedAvatar: '/avatar/alice.gif', unreadNotifications: 7, unreadHighPriorityNotifications: 2,
    draftCount: 4, trustLevel: 3, admin: false, moderator: true,
    sidebarTags: [{ id: 9, name: 'arkts', slug: 'arkts' }], sidebarCategoryIds: [3, 5]
  });
  assert.deepEqual(JSON.parse(await f.secret(104)), {
    mode: 'cookie', authToken: 'alice-token', sessionCookie: 'session'
  });
  assert.equal(f.effects.cookieReads, 1);
  assert.equal(f.effects.webInit, 0, 'Root continuation does not prewarm Web; actual visible-page gate is covered separately');
  assert.deepEqual(f.wire.map(r => [r.verb, r.url]), [['GET', 'https://linux.do/session/current.json']]);
  assert.deepEqual(f.web, []);
  assert.equal((await f.bridge.getJson('/t/42.json')).success, true);
});
