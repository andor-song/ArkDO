import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDecoder, TextEncoder } from 'node:util';
import { uiFixture } from './helpers/arkui-vm.mjs';

const cookie = { mode: 'cookie', authToken: 'forum-token', sessionCookie: 'forum-session' };
const api = { mode: 'user-api-key', key: 'forum-api-secret', clientId: 'forum-api-client' };
const response = (body, status = 200, headers = {}) => ({ statusCode: status,
  headers, body: new TextEncoder().encode(body).buffer });
const json = (body, status = 200, headers = {}) => response(JSON.stringify(body), status,
  { 'content-type': 'application/json', ...headers });
const bootstrap = (base = '/', user = { id: 42 }, key = '', headers = {}) => response(
  `<html><head><meta name="shared_session_key" content="${key}"></head><body>` +
  `<div id="data-preloaded" data-preloaded='${JSON.stringify({ currentUser: JSON.stringify(user),
    siteSettings: JSON.stringify({ long_polling_base_url: base }) })}'></div></body></html>`,
  200, { 'content-type': 'text/html; charset=utf-8', ...headers });
const externalBootstrap = (headers = {}) => bootstrap('https://bus.example.org/live/', { id: 42 }, 'shared-key', headers);
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const settle = async promise => Promise.race([promise, new Promise(resolve => setImmediate(() => resolve('still-pending')))]);

function fixture(credential = cookie) {
  const wire = [], lookups = [], saved = [], invalidations = new Set();
  const config = { dns: { endpoint: 'https://dns.example.test/dns-query' }, owns: true, addresses: ['192.0.2.42'],
    reply: row => row.url === 'https://linux.do/' ? bootstrap() : json([]) };
  const handles = [];
  class DohResolver {
    async resolve(endpoint, host) {
      lookups.push([endpoint, host]); await config.dnsWait;
      if (config.dnsError) throw config.dnsError;
      return config.addresses;
    }
    cancelPending() {} dispose() {}
  }
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const handle = { closed: 0, cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { this.closed++; }, async fetch(request) {
        const requestConfiguration = request.configuration ?? sessionConfiguration;
        const row = { ...request, config: requestConfiguration, handle }; wire.push(row); return config.reply(row);
      } }; handles.push(handle); return handle;
    }
  };
  const f = uiFixture({ rcp, DohResolver, Uint8Array, ArrayBuffer,
    util: { TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) } } });
  for (const path of ['NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeRcpClient']) f.load('services/network/' + path);
  // Keep the real client -> adapter -> parser -> transport chain; only platform I/O is controlled.
  for (const path of ['services/content/html/HtmlLexer', 'services/message/ForumBootstrapParser',
    'services/network/NativeMessageBusRcpPort']) {
    f.load(path);
  }
  const Client = f.run('NativeRcpClient');
  const client = new Client(credential, () => config.dns, () => config.owns, undefined,
    value => saved.push({ ...value }), listener => { invalidations.add(listener); return () => invalidations.delete(listener); });
  const createPort = (id = 42) => client.createMessageBusPort(id);
  return { f, client, config, wire, handles, lookups, saved, createPort,
    invalidate() { for (const listener of invalidations) listener(); } };
}

const channels = [{ name: '/latest', position: -1 }, { name: '/notification/42', position: 8 }];
const clientId = '0123456789abcdef0123456789abcdef';

for (const [label, content] of [
  ['forum topic', '<article>Cloudflare Turnstile 教程 Just a moment</article>'],
  ['passive check', '<script src="/cdn-cgi/challenge-platform/h/g/jsd/main.js"></script>'],
  ['analytics', '<script src="https://static.cloudflareinsights.com/beacon.min.js"></script>'],
  ['preloaded title', '<div data-title="cf-chl challenge-platform"></div>']
]) test(`${label} on a legitimate Discourse bootstrap cannot suspend the account`, async t => {
  const { createPort, client, config } = fixture(); t.after(() => client.dispose());
  const page = new TextDecoder().decode(bootstrap().body).replace('<body>', '<body>' + content);
  config.reply = () => response(page, 200, { 'content-type': 'text/html' });
  const result = await createPort().readConfig();
  assert.equal(result.challengeState, 'none'); assert.equal(result.data?.userId, 42);
});

