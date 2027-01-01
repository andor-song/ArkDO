import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const ok = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
const failure = (statusCode = 0, flags = {}) => ({ success: false, statusCode,
  challengeState: 'none', error: { code: 'network_failure', message: 'PRIVATE https://secret.test/?key=SECRET',
    requiresChallenge: false }, ...flags });
const packet = entries => ok(JSON.stringify(entries));
const message = (channel, message_id, data = { topic_id: 42 }) => ({ channel, message_id, data });
const plain = value => JSON.parse(JSON.stringify(value));

// Only the SDK UUID, platform timers, and asynchronous read-only port are replaced.
// No business write API exists at this boundary; all cursor/event logic is the real engine.
function fixture(t, onEvent = () => {}) {
  let now = 0, timerId = 0, uuid = 0;
  const timers = new Map(), calls = [], events = [], ports = [];
  const state = { owns: true };
  const clock = {
    setTimeout(fn, delay) {
      assert.ok(Number.isFinite(delay) && delay > 0, 'all scheduled work must yield');
      timers.set(++timerId, { at: now + delay, fn });
      return timerId;
    },
    clearTimeout(id) { timers.delete(id); }
  };
  const f = uiFixture({ ...clock, Date: class extends Date { static now() { return now; } }, util: { generateRandomUUID() {
    return `${(++uuid).toString(16).padStart(8, '0')}-89ab-4cde-8fab-0123456789ab`;
  } } });
  f.load('services/network/NetworkTypes');
  f.load('services/message/NativeMessageBus');
  const Bus = f.run('NativeMessageBus');
  const createPort = () => {
    const port = { cancelled: 0, disposed: 0, blockedReads: 0,
      readConfig() { return request('config'); },
      poll(clientId, sequence, channels) { return request('poll', { clientId, sequence, channels: plain(channels) }); },
      cancel() { this.cancelled++; },
      dispose() { this.disposed++; }
    };
    const request = (kind, args = {}) => {
      // The real per-start adapter cannot be reused after cancel/dispose.
      // Keep prior promises controllable so late SDK callbacks remain testable.
      if (port.cancelled || port.disposed) {
        port.blockedReads++;
        return Promise.resolve(failure());
      }
      return new Promise((resolve, reject) => {
        calls.push({ kind, port, ...args, resolve, reject });
      });
    };
    ports.push(port);
    return port;
  };
  const bus = new Bus(createPort, () => state.owns, event => {
    events.push(plain(event));
    onEvent(event, bus);
  }, 17, 29);
  t.after(() => {
    bus.dispose();
    assert.equal(timers.size, 0, 'teardown must clear every engine timer');
    assert.ok(ports.every(port => port.disposed === 1), 'every owned port must be disposed exactly once');
    assert.ok(ports.every(port => port.blockedReads === 0), 'never retry a terminally cancelled port');
  });
  return { bus, events, calls, ports, state, timers,
    get polls() { return calls.filter(call => call.kind === 'poll'); },
    get configs() { return calls.filter(call => call.kind === 'config'); },
    async ready(userId = 123) {
      bus.startMessageBus();
      calls.at(-1).resolve(ok({ userId }));
      await flush();
      return calls.at(-1);
    },
    async advance(ms) {
      const until = now + ms;
      let turns = 0;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        assert.ok(++turns < 10_000, 'timer progress must be bounded');
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
        await flush();
      }
      now = until;
      await flush();
    }
  };
}

// Catches early/stale IDs, a duplicate start, wrong subscription defaults, or scope drift.
test('config readiness publishes a scoped 32-hex client ID and one read-only polling loop', async t => {
  const b = fixture(t);
  assert.equal(b.bus.getMessageBusClientId(), '');
  b.bus.subscribeChannel('/topic/42', 7);
  b.bus.startMessageBus(); b.bus.startMessageBus();
  assert.equal(b.configs.length, 1);
  assert.equal(b.bus.getMessageBusClientId(), '');
  b.configs[0].resolve(ok({ userId: 123, sharedSessionKey: 'SECRET', baseUrl: 'https://secret.test/' }));
  await flush();
  const poll = b.polls[0];
  assert.match(poll.clientId, /^[a-f0-9]{32}$/);
  assert.equal(b.bus.getMessageBusClientId(), poll.clientId);
  assert.equal(poll.sequence, 1);
  assert.deepEqual(poll.channels, [{ name: '/latest', position: -1 }, { name: '/new', position: -1 },
    { name: '/notification/123', position: -1 }, { name: '/topic/42', position: 7 }]);
  b.bus.startMessageBus();
  assert.equal(b.calls.length, 2);
  assert.ok(b.events.some(e => e.type === 'status' && e.stage === 'started'));
  assert.ok(b.events.some(e => e.type === 'status' && e.stage === 'config-ready' &&
    e.message.includes(`clientId=${poll.clientId}`)));
  assert.ok(b.events.every(e => e.siteEpoch === 17 && e.sessionVersion === 29));
  assert.doesNotMatch(JSON.stringify(b.events), /SECRET|secret\.test|userId|notification/);
});

