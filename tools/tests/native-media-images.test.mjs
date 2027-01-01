import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TextDecoder, TextEncoder } from 'node:util';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const url = 'https://linux.do/uploads/short-url/picture.png';
const cdn = 'https://cdn3.ldstatic.com/original/4X/a/b/c/picture.png';
const heads = {
  'image/png': [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0],
  'image/jpeg': [255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 0, 0],
  'image/gif': [...Buffer.from('GIF89a'), 0, 0, 0, 0, 0, 0],
  'image/webp': [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]
};
const data = (type = 'image/png') => Uint8Array.from(heads[type]).buffer;
const text = value => new TextEncoder().encode(value).buffer;
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const absent = result => { assert.equal(result.ok, false); assert.equal(result.base64, ''); };

function fixture(t) {
  assert.ok(existsSync(new URL('../../entry/src/main/ets/services/content/NativeMediaImageStore.ets', import.meta.url)),
    'native images need a bounded raster byte adapter with no browser script');
  const wire = [], decoded = [], released = [], encoded = [];
  const state = { scope: 'A:1', bound: true, size: { width: 640, height: 480 } };
  const control = { reply: () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() }) };
  class DohResolver { async resolve() { return ['192.0.2.42']; } cancelPending() {} dispose() {} }
  const rcp = {
    Request: class { constructor(url, method, headers) { Object.assign(this, { url, method, headers }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      return { cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() {}, async fetch(request) {
        const config = request.configuration ?? sessionConfiguration;
        wire.push(request); const reply = await control.reply(request);
        config.tracing?.httpEventsHandler?.onHeaderReceive?.(reply.headers, request);
        if (reply.chunks) for (const chunk of reply.chunks) request.destination(chunk);
        else if (reply.body?.byteLength) request.destination(reply.body);
        return reply;
      } };
    }
  };
  const image = { createImageSource(buffer) {
    decoded.push(Buffer.from(buffer));
    const source = { async getImageInfo() {
      if (control.infoError) throw new Error('invalid image');
      if (control.info) return control.info();
      return { size: state.size };
    }, async release() { released.push(source); } };
    return source;
  } };
  const util = { Type: { BASIC: 0 }, Base64Helper: class {
    encodeToStringSync(value, kind) { assert.equal(kind, 0); encoded.push(Buffer.from(value)); return Buffer.from(value).toString('base64'); }
  }, TextDecoder: { create: () => ({ decodeToString: value => new TextDecoder().decode(value) }) } };
  const f = uiFixture({ rcp, DohResolver, image, util, Uint8Array, ArrayBuffer, setTimeout, clearTimeout });
  const load = path => { const source = readEts(path);
    const exports = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(m => m[1]);
    Object.assign(f.context, f.run(`(() => { ${source
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')};
      return { ${exports.join(', ')} }; })()`)); };
  for (const name of ['RcpSessionPool', 'NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeMediaAddress', 'NativeBinaryTransport', 'NativeMediaRcpPort']) load(`services/network/${name}`);
  load('services/content/NativeMediaImageStore');
  const makeClient = () => new f.context.NativeMediaRcpPort(() => '', () => true, () => ({ Cookie: '_t=native' }), () => 0, () => {});
  let client = makeClient();
  const store = new f.context.NativeMediaImageStore(() => state.bound ? client : undefined, () => state.scope);
  t.after(() => { store.dispose(); client.dispose(); });
  return { wire, decoded, released, encoded, state, control, store,
    replaceClient(next = makeClient()) { const old = client; client = next; return old; } };
}

// Break caught: bytes come from a script/text body, or base64 is exposed before
// MIME, file magic, decoder dimensions and current ownership are all verified.
for (const mime of Object.keys(heads)) {
  test(`native ${mime} returns exact base64 only after bounded image inspection`, async t => {
    const f = fixture(t), body = data(mime);
    f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': `${mime}; charset=binary` }, body });
    const result = await f.store.load(url);
    assert.equal(result.ok, true); assert.equal(result.contentType, mime);
    assert.deepEqual(Buffer.from(result.base64, 'base64'), Buffer.from(body));
    assert.equal(f.wire.length, 1); assert.equal(f.decoded.length, 1); assert.equal(f.released.length, 1);
    assert.deepEqual(f.encoded[0], Buffer.from(body));
  });
}

test('redirect staging bytes are discarded and only final CDN raster bytes are encoded', async t => {
  const f = fixture(t);
  f.control.reply = request => request.url === url
    ? { statusCode: 302, headers: { location: cdn }, body: text('not image data') }
    : { statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() };
  assert.equal((await f.store.load(url)).base64, Buffer.from(data()).toString('base64'));
  assert.equal(f.wire.length, 2); assert.equal(f.wire[1].headers.Cookie, undefined);
  assert.deepEqual(f.decoded[0], Buffer.from(data()));
});

test('MIME and magic must agree; SVG, HTML, untyped and truncated bytes never reach the decoder', async t => {
  const f = fixture(t);
  for (const [mime, body] of [
    ['image/svg+xml', text('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['image/png', text('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['image/jpeg', data('image/png')], ['', data()], ['application/octet-stream', data()],
    ['image/png', Uint8Array.of(137, 80).buffer], ['text/html', text('<html>login</html>')]
  ]) {
    f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': mime }, body });
    absent(await f.store.load(url));
  }
  assert.equal(f.decoded.length, 0); assert.equal(f.encoded.length, 0);
});

test('decoder rejection and invalid or oversized dimensions fail closed and always release ImageSource', async t => {
  const f = fixture(t);
  for (const size of [{ width: 0, height: 2 }, { width: -1, height: 3 }, { width: 8193, height: 1 },
    { width: 4096, height: 4096 }, { width: NaN, height: 10 }, { width: 1.5, height: 20 }]) {
    f.state.size = size; absent(await f.store.load(url));
  }
  f.control.infoError = true; absent(await f.store.load(url));
  assert.equal(f.decoded.length, 7); assert.equal(f.released.length, 7); assert.equal(f.encoded.length, 0);
});

test('4 MiB exact raster limit succeeds, excess one byte is never decoded or replayed', async t => {
  const f = fixture(t), body = new Uint8Array(4 * 1024 * 1024); body.set(heads['image/png']);
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [body.buffer] });
  assert.equal(Buffer.from((await f.store.load(url)).base64, 'base64').length, 4194304);
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [body.buffer, Uint8Array.of(1).buffer] });
  absent(await f.store.load(url));
  assert.equal(f.wire.length, 2); assert.equal(f.decoded.length, 1); assert.equal(f.released.length, 1);
});

