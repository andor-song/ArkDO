// Execute the shipped DOM extractor against HTML, not a mock of the parser.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
function load(file, name) {
  const path = new URL(file, root);
  if (!existsSync(path)) return undefined;
  const source = readFileSync(path, 'utf8').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  const ctx = vm.createContext({});
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), ctx);
  return vm.runInContext(`typeof ${name} === 'undefined' ? undefined : ${name}`, ctx);
}
const Policy = load('services/site/nexus/NexusSitePolicy.ets', 'NexusSitePolicy');
const scriptFactory = load('services/site/nexus/NexusPageScript.ets', 'createNexusPageScript');
const mobileFactory = load('services/site/nexus/NexusPageScript.ets', 'createNexusMobileLayoutScript');
const actionFactory = load('services/site/nexus/NexusPageScript.ets', 'createNexusActionScript');
function extract(html, path = '/torrents.php', computedStyle = undefined) {
  assert.equal(typeof scriptFactory, 'function', 'production NexusPHP DOM extractor is required');
  const { document } = parseHTML(`<html><head><title>TangPT</title></head><body>${html}</body></html>`);
  const location = new URL(path, 'https://www.tangpt.top');
  return JSON.parse(vm.runInNewContext(scriptFactory(), { document, location, URL,
    getComputedStyle: computedStyle ?? (() => ({ display: 'block', visibility: 'visible' })) }));
}
const rows = `<table class="torrents"><tbody><tr><td>类型</td><td>标题</td><td><img alt="size"></td><td><img alt="seeders"></td></tr>
<tr><td>电影</td><td><table class="torrentname"><tr><td><a href="details.php?id=42&amp;hit=1" title="完整标题">标题…</a><br>1080p · 中文字幕</td></tr></table></td><td>3.2 GB</td><td>18</td></tr>
<tr><td>文档</td><td><table class="torrentname"><tr><td><a href="details.php?id=43">手册</a></td></tr></table></td><td>20 MB</td><td>2</td></tr></tbody></table>`;

test('only configured TangPT HTTPS hosts enter the native reader', () => {
  assert.ok(Policy, 'TangPT policy is required');
  for (const url of ['https://www.tangpt.top/', 'https://tangpt.top/torrents.php']) assert.equal(Policy.supports(url), true);
  for (const url of ['http://www.tangpt.top/', 'https://tangpt.top.evil.test/', 'https://evil.test/?next=https://www.tangpt.top',
    'https://user@www.tangpt.top/', 'https://www.tangpt.top:444/', 'javascript:alert(1)']) assert.equal(Policy.supports(url), false, url);
});

test('explicit webpage fallback bypasses native TangPT routing', () => {
  assert.equal(Policy.useNative('https://www.tangpt.top/torrents.php'), true);
  assert.equal(Policy.useNative('https://www.tangpt.top/torrents.php', false), false);
  assert.equal(Policy.useNative('https://example.test/torrents.php'), false);
  assert.equal(Policy.useNative('https://www.tangpt.top/download.php?id=42'), false);
  assert.equal(Policy.useNative('https://www.tangpt.top/details.php?id=42&passkey=PRIVATE'), false);
});

test('the native host only permits the TangPT login screen and its explicit form endpoint', () => {
  assert.equal(Policy.isLoginUrl('https://www.tangpt.top/login.php'), true);
  assert.equal(Policy.isLoginUrl('https://tangpt.top/login.php?next=%2F'), true);
  assert.equal(Policy.isLoginUrl('https://www.tangpt.top/login.php?next=%2F%3Fpasskey%3DPRIVATE'), false);
  assert.equal(Policy.isLoginUrl('https://www.tangpt.top/login.php?passkey=PRIVATE'), false);
  assert.equal(Policy.isLoginUrl('https://www.tangpt.top/login.php?pa%73skey=PRIVATE'), false);
  assert.equal(Policy.isLoginUrl('https://www.tangpt.top/login.php?action=logout'), false);
  assert.equal(Policy.isLoginSubmitUrl('https://www.tangpt.top/takelogin.php'), true);
  assert.equal(Policy.isLoginSubmitUrl('https://evil.test/takelogin.php'), false);
  assert.equal(Policy.isLoginSubmitUrl('https://www.tangpt.top/logout.php'), false);
  assert.equal(Policy.isLoginSubmitUrl('https://www.tangpt.top/takelogin.php?passkey=PRIVATE'), false);
});

