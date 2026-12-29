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
  for (const name of ['SettingsPage', 'RootTabPage', 'CurrentSite', 'ArkWebHost', 'SystemLink'])
    assert.ok([...modules.keys()].some(file => file.endsWith(`/${name}.ets`)), name);
  for (const file of modules.keys()) assert.doesNotMatch(file,
    /\/(WebViewPage|ForumProvider|PublicSiteImageCache|SiteForumRoot|ForumOnboardingPage|SitesPage|ForumsPage|SitePrefs|SiteIconStore)\.ets$/);
});
test('no alternate forum recommendations, management callbacks or switch prompts in the release', () => {
  for (const [file, code] of modules) {
    const match = /tangpt|52pojie|meta\.discourse\.org|discuss\.python\.org|community\.home-assistant\.io|forum\.obsidian\.md|不可躺|吾爱破解|onOpenForums|onOpenSites|切回 Linux|添加论坛|选择论坛/i.exec(code.replace(/^\s*(?:\/\/|\*).*$/gm, ''));
    assert.equal(match?.[0], undefined, `${file}: ${match?.[0]}`);
  }
});