for (const [label, content] of [
  ['form', '<form id="challenge-form"></form>'], ['options', '<script>window._cf_chl_opt = {}</script>'],
  ['turnstile', '<div class="cf-turnstile" data-sitekey="example"></div>'],
  ['script', '<script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script>'],
  ['title', '<title>Just a moment...</title>']
]) test(`explicit HTML challenge ${label} stops bootstrap without using its cookies`, async t => {
  const { createPort, client, config, saved } = fixture(); t.after(() => client.dispose());
  config.reply = () => response('<html>' + content + '</html>', 429, { 'content-type': 'text/html',
    'set-cookie': '_t=bad; Path=/; Secure', 'retry-after': '2' });
  const result = await createPort().readConfig();
  assert.equal(result.challengeState, 'required'); assert.equal(result.error.retryAfterMs, undefined);
  assert.deepEqual(saved, []);
});

test('explicit mitigation on a 200 JSON poll cannot deliver a packet or adopt cookies', async t => {
  const { createPort, client, config, saved } = fixture(); t.after(() => client.dispose());
  const port = createPort(); await port.readConfig();
  config.reply = () => json([], 200, { 'cf-mitigated': ' Challenge ', 'set-cookie': '_t=bad; Path=/; Secure' });
  const result = await port.poll(clientId, 1, channels);
  assert.equal(result.success, false); assert.equal(result.challengeState, 'required'); assert.deepEqual(saved, []);
});

test('branded 429 page with no challenge reports a normal cooldown', async t => {
  const { createPort, client, config } = fixture(); t.after(() => client.dispose());
  config.reply = () => response('<html><title>Too many requests</title><footer>Cloudflare</footer></html>', 429,
    { 'content-type': 'text/html', 'retry-after': '23', 'cf-mitigated': 'not-challenged' });
  const result = await createPort().readConfig();
  assert.equal(result.challengeState, 'none'); assert.equal(result.error.retryAfterMs, 23000);
});

test('JSON labels cannot conceal challenge HTML and embedded HTML in a valid packet is inert', async t => {
  const { createPort, client, config } = fixture(); t.after(() => client.dispose());
  const port = createPort(); await port.readConfig();
  const challenge = '<html><title>Just a moment...</title></html>';
  config.reply = () => response(challenge, 403, { 'content-type': 'application/json' });
  assert.equal((await port.poll(clientId, 1, channels)).challengeState, 'required');
  config.reply = () => json([{ data: { message: challenge } }]);
  assert.equal((await port.poll(clientId, 2, channels)).success, true);
});

for (const stage of ['bootstrap', 'forum', 'external']) {
  test(`${stage} forwards one valid 429 Retry-After without retrying or leaking headers`, async t => {
    const { createPort, client, config, wire } = fixture();
    t.after(() => client.dispose());
    config.reply = () => stage === 'external' ? externalBootstrap() : bootstrap();
    const port = createPort();
    if (stage !== 'bootstrap') assert.equal((await port.readConfig()).success, true);
    const now = Math.floor(Date.now() / 1000) * 1000;
    for (const [value, expected] of [['  009  ', 9000], [['65'], 65000], ['0', 0], ['3000000', 3_000_000_000],
      [new Date(now + 120000).toUTCString(), 'future'], [new Date(now - 60000).toUTCString(), 0],
      ['-1', undefined], ['5.5', undefined], ['3e2', undefined], ['999999999999999999999', undefined],
      ['120, 60', undefined], [['60', '120'], undefined], ['Jan 01 2050', undefined],
      ['Tue, 31 Feb 2050 01:00:00 GMT', undefined], ['secret', undefined]]) {
      config.reply = () => json({ error_type: 'rate_limit' }, 429, { 'ReTrY-AfTeR': value });
      const before = wire.length;
      const result = stage === 'bootstrap' ? await port.readConfig() : await port.poll(clientId, 1, channels);
      assert.equal(result.statusCode, 429); assert.equal(result.error.requiresChallenge, false);
      if (expected === 'future') assert.ok(result.error.retryAfterMs > 110000 && result.error.retryAfterMs <= 120000);
      else assert.equal(result.error.retryAfterMs, expected, String(value));
      assert.equal(wire.length, before + 1);
      assert.doesNotMatch(JSON.stringify(result.error), /secret|Retry-After/i);
      if (stage === 'external') assert.equal(wire.at(-1).headers.Cookie, undefined);
    }
  });
}

