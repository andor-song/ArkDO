// Optional diagnostics must never replace the real page's recovery policy.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts } from './helpers/arkui-vm.mjs';
import { fixture, effects, requestError, settle } from './helpers/native-visible-web-gates.mjs';

const text = s => { s.render(); return s.f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]).join('\n'); };
const unreadableFrame = (address, code = -118) => ({ request: {
  getRequestUrl: () => address,
  isMainFrame() { throw Error('private-native-frame-detail'); }
}, error: { getErrorCode: () => code } });
const loginUrl = 'https://linux.do/login';
const widgetUrl = 'https://challenges.cloudflare.com/turnstile/widget?private=token';
function loginFailure(code, address = loginUrl, main = true, method = 'GET') {
  const event = requestError(address, code, main);
  event.request.getRequestMethod = () => method;
  return event;
}
const loginHttp = (address, status) => ({ request: { getRequestUrl: () => address,
  isMainFrame: () => address === loginUrl }, response: { getResponseCode: () => status } });
const tick = s => { for (const callback of [...s.intervals.values()]) callback(); };

test('LoginPage leaves verification to the visible page even when an old or renewed clearance is readable', async () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  web.props.onHttpErrorReceive(loginHttp(loginUrl, 403)); tick(s);
  web.props.onResourceLoad({ url: widgetUrl });
  for (const status of [401, 403, 429]) web.props.onHttpErrorReceive(loginHttp(widgetUrl, status));
  s.jar.set('cf_clearance', 'renewed-clearance'); tick(s); await settle();
  assert.deepEqual(effects(s, 'load'), []); assert.deepEqual(effects(s, 'refresh'), []);
  assert.deepEqual(effects(s, 'login-success'), []); assert.equal(s.intervals.size, 1);
  assert.ok(s.render()); assert.deepEqual(effects(s, 'dns').map(event => event[1]), [2]);
  s.page.aboutToDisappear(); assert.equal(s.intervals.size, 0);
});

test('LoginPage keeps the visible challenge on image failure and offers a single manual restart', async () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  web.props.onResourceLoad({ url: widgetUrl });
  web.props.onErrorReceive(loginFailure(-118, widgetUrl, false));
  web.props.onErrorReceive(loginFailure(-101));
  assert.deepEqual(effects(s, 'load'), []); assert.ok(s.render());
  assert.equal(effects(s, 'stop').length, 0); assert.match(text(s), /重置/);
  const manual = s.button('重新打开').props.onClick;
  manual(); manual(); assert.deepEqual(effects(s, 'load'), [['load', loginUrl]]);
  assert.equal(s.button('重新打开'), undefined);
  web.props.onHttpErrorReceive(loginHttp('https://other.test/?next=challenges.cloudflare.com', 503));
  assert.equal(s.button('重新打开'), undefined);
  web.props.onHttpErrorReceive(loginHttp(widgetUrl, 503)); assert.ok(s.button('重新打开'));
  manual(); assert.deepEqual(effects(s, 'load'), [['load', loginUrl]], 'previous alert is no longer actionable');
  s.button('重新打开').props.onClick(); assert.equal(effects(s, 'load').length, 2);
  s.page.aboutToDisappear(); await settle(); assert.doesNotMatch(s.logs.join('\n'), /private=token|existing-clearance/);
});

test('LoginPage does not interrupt another document when a queued restart outlives navigation', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  web.props.onErrorReceive(loginFailure(-118, widgetUrl, false));
  const old = s.button('重新打开').props.onClick;
  web.props.onPageBegin({ url: loginUrl }); assert.equal(s.button('重新打开'), undefined);
  web.props.onErrorReceive(loginFailure(-118, widgetUrl, false));
  old(); assert.deepEqual(effects(s, 'load'), []);
  web.props.onPageBegin({ url: loginUrl }); assert.equal(s.button('重新打开'), undefined);
  s.page.aboutToDisappear();
});

// ArkUI may retain the Button when navigation and failure land in the same
// frame. The fixture normally rebuilds the entire page on every button lookup.
function loginButtonFrames(s, label) {
  const state = [...readEts('views/pages/LoginPage').matchAll(/@State\s+(?:private\s+)?(\w+)\s*:/g)].map(m => m[1]);
  let previous, click;
  return () => {
    const next = state.map(key => s.page[key]);
    if (!previous || next.some((value, i) => value !== previous[i])) {
      click = s.button(label).props.onClick;
      previous = next;
    }
    return click;
  };
}

