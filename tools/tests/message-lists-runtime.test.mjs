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
  f.mount(); await flushMessages(); f.render();
  const initialKeys = f.keys.slice();
  await f.page.loadMore(); f.render();
  assert.deepEqual(f.keys.slice(0, initialKeys.length), initialKeys, 'append preserves existing rows');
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
  f.mount(); await flushMessages(); f.render();
  const initialKeys = f.keys.slice();
  await f.page.loadMore(); f.render();
  assert.deepEqual(f.keys.slice(0, initialKeys.length), initialKeys, 'append preserves existing rows');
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

// Render the actual panels with ForEach capture semantics, not a fresh tree of
// new values for every call. Only a changed key can replace a captured item.
async function mountRows(name, props, ...responses) {
  const opened = [];
  const f = messagePageFixture(name, { retainRows: true, read: async () => responses.shift(), props: {
    embedded: true, ...props,
    onOpenTopic: (...args) => opened.push(['topic', ...args]),
    onOpenChat: (...args) => opened.push(['chat', ...args]),
    onOpenUser: user => opened.push(['user', user])
  } });
  f.mount(); await flushMessages(); f.render();
  return { ...f, opened };
}

async function refreshRows(f, version = 1) {
  const before = f.keys.slice(), reads = f.calls.length;
  f.prop('refreshVersion', version); f.render();
  assert.deepEqual(f.keys, before, 'starting a request must not discard visible rows');
  await flushMessages(); f.render();
  assert.equal(f.calls.length, reads + 1);
}

const clickableRows = f => f.nodes.filter(n => n.name === 'Row' && n.props.onClick);
function touchThread(f, index, end) {
  const target = clickableRows(f)[index].props, keys = f.keys.slice(), opened = f.opened.slice();
  for (const type of ['Down', end]) {
    target.onTouch({ type }); f.render();
    assert.deepEqual(f.keys, keys, `${type} must not replace the hit target before onClick`);
    assert.equal(clickableRows(f)[index].props.opacity, type === 'Down' ? 0.7 : 1);
    assert.deepEqual(f.opened, opened, 'touch feedback is not navigation');
  }
  if (end === 'Up') target.onClick();
}

for (const [kind, route] of [['private', 'topic'], ['chat', 'chat']]) {
  const chat = kind === 'chat';
  const row = (id, rev) => ({ ...thread(id), title: `Title ${rev}`, excerpt: 'private excerpt',
    chatUrl: chat ? `/chat/c/room/${id}` : undefined, postsCount: chat ? 0 : 6 + rev, unseen: rev === 1,
    lastPostedAt: `2020-01-0${rev}T00:00:00Z`,
    participants: [{ id: 42, username: 'friend', displayName: `Sample${rev}`, avatarTemplate: `/avatar/${rev}` }] });
  const inbox = rev => ok({ threads: [row(41, rev), row(50 + rev, rev)], hasMore: false });

  test(`${kind} first taps on both rows survive Down/Up; Cancel restores opacity without routing`, async () => {
    const f = await mountRows('MessageInboxPage', { inboxKind: kind }, inbox(1));
    assert.equal(new Set(f.keys).size, 2);
    touchThread(f, 0, 'Up'); touchThread(f, 1, 'Up'); touchThread(f, 0, 'Cancel');
    assert.deepEqual(f.opened, [[route, 41, 'Title 1'], [route, 51, 'Title 1']]);
    assert.equal(f.writes(), 0);
  });

  test(`${kind} replacement does not inherit the discarded target's pressed state`, async () => {
    const f = await mountRows('MessageInboxPage', { inboxKind: kind }, inbox(1), inbox(2));
    clickableRows(f)[0].props.onTouch({ type: 'Down' }); f.render();
    await refreshRows(f);
    assert.equal(clickableRows(f)[0].props.opacity, 1);
    assert.deepEqual(f.opened, []);
  });

  test(`${kind} refresh replaces same-ID title, participants, avatar, count, time, unseen and tap payload`, async () => {
    const f = await mountRows('MessageInboxPage', { inboxKind: kind }, inbox(1), inbox(2));
    const key = f.keys[0];
    assert.ok(f.find('Circle')); assert.ok(f.find('Text', 'Title 1'));
    await refreshRows(f);
    assert.deepEqual(f.labels().slice(0, 2), ['Title 2', chat ? 'Sample2 · 2020年1月2日' : 'Sample2 · 8 条消息 · 2020年1月2日']);
    assert.equal(f.find('UserAvatar').args[0].user.avatarTemplate, '/avatar/2');
    assert.equal(f.find('Circle'), undefined);
    assert.equal(f.find('Text', 'Title 2').props.fontWeight, 'Normal');
    assert.notEqual(f.keys[0], key);
    assert.doesNotMatch(f.keys.join(), /Title|Sample|friend|excerpt|avatar|room/);
    touchThread(f, 0, 'Up');
    assert.deepEqual(f.opened, [[route, 41, 'Title 2']]); assert.equal(f.writes(), 0);
  });
}

