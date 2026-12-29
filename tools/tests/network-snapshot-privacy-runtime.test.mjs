import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { readEts } from './helpers/arkui-vm.mjs';

function snapshotFixture(url, requestFailure = false, enabled = true) {
  const logs = [];
  const requests = [];
  const source = readEts('services/diagnostics/NetworkSnapshotService')
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export /gm, '');
  const context = vm.createContext({
    URL,
    Date,
    JSON,
    AppConstants: { BASE_URL: 'https://linux.do' },
    DohManager: {
      isEnabled: () => enabled,
      getMode: () => 'secure_only',
      getActiveServer: () => ({ name: 'test resolver', url })
    },
    WebSessionManager: { getCookiePresenceForUrl: () => 'present' },
    AuthTokenStore: {
      snapshot: async () => ({
        jarPresence: 'present',
        jarFingerprint: 'JAR_FINGERPRINT_SECRET',
        backupPresent: true,
        backupFingerprint: 'BACKUP_FINGERPRINT_SECRET',
        jarMarkedDead: false,
        backupMarkedDead: true,
        lastRejectedAt: 1798070400000,
        lastRejectedFingerprint: 'REJECTED_FINGERPRINT_SECRET',
        headerLength: 312
      })
    },
    FileLogger: {
      // A prior app version wrote this sensitive report into the log. It must not
      // be re-imported into the next snapshot through the recent-log section.
      tailLines: () => ['[ArkDO][NetSnapshot] collected JAR_FINGERPRINT_SECRET DOH_QUERY_SECRET']
    },
    Log: { i: value => logs.push(String(value)) },
    http: {
      RequestMethod: { GET: 'GET' },
      HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        request: async requestUrl => {
          requests.push(requestUrl);
          if (requestFailure) throw { message: `request failed: ${requestUrl} DOH_ERROR_SECRET`, url: requestUrl };
          return { responseCode: 200, result: '{"Answer":[]}' };
        },
        destroy() {}
      })
    }
  });
  vm.runInContext(`${stripTypeScriptTypes(source, { mode: 'transform' })}\nglobalThis.TestNetworkSnapshotService = NetworkSnapshotService;`, context);
  return { collect: () => context.TestNetworkSnapshotService.collect({}), logs, requests };
}

test('network snapshot reports and logs contain no DoH query secret or authentication fingerprints', async () => {
  const f = snapshotFixture('https://doh.example/dns-query?api_key=DOH_QUERY_SECRET');
  const report = await f.collect();
  const recorded = `${report}\n${f.logs.join('\n')}`;

  for (const secret of [
    'DOH_QUERY_SECRET',
    'JAR_FINGERPRINT_SECRET',
    'BACKUP_FINGERPRINT_SECRET',
    'REJECTED_FINGERPRINT_SECRET'
  ]) {
    assert.equal(recorded.includes(secret), false, `${secret} must not appear in diagnostics`);
  }
  assert.match(report, /DoH 配置 enabled=true mode=secure_only host=doh\.example/);
  assert.match(report, /jar=present 备份=存在 一致=否/);
  assert.match(report, /拒签记录=有/);
});

test('an invalid DoH address is not copied into the exported report', async () => {
  const f = snapshotFixture('not a valid DoH URL with SECRET_VALUE');
  const report = await f.collect();

  assert.match(report, /DoH 配置 enabled=true mode=secure_only host=无效地址/);
  assert.equal(report.includes('SECRET_VALUE'), false);
  assert.deepEqual(f.requests, ['https://linux.do/session/csrf.json']);
});

test('turning off DoH excludes the resolver from both the probe and the report', async () => {
  const f = snapshotFixture('https://private.example/dns', false, false);
  const report = await f.collect();
  assert.deepEqual(f.requests, ['https://linux.do/session/csrf.json']);
  assert.doesNotMatch(report, /private\.example/);
  assert.match(report, /已关闭/);
});

test('DoH transport errors do not copy a secret URL into the report or logs', async () => {
  const f = snapshotFixture('https://doh.example/dns-query?api_key=DOH_QUERY_SECRET', true);
  const report = await f.collect();
  const recorded = `${report}\n${f.logs.join('\n')}`;

  assert.match(report, /DoH 实测 异常 耗时=\d+ms/);
  assert.equal(recorded.includes('DOH_QUERY_SECRET'), false);
  assert.equal(recorded.includes('DOH_ERROR_SECRET'), false);
});
