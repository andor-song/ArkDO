import assert from 'node:assert/strict';
import test from 'node:test';
import { chatAccount, KeyboardAvoidMode, loadChatLinks, ScrollSource, ScrollState, watchChatWrites } from './helpers/native-root-account.mjs';
import { lower, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { flushMessages as flush, messageFailure as failure, messageOk as ok } from './helpers/message-page-vm.mjs';

const json = body => ok(JSON.stringify(body));
const ack = id => json({ success: true, message_id: id });
const history = (messages, more = false) => json({ messages, meta: { can_load_more_past: more } });
const me = { id: 2, username: 'guest' }, peer = { id: 3, username: 'sample' };
const row = (id, message, user = peer, extra = {}) => ({ id, message, user, created_at: '2026-12-15T06:10:01Z', ...extra });
const like = count => ({ reactions: [{ emoji: 'like', count, usernames: ['private-name'] }] });
const deleted = { deleted_at: '2026-12-15T06:10:02Z', ...like(17) };
const source = readEts('views/pages/ChatPage');
const imports = /^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm;

// Keep the entire page, service (including both serializers), event bus and error mapping.
// Only the wire, clock/timers, window and native rendering are synthetic.
function mount({ channelId = 8, frozenClock = false, deferItems = false } = {}) {
  const gets = [], posts = [], reads = [], toasts = [], scrolls = [], errors = [], subscriptions = [], windows = [];
  const timers = new Map(), viewport = { atEnd: true }, builders = [];
  let timer = 0, sequence = 90, retained = new Map(), visible;
  function hold(queue, path, body) {
    const request = { ...Promise.withResolvers(), path, body };
    queue.push(request);
    return request.promise;
  }
  const bridge = {
    getJson: path => hold(gets, path), postJson: (path, body) => hold(posts, path, JSON.parse(body)),
    putJson: path => hold(reads, path), subscribeChannel: (path, cursor) => subscriptions.push([path, cursor]),
    unsubscribeChannel: path => subscriptions.push([path])
  };
  const f = uiFixture({
    KeyboardAvoidMode, ScrollSource, ScrollState,
    AppConstants: { BASE_URL: 'https://forum.invalid' }, BRAND_BLUE: 'blue', ON_DARK_FG: 'white',
    Log: { i(text) { if (text.includes('listener failed')) errors.push(text); } }, showToast: (_, text) => toasts.push(text),
    immersiveTitleBarContentTopSpacer: () => 64, requiresHdsLayoutSafeAreaAvoidance: () => true,
    requiresHdsComponentSafeArea: () => true, buildImmersiveTitleBarStyle: () => ({}),
    window: { getLastWindow: () => hold(windows), AvoidAreaType: { TYPE_KEYBOARD: 1 } },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout: id => timers.delete(id),
    Scroller: class {
      isAtEnd() { return viewport.atEnd; }
      scrollEdge(edge) { scrolls.push(edge); }
      scrollToIndex(...args) { scrolls.push(args); }
    },
    ForEach(items, render, key) {
      if (items !== page.messages) return items.forEach(render);
      // Like a retained ListItem in QA34, an unchanged key keeps its builder's old row.
      for (const [i, item] of items.entries()) {
        const k = key(item, i);
        assert.ok(!visible.has(k), `duplicate list key ${k}`);
        let capture = retained.get(k);
        if (!capture) {
          const start = f.nodes.length;
          render(item, i);
          const itemNodes = f.nodes.slice(start), nodes = itemNodes.filter(n => n.name === 'Text');
          const events = itemNodes.find(n => n.name === 'ListItem').props;
          capture = { id: item.id, key: k, events, exposed: false, texts: nodes.map(n => n.args[0]),
            avatar: itemNodes.find(n => n.name === 'UserAvatar')?.args[0].user,
            time: nodes.some(n => n.props.textAlign === 'Center') };
        }
        visible.set(k, capture);
      }
    }
  });
  for (const name of ['Curve', 'Edge', 'ScrollAlign', 'TextAlign', 'CopyOptions', 'EnterKeyType',
    'ImmersiveLightArea', 'HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType', 'LayoutSafeAreaEdge']) {
    f.context[name] = new Proxy({}, { get: (_, k) => k });
  }
  for (const name of ['HdsNavigation', 'List', 'UserAvatar', 'TextArea']) f.context[name] = f.component(name);
  f.context.ListItem = child => {
    const index = f.nodes.length;
    // QA34 compiled ListItem.create(deepRenderFunction, true): the child can be built after a prepend.
    f.component('ListItem')(deferItems ? () => builders.push(() => {
      const start = f.nodes.length;
      child();
      return f.nodes.slice(start).filter(n => n.name === 'Text').map(n => n.args[0]);
    }) : child);
    // The visibility callback is the second argument, after the area thresholds.
    const chain = new Proxy({}, { get: (_, key) => (...args) => {
      f.nodes[index].props[key] = args.at(-1);
      return chain;
    } });
    return chain;
  };
  if (frozenClock) f.run('Math.random = () => 0; Date.now = () => 1800000000000;');
  loadChatLinks(f);
  for (const path of ['services/network/NetworkTypes', 'services/network/NetworkResults', 'services/network/UserFacingError',
    'services/content/HtmlText', 'common/utils/RelativeTime', 'services/chat/ChatService']) f.load(path);
  const bus = f.run(`(() => { ${readEts('services/message/MessageBusEventBus').replace(imports, '').replace(/^export /gm, '')}
    return MessageBusEventBus; })()`);
  f.context.MessageBusEventBus = bus;
  const code = source.replace(imports, '').replace(/@(?:Component|Builder|State|StorageProp)(?:\([^)]*\))?\s*/g, '')
    .replace('export struct ChatPage', 'class ChatPage').replaceAll('$$this.', 'this.');
  const Page = f.run(`(() => { ${lower(code)}\nreturn ChatPage; })()`);
  const ui = { getHostContext() {}, getWindowId: () => 422, getKeyboardAvoidMode: () => KeyboardAvoidMode.OFFSET,
    setKeyboardAvoidMode() {}, px2vp: n => n, animateTo: (_, action) => action() };
  const authority = { valid: true };
  const page = Object.assign(new Page(), { bridge, channelId, ...chatAccount(f, me, () => authority.valid), getUIContext: () => ui });
  // QA62: layout can precede appearance. Tests may drive the registered handlers separately,
  // including a new physical ListItem for an otherwise unchanged ForEach key.
  function view({ appear = true, recreateId } = {}) {
    if (recreateId !== undefined) {
      for (const [key, old] of retained) if (old.id === recreateId) {
        old.events.onDisAppear();
        retained.delete(key);
      }
    }
    f.nodes.length = 0;
    visible = new Map();
    page.build();
    for (const [key, old] of retained) if (!visible.has(key)) old.events.onDisAppear?.();
    for (const [key, row] of visible) if (appear && !retained.has(key)) row.events.onAppear?.();
    retained = visible;
    const rows = [...visible.values()], buttons = f.nodes.filter(n => n.name === 'Button');
    return { rows, texts: rows.flatMap(r => r.texts), ids: rows.map(r => r.id), keys: rows.map(r => r.key),
      list: f.nodes.find(n => n.name === 'List')?.props,
      retry: buttons.find(b => typeof b.args[0] === 'string' && b.args[0].includes('重试'))?.props.onClick,
      earlier: buttons.find(b => typeof b.args[0] === 'string' && b.args[0].includes('加载更早'))?.props.onClick,
      change: f.nodes.find(n => n.name === 'TextArea').props.onChange,
      send: buttons.find(b => b.args[0]?.type === 'Circle').props.onClick };
  }
  // Building a ListItem does not imply layout or exposure. Drive only real area transitions,
  // independently from isAtEnd(), including layout changes without another onReachEnd.
  function layout(ids, options) {
    const rendered = view(options);
    for (const row of rendered.rows) {
      const exposed = ids.includes(row.id);
      if (row.exposed === exposed) continue;
      row.exposed = exposed;
      row.events.onVisibleAreaChange?.(exposed, exposed ? 1 : 0);
    }
    return rendered;
  }
  function emit(message, type = 'sent', staged_id, channel = '/chat/8') {
    bus.publish({ type: 'message', channel, messageId: ++sequence, data: { type: type || undefined, chat_message: message, staged_id } });
    assert.deepEqual(errors, []);
  }
  async function tick() {
    for (const [id, fn] of [...timers]) if (timers.delete(id)) fn();
    await flush();
  }
  function send(text) {
    const input = view();
    input.change(text);
    input.send();
    return posts.at(-1);
  }
  page.aboutToAppear();
  return { authority, context: f.run('NativeAccountContext'), bus,
    page, emit, tick, send, view, layout, gets, posts, reads, timers, scrolls, toasts, windows, subscriptions, viewport, builders,
    readPaths: () => reads.map(r => r.path), ids: () => Array.from(page.messages, m => m.id) };
}