test('LoginPage rebinds a retained restart button when ArkWeb reports the same failure again', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  const restart = loginButtonFrames(s, '重新打开');
  const fail = () => {
    web.props.onPageBegin({ url: loginUrl + '/next' });
    web.props.onErrorReceive(loginFailure(-324, loginUrl + '/next'));
  };
  fail(); const stale = restart();
  fail(); const current = restart();
  stale(); assert.deepEqual(effects(s, 'load'), []);
  current(); current(); assert.deepEqual(effects(s, 'load'), [['load', loginUrl]]);
  s.page.aboutToDisappear();
});

test('LoginPage retries after two identical setup failures without reviving the first callback', () => {
  const s = fixture('login'); s.errors.engine = true; s.page.aboutToAppear();
  const retry = loginButtonFrames(s, '重试');
  const stale = retry(); stale(); const current = retry();
  s.errors.engine = false; stale(); assert.equal(s.page.webReady, false);
  current(); assert.ok(s.render()); assert.equal(s.intervals.size, 1);
  s.page.aboutToDisappear();
});

test('LoginPage discards the broken back entry only when a manual restart commits the login document', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  let clears = 0;
  web.args[0].controller.clearHistory = () => { clears++; };
  const commit = (url = loginUrl, isMainFrame = true, isSameDocument = false) =>
    web.props.onNavigationEntryCommitted?.({ url, isMainFrame, isSameDocument });
  web.props.onErrorReceive(loginFailure(-101)); commit();
  web.props.onPageEnd({ url: loginUrl });
  web.props.onErrorReceive(loginFailure(-324, loginUrl + '/broken'));
  s.button('重新打开').props.onClick();
  commit(loginUrl, false); commit(loginUrl, true, true);
  assert.equal(clears, 0, 'keep history until the new document commits');
  commit(); assert.equal(clears, 1);
  commit(loginUrl + '/next'); commit(); assert.equal(clears, 1, 'later navigation retains its history');
  web.props.onErrorReceive(loginFailure(-324)); s.button('重新打开').props.onClick();
  commit('https://other.test/login'); commit(); assert.equal(clears, 1);
  s.page.aboutToDisappear();
});

test('LoginPage drops pending history resets after failed or retired restarts and tolerates controller errors', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  let clears = 0;
  web.args[0].controller.clearHistory = () => { clears++; throw Error('private-history-error'); };
  const commit = view => view.props.onNavigationEntryCommitted?.({ url: loginUrl, isMainFrame: true, isSameDocument: false });
  const fail = () => web.props.onErrorReceive(loginFailure(-324));
  const restart = () => s.button('重新打开').props.onClick();
  web.props.onTouch({}); fail(); restart(); fail(); commit(web); assert.equal(clears, 0);
  restart(); assert.doesNotThrow(() => commit(web)); commit(web); assert.equal(clears, 1);
  assert.doesNotMatch(s.logs.join('\n'), /private-history-error/); assert.ok(s.render());
  fail(); restart(); web.props.onRenderExited(); s.retry(); const next = s.render();
  commit(web); commit(next); assert.equal(clears, 1);
  s.page.aboutToDisappear();
});

test('LoginPage only suppresses the specific blocking third-party script, never verification URLs or main documents', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  const script = 'https://accounts.google.com/gsi/client';
  s.f.context.WebResourceResponse = class {
    setResponseCode(code) { this.code = code; }
    setResponseData() {} setResponseMimeType() {} setResponseEncoding() {}
  };
  const request = (address, main = false, method = 'GET') => web.props.onInterceptRequest(loginFailure(0, address, main, method));
  assert.equal(request(script + '?hl=zh').code, 204);
  for (const url of [script + '/unrelated', widgetUrl + '&next=' + script, 'https://accounts.google.com.example.test/gsi/client',
    loginUrl + '?next=' + script]) assert.equal(request(url), undefined, url);
  assert.equal(request(script, true), undefined); assert.equal(request(script, false, 'POST'), undefined);
  s.page.aboutToDisappear();
});

test('LoginPage falls back to native retry when a confirmed GET retry cannot be issued', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  web.args[0].controller.loadUrl = () => { throw Error('private-navigation-failure'); };
  web.props.onErrorReceive(loginFailure(-101)); assert.equal(s.render(), undefined);
  assert.ok(s.button('重试')); assert.equal(s.intervals.size, 0); assert.equal(s.config.thirdParty, true);
  assert.doesNotMatch(s.logs.join('\n'), /private-navigation-failure/); s.page.aboutToDisappear();
});