test('guest configuration never synthesizes a notification subscription', async t => {
  const b = fixture(t);
  b.bus.subscribeChannel('/notification/888', 0);
  b.bus.subscribeChannel('/%6eotification/888', 0);
  const poll = await b.ready(0);
  assert.deepEqual(poll.channels, [{ name: '/latest', position: -1 }, { name: '/new', position: -1 }]);
});

for (const data of [undefined, null, [], {}, { userId: '123' }, { userId: -1 }, { userId: 1.5 },
  { userId: NaN }, { userId: Infinity }, { userId: Number.MAX_SAFE_INTEGER + 1 }]) {
  test(`invalid config ${String(JSON.stringify(data))} cannot authorize any poll or ready ID`, async t => {
    const b = fixture(t);
    b.bus.startMessageBus();
    b.configs[0].resolve(ok(data));
    await flush();
    assert.equal(b.polls.length, 0);
    assert.equal(b.bus.getMessageBusClientId(), '');
    assert.ok(b.events.some(e => e.type === 'error' && e.stage === 'config-parse'));
    await b.advance(999);
    assert.equal(b.configs.length, 1);
    await b.advance(1);
    assert.equal(b.configs.length, 2);
    b.configs[1].resolve(ok({ userId: 456 }));
    await flush();
    assert.ok(b.polls[0].channels.some(c => c.name === '/notification/456'));
    assert.equal(b.events.filter(e => e.type === 'session-rejected' || e.type === 'challenge').length, 0);
  });
}

test('dynamic channels and cursors are validated and capped without changing stable subscriptions', async t => {
  const b = fixture(t);
  for (const name of ['', '/', 'chat/1', '//evil.test/x', '/chat?x=1', '/chat#x', '/a\\b', '/a\nb',
    '/a\u007fb', '/a\u0085b', '/chat/%0a', '/chat/%3f', '/chat/%5c', '/' + 'a'.repeat(256),
    '/__status', '/notification/777']) b.bus.subscribeChannel(name, 0);
  for (const cursor of [-2, NaN, Infinity, 1.2, Number.MAX_SAFE_INTEGER + 1, '2', undefined]) {
    b.bus.subscribeChannel('/invalid/' + String(cursor), cursor);
  }
  b.bus.subscribeChannel('/latest', 100); b.bus.subscribeChannel('/new', 100);
  b.bus.unsubscribeChannel('/latest'); b.bus.unsubscribeChannel('/new');
  for (let i = 0; i < 70; i++) b.bus.subscribeChannel('/topic/' + i, -1);
  const poll = await b.ready(0);
  assert.equal(poll.channels.length, 66, 'only 64 dynamic channels plus the two stable channels');
  assert.deepEqual(poll.channels.slice(0, 2), [{ name: '/latest', position: -1 }, { name: '/new', position: -1 }]);
  assert.deepEqual(poll.channels.slice(2).map(c => c.name), Array.from({ length: 64 }, (_, i) => '/topic/' + i));
  b.bus.unsubscribeChannel('/topic/0'); b.bus.subscribeChannel('/chat/77', Number.MAX_SAFE_INTEGER);
  poll.resolve(packet([])); await flush(); await b.advance(100);
  assert.equal(b.polls[1].channels.some(c => c.name === '/topic/0'), false);
  assert.ok(b.polls[1].channels.some(c => c.name === '/chat/77' && c.position === Number.MAX_SAFE_INTEGER));
});

