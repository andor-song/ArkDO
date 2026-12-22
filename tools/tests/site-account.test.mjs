import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const root = new URL('../../entry/src/main/ets/services/site/', import.meta.url);
const tang = 'https://www.tangpt.top/';
const discuz = 'https://www.52pojie.cn/forum.php';
const plain = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const context = vm.createContext({});
  for (const file of ['SiteUrl', 'ForumProvider', 'reader/SiteAccountStore', 'reader/SiteAccountScript']) {
    const source = readFileSync(new URL(`${file}.ets`, root), 'utf8')
      .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  }
  return { store: vm.runInContext('SiteAccountStore', context), script: vm.runInContext('createSiteAccountScript()', context) };
}
function extract(html, url = tang) {
  const { document } = parseHTML(`<html><head></head><body>${html}</body></html>`);
  Object.defineProperty(document, 'cookie', { get() { throw new Error('must not read cookies'); } });
  for (const input of document.querySelectorAll('input,textarea')) {
    Object.defineProperty(input, 'value', { get() { throw new Error('must not read form values'); } });
    const original = input.getAttribute.bind(input);
    input.getAttribute = name => {
      if (name === 'value') throw new Error('must not read attribute values');
      return original(name);
    };
  }
  class CheckedURL extends URL {
    get searchParams() {
      const params = super.searchParams;
      const get = params.get.bind(params);
      params.get = key => {
        if (/password|token|cookie|formhash|passkey|auth/i.test(key)) throw new Error('must not read auth fields');
        return get(key);
      };
      return params;
    }
  }
  return JSON.parse(vm.runInNewContext(fixture().script, { document, location: new URL(url), URL: CheckedURL,
    getComputedStyle: node => ({ display: /display\s*:\s*none/.test(node.getAttribute('style') || '') ? 'none' : 'block',
      visibility: node.classList.contains('stylesheet-hidden') ? 'hidden' : 'visible' }),
    fetch() { throw new Error('must not request account data'); } }));
}
const tangHeader = name => `<div id="info_block"><a href="userdetails.php?id=7">${name}</a><a href="logout.php">退出</a></div>`;
const discuzHeader = name => `<div id="um"><strong class="vwmy"><a href="home.php?mod=space&amp;uid=7">${name}</a></strong>
  <a href="member.php?mod=logging&amp;action=logout&amp;formhash=PRIVATE_HASH">退出</a></div>`;
const login = '<form><input name="username" value="PRIVATE_USER"><input type="password" value="PRIVATE_PASSWORD">' +
  '<input type="hidden" name="token" value="PRIVATE_TOKEN"></form>';

test('both supported sites require their own visible header name and logout evidence', () => {
  assert.deepEqual(extract(tangHeader('不可躺用户')), { state: 'signedIn', name: '不可躺用户', uid: '7', profileUrl: tang + 'userdetails.php?id=7' });
  assert.deepEqual(extract(discuzHeader('吾爱用户'), discuz), { state: 'signedIn', name: '吾爱用户', uid: '7', profileUrl: 'https://www.52pojie.cn/home.php?mod=space&uid=7&do=profile' });
  assert.equal(extract('<div id="info_block"><a href="userdetails.php?id=7">只看到名字</a></div>').state, 'unknown');
  assert.equal(extract('<div id="um"><strong class="vwmy"><a href="home.php?mod=space&uid=7">只看到名字</a></strong></div>', discuz).state, 'unknown');
});

test('body authors, quoted profile links and foreign header links cannot identify the current account', () => {
  assert.equal(extract('<article><a href="userdetails.php?id=9">别人</a><a href="logout.php">退出</a></article>').state, 'unknown');
  assert.equal(extract('<div class="authi"><strong class="vwmy"><a href="home.php?mod=space&uid=9">别人</a></strong></div>', discuz).state, 'unknown');
  assert.equal(extract('<div id="info_block"><a href="https://evil.test/userdetails.php?id=7">伪造</a><a href="logout.php">退出</a></div>').state, 'unknown');
  assert.equal(extract(tangHeader('账号'), 'https://www.tangpt.top.evil.test/').state, 'unknown');
  assert.equal(extract(discuzHeader('账号'), 'http://www.52pojie.cn/').state, 'unknown');
});

