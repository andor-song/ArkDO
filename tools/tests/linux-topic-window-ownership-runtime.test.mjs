import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, uiFixture } from './helpers/arkui-vm.mjs';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const post = postNumber => ({ id: postNumber, postNumber });
const stream = Array.from({ length: 120 }, (_, i) => i + 1);
const detail = numbers => ({ id: 7, slug: 'test', posts: numbers.map(post), stream, highestPostNumber: 120 });
const ok = data => ({ success: true, statusCode: 200, data });
const failure = { success: false, statusCode: 503 };

function fixture(numbers = [1, 2]) {
  const requests = [], effects = [], timers = new Map();
  let timerId = 0;
  const f = uiFixture({
    POSTS_PAGE_SIZE: 20, LOG_TAG: 'topic', CHANNEL_UNSUBSCRIBE_DEFER_MS: 600,
    Log: { i() {} }, friendlyFailure: () => '加载失败，请重试', rawFailure: () => 'offline',
    LoginGate: { ensureLoggedIn: () => true },
    immersiveTitleBarBottomOffset: () => 80,
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
    TopicService: class {
      toggleAcceptedAnswer(postId, accept) {
        const d = deferred(); requests.push({ type: 'accept', postId, accept, ...d }); return d.promise;
      }
      getTopicDetail(topicId, slug, target) {
        const d = deferred(); requests.push({ type: 'detail', topicId, target, ...d }); return d.promise;
      }
      loadMorePosts(topicId, ids) {
        const d = deferred(); requests.push({ type: 'posts', topicId, ids: Array.from(ids), ...d }); return d.promise;
      }
    }
  });
  f.load('services/topic/PostStreamPager');
  f.load('services/topic/PostDataSource');
  const source = readEts('views/pages/TopicDetailPage');
  const names = ['loadTopicDetail', 'loadMorePosts', 'rewindowToPost', 'prefetchEarlierPosts',
    'invalidateEarlierPrefetch', 'tryFlushEarlierPosts', 'aboutToDisappear', 'resetCreatedPostFetch', 'toggleAcceptedAnswer'];
  const Page = f.run(`class Page {
    ${names.map(name => method(source, name)).join('\n')}
  }; Page`);
  const page = Object.assign(new Page(), {
    draftPageActive: true, topicRequestEpoch: 0, earlierEpoch: 0,
    param: { topicId: 7 }, detail: detail(numbers), dataSource: f.run('new PostDataSource()'),
    pendingEarlier: [], postCount: numbers.length, hasEarlier: numbers[0] > 1,
    hasMorePosts: numbers.at(-1) < 120, isArkWebReady: true,
    isLoading: false, isLoadingMore: false, isLoadingEarlier: false, isRewindowing: false,
    rewindowingToTop: false, loadMoreMessage: '上拉加载更多', message: '', requiresChallenge: false,
    initialListIndex: 0, initialListStartOffset: 0, listEpochEven: true,
    lastVisitedSnapshot: 0, lastVisitedAnchorPostId: 0, currentStartListIndex: 1,
    realtimePostsEnabled: true, pendingPosts: [], sysTopInset: 0,
    replyDraftTimer: -1, editDraftTimer: -1, createdFetchTimer: -1, createdFetchGeneration: 0, flashClearTimerId: -1,
    showComposer: false, showFullComposer: false,
    bridge: { unsubscribeTopicChannel() {}, cancelGuestReads() {} },
    readController: { detach() { effects.push('detach'); } },
    presence: { start() { effects.push('presence'); }, stop() {} },
    releaseComposerOverlay() {}, loadSiteMetadataIfNeeded() {}, getSlugLabel: () => '',
    updateLastVisitedAnchor() {}, maybeOpenDraftComposer() {}, armTargetFlash() {},
    startReadingTrackerIfNeeded() { effects.push('reading'); },
    subscribeTopicChannel() { effects.push('subscribe'); },
    showComposerToast(text) { effects.push(text); }
  });
  page.dataSource.reset(numbers.map(post));
  return { page, requests, effects, timers, numbers: () => Array.from(page.dataSource.getAll(), p => p.postNumber) };
}

test('late downward paging cannot mix windows or clear the current window loading flag', async () => {
  const f = fixture(); const oldPage = f.page.loadMorePosts();
  const jump = f.page.rewindowToPost(80);
  f.requests[1].resolve(ok(detail([80, 81]))); await jump;
  const newPage = f.page.loadMorePosts();
  assert.equal(f.requests.length, 3, 'a new window must not stay blocked by the old page request');
  f.requests[0].resolve(ok([3, 4].map(post))); await oldPage;
  assert.deepEqual(f.numbers(), [80, 81]);
  assert.equal(f.page.isLoadingMore, true, 'old completion must not stop the new request spinner');
  f.requests[2].resolve(ok([82, 83].map(post))); await newPage;
  assert.deepEqual(f.numbers(), [80, 81, 82, 83]);
  assert.equal(f.page.isLoadingMore, false);
});

