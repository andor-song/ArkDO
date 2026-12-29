import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { messagePageFixture, flushMessages, messageOk } from './helpers/message-page-vm.mjs';

test('Home ActiveFilterBar renders active filter summary, opens sheet on tap, and resets in one tap', () => {
  const storage = new Map();
  const f = uiFixture({
    AppStorage: { setOrCreate: (k, v) => storage.set(k, v) },
    Curve: { EaseOut: 'ease-out' },
    clampUnit: v => Math.min(1, Math.max(0, v))
  });
  f.load('common/constants/StorageKeys');
  f.load('services/site/FeedPrefs');
  f.load('services/topic/TopicListQuery');
  const source = readEts('views/pages/HomePage');
  const methods = [
    'ActiveFilterBar', 'syncActiveFilterIndicator', 'clearActiveFilter',
    'handleDrawerDragUpdate', 'handleDrawerDragEnd'
  ].map(name => lower(method(source, name))).join('\n');
  const Home = f.run(`class Home { ${methods} }; Home`);
  let reloads = 0, closed = 0, animated = 0;
  const page = Object.assign(new Home(), {
    accent: { color: '#1264C5', surface: '#E8F1FE' },
    listQuery: { filter: 'hot', category: { id: 9, name: '积分乐园' }, tag: undefined, topPeriod: undefined },
    draftQuery: { filter: 'hot', category: { id: 9, name: '积分乐园' }, tag: undefined, topPeriod: undefined },
    showSideBar: true, drawerMounted: true, drawerProgress: 1, listViewportH: 800,
    resetAndReload: () => { reloads++; },
    closeCategorySheet: () => { closed++; },
    animateDrawer: () => { animated++; }
  });

  page.syncActiveFilterIndicator();
  assert.equal(storage.get('homeFilterActive'), true);

  page.ActiveFilterBar();
  const texts = f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]);
  assert.ok(texts.some(t => t.includes('热门') && t.includes('积分乐园')));
  assert.ok(texts.includes('重置'));

  // Tapping summary reopens category sheet
  const editTarget = f.nodes.find(n => n.props.accessibilityText?.startsWith('当前筛选：'));
  editTarget.props.onClick();
  assert.equal(storage.get('categorySheetVisible'), true);

  // Pull-down drawer interaction: small drag rebounds, large drag closes
  page.handleDrawerDragUpdate(60);
  assert.ok(page.drawerProgress < 1 && page.drawerProgress > 0.8);
  page.handleDrawerDragEnd(40, 100);
  assert.equal(animated, 1);
  assert.equal(closed, 0);
  page.handleDrawerDragEnd(150, 600);
  assert.equal(closed, 1);

  // Tapping reset restores default query and clears active indicator
  const resetBtn = f.nodes.find(n => n.props.accessibilityText === '重置筛选条件');
  resetBtn.props.onClick();
  assert.equal(reloads, 1);
  assert.equal(page.listQuery.filter, 'latest');
  assert.equal(page.listQuery.category, undefined);
  page.syncActiveFilterIndicator();
  assert.equal(storage.get('homeFilterActive'), false);
});

test('BottomTabBar uses filled active icons, shows filter dot, and reselects active tab in place', () => {
  const f = messagePageFixture('BottomTabBar');
  const selected = [], reselected = [];
  f.page.onSelect = tab => selected.push(tab);
  f.page.onTabReselect = tab => reselected.push(tab);
  f.page.homeFilterActive = true;
  f.page.current = 3; // PROFILE active
  f.mount();
  f.page.unread = 0;
  f.render();

  // Active profile uses person_fill; inactive home uses house
  const symbols = f.nodes.filter(n => n.name === 'SymbolGlyph').map(n => n.args[0]);
  assert.equal(symbols[0], 'sys.symbol.house');
  assert.equal(symbols[3], 'sys.symbol.person_fill');

  // Filter active indicator dot is shown on 筛选 when homeFilterActive is true
  assert.equal(f.nodes.filter(n => n.name === 'Circle').length, 1);

  // Tapping active PROFILE tab triggers onTabReselect(3) instead of popping back to HOME
  f.find('Text', '我的').parent.props.onClick();
  assert.deepEqual(selected, []);
  assert.deepEqual(reselected, [3]);
});

