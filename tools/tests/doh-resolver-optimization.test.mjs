import assert from 'node:assert/strict';
import nodeTest from 'node:test';
const test = (name, body) => nodeTest(name, { timeout: 1000 }, body);
import { uiFixture } from './helpers/arkui-vm.mjs';

const endpoint = 'https://dns.test/dns-query?profile=private';
const ip4 = '192.0.2.42', ip6 = '2001:db8:0:0:0:0:0:2a';
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject }; };
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

// Independent RFC 1035 answer records; the real resolver still constructs and
// checks the question, request method, MIME, response wire, TTL and ownership.
function reply(request, { empty = false, last = 42, header = {}, status = 200 } = {}) {
  const type = request.type;
  const data = type === 1 ? [192, 0, 2, last] : [32, 1, 13, 184, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, last];
  const record = [192, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, data.length, ...data];
  const body = Uint8Array.from([...request.packet, ...(empty ? [] : record)]);
  body[2] = 0x81; body[3] = 0x80; body[7] = empty ? 0 : 1;
  return { responseCode: status, header: { 'content-type': 'application/dns-message', ...header }, result: body.buffer };
}
function fixture() {
  let now = 1000, nextTimer = 0;
  const timers = new Map(), requests = [], control = { respond: request => reply(request) };
  const http = { RequestMethod: { GET: 'GET', POST: 'POST' }, HttpDataType: { ARRAY_BUFFER: 2 }, createHttp() {
    const request = { destroyed: 0 }; requests.push(request);
    return { enableAutoCookie(enabled) { request.autoCookie = enabled; }, destroy() { request.destroyed++; },
      async request(url, options) {
        const packet = options.method === 'POST' ? new Uint8Array(options.extraData) :
          Uint8Array.from(Buffer.from(new URL(url).searchParams.get('dns'), 'base64url'));
        Object.assign(request, { url, options, packet, type: packet.at(-3) });
        return control.respond(request);
      } };
  } };
  const util = { Type: { BASIC: 0 }, Base64Helper: class {
    encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
  } };
  const f = uiFixture({ http, util, ArrayBuffer, Uint8Array, DataView, Date: { now: () => now },
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout: id => timers.delete(id) });
  for (const name of ['topic/PublicPageValidator', 'network/DnsWire', 'network/PublicReadTask', 'network/DohResolver']) {
    f.load('services/' + name);
  }
  const Resolver = f.run('DohResolver');
  return { Resolver, requests, control, timers, make: () => new Resolver(), async advance(ms) {
    now += ms;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    await settle();
  } };
}

// Breaks caught: per-owner caches and disposal clearing usable DNS force every
// recreated native image/media owner through another network lookup.
test('DoH cache is process-shared, endpoint-isolated, bounded, and survives owner disposal', async () => {
  const f = fixture(), first = f.make();
  assert.deepEqual([...(await first.resolve(endpoint, 'linux.do'))], [ip4, ip6]); first.dispose();
  const second = f.make(); assert.deepEqual([...(await second.resolve(endpoint, 'linux.do'))], [ip4, ip6]);
  assert.equal(f.requests.length, 2, 'a replacement owner must reuse both valid families');
  await second.resolve('https://other.test/dns-query', 'linux.do'); assert.equal(f.requests.length, 4);
  for (let i = 0; i < 33; i++) await second.resolve(endpoint, `host${i}.linux.do`);
  const before = f.requests.length;
  await second.resolve(endpoint, 'host32.linux.do'); assert.equal(f.requests.length, before);
  await second.resolve(endpoint, 'host0.linux.do'); assert.equal(f.requests.length, before + 2, 'old cache entries must be evicted');
  second.dispose(); assert.ok(f.requests.every(request => request.destroyed === 1));
});

