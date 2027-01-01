import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, effects, settle } from './helpers/native-visible-web-gates.mjs';

// Catch a login view that mounts/sends before consent/DoH, silently harvests cookies,
// lets unsafe navigation escape, or retains its Web instance after hiding.
function scenario({ active = true, target,
  cookieHeader = 'linux_do_credit_session_id=visible-credit; unrelated=not-imported-here',
  onVerify = async () => {} } = {}) {
  // Full production component, NativeAccountContext, DoH, CookieProbe and WSM:
  // in particular, no synthetic successful shared-session/privacy lease.
  const s = fixture(target === 'connect' ? 'connect' : 'credit', { active,
    onVerify: header => { s.events.push(['verify', header]); return onVerify(header); } });
  if (target !== undefined) s.page.target = target;
  // Only the ArkWeb cookie-read I/O boundary varies per scenario. Keep the real
  // main-site jar and deletion/persistence behavior supplied by the fixture.
  const sdk = s.f.context.webview.WebCookieManager;
  const read = sdk.fetchCookieSync.bind(sdk);
  const origin = target === 'connect' ? 'https://connect.linux.do/' : 'https://credit.linux.do/';
  sdk.fetchCookieSync = (address, incognito) => {
    if (address !== origin) return read(address, incognito);
    s.events.push(['read', address, incognito]);
    if (s.errors.cookieRead) throw Error('native cookie read failed');
    return cookieHeader;
  };
  return { ...s, view: s.page, cookieHeader };
}

// Break: Connect reuses Credit's landing/cookie origin or harvests on page end.
test('Connect target uses the exact fixed landing and cookie URL only on manual verification, without UA impersonation', async () => {
  const s = scenario({ target: 'connect', cookieHeader: 'connect-session=visible-connect' });
  s.view.aboutToAppear(); const web = s.render(); assert.ok(web);
  assert.equal(web.args[0].src, 'https://connect.linux.do/');
  assert.match(visibleText(s), /当前网页：connect\.linux\.do/);
  assert.match(visibleText(s), /Connect.*等级|等级.*Connect/);
  assert.doesNotMatch(visibleText(s), /Credit|积分会话/);
  const dns = s.events.findIndex(e => e[0] === 'dns');
  const cookies = s.events.findIndex(e => e[0] === 'third-party' && e[1] === false);
  assert.ok(dns >= 0 && cookies > dns, 'engine/DoH and privacy precede Web mount');
  assert.equal(web.props.fileAccess, false); assert.equal(web.props.javaScriptProxy, undefined);
  assert.equal(web.props.mixedMode, 1);
  web.props.onControllerAttached?.(); // Dispatch only a real registered SDK callback, never a compatibility noop.
  assert.equal(s.events.filter(e => e[0] === 'user-agent').length, 0);
  web.props.onPageEnd({ url: 'https://connect.linux.do/' });
  assert.equal(s.events.filter(e => e[0] === 'read').length, 0);
  await s.button('我已完成登录，验证账号').props.onClick();
  assert.deepEqual(s.events.filter(e => ['read', 'verify'].includes(e[0])), [
    ['read', 'https://connect.linux.do/', false], ['verify', 'connect-session=visible-connect']
  ]);
  web.props.onPageBegin({ url: 'https://linux.do/login' });
  assert.match(visibleText(s), /当前网页：linux\.do/);
  assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://u:p@evil.test/' }), true);
  s.view.aboutToDisappear();
  assert.equal(s.events.filter(e => e[0] === 'stop').length, 1);
  assert.equal(s.events.filter(e => e[0] === 'third-party' && e[1] === true).length, 1);
});

for (const [failure, sdkFailure] of [['engine', 'engine'], ['dns', 'dns'], ['cookies', 'restrict']]) test(`Connect login never mounts or reads credentials after ${failure}`, () => {
  const s = scenario({ target: 'connect' }); s.errors[sdkFailure] = true; s.view.aboutToAppear();
  assert.equal(s.render(), undefined); s.view.verify();
  assert.equal(s.events.some(e => e[0] === 'read'), false);
  s.errors[sdkFailure] = false; s.button('重试连接').props.onClick();
  assert.equal(s.render().args[0].src, 'https://connect.linux.do/');
  s.view.aboutToDisappear();
});

