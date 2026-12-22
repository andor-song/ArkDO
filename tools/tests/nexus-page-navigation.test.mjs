import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the page's actual navigation methods without ArkUI or a browser-global URL.
const root = new URL('../../entry/src/main/ets/', import.meta.url);
const logs = [];
const context = vm.createContext({ setTimeout: () => 1, clearTimeout() {}, Log: {
  i: message => logs.push(message), w: message => logs.push(message)
}, promptToast() {}, Curve: { EaseOut: 'ease-out' } });
for (const file of ['../discuz/DiscuzSitePolicy', 'NexusSitePolicy', 'NexusReaderSession']) {
  const source = readFileSync(new URL(`services/site/nexus/${file}.ets`, root), 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
}
const source = readFileSync(new URL('views/pages/NexusSitePage.ets', root), 'utf8');
const methods = source.slice(source.indexOf('  private headerTitle()'), source.lastIndexOf('}'));
function pageMethod(name) {
  const start = source.indexOf(`  private ${name}(`);
  assert.ok(start >= 0, `production page method ${name} must exist`);
  const end = source.indexOf('\n  }', start) + '\n  }'.length;
  assert.ok(end > start);
  return source.slice(start, end);
}
const tabAndPostMethods = ['isSelectedTab', 'selectTab', 'postSections'].map(pageMethod).join('\n');
vm.runInContext(stripTypeScriptTypes(`class PageMethods { ${methods} ${tabAndPostMethods} }`, { mode: 'transform' }), context);
const PageMethods = vm.runInContext('PageMethods', context);
const Reader = vm.runInContext('NexusReaderSession', context);
const home = 'https://www.tangpt.top/';
const detail = `${home}details.php?id=42`;

function view() {
  const loaded = [];
  const timers = new Map();
  let nextTimer = 0;
  context.setTimeout = callback => { timers.set(++nextTimer, callback); return nextTimer; };
  context.clearTimeout = id => timers.delete(id);
  const page = Object.assign(new PageMethods(), {
    url: home, active: true, loading: true, refreshing: false, loadTimer: -1, earlyProgressStage: 0, extractionSerial: 0,
    webMode: false, webFallback: false, interactiveWeb: false, pendingDocumentUrl: '', terminalDocumentError: false,
    failureTitle: '', failureDetail: '', libraryActive: false, pendingScrollOffset: -1,
    searchText: '', session: new Reader(home), downloadReady: true, downloadTimer: -1, downloadSerial: 0, pendingDownloadUrl: '',
    scrollPositions: new Map(), scroller: { offset: 0, currentOffset() { return { yOffset: this.offset }; },
      scrollTo(options) { this.offset = options.yOffset; } },
    getUIContext() { return {}; },
    canReadAccount() { return true; },
    onConsumeBack() { return false; },
    controller: { loadUrl(url) { loaded.push(url); }, getUrl() { return loaded.at(-1) ?? home; } }
  });
  page.receiveError = callback('onErrorReceive', 'OnErrorReceiveEvent');
  page.receiveHttpError = callback('onHttpErrorReceive', 'OnHttpErrorReceiveEvent');
  page.receiveBegin = callback('onPageBegin', 'OnPageBeginEvent');
  return { page, loaded, timers };
}

function callback(name, eventType) {
  const declaration = source.match(new RegExp(`^(\\s*)\\.${name}\\(\\(event: ${eventType}\\) => \\{`, 'm'));
  assert.ok(declaration);
  const start = declaration.index + declaration[0].length;
  const end = source.indexOf(`\n${declaration[1]}})`, start);
  assert.ok(end > start);
  return vm.runInContext(stripTypeScriptTypes(`(function(event: ${eventType}) {
    ${source.slice(start, end)}
  })`, { mode: 'transform' }), context);
}

test('native navigation and back restore Unicode searches including encoded literal plus signs', () => {
  const { page, loaded } = view();
  const search = `${home}torrents.php?search=${encodeURIComponent('中文 C++ & page=1')}&search_area=0`;
  page.navigateTo(search);
  assert.equal(page.searchText, '中文 C++ & page=1');
  page.navigateTo(detail);
  assert.equal(page.searchText, '');
  assert.equal(page.consumeBack(), true);
  assert.equal(loaded.at(-1), search);
  assert.equal(page.searchText, '中文 C++ & page=1');
});

function readable(url = home, title = '已加载内容') {
  return { kind: 'detail', url, title, meta: '', items: [],
    blocks: [{ type: 'text', text: '保留正文', url: '' }], pages: [] };
}

async function progressView(savedOffset = 420) {
  const instance = view();
  const writes = [];
  context.SiteLibraryPrefs = {
    readPosition: () => savedOffset,
    read: () => [], visit: async () => {},
    savePosition: async (_context, base, url, offset) => { writes.push({ base, url, offset }); }
  };
  instance.page.getUIContext = () => ({ getHostContext: () => ({}) });
  instance.page.resumeOffset = 0;
  instance.page.progressUrl = '';
  instance.page.restoreTimer = -1;
  instance.page.restoreInProgress = false;
  instance.page.userTouchedReader = false;
  instance.page.navigateTo(detail);
  context.createNexusPageScript = () => 'extract';
  instance.page.controller.runJavaScript = () => Promise.resolve(JSON.stringify(readable(detail)));
  instance.page.extractDocument(instance.page.session.token(), detail);
  await new Promise(resolve => setImmediate(resolve));
  return { ...instance, writes };
}

test('reopening a detail offers the persisted position without moving or overwriting it', async () => {
  const { page, writes } = await progressView();
  assert.equal(page.resumeOffset, 420);
  assert.equal(page.scroller.offset, 0, 'reopening must wait for explicit resume');
  page.rememberReadingPosition();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [], 'initial layout must not replace the unread resume offer with zero');
  page.resumeReading();
  assert.equal(page.scroller.offset, 420);
  assert.equal(page.pendingScrollOffset, -1);
  assert.equal(page.resumeOffset, 0);
});

test('leaving a successfully read detail persists its position and a zero position clears old progress', async () => {
  const { page, writes } = await progressView(0);
  page.scroller.offset = 680;
  page.rememberReadingPosition();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [{ base: home, url: detail, offset: 680 }]);
  page.scroller.offset = 0;
  page.rememberReadingPosition();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes.at(-1), { base: home, url: detail, offset: 0 });
});

test('loading, covered, authentication and disposed readers cannot save a detail offset', async () => {
  for (const flag of ['loading', 'libraryActive', 'webMode', 'webFallback', 'interactiveWeb', 'disposed']) {
    const { page, writes } = await progressView(0);
    page.scroller.offset = 500;
    if (flag === 'disposed') page.active = false; else page[flag] = true;
    page.rememberReadingPosition();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 0, flag);
  }
});

test('back-stack restoration takes priority over persisted progress', async () => {
  const { page } = await progressView();
  page.resumeOffset = 0;
  page.progressUrl = '';
  page.pendingScrollOffset = 120;
  page.prepareReadingResume(readable(detail));
  assert.equal(page.resumeOffset, 0);
  page.restoreReadingPosition();
  assert.equal(page.scroller.offset, 120);
});

test('resume waits for late image layout but stops as soon as the reader takes control', async () => {
  const { page, timers } = await progressView(900);
  let maximum = 200;
  page.scroller.scrollTo = function(options) { this.offset = Math.min(maximum, options.yOffset); };
  page.resumeReading();
  assert.equal(page.scroller.offset, 200);
  assert.equal(page.pendingScrollOffset, 900, 'clamped early image layout must retain the target');
  maximum = 1200;
  page.restoreReadingPosition();
  assert.equal(page.scroller.offset, 900);
  assert.equal(page.pendingScrollOffset, -1);
  assert.equal(page.restoreTimer, -1);
  page.resumeOffset = 1000; maximum = 300;
  page.resumeReading();
  const timeout = timers.get(page.restoreTimer);
  page.onReaderTouch();
  page.scroller.offset = 100;
  maximum = 1500;
  page.restoreReadingPosition();
  timeout?.();
  assert.equal(page.scroller.offset, 100, 'later layout and timeout must not pull the user back');
  assert.equal(page.pendingScrollOffset, -1);
});

test('an unreachable resume target expires and its old timer cannot affect the next document', async () => {
  const { page, timers } = await progressView(900);
  page.scroller.scrollTo = function(options) { this.offset = Math.min(200, options.yOffset); };
  page.resumeReading();
  const timeout = timers.get(page.restoreTimer);
  assert.equal(typeof timeout, 'function');
  timeout();
  assert.equal(page.pendingScrollOffset, -1);
  assert.equal(page.scroller.offset, 200);
  page.resumeOffset = 900;
  page.resumeReading();
  const stale = timers.get(page.restoreTimer);
  page.navigateTo(`${home}details.php?id=99`);
  page.pendingScrollOffset = 50;
  stale();
  assert.equal(page.pendingScrollOffset, 50, 'old document expiry cannot clear the new document target');
});

test('reading manually dismisses a resume offer and records the new position on scroll stop', async () => {
  const { page, writes } = await progressView(900);
  page.onReaderTouch();
  page.scroller.offset = 360;
  page.onReadingScrollStop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.resumeOffset, 0);
  assert.equal(writes.at(-1).offset, 360);
});

test('choosing the beginning clears persisted progress even if scroll animation has not completed', async () => {
  const { page, writes } = await progressView(900);
  page.scroller.offset = 300;
  page.scroller.scrollTo = () => {};
  page.startReadingFromTop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.at(-1).offset, 0);
});

