import assert from 'node:assert/strict';
import test from 'node:test';
import { alice, bob, json, renderLoginPage, settle } from './helpers/native-root-account.mjs';
import { nativeRootRuntime, html } from './helpers/native-root-runtime.mjs';
import { messagePageFixture, messageOk, messageThread } from './helpers/message-page-vm.mjs';
import { center, lifecycle, rootMethods, slice } from './helpers/native-integrated-runtime.mjs';
import { readEts, method, lower } from './helpers/arkui-vm.mjs';
import { draftPreferences, privateDraftDatabase } from './helpers/draft-disk.mjs';

async function expire(f) {
  f.state.sessionReply = () => json({ current_user: null });
  await f.page.notificationService.refresh(); await f.drain();
  assert.equal(f.context.NativeAccountContext.get(), undefined);
}
async function login(f, user) {
  f.state.sessionReply = () => json({ current_user: user }); f.state.bootstrap = () => html(user);
  f.page.openLoginPage(); await renderLoginPage(f).signalLoginSuccess('pageEnd'); await f.page.nativeSessionTask; await f.drain();
  assert.equal(f.context.NativeAccountContext.get().accountId, String(user.id));
}

function mountDrafts(f, ui, who, effects) {
  const ctx = f.context, item = { action: ctx.DraftAction.PRIVATE_MESSAGE, draftKey: 'same', sequence: 7,
    recipientUsernames: [`to-${who}`], title: `title-${who}`, displayTitle: `title-${who}`, excerpt: `body-${who}`, reply: `body-${who}` };
  const pending = Promise.withResolvers(); let first = true;
  if (!ctx.PrivateDraftReceiptStore) {
    ctx.preferences = draftPreferences(new Map());
    const db = privateDraftDatabase();
    ctx.relationalStore = db.platform.relationalStore;
    ctx.util = { ...ctx.util, ...db.platform.util };
    f.load('services/draft/PrivateDraftReceiptStore', ['PrivateDraftReceiptStore']);
    f.load('services/draft/PrivateDraftRecovery', ['PrivateDraftRecovery']);
  }
  ctx.DraftService = class {
    async getPage() { if (!first) await pending.promise; first = false; return messageOk({ drafts: [item], nextOffset: 1, hasMore: false }); }
    async deleteDraft(...args) { effects.push(['delete', f.page.currentUser?.id, ...args]); return messageOk(true); }
  };
  ctx.TopicService = class { async createPrivateMessage(to, raw, title) {
    effects.push(['send', f.page.currentUser?.id, to[0], raw, title]); return effects.sending ?? messageOk({ topicId: 42 });
  } };
  let page;
  ctx.DraftsPage = props => {
    page = slice(f, 'DraftsPage', ['aboutToAppear', 'aboutToDisappear', 'invalidateAudience', 'closePreview', 'resolveDraftMedia', 'loadInitial', 'DraftRow',
      'actionLabel', 'openDraft', 'openPrivateComposerForDraft', 'confirmDelete', 'performDelete', 'submitResumedPrivateMessage',
      'PrivateComposer', 'currentPrivateComposer', 'requestPrivateClose', 'resetPrivateComposer', 'privateStatus',
      'matchesPrivateDraft', 'reviewPrivateDraft', 'startPrivateEditor', 'savePrivateEdit',
      'build', 'refreshAfterDraftChange', 'closePrivateComposer'], { ...props, ...ui, drafts: [], deletingDraftKey: '',
      privateComposerGeneration: 0, privateChange: 0, localEditKeys: new Set(),
      refreshTimer: -1, ListRoot() {}, loadCategories() {}, accent: {} });
    page.aboutToAppear();
  };
  const route = { name: ctx.AppRouteName.DRAFTS, param: ctx.buildDraftsRouteParam(f.page.currentUser.username) };
  ui.routes.push(route); f.page.NavDestinationBuilder(route.name, route.param);
  return { pending, page, async open() {
    await settle(); assert.equal(page.drafts.length, 1); page.DraftRow(page.drafts[0]);
    const open = f.nodes.findLast(n => n.name === 'Column' && n.props.onClick).props.onClick;
    f.nodes.findLast(n => n.props.accessibilityText === '删除草稿').props.onClick();
    open(); page.build();
    return { open, confirm: ui.dialogs.at(-1).secondaryButton.action,
      send: f.nodes.findLast(n => n.name === 'ComposerPage').args[0].onSubmitPrivateMessage };
  } };
}

