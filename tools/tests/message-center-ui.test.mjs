import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';
import { messagePageFixture } from './helpers/message-page-vm.mjs';

test('bottom navigation renders 话题/版块/消息/我的 with stable destinations and a message icon', () => {
  const f = messagePageFixture('BottomTabBar'), selected = [];
  f.page.onSelect = id => selected.push(id); f.mount();
  assert.deepEqual(f.labels(), ['话题', '版块', '消息', '我的']);
  const items = f.nodes.filter(n => n.name === 'Column' && n.props.onClick);
  for (const item of items) item.props.onClick();
  assert.deepEqual(selected, [1, 2, 3]);
  assert.equal(f.nodes.find(n => n.name === 'SymbolGlyph' && n.args[0] === 'sys.symbol.message')?.args[0], 'sys.symbol.message');
});

test('desktop quick action says 消息 while its installed action ID remains compatible', () => {
  const strings = JSON.parse(readFileSync(new URL('../../entry/src/main/resources/base/element/string.json', import.meta.url))).string;
  assert.equal(strings.find(x => x.name === 'shortcut_notifications').value, '消息');
  const config = JSON.parse(readFileSync(new URL('../../entry/src/main/resources/base/profile/shortcuts_config.json', import.meta.url)));
  const shortcut = config.shortcuts.find(x => x.shortcutId === 'notifications');
  assert.equal(shortcut.label, '$string:shortcut_notifications');
  assert.equal(shortcut.wants[0].parameters.arkdo_action, 'notifications');
});

test('reselecting 话题 requests scroll only on the active home tab; other selections do not lose the feed position', () => {
  const f = messagePageFixture('BottomTabBar'), changes = [];
  f.page.onSelect = id => changes.push(id);
  f.page.onHomeReselect = () => changes.push('top');
  f.mount();
  const tap = label => f.find('Text', label).parent.props.onClick();
  tap('话题');
  f.page.current = 3; f.render();
  tap('话题');
  assert.deepEqual(changes, ['top', 0]);
});

function center(props = {}) {
  assert.ok(existsSync(new URL('../../entry/src/main/ets/views/pages/MessageCenterPage.ets', import.meta.url)), 'native message center exists');
  return messagePageFixture('MessageCenterPage', { props: { isLoggedIn: true, hasCheckedSession: true, ...props } });
}

test('message center has a single 消息 title and separate 提醒/私信/聊天/佬友 panels', () => {
  const f = center(); f.mount();
  const chips = () => f.nodes.filter(n => n.name === 'ChoiceChip');
  assert.deepEqual(chips().map(n => n.args[0].label), ['提醒', '私信', '聊天', '佬友']);
  assert.equal(f.nodes.filter(n => n.name === 'HdsNavigation').length, 1);
  assert.equal(f.find('HdsNavigation').props.titleBar.content.title.mainTitle, '消息');
  assert.equal(f.find('NotificationPage').args[0].embedded, true);
  for (const [label, component, kind] of [['私信', 'MessageInboxPage', 'private'], ['聊天', 'MessageInboxPage', 'chat'], ['佬友', 'FollowersListPage', 'following']]) {
    chips().find(n => n.args[0].label === label).args[0].onTap(); f.render();
    const props = f.find(component).args[0];
    assert.equal(props.embedded, true); assert.equal(props.username, 'alice');
    assert.equal(component === 'MessageInboxPage' ? props.inboxKind : props.kind, kind);
    assert.equal(f.nodes.some(n => n.name === 'NotificationPage'), false);
  }
});

test('guests, checking sessions and unready host never mount private data readers', () => {
  for (const props of [{ isLoggedIn: false, username: '' }, { isLoggedIn: false, username: '', isCheckingSession: true },
    { isLoggedIn: true, username: '' }, { isArkWebReady: false }, { isCheckingSession: true }, { hasCheckedSession: false }]) {
    const f = center(props); f.mount();
    assert.equal(f.nodes.some(n => ['NotificationPage', 'MessageInboxPage', 'FollowersListPage'].includes(n.name)), false);
    if (props.isLoggedIn === false && !props.isCheckingSession) {
      f.find('Button', '立即登录').props.onClick(); assert.equal(f.loginRequests(), 1);
    }
  }
});

