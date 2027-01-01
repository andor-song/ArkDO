import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, effects, settle } from './helpers/native-visible-web-gates.mjs';

const edge = 'https://edge.47258.xyz/linuxdo';
const other = 'https://example.test/first?q=1#top';
const scenario = (address = other) => {
  // Exercise the full page, including field initializers and hidden/shown mount
  // ownership, plus real NativeAccountContext, DoH and WSM lease accounting.
  const s = fixture('web', { url: address });
  let history = 2;
  // ArkWeb's native history is an SDK boundary, not a page-outcome stub.
  s.f.context.webview.WebviewController.prototype.accessBackward = () => history > 0;
  s.f.context.webview.WebviewController.prototype.backward = () => { history--; };
  return { ...s, persisted: s.store };
};

for (const failedStep of ['engine', 'dns', 'store']) test(`first request waits for a successful ${failedStep} setup`, () => {
  const { f, page, errors, events, render } = scenario();
  errors[failedStep] = true;
  page.aboutToAppear();
  assert.equal(render(), undefined);
  assert.equal(events.some(event => event[0] === 'load'), false);
  const settings = f.nodes.find(node => node.args[0] === 'DoH 设置');
  assert.ok(settings);
  settings.props.onClick();
  assert.deepEqual(events.at(-1), ['settings']);
  errors[failedStep] = false;
  page.reload();
  const web = render();
  assert.equal(web.args[0].src, other);
  assert.deepEqual(events.filter(event => event[0] === 'dns').at(-1), ['dns', 2, edge]);
  const order = ['engine', 'dns', 'third-party', 'clear', 'clear-storage', 'mount']
    .map(kind => events.findLastIndex(event => event[0] === kind));
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])),
    'engine/DoH/privacy and real private-jar setup must precede mount');
  assert.equal(events.some(event => event[0] === 'system-browser'), false);
  page.aboutToDisappear();
});

test('only the Linux.DO and named community hosts use the shared web session', async () => {
  for (const [host, privateSession] of [
    ['linux.do', false], ['credit.linux.do', false], ['connect.linux.do', false], ['hb.unsnow.org', false],
    ['hb.lafi.sh', false], ['www.hb.lafi.sh', true], ['linux.do.example.test', true], ['evil-linux.do', true]
  ]) {
    const s = scenario(`https://${host}/`);
    s.page.aboutToAppear();
    const web = s.render();
    assert.equal(web.args[0].incognitoMode, privateSession, host);
    assert.equal(web.props.fileAccess, false);
    assert.equal(web.props.mixedMode, 1);
    assert.equal(web.props.javaScriptProxy, undefined);
    web.props.onPageEnd({ url: `https://${host}/` });
    await settle();
    assert.equal(effects(s, 'save-async').length, privateSession ? 0 : 1);
    assert.equal(effects(s, 'delete').length, privateSession ? 0 : 2);
    assert.equal(effects(s, 'system-browser').length, 0);
    s.page.aboutToDisappear();
  }
});

// HDS invokes the title builder separately from the page body (which can also contain Text).
function checkHeader({ f }, expected) {
  f.context.FaIconView = f.component('FaIconView');
  f.context.getFaIcon = name => name;
  const { stackBuilder, backIcon } = f.nodes.find(node => node.name === 'HdsNavigation').props.titleBar.content;
  const start = f.nodes.length;
  stackBuilder();
  const nodes = f.nodes.slice(start);
  const lines = nodes.filter(node => node.name === 'Text');
  assert.deepEqual(lines.map(line => line.args[0]), expected);
  assert.equal(lines[0].props.fontSize, 16);
  assert.equal(lines[0].props.fontWeight, 'Medium');
  for (const line of lines) {
    assert.equal(line.props.maxLines, 1);
    assert.equal(line.props.textOverflow.overflow, 'Ellipsis');
  }
  const buttons = nodes.filter(node => node.name === 'Button');
  assert.deepEqual(buttons.map(button => button.props.accessibilityText), ['刷新网页', '网页更多操作']);
  const menu = buttons[1].props.bindMenu;
  assert.deepEqual(Array.from(menu, item => item.value), ['复制链接', '关闭网页', '用系统浏览器打开']);
  assert.ok(menu.every(item => typeof item.action === 'function'));
  return { back: backIcon.action, refresh: buttons[0].props.onClick, menu };
}

