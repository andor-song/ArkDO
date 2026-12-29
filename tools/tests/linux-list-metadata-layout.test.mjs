import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

function closing(source, start, open = '{', close = '}') {
  let depth = 0, quote = '', comment = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i], next = source[i + 1];
    if (comment === '//') { if (char === '\n') comment = ''; continue; }
    if (comment === '/*') { if (char === '*' && next === '/') { comment = ''; i++; } continue; }
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; continue; }
    if (char === '/' && (next === '/' || next === '*')) { comment = char + next; i++; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced builder at ${start}`);
}

function method(source, name) {
  const match = new RegExp(`^  (?:private )?${name}\\(`, 'm').exec(source);
  assert.ok(match, `production method ${name} exists`);
  const brace = source.indexOf('{', match.index);
  return source.slice(match.index, closing(source, brace) + 1);
}

// Lower only ArkUI's container syntax. Conditions, expressions, callbacks and
// modifiers all execute from the current production source, never a saved build.
function lower(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:ListItem|Column|Row|Flex|Text|Menu)\(/g)) {
    const open = match.index + match[0].length - 1;
    const end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const last = closing(source, block);
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [last, last + 1, '})']);
  }
  for (const [a, b, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, a) + value + source.slice(b);
  return source;
}

function fixture(overrides = {}) {
  const nodes = [], stack = [];
  const context = vm.createContext({
    $r: value => value, $rawfile: value => value,
    Date: class extends Date { static now() { return Date.parse('2026-11-26T00:00:00Z'); } },
    ForEach: (items, render) => items.forEach(render),
    incomingTopicHighlightBackground: () => 'transparent', incomingInsertTranslateY: () => 0,
    incomingInsertOpacity: () => 1, CARD_RADIUS_COMPACT: 12, INCOMING_HIGHLIGHT_FADE_MS: 600,
    ROW_MENU_CLICK_GUARD_MS: 600
  });
  for (const name of ['FontWeight', 'Color', 'TextOverflow', 'TextVerticalAlign', 'ImageSpanAlignment',
    'HorizontalAlign', 'VerticalAlign', 'Curve', 'TouchType', 'ResponseType', 'FlexWrap', 'FlexAlign', 'ItemAlign']) {
    context[name] = new Proxy({}, { get: (_, key) => key });
  }
  for (const type of ['ListItem', 'Column', 'Row', 'Flex', 'Text', 'Span', 'ImageSpan', 'Blank',
    'Divider', 'Menu', 'MenuItem', 'UserAvatar', 'TopicMetadataBadges']) {
    context[type] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type, args, props: {}, children: [], parent: stack.at(-1) };
      node.parent?.children.push(node); nodes.push(node);
      if (children) { stack.push(node); children(); stack.pop(); }
      const modifiers = new Proxy({}, { get: (_, name) => (...values) => { node.props[name] = values[0]; return modifiers; } });
      return modifiers;
    };
  }
  const evaluate = source => vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  for (const path of ['common/theme/TopicListStylePrefs.ets', 'common/utils/RelativeTime.ets', 'services/topic/TopicMetadata.ets']) {
    evaluate(read(path).replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''));
  }
  const source = read('views/components/TopicListItem.ets');
  const names = ['build', 'unreadBadgeFontSizeValue', 'inlineIconSizeValue', 'hasUnreadBadge', 'hasRowMenu',
    'canMarkRead', 'RowMenu', 'replyCountText', 'getRelativeTime', 'hasBadges', 'getTags'];
  const Page = evaluate(`class Page { ${lower(names.map(name => method(source, name)).join('\n'))} }; Page`);
  const page = Object.assign(new Page(), {
    accent: { color: '#1264C5', surface: '#E8F1FE' },
    topic: { id: 1, title: '保留用户选择的大号标题', author: {}, tags: [{ name: '公告' }], pinned: true,
      postsCount: 5928, lastPostedAt: '2026-11-25T23:37:00Z' },
    category: { id: 2, name: '运营反馈' }, parentCategory: { id: 1, name: '社区' },
    searchHighlights: [], titleFontSize: 21, titleFontWeight: 400, lineHeightRatio: 1.35,
    rowPadding: 5, avatarSize: 40, contentHorizontalPadding: 12,
    badgesTappable: true, onTagClick() {}, onCategoryClick() {},
    incomingHighlightActive: false, incomingInsertProgress: 1, incomingInsertDistance: 0,
    incomingInsertFadeIn: false, cardMode: true, pressed: false,
    ...overrides
  });
  page.build();
  const title = nodes.find(node => node.type === 'Text' && node.children.some(child => child.type === 'Span' && child.args[0] === page.topic.title));
  const badges = nodes.find(node => node.type === 'TopicMetadataBadges');
  return { page, nodes, title, badges, evaluate };
}

// Conservative text advances are only used to exercise the width budget; this
// is not a font rasterizer. The invariant is independent of exact glyph widths:
// a badge viewport must receive the full title width, regardless of footer text.
function intrinsicWidth(node, fontScale = 1) {
  const margin = node.props.margin ?? {}, padding = node.props.padding ?? {};
  if (node.type === 'UserAvatar') return node.args[0].avatarSize + (margin.right ?? 0);
  if (node.type === 'Text') {
    return [...String(node.args[0] ?? '')].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 1 : 0.6), 0) *
      (node.props.fontSize ?? 14) * fontScale + (margin.left ?? 0) + (margin.right ?? 0) +
      (padding.left ?? 0) + (padding.right ?? 0);
  }
  return 0;
}

function availableWidth(node, title, width, fontScale) {
  if (node === title.parent) return width;
  const parentWidth = availableWidth(node.parent, title, width, fontScale);
  if (node.parent.type === 'Row' && node.props.layoutWeight) {
    return Math.max(0, parentWidth - node.parent.children.filter(other => other !== node)
      .reduce((sum, other) => sum + intrinsicWidth(other, fontScale), 0));
  }
  return parentWidth;
}

// Regression: sharing the badge viewport with stats silently chops the 公告 tag.
for (const viewport of [320, 360]) for (const fontScale of [1, 1.3]) {
  test(`category/tag viewport retains title width at ${viewport}vp and font scale ${fontScale}`, () => {
    const f = fixture({ avatarSize: 56 });
    const avatar = f.nodes.find(node => node.type === 'UserAvatar');
    const textWidth = viewport - 2 * f.page.contentHorizontalPadding - intrinsicWidth(avatar);
    assert.equal(availableWidth(f.badges, f.title, textWidth, fontScale), textWidth,
      'category/tags must not surrender their viewport to pin, count or time');
    assert.equal(f.title.props.fontSize, 21, 'layout must retain the selected title size');
  });
}

// Regression: a long date/reply count is clipped, or a new footer drops a value.
test('long count and absolute date can wrap as complete trailing items', () => {
  const f = fixture({ topic: { id: 1, title: '长日期', tags: [{ name: '公告' }], pinned: true,
    postsCount: 123456, lastPostedAt: '2023-11-26T00:00:00Z' } });
  const count = f.nodes.find(node => node.type === 'Text' && node.args[0] === '123455 回复');
  const date = f.nodes.find(node => node.type === 'Text' && node.args[0] === '2023年11月26日');
  assert.ok(count && date, 'all trailing metadata remains visible');
  assert.equal(count.parent, date.parent);
  assert.equal(count.parent.type, 'Flex');
  assert.equal(count.parent.args[0].wrap, 'Wrap', 'whole stats may move to another line');
  assert.equal(count.parent.args[0].justifyContent, 'End');
  for (const node of [count, date]) assert.equal(node.props.flexShrink, 0, 'stats retain their intrinsic text width');
});

test('badge callbacks, category hierarchy and tag list are passed through unchanged', () => {
  const f = fixture();
  const props = f.badges.args[0];
  for (const key of ['category', 'parentCategory', 'badgesTappable', 'onCategoryClick', 'onTagClick']) {
    assert.equal(props[key], f.page[key]);
  }
  assert.equal(props.tags, f.page.topic.tags);
});

test('reply-only metadata survives when the timestamp and badges are absent', () => {
  const f = fixture({ category: undefined, topic: { id: 1, title: '只有回复', replyCount: 3 } });
  assert.ok(f.nodes.some(node => node.type === 'Text' && node.args[0] === '3 回复'));
});

test('list and detail count all responses, not just explicit replies or the opening post', () => {
  for (const [postsCount, replyCount, expected] of [[268, 22, 267], [2, 0, 1], [1, undefined, 0], [9, undefined, 8], [undefined, 7, 7]]) {
    const f = fixture({ topic: { id: 1, title: '回复统计', postsCount, replyCount } });
    const text = f.nodes.find(n => n.type === 'Text' && / 回复$/.test(n.args[0]));
    assert.equal(text?.args[0] ?? '', expected ? `${expected} 回复` : '');
    const detail = f.evaluate(`new class { ${method(read('views/pages/TopicDetailPage.ets'), 'getTopicMetaText')} }()`);
    Object.assign(detail, { detail: { postsCount, replyCount, highestPostNumber: 271 }, postCount: 3 });
    assert.equal(detail.getTopicMetaText(), `${expected} 回复 · 0 赞 · 0 浏览`);
  }
});

test('badge-only and empty topics avoid an empty metadata footer', () => {
  for (const category of [undefined, { id: 2, name: '运营反馈' }]) {
    const f = fixture({ category, topic: { id: 1, title: '无尾部数据' } });
    const metadata = f.title.parent.children.filter(node => node !== f.title);
    assert.equal(metadata.length, category ? 1 : 0);
    if (category) {
      const containsBadge = node => node.type === 'TopicMetadataBadges' || node.children.some(containsBadge);
      assert.ok(containsBadge(metadata[0]), 'the only metadata group contains visible badges');
    }
  }
});

test('pin-only topics keep a visible pinned marker', () => {
  const f = fixture({ category: undefined, topic: { id: 1, title: '只有置顶', pinned: true } });
  assert.ok(f.nodes.some(node => node.type === 'Text' && node.args[0] === '置顶'));
});
