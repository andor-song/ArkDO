import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear } from './helpers/arkui-vm.mjs';
import { TextDecoder, TextEncoder } from 'node:util';
import { startupFixture, renderLoginPage, alice, bob, json, settle } from './helpers/native-root-account.mjs';

const alias = 'arkdo.native.1.forum.104';
const saved = '{"mode":"cookie","authToken":"saved-native"}';
const replacement = '{"mode":"cookie","authToken":"replacement-native"}';
const decode = bytes => new TextDecoder().decode(bytes);
const encode = text => new TextEncoder().encode(text);
const copyRow = row => new Map([...row].map(([key, value]) => [key, value instanceof Uint8Array ? value.slice() : value]));

// The business chain is the shared, read-only Root -> NativeForumSession ->
// NativeCredentialVault / AuthService -> NativeRcpClient fixture. Only SDK I/O
// is intercepted here. In particular, load/restore/owns/probe are never doubled.
async function coldFixture(t) {
  const f = await startupFixture();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const queries = [], mutations = [], forbidden = [], publications = [];
  const asset = f.context.asset;
  const oldRevision = JSON.parse(decode(f.rows.get(alias).get('secret')));
  const oldChunk = `${alias}.${oldRevision.id}.0`;
  assert.equal(decode(f.rows.get(oldChunk).get('secret')), `${alias}\n${saved}`);

  // Old persisted data is inert: neither imported, migrated, nor deleted.
  const legacyAssets = new Map([
    ['arkdo_auth_linux.do__t', 'legacy-token-never-import'],
    ['arkdo_auth_linux.do__forum_session', 'legacy-session-never-import']
  ]);
  for (const [key, value] of legacyAssets) {
    await asset.add(new Map([['alias', encode(key)], ['secret', encode(value)]]));
  }
  const preferences = new Map([['auth_cookie_linux.do__t', 'legacy-plaintext-never-import'],
    ['dead_token_linux.do__t', 'legacy-dead-mark']]);
  const originalPreferences = new Map(preferences);
  const fail = name => { forbidden.push(name); throw Error(`background legacy boundary forbidden: ${name}`); };
  // Keep every existing shared-fixture spy. Unknown jar/legacy operations also
  // throw and record, so a swallowed TypeError cannot disguise an attempted read.
  for (const name of ['WebSessionManager', 'AuthTokenStore']) {
    f.context[name] = new Proxy(f.context[name], {
      get(target, property) { return property in target ? target[property] : fail(`${name}.${String(property)}`); }
    });
  }
  for (const name of ['AuthSecretStore', 'AppSettingsStore']) {
    f.context[name] = new Proxy({}, { get(_target, property) { return fail(`${name}.${String(property)}`); } });
  }
  for (const operation of ['query', 'add', 'update', 'remove']) {
    const sdk = asset[operation].bind(asset);
    asset[operation] = async (...args) => {
      const key = decode(args[0].get('alias'));
      if (operation !== 'query') {
        mutations.push([operation, key]);
        return sdk(...args);
      }
      queries.push(key);
      assert.equal(args[0].get('result'), asset.ReturnType.ALL);
      assert.ok(key.startsWith('arkdo.native.1.forum.'), 'native restoration must not read legacy Asset aliases');
      const rows = await sdk(...args);
      if (queries.length !== 2) return rows;
      // The actual second query is the native vault chunk, not an old cookie
      // read or a substitute business result. Preserve its SDK snapshot until
      // after a real session/site/login owner invalidation has occurred.
      assert.deepEqual(queries, [alias, oldChunk]);
      const snapshot = rows.map(copyRow);
      assert.equal(decode(snapshot[0].get('secret')), `${alias}\n${saved}`);
      entered.resolve();
      await release.promise;
      return snapshot;
    };
  }
  const unsubscribe = f.context.NativeAccountContext.subscribe(() => {
    const grant = f.context.NativeAccountContext.get();
    if (grant) publications.push({ grant, session: f.page.nativeAccountSession });
  });
  t.after(() => { release.resolve(); unsubscribe(); f.page.resetNativeAccountReads(); });
  return { ...f, entered, release, queries, mutations, forbidden, publications, oldChunk,
    noLegacyEffects(cookieReads = 0) {
      assert.equal(f.effects.webInit, 0);
      assert.equal(f.effects.cookieReads, cookieReads);
      assert.equal(f.effects.cookieProbes, 0);
      assert.deepEqual(f.effects.cookieSaves, []);
      assert.equal(f.effects.backups, 0);
      assert.deepEqual(f.effects.legacyAuth, []);
      assert.deepEqual(f.web, []);
      assert.deepEqual(forbidden, []);
      for (const [key, value] of legacyAssets) assert.equal(decode(f.rows.get(key).get('secret')), value);
      assert.deepEqual(preferences, originalPreferences);
      assert.ok(mutations.every(([, key]) => key.startsWith('arkdo.native.1.forum.')));
    } };
}

