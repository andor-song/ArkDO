// Run the actual forum preferences, active-site and switch code with an in-memory
// platform store. Recreating the VM models a cold start without retaining statics.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function fixture(persisted = new Map()) {
  const storage = new Map();
  const events = [];
  const device = {};
  let login = true;
  const preferenceStore = {
    getSync: (key, fallback) => persisted.has(key) ? persisted.get(key) : fallback,
    putSync: (key, value) => persisted.set(key, value),
    flush() {}
  };
  const context = vm.createContext({
    Log: { i() {}, e() {} },
    preferences: { getPreferencesSync: () => preferenceStore },
    ACTIVE_FORUM_URL_KEY: 'activeUrl', ACTIVE_FORUM_NAME_KEY: 'activeName', ACTIVE_FORUM_TICK: 'activeTick',
    IMAGE_VIEWER_BACK_TICK_KEY: 'imageBack', SEARCH_OVERLAY_BACK_TICK_KEY: 'searchBack',
    HOME_COMPOSER_BACK_TICK_KEY: 'composerBack',
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value), get: key => storage.get(key) },
    bumpTick: key => storage.set(key, (storage.get(key) ?? 0) + 1),
    LINUX_DO_HOST: 'linux.do',
    AppConstants: { APP_NAME: 'ArkDO', setActiveSite(url, host) { this.BASE_URL = url; this.HOST = host; } },
    CategoryIndex: { clearCache: () => events.push('clear-categories') },
    LoginGate: {
      isLoggedIn: () => login,
      setLoggedIn: value => { login = value; events.push(`login-${value}`); },
      clearUserPrivileges: () => events.push('clear-privileges')
    },
    DohManager: { applyActive: () => events.push('apply-doh') },
    EmojiCatalogService: { onSiteChanged: () => events.push('clear-emoji'),
      ensureLoaded: () => events.push('load-emoji') },
    SessionEventBus: { notifySessionChanged: () => events.push('session-changed') },
    PushNotificationNavigationEventBus: { takePending: () => undefined }
  });
  function load(file, names, optionalNames = []) {
    const source = read(file)
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '');
    const exports = [...names, ...optionalNames.map(name =>
      `${name}: typeof ${name} === 'undefined' ? undefined : ${name}`)];
    const script = stripTypeScriptTypes(`(() => {\n${source}\nreturn { ${exports.join(', ')} };\n})()`, { mode: 'transform' });
    Object.assign(context, vm.runInContext(script, context));
  }
  load('services/site/SiteUrl.ets', ['SiteUrl']);
  load('services/site/ForumProvider.ets', ['ForumProvider']);
  load('services/site/ForumPrefs.ets', ['ForumPrefs', 'FORUM_SUGGESTIONS'], ['getOnboardingForumSuggestions']);
  load('services/site/CurrentSite.ets', ['CurrentSite']);
  load('services/site/SiteSwitchCoordinator.ets', ['SiteSwitchCoordinator']);

  // Exercise the production callback which otherwise belongs to an ArkUI struct.
  const pageSource = read('views/pages/RootTabPage.ets');
  const methods = ['handleSiteChanged', 'handleArkWebReady', 'checkCurrentUser'].map(name => {
    const declaration = new RegExp(`^  private (?:async )?${name}\\(`, 'm').exec(pageSource);
    assert.ok(declaration, `missing production method ${name}`);
    const end = pageSource.indexOf('\n  }', declaration.index);
    assert.ok(end > declaration.index);
    return pageSource.slice(declaration.index, end + 4);
  });
  const page = vm.runInContext(stripTypeScriptTypes(`(() => {
    const LOG_TAG = '[ForumSwitchTest]';
    class RootSwitch { ${methods.join('\n')} }
    return new RootSwitch();
  })()`, { mode: 'transform' }), context);
  const bridge = {
    reloadHost: () => { events.push('reload-host'); return true; },
    stopMessageBus: () => events.push('stop-message-bus'),
    setDownloadContext() {}
  };
  Object.assign(page, {
    bridge, sessionCheckSequence: 5, sessionCheckQueued: true, activeRoot: true, hostReadyEpoch: 0,
    challengeRecovery: { resetForSiteSwitch: () => events.push('reset-challenge') },
    navPathStack: { clear: () => events.push('clear-navigation') },
    hostContext: () => device,
    getUIContext: () => ({ getHostContext: () => device }),
    restoreAuthCookies: async () => {},
    stopNotificationPolling: () => events.push('stop-notifications'),
    stopSessionWatchdog: () => events.push('stop-session-watchdog'),
    stopNetworkRecoveryWatch: () => events.push('stop-network-watch'),
    loadIdentitySnapshot: () => { events.push('load-identity'); return { site: context.CurrentSite.baseUrl }; }
  });
  return { ...context, context, device, storage, persisted, events, page, bridge,
    loggedIn: () => login,
    add: (name, address) => context.ForumPrefs.addForum(device, name, address) };
}