test('pull refresh keeps the readable document and scroll position, and repeated gestures make one request', async () => {
  const { page, loaded } = view();
  page.navigateTo(detail);
  page.page = readable(detail);
  const oldPage = page.page;
  page.loading = false;
  page.scroller.offset = 420;
  let requests = 0;
  page.controller.refresh = () => requests++;
  page.pullRefresh(); page.pullRefresh(); page.refresh();
  assert.equal(requests, 1);
  assert.equal(page.page, oldPage);
  assert.equal(page.refreshing, true);
  assert.equal(page.loading, true);
  assert.equal(page.scroller.offset, 420);
  assert.equal(loaded.length, 1, 'refresh must not add navigation history');
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = () => Promise.resolve(JSON.stringify(readable(detail, '更新后的内容')));
  page.extractDocument(page.session.token(), detail);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.refreshing, false);
  assert.equal(page.loading, false);
  assert.equal(page.page.title, '更新后的内容');
  assert.equal(page.scroller.offset, 420);
});

for (const failure of ['http', 'network', 'parse', 'timeout']) {
  test(`a ${failure} refresh failure preserves previous content and a retry can recover`, async () => {
    const { page } = view();
    page.page = readable(); page.loading = false;
    const previous = page.page;
    page.controller.refresh = () => {};
    page.pullRefresh();
    if (failure === 'http') page.receiveHttpError(httpError(home, 503));
    else if (failure === 'network') page.receiveError(httpError(home));
    else page.finishExtractionFailure(page.session.token(), failure === 'timeout' ? 'watchdog' : 'invalid-result');
    assert.equal(page.page, previous);
    assert.equal(page.refreshing, false);
    assert.equal(page.loading, false);
    assert.notEqual(page.failureTitle, '');
    page.receiveHttpError(httpError(home, 503));
    assert.equal(page.page, previous, 'later HTTP diagnostics must not erase the retained document');
    page.pullRefresh();
    assert.equal(page.refreshing, true);
    assert.equal(page.failureTitle, '');
    context.createNexusPageScript = () => 'extract';
    page.controller.runJavaScript = () => Promise.resolve(JSON.stringify(readable(home, '重试成功')));
    page.extractDocument(page.session.token(), home);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.page.title, '重试成功');
    assert.equal(page.refreshing, false);
  });
}

test('a completed but unsupported refresh result preserves the readable content', async () => {
  const { page } = view();
  page.page = readable(); page.loading = false;
  const previous = page.page;
  page.controller.refresh = () => {};
  page.pullRefresh();
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = () => Promise.resolve(JSON.stringify({ ...readable(), kind: 'unsupported' }));
  page.extractDocument(page.session.token(), home);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page, previous);
  assert.equal(page.refreshing, false);
  assert.match(page.failureTitle, /无法读取/);
});

test('native pull gestures cannot refresh account pages, a covered My page or a disposed reader', () => {
  for (const blocked of ['webMode', 'webFallback', 'interactiveWeb', 'libraryActive', 'loading', 'disposed']) {
    const { page } = view();
    let calls = 0;
    page.page = readable(); page.loading = false;
    if (blocked === 'disposed') page.active = false;
    else page[blocked] = true;
    page.controller.refresh = () => calls++;
    page.pullRefresh();
    assert.equal(calls, 0, blocked);
    assert.equal(page.refreshing, false, blocked);
  }
});

test('navigating away cancels a native refresh and its stale result cannot replace the destination', async () => {
  const { page, loaded } = view();
  let complete;
  page.page = readable(); page.loading = false;
  page.controller.refresh = () => {};
  page.pullRefresh();
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = () => new Promise(resolve => { complete = resolve; });
  page.extractDocument(page.session.token(), home);
  page.navigateTo(detail);
  complete(JSON.stringify(readable(home, '旧刷新')));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loaded.at(-1), detail);
  assert.equal(page.refreshing, false);
  assert.equal(page.page, undefined);
  assert.equal(page.loading, true);
});

for (const [name, base, urls] of [
  ['TangPT topic', home, [home + 'forums.php?action=viewtopic&topicid=7',
    home + 'forums.php?action=viewtopic&topicid=7&page=1', home + 'forums.php?action=viewtopic&topicid=7&page=2']],
  ['TangPT filtered listing', home, [home + 'torrents.php?search=中文',
    home + 'torrents.php?search=中文&page=1', home + 'torrents.php?search=中文&page=2']],
  ['Discuz topic', 'https://www.52pojie.cn/', ['https://www.52pojie.cn/thread-7-1-1.html',
    'https://www.52pojie.cn/thread-7-2-1.html', 'https://www.52pojie.cn/thread-7-3-1.html']],
  ['Discuz board', 'https://www.52pojie.cn/', ['https://www.52pojie.cn/forum-7-1.html',
    'https://www.52pojie.cn/forum-7-2.html', 'https://www.52pojie.cn/forum-7-3.html']],
  ['Discuz query pager', 'https://www.52pojie.cn/', ['https://www.52pojie.cn/forum.php?mod=viewthread&tid=7',
    'https://www.52pojie.cn/forum.php?mod=viewthread&tid=7&page=2', 'https://www.52pojie.cn/forum.php?mod=viewthread&tid=7&page=3']]
]) {
  test(`${name} offers accurate adjacent pages, skips aliases, and returns to the previous reading offset`, () => {
    const { page, loaded } = view();
    page.url = base; page.session = new Reader(base);
    page.navigateTo(urls[1]);
    page.page = { ...readable(urls[1]), pages: [
      { title: '上一页', url: urls[0] }, { title: '1', url: urls[0] },
      { title: '下一页', url: urls[2] }, { title: '3', url: urls[2] },
      { title: '其它站点', url: 'https://example.com/?page=99' }
    ] };
    page.loading = false; page.scroller.offset = 680;
    assert.equal(page.currentPageNumber(), 2);
    assert.equal(page.adjacentPage(page.page.pages, -1), urls[0]);
    assert.equal(page.adjacentPage(page.page.pages, 1), urls[2]);
    assert.deepEqual(Array.from(page.pageChoices(page.page.pages), item => item.title), ['1', '2', '3']);
    page.navigatePage(urls[2]);
    assert.equal(loaded.at(-1), urls[2]);
    assert.equal(page.scroller.offset, 0);
    const calls = loaded.length;
    page.navigatePage(urls[2]);
    assert.equal(loaded.length, calls, 'a rapid second tap cannot add another history entry');
    page.consumeBack();
    assert.equal(loaded.at(-1), urls[1]);
    page.page = readable(urls[1]); page.loading = false; page.restoreReadingPosition();
    assert.equal(page.scroller.offset, 680);
  });
}

test('pagination never invents a missing next page or accepts a stale or protected target', () => {
  const { page, loaded } = view();
  const next = `${home}torrents.php?page=1`;
  page.page = { ...readable(`${home}torrents.php`), pages: [{ title: '2', url: next }] };
  page.loading = false;
  assert.equal(page.adjacentPage(page.page.pages, -1), '');
  assert.equal(page.adjacentPage([], 1), '');
  for (const target of [home + 'torrents.php?page=99', home + 'logout.php', next + '&token=secret']) page.navigatePage(target);
  assert.equal(loaded.length, 0);
  for (const state of ['webMode', 'webFallback', 'interactiveWeb', 'libraryActive']) {
    page[state] = true; page.navigatePage(next); page[state] = false;
  }
  page.active = false; page.navigatePage(next);
  assert.equal(loaded.length, 0);
});

test('native category and sort changes follow observed combinations, reset paging and preserve both back positions', () => {
  const { page, loaded } = view();
  const base = 'https://www.52pojie.cn/';
  const current = `${base}forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=232&page=7`;
  const all = `${base}forum-16-1.html`;
  const hot = `${base}forum.php?mod=forumdisplay&fid=16&filter=heat&orderby=heats&typeid=232`;
  const windows = `${base}forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=231&orderby=heats`;
  page.url = base; page.session = new Reader(base); page.navigateTo(current);
  page.page = { ...readable(current), kind: 'listing', categories: [
    { title: '全部', url: all, selected: false }, { title: 'Android', url: all, selected: true }
  ], sorts: [{ title: '热门', url: hot, selected: false }] };
  page.loading = false; page.scroller.offset = 810;
  page.navigateListingFilter(all, 'Android', true);
  assert.equal(loaded.length, 1, 'selected reset-link chips are no-ops');
  page.navigateListingFilter(hot, '热门', false);
  assert.equal(loaded.at(-1), hot, 'preserve the complete source href including typeid');
  assert.equal(page.currentPageNumber(), 1);
  assert.equal(page.scroller.offset, 0);
  page.page = { ...readable(hot), kind: 'listing', categories: [{ title: 'Windows', url: windows, selected: false }] };
  page.loading = false; page.scroller.offset = 470;
  page.navigateListingFilter(windows, 'Windows', true);
  assert.equal(loaded.at(-1), windows, 'preserve the source category href including orderby');
  assert.equal(page.currentPageNumber(), 1);
  page.navigateListingFilter(windows, 'Windows', true);
  assert.equal(loaded.length, 3, 'double taps do not load twice');
  page.consumeBack();
  assert.equal(loaded.at(-1), hot);
  page.page = readable(hot); page.loading = false; page.restoreReadingPosition();
  assert.equal(page.scroller.offset, 470);
  page.consumeBack();
  assert.equal(loaded.at(-1), current);
  page.page = readable(current); page.loading = false; page.restoreReadingPosition();
  assert.equal(page.scroller.offset, 810);
});

