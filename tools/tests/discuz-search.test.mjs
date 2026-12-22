import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const root = new URL('../../entry/src/main/ets/services/site/discuz/', import.meta.url);
const context = vm.createContext({});
for (const file of ['DiscuzSitePolicy', 'DiscuzSearchScript']) {
  const source = readFileSync(new URL(`${file}.ets`, root), 'utf8').replace(/^export /gm, '');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
}
const Policy = vm.runInContext('DiscuzSitePolicy', context);
const script = vm.runInContext('createDiscuzSearchScript', context);
const origin = 'https://www.52pojie.cn';
const bing = 'https://www.bing.com/search?q=ctf+site%3A52pojie.cn&form=AWRE';
const searchid = `${origin}/search.php?mod=forum&searchid=123&orderby=lastpost&ascdesc=desc&searchsubmit=yes`;
function extract(html, url = bing, title = '搜索') {
  const { document } = parseHTML(`<html><head><title>${title}</title></head><body>${html}</body></html>`);
  Object.defineProperty(document, 'cookie', { get() { throw new Error('do not read cookies'); } });
  for (const input of document.querySelectorAll('input,textarea')) Object.defineProperty(input, 'value', { get() { throw new Error('do not read forms'); } });
  return JSON.parse(vm.runInNewContext(script(), { document, location: new URL(url), URL, atob,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), fetch() { throw new Error('do not request result pages'); } }));
}
const item = (url, title='主题', summary='摘要') => `<li class="b_algo"><h2><a href="${url}">${title}</a></h2><div class="b_caption"><p>${summary}</p></div></li>`;
// Mobile GET samples use .b_algoheader > a > h2, opposite to the desktop nesting above.
const mobileItem = (url, title='主题', summary='摘要') => `<li class="b_algo"><div class="b_tpcn"><a href="https://example.com/">站点信息</a></div>
  <div class="b_algoheader"><a href="${url}"><h2>${title}</h2></a></div><div class="b_caption"><p class="b_lineclamp3">${summary}</p></div></li>`;
const bingLink = url => `https://www.bing.com/ck/a?!&amp;u=a1${Buffer.from(url).toString('base64url')}&amp;ntb=1`;

test('the observed regional Bing redirect keeps scoped results and pagination native', () => {
  const regional = bing.replace('www.bing.com', 'cn.bing.com');
  assert.equal(Policy.isExternalSearchUrl(regional), true);
  assert.equal(Policy.searchQuery(regional), 'ctf');
  const page = extract(`<ol id="b_results">${item(bingLink(`${origin}/thread-42-1-1.html`).replace('www.bing.com', 'cn.bing.com'))}</ol>
    <li class="b_pag"><a href="${regional}&amp;first=11">Next</a></li>`, regional);
  assert.equal(page.state, 'ready');
  assert.equal(page.items[0].url, `${origin}/thread-42-1-1.html`);
  assert.deepEqual(page.pages, [{ title: '下一页', url: `${regional}&first=11` }]);
  for (const invalid of [regional.replace('cn.bing.com', 'cn.bing.com.evil.test'),
    regional.replace('cn.bing.com', 'user@cn.bing.com'), regional.replace('52pojie.cn', 'evil.test')]) {
    assert.equal(Policy.isExternalSearchUrl(invalid), false);
  }
});

test('search builds the published GET endpoint with bounded Unicode and reversible literal plus characters', () => {
  const query = '中文 C++ & 页面😀';
  const url = Policy.searchUrl(query);
  assert.match(url, /^https:\/\/www\.52pojie\.cn\/search\.php\?mod=forum&srchtxt=/);
  assert.equal(Policy.searchQuery(url), query);
  assert.equal(Policy.isSearchDocumentUrl(url), true);
  assert.equal(Policy.searchUrl('  '), '');
  assert.doesNotThrow(() => Policy.searchUrl('\ud800'));
  assert.equal(Policy.searchQuery(Policy.searchUrl('😀'.repeat(100))).length, 120);
});