test('known site links select their native provider and normalize to the canonical root', () => {
  const { ForumProvider: provider } = fixture();
  for (const input of ['tangpt.top', 'http://tangpt.top/index.php',
    ' https://www.tangpt.top/ok.php?type=confirmed ', 'https://TANGPT.TOP:443/torrents.php']) {
    const base = provider.normalize(input);
    assert.equal(base, 'https://www.tangpt.top');
    assert.equal(provider.kind(base), 'tangpt');
    assert.equal(provider.home(base), 'https://www.tangpt.top/');
  }
  for (const input of ['52pojie.cn', 'https://www.52pojie.cn/thread-42-2-1.html',
    'http://52pojie.cn/forum.php?mod=forumdisplay&fid=16']) {
    const base = provider.normalize(input);
    assert.equal(base, 'https://www.52pojie.cn');
    assert.equal(provider.kind(base), 'discuz');
    assert.equal(provider.home(base), 'https://www.52pojie.cn/forum.php');
  }
  assert.equal(provider.normalize('https://discuss.example.test/community/'), 'https://discuss.example.test/community');
  assert.equal(provider.kind('https://linux.do'), 'discourse');
});

test('native provider matching does not accept lookalike hosts, userinfo or nonstandard ports', () => {
  const { ForumProvider: provider } = fixture();
  for (const address of ['https://tangpt.top.evil.test', 'https://52pojie.cn.evil.test/forum.php',
    'https://tangpt.top@evil.test', 'https://evil.test/?next=https://www.52pojie.cn',
    'https://user@www.tangpt.top/', 'https://www.52pojie.cn:444/', 'javascript:alert(1)']) {
    assert.equal(provider.kind(address), 'discourse', address);
  }
  assert.equal(provider.normalize(''), '');
  assert.equal(provider.normalize('not-a-domain'), '');
});

test('first-run suggestions prioritize Linux.DO and keep alternate forums behind an explicit expansion', () => {
  const f = fixture();
  assert.equal(typeof f.getOnboardingForumSuggestions, 'function', 'provide first-run suggestion selection');
  const initial = f.getOnboardingForumSuggestions(false);
  assert.deepEqual(plain(initial).map(item => item.baseUrl), ['https://linux.do']);

  const expanded = f.getOnboardingForumSuggestions(true);
  assert.equal(expanded[0].baseUrl, 'https://linux.do');
  assert.equal(plain(expanded).length, plain(f.FORUM_SUGGESTIONS).length);
  assert.deepEqual(plain(expanded).map(item => item.baseUrl),
    plain(f.FORUM_SUGGESTIONS).map(item => item.baseUrl));
});

test('adding alternate known-site URLs deduplicates by canonical host and uses the site display name', () => {
  const f = fixture();
  const tang = f.add('', 'https://tangpt.top/ok.php?type=confirmed');
  const duplicateTang = f.add('duplicate', 'www.tangpt.top');
  const discuz = f.add('', '52pojie.cn/forum-16-1.html');
  const duplicateDiscuz = f.add('duplicate', 'https://www.52pojie.cn');
  assert.equal(tang.name, '不可躺');
  assert.equal(discuz.name, '吾爱破解');
  assert.equal(duplicateTang.id, tang.id);
  assert.equal(duplicateDiscuz.id, discuz.id);
  assert.equal(f.ForumPrefs.getForums(f.device).length, 2);
});

test('legacy saved content URLs are normalized before selecting a root on cold start', () => {
  const persisted = new Map([
    ['native_forums', JSON.stringify([
      { id: 'legacy-tang', name: '不可躺', baseUrl: 'https://tangpt.top/ok.php?type=confirmed' },
      { id: 'legacy-discuz', name: '吾爱破解', baseUrl: 'https://52pojie.cn/thread-42-1-1.html' }
    ])], ['active_forum_id', 'legacy-discuz']
  ]);
  const f = fixture(persisted);
  f.CurrentSite.init(f.device);
  assert.equal(f.CurrentSite.baseUrl, 'https://www.52pojie.cn');
  assert.equal(f.storage.get('activeUrl'), 'https://www.52pojie.cn');
  assert.equal(f.storage.get('activeName'), '吾爱破解');
  assert.equal(f.AppConstants.BASE_URL, 'https://www.52pojie.cn');
  assert.equal(f.ForumPrefs.getForums(f.device)[0].baseUrl, 'https://www.tangpt.top');
});

