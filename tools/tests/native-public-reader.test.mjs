import test from 'node:test';
import assert from 'node:assert/strict';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

function fixture() {
  const requests = [], queue = [];
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string' }, createHttp() {
    const record = { destroyed: 0 };
    requests.push(record);
    return {
      enableAutoCookie(value) { record.cookie = value; },
      async request(url, options) { Object.assign(record, { url, options }); return queue.shift()(); },
      destroy() { record.destroyed++; }
    };
  } };
  const f = uiFixture({ http, url: { URL: { parseURL: address => new URL(address) } }, LINUX_DO_HOST: 'linux.do', AppConstants: { BASE_URL: 'https://linux.do' } });
  for (const path of ['network/NetworkTypes', 'network/ChallengeDetector', 'network/NetworkResults', 'content/HtmlContentUtils',
    'content/html/HtmlLexer', 'content/html/HtmlAttrs', 'content/RichContentTypes', 'content/InlineHtmlParser',
    'credit/RedEnvelopeLink', 'content/WebAddress', 'content/LinkRouter', 'topic/PublicMedia', 'topic/PublicPostText', 'topic/PublicPageValidator',
    'network/PublicForumPath', 'network/PublicDnsPolicy', 'network/PublicReadTask', 'network/DohResolver', 'network/StrictDohRequest', 'network/PublicJsonRequest', 'topic/PublicTopicReader']) {
    f.load(`services/${path}`);
  }
  f.run('DohResolver.prototype.resolve = async () => []');
  const Reader = f.run('PublicTopicReader');
  const settings = { dns: '' };
  const reader = new Reader(() => settings.dns);
  const respond = (body, status = 200, type = 'application/json; charset=utf-8', headers = {}) => queue.push(() => ({
    responseCode: status, header: { 'Content-Type': type, ...headers }, result: typeof body === 'string' ? body : JSON.stringify(body)
  }));
  return { f, requests, queue, reader, respond, settings };
}

const topic = { id: 42, title: '你好 &amp; 鸿蒙', posts_count: 3 };
const post = { id: 88, topic_id: 42, post_number: 1, username: 'alice', cooked: '<p>Hello &amp; 你好</p><p>第二段</p>' };
const latest = { topic_list: { topics: [topic, topic], more_topics_url: 'https://other.test/never-fetch' } };

function checkFixture() {
  const s = fixture();
  const source = readEts('views/pages/DohSettingsPage');
  Object.assign(s.f.context, { DohProfiles: { publicReadDns: () => s.settings.dns }, CARD_GAP: 8, CARD_PADDING: 12,
    DohManager: { setMode() {}, setEnabled() {}, setActive() {} } });
  const page = s.f.run(`new class Page { ${['ForumCheck', 'checkForum', 'resetForumCheck', 'aboutToDisappear',
    'cancelSpeedJobs', 'setMode', 'toggleEnabled', 'selectServer'].map(name => lower(method(source, name))).join('\n')} }()`);
  Object.assign(page, { accent: {}, rows: [], speedJobs: new Map(), forumChecking: false, forumResult: '', hostContext: () => ({}),
    onDohApplied() {}, refreshSiteScope() {}, reload() {}, showToast() {} });
  const render = () => { s.f.nodes.length = 0; page.ForumCheck(); return s.f.nodes; };
  return { ...s, page, render };
}

test('settings forum check requires an actual anonymous Linux.DO topic list, not a DNS result or HTML', async () => {
  const { page, requests, settings, respond, queue, render } = checkFixture();
  assert.equal(render().find(n => n.name === 'Button').args[0], '检测论坛连接');
  assert.equal(requests.length, 0);
  respond(latest); await page.checkForum();
  assert.match(page.forumResult, /公开话题.*可访问/);
  assert.ok(render().some(n => n.args[0] === page.forumResult));
  assert.equal(requests.length, 1); assert.equal(requests[0].cookie, false);
  assert.equal(requests[0].url, 'https://linux.do/latest.json'); assert.equal(requests[0].options.dnsOverHttps, undefined);
  for (const args of [[{}, 200], [latest, 200, 'text/html'], ['private', 403], ['private', 503]]) {
    respond(...args); await page.checkForum(); assert.ok(page.forumResult); assert.doesNotMatch(page.forumResult, /可访问|private/);
  }
  queue.push(() => { throw { code: 2300006 }; }); await page.checkForum(); assert.match(page.forumResult, /域名解析失败/);
  settings.dns = undefined; await page.checkForum(); assert.match(page.forumResult, /DNS/); assert.equal(requests.length, 6);
});

