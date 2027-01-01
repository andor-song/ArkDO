import assert from 'node:assert/strict';
import test from 'node:test';
import { json } from './helpers/native-root-account.mjs';
import { nativeRootRuntime } from './helpers/native-root-runtime.mjs';

const origin = 'https://linux.do';
const options = { notifyChallenge: false, referrer: 'https://linux.do/my/preferences/notifications' };
const registration = { subId: 'synthetic-subscription', endpoint: 'https://relay.example.test/push',
  p256dh: 'synthetic-public-key', auth: 'synthetic-auth' };
// Hand-derived production form payloads, not computed with the subject's builders.
const routes = [
  { operation: 'subscribe', path: '/push_notifications/subscribe',
    body: 'subscription%5Bendpoint%5D=https%3A%2F%2Frelay.example.test%2Fpush&subscription%5Bkeys%5D%5Bp256dh%5D=synthetic-public-key&subscription%5Bkeys%5D%5Bauth%5D=synthetic-auth&send_confirmation=false' },
  { operation: 'unsubscribe', path: '/push_notifications/unsubscribe',
    body: 'subscription%5Bendpoint%5D=https%3A%2F%2Frelay.example.test%2Fpush' }
];

async function fixture(t, snapshot) {
  const f = snapshot === null ? await nativeRootRuntime(t, true, null) : await nativeRootRuntime(t);
  const sdk = [], lookups = [];
  // Observe only the existing SDK/DNS doubles. Root/session/vault/grant/Bridge,
  // NativeRcpClient and NativeRcpTransport all retain their production methods.
  const create = f.context.rcp.createSession;
  f.context.rcp.createSession = input => {
    const handle = create(input), fetch = handle.fetch;
    handle.fetch = request => {
      sdk.push({ request, configuration: request.configuration ?? input.requestConfiguration, handle });
      return fetch.call(handle, request);
    };
    return handle;
  };
  const Resolver = f.context.DohResolver;
  f.context.DohResolver = class extends Resolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); return super.resolve(endpoint, host); }
  };
  const reply = f.config.nativeReply;
  f.config.nativeReply = request => {
    if (request.url === origin + '/session/csrf.json') return json({ csrf: 'synthetic-csrf' });
    if (routes.some(route => request.url === origin + route.path)) return json({ success: 'OK' });
    return reply(request);
  };
  t.after(() => {
    assert.deepEqual(f.web, [], 'push must not touch a hidden Web API');
    assert.equal(f.effects.webInit, 0);
    assert.equal(f.effects.cookieReads, 0, 'saved native activation does not import browser cookies');
    assert.equal(f.effects.cookieProbes, 0);
    assert.deepEqual(f.effects.legacyAuth, []);
  });
  await f.start();
  return Object.assign(f, { sdk, lookups });
}

function verifiedOwner(f) {
  const owner = f.context.NativeAccountContext.get();
  assert.equal(owner?.accountId, '104');
  assert.equal(owner?.username, 'alice');
  assert.equal(owner?.owns(), true);
  assert.equal(f.page.currentUser.id, 104);
  assert.equal(f.bridge.canFetch(), true);
  return owner;
}

