import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const legal = 'https://resolver.example/query?profile=one';
const bad = [legal + '#section', legal + '&DNS=stale', 'https://resolver.example?profile=one',
  'https://resolver.example\\private/path', 'http://resolver.example/dns-query', 'https://resolver.example:99999/query'];
const good = { id: 'custom-1', name: '我的服务', url: legal, builtin: false };
const legacy = { id: 'custom-2', name: '旧服务', url: bad[0], builtin: false };
const edge = { id: 'builtin-edge', name: '论坛线路 B', url: 'https://edge.47258.xyz/linuxdo', builtin: true };
const preferred = { id: 'builtin-default', name: '论坛线路 A', url: 'https://arkdo.ddd.oaifree.com/query-dns', builtin: true };
const withEdge = () => saved({ doh_servers: JSON.stringify([edge, good, legacy]) });
const saved = (extra = {}) => ({ doh_enabled: true, doh_mode: 'secure_only', doh_active_id: good.id,
  doh_servers: JSON.stringify([good, legacy]), ...extra });
const imports = /^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm;
const errorHint = /(?:检查|重试|重新选择|请选择)/;
const privateParts = /https?:|profile=|\/query|private|section|stale/;
const texts = nodes => nodes.filter(n => n.name === 'Text').map(n => n.args[0]).join(' ');
const button = (nodes, label) => nodes.find(n => n.name === 'Button' && n.args[0] === label);

// Keep the page's actual builder callbacks, including the dialog controller wiring.
// Only the ArkUI runtime, preference store, host, Web and HTTP boundaries are doubles.
function fixture(initial = {}, faults = {}, watchNetwork = false) {
  const values = new Map(Object.entries(initial));
  const committed = new Map(values);
  const writes = [], web = [], logs = [], toast = [], requests = [], measurements = [];
  let flushes = 0, applied = 0, alert, dialog, Dialog, webState;
  const failure = { message: legal, code: 'private' };
  const flush = () => {
    flushes++;
    if (faults.flush) { faults.onFlushFailure?.(values); throw failure; }
    committed.clear();
    for (const [key, value] of values) committed.set(key, value);
  };
  const store = {
    hasSync(key) {
      if (faults.hasOnce === key) { delete faults.hasOnce; throw failure; }
      return values.has(key);
    },
    deleteSync(key) { writes.push(key); values.delete(key); },
    getSync(key, fallback) {
      if (faults.read === key) throw failure;
      if (faults.readOnce === key) { delete faults.readOnce; throw failure; }
      if (faults.afterWriteRead === key && writes.includes(key)) { delete faults.afterWriteRead; throw failure; }
      if (faults.afterCommitRead === key && flushes > 0) { delete faults.afterCommitRead; throw failure; }
      return values.has(key) ? values.get(key) : fallback;
    },
    putSync(key, value) {
      writes.push(key);
      if (faults.write === key) throw failure;
      if (faults.ignore !== key) values.set(key, value);
      if (faults.afterWrite === key) { delete faults.afterWrite; throw failure; }
    },
    flush, flushSync: flush
  };
  if (faults.asyncOnly) { delete store.flushSync; store.flush = async () => flush(); }
  const log = (...args) => logs.push(args);
  const host = {}, ui = { getHostContext: () => host, showAlertDialog: props => { alert = props; } };
  const f = uiFixture({
    preferences: { getPreferencesSync() { if (faults.open) throw failure; return store; } },
    webview: { SecureDnsMode: { OFF: 0, AUTO: 1, SECURE_ONLY: 2 }, WebviewController: {
      initializeWebEngine() { web.push('init'); },
      setHttpDns(mode, url) { web.push([mode, url]); if (faults.web) throw failure; webState = [mode, url]; }
    } },
    http: { RequestMethod: { GET: 'GET' }, HttpDataType: {}, createHttp() {
      const call = {}; requests.push(call);
      return { enableAutoCookie() {}, async request(url) { call.url = url; throw failure; }, destroy() { call.closed = true; } };
    } },
    util: { Type: {}, Base64Helper: class {
      encodeToStringSync(packet) { measurements.push(packet); return Buffer.from(packet).toString('base64'); }
    } },
    AppConstants: { HOST: 'linux.do' }, LINUX_DO_HOST: 'linux.do', Log: { i: log, e: log },
    DEFAULT_ACCENT: { color: 'selected', fill: 'fill' }, TextAlign: {}, ToggleType: {}, DialogAlignment: {},
    Scroller: class {}, CARD_PADDING: 12, CARD_GAP: 8, PAGE_MARGIN: 8, BuildProfile: { DEBUG: true },
    HdsNavigationTitleMode: {}, NavigationMode: {}, LayoutSafeAreaType: {}, LayoutSafeAreaEdge: {}, HitTestMode: {},
    ImmersiveLightArea: {}, requiresHdsLayoutSafeAreaAvoidance() {}, requiresHdsComponentSafeArea() {}, buildImmersiveTitleBarStyle() {},
    immersiveTitleBarContentTopSpacer: () => 0, promptToast: (_, message) => toast.push(message),
    dialogProps: props => props, CustomDialogController: class {
      constructor(options) { this.props = options.builder; }
      open() { dialog = Object.assign(new Dialog(), this.props, { controller: this }); }
      close() { dialog = undefined; }
    }
  });
  for (const name of ['Circle', 'TextInput', 'Toggle', 'HdsNavigation']) f.context[name] = f.component(name);
  for (const module of ['PublicDnsPolicy', 'DohProfiles', 'DnsWire', 'PublicReadTask', 'DohResolver', 'RcpSessionPool']) f.load(`services/network/${module}`);
  for (const name of ['DohManager', 'DohSpeedTester']) {
    const source = readEts(`services/network/${name}`).replace(imports, '').replace(/^export /gm, '');
    f.context[name] = f.run(`(() => { ${source}\nreturn ${name}; })()`);
  }
  function pages(name, exports) {
    const source = readEts(`views/pages/${name}`).replace(imports, '')
      .replace(/^  @Styles[\s\S]*?^  }/gm, '').replace(/@(?:Component|CustomDialog|Builder)\s*/g, '')
      .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
      .replace(/(?:export )?struct /g, 'class ').replace(/builder: AddDohDialog\(/g, 'builder: dialogProps(');
    return f.run(`(() => { ${lower(source)}\nreturn {${exports}}; })()`);
  }
  const doh = pages('DohSettingsPage', 'DohSettingsPage, AddDohDialog');
  Dialog = doh.AddDohDialog;
  const { NetworkSettingsPage } = pages('NetworkSettingsPage', 'NetworkSettingsPage');
  const page = Object.assign(new doh.DohSettingsPage(), { getUIContext: () => ui, onDohApplied: () => applied++ });
  let releaseNetwork;
  if (watchNetwork) {
    f.context.CurrentSite.subscribe = () => () => {};
    f.context.connection = {
      getDefaultNetSync: () => ({ netId: 0 }), getDefaultHttpProxy: async () => ({ host: '', port: 0, exclusionList: [] }),
      createNetConnection: () => ({ on() {}, register() {}, unregister() {} })
    };
    f.load('services/session/SessionEventBus');
    f.load('services/network/NativeNetworkLifecycle');
    releaseNetwork = f.run('NativeNetworkLifecycle.acquire()');
    const root = readEts('views/pages/RootTabPage');
    const actions = [...root.matchAll(/onDohApplied: \(\) => \{\s*(this\.reloadHostForDoh\([^)]*\);)\s*\}/g)];
    assert.equal(actions.length, 2, 'both settings entry points reload the native session');
    assert.equal(actions[0][1], actions[1][1]);
    const reload = method(root, 'reloadHostForDoh').replace('private ', '');
    page.onDohApplied = f.run(`new (class { ${reload} apply = (): void => { ${actions[0][1]} }; })().apply`);
  }
  const network = Object.assign(new NetworkSettingsPage(), { getUIContext: () => ui, nativeGuest: true });
  const manager = f.context.DohManager;
  const policy = () => f.run('DohProfiles.publicReadDns({})');
  const beforeBoot = policy();
  f.load('platform/web/VisibleWebDns');
  const openWeb = () => manager.ensureWebEngine(host, f.run('new VisibleWebDns()'));
  manager.init(host);
  if (faults.firstPageListRead) faults.readOnce = 'doh_servers';
  page.aboutToAppear(); network.aboutToAppear();
  function render(view = page, method = 'build') {
    f.nodes.length = 0; view[method](); return [...f.nodes];
  }
  function row(label) {
    const title = render().find(n => n.name === 'Text' && n.args[0] === label);
    assert.ok(title, `row ${label} is visible`);
    return title.parent.parent;
  }
  function rowButton(label, type) {
    const parent = row(label).parent;
    return f.nodes.find(n => n.parent === parent && n.name === 'Button' && n.args[0].type === type);
  }
  return { page, manager, host, openWeb, values, writes, web, logs, toast, faults, requests, measurements, beforeBoot, policy, render,
    committed, reopen: () => fixture(Object.fromEntries(committed)), webState: () => webState,
    tester: f.context.DohSpeedTester, app: f.context.AppConstants,
    changeNetwork: () => f.run('DohResolver.invalidateConfiguration()'),
    changeAccount: () => f.run('SessionEventBus.notifySessionChanged()'), releaseNetwork,
    applied: () => applied, flushes: () => flushes, dialogOpen: () => !!dialog,
    status: () => texts(render(page, 'EnableCard')), hint: () => texts(render(page, 'ModeCard')),
    summary() { network.onShownRefresh(); return texts(render(network)); },
    add(url, name = '') {
      if (!dialog) {
        const menu = render().find(n => n.name === 'HdsNavigation').props.titleBar.content.menu;
        menu.value.find(item => item.content.label === '添加 DoH').content.action();
      }
      const nodes = render(dialog, 'build'), inputs = nodes.filter(n => n.name === 'TextInput');
      inputs[0].props.onChange(name); inputs[1].props.onChange(url); button(nodes, '添加').props.onClick();
    },
    select: name => row(name).props.onClick(),
    toggle: on => render().find(n => n.name === 'Toggle').props.onChange(on),
    mode: index => render().find(n => n.props.bindMenu).props.bindMenu[index].action(),
    testOne: name => rowButton(name, 'Normal').props.onClick(),
    remove(name) { rowButton(name, 'Circle').props.onClick(); alert.secondaryButton.action(); return alert.message; }
  };
}

function unavailable(s) {
  assert.equal(s.policy(), undefined);
  for (const text of [s.status(), s.hint(), s.summary()]) {
    assert.match(text, /DoH/); assert.match(text, errorHint);
    assert.doesNotMatch(text, /正在使用|使用系统 DNS|已关闭|论坛优选|论坛线路|我的服务|旧服务|已启用/);
  }
  assert.ok(!s.render().some(n => n.name === 'Circle' && n.props.fill === 'selected'));
}

for (const [i, url] of bad.entries()) {
  test(`Add rejects an endpoint rejected by the native reader, keeps editing and echoes nothing (${i})`, () => {
    const s = fixture(saved()), original = [...s.values];
    s.add(`  ${url}  `);
    assert.equal(s.dialogOpen(), true);
    assert.match(s.toast.at(-1), /DoH.*地址|地址.*DoH/);
    assert.doesNotMatch(s.toast.at(-1), /resolver|profile=|private|stale|section/);
    assert.deepEqual([...s.values], original); assert.deepEqual(s.writes, []);
    assert.equal(s.applied(), 0); assert.deepEqual(s.requests, []); assert.deepEqual(s.web, []);
  });
}

test('manager itself rejects invalid additions before persistence, even without the dialog', () => {
  const s = fixture(saved());
  for (const url of bad) assert.equal(s.manager.addServer(s.host, 'name', url), undefined);
  assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0);
});

test('an unnamed custom resolver shows its host once, with a distinct subtitle and named actions', () => {
  const s = fixture(); s.add(legal);
  const reopened = s.reopen(), nodes = reopened.render();
  assert.equal(nodes.filter(n => n.name === 'Text' && n.args[0] === 'resolver.example').length, 1);
  assert.ok(nodes.some(n => n.name === 'Text' && n.args[0] === '自定义 DoH'));
  const actions = nodes.map(n => n.props.accessibilityText).filter(Boolean).join(' ');
  assert.match(actions, /测速.*resolver\.example/); assert.match(actions, /删除.*resolver\.example/);
  assert.doesNotMatch(actions + texts(nodes), privateParts);
  assert.ok(texts(fixture(saved()).render()).includes('我的服务 resolver.example'));
});