test('guest login uses the same reachable action in both tabs and waits for profile session checks', () => {
  const f = center({ isLoggedIn: false, username: '' });
  f.mount();
  const message = f.find('Button', '立即登录');
  assert.ok(message.props.height >= 42);
  let logins = 0;
  const profile = f.run(`new (class { ${lower(method(readEts('views/pages/ProfilePage'), 'AnonymousContent'))} })()`);
  Object.assign(profile, { getAnonymousTitle: () => '登录 LINUX DO', getAnonymousSubtitle: () => '游客',
    isCheckingSession: true, hasCheckedSession: false, onLoginClick: () => logins++ });
  f.nodes.length = 0;
  profile.AnonymousContent();
  assert.equal(f.find('Button', '立即登录'), undefined);
  assert.ok(f.find('LoadingProgress'));
  profile.hasCheckedSession = true;
  f.nodes.length = 0;
  profile.AnonymousContent();
  const button = f.find('Button', '立即登录');
  assert.equal(button.props.height, message.props.height);
  assert.deepEqual({ ...button.props.padding }, { ...message.props.padding });
  assert.ok(f.labels().includes('跨设备同步阅读进度'));
  button.props.onClick();
  assert.equal(logins, 1);
});

test('an unconfirmed session failure hides all account readers and offers an explicit session retry', () => {
  const f = center({ sessionCheckFailed: true }), retried = [];
  f.page.onRetrySession = () => retried.push(true); f.mount();
  assert.equal(f.nodes.some(n => ['NotificationPage', 'MessageInboxPage', 'FollowersListPage'].includes(n.name)), false);
  const state = f.find('LoadStateView'); assert.equal(state.args[0].showRetry, true);
  state.args[0].onRetry(); assert.deepEqual(retried, [true]);
  assert.equal(f.find('HdsNavigation').props.titleBar.content.menu, undefined);
});

test('message center recovery keeps the explanation and action together without exposing private panels', () => {
  const state = { isLoggedIn: false, username: '', hasCheckedSession: true, isCheckingSession: false,
    isArkWebReady: true, hostReadyEpoch: 1, sessionCheckFailed: true, recovery: 'verify-login' };
  const attempts = [];
  const f = center({ readHostState: () => state, onRetrySession: () => attempts.push(state.recovery) });
  f.mount();
  for (const [recovery, title, button] of [['verify-login', '需要访问验证', '手动验证'],
    ['login', '登录状态未确认', '重新登录'], ['verify', '需要访问验证', '手动验证']]) {
    state.recovery = recovery;
    f.storage('MESSAGE_CENTER_HOST_TICK', attempts.length + 1); f.render();
    assert.ok(f.find('Scroll'));
    assert.ok(f.labels().includes(title));
    assert.equal(f.labels().some(label => label.includes('5 分钟')), recovery === 'verify-login');
    assert.equal(f.nodes.some(n => ['NotificationPage', 'MessageInboxPage', 'FollowersListPage'].includes(n.name)), false);
    assert.equal(f.nodes.filter(n => n.name === 'Button').length, 1);
    const action = f.find('Button', button);
    assert.ok(action.props.height >= 44);
    action.props.onClick();
  }
  assert.deepEqual(attempts, ['verify-login', 'login', 'verify']);
  assert.equal(f.loginRequests(), 0);
  state.sessionCheckFailed = false;
  f.storage('MESSAGE_CENTER_HOST_TICK', 4); f.render();
  assert.ok(f.labels().includes('登录后查看消息'));
  assert.equal(f.find('Button', '手动验证'), undefined);
  f.find('Button', '立即登录').props.onClick();
  assert.equal(f.loginRequests(), 1);
});

test('account/source changes have distinct subtree keys, and logout immediately hides all readers', () => {
  const f = center(); f.mount(); const aliceReminder = f.keys.at(-1);
  f.find('ChoiceChip', '私信').args[0].onTap(); f.render(); const alicePrivate = f.keys.at(-1);
  f.find('ChoiceChip', '聊天').args[0].onTap(); f.render(); const aliceChat = f.keys.at(-1);
  f.page.username = 'bob'; f.render(); const bobChat = f.keys.at(-1);
  assert.equal(new Set([aliceReminder, alicePrivate, aliceChat, bobChat]).size, 4);
  f.page.isLoggedIn = false; f.render();
  assert.equal(f.nodes.some(n => ['NotificationPage', 'MessageInboxPage', 'FollowersListPage'].includes(n.name)), false);
});

test('private compose, following feed and all native destinations stay connected to the host', () => {
  const f = center(), calls = [];
  Object.assign(f.page, { onOpenTopic: (...x) => calls.push(['topic', ...x]), onOpenChat: (...x) => calls.push(['chat', ...x]),
    onOpenUser: (...x) => calls.push(['user', ...x]), onComposePrivateMessage: () => calls.push(['compose']),
    onOpenFollowingFeed: () => calls.push(['feed']), onBack: () => calls.push(['back']) });
  f.mount(); const reminders = f.find('NotificationPage').args[0];
  reminders.onOpenTopic(42, 'hello', '标题', 7); reminders.onOpenChat(8, 'bob'); reminders.onOpenUser('bob');
  f.find('ChoiceChip', '私信').args[0].onTap(); f.render();
  const inbox = f.find('MessageInboxPage').args[0]; inbox.onOpenTopic(43, '私信'); inbox.onOpenChat(9, '群聊');
  f.find('HdsNavigation').props.titleBar.content.menu.value[0].content.action();
  f.find('ChoiceChip', '佬友').args[0].onTap(); f.render();
  f.find('FollowersListPage').args[0].onOpenUser({ id: 2, username: 'carol' });
  f.find('HdsNavigation').props.titleBar.content.menu.value[0].content.action();
  f.find('HdsNavigation').props.titleBar.content.backIcon.action();
  assert.deepEqual(calls, [['topic', 42, 'hello', '标题', 7], ['chat', 8, 'bob'], ['user', 'bob'],
    ['topic', 43, undefined, '私信'], ['chat', 9, '群聊'], ['compose'], ['user', 'carol'], ['feed'], ['back']]);
});

