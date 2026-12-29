import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

async function loadCard(payload) {
  const f = uiFixture();
  for (const file of ['network/NetworkTypes', 'network/NetworkResults', 'content/HtmlText', 'user/UserCardService']) {
    f.load(`services/${file}`);
  }
  const Service = f.run('UserCardService');
  const result = await new Service({ getJson: async path => {
    assert.equal(path, '/u/bob/card.json');
    return { success: true, statusCode: 200, data: JSON.stringify(payload) };
  } }).load(' bob ');
  assert.ok(result.success);
  return result.data;
}

test('nested Discourse card counters and permissions take precedence even when zero or false', async () => {
  const card = await loadCard({ user: { username: 'bob', bio_excerpt: ' <b>Bob</b> ', post_count: 0,
    topic_count: 3, likes_received: 80, total_followers: 12, can_follow: false, is_followed: true },
    post_count: 18, can_follow: true, total_following: 5, can_send_private_message_to_user: true });
  assert.equal(card.bioExcerpt, 'Bob');
  assert.deepEqual([card.postCount, card.topicCount, card.likesReceived, card.totalFollowers, card.totalFollowing],
    [0, 3, 80, 12, 5]);
  assert.deepEqual([card.canFollow, card.isFollowed, card.canSendPrivateMessage], [false, true, true]);
});

test('legacy card fields still work and absent or invalid counters are not rendered as zero', async () => {
  const card = await loadCard({ user: { username: 'bob' }, post_count: 12, topic_count: '4',
    total_followers: null, total_following: -1, can_follow: true });
  assert.equal(card.postCount, 12);
  assert.equal(card.canFollow, true);
  assert.equal(card.isFollowed, false);
  assert.equal(card.topicCount, undefined);
  assert.equal(card.totalFollowers, undefined);
  assert.equal(card.totalFollowing, undefined);
  assert.equal(card.likesReceived, undefined);
});
