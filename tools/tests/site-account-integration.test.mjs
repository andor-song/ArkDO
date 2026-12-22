import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = readFileSync(new URL('views/pages/NexusSitePage.ets', root), 'utf8');
const methods = source.slice(source.indexOf('  private headerTitle()'), source.lastIndexOf('}'));
const tang = 'https://www.tangpt.top/';
const discuz = 'https://www.52pojie.cn/forum.php';
const settle = () => new Promise(resolve => setImmediate(resolve));
const raw = (state, name = '') => JSON.stringify({ state, name });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

function fixture() {
  const context = vm.createContext({ setTimeout: () => 1, clearTimeout() {},
    Log: { i() {}, w() {} }, promptToast() {},
    createSiteAccountScript: () => 'account', createNexusPageScript: () => 'extract', createDiscuzPageScript: () => 'extract',
    createNexusMobileLayoutScript: () => 'layout', createDiscuzMobileLayoutScript: () => 'layout' });
  for (const file of ['SiteUrl', 'ForumProvider', 'discuz/DiscuzSitePolicy', 'nexus/NexusSitePolicy',
    'nexus/NexusReaderSession', 'reader/SiteAccountStore']) {
    const code = readFileSync(new URL(`services/site/${file}.ets`, root), 'utf8')
      .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context);
  }
  const Page = vm.runInContext(stripTypeScriptTypes(`class PageMethods {${methods}}; PageMethods`, { mode: 'transform' }), context);
  const Session = vm.runInContext('NexusReaderSession', context);
  const store = vm.runInContext('SiteAccountStore', context);
  function view(url = tang, accountFlow = false) {
    let current = url;
    const requests = [];
    let completed = 0;
    const page = Object.assign(new Page(), {
      url, accountFlow, accountCompleted: false, active: true, terminalDocumentError: false,
      loading: true, webMode: accountFlow, webFallback: false, interactiveWeb: false,
      pendingDocumentUrl: '', failureTitle: '', failureDetail: '', extractionSerial: 0,
      loadTimer: -1, documentTimer: -1, session: new Session(url),
      canReadAccount: () => true,
      onAccountComplete: () => completed++,
      controller: { getUrl: () => current, getOriginalUrl: () => url,
        runJavaScript: script => { const reply = deferred(); requests.push({ script, ...reply }); return reply.promise; } }
    });
    return { page, requests, completed: () => completed, navigate: url => { current = url; } };
  }
  return { store, view };
}

for (const [name, url] of [['TangPT', tang], ['Discuz', discuz]]) {
  test(`${name} accepted native content triggers an account snapshot and completes a login flow only once`, async () => {
    const { store, view } = fixture();
    const { page, requests, completed } = view(url, true);
    page.extractDocument(page.session.token(), url);
    requests[0].resolve(JSON.stringify({ kind: 'home', url, title: '首页', meta: '', items: [], blocks: [], pages: [] }));
    await settle();
    assert.equal(requests[1].script, 'account');
    requests[1].resolve(raw('signedIn', '当前用户')); await settle();
    assert.equal(store.read(url).name, '当前用户');
    assert.equal(completed(), 1);
    page.readAccountSnapshot(page.session.token(), url);
    requests[2].resolve(raw('signedIn', '当前用户')); await settle();
    assert.equal(completed(), 1);
  });
}

test('guest or signed-in evidence from the login URL cannot complete the account destination', async () => {
  for (const state of ['guest', 'signedIn']) {
    const { view } = fixture();
    const login = `${tang}login.php`;
    const { page, requests, completed } = view(login, true);
    page.readAccountSnapshot(page.session.token(), login);
    requests[0].resolve(raw(state, state === 'signedIn' ? '用户名' : '')); await settle();
    assert.equal(completed(), 0);
  }
});

