import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, readEts, method, lower } from './helpers/arkui-vm.mjs';

const endpoint = 'https://dns.test/query?profile=one';
const failureMessage = '解析结果不可达，可能受网络或 DNS 影响';
function fixture(patch = {}) {
  const calls = [], lookups = [], timers = [];
  let now = 0, disposed = 0;
  const control = { addresses: ['192.0.2.42', '2001:db8::42'], code: 200, headers: {}, matched: true, ...patch };
  class DohResolver {
    async resolve(url, host) {
      lookups.push([url, host]); now += 17;
      if (control.lookupError) throw control.lookupError;
      if (control.lookup) return control.lookup();
      return control.addresses;
    }
    dispose() { disposed++; }
  }
  const rcp = {
    Request: class { constructor(url, method, headers) { Object.assign(this, { url, method, headers }); } },
    createSession({ requestConfiguration: config }) {
      const call = { config, closed: 0 }; calls.push(call);
      return {
        close() { call.closed++; },
        async fetch(request) {
          call.request = request;
          // Model SDK rule invocation rather than assuming that configuring a rule means it was used.
          if (control.matched) call.addresses = config.dns.dnsRules('linux.do', 443);
          now += 29;
          if (control.connectError) throw control.connectError;
          if (control.connect) return control.connect();
          return { statusCode: control.code, headers: control.headers, timeInfo: { connectTimeMs: 11 } };
        }
      };
    }
  };
  const fakeSetTimeout = (callback, ms) => { const id = timers.length; timers.push({ callback, ms }); return id; };
  const fakeClearTimeout = id => { if (timers[id]) timers[id].cleared = true; };
  const f = uiFixture({ rcp, DohResolver, Date: { now: () => now },
    Log: { i() {} }, setTimeout: control.fakeTimers ? fakeSetTimeout : setTimeout,
    clearTimeout: control.fakeTimers ? fakeClearTimeout : clearTimeout });
  f.load('services/topic/PublicPageValidator');
  f.load('services/network/PublicDnsPolicy');
  f.load('services/network/DohSpeedTester');
  return { ...f, calls, lookups, timers, control, tester: f.run('DohSpeedTester'), disposed: () => disposed,
    expire() { const timer = timers.find(timer => !timer.cleared); assert.ok(timer); now += timer.ms; timer.callback(); } };
}

test('a resolved IP is not success until TLS + HTTP succeeds through the selected DNS rule', async () => {
  const f = fixture();
  const result = await f.tester.test(endpoint);
  assert.equal(result.ok, true);
  assert.equal(result.dnsMs, 17);
  assert.equal(result.latencyMs, 46);
  assert.equal(result.connectMs, 11);
  assert.equal(result.totalMs, 46);
  assert.match(result.message, /HTTPS 可达.*HTTP 200/);
  assert.match(result.message, /未验证话题可读/);
  assert.deepEqual(f.lookups, [[endpoint, 'linux.do']]);
  assert.equal(f.calls.length, 1);
  const { request, config, addresses, closed } = f.calls[0];
  assert.equal(request.url, 'https://linux.do/');
  assert.equal(request.method, 'HEAD');
  assert.deepEqual(Object.keys(request.headers).sort(), ['Accept', 'Cache-Control']);
  assert.equal(config.security.remoteValidation, 'system');
  assert.equal(config.proxy, 'no-proxy');
  assert.equal(config.transfer.autoRedirect, false);
  for (const ms of Object.values(config.transfer.timeout)) assert.ok(ms >= 3000 && ms <= 4000);
  assert.equal(config.dns.happyEyeballOnDnsRule, true);
  assert.deepEqual(Array.from(addresses), ['192.0.2.42', '2001:db8::42']);
  assert.deepEqual(Array.from(config.dns.dnsRules('evil.test', 443)), []);
  assert.deepEqual(Array.from(config.dns.dnsRules('linux.do', 80)), []);
  assert.equal(closed, 1);
  assert.equal(f.disposed(), 1);
});

test('an explicit Cloudflare challenge is transport reachable and never claims readable topics', async () => {
  const f = fixture({ code: 403, headers: { 'CF-Mitigated': [' Challenge '] } });
  const result = await f.tester.test(endpoint);
  assert.equal(result.ok, true);
  assert.equal(result.status, 403);
  assert.equal(result.challenge, true);
  assert.match(result.message, /HTTPS 可达.*HTTP 403.*Cloudflare 验证/);
  assert.match(result.message, /未验证话题可读/);
});

test('edge headers alone or ambiguous mitigation are not evidence of a challenge', async () => {
  for (const extra of [{}, { 'cf-mitigated': 'other' }, { 'cf-mitigated': ['challenge', 'other'] }]) {
    const f = fixture({ code: 403, headers: { 'cf-ray': 'sensitive', server: 'cloudflare', ...extra } });
    const result = await f.tester.test(endpoint);
    assert.equal(result.ok, true); assert.notEqual(result.challenge, true);
    assert.match(result.message, /HTTP 403.*拒绝访问.*未验证话题可读/);
    assert.doesNotMatch(result.message, /Cloudflare|sensitive|other/);
  }
});

test('other HTTP responses, including redirects, prove only transport and do not follow a new target', async () => {
  for (const code of [301, 403, 404, 503]) {
    const f = fixture({ code }); const result = await f.tester.test(endpoint);
    assert.equal(result.ok, true, String(code));
    assert.match(result.message, new RegExp(`HTTP ${code}`));
    assert.match(result.message, /未验证话题可读/);
    assert.equal(f.calls.length, 1);
  }
});

