import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

function pageWith(f, file, names) {
  const src = readEts('views/' + file);
  const methods = names.map(name => method(src, name)).join('\n');
  return Object.assign(f.run(`new (class { ${lower(methods)} })()`), { accent: { color: '#1264C5' } });
}

function detailLayout(globals = {}, methods = []) {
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
    requiresHdsLayoutSafeAreaAvoidance: () => false,
    ...globals
  });
  f.load('common/ui/FloatingActionLayout');
  f.load('common/ui/SmartReachLayout');
  for (const name of ['RelativeContainer', 'HdsNavigation', 'HdsActionBar', 'TopicScrubber']) {
    f.context[name] = f.component(name);
  }
  const page = Object.assign(pageWith(f, 'pages/TopicDetailPage', [
    'DetailMainContent', 'build', 'replyFabButton', 'replyFabStyle', 'replyFabSymbolModifier',
    'scrollNavButton', 'scrollNavButtonStyle', 'scrollNavSymbolModifier', ...methods
  ]), {
    detail: {}, listScrollable: true, sysBottomInset: 20, currentPostNumber: 1,
    initialListStartOffset: 0, presenceUsers: [],
    incomingNewPostCount: 0, topicReloadPending: false, createdPostRefreshNeeded: false,
    showComposer: false, showFullComposer: false, isRewindowing: false, isLoadingEarlier: false,
    DetailTitleBarContent: () => {}, ReactionUsersSheetBuilder: () => {}, onBack: () => {}
  });
  return { f, page };
}

