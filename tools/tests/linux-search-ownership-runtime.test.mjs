import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';

const ok = (ids, hasMore = true) => ({ success: true, data: { topics: ids.map(id => ({ id })), hasMore } });
const failure = { success: false, statusCode: 503, challengeState: 'none',
  error: { code: 'network_failure', message: 'offline', requiresChallenge: false } };
const deferred = () => Promise.withResolvers();
function fixture() {
  const calls = [], waiting = [], timers = new Map();
  let timerId = 0, logins = 0, dismissals = 0;
  const f = uiFixture({
    SEARCH_TYPE_TOPICS: 'topics', SEARCH_TYPE_USERS: 'users', MIN_TERM_LEN: 1,
    MAX_SEARCH_PAGE: 10, USER_SEARCH_LIMIT: 20, DEBOUNCE_MS: 350, LOG_TAG: 'search',
    Log: { i() {} }, LoginGate: { requestLogin() { logins++; } },
    KeyboardAvoidMode: { OFFSET: 'offset' }, inputMethod: { getController: () => ({ stopInputSession() { dismissals++; } }) },
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
    TopicService: class {
      search(query, page) { const d = deferred(); calls.push({ query, page }); waiting.push(d); return d.promise; }
    },
    UserProfileService: class {
      searchUsers(query) { const d = deferred(); calls.push({ query, user: true }); waiting.push(d); return d.promise; }
    }
  });
  f.load('services/network/NetworkTypes');
  f.load('services/network/NetworkResults');
  f.load('services/network/UserFacingError');
  f.load('services/search/SearchFilters');
  Object.assign(f.context, {
    List: f.component('List'), ListItem: f.component('ListItem'), TopicListItem: f.component('TopicListItem'),
    UserAvatar: f.component('UserAvatar'), CategoryIndex: { find() {}, findParent() {} },
    HitTestMode: {}, TextAlign: {}
  });
  const source = readEts('views/components/SearchOverlay');
  const methods = ['handleQueryChanged', 'applyFilters', 'canSearch', 'runSearch', 'runTopicSearch', 'runUserSearch',
    'collect', 'loadMore', 'resetResults', 'clearDebounce', 'trimmedQuery', 'parseHighlights', 'aboutToDisappear', 'hideKeyboard'];
  methods.push('LoginGuide', 'SearchFailure', 'ResultsView', 'resultCount', 'emptyResultText', 'UserResultRow');
  const Page = f.run(`class Page {
    query = ''; searchType = SEARCH_TYPE_TOPICS; filters = new SearchFilters(); bridge = {}; isArkWebReady = true;
    results = []; userResults = []; seenTopicIds = new Set(); highlights = []; currentPage = 1; hasMore = false;
    hasSearched = false; isSearching = false; isLoadingMore = false; notLoggedIn = false; requiresChallenge = false;
    errorMessage = ''; searchSeq = 0; debounceTimer = -1; resultGeneration = 0;
    accent = {}; categories = []; searchBarBottomOffset() { return 0; }
    getUIContext() { return { setKeyboardAvoidMode() {} }; }
    focusInput() {}
    ${methods.map(name => lower(method(source, name))).join('\n')}
  }; Page`);
  const page = new Page();
  return {
    page, calls, waiting, timers, get logins() { return logins; }, get dismissals() { return dismissals; },
    render() { f.nodes.length = 0; page.ResultsView(page.resultGeneration); },
    find(name, label) { return f.nodes.find(n => n.name === name && (!label || n.args[0] === label)); }
  };
}

test('a failed replacement query cannot retain old rows or request its second page', async () => {
  const f = fixture(); f.page.query = 'alpha';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([1])); await first;
  f.page.query = 'beta'; const next = f.page.runSearch(true);
  f.waiting[1].resolve(failure); await next;
  assert.equal(f.page.results.length, 0);
  assert.equal(f.page.hasMore, false);
  assert.equal(f.page.errorMessage, '论坛那边暂时出了问题，请稍后重试');
  f.page.loadMore(); assert.equal(f.calls.length, 2);
});

test('typing invalidates an in-flight query before the debounce sends the next one', async () => {
  const f = fixture(); f.page.query = 'alpha'; const first = f.page.runSearch(true);
  f.page.handleQueryChanged('beta');
  f.waiting[0].resolve(ok([1])); await first;
  assert.equal(f.page.results.length, 0);
  assert.equal(f.page.hasMore, false);
  assert.equal(f.timers.size, 1);
  const [id, callback] = Array.from(f.timers)[0]; f.timers.delete(id); callback();
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1].query, 'beta'); assert.equal(f.calls[1].page, 1);
  f.waiting[1].resolve(ok([2])); await new Promise(setImmediate);
  assert.deepEqual(Array.from(f.page.results, item => item.id), [2]);
});

