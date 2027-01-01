import assert from 'node:assert/strict';
import test from 'node:test';
import { TextEncoder, TextDecoder } from 'node:util';
import { uiFixture } from './helpers/arkui-vm.mjs';

const strict = { endpoint: 'https://dns.test/dns-query' };
const json = (value, status = 200, headers = {}) => ({ statusCode: status,
  headers: { 'content-type': 'application/json', ...headers }, body: new TextEncoder().encode(JSON.stringify(value)).buffer });
const cookie = { mode: 'cookie', authToken: 'account-token', sessionCookie: 'session-token' };
const api = { mode: 'user-api-key', key: 'explicit-key', clientId: 'registered-client' };

function fixture(credential = cookie) {
  const wire = [], lookups = [], reports = [], saved = [];
  const invalidations = new Set();
  const config = { dns: strict, addresses: ['192.0.2.42', '2001:db8::1'], owns: true,
    reply: request => request.url.endsWith('/session/csrf.json') ? json({ csrf: 'csrf-token' }) : json({ ok: true }) };
  class DohResolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); await config.dnsWait; return config.addresses; }
    cancelPending() { config.disposed = true; }
    dispose() { config.disposed = true; }
  }
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    MultipartForm: class { constructor(fields) { this.fields = fields; } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const handle = { closed: 0, cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { this.closed++; }, async fetch(request) {
        const requestConfiguration = request.configuration ?? sessionConfiguration;
        const row = { ...request, config: requestConfiguration, handle };
        wire.push(row);
        return config.reply(row);
      } };
      return handle;
    }
  };
  const f = uiFixture({ rcp, DohResolver, Uint8Array, ArrayBuffer, util: {
    Type: { BASIC: 'basic' },
    Base64Helper: class { decodeSync(value) { return Uint8Array.from(Buffer.from(value, 'base64')); } },
    TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } },
    TextDecoder: { create: () => ({ decodeToString: input => new TextDecoder().decode(input) }) }
  } });
  for (const name of ['NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeRcpClient']) f.load('services/network/' + name);
  const Client = f.run('NativeRcpClient');
  const client = new Client(credential, () => config.dns, () => config.owns,
    (status, state) => reports.push([status, state]), value => saved.push({ ...value }),
    listener => { invalidations.add(listener); return () => invalidations.delete(listener); });
  return { client, wire, lookups, reports, saved, config,
    invalidate() { for (const listener of invalidations) listener(); } };
}

test('cookie writes fetch CSRF then send a single HTTPS request with scoped credentials and strict DoH', async () => {
  const { client, wire, lookups } = fixture();
  const result = await client.postJson('/posts.json', '{"raw":"test"}', { referrer: 'https://linux.do/t/example/1' });
  assert.equal(result.success, true);
  assert.deepEqual(wire.map(row => [row.method, row.url]), [['GET', 'https://linux.do/session/csrf.json'],
    ['POST', 'https://linux.do/posts.json']]);
  for (const row of wire) {
    assert.equal(row.config.transfer.autoRedirect, false);
    assert.equal(row.config.proxy, 'no-proxy');
    assert.equal(row.config.security.remoteValidation, 'system');
    assert.equal(row.headers.Cookie, '_t=account-token; _forum_session=session-token');
    assert.deepEqual(Array.from(row.config.dns.dnsRules('linux.do', 443)), ['192.0.2.42', '2001:db8::1']);
    assert.equal(row.config.dns.dnsRules('credit.linux.do', 443).length, 0);
    assert.equal(row.handle.closed, 0);
  }
  assert.equal(wire[1].headers['X-CSRF-Token'], 'csrf-token');
  assert.equal(wire[1].headers.Origin, 'https://linux.do');
  assert.equal(wire[1].headers.Referer, 'https://linux.do/t/example/1');
  assert.match(wire[1].headers['Content-Type'], /^application\/json/);
  assert.equal(wire[1].body, '{"raw":"test"}');
  assert.equal(lookups.length, 2);
});

test('User API Key uses Discourse headers without cookie or CSRF and preserves all write methods', async () => {
  const { client, wire } = fixture(api);
  for (const result of [await client.getJson('/session/current.json'), await client.postForm('/x', 'a=b'),
    await client.putJson('/x'), await client.putForm('/x', 'a=b'), await client.deleteForm('/x', 'a=b')]) {
    assert.equal(result.success, true);
  }
  assert.deepEqual(wire.map(row => row.method), ['GET', 'POST', 'PUT', 'PUT', 'DELETE']);
  assert.ok(wire.every(row => row.headers['User-Api-Key'] === api.key && row.headers['User-Api-Client-Id'] === api.clientId &&
    !('Cookie' in row.headers) && !('X-CSRF-Token' in row.headers)));
  assert.match(wire[3].headers['Content-Type'], /^application\/x-www-form-urlencoded/);
});

