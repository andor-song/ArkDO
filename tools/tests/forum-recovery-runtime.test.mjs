import assert from 'node:assert/strict';
import test from 'node:test';
import { chatAccount } from './helpers/native-root-account.mjs';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { deferredMessages, flushMessages, messageFailure, messageOk, messagePageFixture } from './helpers/message-page-vm.mjs';

function component(name, methods, globals = {}) {
  const f = uiFixture({ Log: { i() {} }, LOG_TAG: name, friendlyFailure: () => '请重试', rawFailure: () => '',
    showToast() {}, TOAST_SHORT_MS: 1800, ...globals });
  const source = readEts(`views/pages/${name}`);
  const Page = f.run(`class Page { ${methods.map(key => method(source, key)).join('\n')} }; Page`);
  return { ...f, page: Object.assign(new Page(), { getUIContext: () => ({}) }) };
}

for (const kind of ['votes', 'reactions', 'boosts']) {
  test(`${kind}: refresh starts from newest; failed refresh preserves displayed rows and next page`, async () => {
    const { page } = component('UserHistoryListPage', ['loadInitial', 'loadMore', 'fetchPage', 'updateCursor']);
    const requests = [];
    const fetch = async (_, cursor) => {
      requests.push(cursor);
      if (requests.length === 3) return messageFailure();
      return messageOk({ items: [{ topicId: requests.length, cursor: 100 - requests.length }], hasMore: true });
    };
    Object.assign(page, { kind, nextCursor: 0, items: [], username: 'alice',
      service: { getVotedTopics: fetch, getReactionsGiven: fetch, getBoostsGiven: fetch } });
    await page.loadInitial(); await page.loadMore(); await page.loadInitial();
    assert.deepEqual(Array.from(page.items, row => row.topicId), [1, 2]);
    await page.loadMore(); await page.loadInitial(); await page.loadMore();
    assert.deepEqual(requests, kind === 'votes' ? [0, 1, 0, 2, 0, 1] : [0, 99, 0, 98, 0, 95]);
    assert.deepEqual(Array.from(page.items, row => row.topicId), [5, 6]);
  });
}

const chatHelpers = ['ownsChat', 'samePage', 'isCurrent', 'canInteract', 'forPage', 'endPosition', 'atEnd', 'displayMessage', 'mergeHistory', 'isMine', 'rememberPeer', 'invalidateRow'];

test('chat can retry a failed history request at the same boundary without duplicate messages', async () => {
  const chat = component('ChatPage', [...chatHelpers, 'loadMorePast'], { setTimeout: fn => fn(), ScrollAlign: { START: 0 } });
  const requests = [];
  const { page } = chat;
  Object.assign(page, chatAccount(chat, { id: 2, username: 'guest' }), {
    isRouteActive: () => true, pageActive: true, pageEpoch: 1, channelId: 8, mountedChannel: 8, messages: [{ id: 30 }],
    rowSources: new Map(), rowRevisions: new Map(), peerMessageIds: new Set(), restoreSequence: 0, historyBoundary: 30, hasMorePast: true,
    scroller: { scrollToIndex() {} },
    service: { async fetchMessages(channel, before) {
      requests.push([channel, before]);
      return requests.length === 1 ? messageFailure() : messageOk({ messages: [{ id: 29 }, { id: 30 }], hasMorePast: false });
    } } });
  await page.loadMorePast();
  assert.deepEqual(Array.from(page.messages, m => m.id), [30]);
  await page.loadMorePast(); await page.loadMorePast();
  assert.deepEqual(requests, [[8, 30], [8, 30]]);
  assert.deepEqual(Array.from(page.messages, m => m.id), [29, 30]);
});

function fakeTimers() {
  const tasks = new Map();
  let id = 0;
  const globals = { setTimeout: fn => (tasks.set(++id, fn), id), clearTimeout: id => tasks.delete(id) };
  return { tasks, globals, async tick() {
    assert.ok(tasks.size, 'expected a scheduled callback');
    const [next, run] = tasks.entries().next().value;
    tasks.delete(next);
    await run();
    await flushMessages();
  } };
}