async function assertHeld(f) {
  await f.entered.promise;
  assert.equal(f.page.currentUser.id, 104, 'cached UI identity is display-only');
  assert.equal(f.page.isCheckingSession, true);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.context.NativeAccountContext.get(), undefined);
  assert.equal((await f.bridge.postForm('/posts', 'raw=must-not-replay')).success, false);
  assert.deepEqual(f.wire, [], 'no identity probe before the Asset chunk is available');
  assert.deepEqual(f.publications, []);
  f.noLegacyEffects();
}

function assertAuthority(f, session, id = '104', username = 'alice') {
  const grant = f.context.NativeAccountContext.get();
  assert.equal(grant?.accountId, id);
  assert.equal(grant.username, username);
  assert.equal(grant.owns(), true);
  assert.equal(f.page.currentUser.id, Number(id));
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.page.nativeGuest, false);
  assert.equal(f.page.isCheckingSession, false);
  assert.equal(f.page.hasCheckedSession, true);
  assert.equal(f.page.nativeAccountSession, session);
  assert.equal(session.verifiedAuthority(session.active)?.owns(), true);
  assert.deepEqual(f.publications.map(row => [row.grant.accountId, row.session === session]), [[id, true]]);
  return grant;
}

function assertRequests(f, cookie) {
  assert.deepEqual(f.wire.map(request => [request.verb, request.url, request.headers.Cookie]), [
    ['GET', 'https://linux.do/session/current.json', cookie],
    ['GET', 'https://linux.do/notifications.json', cookie]
  ], 'only the current verified native credential may probe/read; no automatic write replay');
}

// Original risk: an old async cold read must lose session/site ownership. The
// serialized real vault queues an explicit replacement save behind the held
// chunk; the new Root restore must use those new bytes, never the old snapshot.
for (const boundary of ['session', 'site']) {
  test(`first native cold restore respects ${boundary} ownership at the second Asset query`, { timeout: 5000 }, async t => {
    const f = await coldFixture(t);
    f.page.prepareTransport();
    const oldTask = f.page.nativeSessionTask, oldSession = f.page.nativeAccountSession;
    await assertHeld(f);
    const savedReplacement = new f.context.NativeCredentialVault('forum', '104').save(replacement);
    const version = f.context.SessionEventBus.getCurrentVersion(), epoch = f.site.epoch;
    if (boundary === 'site') {
      f.site.epoch++;
      f.site.notify();
      f.page.handleSiteChanged();
    } else f.context.SessionEventBus.notifySessionChanged();
    assert.equal(f.context.SessionEventBus.getCurrentVersion(), version + 1);
    assert.equal(f.site.epoch, epoch + (boundary === 'site' ? 1 : 0));
    const newTask = f.page.nativeSessionTask, newSession = f.page.nativeAccountSession;
    assert.notEqual(newSession, oldSession, 'real Root invalidation replaces the captured owner');
    assert.equal(oldSession.active, undefined);
    assert.equal(oldSession.candidate, undefined);
    assert.deepEqual(f.wire, []);
    assert.deepEqual(f.mutations, [], 'the real vault queue cannot publish a replacement while the old read is held');
    f.release.resolve();
    await savedReplacement;
    await newTask;
    const grant = assertAuthority(f, newSession);
    await oldTask;
    await settle();
    assert.equal(f.context.NativeAccountContext.get(), grant, 'old completion cannot reset the replacement grant');
    assert.equal(oldSession.active, undefined);
    const newRevision = JSON.parse(decode(f.rows.get(alias).get('secret')));
    const newChunk = `${alias}.${newRevision.id}.0`;
    assert.notEqual(newChunk, f.oldChunk);
    assert.deepEqual(f.queries, [alias, f.oldChunk, alias, alias, newChunk]);
    assert.deepEqual(f.mutations, [['add', newChunk], ['update', alias], ['remove', f.oldChunk]]);
    assert.equal(await f.secret(104), replacement, 'new verified bytes survive the old restore');
    assert.equal((await f.bridge.getJson('/notifications.json')).success, true);
    assertRequests(f, '_t=replacement-native');
    f.noLegacyEffects();
  });
}

