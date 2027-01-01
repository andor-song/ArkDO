import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { method, readEts } from './helpers/arkui-vm.mjs';
import { mediaFixture, forumFile } from './helpers/native-media-network.mjs';

// Keep application services real and in the media fixture's VM. Only platform
// storage/UI adapters are added here; no activation or service no-op can pass.
function loadService(f, path) {
  const source = readEts(path);
  const names = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
  Object.assign(f.context, f.run(`(() => { ${source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export /gm, '')}; return { ${names.join(', ')} }; })()`));
}

// Root -> native activation -> guest client -> real RCP media/store, with no
// Web-ready callback and no account snapshot or credentials at cold startup.
test('Root prepares the sandbox for native guest media before any Web-ready callback', async t => {
  const h = mediaFixture(t, { bound: false, context: false });
  const host = { filesDir: h.root };
  const stored = new Map(), appStorage = new Map(), reads = [];
  const preferences = {
    getPreferencesSync(context, options) {
      assert.equal(context, host);
      assert.equal(options.name, 'app_settings');
      return {
        getSync(key, fallback) { reads.push(key); return stored.has(key) ? stored.get(key) : fallback; },
        putSync: (key, value) => stored.set(key, value), deleteSync: key => stored.delete(key), flush: async () => {}
      };
    }
  };
  h.site.host = 'linux.do';
  Object.assign(h.f.context, {
    preferences,
    AppStorage: { get: key => appStorage.get(key), setOrCreate: (key, value) => appStorage.set(key, value) },
    fileIo: { ...h.f.context.fs, readTextSync: path => readFileSync(path, 'utf8'),
      statSync: path => ({ mtime: statSync(path).mtimeMs / 1000 }) }
  });
  for (const path of ['common/prefs/AppSettingsStore', 'services/session/IdentitySnapshot', 'services/session/LoginGate',
    'services/network/DohProfiles', 'services/web/CookieProbe', 'services/auth/AuthService', 'common/theme/Palette',
    'services/notification/NotificationApi', 'services/notification/NotificationService',
    'views/components/EmojiUrlRegistry', 'services/content/EmojiCatalogService']) loadService(h.f, path);
  const { PREF_KEY_ENABLED, PREF_KEY_MODE, PREF_KEY_ACTIVE_ID, PREF_KEY_SERVERS, DohResolveMode, LoginGate } = h.f.context;
  stored.set(PREF_KEY_ENABLED, true);
  stored.set(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY);
  stored.set(PREF_KEY_ACTIVE_ID, 'media-startup');
  stored.set(PREF_KEY_SERVERS, JSON.stringify([{ id: 'media-startup', name: 'Test resolver',
    url: h.state.dns.endpoint, builtin: false }]));
  // A fresh on-disk catalog exercises real startup loading without introducing
  // an unrelated /emojis.json transfer into this media-wire assertion.
  mkdirSync(join(h.root, 'emoji_catalog'));
  writeFileSync(join(h.root, 'emoji_catalog/linux.do.json'), JSON.stringify({ test: [
    { name: 'startup', url: 'https://linux.do/uploads/short-url/startup.png' }
  ] }));
  const source = readEts('views/pages/RootTabPage');
  const Root = h.f.run(`(() => { const LOG_TAG = '[Media startup]'; return class MediaRoot {
    ${['prepareTransport', 'activateNativeSession', 'startGuestClient', 'resetNativeAccountReads', 'revokeNativeAccountContext',
      'hostContext', 'loadIdentitySnapshot', 'stopNotificationPolling', 'stopSessionWatchdog', 'updateSessionWatchdog',
      'shouldRunSessionWatchdog'].map(name => method(source, name)).join('\n')}
  }; })()`);
  const root = Object.assign(new Root(), {
    bridge: h.bridge, activeRoot: true, currentUser: undefined, nativeGuest: false, nativeRealtimePaused: false,
    nativeSessionSequence: 0, sessionCheckSequence: 0, sessionCheckQueued: false, isCheckingSession: false,
    isArkWebReady: false, hasCheckedSession: false, lastSessionCheckFailed: false, notificationServiceStarted: false,
    sessionConfirmTimer: -1, netSessionRecheckTimer: -1, sessionWatchdogTimer: -1,
    notificationService: new h.f.context.NotificationService(h.bridge),
    getUIContext: () => ({ getHostContext: () => host })
  });
  LoginGate.setLoggedIn(true);
  LoginGate.setUserPrivileges(4, true);
  root.prepareTransport();
  assert.equal(typeof root.nativeSessionTask?.then, 'function');
  await root.nativeSessionTask;
  assert.equal(root.nativeSessionSequence, 1, 'real activation resets the previous native binding');
  assert.equal(root.sessionCheckSequence, 1);
  assert.equal(root.currentUser, undefined);
  assert.equal(root.nativeAccountSession, undefined);
  assert.ok(reads.includes(h.f.context.identitySnapshotKey('linux.do')));
  assert.equal(LoginGate.isLoggedIn(), false);
  assert.equal(LoginGate.trustLevel(), h.f.context.TRUST_LEVEL_UNKNOWN);
  assert.equal(LoginGate.isStaff(), false);
  assert.equal(root.nativeGuest, true);
  assert.equal(root.isCheckingSession, false);
  assert.equal(root.hasCheckedSession, true);
  assert.equal(root.isArkWebReady, true, 'compatibility readiness does not mean a Web host exists');
  assert.equal(root.shouldRunSessionWatchdog(), false);
  assert.equal(h.f.context.emojiCount(), 1);
  assert.equal(h.bridge.canFetch(), true);
  assert.deepEqual(h.wire, [], 'guest startup does not probe account credentials or the network');
  const path = await h.bridge.downloadMedia(forumFile);
  assert.equal(dirname(normalize(path)), join(h.root, 'media_cache'));
  assert.deepEqual([...readFileSync(path)], [1, 2, 3]);
  assert.equal(h.wire.length, 1);
  assert.equal(h.wire[0].url, forumFile);
  assert.equal(h.wire[0].method, 'GET');
  assert.deepEqual(Object.entries(h.wire[0].headers), [['Accept', '*/*'], ['Cache-Control', 'no-store']]);
  assert.ok(h.lookups.some(([endpoint, name]) => endpoint === h.state.dns.endpoint && name === 'linux.do'));
  assert.ok(reads.includes(PREF_KEY_SERVERS), 'the real DoH profile selects the saved strict resolver');
  assert.equal(root.sessionWatchdogTimer, -1);
  assert.deepEqual(h.web, [], 'including Cookie APIs: native guest media never touches Web');
});