test('adding an indistinguishable resolver keeps the dialog open without writing or exposing private paths', () => {
  const s = fixture(); s.add(legal);
  const original = [...s.values], flushed = s.flushes();
  for (const url of [`  ${legal}  `, 'https://resolver.example/second?profile=two']) {
    s.add(url); assert.equal(s.dialogOpen(), true);
    assert.match(s.toast.at(-1), /名称|同名/); assert.doesNotMatch(s.toast.at(-1), privateParts);
    assert.equal(s.flushes(), flushed); assert.deepEqual([...s.values], original);
  }
  s.add('https://resolver.example/second?profile=two', '第二条线路');
  assert.equal(s.dialogOpen(), false); assert.equal(s.flushes(), flushed + 1);
  assert.equal(s.policy(), ''); assert.deepEqual(s.requests, []);
  s.select('第二条线路'); s.toggle(true); assert.equal(s.policy().endpoint, 'https://resolver.example/second?profile=two');
});

test('fresh opt-out → trimmed Add → saved selection → strict → AUTO → OFF uses real preferences and native notifications', () => {
  const s = fixture();
  assert.equal(s.policy(), ''); assert.equal(s.values.get('doh_enabled'), false);
  assert.match(s.status(), /使用系统 DNS/); assert.match(s.summary(), /已关闭/);
  s.add(`  ${legal}  `);
  assert.equal(s.dialogOpen(), false); assert.match(s.toast.at(-1), /已添加/);
  s.select('resolver.example'); assert.equal(s.applied(), 0); assert.equal(s.policy(), '');
  s.toggle(true);
  assert.equal(s.policy().endpoint, legal); assert.equal(s.applied(), 1);
  assert.match(s.status(), /正在使用.*resolver\.example/); assert.match(s.summary(), /resolver\.example/);
  assert.doesNotMatch(texts(s.render()) + s.summary(), privateParts);
  s.mode(0); assert.equal(s.applied(), 2); assert.equal(s.policy(), legal);
  assert.match(s.hint(), /可能.*系统 DNS|回退.*系统 DNS/);
  s.toggle(false); assert.equal(s.applied(), 3); assert.equal(s.policy(), ''); assert.match(s.summary(), /已关闭/);
  assert.deepEqual(s.web, []); assert.deepEqual(s.requests, []);
});

test('strict hint and disclosure describe native requests, explicit in-app Web and the separate manual checks', () => {
  const s = fixture(saved()), text = texts(s.render());
  assert.match(s.hint(), /原生.*论坛|论坛.*原生/); assert.match(s.hint(), /不.*回退.*系统 DNS/);
  assert.match(s.hint(), /失败.*检查.*DoH/); assert.match(text, /应用内.*网页/); assert.match(text, /外部域名/);
  assert.match(text, /所选.*服务.*域名.*网络地址/); assert.match(text, /论坛线路 A.*论坛线路 B.*第三方/);
  assert.match(text, /手动测速.*不会改变/); assert.match(text, /匿名读取.*测速.*HTTPS 连通性/);
  assert.match(text, /系统 HTTP 代理/); assert.match(text, /TUN/);
  assert.match(text, /HTTP 403.*不代表公开话题可读/);
  assert.match(text, /诊断.*不发送登录凭据/); assert.doesNotMatch(text, /访客阅读和登录网页|切换站点/);
});

test('only AUTO discloses the bounded native DNS fallback in both settings views', () => {
  const s = fixture(saved());
  for (const text of [s.hint(), s.summary()]) assert.doesNotMatch(text, /2\.5/);
  s.mode(0);
  for (const text of [s.hint(), s.summary()]) assert.match(text, /2\.5 秒.*未.*地址.*可能.*系统 DNS/);
  s.toggle(false);
  for (const text of [s.hint(), s.summary()]) assert.doesNotMatch(text, /2\.5/);
});

test('URL-like provider names, legacy bad addresses and deletion prompts never expose path or query', () => {
  const s = fixture(saved({ doh_servers: JSON.stringify([{ ...good, name: legal }, { ...legacy, url: bad[3] }]) }));
  assert.doesNotMatch(texts(s.render()) + s.summary(), privateParts);
  assert.doesNotMatch(s.remove('旧服务'), privateParts);
  assert.equal(s.policy().endpoint, legal);
});

test('manual tester blocks invalid URLs before preparing a measurement or creating HTTP', async () => {
  const s = fixture(saved());
  for (const url of [...bad, ` ${legal} `]) {
    const result = await s.tester.test(url);
    assert.equal(result.ok, false); assert.match(result.message, /地址无效|无效.*地址/);
  }
  assert.deepEqual(s.measurements, []); assert.deepEqual(s.requests, []);
});

test('row and bulk speed controls never probe the bad legacy row; legal A/AAAA probes leave settings unchanged and errors private', async () => {
  const s = fixture(saved());
  s.testOne('旧服务'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.requests, []); assert.match(texts(s.render()), /地址无效|无效.*地址/);
  button(s.render(), '一键测速全部').props.onClick(); await new Promise(resolve => setImmediate(resolve));
  const valid = s.requests.filter(r => r.url.startsWith(legal + '&dns='));
  assert.equal(valid.length, 2); assert.ok(s.requests.every(r => r.closed && !r.url.includes('#section')));
  const types = valid.map(r => Buffer.from(new URL(r.url).searchParams.get('dns'), 'base64url')).map(q => q.readUInt16BE(q.length - 4));
  assert.deepEqual(types.sort((a, b) => a - b), [1, 28]);
  assert.equal(s.policy().endpoint, legal); assert.deepEqual(s.writes, []); assert.deepEqual(s.web, []);
  assert.doesNotMatch(JSON.stringify(s.logs), privateParts);
});

test('neither speed control even starts a measurement for a rejected legacy endpoint', async () => {
  const s = fixture(saved()), started = [], measure = s.tester.test;
  s.tester.test = url => { started.push(url); return measure(url); };
  s.testOne('旧服务'); await new Promise(resolve => setImmediate(resolve));
  button(s.render(), '一键测速全部').props.onClick(); await new Promise(resolve => setImmediate(resolve));
  assert.ok(started.includes(legal)); assert.ok(!started.includes(legacy.url));
});

test('a legacy row sharing an id cannot measure or erase another provider under that id', async () => {
  const s = fixture(saved({ doh_servers: JSON.stringify([good, { ...legacy, id: good.id }]) }));
  s.testOne('旧服务'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s.requests, []);
  s.remove('旧服务'); assert.deepEqual(s.writes, []); assert.match(s.toast.at(-1), errorHint);
});

for (const enabled of [true, false]) {
  test(`legacy invalid and duplicate-id rows cannot displace a saved valid choice (enabled=${enabled})`, () => {
    const s = fixture(saved({ doh_enabled: enabled,
      doh_servers: JSON.stringify([good, legacy, { ...good, id: 'dup', name: '重复项' }, { ...good, id: 'dup' }]) }));
    for (const name of ['旧服务', '重复项']) {
      s.select(name); assert.match(s.toast.at(-1), errorHint);
      assert.equal(s.values.get('doh_active_id'), good.id); assert.deepEqual(s.writes, []);
      assert.equal(s.applied(), 0); assert.equal(enabled ? s.policy().endpoint : s.policy(), enabled ? legal : '');
    }
    s.remove('旧服务'); assert.doesNotMatch(texts(s.render()), /旧服务/);
    assert.equal(s.values.get('doh_active_id'), good.id); assert.equal(s.applied(), 0);
  });
}

for (const [name, extra] of Object.entries({ legacy: { doh_active_id: legacy.id }, missing: { doh_active_id: 'gone' },
  duplicate: { doh_servers: JSON.stringify([good, good]) }, unknownMode: { doh_mode: 'unexpected' },
  unknownSwitch: { doh_enabled: 1 }, corrupt: { doh_servers: '[null]' } })) {
  test(`both settings surfaces show actionable, not active or direct, for ${name}`, () => {
    const s = fixture(saved(extra)); unavailable(s);
    assert.deepEqual(s.writes, []); assert.deepEqual(s.web, []); assert.deepEqual(s.requests, []);
  });
}

test('unavailable legacy selection can be replaced deliberately, or disabled without losing the bad row', () => {
  const s = fixture(saved({ doh_active_id: legacy.id }));
  s.select('我的服务'); assert.equal(s.policy().endpoint, legal); assert.match(s.summary(), /我的服务/);
  assert.equal(s.applied(), 1); assert.equal(s.values.get('doh_servers'), saved().doh_servers);
  s.toggle(false); s.values.set('doh_active_id', legacy.id); s.toggle(true);
  assert.doesNotMatch(s.toast.at(-1), /已启用/); assert.match(s.toast.at(-1), errorHint);
  unavailable(s); assert.equal(s.applied(), 3, 'invalidate the prior native session even when enabling blocks reads');
  s.toggle(false); assert.equal(s.policy(), ''); assert.match(s.summary(), /已关闭/);
  assert.match(texts(s.render()), /旧服务/); assert.deepEqual(s.web, []);
});

test('fresh DoH setup puts the neutral preselection first and still requires explicit opt-in', () => {
  const s = fixture({}); assert.equal(s.policy(), '');
  assert.equal(s.page.rows[0].server.id, preferred.id); assert.equal(s.page.rows[0].server.name, preferred.name);
  assert.equal(s.values.get('doh_active_id'), preferred.id); assert.doesNotMatch(texts(s.render()), /论坛优选|论坛备用/);
  s.toggle(true); assert.equal(s.policy().endpoint, preferred.url); assert.equal(s.requests.length, 0);
});

test('the test-only service is disclosed beside the switch before opt-in, after restart and on reselection', () => {
  const s = fixture();
  assert.match(s.status(), /使用系统 DNS.*论坛线路 A.*仅供测试/);
  assert.equal(s.policy(), ''); assert.deepEqual(s.requests, []);
  s.toggle(true);
  const reopened = s.reopen();
  assert.match(reopened.status(), /正在使用.*论坛线路 A.*仅供测试/);
  assert.equal(reopened.policy().endpoint, preferred.url); assert.deepEqual(reopened.writes, []);
  reopened.select(edge.name); assert.doesNotMatch(reopened.status(), /仅供测试/);
  reopened.toggle(false); reopened.select(preferred.name);
  assert.match(reopened.status(), /论坛线路 A.*仅供测试/);
  assert.equal(reopened.policy(), ''); assert.deepEqual(reopened.requests, []);
});

test('test-only disclosure follows the selected endpoint, never a copied display name or id', () => {
  for (const other of [{ ...good, name: preferred.name }, { ...preferred, url: legal }]) {
    const s = fixture(saved({ doh_active_id: other.id, doh_servers: JSON.stringify([other]) }));
    assert.doesNotMatch(s.status(), /仅供测试/); assert.doesNotMatch(s.status(), privateParts);
  }
  const renamed = { ...good, url: preferred.url };
  const s = fixture(saved({ doh_servers: JSON.stringify([renamed]) }));
  assert.match(s.status(), /我的服务.*仅供测试/); assert.doesNotMatch(s.status(), /论坛线路 A|https?:/);
});

test('old presets get neutral labels only on exact built-in matches, without reordering, migration or a DNS change', () => {
  const rows = [{ ...edge, name: '论坛优选' }, { ...good, name: '论坛优选' }, { ...preferred, name: '论坛备用' }];
  const initial = saved({ doh_active_id: edge.id, doh_servers: JSON.stringify(rows) });
  const s = fixture(initial); assert.deepEqual(Object.fromEntries(s.values), initial); assert.deepEqual(s.writes, []);
  assert.equal(s.policy().endpoint, edge.url); assert.match(s.status(), /论坛线路 B/);
  assert.deepEqual(Array.from(s.page.rows.slice(-3), x => x.server.name), [edge.name, '论坛优选', preferred.name]);
  for (const replacement of [{ ...edge, builtin: false }, { ...edge, url: legal }, { ...preferred, url: legal }]) {
    const other = fixture(saved({ doh_active_id: replacement.id, doh_servers: JSON.stringify([{ ...replacement, name: '自定义线路' }]) }));
    assert.match(other.status(), /自定义线路/); assert.deepEqual(other.writes, []);
  }
});

