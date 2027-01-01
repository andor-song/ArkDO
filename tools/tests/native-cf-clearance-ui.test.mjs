import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, effects, settle, requestError } from './helpers/native-visible-web-gates.mjs';

const widget = 'https://challenges.cloudflare.com/widget';
const challenge404 = s => ({ request: {
  getRequestUrl: () => s.f.context.AppConstants.CHALLENGE_URL, isMainFrame: () => true
}, response: { getResponseCode: () => 404, getResponseHeader: () => [] } });
const evidence = s => JSON.parse(JSON.stringify(effects(s, 'resolved').at(-1)?.[1] ?? null));
const text = s => { s.render(); return s.f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]).join('\n'); };
function pageFixture() {
  const s = fixture('cf');
  let calls = 0, current = { siteEpoch: 7, networkEpoch: 11 };
  s.f.context.NativeClearanceContext = { ticket: () => { calls++; return { ...current }; } };
  return Object.assign(s, { ticketCalls: () => calls, changeTicket: value => { current = value; } });
}

for (const trigger of ['poll', 'pageEnd']) {
  test(`Cf ${trigger}: an unreadable initial cookie cannot turn a previous value into a new result`, async () => {
    const s = pageFixture(); s.errors.cookieRead = true;
    s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
    const tick = [...s.intervals.values()][0];
    const check = trigger === 'poll' ? tick : () => web.props.onPageEnd({ url: web.args[0].src });
    check(); s.errors.cookieRead = false; check(); check();
    assert.equal(evidence(s), null); assert.equal(s.intervals.size, 1);
    s.errors.cookieRead = true; check(); s.errors.cookieRead = false; check();
    assert.equal(evidence(s), null, 'a later read error cannot erase the recovered baseline');
    s.jar.set('cf_clearance', 'new-value=='); check(); check();
    assert.equal(evidence(s), null, 'candidate detection cannot notify the owner');
    assert.equal(s.page.pagePassed, true);
    await s.page.confirmVerification();
    assert.equal(evidence(s).value, 'new-value=='); assert.equal(effects(s, 'resolved').length, 1);
    assert.doesNotMatch(s.logs.join('\n'), /existing-clearance|new-value|cookie read unavailable/);
    s.page.aboutToDisappear();
  });
}

test('Cf keeps a readable empty baseline distinct from an unavailable one', async () => {
  const s = pageFixture(); s.jar.delete('cf_clearance');
  s.page.aboutToAppear(); assert.ok(s.render()); const tick = [...s.intervals.values()][0];
  s.errors.cookieRead = true; tick(); s.errors.cookieRead = false;
  s.jar.set('cf_clearance', 'first-value'); tick();
  assert.equal(evidence(s), null); assert.equal(s.page.pagePassed, true);
  await s.page.confirmVerification();
  assert.equal(evidence(s)?.value, 'first-value'); s.page.aboutToDisappear();
});

test('Cf manual confirmation samples current clearance after polling only marks a candidate', async () => {
  const s = pageFixture(); s.page.aboutToAppear(); assert.ok(s.render());
  const manager = s.f.context.webview.WebCookieManager;
  const read = manager.fetchCookieSync; let once = true;
  manager.fetchCookieSync = (...args) => {
    if (!once) return read(...args);
    once = false; return 'cf_clearance=changed-once';
  };
  [...s.intervals.values()][0]();
  assert.equal(evidence(s), null); assert.equal(s.page.pagePassed, true);
  s.jar.set('cf_clearance', 'current-at-confirmation');
  await s.page.confirmVerification();
  assert.equal(evidence(s)?.value, 'current-at-confirmation'); s.page.aboutToDisappear();
});

test('Cf only considers a readable response for the exact challenge path with optional query or fragment', async () => {
  const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
  web.props.onResourceLoad({ url: widget });
  for (const suffix of ['-other', '/unrelated', '%2Funrelated']) {
    const other = challenge404(s); other.request.getRequestUrl = () => web.args[0].src + suffix;
    web.props.onHttpErrorReceive(other); assert.equal(evidence(s), null, suffix);
    assert.equal(s.page.pagePassed, false, suffix);
  }
  const broken = challenge404(s); broken.response.getResponseHeader = () => { throw Error('private-sdk-detail'); };
  web.props.onHttpErrorReceive(broken); assert.equal(evidence(s), null); assert.equal(s.page.pagePassed, false);
  const exact = challenge404(s); exact.request.getRequestUrl = () => web.args[0].src + '?ref=private-value#ok';
  web.props.onHttpErrorReceive(exact);
  assert.equal(evidence(s), null); assert.equal(s.page.pagePassed, true);
  await s.page.confirmVerification();
  assert.equal(effects(s, 'resolved').length, 1); assert.doesNotMatch(s.logs.join('\n'), /private-value|private-sdk-detail/);
  s.page.aboutToDisappear();
});

