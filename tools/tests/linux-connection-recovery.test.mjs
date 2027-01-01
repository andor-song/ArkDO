import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear, lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { nativeRootRuntime, plain } from './helpers/native-root-runtime.mjs';

const rootSource = readEts('views/pages/RootTabPage');
const homeSource = readEts('views/pages/HomePage');
const settle = () => new Promise(resolve => setImmediate(resolve));

function load(f, path, names, source = readEts(path)) {
  source = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export /gm, '').replace(/^@Observed\s*$/gm, '');
  Object.assign(f.context, f.run(`(() => { ${source}; return { ${names.join(', ')} }; })()`));
}

function networkPage(f, root) {
  const start = rootSource.indexOf('} else if (name === AppRouteName.NETWORK_SETTINGS) {');
  const end = rootSource.indexOf('} else if (name === AppRouteName.TOPIC_LIST_STYLE_SETTINGS)', start);
  assert.ok(start >= 0 && end > start, 'the registered native network destination exists');
  const body = rootSource.slice(rootSource.indexOf('{', start) + 1, end);
  let props;
  f.context.NetworkSettingsPage = value => { props = value; return f.component('NetworkSettingsPage')(); };
  f.run(`(function() { ${lower(body)} })`).call(root);
  assert.ok(props);
  return props;
}

