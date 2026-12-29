import test from 'node:test';
import assert from 'node:assert/strict';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const endpoint = 'https://dns.test/query';
const strict = { endpoint };
const addresses = { 1: [192, 0, 2, 42], 28: [32, 1, 13, 184, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 42] };
const ip4 = '192.0.2.42';
const ip6 = '2001:db8:0:0:0:0:0:2a';
const latest = '{"topic_list":{"topics":[]}}';
const pixel = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0);

function record(owner, type, data, ttl = 60) {
  return [...owner, 0, type, 0, 1, 0, 0, 0, ttl, 0, data.length, ...data];
}

function wireResponse(query, answers, extra = []) {
  const bytes = Uint8Array.from([...query, ...answers.flat(), ...extra.flat()]);
  bytes[2] = 0x81; bytes[3] = 0x80; bytes[7] = answers.length; bytes[11] = extra.length;
  return bytes;
}

function answer(query) {
  const type = query.at(-3);
  assert.ok(addresses[type], `unexpected record type ${type}`);
  return wireResponse(query, [record([0xc0, 12], type, addresses[type])]);
}

function fixture() {
  let now = 1000;
  const dnsRequests = [], appRequests = [], probes = [];
  const settings = { dns: strict, answer, age: '0', cache: '', wait: undefined, application: undefined };
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 'array' }, createHttp: () => {
    const probe = { destroyed: 0 };
    return {
    enableAutoCookie: value => assert.equal(value, false),
    async request(target, options) {
      if (settings.probe && !target.startsWith(`${endpoint}?dns=`)) {
        Object.assign(probe, { target, options });
        probes.push(probe);
        return settings.probe(target);
      }
      assert.ok(target.startsWith(`${endpoint}?dns=`), `unexpected NetworkKit request ${target}`);
      const query = Buffer.from(new URL(target).searchParams.get('dns'), 'base64url');
      assert.equal(options.maxRedirects, 0);
      assert.equal(options.usingCache, false);
      assert.equal(options.header.Accept, 'application/dns-message');
      dnsRequests.push(query);
      await settings.wait;
      return { responseCode: 200, header: { 'content-type': 'application/dns-message', age: settings.age,
        'cache-control': settings.cache }, result: settings.answer(query).buffer };
    }, destroy() { probe.destroyed++; }
    };
  } };
  const rcp = {
    Request: class { constructor(url, verb, headers) { Object.assign(this, { url, verb, headers }); } },
    createSession({ requestConfiguration: configuration }) {
      return { async fetch(request) {
        const row = { ...request, configuration, closed: 0 };
        this.row = row;
        appRequests.push(row);
        const host = new URL(request.url).hostname;
        row.addresses = configuration.dns.dnsRules(host, 443);
        return settings.application ? settings.application(row) : (() => {
          const image = host === 'cdn.ldstatic.com';
          const body = image ? pixel : new TextEncoder().encode(latest);
          configuration.tracing.httpEventsHandler.onDataReceive(body.buffer);
          return { statusCode: 200, headers: { 'content-type': [image ? 'image/png' : 'application/json'] } };
        })();
      }, close() { if (this.row) this.row.closed++; } };
    }
  };
  const util = {
    Type: {}, Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } },
    TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) }
  };
  const image = { createImageSource: () => ({ async getImageInfo() { return { size: { width: 2, height: 2 } }; },
    async release() {} }) };
  const f = uiFixture({ http, rcp, util, image, ArrayBuffer, Uint8Array, DataView, Date: { now: () => now },
    LINUX_DO_HOST: 'linux.do', AppConstants: { BASE_URL: 'https://linux.do' } });
  const modules = ['topic/PublicPageValidator', 'topic/PublicMedia', 'network/NetworkTypes', 'network/NetworkResults',
    'network/PublicForumPath', 'network/PublicDnsPolicy', 'network/DnsWire', 'network/DohResolver', 'network/StrictDohRequest',
    'network/PublicJsonRequest', 'topic/PublicImageLoader', 'network/NativeForumClient', 'diagnostics/NativeConnectionProbe'];
  for (const file of modules) f.load(`services/${file}`);
  const client = new (f.run('NativeForumClient'))(() => settings.dns);
  return { f, client, dnsRequests, appRequests, probes, settings, advance: ms => { now += ms; } };
}