test('top-level native requests allow scripted login submission only from the login document', () => {
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/torrents.php', 'GET', 'listing'), true);
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/torrents.php', 'POST', 'listing'), false);
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/takelogin.php', 'POST', 'login'), true);
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/takelogin.php', 'POST', 'listing'), false);
  assert.equal(Policy.allowsTopLevelRequest('https://evil.test/takelogin.php', 'POST', 'login'), false);
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/logout.php', 'GET', 'web'), true);
  assert.equal(Policy.allowsTopLevelRequest('https://evil.test/', 'GET', 'web'), true);
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/cdn-cgi/challenge-platform/id', 'POST', 'challenge'), true);
  assert.equal(Policy.allowsTopLevelRequest('https://www.tangpt.top/logout.php', 'GET', 'challenge'), false);
});

test('navigation allows display routes and rejects GET actions and credential URLs', () => {
  assert.ok(Policy);
  for (const path of ['/', '/index.php', '/torrents.php?search=%E6%96%87%E6%A1%A3&search_area=0&page=1',
    '/details.php?id=42&hit=1', '/forums.php?action=viewtopic&topicid=3&page=last#pid20',
    '/forums.php?action=viewforum&forumid=2']) assert.equal(Policy.isReadUrl('https://www.tangpt.top' + path), true, path);
  for (const path of ['/logout.php', '/download.php?id=42', '/forums.php?catchup=1', '/forums.php?action=delete&topicid=3',
    '/details.php?id=42&passkey=private', '/torrents.php?token=private', '/forums.php?action=viewtopic&action=delete',
    '/details.php?id=0', '/details.php?id=abc', '/torrents.php?%70asskey=private']) {
    assert.equal(Policy.isReadUrl('https://www.tangpt.top' + path), false, path);
  }
});

test('search stays on the supported host and encodes the whole query', () => {
  assert.ok(Policy);
  const result = new URL(Policy.searchUrl('中文 & page=100'));
  assert.equal(result.origin, 'https://www.tangpt.top');
  assert.equal(result.searchParams.get('search'), '中文 & page=100');
  assert.equal(result.searchParams.has('page'), false);
});

test('search truncation never splits a Unicode pair or throws on pasted malformed Unicode', () => {
  for (const query of ['a'.repeat(119) + '😀', '😀'.repeat(100), 'bad\ud800text']) {
    const url = Policy.searchUrl(query);
    assert.equal(Policy.isReadUrl(url), true);
    assert.ok(new URL(url).searchParams.get('search').length <= 120);
  }
});

test('forum search preserves its board, resets pagination and encodes literal query characters', () => {
  const board = 'https://www.tangpt.top/forums.php?action=viewforum&forumid=2&page=4&sort=lastpostdesc';
  const query = '中文 C++ & action=delete';
  const result = Policy.forumSearchUrl(board, query);
  assert.equal(Policy.isReadUrl(result), true);
  const url = new URL(result);
  assert.equal(url.pathname, '/forums.php');
  assert.equal(url.searchParams.get('action'), 'viewforum');
  assert.equal(url.searchParams.get('forumid'), '2');
  assert.equal(url.searchParams.has('page'), false);
  assert.equal(Policy.searchQuery(result), query);
  assert.equal(Policy.searchQuery(Policy.forumSearchUrl(board, '')), '');
  for (const input of ['😀'.repeat(100), 'broken\ud800']) {
    assert.equal(Policy.isReadUrl(Policy.forumSearchUrl(board, input)), true);
  }
  for (const address of ['https://www.tangpt.top/torrents.php',
    'https://www.tangpt.top/forums.php?action=viewtopic&topicid=2',
    'https://example.com/forums.php?action=viewforum&forumid=2']) {
    assert.equal(Policy.forumSearchUrl(address, query), '');
  }
});

test('login is detected without reading password or hidden form values', () => {
  const dto = extract(`<table class="mainouter" width="1200"><tr><td><form id="login-form" action="takelogin.php" method="post">
    <input name="username" value="PRIVATE_USER"><input type="password" value="PRIVATE_PASSWORD"><input type="hidden" name="response" value="PRIVATE_HASH">
    <button>登录</button></form></td></tr></table>`, '/login.php');
  assert.equal(dto.kind, 'login');
  assert.equal(dto.items.length, 0);
  assert.doesNotMatch(JSON.stringify(dto), /PRIVATE_/);
});

