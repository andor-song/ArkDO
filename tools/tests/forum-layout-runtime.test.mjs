import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

function pageWith(f, file, names) {
  const src = readEts('views/' + file);
  const methods = names.map(name => method(src, name)).join('\n');
  return Object.assign(f.run(`new (class { ${lower(methods)} })()`), { accent: { color: '#1264C5' } });
}

test('scroll jump buttons stack vertically above the reply FAB on the active thumb side', () => {
  const f = uiFixture({
    SCROLL_NAV_BUTTON_SIZE: 40,
    SCROLL_NAV_BUTTON_GAP: 8,
    SCROLL_NAV_FAB_GAP: 10,
    SCROLL_NAV_SIDE_MARGIN: 22,
    SHOW_LOADING_CAPSULE: false,
    INCOMING_BANNER_HEIGHT: 34,
    INCOMING_BANNER_LIFT: 24,
    REPLYING_PRESENCE_BAR_HEIGHT: 32,
    IMMERSIVE_ACTION_BAR_BLUR_DISABLED: 0,
    ImmersiveLightArea: { TITLE_BAR: 0 },
    HdsNavigationTitleMode: { MINI: 0 },
    NavigationMode: { Stack: 0 },
    LayoutSafeAreaType: { SYSTEM: 0 },
    LayoutSafeAreaEdge: { TOP: 0, BOTTOM: 1 },
    SheetSize: { MEDIUM: 0, LARGE: 1 },
    HitTestMode: { Transparent: 0 },
    Curve: { EaseOut: 0 },
    TransitionEffect: new Proxy(() => ({}), { get: () => new Proxy(() => ({}), { get: () => () => ({}) }) }),
    BlurStyle: { NONE: 0 },
    LengthMetrics: { vp: v => v },
    ColorMetrics: { rgba: (...v) => v },
    SymbolGlyphModifier: class { fontSize() {} fontColor() {} },
    ActionBarButton: class { constructor(opts) { Object.assign(this, opts); } },
    ActionBarStyle: class { constructor(opts) { Object.assign(this, opts); } },
    safeResourceColor: c => c,
    buildImmersiveFloatingActionButtonModifier: () => ({}),
    buildImmersiveTitleBarStyle: () => ({}),
    requiresHdsComponentSafeArea: () => false,
    requiresHdsLayoutSafeAreaAvoidance: () => false
  });
  f.load('common/ui/FloatingActionLayout');
  f.load('common/ui/SmartReachLayout');
  for (const name of ['RelativeContainer', 'HdsNavigation', 'HdsActionBar', 'TopicScrubber']) {
    f.context[name] = f.component(name);
  }
  const taps = [];
  const page = Object.assign(pageWith(f, 'pages/TopicDetailPage', [
    'DetailMainContent', 'build', 'replyFabButton', 'replyFabStyle', 'replyFabSymbolModifier',
    'scrollNavButton', 'scrollNavButtonStyle', 'scrollNavSymbolModifier'
  ]), {
    detail: {}, listScrollable: true, sysBottomInset: 20, currentPostNumber: 1,
    getHighestPostNumber: () => 189, initialListStartOffset: 0, presenceUsers: [],
    incomingNewPostCount: 0, topicReloadPending: false, createdPostRefreshNeeded: false,
    showComposer: false, showFullComposer: false, isRewindowing: false, isLoadingEarlier: false,
    PostListSection: f.component('Posts'), DetailTitleBarContent: () => {},
    ReactionUsersSheetBuilder: () => {}, onBack: () => {},
    jumpToFirstPost: () => taps.push(1), scrollToPageBottom: () => taps.push(189),
    openComposerForTopic: () => taps.push('reply')
  });
  for (const leftHanded of [false, true]) {
    page.smartReachLeftHanded = leftHanded;
    page.replyFabAlignRules = f.run(`smartReachBottomAlignRules(${leftHanded})`);
    f.nodes.length = 0;
    page.build();
    const fab = f.nodes.find(n => n.props.id === 'smartReachReplyFab');
    const navCol = f.nodes.find(n => n.props.id === 'readingNavigation');
    assert.ok(fab && navCol);
    const side = leftHanded ? 'left' : 'right';
    assert.ok(fab.props.alignRules[side], `reply FAB anchors to ${side}`);
    assert.ok(navCol.props.alignRules[side], `jump buttons anchor to same ${side} side as reply FAB`);
    assert.equal(navCol.name, 'Column');
    assert.equal(navCol.props.margin.bottom, fab.props.margin.bottom + 52 + 10);
    assert.equal(navCol.props.margin.right, fab.props.margin.right + 26 - 20);
    const bars = f.nodes.filter(n => n.name === 'HdsActionBar');
    assert.equal(bars.length, 3);
    for (const bar of bars) {
      assert.equal(bar.args[0].actionBarStyle.margin, 0,
        "fixed-size floating buttons must not overflow their hit-test containers with HDS margins");
    }
    taps.length = 0;
    for (const bar of bars) bar.args[0].primaryButton.onClick();
    assert.deepEqual(taps, ['reply', 1, 189]);
  }
});