// Catches cursor rollback, duplicates, unrequested data leaks, and lost dynamic resume positions.
test('status initializes only subscribed cursors and messages advance monotonically across restart', async t => {
  const b = fixture(t);
  b.bus.subscribeChannel('/topic/42', -1);
  const poll = await b.ready();
  poll.resolve(packet([
    { channel: '/__status', data: { '/latest': 10, '/new': 4, '/notification/123': 2, '/topic/42': 7, '/unknown': 100 } },
    message('/topic/42', 7), message('/topic/42', 6), message('/topic/42', 8, { id: 88, type: 'created' }),
    message('/topic/42', 8), message('/latest', 11), message('/unknown', 101),
    { channel: '/__status', data: { '/topic/42': 3, '/latest': 1 } }
  ]));
  await flush();
  assert.deepEqual(b.events.filter(e => e.stage === 'cursor-ready').map(e => [e.channel, e.messageId]),
    [['/latest', 10], ['/new', 4], ['/notification/123', 2], ['/topic/42', 7]]);
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => [e.channel, e.messageId, e.data]),
    [['/topic/42', 8, { id: 88, type: 'created' }], ['/latest', 11, { topic_id: 42 }]]);
  assert.ok(b.events.every(e => e.siteEpoch === 17 && e.sessionVersion === 29));
  await b.advance(100);
  assert.equal(b.polls[1].sequence, 2);
  assert.deepEqual(b.polls[1].channels.map(c => [c.name, c.position]),
    [['/latest', 11], ['/new', 4], ['/notification/123', 2], ['/topic/42', 8]]);
  const oldId = poll.clientId;
  b.bus.stopMessageBus();
  assert.equal(b.bus.getMessageBusClientId(), '');
  b.bus.subscribeChannel('/topic/42', -1); // repeated UI binding cannot reset a live cursor
  await b.ready();
  assert.notEqual(b.polls[2].clientId, oldId);
  assert.equal(b.polls[2].sequence, 1);
  assert.deepEqual(b.polls[2].channels.map(c => [c.name, c.position]),
    [['/latest', -1], ['/new', -1], ['/notification/123', -1], ['/topic/42', 8]]);
  b.polls[2].resolve(packet([message('/topic/42', 8), message('/topic/42', 9)]));
  await flush();
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => e.messageId), [8, 11, 9]);
});

test('removing or replacing a subscription drops in-flight data, including changes made by an event consumer', async t => {
  const b = fixture(t, (event, bus) => {
    if (event.type === 'message' && event.channel === '/chat/7') bus.unsubscribeChannel('/chat/7');
  });
  b.bus.subscribeChannel('/topic/42', 5); b.bus.subscribeChannel('/chat/7', 2);
  const poll = await b.ready();
  b.bus.unsubscribeChannel('/topic/42'); b.bus.subscribeChannel('/topic/42', 9);
  b.bus.subscribeChannel('/chat/8', -1);
  poll.resolve(packet([message('/topic/42', 10), message('/chat/8', 1), message('/chat/7', 3), message('/chat/7', 4)]));
  await flush();
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => [e.channel, e.messageId]), [['/chat/7', 3]]);
  await b.advance(100);
  assert.ok(b.polls[1].channels.some(c => c.name === '/chat/8' && c.position === -1));
  assert.ok(b.polls[1].channels.some(c => c.name === '/topic/42' && c.position === 9));
  b.polls[1].resolve(packet([message('/chat/8', 1), message('/topic/42', 10)])); await flush();
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => e.channel), ['/chat/7', '/chat/8', '/topic/42']);
});

test('malformed entries, unsafe IDs, invalid status cursors, and wrong data shapes cannot poison a valid cursor', async t => {
  const b = fixture(t);
  b.bus.subscribeChannel('/topic/42', 4);
  const poll = await b.ready();
  poll.resolve(packet([null, false, 7, 'bad', [], {}, { channel: 1, message_id: 5, data: {} },
    { channel: '/__status', data: [] }, { channel: '/__status', data: { '/latest': '9', '/new': -2, '/topic/42': 2.5 } },
    ...[-1, -2, 5.5, '6', null, Number.MAX_SAFE_INTEGER + 1].map(id => message('/topic/42', id)),
    ...[null, 'PRIVATE', [], 7].map(data => message('/topic/42', 1000, data)),
    message('/topic/42', 5, { id: 55, type: 'created' }), message('/new', 0), message('/new', 0)]));
  await flush();
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => [e.channel, e.messageId]),
    [['/topic/42', 5], ['/new', 0]]);
  assert.equal(b.events.filter(e => e.stage === 'cursor-ready').length, 0);
  await b.advance(100);
  assert.equal(b.polls[1].channels.find(c => c.name === '/topic/42').position, 5);
});

test('a status sentinel of -1 initializes once and cannot roll an initialized cursor backwards', async t => {
  const b = fixture(t);
  const poll = await b.ready(0);
  poll.resolve(packet([{ channel: '/__status', data: { '/new': -1 } },
    { channel: '/__status', data: { '/new': -1 } }, message('/new', 0),
    { channel: '/__status', data: { '/new': -1 } }, message('/new', 0)]));
  await flush();
  assert.deepEqual(b.events.filter(e => e.stage === 'cursor-ready').map(e => [e.channel, e.messageId]), [['/new', -1]]);
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => e.messageId), [0]);
});