test('LoginPage ignores subresource resets, aborted loads and unclassified frames, including lookalike paths', () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
  for (const event of [loginFailure(-101, loginUrl, false), loginFailure(-101, loginUrl + '/image', false),
    loginFailure(-3), unreadableFrame(loginUrl, -101), unreadableFrame(widgetUrl, -118)]) {
    web.props.onErrorReceive(event);
  }
  assert.deepEqual(effects(s, 'load'), []); assert.equal(effects(s, 'stop').length, 0);
  assert.ok(s.render()); s.page.aboutToDisappear();
});

for (const source of ['touch', 'widget', 'form', 'http', 'other-document', 'post', 'unknown-method']) {
  test(`LoginPage never automatically restarts after ${source}`, () => {
    const s = fixture('login'); s.page.aboutToAppear(); const web = s.render();
    if (source === 'touch') web.props.onTouch?.({});
    if (source === 'widget') web.props.onResourceLoad({ url: widgetUrl });
    if (source === 'form') web.props.onPageEnd({ url: loginUrl });
    if (source === 'http') web.props.onHttpErrorReceive(loginHttp(loginUrl, 403));
    const event = loginFailure(-101, source === 'other-document' ? loginUrl + '/callback' : loginUrl,
      true, source === 'post' ? 'POST' : 'GET');
    if (source === 'unknown-method') event.request.getRequestMethod = () => { throw Error('private-method'); };
    web.props.onErrorReceive(event);
    assert.deepEqual(effects(s, 'load'), []); assert.deepEqual(effects(s, 'login-success'), []);
    assert.ok(s.button(/^(重新打开|重试)$/)); assert.doesNotMatch(s.logs.join('\n'), /private-method/);
    s.page.aboutToDisappear();
  });
}

for (const [code, message] of [[-105, /域名解析失败/], [-118, /连接超时/], [-324, /未返回任何内容/], [-200, /安全证书/]]) {
  test(`LoginPage replaces a failed first document (${code}) with a gated retry and retires callbacks`, async () => {
    const s = fixture('login'); s.page.aboutToAppear(); const web = s.render(); await settle();
    const oldPoll = [...s.intervals.values()][0]; web.props.onErrorReceive(loginFailure(code));
    assert.equal(s.render(), undefined); assert.match(text(s), message);
    assert.equal(s.config.thirdParty, true); assert.equal(s.intervals.size, 0);
    assert.equal(effects(s, 'window-off').length, 1); assert.equal(effects(s, 'stop').length, 1);
    const retry = s.button('重试').props.onClick;
    s.errors.dns = true; retry(); assert.equal(s.render(), undefined); assert.match(text(s), /解析配置/);
    s.errors.dns = false; retry(); assert.equal(s.render(), undefined, 'obsolete error button is inert');
    s.retry(); assert.equal(s.render().args[0].src, loginUrl); await settle();
    s.errors.dns = true; const before = [...s.events];
    retry(); oldPoll(); web.props.onPageEnd({ url: 'https://linux.do/latest' });
    web.props.onErrorReceive(loginFailure(-101)); await settle();
    assert.deepEqual(s.events, before); assert.ok(s.render()); assert.equal(s.intervals.size, 1);
    s.page.aboutToDisappear();
  });
}

test('LoginPage cannot treat ordinary navigation, an unreadable jar or an empty token as a completed login', async () => {
  const s = fixture('login', { loginAttempt: 16 }); s.errors.cookieRead = true;
  s.page.aboutToAppear(); const web = s.render();
  for (const url of ['https://linux.do.example.test/', 'https://linux.do@other.test/', 'https://linux.do/t/help',
    'https://linux.do/latest', 'https://linux.do/']) web.props.onPageEnd({ url });
  await settle(); assert.deepEqual(effects(s, 'login-success'), []);
  s.config.readable = true; s.errors.cookieRead = false; s.jar.set('_t', 'old-after-read-failure'); tick(s);
  s.jar.set('_t', ''); tick(s); await settle(); assert.deepEqual(effects(s, 'login-success'), []);
  s.jar.delete('_t'); tick(s); s.jar.set('_t', 'new-visible-login'); tick(s); await settle();
  assert.deepEqual(effects(s, 'login-success'), [['login-success', 16]]);
  web.props.onHttpErrorReceive(loginHttp(loginUrl, 403)); tick(s); web.props.onErrorReceive(loginFailure(-101));
  assert.equal(s.intervals.size, 0); assert.deepEqual(effects(s, 'load'), []);
  s.page.aboutToDisappear();
});

