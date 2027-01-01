import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const source = readEts('views/components/MarkdownToolbar')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '')
  .replace('@Component\nstruct', 'class').replace(/@Prop /g, '');

function fixture() {
  const keys = [], events = [];
  const f = uiFixture({
    ScrollDirection: { Horizontal: 'Horizontal' }, getFaIcon: () => undefined,
    ForEach(items, render, key) {
      for (const item of items) { keys.push(key(item)); render(item); }
    }
  });
  f.context.FaIconView = f.component('FaIconView');
  f.load('utils/markdownInsert');
  const toolbar = f.run(`${lower(source)}\nnew MarkdownToolbar()`);
  toolbar.onUpload = kind => events.push(['upload', kind]);
  toolbar.onAction = action => events.push(['action', structuredClone(action)]);
  function render(props) {
    f.nodes.length = keys.length = 0;
    Object.assign(toolbar, props).build();
    const buttons = f.nodes.filter(n => n.name === 'Button');
    const icons = f.nodes.filter(n => n.name === 'FaIconView');
    assert.equal(icons.length, buttons.length);
    assert.equal(f.nodes.some(n => n.name === 'Text'), false);
    return buttons.map((button, i) => {
      assert.equal(icons[i].parent, button);
      const { icon, iconSize } = icons[i].args[0];
      const { width, height } = button.props;
      assert.deepEqual([keys[i], width, height, iconSize], [icon.id, 40, 40, 18]);
      return { id: icon.id, ...button.props };
    });
  }
  return { render, events };
}

const image = ['image', '上传图片', 'image'];
const video = ['video', '上传视频', 'media'];
const file = ['file-arrow-up', '上传文件', 'attachment'];
const formats = [
  ['bold', '粗体', { kind: 'wrap', before: '**', after: '**', placeholder: '粗体' }],
  ['italic', '斜体', { kind: 'wrap', before: '_', after: '_', placeholder: '斜体' }],
  ['quote-left', '引用', { kind: 'linePrefix', prefix: '> ' }],
  ['code', '行内代码', { kind: 'wrap', before: '`', after: '`', placeholder: '代码' }],
  ['file-code', '代码块', { kind: 'insertCursor', snippet: '```\n\n```', cursorOffset: 4, selectLength: 0 }],
  ['list-ul', '无序列表', { kind: 'linePrefix', prefix: '- ' }],
  ['list-ol', '有序列表', { kind: 'linePrefix', ordered: true }],
  ['hashtag', '一级标题', { kind: 'linePrefix', prefix: '# ' }],
  ['link', '插入链接', { kind: 'wrap', before: '[', after: '](url)', placeholder: '链接文字' }],
  ['check-to-slot', '插入投票', { kind: 'insertCursor', snippet: '[poll]\n* 选项文字\n* 选项文字\n[/poll]',
    cursorOffset: 8, selectLength: 4 }]
];

const variants = [
  [false, false, [image]], [true, false, [image, video]],
  [false, true, [image, file]], [true, true, [image, video, file]]
];

test('accessible names follow the visible icons as picker capabilities change', () => {
  const { render } = fixture();
  for (const [showMedia, showAttachment, uploads] of variants) {
    for (const disabled of [false, true, false]) {
      const buttons = render({ showMedia, showAttachment, disabled });
      assert.deepEqual(buttons.map(b => [b.id, b.accessibilityText]),
        [...uploads, ...formats].map(([id, label]) => [id, label]));
    }
  }
});

for (const [showMedia, showAttachment, uploads] of variants) {
  const description = `media=${showMedia}, attachment=${showAttachment}`;
  test(`only visible pickers disable and dim during upload, then recover: ${description}`, () => {
    const { render } = fixture();
    for (const disabled of [false, true, false]) {
      const buttons = render({ showMedia, showAttachment, disabled });
      assert.deepEqual(buttons.map(b => [b.id, b.enabled ?? true, b.opacity]), [
        ...uploads.map(([id]) => [id, !disabled, disabled ? 0.4 : 1]),
        ...formats.map(([id]) => [id, true, 1])
      ]);
    }
  });

  test(`retained and current clicks respect the upload guard without changing actions: ${description}`, () => {
    const { render, events } = fixture();
    const actions = formats.map(([, , action]) => ['action', action]);
    const all = [...uploads.map(([, , kind]) => ['upload', kind]), ...actions];
    function clickAll(buttons, expected) {
      for (const button of buttons) button.onClick();
      assert.deepEqual(events.splice(0), expected);
    }
    const initial = render({ showMedia, showAttachment, disabled: false });
    clickAll(initial, all);
    const pending = render({ disabled: true });
    // Deliberately bypass native event suppression, including for pre-upload closures.
    clickAll(initial, actions);
    clickAll(pending, actions);
    const restored = render({ disabled: false });
    clickAll(restored, all);
    clickAll(initial, all);
  });
}