for (const [from, to] of [['credit', 'connect'], ['connect', 'credit']]) {
  // Break: a reused mounted target can send another origin's cookies to a saved callback.
  test(`changing a mounted ${from} login to ${to} fails closed, including held verification and saved navigation`, async () => {
    const gate = deferred(), s = scenario({ target: from, onVerify: () => gate.promise });
    s.view.aboutToAppear(); const web = s.render();
    const click = s.button('我已完成登录，验证账号').props.onClick;
    const pending = click(); await click();
    assert.equal(s.events.filter(e => e[0] === 'verify').length, 1);
    s.view.target = to; s.view.onTargetChanged();
    assert.equal(s.render(), undefined, 'mid-mount target change must release instead of retarget Web');
    assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://connect.linux.do/' }), true);
    const before = { host: s.view.addressHost, progress: s.view.progress, error: s.view.errorMessage };
    await click(); gate.reject(Error('secret-cross-target')); await pending;
    assert.deepEqual({ host: s.view.addressHost, progress: s.view.progress, error: s.view.errorMessage }, before);
    s.view.target = from; s.view.onTargetChanged(); s.view.prepareWeb();
    assert.equal(s.render(), undefined, 'switching back cannot revive this mounted instance');
    assert.equal(s.events.filter(e => e[0] === 'verify').length, 1);
    assert.equal(s.events.filter(e => e[0] === 'read').length, 1);
    assert.equal(s.events.filter(e => e[0] === 'stop').length, 1);
    assert.equal(s.events.filter(e => e[0] === 'third-party' && e[1] === true).length, 1);
  });
}

test('Connect manual verification remains single-flight and hides private rejection details before explicit retry', async () => {
  const gate = deferred(), s = scenario({ target: 'connect', cookieHeader: 'connect-session=secret-connect',
    onVerify: () => gate.promise });
  s.view.aboutToAppear(); const click = s.button('我已完成登录，验证账号').props.onClick;
  const pending = click(); await click();
  assert.equal(s.button('正在核对当前账号…').props.enabled, false);
  gate.reject(Error('secret-session-error')); await pending;
  assert.equal(s.button('我已完成登录，验证账号').props.enabled, true);
  assert.doesNotMatch(visibleText(s), /secret-connect|secret-session-error/);
  assert.deepEqual(s.events.filter(e => e[0] === 'read'), [['read', 'https://connect.linux.do/', false]]);
  s.button('取消登录').props.onClick(); await click();
  assert.equal(s.render(), undefined); assert.equal(s.events.filter(e => e[0] === 'verify').length, 1);
});

function endLogin(s, ending) {
  if (ending === 'cancel') s.button('取消登录').props.onClick();
  else if (ending === 'inactive') { s.view.active = false; s.view.onActiveChanged(); }
  else s.view.aboutToDisappear();
}

for (const target of ['connect', 'credit']) {
  test(`${target} native verification DNS failure offers one settings action, no reload or automatic verification`, () => {
    const s = scenario({ target }); s.view.aboutToAppear(); const web = s.render();
    s.view.verificationMessage = '域名解析失败，请检查 DoH 设置后重试';
    const count = () => { s.render(); return s.f.nodes.filter(n => n.name === 'Button' && n.args[0] === 'DoH 设置').length; };
    assert.equal(count(), 0, 'message text alone must not select recovery');
    s.view.verificationDnsError = true;
    assert.equal(count(), 1);
    const click = s.button('DoH 设置').props.onClick;
    click(); s.view.verifying = true; click(); s.view.verifying = false;
    s.view.verificationDnsError = false; click();
    assert.equal(count(), 0);
    s.view.verificationDnsError = true;
    web.props.onErrorReceive({ request: { isMainFrame: () => true }, error: { getErrorCode: () => -105 } });
    assert.equal(count(), 1, 'web and native errors must not duplicate settings');
    const webTap = s.button('DoH 设置').props.onClick;
    s.view.aboutToDisappear(); webTap(); click();
    assert.deepEqual(s.events.filter(e => ['settings', 'read', 'verify', 'refresh'].includes(e[0])), [['settings']]);
  });
}

