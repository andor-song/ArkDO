import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { rootSheetDisappear, lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { fixture, effects, requestError } from './helpers/native-visible-web-gates.mjs';
import { alice, json, renderLoginPage } from './helpers/native-root-account.mjs';
import { nativeRootRuntime } from './helpers/native-root-runtime.mjs';
import { lifecycle, rootMethods, slice } from './helpers/native-integrated-runtime.mjs';

test('Local Test mock records request fields at take, including late builder edits but not later reuse', async () => {
  const f = uiFixture();
  const mock = file => readFileSync(new URL(`../../entry/src/mock/${file}.ets`, import.meta.url), 'utf8');
  f.run(mock('NativeRcpFixture').replace(/^export /gm, ''));
  f.run(mock('NativeRcp.mock').replace(/^import .*|^export default .*$/gm, ''));
  const { rcp, NativeRcpFixture: fixture } = f.run('({ rcp, NativeRcpFixture })');
  const headers = { Synthetic: 'builder' }, session = rcp.createSession();
  const a = new rcp.Request('https://fixture.invalid/a', 'POST', headers, 'one');
  const b = new rcp.Request('https://fixture.invalid/b', 'GET', headers);
  for (const [request, value] of [[a, 'first'], [b, 'second']]) {
    headers.Synthetic = value; fixture.enqueue(200, 'application/json', '{}'); await session.fetch(request);
  }
  headers.Synthetic = 'later'; a.body = 'changed'; session.close();
  assert.deepEqual(Array.from(fixture.requests, r => [r.url, r.method, r.headers.Synthetic, r.body]), [
    ['https://fixture.invalid/a', 'POST', 'first', 'one'], ['https://fixture.invalid/b', 'GET', 'second', undefined]
  ]);
});

function navStack() {
  const routes = [];
  let interception;
  return { routes, size: () => routes.length, setInterception(value) { interception = value; },
    pushPath(route) {
      const from = routes.at(-1);
      routes.push(route);
      interception?.willShow?.(from ? { pathInfo: from } : 'navBar', { pathInfo: route }, 1, true);
    }, pop: () => routes.pop(), popToIndex: index => routes.splice(index + 1),
    removeByIndexes(indexes) { for (const i of [...indexes].sort((a, b) => b - a)) routes.splice(i, 1); },
    pushPathByName(name, param) { this.pushPath({ name, param }); },
    clear: () => { routes.length = 0; }, getAllPathName: () => routes.map(r => r.name), getParamByIndex: i => routes[i]?.param };
}

function flows() {
  const web = fixture('web'), dialogs = [], marked = [], main = navStack(), search = navStack();
  const ticks = [];
  const f = uiFixture({ NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } },
    AppStorage: web.f.context.AppStorage, AppConstants: web.f.context.AppConstants, Curve: {}, QUICK_ACTION_KEY: 'shortcut',
    CurrentSite: { epoch: 1 }, SessionEventBus: { getCurrentVersion: () => 1 }, RootSheet: { NONE: 0, LOGIN: 1, CHALLENGE: 2 },
    IMAGE_VIEWER_VISIBLE_KEY: 'image', IMAGE_VIEWER_BACK_TICK_KEY: 'backImage', bumpTick: key => ticks.push(key),
    COMPOSER_OVERLAY_VISIBLE_KEY: 'composer', PROFILE_PM_VISIBLE_KEY: 'pm',
    ImmersiveWindow: { suppressInsetSync() {} }, window: { getLastWindow: async () => undefined },
    SEARCH_OVERLAY_VISIBLE_KEY: 'search', url: { URL: { parseURL: address => new URL(address) } },
    PushNotificationNavigationEventBus: { clearPending() {} }, describePushNotificationRoute: r => r.id, Log: { i() {} } });
  for (const module of ['services/site/SiteUrl', 'services/content/WebAddress', 'navigation/AppRoutes',
    'services/credit/RedEnvelopeLink', 'services/content/LinkRouter', 'services/quickaction/QuickAction',
    'services/session/NativeAccountContext']) f.load(module);
  const account = f.run('NativeAccountContext');
  const revoke = account.publish(alice.id, alice.username, () => true);
  let foreground = true;
  f.context.AppStateEventBus = { isForeground: () => foreground };
  const root = readEts('views/pages/RootTabPage'), searchSource = readEts('views/components/SearchFlow');
  const fields = root.match(/^  private (?:readonly )?\w+: (?:WebFlowVisibility|RouteOverlayBack) = .*;$/gm) ?? [];
  const Root = f.run(`class Host { ${fields.join('\n')} }; Host`);
  f.page = Object.assign(new Root(), { navPathStack: main, searchNavPathStack: search, activeRoot: true, currentUser: alice,
    showSearchFlow: false, searchFlowMounted: false, searchRevision: 0, activeSheet: 0,
    bridge: { watchAudience() {} }, hostContext: () => ({}), loginAttemptSequence: 0, viewerSequence: 0, nativeSessionSequence: 0,
    pushCoordinator: { retryPendingCleanup() {} }, updateSessionWatchdog() {},
    getUIContext: () => ({ animateTo(options, fn) { fn(); options.onFinish?.(); }, showAlertDialog: d => dialogs.push(d) }),
    markPushNotificationRead: (...args) => marked.push(args) });
  rootMethods(f, 'NavDestinationBuilder', 'openSearch', 'closeSearch', 'consumeQuickAction', 'handlePushNotificationRoute',
    'canPresentRoute', 'syncPresentation', 'topicOnTop', 'flushTopicRead', 'topicVisibilityChanged', 'cancelDepartedRead',
    'selectTopicFromMaster', 'openTopicDetailById', 'resetWideContentToPlaceholder', 'isTopicOnTop', 'installBottomTabInterception',
    'consumeViewerBack', 'consumeMainBack', 'popNavigation', 'openImageViewer', 'closeImageViewer', 'onImageViewerRevealing',
    'openLoginPage', 'closeLoginPage', 'handleAppForegroundChanged', 'openWebPage', 'isTopRouteParam', 'redirectPushRouteToItsForum');
  f.page.installBottomTabInterception();
  const onDisappear = rootSheetDisappear(f);
  const start = root.indexOf('        SearchFlow({') + '        SearchFlow('.length;
  const props = f.run(`(function() { return ${root.slice(start, root.indexOf('\n        })', start))} }; })`).call(f.page);
  f.run(searchSource.slice(searchSource.indexOf('const SEARCH_FLOW_TOPIC_DETAIL'), searchSource.indexOf('@Component')));
  const Search = f.run(`class Search { ${['NavDestinationBuilder', 'openWebPage', 'consumeBack', 'isCurrentRoute', 'popWebPage', 'closeSearchFlow']
    .map(name => lower(method(searchSource, name))).join('\n')} }; Search`);
  const overlay = Object.assign(new Search(), { navPathStack: search, overlayBack: f.run('new RouteOverlayBack()'), ...props });
  const source = readEts('views/pages/WebViewPage').split('export struct WebDestination')[1];
  const Destination = f.run(`class WebContainer ${lower(source)}; WebContainer`);
  let view;
  f.context.WebDestination = values => Object.assign(new Destination(), values).build();
  f.context.WebViewPage = values => { view = web.create('web', values); };
  f.context.TopicAudiencePage = values => { view = values; };
  f.context.UserProfilePage = values => { view = values; };
  function build(host) {
    view = undefined; f.nodes.length = 0;
    const entry = host.navPathStack.routes.at(-1);
    host.NavDestinationBuilder(entry.name, entry.param);
    const { onShown, onHidden, onBackPressed } = f.nodes.find(n => n.name === 'NavDestination').props;
    return { view, shown: onShown, hidden: onHidden, back: onBackPressed };
  }
  const push = path => f.page.handlePushNotificationRoute({ siteHost: 'linux.do', id: path, title: 'test', url: `https://linux.do${path}` });
  return { f, web, main, search, root: f.page, overlay, build, push, dialogs, marked, account, revoke, ticks, onDisappear,
    foreground(value) { foreground = value; f.page.handleAppForegroundChanged(value); } };
}

