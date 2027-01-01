import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { alice, startupFixture } from './helpers/native-root-account.mjs';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = file => readFileSync(new URL(file, root), 'utf8');
const edge = 'https://edge.47258.xyz/linuxdo';
const fallback = 'https://arkdo.ddd.oaifree.com/query-dns';
const nodeUtil = { Type: { BASIC: 0 }, Base64Helper: class {
  encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
} };
const allForums = [
  { id: 'linux', name: 'Linux.DO', baseUrl: 'https://linux.do' },
  { id: 'tang', name: '不可躺', baseUrl: 'https://www.tangpt.top' },
  { id: 'discuz', name: '吾爱破解', baseUrl: 'https://www.52pojie.cn' },
  { id: 'meta', name: 'Meta', baseUrl: 'https://meta.discourse.org' }
];
function fixture(selected = 'linux', persisted = new Map()) {
  if (!persisted.has('native_forums')) persisted.set('native_forums', JSON.stringify(allForums));
  persisted.set('active_forum_id', selected);
  const calls = [], errors = [], events = [], storage = new Map();
  let engine = { mode: 2, url: edge };
  const device = {};
  const store = {
    getSync: (key, value) => persisted.has(key) ? persisted.get(key) : value,
    hasSync: key => persisted.has(key), deleteSync: key => persisted.delete(key),
    putSync: (key, value) => persisted.set(key, value), async flush() {}, flushSync() {}
  };
  const context = vm.createContext({
    setTimeout, clearTimeout, Uint8Array, ArrayBuffer, DataView, util: nodeUtil,
    Log: { i() {}, e(message) { errors.push(message); } },
    preferences: { getPreferencesSync: () => store },
    webview: { SecureDnsMode: { OFF: 0, AUTO: 1, SECURE_ONLY: 2 }, WebviewController: {
      initializeWebEngine() {},
      setHttpDns(mode, url) {
        // Actual emulator rejects OFF with an empty config and leaves the previous mode in effect.
        if (!/^https:\/\/[^\s/]+\//.test(url)) throw { code: 401 };
        engine = { mode, url }; calls.push({ ...engine }); events.push(`dns-${mode}`);
      }
    } },
    ACTIVE_FORUM_URL_KEY: 'activeUrl', ACTIVE_FORUM_NAME_KEY: 'activeName', ACTIVE_FORUM_TICK: 'activeTick',
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) }, bumpTick() {},
    CategoryIndex: { clearCache() {} }, LoginGate: { clearUserPrivileges() {}, isLoggedIn: () => false }
  });
  const load = (file, names) => {
    const plain = source(file).replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(context, vm.runInContext(stripTypeScriptTypes(`(() => { ${plain}\nreturn {${names.join(',')}}; })()`, { mode: 'transform' }), context));
  };
  load('common/constants/AppConstants.ets', ['AppConstants', 'LINUX_DO_HOST']);
  load('services/site/SiteUrl.ets', ['SiteUrl']);
  load('services/site/ForumPrefs.ets', ['ForumPrefs']);
  load('services/site/CurrentSite.ets', ['CurrentSite']);
  load('services/network/PublicDnsPolicy.ets', ['validDohEndpoint']);
  load('services/network/DohProfiles.ets', ['DohProfiles', 'DohResolveMode', 'PREF_KEY_SERVERS', 'PREF_KEY_ACTIVE_ID',
    'PREF_KEY_ENABLED', 'PREF_KEY_MODE', 'DOH_EDGE_ID', 'DOH_EDGE_URL', 'DOH_BUILTIN_ID', 'DOH_BUILTIN_URL',
    'DOH_ALI_ID', 'DOH_ALI_URL', 'DOH_360_ID', 'DOH_DNSPOD_ID', 'DOH_FRESH_DEFAULT_ID']);
  load('services/network/NativeClearanceContext.ets', ['NativeClearanceContext']);
  load('services/network/RcpSessionPool.ets', ['RcpSessionPool', 'RcpSessionLease']);
  load('services/topic/PublicPageValidator.ets', ['headerValue']);
  load('services/network/PublicReadTask.ets', ['PublicReadTask']);
  load('services/network/DnsWire.ets', ['dnsQuery', 'dnsAnswer']);
  load('services/network/DohResolver.ets', ['DohResolver']);
  load('services/network/DohManager.ets', ['DohManager']);
  load('platform/web/VisibleWebDns.ets', ['VisibleWebDns']);
  load('services/site/SiteSwitchCoordinator.ets', ['SiteSwitchCoordinator']);
  context.CurrentSite.init(device);
  return { ...context, context, device, persisted, calls, errors, events, engine: () => engine,
    // Explicitly simulate old in-flight site snapshots to retain defensive DNS
    // scope tests. Production CurrentSite.switchTo no longer allows these.
    legacyActivate: forum => { context.CurrentSite.apply(forum); context.CurrentSite.epochValue++;
      context.CurrentSite.notify(); } };
}

