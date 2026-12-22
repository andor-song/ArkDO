import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/services/site/', import.meta.url);
const tang = 'https://www.tangpt.top';
const discuz = 'https://www.52pojie.cn';
function fixture(persisted = new Map()) {
  let now = 1000;
  const caches = new Map();
  const io = { paused: false, failNext: false, pending: [] };
  const context = vm.createContext({
    Date: { now: () => ++now },
    preferences: { getPreferencesSync(_context, options) {
      if (!caches.has(options.name)) caches.set(options.name, new Map(persisted.get(options.name) ?? []));
      const store = caches.get(options.name);
      return { getSync: (key, fallback) => store.has(key) ? store.get(key) : fallback,
        hasSync: key => store.has(key),
        putSync: (key, value) => store.set(key, value), deleteSync: key => store.delete(key), flush() {
          const snapshot = new Map(store);
          if (io.failNext) { io.failNext = false; return Promise.reject(new Error('disk unavailable')); }
          if (io.paused) return new Promise((resolve, reject) => io.pending.push({
            resolve() { persisted.set(options.name, snapshot); resolve(); }, reject
          }));
          persisted.set(options.name, snapshot);
          return Promise.resolve();
        } };
    } }
  });
  for (const [file, names] of [['SiteUrl', ['SiteUrl']], ['ForumProvider', ['ForumProvider']],
    ['nexus/NexusSitePolicy', ['NexusSitePolicy']], ['discuz/DiscuzSitePolicy', ['DiscuzSitePolicy']],
    ['reader/SiteLibraryPrefs', ['SiteLibraryPrefs']], ['reader/SiteDraftPrefs', ['SiteDraftPrefs']]]) {
    const source = readFileSync(new URL(`${file}.ets`, root), 'utf8')
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(context, vm.runInContext(stripTypeScriptTypes(`(() => { ${source}\nreturn {${names.join(',')}}; })()`, { mode: 'transform' }), context));
  }
  return { library: context.SiteLibraryPrefs, drafts: context.SiteDraftPrefs, persisted, caches, io, device: {} };
}
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));

test('reading history and saved items stay isolated by site and persist after recreating the store', async () => {
  const { library, persisted, device } = fixture();
  await library.visit(device, tang, `${tang}/details.php?id=1`, '种子');
  await library.toggle(device, discuz, `${discuz}/thread-1-1-1.html`, '帖子');
  assert.equal(library.read(device, tang, false).length, 1);
  assert.equal(library.read(device, discuz, false).length, 0);
  assert.equal(library.read(device, tang, true).length, 0);
  const restored = fixture(persisted);
  assert.equal(restored.library.read(device, discuz, true)[0].title, '帖子');
  assert.equal(restored.library.read(device, 'https://tangpt.top', false)[0].title, '种子');
});

test('revisiting moves one item to the front, updates its title and keeps newest-first time order', async () => {
  const { library, device } = fixture();
  await library.visit(device, discuz, `${discuz}/thread-1-1-1.html`, '旧标题');
  await library.visit(device, discuz, `${discuz}/thread-2-1-1.html`, '第二帖');
  await library.visit(device, discuz, `${discuz}/thread-1-1-1.html`, '更新标题');
  const entries = library.read(device, discuz, false);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, '更新标题');
  assert.ok(entries[0].time > entries[1].time);
});

test('history and saved lists have bounded storage and titles', async () => {
  const { library, device } = fixture();
  for (let id = 1; id <= 205; id++) {
    await library.visit(device, tang, `${tang}/details.php?id=${id}`, '长'.repeat(600));
    await library.toggle(device, tang, `${tang}/details.php?id=${id}`, '长'.repeat(600));
  }
  const history = library.read(device, tang, false);
  const saved = library.read(device, tang, true);
  assert.equal(history.length, 100);
  assert.equal(saved.length, 200);
  assert.equal(history[0].url, `${tang}/details.php?id=205`);
  assert.equal(saved[199].url, `${tang}/details.php?id=6`);
  assert.equal(history[0].title.length, 500);
});