test('native bus reads authenticated bootstrap then polls once without a mutation CSRF preflight', async () => {
  const { createPort, wire, lookups } = fixture();
  const port = createPort();
  assert.deepEqual({ ...(await port.readConfig()).data }, { userId: 42 });
  const result = await port.poll(clientId, 1, channels);
  assert.equal(result.success, true);
  assert.equal(result.data, '[]');
  assert.deepEqual(wire.map(row => [row.method, row.url]), [
    ['GET', 'https://linux.do/'], ['POST', 'https://linux.do/message-bus/0123456789abcdef0123456789abcdef/poll']]);
  assert.equal(wire[0].headers.Accept, 'text/html');
  assert.equal(wire[1].headers.Cookie, '_t=forum-token; _forum_session=forum-session');
  assert.equal(wire[1].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(wire[1].headers['Dont-Chunk'], 'true');
  assert.equal(wire[1].headers['X-SILENCE-LOGGER'], 'true');
  assert.equal(wire[1].headers['X-CSRF-Token'], undefined);
  assert.equal(wire[1].body, '%2Flatest=-1&%2Fnotification%2F42=8&__seq=1');
  assert.equal(wire[0].config.transfer.timeout.transferMs, 15000);
  assert.equal(wire[1].config.transfer.timeout.transferMs, 65000);
  assert.ok(wire.every(row => !row.config.transfer.autoRedirect && row.config.security.remoteValidation === 'system'));
  assert.equal(lookups.length, 2);
  port.dispose();
});

test('authenticated site settings may choose a safe HTTPS poll prefix, not an arbitrary forum write path', async () => {
  const { createPort, wire, config } = fixture();
  config.reply = row => row.method === 'GET' ? bootstrap('/realtime/v1') : json([]);
  const port = createPort();
  assert.equal((await port.readConfig()).success, true);
  assert.equal((await port.poll(clientId, 7, channels)).success, true);
  assert.equal(wire[1].url, 'https://linux.do/realtime/v1/message-bus/0123456789abcdef0123456789abcdef/poll');
  port.dispose();
});

for (const credential of [cookie, api]) test(`cross-origin bus never receives ${credential.mode} secrets or rotates forum cookies`, async () => {
  const { createPort, client, wire, lookups, config, saved } = fixture(credential);
  config.reply = row => row.url === 'https://linux.do/' ? bootstrap('https://bus.example.org/live/', { id: 42 }, 'shared-key') :
    json([], 200, { 'set-cookie': '_t=attacker; Path=/; Secure' });
  const port = createPort();
  assert.equal((await port.readConfig()).success, true);
  assert.equal((await port.poll(clientId, 1, channels)).success, true);
  const row = wire[1];
  assert.equal(row.url, 'https://bus.example.org/live/message-bus/0123456789abcdef0123456789abcdef/poll');
  assert.equal(row.headers['X-Shared-Session-Key'], 'shared-key');
  for (const name of ['Cookie', 'Authorization', 'User-Api-Key', 'User-Api-Client-Id', 'X-CSRF-Token']) {
    assert.equal(row.headers[name], undefined, name);
  }
  assert.deepEqual(Array.from(row.config.dns.dnsRules('bus.example.org', 443)), ['192.0.2.42']);
  assert.equal(row.config.dns.dnsRules('linux.do', 443).length, 0);
  assert.equal(lookups[1][1], 'bus.example.org');
  assert.equal(saved.length, 0);
  config.reply = () => json({ ok: true });
  assert.equal((await client.getJson('/latest.json')).success, true);
  if (credential.mode === 'cookie') assert.equal(wire[2].headers.Cookie, '_t=forum-token; _forum_session=forum-session');
  else assert.equal(wire[2].headers['User-Api-Key'], 'forum-api-secret');
  port.dispose(); client.dispose();
});

for (const [label, user] of [['different account', { id: 99 }], ['anonymous', null]]) {
  test(`bootstrap for ${label} revokes bus readiness and never uses the cached identity`, async () => {
    const { createPort, wire, config } = fixture();
    config.reply = () => bootstrap('/', user);
    const port = createPort();
    const result = await port.readConfig();
    assert.equal(result.success, false);
    assert.equal(result.error.failureKind, 'session_expired');
    assert.equal(result.notLoggedIn, true);
    assert.equal((await port.poll(clientId, 1, channels)).success, false);
    assert.equal(wire.length, 1);
    port.dispose();
  });
}

test('unverified expected identities cannot send bootstrap or poll traffic', async () => {
  const { createPort, wire, lookups, client } = fixture();
  for (const id of [0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const port = createPort(id);
    assert.equal((await port.readConfig()).success, false);
    assert.equal((await port.poll(clientId, 1, channels)).success, false);
    port.dispose();
  }
  assert.equal(wire.length + lookups.length, 0);
  client.dispose();
});

for (const base of ['http://bus.example.org/', '//127.0.0.1/', 'https://localhost/', 'https://192.168.1.2/',
  'https://bus.example.org:8443/', 'https://user:pass@bus.example.org/', 'https://bus.example.org/a?secret=x',
  'https://bus.example.org/a#x', 'https://bus.example.org/a/../', '/%2e%2e/', '/a\\b/', 'javascript:bad']) {
  test(`invalid configured bus target ${base} fails closed without polling`, async () => {
    const { createPort, wire, config } = fixture();
    config.reply = () => bootstrap(base, { id: 42 }, 'shared-key');
    const port = createPort();
    assert.equal((await port.readConfig()).success, false);
    assert.equal((await port.poll(clientId, 1, channels)).success, false);
    assert.equal(wire.length, 1);
    port.dispose();
  });
}

test('external poll bootstrap requires a bounded safe shared key before sending anything to that host', async () => {
  const { createPort, wire, config } = fixture();
  for (const key of ['', 'bad\nkey', 'x'.repeat(4097)]) {
    config.reply = () => bootstrap('https://bus.example.org/', { id: 42 }, key);
    const port = createPort();
    assert.equal((await port.readConfig()).success, false);
    assert.equal((await port.poll(clientId, 1, channels)).success, false);
    port.dispose();
  }
  assert.ok(wire.every(row => row.url === 'https://linux.do/'));
});

test('the dedicated poll transport cannot send arbitrary verbs, paths, or cross-origin credentials', async () => {
  const { f, wire } = fixture();
  const Target = f.run('NativeMessageBusTarget'), Transport = f.run('NativeRcpTransport');
  const target = Target.parse('https://bus.example.org/live/');
  assert.ok(target);
  const transport = new Transport(target, () => '', () => true);
  const path = '/live/message-bus/0123456789abcdef0123456789abcdef/poll';
  for (const [badPath, method, headers] of [[path, 'GET', {}], ['/posts.json', 'POST', {}],
    [path, 'POST', { Cookie: 'secret' }], [path, 'POST', { 'user-api-key': 'secret' }],
    [path, 'POST', { Authorization: 'secret' }], [path, 'POST', { 'User-Api-Client-Id': 'secret' }],
    [path + '?x=1', 'POST', {}]]) {
    await assert.rejects(transport.fetch(badPath, method, headers, ''), error => error.code === -14);
  }
  assert.equal(wire.length, 0);
  transport.dispose();
});

test('malformed client IDs, sequences and channels cannot become wire fields', async () => {
  const { createPort, wire } = fixture();
  const port = createPort();
  assert.equal((await port.readConfig()).success, true);
  for (const [id, seq, list] of [['../x', 1, channels], [clientId, 0, channels], [clientId, 1.5, channels],
    [clientId, Infinity, channels], [clientId, 1, [{ name: '/x?y', position: -1 }]],
    [clientId, 1, [{ name: '/latest', position: NaN }]], [clientId, 1, [{ name: '/latest', position: -2 }]],
    [clientId, 1, Array.from({ length: 129 }, (_, i) => ({ name: `/channel/${i}`, position: -1 }))]]) {
    assert.equal((await port.poll(id, seq, list)).success, false);
  }
  assert.equal(wire.length, 1);
  port.dispose();
});

test('bootstrap challenge, redirect and session rejection are returned without follow, fallback or replay', async () => {
  const { createPort, wire, config } = fixture();
  const cases = [[response('challenge', 403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }), 'challenge'],
    [response('', 302, { location: 'https://outside.example.org/' }), 'redirect'],
    [json({ error_type: 'not_logged_in' }, 403), 'session'],
    [json({}, 404, { 'discourse-logged-out': '1' }), 'session']];
  for (const [reply, kind] of cases) {
    config.reply = () => reply;
    const port = createPort();
    const result = await port.readConfig();
    assert.equal(result.success, false);
    if (kind === 'challenge') assert.equal(result.error.requiresChallenge, true);
    if (kind === 'session') assert.equal(result.error.failureKind, 'session_expired');
    port.dispose();
  }
  assert.equal(wire.length, cases.length);
});

for (const external of [false, true]) {
  const cases = [json({ error_type: 'not_logged_in' }, 403), json({}, 401),
    json({}, 404, { 'discourse-logged-out': '1' }),
    response('blocked', 403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }), json({}, 429), json({}, 503)];
  for (const [i, reply] of cases.entries()) test(`${external ? 'external' : 'forum'} poll HTTP ${reply.statusCode} case ${i} preserves signals without retry`, async () => {
    // Each response is an independent live session: a logged-out response intentionally erases forum credentials.
    const { createPort, wire, config, client } = fixture();
    config.reply = () => bootstrap(external ? 'https://bus.example.org/live/' : '/', { id: 42 }, 'shared-key');
    const port = createPort();
    assert.equal((await port.readConfig()).success, true);
    config.reply = () => reply;
    const result = await port.poll(clientId, 1, channels);
    assert.equal(result.success, false);
    assert.equal(result.statusCode, reply.statusCode);
    if (i < 3) assert.equal(result.error.failureKind, 'session_expired');
    if (i === 3) assert.equal(result.error.requiresChallenge, true);
    assert.equal(wire.length, 2);
    port.dispose(); client.dispose();
  });
}

