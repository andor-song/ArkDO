import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const origin = 'https://linux.do';
const upload = `${origin}/uploads/short-url/AbCd123.mp4`;
const cdn = 'https://cdn3.ldstatic.com/original/4X/a/b/c/abc123.mp4';
const path = name => new URL(`../../entry/src/main/ets/services/network/${name}.ets`, import.meta.url);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject }; };

function fixture() {
  for (const name of ['RcpSessionPool', 'NativeMediaAddress', 'NativeBinaryTransport']) {
    assert.ok(existsSync(path(name)), `${name} must provide the native streaming path`);
  }
  const state = { dns: { endpoint: 'https://dns.test/dns-query' }, owned: true };
  const wire = [], lookups = [], closed = [], writes = [];
  const control = { addresses: ['192.0.2.42'], body: Uint8Array.from([1, 2, 3]).buffer,
    status: 200, headers: { 'content-type': 'video/mp4' } };
  class DohResolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); return control.resolve ? control.resolve() : control.addresses; }
    cancelPending() {} dispose() {}
  }
  const rcp = {
    Request: class { constructor(url, method, headers) { Object.assign(this, { url, method, headers }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const id = wire.length;
      return { cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { closed.push(id); }, async fetch(request) {
        const config = request.configuration ?? sessionConfiguration;
        wire.push({ request, config });
        config.tracing?.httpEventsHandler?.onHeaderReceive?.(control.headers, request);
        if (control.reply) return control.reply(request, config);
        await request.destination(control.body);
        return { statusCode: control.status, headers: control.headers };
      } };
    }
  };
  const f = uiFixture({ rcp, DohResolver, Uint8Array, ArrayBuffer, setTimeout, clearTimeout });
  // Preserve each module's lexical scope; the two transports have independent private budgets.
  for (const name of ['RcpSessionPool', 'PublicDnsPolicy', 'NativeRcpTransport', 'NativeMediaAddress', 'NativeBinaryTransport']) {
    const source = readEts(`services/network/${name}`);
    const exports = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => { ${source
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '')}; return { ${exports.join(', ')} }; })()`));
  }
  const Address = f.run('NativeMediaAddress');
  const Transport = f.run('NativeBinaryTransport');
  const Code = f.run('NativeTransportCode');
  const transport = new Transport(() => state.dns, () => state.owned);
  const get = (url = upload, kind = 'file', headers = {}) => transport.get(Address.parse(url), kind, headers,
    bytes => writes.push(new Uint8Array(bytes).slice()));
  return { ...f, state, wire, lookups, closed, writes, control, Address, Transport, Code, transport, get };
}

test('native media address accepts only the forum upload/avatar and known CDN media namespaces', () => {
  const { Address } = fixture();
  for (const value of [upload, cdn, '/uploads/default/original/4X/a/b/c/abc.pdf?dl=1',
    `${origin}/user_avatar/linux.do/alice/120/123_2.png`,
    `${origin}/letter_avatar_proxy/v4/letter/a/abcdef/96.png`]) {
    const target = Address.parse(value);
    assert.ok(target, value);
    assert.equal(target.forum, target.url.startsWith(origin + '/'));
    assert.ok(target.url.startsWith('https://'));
  }
});

for (const url of ['http://linux.do/uploads/short-url/a.mp4', '//evil.test/uploads/a.mp4',
  'https://linux.do.evil.test/uploads/short-url/a.mp4', 'https://linux.do@evil.test/uploads/a.mp4',
  'https://linux.do:444/uploads/short-url/a.mp4', `${origin}/session/current.json`,
  `${origin}/uploads/../admin/a.mp4`, `${origin}/uploads/short-url/%2e%2e/a.mp4`,
  `${origin}/uploads/short-url/a%2Fb.mp4`, `${origin}/uploads/short-url/a.mp4#x`,
  `${origin}/uploads/short-url/a.mp4?x=%0aCookie:evil`,
  'https://cdn3.ldstatic.com/admin/a.mp4', 'file:///uploads/a.mp4', 'https://127.0.0.1/uploads/a.mp4']) {
  test(`native media address rejects unsafe or non-media target: ${url}`, () => {
    const { Address } = fixture();
    assert.equal(Address.parse(url), undefined);
  });
}

test('binary GET streams through the SDK destination, preserves system TLS and applies selected strict DoH before dispatch', async () => {
  const f = fixture();
  const result = await f.get(upload, 'file', { Cookie: '_t=forum', 'User-Api-Key': 'key', 'User-Agent': 'Visible verification UA' });
  assert.equal(result.status, 200);
  assert.equal(result.bytes, 3);
  assert.deepEqual(Array.from(f.writes[0]), [1, 2, 3]);
  assert.equal(f.lookups[0][1], 'linux.do');
  assert.equal(f.wire[0].request.method, 'GET');
  assert.equal(f.wire[0].request.headers.Cookie, '_t=forum');
  assert.equal(f.wire[0].request.headers['User-Agent'], 'Visible verification UA');
  assert.equal(typeof f.wire[0].request.destination, 'function');
  const config = f.wire[0].config;
  assert.equal(config.security.remoteValidation, 'system');
  assert.equal(config.transfer.autoRedirect, false);
  assert.equal(config.proxy, 'no-proxy');
  assert.equal(config.dns.happyEyeballOnDnsRule, true);
  assert.deepEqual(Array.from(config.dns.dnsRules('linux.do', 443)), ['192.0.2.42']);
  assert.equal(config.dns.dnsRules('evil.test', 443).length, 0);
  assert.equal(f.closed.length, 0);
});

