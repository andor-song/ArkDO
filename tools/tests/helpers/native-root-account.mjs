import assert from 'node:assert/strict';
import { TextEncoder, TextDecoder } from 'node:util';
import { lower, method, readEts, uiFixture } from './arkui-vm.mjs';

export const alice = { id: 104, username: 'alice' };
export const bob = { id: 105, username: 'bob' };
export const json = (value, statusCode = 200) => ({ statusCode, headers: { 'content-type': 'application/json' },
  body: new TextEncoder().encode(JSON.stringify(value)).buffer });
export const settle = () => new Promise(resolve => setImmediate(resolve));

// Closed ArkUI subset: a permissive enum proxy would silently accept Drag/Fling.
export const ScrollSource = Object.freeze({ DRAG: 0, FLING: 1, EDGE_EFFECT: 2, SCROLLER: 6 });
export const ScrollState = Object.freeze({ Idle: 0, Scroll: 1, Fling: 2 });
export const KeyboardAvoidMode = Object.freeze({ OFFSET: 0, NONE: 4 });

export function watchChatWrites(page) {
  const writes = [];
  for (const [, name] of readEts('views/pages/ChatPage').matchAll(/@State\s+(?:private\s+)?(\w+)\s*:/g)) {
    let value = page[name];
    Object.defineProperty(page, name, { get: () => value, set: next => { writes.push(name); value = next; } });
  }
  return writes;
}

