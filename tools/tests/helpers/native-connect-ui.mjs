import assert from 'node:assert/strict';
import { lower, method, readEts, uiFixture } from './arkui-vm.mjs';

export const settleConnect = () => new Promise(resolve => setImmediate(resolve));
export const connectDeferred = () => Promise.withResolvers();
export const connectData = (title = '当前账号等级要求') => ({
  title, statusLabel: '尚未达标', statusIsMet: false, subtitle: '从等级 2 升至等级 3',
  rings: [{ label: '访问天数', current: '45', target: '/ 50', val: 45, max: 50, met: false }],
  bars: [{ label: '阅读帖子', nums: '120/100', val: 120, max: 100, met: true }],
  quotas: [{ label: '被举报帖子', nums: '1/5', slots: 5, used: 1, met: true }],
  vetos: [{ label: '被禁言', desc: '最近 100 天', value: '0', met: true }],
  hint: '以 Connect 当前页面为准', conclusion: '继续参与社区', conclusionIsMet: false
});

function load(f, path) {
  const source = readEts(path);
  const names = [...source.matchAll(/^export (?:class|enum|const|function) (\w+)/gm)].map(m => m[1]);
  const code = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
  Object.assign(f.context, f.run(`(() => {${code}\nreturn {${names.join(',')}};})()`));
}