for (const kind of ['touch', 'keyboard', 'widget']) {
  test(`Cf protects ${kind} progress from a queued reload and subsequent main-frame network failure`, () => {
    const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
    web.props.onErrorReceive(requestError(widget, -118, false));
    const delayed = [...s.timeouts.values()][0]; assert.ok(delayed);
    if (kind === 'touch') web.props.onTouch?.({});
    if (kind === 'keyboard') assert.equal(web.props.onKeyEvent?.({}), false);
    if (kind === 'widget') web.props.onResourceLoad({ url: widget });
    delayed(); assert.equal(effects(s, 'refresh').length, 0);
    web.props.onErrorReceive(requestError(widget, -118, false));
    assert.equal(s.timeouts.size, 0); assert.ok(s.button('手动刷新'));
    web.props.onErrorReceive(requestError(web.args[0].src, -106));
    assert.ok(s.render()); assert.equal(effects(s, 'stop').length, 0); assert.equal(s.intervals.size, 1);
    assert.match(text(s), /没有网络/); assert.match(text(s), /重置.*进度/);
    assert.equal(effects(s, 'dns').at(-1)[1], 1); assert.equal(evidence(s), null);
    const retry = s.button('手动刷新').props.onClick;
    retry(); retry(); assert.equal(effects(s, 'refresh').length, 1);
    assert.equal(s.button('手动刷新'), undefined); s.page.aboutToDisappear();
    assert.equal(effects(s, 'dns').at(-1)[1], 2);
  });
}

test('Cf ignores cancelled navigation and cancelled image requests without scheduling a retry', () => {
  const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
  web.props.onErrorReceive(requestError(widget, -3, false)); assert.equal(s.timeouts.size, 0);
  web.props.onErrorReceive(requestError(web.args[0].src, -3));
  assert.ok(s.render()); assert.equal(effects(s, 'stop').length, 0);
  assert.equal(s.button('手动刷新'), undefined); s.page.aboutToDisappear();
});

// Break: constructor-time tickets or evidence assembled after a network change
// can attach a current generation to a stale visible challenge.
test('Cf captures one mount ticket during successful preparation and emits the actual custom UA', async () => {
  const s = pageFixture(); assert.equal(s.ticketCalls(), 0);
  assert.equal(s.page.clearanceTicket, undefined, 'component construction does not capture a ticket');
  s.config.customUserAgent = 'actual/custom-agent';
  s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
  assert.equal(s.ticketCalls(), 1);
  s.page.prepareWeb(); assert.equal(s.ticketCalls(), 1, 'an existing mount retains its original ticket');
  s.changeTicket({ siteEpoch: 9, networkEpoch: 13 });
  s.jar.set('cf_clearance', 'fresh-clearance');
  web.props.onPageEnd({ url: 'https://linux.do/' });
  assert.equal(evidence(s), null); await s.page.confirmVerification();
  assert.deepEqual(evidence(s), { siteEpoch: 7, networkEpoch: 11,
    value: 'fresh-clearance', userAgent: 'actual/custom-agent' });
  assert.equal(effects(s, 'user-agent-read').length, 0, 'a custom UA is already the actual effective UA');
  assert.equal(effects(s, 'user-agent').length, 0);
  assert.equal(s.intervals.size, 0); s.page.aboutToDisappear();
});

test('Cf failed preparation captures no ticket; retry captures a fresh mount and reads the default engine UA', async () => {
  const s = pageFixture(); s.errors.restrict = true;
  s.page.aboutToAppear(); assert.equal(s.ticketCalls(), 0); assert.equal(s.render(), undefined);
  s.errors.restrict = false; s.retry(); const web = s.render(); assert.ok(web);
  assert.equal(s.ticketCalls(), 1); s.jar.set('cf_clearance', 'new-value');
  web.props.onPageEnd({ url: 'https://linux.do/' });
  assert.equal(evidence(s), null); await s.page.confirmVerification();
  assert.deepEqual(evidence(s), { siteEpoch: 7, networkEpoch: 11,
    value: 'new-value', userAgent: 'ArkWeb/actual-engine-agent' });
  assert.equal(effects(s, 'user-agent-read').length, 1); s.page.aboutToDisappear();
});