test('absolute paths, encoded traversal, cross-origin referrers and unsafe credentials never dispatch', async () => {
  const { client, wire, lookups } = fixture();
  for (const input of ['https://credit.linux.do/test', '//outside.test/x', '/%2f%2foutside.test', '/a/../b',
    '/%2e%2e/b', '/a\\@outside.test', '/a?value=%0a', '/a#fragment']) {
    assert.equal((await client.getJson(input)).error.failureKind, 'local_abort', input);
  }
  assert.equal((await client.postForm('/x', '', { referrer: 'https://linux.do.evil.test/' })).error.failureKind, 'local_abort');
  const bad = fixture({ ...cookie, authToken: 'a\r\nX-Injected: value' });
  assert.equal((await bad.client.getJson('/latest.json')).error.failureKind, 'local_abort');
  assert.equal(lookups.length + wire.length + bad.wire.length + bad.lookups.length, 0);
});

test('strict resolution fails closed; auto and off may use system DNS before any authenticated request', async () => {
  const { client, config, wire, lookups } = fixture(api);
  config.addresses = [];
  const denied = await client.getJson('/latest.json');
  assert.equal(denied.error.suggestNetworkSettings, true);
  assert.equal(wire.length, 0);
  config.dns = strict.endpoint;
  assert.equal((await client.getJson('/latest.json')).success, true);
  assert.equal(wire[0].config.dns, undefined);
  config.dns = '';
  assert.equal((await client.getJson('/latest.json')).success, true);
  assert.equal(wire[1].config.dns, undefined);
  assert.equal(lookups.length, 2);
});

test('redirects and uncertain write responses do not cause any replay', async () => {
  const { client, config, wire } = fixture(api);
  config.reply = () => json({}, 307, { location: 'https://outside.test/' });
  assert.equal((await client.postForm('/x', 'data')).statusCode, 307);
  config.reply = () => { throw Object.assign(new Error('could have been committed'), { code: 1007900028 }); };
  assert.equal((await client.postForm('/x', 'data')).error.failureKind, 'timeout');
  assert.deepEqual(wire.map(row => row.url), ['https://linux.do/x', 'https://linux.do/x']);
});

test('a rejected CSRF preflight reports a challenge but sends no write; silent probes never notify', async () => {
  const { client, config, wire, reports } = fixture();
  config.reply = () => json({}, 403, { 'cf-mitigated': 'challenge' });
  const blocked = await client.postForm('/x', 'data');
  assert.equal(blocked.error.requiresChallenge, true);
  assert.equal(wire.length, 1);
  assert.deepEqual(reports, [[403, 'required']]);
  await client.getJson('/latest.json', { notifyChallenge: false });
  assert.equal(reports.length, 1);
  config.reply = () => json({ error_type: 'not_logged_in' }, 403);
  const expired = await client.postForm('/x', 'data');
  assert.equal(expired.error.failureKind, 'session_expired');
  assert.equal(expired.notLoggedIn, true);
  assert.ok(wire.every(row => row.method === 'GET'));
});

test('stale owners cannot dispatch after resolving DNS, notify challenges, or update credentials', async () => {
  const { client, config, wire, reports, saved } = fixture();
  let release;
  config.dnsWait = new Promise(resolve => { release = resolve; });
  const queued = client.getJson('/latest.json');
  config.owns = false;
  release();
  assert.equal((await queued).error.failureKind, 'local_abort');
  assert.equal(wire.length, 0);
  config.owns = true;
  let respond, started;
  const begun = new Promise(resolve => { started = resolve; });
  config.reply = () => new Promise(resolve => { respond = resolve; started(); });
  const late = client.getJson('/latest.json');
  await begun;
  client.dispose();
  assert.equal(wire[0].handle.closed, 1);
  respond(json({}, 403, { 'cf-mitigated': 'challenge', 'set-cookie': ['_t=updated; Path=/; Secure'] }));
  assert.equal((await late).error.failureKind, 'local_abort');
  assert.equal(wire[0].handle.closed, 1);
  assert.equal(reports.length + saved.length, 0);
});