test('scroll jump buttons stack vertically above the reply FAB on the active thumb side', () => {
  const { f, page } = detailLayout();
  const taps = [];
  Object.assign(page, {
    getHighestPostNumber: () => 189, PostListSection: f.component('Posts'),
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

function scrubberView(f) {
  Object.assign(f.context, {
    Axis: { Vertical: 1 }, SliderBlockType: { SHAPE: 1 }, Rect: class {},
    SliderChangeMode: { Moving: 1, End: 2, Click: 3 }, HitTestMode: { Transparent: 0 },
    SCRUBBER_STACK_WIDTH: 200, ON_DARK_FG: '#fff', SCRIM: '#0004'
  });
  f.context.RelativeContainer = f.component('RelativeContainer');
  f.context.Slider = f.component('Slider');
  return Object.assign(pageWith(f, 'components/TopicScrubber', [
    'build', 'isActive', 'clamp', 'thumbCenterY', 'bubbleAnchorX', 'beginJump', 'endJump',
    'clearJumpTimer', 'syncFromCurrent', 'aboutToAppear', 'aboutToDisappear', 'onSmartReachSideChanged'
  ]), { highestPostNumber: 100, jumpEpoch: 0, jumpTimerId: -1, trackHeightPx: 400 });
}

test('the side track has no idle thumb on either edge and still shows the active floor during a jump', async () => {
  const f = uiFixture({ setTimeout: () => 1, clearTimeout() {} });
  const view = scrubberView(f);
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

// Feed only native measurements, scroll events and service completions into the real builders.
function scrubberFixture(numbers = [1, 2, 3, 4, 5, 6, 7]) {
  const scrolls = [], reads = [], requests = [], timers = new Map();
  let timerId = 0;
  const { f, page } = detailLayout({
    ScrollAlign: { AUTO: 'auto', START: 'start' }, LOG_TAG: 'topic', Log: { i() {} },
    POSTS_CACHED_COUNT: 4,
    CategoryIndex: { find() {}, findParent() {} }, LazyForEach: (source, render) => source.getAll().forEach(render),
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
    TopicService: class {
      getTopicDetail(id, slug, target) {
        return new Promise(resolve => requests.push({ target, resolve }));
      }
    }
  }, [
    'PostListSection', 'getHighestPostNumber', 'lastListIndex', 'updateScrubberFromScroll',
    'normalizeTargetListStartOffsetAtTop', 'tryFlushEarlierPosts', 'clearIncomingBanner',
    'jumpFromScrubber', 'jumpToFirstPost', 'jumpToPostNumber', 'scrollToListIndexBelowTitleBar', 'scrollToPageBottom',
    'armTargetFlash', 'rewindowToPost', 'invalidateEarlierPrefetch', 'updateLastVisitedAnchor'
  ]);
  for (const name of ['List', 'ListItem', 'ListFooter', 'TopicSummaryCard', 'TopicPostItem']) {
    f.context[name] = f.component(name);
  }
  f.load('common/ui/ImmersiveTitleBarLayout');
  f.load('services/topic/PostStreamPager');
  f.load('services/topic/PostDataSource');
  f.run(readEts('views/pages/TopicDetailPage').match(/^const POST_LIST_.*;$/gm).join('\n'));
  const detail = floors => ({ id: 9, slug: 'fixture', highestPostNumber: 7,
    posts: floors.map(postNumber => ({ id: 100 + postNumber, postNumber })) });
  Object.assign(page, {
    detail: detail(numbers), draftPageActive: true, topicRequestEpoch: 0, earlierEpoch: 0,
    dataSource: f.run('new PostDataSource()'), postCount: numbers.length, pendingPosts: [], pendingEarlier: [],
    hasMorePosts: numbers.at(-1) < 7, atListEnd: false, sysTopInset: 39, lastVisitedSnapshot: 0,
    currentUser: { id: 0 }, flashClearTimerId: -1, flashTargetPostId: 0,
    getTitle: () => 'Topic', getTags: () => [], getTopicMetaText: () => '', showsLotteryNotice: () => false,
    readController: { onVisibleRange: (...range) => reads.push(range) }, loadMorePosts() {},
    scroller: {
      getItemIndex: () => -1,
      scrollToIndex(index, smooth, align, options) { scrolls.push([index, smooth, align, options?.extraOffset]); }
    }
  });
  page.dataSource.reset(page.detail.posts);
  page.build();
  const list = f.nodes.find(n => n.name === 'List').props;
  const regular = f.nodes.find(n => n.name === 'TopicPostItem').args[0].onJumpToPost;
  const view = Object.assign(scrubberView(f), f.nodes.find(n => n.name === 'TopicScrubber').args[0]);
  view.aboutToAppear();
  const render = () => {
    f.nodes.length = 0;
    view.build();
    return f.nodes.find(n => n.name === 'Slider');
  };
  const sync = () => { view.currentPostNumber = page.currentPostNumber; view.syncFromCurrent(); };
  const range = (start, end) => { list.onScrollIndex(start, end); sync(); };
  const resize = height => list.onSizeChange({}, { width: 360, height });
  const rect = (y, height) => {
    page.scroller.getItemRect = index => index === numbers.length ? { x: 0, y, width: 360, height } : undefined;
  };
  const tap = async target => {
    render().props.onChange(target, f.context.SliderChangeMode.Click);
    await new Promise(setImmediate);
  };
  return { f, page, view, list, regular, render, tap, resize, range, sync, rect, scrolls, reads, requests, detail, timers };
}

test('scrubber edge: repeated short tails reach footer, both tops include summary, middle and regular jumps stay AUTO', async () => {
  const s = scrubberFixture();
  s.resize(780);
  s.range(0, 3);
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [7, true, 'start', -95], 'offscreen target is the post, not the footer');
  s.range(4, 7);
  s.rect(700, 180);
  for (let i = 0; i < 2; i++) {
    const readCount = s.reads.length;
    await s.tap(7);
    assert.deepEqual(s.scrolls.shift(), [8, true, 'start', -95]);
    assert.equal(s.page.atListEnd, false);
    assert.equal(s.page.currentPostNumber, 4, 'no synthetic end until the List reports it');
    assert.equal(s.render().args[0].value, 4);
    assert.equal(s.reads.length, readCount);
    assert.deepEqual(s.reads.at(-1), [3, 6]);
    s.range(4, 8);
    s.list.onReachEnd(); s.sync();
    assert.equal(s.render().args[0].value, 7);
    await s.tap(1);
    assert.deepEqual(s.scrolls.shift(), [0, true, undefined, undefined]);
    s.range(0, 4);
    assert.equal(s.render().args[0].value, 1);
    await s.tap(4);
    assert.deepEqual(s.scrolls.shift(), [4, true, 'auto', undefined]);
    assert.equal(s.page.flashTargetPostId, 104);
    s.range(4, 7);
  }
  await s.regular(7);
  s.range(0, 4);
  await s.regular(1);
  assert.deepEqual(s.scrolls, [[7, true, 'auto', undefined], [1, true, 'auto', undefined]]);
  assert.equal(s.requests.length, 0);
});

test('scrubber edge: #1 includes the summary even when the first post is visible', async () => {
  const s = scrubberFixture();
  for (const start of [4, 1]) {
    s.range(start, 7);
    await s.tap(1);
    assert.deepEqual(s.scrolls.shift(), [0, true, undefined, undefined]);
    assert.equal(s.page.flashTargetPostId, 0);
  }
});

test('scrubber edge: long final post starts below title on repeat and from a sliver, even with gaps', async () => {
  const s = scrubberFixture([1, 4, 7]);
  s.resize(780);
  for (const [start, y] of [[3, 95], [2, 775]]) {
    s.range(start, 3); s.rect(y, 2300);
    await s.tap(7);
    assert.equal(s.page.flashTargetPostId, 107);
  }
  assert.deepEqual(s.scrolls.splice(0), [[3, true, 'start', -95], [3, true, 'start', -95]]);
  s.page.initialListStartOffset = 95;
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [3, true, 'start', -0]);
  s.page.initialListStartOffset = 0;
  // The footer isn't necessarily in the visible range yet. Verify the reserved row against its real builder.
  s.f.nodes.length = 0;
  Object.assign(pageWith(s.f, 'components/ListFooter', ['build', 'displayMessage']), { message: 'end' }).build();
  const footerHeight = s.f.nodes.find(n => n.name === 'Row').props.height;
  s.rect(500, 780 - 95 - footerHeight - 28 - 20 + 1);
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [3, true, 'start', -95], 'one vp too tall with title, footer and bottom inset');
  s.resize(781);
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [4, true, 'start', -95], 'same item fits after resize');
});

test('scrubber edge: unknown measurements, pending section and later windows cannot shortcut to footer', async () => {
  const s = scrubberFixture();
  s.range(4, 7); s.rect(700, 160);
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [7, true, 'start', -95], 'unmeasured List');
  s.resize(780);
  for (const [y, height] of [[700, 0], [700, -1], [700, NaN], [700, Infinity], [700, undefined],
    [780, 150], [-160, 160], [NaN, 160]]) {
    s.rect(y, height);
    await s.tap(7);
    assert.deepEqual(s.scrolls.shift(), [7, true, 'start', -95]);
  }
  s.page.scroller.getItemRect = () => undefined;
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [7, true, 'start', -95]);
  s.page.scroller.getItemRect = () => { throw Error('unbound'); };
  await s.tap(7);
  assert.deepEqual(s.scrolls, []);
  s.rect(700, 160); s.page.pendingPosts = [{ id: 99 }];
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [7, true, 'start', -95]);
  s.page.pendingPosts = []; s.page.hasMorePosts = true;
  await s.tap(7);
  assert.deepEqual(s.scrolls.shift(), [7, true, 'auto', undefined]);
  s.page.hasMorePosts = false; s.page.detail.highestPostNumber = 6;
  await s.tap(6);
  assert.deepEqual(s.scrolls.shift(), [6, true, 'auto', undefined], 'max does not match the real tail');
});