test('query searches and search-id pagination are distinct, read-only routes', () => {
  assert.equal(Policy.isSearchUrl(searchid), true);
  assert.equal(Policy.isSearchUrl(`${searchid}&page=2`), true);
  assert.equal(Policy.searchQuery(searchid), '');
  for (const url of [
    `${searchid}&srchtxt=foo`, `${searchid}&searchid=456`, `${searchid}&page=0`,
    `${origin}/search.php?mod=forum&srchtxt=foo&searchsubmit=true&page=2`,
    `${origin}/search.php?mod=forum&srchtxt=&searchsubmit=true`,
    `${origin}/search.php?mod=forum&srchtxt=foo&searchsubmit=true&token=SECRET`,
    `${origin}/search.php?mod=delete&searchid=123`, `${origin}/search.php?mod=forum&srchtxt=%E4&searchsubmit=true`
  ]) assert.equal(Policy.isSearchUrl(url), false, url);
});

test('Bing redirect correction preserves native Chinese and plus signs instead of the GBK endpoint mojibake', () => {
  const query = '教程 C++ 😀';
  const observedWrong = 'https://www.bing.com/search?q=%E9%8F%81%E6%AC%91%E2%96%BC+site%3A52pojie.cn&form=AWRE';
  assert.notEqual(Policy.searchQuery(observedWrong), '教程');
  const corrected = Policy.externalSearchUrl(query);
  assert.equal(Policy.isSearchDocumentUrl(corrected), true);
  assert.equal(Policy.searchQuery(corrected), query);
  assert.equal(new URL(corrected).searchParams.get('q'), `${query} site:52pojie.cn`);
  assert.equal(Policy.externalSearchUrl('  '), '');
  assert.doesNotThrow(() => Policy.externalSearchUrl('\ud800'));
});

test('Bing documents must retain the exact forum scope and observed HTTPS origin', () => {
  assert.equal(Policy.isSearchDocumentUrl(bing), true);
  assert.equal(Policy.searchQuery(bing), 'ctf');
  assert.equal(Policy.isSearchDocumentUrl(`${bing}&first=11&FPIG=123`), true);
  for (const url of [
    'https://www.bing.com/search?q=ctf', 'https://www.bing.com/search?q=site%3Aevil.test',
    'https://www.bing.com/search?q=site%3A52pojie.cn.evil.test',
    'https://www.bing.com.evil.test/search?q=site%3A52pojie.cn',
    'https://user@www.bing.com/search?q=site%3A52pojie.cn',
    `${bing}&q=site%3Aevil.test`, `${bing}&first=-1`, `${bing}&token=SECRET`, `${bing}#fragment`,
    'http://www.bing.com/search?q=site%3A52pojie.cn'
  ]) assert.equal(Policy.isSearchDocumentUrl(url), false, url);
});

test('Bing cards become native title and summary results only for valid forum topic URLs', () => {
  const target = `${origin}/thread-42-1-1.html`;
  const page = extract(`<ol id="b_results">${item(bingLink(target),'线程42','内容简介')}${item(`${origin}/forum.php?mod=viewthread&amp;tid=43`,'线程43')}
    ${item(bingLink('https://example.com/'),'外站')}${item(`${origin}/forum.php?mod=post&amp;action=reply&amp;tid=42`,'写操作')}
    ${item(bingLink(target),'重复')}${item(`${origin}/forum-16-1.html`,'版块')}${item('javascript:alert(1)','脚本')}</ol>`);
  assert.equal(page.state, 'ready');
  assert.equal(page.items.length, 2);
  assert.deepEqual(page.items[0], { title: '线程42', url: target, meta: '内容简介' });
  assert.ok(page.items.every(i => Policy.isReadUrl(i.url)));
});

