import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';

function renderDialog(name) {
  const settings = readEts('views/pages/SettingsPage');
  const source = settings.split(`struct ${name} {`)[1];
  const f = uiFixture({ TextAlign: { Center: 'center' } });
  f.context.Image = f.component('Image');
  f.load('common/constants/AppConstants');
  const Dialog = f.run(`class Dialog { ${lower(method(source, 'build'))} }; Dialog`);
  f.load('common/theme/ThemeAccent');
  Object.assign(new Dialog(), { version: '', accent: f.run('DEFAULT_ACCENT') }).build();
  return f.nodes;
}

function dialogText(name) {
  return renderDialog(name).filter(node => node.name === 'Text').map(node => node.args[0]).join('\n');
}

test('About presents the Linux.DO-only nonofficial native client rather than a generic site client', () => {
  const text = dialogText('AboutDialog');
  assert.match(text, /Linux\.DO.*非官方.*原生客户端/);
  assert.doesNotMatch(text, /支持基于 Discourse/);
  assert.match(text, /邻度/);
  assert.doesNotMatch(text, /官网|https?:\/\/|arkdo\.app/i);
  assert.match(text, /版本/);
});

function checkBrand(nodes) {
  const strings = JSON.parse(readFileSync(new URL('../../AppScope/resources/base/element/string.json', import.meta.url), 'utf8')).string;
  const name = strings.find(item => item.name === 'app_name').value;
  assert.ok(nodes.some(n => n.name === 'Text' && n.args[0] === name), 'display the installed app name');
  const logos = nodes.filter(n => n.name === 'Image' && n.args[0] === 'app.media.app_logo');
  assert.equal(logos.length, 1, 'show the complete in-app logo next to the name, not a launcher layer');
  const { width, height } = logos[0].props;
  assert.ok(width > 0 && width === height, 'keep the logo square');
}

test('version information pairs the app logo with the launcher name', () => {
  checkBrand(renderDialog('AboutDialog'));
});

test('empty split view pairs the logo with the launcher name and retains the reading hint', () => {
  const f = uiFixture();
  f.context.Image = f.component('Image');
  f.load('common/constants/AppConstants');
  f.load('navigation/AppRoutes');
  const Root = f.run(`class Root { ${lower(method(readEts('views/pages/RootTabPage'), 'NavDestinationBuilder'))} }; Root`);
  new Root().NavDestinationBuilder(f.run('AppRouteName.PLACEHOLDER'), undefined);
  checkBrand(f.nodes);
  assert.ok(f.nodes.some(n => n.name === 'Text' && /左侧.*选择.*帖子/.test(n.args[0])));
});

test('Disclaimer names the actual community without claiming user-added sites or blanket content exemption', () => {
  const text = dialogText('DisclaimerDialog');
  assert.match(text, /Linux\.DO.*非官方/);
  assert.match(text, /无隶属关系/);
  assert.match(text, /社区规则/);
  assert.match(text, /Credit.*Connect/);
  assert.doesNotMatch(text, /自行添加|选择访问哪些站点|不审核任何内容/);
});

test('public ability and module descriptions identify the nonofficial Linux.DO product', () => {
  const strings = JSON.parse(readFileSync(new URL('../../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8')).string;
  for (const name of ['module_desc', 'EntryAbility_desc']) {
    const value = strings.find(item => item.name === name)?.value;
    assert.equal(typeof value, 'string');
    assert.match(value, /Linux\.DO.*非官方/);
  }
  assert.equal(strings.find(item => item.name === 'EntryAbility_label').value, '邻度');
});