// An explicit retry now needs the actual gesture source, not just onReachEnd
// (which ArkUI also emits for passive layout). Keep the passive control first.
function dragBack(f, list, attempts) {
  list.onReachEnd();
  assert.equal(f.reads.length, attempts, 'passive reach-end is not a retry');
  list.onScrollStart();
  f.viewport.atEnd = false;
  list.onWillScroll(20, ScrollState.Scroll, ScrollSource.DRAG);
  f.viewport.atEnd = true;
  list.onDidScroll?.(20, ScrollState.Scroll);
}

test('a malformed history response offers retry while a genuine empty response clears the error', async () => {
  const f = mount();
  f.gets[0].resolve(json({ errors: ['history unavailable'] }));
  await flush();
  const retry = f.view().retry;
  assert.equal(typeof retry, 'function');
  retry();
  f.gets[1].resolve(history([]));
  await flush();
  assert.deepEqual(f.view().ids, []);
  assert.equal(f.view().retry, undefined);
});

test('bad history rows and malformed realtime metadata leave the remaining messages readable', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(36, 'first'), null, row(37.5, 'fraction'), { id: 38 },
    { id: 39, deleted_at: '2026-12-15T06:10:02Z' }, row(40, 'last', peer, { reactions: 'unexpected' })]));
  await flush();
  f.emit(row(41, 'live', peer, { reactions: [null, { emoji: 'like', count: 2 }] }));
  const visible = f.view();
  assert.deepEqual(visible.ids, [36, 39, 40, 41]);
  assert.match(visible.texts.join(), /first.*删除.*last.*live.*like 2/);
  assert.equal(visible.retry, undefined);
});

test('unknown chat authors and deleted placeholders never borrow the signed-in avatar', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(39, 'peer'), { id: 40, deleted_at: '2026-12-15T06:10:02Z' },
    { id: 41, message: 'unknown' }, row(42, 'mine', me)]));
  await flush();
  f.emit(row(43, 'invalid author', { id: 2.5, username: 'guest', avatar_template: '/other.png' }));
  const rows = f.view().rows;
  assert.deepEqual(rows.map(r => r.id), [39, 40, 41, 42, 43]);
  assert.deepEqual(rows.map(r => r.avatar?.username || '?'), ['sample', '?', '?', 'guest', '?']);
  for (const row of [rows[1], rows[2], rows[4]]) {
    assert.notEqual(row.avatar?.id, me.id);
    assert.equal(row.avatar?.avatarTemplate, undefined);
  }
});

test('a rejected send carrying a message id stays unconfirmed until a genuine matching realtime receipt', async () => {
  const f = mount();
  f.gets[0].resolve(history([]));
  await flush();
  const post = f.send('test delivery');
  post.resolve(json({ success: false, message_id: 41 }));
  await flush();
  assert.match(f.view().texts.join(), /发送未确认/);
  assert.ok(f.view().ids[0] < 0);
  assert.equal(f.posts.length, 1);
  f.emit(row(42, 'test delivery', me), 'sent', post.body.staged_id);
  assert.deepEqual(f.view().ids, [42]);
  assert.doesNotMatch(f.view().texts.join(), /发送未确认/);
});

test('a rejected read acknowledgement keeps the retry available only through explicit bottom scroll', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(40, 'unread')]));
  await flush();
  f.layout([40]);
  await f.tick();
  assert.equal(f.reads.length, 1);
  f.reads[0].resolve(json({ success: false }));
  await flush();
  dragBack(f, f.view().list, 1);
  assert.deepEqual(f.readPaths(), Array(2).fill('/chat/api/channels/8/read?message_id=40'));
  f.reads[1].resolve(json({ success: 'OK' }));
  await flush();
  dragBack(f, f.view().list, 2);
  assert.equal(f.reads.length, 2);
});

test('QA34: #36 first edit and acknowledged #38 survive the held snapshot; later changes remain visible', async () => {
  const f = mount();
  assert.deepEqual(f.subscriptions, [['/chat/8', -1]]);
  assert.equal(f.gets[0].path, '/chat/api/channels/8/messages?page_size=50');
  f.emit(row(36, '测试我的首改', me), 'edit');
  f.emit(row(38, '测试实时到达'));
  assert.deepEqual(f.view().ids, [36, 38]);
  f.layout([36, 38]);
  await f.tick();
  assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=38']);
  f.reads[0].resolve(json({}));
  f.gets[0].resolve(history([row(37, '测试撤回前'), row(36, '测试我的旧文', me), row(35, '测试对方旧文', peer, like(1))]));
  await flush();
  const second = f.view();
  assert.deepEqual(second.ids, [35, 36, 37, 38]);
  assert.ok(second.texts.includes('测试我的首改') && !second.texts.includes('测试我的旧文'));
  assert.ok(second.texts.includes('like 1'));
  await f.tick();
  f.emit(row(35, '测试对方新文', peer, like(2)), 'edit');
  f.emit(row(36, '测试我的新文', me), 'edit');
  f.emit(row(39, '测试末条对照'));
  assert.ok(f.view().texts.includes('like 2'));
  f.layout([35, 36, 37, 38, 39]);
  await f.tick();
  assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=38', '/chat/api/channels/8/read?message_id=39']);
  f.reads[1].resolve(json({}));
  f.emit(row(37, '测试撤回前', peer, deleted), 'delete');
  f.emit(row(35, '测试对方新文', peer, like(3)), 'refresh');
  f.emit(row(39, '测试末条对照'));
  f.emit(row(40, '错误频道'), 'sent', undefined, '/chat/9');
  await flush();
  for (const final of [f.view(), f.view()]) {
    assert.deepEqual(final.ids, [35, 36, 37, 38, 39]);
    assert.deepEqual(final.texts.filter(t => /^测试|^like/.test(t)),
      ['测试对方新文', 'like 3', '测试我的新文', '测试实时到达', '测试末条对照']);
    assert.match(final.rows[2].texts.join(), /撤回|删除/);
  }
  assert.equal(f.reads.length, 2);
  assert.equal(f.timers.size, 0);
});

test('opaque retained keys: peer edit, reaction alone and mine edit invalidate only their row, not append or render', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(35, 'private-original', peer, like(1)), row(36, 'private-mine', me)]));
  await flush();
  f.layout([35, 36]);
  await f.tick();
  f.reads[0].reject(new Error('unconfirmed read'));
  await flush();
  let before = f.view();
  for (const [index, message, text] of [
    [0, row(35, 'private-edit', peer, like(1)), 'private-edit'],
    [0, row(35, 'private-edit', peer, like(2)), 'like 2'],
    [1, row(36, 'private-update', me), 'private-update']
  ]) {
    f.emit(message, 'refresh');
    f.layout([35, 36]);
    const next = f.view();
    assert.notEqual(next.keys[index], before.keys[index]);
    assert.equal(next.keys[1 - index], before.keys[1 - index]);
    assert.ok(next.rows[index].texts.includes(text));
    assert.deepEqual(f.view().keys, next.keys);
    before = next;
  }
  assert.equal(f.timers.size, 0);
  assert.equal(f.reads.length, 1, 'an edit must not retry a failed read');
  f.emit(row(37, 'private-append'));
  assert.deepEqual(f.view().keys.slice(0, 2), before.keys);
  for (const k of f.view().keys) {
    assert.ok(typeof k === 'string' && k.length < 80);
    assert.doesNotMatch(k, /private|sample|guest|like|[{}]/);
  }
});

test('changed or inserted neighbour updates time grouping; stale indexes do not crash a retained builder', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(30, 'old'), row(32, 'next')]));
  await flush();
  const before = f.view();
  assert.deepEqual(before.rows.map(r => r.time), [true, false]);
  f.emit(row(30, 'old', peer, { created_at: '2026-12-15T06:05:01Z' }), 'edit');
  assert.deepEqual(f.view().rows.map(r => r.time), [true, true]);
  f.emit(row(31, 'between'));
  assert.deepEqual(f.view().rows.map(r => r.time), [true, true, false]);
  assert.equal(f.page.shouldShowTime(3), false);
});

