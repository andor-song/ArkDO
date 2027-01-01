import { readEts, lower, method } from './arkui-vm.mjs';
import { messagePageFixture } from './message-page-vm.mjs';

// Use the real Root instance, including the closures captured by its destination builders.
export function rootMethods(f, ...names) {
  const source = readEts('views/pages/RootTabPage');
  const code = names
    .map(name => lower(method(source, name))).join('\n');
  const type = f.run(`(() => { const LOG_TAG = '[Root fixture]'; return class RootSlice { ${code} }; })()`);
  for (const key of Object.getOwnPropertyNames(type.prototype)) if (key !== 'constructor') f.page[key] = type.prototype[key];
}

export function center(f) {
  rootMethods(f, 'NavDestinationBuilder', 'readMessageCenterHostState');
  let props;
  f.context.MessageCenterPage = value => { props = value; };
  f.page.NavDestinationBuilder(f.context.AppRouteName.NOTIFICATIONS, {});
  const panel = messagePageFixture('MessageCenterPage', { props });
  panel.mount();
  return panel;
}

export function slice(f, name, methods, fields = {}) {
  const source = readEts(`views/pages/${name}`);
  const body = methods
    .map(m => lower(method(source, m))).join('\n');
  const Type = f.run(`(() => { const LOG_TAG = '[${name}]', DIAG_TAG = LOG_TAG;
    return class Page { ${body} }; })()`);
  return Object.assign(new Type(), fields);
}

export function lifecycle(f) {
  const routes = [], dialogs = [];
  Object.assign(f.context, { NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } },
    DRAFTS_COMPOSER_VISIBLE_KEY: 'draftOverlay', DialogAlignment: { Center: 0 }, Curve: {}, PAGE_PADDING: 16,
    HitTestMode: {}, RelativeTime: { fromNow: () => '' }, promptToast() {}, ComposerPage: f.component('ComposerPage'),
    TransitionEffect: { OPACITY: { animation() {} } }, DraftEventBus: { notifyDeleted() {} },
    DRAFT_REFRESH_DELAY_MS: 320,
    smartReachBottomAlignRules() {}, ChallengeShortcutPrefs: { load() {} },
    ChallengeShortcutEventBus: { reset() {}, subscribe: () => () => {} },
    TopicReadStateEventBus: { subscribe: () => () => {} }, TopicMetadataEventBus: { subscribe: () => () => {} },
    createDefaultTopicListQuery: () => ({ filter: 'latest' }), clearHomeIncomingTopics: () => ({}), partitionPinnedFirst: rows => rows,
    friendlyFailure: () => 'failure', rawFailure: () => 'failure' });
  f.load('navigation/AppRoutes', ['AppRouteName', 'isDraftsRouteParam', 'buildDraftsRouteParam', 'isTopicDetailRouteParam',
    'buildTopicDetailRouteParam', 'buildTopicDetailDraftRouteParam', 'isPmComposeRouteParam']);
  f.load('models/Draft', ['DraftAction']);
  f.load('services/message/MessageBusEventBus', ['extractTopicPostChange']);
  f.load('services/topic/PostDataSource', ['PostDataSource']);
  f.page.navPathStack = { pushPath: r => routes.push(r), getAllPathName: () => routes.map(r => r.name),
    size: () => routes.length, getParamByIndex: i => routes[i]?.param,
    removeByIndexes: indexes => { for (const i of [...indexes].sort((a, b) => b - a)) routes.splice(i, 1); },
    removeByName(name) { this.removeByIndexes(routes.flatMap((r, i) => r.name === name ? [i] : [])); } };
  rootMethods(f, 'NavDestinationBuilder', 'openTopicDetailById', 'getAnonymousUser', 'HomeRoot', 'clearPrivateRoutes');
  const getUIContext = () => ({ showAlertDialog: d => dialogs.push(d), animateTo: (options, fn) => { fn(); options.onFinish?.(); }, getHostContext: () => ({}) });
  return { routes, dialogs, getUIContext };
}
