import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';
import { alice, json, startupFixture, renderLoginPage, settle } from './helpers/native-root-account.mjs';

const ok = { success: true, statusCode: 200, challengeState: 'none', data: '{}' };

function fixture() {
  const site = { epoch: 10, isLinuxDo: true };
  let version = 1;
  const native = [], web = [];
  const f = uiFixture({ CurrentSite: site, SessionEventBus: { getCurrentVersion: () => version }, Log: { i() {} },
    AppConstants: { BASE_URL: 'https://linux.do', HAS_ACTIVE_SITE: true },
    webview: new Proxy({}, { get(_, name) { web.push(name); throw new Error('Web forbidden'); } }),
    Web() { web.push('Web'); throw new Error('Web forbidden'); } });
  // Load the real shared path policy, not a test copy of its regular expressions.
  for (const name of ['NetworkTypes', 'NetworkResults', 'NativeRcpTransport', 'NativeAccountReadRoute', 'ArkWebNetworkBridge']) {
    f.load('services/network/' + name);
  }
  const bridge = f.run('new ArkWebNetworkBridge()');
  // This route-only fixture spies on dispatch; native wire behavior is tested by native-account-network.
  const client = { getJson: async (path, options) => { native.push({ path, options }); return ok; },
    captureAuthority: () => ({ owns: () => true, subscribeRevoked: () => () => {} }) };
  return { f, bridge, client, native, web, nextSession: () => version++, site };
}

test('verified native account reads handle topics, profiles, session and feeds; unrelated endpoints are rejected', async () => {
  const { bridge, client, native, web } = fixture();
  bridge.setNativeAccountReads(client);
  const paths = ['/t/123/4.json', '/t/data-tools/123.json', '/t/123/posts.json?post_ids%5B%5D=4&include_suggested=false',
    '/posts/4.json', '/posts/4/replies?after=1', '/posts/by_number/123/4', '/u/alice.json', '/u/alice/summary.json',
    '/u/alice/bookmarks.json?page=1', '/u/%E7%94%A8%E6%88%B7/bookmarks.json',
    '/u/alice/bookmarks.json?return_to=https://linux.do/t/7&filter=x%2Fy',
    '/discourse-reactions/posts/4/reactions-users-list.json?page=0&limit=30',
    '/session/current.json', '/latest.json', '/notifications.json'];
  for (const path of paths) assert.equal((await bridge.getJson(path, { notifyChallenge: false })).success, true);
  for (const path of ['/u/alice/preferences.json', '/bookmarks.json']) {
    const result = await bridge.getJson(path);
    assert.equal(result.success, false);
    assert.equal(result.error?.failureKind, 'local_abort');
  }
  assert.deepEqual(native.map(row => row.path), paths);
  assert.ok(native.every(row => row.options.notifyChallenge === false));
  assert.deepEqual(web, []);
});

test('account route policy admits only the explicit HTTP method and path pairs', () => {
  const { f } = fixture();
  const allowed = f.run('isNativeAccountRead');
  const pairs = [
    ['POST', '/bookmarks.json'], ['DELETE', '/bookmarks/7'], ['DELETE', '/bookmarks/7.json'],
    ['PUT', '/bookmarks/7'], ['PUT', '/bookmarks/7/toggle_pin'],
    ['PUT', '/discourse-reactions/posts/7/custom-reactions/%F0%9F%91%8D/toggle.json'],
    ['PUT', '/discourse-reactions/posts/7/custom-reactions/%2B1/toggle.json'],
    ['POST', '/discourse-boosts/posts/7/boosts'], ['DELETE', '/discourse-boosts/boosts/7'],
    ['PUT', '/polls/vote'], ['DELETE', '/polls/vote'],
    ['POST', '/solution/shared_issue'], ['POST', '/solution/accept'], ['POST', '/solution/unaccept'],
    ['GET', '/drafts.json'], ['POST', '/drafts.json'],
    ['GET', '/drafts/topic_42.json'], ['DELETE', '/drafts/topic_42.json'],
    ['GET', '/drafts/new_topic_123456789.json'], ['DELETE', '/drafts/new_topic_123456789.json'],
    ['GET', '/drafts/new_message.json'], ['DELETE', '/drafts/new_message.json'],
    ['GET', '/site/settings.json'], ['GET', '/tags/filter/search'],
    ['POST', '/posts'], ['PUT', '/posts/7'], ['DELETE', '/posts/7'],
    ['GET', '/t/7.json'], ['PUT', '/t/7.json']
  ];
  for (const [verb, path] of pairs) {
    assert.equal(allowed(path, verb), true, `${verb} ${path}`);
    assert.equal(allowed(`${path}?return_to=https://linux.do/t/7&filter=x%2Fy`, verb), true, `${verb} ${path} query`);
    for (const other of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
      if (pairs.some(([method, route]) => method === other && route === path)) continue;
      assert.equal(allowed(path, other), false, `${other} ${path}`);
    }
    for (const ambiguous of [verb.toLowerCase(), ` ${verb}`, `${verb} `, `${verb}\r\n`, `${verb},GET`, '']) {
      assert.equal(allowed(path, ambiguous), false, `${JSON.stringify(ambiguous)} ${path}`);
    }
  }
  for (const [verb, path] of [
    ['PUT', '/bookmarks/7.json'], ['POST', '/bookmarks'], ['PUT', '/bookmarks/7/toggle_pin.json'],
    ['DELETE', '/discourse-boosts/boosts/7.json'], ['POST', '/solution/accept.json'],
    ['POST', '/posts.json'], ['PUT', '/posts/7.json'], ['DELETE', '/posts/7.json'],
    ['PUT', '/t/slug/7.json'], ['PUT', '/t/7/3.json'], ['DELETE', '/t/7.json'],
    ['GET', '/drafts/.json'], ['GET', '/drafts/topic/42.json'], ['GET', '/tags/filter/search.json'],
    ['POST', '/notifications.json']
  ]) assert.equal(allowed(path, verb), false, `${verb} ${path}`);
  assert.equal(allowed('/u/alice/bookmarks.json', 'GET'), true);
  assert.equal(allowed('/discourse-reactions/posts/7/reactions-users-list.json', 'GET'), true);
  assert.equal(allowed('/t/7.json', 'POST'), false);
});

