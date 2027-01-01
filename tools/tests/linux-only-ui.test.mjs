import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';

function rootFixture() {
  const f = uiFixture({ TAB_CATEGORY: 0, SiteCapabilities: { ecosystemSites: true },
    AppConstants: { HOST: 'linux.do', BASE_URL: 'https://linux.do' }, LOG_TAG: '[Test]', Log: { i() {} } });
  f.context.url = { URL: { parseURL: address => new URL(address) } };
  f.load('services/content/WebAddress');
  f.load('services/site/SiteUrl'); f.load('navigation/AppRoutes');
  f.load('services/credit/RedEnvelopeLink'); f.load('services/content/LinkRouter');
  f.load('services/session/NativeAccountContext'); f.load('services/session/AppStateEventBus');
  f.run('NativeAccountContext.publish(42, "fixture", () => true)');
  const pushSource = readEts('services/push/PushNotificationNavigation').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  Object.assign(f.context, f.run(`(() => {${pushSource}\nreturn {parsePushNotificationRouteFromParameters, parseArkDoUriToRoute, describePushNotificationRoute, extractRouteFromDiscoursePayload, buildPushClickData};})()`));
  const source = readEts('views/pages/RootTabPage');
  f.run(source.match(/^enum RootSheet \{[\s\S]*?^\}/m)[0]);
  const Page = f.run(`class Root { ${lower(method(source, 'NavDestinationBuilder'))}
    ${['redirectPushRouteToItsForum', 'handlePushNotificationRoute', 'openWebPage', 'selectTopicFromMaster',
      'openTopicDetailById', 'flushTopicRead', 'canPresentRoute', 'topicVisibilityChanged', 'topicOnTop'].map(x => method(source, x)).join('\n')}
  }; Root`);
  for (const name of ['CategoriesPage', 'SettingsPage', 'ForumsPage', 'SitesPage', 'NexusSitePage', 'WebViewPage', 'TopicAudiencePage']) f.context[name] = f.component(name);
  const routes = [], cleared = [], switches = [], external = [], notices = [], dialogs = [];
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  f.context.PushNotificationNavigationEventBus = { clearPending: id => cleared.push(id) };
  f.context.ForumPrefs = { getForums: () => [{ id: 'old', baseUrl: 'https://meta.discourse.org' }] };
  f.context.CurrentSite = { switchTo: (...args) => switches.push(args) };
  f.context.NexusSitePolicy = { useNative: () => true };
  const opened = [], markedRead = [], users = [];
  const context = { openLink: async (url, options) => external.push([url, options.appLinkingOnly]) };
  const page = Object.assign(new Page(), { navPathStack: { pushPath: x => routes.push(x), size: () => routes.length,
    getParamByIndex: index => routes[index]?.param }, hostContext: () => context, activeRoot: true, activeSheet: f.run('RootSheet.NONE'), currentUser: { id: 42 },
    getUIContext: () => ({ showAlertDialog: dialog => dialogs.push(dialog) }),
    popNavigation() {}, showToast: text => notices.push(text),
    selectTopicFromMaster(...args) { opened.push(args); return Page.prototype.selectTopicFromMaster.apply(this, args); },
    markPushNotificationRead: (...args) => markedRead.push(args), openUserProfile: (...args) => users.push(args) });
  function showTopic(route) {
    const count = markedRead.length;
    page.handlePushNotificationRoute(route);
    assert.equal(markedRead.length, count, 'a push is not a display event');
    const { name, param } = routes.at(-1);
    f.nodes.length = 0; page.NavDestinationBuilder(name, param);
    const onShown = f.nodes.find(n => n.name === 'NavDestination').props.onShown;
    onShown(); onShown(); assert.equal(markedRead.length, count + 1);
  }
  return { ...f, page, showTopic, routes, opened, cleared, switches, markedRead, users, ability: context, external, notices, dialogs,
    parsePush: f.context.parsePushNotificationRouteFromParameters, parseUri: f.context.parseArkDoUriToRoute,
    parseDiscourse: f.context.extractRouteFromDiscoursePayload, buildClick: f.context.buildPushClickData };
}