test('same URL is deduplicated while three in-flight images bound further admission without queuing', async t => {
  const f = fixture(t), held = deferred(); f.control.reply = () => held.promise;
  const a = f.store.load(url); assert.equal(f.store.load(url), a);
  const b = f.store.load(url.replace('picture', 'second')), c = f.store.load(url.replace('picture', 'third'));
  await tick(); assert.equal(f.wire.length, 3);
  absent(await f.store.load(url.replace('picture', 'fourth'))); assert.equal(f.wire.length, 3);
  held.resolve({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() });
  assert.equal((await a).ok, true); assert.equal((await b).ok, true); assert.equal((await c).ok, true);
});

test('invalidate promptly settles a hung read and an old completion cannot remove the replacement same-URL task', async t => {
  const f = fixture(t), old = deferred(), fresh = deferred();
  f.control.reply = () => f.wire.length === 1 ? old.promise : fresh.promise;
  const a = f.store.load(url); await tick(); f.store.invalidate(); absent(await a);
  const b = f.store.load(url); await tick();
  old.resolve({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() }); await tick();
  assert.equal(f.store.load(url), b); assert.equal(f.decoded.length, 0);
  fresh.resolve({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() });
  assert.equal((await b).ok, true); assert.equal(f.encoded.length, 1);
});

test('same-scope client replacement revokes old pending results before dedupe admission', async t => {
  const f = fixture(t), old = deferred(); f.control.reply = () => old.promise;
  const a = f.store.load(url); await tick(); const oldClient = f.replaceClient();
  f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() });
  const b = f.store.load(url); absent(await a); assert.equal((await b).ok, true);
  old.resolve({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() }); await tick();
  assert.equal(f.wire.length, 2); assert.equal(f.encoded.length, 1); oldClient.dispose();
});

