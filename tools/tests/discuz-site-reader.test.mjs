import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

// Execute the shipped extractor and reader against small, synthetic Discuz documents.
const root = new URL('../../entry/src/main/ets/services/site/', import.meta.url);
const context = vm.createContext({});
for (const file of ['discuz/DiscuzSitePolicy', 'discuz/DiscuzPageScript', 'nexus/NexusSitePolicy', 'nexus/NexusReaderSession']) {
  const source = readFileSync(new URL(`${file}.ets`, root), 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
}
const Policy = vm.runInContext('DiscuzSitePolicy', context);
const Reader = vm.runInContext('NexusReaderSession', context);
const factory = vm.runInContext('createDiscuzPageScript', context);
const origin = 'https://www.52pojie.cn';
const home = `${origin}/forum.php`;
const topic = `${origin}/thread-42-1-1.html`;
const listing = `${origin}/forum-16-1.html`;

function extract(body, path = topic, title = '阅读测试 - 吾爱破解 - 52pojie.cn', computedStyle) {
  const { document } = parseHTML(`<html><head><title>${title}</title></head><body>${body}</body></html>`);
  // An accidental account read or network call must fail loudly.
  Object.defineProperty(document, 'cookie', { get() { throw new Error('cookie access forbidden'); } });
  for (const input of document.querySelectorAll('input,textarea,select')) {
    Object.defineProperty(input, 'value', { get() { throw new Error('form value access forbidden'); } });
  }
  const location = new URL(path, origin);
  const raw = vm.runInNewContext(factory(), { document, location, URL,
    getComputedStyle: computedStyle ?? (() => ({ display: 'block', visibility: 'visible' })),
    fetch() { throw new Error('network access forbidden'); } });
  return { page: JSON.parse(raw), raw, url: location.href };
}
function accepted(result) {
  const session = new Reader(result.url);
  const page = session.decode(session.token(), result.url, result.url, result.raw);
  assert.ok(page, `extraction must survive production reader validation: ${result.raw.slice(0,1200)}`);
  return page;
}
function post(content, id = 123, author = '测试作者') {
  return `<div id="post_${id}" class="plhin"><div class="authi"><a class="xw1">${author}</a></div>
    <div class="pi"><strong><a><em>2</em></a></strong><em id="authorposton${id}">发表于 2026-11-25 10:00</em></div>
    <div id="postmessage_${id}">${content}</div></div>`;
}
function row(id = 42, author = '作者甲', guide = false) {
  return `<tr><th class="new"><a href="thread-${id}-1-1.html" class="xst">帖子 ${id}</a>
    <a href="thread-${id}-2-1.html">2</a></th>${guide ? '<td class="by"><a href="forum-16-1.html">软件区</a></td>' : ''}
    <td class="by"><cite><a>${author}</a></cite><em>2026-11-25 10:00</em></td>
    <td class="num"><a href="thread-${id}-1-1.html">12</a><em>345</em></td>
    <td class="by"><cite>最后回复者</cite><em>昨天</em></td></tr>`;
}

test('Discuz native routing accepts only known HTTPS hosts and read-only document paths', () => {
  for (const url of [home, listing, topic, `${origin}/forum.php?mod=guide&view=newthread`,
    `${origin}/forum.php?mod=viewthread&tid=42&extra=page%3D1&page=2`, `${topic}#pid123`]) {
    assert.equal(Policy.isReadUrl(url), true, url);
  }
  for (const url of ['http://www.52pojie.cn/forum.php', 'https://www.52pojie.cn.evil.test/forum.php',
    'https://evil.test/?url=https://www.52pojie.cn/', 'https://user@www.52pojie.cn/forum.php',
    `${origin}:444/forum.php`, `${origin}/forum.php?mod=post&action=newthread&fid=16`,
    `${origin}/forum.php?mod=attachment&aid=42`, `${origin}/home.php?mod=spacecp&ac=favorite`,
    `${origin}/forum.php?mod=viewthread&tid=42&tid=43`, `${origin}/forum.php?mod=viewthread`,
    `${origin}/forum.php?mod=viewthread&tid=42&token=SECRET`, `${topic}?delete=1`, `${topic}#password=SECRET`]) {
    assert.equal(Policy.isReadUrl(url), false, url);
  }
});

test('login permits the real login form without allowing encoded logout actions', () => {
  const login = `${origin}/member.php?mod=logging&action=login`;
  assert.equal(Policy.allowsTopLevelRequest(login, 'GET', 'listing'), true);
  assert.equal(Policy.allowsTopLevelRequest(`${login}&loginsubmit=yes&infloat=yes`, 'POST', 'login'), true);
  for (const action of ['logout', '%6cogout', 'delete', 'login&action=logout']) {
    const url = `${origin}/member.php?mod=logging&action=${action}`;
    assert.equal(Policy.allowsTopLevelRequest(url, 'GET', 'listing'), false, url);
    assert.equal(Policy.allowsTopLevelRequest(url, 'POST', 'login'), false, url);
  }
  assert.equal(Policy.allowsTopLevelRequest(topic, 'POST', 'detail'), false);
});

test('forum categories extract names and descriptions while rejecting arbitrary side links', () => {
  const result = extract(`<div id="chart"><p class="chart">今日: 12</p></div><div class="fl"><table class="fl_tb">
    <tr><td><h2><a href="forum-16-1.html">精品软件区</a></h2><p>软件介绍与讨论</p></td>
    <td><dt><a href="forum.php?mod=forumdisplay&fid=5">技术交流</a></dt><dd>逆向分析</dd></td></tr></table></div>
    <a href="member.php?mod=logging&action=logout">退出</a>`, home);
  const page = accepted(result);
  assert.equal(page.kind, 'listing');
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].title, '精品软件区');
  assert.equal(page.items[0].meta, '软件介绍与讨论');
  assert.match(page.meta, /今日: 12/);
});

