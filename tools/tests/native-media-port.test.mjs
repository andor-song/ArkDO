import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TextDecoder, TextEncoder } from 'node:util';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const forum = 'https://linux.do/uploads/short-url/AbCd123.mp4';
const cdn = 'https://cdn3.ldstatic.com/original/4X/a/b/c/movie.mp4';
const text = value => new TextEncoder().encode(value).buffer;
const bytes = (...values) => Uint8Array.from(values).buffer;
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

function fixture() {
  assert.ok(existsSync(new URL('../../entry/src/main/ets/services/network/NativeMediaRcpPort.ets', import.meta.url)),
    'verified forum client needs a native, bounded redirect media reader');
  const wire = [], lookups = [], closed = [], challenges = [], rotations = [], timers = new Map();
  const state = { owner: true, dns: { endpoint: 'https://dns.test/dns-query' } };
  const control = { reply: () => ({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(1, 2, 3) }) };
  let invalidation, timerId = 0;
  class DohResolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); return control.resolve ? control.resolve(host) : ['192.0.2.42']; }
    cancelPending() {} dispose() {}
  }
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const session = { cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { closed.push(session); }, async fetch(request) {
        const config = request.configuration ?? sessionConfiguration;
        wire.push({ request, config, session });
        const reply = await control.reply(request, config);
        config.tracing?.httpEventsHandler?.onHeaderReceive?.(reply.headers, request);
        if (request.destination && reply.body?.byteLength) request.destination(reply.body);
        return reply;
      } };
      return session;
    }
  };
  const f = uiFixture({ rcp, DohResolver, Uint8Array, ArrayBuffer,
    setTimeout: (callback, ms) => { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    util: { TextDecoder: { create: () => ({ decodeToString: value => new TextDecoder().decode(value) }) } } });
  for (const name of ['RcpSessionPool', 'NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeMediaAddress', 'NativeBinaryTransport', 'NativeMediaRcpPort', 'NativeRcpClient']) {
    const source = readEts(`services/network/${name}`);
    const exports = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => { ${source
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')};
      return { ${exports.join(', ')} }; })()`));
  }
  const Client = f.context.NativeRcpClient;
  const make = credential => new Client(credential ?? { mode: 'cookie', authToken: 'forum-A', sessionCookie: 'session-A' },
    () => state.dns, () => state.owner, (...args) => challenges.push(args), value => rotations.push(value),
    listener => { invalidation = listener; return () => { invalidation = undefined; }; });
  const client = make();
  const attempts = [];
  const sink = { reset() { attempts.push([]); }, write(data) { attempts.at(-1).push(...new Uint8Array(data)); } };
  const read = (url = forum, kind = 'file') => client.readMedia(url, kind, sink);
  return { ...f, wire, lookups, closed, challenges, rotations, timers, state, control, make, client, sink, attempts, read,
    invalidate: () => invalidation?.() };
}

async function assertWarmReuseAndDispose(f, url = forum) {
  const routed = f.wire[0].session;
  assert.equal(f.closed.length, 0, 'HTTP classification does not destroy a reusable TLS session');
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(7) });
  assert.equal((await f.read(url)).success, true);
  assert.equal(f.wire.at(-1).session, routed);
  f.client.dispose();
  assert.equal(f.closed.length, 1, 'the port closes its retained session when disposed');
}

test('verified media reads stream once with native credential headers and no CSRF or browser request', async () => {
  const f = fixture();
  const result = await f.read();
  assert.equal(result.success, true);
  assert.equal(result.data.bytes, 3);
  assert.equal(result.data.contentType, 'video/mp4');
  assert.deepEqual(f.attempts, [[1, 2, 3]]);
  assert.equal(f.wire.length, 1);
  assert.equal(f.wire[0].request.headers.Cookie, '_t=forum-A; _forum_session=session-A');
  assert.equal(f.wire[0].request.method, 'GET');
  assert.equal(f.timers.size, 0);
});

for (const fault of ['empty', 'reject', 'cancel']) test(`strict media ${fault} during DoH classifies failure before opening a file`, async () => {
  const f = fixture(), gate = deferred();
  f.control.resolve = async () => {
    if (fault === 'cancel') await gate.promise;
    if (fault !== 'empty') throw Error('internal');
    return [];
  };
  const request = f.read();
  if (fault === 'cancel') { f.invalidate(); gate.resolve(); }
  const result = await request;
  assert.equal(result.success, false); assert.equal(f.wire.length, 0); assert.equal(f.timers.size, 0);
  assert.equal(result.error.suggestNetworkSettings === true, fault !== 'cancel');
  if (fault !== 'cancel') assert.match(result.error.userReason, /域名解析失败.*DoH/);
  else assert.equal(result.error.failureKind, 'local_abort');
});

test('each validated redirect resets the provisional sink and strips all forum credentials at the CDN', async () => {
  const f = fixture();
  f.control.reply = request => request.url === forum
    ? { statusCode: 302, headers: { Location: cdn }, body: text('redirect body is not part of the movie') }
    : { statusCode: 200, headers: { 'Content-Type': 'video/mp4; charset=binary' }, body: bytes(7, 8) };
  const result = await f.read();
  assert.equal(result.success, true);
  assert.equal(result.data.bytes, 2);
  assert.deepEqual(f.attempts.at(-1), [7, 8]);
  assert.equal(f.attempts.length, 2);
  assert.deepEqual(Object.keys(f.wire[1].request.headers).sort(), ['Accept', 'Cache-Control']);
  assert.deepEqual(f.lookups.map(row => row[1]), ['linux.do', 'cdn3.ldstatic.com']);
});

test('root-relative CDN redirects retain their origin and never acquire forum credentials', async () => {
  const f = fixture();
  f.control.reply = request => request.url === cdn
    ? { statusCode: 307, headers: { location: '/original/4X/a/b/c/final.mp4' }, body: bytes(0) }
    : { statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(9) };
  assert.equal((await f.read(cdn)).success, true);
  assert.equal(f.wire[1].request.url, 'https://cdn3.ldstatic.com/original/4X/a/b/c/final.mp4');
  for (const value of f.wire) assert.equal(value.request.headers.Cookie, undefined);
});

for (const location of ['https://evil.test/a.mp4', 'http://linux.do/uploads/short-url/a.mp4',
  '/session/current.json', '//evil.test/a.mp4', 'https://linux.do@evil.test/a.mp4']) {
  test(`redirect cannot escape the native media capability: ${location}`, async () => {
    const f = fixture();
    f.control.reply = () => ({ statusCode: 302, headers: { location }, body: bytes(0) });
    assert.equal((await f.read()).success, false);
    assert.equal(f.wire.length, 1);
    assert.equal(f.lookups.length, 1);
  });
}

test('redirect loops, ambiguous Location headers and more than three hops cannot trigger further requests', async () => {
  for (const mode of ['loop', 'ambiguous', 'limit']) {
    const f = fixture();
    f.control.reply = () => ({ statusCode: 302, headers: { location: mode === 'loop' ? forum :
      mode === 'ambiguous' ? [cdn, forum] : `https://cdn3.ldstatic.com/original/4X/a/b/c/hop${f.wire.length}.mp4` }, body: bytes(0) });
    assert.equal((await f.read()).success, false);
    assert.equal(f.wire.length, mode === 'limit' ? 4 : 1);
    assert.equal(f.timers.size, 0);
  }
});