for (const host of ['example.test', 'credit.linux.do']) test(`in-app header shows ${host} once before Web can mount`, () => {
  const s = scenario(`https://${host}/`);
  s.errors.engine = true;
  s.page.aboutToAppear();
  assert.equal(s.render(), undefined);
  assert.equal(s.page.hasError, true);
  const { back, refresh } = checkHeader(s, [host]);
  s.errors.engine = false;
  s.errors.dns = true;
  refresh();
  assert.equal(s.render(), undefined);
  assert.equal(effects(s, 'dns').length, 1);
  checkHeader(s, [host]);
  back();
  assert.deepEqual(s.events.at(-1), ['close']);
  assert.deepEqual(effects(s, 'system-browser'), []);
  s.page.aboutToDisappear();
});

test('in-app header keeps the real host for blank and case-padded titles without rewriting title state', () => {
  const s = scenario();
  s.page.aboutToAppear();
  const web = s.render();
  for (const title of ['  \t ', '  ExAmPle.TEST  ', 'example.test']) {
    web.props.onTitleReceive({ title });
    checkHeader(s, ['example.test']);
    assert.equal(s.page.displayTitle, title);
  }
  s.page.aboutToDisappear();
});

test('in-app header adds distinct live titles without hiding the host on near matches or redirects', () => {
  const s = scenario();
  s.page.aboutToAppear();
  const web = s.render();
  web.props.onPageEnd();
  checkHeader(s, ['example.test']);
  for (const title of ['Article · example.test', 'example.test.invalid', 'example.tes']) {
    web.props.onTitleReceive({ title });
    checkHeader(s, [title, 'example.test']);
  }
  web.props.onNavigationEntryCommitted({ url: 'https://new.example.test/article', isMainFrame: true });
  checkHeader(s, ['new.example.test']);
  web.props.onTitleReceive({ title: 'New article' });
  checkHeader(s, ['New article', 'new.example.test']);
  s.page.aboutToDisappear();
});

test('redirect and same-document URLs update the title bar; new windows reuse the current controller', () => {
  const s = scenario();
  s.page.aboutToAppear();
  const web = s.render();
  web.props.onPageBegin({ url: 'https://new.example.test/' });
  web.props.onNavigationEntryCommitted({ url: 'https://new.example.test/#next', isMainFrame: true });
  assert.equal(s.page.addressHost, 'new.example.test');
  assert.equal(s.page.currentAddress, 'https://new.example.test/#next');
  assert.equal(web.props.onOverrideUrlLoading({ getRequestUrl: () => 'file:///local' }), true);
  assert.equal(web.props.onLoadIntercept({ data: { isMainFrame: () => true, getRequestUrl: () => 'intent://shell' } }), true);
  const handler = { setWebController: controller => s.events.push(['window', controller]) };
  web.props.onWindowNew({ targetUrl: 'https://one.example.test/a', handler });
  assert.deepEqual(s.events.slice(-2), [['window', null], ['load', 'https://one.example.test/a']]);
  web.props.onWindowNew({ targetUrl: 'javascript:void(0)', handler });
  assert.deepEqual(s.events.at(-1), ['window', null]);
  assert.deepEqual([s.page.consumeBack(), s.page.consumeBack(), s.page.consumeBack()], [true, true, false]);
});

const networkError = (address, code, main = true) => ({ request: {
  isMainFrame: () => main, getRequestUrl: () => address
}, error: { getErrorCode: () => code } });

test('new-window load failure retries the requested URL in app, not the previous document', () => {
  const s = scenario(); s.page.aboutToAppear(); const web = s.render();
  const targetUrl = 'https://site.example.test/page?q=a%26b#section';
  const controller = s.page.controller;
  controller.loadUrl = () => { throw Error('controller busy'); };
  web.props.onWindowNew({ targetUrl, handler: { setWebController: value => assert.equal(value, null) } });
  assert.equal(s.page.hasError, true);
  assert.equal(s.page.currentAddress, targetUrl);
  delete controller.loadUrl;
  s.button('重试').props.onClick();
  assert.deepEqual(effects(s, 'load'), [['load', targetUrl]]);
  assert.deepEqual(effects(s, 'refresh'), []); assert.deepEqual(effects(s, 'system-browser'), []);
  s.page.aboutToDisappear();
});