// The JsonNetworkClient port is controlled here: real TopicService parses its
// JSON and real Home consumes it. These are UI/query/retry tests, not proof of
// DNS, native credentials, or RCP. Guest transport is covered separately in
// native-guest-challenge-ui; native identity races in native-root-*. No hidden
// host, Cookie restore, or business-method no-op is required by this fixture.
function fixture(t) {
  const routes = [], requests = [], pending = [], logins = [], manual = [];
  const storage = new Map();
  const settings = new Map([['doh_enabled', false], ['doh_active_id', 'builtin-edge']]);
  const hostContext = { filesDir: '/test-sandbox' };
  const store = {
    getSync: (key, fallback) => settings.has(key) ? settings.get(key) : fallback,
    hasSync: key => settings.has(key),
    putSync: (key, value) => settings.set(key, value),
    deleteSync: key => settings.delete(key),
    flushSync() {}
  };
  const f = uiFixture({ LOG_TAG: '', DIAG_TAG: '', Log: { i() {}, e() {} },
    preferences: { getPreferencesSync(context, options) {
      assert.equal(context, hostContext); assert.equal(options.name, 'app_settings'); return store;
    } },
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    AppConstants: { APP_NAME: '邻度', BASE_URL: 'https://linux.do' },
    TextAlign: { Center: 1 }, HitTestMode: { Transparent: 1 },
    CurrentSite: { isLinuxDo: true },
    NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } }
  });
  for (const [path, names] of [
    ['navigation/AppRoutes', ['AppRouteName', 'buildNetworkSettingsRouteParam', 'buildDohSettingsRouteParam']],
    ['services/network/PublicDnsPolicy', ['validDohEndpoint']],
    ['services/network/DohProfiles', ['DohProfiles', 'DohResolveMode', 'PREF_KEY_SERVERS', 'PREF_KEY_ENABLED',
      'PREF_KEY_ACTIVE_ID', 'PREF_KEY_MODE', 'DOH_EDGE_ID', 'DOH_EDGE_URL', 'DOH_BUILTIN_ID',
      'DOH_BUILTIN_URL', 'DOH_ALI_ID', 'DOH_360_ID', 'DOH_DNSPOD_ID', 'DOH_FRESH_DEFAULT_ID']],
    ['services/network/DohResolver', ['DohResolver']],
    ['services/network/DohManager', ['DohManager']],
    ['services/network/NetworkTypes', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']],
    ['services/network/NetworkResults', ['unexpectedResponse', 'forwardFailure']],
    ['services/network/UserFacingError', ['friendlyFailure', 'rawFailure']],
    ['services/session/LoginGate', ['LoginGate']],
    ['services/site/FeedPrefs', ['FeedKey', 'FeedPrefs']],
    ['services/topic/TopicListQuery', ['buildTopicListPath', 'topicListPrimaryTitle', 'emptyStateForFeed']],
    ['services/topic/TopicOrdering', ['partitionPinnedFirst']],
    ['services/topic/TopicDataSource', ['TopicDataSource']],
    ['services/site/CategoryIndex', ['CategoryIndex']],
    ['services/topic/TopicService', ['TopicService']],
    ['models/Topic', ['Topic']],
    ['services/challenge/ChallengeRecoveryEventBus', ['ChallengeRecoveryEventBus', 'ChallengeRecoveryState']]
  ]) load(f, path, names);
  const bridge = {
    canFetch: () => true,
    getJson(path) {
      requests.push(path);
      return new Promise(resolve => pending.push(resolve));
    }
  };
  f.context.LoginGate.subscribe(() => logins.push('login'));
  f.context.ChallengeRecoveryEventBus.subscribeManual(() => manual.push('manual'));
  const Root = f.run(`class Root {
    ${['HomeRoot', 'getAnonymousUser', 'onLocalSettingsPage', 'popNavigation', 'recheckSessionIfNeeded',
      'checkCurrentUser', 'checkNativeCurrentUser'].map(name => method(rootSource, name)).join('\n')}
  }; Root`);
  const root = Object.assign(new Root(), {
    hostContext: () => hostContext, bridge, activeRoot: true, nativeSessionMode: true, nativeGuest: true, currentUser: undefined,
    lastSessionCheckFailed: false, isCheckingSession: false, hasCheckedSession: true,
    isArkWebReady: true, hostReadyEpoch: 1, hostLoadFailed: false, isHostConnecting: false,
    navPathStack: { pushPath: path => routes.push(path), pop: () => routes.pop(),
      getAllPathName: () => routes.map(route => route.name) }
  });
  const LoadState = f.run(`class LoadState {
    ${['build', 'ManualVerifyButton', 'EmptyContent', 'onManualVerify']
      .map(name => lower(method(readEts('views/components/LoadStateView'), name))).join('\n')}
  }; LoadState`);
  f.context.LoadStateView = props => {
    Object.assign(new LoadState(), { accent: { color: '#1264c5' },
      recoveryState: f.context.ChallengeRecoveryState.IDLE, emptyTitle: '', emptySubtitle: '', loadingText: '' }, props).build();
    return f.component('LoadStateView')();
  };
  // This is the real empty-list branch, not a parallel copy of its UI policy.
  const emptyStart = homeSource.indexOf('      if (this.topics.length === 0) {', homeSource.indexOf('private HomeMainContent'));
  const emptyEnd = homeSource.indexOf('\n\n      // 悬浮按钮:', emptyStart);
  assert.ok(emptyStart >= 0 && emptyEnd > emptyStart);
  const Home = f.run(`class Home { RenderEmpty() { ${lower(homeSource.slice(emptyStart, emptyEnd))} }
    ${['HostConnectionState', 'emptySubtitleForFeed', 'currentFeedTitle', 'refreshLatestTopics', 'fetchTopicPage',
      'loadSiteMetadataIfNeeded', 'runPendingSessionRefresh', 'runPendingIncomingRefresh', 'challengeActionGuard']
      .map(name => lower(method(homeSource, name))).join('\n')}
  }; Home`);
  const home = Object.assign(new Home(), {
    bridge, pageActive: true, topics: [], listQuery: { filter: 'unread',
      category: { id: 8, slug: 'harmony', name: '鸿蒙' }, tag: { name: 'arkui' } },
    categoryState: 'ready', categoryIndex: new f.context.CategoryIndex(), categoryEpoch: 0,
    listQueryEpoch: 0, listRequestEpoch: 0, topicListVersion: 0,
    isInitialLoading: false, isRefreshing: false, isLoadingMore: false, isLoadingIncoming: false,
    pendingSessionRefresh: false, pendingListRefresh: false, pendingIncomingRefresh: false,
    loadFailed: true, requiresChallenge: false, offerNetworkSettings: false, offerLogin: false, offerGuestWebPage: false,
    listMessage: '连接服务器失败，请重试', accent: { color: '#1264c5', fill: '#1264c5' },
    topicDataSource: new f.context.TopicDataSource(), pinnedCollapsed: false
  });
  f.context.HomePage = props => {
    const { nativeGuest, ...otherProps } = props;
    Object.assign(home, otherProps);
    Object.defineProperty(home, 'nativeGuest', { configurable: true, get: () => root.nativeGuest });
    return f.component('HomePage')();
  };
  function render() {
    f.nodes.length = 0; root.HomeRoot(); home.RenderEmpty();
    return f.nodes.filter(node => node.name === 'Button');
  }
  function answer(response) { assert.ok(pending.length, 'a list request is pending'); pending.shift()(response); }
  async function reply(response) {
    const task = home.refreshLatestTopics(); answer(response); await task; await settle(); return render();
  }
  const buttons = render();
  t.after(() => assert.equal(pending.length, 0, 'no hidden extra list request or automatic retry'));
  return { ...f, root, home, settings, routes, requests, pending, logins, manual, buttons, render, reply, answer,
    networkPage: () => networkPage(f, root) };
}