test('explicit challenge returns a native signal without replay, cookie import, or automatic navigation', async () => {
  const f = fixture();
  f.control.reply = () => ({ statusCode: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge',
    'set-cookie': '_t=untrusted; Path=/' }, body: text('<html>Just a moment</html>') });
  const result = await f.read();
  assert.equal(result.success, false);
  assert.equal(result.error.requiresChallenge, true);
  assert.equal(f.challenges.length, 1);
  assert.equal(f.rotations.length, 0);
  assert.equal(f.wire.length, 1);
});

test('CDN challenge is not reported as a forum-account challenge and cannot rotate forum cookies', async () => {
  const f = fixture();
  f.control.reply = () => ({ statusCode: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge',
    'set-cookie': '_t=cdn-evil; Path=/' }, body: text('<html>Cloudflare</html>') });
  assert.equal((await f.read(cdn)).error.requiresChallenge, true);
  assert.equal(f.challenges.length, 0);
  assert.equal(f.rotations.length, 0);
});

test('HTML masquerading as a download, partial responses, empty bodies and server failures are never successful media', async () => {
  for (const reply of [
    { statusCode: 200, headers: { 'content-type': 'text/html' }, body: text('<html>login</html>') },
    { statusCode: 200, headers: { 'content-type': 'application/octet-stream' }, body: text(' \n<!doctype html><html>login</html>') },
    { statusCode: 206, headers: { 'content-type': 'video/mp4' }, body: bytes(1) },
    { statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes() },
    { statusCode: 429, headers: {}, body: bytes(1) },
    { statusCode: 503, headers: {}, body: bytes(1) }
  ]) {
    const f = fixture(); f.control.reply = () => reply;
    assert.equal((await f.read()).success, false);
    assert.equal(f.wire.length, 1, 'read failures are not automatically retried');
    assert.equal(f.challenges.length, 0);
  }
});

