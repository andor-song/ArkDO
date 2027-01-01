import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, origin, form, json, deferred } from './helpers/native-account-network.mjs';
import { readEts } from './helpers/arkui-vm.mjs';
import { loadChatLinks } from './helpers/native-root-account.mjs';

// Keep module-local constants (notably LOG_TAG) scoped. Only imports/exports and
// the platform @Observed annotation are lowered; service/business code is real.
function load(h, path, ...names) {
  const source = readEts(path)
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export /gm, '').replace(/^@Observed\s*$/gm, '');
  const exports = h.f.run(`(() => { ${source}\nreturn { ${names.join(', ')} }; })()`);
  Object.assign(h.f.context, exports);
  return exports;
}
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));

function service(h, path, name) {
  const exports = load(h, path, name);
  return new exports[name](h.bridge);
}
function auth(h) {
  load(h, 'services/web/CookieProbe', 'CookiePresence');
  load(h, 'services/auth/SessionVerdict', 'judgeSession', 'isTokenDeclaredDead');
  h.f.context.intl = { Collator: Intl.Collator }; // LocalizationKit boundary only.
  load(h, 'common/utils/NameCollator', 'NameCollator');
  return service(h, 'services/auth/AuthService', 'AuthService');
}
function topic(h) {
  load(h, 'models/Topic', 'Topic');
  load(h, 'services/site/FeedPrefs', 'FeedKey');
  load(h, 'services/topic/TopicListQuery', 'buildTopicListPath');
  load(h, 'services/topic/TopicNotificationLevels', 'buildNotificationLevelBody', 'notificationLevelPath');
  load(h, 'services/content/HtmlContentUtils', 'htmlToPlainText');
  load(h, 'services/content/CookedHtmlParser', 'CookedHtmlParser');
  return service(h, 'services/topic/TopicService', 'TopicService');
}
function profile(h) {
  load(h, 'services/content/HtmlText', 'HtmlText');
  return service(h, 'services/user/UserProfileService', 'UserProfileService');
}
function notifications(h) {
  load(h, 'services/session/NativeAccountContext', 'NativeAccountContext');
  load(h, 'services/notification/NotificationEventBus', 'NotificationEventBus');
  load(h, 'services/content/HtmlText', 'HtmlText');
  load(h, 'services/notification/NotificationFilter', 'buildNotificationsPath');
  load(h, 'services/notification/NotificationRouting', 'chatChannelIdFromUrl');
  Object.assign(h.f.context, { AMBER: '#f90', SUCCESS_GREEN: '#090' }); // theme boundary
  return service(h, 'services/notification/NotificationApi', 'NotificationApi');
}
function chat(h) {
  loadChatLinks(h.f);
  load(h, 'services/content/HtmlText', 'HtmlText');
  return service(h, 'services/chat/ChatService', 'ChatService');
}
function messages(h) {
  load(h, 'services/content/HtmlText', 'HtmlText');
  return service(h, 'services/message/MessageService', 'MessageService');
}
function nativeStep(h, start, method, path, body, ...mimeArg) {
  const mime = mimeArg.length ? mimeArg[0] : method === 'GET' ? undefined : form;
  const want = method === 'GET' ? [] : [['GET', `${origin}/session/csrf.json`]];
  want.push([method, origin + path]);
  assert.deepEqual(h.wire.slice(start).map(row => [row.method, row.url]), want);
  const request = h.wire.at(-1);
  assert.equal(request.body, body);
  assert.equal(request.headers['Content-Type'], mime);
  assert.equal(request.headers.Cookie, '_t=account-A; _forum_session=session-A');
  if (method !== 'GET') assert.equal(request.headers['X-CSRF-Token'], 'native-csrf');
  assert.deepEqual(h.web, [], 'a bound migrated service must not use the hidden document');
  return request;
}

// Independently checked against actual callers, never built with production URL helpers.
const readPaths = [
  '/session/current.json', '/latest.json', '/hot.json', '/top.json?period=weekly', '/unread.json',
  '/new.json', '/read.json?page=1', '/c/dev/9/l/latest.json', '/c/9/l/read.json',
  '/tag/sdk/8/l/hot.json', '/tag/%E9%B8%BF%E8%92%99/l/new.json',
  '/tags/c/dev/9/sdk/8/l/top.json', '/tags/c/9/sdk/8/l/unread.json',
  '/tags/c/dev/9/sdk/l/latest.json', '/tags/c/9/sdk/l/read.json',
  '/search.json?q=a%20topic%3A42', '/site.json', '/emojis.json', '/notifications.json?offset=30',
  '/topics/private-messages/alice.json?page=0', '/chat/api/me/channels',
  '/chat/api/channels/7/messages?page_size=50', '/u/search/users?term=a&limit=10',
  '/u/%E9%B8%BF%E8%92%99.json', '/u/%E9%B8%BF%E8%92%99/summary.json', '/u/%E9%B8%BF%E8%92%99/card.json',
  '/user_actions.json?username=alice&filter=4,5', '/u/alice/follow/followers.json',
  '/u/alice/follow/following.json', '/user-badges/alice.json?grouped=true',
  '/solution/by_user.json?username=alice&offset=0&limit=20',
  '/discourse-boosts/users/alice/boosts-given.json', '/discourse-reactions/posts/reactions.json?username=alice',
  '/topics/voted-by/alice.json?page=0', '/category-experts/endorsable-categories/alice.json',
  '/follow/posts/alice?created_before=2026-12-01T00%3A00%3A00.000Z'
];
const writePairs = [
  ['DELETE', '/session/alice'], ['PUT', '/notifications/mark-read'], ['POST', '/chat/7'],
  ['PUT', '/chat/api/channels/7/read?message_id=81'], ['PUT', '/u/alice.json'],
  ['PUT', '/u/alice/preferences/avatar/pick.json'], ['PUT', '/u/alice/notification_level.json'],
  ['PUT', '/follow/alice'], ['DELETE', '/follow/alice'], ['PUT', '/follow/alice.json'],
  ['DELETE', '/follow/alice.json'], ['PUT', '/category-experts/endorse/alice.json'],
  ['POST', '/category/9/notifications'], ['PUT', '/tag/sdk/notifications.json'],
  ['POST', '/topics/timings'], ['POST', '/clicks/track'], ['PUT', '/topics/bulk'],
  ['POST', '/t/42/notifications'], ['POST', '/post_actions'], ['DELETE', '/review/19']
];

test('remaining account reads admit only their caller verbs, including encoded single-segment names', () => {
  const h = fixture(), allowed = h.f.run('isNativeAccountRead');
  for (const path of readPaths) {
    assert.equal(allowed(path, 'GET'), true, path);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'get', ' GET']) {
      // Names are raw segments: current.json can also name a logout target.
      const shared = (method === 'PUT' && path === '/u/%E9%B8%BF%E8%92%99.json') ||
        (method === 'DELETE' && path === '/session/current.json');
      assert.equal(allowed(path, method), shared, `${method} ${path}`);
    }
  }
});

