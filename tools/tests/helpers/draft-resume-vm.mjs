import assert from 'node:assert/strict';
import { lower, method, readEts, uiFixture } from './arkui-vm.mjs';
import { draftPreferences } from './draft-disk.mjs';

// Real services, routing callback, list row and detail/draft methods; only the
// HTTP, platform and unrelated reading/metadata boundaries are replaced.
export function draftResumeFixture({ replyToPostNumber, action = 'reply',
  saveBody = '{"success":"OK","draft_sequence":0}' } = {}) {
  const calls = [], routes = [], toasts = [], storage = new Map(), timers = new Map();
  let timerId = 0;
  const data = { action, reply: 'addressed reply', reply_to_post_number: replyToPostNumber,
    ...(action === 'edit' ? { postId: 456, original_text: 'original text' } : {}) };
  const row = { draft_key: 'topic_123', sequence: 0, topic_id: 123, title: 'example',
    data: JSON.stringify(data) };
  const ok = payload => ({ success: true, statusCode: 200, challengeState: 'none', data: JSON.stringify(payload) });
  const bridge = {
    async getJson(path) {
      calls.push({ verb: 'GET', path });
      if (path === '/drafts.json?offset=0&limit=30') return ok({ drafts: [row] });
      if (path === '/t/123.json') return ok({ id: 123, title: 'example', category_id: 9,
        post_stream: { posts: [], stream: [] } });
      if (path === '/drafts/topic_123.json') return ok({ draft: row.data, draft_sequence: 0 });
      if (path === '/posts/456.json') return ok({ raw: 'original post text' });
      throw new Error(`Unexpected GET ${path}`);
    },
    async postForm(path, body) {
      if (path === '/discourse-boosts/posts/456/boosts') {
        calls.push({ verb: 'POST', path, form: new URLSearchParams(body) });
        return ok({ id: 99, cooked: '', user: { id: 7, username: 'tester' } });
      }
      assert.equal(path, '/drafts.json');
      calls.push({ verb: 'POST', path, form: new URLSearchParams(body) });
      return { success: true, statusCode: 200, challengeState: 'none', data: saveBody };
    },
    async postJson(path, body) {
      assert.equal(path, '/posts');
      calls.push({ verb: 'POST', path, data: JSON.parse(body) });
      return ok({ action: 'enqueued' });
    },
    async putForm(path, body) {
      assert.equal(path, '/posts/456');
      calls.push({ verb: 'PUT', path, form: new URLSearchParams(body) });
      return ok({ post: { id: 456, post_number: 11, topic_id: 123, cooked: '' } });
    },
    async deleteForm(path, body) {
      assert.equal(path, '/drafts/topic_123.json');
      calls.push({ verb: 'DELETE', path, form: new URLSearchParams(body) });
      return ok({ success: 'OK' });
    }
  };
  const f = uiFixture({
    preferences: draftPreferences(new Map()),
    buildLinkClicks: () => [], TopicPost: class {}, CookedHtmlParser: { toPlainText: () => '' },
    LOG_TAG: 'draft', PAGE_PADDING: 16, REPLY_DRAFT_SAVE_DEBOUNCE_MS: 2000, COMPOSER_ANIM_MS: 220,
    COMPOSER_OVERLAY_VISIBLE_KEY: 'composer', POSTS_PAGE_SIZE: 20,
    LOTTERY_REPLY_PLACEHOLDER: '参与抽奖', LoginGate: { ensureLoggedIn: () => true },
    AppConstants: { BASE_URL: 'https://linux.do' }, CurrentSite: { epoch: 0 },
    SessionEventBus: { getCurrentVersion: () => 0 },
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) },
    Curve: { Friction: 1 }, RelativeTime: { fromNow: () => '' }, HitTestMode: { Block: 1 },
    Log: { i() {}, w() {}, e() {} }, friendlyFailure: () => '保存失败，请重试', rawFailure: () => 'invalid response',
    DraftEventBus: { notifyDeleted() {} }, immersiveTitleBarBottomOffset: () => 80,
    NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); }
  });
  for (const path of ['models/Draft', 'services/network/NetworkTypes', 'services/network/NetworkResults',
    'services/draft/DraftService', 'services/draft/DraftPublishRaceGuard', 'services/draft/TopicDraftRecovery', 'services/draft/DraftRecoveryStore',
    'navigation/AppRoutes', 'services/topic/TopicService', 'services/topic/PostStreamPager', 'services/topic/PostDataSource']) f.load(path);
  for (const name of ['DraftsPage', 'TopicAudiencePage']) f.context[name] = f.component(name);
  f.run('DraftRecoveryStore.init({})');
  const rootSource = readEts('views/pages/RootTabPage');
  const Root = f.run(`class Root { ${lower(method(rootSource, 'NavDestinationBuilder'))} }; Root`);
  const root = Object.assign(new Root(), { bridge, currentUser: { id: 7, username: 'tester' },
    isArkWebReady: true, navPathStack: { pushPath: route => routes.push(route) } });
  root.NavDestinationBuilder(f.run('AppRouteName.DRAFTS'), { username: 'tester' });
  const listProps = f.nodes.findLast(node => node.name === 'DraftsPage').args[0];
  f.load('common/theme/ThemeAccent');
  const listSource = readEts('views/pages/DraftsPage');
  const List = f.run(`class ListPage { ${['loadInitial', 'openDraft', 'DraftRow', 'actionLabel']
    .map(name => lower(method(listSource, name))).join('\n')} }; ListPage`);
  const Service = f.run('DraftService');
  const list = Object.assign(new List(), listProps, { owner: { owns: () => true }, accent: f.run('DEFAULT_ACCENT'), service: new Service(bridge), drafts: [],
    loading: false, isInitialLoading: false, isRefreshing: false, deletingDraftKey: '' });
  const source = readEts('views/pages/TopicDetailPage');
  f.run((source.match(/^let topicComposerOverlay\w*: number = 0;/gm) || []).join('\n'));
  const names = ['loadTopicDetail', 'invalidateEarlierPrefetch', 'maybeOpenDraftComposer',
    'resetComposerModes', 'openFullComposer', 'claimComposerOverlay', 'releaseComposerOverlay',
    'openComposerForTopic', 'openComposerForPost', 'quotePost', 'openComposerForBoost',
    'openComposerForEdit', 'resolveAuthorName', 'submitEdit', 'submitBoost', 'applyEditedPost',
    'beginDraftComposer', 'currentDraftRecoveryKey', 'bindDraftOwner', 'draftState', 'isDraftOwnerCurrent',
    'draftRecoveryKey', 'captureDraftSnapshot', 'queueDraftSnapshot', 'persistDraftSnapshot',
    'localReplyRecoveryOwner', 'persistLocalReplyRecovery', 'storeLocalReplySnapshot', 'localRecoveryInput', 'localRecoveryMetadata', 'clearLocalReplySnapshot',
    'saveReplyDraftNow', 'saveEditDraftNow', 'flushComposerDraft', 'clearDraftTimers', 'closeComposer',
    'restoreRecoverableDraft', 'purgeLateDraft', 'submitReply', 'settleReplyDraftInFlight',
    'deleteReplyDraft', 'deleteResumedDraftIfAny', 'finishPublishedDraft', 'scheduleEditDraftSave', 'scheduleReplyDraftSave'];
  const Page = f.run(`class DetailPage { ${names.map(name => method(source, name)).join('\n')} }; DetailPage`);
  function newPage(props) {
    return Object.assign(new Page(), {
      bridge, currentUser: root.currentUser, param: { topicId: 123, title: 'example' },
      isArkWebReady: true, draftPageActive: true, topicRequestEpoch: 0, earlierEpoch: 0,
      isLoading: false, isLoadingMore: false, isLoadingEarlier: false, isRewindowing: false,
      pendingEarlier: [], pendingPosts: [], realtimePostsEnabled: false,
      replyDraftSequence: 0, replyDraftTimer: -1, editDraftTimer: -1, replyDraftSaving: false,
      draftCloseInFlight: false, draftComposerOpened: false, draftInputRevision: 0,
      ownsComposerOverlay: false, showComposer: false, showFullComposer: false,
      editingPostId: 0, editingOriginalRaw: '', editLoadingPostId: 0,
      pendingBoostByPostId: new Map(),
      pendingEditText: '', pendingReplyText: '', pendingReplyTargetPostNumber: 0,
      replyTargetPostNumber: 0, boostTargetPostId: 0, lastVisitedSnapshot: 0, lastVisitedAnchorPostId: 0,
      dataSource: f.run('new PostDataSource()'),
      getUIContext: () => ({ animateTo: (_options, fn) => fn() }),
      showComposerToast: text => toasts.push(text), showToastAfterComposerClose: text => toasts.push(text),
      loadSiteMetadataIfNeeded() {}, getSlugLabel: () => '', updateLastVisitedAnchor() {},
      startReadingTrackerIfNeeded() {}, subscribeTopicChannel() {}, showsLotteryNotice: () => false
    }, props);
  }
  async function openFromRow() {
    await list.loadInitial();
    assert.equal(list.loadFailed, false);
    assert.equal(list.drafts.length, 1);
    list.DraftRow(list.drafts[0]);
    const rowNode = f.nodes.findLast(node => node.name === 'Column' && node.props.onClick);
    assert.ok(rowNode, 'production draft row has a click callback');
    rowNode.props.onClick();
    assert.equal(routes.length, 1, 'the row must push exactly one detail route');
    root.NavDestinationBuilder(routes[0].name, routes[0].param);
    const props = f.nodes.findLast(node => node.name === 'TopicAudiencePage').args[0];
    assert.equal(props.param, routes[0].param, 'Root passes the actual constructed route');
    const page = newPage(props);
    await page.loadTopicDetail();
    assert.equal(page.detail?.id, 123, 'production detail service/load completed');
    return page;
  }
  return { ...f, list, routes, calls, toasts, newPage, openFromRow };
}