test('CDN reads never receive forum, OAuth or arbitrary caller headers', async () => {
  const f = fixture();
  await f.get(cdn, 'file', { Cookie: '_t=secret', Authorization: 'Bearer secret', 'User-Api-Key': 'secret',
    'User-Api-Client-Id': 'client', 'User-Agent': 'Visible verification UA', Referer: 'https://linux.do/private', 'X-CSRF-Token': 'secret',
    'X-Anything': 'secret', Accept: 'video/*' });
  const headers = f.wire[0].request.headers;
  assert.deepEqual(Object.keys(headers).sort(), ['Accept', 'Cache-Control']);
  assert.equal(headers.Accept, 'video/*');
  assert.equal(f.lookups[0][1], 'cdn3.ldstatic.com');
});

test('invalid headers and an absent target cannot initiate DNS or network I/O', async () => {
  const f = fixture();
  await assert.rejects(f.get(upload, 'file', { Cookie: 'x\r\nX: bad' }), e => e.code === f.Code.BAD_TARGET);
  await assert.rejects(f.get('https://evil.test/a.mp4'), e => e.code === f.Code.BAD_TARGET);
  assert.equal(f.lookups.length, 0);
  assert.equal(f.wire.length, 0);
});

test('DoH OFF uses system DNS; AUTO may fall back; strict and missing policies fail closed', async () => {
  for (const mode of ['', 'https://dns.test/dns-query', { endpoint: 'https://dns.test/dns-query' }, undefined]) {
    const f = fixture();
    f.state.dns = mode;
    f.control.addresses = [];
    if (mode === '' || typeof mode === 'string') {
      await f.get();
      assert.equal(f.wire.length, 1);
      assert.equal(f.wire[0].config.dns, undefined);
      assert.equal(f.lookups.length, mode === '' ? 0 : 1);
    } else {
      await assert.rejects(f.get(), e => e.code === f.Code.BAD_DNS);
      assert.equal(f.wire.length, 0);
    }
    f.transport.dispose();
  }
});

test('cancellation during DNS promptly releases the caller and suppresses late dispatch even after owner ABA', async () => {
  const f = fixture(), dns = deferred();
  f.control.resolve = () => dns.promise;
  const pending = f.get();
  f.transport.cancelPending();
  await assert.rejects(pending, e => e.code === f.Code.CANCELLED);
  f.state.owned = false;
  f.state.owned = true;
  dns.resolve(['192.0.2.42']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.wire.length, 0);
});

test('disposal during a hung SDK request settles immediately; late callbacks cannot write or complete', async () => {
  const f = fixture(), reply = deferred();
  f.control.reply = () => reply.promise;
  const pending = f.get();
  while (!f.wire.length) await new Promise(resolve => setImmediate(resolve));
  f.transport.dispose();
  await assert.rejects(pending, e => e.code === f.Code.CANCELLED);
  assert.equal(f.closed.length, 1);
  assert.throws(() => f.wire[0].request.destination(new Uint8Array([9]).buffer), e => e.code === f.Code.CANCELLED);
  reply.resolve({ statusCode: 200, headers: {} });
  assert.equal(f.writes.length, 0);
  await assert.rejects(f.get(), e => e.code === f.Code.CANCELLED);
});

test('selected DoH changes after dispatch reject bytes rather than leaking stale data to the sink', async () => {
  const f = fixture();
  f.control.reply = async request => {
    f.state.dns = '';
    request.destination(new Uint8Array([9]).buffer);
    return { statusCode: 200, headers: {} };
  };
  await assert.rejects(f.get(), e => e.code === f.Code.CANCELLED);
  assert.equal(f.writes.length, 0);
});

test('image byte cap is 4 MiB and streams reject before an excessive chunk reaches the sink', async () => {
  const f = fixture();
  f.control.body = new ArrayBuffer(4 * 1024 * 1024 + 1);
  await assert.rejects(f.get(upload, 'image'), e => e.code === f.Code.TOO_LARGE);
  assert.equal(f.writes.length, 0);
  assert.equal(f.wire.length, 1, 'no automatic replay');
});