test('initializing and editing native DNS preferences alone never initializes the Web engine', () => {
  const f = fixture();
  f.DohManager.init(f.device);
  assert.equal(f.persisted.get('doh_enabled'), false);
  assert.equal(f.DohManager.setEnabled(f.device, true), true);
  f.DohManager.init(f.device);
  assert.equal(f.persisted.get('doh_enabled'), true);
  assert.deepEqual(f.calls, []);
  assert.equal(f.DohManager.isWebEngineReady(), false);
});

function openWeb(f) {
  f.DohManager.init(f.device);
  assert.equal(f.DohManager.isWebEngineReady(), false);
  assert.equal(f.DohManager.ensureWebEngine(f.device, new f.VisibleWebDns()), 'ok');
}

test('fresh installs use system DNS until opt-in, including challenge callbacks and restart', () => {
  for (const selected of ['linux', 'tang', 'discuz', 'meta']) {
    const f = fixture(selected);
    openWeb(f);
    f.DohManager.applyTransientMode(f.device, f.DohResolveMode.AUTO);
    assert.ok(f.calls.length && f.calls.every(call => call.mode === 0), selected);
    assert.equal(f.persisted.get('doh_active_id'), 'builtin-default');
    assert.equal(f.persisted.get('doh_enabled'), false);
    assert.equal(f.persisted.get('doh_mode'), 'secure_only');
    assert.equal(f.errors.length, 0);
    const restarted = fixture(selected, f.persisted);
    openWeb(restarted);
    assert.equal(restarted.engine().mode, 0);
    restarted.DohManager.setEnabled(restarted.device, true);
    assert.deepEqual(restarted.engine(), {mode: 2, url: fallback});
  }
});

test('legacy built-in label is corrected without renaming a custom provider or changing selection', () => {
  const prefs = new Map([['doh_enabled',true], ['doh_active_id','builtin-default'], ['doh_servers', JSON.stringify([
    {id:'builtin-default',name:'系统默认',url:fallback,builtin:true},
    {id:'custom1',name:'系统默认',url:'https://resolver.test/dns',builtin:false}
  ])]]);
  const f = fixture('linux',prefs);
  openWeb(f);
  assert.deepEqual(f.engine(), {mode: 2, url: fallback});
  assert.equal(f.DohManager.getActiveServer(f.device).name, '论坛线路 A');
  assert.equal(f.DohManager.getServers(f.device).find(s => s.id === 'custom1').name, '系统默认');
});

test('missing or unreadable DNS preferences cannot activate a third-party service', () => {
  const f = fixture('linux', new Map([['doh_servers','[]']]));
  openWeb(f);
  assert.equal(f.engine().mode,0);
  f.context.preferences.getPreferencesSync = () => { throw new Error('unavailable'); };
  f.DohManager.applyActive(f.device);
  assert.equal(f.engine().mode,0);
});

test('turning DoH off revokes a live secure-only configuration using an SDK-valid HTTPS argument', () => {
  const f = fixture();
  openWeb(f);
  f.DohManager.setEnabled(f.device, true);
  assert.equal(f.engine().mode, 2);
  f.DohManager.setEnabled(f.device, false);
  assert.equal(f.engine().mode, 0);
  assert.equal(f.persisted.get('doh_enabled'), false);
  assert.equal(f.errors.length, 0, 'OFF must not fail with code 401');
  const snapshot = Array.from(f.persisted.entries());
  f.DohManager.applyTransientMode(f.device, f.DohResolveMode.AUTO);
  assert.equal(f.engine().mode, 0, 'challenge callbacks cannot re-enable a disabled resolver');
  assert.deepEqual(Array.from(f.persisted.entries()), snapshot);
  f.DohManager.setEnabled(f.device, true);
  assert.equal(f.engine().mode, 2);
});

test('legacy snapshots across providers restores the proper DNS mode before host reload and preserves the L preference', () => {
  const f = fixture(); openWeb(f);
  f.DohManager.setEnabled(f.device, true);
  f.DohManager.setActive(f.device, 'builtin-edge');
  const bridge = { reloadHost() { f.events.push(`reload-${f.engine().mode}`); return true; } };
  f.CurrentSite.subscribe(() => f.SiteSwitchCoordinator.afterSwitch(f.device, () => bridge.reloadHost()));
  for (const selected of ['tang', 'discuz', 'meta', 'linux']) {
    f.events.length = 0;
    f.legacyActivate( allForums.find(forum => forum.id === selected));
    assert.equal(f.engine().mode, selected === 'linux' ? 2 : 0);
    assert.equal(f.persisted.get('doh_active_id'), 'builtin-edge');
    assert.equal(f.persisted.get('doh_mode'), 'secure_only');
    assert.deepEqual(f.events, selected === 'linux' ? ['dns-2', 'reload-2'] : ['dns-0']);
  }
});