for (const missing of ['cookie', 'ua', 'uaError']) {
  test(`Cf source completion with missing ${missing} stays visible for manual retry`, async () => {
    const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
    if (missing === 'cookie') s.jar.delete('cf_clearance');
    if (missing === 'ua') s.config.userAgent = '';
    if (missing === 'uaError') s.page.controller.getCustomUserAgent = () => { throw Error('private-sdk-detail'); };
    web.props.onResourceLoad({ url: widget }); web.props.onHttpErrorReceive(challenge404(s));
    assert.equal(effects(s, 'resolved').length, 0); assert.equal(s.page.pagePassed, true);
    await s.page.confirmVerification();
    assert.equal(effects(s, 'resolved').length, 0); assert.ok(s.render());
    assert.match(text(s), missing === 'cookie' ? /未读取到 cf_clearance.*HttpOnly/ : /无法读取.*User-Agent/);
    assert.ok(s.button('手动刷新')); assert.ok(s.button('确认已完成验证')); assert.equal(s.page.hasResolved, false);
    assert.doesNotMatch(s.logs.join('\n'), /private-sdk-detail|existing-clearance/);
    s.page.aboutToDisappear();
  });
}

test('Cf source completion waits for explicit confirmation before notifying its owner with current clearance and engine UA', async () => {
  const s = pageFixture(); let observed;
  s.page.onChallengeResolved = value => { observed = JSON.parse(JSON.stringify(value)); };
  s.page.aboutToAppear(); const web = s.render();
  web.props.onResourceLoad({ url: widget }); web.props.onHttpErrorReceive(challenge404(s));
  assert.equal(observed, undefined); assert.equal(s.page.pagePassed, true);
  s.button('确认已完成验证').props.onClick();
  await settle();
  assert.deepEqual(observed, { siteEpoch: 7, networkEpoch: 11,
    value: 'existing-clearance', userAgent: 'ArkWeb/actual-engine-agent' });
  assert.equal(s.intervals.size, 0); s.page.aboutToDisappear();
});

test('Cf manual confirmation while the page is still challenged reports a pending diagnostic without notifying its owner', async () => {
  const s = pageFixture(); s.page.aboutToAppear(); assert.ok(s.render());
  await s.page.confirmVerification();
  assert.equal(evidence(s), null); assert.equal(s.page.pagePassed, false); assert.equal(s.page.hasResolved, false);
  assert.equal(s.page.confirming, false); assert.equal(s.intervals.size, 1);
  assert.match(text(s), /页面仍在验证.*手动完成人机验证/);
  assert.match(s.logs.join('\n'), /stage=confirmPending.*pageStillChallenged/);
  assert.ok(s.button('确认已完成验证')); s.page.aboutToDisappear();
});

test('Cf passed page with unreadable clearance explains the HttpOnly limitation and stays open', async () => {
  const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
  web.props.onResourceLoad({ url: widget }); web.props.onHttpErrorReceive(challenge404(s));
  s.errors.cookieRead = true;
  await s.page.confirmVerification();
  assert.equal(evidence(s), null); assert.equal(s.page.pagePassed, true); assert.equal(s.page.hasResolved, false);
  assert.equal(s.page.confirming, false); assert.ok(s.render());
  assert.match(text(s), /页面已放行.*未读取到 cf_clearance.*HttpOnly/);
  assert.match(s.logs.join('\n'), /stage=clearanceUnreadable.*pagePassed/);
  assert.ok(s.button('手动刷新')); assert.ok(s.button('确认已完成验证')); s.page.aboutToDisappear();
});