test('host-not-ready replacement search clears the previous dataset and challenge state', async () => {
  const f = fixture(); f.page.query = 'alpha'; const first = f.page.runSearch(true);
  f.waiting[0].resolve(ok([1])); await first;
  f.page.requiresChallenge = true; f.page.query = 'beta'; f.page.isArkWebReady = false;
  await f.page.runSearch(true);
  assert.equal(f.page.results.length, 0); assert.equal(f.page.requiresChallenge, false);
  assert.equal(f.page.hasMore, false); assert.match(f.page.errorMessage, /请求环境/);
});

test('leaving search prevents a late response from repopulating its rows', async () => {
  const f = fixture(); f.page.query = 'alpha'; const first = f.page.runSearch(true);
  f.page.aboutToDisappear(); f.waiting[0].resolve(ok([1])); await first;
  assert.equal(f.page.results.length, 0);
});

test('replacement user search does not show users from a different term while loading', async () => {
  const f = fixture(); f.page.searchType = 'users'; f.page.query = 'alice';
  const first = f.page.runSearch(true); f.waiting[0].resolve({ success: true, data: [{ username: 'alice' }] }); await first;
  f.page.query = 'bob'; const second = f.page.runSearch(true);
  assert.equal(f.page.userResults.length, 0);
  f.waiting[1].resolve({ success: true, data: [{ username: 'bob' }] }); await second;
  assert.equal(f.page.userResults[0].username, 'bob');
});

test('a late user-search response cannot overwrite a completed newer user query', async () => {
  const f = fixture(); f.page.searchType = 'users'; f.page.query = 'alice';
  const first = f.page.runSearch(true);
  f.page.query = 'bob'; const second = f.page.runSearch(true);
  f.waiting[1].resolve({ success: true, data: [{ username: 'bob' }] }); await second;
  f.waiting[0].resolve({ success: true, data: [{ username: 'alice' }] }); await first;
  assert.deepEqual(Array.from(f.page.userResults, user => user.username), ['bob']);
  assert.equal(f.page.isSearching, false); assert.equal(f.page.errorMessage, '');
});

test('same-query paging retains rows on failure, retries the same page and deduplicates', async () => {
  const f = fixture(); f.page.query = 'alpha'; const first = f.page.runSearch(true);
  f.waiting[0].resolve(ok([1, 2])); await first;
  const failed = f.page.runSearch(false); f.waiting[1].resolve(failure); await failed;
  assert.equal(f.page.results.length, 2); assert.equal(f.page.currentPage, 1);
  const retry = f.page.runSearch(false); assert.equal(f.calls[2].page, 2);
  f.waiting[2].resolve(ok([2, 3], false)); await retry;
  assert.deepEqual(Array.from(f.page.results, item => item.id), [1, 2, 3]);
  assert.equal(f.page.hasMore, false);
});

test('failed search page shows an explicit retry, keeps the cursor, and does not loop on reach-end', async () => {
  const f = fixture(); f.page.query = 'ark'; f.page.filters.order = 'views';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([7, 8])); await first;
  f.render();
  const reachEnd = f.find('List').props.onReachEnd;
  reachEnd(); f.waiting[1].resolve(failure); await new Promise(setImmediate); f.render();
  assert.ok(f.find('Text', '论坛那边暂时出了问题，请稍后重试'));
  const retry = f.find('Button', '重试加载').props.onClick;
  reachEnd(); assert.equal(f.calls.length, 2);
  retry(); retry(); reachEnd(); assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls[2], { query: 'ark order:views', page: 2 });
  assert.equal(f.page.errorMessage, '');
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [7, 8]);
  f.waiting[2].resolve(ok([8, 9], false)); await new Promise(setImmediate); f.render();
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [7, 8, 9]);
  assert.equal(f.find('Button', '重试加载'), undefined);
  assert.ok(f.find('Text', '没有更多了'));
  retry(); assert.equal(f.calls.length, 3);
});

for (const type of ['users', 'topics']) {
  test(type + ' first-page failure can be retried once without changing the term', async () => {
    const f = fixture(); f.page.query = 'ark'; f.page.searchType = type;
    const first = f.page.runSearch(true); f.waiting[0].resolve(failure); await first; f.render();
    const retry = f.find('Button', '重试搜索')?.props.onClick; assert.ok(retry);
    retry(); retry(); assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[1], f.calls[0]);
    f.waiting[1].resolve(type === 'users' ? { success: true, data: [{ username: 'ark' }] } : ok([1]));
    await new Promise(setImmediate); f.render();
    assert.equal(f.page.resultCount(), 1); assert.equal(f.find('Button', '重试搜索'), undefined);
  });
}

