import assert from 'node:assert/strict';
import test from 'node:test';
import { connectFixture, connectDeferred, connectSettle } from './helpers/native-connect-network.mjs';

// Hand-assembled RFC 1035 questions/answers, not produced by DnsWire or the SDK
// fixture serializer. The literal expected addresses below are independent.
const questionName = '07 63 6f 6e 6e 65 63 74 05 6c 69 6e 75 78 02 64 6f 00';
const packet = hex => Uint8Array.from(Buffer.from(hex.replace(/\s/g, ''), 'hex'));
const questions = {
  1: packet(`00 00 01 00 00 01 00 00 00 00 00 00 ${questionName} 00 01 00 01`),
  28: packet(`00 00 01 00 00 01 00 00 00 00 00 00 ${questionName} 00 1c 00 01`)
};
const answers = {
  1: packet(`00 00 81 80 00 01 00 01 00 00 00 00 ${questionName} 00 01 00 01
    c0 0c 00 01 00 01 00 00 00 3c 00 04 c0 00 02 2a`),
  28: packet(`00 00 81 80 00 01 00 01 00 00 00 00 ${questionName} 00 1c 00 01
    c0 0c 00 1c 00 01 00 00 00 3c 00 10 20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 2a`)
};
const addresses = ['192.0.2.42', '2001:db8:0:0:0:0:0:2a'];
const queryType = url => Buffer.from(new URL(url).searchParams.get('dns'), 'base64url').readUInt16BE(30);
const dnsReply = (url, overrides = {}) => ({ responseCode: 200,
  header: { 'Content-Type': 'application/dns-message; charset=binary' },
  cookies: '', resultType: 2, result: answers[queryType(url)].slice().buffer, ...overrides });
const bound = request => request.configuration.dns?.dnsRules('connect.linux.do', 443);
const emptyAnswer = url => {
  const bytes = questions[queryType(url)].slice(); bytes[2] = 0x81; bytes[3] = 0x80;
  return dnsReply(url, { result: bytes.buffer });
};
const changedAnswer = url => {
  const reply = dnsReply(url); new Uint8Array(reply.result)[reply.result.byteLength - 1] = 43;
  return reply;
};
async function start(t) {
  const f = await connectFixture(), client = f.makeClient();
  t.after(() => client.dispose()); f.control.dnsReply = url => dnsReply(url);
  return { f, client };
}
function destroyedOnce(f) {
  assert.equal(f.dnsRequests.length >= 2, true, 'real resolver must issue both SDK HTTP questions');
  assert.ok(f.dnsRequests.every(request => request.destroyed && request.destroyCount === 1),
    'every real resolver request must be destroyed exactly once');
}

// Breaks caught: bypassing dnsAnswer or accepting an unrelated DNS question
// would dispatch authenticated Connect HTTP instead of failing strict mode.
test('DoH rejects a mismatched question before strict Connect dispatch', async t => {
  const { f, client } = await start(t);
  f.control.dnsReply = url => {
    const reply = dnsReply(url); new Uint8Array(reply.result)[13] = 0x78;
    return reply;
  };
  const result = await client.readPage();
  assert.equal(result.success, false, 'unrelated DNS question must not authorize strict Connect dispatch');
  assert.equal(result.data, undefined); assert.equal(f.wire.length, 0); destroyedOnce(f);
});

// Breaks caught: dropping/reversing an address family, dispatching before both
// questions finish, or binding selected DNS to other hosts/ports.
test('DoH combines A then AAAA despite reversed SDK completion order', async t => {
  const { f, client } = await start(t), held = connectDeferred();
  f.control.dnsReply = async url => { if (queryType(url) === 1) await held.promise; return dnsReply(url); };
  const pending = client.readPage(); await connectSettle();
  assert.equal(f.dnsRequests.length, 2); assert.equal(f.wire.length, 0);
  held.resolve(); assert.equal((await pending).success, true);
  assert.deepEqual(bound(f.wire[0]), addresses);
  assert.deepEqual(f.wire[0].configuration.dns.dnsRules('linux.do', 443), []);
  assert.deepEqual(f.wire[0].configuration.dns.dnsRules('connect.linux.do', 80), []);
  destroyedOnce(f);
});