test('saved toggle returns the resulting state and history clearing leaves saved and other-site history intact', async () => {
  const { library, device } = fixture();
  const target = `${tang}/details.php?id=7`;
  assert.equal(await library.toggle(device, tang, target, '收藏'), true);
  assert.equal(await library.toggle(device, tang, target, '收藏'), false);
  assert.equal(library.read(device, tang, true).length, 0);
  assert.equal(await library.toggle(device, tang, target, '收藏'), true);
  await library.visit(device, tang, target, '记录');
  await library.visit(device, discuz, `${discuz}/thread-42-1-1.html`, '其它站记录');
  await library.clearHistory(device, tang);
  assert.equal(library.read(device, tang, false).length, 0);
  assert.equal(library.read(device, tang, true).length, 1);
  assert.equal(library.read(device, discuz, false).length, 1);
});

test('invalid, sensitive, write-action and foreign-site URLs cannot be stored as reading history or saved items', async () => {
  const { library, device } = fixture();
  for (const [base, urls] of [[tang, [`${tang}/details.php?id=1&passkey=SECRET`, `${tang}/download.php?id=1`,
    `${tang}/logout.php`, `${discuz}/thread-1-1-1.html`, 'javascript:alert(1)']],
  [discuz, [`${discuz}/forum.php?mod=post&action=reply&tid=1`, `${discuz}/thread-1-1-1.html?token=SECRET`,
    `${discuz}/member.php?mod=logging&action=logout`, `${tang}/details.php?id=1`, 'https://www.52pojie.cn.evil.test/thread-1-1-1.html']]]) {
    for (const url of urls) {
      await library.visit(device, base, url, '不保存');
      assert.equal(await library.toggle(device, base, url, '不保存'), false, url);
    }
    assert.equal(library.read(device, base, false).length, 0);
    assert.equal(library.read(device, base, true).length, 0);
  }
});

test('corrupt stored data cannot create unsafe library entries', async () => {
  const { library, caches, device } = fixture();
  await library.visit(device, discuz, `${discuz}/thread-1-1-1.html`, '正常');
  const store = caches.get('app_settings');
  const key = Array.from(store.keys())[0];
  store.set(key, 'not json');
  assert.equal(library.read(device, discuz, false).length, 0);
  store.set(key, JSON.stringify([null, {}, {url: 'javascript:alert(1)', title: '危险', time: 1},
    {url: `${discuz}/thread-1-1-1.html`, title: '正常', time: 2}]));
  assert.deepEqual(plain(library.read(device, discuz, false)), [{url: `${discuz}/thread-1-1-1.html`, title: '正常', time: 2}]);
});

test('drafts are isolated by exact editor URL and persist independently of the current site', async () => {
  const { drafts, persisted, device } = fixture();
  const first = `${discuz}/forum.php?mod=post&action=reply&tid=1`;
  const second = `${discuz}/forum.php?mod=post&action=reply&tid=2`;
  const third = `${tang}/forums.php?action=reply&topicid=1`;
  await drafts.save(device, first, {subject: '主题', message: '第一帖草稿'});
  await drafts.save(device, second, {subject: '', message: '第二帖草稿'});
  await drafts.save(device, third, {subject: '', message: '不可躺草稿'});
  const restored = fixture(persisted);
  assert.equal(restored.drafts.read(device, first).message, '第一帖草稿');
  assert.equal(restored.drafts.read(device, second).message, '第二帖草稿');
  assert.equal(restored.drafts.read(device, third).message, '不可躺草稿');
});

test('empty draft clears only that editor, while malformed data is preserved and reported as a read failure', async () => {
  const { drafts, persisted, caches, device } = fixture();
  const first = `${discuz}/forum.php?mod=post&action=reply&tid=1`;
  const second = `${discuz}/forum.php?mod=post&action=reply&tid=2`;
  await drafts.save(device, first, {subject: '', message: '草稿'});
  await drafts.save(device, second, {subject: '', message: '保留'});
  await drafts.save(device, first, {subject: '', message: ''});
  assert.equal(persisted.get('native_drafts').has(first), false);
  assert.deepEqual(plain(drafts.read(device, first)), {subject: '', message: ''});
  assert.equal(drafts.read(device, second).message, '保留');
  caches.get('native_drafts').set(first, '{broken');
  assert.throws(() => drafts.read(device, first), /Site draft read failed/);
  assert.equal(caches.get('native_drafts').get(first), '{broken');
  const malformed = JSON.stringify({subject: 42, message: false});
  caches.get('native_drafts').set(first, malformed);
  assert.throws(() => drafts.read(device, first), /Site draft read failed/);
  assert.equal(caches.get('native_drafts').get(first), malformed);
  assert.equal(drafts.read(device, second).message, '保留');
});