test('deletion reselects only a unique, authentic stored forum preset, in fresh default order', () => {
  for (const [stored, expected] of [[[edge, preferred], preferred], [[preferred], preferred], [[edge], edge],
    [[{ ...preferred, builtin: false }, edge], edge], [[preferred, preferred, edge], edge],
    [[{ ...preferred, url: legal }], undefined], [[edge, edge], undefined], [[], undefined]]) {
    const s = fixture(saved({ doh_servers: JSON.stringify([good, ...stored]) }));
    const prompt = s.remove(good.name);
    assert.match(prompt, /已保存.*论坛线路 A.*论坛线路 B.*重新选择/);
    assert.equal(s.policy()?.endpoint, expected?.url); assert.equal(s.reopen().policy()?.endpoint, expected?.url);
    assert.deepEqual(JSON.parse(s.values.get('doh_servers')), stored);
    assert.equal(s.values.get('doh_active_id'), expected?.id ?? good.id);
  }
});

test('deleting a blocked legacy choice does not silently activate a different resolver', () => {
  const s = fixture(saved({ doh_active_id: legacy.id, doh_servers: JSON.stringify([edge, legacy]) }));
  s.remove('旧服务'); assert.doesNotMatch(texts(s.render()), /旧服务/);
  unavailable(s); assert.equal(s.applied(), 0);
  s.select(edge.name); assert.equal(s.policy()?.endpoint, edge.url); assert.equal(s.applied(), 1);
});

test('choosing a displayed preset missing from a nonempty list cannot rewrite the list or claim success', () => {
  const s = fixture(saved()); s.select('阿里云 DNS');
  assert.deepEqual(s.writes, []); assert.equal(s.policy()?.endpoint, legal);
  assert.match(s.toast.at(-1), errorHint); assert.equal(s.applied(), 0);
});

test('a bad mode is not reported as secure and can be explicitly reset to strict', () => {
  const s = fixture(saved({ doh_mode: 'unknown' }));
  assert.doesNotMatch(s.hint(), /仅 DoH/); s.mode(1);
  assert.equal(s.policy()?.endpoint, legal); assert.equal(s.applied(), 1); assert.match(s.hint(), /仅 DoH/);
});

test('a blank legacy id is never the selected row, including when the active id is blank', () => {
  const s = fixture(saved({ doh_active_id: '', doh_servers: JSON.stringify([{ ...legacy, id: '' }, good]) }));
  unavailable(s); s.toggle(false); s.select('旧服务'); assert.match(s.toast.at(-1), errorHint);
  assert.equal(s.values.get('doh_active_id'), ''); assert.equal(s.policy(), '');
});

for (const flag of [true, 1]) {
  test(`deferred cold init never seeds or downgrades a blocked switch (${flag}) with missing, empty or unreadable servers`, () => {
    for (const raw of [undefined, '', '[]', ' [ ] ', 'unreadable']) {
      const initial = saved({ doh_enabled: flag, doh_active_id: 'builtin-edge', doh_servers: raw });
      if (raw === undefined) delete initial.doh_servers;
      const s = fixture(initial, raw === 'unreadable' ? { read: 'doh_servers' } : {});
      assert.equal(s.beforeBoot, undefined); assert.equal(s.policy(), undefined);
      assert.deepEqual([...s.values], Object.entries(initial)); assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0);
      assert.deepEqual(s.web, []); assert.equal(s.manager.isWebEngineReady(), false); unavailable(s);
    }
  });
}

test('only a deliberate built-in tap recovers a missing / empty list, even if the saved id already matches', () => {
  for (const raw of [undefined, '', '[]', ' [ ] ']) {
    const initial = saved({ doh_active_id: 'builtin-edge', doh_servers: raw });
    if (raw === undefined) delete initial.doh_servers;
    const s = fixture(initial); s.select(edge.name);
    assert.equal(s.policy()?.endpoint, 'https://edge.47258.xyz/linuxdo'); assert.equal(s.applied(), 1);
    assert.match(s.status(), /正在使用.*论坛线路 B/); assert.match(s.summary(), /论坛线路 B/);
    assert.equal(s.values.get('doh_mode'), 'secure_only'); assert.deepEqual(s.web, []);
  }
});

test('explicit OFF remains possible for a malformed switch; valid restarts and OFF selections do not change', () => {
  const s = fixture(saved({ doh_enabled: 'true', doh_servers: '[]' }));
  const off = button(s.render(), '关闭 DoH');
  if (off) off.props.onClick();
  else { assert.equal(s.render().find(n => n.name === 'Toggle').args[0].isOn, true); s.toggle(false); }
  assert.equal(s.policy(), ''); assert.match(s.summary(), /已关闭/); assert.equal(s.applied(), 1);
  for (const initial of [saved(), saved({ doh_mode: 'auto' }), saved({ doh_enabled: false, doh_servers: '', doh_mode: 'auto' })]) {
    const restart = fixture(initial);
    assert.deepEqual(restart.policy(), restart.beforeBoot); assert.deepEqual([...restart.values], Object.entries(initial));
    assert.deepEqual(restart.writes, []); assert.deepEqual(restart.web, []);
  }
});

test('malformed or unreadable lists cannot be replaced with display presets on select or Add', () => {
  for (const raw of ['{', '{}', '[null]', JSON.stringify([good, {}]), 7, 'unreadable']) {
    const initial = saved({ doh_servers: raw });
    const s = fixture(initial, raw === 'unreadable' ? { read: 'doh_servers' } : {});
    s.select('阿里云 DNS'); assert.match(s.toast.at(-1), errorHint);
    s.add(legal); assert.equal(s.dialogOpen(), true); assert.match(s.toast.at(-1), errorHint);
    assert.deepEqual([...s.values], Object.entries(initial)); assert.deepEqual(s.writes, []);
    assert.doesNotMatch(JSON.stringify(s.logs), privateParts); assert.equal(s.applied(), 0);
  }
});

test('a visually empty but invalid JSON array is not permission to reseed', () => {
  const raw = '[\u00a0]';
  const s = fixture(saved({ doh_servers: raw })); s.select(edge.name);
  assert.deepEqual(s.writes, []); assert.equal(s.values.get('doh_servers'), raw); unavailable(s);
});

test('failed preference access or writes do not close Add, log addresses or claim success', () => {
  for (const faults of [{ open: true }, { read: 'doh_id_seq' }, { write: 'doh_servers' }, { ignore: 'doh_servers' }, { flush: true }]) {
    const s = fixture(saved(), faults); s.add(legal, '新服务');
    assert.match(s.toast.at(-1), errorHint); assert.equal(s.dialogOpen(), true);
    assert.doesNotMatch(JSON.stringify([s.logs, s.toast]), privateParts); assert.equal(s.applied(), 0);
    if (faults.open) unavailable(s);
  }
});

for (const [kind, faults] of [['flush failure', { flush: true }], ['ignored counter', { ignore: 'doh_id_seq' }]]) {
  test(`Add retry after ${kind} does not materialize an unconfirmed or duplicate row`, () => {
    const s = fixture(saved(), faults), submit = () => s.add('https://new.test/query', '新服务');
    submit(); assert.equal(s.dialogOpen(), true); assert.equal(s.values.get('doh_servers'), saved().doh_servers);
    faults.flush = false; faults.ignore = undefined;
    submit(); assert.equal(s.dialogOpen(), false);
    assert.equal(JSON.parse(s.values.get('doh_servers')).filter(row => row.name === '新服务').length, 1);
    assert.equal(s.policy()?.endpoint, legal); assert.equal(s.applied(), 0);
  });
}

test('a failed list read after rendering cannot erase stored rows on delete or log the exception', () => {
  const s = fixture(saved()); s.faults.read = 'doh_servers'; s.remove('旧服务');
  assert.deepEqual(s.writes, []); assert.equal(s.values.get('doh_servers'), saved().doh_servers);
  assert.doesNotMatch(JSON.stringify(s.logs), privateParts); assert.match(s.toast.at(-1), errorHint);
});

test('adding to a nonempty custom list neither repairs it with UI presets nor steals an old or orphan id', () => {
  for (const id of [good.id, 'custom-3']) {
    const s = fixture(saved({ doh_active_id: id })); s.add(legal, '另一个');
    const rows = JSON.parse(s.values.get('doh_servers'));
    assert.deepEqual(rows.slice(0, -1), [good, legacy]); assert.ok(![id, good.id, legacy.id].includes(rows.at(-1).id));
    assert.deepEqual(s.policy(), s.beforeBoot); assert.equal(s.applied(), 0);
  }
});

test('failed toggles, switches, mode changes and deletes re-read actual state, without a success toast or reload', () => {
  for (const [key, act] of [['doh_enabled', s => s.toggle(false)], ['doh_active_id', s => s.select('另一个')],
    ['doh_mode', s => s.mode(0)], ['doh_servers', s => s.remove('旧服务')]]) {
    const rows = [good, legacy, { ...good, name: '另一个', id: 'other', url: 'https://other.test/dns-query' }];
    const s = fixture(saved({ doh_servers: JSON.stringify(rows) }), { write: key });
    act(s); assert.match(s.toast.at(-1), errorHint); assert.equal(s.applied(), 0);
    assert.match(s.status(), /正在使用.*我的服务/); assert.equal(s.policy().endpoint, legal);
    assert.doesNotMatch(JSON.stringify(s.logs), privateParts);
  }
});

test('ready-Web apply failure is not a success, but the native change still invalidates once', () => {
  const s = fixture(saved()); assert.equal(s.openWeb(), 'ok');
  s.faults.web = true; s.toggle(false);
  assert.equal(s.policy(), ''); assert.equal(s.applied(), 1); assert.match(s.toast.at(-1), errorHint);
  assert.doesNotMatch(JSON.stringify(s.logs), privateParts);
});

test('an old non-Linux site snapshot still scopes the dedicated resolver, without offering site switching', () => {
  const s = fixture(); s.app.HOST = 'other.test'; s.toggle(true);
  assert.match(s.status(), /当前.*系统 DNS/); assert.match(s.summary(), /当前.*系统 DNS/);
  assert.doesNotMatch(s.status() + s.summary() + s.hint(), /正在使用|切换站点/);
  assert.deepEqual(s.web, []);
});

// Fix 1: the preference cache is visible to native readers before a synchronous flush commits it.
function unchanged(s, initial) {
  assert.deepEqual(Object.fromEntries(s.committed), initial, 'committed preferences');
  assert.deepEqual(Object.fromEntries(s.values), initial, 'cache including key presence');
  assert.equal(s.applied(), 0);
  assert.doesNotMatch(JSON.stringify([s.logs, s.toast]), privateParts);
}

function ready(s) {
  assert.equal(s.openWeb(), 'ok');
  assert.equal(s.web[0], 'init');
  assert.equal(s.web.length, 2);
}

for (const [mode, faults] of [['auto', { readOnce: 'doh_mode' }], ['corrupt', {}]]) {
  test(`I1 OFF with unconfirmed ${mode} preselection saves an explicit strict tap before enable`, () => {
    const s = fixture(saved({ doh_enabled: false, doh_mode: mode }), faults);
    assert.equal(s.policy(), ''); assert.match(s.summary(), /已关闭/);
    const initialHint = s.hint();
    s.mode(1);
    assert.equal(s.committed.get('doh_mode'), 'secure_only'); assert.equal(s.applied(), 0);
    assert.doesNotMatch(initialHint, /仅 DoH|自动/); assert.match(initialHint, /选择|检查/);
    assert.match(s.hint(), /仅 DoH/); assert.equal(s.policy(), '');
    s.toggle(true);
    assert.equal(s.policy()?.endpoint, legal); assert.equal(s.reopen().policy()?.endpoint, legal);
    assert.equal(s.applied(), 1); assert.deepEqual(s.web, []);
  });
}

test('I2 failed AUTO → strict flush restores native cache, then the same tap saves and applies once', () => {
  const initial = saved({ doh_mode: 'auto' }), s = fixture(initial);
  ready(s); s.faults.flush = true; s.mode(1);
  assert.match(s.toast.at(-1), errorHint); unchanged(s, initial);
  assert.equal(s.policy(), legal); assert.equal(s.reopen().policy(), legal); assert.match(s.hint(), /自动/);
  assert.deepEqual(s.webState(), [1, legal]); assert.equal(s.web.length, 2);
  s.faults.flush = false; s.mode(1);
  assert.equal(s.reopen().policy()?.endpoint, legal); assert.equal(s.policy()?.endpoint, legal);
  assert.deepEqual(s.webState(), [2, legal]); assert.equal(s.web.length, 3); assert.equal(s.applied(), 1);
});

