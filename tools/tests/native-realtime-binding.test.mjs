import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, fixture as networkFixture, json } from './helpers/native-account-network.mjs';

function fixture(t, nativeAccount = true) {
  const network = networkFixture({ bind: false });
  const { bridge, site, state: session } = network;
  site.epoch = 12;
  session.version = 7;
  const operations = [], streams = [];
  const account = network.makeClient();
  if (nativeAccount) bridge.setNativeAccountReads(account);
  t.after(() => {
    bridge.stopMessageBus(); bridge.setNativeRealtime(undefined);
    bridge.setPublicClient(undefined); bridge.setNativeAccountReads(undefined);
    for (const stream of streams) stream.dispose();
    account.dispose(); network.client.dispose();
  });
  // A stream spy is limited to exact Bridge forwarding tests. Real engine
  // readiness, stale replies, cancellation and IDs are covered in transport boundaries.
  const stream = name => {
    let id = '', disposed = false;
    const client = { startMessageBus() {
      assert.equal(disposed, false, 'Bridge cannot restart a disposed stream');
      operations.push([name, 'start']); id = name + '-id';
    },
      stopMessageBus() { operations.push([name, 'stop']); id = ''; },
      getMessageBusClientId() { return id; },
      subscribeChannel(channel, position) { operations.push([name, 'subscribe', channel, position]); },
      unsubscribeChannel(channel) { operations.push([name, 'unsubscribe', channel]); },
      dispose() { if (!disposed) { disposed = true; id = ''; operations.push([name, 'dispose']); } }
    };
    streams.push(client); return client;
  };
  return { ...network, bridge, site, session, operations, stream, account };
}

// Break caught: an unbound stream starts without an account grant, or a revoked
// grant restarts through a hidden host/public-mode fallback in any setter order.
for (const first of ['account', 'realtime', 'unbound realtime']) {
  test(`unbound to native via ${first} stays closed before a grant and after revoke/public mode`, t => {
    const { bridge, stream, operations, web, account, setGuest, wire, lookups } = fixture(t, false);
    bridge.startMessageBus();
    bridge.subscribeTopicChannel(42, 8);
    bridge.unsubscribeTopicChannel(42);
    bridge.stopMessageBus();
    assert.equal(bridge.getMessageBusClientId(), '');
    assert.deepEqual(operations, []);
    assert.deepEqual(web, []);
    const native = stream('A');
    if (first === 'account') bridge.setNativeAccountReads(account);
    else bridge.setNativeRealtime(first === 'realtime' ? native : undefined);
    bridge.startMessageBus();
    bridge.subscribeChannel('/topic/42', 8);
    bridge.unsubscribeChannel('/topic/42');
    assert.equal(bridge.getMessageBusClientId(), '');
    assert.deepEqual(operations, [], 'neither a missing account nor a missing stream permits dispatch');
    if (first !== 'account') bridge.setNativeAccountReads(account);
    const retiredUnbound = first === 'realtime' ? [['A', 'stop']] : [];
    assert.deepEqual(operations, retiredUnbound, 'account selection retires a previously bound but unauthorized stream');
    bridge.setNativeRealtime(native);
    bridge.startMessageBus();
    assert.equal(bridge.getMessageBusClientId(), 'A-id');
    bridge.stopMessageBus();
    assert.equal(bridge.getMessageBusClientId(), '');
    bridge.startMessageBus();
    assert.equal(bridge.getMessageBusClientId(), 'A-id');
    bridge.setNativeAccountReads(undefined);
    bridge.startMessageBus();
    bridge.subscribeChannel('/topic/42', 8);
    bridge.unsubscribeChannel('/topic/42');
    bridge.stopMessageBus();
    assert.equal(bridge.getMessageBusClientId(), '');
    setGuest();
    bridge.startMessageBus();
    bridge.subscribeChannel('/topic/42', 8);
    bridge.unsubscribeChannel('/topic/42');
    bridge.stopMessageBus();
    assert.equal(bridge.getMessageBusClientId(), '');
    bridge.setPublicClient(undefined);
    bridge.startMessageBus();
    assert.equal(bridge.getMessageBusClientId(), '');
    assert.deepEqual(operations, [...retiredUnbound, ['A', 'start'], ['A', 'stop'], ['A', 'start'], ['A', 'stop']]);
    assert.ok(operations.every(row => row[1] !== 'dispose'), 'Root, not Bridge, owns native disposal');
    assert.deepEqual(web, [], 'all observations come from the forbidden Web SDK boundary, not a host spy');
    assert.deepEqual(wire, []);
    assert.deepEqual(lookups, []);
  });
}

test('verified account routes realtime and topic/presence subscriptions to native stream with no Web I/O', t => {
  const { bridge, stream, operations, web } = fixture(t);
  bridge.setNativeRealtime(stream('A'));
  bridge.startMessageBus();
  assert.equal(bridge.getMessageBusClientId(), 'A-id');
  bridge.subscribeTopicChannel(42, 9);
  bridge.subscribeChannel('/presence/reply/42', -1);
  bridge.unsubscribeTopicChannel(42);
  bridge.unsubscribeChannel('/presence/reply/42');
  bridge.stopMessageBus();
  assert.equal(bridge.getMessageBusClientId(), '');
  assert.deepEqual(operations, [['A', 'start'], ['A', 'subscribe', '/topic/42', 9],
    ['A', 'subscribe', '/presence/reply/42', -1], ['A', 'unsubscribe', '/topic/42'],
    ['A', 'unsubscribe', '/presence/reply/42'], ['A', 'stop']]);
  assert.deepEqual(web, []);
});