const probeUrls = ['https://linux.do/latest.json', 'https://cdn.ldstatic.com/',
  'https://credit.linux.do/', 'https://connect.linux.do/'];
const bodyOf = value => new TextEncoder().encode(value).buffer;

test('manual probe measures the four fixed origins anonymously and reports status without response contents', async () => {
  for (const dns of ['', endpoint, strict]) {
    const { f, settings, probes, appRequests } = fixture();
    const reply = url => (url === probeUrls[0] ? {
      status: 200, headers: { 'Set-Cookie': 'secret-cookie' }, body: bodyOf('secret-page')
    } : {
      status: 403, headers: { 'CF-Mitigated': 'challenge', Location: 'https://secret.example/' }, body: bodyOf('secret-cf')
    });
    settings.probe = url => {
      const { status, headers, body } = reply(url);
      return { responseCode: status, header: headers, result: body,
        performanceTiming: { dnsTiming: 20, tcpTiming: 30, tlsTiming: 75 } };
    };
    settings.application = ({ url }) => {
      const { status, headers, body } = reply(url);
      return { statusCode: status, headers, body, timeInfo: { connectTimeMs: 10, tlsHandshakeTimeMs: 55 } };
    };
    const report = await new (f.run('NativeConnectionProbe'))().run(dns);
    assert.deepEqual((dns ? appRequests.map(r => r.url) : probes.map(p => p.target)), probeUrls);
    assert.match(report, /TLS 45ms/);
    assert.match(report, /HTTP 200.*响应不是话题列表/);
    assert.match(report, /HTTP 403.*Cloudflare 验证/);
    assert.doesNotMatch(report, /secret/);
    for (const { options, destroyed } of probes) {
      assert.equal(options.maxRedirects, 0);
      assert.equal(options.dnsOverHttps, undefined);
      assert.deepEqual(Object.keys(options.header), ['Accept']);
      assert.equal(destroyed, 1);
    }
    for (const row of appRequests) {
      assert.equal(row.configuration.transfer.autoRedirect, false);
      assert.deepEqual(Object.keys(row.headers), ['Accept']);
    }
  }
});

test('switching DNS cancels the manual probe and discards its old report without fetching more sites', async () => {
  const { f, settings, probes } = fixture();
  const source = readEts('views/pages/DohSettingsPage');
  Object.assign(f.context, { DohProfiles: { publicReadDns: () => settings.dns }, CARD_GAP: 8, CARD_PADDING: 12 });
  const page = f.run(`new class { ${['NativeProbeCard', 'runNativeProbe', 'resetForumCheck']
    .map(name => lower(method(source, name))).join('\n')} }()`);
  Object.assign(page, { accent: {}, hostContext: () => ({}) });
  page.NativeProbeCard();
  assert.equal(f.nodes.find(n => n.name === 'Button').args[0], '诊断原生网络（调试）');
  assert.equal(probes.length, 0);

  settings.dns = '';
  let finish;
  settings.probe = () => new Promise(resolve => { finish = resolve; });
  const old = page.runNativeProbe();
  await page.runNativeProbe();
  assert.equal(probes.length, 1);
  page.resetForumCheck();
  assert.equal(probes[0].destroyed, 1);

  const valid = { responseCode: 200, header: { 'content-type': 'application/json' }, result: bodyOf(latest) };
  settings.dns = endpoint;
  settings.application = () => ({ statusCode: 200, headers: valid.header, body: valid.result });
  await page.runNativeProbe();
  finish({ ...valid, responseCode: 400 });
  await old;
  assert.match(page.probeResult, /自动.*DoH/);
  assert.match(page.probeResult, /公开话题可读/);
  assert.doesNotMatch(page.probeResult, /HTTP 400/);
  assert.equal(probes.length, 1);
  assert.equal(probes[0].destroyed, 1);
});