for (const retired of [false, true]) {
  test(`popup handoff is fail-closed if the SDK ${retired ? 'replaces the page' : 'rejects cancellation'}`, () => {
    let hide, show;
    const s = fixture('web', { url: other, onHiddenReady: h => { hide = h; }, onShownReady: h => { show = h; } });
    s.page.aboutToAppear(); const web = s.render();
    const handler = { setWebController() {
      if (!retired) throw Error('SDK no longer attached');
      hide(); show(); s.render();
    } };
    assert.doesNotThrow(() => web.props.onWindowNew({ targetUrl: 'https://site.example.test/out', handler }));
    assert.equal(s.page.currentAddress, other); assert.deepEqual(effects(s, 'load'), []);
    assert.deepEqual(effects(s, 'system-browser'), []); s.page.aboutToDisappear();
  });
}

for (const change of ['hidden', 'remounted', 'redirected']) {
  test(`an old more menu cannot send a ${change} document to the system browser`, () => {
    let hide, show;
    const s = fixture('web', { url: other, onHiddenReady: h => { hide = h; }, onShownReady: h => { show = h; } });
    s.page.aboutToAppear(); const web = s.render();
    const old = checkHeader(s, ['example.test']);
    const target = 'https://new.example.test/second';
    if (change === 'redirected') web.props.onNavigationEntryCommitted({ isMainFrame: true, url: target });
    else { hide(); if (change === 'remounted') show(); }
    old.menu[2].action(); old.menu[1].action(); old.refresh();
    for (const kind of ['system-browser', 'close', 'refresh']) assert.deepEqual(effects(s, kind), []);
    if (change === 'hidden') show();
    s.render(); const current = checkHeader(s, [change === 'redirected' ? 'new.example.test' : 'example.test']);
    current.menu[2].action();
    assert.deepEqual(effects(s, 'system-browser'), [['system-browser', change === 'redirected' ? target : other]]);
    s.page.aboutToDisappear();
  });
}

for (const change of ['none', 'hidden', 'redirected']) {
  test(`manual browser fallback cannot copy an obsolete address after ${change}`, async () => {
    const s = scenario(), pending = Promise.withResolvers(), copied = [];
    s.page.getUIContext().getHostContext().openLink = () => pending.promise;
    s.f.context.pasteboard = { MIMETYPE_TEXT_PLAIN: 'text/plain', createData: (_, text) => text,
      getSystemPasteboard: () => ({ setData: async text => { copied.push(text); } }) };
    s.f.context.promptToast = () => {};
    s.page.aboutToAppear(); const web = s.render();
    checkHeader(s, ['example.test']).menu[2].action();
    if (change === 'hidden') s.page.aboutToDisappear();
    if (change === 'redirected') web.props.onNavigationEntryCommitted({ isMainFrame: true, url: 'https://other.example.test/' });
    pending.reject({ code: 1, message: 'diagnostic with personal query text' }); await settle();
    assert.deepEqual(copied, change === 'none' ? [other] : []);
    assert.ok(!s.logs.some(line => line.includes('personal query text')));
    s.page.aboutToDisappear();
  });
}

test('only a main-frame DNS failure outside Linux.DO offers a scoped automatic retry', () => {
  const s = scenario();
  s.page.aboutToAppear();
  const web = s.render();
  web.props.onErrorReceive(networkError(other, -105, false));
  assert.equal(s.page.hasError, false);
  web.props.onErrorReceive(networkError(other, -118));
  assert.equal(s.page.canTryAutomaticDns, false);
  web.props.onErrorReceive(networkError('https://credit.linux.do/', -105));
  assert.equal(s.page.canTryAutomaticDns, false);
  web.props.onErrorReceive(networkError('https://hb.unsnow.org/packet', -105));
  assert.equal(s.page.canTryAutomaticDns, true);
  const storage = [...s.persisted.entries()];
  s.page.tryAutomaticDns();
  assert.deepEqual(s.events.slice(-2), [['dns', 1, edge], ['load', 'https://hb.unsnow.org/packet']]);
  s.page.restoreDns();
  assert.deepEqual(s.events.slice(-2), [['stop'], ['dns', 2, edge]]);
  assert.deepEqual([...s.persisted.entries()], storage);
  const count = s.events.length;
  s.page.restoreDns();
  assert.equal(s.events.length, count);
});