// Breaks caught: corrupt question/base64 serialization, losing an endpoint's
// query, or enabling ambient SDK cookies/cache/proxy/redirects.
test('DoH SDK requests carry exact wire questions with bounded cookie-free HTTP options', async t => {
  const { f, client } = await start(t);
  f.control.dns = { endpoint: 'https://dns.test/dns-query?profile=test' };
  assert.equal((await client.readPage()).success, true);
  assert.deepEqual(f.dnsRequests.map(request => request.type), [1, 28]);
  for (const request of f.dnsRequests) {
    const url = new URL(request.url);
    assert.equal(url.origin + url.pathname, 'https://dns.test/dns-query');
    assert.equal(url.searchParams.get('profile'), 'test');
    assert.equal(url.searchParams.get('dns'), Buffer.from(questions[request.type]).toString('base64url'));
    assert.equal(request.autoCookie, false);
    assert.deepEqual(request.options, { method: 'GET', header: { Accept: 'application/dns-message' },
      usingCache: false, usingProxy: false, maxRedirects: 0, maxLimit: 65535,
      connectTimeout: 4000, readTimeout: 5000, expectDataType: 2 });
  }
  destroyedOnce(f);
});

// Breaks caught: treating one family's failure as total failure, or using the
// wrong question type to parse an otherwise valid family.
for (const valid of [1, 28]) test(`DoH retains verified family ${valid} when the other reply is malformed`, async t => {
  const { f, client } = await start(t);
  f.control.dnsReply = url => dnsReply(url, queryType(url) === valid ? {} : { result: new ArrayBuffer(1) });
  assert.equal((await client.readPage()).success, true);
  assert.deepEqual(bound(f.wire[0]), valid === 1 ? ['192.0.2.42'] : ['2001:db8:0:0:0:0:0:2a']);
  destroyedOnce(f);
});

// Each row catches the named missing validation, rather than checking a mock's
// return value: no rejected response may reach authenticated RCP dispatch.
for (const [name, response] of [
  ['empty answers', emptyAnswer],
  ['truncated wire', url => dnsReply(url, { result: answers[queryType(url)].slice(0, -1).buffer })],
  ['transaction mismatch', url => {
    const reply = dnsReply(url); new Uint8Array(reply.result)[0] = 1; return reply;
  }],
  ['question family mismatch', url => {
    const reply = dnsReply(url); new Uint8Array(reply.result)[31] = queryType(url) === 1 ? 28 : 1; return reply;
  }],
  ['trailing DNS bytes', url => dnsReply(url, { result: Uint8Array.from([...answers[queryType(url)], 0]).buffer })],
  ['HTTP failure', url => dnsReply(url, { responseCode: 503 })],
  ['HTTP redirect', url => dnsReply(url, { responseCode: 302, header: {
    'content-type': 'application/dns-message', location: 'https://other.test/dns-query' } })],
  ['wrong MIME', url => dnsReply(url, { header: { 'content-type': 'application/json' } })],
  ['non-buffer result', url => dnsReply(url, { result: answers[queryType(url)].slice() })],
  ['SDK rejection', () => { throw new Error('controlled SDK failure'); }]
]) test(`DoH strict policy rejects ${name} and destroys SDK requests`, async t => {
  const { f, client } = await start(t); f.control.dnsReply = response;
  const result = await client.readPage();
  assert.equal(result.success, false); assert.equal(result.data, undefined);
  assert.equal(f.wire.length, 0); destroyedOnce(f);
});

