import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const properties = (address = '192.0.2.2', reverse = false) => ({ interfaceName: 'wlan0', domains: '', mtu: 1500,
  linkAddresses: (reverse ? ['2001:db8::2', address] : [address, '2001:db8::2']).map(address => ({ address: { address }, prefixLength: 24 })),
  dnses: [], routes: [{ interface: 'wlan0', destination: { address: { address: '0.0.0.0' }, prefixLength: 0 },
    gateway: { address: '192.0.2.1' }, hasGateway: true, isDefaultRoute: true }] });
function fixture() {
  const listeners = new Map(), siteListeners = new Set(), watches = [], proxyCallbacks = [];
  let defaultId = 7, link = properties(), proxy = { host: '', port: 0, exclusionList: [] }, unregisters = 0, proxyUnsubscribes = 0;
  const site = { epoch: 1, baseUrl: 'https://linux.do', isCurrentEpoch(epoch) { return epoch === this.epoch; },
    subscribe(listener) { siteListeners.add(listener); return () => siteListeners.delete(listener); } };
  const sessionListeners = new Set();
  const f = uiFixture({ CurrentSite: site,
    SessionEventBus: { subscribe(listener) { sessionListeners.add(listener); return () => sessionListeners.delete(listener); } }, commonEventManager: {
    Support: { COMMON_EVENT_HTTP_PROXY_CHANGE: 'usual.event.HTTP_PROXY_CHANGE' },
    createSubscriberSync(info) { assert.equal(info.events[0], 'usual.event.HTTP_PROXY_CHANGE'); return {}; },
    subscribe(_subscriber, callback) { proxyCallbacks.push(callback); },
    unsubscribe(_subscriber, callback) { proxyUnsubscribes++; callback(); }
  }, connection: {
    createNetConnection() { const events = new Map(); watches.push(events); return {
      on(event, callback) { events.set(event, callback); listeners.set(event, callback); },
      register(callback) { callback(); }, unregister(callback) { unregisters++; callback(); }
    }; },
    getDefaultNetSync: () => {
      if (defaultId === undefined) throw new Error('default route temporarily unknown');
      return { netId: defaultId };
    }, getConnectionPropertiesSync: () => link,
    getDefaultHttpProxy: async () => proxy
  } });
  f.load('services/network/DohResolver'); f.load('services/network/RcpSessionPool');
  f.load('services/network/NativeClearanceContext'); f.load('services/network/NativeNetworkLifecycle');
  const c = f.run('NativeClearanceContext'), life = f.run('NativeNetworkLifecycle');
  return { c, life, sessionListeners, generations: () => [f.run('DohResolver.configurationGeneration()'), f.run('RcpSessionPool.generation()')], watches, siteListeners, proxyCallbacks, proxyUnsubscribes: () => proxyUnsubscribes, unregisters: () => unregisters,
    accept() { assert.equal(c.accept({ ...c.ticket(), value: 'clearance', userAgent: 'Web UA' }), true); },
    emit: (event, payload) => listeners.get(event)?.(payload),
    network(id) { defaultId = id; }, link(value) { link = value; }, proxy(value) { proxy = value; } };
}

for (const event of ['netAvailable', 'netCapabilitiesChange', 'netUnavailable']) {
  test(`first ${event} after failed startup lookup retires unbound proof and connections exactly once`, async () => {
    const f = fixture(); f.network(undefined);
    const release = f.life.acquire();
    try {
      await flush(); f.accept();
      const before = f.generations(), ticket = f.c.ticket();
      const id = event === 'netUnavailable' ? 0 : 8;
      f.network(id); f.emit(event, { netId: id });
      assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
      assert.equal(f.c.accept({ ...ticket, value: 'stale', userAgent: 'UA' }), false);
      assert.deepEqual(f.generations(), before.map(n => n + 1));
      const generation = f.c.generation();
      f.emit(event, { netId: id });
      assert.equal(f.c.generation(), generation);
      assert.deepEqual(f.generations(), before.map(n => n + 1));
    } finally { release(); }
  });
}

test('watcher is shared by both abilities and release is idempotent', async () => {
  const f = fixture(), releaseA = f.life.acquire(), releaseB = f.life.acquire(); await flush();
  assert.equal(f.watches.length, 1); assert.equal(f.siteListeners.size, 1); assert.equal(f.proxyCallbacks.length, 1);
  f.accept(); releaseA(); releaseA();
  assert.equal(f.unregisters(), 0); assert.match(f.c.apply('https://linux.do', {}).Cookie, /clearance/);
  releaseB(); assert.equal(f.unregisters(), 1); assert.equal(f.siteListeners.size, 0); assert.equal(f.proxyUnsubscribes(), 1);
  assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
  f.life.acquire()(); assert.equal(f.watches.length, 2); assert.equal(f.unregisters(), 2);
});