test('a renderer exit restores strict DNS and retries the last address only on user request', () => {
  let back, hidden, shown;
  const s = fixture('web', { url: other, onBackReady: h => { back = h; },
    onHiddenReady: h => { hidden = h; }, onShownReady: h => { shown = h; } });
  s.page.aboutToAppear(); const web = s.render();
  const target = 'https://redirect.example.test/view?a=2%26x#reply';
  web.props.onErrorReceive(networkError(target, -105));
  s.button(/临时借用/).props.onClick();
  assert.deepEqual(effects(s, 'load'), [['load', target]]);
  web.props.onNavigationEntryCommitted({ isMainFrame: true, url: target });
  web.props.onTitleReceive({ title: 'previous page' });
  web.props.onRenderExited?.({ renderExitReason: 3 });
  assert.equal(s.render(), undefined); assert.equal(back(), false);
  checkHeader(s, ['redirect.example.test']);
  assert.deepEqual(effects(s, 'dns').map(e => e[1]), [2, 1, 2]);
  assert.equal(effects(s, 'stop').length, 1);
  assert.equal(effects(s, 'clear-storage').length, 2, 'private start and final release');
  assert.equal(s.button(/临时借用/), undefined);
  hidden(); shown(); assert.equal(s.render(), undefined, 'show alone cannot reopen an interrupted page');
  assert.equal(effects(s, 'clear-storage').length, 2);
  s.retry(); const next = s.render();
  assert.equal(next.args[0].src, target); assert.equal(next.args[0].incognitoMode, true);
  assert.equal(effects(s, 'dns').at(-1)[1], 2);
  assert.deepEqual(effects(s, 'load'), [['load', target]]);
  assert.equal(effects(s, 'refresh').length + effects(s, 'system-browser').length, 0);
  assert.doesNotMatch(s.logs.join('\n'), /a=2|#reply/);
  s.page.aboutToDisappear();
});

test('private web destinations release their session once while trusted pages keep their session', () => {
  for (const [address, expectedClears] of [[other, 2], ['https://credit.linux.do/', 0]]) {
    const s = scenario(address);
    s.page.aboutToAppear();
    s.page.aboutToDisappear();
    s.page.aboutToDisappear();
    assert.deepEqual(effects(s, 'clear'), Array.from({ length: expectedClears }, () => ['clear', true]));
    assert.deepEqual(effects(s, 'clear-storage'), Array.from({ length: expectedClears }, () => ['clear-storage', true]));
    assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true]);
    assert.equal(effects(s, 'stop').length, 1);
  }
});

test('the last private destination clears temporary cookies and web storage', () => {
  const s = scenario(), manager = s.f.context.WebSessionManager;
  const resets = () => s.events.filter(event => ['clear', 'clear-storage'].includes(event[0]));
  assert.equal(manager.beginPrivateSession(), true);
  assert.equal(manager.beginPrivateSession(), true);
  assert.deepEqual(resets(), [['clear', true], ['clear-storage', true]]);
  manager.endPrivateSession();
  assert.deepEqual(resets(), [['clear', true], ['clear-storage', true]]);
  manager.endPrivateSession(); manager.endPrivateSession();
  assert.deepEqual(resets(), [['clear', true], ['clear-storage', true], ['clear', true], ['clear-storage', true]]);
  assert.equal(effects(s, 'delete').length, 0, 'private leases never touch shared auth cookies');
});

test('a newer DoH configuration takes precedence over a stale page cleanup', () => {
  const s = scenario();
  s.page.aboutToAppear();
  s.render().props.onErrorReceive(networkError(other, -105));
  s.page.tryAutomaticDns();
  s.persisted.set('doh_enabled', false);
  assert.equal(s.f.run('DohManager.applyActive({})'), true);
  s.page.aboutToDisappear();
  assert.deepEqual(s.events.filter(event => event[0] === 'dns').map(event => event[1]), [2, 1, 0]);
});