test('scope invalidation during asynchronous image inspection suppresses encoding but still releases source', async t => {
  const f = fixture(t), held = deferred(); f.control.info = () => held.promise;
  const a = f.store.load(url); await tick(); assert.equal(f.decoded.length, 1);
  f.state.scope = 'B:2'; f.store.invalidate(); absent(await a);
  held.resolve({ size: { width: 640, height: 480 } }); await tick();
  assert.equal(f.encoded.length, 0); assert.equal(f.released.length, 1);
});

test('unsafe target, missing client and disposed adapter do not dispatch or decode', async t => {
  const f = fixture(t); absent(await f.store.load('https://evil.test/a.png'));
  f.state.bound = false; absent(await f.store.load(url));
  f.state.bound = true; f.store.dispose(); absent(await f.store.load(url));
  assert.equal(f.wire.length, 0); assert.equal(f.decoded.length, 0); assert.equal(f.encoded.length, 0);
});

test('challenge, partial and unsuccessful responses never encode bytes or automatically retry', async t => {
  const f = fixture(t);
  for (const reply of [
    { statusCode: 403, headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' }, body: text('<html>challenge</html>') },
    { statusCode: 206, headers: { 'content-type': 'image/png' }, body: data() },
    { statusCode: 500, headers: { 'content-type': 'image/png' }, body: data() }
  ]) {
    f.control.reply = () => reply; const before = f.wire.length; absent(await f.store.load(url));
    assert.equal(f.wire.length, before + 1);
  }
  assert.equal(f.decoded.length, 0); assert.equal(f.encoded.length, 0);
});

// Break caught: an asynchronous context observation rejects only its own task,
// leaving a sibling source/promise alive to be reused when the context returns.
for (const context of ['scope', 'client']) {
  test(`observed ${context} ABA revokes both pending tasks and fences late image inspection`, async t => {
    const f = fixture(t), network = deferred(), oldInfo = deferred(), replacement = deferred();
    const siblingUrl = url.replace('picture', 'sibling');
    const empty = { ok: false, base64: '', contentType: '' };
    const reply = () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: data() });
    let inactiveClient;
    t.after(() => inactiveClient?.dispose());
    f.control.reply = request => request.url === url ? network.promise : reply();
    f.control.info = () => oldInfo.promise;
    const trigger = f.store.load(url), sibling = f.store.load(siblingUrl);
    let siblingResult;
    sibling.then(result => { siblingResult = { ...result }; });
    await tick(); assert.equal(f.wire.length, 2); assert.equal(f.decoded.length, 1);

    if (context === 'scope') f.state.scope = 'B:2';
    else inactiveClient = f.replaceClient();
    network.resolve(reply());
    assert.deepEqual({ ...(await trigger) }, empty);
    await tick();
    assert.deepEqual({ result: siblingResult, releases: f.released.length }, { result: empty, releases: 1 },
      'observing one mismatch must promptly settle the sibling and release its owned source');
    assert.equal(f.encoded.length, 0);

    if (context === 'scope') f.state.scope = 'A:1';
    else inactiveClient = f.replaceClient(inactiveClient);
    f.control.reply = () => replacement.promise;
    const fresh = f.store.load(siblingUrl);
    assert.notEqual(fresh, sibling, 'returning to A must never reuse the revoked promise');
    await tick(); assert.equal(f.wire.length, 3);
    oldInfo.resolve({ size: { width: 640, height: 480 } });
    await tick();
    assert.equal(f.encoded.length, 0); assert.equal(f.released.length, 1);
    assert.equal(f.store.load(siblingUrl), fresh, 'late work must not delete or revoke the replacement');
    assert.equal(f.wire.length, 3);

    f.control.info = undefined;
    replacement.resolve(reply());
    const result = await fresh;
    assert.equal(result.ok, true); assert.equal(result.contentType, 'image/png');
    assert.equal(result.base64, Buffer.from(data()).toString('base64'));
    assert.deepEqual({ ...(await sibling) }, empty);
    assert.equal(f.decoded.length, 2); assert.equal(f.encoded.length, 1); assert.equal(f.released.length, 2);
    assert.equal(new Set(f.released).size, 2, 'each owned ImageSource is released exactly once');
  });
}