test('remaining writes admit exact path/verb pairs, not neighbouring verbs', () => {
  const h = fixture(), allowed = h.f.run('isNativeAccountRead');
  for (const [verb, path] of writePairs) {
    assert.equal(allowed(path, verb), true, `${verb} ${path}`);
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'post', 'PUT ']) {
      const shared = path === '/u/alice.json' && method === 'GET';
      const counterpart = writePairs.some(([v, p]) => v === method && p === path);
      assert.equal(allowed(path, method), shared || counterpart, `${method} ${path}`);
    }
  }
});

test('feed scope and numeric routes reject wrong IDs, extra segments and invented endpoints', () => {
  const h = fixture(), allowed = h.f.run('isNativeAccountRead');
  const denied = [
    '/created.json', '/categories.json', '/latest', '/latest.json/extra', '/latest.json.json',
    '/c/dev/l/latest.json', '/c/0/l/latest.json', '/c/-9/l/read.json', '/c/09/l/latest.json',
    '/c/dev/0/l/latest.json', '/c/dev/9/extra/l/latest.json', '/c/dev/9/l/created.json',
    '/tag/sdk/0/l/latest.json', '/tag/sdk/-8/l/latest.json', '/tag/sdk/08/l/latest.json',
    '/tag/sdk/8/extra/l/latest.json', '/tags/c/dev/0/sdk/8/l/top.json',
    '/tags/c/9/sdk/0/l/read.json', '/tags/c/9/sdk/8/extra/l/read.json',
    '/chat/api/me/channels.json', '/chat/api/channels/0/messages', '/chat/api/channels/07/messages',
    '/chat/api/channels/-7/messages', '/chat/api/channels/7/messages/extra',
    '/chat/api/channels/7/read.json', '/chat/0', '/chat/-7', '/chat/07', '/chat/7.json',
    '/t/0/notifications', '/t/042/notifications', '/t/42/visited', '/t/42/notifications.json',
    '/category/0/notifications', '/category/09/notifications', '/category/9/notifications.json',
    '/tag/sdk/notifications', '/tag/sdk/extra/notifications.json', '/review/0', '/review/019', '/review/19.json',
    '/notifications/mark-read.json', '/notifications/mark-all-read', '/post_actions.json',
    '/u/alice/preferences.json', '/u/alice/follow/blocked.json', '/u/alice/preferences/avatar/delete.json',
    '/follow/posts/alice/extra', '/follow/alice/extra', '/topics/watched/first', '/bookmarks.json',
    '/message-bus/client/poll', '/api/v1/dashboard/stats/daily', '/session/csrf.json'
  ];
  for (const path of denied) {
    const methods = ['/bookmarks.json', '/session/csrf.json'].includes(path) ? ['GET'] : ['GET', 'POST', 'PUT', 'DELETE'];
    for (const method of methods) assert.equal(allowed(path, method), false, `${method} ${path}`);
  }
});

test('raw validation precedes query stripping or decoding on newly admitted routes', () => {
  const h = fixture(), allowed = h.f.run('isNativeAccountRead');
  const malformed = [
    'https://linux.do/search.json?q=a', '//linux.do/notifications.json', 'search.json',
    '/latest.json#fragment', '/latest.json?bad=%', '/notifications.json?bad=%0A',
    '/site.json?bad=raw space', '/search.json?bad=\\value', '/search.json?bad=\u007f',
    '/chat//7', '/u/alice%2Fbob.json', '/u/alice%5Cbob/notification_level.json',
    '/u/%2e%2e/notification_level.json', '/follow/%252F', '/tag/sdk%3Fx/notifications.json',
    '/tag/sdk%23x/notifications.json', '/tag/sdk;x/notifications.json',
    '/tag/%ZZ/l/latest.json', '/%6catest.json', '/chat/%61pi/channels/7/messages',
    '/search.json?q=' + 'a'.repeat(16384)
  ];
  for (const path of malformed) for (const verb of ['GET', 'POST', 'PUT', 'DELETE']) {
    assert.equal(allowed(path, verb), false, `${verb} ${path.slice(0, 120)}`);
  }
  assert.equal(allowed('/search.json?q=https%3A%2F%2Fexample.test%2Fa%3Fx%3D1', 'GET'), true);
});

test('AuthService consumes the bound native session and logs out the encoded user with an empty form', async () => {
  const h = fixture(), api = auth(h);
  h.control.reply = () => json({ current_user: { id: 6, username: 'alice', name: 'Alice',
    all_unread_notifications_count: 7, unread_notifications: 2, unread_high_priority_notifications: 5,
    sidebar_tags: [{ id: 8, name: 'sdk' }], sidebar_category_ids: [9] } });
  const result = await api.probeSession({ notifyChallenge: false });
  nativeStep(h, 0, 'GET', '/session/current.json');
  assert.equal(result.data?.verdict, 'logged-in');
  assert.equal(result.data.user.username, 'alice');
  assert.equal(result.data.user.unreadNotifications, 7);
  assert.equal(result.data.user.unreadHighPriorityNotifications, 5);
  h.control.reply = () => json({ success: 'OK' });
  assert.equal((await api.logout('鸿蒙')).data, true);
  nativeStep(h, 1, 'DELETE', '/session/%E9%B8%BF%E8%92%99', '');
});

test('native session rejection headers survive AuthService rather than silently confirming a missing cookie', async () => {
  const h = fixture(), api = auth(h);
  h.control.reply = () => json({}, 404);
  assert.equal((await api.probeSession()).data?.verdict, 'anonymous-unconfirmed');
  nativeStep(h, 0, 'GET', '/session/current.json');
  h.control.reply = () => json({}, 404, { 'Discourse-Logged-Out': '1' });
  const rejected = await api.probeSession();
  nativeStep(h, 1, 'GET', '/session/current.json');
  assert.equal(rejected.data?.verdict, 'anonymous-confirmed');
  assert.equal(rejected.data.tokenDeclaredDead, true);
  assert.equal(rejected.loggedOutByServer, true);
});

for (const status of [200, 401, 403, 404]) {
  test(`a current native HTTP ${status} token rejection survives synchronous authority revocation without response data`, async () => {
    const h = fixture();
    const before = h.bridge.mediaScope();
    h.control.reply = () => json({ current_user: { id: 6, username: 'must-not-publish' } }, status,
      { 'Discourse-Logged-Out': '1' });
    const rejected = await h.bridge.getJson('/session/current.json');
    nativeStep(h, 0, 'GET', '/session/current.json');
    assert.equal(rejected.success, false);
    assert.equal(rejected.statusCode, status);
    assert.equal(rejected.loggedOutByServer, true);
    assert.equal(rejected.error?.failureKind, 'session_expired');
    assert.equal(rejected.data, undefined, 'only rejection evidence may survive, never old-account body data');
    assert.equal(h.client.captureAuthority().owns(), false);
    assert.notEqual(h.bridge.mediaScope(), before, 'media authority is revoked before the rejection is delivered');
  });
}

