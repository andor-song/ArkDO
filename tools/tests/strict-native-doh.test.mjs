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
  const http = { RequestMethod: { GET: 'GET', HEAD: 'HEAD' }, HttpDataType: { ARRAY_BUFFER: 'array' }, createHttp: () => {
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
    }, destroy() { probe.destroyed++; settings.onDestroy?.(probe); }
    };
  } };
  const rcp = {
    Request: class { constructor(url, verb, headers) { Object.assign(this, { url, verb, headers }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const rows = new Map();
      return { async fetch(request) {
        const configuration = request.configuration ?? sessionConfiguration;
        const row = { ...request, configuration, closed: 0 };
        this.row = row; rows.set(request, row);
        appRequests.push(row);
        const host = new URL(request.url).hostname;
        row.addresses = configuration.dns.dnsRules(host, 443);
        return settings.application ? settings.application(row) : (() => {
          const image = host === 'cdn.ldstatic.com';
          const body = image ? pixel : new TextEncoder().encode(latest);
          configuration.tracing.httpEventsHandler.onDataReceive(body.buffer);
          return { statusCode: 200, headers: { 'content-type': [image ? 'image/png' : 'application/json'] } };
        })();
      }, cancel(request) { const row = rows.get(request); if (row) row.cancelled = (row.cancelled ?? 0) + 1; settings.onClose?.(); }, close() { for (const row of rows.values()) row.closed++; settings.onClose?.(); } };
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
  const modules = ['topic/PublicPageValidator', 'topic/PublicMedia', 'network/NetworkTypes', 'network/ChallengeDetector', 'network/NetworkResults',
    'network/PublicForumPath', 'network/PublicDnsPolicy', 'network/DnsWire', 'network/PublicReadTask', 'network/DohResolver', 'network/StrictDohRequest',
    'network/PublicJsonRequest', 'topic/PublicImageLoader', 'network/NativeForumClient', 'diagnostics/NativeConnectionProbe'];
  for (const file of modules) f.load(`services/${file}`);
  const client = new (f.run('NativeForumClient'))(() => settings.dns);
  return { f, client, dnsRequests, appRequests, probes, settings, advance: ms => { now += ms; } };
}

const probeUrls = ['https://linux.do/latest.json', 'https://cdn.ldstatic.com/',
  'https://credit.linux.do/', 'https://connect.linux.do/'];
const authorizationUrl = 'https://linux.do/user-api-key/new';
const bodyOf = value => new TextEncoder().encode(value).buffer;

test('manual probe measures the four fixed origins anonymously and reports status without response contents', async () => {
  for (const dns of ['', endpoint, strict]) {
    const { f, settings, probes, appRequests } = fixture();
    const reply = url => (url === authorizationUrl ? {
      status: 200, headers: { 'Auth-Api-Version': '4', 'Auth-Api-Device-Code': 'true' }, body: bodyOf('')
    } : url === probeUrls[0] ? {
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
      return { statusCode: status, headers, body, httpVersion: '2', timeInfo: { connectTimeMs: 10, tlsHandshakeTimeMs: 55 } };
    };
    const report = await new (f.run('NativeConnectionProbe'))().run(dns);
    assert.deepEqual((dns ? appRequests.map(r => r.url) : probes.map(p => p.target)), [...probeUrls, authorizationUrl]);
    assert.match(report, /TLS 45ms/);
    assert.match(report, /TCP 10ms/);
    assert.match(report, /HTTP 200.*响应不是话题列表/);
    assert.match(report, /HTTP 403.*Cloudflare 验证.*cf-mitigated: challenge/);
    assert.doesNotMatch(report, /secret/);
    assert.match(report, /User API Key[^\n]*\n[^\n]*\nHTTP 200.*API v4.*设备码/);
    if (dns) {
      assert.match(report, /A 1 \/ AAAA 1.*DNS 规则命中/);
      assert.match(report, /HTTP\/2/);
      assert.equal(appRequests.at(-1).verb, 'HEAD');
    } else {
      assert.equal(probes.at(-1).options.method, 'HEAD');
    }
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

test('probe reports TCP on a failed handshake and never infers User API Key support from HTML', async () => {
  const { f, settings } = fixture();
  settings.application = ({ url, configuration }) => {
    if (url === authorizationUrl) {
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: bodyOf('<html>Gateway</html>') };
    }
    configuration.tracing.httpEventsHandler.onTimeInfo({ connectTimeMs: 19, tlsHandshakeTimeMs: 0 });
    throw { code: 1007900035, message: 'secret trace' };
  };
  const report = await new (f.run('NativeConnectionProbe'))().run(strict);
  assert.match(report, /DNS 规则命中.*TCP 19ms.*TLS —[^\n]*\n连接错误 2300035/);
  assert.match(report, /HTTP 200.*无授权接口版本标志/);
  assert.doesNotMatch(report, /API v\d|secret trace|Gateway|192\.0\.2/);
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
    assert.equal(row.closed, 0);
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
      assert.equal(result.error.requiresChallenge, mitigation === 'challenge');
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

// NetworkKit destroy and RCP close can leave SDK promises unsettled. Never
// release the fake transport until after the UI-facing result is observed.
const tick = () => new Promise(resolve => setImmediate(resolve));
const beforeSdk = task => Promise.race([task, tick().then(() => 'still waiting')]);
for (const stage of ['dns', 'rcp', 'system', 'auto fallback']) {
  for (const subject of ['page', 'photo', 'diagnostic']) {
    test(`${subject}: disposal at ${stage} settles before non-cooperative SDK and ignores late data`, async t => {
      const { f, client, settings, dnsRequests, appRequests, probes } = fixture();
      const held = Promise.withResolvers(), probe = new (f.run('NativeConnectionProbe'))();
      settings.dns = stage === 'system' ? '' : stage === 'auto fallback' ? endpoint : strict;
      if (stage === 'auto fallback') settings.answer = query => wireResponse(query, []);
      if (stage === 'dns') settings.wait = held.promise;
      settings.probe = settings.application = () => held.promise;
      const task = subject === 'diagnostic' ? probe.run(settings.dns) : subject === 'photo' ?
        client.images.shareBytes('https://cdn.ldstatic.com/original/path/photo.png') : client.getJson('/latest.json');
      t.after(() => held.resolve({ statusCode: 200, responseCode: 200, headers: {}, header: {}, body: pixel.buffer, result: pixel.buffer }));
      await tick();
      assert.equal(dnsRequests.length, stage === 'system' ? 0 : 2);
      assert.equal(appRequests.length, stage === 'rcp' ? 1 : 0);
      assert.equal(probes.length, ['auto fallback', 'system'].includes(stage) ? 1 : 0);
      if (subject === 'diagnostic') probe.cancel(); else client.dispose();
      const result = await beforeSdk(task);
      assert.notEqual(result, 'still waiting', 'close must release the reader without an SDK callback');
      if (subject === 'page') assert.equal(result.error.failureKind, 'local_abort');
      else assert.equal(result, subject === 'diagnostic' ? '' : undefined);
      held.reject(Error('late SDK failure')); await tick();
      if (stage === 'dns') assert.equal(appRequests.length + probes.length, 0);
      assert.ok(probes.every(r => r.destroyed === 1)); assert.ok(appRequests.every(r => r.closed === 1 || r.cancelled === 1));
    });
  }
}

test('cancelling one reader during a shared lookup releases just that waiter and preserves the other reader', async () => {
  const { f, settings, dnsRequests, appRequests } = fixture();
  const resolver = new (f.run('DohResolver'))(), Read = f.run('PublicJsonRequest'), held = Promise.withResolvers();
  const a = new Read(() => strict, resolver), b = new Read(() => strict, resolver); settings.wait = held.promise;
  const old = a.read('/latest.json', body => body), other = b.read('/site.json', body => body);
  a.cancel(); const first = await beforeSdk(old);
  const replacement = a.read('/latest.json', body => body);
  held.resolve(); assert.ok((await other).success); assert.ok((await replacement).success);
  assert.equal(dnsRequests.length, 2); assert.equal(appRequests.length, 2);
  assert.equal(first.error?.failureKind, 'local_abort'); resolver.dispose();
});

test('resolver disposal releases both families even if destroy throws and no SDK promise completes', async t => {
  const { f, settings, dnsRequests } = fixture(), held = Promise.withResolvers();
  settings.wait = held.promise; t.after(() => held.resolve());
  let destroyed = 0; settings.onDestroy = () => { destroyed++; throw Error('already closing'); };
  const resolver = new (f.run('DohResolver'))(), task = resolver.resolve(endpoint, 'linux.do');
  assert.equal(dnsRequests.length, 2);
  assert.doesNotThrow(() => resolver.dispose()); resolver.dispose();
  assert.equal(destroyed, 2); assert.deepEqual([...await beforeSdk(task)], []);
});

for (const mode of ['rcp', 'system']) test(`${mode} cleanup errors cannot turn a successful read into a failure`, async () => {
  const { client, settings } = fixture();
  settings.dns = mode === 'system' ? '' : strict;
  settings.probe = () => ({ responseCode: 200, header: { 'content-type': 'application/json' }, result: latest });
  settings.onClose = settings.onDestroy = () => { throw Error('already closed'); };
  const result = await client.getJson('/latest.json');
  assert.equal(result.data, latest); assert.doesNotThrow(() => client.dispose());
});

for (const [reason, directive, delta] of [['clock rollback', '', -1000], ['conflicting max-age', 'max-age=60, max-age=0', 1],
  ['invalid max-age', 'max-age=invalid', 1], ['quoted max-age elapsed', 'public, max-age="1"', 1001]]) {
  test(`DoH does not reuse stale DNS after ${reason}`, async () => {
    const { client, settings, dnsRequests, advance } = fixture(); settings.cache = directive;
    assert.ok((await client.getJson('/latest.json')).success); advance(delta);
    assert.ok((await client.getJson('/latest.json')).success); assert.equal(dnsRequests.length, 4);
  });
}

test('strict guest resolver rejection keeps DoH-specific guidance and does not start a system request', async () => {
  const { client, f, probes, appRequests } = fixture();
  f.run(`DohResolver.prototype.resolve = async () => { throw Error('resolver-internal'); }`);
  const result = await client.getJson('/latest.json');
  assert.match(result.error.userReason, /严格 DoH/); assert.doesNotMatch(result.error.userReason, /resolver-internal/);
  assert.equal(probes.length + appRequests.length, 0);
});

test('AUTO probe reports the expired DoH budget, not a DNS answer with zero records', async () => {
  const { f, settings, advance, probes, appRequests, dnsRequests } = fixture();
  const timers = new Map(); let id = 0;
  f.context.setTimeout = (fn, delay) => { timers.set(++id, { fn, delay }); return id; };
  f.context.clearTimeout = key => timers.delete(key);
  settings.wait = new Promise(() => {});
  settings.probe = () => ({ responseCode: 200, header: { 'content-type': 'application/json' }, result: bodyOf(latest) });
  const task = new (f.run('NativeConnectionProbe'))().run(endpoint);
  for (let i = 0; i < 5; i++) {
    await tick(); assert.equal(timers.size, 1); assert.equal(probes.length, i);
    const [key, timer] = [...timers][0]; timers.delete(key);
    assert.equal(timer.delay, 2500); advance(timer.delay); timer.fn();
  }
  const report = await task;
  assert.equal(report.match(/DoH 2500ms 超时 · 系统 DNS/g)?.length, 5);
  assert.doesNotMatch(report, /A 0|AAAA 0/); assert.match(report, /公开话题可读/);
  assert.equal(dnsRequests.length, 10); assert.equal(appRequests.length, 0);
  assert.deepEqual(probes.map(p => p.target), [...probeUrls, authorizationUrl]);
  assert.equal(timers.size, 0);
});

for (const [mode, dns] of [['strict', strict], ['automatic', endpoint]]) {
  test(`${mode} probe: an aborted DoH lookup does not imply that a system lookup took place`, async () => {
    const { f, settings, probes, appRequests } = fixture();
    settings.probe = () => { throw Error('unexpected fallback'); };
    f.run(`DohResolver.prototype.resolve = async () => { throw Error('private detail'); }`);
    const report = await new (f.run('NativeConnectionProbe'))().run(dns);
    assert.equal(probes.length + appRequests.length, 0);
    assert.doesNotMatch(report, /系统 DNS|private detail|连接错误 -1|A 0/);
    assert.equal(report.match(/DoH 解析失败/g)?.length, 5);
  });
  test(`${mode} probe: empty DNS response distinguishes a real fallback from strict failure`, async () => {
    const { f, settings, probes, appRequests } = fixture();
    settings.answer = query => wireResponse(query, []);
    settings.probe = () => { throw { code: 2300006 }; };
    const report = await new (f.run('NativeConnectionProbe'))().run(dns);
    assert.equal(appRequests.length, 0); assert.equal(probes.length, dns === strict ? 0 : 5);
    assert.equal(report.match(/A 0 \/ AAAA 0/g)?.length, 5);
    if (dns === strict) {
      assert.doesNotMatch(report, /系统 DNS/); assert.equal(report.match(/DoH 解析失败/g)?.length, 5);
    } else {
      assert.equal(report.match(/系统 DNS/g)?.length, 5); assert.equal(report.match(/连接错误 2300006/g)?.length, 5);
    }
  });
}

test('an unexpected resolver exception is not a strict-mode failure in automatic mode', async () => {
  const { client, f, settings, probes, appRequests } = fixture();
  settings.dns = endpoint; settings.probe = () => { throw Error('unexpected fallback'); };
  f.run(`DohResolver.prototype.resolve = async () => { throw Error('private detail'); }`);
  const result = await client.getJson('/latest.json');
  assert.equal(probes.length + appRequests.length, 0);
  assert.equal(result.error.suggestNetworkSettings, true);
  assert.doesNotMatch(result.error.userReason, /严格|仅 DoH|private detail/);
  assert.match(result.error.userReason, /DoH/);
});

for (const mode of ['off', 'auto fallback', 'pinned']) test(`${mode}: an SDK error -1 is not a DoH lookup rejection`, async () => {
  const { f, settings, client } = fixture();
  settings.dns = mode === 'off' ? '' : mode === 'pinned' ? strict : endpoint;
  if (mode === 'auto fallback') settings.answer = query => wireResponse(query, []);
  settings.probe = settings.application = () => { throw { code: -1 }; };
  const result = await client.getJson('/latest.json');
  assert.doesNotMatch(result.error.userReason, /DoH/);
  const report = await new (f.run('NativeConnectionProbe'))().run(settings.dns);
  assert.doesNotMatch(report, /DoH 解析失败/);
  assert.equal(report.match(/连接错误 -1/g)?.length, 5);
});

for (const dns of ['', endpoint, strict]) test(`probe single flight and cleanup: ${JSON.stringify(dns)}`, async t => {
  const { f, settings, probes, appRequests } = fixture(), held = Promise.withResolvers();
  settings.application = settings.probe = () => held.promise; t.after(() => held.resolve());
  const probe = new (f.run('NativeConnectionProbe'))();
  const first = probe.run(dns), second = probe.run(dns); await tick();
  assert.equal(probes.length + appRequests.length, 1);
  assert.equal(await beforeSdk(second), '');
  probe.cancel(); assert.equal(await beforeSdk(first), '');
  assert.equal(await probe.run(undefined), '');
  assert.ok(probes.every(r => r.destroyed === 1)); assert.ok(appRequests.every(r => r.closed === 1 || r.cancelled === 1));
});


test('manual probe uses human clearance on exact forum targets and never exposes evidence in its report', async () => {
  const { f, settings, appRequests } = fixture();
  const context = f.run('NativeClearanceContext');
  assert.equal(context.accept({ ...context.ticket(), value: 'human-private-cookie', userAgent: 'ActualWebUA/26' }), true);
  settings.application = () => ({ statusCode: 403, headers: { 'cf-mitigated': 'challenge' }, body: bodyOf('secret') });
  const report = await new (f.run('NativeConnectionProbe'))().run(strict);
  for (const row of appRequests) {
    const forum = new URL(row.url).origin === 'https://linux.do';
    assert.equal(row.headers.Cookie, forum ? 'cf_clearance=human-private-cookie' : undefined);
    assert.equal(row.headers['User-Agent'], forum ? 'ActualWebUA/26' : undefined);
  }
  assert.match(report, /HTTP 403.*cf-mitigated: challenge/);
  assert.doesNotMatch(report, /human-private-cookie|ActualWebUA|secret/);
});

test('a network change during a diagnostic discards the stale report and stops subsequent probes', async () => {
  const { f, settings, appRequests } = fixture();
  const entered = Promise.withResolvers(), reply = Promise.withResolvers();
  settings.application = () => { entered.resolve(); return reply.promise; };
  const pending = new (f.run('NativeConnectionProbe'))().run(strict);
  await entered.promise;
  f.run('NativeClearanceContext.networkChanged()');
  reply.resolve({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: bodyOf(latest) });
  assert.equal(await pending, '');
  assert.equal(appRequests.length, 1);
});


test('anonymous probe reports absent or unexpected mitigation without reflecting raw header text', async () => {
  const { f, settings } = fixture();
  settings.probe = url => ({ responseCode: 403, header: url === authorizationUrl ? {} : { 'cf-mitigated': 'sensitive-data' }, result: bodyOf('') });
  const report = await new (f.run('NativeConnectionProbe'))().run('');
  assert.match(report, /HTTP 403.*cf-mitigated: 其他/);
  assert.match(report, /User API Key[^\n]*\n[^\n]*\nHTTP 403.*cf-mitigated: 未返回/);
  assert.doesNotMatch(report, /sensitive-data/);
});
