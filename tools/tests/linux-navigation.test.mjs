import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const indexSource = read('pages/Index.ets');
const searchSource = read('views/components/SearchFlow.ets');
const rootSource = read('views/pages/RootTabPage.ets');
const plain = value => JSON.parse(JSON.stringify(value));

function method(source, name) {
  const match = source.match(new RegExp(`^  (?:private )?${name}\\(`, 'm'));
  assert.ok(match, `production method ${name} exists`);
  const end = source.indexOf('\n  }', match.index) + 4;
  return source.slice(match.index, end);
}

// Lower only ArkUI container syntax. All route conditions, component props and
// callbacks remain the production Builder body; no copy of navigation policy.
function lowerBuilder(source) {
  return source.replace(/(NavDestination|Column)\(\) \{/g, '$1(() => {')
    .replace(/^(\s*)\}\n(\s*)\.(hideTitleBar|width)/gm, '$1})\n$2.$3');
}

function fixture() {
  const storage = new Map(), ticks = [], timers = [], rendered = [];
  const destinations = [];
  let closes = 0;
  const chain = new Proxy({}, { get: (_target, key) => (...args) => {
    if (key === 'onBackPressed') destinations.at(-1).back = args[0];
    return chain;
  } });
  const context = vm.createContext({
    AppConstants: { BASE_URL: 'https://linux.do' }, url: { URL: { parseURL: address => new URL(address) } },
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => {
      storage.set(key, value);
      if (key.endsWith('BackTick')) ticks.push(key);
    } },
    setTimeout: callback => { timers.push(callback); return timers.length; },
    NavPathInfo: class { constructor(name, param) { this.name = name; this.param = param; } },
    NavDestination: callback => { destinations.push({}); callback(); return chain; },
    Column: callback => { callback(); return chain; },
    Text: () => chain, $r: value => value, FlexAlign: { Center: 'center' }
  });
  for (const name of ['TopicDetailPage', 'UserProfilePage', 'ActivityListPage', 'BadgesPage',
    'SolvedPostsPage', 'UserHistoryListPage', 'FollowersListPage', 'RedEnvelopePage', 'WebDestination', 'DohSettingsPage']) {
    context[name] = props => { rendered.push({ name, props }); return chain; };
  }
  function run(code) {
    return vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context);
  }
  for (const path of ['common/constants/StorageKeys.ets', 'services/site/SiteUrl.ets',
    'services/site/ForumProvider.ets', 'services/content/WebAddress.ets',
    'services/credit/RedEnvelopeLink.ets', 'services/content/LinkRouter.ets', 'navigation/AppRoutes.ets']) {
    run(read(path).replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''));
  }
  run(searchSource.slice(searchSource.indexOf('const SEARCH_FLOW_TOPIC_DETAIL'), searchSource.indexOf('@Component')));
  const Root = run(`class Root { ${['consumeTopicDetailBack', 'consumeViewerBack', 'consumeProfilePmBack']
    .map(name => method(rootSource, name)).join('\n')} }; Root`);
  const host = Object.assign(new Root(), {
    bridge: {}, isArkWebReady: true, currentUser: { id: 7, username: 'reader' }, searchBackTick: 0,
    showImageViewer: false, closeSearch: () => closes++
  });
  const start = rootSource.indexOf('        SearchFlow({') + '        SearchFlow('.length;
  const end = rootSource.indexOf('\n        })', start) + '\n        }'.length;
  const props = run(`(function() { return ${rootSource.slice(start, end)}; })`).call(host);
  const methods = searchSource.slice(searchSource.indexOf('  private openTopic('), searchSource.lastIndexOf('}'));
  const Search = run(`class Search { ${methods}\n${lowerBuilder(method(searchSource, 'NavDestinationBuilder'))} }; Search`);
  const stack = [];
  const page = Object.assign(new Search(), {
    ...props, onConsumeOverlayBack: props.onConsumeOverlayBack ?? (() => false), composerVisible: false,
    navPathStack: { pushPath: entry => stack.push(entry), pop: () => stack.pop(), size: () => stack.length,
      getParamByIndex: index => stack[index]?.param }
  });
  const Index = run(`class Index { ${method(indexSource, 'onBackPress')} }; Index`);
  const index = Object.assign(new Index(), {
    activeForumUrl: 'https://linux.do', imageViewerVisible: false,
    searchOverlayVisible: false, homeComposerVisible: false, siteBack: () => false
  });
  function renderTop() {
    rendered.length = 0; destinations.length = 0;
    const route = stack.at(-1);
    page.NavDestinationBuilder(route.name, route.param);
    assert.equal(rendered.length, 1, `route ${route.name} mounts one concrete page`);
    return { ...rendered[0], destination: destinations.at(-1) };
  }
  function overlay(kind, visible = true) {
    if (kind === 'image') host.showImageViewer = visible;
    if (kind === 'composer') { storage.set('composerOverlayVisible', visible); page.composerVisible = visible; }
    if (kind === 'pm') storage.set('profilePmComposerVisible', visible);
  }
  return { index, page, props, host, stack, storage, ticks, timers, renderTop, overlay, closes: () => closes };
}