for (const [label, data] of [['non-JSON', 'PRIVATE <html>SECRET</html>'], ['object', '{}'], ['null', 'null'],
  ['missing', undefined], ['oversized packet', JSON.stringify([message('/latest', 1, { raw: 'x'.repeat(1024 * 1024) })])],
  ['too many entries', JSON.stringify(Array.from({ length: 1025 }, (_, id) => message('/latest', id))) ]]) {
  test(`${label} yields a safe error and backoff rather than user data or a hot loop`, async t => {
    const b = fixture(t);
    const poll = await b.ready();
    poll.resolve(ok(data)); await flush();
    assert.equal(b.events.filter(e => e.type === 'message').length, 0);
    assert.ok(b.events.some(e => e.type === 'error' && e.stage === 'poll-response'));
    assert.doesNotMatch(JSON.stringify(b.events), /PRIVATE|SECRET|<html>|secret\.test/);
    await b.advance(999); assert.equal(b.polls.length, 1);
    await b.advance(1); assert.equal(b.polls.length, 2);
  });
}

test('immediate empty replies yield before every next poll and cannot starve the UI', async t => {
  const b = fixture(t);
  await b.ready();
  for (let i = 0; i < 4; i++) {
    b.polls.at(-1).resolve(packet([])); await flush();
    assert.equal(b.polls.length, i + 1);
    await b.advance(99); assert.equal(b.polls.length, i + 1);
    await b.advance(1); assert.equal(b.polls.length, i + 2);
  }
});

for (const phase of ['config', 'poll']) {
  test(`${phase} transport/5xx failures back off from 1s to a 30s cap and never leak diagnostics`, async t => {
    const b = fixture(t);
    if (phase === 'poll') await b.ready(); else b.bus.startMessageBus();
    const rows = () => phase === 'poll' ? b.polls : b.configs;
    for (const [index, wait] of [1000, 2000, 4000, 8000, 16000, 30000, 30000].entries()) {
      if (index === 0) rows().at(-1).reject(new Error('PRIVATE https://secret.test/?key=SECRET'));
      else rows().at(-1).resolve(failure(503));
      await flush();
      await b.advance(wait - 1); assert.equal(rows().length, index + 1);
      await b.advance(1); assert.equal(rows().length, index + 2);
    }
    assert.equal(b.events.filter(e => e.type === 'error').length, 7);
    assert.doesNotMatch(JSON.stringify(b.events), /PRIVATE|SECRET|secret\.test/);
  });
}

test('a successful poll resets exponential retry delay', async t => {
  const b = fixture(t);
  await b.ready();
  b.polls[0].resolve(failure(503)); await flush(); await b.advance(1000);
  b.polls[1].resolve(failure(503)); await flush(); await b.advance(2000);
  b.polls[2].resolve(packet([])); await flush(); await b.advance(100);
  b.polls[3].resolve(failure(503)); await flush();
  await b.advance(999); assert.equal(b.polls.length, 4);
  await b.advance(1); assert.equal(b.polls.length, 5);
});