for (const placement of ['before', 'after']) {
  for (const transition of ['replacement', 'ABA', 'explicit-unbind', 'session', 'site', 'inactive']) {
    test(`a rejection cannot cross ${transition} reentry from a ${placement}-Bridge revocation subscriber`, async () => {
      const h = fixture({ bind: false, independentOwner: true });
      const replacement = h.makeClient({ mode: 'cookie', authToken: 'account-B', sessionCookie: 'session-B' });
      const change = () => {
        if (transition === 'replacement' || transition === 'ABA') h.bridge.setNativeAccountReads(replacement);
        if (transition === 'ABA') h.bridge.setNativeAccountReads(h.client);
        if (transition === 'explicit-unbind') h.bridge.setNativeAccountReads(undefined);
        if (transition === 'session') h.state.version++;
        if (transition === 'site') h.site.epoch++;
        if (transition === 'inactive') h.state.active = false;
      };
      if (placement === 'before') h.client.captureAuthority().subscribeRevoked(change);
      h.bridge.setNativeAccountReads(h.client);
      if (placement === 'after') h.client.captureAuthority().subscribeRevoked(change);
      h.control.reply = () => json({}, 404, { 'Discourse-Logged-Out': '1' });
      const result = await auth(h).probeSession();
      assert.equal(result.success, false);
      assert.equal(result.error?.failureKind, 'local_abort');
      assert.equal(result.statusCode, 0);
      assert.equal(result.loggedOutByServer, undefined, 'obsolete rejection cannot clear a replacement identity');
      assert.equal(result.data, undefined);
      assert.equal(h.wire.length, 1);
      assert.deepEqual(h.web, []);
      if (transition === 'replacement') {
        h.control.reply = () => json({ current_user: { id: 7, username: 'bob' } });
        assert.equal((await auth(h).probeSession()).data?.user?.username, 'bob');
        assert.equal(h.wire.at(-1).headers.Cookie, '_t=account-B; _forum_session=session-B');
      }
    });
  }
}

test('explicit unbinding before an old token rejection does not masquerade as authority-caused revocation', async () => {
  const h = fixture({ independentOwner: true }), held = deferred();
  h.control.reply = () => held.promise;
  const pending = auth(h).probeSession();
  await tick();
  h.bridge.setNativeAccountReads(undefined);
  held.resolve(json({}, 404, { 'Discourse-Logged-Out': '1' }));
  const result = await pending;
  assert.equal(result.error?.failureKind, 'local_abort');
  assert.equal(result.loggedOutByServer, undefined);
  assert.equal(result.data, undefined);
  assert.equal(h.wire.length, 1);
  assert.deepEqual(h.web, []);
});

