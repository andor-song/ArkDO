import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const reply = { success: true, data: JSON.stringify({ '/discourse-presence/reply/42': {
  users: [{ id: 41, username: 'other' }], last_message_id: 18
} }) };
function fixture() {
  const f = uiFixture({ Log: { i() {} } });
  f.load('services/presence/PresenceUplinkThrottle');
  f.load('services/presence/TopicPresenceService');
  const Service = f.run('TopicPresenceService');
  const events = [], requests = [];
  const make = name => ({
    getJson: () => new Promise(resolve => requests.push(resolve)),
    subscribeChannel: (...args) => events.push([name, 'subscribe', ...args]),
    unsubscribeChannel: (...args) => events.push([name, 'unsubscribe', ...args]),
    getMessageBusClientId: () => 'client-' + name,
    postForm: async (...args) => { events.push([name, 'post', ...args]); return { statusCode: 200 }; }
  });
  const state = { client: make('A'), user: 7 };
  const service = new Service(() => state.client, () => state.user, users => events.push(['users', ...users.map(u => u.id)]));
  return { state, service, requests, events, make };
}

for (const change of ['user', 'client']) {
  test(`reply presence discards late reads after a ${change} change`, async () => {
    const { state, service, requests, events, make } = fixture();
    service.start(42);
    if (change === 'user') state.user = 8; else state.client = make('B');
    requests.shift()(reply);
    await flush();
    assert.deepEqual(events, []);
    service.resync(); requests.shift()(reply); await flush();
    assert.deepEqual(events, [['users'], [change === 'user' ? 'A' : 'B', 'subscribe', '/presence/discourse-presence/reply/42', 18], ['users', 41]]);
  });
}

test('leaving a topic does not send a presence update on behalf of a replacement account', async () => {
  const { state, service, requests, events, make } = fixture();
  service.start(42); requests.shift()(reply); await flush();
  service.setSelfPresent(true);
  assert.ok(events.some(e => e[1] === 'post' && e[3].includes('present_channels')));
  state.client = make('B'); state.user = 8;
  service.stop();
  assert.equal(events.some(e => e[0] === 'B'), false);
  assert.deepEqual(events.at(-1), ['users']);
});

test('an unavailable presence snapshot does not break later subscription or repeat a post', async () => {
  const { service, state, events } = fixture();
  state.client.getJson = async () => { throw Error('offline'); };
  service.start(42); await flush();
  state.client.getJson = async () => reply;
  service.resync(); await flush();
  assert.deepEqual(events.at(-1), ['users', 41]);
  service.setSelfPresent(true); service.stop();
  assert.equal(events.filter(e => e[1] === 'post').length, 2);
  assert.ok(events.some(e => e[1] === 'post' && e[3].includes('leave_channels')));
});