test('mobile layout is injected on TangPT pages and nowhere else', () => {
  assert.equal(typeof mobileFactory, 'function', 'TangPT mobile layout script is required');
  const apply = address => {
    const { document } = parseHTML('<html><head></head><body><table class="mainouter"><tr><td><table class="torrents"></table></td></tr></table></body></html>');
    const location = new URL(address);
    vm.runInNewContext(mobileFactory(), { document, location });
    return document.getElementById('arkdo-mobile-layout')?.textContent ?? '';
  };
  const homeCss = apply('https://www.tangpt.top/');
  const listCss = apply('https://www.tangpt.top/torrents.php');
  const loginCss = apply('https://www.tangpt.top/login.php');
  assert.match(homeCss, /@media\s*\(max-width:\s*600px\)/);
  assert.match(homeCss, /table\.mainouter table\.main[^}]*table-layout:fixed!important/);
  assert.match(homeCss, /table\.mainouter \.nowrap/);
  assert.match(listCss, /table\.torrents/);
  assert.match(loginCss, /form input/);
  assert.equal(apply('https://evil.test/'), '');
  assert.equal(apply('https://www.tangpt.top/download.php?id=42'), '');
});

test('mobile webpage mode supplies a viewport and fits the actual quick reply textarea', () => {
  const { document } = parseHTML('<html><head></head><body><form id="compose"><textarea name="body" style="width:450px"></textarea></form></body></html>');
  const location = new URL('https://www.tangpt.top/forums.php?action=viewtopic&topicid=7');
  vm.runInNewContext(mobileFactory(), { document, location });
  vm.runInNewContext(mobileFactory(), { document, location });
  assert.equal(document.querySelectorAll('meta[name="viewport"]').length, 1);
  assert.match(document.querySelector('meta[name="viewport"]').getAttribute('content'), /width=device-width/);
  assert.match(document.getElementById('arkdo-mobile-layout').textContent, /textarea/);
});

test('native actions reflect controls actually present without reading their fields', () => {
  const detail = extract(`<div id="kdescr">正文</div><a class="index" href="download.php?id=42">下载</a>
    <a id="bookmark0" href="javascript: bookmark(42,0);"><img class="bookmark"></a>`, '/details.php?id=42');
  assert.deepEqual(detail.actions, ['download', 'bookmark']);
  const topic = extract(`<div id="pid10body">正文</div><form id="compose" method="post" action="?action=post">
    <textarea name="body">PRIVATE_DRAFT</textarea><input type="hidden" value="PRIVATE_TOKEN"></form>`,
    '/forums.php?action=viewtopic&topicid=7');
  assert.deepEqual(topic.actions, ['reply']);
  assert.doesNotMatch(JSON.stringify(topic), /PRIVATE_/);
  assert.deepEqual(extract('<div id="kdescr">没有权限控件</div>', '/details.php?id=42').actions, []);
});

test('reply and bookmark actions reveal real controls while only an explicit download action clicks', () => {
  assert.equal(typeof actionFactory, 'function');
  const { document } = parseHTML(`<html><body><div id="kdescr">正文</div><a id="download" href="download.php?id=42">下载</a>
    <a id="bookmark0" href="javascript: bookmark(42,0);">收藏</a><form id="compose"><textarea name="body">PRIVATE_DRAFT</textarea></form></body></html>`);
  let clicks = 0;
  const scrolled = [];
  for (const node of document.querySelectorAll('*')) {
    node.click = () => { clicks++; };
    node.scrollIntoView = () => { scrolled.push(node.id); };
  }
  for (const action of ['bookmark', 'reply']) {
    const location = new URL('https://www.tangpt.top/' + (action === 'reply' ? 'forums.php?action=viewtopic&topicid=7' : 'details.php?id=42'));
    vm.runInNewContext(actionFactory(action), { document, location, URL });
  }
  assert.deepEqual(scrolled, ['bookmark0', 'compose']);
  assert.equal(clicks, 0);
  const location = new URL('https://www.tangpt.top/details.php?id=42');
  vm.runInNewContext(actionFactory('download'), { document, location, URL });
  assert.equal(clicks, 1);
  vm.runInNewContext(actionFactory('anything'), { document, location, URL });
  assert.equal(clicks, 1);
});

test('security challenges and unknown structures never masquerade as empty lists', () => {
  assert.equal(extract('<div id="cf-chl-widget">检查浏览器</div>').kind, 'challenge');
  assert.equal(extract('<h1>无权限</h1><p>请联系管理员</p>').kind, 'unsupported');
  assert.equal(extract('<table class="torrents"><tr><td>标题</td></tr></table>').kind, 'listing');
});

test('nested torrent rows yield one item each with full titles and labelled column values', () => {
  const dto = extract(rows);
  assert.equal(dto.kind, 'listing');
  assert.equal(dto.items.length, 2);
  assert.equal(dto.items[0].title, '完整标题');
  assert.equal(dto.items[0].url, 'https://www.tangpt.top/details.php?id=42&hit=1');
  assert.match(dto.items[0].meta, /体积.*3\.2 GB/);
  assert.match(dto.items[0].meta, /做种.*18/);
  assert.equal(dto.items[1].title, '手册');
});