test('observed Bing mobile heading links retain topic titles and summaries without using attribution links', () => {
  const target = `${origin}/thread-1536868-1-1.html`;
  const second = `${origin}/thread-1004805-1-1.html`;
  const page = extract(`<ol id="b_results">${mobileItem(target, '【下载工具】<strong>qBittorrent</strong>', '正文摘要')}
    ${mobileItem(bingLink(second), 'qBittorrent绿色版')}${item(target, '重复桌面标题')}
    ${mobileItem('https://example.com/', '外站')}${mobileItem(`${origin}/forum.php?mod=post&amp;action=reply&amp;tid=42`, '写操作')}</ol>`);
  assert.equal(page.state, 'ready');
  assert.deepEqual(page.items, [
    { title: '【下载工具】 qBittorrent', url: target, meta: '正文摘要' },
    { title: 'qBittorrent绿色版', url: second, meta: '摘要' }
  ]);
  assert.equal(page.emptyReason, '');
  assert.ok(page.items.every(entry => Policy.isReadUrl(entry.url)));
});

test('mobile cards with hidden headings or links do not expose hidden titles', () => {
  const target = `${origin}/thread-42-1-1.html`;
  const page = extract(`<ol id="b_results"><li class="b_algo"><a href="${target}" hidden><h2>隐藏标题</h2></a></li>
    <li class="b_algo"><a href="${target}"><h2 style="display:none">隐藏正文</h2></a></li>
    ${mobileItem(`${origin}/thread-43-1-1.html`, '可见标题')}</ol>`);
  assert.deepEqual(page.items.map(entry => entry.title), ['可见标题']);
});

test('recognized external-only results distinguish the current page from a true empty result and keep pagination', () => {
  const page = extract(`<ol id="b_results">${mobileItem('https://www.python.org/', 'Python')}
    ${item('https://docs.python.org/', 'Python文档')}</ol><li class="b_pag"><a href="${bing}&amp;first=11">Next</a></li>`);
  assert.equal(page.state, 'ready');
  assert.equal(page.items.length, 0);
  assert.equal(page.emptyReason, 'no_topics');
  assert.equal(page.pages.length, 1);
  assert.equal(extract('<ol id="b_results"></ol>').emptyReason, 'no_results');
});

test('unrecognized result card layout reports unsupported instead of claiming no matches', () => {
  const page = extract(`<ol id="b_results"><li class="b_algo"><div class="new-layout">
    <a href="${origin}/thread-42-1-1.html">真实标题</a></div></li></ol>`);
  assert.equal(page.state, 'unsupported');
  assert.equal(page.emptyReason, '');
  assert.deepEqual(page.items, []);
});

test('malformed or deceptive click-tracking targets are discarded', () => {
  const page = extract(`<ol id="b_results">${item(bingLink('https://www.52pojie.cn.evil.test/thread-1-1-1.html'))}
    ${item(bingLink('https://user@www.52pojie.cn/thread-1-1-1.html'))}${item(bingLink(`${origin}/thread-1-1-1.html?token=SECRET`))}
    ${item('https://www.bing.com/ck/a?u=a1INVALID')}${item('https://evil.test/ck/a?u=a1aHR0cHM6Ly93d3cuNTJwb2ppZS5jbi90aHJlYWQtNDItMS0xLmh0bWw')}</ol>`);
  assert.equal(page.state, 'ready');
  assert.equal(page.items.length, 0);
});

test('search pagination stays in the same query or search id, deduplicates, and rejects unrelated URLs', () => {
  const page = extract(`<ol id="b_results"></ol><li class="b_pag">
    <a href="/search?q=ctf+site%3A52pojie.cn&first=11&FORM=PERE">2</a>
    <a href="/search?q=ctf+site%3A52pojie.cn&first=11&FORM=PERE">Next page</a>
    <a href="/search?q=other+site%3A52pojie.cn&first=11">Other query</a>
    <a href="https://example.com/">Other host</a></li>`);
  assert.equal(page.pages.length, 1);
  assert.equal(Policy.isSearchDocumentUrl(page.pages[0].url), true);
  const own = extract(`<div id="threadlist"></div><div class="pg"><a href="${searchid}&page=2">2</a>
    <a href="${origin}/search.php?mod=forum&searchid=456&page=2">Wrong session</a></div>`, searchid);
  assert.equal(own.pages.length, 1);
});