test('late earlier prefetch cannot clear or populate the new window prefetch', async () => {
  const f = fixture([40, 41]); const oldPage = f.page.prefetchEarlierPosts();
  const jump = f.page.rewindowToPost(80);
  f.requests[1].resolve(ok(detail([80, 81]))); await jump;
  const newPage = f.page.prefetchEarlierPosts();
  assert.equal(f.requests.length, 3);
  f.requests[0].resolve(ok([38, 39].map(post))); await oldPage;
  assert.equal(f.page.isLoadingEarlier, true);
  assert.deepEqual(f.numbers(), [80, 81]);
  f.requests[2].resolve(ok([78, 79].map(post))); await newPage;
  assert.deepEqual(f.numbers(), [78, 79, 80, 81]);
  assert.equal(f.page.isLoadingEarlier, false);
});

test('a detail response after disappearance cannot start reading, subscriptions or presence', async () => {
  const f = fixture(); f.page.detail = undefined; f.page.dataSource.reset([]);
  let releases = 0; f.page.bridge.cancelGuestReads = () => { releases++; };
  const loading = f.page.loadTopicDetail(); f.page.aboutToDisappear();
  assert.equal(releases, 1);
  f.requests[0].resolve(ok(detail([1, 2]))); await loading;
  assert.equal(f.page.detail, undefined); assert.deepEqual(f.numbers(), []);
  assert.deepEqual(f.effects, ['detach']);
});

test('a late rewindow response cannot replace a page after disappearance', async () => {
  const f = fixture(); const jump = f.page.rewindowToPost(80);
  f.page.aboutToDisappear(); f.requests[0].resolve(ok(detail([80, 81]))); await jump;
  assert.deepEqual(f.numbers(), [1, 2]);
  assert.equal(f.page.detail.posts[0].postNumber, 1);
});

test('a disappeared initial request cannot overwrite a new load of the same component', async () => {
  const f = fixture(); f.page.detail = undefined; f.page.dataSource.reset([]);
  const oldLoad = f.page.loadTopicDetail(); f.page.aboutToDisappear();
  f.page.draftPageActive = true;
  const newLoad = f.page.loadTopicDetail(); assert.equal(f.requests.length, 2);
  f.requests[0].resolve(ok(detail([1, 2]))); await oldLoad;
  assert.equal(f.page.isLoading, true); assert.equal(f.page.detail, undefined);
  f.requests[1].resolve(ok(detail([30, 31]))); await newLoad;
  assert.deepEqual(f.numbers(), [30, 31]);
  assert.deepEqual(f.effects, ['detach', 'reading', 'subscribe', 'presence']);
});

test('paging failure preserves the current window and allows the same ids to be retried', async () => {
  const f = fixture(); const first = f.page.loadMorePosts();
  const requested = f.requests[0].ids; f.requests[0].resolve(failure); await first;
  assert.deepEqual(f.numbers(), [1, 2]); assert.equal(f.page.hasMorePosts, true);
  const retry = f.page.loadMorePosts(); assert.deepEqual(f.requests[1].ids, requested);
  f.requests[1].resolve(ok([3, 3, 4].map(post))); await retry;
  assert.deepEqual(f.numbers(), [1, 2, 3, 4]);
});

test('failed rewindow keeps the old window and its still-valid pending page', async () => {
  const f = fixture(); const paging = f.page.loadMorePosts();
  const jump = f.page.rewindowToPost(80); f.requests[1].resolve(failure); await jump;
  assert.deepEqual(f.numbers(), [1, 2]);
  f.requests[0].resolve(ok([3, 4].map(post))); await paging;
  assert.deepEqual(f.numbers(), [1, 2, 3, 4]);
});

for (const jumpSucceeds of [false, true]) {
  test(`answer acceptance refresh supersedes an in-flight jump (${jumpSucceeds ? 'successful' : 'failed'} stale jump)`, async () => {
    const f = fixture(); f.page.detail.acceptedAnswers = [];
    const accepting = f.page.toggleAcceptedAnswer(post(2), true);
    const jump = f.page.rewindowToPost(80);
    f.requests[0].resolve(ok(true)); assert.equal(await accepting, true);
    assert.equal(f.requests.length, 3, 'a successful mutation must still fetch authoritative detail during a jump');
    assert.equal(f.page.isLoading, true); assert.equal(f.page.isRewindowing, false);
    f.requests[1].resolve(jumpSucceeds ? ok(detail([80, 81])) : failure); await jump;
    assert.deepEqual(f.numbers(), [1, 2]); assert.equal(f.page.isLoading, true);
    const fresh = { ...detail([1, 2]), acceptedAnswers: [{ postNumber: 2 }] };
    // toggleAcceptedAnswer intentionally starts the refresh without awaiting it; drain its VM continuation.
    f.requests[2].resolve(ok(fresh)); await new Promise(setImmediate);
    assert.equal(f.page.detail.acceptedAnswers[0].postNumber, 2);
    assert.equal(f.page.isLoading, false); assert.equal(f.page.isRewindowing, false);
  });
}