test('duplicate-only pages offer a way forward without scrolling and stale list callbacks cannot load a new query', async () => {
  const f = fixture(); f.page.query = 'ark';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([7])); await first;
  const next = f.page.runSearch(false); f.waiting[1].resolve(ok([7])); await next; f.render();
  const more = f.find('Button', '加载更多')?.props.onClick; assert.ok(more);
  const reachEnd = f.find('List').props.onReachEnd;
  reachEnd(); reachEnd(); assert.equal(f.calls.length, 2);
  more(); assert.equal(f.calls[2].page, 3);
  f.waiting[2].resolve(failure); await new Promise(setImmediate); f.render();
  const retry = f.find('Button', '重试加载').props.onClick;
  f.page.query = 'beta';
  const replacement = f.page.runSearch(true); f.waiting[3].resolve(ok([7])); await replacement;
  more(); reachEnd(); assert.equal(f.calls.length, 4);
  const failed = f.page.runSearch(false); f.waiting[4].resolve(failure); await failed;
  retry(); assert.equal(f.calls.length, 5);
});

test('an empty page with more results does not claim the search is exhausted', async () => {
  const f = fixture(); f.page.query = 'ark';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([])); await first; f.render();
  assert.equal(f.find('Text', '未找到相关帖子'), undefined);
  const more = f.find('Button', '加载更多')?.props.onClick; assert.ok(more);
  more(); assert.equal(f.calls[1].page, 2);
  f.waiting[1].resolve(failure); await new Promise(setImmediate); f.render();
  f.find('Button', '重试加载').props.onClick(); assert.equal(f.calls[2].page, 2);
  f.waiting[2].resolve(ok([11], false)); await new Promise(setImmediate);
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [11]);
});

test('a rejected page request preserves rows and allows retry without exposing the exception', async () => {
  const f = fixture(); f.page.query = 'ark';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([7])); await first;
  const second = f.page.runSearch(false); f.waiting[1].reject(new Error('internal')); await second; f.render();
  assert.equal(f.page.isLoadingMore, false);
  assert.ok(f.find('Text', '内容加载失败，请检查网络后重试'));
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [7]);
  f.find('List').props.onReachEnd(); assert.equal(f.calls.length, 2);
  f.find('Button', '重试加载').props.onClick(); assert.equal(f.calls[2].page, 2);
  f.waiting[2].resolve(ok([8], false)); await new Promise(setImmediate);
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [7, 8]);
});

test('a stale page error cannot displace a replacement search, even if the service rejects', async () => {
  const f = fixture(); f.page.query = 'ark';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([7])); await first;
  const second = f.page.runSearch(false);
  f.page.query = 'new'; const fresh = f.page.runSearch(true);
  f.waiting[1].reject(new Error('late')); await second;
  assert.equal(f.page.isSearching, true); assert.equal(f.page.errorMessage, '');
  f.waiting[2].resolve(ok([8], false)); await fresh;
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [8]);
});

test('login and keyboard callbacks from a replaced results list have no effect', async () => {
  const f = fixture(); f.page.query = 'ark';
  const denied = { ...failure, statusCode: 403, notLoggedIn: true };
  const first = f.page.runSearch(true); f.waiting[0].resolve(denied); await first; f.render();
  const login = f.find('Button', '立即登录').props.onClick, scroll = f.find('List').props.onScrollStart;
  login(); scroll(); assert.equal(f.logins, 1); assert.equal(f.dismissals, 1);
  f.page.query = 'new'; const fresh = f.page.runSearch(true); f.waiting[1].resolve(ok([8])); await fresh;
  const next = f.page.runSearch(false); f.waiting[2].resolve(denied); await next; f.render();
  login(); scroll(); assert.equal(f.logins, 1); assert.equal(f.dismissals, 1);
  assert.equal(f.find('Button', '重试加载'), undefined);
  f.find('Button', '立即登录').props.onClick(); assert.equal(f.logins, 2);
});

test('queued debounce from older input cannot send the new query twice or run after close', () => {
  const f = fixture(); f.page.handleQueryChanged('old');
  const [stale] = f.timers.values(); f.page.handleQueryChanged('new');
  const [current] = f.timers.values(); stale(); assert.equal(f.calls.length, 0);
  f.page.aboutToDisappear(); assert.equal(f.timers.size, 0);
  current(); assert.equal(f.calls.length, 0);
});

test('manual paging through duplicates stops at the service limit', async () => {
  const f = fixture(); f.page.query = 'ark';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([7])); await first;
  for (let page = 2; page <= 10; page++) {
    f.render(); f.find('Button', '加载更多').props.onClick();
    assert.equal(f.calls.at(-1).page, page);
    f.waiting.at(-1).resolve(ok([7])); await new Promise(setImmediate);
  }
  f.render(); assert.ok(f.find('Text', '没有更多了'));
  assert.equal(f.find('Button', '加载更多'), undefined);
  f.find('List').props.onReachEnd(); assert.equal(f.calls.length, 10);
  assert.deepEqual(Array.from(f.page.results, topic => topic.id), [7]);
});
