import assert from 'node:assert/strict';
import test from 'node:test';
import { TextEncoder, TextDecoder } from 'node:util';
import { uiFixture, method, readEts } from './helpers/arkui-vm.mjs';

function fixture() {
  const wire = [], siteListeners = new Set(), saved = [];
  const site = { epoch: 1, isLinuxDo: true, baseUrl: 'https://linux.do',
    isCurrentEpoch: epoch => epoch === site.epoch,
    subscribe(fn) { siteListeners.add(fn); return () => siteListeners.delete(fn); } };
  const config = { reply: () => json({ topic_list: { topics: [] } }) };
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession() { return { cancel() {}, close() {}, async fetch(request) {
      wire.push(request); return config.reply(request);
    } }; }
  };
  const f = uiFixture({ CurrentSite: site, rcp, Uint8Array, ArrayBuffer,
    AppConstants: { BASE_URL: 'https://linux.do' }, PUBLIC_ORIGIN: 'https://linux.do',
    DohResolver: class { async resolve() { return ['192.0.2.1']; } cancelPending() {} dispose() {} },
    util: { TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) } },
    http: { RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string' } },
    Log: { i() {} }, DIAG_TAG: '', LOG_TAG: '', RootSheet: { NONE: 0, CHALLENGE: 2 } });
  for (const name of ['NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'ChallengeDetector', 'DiscourseErrors',
    'NativeClearanceContext', 'NativeRcpTransport', 'NativeRcpClient', 'PublicForumPath', 'PublicReadTask', 'StrictDohRequest',
    'PublicJsonRequest']) f.load('services/network/' + name);
  f.load('services/topic/PublicPageValidator');
  const context = f.run('NativeClearanceContext');
  const Client = f.run('NativeRcpClient'), Public = f.run('PublicJsonRequest');
  return { ...f, wire, site, config, saved, clearance: context,
    evidence: () => ({ ...context.ticket(), value: 'human-clearance', userAgent: 'Actual ArkWeb/26 UA' }),
    client: credential => new Client(credential, () => ({ endpoint: 'https://dns.test/query' }), () => true,
      undefined, value => saved.push(value)),
    public: () => new Public(() => ({ endpoint: 'https://dns.test/query' })) };
}
const json = (value, status = 200, headers = {}) => ({ statusCode: status,
  headers: { 'content-type': 'application/json', ...headers },
  body: new TextEncoder().encode(JSON.stringify(value)).buffer });

for (const credential of [
  { mode: 'cookie', authToken: 'account', sessionCookie: 'session' },
  { mode: 'user-api-key', key: 'key', clientId: 'client' }
]) test('human verification evidence reaches native ' + credential.mode + ' reads without persisting it', async () => {
  const f = fixture();
  assert.equal(f.clearance.accept(f.evidence()), true);
  const result = await f.client(credential).getJson('/latest.json');
  assert.equal(result.success, true);
  assert.equal(f.wire[0].headers['User-Agent'], 'Actual ArkWeb/26 UA');
  assert.equal(f.wire[0].headers.Cookie, credential.mode === 'cookie'
    ? '_t=account; _forum_session=session; cf_clearance=human-clearance' : 'cf_clearance=human-clearance');
  assert.deepEqual(f.saved, []);
});

test('guest public JSON explicitly uses current memory evidence with validated strict DoH', async () => {
  const f = fixture();
  f.clearance.accept(f.evidence());
  const result = await f.public().read('/latest.json', JSON.parse);
  assert.equal(result.success, true);
  assert.equal(f.wire[0].headers.Cookie, 'cf_clearance=human-clearance');
  assert.equal(f.wire[0].headers['User-Agent'], 'Actual ArkWeb/26 UA');
  assert.equal(f.wire[0].configuration.security.remoteValidation, 'system');
});

test('independent anonymous checks still exclude all visible proof, account and validator headers', async () => {
  const f = fixture();
  f.clearance.accept(f.evidence());
  const reader = f.run('PublicJsonRequest').anonymousProbe(() => ({ endpoint: 'https://dns.test/query' }));
  try {
    const reply = await reader.read('/latest.json', JSON.parse);
    assert.equal(reply.success, true);
    assert.equal(f.wire.length, 1);
    assert.deepEqual({ ...f.wire[0].headers }, { Accept: 'application/json' });
  } finally { reader.cancel(); }
});

for (const kind of ['account', 'public']) test(kind + ' in-flight data is discarded after network clearance invalidation', async () => {
  const f = fixture();
  f.clearance.accept(f.evidence());
  const entered = Promise.withResolvers(), reply = Promise.withResolvers();
  f.config.reply = () => { entered.resolve(); return reply.promise; };
  const task = kind === 'account'
    ? f.client({ mode: 'cookie', authToken: 'account' }).getJson('/latest.json')
    : f.public().read('/latest.json', JSON.parse);
  await entered.promise;
  f.clearance.networkChanged();
  reply.resolve(json({ topic_list: { topics: [] } }));
  assert.equal((await task).error.failureKind, 'local_abort');
});

test('root installs evidence before a native confirmation and rejects stale evidence without probing', async () => {
  const f = fixture(), seen = [], notices = [];
  const Root = f.run('class Root {' + ['handleChallengeResolved', 'closeChallengePage']
    .map(name => method(readEts('views/pages/RootTabPage'), name)).join('\n') + '}; Root');
  const root = Object.assign(new Root(), { activeRoot: true, currentUser: { id: 1 }, isSheetVisible: true, activeSheet: 2,
    hostContext: () => ({}), challengeRecovery: { notifySheetOpened: () => true, async notifySheetResolved(dns, owns) {
      assert.equal(typeof dns, 'function'); assert.equal(owns(), true);
      seen.push(f.clearance.apply('https://linux.do', {})); return true;
    }, awaitManualVerification() {} }, showToast: text => notices.push(text) });
  await root.handleChallengeResolved(f.evidence());
  assert.equal(seen.length, 1);
  assert.equal(seen[0].Cookie, 'cf_clearance=human-clearance');
  assert.match(notices.at(-1), /原生访问已恢复/);
  const old = f.evidence(); f.clearance.networkChanged();
  root.isSheetVisible = true; root.activeSheet = 2;
  const diagnostic = await root.handleChallengeResolved(old);
  assert.equal(root.isSheetVisible, true);
  assert.equal(seen.length, 1, 'stale visible evidence cannot authorize a confirmation');
  assert.match(diagnostic, /失效|重试|重新/);
  assert.equal(notices.length, 1, 'failure is shown in the still-visible verification page');
});
