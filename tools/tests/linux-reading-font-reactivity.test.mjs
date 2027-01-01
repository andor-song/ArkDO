import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Build the debug HAP first: this executes the SDK-generated production Builders,
// including their actual observer boundaries and captured Builder arguments.
// An explicit file is also accepted to replay the saved pre-fix RED artifact.
const root = new URL('../../', import.meta.url);
const compiledFile = process.env.ARKDO_COMPILED_POST_RICH_CONTENT || new URL(
  'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/views/components/PostRichContent.ts', root);
const compiled = readFileSync(compiledFile, 'utf8');
const read = name => readFileSync(new URL(`entry/src/main/ets/${name}.ets`, root), 'utf8');
const withoutImports = source => source.replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
const emojiUrl='https://cdn.ldstatic.com/images/emoji/twemoji/smile.png?v=15';
const emojiPixels={name:'native-emoji'};
const text = (value, extra = {}) => ({ type: 'text', text: value, ...extra });

function fixture(size = 15) {
  const observers = new Map(), nodes = new Map(), dependencies = new Map(), events = [];
  let nextId = 1, active;
  const context = vm.createContext({
    ViewPU: class {},
    Log: { i() {} },
    ContentImageCache: { getInstance: () => ({ publicImages: () => undefined, getCached: url => url === emojiUrl ? emojiPixels : undefined }) },
    $rawfile: value => value
  });
  for (const name of ['FontWeight', 'FontStyle', 'CopyOptions', 'TextAlign', 'HorizontalAlign', 'VerticalAlign',
    'ImageSpanAlignment', 'ImageFit', 'ScrollDirection', 'BarState', 'EdgeEffect', 'ImageRenderMode', 'Alignment', 'FlexDirection', 'ItemAlign', 'FlexAlign', 'Color', 'Curve'])
    context[name] = new Proxy({}, { get: (_, key) => key });
  // Native drawing is unavailable in Node. Record only the properties emitted by
  // real compiled callbacks; never re-run a whole Builder on a preference change.
  for (const type of ['Text', 'Span', 'ImageSpan', 'Image', 'Column', 'Row', 'Scroll', 'Flex', 'If', 'ForEach']) {
    context[type] = new Proxy({}, { get: (_, name) => (...args) => {
      if (name === 'pop') return;
      assert.ok(active, `${type}.${String(name)} belongs to an SDK observer`);
      if (name === 'create') {
        if (!nodes.has(active.id)) nodes.set(active.id, { id: active.id, type, value: args[0], props: {} });
        return;
      }
      nodes.get(active.id).props[name] = args[0];
    } });
  }
  const evaluate = source => vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  const load = (file, names) => Object.assign(context,
    evaluate(`(() => { ${withoutImports(read(file))}; return { ${names.join(',')} }; })()`));
  load('common/theme/ReadingFontSizePrefs', ['readingBodyLineHeight', 'readingBadgeFontSize', 'readingHeadingFontSize', 'readingHeadingLineHeight', 'readingInlineCodeFontSize']);
  load('services/content/RichContentTypes', ['RichBlockType', 'RichInlineType']);
  load('services/topic/LinkClicks', ['clicksForHref']);
  load('services/network/NativeRcpTransport', ['nativeRelativePath']);
  load('services/network/NativeMediaAddress', ['NativeMediaAddress']);
  const Component = evaluate(`(() => { ${withoutImports(compiled)}; return PostRichContent; })()`);
  const page = Object.create(Component.prototype);

  function run(observer, initial) {
    const prior = active; active = observer;
    try { observer.callback(observer.id, initial); } finally { active = prior; }
  }
  function removeDescendants(parentId) {
    for (const observer of [...observers.values()]) {
      if (observer.parentId !== parentId) continue;
      removeDescendants(observer.id); observers.delete(observer.id); nodes.delete(observer.id);
    }
  }
  page.observeComponentCreation2 = callback => {
    const observer = { id: nextId++, parentId: active?.id, callback };
    observers.set(observer.id, observer); run(observer, true);
  };
  page.ifElseBranchUpdateFunction = (branch, render) => {
    if (active.branch === branch) return;
    removeDescendants(active.id); active.branch = branch; render();
  };
  page.forEachUpdateFunction = (id, items, render, key) => {
    const observer = observers.get(id), existing = observer.keys || new Set();
    items.forEach((item, index) => { if (!existing.has(key(item, index))) render(item, index); });
    observer.keys = new Set(items.map(key));
  };
  function state(name, value) {
    Object.defineProperty(page, name, {
      get() {
        if (active) {
          if (!dependencies.has(name)) dependencies.set(name, new Set());
          dependencies.get(name).add(active.id);
        }
        return value;
      },
      set(next) {
        value = next;
        for (const id of [...(dependencies.get(name) || [])]) {
          const observer = observers.get(id);
          if (observer) run(observer, false);
        }
      }
    });
  }
  state('readingBodyFontSize', size); state('readingLineHeightRatio', 1.47);
  state('revealedSpoilers', []); state('mathImages', new Map()); state('inlinePictures', new Map()); state('appIsDark', false);
  state('expandedDisclosures', ['already-open']); state('expandedQuotes', ['quote']); state('toggledCallouts', ['callout']);
  page.linkClicks = new Map([['https://example.org/link', 4]]);
  page.onOpenLink = url => events.push(['open', url]);
  page.onTrackLink = url => events.push(['track', url]);
  page.getUIContext = () => ({ animateTo: (_options, action) => action() });
  const all = type => [...nodes.values()].filter(node => node.type === type);
  const one = (type, value) => {
    const matches = all(type).filter(node => node.value === value);
    assert.equal(matches.length, 1, `${type} ${JSON.stringify(value)} rendered once`);
    return matches[0];
  };
  return { page, events, all, one, ids: () => [...nodes.keys()] };
}