test('nested torrent rows skip empty icon links before selecting the actual title', () => {
  const dto = extract(`<table class="torrents"><tr><td>标题</td></tr><tr><td><table class="torrentname"><tr><td>
    <a href="details.php?id=42"><img src="/icon.png"></a><a href="details.php?id=42">真实标题</a>
    </td></tr></table></td></tr></table>`);
  assert.equal(dto.items.length, 1);
  assert.equal(dto.items[0].title, '真实标题');
});

test('pagination preserves filters and drops downloads, foreign hosts and passkeys', () => {
  const dto = extract(`${rows}<p class="nexus-pagination"><a href="?search=movie&amp;page=1">下一页</a>
    <a href="download.php?id=42">下载</a><a href="https://evil.test/torrents.php?page=2">3</a>
    <a href="?page=4&amp;passkey=PRIVATE_KEY">5</a></p>`, '/torrents.php?search=movie');
  assert.deepEqual(dto.pages, [{ title: '下一页', url: 'https://www.tangpt.top/torrents.php?search=movie&page=1' }]);
});

test('pagination rejects links that change or drop the current search and category', () => {
  const dto = extract(`${rows}<p class="nexus-pagination">
    <a href="?page=1&amp;cat=1&amp;search=manual">下一页</a>
    <a href="?search=movie&amp;cat=1&amp;page=2">错误搜索</a>
    <a href="?search=manual&amp;cat=2&amp;page=3">错误分类</a>
    <a href="?page=4">丢失筛选</a></p>`, '/torrents.php?search=manual&cat=1');
  assert.deepEqual(dto.pages.map(p => p.title), ['下一页']);
});

test('forum topic pagination tolerates the redundant forum id but retains topic identity', () => {
  const dto = extract(`<div id="pid10body">主题正文</div><p>
    <a href="?action=viewtopic&amp;topicid=7&amp;page=1">2</a>
    <a href="?action=viewtopic&amp;topicid=8&amp;page=1">其他主题</a>
    <a href="?action=viewforum&amp;forumid=2&amp;page=1">版块</a></p>`,
    '/forums.php?action=viewtopic&forumid=2&topicid=7');
  assert.deepEqual(dto.pages, [{ title: '2', url: 'https://www.tangpt.top/forums.php?action=viewtopic&topicid=7&page=1' }]);
});

test('forum links to the last reply and author-filtered pages remain readable', () => {
  const paths = ['/forums.php?action=viewtopic&topicid=7&page=last#last',
    '/forums.php?action=viewtopic&topicid=7&authorid=3&page=1',
    '/forums.php?action=viewforum&forumid=2&search=manual&sort=lastpostdesc&page=1'];
  for (const path of paths) assert.equal(Policy.isReadUrl('https://www.tangpt.top' + path), true, path);
  const dto = extract('<div id="pid99body"><a href="?action=viewtopic&amp;topicid=7&amp;authorid=3">只看该作者</a></div>', paths[0]);
  assert.equal(dto.kind, 'detail');
  assert.equal(dto.blocks.find(b => b.type === 'link').url, 'https://www.tangpt.top/forums.php?action=viewtopic&topicid=7&authorid=3');
});

test('public article links remain clickable without exporting credentials or actions', () => {
  const dto = extract(`<div id="kdescr"><a href="https://example.org/guide?q=mobile#usage">使用指南</a>
    <a href="https://example.org/?access_token=PRIVATE_KEY">认证链接</a>
    <a href="javascript:alert(1)">脚本</a><a href="https://user:PRIVATE_KEY@example.org/">凭据</a>
    <a href="logout.php">退出</a></div>`, '/details.php?id=42');
  assert.deepEqual(dto.blocks.filter(b => b.type === 'webLink'), [
    { type: 'webLink', text: '使用指南', url: 'https://example.org/guide?q=mobile#usage' }
  ]);
  assert.equal(Policy.isPublicLink('https://example.org/guide?q=mobile#usage'), true);
  for (const address of ['javascript:alert(1)', 'https://user:private@example.org/', 'https://127.0.0.1/private',
    'https://example.org/?pa%73skey=PRIVATE', 'https://www.tangpt.top/logout.php']) {
    assert.equal(Policy.isPublicLink(address), false, address);
  }
  assert.doesNotMatch(JSON.stringify(dto), /PRIVATE_KEY/);
});