for (const next of [bob, alice]) test(`draft row/dialog/PM/editor lose Alice's grant before ${next.username} replacement`, async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), effects = [];
  const a = mountDrafts(f, ui, 'A', effects), old = await a.open(), read = a.page.loadInitial(true);
  assert.deepEqual(Array.from(a.page.resumePrivateRecipients), ['to-A']);
  assert.equal(a.page.resumePrivateTitle, 'title-A'); await expire(f);
  assert.equal(a.page.drafts.length, 0); assert.equal(a.page.showPrivateComposer, false);
  assert.equal(a.page.resumePrivateRecipients.length, 0); assert.equal(a.page.resumePrivateText, '');
  assert.equal(a.page.resumePrivateTitle, '');
  assert.ok(!ui.dialogs[0].message.includes('title-A')); assert.equal(f.context.AppStorage.get('draftOverlay'), false);
  old.open(); old.confirm(); assert.equal(f.page.isSheetVisible, false);
  await login(f, next); a.pending.resolve(); await read; old.open(); old.confirm();
  assert.equal(await old.send('body-A', 0, 0, 'title-A'), false); assert.deepEqual(effects, []);
  assert.equal(a.page.drafts.length, 0); assert.equal(a.page.showPrivateComposer, false);
  const b = mountDrafts(f, ui, 'fresh', effects), fresh = await b.open();
  assert.equal(await fresh.send('body-fresh', 0, 0, 'title-edited'), true);
  assert.deepEqual(effects, [['send', next.id, 'to-fresh', 'body-fresh', 'title-edited'], ['delete', next.id, 'same', 7]]);
});

test('late send success cannot delete the replacement draft', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), effects = [];
  const a = mountDrafts(f, ui, 'A', effects), old = await a.open(), send = Promise.withResolvers();
  effects.sending = send.promise; const done = old.send('body-A', 0, 0, 'title-A'); await expire(f); await login(f, bob);
  send.resolve(messageOk({})); await done; assert.equal(effects.length, 1);
});

function detail(f, ui, param, loaded = true) {
  const tracking = { stopped: 0, started: 0 };
  const page = slice(f, 'TopicDetailPage', ['aboutToAppear', 'aboutToDisappear', 'invalidateAudience', 'releaseComposerOverlay',
    'openTopicActionsPanel', 'closeTopicActionsPanel', 'openUserCard', 'closeUserCard', 'openMetaPanel', 'closeMetaPanel',
    'openSearchPanel', 'closeSearchPanel', 'currentTopicId', 'openNotificationPanel', 'closeNotificationPanel',
    'consumeOverlayBack',
    'invalidateEarlierPrefetch', 'resetCreatedPostFetch', 'subscribeTopicChannel', 'onRealtimePostsToggled', 'clearIncomingBanner',
    'handleMessageBusEvent', 'getTitle', 'isDraftOwnerCurrent', 'handleSessionChanged', 'clearDraftTimers'], {
    ...ui, param, bridge: f.bridge, currentUser: f.page.currentUser ?? { id: 0 }, draftPageActive: true, realtimePostsEnabled: true,
    dataSource: new f.context.PostDataSource(), detail: loaded ? { id: param.topicId, title: param.title } : undefined,
    pendingPosts: [{ raw: 'held' }], hasMorePosts: true, incomingNewPostCount: 0,
    presence: { start() {}, stop() {}, resync() {}, handleBusEvent() {} },
    readController: { attach() {}, detach() { tracking.stopped++; } }, startReadingTrackerIfNeeded() { tracking.started++; },
    topicRequestEpoch: 1, earlierEpoch: 1, editDraftTimer: -1, replyDraftTimer: -1, createdFetchTimer: -1,
    showFullComposer: true, pendingReplyText: 'secret', flushComposerDraft() {}, loadTopicDetail() {} });
  if (loaded) page.dataSource.reset([{ id: 12, cooked: 'secret' }]);
  page.aboutToAppear();
  if (loaded) page.subscribeTopicChannel();
  return { page, tracking };
}