test('LoginPage stale retry cannot disrupt a replacement even if the network policy has changed', () => {
  const s = fixture('login'); s.errors.engine = true; s.page.aboutToAppear();
  const old = s.button('重试').props.onClick; s.errors.engine = false; old(); assert.ok(s.render());
  s.errors.dns = true; const before = [...s.events]; old(); assert.deepEqual(s.events, before);
  assert.ok(s.render()); s.page.aboutToDisappear();
});

// Break: an optional URL diagnostic exception prevents a confirmed main-frame
// failure from showing a safe error and retrying the original query/fragment.
test('WebViewPage continues its error handling if a diagnostic getter throws', () => {
  const address = 'https://example.test/first?q=1#top';
  const s = fixture('web', { url: address }); s.page.aboutToAppear();
  const web = s.render(); assert.ok(web);
  assert.doesNotThrow(() => web.props.onErrorReceive({ request: {
    getRequestUrl() { throw Error('private-native-url-detail'); }, isMainFrame: () => true
  }, error: { getErrorCode: () => -118 } }));
  assert.equal(s.page.hasError, true); assert.equal(s.page.isLoading, false);
  assert.equal(s.page.currentAddress, address); assert.equal(s.page.canTryAutomaticDns, false);
  assert.match(text(s), /无法打开此页面/);
  s.button('重试').props.onClick();
  assert.deepEqual(effects(s, 'load'), [['load', address]]);
  assert.equal(s.page.hasError, false);
  assert.doesNotMatch(s.logs.join('\n'), /private-native-url-detail|q=1|#top/);
  assert.equal(effects(s, 'system-browser').length, 0); s.page.aboutToDisappear();
});

// Diagnostics are optional. The frame and method are required safety checks
// for an automatic navigation, even when the URL matches the initial GET.
test('LoginPage bounds confirmed initial GET retries even if diagnostics throw', async () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
  s.page.resourceDiagnostics.failure = () => { throw Error('private-native-frame-detail'); };
  web.props.onErrorReceive(unreadableFrame('https://example.test/', -118));
  assert.deepEqual(effects(s, 'load'), [], 'a non-RST failure must not become an automatic navigation');
  for (let i = 0; i < 3; i++) {
    assert.doesNotThrow(() => web.props.onErrorReceive(loginFailure(-101)));
  }
  assert.deepEqual(effects(s, 'load'), [['load', 'https://linux.do/login'], ['load', 'https://linux.do/login']]);
  assert.equal(s.render(), undefined); assert.match(text(s), /连接被中断/); assert.ok(s.button('重试'));
  assert.equal(effects(s, 'login-success').length, 0);
  assert.doesNotMatch(s.logs.join('\n'), /private-native-frame-detail/);
  s.page.aboutToDisappear(); await settle();
  assert.equal(s.intervals.size, 0); assert.equal(s.timeouts.size, 0);
});