test('Index always mounts the Linux root even if old storage mirrors are stale', () => {
  const f = uiFixture();
  for (const name of ['RootTabPage', 'SiteForumRoot', 'ForumOnboardingPage']) f.context[name] = f.component(name);
  f.load('services/site/SiteUrl');
  const Page = f.run(`class Index { ${lower(method(readEts('pages/Index'), 'build'))} }; Index`);
  for (const activeForumUrl of ['', 'https://www.tangpt.top', 'https://linux.do']) {
    f.nodes.length = 0; Object.assign(new Page(), { activeForumUrl }).build();
    assert.deepEqual(f.nodes.filter(n => n.name.endsWith('Page') || n.name === 'SiteForumRoot').map(n => n.name), ['RootTabPage']);
  }
});
test('release settings builder has no forum switch or ecosystem site action', () => {
  const f = uiFixture({ SiteCapabilities: { ecosystemSites: true, lotteryTopics: true } });
  f.load('common/constants/AppConstants'); f.load('common/theme/Metrics');
  const Page = f.run(`class Settings { ${lower(method(readEts('views/pages/SettingsPage'), 'SettingsContent'))} }; Settings`);
  const calls = [], labels = [];
  const page = new Proxy(new Page(), { get: (target, key) => key in target ? target[key] :
    key === 'SettingCell' ? ({ label }) => labels.push(label) : () => calls.push(key) });
  page.accent = { color: '#123456' }; page.siteReader = false; page.fabGlassEnabled = false; page.SettingsContent();
  const address = f.nodes.filter(n => n.name === 'Text' && n.args[0] === '论坛地址');
  assert.equal(address.length, 1);
  const row = address[0].parent;
  assert.equal(row.name, 'Row');
  const children = f.nodes.filter(n => n.parent === row);
  assert.deepEqual(children.filter(n => n.name === 'Text').map(n => n.args[0]), ['论坛地址', 'linux.do']);
  assert.equal(children.some(n => n.name === 'Button' || n.args[0] === 'sys.symbol.chevron_right'), false);
  for (const node of [row, ...children]) assert.equal(node.props.onClick, undefined);
  assert.equal(calls.includes('ForumCell'), false);
  assert.equal(labels.includes('我的站点'), false);
  assert.ok(labels.includes('通知')); assert.ok(labels.includes('网络与连接')); assert.ok(calls.includes('AboutGroup'));
});
test('category drawer keeps filters and confirmation but never consumes saved ecosystem sites', () => {
  const f = uiFixture({ TAB_CATEGORY: 0, SiteCapabilities: { ecosystemSites: true } });
  const Page = f.run(`class Drawer { ${lower(method(readEts('views/components/CategoryDrawer'), 'build'))} }; Drawer`);
  const calls = [];
  const page = new Proxy(new Page(), { get: (target, key) => key in target ? target[key] : () => calls.push(key) });
  Object.assign(page, { panelMode: true, isLoggedIn: true, activeTab: 0, sitesEntryEnabled: true }); page.build();
  assert.equal(calls.includes('SitesSection'), false);
  for (const name of ['FilterSection', 'CategoryTab', 'ConfirmBar']) assert.ok(calls.includes(name));
});
test('saved forum and site routes are not mounted by the release navigation builder', () => {
  const f = rootFixture();
  for (const name of ['Forums', 'Sites']) {
    assert.equal(f.run(`AppRouteName.${name.toUpperCase()}`), undefined);
    f.nodes.length = 0; f.page.NavDestinationBuilder(name.toLowerCase(), {});
    assert.equal(f.nodes.some(n => ['ForumsPage', 'SitesPage'].includes(n.name)), false);
  }
  f.page.NavDestinationBuilder(f.run('AppRouteName.SETTINGS'), {});
  const settings = f.nodes.find(n => n.name === 'SettingsPage'); assert.ok(settings);
  assert.equal(settings.args[0].onOpenForums, undefined); assert.equal(settings.args[0].onOpenSites, undefined);
});
test('web links push into the main stack and preserve the full destination', () => {
  const f = rootFixture();
  for (const [input, expected] of [
    ['/latest?q=1#top', 'https://linux.do/latest?q=1#top'],
    ['//example.test/a?b#c', 'https://example.test/a?b#c'],
    ['https://credit.linux.do/trade', 'https://credit.linux.do/trade'],
    ['https://hb.unsnow.org/redpacket/2', 'https://hb.unsnow.org/redpacket/2']
  ]) {
    f.page.openWebPage(input, '文章');
    const { name, param } = f.routes.at(-1);
    assert.equal(name, 'web');
    assert.equal(param.url, expected);
    assert.equal(param.title, '文章');
  }
  assert.deepEqual(f.external, []);
});