test('deleted history (including mine), past and bus never display retained body or reactions; only full restore revives it', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(35, 'private-a', peer, deleted), row(36, 'private-b', me, deleted)], true));
  await flush();
  function onlyPlaceholders(count) {
    const { texts } = f.view();
    assert.doesNotMatch(texts.join(), /private|like/);
    assert.equal(texts.filter(t => /撤回|删除/.test(t)).length, count);
  }
  onlyPlaceholders(2);
  f.view().list.onReachStart();
  f.gets[1].resolve(history([row(34, 'private-past', peer, deleted)]));
  await flush();
  f.emit(row(37, 'private-event', peer, deleted), 'delete');
  f.emit(row(37, 'private-replay'));
  f.emit({ id: 35 }, 'restore');
  f.emit(row(36, 'private-not-restored', me, deleted), 'restore');
  onlyPlaceholders(4);
  f.emit(row(37, 'restored', peer, like(1)), 'restore');
  assert.deepEqual(f.view().texts.filter(t => /restored|like/.test(t)), ['restored', 'like 1']);
  f.emit({ id: 37 }, 'edit');
  assert.ok(f.view().texts.includes('restored'));
});

test('both pages deduplicate internally and across the frontier, keep newer events and anchor the same row on retry', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(32, 'new'), row(30, 'first'), row(30, 'first')], true));
  await flush();
  assert.deepEqual(f.ids(), [30, 32]);
  await f.tick();
  f.viewport.atEnd = false;
  const start = f.view().list.onReachStart;
  start(); start();
  f.gets[1].reject(new Error('past unavailable'));
  await flush();
  f.view().list.onReachStart();
  assert.equal(f.gets.length, 2);
  f.view().retry();
  const past = '/chat/api/channels/8/messages?page_size=50&target_message_id=30&direction=past';
  assert.deepEqual(f.gets.slice(1).map(r => r.path), [past, past]);
  f.emit(row(30, 'newer edit'), 'edit');
  f.gets[2].resolve(history([row(30, 'snapshot'), row(29, 'b'), row(28, 'a'), row(29, 'b')], true));
  await flush();
  assert.deepEqual(f.ids(), [28, 29, 30, 32]);
  assert.ok(f.view().texts.includes('newer edit'));
  f.emit(row(27, 'out of order'));
  await f.tick();
  assert.deepEqual(f.scrolls, ['Bottom', [5, false, 'START']]);
  f.view().list.onReachStart();
  f.gets[3].resolve(history([row(27, 'overlap')], true));
  await flush();
  f.view().list.onReachStart();
  assert.equal(f.gets.length, 4);
  assert.equal(f.timers.size, 0);
});

for (const network of ['failure', 'throw']) {
  test(`initial ${network} with visible messages offers an explicit retry, not a forced follow or reload loop`, async () => {
    const f = mount();
    f.emit(row(40, 'seen'));
    f.view().list.onScrollStart();
    f.viewport.atEnd = false;
    if (network === 'throw') f.gets[0].reject(new Error('initial'));
    else f.gets[0].resolve(failure());
    await flush();
    const failed = f.view();
    assert.ok(failed.texts.includes('seen'));
    assert.equal(typeof failed.retry, 'function');
    failed.list.onReachStart();
    assert.equal(f.gets.length, 1);
    failed.retry(); failed.retry();
    assert.equal(f.gets.length, 2);
    assert.equal(f.gets[1].path, f.gets[0].path);
    f.emit(row(40, 'edited'), 'edit');
    f.gets[1].resolve(history([row(40, 'stale'), row(39, 'prior')]));
    await flush(); await f.tick();
    assert.deepEqual(f.view().ids, [39, 40]);
    assert.ok(f.view().texts.includes('edited'));
    assert.equal(f.view().retry, undefined);
    assert.deepEqual([f.scrolls, f.reads, f.posts], [[], [], []]);
  });
}

test('out-of-order bus messages sort once per id and only a new tail follows; scrolling cancels even during held GET', async () => {
  const f = mount();
  f.emit(row(39, 'latest'));
  f.view().list.onScrollStart();
  f.emit(row(37, 'earlier'));
  f.emit(row(39, 'updated'), 'edit');
  assert.deepEqual(f.ids(), [37, 39]);
  assert.equal(f.timers.size, 0);
  f.viewport.atEnd = false;
  f.gets[0].resolve(history([row(34, 'past')]));
  await flush(); await f.tick();
  assert.deepEqual([f.scrolls, f.reads], [[], []]);
  f.viewport.atEnd = true;
  f.layout([37, 39]);
  f.view().list.onReachEnd();
  f.emit(row(40, 'new'));
  f.layout([39, 40]);
  f.view().list.onReachEnd();
  await f.tick();
  assert.deepEqual(f.scrolls, ['Bottom']);
  assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=39']);
  f.reads[0].resolve(json({}));
  await flush();
  f.reads[1].reject(new Error('ack lost'));
  await flush();
  assert.equal(f.reads.length, 2);
  dragBack(f, f.view().list, 2);
  f.view().list.onReachEnd();
  f.reads[2].resolve(json({}));
  await flush();
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths().slice(1), Array(2).fill('/chat/api/channels/8/read?message_id=40'));
});

test('send is click-only, trimmed once, with unique positive wire and bubble ids even at clock/random collisions', async () => {
  const f = mount({ frozenClock: true });
  const input = f.view();
  input.change('   '); input.send();
  input.change(' first '); input.send(); input.send();
  input.change('second'); input.send(); input.change('still typing');
  assert.deepEqual(f.posts.map(p => [p.path, p.body.message]), [['/chat/8', 'first'], ['/chat/8', 'second']]);
  const ids = f.posts.map(p => p.body.staged_id);
  assert.ok(ids.every(n => Number.isSafeInteger(n) && n > 0));
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(Array.from(f.page.messages, m => m.stagedId), ids);
  assert.equal(new Set(f.ids()).size, 2);
  assert.equal(new Set(f.view().keys).size, 2);
  f.posts[1].resolve(ack(44));
  await flush();
  f.emit(row(43, 'incoming'));
  f.posts[0].resolve(ack(42));
  await flush();
  f.emit(row(44, 'second: serialized', me), 'sent', ids[1]);
  assert.deepEqual(f.view().ids, [42, 43, 44]);
  assert.ok(f.view().texts.includes('second: serialized'));
  assert.equal(f.page.draft, 'still typing');
  assert.equal(f.posts.length, 2);
});

test('held GET merges pending, failed and confirmed locals; pagination uses a positive cursor', async () => {
  const f = mount();
  const pending = f.send('pending'), failed = f.send('kept'), sent = f.send('accepted');
  f.view().change('next draft');
  failed.resolve(failure(422, { error: { requiresChallenge: false, userReason: '合成拒绝', message: 'internal' } }));
  sent.resolve(ack(41));
  await flush();
  assert.deepEqual(f.toasts, ['合成拒绝']);
  f.gets[0].resolve(history([row(30, 'prior')], true));
  await flush();
  assert.deepEqual(Array.from(f.page.messages, m => [m.message, !!m.pending, !!m.failed]), [
    ['prior', false, false], ['accepted', false, false], ['pending', true, false], ['kept', false, true]
  ]);
  f.view().list.onReachStart();
  assert.match(f.gets[1].path, /target_message_id=30&direction=past$/);
  f.gets[1].resolve(history([row(29, 'older'), row(29, 'older'), row(30, 'stale')]));
  pending.resolve(ack(40));
  await flush(); await f.tick();
  assert.deepEqual(f.ids().slice(0, 4), [29, 30, 40, 41]);
  assert.ok(f.view().texts.includes('kept'));
  assert.equal(f.page.draft, 'next draft');
  assert.equal(f.posts.length, 3);
});

test('self event without staged_id before POST retains authoritative content, reactions and edits exactly once', async () => {
  const f = mount();
  const post = f.send('local');
  f.emit(row(42, 'canonical', me));
  f.emit(row(42, 'edited', me, like(2)), 'edit');
  post.resolve(ack(42));
  await flush(); f.layout([42]); await f.tick();
  assert.deepEqual(f.ids(), [42]);
  assert.deepEqual([f.page.messages[0].message, f.page.messages[0].reactions[0].count], ['edited', 2]);
  assert.deepEqual(f.toasts, []);
  assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=42']);
});