test('same-origin root cookie rotations apply before writing, ignoring unrelated or path-limited cookies', async () => {
  const { client, config, wire, saved } = fixture();
  config.reply = row => row.method === 'GET' ? json({ csrf: 'csrf-token' }, 200, { 'set-cookie': [
    '_t=rotated; Path=/; Secure; HttpOnly', '_forum_session=wrong; Path=/x',
    '_forum_session=outside; Domain=outside.test; Path=/', 'tracking=ignored; Path=/'
  ] }) : json({ ok: true });
  assert.equal((await client.postForm('/x', 'body')).success, true);
  assert.equal(wire[1].headers.Cookie, '_t=rotated; _forum_session=session-token');
  assert.deepEqual(saved, [{ ...cookie, authToken: 'rotated' }]);
});

test('rotating cookies during a CSRF preflight cannot send a mutation with mismatched credentials', async () => {
  const { client, config, wire, saved } = fixture();
  let reply, start;
  const started = new Promise(resolve => { start = resolve; });
  config.reply = request => request.url.endsWith('csrf.json') ? new Promise(resolve => { reply = resolve; start(); }) :
    json({}, 200, { 'set-cookie': ['_forum_session=new; Path=/; Secure'] });
  const write = client.postForm('/posts.json', 'body');
  await started;
  await client.getJson('/latest.json');
  reply(json({ csrf: 'for-old-session' }, 200, { 'set-cookie': ['_t=stale; Path=/; Secure'] }));
  assert.equal((await write).error.failureKind, 'local_abort');
  assert.deepEqual(wire.map(row => row.method), ['GET', 'GET']);
  assert.deepEqual(saved, [{ ...cookie, sessionCookie: 'new' }]);
});

test('request DNS policy changes do not let an in-progress operation switch modes', async () => {
  const { client, config, wire, reports } = fixture(api);
  let respond, start;
  const started = new Promise(resolve => { start = resolve; });
  config.reply = () => new Promise(resolve => { respond = resolve; start(); });
  const request = client.getJson('/latest.json');
  await started;
  config.dns = '';
  respond(json({}, 403, { 'cf-mitigated': 'challenge' }));
  assert.equal((await request).error.failureKind, 'local_abort');
  assert.equal(wire.length, 1);
  assert.deepEqual(reports, []);
});

test('server-proven logout clears the old cookie and an oversized body is rejected', async () => {
  const { client, config, wire, saved } = fixture();
  config.reply = () => json({}, 404, { 'discourse-logged-out': '1' });
  const result = await client.getJson('/session/current.json');
  assert.equal(result.loggedOutByServer, true);
  assert.equal(result.error.failureKind, 'session_expired');
  assert.deepEqual(saved, [{ mode: 'cookie', authToken: undefined, sessionCookie: undefined }]);
  assert.equal((await client.getJson('/session/current.json')).error.failureKind, 'local_abort');
  assert.equal(wire.length, 1);
  const second = fixture(api);
  second.config.reply = row => {
    assert.equal(row.config.tracing.httpEventsHandler.onDataReceive(new ArrayBuffer(5 * 1024 * 1024 + 1)), 0);
    return json({});
  };
  assert.match((await second.client.getJson('/x')).error.message, /过大/);
});

// These tests catch replacing native multipart with a string/JSON body, losing binary bytes or filename,
// dispatching unvalidated user input, replaying a failed upload, or accepting a stale upload result.
test('native upload preserves binary multipart fields and performs cookie CSRF before exactly one upload', async () => {
  const { client, wire } = fixture();
  const result = await client.uploadImage('AAH+/w==', '测试图片.png', 'image/png',
    { referrer: 'https://linux.do/t/example/42' });
  assert.equal(result.success, true);
  assert.deepEqual(wire.map(row => [row.method, row.url]), [['GET', 'https://linux.do/session/csrf.json'],
    ['POST', 'https://linux.do/uploads.json']]);
  const upload = wire[1];
  assert.equal(upload.headers['Content-Type'], undefined, 'RCP, not caller, must generate multipart boundary');
  assert.equal(upload.headers['X-CSRF-Token'], 'csrf-token');
  assert.equal(upload.headers.Cookie, '_t=account-token; _forum_session=session-token');
  assert.equal(upload.headers.Origin, 'https://linux.do');
  assert.equal(upload.headers.Referer, 'https://linux.do/t/example/42');
  assert.deepEqual(Object.keys(upload.body.fields).sort(), ['file', 'name', 'relativePath', 'type', 'upload_type']);
  const fields = upload.body.fields;
  assert.equal(fields.upload_type, 'composer');
  assert.equal(fields.relativePath, 'null');
  assert.equal(fields.name, '测试图片.png');
  assert.equal(fields.type, 'image/png');
  assert.equal(fields.file.remoteFileName, '测试图片.png');
  assert.equal(fields.file.contentType, 'image/png');
  assert.deepEqual(Array.from(new Uint8Array(fields.file.contentOrPath.content)), [0, 1, 254, 255]);
  assert.equal(upload.handle.closed, 0);
  assert.equal(upload.config.transfer.autoRedirect, false);
  assert.equal(upload.config.security.remoteValidation, 'system');
  assert.deepEqual(Array.from(upload.config.dns.dnsRules('linux.do', 443)), ['192.0.2.42', '2001:db8::1']);
});

