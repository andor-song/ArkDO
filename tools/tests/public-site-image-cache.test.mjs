import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/services/site/reader/PublicSiteImageCache.ets', import.meta.url), 'utf8')
  .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
const url = index => `https://attach.52pojie.cn/forum/202611/21/image${index}.png`;
function png(length = 32) {
  const buffer = new ArrayBuffer(length);
  new Uint8Array(buffer).set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  return buffer;
}
function fixture(respond = async () => ({ responseCode: 200, result: png() }), initialFiles = []) {
  const files = new Map(initialFiles), directories = new Set(), handles = new Map(), requests = [], logs = [];
  let fd = 0;
  const context = vm.createContext({ ArrayBuffer, Uint8Array,
    Log: { i: value => logs.push(value), w: value => logs.push(value) },
    http: { RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 'arraybuffer' }, createHttp() {
      const request = { cookies: true, destroyed: false,
        enableAutoCookie(enabled) { this.cookies = enabled; },
        async request(target, options) { request.url = target; request.options = options; requests.push(request); return respond(target, options); },
        destroy() { this.destroyed = true; }
      }; return request;
    } },
    fs: { OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4 },
      accessSync: path => files.has(path) || directories.has(path),
      mkdirSync: path => directories.add(path),
      listFileSync: directory => Array.from(files.keys()).filter(path => path.startsWith(directory + '/')).map(path => path.slice(directory.length + 1)),
      unlinkSync: path => files.delete(path),
      async open(path) { const handle = { fd: ++fd, path }; handles.set(fd, handle); files.set(path, new Uint8Array()); return handle; },
      async write(descriptor, body) {
        const path = handles.get(descriptor).path;
        const previous = files.get(path), chunk = new Uint8Array(body);
        const joined = new Uint8Array(previous.length + chunk.length); joined.set(previous); joined.set(chunk, previous.length);
        files.set(path, joined); return chunk.length;
      },
      async close(handle) { handles.delete(handle.fd); },
      async rename(from, to) { files.set(to, files.get(from)); files.delete(from); }
    }
  });
  const Cache = vm.runInContext(stripTypeScriptTypes(source + '\nPublicSiteImageCache', { mode: 'transform' }), context);
  return { Cache, device: { cacheDir: '/cache' }, files, handles, requests, logs, directories };
}

test('only public dated 52pojie attachments can receive the fixed forum Referer, never cookies or redirects', async () => {
  const f = fixture();
  for (const target of ['http://attach.52pojie.cn/forum/202611/21/a.png',
    'https://attach.52pojie.cn.evil.test/forum/202611/21/a.png', 'https://user@attach.52pojie.cn/forum/202611/21/a.png',
    'https://attach.52pojie.cn:444/forum/202611/21/a.png', url(1) + '?token=secret',
    'https://attach.52pojie.cn/forum/202611/21/../../account.png', 'https://attach.52pojie.cn/attachment.php?id=1',
    'https://www.tangpt.top/pic/a.png', 'https://linux.do/uploads/a.png']) {
    assert.equal(await f.Cache.load(f.device, target), '');
  }
  assert.equal(f.requests.length, 0);
  const path = await f.Cache.load(f.device, url(1));
  assert.match(path, /^\/cache\/public_site_images\/public-\d+\.png$/);
  const request = f.requests[0];
  assert.deepEqual(JSON.parse(JSON.stringify(request.options.header)), { Referer: 'https://www.52pojie.cn/', Accept: 'image/*' });
  assert.equal(request.cookies, false);
  assert.equal(request.options.maxRedirects, 0);
  assert.equal(request.options.usingCache, false);
  assert.equal(request.options.maxLimit, 8 * 1024 * 1024);
  assert.equal(request.destroyed, true);
  assert.equal(f.handles.size, 0);
  assert.equal(f.files.get(path).length, 32);
  assert.equal(f.Cache.getCached(f.device, url(1)), path);
});

test('inline images, preview and sharing deduplicate downloads and reuse the same local file', async () => {
  let finish;
  const f = fixture(() => new Promise(resolve => { finish = resolve; }));
  const first = f.Cache.load(f.device, url(1));
  const duplicate = f.Cache.load(f.device, url(1));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 1);
  finish({ responseCode: 200, result: png() });
  const [inline, viewer] = await Promise.all([first, duplicate]);
  assert.equal(viewer, inline);
  assert.equal(await f.Cache.load(f.device, url(1)), inline);
  assert.equal(f.requests.length, 1);
  f.files.delete(inline);
  assert.equal(f.Cache.getCached(f.device, url(1)), '', 'OS cache eviction cannot leave a stale file hit');
});

test('download concurrency is bounded to three and failed transfers release queue slots', async () => {
  const pending = [];
  const f = fixture(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const loads = Array.from({ length: 5 }, (_, i) => f.Cache.load(f.device, url(i)));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 3);
  pending[0].reject({ code: 2300006, message: 'secret URL auth=private' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 4);
  pending[1].resolve({ responseCode: 403, result: new ArrayBuffer(105) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 5);
  for (const item of pending.slice(2)) item.resolve({ responseCode: 200, result: png() });
  const results = await Promise.all(loads);
  assert.deepEqual(results.map(Boolean), [false, false, true, true, true]);
  assert.ok(f.requests.every(request => request.destroyed));
  assert.doesNotMatch(f.logs.join('\n'), /secret|auth|private|https/);
  assert.ok(f.logs.some(line => line.includes('status=403')));
});

test('HTML errors, redirects, empty or oversized images never become displayable cache files', async () => {
  for (const response of [{ responseCode: 302, result: png() }, { responseCode: 403, result: png() },
    { responseCode: 200, result: 'private HTML response' }, { responseCode: 200, result: new ArrayBuffer(0) },
    { responseCode: 200, result: new TextEncoder().encode('<html>login required</html>').buffer },
    { responseCode: 200, result: png(8 * 1024 * 1024 + 1) }]) {
    Object.defineProperty(response, 'cookies', { get() { throw new Error('cookie reads forbidden'); } });
    Object.defineProperty(response, 'header', { get() { throw new Error('response header reads forbidden'); } });
    const f = fixture(async () => response);
    assert.equal(await f.Cache.load(f.device, url(1)), '');
    assert.equal(f.files.size, 0);
    assert.equal(f.requests[0].destroyed, true);
  }
});

test('cache storage has byte and entry limits and restart cleanup only removes its owned files', async () => {
  const keep = '/cache/public_site_images/unrelated.txt';
  const f = fixture(async () => ({ responseCode: 200, result: png() }), [
    ['/cache/public_site_images/public-999.png', new Uint8Array(10)], [keep, new Uint8Array(4)]
  ]);
  for (let i = 0; i < 43; i++) await f.Cache.load(f.device, url(i));
  assert.equal(f.files.has(keep), true);
  assert.equal(f.files.has('/cache/public_site_images/public-999.png'), false);
  assert.equal(f.files.size, 41);
  assert.equal(f.Cache.getCached(f.device, url(0)), '');
  assert.notEqual(f.Cache.getCached(f.device, url(42)), '');
  f.Cache.discard(url(42));
  assert.equal(f.Cache.getCached(f.device, url(42)), '');
  const large = fixture(async () => ({ responseCode: 200, result: png(8 * 1024 * 1024) }));
  for (let i = 0; i < 7; i++) await large.Cache.load(large.device, url(i));
  assert.equal(large.files.size, 6);
  assert.equal(Array.from(large.files.values()).reduce((sum, bytes) => sum + bytes.length, 0), 48 * 1024 * 1024);
});