test('topic Back unwinds visible panels in paint order, then emoji/input, and unregisters on exit', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f);
  let back;
  f.context.SEARCH_MODE_USER = 'user';
  const { page } = detail(f, { ...ui, registerOverlayBack(handler) {
    back = handler; return () => { back = undefined; };
  } }, { topicId: 42, title: 'public' });
  page.showFullComposer = false; page.openMetaPanel(); page.openNotificationPanel();
  page.openSearchPanel('keyword'); page.openTopicActionsPanel(); page.openUserCard({ username: 'bob' });
  const panels = ['userCardVisible', 'topicActionsPanelVisible', 'searchPanelVisible', 'notificationPanelVisible', 'metaPanelVisible'];
  for (const [i, key] of panels.entries()) {
    assert.equal(page[key], true); assert.equal(back?.() ?? false, true, `must intercept ${key}`);
    assert.equal(page[key], false); assert.ok(panels.slice(i + 1).every(k => page[k]));
  }
  assert.equal(back(), false);
  page.showComposer = true; page.inlineBackTick = 0;
  page.openTopicActionsPanel(); back(); assert.equal(page.inlineBackTick, 0);
  assert.equal(back(), true); assert.equal(page.inlineBackTick, 1);
  page.aboutToDisappear(); assert.equal(back, undefined);
});

for (const covered of [false, true]) test(`PM detail and its route are invalidated immediately (covered=${covered})`, async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), panel = center(f);
  panel.find('ChoiceChip', '私信').args[0].onTap(); panel.render();
  const inbox = messagePageFixture('MessageInboxPage', { props: panel.find('MessageInboxPage').args[0],
    read: () => Promise.resolve(messageOk({ threads: [messageThread(42)], hasMore: false })) });
  inbox.mount(); await settle(); inbox.render();
  let row = inbox.find('Text', '会话 42'); while (row && !row.props.onClick) row = row.parent;
  row.props.onClick(); const route = ui.routes.at(-1);
  assert.equal(route.param.title, '会话 42'); const { page, tracking } = detail(f, ui, route.param);
  if (covered) ui.routes.push({ name: 'covered' });
  await expire(f); assert.equal(page.detail, undefined); assert.equal(page.dataSource.totalCount(), 0);
  assert.ok(!page.showFullComposer && !page.pendingPosts.length && !page.pendingReplyText);
  assert.equal(page.getTitle(), ''); assert.equal(route.param.title, ''); assert.ok(tracking.stopped);
  assert.ok(!ui.routes.includes(route));
  await login(f, bob); row.props.onClick(); assert.ok(!ui.routes.some(r => r.param?.title === '会话 42'));
  assert.equal(tracking.started, 0); assert.equal(f.page.nativeMessageBus.dynamicChannels.has('/topic/42'), false);
});

test('two real details, repeated config, toggle, rapid reopen and old grant release share one channel', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f);
  const open = () => detail(f, ui, { topicId: 42, title: 'public' }).page;
  const live = () => f.page.nativeMessageBus.dynamicChannels.has('/topic/42');
  const a = open(), b = open(); assert.ok(live());
  f.context.MessageBusEventBus.publish({ type: 'status', stage: 'config-ready' });
  b.aboutToDisappear(); await f.advance(700); assert.ok(live());
  f.context.MessageBusEventBus.publish({ type: 'message', channel: '/topic/42', data: { type: 'created', id: 101 } });
  assert.equal(a.incomingNewPostCount, 1); assert.equal(b.incomingNewPostCount, 0);
  a.realtimePostsEnabled = false; a.onRealtimePostsToggled(); assert.ok(!live());
  a.realtimePostsEnabled = true; a.onRealtimePostsToggled(); a.aboutToDisappear();
  const c = open(); await f.advance(700); assert.ok(live());
  c.aboutToDisappear(); await login(f, bob); const d = open(); await f.advance(700); assert.ok(live());
  d.aboutToDisappear(); assert.ok(!live());
});

