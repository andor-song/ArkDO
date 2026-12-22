import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';

function rootFixture() {
  const f = uiFixture({ TAB_CATEGORY: 0, SiteCapabilities: { ecosystemSites: true },
    AppConstants: { HOST: 'linux.do' }, LOG_TAG: '[Test]', describePushNotificationRoute: () => 'test', Log: { i() {} } });
  f.load('services/site/SiteUrl'); f.load('services/site/ForumProvider'); f.load('navigation/AppRoutes');
  const source = readEts('views/pages/RootTabPage');
  const Page = f.run(`class Root { ${lower(method(source, 'NavDestinationBuilder'))}
    ${['redirectPushRouteToItsForum', 'handlePushNotificationRoute', 'openWebPage'].map(x => method(source, x)).join('\n')}
  }; Root`);
  for (const name of ['SettingsPage', 'ForumsPage', 'SitesPage', 'NexusSitePage', 'WebViewPage']) f.context[name] = f.component(name);
  const routes = [], rejected = [], switches = [];
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  f.context.PushNotificationNavigationEventBus = { clearPending: id => rejected.push(id) };
  f.context.ForumPrefs = { getForums: () => [{ id: 'old', baseUrl: 'https://meta.discourse.org' }] };
  f.context.CurrentSite = { switchTo: (...args) => switches.push(args) };
  f.context.NexusSitePolicy = { useNative: () => true };
  f.context.LinkRouter = { resolve: url => ({ kind: 'topic', topicId: 42, url }) };
  f.context.LinkTargetKind = { TOPIC: 'topic' };
  const opened = [];
  const page = Object.assign(new Page(), { navPathStack: { pushPath: x => routes.push(x) }, hostContext: () => ({}),
    popNavigation() {}, showToast() {}, selectTopicFromMaster: (...args) => opened.push(args), markPushNotificationRead() {} });
  return { ...f, page, routes, opened, rejected, switches };
}

test('Index always mounts the Linux root even if old storage mirrors are stale', () => {
  const f = uiFixture();
  for (const name of ['RootTabPage', 'SiteForumRoot', 'ForumOnboardingPage']) f.context[name] = f.component(name);
  f.load('services/site/ForumProvider'); f.load('services/site/SiteUrl');
  const Page = f.run(`class Index { ${lower(method(readEts('pages/Index'), 'build'))} }; Index`);
  for (const activeForumUrl of ['', 'https://www.tangpt.top', 'https://linux.do']) {
    f.nodes.length = 0; Object.assign(new Page(), { activeForumUrl }).build();
    assert.deepEqual(f.nodes.filter(n => n.name.endsWith('Page') || n.name === 'SiteForumRoot').map(n => n.name), ['RootTabPage']);
  }
});
test('release settings builder has no forum switch or ecosystem site action', () => {
  const f = uiFixture({ SiteCapabilities: { ecosystemSites: true, lotteryTopics: true } });
  const Page = f.run(`class Settings { ${lower(method(readEts('views/pages/SettingsPage'), 'SettingsContent'))} }; Settings`);
  const calls = [], labels = [];
  const page = new Proxy(new Page(), { get: (target, key) => key in target ? target[key] :
    key === 'SettingCell' ? (_icon, label) => labels.push(label) : () => calls.push(key) });
  page.siteReader = false; page.fabGlassEnabled = false; page.SettingsContent();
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
    f.nodes.length = 0; f.page.NavDestinationBuilder(f.run(`AppRouteName.${name.toUpperCase()}`), {});
    assert.equal(f.nodes.some(n => ['ForumsPage', 'SitesPage'].includes(n.name)), false);
  }
  f.page.NavDestinationBuilder(f.run('AppRouteName.SETTINGS'), {});
  const settings = f.nodes.find(n => n.name === 'SettingsPage'); assert.ok(settings);
  assert.equal(settings.args[0].onOpenForums, undefined); assert.equal(settings.args[0].onOpenSites, undefined);
});
test('ordinary web links stay available and a legacy native site flag never mounts its reader', () => {
  const f = rootFixture();
  f.page.openWebPage('https://example.test/article', '文章');
  const route = f.routes[0]; f.page.NavDestinationBuilder(route.name, { ...route.param, siteId: 'old', native: true });
  assert.ok(f.nodes.some(n => n.name === 'WebViewPage' && n.args[0].url === 'https://example.test/article'));
  assert.equal(f.nodes.some(n => n.name === 'NexusSitePage'), false);
});
test('old foreign push cannot switch site or open the same numeric topic on Linux.DO', () => {
  const f = rootFixture();
  for (const siteHost of ['meta.discourse.org', 'linux.do.evil.test', '']) {
    f.page.handlePushNotificationRoute({ id: siteHost || 'missing', siteHost, url: 'https://meta.discourse.org/t/42' });
  }
  assert.deepEqual(f.switches, []); assert.deepEqual(f.opened, []); assert.equal(f.rejected.length, 3);
  f.page.handlePushNotificationRoute({ id: 'linux', siteHost: 'linux.do', url: 'https://linux.do/t/42' });
  assert.equal(f.opened.length, 1);
});