const revocations = [
  ['logged-out', json({}, 404, { 'discourse-logged-out': '1' }), undefined],
  ['auth-cookie removal', json({ ok: true }, 200, { 'set-cookie': '_t=; Path=/; Max-Age=0; Secure' }), 'forum-session']
];

// These catch a grant that checks the external owner but ignores this client's own credential revocation.
for (const [reason, revokedReply, sessionCookie] of revocations) {
  for (const phase of ['held bootstrap', 'ready external port']) {
    test(`concurrent forum ${reason} terminally revokes a ${phase}`, async t => {
      const { createPort, client, wire, saved, config, lookups } = fixture();
      const port = createPort(), hold = deferred(), start = deferred();
      t.after(() => { hold.resolve(externalBootstrap()); port.dispose(); client.dispose(); });
      config.reply = row => row.url === 'https://linux.do/latest.json' ? revokedReply :
        phase === 'held bootstrap' ? (start.resolve(), hold.promise) : externalBootstrap();
      const pending = phase === 'held bootstrap' ? port.readConfig() : undefined;
      if (pending) await start.promise;
      else assert.equal((await port.readConfig()).success, true);
      const forum = await client.getJson('/latest.json');
      assert.equal(forum.loggedOutByServer, reason === 'logged-out' ? true : undefined);
      assert.deepEqual(saved, [{ mode: 'cookie', authToken: undefined, sessionCookie }]);
      if (pending) {
        const stopped = await settle(pending);
        assert.notEqual(stopped, 'still-pending', 'credential removal must settle bootstrap before its SDK reply');
        assert.equal(stopped.error.failureKind, 'local_abort');
      }
      assert.equal((await port.readConfig()).success, false, 'cached readiness must be revoked');
      assert.equal((await port.poll(clientId, 1, channels)).success, false);
      const newPort = createPort();
      assert.equal((await newPort.readConfig()).success, false, 'the credential-less client cannot grant a fresh port');
      newPort.dispose();
      hold.resolve(externalBootstrap({ 'set-cookie': '_t=late-old-token; Path=/; Secure' }));
      await new Promise(setImmediate);
      if (pending) assert.equal((await pending).data, undefined, 'late config cannot establish a grant');
      assert.equal((await port.poll(clientId, 2, channels)).success, false);
      assert.equal((await client.getJson('/latest.json')).success, false, 'late bootstrap cannot restore credentials');
      assert.equal(saved.length, 1);
      assert.deepEqual(wire.map(row => row.url), ['https://linux.do/', 'https://linux.do/latest.json']);
      assert.equal(lookups.length, 2, 'no automatic bootstrap replay, fallback or external lookup');
      assert.ok(wire.every(row => row.handle.closed === 1 || row.handle.cancelled >= 1));
    });
  }

  test(`concurrent forum ${reason} immediately settles a held external poll and rejects late data`, async t => {
    const { createPort, client, wire, saved, config } = fixture();
    config.reply = () => externalBootstrap();
    const port = createPort(), hold = deferred(), start = deferred();
    t.after(() => { hold.resolve(json([])); port.dispose(); client.dispose(); });
    assert.equal((await port.readConfig()).success, true);
    config.reply = row => row.url === 'https://linux.do/latest.json' ? revokedReply : (start.resolve(), hold.promise);
    const pending = port.poll(clientId, 1, channels); await start.promise;
    const pollHandle = wire.at(-1).handle;
    await client.getJson('/latest.json');
    const stopped = await settle(pending);
    assert.notEqual(stopped, 'still-pending', 'credential removal must settle the poll without an SDK reply');
    assert.equal(stopped.error.failureKind, 'local_abort');
    assert.equal(pollHandle.closed, 1);
    hold.resolve(json([{ channel: '/notification/42', message_id: 9, data: { unread_notifications: 7 } }],
      200, { 'set-cookie': '_t=late-old-token; Path=/; Secure' }));
    await new Promise(setImmediate);
    assert.equal((await pending).data, undefined);
    assert.equal((await port.readConfig()).success, false);
    assert.equal((await port.poll(clientId, 2, channels)).success, false);
    assert.deepEqual(saved, [{ mode: 'cookie', authToken: undefined, sessionCookie }]);
    assert.deepEqual(wire.map(row => row.url), ['https://linux.do/',
      'https://bus.example.org/live/message-bus/0123456789abcdef0123456789abcdef/poll', 'https://linux.do/latest.json']);
  });
}