test('a bookmark becomes visible and resolves successfully only after its flush completes', async () => {
  const { library, io, persisted, device } = fixture();
  io.paused = true;
  let finished = false;
  const operation = library.toggle(device, tang, `${tang}/details.php?id=7`, '收藏').then(value => { finished = true; return value; });
  await settle();
  assert.equal(io.pending.length, 1);
  assert.equal(finished, false);
  assert.equal(library.read(device, tang, true).length, 0, 'in-memory reads must not expose uncommitted writes');
  assert.equal(fixture(persisted).library.read(device, tang, true).length, 0);
  io.pending.shift().resolve();
  assert.equal(await operation, true);
  assert.equal(library.read(device, tang, true).length, 1);
  assert.equal(fixture(persisted).library.read(device, tang, true).length, 1);
});

test('flush failure rolls back the cache and does not poison the next queued operation', async () => {
  const { library, io, persisted, device } = fixture();
  const old = `${tang}/details.php?id=7`;
  await library.toggle(device, tang, old, '保留收藏');
  io.failNext = true;
  const rejected = assert.rejects(library.toggle(device, tang, old, '取消失败'), /Site library persistence failed/);
  const next = library.toggle(device, discuz, `${discuz}/thread-9-1-1.html`, '另一个站点');
  await rejected;
  assert.equal(await next, true);
  assert.equal(library.read(device, tang, true)[0].url, old);
  const restored = fixture(persisted);
  assert.equal(restored.library.read(device, tang, true)[0].url, old, 'a later successful flush must not persist the failed removal');
  assert.equal(restored.library.read(device, discuz, true).length, 1);
});

test('rapid toggles read the latest committed data and serialize all flushes', async () => {
  const { library, io, device } = fixture();
  io.paused = true;
  const firstUrl = `${tang}/details.php?id=7`;
  const secondUrl = `${tang}/details.php?id=8`;
  const first = library.toggle(device, tang, firstUrl, '先收藏');
  const second = library.toggle(device, tang, firstUrl, '再取消');
  const third = library.toggle(device, tang, secondUrl, '另一条');
  await settle();
  assert.equal(io.pending.length, 1);
  io.pending.shift().resolve(); assert.equal(await first, true); await settle();
  assert.equal(io.pending.length, 1);
  assert.equal(library.read(device, tang, true)[0].url, firstUrl);
  io.pending.shift().resolve(); assert.equal(await second, false); await settle();
  assert.equal(io.pending.length, 1);
  assert.equal(library.read(device, tang, true).length, 0);
  io.pending.shift().resolve(); assert.equal(await third, true);
  assert.deepEqual(plain(library.read(device, tang, true)).map(entry => entry.url), [secondUrl]);
});

test('visits and history clear execute in request order and retain visits made after clearing', async () => {
  const { library, io, device, persisted } = fixture();
  const old = `${tang}/details.php?id=7`, newer = `${tang}/details.php?id=8`;
  await library.visit(device, tang, old, '旧记录');
  io.failNext = true;
  await assert.rejects(library.clearHistory(device, tang), /Site library persistence failed/);
  assert.equal(library.read(device, tang, false)[0].url, old);
  await Promise.all([library.visit(device, tang, newer, '清除前'), library.clearHistory(device, tang),
    library.visit(device, tang, old, '清除后')]);
  const entries = fixture(persisted).library.read(device, tang, false);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, '清除后');
});