function realtimeTopic(fetch) {
  const timers = fakeTimers();
  const source = readEts('views/pages/TopicDetailPage');
  const names = ['onRealtimeCreatedPost', 'flushCreatedPosts', 'getHighestPostNumber', 'clearIncomingBanner'];
  for (const name of ['scheduleCreatedPostFetch', 'resetCreatedPostFetch']) {
    if (source.includes(`private ${name}(`)) names.push(name);
  }
  const f = component('TopicDetailPage', names, { ...timers.globals,
    INCOMING_POST_DEBOUNCE_MS: 400, INCOMING_POST_RETRY_MS: 1500,
    TopicService: class { loadMorePosts = fetch; } });
  f.load('services/topic/PostStreamPager');
  f.load('services/topic/PostDataSource');
  const dataSource = f.run('new PostDataSource()');
  dataSource.reset([{ id: 90, postNumber: 40 }]);
  Object.assign(f.page, { detail: { id: 42, highestPostNumber: 40 }, postCount: 1, dataSource,
    draftPageActive: true, realtimePostsEnabled: true, topicRequestEpoch: 1,
    createdFetchTimer: -1, createdFetchGeneration: 0, pendingCreatedPostIds: [], incomingNewPostCount: 0,
    incomingFirstNewPostNumber: 0 });
  return { page: f.page, dataSource, ...timers };
}

test('realtime topic retries a failed batch, fills partial results in order and updates the jump limit', async () => {
  const calls = [];
  const { page, dataSource, tick } = realtimeTopic(async (topicId, ids) => {
    calls.push([topicId, ...ids]);
    if (calls.length === 1) return messageFailure();
    if (calls.length === 2) return messageOk([{ id: 92, postNumber: 42 }]);
    return messageOk([{ id: 91, postNumber: 41 }]);
  });
  page.onRealtimeCreatedPost(91); page.onRealtimeCreatedPost(92); page.onRealtimeCreatedPost(91);
  await tick();
  assert.deepEqual(Array.from(dataSource.getAll(), post => post.id), [90]);
  await tick(); await tick();
  assert.deepEqual(calls, [[42, 91, 92], [42, 91, 92], [42, 91]]);
  assert.deepEqual(Array.from(dataSource.getAll(), post => post.id), [90, 91, 92]);
  assert.equal(page.getHighestPostNumber(), 42);
  assert.equal(page.detail.highestPostNumber, 42);
  assert.equal(page.incomingNewPostCount, 2);
  assert.equal(page.incomingFirstNewPostNumber, 41);
});

test('realtime topic exposes a refresh after bounded attempts or a window change', async () => {
  for (const moveWindow of [false, true]) {
    let requests = 0;
    const response = deferredMessages();
    const { page, dataSource, tick, tasks } = realtimeTopic(async () => {
      requests++;
      return moveWindow ? response.promise : messageOk([]);
    });
    page.onRealtimeCreatedPost(91);
    const first = tick();
    if (moveWindow) {
      page.topicRequestEpoch++;
      page.hasMorePosts = true;
      response.resolve(messageOk([{ id: 91, postNumber: 41 }]));
    }
    await first;
    while (tasks.size > 0 && requests < 4) await tick();
    assert.equal(requests, moveWindow ? 1 : 2);
    assert.equal(tasks.size, 0);
    assert.equal(dataSource.totalCount(), 1);
    page.clearIncomingBanner();
    assert.equal(page.createdPostRefreshNeeded, true);
  }
});

function realtimeChat(atEnd) {
  const timers = fakeTimers();
  const source = readEts('views/pages/ChatPage');
  const names = [...chatHelpers, 'handleMessageBusEvent', 'putConfirmed', 'loadInitial', 'cloneMessage', 'markReadTo',
    'latestConfirmedIndex', 'rowKey', 'rowBinding', 'shouldShowTime', 'setRowMounted', 'setRowVisible'];
  for (const name of ['scrollToBottomIfAtEnd', 'scheduleBottomScroll', 'cancelBottomScroll', 'markLatestAtEnd']) {
    if (source.includes(`private ${name}(`)) names.push(name);
  }
  const chat = component('ChatPage', names, { ...timers.globals, Edge: { Bottom: 'bottom' }, parseChatMessage: raw => raw });
  const reads = [], scrolls = [];
  const viewport = { atEnd };
  const { page } = chat;
  Object.assign(page, chatAccount(chat, { id: 2, username: 'guest' }), {
    isRouteActive: () => true, pageActive: true, pageEpoch: 1, channelId: 8, mountedChannel: 8, messages: [{ id: 30 }],
    rowRevisions: new Map(), rowSources: new Map(), restoreSequence: 0, bottomScrollTimer: -1, lastReadMessageId: 30,
    peerMessageIds: new Set(), pendingReadId: 0,
    service: { async markRead(_, id) { reads.push(id); return true; } },
    scroller: { isAtEnd: () => viewport.atEnd, scrollEdge: edge => scrolls.push(edge) } });
  return { ...timers, page, reads, scrolls, viewport,
    expose(id) {
      const index = page.messages.findIndex(m => m.id === id);
      const row = page.rowBinding(page.messages[index], index);
      page.setRowMounted(row, true);
      page.setRowVisible(row, true);
    },
    receive: id => page.handleMessageBusEvent({ type: 'message', channel: '/chat/8',
      data: { type: 'sent', chat_message: { id, message: `message ${id}` } } }) };
}