test('the side track has no idle thumb on either edge and still shows the active floor during a jump', async () => {
  const f = uiFixture({
    Axis: { Vertical: 1 }, SliderBlockType: { SHAPE: 1 }, Rect: class {},
    SliderChangeMode: { Moving: 1, End: 2, Click: 3 }, HitTestMode: { Transparent: 0 },
    SCRUBBER_STACK_WIDTH: 200, ON_DARK_FG: '#fff', SCRIM: '#0004',
    setTimeout: () => 1, clearTimeout() {}
  });
  f.context.RelativeContainer = f.component('RelativeContainer');
  f.context.Slider = f.component('Slider');
  const view = Object.assign(pageWith(f, 'components/TopicScrubber', [
    'build', 'isActive', 'clamp', 'thumbCenterY', 'bubbleAnchorX', 'beginJump', 'endJump',
    'clearJumpTimer', 'syncFromCurrent'
  ]), { highestPostNumber: 100, jumpEpoch: 0, jumpTimerId: -1, trackHeightPx: 400 });
  const render = () => {
    f.nodes.length = 0;
    view.build();
    return f.nodes.find(n => n.name === 'Slider').props;
  };
  for (const left of [false, true]) {
    view.smartReachLeftHanded = left;
    for (const floor of [1, 42, 100]) {
      view.currentPostNumber = floor;
      view.syncFromCurrent();
      const idle = render();
      assert.equal(idle.blockColor, f.context.Color.Transparent);
      assert.equal(idle.selectedColor, idle.trackColor);
      assert.ok(idle.trackThickness <= 2 && idle.width >= 24);
      assert.match(idle.accessibilityText, new RegExp(`第 ${floor} 楼`));
      assert.equal(f.nodes.some(n => n.name === 'Text'), false);
    }
    const jumps = [];
    view.onJump = async floor => { jumps.push(floor); };
    render().onChange(33, f.context.SliderChangeMode.Moving);
    const moving = render();
    assert.equal(moving.blockColor, view.accent.color);
    assert.ok(f.nodes.some(n => n.name === 'Text' && n.args[0] === '33 楼'));
    moving.onChange(33, f.context.SliderChangeMode.End);
    assert.equal(render().blockColor, view.accent.color);
    assert.deepEqual(jumps, [33]);
    await Promise.resolve();
    assert.equal(render().blockColor, f.context.Color.Transparent);
  }
});

test('floor indicator skips a floor fully covered by the title bar, preserving gaps and the pinned end', () => {
  const f = uiFixture({ immersiveTitleBarBottomOffset: top => top + 56 });
  const page = Object.assign(pageWith(f, 'pages/TopicDetailPage', ['updateScrubberFromScroll', 'lastListIndex']), {
    sysTopInset: 39, postCount: 4, hasMorePosts: false, pendingPosts: [], atListEnd: false,
    scroller: { getItemIndex: (x, y) => y > 95 && y < 98 ? 2 : 1 },
    dataSource: { totalCount: () => 4, getData: i => ({ postNumber: [59, 61, 62, 63][i] }) },
    getHighestPostNumber: () => 63
  });
  page.updateScrubberFromScroll(1, 4);
  assert.equal(page.currentPostNumber, 61);
  for (const miss of [-1, 5]) {
    page.scroller.getItemIndex = () => miss;
    page.updateScrubberFromScroll(1, 4);
    assert.equal(page.currentPostNumber, 59);
  }
  page.scroller.getItemIndex = () => { throw Error('List unmounted'); };
  page.updateScrubberFromScroll(2, 4);
  assert.equal(page.currentPostNumber, 61);
  page.atListEnd = true;
  page.updateScrubberFromScroll(2, 5);
  assert.equal(page.currentPostNumber, 63);
});