test('legacy Discuz search results are supported as fixtures without assuming the current live endpoint returns them', () => {
  const page = extract(`<div id="threadlist"><ul><li class="pbw"><h3><a href="thread-42-1-1.html">历史搜索结果</a></h3>
    <p>摘要 <strong>关键词</strong></p></li></ul></div>`, searchid);
  assert.equal(page.state, 'ready');
  assert.deepEqual(page.items, [{ title: '历史搜索结果', url: `${origin}/thread-42-1-1.html`, meta: '摘要 关键词' }]);
});

test('native login and challenge states expose no form values or private account content', () => {
  const page = extract('<div id="messagetext">请登录后再搜索</div><form><input value="SECRET"></form>', searchid);
  assert.equal(page.state, 'login');
  assert.deepEqual(page.items, []);
  assert.doesNotMatch(JSON.stringify(page), /SECRET/);
  const challenge = extract('<form id="b_captcha"><input value="SECRET"></form>');
  assert.equal(challenge.state, 'challenge');
  assert.equal(challenge.items.length, 0);
});

test('foreign or unscoped search pages remain unsupported and their results cannot be projected', () => {
  const html = `<ol id="b_results">${item(`${origin}/thread-42-1-1.html`)}</ol>`;
  for (const url of ['https://www.bing.com/search?q=anything', 'https://www.example.com/search?q=site%3A52pojie.cn']) {
    const page = extract(html, url);
    assert.equal(page.state, 'unsupported');
    assert.equal(page.items.length, 0);
  }
});

test('hidden challenge placeholders do not replace otherwise readable search results', () => {
  const page = extract(`<div id="b_captcha" hidden></div><div id="challenge-form" style="display:none"></div>
    <ol id="b_results">${item(`${origin}/thread-42-1-1.html`)}</ol>`);
  assert.equal(page.state, 'ready');
  assert.equal(page.items.length, 1);
});

test('case-insensitive Bing parameter names retain the query and cannot mix pagination queries', () => {
  const url = 'https://www.bing.com/search?Q=ctf+site%3A52pojie.cn&FORM=AWRE';
  assert.equal(Policy.searchQuery(url), 'ctf');
  const page = extract(`<ol id="b_results"></ol><li class="b_pag">
    <a href="/search?Q=ctf+site%3A52pojie.cn&amp;first=11">Next page</a>
    <a href="/search?Q=other+site%3A52pojie.cn&amp;first=11">Wrong query</a></li>`, url);
  assert.equal(page.pages.length, 1);
  assert.equal(page.pages[0].title, '下一页');
  assert.equal(Policy.searchQuery(page.pages[0].url), 'ctf');
});

test('pager omits the current URL and labels previous-page navigation in Chinese', () => {
  const url = `${bing}&first=11`;
  const page = extract(`<ol id="b_results"></ol><li class="b_pag"><a href="${url}">2</a>
    <a href="${bing}">Previous page</a></li>`, url);
  assert.deepEqual(page.pages, [{ title: '上一页', url: bing }]);
});

test('Bing number and Next links to the same page differ only in tracking and appear once', () => {
  const page = extract(`<ol id="b_results"></ol><li class="b_pag">
    <a href="${bing}&amp;first=1&amp;FPIG=old">1</a>
    <a href="${bing}&amp;first=11&amp;FPIG=page">2</a>
    <a href="https://www.bing.com/search?q=ctf+site%3A52pojie.cn&amp;first=11&amp;FORM=PORE">Next</a>
    <a href="${bing}&amp;first=21">3</a></li>`);
  assert.deepEqual(page.pages.map(item => item.title), ['2', '3']);
  const nextOnly = extract(`<ol id="b_results"></ol><li class="b_pag"><a href="${bing}&amp;first=11">Next</a></li>`);
  assert.equal(nextOnly.pages[0].title, '下一页');
});


