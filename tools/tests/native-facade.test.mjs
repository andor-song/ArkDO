import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, invoke, json, deferred } from './helpers/native-account-network.mjs';

// A reintroduced executor, a missing route guard, or a readiness check that
// trusts a stale grant must break these real-facade/native-wire observations.
const operations = [
  { api: 'getJson', path: '/latest.json' },
  { api: 'postForm', path: '/posts', body: 'raw=hello' },
  { api: 'postJson', path: '/posts', body: '{"raw":"hello"}' },
  { api: 'putJson', path: '/posts/7' },
  { api: 'putForm', path: '/polls/vote', body: 'post_id=7' },
  { api: 'deleteForm', path: '/posts/7', body: '' }
];

for (const call of operations) {
  test(`unbound native facade ${call.api} fails immediately without DNS, wire or script`, async () => {
    const h = fixture({ bind: false });
    const result = await invoke(h.bridge, call);
    assert.equal(result.success, false);
    assert.equal(result.error?.failureKind, 'host_not_ready');
    assert.equal(h.bridge.canFetch(), false);
    assert.equal(h.lookups.length + h.wire.length + h.web.length, 0);
  });
}

test('unbound multipart never queues for a hidden document or submits a write', async () => {
  const h = fixture({ bind: false });
  const result = await h.bridge.uploadImage('AA==', 'image.png', 'image/png');
  assert.equal(result.success, false);
  assert.equal(result.error?.failureKind, 'host_not_ready');
  assert.equal(h.lookups.length + h.wire.length + h.web.length, 0);
});

for (const call of [
  { api: 'getJson', path: '/bookmarks.json' },
  { api: 'getJson', path: '/u/alice/preferences.json' },
  { api: 'postForm', path: '/unmapped', body: 'secret=body' },
  { api: 'postJson', path: '/t/7.json', body: '{}' },
  { api: 'putJson', path: '/bookmarks/7.json' },
  { api: 'putForm', path: '/notifications.json', body: 'id=7' },
  { api: 'deleteForm', path: '/t/7.json', body: '' }
]) {
  test(`unknown native pair ${call.api} ${call.path} is rejected rather than sent to Web`, async () => {
    const h = fixture();
    const result = await invoke(h.bridge, call);
    assert.equal(result.success, false);
    assert.equal(result.error?.failureKind, 'local_abort');
    assert.equal(h.lookups.length + h.wire.length + h.web.length, 0);
  });
}

test('native-only facade exposes no controller, script executor, proxy, host lifecycle or Credit backdoor', () => {
  const h = fixture();
  for (const name of ['attachController', 'setExecutor', 'createJavaScriptProxy', 'markHostReloading',
    'markHostLoadIssued', 'markHostReady', 'forceHostReady', 'getHostGeneration', 'setHostReloadHandler',
    'invalidateHostDocument', 'reloadHost', 'getJsonWithHeaders', 'requestRedEnvelope',
    'getCreditSession', 'requestCreditHistory']) {
    assert.equal(typeof h.bridge[name], 'undefined', `${name} must not retain a hidden-Web path`);
  }
});

for (const change of ['site', 'inactive', 'session', 'epoch']) {
  test(`canFetch and dispatch reject a ${change} native scope before any I/O`, async () => {
    const h = fixture();
    assert.equal(h.bridge.canFetch(), true);
    if (change === 'site') h.site.isLinuxDo = false;
    if (change === 'inactive') h.state.active = false;
    if (change === 'session') h.state.version++;
    if (change === 'epoch') h.site.epoch++;
    assert.equal(h.bridge.canFetch(), false);
    assert.equal((await h.bridge.getJson('/latest.json')).success, false);
    assert.equal(h.lookups.length + h.wire.length + h.web.length, 0);
  });
}

test('native readiness checks current authority even if its owner changes without a scope increment', () => {
  const h = fixture({ bind: false });
  let owns = true;
  h.bridge.setNativeAccountReads({ captureAuthority: () => ({ owns: () => owns,
    subscribeRevoked: () => () => {} }) });
  assert.equal(h.bridge.canFetch(), true);
  owns = false;
  assert.equal(h.bridge.canFetch(), false);
});

test('guest native reads require the active fixed site and never leak after it is disabled', async () => {
  const h = fixture();
  h.setGuest();
  assert.equal((await h.bridge.getJson('/latest.json')).success, true);
  assert.equal(h.wire.length, 1);
  h.state.active = false;
  assert.equal(h.bridge.canFetch(), false);
  const result = await h.bridge.getJson('/latest.json');
  assert.equal(result.success, false);
  assert.equal(result.error?.failureKind, 'no_active_site');
  assert.equal(h.wire.length, 1);
  assert.equal(h.lookups.length, 1);
  assert.deepEqual(h.web, []);
});

test('native challenge and a dispatched write are never replayed on the retired Web channel', async () => {
  const h = fixture(), held = deferred(), entered = deferred();
  h.control.reply = () => { entered.resolve(); return held.promise; };
  const pending = h.bridge.postForm('/posts', 'raw=one');
  await entered.promise;
  held.resolve(json({ errors: ['challenge'] }, 403, { 'cf-mitigated': 'challenge' }));
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.error?.requiresChallenge, true);
  assert.deepEqual(h.wire.map(row => row.method), ['GET', 'POST']);
  assert.deepEqual(h.web, []);
});
