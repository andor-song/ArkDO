import { readEts, lower, method, uiFixture } from './arkui-vm.mjs';

export const flushMessages = () => new Promise(resolve => setImmediate(resolve));
export const deferredMessages = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
export const messageOk = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
export const messageFailure = (statusCode = 503, extra = {}) => ({
  success: false, statusCode, challengeState: 'none',
  error: { requiresChallenge: false, message: 'test network failure' }, ...extra
});
export const messageThread = id => ({ topicId: id, title: `会话 ${id}`, participants: [{ id: 2, username: 'bob' }],
  unseen: false, excerpt: '', postsCount: 1 });
export const followedUser = username => ({ user: { id: 2, username }, isFollowed: true });

// Keep the entire production component. Replace only platform rendering and
// service boundaries; tests call the real lifecycle, loaders and UI callbacks.
export function messagePageFixture(name, options = {}) {
  const calls = [], keys = [], loginListeners = new Set();
  let loginRequests = 0, writes = 0;
  let retained = new Map(), nextRows;
  const f = uiFixture({
    SYS_TOP_INSET_KEY: 'top', SYS_BOTTOM_INSET_KEY: 'bottom', APP_IS_WIDE_STORAGE_KEY: 'wide',
    MESSAGE_CENTER_HOST_TICK: 'messageCenterHostTick',
    Scroller: class {},
    Log: { i() {} }, friendlyFailure: () => '网络异常，请重试', rawFailure: () => 'test',
    immersiveTitleBarContentTopSpacer: () => 64,
    requiresHdsLayoutSafeAreaAvoidance: () => true, requiresHdsComponentSafeArea: () => true,
    buildImmersiveTitleBarStyle: () => ({}), getFaIcon: id => ({ id }),
    promptToast() {}, TOAST_SHORT_MS: 2000,
    NotificationEventBus: { authoritativeVersion: () => 0, current: () => ({ unread: 1 }), subscribe: () => () => {},
      decrementUnread() {}, publish() {} },
    LoginGate: {
      requestLogin() { loginRequests++; }, ensureLoggedIn: () => true,
      subscribeBecameLoggedIn(fn) { loginListeners.add(fn); return () => loginListeners.delete(fn); }
    },
    ForEach(items, render, key) {
      for (let i = 0; i < items.length; i++) {
        const id = key?.(items[i], i);
        if (key) keys.push(id);
        // ArkUI keeps the builder's captured row for an existing key. Re-evaluate
        // modifiers (e.g. opacity) against live page state, not a new row value.
        if (options.retainRows && (items === page.threads || items === page.items)) {
          const row = retained.get(id) ?? items[i];
          nextRows.set(id, row);
          render(row, i);
        } else {
          render(items[i], i);
        }
      }
    }
  });
  f.load('common/utils/RelativeTime');
  f.load('common/theme/Metrics');
  f.load('common/theme/ThemeAccent');
  for (const key of ['HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType', 'LayoutSafeAreaEdge',
    'ImmersiveLightArea', 'SymbolRenderingStrategy', 'TextAlign', 'TouchType', 'Axis', 'HitTestMode']) {
    f.context[key] = new Proxy({}, { get: (_, k) => k });
  }
  for (const key of ['HdsNavigation', 'List', 'ListItem', 'Refresh', 'ChoiceChip', 'UserAvatar', 'ListFooter',
    'LoadStateView', 'FaIconView', 'Circle', 'NotificationListItem', 'NotificationPage', 'MessageInboxPage', 'FollowersListPage']) {
    f.context[key] = f.component(key);
  }
  if (name === 'MessageCenterPage') {
    const build = lower(method(readEts('views/components/GuestLoginCard'), 'build'));
    const Card = f.run(`class Card { ${build} }; Card`);
    f.context.GuestLoginCard = props => Object.assign(new Card(), { accent: f.run('DEFAULT_ACCENT') }, props).build();
  }
  const listItemGroup = f.component('ListItemGroup');
  f.context.ListItemGroup = (props, child) => listItemGroup(props, () => { props.header?.call(page); child?.(); });
  const read = (kind, ...args) => {
    calls.push([kind, ...args]);
    return options.read ? options.read(kind, ...args) : Promise.resolve(messageOk(
      kind === 'reminders' ? [] : kind === 'following' ? { items: [], hasMore: false } : { threads: [], hasMore: false }));
  };
  f.context.MessageService = class {
    getPrivateInbox(username, page) { return read('private', username, page); }
    getChatInbox() { return read('chat'); }
    getInbox(username, page) { return read('legacy-fallback', username, page); }
  };
  f.context.UserProfileService = class { getFollowList(...args) { return read('following', ...args); } };
  f.context.UserRelationService = class {
    followUser() { writes++; return Promise.resolve(messageOk(true)); }
    unfollowUser() { writes++; return Promise.resolve(messageOk(true)); }
  };
  f.context.NotificationApi = class {
    audienceCurrent() { return true; }
    load(...args) { return read('reminders', ...args); }
    markRead() { writes++; return Promise.resolve(true); }
    markAllRead() { writes++; return Promise.resolve(true); }
  };
  f.load('services/notification/NotificationFilter');
  if (name === 'NotificationPage') {
    Object.assign(f.context, { AppConstants: { BASE_URL: 'https://linux.do' }, url: { URL: { parseURL: x => new URL(x) } } });
    for (const path of ['content/WebAddress', 'credit/RedEnvelopeLink', 'content/LinkRouter']) f.load(`services/${path}`);
  }
  f.load('services/notification/NotificationRouting');
  const source = readEts(`views/${name === 'BottomTabBar' ? 'components' : 'pages'}/${name}`);
  const code = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/@(?:Component|Builder)\s*/g, '')
    .replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace(`export struct ${name}`, `class ${name}`).replace(/^export /gm, '');
  const { Page, sections } = f.run(`(() => {${lower(code)}\nreturn {Page: ${name}, sections: typeof MessageCenterSection === 'undefined' ? undefined : MessageCenterSection};})()`);
  const page = Object.assign(new Page(), { bridge: {}, isArkWebReady: true, username: 'alice',
    getUIContext: () => ({}) }, options.props);
  const render = () => {
    f.nodes.length = 0; keys.length = 0; nextRows = new Map();
    page.build();
    retained = nextRows;
    return f.nodes;
  };
  const mount = () => { page.aboutToAppear?.(); return render(); };
  const storage = (key, value) => {
    const declaration = new RegExp(`@StorageProp\\(${key}\\)\\s+@Watch\\('([^']+)'\\)\\s+(?:private )?(\\w+)`).exec(source);
    if (!declaration) throw new Error(`${name} must watch ${key}`);
    page[declaration[2]] = value; page[declaration[1]]();
  };
  const prop = (key, value) => {
    const declaration = new RegExp(`@Prop\\s+@Watch\\('([^']+)'\\)\\s+(?:private )?${key}\\s*:`).exec(source);
    if (!declaration) throw new Error(`${name} must watch prop ${key}`);
    if (page[key] !== value) { page[key] = value; page[declaration[1]](); }
  };
  return { ...f, page, mount, render, storage, prop, calls, keys, sections, source, loginListeners,
    loginRequests: () => loginRequests, writes: () => writes,
    labels: () => f.nodes.filter(n => n.name === 'Text').map(n => String(n.args[0])),
    find: (name, label) => f.nodes.find(n => n.name === name && (label === undefined || n.args[0]?.label === label || n.args[0] === label)) };
}