for (const reason of ['site', 'session', 'same-account-regrant', 'revoke']) {
  test(`stale native realtime ${reason} cannot expose an ID, dispatch, or fall through to Web`, t => {
    const { bridge, stream, operations, web, site, session, account } = fixture(t);
    bridge.setNativeRealtime(stream('A'));
    bridge.startMessageBus();
    if (reason === 'site') site.epoch++;
    if (reason === 'session') session.version++;
    if (reason === 'same-account-regrant') bridge.setNativeAccountReads(account);
    if (reason === 'revoke') bridge.setNativeAccountReads(undefined);
    assert.equal(bridge.getMessageBusClientId(), '');
    bridge.startMessageBus();
    bridge.subscribeChannel('/chat/8', 11);
    bridge.unsubscribeChannel('/chat/8');
    bridge.stopMessageBus();
    assert.deepEqual(operations, [['A', 'start'], ['A', 'stop']]);
    assert.deepEqual(web, []);
  });
}

test('replacement and explicit unbinding stop the old stream and never fall back to Web', t => {
  const { bridge, stream, operations, web } = fixture(t);
  bridge.setNativeRealtime(stream('A'));
  bridge.startMessageBus();
  bridge.setNativeRealtime(stream('B'));
  assert.equal(bridge.getMessageBusClientId(), '');
  bridge.startMessageBus();
  assert.equal(bridge.getMessageBusClientId(), 'B-id');
  bridge.setNativeRealtime(undefined);
  bridge.startMessageBus();
  bridge.subscribeChannel('/topic/42', 8);
  bridge.unsubscribeChannel('/topic/42');
  bridge.stopMessageBus();
  assert.equal(bridge.getMessageBusClientId(), '');
  assert.deepEqual(operations, [['A', 'start'], ['A', 'stop'], ['B', 'start'], ['B', 'stop']]);
  assert.deepEqual(web, []);
});

test('native account without realtime binding is closed, not an implicit Web grant', t => {
  const { bridge, web } = fixture(t);
  bridge.startMessageBus();
  bridge.subscribeTopicChannel(42, 3);
  bridge.unsubscribeTopicChannel(42);
  bridge.stopMessageBus();
  assert.equal(bridge.getMessageBusClientId(), '');
  assert.deepEqual(web, []);
});

test('public mode revokes native realtime immediately and does not start a visitor Web loop', t => {
  const { bridge, stream, operations, web, setGuest } = fixture(t);
  bridge.setNativeRealtime(stream('A'));
  bridge.startMessageBus();
  setGuest();
  assert.equal(bridge.getMessageBusClientId(), '');
  bridge.startMessageBus();
  bridge.subscribeChannel('/chat/7', 5);
  assert.deepEqual(operations, [['A', 'start'], ['A', 'stop']]);
  assert.deepEqual(web, []);
});

// Break caught: replacing the guest with an inert object hides JSON validation
// and disposal, allowing a retired public request to publish a late response.
test('clearing public mode disposes real guest reads and discards late JSON without Web I/O', { timeout: 5000 }, async t => {
  const h = fixture(t);
  const guest = h.setGuest(), entered = deferred(), reply = deferred();
  t.after(() => { reply.resolve(json({ id: 99 })); });
  assert.equal(JSON.parse((await h.bridge.getJson('/latest.json')).data).id, 8);
  h.control.reply = () => { entered.resolve(); return reply.promise; };
  const pending = h.bridge.getJson('/latest.json');
  await entered.promise;
  assert.deepEqual(h.wire.map(row => [row.method, row.url]), [
    ['GET', 'https://linux.do/latest.json'], ['GET', 'https://linux.do/latest.json']
  ]);
  assert.ok(h.wire.every(row => row.headers.Cookie === undefined && row.headers['User-Api-Key'] === undefined));
  h.bridge.setPublicClient(undefined);
  reply.resolve(json({ id: 99 }));
  assert.equal((await pending).error?.failureKind, 'local_abort');
  assert.equal((await guest.getJson('/latest.json')).error?.failureKind, 'local_abort');
  assert.equal(h.wire.length, 2, 'disposed guest cannot dispatch a replacement read');
  assert.equal(h.lookups.length, 2);
  assert.deepEqual(h.web, []);
});

test('suspension stops the native stream, foreground cannot resume until explicit session recovery', t => {
  const { bridge, stream, operations, web } = fixture(t);
  bridge.setNativeRealtime(stream('A'));
  bridge.startMessageBus();
  bridge.suspendMessageBus();
  bridge.startMessageBus();
  assert.equal(bridge.getMessageBusClientId(), '');
  bridge.resumeMessageBus();
  bridge.startMessageBus();
  assert.equal(bridge.getMessageBusClientId(), 'A-id');
  assert.deepEqual(operations, [['A', 'start'], ['A', 'stop'], ['A', 'start']]);
  assert.deepEqual(web, []);
});

test('rebinding same stream stops previous run so ready ID does not leak between grants', t => {
  const { bridge, stream, operations, web } = fixture(t);
  const realtime = stream('A');
  bridge.setNativeRealtime(realtime);
  bridge.startMessageBus();
  bridge.setNativeRealtime(realtime);
  assert.equal(bridge.getMessageBusClientId(), '');
  bridge.startMessageBus();
  assert.equal(bridge.getMessageBusClientId(), 'A-id');
  assert.deepEqual(operations, [['A', 'start'], ['A', 'stop'], ['A', 'start']]);
  assert.deepEqual(web, []);
});