test('forum list metadata comes from the outer topic row without duplicating the title or pager', () => {
  const dto = extract(`<table><tr><td class="rowfollow"><table><tr><td>图标</td><td>
    <a href="?action=viewtopic&amp;forumid=2&amp;topicid=7">手机交流</a>
    <font>[<a href="?action=viewtopic&amp;topicid=7&amp;page=0">1</a> <a href="?action=viewtopic&amp;topicid=7&amp;page=1">2</a>]</font>
    </td></tr></table></td><td class="rowfollow"><a href="userdetails.php?id=3">作者甲</a><br>2026-11-25</td>
    <td class="rowfollow">12 / 345</td><td class="rowfollow">昨天<br>回复者乙</td></tr></table>`,
    '/forums.php?action=viewforum&forumid=2');
  assert.equal(dto.items.length, 1);
  assert.match(dto.items[0].meta, /作者甲.*2026-11-25/s);
  assert.match(dto.items[0].meta, /12.*345/);
  assert.match(dto.items[0].meta, /回复者乙/);
  assert.doesNotMatch(dto.items[0].meta, /手机交流|\[1 2\]/);
});

test('forum posts keep their actual floor, author and timestamp on later pages', () => {
  const dto = extract(`<h1>手机交流</h1><div><table id="pid99"><tr><td class="embedded">
    <a href="?action=viewtopic&amp;topicid=7&amp;page=p99#pid99">#99</a> 由 <a href="userdetails.php?id=3">作者甲</a> 于 2026-11-25 12:00
    | <a href="?action=viewtopic&amp;topicid=7&amp;authorid=3">只看该作者</a></td>
    <td class="embedded"><font class="big">第<b>21</b>楼</font><a href="#top">返回顶部</a></td></tr></table></div>
    <div id="pid99body"><p>第二页正文</p></div>`, '/forums.php?action=viewtopic&topicid=7&page=1');
  assert.equal(dto.blocks[0].type, 'postHeader');
  assert.match(dto.blocks[0].text, /21.*作者甲.*2026-11-25 12:00/s);
  assert.doesNotMatch(dto.blocks[0].text, /只看该作者|返回顶部|回复 1$/);
});

test('forum topic title prefers its top anchor over enclosing breadcrumbs', () => {
  const dto = extract('<h1><a href="forums.php">不可躺 论坛</a>--&gt;' +
    '<a href="?action=viewforum&amp;forumid=2">手机交流</a><b>--&gt;</b><span id="top">鸿蒙客户端讨论</span></h1>' +
    '<div id="pid99body"><p>帖子正文</p></div>', '/forums.php?action=viewtopic&topicid=7');
  assert.equal(dto.kind, 'detail');
  assert.equal(dto.title, '鸿蒙客户端讨论');
});

test('torrent detail titles retain direct top headings and ordinary heading fallback', () => {
  for (const heading of ['<h1 id="top">示例资源标题</h1>', '<h1>示例资源标题</h1>']) {
    const dto = extract(heading + '<div id="kdescr"><p>资源简介</p></div>', '/details.php?id=42');
    assert.equal(dto.kind, 'detail');
    assert.equal(dto.title, '示例资源标题');
  }
});

test('forum edit metadata omits same-origin CSS sprites without splitting its text', () => {
  for (const source of ['pic/trans.gif', '/pic/trans.gif?v=2', 'https://www.tangpt.top/pic/trans.gif?theme=dark']) {
    const dto = extract('<div id="pid99body"><p>帖子正文</p><br><p><font class="small">最后被 ' +
      '<span class="nowrap"><a href="userdetails.php?id=3"><b>happyoneday</b></a>' +
      `<img class="star" src="${source}" alt="Donor" width="16" height="16"></span> 编辑于1月3天前</font></p></div>`,
    '/forums.php?action=viewtopic&topicid=7');
    assert.deepEqual(dto.blocks.filter(block => block.type === 'text').map(block => block.text),
      ['帖子正文', '最后被 happyoneday 编辑于1月3天前'], source);
    assert.equal(dto.blocks.filter(block => block.type === 'image').length, 0, source);
  }
});

test('sprite filtering preserves body images, small artwork and linked image-host pictures', () => {
  const dto = extract(`<div id="pid99body"><img src="/pic/cover.jpg">
    <img src="/pic/small.png" width="16" height="16">
    <img src="https://img.example.org/pic/trans.gif">
    <a href="https://img.example.org/view/42"><img src="https://img.example.org/cover.jpg"></a>
    <img data-src="https://img.example.org/lazy.jpg" src="/pic/trans.gif"></div>`,
  '/forums.php?action=viewtopic&topicid=7');
  assert.deepEqual(dto.blocks.filter(block => block.type === 'image').map(block => block.url), [
    'https://www.tangpt.top/pic/cover.jpg', 'https://www.tangpt.top/pic/small.png',
    'https://img.example.org/pic/trans.gif', 'https://img.example.org/cover.jpg', 'https://img.example.org/lazy.jpg'
  ]);
  const small = dto.blocks.find(block => block.url.endsWith('/pic/small.png'));
  assert.equal(small.width, 16);
  assert.equal(small.height, 16);
});