// Original unchanged-owner control now proves native identity verification and
// authority, not the intentionally retired jar-value precedence algorithm.
test('first native cold restore respects unchanged ownership at the second Asset query', { timeout: 5000 }, async t => {
  const f = await coldFixture(t);
  f.config.nativeUser = { ...alice, trust_level: 3, moderator: true };
  const before = new Map([...f.rows].map(([key, row]) => [key, copyRow(row)]));
  f.page.prepareTransport();
  const pending = f.page.nativeSessionTask, session = f.page.nativeAccountSession;
  await assertHeld(f);
  f.release.resolve();
  await pending;
  assertAuthority(f, session);
  assert.equal(f.context.LoginGate.trustLevel(), 3);
  assert.equal(f.context.LoginGate.isStaff(), true);
  assert.deepEqual(f.queries, [alias, f.oldChunk]);
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(f.rows, before, 'ordinary restoration performs no Asset migration, rewrite or deletion');
  assert.equal(await f.secret(104), saved);
  assert.equal((await f.bridge.getJson('/notifications.json')).success, true);
  assertRequests(f, '_t=saved-native');
  f.noLegacyEffects();
});

// Additional narrow replacement: fire the real RootSheetBuilder completion
// callback at the UI boundary, not a substitute business method. The full
// LoginPage signal/teardown (including its explicit visible cookie save) is
// covered by native-root-handoff/startup adjacency. This Root callback reads
// the visible same-origin jar exactly once, then real native verification and
// serialized persistence supersede Alice without a fabricated completion order.
test('a visible new-account completion callback supersedes a held native cold chunk without reviving the old identity', { timeout: 5000 }, async t => {
  const f = await coldFixture(t);
  f.page.prepareTransport();
  const oldTask = f.page.nativeSessionTask, oldSession = f.page.nativeAccountSession;
  await assertHeld(f);
  const verified = Promise.withResolvers();
  f.config.header = '_t=bob-native; _forum_session=bob-native-session; cf_clearance=never-import';
  f.config.nativeReply = request => {
    if (request.url.endsWith('/session/current.json')) {
      assert.equal(request.headers.Cookie, '_t=bob-native; _forum_session=bob-native-session');
      verified.resolve();
      return json({ current_user: bob });
    }
    return json({ source: 'native-bob' });
  };
  f.page.openLoginPage();
  const login = renderLoginPage(f);
  login.onLoginSuccess(login.loginAttempt);
  const newTask = f.page.nativeSessionTask, newSession = f.page.nativeAccountSession;
  await verified.promise;
  assert.notEqual(newSession, oldSession);
  assert.equal(f.page.isSheetVisible, false);
  rootSheetDisappear(f)();
  assert.equal(f.page.activeSheet, 0);
  assert.equal(f.context.NativeAccountContext.get(), undefined, 'native verification cannot grant before vault publication');
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.wire.length, 1, 'only the new native identity is probed while the old SDK read is held');
  assert.deepEqual(f.mutations, []);
  f.noLegacyEffects(1);
  f.release.resolve();
  await newTask;
  const grant = assertAuthority(f, newSession, '105', 'bob');
  await oldTask;
  await settle();
  assert.equal(f.context.NativeAccountContext.get(), grant);
  assert.equal(oldSession.active, undefined);
  assert.equal(oldSession.candidate, undefined);
  assert.deepEqual(f.queries, [alias, f.oldChunk, 'arkdo.native.1.forum.105']);
  assert.ok(f.mutations.every(([operation, key]) => operation === 'add' && key.startsWith('arkdo.native.1.forum.105')));
  assert.equal(f.mutations.length, 2, 'new account writes one native chunk and its index, not any old data');
  assert.equal(await f.secret(104), saved, 'account replacement does not automatically delete the old native partition');
  assert.equal(await f.secret(105), '{"mode":"cookie","authToken":"bob-native","sessionCookie":"bob-native-session"}');
  const read = await f.bridge.getJson('/notifications.json');
  assert.deepEqual(JSON.parse(read.data), { source: 'native-bob' });
  assertRequests(f, '_t=bob-native; _forum_session=bob-native-session');
  f.noLegacyEffects(1);
});
