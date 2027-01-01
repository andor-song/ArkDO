import { readEts, lower, uiFixture } from './arkui-vm.mjs';
import { draftStorage, privateDraftDatabase } from './draft-disk.mjs';
export const deferredEdit = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
export const flushEdit = () => new Promise(setImmediate);
export const editOk = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
export const editFailure = { success: false, statusCode: 503, challengeState: 'none', error: { message: 'offline' } };
export const editableFields = { username: 'alice', name: 'Alice', title: '', website: '', location: 'Shanghai', bioRaw: '**bio**', avatarTemplate: '/old.png' };

// Execute the complete production page, replacing only platform/service boundaries.
export function editPageFixture(name, options = {}) {
  const calls = [], toasts = [], caches = [], timers = new Map(), sessionListeners = new Set();
  let timer = 0, session = 0, site = 0, routeActive = true, backs = 0, saved = 0;
  const handlers = {
    load: async () => editOk({ ...editableFields }), update: async () => editOk(true),
    fresh: async () => editOk({ username: 'alice', displayName: 'updated' }),
    pick: async () => ['/synthetic/image'], upload: async () => ({ file: { id: 123, url: '/new.png' } }),
    avatar: async () => editOk(true), search: async () => editOk([]), send: async () => editOk({ topicId: 42 }), ...options.handlers
  };
  const invoke = (name, args) => { calls.push([name, ...args]); return handlers[name](...args); };
  const f = uiFixture({
    SYS_TOP_INSET_KEY: 'top', SYS_BOTTOM_INSET_KEY: 'bottom', Scroller: class {}, ArkWebNetworkBridge: class {},
    Log: { i() {} }, promptToast: (_ctx, text) => toasts.push(text), showToast: (_ctx, text) => toasts.push(text),
    TOAST_SHORT_MS: 1500, friendlyFailure: () => '请求失败，请重试', rawFailure: () => 'offline',
    SessionEventBus: { getCurrentVersion: () => session, subscribe: fn => { sessionListeners.add(fn); return () => sessionListeners.delete(fn); } }, CurrentSite: { get epoch() { return site; }, isCurrentEpoch: n => n === site },
    LoginGate: { ensureLoggedIn: () => true },
    UserProfileCache: { setDetail: (...args) => caches.push(args) },
    UserProfileService: class {
      getProfileEditable(...args) { return invoke('load', args); }
      updateProfile(...args) { return invoke('update', args); }
      getProfileDetail(...args) { return invoke('fresh', args); }
      pickUploadedAvatar(...args) { return invoke('avatar', args); }
      searchUsers(...args) { return invoke('search', args); }
    },
    UploadService: class { pickImages(...args) { return invoke('pick', args); } uploadImageUri(...args) { return invoke('upload', args); } },
    TopicService: class { createPrivateMessage(...args) { return invoke('send', args); } },
    setTimeout: fn => { timers.set(++timer, fn); return timer; }, clearTimeout: id => timers.delete(id),
    immersiveTitleBarContentTopSpacer: () => 64, requiresHdsLayoutSafeAreaAvoidance: () => true,
    requiresHdsComponentSafeArea: () => true, buildImmersiveTitleBarStyle: () => ({})
  });
  f.load('common/theme/ThemeAccent');
  f.load('models/User');
  f.load('common/theme/Metrics');
  for (const key of ['HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType', 'LayoutSafeAreaEdge', 'ImmersiveLightArea',
    'HitTestMode', 'ImageFit', 'FlexWrap']) f.context[key] = new Proxy({}, { get: (_, k) => k });
  for (const key of ['HdsNavigation', 'Image', 'Circle', 'TextInput', 'TextArea', 'ChoiceChip', 'Flex']) f.context[key] = f.component(key);
  const source = readEts(`views/pages/${name}`);
  const dialogs = [];
  let db, receipts;
  if (name === 'PrivateMessageComposePage') {
    const disk = options.disk ?? new Map();
    db = privateDraftDatabase(disk);
    receipts = draftStorage(disk);
    Object.assign(f.context, db.platform, { preferences: receipts.preferences, AppConstants: { BASE_URL: 'https://linux.do' },
      ComposerPage: f.component('ComposerPage'), DialogAlignment: { Center: 1 } });
    f.load('services/session/NativeAccountContext');
    f.load('services/draft/PrivateDraftReceiptStore');
    f.load('services/draft/PrivateDraftRecovery');
    f.load('services/draft/NewPrivateDraft');
    if (options.account !== null) f.run(`NativeAccountContext.publish(${options.account ?? 7}, 'tester', () => true)`);
  }
  const code = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/  @Styles\s+[\s\S]*?\n  }\n/g, '')
    .replace(/@(?:Component|Builder)\s*/g, '')
    .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace(/\$\$this\./g, 'this.').replace(`export struct ${name}`, `class ${name}`);
  const Page = f.run(`(() => {${lower(code)}\nreturn ${name};})()`);
  const page = Object.assign(new Page(), { bridge: {}, username: 'alice', initialRecipient: 'bob',
    isRouteActive: () => routeActive, getUIContext: () => ({ getHostContext: () => ({}), showAlertDialog: d => dialogs.push(d) }),
    onBack: () => backs++, onSaved: () => saved++, ...options.props });
  const render = () => { f.nodes.length = 0; page.build(); return f.nodes; };
  return { ...f, page, calls, toasts, caches, timers, handlers, render, dialogs, db, receipts,
    mount: async () => { page.aboutToAppear(); await flushEdit(); },
    changeSession: () => { session++; for (const fn of sessionListeners) fn(session); }, changeSite: () => site++, hideRoute: () => { routeActive = false; },
    showRoute: () => { routeActive = true; },
    backs: () => backs, saved: () => saved };
}