test('closed details keep only their summary visible until opened in the real webpage', () => {
  const dto = extract(`<div id="kdescr"><details><summary>剧透内容</summary><p>HIDDEN_SPOILER</p></details>
    <details open><summary>展开的内容</summary><p>正常正文</p></details></div>`, '/details.php?id=42');
  assert.match(JSON.stringify(dto), /剧透内容|正常正文/);
  assert.doesNotMatch(JSON.stringify(dto), /HIDDEN_SPOILER/);
});

test('tracking images and credential fragments or link labels never enter native content', () => {
  const secret = 'PRIVATE_KEY';
  const dto = extract(`<h1 id="top">资源</h1><div id="kdescr"><img src="/pic/cover.jpg">
    <img src="https://evil.test/track/${secret}.jpg"><img src="https://127.0.0.1/private.jpg">
    <a href="download.php?id=42&amp;passkey=${secret}">https://www.tangpt.top/download.php?id=42&amp;passkey=${secret}</a>
    <a href="details.php?id=43#passkey=${secret}">下一条</a></div>`, '/details.php?id=42');
  assert.deepEqual(dto.blocks.filter(b => b.type === 'image').map(b => b.url), ['https://www.tangpt.top/pic/cover.jpg']);
  assert.doesNotMatch(JSON.stringify(dto), /PRIVATE_KEY/);
  assert.equal(Policy.isReadUrl(`https://www.tangpt.top/details.php?id=42#passkey=${secret}`), false);
});

test('linked external and lazy images survive extraction with dimensions and public resize queries', () => {
  const dto = extract('<div id="kdescr"><a href="https://img.example.org/view/42">' +
    '<img data-src="https://img.example.org/cover.jpg?width=900" src="/blank.gif" width="600" height="900"></a>' +
    '<p>正文</p><picture><source srcset="https://img.example.org/a.webp 1x, https://img.example.org/b.webp 2x">' +
    '<img></picture><img src="//img.example.org/screen.png"></div>', '/details.php?id=42');
  const images = dto.blocks.filter(block => block.type === 'image');
  assert.deepEqual(images.map(block => block.url), [
    'https://img.example.org/cover.jpg?width=900', 'https://img.example.org/b.webp', 'https://img.example.org/screen.png'
  ]);
  assert.equal(images[0].width, 600);
  assert.equal(images[0].height, 900);
  assert.ok(images.every(block => Policy.isImageUrl(block.url)));
  for (const url of ['https://127.0.0.1/a.jpg', 'https://user:secret@img.example.org/a.jpg',
    'https://img.example.org/a.jpg?pa%73skey=secret', 'https://img.example.org/a.jpg#token=secret',
    'https://img.example.org/download.php?id=42', 'file:///data/a.jpg']) assert.equal(Policy.isImageUrl(url), false, url);
});

test('home keeps recommendation posters alongside news without extracting account panels', () => {
  const dto = extract('<table class="mainouter"><tr><td><div>PRIVATE_ACCOUNT</div>' +
    '<h2>热门</h2><a href="details.php?id=42" title="电影标题"><img alt="poster" src="https://img.example.org/42.jpg"></a>' +
    '<a href="details.php?id=42"><img alt="poster" src="https://img.example.org/42.jpg"></a>' +
    '<a href="userdetails.php?id=2"><img src="/avatar.jpg"></a>' +
    '<div id="news"><h2>公告标题</h2><p>公告正文</p></div></td></tr></table>', '/');
  assert.equal(dto.kind, 'home');
  assert.deepEqual(dto.items, [{ title: '电影标题', url: 'https://www.tangpt.top/details.php?id=42',
    meta: '', imageUrl: 'https://img.example.org/42.jpg' }]);
  assert.deepEqual(dto.blocks.map(block => block.text), ['公告标题', '公告正文']);
  assert.doesNotMatch(JSON.stringify(dto), /PRIVATE_ACCOUNT|avatar/);
});