// Break: hidden/shown reuses the previous shared grant or lends retired callback
// authority to the new mount; disposed shown/retry callbacks can revive Web.
test('hidden shared Web releases its lease and resumes through a fresh gate without reviving retired callbacks', async () => {
  let hidden, shown;
  const s = fixture('web', { url: 'https://linux.do/first?q=1#top',
    onHiddenReady: handler => { hidden = handler; }, onShownReady: handler => { shown = handler; } });
  const revoke = s.publish(); assert.deepEqual(s.events, [], 'native authority does not mount Web');
  s.page.aboutToAppear(); const old = s.render(); assert.ok(old); assert.deepEqual(effects(s, 'delete'), []);
  old.props.onNavigationEntryCommitted({ url: 'https://linux.do/second?q=2#next', isMainFrame: true });
  hidden(); hidden(); assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
  assert.equal(effects(s, 'stop').length, 1); revoke();
  const deletesBeforeShown = s.events.length;
  shown(); const current = s.render(); assert.ok(current);
  assert.equal(current.args[0].src, 'https://linux.do/second?q=2#next');
  assert.deepEqual(effects(s, 'delete'), [
    ['delete', 'https://linux.do/', '_t=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/', false, true],
    ['delete', 'https://linux.do/', '_forum_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/', false, true]
  ]);
  const resumed = s.events.slice(deletesBeforeShown);
  const dnsIndex = resumed.findIndex(event => event[0] === 'dns');
  const privacyIndex = resumed.findIndex(event => event[0] === 'third-party');
  const deleteIndices = resumed.flatMap((event, index) => event[0] === 'delete' ? [index] : []);
  const mountIndex = resumed.findIndex(event => event[0] === 'mount');
  assert.ok(dnsIndex >= 0, 'shown must reapply strict DoH, not compare a missing event as -1');
  assert.deepEqual(resumed[dnsIndex], ['dns', 2, edge]);
  assert.deepEqual(resumed[privacyIndex], ['third-party', false]);
  assert.deepEqual(deleteIndices.map(index => resumed[index]), [
    ['delete', 'https://linux.do/', '_t=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/', false, true],
    ['delete', 'https://linux.do/', '_forum_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/', false, true]
  ]);
  const order = [dnsIndex, privacyIndex, ...deleteIndices, mountIndex];
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])),
    'shown must apply strict DoH, restrict privacy, delete both fixed cookies, then mount');
  const before = [...s.events], address = s.page.currentAddress, title = s.page.displayTitle;
  old.props.onPageBegin({ url: 'https://retired.example.test/' }); old.props.onPageEnd();
  old.props.onNavigationEntryCommitted({ url: 'https://retired.example.test/', isMainFrame: true });
  old.props.onTitleReceive({ title: 'retired title' }); old.props.onProgressChange({ newProgress: 99 });
  old.props.onErrorReceive(networkError('https://retired.example.test/', -105));
  old.props.onWindowNew({ targetUrl: 'https://retired.example.test/',
    handler: { setWebController: value => s.events.push(['retired-window', value]) } });
  assert.equal(old.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://linux.do/' }), true);
  assert.equal(old.props.onLoadIntercept({ data: { isMainFrame: () => false,
    getRequestUrl: () => 'https://linux.do/' } }), true);
  await settle(); assert.deepEqual(s.events, before);
  assert.equal(s.page.currentAddress, address); assert.equal(s.page.displayTitle, title);
  assert.equal(s.page.progress, 0); assert.equal(s.page.hasError, false);
  current.props.onTitleReceive({ title: 'current title' }); assert.equal(s.page.displayTitle, 'current title');
  s.page.aboutToDisappear();
  const disposed = [...s.events]; shown(); s.page.prepareWeb(); s.page.reload(); s.page.tryAutomaticDns();
  assert.equal(s.render(), undefined); assert.deepEqual(s.events, disposed);
  assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true, false, true]);
  assert.equal(effects(s, 'stop').length, 2); assert.equal(effects(s, 'system-browser').length, 0);
});

// Break: a private SDK setup failure is treated as success, or failed/repeated
// cleanup damages the shared cookie jar instead of only incognito storage.
test('failed private Web setup blocks mount, balances the real privacy lease and never scrubs shared credentials', () => {
  const s = scenario(), jar = [...s.jar]; s.errors.private = true;
  s.page.aboutToAppear(); assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
  assert.deepEqual(effects(s, 'delete'), []); assert.deepEqual([...s.jar], jar);
  assert.equal(effects(s, 'load').length, 0);
  s.errors.private = false; s.button('重试').props.onClick(); assert.ok(s.render());
  s.page.aboutToDisappear(); s.page.aboutToDisappear();
  assert.deepEqual(effects(s, 'clear'), [['clear', true], ['clear', true], ['clear', true]]);
  assert.deepEqual(effects(s, 'clear-storage'), [['clear-storage', true], ['clear-storage', true]]);
  assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true, false, true]);
  assert.deepEqual(effects(s, 'delete'), []); assert.deepEqual([...s.jar], jar);
});