test('settings does not duplicate or republish a cancelled forum check after DNS changes or navigation', async () => {
  for (const reset of [p => p.setMode('secure_only'), p => p.selectServer('next'), p => p.toggleEnabled(true), p => p.aboutToDisappear()]) {
    const { page, requests, queue, render, respond } = checkFixture(); let release;
    queue.push(() => new Promise(resolve => { release = resolve; }));
    const pending = page.checkForum(); page.checkForum(); assert.equal(requests.length, 1);
    assert.equal(render().find(n => n.name === 'Button').props.enabled, false);
    reset(page); assert.equal(requests[0].destroyed, 1); assert.equal(page.forumResult, ''); assert.equal(page.forumChecking, false);
    respond(latest); await page.checkForum(); release({ responseCode: 403, header: {}, result: '' }); await pending;
    assert.match(page.forumResult, /可访问/); assert.equal(requests[0].destroyed, 1);
  }
});

test('public list, topic and subsequent posts use only local GETs with no shared login state', async () => {
  const { reader, requests, respond } = fixture();
  respond(latest); respond({ ...topic, post_stream: { posts: [post], stream: [88, 89, 90] } });
  respond({ post_stream: { posts: [{ ...post, id: 89, post_number: 2 }] } });
  const list = await reader.latest(1);
  assert.equal(list.data.topics.length, 1); assert.equal(list.data.hasMore, true);
  assert.equal(list.data.topics[0].title, '你好 & 鸿蒙');
  const detail = await reader.detail(42);
  assert.equal(detail.data.posts[0].text, 'Hello & 你好\n第二段');
  assert.deepEqual([...detail.data.remaining], [89, 90]);
  assert.equal((await reader.replies(42, [89, 90])).data[0].floor, 2);
  assert.deepEqual(requests.map(r => r.url), ['https://linux.do/latest.json?page=1', 'https://linux.do/t/42.json',
    'https://linux.do/t/42/posts.json?post_ids%5B%5D=89&post_ids%5B%5D=90&include_suggested=false']);
  for (const { cookie, options, destroyed } of requests) {
    assert.equal(cookie, false); assert.equal(destroyed, 1);
    assert.equal(options.method, 'GET'); assert.deepEqual(Object.keys(options.header), ['Accept']);
    assert.equal(options.maxRedirects, 0); assert.equal(options.usingCache, false); assert.equal(options.usingProxy, false);
    assert.ok(options.maxLimit > 0 && options.readTimeout > 0 && options.connectTimeout > 0);
  }
});

test('public reader never retries access denials, HTML, throttling, transport or bad payloads through a second client', async () => {
  const { reader, respond, queue, requests } = fixture();
  const cases = [[latest, 403], [latest, 429], [latest, 302], [latest, 200, 'text/html'], ['<html>private</html>'],
    [{ topic_list: { topics: {} } }], [{ topic_list: { topics: [{ id: -10, title: 'wrong' }] } }]];
  for (const args of cases) {
    respond(...args); const result = await reader.latest(0);
    assert.equal(result.success, false); assert.equal(result.statusCode, args[1] ?? 200);
    assert.ok(result.error.userReason); assert.doesNotMatch(JSON.stringify(result), /private/);
  }
  queue.push(() => { throw new Error('private'); });
  const failed = await reader.latest(0);
  assert.equal(failed.error.suggestNetworkSettings, true);
  assert.equal(failed.error.failureKind, 'transport'); assert.doesNotMatch(JSON.stringify(failed), /private/);
  assert.equal(requests.length, cases.length + 1); assert.ok(requests.every(r => r.destroyed === 1));
});

test('only positive, scoped topic/post IDs and short request batches are accepted', async () => {
  const { reader, respond, requests } = fixture();
  for (const id of [0, -3, NaN, 1.1, '42', 1e20]) assert.equal((await reader.detail(id)).success, false);
  for (const ids of [[], [0], ['88'], Array.from({ length: 21 }, (_, i) => i + 1)]) {
    assert.equal((await reader.replies(42, ids)).success, false);
  }
  assert.equal((await reader.latest(-1)).success, false); assert.equal(requests.length, 0);
  respond({ ...topic, id: 99, post_stream: { posts: [post] } });
  assert.equal((await reader.detail(42)).success, false);
  for (const item of [post, { ...post, id: 89, topic_id: 90 }, { ...post, id: 89, cooked: 7 }]) {
    respond({ post_stream: { posts: [item] } }); assert.equal((await reader.replies(42, [89])).success, false);
  }
});

