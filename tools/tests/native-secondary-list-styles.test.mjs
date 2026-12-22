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
function lowerContainers(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Column|Row|Button)\(/g)) {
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
function fixture(kind) {
  const source = read(`views/pages/${kind === 'search' ? 'SiteSearchPage' : 'SiteLibraryPage'}.ets`);
  const nodes = [], stack = [], storage = new Map();
  const context = vm.createContext({
    $r: value => value, FontWeight: { Regular: 400, Medium: 500, SemiBold: 600 },
    TextOverflow: { Ellipsis: 'ellipsis' }, HorizontalAlign: { Start: 'start' },
    Color: { Transparent: 'transparent' }, ButtonType: { Circle: 'circle' },
    ForEach: (items, render) => items.forEach(render)
  });
  for (const name of ['Column', 'Row', 'Text', 'Button', 'SymbolGlyph']) {
    context[name] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type: name, args, props: {}, parent: stack.at(-1), children: [] };
      if (node.parent) node.parent.children.push(node);
      nodes.push(node);
      if (children) { stack.push(node); children(); stack.pop(); }
      let modifiers;
      modifiers = new Proxy({}, { get: (_, name) => (...args) => { node.props[name] = args[0]; return modifiers; } });
      return modifiers;
    };
  }
  for (const file of ['Metrics', 'TopicListStylePrefs']) {
    const module = read(`common/theme/${file}.ets`).replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(module, { mode: 'transform' }), context);
  }
  const title = '实际渲染的主题标题';
  const item = { title, meta: '实际渲染的搜索摘要', url: 'https://www.52pojie.cn/thread-42-1-1.html', time: 1000 };
  const opened = [];
  const page = { items: [item], saved: true, savingLibrary: false, onOpenPage(url) { opened.push(url); } };
  // Bind the real scalar declarations: missing/wrong keys or frozen reads fail
  // when the same mounted page renders again after the storage values change.
  for (const match of source.matchAll(/@StorageProp\((TOPIC_LIST_\w+_KEY)\) private (\w+): number = ([^;]+);/g)) {
    const key = vm.runInContext(match[1], context), fallback = vm.runInContext(match[3], context);
    Object.defineProperty(page, match[2], { get: () => storage.has(key) ? storage.get(key) : fallback });
  }
  let body;
  if (kind === 'search') {
    const start = source.indexOf('ForEach(this.items,');
    assert.ok(start >= 0, 'execute the actual search result loop');
    body = source.slice(start, closing(source, source.indexOf('(', start), '(', ')') + 1);
  } else {
    const start = source.indexOf('private LibraryEntry(');
    const open = source.indexOf('{', start);
    assert.ok(start >= 0, 'execute the actual library entry builder');
    body = source.slice(open + 1, closing(source, open, '{', '}'));
  }
  const render = vm.runInContext(stripTypeScriptTypes(`(function(entry) { ${lowerContainers(body)} })`, { mode: 'transform' }), context);
  return {
    set(values) { for (const [key, value] of Object.entries(values)) storage.set(key, value); },
    open() { nodes.find(node => node.props.onClick)?.props.onClick(); return [...opened]; },
    summaryLines() { return nodes.find(node => node.type === 'Text' && node.args[0] === item.meta)?.props.maxLines; },
    render() {
      nodes.length = 0;
      render.call(page, item);
      const titleNode = nodes.find(node => node.type === 'Text' && node.args[0] === title);
      assert.ok(titleNode, 'the visible result title is rendered');
      const secondary = titleNode.parent.children.find(node => node.type === 'Text' && node !== titleNode);
      assert.ok(secondary, 'the visible result summary/date is rendered');
      const padding = titleNode.parent.props.padding;
      return plain({ titleSize: titleNode.props.fontSize, titleHeight: titleNode.props.lineHeight,
        titleWeight: titleNode.props.fontWeight, secondarySize: secondary.props.fontSize,
        top: typeof padding === 'number' ? padding : padding?.top,
        bottom: typeof padding === 'number' ? padding : padding?.bottom });
    }
  };
}

// Regression break: hardcoded row modifiers, a wrong scalar storage key or an
// omitted clamp leaves visible search/library rows unaffected by list settings.
for (const kind of ['search', 'library']) {
  test(`${kind} rows rerender with small and maximum list preferences`, () => {
    const view = fixture(kind);
    view.set({ topicListTitleFontSize: 13, topicListTitleFontWeight: 400, topicListLineHeightRatio: 1.15, topicListRowPadding: 4 });
    assert.deepEqual(view.render(), { titleSize: 13, titleHeight: 15, titleWeight: 400, secondarySize: 10, top: kind === 'search' ? 8 : 11, bottom: kind === 'search' ? 8 : 11 });
    view.set({ topicListTitleFontSize: 21, topicListTitleFontWeight: 600, topicListLineHeightRatio: 1.9, topicListRowPadding: 20 });
    assert.deepEqual(view.render(), { titleSize: 21, titleHeight: 40, titleWeight: 600, secondarySize: 17, top: kind === 'search' ? 20 : 27, bottom: kind === 'search' ? 20 : 27 });
  });
  test(`${kind} rows use shared defaults and clamp corrupt list preferences`, () => {
    const view = fixture(kind);
    assert.deepEqual(view.render(), { titleSize: 17, titleHeight: 23, titleWeight: 400, secondarySize: 13, top: kind === 'search' ? 8 : 12, bottom: kind === 'search' ? 8 : 12 });
    view.set({ topicListTitleFontSize: 999, topicListTitleFontWeight: 700, topicListLineHeightRatio: NaN, topicListRowPadding: -1 });
    assert.deepEqual(view.render(), { titleSize: 21, titleHeight: 28, titleWeight: 400, secondarySize: 17, top: kind === 'search' ? 8 : 11, bottom: kind === 'search' ? 8 : 11 });
  });
}

// Breaks caught: a compact result drops its action, rewrites the destination, or
// lets the excerpt expand to rival the user-selected maximum-size title.
test('compact search keeps maximum title size, bounded summary and original destination', () => {
  const view = fixture('search');
  view.set({ topicListTitleFontSize: 21 });
  assert.equal(view.render().titleSize, 21);
  assert.equal(view.summaryLines(), 2);
  assert.deepEqual(view.open(), ['https://www.52pojie.cn/thread-42-1-1.html']);
});