function visibleText(s) {
  s.render();
  return s.f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]).join('\n');
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('inactive login cannot mount Web, prepare DoH or read cookies', () => {
  const s = scenario({ active: false }); s.view.aboutToAppear();
  assert.equal(s.render(), undefined);
  s.view.verify();
  assert.deepEqual(s.events, []);
});

for (const [failure, sdkFailure] of [['engine', 'engine'], ['dns', 'dns'], ['cookies', 'restrict']]) test(`visible login fails closed on ${failure} and allows explicit retry`, () => {
  const s = scenario(); s.errors[sdkFailure] = true; s.view.aboutToAppear();
  assert.equal(s.render(), undefined);
  assert.equal(s.events.some(event => event[0] === 'read'), false);
  const settings = s.button('DoH 设置'); assert.ok(settings); settings.props.onClick();
  assert.deepEqual(s.events.at(-1), ['settings']);
  s.errors[sdkFailure] = false; s.button('重试连接').props.onClick();
  const web = s.render(); assert.ok(web);
  assert.equal(web.args[0].src, 'https://credit.linux.do/home');
  const dns = s.events.findIndex(event => event[0] === 'dns');
  const cookies = s.events.findLastIndex(event => event[0] === 'third-party' && event[1] === false);
  assert.ok(dns >= 0 && cookies > dns);
});

test('login has no privileged bridge; unsafe schemes are blocked and new windows stay inside', () => {
  const s = scenario(); s.view.aboutToAppear(); const web = s.render();
  assert.equal(web.args[0].incognitoMode, false);
  assert.equal(web.props.fileAccess, false); assert.equal(web.props.mixedMode, 1);
  assert.equal(web.props.javaScriptProxy, undefined);
  web.props.onControllerAttached?.();
  assert.equal(effects(s, 'user-agent').length, 0, 'Credit uses the engine UA, like Connect');
  for (const address of ['javascript:void(0)', 'file:///x', 'intent://x', 'https://u:p@evil.test/']) {
    assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => address }), true, address);
  }
  assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://connect.linux.do/oauth' }), false);
  web.props.onPageBegin({ url: 'https://connect.linux.do/oauth' });
  assert.equal(s.view.addressHost, 'connect.linux.do');
  const handler = { setWebController: value => s.events.push(['window', value]) };
  web.props.onWindowNew({ targetUrl: 'https://linux.do/login', handler });
  assert.deepEqual(s.events.slice(-2), [['window', null], ['load', 'https://linux.do/login']]);
  web.props.onWindowNew({ targetUrl: 'arkdo://anything', handler });
  assert.deepEqual(s.events.at(-1), ['window', null]);
});

test('page completion never imports credentials; only manual verification reads the exact Credit origin', () => {
  const s = scenario(); s.view.aboutToAppear(); const web = s.render();
  web.props.onPageEnd({ url: 'https://credit.linux.do/home' });
  assert.equal(s.events.some(event => event[0] === 'read'), false);
  s.button('我已完成登录，验证账号').props.onClick();
  assert.deepEqual(s.events.slice(-2), [['read', 'https://credit.linux.do/', false], ['verify', s.cookieHeader]]);
  s.view.verifying = true; s.view.verify();
  assert.equal(s.events.filter(event => event[0] === 'verify').length, 1);
});