test('same profile under Search, a second instance and a late unmount never share a Back recipient', () => {
  const { f, root, main, search, build, overlay } = flows(), calls = [];
  const open = (host, stack) => {
    stack.pushPathByName('userProfile', f.run(`buildUserProfileRouteParam('alice', '', '', 42)`));
    return build(host);
  };
  const a = open(root, main); a.view.registerOverlayBack(() => { calls.push('main'); return true; });
  root.openSearch(); assert.equal(a.view.isRouteActive(), false);
  const b = open(overlay, search);
  const release = b.view.registerOverlayBack(() => { calls.push('old'); return true; });
  const leave = b.view.registerOverlayBack(() => { calls.push('search'); return true; });
  release(); b.back(); assert.deepEqual(calls, ['search']); assert.equal(search.size(), 1);
  const c = open(overlay, search); c.back(); assert.equal(search.size(), 1);
  assert.deepEqual(calls, ['search']); b.view.onBack(); assert.deepEqual(calls, ['search', 'search']);
  leave(); b.back(); assert.equal(search.size(), 0);
  a.view.onBack(); assert.equal(main.size(), 1); root.closeSearch();
  assert.ok(a.view.isRouteActive()); assert.equal(a.back(), true); a.view.onBack();
  assert.deepEqual(calls, ['search', 'search', 'main', 'main']); assert.equal(main.size(), 1);
});

function cutout() {
  const ui = flows(), { f, main, root } = ui;
  const source = readEts('views/pages/RootTabPage');
  Object.assign(f.context, { BottomTabId: { HOME: 0, CATEGORIES: 1, NOTIFICATIONS: 2, PROFILE: 3 },
    HitTestMode: { None: 0 }, MessageCutoutCapsule: f.component('MessageCutoutCapsule') });
  root.hasCheckedSession = true;
  rootMethods(f, 'syncBottomTabForTop', 'canShowCutout');
  const didShow = () => root.syncBottomTabForTop(main.size() ? { pathInfo: main.routes.at(-1) } : 'navBar');
  didShow();
  const at = source.indexOf('        MessageCutoutCapsule({');
  assert.ok(at > 0);
  const mount = f.run(`(function() { ${source.slice(source.lastIndexOf('      if (', at), source.indexOf('\n      }', at) + 8)} })`);
  const render = () => {
    f.nodes.length = 0; mount.call(root);
    return f.nodes.find(n => n.name === 'MessageCutoutCapsule')?.args[0].onOpen;
  };
  return { ...ui, render, didShow };
}

test('home keeps the search surface clickable and its caption outside the measured unread badge', () => {
  const { f, root, render } = cutout();
  render();
  const capsule = f.nodes.find(n => n.name === 'MessageCutoutCapsule').args[0];
  Object.assign(f.context, { HomePage: f.component('HomePage'), FaIconView: f.component('FaIconView'),
    SEARCH_ICON_GEOMETRY_ID: 'search', TransitionEffect: { OPACITY: 1 } });
  rootMethods(f, 'HomeRoot');
  const Home = f.run(`class Home { ${lower(method(readEts('views/pages/HomePage'), 'HomeTitleBarContent'))} }; Home`);
  let taps = 0; root.openSearch = () => taps++;
  for (const edge of [148, 128, 48, 0]) {
    capsule.onLeadingEdgeChange(edge);
    f.nodes.length = 0; root.HomeRoot();
    const props = f.nodes.find(n => n.name === 'HomePage').args[0];
    Object.assign(new Home(), props, { searchIcon() { return {}; } }).HomeTitleBarContent();
    const label = f.nodes.find(n => n.name === 'Text'), bar = label.parent.props;
    assert.equal(label.args[0], '搜索帖子、用户…');
    assert.equal(label.props.constraintSize.maxWidth, edge ? Math.max(0, edge - 56) : '100%');
    assert.equal(bar.width, 'calc(100% - 24vp)'); assert.equal(bar.accessibilityText, '搜索帖子、用户');
    bar.onClick();
  }
  assert.equal(taps, 4);
});