function libraryPage(harness) {
  const source = readFileSync(new URL('../../views/pages/SiteLibraryPage.ets', root), 'utf8');
  const methods = source.slice(source.indexOf('  private context()'), source.lastIndexOf('}'));
  const lifecycle = source.slice(source.indexOf('  aboutToAppear()'), source.indexOf('  build()'));
  const messages = [];
  const context = vm.createContext({ SiteLibraryPrefs: harness.library, promptToast: (_context, message) => messages.push(message),
    SiteAccountStore: { subscribe: (_baseUrl, callback) => { callback({ state: 'unknown', name: '' }); return () => {}; } } });
  const Page = vm.runInContext(stripTypeScriptTypes(`class Page {${lifecycle} ${methods}}; Page`, { mode: 'transform' }), context);
  const page = Object.assign(new Page(), { active: false, appearance: 0, savingLibrary: false, saved: true,
    baseUrl: tang, siteName: '不可躺', entries: [], libraryQuery: '', getUIContext: () => ({ getHostContext: () => harness.device }) });
  page.aboutToAppear();
  return { page, messages };
}

test('page removal waits for persistence, blocks duplicate taps and keeps entries on failure', async () => {
  const harness = fixture();
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=7`, '收藏');
  const { page, messages } = libraryPage(harness);
  const entry = page.entries[0];
  harness.io.paused = true;
  const remove = page.removeSaved(entry);
  await page.removeSaved(entry);
  await settle();
  assert.equal(harness.io.pending.length, 1, 'rapid taps cannot toggle a removed item back into saved');
  assert.equal(page.entries[0].url, entry.url);
  assert.equal(messages.length, 0);
  assert.equal(page.savingLibrary, true);
  harness.io.pending.shift().reject(new Error('disk unavailable'));
  await remove;
  assert.equal(page.savingLibrary, false);
  assert.equal(page.entries[0].url, entry.url);
  assert.match(messages[0], /保存失败/);
  const retry = page.removeSaved(entry);
  await settle();
  assert.equal(page.entries.length, 1);
  assert.equal(messages.length, 1);
  harness.io.pending.shift().resolve(); await retry;
  assert.equal(page.entries.length, 0);
  assert.equal(messages[1], '已取消收藏');
});

test('page clear retains history after a failed flush and shows success only when committed', async () => {
  const harness = fixture();
  await harness.library.visit(harness.device, tang, `${tang}/details.php?id=7`, '记录');
  const { page, messages } = libraryPage(harness);
  page.saved = false; page.reload();
  harness.io.paused = true;
  const clear = page.clearHistory();
  await settle();
  assert.equal(page.entries.length, 1);
  assert.equal(messages.length, 0);
  harness.io.pending.shift().reject(new Error('full disk')); await clear;
  assert.equal(page.entries.length, 1);
  assert.match(messages[0], /暂未清除/);
  const retry = page.clearHistory(); await settle();
  harness.io.pending.shift().resolve(); await retry;
  assert.equal(page.entries.length, 0);
  assert.equal(messages[1], '浏览记录已清空');
});

test('completion after leaving cannot update the detached page or show stale toasts', async () => {
  const harness = fixture();
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=7`, '收藏');
  const { page, messages } = libraryPage(harness);
  harness.io.paused = true;
  const remove = page.removeSaved(page.entries[0]); await settle();
  page.aboutToDisappear();
  const detachedEntries = page.entries;
  harness.io.pending.shift().resolve(); await remove;
  assert.equal(page.entries, detachedEntries);
  assert.equal(messages.length, 0);
});

test('changing the library tab during a save reloads the currently selected collection', async () => {
  const harness = fixture();
  const url = `${tang}/details.php?id=7`;
  await harness.library.toggle(harness.device, tang, url, '收藏');
  await harness.library.visit(harness.device, tang, url, '浏览记录');
  const { page } = libraryPage(harness);
  harness.io.paused = true;
  const remove = page.removeSaved(page.entries[0]); await settle();
  page.saved = false; page.reload();
  harness.io.pending.shift().resolve(); await remove;
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].title, '浏览记录');
  assert.equal(harness.library.read(harness.device, tang, true).length, 0);
});