test('RootTabPage replaces between primary tabs without stacking and hides back button on bottomTab entry', () => {
  const stack = [{ name: 'notifications', param: { source: 'bottomTab' } }];
  const ops = [];
  const f = uiFixture({
    AppStorage: { get: () => 0, setOrCreate() {} },
    NavPathInfo: class { constructor(name, param) { this.name = name; this.param = param; } }
  });
  f.load('navigation/AppRoutes');
  f.load('common/constants/StorageKeys');
  f.context.BottomTabId = { HOME: 0, CATEGORIES: 1, NOTIFICATIONS: 2, PROFILE: 3 };
  for (const name of ['CategoriesPage', 'MessageCenterPage', 'ProfilePage']) f.context[name] = f.component(name);
  const source = readEts('views/pages/RootTabPage');
  const Root = f.run(`class Root { ${lower(method(source, 'NavDestinationBuilder'))}\n${method(source, 'handleBottomTabSelect')} }; Root`);
  const page = Object.assign(new Root(), {
    currentUser: { id: 1, username: 'alice' },
    isArkWebReady: true, hasCheckedSession: true, isCheckingSession: false, lastSessionCheckFailed: false,
    getAnonymousUser: () => ({ id: 0, username: '' }),
    readMessageCenterHostState: () => ({}),
    pushCoordinator: { disableForLogout: async () => {} },
    navPathStack: {
      size: () => stack.length,
      getAllPathName: () => stack.map(x => x.name),
      replacePath: (info, animated) => { ops.push(['replace', info.name, animated]); stack[stack.length - 1] = info; },
      pushPath: (info, animated) => { ops.push(['push', info.name, animated]); stack.push(info); }
    }
  });

  // Switching from NOTIFICATIONS -> CATEGORIES -> PROFILE replaces top route without growing stack
  page.handleBottomTabSelect(1);
  page.handleBottomTabSelect(3);
  assert.deepEqual(ops, [['replace', 'categories', false], ['replace', 'profile', false]]);
  assert.equal(stack.length, 1);

  // BottomTab entry hides back button on CategoriesPage and ProfilePage
  f.nodes.length = 0;
  page.NavDestinationBuilder('categories', { source: 'bottomTab' });
  assert.equal(f.nodes.find(n => n.name === 'CategoriesPage').args[0].showBackButton, false);

  // BottomTab entry hides back button; non-bottomTab entry keeps back button
  f.nodes.length = 0;
  page.NavDestinationBuilder('profile', { source: 'bottomTab' });
  assert.equal(f.nodes.find(n => n.name === 'ProfilePage').args[0].showBackButton, false);

  f.nodes.length = 0;
  page.NavDestinationBuilder('profile', { source: 'homeSwipe' });
  assert.equal(f.nodes.find(n => n.name === 'ProfilePage').args[0].showBackButton, true);
});

test('ImmersiveFloatingActionButtonModifier falls back to solid card_bg instead of transparent when glass is off', () => {
  const f = uiFixture({
    ButtonModifier: class {},
    BlurStrategy: { ENABLE: 1, DISABLE: 0 },
    BlurStyle: { COMPONENT_REGULAR: 1 },
    ActionBarStyle: class { constructor(o) { Object.assign(this, o); } },
    LengthMetrics: { vp: v => v }
  });
  f.load('common/ui/FabGlassPrefs');
  f.load('common/ui/ImmersiveActionBarStyle');

  const record = () => {
    const props = {};
    const inst = new Proxy({}, { get: (_, k) => v => { props[k] = v; return inst; } });
    return { props, inst };
  };

  assert.equal(f.run('FAB_GLASS_ENABLED_DEFAULT'), true);

  const glass = record();
  f.run('buildImmersiveFloatingActionButtonModifier(true, 28)').applyNormalAttribute(glass.inst);
  assert.equal(glass.props.backgroundEffect.radius, 28);
  assert.equal(glass.props.backgroundColor, f.context.Color.Transparent);

  const solid = record();
  f.run('buildImmersiveFloatingActionButtonModifier(false, 28)').applyNormalAttribute(solid.inst);
  assert.equal(solid.props.backgroundEffect.radius, 0);
  assert.equal(solid.props.backgroundColor, 'app.color.card_bg');
  assert.equal(solid.props.borderColor, 'app.color.border');
});