for (const phase of ['config', 'poll']) {
  for (const [label, reply] of [['401', failure(401)], ['notLoggedIn', failure(403, { notLoggedIn: true })],
    ['server logout', failure(404, { loggedOutByServer: true })],
    ['explicit 429 challenge', failure(429, { challengeState: 'required' })],
    ['required challenge', failure(403, { challengeState: 'required' })],
    ['challenge flag', failure(403, { error: { code: 'challenge_required', message: 'SECRET', requiresChallenge: true } })]]) {
    test(`${phase} ${label} clears readiness and emits exactly one terminal scoped signal without restart`, async t => {
      const seenIds = [];
      const b = fixture(t, (event, bus) => {
        if (event.type === 'session-rejected' || event.type === 'challenge') seenIds.push(bus.getMessageBusClientId());
      });
      if (phase === 'poll') await b.ready(); else b.bus.startMessageBus();
      b.calls.at(-1).resolve(reply); await flush();
      const type = ['401', 'notLoggedIn', 'server logout'].includes(label) ? 'session-rejected' : 'challenge';
      assert.deepEqual(seenIds, ['']);
      const terminal = b.events.filter(e => e.type === 'session-rejected' || e.type === 'challenge');
      assert.equal(terminal.length, 1);
      assert.equal(terminal[0].type, type);
      assert.equal(terminal[0].statusCode, reply.statusCode);
      assert.equal(terminal[0].siteEpoch, 17); assert.equal(terminal[0].sessionVersion, 29);
      assert.equal(b.bus.getMessageBusClientId(), '');
      assert.equal(b.ports[0].cancelled, 1); assert.equal(b.ports[0].disposed, 1);
      assert.equal(b.timers.size, 0);
      const count = b.calls.length;
      b.bus.stopMessageBus(); b.bus.startMessageBus();
      await b.advance(120_000);
      assert.equal(b.calls.length, count, 'terminal recovery requires a new session/engine, not auto replay');
      assert.equal(b.events.filter(e => e.type === type).length, 1);
      assert.doesNotMatch(JSON.stringify(b.events), /SECRET|PRIVATE|secret\.test/);
    });
  }
  test(`${phase} ordinary 403 is retryable permission/config failure, never logout or challenge`, async t => {
    const b = fixture(t);
    if (phase === 'poll') await b.ready(); else b.bus.startMessageBus();
    b.calls.at(-1).resolve(failure(403)); await flush();
    assert.equal(b.events.filter(e => e.type === 'challenge' || e.type === 'session-rejected').length, 0);
    assert.ok(b.events.some(e => e.type === 'error' && e.statusCode === 403));
    const count = b.calls.length;
    await b.advance(1000);
    assert.equal(b.calls.length, count + 1);
    assert.equal(b.ports[0].disposed, 0, 'permission errors must not invalidate credentials/port');
  });
  test(`${phase} ordinary 429 without Retry-After keeps the session and pauses reads for 30 seconds`, async t => {
    const b = fixture(t);
    if (phase === 'poll') await b.ready(); else b.bus.startMessageBus();
    const before = b.calls.length, id = b.bus.getMessageBusClientId();
    b.calls.at(-1).resolve(failure(429)); await flush();
    assert.equal(b.events.some(e => e.type === 'challenge' || e.type === 'session-rejected'), false);
    assert.equal(b.events.filter(e => e.type === 'error' && e.statusCode === 429).length, 1);
    assert.doesNotMatch(JSON.stringify(b.events), /PRIVATE|SECRET|secret\.test/);
    b.bus.startMessageBus();
    await b.advance(29999);
    assert.equal(b.calls.length, before);
    assert.equal(b.ports[0].disposed, 0);
    assert.equal(b.bus.getMessageBusClientId(), id);
    await b.advance(1);
    assert.equal(b.calls.length, before + 1);
    assert.equal(b.calls.at(-1).kind, phase);
  });
}

const limited = retryAfterMs => failure(429, { error: { requiresChallenge: false, retryAfterMs } });

test('rate-limited polls preserve cursors, use updated subscriptions and honour waits above the backoff cap', async t => {
  const b = fixture(t);
  b.bus.subscribeChannel('/topic/42', 1);
  const first = await b.ready();
  first.resolve(packet([message('/topic/42', 3), message('/notification/123', 7)]));
  await flush(); await b.advance(100);
  b.polls[1].resolve(limited(65000)); await flush();
  b.bus.subscribeChannel('/chat/7', 4);
  await b.advance(64999); assert.equal(b.polls.length, 2);
  await b.advance(1);
  assert.equal(b.polls.length, 3);
  const retry = b.polls[2];
  assert.equal(retry.clientId, first.clientId); assert.equal(retry.sequence, 3);
  assert.deepEqual(retry.channels.slice(-3), [{ name: '/notification/123', position: 7 },
    { name: '/topic/42', position: 3 }, { name: '/chat/7', position: 4 }]);
  retry.resolve(packet([message('/topic/42', 3), message('/chat/7', 5)])); await flush();
  assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => e.messageId), [3, 7, 5]);
});

test('zero Retry-After cannot create a busy loop and successful packets reset backoff', async t => {
  const b = fixture(t);
  await b.ready();
  for (const [index, ms] of [1000, 2000, 4000].entries()) {
    b.polls.at(-1).resolve(limited(0)); await flush(); await b.advance(ms - 1);
    assert.equal(b.polls.length, index + 1); await b.advance(1);
  }
  b.polls.at(-1).resolve(packet([])); await flush(); await b.advance(100);
  b.polls.at(-1).resolve(limited(0)); await flush(); await b.advance(1000);
  assert.equal(b.polls.length, 6);
});

test('restarting the same bus in foreground respects the remainder of the server cooldown', async t => {
  const b = fixture(t);
  (await b.ready()).resolve(limited(12000)); await flush(); await b.advance(2000);
  b.bus.stopMessageBus(); await b.advance(3000); b.bus.startMessageBus();
  await b.advance(6999); assert.equal(b.configs.length, 1);
  await b.advance(1); assert.equal(b.configs.length, 2);
  assert.notEqual(b.configs[1].port, b.configs[0].port);
});