test('provider subscriptions observe committed values only and isolate aliases, failures and unsubscribe', async () => {
  const { library, device, io } = fixture();
  const observed = [];
  let foreignCalls = 0;
  const unsubscribe = library.subscribe('https://tangpt.top', () => observed.push({
    saved: library.read(device, tang, true).length, history: library.read(device, tang, false).length
  }));
  library.subscribe(discuz, () => foreignCalls++);
  io.paused = true;
  const first = library.toggle(device, tang, `${tang}/details.php?id=7`, '收藏');
  await settle();
  assert.equal(observed.length, 0);
  io.pending.shift().resolve(); await first;
  assert.deepEqual(observed, [{ saved: 1, history: 0 }], 'callback reads the new value after the committed overlay has cleared');
  const rejected = assert.rejects(library.toggle(device, tang, `${tang}/details.php?id=7`, '取消'), /persistence failed/);
  await settle(); io.pending.shift().reject(new Error('disk unavailable')); await rejected;
  assert.equal(observed.length, 1);
  assert.equal(foreignCalls, 0);
  io.paused = false;
  await library.visit(device, tang, `${tang}/details.php?id=7`, '浏览');
  await library.clearHistory(device, tang);
  assert.deepEqual(observed.slice(1), [{ saved: 1, history: 1 }, { saved: 1, history: 0 }]);
  unsubscribe(); unsubscribe();
  await library.toggle(device, tang, `${tang}/details.php?id=8`, '其它收藏');
  assert.equal(observed.length, 3);
  await library.visit(device, discuz, `${discuz}/thread-7-1-1.html`, '论坛');
  assert.equal(foreignCalls, 1);
});

test('an exception in one library listener cannot reject a committed write or suppress other listeners', async () => {
  const { library, device, persisted } = fixture();
  let calls = 0;
  library.subscribe(tang, () => { throw new Error('detached view'); });
  library.subscribe(tang, () => calls++);
  assert.equal(await library.toggle(device, tang, `${tang}/details.php?id=7`, '收藏'), true);
  assert.equal(calls, 1);
  assert.equal(fixture(persisted).library.read(device, tang, true).length, 1);
  await library.visit(device, tang, `${tang}/details.php?id=7`, '浏览');
  assert.equal(calls, 2);
});

test('a mounted My page refreshes external detail changes only after successful persistence', async () => {
  const harness = fixture();
  const url = `${tang}/details.php?id=7`;
  await harness.library.toggle(harness.device, tang, url, '收藏');
  const { page, messages } = libraryPage(harness);
  harness.io.paused = true;
  const removal = harness.library.toggle(harness.device, tang, url, '详情取消收藏');
  await settle();
  assert.equal(page.entries.length, 1);
  harness.io.pending.shift().resolve(); await removal;
  assert.equal(page.entries.length, 0);
  page.saved = false; page.reload();
  const visit = harness.library.visit(harness.device, tang, url, '新浏览记录');
  await settle();
  assert.equal(page.entries.length, 0);
  harness.io.pending.shift().resolve(); await visit;
  assert.equal(page.entries[0].title, '新浏览记录');
  const previous = page.entries;
  const rejected = assert.rejects(harness.library.clearHistory(harness.device, tang), /persistence failed/);
  await settle(); harness.io.pending.shift().reject(new Error('disk unavailable')); await rejected;
  assert.equal(page.entries, previous, 'failed writes do not trigger a misleading refresh');
  assert.equal(messages.length, 0, 'background changes do not show another page\'s operation toast');
});

test('page remount subscribes once and refreshes a pending prior write without an old operation toast', async () => {
  const harness = fixture();
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=7`, '收藏');
  const { page, messages } = libraryPage(harness);
  harness.io.paused = true;
  const removal = page.removeSaved(page.entries[0]); await settle();
  page.aboutToDisappear();
  page.aboutToAppear();
  let reloads = 0;
  const reload = page.reload.bind(page);
  page.reload = () => { reloads++; reload(); };
  harness.io.pending.shift().resolve(); await removal;
  assert.equal(reloads, 1);
  assert.equal(page.entries.length, 0);
  assert.equal(page.savingLibrary, false);
  assert.equal(messages.length, 0);
  page.aboutToDisappear();
  harness.io.paused = false;
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=8`, '其它收藏');
  assert.equal(reloads, 1, 'disappearance unregisters the library listener');
});