test('ordinary binary/text content mentioning Cloudflare is not a challenge page', async () => {
  const f = fixture();
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'text/plain' },
    body: text('Notes about Cloudflare and turnstile are ordinary attachment content.') });
  assert.equal((await f.read()).success, true);
  assert.equal(f.challenges.length, 0);
});

test('missing credentials, revoked ownership and invalid addresses do not reset sinks or perform I/O', async () => {
  for (const mode of ['credential', 'owner', 'address']) {
    const f = fixture();
    if (mode === 'credential') f.client = f.make({ mode: 'cookie' });
    if (mode === 'owner') f.state.owner = false;
    const result = await f.client.readMedia(mode === 'address' ? 'https://evil.test/a.mp4' : forum, 'file', f.sink);
    assert.equal(result.success, false);
    assert.equal(f.attempts.length, 0);
    assert.equal(f.wire.length, 0);
    assert.equal(f.lookups.length, 0);
  }
});

test('account and DoH invalidation cancel hung media promptly; late bytes cannot reach a reused sink', async () => {
  for (const mode of ['invalidate', 'dispose']) {
    const f = fixture(), held = deferred();
    f.control.reply = () => held.promise;
    const pending = f.read();
    while (!f.wire.length) await new Promise(resolve => setImmediate(resolve));
    if (mode === 'invalidate') f.invalidate(); else f.client.dispose();
    const result = await pending;
    assert.equal(result.success, false);
    assert.equal(result.error.failureKind, 'local_abort');
    const before = f.attempts.map(value => value.slice());
    held.resolve({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(99) });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.attempts, before);
    assert.equal(f.timers.size, 0);
  }
});

test('valid JSON cookie rotation cancels old binary I/O and a fresh read uses only the new credential', async () => {
  const f = fixture(), held = deferred();
  f.control.reply = request => request.destination ? held.promise : { statusCode: 200,
    headers: { 'content-type': 'application/json', 'set-cookie': '_t=forum-B; Path=/; Secure; HttpOnly' }, body: text('{}') };
  const pending = f.read();
  while (!f.wire.length) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.client.getJson('/session/current.json')).success, true);
  assert.equal((await pending).success, false);
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(5) });
  assert.equal((await f.read()).success, true);
  assert.equal(f.wire.at(-1).request.headers.Cookie, '_t=forum-B; _forum_session=session-A');
  held.resolve({ statusCode: 200, headers: {}, body: bytes(99) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.attempts.at(-1), [5]);
});

test('a media response may rotate its own root forum cookie but not a concurrent older read', async () => {
  const f = fixture(), old = deferred();
  f.control.reply = request => request.url === forum ? old.promise : { statusCode: 200,
    headers: { 'content-type': 'video/mp4', 'set-cookie': ['_t=forum-B; Path=/', 'cf_clearance=never-import; Path=/'] }, body: bytes(8) };
  const pending = f.read();
  while (!f.wire.length) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.read('https://linux.do/uploads/short-url/Next.mp4')).success, true);
  assert.equal((await pending).success, false);
  assert.equal(f.rotations.length, 1);
  assert.equal(f.rotations[0].authToken, 'forum-B');
  old.resolve({ statusCode: 200, headers: {}, body: bytes(99) });
});

test('server logout never returns staged media and revokes account authority', async () => {
  const f = fixture();
  const authority = f.client.captureAuthority();
  f.control.reply = () => ({ statusCode: 401, headers: { 'content-type': 'application/json', 'discourse-logged-out': '1',
    'set-cookie': '_t=; Max-Age=0; Path=/' }, body: text('{"error_type":"not_logged_in"}') });
  const result = await f.read();
  assert.equal(result.success, false);
  assert.equal(result.loggedOutByServer, true);
  assert.equal(result.error.failureKind, 'session_expired');
  assert.equal(authority.owns(), false);
  assert.equal(f.wire.length, 1);
});

