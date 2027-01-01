// Selection/persistence and native Root consumers run production code. SDK,
// storage and UI boundaries are in memory; no hidden host or Web auth fixtures.
import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { alice, json, settle } from './helpers/native-root-account.mjs';
import { nativeRootRuntime, plain } from './helpers/native-root-runtime.mjs';

function load(f, path, names, optional = []) {
  const source = readEts(path)
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
  const exports = [...names, ...optional.map(name => `${name}: typeof ${name} === 'undefined' ? undefined : ${name}`)];
  Object.assign(f.context, f.run(`(() => { ${source}; return { ${exports.join(', ')} }; })()`));
}

function installSite(f, persisted = new Map(), stores = new Map([['app_settings', persisted]])) {
  const storage = new Map(), device = { filesDir: '/synthetic/forum-root' };
  const storeFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const rows = stores.get(name);
    return { getSync: (key, fallback) => rows.has(key) ? rows.get(key) : fallback,
      getAllSync: () => Object.fromEntries(rows), hasSync: key => rows.has(key),
      putSync: (key, value) => rows.set(key, value), deleteSync: key => rows.delete(key),
      flush: async () => {} };
  };
  Object.assign(f.context, {
    Log: { i() {}, e() {} }, preferences: { getPreferencesSync: (_device, options) => storeFor(options.name) },
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    ACTIVE_FORUM_URL_KEY: 'activeUrl', ACTIVE_FORUM_NAME_KEY: 'activeName', ACTIVE_FORUM_TICK: 'activeTick',
    bumpTick: key => storage.set(key, (storage.get(key) ?? 0) + 1)
  });
  load(f, 'common/constants/AppConstants', ['AppConstants', 'LINUX_DO_HOST']);
  load(f, 'services/site/SiteUrl', ['SiteUrl']);
  load(f, 'services/site/ForumPrefs', ['ForumPrefs'], ['FORUM_SUGGESTIONS', 'getOnboardingForumSuggestions']);
  load(f, 'services/site/CurrentSite', ['CurrentSite']);
  return { ...f.context, device, storage, persisted, stores,
    add(name, address) {
      const records = JSON.parse(persisted.get('native_forums') ?? '[]');
      const entry = { name, baseUrl: f.context.SiteUrl.normalize(address), id: `old-${records.length}` };
      persisted.set('native_forums', JSON.stringify([...records, entry]));
      return entry;
    },
    // Test-only injection of retained pre-release state, not a supported switch
    // API or business stub. All observers/invalidation still run production code.
    legacyActivate(forum) {
      f.context.CurrentSite.apply(forum);
      f.context.CurrentSite.epochValue++;
      f.context.CurrentSite.notify();
    }
  };
}

function fixture(persisted = new Map(), stores) {
  return installSite(uiFixture(), persisted, stores);
}