for (const early of [true, false]) test(`Home replaces ${early ? 'nonempty' : 'busy'} guest rows once, clears restricted filter before guest failure`, async t => {
  const f = await nativeRootRuntime(t); const ui = lifecycle(f);
  const restore = Promise.withResolvers(), guest = Promise.withResolvers(), account = Promise.withResolvers();
  f.state.sessionReply = () => restore.promise; f.page.prepareTransport();
  const reads = [], rows = [];
  const home = slice(f, 'HomePage', ['aboutToAppear', 'handleHostReadyEpoch', 'handleSessionChanged', 'refreshLatestTopics',
    'handleAudienceChanged', 'runPendingSessionRefresh', 'clearIncomingTopicsState', 'resetAndReload'], {
    ...ui, bridge: f.bridge, isArkWebReady: true, nativeGuest: true, hostReadyEpoch: 0,
    listQueryEpoch: 0, listRequestEpoch: 0, listQuery: { filter: 'latest' }, topics: [],
    topicDataSource: { reset(items) { rows.splice(0, rows.length, ...items); return 0; } },
    syncActiveFilterIndicator() {}, onPendingScopeChanged() {}, onComposerRequested() {}, syncSessionVersion() {},
    loadSiteMetadataIfNeeded() {}, checkVersionAnnouncement() {}, currentFeedTitle() { return 'test'; },
    onSessionRecheck() {}, runPendingIncomingRefresh() {}, onActiveScopeMirror() {},
    fetchTopicPage() { reads.push(f.context.NativeAccountContext.get()?.accountId ?? 'guest');
      return [guest.promise, account.promise, Promise.resolve({ success: false, statusCode: 503 })][reads.length - 1]; }
  });
  // Mirror ArkUI's live nativeGuest prop before deferred audience refreshes run.
  Object.defineProperty(home, 'nativeGuest', { get: () => f.page.nativeGuest });
  home.aboutToAppear(); assert.deepEqual(reads, ['guest']);
  if (early) { guest.resolve(messageOk({ topics: [{ title: 'guest' }] })); await settle(); assert.equal(rows.length, 1); }
  restore.resolve(json({ current_user: alice })); await f.page.nativeSessionTask;
  home.hostReadyEpoch = f.page.hostReadyEpoch; home.handleHostReadyEpoch();
  if (!early) guest.resolve({ success: false, statusCode: 0 });
  await f.drain(); assert.deepEqual(reads, ['guest', '104']);
  account.resolve(messageOk({ topics: [{ title: 'private' }] })); await f.drain();
  assert.equal(rows[0].title, 'private'); assert.equal(home.loadFailed, false);
  home.listQuery.filter = 'unread'; home.draftQuery = { filter: 'unread' };
  await expire(f); assert.equal(home.topics.length, 0); assert.equal(rows.length, 0);
  assert.equal(home.listQuery.filter, 'latest'); assert.equal(home.draftQuery.filter, 'latest');
  assert.deepEqual(reads, ['guest', '104', 'guest']); assert.equal(home.loadFailed, true);
});

function overlay(f) {
  const source = readEts('views/components/SearchOverlay');
  const reads = [], clicks = [], categories = Promise.withResolvers();
  const request = () => { const d = Promise.withResolvers(); reads.push(d); return d.promise; };
  Object.assign(f.context, { KeyboardAvoidMode: {}, SearchHistoryStore: { load: () => [] },
    TopicService: class { search() { return request(); } }, UserProfileService: class { searchUsers() { return request(); } } });
  f.load('services/search/SearchFilters', ['SearchFilters']); f.load('services/search/SearchScope', ['SEARCH_TYPE_TOPICS', 'SEARCH_TYPE_USERS']);
  Object.assign(f.context, { CategoryIndex: { find() {}, findParent() {}, clearCache() {} }, List: f.component('List'), ListItem: f.component('ListItem'),
    TopicListItem: f.component('TopicListItem'), UserAvatar: f.component('UserAvatar') });
  const names = ['ResultsView', 'UserResultRow', 'resultCount', 'aboutToAppear', 'aboutToDisappear', 'loadCategories', 'runSearch', 'runUserSearch', 'runTopicSearch',
    'resetResults', 'clearDebounce', 'handleQueryChanged', 'handleResultClick', 'handleResultUnreadClick', 'collect',
    'trimmedQuery', 'canSearch', 'parseHighlights', 'invalidateAudience', 'loadMore'];
  const Type = f.run(`(() => { ${source.slice(source.indexOf('const LOG_TAG'), source.indexOf('@Component')).replace(/^export /gm, '')}
    return class Overlay { ${names.map(n => lower(method(source, n))).join('\n')} }; })()`);
  const page = Object.assign(new Type(), { bridge: f.bridge, isArkWebReady: true, categoryIndex: { loadIfNeeded: () => categories.promise },
    categories: [], searchType: f.context.SEARCH_TYPE_TOPICS, searchSeq: 0, audienceEpoch: 0, resultGeneration: 0,
    searchBarBottomOffset: () => 0, onOpenUser: user => clicks.push(user),
    rowActions: { copyLink: x => clicks.push(x), share: x => clicks.push(x) }, filters: new f.context.SearchFilters(),
    debounceTimer: -1, getUIContext: () => ({ setKeyboardAvoidMode() {} }), focusInput() {}, hostContext() {},
    hideKeyboard() {}, saveHistory() {}, onOpenTopic: x => clicks.push(x), onOpenTopicAtPost: x => clicks.push(x) });
  page.aboutToAppear();
  function row() {
    f.nodes.length = 0; page.ResultsView(page.resultGeneration);
    if (page.searchType === f.context.SEARCH_TYPE_USERS) return f.nodes.find(n => n.name === 'Row' && n.props.onClick).props;
    return f.nodes.find(n => n.name === 'TopicListItem').args[0];
  }
  return { page, categories, clicks, reads, row };
}