// Break: shown bypasses a failed SDK strict-DNS application, performs cookie
// work anyway, or silently remounts instead of waiting for an explicit retry.
test('shown-time strict SDK DNS failure blocks shared Web until an explicit successful retry', async () => {
  let hidden, shown;
  const address = 'https://linux.do/first?q=1#top';
  const s = fixture('web', { url: address,
    onHiddenReady: handler => { hidden = handler; }, onShownReady: handler => { shown = handler; } });
  const jar = [...s.jar], settings = [...s.store];
  const revoke = s.publish(); assert.deepEqual(s.events, []);
  s.page.aboutToAppear(); assert.ok(s.render()); assert.deepEqual(effects(s, 'delete'), []);
  hidden(); revoke(); assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
  const beforeShown = s.events.length;
  s.errors.dns = true; shown();
  assert.equal(s.render(), undefined); assert.equal(s.page.hasError, true);
  assert.deepEqual(s.events.slice(beforeShown), [['dns', 2, edge]],
    'failed shown-time DoH must precede and block all privacy, credential and mount work');
  assert.deepEqual([...s.jar], jar); assert.equal(s.config.thirdParty, true);
  const retry = s.button('重试'); assert.ok(retry, 'the real error UI offers an explicit retry');
  s.errors.dns = false;
  const failed = [...s.events];
  await settle(); s.runTimeouts(); shown();
  assert.equal(s.render(), undefined); assert.deepEqual(s.events, failed,
    'clearing the SDK error or a repeated shown notification must not implicitly retry');
  assert.deepEqual([...s.jar], jar); assert.deepEqual([...s.store], settings);
  retry.props.onClick(); const current = s.render(); assert.ok(current);
  assert.equal(current.args[0].src, address); assert.equal(current.args[0].incognitoMode, false);
  assert.equal(s.page.hasError, false); assert.equal(s.config.thirdParty, false);
  assert.deepEqual(s.events.slice(failed.length).filter(event =>
    ['dns', 'third-party', 'delete', 'mount'].includes(event[0])), [
    ['dns', 2, edge], ['third-party', false],
    ['delete', 'https://linux.do/', '_t=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/', false, true],
    ['delete', 'https://linux.do/', '_forum_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/', false, true],
    ['mount', address, false]
  ]);
  assert.deepEqual([...s.jar], [['cf_clearance', 'existing-clearance'], ['preference', 'keep']]);
  assert.deepEqual([...s.store], settings, 'strict settings are not downgraded by the retry');
  assert.deepEqual(s.events.filter(event => ['read', 'load', 'system-browser'].includes(event[0])), []);
  s.page.aboutToDisappear(); s.page.aboutToDisappear();
  assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true, false, true]);
  assert.equal(effects(s, 'stop').length, 2); assert.equal(effects(s, 'delete').length, 2);
  assert.equal(s.config.thirdParty, true);
});

test('distinct padded title renders verbatim before and after redirect; only comparison is normalized', () => {
  const s = scenario(); s.page.aboutToAppear(); const web = s.render();
  const title = '  Article title  ';
  for (const host of ['example.test', 'new.example.test']) {
    if (host === 'new.example.test') web.props.onNavigationEntryCommitted({ url: `https://${host}/`, isMainFrame: true });
    web.props.onTitleReceive({ title }); assert.equal(s.page.displayTitle, title); checkHeader(s, [title, host]);
    const match = `  ${host.toUpperCase()}  `;
    web.props.onTitleReceive({ title: match }); assert.equal(s.page.displayTitle, match); checkHeader(s, [host]);
  }
  s.page.aboutToDisappear();
});

for (const stale of [false, true]) test(`failed shown retry retains last committed target and original partition, stale error=${stale}`, () => {
  let hidden, shown;
  const s = fixture('web', { url: other, onHiddenReady: h => { hidden = h; }, onShownReady: h => { shown = h; } });
  s.page.aboutToAppear(); const web = s.render();
  if (stale) web.props.onErrorReceive(networkError('https://old.example.test/error', -105));
  const target = 'https://credit.linux.do/article?q=2%26x#resume';
  web.props.onNavigationEntryCommitted({ url: target, isMainFrame: true });
  assert.equal(s.page.currentAddress, target);
  hidden(); s.errors.dns = true; shown(); assert.equal(s.render(), undefined);
  s.errors.dns = false; shown(); assert.equal(s.render(), undefined);
  s.button('重试').props.onClick(); const current = s.render();
  assert.equal(current.args[0].src, target); assert.equal(current.args[0].incognitoMode, true);
  assert.deepEqual(effects(s, 'mount'), [['mount', other, true], ['mount', target, true]]);
  assert.deepEqual(s.events.filter(e => ['refresh', 'load', 'post', 'delete', 'system-browser'].includes(e[0])), []);
  s.page.aboutToDisappear();
});