// Breaks caught: deleting or not sharing the pending map creates duplicate DNS
// I/O; resolving early permits RCP before the validated answers exist.
test('DoH shares in-flight questions across concurrent Connect reads', async t => {
  const { f, client } = await start(t), held = connectDeferred();
  f.control.dnsReply = async url => { await held.promise; return dnsReply(url); };
  const first = client.readPage(), second = client.readPage(); await connectSettle();
  assert.equal(f.dnsRequests.length, 2); assert.equal(f.wire.length, 0);
  held.resolve(); assert.deepEqual((await Promise.all([first, second])).map(result => result.success), [true, true]);
  assert.deepEqual(f.wire.map(bound), [addresses, addresses]); destroyedOnce(f);
});

// Breaks caught: ignoring TTL, HTTP max-age/Age, or using <= at the expiry
// boundary reuses the previous address instead of asking the selected DoH.
for (const [name, headers, expiry] of [
  ['wire TTL', {}, 60000],
  ['HTTP max-age minus Age', { 'Cache-Control': 'public, max-age=4', Age: '1' }, 3000]
]) test(`DoH caches until the exact ${name} expiry then binds fresh addresses`, async t => {
  let now = 100000; t.mock.method(Date, 'now', () => now);
  const { f, client } = await start(t);
  f.control.dnsReply = url => { const reply = dnsReply(url); Object.assign(reply.header, headers); return reply; };
  assert.equal((await client.readPage()).success, true);
  now += expiry - 1; assert.equal((await client.readPage()).success, true);
  assert.equal(f.dnsRequests.length, 2); assert.deepEqual(bound(f.wire[1]), addresses);
  f.control.dnsReply = changedAnswer; now++;
  assert.equal((await client.readPage()).success, true); assert.equal(f.dnsRequests.length, 4);
  assert.deepEqual(bound(f.wire[2]), ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']); destroyedOnce(f);
});

// Breaks caught: retaining forbidden, already-aged or invalid-age responses.
for (const [name, headers] of [
  ['no-store', { 'cache-control': 'no-store' }], ['no-cache', { 'cache-control': 'no-cache' }],
  ['aged-out', { age: '60' }], ['invalid Age', { age: '-1' }]
]) test(`DoH does not cache ${name} responses`, async t => {
  const { f, client } = await start(t);
  f.control.dnsReply = url => { const reply = dnsReply(url); Object.assign(reply.header, headers); return reply; };
  assert.equal((await client.readPage()).success, true); f.control.dnsReply = changedAnswer;
  assert.equal((await client.readPage()).success, true); assert.equal(f.dnsRequests.length, 4);
  assert.deepEqual(bound(f.wire[1]), ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']); destroyedOnce(f);
});

// Breaks caught: negative caching or failing to clear settled pending entries
// prevents a subsequent valid answer from recovering strict dispatch.
test('DoH failures leave neither cached answers nor a stuck pending lookup', async t => {
  const { f, client } = await start(t); f.control.dnsReply = emptyAnswer;
  assert.equal((await client.readPage()).success, false); f.control.dnsReply = url => dnsReply(url);
  assert.equal((await client.readPage()).success, true);
  assert.equal(f.dnsRequests.length, 4); assert.deepEqual(bound(f.wire[0]), addresses); destroyedOnce(f);
});

// Breaks caught: omitting the endpoint from the cache key leaks answers across
// the user's selected resolver policies.
test('DoH cache does not reuse another selected endpoint answer', async t => {
  const { f, client } = await start(t); assert.equal((await client.readPage()).success, true);
  f.control.dns = { endpoint: 'https://second.test/dns-query' }; f.control.dnsReply = changedAnswer;
  assert.equal((await client.readPage()).success, true); assert.equal(f.dnsRequests.length, 4);
  assert.deepEqual(bound(f.wire[1]), ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']); destroyedOnce(f);
});

// Breaks caught: skipping resolver.dispose leaks live SDK requests; destroying
// twice or accepting a late SDK completion can revive cancelled dispatch.
test('Connect disposal destroys pending DoH requests without waiting for late SDK completion', async t => {
  const { f, client } = await start(t), held = connectDeferred();
  f.control.dnsReply = async url => { await held.promise; return dnsReply(url); };
  const pending = client.readPage(); await connectSettle();
  assert.equal(f.dnsRequests.length, 2); client.dispose();
  const result = await pending;
  assert.equal(result.success, false); assert.equal(result.data, undefined);
  assert.equal(f.wire.length, 0); destroyedOnce(f);
  assert.ok(f.dnsRequests.every(request => !request.completed));
  held.resolve(); await connectSettle();
  assert.ok(f.dnsRequests.every(request => request.completed)); destroyedOnce(f);
  assert.equal((await client.readPage()).success, false); assert.equal(f.dnsRequests.length, 2);
  assert.equal(f.wire.length, 0);
});

// Breaks caught: not destroying the old resolver or reviving it after a DNS
// ABA lets stale answers interfere with a replacement operation.
test('DNS policy invalidation destroys old requests while replacement uses a fresh resolver', async t => {
  const { f, client } = await start(t), held = connectDeferred(), original = f.control.dns;
  f.control.dnsReply = async url => { await held.promise; return dnsReply(url); };
  const stale = client.readPage(); await connectSettle();
  f.control.dns = ''; f.invalidate(); f.control.dns = original; f.invalidate();
  assert.equal((await stale).success, false); assert.equal(f.wire.length, 0); destroyedOnce(f);
  f.control.dnsReply = changedAnswer; assert.equal((await client.readPage()).success, true);
  held.resolve(); await connectSettle(); assert.equal(f.wire.length, 1);
  assert.deepEqual(bound(f.wire[0]), ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']); destroyedOnce(f);
});

// Breaks caught: treating AUTO like strict or replaying RCP after fallback.
test('AUTO falls back once after invalid wire while retaining system TLS and original HTTPS host', async t => {
  const { f, client } = await start(t);
  f.control.dns = 'https://dns.test/dns-query'; f.control.dnsReply = emptyAnswer;
  assert.equal((await client.readPage()).success, true); assert.equal(f.wire.length, 1);
  assert.equal(f.wire[0].url, 'https://connect.linux.do/');
  assert.equal(f.wire[0].configuration.dns, undefined);
  assert.equal(f.wire[0].configuration.security.remoteValidation, 'system'); destroyedOnce(f);
});

// Breaks caught: ignoring OFF or accepting an unavailable/unsafe DNS policy
// would dispatch SDK I/O in a branch that explicitly forbids it.
for (const [name, policy, success, dispatched] of [
  ['OFF', '', true, 1], ['unavailable', undefined, false, 0],
  ['insecure endpoint', { endpoint: 'http://dns.test/dns-query' }, false, 0],
  ['preloaded DNS query', { endpoint: 'https://dns.test/dns-query?dns=bad' }, false, 0]
]) test(`Connect ${name} policy does not issue DoH HTTP`, async t => {
  const { f, client } = await start(t); f.control.dns = policy;
  assert.equal((await client.readPage()).success, success);
  assert.equal(f.dnsRequests.length, 0); assert.equal(f.wire.length, dispatched);
});

// Characterizes the compatibility adapter through real wire decoding and
// binding: control.resolve is address input to an SDK server, not a resolver.
test('legacy address-array injection serializes both families through real DNS validation', async t => {
  const f = await connectFixture(), client = f.makeClient(); t.after(() => client.dispose());
  f.control.resolve = async () => ['2001:db8::2a', '192.0.2.42', '::ffff:192.0.2.43', '198.51.100.7'];
  assert.equal((await client.readPage()).success, true);
  assert.deepEqual(bound(f.wire[0]), ['192.0.2.42', '198.51.100.7',
    '2001:db8:0:0:0:0:0:2a', '0:0:0:0:0:ffff:c000:22b']); destroyedOnce(f);
});