test('DoH first nonempty family starts a 150ms grace and late family still warms shared cache', async () => {
  const f = fixture(), held = deferred(), resolver = f.make();
  f.control.respond = async request => { if (request.type === 28) await held.promise; return reply(request); };
  let result;
  const pending = resolver.resolve(endpoint, 'linux.do').then(value => { result = [...value]; }); await settle();
  assert.equal(f.requests.length, 2); assert.equal(result, undefined);
  await f.advance(149); assert.equal(result, undefined); await f.advance(1); await pending;
  assert.deepEqual(result, [ip4]); assert.equal(f.requests[1].destroyed, 0, 'late DNS must continue in background');
  held.resolve(); await settle();
  assert.deepEqual([...(await f.make().resolve(endpoint, 'linux.do'))], [ip4, ip6]);
  assert.equal(f.requests.length, 2); resolver.dispose();
});

test('DoH grace includes a timely second family in canonical A then AAAA order', async () => {
  const f = fixture(), held = deferred(), resolver = f.make();
  f.control.respond = async request => { if (request.type === 1) await held.promise; return reply(request); };
  let result; const pending = resolver.resolve(endpoint, 'linux.do').then(value => { result = [...value]; }); await settle();
  await f.advance(149); assert.equal(result, undefined); held.resolve(); await pending;
  assert.deepEqual(result, [ip4, ip6]); assert.equal(f.timers.size, 0); resolver.dispose();
});

test('DoH an empty first family waits for the other without starting grace', async () => {
  const f = fixture(), held = deferred(), resolver = f.make();
  f.control.respond = async request => { if (request.type === 28) await held.promise; return reply(request, { empty: request.type === 1 }); };
  let result; const pending = resolver.resolve(endpoint, 'linux.do').then(value => { result = [...value]; }); await settle();
  await f.advance(5000); assert.equal(result, undefined); assert.equal(f.timers.size, 0);
  held.resolve(); await pending; assert.deepEqual(result, [ip6]); resolver.dispose();
});