test('a successful JSON body that deletes its own auth cookie never survives authority revocation', async () => {
  const h = fixture();
  h.control.reply = () => json({ current_user: { id: 6, username: 'alice' } }, 200,
    { 'Set-Cookie': '_t=; Path=/; Max-Age=0' });
  const result = await auth(h).probeSession();
  assert.equal(result.success, false);
  assert.equal(result.error?.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
  assert.equal(h.client.captureAuthority().owns(), false);
  assert.equal(h.wire.length, 1);
  assert.deepEqual(h.web, []);
});

test('a current HTTP 403 rejection retains the nonpermanent AuthService verdict', async () => {
  const h = fixture();
  h.control.reply = () => json({}, 403, { 'Discourse-Logged-Out': '1' });
  const result = await auth(h).probeSession();
  assert.equal(result.success, false, 'IP-based rate limits must not be upgraded to confirmed dead tokens');
  assert.equal(result.statusCode, 403);
  assert.equal(result.loggedOutByServer, true);
  assert.equal(result.error?.failureKind, 'session_expired');
  assert.equal(result.data, undefined);
  assert.deepEqual(h.web, []);
});

const category = { id: 9, slug: 'dev', name: 'Dev' }, tag = { id: 8, slug: 'sdk', name: '鸿蒙' };
const feedCases = [
  ['latest', '/latest.json'], ['hot', '/hot.json'], ['top', '/top.json'], ['unread', '/unread.json'],
  ['new', '/new.json'], ['read', '/read.json'], ['created', '/latest.json?order=created']
];
for (const [feed, path] of feedCases) {
  test(`TopicService ${feed} feed consumes a native topic list instead of Web data`, async () => {
    const h = fixture(), api = topic(h);
    h.control.reply = () => json({ topic_list: { topics: [{ id: 42, title: 'SDK', unseen: true,
      unread_posts: 3, tags: ['arkts'], posters: [{ user_id: 6, description: 'Original Poster' }] }],
      more_topics_url: '/latest?page=1' }, users: [{ id: 6, username: 'alice' }] });
    const result = await api.getFeedPage(feed, 0);
    nativeStep(h, 0, 'GET', path);
    assert.equal(result.success, true);
    assert.equal(result.data.hasMore, true);
    assert.equal(result.data.topics[0].id, 42);
    assert.equal(result.data.topics[0].unreadPosts, 3);
    assert.equal(result.data.topics[0].author.username, 'alice');
  });
}

const scopes = [
  [{ filter: 'top', category, topPeriod: 'weekly' }, '/c/dev/9/l/top.json?period=weekly&page=2'],
  [{ filter: 'read', category: { id: 9 } }, '/c/9/l/read.json?page=2'],
  [{ filter: 'hot', tag }, '/tag/sdk/8/l/hot.json?page=2'],
  [{ filter: 'new', tag: { name: '鸿蒙' } }, '/tag/%E9%B8%BF%E8%92%99/l/new.json?page=2'],
  [{ filter: 'created', category, tag }, '/tags/c/dev/9/sdk/8/l/latest.json?order=created&page=2'],
  [{ filter: 'unread', category: { id: 9 }, tag }, '/tags/c/9/sdk/8/l/unread.json?page=2'],
  [{ filter: 'latest', category, tag: { name: 'sdk' } }, '/tags/c/dev/9/sdk/l/latest.json?page=2'],
  [{ filter: 'read', category: { id: 9 }, tag: { name: 'sdk' } }, '/tags/c/9/sdk/l/read.json?page=2']
];
test('scoped feeds preserve category/tag forms, created ordering and paging on the native wire', async () => {
  const h = fixture(), api = topic(h);
  h.control.reply = () => json({ topic_list: { topics: [] } });
  for (const [query, path] of scopes) {
    const start = h.wire.length, result = await api.getQueryPage(query, 2);
    nativeStep(h, start, 'GET', path);
    assert.deepEqual(plain(result.data), { topics: [], page: 2, hasMore: false });
  }
  const start = h.wire.length;
  assert.deepEqual(plain((await api.getLatestTopicsByIds([42, 42, 43.7, 0, NaN], true)).data), []);
  nativeStep(h, start, 'GET', '/latest.json?topic_ids=42,43&order=created');
  await api.getReadTopicsPage(3);
  nativeStep(h, start + 1, 'GET', '/read.json?page=3');
});

test('search preserves literal query/pagination and maps native ranked and in-topic hits', async () => {
  const h = fixture(), api = topic(h);
  h.control.reply = () => json({ topics: [{ id: 42, title: 'SDK' }],
    posts: [{ id: 7, topic_id: 42, post_number: 3, username: 'alice', blurb: '<b>Native</b> &amp; JSON' }],
    grouped_search_result: { post_ids: [7], more_full_page_results: true } });
  const result = await api.search(' native & JSON ', 2);
  nativeStep(h, 0, 'GET', '/search.json?q=native%20%26%20JSON&page=2');
  assert.equal(result.data.topics[0].searchBlurb, 'Native & JSON');
  assert.equal(result.data.hasMore, true);
  const hits = await api.searchPostsInTopic(42, ' native ');
  nativeStep(h, 1, 'GET', '/search.json?q=native%20topic%3A42');
  assert.deepEqual(plain(hits.data), [{ postNumber: 3, username: 'alice', excerpt: 'Native & JSON' }]);
});

test('SiteService maps native category metadata and rejects an unrelated 200 JSON envelope', async () => {
  const h = fixture(), api = service(h, 'services/site/SiteService', 'SiteService');
  h.control.reply = () => json({ categories: [{ id: 9, name: 'Dev', color: '#112233',
    description_text: '<p>Native JSON</p>' }], top_tags: [{ name: 'sdk', id: 8, slug: 'sdk' }] });
  const result = await api.getSiteMetadata();
  nativeStep(h, 0, 'GET', '/site.json');
  assert.equal(result.data.categories[0].color, '112233');
  assert.equal(result.data.categories[0].descriptionText, 'Native JSON');
  assert.equal(result.data.topTags[0].name, 'sdk');
  h.control.reply = () => json({ success: true });
  assert.equal((await api.getSiteMetadata()).error?.code, 'unexpected_response');
  nativeStep(h, 1, 'GET', '/site.json');
});

test('EmojiCatalogService uses the native catalog, populates the real registry and caches it once', async () => {
  const h = fixture(), stored = [];
  h.f.context.AppConstants.STATIC_CDN_BASE = 'https://cdn.test';
  h.f.context.fileIo = { accessSync: () => false, mkdirSync() {},
    OpenMode: { READ_WRITE: 1, CREATE: 2, TRUNC: 4 },
    openSync: path => ({ fd: path }), writeSync: (path, text) => stored.push([path, text]), closeSync() {} };
  load(h, 'views/components/EmojiUrlRegistry', 'emojiCount', 'loadEmojiUrlsFromJson', 'resetEmojiUrls', 'getEmojiUrl');
  const { EmojiCatalogService } = load(h, 'services/content/EmojiCatalogService', 'EmojiCatalogService');
  const catalog = { custom: [{ name: 'ark', url: '//cdn.test/ark.png', created_by: 'alice' }],
    people: [{ name: 'smile', url: '/images/emoji/smile.png', tonable: true }] };
  h.control.reply = () => json(catalog);
  await EmojiCatalogService.ensureLoaded({ filesDir: '/sandbox' }, h.bridge);
  nativeStep(h, 0, 'GET', '/emojis.json');
  assert.equal(h.f.context.getEmojiUrl('smile'), 'https://cdn.test/images/emoji/smile.png');
  assert.equal(h.f.context.getEmojiUrl('ark'), 'https://cdn.test/ark.png');
  assert.deepEqual(stored, [['/sandbox/emoji_catalog/linux.do.json', JSON.stringify(catalog)]]);
  await EmojiCatalogService.ensureLoaded({ filesDir: '/sandbox' }, h.bridge);
  assert.equal(h.wire.length, 1);
});

test('NotificationApi retains recent/filter semantics, title parsing and targeted mark-read forms', async () => {
  const h = fixture(), api = notifications(h);
  h.control.reply = () => json({ notifications: [{ id: 8, notification_type: 2, read: false,
    acting_user_name: 'alice', fancy_title: 'SDK &amp; JSON', topic_id: 42, post_number: 3 },
    { id: 9, notification_type: 6, read: true, topic_id: 42, post_number: 4 }, { id: 'bad' }] });
  const result = await api.load(30, 0, true, ['replied', 'mentioned']);
  nativeStep(h, 0, 'GET', '/notifications.json?limit=30&offset=0&recent=true&bump_last_seen_reviewable=true&filter_by_types=replied,mentioned');
  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].title, 'SDK & JSON');
  assert.equal(result.data[0].actorUsername, 'alice');
  await api.load(30, 30, false);
  nativeStep(h, 1, 'GET', '/notifications.json?limit=30&offset=30');
  const start = h.wire.length;
  assert.deepEqual(plain(await api.markReadByTopic(42, 3)), { marked: true, notificationType: 2, notificationId: 8, highPriority: false });
  assert.equal(h.wire[start].url, `${origin}/notifications.json?limit=30&offset=0`);
  const request = nativeStep(h, start + 1, 'PUT', '/notifications/mark-read', 'id=8');
  assert.equal(request.headers.Referer, `${origin}/`);
  const after = h.wire.length;
  assert.deepEqual(plain(await api.markReadByTopic(42, 4)), { marked: false, notificationType: 0 });
  nativeStep(h, after, 'GET', '/notifications.json?limit=30&offset=0');
  const last = h.wire.length;
  assert.equal(await api.markAllRead(), true);
  nativeStep(h, last, 'PUT', '/notifications/mark-read', '');
});

