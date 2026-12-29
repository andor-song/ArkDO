import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');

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
  throw Error('Unbalanced production builder');
}

// Execute the production ArkUI expressions and modifiers. Only the container
// syntax is lowered; the recorder substitutes for the unavailable ArkUI host.
function lower(source) {
  source = source.replace(/^\s*\/\/.*$/gm, '');
  const edits = [];
  for (const match of source.matchAll(/\b(?:Row|Stack|Column|Text|Button)\(/g)) {
    const open = match.index + match[0].length - 1;
    const end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`],
      [closing(source, block, '{', '}'), closing(source, block, '{', '}') + 1, '})']);
  }
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}

function fixture(overrides = {}) {
  const source = read('views/components/TopicDetailHeader.ets');
  const open = source.indexOf('{', source.indexOf('  build()'));
  const body = source.slice(open + 1, closing(source, open, '{', '}'));
  const nodes = [], stack = [], actions = [];
  const context = vm.createContext({
    $r: value => value, $rawfile: value => value, getFaIcon: value => value,
    FontWeight: { Bold: 'bold' }, Alignment: { Start: 'start' },
    HorizontalAlign: { Start: 'start' }, FlexAlign: { Start: 'start', Center: 'center' },
    TextOverflow: { Ellipsis: 'ellipsis' }, HitTestMode: { None: 'none', Default: 'default' },
    Curve: { EaseInOut: 'ease-in-out' }, ButtonType: { Normal: 'normal' },
    ImageSpanAlignment: { CENTER: 'center' }, Color: { Transparent: 'transparent' },
    NOTIFICATION_LEVEL_MUTED: 0
  });
  for (const type of ['Row', 'Stack', 'Column', 'Text', 'Span', 'ImageSpan', 'Blank',
    'Button', 'LoadingProgress', 'FaIconView', 'TopicMetadataBadges']) {
    context[type] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type, args, props: {}, children: [], parent: stack.at(-1) };
      node.parent?.children.push(node);
      nodes.push(node);
      if (children) { stack.push(node); children(); stack.pop(); }
      let modifiers;
      modifiers = new Proxy({}, { get: (_, name) => (...values) => {
        node.props[name] = values[0];
        return modifiers;
      } });
      return modifiers;
    };
  }
  const render = vm.runInContext(stripTypeScriptTypes(`(function() { ${lower(body)} })`,
    { mode: 'transform' }), context);
  const page = {
    accent: { color: '#1264C5' },
    summaryVisible: true, title: '《秘密花园园丁邀请函》', showBadges: true,
    category: { id: 1, name: '运营反馈' }, parentCategory: undefined, tags: [{ name: '公告' }],
    solved: false, bookmarked: false, bookmarkLoading: false,
    notificationLevelKnown: true, notificationLevel: 1, notificationLoading: false,
    onTitleClick: () => actions.push('first-post'), onNotificationTap: () => actions.push('notification'),
    onToggleBookmark: () => actions.push('bookmark'), onMoreTap: () => actions.push('more'), ...overrides
  };
  return {
    page, nodes, actions,
    render() { nodes.length = 0; render.call(page); },
    titleNodes() { return nodes.filter(node => node.type === 'Text'); },
    titles() { return this.titleNodes().map(node => node.args[0] ??
      node.children.filter(child => child.type === 'Span').map(child => child.args[0]).join('')); },
    clickTitle() {
      let node = this.titleNodes().find(title => {
        for (let current = title; current; current = current.parent) {
          if (current.props.opacity === 0 || current.props.hitTestBehavior === 'none') return false;
        }
        return true;
      });
      while (node && !node.props.onClick) node = node.parent;
      node?.props.onClick?.();
    }
  };
}

// The phone displayed both layers after a scroll. Keeping an inactive Text
// mounted permits stale compositing and duplicate accessibility candidates;
// a single active label must be emitted at every settled scroll state.
test('topic header exposes one title before, after and during repeated scroll reversals', () => {
  const view = fixture();
  for (const summaryVisible of [true, false, true, false]) {
    view.page.summaryVisible = summaryVisible;
    view.render();
    assert.deepEqual(view.titles(), [summaryVisible ? '帖子详情' : '《秘密花园园丁邀请函》']);
    assert.equal(view.nodes.filter(node => node.type === 'TopicMetadataBadges').length,
      summaryVisible ? 0 : 1);
  }
});

test('only the scrolled topic title returns to the first post', () => {
  const view = fixture();
  view.render(); view.clickTitle();
  assert.deepEqual(view.actions, []);
  view.page.summaryVisible = false;
  view.render(); view.clickTitle();
  assert.deepEqual(view.actions, ['first-post']);
});

test('long scrolled titles remain one line with badges and inline status icons', () => {
  const view = fixture({ summaryVisible: false, title: '很长的主题标题'.repeat(20), solved: true, bookmarked: true });
  view.render();
  assert.deepEqual(view.titles(), ['很长的主题标题'.repeat(20)]);
  const title = view.titleNodes()[0];
  assert.equal(title.props.maxLines, 1);
  assert.equal(title.props.textOverflow.overflow, 'ellipsis');
  assert.equal(title.children.filter(node => node.type === 'ImageSpan').length, 2);
  const titleRegion = view.nodes.find(node => node.props.layoutWeight === 1);
  assert.ok(titleRegion, 'title yields space to fixed back and action controls');
  assert.equal(view.nodes.find(node => node.type === 'Blank').props.width, 40);
});

for (const summaryVisible of [true, false]) {
  test(`header action callbacks survive summaryVisible=${summaryVisible}`, () => {
    const view = fixture({ summaryVisible }); view.render();
    const buttons = view.nodes.filter(node => node.type === 'Button');
    assert.equal(buttons.length, 3);
    for (const button of buttons) button.props.onClick();
    assert.deepEqual(view.actions, ['notification', 'bookmark', 'more']);
  });
}

test('unknown notification level leaves bookmark and more actions available', () => {
  const view = fixture({ summaryVisible: false, notificationLevelKnown: false }); view.render();
  const buttons = view.nodes.filter(node => node.type === 'Button');
  assert.equal(buttons.length, 2);
  for (const button of buttons) button.props.onClick();
  assert.deepEqual(view.actions, ['bookmark', 'more']);
});

test('busy bookmark and notification buttons cannot issue a second action and more stays usable', () => {
  const view = fixture({ notificationLoading: true, bookmarkLoading: true });
  view.render();
  const buttons = view.nodes.filter(node => node.type === 'Button');
  for (const button of buttons) if (button.props.enabled !== false) button.props.onClick();
  assert.deepEqual(view.actions, ['more']);
  assert.ok(buttons.every(b => b.props.accessibilityText && b.props.width >= 40 && b.props.height >= 40));
});