const note = { id: 7, type: 2, read: true, createdAt: '2020-01-01T00:00:00Z', actorName: 'Sample1',
  actorUsername: 'friend', avatarTemplate: '/avatar/1', actionText: '回复了你', title: 'Note 1',
  topicId: 81, postNumber: 1, slug: 'thread', iconId: 'reply', iconColor: '#111111' };
function clickNote(f) {
  const { item, onItemClick } = f.find('NotificationListItem').args[0];
  onItemClick(item);
}

test('reminder refresh replaces the child input and route, not the filter chips', async () => {
  const next = { ...note, type: 1, createdAt: '2020-01-02T00:00:00Z', actorName: 'Sample2', actorUsername: 'newfriend',
    avatarTemplate: '/avatar/2', actionText: '提及了你', title: 'Note 2', iconId: 'at', iconColor: '#222222', postNumber: 2 };
  const f = await mountRows('NotificationPage', {}, ok([note]), ok([next]));
  const before = f.keys.slice();
  await refreshRows(f);
  assert.deepEqual(f.find('NotificationListItem').args[0].item, next);
  assert.deepEqual(f.keys.slice(0, -1), before.slice(0, -1));
  assert.notEqual(f.keys.at(-1), before.at(-1));
  assert.doesNotMatch(f.keys.at(-1), /Sample|friend|Note|avatar|thread/);
  clickNote(f);
  assert.deepEqual(f.opened, [['topic', 81, 'thread', 'Note 2', 2]]); assert.equal(f.writes(), 0);
});

test('a destination-only refresh changes the floor and then the native chat target with unchanged visible content', async () => {
  const next = { ...note, postNumber: 2 };
  const f = await mountRows('NotificationPage', {}, ok([note]), ok([next]), ok([{ ...next, url: '/chat/c/room/53' }]));
  await refreshRows(f); clickNote(f);
  await refreshRows(f, 2); clickNote(f);
  assert.deepEqual(f.opened, [['topic', 81, 'thread', 'Note 1', 2], ['chat', 53, 'Note 1']]);
  assert.equal(f.writes(), 0);
});

test('appending reminders retains prior rows and only confirmed reads replace unread children', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...note, id: i + 1, read: false }));
  const f = await mountRows('NotificationPage', {}, ok(rows), ok([{ ...note, id: 31 }]));
  const before = f.keys.slice();
  f.nodes.find(n => n.name === 'List' && n.props.onReachEnd).props.onReachEnd();
  await flushMessages(); f.render();
  assert.deepEqual(f.keys.slice(0, -1), before); assert.equal(f.calls.at(-1)[2], 30);
  assert.equal(f.writes(), 0);
  clickNote(f); f.render();
  assert.equal(f.find('NotificationListItem').args[0].item.read, false);
  await flushMessages(); f.render();
  assert.equal(f.find('NotificationListItem').args[0].item.read, true);
  assert.deepEqual(f.keys.slice(-30, -1), before.slice(-29));
  f.find('Button', '全部已读').props.onClick(); await flushMessages(); f.render();
  assert.ok(f.nodes.filter(n => n.name === 'NotificationListItem').every(n => n.args[0].item.read));
  assert.equal(f.writes(), 2);
});

const friend = (name, id = 42, isFollowed = true) => ({
  user: { id, username: 'friend', displayName: name, avatarTemplate: `/avatar/${name}` }, isFollowed
});
const directory = (...items) => ok({ items, hasMore: false });