async function nativeFixture(t, persisted = new Map()) {
  const f = await nativeRootRuntime(t);
  const selection = installSite(f, persisted);
  selection.CurrentSite.init(selection.device);
  const source = readEts('views/pages/RootTabPage');
  load(f, 'common/prefs/AppSettingsStore', ['AppSettingsStore']);
  load(f, 'services/session/IdentitySnapshot', ['identitySnapshotKey', 'parseIdentity', 'serializeIdentity']);
  // The policy owns a persisted launch hint, not authentication authority.
  f.context.DohProfiles.getStore = () => f.context.preferences.getPreferencesSync(selection.device, { name: 'app_settings' });
  load(f, 'services/session/NativeGuestPolicy', ['NativeGuestPolicy']);
  const lifecycle = ['loadIdentitySnapshot', 'saveIdentitySnapshot', 'clearIdentitySnapshot',
    'startNetworkRecoveryWatch', 'stopNetworkRecoveryWatch'];
  const NativeRoot = f.run(`(() => { const LOG_TAG = '[Forum native lifecycle]'; return class NativeRoot {
    ${lifecycle.map(name => method(source, name)).join('\n')}
  }; })()`);
  for (const name of lifecycle) f.page[name] = NativeRoot.prototype[name];
  const cleanup = { navClears: 0, networkRegistered: 0, networkUnregistered: 0 };
  f.page.navPathStack = { clear: () => { cleanup.navClears++; }, getAllPathName: () => [] };
  f.context.connection = { createNetConnection: () => ({ on() {},
    register(callback) { cleanup.networkRegistered++; callback(); },
    unregister(callback) { cleanup.networkUnregistered++; callback(); } }) };
  f.page.hostContext = () => selection.device;
  f.page.getUIContext = () => ({ getHostContext: () => selection.device });
  persisted.set('identity_snapshot_linux.do', JSON.stringify({ ...alice, displayName: 'Cached Alice' }));
  const files = new Map();
  f.context.fileIo = { OpenMode: { READ_WRITE: 1, CREATE: 2, TRUNC: 4 },
    accessSync: path => files.has(path), readTextSync: path => files.get(path),
    statSync: () => ({ mtime: Date.now() / 1000 }), mkdirSync() {},
    openSync: path => ({ fd: path }), writeSync: (fd, value) => files.set(fd, value), closeSync() {} };
  load(f, 'views/components/EmojiUrlRegistry', ['emojiCount', 'getEmojiUrl', 'loadEmojiUrlsFromJson', 'resetEmojiUrls']);
  load(f, 'services/content/EmojiCatalogService', ['EmojiCatalogService']);
  load(f, 'services/topic/PublicMedia', ['PUBLIC_ORIGIN']);
  load(f, 'services/topic/PublicPageValidator', ['headerValue', 'PublicPageValidator']);
  load(f, 'services/network/PublicReadTask', ['PublicReadTask']);
  load(f, 'services/network/StrictDohRequest', ['StrictDohRequest', 'DOH_LOOKUP_FAILED']);
  load(f, 'services/site/SiteService', ['SiteService']);
  const originalReply = f.config.nativeReply;
  f.state.emojiReply = () => json({ custom: [{ name: 'native', url: '/images/emoji/native.png' }] });
  f.state.siteReply = () => json({ categories: [{ id: 7, name: 'Old category' }], top_tags: [{ name: 'old-tag' }] });
  f.config.nativeReply = request => {
    if (request.url === 'https://linux.do/emojis.json') return f.state.emojiReply(request);
    if (request.url === 'https://linux.do/site.json') return f.state.siteReply(request);
    if (request.destination) return f.state.mediaReply(request);
    return originalReply(request);
  };
  f.page.unsubscribeSiteChanged = selection.CurrentSite.subscribe(() => f.page.handleSiteChanged());
  const emojiReads = () => f.wire.filter(row => row.url.endsWith('/emojis.json')).length;
  return { ...f, ...selection, context: f.context, files, emojiReads, cleanup };
}

