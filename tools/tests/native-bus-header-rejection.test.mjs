import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDecoder, TextEncoder } from 'node:util';
import { uiFixture } from './helpers/arkui-vm.mjs';

const encode = value => new TextEncoder().encode(value).buffer;
const json = value => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: encode(JSON.stringify(value)) });
const bootstrap = external => ({ statusCode: 200, headers: { 'content-type': 'text/html' }, body: encode(
  '<meta name="shared_session_key" content="bus-only-key"><div id="data-preloaded" data-preloaded=\'' +
  JSON.stringify({ currentUser: JSON.stringify({ id: 42 }), siteSettings: JSON.stringify({
    long_polling_base_url: external ? 'https://bus.example.org/live/' : '/' }) }) + '\'></div>') });
const settled = promise => Promise.race([promise, new Promise(resolve => setImmediate(() => resolve('still-pending')))]);

// Only the RCP SDK and text-decoder ports are controlled. DoH is deliberately
// OFF; the real resolver still constructs/disposes and must never need an SDK.
function fixture(t, external = false) {
  const wire = [], handles = [], saved = [];
  const state = { current: true, reply: () => bootstrap(external) };
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const handle = { closed: 0, cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { this.closed++; }, fetch(request) {
        const requestConfiguration = request.configuration ?? sessionConfiguration;
        const row = { ...request, config: requestConfiguration, handle }; wire.push(row);
        return Promise.resolve(state.reply(row));
      } }; handles.push(handle); return handle;
    }
  };
  const f = uiFixture({ rcp, Uint8Array, ArrayBuffer,
    util: { TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) } } });
  for (const name of ['NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'DohResolver', 'ChallengeDetector',
    'DiscourseErrors', 'NativeRcpTransport', 'NativeRcpClient']) f.load('services/network/' + name);
  for (const name of ['services/content/html/HtmlLexer', 'services/message/ForumBootstrapParser',
    'services/network/NativeMessageBusRcpPort']) f.load(name);
  const Client = f.run('NativeRcpClient');
  const client = new Client({ mode: 'cookie', authToken: 'saved-token', sessionCookie: 'saved-session' },
    () => '', () => state.current, undefined, value => saved.push({ ...value }));
  t.after(() => client.dispose());
  return { client, port: client.createMessageBusPort(42), state, wire, handles, saved };
}

const channels = [{ name: '/notification/42', position: -1 }];
const id = '0123456789abcdef0123456789abcdef';

for (const stage of ['bootstrap', 'forum poll', 'external poll']) {
  for (const status of [0, 200, 401, 403, 404, 429, 503]) {
    test(`${stage} rejects from headers before a stalled body with ${status || 'unknown'} status`, async t => {
      const f = fixture(t, stage === 'external poll');
      if (stage !== 'bootstrap') assert.equal((await f.port.readConfig()).success, true);
      let finishBody;
      f.state.reply = row => {
        const events = row.config.tracing.httpEventsHandler;
        if (status) events.onStatusCodeReceive?.(status);
        events.onHeaderReceive?.({ 'Discourse-Logged-Out': ['1'], 'content-type': 'application/json',
          'set-cookie': '_t=must-not-be-adopted; Path=/; Secure' });
        return new Promise(resolve => { finishBody = resolve; });
      };
      const operation = stage === 'bootstrap' ? f.port.readConfig() : f.port.poll(id, 1, channels);
      const result = await settled(operation);
      assert.notEqual(result, 'still-pending', 'a received rejection must not wait for response-body completion');
      assert.equal(result.success, false); assert.equal(result.statusCode, status);
      assert.equal(result.loggedOutByServer, true); assert.equal(result.error.failureKind, 'session_expired');
      assert.ok(f.handles.at(-1).closed === 1 || f.handles.at(-1).cancelled >= 1, 'the obsolete request is stopped');
      assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2);
      assert.equal(f.client.captureAuthority().owns(), stage === 'external poll',
        'only forum response headers may directly revoke forum credential authority');
      assert.equal(f.saved.length, stage !== 'external poll' && [401, 404].includes(status) ? 1 : 0,
        'unknown status and external responses cannot erase the saved forum credential');
      if (f.saved.length) assert.equal(f.saved[0].authToken, undefined);
      finishBody(json([{ channel: '/notification/42', message_id: 9, data: { secret: 'late' } }]));
      assert.equal(await operation, result, 'late SDK body cannot replace the terminal outcome');
      assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2, 'no retry is sent');
    });
  }
}

