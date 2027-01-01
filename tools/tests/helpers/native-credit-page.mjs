import { readEts, lower } from './arkui-vm.mjs';
import { creditFixture, creditJson, creditIdentity } from './native-credit-network.mjs';

export const settlePage = () => new Promise(resolve => setImmediate(resolve));
export const rawEnvelope = (id = '123') => ({ id, creator_username: 'author', type: 'random',
  total_amount: '20', remaining_amount: '10', total_count: 10, remaining_count: 5,
  greeting: '好运', status: 'active', expires_at: '2099-01-01T00:00:00Z' });

// Real page -> access/session -> services/parsers -> client/transport/vault. Only
// ArkUI rendering, DNS, rcp and Asset/preferences OS boundaries are substituted.
export function nativeCreditPage(name = 'LdcCreditPage', options = {}) {
  const native = creditFixture({ attemptDisk: options.disk });
  const { f, control, wire } = native;
  const timers = new Map(); let serial = 0;
  Object.assign(f.context, {
    PAGE_MARGIN: 16, CARD_RADIUS: 16, CARD_GAP: 12, CARD_PADDING: 16,
    SYS_TOP_INSET_KEY: 'top', SYS_BOTTOM_INSET_KEY: 'bottom',
    Scroller: class { scrollTo(offset) { this.offset = offset; } scrollEdge(edge) { this.edge = edge; } },
    setInterval(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearInterval: id => timers.delete(id),
    DohProfiles: { publicReadDns: () => control.dns },
    immersiveTitleBarContentTopSpacer: () => 56,
    requiresHdsLayoutSafeAreaAvoidance: () => true, requiresHdsComponentSafeArea: () => true,
    buildImmersiveTitleBarStyle: () => ({}), formatLdcAmount: String, ldcAmountValue: Number, ldcDayLabel: String
  });
  for (const key of ['ImmersiveLightArea', 'HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType',
    'LayoutSafeAreaEdge', 'HitTestMode', 'TextAlign', 'SymbolRenderingStrategy', 'SheetSize', 'FlexWrap',
    'ItemAlign', 'Edge', 'BadgePosition']) {
    f.context[key] = new Proxy({}, { get: (_, k) => k });
  }
  // Old host can render in the RED run but has no data or authority. Removing the
  // native path must therefore fail through missing user-visible data/native I/O.
  for (const key of ['HdsNavigation', 'CreditLoginView', 'LdcCreditWebHost', 'UserAvatar', 'GuestLoginCard',
    'Flex', 'FaIconView', 'BadgeTile', 'Badge']) f.context[key] = f.component(key);
  f.context.ArkWebNetworkBridge = class {
    async getJson() { return { success: false, statusCode: 0, challengeState: 0 }; }
  };
  f.context.WebSessionManager = { configureCookieAccess() {} };
  const load = path => {
    const source = readEts(path), names = [...source.matchAll(/^export (?:class|enum|function|const) (\w+)/gm)].map(m => m[1]);
    const code = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => {${code}\nreturn {${names.join(',')}};})()`));
  };
  for (const path of ['services/network/UserFacingError', 'services/session/NativeAccountContext',
    'services/session/AppStateEventBus', 'services/credit/LdcCreditSession', 'services/credit/LdcCreditEventBus',
    'services/credit/CreditReadLifecycle', 'services/credit/NativeCreditAccess', 'services/credit/RedEnvelopeParser',
    'services/credit/RedEnvelopeService', 'services/credit/RedEnvelopeAttemptStore',
    'services/credit/RedEnvelopeController', 'services/credit/CreditHistoryParser',
    'services/credit/CreditHistoryService', 'services/credit/CreditHistoryController', 'common/theme/ThemeAccent']) load(path);
  if (['RedEnvelopePage', 'CreditHistoryPage', 'LdcCreditPage'].includes(name)) load('services/session/LoginGate');
  if (name === 'ProfilePage') {
    for (const path of ['common/constants/StorageKeys', 'models/UserProfile', 'common/utils/ProfileFormat',
      'services/user/UserProfileCache', 'services/user/UserProfileService', 'services/site/CategoryIndex',
      'navigation/AppRoutes']) load(path);
    f.context.SiteCapabilities = { ldcCredit: true, levelProgress: true };
    f.context.APP_IS_WIDE_STORAGE_KEY = 'wide';
    f.context.BOTTOM_TAB_BAR_HEIGHT = 64;
  }
  const Session = f.run('LdcCreditSession'), Context = f.run('NativeAccountContext');
  const Attempts = f.run('RedEnvelopeAttemptStore'); Attempts.init({});
  if (options.account !== false) Context.publish(104, 'Alice', () => true);
  Session.bindAccount(Context.get()?.accountId ?? '');
  const source = readEts(`views/pages/${name}`);
  const code = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    // ArkUI's style-only shorthand is a rendering boundary, not TypeScript.
    .replace(/@Styles\s+(\w+)\(\)\s*\{[\s\S]*?\n  \}/g, '$1() {}')
    .replace(/@(?:Component|Builder)\s*/g, '')
    .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace(`export struct ${name}`, `class ${name}`);
  const Page = f.run(`(() => {${lower(code)}\nreturn ${name};})()`);
  const page = new Page(); page.getUIContext = () => ({ getHostContext: () => ({}) });
  if (name === 'ProfilePage') {
    page.isLoggedIn = true; page.accountUser = { id: 104, username: 'Alice' };
  }
  page.envelopeId = '123';
  control.reply = request => {
    const path = new URL(request.url).pathname;
    if (options.reply) return options.reply(request);
    if (path.endsWith('/user-info')) return creditJson(creditIdentity());
    if (path.endsWith('/stats/daily')) return creditJson({ error_msg: '', data: [] });
    if (path === '/api/v1/redenvelope/123') return creditJson({ error_msg: '', data: { red_envelope: rawEnvelope(), claims: [] } });
    if (path.endsWith('/redenvelope/claim')) return creditJson({ error_msg: '太火爆啦，稍后再试试吧~' }, 503);
    const body = JSON.parse(request.body);
    return creditJson({ error_msg: '', data: { page: body.page, page_size: 20, total: 0,
      ...(path.endsWith('/transactions') ? { orders: [] } : { red_envelopes: [] }) } });
  };
  const draw = () => { f.nodes.length = 0; page.build(); };
  const destination = () => f.nodes.find(n => n.name === 'NavDestination');
  const prop = (key, value) => {
    page[key] = value;
    const watch = new RegExp(`@Prop\\s+@Watch\\('([^']+)'\\)\\s+${key}:`).exec(source);
    if (watch) page[watch[1]]();
  };
  const show = () => name === 'ProfilePage' ? prop('visible', true) : destination()?.props.onShown?.();
  const hide = () => name === 'ProfilePage' ? prop('visible', false) : destination()?.props.onHidden?.();
  const mount = (shown = true) => { page.aboutToAppear(); draw(); if (shown) show(); };
  const storage = (key, value) => {
    const declaration = new RegExp(`@StorageProp\\(${key}\\)\\s+@Watch\\('([^']+)'\\)\\s+(?:private )?(\\w+)`).exec(source);
    if (!declaration) throw new Error(`missing ${key} watch`);
    page[declaration[2]] = value; page[declaration[1]]();
  };
  const count = path => wire.filter(row => new URL(row.url).pathname.endsWith(path)).length;
  return { ...native, ...f, page, Session, Context, Attempts, timers, draw, show, hide, mount, storage, prop,
    appState: f.run('AppStateEventBus'),
    seed: async () => native.vault('104').save('{"sessionId":"saved-credit"}'),
    reads: () => count('/user-info'), statsReads: () => count('/stats/daily'),
    detailReads: () => count('/redenvelope/123'), posts: () => count('/redenvelope/claim'),
    historyReads: () => count('/redenvelope/list') + count('/order/transactions'),
    labels: () => f.nodes.filter(n => n.name === 'Text').map(n => String(n.args[0])).join('\n'),
    login: () => { draw(); return f.nodes.find(n => n.name === 'CreditLoginView')?.args[0]; }
  };
}
