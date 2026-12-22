import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const other = { id: 'other', name: '旧论坛', baseUrl: 'https://meta.discourse.org' };
const linux = { id: 'linux', name: 'Linux.DO', baseUrl: 'https://linux.do' };
function fixture(forums = [], active = '', persisted) {
  persisted ??= new Map([['native_forums', JSON.stringify(forums)], ['active_forum_id', active],
    ['user_sites', '["preserved"]'], ['identity_snapshot_meta.discourse.org', 'old-account']]);
  const storage = new Map();
  const ctx = vm.createContext({ Log: { i(){}, e(){} }, LINUX_DO_HOST: 'linux.do',
    ACTIVE_FORUM_URL_KEY: 'url', ACTIVE_FORUM_NAME_KEY: 'name', ACTIVE_FORUM_TICK: 'tick', bumpTick(){},
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) },
    AppConstants: { APP_NAME: 'ArkDO', setActiveSite(url, host){ this.BASE_URL = url; this.HOST = host; } },
    preferences: { getPreferencesSync: () => ({ getSync: (key, fallback) => persisted.get(key) ?? fallback,
      putSync: (key, value) => persisted.set(key, value), flush(){} }) }
  });
  for (const [file, names] of [ ['services/site/SiteUrl.ets', 'SiteUrl'],
    ['services/site/ForumProvider.ets', 'ForumProvider'], ['services/site/ForumPrefs.ets', 'ForumPrefs'],
    ['services/site/CurrentSite.ets', 'CurrentSite'] ]) {
    const code = read(file).replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(ctx, vm.runInContext(stripTypeScriptTypes(`(() => {${code}\nreturn {${names}}})()`, { mode: 'transform' }), ctx));
  }
  return { ...ctx, ctx, persisted, storage, device: {} };
}
for (const [label, forums, active] of [ ['new installation', [], ''], ['only old forums', [other], other.id],
  ['old active forum', [other, linux], other.id], ['invalid active id', [other, linux], 'missing'] ]) {
  test(`${label} starts the Linux.DO root without deleting old local data`, () => {
    const f = fixture(forums, active); f.CurrentSite.init(f.device);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
    assert.equal(f.storage.get('url'), 'https://linux.do');
    assert.equal(f.AppConstants.BASE_URL, 'https://linux.do');
    assert.equal(f.CurrentSite.displayName, 'Linux.DO');
    for (const entry of forums.filter(x => x.id !== 'linux'))
      assert.deepEqual(plain(f.ForumPrefs.getForums(f.device)).find(x => x.id === entry.id), entry);
    assert.equal(f.persisted.get('user_sites'), '["preserved"]');
    assert.equal(f.persisted.get('identity_snapshot_meta.discourse.org'), 'old-account');
    const snapshot = Array.from(f.persisted);
    const restarted = fixture([], '', f.persisted); restarted.CurrentSite.init(restarted.device);
    assert.deepEqual(Array.from(f.persisted), snapshot, 'migration is idempotent');
  });
}
test('migration repairs a legacy Linux URL in place and retains its ID', () => {
  const f = fixture([other, { ...linux, id: 'old-linux', name: '旧名称', baseUrl: 'http://linux.do/community' }], other.id);
  f.CurrentSite.init(f.device);
  assert.equal(f.CurrentSite.forum.id, 'old-linux');
  assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
  assert.equal(f.ForumPrefs.getActiveId(f.device), 'old-linux');
});
test('all runtime switch attempts to noncanonical origins are refused without mutating active state', () => {
  const f = fixture([linux, other], linux.id); f.CurrentSite.init(f.device);
  const epoch = f.CurrentSite.epoch;
  for (const baseUrl of ['https://meta.discourse.org', 'https://linux.do.evil.test', 'https://evil@linux.do',
    'http://linux.do', 'https://linux.do/community', 'https://linux.do:444', 'https://Linux.Do']) {
    assert.equal(f.CurrentSite.switchTo(f.device, { id: 'attack', name: 'other', baseUrl }), false, baseUrl);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
    assert.equal(f.ForumPrefs.getActiveId(f.device), linux.id);
    assert.equal(f.CurrentSite.epoch, epoch);
  }
});
for (const method of ['reconcile', 'refreshActive']) {
  test(`${method} repairs a deleted or edited active entry without enabling a saved foreign site`, () => {
    const f = fixture([linux, other], linux.id); f.CurrentSite.init(f.device);
    f.ForumPrefs.updateForum(f.device, linux.id, 'changed', 'https://other.example');
    f.CurrentSite[method](f.device);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
    assert.equal(f.CurrentSite.displayName, 'Linux.DO');
    assert.ok(f.ForumPrefs.getForums(f.device).some(x => x.baseUrl === 'https://other.example'), 'edited old data retained');
    f.ForumPrefs.removeForum(f.device, f.CurrentSite.forum.id);
    f.CurrentSite[method](f.device);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
  });
}