test('binary file cap is 256 MiB and cannot raise the separate JSON response cap', async () => {
  const f = fixture();
  f.control.reply = async request => {
    const chunk = new ArrayBuffer(1024 * 1024);
    for (let i = 0; i < 257; i++) request.destination(chunk);
    return { statusCode: 200, headers: {} };
  };
  // Count bytes without retaining a 256 MiB test fixture.
  let bytes = 0;
  const pending = f.transport.get(f.Address.parse(upload), 'file', {}, data => { bytes += data.byteLength; });
  await assert.rejects(pending, e => e.code === f.Code.TOO_LARGE);
  assert.equal(bytes, 256 * 1024 * 1024);
  const jsonTransport = f.run("new NativeRcpTransport('https://linux.do', () => '', () => true)");
  f.control.reply = async () => ({ statusCode: 200, headers: {}, body: new ArrayBuffer(5 * 1024 * 1024 + 1) });
  await assert.rejects(jsonTransport.fetch('/latest.json', 'GET', {}), e => e.code === f.Code.TOO_LARGE);
});

for (const { kind, chunks, expectedBytes } of [
  { kind: 'image', chunks: 4, expectedBytes: 4194304 },
  { kind: 'file', chunks: 256, expectedBytes: 268435456 }
]) {
  test(`${kind} reports its exact byte cap when the synchronous sink transfers every chunk`, async () => {
    const f = fixture();
    f.control.reply = async request => {
      for (let i = 0; i < chunks; i++) {
        const chunk = new Uint8Array(1024 * 1024);
        if (i === 0) chunk.fill(7, 0, 4096);
        request.destination(chunk.buffer);
      }
      return { statusCode: 200, headers: {} };
    };
    let bytes = 0, calls = 0;
    const result = await f.transport.get(f.Address.parse(upload), kind, {}, data => {
      bytes += data.byteLength;
      calls++;
      // Transfer ownership for real; retain neither source nor destination chunks.
      structuredClone(data, { transfer: [data] });
      assert.equal(data.byteLength, 0);
    });
    assert.equal(result.status, 200);
    assert.equal(bytes, expectedBytes);
    assert.equal(result.bytes, expectedBytes);
    assert.equal(calls, chunks);
    assert.equal(result.prefix.byteLength, 4096);
    assert.ok(new Uint8Array(result.prefix).every(value => value === 7));
    assert.equal(f.wire.length, 1, 'no automatic replay');
    assert.equal(f.closed.length, 0, 'retain the routed session for another transfer');
  });

  test(`${kind} rejects the first excess byte before it reaches a transferring sink`, async () => {
    const f = fixture();
    f.control.reply = async request => {
      for (let i = 0; i < chunks; i++) request.destination(new ArrayBuffer(1024 * 1024));
      request.destination(new ArrayBuffer(1));
      return { statusCode: 200, headers: {} };
    };
    let bytes = 0, calls = 0;
    await assert.rejects(f.transport.get(f.Address.parse(upload), kind, {}, data => {
      bytes += data.byteLength;
      calls++;
      structuredClone(data, { transfer: [data] });
      assert.equal(data.byteLength, 0);
    }), e => e.code === f.Code.TOO_LARGE);
    assert.throws(() => f.wire[0].request.destination(new ArrayBuffer(1)), e => e.code === f.Code.TOO_LARGE);
    assert.equal(bytes, expectedBytes, 'neither excess nor late bytes reach the sink');
    assert.equal(calls, chunks);
    assert.equal(f.wire.length, 1, 'no automatic replay');
    assert.equal(f.closed.length, 0, 'retain the routed session for another transfer');
  });
}

test('oversized Content-Length aborts before body delivery and unknown transfer kinds cannot change budgets', async () => {
  const f = fixture();
  f.control.headers['Content-Length'] = String(4 * 1024 * 1024 + 1);
  await assert.rejects(f.get(upload, 'image'), e => e.code === f.Code.TOO_LARGE);
  assert.equal(f.writes.length, 0);
  await assert.rejects(f.get(upload, 'unlimited'), e => e.code === f.Code.BAD_TARGET);
});

test('bounded diagnostic prefix does not retain the full file; consumer write failures never retry', async () => {
  const f = fixture();
  f.control.body = new Uint8Array(1024 * 1024).fill(7).buffer;
  const result = await f.transport.get(f.Address.parse(upload), 'file', {}, () => {});
  assert.equal(result.prefix.byteLength, 4096);
  assert.equal(result.bytes, 1024 * 1024);
  await assert.rejects(f.transport.get(f.Address.parse(upload), 'file', {}, () => { throw new Error('disk full'); }));
  assert.equal(f.wire.length, 2);
  assert.equal(f.closed.length, 0);
});

test('binary transport admits at most three active operations and cancellation releases all slots', async () => {
  const f = fixture(), reply = deferred();
  f.control.reply = () => reply.promise;
  const pending = [f.get(), f.get(), f.get()];
  await assert.rejects(f.get(), e => e.code === f.Code.BUSY);
  f.transport.cancelPending();
  for (const value of pending) await assert.rejects(value, e => e.code === f.Code.CANCELLED);
  f.control.reply = undefined;
  await f.get();
  reply.resolve({ statusCode: 200, headers: {} });
});
