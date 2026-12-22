import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const dz = 'https://www.52pojie.cn', tang = 'https://www.tangpt.top';
const plain = value => JSON.parse(JSON.stringify(value));
function closing(source, start, open, close) {
  let depth = 0, quote = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced builder at ${start}`);
}
function method(source, name) {
  const start = source.indexOf(name + '('), params = source.indexOf('(', start);
  assert.ok(start >= 0, `production method ${name} exists`);
  const open = source.indexOf('{', closing(source, params, '(', ')') + 1);
  return source.slice(start, closing(source, open, '{', '}') + 1);
}
function lower(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Stack|Scroll|Column|Row|Button|HdsNavigation)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const close = closing(source, block, '{', '}');
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}
function fixture(baseUrl = dz) {
  const nodes = [], stack = [], routes = [];
  const events = { login: 0, drafts: 0, settings: 0, refresh: 0 };
  const context = vm.createContext({
    $r: value => value, immersiveTitleBarContentTopSpacer: () => 0,
    requiresHdsLayoutSafeAreaAvoidance: () => false, requiresHdsComponentSafeArea: () => false,
    buildImmersiveTitleBarStyle: () => ({}), ForEach: (items, render) => items.forEach(render)
  });
  for (const name of ['FontWeight', 'TextOverflow', 'Color', 'ButtonType', 'HitTestMode', 'TextAlign',
    'FlexAlign', 'BarState', 'EdgeEffect', 'Alignment', 'SafeAreaType', 'SafeAreaEdge', 'HorizontalAlign',
    'ImmersiveLightArea', 'HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType', 'LayoutSafeAreaEdge'])
    context[name] = new Proxy({}, { get: (_, key) => key });
  for (const type of ['Stack', 'Scroll', 'Column', 'Row', 'Button', 'Text', 'SymbolGlyph', 'Divider', 'HdsNavigation', 'TextInput']) {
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
  for (const path of ['common/theme/Metrics', 'common/theme/TopicListStylePrefs', 'services/site/SiteUrl',
    'services/site/ForumProvider', 'services/site/reader/SiteAccountPagePolicy'])
    evaluate(read(path + '.ets').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''));
  const source = read('views/pages/SiteLibraryPage.ets');
  const ui = source.slice(source.indexOf('  build()'), source.indexOf('  private context(')).replace(/@Builder/g, '');
  const Page = evaluate('class Page {' + lower(ui) + ['accountSectionSupported', 'accountRoute', 'openAccountSection']
    .map(name => method(source, 'private ' + name)).join('\n') + '}; Page');
  const page = Object.assign(new Page(), { baseUrl, siteName: baseUrl === dz ? '吾爱破解' : '不可躺', active: true,
    primaryRoot: true, entries: [], libraryQuery: '', saved: true, top: 0, bottom: 0, scroller: {},
    account: { state: 'signedIn', name: '合成账号', uid: '901', notificationCount: 12, hasUnreadMessages: true,
      profileUrl: baseUrl === dz ? dz + '/home.php?mod=space&uid=901&do=profile' : tang + '/userdetails.php?id=901' },
    onOpenAccount: () => events.login++, onOpenDrafts: () => events.drafts++,
    onOpenSettings: () => events.settings++, onRefreshAccount: () => events.refresh++,
    onOpenAccountSection: route => routes.push(plain(route)), onBack() {}
  });
  function contains(node, text) { return node.type === 'Text' && node.args[0] === text || node.children.some(child => contains(child, text)); }
  function action(label) {
    const matches = nodes.filter(node => node.props.onClick && contains(node, label));
    assert.equal(matches.length, 1, `${label} has one unambiguous action`);
    return matches[0];
  }
  return { page, nodes, routes, events, action,
    render() { nodes.length = 0; page.build(); },
    click(label) { const node = action(label); assert.notEqual(node.props.enabled, false); node.props.onClick(); },
    labels: () => nodes.filter(node => node.type === 'Text').map(node => node.args[0])
  };
}

// Breaks caught: duplicate/missing entries, a vertical stack replacing the common
// quick row, wrong provider choices, or a quick action bypassing account routing.
for (const [base, labels, expected] of [
  [dz, ['我的主题', '我的回复', '账号收藏', '本机草稿'], [
    { kind: 'topics', url: dz + '/home.php?mod=space&uid=901&do=thread&view=me&type=thread&from=space', explicit: true },
    { kind: 'replies', url: dz + '/home.php?mod=space&uid=901&do=thread&view=me&type=reply&from=space', explicit: true },
    { kind: 'favorites', url: dz + '/home.php?mod=space&do=favorite&type=thread', explicit: true }]],
  [tang, ['账号收藏', '本机草稿'], [
    { kind: 'favorites', url: tang + '/torrents.php?inclbookmarked=1&allsec=1&incldead=0', explicit: true }]]
]) {
  test(`${base} groups every quick action once while retaining account destinations`, () => {
    const view = fixture(base); view.render();
    const quick = labels.map(label => view.action(label));
    assert.equal(quick[0].parent.type, 'Row');
    for (const node of quick) { assert.equal(node.parent, quick[0].parent); assert.equal(node.props.layoutWeight, 1); }
    for (const label of labels) { assert.equal(view.labels().filter(value => value === label).length, 1); view.click(label); }
    assert.deepEqual(view.routes, expected); assert.equal(view.events.drafts, 1);
    if (base === tang) assert.equal(view.labels().some(label => ['我的主题', '我的回复', '通知'].includes(label)), false);
    assert.ok(view.labels().includes('还没有收藏'), 'local empty content remains in the complete page');
  });
}

test('compact account entries still request identity confirmation for guests and malformed identity', () => {
  const view = fixture();
  for (const account of [{ state: 'guest', name: '' }, { state: 'signedIn', name: '缺少身份' }]) {
    view.page.account = account; view.render();
    for (const label of ['账号资料', '我的主题', '我的回复', '账号收藏', '通知', '私信']) view.click(label);
  }
  assert.equal(view.events.login, 12); assert.deepEqual(view.routes, []);
  view.click('本机草稿'); assert.equal(view.events.drafts, 1);
  view.page.active = false; view.click('账号收藏'); assert.equal(view.events.login, 12);
});

// Breaks caught: message/read side-effect notices silently ellipsized, profile or
// notification actions removed, or the existing upper-right settings action lost.
test('account notices stay readable and profile, notification and titlebar actions remain wired', () => {
  const view = fixture(); view.render();
  for (const text of ['12 条提醒 · 打开后可能标为已读', '有新私信 · 打开后站点可能清除提醒']) {
    const node = view.nodes.find(node => node.type === 'Text' && node.args[0] === text);
    assert.ok(node); assert.notEqual(node.props.maxLines, 1, 'side-effect notice may wrap');
  }
  view.click('账号资料'); view.click('通知'); view.click('私信');
  assert.deepEqual(view.routes, [
    { kind: 'profile', url: dz + '/home.php?mod=space&uid=901&do=profile', explicit: true },
    { kind: 'notifications', url: dz + '/home.php?mod=space&do=notice', explicit: true },
    { kind: 'messages', url: dz + '/home.php?mod=space&do=pm', explicit: true }
  ]);
  const navigation = view.nodes.find(node => node.type === 'HdsNavigation');
  navigation.props.titleBar.content.menu.value[0].content.action();
  assert.equal(view.events.settings, 1);
  view.click('合成账号'); assert.equal(view.events.refresh, 1);
});

test('TangPT message notice preserves its read-only and read-state explanation', () => {
  const view = fixture(tang); view.render();
  const node = view.nodes.find(node => node.type === 'Text' && node.args[0] === '只读收件箱 · 打开详情可能标为已读');
  assert.ok(node); assert.notEqual(node.props.maxLines, 1);
  view.click('站内消息');
  assert.deepEqual(view.routes, [{ kind: 'messages', url: tang + '/messages.php', explicit: true }]);
});