test('torrent listing retains its separate popular posters including the actual image proxy shape', () => {
  const dto = extract('<table class="mainouter"><tr><td><h2>热门</h2>' +
    '<a href="details.php?id=55&amp;hit=1"><img alt="poster" src="https://dbimgs.audiences.me/?url=https%3A%2F%2Fimg.example.org%2Fcover.jpg"></a>' +
    '<a href="details.php?id=56"><img alt="poster" src="https://m.media-amazon.com/images/a.jpg"></a>' +
    rows + '</td></tr></table>');
  assert.equal(dto.kind, 'listing');
  assert.equal(dto.items.length, 2);
  assert.deepEqual(dto.featured.map(item => item.url), ['https://www.tangpt.top/details.php?id=55&hit=1',
    'https://www.tangpt.top/details.php?id=56']);
  assert.ok(dto.featured.every(item => Policy.isImageUrl(item.imageUrl)));
  assert.equal(Policy.isImageUrl('https://dbimgs.audiences.me/?passkey=secret'), false);
  assert.equal(Policy.isImageUrl('https://unknown.example.org/?url=image'), false);
});

test('table metadata folds display-only line breaks and keeps every metric', () => {
  const dto = extract('<table class="torrents"><tr><td>标题</td><td>大小</td><td>时间</td><td>做种</td></tr>' +
    '<tr><td><a href="details.php?id=42">电影</a></td><td>17.55<br>GB</td><td>8月<br>5天</td><td>120</td></tr></table>');
  assert.equal(dto.items[0].meta, '体积 17.55 GB · 时间 8月 5天 · 做种 120');
});

test('body retains headings, quotes and lists around images', () => {
  const dto = extract('<div id="kdescr"><h2>简介</h2><blockquote>引用</blockquote><ul><li>第一条</li></ul>' +
    '<pre>command --help</pre><p>说明</p></div>', '/details.php?id=42');
  assert.deepEqual(dto.blocks.map(block => block.type), ['heading', 'quote', 'listItem', 'code', 'text']);
});

test('encoded credential query keys and password values are redacted from ordinary prose', () => {
  const dto = extract(`<h1 id="top">资源</h1><div id="kdescr"><p>凭据 https://www.tangpt.top/x?pa%73skey=ENCODED_SECRET</p>
    <p>https://www.tangpt.top/x?password=PLAIN_SECRET</p></div>`, '/details.php?id=42');
  assert.doesNotMatch(JSON.stringify(dto), /ENCODED_SECRET|PLAIN_SECRET/);
});

test('oversized forum topics truncate blocks at the display limit instead of exceeding it', () => {
  const posts = Array.from({ length: 10 }, (_, i) => `<div id="pid${i + 1}body">${'<p>长主题正文</p>'.repeat(45)}</div>`).join('');
  const dto = extract(posts, '/forums.php?action=viewtopic&topicid=7');
  assert.equal(dto.kind, 'detail');
  assert.ok(dto.blocks.length <= 400);
});

test('hidden login forms and inline CAPTCHA widgets do not replace known native content', () => {
  const forms = `<form hidden action="takelogin.php"><input name="username"><input type="password"></form>
    <form action="https://evil.test/takelogin.php"><input name="username"><input type="password"></form>`;
  assert.equal(extract(rows + forms).kind, 'listing');
  assert.equal(extract('<h1 id="top">资源</h1><div id="kdescr">正文</div><div class="g-recaptcha"></div>', '/details.php?id=42').kind, 'detail');
});

test('stylesheet-hidden text, login forms and challenge widgets are excluded using computed styles', () => {
  const hiddenBySheet = (element) => element.classList?.contains('css-hidden')
    ? { display: 'none', visibility: 'visible' }
    : { display: 'block', visibility: 'visible' };
  const dto = extract(`<h1 id="top">资源</h1><div id="kdescr"><p>正常正文</p>
    <span class="css-hidden">HIDDEN_SECRET</span>
    <a href="details.php?id=43">下一条<span class="css-hidden">NESTED_SECRET</span></a>
    <form class="css-hidden" action="takelogin.php"><input name="username"><input type="password"></form>
    <div class="css-hidden cf-turnstile">验证表单</div></div>`, '/details.php?id=42', hiddenBySheet);
  assert.equal(dto.kind, 'detail');
  assert.doesNotMatch(JSON.stringify(dto), /HIDDEN_SECRET|NESTED_SECRET|验证表单/);
  assert.match(JSON.stringify(dto), /正常正文/);
});

test('common desktop shells and navigation links alone never turn errors into valid content', () => {
  assert.equal(extract('<table class="mainouter"><tr><td>错误：帐号被禁用</td></tr></table>', '/index.php').kind, 'unsupported');
  assert.equal(extract('<h1>主题不存在</h1><a href="?action=viewforum&amp;forumid=2">返回版块</a>',
    '/forums.php?action=viewtopic&topicid=7').kind, 'unsupported');
});