test('embedded 佬友 replaces same-user labels, avatar and native profile payload without exposing a toggle', async () => {
  const next = friend('Sample2');
  const f = await mountRows('FollowersListPage', { kind: 'following' }, directory(friend('Sample1')), directory(next));
  await refreshRows(f);
  assert.deepEqual(f.labels(), ['Sample2', '@friend']);
  assert.deepEqual(f.find('UserAvatar').args[0].user, next.user);
  assert.doesNotMatch(f.keys[0], /Sample|friend|avatar/);
  assert.equal(f.find('Button'), undefined);
  clickableRows(f)[0].props.onClick();
  assert.deepEqual(f.opened, [['user', next.user]]); assert.equal(f.writes(), 0);
});

test('standalone follow changes replace only the confirmed row and use the refreshed relationship', async () => {
  const other = followed('bob');
  const f = await mountRows('FollowersListPage', { embedded: false },
    directory(friend('Same'), other), directory(friend('Same', 42, false), other));
  await refreshRows(f);
  assert.equal(f.find('FaIconView').args[0].icon.id, 'user-plus');
  const keys = f.keys.slice(), toggle = f.find('Button').props.onClick;
  toggle(); toggle(); f.render();
  assert.deepEqual(f.keys, keys); assert.ok(f.find('LoadingProgress'));
  await flushMessages(); f.render();
  assert.equal(f.writes(), 1); assert.equal(f.find('FaIconView').args[0].icon.id, 'user-check');
  assert.notEqual(f.keys[0], keys[0]); assert.equal(f.keys[1], keys[1]);
  f.find('Button').props.onClick(); await flushMessages(); f.render();
  assert.equal(f.find('FaIconView').args[0].icon.id, 'user-plus'); assert.equal(f.writes(), 2);
});

for (const id of [42, 43]) {
  test(`pending unfollow across refresh keeps current metadata and only affects the original user (new id ${id})`, async () => {
    const next = friend('Latest', id), pending = deferredMessages(), writes = [];
    const f = await mountRows('FollowersListPage', { embedded: false }, directory(friend('Old')), directory(next));
    f.page.relationService.unfollowUser = username => { writes.push(username); return pending.promise; };
    f.find('Button').props.onClick(); await refreshRows(f);
    assert.equal(!!f.find('LoadingProgress'), id === 42, 'pending state belongs to the original identity');
    pending.resolve(ok(true)); await flushMessages(); f.render();
    assert.deepEqual(writes, ['friend']);
    assert.deepEqual(f.page.items[0].user, next.user);
    assert.equal(f.find('FaIconView').args[0].icon.id, id === 42 ? 'user-plus' : 'user-check');
    clickableRows(f)[0].props.onClick();
    assert.deepEqual(f.opened, [['user', next.user]]);
  });
}

test('a pending follow follows its user across reordering, not the old slot', async () => {
  const pending = deferredMessages(), other = { ...followed('bob'), isFollowed: false }, next = friend('Latest', 42, false);
  const f = await mountRows('FollowersListPage', { embedded: false },
    directory(friend('Old', 42, false), other), directory(other, next));
  f.page.relationService.followUser = () => pending.promise;
  f.find('Button').props.onClick(); await refreshRows(f);
  pending.resolve(ok(true)); await flushMessages(); f.render();
  assert.deepEqual(Array.from(f.page.items, item => item.user), [other.user, next.user]);
  assert.deepEqual(f.nodes.filter(n => n.name === 'FaIconView').map(n => n.args[0].icon.id), ['user-plus', 'user-check']);
  clickableRows(f)[1].props.onClick(); assert.deepEqual(f.opened, [['user', next.user]]);
});

for (const loss of ['disappear', 'notLoggedIn']) {
  test(`an old standalone unfollow cannot lock or mutate a new list after ${loss}`, async () => {
    const pending = deferredMessages(), response = directory(friend('Same'));
    const f = await mountRows('FollowersListPage', { embedded: false }, response,
      ...(loss === 'notLoggedIn' ? [failure(403, { notLoggedIn: true })] : []), directory(friend('Same')));
    f.page.relationService.unfollowUser = () => pending.promise;
    f.find('Button').props.onClick();
    if (loss === 'disappear') {
      f.page.aboutToDisappear(); f.mount(); await flushMessages(); f.render();
    } else {
      await refreshRows(f); await refreshRows(f, 2);
    }
    assert.ok(!f.find('LoadingProgress'), 'old operation must not lock a new list');
    pending.resolve(ok(true)); await flushMessages(); f.render();
    assert.equal(f.page.items[0].isFollowed, true);
  });
}