const success = () => ({ success: true, statusCode: 200, challengeState: 'none',
  data: JSON.stringify({ users: [], topic_list: { topics: [{ id: 42, title: 'Native topic', posts_count: 1 }], more_topics_url: null } }) });
const failure = (statusCode, error = {}) => ({ success: false, statusCode, challengeState: 'none',
  error: { code: 'network_error', message: 'failed', requiresChallenge: false, ...error } });
const labels = buttons => buttons.map(button => button.args[0]);
const click = (buttons, label) => {
  const button = buttons.find(node => node.args[0] === label); assert.ok(button, `${label} is rendered`); button.props.onClick();
};

// Break caught: a background native challenge must not start recovery I/O or
// cover local settings; only the user's explicit action opens verification.
test('background challenge shields local settings while explicit verification and foreground topics remain reachable', async t => {
  const f = await nativeRootRuntime(t);
  const routes = [];
  f.page.navPathStack = { getAllPathName: () => routes, pop: () => routes.pop() };
  f.page.handleChallengeRequired({ version: 1, source: 'native-read', statusCode: 403, challengeState: 'required' });
  assert.equal(f.page.isSheetVisible, false);
  assert.equal(f.context.ChallengeRecoveryEventBus.getCurrentState(), f.context.ChallengeRecoveryState.DISMISSED);
  routes.push('settings'); f.page.openChallengeSheet();
  assert.equal(f.page.isSheetVisible, false);
  f.page.handleChallengeRequired({ version: 2, source: 'native-read', statusCode: 403, challengeState: 'required' });
  assert.equal(f.page.isSheetVisible, false);
  routes.push('networkSettings'); networkPage(f, f.page).onActiveChallenge();
  assert.equal(f.page.isSheetVisible, true); assert.equal(f.page.activeSheet, f.context.RootSheet.CHALLENGE);
  f.page.isSheetVisible = false; rootSheetDisappear(f)(); routes.push('topicDetail');
  f.page.handleChallengeRequired({ version: 3, source: 'native-read', statusCode: 403, challengeState: 'required' });
  f.page.openChallengeSheet();
  assert.equal(f.page.isSheetVisible, true);
  assert.equal(f.recovery.reloads, 0); assert.equal(f.recovery.windows, 0);
  assert.equal(f.timers.size, 0); assert.deepEqual(f.wire, []); assert.deepEqual(f.web, []);
});

// Break caught: dropping the in-flight guard sends twice; resetting scope on
// retry requests the wrong list; an error-only spinner leaves no feedback.
test('native list retry preserves the filtered query, renders waiting and coalesces repeated taps', async t => {
  const f = fixture(t); const retry = f.buttons.find(button => button.args[0] === '重试');
  retry.props.onClick(); retry.props.onClick();
  assert.deepEqual(f.requests, ['/tags/c/harmony/8/arkui/l/unread.json']);
  assert.equal(f.home.isInitialLoading, true);
  assert.ok(f.render().every(button => button.args[0] !== '重试'));
  assert.ok(f.nodes.some(node => node.name === 'LoadingProgress'));
  f.answer(success()); await settle();
  assert.equal(f.home.loadFailed, false); assert.equal(f.home.topics[0]?.id, 42);
  assert.equal(f.home.topicDataSource.getData(0).id, 42);
  assert.deepEqual(f.requests, ['/tags/c/harmony/8/arkui/l/unread.json']);
  assert.deepEqual(f.routes, []);
});

test('a failed native retry becomes retryable again and the next explicit retry succeeds', async t => {
  const f = fixture(t);
  click(f.buttons, '重试'); f.answer(failure(503)); await settle();
  assert.equal(f.home.isInitialLoading, false); assert.equal(f.home.loadFailed, true);
  click(f.render(), '重试'); f.answer(success()); await settle();
  assert.equal(f.home.topics[0]?.id, 42); assert.equal(f.home.loadFailed, false);
  assert.deepEqual(f.requests, Array(2).fill('/tags/c/harmony/8/arkui/l/unread.json'));
});

test('a later empty-list failure after native success still renders a retry control', async t => {
  const f = fixture(t); await f.reply(success()); f.home.topics = [];
  const buttons = await f.reply(failure(503));
  assert.equal(f.home.loadFailed, true); assert.deepEqual(labels(buttons), ['重试']);
  assert.equal(f.requests.length, 2); assert.deepEqual(f.routes, []);
});

test('connection settings uses the native route and Back retains the current query without network I/O', t => {
  const f = fixture(t); f.root.hostLoadFailed = true;
  const before = plain(f.home.listQuery);
  click(f.render(), '网络设置'); assert.equal(f.routes.at(-1)?.name, 'networkSettings');
  f.networkPage().onBack(); assert.equal(f.routes.length, 0);
  assert.deepEqual(plain(f.home.listQuery), before); assert.deepEqual(f.requests, []); assert.deepEqual(f.logins, []);
});