test('TopicPostItem PostAuthorHeader renders 楼主 badge and tappable #postNumber floor permalink', () => {
  const f = uiFixture({
    BADGE_GOLD: '#E5A50A',
    Curve: { EaseInOut: 'ease' }
  });
  for (const name of ['UserAvatar', 'Image', 'FaIconView', 'HolographicText', 'Circle']) {
    f.context[name] = f.component(name);
  }
  const source = readEts('views/components/TopicPostItem');
  const Header = f.run(`class Header { ${lower(method(source, 'PostAuthorHeader'))} }; Header`);
  const copied = [];
  const item = Object.assign(new Header(), {
    accent: { color: '#1264C5', surface: '#E8F1FE' },
    post: { id: 101, postNumber: 18, author: { id: 7, username: 'op' } },
    getAuthorName: () => '楼主昵称',
    statusEmojiUrl: () => '',
    badgeIconDefs: () => [],
    isTopicOwner: () => true,
    getUsername: () => 'op',
    hasUserTitle: () => false,
    hasReplyTo: () => false,
    getRelativeTime: () => '3 分钟前',
    isPostRead: () => false,
    breatheDim: false,
    breathing: false,
    onCopyPostLink: p => copied.push(p.postNumber),
    openUser() {}
  });
  item.PostAuthorHeader();
  const texts = f.nodes.filter(n => n.name === 'Text');
  assert.ok(texts.some(n => n.args[0] === '楼主'));
  const floorNode = texts.find(n => n.args[0] === '#18');
  assert.ok(floorNode);
  floorNode.props.onClick();
  assert.deepEqual(copied, [18]);
});

test('MessageCenterPage exposes 全部已读 in 提醒 when unread > 0 and triggers NotificationPage.markAllRead', async () => {
  const center = messagePageFixture('MessageCenterPage', {
    props: { isLoggedIn: true, hasCheckedSession: true, showBackButton: false }
  });
  center.mount();
  assert.equal(center.find('HdsNavigation').props.titleBar.content.backIcon, undefined);
  const menuItems = center.find('HdsNavigation').props.titleBar.content.menu.value;
  const markAllBtn = menuItems.find(x => x.content.label === '全部已读');
  assert.ok(markAllBtn, '提醒 menu offers 全部已读 when unread reminders exist');
  markAllBtn.content.action();
  center.render();
  assert.equal(center.find('NotificationPage').args[0].markAllVersion, 1);

  const notif = messagePageFixture('NotificationPage', {
    props: { embedded: true },
    read: async () => messageOk([{ id: 1, read: false, title: '新回复' }])
  });
  notif.mount();
  await flushMessages();
  assert.equal(notif.page.items[0].read, false);
  notif.prop('markAllVersion', 1);
  await flushMessages();
  assert.equal(notif.writes(), 1);
  assert.equal( notif.page.items[0].read, true);
});

test('SiteService parses category descriptionText/topicCount/topicsWeek and CategoryFavoritePrefs toggles cleanly', async () => {
  const f = uiFixture({
    ChallengeState: { NONE: 'none' },
    forwardFailure: r => r,
    unexpectedResponse: () => ({ success: false })
  });
  f.load('services/site/SiteService');
  const payload = JSON.stringify({
    categories: [{
      id: 9, name: '福利羊毛', color: 'D97706', text_color: 'FFFFFF',
      description_text: '分享<b>优惠</b>与抽奖活动', topic_count: 14200, topics_week: 412
    }],
    top_tags: [{ id: 1, name: '抽奖' }]
  });
  const service = f.run(`new SiteService({ getJson: async () => ({ success: true, statusCode: 200, challengeState: 'none', data: ${JSON.stringify(payload)} }) })`);
  const res = await service.getSiteMetadata();
  assert.equal(res.success, true);
  assert.equal(res.data.categories[0].descriptionText, '分享 优惠 与抽奖活动');
  assert.equal(res.data.categories[0].topicCount, 14200);
  assert.equal(res.data.categories[0].topicsWeek, 412);

  const disk = new Map(), storage = new Map();
  const favVm = uiFixture({
    Log: { i() {} },
    AppStorage: { get: k => storage.get(k), setOrCreate: (k, v) => storage.set(k, v) },
    AppSettingsStore: {
      acquire: () => ({}),
      getString: (_, k) => disk.get(k),
      putString: (_, k, v) => disk.set(k, v)
    }
  });
  favVm.load('common/constants/StorageKeys');
  favVm.load('services/site/CategoryFavoritePrefs');
  const Prefs = favVm.run('CategoryFavoritePrefs');
  Prefs.resetForTest();
  assert.deepEqual([...Prefs.load({})], []);
  assert.equal(Prefs.toggle({}, 9), true);
  assert.equal(Prefs.toggle({}, 15), true);
  assert.deepEqual([...Prefs.getIds({})], [15, 9]);
  assert.equal(Prefs.isFavorite(9, {}), true);
  assert.equal(Prefs.toggle({}, 9), false);
  assert.deepEqual([...Prefs.getIds({})], [15]);
});
