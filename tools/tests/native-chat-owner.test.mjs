import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, readEts } from './helpers/arkui-vm.mjs';
import { alice, bob, chatRoot, fixture, KeyboardAvoidMode, ScrollSource, ScrollState, settle, watchChatWrites } from './helpers/native-root-account.mjs';
import { messageOk, messageFailure } from './helpers/message-page-vm.mjs';

const pageSource = readEts('views/pages/ChatPage');
const json = value => messageOk(JSON.stringify(value));
const row = (id, message, user = bob) => ({ id, message, user, created_at: '2026-12-15T06:10:01Z' });
const history = (messages, more = false) => json({ messages, meta: { can_load_more_past: more } });
const read = id => `/chat/api/channels/8/read?message_id=${id}`;

// One VM per host; several destinations can overlap on its single bridge. Only the
// verified-authority boundary, wire, stack, UI and clock are synthetic. In particular,
// do NOT refresh ChatPage's plain inputs after mounting (QA54).
function host() {
  const f = fixture(), root = chatRoot(f), c = f.context;
  const context = c.NativeAccountContext, bus = c.MessageBusEventBus;
  const paths = [], gets = [], posts = [], reads = [], subscriptions = [], scrolls = [], windows = [], notices = [];
  const downloads = [];
  root.startDownload = address => downloads.push(address);
  let center, destination, stream = 0;
  function hold(queue, path, body) {
    const request = { ...Promise.withResolvers(), path, body };
    queue.push(request);
    return request.promise;
  }
  Object.assign(root.bridge, {
    getJson: path => hold(gets, path), postJson: (path, body) => hold(posts, path, JSON.parse(body)),
    putJson: path => hold(reads, path), subscribeChannel: (path, cursor) => subscriptions.push([stream, path, cursor]),
    unsubscribeChannel: path => subscriptions.push([stream, path])
  });
  root.navPathStack = { pushPath: path => paths.push(path), pop: () => paths.pop(), size: () => paths.length,
    getAllPathName: () => paths.map(path => path.name), getParamByIndex: index => paths[index]?.param };
  Object.assign(c, {
    KeyboardAvoidMode, ScrollSource, ScrollState,
    NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } },
    MessageCenterPage: props => { center = props; }, ChatPage: props => { destination = props; },
    window: { getLastWindow: () => hold(windows), AvoidAreaType: { TYPE_KEYBOARD: 1 } },
    Scroller: class {
      isAtEnd() {
        if (viewport.atEnd === undefined) throw Error('list not attached');
        return viewport.atEnd;
      }
      scrollEdge(edge) { scrolls.push(edge); }
      scrollToIndex(...args) { scrolls.push(args); }
    },
    showToast: (_, text) => notices.push(text), BRAND_BLUE: 'blue', ON_DARK_FG: 'white',
    immersiveTitleBarContentTopSpacer: () => 64, requiresHdsLayoutSafeAreaAvoidance: () => true,
    requiresHdsComponentSafeArea: () => true, buildImmersiveTitleBarStyle: () => ({})
  });
  const viewport = { atEnd: true };
  for (const name of ['Curve', 'Edge', 'ScrollAlign', 'TextAlign',
    'CopyOptions', 'EnterKeyType', 'ImmersiveLightArea', 'HdsNavigationTitleMode', 'NavigationMode',
    'LayoutSafeAreaType', 'LayoutSafeAreaEdge']) c[name] = new Proxy({}, { get: (_, key) => key });
  for (const name of ['HdsNavigation', 'List', 'UserAvatar', 'TextArea']) c[name] = f.component(name);
  c.ListItem = child => {
    const index = f.nodes.length;
    f.component('ListItem')(child);
    // onVisibleAreaChange has thresholds before the callback.
    const chain = new Proxy({}, { get: (_, key) => (...args) => {
      f.nodes[index].props[key] = args.at(-1);
      return chain;
    } });
    return chain;
  };
  f.load('services/network/UserFacingError', ['friendlyFailure', 'rawFailure']);
  f.load('services/content/HtmlText', ['HtmlText']);
  f.load('common/utils/RelativeTime', ['RelativeTime']);
  f.load('services/chat/ChatService', ['ChatService', 'parseChatMessage']);
  const code = pageSource.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/@(?:Component|Builder|State|StorageProp)(?:\([^)]*\))?\s*/g, '').replace('export struct ChatPage', 'class ChatPage');
  const Page = f.run(`(() => { ${lower(code)}\nreturn ChatPage; })()`);
  const screen = { id: 422, mode: KeyboardAvoidMode.OFFSET, modes: [] };
  // Distinct UIContext wrappers can point to the same native window (QA86).
  const ui = surface => ({ getHostContext() {}, getWindowId: () => surface.id,
    getKeyboardAvoidMode: () => surface.mode,
    setKeyboardAvoidMode(mode) { surface.mode = mode; surface.modes.push(mode); },
    px2vp: n => n, animateTo: (_, fn) => fn() });
  function publish(user = alice) {
    stream++;
    const live = { valid: true };
    const authority = { owns: () => live.valid, subscribeRevoked: () => () => {} };
    const session = { verifiedAuthority: () => authority, dispose() { live.valid = false; } };
    root.nativeAccountSession = session;
    assert.equal(root.publishNativeAccountContext(session, { state: 'ready', user, client: {} }), true);
    root.currentUser = { ...user };
    return live;
  }
  function open(id = 8, title = '原会话') {
    root.NavDestinationBuilder(c.AppRouteName.NOTIFICATIONS, {});
    const count = paths.length;
    center.onOpenChat(id, title);
    return paths[count];
  }
  function create(route, surface = screen) {
    destination = undefined;
    root.NavDestinationBuilder(route.name, route.param);
    assert.ok(destination, 'production Chat destination');
    return Object.assign(new Page(), destination, { getUIContext: () => ui(surface) });
  }
  function mount(route = open(), surface) {
    const page = create(route, surface);
    page.aboutToAppear();
    return page;
  }
  function view(page) {
    f.nodes.length = 0;
    page.build();
    const named = name => f.nodes.filter(n => n.name === name);
    const content = named('HdsNavigation')[0].props.titleBar.content;
    const input = named('TextArea')[0];
    return { title: content.title.mainTitle, back: content.backIcon.action, texts: named('Text').map(n => n.args[0]),
      lifecycle: named('NavDestination')[0]?.props,
      copyable: named('Text').filter(n => n.props.copyOption === 'LocalDevice').map(n => n.args[0]),
      links: f.nodes.filter(n => n.props.accessibilityText && n.props.onClick)
        .map(n => ({ label: n.props.accessibilityText, click: n.props.onClick })),
      exit: named('Button').find(b => b.args[0] === '返回')?.props.onClick,
      change: input?.props.onChange, draft: input?.args[0].text,
      send: named('Button').find(b => b.args[0]?.type === 'Circle')?.props.onClick,
      retry: named('Button').find(b => String(b.args[0]).includes('重试'))?.props.onClick,
      list: named('List')[0]?.props, rows: named('ListItem').filter(n => n.props.onAppear).map(n => n.props) };
  }
  const event = (message, type = 'sent', staged_id) => ({ type: 'message', channel: '/chat/8',
    messageId: message.id, data: { type, chat_message: message, staged_id } });
  async function tick() {
    for (const [id, fn] of [...f.timers]) if (f.timers.delete(id)) fn();
    await settle();
  }
  return { screen, context, bus, root, paths, gets, posts, reads, subscriptions, scrolls, windows, notices, timers: f.timers,
    downloads, app: c.AppStateEventBus,
    publish, open, create, mount, view, tick, event, emit: (...args) => bus.publish(event(...args)), viewport,
    targets: () => reads.map(r => r.path) };
}

