import assert from 'node:assert/strict';
import test from 'node:test';
import { messagePageFixture, flushMessages, deferredMessages, messageOk as ok, messageFailure as failure,
  messageThread as thread, followedUser as followed } from './helpers/message-page-vm.mjs';

for (const [kind, expected] of [['private', ['private', 'alice', 1]], ['chat', ['chat']]]) {
  test(`${kind} panel reads only its own source`, async () => {
    const f = messagePageFixture('MessageInboxPage', { props: { inboxKind: kind, embedded: true } });
    f.mount(); await flushMessages(); assert.deepEqual(f.calls, [expected]);
    assert.equal(f.writes(), 0);
  });
}

test('private pagination advances the server page independently of filtered/deduplicated row count and retries failed page', async () => {
  let attempt = 0;
  const f = messagePageFixture('MessageInboxPage', { props: { embedded: true }, read: async (_kind, _name, page) => {
    if (page === 1) return ok({ threads: [thread(1), thread(2)], hasMore: true });
    if (page === 2) return ok({ threads: [thread(2), thread(3)], hasMore: true });
    return ++attempt === 1 ? failure() : ok({ threads: [], hasMore: false });
  } });
  f.mount(); await flushMessages(); await f.page.loadMore();
  assert.deepEqual(f.calls.map(x => x.at(-1)), [1, 2]);
  assert.deepEqual(Array.from(f.page.threads, x => x.topicId), [1, 2, 3]);
  await f.page.loadMore(); f.render();
  assert.deepEqual(Array.from(f.page.threads, x => x.topicId), [1, 2, 3]);
  const retry = f.find('Button', '重试加载'); assert.ok(retry, 'page failure has a visible retry');
  retry.props.onClick(); await flushMessages();
  assert.deepEqual(f.calls.map(x => x.at(-1)), [1, 2, 3, 3]); assert.equal(f.page.hasMore, false);
});

test('chat does not paginate even if a service accidentally advertises hasMore', async () => {
  const f = messagePageFixture('MessageInboxPage', { props: { inboxKind: 'chat' }, read: async () => ok({ threads: [thread(1)], hasMore: true }) });
  f.mount(); await flushMessages(); await f.page.loadMore(); assert.deepEqual(f.calls, [['chat']]);
});

test('佬友 pages advance by server page, deduplicate usernames and retry without losing the list', async () => {
  let attempt = 0;
  const f = messagePageFixture('FollowersListPage', { props: { embedded: true, kind: 'following' },
    read: async (_kind, _name, relation, page) => {
      assert.equal(relation, 'following');
      if (page === 0) return ok({ items: [followed('bob')], hasMore: true });
      if (page === 1) return ok({ items: [followed('bob'), followed('carol')], hasMore: true });
      return ++attempt === 1 ? failure() : ok({ items: [], hasMore: false });
    } });
  f.mount(); await flushMessages(); await f.page.loadMore();
  assert.deepEqual(f.calls.map(x => x.at(-1)), [0, 1]);
  assert.deepEqual(Array.from(f.page.items, x => x.user.username), ['bob', 'carol']);
  await f.page.loadMore(); f.render(); const retry = f.find('Button', '重试加载'); assert.ok(retry);
  retry.props.onClick(); await flushMessages();
  assert.deepEqual(f.calls.map(x => x.at(-1)), [0, 1, 2, 2]); assert.equal(f.page.hasMore, false); assert.equal(f.writes(), 0);
});