test('an invalid resolver blocks before send, stale replies are discarded', async () => {
  const { reader, settings, requests, respond, queue } = fixture();
  for (const dns of [undefined, 'http://dns.test']) {
    settings.dns = dns; const denied = await reader.latest(0);
    assert.equal(denied.error.failureKind, 'local_abort'); assert.equal(denied.error.suggestNetworkSettings, true);
  }
  assert.equal(requests.length, 0);
  settings.dns = ''; respond(latest);
  assert.ok((await reader.latest(0)).success); assert.equal(requests[0].options.dnsOverHttps, undefined);
  let release;
  queue.push(() => new Promise(resolve => { release = () => resolve({ responseCode: 200,
    header: { 'content-type': 'application/json' }, result: JSON.stringify(latest) }); }));
  const pending = reader.latest(0); settings.dns = 'https://dns.test/dns-query'; release();
  assert.equal((await pending).success, false);
  settings.dns = '';
  queue.push(() => new Promise(resolve => { release = resolve; }));
  const closing = reader.latest(0); reader.cancel(); assert.equal(requests.at(-1).destroyed, 1);
  release({}); assert.equal((await closing).success, false); assert.equal(requests.at(-1).destroyed, 1);
});

test('native DNS policy reads the persisted mode and fails closed on settings errors', () => {
  const prefs = new Map();
  const f = uiFixture({ preferences: { getPreferencesSync: () => ({ getSync: (k, d) => prefs.get(k) ?? d }) } });
  f.load('services/network/PublicDnsPolicy');
  f.load('services/network/DohProfiles');
  const dns = () => f.run('DohProfiles.publicReadDns({})');
  assert.equal(dns(), ''); prefs.set('doh_enabled', true); assert.equal(dns(), undefined);
  prefs.set('doh_mode', 'auto'); prefs.set('doh_active_id', 'builtin-ali');
  for (const raw of ['', '[', '{}', '[]', '[null]', '[{"id":"builtin-ali"}]']) {
    prefs.set('doh_servers', raw); assert.equal(dns(), undefined, `invalid stored list: ${raw}`);
  }
  prefs.set('doh_servers', f.run('JSON.stringify(DohProfiles.builtinServers())'));
  assert.equal(dns(), 'https://dns.alidns.com/dns-query');
  prefs.delete('doh_active_id'); assert.equal(dns(), undefined);
  prefs.set('doh_active_id', 'custom-7'); assert.equal(dns(), undefined);
  const custom = { id: 'custom-7', url: 'https://dns.example/dns-query', name: 'test', builtin: false };
  prefs.set('doh_servers', JSON.stringify([custom])); assert.equal(dns(), custom.url);
  prefs.set('doh_servers', JSON.stringify([custom, custom])); assert.equal(dns(), undefined);
  prefs.set('doh_servers', JSON.stringify([custom]));
  prefs.set('doh_mode', 'secure_only'); assert.equal(dns()?.endpoint, custom.url);
  prefs.delete('doh_mode'); assert.equal(dns()?.endpoint, custom.url);
  prefs.set('doh_mode', 'unknown'); assert.equal(dns(), undefined);
  f.context.preferences.getPreferencesSync = () => { throw new Error(); };
  assert.equal(dns(), undefined);
});

function pageFixture(topicId = 0) {
  const fx = fixture(), src = readEts('views/pages/PublicReaderPage');
  const Page = fx.f.run(`class Page { ${['load', 'loadList', 'loadDetail', 'aboutToDisappear'].map(name => method(src, name)).join('\n')} }; Page`);
  const page = Object.assign(new Page(), { topicId, reader: fx.reader, topics: [], posts: [], remaining: [],
    searchTerm: '', loading: false, nextPage: 0, epoch: 0, revision: 0, more: false, message: '', title: '' });
  return { ...fx, page };
}