for (const outcome of ['failure', 'reject', 'ack']) {
  test(`matching self receipt wins over later POST ${outcome}; no duplicate, failure or extra write`, async () => {
    const f = mount();
    const post = f.send('local');
    f.view().change('next draft');
    f.emit(row(42, 'canonical', me), 'sent', post.body.staged_id);
    assert.deepEqual(f.ids(), [42]);
    f.emit(row(42, 'latest edit', me), 'edit');
    if (outcome === 'reject') post.reject(new Error('lost reply'));
    else post.resolve(outcome === 'ack' ? ack(42) : failure());
    await flush(); f.layout([42]); await f.tick();
    assert.deepEqual(f.toasts, []);
    assert.deepEqual(f.ids(), [42]);
    assert.ok(f.view().texts.includes('latest edit'));
    assert.equal(f.page.draft, 'next draft');
    assert.equal(f.posts.length, 1);
    assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=42']);
  });
}

test('a staged id is not authorship: peer or anonymous receipts cannot swallow a pending send', async () => {
  const f = mount();
  const post = f.send('local'), sid = post.body.staged_id;
  f.emit(row(44, 'peer collision'), 'sent', sid);
  f.emit({ id: 41, message: 'unknown author' }, 'sent', sid);
  assert.deepEqual(Array.from(f.page.messages, m => [m.message, !!m.pending]),
    [['unknown author', false], ['peer collision', false], ['local', true]]);
  f.emit(row(43, 'mine', me), 'sent', sid);
  post.resolve(ack(43));
  await flush();
  assert.deepEqual(f.ids(), [41, 43, 44]);
  assert.ok(f.view().texts.includes('mine'));
  assert.deepEqual(f.toasts, []);
});

for (const outcome of ['reject', 'network', 'timeout', 'malformed']) {
  test(`POST ${outcome} is uncertain, never replays or hangs, and a late matched event still reconciles`, async () => {
    const f = mount();
    const post = f.send('once');
    const pending = f.view();
    assert.ok(pending.texts.includes('发送中'));
    pending.change('not submitted');
    if (outcome === 'reject') post.reject(new Error('private exception'));
    else if (outcome === 'timeout') post.resolve(failure(408));
    else post.resolve(outcome === 'network' ? failure(0) : json({}));
    await flush(); await f.tick();
    assert.deepEqual(Array.from(f.page.messages, m => [m.message, !!m.pending, !!m.failed]), [['once', false, true]]);
    const failed = f.view();
    assert.notEqual(failed.keys[0], pending.keys[0]);
    assert.equal(f.toasts.length, 1);
    assert.doesNotMatch([...failed.texts, ...f.toasts].join(), /发送中|未送达|没发出去|发送失败|private exception/);
    assert.match(failed.texts.join(), /未知|未确认|无法确认|不确定/);
    assert.equal(f.reads.length, 0);
    f.emit(row(45, 'late receipt', me), 'sent', post.body.staged_id);
    await f.tick();
    assert.deepEqual(f.view().ids, [45]);
    assert.equal(f.page.draft, 'not submitted');
    assert.equal(f.posts.length, 1);
  });
}

test('an invalid channel never enables a retained send, subscribes, reads or clears the draft', () => {
  for (const channelId of [0, -1, NaN, 1.5]) {
    const f = mount({ channelId });
    f.page.draft = 'keep';
    f.view().send();
    assert.deepEqual([f.posts.length, f.subscriptions.length, f.gets.length, f.timers.size], [0, 0, 0, 0]);
    assert.equal(f.page.draft, 'keep');
  }
});

function lose(f, reason) {
  if (reason === 'channel') f.page.channelId = 9;
  else if (reason === 'account') f.page.currentUser = { id: 7, username: 'other' };
  else {
    f.page.aboutToDisappear();
    if (reason === 'remount') f.page.aboutToAppear();
  }
}

for (const reason of ['detach', 'remount', 'channel', 'account']) {
  test(`retained input, send and list callbacks are inert after ${reason}`, async () => {
    const f = mount();
    f.gets[0].resolve(history([row(38, 'old')], true));
    await flush();
    const old = f.view();
    old.list.onScrollStart();
    lose(f, reason);
    if (reason === 'remount') {
      f.viewport.atEnd = false;
      f.emit(row(55, 'replacement'));
      f.view().list.onScrollStart();
      f.viewport.atEnd = true;
    }
    f.page.draft = 'do not consume';
    old.send(); old.change('obsolete'); old.list.onReachEnd(); old.list.onReachStart();
    await f.tick();
    assert.deepEqual([f.posts.length, f.reads.length, f.scrolls.length, f.gets.length], [0, 0, 0, reason === 'remount' ? 2 : 1]);
    assert.equal(f.page.draft, 'do not consume');
  });

  test(`in-flight send, window, follow timer and history lose authority after ${reason}`, async () => {
    const f = mount();
    const first = f.send('first'), second = f.send('second');
    const staleTimer = [...f.timers.values()][0];
    lose(f, reason);
    if (reason === 'remount') {
      assert.deepEqual(f.ids(), []);
      f.view().change('fresh');
    }
    const before = JSON.stringify(f.page.messages), draft = f.page.draft;
    const registrations = [];
    f.windows[0].resolve({ on: (...args) => registrations.push(args) });
    f.gets[0].resolve(history([row(40, 'stale')]));
    first.resolve(ack(41)); second.resolve(failure());
    staleTimer();
    await flush();
    assert.equal(JSON.stringify(f.page.messages), before);
    assert.equal(f.page.draft, draft);
    assert.deepEqual([f.reads, f.toasts, f.scrolls, registrations], [[], [], [], []]);
    assert.equal(f.posts.length, 2);
    if (reason === 'channel') {
      f.page.aboutToDisappear();
      assert.deepEqual(f.subscriptions, [['/chat/8', -1], ['/chat/8']]);
    }
  });
}

test('teardown never writes reactive fields; new appearance resets loading and pagination, old read and past cannot settle into it', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(41, 'old')], true));
  await flush(); f.layout([41]); await f.tick();
  f.view().list.onReachStart();
  assert.equal(f.page.isLoadingMore, true);
  const writes = [];
  for (const [, field] of source.matchAll(/@State\s+(?:private\s+)?(\w+)\s*:/g)) {
    let value = f.page[field];
    Object.defineProperty(f.page, field, { get: () => value, set: v => { writes.push(field); value = v; } });
  }
  f.page.aboutToDisappear();
  f.emit(row(45, 'ignored'));
  assert.deepEqual(writes, []);
  f.page.aboutToAppear();
  assert.equal(f.page.isLoadingMore, false);
  assert.equal(f.page.hasMorePast, false);
  f.gets[2].resolve(history([row(32, 'fresh')]));
  await flush(); f.layout([32]); await f.tick();
  f.gets[1].resolve(history([row(39, 'stale past')]));
  f.reads[0].resolve(json({}));
  await flush();
  assert.deepEqual(f.view().ids, [32]);
  assert.equal(f.timers.size, 0);
  f.reads[1].reject(new Error('new read failed'));
  await flush();
  dragBack(f, f.view().list, 2);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), [41, 32, 32].map(id => `/chat/api/channels/8/read?message_id=${id}`));
});

test('queued history anchor and old keyboard listener do not operate on a replacement appearance', async () => {
  const f = mount();
  const listeners = [];
  f.windows[0].resolve({ on: (_, cb) => listeners.push(cb), off: (_, cb) => listeners.push(cb) });
  f.gets[0].resolve(history([row(41, 'old')], true));
  await flush();
  const height = n => ({ type: 1, area: { bottomRect: { height: n } } });
  listeners[0](height(42));
  assert.equal(f.page.keyboardHeight, 42);
  f.view().list.onReachStart();
  f.gets[1].resolve(history([row(39, 'past')]));
  await flush();
  f.page.aboutToDisappear();
  assert.equal(listeners[1], listeners[0]);
  f.page.aboutToAppear();
  listeners[0](height(70));
  await f.tick();
  assert.equal(f.page.keyboardHeight, 0);
  assert.deepEqual(f.scrolls, []);
});

test('an edit before a duplicate sent receipt is not overwritten by its older body; no forced read away from end', async () => {
  const f = mount();
  const post = f.send('draft');
  f.viewport.atEnd = false;
  f.view().list.onScrollStart();
  f.emit(row(42, 'edited', me), 'edit');
  f.emit(row(42, 'original', me), 'sent', post.body.staged_id);
  post.resolve(failure());
  await flush(); await f.tick();
  assert.deepEqual(f.ids(), [42]);
  assert.ok(f.view().texts.includes('edited'));
  assert.deepEqual([f.scrolls, f.toasts, f.reads], [[], [], []]);
});