for (const [name, data, field] of [['MessageInboxPage', { threads: [thread(1)], hasMore: true }, 'threads'],
  ['FollowersListPage', { items: [followed('bob')], hasMore: true }, 'items'],
  ['NotificationPage', [{ id: 1, read: false, title: '提醒' }], 'items']]) {
  test(`${name} embedded content has no duplicate title, negative top offset or bottom-tab overlap`, async () => {
    const f = messagePageFixture(name, { props: { embedded: true }, read: async () => ok(data) });
    f.mount(); await flushMessages(); f.render();
    assert.equal(f.nodes.some(n => n.name === 'HdsNavigation'), false, 'only the center owns navigation chrome');
    const list = f.nodes.find(n => n.name === 'List' && n.props.onReachEnd);
    assert.ok(list); assert.equal(list.props.height, '100%'); assert.equal(list.props.position.y, 0);
    assert.ok(!list.props.contentEndOffset, 'the center reserves the bottom bar exactly once');
  });

  test(`${name} drops a late account response after its keyed panel disappears`, async () => {
    const request = deferredMessages();
    const f = messagePageFixture(name, { read: () => request.promise });
    f.mount(); assert.equal(typeof f.page.aboutToDisappear, 'function', 'panel lifecycle invalidates pending reads');
    f.page.aboutToDisappear(); request.resolve(ok(data)); await flushMessages();
    assert.equal(f.page[field].length, 0); assert.equal(f.loginListeners.size, 0);
  });

  test(`${name} clears existing private data on notLoggedIn instead of treating it as empty or retaining it`, async () => {
    let count = 0;
    const f = messagePageFixture(name, { read: async () => ++count === 1 ? ok(data) : failure(403, { notLoggedIn: true }) });
    f.mount(); await flushMessages(); await f.page.loadInitial(); f.render();
    assert.equal(f.page[field].length, 0); const login = f.find('Button', '立即登录'); assert.ok(login, 'auth failure offers login');
    login.props.onClick(); assert.equal(f.loginRequests(), 1);
  });

  test(`${name} refreshes in place on a host request without replacing its scroller or reminder filter`, async () => {
    const f = messagePageFixture(name, { props: { embedded: true }, read: async () => ok(data) });
    f.mount(); await flushMessages();
    if (name === 'NotificationPage') { f.page.switchFilter('mentions'); await flushMessages(); }
    const scroller = f.page.scroller, before = f.calls.length;
    f.prop('refreshVersion', 1); await flushMessages();
    assert.equal(f.calls.length, before + 1); assert.strictEqual(f.page.scroller, scroller);
    if (name === 'NotificationPage') {
      assert.equal(f.page.filterKey, 'mentions');
      assert.deepEqual(Array.from(f.calls.at(-1).at(-1)), ['mentioned', 'group_mention']);
    }
  });
}

test('embedded reminders retain filters and the explicit mark-all-read action, but never mark merely by opening', async () => {
  const f = messagePageFixture('NotificationPage', { props: { embedded: true }, read: async () => ok([{ id: 1, read: false }]) });
  f.mount(); await flushMessages(); f.render(); assert.equal(f.writes(), 0);
  assert.deepEqual(f.nodes.filter(n => n.name === 'ChoiceChip').map(n => n.args[0].label), ['全部', '回复', '提及', '私信', '点赞']);
  const allRead = f.find('Button', '全部已读'); assert.ok(allRead, 'embedded mode keeps mark-all-read accessible');
  allRead.props.onClick(); await flushMessages(); assert.equal(f.writes(), 1); assert.equal(f.page.items[0].read, true);
});

test('embedded 佬友 is a read-only following directory; user click still opens the native profile', async () => {
  const f = messagePageFixture('FollowersListPage', { props: { embedded: true, kind: 'following' },
    read: async () => ok({ items: [followed('bob')], hasMore: false }) });
  const opened = []; f.page.onOpenUser = user => opened.push(user.username);
  f.mount(); await flushMessages(); f.render();
  assert.equal(f.nodes.some(n => n.name === 'FaIconView'), false, 'manage following on the native profile, not an uncertain list flag');
  f.nodes.find(n => n.name === 'Row' && n.props.onClick).props.onClick();
  assert.deepEqual(opened, ['bob']); assert.equal(f.writes(), 0);
});

test('a standalone directory never sends follow writes based on an unknown relationship', async () => {
  const item = { user: { id: 2, username: 'bob' } };
  const f = messagePageFixture('FollowersListPage', { props: { username: 'someone-else', kind: 'following' },
    read: async () => ok({ items: [item], hasMore: false }) });
  f.mount(); await flushMessages(); f.render();
  assert.equal(f.nodes.some(n => n.name === 'FaIconView'), false, 'unknown relationships are managed from the native profile');
  f.page.toggleFollow(item, 0); await flushMessages(); assert.equal(f.writes(), 0);
});