test('switching Linux.DO to TangPT to Discuz and back invalidates old responses and survives restart', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'https://linux.do');
  const tang = f.add('不可躺', 'tangpt.top');
  const discuz = f.add('吾爱破解', '52pojie.cn');
  f.CurrentSite.init(f.device);
  const seen = [];
  f.CurrentSite.subscribe(() => seen.push([f.CurrentSite.baseUrl, f.storage.get('activeUrl'), f.CurrentSite.epoch]));
  for (const selected of [tang, discuz, linux]) {
    const before = f.CurrentSite.epoch;
    assert.equal(f.CurrentSite.switchTo(f.device, selected), true);
    assert.equal(f.CurrentSite.isCurrentEpoch(before), false);
    assert.equal(f.ForumPrefs.getActiveId(f.device), selected.id);
    assert.equal(f.CurrentSite.baseUrl, selected.baseUrl);
    const restarted = fixture(f.persisted);
    restarted.CurrentSite.init(restarted.device);
    assert.equal(restarted.CurrentSite.forum.id, selected.id);
    assert.equal(restarted.ForumProvider.kind(restarted.storage.get('activeUrl')), f.ForumProvider.kind(selected.baseUrl));
  }
  assert.deepEqual(seen.map(([live, mirror]) => live === mirror), [true, true, true]);
  assert.equal(f.CurrentSite.isLinuxDo, true);
  const before = f.CurrentSite.epoch;
  assert.equal(f.CurrentSite.switchTo(f.device, linux), false);
  assert.equal(f.CurrentSite.epoch, before);
  assert.equal(seen.length, 3);
});

test('renaming an active site updates its title without resetting the reader; changing its provider invalidates it', () => {
  const f = fixture();
  const tang = f.add('TangPT', 'tangpt.top');
  f.CurrentSite.init(f.device);
  const before = f.CurrentSite.epoch;
  let notifications = 0;
  f.CurrentSite.subscribe(() => notifications++);
  assert.equal(f.ForumPrefs.updateForum(f.device, tang.id, '不可躺', 'www.tangpt.top/').ok, true);
  f.CurrentSite.refreshActive(f.device);
  assert.equal(f.storage.get('activeName'), '不可躺');
  assert.equal(f.CurrentSite.epoch, before);
  assert.equal(notifications, 0);
  assert.equal(f.ForumPrefs.updateForum(f.device, tang.id, '', 'www.52pojie.cn/thread-42-1-1.html').ok, true);
  f.CurrentSite.refreshActive(f.device);
  assert.equal(f.CurrentSite.displayName, '吾爱破解');
  assert.equal(f.CurrentSite.baseUrl, 'https://www.52pojie.cn');
  assert.equal(f.CurrentSite.isCurrentEpoch(before), false);
  assert.equal(notifications, 1);
});

test('editing to an existing canonical host cannot replace another saved forum', () => {
  const f = fixture();
  const tang = f.add('不可躺', 'tangpt.top');
  f.add('吾爱破解', '52pojie.cn');
  const before = plain(f.ForumPrefs.getForums(f.device));
  assert.equal(f.ForumPrefs.updateForum(f.device, tang.id, 'duplicate', 'http://52pojie.cn/forum.php').ok, false);
  assert.deepEqual(plain(f.ForumPrefs.getForums(f.device)), before);
});

test('deleting the active native forum selects a remaining forum and deleting the last returns to onboarding', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'linux.do');
  const tang = f.add('不可躺', 'tangpt.top');
  const discuz = f.add('吾爱破解', '52pojie.cn');
  f.CurrentSite.init(f.device);
  f.CurrentSite.switchTo(f.device, tang);
  const beforeInactiveRemoval = f.CurrentSite.epoch;
  f.ForumPrefs.removeForum(f.device, discuz.id);
  f.CurrentSite.reconcile(f.device);
  assert.equal(f.CurrentSite.forum.id, tang.id);
  assert.equal(f.CurrentSite.epoch, beforeInactiveRemoval);
  f.ForumPrefs.removeForum(f.device, tang.id);
  f.CurrentSite.reconcile(f.device);
  assert.equal(f.CurrentSite.forum.id, linux.id);
  assert.equal(f.storage.get('activeUrl'), 'https://linux.do');
  f.ForumPrefs.removeForum(f.device, linux.id);
  f.CurrentSite.reconcile(f.device);
  assert.equal(f.CurrentSite.isConfigured, false);
  assert.equal(f.storage.get('activeUrl'), '');
  assert.equal(f.ForumPrefs.getActiveId(f.device), '');
});

