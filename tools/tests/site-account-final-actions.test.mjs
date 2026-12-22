import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const dz = 'https://www.52pojie.cn', tang = 'https://www.tangpt.top';
const threadUrl = dz + '/home.php?mod=space&do=favorite&type=thread';
const forumUrl = dz + '/home.php?mod=space&uid=901&do=favorite&type=forum';
const pmUrl = dz + '/home.php?mod=space&do=pm';
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));
const fixtureHtml = name => readFileSync(new URL(`fixtures/account/${name}.html`, import.meta.url), 'utf8');
const header = fixtureHtml('discuz-favorites').split('<form')[0];

// Same lowering boundary as native-secondary-list-styles: execute production
// expressions/modifiers; replace only ArkUI containers unavailable in Node.
function closing(source, start, open, close) {
  let depth = 0, quote = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced builder at ${start}`);
}
function method(source, name) {
  const start = source.indexOf(name + '(');
  assert.ok(start >= 0, `production method ${name} exists`);
  const params = source.indexOf('(', start);
  const open = source.indexOf('{', closing(source, params, '(', ')') + 1);
  const end = closing(source, open, '{', '}');
  return { full: source.slice(start, end + 1), body: source.slice(open + 1, end), end };
}
function lower(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Stack|Scroll|Column|Row|Button|Flex)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const close = closing(source, block, '{', '}');
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}
function runtime(base = dz) {
  const nodes = [], stack = [], loads = [], navigation = [], timers = new Map();
  let current = 'about:blank', html = '', timer = 0, visible = true, returned, confirmations = 0;
  const context = vm.createContext({
    $r: value => value, setTimeout: fn => { timers.set(++timer, fn); return timer; }, clearTimeout: id => timers.delete(id),
    WebSessionManager: { configureCookieAccess() {}, applyUserAgent() {} },
    ForEach: (items, render) => items.forEach(render)
  });
  for (const name of ['FontWeight', 'TextOverflow', 'Color', 'ButtonType', 'HitTestMode', 'TextAlign', 'CopyOptions',
    'FlexWrap', 'FlexAlign', 'BarState', 'EdgeEffect', 'Alignment', 'SafeAreaType', 'SafeAreaEdge', 'HorizontalAlign'])
    context[name] = new Proxy({}, { get: (_, prop) => prop });
  for (const type of ['Stack', 'Web', 'Column', 'Row', 'Button', 'Text', 'SymbolGlyph', 'Scroll', 'Flex', 'LoadingProgress']) {
    context[type] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type, args, props: {}, children: [], parent: stack.at(-1) };
      node.parent?.children.push(node); nodes.push(node);
      if (children) { stack.push(node); children(); stack.pop(); }
      const modifiers = new Proxy({}, { get: (_, name) => (...args) => { node.props[name] = args[0]; return modifiers; } });
      return modifiers;
    };
  }
  const evaluate = source => vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  for (const file of ['common/theme/Metrics', ...['SiteUrl', 'ForumProvider', 'nexus/NexusSitePolicy', 'discuz/DiscuzSitePolicy',
    'reader/SiteAccountStore', 'reader/SiteAccountPagePolicy', 'reader/SiteAccountPageSession', 'reader/SiteAccountScript',
    'reader/SiteAccountPageScript'].map(file => 'services/site/' + file)])
    evaluate(read(file + '.ets').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''));
  const store = evaluate('SiteAccountStore'), Session = evaluate('SiteAccountPageSession');
  const login = uid => store.update(base, JSON.stringify({ state: 'signedIn', name: '合成账号', uid }), store.revision(base));
  login('901');
  const source = read('views/pages/SiteAccountPage.ets'), build = method(source, 'build');
  const Page = evaluate('class Page {' + method(source, 'aboutToAppear').full + method(source, 'aboutToDisappear').full +
    lower(build.full + source.slice(build.end + 1, source.lastIndexOf('}')).replace(/@Builder/g, '')) + '}; Page');
  const page = Object.assign(new Page(), {
    baseUrl: base, siteName: '合成站点', route: { kind: 'favorites', url: threadUrl, explicit: true },
    active: false, attached: false, started: false, phase: 'idle', error: '', document: undefined,
    session: new Session(base), target: '', serial: 0, timer: -1, loadingToken: -1, navigationPending: false,
    top: 0, bottom: 0, canReadAccount: () => visible, scroller: { scrollTo() {} },
    onBack() {}, onOpenImages() {}, onOpenAccountPage: () => confirmations++, onReloadReady: fn => { returned = fn; },
    onOpenAccountSection: route => navigation.push(['account', plain(route)]), onOpenPage: url => navigation.push(['reader', url]),
    onOpenWeb: url => navigation.push(['web', url]),
    controller: { loadUrl: url => { loads.push(url); current = url; }, getUrl: () => current, stop() {},
      async runJavaScript(script) {
        const { document } = parseHTML('<html><head><title>合成页面</title></head><body>' + html + '</body></html>');
        return vm.runInNewContext(script, { document, location: new URL(current), URL,
          getComputedStyle: node => ({ display: node.hidden ? 'none' : 'block', visibility: 'visible' }),
          fetch() { throw Error('no network in DOM extraction'); } });
      } }
  });
  const libSource = read('views/pages/SiteLibraryPage.ets');
  const Library = evaluate('class Library {' + lower(method(libSource, 'private AccountSections').full +
    method(libSource, 'private AccountSection').full) + libSource.slice(libSource.indexOf('  private context('), libSource.lastIndexOf('}')) + '}; Library');
  const library = Object.assign(new Library(), { baseUrl: base, active: true, account: store.read(base),
    onOpenAccount: () => confirmations++, onOpenAccountSection: route => { page.route = route; } });
  function render(target = page) { nodes.length = 0; target === page ? page.build() : library.AccountSections(); return nodes; }
  function label(node, text) { return node.args[0] === text || node.children.some(child => label(child, text)); }
  function click(text) {
    const node = nodes.find(node => node.props.onClick && label(node, text));
    assert.ok(node, `visible action ${text} is available`);
    assert.notEqual(node.props.enabled, false, `action ${text} is enabled`);
    node.props.onClick();
  }
  return { page, library, store, loads, navigation, login, render, click, nodes,
    confirmations: () => confirmations, returned: () => returned(), hide: () => { visible = false; },
    mount() { page.aboutToAppear(); render(); nodes.find(node => node.type === 'Web').props.onControllerAttached(); },
    async receive(value) { html = value; render(); nodes.find(node => node.type === 'Web').props.onPageEnd({ url: current }); await settle(); }
  };
}

// Breaks caught: a missing status action, retry wired as confirmation, automatic
// web fallback, or login return silently repeating an explicit message GET.
for (const phase of ['unsupported', 'forbidden']) {
  test(`${phase} confirmation action preserves native status and waits for explicit continuation after login`, async () => {
    const view = runtime(); view.page.route = { kind: 'messages', url: pmUrl, explicit: true }; view.mount();
    await view.receive(header + (phase === 'forbidden' ? '<div id="messagetext">没有权限访问</div>' : '<div id="ct">未知布局</div>'));
    assert.equal(view.page.phase, phase); assert.equal(view.confirmations(), 0);
    assert.deepEqual(view.navigation, []); assert.deepEqual(view.loads, [pmUrl]);
    view.render(); view.click('登录或确认账号');
    assert.equal(view.confirmations(), 1); assert.equal(view.page.phase, phase);
    assert.deepEqual(view.loads, [pmUrl]); assert.deepEqual(view.navigation, []);
    view.returned(); assert.equal(view.page.phase, 'continue'); assert.deepEqual(view.loads, [pmUrl]);
    view.render(); view.click('继续加载'); assert.deepEqual(view.loads, [pmUrl, pmUrl]);
  });
}

// Breaks caught: thread-only account entry with no forum choice, wrong selected
// type/UID/provider, synthesized or cross-family pagination, or a web forum target.
test('account favorites entry reaches forum list, extracted pagination and native forum destination', async () => {
  const view = runtime(); view.render(view.library); view.click('账号收藏');
  assert.deepEqual(plain(view.page.route), { kind: 'favorites', url: threadUrl, explicit: true });
  view.mount(); await view.receive(fixtureHtml('discuz-favorites-empty'));
  assert.equal(view.page.phase, 'empty');
  view.render(); view.click('版块');
  assert.deepEqual(view.loads, [threadUrl, forumUrl]);
  const next = forumUrl + '&page=2';
  const html = fixtureHtml('discuz-favorites').replace('mod=viewthread&tid=921', 'mod=forumdisplay&fid=42') +
    '<div class="pg"><a href="' + next + '">下一页</a>' +
    '<a href="' + forumUrl.replace('uid=901', 'uid=999') + '&page=2">别人</a>' +
    '<a href="' + threadUrl + '&page=2">主题页</a>' +
    '<a href="https://www.tangpt.top/messages.php?page=2">其他站点</a></div>';
  await view.receive(html);
  assert.equal(view.page.phase, 'ready'); assert.equal(view.page.document.accountUid, '901');
  assert.deepEqual(plain(view.page.document.pages), [{ title: '下一页', url: next }]);
  view.render(); view.click('下一页'); assert.deepEqual(view.loads, [threadUrl, forumUrl, next]);
  await view.receive(html); view.render(); view.click('合成收藏');
  assert.deepEqual(view.navigation, [['reader', dz + '/forum.php?mod=forumdisplay&fid=42']]);
  view.render(); view.click('主题');
  assert.equal(view.loads.at(-1), dz + '/home.php?mod=space&uid=901&do=favorite&type=thread');
  view.page.aboutToDisappear();
});

test('favorite type action does not read while covered or use a stale account-specific route', async () => {
  for (const reason of ['covered', 'identity']) {
    const view = runtime(); view.page.route.url = dz + '/home.php?mod=space&uid=901&do=favorite&type=thread';
    view.mount(); await view.receive(fixtureHtml('discuz-favorites-empty')); view.render();
    if (reason === 'covered') view.hide(); else view.login('902');
    view.click('版块'); assert.equal(view.loads.length, 1, reason);
    view.page.aboutToDisappear();
  }
});

test('TangPT favorites retain one account entry and guest entries still request account confirmation', () => {
  const view = runtime(tang); view.render(view.library); view.click('账号收藏');
  assert.deepEqual(plain(view.page.route), { kind: 'favorites', url: tang + '/torrents.php?inclbookmarked=1&allsec=1&incldead=0', explicit: true });
  view.render(); assert.equal(view.nodes.some(node => node.type === 'Button' && node.args[0] === '版块'), false);
  view.library.account = { state: 'guest', name: '' }; view.render(view.library); view.click('账号收藏');
  assert.equal(view.confirmations(), 1); assert.deepEqual(view.loads, []);
});