test('All remains usable when the selected type shares its URL and stale filter taps cannot navigate', () => {
  const { page, loaded } = view();
  const base = 'https://www.52pojie.cn/';
  const all = `${base}forum-16-1.html`;
  const current = `${base}forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=232`;
  page.url = base; page.session = new Reader(base); page.navigateTo(current);
  page.page = { ...readable(current), kind: 'listing', categories: [
    { title: '全部', url: all, selected: false }, { title: 'Android', url: all, selected: true }
  ], sorts: [] };
  page.loading = false;
  for (const [url, title, category] of [[all, '旧分类', true], [all, '全部', false], [`${base}forum-5-1.html`, '全部', true]]) {
    page.navigateListingFilter(url, title, category);
  }
  for (const state of ['webMode', 'webFallback', 'interactiveWeb', 'libraryActive', 'loading']) {
    page[state] = true; page.navigateListingFilter(all, '全部', true); page[state] = false;
  }
  page.active = false; page.navigateListingFilter(all, '全部', true); page.active = true;
  assert.equal(loaded.length, 1);
  page.navigateListingFilter(all, '全部', true);
  assert.equal(loaded.at(-1), all);
  assert.equal(loaded.length, 2);
});

test('title and menu back-to-top clear pending restoration without loading or changing history', () => {
  const { page, loaded } = view();
  page.navigateTo(detail);
  page.page = readable(detail); page.loading = false;
  page.scroller.offset = 840; page.pendingScrollOffset = 420;
  const token = page.session.token();
  page.scrollToTop();
  assert.equal(page.scroller.offset, 0);
  assert.equal(page.pendingScrollOffset, -1);
  assert.equal(page.scrollPositions.get(detail), 0);
  assert.equal(page.session.token(), token);
  assert.equal(loaded.length, 1);
  for (const blocked of ['webMode', 'webFallback', 'interactiveWeb', 'libraryActive']) {
    page.scroller.offset = 100; page[blocked] = true;
    page.scrollToTop();
    assert.equal(page.scroller.offset, 100, blocked);
    page[blocked] = false;
  }
});

test('native forum search stays in the current board and back restores the previous query', () => {
  const { page, loaded } = view();
  const board = `${home}forums.php?action=viewforum&forumid=2&search=old&page=3`;
  page.navigateTo(board);
  page.page = { kind: 'listing', url: board };
  page.searchText = '中文 C++';
  page.submitSearch();
  const target = new URL(loaded.at(-1));
  assert.equal(target.pathname, '/forums.php');
  assert.equal(target.searchParams.get('forumid'), '2');
  assert.equal(target.searchParams.get('search'), '中文 C++');
  assert.equal(target.searchParams.has('page'), false);
  assert.equal(page.consumeBack(), true);
  assert.equal(page.searchText, 'old');
});

test('bookmark state and feedback wait for persistence and duplicate taps are ignored', async () => {
  const { page } = view();
  const messages = [];
  let resolveSave;
  let calls = 0;
  context.promptToast = (_, message) => messages.push(message);
  context.SiteLibraryPrefs = { toggle: () => { calls++; return new Promise(resolve => { resolveSave = resolve; }); } };
  page.getUIContext = () => ({ getHostContext: () => ({}) });
  page.page = { url: detail, title: '主题' };
  page.isBookmarked = false;
  const saving = page.toggleBookmark();
  await page.toggleBookmark();
  assert.equal(calls, 1);
  assert.equal(page.isBookmarked, false);
  assert.deepEqual(messages, []);
  resolveSave(true);
  await saving;
  assert.equal(page.isBookmarked, true);
  assert.deepEqual(messages, ['已收藏到本机']);
  assert.equal(page.bookmarkSaving, false);
});

test('failed bookmark flush preserves visible state and permits retry', async () => {
  const { page } = view();
  const messages = [];
  context.promptToast = (_, message) => messages.push(message);
  context.SiteLibraryPrefs = { toggle: () => Promise.reject(new Error('storage unavailable')) };
  page.getUIContext = () => ({ getHostContext: () => ({}) });
  page.page = { url: detail, title: '主题' };
  page.isBookmarked = true;
  await page.toggleBookmark();
  assert.equal(page.isBookmarked, true);
  assert.equal(page.bookmarkSaving, false);
  assert.deepEqual(messages, ['收藏保存失败，请重试']);
});

for (const transition of ['navigate', 'leave']) {
  test(`bookmark completion after ${transition} cannot change another page or display stale feedback`, async () => {
    const { page } = view();
    let resolveSave;
    const messages = [];
    context.promptToast = (_, message) => messages.push(message);
    context.SiteLibraryPrefs = { toggle: () => new Promise(resolve => { resolveSave = resolve; }) };
    page.getUIContext = () => ({ getHostContext: () => ({}) });
    page.page = { url: detail, title: '主题' };
    page.isBookmarked = false;
    const saving = page.toggleBookmark();
    if (transition === 'navigate') page.navigateTo(`${home}details.php?id=43`);
    else page.active = false;
    resolveSave(true);
    await saving;
    assert.equal(page.isBookmarked, false);
    assert.deepEqual(messages, []);
  });
}

test('opening a result starts at the top and returning restores the list reading position', async () => {
  const { page } = view();
  const list = `${home}torrents.php?search=manual`;
  page.navigateTo(list);
  page.page = { ...readable(list), kind: 'listing' };
  page.loading = false;
  page.scroller.offset = 600;
  page.navigateTo(detail);
  assert.equal(page.scroller.offset, 0);
  page.page = readable(detail);
  page.loading = false;
  page.scroller.offset = 300;
  assert.equal(page.consumeBack(), true);
  page.scroller.offset = 0;
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = () => Promise.resolve(JSON.stringify({
    kind: 'listing', url: list, title: '列表', meta: '', items: [], blocks: [], pages: []
  }));
  page.extractDocument(page.session.token(), list);
  await new Promise(resolve => setImmediate(resolve));
  page.restoreReadingPosition(); // Native content's area-change callback after layout.
  assert.equal(page.scroller.offset, 600);
});

test('system back closes the image viewer before leaving its TangPT detail', () => {
  const { page, loaded } = view();
  page.navigateTo(detail);
  page.onConsumeBack = () => true;
  assert.equal(page.consumeBack(), true);
  assert.equal(loaded.at(-1), detail);
  assert.equal(page.session.targetUrl, detail);
});

for (const [name, rootUrl, currentUrl, currentTab] of [
  ['TangPT', home, `${home}torrents.php?search=manual`, `${home}torrents.php`],
  ['Discuz', 'https://www.52pojie.cn/forum.php',
    'https://www.52pojie.cn/forum.php?mod=guide&view=newthread',
    'https://www.52pojie.cn/forum.php?mod=guide&view=newthread']
]) {
  test(`${name} My tab preserves the Web document and returns to the same list position`, () => {
    const { page, loaded } = view();
    page.url = rootUrl;
    page.session = new Reader(rootUrl);
    page.navigateTo(currentUrl);
    page.clearLoadWatchdog();
    page.loading = false;
    const document = { kind: 'listing', url: currentUrl, title: '当前列表' };
    page.page = document;
    page.scroller.offset = 640;
    let refreshCalls = 0;
    let scriptCalls = 0;
    let externalLibraryCalls = 0;
    page.controller.refresh = () => { refreshCalls++; };
    page.controller.runJavaScript = () => { scriptCalls++; return Promise.resolve(''); };
    page.onOpenLibrary = () => { externalLibraryCalls++; };
    const token = page.session.token();
    const loadedBefore = [...loaded];
    page.selectTab('');
    assert.equal(page.libraryActive, true);
    assert.equal(page.isSelectedTab(''), true);
    assert.equal(page.isSelectedTab(currentTab), false);
    assert.deepEqual(loaded, loadedBefore);
    assert.equal(page.page, document);
    assert.equal(page.session.token(), token);
    page.selectTab(currentTab);
    assert.equal(page.libraryActive, false);
    assert.equal(page.isSelectedTab(currentTab), true);
    assert.equal(page.isSelectedTab(''), false);
    assert.equal(page.page, document);
    assert.equal(page.scroller.offset, 640);
    assert.equal(page.pendingScrollOffset, -1);
    assert.equal(page.session.targetUrl, currentUrl);
    assert.equal(page.session.token(), token);
    assert.equal(page.loading, false);
    assert.deepEqual(loaded, loadedBefore);
    assert.equal(refreshCalls + scriptCalls + externalLibraryCalls, 0);
  });
}

test('selecting a different section from My resets native history and opens it at the top', () => {
  const { page, loaded } = view();
  const current = `${home}torrents.php`;
  const target = `${home}forums.php`;
  page.navigateTo(current);
  page.loading = false;
  page.page = { kind: 'listing', url: current, title: '种子' };
  page.scroller.offset = 480;
  assert.equal(page.session.canGoBack(), true);
  page.selectTab('');
  const loadedBefore = loaded.length;
  page.selectTab(target);
  assert.equal(page.libraryActive, false);
  assert.equal(loaded.length, loadedBefore + 1);
  assert.equal(loaded.at(-1), target);
  assert.equal(page.session.targetUrl, target);
  assert.equal(page.session.canGoBack(), false);
  assert.equal(page.canNavigateBack, false);
  assert.equal(page.page, undefined);
  assert.equal(page.loading, true);
  assert.equal(page.scroller.offset, 0);
  assert.equal(page.scrollPositions.get(current), 480);
});