for (const type of ['topics', 'users', 'debounce']) test(`Search clears visible and pending ${type} across transport swap; only manual search can repopulate`, async t => {
  const f = await nativeRootRuntime(t, true, null); await f.start();
  const { page, reads, categories, clicks, row } = overlay(f);
  const old = { id: 42, title: 'private title', searchBlurb: 'private blurb', lastReadPostNumber: 4 };
  const result = topic => messageOk({ topics: [topic], hasMore: true });
  page.query = 'private'; const first = page.runSearch(true); reads[0].resolve(result(old)); await first;
  const stale = row(); assert.equal(stale.topic, old); stale.onTopicClick(old); assert.deepEqual(clicks, [old]);
  if (type === 'users') { page.searchType = f.context.SEARCH_TYPE_USERS; page.runSearch(true); }
  else if (type === 'debounce') page.handleQueryChanged('private-next');
  else page.loadMore();
  page.filterSheetVisible = true; f.bridge.setPublicClient(undefined);
  assert.equal(page.results.length, 0); assert.equal(page.query, ''); assert.equal(page.filterSheetVisible, false);
  f.page.startGuestClient(); categories.resolve([{ name: 'private' }]);
  reads[1]?.resolve(type === 'users' ? messageOk([alice]) : result({ ...old, id: 43 }));
  await f.advance(500); await f.drain(); stale.onTopicClick(old); stale.onUnreadBadgeClick(old);
  assert.equal(page.userResults.length + page.results.length + page.highlights.length + page.categories.length, 0);
  assert.equal(page.hasMore, false); assert.equal(page.isSearching || page.isLoadingMore, false);
  assert.equal(reads.length, type === 'debounce' ? 1 : 2); assert.equal(clicks.length, 1);
  page.searchType = f.context.SEARCH_TYPE_TOPICS; page.query = 'fresh'; const next = page.runSearch(true);
  const fresh = { id: 42, title: 'fresh' }; reads.at(-1).resolve(result(fresh)); await next;
  stale.onTopicClick(old); stale.onUnreadBadgeClick(old); stale.onCopyLink(old); stale.onShareTopic(old);
  row().onTopicClick(fresh); assert.deepEqual(clicks, [old, fresh]); page.aboutToDisappear();
});

test('transport hold publishes no retiring client, no extra Home read, safe Back, fresh guest then verified public reader', async t => {
  const f = await nativeRootRuntime(t, true, null); await f.start(); const ui = lifecycle(f);
  const source = readEts('views/pages/TopicDetailPage').split('export struct TopicAudiencePage')[1];
  const Type = f.run(`class Wrapper ${lower(source.replace(/@(?:Prop|State) /g, ''))}; Wrapper`);
  const mounts = [], images = [], reads = [], callbackReady = [];
  f.context.TopicDetailPage = props => mounts.push(props);
  let backs = 0;
  const wrapper = Object.assign(new Type(), { bridge: f.bridge, isArkWebReady: true, param: { topicId: 42, title: 'retired' },
    onBack: () => backs++, readUser: () => f.page.currentUser, onOpenImages: value => images.push(value) });
  wrapper.aboutToAppear(); wrapper.build(); const old = mounts.at(-1); assert.equal(old.currentUser.id, 0);
  const home = slice(f, 'HomePage', ['aboutToAppear', 'handleAudienceChanged', 'clearIncomingTopicsState'], {
    ...ui, bridge: f.bridge, topics: [], isArkWebReady: true, topicDataSource: { reset() {} }, syncSessionVersion() {},
    syncActiveFilterIndicator() {}, onPendingScopeChanged() {}, onComposerRequested() {}, loadSiteMetadataIfNeeded() {}, checkVersionAnnouncement() {},
    refreshLatestTopics() { reads.push(f.bridge.canFetch()); } });
  home.aboutToAppear(); f.bridge.watchAudience(() => callbackReady.push(f.bridge.canFetch()));
  f.bridge.setPublicClient(undefined); await f.drain(); wrapper.build();
  assert.equal(mounts.length, 1); assert.deepEqual(reads, [true]); assert.equal(wrapper.param.title, '');
  const back = f.nodes.find(n => n.name === 'Button' && n.args[0] === '返回'); assert.ok(back); back.props.onClick();
  assert.equal(backs, 1); assert.deepEqual(callbackReady, [false]);
  f.page.startGuestClient(); await f.drain(); wrapper.build(); assert.deepEqual(reads, [true, true]);
  assert.equal(mounts.length, 2); assert.equal(mounts.at(-1).currentUser.id, 0);
  await login(f, alice); wrapper.build(); assert.equal(mounts.at(-1).currentUser.id, alice.id);
  old.onOpenImages(['retired']); back.props.onClick(); assert.equal(backs, 1); assert.deepEqual(images, []);
  mounts.at(-1).onOpenImages(['current']); assert.deepEqual(images, [['current']]); wrapper.aboutToDisappear();
  mounts.at(-1).onOpenImages(['late']); assert.deepEqual(images, [['current']]);
});

