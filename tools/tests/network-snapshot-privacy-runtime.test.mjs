import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

// Literal RFC1035 Linux.DO questions and answers, not created by production
// DnsWire. A substring "Answer" or an unrelated question is not a DNS result.
const name = '05 6c 69 6e 75 78 02 64 6f 00';
const packet = text => Uint8Array.from(Buffer.from(text.replace(/\s/g, ''), 'hex'));
const questions = {
  1: packet(`00 00 01 00 00 01 00 00 00 00 00 00 ${name} 00 01 00 01`),
  28: packet(`00 00 01 00 00 01 00 00 00 00 00 00 ${name} 00 1c 00 01`)
};
const answers = {
  1: packet(`00 00 81 80 00 01 00 01 00 00 00 00 ${name} 00 01 00 01
    c0 0c 00 01 00 01 00 00 00 3c 00 04 c0 00 02 2a`),
  28: packet(`00 00 81 80 00 01 00 01 00 00 00 00 ${name} 00 1c 00 01
    c0 0c 00 1c 00 01 00 00 00 3c 00 10 20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 2a`)
};

// A valid report timestamp contains the old short identity canary. Keep the
// clock deterministic so privacy assertions cannot depend on wall-clock luck.
class SnapshotClock extends Date {
  constructor() { super('2026-12-29T00:00:00.104Z'); }
  static now() { return Date.UTC(2026, 11, 29, 0, 0, 0, 104); }
}

function snapshotFixture({ url = 'https://doh.example/dns-query?api_key=DOH_QUERY_SECRET',
  requestFailure = false, enabled = true, mode = 'secure_only', dnsReply } = {}) {
  const logs = [], requests = [], probes = [], legacyReads = [];
  const state = { owned: true };
  const server = { id: 'custom-7', name: 'RESOLVER_NAME_SECRET', url, builtin: false };
  const prefs = new Map([['doh_enabled', enabled], ['doh_mode', mode], ['doh_active_id', server.id],
    ['doh_servers', JSON.stringify([server])]]);
  const context = vm.createContext({
    URL, setTimeout, clearTimeout, Date: SnapshotClock, JSON, Uint8Array, ArrayBuffer, DataView,
    AppConstants: { BASE_URL: 'https://linux.do' },
    preferences: { getPreferencesSync(_context, { name }) {
      if (name !== 'app_settings' || state.unavailable) throw new Error('PREF_OPEN_SECRET');
      return {
        getSync(key, fallback) {
          if (state.failOnce === key) {
            delete state.failOnce;
            throw new Error('PREF_READ_SECRET');
          }
          return prefs.has(key) ? prefs.get(key) : fallback;
        },
        putSync() { legacyReads.push('preference write'); }, flush() { legacyReads.push('preference flush'); }
      };
    } },
    WebSessionManager: { getCookiePresenceForUrl() { legacyReads.push('Web cookie'); return 'present'; } },
    AuthTokenStore: { async snapshot() {
      legacyReads.push('legacy token ledger');
      return { jarPresence: 'present', jarFingerprint: 'JAR_FINGERPRINT_SECRET',
        backupPresent: true, backupFingerprint: 'BACKUP_FINGERPRINT_SECRET',
        jarMarkedDead: false, backupMarkedDead: true, lastRejectedAt: 1798070400000,
        lastRejectedFingerprint: 'REJECTED_FINGERPRINT_SECRET', headerLength: 312 };
    } },
    util: { Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } },
      Type: { BASIC: 0 } },
    FileLogger: { tailLines: () => [
      '[ArkDO][Network] GET response status=503',
      '[ArkDO][NetSnapshot] collected JAR_FINGERPRINT_SECRET DOH_QUERY_SECRET',
      '[ArkDO][Body] PRIVATE_BODY', '[ArkDO][MessageBus] PRIVATE_BUS', 'unscoped PRIVATE_LOG'
    ] },
    Log: { i: value => logs.push(String(value)), e: value => logs.push(String(value)) },
    http: { RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 0, ARRAY_BUFFER: 2 },
      createHttp: () => {
        const probe = { destroyed: 0, autoCookie: undefined };
        probes.push(probe);
        return {
          enableAutoCookie(value) { probe.autoCookie = value; },
          async request(requestUrl, options) {
            requests.push(requestUrl); Object.assign(probe, { url: requestUrl, options,
              autoCookieAtRequest: probe.autoCookie });
            if (requestFailure) throw { message: `request failed: ${requestUrl} DOH_ERROR_SECRET`, url: requestUrl };
            const encoded = new URL(requestUrl).searchParams.get('dns');
            if (encoded) {
              const query = Buffer.from(encoded, 'base64url'), type = query.readUInt16BE(query.length - 4);
              return dnsReply ? dnsReply(type) : { responseCode: 200,
                header: { 'Content-Type': 'application/dns-message' }, result: answers[type].slice().buffer };
            }
            return { responseCode: 200, header: { 'content-type': 'application/json' }, result: '{"Answer":[]}' };
          },
          destroy() { probe.destroyed++; }
        };
      } }
  });
  for (const [path, names] of [
    ['services/network/PublicDnsPolicy', ['validDohEndpoint']],
    ['services/network/DohProfiles', ['DohProfiles', 'DohResolveMode', 'PREF_KEY_SERVERS', 'PREF_KEY_ACTIVE_ID',
      'PREF_KEY_ENABLED', 'PREF_KEY_MODE', 'DOH_EDGE_ID']],
    ['services/network/DohManager', ['DohManager']],
    ['services/session/NativeAccountContext', ['NativeAccountContext']],
    ['services/topic/PublicPageValidator', ['headerValue']],
    ['services/network/DnsWire', ['dnsQuery', 'dnsAnswer']],
    ['services/network/PublicReadTask', ['PublicReadTask']],
    ['services/network/DohResolver', ['DohResolver']],
    ['services/diagnostics/NetworkSnapshotService', ['NetworkSnapshotService']]
  ]) {
    const source = readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '');
    Object.assign(context, vm.runInContext(stripTypeScriptTypes(
      `(() => { ${source}; return { ${names.join(', ')} }; })()`, { mode: 'transform' }), context));
  }
  return { collect: () => context.NetworkSnapshotService.collect({}), logs, requests, probes, legacyReads, state,
    prefs, server, profiles: context.DohProfiles,
    grant() { return context.NativeAccountContext.publish(6789012345678901, 'PRIVATE_USERNAME', () => state.owned); } };
}