for (const [name, rootUrl, target, otherTabs] of [
  ['pending torrents', home, `${home}torrents.php`, [home, `${home}forums.php`]],
  ['pending forums', home, `${home}forums.php`, [home, `${home}torrents.php`]],
  ['pending Discuz hot topics', 'https://www.52pojie.cn/forum.php',
    'https://www.52pojie.cn/forum.php?mod=guide&view=hot',
    ['https://www.52pojie.cn/forum.php', 'https://www.52pojie.cn/forum.php?mod=guide&view=newthread']]
]) {
  test(`${name} remains the selected tab while loading and after an HTTP failure`, () => {
    const { page, loaded } = view();
    page.url = rootUrl;
    page.session = new Reader(rootUrl);
    page.selectTab(target);
    assert.equal(page.page, undefined);
    assert.equal(page.loading, true);
    assert.equal(page.isSelectedTab(target), true);
    for (const other of otherTabs) assert.equal(page.isSelectedTab(other), false);
    page.receiveHttpError(httpError(target));
    assert.equal(page.page.url, '');
    assert.equal(page.loading, false);
    assert.equal(page.isSelectedTab(target), true);
    for (const other of otherTabs) assert.equal(page.isSelectedTab(other), false);
    const token = page.session.token();
    const loadedBefore = [...loaded];
    page.selectTab('');
    assert.equal(page.isSelectedTab(''), true);
    assert.equal(page.isSelectedTab(target), false);
    page.selectTab(target);
    assert.equal(page.isSelectedTab(target), true);
    assert.deepEqual(loaded, loadedBefore, 'returning from My must not reload the selected failed section');
    assert.equal(page.session.token(), token);
    assert.match(page.failureTitle, /HTTP 502/);
  });
}

test('Back closes My without consuming the reader history or moving its document', () => {
  const { page, loaded } = view();
  const list = `${home}torrents.php`;
  page.navigateTo(list);
  page.navigateTo(detail);
  page.scroller.offset = 320;
  const token = page.session.token();
  const loadedBefore = [...loaded];
  page.selectTab('');
  assert.equal(page.consumeBack(), true);
  assert.equal(page.libraryActive, false);
  assert.equal(page.session.token(), token);
  assert.equal(page.session.targetUrl, detail);
  assert.equal(page.session.canGoBack(), true);
  assert.equal(page.scroller.offset, 320);
  assert.deepEqual(loaded, loadedBefore);
  assert.equal(page.consumeBack(), true);
  assert.equal(page.session.targetUrl, list, 'only the subsequent Back consumes reader history');
  assert.equal(loaded.at(-1), list);
});

test('post sections preserve leading content, images, code, nested headings and empty floors in order', () => {
  const { page } = view();
  const blocks = [
    { type: 'text', text: '主题前导说明', url: '' },
    { type: 'postHeader', text: '作者甲 · 1 楼', url: '' },
    { type: 'image', text: '正文图片', url: 'https://img.example.org/photo.jpg', width: 1280, height: 720 },
    { type: 'code', text: 'function hello() {\n  return 1;\n}', url: '' },
    { type: 'heading', text: '正文中的小节标题', url: '' },
    { type: 'postHeader', text: '作者乙 · 2 楼', url: '' },
    { type: 'postHeader', text: '作者丙 · 3 楼', url: '' },
    { type: 'quote', text: '引用内容', url: '' },
    { type: 'text', text: '回复正文', url: '' },
    { type: 'postHeader', text: '作者丁 · 4 楼', url: '' }
  ];
  const snapshot = JSON.stringify(blocks);
  const sections = page.postSections(blocks);
  assert.deepEqual(Array.from(sections, section => section.header),
    ['', '作者甲 · 1 楼', '作者乙 · 2 楼', '作者丙 · 3 楼', '作者丁 · 4 楼']);
  assert.deepEqual(Array.from(sections, section => section.blocks.length), [1, 3, 0, 2, 0]);
  const bodies = Array.from(sections).flatMap(section => Array.from(section.blocks));
  const expected = blocks.filter(block => block.type !== 'postHeader');
  assert.equal(bodies.length, expected.length);
  bodies.forEach((block, index) => assert.equal(block, expected[index], 'every body block retains its data and ordering'));
  assert.equal(JSON.stringify(blocks), snapshot, 'grouping must not modify the source document');
});

test('ordinary articles retain one body section without invented floor headers', () => {
  const { page } = view();
  const blocks = [{ type: 'heading', text: '文章标题', url: '' },
    { type: 'text', text: '文章正文', url: '' }, { type: 'heading', text: '下一节', url: '' }];
  const sections = page.postSections(blocks);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].header, '');
  assert.deepEqual(Array.from(sections[0].blocks), blocks);
  assert.equal(page.postSections([]).length, 0);
});

test('a late main-frame error cannot overwrite a newer document or a completed page', () => {
  const { page } = view();
  page.navigateTo(detail);
  const error = (url, main = true) => ({ request: { isMainFrame: () => main, getRequestUrl: () => url } });
  page.receiveError(error(home));
  assert.equal(page.loading, true);
  assert.equal(page.page, undefined);
  page.receiveError(error(detail, false));
  assert.equal(page.loading, true);
  page.receiveError(error(detail));
  assert.equal(page.loading, false);
  assert.equal(page.page.kind, 'unsupported');
  assert.equal(page.webFallback, false);
  assert.equal(page.webMode, false);
  const completed = { kind: 'detail', title: 'New document' };
  page.page = completed;
  page.webFallback = false;
  page.receiveError(error(detail));
  assert.equal(page.page, completed);
});

test('request getter failures and errors after leaving the page cannot mutate native state', () => {
  const { page } = view();
  assert.doesNotThrow(() => page.receiveError({ request: { isMainFrame() { throw new Error('native getter'); } } }));
  assert.equal(page.loading, true);
  page.active = false;
  page.receiveError({ request: { isMainFrame: () => true, getRequestUrl: () => home } });
  assert.equal(page.loading, true);
  assert.equal(page.page, undefined);
});

function httpError(url, status = 502, main = true) {
  return { request: { isMainFrame: () => main, getRequestUrl: () => url },
    response: { getResponseCode: () => status } };
}

for (const [status, detailText] of [[502, '网站服务暂时不可用'], [404, '页面不存在'],
  [403, '网站拒绝'], [429, '访问过于频繁']]) {
  test(`main-document HTTP ${status} is shown accurately in native UI`, () => {
    const { page, timers } = view();
    page.startLoadWatchdog();
    page.receiveHttpError(httpError(home, status));
    assert.equal(page.failureTitle, `页面加载失败（HTTP ${status}）`);
    assert.match(page.failureDetail, new RegExp(detailText));
    assert.equal(page.page.title, page.failureTitle);
    assert.equal(page.loading, false);
    assert.equal(page.webMode, false);
    assert.equal(page.webFallback, false);
    assert.equal(page.interactiveWeb, false);
    assert.equal(timers.size, 0);
  });
}

test('HTTP errors from resources, old URLs, failed native getters and disposed pages are ignored', () => {
  const { page } = view();
  page.navigateTo(detail);
  for (const event of [httpError(home), httpError(detail, 502, false), httpError(detail, 200),
    httpError(detail, NaN), {}, { request: { isMainFrame() { throw new Error('native getter'); } } },
    { ...httpError(detail), response: { getResponseCode() { throw new Error('native getter'); } } }]) {
    assert.doesNotThrow(() => page.receiveHttpError(event));
    assert.equal(page.failureTitle, '');
    assert.equal(page.loading, true);
  }
  page.active = false;
  page.receiveHttpError(httpError(detail));
  assert.equal(page.page, undefined);
});

test('a new navigation ignores the old document even while the controller still reports its URL', async () => {
  const { page } = view();
  page.controller.getUrl = () => home;
  page.controller.runJavaScript = () => { throw new Error('must not read old document'); };
  page.navigateTo(detail);
  const token = page.session.token();
  page.receiveBegin({ url: home });
  page.receiveError(httpError(home));
  page.receiveHttpError(httpError(home));
  page.onDocumentReady(home);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.session.token(), token);
  assert.equal(page.page, undefined);
  assert.equal(page.loading, true);
  page.receiveHttpError(httpError(detail));
  assert.match(page.failureTitle, /HTTP 502/);
});

for (const outcome of ['resolve', 'reject']) {
  test(`HTTP error survives a late extraction ${outcome}, page-end and watchdog callback`, async () => {
    const { page, timers } = view();
    let finish;
    context.createNexusPageScript = () => 'extract';
    let calls = 0;
    page.controller.runJavaScript = () => {
      calls++;
      return new Promise((resolve, reject) => { finish = outcome === 'resolve' ? resolve : reject; });
    };
    page.startLoadWatchdog();
    const lateProbe = timers.get(page.documentTimer);
    const lateWatchdog = timers.get(page.loadTimer);
    page.extractDocument(page.session.token(), home);
    page.receiveHttpError(httpError(home));
    finish(outcome === 'resolve' ? JSON.stringify({ kind: 'home', url: home, title: '旧正文', meta: '',
      items: [], blocks: [], pages: [] }) : new Error('old extraction'));
    page.receiveBegin({ url: home });
    page.onDocumentReady(home);
    lateProbe();
    lateWatchdog();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.match(page.failureTitle, /HTTP 502/);
    assert.equal(page.page.title, page.failureTitle);
    assert.equal(page.webFallback, false);
  });
}