test('topic rows keep author, time, complete counts, and do not create rows from page-number links', () => {
  const page = accepted(extract(`<div id="threadlist"><table><tbody id="stickthread_42">${row()}</tbody></table></div>`, listing));
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].title, '帖子 42');
  for (const text of ['作者甲', '2026-11-25 10:00', '回复 12', '浏览 345', '置顶']) assert.ok(page.items[0].meta.includes(text), text);
});

test('mobile responsive rows use the visible author and timestamp when desktop columns are hidden', () => {
  const html = `<div id="threadlist"><table>${row().replace('</th>',
    '<p class="res-ti"><a>移动作者</a><span> • </span>2026-11-26 12:00</p></th>')}</table></div>`;
  const page = accepted(extract(html, listing, '手机列表', node => ({
    display: node.matches('.by,.num') ? 'none' : 'block', visibility: 'visible'
  })));
  assert.match(page.items[0].meta, /移动作者.*2026-11-26 12:00/);
  assert.doesNotMatch(page.items[0].meta, /作者甲|回复 12|浏览 345/);
});

test('mobile post author falls back to visible responsive identity instead of the hidden sidebar', () => {
  const html = `<div id="post_123"><aside style="display:none"><div class="authi"><a class="xw1">隐藏作者</a></div></aside>
    <span class="res-author"><a>手机作者</a></span><em id="authorposton123">2026-11-26</em>
    <div id="postmessage_123">正文</div></div>`;
  const page = accepted(extract(html));
  assert.match(page.blocks[0].text, /^手机作者 · 2026-11-26/);
  assert.doesNotMatch(JSON.stringify(page), /隐藏作者/);
});

test('access notices preserve the actual reading restriction without form values', () => {
  const result = extract('<div id="messagetext">抱歉，本帖要求阅读权限高于 10 才能浏览<form><input value="SECRET"></form></div>');
  assert.equal(result.page.kind, 'login');
  assert.match(result.page.meta, /阅读权限高于 10/);
  assert.doesNotMatch(result.raw, /SECRET/);
});

// Controls below retain the public forum-16 markup, including the selected type's reset href.
const androidTypes = `<ul id="thread_types" class="ttp bm cl">
  <li id="ttp_all"><a href="forum-16-1.html">全部</a></li>
  <li><a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=typeid&amp;typeid=231">Windows<span class="xg1 num">46112</span></a></li>
  <li class="xw1 a"><a href="forum-16-1.html"><font color="red">Android</font><span class="xg1 num">16996</span></a></li>
  <li><a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=typeid&amp;typeid=234">Mac<span class="xg1 num">846</span></a></li>
  <li><a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=typeid&amp;typeid=233">其他<span class="xg1 num">4304</span></a></li></ul>`;
