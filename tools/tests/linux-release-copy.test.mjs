import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';

function renderDialog(name) {
  const settings = readEts('views/pages/SettingsPage');
  const source = settings.split(`struct ${name} {`)[1];
  const f = uiFixture({ TextAlign: { Center: 'center' } });
  f.run(settings.match(/^const OFFICIAL_SITE_URL:.*$/m)[0]);
  const Dialog = f.run(`class Dialog { ${lower(method(source, 'build'))} }; Dialog`);
  Object.assign(new Dialog(), { version: '' }).build();
  return f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]).join('\n');
}

test('About presents the Linux.DO-only nonofficial native client rather than a generic site client', () => {
  const text = renderDialog('AboutDialog');
  assert.match(text, /Linux\.DO.*非官方.*原生客户端/);
  assert.doesNotMatch(text, /支持基于 Discourse/);
  assert.match(text, /ArkDO/);
  assert.match(text, /https:\/\/arkdo\.app/);
});

test('Disclaimer names the actual community without claiming user-added sites or blanket content exemption', () => {
  const text = renderDialog('DisclaimerDialog');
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
  assert.equal(strings.find(item => item.name === 'EntryAbility_label').value, 'ArkDO');
});
