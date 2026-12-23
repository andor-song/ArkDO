import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, uiFixture } from './helpers/arkui-vm.mjs';

const ok = (ids, hasMore = true) => ({ success: true, data: { topics: ids.map(id => ({ id })), hasMore } });
const failure = { success: false, statusCode: 503, error: { message: 'offline' } };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture() {
  const calls = [], waiting = [], timers = new Map();
  let timerId = 0;
  const f = uiFixture({
    SEARCH_TYPE_TOPICS: 'topics', SEARCH_TYPE_USERS: 'users', MIN_TERM_LEN: 1,
    MAX_SEARCH_PAGE: 10, USER_SEARCH_LIMIT: 20, DEBOUNCE_MS: 350, LOG_TAG: 'search',
    Log: { i() {} }, friendlyFailure: () => '搜索失败，请重试', rawFailure: () => 'offline',
    KeyboardAvoidMode: { OFFSET: 'offset' }, inputMethod: { getController: () => ({ stopInputSession() {} }) },
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
    TopicService: class {
      search(query, page) { const d = deferred(); calls.push({ query, page }); waiting.push(d); return d.promise; }
    },
    UserProfileService: class {
      searchUsers(query) { const d = deferred(); calls.push({ query, user: true }); waiting.push(d); return d.promise; }
    }
  });
  f.load('services/search/SearchFilters');
  const source = readEts('views/components/SearchOverlay');
  const methods = ['handleQueryChanged', 'applyFilters', 'canSearch', 'runSearch', 'runTopicSearch', 'runUserSearch',
    'collect', 'loadMore', 'resetResults', 'clearDebounce', 'trimmedQuery', 'parseHighlights', 'aboutToDisappear', 'hideKeyboard'];
  const Page = f.run(`class Page {
    query = ''; searchType = SEARCH_TYPE_TOPICS; filters = new SearchFilters(); bridge = {}; isArkWebReady = true;
    results = []; userResults = []; seenTopicIds = new Set(); highlights = []; currentPage = 1; hasMore = false;
    hasSearched = false; isSearching = false; isLoadingMore = false; notLoggedIn = false; requiresChallenge = false;
    errorMessage = ''; searchSeq = 0; debounceTimer = -1;
    getUIContext() { return { setKeyboardAvoidMode() {} }; }
    focusInput() {}
    ${methods.map(name => method(source, name)).join('\n')}
  }; Page`);
  return { page: new Page(), calls, waiting, timers };
}

test('a failed replacement query cannot retain old rows or request its second page', async () => {
  const f = fixture(); f.page.query = 'alpha';
  const first = f.page.runSearch(true); f.waiting[0].resolve(ok([1])); await first;
  f.page.query = 'beta'; const next = f.page.runSearch(true);
  f.waiting[1].resolve(failure); await next;
  assert.equal(f.page.results.length, 0);
  assert.equal(f.page.hasMore, false);
  assert.match(f.page.errorMessage, /搜索失败/);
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
