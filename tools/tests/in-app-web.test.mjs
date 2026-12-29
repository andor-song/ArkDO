import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const edge = 'https://edge.47258.xyz/linuxdo';
const other = 'https://example.test/first?q=1#top';
const scenario = (address = other) => {
  const events = [], persisted = new Map([['doh_enabled', true], ['doh_active_id', 'builtin-edge']]);
  const errors = { engine: false, dns: false, store: false };
  const store = { getSync: (key, fallback) => persisted.get(key) ?? fallback };
  const webview = { SecureDnsMode: { OFF: 0, AUTO: 1, SECURE_ONLY: 2 }, WebviewController: {
    initializeWebEngine() { events.push('engine'); if (errors.engine) throw Error('engine'); },
    setHttpDns(mode, config) { events.push(['dns', mode, config]); if (errors.dns) throw Error('dns'); }
  } };
  const f = uiFixture({ webview, Log: { i() {}, e() {} }, LOG_TAG: '', MixedMode: { Compatible: 1 },
    ProgressType: { Linear: 1 }, CacheMode: { Default: 0 }, TextAlign: { Center: 1 }, AppConstants: { BASE_URL: 'https://linux.do', HOST: 'linux.do' }, LINUX_DO_HOST: 'linux.do',
    url: { URL: { parseURL: address => new URL(address) } },
    preferences: { getPreferencesSync: () => { if (errors.store) throw Error('store'); return store; } },
    friendlyWebLoadFailure: code => `failure ${code}`, immersiveTitleBarBottomOffset: () => 48,
    WebSessionManager: {
      beginPrivateSession() { events.push('begin-private'); return true; },
      endPrivateSession() { events.push('end-private'); },
      restrictThirdPartyCookies() { events.push('restrict-cookies'); return true; },
      restoreCookieAccess() { events.push('restore-cookies'); },
      applyUserAgent() {}, saveCookies() { events.push('save-cookies'); }
    }
  });
  for (const path of ['content/WebAddress', 'network/PublicDnsPolicy', 'network/DohProfiles', 'network/DohManager']) {
    f.load(`services/${path}`);
  }
  persisted.set('doh_servers', f.run('JSON.stringify(DohProfiles.builtinServers())'));
  const source = readEts('views/pages/WebViewPage');
  const names = ['aboutToAppear', 'aboutToDisappear', 'build', 'WebContent', 'ErrorView', 'prepareWeb', 'context',
    'updateAddress', 'allowNavigation', 'openNewWindow', 'handleErrorReceive', 'reload', 'tryAutomaticDns',
    'restoreDns', 'consumeBack', 'loadAddress', 'showLoadError'];
  const Page = f.run(`class Page {${names.map(name => lower(method(source, name))).join('\n')}}; Page`);
  for (const name of ['Web', 'Progress']) f.context[name] = f.component(name);
  let history = 2;
  const page = Object.assign(new Page(), { url: address, pageTitle: '', progress: 0, isLoading: false, hasError: false,
    dnsOwner: {}, onBackReady() {}, onHiddenReady() {}, onOpenDoh() { events.push('settings'); },
    WebTitleBarOverlay() {}, accent: {}, getUIContext: () => ({ getHostContext: () => ({}) }),
    resourceDiagnostics: { beginNavigation() {}, failure: () => '', resource: () => '' },
    controller: { loadUrl: value => events.push(['load', value]), refresh: () => events.push('refresh'),
      stop: () => events.push('stop'), accessBackward: () => history > 0, backward: () => { history--; } }
  });
  const render = () => { f.nodes.length = 0; page.build(); return f.nodes.find(node => node.name === 'Web'); };
  return { f, events, errors, persisted, page, render };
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
  assert.equal(events.at(-1), 'settings');
  errors[failedStep] = false;
  page.reload();
  const web = render();
  assert.equal(web.args[0].src, other);
  assert.deepEqual(events.slice(-3), [['dns', 2, edge], 'restrict-cookies', 'begin-private']);
});

test('only the Linux.DO and named community hosts use the shared web session', () => {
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
    assert.equal(s.events.includes('save-cookies'), !privateSession);
  }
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
  assert.deepEqual(s.events.slice(-2), ['stop', ['dns', 2, edge]]);
  assert.deepEqual([...s.persisted.entries()], storage);
  const count = s.events.length;
  s.page.restoreDns();
  assert.equal(s.events.length, count);
});


test('private web destinations release their session once while trusted pages keep their session', () => {
  for (const [address, expectedEnds] of [[other, 1], ['https://credit.linux.do/', 0]]) {
    const s = scenario(address);
    s.page.aboutToAppear();
    s.page.aboutToDisappear();
    s.page.aboutToDisappear();
    assert.equal(s.events.filter(event => event === 'end-private').length, expectedEnds);
    assert.equal(s.events.filter(event => event === 'restore-cookies').length, 1);
  }
});

test('the last private destination clears temporary cookies and web storage', () => {
  const resets = [];
  const f = uiFixture({ Log: { e() {} }, webview: { WebCookieManager: {
    clearAllCookiesSync: incognito => resets.push(['cookies', incognito])
  }, WebStorage: { deleteAllData: incognito => resets.push(['storage', incognito]) } } });
  f.load('services/web/WebSessionManager');
  assert.equal(f.run('WebSessionManager.beginPrivateSession()'), true);
  assert.equal(f.run('WebSessionManager.beginPrivateSession()'), true);
  assert.deepEqual(resets, [['cookies', true], ['storage', true]]);
  f.run('WebSessionManager.endPrivateSession()');
  assert.deepEqual(resets, [['cookies', true], ['storage', true]]);
  f.run('WebSessionManager.endPrivateSession(); WebSessionManager.endPrivateSession()');
  assert.deepEqual(resets, [['cookies', true], ['storage', true], ['cookies', true], ['storage', true]]);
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