test('invalid upload bytes, unsafe multipart metadata, or a cross-origin referrer cause zero network activity', async () => {
  const { client, wire, lookups } = fixture();
  for (const input of [
    ['', 'a.png', 'image/png'], ['AA', 'a.png', 'image/png'], ['A===', 'a.png', 'image/png'],
    ['AA==\n', 'a.png', 'image/png'], ['AA_=', 'a.png', 'image/png'],
    ['AA==', '', 'image/png'], ['AA==', '   ', 'image/png'], ['AA==', '../a.png', 'image/png'],
    ['AA==', 'a\\b.png', 'image/png'], ['AA==', 'a".png', 'image/png'],
    ['AA==', 'a\r\nX: x.png', 'image/png'], ['AA==', 'a'.repeat(256), 'image/png'],
    ['AA==', 'a.png', 'image/png\r\nX: x'], ['AA==', 'a.png', 'image/png;boundary=evil'],
    ['AA==', 'a.png', ''], ['AA==', 'a.png', 'not-a-mime']
  ]) {
    assert.equal((await client.uploadImage(...input)).error.failureKind, 'local_abort', JSON.stringify(input));
  }
  assert.equal((await client.uploadImage('AA==', 'a.png', 'image/png',
    { referrer: 'https://credit.linux.do/' })).error.failureKind, 'local_abort');
  assert.equal(wire.length + lookups.length, 0);
});

test('uploads use their binary 32 MiB limit rather than the JSON body limit', async () => {
  const { client, wire, lookups } = fixture(api);
  const bytes = Buffer.alloc(6 * 1024 * 1024, 90);
  assert.equal((await client.uploadImage(bytes.toString('base64'), 'large.bin', 'application/octet-stream')).success, true);
  assert.equal(wire.length, 1);
  const content = new Uint8Array(wire[0].body.fields.file.contentOrPath.content);
  assert.equal(content.byteLength, 6 * 1024 * 1024);
  assert.equal(content[0], 90);
  assert.equal(content.at(-1), 90);
  const rejected = fixture(api);
  const overLimit = Buffer.alloc(32 * 1024 * 1024 + 1).toString('base64');
  assert.equal((await rejected.client.uploadImage(overLimit, 'too-large.bin', 'application/octet-stream'))
    .error.failureKind, 'local_abort');
  assert.equal(rejected.wire.length + rejected.lookups.length, 0);
  assert.equal(lookups.length, 1);
});

test('User API Key upload has no cookie/CSRF and an uncertain upload outcome is never replayed', async () => {
  const { client, wire, config } = fixture(api);
  config.reply = () => { throw Object.assign(new Error('upload might be committed'), { code: 1007900028 }); };
  const result = await client.uploadImage('AA==', 'a.png', 'image/png');
  assert.equal(result.error.failureKind, 'timeout');
  assert.deepEqual(wire.map(row => [row.method, row.url]), [['POST', 'https://linux.do/uploads.json']]);
  assert.equal(wire[0].headers['User-Api-Key'], 'explicit-key');
  assert.equal(wire[0].headers.Cookie, undefined);
  assert.equal(wire[0].headers['X-CSRF-Token'], undefined);
});

test('upload challenge preflight sends no file and never replays the write', async () => {
  const { client, wire, config, reports } = fixture();
  config.reply = () => json({}, 403, { 'cf-mitigated': 'challenge' });
  assert.equal((await client.uploadImage('AA==', 'a.png', 'image/png')).error.requiresChallenge, true);
  assert.deepEqual(wire.map(row => [row.method, row.url]), [['GET', 'https://linux.do/session/csrf.json']]);
  assert.deepEqual(reports, [[403, 'required']]);
});

