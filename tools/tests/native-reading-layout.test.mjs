import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

// Execute production Builder branches, callbacks and modifiers. Only ArkUI's
// container syntax is lowered to functions because the native engine is absent.
function closing(source, start, open, close) {
  let depth = 0, quote = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw Error(`Unbalanced Builder at ${start}`);
}
function method(source, name, optional = false) {
  const match = source.match(new RegExp(`^  (?:private )?${name}\\(`, 'm'));
  if (!match && optional) return '';
  assert.ok(match, `production method ${name} exists`);
  const start = match.index, args = source.indexOf('(', start);
  const open = source.indexOf('{', closing(source, args, '(', ')') + 1);
  return source.slice(start, closing(source, open, '{', '}') + 1);
}
function lower(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Stack|Scroll|Column|Row|Button|Flex)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`],
      [closing(source, block, '{', '}'), closing(source, block, '{', '}') + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}
function runtime() {
  const nodes = [], stack = [], events = [];
  const context = vm.createContext({ $r: value => value, ForEach: (items, render) => items.forEach(render), getFaIcon: value => value });
  for (const name of ['FontWeight', 'TextOverflow', 'Color', 'ButtonType', 'HitTestMode', 'TextAlign', 'CopyOptions',
    'FlexWrap', 'FlexAlign', 'BarState', 'EdgeEffect', 'Alignment', 'SafeAreaType', 'SafeAreaEdge', 'HorizontalAlign', 'VerticalAlign', 'WordBreak'])
    context[name] = new Proxy({}, { get: (_, prop) => prop });
  for (const type of ['Stack', 'Web', 'Column', 'Row', 'Button', 'Text', 'SymbolGlyph', 'Scroll', 'Flex', 'LoadingProgress', 'Divider', 'NexusImage', 'Blank', 'FaIconView']) {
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
  for (const file of ['common/theme/Metrics', 'common/theme/ReadingFontSizePrefs', ...['SiteUrl', 'ForumProvider',
    'nexus/NexusSitePolicy', 'discuz/DiscuzSitePolicy', 'reader/SiteAccountPagePolicy'].map(name => 'services/site/' + name)])
    evaluate(read(file + '.ets').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''));
  return { nodes, events, evaluate };
}
function nodeText(nodes, value) {
  const matches = nodes.filter(node => node.type === 'Text' && node.args[0] === value);
  assert.equal(matches.length, 1, `render complete text once: ${value.slice(0, 70)}`);
  return matches[0];
}
function card(node) {
  for (let parent = node; parent; parent = parent.parent)
    if (parent.props.backgroundColor === 'app.color.surface_card') return parent;
}
function detailFixture(blocks) {
  const view = runtime(), source = read('views/pages/NexusSitePage.ets');
  const names = ['DetailContent', 'postSections', 'DetailBlock', 'Metadata', 'EmptyContent', 'MessageContent',
    'PageActions', 'TorrentDownloadActions', 'actionTitle', 'Pagination', 'TitleContent', 'headerTitle', 'readingMetrics', 'isDiscuz', 'siteLabel', 'isRootSurface', 'openImage'];
  const Page = view.evaluate('class Page {' + lower(names.map(name => method(source, name)).join('\n') +
    method(source, 'DetailHeader', true)) + '}; Page');
  const page = Object.assign(new Page(), {
    url: 'https://www.52pojie.cn/', primaryRoot: false, pageTitle: '吾爱破解', readingBodySize: 19, readingLineRatio: 1.6,
    page: { kind: 'detail', url: 'https://www.52pojie.cn/thread-42-1-1.html', title: '一段完整保留而且不该在导航重复的长中文主题标题',
      meta: '2026-11-26 · 阅读 42', blocks, pages: [], actions: [] },
    navigateTo: url => view.events.push(['reader', url]), pauseReading: () => view.events.push(['pause']),
    onOpenImages: (images, index) => view.events.push(['images', plain(images), index]),
    onOpenLink: url => view.events.push(['web', url]), pageMenu: () => [], scrollToTop() {}, compose() {}
  });
  return { ...view, page, render() { view.nodes.length = 0; page.TitleContent(); page.DetailContent(page.page); return view.nodes; } };
}
const imageA = 'https://img.example.org/a.png', imageB = 'https://img.example.org/b.png';
const firstBody = '第一楼完整正文，保持阅读字号。', secondBody = '第二楼独立正文。';
const twoPosts = [
  { type: 'postHeader', text: '作者甲 · 1 楼', url: '' }, { type: 'text', text: firstBody, url: '' },
  { type: 'image', text: '插图甲', url: imageA, width: 640, height: 480 },
  { type: 'link', text: '原生主题链接', url: 'https://www.52pojie.cn/thread-43-1-1.html' },
  { type: 'postHeader', text: '作者乙 · 2 楼', url: '' }, { type: 'text', text: secondBody, url: '' },
  { type: 'image', text: '插图乙', url: imageB, width: 400, height: 900 }
];

// Breaks caught: full title duplicated in the toolbar, a detached title card,
// title accidentally repeated for each floor, or dropped full-body content.
test('detail presents the full title once within the first post and keeps later posts separate', () => {
  const view = detailFixture(twoPosts), nodes = view.render();
  const title = nodeText(nodes, view.page.page.title), first = nodeText(nodes, firstBody), second = nodeText(nodes, secondBody);
  assert.equal(card(title), card(first), 'title and first post are one reading card');
  assert.equal(card(nodeText(nodes, '作者甲 · 1 楼')), card(first));
  assert.notEqual(card(first), card(second), 'subsequent floor remains a separate card');
  assert.equal(card(nodeText(nodes, '2026-11-26')), card(first));
  assert.equal(first.props.fontSize, 19, 'existing body preference still reaches the displayed paragraph');
  nodeText(nodes, '主题详情');
});

test('an empty detail retains its complete title and readable empty-state explanation', () => {
  const view = detailFixture([]), nodes = view.render();
  assert.ok(card(nodeText(nodes, view.page.page.title)));
  nodeText(nodes, '此页面没有可提取的正文');
});

test('resource detail uses a compact resource location label while web and login states retain theirs', () => {
  const view = detailFixture([{ type: 'text', text: firstBody, url: '' }]);
  view.page.url = 'https://www.tangpt.top/'; view.page.page.url = 'https://www.tangpt.top/details.php?id=42';
  nodeText(view.render(), '资源详情');
  view.page.webMode = true; assert.equal(view.page.headerTitle(), '网页浏览');
  view.page.accountFlow = true; assert.equal(view.page.headerTitle(), '登录 / 账号');
});

test('grouped detail keeps native links and both image viewer positions', () => {
  const view = detailFixture(twoPosts), nodes = view.render();
  nodeText(nodes, '原生主题链接').props.onClick();
  nodes.filter(node => node.type === 'NexusImage').at(1).args[0].onOpen();
  assert.deepEqual(view.events, [['reader', 'https://www.52pojie.cn/thread-43-1-1.html'], ['pause'],
    ['images', [{ url: imageA, fallbackUrl: imageA }, { url: imageB, fallbackUrl: imageB }], 1]]);
});

test('torrent copy is visible before the description and its tap does not trigger file download', () => {
  const view = detailFixture([{ type: 'text', text: firstBody, url: '' }]);
  view.page.url = 'https://www.tangpt.top/';
  view.page.page.url = 'https://www.tangpt.top/details.php?id=42';
  view.page.page.actions = ['download', 'bookmark'];
  view.page.copyDownloadLink = () => view.events.push('copy');
  view.page.performSiteAction = action => view.events.push(action);
  const nodes = view.render();
  const copy = nodes.find(node => node.type === 'Button' && node.args[0] === '复制种子链接');
  assert.ok(copy);
  assert.ok(nodes.indexOf(copy) < nodes.indexOf(nodeText(nodes, firstBody)));
  copy.props.onClick();
  assert.deepEqual(view.events, ['copy']);
  const files = nodes.filter(node => node.type === 'Button' && node.args[0] === '下载种子文件');
  assert.equal(files.length, 1);
  files[0].props.onClick();
  assert.deepEqual(view.events, ['copy', 'download']);
  assert.equal(nodes.some(node => node.type === 'Button' && node.args[0] === '下载种子'), false);
});

function accountFixture(changes = {}) {
  const view = runtime(), source = read('views/pages/SiteAccountPage.ets');
  const names = ['build', 'FavoriteType', 'openImage', 'openBlock', 'sectionTitle', 'stateTitle', 'stateDescription'];
  const Page = view.evaluate('class Page {' + lower(names.map(name => method(source, name)).join('\n')) + '}; Page');
  const page = Object.assign(new Page(), {
    baseUrl: 'https://www.tangpt.top', route: { kind: 'message', url: 'https://www.tangpt.top/messages.php?action=viewmessage&id=903', explicit: true },
    active: true, phase: 'ready', top: 0, bottom: 0, canReadAccount: () => true,
    document: { title: '完整消息', meta: '', fields: [], blocks: [], items: [], pages: [], ...changes },
    onOpenImages: (images, index) => view.events.push(['images', plain(images), index]),
    onOpenWeb: url => view.events.push(['web', url]), onOpenPage: url => view.events.push(['reader', url]),
    onOpenAccountSection: route => view.events.push(['account', plain(route)])
  });
  return { ...view, page, render() { view.nodes.length = 0; page.build(); return view.nodes; } };
}

// Breaks caught: one-card-per-field or paragraph fragmentation, lost field/body
// text, blank cards for empty sections, or image/link callbacks losing targets.
test('account profile fields share one reading card with every label and full value', () => {
  const longValue = '一个完整的账号资料值'.repeat(30);
  const view = accountFixture({ fields: [{ label: '注册时间', value: '2026-01-01' }, { label: '等级', value: longValue }] });
  const nodes = view.render(), first = nodeText(nodes, '2026-01-01'), second = nodeText(nodes, longValue);
  assert.equal(card(first), card(second), 'profile fields are grouped');
  assert.equal(card(nodeText(nodes, '注册时间')), card(nodeText(nodes, '等级')));
});

test('account message is a continuous card retaining complete text, all images and link actions', () => {
  const longBody = '完整消息正文，不能变成摘要。'.repeat(70);
  const blocks = [{ type: 'postHeader', text: '发件人 · 时间', url: '' }, { type: 'text', text: longBody, url: '' },
    { type: 'image', text: '甲图', url: imageA }, { type: 'webLink', text: '外部资料', url: 'https://example.org/article' },
    { type: 'link', text: '资源链接', url: 'https://www.tangpt.top/details.php?id=42' },
    { type: 'link', text: '下一封', url: 'https://www.tangpt.top/messages.php?action=viewmessage&id=904' },
    { type: 'image', text: '乙图', url: imageB }];
  const view = accountFixture({ blocks }), nodes = view.render(), body = nodeText(nodes, longBody);
  assert.equal(card(body), card(nodeText(nodes, '发件人 · 时间')));
  const images = nodes.filter(node => node.type === 'NexusImage');
  assert.equal(images.length, 2); assert.equal(card(images[0]), card(body)); assert.equal(card(images[1]), card(body));
  assert.equal(body.props.maxLines, undefined, 'message body is never a clipped summary');
  nodeText(nodes, '外部资料').props.onClick(); nodeText(nodes, '资源链接').props.onClick(); nodeText(nodes, '下一封').props.onClick();
  images[1].args[0].onOpen();
  assert.deepEqual(view.events, [['web', 'https://example.org/article'], ['reader', 'https://www.tangpt.top/details.php?id=42'],
    ['account', { kind: 'message', url: 'https://www.tangpt.top/messages.php?action=viewmessage&id=904', explicit: true }],
    ['images', [imageA, imageB], 1]]);
  view.page.canReadAccount = () => false;
  images[0].args[0].onOpen(); nodeText(nodes, '外部资料').props.onClick(); assert.equal(view.events.length, 4);
  nodeText(nodes, '打开、翻页或刷新后，站点可能将消息或通知标为已读，并清除提醒。');
});

test('empty account fields and body create no empty reading card', () => {
  const view = accountFixture(), nodes = view.render();
  assert.equal(nodes.filter(node => node.props.backgroundColor === 'app.color.surface_card').length, 0);
});