for (const origin of ['', 'topicDetail', 'categories', 'profile', 'placeholder']) {
  test(`cutout: single push even before didShow, hides in messages, restores ${origin || 'home'} on Back`, () => {
    const { render, main, didShow } = cutout();
    if (origin) main.pushPathByName(origin, { keep: 1 });
    didShow(); const previous = main.routes.at(-1), size = main.size();
    const tap = render(); tap(); tap();
    assert.equal(main.size(), size + 1);
    assert.equal(main.routes.at(-1).name, 'notifications');
    assert.equal(main.routes.at(-1).param.source, 'cutoutCapsule');
    didShow(); assert.equal(render(), undefined); tap(); assert.equal(main.size(), size + 1);
    main.pop(); didShow(); assert.equal(main.routes.at(-1), previous); assert.equal(typeof render(), 'function');
  });
}
for (const key of ['isCheckingSession', 'nativeGuest', 'lastSessionCheckFailed', 'nativeRealtimePaused',
  'verificationRequired', 'showImageViewer', 'isSheetVisible', 'activeSheet', 'categorySheetVisible',
  'profileSwipeActive', 'showSearchFlow', 'searchFlowMounted', 'homeComposerVisible', 'topicComposerVisible', 'profilePmVisible']) {
  test(`cutout: ${key} hides the alert and blocks queued taps`, () => {
    const { f, render, root, main } = cutout(); const tap = render();
    root[key] = key === 'activeSheet' ? f.context.RootSheet.LOGIN : true;
    tap(); assert.equal(main.size(), 0); assert.equal(render(), undefined);
    root[key] = key === 'activeSheet' ? f.context.RootSheet.NONE : false; assert.equal(typeof render(), 'function');
  });
}
for (const dest of ['web', 'pmCompose', 'chat', 'drafts', 'redEnvelope', 'settings', 'notifications']) {
  test(`cutout: does not intercept ${dest} or push over it during navigation`, () => {
    const { render, main, didShow } = cutout(); const tap = render();
    main.pushPathByName(dest, {}); tap(); assert.equal(main.size(), 1);
    didShow(); assert.equal(render(), undefined);
  });
}
for (const reason of ['background', 'inactive', 'motion', 'revoked', 'id mismatch', 'name mismatch', 'unchecked', 'signed out']) {
  test(`cutout: ignores delayed activation after ${reason}`, () => {
    const { root, main, render, revoke, foreground } = cutout(); const tap = render();
    if (reason === 'background') foreground(false);
    if (reason === 'inactive') root.activeRoot = false;
    if (reason === 'motion') root.searchMotion = {};
    if (reason === 'revoked') revoke();
    if (reason === 'id mismatch') root.currentUser = { ...alice, id: alice.id + 1 };
    if (reason === 'name mismatch') root.currentUser = { ...alice, username: 'other' };
    if (reason === 'unchecked') root.hasCheckedSession = false;
    if (reason === 'signed out') root.currentUser = undefined;
    tap(); assert.equal(main.size(), 0);
  });
}

test('cutout: rendering a stale account does not broadcast a revocation during build', () => {
  const { account, render } = cutout();
  let valid = true, calls = 0;
  account.publish(alice.id, alice.username, () => valid);
  account.subscribe(() => calls++);
  valid = false;
  assert.equal(render(), undefined);
  assert.equal(calls, 0);
  assert.equal(account.get(), undefined);
  assert.equal(calls, 1);
});

test('cutout: ignores taps while moving between two reading routes', () => {
  const { main, render, didShow } = cutout();
  const tap = render();
  main.pushPathByName('topicDetail', { id: 22 });
  tap();
  assert.equal(main.size(), 1);
  didShow();
  render()();
  assert.equal(main.routes.at(-1).name, 'notifications');
});

const external = 'https://example.test/start';

// Keep the real notification lookup, native bridge, write and badge update together.
// Only the terminal I/O is simulated. Replacing a grant need not change the user ID.
async function readDelivery(t, hold, post = 7) {
  const h = await nativeRootRuntime(t);
  h.load('services/content/HtmlText', ['HtmlText']);
  h.load('services/notification/NotificationFilter', ['buildNotificationsPath']);
  h.load('services/notification/NotificationRouting', ['chatChannelIdFromUrl']);
  await h.start();
  const { NotificationEventBus: badge, NativeAccountContext: grants } = h.context;
  badge.publish({ unread: 3, highPriority: 1 });
  const gate = Promise.withResolvers(), calls = [], original = h.config.nativeReply;
  const reply = async (stage, data) => {
    calls.push(stage);
    if (stage === hold) await gate.promise;
    return json(data);
  };
  h.config.nativeReply = r => {
    if (r.verb === 'GET' && r.url.endsWith('/notifications.json?limit=30&offset=0')) {
      return reply('list', { notifications: [{ id: 901, notification_type: 6, read: false, topic_id: 42,
        post_number: post, data: { username: 'fixture' } }] });
    }
    if (r.verb === 'GET' && r.url.endsWith('/session/csrf.json')) return reply('preflight', { csrf: 'fixture' });
    if (r.verb === 'PUT' && r.url.endsWith('/notifications/mark-read') && r.body === 'id=901') {
      return reply('mark', { success: true });
    }
    if (r.url.includes('notifications') || (r.verb !== 'GET' && !r.url.includes('/message-bus/'))) calls.push('unexpected');
    return original(r);
  };
  return { h, badge, grants, calls, gate, service: h.page.notificationService };
}

for (const stack of ['main', 'search']) {
  for (const floor of [7, 3]) {
    test(`${stack} push to native badge: viewer blocks delivery; unread post ${floor}`, async t => {
      const { h, calls, badge, service } = await readDelivery(t, '', floor);
      const ui = flows(), { root, overlay, build, push } = ui;
      root.notificationService = service;
      const actual = method(readEts('views/pages/RootTabPage'), 'markPushNotificationRead');
      root.markPushNotificationRead = h.run(`(class Delivery { ${actual} }).prototype.markPushNotificationRead`);
      if (stack === 'search') root.openSearch();
      root.showImageViewer = true;
      push('/t/story/42/7');
      const dest = build(stack === 'search' ? overlay : root);
      dest.shown(); await h.drain();
      assert.deepEqual(calls, []); assert.equal(badge.current().unread, 3);
      root.showImageViewer = false; root.syncPresentation(); dest.shown(); await h.drain();
      assert.deepEqual(calls, floor === 7 ? ['list', 'preflight', 'mark'] : ['list']);
      assert.equal(badge.current().unread, floor === 7 ? 2 : 3);
      assert.equal(badge.current().highPriority, floor === 7 ? 0 : 1);
    });
  }
}