test('cancel immediately destroys the visible instance and fences saved callbacks and repeated cleanup', () => {
  const s = scenario(); s.view.aboutToAppear(); const web = s.render();
  const saved = s.button('我已完成登录，验证账号').props.onClick;
  s.button('取消登录').props.onClick();
  assert.equal(s.render(), undefined); saved();
  web.props.onPageEnd({ url: 'https://credit.linux.do/home' });
  s.view.aboutToDisappear(); s.view.aboutToDisappear();
  assert.equal(s.events.filter(event => event[0] === 'stop').length, 1);
  assert.equal(s.events.filter(event => event[0] === 'third-party' && event[1] === true).length, 1);
  assert.equal(s.events.some(event => event[0] === 'read'), false);
  assert.equal(s.events.filter(event => event[0] === 'cancel').length, 1);
});

test('hiding or backgrounding tears down login instead of retaining a transparent Web', () => {
  const s = scenario(); s.view.aboutToAppear(); s.render();
  s.view.active = false; s.view.onActiveChanged();
  assert.equal(s.render(), undefined); s.view.verify();
  assert.equal(s.events.some(event => event[0] === 'read'), false);
  assert.equal(effects(s, 'stop').length, 1);
});

for (const ending of ['cancel', 'inactive', 'disappear']) {
  test(`saved navigation policies reject HTTP(S) after ${ending}`, () => {
    const s = scenario(); s.view.aboutToAppear(); const web = s.render();
    endLogin(s, ending);
    const before = [...s.events];
    assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://credit.linux.do/home' }), true);
    for (const main of [true, false]) {
      assert.equal(web.props.onLoadIntercept({ data: {
        isMainFrame: () => main, getRequestUrl: () => 'https://connect.linux.do/'
      } }), true);
    }
    assert.deepEqual(s.events, before);
    assert.equal(s.render(), undefined);
  });

  test(`stale attachment and popup callbacks cannot use the controller after ${ending}`, () => {
    const s = scenario(); s.view.aboutToAppear(); const web = s.render();
    endLogin(s, ending);
    const count = s.events.length;
    web.props.onControllerAttached?.();
    web.props.onWindowNew({ targetUrl: 'https://credit.linux.do/home',
      handler: { setWebController: value => s.events.push(['window', value]) } });
    assert.deepEqual(s.events.slice(count), [], 'a retired popup cannot even touch the SDK handler');
    assert.equal(s.render(), undefined);
  });

  test(`stale page callbacks cannot adopt UI state after ${ending}`, () => {
    const s = scenario(); s.view.aboutToAppear(); const web = s.render();
    const savedVerify = s.button('我已完成登录，验证账号').props.onClick;
    endLogin(s, ending);
    const before = { host: s.view.addressHost, progress: s.view.progress, error: s.view.errorMessage };
    const count = s.events.length;
    web.props.onProgressChange({ newProgress: 55 });
    web.props.onPageBegin({ url: 'https://connect.linux.do/' });
    web.props.onPageEnd({ url: 'https://connect.linux.do/' });
    web.props.onErrorReceive({ request: { isMainFrame: () => true }, error: { getErrorCode: () => -105 } });
    savedVerify();
    assert.deepEqual({ host: s.view.addressHost, progress: s.view.progress, error: s.view.errorMessage }, before);
    assert.deepEqual(s.events.slice(count), []);
    assert.equal(s.render(), undefined);
  });
}

test('unreadable cookies stay local and allow another explicit verification without a busy pulse', async () => {
  const s = scenario(); s.errors.cookieRead = true; s.view.aboutToAppear();
  await s.button('我已完成登录，验证账号').props.onClick();
  assert.deepEqual(s.events.filter(event => ['read', 'verify'].includes(event[0])),
    [['read', 'https://credit.linux.do/', false]]);
  assert.match(visibleText(s), /(?:会话|Cookie).*?(?:重试|再次)/);
  assert.equal(s.button('我已完成登录，验证账号').props.enabled, true);
  assert.equal(s.view.verifying, false);
  s.errors.cookieRead = false;
  await s.button('我已完成登录，验证账号').props.onClick();
  assert.deepEqual(s.events.filter(event => ['read', 'verify'].includes(event[0])), [
    ['read', 'https://credit.linux.do/', false], ['read', 'https://credit.linux.do/', false],
    ['verify', s.cookieHeader]
  ]);
});