test('floor slider ignores stale completions and reconciles with the actual viewport after failure or timeout', () => {
  const timers = new Map();
  let next = 0;
  const f = uiFixture({ setTimeout(fn) { timers.set(++next, fn); return next; }, clearTimeout(id) { timers.delete(id); } });
  const view = Object.assign(pageWith(f, 'components/TopicScrubber', [
    'beginJump', 'endJump', 'clearJumpTimer', 'clamp', 'syncFromCurrent', 'aboutToDisappear'
  ]), { jumpEpoch: 0, highestPostNumber: 100, currentPostNumber: 5, sliderValue: 25, jumpTimerId: -1 });
  const first = view.beginJump(25);
  view.sliderValue = 80;
  const last = view.beginJump(80);
  view.endJump(first);
  assert.equal(view.jumping, true, 'old completion must not clear a newer target');
  view.currentPostNumber = 75;
  view.syncFromCurrent();
  assert.equal(view.sliderValue, 80);
  view.endJump(last);
  assert.equal(view.sliderValue, 75);
  view.sliderValue = 40;
  view.beginJump(40);
  timers.get(next)();
  assert.equal(view.sliderValue, 75);
  assert.equal(timers.size, 0);
  const cancelled = view.beginJump(39);
  view.aboutToDisappear();
  view.currentPostNumber = 10;
  view.endJump(cancelled);
  assert.equal(view.sliderValue, 75);
});

test('a failed category fetch can retry in place without clearing a search or duplicating requests', async () => {
  const f = uiFixture({ LOG_TAG: 'test' });
  const requests = [];
  const page = Object.assign(pageWith(f, 'pages/HomePage', ['loadSiteMetadataIfNeeded', 'retryCategories']), {
    isArkWebReady: true, bridge: { canFetch: () => true }, categories: [], categoryEpoch: 0,
    categoryState: 'waiting', categoryIndex: { loadIfNeeded: () => new Promise(resolve => requests.push(resolve)) }
  });
  const drawer = Object.assign(pageWith(f, 'components/CategoryDrawer', ['CategoryStatus']), {
    categoryQuery: '技术', onRetryCategories: () => page.retryCategories()
  });
  const render = () => {
    f.nodes.length = 0;
    drawer.categoryState = page.categoryState;
    drawer.CategoryStatus();
    return f.nodes.find(n => n.name === 'Button' && n.args[0] === '重试');
  };
  const first = page.loadSiteMetadataIfNeeded();
  assert.equal(page.categoryState, 'loading');
  assert.equal(render(), undefined);
  requests[0](null);
  await first;
  const retry = render();
  assert.ok(retry);
  retry.props.onClick(); retry.props.onClick();
  assert.equal(requests.length, 2);
  requests[1]([{ id: 7, name: '技术' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.categories[0].id, 7);
  assert.equal(page.categoryState, 'ready');
  assert.equal(drawer.categoryQuery, '技术');
  page.hostLoadFailed = true;
  let reconnects = 0;
  page.onRetryConnection = () => reconnects++;
  page.retryCategories();
  assert.equal(reconnects, 1);
});

test('failed or superseded site requests cannot poison the retry or cache', async () => {
  const requests = [];
  const f = uiFixture({ Log: { i() {} }, SiteService: class {
    getSiteMetadata() { return new Promise((resolve, reject) => requests.push({ resolve, reject })); }
  } });
  f.load('services/site/CategoryIndex');
  const load = () => f.run("new CategoryIndex().loadIfNeeded({}, true, false, 'test')");
  const result = id => ({ success: true, data: { categories: [{ id }], topTags: [{ name: String(id) }] } });
  const first = load();
  requests[0].reject(new Error('offline'));
  assert.equal(await first, null);
  const stale = load();
  f.run('CategoryIndex.clearCache()');
  const latest = load();
  requests[1].resolve(result(1));
  assert.equal(await stale, null);
  const joined = load();
  assert.equal(requests.length, 3);
  requests[2].resolve(result(2));
  for (const value of [await latest, await joined, await load()]) assert.equal(value[0].id, 2);
  assert.equal(f.run('CategoryIndex.topTags()[0].name'), '2');
});

test('collapsing the first-page pins preserves pagination, unread updates and inserted topics', () => {
  const f = uiFixture();
  f.load('services/topic/TopicDataSource');
  const data = f.run('new TopicDataSource()');
  const visible = () => Array.from({ length: data.totalCount() }, (_, i) => data.getData(i).id);
  const added = [];
  data.registerDataChangeListener({ onDataAdd: i => added.push(i), onDataReloaded() {} });
  data.reset([{ id: 1, pinned: true }, { id: 2, pinned: true }, { id: 3 }]);
  data.setPinnedCollapsed(true);
  assert.deepEqual(visible(), [3]);
  data.getAll()[0].unseen = false;
  data.appendUnique([{ id: 1 }, { id: 4, pinned: true }]);
  assert.deepEqual(added, [1]);
  data.prependOrReplace([{ id: 5 }, { id: 2 }]);
  assert.deepEqual(visible(), [5, 2, 3, 4]);
  data.setPinnedCollapsed(false);
  assert.deepEqual(visible(), [5, 2, 1, 3, 4]);
  assert.equal(data.getData(2).unseen, false);
  data.reset([{ id: 8, pinned: true }, { id: 9 }], true);
  assert.deepEqual(visible(), [9]);
});