test('guest list preserves pages across errors, deduplicates pinned rows, refreshes atomically', async () => {
  const { page, requests, respond } = pageFixture();
  respond(latest); await Promise.all([page.load(true), page.load(true)]);
  assert.equal(requests.length, 1); assert.equal(page.more, true);
  respond({}, 429); await page.load(false);
  assert.equal(page.topics.length, 1); assert.ok(page.message); assert.equal(page.nextPage, 1);
  respond({ topic_list: { topics: [topic, { ...topic, id: 43 }] } }); await page.load(false);
  assert.deepEqual([...page.topics.map(t => t.id)], [42, 43]); assert.equal(page.more, false);
  assert.equal(requests.at(-1).url, requests[1].url); assert.equal(page.message, '');
  await page.load(false); assert.equal(requests.length, 3);
  respond({}, 403); await page.load(true); assert.equal(page.topics.length, 2); assert.equal(page.retryReset, true);
  respond({ topic_list: { topics: [] } }); await page.load(true); assert.equal(page.topics.length, 0);
});

test('guest topic paging consumes only successful batches; cancellation cannot overwrite visible content', async () => {
  const { page, queue, requests, respond } = pageFixture(42);
  respond({ ...topic, post_stream: { posts: [post], stream: [88, 89, 89, 90] } }); await page.load(true);
  assert.equal(page.title, '你好 & 鸿蒙'); assert.deepEqual([...page.remaining], [89, 90]);
  respond({}, 500); await page.load(false); assert.equal(page.posts.length, 1); assert.equal(page.more, true);
  respond({ post_stream: { posts: [{ ...post, id: 90, post_number: 3 }, { ...post, id: 89, post_number: 2 }] } });
  await page.load(false); assert.deepEqual([...page.posts.map(p => p.floor)], [1, 2, 3]); assert.equal(page.more, false);
  assert.equal(requests[1].url, requests[2].url);
  let finish; queue.push(() => new Promise(resolve => { finish = resolve; }));
  const pending = page.load(true); page.aboutToDisappear(); finish({}); await pending;
  assert.equal(page.message, ''); assert.equal(requests.at(-1).destroyed, 1);
});

test('public transport maps NetworkKit diagnostics to safe actionable messages, never the raw exception', async () => {
  const { reader, queue } = fixture();
  for (const [code, needle] of [[2300006, /解析/], [2300028, /超时/], [2300060, /证书/], [2300047, /跳转/]]) {
    queue.push(() => { throw { code, message: 'raw private error' }; });
    const result = await reader.latest(0); assert.match(result.error.userReason, needle);
    assert.doesNotMatch(JSON.stringify(result), /raw private error/);
  }
});

const searchResponse = {
  topics: [topic, { ...topic, id: 43, title: '另一条' }],
  posts: [{ id: 91, topic_id: 43, blurb: '<span>命中</span> &amp; 摘要' },
    { id: 92, topic_id: 42 }, { id: 93, topic_id: 43, blurb: '重复' }],
  grouped_search_result: { post_ids: [91, 93, 92], more_full_page_results: true }
};

test('guest search is a bounded explicit GET; relevance wins and summaries contain no HTML', async () => {
  const { reader, respond, requests } = fixture();
  for (const q of ['', '   ', 'x'.repeat(121), 'a\nb', '\ud800']) {
    assert.equal((await reader.search(q, 1)).success, false);
  }
  for (const p of [0, 11, 1.5, NaN]) assert.equal((await reader.search('词', p)).success, false);
  assert.equal(requests.length, 0);
  respond(searchResponse);
  const result = await reader.search('  词 &page=999#  ', 1);
  assert.equal(requests[0].url, `https://linux.do/search.json?q=${encodeURIComponent('词 &page=999#')}`);
  assert.equal(requests[0].cookie, false); assert.equal(requests[0].options.method, 'GET');
  assert.deepEqual([...result.data.topics.map(t => t.id)], [43, 42]);
  assert.equal(result.data.topics[0].blurb, '命中 & 摘要'); assert.equal(result.data.hasMore, true);
  respond(searchResponse); assert.equal((await reader.search('词', 10)).data.hasMore, false);
  respond({ topics: [topic] }); assert.equal((await reader.search('词', 1)).data.topics[0].id, 42);
  for (const body of [{}, { topics: 'bad' }, { topics: [topic], posts: {} },
    { topics: [topic], grouped_search_result: { post_ids: [-1] } }]) {
    respond(body); assert.equal((await reader.search('词', 1)).success, false);
  }
});