function assertNoWeb(f) {
  assert.deepEqual(f.web, []);
  assert.equal(f.effects.webInit, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.deepEqual(f.effects.legacyAuth, []);
}

test('upgrade prefers the active Linux.DO identity over a stale duplicate, preserving unknown fields', () => {
  const earlier = { id: 'older', name: 'Old', baseUrl: 'linux.do', theme: 2 };
  const selected = { id: 'chosen', name: 'Saved', baseUrl: ' https://LINUX.DO:443/t/123 ', muted: [8] };
  const f = fixture(new Map([['native_forums', JSON.stringify([earlier, selected])], ['active_forum_id', 'chosen']]));
  f.CurrentSite.init(f.device);
  assert.equal(f.CurrentSite.forum.id, 'chosen');
  assert.equal(f.persisted.get('active_forum_id'), 'chosen');
  assert.deepEqual(JSON.parse(f.persisted.get('native_forums')), [earlier, { ...selected, name: 'Linux.DO', baseUrl: 'https://linux.do' }]);
  const after = [...f.persisted];
  f.CurrentSite.reconcile(f.device);
  assert.deepEqual([...f.persisted], after);
});

test('only a genuine Linux.DO record may supply the migrated identity, even when the impostor is active', () => {
  for (const address of ['https://linux.do.evil.test', 'https://user@linux.do', 'https://linux.do@other.test',
    'https://linux.do:444/', 'javascript:alert(1)', 'https://other.test/?next=https://linux.do', 'https://www.tangpt.top']) {
    const old = { id: 'foreign', name: 'Old', baseUrl: address };
    const f = fixture(new Map([['native_forums', JSON.stringify([old])], ['active_forum_id', old.id]]));
    f.CurrentSite.init(f.device);
    assert.notEqual(f.CurrentSite.forum.id, old.id, address);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
    assert.deepEqual(JSON.parse(f.persisted.get('native_forums'))[0], old);
  }
});

test('single-site settings have no selectable providers or forum CRUD', () => {
  const f = fixture();
  assert.equal(f.FORUM_SUGGESTIONS, undefined);
  assert.equal(f.getOnboardingForumSuggestions, undefined);
  for (const api of ['addForum', 'updateForum', 'removeForum', 'setForums', 'setActiveId'])
    assert.equal(f.ForumPrefs[api], undefined, api);
});

test('legacy saved content URLs remain stored while cold start selects Linux.DO', () => {
  const persisted = new Map([
    ['native_forums', JSON.stringify([
      { id: 'legacy-tang', name: '不可躺', baseUrl: 'https://tangpt.top/ok.php?type=confirmed' },
      { id: 'legacy-discuz', name: '吾爱破解', baseUrl: 'https://52pojie.cn/thread-42-1-1.html' }
    ])], ['active_forum_id', 'legacy-discuz']
  ]);
  const f = fixture(persisted);
  f.CurrentSite.init(f.device);
  assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
  assert.equal(f.storage.get('activeUrl'), 'https://linux.do');
  assert.equal(f.storage.get('activeName'), 'Linux.DO');
  assert.equal(f.AppConstants.BASE_URL, 'https://linux.do');
  assert.equal(JSON.parse(persisted.get('native_forums'))[0].baseUrl, 'https://tangpt.top/ok.php?type=confirmed');
  assert.equal(JSON.parse(f.persisted.get('native_forums'))[1].id, 'legacy-discuz');
});

test('release switch API rejects saved alternate forums without invalidation or restart drift', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'https://linux.do');
  const alternatives = [f.add('不可躺', 'tangpt.top'), f.add('吾爱破解', '52pojie.cn'),
    f.add('Meta', 'meta.discourse.org')];
  f.CurrentSite.init(f.device);
  const before = f.CurrentSite.epoch;
  let notifications = 0;
  f.CurrentSite.subscribe(() => notifications++);
  for (const selected of alternatives) {
    assert.equal(f.CurrentSite.switchTo(f.device, selected), false);
    assert.equal(f.CurrentSite.isCurrentEpoch(before), true);
    assert.equal(f.persisted.get('active_forum_id'), linux.id);
    const restarted = fixture(f.persisted);
    restarted.CurrentSite.init(restarted.device);
    assert.equal(restarted.CurrentSite.forum.id, linux.id);
    assert.equal(restarted.CurrentSite.baseUrl, 'https://linux.do');
  }
  assert.equal(f.CurrentSite.switchTo(f.device, linux), false);
  assert.equal(notifications, 0);
});

test('deleting Linux.DO recreates only its entry and never activates a retained forum', () => {
  const f = fixture();
  const linux = f.add('Linux.DO', 'linux.do');
  const tang = f.add('不可躺', 'tangpt.top');
  f.CurrentSite.init(f.device);
  f.persisted.set('native_forums', JSON.stringify([tang]));
  f.CurrentSite.reconcile(f.device);
  assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
  assert.notEqual(f.CurrentSite.forum.id, linux.id);
  assert.equal(JSON.parse(f.persisted.get('native_forums')).some(item => item.id === tang.id), true);
  assert.equal(f.persisted.get('active_forum_id'), f.CurrentSite.forum.id);
});