test('strict public reads preserve TLS hostname, use only resolved IPs, and cache across requests up to DNS TTL minus Age', async () => {
  const { client, settings, dnsRequests, appRequests, advance } = fixture();
  settings.age = '30';
  const [topics, metadata] = await Promise.all([client.getJson('/latest.json'), client.getJson('/site.json')]);
  assert.equal(topics.data, latest);
  assert.equal(metadata.success, true);
  assert.deepEqual(dnsRequests.map(q => q.at(-3)), [1, 28]);
  for (const row of appRequests) {
    assert.match(row.url, /^https:\/\/linux\.do\//);
    assert.deepEqual([...row.addresses], [ip4, ip6]);
    assert.equal(row.configuration.dns.happyEyeballOnDnsRule, true);
    assert.equal(row.configuration.security.remoteValidation, 'system');
    assert.equal(row.configuration.proxy, 'no-proxy');
    assert.equal(row.configuration.transfer.autoRedirect, false);
    assert.deepEqual(Object.keys(row.headers), ['Accept']);
    assert.equal(row.closed, 1);
  }
  advance(29999); await client.getJson('/latest.json'); assert.equal(dnsRequests.length, 2);
  advance(1); await client.getJson('/latest.json'); assert.equal(dnsRequests.length, 4);
});

test('a strict media request resolves its CDN separately using the same policy', async () => {
  const { client, dnsRequests, appRequests } = fixture();
  await client.getJson('/latest.json');
  const shared = await client.images.shareBytes('https://cdn.ldstatic.com/original/path/photo.png');
  assert.deepEqual(new Uint8Array(shared), pixel);
  assert.equal(appRequests[1].url, 'https://cdn.ldstatic.com/original/path/photo.png');
  assert.deepEqual([...appRequests[1].addresses], [ip4, ip6]);
  assert.equal(dnsRequests.length, 4);
});

test('malformed or unrelated DNS answers produce an actionable failure without sending to the site', async () => {
  const invalid = [q => { const b = answer(q); b[3] |= 3; return b; },
    q => { const b = answer(q); b[14] ^= 1; return b; },
    q => answer(q).slice(0, -1),
    q => wireResponse(q, [record([1, 120, 0], q.at(-3), addresses[q.at(-3)])]),
    q => wireResponse(q, [], [record([0xc0, 12], q.at(-3), addresses[q.at(-3)])])];
  for (const response of invalid) {
    const { client, settings, appRequests } = fixture();
    settings.answer = response;
    const result = await client.getJson('/latest.json');
    assert.equal(result.success, false);
    assert.equal(result.error.suggestNetworkSettings, true);
    assert.match(result.error.userReason, /DoH/);
    assert.equal(appRequests.length, 0);
  }
});

test('CNAME uses only its target records and never caches longer than the alias', async () => {
  const { client, settings, dnsRequests, appRequests, advance } = fixture();
  const name = [3, 99, 100, 110, 0];
  settings.answer = q => wireResponse(q, [record(name, q.at(-3), addresses[q.at(-3)]), record([0xc0, 12], 5, name, 2)]);
  assert.equal((await client.getJson('/latest.json')).success, true);
  assert.deepEqual([...appRequests[0].addresses], [ip4, ip6]);
  advance(2000); await client.getJson('/latest.json'); assert.equal(dnsRequests.length, 4);
  settings.cache = 'no-store'; advance(2000);
  await client.getJson('/latest.json'); await client.getJson('/latest.json'); assert.equal(dnsRequests.length, 8);
});

test('settings changes and cancellation during DoH prevent a destination request', async () => {
  for (const invalidate of [(client) => client.dispose(), (_client, settings) => { settings.dns = ''; }]) {
    const { client, settings, dnsRequests, appRequests } = fixture();
    const gate = Promise.withResolvers(); settings.wait = gate.promise;
    const task = client.getJson('/latest.json');
    assert.equal(dnsRequests.length, 2);
    invalidate(client, settings); gate.resolve();
    assert.equal((await task).success, false); assert.equal(appRequests.length, 0);
  }
});

test('the strict HTTP response is bounded and TLS failures never fall back', async () => {
  const { client, settings, appRequests } = fixture();
  settings.application = row => {
    row.configuration.tracing.httpEventsHandler.onDataReceive(new ArrayBuffer(5 * 1024 * 1024 + 1));
    return { statusCode: 200, headers: { 'content-type': 'application/json' } };
  };
  assert.match((await client.getJson('/latest.json')).error.userReason, /内容过大/);
  settings.application = () => { throw { code: 1007900060, message: 'internal detail' }; };
  const result = await client.getJson('/latest.json');
  assert.match(result.error.userReason, /证书/);
  assert.doesNotMatch(JSON.stringify(result), /internal detail/);
  assert.equal(appRequests.length, 2);
});


test('native guest responses distinguish Cloudflare verification from access denial and permit retry', async () => {
  for (const dns of ['', strict]) {
    const { client, settings } = fixture();
    settings.dns = dns;
    for (const [mitigation, expected] of [['challenge', /Cloudflare.*验证/], ['', /未允许访客/]]) {
      const headers = { 'CF-Mitigated': mitigation, 'Content-Type': 'text/html' };
      const body = bodyOf('internal challenge response');
      settings.application = () => ({ statusCode: 403, headers, body });
      settings.probe = () => ({ responseCode: 403, header: headers, result: 'internal challenge response' });
      const result = await client.getJson('/latest.json');
      assert.equal(result.success, false);
      assert.equal(result.statusCode, 403);
      assert.equal(result.error.requiresChallenge, false);
      assert.equal(result.error.code, mitigation ? 'challenge_required' : 'unexpected_response');
      assert.match(result.error.userReason, expected);
      assert.doesNotMatch(JSON.stringify(result), /internal challenge response/);
    }
  }
});


test('automatic mode prefers DoH and only uses system DNS when DoH returns no addresses', async () => {
  const { client, settings, dnsRequests, appRequests, probes, advance } = fixture();
  settings.dns = endpoint;
  settings.probe = () => ({ responseCode: 200, header: { 'content-type': 'application/json' }, result: latest });
  assert.ok((await client.getJson('/latest.json')).success);
  assert.equal(dnsRequests.length, 2);
  assert.deepEqual([...appRequests[0].addresses], [ip4, ip6]);
  assert.equal(probes.length, 0);

  settings.application = () => { throw { code: 1007900035 }; };
  assert.match((await client.getJson('/latest.json')).error.userReason, /TLS/);
  assert.equal(probes.length, 0);

  advance(60000);
  settings.answer = query => wireResponse(query, []);
  assert.ok((await client.getJson('/latest.json')).success);
  assert.equal(dnsRequests.length, 4);
  assert.equal(appRequests.length, 2);
  assert.equal(probes[0].target, probeUrls[0]);
  assert.equal(probes[0].options.dnsOverHttps, undefined);
});

test('cancelling automatic mode during resolution prevents system fallback', async () => {
  const { client, settings, probes, appRequests } = fixture();
  const gate = Promise.withResolvers();
  settings.dns = endpoint;
  settings.answer = query => wireResponse(query, []);
  settings.probe = () => { assert.fail('system fallback after cancellation'); };
  settings.wait = gate.promise;
  const task = client.getJson('/latest.json');
  client.dispose(); gate.resolve();
  assert.equal((await task).success, false);
  assert.equal(probes.length + appRequests.length, 0);
});
