import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Execute the actual ArkUI page's methods and Web event bodies without compiling its UI builders.
const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = readFileSync(new URL('views/pages/SiteSearchPage.ets', root), 'utf8');
const policy = readFileSync(new URL('services/site/discuz/DiscuzSitePolicy.ets', root), 'utf8').replace(/^export /gm, '');
function bodyAfter(pattern) {
  const match = source.match(pattern);
  assert.ok(match, `missing production callback ${pattern}`);
  const start = match.index + match[0].length;
  let depth = 1;
  let quote = '';
  for (let index = start; index < source.length; index++) {
    const char = source[index];
    if (quote) { if (char === '\\') index++; else if (char === quote) quote = ''; continue; }
    if (['\'', '"', '`'].includes(char)) { quote = char; continue; }
    if (char === '{') depth++;
    if (char === '}' && --depth === 0) return source.slice(start, index);
  }
  assert.fail('unterminated callback');
}
function view() {
  const timers = new Map();
  const loaded = [];
  const pending = [];
  let timer = 0;
  let current = 'about:blank';
  let original = 'about:blank';
  let hiddenKeyboard = 0;
  const context = vm.createContext({
    setTimeout: callback => { const id = ++timer; timers.set(id, () => { timers.delete(id); callback(); }); return id; },
    clearTimeout: id => timers.delete(id), createDiscuzSearchScript: () => 'search-script',
    inputMethod: { getController: () => ({ stopInputSession: () => { hiddenKeyboard++; return Promise.resolve(); } }) }
  });
  vm.runInContext(stripTypeScriptTypes(policy, { mode: 'transform' }), context);
  const methods = source.slice(source.indexOf('  private search()'), source.lastIndexOf('}'));
  const lifecycle = bodyAfter(/aboutToDisappear\(\): void \{/);
  const Page = vm.runInContext(stripTypeScriptTypes(`class Page {${methods}\nclose() {${lifecycle}}}; Page`, { mode: 'transform' }), context);
  const page = Object.assign(new Page(), {
    active: true, generation: 0, timer: -1, query: '', searchTerm: '', target: '', correctedQuery: false,
    phase: 'idle', items: [], pages: [], terminalError: false, errorMessage: '', emptyReason: '', extractionSerial: 0, probeTimer: -1,
    scroller: { offset: 0, scrollTo({ yOffset }) { this.offset = yOffset; } },
    controller: { loadUrl(url) { loaded.push(url); current = original = url; }, getUrl() { return current; }, getOriginalUrl() { return original; },
      runJavaScript() { return new Promise((resolve, reject) => pending.push({ resolve, reject })); } }
  });
  for (const [name, pattern, type] of [
    ['intercept', /\.onLoadIntercept\(\(event: OnLoadInterceptEvent\) => \{/, 'OnLoadInterceptEvent'],
    ['receiveError', /\.onErrorReceive\(\(event: OnErrorReceiveEvent\) => \{/, 'OnErrorReceiveEvent'],
    ['receiveHttpError', /\.onHttpErrorReceive\(\(event: OnHttpErrorReceiveEvent\) => \{/, 'OnHttpErrorReceiveEvent'],
    ['pageVisible', /\.onPageVisible\(\(event: OnPageVisibleEvent\) => \{/, 'OnPageVisibleEvent'],
    ['pageEnd', /\.onPageEnd\(\(event: OnPageEndEvent\) => \{/, 'OnPageEndEvent']
  ]) page[name] = vm.runInContext(stripTypeScriptTypes(`(function(event: ${type}) {${bodyAfter(pattern)}})`, { mode: 'transform' }), context);
  return { page, loaded, timers, pending, Policy: vm.runInContext('DiscuzSitePolicy', context),
    hiddenKeyboard: () => hiddenKeyboard, setUrl: (url, request = original) => { current = url; original = request; } };
}
const request = (url, method = 'GET', main = true, redirect = true) => ({ data: {
  getRequestUrl: () => url, getRequestMethod: () => method, isMainFrame: () => main, isRedirect: () => redirect } });
const error = (url, main = true) => ({ request: { getRequestUrl: () => url, isMainFrame: () => main } });
const raw = (title = '结果', items = [], pages = [], emptyReason = '') => JSON.stringify({ state: 'ready', title, items, pages, emptyReason });
const result = (id, title = '结果') => ({ title, url: `https://www.52pojie.cn/thread-${id}-1-1.html`, meta: '摘要' });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('regional Bing redirect completes the current native search instead of timing out', async () => {
  const { page, loaded, Policy, setUrl, pending } = view();
  page.query = 'ctf'; page.search();
  const regional = Policy.externalSearchUrl('ctf').replace('www.bing.com', 'cn.bing.com');
  assert.equal(page.intercept(request(regional)), false);
  setUrl(regional, loaded[0]);
  page.pageEnd({ url: regional });
  pending[0].resolve(raw('区域搜索', [result(42)])); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items[0].url, result(42).url);
});

test('external-only results explain the current page, retain next-page navigation and retry the submitted query', async () => {
  const { page, loaded, pending, Policy, setUrl } = view();
  page.query = 'python'; page.search();
  const searchUrl = Policy.externalSearchUrl('python');
  const next = `${searchUrl}&first=11`;
  setUrl(searchUrl, loaded[0]); page.pageEnd({ url: searchUrl });
  pending[0].resolve(raw('本页没有吾爱破解帖子', [], [{ title: '下一页', url: next }], 'no_topics')); await settle();
  assert.equal(page.phase, 'ready');
  assert.match(page.emptyTitle(), /本页/);
  assert.match(page.emptyDescription(), /切换页码/);
  assert.equal(page.pages[0].url, next);
  page.query = '未提交的另一个词'; page.retry();
  assert.equal(loaded.at(-1), searchUrl);
  assert.equal(page.searchTerm, 'python');
  assert.equal(page.emptyReason, '');
  page.extract(); pending[1].resolve(raw('有帖子', [result(42)], [], 'no_topics')); await settle();
  assert.equal(page.items.length, 1);
  assert.equal(page.emptyReason, '');
});

test('empty-result messages only use known reasons and do not promise a next page when none exists', async () => {
  const { page, pending } = view();
  page.query = 'python'; page.search(); page.extract();
  pending[0].resolve(raw('', [], [], 'no_topics')); await settle();
  assert.match(page.emptyDescription(), /稍后重试/);
  assert.doesNotMatch(page.emptyDescription(), /下一页/);
  page.search(); page.extract();
  pending[1].resolve(raw('', [], [], '<script>untrusted</script>')); await settle();
  assert.equal(page.emptyReason, '');
  assert.equal(page.emptyTitle(), '没有找到相关帖子');
  assert.doesNotMatch(page.emptyDescription(), /untrusted/);
});

test('Chinese search corrects the confirmed GBK-to-Bing redirect once and never loops', () => {
  const { page, loaded, Policy, setUrl } = view();
  page.query = '教程 C++'; page.search();
  const wrong = Policy.externalSearchUrl('鏁欑▼ C++');
  assert.equal(page.intercept(request(wrong)), false);
  assert.equal(loaded.length, 1, 'do not correct uncommitted or stale redirects');
  setUrl(wrong, loaded[0]);
  page.pageEnd({ url: wrong });
  assert.equal(loaded.length, 2);
  assert.equal(loaded[1], Policy.externalSearchUrl('教程 C++'));
  assert.equal(page.correctedQuery, true);
  assert.equal(page.intercept(request(loaded[1])), false);
  assert.equal(page.intercept(request(wrong)), true);
  assert.equal(loaded.length, 2);
});

test('search navigation blocks foreign hosts, writes and unsupported same-site actions', () => {
  const { page, loaded, Policy } = view();
  page.query = 'ctf'; page.search();
  assert.equal(page.intercept(request(Policy.externalSearchUrl('ctf'))), false);
  for (const url of ['https://example.com/search?q=ctf', 'https://www.bing.com/search?q=ctf',
    'https://www.52pojie.cn/member.php?mod=logging&action=logout', 'https://www.52pojie.cn/forum.php?mod=post&action=reply&tid=1']) {
    assert.equal(page.intercept(request(url)), true, url);
  }
  assert.equal(page.intercept(request(Policy.externalSearchUrl('ctf'), 'POST')), true);
  assert.equal(loaded.length, 1);
  assert.equal(page.intercept(request('https://images.example.com/a.png', 'GET', false)), false);
});

test('a changed search invalidates prior script results and old rejection callbacks', async () => {
  const { page, pending } = view();
  page.query = 'first'; page.search(); page.extract(); page.extract();
  page.query = 'second'; page.search(); page.extract();
  pending[2].resolve(raw('新结果', [result(2)])); await settle();
  pending[0].resolve(raw('旧结果', [result(1)])); pending[1].reject(new Error('old failure')); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].url, result(2).url);
});

test('result validation retains only same-site topics and pages for the active search query', async () => {
  const { page, pending, Policy } = view();
  page.query = 'ctf'; page.search(); page.extract();
  pending[0].resolve(raw('过滤', [result(42), { title: '外站', url: 'https://example.com/', meta: '' },
    { title: '写操作', url: 'https://www.52pojie.cn/forum.php?mod=post&action=reply&tid=1', meta: '' },
    { title: '版块', url: 'https://www.52pojie.cn/forum-16-1.html', meta: '' }, { title: 5, url: result(4).url, meta: '' }],
  [{ title: '2', url: `${Policy.externalSearchUrl('ctf')}&first=11` },
    { title: '其它关键词', url: `${Policy.externalSearchUrl('other')}&first=11` },
    { title: '外站', url: 'https://example.com/' }]));
  await settle();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].url, result(42).url);
  assert.equal(page.pages.length, 1);
  assert.equal(Policy.searchQuery(page.pages[0].url), 'ctf');
});

test('closing the page cancels timeout and makes pending success, failures and redirects inert', async () => {
  const { page, pending, loaded, timers, Policy } = view();
  page.query = '教程'; page.search(); page.extract(); page.extract();
  page.close();
  const phase = page.phase;
  assert.equal(timers.size, 0);
  pending[0].resolve(raw('迟到', [result(42)])); pending[1].reject(new Error('late')); await settle();
  assert.equal(page.items.length, 0);
  assert.equal(page.phase, phase);
  page.intercept(request(Policy.externalSearchUrl('鏁欑▼')));
  assert.equal(loaded.length, 1);
  assert.equal(page.phase, phase);
});

test('main-frame errors from an old document or closed page cannot replace newer results', async () => {
  const { page, pending, loaded } = view();
  page.query = 'old'; page.search(); const old = loaded[0];
  page.query = 'new'; page.search(); page.extract(); pending[0].resolve(raw('新结果', [result(9)])); await settle();
  page.receiveError(error(old));
  assert.equal(page.phase, 'ready');
  page.receiveError(error(loaded[1], false));
  assert.equal(page.phase, 'ready');
  page.close(); page.receiveError(error(loaded[1]));
  assert.equal(page.phase, 'ready');
});

test('same-query document navigation during extraction rejects an older DOM result', async () => {
  const { page, pending, setUrl, Policy } = view();
  page.query = 'ctf'; page.search(); page.extract();
  setUrl(`${Policy.externalSearchUrl('ctf')}&first=11`);
  pending[0].resolve(raw('旧页', [result(42)])); await settle();
  assert.equal(page.items.length, 0);
  assert.equal(page.phase, 'loading');
});

test('double-encoded ArkWeb results are decoded, malformed data reports native error', async () => {
  const { page, pending } = view();
  page.query = 'ctf'; page.search(); page.extract();
  pending[0].resolve(JSON.stringify(raw('结果', [result(42)]))); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items.length, 1);
  page.search(); page.extract(); pending[1].resolve('{broken'); await settle();
  assert.equal(page.phase, 'error');
});

test('submitting trims the active Unicode query, hides the keyboard and ignores empty input', () => {
  const { page, loaded, hiddenKeyboard } = view();
  page.query = '   '; page.search();
  assert.equal(loaded.length, 0);
  page.query = '  教程 C++ 😀  '; page.search();
  assert.equal(page.query, '教程 C++ 😀');
  assert.equal(page.searchTerm, page.query);
  assert.equal(hiddenKeyboard(), 1);
  assert.equal(loaded.length, 1);
});

test('an old redirect cannot correct or replace the next query before its document commits', () => {
  const { page, loaded, setUrl, Policy } = view();
  page.query = '旧查询'; page.search(); const oldTarget = loaded[0];
  page.query = '新查询'; page.search(); const newTarget = loaded[1];
  const oldRedirect = Policy.externalSearchUrl('乱码');
  setUrl(oldRedirect, oldTarget);
  page.pageEnd({ url: oldRedirect });
  page.receiveError(error(oldRedirect));
  assert.equal(loaded.length, 2);
  assert.equal(page.target, newTarget);
  assert.equal(page.correctedQuery, false);
  assert.equal(page.phase, 'loading');
});

for (const failure of ['network', 'http']) {
  test(`${failure} failures stay native and cannot be overwritten by late scripts or timeout callbacks`, async () => {
    const { page, loaded, pending, timers } = view();
    page.query = 'ctf'; page.search(); page.extract();
    const oldTimeout = timers.get(page.timer);
    const oldProbe = timers.get(page.probeTimer);
    if (failure === 'network') page.receiveError(error(loaded[0]));
    else page.receiveHttpError({ ...error(loaded[0]), response: { getResponseCode: () => 502 } });
    assert.equal(page.phase, 'error');
    assert.match(page.errorMessage, failure === 'http' ? /HTTP 502/ : /检查网络/);
    assert.equal(timers.size, 0);
    pending[0].resolve(raw('晚到', [result(42)]));
    page.pageEnd({ url: loaded[0] }); oldTimeout(); oldProbe(); await settle();
    assert.equal(page.phase, 'error');
    assert.equal(page.items.length, 0);
    assert.equal(pending.length, 1);
  });
}

test('HTTP errors ignore subresources, stale documents and getter failures', () => {
  const { page, loaded } = view();
  page.query = 'one'; page.search(); const old = loaded[0];
  page.query = 'two'; page.search(); const current = loaded[1];
  for (const event of [
    { ...error(old), response: { getResponseCode: () => 502 } },
    { ...error(current, false), response: { getResponseCode: () => 404 } },
    { ...error(current), response: { getResponseCode() { throw new Error('getter'); } } },
    { ...error(current), response: { getResponseCode: () => 200 } }
  ]) page.receiveHttpError(event);
  assert.equal(page.phase, 'loading');
  assert.equal(page.errorMessage, '');
});

test('synchronous script errors are contained and retry can load native results', async () => {
  const { page, loaded, pending, timers } = view();
  page.query = 'ctf'; page.search();
  const run = page.controller.runJavaScript;
  page.controller.runJavaScript = () => { throw new Error('controller not ready'); };
  assert.doesNotThrow(() => page.extract());
  assert.equal(page.phase, 'error');
  assert.equal(timers.size, 0);
  page.controller.runJavaScript = run;
  page.retry(); page.extract(); pending[0].resolve(raw('恢复', [result(7)])); await settle();
  assert.equal(loaded.length, 2);
  assert.equal(page.phase, 'ready');
  assert.equal(page.items[0].url, result(7).url);
});

test('periodic DOM probes recover search results without waiting for page-end', async () => {
  const { page, pending, timers } = view();
  page.query = 'ctf'; page.search();
  timers.get(page.probeTimer)();
  pending[0].resolve(raw('已有结果', [result(7)])); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items.length, 1);
  assert.equal(timers.size, 0);
});

test('an early empty document keeps loading and a timeout can recover from later local DOM', async () => {
  const { page, pending, timers, loaded } = view();
  page.query = 'ctf'; page.search();
  page.pageVisible({ url: loaded[0] }); pending[0].resolve(raw()); await settle();
  assert.equal(page.phase, 'loading');
  timers.get(page.timer)();
  assert.equal(page.phase, 'timeout');
  pending[1].resolve(raw('稍后结果', [result(8)])); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items[0].url, result(8).url);
  assert.equal(page.errorMessage, '');
  assert.equal(loaded.length, 1, 'local recovery does not reload the service');
});

test('only the newest extraction from the same document can set results or report errors', async () => {
  const { page, pending } = view();
  page.query = 'ctf'; page.search(); page.extract(); page.extract(); page.extract();
  pending[2].resolve(raw('最新正文', [result(3)])); await settle();
  pending[0].resolve(raw('较早正文', [result(1)])); pending[1].reject(new Error('older failure')); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items[0].url, result(3).url);
});

test('a rejection from an old redirect document cannot end the current document loading', async () => {
  const { page, pending, loaded, setUrl, Policy } = view();
  page.query = 'ctf'; page.search(); page.extract();
  setUrl(Policy.externalSearchUrl('ctf'), loaded[0]);
  pending[0].reject(new Error('old document')); await settle();
  assert.equal(page.phase, 'loading');
  assert.equal(page.terminalError, false);
});

test('pagination starts at the top and retry keeps the failed page and submitted query', async () => {
  const { page, pending, loaded, Policy } = view();
  page.query = 'ctf'; page.search(); page.extract();
  const next = `${Policy.externalSearchUrl('ctf')}&first=11`;
  pending[0].resolve(raw('第一页', [result(1)], [{ title: '下一页', url: next }])); await settle();
  page.scroller.offset = 900;
  page.load(page.pages[0].url);
  assert.equal(page.scroller.offset, 0);
  page.receiveError(error(next));
  page.query = '未提交的新词';
  page.retry();
  assert.equal(loaded.at(-1), next);
  assert.equal(page.searchTerm, 'ctf');
  page.extract(); pending[1].resolve(raw('第二页', [result(2)])); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.items[0].url, result(2).url);
});

test('legacy search-id pages require a confirmed redirect and keep pagination in that search session', async () => {
  const { page, pending, loaded, setUrl } = view();
  page.query = 'ctf'; page.search();
  const searchid = 'https://www.52pojie.cn/search.php?mod=forum&searchid=123&searchsubmit=yes';
  const next = `${searchid}&page=2`;
  page.load(next);
  assert.equal(loaded.length, 1, 'arbitrary search IDs cannot be loaded directly');
  setUrl(searchid, loaded[0]); page.pageEnd({ url: searchid });
  pending[0].resolve(raw('原生搜索', [result(1)], [{ title: '2', url: next },
    { title: '其他搜索', url: 'https://www.52pojie.cn/search.php?mod=forum&searchid=999&page=2' }])); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.pages.length, 1);
  page.load(page.pages[0].url);
  assert.equal(loaded.at(-1), next);
});