test('ordinary response headers cannot publish config or revoke authority before a stalled body', async t => {
  const f = fixture(t);
  f.state.reply = row => {
    const events = row.config.tracing.httpEventsHandler;
    events.onStatusCodeReceive?.(200);
    events.onHeaderReceive?.({ 'content-type': 'text/html', 'discourse-logged-out': '0' });
    return new Promise(() => {});
  };
  const operation = f.port.readConfig();
  assert.equal(await settled(operation), 'still-pending');
  assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
  f.client.dispose(); assert.equal((await operation).success, false);
  assert.ok(f.handles[0].closed === 1 || f.handles[0].cancelled >= 1, 'the obsolete request is stopped'); assert.equal(f.wire.length, 1);
});

test('late rejection headers after owner loss cannot erase a saved forum credential', async t => {
  const f = fixture(t); let events;
  f.state.reply = row => { events = row.config.tracing.httpEventsHandler; return new Promise(() => {}); };
  const operation = f.port.readConfig(); assert.equal(await settled(operation), 'still-pending');
  f.state.current = false;
  events.onStatusCodeReceive?.(404); events.onHeaderReceive?.({ 'discourse-logged-out': '1' });
  assert.deepEqual(f.saved, []);
  f.port.cancel(); assert.equal((await operation).success, false);
  assert.deepEqual(f.saved, []); assert.ok(f.handles[0].closed === 1 || f.handles[0].cancelled >= 1, 'the obsolete request is stopped');
});

test('a rejection header received before status stays unknown and cannot guess a destructive verdict', async t => {
  const f = fixture(t);
  f.state.reply = row => {
    const events = row.config.tracing.httpEventsHandler;
    events.onHeaderReceive?.({ 'discourse-logged-out': '1' });
    events.onStatusCodeReceive?.(404);
    return new Promise(() => {});
  };
  const result = await settled(f.port.readConfig());
  assert.notEqual(result, 'still-pending');
  assert.equal(result.loggedOutByServer, true); assert.equal(result.statusCode, 0);
  assert.equal(f.client.captureAuthority().owns(), false); assert.deepEqual(f.saved, []);
  assert.ok(f.handles[0].closed === 1 || f.handles[0].cancelled >= 1, 'the obsolete request is stopped');
});

test('headers arriving after a completed successful read cannot revoke the same client or a new port', async t => {
  const f = fixture(t); let events;
  f.state.reply = row => { events = row.config.tracing.httpEventsHandler; return bootstrap(false); };
  assert.equal((await f.port.readConfig()).success, true);
  const laterPort = f.client.createMessageBusPort(42);
  events.onStatusCodeReceive?.(404); events.onHeaderReceive?.({ 'discourse-logged-out': '1' });
  assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
  assert.equal((await laterPort.readConfig()).success, true);
  assert.equal(f.wire.length, 2); assert.ok(f.handles.every(handle => handle.closed === 0));
});