// Hold only the standalone service replies. Drive the production button and
// observe its spinner, write count and profile callback through each transition.
function holdRelationWrites(f) {
  const writes = [];
  for (const action of ['followUser', 'unfollowUser']) {
    f.page.relationService[action] = username => {
      const reply = Promise.withResolvers();
      writes.push({ action, username, ...reply });
      return reply.promise;
    };
  }
  return writes;
}

const tapFollow = (f, index = 0) => {
  f.nodes.filter(n => n.name === 'Button')[index].props.onClick();
  f.render();
};

test('standalone teardown and a reply while absent leave reactive state untouched', async () => {
  const f = await mountRows('FollowersListPage', { embedded: false }, directory(friend('First')));
  const writes = holdRelationWrites(f);
  tapFollow(f); assert.ok(f.find('LoadingProgress'));
  // The VM strips decorators. Observe actual assignments to the declared state
  // fields, including same-value writes; also catch clearing the map in place.
  const assignments = [], pending = f.page.followPendingByUser;
  const fields = Array.from(f.source.matchAll(/@State\s+private\s+(\w+)\s*:/g), m => m[1]);
  assert.ok(fields.includes('followPendingByUser'), 'the pending indicator must be observable');
  for (const field of fields) {
    let value = f.page[field];
    Object.defineProperty(f.page, field, {
      get: () => value, set: next => { assignments.push(field); value = next; }
    });
  }
  f.page.aboutToDisappear();
  writes[0].resolve(ok(true)); await flushMessages();
  assert.deepEqual(assignments, []);
  assert.equal(pending.size, 1); assert.equal(f.page.items[0].isFollowed, true);
});

for (const loss of ['disappear', 'notLoggedIn']) {
  test(`late confirmation after ${loss} cannot release a fresh pending action for the same user`, async () => {
    const f = await mountRows('FollowersListPage', { embedded: false }, directory(friend('Old')),
      ...(loss === 'notLoggedIn' ? [failure(403, { notLoggedIn: true })] : []), directory(friend('Latest')));
    const old = holdRelationWrites(f), oldLocks = f.page.followPendingByUser;
    tapFollow(f);
    if (loss === 'disappear') {
      f.page.aboutToDisappear(); f.mount(); await flushMessages(); f.render();
    } else {
      await refreshRows(f); assert.ok(f.find('Button', '立即登录')); await refreshRows(f, 2);
    }
    assert.notStrictEqual(f.page.followPendingByUser, oldLocks);
    const current = holdRelationWrites(f);
    tapFollow(f); assert.equal(current.length, 1);
    old[0].resolve(ok(true)); await flushMessages(); f.render();
    assert.ok(f.find('LoadingProgress')); assert.equal(f.page.items[0].isFollowed, true);
    tapFollow(f); assert.equal(current.length, 1, 'the second request is still pending');
    current[0].resolve(ok(true)); await flushMessages(); f.render();
    assert.ok(f.find('Text', '关注')); assert.ok(!f.find('LoadingProgress'));
    clickableRows(f)[0].props.onClick(); assert.deepEqual(f.opened, [['user', friend('Latest').user]]);
  });
}