// Execute the complete production page/builders and the real account and
// foreground/visibility lifecycle. NativeConnectAccess alone is a boundary
// double: the controller owns its implementation in the shared checkout.
// Held requests deliberately deliver even after pause so the page's own fence
// (rather than a benevolent cancellation mock) must reject old completions.
export function nativeConnectPage(options = {}) {
  const jobs = new Map(), requests = [], accesses = [], events = [], hostContext = {};
  const control = { restore: options.restore ?? { state: 'unavailable' },
    adopt: options.adopt ?? { state: 'ready', data: connectData() },
    dns: { enabled: true, endpoint: 'https://dns.example/dns-query' }, routeActive: true };
  let serial = 0;
  const time = {
    jobs,
    setTimeout(fn, delay) { jobs.set(++serial, { fn, delay }); return serial; },
    clearTimeout(id) { jobs.delete(id); },
    fire(delay) {
      const entry = [...jobs].find(([, job]) => job.delay === delay);
      assert.ok(entry, `scheduled timer: ${delay}`);
      jobs.delete(entry[0]); entry[1].fn();
    }
  };
  const f = uiFixture({ ...time, Log: { i() {}, e() {} },
    SYS_TOP_INSET_KEY: 'top', PAGE_MARGIN: 12, CARD_RADIUS: 16, CARD_PADDING: 16,
    LinuxDoConstants: { CONNECT_URL: 'https://connect.linux.do/' },
    Scroller: class {},
    DohProfiles: { publicReadDns(context) {
      assert.equal(context, hostContext, 'native DNS policy must use this page host context');
      return control.dns;
    } },
    // Legacy page can execute during RED; hidden Web/cookie/JS work is observable.
    WebSessionManager: { configureCookieAccess: () => events.push('configure-web-cookies'),
      applyUserAgent: () => events.push('impersonate-web') },
    webview: { WebviewController: class {
      loadUrl(url) { events.push(['load-web', url]); }
      runJavaScript() { events.push('extract-js'); return Promise.resolve(''); }
    } },
    CONNECT_EXTRACT_SCRIPT: 'old-extract', ConnectLevelParser: { parse: () => null },
    immersiveTitleBarContentTopSpacer: inset => 56 + inset,
    requiresHdsLayoutSafeAreaAvoidance: () => true, requiresHdsComponentSafeArea: () => true,
    buildImmersiveTitleBarStyle: () => ({})
  });
  for (const name of ['ImmersiveLightArea', 'HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType',
    'LayoutSafeAreaEdge', 'HitTestMode', 'TextAlign', 'SymbolRenderingStrategy', 'ProgressType', 'MixedMode', 'CacheMode']) {
    f.context[name] = new Proxy({}, { get: (_, key) => key });
  }
  for (const name of ['Web', 'CreditLoginView', 'PageHeader', 'HdsNavigation', 'Progress']) {
    f.context[name] = f.component(name);
  }
  for (const path of ['common/theme/ThemeAccent', 'common/constants/StorageKeys',
    'services/session/NativeAccountContext', 'services/session/AppStateEventBus',
    'services/credit/CreditReadLifecycle']) load(f, path);
  const Context = f.context.NativeAccountContext, appState = f.context.AppStateEventBus;
  if (options.account !== false) Context.publish(104, 'Alice', () => true);
  appState.notifyForegroundChanged(options.foreground !== false);
  f.context.NativeConnectAccess = class {
    constructor(dns, readable, onRevoked) {
      Object.assign(this, { dns, readable, ready: false, disposed: false });
      this.unsubscribe = Context.subscribe(() => { this.pause(); onRevoked(); });
      accesses.push(this);
    }
    hasAccount() { return !!Context.get(); }
    hasAccountForDisplay() { return !this.disposed && Context.hasCurrent(); }
    isReady() { return this.ready && !this.disposed; }
    pause() {
      this.ready = false; events.push('pause');
      for (const request of requests) if (!request.done) request.cancelled = true;
    }
    dispose() { this.disposed = true; this.unsubscribe(); this.pause(); events.push('dispose'); }
    restore() { return this.request('restore'); }
    adoptVisibleLogin(header) { return this.request('adopt', header); }
    async request(kind, header) {
      const request = { kind, header, dns: this.dns(), readable: this.readable(),
        account: Context.get()?.accountId, done: false, cancelled: false };
      requests.push(request);
      try {
        const response = control[kind];
        const result = await (typeof response === 'function' ? response(request) : response);
        this.ready = result.state === 'ready';
        return result;
      } finally { request.done = true; }
    }
  };
  const source = readEts('views/pages/LevelProgressPage');
  const code = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/@(?:Component|Builder)\s*/g, '')
    .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace('export struct LevelProgressPage', 'class LevelProgressPage');
  const Page = f.run(`(() => {${lower(code)}\nreturn LevelProgressPage;})()`);
  const page = Object.assign(new Page(), {
    isLoggedIn: options.isLoggedIn ?? true, useHostTitleBar: options.host ?? false,
    isRouteActive: () => control.routeActive,
    getUIContext: () => ({ getHostContext: () => hostContext }),
    onBack: () => events.push('back'), onOpenWeb: (...args) => events.push(['open-web', ...args]),
    onOpenDoh: () => events.push('settings')
  });
  const draw = () => { f.nodes.length = 0; page.build(); return f.nodes; };
  const destination = () => { draw(); return f.nodes.find(n => n.name === 'NavDestination'); };
  const show = () => destination()?.props.onShown?.();
  const hide = () => destination()?.props.onHidden?.();
  const mount = (shown = true) => { page.aboutToAppear(); draw(); if (shown) show(); };
  const storage = (key, value) => {
    const declaration = new RegExp(`@StorageProp\\(${key}\\)\\s+@Watch\\('([^']+)'\\)\\s+(?:private )?(\\w+)`).exec(source);
    assert.ok(declaration, `production overlay watch for ${key}`);
    page[declaration[2]] = value; page[declaration[1]]();
  };
  const labels = () => { draw(); return f.nodes.filter(n => n.name === 'Text').map(n => String(n.args[0])).join('\n'); };
  const button = label => { draw(); const node = f.nodes.find(n => n.name === 'Button' && n.args[0] === label);
    assert.ok(node, `rendered button: ${label}`); return node; };
  const login = () => { draw(); return f.nodes.find(n => n.name === 'CreditLoginView')?.args[0]; };
  return { ...f, page, control, requests, accesses, events, time, Context, appState,
    draw, destination, show, hide, mount, storage, labels, button, login };
}

export function connectRegistration() {
  const f = uiFixture();
  f.load('navigation/AppRoutes');
  f.context.LevelProgressPage = f.component('LevelProgressPage');
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  const source = readEts('views/pages/RootTabPage');
  const Registration = f.run(`class Registration {
    ${lower(method(source, 'NavDestinationBuilder'))}
    ${method(source, 'isTopRouteParam')}
    ${method(source, 'popOwnedRoute')}
  }; Registration`);
  const paths = [], links = [];
  const root = Object.assign(new Registration(), {
    activeRoot: true, searchFlowMounted: false, levelProgressScroller: {},
    navPathStack: { size: () => paths.length, getParamByIndex: i => paths[i].param,
      pushPath: info => paths.push(info), pop: () => paths.pop() },
    popNavigation: () => paths.pop(), openWebPage: (...args) => links.push(args)
  });
  const render = param => {
    f.nodes.length = 0; root.NavDestinationBuilder('levelProgress', param);
    const node = f.nodes.find(n => n.name === 'LevelProgressPage');
    assert.ok(node, 'Root level progress destination registration');
    return { args: node.args[0], wrapper: f.nodes.find(n => n.name === 'NavDestination') };
  };
  return { ...f, root, paths, links, render };
}