// F01/F02: legacy data stays inert on disk. Only canonical Linux.DO
// can become the release Root, including hostile lookalike/userinfo/port input.
for (const address of ['https://linux.do.evil.test', 'https://linux.do@evil.test',
  'https://user@linux.do', 'https://linux.do:444', 'https://evil.test/?next=https://linux.do']) {
  test(`release selection rejects ${address} without changing a verified native session`, async t => {
    const f = await nativeFixture(t);
    await f.start();
    const before = f.CurrentSite.epoch, user = f.page.currentUser;
    const grant = f.context.NativeAccountContext.get(), session = f.page.nativeAccountSession;
    const reads = f.wire.length;
    assert.equal(f.CurrentSite.switchTo(f.device, { id: 'hostile', name: 'Hostile', baseUrl: address }), false);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
    assert.equal(f.CurrentSite.epoch, before);
    assert.equal(f.page.currentUser, user);
    assert.equal(f.page.nativeAccountSession, session);
    assert.equal(f.context.NativeAccountContext.get(), grant);
    assert.equal(grant.owns(), true);
    assert.equal(f.wire.length, reads);
    assertNoWeb(f);
  });
}

test('cold start and restart leave legacy library, draft guards, identities and Linux preferences byte-for-byte intact', () => {
  // Synthetic bytes recorded with the retired writers, not regenerated by the migration under test.
  const retained = [
    ['theme', 'dark'], ['identity_snapshot_www.tangpt.top', '{"id":77,"username":"old"}'],
    ['native_library_discuz_saved', '[{"url":"https://www.52pojie.cn/thread-42-1-1.html","title":"Saved history","time":1748500000000}]'],
    ['native_library_tangpt_history', '{incomplete'], ['doh_enabled', true], ['doh_mode', 'secure_only'],
    ['search_history@linux.do', '["native"]'], ['topicListTitleFontSize', 20]
  ];
  const drafts = [['https://www.tangpt.top/forums.php?action=newtopic&forumid=16',
    '{"subject":"Keep title","message":"Keep draft","updatedAt":1748500000000,"submissionPending":true}']];
  const legacy = { id: 'foreign', name: 'Old', baseUrl: 'https://www.tangpt.top' };
  const app = new Map([['native_forums', JSON.stringify([legacy])], ['active_forum_id', legacy.id], ...retained]);
  const stores = new Map([['app_settings', app], ['native_drafts', new Map(drafts)]]);
  for (let launch = 0; launch < 2; launch++) {
    const f = fixture(app, stores);
    f.CurrentSite.init(f.device);
    assert.equal(f.CurrentSite.baseUrl, 'https://linux.do');
    assert.deepEqual([...stores.get('native_drafts')], drafts);
    assert.deepEqual(JSON.parse(app.get('native_forums'))[0], legacy);
    for (const [key, value] of retained) assert.equal(app.get(key), value, key);
  }
});

const legacyTargets = [['不可躺', 'tangpt.top'], ['吾爱破解', '52pojie.cn'],
  ['Discourse', 'meta.discourse.org'], ['HTTP', 'http://linux.do'], ['port', 'https://linux.do:8443']];
