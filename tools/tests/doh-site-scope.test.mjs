import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = file => readFileSync(new URL(file, root), 'utf8');
const edge = 'https://edge.47258.xyz/linuxdo';
const fallback = 'https://arkdo.ddd.oaifree.com/query-dns';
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
    putSync: (key, value) => persisted.set(key, value), flush() {}
  };
  const context = vm.createContext({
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
  load('services/site/ForumProvider.ets', ['ForumProvider']);
  load('services/site/ForumPrefs.ets', ['ForumPrefs']);
  load('services/site/CurrentSite.ets', ['CurrentSite']);
  load('services/network/PublicDnsPolicy.ets', ['validDohEndpoint']);
  load('services/network/DohProfiles.ets', ['DohProfiles', 'DohResolveMode', 'PREF_KEY_SERVERS', 'PREF_KEY_ACTIVE_ID',
    'PREF_KEY_ENABLED', 'PREF_KEY_MODE', 'DOH_EDGE_ID', 'DOH_EDGE_URL', 'DOH_BUILTIN_ID', 'DOH_BUILTIN_URL',
    'DOH_ALI_ID', 'DOH_ALI_URL', 'DOH_360_ID', 'DOH_DNSPOD_ID']);
  load('services/network/DohManager.ets', ['DohManager']);
  load('services/site/SiteSwitchCoordinator.ets', ['SiteSwitchCoordinator']);
  context.CurrentSite.init(device);
  return { ...context, context, device, persisted, calls, errors, events, engine: () => engine,
    // Explicitly simulate old in-flight site snapshots to retain defensive DNS
    // scope tests. Production CurrentSite.switchTo no longer allows these.
    legacyActivate: forum => { context.CurrentSite.apply(forum); context.CurrentSite.epochValue++;
      context.CurrentSite.notify(); } };
}

test('fresh installs use system DNS until opt-in, including challenge callbacks and restart', () => {
  for (const selected of ['linux', 'tang', 'discuz', 'meta']) {
    const f = fixture(selected);
    f.DohManager.init(f.device);
    f.DohManager.applyTransientMode(f.device, f.DohResolveMode.AUTO);
    assert.ok(f.calls.length && f.calls.every(call => call.mode === 0), selected);
    assert.equal(f.persisted.get('doh_active_id'), 'builtin-edge');
    assert.equal(f.persisted.get('doh_enabled'), false);
    assert.equal(f.persisted.get('doh_mode'), 'secure_only');
    assert.equal(f.errors.length, 0);
    const restarted = fixture(selected, f.persisted);
    restarted.DohManager.init(restarted.device);
    assert.equal(restarted.engine().mode, 0);
    restarted.DohManager.setEnabled(restarted.device, true);
    assert.deepEqual(restarted.engine(), {mode: 2, url: edge});
  }
});

test('legacy built-in label is corrected without renaming a custom provider or changing selection', () => {
  const prefs = new Map([['doh_enabled',true], ['doh_active_id','builtin-default'], ['doh_servers', JSON.stringify([
    {id:'builtin-default',name:'系统默认',url:fallback,builtin:true},
    {id:'custom1',name:'系统默认',url:'https://resolver.test/dns',builtin:false}
  ])]]);
  const f = fixture('linux',prefs);
  f.DohManager.init(f.device);
  assert.deepEqual(f.engine(), {mode: 2, url: fallback});
  assert.equal(f.DohManager.getActiveServer(f.device).name, '论坛备用');
  assert.equal(f.DohManager.getServers(f.device).find(s => s.id === 'custom1').name, '系统默认');
});

test('missing or unreadable DNS preferences cannot activate a third-party service', () => {
  const f = fixture('linux', new Map([['doh_servers','[]']]));
  f.DohManager.init(f.device);
  assert.equal(f.engine().mode,0);
  f.context.preferences.getPreferencesSync = () => { throw new Error('unavailable'); };
  f.DohManager.applyActive(f.device);
  assert.equal(f.engine().mode,0);
});

test('turning DoH off revokes a live secure-only configuration using an SDK-valid HTTPS argument', () => {
  const f = fixture();
  f.DohManager.init(f.device);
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
  const f = fixture(); f.DohManager.init(f.device);
  f.DohManager.setEnabled(f.device, true);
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
  const f = fixture(); f.DohManager.init(f.device);
  f.DohManager.setEnabled(f.device, true);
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
    const f = fixture(selected); f.legacyActivate(allForums.find(item => item.id === selected)); f.DohManager.init(f.device);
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
  const f = fixture('discuz'); f.legacyActivate(allForums[2]); f.DohManager.init(f.device);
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
  assert.equal(f.persisted.get('doh_active_id'), 'builtin-edge');
});

test('legacy adapter lifecycle applies the new site before child Web creation', () => {
  const f = fixture('', new Map([['native_forums', '[]']])); f.legacyActivate(undefined); f.DohManager.init(f.device);
  f.DohManager.setEnabled(f.device, true);
  assert.equal(f.engine().mode, 0);
  const rootSource = source('views/pages/SiteForumRoot.ets');
  const lifecycle = rootSource.slice(rootSource.indexOf('  aboutToAppear()'), rootSource.indexOf('  build()'));
  const Page = vm.runInContext(stripTypeScriptTypes(`class NativeRoot { ${lifecycle} }; NativeRoot`, { mode: 'transform' }), f.context);
  const page = Object.assign(new Page(), { getUIContext: () => ({ getHostContext: () => f.device }), onBackReady() {}, closeViewer() {} });
  f.legacyActivate( allForums[1]);
  page.aboutToAppear();
  assert.equal(f.engine().mode, 0);
  f.legacyActivate( allForums[0]);
  assert.equal(f.engine().mode, 2);
  page.aboutToDisappear();
  f.legacyActivate( allForums[2]);
  page.aboutToAppear();
  assert.equal(f.engine().mode, 0);
  page.aboutToDisappear();
});

test('Discourse root applies the selected resolver before initializing its child hosts', () => {
  const f = fixture(); f.DohManager.init(f.device);
  f.DohManager.setEnabled(f.device, false);
  f.persisted.set('doh_enabled', true);
  const rootSource = source('views/pages/RootTabPage.ets');
  const prepareStart = rootSource.indexOf('  private prepareTransport(');
  const start = rootSource.indexOf('  aboutToAppear()');
  const end = rootSource.indexOf('    this.ensureIconSymbolsLoaded();', start);
  const beginning = rootSource.slice(prepareStart, end) + '\n  }';
  const Page = vm.runInContext(stripTypeScriptTypes(`class DiscourseRoot { ${beginning} }; DiscourseRoot`, { mode: 'transform' }), f.context);
  const page = Object.assign(new Page(), { hostContext: () => f.device, currentUser: {id: 1} });
  page.aboutToAppear();
  assert.equal(f.engine().mode, 2);
  assert.equal(page.activeRoot, true);
});