for (const cookieHeader of ['', ' \t\r\n ']) {
  test(`empty cookie header ${JSON.stringify(cookieHeader)} never reaches the parent`, async () => {
    const s = scenario({ cookieHeader }); s.view.aboutToAppear();
    await s.button('我已完成登录，验证账号').props.onClick();
    assert.equal(s.events.filter(event => event[0] === 'verify').length, 0);
    assert.match(visibleText(s), /(?:会话|Cookie).*?(?:重试|再次)/);
    assert.equal(s.button('我已完成登录，验证账号').props.enabled, true);
    await s.button('我已完成登录，验证账号').props.onClick();
    assert.equal(s.events.filter(event => event[0] === 'read').length, 2);
    assert.equal(s.events.filter(event => event[0] === 'verify').length, 0);
  });
}

test('completed parent validation failure permits an explicit retry with verifying always false', async () => {
  const s = scenario({ onVerify: () => {
    s.view.verificationMessage = '当前账号未匹配，请确认后再次验证。';
    return Promise.resolve();
  } });
  s.view.aboutToAppear();
  await s.button('我已完成登录，验证账号').props.onClick();
  assert.match(visibleText(s), /当前账号未匹配/);
  assert.equal(s.view.verifying, false);
  assert.equal(s.button('我已完成登录，验证账号').props.enabled, true);
  await s.button('我已完成登录，验证账号').props.onClick();
  assert.deepEqual(s.events.filter(event => ['read', 'verify'].includes(event[0])), [
    ['read', 'https://credit.linux.do/', false], ['verify', s.cookieHeader],
    ['read', 'https://credit.linux.do/', false], ['verify', s.cookieHeader]
  ]);
});

test('synchronous parent throw becomes a safe local error and permits explicit retry', async () => {
  let fail = true;
  const s = scenario({ onVerify: () => {
    if (fail) throw Error('private-upstream-detail');
    return Promise.resolve();
  } });
  s.view.aboutToAppear();
  await assert.doesNotReject(async () => { await s.button('我已完成登录，验证账号').props.onClick(); });
  assert.match(visibleText(s), /(?:验证|核对).*?(?:重试|再次)/);
  assert.doesNotMatch(visibleText(s), /private-upstream-detail|visible-credit/);
  assert.equal(s.button('我已完成登录，验证账号').props.enabled, true);
  fail = false;
  await s.button('我已完成登录，验证账号').props.onClick();
  assert.equal(s.events.filter(event => event[0] === 'read').length, 2);
  assert.equal(s.events.filter(event => event[0] === 'verify').length, 2);
});