test('account route policy applies nativeRelativePath before matching reads or writes', () => {
  const { f } = fixture();
  const allowed = f.run('isNativeAccountRead');
  const paths = [
    'https://linux.do/bookmarks.json', '//linux.do/bookmarks.json', 'bookmarks.json', '/bookmarks.json#x',
    '/bookmarks.json\n', '/bookmarks.json?x=\u0000', '/bookmarks//8',
    '/bookmarks.json?x=%0a', '/bookmarks.json?x=%', '/bookmarks/0', '/bookmarks/-1', '/bookmarks/01',
    '/bookmarks/1/../2', '/bookmarks/%2e%2e/2', '/bookmarks/1%2f2', '/bookmarks/1%5c2',
    '/u/alice/bookmarks.json#x', '/u/../bookmarks.json', '/u/%2E%2e/bookmarks.json',
    '/u/%252f/bookmarks.json', '/u/alice%2fother/bookmarks.json', '/u/alice%5cother/bookmarks.json',
    '/t/../7.json', '/t/%2e%2e/7.json', '/t/%2f/7.json', '/t/7.json?x=%00',
    '/discourse-reactions/posts/7/custom-reactions/%2f/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/%252f/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/%5c/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/%23/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/%3f/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/%3b/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/%/toggle.json',
    '/discourse-reactions/posts/7/custom-reactions/../toggle.json',
    '/drafts/%252f.json', '/drafts/topic_42.json#x', '/drafts//topic_42.json',
    '/posts/0', '/posts/01', '/posts/-1', '/t/0.json', '/t/01.json', '/posts/7%2f8'
  ];
  for (const path of paths) {
    for (const verb of ['GET', 'POST', 'PUT', 'DELETE']) assert.equal(allowed(path, verb), false, `${verb} ${path}`);
  }
});

test('native challenge is not retried with browser credentials and a late account reply is rejected', async () => {
  const { bridge, client, web, nextSession } = fixture();
  let resolve;
  client.getJson = async () => new Promise(done => { resolve = done; });
  bridge.setNativeAccountReads(client);
  const denied = bridge.getJson('/t/42.json');
  resolve({ success: false, statusCode: 403, challengeState: 'required', error: { requiresChallenge: true } });
  assert.equal((await denied).error.requiresChallenge, true);
  const late = bridge.getJson('/t/42.json');
  nextSession();
  resolve(ok);
  assert.equal((await late).error.failureKind, 'local_abort');
  assert.deepEqual(web, []);
});

test('a route in flight cannot fall into the guest or the replacement account', async () => {
  const { bridge, client, web, native } = fixture();
  let resolve;
  client.getJson = async () => new Promise(done => { resolve = done; });
  bridge.setNativeAccountReads(client);
  const late = bridge.getJson('/u/alice.json');
  bridge.setPublicClient({ dispose() {}, getJson: async path => { native.push(path); return ok; } });
  resolve(ok);
  assert.equal((await late).error.failureKind, 'local_abort');
  assert.equal((await bridge.getJson('/t/99.json')).success, true);
  assert.deepEqual(native, ['/t/99.json']);
  assert.deepEqual(web, []);
});