test('viewer revocation restores chrome and insets, late window cannot regain ownership', async t => {
  const f = await nativeRootRuntime(t); await f.start(); lifecycle(f);
  rootMethods(f, 'openImageViewer', 'closeImageViewer', 'onImageViewerCovered', 'onImageViewerRevealing');
  const events = [], window = Promise.withResolvers();
  Object.assign(f.context, { APP_IS_DARK_STORAGE_KEY: 'dark', window: { getLastWindow: () => window.promise },
    ImmersiveWindow: { suppressInsetSync: flag => events.push(flag), applyBarContentColor() {} } });
  f.page.openImageViewer([{ url: 'private' }], 3);
  f.page.viewerWindow = { async setWindowSystemBarEnable(bars) { events.push([...bars]); } };
  f.page.viewerBarHidden = true; await expire(f); window.resolve({}); await f.drain();
  assert.equal(f.page.showImageViewer, false); assert.equal(f.page.viewerImages.length, 0);
  assert.deepEqual(events, [true, ['status', 'navigation'], false]); assert.equal(f.page.viewerWindow, undefined);
});

test('guest replacement observer sees the final client, not the outgoing one', async t => {
  const f = await nativeRootRuntime(t, true, null); await f.start(); const readiness = [];
  f.bridge.watchAudience(() => readiness.push(f.bridge.canFetch()));
  f.bridge.setPublicClient(undefined); f.page.startGuestClient(); assert.deepEqual(readiness, [false, true]);
});

test('a stale lease release after a same-page toggle cannot retire the newer acquisition', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f);
  const a = detail(f, ui, { topicId: 42, title: 'A' }).page, b = detail(f, ui, { topicId: 42, title: 'B' }).page;
  const bus = f.page.nativeMessageBus, old = a.releaseTopic;
  a.realtimePostsEnabled = false; a.onRealtimePostsToggled(); a.realtimePostsEnabled = true; a.onRealtimePostsToggled();
  old(); b.aboutToDisappear(); assert.ok(bus.dynamicChannels.has('/topic/42'));
  const release = a.releaseTopic; await login(f, bob); const c = detail(f, ui, { topicId: 42, title: 'C' }).page;
  release(); await f.advance(700); assert.ok(f.page.nativeMessageBus.dynamicChannels.has('/topic/42'));
  c.aboutToDisappear(); assert.ok(!f.page.nativeMessageBus.dynamicChannels.has('/topic/42'));
});

test('late Alice detail and metadata cannot reappear after a denied replacement read or launch any editor', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f);
  const param = { topicId: 42, title: 'A' }, slow = Promise.withResolvers(), categories = Promise.withResolvers();
  let result = slow.promise;
  f.context.LOG_TAG = '[reader]'; f.context.TopicService = class { getTopicDetail() { return result; } };
  const open = (loaded = true) => {
    const page = detail(f, ui, param, loaded).page;
    const src = readEts('views/pages/TopicDetailPage');
    for (const name of ['loadTopicDetail', 'getSlugLabel', 'loadSiteMetadataIfNeeded', 'submitReply']) {
      page[name] = f.run(`(class Reader { ${method(src, name)} }).prototype.${name}`);
    }
    page.isArkWebReady = true; page.categories = []; page.categoryIndex = { loadIfNeeded: () => categories.promise };
    return page;
  };
  const a = open(), pending = a.loadTopicDetail(), scoped = a.bridge;
  await expire(f); await login(f, bob); result = Promise.resolve({ success: false, statusCode: 403 });
  const b = open(false); b.categoryIndex = { loadIfNeeded: async () => null };
  await b.loadTopicDetail(); slow.resolve(messageOk({ posts: [{ id: 12 }], title: 'secret' })); categories.resolve([{ name: 'secret' }]);
  await pending; await f.drain(); const count = f.wire.length;
  assert.equal(await a.submitReply('old', 0, 0), false);
  assert.equal((await scoped.deleteForm('/drafts/same.json', 'sequence=7')).success, false);
  assert.equal((await scoped.postForm('/posts', 'raw=old')).success, false);
  assert.equal(f.wire.length, count); assert.equal(a.categories.length, 0);
  assert.equal(f.page.nativeMessageBus.dynamicChannels.has('/topic/42'), false);
  for (const page of [a, b]) { assert.equal(page.detail, undefined); assert.equal(page.getTitle(), ''); assert.equal(page.dataSource.totalCount(), 0); }
});