for (const [a, b] of [[42, 43], [0, 42]]) {
  test(`same handle ${a} → ${b} → ${a} retains both pending follows and refuses a third write`, async () => {
    const f = await mountRows('FollowersListPage', { embedded: false }, directory(friend('A1', a, false)),
      directory(friend('B', b, false)), directory(friend('A2', a, false)), directory(friend('B2', b, false)));
    const writes = holdRelationWrites(f);
    tapFollow(f); tapFollow(f); assert.equal(writes.length, 1);
    await refreshRows(f); assert.ok(f.find('Text', '关注'));
    tapFollow(f); assert.equal(writes.length, 2); assert.ok(f.find('LoadingProgress'));
    await refreshRows(f, 2);
    const spinner = !!f.find('LoadingProgress');
    tapFollow(f);
    assert.deepEqual({ spinner, writes: writes.length }, { spinner: true, writes: 2 });
    assert.doesNotMatch(f.keys[0], /friend|A2/);
    writes[0].resolve(ok(true)); await flushMessages(); f.render();
    assert.ok(f.find('Text', '已关注'));
    clickableRows(f)[0].props.onClick(); assert.deepEqual(f.opened, [['user', friend('A2', a).user]]);
    await refreshRows(f, 3); assert.ok(f.find('LoadingProgress'), 'settling A must not release B');
    writes[1].resolve(failure()); await flushMessages(); f.render();
    assert.ok(f.find('Text', '关注')); assert.equal(writes.length, 2);
  });
}

test('two handles without IDs can both be pending and settle independently', async () => {
  const other = { user: { id: 0, username: 'other' }, isFollowed: false };
  const f = await mountRows('FollowersListPage', { embedded: false }, directory(friend('First', 0, false), other));
  const writes = holdRelationWrites(f);
  tapFollow(f); tapFollow(f, 1);
  assert.deepEqual(writes.map(w => w.username), ['friend', 'other']);
  writes[1].resolve(ok(true)); await flushMessages(); f.render();
  assert.ok(f.find('LoadingProgress')); assert.deepEqual(Array.from(f.page.items, x => x.isFollowed), [false, true]);
  writes[0].resolve(failure()); await flushMessages(); f.render();
  assert.ok(!f.find('LoadingProgress')); assert.deepEqual(Array.from(f.page.items, x => x.isFollowed), [false, true]);
});

for (const [action, wasFollowed] of [['followUser', false], ['unfollowUser', true]]) {
  for (const mode of ['rejected', 'unsuccessful']) {
    test(`${mode} ${action} releases the spinner without replay and permits one explicit retry`, async () => {
      const f = await mountRows('FollowersListPage', { embedded: false }, directory(friend('Current', 42, wasFollowed)));
      const writes = holdRelationWrites(f), keys = f.keys.slice();
      tapFollow(f); assert.ok(f.find('LoadingProgress'));
      if (mode === 'rejected') writes[0].reject(new Error('offline'));
      else writes[0].resolve(failure());
      await flushMessages(); f.render();
      assert.ok(!f.find('LoadingProgress')); assert.deepEqual(f.keys, keys);
      assert.ok(f.find('Text', wasFollowed ? '已关注' : '关注'));
      assert.deepEqual(f.page.items[0], friend('Current', 42, wasFollowed));
      clickableRows(f)[0].props.onClick(); assert.deepEqual(f.opened, [['user', friend('Current').user]]);
      assert.deepEqual(writes.map(w => w.action), [action]); assert.equal(f.calls.length, 1);
      tapFollow(f); tapFollow(f); assert.ok(f.find('LoadingProgress'));
      assert.deepEqual(writes.map(w => w.action), [action, action]);
      writes[1].resolve(ok(true)); await flushMessages(); f.render();
      assert.ok(!f.find('LoadingProgress')); assert.ok(f.find('Text', wasFollowed ? '关注' : '已关注'));
      assert.equal(writes.length, 2);
    });
  }
}

for (const [name, props, response] of [
  ['MessageInboxPage', { inboxKind: 'private' }, ok({ threads: [thread(1)], hasMore: false })],
  ['MessageInboxPage', { inboxKind: 'chat' }, ok({ threads: [{ ...thread(1), chatUrl: '/chat/c/room/1' }], hasMore: false })],
  ['NotificationPage', {}, ok([note])], ['FollowersListPage', { kind: 'following' }, directory(friend('Sample1'))]
]) {
  test(`${props.inboxKind ?? name} failed refresh retains keys; account loss removes visible targets`, async () => {
    const f = await mountRows(name, props, response, failure(), failure(403, { notLoggedIn: true }));
    const keys = f.keys.slice();
    await refreshRows(f); assert.deepEqual(f.keys, keys);
    await refreshRows(f, 2);
    assert.ok(f.find('Button', '立即登录')); assert.equal(f.find('NotificationListItem'), undefined);
    assert.equal(clickableRows(f).length, 0); assert.equal(f.writes(), 0);
  });
}