test('one client-known logout revokes every tracked grant and settles concurrent bootstrap and external poll', async t => {
  const { createPort, client, config, wire, saved } = fixture();
  const ready = createPort(), polling = createPort(), loading = createPort();
  const configHold = deferred(), pollHold = deferred(), configStart = deferred(), pollStart = deferred();
  t.after(() => {
    configHold.resolve(externalBootstrap()); pollHold.resolve(json([]));
    ready.dispose(); polling.dispose(); loading.dispose(); client.dispose();
  });
  config.reply = () => externalBootstrap();
  assert.equal((await ready.readConfig()).success, true);
  assert.equal((await polling.readConfig()).success, true);
  config.reply = row => row.url === 'https://linux.do/latest.json' ?
    json({}, 404, { 'discourse-logged-out': '1' }) : row.url === 'https://linux.do/' ?
      (configStart.resolve(), configHold.promise) : (pollStart.resolve(), pollHold.promise);
  const bootstrapRead = loading.readConfig(), pollRead = polling.poll(clientId, 1, channels);
  await Promise.all([configStart.promise, pollStart.promise]);
  await client.getJson('/latest.json');
  for (const pending of [bootstrapRead, pollRead]) {
    const stopped = await settle(pending);
    assert.notEqual(stopped, 'still-pending', 'revocation must cancel all ports, not just the most recent one');
    assert.equal(stopped.error.failureKind, 'local_abort');
  }
  configHold.resolve(externalBootstrap({ 'set-cookie': '_t=late-old-token; Path=/; Secure' }));
  pollHold.resolve(json([{ message_id: 9 }]));
  await new Promise(setImmediate);
  assert.equal((await bootstrapRead).data, undefined);
  assert.equal((await pollRead).data, undefined);
  for (const port of [ready, polling, loading]) {
    assert.equal((await port.readConfig()).success, false);
    assert.equal((await port.poll(clientId, 2, channels)).success, false);
  }
  assert.equal(wire.length, 5, 'no new bootstrap or external dispatch after revocation');
  assert.ok(wire.every(row => row.handle.closed === 1 || row.handle.cancelled >= 1));
  assert.deepEqual(saved, [{ mode: 'cookie', authToken: undefined, sessionCookie: undefined }]);
});