// Regression break: selecting only h2 > a loses the heading's ancestor link on mobile.
for (const layout of ['desktop', 'mobile']) {
  for (const wrapped of [false, true]) {
    test(`task2: ${layout} ${wrapped ? 'wrapped' : 'direct'} heading extracts the same safe topic`, () => {
      const target = 'https://www.52pojie.cn/thread-1536868-1-1.html';
      const href = wrapped ? bingLink(target) : target;
      const card = layout === 'desktop' ? item(href, '下载 qBittorrent', '工具介绍') : mobileItem(href, '下载 qBittorrent', '工具介绍');
      const page = extract(`<ol id="b_results">${card}</ol>`);
      assert.deepEqual(page.items, [{ title: '下载 qBittorrent', url: target, meta: '工具介绍' }]);
      assert.equal(page.state, 'ready');
    });
  }
}

// Regression break: an unknown card cannot become a claim that the query has no matches.
test('task2: unknown cards mixed with recognized external cards remain unsupported when no topic was extracted', () => {
  const page = extract(`<ol id="b_results">${item('https://example.com/', '外站')}
    <li class="b_algo"><section><a href="https://www.52pojie.cn/thread-42-1-1.html">新布局标题</a></section></li></ol>`);
  assert.equal(page.state, 'unsupported');
  assert.equal(page.emptyReason, '');
  assert.deepEqual(page.items, []);
});

// Regression break: filtering off-site links must retain the difference between no safe topics and no cards.
test('task2: known off-site cards report no_topics and an empty result container reports no_results', () => {
  const external = extract(`<ol id="b_results">${item('https://www.python.org/', 'Python')}</ol>`);
  assert.equal(external.emptyReason, 'no_topics');
  assert.equal(external.state, 'ready');
  assert.deepEqual(external.items, []);
  const empty = extract('<ol id="b_results"></ol>');
  assert.equal(empty.emptyReason, 'no_results');
  assert.equal(empty.state, 'ready');
});


// Review F1: a new card class must not turn a visible result into a claim of zero matches.
for (const mixed of [false, true]) {
  test(`task2 review: unknown card class ${mixed ? 'mixed with external cards' : 'alone'} remains unsupported`, () => {
    const page = extract(`<ol id="b_results">${mixed ? item('https://example.com/', '站外结果') : ''}
      <li class="new-card"><h2><a href="https://www.52pojie.cn/thread-42-1-1.html">真实帖子</a></h2></li></ol>`);
    assert.equal(page.state, 'unsupported');
    assert.equal(page.emptyReason, '');
    assert.deepEqual(page.items, []);
  });
}

test('task2 review: visible unfamiliar text cards remain unsupported without requiring the old heading shape', () => {
  const page = extract('<ol id="b_results"><section class="new-card"><p>新的结果卡片</p></section></ol>');
  assert.equal(page.state, 'unsupported');
  assert.equal(page.emptyReason, '');
});

// Guard the real empty-state boundary while recognizing unfamiliar visible cards.
test('task2 review: known empty markup ignores hidden cards, script text and empty layout wrappers', () => {
  const page = extract(`<ol id="b_results"><li class="b_no"><h1>没有找到相关结果</h1></li>
    <li class="new-card" hidden><a href="https://www.52pojie.cn/thread-42-1-1.html">隐藏结果</a></li>
    <script>window.cachedResult = "stale title";</script><div class="layout"></div></ol>`);
  assert.equal(page.state, 'ready');
  assert.equal(page.emptyReason, 'no_results');
  assert.deepEqual(page.items, []);
});


test('task2 review: wrappers around recognized external cards retain no_topics', () => {
  const page = extract(`<ol id="b_results"><div class="layout">${item('https://example.com/', '站外结果')}</div>
    <li class="b_pag"><a href="${bing}&amp;first=11">Next</a></li></ol>`);
  assert.equal(page.state, 'ready');
  assert.equal(page.emptyReason, 'no_topics');
  assert.equal(page.pages.length, 1);
});