// Removing report redaction or reading the old ledger exposes these canaries.
test('network snapshot reports and logs contain no DoH query secret or authentication fingerprints', async () => {
  const f = snapshotFixture(); f.grant();
  const report = await f.collect(), recorded = `${report}\n${f.logs.join('\n')}`;
  for (const secret of ['DOH_QUERY_SECRET', 'RESOLVER_NAME_SECRET', 'JAR_FINGERPRINT_SECRET', 'BACKUP_FINGERPRINT_SECRET',
    'REJECTED_FINGERPRINT_SECRET', 'PRIVATE_USERNAME', 'PRIVATE_BODY', 'PRIVATE_BUS', 'PRIVATE_LOG']) {
    assert.equal(recorded.includes(secret), false, `${secret} must not appear in diagnostics`);
  }
  assert.match(report, /DoH 配置 enabled=true mode=secure_only host=doh\.example/);
  assert.match(report, /原生会话 已验证/);
  assert.match(report, /GET response status=503/);
});

test('an invalid DoH address stays redacted and cannot trigger a strict target-domain direct probe', async () => {
  const f = snapshotFixture({ url: 'not a valid DoH URL with SECRET_VALUE' });
  // Exercise safeDohHost after selection. Real persisted rejection is tested separately below.
  f.profiles.readSelection = () => ({ mode: 'secure_only', server: f.server });
  const report = await f.collect();
  assert.match(report, /DoH 配置 enabled=true mode=secure_only host=无效地址/);
  assert.equal(report.includes('SECRET_VALUE'), false);
  assert.deepEqual(f.requests, []);
});