for (const stage of ['list', 'preflight', 'mark']) {
  for (const transition of ['same user new grant', 'other user', 'stop and restart']) {
    test(`push read: ${transition} during ${stage} cannot write or decrement under the new owner`, async t => {
      const { h, calls, badge, grants, gate, service } = await readDelivery(t, stage);
      const pending = service.markPushNotificationRead(42, 7); await h.drain();
      assert.equal(calls.at(-1), stage);
      if (transition === 'stop and restart') { service.stop(false); service.start(true, alice.id); }
      else grants.publish(transition === 'other user' ? alice.id + 1 : alice.id, 'fixture', () => true);
      badge.publish({ unread: 9, highPriority: 5 });
      gate.resolve(); await pending; await h.drain();
      const stages = ['list', 'preflight', 'mark'];
      assert.deepEqual(calls, stages.slice(0, stages.indexOf(stage) + 1));
      assert.equal(badge.current().unread, 9); assert.equal(badge.current().highPriority, 5);
    });
  }
}

test('push read: duplicate opens in two stacks while a mark is pending decrement only once', async t => {
  const { h, calls, badge, gate, service } = await readDelivery(t, 'list');
  const first = service.markPushNotificationRead(42, 7);
  const second = service.markPushNotificationRead(42, 7);
  await h.drain(); gate.resolve(); await Promise.all([first, second]);
  assert.deepEqual(calls, ['list', 'preflight', 'mark']);
  assert.equal(badge.current().unread, 2);
});

test('push read: no grant, no lookup; failed lookup releases the key for a fresh explicit open', async t => {
  const { h, calls, badge, service } = await readDelivery(t);
  const reply = h.config.nativeReply;
  h.config.nativeReply = r => r.url.includes('/notifications.json') ? json({}, 503) : reply(r);
  await service.markPushNotificationRead(42, 7);
  assert.equal(badge.current().unread, 3);
  h.config.nativeReply = reply;
  await service.markPushNotificationRead(42, 7);
  assert.deepEqual(calls, ['list', 'preflight', 'mark']);
  assert.equal(badge.current().unread, 2);
  h.page.revokeNativeAccountContext();
  await service.markPushNotificationRead(42, 7);
  assert.deepEqual(calls, ['list', 'preflight', 'mark']);
  assert.equal(badge.current().unread, 2);
});

test('push read: independent concurrent marks still decrement both notifications', async t => {
  const { h, badge, gate, service } = await readDelivery(t, 'mark');
  const reply = h.config.nativeReply;
  let lists = 0, second = 0;
  h.config.nativeReply = r => {
    if (r.url.includes('/notifications.json') && ++lists === 2) {
      return json({ notifications: [{ id: 902, notification_type: 2, read: false, topic_id: 43,
        post_number: 4, data: { username: 'fixture' } }] });
    }
    if (r.verb === 'PUT' && r.body === 'id=902') { second++; return json({ success: true }); }
    return reply(r);
  };
  const first = service.markPushNotificationRead(42, 7); await h.drain();
  await service.markPushNotificationRead(43, 4);
  assert.equal(second, 1); assert.equal(badge.current().unread, 2);
  gate.resolve(); await first;
  assert.equal(badge.current().unread, 1); assert.equal(badge.current().highPriority, 0);
});

for (const [type, explicit, expected] of [[6, false, 1], [7, false, 1], [2, true, 0], [6, undefined, 0], [2, undefined, 1]]) {
  test(`push read: high_priority=${explicit} takes precedence over type ${type}`, async t => {
    const { h, badge, service, calls } = await readDelivery(t, '');
    const reply = h.config.nativeReply;
    h.config.nativeReply = r => r.url.includes('/notifications.json') ? json({ notifications: [
      { id: 901, notification_type: type, read: false, topic_id: 42, post_number: 7, high_priority: explicit }
    ] }) : reply(r);
    await service.markPushNotificationRead(42, 7);
    assert.equal(calls.filter(c => c === 'mark').length, 1);
    assert.equal(badge.current().unread, 2); assert.equal(badge.current().highPriority, expected);
  });
}

test('push with and without a floor resolving to the same notification writes and decrements once', async t => {
  const { h, calls, badge, gate, service } = await readDelivery(t, 'mark');
  const first = service.markPushNotificationRead(42, 7); await h.drain();
  const second = service.markPushNotificationRead(42); await h.drain();
  gate.resolve(); await Promise.all([first, second]); await h.drain();
  assert.equal(calls.filter(c => c === 'mark').length, 1);
  assert.equal(badge.current().unread, 2); assert.equal(badge.current().highPriority, 0);
});

test('push read: realtime authoritative badge wins over a delayed mark response', async t => {
  const { h, calls, badge, gate, service } = await readDelivery(t, 'mark');
  const pending = service.markPushNotificationRead(42, 7); await h.drain();
  assert.equal(calls.at(-1), 'mark');
  h.context.MessageBusEventBus.publish({ type: 'message', channel: `/notification/${alice.id}`,
    messageId: 22, siteEpoch: h.site.epoch, sessionVersion: h.context.SessionEventBus.getCurrentVersion(),
    data: { all_unread_notifications_count: 2, unread_high_priority_notifications: 0 } });
  assert.equal(badge.current().unread, 2);
  gate.resolve(); await pending;
  assert.equal(badge.current().unread, 2);
});
for (const trigger of ['hot', 'split']) test(`${trigger} Search releases main Web before search Web, restores only main top on Back`, () => {
  const { web, root, overlay, build } = flows(); root.openWebPage(external);
  const a = build(root); a.view.aboutToAppear(); a.shown(); const first = web.render(a.view);
  first.props.onErrorReceive(requestError(external, -105)); a.view.tryAutomaticDns();
  const target = external + '?next#article'; first.props.onNavigationEntryCommitted({ url: target, isMainFrame: true });
  assert.equal(effects(web, 'dns').at(-1)[1], 1);
  if (trigger === 'hot') { web.f.context.AppStorage.setOrCreate('shortcut', `search|${Date.now()}`); root.consumeQuickAction(); }
  else { root.appIsWide = true; root.openSearch(); }
  assert.equal(root.showSearchFlow, true); assert.equal(a.view.webReady, false); assert.equal(web.config.thirdParty, true);
  assert.equal(effects(web, 'dns').at(-1)[1], 2); a.shown(); assert.equal(a.view.webReady, false);
  overlay.openWebPage('https://second.example.test/'); const b = build(overlay);
  b.shown(); b.view.aboutToAppear(); assert.ok(web.render(b.view)); assert.equal(a.view.webReady, false);
  overlay.closeSearchFlow(); assert.equal(b.view.webReady, false); assert.equal(web.render(a.view).args[0].src, target);
  b.hidden(); b.view.aboutToDisappear(); assert.equal(a.view.webReady, true);
  a.hidden(); a.view.aboutToDisappear(); assert.equal(web.config.thirdParty, true);
  assert.deepEqual(effects(web, 'third-party').map(e => e[1]), [false, true, false, true, false, true]);
  assert.equal(effects(web, 'clear-storage').length, 6);
});

