import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';
import { messageOk as ok, messageFailure as failure } from './helpers/message-page-vm.mjs';

function fixture(responses, service = 'MessageService') {
  const f = uiFixture({ AppConstants: { BASE_URL: 'https://linux.do' } });
  for (const path of ['services/network/NetworkTypes', 'services/network/NetworkResults', 'services/content/HtmlText']) f.load(path);
  f.load(service === 'MessageService' ? 'services/message/MessageService' : 'services/user/UserProfileService');
  const calls = [], Service = f.run(service);
  const instance = new Service({ getJson: async path => {
    calls.push(path);
    return typeof responses === 'function' ? responses(path) : responses.shift() ?? failure();
  } });
  return { instance, calls };
}
const json = body => ok(JSON.stringify(body));
const pm = id => ({ id, title: `私信 ${id}`, last_read_post_number: 2, highest_post_number: 5 });

test('private inbox reads only PM, including page two, regardless of available Chat channels', async () => {
  const f = fixture([json({ topic_list: { topics: [pm(42)] } }), json({ user_message_topics: [pm(43)] })]);
  assert.equal(typeof f.instance.getPrivateInbox, 'function', 'explicit private inbox API exists');
  const first = await f.instance.getPrivateInbox('a/b', 1), second = await f.instance.getPrivateInbox('a/b', 2);
  assert.deepEqual(f.calls, ['/topics/private-messages/a%2Fb.json?page=0', '/topics/private-messages/a%2Fb.json?page=1']);
  assert.equal(first.data.threads[0].topicId, 42); assert.equal(second.data.threads[0].topicId, 43);
  assert.equal(first.data.threads[0].chatUrl, undefined); assert.equal(first.data.threads[0].unseen, true);
});

// Discourse TopicQuery uses offset = page * per_page (default 30), not
// (page - 1) * per_page. Model that server boundary so a small inbox must not
// disappear just because the UI starts its page numbering at one.
test('the first native PM page includes the newest messages from a zero-based server', async () => {
  const inbox = [pm(42), pm(41)];
  const f = fixture(path => {
    const serverPage = Number(new URL(path, 'https://linux.do').searchParams.get('page'));
    return json({ topic_list: { per_page: 30, topics: inbox.slice(serverPage * 30, (serverPage + 1) * 30) } });
  });
  const first = await f.instance.getPrivateInbox('alice', 1);
  assert.deepEqual(Array.from(first.data.threads, thread => thread.topicId), [42, 41]);
  assert.equal(first.data.hasMore, false);
});

test('chat inbox reads only direct/group channels and has no PM fallback or pagination', async () => {
  const f = fixture([json({ public_channels: [{ id: 999 }], direct_message_channels: [{ id: 42,
    title: 'bob &amp; alice', chatable: { users: [{ id: 2, username: 'bob' }] },
    last_message: { id: 9, excerpt: '<p>Hello</p>' }, current_user_membership: { last_read_message_id: 8 } }] })]);
  assert.equal(typeof f.instance.getChatInbox, 'function', 'explicit Chat inbox API exists');
  const result = await f.instance.getChatInbox();
  assert.deepEqual(f.calls, ['/chat/api/me/channels']); assert.equal(result.data.hasMore, false);
  assert.equal(result.data.threads.length, 1); assert.equal(result.data.threads[0].title, 'bob & alice');
  assert.match(result.data.threads[0].chatUrl, /^https:\/\/linux.do\/chat\/c\/.+\/42$/);
  assert.equal(result.data.threads[0].excerpt, 'Hello'); assert.equal(result.data.threads[0].unseen, true);
});

for (const kind of ['private', 'chat']) {
  for (const response of [failure(401, { notLoggedIn: true, loggedOutByServer: true }),
    failure(403, { challengeState: 'required', error: { requiresChallenge: true } }), failure(403), failure(503)]) {
    test(`${kind} inbox preserves ${response.statusCode}/${response.challengeState}/${!!response.notLoggedIn} without probing the other source`, async () => {
      const f = fixture([response]);
      const method = kind === 'private' ? 'getPrivateInbox' : 'getChatInbox';
      assert.equal(typeof f.instance[method], 'function', `explicit ${kind} API exists`);
      const result = await f.instance[method]('alice', 1);
      assert.equal(result.success, false); assert.equal(result.statusCode, response.statusCode);
      assert.equal(result.notLoggedIn, response.notLoggedIn); assert.equal(result.loggedOutByServer, response.loggedOutByServer);
      assert.equal(result.challengeState, response.challengeState); assert.strictEqual(result.error, response.error);
      assert.equal(f.calls.length, 1);
    });
  }
  test(`${kind} empty success stays empty and malformed JSON stays failure`, async () => {
    const f = fixture([json(kind === 'chat' ? { direct_message_channels: [] } : { topic_list: { topics: [] } }), ok('<html>login</html>')]);
    const method = kind === 'private' ? 'getPrivateInbox' : 'getChatInbox';
    assert.equal(typeof f.instance[method], 'function', `explicit ${kind} API exists`);
    const empty = await f.instance[method]('alice', 1), malformed = await f.instance[method]('alice', 1);
    assert.equal(empty.success, true); assert.equal(empty.data.threads.length, 0); assert.equal(empty.data.hasMore, false);
    assert.equal(malformed.success, false); assert.equal(f.calls.length, 2);
  });
}