// A missing selection must not look like OFF or silently pick the UI's first preset.
for (const [problem, change] of [
  ['unavailable preferences', f => { f.state.unavailable = true; }],
  ['one failed enabled read before recovery', f => { f.state.failOnce = 'doh_enabled'; }],
  ['one failed list read before recovery', f => { f.state.failOnce = 'doh_servers'; }],
  ['invalid enabled flag', f => f.prefs.set('doh_enabled', 'false')],
  ['invalid mode', f => f.prefs.set('doh_mode', 'MODE_SECRET')],
  ['missing active ID', f => f.prefs.delete('doh_active_id')],
  ['unknown active ID', f => f.prefs.set('doh_active_id', 'UNKNOWN_SECRET')],
  ['duplicate active ID', f => f.prefs.set('doh_servers', JSON.stringify([f.server, f.server]))],
  ['missing resolver list', f => f.prefs.delete('doh_servers')],
  ['malformed JSON', f => f.prefs.set('doh_servers', '[LIST_SECRET')],
  ['malformed record', f => f.prefs.set('doh_servers', JSON.stringify([f.server, { id: 'other' }]))],
  ['invalid endpoint', f => f.prefs.set('doh_servers', JSON.stringify([{ ...f.server, url: `${f.server.url}#bad` }]))],
  ['invalid persisted strict address', f => {
    f.prefs.set('doh_mode', 'secure_only');
    f.prefs.set('doh_servers', JSON.stringify([{ ...f.server, url: 'not a valid DoH URL with SECRET_VALUE' }]));
  }]
]) {
  test(`snapshot with ${problem} reports unavailable without creating any probes`, async () => {
    const f = snapshotFixture({ mode: 'auto' });
    change(f);
    const report = await f.collect();
    assert.deepEqual(f.requests.map(url => new URL(url).hostname), []);
    assert.equal(f.probes.length, 0);
    assert.match(report, /DoH 配置不可用.*检查 DoH/);
    assert.match(report, /直连实测 已跳过/);
    assert.doesNotMatch(`${report}\n${f.logs.join('\n')}`, /已关闭|enabled=|mode=|host=|SECRET|doh\.example/);
    assert.match(report, /原生会话 未验证/);
    assert.match(report, /GET response status=503/);
    assert.deepEqual(f.legacyReads, []);
  });
}

test('an unreportable AUTO host never authorizes a direct diagnostic', async () => {
  const f = snapshotFixture({ mode: 'auto', url: 'https://doh.example:BAD_PORT_SECRET/query' });
  const report = await f.collect();
  assert.deepEqual(f.requests, []);
  assert.match(report, /无效地址|配置不可用/);
  assert.doesNotMatch(`${report}\n${f.logs.join('\n')}`, /已关闭|BAD_PORT_SECRET/);
});

// A transport rejecting a malformed URL is too late: AUTO could still send a direct GET.
for (const mode of ['auto', 'secure_only']) {
  for (const [problem, url] of [
    ['out-of-range port', 'https://doh.example:65536/dns-query'],
    ['invalid IPv6 literal', 'https://[1]/dns-query']
  ]) {
    test(`persisted ${mode} ${problem} blocks all snapshot handles and requests`, async () => {
      const f = snapshotFixture({ mode, url });
      const report = await f.collect();
      // Only counts/booleans on failure: never print request URLs or the report.
      assert.deepEqual([f.probes.length, f.requests.length], [0, 0]);
      assert.ok(f.profiles.publicReadDns({}) === undefined);
      assert.ok(/DoH 配置不可用.*检查 DoH/.test(report));
      assert.ok(/直连实测 已跳过/.test(report));
      assert.equal(/已关闭|mode=|host=|dns-query|doh\.example|\[1\]|SECRET/.test([report, ...f.logs].join('\n')), false);
    });
  }
}

for (const [problem, authorities] of [
  ['invalid port', ['dns.test:0', '[::1]:000', 'dns.test:', '[::1]:65536', 'dns.test:+443', 'dns.test:1e3']],
  ['malformed host', [':443', 'dns..test', '-dns.test', '192.0.2.256', '2001:db8::1', '[::1]extra']],
  ['invalid IPv6 groups', ['[::1::2]', '[:::]', '[12345::]', '[1:2:3:4:5:6:7:8::]', '[1:2:3:4:5:6:7:8:9]']],
  ['invalid IPv4 tail', ['[::ffff:192.0.2.256]', '[::192.0.2]', '[::192.0.02.1]', '[192.0.2.1::]']]
]) {
  test(`persisted DoH excludes ${problem} before returning a native DNS policy`, () => {
    const f = snapshotFixture();
    for (const [index, authority] of authorities.entries()) {
      const url = `https://${authority}/dns-query?key=QUERY_SECRET`;
      f.prefs.set('doh_servers', JSON.stringify([{ ...f.server, url }]));
      assert.ok(f.profiles.publicReadDns({}) === undefined, `case ${index}`);
    }
  });
}