// I1 RED-first: the redirect-only return must not bypass genuine forum rejection.
for (const stage of ['bootstrap', 'forum poll']) {
  test(`${stage} suspends authority on 302 logout headers before a stalled body`, async t => {
    const f = fixture(t);
    if (stage === 'forum poll') assert.equal((await f.port.readConfig()).success, true);
    const authority = f.client.captureAuthority(); let revoked = 0, finishBody, events;
    const unsubscribe = authority.subscribeRevoked(() => { revoked++; }); t.after(unsubscribe);
    f.state.reply = row => {
      events = row.config.tracing.httpEventsHandler;
      events.onStatusCodeReceive(302, row);
      events.onHeaderReceive({ 'discourse-logged-out': '1', location: '/login',
        'content-type': stage === 'bootstrap' ? 'text/html' : 'application/json',
        'set-cookie': ['_t=redirect-token; Path=/; Secure', '_forum_session=; Path=/; Max-Age=0'] }, row);
      return new Promise(resolve => { finishBody = resolve; });
    };
    const operation = stage === 'bootstrap' ? f.port.readConfig() : f.port.poll(id, 1, channels);
    const result = await settled(operation);
    assert.notEqual(result, 'still-pending', '302 rejection must settle without the SDK body');
    assert.deepEqual({ success: result.success, statusCode: result.statusCode,
      loggedOutByServer: result.loggedOutByServer, failureKind: result.error?.failureKind,
      authorityOwns: authority.owns(), revoked, saved: f.saved },
    { success: false, statusCode: 302, loggedOutByServer: true, failureKind: 'session_expired',
      authorityOwns: false, revoked: 1, saved: [] });
    assert.ok(!result.data, 'redirect data is never accepted');
    assert.ok(f.handles.at(-1).closed === 1 || f.handles.at(-1).cancelled >= 1, 'the obsolete request is stopped');
    assert.equal(f.wire.at(-1).config.transfer.autoRedirect, false);
    assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2);
    finishBody(json([{ channel: '/notification/42', message_id: 9, data: { secret: 'late' } }]));
    events.onStatusCodeReceive(404); events.onHeaderReceive({ 'discourse-logged-out': '1' });
    assert.equal(await operation, result);
    assert.equal(authority.owns(), false); assert.equal(revoked, 1); assert.deepEqual(f.saved, []);
    assert.equal((await f.client.getJson('/session/current.json')).error.failureKind, 'local_abort');
    assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2, 'no redirect follow, recovery or replay');
  });
}

for (const stage of ['bootstrap', 'forum poll']) {
  test(`${stage} ordinary 302 remains pending until body and cannot adopt redirect data or cookies`, async t => {
    const f = fixture(t);
    if (stage === 'forum poll') assert.equal((await f.port.readConfig()).success, true);
    const headers = { 'content-type': stage === 'bootstrap' ? 'text/html' : 'application/json',
      'discourse-logged-out': '0', location: 'https://outside.test/login',
      'set-cookie': ['_t=redirect-token; Path=/; Secure', '_forum_session=; Path=/; Max-Age=0'] };
    let finishBody;
    f.state.reply = row => {
      const events = row.config.tracing.httpEventsHandler;
      events.onStatusCodeReceive(302, row); events.onHeaderReceive(headers, row);
      return new Promise(resolve => { finishBody = resolve; });
    };
    const operation = stage === 'bootstrap' ? f.port.readConfig() : f.port.poll(id, 1, channels);
    assert.equal(await settled(operation), 'still-pending');
    assert.equal(f.handles.at(-1).closed, 0);
    assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
    finishBody({ statusCode: 302, headers, body: stage === 'bootstrap' ? bootstrap(false).body : json([]).body });
    const result = await operation;
    assert.equal(result.success, false); assert.equal(result.statusCode, 302);
    assert.equal(result.error.code, 'unexpected_response'); assert.equal(result.error.requiresChallenge, false);
    assert.notEqual(result.loggedOutByServer, true); assert.equal(result.error.failureKind, undefined);
    assert.equal(result.data, undefined);
    assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
    assert.equal(f.handles.at(-1).closed, 0); assert.equal(f.wire.at(-1).config.transfer.autoRedirect, false);
    assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2, 'ordinary redirect is not followed or retried');
    f.state.reply = () => json({ ok: true });
    assert.equal((await f.client.getJson('/session/current.json')).success, true);
    assert.equal(f.wire.at(-1).headers.Cookie, '_t=saved-token; _forum_session=saved-session');
  });
}