test('GET after a delete or explicit restore cannot resurrect deleted text or undo the restore', async () => {
  const f = mount();
  f.emit(row(42, 'private', me, deleted), 'delete');
  f.emit(row(43, 'revived'), 'restore');
  f.gets[0].resolve(history([row(42, 'private', me), row(43, 'private', peer, deleted)]));
  await flush(); await f.tick();
  const { texts } = f.view();
  assert.doesNotMatch(texts.join(), /private|like/);
  assert.match(texts.join(), /撤回|删除/);
  assert.ok(texts.includes('revived'));
});

test('remount may reuse a server id but not its previous rendering or retained retry', async () => {
  const f = mount();
  f.gets[0].resolve(failure());
  await flush();
  const retry = f.view().retry;
  assert.equal(typeof retry, 'function');
  retry();
  f.gets[1].resolve(history([row(42, 'old')]));
  await flush();
  assert.ok(f.view().texts.includes('old'));
  f.page.aboutToDisappear();
  f.page.channelId = 9;
  f.page.aboutToAppear();
  f.gets[2].resolve(history([row(42, 'fresh')]));
  await flush();
  retry();
  assert.equal(f.gets.length, 3);
  assert.ok(f.view().texts.includes('fresh'));
  f.send('new owner');
  assert.deepEqual(f.posts.map(p => p.path), ['/chat/9']);
});

test('past response alone deduplicates repeated ids and overlap before computing the anchor', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(30, 'current')], true));
  await flush(); await f.tick();
  f.view().list.onReachStart();
  f.gets[1].resolve(history([row(29, 'prior'), row(30, 'other'), row(29, 'prior')]));
  await flush(); await f.tick();
  assert.deepEqual(f.ids(), [29, 30]);
  assert.deepEqual(f.scrolls, ['Bottom', [3, false, 'START']]);
  assert.ok(f.view().texts.includes('current'));
});

test('an earlier id arriving during a past read does not end pagination or change the original anchor', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(30, 'anchor')], true));
  await flush(); await f.tick();
  f.view().list.onReachStart();
  f.emit(row(27, 'early'));
  f.gets[1].resolve(history([row(29, 'previous'), row(28, 'previous')], true));
  await flush(); await f.tick();
  assert.deepEqual(f.ids(), [27, 28, 29, 30]);
  assert.deepEqual(f.scrolls, ['Bottom', [5, false, 'START']]);
  f.view().list.onReachStart();
  assert.match(f.gets[2].path, /target_message_id=28&direction=past$/);
});

test('held history cannot rearm a cancelled follow before the viewport has moved', async () => {
  const f = mount();
  f.emit(row(38, 'new'));
  f.view().list.onScrollStart();
  f.gets[0].resolve(history([row(37, 'older')]));
  await flush(); f.layout([37, 38]); await f.tick();
  assert.deepEqual([f.scrolls, f.reads], [[], []]);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=38']);
});

test('the POST id cannot turn an existing peer row into a self receipt', async () => {
  const f = mount();
  const post = f.send('local body');
  f.emit(row(42, 'other body'), 'sent', post.body.staged_id);
  post.resolve(ack(42));
  await flush();
  assert.deepEqual(Array.from(f.page.messages, m => [m.message, !!m.pending, !!m.failed]),
    [['other body', false, false], ['local body', false, true]]);
  assert.equal(f.posts.length, 1);
});

test('a history tombstone also masks an id-only POST confirmation and a missing author is safe to render', async () => {
  const f = mount();
  f.send('private draft').resolve(ack(41));
  await flush();
  assert.ok(f.view().texts.includes('private draft'));
  f.gets[0].resolve(history([row(41, 'private GET', me, deleted), row(42, 'private gone', null, deleted)]));
  await flush();
  assert.doesNotMatch(f.page.messages[0].message, /private/);
  const { texts } = f.view();
  assert.doesNotMatch(texts.join(), /private|like/);
  assert.equal(texts.filter(t => /撤回|删除/.test(t)).length, 2);
});

test('retained submit after disposal never reads a destroyed reactive draft', async () => {
  const f = mount();
  const { send } = f.view();
  f.page.aboutToDisappear();
  let reads = 0;
  Object.defineProperty(f.page, 'draft', { get() { reads++; return 'obsolete'; } });
  await send();
  assert.equal(reads, 0);
  assert.equal(f.posts.length, 0);
});

test('a complete untagged replacement is not a duplicate sent; id-only data cannot blank the row', async () => {
  const f = mount();
  f.emit(row(38, 'first'));
  await f.tick();
  assert.ok(f.view().texts.includes('first'));
  f.emit(row(38, 'second', peer, like(3)), '');
  f.emit({ id: 38 }, '');
  assert.deepEqual(f.view().texts.filter(t => /first|second|like/.test(t)), ['second', 'like 3']);
  assert.equal(f.timers.size, 0);
});

test('a replayed sent is not a restore when the held page carries a deletion for that same id', async () => {
  const f = mount();
  f.emit(row(35, 'private replay', peer, like(4)));
  f.emit(row(36, 'restored', me), 'restore');
  f.emit(row(36, 'current edit', me), 'edit');
  f.view();
  f.gets[0].resolve(history([row(35, 'private old', peer, deleted), row(36, 'private old', me, deleted)]));
  await flush();
  const { texts } = f.view();
  assert.doesNotMatch(texts.join(), /private|like/);
  assert.match(texts.join(), /撤回|删除/);
  assert.ok(texts.includes('current edit'));
});

test('a delayed ListItem never uses its old index to group a different pair after a prepend', async () => {
  const f = mount({ deferItems: true });
  f.gets[0].resolve(history([row(30, 'first'), row(31, 'next')], true));
  await flush();
  const before = f.view();
  const buildNext = f.builders.at(-1);
  before.list.onReachStart();
  f.gets[1].resolve(history([row(20, 'early', peer, { created_at: '2026-12-15T05:00:00Z' })]));
  await flush();
  assert.equal(f.view().keys[2], before.keys[1]);
  assert.deepEqual(buildNext(), ['next'], 'no time label between #30 and #31');
});

test('before List binds, a failed position query cannot drop the next event or imply it was seen', async () => {
  const f = mount();
  f.page.scroller.isAtEnd = () => { throw new Error('not bound'); };
  f.emit(row(36, 'edit'), 'edit');
  f.emit(row(38, 'new'));
  f.gets[0].resolve(history([row(35, 'previous')]));
  await flush(); await f.tick();
  assert.deepEqual(f.ids(), [35, 36, 38]);
  assert.equal(f.reads.length, 0);
  f.page.scroller.isAtEnd = () => true;
  f.layout([35, 36, 38]);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), ['/chat/api/channels/8/read?message_id=38']);
});

function assertMasked(f, id) {
  const state = f.page.messages.find(m => m.id === id);
  assert.ok(state.deleted_at, `#${id} remains deleted`);
  assert.equal(state.reactions, undefined);
  assert.doesNotMatch(state.message, /private/);
  for (const render of [f.view(), f.view()]) {
    const texts = render.rows.find(r => r.id === id).texts.join();
    assert.match(texts, /删除|撤回/);
    assert.doesNotMatch(texts, /private|like/);
  }
}

test('I1: a fresh initial retry can revoke a restore from before its dispatch', async () => {
  const f = mount();
  f.gets[0].resolve(failure());
  await flush();
  f.emit(row(35, 'private restored', peer, like(2)), 'restore');
  const restored = f.view();
  assert.ok(restored.texts.includes('like 2'));
  restored.retry();
  f.gets[1].resolve(history([row(35, 'private deleted', peer, deleted)]));
  await flush();
  assertMasked(f, 35);
  assert.notEqual(f.view().keys[0], restored.keys[0]);
  f.emit(row(35, 'private replay'));
  assertMasked(f, 35);
});

test('I1: only the restore during the past GET beats its tombstone, even with later edits', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(35, 'first'), row(36, 'second')], true));
  await flush();
  f.emit(row(35, 'private restore', peer, like(2)), 'restore');
  f.view().list.onReachStart();
  f.emit(row(35, 'private subsequent edit'), 'edit');
  f.emit(row(36, 'active'), 'restore');
  f.emit(row(36, 'still active', peer, like(3)), 'refresh');
  const before = f.view().rows[1];
  f.gets[1].resolve(history([row(34, 'past'), row(35, 'private', peer, deleted), row(36, 'private', peer, deleted)]));
  await flush();
  assertMasked(f, 35);
  const after = f.view().rows[2];
  assert.equal(after.key, before.key);
  assert.deepEqual(after.texts, ['still active', 'like 3']);
});