test('unsafe and credentialed addresses never enter the main stack', () => {
  const f = rootFixture();
  for (const address of ['javascript:alert(1)', 'data:text/html,test', 'file:///tmp/test',
    'https:///example.test/x', 'https://linux.do@evil.test/x', 'https://user:pass@linux.do/t/42',
    'https://@example.test/x', 'https://example.test\\@linux.do/', 'https://%6cinux.do/t/42',
    'https://example.test/x\ny', 'https://example.test:99999/', 'https://:443/']) {
    f.page.openWebPage(address);
  }
  assert.deepEqual(f.external, []);
  assert.deepEqual(f.routes, []);
});
test('old foreign push cannot switch site or open the same numeric topic on Linux.DO', () => {
  const f = rootFixture();
  for (const siteHost of ['meta.discourse.org', 'linux.do.evil.test', '']) {
    f.page.handlePushNotificationRoute({ id: siteHost || 'missing', siteHost, url: 'https://meta.discourse.org/t/42' });
  }
  assert.deepEqual(f.switches, []); assert.deepEqual(f.opened, []); assert.equal(f.cleared.length, 3);
  f.page.handlePushNotificationRoute({ id: 'linux', siteHost: 'linux.do', url: 'https://linux.do/t/42' });
  assert.equal(f.opened.length, 1);
});

for (const wrapper of ['data', 'arkdo_push_data', 'pushData', 'notificationData']) {
  for (const encoded of [false, true]) {
    for (const declaration of ['outer', 'inner']) {
      test(`foreign ${wrapper} ${encoded ? 'JSON' : 'object'} push preserves the ${declaration} host through the real parser and root`, () => {
        const f = rootFixture(), data = { arkdo_url: '/t/42' };
        if (declaration === 'inner') data.arkdo_site_host = 'meta.discourse.org';
        const parameters = { [wrapper]: encoded ? JSON.stringify(data) : data };
        if (declaration === 'outer') parameters.arkdo_site_host = 'meta.discourse.org';
        const route = f.parsePush(parameters);
        if (route) { f.page.handlePushNotificationRoute(route); assert.deepEqual(f.cleared, [route.id]); }
        assert.deepEqual(f.opened, [], 'foreign topic IDs must not be reinterpreted on Linux.DO');
        assert.deepEqual(f.routes, []); assert.deepEqual(f.switches, []); assert.deepEqual(f.markedRead, []);
      });
    }
  }
}

test('conflicting outer and inner push host declarations fail closed in either direction', () => {
  for (const [outer, inner] of [['linux.do', 'meta.discourse.org'], ['meta.discourse.org', 'linux.do']]) {
    for (const wrapper of ['data', 'arkdo_push_data', 'pushData', 'notificationData']) {
      for (const encoded of [false, true]) {
        const f = rootFixture(), data = { arkdo_url: '/t/42', arkdo_site_host: inner };
        const route = f.parsePush({ arkdo_site_host: outer, [wrapper]: encoded ? JSON.stringify(data) : data });
        if (route) f.page.handlePushNotificationRoute(route);
        assert.deepEqual(f.opened, []); assert.deepEqual(f.routes, []); assert.deepEqual(f.markedRead, []);
      }
    }
  }
});

test('raw URL wrapper data also retains its outer foreign declaration', () => {
  const f = rootFixture();
  for (const wrapper of ['data', 'arkdo_push_data', 'pushData', 'notificationData']) {
    const route = f.parsePush({ arkdo_site_host: 'meta.discourse.org', [wrapper]: 'https://linux.do/t/42' });
    if (route) f.page.handlePushNotificationRoute(route);
  }
  assert.deepEqual(f.opened, []); assert.deepEqual(f.routes, []); assert.deepEqual(f.markedRead, []);
});