test('Cf native recheck diagnostic remains visible and permits another explicit confirmation', async () => {
  const s = pageFixture(); const wait = Promise.withResolvers(); let calls = 0;
  s.page.onChallengeResolved = value => {
    s.events.push(['resolved', value]); calls++;
    return calls === 1 ? wait.promise : undefined;
  };
  s.page.aboutToAppear(); const web = s.render();
  web.props.onResourceLoad({ url: widget }); web.props.onHttpErrorReceive(challenge404(s));
  const pending = s.page.confirmVerification();
  assert.equal(s.page.confirming, true); assert.equal(s.button('正在复核原生连接…').props.enabled, false);
  await s.page.confirmVerification(); assert.equal(calls, 1, 'confirmation is single-flight');
  wait.resolve('原生公开接口仍需要验证，请保持同一网络后再次确认'); await pending;
  assert.equal(s.page.hasResolved, false); assert.equal(s.page.confirming, false); assert.ok(s.render());
  assert.match(text(s), /原生公开接口仍需要验证/);
  assert.match(s.logs.join('\n'), /stage=nativeRecheckFailed.*evidenceReadable/);
  assert.ok(s.button('确认已完成验证')); assert.ok(s.button('手动刷新'));
  await s.page.confirmVerification();
  assert.equal(calls, 2); assert.equal(s.page.hasResolved, true);
  assert.match(s.logs.join('\n'), /stage=nativeRecheckPassed.*confirmedByUser/);
  assert.doesNotMatch(s.logs.join('\n'), /existing-clearance|ArkWeb\/actual-engine-agent/);
  s.page.aboutToDisappear();
});

test('Cf scheduled retries cannot refresh after the user sees a challenge widget; manual refresh remains explicit', () => {
  const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
  web.props.onErrorReceive({ ...requestError(widget), request: {
    getRequestUrl: () => widget, isMainFrame: () => false
  } });
  assert.equal(s.timeouts.size, 1);
  const pending = [...s.timeouts.values()];
  web.props.onResourceLoad({ url: widget });
  for (const callback of pending) callback();
  assert.equal(effects(s, 'refresh').length, 0);
  web.props.onErrorReceive({ ...requestError(widget), request: {
    getRequestUrl: () => widget, isMainFrame: () => false
  } });
  assert.match(text(s), /网络|验证服务连不上/);
  const manual = s.button('手动刷新'); assert.ok(manual); manual.props.onClick();
  assert.equal(effects(s, 'refresh').length, 1);
  assert.equal(effects(s, 'script').length, 0, 'no CAPTCHA scripting'); s.page.aboutToDisappear();
});

test('Cf owns temporary AUTO only for forum-specific strict DNS and restores it on close and main-frame failure', () => {
  for (const failure of [false, true]) {
    const s = pageFixture(); const before = [...s.store];
    s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
    assert.equal(effects(s, 'dns').at(-1)[1], 1);
    if (failure) {
      web.props.onErrorReceive(requestError('https://linux.do/cdn-cgi/challenge', -105));
      assert.equal(s.render(), undefined); assert.match(text(s), /失败|未能|无法/);
      assert.equal(effects(s, 'dns').at(-1)[1], 2);
    }
    s.page.aboutToDisappear(); assert.equal(effects(s, 'dns').at(-1)[1], 2);
    assert.deepEqual([...s.store], before); assert.equal(effects(s, 'preference-write').length, 0);
  }
});

test('Cf leaves a later visible page DNS owner in control when the older challenge closes', () => {
  const s = pageFixture(); s.page.aboutToAppear(); assert.ok(s.render());
  const other = new Object();
  assert.equal(s.f.context.DohManager.applyTransientMode({}, s.f.context.DohResolveMode.SECURE_ONLY, other), true);
  const before = effects(s, 'dns').length; s.page.aboutToDisappear();
  assert.equal(effects(s, 'dns').length, before); assert.equal(effects(s, 'dns').at(-1)[1], 2);
});

for (const provider of ['public', 'custom']) test(`Cf keeps a ${provider} strict resolver unchanged`, () => {
  const s = pageFixture();
  const servers = JSON.parse(s.store.get('doh_servers'));
  const id = provider === 'custom' ? 'custom-strict' : 'builtin-ali';
  if (provider === 'custom') servers.push({ id, name: 'Saved resolver', url: 'https://dns.example.test/dns-query', builtin: false });
  s.store.set('doh_servers', JSON.stringify(servers)); s.store.set('doh_active_id', id);
  const before = [...s.store]; s.page.aboutToAppear(); assert.ok(s.render());
  assert.equal(effects(s, 'dns').at(-1)[1], 2);
  const calls = effects(s, 'dns').length; s.page.aboutToDisappear();
  assert.equal(effects(s, 'dns').length, calls); assert.deepEqual([...s.store], before);
});