for (const source of ['history', 'bus', 'POST first']) {
  test(`I2: ${source} — only a matching successful POST retires the draft against an anonymous tombstone`, async () => {
    const f = mount();
    const post = f.send('private draft');
    const tombstone = row(41, 'private draft', null, deleted);
    if (source === 'POST first') {
      post.resolve(ack(41));
      await flush();
      assert.ok(f.view().texts.includes('private draft'));
    }
    if (source === 'bus') f.emit(tombstone, 'sent', post.body.staged_id);
    else f.gets[0].resolve(history([tombstone]));
    await flush();
    assertMasked(f, 41);
    if (source !== 'POST first') {
      assert.deepEqual(f.view().ids, [41, -post.body.staged_id]);
      assert.ok(f.view().texts.includes('发送中'));
      post.resolve(ack(41));
      await flush();
    }
    assert.deepEqual(f.view().ids, [41]);
    assertMasked(f, 41);
    assert.equal(f.page.messages[0].user?.id, undefined);
    assert.doesNotMatch(f.view().texts.join(), /private|发送中|未确认/);
    assert.deepEqual(f.toasts, []);
    assert.equal(f.posts.length, 1);
  });
}

test('I2: a deleted row with an explicit peer author still cannot consume the local send', async () => {
  const f = mount(), post = f.send('my own draft');
  f.emit(row(41, 'private peer', peer, deleted), 'sent', post.body.staged_id);
  post.resolve(ack(41));
  await flush();
  assertMasked(f, 41);
  assert.deepEqual(f.view().ids, [41, -post.body.staged_id]);
  assert.ok(f.page.messages[1].failed && f.view().texts.includes('my own draft'));
  assert.equal(f.posts.length, 1);
});

for (const order of ['POST then GET', 'GET then POST', 'edit during GET']) {
  test(`I3: ${order} — full self data wins, without invalidating a retained neighbour`, async () => {
    const f = mount();
    f.gets[0].resolve(failure());
    await flush();
    f.emit(row(41, 'neighbour', peer, { created_at: undefined }), 'edit');
    const post = f.send('v1');
    if (order !== 'GET then POST') {
      post.resolve(ack(42));
      await flush();
    }
    const before = f.view();
    assert.ok(before.texts.includes('v1'));
    before.retry();
    const stamp = '2026-12-15T06:12:00Z';
    if (order === 'edit during GET') f.emit(row(42, 'v3', me, { edited: true, created_at: stamp }), 'edit');
    f.gets[1].resolve(history([row(42, 'v2', me, { edited: true, created_at: stamp })]));
    await flush();
    const received = f.view().rows[1];
    if (order === 'GET then POST') {
      assert.ok(received.texts.includes('v2'));
      post.resolve(ack(42));
      await flush();
    }
    const final = f.view(), expected = order === 'edit during GET' ? 'v3' : 'v2';
    assert.deepEqual(final.ids, [41, 42]);
    assert.deepEqual(final.texts.filter(t => /^v\d/.test(t)), [expected]);
    assert.deepEqual([f.page.messages[1].edited, f.page.messages[1].created_at], [true, stamp]);
    assert.equal(final.keys[0], before.keys[0]);
    assert.notEqual(final.keys[1], before.keys[1]);
    assert.equal(final.keys[1], received.key);
    assert.deepEqual(f.toasts, []);
    assert.equal(f.posts.length, 1);
  });
}

test('I3: explicitly edited history cannot be rolled back by a delayed original sent', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(42, 'canonical edit', me, { edited: true })]));
  await flush();
  const before = f.view();
  f.emit(row(42, 'original', me));
  assert.ok(f.view().texts.includes('canonical edit'));
  assert.deepEqual(f.view().keys, before.keys);
  f.emit(row(42, 'new edit', me, { edited: true }), 'edit');
  assert.ok(f.view().texts.includes('new edit'));
});

test('I3: an unedited full server row replaces an ID-only confirmation, not an intervening live edit', async () => {
  const f = mount();
  f.send('draft A').resolve(ack(42));
  f.send('draft B').resolve(ack(43));
  await flush();
  f.emit(row(43, 'newer live', me), 'edit');
  const before = f.view();
  f.gets[0].resolve(history([row(42, 'serialized A', me), row(43, 'snapshot B', me)]));
  await flush();
  const after = f.view();
  assert.deepEqual(after.texts.filter(t => /draft|live|serialized|snapshot/.test(t)), ['serialized A', 'newer live']);
  assert.notEqual(after.keys[0], before.keys[0]);
});

const pastPath = id => `/chat/api/channels/8/messages?page_size=50&target_message_id=${id}&direction=past`;
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => row(first + i, `history ${first + i}`));

for (const when of ['before initial release', 'before past', 'during past', 'before retry']) {
  test(`I4: isolated edit #7 ${when} never jumps across #100 or becomes the fetched boundary`, async () => {
    const f = mount();
    const early = () => f.emit(row(7, 'edited seven', peer, { edited: true }), 'edit');
    if (when === 'before initial release') early();
    f.gets[0].resolve(history(range(101, 150), true));
    await flush(); await f.tick();
    f.viewport.atEnd = false;
    if (when === 'before past') early();
    f.view().list.onReachStart();
    if (when === 'before retry') {
      f.gets[1].resolve(failure());
      await flush();
      early();
      f.view().retry();
    }
    if (when === 'during past') early();
    assert.deepEqual(f.gets.slice(1).map(r => r.path), when === 'before retry' ? [pastPath(101), pastPath(101)] : [pastPath(101)]);
    f.gets.at(-1).resolve(history(range(51, 100), true));
    await flush(); await f.tick();
    assert.deepEqual(f.ids().slice(0, 3), [7, 51, 52]);
    assert.ok(f.view().texts.includes('history 100'));
    const anchor = f.scrolls.filter(Array.isArray);
    if (when === 'during past') assert.deepEqual(anchor, [[53, false, 'START']]);
    else assert.ok(anchor.every(a => a[0] === 2), 'do not scroll from #7 to the unrelated cursor #101');
    f.view().list.onReachStart();
    assert.equal(f.gets.at(-1).path, pastPath(51));
    f.gets.at(-1).resolve(history([...range(6, 50), row(7, 'duplicate')], true));
    await flush(); await f.tick();
    assert.deepEqual(f.ids(), Array.from({ length: 145 }, (_, i) => i + 6));
    assert.ok(f.view().texts.includes('edited seven'));
    f.view().list.onReachStart();
    assert.equal(f.gets.at(-1).path, pastPath(6));
  });
}

test('I4: an earlier event during an overlap-only page is not evidence of page progress', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(101, 'head')], true));
  await flush(); await f.tick();
  f.view().list.onReachStart();
  f.emit(row(7, 'isolated'), 'edit');
  f.gets[1].resolve(history([row(101, 'again')], true));
  await flush(); await f.tick();
  f.view().list.onReachStart();
  assert.deepEqual(f.gets.slice(1).map(r => r.path), [pastPath(101)]);
  assert.deepEqual(f.ids(), [7, 101]);
});

test('I4: a fetched lower boundary made entirely of live duplicates still lets the reader reach older history explicitly', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(101, 'head')], true));
  await flush(); await f.tick();
  f.view().list.onReachStart();
  f.emit(row(100, 'live 100'), 'edit');
  f.emit(row(7, 'isolated'), 'edit');
  f.gets[1].resolve(history([row(100, 'old 100')], true));
  await flush(); await f.tick();
  const view = f.view();
  view.list.onReachStart();
  assert.equal(f.gets.length, 2, 'no automatic fetch loop on a page without new rows');
  assert.equal(typeof view.earlier, 'function');
  view.earlier();
  assert.equal(f.gets[2].path, pastPath(100));
  f.gets[2].resolve(history([row(99, 'missing 99')]));
  await flush();
  assert.deepEqual(f.view().ids, [7, 99, 100, 101]);
  assert.ok(f.view().texts.includes('live 100'));
});

const readPath = id => `/chat/api/channels/8/read?message_id=${id}`;