test('hidden headers, usernames and logout links remain unknown', () => {
  for (const attribute of ['hidden', 'aria-hidden="true"', 'style="display:none"', 'class="stylesheet-hidden"']) {
    assert.equal(extract(`<div ${attribute}>${tangHeader('隐藏用户')}</div>`).state, 'unknown');
    assert.equal(extract(`<div id="info_block"><a ${attribute} href="userdetails.php?id=7">隐藏用户</a><a href="logout.php">退出</a></div>`).state, 'unknown');
    assert.equal(extract(`<div id="info_block"><a href="userdetails.php?id=7">用户</a><a ${attribute} href="logout.php">退出</a></div>`).state, 'unknown');
  }
});

test('only visible username text is projected, excluding hidden descendants and active elements', () => {
  const page = extract(tangHeader('显示名<span hidden>PRIVATE_HIDDEN</span><span class="stylesheet-hidden">PRIVATE_CSS</span>' +
    '<script>PRIVATE_SCRIPT</script><input value="PRIVATE_INPUT">'));
  assert.deepEqual(page, { state: 'signedIn', name: '显示名', uid: '7', profileUrl: tang + 'userdetails.php?id=7' });
});

test('visible login fields identify a guest without reading their values or auth fields', () => {
  for (const url of [tang, discuz]) {
    assert.deepEqual(extract(login, url), { state: 'guest', name: '' });
    assert.equal(extract(`<div hidden>${login}</div>`, url).state, 'unknown');
    assert.equal(extract(login.replace('type="password"', 'type="password" hidden'), url).state, 'unknown');
    assert.equal(extract(login.replace('name="username"', 'name="username" style="display:none"'), url).state, 'unknown');
  }
  const page = extract(discuzHeader('公开显示名') + login, discuz);
  assert.deepEqual(page, { state: 'signedIn', name: '公开显示名', uid: '7', profileUrl: 'https://www.52pojie.cn/home.php?mod=space&uid=7&do=profile' });
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE/);
});

test('unknown and challenge documents cannot overwrite a previously confirmed login', () => {
  const { store } = fixture();
  store.update(tang, JSON.stringify(extract(tangHeader('已登录'))), store.revision(tang));
  const revision = store.revision(tang);
  assert.equal(store.update(tang, JSON.stringify(extract('<form id="challenge-form">验证中</form>')), revision), undefined);
  assert.equal(store.revision(tang), revision);
  assert.deepEqual(plain(store.read(tang)), { state: 'signedIn', name: '已登录', uid: '7', profileUrl: tang + 'userdetails.php?id=7' });
});

test('account state and subscribers stay isolated by site while canonical host aliases agree', () => {
  const { store } = fixture();
  const tangEvents = [], discuzEvents = [];
  const stop = store.subscribe(tang, value => tangEvents.push(plain(value)));
  store.subscribe(discuz, value => discuzEvents.push(plain(value)));
  store.update(tang, JSON.stringify({ state: 'signedIn', name: 'Tang账户' }), store.revision(tang));
  assert.equal(store.read('https://tangpt.top/').name, 'Tang账户');
  assert.equal(store.read(discuz).state, 'unknown');
  assert.equal(tangEvents.length, 2);
  assert.equal(discuzEvents.length, 1);
  stop();
  store.update(tang, JSON.stringify({ state: 'guest', name: '' }), store.revision(tang));
  assert.equal(tangEvents.length, 2);
  assert.equal(discuzEvents.length, 1);
  store.update(discuz, JSON.stringify({ state: 'signedIn', name: '吾爱账户' }), store.revision(discuz));
  assert.equal(store.read(tang).state, 'guest');
  assert.equal(store.read(discuz).name, '吾爱账户');
});

test('stale revisions and results predating reset cannot overwrite the newer login', () => {
  const { store } = fixture();
  const old = store.revision(tang);
  store.update(tang, JSON.stringify({ state: 'signedIn', name: '新账号' }), old);
  assert.equal(store.update(tang, JSON.stringify({ state: 'guest', name: '' }), old), undefined);
  assert.equal(store.read(tang).name, '新账号');
  const beforeReset = store.revision(tang);
  store.reset(tang);
  assert.equal(store.update(tang, JSON.stringify({ state: 'signedIn', name: '旧账号' }), beforeReset), undefined);
  assert.equal(store.read(tang).state, 'unknown');
});