test('chat appends new messages without scrolling or marking read until the reader reaches the bottom', async () => {
  const { page, reads, scrolls, viewport, tasks, receive, expose } = realtimeChat(false);
  receive(31); receive(32); receive(31);
  assert.deepEqual(Array.from(page.messages, m => m.id), [30, 31, 32]);
  assert.deepEqual(reads, []);
  assert.deepEqual(scrolls, []);
  assert.equal(tasks.size, 0);
  expose(32);
  viewport.atEnd = true;
  page.markLatestAtEnd();
  await flushMessages();
  page.markLatestAtEnd();
  assert.deepEqual(reads, [32]);
});

test('chat follows from the bottom, but beginning to scroll cancels a queued follow', async () => {
  const { page, reads, scrolls, viewport, tasks, tick, receive, expose } = realtimeChat(true);
  receive(31);
  assert.deepEqual(reads, []);
  viewport.atEnd = false; // append enlarged the list before the deferred scroll
  await tick();
  assert.deepEqual(scrolls, ['bottom']);
  expose(31);
  viewport.atEnd = true;
  page.markLatestAtEnd();
  await flushMessages();
  receive(32);
  page.cancelBottomScroll();
  viewport.atEnd = false;
  assert.equal(tasks.size, 0);
  assert.deepEqual(reads, [31]);
});

test('chat leaving during initial load cannot publish reads or schedule a scroll', async () => {
  const { page, reads, scrolls, tasks } = realtimeChat(true);
  const response = deferredMessages();
  page.service.fetchMessages = () => response.promise;
  const initial = page.loadInitial();
  page.pageActive = false;
  page.pageEpoch++;
  response.resolve(messageOk({ messages: [{ id: 33 }], hasMorePast: false }));
  await initial;
  assert.deepEqual(Array.from(page.messages, m => m.id), [30]);
  assert.deepEqual(reads, []);
  assert.deepEqual(scrolls, []);
  assert.equal(tasks.size, 0);
});

test('a body link opens the requested reply, with and without a topic slug', () => {
  const f = component('RootTabPage', ['handleOpenLink', 'openTopicDetailById'], {
    AppConstants: { BASE_URL: 'https://linux.do' }, url: { URL: { parseURL: address => new URL(address) } }, NavPathInfo: class { constructor(name, param) { this.param = param; } }
  });
  for (const path of ['services/credit/RedEnvelopeLink', 'services/content/WebAddress', 'services/content/LinkRouter', 'navigation/AppRoutes']) f.load(path);
  const opened = [];
  f.page.navPathStack = { pushPath: route => opened.push(route.param) };
  for (const path of ['/t/42/7', '/t/title/42/7?x=1', '/t/42']) f.page.handleOpenLink('https://linux.do' + path);
  assert.deepEqual(opened.map(route => [route.topicId, route.targetPostNumber, !!route.highlightTarget]),
    [[42, 7, true], [42, 7, true], [42, undefined, false]]);
});

test('download completion reports when the system cannot open the file', () => {
  const { page } = component('RootTabPage', ['handleDownloadResult'], {
    DownloadService: { openWithSystem: (_, path, fail) => fail?.() }
  });
  const notices = [];
  page.getUIContext = () => ({ getHostContext: () => ({}) });
  page.showToast = text => notices.push(text);
  page.handleDownloadResult({ success: true, message: '下载完成', filePath: 'example.pdf' });
  assert.match(notices.at(-1), /无法打开|未能打开/);
});