for (const boundary of ['logout', 'DoH change', 'dispose']) {
  test(`an upload response after ${boundary} cannot mutate cookies or report a challenge`, async () => {
    const { client, wire, config, saved, reports } = fixture();
    let respond, start;
    const started = new Promise(resolve => { start = resolve; });
    config.reply = row => row.method === 'GET' ? json({ csrf: 'csrf-token' }) :
      new Promise(resolve => { respond = resolve; start(); });
    const request = client.uploadImage('AA==', 'a.png', 'image/png');
    await started;
    if (boundary === 'logout') config.owns = false;
    else if (boundary === 'DoH change') config.dns = '';
    else client.dispose();
    respond(json({}, 403, { 'cf-mitigated': 'challenge', 'set-cookie': ['_t=stale; Path=/; Secure'] }));
    assert.equal((await request).error.failureKind, 'local_abort');
    assert.equal(saved.length + reports.length, 0);
    assert.equal(wire.length, 2);
    assert.equal(wire[1].handle.closed, boundary === 'dispose' ? 1 : 0);
  });
}

// A quiet SDK response must not keep transmitting or retain a pending slot until it arrives.
for (const boundary of ['owner loss', 'DoH change']) {
  test(`${boundary} actively cancels a quiet upload before any response arrives`, { timeout: 5000 }, async t => {
    const { client, wire, config, saved, reports, invalidate } = fixture();
    const started = Promise.withResolvers(), response = Promise.withResolvers();
    t.after(() => { response.resolve(json({})); client.dispose(); });
    config.reply = row => row.method === 'GET' ? json({ csrf: 'csrf-token' }) :
      (started.resolve(), response.promise);
    const pending = client.uploadImage('AA==', 'a.png', 'image/png');
    await started.promise;
    if (boundary === 'owner loss') config.owns = false;
    else config.dns = '';
    invalidate();
    assert.ok(wire[1].handle.cancelled >= 1, 'cancel only the obsolete request while the response is held');
    assert.equal(wire[1].handle.closed, 0);
    // Returning to the previous snapshot cannot reactivate the cancelled operation.
    config.owns = true;
    config.dns = strict;
    assert.equal((await pending).error.failureKind, 'local_abort');
    response.resolve(json({}, 403, { 'cf-mitigated': 'challenge', 'set-cookie': ['_t=stale; Path=/; Secure'] }));
    await new Promise(setImmediate);
    assert.equal(saved.length + reports.length, 0);
    assert.equal(wire.length, 2, 'there must be no replay');
    config.reply = () => json({ fresh: true });
    assert.equal((await client.getJson('/latest.json')).success, true, 'fresh intent may use a new operation');
  });
}

test('invalidation cancels obsolete DNS work without waiting for resolution to settle', { timeout: 5000 }, async t => {
  const { client, wire, config, invalidate } = fixture(api);
  const resolution = Promise.withResolvers();
  t.after(() => { resolution.resolve(); client.dispose(); });
  config.dnsWait = resolution.promise;
  const pending = client.postJson('/posts.json', '{"raw":"do not send"}');
  config.dns = '';
  invalidate();
  assert.equal(config.disposed, true, 'cancel the obsolete native resolver as well as HTTPS');
  config.dns = strict;
  assert.equal((await pending).error.failureKind, 'local_abort');
  assert.equal(wire.length, 0);
});

for (const [label, raw] of [['ASCII', 'a'.repeat(5242870)],
  ['Chinese', '中'.repeat(1747623) + 'x'], ['surrogate pairs', '😀'.repeat(1310717) + 'ab']]) {
  test(`${label} JSON is accepted at 5 MiB UTF-8 and rejected one byte above before DNS/CSRF`, async () => {
    const body = '{"raw":"' + raw + '"}';
    assert.equal(Buffer.byteLength(body, 'utf8'), 5242880);
    const accepted = fixture(api);
    assert.equal((await accepted.client.postJson('/posts.json', body)).success, true);
    assert.equal(accepted.wire[0].body, body);
    const denied = fixture();
    const tooLarge = '{"raw":"' + raw + 'a"}';
    assert.equal(Buffer.byteLength(tooLarge, 'utf8'), 5242881);
    const rejected = await denied.client.postJson('/posts.json', tooLarge);
    assert.equal(rejected.success, false, 'oversized UTF-8 must be rejected');
    assert.equal(rejected.error.failureKind, 'local_abort');
    assert.equal(denied.wire.length + denied.lookups.length, 0);
    accepted.client.dispose(); denied.client.dispose();
  });
}