function assertWire(f, before, route, disposed = false) {
  const rows = f.sdk.slice(before);
  assert.deepEqual(rows.map(row => [row.request.verb, row.request.url]), [
    ['GET', 'https://linux.do/session/csrf.json'], ['POST', origin + route.path]
  ], `${route.operation} must use native CSRF and exactly one forum POST`);
  for (const { request, configuration, handle } of rows) {
    assert.equal(request.headers.Cookie, '_t=saved-native');
    assert.equal(request.headers['User-Api-Key'], undefined);
    assert.equal(configuration.proxy, 'no-proxy');
    assert.equal(configuration.transfer.autoRedirect, false);
    assert.equal(configuration.security.remoteValidation, 'system');
    assert.deepEqual(Array.from(configuration.dns.dnsRules('linux.do', 443)), ['192.0.2.42']);
    assert.deepEqual(Array.from(configuration.dns.dnsRules('foreign.example', 443)), []);
    assert.deepEqual(Array.from(configuration.dns.dnsRules('linux.do', 80)), []);
    assert.equal(handle, rows[0].handle, 'CSRF and write share one routed session');
    assert.equal(handle.closed, disposed, 'the session closes on logout, not request completion');
  }
  const request = rows[1].request;
  assert.equal(request.body, route.body);
  assert.equal(request.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(request.headers['X-CSRF-Token'], 'synthetic-csrf');
  assert.equal(request.headers.Origin, 'https://linux.do');
  assert.equal(request.headers.Referer, 'https://linux.do/my/preferences/notifications');
  assert.deepEqual(f.lookups.slice(-2), [
    ['https://dns.test/dns-query', 'linux.do'], ['https://dns.test/dns-query', 'linux.do']
  ]);
}

// Removing either exact POST pair must break real native dispatch, not merely a
// predicate assertion. These valid Bridge-contract requests isolate route policy.
for (const route of routes) {
  test(`verified native Root dispatches exact push ${route.operation} once with native credentials and CSRF`, async t => {
    const f = await fixture(t);
    const owner = verifiedOwner(f), before = f.sdk.length;
    const result = await f.bridge.postForm(route.path, route.body, options);
    t.diagnostic(JSON.stringify({ operation: route.operation, verifiedOwner: owner.accountId,
      allowlisted: f.context.isNativeAccountRead(route.path, 'POST'), result,
      sdkRequests: f.sdk.slice(before).map(row => [row.request.verb, row.request.url]) }));
    assert.equal(result.success, true, `${route.operation} must not be locally rejected for a verified owner`);
    assert.equal(result.data, '{"success":"OK"}');
    assertWire(f, before, route);
    assert.equal(owner.owns(), true);
  });
}

// The consumer's own referrer and form builders must work unchanged. No wrapper
// normalizes its options or substitutes a successful Bridge/service result.
for (const route of routes) {
  test(`real PushSubscriptionService ${route.operation} reaches the verified native SDK route`, async t => {
    const f = await fixture(t);
    const owner = verifiedOwner(f), before = f.sdk.length, relay = [];
    f.load('services/push/PushSubscriptionService', ['PushSubscriptionService']);
    const service = new f.context.PushSubscriptionService(f.bridge,
      { async getToken() { return 'synthetic-device-token'; } }, {
        async ensure(token, user, existingSubId) {
          relay.push(['ensure', token, user.userId, user.username, existingSubId]);
          return { ...registration };
        },
        async disable(value, user) { relay.push(['disable', value.subId, user.userId, user.username]); },
        async sendTest() { assert.fail('sendTest is unrelated to subscription routing'); }
      });
    const user = { userId: 104, username: 'alice' };
    const result = route.operation === 'subscribe' ? await service.enable(user) : await service.disable(registration, user);
    assert.deepEqual(relay, route.operation === 'subscribe'
      ? [['ensure', 'synthetic-device-token', 104, 'alice', undefined]]
      : [['disable', 'synthetic-subscription', 104, 'alice']]);
    t.diagnostic(JSON.stringify({ operation: route.operation, verifiedOwner: owner.accountId,
      owns: owner.owns(), allowlisted: f.context.isNativeAccountRead(route.path, 'POST'), result,
      sdkRequests: f.sdk.slice(before).map(row => [row.request.verb, row.request.url]) }));
    // disable intentionally tolerates forum failure after relay cleanup. Its
    // success alone therefore cannot establish that native unsubscribe happened.
    assertWire(f, before, route);
    assert.equal(result.success, true);
  });
}

test('push route neighbors, malformed paths and foreign targets are rejected before DNS or SDK I/O', async t => {
  const f = await fixture(t);
  verifiedOwner(f);
  const before = f.sdk.length, dnsBefore = f.lookups.length;
  const paths = ['/push_notifications', '/push_notifications/subscriptions', '/push_notifications/subscribe.json',
    '/push_notifications/subscribe/', '/push_notifications/unsubscribe/all', '/push_notifications/unsubscribe.json',
    '/push_notifications//subscribe', '/push_notifications/../subscribe', '/push_notifications/%2e%2e/subscribe',
    '/push_notifications%2fsubscribe', '/push_notifications/%252fsubscribe', '/push_notifications/subscribe#fragment',
    '/push_notifications/subscribe?x=%0a', '/push_notifications/unsubscribe?x=%',
    'push_notifications/subscribe', 'https://linux.do/push_notifications/subscribe',
    'https://foreign.example/push_notifications/unsubscribe', '//foreign.example/push_notifications/subscribe'];
  for (const path of paths) {
    assert.equal(f.context.isNativeAccountRead(path, 'POST'), false, path);
    assert.equal((await f.bridge.postForm(path, routes[0].body, options)).error?.failureKind, 'local_abort', path);
  }
  assert.equal(f.sdk.length, before);
  assert.equal(f.lookups.length, dnsBefore);
});

test('push paths reject other Bridge verbs and ambiguous or unsupported predicate methods without SDK I/O', async t => {
  const f = await fixture(t);
  verifiedOwner(f);
  const before = f.sdk.length, dnsBefore = f.lookups.length;
  for (const { path } of routes) {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'post', ' POST', 'POST ', 'POST\r\n', 'POST,GET', '']) {
      assert.equal(f.context.isNativeAccountRead(path, method), false, `${method} ${path}`);
    }
    for (const invoke of [() => f.bridge.getJson(path, options), () => f.bridge.putJson(path, options),
      () => f.bridge.putForm(path, 'x=1', options), () => f.bridge.deleteForm(path, 'x=1', options)]) {
      assert.equal((await invoke()).error?.failureKind, 'local_abort', path);
    }
  }
  assert.equal(f.sdk.length, before);
  assert.equal(f.lookups.length, dnsBefore);
});