test('scrubber edge: invalid, detached and busy callbacks have no effects', async () => {
  const s = scrubberFixture();
  s.range(4, 7); s.resize(780); s.rect(700, 180);
  for (const value of [0, -1, NaN, 1.5, 8, Infinity]) {
    const jump = s.view.onJump(value);
    assert.equal(s.requests.length, 0);
    await jump;
  }
  for (const [key, value] of [['draftPageActive', false], ['isRewindowing', true], ['isLoading', true], ['detail', undefined]]) {
    const old = s.page[key]; s.page[key] = value;
    for (const target of [1, 4, 7]) await s.view.onJump(target);
    s.page[key] = old;
  }
  assert.deepEqual(s.scrolls, []);
  assert.deepEqual(s.requests, []);
  assert.equal(s.page.flashTargetPostId, 0);
});

test('scrubber edge: unloaded endpoints keep the actual jump pending until the window settles', async () => {
  for (const target of [1, 7]) {
    const s = scrubberFixture([3, 4, 5]);
    s.range(1, 2);
    await s.tap(target);
    assert.deepEqual(s.requests.map(r => r.target), [target]);
    assert.equal(s.page.rewindowingToTop, target === 1);
    s.range(2, 3);
    assert.equal(s.render().args[0].value, target);
    assert.ok(s.f.nodes.some(n => n.name === 'LoadingProgress'));
    assert.deepEqual(s.scrolls, []);
    s.requests[0].resolve({ success: true, data: s.detail(target === 1 ? [1, 2] : [6, 7]) });
    await new Promise(setImmediate);
    assert.equal(s.page.initialListIndex, target === 1 ? 0 : 2);
    assert.equal(s.page.flashTargetPostId, target === 1 ? 0 : 107);
    assert.equal(s.render().args[0].value, 4, 'settles to actual prop until the rebuilt List reports its range');
    assert.equal(s.view.jumping, false);
  }
});