test('persisted DoH still rejects non-HTTPS, user info, query-only, fragment, backslash and reserved dns parameters', () => {
  const f = snapshotFixture();
  for (const [index, url] of ['http://dns.test/', 'https://user@dns.test/', 'https://dns.test?x=1',
    'https://dns.test/q#part', 'https://dns.test/q\\x', 'https://dns.test/q?dns=x', 'https://dns.test/q?a=b&DNS=x'].entries()) {
    f.prefs.set('doh_servers', JSON.stringify([{ ...f.server, url }]));
    assert.ok(f.profiles.publicReadDns({}) === undefined, `case ${index}`);
  }
});

// Run the real key gate without the snapshot transport's URL global.
const keyVm = uiFixture();
keyVm.load('services/network/PublicDnsPolicy');
const { publicDnsKey } = keyVm.context;

for (const mode of ['auto', 'secure_only']) {
  for (const [form, host, display = false] of [
    ['Unicode', 'bücher.example'], ['UTF-8 escapes', 'b%C3%BCcher.example'], ['A-label', 'xn--bcher-kva.example', true],
    ['Chinese', '例子.测试'], ['escaped Chinese', '%E4%BE%8B%E5%AD%90.%E6%B5%8B%E8%AF%95'],
    ['Catalan middle dot', 'col·legi.example'], ['escaped middle dot', 'col%C2%B7legi.example'],
    ['Catalan A-label', 'xn--collegi-xma.example', true], ['ASCII double hyphen', 'ab--cd.example', true],
    ['ideographic full stop', '例子。测试'], ['escaped ideographic full stop', '例子%E3%80%82测试'],
    ['fully escaped ideographic domain', '%E4%BE%8B%E5%AD%90%E3%80%82%E6%B5%8B%E8%AF%95'],
    ['fullwidth dot', '例子．测试'], ['escaped fullwidth dot', '例子%EF%BC%8E测试'],
    ['halfwidth dot', '例子｡测试'], ['escaped halfwidth dot', '例子%EF%BD%A1测试'],
    ['Chinese A-labels', 'xn--fsqu00a.xn--0zwm56d', true], ['adjacent Unicode and A-label', '例子.xn--0zwm56d'],
    ['fullwidth IPv4 limit', '192.0.2.２５５'], ['escaped fullwidth IPv4 limit', '192.0.2.%EF%BC%92%EF%BC%95%EF%BC%95'],
    ['width-mapped IPv4 with root dot', '１９２。０。２。２５５。']
  ]) {
    test(`persisted ${mode} preserves the ${form} resolver spelling in both policy and key`, async () => {
      const url = `https://${host}:8443/PATH_SECRET/query?key=QUERY_SECRET%2F`;
      const f = snapshotFixture({ mode, url });
      const dns = f.profiles.publicReadDns({});
      // Compare booleans so even RED cannot print the saved URL or key.
      assert.deepEqual({
        policy: (mode === 'auto' ? dns : dns?.endpoint) === url,
        key: publicDnsKey(dns) === (mode === 'auto' ? url : `strict:${url}`)
      }, { policy: true, key: true });
      const report = await f.collect(), recorded = [report, ...f.logs].join('\n');
      assert.equal(recorded.includes('SECRET'), false);
      assert.deepEqual(f.legacyReads, []);
      if (display) {
        assert.ok(report.includes(`host=${host}\n`));
        assert.equal(f.requests.length, mode === 'auto' ? 3 : 2);
      } else {
        assert.deepEqual([f.probes.length, f.requests.length], [0, 0]);
        assert.ok(report.includes('host=无效地址'));
        assert.equal(/example|例子|测试|%[0-9a-f]{2}|192\.0\.2|１９２/i.test(recorded), false);
      }
    });
  }

  for (const [problem, invalid] of [
    ['malformed or unsafe escaped hosts', ['dns%.test', 'dns%GG.test', 'dns%C3.test', 'dns%C0%AF.test', 'dns%2540.test',
      'dns%40other.test', 'dns%2ftest', 'dns%23test', 'dns%5ctest', 'dns%3a443', 'dns%3ftest',
      'dns%20.test', 'dns%00.test', 'dns%0a.test', 'dns%C2%85.test', 'dns\u00a0.test', 'dns\u202e.test',
      'dns%2e.test', '%2d例子.test', '例子%2d.test', '%CC%81dns.test', `${'a'.repeat(63)}%62.test`,
      '192.0.2.%32%35%36', '%5B1%5D', '[::%31]', '例子.test:65536']],
    ['misplaced middle dots', ['x·y.example', 'l·x.test', 'x%C2%B7l.test', 'l·l·.test', 'L·L.test']],
    ['empty labels and lookalikes', ['例子。。测试', '例子%EF%BC%8E.test', '。例子.test', 'dns\u2024test', '192.0.2.²']],
    ['mixed ACE labels', ['xn--bücher.example', 'XN--例子.test', 'xn--abc２.test']],
    ['escaped mixed ACE labels', ['xn--b%C3%BCcher.example', 'xn%2D%2D例子.test']],
    ['reserved hyphens in Unicode labels', ['ab--例子.test', '例子--dns.test', '𠀀a--dns.test']],
    ['out-of-range fullwidth IPv4', ['192.0.2.２５６', '１９２。０。２。２５６', '２5６．0.2.1']],
    ['invalid escaped fullwidth IPv4', ['192.0.2.%EF%BC%92%EF%BC%95%EF%BC%96', '192.0.2.%EF%BC%901', '１｡2｡3']]
  ]) {
    test(`persisted ${mode} rejects ${problem} without probes or disclosure`, async () => {
      const f = snapshotFixture({ mode });
      for (const [index, host] of invalid.entries()) {
        const url = `https://${host}/PATH_SECRET?key=QUERY_SECRET`;
        f.prefs.set('doh_servers', JSON.stringify([{ ...f.server, url }]));
        assert.ok(f.profiles.publicReadDns({}) === undefined, `case ${index}`);
        assert.ok(publicDnsKey(mode === 'auto' ? url : { endpoint: url }) === undefined, `case ${index}`);
        const report = await f.collect();
        assert.deepEqual([f.probes.length, f.requests.length], [0, 0], `case ${index}`);
        assert.ok(/DoH 配置不可用.*检查 DoH/.test(report), `case ${index}`);
        const recorded = [report, ...f.logs].join('\n');
        assert.equal(/host=|mode=|SECRET|\.test|例子|example|192\.0\.2|１９２/.test(recorded), false, `case ${index}`);
        assert.equal(recorded.includes(host), false, `case ${index}`);
      }
    });
  }
}