for (const key of ['onTopicClick', 'onUnreadBadgeClick', 'onCopyLink', 'onShareTopic', 'onClick']) {
  test(`Search ${key}: accept a wrapped row but never an old generation with the same ID`, async t => {
    const f = await nativeRootRuntime(t, true, null); await f.start();
    const { page, reads, clicks, row } = overlay(f), users = key === 'onClick';
    const search = async title => {
      const canonical = { id: 42, username: 'same', title, lastReadPostNumber: 2 };
      if (users) page.searchType = f.context.SEARCH_TYPE_USERS;
      page.query = 'test'; const done = page.runSearch(true);
      reads.at(-1).resolve(messageOk(users ? [canonical] : { topics: [canonical], hasMore: false })); await done;
      const props = row();
      // Model a distinct @ObjectLink view. The rendered parent, not the callback payload, owns the value.
      return { canonical, tap: () => props[key](new Proxy(canonical, {})) };
    };
    const a = await search('A'); a.tap(); assert.equal(clicks.length, 1); assert.equal(clicks[0], a.canonical);
    f.page.startGuestClient(); const b = await search('B'); a.tap(); assert.equal(clicks.length, 1);
    b.tap(); assert.equal(clicks[1], b.canonical); page.aboutToDisappear(); b.tap(); assert.equal(clicks.length, 2);
  });
}

test('Home row and composer callbacks cannot use a replacement account, even with the same IDs', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), events = [];
  const source = readEts('views/pages/HomePage');
  const row = method(source, 'FeedRow'), composer = method(source, 'HomeComposer');
  const Page = f.run(`class Home { ${row} ${composer} ${method(source, 'submitNewTopic')} }; Home`);
  Object.assign(f.context, { TopicListItem: f.component('TopicListItem'), CategoryIndex: { find() {}, findParent() {}, clearCache() {} },
    submitNewTopic: async () => { events.push('post'); return true; } });
  const home = Object.assign(new Page(), {
    ...ui, pageActive: true, listQueryEpoch: 0, accountUser: alice, bridge: f.bridge,
    incomingTopicHighlightDeadline() {}, onTopicClick: topic => events.push(topic.title), handleUnreadBadgeClick: () => events.push('unread'),
    rowActions: { markRead: () => events.push('mark'), share: () => events.push('share'), copyLink: () => events.push('copy') } });
  function render(title) {
    const topic = { id: 42, title }; home.FeedRow(topic, home.listQueryEpoch); home.HomeComposer(f.bridge.bindAudience());
    const props = f.nodes.findLast(n => n.name === 'TopicListItem').args[0];
    const send = f.nodes.findLast(n => n.name === 'ComposerPage').args[0].onSubmitTopic;
    return async () => {
      for (const key of ['onTopicClick', 'onUnreadBadgeClick', 'onMarkRead', 'onShareTopic', 'onCopyLink']) props[key](new Proxy(topic, {}));
      await send(title, 1, 'test', [], 0, 0);
    };
  }
  const watcher = slice(f, 'HomePage', ['handleAudienceChanged', 'clearIncomingTopicsState']);
  Object.assign(home, { topicDataSource: { reset() {} }, syncActiveFilterIndicator() {}, refreshLatestTopics() {},
    clearIncomingTopicsState: watcher.clearIncomingTopicsState });
  f.bridge.watchAudience(() => watcher.handleAudienceChanged.call(home));
  const prior = render('retired'); await expire(f); await login(f, alice);
  await prior(); assert.deepEqual(events, []);
  await render('fresh')(); assert.deepEqual(events, ['fresh', 'unread', 'mark', 'share', 'copy', 'post']);
});