test('release push boundary rejects non-HTTPS and non-exact origins even when siteHost claims Linux.DO', () => {
  const f = rootFixture();
  for (const url of ['http://linux.do/t/42', 'http://linux.do/latest', 'https://meta.discourse.org/t/42',
    'https://linux.do.evil.test/latest', 'https://linux.do:8443/latest', 'https://linux.do@evil.test/latest', '//linux.do/t/42']) {
    f.page.handlePushNotificationRoute({ id: url, siteHost: 'linux.do', url });
  }
  assert.deepEqual(f.opened, []); assert.deepEqual(f.routes, []); assert.deepEqual(f.markedRead, []);
});

test('parsed direct, nested, Discourse base and browse HTTP routes cannot open native topics or Web pages', () => {
  const f = rootFixture();
  for (const path of ['/t/42', '/latest']) {
    const url = `http://linux.do${path}`;
    for (const route of [f.parsePush({ arkdo_url: url }), f.parsePush({ data: JSON.stringify({ url }) }),
      f.parseDiscourse({ url: path, base_url: 'http://linux.do' }), f.parseUri(`arkdo://browse?url=${encodeURIComponent(url)}`)]) {
      if (route) f.page.handlePushNotificationRoute(route);
    }
  }
  assert.deepEqual(f.opened, []); assert.deepEqual(f.routes, []); assert.deepEqual(f.markedRead, []);
});

test('Linux HTTPS legacy wrappers, raw URL data and native deep links still reach the real root', () => {
  const f = rootFixture();
  const inputs = [{ arkdo_url: '/t/42' }, { url: '/t/42' }, { data: f.buildClick('/t/42', '标题') },
    { arkdo_site_host: 'LINUX.DO', data: JSON.stringify({ arkdo_url: '/t/42', arkdo_site_host: 'linux.do' }) }];
  for (const wrapper of ['data', 'arkdo_push_data', 'pushData', 'notificationData']) {
    inputs.push({ [wrapper]: 'https://linux.do/t/42' });
    for (const encoded of [false, true]) {
      const data = { url: '/t/42', arkdo_site_host: 'linux.do' };
      inputs.push({ [wrapper]: encoded ? JSON.stringify(data) : data });
    }
  }
  for (const input of inputs) { const route = f.parsePush(input); assert.ok(route); f.showTopic(route); }
  for (const uri of ['arkdo://t/42/3', 'arkdo://linux.do/t/42', 'arkdo://browse?url=https%3A%2F%2Flinux.do%2Ft%2F42']) {
    const route = f.parseUri(uri); assert.ok(route); f.showTopic(route);
  }
  assert.equal(f.opened.length, inputs.length + 3); assert.equal(f.markedRead.length, f.opened.length); assert.deepEqual(f.switches, []);
  assert.equal(f.cleared.length, f.opened.length); assert.equal(f.opened.at(-3)[3], 3);
});

test('Discourse payload retains title and floor and unsupported Linux deep links require a tap to open inside the app', () => {
  const f = rootFixture(), route = f.parseDiscourse({ url: '/t/42/7', title: '原始标题', base_url: 'https://linux.do' });
  assert.ok(route); f.showTopic(route);
  assert.deepEqual(f.opened, [[42, undefined, '原始标题', 7, true]]); assert.deepEqual(f.markedRead, [[42, 7]]);
  f.page.handlePushNotificationRoute(f.parseUri('arkdo://u/alice'));
  assert.deepEqual(f.users, [['alice', '', '', 0]]);
  f.page.handlePushNotificationRoute(f.parseUri(`arkdo://browse?url=${encodeURIComponent('https://linux.do/latest')}`));
  assert.deepEqual(f.routes.map(row => row.name), ['topicDetail']); assert.deepEqual(f.external, []); assert.equal(f.cleared.length, 3);
  assert.equal(f.dialogs.length, 1);
  f.dialogs[0].secondaryButton.action();
  assert.deepEqual(f.external, []);
  assert.equal(f.routes.at(-1).name, 'web');
  assert.equal(f.routes.at(-1).param.url, 'https://linux.do/latest');
});

test('real topic routing does not mistake a slugless topic ID for a slug and its floor for the topic', () => {
  const f = rootFixture(), router = f.run('LinkRouter');
  for (const path of ['/t/42/7', '/t/hello/42/7', '/t/2026-release/42/7']) {
    const target = router.resolve(`https://linux.do${path}`);
    assert.equal(target.kind, 'topic'); assert.equal(target.topicId, 42); assert.equal(target.postNumber, 7);
  }
});
