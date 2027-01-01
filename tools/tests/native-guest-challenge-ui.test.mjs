import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Real guest client -> classification -> Bridge -> TopicService -> Home ->
// LoadStateView -> Root/LinkRouter/AppRoutes. Construct this focused slice locally
// rather than inherit startupFixture's business doubles. Only SDK/UI seams are
// controlled; this is not a full Root startup or ArkUI lifecycle integration.
async function fixture(t) {
  const requests = [], pending = [], routes = [], actions = [], web = [], wire = [], assets = [];
  const effects = { webInit: 0, cookieReads: 0, cookieSaves: [] };
  const storage = new Map();
  const settings = new Map([
    ['native_forums', '[{"id":"linux.do","name":"Linux.DO","baseUrl":"https://linux.do"}]'],
    ['active_forum_id', 'linux.do'], ['doh_enabled', false]
  ]);
  const hostContext = { filesDir: '/test-sandbox' };
  const store = {
    getSync: (key, fallback) => settings.has(key) ? settings.get(key) : fallback,
    putSync: (key, value) => settings.set(key, value),
    flush: async () => {}
  };
  const cookieSdk = new Proxy({}, { get: (_, name) => (...args) => {
    web.push(`WebCookieManager.${String(name)}`);
    if (name === 'fetchCookieSync') effects.cookieReads++;
    if (name === 'saveCookieSync' || name === 'saveCookieAsync') effects.cookieSaves.push(args);
    throw Error('unexpected guest Cookie SDK access');
  } });
  const forbiddenWeb = name => new Proxy(function () {}, {
    get(_, key) { web.push(`${name}.${String(key)}`); effects.webInit++; throw Error('unexpected guest Web SDK access'); },
    apply() { web.push(name); effects.webInit++; throw Error('unexpected guest Web mount'); },
    construct() { web.push(name); effects.webInit++; throw Error('unexpected guest Web construction'); }
  });
  const f = uiFixture({
    ArrayBuffer, Uint8Array, DataView,
    console: { info() {}, warn() {}, error() {} },
    url: { URL: { parseURL: value => new URL(value) } },
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    preferences: { getPreferencesSync(context, options) {
      assert.equal(context, hostContext); assert.equal(options.name, 'app_settings'); return store;
    } },
    webview: new Proxy({}, { get(_, name) {
      if (name === 'WebCookieManager') return cookieSdk;
      return forbiddenWeb('webview')[name];
    } }),
    Web: forbiddenWeb('Web'),
    asset: new Proxy({}, { get(_, name) {
      assets.push(String(name)); throw Error('unexpected guest credential SDK access');
    } }),
    rcp: new Proxy({}, { get(_, name) {
      wire.push(String(name)); throw Error('unexpected guest RCP access');
    } }),
    http: {
      RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string', ARRAY_BUFFER: 'array' },
      createHttp() {
        const row = { destroyed: 0 };
        return {
          enableAutoCookie(value) { row.cookies = value; },
          request(url, options) {
            Object.assign(row, { url, options }); requests.push(row);
            return new Promise(resolve => pending.push(resolve));
          },
          destroy() { row.destroyed++; }
        };
      }
    }
  });
  // Same import-stripping VM technique as the shared loader, without injecting
  // custom business modules. Every symbol below comes from unchanged ETS source.
  function load(path, names, source = readEts(path)) {
    source = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => { ${source}; return { ${names.join(', ')} }; })()`));
  }
  for (const [path, names] of [
    ['common/constants/AppConstants', ['AppConstants', 'LinuxDoConstants', 'LINUX_DO_HOST']],
    ['common/constants/StorageKeys', ['ACTIVE_FORUM_NAME_KEY', 'ACTIVE_FORUM_TICK', 'ACTIVE_FORUM_URL_KEY', 'bumpTick']],
    ['services/logging/FileLogger', ['FileLogger']],
    ['services/logging/Log', ['Log']],
    ['services/site/SiteUrl', ['SiteUrl']],
    ['services/site/ForumPrefs', ['ForumPrefs']],
    ['services/site/CurrentSite', ['CurrentSite']],
    ['services/network/NetworkTypes', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']],
    ['services/network/NetworkResults', ['unexpectedResponse', 'forwardFailure']],
    ['services/network/ChallengeDetector', ['detectChallenge']],
    ['services/network/PublicDnsPolicy', ['publicDnsKey', 'validDohEndpoint']],
    ['services/topic/PublicMedia', ['PUBLIC_ORIGIN', 'publicPhoto', 'isPublicAvatar']],
    ['services/topic/PublicPageValidator', ['headerValue', 'PublicPageValidator', 'mayRetain']],
    ['services/network/DnsWire', ['dnsQuery', 'dnsAnswer']],
    ['services/network/PublicReadTask', ['PublicReadTask']],
    ['services/network/DohResolver', ['DohResolver']],
    ['services/network/DohProfiles', ['DohProfiles']],
    ['services/network/StrictDohRequest', ['StrictDohRequest', 'DOH_LOOKUP_FAILED']],
    ['services/network/PublicForumPath', ['isPublicForumPath']],
    ['services/network/PublicJsonRequest', ['PublicJsonRequest', 'stopped']],
    ['services/topic/PublicImageLoader', ['PublicImageLoader']],
    ['services/network/NativeForumClient', ['NativeForumClient']],
    ['services/session/SessionEventBus', ['SessionEventBus']],
    ['services/session/NativeAccountContext', ['NativeAccountContext']],
    ['services/session/LoginGate', ['LoginGate']],
    ['services/web/CookieProbe', ['CookiePresence', 'containsCookie', 'cookieValueFromHeader', 'credentialFingerprint', 'presenceFromHeader']],
    ['platform/web/WebSessionManager', ['WebSessionManager', 'AUTH_COOKIE_NAME']],
    ['services/network/NativeRcpTransport', ['nativeRelativePath']],
    ['services/network/NativeAccountReadRoute', ['isNativeAccountRead']],
    ['services/network/ArkWebNetworkBridge', ['ArkWebNetworkBridge']],
    ['services/site/FeedPrefs', ['FeedPrefs', 'FeedKey']],
    ['services/topic/TopicListQuery', ['buildTopicListPath', 'topicListPrimaryTitle', 'emptyStateForFeed', 'filterRequiresLogin']],
    ['services/topic/TopicOrdering', ['partitionPinnedFirst']],
    ['services/topic/TopicDataSource', ['TopicDataSource']],
    ['services/site/CategoryIndex', ['CategoryIndex']],
    ['services/home/HomeIncomingTopicsController', ['createHomeIncomingTopicsState', 'snapshotHomeIncomingTopics', 'homeIncomingTopicsCount']],
    ['services/network/UserFacingError', ['friendlyFailure', 'rawFailure']],
    ['services/topic/TopicService', ['TopicService']],
    ['services/challenge/ChallengeRecoveryEventBus', ['ChallengeRecoveryEventBus', 'ChallengeRecoveryState']],
    ['services/credit/RedEnvelopeLink', ['RedEnvelopeLink']],
    ['services/content/WebAddress', ['WebAddress']],
    ['services/content/LinkRouter', ['LinkRouter', 'LinkTargetKind']],
    ['navigation/AppRoutes', ['AppRouteName', 'buildWebRouteParam']],
    ['common/ui/ImmersiveTitleBarLayout', ['immersiveTitleBarContentTopSpacer']],
    ['common/ui/ImmersiveLightMaterial', ['HDS_TITLE_BAR_MASK_EXTRA_HEIGHT']],
    ['common/theme/Metrics', ['BOTTOM_TAB_BAR_HEIGHT']]
  ]) load(path, names);
  f.context.CurrentSite.init(hostContext);
  f.context.LoginGate.setLoggedIn(false);
  const bridge = new f.context.ArkWebNetworkBridge();
  const rootSource = readEts('views/pages/RootTabPage');
  const Root = f.run(`(() => { const LOG_TAG = '[Guest fallback]'; return class Root {
    ${['startGuestClient', 'recheckSessionIfNeeded', 'checkCurrentUser', 'checkNativeCurrentUser', 'handleOpenLink', 'openWebPage']
      .map(name => method(rootSource, name)).join('\n')}
  }; })()`);
  const page = Object.assign(new Root(), {
    bridge, activeRoot: true, nativeGuest: true, currentUser: undefined,
    lastSessionCheckFailed: false, isCheckingSession: false, nativeRealtimePaused: false,
    hostContext: () => hostContext,
    navPathStack: { pushPath: path => routes.push(path) }
  });
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  page.startGuestClient();
  const enums = ['TextAlign', 'HitTestMode', 'ScrollBarDirection', 'PanDirection', 'Axis', 'Curve'];
  for (const name of enums) f.context[name] = new Proxy({}, { get: (_, key) => key });
  for (const name of ['List', 'ListItem', 'Refresh', 'ScrollBar', 'PanGesture', 'Image']) {
    f.context[name] = f.component(name);
  }
  Object.assign(f.context, {
    LengthMetrics: { vp: value => value },
    LazyForEach: () => {}, LOG_TAG: '[Guest fallback]', DIAG_TAG: '[Guest fallback]'
  });
  const promptSource = readEts('views/components/HomeIncomingTopicsPrompt');
  load('views/components/HomeIncomingTopicsPrompt', ['shouldShowIncomingTopicsPrompt'],
    promptSource.slice(0, promptSource.indexOf('@Component')));
  const chipSource = readEts('views/components/ChoiceChip');
  const Chip = f.run(`class Chip {
    ${['build', 'isHighlighted', 'chipForeground', 'chipBackground']
      .map(name => lower(method(chipSource, name))).join('\n')}
  }; Chip`);
  f.context.ChoiceChip = props => {
    Object.assign(new Chip(), { accent: { color: '#0088cc', surface: '#e0f0ff' },
      iconId: '', removable: false, pressed: false, segment: false }, props).build();
    return f.component('ChoiceChip')();
  };
  const stateSource = readEts('views/components/LoadStateView');
  const LoadState = f.run(`class LoadState {
    ${['build', 'ManualVerifyButton', 'EmptyContent', 'onManualVerify'].map(name => lower(method(stateSource, name))).join('\n')}
  }; LoadState`);
  f.context.LoadStateView = props => {
    const view = Object.assign(new LoadState(), {
      accent: { color: '#0088cc' }, recoveryState: f.context.ChallengeRecoveryEventBus.getCurrentState(),
      emptyTitle: '', emptySubtitle: '', emptyIcon: undefined, loadingText: '', manualVerificationLabel: '手动验证'
    }, props);
    view.build(); return f.component('LoadStateView')();
  };
  const homeSource = readEts('views/pages/HomePage');
  const Home = f.run(`class Home {
    ${['HomeMainContent', 'challengeActionGuard', 'refreshLatestTopics', 'fetchTopicPage', 'currentFeedTitle', 'emptySubtitleForFeed',
      'loadSiteMetadataIfNeeded', 'runPendingSessionRefresh', 'runPendingIncomingRefresh',
      'IncomingTopicsPrompt', 'incomingTopicsPromptCount', 'QuickFeedStrip', 'quickFeeds']
      .map(name => lower(method(homeSource, name))).join('\n')}
  }; Home`);
  const home = Object.assign(new Home(), {
    bridge, pageActive: true, nativeGuest: true, topics: [], categories: [],
    // Metadata is already valid; execute its real ready-state short circuit.
    categoryState: 'ready', categoryEpoch: 0, categoryIndex: new f.context.CategoryIndex(),
    pendingListRefresh: false, pendingSessionRefresh: false, pendingIncomingRefresh: false,
    incomingTopicsState: f.context.createHomeIncomingTopicsState(),
    topicListVersion: 0, pinnedCollapsed: false, offerGuestWebPage: false, isLoggedIn: false,
    listQuery: { filter: 'latest' }, listQueryEpoch: 0, listRequestEpoch: 0,
    isArkWebReady: true, hostReadyEpoch: 1, hostLoadFailed: false, isHostConnecting: false,
    isInitialLoading: false, isRefreshing: false, isLoadingMore: false, isLoadingIncoming: false,
    requiresChallenge: false, loadFailed: false, offerNetworkSettings: false, offerLogin: false,
    pinnedCount: 0, accent: { color: '#0088cc' }, sysTopInset: 0, sysBottomInset: 0,
    topicDataSource: new f.context.TopicDataSource(),
    onSessionRecheck: () => page.recheckSessionIfNeeded(),
    onOpenLink: address => page.handleOpenLink(address),
    onOpenNetworkSettings: preferForumDoh => actions.push(['network', preferForumDoh])
  });
  f.context.LoginGate.subscribe(() => actions.push('login'));
  f.context.ChallengeRecoveryEventBus.subscribeManual(() => actions.push('manual'));
  function render() { f.nodes.length = 0; home.HomeMainContent(); return f.nodes.filter(n => n.name === 'Button'); }
  function answer(status, headers = {}, body = '{}') {
    assert.ok(pending.length, 'a real native visitor list request is pending');
    pending.shift()({ responseCode: status, header: { 'content-type': 'application/json', ...headers }, result: body });
  }
  async function reply(status, headers = {}, body = '{}') {
    const task = home.refreshLatestTopics();
    answer(status, headers, body);
    await task; await settle(); return render();
  }
  t.after(() => {
    try {
      assert.equal(pending.length, 0, 'no unconsumed request or automatic native retry');
      assert.deepEqual(web, [], 'no Web/Cookie SDK access in this focused guest slice');
      assert.deepEqual(wire, [], 'no account/strict-RCP fallback');
      assert.deepEqual(assets, [], 'no credential store access');
      for (const row of requests) {
        assert.equal(row.url, 'https://linux.do/latest.json');
        assert.equal(row.cookies, false); assert.equal(row.destroyed, 1);
        assert.equal(row.options.maxRedirects, 0);
        assert.deepEqual(Object.keys(row.options.header), ['Accept']);
        assert.equal(row.options.header.Accept, 'application/json');
      }
    } finally { bridge.setPublicClient(undefined); }
  });
  return { ...f, page, bridge, home, requests, routes, actions, effects, wire, web, render, reply, answer };
}

// Break caught: treating a genuine guest challenge as generic failure leaves
// only retry; auto-opening Web or routing this action to login is also wrong.
test('native guest challenge offers an explicit in-app webpage without automatic Web, login or credential reads', async t => {
  const f = await fixture(t);
  const buttons = await f.reply(403, { 'cf-mitigated': 'challenge' }, '<html>challenge</html>');
  assert.equal(f.home.requiresChallenge, true, 'the actual requiresChallenge branch is rendered');
  assert.deepEqual(buttons.map(n => n.args[0]), ['安全验证', '网页查看']);
  assert.deepEqual(f.routes, []); assert.deepEqual(f.actions, []);
  assert.equal(f.effects.webInit, 0); assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.effects.cookieSaves.length, 0); assert.equal(f.wire.length, 0);
  assert.deepEqual(f.web, []);
  buttons.find(n => n.args[0] === '网页查看').props.onClick();
  assert.equal(f.routes.length, 1);
  assert.equal(f.routes[0].name, 'web');
  assert.deepEqual(JSON.parse(JSON.stringify(f.routes[0].param)), { url: 'https://linux.do/', title: '' });
  assert.equal(f.page.nativeGuest, true);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.deepEqual(f.actions, []);
  assert.equal(f.effects.cookieReads, 0); assert.deepEqual(f.web, []);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].cookies, false); assert.equal(f.requests[0].destroyed, 1);
  assert.equal(f.requests[0].options.maxRedirects, 0);
});

for (const state of ['IDLE', 'DISMISSED', 'COOLDOWN']) {
  test(`explicit guest verification in ${state} asks for a visible sheet, never a silent list retry or login`, async t => {
    const f = await fixture(t);
    f.context.ChallengeRecoveryEventBus.notifyState(f.context.ChallengeRecoveryState[state]);
    const buttons = await f.reply(403, { 'CF-Mitigated': 'challenge' });
    assert.deepEqual(f.actions, []);
    assert.equal(f.home.requiresChallenge, true, 'verification follows a real native challenge');
    const manual = buttons.find(n => n.args[0] === '安全验证');
    assert.ok(manual, 'guest can choose visible verification');
    manual.props.onClick();
    assert.deepEqual(f.actions, ['manual']);
    assert.deepEqual(f.routes, []);
    assert.equal(f.requests.length, 1);
    assert.equal(f.page.nativeGuest, true);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
  });
}

test('an open manual sheet is not yet a native check; neither stage offers a second action', async t => {
  const f = await fixture(t);
  await f.reply(403, { 'cf-mitigated': 'challenge' });
  f.context.ChallengeRecoveryEventBus.notifyState(f.context.ChallengeRecoveryState.AWAITING_SHEET);
  assert.deepEqual(f.render().map(n => n.args[0]), []);
  assert.ok(f.nodes.some(n => n.name === 'Text' && /等待.*验证/.test(n.args[0])));
  assert.ok(!f.nodes.some(n => n.name === 'Text' && /正在确认/.test(n.args[0])));
  assert.ok(!f.nodes.some(n => n.name === 'LoadingProgress'));
  f.context.ChallengeRecoveryEventBus.notifyState(f.context.ChallengeRecoveryState.CONFIRMING);
  assert.deepEqual(f.render().map(n => n.args[0]), []);
  assert.ok(f.nodes.some(n => n.name === 'Text' && /正在确认原生访问/.test(n.args[0])));
  assert.ok(f.nodes.some(n => n.name === 'LoadingProgress'));
  f.context.ChallengeRecoveryEventBus.notifyState(f.context.ChallengeRecoveryState.DISMISSED);
  assert.deepEqual(f.render().map(n => n.args[0]), ['安全验证', '网页查看']);
  assert.deepEqual(f.actions, []); assert.deepEqual(f.routes, []);
  assert.equal(f.requests.length, 1);
});

for (const change of ['inactive', 'account', 'retry']) {
  test(`stale guest verification click after ${change} is ignored`, async t => {
    const f = await fixture(t);
    const buttons = await f.reply(403, { 'cf-mitigated': 'challenge' });
    const manual = buttons.find(n => n.args[0] === '安全验证');
    assert.ok(manual, 'guest can choose visible verification');
    if (change === 'inactive') f.home.pageActive = false;
    if (change === 'account') f.home.nativeGuest = false;
    if (change === 'retry') await f.reply(503);
    manual.props.onClick();
    assert.deepEqual(f.actions, []); assert.deepEqual(f.routes, []);
    assert.equal(f.requests.length, change === 'retry' ? 2 : 1);
  });
}

// Break caught: a missing flag reset is otherwise hidden by loading/success UI.
test('guest webpage fallback clears during the next native load and after a successful list', async t => {
  const f = await fixture(t);
  await f.reply(403, { 'cf-mitigated': 'challenge' });
  const buttons = f.render();
  assert.ok(buttons.some(n => n.args[0] === '网页查看'));
  const retry = f.home.refreshLatestTopics();
  assert.equal(f.home.offerGuestWebPage, false, 'retry clears the fallback before its response');
  assert.deepEqual(f.render().map(n => n.args[0]), []);
  assert.equal(f.requests.length, 2);
  f.answer(200, {}, '{"topic_list":{"topics":[]},"users":[]}');
  await retry; await settle();
  assert.equal(f.home.offerGuestWebPage, false, 'success does not retain the previous fallback');
  assert.deepEqual(f.render().map(n => n.args[0]), []);
  assert.equal(f.home.loadFailed, false);
  assert.equal(f.home.isInitialLoading, false);
  assert.deepEqual(f.routes, []); assert.deepEqual(f.actions, []);
});

for (const [status, label] of [[401, '去登录'], [403, '去登录'], [429, ''], [503, '']]) {
  test(`ordinary HTTP ${status} is not misclassified as guest webpage fallback`, async t => {
    const f = await fixture(t);
    const buttons = await f.reply(status);
    assert.deepEqual(buttons.map(n => n.args[0]), label ? ['重试', label] : ['重试']);
    assert.deepEqual(f.routes, []); assert.deepEqual(f.actions, []);
    if (label) { buttons[1].props.onClick(); assert.deepEqual(f.actions, ['login']); }
    assert.equal(f.effects.cookieReads, 0); assert.deepEqual(f.web, []);
  });
}

// Break caught: a late response must not publish recovery UI into a different
// query, an inactive page or a page whose guest prop was already revoked.
for (const change of ['query', 'inactive', 'account']) {
  test(`late visitor challenge does not offer a webpage after ${change} changes`, async t => {
    const f = await fixture(t);
    const task = f.home.refreshLatestTopics();
    if (change === 'query') f.home.listQueryEpoch++;
    else if (change === 'inactive') f.home.pageActive = false;
    else f.home.nativeGuest = false;
    f.answer(403, { 'cf-mitigated': 'challenge' });
    await task; await settle();
    assert.equal(f.home.offerGuestWebPage, false);
    assert.ok(!f.render().some(n => ['网页查看', '安全验证'].includes(n.args[0])));
    assert.deepEqual(f.routes, []); assert.deepEqual(f.actions, []);
    assert.equal(f.effects.cookieReads, 0); assert.deepEqual(f.web, []);
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].destroyed, 1);
  });
}

// Break caught: swallowing Home's pending-refresh continuation loses a refresh
// explicitly queued during a request; this is not an automatic challenge retry.
test('a refresh queued during the native list runs once after that request completes', async t => {
  const f = await fixture(t);
  const first = f.home.refreshLatestTopics();
  f.home.pendingSessionRefresh = true;
  f.answer(200, {}, '{"topic_list":{"topics":[]},"users":[]}');
  await first; await settle();
  assert.equal(f.requests.length, 2, 'the real finally scheduler starts the queued list');
  assert.equal(f.home.pendingSessionRefresh, false);
  assert.equal(f.home.isInitialLoading, true);
  f.answer(200, {}, '{"topic_list":{"topics":[]},"users":[]}');
  await settle();
  assert.equal(f.home.isInitialLoading, false);
  assert.equal(f.home.loadFailed, false);
  assert.equal(f.requests.length, 2, 'the consumed queue does not loop');
  assert.ok(f.requests.every(row => row.destroyed === 1));
  assert.deepEqual(f.render().map(n => n.args[0]), []);
  assert.deepEqual(f.routes, []); assert.deepEqual(f.actions, []);
  assert.equal(f.effects.cookieReads, 0); assert.deepEqual(f.web, []);
});