for (const [name, address] of legacyTargets) {
  test(`legacy ${name} selection is rejected, and an injected old snapshot retires native authority without cross-site requests`, async t => {
    const f = await nativeFixture(t);
    const target = f.add(name, address);
    await f.start();
    const session = f.page.nativeAccountSession, grant = f.context.NativeAccountContext.get();
    const before = f.wire.length, epoch = f.CurrentSite.epoch;
    const version = f.context.SessionEventBus.getCurrentVersion(), sequence = f.page.sessionCheckSequence;
    f.page.startNetworkRecoveryWatch();
    f.page.challengeRecovery.awaitManualVerification();
    f.page.sessionCheckQueued = true;
    assert.equal(f.cleanup.networkRegistered, 1);
    assert.equal(f.CurrentSite.switchTo(f.device, target), false);
    assert.equal(f.CurrentSite.epoch, epoch);
    assert.equal(f.page.nativeAccountSession, session);
    assert.equal(grant.owns(), true);
    assert.equal(f.wire.length, before);
    // Simulates a retained pre-release callback, never a supported UI action.
    f.legacyActivate(target);
    await f.drain();
    assert.equal(f.page.nativeAccountSession, undefined);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(grant.owns(), false);
    assert.equal(f.context.LoginGate.isLoggedIn(), false);
    assert.equal(f.context.LoginGate.isStaff(), false);
    assert.equal(f.page.notificationServiceStarted, false);
    assert.equal(f.page.notificationService.started, false);
    assert.equal(f.page.sessionCheckQueued, false);
    assert.equal(f.page.sessionCheckSequence, sequence + 1);
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), version, 'legacy state cannot broadcast an incoming native session');
    assert.equal(f.cleanup.navClears, 1);
    assert.equal(f.cleanup.networkUnregistered, 1);
    assert.equal(f.page.netConnection, undefined);
    assert.equal(f.page.challengeRecovery.getState(), f.context.ChallengeRecoveryState.IDLE);
    assert.equal(f.context.emojiCount(), 0);
    assert.equal(f.context.CategoryIndex.cachedCategories, null);
    assert.equal(f.timers.size, 0);
    assert.equal(f.wire.length, before, 'legacy state never starts another origin or session request');
    assert.ok(f.wire.every(row => row.url.startsWith('https://linux.do/')));
    assertNoWeb(f);
  });
}

test('an unconfigured legacy snapshot retires native polling without requests to an empty base', async t => {
  const f = await nativeFixture(t);
  await f.start();
  const before = f.wire.length;
  f.page.startNetworkRecoveryWatch();
  f.legacyActivate(undefined);
  await f.page.checkCurrentUser();
  await f.page.applySessionUpgradeOnly();
  await f.drain();
  assert.equal(f.storage.get('activeUrl'), '');
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.page.notificationService.started, false);
  assert.equal(f.cleanup.navClears, 1);
  assert.equal(f.cleanup.networkUnregistered, 1);
  assert.equal(f.page.netConnection, undefined);
  assert.equal(f.wire.length, before);
  assertNoWeb(f);
});