test('a previous appearance callback cannot refresh a newly mounted page during notification dispatch', async () => {
  const harness = fixture();
  let page;
  const unsubscribe = harness.library.subscribe(tang, () => {
    page.aboutToDisappear(); page.aboutToAppear();
  });
  ({ page } = libraryPage(harness));
  let reloads = 0;
  const reload = page.reload.bind(page);
  page.reload = () => { reloads++; reload(); };
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=7`, '收藏');
  assert.equal(reloads, 1, 'only the new appearance initial load runs; the old dispatch snapshot is inert');
  assert.equal(page.entries.length, 1);
  unsubscribe(); page.aboutToDisappear();
});

test('local library search matches title and link words, ignores case and whitespace, and preserves reading order', async () => {
  const { library, device } = fixture();
  await library.visit(device, discuz, `${discuz}/thread-100-1-1.html`, 'Android 图片工具');
  await library.visit(device, discuz, `${discuz}/thread-101-1-1.html`, 'HarmonyOS 图片教程');
  await library.visit(device, discuz, `${discuz}/thread-102-1-1.html`, 'ANDROID 安装教程');
  const entries = library.read(device, discuz, false);
  assert.deepEqual(plain(library.search(entries, '  aNdRoId  ')).map(entry => entry.title), ['ANDROID 安装教程', 'Android 图片工具']);
  assert.deepEqual(plain(library.search(entries, '  图片\t100 ')).map(entry => entry.title), ['Android 图片工具']);
  assert.equal(library.search(entries, '教程 52pojie.cn').length, 2);
  assert.equal(library.search(entries, '不存在').length, 0);
  assert.deepEqual(plain(library.search(entries, ' \n\t')), plain(entries));
  assert.equal(library.read(device, discuz, false).length, 3, 'search must not mutate the stored collection');
  const chinese = [{ url: `${discuz}/thread-42-1-1.html`, title: '中文工具', time: 42 },
    { url: `${discuz}/thread-43-1-1.html`, title: '中文教程', time: 43 }];
  assert.deepEqual(plain(library.search(chinese, '中文 42')), [chinese[0]]);
  assert.deepEqual(chinese.map(entry => entry.time), [42, 43]);
});

test('removing saved items is idempotent even after a stale row or another queued removal', async () => {
  const { library, device, persisted } = fixture();
  const url = `${tang}/details.php?id=7`;
  await library.toggle(device, tang, url, '收藏');
  const results = await Promise.all([library.removeSaved(device, tang, url), library.removeSaved(device, tang, url)]);
  assert.deepEqual(results, [true, false]);
  assert.equal(await library.removeSaved(device, tang, url), false);
  assert.equal(fixture(persisted).library.read(device, tang, true).length, 0);
});

test('a stale saved-row action never recreates a bookmark already removed elsewhere', async () => {
  const harness = fixture();
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=7`, '收藏');
  const { page, messages } = libraryPage(harness);
  const staleEntry = page.entries[0];
  await harness.library.toggle(harness.device, tang, staleEntry.url, staleEntry.title);
  assert.equal(page.entries.length, 0);
  await page.removeSaved(staleEntry);
  assert.equal(page.entries.length, 0);
  assert.equal(harness.library.read(harness.device, tang, true).length, 0);
  assert.equal(messages.at(-1), '已取消收藏');
});

test('single-history removal isolates site and collection, preserves other entries, and persists across restart', async () => {
  const { library, device, persisted } = fixture();
  const target = `${tang}/details.php?id=7`, keep = `${tang}/details.php?id=8`, foreign = `${discuz}/thread-7-1-1.html`;
  await library.visit(device, tang, target, '删除');
  await library.visit(device, tang, keep, '保留');
  await library.toggle(device, tang, target, '收藏保留');
  await library.visit(device, discuz, foreign, '本站保留');
  assert.equal(await library.removeHistory(device, tang, foreign), false);
  assert.equal(await library.removeHistory(device, tang, target), true);
  assert.equal(await library.removeHistory(device, tang, target), false);
  const restored = fixture(persisted);
  assert.deepEqual(plain(restored.library.read(device, tang, false)).map(entry => entry.url), [keep]);
  assert.equal(restored.library.read(device, tang, true)[0].url, target);
  assert.equal(restored.library.read(device, discuz, false)[0].url, foreign);
});