test('covered initial destination cannot prepare Web, even on late shown; non-top never resumes', () => {
  const { web, root, build, main } = flows(); root.openWebPage(external); root.openSearch();
  const a = build(root); a.view.aboutToAppear(); a.shown(); assert.deepEqual(web.events, []);
  main.pushPath({ name: 'native' }); root.closeSearch(); a.shown(); assert.deepEqual(web.events, []);
  main.pop(); a.shown(); assert.ok(web.render(a.view)); a.view.aboutToDisappear();
});

test('inbound topic and confirmed fallback belong to visible Search, acknowledge only on shown and unwind in order', () => {
  const { web, root, overlay, build, main, search, dialogs, marked, push } = flows();
  root.openWebPage(external); const a = build(root); a.view.aboutToAppear(); a.shown(); root.openSearch();
  push('/t/story/42/3'); assert.equal(main.size(), 1); assert.equal(search.size(), 1); assert.deepEqual(marked, []);
  const topic = build(overlay); assert.equal(topic.view.param.topicId, 42); topic.shown(); topic.shown();
  assert.deepEqual(marked, [[42, 3]]);
  push('/latest?q=a#start'); assert.equal(dialogs.length, 1); assert.equal(search.size(), 1);
  dialogs[0].secondaryButton.action(); assert.equal(main.size(), 1); assert.equal(search.size(), 2);
  const b = build(overlay); b.view.aboutToAppear(); assert.equal(b.view.webReady, false); b.shown();
  assert.equal(web.render(b.view).args[0].src, 'https://linux.do/latest?q=a#start'); assert.equal(a.view.webReady, false);
  assert.ok(overlay.consumeBack()); b.hidden(); b.view.aboutToDisappear(); assert.equal(search.routes.at(-1).param.topicId, 42);
  assert.ok(overlay.consumeBack()); assert.equal(overlay.consumeBack(), false); assert.equal(a.view.webReady, false);
  overlay.closeSearchFlow(); assert.equal(a.view.webReady, true); a.view.aboutToDisappear();
});

function delayedAnimations(root) {
  const finishes = [];
  root.getUIContext = () => ({ animateTo(options, change) { change(); finishes.push(options.onFinish); } });
  return () => finishes.shift()();
}

for (const stack of ['main', 'search']) {
  function enter() {
    const f = flows();
    if (stack === 'search') f.root.openSearch();
    return { ...f, dest: () => f.build(stack === 'search' ? f.overlay : f.root) };
  }
  for (const order of ['shown-first', 'foreground-first', 'already-foreground']) {
    test(`${stack}: read needs both matching shown and foreground (${order})`, () => {
      const { push, dest, foreground, marked } = enter();
      if (order !== 'already-foreground') foreground(false);
      push('/t/story/42/7'); const topic = dest();
      assert.deepEqual(marked, []);
      if (order === 'shown-first') topic.shown();
      if (order === 'foreground-first') foreground(true);
      assert.deepEqual(marked, []);
      if (order === 'shown-first') foreground(true); else topic.shown();
      assert.deepEqual(marked, [[42, 7]]);
      topic.shown(); foreground(false); foreground(true);
      assert.deepEqual(marked, [[42, 7]]);
    });
  }
  test(`${stack}: the last cover must disappear, without requiring a second shown`, () => {
    const { root, push, dest, marked, onDisappear } = enter();
    root.openImageViewer([], 0); root.openLoginPage();
    push('/t/story/42/7'); const topic = dest(); topic.shown();
    assert.deepEqual(marked, []);
    root.closeImageViewer(); root.closeLoginPage();
    assert.deepEqual(marked, []);
    onDisappear(); assert.deepEqual(marked, [[42, 7]]);
    topic.shown(); assert.deepEqual(marked, [[42, 7]]);
  });
  for (const cover of ['image', 'sheet', 'background']) {
    test(`${stack}: confirmed Web waits for ${cover}; Back targets the image, not Web`, () => {
      const { web, root, push, dialogs, dest, ticks, onDisappear, foreground } = enter();
      if (cover === 'image') root.openImageViewer([], 0);
      if (cover === 'sheet') root.openLoginPage();
      if (cover === 'background') foreground(false);
      push('/latest'); dialogs[0].secondaryButton.action();
      const b = dest(); b.view.aboutToAppear(); b.shown();
      assert.equal(b.view.webReady, false); assert.deepEqual(web.events, []);
      if (cover === 'image') {
        assert.equal(b.back(), true); assert.deepEqual(ticks, ['backImage']);
        assert.deepEqual(web.events, []); root.closeImageViewer();
      }
      if (cover === 'sheet') { root.closeLoginPage(); assert.deepEqual(web.events, []); onDisappear(); }
      if (cover === 'background') foreground(true);
      assert.equal(web.render(b.view).args[0].src, 'https://linux.do/latest');
      b.hidden(); b.view.aboutToDisappear();
    });
  }
  for (const end of ['inactive', 'replaced', 'popped', 'hidden', 'same-account-new-grant', 'guest-to-login', 'other-intent']) {
    test(`${stack}: covered notification cannot survive ${end}`, () => {
      const { root, push, dest, marked, account, revoke, main, search, dialogs } = enter();
      if (end === 'guest-to-login') revoke();
      root.openImageViewer([], 0); push('/t/story/42/7'); const a = dest(); a.shown();
      if (end === 'inactive') root.activeRoot = false;
      if (end === 'replaced') { push('/t/story/43/3'); dest().shown(); }
      if (end === 'popped') (stack === 'search' ? search : main).pop();
      if (end === 'hidden') a.hidden();
      if (end === 'same-account-new-grant' || end === 'guest-to-login') account.publish(alice.id, alice.username, () => true);
      if (end === 'other-intent') { push('/latest'); dialogs[0].primaryButton.action(); }
      root.closeImageViewer();
      if (end !== 'hidden') a.shown();
      assert.deepEqual(marked, end === 'replaced' ? [[43, 3]] : []);
    });
  }
}