test('scrubber edge: no teardown state writes or late settle after reappearing on the other side', async () => {
  const s = scrubberFixture([3, 4, 5]);
  const fields = new Set([...readEts('views/components/TopicScrubber').matchAll(/@State private (\w+)/g)].map(m => m[1]));
  const guarded = new Proxy(s.view, { set(obj, key, value) {
    if (fields.has(key)) throw Error(`teardown wrote @State ${key}`);
    return Reflect.set(obj, key, value);
  } });
  await s.tap(7);
  const lateTimer = s.timers.get(s.view.jumpTimerId);
  guarded.aboutToDisappear();
  assert.equal(s.timers.size, 0);
  s.view.currentPostNumber = 4; s.view.smartReachLeftHanded = true;
  s.view.aboutToAppear();
  assert.equal(s.render().props.blockColor, s.f.context.Color.Transparent);
  assert.ok(s.view.trackAlignRules.left);
  s.render().props.onChange(3, s.f.context.SliderChangeMode.Moving);
  s.requests[0].resolve({ success: true, data: s.detail([6, 7]) });
  lateTimer(); await new Promise(setImmediate);
  assert.equal(s.render().args[0].value, 3);
  assert.equal(s.view.dragging, true);
  guarded.aboutToDisappear();
  s.view.aboutToAppear();
  assert.equal(s.render().args[0].value, 4);
  assert.equal(s.render().props.width, 24);
  s.view.getUIContext = () => ({ animateTo: (_, change) => change() });
  s.view.smartReachLeftHanded = false;
  s.view.onSmartReachSideChanged();
  assert.ok(s.view.trackAlignRules.right);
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

for (const kind of ['home', 'drawer']) test(`${kind} feed and period chips scroll without an overscroll strip`, () => {
  const f = uiFixture({ Axis: { Horizontal: 'horizontal' }, ScrollDirection: { Horizontal: 'horizontal' },
    FeedKey: { TOP: 'top' }, TOP_PERIOD_OPTIONS: [{ value: 'weekly', label: 'week' }],
    DEFAULT_TOP_PERIOD: 'weekly', FEED_CHIP_STRIP_HEIGHT: 38, filterRequiresLogin: () => false,
    LengthMetrics: { vp: x => x }, describeTopicListQuery: () => 'top' });
  for (const name of ['List', 'ListItem', 'ChoiceChip']) f.context[name] = f.component(name);
  const feeds = () => [{ key: 'top', label: 'top' }];
  if (kind === 'home') {
    const home = pageWith(f, 'pages/HomePage', ['QuickFeedStrip']);
    Object.assign(home, { listQuery: { filter: 'top' }, quickFeeds: feeds }); home.QuickFeedStrip();
  } else {
    const drawer = pageWith(f, 'components/CategoryDrawer', ['FilterSection', 'TopPeriodChips', 'ConfirmBar']);
    Object.assign(drawer, { draft: { filter: 'top' }, allFeeds: feeds, hasActiveConditions: () => false,
      isFilterBlocked: () => false, effectiveTopPeriod: () => 'weekly', isDirty: () => false, sysBottomInset: 10 });
    drawer.FilterSection(); drawer.ConfirmBar();
  }
  const strips = f.nodes.filter(n => (n.props.listDirection ?? n.props.scrollable) === 'horizontal');
  assert.equal(strips.length, kind === 'home' ? 2 : 3);
  for (const strip of strips) {
    assert.equal(strip.props.scrollBar, 'Off'); assert.equal(strip.props.edgeEffect, 'None');
  }
});