// F14-F16 replace removed host-ready/cookie-restore callbacks with pending
// native activation boundaries. A->legacy->A must not authorize the old frame.
for (const boundary of ['vault-read', 'vault-write', 'current-user']) {
  for (const lifecycle of ['legacy', 'ABA', 'unmounted']) {
    test(`pending native ${boundary} cannot publish stale session, emoji or polling after ${lifecycle}`, async t => {
      const f = await nativeFixture(t);
      const linux = f.CurrentSite.forum, target = f.add('Legacy', '52pojie.cn');
      const entered = Promise.withResolvers(), reply = Promise.withResolvers();
      t.after(() => reply.resolve(json({ current_user: { ...alice, username: 'late-old' } })));
      if (boundary === 'vault-read') {
        const query = f.context.asset.query;
        let blocked = false;
        f.context.asset.query = async attrs => {
          if (!blocked) { blocked = true; entered.resolve(); await reply.promise; }
          return query(attrs);
        };
      } else if (boundary === 'vault-write') {
        f.config.beforeWrite = () => { entered.resolve(); return reply.promise; };
        f.state.sessionReply = () => ({ ...json({ current_user: { ...alice, username: 'late-old' } }),
          headers: { 'content-type': 'application/json', 'set-cookie': '_t=stale-rotation; Path=/; Secure' } });
      } else f.state.sessionReply = () => { entered.resolve(); return reply.promise; };
      f.page.prepareTransport();
      const outgoing = f.page.nativeSessionTask;
      await entered.promise;
      await f.drain();
      assert.equal(f.context.NativeAccountContext.get(), undefined);
      assert.equal(f.context.LoginGate.isLoggedIn(), false);
      assert.notEqual(f.page.notificationServiceStarted, true);
      const emojiReads = f.emojiReads();
      if (lifecycle === 'unmounted') f.page.aboutToDisappear();
      else {
        f.legacyActivate(target);
        if (lifecycle === 'ABA') {
          f.state.sessionReply = () => json({ current_user: { ...alice, username: 'current-owner' } });
          f.page.activeRoot = true; // models a replacement mounted Root owning the new site generation
          f.legacyActivate(linux);
        }
      }
      reply.resolve(json({ current_user: { ...alice, username: 'late-old' } }));
      await outgoing;
      await f.page.nativeSessionTask;
      await f.drain();
      assert.notEqual(f.page.currentUser?.username, 'late-old');
      assert.equal(JSON.parse(await f.secret(104)).authToken, 'saved-native', 'cancelled persistence cannot publish its rotated credential');
      if (lifecycle === 'ABA') {
        assert.equal(f.page.currentUser.username, 'current-owner');
        assert.equal(f.context.NativeAccountContext.get().username, 'current-owner');
        assert.equal(f.context.NativeAccountContext.get().owns(), true);
        assert.equal(f.page.hostReadyEpoch, 1, 'only the new activation may finish');
        assert.equal(f.page.notificationServiceStarted, true);
        assert.equal(f.polls.length, 1);
      } else {
        assert.equal(f.context.NativeAccountContext.get(), undefined);
        assert.equal(f.context.LoginGate.isLoggedIn(), false);
        assert.equal(f.page.nativeAccountSession, undefined);
        assert.equal(f.page.hostReadyEpoch, 0);
        assert.notEqual(f.page.notificationServiceStarted, true);
        assert.equal(f.polls.length, 0);
        assert.equal(f.emojiReads(), emojiReads, 'late activation cannot request an account emoji catalog');
        if (lifecycle === 'legacy') assert.equal(f.context.emojiCount(), 0);
        assert.equal(f.timers.size, 0);
      }
      assert.ok(f.wire.every(row => row.url.startsWith('https://linux.do/')));
      assertNoWeb(f);
    });
  }
}

for (const state of ['unmounted', 'tangpt', 'discuz', 'unconfigured']) {
  test(`native activation and both session entry points issue no requests when ${state}`, async t => {
    const f = await nativeFixture(t);
    if (state === 'unmounted') f.page.aboutToDisappear();
    else f.legacyActivate(state === 'unconfigured' ? undefined :
      f.add('Legacy', state === 'tangpt' ? 'tangpt.top' : '52pojie.cn'));
    const before = f.wire.length;
    await f.page.activateNativeSession();
    f.page.prepareTransport();
    await f.page.checkCurrentUser();
    await f.page.applySessionUpgradeOnly();
    await f.drain();
    assert.equal(f.wire.length, before);
    assert.equal(f.context.NativeAccountContext.get(), undefined);
    assert.equal(f.polls.length, 0);
    assert.equal(f.emojiReads(), 0);
    assertNoWeb(f);
  });
}

