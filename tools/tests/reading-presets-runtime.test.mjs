import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, lower, method, readEts } from './helpers/arkui-vm.mjs';

function fixture(disk = new Map()) {
  const storage = new Map();
  let writes = 0;
  const f = uiFixture({
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) },
    preferences: { getPreferencesSync: () => ({
      getSync: (key, fallback) => disk.get(key) ?? fallback,
      putSync: (key, value) => disk.set(key, value), flush: () => writes++
    }) }, Log: { i() {} }
  });
  for (const [file, names] of [
    ['ReadingFontSizePrefs', ['ReadingFontSizePrefs', 'defaultReadingFontSizeStyle']],
    ['TopicListStylePrefs', ['TopicListStylePrefs', 'defaultTopicListStyle']]
  ]) {
    const source = readEts(`common/theme/${file}`).replace(/^import .*;$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => { ${source}; return {${names.join(',')}} })()`));
    f.context[file].load({});
  }
  return { ...f, storage, disk, writes: () => writes };
}

test('applying a preset writes once, survives restart, and leaves the other reading surface untouched', () => {
  const f = fixture();
  const { ReadingFontSizePrefs: body, TopicListStylePrefs: list } = f.context;
  const before = f.writes();
  const custom = { titleFontSize: 19, titleFontWeight: 500, lineHeightRatio: 1.5, rowPadding: 10, avatarSize: 44 };
  list.applyStyle({}, custom);
  assert.equal(f.writes(), before + 1);
  assert.equal(f.storage.get('readingBodyFontSize'), 15);
  body.applyStyle({}, { bodyFontSize: 18, lineHeightRatio: 1.7 });
  assert.equal(f.writes(), before + 2);
  const cold = fixture(f.disk);
  assert.deepEqual({ ...cold.context.TopicListStylePrefs.current() }, custom);
  assert.equal(cold.storage.get('readingBodyFontSize'), 18);
  assert.equal(cold.storage.get('readingLineHeightRatio'), 1.7);
  cold.context.ReadingFontSizePrefs.resetDefaults({});
  assert.equal(cold.storage.get('readingBodyFontSize'), 15);
  assert.equal(cold.storage.get('topicListTitleFontSize'), 19);
});

test('preset buttons show actual live settings, including custom values after manual tuning', () => {
  const f = fixture();
  f.load('common/theme/ReadingPresets');
  f.load('common/theme/Metrics');
  f.load('common/theme/ThemeAccent');
  const picker = readEts('views/components/ReadingPresetPicker');
  const view = f.run(`new class { ${lower(method(picker, 'build'))} }()`);
  const styles = f.run('READING_PRESETS');
  for (const [mode, index] of [['list', f.run('listPresetIndex')], ['body', f.run('bodyPresetIndex')]]) {
    for (const [i, style] of styles.entries()) assert.equal(index(style[mode]), i);
    const custom = { ...styles[0][mode], lineHeightRatio: 1.78 };
    assert.equal(index(custom), -1);
    let chosen;
    Object.assign(view, { accent: f.run('DEFAULT_ACCENT'), selectedIndex: -1, onPick: value => { chosen = value; } });
    f.nodes.length = 0;
    view.build();
    const controls = f.nodes.filter(n => n.name === 'Button');
    assert.deepEqual(controls.map(n => n.args[0]), ['紧凑', '默认', '舒展', '大字']);
    assert.ok(controls.every(n => !n.props.accessibilitySelected));
    controls.at(-1).props.onClick();
    assert.equal(chosen.label, '大字');
    assert.equal(index(chosen[mode]), styles.length - 1);
  }
});