for (const [status, settings, label] of [[0, true, '网络设置'], [401, false, '去登录'],
  [403, false, '去登录'], [0, false, ''], [429, false, ''], [503, false, '']]) {
  test(`native guest recovery renders the correct explicit ${label || 'retry-only'} action for ${status}/${settings}`, async t => {
    const f = fixture(t);
    const buttons = await f.reply(failure(status, { suggestNetworkSettings: settings }));
    assert.deepEqual(labels(buttons), label ? ['重试', label] : ['重试']);
    assert.deepEqual(f.routes, []); assert.deepEqual(f.logins, []);
    if (label) {
      click(buttons, label);
      if (settings) {
        assert.equal(f.routes.at(-1)?.name, 'dohSettings');
        assert.equal(f.settings.get('doh_active_id'), 'builtin-default');
        assert.equal(f.settings.get('doh_enabled'), false);
      }
      else assert.deepEqual(f.logins, ['login']);
    }
    assert.equal(f.requests.length, 1, 'no automatic retry from an error or action');
  });
}

test('public connection guidance preserves an enabled DoH strategy and current query', t => {
  const f = fixture(t);
  f.settings.set('doh_enabled', true);
  f.settings.set('doh_active_id', 'builtin-edge');
  const before = plain(f.home.listQuery);
  f.home.onOpenNetworkSettings(true);
  assert.equal(f.routes.at(-1)?.name, 'dohSettings');
  assert.equal(f.settings.get('doh_active_id'), 'builtin-edge');
  assert.equal(f.settings.get('doh_enabled'), true);
  assert.deepEqual(plain(f.home.listQuery), before);
  assert.deepEqual(f.requests, []);
});

test('manual validation retains its user-triggered challenge action without a list retry', t => {
  const f = fixture(t); f.root.nativeGuest = false; f.home.requiresChallenge = true;
  click(f.render(), '手动验证');
  assert.deepEqual(f.manual, ['manual']); assert.deepEqual(f.requests, []); assert.deepEqual(f.routes, []);
});

test('offline connection copy identifies Linux.DO without assuming DNS is at fault', t => {
  const f = fixture(t); f.root.hostLoadFailed = true; const buttons = f.render();
  const text = f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]);
  assert.ok(text.some(value => typeof value === 'string' && value.includes('Linux.DO')));
  assert.ok(!text.some(value => typeof value === 'string' && value.includes('DNS')));
  assert.ok(labels(buttons).includes('网络设置')); assert.deepEqual(f.requests, []);
});

test('public reader remains reachable from recovery and settings without automatic login', t => {
  const f = fixture(t); f.root.hostLoadFailed = true;
  click(f.render(), '阅读公开话题'); assert.equal(f.routes.at(-1).name, 'publicTopics');
  assert.equal(f.root.onLocalSettingsPage(), true);
  f.routes.push({ name: 'publicTopic' }); assert.equal(f.root.onLocalSettingsPage(), true);
  f.routes.length = 0; f.networkPage().onOpenPublicReader(); assert.equal(f.routes.at(-1).name, 'publicTopics');
  assert.deepEqual(f.requests, []); assert.deepEqual(f.logins, []);
});

test('guest network settings only offer working native options while account sessions retain verification controls', t => {
  const f = fixture(t);
  const source = readEts('views/pages/NetworkSettingsPage');
  f.context.immersiveTitleBarContentTopSpacer = () => 0; f.context.PAGE_MARGIN = 0;
  const page = f.run(`new class Network { ${method(source, 'aboutToAppear')} ${lower(method(source, 'ScrollableContent'))} }()`);
  const shown = [];
  let loads = 0;
  Object.assign(page, { DohCell: () => shown.push('DNS'), HairlineInset() {}, SettingCell: (_, label) => shown.push(label),
    ChallengeShortcutCell: () => shown.push('shortcut'), refreshDohSummary() {}, loadChallengeShortcutEnabled() { loads++; } });
  for (const siteReader of [false, true]) for (const guest of [true, false]) {
    shown.length = 0; loads = 0; f.root.nativeGuest = guest;
    Object.assign(page, f.networkPage(), { siteReader });
    page.aboutToAppear(); page.ScrollableContent();
    assert.deepEqual(shown, guest ? ['DNS', '公开阅读'] : ['DNS', '公开阅读', '刷新 Cloudflare 通行证', 'shortcut']);
    assert.equal(loads, guest ? 0 : 1);
  }
  assert.deepEqual(f.requests, []); assert.deepEqual(f.logins, []);
});