for (const outcome of ['resolve', 'reject']) {
  test(`pending verification is visibly busy, suppresses duplicates and retries after ${outcome}`, async () => {
    const gate = deferred(); let attempts = 0;
    const s = scenario({ onVerify: () => ++attempts === 1 ? gate.promise : Promise.resolve() });
    s.view.aboutToAppear();
    const click = s.button('我已完成登录，验证账号').props.onClick;
    const pending = click();
    assert.equal(s.button('正在核对当前账号…')?.props.enabled, false);
    assert.equal(typeof pending?.then, 'function', 'verification click must expose attempt completion');
    await click();
    assert.equal(s.events.filter(event => event[0] === 'read').length, 1);
    assert.equal(s.events.filter(event => event[0] === 'verify').length, 1);
    assert.equal(s.view.verifying, false);
    if (outcome === 'reject') gate.reject(Error('private-upstream-detail'));
    else gate.resolve();
    await assert.doesNotReject(async () => { await pending; });
    if (outcome === 'reject') {
      assert.match(visibleText(s), /(?:验证|核对).*?(?:重试|再次)/);
      assert.doesNotMatch(visibleText(s), /private-upstream-detail|visible-credit/);
    }
    assert.equal(s.button('我已完成登录，验证账号').props.enabled, true);
    await s.button('我已完成登录，验证账号').props.onClick();
    assert.equal(s.events.filter(event => event[0] === 'read').length, 2);
    assert.equal(s.events.filter(event => event[0] === 'verify').length, 2);
  });

  for (const ending of ['cancel', 'inactive', 'disappear']) {
    test(`verification ${outcome} after ${ending} cannot adopt state or revive Web`, async () => {
      const gate = deferred(), s = scenario({ onVerify: () => gate.promise });
      s.view.aboutToAppear(); const web = s.render();
      const click = s.button('我已完成登录，验证账号').props.onClick;
      const pending = click();
      assert.equal(typeof pending?.then, 'function', 'verification click must expose attempt completion');
      endLogin(s, ending);
      const before = { host: s.view.addressHost, progress: s.view.progress, error: s.view.errorMessage };
      const beforeEvents = [...s.events];
      assert.equal(s.render(), undefined);
      const buttonLabels = s.f.nodes.filter(node => node.name === 'Button').map(node => node.args[0]);
      await click();
      if (outcome === 'reject') gate.reject(Error('late-private-detail'));
      else gate.resolve();
      await assert.doesNotReject(async () => { await pending; });
      await click(); s.view.aboutToDisappear(); s.view.aboutToDisappear();
      assert.deepEqual({ host: s.view.addressHost, progress: s.view.progress, error: s.view.errorMessage }, before);
      assert.deepEqual(s.events, beforeEvents);
      assert.equal(s.render(), undefined);
      assert.deepEqual(s.f.nodes.filter(node => node.name === 'Button').map(node => node.args[0]), buttonLabels);
      assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://credit.linux.do/' }), true);
      assert.equal(s.events.filter(event => event[0] === 'stop').length, 1);
      assert.equal(s.events.filter(event => event[0] === 'third-party' && event[1] === true).length, 1);
      assert.equal(s.events.filter(event => event[0] === 'read').length, 1);
      assert.equal(s.events.filter(event => event[0] === 'verify').length, 1);
    });
  }
}

const expiredCookie = '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
// Independent fixed commands, not expectations computed by WSM or WebAddress.
const mainSiteDeletions = [
  ['delete', 'https://linux.do/', '_t' + expiredCookie, false, true],
  ['delete', 'https://linux.do/', '_forum_session' + expiredCookie, false, true]
];