const androidSorts = `<div class="tf">
  <a id="filter_special" href="javascript:;">全部主题</a>
  <a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=lastpost&amp;orderby=lastpost&typeid=232" class="xi2">最新</a>
  <a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=heat&amp;orderby=heats&typeid=232" class="xi2">热门</a>
  <a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=hot" class="xi2">热帖</a>
  <a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=digest&amp;digest=1&typeid=232" class="xi2">精华</a>
  <a id="filter_dateline" href="javascript:;">更多</a></div>`;
const androidListing = `${origin}/forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=232`;

test('native category chips retain the selected reset link separately from All and omit count badges', () => {
  const page = accepted(extract(`${androidTypes}<div id="threadlist">${androidSorts}<table>${row()}</table></div>`, `${androidListing}&page=7`));
  assert.deepEqual(Array.from(page.categories, item => [item.title, item.selected]),
    [['全部', false], ['Windows', false], ['Android', true], ['Mac', false], ['其他', false]]);
  assert.equal(page.categories[0].url, page.categories[2].url);
  assert.equal(page.categories[0].url, listing);
  assert.deepEqual(Array.from(page.sorts, item => [item.title, item.selected]),
    [['最新', true], ['热门', false], ['热帖', false], ['精华', false]]);
  assert.equal(page.sorts[1].url, `${origin}/forum.php?mod=forumdisplay&fid=16&filter=heat&orderby=heats&typeid=232`);
  assert.equal(page.sorts[2].url, `${origin}/forum.php?mod=forumdisplay&fid=16&filter=hot`, 'the source hot link intentionally drops the type');
});

test('native sorting retains the published category combination and explicit selected style', () => {
  const types = `<ul id="thread_types" class="ttp"><li class="xw1 a"><a href="forum-16-1.html">全部</a></li>
    <li><a href="forum.php?mod=forumdisplay&amp;fid=16&amp;filter=typeid&amp;typeid=232&orderby=heats">Android<span class="num">16996</span></a></li></ul>`;
  const sorts = `<div class="tf"><a href="forum.php?mod=forumdisplay&fid=16&filter=lastpost&orderby=lastpost">最新</a>
    <a class="xi2 xw1" href="forum.php?mod=forumdisplay&fid=16&filter=heat&orderby=heats">热门</a></div>`;
  const url = `${origin}/forum.php?mod=forumdisplay&fid=16&filter=heat&orderby=heats`;
  const page = accepted(extract(`${types}<div id="threadlist">${sorts}<table>${row()}</table></div>`, url));
  assert.equal(page.categories[1].url, `${origin}/forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=232&orderby=heats`);
  assert.deepEqual(Array.from(page.sorts, item => item.selected), [false, true]);
  const combined = accepted(extract(`${androidTypes}<div id="threadlist">${androidSorts}<table>${row()}</table></div>`,
    `${androidListing}&orderby=heats`));
  assert.deepEqual(Array.from(combined.sorts, item => item.selected), [false, true, false, false]);
});

test('empty board categories remain native while access notices remain login states', () => {
  const html = `${androidTypes}<div id="threadlist">${androidSorts}<table><tr><td class="emp">本版块或指定的范围内尚无主题</td></tr></table></div>`;
  const page = accepted(extract(html, androidListing));
  assert.equal(page.kind, 'listing');
  assert.equal(page.items.length, 0);
  assert.equal(page.categories[2].selected, true);
  assert.equal(accepted(extract(`<div id="messagetext">您需要登录后才可以访问此版块</div>${html}`, androidListing)).kind, 'login');
  assert.equal(accepted(extract(androidTypes, androidListing)).kind, 'unsupported', 'controls without a board cannot turn an error into an empty listing');
  const partial = accepted(extract(`${androidTypes}<div id="threadlist">${androidSorts}</div>`, androidListing));
  assert.equal(partial.kind, 'unsupported', 'filters parsed before the topic table are not a confirmed empty result');
  assert.equal(partial.categories.length, 0);
});