test('MessageService keeps native PM pagination independent of the native direct-message inbox', async () => {
  const h = fixture(), api = messages(h);
  h.control.reply = () => json({ topic_list: { topics: [{ id: 42, fancy_title: 'PM &amp; JSON',
    participants: [{ user_id: 6 }], last_read_post_number: 2, highest_post_number: 4,
    excerpt: '<b>hello</b>' }], more_topics_url: '/topics/private-messages/alice?page=2' },
    users: [{ id: 6, username: 'alice' }] });
  const pm = await api.getPrivateInbox('鸿蒙', 2);
  nativeStep(h, 0, 'GET', '/topics/private-messages/%E9%B8%BF%E8%92%99.json?page=1');
  assert.equal(pm.data.threads[0].title, 'PM & JSON');
  assert.equal(pm.data.threads[0].participants[0].username, 'alice');
  assert.equal(pm.data.threads[0].unseen, true);
  assert.equal(pm.data.hasMore, true);
  h.control.reply = () => json({ public_channels: [{ id: 99 }], direct_message_channels: [{ id: 7,
    title: 'A &amp; B', chatable: { users: [{ id: 6, username: 'alice' }] },
    last_message: { id: 81, excerpt: '<b>new</b>' }, current_user_membership: { last_read_message_id: 80 } }] });
  const inbox = await api.getChatInbox();
  nativeStep(h, 1, 'GET', '/chat/api/me/channels');
  assert.equal(inbox.data.threads.length, 1);
  assert.equal(inbox.data.threads[0].title, 'A & B');
  assert.equal(inbox.data.threads[0].excerpt, 'new');
  assert.equal(inbox.data.threads[0].unseen, true);
  assert.equal(inbox.data.hasMore, false);
});

test('ChatService maps native history and preserves JSON send and bodyless read-update contracts', async () => {
  const h = fixture(), api = chat(h);
  h.control.reply = () => json({ messages: [{ id: 81, cooked: '<p>A &amp; B</p>' },
    { id: 79, message: 'earlier' }, { id: 0 }], meta: { can_load_more_past: true } });
  const result = await api.fetchMessages(7, 77);
  nativeStep(h, 0, 'GET', '/chat/api/channels/7/messages?page_size=50&target_message_id=77&direction=past');
  assert.deepEqual(Array.from(result.data.messages, row => [row.id, row.message]), [[79, 'earlier'], [81, 'A & B']]);
  assert.equal(result.data.hasMorePast, true);
  h.control.reply = () => json({ success: true, message_id: 82 });
  assert.deepEqual(plain((await api.sendMessage(7, 'hello & 鸿蒙', 123)).data), { messageId: 82, stagedId: 123 });
  const sent = nativeStep(h, 1, 'POST', '/chat/7', '{"message":"hello & 鸿蒙","staged_id":123}', 'application/json');
  assert.equal(sent.headers.Referer, `${origin}/chat/c/7`);
  const start = h.wire.length;
  assert.equal(await api.markRead(7, 82), true);
  nativeStep(h, start, 'PUT', '/chat/api/channels/7/read?message_id=82', undefined, undefined);
  const after = h.wire.length;
  assert.equal(await api.markRead(7, 0), false);
  assert.equal(h.wire.length, after);
});

for (const payload of [{ messages: 'not-an-array' }, { messages: [null, { id: 9 }] }, { success: false, messages: [] }]) {
  test(`invalid chat history is not reported as an empty channel: ${JSON.stringify(payload)}`, async () => {
    const h = fixture(), api = chat(h);
    h.control.reply = () => json(payload);
    assert.equal((await api.fetchMessages(7)).success, false);
  });
}

test('chat normalizes optional history fields without losing a usable row', async () => {
  const h = fixture(), api = chat(h);
  h.control.reply = () => json({ messages: [{ id: 81, message: 'visible', created_at: 17, deleted_at: {},
    in_reply_to_id: -1, thread_id: 2.5, user: { id: 6, username: 21, avatar_template: {} },
    reactions: [null, { emoji: 'like', count: 2, usernames: ['alice', 81] }, { emoji: 'heart', count: 1.5 }] }] });
  const result = await api.fetchMessages(7);
  assert.equal(result.success, true);
  const [row] = result.data.messages;
  assert.equal(row.deleted_at, undefined);
  assert.equal(row.created_at, undefined);
  assert.equal(row.in_reply_to_id, undefined);
  assert.equal(row.thread_id, undefined);
  assert.deepEqual(plain(row.user), { id: 6 });
  assert.deepEqual(plain(row.reactions), [{ emoji: 'like', count: 2, usernames: ['alice'] }, { emoji: 'heart' }]);
});

test('chat write acknowledgements require valid response shapes and preserve documented variants', async () => {
  const h = fixture(), api = chat(h);
  for (const payload of [{ message_id: 7.5 }, { message_id: 2 ** 53 }, { message_id: 7, success: 'false' },
    { message_id: 7, errors: ['send rejected'] }]) {
    h.control.reply = () => json(payload);
    assert.equal((await api.sendMessage(7, 'fixture', 3)).success, false, JSON.stringify(payload));
  }
  h.control.reply = () => json({ message_id: 7 });
  assert.equal((await api.sendMessage(7, 'fixture', 3)).data.messageId, 7);
  for (const payload of [null, [], { errors: ['read rejected'] }, { success: 'false' }]) {
    h.control.reply = () => json(payload);
    assert.equal(await api.markRead(7, 7), false, JSON.stringify(payload));
  }
  for (const payload of [{}, { success: true }, { success: 'OK' }]) {
    h.control.reply = () => json(payload);
    assert.equal(await api.markRead(7, 7), true);
  }
  const start = h.wire.length;
  assert.equal(await api.markRead(7, 7.5), false);
  assert.equal(await api.markRead(0, 7), false);
  assert.equal((await api.sendMessage(7.5, 'fixture')).success, false);
  assert.equal((await api.fetchMessages(0)).success, false);
  assert.equal(h.wire.length, start);
});

test('profile edits and uploaded-avatar selection use native forms and require explicit server confirmation', async () => {
  const h = fixture(), api = profile(h);
  const fields = { name: 'A & B', title: 'Dev', website: 'https://example.test/a', location: 'CN', bioRaw: 'hello\nJSON' };
  h.control.reply = () => json({ success: 'OK', user: { username: '鸿蒙' } });
  assert.equal((await api.updateProfile('鸿蒙', fields)).data, true);
  nativeStep(h, 0, 'PUT', '/u/%E9%B8%BF%E8%92%99.json', 'name=A%20%26%20B&title=Dev&website=https%3A%2F%2Fexample.test%2Fa&location=CN&bio_raw=hello%0AJSON');
  let start = h.wire.length;
  assert.equal((await api.pickUploadedAvatar('鸿蒙', 19)).data, true);
  nativeStep(h, start, 'PUT', '/u/%E9%B8%BF%E8%92%99/preferences/avatar/pick.json', 'type=uploaded&upload_id=19');
  h.control.reply = () => json({ success: 'OK', user: { username: 'another-account' } });
  start = h.wire.length;
  assert.equal((await api.updateProfile('鸿蒙', fields)).error?.code, 'unexpected_response');
  nativeStep(h, start, 'PUT', '/u/%E9%B8%BF%E8%92%99.json', 'name=A%20%26%20B&title=Dev&website=https%3A%2F%2Fexample.test%2Fa&location=CN&bio_raw=hello%0AJSON');
  h.control.reply = () => json({ success: 'OK', errors: ['not saved'] });
  assert.equal((await api.pickUploadedAvatar('鸿蒙', 19)).success, false);
  const after = h.wire.length;
  assert.equal((await api.pickUploadedAvatar('鸿蒙', 0)).success, false);
  assert.equal(h.wire.length, after);
  assert.deepEqual(h.web, []);
});