for (const [mode, authority, host] of [
  ['auto', 'dns-1.test:65535', 'dns-1.test'], ['secure_only', '192.0.2.1:8443', '192.0.2.1'],
  ['auto', '[2001:db8::1]:1', '2001:db8::1'], ['secure_only', '[2001:DB8:0:0:0:0:0:1]', '2001:DB8:0:0:0:0:0:1'],
  ['secure_only', '[::ffff:192.0.2.1]:8443', '::ffff:192.0.2.1'], ['auto', '[2001:db8::]', '2001:db8::']
]) {
  test(`snapshot ${mode} keeps ${authority} for wire DoH and reports only its host`, async () => {
    const url = `https://${authority}/PATH_SECRET/query?key=QUERY_SECRET`;
    const f = snapshotFixture({ mode, url });
    const report = await f.collect();
    assert.equal(f.requests.length, mode === 'auto' ? 3 : 2);
    assert.ok(f.requests.slice(0, 2).every(request => request.startsWith(`${url}&dns=`)));
    if (mode === 'auto') assert.ok(f.requests[2] === 'https://linux.do/session/csrf.json');
    assert.ok(report.includes(`DoH 配置 enabled=true mode=${mode} host=${host}\n`));
    assert.ok(/DoH 实测 .*有效地址=2/.test(report));
    assert.equal([report, ...f.logs].join('\n').includes('SECRET'), false);
  });
}

