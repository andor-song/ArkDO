import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDecoder, TextEncoder } from 'node:util';
import { uiFixture } from './helpers/arkui-vm.mjs';

// Execute the actual public reader, challenge detector, validator, system task
// and strict transport. Only the SDK wire and shared DNS lookup are controlled.
function fixture(strict) {
  const queue = [], requests = [], decodes = [];
  const settings = { decodeFails: false };
  const http = {
    RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string' },
    createHttp() {
      const row = { destroyed: 0 };
      return {
        enableAutoCookie(value) { row.cookies = value; },
        async request(url, options) {
          requests.push(Object.assign(row, { url, options, transport: 'system' }));
          return queue.shift();
        },
        destroy() { row.destroyed++; }
      };
    }
  };
  const rcp = {
    Request: class { constructor(url, method, headers) { Object.assign(this, { url, method, headers }); } },
    createSession() {
      return { cancel() {}, close() {}, async fetch(request) {
        requests.push({ ...request, transport: 'strict' });
        const reply = queue.shift();
        return { statusCode: reply.responseCode, headers: reply.header, body: reply.result };
      } };
    }
  };
  const f = uiFixture({ http, rcp, ArrayBuffer, Uint8Array,
    AppConstants: { BASE_URL: 'https://linux.do' }, PUBLIC_ORIGIN: 'https://linux.do',
    util: { TextDecoder: { create: () => ({ decodeToString(bytes) {
      decodes.push(bytes);
      if (settings.decodeFails) throw Error('private decoder details');
      return new TextDecoder().decode(bytes);
    } }) } }
  });
  for (const name of ['NetworkTypes', 'NetworkResults', 'ChallengeDetector', 'PublicDnsPolicy',
    'PublicForumPath', 'PublicReadTask', 'StrictDohRequest', 'PublicJsonRequest']) f.load('services/network/' + name);
  f.load('services/topic/PublicPageValidator');
  const dns = strict ? { endpoint: 'https://dns.test/query' } : '';
  const resolver = { async resolve() { return ['192.0.2.1']; } };
  const reader = new (f.run('PublicJsonRequest'))(() => dns, resolver);
  const respond = (body, status = 200, headers = {}) => queue.push({ responseCode: status,
    header: { 'content-type': 'application/json', ...headers },
    result: strict ? new TextEncoder().encode(body).buffer : body });
  return { f, reader, respond, requests, decodes, settings,
    validator: () => new (f.run('PublicPageValidator'))(),
    required: f.run('ChallengeState.REQUIRED'), none: f.run('ChallengeState.NONE') };
}

for (const strict of [false, true]) {
  const transport = strict ? 'strict DoH bytes' : 'system response strings';
  test('public ' + transport + ' propagates header and HTML challenges before JSON parsing', async () => {
    const x = fixture(strict);
    const cases = [
      [403, { 'CF-Mitigated': 'challenge' }, '{"private":"header-body"}', 'challenge'],
      [200, { 'CF-Mitigated': '  bypass, CHALLENGE ' }, '{"private":"header-body"}', 'challenge'],
      [403, { 'content-type': 'text/html' }, '<html><title>Just a moment...</title><body>private-markup</body></html>'],
      [200, { 'content-type': 'text/html' }, '<html><form id="challenge-form">private-markup</form></html>'],
      [200, {}, '<html><script>window._cf_chl_opt = { secret: "private-markup" };</script></html>']
    ];
    let parsed = 0;
    for (const [status, headers, body, cfMitigated] of cases) {
      const validator = x.validator();
      x.respond(body, status, { etag: '"challenge"', ...headers });
      const result = await x.reader.read('/latest.json', () => { parsed++; return {}; }, validator);
      assert.equal(result.success, false);
      assert.equal(result.statusCode, status);
      assert.equal(result.challengeState, x.required);
      assert.equal(result.error.requiresChallenge, true);
      assert.equal(result.error.code, x.f.run('NetworkErrorCode.CHALLENGE_REQUIRED'));
      assert.equal(result.error.cfMitigated, cfMitigated);
      assert.doesNotMatch(JSON.stringify(result), /private|header-body/);
      assert.equal(validator.take('/latest.json', strict ? 'strict:https://dns.test/query' : ''), undefined);
    }
    assert.equal(parsed, 0, 'challenge bodies never reach the JSON parser');
    assert.equal(x.requests.length, cases.length, 'no automatic retry or alternate transport');
    assert.equal(x.decodes.length, strict ? cases.length : 0, 'strict response bytes are decoded only once');
    for (const request of x.requests) {
      assert.equal(request.transport, strict ? 'strict' : 'system');
      assert.equal(request.url, 'https://linux.do/latest.json');
      if (!strict) { assert.equal(request.cookies, false); assert.equal(request.destroyed, 1); }
    }
  });

  test('public ' + transport + ' keeps ordinary denial, HTML and challenge text in JSON distinct', async () => {
    const x = fixture(strict);
    for (const [status, headers, body] of [
      [403, {}, '{"error":"private-denial"}'],
      [200, { 'content-type': 'text/html' }, '<html><title>Linux.DO</title>Cloudflare<script src="/cdn-cgi/scripts/jsd/main.js"></script></html>']
    ]) {
      x.respond(body, status, headers);
      const result = await x.reader.read('/latest.json', () => { throw Error('must not parse'); });
      assert.equal(result.success, false);
      assert.equal(result.challengeState, x.none);
      assert.equal(result.error.requiresChallenge, false);
      assert.equal(result.error.cfMitigated, undefined);
    }
    const data = { title: 'Just a moment...', cooked: '<form id="challenge-form">Cloudflare</form>' };
    x.respond(JSON.stringify(data));
    let parsed = 0;
    const result = await x.reader.read('/latest.json', raw => { parsed++; return JSON.parse(raw); });
    assert.equal(result.success, true);
    assert.equal(result.challengeState, x.none);
    assert.deepEqual(result.data, data);
    assert.equal(parsed, 1);
    assert.equal(x.decodes.length, strict ? 3 : 0);
  });
}

test('public strict decode errors preserve header challenges and safely deny unreadable bodies', async () => {
  const x = fixture(true);
  x.settings.decodeFails = true;
  x.respond('private-bytes', 200, { 'cf-mitigated': 'challenge' });
  const challenge = await x.reader.read('/latest.json', () => { throw Error('must not parse'); });
  assert.equal(challenge.challengeState, x.required);
  assert.equal(challenge.error.requiresChallenge, true);
  assert.equal(challenge.error.cfMitigated, 'challenge');
  x.respond('private-bytes');
  const denied = await x.reader.read('/latest.json', () => { throw Error('must not parse'); });
  assert.equal(denied.success, false);
  assert.equal(denied.challengeState, x.none);
  assert.equal(denied.error.requiresChallenge, false);
  assert.doesNotMatch(JSON.stringify([challenge, denied]), /private/);
  assert.equal(x.decodes.length, 2);
});