test('aggregate media concurrency and the whole redirect-chain time budget are bounded', async () => {
  const f = fixture(), held = deferred();
  f.control.reply = () => held.promise;
  const pending = [f.read(), f.read(), f.read()];
  const refused = await f.read();
  assert.equal(refused.success, false);
  assert.equal(f.attempts.length, 3);
  while (f.wire.length < 3) await new Promise(resolve => setImmediate(resolve));
  const firstTimer = [...f.timers.values()][0];
  assert.equal(firstTimer.ms, 120000);
  firstTimer.callback();
  assert.equal((await pending[0]).error.failureKind, 'timeout');
  f.client.dispose();
  for (const value of pending.slice(1)) assert.equal((await value).success, false);
  held.resolve({ statusCode: 200, headers: {}, body: bytes(0) });
  assert.equal(f.timers.size, 0);
});

test('sink reset/write exceptions fail locally without replay and always release the native transfer', async () => {
  for (const method of ['reset', 'write']) {
    const f = fixture();
    f.sink[method] = () => { throw new Error('disk full'); };
    assert.equal((await f.read()).success, false);
    assert.equal(f.wire.length, method === 'reset' ? 0 : 1);
    assert.equal(f.timers.size, 0);
  }
});

test('fix1 F1: leading HTML comments cannot hide a media challenge or rotate forum cookies', async () => {
  for (const body of [
    '<!-- edge notice --><!doctype html><html><head><title>Just a moment</title></head><body>Cloudflare cf-chl</body></html>',
    '\uFEFF \n<!-- edge notice -->\n<!-- second notice --> \n<HTML>Just a moment</HTML>',
    '<!-- edge notice -->\n<head><title>Just a moment</title></head>',
    '<!-- edge notice --> \n<body>Cloudflare cf-chl</body>'
  ]) {
    const f = fixture();
    f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'application/octet-stream',
      'set-cookie': '_t=challenge-cookie; Path=/' }, body: text(body) });
    const result = await f.read();
    assert.equal(result.success, false);
    assert.equal(result.statusCode, 200);
    assert.equal(result.data, undefined);
    assert.equal(result.challengeState, 'required');
    assert.equal(result.error.code, 'challenge_required');
    assert.equal(result.error.requiresChallenge, true);
    assert.equal(f.challenges.length, 1);
    assert.equal(f.challenges[0][0], 200);
    assert.equal(f.challenges[0][1], 'required');
    assert.equal(f.rotations.length, 0);
    assert.equal(f.wire.length, 1);
    await assertWarmReuseAndDispose(f);
    assert.equal(f.timers.size, 0);
  }
});

test('fix1 F1: comment-prefixed HTML without challenge evidence is still not a media file', async () => {
  const f = fixture();
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'application/octet-stream' },
    body: text('<!-- site notice -->\n<!doctype html><html><body>Sign in</body></html>') });
  const result = await f.read();
  assert.equal(result.success, false);
  assert.equal(result.statusCode, 200);
  assert.equal(result.challengeState, 'none');
  assert.equal(result.error.code, 'unexpected_response');
  assert.equal(result.error.requiresChallenge, false);
  assert.equal(f.challenges.length, 0);
  assert.equal(f.wire.length, 1);
  assert.equal(f.timers.size, 0);
});

test('fix1 F2: explicit challenge headers outrank 200 JSON before cookie adoption on forum and CDN', async () => {
  for (const { url, mitigated, callbacks } of [
    { url: forum, mitigated: 'challenge', callbacks: 1 },
    { url: cdn, mitigated: ['ChAlLeNgE'], callbacks: 0 }
  ]) {
    const f = fixture();
    f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'application/json',
      'cf-mitigated': mitigated, 'set-cookie': '_t=challenge-cookie; Path=/' }, body: text('{"challenge":"required"}') });
    const result = await f.read(url);
    assert.equal(result.success, false);
    assert.equal(result.statusCode, 200);
    assert.equal(result.data, undefined);
    assert.equal(result.challengeState, 'required');
    assert.equal(result.error.code, 'challenge_required');
    assert.equal(result.error.requiresChallenge, true);
    assert.equal(f.challenges.length, callbacks);
    if (callbacks) {
      assert.equal(f.challenges[0][0], 200);
      assert.equal(f.challenges[0][1], 'required');
    }
    assert.equal(f.rotations.length, 0);
    assert.equal(f.wire.length, 1);
    await assertWarmReuseAndDispose(f, url);
    assert.equal(f.timers.size, 0);
  }
});