test('profile user search, activity and follow lists parse native responses with exact filters', async () => {
  const h = fixture(), api = profile(h);
  h.control.reply = () => json({ users: [{ username: 'alice', name: 'Alice' }, { name: 'invalid' }] });
  assert.deepEqual(plain((await api.searchUsers('ali &', 10)).data), [{ id: 0, username: 'alice', displayName: 'Alice' }]);
  nativeStep(h, 0, 'GET', '/u/search/users?term=ali%20%26&limit=10');
  h.control.reply = () => json({ user_actions: [{ action_type: 5, topic_id: 42, title: 'SDK',
    post_number: 3, excerpt: '<b>A &amp; B</b>' }, {}] });
  const activity = await api.getActivity('鸿蒙', '4,5', 30);
  nativeStep(h, 1, 'GET', '/user_actions.json?offset=30&username=%E9%B8%BF%E8%92%99&filter=4,5');
  assert.deepEqual(plain(activity.data), { items: [{ actionType: 5, topicId: 42, title: 'SDK',
    excerpt: 'A & B', tags: [], postNumber: 3 }], hasMore: false });
  h.control.reply = () => json([{ id: 6, username: 'alice', is_followed: true }, {}]);
  for (const [kind, path] of [['followers', '/u/alice/follow/followers.json'], ['following', '/u/alice/follow/following.json']]) {
    const start = h.wire.length, result = await api.getFollowList('alice', kind, 99);
    nativeStep(h, start, 'GET', path);
    assert.deepEqual(plain(result.data), { items: [{ user: { id: 6, username: 'alice' }, isFollowed: true }], hasMore: false });
  }
});

test('profile badges and solved/history plugin pages preserve their different native paging contracts', async () => {
  const h = fixture(), api = profile(h);
  h.control.reply = () => json({ badges: [{ id: 3, name: 'Helper', badge_type_id: 2 }],
    badge_types: [{ id: 2, name: 'Silver' }], user_badges: [{ badge_id: 3, count: 2 }] });
  const badges = await api.getUserBadges('alice');
  nativeStep(h, 0, 'GET', '/user-badges/alice.json?grouped=true');
  assert.equal(badges.data[0].badges[0].name, 'Helper');
  assert.equal(badges.data[0].badges[0].grantCount, 2);
  h.control.reply = () => json({ user_solved_posts: [{ post_id: 7, topic_id: 42, topic_title: 'SDK', post_number: 3 }] });
  const solved = await api.getSolvedPosts('alice', 20);
  nativeStep(h, 1, 'GET', '/solution/by_user.json?username=alice&offset=20&limit=20');
  assert.equal(solved.data.items[0].postNumber, 3);
  h.control.reply = () => json({ boosts: [{ id: 19, raw: '<b>thanks</b>', post: { topic_id: 42, topic_title: 'SDK' } }] });
  const boosts = await api.getBoostsGiven('alice', 20);
  nativeStep(h, 2, 'GET', '/discourse-boosts/users/alice/boosts-given.json?before_boost_id=20');
  assert.equal(boosts.data.items[0].cursor, 19);
  assert.equal(boosts.data.items[0].excerpt, 'thanks');
  h.control.reply = () => json([{ id: 18, post: { topic_id: 42, post_number: 3, excerpt: 'nice' } }]);
  const reactions = await api.getReactionsGiven('alice', 19);
  nativeStep(h, 3, 'GET', '/discourse-reactions/posts/reactions.json?username=alice&before_reaction_user_id=19');
  assert.equal(reactions.data.items[0].cursor, 18);
  h.control.reply = () => json({ topic_list: { topics: [{ id: 42, title: 'SDK' }], more_topics_url: '/more' } });
  const voted = await api.getVotedTopics('alice', 2);
  nativeStep(h, 4, 'GET', '/topics/voted-by/alice.json?page=2');
  assert.equal(voted.data.items[0].kind, 'votes');
  assert.equal(voted.data.hasMore, true);
});

test('user relations and both follow APIs retain native bodies, encoded names and local parameter rejection', async () => {
  const h = fixture(), api = service(h, 'services/user/UserRelationService', 'UserRelationService');
  assert.equal((await api.setUserRelation('鸿蒙', 'ignore', '')).error?.failureKind, 'local_abort');
  assert.equal(h.wire.length, 0);
  for (const [relation, expiry, body] of [['mute', '', 'notification_level=mute'],
    ['normal', '', 'notification_level=normal'], ['ignore', '2026-12-30T00:00:00.000Z',
      'notification_level=ignore&expiring_at=2026-12-30T00%3A00%3A00.000Z']]) {
    const start = h.wire.length;
    assert.equal((await api.setUserRelation('鸿蒙', relation, expiry)).data, true);
    nativeStep(h, start, 'PUT', '/u/%E9%B8%BF%E8%92%99/notification_level.json', body);
  }
  let start = h.wire.length;
  assert.equal((await api.followUser('alice')).data, true);
  nativeStep(h, start, 'PUT', '/follow/alice.json', undefined, undefined);
  start = h.wire.length;
  assert.equal((await api.unfollowUser('alice')).data, true);
  nativeStep(h, start, 'DELETE', '/follow/alice.json', '');
  const card = service(h, 'services/user/UserCardService', 'UserCardService');
  start = h.wire.length;
  assert.equal((await card.setFollow(' alice ', true)).data, true);
  nativeStep(h, start, 'PUT', '/follow/alice', undefined, undefined);
  start = h.wire.length;
  assert.equal((await card.setFollow('alice', false)).data, true);
  nativeStep(h, start, 'DELETE', '/follow/alice', '');
});