for (const action of ['revoke', 'dispose']) test(`${action} cancels even a multi-week 429 wait`, async t => {
  const b = fixture(t);
  (await b.ready()).resolve(limited(3_000_000_000)); await flush();
  assert.equal(b.ports[0].disposed, 0);
  assert.ok([...b.timers.values()].every(timer => timer.at <= 2147483647));
  if (action === 'revoke') b.state.owns = false; else b.bus.dispose();
  await b.advance(3_000_000_100);
  assert.equal(b.calls.length, 2); assert.equal(b.timers.size, 0);
  assert.equal(b.ports[0].disposed, 1);
});

for (const phase of ['config', 'poll', 'backoff', 'yield']) {
  for (const action of ['stop', 'dispose']) {
    test(`${action} during ${phase} synchronously cancels work and settles timers with no stale emissions`, async t => {
      const b = fixture(t);
      if (phase === 'config') b.bus.startMessageBus(); else await b.ready();
      const held = b.calls.at(-1);
      if (phase === 'backoff') { held.resolve(failure(503)); await flush(); }
      if (phase === 'yield') { held.resolve(packet([])); await flush(); }
      const eventCount = b.events.length, callCount = b.calls.length;
      if (action === 'stop') b.bus.stopMessageBus(); else b.bus.dispose();
      assert.equal(b.bus.getMessageBusClientId(), '');
      assert.equal(b.timers.size, 0);
      assert.equal(b.ports[0].cancelled, 1); assert.equal(b.ports[0].disposed, 1);
      held.resolve(phase === 'config' ? ok({ userId: 777 }) : packet([message('/latest', 9)]));
      await flush(); await b.advance(120_000);
      assert.equal(b.events.length, eventCount);
      assert.equal(b.calls.length, callCount);
      if (action === 'dispose') { b.bus.startMessageBus(); assert.equal(b.calls.length, callCount); }
      b.bus.stopMessageBus(); b.bus.dispose(); b.bus.dispose();
      assert.equal(b.ports[0].disposed, 1, 'lifecycle calls are idempotent');
    });
  }
}

for (const phase of ['config', 'poll']) {
  for (const settle of ['resolve', 'reject']) {
    test(`late ${phase} ${settle} after restart cannot affect the replacement port or its events`, async t => {
      const b = fixture(t);
      if (phase === 'config') b.bus.startMessageBus(); else await b.ready();
      const held = b.calls.at(-1);
      b.bus.stopMessageBus();
      await b.ready(456);
      const count = b.events.length, current = b.polls.at(-1);
      if (settle === 'resolve') held.resolve(failure(403, { challengeState: 'required' }));
      else held.reject(new Error('PRIVATE old failure'));
      await flush();
      assert.equal(b.events.length, count);
      assert.equal(b.bus.getMessageBusClientId(), current.clientId);
      assert.equal(b.ports.length, 2);
      assert.equal(b.ports[0].disposed, 1); assert.equal(b.ports[1].disposed, 0);
      assert.ok(current.channels.some(c => c.name === '/notification/456'));
      assert.equal(current.channels.some(c => c.name === '/notification/123'), false);
    });
  }
}

for (const phase of ['config', 'poll', 'backoff']) {
  test(`owner invalidation during ${phase} cancels even quiet SDK work and never reactivates it`, async t => {
    const b = fixture(t);
    if (phase === 'config') b.bus.startMessageBus(); else await b.ready();
    const held = b.calls.at(-1);
    if (phase === 'backoff') { held.resolve(failure(503)); await flush(); }
    const count = b.events.length, callCount = b.calls.length;
    b.state.owns = false;
    await b.advance(250);
    assert.equal(b.ports[0].cancelled, 1); assert.equal(b.ports[0].disposed, 1);
    assert.equal(b.bus.getMessageBusClientId(), '');
    assert.equal(b.timers.size, 0);
    b.state.owns = true;
    held.reject(new Error('PRIVATE stale failure'));
    await flush(); await b.advance(60_000);
    assert.equal(b.events.length, count); assert.equal(b.calls.length, callCount);
  });
}

test('a response arriving immediately after owner loss is silent before the watchdog ticks', async t => {
  const b = fixture(t);
  const held = await b.ready();
  const count = b.events.length;
  b.state.owns = false;
  held.resolve(failure(401)); await flush();
  assert.equal(b.events.length, count);
  assert.equal(b.bus.getMessageBusClientId(), '');
  assert.equal(b.ports[0].disposed, 1);
});

