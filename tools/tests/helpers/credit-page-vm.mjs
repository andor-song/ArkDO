import { existsSync } from 'node:fs';
import { readEts, lower, uiFixture } from './arkui-vm.mjs';

export const flushCredit = () => new Promise(resolve => setImmediate(resolve));
export const deferredCredit = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
export const creditUser = (username = 'alice', balance = '10.00') => ({
  username, availableBalance: balance, communityBalance: '20', pendingBalance: '0', remainQuota: '5', dailyLimit: '10'
});
export const creditOk = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
export const creditFailure = (statusCode = 503, challenge = false) => ({
  success: false, statusCode, challengeState: challenge ? 'required' : 'none',
  error: { requiresChallenge: challenge, code: 'network_failure', message: 'test failure' }
});
export const creditEnvelope = () => ({ id: '123', creatorUsername: 'author', type: 'random', totalAmount: '20',
  remainingAmount: '10', totalCount: 10, remainingCount: 5, greeting: '好运', status: 'active', expiresAt: '2099-01-01T00:00:00Z' });

// Execute the complete production component, not a hand-maintained list of methods.
// Only ArkUI/platform rendering and the network boundary are replaced.
export function creditPageFixture(name = 'LdcCreditPage', options = {}) {
  const timers = new Map(), disk = options.disk ?? new Map(), memory = new Map(disk);
  let timerId = 0, saves = 0, reads = 0, statsReads = 0, detailReads = 0, historyReads = 0, posts = 0;
  const f = uiFixture({
    PAGE_MARGIN: 16, CARD_RADIUS: 16, CARD_GAP: 12, CARD_PADDING: 16,
    SYS_TOP_INSET_KEY: 'top', SYS_BOTTOM_INSET_KEY: 'bottom',
    LinuxDoConstants: { CREDIT_BASE_URL: 'https://credit.linux.do', CREDIT_BOOTSTRAP_URL: 'https://credit.linux.do/api/v1/oauth/user-info', CREDIT_HOME_URL: 'https://credit.linux.do/home' },
    Scroller: class { scrollTo(offset) { this.offset = offset; } }, ArkWebNetworkBridge: class { canFetch() { return true; } reloadHost() { return true; } },
    setInterval: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; }, clearInterval: id => timers.delete(id),
    WebSessionManager: { configureCookieAccess() {}, hasCookieForUrl: () => options.cookie !== false, saveCookies() { saves++; } },
    friendlyFailure: result => result.error?.requiresChallenge ? '请完成访问验证' : '网络异常，请重试', rawFailure: () => 'test', Log: { i() {} },
    immersiveTitleBarContentTopSpacer: () => 56, requiresHdsLayoutSafeAreaAvoidance: () => true,
    requiresHdsComponentSafeArea: () => true, buildImmersiveTitleBarStyle: () => ({}),
    formatLdcAmount: String, ldcAmountValue: Number, ldcDayLabel: String
  });
  f.context.preferences = { getPreferencesSync: () => ({
    getSync: (key, fallback) => memory.get(key) ?? fallback, putSync: (key, value) => memory.set(key, value), deleteSync: key => memory.delete(key),
    async flush() { disk.clear(); for (const [key, value] of memory) disk.set(key, value); }
  }) };
  for (const key of ['ImmersiveLightArea', 'HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType', 'LayoutSafeAreaEdge', 'HitTestMode', 'TextAlign', 'SymbolRenderingStrategy']) {
    f.context[key] = new Proxy({}, { get: (_, k) => k });
  }
  for (const key of ['HdsNavigation', 'LdcCreditWebHost']) f.context[key] = f.component(key);
  const load = path => {
    const text = readEts(path), names = [...text.matchAll(/^export (?:class|enum|function|const) (\w+)/gm)].map(m => m[1]);
    const code = text.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => {${code}\nreturn {${names.join(',')}};})()`));
  };
  load('services/network/NetworkTypes'); load('services/session/AppStateEventBus');
  load('services/credit/LdcCreditSession'); load('services/credit/LdcCreditEventBus');
  load('models/CreditHistory'); load('services/credit/RedEnvelopeLink');
  load('services/credit/RedEnvelopeAttemptStore'); load('services/credit/RedEnvelopeController'); load('services/credit/CreditHistoryController');
  f.context.RedEnvelopeAttemptStore.init({});
  if (existsSync(new URL('../../../entry/src/main/ets/services/credit/CreditReadLifecycle.ets', import.meta.url))) load('services/credit/CreditReadLifecycle');
  f.context.LdcCreditService = class {
    async getUserInfo() { reads++; return options.userInfo ? options.userInfo() : creditOk(creditUser()); }
    async getDailyStats(days) { statsReads++; return options.stats ? options.stats(days) : creditOk([]); }
  };
  f.context.RedEnvelopeService = class {
    async getDetail(id) { detailReads++; return options.detail ? options.detail(id) : creditOk({ envelope: creditEnvelope(), claims: [] }); }
    async claim(id) { posts++; return options.claim ? options.claim(id) : creditFailure(); }
  };
  f.context.CreditHistoryService = class {
    async load(tab, page) { historyReads++; return options.history ? options.history(tab, page) : creditOk({ envelopes: [], transactions: [], page, pageSize: 20, total: 0 }); }
  };
  f.load('common/theme/ThemeAccent');
  const source = readEts(`views/pages/${name}`)
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/@(?:Component|Builder)\s*/g, '')
    .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace(`export struct ${name}`, `class ${name}`);
  const compiled = f.run(`(() => {${lower(source)}\nreturn { Page: ${name}, phase: ${name === 'LdcCreditPage' ? 'LdcPhase' : 'undefined'} };})()`);
  const page = new compiled.Page();
  const show = () => f.nodes.find(n => n.name === 'NavDestination')?.props.onShown?.();
  const hide = () => f.nodes.find(n => n.name === 'NavDestination')?.props.onHidden?.();
  const mount = (shown = true) => {
    page.aboutToAppear(); page.build();
    if (shown) show();
  };
  const ready = () => f.nodes.find(n => n.name === 'LdcCreditWebHost')?.args[0].onReady?.();
  // Model ArkUI's StorageProp/Watch delivery from the declarations in the actual page.
  const storage = (key, value) => {
    const pattern = new RegExp(`@StorageProp\\(${key}\\)\\s+@Watch\\('([^']+)'\\)\\s+(?:private )?(\\w+)`);
    const declaration = pattern.exec(readEts(`views/pages/${name}`));
    if (!declaration) throw new Error(`${name} must watch ${key}`);
    page[declaration[2]] = value; page[declaration[1]]();
  };
  return { ...f, page, mount, show, hide, ready, storage, timers, disk, source: readEts(`views/pages/${name}`),
    Session: f.run('LdcCreditSession'), appState: f.run('AppStateEventBus'),
    phase: compiled.phase,
    reads: () => reads, statsReads: () => statsReads, saves: () => saves,
    detailReads: () => detailReads, historyReads: () => historyReads, posts: () => posts,
    labels() { return f.nodes.filter(n => n.name === 'Text').map(n => String(n.args[0])).join('\n'); }
  };
}