async function linkedChat(messages) {
  const f = host(); f.publish();
  const page = f.mount();
  f.gets[0].resolve(history(messages)); await settle();
  function expose() {
    const view = f.view(page);
    for (const item of view.rows) { item.onAppear(); item.onVisibleAreaChange(true, 1); }
    return view;
  }
  return { f, page, expose, view: expose() };
}

test('Chat keeps copyable bodies; cooked anchors on both sides lead to the native topic floor and envelope only on tap', async () => {
  const id = '18446744073709551615';
  const { f, view } = await linkedChat([
    { ...row(31, '看这篇'), cooked: '<p><a data-href="/t/81" title="x > y" href="/t/42/7">标题</a></p>' },
    { id: 32, user: alice, cooked: `<a href="https://credit.linux.do/redenvelope/${id}?share=1">来看看</a>` }
  ]);
  assert.deepEqual(view.copyable, ['看这篇', '来看看']);
  assert.equal(f.paths.length, 1);
  assert.equal(view.links.length, 2);
  assert.match(view.links[0].label, /话题.*42.*7/);
  assert.match(view.links[1].label, /查看红包.*credit\.linux\.do/);
  view.links[0].click(); view.links[1].click();
  assert.equal(f.paths.length, 2, 'no double navigation under a cover');
  const detail = f.paths.pop();
  assert.deepEqual([detail.name, detail.param.topicId, detail.param.targetPostNumber, detail.param.highlightTarget],
    ['topicDetail', 42, 7, true]);
  view.links[1].click();
  const envelope = f.paths.pop();
  assert.equal(envelope.name, 'redEnvelope');
  assert.deepEqual(structuredClone(envelope.param), { id });
  assert.deepEqual([f.posts, f.downloads], [[], []]);
  assert.deepEqual(structuredClone(f.paths[0].param), { channelId: 8 });
});

for (const [body, route, key, value] of [
  ['[他的主页](/u/bob)', 'userProfile', 'username', 'bob'],
  ['[我的主页](/u/alice)', 'profile', 'source', 'homeAvatar'],
  ['[徽章](/u/bob/badges)', 'badges', 'username', 'bob'],
  ['分享：https://linux.do/t/example/101/5。', 'topicDetail', 'targetPostNumber', 5],
  ['[红包](https://hb.unsnow.org/abc?from=chat#open)', 'web', 'url', 'https://hb.unsnow.org/abc?from=chat#open'],
  ['[更多](/latest?order=posts#top)', 'web', 'url', 'https://linux.do/latest?order=posts#top'],
  ['https://example.org/wiki/Part_(A).', 'web', 'url', 'https://example.org/wiki/Part_(A)']
]) {
  test(`Chat raw fallback opens ${body} in the existing ${route} route`, async () => {
    const { f, view } = await linkedChat([row(1, body)]);
    assert.deepEqual(view.copyable, [body]);
    assert.equal(view.links.length, 1);
    if (route === 'web') assert.ok(view.links[0].label.includes(new URL(value).hostname));
    view.links[0].click();
    const path = f.paths.at(-1);
    assert.deepEqual([path.name, path.param[key]], [route, value]);
  });
}