test('I5 QA52: IME leaves only locals 2/3 exposed at end; dismissing it exposes #151 once without another end event', async () => {
  const f = mount();
  const listeners = [];
  f.windows[0].resolve({ on: (_, callback) => listeners.push(callback) });
  f.gets[0].resolve(history([row(60, '测试历史')]));
  await flush();
  f.layout([60]);
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60)]);
  f.reads[0].resolve(json({}));
  await flush();
  const keyboard = height => listeners[0]({ type: 1, area: { bottomRect: { height } } });
  keyboard(572);
  const locals = [];
  for (const text of ['1', '2', '3']) {
    locals.push(-f.send(text).body.staged_id);
    f.layout(locals.slice(-2));
    await f.tick();
  }
  f.emit(row(151, '对方消息151'));
  const hidden = f.layout(locals.slice(-2));
  assert.deepEqual(hidden.ids, [60, 151, ...locals]);
  hidden.list.onReachEnd();
  await f.tick();
  hidden.list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(60)], 'physical bottom is not exposure of #151');
  keyboard(0);
  assert.deepEqual(f.readPaths(), [readPath(60)], 'resizing alone is not exposure');
  f.layout([60, 151, ...locals]);
  await flush();
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)]);
  f.reads[1].resolve(json({}));
  await flush();
  f.emit(row(151, '对方消息151'));
  f.layout([60, 151, ...locals]).list.onReachEnd();
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)]);
  assert.deepEqual(f.posts.map(p => p.body.message), ['1', '2', '3']);
});

test('I5: neither a not-yet-built tail nor a zero-area or disappeared item proves visibility', async () => {
  const f = mount();
  f.emit(row(151, 'peer'));
  await f.tick();
  assert.deepEqual(f.reads, []);
  const view = f.view(), events = view.rows[0].events;
  events.onVisibleAreaChange?.(true, 0);
  view.list.onReachEnd();
  events.onDisAppear?.();
  events.onVisibleAreaChange?.(true, 1);
  assert.deepEqual(f.reads, []);
  events.onAppear?.();
  assert.deepEqual(f.reads, []);
  f.layout([151]);
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: visibility lost before the follow fires is revoked; failed locals at end do not count', async () => {
  const f = mount();
  const local = f.send('unconfirmed');
  local.resolve(failure());
  await flush();
  f.emit(row(151, 'peer'));
  f.layout([151]);
  assert.deepEqual(f.reads, []);
  f.layout([-local.body.staged_id]);
  await f.tick();
  assert.deepEqual(f.reads, []);
  f.viewport.atEnd = false;
  f.layout([151]);
  f.view().list.onReachEnd();
  assert.deepEqual(f.reads, []);
  f.viewport.atEnd = true;
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: a delayed old key cannot expose its replacement or hide the new proof', async () => {
  const f = mount();
  f.emit(row(151, 'original'));
  const old = f.layout([151]).rows[0];
  f.emit(row(151, 'edited'), 'edit');
  const edited = f.view();
  assert.notEqual(old.key, edited.keys[0]);
  old.events.onVisibleAreaChange?.(true, 1);
  await f.tick();
  assert.deepEqual(f.reads, []);
  f.viewport.atEnd = false;
  f.layout([151]);
  old.events.onVisibleAreaChange?.(false, 0);
  assert.equal(typeof old.events.onDisAppear, 'function');
  old.events.onDisAppear();
  f.viewport.atEnd = true;
  edited.list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: a replacement epoch reusing the ID ignores delayed layout and end callbacks from the previous epoch', async () => {
  const f = mount();
  f.emit(row(151, 'first'));
  const old = f.layout([151]);
  lose(f, 'remount');
  f.emit(row(151, 'second'));
  f.view();
  await f.tick();
  old.rows[0].events.onAppear?.();
  old.rows[0].events.onVisibleAreaChange?.(true, 1);
  old.list.onReachEnd();
  assert.deepEqual(f.reads, []);
  f.layout([151]);
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: an outstanding previous read cannot flush a newer tail once it is hidden', async () => {
  const f = mount();
  f.emit(row(60, 'first'));
  f.layout([60]);
  await f.tick();
  f.emit(row(151, 'second'));
  f.layout([60, 151]);
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60)]);
  f.layout([60]);
  f.reads[0].resolve(json({}));
  await flush();
  assert.deepEqual(f.readPaths(), [readPath(60)]);
  f.layout([151]);
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)]);
  f.view().list.onReachEnd();
  f.reads[1].resolve(failure());
  await flush();
  f.layout([]);
  f.emit(row(151, 'edited'), 'edit');
  f.layout([151]);
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)], 'layout and edits do not retry failed reads');
  dragBack(f, f.view().list, 2);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151), readPath(151)]);
});

test('I5: scroll start cancels a wait for exposure even after the follow timer, until a real reach-end', async () => {
  const f = mount();
  f.emit(row(151, 'peer'));
  const view = f.layout([]);
  await f.tick();
  view.list.onScrollStart();
  f.layout([151]);
  assert.deepEqual(f.reads, []);
  view.list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: an edit alone cannot start a read through layout, including during another read', async () => {
  const f = mount();
  f.emit(row(60, 'first'));
  f.layout([60]);
  await f.tick();
  f.emit(row(151, 'out-of-band edit'), 'edit');
  f.layout([60, 151]);
  f.reads[0].resolve(json({}));
  await flush(); await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60)]);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)]);
});

test('I5: an out-of-band edit cannot borrow an earlier queued follow to acknowledge itself', async () => {
  const f = mount();
  f.emit(row(60, 'arrived'));
  f.emit(row(151, 'edit only'), 'edit');
  f.layout([60, 151]);
  await f.tick();
  assert.deepEqual(f.readPaths(), []);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: cancelling a pending exposure also prevents held history rearming that follow', async () => {
  const f = mount();
  f.emit(row(151, 'waiting for layout'));
  const view = f.layout([]);
  await f.tick();
  view.list.onScrollStart();
  f.gets[0].resolve(history([row(60, 'history')]));
  await flush();
  f.layout([60, 151]);
  await f.tick();
  assert.deepEqual(f.scrolls, ['Bottom']);
  assert.deepEqual(f.readPaths(), []);
  f.view().list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

test('I5: consecutive sent events share one follow and wait for the newest row, not a visible predecessor', async () => {
  const f = mount();
  f.emit(row(60, 'first'));
  f.layout([60]);
  f.emit(row(151, 'last'));
  f.layout([60]);
  await f.tick();
  assert.deepEqual(f.scrolls, ['Bottom']);
  assert.deepEqual(f.readPaths(), []);
  f.layout([60, 151]);
  assert.deepEqual(f.readPaths(), [readPath(151)]);
});

for (const areaFirst of [true, false]) {
  const order = areaFirst ? 'area before appearance' : 'appearance before area';
  test(`I5 QA62: end before first mount, ${order}, no timer or second area needed for #38`, async () => {
    const f = mount();
    f.viewport.atEnd = false; // the first List is not at end yet when the bus publishes
    f.emit(row(36, '测试我的首改', me), 'edit');
    f.emit(row(38, '测试实时到达'));
    const first = f.view({ appear: false });
    f.viewport.atEnd = true;
    first.list.onReachEnd();
    assert.equal(f.timers.size, 0);
    const [other, tail] = first.rows.map(r => r.events);
    if (areaFirst) tail.onVisibleAreaChange(true, 1);
    else tail.onAppear();
    other.onVisibleAreaChange(true, 1);
    other.onAppear();
    assert.deepEqual(f.readPaths(), []);
    if (areaFirst) tail.onAppear();
    else tail.onVisibleAreaChange(true, 1);
    assert.deepEqual(f.readPaths(), [readPath(38)]);
    assert.equal(f.timers.size, 0);
    f.reads[0].resolve(json({}));
    f.gets[0].resolve(history([row(35, 'old'), row(36, 'old', me), row(37, 'old')]));
    await flush(); f.view(); await f.tick();
    f.emit(row(35, 'new', peer, like(2)), 'edit');
    f.emit(row(36, 'new', me), 'edit');
    f.emit(row(39, '测试末条对照'));
    const third = f.view({ appear: false });
    third.list.onReachEnd();
    const last = third.rows.at(-1).events;
    if (areaFirst) last.onVisibleAreaChange(true, 1);
    last.onAppear();
    if (!areaFirst) last.onVisibleAreaChange(true, 1);
    assert.deepEqual(f.readPaths(), [readPath(38)]);
    await f.tick();
    assert.deepEqual(f.readPaths(), [readPath(38), readPath(39)]);
    f.reads[1].resolve(json({}));
    await flush();
    f.emit(row(39, '测试末条对照'));
    f.view().list.onReachEnd();
    assert.deepEqual(f.readPaths(), [readPath(38), readPath(39)]);
  });

  test(`I5 QA62: queued follow, ${order}, checks the mounted row only after scroll`, async () => {
    const f = mount();
    f.emit(row(39, 'new'));
    const view = f.view({ appear: false });
    view.list.onReachEnd();
    const events = view.rows[0].events;
    if (areaFirst) events.onVisibleAreaChange(true, 1);
    events.onAppear();
    if (!areaFirst) events.onVisibleAreaChange(true, 1);
    assert.equal(f.timers.size, 1);
    assert.deepEqual(f.readPaths(), []);
    await f.tick();
    assert.deepEqual(f.scrolls, ['Bottom']);
    assert.deepEqual(f.readPaths(), [readPath(39)]);
  });
}

test('I5 QA53: initial area before appearance reads #60; hidden #151 waits for exposure through duplicate', async () => {
  const f = mount();
  f.gets[0].resolve(history([row(60, '测试历史')]));
  await flush();
  const first = f.layout([60], { appear: false });
  first.rows[0].events.onAppear();
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60)]);
  f.reads[0].resolve(json({}));
  await flush();
  const locals = ['1', '2', '3'].map(text => -f.send(text).body.staged_id);
  f.layout(locals.slice(1));
  await f.tick();
  f.emit(row(151, '对方消息151'));
  const hidden = f.layout(locals.slice(1), { appear: false });
  const peerRow = hidden.rows.find(r => r.id === 151);
  hidden.list.onReachEnd();
  peerRow.events.onVisibleAreaChange(false, 0);
  peerRow.events.onAppear();
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60)]);
  f.layout([60, 151, ...locals]);
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)]);
  f.reads[1].resolve(json({}));
  await flush();
  f.emit(row(151, '对方消息151'));
  f.layout([60, 151, ...locals]).list.onReachEnd();
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(60), readPath(151)]);
  assert.equal(f.posts.length, 3);
});

