import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';

test('About has no feedback shortcut or orphaned divider, even with legacy capabilities', () => {
  const f = uiFixture({ AppConstants: { APP_NAME: '邻度' }, SiteCapabilities: { feedbackTopic: true } });
  const About = f.run(`class About { ${lower(method(readEts('views/pages/SettingsPage'), 'AboutGroup'))} }; About`);
  const rows = [];
  const page = Object.assign(new About(), {
    GroupLabel() {}, getVersionLabel: () => '1.0', appVersion: '1.0',
    SettingCell: (params, label) => rows.push(params.label ?? label),
    HairlineInset: () => rows.push('|')
  });
  page.AboutGroup();
  assert.ok(!rows.includes('反馈与建议'));
  assert.ok(rows.includes('免责声明'));
  assert.ok(rows.includes('版本信息') || rows.some(label => label.startsWith('关于 ')));
  assert.ok(rows.every((label, i) => (label === '|') === (i % 2 === 1)));
  assert.notEqual(rows.at(-1), '|');
});
