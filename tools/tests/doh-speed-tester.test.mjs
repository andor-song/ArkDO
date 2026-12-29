import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const url = 'https://dns.test/query?profile=one';
function fixture(mutate = () => {}) {
  const calls = []; let now = 0;
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 1 }, createHttp() {
    const record = { destroyed: 0 }; calls.push(record);
    return {
      enableAutoCookie(value) { record.cookie = value; },
      async request(target, options) {
        Object.assign(record, { target, options });
        const query = Buffer.from(new URL(target).searchParams.get('dns'), 'base64url');
        const bytes = Uint8Array.from([...query, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1]);
        bytes[2] = 0x81; bytes[3] = 0x80; bytes[7] = 1;
        const result = { responseCode: 200, header: { 'Content-Type': 'application/dns-message' }, result: bytes.buffer };
        now += [2, 14, 9][calls.length - 1]; mutate(result, bytes, calls.length); return result;
      },
      destroy() { record.destroyed++; }
    };
  } };
  const f = uiFixture({ http, AppConstants: { HOST: 'linux.do' }, ArrayBuffer, Log: { i() {} }, Date: { now: () => now },
    util: { Type: {}, Base64Helper: class { encodeToStringSync(b) { return Buffer.from(b).toString('base64'); } } } });
  f.load('services/topic/PublicPageValidator'); f.load('services/network/DohSpeedTester');
  return { tester: f.run('DohSpeedTester'), calls };
}

test('DNS measurement is cookie-free, uncached, bounded and uses warm samples where available', async () => {
  const { tester, calls } = fixture(); const result = await tester.test(url);
  assert.equal(result.ok, true); assert.equal(result.latencyMs, 9); assert.equal(calls.length, 3);
  for (const { target, options, cookie, destroyed } of calls) {
    assert.equal(cookie, false); assert.equal(destroyed, 1); assert.equal(options.maxRedirects, 0);
    assert.equal(options.usingCache, false); assert.ok(options.maxLimit > 0 && options.maxLimit <= 65536);
    assert.ok(target.startsWith(url + '&dns='));
  }
  const cold = fixture((res, _, n) => { if (n > 1) res.responseCode = 503; });
  assert.equal((await cold.tester.test(url)).latencyMs, 2);
});

test('HTML, wrong question or ID, failed, truncated and address-less DNS answers cannot show green latency', async () => {
  for (const mutate of [r => r.header['Content-Type'] = 'text/html', r => r.result = new ArrayBuffer(12),
    (_, b) => b[0]++, (_, b) => b[2] = 1, (_, b) => b[2] |= 2, (_, b) => b[3] |= 3,
    (_, b) => b[5]++, (_, b) => b[7] = 0, (_, b) => b[7] = 2, (_, b) => b[14]++, (_, b) => b[b.length - 13] = 5,
    (_, b) => b[b.length - 5] = 12, (_, b) => b[b.length - 15] = 255, r => r.result = r.result.slice(0, -1)]) {
    const { tester } = fixture(mutate);
    assert.equal((await tester.test(url)).ok, false, String(mutate));
  }
});