// Break: diagnostic exceptions skip CF failure accounting, the visible network
// hint, or the bounded real refresh timers (or turn a failure into success).
test('CfChallengePage continues its error handling if a diagnostic getter throws', async () => {
  const s = fixture('cf'); s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
  const address = 'https://challenges.cloudflare.com/widget?token=diagnostic-secret#private';
  for (let i = 0; i < 8; i++) {
    assert.doesNotThrow(() => web.props.onErrorReceive(unreadableFrame(address)));
  }
  assert.match(text(s), /验证服务连不上/);
  assert.equal(s.timeouts.size, 1, 'one retry for the entire burst of resource failures');
  s.runTimeouts(); assert.equal(effects(s, 'refresh').length, 1);
  for (let attempt = 2; attempt <= 3; attempt++) {
    web.props.onErrorReceive(unreadableFrame(address));
    assert.equal(s.timeouts.size, 1);
    s.runTimeouts(); assert.equal(effects(s, 'refresh').length, attempt);
  }
  web.props.onErrorReceive(unreadableFrame(address));
  assert.equal(s.timeouts.size, 0, 'no fourth automatic refresh');
  assert.equal(effects(s, 'resolved').length, 0);
  web.props.onHttpErrorReceive({ request: { getRequestUrl: () => address, isMainFrame: () => false },
    response: { getResponseCode: () => 401, getResponseHeader: () => [] } });
  assert.doesNotMatch(text(s), /验证服务连不上/);
  assert.doesNotMatch(s.logs.join('\n'), /private-native-frame-detail|diagnostic-secret|#private/);
  s.page.aboutToDisappear(); await settle(); assert.equal(s.intervals.size, 0);
});

// Break: without a readable frame classification a subresource could clobber a
// working page. Continuing real error handling here means preserving that page.
test('WebViewPage preserves a working page when the diagnostic and recovery frame getter is unreadable', () => {
  const s = fixture('web', { url: 'https://example.test/working' });
  s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
  const event = unreadableFrame('https://cdn.example.test/script');
  event.request.getRequestUrl = () => { throw Error('private-native-url-detail'); };
  assert.doesNotThrow(() => web.props.onErrorReceive(event));
  assert.equal(s.page.hasError, false); assert.equal(s.page.currentAddress, 'https://example.test/working');
  assert.equal(effects(s, 'load').length, 0); s.page.aboutToDisappear();
});

for (const entry of ['web', 'login', 'cf']) {
  // Break: an error handler retained by ArkWeb borrows the replacement mount's
  // live flag, causing old diagnostics/recovery to mutate the new page.
  test(`${entry}: retired diagnostic callbacks cannot recover or mutate a retry mount`, async () => {
    const s = fixture(entry); s.page.aboutToAppear(); const old = s.render(); assert.ok(old);
    s.errors.dns = true; s.page.prepareWeb(); assert.equal(s.render(), undefined);
    s.errors.dns = false; s.retry(); const current = s.render(); assert.ok(current); await settle();
    const before = [...s.events], logs = [...s.logs];
    const address = entry === 'login' ? 'https://linux.do/login' : 'https://challenges.cloudflare.com/widget';
    old.props.onErrorReceive(entry === 'login' ? loginFailure(-101) : unreadableFrame(address, -101));
    old.props.onResourceLoad({ url: 'https://retired.example.test/resource?secret=retired' });
    await settle();
    assert.deepEqual(s.events, before); assert.deepEqual(s.logs, logs);
    assert.equal(s.timeouts.size, 0);
    if (entry === 'web') {
      current.props.onErrorReceive({ request: { getRequestUrl: () => 'https://linux.do/t/42', isMainFrame: () => true },
        error: { getErrorCode: () => -118 } });
      assert.equal(s.page.hasError, true);
    } else if (entry === 'login') {
      current.props.onErrorReceive(loginFailure(-101));
      assert.deepEqual(effects(s, 'load'), [['load', 'https://linux.do/login']]);
    } else {
      current.props.onErrorReceive(unreadableFrame(address)); s.runTimeouts();
      assert.equal(effects(s, 'refresh').length, 1);
    }
    s.page.aboutToDisappear(); await settle(); assert.equal(s.intervals.size, 0);
  });
}

// Exception to ordinary late-callback fencing: a valid success ALREADY started
// owns its triggering attempt/callback. Root, not a post-await page gate, arbitrates.
test('LoginPage already-started success delivers the original attempt and callback after cookie await and retirement', async () => {
  const s = fixture('login', { loginAttempt: 7 }); s.page.aboutToAppear(); const old = s.render(); assert.ok(old);
  s.config.readable = true; s.jar.set('_t', 'fresh-login-cookie');
  const wait = Promise.withResolvers(); s.config.saveGate = wait.promise;
  old.props.onPageEnd({ url: 'https://linux.do/latest' }); await settle();
  assert.equal(effects(s, 'save-async').length, 1); assert.deepEqual(effects(s, 'login-success'), []);
  s.errors.dns = true; s.page.prepareWeb(); s.errors.dns = false; s.retry(); assert.ok(s.render());
  s.page.loginAttempt = 8; s.page.onLoginSuccess = attempt => s.events.push(['replacement-success', attempt]);
  s.page.aboutToDisappear();
  const before = [...s.events]; old.props.onPageEnd({ url: 'https://linux.do/latest' });
  assert.deepEqual(s.events, before, 'a not-yet-started retired event remains fenced');
  wait.resolve(); await settle();
  assert.deepEqual(effects(s, 'login-success'), [['login-success', 7]]);
  assert.deepEqual(effects(s, 'replacement-success'), []);
  assert.equal(effects(s, 'save-async').length, 2, 'only the two original pageEnd/success saves');
  assert.equal(s.render(), undefined); assert.equal(s.intervals.size, 0);
});