test('normal readers update account status without closing their destination', async () => {
  const { store, view } = fixture();
  const { page, requests, completed } = view();
  page.readAccountSnapshot(page.session.token(), tang);
  requests[0].resolve(raw('signedIn', '已登录')); await settle();
  assert.equal(store.read(tang).state, 'signedIn');
  assert.equal(completed(), 0);
});

test('account completion does not wait for an unrelated native-content parser to recognize the landing page', async () => {
  const { view } = fixture();
  const { page, requests, completed } = view(tang, true);
  page.extractDocument(page.session.token(), tang, false);
  requests[0].resolve(JSON.stringify({ kind: 'unsupported', url: '', title: '', meta: '', items: [], blocks: [], pages: [] }));
  await settle();
  const account = requests.find(request => request.script === 'account');
  assert.ok(account, 'a readable landing URL may confirm its visible signed-in header before native content is ready');
  account.resolve(raw('signedIn', '登录完成')); await settle();
  assert.equal(completed(), 1);
});

test('navigation, disposal, document failures and account resets reject pending snapshots', async () => {
  for (const invalidate of [
    ({ page }) => page.session.invalidate(),
    ({ page }) => { page.active = false; page.session.dispose(); },
    ({ page }) => { page.terminalDocumentError = true; },
    ({ navigate }) => navigate(`${tang}details.php?id=42`),
    (_, store) => store.reset(tang)
  ]) {
    const { store, view } = fixture();
    const state = view(tang, true);
    state.page.readAccountSnapshot(state.page.session.token(), tang);
    invalidate(state, store);
    state.requests[0].resolve(raw('signedIn', '旧用户')); await settle();
    assert.equal(store.read(tang).state, 'unknown');
    assert.equal(state.completed(), 0);
  }
});

test('an older reader guest probe resolving first cannot suppress a newer successful login probe', async () => {
  const { store, view } = fixture();
  const oldRoot = view(tang);
  const login = view(tang, true);
  oldRoot.page.readAccountSnapshot(oldRoot.page.session.token(), tang);
  login.page.readAccountSnapshot(login.page.session.token(), tang);
  oldRoot.requests[0].resolve(raw('guest')); await settle();
  login.requests[0].resolve(raw('signedIn', '新登录用户')); await settle();
  assert.equal(store.read(tang).state, 'signedIn');
  assert.equal(store.read(tang).name, '新登录用户');
  assert.equal(login.completed(), 1);
});

test('an older same-document snapshot cannot win merely because its bridge resolves first', async () => {
  const { store, view } = fixture();
  const { page, requests, completed } = view(tang, true);
  page.readAccountSnapshot(page.session.token(), tang);
  page.readAccountSnapshot(page.session.token(), tang);
  requests[0].resolve(raw('guest')); await settle();
  requests[1].resolve(raw('signedIn', '更新后的用户')); await settle();
  assert.equal(store.read(tang).name, '更新后的用户');
  assert.equal(completed(), 1);
});

test('a hidden root cannot start a later stale guest probe that supersedes foreground login', async () => {
  const { store, view } = fixture();
  const background = view(tang);
  const foreground = view(tang, true);
  foreground.page.readAccountSnapshot(foreground.page.session.token(), tang);
  const before = store.revision(tang);
  background.page.canReadAccount = () => false;
  background.page.readAccountSnapshot(background.page.session.token(), tang);
  assert.equal(background.requests.length, 0);
  assert.equal(store.revision(tang), before);
  foreground.requests[0].resolve(raw('signedIn', '前台账号')); await settle();
  assert.equal(store.read(tang).name, '前台账号');
  assert.equal(foreground.completed(), 1);
});

test('a reader becoming hidden before its snapshot returns cannot change identity or finish login', async () => {
  const { store, view } = fixture();
  const { page, requests, completed } = view(tang, true);
  page.readAccountSnapshot(page.session.token(), tang);
  page.canReadAccount = () => false;
  requests[0].resolve(raw('signedIn', '后台结果')); await settle();
  assert.equal(store.read(tang).state, 'unknown');
  assert.equal(completed(), 0);
});