test('Cf failed temporary AUTO setup reapplies saved DNS and blocks Web and cookie work', () => {
  const s = pageFixture();
  const apply = s.f.context.webview.WebviewController.setHttpDns;
  s.f.context.webview.WebviewController.setHttpDns = (mode, endpoint) => {
    apply(mode, endpoint); if (mode === 1) throw Error('private-auto-error');
  };
  s.page.aboutToAppear(); assert.equal(s.render(), undefined); assert.equal(s.ticketCalls(), 0);
  assert.deepEqual(effects(s, 'dns').map(row => row[1]), [2, 1, 2]);
  assert.equal(effects(s, 'delete').length, 0); assert.equal(s.intervals.size, 0);
  assert.doesNotMatch(text(s) + s.logs.join('\n'), /private-auto-error/); s.page.aboutToDisappear();
});

test('Cf refresh controller failures release temporary DNS and show explicit retry', () => {
  const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
  web.props.onErrorReceive(requestError(widget, -118, false));
  s.errors.refresh = true; s.runTimeouts();
  assert.equal(s.render(), undefined); assert.equal(effects(s, 'dns').at(-1)[1], 2);
  assert.match(text(s), /刷新失败/); assert.ok(s.button('重试')); s.page.aboutToDisappear();
});

for (const [code, cause] of [
  [-101, /连接.*中断/], [-105, /域名解析失败.*DoH/], [-106, /没有网络/],
  [-118, /超时/], [-107, /安全连接|TLS/], [-200, /证书/], [-206, /证书/], [-324, /未返回.*重试/]
]) test(`Cf explains main-frame error ${code} without refreshing or exposing engine details`, () => {
  const s = pageFixture(); s.page.aboutToAppear(); const web = s.render();
  const error = requestError('https://linux.do/challenge?private=data', code);
  error.error.getErrorInfo = () => 'ERR_PRIVATE';
  web.props.onErrorReceive(error);
  assert.equal(s.render(), undefined); assert.equal(s.intervals.size, 0);
  assert.match(text(s), cause);
  assert.doesNotMatch(text(s), /ERR_PRIVATE|private=data|请在设置里开启|继续访问/);
  assert.equal(effects(s, 'refresh').length, 0); assert.equal(s.timeouts.size, 0);
  assert.equal(effects(s, 'dns').at(-1)[1], 2);
  assert.equal(effects(s, 'settings').length, 0);
  assert.ok(s.button('重试')); assert.ok(s.button('DoH 设置'));
  s.page.aboutToDisappear();
});

test('a verification error offers a single explicit in-app DoH action, scoped to this failure', () => {
  const s = pageFixture(); s.page.aboutToAppear(); const first = s.render();
  first.props.onErrorReceive(requestError('https://linux.do/challenge', -101));
  const old = s.button('DoH 设置')?.props.onClick;
  assert.equal(typeof old, 'function');
  s.retry(); const second = s.render(); assert.ok(second);
  old(); assert.equal(effects(s, 'settings').length, 0);
  second.props.onErrorReceive(requestError('https://linux.do/challenge', -105));
  old(); assert.equal(effects(s, 'settings').length, 0);
  const go = s.button('DoH 设置').props.onClick;
  const retry = s.button('重试').props.onClick;
  go(); go(); retry();
  assert.equal(effects(s, 'settings').length, 1);
  assert.equal(effects(s, 'dns').at(-1)[1], 2);
  assert.equal(s.render(), undefined); assert.equal(s.intervals.size, 0);
  assert.equal(effects(s, 'resolved').length, 0); assert.equal(effects(s, 'system-browser').length, 0);
  s.page.aboutToDisappear();
});

test('a retired retry or refresh button cannot interrupt the next visible verification', () => {
  const s = pageFixture(); s.page.aboutToAppear(); const first = s.render();
  first.props.onResourceLoad({ url: widget });
  first.props.onErrorReceive(requestError(widget, -118, false));
  const refresh = s.button('手动刷新').props.onClick;
  first.props.onRenderExited(); const retry = s.button('重试').props.onClick;
  retry(); const second = s.render(); assert.ok(second);
  second.props.onResourceLoad({ url: widget });
  const before = [...s.events]; refresh(); retry();
  assert.deepEqual(s.events, before);
  second.props.onRenderExited(); retry();
  assert.equal(s.render(), undefined, 'stale retry cannot reopen a later failure');
  s.page.aboutToDisappear();
});