test('login and challenge results cannot expose supplied topic rows or leave a stale watchdog', async () => {
  for (const state of ['login', 'challenge', 'unsupported']) {
    const { page, pending, timers } = view();
    page.query = 'ctf'; page.search(); page.extract();
    pending[0].resolve(JSON.stringify({ state, title: '', items: [result(42)], pages: [] })); await settle();
    assert.equal(page.phase, state);
    assert.equal(page.items.length, 0);
    assert.equal(timers.size, 0);
  }
});


// Regression break: discarding the projected reason makes an external-only page look like a global no-match result.
test('task2: recognized no_topics survives native parsing and retry keeps the draft input plus submitted page', async () => {
  const { page, loaded, pending, Policy, setUrl } = view();
  page.query = 'python'; page.search();
  const second = `${Policy.externalSearchUrl('python')}&first=11`;
  setUrl(second, loaded[0]); page.pageEnd({ url: second });
  pending[0].resolve(raw('', [], [], 'no_topics')); await settle();
  assert.equal(page.emptyReason, 'no_topics');
  assert.match(page.emptyTitle(), /本页/);
  assert.doesNotMatch(page.emptyDescription(), /下一页/);
  page.query = '未提交的输入'; page.retry();
  assert.equal(page.query, '未提交的输入');
  assert.equal(page.searchTerm, 'python');
  assert.equal(loaded.at(-1), second);
  assert.equal(page.emptyReason, '');
});