// Break caught: a Span captures a computed primitive size in the ForEach item
// generator, so only its parent Text changes when AppStorage updates 15 -> 19.
test('mounted paragraph glyphs update in both directions without rebuilding inline nodes', () => {
  const view = fixture(), { page } = view;
  page.InlineTextBlock([text('正文'), text('强调', { bold: true, italic: true })], 0, 'paragraph');
  const ids = view.ids(), body = view.one('Span', '正文'), emphasis = view.one('Span', '强调');
  assert.equal(body.props.fontSize, 15);
  page.readingBodyFontSize = 19;
  assert.equal(view.one('Text', undefined).props.lineHeight, 28);
  assert.equal(body.props.fontSize, 19, 'mounted glyphs must follow the new body preference');
  assert.equal(emphasis.props.fontSize, 19);
  assert.equal(emphasis.props.fontWeight, 'Bold'); assert.equal(emphasis.props.fontStyle, 'Italic');
  page.readingBodyFontSize = 15;
  assert.equal(body.props.fontSize, 15);
  page.readingLineHeightRatio = 2;
  assert.equal(view.one('Text', undefined).props.lineHeight, 30);
  assert.equal(body.props.fontSize, 15);
  assert.deepEqual(view.ids(), ids, 'a reading preference must update existing nodes');
});

test('mounted headings preserve level and bold styling while following body preference', () => {
  for (const [level, initial, enlarged, lineHeight] of [[1, 22, 28, 36], [2, 20, 25, 33], [3, 17, 22, 30]]) {
    const view = fixture();
    view.page.HeadingBlock({ type: 'heading', level, inlines: [text('标题')] }, 0, 'heading');
    const title = view.one('Span', '标题'), ids = view.ids();
    assert.equal(title.props.fontSize, initial);
    view.page.readingBodyFontSize = 19;
    assert.equal(title.props.fontSize, enlarged, `H${level} glyphs resize without reopening`);
    assert.equal(title.props.fontWeight, 'Bold');
    assert.equal(view.one('Text', undefined).props.lineHeight, lineHeight);
    view.page.readingBodyFontSize = 15;
    assert.equal(title.props.fontSize, initial); assert.deepEqual(view.ids(), ids);
  }
});

test('list markers and table body spans keep matching updated paragraph typography', () => {
  const view = fixture(), { page } = view;
  page.ListBlock({ type: 'list', ordered: true, items: [{ inlines: [text('列表正文')] }] }, 0, 'list');
  page.TableBlock({ type: 'table', tableRows: [{ cells: [{ inlines: [text('表格正文')] }] }] }, 0, 'table');
  const ids = view.ids(); page.readingBodyFontSize = 19;
  assert.equal(view.one('Text', '1.').props.fontSize, 19);
  assert.equal(view.one('Text', '1.').props.lineHeight, 28);
  assert.equal(view.one('Span', '列表正文').props.fontSize, 19);
  assert.equal(view.one('Span', '表格正文').props.fontSize, 19);
  assert.deepEqual(view.ids(), ids);
});