test('search: entrance, interrupted exit, and the current exit each own their own completion', () => {
  const { root, overlay, marked, build, push } = flows(); const finish = delayedAnimations(root);
  root.openSearch(); push('/t/42/7'); const a = build(overlay); a.shown();
  assert.deepEqual(marked, []); finish(); assert.deepEqual(marked, [[42, 7]]);
  root.closeSearch(); root.openSearch(); root.closeSearch();
  push('/t/43/3'); const b = build(root); b.shown();
  finish(); finish(); assert.equal(root.searchFlowMounted, true); assert.deepEqual(marked, [[42, 7]]);
  finish(); assert.equal(root.searchFlowMounted, false); assert.deepEqual(marked, [[42, 7], [43, 3]]);
});

test('search: closing drops its covered read even if the old destination reports shown later', () => {
  const { root, build, overlay, push, marked } = flows(); root.openSearch(); root.openImageViewer([], 0);
  push('/t/42/7'); const a = build(overlay); a.shown(); root.closeSearch(); root.closeImageViewer(); a.shown();
  assert.deepEqual(marked, []);
});

for (const covered of [true, false]) {
  test(`split: reuse only an already shown floor, wait for new floors (image=${covered})`, () => {
    const { root, main, push, marked, build } = flows(); root.appIsWide = true;
    root.selectTopicFromMaster(42, 'story', 'test', 7, true);
    const a = build(root); a.shown(); const prior = main.routes.at(-1);
    if (covered) root.openImageViewer([], 0);
    push('/t/story/42/7'); assert.equal(main.size(), 2); assert.equal(main.routes.at(-1), prior);
    assert.deepEqual(marked, covered ? [] : [[42, 7]]);
    if (covered) root.closeImageViewer();
    assert.deepEqual(marked, [[42, 7]]);
    push('/t/story/42/3'); assert.equal(main.size(), 2); assert.notEqual(main.routes.at(-1), prior);
    const b = build(root); a.hidden(); a.shown(); assert.deepEqual(marked, [[42, 7]]);
    b.shown(); b.shown(); assert.deepEqual(marked, [[42, 7], [42, 3]]);
  });
}

async function cold(t, wide = false) {
  const f = await nativeRootRuntime(t), ui = lifecycle(f), held = Promise.withResolvers();
  f.load('services/quickaction/QuickAction', ['stampQuickAction', 'quickActionOfToken', 'QUICK_ACTION_COMPOSE',
    'QUICK_ACTION_SEARCH', 'QUICK_ACTION_NOTIFICATIONS']);
  const noop = () => {}, cache = { getInstance: () => ({ attachBridge() {} }) };
  Object.assign(f.context, { QUICK_ACTION_KEY: 'shortcut', HOME_COMPOSER_REQUEST_KEY: 'request', HOME_COMPOSE_CATEGORY_ID_KEY: 'category',
    COMPOSER_OVERLAY_VISIBLE_KEY: 'reply', PROFILE_PM_VISIBLE_KEY: 'privateMessage',
    PushTokenUpdateEventBus: { takePending: noop }, AvatarImageCache: cache, ContentImageCache: cache });
  const root = f.page;
  root.searchNavPathStack = navStack();
  Object.assign(root, { getUIContext: ui.getUIContext, ensureIconSymbolsLoaded: noop,
    syncWidePlaceholder: noop, startNetworkRecoveryWatch: noop, navPathStack: navStack(), unsubscribeSiteChanged: noop,
    unsubscribeDownload: noop, unsubscribeDraftDeleted: noop, unsubscribePushNavigation: noop, unsubscribeCurrentUser: noop,
    unsubscribePushTokenUpdate: noop });
  if (wide) {
    root.appIsWide = true;
    rootMethods(f, 'syncWidePlaceholder');
  }
  rootMethods(f, 'aboutToAppear', 'installBottomTabInterception', 'consumeQuickAction', 'openSearch', 'closeSearch',
    'startQuickCompose', 'finishQuickCompose', 'atComposeHome', 'showToast');
  const home = slice(f, 'HomePage', ['aboutToAppear', 'onComposerRequested', 'openComposer', 'closeComposer',
    'handleAudienceChanged', 'clearIncomingTopicsState'], { ...ui, bridge: f.bridge, listQuery: {}, topics: [],
    topicDataSource: { reset() {} }, onPendingScopeChanged: noop, syncSessionVersion: noop, refreshLatestTopics: noop,
    checkVersionAnnouncement: noop, syncActiveFilterIndicator: noop });
  const token = f.context.stampQuickAction('compose', 0), store = f.context.AppStorage, set = store.setOrCreate;
  let mounted = false, opened = 0;
  store.setOrCreate = (key, value) => {
    set(key, value); if (key === 'request' && mounted) home.onComposerRequested();
    if (key === 'composer' && value) opened++;
  };
  f.state.sessionReply = () => held.promise;
  set('shortcut', token); root.aboutToAppear(); mounted = true; home.aboutToAppear(); await f.drain();
  assert.equal(f.sessionReads(), 1); assert.equal(store.get('shortcut'), '');
  return { f, root, home, held, dialogs: ui.dialogs, opened: () => opened,
    duplicate() { set('shortcut', token); root.consumeQuickAction(); } };
}
for (const how of ['ready', 'expired', 'cancel', 'stale', 'manual', 'background', 'search', 'superseded']) {
  test(`cold compose delayed native restore: ${how}`, async t => {
    const { f, root, home, held, dialogs, opened, duplicate } = await cold(t);
    assert.equal(root.isSheetVisible, false); assert.equal(opened(), 0); assert.deepEqual(f.web, []);
    duplicate(); assert.equal(root.isSheetVisible, false); assert.equal(dialogs.length, 0);
    if (how === 'stale') await f.advance(15001);
    if (how === 'manual') { root.openLoginPage(); root.closeLoginPage(); rootSheetDisappear(f)(); }
    if (how === 'background') { await f.foreground(false); await f.foreground(true); }
    if (how === 'search') { root.openSearch(); root.closeSearch(); }
    if (how === 'superseded') { f.state.sessionReply = () => json({ current_user: alice }); root.reloadHostForDoh(); }
    const guest = ['cancel', 'expired'].includes(how);
    held.resolve(guest ? json({}, 401) : json({ current_user: alice })); await root.nativeSessionTask; await f.drain();
    assert.equal(root.isSheetVisible, false); assert.equal(dialogs.length, Number(guest));
    assert.equal(opened(), Number(how === 'ready')); assert.deepEqual(f.web, []);
    if (guest) {
      if (how === 'cancel') { dialogs[0].primaryButton.action(); dialogs[0].secondaryButton.action(); assert.equal(root.isSheetVisible, false); }
      else {
        dialogs[0].secondaryButton.action(); assert.equal(root.activeSheet, 1);
        f.state.sessionReply = () => json({ current_user: alice });
        await renderLoginPage(f).signalLoginSuccess('pageEnd'); await root.nativeSessionTask; await f.drain(); assert.equal(opened(), 0);
      }
    }
    if (how === 'ready') { assert.equal(home.showComposer, true); home.closeComposer(); duplicate(); assert.equal(opened(), 1); }
    assert.ok(f.wire.every(r => r.verb === 'GET' || r.url.includes('/message-bus/')));
  });
}