test('center owns one top spacer and one bottom reserve, excluding the tab bar on wide screens', () => {
  const f = center(); f.page.sysBottomInset = 24; f.mount();
  assert.deepEqual(f.nodes.filter(n => n.name === 'Blank').map(n => n.props.height), [64, 76]);
  const panel = f.find('NotificationPage');
  assert.equal(panel.parent.props.layoutWeight, 1);
  assert.equal(panel.parent.props.clip, true);
  f.page.appIsWide = true; f.render();
  assert.deepEqual(f.nodes.filter(n => n.name === 'Blank').map(n => n.props.height), [64, 24]);
});

test('empty reminder state takes only remaining height below its filters', () => {
  const f = messagePageFixture('NotificationPage', { props: { embedded: true } }); f.mount();
  assert.equal(f.find('LoadStateView').parent.props.layoutWeight, 1);
  assert.notEqual(f.find('ChoiceChip').parent.parent, f.find('LoadStateView').parent);
});

function rootFixture() {
  const disk = new Map(), listeners = [];
  const f = uiFixture({ AppStorage: { get: key => disk.get(key), setOrCreate(key, value) {
    disk.set(key, value); for (const listener of listeners) listener(key, value);
  } }, NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } } });
  f.load('navigation/AppRoutes'); f.load('common/constants/StorageKeys');
  f.context.MessageCenterSection = { REMINDERS: 0, PRIVATE: 1, CHAT: 2, FOLLOWING: 3 };
  f.context.BottomTabId = { HOME: 0, CATEGORIES: 1, NOTIFICATIONS: 2, PROFILE: 3 };
  for (const name of ['CategoriesPage', 'MessageCenterPage', 'NotificationPage', 'MessageInboxPage', 'ProfilePage']) f.context[name] = f.component(name);
  const source = readEts('views/pages/RootTabPage');
  const Root = f.run(`class Root {${lower(method(source, 'NavDestinationBuilder'))}\n${[
    'handleBottomTabSelect', 'syncBottomTabForTop', 'onMessageCenterHostChanged', 'readMessageCenterHostState'
  ].map(name => method(source, name)).join('\n')}}; Root`);
  const calls = [];
  const page = Object.assign(new Root(), { activeRoot: true, currentUser: { id: 1, username: 'alice' }, hasCheckedSession: true, isCheckingSession: false,
    isArkWebReady: true, bridge: {}, popNavigation: () => calls.push(['back']),
    openTopicDetailById: (...args) => calls.push(['topic', ...args]), openChat: (...args) => calls.push(['chat', ...args]),
    openUserProfile: (...args) => calls.push(['user', ...args]), openFollowingFeed: () => calls.push(['feed']),
    checkCurrentUser: () => calls.push(['retry-session']),
    navPathStack: { pushPath: route => calls.push(['push', route]), size: () => 1 } });
  const state = (field, value) => {
    const declaration = new RegExp(`@State\\s+@Watch\\('([^']+)'\\)\\s+private ${field}[?:]`).exec(source);
    assert.ok(declaration, `Root must publish ${field} changes to mounted destinations`);
    page[field] = value; page[declaration[1]]();
  };
  return { ...f, page, calls, state, listeners, disk };
}

test('the message bottom tab opens the current account and reaches the private inbox and compose action', () => {
  const root = rootFixture();
  root.page.handleBottomTabSelect(root.context.BottomTabId.NOTIFICATIONS);
  const [, route] = root.calls.at(-1);
  assert.equal(route.name, root.run('AppRouteName.NOTIFICATIONS'));
  root.page.NavDestinationBuilder(route.name, route.param);
  root.page.syncBottomTabForTop({ pathInfo: route });
  assert.equal(root.page.showBottomTab, true);
  assert.equal(root.page.bottomTabIndex, root.context.BottomTabId.NOTIFICATIONS);
  const props = root.nodes.find(n => n.name === 'MessageCenterPage').args[0];
  const f = center(props); f.mount();
  assert.equal(f.find('ChoiceChip', '提醒').args[0].selected, true);
  f.find('ChoiceChip', '私信').args[0].onTap(); f.render();
  const inbox = f.find('MessageInboxPage').args[0];
  assert.equal(inbox.username, 'alice');
  assert.equal(inbox.inboxKind, 'private');
  f.find('HdsNavigation').props.titleBar.content.menu.value.find(x => x.content.label === '新建私信').content.action();
  assert.equal(root.calls.at(-1)[1].name, root.run('AppRouteName.PM_COMPOSE'));
});

