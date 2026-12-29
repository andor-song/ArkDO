import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uiFixture, readEts, method } from './helpers/arkui-vm.mjs';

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
  const f = uiFixture({ CurrentSite: init(), ThemeManager: init(), ReadingFontSizePrefs: { load: () => calls.push('font') },
    APP_IS_DARK_STORAGE_KEY: 'appIsDark', AppStorage: { get: () => true }, hilog: { warn() {} } });
  const src = readEts('entryability/PublicReaderAbility');
  const Ability = f.run(`class Ability { ${method(src, 'onCreate')} ${method(src, 'onWindowStageCreate')} ${method(src, 'updateBars')} }; Ability`);
  const ability = new Ability();
  ability.onCreate();
  const win = {
    async setWindowLayoutFullScreen(value) { calls.push(`full:${value}`); },
    async setWindowSystemBarProperties(props) { calls.push(`bar:${props.statusBarContentColor}`); }
  };
  ability.onWindowStageCreate({ getMainWindowSync: () => win, loadContent: name => calls.push(name) });
  assert.deepEqual(calls.slice(-3), ['full:true', 'bar:#FFFFFF', 'pages/PublicReader']);
  assert.ok(calls.includes('font'));
  assert.deepEqual(calls.filter(call => call.startsWith('pages/')), ['pages/PublicReader']);
  ability.onWindowStageCreate({ getMainWindowSync() { throw new Error(); }, loadContent: name => calls.push(name) });
  assert.equal(calls.filter(call => call === 'pages/PublicReader').length, 2);
});