test('cold compose: a split placeholder is still Home, never a detour', async t => {
  const { root, held, dialogs, opened } = await cold(t, true);
  assert.deepEqual(root.navPathStack.getAllPathName(), ['placeholder']);
  held.resolve(json({ current_user: alice })); await root.nativeSessionTask;
  assert.equal(opened(), 1); assert.equal(dialogs.length, 0);
  assert.deepEqual(root.navPathStack.getAllPathName(), ['placeholder']);
});

for (const detour of ['topic', 'following', 'network']) {
  for (const guest of [false, true]) {
    test(`cold compose: visiting ${detour} and returning cancels the old ${guest ? 'login prompt' : 'editor'}`, async t => {
      const { f, root, held, dialogs, opened } = await cold(t);
      f.load('navigation/AppRoutes', ['buildFollowingFeedRouteParam', 'buildNetworkSettingsRouteParam']);
      f.context.HomePage = f.component('HomePage');
      rootMethods(f, 'selectTopicFromMaster', 'openFollowingFeed');
      root.HomeRoot();
      const home = f.nodes.find(node => node.name === 'HomePage').args[0];
      if (detour === 'topic') home.onTopicClick({ id: 42, title: 'article' });
      if (detour === 'following') home.onOpenFollowingFeed();
      if (detour === 'network') home.onOpenNetworkSettings();
      assert.equal(root.navPathStack.size(), 1);
      root.navPathStack.pop();
      assert.equal(root.navPathStack.size(), 0);
      held.resolve(guest ? json({}, 401) : json({ current_user: alice }));
      await root.nativeSessionTask; await f.drain();
      assert.equal(opened(), 0);
      assert.equal(dialogs.length, 0);
      assert.equal(root.isSheetVisible, false);
      assert.deepEqual(f.web, []);
      assert.ok(f.wire.every(r => r.verb === 'GET' || r.url.includes('/message-bus/')));
    });
  }
}

for (const search of [false, true]) {
  test(`hot compose: busy check explains and preserves ${search ? 'search' : 'detail'} until an explicit retry`, async t => {
    const { f, root, held, home, dialogs, opened } = await cold(t);
    held.resolve(json({ current_user: alice })); await root.nativeSessionTask; await f.drain();
    assert.equal(opened(), 1); home.closeComposer(); await f.advance(1000);
    root.openTopicDetailById(42, 'topic', 'title');
    const detail = root.navPathStack.routes.at(-1);
    if (search) root.openSearch();
    const pending = Promise.withResolvers(), notices = [];
    f.context.promptToast = (_, message) => notices.push(message);
    f.state.sessionReply = () => pending.promise;
    const check = root.checkNativeCurrentUser(); await f.drain();
    assert.equal(root.isCheckingSession, true); assert.equal(root.nativeGuest, false);
    const compose = now => {
      f.context.AppStorage.setOrCreate('shortcut', f.context.stampQuickAction('compose', now));
      root.consumeQuickAction();
    };
    compose(1000); compose(1000);
    pending.resolve(json({ current_user: alice })); await check; await f.drain();
    assert.equal(root.navPathStack.routes.at(-1), detail);
    assert.equal(Boolean(root.showSearchFlow), search);
    assert.equal(opened(), 1); assert.equal(dialogs.length, 0); assert.deepEqual(f.web, []);
    assert.equal(notices.length, 1); assert.match(notices[0], /稍后|重试/);
    await f.advance(1000); compose(2000);
    assert.equal(opened(), 2); assert.equal(root.navPathStack.size(), 0);
  });
}

async function warmDetail(t, guest = false) {
  const ui = await cold(t), { f, root, held, home, dialogs } = ui;
  held.resolve(guest ? json({}, 401) : json({ current_user: alice }));
  await root.nativeSessionTask; await f.drain();
  if (guest) dialogs.pop().primaryButton.action(); else home.closeComposer();
  await f.advance(1000);
  root.openTopicDetailById(42, 'topic', 'title');
  const notices = [], detail = root.navPathStack.routes.at(-1);
  f.context.promptToast = (_, message) => notices.push(message);
  const shortcut = (action = 'compose', time = 1000) => {
    f.context.AppStorage.setOrCreate('shortcut', f.context.stampQuickAction(action, time));
    root.consumeQuickAction();
    assert.equal(f.context.AppStorage.get('shortcut'), '');
  };
  return { ...ui, detail, notices, shortcut };
}

for (const guest of [false, true]) {
  test(`onNewWant before foreground: deliver exactly one ${guest ? 'login prompt' : 'editor'} on resume`, async t => {
    const { f, root, detail, shortcut, dialogs, opened } = await warmDetail(t, guest);
    await f.foreground(false); shortcut(); shortcut();
    assert.equal(root.navPathStack.routes.at(-1), detail);
    assert.equal(opened(), Number(!guest)); assert.equal(dialogs.length, 0);
    await f.foreground(true); await f.foreground(true); shortcut();
    assert.equal(opened(), guest ? 0 : 2); assert.equal(dialogs.length, Number(guest));
    assert.equal(root.isSheetVisible, false); assert.deepEqual(f.web, []);
    assert.ok(f.wire.every(r => r.verb === 'GET' || r.url.includes('/message-bus/')));
  });
}