test('Drafts transport loss also retires the editor preview and its captured media callback before a replacement', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), effects = [];
  const drafts = mountDrafts(f, ui, 'A', effects);
  drafts.page.onResolveMedia = async url => { effects.push(url); return 'resolved'; };
  await drafts.open(); const props = f.nodes.findLast(n => n.name === 'ComposerPage').args[0];
  assert.equal(await props.onResolveMedia('current'), 'resolved');
  Object.assign(f.context, { UploadService: class { prefetchShortUrls() {} }, KeyboardAvoidMode: {},
    window: { getLastWindow: () => new Promise(() => {}) } });
  const composer = slice(f, 'ComposerPage', ['aboutToAppear', 'submit'], { ...props, loadUploadSettings() {},
    getUIContext: () => ({ setKeyboardAvoidMode() {}, getHostContext() {} }), previewHtml: '<p>draft A</p>' });
  composer.aboutToAppear(); assert.equal(composer.text, 'body-A');
  f.bridge.setNativeAccountReads(undefined);
  assert.equal(drafts.page.drafts.length, 0); assert.equal(drafts.page.showPrivateComposer, false);
  assert.deepEqual([composer.text, composer.previewHtml, composer.recipientUsernames.length, composer.initialText,
    composer.title, composer.initialTitle], ['', '', 0, '', '', '']);
  await login(f, bob); await composer.submit(); await assert.rejects(props.onResolveMedia('prior'));
  assert.deepEqual(effects, ['current']);
});

test('retained route parameters do not disclose old PM recipient, draft owner, edit or reply target after removal', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), routes = f.context.AppRouteName;
  const recipient = { recipient: 'private_A' }, owner = { username: 'alice' };
  const draft = { topicId: 42, title: 'old', draftReply: 'body', draftEditOriginalText: 'raw', draftKey: 'key', draftSequence: 2,
    replyToPostNumber: 3, draftEditPostId: 123, targetPostNumber: 4 };
  ui.routes.push({ name: routes.PM_COMPOSE, param: recipient }, { name: routes.DRAFTS, param: owner },
    { name: routes.TOPIC_DETAIL, param: draft });
  await expire(f); assert.equal(ui.routes.length, 0);
  assert.equal(recipient.recipient, ''); assert.equal(owner.username, '');
  assert.equal(draft.topicId, 0); assert.equal(draft.title, '');
  for (const key of ['draftKey', 'draftReply', 'draftEditOriginalText', 'draftSequence', 'draftEditPostId', 'replyToPostNumber',
    'targetPostNumber']) assert.equal(draft[key], undefined);
});

for (const type of [6, 7]) for (const source of ['fields', 'url']) {
  test(`PM reminder ${type} from ${source} routes to the correct private floor and retires when covered`, async t => {
    const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), panel = center(f);
    const props = panel.find('NotificationPage').args[0];
    const note = { id: 65, type, title: 'Private fixture', read: true, actorUsername: 'alice',
      ...(source === 'fields' ? { topicId: 42, postNumber: 7 } : { url: 'https://linux.do/t/-/42/7' }) };
    const inbox = messagePageFixture('NotificationPage', { props, read: async () => messageOk([note]) });
    inbox.mount(); await settle(); inbox.render();
    const row = inbox.find('NotificationListItem').args[0]; row.onItemClick(row.item);
    const route = ui.routes.at(-1);
    assert.equal(route?.param.topicId, 42); assert.equal(route.param.privateMessage, true);
    assert.equal(route.param.targetPostNumber, 7); assert.equal(route.param.highlightTarget, true);
    ui.routes.push({ name: 'covered' }); await expire(f);
    assert.ok(!ui.routes.includes(route)); assert.equal(route.param.title, ''); assert.equal(route.param.topicId, 0);
    assert.equal(route.param.targetPostNumber, undefined);
    await login(f, bob); row.onItemClick(row.item);
    assert.deepEqual(ui.routes.map(r => r.name), ['covered']);
  });
}

test('covered reminder reader purges the old rows immediately and drops an in-flight response on expiry', async t => {
  const f = await nativeRootRuntime(t); await f.start(); const ui = lifecycle(f), panel = center(f);
  const props = panel.find('NotificationPage').args[0];
  const held = Promise.withResolvers(); let reads = 0;
  const note = { id: 28, type: 2, read: true, title: 'Alice private fixture', topicId: 61 };
  const inbox = messagePageFixture('NotificationPage', { props, read: async () => ++reads === 1 ? messageOk([note]) : held.promise });
  inbox.mount(); await settle(); inbox.render();
  const row = inbox.find('NotificationListItem').args[0]; const next = inbox.page.loadInitial();
  await expire(f); assert.equal(inbox.page.items.length, 0);
  held.resolve(messageOk([note])); await next; assert.equal(inbox.page.items.length, 0);
  await login(f, bob); row.onItemClick(row.item); assert.equal(ui.routes.length, 0);
  inbox.page.aboutToDisappear();
});
