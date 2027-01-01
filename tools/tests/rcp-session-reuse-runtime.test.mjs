import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const state = { dns: { endpoint: 'https://dns.test/query' }, addresses: ['192.0.2.42'], owner: true };
  const handles = [], wire = [], timers = [], lookups = [];
  class DohResolver {
    async resolve(endpoint, host, auto) { lookups.push({ endpoint, host, auto }); return state.addresses.slice(); }
    cancelPending() {} dispose() {}
  }
  class Request { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } }
  const rcp = { Request, createSession(options = {}) {
    const handle = { options, closed: 0, cancelled: [], close() { this.closed++; }, cancel(request) { this.cancelled.push(request); }, fetch(request) {
      const pending = deferred();
      const row = { handle, request, config: request.configuration ?? options.requestConfiguration, ...pending };
      wire.push(row); return pending.promise;
    } }; handles.push(handle); return handle;
  } };
  const f = uiFixture({ rcp, DohResolver, ArrayBuffer, Uint8Array,
    setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {} });
  const names = ['PublicDnsPolicy', 'PublicReadTask', 'NativeRcpTransport', 'NativeMediaAddress', 'NativeBinaryTransport', 'StrictDohRequest'];
  if (existsSync(new URL('../../entry/src/main/ets/services/network/RcpSessionPool.ets', import.meta.url))) names.unshift('RcpSessionPool');
  for (const name of names) {
    const source = readEts('services/network/' + name);
    const exports = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => { ${source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')}; return { ${exports.join(', ')} }; })()`));
  }
  const json = new f.context.NativeRcpTransport('https://linux.do', () => state.dns, () => state.owner);
  const binary = new f.context.NativeBinaryTransport(() => state.dns, () => state.owner);
  const fetch = (path = '/latest.json', stop) => json.fetch(path, 'GET', {}, undefined, undefined, undefined, stop);
  const download = write => binary.get(f.context.NativeMediaAddress.parse('https://linux.do/uploads/short-url/AbCd123.mp4'), 'file', {}, write);
  const strict = () => new f.context.StrictDohRequest();
  const get = (request = strict()) => request.get('https://linux.do/latest.json', state.dns.endpoint, new DohResolver(), {}, 100, () => state.owner, false);
  const done = (row, bytes = [1]) => { row.config.tracing?.httpEventsHandler?.onDataReceive?.(Uint8Array.from(bytes).buffer); row.resolve({ statusCode: 200, headers: {}, body: new ArrayBuffer(0) }); };
  return { ...f, state, handles, wire, timers, json, binary, fetch, download, strict, get, done, lookups };
}

for (const kind of ['json', 'binary', 'public']) test(`${kind} only grants the short DNS waiting budget to explicit AUTO`, async () => {
  for (const auto of [false, true]) {
    const f = fixture(), endpoint = f.state.dns.endpoint;
    if (auto) f.state.dns = endpoint;
    const task = kind === 'json' ? f.fetch() : kind === 'binary' ? f.download(() => {}) :
      f.strict().get('https://linux.do/latest.json', endpoint, new f.context.DohResolver(), {}, 100, () => true, auto);
    await tick(); assert.equal(f.wire.length, 1); f.done(f.wire[0]); await task;
    assert.deepEqual(f.lookups, [{ endpoint, host: 'linux.do', auto }]);
  }
});

for (const kind of ['json', 'binary', 'strict']) test(`${kind} reuses a warm routed session while every request owns its callbacks and destination`, async () => {
  const f = fixture(), writes = [];
  const run = kind === 'json' ? () => f.fetch() : kind === 'binary' ? () => f.download(data => writes.push([...new Uint8Array(data)])) : () => f.get();
  const first = run(); await tick(); const a = f.wire[0];
  if (kind === 'binary') a.request.destination(Uint8Array.of(7).buffer);
  f.done(a, [7]); await first;
  const second = run(); await tick(); const b = f.wire[1];
  assert.equal(f.handles.length, 1, 'a completed request retains its TCP/TLS session');
  assert.equal(a.handle.closed, 0);
  assert.notEqual(a.request, b.request);
  assert.notEqual(a.request.configuration, b.request.configuration, 'request settings cannot capture another operation');
  assert.notEqual(a.config.tracing.httpEventsHandler, b.config.tracing.httpEventsHandler);
  assert.equal(a.handle.options.requestConfiguration?.tracing, undefined, 'session defaults contain no request callbacks');
  if (kind === 'binary') { assert.notEqual(a.request.destination, b.request.destination); b.request.destination(Uint8Array.of(8).buffer); }
  f.done(b, [8]); const result = await second;
  if (kind === 'binary') assert.deepEqual(writes, [[7], [8]]);
  else assert.deepEqual([...new Uint8Array(kind === 'json' ? result.body : result.result)], [8]);
});

test('parallel JSON callbacks cannot cross response bodies, status, or header completion', async () => {
  const f = fixture();
  const first = f.fetch('/latest.json', head => head.status === 403), second = f.fetch('/site.json'); await tick();
  const [a, b] = f.wire;
  assert.equal(a.handle, b.handle);
  b.config.tracing.httpEventsHandler.onDataReceive(Uint8Array.of(2, 3).buffer);
  a.config.tracing.httpEventsHandler.onStatusCodeReceive(403);
  a.config.tracing.httpEventsHandler.onHeaderReceive({ 'x-stop': 'first' });
  const stopped = await first; assert.equal(stopped.status, 403); assert.equal(stopped.body.byteLength, 0);
  assert.deepEqual(a.handle.cancelled, [a.request], 'early header completion cancels only that request');
  b.resolve({ statusCode: 200, headers: {} });
  assert.deepEqual([...new Uint8Array((await second).body)], [2, 3]);
  assert.equal(a.handle.closed, 0);
});

test('strict caller cancellation releases only its request and ignores its late callbacks', async () => {
  const f = fixture(), owner = f.strict();
  const first = f.get(owner), second = f.get(); await tick(); const [a, b] = f.wire;
  assert.equal(a.handle, b.handle); owner.cancel();
  await assert.rejects(first);
  assert.deepEqual(a.handle.cancelled, [a.request]); assert.equal(a.handle.closed, 0);
  assert.equal(a.config.tracing.httpEventsHandler.onDataReceive(Uint8Array.of(99).buffer), 0);
  f.done(b, [4]); assert.deepEqual([...new Uint8Array((await second).result)], [4]);
});

test('binary timeout cancels only the timed out request and leaves a parallel sink usable', async () => {
  const f = fixture(), writes = [];
  const first = f.download(() => {}), second = f.download(data => writes.push([...new Uint8Array(data)])); await tick();
  const [a, b] = f.wire; assert.equal(a.handle, b.handle);
  f.timers[0](); await assert.rejects(first, error => error.code === 1007900028);
  assert.deepEqual(a.handle.cancelled, [a.request]); assert.equal(a.handle.closed, 0);
  b.request.destination(Uint8Array.of(5).buffer); f.done(b); await second;
  assert.deepEqual(writes, [[5]]);
});

test('DNS policy change closes old route and promptly rejects its hung request before admitting new bytes', async () => {
  const f = fixture(); const first = f.fetch(); const rejected = assert.rejects(first, error => error.code === -10); await tick(); const old = f.wire[0];
  f.state.dns = { endpoint: 'https://other.test/query' }; f.state.addresses = ['192.0.2.99']; const second = f.fetch('/site.json'); await tick();
  await rejected;
  assert.equal(old.handle.closed, 1); assert.equal(f.handles.length, 2);
  assert.equal(old.config.tracing.httpEventsHandler.onDataReceive(Uint8Array.of(9).buffer), 0);
  assert.deepEqual([...f.wire[1].config.dns.dnsRules('linux.do', 443)], ['192.0.2.99']);
  f.done(f.wire[1], [3]); await second;
});

test('routine generation cancellation preserves warm routing while disposal closes it once', async () => {
  const f = fixture(); const first = f.fetch(); await tick(); const row = f.wire[0];
  f.json.cancelPending(); await assert.rejects(first, error => error.code === -10);
  assert.equal(row.handle.closed, 0); assert.deepEqual(row.handle.cancelled, [row.request]);
  const second = f.fetch(); await tick(); assert.equal(f.handles.length, 1); f.done(f.wire[1]); await second;
  f.json.dispose(); f.json.dispose(); assert.equal(row.handle.closed, 1);
});

test('request configuration retains strict target, TLS, redirect and size protections on a reused session', async () => {
  const f = fixture(); const first = f.fetch(); await tick(); f.done(f.wire[0]); await first;
  const second = f.fetch(); await tick(); const row = f.wire[1], config = row.request.configuration;
  assert.equal(config.security.remoteValidation, 'system'); assert.equal(config.proxy, 'no-proxy');
  assert.equal(config.transfer.autoRedirect, false);
  assert.equal(config.dns.dnsRules('evil.test', 443).length, 0); assert.equal(config.dns.dnsRules('linux.do', 80).length, 0);
  row.resolve({ statusCode: 200, headers: {}, body: new ArrayBuffer(5 * 1024 * 1024 + 1) });
  await assert.rejects(second, error => error.code === -13);
  await assert.rejects(f.fetch('//evil.test/x'), error => error.code === -14);
  assert.equal(f.wire.length, 2);
});


test('late AAAA routes new reads separately without aborting or replaying a dispatched POST', async () => {
  const f = fixture();
  const first = f.json.fetch('/posts.json', 'POST', {}, 'body');
  const result = first.catch(error => error); await tick();
  const old = f.wire[0]; f.state.addresses.push('2001:db8::42');
  const second = f.fetch(); await tick();
  assert.equal(f.handles.length, 2); assert.equal(old.handle.closed, 0); assert.deepEqual(old.handle.cancelled, []);
  f.done(f.wire[1]); await second; f.done(old, [8]);
  assert.deepEqual([...new Uint8Array((await result).body)], [8]);
  assert.equal(old.handle.closed, 1); assert.equal(f.wire.filter(row => row.request.method === 'POST').length, 1);
  for (let i = 0; i < 20; i++) {
    f.state.addresses.reverse(); const read = f.fetch(); await tick(); f.done(f.wire.at(-1)); await read;
  }
  assert.equal(f.handles.length, 2); f.json.dispose();
});

test('LRU eviction drains active leases but configuration reset immediately cancels every generation', () => {
  const f = fixture(), Pool = f.context.RcpSessionPool, pool = new Pool(1);
  let stopped = 0;
  const old = pool.acquire('https://linux.do', 'strict', []); old.watch(() => stopped++);
  const next = pool.acquire('https://cdn.test', 'strict', []); next.watch(() => stopped++);
  assert.equal(stopped, 0); Pool.invalidateAll(); assert.equal(stopped, 2);
  assert.deepEqual(f.handles.map(item => item.closed), [1, 1]);
});

test('configuration ABA during AUTO resolution cannot dispatch using system DNS', async () => {
  const f = fixture(); f.state.dns = 'https://dns.test/query'; f.state.addresses = [];
  const request = f.fetch(); request.catch(() => {}); f.context.RcpSessionPool.invalidateAll(); await tick();
  if (f.wire.length) f.done(f.wire[0]);
  await assert.rejects(request, e => e.code === -10); assert.equal(f.wire.length, 0);
});