for (const [action, act] of [['OFF', s => s.toggle(false)], ['selection', s => s.select(edge.name)],
  ['active deletion', s => s.remove(good.name)], ['inactive deletion', s => s.remove(legacy.name)]]) {
  test(`I2 failed ${action} flush cannot leak through a later unrelated successful flush`, () => {
    const initial = withEdge(), s = fixture(initial);
    ready(s); s.faults.flush = true; act(s);
    assert.match(s.toast.at(-1), errorHint); unchanged(s, initial);
    assert.equal(s.policy()?.endpoint, legal); assert.match(s.status(), /我的服务/);
    assert.deepEqual(s.webState(), [2, legal]); assert.equal(s.web.length, 2);
    s.faults.flush = false; s.mode(0);
    assert.deepEqual(Object.fromEntries(s.reopen().values), { ...initial, doh_mode: 'auto' });
    assert.deepEqual(s.webState(), [1, legal]); assert.equal(s.applied(), 1);
  });
}

for (const fault of ['write', 'ignore', 'afterWrite', 'afterWriteRead']) {
  test(`I2 active deletion restores the original row and selection on second-key ${fault} failure`, () => {
    const initial = withEdge(), s = fixture(initial);
    ready(s); s.faults[fault] = 'doh_active_id'; s.remove(good.name);
    assert.match(s.toast.at(-1), errorHint); unchanged(s, initial);
    assert.equal(s.flushes(), 0); assert.equal(s.web.length, 2); assert.match(texts(s.render()), /我的服务/);
    delete s.faults[fault]; s.remove(good.name);
    assert.doesNotMatch(texts(s.render()), /我的服务/); assert.equal(s.reopen().policy()?.endpoint, edge.url);
    assert.equal(s.applied(), 1); assert.deepEqual(s.webState(), [2, edge.url]);
  });
}

test('I2 a transient active-id read failure cannot be interpreted as permission to delete an inactive row', () => {
  const initial = withEdge(), s = fixture(initial);
  ready(s); s.faults.readOnce = 'doh_active_id'; s.remove(good.name);
  unchanged(s, initial); assert.equal(s.flushes(), 0); assert.equal(s.web.length, 2);
  assert.match(s.toast.at(-1), errorHint); assert.equal(s.policy()?.endpoint, legal);
});

test('I2 failed empty-list recovery restores absent vs empty keys and stays blocked until an explicit retry', () => {
  for (const extra of [{}, { doh_servers: '', doh_active_id: 'gone' }, { doh_servers: '[]', doh_active_id: edge.id }]) {
    for (const faults of [{ flush: true }, { write: 'doh_servers' }, { ignore: 'doh_servers' }]) {
      const initial = { doh_enabled: true, ...extra }, s = fixture(initial, faults);
      s.select(edge.name); assert.match(s.toast.at(-1), errorHint); unchanged(s, initial);
      unavailable(s); unavailable(s.reopen()); assert.deepEqual(s.web, []);
      Object.assign(faults, { flush: false, write: undefined, ignore: undefined });
      s.select(edge.name); assert.equal(s.reopen().policy()?.endpoint, edge.url); assert.equal(s.applied(), 1);
    }
  }
});

test('I2 failed OFF on a malformed switch keeps its actual value, then explicit OFF still works', () => {
  const initial = { doh_enabled: 0 }, s = fixture(initial, { flush: true });
  button(s.render(), '关闭 DoH').props.onClick(); unchanged(s, initial); unavailable(s);
  s.faults.flush = false; button(s.render(), '关闭 DoH').props.onClick();
  assert.equal(s.reopen().policy(), ''); assert.equal(s.applied(), 1); assert.deepEqual(s.web, []);
});

test('I2 undo touches only matching stages, never a newer replacement for the same key', () => {
  const initial = withEdge(), newer = JSON.stringify([good, legacy]);
  const s = fixture(initial, { flush: true, onFlushFailure: cache => cache.set('doh_servers', newer) });
  s.remove(good.name);
  assert.deepEqual(Object.fromEntries(s.values), { ...initial, doh_servers: newer });
  assert.deepEqual(Object.fromEntries(s.committed), initial); assert.equal(s.policy()?.endpoint, legal);
  assert.match(s.toast.at(-1), errorHint); assert.equal(s.applied(), 0);
});

for (const [action, act, expected] of [['mode', s => s.mode(0), [1, legal]],
  ['selection', s => s.select(edge.name), [2, edge.url]]]) {
  test(`I2 confirmed ${action} with failed Web apply retries the same choice without another commit or native invalidation`, () => {
    const s = fixture(withEdge()); ready(s); s.faults.web = true; act(s);
    assert.match(s.toast.at(-1), errorHint); assert.equal(s.applied(), 1);
    assert.deepEqual(s.webState(), [2, legal]); assert.deepEqual(s.web.at(-1), expected);
    const reopened = s.reopen();
    assert.equal(expected[0] === 1 ? reopened.policy() : reopened.policy()?.endpoint, expected[1]);
    const writes = [...s.writes];
    s.faults.web = false; act(s);
    assert.deepEqual(s.webState(), expected); assert.equal(s.web.length, 4);
    act(s); assert.equal(s.web.length, 4, 'a confirmed match is a no-op');
    assert.deepEqual(s.writes, writes); assert.equal(s.flushes(), 1); assert.equal(s.applied(), 1);
    assert.doesNotMatch(JSON.stringify([s.logs, s.toast]), privateParts);
  });
}

for (const [action, act, mode] of [['OFF', s => s.toggle(false), 0], ['delete', s => s.remove(good.name), 2]]) {
  test(`I2 committed ${action} with failed Web apply offers an explicit retry without undoing the save`, () => {
    const s = fixture(withEdge()); ready(s); s.faults.web = true; act(s);
    assert.match(s.toast.at(-1), errorHint); assert.match(s.toast.at(-1), /网页/);
    assert.equal(s.applied(), 1); assert.deepEqual(s.webState(), [2, legal]);
    assert.equal(mode === 0 ? s.reopen().policy() : s.reopen().policy()?.endpoint, mode === 0 ? '' : edge.url);
    const retry = () => button(s.render(), '重试应用到网页');
    assert.ok(retry()); retry().props.onClick(); assert.match(s.toast.at(-1), errorHint); assert.ok(retry());
    s.faults.web = false; retry().props.onClick(); assert.equal(retry(), undefined);
    assert.equal(s.webState()[0], mode); if (mode === 2) assert.equal(s.webState()[1], edge.url);
    assert.equal(s.web.length, 5); assert.equal(s.applied(), 1); assert.equal(s.flushes(), 1);
  });
}

test('I2 a failed save does not revoke a transient owner; a completed restore clears any stale retry', () => {
  const s = fixture(withEdge()), owner = {};
  ready(s); assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
  s.faults.flush = true; s.select(edge.name); assert.equal(s.web.length, 3);
  s.faults.flush = false; s.faults.web = true; s.select(edge.name);
  assert.deepEqual(s.webState(), [1, legal]); assert.equal(s.applied(), 1);
  s.faults.web = false; s.manager.restoreTransientMode(s.host, owner);
  assert.deepEqual(s.webState(), [2, edge.url]);
  const next = {}; s.manager.applyTransientMode(s.host, 'auto', next);
  s.select(edge.name); assert.deepEqual(s.webState(), [1, edge.url]);
  s.manager.restoreTransientMode(s.host, next); assert.deepEqual(s.webState(), [2, edge.url]);
  assert.equal(s.applied(), 1); assert.equal(s.flushes(), 2);
});

for (const key of ['doh_servers', 'doh_id_seq']) {
  test(`I3 Add verifies staged ${key} before flush, restores on read fault and commits exactly once on retry`, () => {
    const initial = saved(), s = fixture(initial, { afterWriteRead: key });
    const submit = () => s.add('https://new.test/query', '新服务');
    submit(); assert.equal(s.dialogOpen(), true); assert.match(s.toast.at(-1), errorHint);
    unchanged(s, initial); assert.equal(s.flushes(), 0); assert.doesNotMatch(texts(s.reopen().render()), /新服务/);
    submit(); assert.equal(s.dialogOpen(), false); assert.equal(s.flushes(), 1);
    const reopened = s.reopen();
    assert.equal(JSON.parse(reopened.values.get('doh_servers')).filter(row => row.name === '新服务').length, 1);
    assert.equal(reopened.values.get('doh_id_seq'), 3); assert.equal(reopened.policy()?.endpoint, legal);
  });
}

test('I3 a display read failure after successful Add commit cannot turn the confirmed save into an open retry', () => {
  const s = fixture(saved(), { afterCommitRead: 'doh_servers' });
  s.add('https://new.test/query', '新服务');
  assert.equal(s.dialogOpen(), false); assert.match(s.toast.at(-1), /已添加/);
  assert.equal(s.flushes(), 1); assert.deepEqual(s.values, s.committed);
  assert.equal(JSON.parse(s.reopen().values.get('doh_servers')).filter(row => row.name === '新服务').length, 1);
});

test('I3 failed Add restores both the absent counter and any previous list and counter, even after staging', () => {
  for (const initial of [{ doh_enabled: true }, saved(), saved({ doh_id_seq: 20 })]) {
    for (const faults of [{ flush: true }, { afterWrite: 'doh_servers' }, { write: 'doh_servers' }]) {
      const s = fixture(initial, faults); s.add(legal);
      assert.equal(s.dialogOpen(), true); unchanged(s, initial);
      assert.deepEqual(Object.fromEntries(s.reopen().values), initial);
    }
  }
});

test('I3 no sync commit capability means no staging or async commit, including seed, recovery and Add', () => {
  const initial = withEdge(), s = fixture(initial, { asyncOnly: true });
  ready(s); s.add(legal); assert.equal(s.dialogOpen(), true); assert.match(s.toast.at(-1), errorHint);
  s.mode(0); s.select(edge.name); s.remove(good.name); s.toggle(false);
  assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0); unchanged(s, initial); assert.equal(s.web.length, 2);
  for (const state of [{}, { doh_enabled: true }]) {
    const cold = fixture(state, { asyncOnly: true }); cold.select(edge.name);
    assert.deepEqual(cold.writes, []); assert.equal(cold.flushes(), 0); unchanged(cold, state);
    assert.equal(cold.policy(), state.doh_enabled ? undefined : ''); assert.deepEqual(cold.web, []);
  }
});

for (const flag of [true, 1, 0]) {
  for (const list of [{}, { doh_servers: '' }]) {
    test(`I4 bare switch ${flag}, list ${'doh_servers' in list ? 'empty' : 'absent'} alone prevents cold seeding`, () => {
      const initial = { doh_enabled: flag, ...list }, s = fixture(initial);
      assert.equal(s.beforeBoot, undefined); assert.equal(s.policy(), undefined);
      unchanged(s, initial); assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0);
      assert.deepEqual(s.web, []); assert.equal(s.manager.isWebEngineReady(), false); unavailable(s);
    });
  }
}

test('I4 a truly fresh opt-out is committed synchronously, and a failed seed cannot strand partial keys', () => {
  const s = fixture(); assert.equal(s.beforeBoot, ''); assert.equal(s.policy(), '');
  assert.equal(s.committed.get('doh_enabled'), false); assert.equal(s.committed.get('doh_active_id'), 'builtin-default');
  assert.ok(JSON.parse(s.committed.get('doh_servers')).some(server => server.id === edge.id && server.url === edge.url));
  assert.deepEqual(s.values, s.committed); assert.deepEqual(s.reopen().writes, []); assert.deepEqual(s.web, []);
  for (const faults of [{ write: 'doh_active_id' }, { flush: true }]) {
    const failed = fixture({}, faults); unchanged(failed, {}); assert.equal(failed.policy(), ''); assert.deepEqual(failed.web, []);
  }
});