test('AUTO bounds the entire lookup, detaches both stalled families, and never caches their late responses', async () => {
  const f = fixture(), held = deferred(), resolver = f.make(), timing = {};
  f.control.respond = async req => { await held.promise; return reply(req); };
  let result;
  resolver.resolve(endpoint, 'linux.do', true, timing).then(ips => { result = [...ips]; });
  await f.advance(2499); assert.equal(result, undefined); assert.equal(f.requests.length, 2);
  await f.advance(1); assert.deepEqual(result, []); assert.equal(timing.lookupTimedOut, true);
  assert.ok(f.requests.every(req => req.destroyed === 1)); assert.equal(f.timers.size, 0);
  held.resolve(); await settle();
  f.control.respond = req => reply(req, { last: 43 });
  assert.deepEqual([...(await resolver.resolve(endpoint, 'linux.do', true))], ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']);
  assert.equal(f.requests.length, 4); assert.equal(f.timers.size, 0);
});

test('AUTO expiry cannot cancel another strict or later AUTO subscriber to the same packets', async () => {
  const f = fixture(), held = deferred(), resolver = f.make();
  f.control.respond = async req => { await held.promise; return reply(req); };
  const early = {}, later = {};
  const a = resolver.resolve(endpoint, 'linux.do', true, early);
  await f.advance(1000);
  const b = resolver.resolve(endpoint, 'linux.do', true, later);
  const c = f.make().resolve(endpoint, 'linux.do', false);
  await f.advance(1500); assert.equal(early.lookupTimedOut, true); assert.deepEqual([...(await a)], []);
  assert.equal(f.requests.length, 2); assert.ok(f.requests.every(req => req.destroyed === 0));
  held.resolve(); assert.deepEqual([...(await b)], [ip4, ip6]); assert.deepEqual([...(await c)], [ip4, ip6]);
  assert.notEqual(later.lookupTimedOut, true); assert.equal(f.timers.size, 0);
});

test('AUTO boundary uses the available address instead of fallback and keeps late AAAA cache fill', async () => {
  const f = fixture(), a = deferred(), aaaa = deferred(), timing = {};
  f.control.respond = async req => { await (req.type === 1 ? a.promise : aaaa.promise); return reply(req); };
  let result;
  f.make().resolve(endpoint, 'linux.do', true, timing).then(ips => { result = [...ips]; });
  await f.advance(2440); a.resolve(); await settle(); assert.equal(result, undefined);
  await f.advance(60); assert.deepEqual(result, [ip4]); assert.notEqual(timing.lookupTimedOut, true);
  assert.equal(f.requests[1].destroyed, 0); aaaa.resolve(); await settle();
  assert.deepEqual([...(await f.make().resolve(endpoint, 'linux.do'))], [ip4, ip6]);
  assert.equal(f.requests.length, 2); assert.equal(f.timers.size, 0);
});

test('AUTO timeout also covers GET to POST transition and never replays a late GET', async () => {
  const f = fixture(), a = deferred(), aaaa = deferred(), timing = {};
  f.control.respond = async req => {
    await (req.type === 1 && req.options.method === 'GET' ? a.promise : aaaa.promise);
    return reply(req, { status: req.options.method === 'GET' ? 405 : 200 });
  };
  const pending = f.make().resolve(endpoint, 'linux.do', true, timing);
  await f.advance(2200); a.resolve(); await settle();
  assert.deepEqual(f.requests.map(req => req.options.method), ['GET','GET','POST']);
  await f.advance(300); assert.equal(timing.lookupTimedOut, true); assert.deepEqual([...(await pending)], []);
  aaaa.resolve(); await settle(); assert.equal(f.requests.length, 3);
  assert.ok(f.requests.every(req => req.destroyed === 1)); assert.equal(f.timers.size, 0);
});

test('cancellation and reconfiguration remove the AUTO clock without reporting a timeout', async () => {
  for (const reset of [false, true]) {
    const f = fixture(), resolver = f.make(), timing = {};
    f.control.respond = () => new Promise(() => {});
    const task = resolver.resolve(endpoint, 'linux.do', true, timing); await settle();
    assert.equal(f.timers.size, 1);
    if (reset) f.Resolver.invalidateConfiguration(); else resolver.cancelPending();
    assert.deepEqual([...(await task)], []); assert.equal(f.timers.size, 0);
    await f.advance(5000); assert.notEqual(timing.lookupTimedOut, true);
    assert.ok(f.requests.every(req => req.destroyed === 1));
  }
});

test('DoH local cancellation settles immediately, preserves shared cache, and cannot revive old pending work', async () => {
  const f = fixture(), resolver = f.make(); await resolver.resolve(endpoint, 'linux.do');
  const held = deferred(); f.control.respond = async request => { await held.promise; return reply(request); };
  const pending = resolver.resolve(endpoint, 'pending.linux.do'); await settle(); resolver.cancelPending();
  assert.deepEqual([...(await pending)], []); assert.equal(f.timers.size, 0);
  assert.ok(f.requests.every(request => request.destroyed === 1));
  assert.deepEqual([...(await f.make().resolve(endpoint, 'linux.do'))], [ip4, ip6]); assert.equal(f.requests.length, 4);
  f.control.respond = request => reply(request, { last: 43 });
  assert.deepEqual([...(await resolver.resolve(endpoint, 'pending.linux.do'))], ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']);
  held.resolve(); await settle();
  assert.deepEqual([...(await f.make().resolve(endpoint, 'pending.linux.do'))], ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']);
  assert.equal(f.requests.length, 6); resolver.dispose();
});

test('DoH configuration invalidation prevents old completions from repopulating the shared cache', async () => {
  const f = fixture(), old = f.make(), held = deferred();
  f.control.respond = async request => { await held.promise; return reply(request); };
  const pending = old.resolve(endpoint, 'linux.do'); await settle(); f.Resolver.invalidateConfiguration();
  f.control.respond = request => reply(request, { last: 43 });
  assert.deepEqual([...(await f.make().resolve(endpoint, 'linux.do'))], ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']);
  held.resolve(); assert.deepEqual([...(await pending)], []);
  assert.deepEqual([...(await f.make().resolve(endpoint, 'linux.do'))], ['192.0.2.43', '2001:db8:0:0:0:0:0:2b']);
  assert.equal(f.requests.length, 4); old.dispose();
});

for (const value of ['2.9', '"2.9"']) test(`DoH max-age=${value} is floored before subtracting Age`, async () => {
  const f = fixture(), resolver = f.make();
  f.control.respond = request => reply(request, { header: { 'cache-control': `public, max-age=${value}`, age: '1' } });
  await resolver.resolve(endpoint, 'linux.do'); await f.advance(999); await f.make().resolve(endpoint, 'linux.do');
  assert.equal(f.requests.length, 2); await f.advance(1); await resolver.resolve(endpoint, 'linux.do');
  assert.equal(f.requests.length, 4); resolver.dispose();
});

for (const headers of [
  { 'cache-control': 'max-age=0.9' }, { 'cache-control': 'max-age=0.99999999999999999' },
  { 'cache-control': 'max-age=-1.2' }, { 'cache-control': 'max-age=2.9x' },
  { 'cache-control': 'max-age=1.2, max-age=2.9' }, { 'cache-control': 'max-age=2.9, no-cache' },
  { 'cache-control': 'max-age=2.9, no-store' }, { 'cache-control': 'max-age=2.9', 'Cache-Control': 'max-age=2.9' },
  { 'cache-control': 'max-age=2.9', age: '-1' }, { 'cache-control': 'max-age=2.9', age: '0', Age: '0' }
]) test(`DoH rejects cache restrictions ${JSON.stringify(headers)}`, async () => {
  const f = fixture(), resolver = f.make(); f.control.respond = request => reply(request, { header: headers });
  await resolver.resolve(endpoint, 'linux.do'); await resolver.resolve(endpoint, 'linux.do');
  assert.equal(f.requests.length, 4); resolver.dispose();
});

for (const status of [405, 501]) test(`DoH GET ${status} retries once using raw RFC 8484 POST and remembers the endpoint`, async () => {
  const f = fixture(), resolver = f.make();
  f.control.respond = request => reply(request, { status: request.options.method === 'GET' ? status : 200 });
  assert.deepEqual([...(await resolver.resolve(endpoint, 'linux.do'))], [ip4, ip6]);
  assert.deepEqual(f.requests.map(request => request.options.method), ['GET', 'GET', 'POST', 'POST']);
  for (const request of f.requests.filter(request => request.options.method === 'POST')) {
    assert.equal(request.url, endpoint); assert.ok(request.options.extraData instanceof ArrayBuffer);
    assert.equal(request.options.header['Content-Type'], 'application/dns-message');
    assert.deepEqual([...new Uint8Array(request.options.extraData)], [...f.requests.find(first => first.type === request.type).packet]);
  }
  await f.make().resolve(endpoint, 'other.linux.do');
  assert.deepEqual(f.requests.slice(4).map(request => request.options.method), ['POST', 'POST']);
  await resolver.resolve('https://other.test/dns-query', 'linux.do');
  assert.deepEqual(f.requests.slice(6, 8).map(request => request.options.method), ['GET', 'GET']);
  for (const request of f.requests) {
    assert.equal(request.autoCookie, false); assert.equal(request.options.usingCache, false);
    assert.equal(request.options.usingProxy, false); assert.equal(request.options.maxRedirects, 0);
    assert.equal(request.options.maxLimit, 65535); assert.equal(request.options.expectDataType, 2);
    assert.equal(request.options.header.Accept, 'application/dns-message'); assert.equal(request.destroyed, 1);
  }
  f.Resolver.invalidateConfiguration(); await resolver.resolve(endpoint, 'fresh.linux.do');
  assert.deepEqual(f.requests.slice(-4, -2).map(request => request.options.method), ['GET', 'GET']); resolver.dispose();
});

for (const status of [301, 403, 404, 500, 503]) test(`DoH HTTP ${status} does not trigger POST fallback`, async () => {
  const f = fixture(), resolver = f.make(); f.control.respond = request => reply(request, { status });
  assert.deepEqual([...(await resolver.resolve(endpoint, 'linux.do'))], []);
  assert.deepEqual(f.requests.map(request => request.options.method), ['GET', 'GET']); resolver.dispose();
});

test('DoH POST rejection ends fallback and cancellation never starts a late POST', async () => {
  const f = fixture(), resolver = f.make(); f.control.respond = request => reply(request, { status: 405 });
  assert.deepEqual([...(await resolver.resolve(endpoint, 'linux.do'))], []); assert.equal(f.requests.length, 4);
  f.Resolver.invalidateConfiguration(); const held = deferred();
  f.control.respond = async request => { await held.promise; return reply(request, { status: 405 }); };
  const pending = resolver.resolve(endpoint, 'pending.linux.do'); await settle(); resolver.cancelPending();
  assert.deepEqual([...(await pending)], []); held.resolve(); await settle(); assert.equal(f.requests.length, 6);
  assert.ok(f.requests.every(request => request.destroyed === 1)); resolver.dispose();
});

test('cold owners coalesce both families and cancellation only detaches that owner', async () => {
  const f = fixture(), gate = deferred(), a = f.make(), b = f.make();
  f.control.respond = async req => { await gate.promise; return reply(req); };
  const first = a.resolve(endpoint, 'linux.do'), second = b.resolve(endpoint, 'linux.do'); await settle();
  assert.equal(f.requests.length, 2); a.dispose(); assert.deepEqual([...(await first)], []);
  assert.ok(f.requests.every(req => !req.destroyed)); gate.resolve(); assert.deepEqual([...(await second)], [ip4, ip6]);
  assert.ok(f.requests.every(req => req.destroyed === 1)); b.dispose();
});

test('last subscriber or policy invalidation destroys pending DNS without waiting for the SDK', async () => {
  for (const reset of [true, false]) {
    const f = fixture(), a = f.make(), b = f.make(); f.control.respond = () => new Promise(() => {});
    const pending = [a.resolve(endpoint, 'linux.do'), b.resolve(endpoint, 'linux.do')]; await settle();
    if (reset) f.Resolver.invalidateConfiguration(); else { a.cancelPending(); b.cancelPending(); }
    assert.equal(f.requests.length, 2); assert.ok(f.requests.every(req => req.destroyed === 1));
    for (const result of await Promise.all(pending)) assert.deepEqual([...result], []);
  }
});

test('AAAA can win the grace window and slow A can fill the next read', async () => {
  const f = fixture(), gate = deferred(), resolver = f.make();
  f.control.respond = async req => { if (req.type === 1) await gate.promise; return reply(req); };
  const pending = resolver.resolve(endpoint, 'linux.do'); await settle(); await f.advance(150);
  assert.deepEqual([...(await pending)], [ip6]); gate.resolve(); await settle();
  assert.deepEqual([...(await resolver.resolve(endpoint, 'linux.do'))], [ip4, ip6]); assert.equal(f.requests.length, 2);
});

test('failed or malformed POST does not pin the next lookup to POST', async () => {
  for (const status of [503, 200]) {
    const f = fixture(); f.control.respond = req => req.options.method === 'GET' ? reply(req, { status: 405 }) :
      { ...reply(req, { status }), result: new ArrayBuffer(0) };
    await f.make().resolve(endpoint, 'linux.do'); f.control.respond = req => reply(req);
    await f.make().resolve(endpoint, 'linux.do'); assert.deepEqual(f.requests.slice(4).map(r => r.options.method), ['GET','GET']);
  }
});