test('PM final partial or empty page stops instead of comparing only this page to total', async () => {
  const f = fixture([json({ total: 31, topic_list: { per_page: 30, topics: [pm(31)] } }),
    json({ total: 100, topic_list: { topics: [] } })]);
  assert.equal(typeof f.instance.getPrivateInbox, 'function', 'explicit private inbox API exists');
  assert.equal((await f.instance.getPrivateInbox('alice', 2)).data.hasMore, false);
  assert.equal((await f.instance.getPrivateInbox('alice', 3)).data.hasMore, false);
});

test('PM pagination uses the server per_page and otherwise the Discourse default of 30', async () => {
  const f = fixture([
    json({ topic_list: { topics: Array.from({ length: 30 }, (_, i) => pm(i + 1)) } }),
    json({ topic_list: { per_page: 2, topics: [pm(3), pm(4)] } }),
    json({ topic_list: { per_page: 2, topics: [pm(5)] } }),
    json({ topic_list: { topics: [pm(6)], more_topics_url: '/topics/private-messages/alice?page=1' } })
  ]);
  assert.equal((await f.instance.getPrivateInbox('alice', 1)).data.hasMore, true);
  assert.equal((await f.instance.getPrivateInbox('alice', 2)).data.hasMore, true);
  assert.equal((await f.instance.getPrivateInbox('alice', 3)).data.hasMore, false);
  assert.equal((await f.instance.getPrivateInbox('alice', 1)).data.hasMore, true);
});

// The official discourse-follow controller serializes a complete bare array.
// Do not invent wrapper keys or pagination that can turn a nonempty directory
// into an apparently successful empty list.
for (const kind of ['following', 'followers']) {
  test(`${kind} reads the follow plugin endpoint and maps its complete bare array`, async () => {
    const users = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, username: `user${i + 1}`,
      name: `佬友 ${i + 1}`, avatar_template: '/avatar/{size}.png', is_followed: i % 2 === 0 }));
    const f = fixture([json(users)], 'UserProfileService');
    const result = await f.instance.getFollowList('a/b', kind, 0);
    assert.deepEqual(f.calls, [`/u/a%2Fb/follow/${kind}.json`]);
    assert.equal(result.success, true); assert.equal(result.data.items.length, 101);
    assert.equal(result.data.items[0].user.username, 'user1');
    assert.equal(result.data.items[0].user.displayName, '佬友 1');
    assert.equal(result.data.items[0].user.avatarTemplate, '/avatar/{size}.png');
    assert.equal(result.data.items[0].isFollowed, true); assert.equal(result.data.items[1].isFollowed, false);
    assert.equal(result.data.hasMore, false);
  });
}

test('an empty follow array is a valid empty directory', async () => {
  const f = fixture([json([])], 'UserProfileService');
  const result = await f.instance.getFollowList('alice', 'following', 0);
  assert.equal(result.success, true); assert.equal(result.data.items.length, 0); assert.equal(result.data.hasMore, false);
});

test('a basic follow list item without is_followed retains an unknown relationship', async () => {
  const f = fixture([json([{ id: 2, username: 'bob' }])], 'UserProfileService');
  const result = await f.instance.getFollowList('someone-else', 'following', 0);
  assert.equal(result.success, true); assert.equal(result.data.items.length, 1);
  assert.equal(result.data.items[0].isFollowed, undefined, 'someone else following bob does not establish my relationship');
});

for (const kind of ['private', 'chat', 'following']) {
  test(`${kind} rejects an unrecognized JSON shape instead of claiming the list is empty`, async () => {
    const f = fixture([json({})], kind === 'following' ? 'UserProfileService' : 'MessageService');
    const result = kind === 'following' ? await f.instance.getFollowList('alice', 'following', 0)
      : kind === 'private' ? await f.instance.getPrivateInbox('alice', 1) : await f.instance.getChatInbox();
    assert.equal(result.success, false);
  });
}
