import test from 'node:test';
import assert from 'node:assert/strict';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

function fixture() {
  const paths = [], notices = [];
  const f = uiFixture({
    AppConstants: { BASE_URL: 'https://linux.do' }, LinuxDoConstants: { CREDIT_BASE_URL: 'https://credit.linux.do' },
    NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } },
    PushNotificationNavigationEventBus: { clearPending() {} }, describePushNotificationRoute: () => '',
    Log: { i() {} }, LOG_TAG: '', url: { URL: { parseURL: address => new URL(address) } }
  });
  for (const file of ['services/credit/RedEnvelopeLink', 'services/content/WebAddress', 'services/content/LinkRouter', 'navigation/AppRoutes']) f.load(file);
  return { f, paths, notices, router: f.run('LinkRouter') };
}

test('local references and protocol-relative links resolve without changing the destination host', () => {
  const { router } = fixture();
  assert.equal(router.resolve('/t/42/7?x').postNumber, 7);
  assert.equal(router.resolve('//LINUX.DO/u/a/summary').username, 'a');
  assert.equal(router.resolve('/uploads/a.pdf').url, 'https://linux.do/uploads/a.pdf');
  assert.equal(router.resolve('/unknown?q=1#part').url, 'https://linux.do/unknown?q=1#part');
  assert.equal(router.resolve('//credit.linux.do/redenvelope/82').redEnvelopeId, '82');
  for (const link of ['//linux.do.example/u/b', '//linux.do@other.test/t/12', '/u/a/preferences',
    '/u/a/follow', '/u/a/follow/followers?offset=5', '/u/a/follow/following#row',
    '/u/a/follow/favorites', '/u/a/follow/following/more', 'https://example.test/u/a/follow/followers',
    '/u/a/activity/bookmarks', '/u/a/activity/topics?order=likes', '/u/password-reset/abc',
    '/u/..', '/u/%2Fa', '/t/42/7/unrecognized', '/t/999999999999999999999', '/t/42/0']) {
    assert.equal(router.resolve(link).kind, 'web', link);
  }
  for (const bad of ['javascript:alert(1)', '///other.test/u/a', '/\\other.test/t/1', '/u/ab\ncd', 'https://user:pass@linux.do/t/42', '/t/42\n']) {
    assert.equal(router.resolve(bad).url, '', bad);
  }
});

for (const entry of ['body', 'search', 'push']) test(`${entry}: native user sections stay on the originating stack`, () => {
  const { f, paths, notices } = fixture();
  f.load('navigation/UserSectionRoute');
  const source = readEts(entry === 'search' ? 'views/components/SearchFlow' : 'views/pages/RootTabPage');
  const methods = entry === 'push' ? ['handlePushNotificationRoute', 'redirectPushRouteToItsForum'] : ['handleOpenLink'];
  const Page = f.run(`class Page { ${methods.map(name => method(source, name)).join('\n')} }; Page`);
  const page = Object.assign(new Page(), { navPathStack: { pushPath: x => paths.push(x) }, showToast: s => notices.push(s) });
  const open = url => entry === 'push' ? page.handlePushNotificationRoute({ siteHost: 'linux.do', url }) : page.handleOpenLink(url);
  for (const [suffix, filter] of [['activity', '4,5'], ['activity/topics', '4'], ['activity/replies', '5'], ['activity/likes-given', '1']]) {
    open('https://linux.do/u/%61lice/' + suffix + '/');
    const { name, param } = paths.pop();
    assert.equal(name, 'activity'); assert.equal(param.username, 'alice'); assert.equal(param.filter, filter);
  }
  for (const [kind, label] of [['followers', '粉丝'], ['following', '关注']]) {
    open('https://linux.do/u/%61lice/follow/' + kind + '/');
    const { name, param } = paths.pop();
    assert.equal(name, 'followList'); assert.equal(param.username, 'alice');
    assert.equal(param.kind, kind); assert.equal(param.title, 'alice 的' + label);
  }
  open('https://linux.do/u/bob/badges');
  assert.equal(paths[0].name, 'badges'); assert.equal(paths[0].param.username, 'bob');
  if (entry === 'push') {
    open('http://linux.do/u/bob/badges'); open('https://linux.do.other/u/bob/badges');
    assert.equal(notices.length, 2); assert.equal(paths.length, 1);
  }
});


test('search opens web links on its own stack and delegates attachments', () => {
  const { f, paths } = fixture();
  const source = readEts('views/components/SearchFlow');
  const Search = f.run(`class Search { ${method(source, 'handleOpenLink')} ${method(source, 'openWebPage')} }; Search`);
  const downloads = [];
  const page = Object.assign(new Search(), {
    navPathStack: { pushPath: route => paths.push(route) }, onOpenLink: address => downloads.push(address)
  });
  const addresses = ['//example.test/a?b#c', '/unknown?key=value', 'https://hb.lafi.sh/share?id=3#envelope'];
  for (const address of [...addresses, 'javascript:alert(1)', 'https://user:pass@linux.do/t/42', '/uploads/abc']) {
    page.handleOpenLink(address);
  }
  assert.deepEqual(paths.map(route => [route.name, route.param.url]), [
    ['web', 'https://example.test/a?b#c'], ['web', 'https://linux.do/unknown?key=value'],
    ['web', 'https://hb.lafi.sh/share?id=3#envelope']
  ]);
  assert.deepEqual(downloads, ['/uploads/abc']);
});