test('live Root host state reaches an already-mounted destination for account switches, checking, ready recovery and logout', () => {
  const root = rootFixture(); root.page.NavDestinationBuilder(root.run('AppRouteName.NOTIFICATIONS'), { source: 'bottomTab' });
  const props = root.nodes.find(n => n.name === 'MessageCenterPage').args[0];
  assert.equal(typeof props.readHostState, 'function');
  const f = center(props); f.mount();
  root.listeners.push((_key, value) => { f.storage('MESSAGE_CENTER_HOST_TICK', value); f.render(); });
  root.state('currentUser', { id: 2, username: 'bob' });
  assert.equal(f.find('NotificationPage').args[0].username, 'bob');
  const bobKey = f.keys.at(-1);
  root.state('isCheckingSession', true); assert.equal(f.find('NotificationPage'), undefined);
  root.state('isCheckingSession', false); assert.ok(f.find('NotificationPage'));
  root.state('isArkWebReady', false); assert.equal(f.find('NotificationPage'), undefined);
  root.state('isArkWebReady', true); root.state('hostReadyEpoch', 2);
  assert.notEqual(f.keys.at(-1), bobKey);
  root.state('lastSessionCheckFailed', true); assert.equal(f.find('NotificationPage'), undefined);
  f.find('LoadStateView').args[0].onRetry(); assert.deepEqual(root.calls.at(-1), ['retry-session']);
  root.state('lastSessionCheckFailed', false); assert.ok(f.find('NotificationPage'));
  root.state('currentUser', undefined); assert.equal(f.find('NotificationPage'), undefined);
  assert.ok(f.find('Button', '立即登录'));
});

test('returning from a native conversation refreshes the active center panel without losing its selected section', () => {
  const root = rootFixture(); root.page.NavDestinationBuilder(root.run('AppRouteName.NOTIFICATIONS'), { source: 'bottomTab' });
  const props = root.nodes.find(n => n.name === 'MessageCenterPage').args[0], f = center(props); f.mount();
  f.find('ChoiceChip', '私信').args[0].onTap(); f.render();
  const previousKey = f.keys.at(-1);
  const previousRefresh = f.find('MessageInboxPage').args[0].refreshVersion;
  root.listeners.push((_key, value) => { f.storage('MESSAGE_CENTER_HOST_TICK', value); f.render(); });
  const shown = root.nodes.find(n => n.name === 'NavDestination').props.onShown;
  assert.equal(typeof shown, 'function'); shown();
  assert.equal(f.keys.at(-1), previousKey, 'refresh must not destroy filter/scroller state');
  assert.ok(f.find('MessageInboxPage').args[0].refreshVersion > previousRefresh);
  assert.equal(f.find('MessageInboxPage').args[0].inboxKind, 'private');
});

test('every authenticated section has an explicit refresh action, even when its list is empty', () => {
  const f = center(); f.mount();
  for (const [label, component] of [['提醒', 'NotificationPage'], ['私信', 'MessageInboxPage'], ['聊天', 'MessageInboxPage'], ['佬友', 'FollowersListPage']]) {
    f.find('ChoiceChip', label).args[0].onTap(); f.render();
    const previousKey = f.keys.at(-1), previousRefresh = f.find(component).args[0].refreshVersion;
    const refresh = f.find('HdsNavigation').props.titleBar.content.menu?.value.find(item => item.content.label === '刷新消息');
    assert.ok(refresh, `${label} can be refreshed without leaving the section`);
    refresh.content.action(); f.render();
    assert.equal(f.keys.at(-1), previousKey);
    assert.ok(f.find(component).args[0].refreshVersion > previousRefresh);
  }
  assert.equal(f.writes(), 0);
});

test('URL-only badge notifications use the same in-app router as a post link', () => {
  const root = rootFixture(); const links = []; root.page.handleOpenLink = address => links.push(address);
  root.page.NavDestinationBuilder(root.run('AppRouteName.NOTIFICATIONS'), { source: 'bottomTab' });
  const panel = center(root.nodes.find(n => n.name === 'MessageCenterPage').args[0]); panel.mount();
  const args = panel.find('NotificationPage').args[0];
  assert.equal(typeof args.onOpenLink, 'function'); args.onOpenLink('/badges/2/helper?x=1#top');
  assert.deepEqual(links, ['/badges/2/helper?x=1#top']);
});