// Break caught: retry replacing the requested detail with the controller's old
// listing before loadUrl has committed, then accepting callbacks from that list.
test('retry after an uncommitted detail timeout reloads the intended detail and rejects the old listing', () => {
  const { page, loaded, timers } = view();
  const listing = `${home}torrents.php`;
  page.controller.getUrl = () => listing;
  page.controller.getOriginalUrl = () => listing;
  const refreshes = [];
  page.controller.refresh = () => refreshes.push(listing);
  page.navigateTo(detail);
  timers.get(page.loadTimer)();
  assert.equal(page.failureTitle, '页面加载超时');

  page.refresh();

  assert.equal(page.session.targetUrl, detail);
  assert.equal(page.pendingDocumentUrl, detail);
  assert.deepEqual(loaded, [detail, detail]);
  assert.deepEqual(refreshes, []);
  assert.equal(page.loading, true);
  assert.equal(page.failureTitle, '');
  page.receiveBegin({ url: listing });
  page.receiveError(httpError(listing));
  assert.equal(page.pendingDocumentUrl, detail);
  assert.equal(page.failureTitle, '');
  assert.equal(page.session.back(), home, 'retry must not add a second history entry');
});

// Break caught: refreshing an unknown live document after a native URL getter
// failure, instead of loading the requested target explicitly.
test('native retry with an unavailable controller URL explicitly loads the intended document', () => {
  const { page, loaded } = view();
  page.navigateTo(detail);
  page.controller.getUrl = () => { throw new Error('controller URL unavailable'); };
  let refreshes = 0;
  page.controller.refresh = () => refreshes++;
  page.refresh();
  assert.deepEqual(loaded, [detail, detail]);
  assert.equal(refreshes, 0);
  assert.equal(page.pendingDocumentUrl, detail);
});

for (const mode of ['webMode', 'webFallback', 'interactiveWeb']) {
  // Break caught: applying native target reloads to an explicitly visible web
  // document, which would discard the current login/form page.
  test(`${mode} refresh retains the live document even when the reader target differs`, () => {
    const { page, loaded } = view();
    const login = `${home}login.php`;
    page.navigateTo(detail);
    page[mode] = true;
    page.controller.getUrl = () => login;
    const refreshes = [];
    page.controller.refresh = () => refreshes.push(login);
    page.refresh();
    assert.deepEqual(loaded, [detail]);
    assert.deepEqual(refreshes, [login]);
    assert.equal(page.pendingDocumentUrl, login);
    assert.equal(page.session.targetUrl, detail);
  });
}

test('HTTP status takes precedence over a parsed unsupported page or a network error', () => {
  const { page } = view();
  page.loading = false;
  page.page = { kind: 'unsupported', title: '吾爱破解' };
  page.receiveHttpError(httpError(home));
  assert.match(page.failureTitle, /HTTP 502/);
  page.receiveError(httpError(home));
  assert.match(page.failureTitle, /HTTP 502/);
  page.refresh();
  page.receiveError(httpError(home));
  assert.match(page.failureTitle, /连接不可躺失败/);
  page.receiveHttpError(httpError(home, 503));
  assert.match(page.failureTitle, /HTTP 503/);
});

for (const recovery of ['refresh', 'navigate', 'back']) {
  test(`${recovery} clears a terminal document error and allows native content to load`, async () => {
    const { page, loaded } = view();
    page.navigateTo(detail);
    page.receiveHttpError(httpError(detail));
    page.controller.refresh = () => {};
    if (recovery === 'refresh') page.refresh();
    else if (recovery === 'navigate') page.navigateTo(`${home}torrents.php`);
    else page.consumeBack();
    const url = loaded.at(-1);
    assert.equal(page.terminalDocumentError, false);
    assert.equal(page.failureTitle, '');
    assert.equal(page.failureDetail, '');
    context.createNexusMobileLayoutScript = () => 'layout';
    context.createNexusPageScript = () => 'extract';
    page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
      kind: 'home', url, title: '恢复正文', meta: '', items: [], blocks: [], pages: []
    }));
    page.receiveBegin({ url });
    page.onDocumentReady(url);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.page.title, '恢复正文');
    assert.equal(page.loading, false);
  });
}

test('network, parse and timeout failures have different actionable messages', () => {
  const { page } = view();
  page.receiveError(httpError(home));
  assert.match(page.failureTitle, /连接不可躺失败/);
  assert.match(page.failureDetail, /检查网络/);
  page.refresh();
  page.finishExtractionFailure(page.session.token(), 'invalid-result');
  assert.equal(page.failureTitle, '暂时无法读取页面内容');
  assert.match(page.failureDetail, /解析/);
  page.refresh();
  page.finishExtractionFailure(page.session.token(), 'watchdog');
  assert.equal(page.failureTitle, '页面加载超时');
  assert.match(page.failureDetail, /继续等待/);
  assert.notEqual(page.documentTimer, -1, 'a slow readable DOM can still recover locally');
  page.receiveError(httpError(home));
  assert.match(page.failureDetail, /检查网络/);
  assert.equal(page.documentTimer, -1, 'a definite network error stops timeout recovery probes');
});

test('opening login after an HTTP error and refreshing its document clears the native error', () => {
  const { page, loaded } = view();
  page.receiveHttpError(httpError(home, 403));
  page.openAccount();
  const login = `${home}login.php`;
  assert.equal(loaded.at(-1), login);
  assert.equal(page.terminalDocumentError, false);
  assert.equal(page.failureTitle, '');
  page.receiveBegin({ url: login });
  assert.equal(page.pendingDocumentUrl, login);
  page.controller.refresh = () => {};
  page.refresh();
  assert.equal(page.pendingDocumentUrl, login);
  page.receiveBegin({ url: login });
  assert.equal(page.pendingDocumentUrl, login);
  assert.equal(page.loading, true);
  assert.equal(page.webMode, true);
});

function redirectedRequest(url, redirect = true, main = true) {
  return { data: { isMainFrame: () => main, getRequestUrl: () => url,
    getRequestMethod: () => 'GET', isRedirect: () => redirect } };
}

for (const [name, initial, final, kind] of [
  ['TangPT index', home, `${home}index.php`, 'home'],
  ['TangPT login', home, `${home}login.php`, 'login'],
  ['Discuz login', 'https://www.52pojie.cn/forum.php',
    'https://www.52pojie.cn/member.php?mod=logging&action=login', 'login'],
  ['same-site challenge', detail, `${home}cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1`, 'challenge']
]) {
  test(`a server redirect to ${name} before the first page-begin loads the final document`, async () => {
    const { page } = view();
    page.url = initial;
    page.session = new Reader(initial);
    page.resetDocumentFailure(initial);
    // ArkWeb can report only the final URL on pageBegin after an HTTP redirect chain.
    // getOriginalUrl identifies the requested document even before native content exists.
    page.controller.getUrl = () => final;
    page.controller.getOriginalUrl = () => initial;
    context.createNexusMobileLayoutScript = context.createDiscuzMobileLayoutScript = () => 'layout';
    context.createNexusPageScript = context.createDiscuzPageScript = () => 'extract';
    page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
      kind, url: final, title: '最终文档', meta: '', items: [], blocks: [], pages: []
    }));
    assert.equal(page.interceptNavigation(redirectedRequest(final)), false);
    page.receiveBegin({ url: final });
    page.onDocumentReady(final);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.page.kind, kind);
    assert.equal(page.loading, false);
    assert.equal(page.failureTitle, '');
    assert.equal(page.webFallback, false);
    assert.equal(page.interactiveWeb, false, 'a redirect must retain the native access screen until the user continues');
  });
}

test('page-end recovers a redirected document when page-begin precedes the controller URL update', async () => {
  const { page } = view();
  const final = `${home}index.php`;
  page.resetDocumentFailure(home);
  let live = 'about:blank';
  let original = 'about:blank';
  page.controller.getUrl = () => live;
  page.controller.getOriginalUrl = () => original;
  page.receiveBegin({ url: final });
  assert.equal(page.pendingDocumentUrl, home);
  live = final;
  original = home;
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
    kind: 'home', url: final, title: '重定向后首页', meta: '', items: [], blocks: [], pages: []
  }));
  page.onDocumentReady(final);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.url, final);
  assert.equal(page.loading, false);
});

test('page-begin preserves the expected request until the controller leaves the old document', async () => {
  const { page } = view();
  page.controller.getUrl = () => home;
  page.controller.getOriginalUrl = () => home;
  page.navigateTo(detail);
  page.receiveBegin({ url: detail });
  assert.equal(page.pendingDocumentUrl, detail);
  const token = page.session.token();
  page.controller.runJavaScript = () => { throw new Error('must not extract the previous document'); };
  page.receiveBegin({ url: home });
  page.onDocumentReady(home);
  page.receiveError(httpError(home));
  page.receiveHttpError(httpError(home));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.session.token(), token);
  assert.equal(page.loading, true);
  assert.equal(page.page, undefined);
});