test('search result pages retry the current 1-based page, dedupe and never mix in latest topics', async () => {
  const { page, requests, respond } = pageFixture(); page.searchTerm = 'arkui';
  respond(searchResponse); await page.load(true); assert.equal(page.more, true);
  respond({}, 503); await page.load(false); assert.ok(page.message);
  respond({ topics: [topic, { ...topic, id: 44 }] }); await page.load(false);
  assert.deepEqual([...page.topics.map(t => t.id)], [43, 42, 44]); assert.equal(page.more, false);
  assert.deepEqual(requests.map(r => r.url.replace('https://linux.do', '')),
    ['/search.json?q=arkui', '/search.json?q=arkui&page=2', '/search.json?q=arkui&page=2']);
  respond({ topics: [] }); await page.load(true); assert.equal(page.topics.length, 0);
});

const validator = { ETag: 'W/"guest.v1"', 'Cache-Control': 'no-cache' };
test('only the current public head page is revalidated; search and pagination never get its validator', async () => {
  const { reader, respond, requests, settings } = fixture();
  respond(latest, 200, undefined, validator); assert.ok((await reader.latest(0)).success);
  respond(latest); await reader.latest(1);
  respond(searchResponse, 200, undefined, validator); await reader.search('ArkUI', 1);
  respond('', 304); assert.equal((await reader.search('ArkUI', 1)).success, false);
  assert.ok(requests.every(r => !r.options.header['If-None-Match']));
  respond('', 304); const result = await reader.latest(0);
  assert.equal(requests.at(-1).options.header['If-None-Match'], validator.ETag);
  assert.equal(result.statusCode, 304); assert.equal(result.data.topics[0].id, 42);
  settings.dns = 'https://dns.test/dns-query'; respond('', 304);
  assert.equal((await reader.latest(0)).success, false); assert.equal(requests.at(-1).options.header['If-None-Match'], undefined);
});

test('public detail validators are short-lived, bounded, page-local and discarded on denial', async () => {
  const { f, reader, respond, requests } = fixture();
  let now = 1000; f.context.Date = { now: () => now };
  const detail = { ...topic, post_stream: { posts: [post], stream: [88, 89] } };
  respond(detail, 200, undefined, validator); await reader.detail(42);
  respond('', 304, undefined, validator); assert.equal((await reader.detail(42)).data.posts[0].floor, 1);
  respond({}, 403); assert.equal((await reader.detail(42)).success, false);
  respond('', 304); assert.equal((await reader.detail(42)).success, false);
  assert.equal(requests.at(-1).options.header['If-None-Match'], undefined);
  respond(detail, 200, undefined, validator); await reader.detail(42);
  respond('', 304); assert.equal((await reader.detail(43)).success, false);
  assert.equal(requests.at(-1).options.header['If-None-Match'], undefined);
  respond(detail, 200, undefined, validator); await reader.detail(42); now += 301000;
  respond('', 304); assert.equal((await reader.detail(42)).success, false);
  assert.equal(requests.at(-1).options.header['If-None-Match'], undefined);
  respond({ ...detail, title: 'a'.repeat(300000) }, 200, undefined, validator); await reader.detail(42);
  respond('', 304); assert.equal((await reader.detail(42)).success, false);
  assert.equal(requests.at(-1).options.header['If-None-Match'], undefined);
});

test('unsuitable response metadata cannot be stored or forwarded as conditional headers', async () => {
  const { reader, respond, requests } = fixture();
  for (const headers of [{ 'Cache-Control': 'max-age=0, private' }, { 'Cache-Control': 'No-Store' },
    { 'Set-Cookie': 'x' }, { Vary: 'Cookie' }, { ETag: 'no-quotes' }, { ETag: '"ok"\r\n' }, { ETag: '"ok"\r\nTest: a' }]) {
    respond(latest, 200, undefined, { ...validator, ...headers }); await reader.latest(0);
    respond('', 304); assert.equal((await reader.latest(0)).success, false);
    assert.equal(requests.at(-1).options.header['If-None-Match'], undefined);
  }
  respond(latest, 200, undefined, validator); await reader.latest(0);
  respond('', 304, undefined, { ETag: '"other-version"' }); assert.equal((await reader.latest(0)).success, false);
});