test('links, inline code, badges and click targets retain their existing live behavior', () => {
  const view = fixture();
  view.page.InlineTextBlock([{ type: 'link', text: '链接', href: 'https://example.org/link', attachment: true },
    { type: 'code', text: 'code()' }], 0, 'links');
  const ids = view.ids(); view.page.readingBodyFontSize = 19;
  const link = view.one('Span', '链接'), code = view.one('Span', 'code()');
  assert.equal(link.props.fontSize, 19); assert.equal(code.props.fontSize, 18);
  assert.equal(code.props.fontFamily, 'monospace');
  assert.equal(view.one('Span', ' 4 ').props.fontSize, 18);
  assert.equal(view.one('Span', ' 4 ').props.lineHeight, 28);
  link.props.onClick(); view.all('ImageSpan')[0].props.onClick();
  assert.deepEqual(view.events, [['open', 'https://example.org/link'], ['track', 'https://example.org/link'],
    ['open', 'https://example.org/link'], ['track', 'https://example.org/link']]);
  assert.deepEqual(view.ids(), ids);
});

test('font changes retain spoiler state, emoji identity and rendered math dimensions', () => {
  const view = fixture(), { page } = view;
  const bitmap = { name: 'ready-formula' };
  page.mathImages = new Map([['i|x^2', { pixelMap: bitmap, cssWidth: 31, cssHeight: 18 }]]);
  page.InlineTextBlock([text('秘密', { spoiler: true }), { type: 'image', text: '', src: emojiUrl },
    { type: 'math', text: 'x^2' }, { type: 'math', text: 'pending' }], 0, 'spoiler');
  view.one('Span', '▒▒').props.onClick();
  assert.equal(view.one('Span', '秘密').props.fontSize, 15);
  const ids = view.ids(), images = view.all('ImageSpan'), dimensions = images.map(node => [node.props.width, node.props.height]);
  page.readingBodyFontSize = 19;
  assert.equal(view.one('Span', '秘密').props.fontSize, 19);
  assert.equal(view.one('Span', 'pending').props.fontSize, 14);
  assert.deepEqual([...page.revealedSpoilers], ['spoiler']);
  assert.deepEqual(page.expandedDisclosures, ['already-open']);
  assert.deepEqual(page.expandedQuotes, ['quote']); assert.deepEqual(page.toggledCallouts, ['callout']);
  assert.deepEqual(view.ids(), ids);
  assert.deepEqual(view.all('ImageSpan'), images);
  assert.deepEqual(images.map(node => [node.props.width, node.props.height]), dimensions);
  assert.deepEqual(dimensions, [[18, 18], [31, 18]]);
  assert.equal(images[0].value, emojiPixels);
  images[0].props.onClick(); assert.deepEqual(view.events, [['open', emojiUrl]]);
  view.one('Span', '秘密').props.onClick();
  assert.equal(view.one('Span', '▒▒').props.fontSize, 19);
  assert.deepEqual([...page.revealedSpoilers], []);
});

for (const kind of ['Code', 'Table', 'Math']) test(`compiled ${kind} keeps horizontal scrolling without bars or boundary glow`, () => {
  const { page, all } = fixture();
  page.mathImages.set('d|x', { pixelMap: {}, cssWidth: 600, cssHeight: 50 });
  if (kind === 'Code') page.CodeBlock({ text: 'long'.repeat(80), language: 'example' }, 0);
  if (kind === 'Table') page.TableBlock({ tableRows: [{ cells: [{ inlines: [text('cell')] }] }] }, 0, 'table');
  if (kind === 'Math') page.MathBlock({ text: 'x' }, 0);
  const scroll = all('Scroll'); assert.equal(scroll.length, 1);
  assert.equal(scroll[0].props.scrollable, 'Horizontal');
  assert.equal(scroll[0].props.scrollBar, 'Off'); assert.equal(scroll[0].props.edgeEffect, 'None');
});