test('external poll 302 logout headers settle without directly revoking or changing forum credentials', async t => {
  const f = fixture(t, true);
  assert.equal((await f.port.readConfig()).success, true);
  let finishBody;
  f.state.reply = row => {
    const events = row.config.tracing.httpEventsHandler;
    events.onStatusCodeReceive(302, row);
    events.onHeaderReceive({ 'discourse-logged-out': '1', 'content-type': 'application/json',
      location: 'https://linux.do/login', 'set-cookie': '_t=; Path=/; Max-Age=0' }, row);
    return new Promise(resolve => { finishBody = resolve; });
  };
  const operation = f.port.poll(id, 1, channels), result = await settled(operation);
  assert.notEqual(result, 'still-pending');
  assert.equal(result.success, false); assert.equal(result.statusCode, 302);
  assert.equal(result.loggedOutByServer, true); assert.equal(result.error.failureKind, 'session_expired');
  assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
  assert.equal(f.wire[1].url, `https://bus.example.org/live/message-bus/${id}/poll`);
  assert.equal(f.wire[1].headers.Cookie, undefined); assert.equal(f.wire[1].headers['X-Shared-Session-Key'], 'bus-only-key');
  assert.equal(f.wire[1].config.transfer.autoRedirect, false); assert.ok(f.handles[1].closed === 1 || f.handles[1].cancelled >= 1, 'the obsolete request is stopped');
  finishBody(json([])); assert.equal(await operation, result);
  assert.equal(f.wire.length, 2); assert.deepEqual(f.saved, []);
});

// Additional characterization after the exact 302 RED/GREEN pair, not RED-first coverage.
for (const stage of ['bootstrap', 'forum poll', 'external poll']) {
  for (const status of [301, 303, 307, 308]) {
    test(`${stage} preserves ${status} logout rejection without waiting for a body or erasing backup`, async t => {
      const f = fixture(t, stage === 'external poll');
      if (stage !== 'bootstrap') assert.equal((await f.port.readConfig()).success, true);
      f.state.reply = row => {
        const events = row.config.tracing.httpEventsHandler;
        events.onStatusCodeReceive(status, row);
        events.onHeaderReceive({ 'discourse-logged-out': '1', 'content-type': 'application/json',
          location: '/login', 'set-cookie': '_t=redirect-token; Path=/; Secure' }, row);
        return new Promise(() => {});
      };
      const result = await settled(stage === 'bootstrap' ? f.port.readConfig() : f.port.poll(id, 1, channels));
      assert.notEqual(result, 'still-pending');
      assert.equal(result.success, false); assert.equal(result.statusCode, status);
      assert.equal(result.loggedOutByServer, true); assert.equal(result.error.failureKind, 'session_expired');
      assert.equal(result.data, undefined);
      assert.equal(f.client.captureAuthority().owns(), stage === 'external poll'); assert.deepEqual(f.saved, []);
      assert.ok(f.handles.at(-1).closed === 1 || f.handles.at(-1).cancelled >= 1, 'the obsolete request is stopped'); assert.equal(f.wire.at(-1).config.transfer.autoRedirect, false);
      assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2);
    });
  }
  for (const status of [302, 307]) {
    test(`${stage} challenge takes precedence over ${status} logout headers with a stalled body`, async t => {
      const f = fixture(t, stage === 'external poll');
      if (stage !== 'bootstrap') assert.equal((await f.port.readConfig()).success, true);
      let finishBody;
      f.state.reply = row => {
        const events = row.config.tracing.httpEventsHandler;
        events.onStatusCodeReceive(status, row);
        events.onHeaderReceive({ 'cf-mitigated': 'challenge', 'discourse-logged-out': '1',
          'content-type': 'text/html', location: '/login', 'set-cookie': '_t=; Path=/; Max-Age=0' }, row);
        return new Promise(resolve => { finishBody = resolve; });
      };
      const operation = stage === 'bootstrap' ? f.port.readConfig() : f.port.poll(id, 1, channels);
      const result = await settled(operation);
      assert.notEqual(result, 'still-pending');
      assert.equal(result.success, false); assert.equal(result.statusCode, status);
      assert.equal(result.challengeState, 'required'); assert.equal(result.error.code, 'challenge_required');
      assert.equal(result.error.requiresChallenge, true); assert.equal(result.error.failureKind, undefined);
      assert.equal(result.loggedOutByServer, undefined); assert.equal(result.data, undefined);
      assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
      assert.ok(f.handles.at(-1).closed === 1 || f.handles.at(-1).cancelled >= 1, 'the obsolete request is stopped'); assert.equal(f.wire.length, stage === 'bootstrap' ? 1 : 2);
      finishBody(json({ error_type: 'not_logged_in' })); assert.equal(await operation, result);
      assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
    });
  }
}