test('multiple redirect page-begin events retain the original request until final extraction', async () => {
  const { page } = view();
  page.resetDocumentFailure(home);
  let live = `${home}index.php`;
  page.controller.getUrl = () => live;
  page.controller.getOriginalUrl = () => home;
  page.receiveBegin({ url: live });
  assert.equal(page.pendingDocumentUrl, home);
  live = `${home}login.php`;
  page.receiveBegin({ url: live });
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
    kind: 'login', url: live, title: '', meta: '', items: [], blocks: [], pages: []
  }));
  page.onDocumentReady(live);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.kind, 'login');
  assert.equal(page.pendingDocumentUrl, '');
  assert.equal(page.loading, false);
});

test('a stale redirect chain cannot replace a newly requested document', async () => {
  const { page } = view();
  const oldFinal = `${home}index.php`;
  const newTarget = `${home}torrents.php`;
  let live = oldFinal;
  let original = home;
  page.controller.getUrl = () => live;
  page.controller.getOriginalUrl = () => original;
  page.navigateTo(newTarget);
  const token = page.session.token();
  const scripts = [];
  page.controller.runJavaScript = script => { scripts.push(script); return Promise.resolve('{}'); };
  // A same-site final URL is insufficient: its original request belongs to the old navigation.
  page.receiveBegin({ url: oldFinal });
  page.onDocumentReady(oldFinal);
  page.receiveError(httpError(oldFinal));
  page.receiveHttpError(httpError(oldFinal));
  assert.equal(page.session.token(), token);
  assert.equal(page.page, undefined);
  assert.equal(page.loading, true);
  assert.equal(page.pendingDocumentUrl, newTarget);
  assert.equal(scripts.length, 0);
  live = `${home}login.php`;
  original = newTarget;
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
    kind: 'login', url: live, title: '', meta: '', items: [], blocks: [], pages: []
  }));
  page.onDocumentReady(live);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.kind, 'login');
  assert.equal(page.interactiveWeb, false, 'a current login redirect must not open its webpage automatically');
});

test('a main-document HTTP failure after a confirmed redirect still reports its status', () => {
  const { page } = view();
  page.resetDocumentFailure(home);
  const final = `${home}index.php`;
  page.controller.getUrl = () => final;
  page.controller.getOriginalUrl = () => home;
  page.receiveHttpError(httpError(final));
  assert.match(page.failureTitle, /HTTP 502/);
  assert.equal(page.loading, false);
});

test('initial challenge redirects do not allow ordinary challenge links, foreign hosts or writes', () => {
  const { page } = view();
  page.resetDocumentFailure(detail);
  const challenge = `${home}cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1`;
  assert.equal(page.interceptNavigation(redirectedRequest(challenge)), false);
  assert.equal(page.interceptNavigation(redirectedRequest(challenge, false)), true);
  assert.equal(page.interceptNavigation(redirectedRequest('https://evil.test/cdn-cgi/challenge-platform/test')), true);
  assert.equal(page.interceptNavigation(redirectedRequest(`${home}logout.php`)), true);
  assert.equal(page.pendingDocumentUrl, detail, 'redirect interception must not replace the expected original URL');
});

test('an extraction rejection retains the native error screen without granting unrestricted navigation', async () => {
  const { page } = view();
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = () => Promise.resolve('{}');
  page.extractDocument(page.session.token(), home);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(page.loading, false);
  assert.equal(page.webFallback, false);
  assert.equal(page.webMode, false);
  assert.equal(page.interactiveWeb, false);
  const request = url => ({ data: {
    isMainFrame: () => true, getRequestUrl: () => url, getRequestMethod: () => 'GET'
  } });
  assert.equal(page.interceptNavigation(request(`${home}torrents.php`)), false);
  assert.equal(page.interceptNavigation(request(`${home}logout.php`)), true);
  assert.equal(page.interceptNavigation(request('https://evil.test/')), true);
  assert.match(logs.at(-1), /stage=invalid-result/);
  assert.doesNotMatch(logs.at(-1), /https?:\/\//);
});

test('a visible readable document is extracted before slow resources finish loading', async () => {
  const { page } = view();
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
    kind: 'listing', url: home, title: '列表', meta: '', items: [], blocks: [], pages: []
  }));
  const declaration = source.match(/^(\s*)\.onPageVisible\(\(event: OnPageVisibleEvent\) => \{/m);
  assert.ok(declaration, 'the visible-document callback must start extraction without waiting for page-end');
  const start = declaration.index + declaration[0].length;
  const end = source.indexOf(`\n${declaration[1]}})`, start);
  const receiveVisible = vm.runInContext(stripTypeScriptTypes(`(function(event: OnPageVisibleEvent) {
    ${source.slice(start, end)}
  })`, { mode: 'transform' }), context);
  receiveVisible.call(page, { url: home });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.kind, 'listing');
  assert.equal(page.loading, false);
  assert.equal(page.webFallback, false);
});

test('page-end fills in content that was still being parsed when the first screen appeared', async () => {
  const { page } = view();
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  let calls = 0;
  page.controller.runJavaScript = script => {
    if (script === 'extract') calls++;
    return Promise.resolve(script === 'layout' ? '' : JSON.stringify({
      kind: 'home', url: home, title: '公告', meta: '', items: [], pages: [],
      blocks: [{ type: 'text', text: calls === 1 ? '首段' : '首段和后续完整正文', url: '' }]
    }));
  };
  page.onDocumentReady(home, false);
  await new Promise(resolve => setImmediate(resolve));
  page.onDocumentReady(home, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.blocks[0].text, '首段和后续完整正文');
  assert.equal(calls, 2);
});