for (const loss of ['hidden', 'zero ratio', 'disappearance', 'scroll cancellation']) {
  test(`I5: pre-appearance positive then ${loss} cannot acknowledge on mount`, () => {
    const f = mount();
    f.emit(row(38, 'visible later'), 'edit');
    const view = f.view({ appear: false }), events = view.rows[0].events;
    view.list.onReachEnd();
    events.onVisibleAreaChange(true, 1);
    if (loss === 'disappearance') {
      events.onDisAppear();
      events.onVisibleAreaChange(true, 1); // late observation while the binding is retired
    } else if (loss === 'scroll cancellation') view.list.onScrollStart();
    else events.onVisibleAreaChange(loss === 'zero ratio', 0);
    events.onAppear();
    assert.deepEqual(f.readPaths(), []);
    if (loss === 'scroll cancellation') view.list.onReachEnd();
    else events.onVisibleAreaChange(true, 0.5);
    assert.deepEqual(f.readPaths(), [readPath(38)]);
  });
}

test('I5: even the same key recreated in the same epoch cannot inherit or be displaced by retired callbacks', () => {
  const f = mount();
  f.emit(row(38, 'retained'), 'edit');
  const first = f.view({ appear: false }), old = first.rows[0].events;
  first.list.onReachEnd();
  old.onVisibleAreaChange(true, 1);
  const next = f.view({ appear: false, recreateId: 38 }), fresh = next.rows[0].events;
  assert.deepEqual(next.keys, first.keys);
  assert.notEqual(old, fresh);
  fresh.onAppear();
  old.onAppear();
  old.onVisibleAreaChange(true, 1);
  old.onDisAppear();
  assert.deepEqual(f.readPaths(), []);
  fresh.onVisibleAreaChange(true, 1);
  assert.deepEqual(f.readPaths(), [readPath(38)]);
});

test('I5: area-first edit, failed read and fresh mount do not create or replay a read intent', async () => {
  const f = mount();
  f.emit(row(38, 'edit only'), 'edit');
  const first = f.layout([38], { appear: false });
  first.rows[0].events.onAppear();
  assert.deepEqual(f.readPaths(), []);
  first.list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(38)]);
  f.reads[0].resolve(failure());
  await flush();
  const next = f.layout([38], { appear: false, recreateId: 38 });
  next.rows[0].events.onAppear();
  await f.tick();
  assert.deepEqual(f.readPaths(), [readPath(38)]);
  dragBack(f, next.list, 1);
  next.list.onReachEnd();
  assert.deepEqual(f.readPaths(), [readPath(38), readPath(38)]);
});

for (const route of ['bus then retry', 'history then bus', 'bus twice', 'same history page']) {
  for (const peerFirst of [false, true]) {
    test(`N1: ${route}, ${peerFirst ? 'peer then anonymous' : 'anonymous then peer'} tombstones keep a distinct draft`, async () => {
      const f = mount();
      if (route === 'bus then retry') {
        f.gets[0].resolve(failure());
        await flush();
      }
      const post = f.send('my own draft');
      const tombstones = [row(41, 'private anonymous', null, deleted), row(41, 'private peer', peer, deleted)];
      if (peerFirst) tombstones.reverse();
      if (route === 'same history page') {
        f.gets[0].resolve(history(tombstones));
        await flush();
      } else {
        if (route === 'history then bus') {
          f.gets[0].resolve(history([tombstones[0]]));
          await flush();
        } else f.emit(tombstones[0], 'sent', post.body.staged_id);
        assertMasked(f, 41);
        assert.ok(f.view().texts.includes('发送中'));
        if (route === 'bus then retry') {
          f.view().retry();
          f.gets[1].resolve(history([tombstones[1]]));
          await flush();
        } else f.emit(tombstones[1], 'sent', post.body.staged_id);
      }
      assertMasked(f, 41);
      assert.deepEqual(f.view().ids, [41, -post.body.staged_id]);
      assert.ok(f.page.messages[1].pending);
      post.resolve(ack(41));
      await flush(); await f.tick();
      assertMasked(f, 41);
      const final = f.view();
      assert.deepEqual(final.ids, [41, -post.body.staged_id]);
      assert.ok(f.page.messages[1].failed && !f.page.messages[1].pending);
      assert.ok(final.texts.includes('my own draft') && final.texts.includes('发送未确认'));
      assert.doesNotMatch(final.texts.join(), /private|like|发送中/);
      assert.equal(f.toasts.length, 1);
      assert.equal(f.posts.length, 1);
    });
  }
}

test('N1: peer evidence cannot leak across IDs or appearances into an anonymous POST confirmation', async () => {
  const f = mount();
  f.emit(row(41, 'private previous', peer, deleted), 'delete');
  lose(f, 'remount');
  const post = f.send('private draft');
  f.gets[1].resolve(history([row(40, 'private unrelated', peer, deleted), row(41, 'private anonymous', null, deleted)]));
  await flush();
  post.resolve(ack(41));
  await flush();
  assert.deepEqual(f.view().ids, [40, 41]);
  assertMasked(f, 41);
  assert.equal(f.page.messages[1].user?.id, undefined);
  assert.deepEqual(f.toasts, []);
  assert.equal(f.posts.length, 1);
});

for (const loss of ['notified', 'silent', 'silent then detached']) {
  test(`I3: deferred ListItem suppresses old body without reactive writes in render: ${loss}`, async () => {
    const f = mount({ deferItems: true });
    f.gets[0].resolve(history([row(38, 'private body')])); await flush();
    f.view().change('private draft');
    const child = f.builders.at(-1);
    if (loss === 'notified') {
      f.context.publish(me.id, me.username, () => true);
      assert.equal(f.page.sessionLost, true, 'notified loss must remain synchronous');
    } else f.authority.valid = false;
    const writes = watchChatWrites(f.page);
    assert.deepEqual(child(), []);
    assert.deepEqual(writes, [], 'render must not notify or clear reactive state');
    if (loss === 'silent then detached') f.page.aboutToDisappear();
    await flush(); await f.tick();
    if (loss === 'silent then detached') assert.deepEqual(writes, [], 'queued cleanup cannot write after disappearance');
    else {
      assert.equal(f.page.sessionLost, true);
      assert.deepEqual([f.ids(), f.page.draft, f.page.title], [[], '', '']);
    }
    assert.equal(f.context.listeners.size + f.bus.listeners.size, 0);
    assert.deepEqual([f.reads, f.posts], [[], []]);
  });
}