test('filtered board topic links preserve the encoded return context instead of dropping every topic', () => {
  for (const extra of ['page=1&filter=typeid&typeid=232', 'page=1&filter=heat&orderby=heats',
    'page=1&filter=lastpost&orderby=lastpost&typeid=232', 'page=1&filter=digest&digest=1']) {
    const target = `${origin}/forum.php?mod=viewthread&tid=42&extra=${encodeURIComponent(extra)}`;
    assert.equal(Policy.isReadUrl(target), true, extra);
    assert.equal(Policy.allowsTopLevelRequest(target, 'POST', 'listing'), false);
    const html = `<div id="threadlist"><table>${row().replaceAll('thread-42-1-1.html', target)}</table></div>`;
    const page = accepted(extract(html, androidListing));
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].url, target);
    assert.equal(accepted(extract(post('<p>来自筛选列表的正文</p>'), target)).kind, 'detail');
  }
});

test('encoded return context rejects write actions, unknown fields and duplicated or malformed values', () => {
  for (const extra of ['page=1&action=delete', 'page=1&mod=post', 'page=1&token=secret',
    'page=1&page=2', 'page=1&filter=heat&filter=hot', 'page=1&filter=logout',
    'page=1&typeid=-1', 'page=1&orderby=random', 'page=1&%61ction=delete',
    'page=1&redirect=https://evil.example/', 'page=1&extra=page%3D2', 'filter=heat',
    'page=1&filter=heat%26token%3Dsecret']) {
    const target = `${origin}/forum.php?mod=viewthread&tid=42&extra=${encodeURIComponent(extra)}`;
    assert.equal(Policy.isReadUrl(target), false, extra);
    const page = accepted(extract(`<div id="threadlist"><table>${row().replaceAll('thread-42-1-1.html', target)}</table></div>`, androidListing));
    assert.equal(page.items.length, 0, extra);
  }
});

test('published filtered pagination permits only identical typeid and orderby repeats without rewriting links', () => {
  for (const query of ['mod=forumdisplay&fid=16&typeid=232&filter=typeid&typeid=232&page=2',
    'mod=forumdisplay&fid=16&orderby=heats&filter=heat&orderby=heats&page=2']) {
    const target = `${origin}/forum.php?${query}`;
    assert.equal(Policy.isReadUrl(target), true);
    const page = accepted(extract(`<div id="threadlist"><table>${row()}</table></div><div class="pg"><a href="${target}">下一页</a></div>`, androidListing));
    assert.equal(page.pages[0].url, target);
    assert.equal(accepted(extract(`<div id="threadlist"><table>${row()}</table></div>`, target)).kind, 'listing');
  }
  for (const suffix of ['typeid=232&typeid=231', 'orderby=heats&orderby=views',
    'typeid=232&typeid=232&typeid=232', 'orderby=heats&orderby=heats&orderby=heats',
    'page=1&page=1', 'filter=heat&filter=heat', 'fid=16', 'tid=42&tid=42']) {
    const target = `${origin}/forum.php?mod=forumdisplay&fid=16&${suffix}`;
    assert.equal(Policy.isReadUrl(target), false, suffix);
    const page = accepted(extract(`<div id="threadlist"><table>${row()}</table></div><div class="pg"><a href="${target}">下一页</a></div>`, androidListing));
    assert.equal(page.pages.length, 0, suffix);
  }
});

test('category and sort controls reject hidden, external, other-board, credential and write targets', () => {
  const bad = [
    ['foreign', 'https://evil.example/forum.php?mod=forumdisplay&fid=16&filter=heat'],
    ['other-board', 'forum.php?mod=forumdisplay&fid=5&filter=heat'],
    ['topic', 'thread-42-1-1.html'],
    ['write', 'forum.php?mod=post&action=newthread&fid=16'],
    ['credential', 'forum.php?mod=forumdisplay&fid=16&filter=heat&token=secret'],
    ['unknown', 'forum.php?mod=forumdisplay&fid=16&filter=reply&orderby=replies']
  ].map(([label, href]) => `<a href="${href}">${label}</a>`).join('');
  const hidden = '<li style="display:none"><a href="forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=5">hidden</a></li>';
  const html = `${androidTypes.replace('</ul>', `${bad}${hidden}</ul>`)}<div id="threadlist">${androidSorts}
    <div class="tf">${bad}<span aria-hidden="true"><a href="forum.php?mod=forumdisplay&fid=16&filter=hot">hidden</a></span></div>
    <div id="filter_orderby_menu" style="display:none"><a href="forum.php?mod=forumdisplay&fid=16&filter=author&orderby=dateline">发帖时间</a></div>
    <table>${row()}</table></div>`;
  const page = accepted(extract(html, androidListing));
  assert.equal(page.categories.length, 5);
  assert.equal(page.sorts.length, 4);
  for (const filter of ['lastpost', 'hot']) {
    const url = `${origin}/forum.php?mod=forumdisplay&fid=16&filter=${filter}`;
    assert.equal(Policy.isReadUrl(url), true);
    assert.equal(Policy.allowsTopLevelRequest(url, 'POST', 'listing'), false);
  }
});

