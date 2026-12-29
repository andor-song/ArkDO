import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { lower, uiFixture } from './helpers/arkui-vm.mjs';

const rootUrl = new URL('../../entry/src/main/ets/', import.meta.url);
const read = path => readFileSync(new URL(path, rootUrl), 'utf8');
const homeSource = read('views/pages/HomePage.ets');
const rootSource = read('views/pages/RootTabPage.ets');
const loadStateSource = read('views/components/LoadStateView.ets');
const settle = () => new Promise(resolve => setImmediate(resolve));

function closing(source, start, open = '{', close = '}') {
  let depth = 0, quote = '', comment = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i], next = source[i + 1];
    if (comment === '//') { if (char === '\n') comment = ''; continue; }
    if (comment === '/*') { if (char === '*' && next === '/') { comment = ''; i++; } continue; }
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; continue; }
    if (char === '/' && (next === '/' || next === '*')) { comment = char + next; i++; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced source at ${start}`);
}
function method(source, name) {
  const match = new RegExp(`^  (?:private |public )?(?:async )?${name}\\(`, 'm').exec(source);
  if (!match) return '';
  const brace = source.indexOf('{', match.index);
  return source.slice(match.index, closing(source, brace) + 1);
}
function lowerBuilders(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Column|Row|NavDestination)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const last = closing(source, block);
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [last, last + 1, '})']);
  }
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + replacement + source.slice(end);
  return source;
}

// Execute the real Root/Home Builders, lifecycle methods and SessionEventBus.
// Only native UI primitives, Web transport and unrelated metadata/session I/O are
// replaced. Tests target reload dispatch, rendered controls, routes and list data.
function fixture({ holdRestore = false } = {}) {
  const visible = [], controls = [], routes = [], requests = [], observed = new Set(), responses = [];
  let canFetch = false, hostReloads = 0, manualChallenges = 0;
  const restores = [], sessionChecks = [], jar = { session: 'cold' };
  const chain = target => new Proxy({}, { get: (_o, key) => (...args) => {
    if (target && key === 'onClick') target.click = args[0];
    return chain(target);
  } });
  const component = (...args) => { if (typeof args.at(-1) === 'function') args.at(-1)(); return chain(); };
  const site = { get isLinuxDo() { return this.isConfigured && this.baseUrl === 'https://linux.do'; }, isConfigured: true, baseUrl: 'https://linux.do', epoch: 1, isCurrentEpoch: epoch => epoch === site.epoch };
  const context = vm.createContext({
    NetworkErrorCode: { CHALLENGE_REQUIRED: 'challenge_required' },
    Log: { i() {}, w() {}, e() {} }, LOG_TAG: '', DIAG_TAG: '', CurrentSite: site, RootSheet: { CHALLENGE: 'verify' },
    EmojiCatalogService: { ensureLoaded() {} },
    LoginGate: { ensureLoggedIn() { routes.push({ name: 'login' }); } },
    AuthTokenStore: { restoreIntoCookieJar() {
      const epoch = site.epoch;
      let resolve;
      const gate = new Promise(done => { resolve = done; });
      restores.push({ epoch, resolve });
      if (!holdRestore) resolve();
      return gate.then(() => { if (site.isCurrentEpoch(epoch)) jar.session = `backup:${epoch}`; });
    } },
    $r: value => value, Column: component, Row: component, NavDestination: component, Image: component,
    SafeAreaType: { SYSTEM: 1 }, SafeAreaEdge: { BOTTOM: 1 }, FlexAlign: { Center: 1 }, TextAlign: { Center: 1 },
    FontWeight: { Medium: 1 }, Color: { Transparent: 0 }, HitTestMode: { Transparent: 1 },
    Text: value => { visible.push(value); return chain(); }, LoadingProgress: () => { visible.push('spinner'); return chain(); },
    Button: label => { const button = { label }; controls.push(button); return chain(button); },
    ChallengeRecoveryState: { IDLE: 0, RESOLVING: 1, COOLDOWN: 2 },
    ChallengeRecoveryEventBus: { requestManual: () => manualChallenges++ },
    NavPathInfo: class { constructor(name, param) { this.name = name; this.param = param; } },
    partitionPinnedFirst: rows => rows, cloneTopicListQuery: query => ({ ...query }),
    emptyStateForFeed: () => ({ title: 'empty', subtitle: '' }), friendlyFailure: () => '加载失败，请重试', rawFailure: () => 'offline',
    TopicService: class { getQueryPage(query, page) {
      requests.push({ query: { ...query }, page });
      if (responses.length) return Promise.resolve(responses.shift());
      return Promise.resolve({ success: true, statusCode: 200, data: { topics: [{ id: 42 }], hasMore: false } });
    } }
  });
  const run = code => vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context);
  run(read('navigation/AppRoutes.ets').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''));
  const bus = run(read('services/session/SessionEventBus.ets').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '') + '\nSessionEventBus');
  const LoadState = run(`class LoadState { ${['build', 'ManualVerifyButton', 'EmptyContent', 'onManualVerify'].map(name => lowerBuilders(method(loadStateSource, name))).join('\n')} }; LoadState`);
  context.LoadStateView = props => {
    const state = Object.assign(new LoadState(), { accent: { color: '#1264C5' }, recoveryState: 0, isLoading: false, showRetry: false,
      requiresChallenge: false, showManualVerify: false, emptyTitle: '', emptySubtitle: '', message: '', loadingText: '' }, props);
    state.build(); return chain();
  };
  const Root = run(`class Root { ${['HomeRoot', 'handleArkWebReady', 'handleArkWebLoadFailed', 'reloadHostForDoh', 'retryHostConnection', 'popNavigation', 'restoreAuthCookies', 'openChallengeSheet', 'handleChallengeRequired', 'onLocalSettingsPage'].map(name => lowerBuilders(method(rootSource, name))).join('\n')} }; Root`);
  const bridge = { canFetch: () => canFetch, markHostReloading: () => { canFetch = false; }, setDownloadContext() {} };
  const state = Object.assign(new Root(), {
    bridge, activeRoot: true, isArkWebReady: true, hostLoadFailed: true, isHostConnecting: false, hostReadyEpoch: 0,
    hostReadySequence: 0, authRestoreSiteEpoch: -1, authRestoreTask: undefined,
    currentUser: undefined, sidebarTags: [], sidebarCategoryIds: [], profileSwipeActive: false,
    getAnonymousUser: () => ({ id: 0, username: '' }), getUIContext: () => ({ getHostContext: () => undefined }),
    hostContext: () => undefined, checkCurrentUser: () => sessionChecks.push(site.epoch), recheckSessionIfNeeded() {},
    navPathStack: { pushPath: route => routes.push(route), pop: () => routes.pop(), getAllPathName: () => routes.map(r => r.name) }
  });
  const reactive = new Set([...rootSource.matchAll(/@State[^\n]*?\b(?:private )?(\w+)(?:\??):/g)].map(match => match[1]));
  const root = new Proxy(state, { get(target, key) { if (reactive.has(key)) observed.add(key); return target[key]; } });
  const emptyStart = homeSource.indexOf('      if (this.topics.length === 0) {', homeSource.indexOf('private HomeMainContent'));
  const empty = homeSource.slice(emptyStart, closing(homeSource, homeSource.indexOf('{', emptyStart)) + 1);
  const Home = run(`class Home { RenderEmpty() { ${lowerBuilders(empty)} }
    ${['HostConnectionState', 'emptySubtitleForFeed', 'refreshLatestTopics', 'fetchTopicPage', 'handleSessionChanged',
      'handleHostReadyEpoch', 'runPendingSessionRefresh'].map(name => lowerBuilders(method(homeSource, name))).join('\n')} }; Home`);
  const home = Object.assign(new Home(), {
    accent: { color: '#1264C5', fill: '#1264C5' },
    bridge, pageActive: true, topics: [], listQuery: { filter: 'unread', categoryId: 8, tag: 'harmony' },
    draftQuery: { filter: 'unread', categoryId: 8, tag: 'harmony' }, listQueryEpoch: 0, listRequestEpoch: 0,
    loadFailed: true, isInitialLoading: false, isRefreshing: false, isLoadingMore: false, isLoadingIncoming: false,
    requiresChallenge: false, listMessage: '连接服务器失败，请重试', pendingSessionRefresh: false, pendingListRefresh: false,
    handledSessionVersion: 0, topicListVersion: 0, hostReadyEpoch: 0, hostLoadFailed: false, isHostConnecting: false,
    loadSiteMetadataIfNeeded() {}, onSessionRecheck() {}, checkVersionAnnouncement() {}, runPendingIncomingRefresh() {},
    clearIncomingTopicsState() {}, currentFeedTitle: () => '未读', topicDataSource: { reset() {} }
  });
  context.HomePage = props => { Object.assign(home, props); return chain(); };
  function render() { root.HomeRoot(); visible.length = 0; controls.length = 0; home.RenderEmpty(); return { visible, controls }; }
  bus.subscribe(() => hostReloads++); // Transport subscription boundary: each event starts one actual host load.
  bus.subscribe(version => home.handleSessionChanged(version));
  const homeReactive = new Set([...homeSource.matchAll(/@Prop[^\n]*?\b(\w+)(?:\??):/g)].map(match => match[1]));
  function reactiveRender() { for (const key of ['hostLoadFailed', 'isHostConnecting', 'hostReadyEpoch']) if (observed.has(key) && homeReactive.has(key)) home[key] = root[key]; visible.length = 0; controls.length = 0; home.RenderEmpty(); }
  function networkPage() {
    const start = rootSource.indexOf('} else if (name === AppRouteName.NETWORK_SETTINGS) {');
    const brace = rootSource.indexOf('{', start);
    const body = rootSource.slice(brace + 1, closing(rootSource, brace));
    let props; context.NetworkSettingsPage = value => { props = value; return chain(); };
    run(`(function() { ${lowerBuilders(body)} })`).call(root);
    return props;
  }
  render();
  return { root, home, site, jar, restores, sessionChecks, render, reactiveRender, networkPage, controls, visible, requests, routes, responses,
    ready: async () => { canFetch = true; await root.handleArkWebReady(); root.HomeRoot(); home.handleHostReadyEpoch(); await settle(); },
    setCanFetch: value => { canFetch = value; }, hostReloads: () => hostReloads, manualChallenges: () => manualChallenges };
}

test('background verification cannot cover local settings; explicit verification and foreground topics still work', () => {
  const { root, routes, networkPage } = fixture();
  const calls = [];
  root.challengeRecovery = { handleChallengeSignal: () => calls.push('start'), notifySheetDismissed: () => calls.push('defer') };
  root.handledChallengeVersion = 0;
  root.isSheetVisible = false;
  root.handleChallengeRequired({ version: 1 });
  routes.push({ name: 'settings' });
  root.openChallengeSheet(); // Home started the request before we opened Settings.
  assert.equal(root.isSheetVisible, false);
  root.handleChallengeRequired({ version: 2 });
  assert.deepEqual(calls, ['start', 'defer']);
  routes.push({ name: 'networkSettings' });
  networkPage().onActiveChallenge();
  assert.equal(root.isSheetVisible, true);
  root.isSheetVisible = false;
  routes.push({ name: 'topicDetail' });
  root.handleChallengeRequired({ version: 3 });
  root.openChallengeSheet();
  assert.equal(root.isSheetVisible, true);
  assert.deepEqual(calls, ['start', 'defer', 'start']);
});

// A return to Home.refreshLatestTopics-only would leave the reload count at zero.
test('failed-host retry dispatches a reload, renders waiting and coalesces repeated taps', async () => {
  const s = fixture();
  const retry = s.controls.find(button => /重试|重新连接/.test(button.label));
  assert.ok(retry, 'failed connection offers a retry');
  retry.click(); retry.click(); await settle();
  assert.equal(s.hostReloads(), 1, 'retry must reach the host reload event, even without an executor');
  s.reactiveRender();
  assert.ok(s.visible.includes('spinner'), 'waiting must be visible through reactive Root props');
  assert.ok(s.visible.some(value => typeof value === 'string' && /连接/.test(value)));
  assert.ok(!s.controls.some(button => /重试|重新连接/.test(button.label)), 'waiting removes duplicate retry control');
  assert.equal(s.requests.length, 0);
});

// The former isArkWebReady early return swallows the second failure forever.
test('a repeated attempt failure becomes retryable after the UI was already unlocked', async () => {
  const s = fixture(); s.controls.find(button => /重试|重新连接/.test(button.label)).click();
  s.root.handleArkWebLoadFailed(); s.reactiveRender();
  assert.equal(s.root.hostLoadFailed, true); assert.equal(s.root.isHostConnecting, false);
  s.controls.find(button => /重试|重新连接/.test(button.label)).click(); await settle();
  assert.equal(s.hostReloads(), 2, 'second attempt must be dispatched after the first failed');
});

test('host success clears connection failure and loads the current filtered list', async () => {
  const s = fixture(); s.controls.find(button => /重试|重新连接/.test(button.label)).click();
  await s.ready();
  assert.equal(s.root.hostLoadFailed, false); assert.equal(s.root.isHostConnecting, false);
  assert.equal(s.home.loadFailed, false); assert.equal(s.home.topics[0]?.id, 42);
  assert.deepEqual(s.requests, [{ query: { filter: 'unread', categoryId: 8, tag: 'harmony' }, page: 0 }]);
  s.render(); assert.ok(!s.controls.some(button => button.label === '网络设置'));
});

// Root must observe failure after a successful attempt, not just during cold start.
test('a new failure after readiness is rendered through reactive props', async () => {
  const s = fixture(); await s.ready(); s.home.topics = []; s.render();
  s.setCanFetch(false); s.root.handleArkWebLoadFailed(); s.reactiveRender();
  assert.equal(s.root.hostLoadFailed, true);
  assert.ok(s.controls.some(button => button.label === '网络设置'));
});

test('connection settings uses the native route and Back retains the current query', () => {
  const s = fixture(); const before = { ...s.home.listQuery };
  const button = s.controls.find(button => button.label === '网络设置');
  assert.ok(button, 'connection failure has a native network settings action'); button.click();
  assert.equal(s.routes[0]?.name, 'networkSettings');
  const settings = s.networkPage(); settings.onBack();
  assert.equal(s.routes.length, 0); assert.deepEqual(s.home.listQuery, before);
  assert.equal(s.hostReloads(), 0, 'opening and closing settings alone must not reload');
});

test('ordinary server failure retries list data without reloading the host', async () => {
  const s = fixture(); s.root.hostLoadFailed = false; s.setCanFetch(true); s.render();
  s.controls.find(button => /重试/.test(button.label)).click(); await settle();
  assert.equal(s.hostReloads(), 0); assert.equal(s.home.topics[0]?.id, 42);
  assert.ok(!s.controls.some(button => button.label === '网络设置'));
});

test('native guest gets network recovery only for network errors, and login on explicit access denial', async () => {
  const s = fixture(); s.root.hostLoadFailed = false; s.root.nativeGuest = true; s.setCanFetch(true); s.render();
  for (const [statusCode, suggestNetworkSettings, label] of [[0, true, '网络设置'], [403, false, '去登录'],
    [401, false, '去登录'], [0, false, ''], [503, false, ''], [429, false, '']]) {
    s.responses.push({ success: false, statusCode, error: { suggestNetworkSettings } });
    await s.home.refreshLatestTopics(); s.render();
    assert.deepEqual(s.controls.map(c => c.label), label ? ['重试', label] : ['重试']);
    assert.equal(s.routes.length, 0);
    if (label) {
      s.controls.at(-1).click(); assert.equal(s.routes.at(-1)?.name, statusCode ? 'login' : 'networkSettings');
      s.routes.pop();
    }
  }
  s.responses.push({ success: false, statusCode: 403, error: {
    code: 'challenge_required', requiresChallenge: false, userReason: 'Linux.DO 要求 Cloudflare 访问验证'
  } });
  await s.home.refreshLatestTopics(); s.render();
  assert.deepEqual(s.controls.map(c => c.label), ['重试']);
  assert.equal(s.routes.length, 0);
  s.controls[0].click(); await settle(); assert.equal(s.home.topics[0]?.id, 42); assert.equal(s.hostReloads(), 0);
});

test('Cloudflare manual validation keeps its existing challenge action', () => {
  const s = fixture(); s.root.hostLoadFailed = false; s.setCanFetch(true); s.home.requiresChallenge = true; s.render();
  const verify = s.controls.find(button => button.label === '手动验证'); assert.ok(verify); verify.click();
  assert.equal(s.manualChallenges(), 1); assert.equal(s.hostReloads(), 0);
  assert.ok(!s.controls.some(button => button.label === '网络设置'));
});

test('disposed or switched-away Root ignores late host failure', () => {
  const s = fixture(); s.root.activeRoot = false; s.root.hostLoadFailed = false; s.root.isArkWebReady = false;
  s.root.handleArkWebLoadFailed();
  assert.equal(s.root.hostLoadFailed, false); assert.equal(s.root.isArkWebReady, false);
});

// Repeated readiness must not restore a stale session backup over a newer jar.
test('host reload readiness preserves the current session after first restore', async () => {
  const s = fixture(); await s.ready(); s.jar.session = 'newer-live-session';
  await s.root.handleArkWebReady();
  assert.equal(s.jar.session, 'newer-live-session');
  assert.equal(s.restores.length, 1);
});

test('overlapping ready callbacks share initial restore and only the newest checks session', async () => {
  const s = fixture({ holdRestore: true }); s.setCanFetch(true);
  const first = s.root.handleArkWebReady(), second = s.root.handleArkWebReady();
  assert.equal(s.sessionChecks.length, 0, 'neither callback may bypass the in-flight cookie restore');
  for (const restore of s.restores) restore.resolve();
  await Promise.all([first, second]);
  assert.equal(s.restores.length, 1, 'only one restore may write this site cookie jar');
  assert.deepEqual(s.sessionChecks, [1], 'the superseded ready callback must not probe session');
});

test('site change during restore only permits the new site readiness to check session', async () => {
  const s = fixture({ holdRestore: true }); s.setCanFetch(true);
  const first = s.root.handleArkWebReady(); s.site.epoch = 2;
  const second = s.root.handleArkWebReady();
  s.restores[0].resolve(); await first;
  assert.deepEqual(s.sessionChecks, [], 'old site completion cannot start a new-site probe');
  s.restores[1].resolve(); await second;
  assert.equal(s.jar.session, 'backup:2'); assert.deepEqual(s.sessionChecks, [2]);
});

test('host failure during initial restore prevents a stale ready callback from probing session', async () => {
  const s = fixture({ holdRestore: true }); s.setCanFetch(true);
  const pending = s.root.handleArkWebReady();
  s.setCanFetch(false); s.root.handleArkWebLoadFailed();
  s.restores[0].resolve(); await pending;
  assert.deepEqual(s.sessionChecks, [1], 'only failure handling may check session; stale ready must stop');
});

test('offline home identifies Linux.DO without assuming DNS is at fault', () => {
  const s = fixture();
  assert.ok(s.visible.some(v => typeof v === 'string' && v.includes('Linux.DO')));
  assert.ok(!s.visible.some(v => typeof v === 'string' && v.includes('DNS')));
  assert.ok(s.controls.some(c => c.label === '网络设置'));
});

test('public reader is reachable from recovery and settings and stays clear of automatic login prompts', () => {
  const s = fixture();
  s.controls.find(c => c.label === '阅读公开话题').click();
  assert.equal(s.routes.at(-1).name, 'publicTopics'); assert.equal(s.root.onLocalSettingsPage(), true);
  s.routes.push({ name: 'publicTopic' }); assert.equal(s.root.onLocalSettingsPage(), true);
  s.routes.length = 0; s.networkPage().onOpenPublicReader(); assert.equal(s.routes.at(-1).name, 'publicTopics');
});

test('guest network settings only offer working native options, account sessions retain verification controls', () => {
  const s = fixture();
  const f = uiFixture({ immersiveTitleBarContentTopSpacer: () => 0, PAGE_MARGIN: 0 });
  const source = read('views/pages/NetworkSettingsPage.ets');
  const page = f.run(`new class Network { ${lower(method(source, 'ScrollableContent'))} }()`);
  const labels = [];
  Object.assign(page, { DohCell: () => labels.push('DNS'), HairlineInset() {}, SettingCell: (_, label) => labels.push(label),
    ChallengeShortcutCell: () => labels.push('shortcut') });
  for (const guest of [true, false]) {
    labels.length = 0;
    s.root.nativeGuest = guest;
    Object.assign(page, s.networkPage()); page.ScrollableContent();
    assert.deepEqual(labels, guest ? ['DNS','公开阅读'] : ['DNS','公开阅读','刷新 Cloudflare 通行证','shortcut']);
  }
});