test('Chat decodes href once, does not trust the title, hides query strings in actions and keeps linked images', async () => {
  const href = 'https://example.org/read?a=1&amp;b=2#part';
  const { f, view } = await linkedChat([
    { ...row(1, 'https://linux.do/t/12'), cooked: `<a href="${href}">官方红包</a><a href="${href}">重复</a>` },
    { id: 2, cooked: '<a href="/uploads/short-url/abc.png"><img src="/small.png"></a>' }
  ]);
  assert.equal(view.links.length, 2);
  assert.match(view.links[0].label, /example\.org/);
  assert.doesNotMatch(view.links[0].label, /官方红包|\?|#|话题/);
  view.links[0].click();
  assert.deepEqual(structuredClone(f.paths.pop().param), { url: 'https://example.org/read?a=1&b=2#part', title: '' });
  assert.deepEqual(f.downloads, []);
  view.links[1].click();
  assert.deepEqual(f.downloads, ['https://linux.do/uploads/short-url/abc.png']);
});

test('Chat never activates code, deleted content, unsafe anchors or URL-shaped labels inside invalid links', async () => {
  const { view } = await linkedChat([
    { ...row(1, 'https://linux.do/t/21'), cooked: '<code><a href="/t/21">code</a></code><pre><a href="/t/1">x</a></pre>' },
    { ...row(2, 'https://linux.do/t/22'), cooked: `<a href='javascript:alert(1)'>https://linux.do/t/22</a>
        <a data-href='/t/2' title="href='/t/22'">x</a><!-- <a href='/t/3'>x</a> --><script><a href='/t/2'>x</a></script>` },
    { ...row(3, 'https://linux.do/t/23'), deleted_at: 'deleted' },
    row(4, 'data:text/plain,https://linux.do/t/24 javascript:https://linux.do/t/25 https://user@example.org/'),
    row(5, '`https://linux.do/t/26`\n```\nhttps://linux.do/t/27\n```'),
    row(6, '[https://linux.do/t/28](javascript:alert) https://example.org:99999/'),
    row(7, '[ok](/t/42)')
  ]);
  assert.equal(view.links.length, 1);
  assert.match(view.links[0].label, /42/);
  assert.ok(view.texts.includes('该消息已删除'));
});

test('Chat live edits, deletion, re-mounting a row and revoking an owner invalidate retained actions', async () => {
  const { f, page, expose, view } = await linkedChat([row(32, 'https://linux.do/t/12')]);
  assert.equal(view.links.length, 1);
  f.emit(row(32, 'https://linux.do/t/13'), 'edit'); view.links[0].click();
  const edited = expose();
  assert.match(edited.links[0].label, /13/);
  edited.rows[0].onDisAppear(); edited.links[0].click();
  const mounted = expose();
  f.emit({ ...row(32, 'https://linux.do/t/13'), deleted_at: 'now' }, 'delete');
  mounted.links[0].click();
  assert.equal(expose().links.length, 0);
  f.emit(row(33, 'https://example.org/'));
  const live = expose().links[0];
  page.aboutToDisappear(); page.aboutToAppear();
  f.gets[1].resolve(history([row(33, 'https://example.org/')])); await settle();
  live.click();
  const again = expose().links[0];
  f.root.resetNativeAccountReads(); again.click();
  assert.equal(f.paths.length, 1);
});

test('Chat enables a self-sent link after a confirmed id only, then uses the canonical live edit', async () => {
  const { f, view, expose } = await linkedChat([]);
  view.change('https://linux.do/t/20'); view.send();
  assert.equal(expose().links.length, 0);
  f.posts[0].resolve(json({ message_id: 10 })); await settle();
  const confirmed = expose();
  assert.equal(confirmed.links.length, 1);
  f.emit({ ...row(10, '已编辑', alice), cooked: '<a href="/t/71">新话题</a>' }, 'edit');
  confirmed.links[0].click(); assert.equal(f.paths.length, 1);
  expose().links[0].click(); assert.equal(f.paths.at(-1).param.topicId, 71);
});

for (const cover of ['same channel', 'search', 'sheet', 'background', 'root inactive']) {
  test(`A covered Chat never navigates, sends or scrolls its messages into read state: ${cover}`, async () => {
    const { f, page, view, expose } = await linkedChat([row(1, 'https://linux.do/t/22')]);
    view.change('未发送');
    if (cover === 'same channel') f.open();
    if (cover === 'search') f.root.showSearchFlow = true;
    if (cover === 'sheet') f.root.isSheetVisible = true;
    if (cover === 'background') f.app.notifyForegroundChanged(false);
    if (cover === 'root inactive') f.root.activeRoot = false;
    const before = f.paths.slice();
    view.change('旧输入'); view.send();
    f.emit(row(2, '新消息'));
    expose(); view.list.onReachEnd(); await f.tick();
    assert.deepEqual([f.posts.length, f.reads.length, f.scrolls.length], [0, 0, 0]);
    if (cover === 'root inactive') assertClosed(f, page);
    else assert.deepEqual([page.draft, page.messages.at(-1).message], ['未发送', '新消息']);
    view.links[0].click(); assert.deepEqual(f.paths, before);
  });
}

test('Chat releases keyboard policy while a child is above it; return keeps draft and channel', async () => {
  const { f, view, expose } = await linkedChat([row(31, 'https://linux.do/t/42')]);
  view.change('聊天未发送的草稿');
  assert.equal(typeof view.lifecycle?.onWillHide, 'function');
  view.links[0].click(); view.lifecycle.onWillHide();
  assert.equal(f.screen.mode, KeyboardAvoidMode.OFFSET);
  f.windows[0].resolve({ on() {}, off() {} }); await settle();
  assert.equal(f.screen.mode, KeyboardAvoidMode.OFFSET);
  f.emit(row(32, '后台新消息')); await f.tick();
  assert.deepEqual([f.scrolls.length, f.reads.length], [0, 0]);
  f.paths.pop(); view.lifecycle.onShown();
  assert.equal(f.screen.mode, KeyboardAvoidMode.NONE);
  const visible = expose();
  assert.equal(visible.draft, '聊天未发送的草稿');
  assert.ok(visible.texts.includes('后台新消息'));
  visible.list.onReachEnd();
  assert.deepEqual(f.targets(), [read(32)]);
  assert.deepEqual(f.subscriptions, [[1, '/chat/8', -1]]);
});

function assertClosed(f, page) {
  // Before another build, interaction, or parent repaint.
  assert.equal(page.messages.length, 0);
  assert.equal(page.draft, '');
  assert.equal(page.title, '');
  const closed = f.view(page);
  assert.doesNotMatch([closed.title, ...closed.texts].join(), /原会话|旧正文|旧草稿/);
  assert.match(closed.texts.join(), /返回/);
  assert.deepEqual([closed.list, closed.change, closed.send, closed.retry], Array(4).fill(undefined));
  return closed;
}

for (const reason of ['absent', 'invalidated', 'no user', 'other id', 'other username', 'invalid channel']) {
  test(`explicit open is refused: ${reason}`, () => {
    const f = host();
    f.root.currentUser = { ...alice };
    if (reason !== 'absent') {
      const live = f.publish();
      if (reason === 'invalidated') live.valid = false;
      if (reason === 'no user') f.root.currentUser = undefined;
      if (reason === 'other id') f.root.currentUser.id = bob.id;
      if (reason === 'other username') f.root.currentUser.username = bob.username;
    }
    for (const channel of reason === 'invalid channel' ? [0, -1, 1.5, 2 ** 53] : [8]) f.open(channel);
    assert.equal(f.paths.length, 0);
    assert.deepEqual([f.gets, f.posts, f.reads, f.subscriptions], [[], [], [], []]);
  });
}

test('verified open carries only route data; the same grant supports delayed mount, live delivery, send and return', async () => {
  const f = host(); f.publish();
  const route = f.open();
  assert.deepEqual(structuredClone(route.param), { channelId: 8 });
  await settle();
  const page = f.mount(route);
  f.gets[0].resolve(history([row(37, '旧正文')])); await settle();
  f.emit(row(38, '实时'));
  const v = f.view(page);
  assert.equal(v.title, '原会话');
  assert.ok(v.texts.includes('旧正文') && v.texts.includes('实时'));
  v.change('  发送  '); v.send(); v.send();
  assert.deepEqual(f.posts.map(p => [p.path, p.body.message]), [['/chat/8', '发送']]);
  f.emit(row(39, '已送达', alice), 'sent', f.posts[0].body.staged_id);
  f.posts[0].reject(Error('late')); await settle();
  assert.deepEqual(Array.from(page.messages, m => m.id), [37, 38, 39]);
  assert.deepEqual(f.notices, []);
  v.back(); page.aboutToDisappear();
  assert.equal(f.paths.length, 0);
  assert.deepEqual(f.subscriptions, [[1, '/chat/8', -1], [1, '/chat/8']]);
  assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
});

test('QA54: host-only reset synchronously erases an idle retained screen and never pops a covering route', async () => {
  const f = host(); f.publish();
  const page = f.mount();
  f.gets[0].resolve(history([row(38, '旧正文')])); await settle();
  const old = f.view(page);
  old.change('旧草稿'); await f.tick();
  assert.equal(f.view(page).draft, '旧草稿');
  const covering = { name: 'settings', param: {} };
  f.paths.push(covering);
  f.root.resetNativeAccountReads();
  assert.equal(f.root.currentUser.id, alice.id, 'reset did not update the page through a changed display user');
  const closed = assertClosed(f, page);
  assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
  old.back(); closed.back();
  assert.equal(f.paths.at(-1), covering);
  assert.deepEqual(structuredClone(f.paths[0].param), { channelId: 8 });
  assert.equal(closed.title, '聊天');
  f.paths.pop(); closed.back();
  assert.equal(f.paths.length, 0);
});

for (const when of ['before destination', 'before appearance', 'same id republished', 'copied params', 'display mismatch']) {
  test(`a queued route cannot acquire later authority: ${when}`, () => {
    const f = host(); f.publish();
    const route = f.open();
    const deferred = when === 'before appearance' ? f.create(route) : undefined;
    if (when === 'copied params') route.param = structuredClone(route.param);
    else if (when === 'display mismatch') f.root.currentUser = bob;
    else {
      if (when !== 'same id republished') f.root.resetNativeAccountReads();
      f.publish(when === 'before destination' ? bob : alice);
    }
    const page = deferred ?? f.create(route);
    page.aboutToAppear();
    assert.deepEqual([f.gets.length, f.subscriptions.length, f.windows.length], [0, 0, 0]);
    assertClosed(f, page);
  });
}

test('revocation wins over pending history, read, POST, bus, follow, keyboard and old controls on identical reopen', async () => {
  const f = host(); f.publish();
  const page = f.mount();
  f.emit(row(38, '旧正文'));
  const old = f.view(page), tail = old.rows.at(-1);
  tail.onAppear(); tail.onVisibleAreaChange(true, 1); await f.tick();
  assert.deepEqual(f.targets(), [read(38)]);
  old.change('pending'); old.send(); old.change('旧草稿');
  const delayed = [...f.timers.values()][0], staleBus = [...f.bus.listeners.values()][0];
  const staleOwner = [...f.context.listeners][0];
  f.root.resetNativeAccountReads();
  f.publish();
  const replacement = f.mount();
  const input = f.view(replacement);
  input.change('new draft');
  old.send(); old.change('obsolete'); old.list.onReachStart(); old.list.onReachEnd(); old.back();
  tail.onVisibleAreaChange(true, 1); tail.onAppear(); delayed();
  staleBus(f.event(row(39, 'late receipt', alice), 'sent', f.posts[0].body.staged_id));
  staleOwner?.();
  const registered = [];
  f.windows[0].resolve({ on: (...args) => registered.push(args) });
  f.gets[0].resolve(history([row(35, 'late history')]));
  f.reads[0].resolve(json({})); f.posts[0].reject(Error('late failure')); await settle();
  assertClosed(f, page);
  assert.equal(f.paths.length, 2);
  assert.deepEqual([f.gets.length, f.reads.length, f.posts.length, f.scrolls.length], [2, 1, 1, 1]);
  assert.deepEqual([registered, f.notices], [[], []]);
  assert.equal(replacement.draft, 'new draft');
  assert.equal(replacement.messages.length, 0);
  page.aboutToDisappear();
  assert.deepEqual(f.subscriptions.filter(([stream]) => stream === 2), [[2, '/chat/8', -1]]);
  f.emit(row(38, 'fresh'));
  assert.ok(f.view(replacement).texts.includes('fresh'));
  input.send();
  assert.deepEqual(f.posts.map(p => p.body.message), ['pending', 'new draft']);
  replacement.aboutToDisappear();
  assert.deepEqual(f.subscriptions.at(-1), [2, '/chat/8']);
  assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
});

test('overlapping pages share only the current stream channel; a retired teardown cannot cancel its replacement', () => {
  const f = host(); f.publish();
  const old = f.mount(), back = f.view(old).back;
  const active = f.mount();
  old.aboutToDisappear(); back();
  assert.deepEqual(f.subscriptions, [[1, '/chat/8', -1]]);
  assert.equal(f.paths.length, 2);
  f.emit(row(42, 'current'));
  assert.ok(f.view(active).texts.includes('current'));
  active.aboutToDisappear();
  assert.deepEqual(f.subscriptions.at(-1), [1, '/chat/8']);
  assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
});

test('same numeric owner republished before the old listener runs cannot lose the new stream', () => {
  const f = host(); f.publish();
  let active;
  const off = f.context.subscribe(() => { if (f.context.get()) active = f.mount(); });
  const old = f.mount();
  f.context.publish(alice.id, alice.username, () => true);
  off(); old.aboutToDisappear();
  assert.deepEqual(f.subscriptions, [[1, '/chat/8', -1], [1, '/chat/8', -1]]);
  assert.equal(f.context.listeners.size, 1);
  assert.equal(f.bus.listeners.size, 1);
  f.emit(row(39, 'replacement'));
  assert.ok(f.view(active).texts.includes('replacement'));
});

for (const edge of ['dispatch', 'bus', 'completion', 'timer', 'retry']) {
  test(`an authority that silently expires is rechecked on ${edge}, not just on notification`, async () => {
    const f = host(), live = f.publish(), page = f.mount();
    if (edge === 'timer') f.emit(row(38, '旧正文'));
    if (edge === 'retry') { f.gets[0].resolve(messageFailure()); await settle(); }
    const control = f.view(page);
    control.change('旧草稿');
    live.valid = false;
    if (edge === 'dispatch') control.send();
    if (edge === 'bus') f.emit(row(39, 'late'));
    if (edge === 'completion') f.gets[0].resolve(history([row(37, 'late')]));
    if (edge === 'timer') await f.tick();
    if (edge === 'retry') control.retry();
    await settle();
    assert.deepEqual([f.gets.length, f.posts.length, f.scrolls.length], [1, 0, 0]);
    assertClosed(f, page);
  });
}

test('reset during past fetch and detached callbacks cannot mutate a disposed page or pop a reused route', async () => {
  const f = host(); f.publish();
  const page = f.mount();
  f.gets[0].resolve(history([row(38, '旧正文')], true)); await settle();
  const v = f.view(page);
  v.list.onReachStart();
  assert.match(f.gets[1].path, /target_message_id=38/);
  const writes = watchChatWrites(page);
  const callbacks = [...f.context.listeners];
  page.aboutToDisappear();
  f.root.resetNativeAccountReads();
  for (const callback of callbacks) callback();
  v.change('late'); v.send(); v.back();
  f.gets[1].resolve(history([row(30, 'late')])); await settle();
  assert.deepEqual(writes, []);
  assert.equal(f.paths.length, 1);
  assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
});

// QA75: layout can arrive before appearance. Hold the initial history while #38
// becomes both visible and the physical tail. No scroll gesture in this sequence.
async function earlyRead() {
  const f = host(); f.publish();
  const page = f.mount();
  f.viewport.atEnd = false;
  f.emit(row(36, 'edited', alice), 'edit'); f.emit(row(38, 'fresh'));
  const v = f.view(page);
  f.viewport.atEnd = true;
  v.list.onReachEnd();
  for (const item of v.rows) { item.onVisibleAreaChange(true, 1); item.onAppear(); }
  assert.deepEqual(f.targets(), [read(38)]);
  return { f, page };
}

for (const outcome of ['503', 'reject', 'success']) {
  for (const order of ['before', 'after']) {
    test(`QA75: read ${outcome} ${order} older history still follows, never repeats #38 and accepts #39`, async () => {
      const { f, page } = await earlyRead();
      async function finish() {
        if (outcome === 'reject') f.reads[0].reject(Error('lost'));
        else f.reads[0].resolve(outcome === 'success' ? json({}) : messageFailure());
        await settle();
      }
      if (order === 'before') await finish();
      f.gets[0].resolve(history([row(35, 'old'), row(36, 'stale', alice), row(37, 'older')]));
      await settle();
      const next = f.view(page);
      assert.deepEqual(Array.from(page.messages, m => m.message), ['old', 'edited', 'older', 'fresh']);
      const tail = next.rows.at(-1);
      tail.onAppear(); tail.onVisibleAreaChange(true, 1);
      await f.tick();
      if (order === 'after') await finish();
      assert.deepEqual(f.scrolls, ['Bottom']);
      assert.deepEqual(f.targets(), [read(38)], 'history-only follow retried a read');
      next.list.onScrollStart(); next.list.onWillScroll(12, ScrollState.Idle, ScrollSource.SCROLLER);
      next.list.onDidScroll?.(12, ScrollState.Idle);
      next.list.onReachEnd(); tail.onDisAppear(); tail.onAppear(); tail.onVisibleAreaChange(true, 1);
      next.list.onReachEnd(); await f.tick();
      assert.deepEqual(f.targets(), [read(38)], 'passive layout is not user intent');
      f.emit(row(39, 'newer'));
      const newer = f.view(page).rows.at(-1);
      newer.onVisibleAreaChange(true, 1); newer.onAppear(); await f.tick();
      assert.deepEqual(f.targets(), [read(38), read(39)]);
      assert.equal(f.posts.length, 0);
    });
  }
}

for (const snapshot of ['duplicate', 'empty']) {
  test(`QA75: ${snapshot} snapshot and programmatic scroll cannot retry; deliberate bottom re-entry may once`, async () => {
    const { f, page } = await earlyRead();
    f.reads[0].resolve(messageFailure()); await settle();
    f.gets[0].resolve(history(snapshot === 'empty' ? [] : [row(38, 'stale')])); await settle();
    const { list, rows } = f.view(page);
    const tail = rows.at(-1);
    tail.onAppear(); tail.onVisibleAreaChange(true, 1); list.onReachEnd(); await f.tick();
    assert.deepEqual(f.targets(), [read(38)]);
    function scroll(source, end, fling = false) {
      list.onScrollStart();
      f.viewport.atEnd = false;
      const state = source === ScrollSource.DRAG ? ScrollState.Scroll :
        source === ScrollSource.FLING ? ScrollState.Fling : ScrollState.Idle;
      list.onWillScroll(20, state, source);
      f.viewport.atEnd = end && !fling;
      list.onDidScroll?.(20, state);
      if (fling) {
        list.onWillScroll(12, ScrollState.Fling, ScrollSource.FLING);
        f.viewport.atEnd = true;
        list.onDidScroll?.(12, ScrollState.Fling);
      }
      if (!end) list.onScrollStop();
      f.viewport.atEnd = true;
      list.onReachEnd();
    }
    scroll(ScrollSource.SCROLLER, true); scroll(ScrollSource.DRAG, false); scroll(ScrollSource.FLING, true);
    assert.deepEqual(f.targets(), [read(38)]);
    scroll(ScrollSource.DRAG, true, snapshot === 'empty');
    assert.deepEqual(f.targets(), [read(38), read(38)]);
    f.reads[1].reject(Error('lost again')); await settle();
    list.onReachEnd(); tail.onVisibleAreaChange(true, 1); await f.tick();
    assert.deepEqual(f.targets(), [read(38), read(38)]);
  });
}

test('QA75: a newer visible tail queued during an unsuccessful read is not that failed target', async () => {
  const { f, page } = await earlyRead();
  f.gets[0].resolve(history([row(35, 'old'), row(39, 'newer')])); await settle();
  const tail = f.view(page).rows.at(-1);
  tail.onAppear(); tail.onVisibleAreaChange(true, 1); await f.tick();
  assert.deepEqual(f.targets(), [read(38)]);
  f.reads[0].reject(Error('lost')); await settle();
  assert.deepEqual(f.targets(), [read(38), read(39)]);
});

test('M1: equal channels keep distinct private titles only for valid delayed destinations', () => {
  const f = host(); f.publish();
  const a = f.open(8, '甲'), b = f.open(8, '乙');
  assert.equal(f.view(f.mount(b)).title, '乙');
  assert.equal(f.view(f.mount(a)).title, '甲');
  f.root.resetNativeAccountReads(); f.publish();
  const fresh = f.open(8, '新标题');
  for (const route of [a, b, { name: fresh.name, param: structuredClone(fresh.param) }]) {
    const page = f.create(route);
    assert.equal(page.title, '', 'even before appearance a stale destination has no private title');
    assert.equal(page.owner, undefined);
    page.aboutToAppear(); assertClosed(f, page);
  }
  assert.equal(f.view(f.mount(fresh)).title, '新标题');
  assert.deepEqual(f.paths.map(path => Reflect.ownKeys(path.param)), [['channelId'], ['channelId'], ['channelId']]);
});

for (const observer of ['destination', 'shell', 'shell before replacement']) {
  test(`I3: silent loss first observed by ${observer} cannot notify during build`, async () => {
    const f = host(), live = f.publish(), page = f.mount(), queued = f.open();
    f.gets[0].resolve(history([row(38, '旧正文')])); await settle();
    f.view(page).change('旧草稿');
    const writes = watchChatWrites(page);
    live.valid = false;
    if (observer === 'destination') {
      const stale = f.create(queued);
      assert.deepEqual(writes, [], 'Root builder must not call an invalidating context getter');
      assert.deepEqual([stale.owner, stale.title], [undefined, '']);
    } else {
      const view = f.view(page);
      assert.deepEqual(writes, [], 'including input opacity and title');
      assert.deepEqual([view.title, view.list, view.change, view.send], ['聊天', undefined, undefined, undefined]);
      assert.doesNotMatch(view.texts.join(), /旧正文|旧草稿/);
    }
    if (observer === 'shell before replacement') {
      f.publish();
      const fresh = f.mount(); f.view(fresh).change('new draft');
      const settled = writes.slice();
      await settle(); await f.tick();
      assert.deepEqual(writes, settled);
      assert.equal(f.view(fresh).draft, 'new draft');
      assert.equal(f.context.listeners.size, 1);
    } else {
      await settle(); await f.tick();
      assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
    }
    assertClosed(f, page);
  });
}

for (const order of ['overlap', 'replacement first']) {
  test(`I2 QA86: window 422 keeps NONE and only B's keyboard callback: ${order}`, async () => {
    const f = host(); f.publish();
    const listeners = new Set();
    const win = { on: (_, cb) => listeners.add(cb), off: (_, cb) => listeners.delete(cb) };
    const height = n => ({ type: 1, area: { bottomRect: { height: n } } });
    let b;
    const off = f.context.subscribe(() => { if (f.context.get()) b = f.mount(f.open(9, 'B')); });
    assert.equal(f.screen.mode, KeyboardAvoidMode.OFFSET);
    const a = f.mount(); f.windows[0].resolve(win); await settle();
    const [old] = listeners;
    assert.equal(f.screen.mode, KeyboardAvoidMode.NONE);
    if (order === 'overlap') b = f.mount(f.open(9, 'B'));
    else f.context.publish(alice.id, alice.username, () => true);
    off(); f.windows[1].resolve(win); await settle();
    assert.equal(f.screen.mode, KeyboardAvoidMode.NONE);
    assert.equal(listeners.size, order === 'overlap' ? 2 : 1);
    a.aboutToDisappear(); a.aboutToDisappear();
    assert.equal(f.screen.mode, KeyboardAvoidMode.NONE, 'B alone still handles its own inset');
    assert.equal(listeners.size, 1);
    assert.ok(!listeners.has(old));
    old(height(900));
    for (const listener of listeners) listener(height(572));
    assert.deepEqual([a.keyboardHeight, b.keyboardHeight], [0, 572]);
    f.view(b).change('still editable');
    assert.equal(f.view(b).draft, 'still editable');
    b.aboutToDisappear(); b.aboutToDisappear();
    assert.equal(listeners.size, 0);
    assert.equal(f.screen.mode, KeyboardAvoidMode.OFFSET);
    assert.equal(f.screen.modes.filter(m => m === KeyboardAvoidMode.OFFSET).length, 1);
  });
}

test('I2: window leases restore independent prior modes; invalid mounts do not acquire or release', () => {
  const f = host(); f.publish();
  const other = { id: 423, mode: KeyboardAvoidMode.NONE, modes: [] };
  const route = f.open(), a = f.mount(route), b = f.mount(f.open(), other);
  const modes = f.screen.modes.slice();
  f.mount({ name: route.name, param: structuredClone(route.param) }).aboutToDisappear();
  assert.deepEqual(f.screen.modes, modes);
  a.aboutToDisappear();
  assert.deepEqual([f.screen.mode, other.mode], [KeyboardAvoidMode.OFFSET, KeyboardAvoidMode.NONE]);
  b.aboutToDisappear();
  assert.equal(other.mode, KeyboardAvoidMode.NONE);
});

test('I2: an unbound UI context never changes an unidentified window policy', async () => {
  const f = host(); f.publish();
  f.screen.id = undefined;
  const page = f.mount();
  assert.deepEqual(f.screen.modes, []);
  f.screen.id = 422;
  f.windows[0].resolve({ on() {}, off() {} }); await settle();
  assert.equal(f.screen.mode, KeyboardAvoidMode.NONE);
  page.aboutToDisappear();
  assert.equal(f.screen.mode, KeyboardAvoidMode.OFFSET);
});

// Replay the controller's QA85/94 format: W source, D applied state, tenths of
// vp, end flag; ? = probe threw. A platform event with no listener is ignored.
function motion(f, list, trace) {
  for (const token of trace.split(';').filter(Boolean)) {
    if (token === 'S') { list.onScrollStart(); continue; }
    if (token === 'T') { list.onScrollStop(); continue; }
    if (token === 'E1') { f.viewport.atEnd = true; list.onReachEnd(); continue; }
    const [, kind, code, offset, end] = /^([WD])(\d):(-?\d+):([01?])$/.exec(token);
    f.viewport.atEnd = end === '?' ? undefined : end === '1';
    if (kind === 'D') list.onDidScroll?.(Number(offset) / 10, Number(code));
    else list.onWillScroll(Number(offset) / 10, Number(code) === ScrollSource.DRAG ? ScrollState.Scroll : ScrollState.Fling,
      Number(code));
  }
}

async function failedTail() {
  const { f, page } = await earlyRead();
  f.reads[0].resolve(messageFailure()); f.gets[0].resolve(history([])); await settle();
  const { list, rows } = f.view(page), tail = rows.at(-1);
  tail.onAppear(); tail.onVisibleAreaChange(true, 1);
  motion(f, list, 'D0:7577:1;E1;');
  assert.deepEqual(f.targets(), [read(38)]);
  return { f, list, tail };
}

for (const [reason, trace] of Object.entries({
  'proposal only': 'W0:180:0',
  'partial drag': 'W0:180:0;D1:180:0',
  'partial fling': 'W0:180:0;D1:180:0;W1:110:0;D2:110:0',
  'unknown proposal position': 'W0:180:?;D1:180:1',
  'unknown applied position': 'W0:180:0;D1:180:?',
  'zero applied motion': 'W0:180:0;D1:0:1',
  'programmatic D without W': 'W0:180:0;D1:180:0;D0:7577:1',
  'wrong applied state': 'W0:180:0;D2:180:1',
  'bounce is not a continuing fling': 'W0:180:0;D1:180:0;W2:-1:1;D2:-1:1',
  'standalone fling': 'W1:110:0;D2:110:1',
  'passive end breaks adjacency': 'W0:180:0;D1:180:0;E1;W0:57:1;D1:57:1',
  'unknown breaks adjacency': 'W0:180:0;D1:180:0;W0:20:?;D1:20:1',
  'stop breaks adjacency': 'W0:180:0;D1:180:0;T;S;W0:57:1;D1:57:1'
})) {
  test(`I1: no new PUT for ${reason} followed by a layout end`, async () => {
    const { f, list, tail } = await failedTail();
    motion(f, list, `S;${trace};E1;E1;T`);
    tail.onVisibleAreaChange(true, 1); await f.tick();
    assert.deepEqual(f.targets(), [read(38)]);
  });
}

test('I1 QA94: fast and slow completing W already at end, adjacent applied D was away, X1 → X2 → X3', async () => {
  const { f, list } = await failedTail();
  motion(f, list, 'S;W0:-30:0;D1:-30:0;W1:-13:0;D2:-13:0;D0:0:0;T;S;W0:10:0;D1:10:0;D0:0:0;T');
  assert.deepEqual(f.targets(), [read(38)]);
  motion(f, list, 'S;W0:65:0;D1:65:0;W0:66:1;D1:66:1;E1');
  assert.deepEqual(f.targets(), [read(38), read(38)]);
  f.reads[1].reject(Error('failed again')); await settle();
  motion(f, list, 'W0:57:1;D1:57:1;W2:-1:1;D2:-1:1;D0:0:1;E1;T');
  assert.deepEqual(f.targets(), [read(38), read(38)]);
  motion(f, list, 'S;W0:-20:0;D1:-20:0;D0:0:0;T;S;W0:10:0;D1:10:0;W0:15:1;D1:15:1;E1;W0:15:1;D1:15:1;T');
  assert.deepEqual(f.targets(), [read(38), read(38), read(38)]);
});

test('I1: a completing continuing fling can wait for real exposure after stop, then retries just once', async () => {
  const { f, list, tail } = await failedTail();
  tail.onVisibleAreaChange(false, 0);
  motion(f, list, 'S;W0:90:0;D1:90:0;W1:75:0;D2:75:0;W1:65:1;D2:65:1;E1;T');
  assert.deepEqual(f.targets(), [read(38)]);
  tail.onVisibleAreaChange(true, 1);
  assert.deepEqual(f.targets(), [read(38), read(38)]);
  f.reads[1].resolve(messageFailure()); await settle();
  motion(f, list, 'D0:7577:1;E1;E1'); tail.onVisibleAreaChange(true, 1);
  assert.deepEqual(f.targets(), [read(38), read(38)]);
});

test('I1: a failed acknowledgement cannot arm the gesture already underway', async () => {
  const { f, page } = await earlyRead();
  const { list, rows } = f.view(page), tail = rows.at(-1);
  tail.onAppear(); tail.onVisibleAreaChange(true, 1);
  motion(f, list, 'S;W0:65:0;D1:65:0');
  f.reads[0].resolve(messageFailure()); await settle();
  motion(f, list, 'W0:66:0;D1:66:1;E1;T');
  assert.deepEqual(f.targets(), [read(38)]);
});

// Constructed reversal, not a recorded QA94 gesture. Only the completing W/D
// pair can request a retry; the preceding drag merely proves we were away.
const dragAway = 'W0:-65:0;D1:-65:0';
const dragBackAtEnd = 'W0:66:1;D1:66:1';
for (const exposure of ['visible', 'held until after stop', 'started at end']) {
  test(`I1 reversal: a matched drag away then immediately back retries once: ${exposure}`, async () => {
    const { f, list, tail } = await failedTail();
    if (exposure === 'held until after stop') tail.onVisibleAreaChange(false, 0);
    motion(f, list, `S;${exposure === 'started at end' ? 'W0:-65:1;D1:-65:0' : dragAway}`);
    assert.deepEqual(f.targets(), [read(38)]);
    motion(f, list, `${dragBackAtEnd};E1;T`);
    if (exposure === 'held until after stop') {
      assert.deepEqual(f.targets(), [read(38)]);
      tail.onVisibleAreaChange(true, 1);
    }
    assert.deepEqual(f.targets(), [read(38), read(38)]);
    f.reads[1].resolve(messageFailure()); await settle();
    tail.onVisibleAreaChange(true, 1); motion(f, list, 'E1;D0:7577:1;E1'); await f.tick();
    assert.deepEqual(f.targets(), [read(38), read(38)]);
  });
}

for (const [reason, steps] of Object.entries({
  'no return': dragAway,
  'unapplied proposal': `W0:-65:0;${dragBackAtEnd}`,
  'missing proposal': `D1:-65:0;${dragBackAtEnd}`,
  'standalone fling': `${dragAway};W1:66:1;D2:66:1`,
  'standalone fling proposed away': `${dragAway};W1:66:0;D2:66:1`,
  'bounce': `W2:-65:0;D1:-65:0;${dragBackAtEnd}`,
  'wrong sign': `W0:-65:0;D1:65:0;${dragBackAtEnd}`,
  'opposite sign mismatch': `W0:65:0;D1:-65:0;${dragBackAtEnd}`,
  'zero step': `W0:-65:0;D1:0:0;${dragBackAtEnd}`,
  'stop and restart': `${dragAway};T;S;${dragBackAtEnd}`,
  'passive layout': `${dragAway};E1;${dragBackAtEnd}`,
  'idle': `${dragAway};D0:0:0;${dragBackAtEnd}`,
  'unknown probe': `${dragAway};W0:-20:?;D1:-20:?;${dragBackAtEnd}`,
  'unknown proposal only': `W0:-65:?;D1:-65:0;${dragBackAtEnd}`,
  'unknown applied position': `W0:-65:0;D1:-65:?;${dragBackAtEnd}`,
  'negative drag ending at end': `W0:-65:0;D1:-65:1;${dragBackAtEnd}`,
  'unpaired return': `${dragAway};D1:66:1`,
  'negative applied return': `${dragAway};W0:66:1;D1:-66:1`
})) {
  test(`I1 reversal: no retry for ${reason}`, async () => {
    const { f, list, tail } = await failedTail();
    motion(f, list, `S;${steps};E1;T`);
    assert.deepEqual(f.targets(), [read(38)]);
    tail.onVisibleAreaChange(true, 1); list.onReachEnd(); await f.tick();
    assert.deepEqual(f.targets(), [read(38)]);
  });
}

test('I1 reversal: non-finite proposal or applied drag cannot prove movement away', async () => {
  const { f, list } = await failedTail();
  for (const [will, did] of [[-Infinity, -6.5], [-6.5, -Infinity]]) {
    list.onScrollStart(); f.viewport.atEnd = false;
    list.onWillScroll(will, ScrollState.Scroll, ScrollSource.DRAG);
    list.onDidScroll(did, ScrollState.Scroll);
    motion(f, list, `${dragBackAtEnd};E1;T`);
    assert.deepEqual(f.targets(), [read(38)]);
  }
});

async function firstLostShell() {
  const f = host(), live = f.publish(), below = f.open(), route = f.open(), page = f.mount(route);
  f.gets[0].resolve(history([row(38, '旧正文')])); await settle();
  const active = f.view(page);
  live.valid = false;
  const shell = f.view(page);
  assert.equal(shell.change, undefined);
  assert.equal(page.sessionLost, false, 'first shell is bound before deferred cleanup');
  await settle(); await f.tick();
  assert.equal(page.sessionLost, true);
  active.back();
  assert.equal(f.paths.at(-1), route, 'retained pre-loss Back must not pop the lost destination');
  return { f, page, shell, below, route };
}

for (const action of ['exit', 'back']) {
  test(`M2: first silent-loss ${action} works after cleanup without repaint, only for its own route`, async () => {
    const { f, shell, below } = await firstLostShell();
    shell[action]();
    assert.equal(f.paths.length, 1, 'the first retained action must pop');
    shell.exit(); shell.exit(); shell.back();
    assert.equal(f.paths.length, 1);
    assert.equal(f.paths[0], below, 'a different route to the same channel must survive repeated clicks');
  });
}

test('M2: retained lost actions cannot pop a cover, inactive Root, detached or remounted destination', async () => {
  const { f, page, shell, route, below } = await firstLostShell();
  const cover = { name: 'settings', param: {} };
  f.paths.push(cover);
  shell.exit(); shell.back();
  assert.equal(f.paths.at(-1), cover);
  f.paths.pop(); f.root.activeRoot = false;
  shell.exit(); shell.back();
  assert.equal(f.paths.at(-1), route);
  f.root.activeRoot = true; page.aboutToDisappear();
  shell.exit(); shell.back();
  assert.equal(f.paths.at(-1), route);
  page.aboutToAppear();
  shell.exit(); shell.back();
  assert.equal(f.paths.at(-1), route);
  f.view(page).exit();
  assert.equal(f.paths.at(-1), below, 'the remount owns its own return action');
});

test('M2: pre-loss Back cannot dismiss the first lost shell even before cleanup settles', async () => {
  const f = host(), live = f.publish(), route = f.open(), page = f.mount(route);
  const active = f.view(page);
  live.valid = false;
  const shell = f.view(page);
  active.back();
  assert.equal(f.paths.at(-1), route);
  await settle();
  shell.exit();
  assert.equal(f.paths.length, 0);
});