test('category-expert and mute operations use only actual native endpoints and forms', async () => {
  const h = fixture(), api = service(h, 'services/user/UserRelationService', 'UserRelationService');
  h.control.reply = () => json({ categories: [{ id: 9, name: 'Dev' }, {}], extras: { remaining_endorsements: 2 } });
  assert.deepEqual(plain((await api.getEndorsableCategories('alice')).data), {
    categories: [{ id: 9, name: 'Dev' }], remainingEndorsements: 2 });
  nativeStep(h, 0, 'GET', '/category-experts/endorsable-categories/alice.json');
  assert.equal((await api.endorseCategories('alice', [])).error?.failureKind, 'local_abort');
  assert.equal((await api.endorseCategories('alice', [4, 9])).data, true);
  nativeStep(h, 1, 'PUT', '/category-experts/endorse/alice.json', 'categoryIds[]=4&categoryIds[]=9');
  const mute = service(h, 'services/site/MuteService', 'MuteService');
  let start = h.wire.length;
  assert.equal((await mute.setCategoryMuted(9, true)).data, true);
  nativeStep(h, start, 'POST', '/category/9/notifications', 'notification_level=0');
  start = h.wire.length;
  assert.equal((await mute.setTagMuted(' 鸿蒙 ', false)).data, true);
  nativeStep(h, start, 'PUT', '/tag/%E9%B8%BF%E8%92%99/notifications.json', 'tag_notification%5Bnotification_level%5D=1');
});

test('FollowFeedService keeps post-level native data and its timestamp cursor', async () => {
  const h = fixture(), api = service(h, 'services/follow/FollowFeedService', 'FollowFeedService');
  h.control.reply = () => json({ posts: [{ id: 7, topic_id: 42, post_number: 3, created_at: '2026-12-01T00:00:00.000Z',
    user: { username: 'alice' }, topic: { title: 'SDK', slug: 'sdk' }, excerpt: 'native' }, { id: 8 }], has_more: true });
  const result = await api.load(' 鸿蒙 ', '2026-12-02T00:00:00.000Z');
  nativeStep(h, 0, 'GET', '/follow/posts/%E9%B8%BF%E8%92%99?created_before=2026-12-02T00%3A00%3A00.000Z');
  assert.deepEqual(plain(result.data), { items: [{ postId: 7, topicId: 42, postNumber: 3,
    title: 'SDK', slug: 'sdk', username: 'alice', excerpt: 'native', createdAt: '2026-12-01T00:00:00.000Z' }], hasMore: true });
});

test('TopicService remaining writes preserve timings, click tracking, read state, flags and review cancellation', async () => {
  const h = fixture(), api = topic(h);
  await api.reportTimings(42, new Map([[3, 12.6]]), 20.4);
  const timing = nativeStep(h, 0, 'POST', '/topics/timings', 'timings%5B3%5D=13&topic_time=20&topic_id=42');
  assert.equal(timing.headers.Referer, `${origin}/t/topic/42`);
  let start = h.wire.length;
  await api.trackLinkClick('https://example.test/a?b=1&c=2', 7, 42);
  nativeStep(h, start, 'POST', '/clicks/track', 'url=https%3A%2F%2Fexample.test%2Fa%3Fb%3D1%26c%3D2&post_id=7&topic_id=42');
  start = h.wire.length;
  assert.equal((await api.markTopicRead(42)).data, true);
  nativeStep(h, start, 'PUT', '/topics/bulk', 'topic_ids%5B%5D=42&operation%5Btype%5D=dismiss_posts');
  start = h.wire.length;
  assert.equal((await api.setNotificationLevel(42, 3)).data, true);
  nativeStep(h, start, 'POST', '/t/42/notifications', 'notification_level=3');
  start = h.wire.length;
  assert.equal((await api.flagPost(7, 42, ' reason & evidence ')).data, true);
  nativeStep(h, start, 'POST', '/post_actions', 'id=7&post_action_type_id=3&topic_id=42&message=reason%20%26%20evidence');
  start = h.wire.length;
  assert.equal((await api.deletePendingPost(19, 42)).data, true);
  nativeStep(h, start, 'DELETE', '/review/19', '');
});

for (const [label, reply, code, kind] of [
  ['challenge', () => json({}, 403, { 'cf-mitigated': 'challenge' }), 'challenge_required', undefined],
  ['session expiry', () => json({ error_type: 'not_logged_in', errors: ['sign in'] }, 403), 'unexpected_response', 'session_expired'],
  ['validation failure', () => json({ errors: ['message is invalid'] }, 422), 'unexpected_response', undefined],
  ['uncertain timeout', () => { throw Object.assign(new Error('possibly sent'), { code: 1007900028 }); }, 'network_failure', 'timeout'],
  ['redirect', () => json({}, 307, { location: 'https://other.test/' }), 'unexpected_response', undefined]
]) {
  test(`ChatService forwards native ${label} once without Web fallback or write replay`, async () => {
    const h = fixture(), api = chat(h);
    h.control.reply = reply;
    const result = await api.sendMessage(7, 'send once', 123);
    nativeStep(h, 0, 'POST', '/chat/7', '{"message":"send once","staged_id":123}', 'application/json');
    assert.equal(result.success, false);
    assert.equal(result.error?.code, code);
    assert.equal(result.error?.failureKind, kind);
    if (label === 'challenge') {
      assert.equal(result.error.requiresChallenge, true);
      assert.equal(h.challenges.length, 1);
    }
    if (label === 'session expiry') assert.equal(result.notLoggedIn, true);
    if (label === 'validation failure') assert.equal(result.statusCode, 422);
  });
}

test('timings CF preflight failure stays quiet and prevents the native mutation without bypassing the challenge', async () => {
  const h = fixture(), api = topic(h);
  h.control.csrf = () => json({}, 403, { 'cf-mitigated': 'challenge' });
  const result = await api.reportTimings(42, new Map([[3, 20]]), 20);
  assert.equal(result.error?.requiresChallenge, true);
  assert.deepEqual(h.wire.map(row => [row.method, row.url]), [['GET', `${origin}/session/csrf.json`]]);
  assert.deepEqual(h.challenges, []);
  assert.deepEqual(h.web, []);
});

test('ChatService rejects an unconfirmed successful send response without retrying the write', async () => {
  const h = fixture(), api = chat(h);
  h.control.reply = () => json({ success: true });
  const result = await api.sendMessage(7, 'send once', 123);
  nativeStep(h, 0, 'POST', '/chat/7', '{"message":"send once","staged_id":123}', 'application/json');
  assert.equal(result.error?.code, 'unexpected_response');
});

for (const boundary of ['session', 'site', 'replace', 'guest']) {
  test(`new account service results cannot cross a ${boundary} ownership transition`, async () => {
    const h = fixture({ independentOwner: true }), api = chat(h), held = deferred();
    h.control.reply = () => held.promise;
    const pending = api.sendMessage(7, 'send once', 123);
    await tick();
    nativeStep(h, 0, 'POST', '/chat/7', '{"message":"send once","staged_id":123}', 'application/json');
    if (boundary === 'session') h.state.version++;
    if (boundary === 'site') h.site.epoch++;
    if (boundary === 'replace') h.bridge.setNativeAccountReads(h.makeClient());
    if (boundary === 'guest') h.setGuest();
    held.resolve(json({ success: true, message_id: 82 }));
    assert.equal((await pending).error?.failureKind, 'local_abort');
    assert.equal(h.wire.length, 2);
    assert.deepEqual(h.web, []);
    assert.deepEqual(h.guest, []);
  });
}

