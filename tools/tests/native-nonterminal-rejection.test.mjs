import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, cookie, apiKey, expired, json, binary, mediaUrl, clientId, channels,
  deferred, tick, atWire } from './helpers/native-nonterminal-network.mjs';

const rejection = (status = 403, deletes = true, body = {}) => json(body, status,
  { 'Discourse-Logged-Out': '1', ...(deletes ? { 'Set-Cookie': expired } : {}) });
const localAbort = result => {
  assert.equal(result.success, false);
  assert.equal(result.error?.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
};
const stored = h => h.vault.load(); // Real vault queue drains prior onCookieChange writes before reading Asset.

// Removing the production nonterminal persistence fence must fail these vault
// assertions, even if authority listeners still report correct revocation.
for (const status of [200, 403, 503]) for (const source of ['json', 'write', 'csrf', 'bus-bootstrap', 'bus-poll', 'media']) {
  for (const deletes of [false, true]) {
    test(`${status} rejection via ${source}, expired Set-Cookie=${deletes}: preserve protected credential but revoke client`, async t => {
      const h = await fixture(t), before = await stored(h);
      let revoked = 0;
      h.authority.subscribeRevoked(() => revoked++);
      const port = h.client.createMessageBusPort(42);
      if (source === 'bus-poll') assert.equal((await port.readConfig()).success, true);
      const start = h.wire.length, assets = h.assetOps.length;
      h.control.reply = request => request.url.endsWith('/session/csrf.json') && source !== 'csrf'
        ? h.normalReply(request) : rejection(status, deletes);
      const result = source === 'media' ? await h.client.readMedia(mediaUrl, 'file', h.sink()) :
        source === 'bus-bootstrap' ? await port.readConfig() :
        source === 'bus-poll' ? await port.poll(clientId, 1, channels) :
        source === 'csrf' || source === 'write' ? await h.client.postJson('/posts.json', '{"raw":"once"}') :
        await h.client.getJson('/session/current.json');
      assert.equal(result.success, false);
      assert.equal(result.statusCode, status);
      assert.equal(result.loggedOutByServer, true);
      assert.equal(result.error?.failureKind, 'session_expired');
      assert.equal(h.authority.owns(), false);
      assert.equal(revoked, 1);
      assert.equal(await stored(h), before, 'nonterminal rejection must not erase or replace the protected credential');
      assert.equal(h.assetOps.length, assets, 'rejection must not enqueue even an empty durable credential');
      assert.equal(h.wire.length - start, source === 'write' ? 2 : 1, 'no automatic retry or replay');
      const stopped = h.wire.length;
      localAbort(await h.client.getJson('/latest.json'));
      localAbort(await h.client.postForm('/posts.json', 'raw=must-not-send'));
      localAbort(await h.client.readMedia(mediaUrl, 'file', h.sink()));
      localAbort(await port.readConfig());
      localAbort(await port.poll(clientId, 2, channels));
      localAbort(await h.client.createMessageBusPort(42).readConfig());
      await tick();
      assert.equal(h.wire.length, stopped, 'retained vault credential must not revive a rejected client');
      assert.deepEqual(h.storageErrors, []);
    });
  }
}

test('403 revocation closes hung media/bus immediately, fences late JSON/write results, and blocks subscriber reentry', async t => {
  const h = await fixture(t), port = h.client.createMessageBusPort(42);
  assert.equal((await port.readConfig()).success, true);
  const held = { media: deferred(), bus: deferred(), read: deferred(), write: deferred() };
  h.control.reply = request => request.destination ? held.media.promise :
    request.url.includes('/message-bus/') ? held.bus.promise :
    request.url.endsWith('/slow.json') ? held.read.promise :
    request.url.endsWith('/posts.json') ? held.write.promise : h.normalReply(request);
  const sink = h.sink();
  const pending = { media: h.client.readMedia(mediaUrl, 'file', sink), bus: port.poll(clientId, 1, channels),
    read: h.client.getJson('/slow.json'), write: h.client.postJson('/posts.json', '{"raw":"one write"}') };
  await atWire(h, '/posts.json');
  const mediaWire = await atWire(h, '/uploads/short-url/movie.mp4');
  const busWire = await atWire(h, '/poll');
  const reentry = [];
  h.authority.subscribeRevoked(() => {
    reentry.push(h.client.getJson('/reentrant.json'), h.client.postForm('/posts.json', 'raw=no'),
      h.client.readMedia(mediaUrl, 'file', h.sink()), h.client.createMessageBusPort(42).readConfig());
  });
  h.control.reply = () => rejection();
  const count = h.wire.length;
  assert.equal((await h.client.getJson('/session/current.json')).statusCode, 403);
  assert.equal(mediaWire.handle.closed, 1, 'revocation closes SDK binary handle before returning');
  assert.equal(busWire.handle.closed, 1, 'revocation closes SDK poll handle before returning');
  for (const key of ['media', 'bus']) {
    const prompt = await Promise.race([pending[key], tick().then(() => 'still-pending')]);
    assert.notEqual(prompt, 'still-pending', `${key} must cancel without waiting for SDK completion`);
    localAbort(prompt);
  }
  for (const result of await Promise.all(reentry)) localAbort(result);
  const provisional = structuredClone(sink.attempts);
  held.media.resolve(binary());
  held.bus.resolve(json([{ data: 'stale' }]));
  held.read.resolve(json({ stale: true }, 200, { 'Set-Cookie': '_t=late; Path=/' }));
  held.write.resolve(json({ id: 999 }));
  localAbort(await pending.read);
  localAbort(await pending.write);
  await tick();
  assert.deepEqual(sink.attempts, provisional, 'late binary bytes cannot be published to a revoked sink');
  assert.equal(await stored(h), JSON.stringify(cookie));
  assert.equal(h.wire.length, count + 1, 'no subscriber reentry dispatch, automatic retry, or write replay');
});

// The not_logged_in body must not silently upgrade a nonterminal header to
// permanent death in NativeForumSession's restore decision.
for (const status of [200, 403, 503]) for (const credential of [cookie, apiKey]) for (const body of [{}, { error_type: 'not_logged_in' }]) {
  test(`restore ${credential.mode} retains real vault on ${status} rejection with body=${JSON.stringify(body)}`, async t => {
    const h = await fixture(t, credential), before = await stored(h);
    h.control.reply = () => rejection(status, true, body);
    const start = h.wire.length;
    const result = await h.session.restore('42');
    assert.equal(result.state, 'unavailable', 'nonterminal rejection is uncertainty, not confirmed credential death');
    assert.equal(result.client, undefined);
    assert.equal(await stored(h), before);
    await tick();
    assert.equal(h.wire.length, start + 1, 'restore must not automatically retry');
  });
}

test('active API-key 403 preserves the vault without importing cookie revocation semantics', async t => {
  const h = await fixture(t, apiKey), before = await stored(h), start = h.wire.length;
  h.control.reply = () => rejection();
  const result = await h.client.getJson('/session/current.json');
  assert.equal(result.success, false);
  assert.equal(result.statusCode, 403);
  assert.equal(result.loggedOutByServer, true);
  assert.equal(await stored(h), before);
  assert.equal(h.authority.owns(), true, 'characterization: existing API-key authority contract is unchanged');
  await tick();
  assert.equal(h.wire.length, start + 1);
});

for (const status of [401, 404]) test(`terminal cookie ${status} rejection still clears the actual installed vault`, async t => {
  const h = await fixture(t);
  h.control.reply = () => rejection(status);
  const result = await h.client.getJson('/session/current.json');
  assert.equal(result.statusCode, status);
  assert.equal(result.loggedOutByServer, true);
  assert.equal(h.authority.owns(), false);
  assert.equal(await stored(h), undefined);
});

for (const status of [401, 404]) for (const credential of [cookie, apiKey]) {
  test(`terminal ${status} restore clears ${credential.mode} vault`, async t => {
    const h = await fixture(t, credential);
    h.control.reply = () => rejection(status);
    const result = await h.session.restore('42');
    assert.equal(result.state, 'expired');
    assert.equal(result.client, undefined);
    assert.equal(await stored(h), undefined);
  });
}

for (const credential of [cookie, apiKey]) {
  test(`confirmed logout clears ${credential.mode} vault and never replays the logout`, async t => {
    const h = await fixture(t, credential), start = h.wire.length;
    const result = await new h.context.AuthService(h.client).logout('alice');
    assert.equal(result.data, true);
    await h.session.logout('42');
    assert.equal(h.authority.owns(), false);
    assert.equal(await stored(h), undefined);
    localAbort(await h.client.getJson('/latest.json'));
    assert.deepEqual(h.wire.slice(start).map(row => row.method), credential.mode === 'cookie' ? ['GET', 'DELETE'] : ['DELETE']);
  });
}

test('unambiguous cookie removal without a rejection header still clears the installed vault', async t => {
  const h = await fixture(t);
  h.control.reply = () => json({}, 200, { 'Set-Cookie': expired });
  await h.client.getJson('/session/current.json');
  assert.equal(h.authority.owns(), false);
  assert.equal(await stored(h), undefined);
});

for (const kind of ['uncertain-403', 'uncertain-503', 'challenge']) {
  test(`${kind} alone preserves the real protected credential`, async t => {
    const h = await fixture(t), before = await stored(h), start = h.wire.length;
    h.control.reply = () => kind === 'challenge' ? json({}, 403,
      { 'cf-mitigated': 'challenge', 'Set-Cookie': expired, 'Discourse-Logged-Out': '1' }) :
      json({}, kind === 'uncertain-403' ? 403 : 503);
    assert.equal((await h.client.getJson('/session/current.json')).success, false);
    assert.equal(await stored(h), before);
    assert.equal(h.authority.owns(), true);
    assert.equal(h.wire.length, start + 1);
    assert.equal(h.challenges.length, kind === 'challenge' ? 1 : 0);
  });
}

test('valid CSRF cookie rotation still persists through the real vault and uses rotated credentials once', async t => {
  const h = await fixture(t);
  h.control.reply = request => request.url.endsWith('/session/csrf.json') ? json({ csrf: 'rotated-csrf' }, 200,
    { 'Set-Cookie': ['_t=account-B; Path=/; Secure', '_forum_session=session-B; Path=/; Secure'] }) : json({ id: 10 });
  const start = h.wire.length;
  assert.equal((await h.client.postJson('/posts.json', '{"raw":"one write"}')).success, true);
  assert.equal(await stored(h), JSON.stringify({ ...cookie, authToken: 'account-B', sessionCookie: 'session-B' }));
  assert.equal(h.authority.owns(), true);
  assert.deepEqual(h.wire.slice(start).map(row => row.method), ['GET', 'POST']);
  assert.equal(h.wire.at(-1).headers.Cookie, '_t=account-B; _forum_session=session-B');
  assert.equal(h.wire.at(-1).headers['X-CSRF-Token'], 'rotated-csrf');
});

for (const status of [200, 403, 404, 503]) {
  test(`HTTP ${status} revoked-subscriber replacement cannot clear or save over the replacement vault`, async t => {
    const h = await fixture(t);
    let replacement;
    h.authority.subscribeRevoked(() => {
      h.control.reply = h.normalReply;
      replacement = h.session.adoptVisibleLogin('42', '_t=replacement; _forum_session=replacement-session');
    });
    h.control.reply = () => rejection(status);
    await h.client.getJson('/session/current.json');
    const result = await replacement;
    assert.equal(result.state, 'ready');
    assert.equal(h.session.verifiedAuthority(result.client)?.owns(), true);
    assert.equal(await stored(h), JSON.stringify({ ...cookie, authToken: 'replacement', sessionCookie: 'replacement-session' }));
    assert.deepEqual(h.storageErrors, []);
  });
}

for (const transition of ['session', 'site', 'generation']) {
  test(`late terminal rejection after ${transition} change cannot touch the replacement vault`, async t => {
    const h = await fixture(t), held = deferred();
    h.control.reply = request => request.url.endsWith('/late.json') ? held.promise : h.normalReply(request);
    const pending = h.client.getJson('/late.json');
    await atWire(h, '/late.json');
    let session = h.session;
    if (transition === 'session') { h.session.dispose(); session = h.makeSession(); }
    if (transition === 'site') { h.state.site++; session = h.makeSession(); }
    const replacement = await session.adoptVisibleLogin('42', '_t=replacement; _forum_session=replacement-session');
    assert.equal(replacement.state, 'ready');
    held.resolve(rejection(404, true, { stale: true }));
    localAbort(await pending);
    assert.equal(await stored(h), JSON.stringify({ ...cookie, authToken: 'replacement', sessionCookie: 'replacement-session' }));
    assert.equal(session.verifiedAuthority(replacement.client)?.owns(), true);
  });
}