for (const state of ['guest', 'revoked']) {
  test(`${state} Root cannot dispatch either push POST through DNS, SDK or Web`, async t => {
    const f = await fixture(t, state === 'guest' ? null : undefined);
    const before = f.sdk.length, dnsBefore = f.lookups.length;
    if (state === 'revoked') {
      const owner = verifiedOwner(f);
      f.page.applyLoggedOut();
      await f.drain();
      assert.equal(owner.owns(), false);
    }
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    for (const route of routes) {
      const result = await f.bridge.postForm(route.path, route.body, options);
      assert.equal(result.success, false);
      assert.equal(result.error?.failureKind, 'local_abort');
    }
    assert.equal(f.sdk.length, before);
    assert.equal(f.lookups.length, dnsBefore);
  });
}

test('a timed-out native subscribe is never replayed through another request or Web', async t => {
  const f = await fixture(t);
  verifiedOwner(f);
  const before = f.sdk.length, reply = f.config.nativeReply, route = routes[0];
  f.config.nativeReply = request => {
    if (request.url === origin + route.path) throw Object.assign(new Error('possibly committed'), { code: 1007900028 });
    return reply(request);
  };
  const result = await f.bridge.postForm(route.path, route.body, options);
  await f.drain();
  assert.equal(result.success, false);
  assert.equal(result.error?.failureKind, 'timeout');
  assertWire(f, before, route);
});

test('logout cancels a held native unsubscribe and rejects its late successful SDK reply', async t => {
  const f = await fixture(t);
  const owner = verifiedOwner(f), before = f.sdk.length, reply = f.config.nativeReply, route = routes[1];
  let finish;
  f.config.nativeReply = request => request.url === origin + route.path
    ? new Promise(resolve => { finish = resolve; }) : reply(request);
  const pending = f.bridge.postForm(route.path, route.body, options);
  await f.drain();
  assert.deepEqual(f.sdk.slice(before).map(row => [row.request.verb, row.request.url]), [
    ['GET', 'https://linux.do/session/csrf.json'], ['POST', 'https://linux.do/push_notifications/unsubscribe']
  ]);
  const handle = f.sdk.at(-1).handle;
  assert.equal(handle.closed, false);
  f.page.applyLoggedOut();
  assert.equal(owner.owns(), false);
  assert.equal(handle.closed, true);
  assert.equal((await pending).error?.failureKind, 'local_abort');
  finish(json({ success: 'OK' }));
  await f.drain();
  assertWire(f, before, route, true);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
});