test('M1 after a failed list read, rejecting an absent preset recovers the saved rows and keeps measurement state', async () => {
  const initial = saved(), s = fixture(initial, { read: 'doh_servers' });
  unavailable(s); assert.doesNotMatch(texts(s.render()), /我的服务|旧服务/);
  s.testOne(edge.name); await new Promise(resolve => setImmediate(resolve));
  const measured = s.requests.length; assert.equal(measured, 2); assert.match(texts(s.render()), /DoH 解析失败/);
  delete s.faults.read; s.select('阿里云 DNS');
  assert.match(s.toast.at(-1), errorHint); assert.match(s.status(), /正在使用.*我的服务/);
  const rows = texts(s.render()); assert.match(rows, /我的服务/); assert.match(rows, /旧服务/); assert.match(rows, /DoH 解析失败/);
  assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0); assert.equal(s.requests.length, measured);
  assert.deepEqual(Object.fromEntries(s.values), initial); assert.deepEqual(Object.fromEntries(s.committed), initial);
  s.remove(legacy.name); assert.doesNotMatch(texts(s.render()), /旧服务/); assert.equal(s.policy()?.endpoint, legal);
});

test('M1 a one-shot list failure recovers on tapping an already-selected built-in without rewriting or applying it', () => {
  const initial = { ...withEdge(), doh_active_id: edge.id }, s = fixture(initial, { firstPageListRead: true });
  assert.match(s.status(), /正在使用.*论坛线路 B/); assert.doesNotMatch(texts(s.render()), /旧服务/);
  s.select(edge.name); assert.match(texts(s.render()), /旧服务/);
  unchanged(s, initial); assert.deepEqual(s.writes, []); assert.deepEqual(s.web, []);
});

for (const [key, act, next, expected] of [
  ['doh_mode', s => s.mode(0), 'auto', [1, legal]],
  ['doh_active_id', s => s.select(edge.name), edge.id, [2, edge.url]]
]) {
  test(`I2 even when storage refused cache restoration, the same ${key} tap can save again after recovery`, () => {
    const initial = withEdge(), faults = { flush: true, onFlushFailure: () => { faults.write = key; } };
    const s = fixture(initial, faults); ready(s); act(s);
    assert.equal(s.values.get(key), next, 'the store itself rejected undo');
    assert.deepEqual(Object.fromEntries(s.committed), initial); assert.equal(s.reopen().policy()?.endpoint, legal);
    assert.match(s.toast.at(-1), errorHint); assert.doesNotMatch(JSON.stringify([s.toast, s.logs]), privateParts);
    assert.equal(s.web.length, 2); assert.equal(s.applied(), 1, 'native readers really see the changed cache');
    faults.flush = false; delete faults.write; act(s);
    assert.equal(s.committed.get(key), next); assert.equal(s.flushes(), 2);
    assert.deepEqual(s.webState(), expected); assert.equal(s.applied(), 1);
    act(s); assert.equal(s.web.length, 3); assert.equal(s.flushes(), 2);
  });
}

// Fix 2: a whole-store flush can commit a previous selection without applying it to an already ready Web engine.
const retryButton = s => button(s.render(), '重试应用到网页');
const addOther = s => s.add('https://added.example/extra', 'added');
function refuseUndo(s, key, act) {
  s.faults.flush = true;
  s.faults.onFlushFailure = () => { s.faults.write = key; };
  act(s);
  assert.match(s.toast.at(-1), errorHint);
  assert.equal(s.flushes(), 1); assert.notEqual(s.values.get(key), s.committed.get(key));
  delete s.faults.onFlushFailure; delete s.faults.write; delete s.faults.flush;
}

for (const [key, initial, choose, oldWeb, endpoint] of [
  ['doh_mode', { ...withEdge(), doh_mode: 'auto' }, s => s.mode(1), [1, legal], legal],
  ['doh_active_id', withEdge(), s => s.select(edge.name), [2, legal], edge.url]
]) {
  for (const [name, edit, listKeys] of [['Add', addOther, ['doh_id_seq', 'doh_servers']],
    ['inactive delete', s => s.remove(legacy.name), ['doh_servers']]]) {
    test(`I2 refused ${key} undo → ${name} commits the cache → same choice retries Web only once`, () => {
      const s = fixture(initial); ready(s); refuseUndo(s, key, choose);
      assert.deepEqual(Object.fromEntries(s.committed), initial); assert.equal(s.policy()?.endpoint, endpoint);
      assert.equal(s.applied(), 1); assert.equal(retryButton(s), undefined); assert.deepEqual(s.webState(), oldWeb);
      edit(s);
      const reopened = s.reopen(), writes = [key, key, ...listKeys];
      assert.deepEqual(s.values, s.committed); assert.equal(reopened.policy()?.endpoint, endpoint);
      const names = JSON.parse(reopened.values.get('doh_servers')).map(row => row.name);
      assert.equal(names.includes('added'), name === 'Add'); assert.equal(names.includes(legacy.name), name === 'Add');
      assert.deepEqual(s.writes, writes); assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1);
      assert.equal(s.web.length, 2); assert.deepEqual(s.webState(), oldWeb, 'list-only save does not apply Web');
      const retry = retryButton(s); choose(s);
      assert.deepEqual(s.webState(), [2, endpoint]); assert.equal(s.web.length, 3);
      assert.ok(retry); assert.equal(retryButton(s), undefined); choose(s);
      assert.equal(s.web.length, 3); assert.deepEqual(s.writes, writes); assert.equal(s.flushes(), 2);
      assert.equal(s.applied(), 1); assert.deepEqual(s.requests, []);
    });

    test(`I2 successful ${key} → ${name} → unchanged choice does not invent a retry`, () => {
      const s = fixture(initial); ready(s); choose(s); edit(s); choose(s);
      assert.deepEqual(s.webState(), [2, endpoint]); assert.equal(s.web.length, 3);
      assert.deepEqual(s.writes, [key, ...listKeys]); assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1);
      assert.equal(retryButton(s), undefined);
    });
  }
}

test('I2 a failed intervening Add does not expose a retry until commit; its button can retry a Web error', () => {
  const s = fixture(withEdge()); ready(s); refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
  s.faults.flush = true; addOther(s);
  assert.equal(s.dialogOpen(), true); assert.equal(s.reopen().policy()?.endpoint, legal);
  assert.equal(retryButton(s), undefined); assert.equal(s.web.length, 2);
  s.faults.flush = false; addOther(s);
  assert.equal(s.dialogOpen(), false); assert.equal(s.reopen().policy()?.endpoint, edge.url);
  assert.equal(s.web.length, 2); assert.ok(retryButton(s));
  s.faults.web = true; retryButton(s).props.onClick(); assert.deepEqual(s.webState(), [2, legal]);
  assert.match(s.toast.at(-1), errorHint); assert.ok(retryButton(s));
  s.faults.web = false; retryButton(s).props.onClick(); assert.deepEqual(s.webState(), [2, edge.url]);
  assert.equal(retryButton(s), undefined); assert.equal(s.web.length, 4); assert.equal(s.flushes(), 3);
  assert.equal(s.applied(), 1);
});

test('I2 confirmed undo, cold engine, OFF preselection and list-only residue do not create Web work', () => {
  const restored = fixture(withEdge()); ready(restored);
  restored.faults.flush = true; restored.mode(0); restored.faults.flush = false; addOther(restored); restored.mode(1);
  assert.equal(restored.applied(), 0); assert.equal(restored.web.length, 2); assert.equal(retryButton(restored), undefined);
  const cold = fixture(withEdge()); refuseUndo(cold, 'doh_mode', s => s.mode(0)); addOther(cold); cold.mode(0);
  assert.equal(cold.reopen().policy(), legal); assert.deepEqual(cold.web, []); assert.equal(retryButton(cold), undefined);
  for (const [enabled, key, act] of [[false, 'doh_mode', s => s.mode(0)], [false, 'doh_active_id', s => s.select(edge.name)],
    [true, 'doh_servers', s => s.remove(legacy.name)]]) {
    const s = fixture({ ...withEdge(), doh_enabled: enabled }); ready(s); refuseUndo(s, key, act); addOther(s);
    assert.equal(retryButton(s), undefined); assert.equal(s.applied(), 0); assert.equal(s.web.length, 2);
    assert.equal(s.flushes(), 2); assert.equal(s.webState()[0], enabled ? 2 : 0);
  }
});

function pendingEdge() {
  const s = fixture(withEdge()); ready(s); s.faults.web = true; s.select(edge.name); s.faults.web = false;
  assert.equal(s.reopen().policy()?.endpoint, edge.url); assert.deepEqual(s.webState(), [2, legal]);
  assert.equal(s.web.length, 3); assert.ok(retryButton(s));
  return s;
}

for (const action of ['row', 'mode', 'stale callback']) {
  test(`I5 a failed apply then newer transient owner defeats the old ${action} retry until owner restore`, () => {
    const s = pendingEdge(), stale = retryButton(s).props.onClick, owner = {};
    assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
    assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.web.length, 4);
    if (action === 'row') s.select(edge.name);
    else if (action === 'mode') s.mode(1);
    else stale();
    s.manager.restoreTransientMode(s.host, {});
    assert.equal(s.web.length, 4); assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(retryButton(s), undefined);
    s.manager.restoreTransientMode(s.host, owner); s.manager.restoreTransientMode(s.host, owner);
    assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 5);
    assert.deepEqual(s.writes, ['doh_active_id']); assert.equal(s.flushes(), 1); assert.equal(s.applied(), 1);
  });
}

test('I5 an unsuccessful transient acquisition cannot consume the existing explicit retry', () => {
  const s = pendingEdge(), owner = {}; s.faults.web = true;
  assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), false);
  s.faults.web = false; s.manager.restoreTransientMode(s.host, owner); assert.equal(s.web.length, 4);
  retryButton(s).props.onClick(); assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 5);
  assert.equal(retryButton(s), undefined); assert.equal(s.applied(), 1); assert.equal(s.flushes(), 1);
});

for (const recovery of ['owner', 'same choice']) {
  test(`I5 a failed transient restore remains recoverable by ${recovery} without another commit`, () => {
    const s = fixture(withEdge()), owner = {}; ready(s);
    assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
    s.faults.web = true; s.manager.restoreTransientMode(s.host, owner);
    assert.deepEqual(s.webState(), [1, legal]); assert.equal(s.web.length, 4);
    s.faults.web = false;
    if (recovery === 'owner') s.manager.restoreTransientMode(s.host, owner);
    else s.select(good.name);
    assert.deepEqual(s.webState(), [2, legal]); assert.equal(s.web.length, 5);
    s.manager.restoreTransientMode(s.host, owner); s.mode(1); assert.equal(s.web.length, 5);
    unchanged(s, withEdge()); assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0);
  });
}

test('I5 newer acquisition supersedes a failed restore; deliberate new selection still takes effect', () => {
  const s = pendingEdge(), first = {}, next = {};
  assert.equal(s.manager.applyTransientMode(s.host, 'auto', first), true);
  s.faults.web = true; s.manager.restoreTransientMode(s.host, first); s.faults.web = false;
  assert.equal(s.manager.applyTransientMode(s.host, 'auto', next), true);
  s.manager.restoreTransientMode(s.host, first); s.select(edge.name);
  assert.equal(s.web.length, 6); assert.deepEqual(s.webState(), [1, edge.url]);
  s.select(good.name); s.manager.restoreTransientMode(s.host, next);
  assert.equal(s.web.length, 7); assert.deepEqual(s.webState(), [2, legal]); assert.equal(s.reopen().policy()?.endpoint, legal);
  assert.equal(s.applied(), 2); assert.equal(s.flushes(), 2);
});

for (const commit of ['same choice', 'list edit']) {
  test(`I2/I5 newer transient acquired before ${commit} commits a refused undo retains its restore`, () => {
    const s = fixture(withEdge()), owner = {}; ready(s); refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
    assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
    if (commit === 'list edit') addOther(s);
    s.select(edge.name); s.mode(1);
    assert.equal(s.reopen().policy()?.endpoint, edge.url); assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1);
    assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.web.length, 3); assert.equal(retryButton(s), undefined);
    s.manager.restoreTransientMode(s.host, owner); assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 4);
  });
}