// Regression break: accepting arbitrary reasons or dropping no_results loses the validated result-state contract.
test('task2: native parsing retains no_results and discards unknown reason values', async () => {
  const { page, pending } = view();
  page.query = 'python'; page.search(); page.extract();
  pending[0].resolve(raw('', [], [], 'no_results')); await settle();
  assert.equal(page.emptyReason, 'no_results');
  assert.match(page.emptyTitle(), /没有找到/);
  page.search(); page.extract();
  pending[1].resolve(raw('', [], [], { text: 'no_topics' })); await settle();
  assert.equal(page.emptyReason, '');
  assert.match(page.emptyTitle(), /没有找到/);
});

// Regression break: a stale empty response must not overwrite the current query's reason or clear its state.
test('task2: stale empty-state callbacks cannot overwrite a newer no_results response', async () => {
  const { page, pending } = view();
  page.query = 'old'; page.search(); page.extract();
  page.query = 'current'; page.search(); page.extract();
  pending[1].resolve(raw('', [], [], 'no_results')); await settle();
  assert.equal(page.emptyReason, 'no_results');
  pending[0].resolve(raw('', [], [], 'no_topics')); await settle();
  assert.equal(page.emptyReason, 'no_results');
  assert.equal(page.searchTerm, 'current');
});


// Review F2: available pagination does not imply a forward page exists.
test('task2 review: previous-only empty-page navigation never promises a next page', async () => {
  const { page, loaded, pending, Policy, setUrl } = view();
  page.query = 'python'; page.search();
  const first = Policy.externalSearchUrl('python');
  const last = `${first}&first=11`;
  setUrl(last, loaded[0]); page.pageEnd({ url: last });
  pending[0].resolve(raw('', [], [{ title: '上一页', url: first }], 'no_topics')); await settle();
  assert.equal(page.phase, 'ready');
  assert.equal(page.pages.length, 1);
  assert.equal(page.pages[0].title, '上一页');
  assert.doesNotMatch(page.emptyDescription(), /下一页/);
  assert.match(page.emptyDescription(), /切换页码/);
  page.load(page.pages[0].url);
  assert.equal(loaded.at(-1), first);
});