for (const method of ['GET', 'cookie write preflight']) {
  for (const loggedOut of [false, true]) {
    test(`${method} ${loggedOut ? 'logout' : 'ordinary'} 302 still waits for body and never accepts redirect data or cookies`, async t => {
      const f = fixture(t);
      const headers = { 'content-type': 'application/json', 'discourse-logged-out': loggedOut ? '1' : '0',
        location: '/login', 'set-cookie': ['_t=redirect-token; Path=/; Secure', '_forum_session=; Path=/; Max-Age=0'] };
      let finishBody;
      f.state.reply = row => {
        const events = row.config.tracing.httpEventsHandler;
        events.onStatusCodeReceive(302, row); events.onHeaderReceive(headers, row);
        return new Promise(resolve => { finishBody = resolve; });
      };
      const operation = method === 'GET' ? f.client.getJson('/latest.json') : f.client.postJson('/posts.json', '{"raw":"once"}');
      assert.equal(await settled(operation), 'still-pending', 'only bus requests opt into header completion');
      assert.equal(f.client.captureAuthority().owns(), true); assert.deepEqual(f.saved, []);
      finishBody({ statusCode: 302, headers, body: json({ csrf: 'redirect-must-not-authorize-write', secret: 'discard' }).body });
      const result = await operation;
      assert.equal(result.success, false); assert.equal(result.statusCode, 302); assert.equal(result.data, undefined);
      assert.equal(result.loggedOutByServer === true, loggedOut);
      assert.equal(result.error.failureKind, loggedOut ? 'session_expired' : method === 'GET' ? undefined : 'csrf_unavailable');
      assert.equal(f.client.captureAuthority().owns(), !loggedOut); assert.deepEqual(f.saved, []);
      assert.equal(f.wire.length, 1, 'no redirect follow, CSRF-authorized write or automatic retry');
      assert.equal(f.wire[0].method, 'GET');
      assert.equal(f.wire[0].url, method === 'GET' ? 'https://linux.do/latest.json' : 'https://linux.do/session/csrf.json');
      assert.equal(f.wire[0].config.transfer.autoRedirect, false);
      assert.equal(f.wire[0].config.security.remoteValidation, 'system');
      assert.equal(f.wire[0].config.proxy, 'no-proxy'); assert.equal(f.wire[0].config.dns, undefined);
      assert.equal(f.handles[0].closed, loggedOut ? 1 : 0, 'only explicit loss of authority retires the pooled client');
      f.state.reply = () => json({ ok: true });
      const next = await f.client.getJson('/session/current.json');
      assert.equal(next.success, !loggedOut);
      assert.equal(f.wire.length, loggedOut ? 1 : 2);
      if (!loggedOut) assert.equal(f.wire[1].headers.Cookie, '_t=saved-token; _forum_session=saved-session');
    });
  }
}