test('fix1 F3: CDN 401 is a media HTTP failure, not evidence of forum session expiry', async () => {
  for (const extra of [{}, { 'discourse-logged-out': '1', 'set-cookie': '_t=cdn-untrusted; Path=/' }]) {
    const f = fixture();
    const authority = f.client.captureAuthority();
    f.control.reply = () => ({ statusCode: 401, headers: { 'content-type': 'text/plain', ...extra },
      body: text('Unauthorized CDN URL') });
    const result = await f.read(cdn);
    assert.equal(result.success, false);
    assert.equal(result.statusCode, 401);
    assert.notEqual(result.notLoggedIn, true);
    assert.notEqual(result.loggedOutByServer, true);
    assert.notEqual(result.error.failureKind, 'session_expired');
    assert.equal(result.error.code, 'unexpected_response');
    assert.equal(result.error.requiresChallenge, false);
    assert.doesNotMatch(result.error.userReason ?? '', /登录|login/i);
    assert.equal(authority.owns(), true);
    assert.equal(f.rotations.length, 0);
    assert.equal(f.challenges.length, 0);
    assert.equal(f.wire[0].request.headers.Cookie, undefined);
    assert.equal(f.wire.length, 1);
    await assertWarmReuseAndDispose(f, cdn);
    assert.equal(f.timers.size, 0);
  }
});

test('fix1: ordinary JSON and comment-prefixed text attachments mentioning Cloudflare remain valid', async () => {
  for (const { mime, body } of [
    { mime: 'application/json', body: '{"title":"Cloudflare and turnstile notes"}' },
    { mime: 'text/plain', body: '<!-- Cloudflare notes -->\nThis is a plain attachment, not HTML.' },
    { mime: 'application/octet-stream', body: 'Cloudflare cf-chl challenge-platform are documentation terms.' }
  ]) {
    const f = fixture();
    f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': mime }, body: text(body) });
    const result = await f.read();
    assert.equal(result.success, true);
    assert.equal(result.data.contentType, mime);
    assert.equal(result.data.bytes, body.length);
    assert.equal(result.challengeState, 'none');
    assert.equal(f.challenges.length, 0);
    assert.equal(f.wire.length, 1);
    assert.equal(f.timers.size, 0);
  }
});

test('fix1: trusted forum 401 without a logout header retains session-expired classification', async () => {
  const f = fixture();
  f.control.reply = () => ({ statusCode: 401, headers: { 'content-type': 'text/plain' }, body: text('Unauthorized') });
  const result = await f.read();
  assert.equal(result.success, false);
  assert.equal(result.statusCode, 401);
  assert.equal(result.notLoggedIn, true);
  assert.equal(result.loggedOutByServer, false);
  assert.equal(result.error.failureKind, 'session_expired');
  assert.equal(result.error.requiresChallenge, false);
  assert.equal(f.challenges.length, 0);
  assert.equal(f.rotations.length, 0);
  assert.equal(f.wire.length, 1);
  assert.equal(f.timers.size, 0);
});


test('separate media reads on one client retain their routed binary session', async () => {
  const f = fixture();
  assert.equal((await f.read()).success, true);
  assert.equal((await f.read()).success, true);
  assert.equal(f.wire.length, 2);
  assert.equal(f.wire[0].session, f.wire[1].session);
  assert.equal(f.closed.length, 0);
});


test('one media chain timing out cancels only its request while the shared session serves another sink', async () => {
  const f = fixture(), first = deferred(), second = deferred();
  const other = 'https://linux.do/uploads/short-url/Other.mp4';
  f.control.reply = request => request.url === forum ? first.promise : second.promise;
  const writes = [[], []];
  const sink = index => ({ reset() { writes[index] = []; }, write(data) { writes[index].push(...new Uint8Array(data)); } });
  const a = f.client.readMedia(forum, 'file', sink(0));
  const b = f.client.readMedia(other, 'file', sink(1));
  while (f.wire.length < 2) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.wire[0].session, f.wire[1].session);
  [...f.timers.values()][0].callback();
  assert.equal((await a).error.failureKind, 'timeout');
  assert.equal(f.wire[0].session.cancelled, 1);
  assert.equal(f.closed.length, 0);
  second.resolve({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(8, 9) });
  assert.equal((await b).success, true);
  assert.deepEqual(writes, [[], [8, 9]]);
  first.resolve({ statusCode: 200, headers: {}, body: bytes(99) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [[], [8, 9]], 'a cancelled destination ignores late SDK delivery');
  f.client.dispose();
  assert.equal(f.closed.length, 1);
  assert.equal(f.timers.size, 0);
});