test('turning off DoH excludes the resolver while keeping one credential-free direct diagnostic', async () => {
  const f = snapshotFixture({ url: 'https://private.example/dns', enabled: false });
  const report = await f.collect();
  assert.deepEqual(f.requests, ['https://linux.do/session/csrf.json']);
  assert.doesNotMatch(report, /private\.example/);
  assert.match(report, /已关闭/);
  assert.equal(f.probes[0].autoCookieAtRequest, false, 'disable ambient cookies before any direct request');
});

test('DoH transport errors do not copy a secret URL into the report or logs or fall back in strict mode', async () => {
  const f = snapshotFixture({ requestFailure: true });
  const report = await f.collect(), recorded = `${report}\n${f.logs.join('\n')}`;
  assert.match(report, /DoH 实测 .*无解析结果/);
  assert.match(report, /检查 DoH/);
  assert.equal(recorded.includes('DOH_QUERY_SECRET'), false);
  assert.equal(recorded.includes('DOH_ERROR_SECRET'), false);
  assert.equal(f.requests.some(url => url.startsWith('https://linux.do/')), false);
  assert.ok(f.probes.every(probe => probe.destroyed === 1));
});

for (const account of ['none', 'verified', 'revoked']) {
  test(`native snapshot reads only current ${account} grant status, never a Web jar or old token ledger`, async () => {
    const f = snapshotFixture({ enabled: false });
    if (account !== 'none') f.grant();
    if (account === 'revoked') f.state.owned = false;
    const report = await f.collect();
    assert.deepEqual(f.legacyReads, [], 'background Web/legacy credential inspection must be completely absent');
    assert.match(report, account === 'verified' ? /原生会话 已验证/ : /原生会话 未验证/);
    assert.match(report, /网页 Cookie 未读取/);
    assert.doesNotMatch(report, /PRIVATE_USERNAME|6789012345678901|jar=|cookie仓长度/);
  });
}

for (const mode of ['auto', 'secure_only']) {
  test(`snapshot ${mode} uses real validated wire DoH without cookies, cache, proxy or redirects`, async () => {
    const f = snapshotFixture({ mode });
    const report = await f.collect(), dns = f.probes.filter(p => new URL(p.url).searchParams.has('dns'));
    assert.equal(dns.length, 2, 'probe the actual RFC8484 application resolver for both address families');
    for (const [index, probe] of dns.entries()) {
      const type = index === 0 ? 1 : 28;
      assert.equal(new URL(probe.url).searchParams.get('dns'), Buffer.from(questions[type]).toString('base64url'));
      assert.equal(probe.autoCookieAtRequest, false);
      assert.equal(probe.options.header.Accept, 'application/dns-message');
      assert.equal(probe.options.usingCache, false); assert.equal(probe.options.usingProxy, false);
      assert.equal(probe.options.maxRedirects, 0);
    }
    assert.match(report, /DoH 实测 .*有效地址=2/);
    assert.equal(f.requests.filter(url => url.startsWith('https://linux.do/')).length, mode === 'auto' ? 1 : 0);
    assert.ok(f.probes.every(probe => probe.destroyed === 1), 'release native diagnostic handles once');
  });
}

// Catches the previous "Answer" substring shortcut as well as wire-parser bypass.
for (const kind of ['empty', 'wrong-question', 'json', 'redirect']) {
  test(`snapshot never reports ${kind} DNS response as a successful resolution`, async () => {
    const f = snapshotFixture({ dnsReply(type) {
      if (kind === 'empty') {
        const bytes = questions[type].slice(); bytes[2] = 0x81; bytes[3] = 0x80;
        return { responseCode: 200, header: { 'content-type': 'application/dns-message' }, result: bytes.buffer };
      }
      if (kind === 'wrong-question') {
        const bytes = answers[type].slice(); bytes[13] = 0x78;
        return { responseCode: 200, header: { 'content-type': 'application/dns-message' }, result: bytes.buffer };
      }
      if (kind === 'redirect') return { responseCode: 302, header: { location: 'https://other.test/SECRET_REDIRECT' }, result: '' };
      return { responseCode: 200, header: { 'content-type': 'application/json' }, result: '{"Answer":[]}' };
    } });
    const report = await f.collect();
    assert.match(report, /DoH 实测 .*无解析结果/);
    assert.doesNotMatch(report, /有效地址=[1-9]|SECRET_REDIRECT/);
    assert.equal(f.requests.some(url => url.startsWith('https://linux.do/')), false);
  });
}