for (const mode of ['corrupt', 1]) {
  test(`M2 readable invalid mode ${mode} permits deleting only the unique custom row, still blocked on reopen`, () => {
    const initial = { ...withEdge(), doh_mode: mode }, s = fixture(initial); unavailable(s);
    assert.equal(s.openWeb(), 'dohError'); assert.deepEqual(s.web, ['init']);
    const prompt = s.remove(good.name);
    assert.deepEqual(s.writes, ['doh_servers']); assert.equal(s.flushes(), 1);
    assert.doesNotMatch(prompt, /预选/); assert.match(s.toast.at(-1), /已删除/);
    const expected = { ...initial, doh_servers: JSON.stringify([edge, legacy]) };
    assert.deepEqual(Object.fromEntries(s.values), expected); assert.deepEqual(Object.fromEntries(s.committed), expected);
    const reopened = s.reopen(); unavailable(s); unavailable(reopened);
    assert.doesNotMatch(texts(reopened.render()), /我的服务/); assert.match(texts(reopened.render()), /论坛线路 B/);
    assert.equal(s.applied(), 0); assert.deepEqual(s.web, ['init']); assert.equal(s.manager.hasPendingWebApply(), false);
    assert.deepEqual(s.requests, []); assert.doesNotMatch(JSON.stringify([s.logs, s.toast]), privateParts);
  });
}

for (const fault of ['readOnce', 'read']) {
  test(`M2 ${fault} of mode, switch, id or list cannot authorize deleting a blocked active custom row`, () => {
    for (const key of ['doh_mode', 'doh_enabled', 'doh_active_id', 'doh_servers']) {
      const initial = { ...withEdge(), doh_mode: 'corrupt' }, s = fixture(initial);
      s.faults[fault] = key; s.remove(good.name); delete s.faults[fault];
      assert.match(s.toast.at(-1), errorHint); assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0);
      assert.equal(s.reopen().policy(), undefined); assert.deepEqual(s.web, []);
      assert.deepEqual(Object.fromEntries(s.values), initial); assert.deepEqual(Object.fromEntries(s.committed), initial);
    }
  });
}

test('M2 malformed switch and ambiguous row still block deletion; missing mode retains the real strict default', () => {
  for (const extra of [{ doh_enabled: 1 }, { doh_servers: JSON.stringify([edge, good, { ...good, name: '另一项' }]) }]) {
    const initial = { ...withEdge(), doh_mode: 'corrupt', ...extra }, s = fixture(initial);
    s.remove(good.name); unchanged(s, initial); assert.match(s.toast.at(-1), errorHint); unavailable(s);
    assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0); assert.deepEqual(s.web, []);
  }
  const initial = withEdge(); delete initial.doh_mode;
  const s = fixture(initial); ready(s); s.remove(good.name);
  assert.deepEqual(s.writes, ['doh_servers', 'doh_active_id']); assert.equal(s.reopen().policy()?.endpoint, edge.url);
  assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.applied(), 1); assert.equal(s.flushes(), 1);
});

test('I2 a one-shot profile read fault during refused undo cannot discard the later Web retry', () => {
  const s = fixture({ ...withEdge(), doh_mode: 'auto' }); ready(s);
  s.faults.flush = true;
  s.faults.onFlushFailure = () => { s.faults.write = 'doh_mode'; s.faults.readOnce = 'doh_servers'; };
  s.mode(1); assert.equal(s.committed.get('doh_mode'), 'auto'); assert.equal(s.policy()?.endpoint, legal);
  delete s.faults.write; delete s.faults.flush; addOther(s);
  assert.equal(s.reopen().policy()?.endpoint, legal); assert.deepEqual(s.webState(), [1, legal]);
  s.mode(1); assert.deepEqual(s.webState(), [2, legal]); assert.equal(s.web.length, 3);
  assert.equal(s.applied(), 1); assert.equal(s.flushes(), 2);
});

test('I2 undo that throws after restoring the old value does not manufacture a retry on the next list commit', () => {
  const s = fixture(withEdge()); ready(s); s.faults.flush = true;
  s.faults.onFlushFailure = () => { s.faults.afterWrite = 'doh_mode'; };
  s.mode(0); unchanged(s, withEdge()); assert.match(s.toast.at(-1), errorHint);
  delete s.faults.flush; addOther(s); s.mode(1);
  assert.equal(s.web.length, 2); assert.equal(retryButton(s), undefined); assert.equal(s.applied(), 0);
  assert.equal(s.flushes(), 2); assert.equal(s.reopen().policy()?.endpoint, legal);
});

test('I2/I5 same selection cannot commit an unrelated failed inactive deletion or displace a transient owner', () => {
  const s = fixture(withEdge()), owner = {}; ready(s);
  assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
  refuseUndo(s, 'doh_servers', x => x.remove(legacy.name)); s.select(good.name); s.mode(1);
  assert.equal(s.flushes(), 1); assert.deepEqual(Object.fromEntries(s.committed), withEdge());
  assert.deepEqual(s.writes, ['doh_servers', 'doh_servers']); assert.deepEqual(s.webState(), [1, legal]);
  s.manager.restoreTransientMode(s.host, owner); assert.deepEqual(s.webState(), [2, legal]);
  assert.equal(s.web.length, 4); assert.equal(s.applied(), 0);
});

for (const variant of ['absent strict default', 'one-shot read fault']) {
  test(`I5 same strict tap with ${variant} after a transient acquisition is not a new setting`, () => {
    const initial = withEdge(), owner = {};
    if (variant === 'absent strict default') delete initial.doh_mode;
    const s = fixture(initial); ready(s); s.faults.web = true; s.select(edge.name); s.faults.web = false;
    assert.ok(retryButton(s)); assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
    if (variant === 'one-shot read fault') s.faults.readOnce = 'doh_mode';
    s.mode(1); assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.web.length, 4);
    assert.deepEqual(s.writes, ['doh_active_id']); assert.equal(s.flushes(), 1); assert.equal(s.applied(), 1);
    assert.deepEqual(Object.fromEntries(s.committed), { ...initial, doh_active_id: edge.id });
    s.manager.restoreTransientMode(s.host, owner); assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 5);
  });
}

// Fix 3: confirmation belongs to the edited choice, not whichever unchanged control is tapped first.
function unconfirmedEdge(implicit) {
  const initial = withEdge(), owner = {};
  if (implicit) delete initial.doh_mode;
  const s = fixture(initial); ready(s); refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
  assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
  assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.applied(), 1);
  return { s, initial, owner };
}

for (const implicit of [true, false]) {
  for (const first of ['mode', 'server', 'inactive delete']) {
    test(`I5 unconfirmed edge + newer owner: ${implicit ? 'implicit' : 'explicit'} strict, ${first} first`, () => {
      const { s, initial, owner } = unconfirmedEdge(implicit);
      if (first === 'mode') {
        s.mode(1);
        assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id']); assert.equal(s.flushes(), 1);
        assert.deepEqual(Object.fromEntries(s.committed), initial); assert.equal(s.manager.hasUnconfirmedEdits(), true);
      } else if (first === 'server') s.select(edge.name);
      else s.remove(legacy.name);
      assert.equal(s.web.length, 3); assert.deepEqual(s.webState(), [1, edge.url]);
      s.select(edge.name); s.mode(1); s.select(edge.name);
      const reopened = s.reopen(); assert.equal(reopened.policy()?.endpoint, edge.url);
      assert.equal(reopened.values.has('doh_mode'), !implicit); assert.equal(s.manager.hasUnconfirmedEdits(), false);
      assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id', first === 'inactive delete' ? 'doh_servers' : 'doh_active_id']);
      assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1); assert.equal(retryButton(s), undefined);
      assert.equal(s.web.length, 3); assert.deepEqual(s.webState(), [1, edge.url]);
      s.manager.restoreTransientMode(s.host, owner); s.manager.restoreTransientMode(s.host, owner);
      assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 4);
    });
  }
}

for (const [key, choose, endpoint] of [['doh_mode', s => s.mode(1), legal],
  ['doh_active_id', s => s.select(edge.name), edge.url]]) {
  for (const ensure of ['read fault', 'Web fault', 'success', 'failure then owner']) {
    for (const list of [false, true]) {
      test(`first ensure after cold ${key} undo refusal: ${ensure}, ${list ? 'inactive delete' : 'direct confirmation'}`, () => {
        const initial = withEdge(), owner = {};
        if (key === 'doh_mode') initial.doh_mode = 'auto';
        const s = fixture(initial); refuseUndo(s, key, choose);
        assert.equal(s.policy()?.endpoint, endpoint); assert.deepEqual(Object.fromEntries(s.committed), initial);
        assert.equal(s.applied(), 1); assert.deepEqual(s.web, []); assert.equal(retryButton(s), undefined);
        if (ensure === 'read fault') s.faults.read = 'doh_servers';
        else if (ensure !== 'success') s.faults.web = true;
        assert.equal(s.openWeb(), ensure === 'success' ? 'ok' : 'dohError');
        delete s.faults.read; delete s.faults.web;
        assert.equal(s.manager.isWebEngineReady(), true); assert.equal(s.manager.hasPendingWebApply(), false);
        assert.deepEqual(s.web, ensure === 'read fault' ? ['init'] : ['init', [2, endpoint]]);
        assert.deepEqual(s.webState(), ensure === 'success' ? [2, endpoint] : undefined);
        const transient = ensure === 'failure then owner', retry = ensure !== 'success' && !transient;
        if (transient) assert.equal(s.manager.applyTransientMode(s.host, 'auto', owner), true);
        const before = [...s.web];
        if (list) s.remove(legacy.name);
        assert.deepEqual(s.web, before); assert.equal(s.flushes(), list ? 2 : 1);
        const offered = !!retryButton(s); choose(s);
        assert.deepEqual(s.webState(), [transient ? 1 : 2, endpoint]); assert.equal(offered, list && retry);
        assert.equal(s.reopen().policy()?.endpoint, endpoint); assert.deepEqual(s.values, s.committed);
        assert.equal(s.manager.hasUnconfirmedEdits(), false); assert.equal(retryButton(s), undefined);
        choose(s); assert.equal(s.web.length, before.length + Number(retry));
        s.manager.restoreTransientMode(s.host, owner); s.manager.restoreTransientMode(s.host, owner);
        assert.deepEqual(s.webState(), [2, endpoint]); assert.equal(s.web.length, before.length + Number(retry || transient));
        assert.deepEqual(s.writes, [key, key, list ? 'doh_servers' : key]); assert.equal(s.flushes(), 2);
        assert.equal(s.applied(), 1); assert.deepEqual(s.requests, []);
        assert.doesNotMatch(JSON.stringify([s.logs, s.toast]), privateParts);
      });
    }
  }
}

test('I5 a profile read fault on the strict menu cannot materialize an implicit mode or consume ID confirmation', () => {
  for (const key of ['doh_mode', 'doh_enabled', 'doh_servers', 'doh_active_id']) {
    const { s, owner } = unconfirmedEdge(true);
    s.faults.readOnce = key; s.mode(1); assert.match(s.toast.at(-1), errorHint);
    assert.equal(s.flushes(), 1); assert.equal(s.values.has('doh_mode'), false); assert.equal(s.applied(), 1);
    s.select(edge.name); assert.equal(s.reopen().policy()?.endpoint, edge.url);
    assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id', 'doh_active_id']); assert.equal(s.flushes(), 2);
    assert.equal(s.web.length, 3); s.manager.restoreTransientMode(s.host, owner);
    assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 4);
  }
});

test('an unchanged row and a failed policy read do not confirm a different, still outstanding mode', () => {
  const s = fixture({ ...withEdge(), doh_mode: 'auto' }); ready(s); refuseUndo(s, 'doh_mode', x => x.mode(1));
  s.select(good.name); assert.equal(s.flushes(), 1); assert.equal(s.web.length, 2);
  s.faults.readOnce = 'doh_servers'; s.mode(1); assert.match(s.toast.at(-1), errorHint);
  assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']); assert.equal(s.reopen().policy(), legal);
  s.mode(1); assert.equal(s.reopen().policy()?.endpoint, legal); assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1);
  assert.deepEqual(s.webState(), [2, legal]); assert.equal(s.web.length, 3);
});

test('I5 a deliberate mode change during pending ID confirmation still supersedes the owner', () => {
  const { s, owner } = unconfirmedEdge(true); s.mode(0);
  assert.equal(s.reopen().policy(), edge.url); assert.equal(s.applied(), 2); assert.equal(s.flushes(), 2);
  assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id', 'doh_mode']);
  s.manager.restoreTransientMode(s.host, owner); s.mode(0); s.select(edge.name);
  assert.equal(s.web.length, 4); assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.flushes(), 2);
});

