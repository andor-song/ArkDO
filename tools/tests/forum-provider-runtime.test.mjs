// Run the actual forum preferences, active-site and switch code with an in-memory
// platform store. Recreating the VM models a cold start without retaining statics.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');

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
  load('services/site/ForumPrefs.ets', ['ForumPrefs'], ['FORUM_SUGGESTIONS', 'getOnboardingForumSuggestions']);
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
    add: (name, address) => {
      const records = JSON.parse(persisted.get('native_forums') ?? '[]');
      const entry = { name, baseUrl: context.SiteUrl.normalize(address), id: `old-${records.length}` };
      persisted.set('native_forums', JSON.stringify([...records, entry]));
      return entry;
    },
    // Test-only injection of an in-flight pre-migration snapshot. The release
    // switchTo API rejects these sites; retain the old-response safety checks.
    legacyActivate: forum => { context.CurrentSite.apply(forum); context.CurrentSite.epochValue++;
      context.CurrentSite.notify(); } };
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

test('single-site settings have no selectable providers or forum CRUD', () => {
  const f = fixture();
  assert.equal(f.FORUM_SUGGESTIONS, undefined);
  assert.equal(f.getOnboardingForumSuggestions, undefined);
  for (const api of ['addForum', 'updateForum', 'removeForum', 'setForums', 'setActiveId'])
    assert.equal(f.ForumPrefs[api], undefined, api);
});

test('legacy saved content URLs remain stored while cold start selects Linux.DO', () => {
  const persisted = new Map([
    ['native_forums', JSON.stringify([
      { id: 'legacy-tang', name: '不可躺', baseUrl: 'https://tangpt.top/ok.php?type=confirmed' },
      { id: 'legacy-discuz', name: '吾爱破解', baseUrl: 'https://52pojie.cn/thread-42-1-1.html' }
    ])], ['active_forum_id', 'legacy-discuz']
  ]);
  const f = fixture(persisted);
  f.CurrentSite.init(f.device);
  assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
  assert.equal(f.storage.get('activeUrl'), 'https://linux.do');
  assert.equal(f.storage.get('activeName'), 'Linux.DO');
  assert.equal(f.AppConstants.BASE_URL, 'https://linux.do');
  assert.equal(JSON.parse(persisted.get('native_forums'))[0].baseUrl, 'https://tangpt.top/ok.php?type=confirmed');
  assert.equal(JSON.parse(f.persisted.get('native_forums'))[1].id, 'legacy-discuz');
});

test('release switch API rejects saved alternate forums without invalidation or restart drift', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'https://linux.do');
  const alternatives = [f.add('不可躺', 'tangpt.top'), f.add('吾爱破解', '52pojie.cn'),
    f.add('Meta', 'meta.discourse.org')];
  f.CurrentSite.init(f.device);
  const before = f.CurrentSite.epoch;
  let notifications = 0;
  f.CurrentSite.subscribe(() => notifications++);
  for (const selected of alternatives) {
    assert.equal(f.CurrentSite.switchTo(f.device, selected), false);
    assert.equal(f.CurrentSite.isCurrentEpoch(before), true);
    assert.equal(f.persisted.get('active_forum_id'), linux.id);
    const restarted = fixture(f.persisted);
    restarted.CurrentSite.init(restarted.device);
    assert.equal(restarted.CurrentSite.forum.id, linux.id);
    assert.equal(restarted.CurrentSite.baseUrl, 'https://linux.do');
  }
  assert.equal(f.CurrentSite.switchTo(f.device, linux), false);
  assert.equal(notifications, 0);
});

test('deleting Linux.DO recreates only its entry and never activates a retained forum', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'linux.do');
  const tang = f.add('不可躺', 'tangpt.top');
  f.CurrentSite.init(f.device);
  f.persisted.set('native_forums', JSON.stringify([tang]));
  f.CurrentSite.reconcile(f.device);
  assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
  assert.notEqual(f.CurrentSite.forum.id, linux.id);
  assert.equal(JSON.parse(f.persisted.get('native_forums')).some(item => item.id === tang.id), true);
  assert.equal(f.persisted.get('active_forum_id'), f.CurrentSite.forum.id);
});

for (const [name, address] of [['不可躺', 'tangpt.top'], ['吾爱破解', '52pojie.cn'],
  ['Discourse', 'meta.discourse.org'], ['HTTP', 'http://linux.do'], ['port', 'https://linux.do:8443']]) {
  test(`a legacy snapshot leaving the Discourse root for ${name} stops polling without reloading its host or broadcasting a Discourse session`, () => {
    const f = fixture();
    f.add('Linux.DO', 'linux.do');
    const target = f.add(name, address);
    f.CurrentSite.init(f.device);
    f.CurrentSite.subscribe(() => f.page.handleSiteChanged());
    f.legacyActivate(target);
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

test('restoring Linux.DO still clears old data before reload and requests its own session', () => {
  const f = fixture();
  const target = f.add('Linux.DO', 'linux.do');
  f.CurrentSite.init(f.device);
  f.CurrentSite.subscribe(() => f.page.handleSiteChanged());
  f.legacyActivate(target);
  assert.equal(f.events.filter(event => event === 'reload-host').length, 1);
  assert.equal(f.events.filter(event => event === 'session-changed').length, 1);
  assert.ok(f.events.indexOf('clear-navigation') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('clear-categories') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('login-false') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('apply-doh') < f.events.indexOf('reload-host'));
  assert.ok(f.events.indexOf('reload-host') < f.events.indexOf('session-changed'));
  assert.equal(f.page.currentUser.site, target.baseUrl);
});

test('a legacy unconfigured snapshot stops the outgoing host without issuing requests to an empty base', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'linux.do');
  f.CurrentSite.init(f.device);
  f.CurrentSite.subscribe(() => f.page.handleSiteChanged());
  f.legacyActivate(undefined);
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
  f.legacyActivate(target);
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
    if (state !== 'unmounted') f.legacyActivate(state === 'unconfigured' ? undefined :
      JSON.parse(f.persisted.get('native_forums')).find(item => f.ForumProvider.kind(item.baseUrl) === state));
    f.page.activeRoot = state !== 'unmounted';
    f.page.isArkWebReady = true;
    f.context.AuthService = class {
      async probeSession() { throw new Error('must not probe an inactive Discourse root'); }
    };
    await assert.doesNotReject(f.page.checkCurrentUser());
    assert.equal(f.page.sessionCheckSequence, 5);
  });
}
