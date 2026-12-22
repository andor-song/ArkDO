import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = readFileSync(new URL('views/pages/SiteForumRoot.ets', root), 'utf8');
const types = source.slice(source.indexOf('interface SiteComposerRoute'), source.indexOf('/**'));
const methods = source.slice(source.indexOf('  private openSettings()'), source.lastIndexOf('}'));
function fixture(site = 'https://www.52pojie.cn') {
  const context = vm.createContext({ IMAGE_VIEWER_BACK_TICK_KEY: 'back-image', bumpTick() {}, preferences: {} });
  for (const file of ['SiteUrl', 'ForumProvider', 'discuz/DiscuzSitePolicy', 'nexus/NexusSitePolicy', 'reader/SiteDraftPrefs', 'reader/SiteAccountPagePolicy']) {
    const text = readFileSync(new URL(`services/site/${file}.ets`, root), 'utf8')
      .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(text, { mode: 'transform' }), context);
  }
  const page = vm.runInContext(stripTypeScriptTypes(`${types}\nclass RootMethods { ${methods} }; new RootMethods()`, { mode: 'transform' }), context);
  const stack = [];
  let rootReloads = 0;
  Object.assign(page, { baseUrl: site, viewerVisible: false, readerReload: () => rootReloads++, webBack: () => true,
    readerBack: () => true, navStack: { pushPath: entry => stack.push(entry), pop: () => stack.pop(), size: () => stack.length,
      getParamByIndex: index => stack[index]?.param } });
  return { page, stack, rootReloads: () => rootReloads };
}

test('opening a search result retains the original query, result list and scroll owner beneath the reader', () => {
  const { page, stack } = fixture();
  const search = { name: 'search', param: { query: '中文工具', results: [1, 2], offset: 620 } };
  stack.push(search);
  page.openReader('https://www.52pojie.cn/thread-42-1-1.html');
  assert.equal(stack.length, 2);
  assert.equal(stack[0], search);
  assert.equal(stack[1].name, 'reader');
  assert.equal(page.destinationBack('reader', stack[1].param), false);
  stack.pop();
  assert.equal(stack[0].param.offset, 620);
  assert.equal(stack[0].param.query, '中文工具');
});

test('opening saved content keeps the main reader and library selection untouched and rejects foreign/action links', () => {
  const { page, stack, rootReloads } = fixture('https://www.tangpt.top');
  for (const url of ['https://www.52pojie.cn/thread-1-1-1.html', 'https://www.tangpt.top/logout.php',
    'https://www.tangpt.top/forums.php?action=delete&topicid=1']) page.openReader(url);
  assert.equal(stack.length, 0);
  page.openReader('https://www.tangpt.top/details.php?id=42');
  assert.equal(stack.length, 1);
  assert.equal(rootReloads(), 0);
  assert.equal(stack[0].param.account, false);
});

test('publishing completion reloads the originating detail and preserves the search route', () => {
  const { page, stack, rootReloads } = fixture();
  stack.push({ name: 'search' });
  page.openReader('https://www.52pojie.cn/thread-42-1-1.html');
  let detailReloads = 0;
  page.openComposer('https://www.52pojie.cn/thread-42-1-1.html', '回复', () => detailReloads++);
  const composer = stack[2].param;
  page.finishCompose(composer);
  assert.deepEqual(stack.map(entry => entry.name), ['search', 'reader']);
  assert.equal(detailReloads, 1);
  assert.equal(rootReloads(), 0);
  page.finishCompose(composer);
  assert.equal(detailReloads, 1, 'late completion does not pop another page or reload again');
});

test('login completes into the originating search without clearing its state, and late callbacks are ignored', () => {
  const { page, stack, rootReloads } = fixture();
  const search = { name: 'search', param: { query: '教程' } };
  stack.push(search);
  let searchReloads = 0;
  page.openAccountPage(() => searchReloads++);
  const account = stack[1].param;
  assert.equal(account.account, true);
  assert.equal(account.url, 'https://www.52pojie.cn/member.php?mod=logging&action=login');
  page.finishAccount(account);
  assert.equal(stack.length, 1);
  assert.equal(stack[0], search);
  assert.equal(rootReloads(), 0);
  assert.equal(searchReloads, 1);
  page.finishAccount(account);
  assert.equal(stack.length, 1);
  assert.equal(rootReloads(), 0);
  assert.equal(searchReloads, 1);
});

