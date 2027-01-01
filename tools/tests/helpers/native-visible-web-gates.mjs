import { lower, readEts, uiFixture } from './arkui-vm.mjs';

// Full production components/services. Only ArkUI and OS/ArkWeb boundaries are
// synthetic; in particular neither NativeAccountContext nor WSM is replaced.
export const entries = ['login', 'cf', 'web', 'credit', 'connect'];
const componentPaths = {
  login: ['views/pages/LoginPage', 'LoginPage'],
  cf: ['views/pages/CfChallengePage', 'CfChallengePage'],
  web: ['views/pages/WebViewPage', 'WebViewPage'],
  credit: ['views/components/CreditLoginView', 'CreditLoginView'],
  connect: ['views/components/CreditLoginView', 'CreditLoginView']
};
const imports = /^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm;

export function fixture(entry = 'login', options = {}) {
  const events = [], logs = [], intervals = new Map(), timeouts = new Map(), storage = new Map();
  const errors = { engine: false, dns: false, store: false, restrict: false, private: false,
    cookieRead: false, deleteName: '', cookieSave: false, refresh: false };
  const config = { thirdParty: true, readable: false, ignoreDeletion: false,
    saveGate: undefined, windowGate: undefined, customUserAgent: '', userAgent: 'ArkWeb/actual-engine-agent' };
  const jar = new Map([['_t', 'old-http-only-token'], ['_forum_session', 'old-http-only-session'],
    ['cf_clearance', 'existing-clearance'], ['preference', 'keep']]);
  const store = new Map([['doh_enabled', true], ['doh_active_id', 'builtin-edge'], ['doh_mode', 'secure_only']]);
  let sequence = 0;
  const win = { on: (...args) => events.push(['window-on', ...args]),
    off: (...args) => events.push(['window-off', ...args]) };
  const webview = {
    SecureDnsMode: { OFF: 0, AUTO: 1, SECURE_ONLY: 2 },
    WebviewController: class {
      static initializeWebEngine() { events.push(['engine']); if (errors.engine) throw Error('engine unavailable'); }
      static setHttpDns(mode, endpoint) { events.push(['dns', mode, endpoint]); if (errors.dns) throw Error('dns unavailable'); }
      loadUrl(address) { events.push(['load', address]); }
      refresh() { events.push(['refresh']); if (errors.refresh) throw Error('refresh unavailable'); }
      stop() { events.push(['stop']); }
      setCustomUserAgent(value) { events.push(['user-agent', value]); }
      getCustomUserAgent() { events.push(['custom-user-agent-read']); return config.customUserAgent; }
      getUserAgent() { events.push(['user-agent-read']); return config.userAgent; }
      runJavaScript() { events.push(['script']); return Promise.resolve(); }
      accessBackward() { events.push(['history']); return false; }
    },
    WebCookieManager: {
      putAcceptCookieEnabled(value) { events.push(['accept', value]); },
      isThirdPartyCookieAllowed() { events.push(['third-party-read']); return config.thirdParty; },
      putAcceptThirdPartyCookieEnabled(value) {
        events.push(['third-party', value]);
        if (errors.restrict && !value) throw Error('privacy unavailable');
        config.thirdParty = value;
      },
      configCookieSync(address, command, incognito, httpOnly) {
        events.push(['delete', address, command, incognito, httpOnly]);
        const name = command.split('=')[0];
        if (errors.deleteName === name) throw Error('private-sdk-detail');
        if (!config.ignoreDeletion) jar.delete(name);
      },
      saveCookieSync() { events.push(['save-sync']); if (errors.cookieSave) throw Error('private-save-detail'); },
      async saveCookieAsync() { events.push(['save-async']); await config.saveGate; },
      fetchCookieSync(address, incognito) {
        events.push(['read', address, incognito]);
        if (errors.cookieRead) throw Error('cookie read unavailable');
        if (address.startsWith('https://credit.linux.do')) return 'credit-session=manual';
        if (address.startsWith('https://connect.linux.do')) return 'connect-session=manual';
        return [...jar].filter(([key]) => config.readable || !['_t', '_forum_session'].includes(key))
          .map(([key, value]) => `${key}=${value}`).join('; ');
      },
      clearAllCookiesSync(incognito) {
        events.push(['clear', incognito]);
        if (errors.private) throw Error('private jar unavailable');
      }
    },
    WebStorage: { deleteAllData: incognito => events.push(['clear-storage', incognito]) }
  };
  const enums = new Proxy({}, { get: (_, key) => key });
  const host = { openLink: address => { events.push(['system-browser', address]); return Promise.resolve(); } };
  const f = uiFixture({ webview,
    Log: { i: message => logs.push(message), e: message => logs.push(message) },
    preferences: { getPreferencesSync() {
      if (errors.store) throw Error('store unavailable');
      return { getSync: (key, fallback) => store.get(key) ?? fallback,
        putSync: (...args) => events.push(['preference-write', ...args]),
        flush: () => events.push(['preference-flush']) };
    } },
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    url: { URL: { parseURL: address => new URL(address) } },
    window: { AvoidAreaType: { TYPE_KEYBOARD: 1 }, getLastWindow: () => config.windowGate ?? Promise.resolve(win) },
    inputMethod: { getController: () => ({ stopInputSession: () => { events.push(['dismiss-keyboard']); return Promise.resolve(); } }) },
    MixedMode: { Compatible: 1, All: 2 }, CacheMode: { Default: 0 },
    ProgressType: enums, TextAlign: enums, SymbolRenderingStrategy: enums,
    HdsNavigationTitleMode: enums, NavigationMode: enums, LayoutSafeAreaType: enums,
    LayoutSafeAreaEdge: enums, HitTestMode: enums, BlurStrategy: enums,
    setInterval(callback) { const id = ++sequence; intervals.set(id, callback); return id; },
    clearInterval: id => intervals.delete(id),
    setTimeout(callback) { const id = ++sequence; timeouts.set(id, callback); return id; },
    clearTimeout: id => timeouts.delete(id)
  });
  function load(path) {
    const source = readEts(path);
    const names = [...source.matchAll(/^export (?:class|enum|const|function) (\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => {${source.replace(imports, '').replace(/^export /gm, '')}\nreturn {${names.join(',')}};})()`));
  }
  for (const path of ['common/constants/AppConstants', 'common/theme/ThemeAccent',
    'common/ui/ImmersiveTitleBarLayout', 'common/ui/ImmersiveLightMaterial', 'common/ui/ImmersiveTitleBarStyle',
    'services/content/WebAddress', 'services/network/PublicDnsPolicy', 'services/network/DohProfiles',
    'services/network/DohManager', 'platform/web/VisibleWebDns', 'services/network/UserFacingError', 'services/network/ArkWebNetworkBridge',
    'services/session/NativeAccountContext', 'services/session/LoginGate', 'services/web/CookieProbe',
    'platform/web/WebSessionManager', 'services/web/WebResourceDiagnostics', 'platform/web/LoginKeyboardBridge',
    'services/challenge/ChallengeCompletionDetector', 'services/site/CurrentSite',
    'services/network/NativeClearanceContext']) load(path);
  f.context.AppConstants.setActiveSite('https://linux.do', 'linux.do');
  store.set('doh_servers', JSON.stringify(f.context.DohProfiles.builtinServers()));
  for (const name of ['Progress', 'HdsNavigation']) f.context[name] = f.component(name);
  f.context.Web = (...args) => { events.push(['mount', args[0].src, args[0].incognitoMode]); return f.component('Web')(...args); };

  function create(kind, props = {}) {
    const [path, name] = componentPaths[kind];
    const source = readEts(path).replace(imports, '')
      .replace(/@(?:Component|Builder)\s*/g, '')
      .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
      .replace(/export struct /g, 'class ');
    const Page = f.run(`(() => {${lower(source)}; return ${name};})()`);
    return Object.assign(new Page(), {
      getUIContext: () => ({ getHostContext: () => host, px2vp: value => value }),
      onClose: () => events.push(['close']), onBack: () => events.push(['close']),
      onOpenDoh: () => events.push(['settings']), onCancel: () => events.push(['cancel']),
      onChallengeResolved: evidence => { events.push(['resolved', evidence]); },
      onLoginSuccess: attempt => events.push(['login-success', attempt]),
      onVerify: async header => events.push(['verify', header]),
      ...(kind === 'web' ? { url: 'https://linux.do/t/42' } : {}),
      ...(kind === 'connect' ? { target: 'connect' } : {}), ...props
    });
  }
  const page = create(entry, options);
  const render = (view = page) => { f.nodes.length = 0; view.build(); return f.nodes.find(node => node.name === 'Web'); };
  const button = (label, view = page) => { render(view); return f.nodes.find(node => node.name === 'Button' &&
    (typeof label === 'string' ? node.args[0] === label : label.test(node.args[0]))); };
  const retry = () => button(/重试/).props.onClick();
  const publish = (id = 104, name = 'alice', owns = () => true) => f.context.NativeAccountContext.publish(id, name, owns);
  const runTimeouts = () => { const pending = [...timeouts.values()]; timeouts.clear(); for (const callback of pending) callback(); };
  return { f, page, create, render, button, retry, publish, events, logs, errors, config, jar, store,
    storage, intervals, timeouts, runTimeouts, win };
}

export const effects = (s, kind) => s.events.filter(event => event[0] === kind);
export const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
export const requestError = (address, code = -118, isMainFrame = true) => ({ request: {
  getRequestUrl: () => address, isMainFrame: () => isMainFrame
}, error: { getErrorCode: () => code } });