test('failed first ensure and failed confirmation leave an explicit Web retry, not another storage retry', () => {
  const s = fixture(withEdge()); refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
  s.faults.web = true; assert.equal(s.openWeb(), 'dohError'); s.select(edge.name);
  assert.equal(s.reopen().policy()?.endpoint, edge.url); assert.equal(s.web.length, 3); assert.ok(retryButton(s));
  assert.match(s.toast.at(-1), /网页/); s.faults.web = false; retryButton(s).props.onClick();
  assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 4); assert.equal(retryButton(s), undefined);
  assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1);
});

test('a failed restore before ID confirmation remains retryable; a failed repeat ensure is not a restore', () => {
  for (const restore of [true, false]) {
    const { s, owner } = unconfirmedEdge(true); s.faults.web = true;
    if (restore) s.manager.restoreTransientMode(s.host, owner);
    else assert.equal(s.openWeb(), 'dohError');
    assert.equal(s.web.length, 4); assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(retryButton(s), undefined);
    s.faults.web = false; s.select(edge.name);
    assert.equal(s.web.length, restore ? 5 : 4); assert.deepEqual(s.webState(), [restore ? 2 : 1, edge.url]);
    s.manager.restoreTransientMode(s.host, owner); assert.deepEqual(s.webState(), [2, edge.url]);
    assert.equal(s.web.length, 5); assert.equal(s.applied(), 1); assert.equal(s.flushes(), 2);
  }
});

test('a failed initial ensure with no outstanding edit does not turn an unchanged choice into a new apply', () => {
  const initial = withEdge(), s = fixture(initial); s.faults.web = true;
  assert.equal(s.openWeb(), 'dohError'); s.faults.web = false;
  s.mode(1); s.select(good.name); assert.equal(s.web.length, 2); assert.equal(retryButton(s), undefined);
  unchanged(s, initial); assert.deepEqual(s.writes, []); assert.equal(s.flushes(), 0);
});

test('I5 repeated strict taps before ID confirmation cannot acquire Web from a newer AUTO owner', () => {
  const { s, owner } = unconfirmedEdge(true); s.mode(1); s.mode(1);
  assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.web.length, 3); assert.equal(s.flushes(), 1);
  s.manager.restoreTransientMode(s.host, owner); s.select(edge.name);
  assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 4); assert.equal(s.flushes(), 2);
  assert.equal(s.reopen().values.has('doh_mode'), false); assert.equal(s.applied(), 1);
});

test('I5 after an unavailable read, a recovered implicit strict tap still leaves the ID for explicit confirmation', () => {
  const { s, owner } = unconfirmedEdge(true);
  s.faults.read = 'doh_mode'; s.mode(1); assert.match(s.toast.at(-1), errorHint); unavailable(s);
  delete s.faults.read; s.mode(1);
  assert.deepEqual(s.webState(), [1, edge.url]); assert.equal(s.flushes(), 1); assert.equal(s.values.has('doh_mode'), false);
  s.select(edge.name); assert.equal(s.reopen().policy()?.endpoint, edge.url); assert.equal(s.flushes(), 2);
  s.manager.restoreTransientMode(s.host, owner); assert.deepEqual(s.webState(), [2, edge.url]); assert.equal(s.web.length, 4);
});

test('I5 repeated read errors on an already unavailable page never authorize the implicit mode write', () => {
  for (const key of ['doh_mode', 'doh_servers', 'doh_enabled', 'doh_active_id']) {
    const { s, owner } = unconfirmedEdge(true); s.faults.read = key;
    s.mode(1); unavailable(s); s.mode(1); assert.match(s.toast.at(-1), errorHint);
    assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id']); assert.equal(s.flushes(), 1);
    delete s.faults.read; s.select(edge.name); assert.equal(s.reopen().policy()?.endpoint, edge.url);
    assert.equal(s.web.length, 3); assert.equal(s.flushes(), 2); assert.equal(s.values.has('doh_mode'), false);
    s.manager.restoreTransientMode(s.host, owner); assert.deepEqual(s.webState(), [2, edge.url]);
  }
});

test('a readable malformed mode can still be repaired explicitly with an unconfirmed ID', () => {
  const s = fixture({ ...withEdge(), doh_mode: 'corrupt' }); refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
  unavailable(s); s.mode(1); assert.equal(s.reopen().policy()?.endpoint, edge.url);
  assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id', 'doh_mode']); assert.equal(s.flushes(), 2);
  assert.deepEqual(s.web, []); assert.equal(s.applied(), 1);
});

test('a successful second ensure after a cold failure clears the need for another apply at confirmation', () => {
  const s = fixture(withEdge()); refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
  s.faults.readOnce = 'doh_servers'; assert.equal(s.openWeb(), 'dohError');
  assert.equal(s.openWeb(), 'ok'); s.select(edge.name); s.select(edge.name);
  assert.deepEqual(s.web, ['init', [2, edge.url]]); assert.equal(s.reopen().policy()?.endpoint, edge.url);
  assert.equal(s.flushes(), 2); assert.equal(s.applied(), 1); assert.equal(retryButton(s), undefined);
});

// Fix 4: saving the pending mode must not depend on repairing an independently blocked server.
for (const [profile, patch] of Object.entries({ empty: { doh_servers: '[]' }, missing: { doh_active_id: 'missing' },
  legacy: { doh_active_id: legacy.id }, duplicate: { doh_servers: JSON.stringify([good, good]) } })) {
  for (const [from, to, index] of [['auto', 'secure_only', 1], ['secure_only', 'auto', 0]]) {
    test(`blocked ${profile} profile: repeat ${to} confirms only that mode and remains unavailable on reopen`, () => {
      const initial = { ...withEdge(), ...patch, doh_mode: from }, s = fixture(initial);
      const expected = { ...initial, doh_mode: to };
      unavailable(s); refuseUndo(s, 'doh_mode', x => x.mode(index)); unavailable(s);
      assert.deepEqual(Object.fromEntries(s.values), expected); assert.deepEqual(Object.fromEntries(s.committed), initial);
      assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
      s.mode(index);
      assert.equal(s.flushes(), 2); assert.equal(s.manager.hasUnconfirmedEdits(), false);
      assert.deepEqual(Object.fromEntries(s.committed), expected); assert.match(s.toast.at(-1), errorHint); unavailable(s);
      s.mode(index); unavailable(s);
      assert.equal(s.flushes(), 2); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode', 'doh_mode']);
      assert.deepEqual(s.values, s.committed); assert.equal(s.applied(), 0); assert.deepEqual(s.web, []);
      const reopened = s.reopen(); unavailable(reopened);
      assert.equal(reopened.beforeBoot, undefined); assert.deepEqual(Object.fromEntries(reopened.values), expected);
      assert.deepEqual(reopened.writes, []); assert.deepEqual(reopened.web, []);
    });
  }
}

for (const fault of ['readOnce', 'read']) {
  test(`blocked mode confirmation fails closed on ${fault} of any profile key`, () => {
    for (const key of ['doh_enabled', 'doh_mode', 'doh_active_id', 'doh_servers']) {
      const initial = saved({ doh_mode: 'auto', doh_servers: '[]' }), s = fixture(initial);
      refuseUndo(s, 'doh_mode', x => x.mode(1)); s.faults[fault] = key; s.mode(1);
      if (fault === 'read') s.mode(1);
      assert.equal(s.flushes(), 1, key); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']);
      assert.deepEqual(Object.fromEntries(s.committed), initial); assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
      assert.match(s.toast.at(-1), errorHint); unavailable(s); assert.deepEqual(s.web, []);
    }
  });
}

test('blocked implicit strict is never a confirmation, even if the pending mode key disappeared', () => {
  for (const pending of [true, false]) {
    const initial = saved({ doh_mode: 'auto', doh_servers: '[]' });
    if (!pending) delete initial.doh_mode;
    const s = fixture(initial);
    if (pending) { refuseUndo(s, 'doh_mode', x => x.mode(1)); s.values.delete('doh_mode'); }
    s.mode(1); s.mode(1); unavailable(s);
    assert.equal(s.values.has('doh_mode'), false); assert.deepEqual(Object.fromEntries(s.committed), initial);
    assert.deepEqual(s.writes, pending ? ['doh_mode', 'doh_mode'] : []); assert.equal(s.flushes(), Number(pending));
    assert.equal(s.applied(), 0); assert.deepEqual(s.web, []);
  }
});

test('blocked equal explicit mode cannot commit an outstanding ID; the actual row can still repair it', () => {
  const initial = withEdge(), s = fixture(initial);
  refuseUndo(s, 'doh_active_id', x => x.select(edge.name));
  s.values.set('doh_servers', '[]'); s.mode(1); unavailable(s); s.mode(1); s.mode(1);
  assert.deepEqual(s.writes, ['doh_active_id', 'doh_active_id']); assert.equal(s.flushes(), 1);
  assert.deepEqual(Object.fromEntries(s.committed), initial); assert.equal(s.manager.hasUnconfirmedEdits('doh_active_id'), true);
  s.select(edge.name); s.select(edge.name); s.mode(1);
  assert.equal(s.reopen().policy()?.endpoint, edge.url); assert.equal(s.flushes(), 2); assert.deepEqual(s.web, []);
});

test('a recovered OFF switch still permits the first explicit retry of its pending mode preselection', () => {
  const initial = saved({ doh_enabled: false, doh_mode: 'auto', doh_servers: '[]' }), s = fixture(initial);
  refuseUndo(s, 'doh_mode', x => x.mode(1));
  s.faults.read = 'doh_enabled'; s.mode(1); unavailable(s);
  assert.equal(s.flushes(), 1); assert.deepEqual(Object.fromEntries(s.committed), initial);
  delete s.faults.read; s.mode(1);
  assert.equal(s.flushes(), 2); assert.equal(s.policy(), '');
  assert.deepEqual(Object.fromEntries(s.reopen().values), { ...initial, doh_mode: 'secure_only' });
  s.mode(1); assert.equal(s.flushes(), 2); assert.deepEqual(s.web, []);
});

// Fix 5: undo deletes the new key, but verifying its absence and the first switch reload both fail.
function pendingAfterModeDelete(enabled) {
  const initial = { ...withEdge(), doh_enabled: enabled };
  delete initial.doh_mode;
  const s = fixture(initial);
  s.faults.flush = true;
  s.faults.onFlushFailure = () => { s.faults.hasOnce = 'doh_mode'; s.faults.readOnce = 'doh_enabled'; };
  s.mode(enabled ? 0 : 1);
  delete s.faults.flush; delete s.faults.onFlushFailure;
  assert.equal(s.flushes(), 1); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']);
  assert.deepEqual(Object.fromEntries(s.committed), initial); assert.deepEqual(s.values, s.committed);
  assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true); assert.match(s.status(), /不可用/);
  assert.match(s.toast.at(-1), errorHint); assert.deepEqual(s.web, []);
  return s;
}

for (const [enabled, index, mode] of [[false, 0, 'auto'], [false, 1, 'secure_only'], [true, 0, 'auto']]) {
  test(`recovered ${enabled ? 'ON' : 'OFF'} with no mode key saves the first ${mode} choice`, () => {
    const s = pendingAfterModeDelete(enabled), toastCount = s.toast.length;
    const expected = { ...Object.fromEntries(s.committed), doh_mode: mode };
    s.mode(index);
    assert.equal(s.flushes(), 2); assert.equal(s.manager.hasUnconfirmedEdits(), false);
    assert.deepEqual(Object.fromEntries(s.committed), expected); assert.deepEqual(s.values, s.committed);
    assert.equal(s.toast.length, toastCount); assert.match(s.hint(), index ? /仅 DoH/ : /自动/);
    assert.equal(s.policy(), enabled ? legal : ''); assert.match(s.status(), enabled ? /正在使用/ : /使用系统 DNS/);
    const reopened = s.reopen();
    assert.equal(reopened.beforeBoot, enabled ? legal : ''); assert.deepEqual(Object.fromEntries(reopened.values), expected);
    assert.match(reopened.hint(), index ? /仅 DoH/ : /自动/);
    assert.deepEqual(reopened.writes, []); assert.deepEqual(reopened.web, []);
    s.mode(index); assert.equal(s.flushes(), 2); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode', 'doh_mode']);
    assert.equal(s.applied(), 2); assert.deepEqual(s.web, []);
  });
}