test('category sheet consumes system Back, closes, then normal root Back can leave the app', () => {
  const s = fixture();
  s.storage.set('categorySheetVisible', true);
  assert.equal(s.index.onBackPress(), true, 'visible category sheet owns Back');
  assert.equal(s.storage.get('categorySheetVisible'), false);
  assert.deepEqual(s.ticks, []);
  assert.equal(s.index.onBackPress(), false);
});

for (const [flag, tick] of [
  ['imageViewerVisible', 'imageViewerBackTick'],
  ['searchOverlayVisible', 'searchOverlayBackTick'],
  ['homeComposerVisible', 'homeComposerBackTick']
]) {
  test(`Index lets ${flag} consume Back before the underlying category sheet`, () => {
    const s = fixture(); s.storage.set('categorySheetVisible', true); s.index[flag] = true;
    assert.equal(s.index.onBackPress(), true);
    assert.deepEqual(s.ticks, [tick]);
    assert.equal(s.storage.get('categorySheetVisible'), true);
  });
}

test('stale legacy forum mirrors do not change the single-root Back ownership', () => {
  const s = fixture();
  for (const activeForumUrl of ['https://www.tangpt.top', '']) {
    s.storage.set('categorySheetVisible', true); s.index.activeForumUrl = activeForumUrl;
    s.index.siteBack = () => { throw new Error('retired reader must not own Back'); };
    assert.equal(s.index.onBackPress(), true);
    assert.equal(s.storage.get('categorySheetVisible'), false);
    assert.equal(s.index.onBackPress(), false);
  }
});

test('RootTabPage supplies a shared consumer that gives root images priority over editor and PM', () => {
  const s = fixture();
  assert.equal(typeof s.props.onConsumeOverlayBack, 'function');
  s.overlay('image'); s.overlay('composer'); s.overlay('pm');
  assert.equal(s.props.onConsumeOverlayBack(), true);
  assert.deepEqual(s.ticks, ['imageViewerBackTick']);
  s.overlay('image', false);
  assert.equal(s.props.onConsumeOverlayBack(), true);
  assert.deepEqual(s.ticks, ['imageViewerBackTick', 'composerOverlayBackTick']);
  s.overlay('composer', false);
  assert.equal(s.props.onConsumeOverlayBack(), true);
  assert.deepEqual(s.ticks, ['imageViewerBackTick', 'composerOverlayBackTick', 'profilePmComposerBackTick']);
  s.overlay('pm', false);
  assert.equal(s.props.onConsumeOverlayBack(), false);
});

for (const [kind, tick] of [['image', 'imageViewerBackTick'], ['composer', 'composerOverlayBackTick'],
  ['pm', 'profilePmComposerBackTick']]) {
  for (const entry of ['destination', 'backTick', 'header']) {
    test(`search ${entry} Back closes ${kind} before popping exactly one page`, () => {
      const s = fixture();
      s.page.openUserProfile('alice', 'Alice', '/avatar/alice/{size}.png', 42);
      if (kind !== 'pm') s.page.openTopic({ id: 17, slug: 'harmony', title: '鸿蒙' });
      const previous = s.stack.slice();
      const screen = s.renderTop();
      const back = entry === 'destination' ? screen.destination.back ?? (() => false)
        : entry === 'backTick' ? () => s.page.handleBackTickChanged() : screen.props.onBack;
      s.overlay(kind);
      const consumed = back();
      if (entry === 'destination') assert.equal(consumed, true, 'NavDestination must consume the overlay return');
      assert.deepEqual(s.ticks, [tick]);
      assert.deepEqual(s.stack, previous, 'overlay return must preserve every search route');
      assert.equal(s.closes(), 0);
      s.overlay(kind, false);
      const normalConsumed = back();
      if (entry === 'destination' && !normalConsumed) s.stack.pop(); // ArkUI default only when not consumed.
      assert.equal(s.stack.length, previous.length - 1, 'one Back must never double pop');
      assert.equal(s.closes(), 0);
    });
  }
}