for (const phase of ['bootstrap', 'forum poll']) test(`credential removal in a ${phase} rejects its own data and leaves the port terminal`, async t => {
  const { createPort, client, config, wire, saved } = fixture();
  const port = createPort();
  t.after(() => { port.dispose(); client.dispose(); });
  if (phase === 'forum poll') assert.equal((await port.readConfig()).success, true);
  const headers = { 'set-cookie': '_t=; Path=/; Max-Age=0; Secure' };
  config.reply = () => phase === 'bootstrap' ? externalBootstrap(headers) :
    json([{ channel: '/notification/42', message_id: 9, data: { unread_notifications: 7 } }], 200, headers);
  const result = phase === 'bootstrap' ? await port.readConfig() : await port.poll(clientId, 1, channels);
  assert.equal(result.success, false, 'a response which removes its own authority cannot grant config or message data');
  assert.equal(result.error.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
  assert.equal((await port.readConfig()).success, false);
  assert.equal((await port.poll(clientId, 2, channels)).success, false);
  assert.equal((await client.getJson('/latest.json')).success, false);
  assert.deepEqual(saved, [{ mode: 'cookie', authToken: undefined, sessionCookie: 'forum-session' }]);
  assert.equal(wire.length, phase === 'bootstrap' ? 1 : 2);
  assert.ok(wire.every(row => row.url.startsWith('https://linux.do/') && row.handle.closed === 1));
});

// A valid concurrent rotation must not revoke a ready grant, but a read sent with the old
// credential revision must not consume its late data/config or rotate the credentials back.
for (const phase of ['bootstrap', 'forum poll']) test(`late ${phase} from an older valid cookie revision is rejected without replay`, async t => {
  const { createPort, client, wire, saved, config } = fixture();
  const port = createPort(), hold = deferred(), start = deferred();
  t.after(() => { hold.resolve(json([])); port.dispose(); client.dispose(); });
  if (phase === 'forum poll') assert.equal((await port.readConfig()).success, true);
  config.reply = row => row.url === 'https://linux.do/latest.json' ?
    json({ ok: true }, 200, { 'set-cookie': '_t=rotated-token; Path=/; Secure' }) : (start.resolve(), hold.promise);
  const pending = phase === 'bootstrap' ? port.readConfig() : port.poll(clientId, 1, channels);
  await start.promise;
  assert.equal((await client.getJson('/latest.json')).success, true);
  const headers = { 'set-cookie': '_t=late-old-token; Path=/; Secure' };
  hold.resolve(phase === 'bootstrap' ? externalBootstrap(headers) : json([{ message_id: 9 }], 200, headers));
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.error.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
  const count = wire.length;
  await new Promise(setImmediate);
  assert.equal(wire.length, count, 'a stale read must not automatically bootstrap or replay');
  config.reply = () => json({ fresh: true });
  assert.equal((await client.getJson('/latest.json')).success, true);
  assert.equal(wire.at(-1).headers.Cookie, '_t=rotated-token; _forum_session=forum-session');
  assert.deepEqual(saved, [{ ...cookie, authToken: 'rotated-token' }]);
  if (phase === 'bootstrap') assert.equal((await port.poll(clientId, 2, channels)).success, false);
  assert.ok(wire.every(row => row.url.startsWith('https://linux.do/')));
});

for (const external of [false, true]) test(`${external ? 'external' : 'forum'} grant survives bootstrap Set-Cookie and later valid same-account rotation`, async () => {
  const { createPort, client, wire, saved, config } = fixture();
  config.reply = row => row.url === 'https://linux.do/' ? bootstrap(external ? 'https://bus.example.org/live/' : '/',
    { id: 42 }, 'shared-key', { 'set-cookie': ['_t=bootstrap-token; Path=/; Secure',
      '_forum_session=bootstrap-session; Path=/; Secure'] }) : json([]);
  const port = createPort();
  assert.equal((await port.readConfig()).success, true);
  assert.equal((await port.poll(clientId, 1, channels)).success, true);
  config.reply = () => json({ ok: true }, 200, { 'set-cookie': '_t=rotated-token; Path=/; Secure' });
  assert.equal((await client.getJson('/latest.json')).success, true);
  config.reply = () => json([]);
  assert.equal((await port.readConfig()).success, true);
  assert.equal((await port.poll(clientId, 2, channels)).success, true);
  if (external) {
    assert.equal(wire[3].headers.Cookie, undefined);
    assert.equal(wire[3].headers['X-Shared-Session-Key'], 'shared-key');
  } else assert.equal(wire[3].headers.Cookie, '_t=rotated-token; _forum_session=bootstrap-session');
  assert.equal((await client.getJson('/latest.json')).success, true);
  assert.equal(wire[4].headers.Cookie, '_t=rotated-token; _forum_session=bootstrap-session');
  assert.equal(wire.filter(row => row.url === 'https://linux.do/').length, 1);
  assert.deepEqual(saved, [{ mode: 'cookie', authToken: 'bootstrap-token', sessionCookie: 'bootstrap-session' },
    { mode: 'cookie', authToken: 'rotated-token', sessionCookie: 'bootstrap-session' }]);
  port.dispose(); client.dispose();
});

const lateCookies = [
  ['rotation', { 'set-cookie': '_t=late-old-token; Path=/; Secure' }],
  ['logged-out', { 'discourse-logged-out': '1' }],
  ['removal', { 'set-cookie': ['_t=; Path=/; Max-Age=0; Secure', '_forum_session=; Path=/; Max-Age=0; Secure'] }]
];
for (const phase of ['bootstrap', 'forum poll', 'external poll']) for (const [kind, headers] of lateCookies) {
  test(`stop immediately settles a held ${phase} without late credential ${kind}`, async t => {
    const { createPort, client, wire, saved, config } = fixture();
    const port = createPort();
    if (phase === 'external poll') config.reply = () => externalBootstrap();
    if (phase !== 'bootstrap') assert.equal((await port.readConfig()).success, true);
    const hold = deferred(), start = deferred();
    t.after(() => { hold.resolve(json([])); port.dispose(); client.dispose(); });
    config.reply = () => { start.resolve(); return hold.promise; };
    const pending = phase === 'bootstrap' ? port.readConfig() : port.poll(clientId, 1, channels);
    await start.promise;
    port.cancel();
    const result = await settle(pending);
    assert.notEqual(result, 'still-pending');
    assert.equal(result.error.failureKind, 'local_abort');
    assert.equal(wire.at(-1).handle.closed, 1);
    hold.resolve(phase === 'bootstrap' ? bootstrap('/', { id: 42 }, '', headers) : json([], 200, headers));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(saved.length, 0);
    assert.equal((await port.readConfig()).success, false);
    assert.equal((await port.poll(clientId, 2, channels)).success, false);
    config.reply = () => json({ fresh: true });
    assert.equal((await client.getJson('/latest.json')).success, true, 'cancelling a bus does not dispose its forum client');
    assert.equal(wire.at(-1).headers.Cookie, '_t=forum-token; _forum_session=forum-session');
    assert.equal(saved.length, 0, 'late response must neither notify nor silently alter credentials');
  });
}

for (const phase of ['bootstrap', 'external poll']) for (const kind of ['empty', 'rejected']) {
  test(`strict resolver ${kind} during ${phase} sends no request or system-DNS fallback`, async t => {
    const { createPort, client, config, wire, handles, lookups } = fixture();
    const port = createPort();
    t.after(() => { port.dispose(); client.dispose(); });
    if (phase === 'external poll') {
      config.reply = () => externalBootstrap();
      assert.equal((await port.readConfig()).success, true);
    }
    const count = handles.length;
    if (kind === 'empty') config.addresses = [];
    else config.dnsError = new Error('controlled resolver rejection');
    const result = phase === 'bootstrap' ? await port.readConfig() : await port.poll(clientId, 1, channels);
    assert.equal(result.success, false);
    assert.equal(result.error.failureKind, 'transport');
    if (kind === 'empty') assert.equal(result.error.suggestNetworkSettings, true);
    assert.equal(handles.length, count, 'failure must precede creating an RCP session');
    assert.equal(wire.length, phase === 'bootstrap' ? 0 : 1);
    assert.deepEqual(lookups.map(row => row[1]), phase === 'bootstrap' ? ['linux.do'] : ['linux.do', 'bus.example.org']);
  });
}

test('client invalidation cancels native bus even with a held DNS query and never resumes that old port', async () => {
  const { createPort, client, config, wire, invalidate } = fixture();
  const wait = deferred(); config.dnsWait = wait.promise;
  const port = createPort(), pending = port.readConfig();
  await Promise.resolve();
  invalidate();
  const result = await settle(pending);
  assert.notEqual(result, 'still-pending');
  assert.equal(result.error.failureKind, 'local_abort');
  wait.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(wire.length, 0);
  assert.equal((await port.readConfig()).success, false);
  client.dispose();
});

test('strict DNS failure never sends bootstrap or falls back; client disposal cancels an active poll', async () => {
  const { createPort, client, config, wire } = fixture();
  config.dns = undefined;
  const denied = createPort();
  assert.equal((await denied.readConfig()).success, false);
  assert.equal(wire.length, 0);
  denied.dispose();
  config.dns = '';
  const port = createPort();
  assert.equal((await port.readConfig()).success, true);
  const hold = deferred(), start = deferred();
  config.reply = () => { start.resolve(); return hold.promise; };
  const pending = port.poll(clientId, 1, channels); await start.promise;
  client.dispose();
  const result = await settle(pending);
  assert.notEqual(result, 'still-pending');
  assert.equal(result.error.failureKind, 'local_abort');
  assert.equal(wire.at(-1).handle.closed, 1);
  hold.resolve(json([]));
});