test('visible login binds account reads only after native identity verification, without a browser fallback', async t => {
  const f = await startupFixture(null);
  t.after(() => f.page.aboutToDisappear());
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  const images = f.bridge.publicImages();
  let finishVerification, sawVerification;
  const pending = new Promise(resolve => { finishVerification = resolve; });
  const requested = new Promise(resolve => { sawVerification = resolve; });
  f.config.nativeReply = request => {
    if (request.url.endsWith('/session/current.json')) {
      sawVerification(request);
      return pending;
    }
    return json({ source: 'native' });
  };
  f.page.openLoginPage();
  assert.equal(f.page.isSheetVisible, true);
  assert.equal(f.effects.webInit, 0, 'Root does not prewarm the visible login page');
  assert.equal(f.effects.cookieReads, 0);
  assert.deepEqual(f.wire, []);
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  const request = await requested;
  assert.equal(request.verb, 'GET');
  assert.equal(request.url, 'https://linux.do/session/current.json');
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.page.nativeGuest, true);
  assert.equal((await f.bridge.getJson('/notifications.json')).error?.failureKind, 'local_abort');
  assert.equal(f.wire.length, 1, 'the unverified account cannot dispatch private reads');

  finishVerification(json({ current_user: alice }));
  await f.page.nativeSessionTask;
  const grant = f.context.NativeAccountContext.get();
  assert.equal(grant?.accountId, String(alice.id));
  assert.equal(grant?.username, alice.username);
  assert.equal(grant?.owns(), true);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.page.currentUser.id, alice.id);
  assert.equal(f.page.nativeGuest, false);
  assert.equal(f.page.isSheetVisible, false);
  assert.equal(images.closed, true);
  assert.equal(f.bridge.publicImages(), undefined);
  const result = await f.bridge.getJson('/notifications.json');
  assert.equal(result.success, true);
  assert.equal(JSON.parse(result.data).source, 'native');
  assert.deepEqual(f.wire.map(row => [row.verb, row.url]), [
    ['GET', 'https://linux.do/session/current.json'], ['GET', 'https://linux.do/notifications.json']
  ]);
  for (const path of ['/u/alice/preferences.json', '/bookmarks.json', 'https://linux.do/notifications.json']) {
    assert.equal((await f.bridge.getJson(path)).error?.failureKind, 'local_abort', path);
  }
  assert.equal(f.wire.length, 2, 'unknown routes never fall back to a browser or another native request');
  assert.equal(f.effects.cookieReads, 1, 'only the explicit visible-login continuation imports cookies');
  assert.equal(f.effects.cookieProbes, 0);
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, []);
});

for (const lifecycle of ['aboutToDisappear', 'applyLoggedOut', 'applyConfirmedAnonymous', 'handleSessionChanged', 'handleSiteChanged']) {
  test(`Root ${lifecycle} revokes verified account authority and private reads`, async t => {
    const f = await startupFixture();
    t.after(() => f.page.aboutToDisappear());
    f.page.prepareTransport();
    await f.page.nativeSessionTask;
    const grant = f.context.NativeAccountContext.get();
    assert.equal(grant?.owns(), true);
    assert.equal((await f.bridge.getJson('/notifications.json')).success, true);
    const dispatched = f.wire.length;

    // A replacement session must not mask retention of the previous grant by
    // immediately becoming ready. Change only the RCP response boundary.
    f.config.nativeReply = () => json({}, 503);
    if (lifecycle === 'applyConfirmedAnonymous') {
      await f.page.applyConfirmedAnonymous(f.page.sessionCheckSequence, false);
    } else if (lifecycle === 'handleSessionChanged') {
      f.context.SessionEventBus.notifySessionChanged();
      assert.equal(grant.owns(), false, 'revocation is synchronous, before replacement verification');
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      assert.equal((await f.bridge.getJson('/notifications.json')).error?.failureKind, 'local_abort');
      await f.page.nativeSessionTask;
    } else if (lifecycle === 'handleSiteChanged') {
      f.site.epoch++;
      f.site.isLinuxDo = false;
      f.page.handleSiteChanged();
    } else {
      f.page[lifecycle]();
    }
    await settle();
    assert.equal(grant.owns(), false);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    const denied = await f.bridge.getJson('/notifications.json');
    assert.equal(denied.success, false);
    // Disappearance removes all transports; the other transitions retain a
    // guest (or invalidate the site). Neither condition may dispatch privately.
    assert.equal(denied.error?.failureKind, lifecycle === 'aboutToDisappear' ? 'host_not_ready' : 'local_abort');
    const replacement = f.wire.slice(dispatched);
    assert.deepEqual(replacement.map(row => [row.verb, row.url]), lifecycle === 'handleSessionChanged'
      ? [['GET', 'https://linux.do/session/current.json']] : []);
    assert.equal(f.effects.cookieReads, 0);
    assert.equal(f.effects.cookieProbes, 0);
    assert.equal(f.effects.webInit, 0);
    assert.deepEqual(f.web, []);
  });
}