// Same link parser/router in the service, message-bus and real destination fixtures.
export function loadChatLinks(f) {
  f.context.url = { URL: { parseURL: value => new URL(value) } };
  for (const [path, names] of [
    ['common/constants/AppConstants', ['LinuxDoConstants']],
    ['services/content/html/HtmlLexer', ['findTagEnd', 'getTagName', 'isClosingTag', 'isSelfClosingTag']],
    ['services/content/html/HtmlAttrs', ['extractAttr']],
    ['services/content/HtmlContentUtils', ['decodeHtmlEntities']],
    ['services/content/WebAddress', ['WebAddress']], ['services/credit/RedEnvelopeLink', ['RedEnvelopeLink']],
    ['services/content/LinkRouter', ['LinkTargetKind', 'LinkRouter']], ['services/chat/ChatLinks', ['chatLinks']]
  ]) {
    const source = readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => { ${source}; return { ${names.join(', ')} }; })()`));
  }
}

// Lower the real message-center -> push -> destination path only for chat fixtures.
// Keep the same Root instance state and production publication/reset methods.
export function chatRoot(f) {
  loadChatLinks(f);
  f.load('navigation/AppRoutes', ['AppRouteName', 'buildChatRouteParam', 'isChatRouteParam', 'buildTopicDetailRouteParam',
    'buildWebRouteParam', 'buildRedEnvelopeRouteParam', 'buildUserProfileRouteParam', 'buildProfileRouteParam',
    'buildActivityRouteParam', 'buildBadgesRouteParam', 'buildFollowListRouteParam']);
  f.load('navigation/UserSectionRoute', ['buildUserSectionPath']);
  const source = readEts('views/pages/RootTabPage');
  const methods = ['openChat', 'isTopRouteParam', 'popOwnedRoute', 'popNavigation',
    'handleOpenLink', 'openWebPage', 'openTopicDetailById', 'openUserProfile', 'openProfilePage',
    ...Array.from(source.matchAll(/^  private (chat\w+)\(/gm), m => m[1])];
  const fields = source.match(/^  private chat\w+: .*;$/gm) ?? [];
  f.context.RootHost = f.page.constructor;
  const Root = f.run(`(() => { const LOG_TAG = '[Chat host]'; return class extends RootHost {
    ${fields.join('\n')}
    ${methods.map(name => method(source, name)).join('\n')}
    ${lower(method(source, 'NavDestinationBuilder'))}
  }; })()`);
  return Object.assign(new Root(), f.page);
}

// Standalone page fixtures also need a real, VM-local verified owner.
export function chatAccount(f, currentUser, owns = () => true) {
  f.load('services/session/NativeAccountContext');
  const context = f.run('NativeAccountContext');
  context.publish(currentUser.id, currentUser.username, owns);
  return { currentUser, owner: context.get() };
}

// Use the real sheet wiring and success continuation; only platform effects are
// synthetic. Re-rendering into an existing instance models ArkUI prop updates.
export function renderLoginPage(f, existing) {
  const source = readEts('views/pages/LoginPage');
  const Login = f.run(`(() => { const LOG_TAG = '[Login ownership]'; return class Login {
    ${['signalLoginSuccess', 'aboutToDisappear', 'releaseWeb', 'stopLoginCookiePolling']
      .map(name => method(source, name)).join('\n')}
  }; })()`);
  const login = existing ?? Object.assign(new Login(), {
    hasSignaledLoginSuccess: false, loginPollTimer: -1,
    // This slice exercises the real Login success/teardown, not a mounted Web.
    alive: true, webSetupSequence: 0, webReady: false, cookiesRestricted: false,
    winClass: undefined, onAvoidAreaChange: undefined
  });
  f.context.LoginPage = props => Object.assign(login, props);
  f.page.RootSheetBuilder();
  return login;
}

// Real Root native activation -> forum session -> vault/RCP -> bridge consumer. Only OS
// storage, DNS/HTTP, Cookie access and unrelated UI/push effects are synthetic.
export function fixture() {
  const rows = new Map(), storage = new Map(), wire = [], web = [];
  const siteListeners = new Set();
  const timers = new Map();
  const effects = { webInit: 0, cookieReads: 0, cookieProbes: 0, cookieSaves: [], backups: 0, policy: [], emojis: 0, legacyAuth: [], notices: [] };
  const forbiddenWeb = name => new Proxy(function () {}, {
    get(_, property) { web.push(`${name}.${String(property)}`); throw Error('background Web SDK forbidden'); },
    apply() { web.push(name); throw Error('background Web SDK forbidden'); },
    construct() { web.push(name); throw Error('background Web SDK forbidden'); }
  });
  const legacyAuth = name => { effects.legacyAuth.push(name); throw Error('retired Web auth store forbidden'); };
  const config = { legacyUser: alice, nativeUser: alice, header: '_t=alice-token; _forum_session=session; cf_clearance=never-import',
    dns: { endpoint: 'https://dns.test/dns-query' },
    nativeReply: request => json(request.url.endsWith('/session/current.json')
      ? { current_user: config.nativeUser } : { source: 'native', id: 42 }) };
  const site = { epoch: 1, isLinuxDo: true, baseUrl: 'https://linux.do', isCurrentEpoch: epoch => site.epoch === epoch,
    subscribe(listener) { siteListeners.add(listener); return () => siteListeners.delete(listener); },
    notify() { for (const listener of siteListeners) listener(); } };
  const key = attrs => new TextDecoder().decode(attrs.get('alias'));
  const absent = () => Object.assign(Error('missing'), { code: 24000002 });
  let revision = 0;
  const asset = {
    Tag: { ALIAS: 'alias', SECRET: 'secret', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync', RETURN_TYPE: 'result' },
    ReturnType: { ALL: 1 }, Accessibility: { DEVICE_FIRST_UNLOCKED: 2 }, SyncType: { NEVER: 0 },
    async query(attrs) { const row = rows.get(key(attrs)); if (!row) throw absent(); return [new Map(row)]; },
    async add(attrs) {
      await config.beforeWrite?.();
      if (config.storageError) throw Error('Asset unavailable');
      assert.ok(!rows.has(key(attrs))); rows.set(key(attrs), new Map(attrs));
    },
    async update(attrs, changes) {
      await config.beforeWrite?.();
      const row = rows.get(key(attrs)); if (!row) throw absent(); row.set('secret', changes.get('secret'));
    },
    async remove(attrs) { if (!rows.delete(key(attrs))) throw absent(); }
  };
  const rcp = {
    Request: class { constructor(url, verb, headers, body) { Object.assign(this, { url, verb, headers, body }); } },
    createSession() {
      const handle = { closed: false, cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; this.lastCancelled = request; }, close() { this.closed = true; }, async fetch(request) {
        wire.push({ ...request, handle, sdkRequest: request }); return config.nativeReply(request);
      } };
      return handle;
    }
  };
  const f = uiFixture({ asset, rcp, Uint8Array, ArrayBuffer, CurrentSite: site, Log: { i() {} },
    webview: forbiddenWeb('webview'), Web: forbiddenWeb('Web'),
    DohResolver: class { async resolve() { return ['192.0.2.42']; } cancelPending() {} dispose() {} },
    util: { TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } },
      TextDecoder: { create: () => ({ decodeToString: input => new TextDecoder().decode(input) }) },
      generateRandomUUID: () => `b6faa4fe-f09a-44ee-bd3e-${String(++revision).padStart(12, '0')}` },
    AppConstants: { BASE_URL: 'https://linux.do', HAS_ACTIVE_SITE: true }, AUTH_COOKIE_NAME: '_t',
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    WebSessionManager: { fetchCookieHeader: url => { effects.cookieReads++; assert.equal(url, 'https://linux.do/'); return config.header; },
      getCookiePresenceForUrl: () => { effects.cookieProbes++; return 'present'; },
      saveCookies: reason => effects.cookieSaves.push(reason) },
    DohProfiles: { publicReadDns: () => config.dns },
    AuthTokenStore: { clearDeadMarks() { legacyAuth('clearDeadMarks'); },
      backupCurrentCookies() { effects.backups++; legacyAuth('backupCurrentCookies'); },
      async revokeLocalSession() { legacyAuth('revokeLocalSession'); },
      async rejectAll() { legacyAuth('rejectAll'); },
      async restoreIntoCookieJar() { legacyAuth('restoreIntoCookieJar'); } },
    NotificationEventBus: { publish() {} }, ChallengeEventBus: { notifyChallengeRequired() {} },
    EmojiCatalogService: { onSiteChanged() {}, ensureLoaded() { effects.emojis++; } },
    DohManager: { ensureWebEngine() { effects.webInit++; } }, RootSheet: { NONE: 0, LOGIN: 1, CHALLENGE: 2 },
    NativeGuestPolicy: { eligible: () => false, remember: (_context, value) => effects.policy.push(value) }, SiteSwitchCoordinator: { afterSwitch() {} },
    PushNotificationNavigationEventBus: { takePending() {} }, createFetchScript: path => path,
    PROFILE_DRAFT_COUNT_KEY: 'drafts', IMAGE_VIEWER_VISIBLE_KEY: 'image', SEARCH_OVERLAY_VISIBLE_KEY: 'search',
    HOME_COMPOSER_REQUEST_KEY: 'request', HOME_COMPOSER_VISIBLE_KEY: 'composer', AUTH_STASH_INTERVAL_MS: 30000, NET_SESSION_RECHECK_DEBOUNCE_MS: 1000,
    setTimeout(callback) { const id = ++revision; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); } });
  function load(path, names) {
    const source = readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => { ${source}; return { ${names.join(', ')} }; })()`));
  }
  for (const [path, names] of [
    ['navigation/AppRoutes', ['WebFlowVisibility']],
    ['services/session/AppStateEventBus', ['AppStateEventBus']],
    ['services/network/NetworkTypes', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']],
    ['services/network/NetworkResults', ['unexpectedResponse', 'forwardFailure']],
    ['services/network/PublicDnsPolicy', ['publicDnsKey']],
    ['services/network/RcpSessionPool', ['RcpSessionPool', 'RcpSessionLease']],
    ['services/network/ChallengeDetector', ['detectChallenge']],
    ['services/network/DiscourseErrors', ['discourseErrorMessage']],
    ['services/network/NativeRcpTransport', ['NativeRcpTransport', 'NativeTransportCode', 'NativeTransportError', 'nativeRelativePath', 'nativeHeaderValues']],
    ['services/network/PublicForumPath', ['isPublicForumPath']],
    ['services/network/PublicReadTask', ['PublicReadTask']],
    ['services/network/PublicJsonRequest', ['PublicJsonRequest', 'stopped']],
    ['services/topic/PublicImageLoader', ['PublicImageLoader']],
    ['services/network/NativeForumClient', ['NativeForumClient']],
    ['services/network/NativeRcpClient', ['NativeRcpClient', 'nativeForumCredentialValid']],
    ['services/message/MessageBusEventBus', ['MessageBusEventBus', 'parseMessageBusEvent']],
    ['services/message/NativeMessageBus', ['NativeMessageBus']],
    ['services/session/NativeCredentialVault', ['NativeCredentialVault']],
    ['services/session/NativeForumSession', ['NativeForumSession']],
    ['services/session/NativeAccountContext', ['NativeAccountContext']],
    ['services/session/SessionEventBus', ['SessionEventBus']],
    ['services/session/LoginGate', ['LoginGate']],
    ['services/web/CookieProbe', ['CookiePresence']],
    ['services/auth/SessionVerdict', ['judgeSession', 'isTokenDeclaredDead', 'shouldApplyAnonymous', 'nextAnonymousStrikes']],
    ['services/auth/AuthService', ['AuthService']],
    ['services/site/CategoryIndex', ['CategoryIndex']],
    ['services/network/NativeAccountReadRoute', ['isNativeAccountRead']],
    ['services/network/ArkWebNetworkBridge', ['ArkWebNetworkBridge']]
  ]) load(path, names);
  const bridge = new f.context.ArkWebNetworkBridge();
  const source = readEts('views/pages/RootTabPage');
  const methods = ['canPresentRoute', 'syncPresentation', 'flushTopicRead', 'topicOnTop', 'topicVisibilityChanged', 'cancelDepartedRead',
    'prepareTransport', 'startGuestClient', 'activateNativeSession', 'applyNativeSessionUser', 'handleLoginSuccess', 'RootSheetBuilder',
    'openLoginPage', 'closeLoginPage', 'reloadHostForDoh', 'adoptNativeAccountReads', 'publishNativeAccountContext', 'clearPrivateRoutes', 'cancelQuickCompose', 'revokeNativeAccountContext', 'bindNativeRealtime', 'resetNativeAccountReads', 'checkCurrentUser', 'startQueuedSessionCheckIfNeeded',
    'checkNativeCurrentUser', 'applySessionUpgradeOnly', 'applyLoggedOut', 'applyConfirmedAnonymous', 'handleSessionChanged',
    'handleSessionRejected', 'handleChallengeRequired', 'onLocalSettingsPage', 'openChallengeSheet',
    'handleChallengeResolved', 'closeChallengePage', 'discardPendingLogin', 'resumeVerifiedSession', 'beginVisibleSignIn',
    'handleSiteChanged', 'aboutToDisappear', 'recheckSessionIfNeeded', 'handleAppForegroundChanged', 'scheduleNetworkSessionRecheck',
    'updateAuthStashTimer', 'persistAuthCookies', 'restoreAuthCookies', 'handleDeadToken', 'shouldRunSessionWatchdog', 'applyCurrentUserSnapshot', 'applySidebarPrefs'];
  const webFlows = source.match(/^  private (?:readonly )?\w+: WebFlowVisibility = .*;$/gm);
  const Root = f.run(`(() => { const LOG_TAG = '[Root handoff]', DIAG_TAG = '[Root challenge]'; class Root { ${webFlows.join('\n')}
    ${methods.filter(name => new RegExp('^  (?:private )?(?:async )?' + name + '\\(', 'm').test(source)).map(name => method(source, name)).join('\n')} }; return Root; })()`);
  const page = new Root();
  Object.assign(page, { bridge, currentUser: undefined, activeRoot: true, isArkWebReady: false, nativeGuest: false, nativeSessionMode: true,
    sessionCheckSequence: 0, nativeSessionSequence: 0, nativeRealtimePaused: false, hostReadyEpoch: 0,
    handledSessionVersion: 0, sessionCheckQueued: false, isCheckingSession: false,
    anonymousStrikes: 0, sessionConfirmTimer: -1, authStashTimer: -1, netSessionRecheckTimer: -1, loginAttemptSequence: 0, hostContext: () => ({}),
    handledRejectedVersion: f.context.SessionEventBus.getRejectedVersion(), handledChallengeVersion: 0,
    isSheetVisible: false, activeSheet: f.context.RootSheet.NONE, showToast: value => effects.notices.push(value),
    pushCoordinator: { resetReconcileState() {}, retryPendingCleanup() {}, reconcile() {} },
    navPathStack: { clear() {}, getAllPathName: () => config.routeNames ?? [] }, loadIdentitySnapshot() { return config.snapshot; } });
  for (const name of ['saveIdentitySnapshot', 'startNotificationPolling',
    'stopNotificationPolling', 'stopSessionWatchdog', 'updateSessionWatchdog', 'stopNetworkRecoveryWatch', 'clearIdentitySnapshot']) {
    page[name] = () => {};
  }
  return { ...f, page, bridge, config, wire, web, rows, site, effects, timers, load,
    async secret(id) { return new f.context.NativeCredentialVault('forum', String(id)).load(); } };
}

export async function startupFixture(snapshot = alice) {
  const f = fixture();
  Object.assign(f.page, { nativeSessionMode: true, nativeSessionSequence: 0, currentUser: undefined,
    nativeGuest: false, hasCheckedSession: false, hostReadyEpoch: 0 });
  f.config.snapshot = snapshot;
  f.page.unsubscribeSessionChanged = f.context.SessionEventBus.subscribe(version => f.page.handleSessionChanged(version));
  if (snapshot) await new f.context.NativeCredentialVault('forum', String(snapshot.id))
    .save('{"mode":"cookie","authToken":"saved-native"}');
  return f;
}