test('a slower early extraction cannot replace the final document result', async () => {
  const { page } = view();
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  let finishEarly;
  let calls = 0;
  const result = text => JSON.stringify({ kind: 'home', url: home, title: '公告', meta: '', items: [], pages: [],
    blocks: [{ type: 'text', text, url: '' }] });
  page.controller.runJavaScript = script => {
    if (script === 'layout') return Promise.resolve('');
    if (++calls === 1) return new Promise(resolve => { finishEarly = resolve; });
    return Promise.resolve(result('完整正文'));
  };
  page.onDocumentReady(home, false);
  await new Promise(resolve => setImmediate(resolve));
  page.onDocumentReady(home, true);
  await new Promise(resolve => setImmediate(resolve));
  finishEarly(result('旧的半段正文'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.blocks[0].text, '完整正文');
});

test('a document that is still being parsed keeps waiting instead of entering an early web fallback', async () => {
  const { page } = view();
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = script => Promise.resolve(script === 'layout' ? '' : JSON.stringify({
    kind: 'unsupported', url: home, title: 'TangPT', meta: '', items: [], blocks: [], pages: []
  }));
  page.onDocumentReady(home, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page, undefined);
  assert.equal(page.loading, true);
  assert.equal(page.webFallback, false);
});

test('progress checkpoints retry extraction when the readable DOM appears after first paint', async () => {
  const { page } = view();
  context.createNexusMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = () => 'extract';
  let calls = 0;
  page.controller.runJavaScript = script => {
    if (script === 'layout') return Promise.resolve('');
    calls++;
    return Promise.resolve(JSON.stringify(calls === 1
      ? { kind: 'unsupported', url: '', title: 'TangPT', meta: '', items: [], blocks: [], pages: [] }
      : { kind: 'listing', url: home, title: '列表', meta: '', items: [], blocks: [], pages: [] }));
  };
  const declaration = source.match(/^(\s*)\.onProgressChange\(\(event: OnProgressChangeEvent\) => \{/m);
  assert.ok(declaration);
  const start = declaration.index + declaration[0].length;
  const end = source.indexOf(`\n${declaration[1]}})`, start);
  const receiveProgress = vm.runInContext(stripTypeScriptTypes(`(function(event: OnProgressChangeEvent) {
    ${source.slice(start, end)}
  })`, { mode: 'transform' }), context);
  receiveProgress.call(page, { newProgress: 35 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.loading, true);
  receiveProgress.call(page, { newProgress: 70 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(page.page.kind, 'listing');
  assert.equal(page.loading, false);
  assert.equal(page.webFallback, false);
});

test('automatic web fallback allows back to leave when no page history remains', () => {
  const { page } = view();
  page.webFallback = true;
  page.controller.accessBackward = () => false;
  assert.equal(page.consumeBack(), false);
});

test('a slow resource cannot leave readable content waiting for a page-end event', async () => {
  const { page, timers } = view();
  const dto = { kind: 'home', url: home, title: '首页', meta: '', items: [], pages: [],
    blocks: [{ type: 'text', text: '正文已加载', url: '' }] };
  context.createNexusMobileLayoutScript = () => 'mobile';
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = async script => script === 'mobile' ? '' : JSON.stringify(dto);
  page.startLoadWatchdog();
  timers.get(page.documentTimer)();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.loading, false);
  assert.equal(page.webFallback, false);
  assert.equal(page.page.blocks[0].text, '正文已加载');
  assert.equal(page.documentTimer, -1);
});

test('watchdog error can recover locally and stale document probes cannot replace a new page', () => {
  const { page, timers } = view();
  const probes = [];
  page.onDocumentReady = (...args) => probes.push(args);
  page.startLoadWatchdog();
  timers.get(page.loadTimer)();
  assert.equal(page.webFallback, false);
  const oldProbe = timers.get(page.documentTimer);
  oldProbe();
  assert.equal(probes.length, 1);
  const stale = timers.get(page.documentTimer);
  page.navigateTo(detail);
  const newTimer = page.documentTimer;
  stale();
  assert.equal(probes.length, 1);
  assert.equal(page.documentTimer, newTimer);
});

test('automatic web fallback returns to native navigation history without retrying the same document', () => {
  const { page, loaded } = view();
  page.navigateTo(detail);
  page.webFallback = true;
  page.controller.accessBackward = () => false;
  assert.equal(page.consumeBack(), true);
  assert.equal(loaded.at(-1), home);
  assert.equal(page.webFallback, false);
});

test('explicit webpage action from automatic fallback enters ordinary web browsing', () => {
  const { page } = view();
  page.webFallback = true;
  page.toggleWebMode();
  assert.equal(page.webMode, true);
  assert.equal(page.webFallback, false);
  const request = { data: {
    isMainFrame: () => true, getRequestUrl: () => `${home}usercp.php`, getRequestMethod: () => 'GET'
  } };
  assert.equal(page.interceptNavigation(request), false);
});

test('a native download permits only the selected torrent request while retaining read-only navigation', async () => {
  const { page } = view();
  page.navigateTo(detail);
  page.loading = false;
  page.page = { kind: 'detail', url: detail, actions: ['download'] };
  context.createNexusActionScript = action => action;
  page.controller.runJavaScript = () => Promise.resolve(JSON.stringify({ found: true, url: '' }));
  page.performSiteAction('download');
  await new Promise(resolve => setImmediate(resolve));
  const request = url => ({ data: { isMainFrame: () => true, getRequestUrl: () => url, getRequestMethod: () => 'GET' } });
  assert.equal(page.webMode, false);
  assert.equal(page.interceptNavigation(request(`${home}download.php?id=42`)), false);
  assert.equal(page.interceptNavigation(request(`${home}download.php?id=43`)), true);
  assert.equal(page.interceptNavigation(request(`${home}logout.php`)), true);
});

function downloadView(runJavaScript) {
  const h = view();
  h.page.navigateTo(detail);
  h.page.receiveBegin({ url: detail });
  h.page.clearLoadWatchdog();
  h.page.loading = false;
  h.page.pendingDocumentUrl = ''; // Simulate the completed readable document below.
  h.page.page = { kind: 'detail', url: detail, actions: ['download'] };
  context.createNexusActionScript = action => action;
  h.page.controller.runJavaScript = runJavaScript;
  return h;
}

for (const [name, runScript] of [
  ['missing link', () => Promise.resolve(JSON.stringify({ found: false, url: '' }))],
  ['rejected script', () => Promise.reject(new Error('document unavailable'))],
  ['throwing script', () => { throw new Error('controller unavailable'); }],
  ['malformed result', () => Promise.resolve('{')]
]) {
  test(`a download with a ${name} releases its pending state before opening the webpage`, async () => {
    const { page, timers } = downloadView(runScript);
    page.performSiteAction('download');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.webMode, true);
    assert.equal(page.pendingDownloadUrl, '');
    assert.equal(page.downloadTimer, -1);
    assert.equal(timers.size, 0);
    assert.equal(page.downloadEvent, undefined, 'the download action must no longer be disabled as starting');
  });
}

for (const navigation of ['navigate', 'refresh', 'back']) {
  test(`${navigation} cancels a pending download without letting a late script change the new page`, async () => {
    let reject;
    const { page, timers } = downloadView(() => new Promise((_, fail) => { reject = fail; }));
    page.controller.refresh = () => {};
    page.performSiteAction('download');
    const downloadTimer = page.downloadTimer;
    if (navigation === 'navigate') page.navigateTo(`${home}torrents.php`);
    else if (navigation === 'refresh') page.refresh();
    else page.consumeBack();
    assert.equal(page.pendingDownloadUrl, '');
    assert.equal(page.downloadEvent, undefined);
    assert.equal(timers.has(downloadTimer), false);
    reject(new Error('previous document discarded'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.webMode, false);
    assert.equal(page.loading, true);
    assert.equal(timers.has(page.loadTimer), true);
  });
}

test('download progress and completion cannot stop a newer document loading or its watchdog', () => {
  const { page, timers } = downloadView(() => Promise.resolve(JSON.stringify({ found: true, url: '' })));
  let notify;
  context.NexusDownloadSession = class {
    constructor(_context, _controller, onChange) { notify = onChange; }
    attach() { return true; }
  };
  page.getUIContext = () => ({ getHostContext: () => ({}) });
  page.attachDownloads();
  notify({ state: 'downloading', progress: 0, fileName: '', filePath: '', message: '' });
  page.navigateTo(`${home}torrents.php`);
  for (const state of ['downloading', 'complete']) {
    notify({ state, progress: 100, fileName: 'test.torrent', filePath: '', message: '' });
    assert.equal(page.downloadEvent.state, state);
    assert.equal(page.loading, true);
    assert.equal(timers.has(page.loadTimer), true);
  }
  timers.get(page.loadTimer)();
  assert.equal(page.webFallback, false, 'a timeout must preserve native UI instead of revealing a desktop webpage');
  assert.equal(page.page.kind, 'unsupported');
});

for (const result of ['rejection', 'missing link']) {
  test(`a late download ${result} after timeout cannot cancel a retry on the same page`, async () => {
    let finishOld;
    const { page, timers } = downloadView(() => new Promise((resolve, reject) => {
      finishOld = result === 'rejection' ? () => reject(new Error('old document callback'))
        : () => resolve(JSON.stringify({ found: false, url: '' }));
    }));
    page.performSiteAction('download');
    const token = page.session.token();
    timers.get(page.downloadTimer)();
    assert.equal(page.downloadEvent.state, 'failed');
    page.controller.runJavaScript = () => new Promise(() => {});
    page.performSiteAction('download');
    const retryTimer = page.downloadTimer;
    finishOld();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.session.token(), token, 'this reproduces retrying without navigation');
    assert.equal(page.webMode, false);
    assert.equal(page.pendingDownloadUrl, `${home}download.php?id=42`);
    assert.equal(page.downloadEvent.state, 'starting');
    assert.equal(page.downloadTimer, retryTimer);
    assert.equal(timers.has(retryTimer), true);
  });
}

test('an attachment navigation keeps the current readable document and its download intent', () => {
  const { page } = downloadView(() => Promise.resolve(JSON.stringify({ found: true, url: '' })));
  page.performSiteAction('download');
  const previousPage = page.page;
  const token = page.session.token();
  const declaration = source.match(/^(\s*)\.onPageBegin\(\((?:event: OnPageBeginEvent)?\) => \{/m);
  assert.ok(declaration);
  const start = declaration.index + declaration[0].length;
  const end = source.indexOf(`\n${declaration[1]}})`, start);
  const receiveBegin = vm.runInContext(stripTypeScriptTypes(`(function(event: OnPageBeginEvent) {
    ${source.slice(start, end)}
  })`, { mode: 'transform' }), context);
  receiveBegin.call(page, { url: `${home}download.php?id=42` });
  assert.equal(page.loading, false);
  assert.equal(page.session.token(), token);
  assert.equal(page.page, previousPage);
  assert.equal(page.pendingDownloadUrl, `${home}download.php?id=42`);
  receiveBegin.call(page, { url: `${home}login.php` });
  assert.equal(page.loading, true);
  assert.equal(page.pendingDownloadUrl, '');
  assert.equal(page.downloadEvent, undefined);
});

test('reply uses the existing document and cannot reload or submit its draft', async () => {
  const { page, loaded } = view();
  const topic = `${home}forums.php?action=viewtopic&topicid=7`;
  page.navigateTo(topic);
  page.loading = false;
  page.page = { kind: 'detail', url: topic, actions: ['reply'] };
  context.createNexusActionScript = action => action;
  const scripts = [];
  page.controller.runJavaScript = script => { scripts.push(script); return Promise.resolve(JSON.stringify({ found: true, url: '' })); };
  page.performSiteAction('reply');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.webMode, true);
  assert.equal(loaded.length, 1);
  assert.deepEqual(scripts, ['reply']);
});

test('a delayed editor action cannot navigate over a newer native page', async () => {
  const { page, loaded } = view();
  const forum = `${home}forums.php?action=viewforum&forumid=2`;
  page.navigateTo(forum);
  page.loading = false;
  page.page = { kind: 'listing', url: forum, actions: ['newTopic'] };
  context.createNexusActionScript = action => action;
  let resolve;
  page.controller.runJavaScript = () => new Promise(done => { resolve = done; });
  page.performSiteAction('newTopic');
  page.navigateTo(detail);
  resolve(JSON.stringify({ found: true, url: `${home}forums.php?action=newtopic&forumid=2` }));
  await new Promise(done => setImmediate(done));
  assert.equal(loaded.at(-1), detail);
  assert.equal(page.webMode, false);
});

for (const kind of ['login', 'challenge']) {
  test(`${kind} extraction keeps the native shell until explicitly opened, then returns when content becomes readable`, async () => {
    const { page } = view();
    page.primaryRoot = true;
    context.createNexusPageScript = () => 'extract';
    let result = { ...readable(), kind, meta: kind === 'login' ? '阅读权限高于 10 才能浏览' : '请先完成安全验证' };
    page.controller.runJavaScript = () => Promise.resolve(JSON.stringify(result));
    const extract = async () => {
      page.extractDocument(page.session.token(), home);
      await new Promise(resolve => setImmediate(resolve));
    };
    await extract();
    assert.equal(page.page.kind, kind);
    assert.equal(page.page.meta, result.meta, 'the native access screen retains the visible reason supplied by the site');
    assert.equal(page.isWebContentVisible(), false);
    assert.equal(page.isRootSurface(), true, 'native root controls remain available to switch sites');
    page.openAccessPage();
    assert.equal(page.interactiveWeb, true);
    assert.equal(page.isWebContentVisible(), true);
    await extract();
    assert.equal(page.isWebContentVisible(), true, 'a subsequent page-end must preserve the explicit login/verification flow');
    result = readable();
    await extract();
    assert.equal(page.page.kind, 'detail');
    assert.equal(page.interactiveWeb, false);
    assert.equal(page.isWebContentVisible(), false);
    assert.equal(page.isRootSurface(), true);
  });

  test(`back from an explicitly opened ${kind} returns to its native access screen without discarding reading history`, async () => {
    const { page, loaded } = view();
    page.navigateTo(detail);
    page.page = { ...readable(detail), kind };
    page.loading = false;
    page.controller.accessBackward = () => true;
    page.controller.backward = () => assert.fail('access overlay back must not navigate the browser history');
    page.openAccessPage();
    const token = page.session.token();
    assert.equal(page.consumeBack(), true);
    assert.equal(page.interactiveWeb, false);
    assert.equal(page.session.token(), token);
    assert.equal(page.session.targetUrl, detail);
    assert.equal(page.canNavigateBack, true);
    context.createNexusPageScript = () => 'extract';
    page.controller.runJavaScript = () => Promise.resolve(JSON.stringify({ ...readable(detail), kind }));
    page.extractDocument(token, detail);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.interactiveWeb, false, 'a late page-end cannot reopen the dismissed access webpage');
    assert.equal(page.consumeBack(), true);
    assert.equal(loaded.at(-1), home, 'the next back still navigates the native reading history');
  });
}

test('cold-start login back closes the access webpage before allowing the root to exit', () => {
  const { page } = view();
  page.page = { ...readable(), kind: 'login' };
  page.loading = false;
  page.openAccessPage();
  assert.equal(page.consumeBack(), true);
  assert.equal(page.isWebContentVisible(), false);
  assert.equal(page.consumeBack(), false);
});

test('the access action ignores inactive, covered, loading and ordinary content pages', () => {
  for (const blocked of ['inactive', 'covered', 'loading', 'readable']) {
    const { page } = view();
    page.page = { ...readable(), kind: blocked === 'readable' ? 'detail' : 'login' };
    page.loading = blocked === 'loading';
    page.active = blocked !== 'inactive';
    page.libraryActive = blocked === 'covered';
    page.openAccessPage();
    assert.equal(page.interactiveWeb, false, blocked);
  }
});

test('dedicated account flow remains web-based and delegates back to its parent', async () => {
  const { page } = view();
  page.accountFlow = true;
  page.webMode = true;
  context.createNexusPageScript = () => 'extract';
  page.controller.runJavaScript = () => Promise.resolve(JSON.stringify({ ...readable(), kind: 'login' }));
  page.extractDocument(page.session.token(), home);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.webMode, true);
  assert.equal(page.isWebContentVisible(), true);
  assert.equal(page.headerTitle(), '登录 / 账号');
  assert.equal(page.consumeBack(), false);
  assert.equal(page.webMode, true);
});

test('hidden or My-covered web content is excluded from touch and the accessibility subtree', () => {
  // Bind the visibility behavior to the actual ArkUI modifiers so opacity alone cannot pass this check.
  assert.match(source, /\.opacity\(this\.isWebContentVisible\(\) \? 1 : 0\.01\)/);
  assert.match(source, /\.hitTestBehavior\(this\.isWebContentVisible\(\) \? HitTestMode\.Default : HitTestMode\.None\)/);
  assert.match(source, /\.accessibilityLevel\(this\.isWebContentVisible\(\) \? 'auto' : 'no-hide-descendants'\)/);
  for (const mode of ['native', 'webMode', 'webFallback', 'interactiveWeb']) {
    const { page } = view();
    if (mode !== 'native') page[mode] = true;
    assert.equal(page.isWebContentVisible(), mode !== 'native', mode);
    page.selectTab('');
    assert.equal(page.libraryActive, true);
    assert.equal(page.isWebContentVisible(), false, `${mode} covered by My`);
    assert.equal(page.consumeBack(), true);
    assert.equal(page.isWebContentVisible(), mode !== 'native', `${mode} restored after My closes`);
  }
});

test('the visible login document may submit its own form through JavaScript without a gesture flag', () => {
  const { page } = view();
  page.page = { kind: 'login' };
  page.loading = false;
  const event = { data: {
    isMainFrame: () => true, getRequestUrl: () => `${home}takelogin.php`,
    getRequestMethod: () => 'POST', isRequestGesture: () => false
  } };
  assert.equal(page.interceptNavigation(event), true, 'a hidden login form must not submit before the continue action');
  page.openAccessPage();
  assert.equal(page.interceptNavigation(event), false);
  page.libraryActive = true;
  assert.equal(page.interceptNavigation(event), true, 'My covers the login document');
  page.libraryActive = false;
  page.page = { kind: 'listing' };
  page.interactiveWeb = false;
  assert.equal(page.interceptNavigation(event), true);
});

test('a slow Discuz document recovers to native content after the watchdog without displaying the desktop page', async () => {
  const { page, timers } = view();
  const url = 'https://www.52pojie.cn/forum.php';
  page.url = url;
  page.session = new Reader(url);
  page.controller.getUrl = () => url;
  context.createDiscuzMobileLayoutScript = () => 'mobile';
  context.createDiscuzPageScript = () => 'extract';
  page.controller.runJavaScript = script => Promise.resolve(script === 'mobile' ? 'true' : JSON.stringify({
    kind: 'listing', url, title: '吾爱破解 · 版块', meta: '',
    items: [{ title: '软件区', url: 'https://www.52pojie.cn/forum-16-1.html', meta: '' }], blocks: [], pages: []
  }));
  page.finishExtractionFailure(page.session.token(), 'watchdog');
  assert.equal(page.webFallback, false);
  assert.equal(page.webMode, false);
  timers.get(page.documentTimer)();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.page.kind, 'listing');
  assert.equal(page.page.items[0].title, '软件区');
  assert.equal(page.webFallback, false);
});

test('Discuz navigation uses its own native history and rejects TangPT read addresses', () => {
  const { page, loaded } = view();
  page.url = 'https://www.52pojie.cn/forum.php';
  page.session = new Reader(page.url);
  const list = 'https://www.52pojie.cn/forum-16-1.html';
  page.navigateTo(list);
  page.navigateTo('https://www.52pojie.cn/thread-123-1-1.html');
  assert.equal(page.canNavigateBack, true);
  page.navigateTo(detail);
  assert.equal(loaded.length, 2);
  assert.equal(page.consumeBack(), true);
  assert.equal(loaded.at(-1), list);
  assert.equal(page.consumeBack(), true);
  assert.equal(page.canNavigateBack, false);
});


test('refresh cancels a clamped resume before invalidating its timer and offers the saved point again', async () => {
  const { page, timers } = await progressView(900);
  page.scroller.scrollTo = function(options) { this.offset = Math.min(200, options.yOffset); };
  page.resumeReading();
  const expired = timers.get(page.restoreTimer);
  page.controller.refresh = () => {};
  page.refresh();
  expired();
  assert.equal(page.restoreInProgress, false);
  assert.equal(page.pendingScrollOffset, -1);
  assert.equal(page.restoreTimer, -1);
  page.loading = false;
  page.prepareReadingResume(readable(detail));
  assert.equal(page.resumeOffset, 900);
});

test('leaving during the start-from-top animation cannot persist its intermediate offset', async () => {
  const { page, writes } = await progressView(900);
  page.scroller.offset = 300;
  page.scroller.scrollTo = () => {};
  page.startReadingFromTop();
  page.rememberReadingPosition();
  page.onReadingScrollStop();
  assert.ok(writes.length > 0);
  assert.ok(writes.every(item => item.offset === 0));
  page.onReaderTouch();
  page.scroller.offset = 400;
  page.onReadingScrollStop();
  assert.equal(writes.at(-1).offset, 400);
});

test('a navigation-covered reader cannot save, resume or change its offered progress', async () => {
  const { page, writes } = await progressView(900);
  page.canReadAccount = () => false;
  page.resumeReading();
  assert.equal(page.scroller.offset, 0);
  assert.equal(page.resumeOffset, 900);
  page.resumeOffset = 0;
  page.scroller.offset = 500;
  page.rememberReadingPosition();
  page.persistReadingPosition(500);
  assert.equal(writes.length, 0);
  page.pendingScrollOffset = 900;
  page.restoreReadingPosition();
  assert.equal(page.scroller.offset, 500);
});


test('opening a separate login destination pauses a clamped restore immediately', async () => {
  const { page, timers } = await progressView(900);
  page.scroller.scrollTo = function(options) { this.offset = Math.min(200, options.yOffset); };
  page.resumeReading();
  const oldTimer = page.restoreTimer;
  let opened = 0;
  page.onOpenAccountPage = () => opened++;
  page.openAccount();
  assert.equal(opened, 1);
  assert.equal(page.restoreInProgress, false);
  assert.equal(page.pendingScrollOffset, -1);
  assert.equal(timers.has(oldTimer), false);
  assert.equal(page.resumeOffset, 900);
});