test('login from a detail reloads that detail while login from My refreshes the root reader', () => {
  const { page, stack, rootReloads } = fixture('https://www.tangpt.top');
  page.openReader('https://www.tangpt.top/forums.php?action=viewtopic&topicid=3');
  let detailReloads = 0;
  const reader = stack[0].param;
  reader.reload = () => detailReloads++;
  page.openAccountPage(reader.reload);
  page.finishAccount(stack[1].param);
  assert.equal(detailReloads, 1);
  assert.equal(rootReloads(), 0);
  stack.pop();
  page.openAccountPage(page.readerReload);
  page.finishAccount(stack[0].param);
  assert.equal(rootReloads(), 1);
  assert.equal(stack.length, 0);
});

test('system back delegates to the composer save guard and detail history without popping early', () => {
  const { page, stack } = fixture();
  let calls = 0;
  page.openComposer('editor', '回复', () => {});
  const route = stack[0].param;
  route.back = () => { calls++; return true; };
  assert.equal(page.destinationBack('compose', route), true);
  assert.equal(calls, 1);
  assert.equal(stack.length, 1);
  page.openReader('https://www.52pojie.cn/thread-42-1-1.html');
  const reader = stack[1].param;
  reader.back = () => true;
  assert.equal(page.destinationBack('reader', reader), true);
  assert.equal(stack.length, 2);
});

for (const [name, site, editor, target] of [
  ['TangPT', 'https://www.tangpt.top', 'https://www.tangpt.top/forums.php?action=reply&topicid=42',
    'https://www.tangpt.top/forums.php?action=viewtopic&topicid=42'],
  ['Discuz', 'https://www.52pojie.cn', 'https://www.52pojie.cn/thread-42-1-1.html',
    'https://www.52pojie.cn/thread-42-1-1.html']
]) {
  test(`${name} draft resumes its exact saved editor and returns to the source content after checking`, () => {
    const { page, stack, rootReloads } = fixture(site);
    stack.push({ name: 'drafts' });
    page.resumeDraft(editor, '继续回复', target);
    assert.equal(stack.length, 2);
    const composer = stack[1].param;
    assert.equal(composer.url, editor);
    assert.equal(composer.title, '继续回复');
    page.finishCompose(composer);
    assert.deepEqual(stack.map(entry => entry.name), ['drafts', 'reader']);
    assert.equal(stack[1].param.url, target);
    assert.equal(rootReloads(), 0);
    page.finishCompose(composer);
    assert.equal(stack.length, 2);
  });
}

test('draft resume rejects foreign-site and write-action URLs before mounting an editor', () => {
  const { page, stack } = fixture('https://www.tangpt.top');
  for (const url of ['https://www.52pojie.cn/thread-42-1-1.html', 'https://www.tangpt.top/logout.php',
    'https://www.tangpt.top/forums.php?action=delete&topicid=42']) {
    page.resumeDraft(url, '继续编辑', 'https://www.tangpt.top/');
  }
  assert.equal(stack.length, 0);
});


test('account sections mount native routes independently of login and reject unsafe or mismatched paths', () => {
 const {page,stack}=fixture();
 const url='https://www.52pojie.cn/home.php?mod=space&do=pm&filter=privatepm';
 page.openAccountSection({kind:'messages',url,explicit:false});
 assert.equal(stack.length,1);
 assert.equal(stack[0].name,'account-section');
 assert.equal(stack[0].param.route.explicit,false,'mounting the native gate must not imply a click to load');
 for (const route of [
  {kind:'messages',url:'https://www.tangpt.top/messages.php',explicit:true},
  {kind:'favorites',url,explicit:true},
  {kind:'messages',url:url+'&ignore=all',explicit:true},
  {kind:'messages',url:'https://www.52pojie.cn/home.php?mod=spacecp&ac=pm',explicit:true}
 ]) page.openAccountSection(route);
 assert.equal(stack.length,1);
 page.openAccountSection({kind:'messages',url,explicit:true});
 assert.equal(stack[1].param.route.explicit,true);
});

test('account login return invokes only the source section resume policy and late completion cannot pop it', () => {
 const {page,stack,rootReloads}=fixture();
 const route={kind:'notifications',url:'https://www.52pojie.cn/home.php?mod=space&do=notice',explicit:true};
 page.openAccountSection(route);
 let resumes=0;
 stack[0].param.reload=()=>resumes++;
 page.openAccountPage(stack[0].param.reload);
 const login=stack[1].param;
 page.finishAccount(login);
 assert.equal(stack[0].name,'account-section');
 assert.equal(resumes,1);
 assert.equal(rootReloads(),0);
 page.finishAccount(login);
 assert.equal(resumes,1);
 assert.equal(stack.length,1);
});