test('latest topics use their own row author even when guide adds a forum column and shares tbody', () => {
  const page = accepted(extract(`<div id="threadlist"><table><tbody>${row(42, '作者甲', true)}${row(43, '作者乙', true)}</tbody></table></div>`,
    `${origin}/forum.php?mod=guide&view=newthread`));
  assert.equal(page.items.length, 2);
  assert.match(page.items[0].meta, /作者甲/);
  assert.match(page.items[1].meta, /作者乙/);
  assert.doesNotMatch(page.items[1].meta, /作者甲/);
});

test('posts retain floor author, timestamp, headings, quotes, code, and safe body links', () => {
  const page = accepted(extract(`<span id="thread_subject">原生正文</span>${post('<h2>章节</h2><p>正文 <b>加粗</b></p><div class="quote"><blockquote>引用内容</blockquote></div><pre>let count = 1;</pre><a href="thread-43-1-1.html">下一主题</a><a href="https://example.com/read">参考</a>')}${post('<p>第二层</p>',124,'回复者')}`));
  assert.equal(page.kind, 'detail');
  assert.equal(page.title, '原生正文');
  const headers = page.blocks.filter(b => b.type === 'postHeader');
  assert.equal(headers.length, 2);
  assert.match(headers[0].text, /测试作者.*2026-11-25/);
  assert.match(headers[1].text, /回复者/);
  for (const kind of ['heading','quote','code','link','webLink']) assert.ok(page.blocks.some(b => b.type === kind), kind);
  assert.ok(page.blocks.some(b => b.text.includes('正文 加粗')));
});

test('lazy images including images wrapped in links use actual source and preserve dimensions', () => {
  const page = accepted(extract(post(`<a href="https://example.com/image"><img src="https://static.52pojie.cn/none.gif"
    zoomfile="https://attach.52pojie.cn/forum/poster.png" file="https://attach.52pojie.cn/thumb.jpg" width="760" height="430"></a>
    <img file="https://attach.52pojie.cn/forum/two.webp" src="https://static.52pojie.cn/none.gif">
    <img data-original="https://images.example.com/three.jpg?width=640"><img data-src="https://images.example.com/four.png">`)));
  const images = page.blocks.filter(b => b.type === 'image');
  assert.equal(images.length, 4);
  assert.equal(images[0].url, 'https://attach.52pojie.cn/forum/poster.png');
  assert.equal(images[0].width, 760);
  assert.equal(images[0].height, 430);
  assert.ok(images.every(b => !b.url.includes('none.gif')));
});

test('plain lists are extracted as separate mobile list items even without images or links', () => {
  const page = accepted(extract(post('<p>步骤</p><ul><li>第一步</li><li>第二步</li></ul>')));
  assert.deepEqual(Array.from(page.blocks.filter(b => b.type === 'listItem'), b => b.text), ['第一步', '第二步']);
});

test('code blocks preserve indentation and line breaks required to read copied code', () => {
  const code = 'if ready:\n    run()\n    next()';
  const page = accepted(extract(post(`<pre>\n${code}\n</pre>`)));
  assert.equal(page.blocks.find(b => b.type === 'code')?.text, code);
});

test('one unsuitable image cannot invalidate otherwise readable native content', () => {
  const page = accepted(extract(post(`<p>保留正文</p><img src="https://images.example.com/tracker/a.png">
    <img src="https://images.example.com/a.png#preview"><img src="https://images.example.com/b.png">
    <img src="https://images.example.com/c.png?token=SECRET"><img src="http://127.0.0.1/private.png">`)));
  assert.ok(page.blocks.some(b => b.text.includes('保留正文')));
  assert.ok(page.blocks.some(b => b.type === 'image' && b.url === 'https://images.example.com/b.png'));
});

test('links to another supported provider cannot cause the whole Discuz document to disappear', () => {
  const page = accepted(extract(post('<p>保留正文</p><a href="https://www.tangpt.top/">站点参考</a>')));
  assert.ok(page.blocks.some(b => b.text.includes('保留正文')));
});