test('not-modified refresh preserves loaded pages, row identity and reply cursor, while changed heads replace them', async () => {
  const list = pageFixture();
  list.respond(latest, 200, undefined, validator); await list.page.load(true);
  list.respond({ topic_list: { topics: [{ ...topic, id: 43 }] } }); await list.page.load(false);
  const rows = list.page.topics;
  list.respond('', 304); await list.page.load(true);
  assert.equal(list.page.topics, rows); assert.equal(list.page.revision, 1);
  assert.equal(list.page.nextPage, 2); assert.equal(list.page.more, false);
  list.respond(latest); await list.page.load(true);
  assert.equal(list.page.topics.length, 1); assert.equal(list.page.nextPage, 1); assert.equal(list.page.revision, 2);
  const detail = pageFixture(42);
  detail.respond({ ...topic, post_stream: { posts: [post], stream: [88, 89] } }, 200, undefined, validator);
  await detail.page.load(true);
  detail.respond({ post_stream: { posts: [{ ...post, id: 89, post_number: 2 }] } }); await detail.page.load(false);
  const posts = detail.page.posts;
  detail.respond('', 304); await detail.page.load(true);
  assert.equal(detail.page.posts, posts); assert.equal(detail.page.revision, 1);
  assert.equal(detail.page.remaining.length, 0); assert.equal(detail.page.more, false);
});

test('conditional responses that arrive after expiry or change cache eligibility are discarded', async () => {
  const { reader, f, respond, queue } = fixture();
  let now = 1000; f.context.Date = { now: () => now };
  for (const meta of [{ 'Set-Cookie': 'x' }, { 'Cache-Control': 'private' }, { Vary: '*' }, { ETag: ['invalid'] }]) {
    respond(latest, 200, undefined, validator); await reader.latest(0);
    respond('', 304, undefined, meta); assert.equal((await reader.latest(0)).success, false);
  }
  respond(latest, 200, undefined, validator); await reader.latest(0);
  queue.push(() => { now += 300000; return { responseCode: 304, header: {} }; });
  assert.equal((await reader.latest(0)).success, false);
});

test('guest posts retain readable styled runs and only safe cross-topic IDs, not media or external destinations', async () => {
  const { reader, respond, requests } = fixture();
  const cooked = '<p>看<strong>这里</strong> <em>提示</em></p><p><code>  a &lt; b</code> ' +
    '<a href="/t/sample/73?ref=reader">相关话题</a> <img alt=":smile:" src="https://images.test/private"></p>' +
    '<a href="https://other.test/t/78">外链</a> <a href="/t/42">本帖</a> <a href="/t/99/33">指定楼层</a>' +
    '<a href="http://linux.do/t/123">明文链接</a> <a href="/uploads/private">附件</a>';
  respond({ ...topic, post_stream: { posts: [{ ...post, cooked }] } });
  const row = (await reader.detail(42)).data.posts[0];
  assert.match(row.text, /看这里 提示\n  a < b 相关话题 :smile:/);
  assert.equal(row.runs.find(r => r.bold).text, '这里'); assert.equal(row.runs.find(r => r.italic).text, '提示');
  assert.equal(row.runs.find(r => r.code).text, '  a < b');
  assert.deepEqual([...row.runs.filter(r => r.topicId).map(r => [r.topicId, r.floor])], [[73, undefined], [99, 33]]);
  assert.doesNotMatch(JSON.stringify(row), /private|ref=reader|other\.test|src=|href=/);
  assert.equal(requests.length, 1);
});

test('guest reading never turns code or spoilers into clickable destinations and bounds rich layout cost', async () => {
  const { reader, respond } = fixture();
  for (const cooked of ['<code><a href="/t/51">代码链接</a></code>',
    '<p><span class="spoiler"><a href="/t/89">剧透链接</a></span></p>',
    '<p><a href="/t/100">重复</a></p>'.repeat(600)]) {
    respond({ post_stream: { posts: [{ ...post, cooked }] } });
    const row = (await reader.replies(42, [88])).data[0];
    assert.ok(row.text.length); assert.ok(row.runs.length <= 160); assert.ok(!row.runs.some(r => r.topicId));
  }
});

test('native detail preserves the order of paragraphs and approved pictures, never lightbox links', async () => {
  const { f, reader, respond, requests } = fixture();
  const cooked = '<p><strong>上</strong></p><div class="lightbox-wrapper"><a href="https://example.org/secret">' +
    '<img src="/uploads/default/optimized/1X/p.png" alt="插图"></a></div><p>下</p>' +
    '<img src="//cdn3.ldstatic.com/original/4X/6/2/7/photo.webp">';
  respond({ ...topic, post_stream: { posts: [{ ...post, cooked, avatar_template: '/user_avatar/linux.do/alice/{size}/1_2.png' }] } });
  const row = (await reader.detail(42)).data.posts[0];
  assert.equal(row.avatar, 'https://linux.do/user_avatar/linux.do/alice/96/1_2.png');
  const blocks = f.run('publicBlocks')(row.runs, row.text);
  assert.deepEqual(Array.from(blocks, b => b.photo || b.runs.map(r => r.text).join('')),
    ['上', 'https://linux.do/uploads/default/optimized/1X/p.png', '下', 'https://cdn3.ldstatic.com/original/4X/6/2/7/photo.webp']);
  assert.ok(blocks[0].runs[0].bold); assert.equal(blocks[1].label, '插图');
  assert.doesNotMatch(JSON.stringify(row), /secret|example.org/); assert.equal(requests.length, 1);
});