test('history removal serializes with visits without deleting a later new visit', async () => {
  const { library, device } = fixture();
  const url = `${tang}/details.php?id=7`;
  await Promise.all([library.visit(device, tang, url, '旧记录'), library.removeHistory(device, tang, url),
    library.visit(device, tang, url, '重新访问')]);
  assert.equal(library.read(device, tang, false).length, 1);
  assert.equal(library.read(device, tang, false)[0].title, '重新访问');
});

test('history-row deletion waits for commit, retains a failed item and does not clear the active search', async () => {
  const harness = fixture();
  const url = `${tang}/details.php?id=7`;
  await harness.library.visit(harness.device, tang, url, '图片工具');
  await harness.library.visit(harness.device, tang, `${tang}/details.php?id=8`, '其他内容');
  const { page, messages } = libraryPage(harness);
  page.saved = false; page.reload(); page.libraryQuery = '图片';
  const entry = page.visibleEntries()[0];
  harness.io.paused = true;
  const first = page.removeHistory(entry); await page.removeHistory(entry); await settle();
  assert.equal(harness.io.pending.length, 1);
  assert.equal(page.visibleEntries().length, 1);
  assert.equal(messages.length, 0);
  harness.io.pending.shift().reject(new Error('disk full')); await first;
  assert.equal(page.visibleEntries().length, 1);
  assert.equal(page.savingLibrary, false);
  assert.match(messages.at(-1), /暂未删除/);
  const second = page.removeHistory(entry); await settle();
  harness.io.pending.shift().resolve(); await second;
  assert.equal(page.libraryQuery, '图片');
  assert.equal(page.visibleEntries().length, 0);
  assert.equal(page.entries.length, 1, 'no matches must remain distinct from an empty collection');
  assert.equal(messages.at(-1), '已删除浏览记录');
  page.libraryQuery = '';
  assert.equal(page.visibleEntries()[0].title, '其他内容');
});