function topicBookmark(visible, bookmarked, getTopicDetail, remaining = true) {
  const calls = [], notices = [];
  const { page } = component('TopicDetailPage', ['toggleTopicBookmark'], {
    LoginGate: { ensureLoggedIn: () => true }, SessionEventBus: { getCurrentVersion: () => 2 },
    TopicService: class {
      getTopicDetail = getTopicDetail;
      async addBookmark(id, topic) { calls.push(['add', id, topic]); return messageOk(900); }
      async removeBookmark(id, topic) { calls.push(['remove', id, topic]); return messageOk(remaining); }
    }
  });
  Object.assign(page, { draftPageActive: true, topicRequestEpoch: 1, topicBookmarked: bookmarked,
    detail: { id: 42, slug: 'long', bookmarked }, dataSource: { firstPost: () => visible },
    showComposerToast: text => notices.push(text) });
  return { page, calls, notices };
}

test('long topic: header bookmarks post 1 without replacing the window or writing twice', async () => {
  const reply = { id: 519, postNumber: 500 };
  const pending = deferredMessages();
  const { page, calls } = topicBookmark(reply, false, () => pending.promise);
  const save = page.toggleTopicBookmark();
  await page.toggleTopicBookmark();
  pending.resolve(messageOk({ id: 42, posts: [{ id: 20, postNumber: 1 }] }));
  await save;
  assert.deepEqual(calls, [['add', 20, 42]]);
  assert.equal(page.dataSource.firstPost(), reply);
  assert.equal(reply.bookmarkId, undefined);
  assert.equal(page.topicBookmarked, true);
});

test('long topic: a bookmark on a reply is never removed by the header', async () => {
  const reply = { id: 519, postNumber: 500, bookmarked: true, bookmarkId: 700 };
  const { page, calls, notices } = topicBookmark(reply, true, async () =>
    messageOk({ id: 42, bookmarked: true, posts: [{ id: 20, postNumber: 1, bookmarked: false }] }));
  await page.toggleTopicBookmark();
  assert.deepEqual(calls, []);
  assert.equal(reply.bookmarkId, 700);
  assert.match(notices.at(-1), /楼层/);
});

test('header removes only the first bookmark and preserves the server topic status', async () => {
  for (const remaining of [true, false]) {
    const first = { id: 20, postNumber: 1, bookmarked: true, bookmarkId: 70 };
    const { page, calls } = topicBookmark(first, true, undefined, remaining);
    await page.toggleTopicBookmark();
    assert.deepEqual(calls, [['remove', 70, 42]]);
    assert.equal(first.bookmarked, false);
    assert.equal(page.topicBookmarked, remaining);
    assert.equal(page.detail.bookmarked, remaining);
  }
});

test('header rejects a missing or mismatched first post and a lookup that outlives its page', async () => {
  for (const result of [messageFailure(), messageOk({ id: 41, posts: [{ id: 20, postNumber: 1 }] }),
    messageOk({ id: 42, posts: [{ id: 21, postNumber: 2 }] }), null]) {
    const { page, calls, notices } = topicBookmark({ id: 519, postNumber: 500 }, false, async () => {
      if (result) return result;
      page.draftPageActive = false;
      return messageOk({ id: 42, posts: [{ id: 20, postNumber: 1 }] });
    });
    await page.toggleTopicBookmark();
    assert.deepEqual(calls, []);
    assert.equal(page.topicBookmarkLoading, false);
    assert.equal(notices.length, result ? 1 : 0);
  }
});

async function reminders() {
  const rows = [1, 2].map(id => ({ id, read: false, topicId: 42, postNumber: id, highPriority: id === 1 }));
  const f = messagePageFixture('NotificationPage', { props: { embedded: true }, read: async () => messageOk(rows) });
  const notices = [], opened = [];
  f.context.promptToast = (_, text) => notices.push(text);
  f.load('services/notification/NotificationEventBus');
  const bus = f.run('NotificationEventBus');
  bus.publish({ unread: 2, highPriority: 1 });
  f.page.onOpenTopic = (topic, slug, title, post) => opened.push([topic, post]);
  f.mount(); await flushMessages();
  return { page: f.page, opened, notices, bus, counts: () => [bus.current().unread, bus.current().highPriority] };
}