test('guest media ignores code, spoilers, external images and attachment targets, limits photos per post', async () => {
  const { reader, respond } = fixture();
  const img = '<img src="/uploads/default/original/1X/p.png" alt="图">';
  for (const cooked of [`<code>${img}</code>`, `<span class="spoiler">${img}</span>`, `<div class="spoiled">${img}</div>`,
    `<img class="spoiler" src="/uploads/default/original/1X/a.png">`, '<img src="https://example.org/original/1X/a.png">',
    '<a href="/uploads/default/original/1X/p.png">下载</a>', `<details>${img}</details>`, img.repeat(12)]) {
    respond({post_stream: {posts: [{ ...post, cooked, avatar_template: 'https://other.test/u/{size}.png' }]}});
    const row = (await reader.replies(42, [88])).data[0];
    assert.equal(row.avatar, undefined); assert.equal(row.runs.filter(r => r.photo).length, cooked === img.repeat(12) ? 8 : 0);
  }
});

test('guest mixed search keeps title-only hits and pairs each snippet with its first ranked public floor', async () => {
  const { reader, respond, requests } = fixture();
  respond({ topics: [topic, { ...topic, id: 43 }, { ...topic, id: 44 }, { ...topic, id: 45 }],
    posts: [{ id: 1, topic_id: 43, post_number: 12, blurb: '早期' }, { id: 2, topic_id: 43, post_number: 92, blurb: '<b>命中</b>' },
      { id: 3, topic_id: 45, post_number: -4 }, { id: 4, topic_id: 95, post_number: 7 }],
    grouped_search_result: { post_ids: [2, 3, 1, 4] } });
  const { data } = await reader.search('搜索', 1);
  assert.deepEqual(Array.from(data.topics, t => [t.id, t.hitFloor, t.blurb]), [
    [43, 92, '命中'], [45, undefined, undefined], [42, undefined, undefined], [44, undefined, undefined]
  ]);
  assert.equal(requests.length, 1);
});

test('guest floor lookup uses one scoped GET and refuses wrong topics, wrong floors and malformed IDs', async () => {
  const { reader, respond, requests } = fixture();
  for (const invalid of [0, -1, 1.5, '1', NaN, 1e18]) {
    assert.equal((await reader.floor(42, invalid)).success, false);
    assert.equal((await reader.floor(invalid, 1)).success, false);
  }
  assert.equal(requests.length, 0);
  respond(post);
  const result = await reader.floor(42, 1);
  assert.equal(result.data.text, 'Hello & 你好\n第二段');
  assert.equal(requests[0].url, 'https://linux.do/posts/by_number/42/1');
  assert.equal(requests[0].cookie, false);
  assert.equal(requests[0].options.method, 'GET');
  for (const invalid of [{ topic_id: 99 }, { topic_id: undefined }, { post_number: 2 }, { id: 0 }, { cooked: null }]) {
    respond({ ...post, ...invalid });
    assert.equal((await reader.floor(42, 1)).success, false);
  }
});

function floorFixture(topicId = 42) {
  const fx = pageFixture(topicId), src = readEts('views/pages/PublicReaderPage');
  const Reader = fx.f.run('PublicTopicReader');
  const methods = ['showFloor', 'fetchFloor', 'closeFloor', 'TopicRow', 'FloorLookup', 'FloorSheet', 'InlineRun'];
  const View = fx.f.run('class View { ' + methods.map(name => lower(method(src, name))).join('\n') + ' }; View');
  Object.setPrototypeOf(View.prototype, Object.getPrototypeOf(fx.page));
  Object.setPrototypeOf(fx.page, View.prototype);
  Object.assign(fx.page, { floorReader: new Reader(() => ''), floorEpoch: 0, floorOpen: false, floorBusy: false,
    floorInput: '', accent: { color: 'ink', fill: 'accent' }, getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }) });
  Object.assign(fx.f.context, { CARD_PADDING: 12, PAGE_MARGIN: 16, Span: fx.f.component('Span'), TextDecorationType: {}, FontStyle: {}, TextInput: fx.f.component('TextInput'),
    EnterKeyType: { Done: 1 }, InputType: { Number: 2 } });
  fx.f.load('common/theme/TopicListStylePrefs');
  return fx;
}