for (const target of ['credit', 'connect']) {
  // Break: cached flags bypass real authority, scrub probes HttpOnly values,
  // either deletion/origin/order is wrong, or subsequent prepare erases a login.
  test(`${target}: no native grant scrubs both fixed main-site cookies after DoH and before visible mount only`, () => {
    const s = scenario({ target });
    s.f.context.LoginGate.setLoggedIn(true); s.storage.set('currentUser', { id: 104, username: 'cached-alice' });
    s.store.set('native_web_session_initialized', true); s.errors.cookieRead = true;
    assert.deepEqual(s.events, [], 'constructing an entry or setting cached/native state does not initialize Web');
    s.view.aboutToAppear(); const web = s.render(); assert.ok(web);
    assert.equal(web.args[0].incognitoMode, false);
    assert.deepEqual(effects(s, 'delete'), mainSiteDeletions); assert.deepEqual(effects(s, 'read'), []);
    const dns = s.events.findIndex(event => event[0] === 'dns');
    const restrict = s.events.findIndex(event => event[0] === 'third-party');
    const firstDelete = s.events.findIndex(event => event[0] === 'delete');
    const lastDelete = s.events.findLastIndex(event => event[0] === 'delete');
    assert.ok(dns >= 0 && restrict > dns && firstDelete > restrict &&
      s.events.findIndex(event => event[0] === 'mount') > lastDelete);
    assert.equal(s.jar.get('cf_clearance'), 'existing-clearance'); assert.equal(s.jar.get('preference'), 'keep');
    s.publish(105, 'bob'); s.jar.set('_t', 'new-native-grant-token'); s.jar.set('_forum_session', 'new-native-session');
    s.view.prepareWeb(); assert.ok(s.render()); s.view.aboutToDisappear(); s.view.aboutToDisappear();
    assert.deepEqual(effects(s, 'delete'), mainSiteDeletions, 'repeat preparation/teardown must not scrub a new login');
    assert.equal(s.jar.get('_t'), 'new-native-grant-token'); assert.equal(s.jar.get('_forum_session'), 'new-native-session');
    assert.equal(effects(s, 'clear').length, 0); assert.equal(effects(s, 'stop').length, 1);
    assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true]);
    assert.doesNotMatch(visibleText(s) + s.logs.join('\n'), /old-http-only|new-native-grant-token|new-native-session/);
  });

  // Break: get() expires an old owner and its synchronous listener publishes a
  // new grant, but an obsolete no-grant observation still scrubs that new login.
  test(`${target}: authority replacement during expiration preserves the new native grant and shared login`, () => {
    const s = scenario({ target }); let owns = true; s.publish(104, 'alice', () => owns); owns = false;
    let replaced = false;
    const unsubscribe = s.f.context.NativeAccountContext.subscribe(() => {
      if (replaced) return;
      replaced = true; s.publish(105, 'bob');
      s.jar.set('_t', 'replacement-token'); s.jar.set('_forum_session', 'replacement-session');
    });
    assert.deepEqual(s.events, [], 'real grant publication is native-only');
    s.view.aboutToAppear(); assert.ok(s.render());
    assert.equal(replaced, true); assert.equal(s.f.context.NativeAccountContext.get().accountId, '105');
    assert.deepEqual(effects(s, 'delete'), []); assert.deepEqual(effects(s, 'read'), []);
    s.view.aboutToDisappear(); unsubscribe();
    assert.equal(s.jar.get('_t'), 'replacement-token'); assert.equal(s.jar.get('_forum_session'), 'replacement-session');
    assert.deepEqual(effects(s, 'delete'), []);
  });

  // Break: a retired builder closes over mutable readiness rather than its
  // immutable mount, borrowing a later retry's navigation/UI authority.
  test(`${target}: retired Web callbacks stay fenced across retry while current callbacks still work`, async () => {
    const s = scenario({ target }); s.view.aboutToAppear(); const old = s.render(); assert.ok(old);
    s.errors.dns = true; s.view.prepareWeb(); assert.equal(s.render(), undefined);
    s.errors.dns = false; s.button('重试连接').props.onClick(); const current = s.render(); assert.ok(current);
    const before = [...s.events], state = [s.view.addressHost, s.view.progress, s.view.errorMessage];
    old.props.onControllerAttached?.();
    old.props.onWindowNew({ targetUrl: 'https://linux.do/retired',
      handler: { setWebController: value => s.events.push(['retired-window', value]) } });
    old.props.onPageBegin({ url: 'https://retired.example.test/' }); old.props.onPageEnd();
    old.props.onProgressChange({ newProgress: 99 });
    old.props.onErrorReceive({ request: { isMainFrame: () => true }, error: { getErrorCode: () => -105 } });
    assert.equal(old.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://linux.do/' }), true);
    assert.equal(old.props.onLoadIntercept({ data: { isMainFrame: () => false,
      getRequestUrl: () => 'https://linux.do/' } }), true);
    await settle(); assert.deepEqual(s.events, before);
    assert.deepEqual([s.view.addressHost, s.view.progress, s.view.errorMessage], state);
    current.props.onProgressChange({ newProgress: 42 });
    current.props.onWindowNew({ targetUrl: 'https://linux.do/current',
      handler: { setWebController: value => s.events.push(['current-window', value]) } });
    assert.equal(s.view.progress, 42); assert.deepEqual(effects(s, 'load'), [['load', 'https://linux.do/current']]);
    assert.equal(effects(s, 'verify').length, 0); s.view.aboutToDisappear();
    const disposed = [...s.events]; s.view.prepareWeb(); assert.equal(s.render(), undefined);
    assert.deepEqual(s.events, disposed);
  });
}