for (const all of [false, true]) {
  test(`reminders: failed ${all ? 'bulk' : 'single'} read keeps badges, allows retry and reports the failure`, async () => {
    const { page, notices, opened, counts } = await reminders();
    let writes = 0;
    page.api[all ? 'markAllRead' : 'markRead'] = async () => ++writes > 1;
    const click = () => all ? page.markAllRead() : page.handleItemClick(page.items[0]);
    click(); await flushMessages();
    if (!all) assert.deepEqual(opened, [[42, 1]]);
    assert.deepEqual([page.items[0].read, ...counts()], [false, 2, 1]);
    assert.match(notices.at(-1), /已读/);
    click(); click(); await flushMessages();
    assert.equal(writes, 2);
    assert.deepEqual(Array.from(page.items, row => row.read), [true, all]);
    assert.deepEqual(counts(), all ? [0, 0] : [1, 0]);
  });
  test(`reminders: late ${all ? 'bulk' : 'single'} success after leaving cannot change another account's badge`, async () => {
    const { page, bus, counts } = await reminders();
    const pending = deferredMessages();
    page.api[all ? 'markAllRead' : 'markRead'] = () => pending.promise;
    if (all) page.markAllRead(); else page.handleItemClick(page.items[0]);
    page.aboutToDisappear();
    bus.publish({ unread: 8, highPriority: 3 });
    pending.resolve(true); await flushMessages();
    assert.deepEqual(counts(), [8, 3]);
  });
  test(`reminders: a newer server count supersedes a pending ${all ? 'bulk' : 'single'} read`, async () => {
    const { page, bus, counts } = await reminders();
    const pending = deferredMessages();
    page.api[all ? 'markAllRead' : 'markRead'] = () => pending.promise;
    if (all) page.markAllRead(); else page.handleItemClick(page.items[0]);
    bus.publish({ unread: 1, highPriority: 1 });
    pending.resolve(true); await flushMessages();
    assert.deepEqual(counts(), [1, 1]);
    assert.equal(page.items[0].read, true);
  });
}

test('reminders: two different pending rows both decrement the badge when confirmed out of order', async () => {
  const { page, counts } = await reminders();
  const pending = [deferredMessages(), deferredMessages()];
  page.api.markRead = id => pending[id - 1].promise;
  page.items.forEach(row => page.handleItemClick(row));
  pending[1].resolve(true); await flushMessages();
  assert.deepEqual(counts(), [1, 1]);
  pending[0].resolve(true); await flushMessages();
  assert.deepEqual(counts(), [0, 0]);
});

for (const same of [true, false]) {
  test(`reminders: concurrent system push for ${same ? 'the same' : 'another'} item and a list action`, async () => {
    const { page, counts, bus } = await reminders();
    const pending = deferredMessages(); page.api.markRead = () => pending.promise;
    const mark = page.markOneRead(page.items[0]);
    bus.decrementUnread(same, same ? 1 : 2);
    pending.resolve(true); await mark;
    assert.deepEqual(counts(), same ? [1, 0] : [0, 0]);
  });
}

test('reminders: a new action after a realtime update keeps its own snapshot while an older action waits', async () => {
  const { page, bus, counts } = await reminders();
  const first = deferredMessages(); page.api.markRead = id => id === 1 ? first.promise : Promise.resolve(true);
  const prior = page.markOneRead(page.items[0]);
  bus.publish({ unread: 9, highPriority: 2 });
  await page.markOneRead(page.items[1]);
  first.resolve(true); await prior;
  assert.deepEqual(counts(), [8, 2]);
});

test('reminders: a completed bulk read supersedes an independent local decrement', async () => {
  const { page, bus, counts } = await reminders();
  const held = deferredMessages(); page.api.markAllRead = () => held.promise;
  const all = page.markAllRead(); bus.decrementUnread(false, 2);
  held.resolve(true); await all;
  assert.deepEqual(counts(), [0, 0]);
});

test('reminders: nested logout during a badge change cannot replay the old count to subsequent listeners', async () => {
  const { bus, counts } = await reminders(); const received = [];
  bus.subscribe(snapshot => { if (snapshot.unread > 0) bus.publish({ unread: 0, highPriority: 0 }); });
  bus.subscribe(snapshot => received.push(snapshot.unread));
  bus.decrementUnread(false, 2);
  assert.deepEqual(received, [0]); assert.deepEqual(counts(), [0, 0]);
});

test('reminders: queued taps cannot open or mark a row after its panel loses the account', async () => {
  const { page, opened, counts, notices } = await reminders();
  let writes = 0;
  page.api.audienceCurrent = () => false;
  page.api.markRead = page.api.markAllRead = async () => { writes++; return true; };
  page.handleItemClick(page.items[0]); await flushMessages(); await page.markAllRead();
  assert.equal(writes, 0); assert.deepEqual(opened, []); assert.deepEqual(notices, []);
  assert.deepEqual(counts(), [2, 1]);
});
