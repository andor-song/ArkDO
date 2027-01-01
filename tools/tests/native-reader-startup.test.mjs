import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uiFixture, readEts, method, lower } from './helpers/arkui-vm.mjs';

const root = new URL('../../entry/src/main/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');

test('launcher targets a dedicated guest ability, without replacing any installed shortcuts', () => {
  const { shortcuts } = JSON.parse(read('resources/base/profile/shortcuts_config.json'));
  assert.deepEqual(shortcuts.map(s => s.shortcutId), ['compose', 'search', 'notifications', 'public_reader']);
  const [want] = shortcuts.at(-1).wants;
  assert.equal(want.bundleName, 'com.kavin.linux.do');
  assert.equal(want.abilityName, 'PublicReaderAbility');
  assert.match(read('module.json5'), /"srcEntry": "\.\/ets\/entryability\/PublicReaderAbility.ets"/);
  assert.ok(JSON.parse(read('resources/base/profile/main_pages.json')).src.includes('pages/PublicReader'));
});

test('cold guest startup and its full local import graph exclude ArkWeb, cookies and the login bridge', () => {
  const seen = new Set();
  function visit(url) {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    const code = readFileSync(url, 'utf8');
    assert.doesNotMatch(code, /@kit\.ArkWeb|@ohos\.web|\bWeb\(|WebSessionManager|ArkWebNetworkBridge|AuthTokenStore|LoginGate/, url.pathname);
    for (const [, path] of code.matchAll(/(?:from\s+|^import\s*)['"](\.[^'"]+)['"]/gm)) {
      visit(new URL(`${path}.ets`, url));
    }
  }
  for (const path of ['views/pages/PublicReaderPage', 'entryability/PublicReaderAbility', 'pages/PublicReader']) {
    visit(new URL(`ets/${path}.ets`, root));
  }
  assert.ok([...seen].some(path => path.endsWith('/PublicTopicReader.ets')));
});

test('guest launch restores native reading preferences and opens only the guest root', () => {
  const calls = [], init = () => ({ init: () => calls.push('init') });
  const f = uiFixture({ CurrentSite: init(), NativeNetworkLifecycle: { acquire() { calls.push('watch'); return () => calls.push('unwatch'); } }, ThemeManager: init(), TopicListStylePrefs: { load: () => calls.push('list') },
    ReadingFontSizePrefs: { load: () => calls.push('font') },
    APP_IS_DARK_STORAGE_KEY: 'appIsDark', AppStorage: { get: () => true }, hilog: { warn() {} } });
  const src = readEts('entryability/PublicReaderAbility');
  const Ability = f.run(`class Ability { ${method(src, 'onCreate')} ${method(src, 'onDestroy')} ${method(src, 'onWindowStageCreate')} ${method(src, 'updateBars')} }; Ability`);
  const ability = new Ability();
  ability.onCreate();
  const win = {
    async setWindowLayoutFullScreen(value) { calls.push(`full:${value}`); },
    async setWindowSystemBarProperties(props) { calls.push(`bar:${props.statusBarContentColor}`); }
  };
  ability.onWindowStageCreate({ getMainWindowSync: () => win, loadContent: name => calls.push(name) });
  assert.deepEqual(calls.slice(-3), ['full:true', 'bar:#FFFFFF', 'pages/PublicReader']);
  assert.ok(calls.includes('font')); assert.ok(calls.includes('list'));
  assert.deepEqual(calls.filter(call => call.startsWith('pages/')), ['pages/PublicReader']);
  ability.onWindowStageCreate({ getMainWindowSync() { throw new Error(); }, loadContent: name => calls.push(name) });
  assert.equal(calls.filter(call => call === 'pages/PublicReader').length, 2);
  ability.onDestroy(); ability.onDestroy();
  assert.deepEqual(calls.filter(call => call.endsWith('watch')), ['watch', 'unwatch']);
});

test('guest feed and search share the list preferences, independent of post font size', () => {
  const f = uiFixture({ CARD_PADDING: 16 });
  f.load('common/theme/TopicListStylePrefs');
  const src = readEts('views/pages/PublicReaderPage');
  const RowView = f.run(`class RowView { ${lower(method(src, 'TopicRow'))} }; RowView`);
  const view = new RowView(), settings = new Map(), opened = [];
  view.onTopic = id => opened.push(id);
  for (const [, key, field, fallback] of src.matchAll(/@StorageProp\((TOPIC_LIST_\w+_KEY)\) private (\w+): number = ([^;]+);/g)) {
    Object.defineProperty(view, field, { get: () => settings.get(f.run(key)) ?? f.run(fallback) });
  }
  function render() {
    f.nodes.length = 0; view.TopicRow({ id: 42, title: '话题', count: 3, blurb: '摘要' });
    const byText = text => f.nodes.find(n => n.args[0] === text).props;
    const row = f.nodes.find(n => n.name === 'Row');
    row.props.onClick();
    const title = byText('话题');
    return [title.fontSize, title.fontWeight, title.lineHeight, byText('摘要').fontSize, row.props.padding.top];
  }
  assert.deepEqual(render(), [17, 400, 23, 13, 12]);
  settings.set('topicListTitleFontSize', 21); settings.set('topicListTitleFontWeight', 600);
  settings.set('topicListLineHeightRatio', 1.9); settings.set('topicListRowPadding', 20);
  assert.deepEqual(render(), [21, 600, 40, 17, 27]);
  assert.deepEqual(opened, [42, 42]);
});

test('guest text runs expose a native topic action only on a mapped link', () => {
  const f = uiFixture({ FontStyle: { Normal: 'normal', Italic: 'italic' }, TextDecorationType: { Underline: 'underline' } });
  f.context.Span = f.component('Span');
  f.load('common/theme/ReadingFontSizePrefs');
  const View = f.run(`class View { ${method(readEts('views/pages/PublicReaderPage'), 'InlineRun')} }; View`);
  const opened = [], view = Object.assign(new View(), { fontSize: 17, accent: { color: 'brand' }, onTopic: id => opened.push(id) });
  view.InlineRun({ text: '相关话题', topicId: 73 }); view.InlineRun({ text: 'x', code: true });
  view.InlineRun({ text: '文字', bold: true, italic: true });
  const [link, code, text] = f.nodes.map(n => n.props);
  link.onClick(); assert.deepEqual(opened, [73]); assert.equal(link.decoration.type, 'underline');
  assert.equal(code.fontFamily, 'monospace'); assert.equal(code.fontSize, 16); assert.equal(code.onClick, undefined);
  assert.equal(text.fontWeight, 'Bold'); assert.equal(text.fontStyle, 'italic'); assert.equal(text.onClick, undefined);
});