test('reminders advance by server offset, not by valid or unique displayed rows; retries keep their offset', async () => {
  const rows = Array.from({ length: 29 }, (_, i) => ({ ...note, id: i + 1, read: false }));
  const pages = [ { ...ok(rows), sourceCount: 30 }, failure(), { ...ok([{ ...note, id: 29 },
    ...Array.from({ length: 29 }, (_, i) => ({ ...note, id: 30 + i }))]), sourceCount: 30 }, ok([{ ...note, id: 59 }]) ];
  const f = messagePageFixture('NotificationPage', { props: { embedded: true }, read: async () => pages.shift() });
  f.mount(); await flushMessages(); assert.equal(f.page.hasMore, true);
  await f.page.loadMore(); f.render(); f.find('Button', '重试加载').props.onClick(); await flushMessages();
  await f.page.loadMore(); f.render();
  assert.deepEqual(f.calls.map(c => c[2]), [0, 30, 30, 60]);
  assert.deepEqual(Array.from(f.page.items, r => r.id), Array.from({ length: 59 }, (_, i) => i + 1));
  assert.equal(f.page.items[28].read, false, 'appending does not replace the existing row');
  assert.equal(f.page.hasMore, false);
});

test('duplicate reminder IDs in the first page do not create duplicate ArkUI item keys', async () => {
  const f = await mountRows('NotificationPage', {}, ok([note, { ...note, title: 'older' }]));
  assert.equal(f.page.items.length, 1); assert.equal(f.page.items[0].title, note.title);
  assert.equal(new Set(f.keys).size, f.keys.length);
});

test('reminder filters do not flash an overscroll strip at either horizontal edge', async () => {
  const f = await mountRows('NotificationPage', {}, ok([note]));
  const chips = f.nodes.find(n => n.name === 'List' && n.props.listDirection === 'Horizontal');
  assert.equal(chips.props.scrollBar, 'Off'); assert.equal(chips.props.edgeEffect, 'None');
});

for (const [label, url] of [['external', 'https://example.org/chat/c/a/81'], ['in query', '/latest?to=/chat/c/a/81'],
  ['trailing letters', '/chat/c/a/81letters'], ['wrong port', 'https://linux.do:444/chat/c/a/81'],
  ['overflow', '/chat/c/a/9007199254740992'], ['userinfo', 'https://linux.do@example.org/chat/c/a/81']]) {
  test(`reminder ${label} cannot divert a valid native topic to a chat`, async () => {
    const f = await mountRows('NotificationPage', {}, ok([{ ...note, url }]));
    clickNote(f); assert.deepEqual(f.opened, [['topic', 81, 'thread', 'Note 1', 1]]);
  });
}
for (const type of [6, 7]) test(`explicit chat still wins over a private reminder of type ${type}`, async () => {
  const f = await mountRows('NotificationPage', { onOpenPrivateTopic: () => assert.fail('not a PM') },
    ok([{ ...note, type, url: '/chat/c/-/52/123?anchor=true#last' }]));
  clickNote(f); assert.deepEqual(f.opened, [['chat', 52, 'Note 1']]);
});

test('invalid numeric ids do not open another conversation or request a non-integer floor', async () => {
  const f = await mountRows('NotificationPage', {}, ok([{ ...note, chatChannelId: 1.25, postNumber: -1 }]));
  clickNote(f); assert.deepEqual(f.opened, [['topic', 81, 'thread', 'Note 1', undefined]]);
});

for (const [url, expected] of [['/badges/3/helper?from=note#card', ['/badges/3/helper?from=note#card']],
  ['https://linux.do/u/alice/badges', ['/u/alice/badges']], ['https://outside.invalid/badges/3', []],
  ['//outside.invalid/u/name', []], ['file:///badges/3', []], ['/chat/c/room/not-an-id', []]]) {
  test(`only an explicit trusted reminder link is forwarded to the in-app router: ${url}`, async () => {
    const links = [];
    const f = await mountRows('NotificationPage', { onOpenLink: a => links.push(a) },
      ok([{ ...note, topicId: undefined, postNumber: undefined, type: 12, url }]));
    clickNote(f); assert.deepEqual(links, expected); assert.deepEqual(f.opened, []);
  });
}