test('direct guest floor preview reuses loaded posts and never consumes pages or replaces reading state', async () => {
  const { page, respond, requests, f } = floorFixture();
  respond({ ...topic, post_stream: { posts: [post], stream: [88, 89] } });
  await page.load(true);
  const cursor = page.remaining, rows = page.posts;
  page.FloorLookup();
  const input = f.nodes.find(n => n.name === 'TextInput');
  input.props.onChange('1'); input.props.onSubmit();
  assert.equal(page.floorOpen, true); assert.equal(page.floorPost, rows[0]); assert.equal(requests.length, 1);
  page.closeFloor();
  respond({ ...post, id: 89, post_number: 10 }); await page.showFloor(42, 10);
  assert.equal(page.floorPost.floor, 10); assert.equal(requests.length, 2);
  assert.equal(page.remaining, cursor); assert.equal(page.posts, rows); assert.equal(page.more, true);
  page.closeFloor();
  respond({ post_stream: { posts: [{ ...post, id: 89, post_number: 10 }] } }); await page.load(false);
  assert.deepEqual(Array.from(page.posts, p => p.floor), [1, 10]);
});

test('the guest search preview button opens its match without navigating, supports retry, and ignores old responses', async () => {
  const { f, page, respond, requests, queue } = floorFixture(0);
  page.searchTerm = '命中';
  const opened = [];
  page.onTopic = id => opened.push(id);
  const hit = { ...topic, count: 42, hitFloor: 29, blurb: '命中' };
  page.TopicRow(hit);
  const button = f.nodes.find(n => n.name === 'Button' && n.args[0].includes('29'));
  respond({}, 404); button.props.onClick(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, []); assert.equal(page.floorOpen, true); assert.ok(page.floorError);
  assert.equal(requests[0].url, 'https://linux.do/posts/by_number/42/29');
  page.FloorSheet();
  const retry = f.nodes.find(n => n.name === 'Button' && n.args[0] === '重试');
  let resolveOld;
  queue.push(() => new Promise(resolve => { resolveOld = resolve; }));
  retry.props.onClick(); retry.props.onClick(); assert.equal(requests.length, 2);
  page.closeFloor(); assert.equal(requests[1].destroyed, 1);
  respond({ ...post, id: 100, post_number: 40 }); await page.showFloor(42, 40);
  resolveOld({ responseCode: 503 }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.floorPost.floor, 40); assert.equal(page.floorError, '');
  page.closeFloor();
  let finish;
  queue.push(() => new Promise(resolve => { finish = resolve; }));
  const pending = page.showFloor(42, 7); page.aboutToDisappear();
  assert.equal(requests.at(-1).destroyed, 1);
  finish({ responseCode: 404 }); await pending;
  assert.equal(page.floorOpen, false); assert.equal(page.floorPost, undefined); assert.equal(page.floorError, '');
});

test('guest reply links use the exact topic and floor without changing the reading stack', async () => {
  const { f, page, respond, requests } = floorFixture();
  const cooked = '<a href="/t/42/7">第七楼</a> <a href="/t/demo/55/4">另一帖</a>' +
    '<a href="/t/99/8?filter=summary">带条件</a> <a href="https://else.test/t/42/2">外站</a>';
  respond({ ...topic, post_stream: { posts: [{ ...post, cooked }, { ...post, id: 92, post_number: 7 }] } });
  await page.load(true);
  const runs = page.posts[0].runs.filter(r => r.topicId);
  assert.deepEqual(Array.from(runs, r => [r.topicId, r.floor]), [[42, 7], [55, 4]]);
  const open = run => {
    page.InlineRun(run);
    f.nodes.at(-1).props.onClick();
  };
  open(runs[0]); assert.equal(page.floorPost.floor, 7); assert.equal(requests.length, 1);
  respond({ ...post, id: 91, topic_id: 55, post_number: 4 });
  open(runs[1]); await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.floorPost.id, 91); assert.equal(page.topicId, 42);
  assert.equal(requests.at(-1).url, 'https://linux.do/posts/by_number/55/4');
  page.closeFloor(); assert.equal(page.posts.length, 2);
});