test('classic recent news extracts visible announcements without account or chat sections', () => {
  const dto = extract(`<table class="mainouter"><tr><td id="outer">
    <div>PRIVATE_ACCOUNT</div><table class="main"><tr><td class="embedded">
    <h2>最近消息 <a href="news.php">管理</a></h2><table width="100%"><tr><td class="text"><div>
    <a href="javascript: klappe_news('a123')"><img id="pica123">2026-11-25 <b>手机阅读公告</b></a>
    <div id="ka123" style="display: block;"><p>公告正文</p><a href="forums.php?action=viewtopic&amp;topicid=7">讨论</a>
      <form><input value="PRIVATE_FORM">PRIVATE_FORM</form></div>
    <a href="javascript: klappe_news('a122')"><b>折叠的公告</b></a><div id="ka122" style="display:none">PRIVATE_HIDDEN</div>
    </div></td></tr></table><h2>群聊区</h2><table><tr><td>PRIVATE_CHAT</td></tr></table>
    </td></tr></table></td></tr></table>`, '/');
  assert.equal(dto.kind, 'home');
  assert.deepEqual(dto.blocks.map(b => b.text), ['手机阅读公告', '公告正文', '讨论']);
  assert.equal(dto.blocks[0].type, 'heading');
  assert.equal(dto.blocks[2].url, 'https://www.tangpt.top/forums.php?action=viewtopic&topicid=7');
  assert.doesNotMatch(JSON.stringify(dto), /PRIVATE_|折叠的公告/);
});

test('classic news requires an announcement toggle paired with its own visible body', () => {
  const shell = content => `<table class="mainouter"><tr><td><table class="main"><tr><td class="embedded">
    <h2>最近消息</h2><table><tr><td class="text">${content}</td></tr></table></td></tr></table></td></tr></table>`;
  for (const content of [
    '<p>错误：没有访问权限</p>',
    '<a href="javascript: other(\'a1\')"><b>标题</b></a><div id="ka1">错误正文</div>',
    '<a href="javascript: klappe_news(\'a1\')"><b>标题</b></a><div id="ka2">不匹配的正文</div>',
    '<a href="javascript: klappe_news(\'a1\')"><b>标题</b></a><div id="ka1" hidden>隐藏的正文</div>'
  ]) assert.equal(extract(shell(content), '/index.php').kind, 'unsupported');
});

test('details extract readable blocks in order and omit active content and forms', () => {
  const dto = extract(`<h1 id="top">示例资源</h1><table><tr><td class="rowhead">体积</td><td class="rowfollow">3.2 GB</td></tr></table>
    <div id="kdescr"><h2>简介</h2><p>第一段<br>第二行 <strong>重点</strong></p><script>PRIVATE_SCRIPT</script>
    <form><input value="PRIVATE_VALUE">PRIVATE_FORM</form><p>末段</p><img src="/pic/cover.jpg"><a href="download.php?id=42&amp;passkey=PRIVATE_KEY">下载</a></div>`, '/details.php?id=42');
  assert.equal(dto.kind, 'detail');
  assert.equal(dto.title, '示例资源');
  assert.match(dto.meta, /体积.*3\.2 GB/);
  assert.deepEqual(dto.blocks.filter(b => b.type !== 'image').map(b => b.text), ['简介', '第一段\n第二行 重点', '末段', '下载']);
  assert.equal(dto.blocks.find(b => b.type === 'image').url, 'https://www.tangpt.top/pic/cover.jpg');
  assert.doesNotMatch(JSON.stringify(dto), /PRIVATE_|javascript:/);
});

test('forum relative query links and post bodies have distinct native representations', () => {
  const list = extract(`<table><tr><td><a href="?action=viewtopic&amp;topicid=7">手机交流</a></td><td>12 回复</td></tr>
    <tr><td><a href="?action=delete&amp;topicid=7">删除</a></td></tr></table>`, '/forums.php?action=viewforum&forumid=2');
  assert.equal(list.kind, 'listing');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].url, 'https://www.tangpt.top/forums.php?action=viewtopic&topicid=7');
  const detail = extract('<h1><a id="top">手机交流</a></h1><table id="pid10"><tr><td>发帖人</td></tr></table><div id="pid10body"><p>你好，鸿蒙。</p></div>',
    '/forums.php?action=viewtopic&topicid=7');
  assert.equal(detail.kind, 'detail');
  assert.ok(detail.blocks.some(b => b.text === '你好，鸿蒙。'));
});

test('extractor refuses an unexpected document origin', () => {
  assert.equal(typeof scriptFactory, 'function');
  const { document } = parseHTML(rows);
  const dto = JSON.parse(vm.runInNewContext(scriptFactory(), { document, location: new URL('https://evil.test/torrents.php'), URL }));
  assert.equal(dto.kind, 'unsupported');
  assert.equal(dto.items.length, 0);
});