test('sensitive fragment links are filtered without discarding their surrounding post', () => {
  const page = accepted(extract(post('<p>公开内容</p><a href="https://example.com/read#to%6ben=SECRET">受限引用</a><a href="https://example.com/read#section">公开引用</a>')));
  assert.ok(page.blocks.some(b => b.text.includes('公开内容')));
  assert.doesNotMatch(JSON.stringify(page), /SECRET/);
});

test('pagination deduplicates top and bottom controls and ignores writes', () => {
  const controls = '<div class="pg"><a href="thread-42-2-1.html">2</a><a href="thread-42-2-1.html">下一页</a><a href="forum.php?mod=viewthread&tid=42&extra=page%3D1&page=3">3</a><a href="forum.php?mod=post&action=reply&tid=42">回复</a></div>';
  const page = accepted(extract(controls + post('<p>内容</p>') + controls));
  assert.equal(page.pages.length, 2);
  assert.equal(page.pages[0].url, `${origin}/thread-42-2-1.html`);
  assert.ok(page.pages.every(link => Policy.isReadUrl(link.url)));
});

test('forms, hidden account data, scripts, and hidden images never enter native content', () => {
  const page = accepted(extract(post('<p>公开正文</p><form><input value="PASSWORD"><textarea>PRIVATE</textarea><img src="https://images.example.com/form.png"></form><script>SECRET</script><p hidden>HIDDEN</p><div style="display:none"><img src="https://images.example.com/hidden.png"></div>')));
  const raw = JSON.stringify(page);
  assert.match(raw, /公开正文/);
  assert.doesNotMatch(raw, /PASSWORD|PRIVATE|SECRET|HIDDEN|form\.png|hidden\.png/);
});

test('computed hidden content and images remain excluded from an otherwise visible post', () => {
  const page = accepted(extract(post('<p>可见正文</p><div class="hidden-css"><p>私有内容</p><img src="https://images.example.com/private.png"></div>'), topic,
    '阅读测试', node => ({ display: node.classList.contains('hidden-css') ? 'none' : 'block', visibility: 'visible' })));
  assert.ok(page.blocks.some(b => b.text.includes('可见正文')));
  assert.doesNotMatch(JSON.stringify(page), /私有内容|private\.png/);
});

test('attachment permission notices remain visible instead of silently losing attachments', () => {
  const page = accepted(extract(post('<p>附件说明</p><div class="attach_nopermission">请登录后查看附件</div>')));
  assert.ok(page.blocks.some(b => b.text.includes('请登录后查看附件')));
});

test('login and challenge extraction return only display state without account data', () => {
  for (const [body, path, title, kind] of [
    ['<form><input value="PASSWORD"><textarea>PRIVATE</textarea></form>', `${origin}/member.php?mod=logging&action=login`, '登录', 'login'],
    ['<form id="challenge-form"><input value="PRIVATE"></form>', topic, 'Just a moment', 'challenge']
  ]) {
    const page = accepted(extract(body, path, title));
    assert.equal(page.kind, kind);
    assert.equal(page.url, '');
    assert.equal(page.items.length, 0);
    assert.equal(page.blocks.length, 0);
    assert.doesNotMatch(JSON.stringify(page), /PASSWORD|PRIVATE/);
  }
});

test('Discuz and TangPT histories and decoded results cannot cross providers', () => {
  const discuz = new Reader(home);
  const tangpt = new Reader('https://www.tangpt.top/');
  const data = extract(post('<p>内容</p>'));
  assert.equal(discuz.navigate('https://www.tangpt.top/torrents.php'), false);
  assert.equal(tangpt.navigate(topic), false);
  assert.equal(tangpt.decode(tangpt.token(), topic, topic, data.raw), undefined);
  assert.equal(discuz.navigate(topic), true);
  const oldToken = discuz.token();
  assert.equal(discuz.navigate(listing), true);
  assert.equal(discuz.decode(oldToken, topic, topic, data.raw), undefined);
  assert.equal(discuz.back(), topic);
  assert.ok(discuz.decode(discuz.token(), topic, topic, data.raw));
  assert.equal(discuz.decode(discuz.token(), topic, listing, data.raw), undefined);
  discuz.dispose();
  assert.equal(discuz.decode(discuz.token(), topic, topic, data.raw), undefined);
});