test('recovered ON implicit strict is not a pending explicit strict confirmation after rollback', () => {
  const s = pendingAfterModeDelete(true);
  s.mode(1);
  assert.equal(s.flushes(), 1); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']);
  assert.equal(s.values.has('doh_mode'), false); assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
  const reopened = s.reopen();
  assert.equal(reopened.values.has('doh_mode'), false); assert.equal(reopened.beforeBoot?.endpoint, legal);
  assert.deepEqual(s.web, []);
});

for (const fault of ['readOnce', 'read']) {
  test(`absent pending mode fails closed on ${fault} of switch or mode for either choice`, () => {
    for (const enabled of [false, true]) for (const index of [0, 1]) for (const key of ['doh_enabled', 'doh_mode']) {
      const s = pendingAfterModeDelete(enabled), before = new Map(s.committed);
      s.faults[fault] = key; s.mode(index);
      assert.equal(s.flushes(), 1, key); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']);
      assert.deepEqual(s.values, before); assert.deepEqual(s.committed, before);
      assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true); assert.deepEqual(s.web, []);
    }
  });
}

test('neither a malformed switch nor a failing presence read permits an OFF preselection', () => {
  for (const fault of ['malformed', 'presence']) {
    const s = pendingAfterModeDelete(false);
    if (fault === 'malformed') s.values.set('doh_enabled', 0);
    else s.faults.hasOnce = 'doh_mode';
    s.mode(0);
    assert.equal(s.flushes(), 1); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']);
    assert.equal(s.committed.has('doh_mode'), false); assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
    assert.deepEqual(s.web, []);
  }
});

// Failed AUTO staging on an ON profile whose effective strict mode is implicit.
function rolledBackAuto(server, unavailable, warm = false) {
  const initial = { ...withEdge(), doh_active_id: server.id }; delete initial.doh_mode;
  const s = fixture(initial);
  if (warm) ready(s);
  s.faults.flush = true;
  s.faults.onFlushFailure = () => {
    s.faults.hasOnce = 'doh_mode';
    if (unavailable) s.faults.readOnce = 'doh_enabled';
  };
  s.mode(0); delete s.faults.flush; delete s.faults.onFlushFailure;
  assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
  assert.equal(s.status().includes('不可用'), unavailable); assert.equal(s.flushes(), 1);
  assert.deepEqual(Object.fromEntries(s.values), initial); assert.deepEqual(s.committed, s.values);
  return s;
}
function noModeSave(s) {
  assert.equal(s.flushes(), 1); assert.deepEqual(s.writes, ['doh_mode', 'doh_mode']);
  assert.equal(s.values.has('doh_mode'), false); assert.equal(s.reopen().values.has('doh_mode'), false);
}
for (const server of [edge, good]) {
  for (const unavailable of [true, false]) for (const acquire of [0, 1, 2]) {
    test(`implicit strict ${server.id} unavailable=${unavailable} newer AUTO before tap ${acquire + 1}`, () => {
      const s = rolledBackAuto(server, unavailable), old = {}, current = {};
      ready(s);
      for (let i = 0; i < 4; i++) {
        if (i === acquire) for (const owner of [old, current]) assert.ok(s.manager.applyTransientMode(s.host, 'auto', owner));
        const before = [...s.web]; s.mode(1); assert.deepEqual(s.web, before); noModeSave(s);
      }
      s.manager.restoreTransientMode(s.host, old); assert.deepEqual(s.webState(), [1, server.url]);
      s.manager.restoreTransientMode(s.host, current); s.manager.restoreTransientMode(s.host, current);
      assert.deepEqual(s.web, ['init', [2, server.url], [1, server.url], [1, server.url], [2, server.url]]);
    });
  }
  test(`implicit strict ${server.id} warm rollback marker alone never applies Web`, () => {
    const s = rolledBackAuto(server, false, true);
    s.mode(1); s.mode(1); noModeSave(s); assert.deepEqual(s.web, ['init', [2, server.url]]);
  });
  for (const cause of ['first', 'restore']) test(`implicit strict ${server.id} retries genuine ${cause} failure only after readable selection`, () => {
    const s = rolledBackAuto(server, true), owner = {};
    if (cause === 'first') {
      s.faults.web = true; assert.equal(s.openWeb(), 'dohError');
    } else {
      ready(s); assert.ok(s.manager.applyTransientMode(s.host, 'auto', owner));
      s.faults.web = true; s.manager.restoreTransientMode(s.host, owner);
    }
    const before = [...s.web]; s.mode(1); assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
    for (const [fault, key] of [['hasOnce', 'doh_mode'], ['readOnce', 'doh_active_id'], ['readOnce', 'doh_mode']]) {
      s.faults[fault] = key; s.mode(1); assert.deepEqual(s.web, before); noModeSave(s);
      assert.equal(s.manager.hasUnconfirmedEdits('doh_mode'), true);
    }
    s.mode(1); assert.equal(s.web.length, before.length + 1); noModeSave(s);
    assert.ok(retryButton(s)); delete s.faults.web; s.mode(1); s.mode(1);
    s.manager.restoreTransientMode(s.host, owner);
    assert.deepEqual(s.web, [...before, [2, server.url], [2, server.url]]);
    assert.deepEqual(s.webState(), [2, server.url]); noModeSave(s);
  });
}


test('speed badges distinguish challenges, throttling, denial and upstream errors without changing DNS', async () => {
  const s = fixture(saved()), prior = s.policy().endpoint;
  for (const [status, challenge, badge] of [[403, true, '需验证'], [403, false, '访问受限'], [429, false, '访问受限'],
    [503, false, '服务异常'], [503, true, '需验证'], [200, false, '可达 88ms'], [301, false, '可达 88ms']]) {
    s.tester.test = async () => ({ ok: true, status, challenge, latencyMs: 88, totalMs: 88, message: `HTTP ${status}` });
    s.testOne(good.name); await new Promise(resolve => setImmediate(resolve));
    const row = s.page.rows.find(r => r.server.id === good.id);
    assert.equal(s.page.badgeLabel(row), badge); assert.ok(texts(s.render()).includes(badge));
    assert.equal(row.message, `总计 88ms\nHTTP ${status}`);
    if (status >= 400) assert.equal(s.page.badgeColor(row), '#d99400');
    assert.equal(s.policy().endpoint, prior); assert.equal(s.flushes(), 0);
  }
});

test('diagnostics and measurements expand below the mode menu, and rows below the bulk controls', async () => {
  const s = fixture(), finish = [];
  s.tester.test = () => new Promise(resolve => finish.push(resolve));
  const idle = s.render();
  button(idle, '一键测速全部').props.onClick();
  finish[0]({ ok: true, latencyMs: 12, message: 'first result' });
  await new Promise(resolve => setImmediate(resolve));
  s.page.probeResult = 'probe report';
  s.page.forumResult = 'forum report';
  const shown = s.render();
  const mode = shown.findIndex(n => n.props.bindMenu);
  const first = shown.findIndex(n => n.name === 'Circle');
  assert.ok(mode > 0 && mode < first, 'results must not move the open mode menu');
  for (const report of ['first result', 'probe report', 'forum report']) {
    assert.ok(shown.findIndex(n => n.name === 'Text' && n.args[0] === report) > mode);
  }
  for (const [nodes, action] of [[idle, '一键测速全部'], [shown, '停止测速']]) {
    const index = nodes.indexOf(button(nodes, action));
    assert.ok(index > 0 && index < nodes.findIndex(n => n.name === 'Circle'), action);
  }
  s.page.aboutToDisappear();
});

test('stopping a bulk measurement keeps finished rows and rejects late results even after restarting', async () => {
  const s = fixture(), calls = [], initialWrites = [...s.writes];
  s.tester.test = (url, job) => new Promise(resolve => {
    const call = { resolve, stopped: 0 }; calls.push(call);
    job.cancel = () => call.stopped++;
  });
  button(s.render(), '一键测速全部').props.onClick();
  const result = { ok: true, latencyMs: 12, message: 'completed' };
  calls[0].resolve(result); await new Promise(resolve => setImmediate(resolve));
  const active = s.render();
  assert.match(texts(active), /剩余 4 项/);
  button(active, '停止测速').props.onClick();
  assert.deepEqual(calls.map(c => c.stopped), [0, 1, 1]);
  const stopped = s.render();
  assert.match(texts(stopped), /completed/);
  assert.ok(!stopped.some(n => n.name === 'LoadingProgress'));
  assert.ok(!button(stopped, '停止测速'));
  button(stopped, '一键测速全部').props.onClick();
  for (const c of calls.slice(1, 3)) c.resolve({ ...result, message: 'stale' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 5);
  assert.doesNotMatch(texts(s.render()), /stale/);
  assert.deepEqual(s.writes, initialWrites);
  s.page.aboutToDisappear();
});

test('bulk speed checks cap concurrency, suppress duplicates, release removed rows and discard late replies on exit', async () => {
  const s = fixture({}), calls = [];
  s.tester.test = (url, job) => new Promise(resolve => {
    const call = { url, resolve, stopped: false }; calls.push(call);
    if (job) job.cancel = () => { call.stopped = true; };
  });
  const page = s.page; page.testAll(); page.testAll();
  assert.equal(calls.length, 2);
  const success = { ok: true, status: 403, latencyMs: 7, message: 'HTTP 403' };
  calls[0].resolve(success); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3); assert.equal(page.badgeColor(page.rows[0]), '#d99400');
  page.aboutToDisappear(); assert.ok(calls.slice(1).every(call => call.stopped));
  for (const call of calls.slice(1)) call.resolve(success);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(calls.length, 3);
  assert.ok(page.rows.slice(1).every(row => row.state === 0 && row.message === ''));
});

test('deleting a custom server stops its measurement and never attributes a late result to another row', async () => {
  const s = fixture({}); s.add('https://probe.test/dns-query', 'Probe');
  let stopped = false, finish;
  s.tester.test = (url, job) => new Promise(resolve => { finish = resolve; if (job) job.cancel = () => { stopped = true; }; });
  s.testOne('Probe'); s.remove('Probe'); assert.equal(stopped, true);
  finish({ ok: true, latencyMs: 1, message: 'old endpoint' }); await new Promise(resolve => setImmediate(resolve));
  assert.ok(s.page.rows.every(row => !row.message));
});

for (const reason of ['selection', 'mode', 'network', 'account']) {
  test(`a ${reason} change cancels queued and running measurements without publishing old DNS failures or HEAD replies`, async () => {
    const s = fixture({}, {}, true), calls = [];
    s.toggle(true);
    s.tester.test = (url, job) => new Promise(resolve => {
      const call = { url, resolve, stopped: 0 }; calls.push(call);
      job.cancel = () => { call.stopped++; };
    });
    s.page.testAll(); assert.equal(calls.length, 2);
    const success = { ok: true, status: 200, latencyMs: 21, message: 'measured' };
    calls[0].resolve(success); await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 3); assert.equal(s.page.rows[0].message, 'measured');
    if (reason === 'selection') s.select('阿里云 DNS');
    else if (reason === 'mode') s.mode(0);
    else if (reason === 'network') s.changeNetwork();
    else s.changeAccount();
    assert.deepEqual(calls.map(c => c.stopped), [0, 1, 1]);
    assert.equal(s.page.rows[0].message, reason === 'network' || reason === 'account' ? '' : 'measured');
    assert.ok(s.page.rows.slice(1).every(row => row.state === 0 && !row.message));
    s.testOne('阿里云 DNS'); assert.equal(calls.length, 4);
    calls[1].resolve({ ok: false, latencyMs: -1, message: 'old DNS failure' });
    calls[2].resolve({ ...success, message: 'old HEAD reply' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 4); assert.equal(s.page.rows[1].state, 1);
    assert.doesNotMatch(texts(s.render()), /old DNS|old HEAD/);
    calls[3].resolve(success); await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.page.rows[1].message, 'measured');
    s.page.aboutToDisappear();
    s.releaseNetwork();
  });
}

test('network loss clears forum and diagnostic results only while the settings view is mounted', () => {
  const s = fixture(), page = s.page;
  let stopped = 0;
  const prime = () => {
    page.forumResult = 'old forum'; page.probeResult = 'old probe';
    page.forumReader = page.probe = { cancel() { stopped++; } };
  };
  prime(); s.changeNetwork(); assert.equal(stopped, 2);
  assert.equal(page.forumResult, ''); assert.equal(page.probeResult, '');
  page.aboutToDisappear(); prime(); s.changeNetwork(); assert.equal(stopped, 2);
  page.aboutToAppear(); s.changeNetwork(); assert.equal(stopped, 4);
});