test('restoring Linux.DO invalidates old native data and media before the next activation can publish', async t => {
  const f = await nativeFixture(t);
  for (const [path, names] of [
    ['services/network/NativeMediaAddress', ['NativeMediaAddress']],
    ['services/network/NativeBinaryTransport', ['NativeBinaryTransport']],
    ['services/network/NativeMediaRcpPort', ['NativeMediaRcpPort']],
    ['services/content/NativeMediaImageStore', ['NativeMediaImageStore']]
  ]) load(f, path, names);
  let released = 0;
  f.context.image = { createImageSource: () => ({ getImageInfo: async () => ({ size: { width: 1, height: 1 } }),
    release: async () => { released++; } }) };
  f.context.util.Base64Helper = class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } };
  f.context.util.Type = { BASIC: 0 };
  await f.start();
  await new f.context.CategoryIndex().loadIfNeeded(f.bridge, true, false, '[Fixture]');
  assert.equal(f.context.CategoryIndex.cachedCategories[0].id, 7);
  assert.equal(f.context.emojiCount(), 1);
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const mediaEntered = Promise.withResolvers(), mediaReply = Promise.withResolvers();
  const dataEntered = Promise.withResolvers(), dataReply = Promise.withResolvers();
  const sessionEntered = Promise.withResolvers(), sessionReply = Promise.withResolvers();
  t.after(() => { mediaReply.resolve(); dataReply.resolve(json({ categories: [{ id: 99, name: 'Late old' }] }));
    sessionReply.resolve(json({ current_user: alice })); });
  f.state.mediaReply = async request => {
    mediaEntered.resolve(); await mediaReply.promise;
    request.destination(png.buffer);
    return { statusCode: 200, headers: { 'content-type': 'image/png' }, body: new ArrayBuffer(0) };
  };
  f.state.siteReply = () => { dataEntered.resolve(); return dataReply.promise; };
  const image = f.bridge.getImageBase64('/uploads/default/original/1X/old.png');
  const data = f.bridge.getJson('/site.json');
  await Promise.all([mediaEntered.promise, dataEntered.promise]);
  const oldGrant = f.context.NativeAccountContext.get(), oldScope = f.bridge.mediaScope();
  const oldHandles = f.wire.filter(row => row.url.endsWith('/old.png') || row.url.endsWith('/site.json')).map(row => row.handle);
  f.state.sessionReply = () => { sessionEntered.resolve(); return sessionReply.promise; };
  f.legacyActivate(f.CurrentSite.forum);
  await sessionEntered.promise;
  assert.equal(f.cleanup.navClears, 1, 'old navigation is cleared before the next identity can publish');
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(oldGrant.owns(), false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.notEqual(f.bridge.mediaScope(), oldScope);
  assert.equal(f.context.CategoryIndex.cachedCategories, null);
  assert.deepEqual(plain(f.context.CategoryIndex.topTags()), []);
  assert.equal(f.context.emojiCount(), 0);
  assert.equal(f.page.notificationService.started, false);
  assert.ok(oldHandles.every(handle => handle.closed), 'old SDK handles close before the new identity reply');
  assert.equal((await image).ok, false, 'old media settles on invalidation, not a late OS response');
  assert.equal((await data).success, false, 'old account data is rejected before new activation completes');
  assert.equal((await f.bridge.postForm('/posts', 'raw=never-send')).success, false);
  sessionReply.resolve(json({ current_user: alice }));
  await f.page.nativeSessionTask;
  await f.drain();
  assert.equal(f.context.NativeAccountContext.get().owns(), true);
  assert.equal(f.page.notificationService.started, true);
  mediaReply.resolve(); dataReply.resolve(json({ categories: [{ id: 99, name: 'Late old' }] }));
  await f.drain();
  assert.equal(f.context.CategoryIndex.cachedCategories, null, 'late old metadata cannot repopulate the cleared cache');
  f.state.mediaReply = request => {
    request.destination(png.buffer);
    return { statusCode: 200, headers: { 'content-type': 'image/png' }, body: new ArrayBuffer(0) };
  };
  const freshImage = await f.bridge.getImageBase64('/uploads/default/original/1X/new.png');
  assert.equal(freshImage.ok, true, 'the replacement native media channel remains functional');
  assert.equal(freshImage.base64, Buffer.from(png).toString('base64'));
  assert.equal(released, 1);
  assertNoWeb(f);
});