for (const [name, address] of [['不可躺', 'tangpt.top'], ['吾爱破解', '52pojie.cn']]) {
  test(`leaving the Discourse root for ${name} stops polling without reloading its host or broadcasting a Discourse session`, () => {
    const f = fixture();
    f.add('Linux.DO', 'linux.do');
    const target = f.add(name, address);
    f.CurrentSite.init(f.device);
    f.CurrentSite.subscribe(() => f.page.handleSiteChanged());
    f.CurrentSite.switchTo(f.device, target);
    assert.equal(f.events.includes('reload-host'), false);
    assert.equal(f.events.includes('session-changed'), false);
    assert.equal(f.events.includes('load-identity'), false);
    for (const event of ['clear-navigation', 'clear-categories', 'clear-emoji', 'clear-privileges', 'apply-doh',
      'stop-notifications', 'stop-session-watchdog', 'stop-network-watch', 'stop-message-bus']) {
      assert.equal(f.events.includes(event), true, event);
    }
    assert.equal(f.loggedIn(), false);
    assert.equal(f.page.sessionCheckQueued, false);
    assert.equal(f.page.sessionCheckSequence, 6);
  });
}

test('a normal Discourse switch still clears old data before reload and requests its own session', () => {
  const f = fixture();
  f.add('Linux.DO', 'linux.do');
  const target = f.add('Meta', 'meta.discourse.org');
  f.CurrentSite.init(f.device);
  f.CurrentSite.subscribe(() => f.page.handleSiteChanged());
  f.CurrentSite.switchTo(f.device, target);
  assert.equal(f.events.filter(event => event === 'reload-host').length, 1);
  assert.equal(f.events.filter(event => event === 'session-changed').length, 1);
  assert.ok(f.events.indexOf('clear-navigation') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('clear-categories') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('login-false') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('apply-doh') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('reload-host') < f.events.indexOf('session-changed'));
  assert.equal(f.page.currentUser.site, target.baseUrl);
});

test('clearing the last forum stops the outgoing host without issuing requests to an empty base', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'linux.do');
  f.CurrentSite.init(f.device);
  f.CurrentSite.subscribe(() => f.page.handleSiteChanged());
  f.ForumPrefs.removeForum(f.device, linux.id);
  f.CurrentSite.reconcile(f.device);
  assert.equal(f.events.includes('reload-host'), false);
  assert.equal(f.events.includes('session-changed'), false);
  assert.equal(f.events.includes('stop-notifications'), true);
  assert.equal(f.storage.get('activeUrl'), '');
});

test('a host-ready callback awaiting cookie restore cannot start a session or emoji request after switching provider', async () => {
  const f = fixture();
  f.add('Linux.DO', 'linux.do');
  const target = f.add('吾爱破解', '52pojie.cn');
  f.CurrentSite.init(f.device);
  let releaseRestore;
  f.page.restoreAuthCookies = () => new Promise(resolve => { releaseRestore = resolve; });
  f.page.checkCurrentUser = () => f.events.push('probe-session');
  const pending = f.page.handleArkWebReady();
  f.CurrentSite.switchTo(f.device, target);
  releaseRestore();
  await pending;
  assert.equal(f.events.includes('probe-session'), false);
  assert.equal(f.events.includes('load-emoji'), false);
});

test('a host-ready callback awaiting cookie restore cannot resume after its root disappears', async () => {
  const f = fixture();
  f.add('Linux.DO', 'linux.do');
  f.CurrentSite.init(f.device);
  let releaseRestore;
  f.page.restoreAuthCookies = () => new Promise(resolve => { releaseRestore = resolve; });
  f.page.checkCurrentUser = () => f.events.push('probe-session');
  const pending = f.page.handleArkWebReady();
  f.page.activeRoot = false;
  releaseRestore();
  await pending;
  assert.equal(f.events.includes('probe-session'), false);
  assert.equal(f.events.includes('load-emoji'), false);
});

test('late host-ready events are ignored before attempting cookie restore on a disposed root', async () => {
  const f = fixture();
  f.add('Linux.DO', 'linux.do');
  f.CurrentSite.init(f.device);
  f.page.activeRoot = false;
  f.page.restoreAuthCookies = async () => f.events.push('restore-cookies');
  f.page.checkCurrentUser = () => f.events.push('probe-session');
  await f.page.handleArkWebReady();
  assert.equal(f.events.includes('restore-cookies'), false);
  assert.equal(f.events.includes('probe-session'), false);
  assert.equal(f.events.includes('load-emoji'), false);
});

for (const state of ['unmounted', 'tangpt', 'discuz', 'unconfigured']) {
  test(`the session entry point does not issue Discourse requests when ${state}`, async () => {
    const f = fixture();
    if (state !== 'unconfigured') {
      f.add('', state === 'tangpt' ? 'tangpt.top' : state === 'discuz' ? '52pojie.cn' : 'linux.do');
    }
    f.CurrentSite.init(f.device);
    f.page.activeRoot = state !== 'unmounted';
    f.page.isArkWebReady = true;
    f.context.AuthService = class {
      async probeSession() { throw new Error('must not probe an inactive Discourse root'); }
    };
    await assert.doesNotReject(f.page.checkCurrentUser());
    assert.equal(f.page.sessionCheckSequence, 5);
  });
}
