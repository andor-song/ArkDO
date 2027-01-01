import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts } from './helpers/arkui-vm.mjs';
import { creditFixture, creditJson as json, creditIdentity, creditDeferred as deferred } from './helpers/native-credit-network.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const origin = 'https://linux.do';
const saveBody = 'draft_key=topic_8&sequence=0&data=account-A-private-text';
const savedForum = '{"mode":"cookie","authToken":"forum-A","sessionCookie":"session-A"}';
const localAbort = result => {
  assert.equal(result.success, false); assert.equal(result.error?.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
};

// Local composition, not a fake business client: real forum/Credit sessions,
// protected vaults, account grants, bridge, transport, draft service and parsers.
// The read-only helper supplies only platform storage/encoding, RCP and DNS I/O.
async function fixture(t) {
  const h = creditFixture(), logs = [], web = [], challenges = [], sessions = [], accesses = [];
  const site = { epoch: 1, baseUrl: origin, isLinuxDo: true,
    isCurrentEpoch: epoch => site.epoch === epoch };
  const forbidden = name => new Proxy(function () {}, {
    get() { web.push(name); throw Error('background Web access forbidden'); },
    apply() { web.push(name); throw Error('background Web access forbidden'); },
    construct() { web.push(name); throw Error('background Web access forbidden'); }
  });
  Object.assign(h.f.context, { CurrentSite: site,
    AppConstants: { get BASE_URL() { return site.baseUrl; }, HAS_ACTIVE_SITE: true },
    webview: forbidden('webview'), Web: forbidden('Web'), fetch: forbidden('fetch'),
    FileLogger: { isVerbose: () => true }, Log: { i: message => logs.push(message) } });
  const load = path => {
    const code = readEts(path);
    const names = [...code.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(h.f.context, h.f.run(`(() => { ${code
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')}
      return { ${names.join(', ')} }; })()`));
  };
  for (const path of ['services/web/CookieProbe', 'common/utils/NameCollator',
    'services/auth/SessionVerdict', 'services/auth/AuthService', 'services/network/DiscourseErrors',
    'services/network/NativeRcpClient',
    'services/session/NativeForumSession', 'services/session/SessionEventBus',
    'services/session/NativeAccountContext', 'services/network/NativeAccountReadRoute',
    'services/network/ArkWebNetworkBridge', 'models/Draft', 'services/draft/DraftService',
    'services/credit/LdcCreditSession', 'services/credit/NativeCreditAccess']) load(path);
  const Context = h.f.context.NativeAccountContext, Bus = h.f.context.SessionEventBus;
  const Vault = h.f.run('NativeCredentialVault'), bridge = new h.f.context.ArkWebNetworkBridge();
  const forumVault = id => new Vault('forum', String(id));
  const config = { user: { id: 104, username: 'alice' } };
  const normalReply = request => {
    if (request.url === origin + '/session/current.json') return json({ current_user: config.user });
    if (request.url === origin + '/session/csrf.json') return json({ csrf: 'native-csrf' });
    if (request.url === origin + '/drafts.json') return json({ success: 'OK', draft_sequence: 1 });
    if (request.url === origin + '/drafts/topic_8.json') return json(request.method === 'GET'
      ? { draft: 'present', draft_sequence: 9 } : { success: 'OK' });
    if (request.url === origin + '/latest.json') return json({ topic_list: { topics: [] } });
    if (request.url === 'https://credit.linux.do/api/v1/oauth/user-info') return json(creditIdentity(config.user.username));
    throw Error('unconfigured native fixture request');
  };
  config.reply = normalReply;
  h.control.reply = request => config.reply(request);
  let release, activeClient;
  const verifyForum = async (user = config.user, credential) => {
    config.user = user;
    if (credential) await forumVault(user.id).save(JSON.stringify(credential));
    const epoch = site.epoch, version = Bus.getCurrentVersion();
    const session = new h.f.context.NativeForumSession(() => h.control.dns,
      () => site.isLinuxDo && epoch === site.epoch && version === Bus.getCurrentVersion(),
      (...args) => challenges.push(args), undefined,
      listener => { h.invalidations.add(listener); return () => h.invalidations.delete(listener); });
    sessions.push(session);
    const ready = await session.restore(String(user.id));
    assert.equal(ready.state, 'ready');
    const authority = session.verifiedAuthority(ready.client);
    assert.equal(authority.owns(), true);
    bridge.setNativeAccountReads(ready.client); activeClient = ready.client;
    release?.(); release = Context.publish(ready.user.id, ready.user.username, authority.owns);
    authority.subscribeRevoked(release);
    return ready;
  };
  t.after(() => { for (const access of accesses) access.dispose();
    for (const session of sessions) session.dispose(); release?.();
    assert.deepEqual(web, []); assert.ok(h.closed.every(Boolean)); });
  await forumVault('104').save(savedForum);
  await verifyForum();
  const makeCreditAccess = () => {
    const access = new h.f.context.NativeCreditAccess(() => h.control.dns, () => true);
    accesses.push(access); return access;
  };
  return { ...h, logs, web, challenges, site, config, normalReply, bridge, Context, Bus,
    forumVault, verifyForum, makeCreditAccess, get client() { return activeClient; },
    service: new h.f.context.DraftService(bridge) };
}

const bindBob = async h => {
  h.Bus.notifySessionChanged();
  return h.verifyForum({ id: 105, username: 'bob' },
    { mode: 'cookie', authToken: 'forum-B', sessionCookie: 'session-B' });
};
const requests = (h, start) => h.wire.slice(start).map(row => [row.method, row.url, row.body]);
const mutations = h => h.wire.filter(row => row.method !== 'GET');

// Old convertEnvelope privacy case -> actual RCP response conversion and bridge
// consumer; raw validation data survives for the caller, never in verbose logs.
test('native bridge preserves validation data without logging private paths, headers, credentials or response', async t => {
  const h = await fixture(t), start = h.wire.length;
  const response = '{"errors":["PRIVATE_BODY"]}';
  h.config.reply = request => request.url.endsWith('/session/csrf.json') ? h.normalReply(request)
    : { ...json({}, 422, { 'content-type': 'application/json; field=HEADER_SECRET',
      'x-csrf-token': 'CSRF_SECRET' }), body: new TextEncoder().encode(response).buffer };
  const result = await h.bridge.putForm('/u/PRIVATE_USER.json?q=SEARCH_SECRET', 'private=REQUEST_SECRET');
  assert.equal(result.statusCode, 422, JSON.stringify(result));
  assert.equal(result.success, false); assert.equal(result.data, response);
  assert.deepEqual(requests(h, start), [
    ['GET', origin + '/session/csrf.json', undefined],
    ['PUT', origin + '/u/PRIVATE_USER.json?q=SEARCH_SECRET', 'private=REQUEST_SECRET']
  ]);
  assert.doesNotMatch(h.logs.join('\n'), /SECRET|PRIVATE|forum-A|session-A/);
  // Exercise the production failure logger as well, rather than requiring an
  // obsolete per-response log line that the native transport no longer emits.
  h.bridge.setNativeAccountReads(undefined);
  assert.equal((await h.bridge.putForm('/u/PRIVATE_USER.json?q=SEARCH_SECRET', 'PRIVATE_BODY')).error.failureKind, 'host_not_ready');
  assert.match(h.logs.join('\n'), /native client is not ready/);
  assert.doesNotMatch(h.logs.join('\n'), /SECRET|PRIVATE|forum-A|session-A/);
  assert.equal(h.wire.length, start + 2);
});

// Old queued-write session fence -> unready writes fail immediately (no queue),
// and an active write awaiting native CSRF cannot borrow the next account.
test('unready or CSRF-pending draft writes never queue or dispatch using a replacement session', async t => {
  for (const stage of ['unbound', 'csrf']) {
    const h = await fixture(t), held = deferred(), start = h.wire.length, dnsStart = h.lookups.length;
    if (stage === 'unbound') h.bridge.setNativeAccountReads(undefined);
    else h.config.reply = request => request.url.endsWith('/session/csrf.json') ? held.promise : h.normalReply(request);
    const saving = h.bridge.postForm('/drafts.json', saveBody);
    await flush();
    assert.deepEqual(requests(h, start), stage === 'unbound' ? [] : [['GET', origin + '/session/csrf.json', undefined]]);
    if (stage === 'unbound') {
      assert.equal((await saving).error.failureKind, 'host_not_ready');
      assert.equal(h.lookups.length, dnsStart);
    }
    await bindBob(h);
    held.resolve(json({ csrf: 'only-for-A' }));
    const result = await saving;
    if (stage === 'csrf') localAbort(result);
    else assert.equal(result.error.failureKind, 'host_not_ready');
    await flush();
    assert.deepEqual(mutations(h), [], 'A intent must not queue or be resent with B credentials');
    assert.equal(h.wire.length, start + (stage === 'csrf' ? 2 : 1), 'only the initial CSRF, if any, and explicit B verification');
    assert.equal(await h.forumVault('104').load(), savedForum);
    assert.equal(JSON.parse(await h.forumVault('105').load()).authToken, 'forum-B');
  }
});

// Both original GET-before-DELETE ownership cases remain separate tests. The
// service, bridge and native client all run; the held read is an SDK response.
for (const boundary of ['site', 'session']) {
  test(`server-state draft cleanup aborts across ${boundary} change between native GET and DELETE`, async t => {
    const h = await fixture(t), held = deferred(), start = h.wire.length;
    h.config.reply = request => request.url.endsWith('/drafts/topic_8.json') && request.method === 'GET'
      ? held.promise : h.normalReply(request);
    const deleting = h.service.deleteDraftByServerState('topic_8');
    await flush();
    assert.deepEqual(requests(h, start), [['GET', origin + '/drafts/topic_8.json', undefined]]);
    assert.equal(h.wire.at(-1).headers.Referer, origin + '/my/activity/drafts');
    if (boundary === 'site') {
      h.site.epoch++; h.site.baseUrl = 'https://forum-b.test'; h.site.isLinuxDo = false;
      assert.equal(h.Context.get(), undefined);
    } else await bindBob(h);
    held.resolve(json({ draft: '{"reply":"old-account-draft"}', draft_sequence: 0 }, 200,
      { 'set-cookie': '_t=late-old-owner; Path=/; Secure' }));
    localAbort(await deleting);
    await flush();
    assert.deepEqual(mutations(h), [], 'late old-owner GET must not even start DELETE CSRF under the next owner');
    assert.deepEqual(requests(h, start), boundary === 'site'
      ? [['GET', origin + '/drafts/topic_8.json', undefined]]
      : [['GET', origin + '/drafts/topic_8.json', undefined], ['GET', origin + '/session/current.json', undefined]]);
    assert.equal(await h.forumVault('104').load(), savedForum, 'stale cookies cannot replace the old partition');
    if (boundary === 'session') assert.equal(JSON.parse(await h.forumVault('105').load()).authToken, 'forum-B');
  });
}

// Old same-owner queued success -> ready explicit writes are usable once, never
// replayed; cleanup reads the authoritative sequence before DELETE (including 0).
test('same-owner explicit native writes and GET-before-DELETE cleanup work once, while rebinding fences old generations', async t => {
  const h = await fixture(t), start = h.wire.length;
  assert.equal((await h.bridge.postForm('/drafts.json', saveBody)).success, true);
  assert.deepEqual(requests(h, start), [
    ['GET', origin + '/session/csrf.json', undefined], ['POST', origin + '/drafts.json', saveBody]
  ]);
  for (const sequence of [0, 9]) {
    const before = h.wire.length;
    h.config.reply = request => request.url.endsWith('/drafts/topic_8.json') && request.method === 'GET'
      ? json({ draft: 'present', draft_sequence: sequence }) : h.normalReply(request);
    assert.equal((await h.service.deleteDraftByServerState('topic_8')).data, true);
    assert.deepEqual(requests(h, before), [
      ['GET', origin + '/drafts/topic_8.json', undefined], ['GET', origin + '/session/csrf.json', undefined],
      ['DELETE', origin + '/drafts/topic_8.json', `draft_key=topic_8&sequence=${sequence}`]
    ]);
    assert.equal(h.wire.at(-1).headers.Referer, origin + '/my/activity/drafts');
  }
  for (const status of [200, 503]) {
    const before = h.wire.length;
    h.config.reply = () => json({ draft: null, draft_sequence: 9 }, status);
    const result = await h.service.deleteDraftByServerState('topic_8');
    assert.equal(result.success, status === 200);
    if (status === 200) assert.equal(result.data, false);
    assert.deepEqual(requests(h, before), [['GET', origin + '/drafts/topic_8.json', undefined]]);
  }
  for (const row of h.wire.slice(start)) {
    assert.equal(row.headers.Cookie, '_t=forum-A; _forum_session=session-A');
    assert.equal(row.configuration.transfer.autoRedirect, false);
    assert.equal(row.configuration.security.remoteValidation, 'system');
    assert.equal(row.headers['User-Agent'], undefined);
    if (row.method !== 'GET') {
      assert.equal(row.headers.Origin, origin); assert.equal(row.headers['X-CSRF-Token'], 'native-csrf');
      assert.equal(row.headers['Content-Type'], 'application/x-www-form-urlencoded');
    }
  }
  // Keep the same real session alive to exercise the bridge's independent
  // generation guard, including A -> unbound -> A, not only native owns().
  for (const transition of ['same-object-rebind', 'ABA']) {
    const held = deferred(), before = h.wire.length;
    h.config.reply = () => held.promise;
    const pending = h.bridge.getJson('/latest.json'); await flush();
    assert.equal(h.wire.length, before + 1);
    if (transition === 'ABA') h.bridge.setNativeAccountReads(undefined);
    h.bridge.setNativeAccountReads(h.client);
    held.resolve(json({ private: 'old-generation' }));
    localAbort(await pending); await flush(); assert.equal(h.wire.length, before + 1);
  }
  assert.equal(h.lookups.length, h.wire.length, 'each explicit request retains the strict configured DNS boundary');
});

// Old challenge detector stub -> real native header/body classification must
// reject a stale session before conversion, with a current positive control.
test('an old native response cannot emit a challenge or private data for the new session', async t => {
  const h = await fixture(t), held = deferred(), start = h.wire.length;
  h.config.reply = request => request.url.endsWith('/latest.json') ? held.promise : h.normalReply(request);
  const read = h.bridge.getJson('/latest.json'); await flush();
  assert.equal(h.wire.length, start + 1);
  await bindBob(h);
  held.resolve(json({ private: 'PRIVATE_OLD_ACCOUNT' }, 403, { 'cf-mitigated': 'challenge' }));
  localAbort(await read); assert.deepEqual(h.challenges, []);
  h.config.reply = () => json({ private: 'PRIVATE_NEW_ACCOUNT' }, 403, { 'cf-mitigated': 'challenge' });
  const current = await h.bridge.getJson('/latest.json');
  assert.equal(current.error.requiresChallenge, true); assert.equal(current.data, undefined);
  assert.deepEqual(h.challenges, [[403, 'required']]);
  assert.equal(h.wire.length, start + 3, 'old read, explicit B verification, explicit current read only');
  assert.doesNotMatch(h.logs.join('\n'), /PRIVATE|forum-A|forum-B|session-A|session-B/);
});

// Old site-crossing queued intent -> zero-I/O fail-now while unbound, or abort
// while CSRF is in flight; returning to the old site never replays the write.
test('unready or CSRF-pending native draft intent cannot cross a site change or replay on return', async t => {
  for (const stage of ['unbound', 'csrf']) {
    const h = await fixture(t), held = deferred(), start = h.wire.length, dnsStart = h.lookups.length;
    if (stage === 'unbound') h.bridge.setNativeAccountReads(undefined);
    else h.config.reply = request => request.url.endsWith('/session/csrf.json') ? held.promise : h.normalReply(request);
    const saving = h.bridge.postForm('/drafts.json', saveBody); await flush();
    assert.equal(h.wire.length, start + (stage === 'csrf' ? 1 : 0));
    if (stage === 'unbound') { assert.equal((await saving).error.failureKind, 'host_not_ready'); assert.equal(h.lookups.length, dnsStart); }
    h.site.epoch++; h.site.baseUrl = 'https://forum-b.test'; h.site.isLinuxDo = false;
    assert.equal(h.Context.get(), undefined);
    held.resolve(json({ csrf: 'old-site-csrf' }));
    const result = await saving;
    if (stage === 'csrf') localAbort(result); else assert.equal(result.error.failureKind, 'host_not_ready');
    localAbort(await h.bridge.postForm('/drafts.json', saveBody));
    assert.deepEqual(mutations(h), []);
    h.site.epoch++; h.site.baseUrl = origin; h.site.isLinuxDo = true;
    h.config.reply = h.normalReply; await h.verifyForum(); await flush();
    assert.equal(h.wire.length, start + (stage === 'csrf' ? 2 : 1));
    assert.deepEqual(mutations(h), [], 'neither a new binding nor a same-site ABA may replay old intent');
    assert.equal(await h.forumVault('104').load(), savedForum);
  }
});

// Legacy forum-independent Credit authority is deliberately reversed. Cookies
// stay separate, but every Credit read requires the current verified forum grant.
// Real nonterminal/terminal rejection also exercises the protected-vault split.
test('native Credit credentials remain separate but cannot outlive a forum session or rejected grant', async t => {
  for (const boundary of ['session', 200, 403, 503, 401, 404]) {
    const h = await fixture(t), access = h.makeCreditAccess(), held = deferred();
    await h.vault('104').save('{"sessionId":"credit-A"}');
    assert.equal((await access.restore()).state, 'ready');
    const start = h.wire.length;
    h.config.reply = request => request.url.startsWith('https://credit.linux.do/') ? held.promise : h.normalReply(request);
    const read = access.getCreditSession(); await flush();
    assert.equal(h.wire.length, start + 1);
    assert.equal(h.wire.at(-1).headers.Cookie, 'linux_do_credit_session_id=credit-A');
    assert.equal(h.wire.at(-1).headers['X-CSRF-Token'], undefined);
    if (boundary === 'session') await bindBob(h);
    else {
      h.config.reply = () => json({ error_type: 'not_logged_in', private: 'PRIVATE_REJECTION' }, boundary,
        { 'Discourse-Logged-Out': '1', 'Set-Cookie': ['_t=; Path=/; Max-Age=0', '_forum_session=; Path=/; Max-Age=0'] });
      const rejected = await h.bridge.getJson('/session/current.json');
      assert.equal(rejected.success, false); assert.equal(rejected.statusCode, boundary, JSON.stringify(rejected));
      assert.equal(rejected.error.failureKind, 'session_expired');
      assert.equal(h.Context.get(), undefined);
      assert.equal(await h.forumVault('104').load(), [401, 404].includes(boundary) ? undefined : savedForum);
    }
    const prompt = await Promise.race([read, flush().then(() => 'still-pending')]);
    assert.notEqual(prompt, 'still-pending', 'forum revocation must release held Credit I/O immediately');
    localAbort(prompt); assert.equal(access.isReady(), false);
    const stopped = h.wire.length, dnsStopped = h.lookups.length;
    localAbort(await access.getCreditSession());
    assert.equal(h.wire.length, stopped); assert.equal(h.lookups.length, dnsStopped);
    held.resolve(json(creditIdentity('alice'), 200,
      { 'set-cookie': 'linux_do_credit_session_id=late-A; Path=/; Secure' }));
    await flush();
    assert.equal(await h.vault('104').load(), '{"sessionId":"credit-A"}');
    assert.equal(h.wire.length, start + 2, 'only held Credit read plus explicit forum verification/rejection');
    if (boundary === 'session') {
      await h.vault('105').save('{"sessionId":"credit-B"}');
      h.config.reply = h.normalReply;
      assert.equal((await access.restore()).state, 'ready');
      const current = await access.getCreditSession();
      assert.equal(JSON.parse(current.data).data.username, 'bob');
      assert.equal(h.wire.at(-1).headers.Cookie, 'linux_do_credit_session_id=credit-B');
      assert.equal(h.wire.at(-1).headers['X-CSRF-Token'], undefined);
      assert.equal(JSON.parse(await h.forumVault('105').load()).authToken, 'forum-B');
      assert.equal(await h.vault('105').load(), '{"sessionId":"credit-B"}');
    }
    assert.doesNotMatch(h.logs.join('\n'), /PRIVATE|forum-A|forum-B|credit-A|credit-B|late-A/);
  }
});
