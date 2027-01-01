import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
function releaseModules() {
  const modules = new Map();
  function visit(url) {
    if (modules.has(url.href)) return;
    const code = readFileSync(url, 'utf8');
    modules.set(url.href, code);
    for (const [, path] of code.matchAll(/(?:from\s+|^import\s*)['"](\.[^'"]+)['"]/gm)) {
      const dependency = new URL(`${path}.ets`, url);
      if (existsSync(dependency)) visit(dependency);
    }
  }
  for (const path of ['entryability/EntryAbility.ets', 'pages/Index.ets']) visit(new URL(path, root));
  return modules;
}
const modules = releaseModules();
test('release starts directly in Linux.DO without a site picker or another reader', () => {
  for (const name of ['SettingsPage', 'RootTabPage', 'CurrentSite', 'NativeForumSession', 'NativeRcpClient',
    'NativeAccountContext', 'NativeMessageBus', 'NativeCreditAccess', 'WebAddress', 'WebViewPage'])
    assert.ok([...modules.keys()].some(file => file.endsWith(`/${name}.ets`)), name);
  for (const file of modules.keys()) assert.doesNotMatch(file,
    /\/(NexusSitePage|ForumProvider|PublicSiteImageCache|SiteForumRoot|ForumOnboardingPage|SitesPage|ForumsPage|SitePrefs|SiteIconStore|ArkWebHost|LdcCreditWebHost|ArkWebFetchScriptFactory|CsrfScriptTemplate|MessageBusScriptTemplate)\.ets$/);
});
test('no alternate forum recommendations, management callbacks or switch prompts in the release', () => {
  for (const [file, code] of modules) {
    const match = /tangpt|52pojie|meta\.discourse\.org|discuss\.python\.org|community\.home-assistant\.io|forum\.obsidian\.md|不可躺|吾爱破解|onOpenForums|onOpenSites|切回 Linux|添加论坛|选择论坛/i.exec(code.replace(/^\s*(?:\/\/|\*).*$/gm, ''));
    assert.equal(match?.[0], undefined, `${file}: ${match?.[0]}`);
  }
});

test('system openLink is confined to the explicit web menu fallback', () => {
  for (const [file, source] of modules) {
    if (file.endsWith('/WebViewPage.ets')) {
      assert.equal(source.match(/\.openLink\(/g)?.length, 1);
      assert.equal(source.match(/this\.openInBrowser\(/g)?.length, 1);
      assert.match(source, /value: '用系统浏览器打开', action: this\.pageAction\(\(\) => \{ this.openInBrowser\(\); \}\)/);
    } else {
      // PostRichContent.openLink is an internal dispatcher. Check platform calls.
      const externalCalls = file.endsWith('/PostRichContent.ets') ? source.replace(/\bthis\.openLink\(/g, '') : source;
      assert.doesNotMatch(externalCalls, /\.openLink\(/, file);
    }
  }
});
