import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const url = 'https://dns.test/query?profile=one';
function fixture(mutate = () => {}) {
  const calls = [], connections = []; let now = 0;
  const http = { RequestMethod: { GET: 'GET', POST: 'POST' }, HttpDataType: { ARRAY_BUFFER: 1 }, createHttp() {
    const record = { destroyed: 0 }; calls.push(record);
    return {
      enableAutoCookie(value) { record.cookie = value; },
      async request(target, options) {
        Object.assign(record, { target, options });
        const query = options.method === 'POST' ? Buffer.from(options.extraData) :
          Buffer.from(new URL(target).searchParams.get('dns'), 'base64url');
        const type = query.readUInt16BE(query.length - 4);
        const address = type === 1 ? [192, 0, 2, 1] : [32, 1, 13, 184, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        const bytes = Uint8Array.from([...query, 0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, address.length, ...address]);
        bytes[2] = 0x81; bytes[3] = 0x80; bytes[7] = 1;
        const result = { responseCode: 200, header: { 'Content-Type': 'application/dns-message' }, result: bytes.buffer };
        now += 9; mutate(result, bytes, calls.length, type, record); return result;
      },
      destroy() { record.destroyed++; }
    };
  } };
  const rcp = { Request: class { constructor(url, method) { Object.assign(this, { url, method }); } },
    createSession({ requestConfiguration: config }) {
      const call = { config, closed: 0 }; connections.push(call);
      return { close() { call.closed++; }, async fetch(request) {
        call.request = request; call.addresses = config.dns.dnsRules('linux.do', 443); now += 20;
        return { statusCode: 200, headers: {} };
      } };
    }
  };
  const f = uiFixture({ http, rcp, ArrayBuffer, Log: { i() {} }, Date: { now: () => now },
    util: { Type: {}, Base64Helper: class { encodeToStringSync(b) { return Buffer.from(b).toString('base64'); } } } });
  for (const module of ['topic/PublicPageValidator', 'network/DnsWire', 'network/PublicDnsPolicy',
    'network/PublicReadTask', 'network/DohResolver', 'network/DohSpeedTester']) f.load(`services/${module}`);
  return { tester: f.run('DohSpeedTester'), resolver: f.run('new DohResolver()'), calls, connections };
}

test('two-stage speed test uses validated A and AAAA wire replies, then a bounded HEAD with no cookies or proxy', async () => {
  const { tester, calls, connections } = fixture(); const result = await tester.test(url);
  assert.equal(result.ok, true); assert.equal(result.latencyMs, 38); assert.equal(calls.length, 2);
  for (const { target, options, cookie, destroyed } of calls) {
    assert.equal(cookie, false); assert.equal(destroyed, 1); assert.equal(options.maxRedirects, 0);
    assert.equal(options.usingProxy, false);
    assert.equal(options.usingCache, false); assert.ok(options.maxLimit > 0 && options.maxLimit <= 65536);
    assert.ok(target.startsWith(url + '&dns='));
  }
  assert.equal(connections.length, 1); assert.equal(connections[0].request.method, 'HEAD');
  assert.deepEqual(Array.from(connections[0].addresses), ['192.0.2.1', '2001:db8:0:0:0:0:0:1']);
  assert.equal(connections[0].closed, 1);
});

test('one failing address family does not hide the other validated family', async () => {
  for (const failingType of [1, 28]) {
    const f = fixture((reply, _, __, type) => { if (type === failingType) reply.responseCode = 503; });
    assert.equal((await f.tester.test(url)).ok, true);
    assert.equal(f.connections[0].addresses.length, 1);
  }
});

test('a GET-only restriction can use one RFC8484 POST fallback before probing the target', async () => {
  const f = fixture((reply, _, __, ___, record) => { if (record.options.method === 'GET') reply.responseCode = 405; });
  assert.equal((await f.tester.test(url)).ok, true);
  assert.equal(f.calls.length, 4);
  for (const call of f.calls.filter(call => call.options.method === 'POST')) {
    assert.equal(call.target, url);
    assert.equal(call.options.header['Content-Type'], 'application/dns-message');
    assert.equal(Object.prototype.toString.call(call.options.extraData), '[object ArrayBuffer]');
  }
  assert.equal(f.connections.length, 1);
});

test('HTML, wrong question or ID, failed, truncated and address-less DNS answers never dispatch HEAD', async () => {
  for (const mutate of [r => r.header['Content-Type'] = 'text/html', r => r.result = new ArrayBuffer(12),
    (_, b) => b[0]++, (_, b) => b[2] = 1, (_, b) => b[2] |= 2, (_, b) => b[3] |= 3,
    (_, b) => b[5]++, (_, b) => b[7] = 0, (_, b) => b[7] = 2, (_, b) => b[14]++,
    r => r.result = r.result.slice(0, -1)]) {
    const { tester, connections } = fixture(mutate);
    const result = await tester.test(url);
    assert.equal(result.ok, false, String(mutate)); assert.equal(result.latencyMs, -1);
    assert.equal(result.message, 'DoH 解析失败或无有效地址'); assert.equal(connections.length, 0);
  }
});

test('an address unrelated to the DNS question cannot make the resolver appear reachable', async () => {
  const f = fixture((_, bytes) => { bytes[27] = 18; });
  assert.equal((await f.tester.test(url)).ok, false); assert.equal(f.connections.length, 0);
});


test('repeated speed tests neither reuse nor overwrite a business DNS answer', async () => {
  let last = 1;
  const f = fixture((reply, bytes) => { bytes[bytes.length - 1] = last; });
  const warm = await f.resolver.resolve(url, 'linux.do');
  for (last of [2, 3]) {
    const result = await f.tester.test(url); assert.equal(result.ok, true);
    assert.equal(f.connections.at(-1).addresses[0], `192.0.2.${last}`);
    assert.equal(f.connections.at(-1).config.transfer.connectionReusePolicy, 'forbidden');
  }
  assert.deepEqual([...(await f.resolver.resolve(url, 'linux.do'))], [...warm]); assert.equal(f.calls.length, 6);
});