test('AUTO direct diagnostics never send ambient cookies or follow a redirect and destroy failed handles', async () => {
  const f = snapshotFixture({ mode: 'auto', requestFailure: true });
  const report = await f.collect(), direct = f.probes.filter(p => p.url.startsWith('https://linux.do/'));
  assert.equal(direct.length, 1);
  assert.equal(direct[0].autoCookieAtRequest, false);
  assert.deepEqual(JSON.parse(JSON.stringify(direct[0].options.header)), { Accept: 'application/json' });
  assert.equal(direct[0].options.maxRedirects, 0);
  assert.equal(direct[0].options.usingCache, false); assert.equal(direct[0].options.usingProxy, false);
  assert.match(report, /直连实测 异常 耗时=\d+ms/);
  assert.ok(f.probes.every(probe => probe.destroyed === 1));
});

// Neither a stale AUTO decision nor a later relaxation of strict mode may authorize a direct request.
async function checkPolicyChange(mode, change) {
  const hold = Promise.withResolvers(), entered = Promise.withResolvers();
  let calls = 0;
  const f = snapshotFixture({ mode, async dnsReply(type) {
    if (++calls === 2) entered.resolve();
    await hold.promise;
    return { responseCode: 200, header: { 'content-type': 'application/dns-message' },
      result: answers[type].slice().buffer };
  } });
  const pending = f.collect();
  try {
    await entered.promise;
    change(f);
  } finally { hold.resolve(); }
  const report = await pending;
  assert.equal(f.requests.some(url => url.startsWith('https://linux.do/')), false);
  assert.match(report, /直连实测 已跳过/);
  assert.ok(f.probes.every(probe => probe.destroyed === 1));
  assert.deepEqual(f.requests.map(url => new URL(url).hostname), ['doh.example', 'doh.example']);
  assert.doesNotMatch(`${report}\n${f.logs.join('\n')}`, /SECRET|replacement\.example/);
  assert.deepEqual(f.legacyReads, []);
  return report;
}

for (const [transition, mode, change] of [
  ['switching AUTO to strict', 'auto', f => f.prefs.set('doh_mode', 'secure_only')],
  ['switching AUTO to OFF', 'auto', f => f.prefs.set('doh_enabled', false)],
  ['switching strict to AUTO', 'secure_only', f => f.prefs.set('doh_mode', 'auto')],
  ['switching strict to OFF', 'secure_only', f => f.prefs.set('doh_enabled', false)],
  ['switching AUTO profiles at the same endpoint', 'auto', f => {
    f.prefs.set('doh_active_id', 'custom-8');
    f.prefs.set('doh_servers', JSON.stringify([{ ...f.server, id: 'custom-8' }]));
  }],
  ['replacing the AUTO endpoint', 'auto', f => f.prefs.set('doh_servers',
    JSON.stringify([{ ...f.server, url: 'https://replacement.example/query' }]))]
]) {
  test(`${transition} while a snapshot awaits DNS prevents the later direct target probe`, async () => {
    await checkPolicyChange(mode, change);
  });
}

for (const [problem, change] of [
  ['unavailable', f => { f.state.unavailable = true; }],
  ['unreadable once', f => { f.state.failOnce = 'doh_mode'; }],
  ['invalid', f => f.prefs.delete('doh_active_id')]
]) {
  test(`AUTO settings becoming ${problem} during DNS block direct diagnostics without retry`, async () => {
    const report = await checkPolicyChange('auto', change);
    assert.match(report, /直连实测 已跳过.*配置不可用/);
  });
}