for (const reason of ['expired', 'search', 'detour', 'replaced grant', 'revoke', 'check', 'foreground recheck']) {
  test(`onNewWant before foreground: no stale compose after ${reason}`, async t => {
    const { f, root, detail, shortcut, dialogs, opened, notices } = await warmDetail(t);
    await f.foreground(false); shortcut();
    const held = Promise.withResolvers();
    f.state.sessionReply = () => held.promise;
    if (reason === 'expired') await f.advance(15001);
    if (reason === 'search') shortcut('search', 1000);
    if (reason === 'detour') { root.openTopicDetailById(56, 'other', 'other'); root.navPathStack.pop(); }
    if (reason === 'replaced grant') f.context.NativeAccountContext.publish(alice.id, alice.username, () => true);
    if (reason === 'revoke') root.revokeNativeAccountContext();
    if (reason === 'check') { root.checkNativeCurrentUser(); await f.drain(); }
    if (reason === 'foreground recheck') root.lastSessionCheckFailed = true;
    await f.foreground(true);
    held.resolve(json({ current_user: alice })); await f.drain(); await f.foreground(true);
    assert.equal(root.navPathStack.routes.at(-1), detail);
    assert.equal(Boolean(root.showSearchFlow), reason === 'search');
    assert.equal(opened(), 1); assert.equal(dialogs.length, 0); assert.deepEqual(f.web, []);
    if (reason.includes('check')) { assert.equal(notices.length, 1); assert.match(notices[0], /重试/); }
  });
}

for (const action of ['cancel', 'login', 'another topic', 'search']) {
  test(`guest hot compose stays over the original detail: ${action}`, async t => {
    const { root, detail, shortcut, dialogs, opened } = await warmDetail(t, true);
    if (action === 'search') root.openSearch();
    shortcut();
    assert.equal(dialogs.length, 1);
    assert.equal(root.navPathStack.routes.at(-1), detail);
    assert.equal(Boolean(root.showSearchFlow), action === 'search');
    if (action === 'cancel') dialogs[0].primaryButton.action();
    if (action === 'another topic') root.openTopicDetailById(47, 'other', 'other');
    if (action === 'search') root.closeSearch();
    dialogs[0].secondaryButton.action();
    assert.equal(root.isSheetVisible, action === 'login');
    assert.equal(opened(), 0);
  });
}

for (const editor of ['pmCompose', 'profileEdit', 'chat']) {
  test(`hot compose cannot discard ${editor} underneath another route`, async t => {
    const { root, shortcut, opened, notices } = await warmDetail(t);
    root.navPathStack.pushPathByName(editor, {});
    root.openTopicDetailById(56, 'other', 'other');
    const routes = root.navPathStack.routes.slice();
    shortcut();
    assert.deepEqual(root.navPathStack.routes, routes);
    assert.equal(opened(), 1); assert.equal(notices.length, 1); assert.match(notices[0], /重试/);
  });
}

for (const cover of ['image', 'reply', 'privateMessage', 'draftOverlay', 'sheet closing', 'composer']) {
  test(`hot compose preserves the current detail under ${cover} and asks for a retry`, async t => {
    const { f, root, detail, shortcut, opened, notices } = await warmDetail(t);
    if (cover === 'image') root.showImageViewer = true;
    else if (cover === 'sheet closing') { root.openLoginPage(); root.closeLoginPage(); }
    else f.context.AppStorage.setOrCreate(cover, true);
    const before = opened();
    shortcut(); shortcut();
    assert.equal(root.navPathStack.routes.at(-1), detail);
    assert.equal(opened(), before); assert.equal(notices.length, 1); assert.match(notices[0], /重试/);
    if (cover === 'sheet closing') rootSheetDisappear(f)();
    root.showImageViewer = false; f.context.AppStorage.setOrCreate(cover, false);
    await f.foreground(true); assert.equal(opened(), before);
    await f.advance(50); shortcut('compose', 1050); assert.equal(opened(), before + 1);
  });
}

test('a canceled, superseded or repeated inbound Web confirmation cannot launch another page', () => {
  const { root, main, search, push, dialogs } = flows(); root.openSearch();
  push('/latest?first'); dialogs[0].primaryButton.action(); dialogs[0].secondaryButton.action();
  assert.equal(search.size(), 0);
  push('/latest?old'); push('/latest?new'); dialogs[1].secondaryButton.action();
  assert.equal(search.size(), 0);
  dialogs[2].secondaryButton.action(); dialogs[2].secondaryButton.action();
  assert.equal(search.size(), 1); assert.equal(search.routes[0].param.url, 'https://linux.do/latest?new');
  push('/latest?late'); root.closeSearch(); dialogs[3].secondaryButton.action(); assert.equal(main.size(), 0);
});

test('revoking an account under Search must not resume a covered Web as a side effect', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f);
  Object.assign(f.page, { getUIContext: ui.getUIContext, searchNavPathStack: navStack() });
  rootMethods(f, 'openSearch', 'closeSearch');
  const visible = []; f.page.mainWebFlow.shown({}, active => visible.push(active));
  f.page.openSearch(); f.page.searchNavPathStack.pushPath({ name: 'private' });
  f.state.sessionReply = () => json({ current_user: null }); await f.page.notificationService.refresh(); await f.drain();
  assert.equal(f.page.searchNavPathStack.size(), 0); assert.deepEqual(visible, [true, false]);
  assert.equal(f.page.showSearchFlow, true); f.page.closeSearch(); assert.deepEqual(visible, [true, false, true]);
});

test('a delayed no-floor lookup cannot resend an already confirmed push mark', async t => {
  const { h, calls, badge, service } = await readDelivery(t, '');
  const reply = h.config.nativeReply, wait = Promise.withResolvers(); let lists = 0;
  h.config.nativeReply = async r => {
    if (r.url.includes('/notifications.json') && ++lists === 1) await wait.promise;
    return reply(r);
  };
  const older = service.markPushNotificationRead(42); await h.drain();
  await service.markPushNotificationRead(42, 7);
  wait.resolve(); await older;
  assert.equal(calls.filter(c => c === 'mark').length, 1);
  assert.equal(badge.current().unread, 2);
});

for (const first of ['push', 'list']) test(`push and list share a single in-flight read: ${first} first`, async t => {
  const { h, calls, badge, gate, service } = await readDelivery(t, 'mark');
  const api = new h.context.NotificationApi(h.bridge);
  const list = () => api.markRead(901), push = () => service.markPushNotificationRead(42, 7);
  const a = first === 'push' ? push() : list(); await h.drain();
  const b = first === 'push' ? list() : push(); await h.drain();
  gate.resolve();
  const results = await Promise.all([a, b]);
  assert.equal(results[first === 'push' ? 1 : 0], true);
  assert.equal(calls.filter(c => c === 'mark').length, 1);
  assert.equal(badge.current().unread, 2);
});
