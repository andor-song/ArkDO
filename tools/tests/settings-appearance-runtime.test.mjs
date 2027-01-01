import test from 'node:test';
import assert from 'node:assert/strict';
import { uiFixture, lower, method, readEts } from './helpers/arkui-vm.mjs';

function theme(prefs = new Map()) {
  const storage = new Map(), modes = [];
  const host = { config: { colorMode: 1 }, getApplicationContext: () => ({ setColorMode: mode => modes.push(mode) }) };
  const f = uiFixture({
    AppStorage: { get: k => storage.get(k), setOrCreate: (k, v) => storage.set(k, v) },
    AppSettingsStore: { getString: (_, k) => prefs.get(k), putString: (_, k, v) => prefs.set(k, v) },
    ConfigurationConstant: { ColorMode: { COLOR_MODE_NOT_SET: -1, COLOR_MODE_DARK: 0, COLOR_MODE_LIGHT: 1 } },
    ImmersiveWindow: { applyBarContentColor() {} }
  });
  f.load('common/theme/ThemeAccent');
  f.load('common/theme/ThemeManager');
  const manager = f.run('ThemeManager');
  manager.init(host);
  return { ...f, manager, modes, host, storage, accent: () => storage.get('themeAccent') };
}

test('existing appearance survives upgrade, accent survives cold start and follows the effective mode', () => {
  const prefs = new Map([['themeMode', 'dark']]);
  const first = theme(prefs);
  assert.equal(first.accent().id, 'blue');
  assert.equal(first.storage.get('appIsDark'), true);
  first.manager.setAccent(first.host, 'violet');
  const cold = theme(prefs);
  assert.equal(cold.accent().id, 'violet');
  assert.equal(cold.accent().color, first.accent().color);
  cold.manager.setMode(cold.host, 'system');
  assert.notEqual(cold.accent().color, first.accent().color);
  cold.manager.applyConfiguration({ colorMode: 0 });
  assert.equal(cold.accent().color, first.accent().color);
  cold.manager.setMode(cold.host, 'light');
  cold.manager.applyConfiguration({ colorMode: 0 });
  assert.equal(cold.storage.get('appIsDark'), false);
  assert.deepEqual(cold.modes, [0, -1, 1]);
  prefs.set('themeAccentId', 'retired');
  prefs.set('themeMode', 'invalid');
  const reset = theme(prefs);
  assert.equal(reset.accent().id, 'blue');
  assert.equal(reset.storage.get('themeMode'), 'system');
});

function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(v => parseInt(v, 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)];
  return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
}

test('each theme keeps text on selection surfaces and white button labels readable in both modes', () => {
  const f = theme(), resolve = f.run('resolveAccent');
  const ids = f.run('ACCENT_OPTIONS.map(o => o.id)');
  assert.equal(new Set(ids).size, 6);
  for (const id of ids) for (const dark of [false, true]) {
    const a = resolve(id, dark);
    assert.ok(contrast(a.color, a.surface) >= 4.5, `${id} selection in dark=${dark}`);
    assert.ok(contrast('#FFFFFF', a.fill) >= 4.5, `${id} button in dark=${dark}`);
  }
});

test('settings renders real choices, capability gates, disabled controls and commits glass only at drag end', () => {
  const f = theme(), changes = [];
  const capabilities = { lotteryTopics: true };
  Object.assign(f.context, {
    Circle: f.component('Circle'), Toggle: f.component('Toggle'), Slider: f.component('Slider'), TextAlign: { End: 'end' },
    ToggleType: { Switch: 1 }, SliderStyle: { OutSet: 1 }, SliderChangeMode: { End: 2, Click: 3 },
    SiteCapabilities: capabilities, FAB_GLASS_RADIUS_MIN: 4, FAB_GLASS_RADIUS_MAX: 60,
    FabGlassPrefs: { setRadius: value => changes.push(value), flushRadius: () => changes.push('flush') }
  });
  f.load('common/theme/Metrics');
  f.load('common/constants/AppConstants');
  const source = readEts('views/pages/SettingsPage');
  const methods = ['SettingsContent', 'AppearanceCell', 'ModePreview', 'AboutGroup', 'SwitchRow', 'GroupLabel',
    'HairlineInset', 'SettingCell', 'ChevronIcon', 'hostContext', 'FabGlassRadiusRow', 'setFabGlassRadius'];
  const page = f.run(`new class Settings { ${methods.map(key => lower(method(source, key))).join('\n')} }()`);
  Object.assign(page, { sysBottomInset: 0, smartReachStatus: 'unsupported', getUIContext: () => ({ getHostContext: () => f.host }) });
  function render() {
    f.nodes.length = 0;
    page.themeMode = f.storage.get('themeMode');
    page.accent = f.accent();
    page.SettingsContent();
    return f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]);
  }
  const control = name => f.nodes.find(n => n.props.accessibilityText === name).props;
  const full = render();
  assert.ok(full.includes('关于邻度'));
  assert.ok(full.includes('抽奖帖提醒') && !full.includes('反馈与建议'));
  assert.ok(['版本信息', '免责声明', '开源许可'].every(label => full.includes(label)));
  assert.equal(control('智感握姿').enabled, false);
  control('智感握姿').onChange(true);
  assert.equal(f.nodes.some(n => n.name === 'Slider'), false);
  control('深色').onClick();
  control('竹青').onClick();
  page.fabGlassEnabled = true;
  capabilities.lotteryTopics = false;
  const limited = render();
  assert.ok(!limited.includes('抽奖帖提醒') && !limited.includes('反馈与建议'));
  assert.ok(control('深色').accessibilitySelected && control('竹青').accessibilitySelected);
  const drag = f.nodes.find(n => n.name === 'Slider').props.onChange;
  drag(32, 1); drag(35, 2);
  assert.deepEqual(changes, [32, 35, 'flush']);
  // Old saved navigation parameters must not hide the Linux.DO address,
  // privacy controls or notifications after upgrading from the reader UI.
  page.siteReader = true;
  const restored = render();
  assert.deepEqual(restored, limited);
  const address = control('论坛地址，linux.do');
  assert.equal(address.onClick, undefined);
  assert.ok(restored.includes('通知') && restored.includes('智感握姿') && restored.includes('悬浮按钮玻璃效果'));
});
