import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

// Only lower ArkUI's container syntax; every row expression and modifier below
// is executed from the production builder. The recorder stands in for ArkUI,
// which is unavailable to Node, and contains no application style decisions.
function closing(source, start, open, close) {
  let depth = 0, quote = '', comment = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i], next = source[i + 1];
    if (comment === '//') { if (char === '\n') comment = ''; continue; }
    if (comment === '/*') { if (char === '*' && next === '/') { comment = ''; i++; } continue; }
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (char === '/' && (next === '/' || next === '*')) { comment = char + next; i++; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced builder at ${start}`);
}
function lowerContainers(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Column|Row|Button|Stack|List|ListItem|Flex|Text|Menu)\(/g)) {
    const open = match.index + match[0].length - 1;
    const end = closing(source, open, '(', ')');
    const block = end + 1 + (source.slice(end + 1).match(/^\s*/)[0].length);
    if (source[block] !== '{') continue;
    const close = closing(source, block, '{', '}');
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}
function recordUi(context, types) {
  const nodes = [], stack = [];
  for (const type of types) {
    context[type] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type, args, props: {}, parent: stack.at(-1), children: [] };
      node.parent?.children.push(node); nodes.push(node);
      if (children) { stack.push(node); children(); stack.pop(); }
      const modifiers = new Proxy({}, { get: (_, key) => (...values) => { node.props[key] = values[0]; return modifiers; } });
      return modifiers;
    };
  }
  return nodes;
}

function method(source, name) {
  const match = new RegExp(`^  (?:private )?${name}\\(`, 'm').exec(source);
  assert.ok(match, `production method ${name} exists`);
  const open = source.indexOf('{', match.index);
  return source.slice(match.index, closing(source, open, '{', '}') + 1);
}

// Builder/preference integration only, not a whole Search lifecycle or network
// test. SDK UI/preferences/keyboard are controlled; row expressions, scalar
// declarations, normalization, history and click handlers all stay real.
function nativeSearchFixture(persisted = {}) {
  const storage = new Map();
  const stores = new Map([['app_settings', new Map(Object.entries(persisted))]]);
  const opened = [], keyboard = [];
  const context = vm.createContext({
    $r: value => value, $rawfile: value => value,
    ForEach: (items, render) => items.forEach(render),
    Log: { i() {}, e() {} },
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) },
    preferences: { getPreferencesSync(_context, { name }) {
      if (!stores.has(name)) stores.set(name, new Map());
      const values = stores.get(name);
      return { getSync: (key, fallback) => values.has(key) ? values.get(key) : fallback,
        putSync: (key, value) => values.set(key, value), flush: () => Promise.resolve() };
    } },
    inputMethod: { getController: () => ({ stopInputSession: () => keyboard.push('hidden') }) }
  });
  for (const name of ['FontWeight', 'Color', 'TextOverflow', 'TextVerticalAlign', 'ImageSpanAlignment',
    'HorizontalAlign', 'VerticalAlign', 'Curve', 'TouchType', 'ResponseType', 'FlexWrap', 'FlexAlign',
    'ItemAlign', 'SafeAreaType', 'SafeAreaEdge', 'Alignment']) {
    context[name] = new Proxy({}, { get: (_, key) => key });
  }
  const nodes = recordUi(context, ['Column', 'Row', 'Button', 'Stack', 'List', 'ListItem', 'Flex', 'Text', 'Span',
    'Menu', 'MenuItem', 'Divider', 'LoadingProgress', 'UserAvatar', 'TopicMetadataBadges']);
  const evaluate = source => vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  function load(path, source = read(path)) {
    const exports = [...source.matchAll(/^export (?:class|const|function) (\w+)/gm)].map(match => match[1]);
    source = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(context, evaluate(`(() => { ${source}; return { ${exports.join(',')} }; })()`));
  }
  for (const path of ['common/constants/AppConstants.ets', 'services/site/SiteScope.ets',
    'services/search/SearchHistoryStore.ets', 'services/search/SearchScope.ets',
    'common/theme/TopicListStylePrefs.ets', 'services/site/CategoryIndex.ets',
    'common/utils/RelativeTime.ets', 'services/topic/TopicMetadata.ets']) load(path);
  const incoming = read('views/components/HomeIncomingTopicsPrompt.ets');
  load('views/components/HomeIncomingTopicsPrompt.ets', incoming.slice(0, incoming.indexOf('@Component')));
  evaluate("AppConstants.setActiveSite('https://linux.do', 'linux.do'); TopicListStylePrefs.load({});");
  function bindScalars(page, source) {
    for (const match of source.matchAll(/@StorageProp\((TOPIC_LIST_\w+_KEY)\) private (\w+): number = ([^;]+);/g)) {
      const key = evaluate(match[1]), fallback = evaluate(match[3]);
      Object.defineProperty(page, match[2], { get: () => storage.has(key) ? storage.get(key) : fallback });
    }
  }
  const rowSource = read('views/components/TopicListItem.ets');
  const rowMethods = ['build', 'unreadBadgeFontSizeValue', 'inlineIconSizeValue', 'hasUnreadBadge', 'hasRowMenu',
    'canMarkRead', 'RowMenu', 'replyCountText', 'getRelativeTime', 'hasBadges', 'getTags',
    'blurbSegments', 'titleSegments', 'segmentsOf'];
  evaluate(rowSource.slice(rowSource.indexOf('const CARD_RADIUS_COMPACT'), rowSource.indexOf('@Component')));
  const RowView = evaluate(`class RowView { ${lowerContainers(rowMethods.map(name => method(rowSource, name)).join('\n'))} }; RowView`);
  const row = Object.assign(new RowView(), { accent: { color: '#1264C5', surface: '#E8F1FE' },
    searchHighlights: [], contentHorizontalPadding: 0, cardMode: false, rowMenuAppearedAt: 0,
    incomingHighlightActive: false, incomingInsertProgress: 1, incomingInsertDistance: 0,
    incomingInsertFadeIn: false, pressed: false });
  bindScalars(row, rowSource);
  context.TopicListItem = props => { Object.assign(row, props); row.build(); };
  const overlaySource = read('views/components/SearchOverlay.ets');
  // Current production constants, not fixture copies of filter/layout values.
  evaluate(overlaySource.slice(overlaySource.indexOf('const LOG_TAG'), overlaySource.indexOf('@Component'))
    .replace(/^export /gm, ''));
  const overlayMethods = ['ResultsView', 'searchBarBottomOffset', 'resultCount', 'handleResultClick',
    'handleResultUnreadClick', 'saveHistory', 'trimmedQuery', 'hostContext', 'hideKeyboard'];
  const Overlay = evaluate(`class Overlay { ${lowerContainers(overlayMethods.map(name => method(overlaySource, name)).join('\n'))} }; Overlay`);
  const topic = { id: 42, title: '实际原生搜索标题', author: { username: 'reader' },
    searchBlurb: '实际原生搜索摘要', postsCount: 1, lastPostedAt: '' };
  const page = Object.assign(new Overlay(), { searchType: context.SEARCH_TYPE_TOPICS, results: [topic], userResults: [],
    categories: [], highlights: [], isLoadingMore: false, hasMore: false, isSearching: false,
    errorMessage: '', hasSearched: true, sysTopInset: 0, query: '  原生搜索  ',
    getUIContext: () => ({ getHostContext: () => ({}) }), onOpenTopic: value => opened.push(value) });
  return {
    topic,
    // Read the raw preference mirror before row helpers can clamp it again.
    scalar(key) { return storage.get(key); },
    style(values) {
      for (const [name, value] of Object.entries(values)) context.TopicListStylePrefs[`set${name}`](value);
    },
    render() {
      nodes.length = 0;
      page.ResultsView();
      const title = nodes.find(node => node.type === 'Text' && node.children.some(child => child.type === 'Span' && child.args[0] === topic.title));
      const summary = nodes.find(node => node.type === 'Text' && node.children.some(child => child.type === 'Span' && child.args[0] === topic.searchBlurb));
      assert.ok(title && summary, 'actual native row renders title and search summary');
      return plain({ titleSize: title.props.fontSize, titleHeight: title.props.lineHeight, titleWeight: title.props.fontWeight,
        secondarySize: summary.props.fontSize, top: title.parent.parent.props.padding?.top,
        bottom: title.parent.parent.props.padding?.bottom, summaryLines: summary.props.maxLines });
    },
    open() {
      const rowClick = nodes.find(node => node.type === 'Column' && node.props.onClick);
      assert.ok(rowClick, 'actual native row click is available');
      rowClick.props.onClick();
      return { opened, history: plain(context.SearchHistoryStore.load({})), keyboard: [...keyboard] };
    }
  };
}

// Breaks caught: hardcoded row styles, wrong scalar keys, or missing preference
// normalization leave actual native results unresponsive to user choices.
test('native search rows rerender with small and maximum list preferences', () => {
  const view = nativeSearchFixture();
  view.style({ TitleFontSize: 13, TitleFontWeight: 400, LineHeightRatio: 1.15, RowPadding: 4 });
  assert.deepEqual(view.render(), { titleSize: 13, titleHeight: 15, titleWeight: 400, secondarySize: 10, top: 4, bottom: 4, summaryLines: 2 });
  view.style({ TitleFontSize: 21, TitleFontWeight: 600, LineHeightRatio: 1.9, RowPadding: 20 });
  assert.deepEqual(view.render(), { titleSize: 21, titleHeight: 40, titleWeight: 600, secondarySize: 17, top: 20, bottom: 20, summaryLines: 2 });
});

test('native search rows use shared defaults and clamp corrupt setter preferences', () => {
  const view = nativeSearchFixture();
  assert.equal(view.scalar('topicListLineHeightRatio'), 1.35, 'load mirrors the default ratio before rendering');
  assert.deepEqual(view.render(), { titleSize: 17, titleHeight: 23, titleWeight: 400, secondarySize: 13, top: 5, bottom: 5, summaryLines: 2 });
  view.style({ TitleFontSize: 999, TitleFontWeight: 700, LineHeightRatio: NaN, RowPadding: -1 });
  assert.equal(view.scalar('topicListLineHeightRatio'), 1.35, 'the setter mirrors the normalized NaN fallback before rendering');
  assert.deepEqual(view.render(), { titleSize: 21, titleHeight: 28, titleWeight: 400, secondarySize: 17, top: 4, bottom: 4, summaryLines: 2 });
});

test('native search normalizes corrupt persisted styles before its first result render', () => {
  const view = nativeSearchFixture({ topic_list_title_font_size: 999, topic_list_title_font_weight: 700,
    topic_list_line_height_ratio: NaN, topic_list_row_padding: -1 });
  assert.equal(view.scalar('topicListLineHeightRatio'), 1.35, 'load mirrors the normalized NaN fallback before the first render');
  assert.deepEqual(view.render(), { titleSize: 21, titleHeight: 28, titleWeight: 400, secondarySize: 17, top: 4, bottom: 4, summaryLines: 2 });
});

// Breaks caught: omitted load/setter clamps can be hidden by titleLineHeight's
// own clamp. Check the raw scalar mirror first, with independent literal bounds.
for (const { bound, input, ratio, height } of [
  { bound: 'below-minimum', input: 1, ratio: 1.15, height: 20 },
  { bound: 'above-maximum', input: 2, ratio: 1.9, height: 32 }
]) {
  test(`native search clamps ${bound} setter ratio before row rendering`, () => {
    const view = nativeSearchFixture();
    view.style({ LineHeightRatio: input });
    assert.equal(view.scalar('topicListLineHeightRatio'), ratio, 'the setter clamps the raw mirrored ratio, not only the row height');
    assert.deepEqual(view.render(), { titleSize: 17, titleHeight: height, titleWeight: 400, secondarySize: 13, top: 5, bottom: 5, summaryLines: 2 });
  });
  test(`native search clamps ${bound} persisted ratio before its first row render`, () => {
    const view = nativeSearchFixture({ topic_list_line_height_ratio: input });
    assert.equal(view.scalar('topicListLineHeightRatio'), ratio, 'load clamps the raw mirrored ratio before the first render');
    assert.deepEqual(view.render(), { titleSize: 17, titleHeight: height, titleWeight: 400, secondarySize: 13, top: 5, bottom: 5, summaryLines: 2 });
  });
}

// Breaks caught: a compact result drops its action, rewrites the destination, or
// lets the excerpt expand to rival the user-selected maximum-size title.
test('compact native search keeps maximum title size, bounded summary and original topic destination', () => {
  const view = nativeSearchFixture();
  view.style({ TitleFontSize: 21 });
  assert.equal(view.render().titleSize, 21);
  assert.equal(view.render().summaryLines, 2);
  const result = view.open();
  assert.equal(result.opened.length, 1);
  assert.equal(result.opened[0], view.topic, 'the same topic is forwarded, without a URL rewrite or clone');
  assert.deepEqual(result.history, ['原生搜索']);
  assert.deepEqual(result.keyboard, ['hidden']);
});