test('DNS rule bypass cannot turn a system-DNS response into selected-resolver success', async () => {
  const f = fixture({ matched: false });
  const result = await f.tester.test(endpoint);
  assert.equal(result.ok, false);
  assert.equal(result.latencyMs, -1);
  assert.match(result.message, /未使用所选解析结果/);
  assert.equal(f.calls[0].closed, 1);
});

test('TLS failure, reset, timeout and invalid HTTP status fail without accusing an IP of pollution', async () => {
  for (const patch of [{ connectError: { code: 1007900060 } }, { connectError: { code: 1007900056 } },
    { connectError: { code: 1007900028 } }, { code: 0 }, { code: undefined }]) {
    const f = fixture(patch); const result = await f.tester.test(endpoint);
    assert.equal(result.ok, false);
    assert.equal(result.latencyMs, -1);
    assert.equal(result.message, failureMessage);
    assert.equal(f.calls[0].closed, 1);
    assert.equal(f.disposed(), 1);
  }
});

test('a hung SDK lookup or HEAD is bounded even if its Promise ignores close/dispose', async () => {
  for (const stage of ['lookup', 'connect']) {
    let complete;
    const deferred = new Promise(resolve => { complete = resolve; });
    const f = fixture({ fakeTimers: true, [stage]: () => deferred });
    const pending = f.tester.test(endpoint);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(f.calls.length, stage === 'lookup' ? 0 : 1);
    f.expire();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.message, stage === 'lookup' ? /DoH 解析超时/ : /HTTPS 连接超时/);
    assert.equal(result.totalMs, stage === 'lookup' ? 3517 : 3546);
    assert.equal(f.disposed(), 1);
    if (stage === 'connect') assert.equal(f.calls[0].closed, 1);
    complete(stage === 'lookup' ? ['192.0.2.42'] : { statusCode: 200, headers: {} });
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(f.calls.length, stage === 'lookup' ? 0 : 1, 'late SDK completion cannot dispatch another request');
  }
});

test('no validated DNS answers or DNS failure sends no HEAD and invalid endpoints send no DNS either', async () => {
  for (const patch of [{ addresses: [] }, { lookupError: new Error('private endpoint data') }]) {
    const f = fixture(patch); const result = await f.tester.test(endpoint);
    assert.equal(result.ok, false);
    assert.equal(result.message, 'DoH 解析失败或无有效地址');
    assert.equal(f.calls.length, 0);
    assert.equal(f.disposed(), 1);
  }
  const f = fixture(); const result = await f.tester.test('http://unsafe.test/');
  assert.equal(result.ok, false); assert.equal(result.message, '地址无效');
  assert.equal(f.lookups.length, 0); assert.equal(f.calls.length, 0);
});

test('settings render the full transport explanation alongside a reachable badge and DNS/connect/total timing', () => {
  const source = readEts('views/pages/DohSettingsPage');
  const f = uiFixture({ CARD_PADDING: 12, DohManager: { displayName: server => server.name },
    validDohEndpoint: () => true });
  f.context.Circle = f.component('Circle');
  const methods = ['ServerRow', 'LatencyBadge', 'badgeLabel', 'badgeColor', 'latencyColor', 'testMessage'].map(name => method(source, name)).join('\n');
  const Page = f.run(lower(`const RowTestState = { IDLE: 0, TESTING: 1, OK: 2, FAIL: 3 };
    function dohHostLabel() { return 'dns.test'; }
    class Page { accent = { color: 'accent' }; isSelected() { return false; }
      ${methods}
    }; Page`));
  const page = new Page();
  const result = { ok: true, latencyMs: 90, dnsMs: 20, connectMs: 30, totalMs: 90,
    message: 'HTTPS 可达 · HTTP 200 · 未验证话题可读' };
  page.ServerRow({ server: { id: 'old', name: '现有预设', url: endpoint, builtin: true }, state: 2,
    latencyMs: 90, message: page.testMessage(result) });
  const texts = f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]);
  assert.ok(texts.includes('可达 90ms'));
  assert.ok(texts.some(text => /DNS 20ms · 连接 30ms · 总计 90ms/.test(text) && /HTTP 200.*未验证话题可读/.test(text)));
});

test('settings disclose honest preset guidance and strict proxy route', () => {
  const source = readEts('views/pages/DohSettingsPage');
  assert.match(source, /Text\(row.message\)/);
  assert.match(source, /row\.message/);
  assert.match(source, /系统 HTTP 代理/);
  assert.match(source, /TUN/);
  assert.match(source, /Cloudflare/);
  assert.doesNotMatch(source, /下方测速只测域名解析/);
  assert.match(source, /预设名称不代表可用性/);
});


test('caller cancellation promptly releases DNS or HEAD even if the SDK never settles', async () => {
  for (const stage of ['lookup', 'connect']) {
    const f = fixture({ fakeTimers: true, [stage]: () => new Promise(() => {}) });
    const job = {}; const pending = f.tester.test(endpoint, job);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(typeof job.cancel, 'function');
    job.cancel(); const result = await pending;
    assert.equal(result.ok, false); assert.equal(f.disposed(), 1); assert.ok(f.timers.every(timer => timer.cleared));
    assert.equal(f.calls.length, stage === 'lookup' ? 0 : 1);
    if (stage === 'connect') assert.equal(f.calls[0].closed, 1);
  }
});