test('late native notification reads are discarded after account replacement, not shown as current-account data', async () => {
  const h = fixture({ independentOwner: true }), api = notifications(h), held = deferred();
  h.control.reply = () => held.promise;
  const pending = api.load(30, 0, false);
  await tick();
  nativeStep(h, 0, 'GET', '/notifications.json?limit=30&offset=0');
  h.bridge.setNativeAccountReads(h.makeClient());
  held.resolve(json({ notifications: [{ id: 8, notification_type: 2 }] }));
  const result = await pending;
  assert.equal(result.error?.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
  assert.equal(h.wire.length, 1);
  assert.deepEqual(h.web, []);
});

for (const [label, fields, total, high] of [
  ['new payload', { all_unread_notifications_count: 5, unread_notifications: 3, unread_high_priority_notifications: 2 }, 5, 2],
  ['legacy split', { unread_notifications: 3, unread_high_priority_notifications: 2 }, 5, 2],
  ['legacy PM only', { unread_high_priority_notifications: 2 }, 2, 2],
  ['impossible priority', { all_unread_notifications_count: 1, unread_high_priority_notifications: 3 }, 1, 1],
  ['negative', { all_unread_notifications_count: -3, unread_high_priority_notifications: -1 }, 0, 0],
  ['fractional', { unread_notifications: 1.5 }, 0, 0],
  ['unsafe', { all_unread_notifications_count: 2 ** 55, unread_notifications: 3 }, 3, 0],
  ['unsafe sum', { unread_notifications: Number.MAX_SAFE_INTEGER, unread_high_priority_notifications: 2 }, 2, 2]
]) test(`session counts use a total with a priority subset: ${label}`, async () => {
  const h = fixture(), api = auth(h);
  h.control.reply = () => json({ current_user: { id: 17, username: 'fixture', ...fields } });
  const result = await api.getCurrentUser();
  assert.equal(result.success, true);
  assert.deepEqual([result.data.unreadNotifications, result.data.unreadHighPriorityNotifications], [total, high]);
});

for (const id of [0, -1, 1.5, 2 ** 54, NaN]) test(`invalid notification id ${id} cannot become a write`, async () => {
  const h = fixture(), api = notifications(h);
  h.control.reply = () => json({ success: true });
  assert.equal(await api.markRead(id), false);
  assert.deepEqual(h.wire, []);
});

for (const [label, meta] of [['invalid id', { id: -1 }], ['unknown read state', { read: undefined }],
  ['invalid type', { notification_type: 2.5 }], ['string flag', { read: 'true' }]]) {
  test(`a malformed ${label} row is never implicitly marked from a push`, async () => {
    const h = fixture(), api = notifications(h);
    h.control.reply = () => json({ notifications: [{ id: 12, notification_type: 6, read: false,
      topic_id: 42, post_number: 3, ...meta }] });
    assert.equal((await api.markReadByTopic(42, 3)).marked, false);
    assert.deepEqual(h.wire.map(r => r.method), ['GET']);
  });
}

for (const payload of [{}, { notifications: {} }, { notifications: null }, { errors: ['try later'] }]) {
  test(`malformed notification list is not an empty inbox: ${JSON.stringify(payload)}`, async () => {
    const h = fixture(), api = notifications(h); h.control.reply = () => json(payload);
    assert.equal((await api.load(30, 0, true)).success, false);
    h.control.reply = () => json({ notifications: [] });
    assert.deepEqual(plain((await api.load(30, 0, true)).data), []);
  });
}

for (const payload of [{ success: false }, { errors: ['denied'] }, { error: 'denied' }, { success: 'false' }]) {
  test(`a 200 with an explicit mark-read failure is not a confirmation: ${JSON.stringify(payload)}`, async () => {
    const h = fixture(), api = notifications(h); h.control.reply = () => json(payload);
    assert.equal(await api.markRead(8), false);
    assert.equal(await api.markAllRead(), false);
    assert.deepEqual(h.wire.filter(r => r.method === 'PUT').map(r => r.body), ['id=8', '']);
  });
}

for (const [status, payload] of [[200, { success: 'OK' }], [200, { success: true }], [204, {}], [205, {}]]) {
  test(`accepted mark-read ${status} ${JSON.stringify(payload)} sends one request per explicit action`, async () => {
    const h = fixture(), api = notifications(h); h.control.reply = () => json(payload, status);
    assert.equal(await api.markRead(8), true);
    assert.equal(await api.markAllRead(), true);
    assert.deepEqual(h.wire.filter(r => r.method === 'PUT').map(r => r.body), ['id=8', '']);
  });
}

test('an old reminders panel cannot mark anything under a replacement audience', async () => {
  const h = fixture(), api = notifications(h);
  h.control.reply = () => json({ success: true });
  h.bridge.setNativeAccountReads(h.makeClient());
  assert.equal(await api.markRead(19), false);
  assert.equal(await api.markAllRead(), false);
  assert.equal((await api.load(30, 0, true)).success, false);
  assert.equal(h.wire.length, 0);
});

test('reminder pagination counts wire positions even when one malformed row is skipped', async () => {
  const h = fixture(), api = notifications(h);
  h.control.reply = () => json({ notifications: Array.from({ length: 30 }, (_, i) => ({
    id: i + 1, notification_type: 6, read: i === 20 ? 'false' : false })) });
  const page = await api.load(30, 0, true);
  assert.equal(page.data.length, 29); assert.equal(page.sourceCount, 30);
  assert.equal(page.data[0].highPriority, true);
});

test('a nonempty but entirely unreadable response must not masquerade as an empty inbox', async () => {
  const h = fixture(), api = notifications(h);
  h.control.reply = () => json({ notifications: [{ id: -9, read: false }] });
  assert.equal((await api.load(30, 0, true)).success, false);
});

test('invalid optional metadata cannot discard the other reminders or turn an invalid chat id into a route', async () => {
  const h = fixture(), api = notifications(h);
  h.control.reply = () => json({ notifications: [
    { id: 21, notification_type: 2, read: true, topic_id: 11, post_number: -3, url: 42, data: { chat_channel_id: 1.25 } },
    { id: 22, notification_type: 2, read: false, topic_id: 13, url: '/chat/c/room/90/41' },
    { id: 23, notification_type: 6, read: false, topic_id: 1.5, post_number: 7.1 }
  ] });
  const page = await api.load(30, 0, true);
  assert.equal(page.success, true);
  assert.deepEqual(Array.from(page.data, r => [r.id, r.topicId, r.postNumber, r.chatChannelId]),
    [[21, 11, undefined, undefined], [22, 13, undefined, 90], [23, undefined, undefined, undefined]]);
});