test('transient challenge restore uses the current site and never leaks the previous forum resolver', () => {
  const f = fixture(); openWeb(f);
  f.DohManager.setEnabled(f.device, true);
  f.DohManager.setActive(f.device, 'builtin-edge');
  f.DohManager.applyTransientMode(f.device, f.DohResolveMode.AUTO);
  assert.equal(f.engine().mode, 1);
  assert.equal(f.persisted.get('doh_mode'), 'secure_only');
  f.legacyActivate( allForums[1]);
  f.DohManager.applyActive(f.device);
  assert.equal(f.engine().mode, 0);
  f.DohManager.applyTransientMode(f.device, f.DohResolveMode.SECURE_ONLY);
  assert.equal(f.engine().mode, 0);
  f.legacyActivate( allForums[0]);
  f.DohManager.applyActive(f.device);
  assert.deepEqual(f.engine(), { mode: 2, url: edge });
});

test('public presets and custom resolvers honor user modes on every provider', () => {
  for (const selected of ['linux', 'tang', 'discuz', 'meta']) {
    const f = fixture(selected); f.legacyActivate(allForums.find(item => item.id === selected)); openWeb(f);
    f.DohManager.setEnabled(f.device, true);
    for (const id of ['builtin-ali', 'builtin-360', 'builtin-dnspod']) {
      f.DohManager.setActive(f.device, id);
      assert.equal(f.engine().mode, 2);
      assert.equal(f.engine().url, f.DohManager.getActiveServer(f.device).url);
      f.DohManager.setMode(f.device, f.DohResolveMode.AUTO);
      assert.equal(f.engine().mode, 1);
      f.DohManager.setMode(f.device, f.DohResolveMode.SECURE_ONLY);
    }
    const custom = f.DohManager.addServer(f.device, '我的解析器', 'https://resolver.example/dns-query');
    f.DohManager.setActive(f.device, custom.id);
    assert.deepEqual(f.engine(), { mode: 2, url: custom.url });
    f.DohManager.applyTransientMode(f.device, f.DohResolveMode.AUTO);
    assert.deepEqual(f.engine(), { mode: 1, url: custom.url });
    f.DohManager.applyActive(f.device);
    assert.deepEqual(f.engine(), { mode: 2, url: custom.url });
    assert.equal(f.errors.length, 0);
  }
});

test('legacy built-in fallback is scoped but user-owned copies are not silently replaced', () => {
  const f = fixture('discuz'); f.legacyActivate(allForums[2]); openWeb(f);
  f.DohManager.setEnabled(f.device, true);
  f.DohManager.setActive(f.device, 'builtin-default');
  assert.equal(f.engine().mode, 0);
  f.legacyActivate( allForums[0]);
  f.DohManager.applyActive(f.device);
  assert.deepEqual(f.engine(), { mode: 2, url: fallback });
  f.legacyActivate( allForums[1]);
  const custom = f.DohManager.addServer(f.device, '自定义', edge);
  f.DohManager.setActive(f.device, custom.id);
  assert.deepEqual(f.engine(), { mode: 2, url: edge });
  f.DohManager.removeServer(f.device, custom.id);
  assert.equal(f.engine().mode, 0);
  assert.equal(f.persisted.get('doh_active_id'), 'builtin-default');
});