test('search root Back waits for its close task and does not close while a root overlay is consuming', () => {
  const s = fixture(); s.overlay('image');
  s.page.handleBackTickChanged();
  assert.equal(s.timers.length, 0);
  assert.equal(s.closes(), 0);
  s.overlay('image', false);
  s.page.handleBackTickChanged();
  assert.equal(s.closes(), 0);
  assert.equal(s.timers.length, 1);
  s.timers.shift()();
  assert.equal(s.closes(), 1);
});

for (const [callback, kind, title] of [
  ['onOpenBoosts', 'boosts', 'Boost · alice'],
  ['onOpenReactions', 'reactions', '回应 · alice'],
  ['onOpenVotes', 'votes', '投票 · alice']
]) {
  test(`search profile ${kind} opens the right native history and returns through the same profile`, () => {
    const s = fixture(); s.page.openUserProfile('alice', 'Alice', '/avatar/alice/{size}.png', 42);
    const profileRoute = s.stack[0], profile = s.renderTop();
    assert.equal(typeof profile.props[callback], 'function');
    profile.props[callback]('alice');
    assert.deepEqual(plain(s.stack.at(-1).param), { username: 'alice', kind, title });
    const history = s.renderTop();
    assert.equal(history.name, 'UserHistoryListPage');
    assert.equal(history.props.username, 'alice'); assert.equal(history.props.kind, kind);
    assert.equal(history.props.pageTitle, title);
    history.props.onOpenTopic(81, '目标主题', 9);
    assert.deepEqual(plain(s.stack.at(-1).param), {
      topicId: 81, title: '目标主题', targetPostNumber: 9, highlightTarget: true
    });
    s.renderTop().props.onBack();
    assert.equal(s.stack.length, 2);
    history.props.onBack();
    assert.equal(s.stack.length, 1); assert.equal(s.stack[0], profileRoute);
    assert.equal(s.closes(), 0);
  });
}

for (const [kind, title] of [['following', 'alice 关注的人'], ['followers', '关注 alice 的人']]) {
  test(`search profile ${kind} passes its route and nested user identity without discarding search`, () => {
    const s = fixture(); s.page.openUserProfile('alice', 'Alice', '/avatar/alice/{size}.png', 42);
    const profileRoute = s.stack[0], profile = s.renderTop();
    assert.equal(typeof profile.props.onOpenFollowList, 'function');
    profile.props.onOpenFollowList('alice', kind, title);
    assert.deepEqual(plain(s.stack.at(-1).param), { username: 'alice', kind, title });
    const follow = s.renderTop();
    assert.equal(follow.name, 'FollowersListPage');
    assert.equal(follow.props.username, 'alice'); assert.equal(follow.props.kind, kind);
    assert.equal(follow.props.pageTitle, title);
    follow.props.onOpenUser({ id: 81, username: 'bob', displayName: 'Bob', avatarTemplate: '/bob/{size}.png' });
    const nested = s.renderTop();
    assert.equal(nested.name, 'UserProfilePage');
    assert.equal(nested.props.username, 'bob'); assert.equal(nested.props.seedUserId, 81);
    assert.equal(nested.props.seedDisplayName, 'Bob'); assert.equal(nested.props.seedAvatarTemplate, '/bob/{size}.png');
    nested.props.onBack(); follow.props.onBack();
    assert.equal(s.stack.length, 1); assert.equal(s.stack[0], profileRoute);
    profile.props.onBack();
    assert.equal(s.stack.length, 0); assert.equal(s.closes(), 0);
  });
}


test('search profile web links return through document history, then to the same profile and search', () => {
  const s = fixture();
  s.page.openUserProfile('reader', '', '', 7);
  const profile = s.stack.at(-1);
  s.renderTop().props.onOpenWeb('//example.test/a?b#c', 'Profile');
  const web = s.renderTop();
  assert.equal(web.name, 'WebDestination');
  assert.deepEqual(plain(web.props.param), { url: 'https://example.test/a?b#c', title: 'Profile' });
  let webHistory = 2;
  web.props.onBackReady(() => webHistory-- > 0);
  web.props.onOpenDoh();
  assert.equal(s.renderTop().name, 'DohSettingsPage');
  s.page.handleBackTickChanged();
  assert.equal(webHistory, 2);
  s.page.handleBackTickChanged();
  s.page.handleBackTickChanged();
  assert.equal(s.stack.at(-1).name, 'web');
  s.page.handleBackTickChanged();
  assert.equal(s.stack.at(-1), profile);
  s.page.handleBackTickChanged();
  assert.equal(s.stack.length, 0);
  assert.equal(s.closes(), 0);
});