test('login invalidation observers belong to one network ticket and can detach or resubscribe', async () => {
  const f = fixture(), release = f.life.acquire(); await flush();
  const calls = [], before = f.c.ticket();
  const off = f.c.onTicketInvalidated(() => calls.push('cancelled'));
  f.c.onTicketInvalidated(() => { throw new Error('disposed page'); });
  f.c.onTicketInvalidated(() => {
    calls.push(f.c.ticket().networkEpoch);
    f.c.onTicketInvalidated(() => calls.push('next'));
  });
  off(); off(); f.accept();
  f.emit('netAvailable', { netId: 7 });
  assert.deepEqual(calls, []);
  f.emit('netLost', { netId: 7 });
  assert.deepEqual(calls, [before.networkEpoch + 1]);
  f.emit('netAvailable', { netId: 8 });
  release();
  assert.deepEqual(calls, [before.networkEpoch + 1, 'next']);
});

test('routine availability, capability and equal link callbacks preserve accepted clearance', async () => {
  const f = fixture(), release = f.life.acquire(); await flush(); f.accept();
  const generation = f.c.generation();
  f.emit('netAvailable', { netId: 7 }); f.emit('netCapabilitiesChange', { netHandle: { netId: 7 } });
  f.emit('netConnectionPropertiesChange', { netHandle: { netId: 7 }, connectionProperties: properties('192.0.2.2', true) });
  await flush();
  assert.equal(f.c.generation(), generation); assert.match(f.c.apply('https://linux.do', {}).Cookie, /clearance/);
  release();
});

test('default loss and switch invalidate tickets while unrelated loss is ignored', async () => {
  const f = fixture(), release = f.life.acquire(); await flush(); f.accept();
  const ticket = f.c.ticket(); f.emit('netLost', { netId: 99 });
  assert.match(f.c.apply('https://linux.do', {}).Cookie, /clearance/);
  f.emit('netLost', { netId: 7 }); assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(f.c.accept({ ...ticket, value: 'stale', userAgent: 'UA' }), false);
  f.network(8); f.emit('netAvailable', { netId: 8 }); await flush(); f.accept();
  f.network(9); f.emit('netAvailable', { netId: 9 });
  assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
  release();
});

test('real link and proxy changes clear context; late callbacks after release cannot touch a new owner', async () => {
  const f = fixture(), release = f.life.acquire(); await flush(); f.accept();
  f.emit('netConnectionPropertiesChange', { netHandle: { netId: 7 }, connectionProperties: properties('192.0.2.9') });
  assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined); await flush(); f.accept();
  f.proxy({ host: 'proxy.example', port: 8080, exclusionList: [] });
  f.emit('netConnectionPropertiesChange', { netHandle: { netId: 7 }, connectionProperties: properties('192.0.2.9') });
  await flush(); assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
  const old = f.watches[0]; release(); const releaseB = f.life.acquire(); await flush(); f.accept();
  old.get('netLost')({ netId: 7 }); assert.match(f.c.apply('https://linux.do', {}).Cookie, /clearance/);
  [...f.siteListeners][0](); assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
  releaseB();
});

test('EntryAbility and PublicReaderAbility acquire on creation and release on destruction', () => {
  for (const ability of ['EntryAbility', 'PublicReaderAbility']) {
    const source = readEts('entryability/' + ability);
    assert.match(source, /import.*NativeNetworkLifecycle/);
    assert.match(method(source, 'onCreate'), /NativeNetworkLifecycle\.acquire\(/);
    assert.match(method(source, 'onDestroy'), /releaseNetworkWatch\?\.\(/);
  }
});
test('system proxy event immediately invalidates captures and is detached with the last ability', async () => {
  const f = fixture(), release = f.life.acquire(); await flush(); f.accept();
  const ticket = f.c.ticket(), oldCallback = f.proxyCallbacks[0];
  f.proxy({ host: 'system-proxy.example', port: 8080, exclusionList: [] });
  assert.equal(typeof oldCallback, 'function'); oldCallback(undefined, { event: 'usual.event.HTTP_PROXY_CHANGE' });
  assert.equal(f.c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(f.c.accept({ ...ticket, value: 'stale', userAgent: 'UA' }), false);
  release(); const releaseB = f.life.acquire(); await flush(); f.accept();
  oldCallback(undefined, { event: 'usual.event.HTTP_PROXY_CHANGE' });
  assert.match(f.c.apply('https://linux.do', {}).Cookie, /clearance/);
  releaseB(); assert.equal(f.proxyUnsubscribes(), 2);
});

test('network, site and account changes retire both DNS and routed sessions, duplicate notifications do not', async () => {
  const f = fixture(), release = f.life.acquire(); await flush();
  const before = f.generations(); f.emit('netAvailable', { netId: 7 }); f.emit('netLost', { netId: 99 });
  f.emit('netConnectionPropertiesChange', { netHandle: { netId: 7 }, connectionProperties: properties('192.0.2.2', true) });
  assert.deepEqual(f.generations(), before);
  const check = action => { const old = f.generations(); action(); assert.deepEqual(f.generations(), old.map(n => n + 1)); };
  check(() => f.emit('netLost', { netId: 7 })); check(() => f.emit('netAvailable', { netId: 8 }));
  check(() => f.emit('netConnectionPropertiesChange', { netHandle: { netId: 8 }, connectionProperties: properties('192.0.2.3') }));
  check(() => [...f.siteListeners][0]()); check(() => [...f.sessionListeners][0](2));
  release(); assert.equal(f.sessionListeners.size, 0);
});