test('search remains active across subscription updates, tab changes and returning from a detail', async () => {
  const harness = fixture();
  const { page } = libraryPage(harness);
  page.libraryQuery = '工具';
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=7`, '图片工具');
  await harness.library.toggle(harness.device, tang, `${tang}/details.php?id=8`, '别的内容');
  assert.equal(page.visibleEntries().length, 1);
  await harness.library.visit(harness.device, tang, `${tang}/details.php?id=9`, '聊天工具');
  page.saved = false; page.reload();
  assert.equal(page.visibleEntries()[0].title, '聊天工具');
  page.aboutToDisappear(); page.aboutToAppear();
  assert.equal(page.saved, false);
  assert.equal(page.libraryQuery, '工具');
  assert.equal(page.visibleEntries()[0].title, '聊天工具');
});

test('a history delete completing after the page closes cannot mutate state or show a stale toast', async () => {
  const harness = fixture();
  await harness.library.visit(harness.device, tang, `${tang}/details.php?id=7`, '记录');
  const { page, messages } = libraryPage(harness);
  page.saved = false; page.reload(); harness.io.paused = true;
  const pending = page.removeHistory(page.entries[0]); await settle();
  page.aboutToDisappear();
  const detached = page.entries;
  harness.io.pending.shift().resolve(); await pending;
  assert.equal(page.entries, detached);
  assert.equal(messages.length, 0);
  page.aboutToAppear();
  assert.equal(page.entries.length, 0);
});

test('reading positions persist without reordering, changing timestamps or notifying list subscribers', async () => {
  const { library, device, persisted } = fixture();
  const first = `${tang}/details.php?id=7`, second = `${tang}/details.php?id=8`;
  await library.visit(device, tang, first, '第一条');
  await library.visit(device, tang, second, '第二条');
  const before = plain(library.read(device, tang, false));
  let notifications = 0;
  library.subscribe(tang, () => notifications++);
  await library.savePosition(device, tang, first, 420);
  assert.equal(notifications, 0);
  const after = plain(library.read(device, tang, false));
  assert.deepEqual(after.map(entry => [entry.url, entry.time]), before.map(entry => [entry.url, entry.time]));
  assert.equal(after[1].offset, 420);
  const restored = fixture(persisted);
  assert.equal(restored.library.readPosition(device, 'https://tangpt.top', first), 420);
  assert.equal(restored.library.readPosition(device, discuz, first), 0);
  await library.visit(device, tang, first, '再次阅读');
  assert.equal(library.readPosition(device, tang, first), 420);
  assert.equal(library.read(device, tang, false)[0].title, '再次阅读');
});

test('invalid stored offsets are omitted and out-of-range updates cannot replace a valid position', async () => {
  const { library, device, caches } = fixture();
  const url = `${discuz}/thread-42-1-1.html`;
  await library.visit(device, discuz, url, '帖子');
  const store = caches.get('app_settings');
  const key = 'native_library_discuz_history';
  for (const offset of [-1, 10000001, '420', null, {}, 'NaN']) {
    store.set(key, JSON.stringify([{ url, title: '帖子', time: 1, offset }]));
    assert.equal(library.read(device, discuz, false)[0].offset, undefined);
    assert.equal(library.readPosition(device, discuz, url), 0);
  }
  await library.savePosition(device, discuz, url, 42);
  for (const offset of [-1, NaN, Infinity, -Infinity, 10000001]) await library.savePosition(device, discuz, url, offset);
  assert.equal(library.readPosition(device, discuz, url), 42);
  await library.savePosition(device, discuz, url, 10000000);
  assert.equal(library.readPosition(device, discuz, url), 10000000);
  await library.savePosition(device, discuz, url, 0);
  assert.equal(library.readPosition(device, discuz, url), 0);
});

test('position writes expose committed values only and rollback failures before subsequent site writes', async () => {
  const { library, device, io, persisted } = fixture();
  const url = `${tang}/details.php?id=7`;
  await library.visit(device, tang, url, '阅读');
  await library.savePosition(device, tang, url, 100);
  io.paused = true;
  const failing = assert.rejects(library.savePosition(device, tang, url, 200), /persistence failed/);
  await settle();
  assert.equal(library.readPosition(device, tang, url), 100);
  io.pending.shift().reject(new Error('disk full')); await failing;
  io.paused = false;
  await library.visit(device, discuz, `${discuz}/thread-1-1-1.html`, '其他站');
  assert.equal(fixture(persisted).library.readPosition(device, tang, url), 100);
  await library.savePosition(device, tang, url, 300);
  assert.equal(fixture(persisted).library.readPosition(device, tang, url), 300);
});

test('removal or clear erases positions and late callbacks cannot restore deleted or foreign history', async () => {
  const { library, device, persisted } = fixture();
  const first = `${tang}/details.php?id=7`, second = `${tang}/details.php?id=8`, foreign = `${discuz}/thread-7-1-1.html`;
  await library.visit(device, tang, first, '删除');
  await library.visit(device, tang, second, '清空');
  await library.visit(device, discuz, foreign, '别站');
  await library.savePosition(device, tang, first, 100);
  await library.savePosition(device, tang, second, 200);
  await library.savePosition(device, discuz, foreign, 300);
  await Promise.all([library.removeHistory(device, tang, first), library.savePosition(device, tang, first, 500)]);
  assert.equal(library.readPosition(device, tang, first), 0);
  assert.equal(library.read(device, tang, false).length, 1);
  await Promise.all([library.clearHistory(device, tang), library.savePosition(device, tang, second, 600)]);
  await library.savePosition(device, tang, foreign, 900);
  const restored = fixture(persisted);
  assert.equal(restored.library.read(device, tang, false).length, 0);
  assert.equal(restored.library.readPosition(device, discuz, foreign), 300);
});

test('saving an unchanged or missing position does not schedule a preferences flush', async () => {
  const { library, device, io } = fixture();
  const url = `${tang}/details.php?id=7`;
  await library.visit(device, tang, url, '阅读');
  await library.savePosition(device, tang, url, 100);
  io.paused = true;
  await library.savePosition(device, tang, url, 100);
  await library.savePosition(device, tang, `${tang}/details.php?id=8`, 100);
  assert.equal(io.pending.length, 0);
});