for (const [phase, timeout] of [['config', 15_000], ['poll', 65_000]]) {
  for (const stale of ['auth', 'challenge', 'success', 'reject']) {
    test(`${phase} timeout recovers real delivery on a fresh port and discards stale ${stale}`, async t => {
      const b = fixture(t);
      b.bus.subscribeChannel('/topic/42', 5);
      b.bus.subscribeChannel('/chat/7', 2);
      if (phase === 'config') b.bus.startMessageBus();
      else {
        const first = await b.ready(123);
        first.resolve(packet([{ channel: '/__status', data: { '/latest': 10, '/new': 4 } },
          message('/topic/42', 6)]));
        await flush(); await b.advance(100);
      }
      const held = b.calls.at(-1), oldId = b.bus.getMessageBusClientId();
      const count = b.calls.length, priorMessages = b.events.filter(e => e.type === 'message').length;
      await b.advance(timeout - 1);
      assert.equal(b.calls.length, count);
      assert.equal(b.ports[0].cancelled, 0);
      assert.equal(b.events.filter(e => e.type === 'error').length, 0);
      await b.advance(1);
      assert.equal(b.bus.getMessageBusClientId(), '', 'an abandoned port must not expose readiness');
      assert.equal(b.ports[0].cancelled, 1);
      assert.equal(b.ports[0].disposed, 1);
      assert.ok(b.events.some(e => e.type === 'error' && e.stage === `${phase}-request`));
      b.bus.startMessageBus(); // idempotent start cannot bypass the pending recovery delay
      b.bus.subscribeChannel('/topic/42', -1);
      b.bus.unsubscribeChannel('/chat/7');
      b.bus.subscribeChannel('/chat/8', 3);
      await b.advance(999);
      assert.equal(b.ports.length, 1);
      assert.equal(b.calls.length, count);
      await b.advance(1);
      assert.equal(b.ports.length, 2);
      assert.equal(b.calls.length, count + 1);
      const config = b.calls.at(-1);
      assert.equal(config.kind, 'config', 'replacement must read fresh authority, never resume the old poll');
      assert.equal(config.port, b.ports[1]);
      assert.equal(b.bus.getMessageBusClientId(), '');
      const eventCount = b.events.length;
      if (stale === 'reject') held.reject(new Error('PRIVATE abandoned read'));
      else if (stale === 'auth') held.resolve(failure(401));
      else if (stale === 'challenge') held.resolve(failure(403, { challengeState: 'required' }));
      else held.resolve(phase === 'config' ? ok({ userId: 999 }) : packet([message('/topic/42', 999)]));
      await flush();
      assert.equal(b.events.length, eventCount, 'old callbacks cannot reject, authorize, or deliver for the replacement');
      assert.equal(b.ports[1].disposed, 0);
      config.resolve(ok({ userId: 456 })); await flush();
      const recovered = b.polls.at(-1), position = phase === 'poll' ? 6 : 5;
      assert.equal(recovered.port, b.ports[1]);
      assert.match(recovered.clientId, /^[a-f0-9]{32}$/);
      assert.notEqual(recovered.clientId, oldId);
      assert.equal(b.bus.getMessageBusClientId(), recovered.clientId);
      assert.equal(recovered.sequence, 1);
      assert.deepEqual(recovered.channels, [{ name: '/latest', position: -1 }, { name: '/new', position: -1 },
        { name: '/notification/456', position: -1 }, { name: '/topic/42', position }, { name: '/chat/8', position: 3 }]);
      recovered.resolve(packet([message('/notification/123', 99), message('/chat/7', 99),
        message('/topic/42', position), message('/topic/42', position + 1, { id: 88, type: 'created' }),
        message('/chat/8', 4, { id: 89, type: 'created' })]));
      await flush();
      assert.deepEqual(b.events.filter(e => e.type === 'message').slice(priorMessages).map(e =>
        [e.channel, e.messageId, e.data]), [['/topic/42', position + 1, { id: 88, type: 'created' }],
        ['/chat/8', 4, { id: 89, type: 'created' }]]);
      assert.equal(b.events.filter(e => e.type === 'session-rejected' || e.type === 'challenge').length, 0);
      assert.ok(b.events.every(e => e.siteEpoch === 17 && e.sessionVersion === 29));
      assert.doesNotMatch(JSON.stringify(b.events), /PRIVATE|SECRET|secret\.test/);
      await b.advance(100);
      assert.equal(b.polls.at(-1).sequence, 2);
      assert.equal(b.polls.at(-1).channels.find(c => c.name === '/topic/42').position, position + 1);
      const finalRead = b.calls.at(-1), finalCount = b.events.length, finalCalls = b.calls.length;
      b.bus.stopMessageBus();
      assert.equal(b.bus.getMessageBusClientId(), '');
      assert.equal(b.timers.size, 0);
      finalRead.resolve(failure(401)); await flush(); await b.advance(120_000);
      assert.equal(b.events.length, finalCount);
      assert.equal(b.calls.length, finalCalls);
      assert.ok(b.ports.every(port => port.cancelled === 1 && port.disposed === 1 && port.blockedReads === 0));
    });
  }

  for (const action of ['stop', 'dispose', 'owner-loss']) {
    test(`${action} during ${phase}-timeout recovery cancels the pending restart and settles cleanup`, async t => {
      const b = fixture(t);
      if (phase === 'config') b.bus.startMessageBus(); else await b.ready();
      const held = b.calls.at(-1);
      await b.advance(timeout);
      assert.equal(b.bus.getMessageBusClientId(), '');
      assert.equal(b.ports[0].disposed, 1);
      const eventCount = b.events.length, count = b.calls.length;
      if (action === 'stop') b.bus.stopMessageBus();
      else if (action === 'dispose') b.bus.dispose();
      else { b.state.owns = false; await b.advance(250); }
      assert.equal(b.timers.size, 0);
      assert.equal(b.ports[0].cancelled, 1);
      assert.equal(b.ports[0].disposed, 1);
      held.reject(new Error('PRIVATE abandoned read'));
      await flush(); await b.advance(120_000);
      assert.equal(b.events.length, eventCount);
      assert.equal(b.calls.length, count);
      assert.equal(b.ports.length, 1);
      if (action === 'dispose') { b.bus.startMessageBus(); assert.equal(b.ports.length, 1); }
    });
  }

  test(`${phase} timeouts preserve capped exponential backoff across ports until successful delivery resets it`, async t => {
    const b = fixture(t);
    b.bus.startMessageBus();
    for (const [index, wait] of [1000, 2000, 4000, 8000, 16000, 30000, 30000].entries()) {
      if (phase === 'poll') { b.configs.at(-1).resolve(ok({ userId: 123 })); await flush(); }
      const held = b.calls.at(-1);
      await b.advance(timeout);
      assert.equal(b.bus.getMessageBusClientId(), '');
      assert.equal(b.ports[index].disposed, 1);
      await b.advance(wait - 1);
      b.bus.startMessageBus();
      assert.equal(b.ports.length, index + 1, 'start must not reset the bounded recovery delay');
      await b.advance(1);
      assert.equal(b.ports.length, index + 2);
      assert.equal(b.calls.at(-1).kind, 'config');
      const eventCount = b.events.length;
      held.resolve(failure(401)); await flush();
      assert.equal(b.events.length, eventCount);
    }
    b.configs.at(-1).resolve(ok({ userId: 456 })); await flush();
    b.polls.at(-1).resolve(packet([message('/latest', 1, { topic_id: 88 })])); await flush();
    assert.deepEqual(b.events.filter(e => e.type === 'message').map(e => e.data), [{ topic_id: 88 }]);
    await b.advance(100);
    b.polls.at(-1).resolve(failure(503)); await flush();
    const count = b.calls.length;
    await b.advance(999); assert.equal(b.calls.length, count);
    await b.advance(1); assert.equal(b.calls.length, count + 1);
    assert.equal(b.calls.at(-1).port, b.ports.at(-1), 'non-cancelling failures can retry a usable port');
  });

  for (const [type, reply] of [['session-rejected', failure(401)],
    ['challenge', failure(403, { challengeState: 'required' })]]) {
    test(`${type} from fresh authority after ${phase} timeout remains terminal without automatic recovery`, async t => {
      const b = fixture(t);
      if (phase === 'config') b.bus.startMessageBus(); else await b.ready();
      await b.advance(timeout + 1000);
      assert.equal(b.ports.length, 2);
      assert.equal(b.calls.at(-1).kind, 'config');
      b.configs.at(-1).resolve(reply); await flush();
      assert.equal(b.bus.getMessageBusClientId(), '');
      assert.deepEqual(b.events.filter(e => e.type === 'session-rejected' || e.type === 'challenge').map(e => e.type), [type]);
      assert.equal(b.timers.size, 0);
      const count = b.calls.length;
      b.bus.stopMessageBus(); b.bus.startMessageBus(); await b.advance(120_000);
      assert.equal(b.calls.length, count);
      assert.equal(b.ports.length, 2);
      assert.ok(b.ports.every(port => port.cancelled === 1 && port.disposed === 1));
    });
  }
}

test('a reentrant consumer stopping config-ready prevents polling and receives no later signals', async t => {
  const b = fixture(t, (event, bus) => { if (event.stage === 'config-ready') bus.stopMessageBus(); });
  await b.ready();
  assert.equal(b.polls.length, 0);
  assert.equal(b.bus.getMessageBusClientId(), '');
  assert.equal(b.ports[0].disposed, 1);
  await b.advance(120_000);
  assert.equal(b.events.filter(e => e.type !== 'status').length, 0);
});