test('invalid or unsupported account snapshots are ignored and wrapped guest snapshots clear only their site', () => {
  const { store } = fixture();
  for (const raw of ['{broken', 'null', '{}', '[]', JSON.stringify({ state: 'signedIn', name: ' ' }),
    JSON.stringify({ state: 'signedIn', name: 'a'.repeat(81) }), JSON.stringify({ state: 'guest', name: 4 }),
    JSON.stringify({ state: 'unknown', name: '' }), ' '.repeat(4097)]) {
    assert.equal(store.update(tang, raw, store.revision(tang)), undefined);
  }
  assert.equal(store.update('https://example.com/', JSON.stringify({ state: 'signedIn', name: '未知' }), 0), undefined);
  store.update(discuz, JSON.stringify({ state: 'signedIn', name: '吾爱' }), 0);
  const guest = store.update(tang, JSON.stringify(JSON.stringify({ state: 'guest', name: 'discard' })), 0);
  assert.deepEqual(plain(guest), { state: 'guest', name: '' });
  assert.equal(store.read(discuz).name, '吾爱');
});

test('returned and observed account snapshots cannot mutate stored identity', () => {
  const { store } = fixture();
  const updated = store.update(tang, JSON.stringify({ state: 'signedIn', name: '真实用户' }), 0);
  updated.name = '被调用方改名';
  const read = store.read(tang); read.name = '修改读取副本';
  store.subscribe(tang, value => { value.name = '修改订阅副本'; });
  assert.equal(store.read(tang).name, '真实用户');
});

test('visible header identity includes validated UID and profile without inventing private-message counts', () => {
 const tangValue=extract(tangHeader('合成账号'));
 assert.equal(tangValue.uid,'7'); assert.equal(tangValue.profileUrl,'https://www.tangpt.top/userdetails.php?id=7');
 const value=extract(discuzHeader('合成账号').replace('</div>','<a id="pm_ntc" class="new">新私信</a><a id="myprompt" class="new">提醒(3)</a></div>'),discuz);
 assert.equal(value.uid,'7'); assert.equal(value.profileUrl,'https://www.52pojie.cn/home.php?mod=space&uid=7&do=profile');
 assert.equal(value.hasUnreadMessages,true); assert.equal(value.unreadMessageCount,undefined); assert.equal(value.notificationCount,3);
});
test('identity revision changes only for UID/state changes and reset, excluding header refreshes',()=>{
 const {store}=fixture(); assert.equal(typeof store.identityRevision,'function');
 const set=uid=>store.update(tang,JSON.stringify({state:'signedIn',name:'同名',uid,profileUrl:`https://www.tangpt.top/userdetails.php?id=${uid}`}),store.revision(tang));
 set('7'); const revision=store.identityRevision(tang); set('7'); assert.equal(store.identityRevision(tang),revision);
 set('8'); assert.ok(store.identityRevision(tang)>revision); assert.equal(store.read(tang).uid,'8');
 const before=store.identityRevision(tang); store.reset(tang); assert.ok(store.identityRevision(tang)>before);
});
test('account snapshot rejects invalid optional identity and does not retain it after guest',()=>{
 const {store}=fixture();
 for(const extra of [{uid:'0'},{uid:'7',profileUrl:'https://evil.test/userdetails.php?id=7'},{uid:'7',profileUrl:'https://www.tangpt.top/userdetails.php?id=8'},{uid:'7',unreadMessageCount: -1}])
  assert.equal(store.update(tang,JSON.stringify({state:'signedIn',name:'合成',...extra}),store.revision(tang)),undefined);
 store.update(tang,JSON.stringify({state:'signedIn',name:'合成',uid:'7'}),store.revision(tang));
 store.update(tang,JSON.stringify({state:'guest',name:'',uid:'7'}),store.revision(tang)); assert.equal(store.read(tang).uid,undefined);
});

test('UID header evidence rejects ambiguous duplicates and canonicalizes allowed host aliases',()=>{
 assert.equal(extract(tangHeader('合成').replace('id=7','id=7&id=8')).state,'unknown');
 assert.equal(extract(discuzHeader('合成').replace('uid=7','uid=7&uid=8'),discuz).state,'unknown');
 assert.equal(extract(tangHeader('合成'),'https://tangpt.top/').profileUrl,'https://www.tangpt.top/userdetails.php?id=7');
});