// Startup seam, not a full ArkUI lifecycle or platform/TLS test. Breaks caught:
// ordinary native startup initializes Web, reads a stale/default resolver, fails
// to bind account/public reads, or waits for Web-ready to install the sandbox.
for (const [kind, snapshot] of [['guest', null], ['account', alice]]) {
  for (const mode of ['auto', 'secure_only']) {
    test(`native ${kind} startup consumes the persisted ${mode} resolver and sandbox without Web initialization`, async t => {
      const f = await startupFixture(snapshot);
      t.after(() => f.page.aboutToDisappear());
      const sandbox = { filesDir: `/fixture/native-${kind}-${mode}` };
      const persisted = new Map([
        ['doh_enabled', true], ['doh_mode', mode], ['doh_active_id', 'custom-selected'],
        ['doh_servers', JSON.stringify([
          { id: 'custom-other', name: 'Other', url: 'https://other-resolver.test/dns-query', builtin: false },
          { id: 'custom-selected', name: 'Selected', url: 'https://selected-resolver.test/dns-query', builtin: false }
        ])]
      ]);
      const before = [...persisted], contexts = [], web = [], lookups = [], configurations = [], errors = [];
      Object.assign(f.context, {
        Log: { ...f.context.Log, e(message) { errors.push(message); } },
        preferences: { getPreferencesSync(context) {
          contexts.push(context);
          return { getSync: (key, fallback) => persisted.has(key) ? persisted.get(key) : fallback,
            putSync: (key, value) => persisted.set(key, value), flush() {} };
        } },
        webview: { WebviewController: {
          initializeWebEngine() { web.push('initialize'); },
          setHttpDns(...args) { web.push(args); }
        } },
        http: { createHttp() { assert.fail('a resolved DoH policy must not use system HTTP'); } }
      });
      // Reuse the real Root/session/vault/Bridge helper, replacing its policy
      // stand-in with production preference parsing and strict request handling.
      f.load('common/constants/AppConstants', ['AppConstants', 'LINUX_DO_HOST']);
      f.context.AppConstants.setActiveSite('https://linux.do', 'linux.do');
      f.load('services/network/PublicDnsPolicy', ['validDohEndpoint', 'publicDnsKey']);
      f.load('services/network/DohProfiles', ['DohProfiles', 'DohResolveMode', 'PREF_KEY_SERVERS', 'PREF_KEY_ACTIVE_ID',
        'PREF_KEY_ENABLED', 'PREF_KEY_MODE', 'DOH_EDGE_ID', 'DOH_EDGE_URL', 'DOH_BUILTIN_ID', 'DOH_BUILTIN_URL',
        'DOH_ALI_ID', 'DOH_ALI_URL', 'DOH_360_ID', 'DOH_DNSPOD_ID', 'DOH_FRESH_DEFAULT_ID']);
      f.load('services/network/DohManager', ['DohManager']);
      f.load('services/topic/PublicMedia', ['PUBLIC_ORIGIN']);
      f.load('services/topic/PublicPageValidator', ['headerValue']);
      f.load('services/network/PublicReadTask', ['PublicReadTask']);
      f.load('services/network/StrictDohRequest', ['StrictDohRequest', 'DOH_LOOKUP_FAILED']);
      f.page.hostContext = () => sandbox;
      f.context.DohResolver.prototype.resolve = async (endpoint, host) => {
        lookups.push([endpoint, host]); return ['192.0.2.42'];
      };
      const createSession = f.context.rcp.createSession;
      f.context.rcp.createSession = options => {
        assert.equal(f.bridge.downloadContext, sandbox, 'native I/O must already have the Root sandbox');
        const session = createSession(options), fetch = session.fetch;
        session.fetch = request => { configurations.push(request.configuration ?? options.requestConfiguration); return fetch.call(session, request); };
        return session;
      };
      f.context.DohManager.init(sandbox);
      const policy = f.context.DohProfiles.publicReadDns(sandbox);
      if (mode === 'auto') assert.equal(policy, 'https://selected-resolver.test/dns-query');
      else assert.equal(policy.endpoint, 'https://selected-resolver.test/dns-query');
      f.page.prepareTransport();
      await f.page.nativeSessionTask;
      assert.equal(f.bridge.downloadContext, sandbox);
      assert.equal(f.page.nativeGuest, kind === 'guest');
      assert.equal(f.context.LoginGate.isLoggedIn(), kind === 'account');
      assert.equal(f.page.hasCheckedSession, true);
      assert.equal(f.bridge.canFetch(), true);
      const path = kind === 'guest' ? '/latest.json' : '/t/42.json';
      const result = await f.bridge.getJson(path);
      assert.equal(result.success, true);
      assert.equal(JSON.parse(result.data).id, 42);
      assert.deepEqual(f.wire.map(row => row.url), kind === 'guest' ? ['https://linux.do/latest.json'] :
        ['https://linux.do/session/current.json', 'https://linux.do/t/42.json']);
      assert.deepEqual(lookups, kind === 'guest' ? [['https://selected-resolver.test/dns-query', 'linux.do']] :
        [['https://selected-resolver.test/dns-query', 'linux.do'], ['https://selected-resolver.test/dns-query', 'linux.do']]);
      assert.equal(configurations.length, kind === 'guest' ? 1 : 2);
      for (const config of configurations) {
        assert.deepEqual([...config.dns.dnsRules('linux.do', 443)], ['192.0.2.42']);
        assert.deepEqual([...config.dns.dnsRules('other.test', 443)], []);
        assert.equal(config.transfer.autoRedirect, false);
      }
      assert.ok(contexts.length > 0 && contexts.every(context => context === sandbox));
      assert.deepEqual([...persisted], before, 'startup must not rewrite the selected policy');
      assert.deepEqual(errors, []);
      assert.equal(f.context.DohManager.isWebEngineReady(), false);
      assert.equal(f.effects.cookieReads, 0);
      assert.deepEqual(web, []);
      assert.deepEqual(f.web, []);
    });
  }
}
