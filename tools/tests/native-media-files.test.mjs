import test from 'node:test';
import assert from 'node:assert/strict';
import * as disk from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, dirname, normalize } from 'node:path';
import { randomUUID } from 'node:crypto';
import { TextDecoder, TextEncoder } from 'node:util';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const forum = 'https://linux.do/uploads/short-url/movie.mp4';
const cdn = 'https://cdn3.ldstatic.com/original/4X/a/b/c/final.mp4';
const bytes = (...values) => Uint8Array.from(values).buffer;
const text = value => new TextEncoder().encode(value).buffer;
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  assert.ok(disk.existsSync(new URL('../../entry/src/main/ets/services/content/NativeMediaFileStore.ets', import.meta.url)),
    'native media must stream to bounded provisional sandbox files, not a Web download delegate');
  const root = disk.mkdtempSync(join(tmpdir(), 'arkdo-native-files-'));
  const handles = new Set(), wire = [], closed = [], closeAttempts = new Map();
  const state = { scope: 'account-A:1', bound: true };
  const control = { reply: () => ({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(1, 2, 3) }) };
  const fs = {
    OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4 },
    accessSync(path) {
      if (control.unreadable === path) throw new Error(`access failed: ${path}`);
      if (control.cleanupAccessError && path.endsWith('.part') && disk.existsSync(path)) throw new Error('cleanup access failed');
      return disk.existsSync(path);
    }, mkdirSync: path => disk.mkdirSync(path),
    listFileSync(path) { if (control.scanError) throw new Error(`scan failed: ${path}`); return disk.readdirSync(path); },
    statSync(path) { if (control.statError) throw new Error(`stat failed: ${path}`); return disk.statSync(path); },
    openSync(path) { if (control.openError) throw new Error('open failed');
      const file = { fd: disk.openSync(path, 'w+') }; handles.add(file); return file; },
    closeSync(file) {
      closeAttempts.set(file, (closeAttempts.get(file) ?? 0) + 1);
      if (control.closeBeforeRelease) { control.closeBeforeRelease = false; throw new Error('close failed before release'); }
      assert.ok(handles.delete(file), 'file closes exactly once'); disk.closeSync(file.fd);
      // A close can release the descriptor but still report a deferred I/O error.
      if (control.closeError) { control.closeError = false; throw new Error('close failed'); } },
    writeSync(fd, value) { if (control.writeError) throw new Error('disk full');
      return disk.writeSync(fd, Buffer.from(value), 0, Math.min(value.byteLength, control.shortWrite ?? Infinity)); },
    fsyncSync(fd) { if (control.syncError) throw new Error('sync failed'); disk.fsyncSync(fd); },
    renameSync(from, to) { if (control.renameError) throw new Error('rename failed'); disk.renameSync(from, to); },
    unlinkSync(path) { if (control.unlinkError) throw new Error('unlink failed'); disk.unlinkSync(path); }
  };
  class DohResolver { async resolve() { return ['192.0.2.42']; } cancelPending() {} dispose() {} }
  const rcp = {
    Request: class { constructor(url, method, headers) { Object.assign(this, { url, method, headers }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const session = { cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { closed.push(session); }, async fetch(request) {
        const config = request.configuration ?? sessionConfiguration;
        wire.push(request); const reply = await control.reply(request);
        config.tracing?.httpEventsHandler?.onHeaderReceive?.(reply.headers, request);
        if (reply.body?.byteLength) request.destination(reply.body);
        return reply;
      } }; return session;
    }
  };
  const f = uiFixture({ fs, rcp, DohResolver, Uint8Array, ArrayBuffer, setTimeout, clearTimeout,
    util: { generateRandomUUID: randomUUID,
      TextDecoder: { create: () => ({ decodeToString: value => new TextDecoder().decode(value) }) } } });
  const load = path => { const source = readEts(path);
    const exports = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(m => m[1]);
    Object.assign(f.context, f.run(`(() => { ${source
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')};
      return { ${exports.join(', ')} }; })()`)); };
  for (const name of ['RcpSessionPool', 'NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeMediaAddress', 'NativeBinaryTransport', 'NativeMediaRcpPort']) load(`services/network/${name}`);
  load('services/content/MediaSource');
  load('services/content/NativeMediaFileStore');
  const clients = [];
  const createClient = (cookie = '_t=native') => {
    const client = new f.context.NativeMediaRcpPort(() => '', () => true, () => ({ Cookie: cookie }), () => 0, () => {});
    clients.push(client); return client;
  };
  const client = createClient(); state.client = client;
  const store = new f.context.NativeMediaFileStore(root, () => state.bound ? state.client : undefined, () => state.scope);
  t.after(() => { store.dispose(); for (const client of clients) client.dispose();
    // External real-fd cleanup: production must not retry an ambiguous FileIo close.
    for (const file of handles) disk.closeSync(file.fd);
    disk.rmSync(root, { recursive: true, force: true }); });
  const list = () => disk.readdirSync(root, { recursive: true }).filter(name => disk.statSync(join(root, name)).isFile());
  return { root, wire, closed, control, state, handles, client, store, list, createClient, closeAttempts };
}

// Break caught: success publishes a half-written file, copies redirect bodies,
// uses a server-controlled filename, or opens a remote URL through the OS.
test('native file success commits exact bytes atomically to a generated local path and reuses only media cache', async t => {
  const f = fixture(t);
  const path = await f.store.save(forum);
  assert.equal(dirname(normalize(path)), join(f.root, 'media_cache'));
  assert.match(basename(normalize(path)), /^native_[a-f0-9]{32}\.mp4$/);
  assert.deepEqual([...disk.readFileSync(path)], [1, 2, 3]);
  assert.equal(f.handles.size, 0); assert.equal(f.list().length, 1);
  assert.equal(await f.store.save(forum), path); assert.equal(f.wire.length, 1);
  const attachment = await f.store.save(forum, true);
  assert.equal(dirname(normalize(attachment)), join(f.root, 'download'));
  assert.notEqual(attachment, path); assert.equal(f.wire.length, 2);
  assert.notEqual(await f.store.save(forum, true), attachment, 'explicit completed attachment requests are not a hidden media cache');
});

test('validated redirects truncate provisional bytes and CDN never receives the forum cookie', async t => {
  const f = fixture(t);
  f.control.reply = request => request.url === forum
    ? { statusCode: 302, headers: { location: cdn }, body: text('not the movie') }
    : { statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: bytes(8, 9) };
  const path = await f.store.save(forum);
  assert.deepEqual([...disk.readFileSync(path)], [8, 9]);
  assert.equal(f.wire.length, 2); assert.equal(f.wire[1].headers.Cookie, undefined);
  assert.equal(f.list().length, 1); assert.equal(f.handles.size, 0);
});

test('short local writes are completed without another network request', async t => {
  const f = fixture(t); f.control.shortWrite = 1;
  const path = await f.store.save(forum);
  assert.deepEqual([...disk.readFileSync(path)], [1, 2, 3]);
  assert.equal(f.wire.length, 1); assert.equal(f.handles.size, 0);
});

for (const failure of ['openError', 'writeError', 'syncError', 'renameError', 'zeroWrite']) {
  test(`local ${failure} never publishes a partial file and never replays the request`, async t => {
    const f = fixture(t);
    if (failure === 'zeroWrite') f.control.shortWrite = 0; else f.control[failure] = true;
    await assert.rejects(f.store.save(forum), { message: '文件保存失败，请检查存储空间' });
    assert.equal(f.handles.size, 0); assert.deepEqual(f.list(), []);
    assert.equal(f.wire.length, failure === 'openError' ? 0 : 1, 'sink preparation must precede the request');
  });
}

test('challenge, HTML, unsafe redirects, partial and failed responses delete staged bytes instead of exposing files', async t => {
  const f = fixture(t);
  for (const reply of [
    { statusCode: 403, headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' }, body: text('<html>blocked</html>') },
    { statusCode: 200, headers: { 'content-type': 'text/html' }, body: text('<html>login</html>') },
    { statusCode: 302, headers: { location: 'https://evil.test/movie.mp4' }, body: bytes(1) },
    { statusCode: 206, headers: {}, body: bytes(1) }, { statusCode: 500, headers: {}, body: bytes(1) }
  ]) {
    f.control.reply = () => reply; const before = f.wire.length;
    await assert.rejects(f.store.save(forum));
    assert.equal(f.wire.length, before + 1); assert.equal(f.handles.size, 0); assert.deepEqual(f.list(), []);
  }
});

test('invalid address, unavailable native client and disposed store have no filesystem or network effect', async t => {
  const f = fixture(t);
  await assert.rejects(f.store.save('https://evil.test/movie.mp4'));
  f.state.bound = false; await assert.rejects(f.store.save(forum));
  f.state.bound = true; f.store.dispose(); await assert.rejects(f.store.save(forum));
  assert.equal(f.wire.length, 0); assert.deepEqual(disk.readdirSync(f.root), []);
});

test('in-flight deduplication and three-transfer admission do not launch or create a fourth file', async t => {
  const f = fixture(t), hold = deferred(); f.control.reply = () => hold.promise;
  const a = f.store.save(forum); assert.equal(f.store.save(forum), a);
  const b = f.store.save(forum.replace('movie', 'second'));
  const c = f.store.save(forum.replace('movie', 'third'));
  await tick(); assert.equal(f.wire.length, 3); assert.equal(f.list().length, 3);
  await assert.rejects(f.store.save(forum.replace('movie', 'fourth')));
  assert.equal(f.wire.length, 3); assert.equal(f.list().length, 3);
  hold.resolve({ statusCode: 200, headers: {}, body: bytes(7) });
  await Promise.all([a, b, c]); assert.equal(f.handles.size, 0);
});

test('invalidation immediately rejects a hung task, removes partial bytes, and old completion cannot delete a new same-URL task', async t => {
  const f = fixture(t), old = deferred(), fresh = deferred();
  f.control.reply = request => { request.destination(bytes(1)); return f.wire.length === 1 ? old.promise : fresh.promise; };
  const a = f.store.save(forum), rejected = assert.rejects(a); await tick();
  assert.equal(f.handles.size, 1); f.store.invalidate(); await rejected;
  assert.equal(f.handles.size, 0); assert.deepEqual(f.list(), []);
  const b = f.store.save(forum); await tick();
  old.resolve({ statusCode: 200, headers: {}, body: bytes(2) }); await tick();
  assert.equal(f.handles.size, 1, 'old finalizer must not close the current sink');
  assert.equal(f.store.save(forum), b, 'old finalizer must not delete new inflight identity');
  fresh.resolve({ statusCode: 200, headers: {}, body: bytes(9) });
  assert.deepEqual([...disk.readFileSync(await b)], [1, 9]);
  assert.equal(f.list().length, 1); assert.equal(f.handles.size, 0);
});

test('scope changes never return or overwrite prior-account cached media; delivered files are retained for active players', async t => {
  const f = fixture(t), first = await f.store.save(forum);
  f.state.scope = 'account-B:2'; f.store.invalidate();
  const second = await f.store.save(forum);
  assert.notEqual(second, first); assert.ok(disk.existsSync(first)); assert.equal(f.wire.length, 2);
  f.store.dispose(); assert.ok(disk.existsSync(first)); assert.ok(disk.existsSync(second));
});

test('a missing cached file is refetched once rather than handing a dead path to a player', async t => {
  const f = fixture(t), first = await f.store.save(forum); disk.unlinkSync(first);
  const second = await f.store.save(forum);
  assert.notEqual(second, first); assert.equal(f.wire.length, 2); assert.ok(disk.existsSync(second));
});

test('missing completed files release exactly their own bytes even while another file is being written', async t => {
  const f = fixture(t), dir = join(f.root, 'media_cache'), hold = deferred();
  disk.mkdirSync(dir); const active = join(dir, 'playing.mp4'); disk.writeFileSync(active, '');
  disk.truncateSync(active, 512 * 1024 * 1024 - 5);
  const first = await f.store.save(forum);
  f.control.reply = request => {
    if (request.url === forum) return { statusCode: 200, headers: {}, body: bytes(4, 5, 6) };
    request.destination(bytes(1, 2)); return hold.promise;
  };
  const other = f.store.save(forum + '?other'); other.catch(() => {}); await tick();
  try {
    disk.unlinkSync(first);
    const replacement = f.store.save(forum), duplicate = f.store.save(forum);
    replacement.catch(() => {}); duplicate.catch(() => {}); assert.equal(duplicate, replacement);
    assert.deepEqual([...disk.readFileSync(await replacement)], [4, 5, 6]);
    await assert.rejects(f.store.save(forum + '?overflow'), /缓存已满/);
    assert.equal(f.wire.length, 3); assert.ok(disk.existsSync(active));
  } finally {
    hold.resolve({ statusCode: 200, headers: {} }); await other;
  }
});

test('repeated external removals cannot exhaust the 16 media slots or revive stale paths', async t => {
  const f = fixture(t);
  for (let i = 0; i < 19; i++) disk.unlinkSync(await f.store.save(forum));
  const paths = [];
  for (let i = 0; i < 16; i++) paths.push(await f.store.save(forum + '?' + i));
  await assert.rejects(f.store.save(forum), /缓存已满/);
  disk.unlinkSync(paths[3]);
  const fresh = await f.store.save(forum);
  assert.ok(disk.existsSync(fresh)); assert.equal(f.list().length, 16);
  await assert.rejects(f.store.save(forum + '?3'), /缓存已满/);
  assert.equal(f.wire.length, 36);
});

test('ambiguous cached-path I/O errors keep the entry and never cause a second transfer', async t => {
  const f = fixture(t), first = await f.store.save(forum);
  f.control.unreadable = first;
  await assert.rejects(f.store.save(forum), { message: '无法读取媒体缓存，请稍后重试' });
  f.control.unreadable = undefined;
  assert.equal(await f.store.save(forum), first); assert.equal(f.wire.length, 1);
});

test('quota recovery includes removed files from older scopes but never hands their remaining files to a new player', async t => {
  const f = fixture(t), paths = [];
  for (let i = 0; i < 16; i++) paths.push(await f.store.save(forum + '?' + i));
  f.state.scope = 'account-B:2'; f.store.invalidate();
  await assert.rejects(f.store.save(forum + '?0'), /缓存已满/);
  disk.unlinkSync(paths[1]); const next = await f.store.save(forum + '?0');
  assert.notEqual(next, paths[0]); assert.ok(disk.existsSync(paths[0]));
  assert.equal(f.wire.length, 17); assert.equal(f.list().length, 16);
});

test('an incremental write can use bytes of an unrelated missing file only after confirming its removal', async t => {
  const f = fixture(t), dir = join(f.root, 'media_cache'); disk.mkdirSync(dir);
  const old = join(dir, 'retained.mp4'); disk.writeFileSync(old, '');
  disk.truncateSync(old, 512 * 1024 * 1024 - 4);
  const first = await f.store.save(forum);
  await assert.rejects(f.store.save(forum + '?over'), /缓存已满/);
  disk.unlinkSync(first);
  assert.ok(disk.existsSync(await f.store.save(forum + '?second')));
  await assert.rejects(f.store.save(forum), /缓存已满/);
  assert.equal(f.wire.length, 4); assert.equal(f.list().length, 2);
});

for (const failure of ['scanError', 'statError']) {
  test(`${failure} during measurement is private, starts no download and permits a later fresh measurement`, async t => {
    const f = fixture(t), dir = join(f.root, 'media_cache'); disk.mkdirSync(dir);
    disk.writeFileSync(join(dir, 'active.mp4'), 'existing'); f.control[failure] = true;
    await assert.rejects(f.store.save(forum), { message: '无法读取媒体缓存，请稍后重试' });
    assert.equal(f.wire.length, 0); f.control[failure] = false;
    assert.ok(disk.existsSync(await f.store.save(forum))); assert.equal(f.list().length, 2);
  });
}

test('attachments share transfer concurrency but never consume the last playback cache slot', async t => {
  const f = fixture(t), hold = deferred();
  for (let i = 0; i < 15; i++) await f.store.save(forum + '?' + i);
  f.control.reply = () => hold.promise;
  const a = f.store.save(forum, true), b = f.store.save(forum), both = Promise.allSettled([a, b]);
  try {
    await tick(); assert.equal(f.wire.length, 17);
    await assert.rejects(f.store.save(forum + '?next'), /缓存已满/);
    const c = f.store.save(forum + '?third', true); c.catch(() => {});
    await assert.rejects(f.store.save(forum + '?fourth', true), /正在下载其他文件/);
    hold.resolve({ statusCode: 200, headers: {}, body: bytes(9) }); await c;
  } finally {
    hold.resolve({ statusCode: 200, headers: {}, body: bytes(9) }); await both;
  }
  assert.equal(dirname(normalize(await a)), join(f.root, 'download'));
  assert.equal(dirname(normalize(await b)), join(f.root, 'media_cache')); assert.equal(f.list().length, 18);
});

test('pre-existing media cache counts toward a 512 MiB disk budget without deleting active files or user attachments', async t => {
  const f = fixture(t), cache = join(f.root, 'media_cache');
  disk.mkdirSync(cache); const retained = join(cache, 'active.mp4');
  const fd = disk.openSync(retained, 'w'); disk.ftruncateSync(fd, 512 * 1024 * 1024); disk.closeSync(fd);
  await assert.rejects(f.store.save(forum));
  assert.equal(f.wire.length, 0); assert.ok(disk.existsSync(retained));
  const attachment = await f.store.save(forum, true);
  assert.equal(dirname(normalize(attachment)), join(f.root, 'download')); assert.equal(f.wire.length, 1);
});

// F1: replacing only the client must not reuse the previous binding's cache or pending task.
test('constant-scope client replacement revokes cached paths, reads B-owned bytes, and fences an A-B-A return', async t => {
  const f = fixture(t), scope = f.state.scope;
  f.control.reply = request => ({ statusCode: 200, headers: {},
    body: request.headers.Cookie === '_t=B' ? bytes(8, 9) : bytes(1, 2) });
  const first = await f.store.save(forum);
  f.state.client = f.createClient('_t=B');
  const second = await f.store.save(forum);
  assert.notEqual(second, first, 'a replacement client must not inherit the prior cache path');
  assert.deepEqual([...disk.readFileSync(second)], [8, 9]);
  assert.equal(f.wire.length, 2); assert.equal(f.wire[1].headers.Cookie, '_t=B');
  f.state.client = f.client;
  const third = await f.store.save(forum);
  assert.notEqual(third, first); assert.notEqual(third, second);
  assert.deepEqual([...disk.readFileSync(third)], [1, 2]);
  assert.equal(f.wire.length, 3); assert.equal(f.state.scope, scope);
  assert.ok(disk.existsSync(first)); assert.ok(disk.existsSync(second));
});

test('constant-scope client replacement promptly rejects obsolete same-URL work and old completion cannot remove B work', async t => {
  const f = fixture(t), old = deferred(), fresh = deferred(), scope = f.state.scope;
  f.control.reply = request => {
    request.destination(request.headers.Cookie === '_t=B' ? bytes(8) : bytes(1));
    return request.headers.Cookie === '_t=B' ? fresh.promise : old.promise;
  };
  const a = f.store.save(forum); let obsolete;
  a.catch(error => { obsolete = error; }); await tick();
  assert.equal(f.wire.length, 1); assert.equal(f.handles.size, 1);
  f.state.client = f.createClient('_t=B');
  const b = f.store.save(forum); b.catch(() => {}); await tick();
  assert.ok(obsolete, 'client replacement must reject the obsolete caller without waiting for its response');
  assert.notEqual(b, a); assert.equal(f.wire.length, 2); assert.equal(f.wire[1].headers.Cookie, '_t=B');
  assert.equal(f.handles.size, 1); assert.equal(f.list().length, 1);
  assert.deepEqual([...disk.readFileSync(join(f.root, f.list()[0]))], [8]);
  old.resolve({ statusCode: 200, headers: {}, body: bytes(2) }); await tick();
  assert.equal(f.store.save(forum), b, 'obsolete finalization must not remove the new client task');
  assert.equal(f.handles.size, 1);
  fresh.resolve({ statusCode: 200, headers: {}, body: bytes(9) });
  assert.deepEqual([...disk.readFileSync(await b)], [8, 9]);
  assert.equal(f.list().length, 1); assert.equal(f.handles.size, 0); assert.equal(f.state.scope, scope);
});

// F2: cleanup errors must not create an unaccounted, indefinitely growing media directory.
for (const failure of ['unlinkError', 'cleanupAccessError']) {
  test(`local ${failure} retains real partials and bounds later media admission across invalidation`, async t => {
    const f = fixture(t), delivered = await f.store.save(forum), attachment = await f.store.save(forum, true);
    f.control[failure] = true;
    f.control.reply = () => ({ statusCode: 500, headers: {}, body: bytes(7, 8) });
    const broken = forum.replace('movie', 'broken');
    await assert.rejects(f.store.save(broken));
    const parts = f.list().filter(path => path.endsWith('.part'));
    assert.equal(parts.length, 1); assert.deepEqual([...disk.readFileSync(join(f.root, parts[0]))], [7, 8]);
    assert.equal(f.handles.size, 0); assert.equal(f.wire.length, 3, 'cleanup must not replay a failed request');
    f.store.invalidate(); f.state.client = f.createClient('_t=B');
    for (let n = 0; n < 17; n++) await assert.rejects(f.store.save(broken));
    const mediaFiles = f.list().filter(path => normalize(path).startsWith(join('media_cache', '/')));
    assert.ok(mediaFiles.length <= 16, 'failed cleanup must not evade the physical 16-file media bound');
    assert.ok(mediaFiles.includes(parts[0]), 'unreclaimed partial must not disappear from the real directory');
    assert.ok(f.wire.length <= 17, 'unreclaimed files must bound admission, not just reject after another transfer');
    assert.ok(disk.existsSync(delivered)); assert.ok(disk.existsSync(attachment)); assert.equal(f.handles.size, 0);
    f.control.reply = () => ({ statusCode: 200, headers: {}, body: bytes(9) });
    const nextAttachment = await f.store.save(forum, true);
    assert.equal(dirname(normalize(nextAttachment)), join(f.root, 'download'));
    assert.deepEqual([...disk.readFileSync(nextAttachment)], [9]); assert.ok(disk.existsSync(attachment));
  });
}

// A failed redirect reset must keep old on-disk bytes charged even to an already admitted peer.
for (const failure of ['openError', 'closeError']) {
  test(`redirect reset ${failure} cannot refund untruncated bytes to an already admitted transfer`, async t => {
    const f = fixture(t), cache = join(f.root, 'media_cache'), hold = deferred();
    disk.mkdirSync(cache); const retained = join(cache, 'active.mp4'), fd = disk.openSync(retained, 'w');
    disk.ftruncateSync(fd, 512 * 1024 * 1024 - 3); disk.closeSync(fd);
    const peer = forum.replace('movie', 'peer');
    f.control.reply = request => {
      if (request.url === peer) return hold.promise;
      request.destination(bytes(1, 2));
      f.control[failure] = true; f.control.unlinkError = true;
      return { statusCode: 302, headers: { location: cdn } };
    };
    const a = f.store.save(forum), b = f.store.save(peer), rejectedA = assert.rejects(a);
    b.catch(() => {}); await rejectedA; await tick();
    assert.equal(f.wire.length, 2, 'both initial transfers are admitted before the redirect reset');
    const parts = f.list().filter(path => path.endsWith('.part'));
    assert.equal(parts.length, 2);
    assert.equal(parts.map(path => disk.statSync(join(f.root, path)).size).reduce((a, b) => a + b, 0), 2);
    hold.resolve({ statusCode: 200, headers: {}, body: bytes(8, 9) });
    await assert.rejects(b, 'the peer must not spend the two unreclaimed bytes from the failed reset');
    assert.equal(f.wire.length, 2); assert.equal(f.handles.size, 0);
    const physicalBytes = f.list().filter(path => normalize(path).startsWith(join('media_cache', '/')))
      .map(path => disk.statSync(join(f.root, path)).size).reduce((a, b) => a + b, 0);
    assert.ok(physicalBytes <= 512 * 1024 * 1024); assert.ok(disk.existsSync(retained));
  });
}

// F2 residual: successful unlink does not release storage held by an ambiguously closed fd.
for (const phase of ['abort', 'reset', 'commit']) {
  test(`${phase} close failure before release keeps unlinked bytes charged to an admitted peer and latches later media`, async t => {
    const f = fixture(t), cache = join(f.root, 'media_cache'), hold = deferred();
    disk.mkdirSync(cache); const retained = join(cache, 'active.mp4'), fd = disk.openSync(retained, 'w');
    disk.ftruncateSync(fd, 512 * 1024 * 1024 - 3); disk.closeSync(fd);
    const peer = forum.replace('movie', 'peer');
    f.control.reply = request => {
      if (request.url === peer) return hold.promise;
      request.destination(bytes(1, 2)); f.control.closeBeforeRelease = true;
      return phase === 'reset' ? { statusCode: 302, headers: { location: cdn } }
        : { statusCode: phase === 'abort' ? 500 : 200, headers: {} };
    };
    const a = f.store.save(forum), b = f.store.save(peer), rejectedA = assert.rejects(a);
    b.catch(() => {}); await rejectedA; await tick();
    assert.equal(f.wire.length, 2, 'both transfers are admitted before the failed close; neither is replayed');
    const orphan = [...f.handles].find(file => disk.fstatSync(file.fd).nlink === 0);
    assert.ok(orphan, 'successful unlink must leave the injected unreleased real fd observable');
    assert.equal(disk.fstatSync(orphan.fd).size, 2);
    assert.equal(f.closeAttempts.get(orphan), 1, 'an ambiguous close must not be retried by abort');
    assert.equal(f.list().filter(path => path.endsWith('.part')).length, 1, 'only the pending peer still has a pathname');
    hold.resolve({ statusCode: 200, headers: {}, body: bytes(8, 9) });
    await assert.rejects(b, 'the admitted peer must not spend the two unlinked but potentially live bytes');
    assert.equal(f.handles.size, 1); assert.equal(f.list().length, 1); assert.ok(disk.existsSync(retained));
    f.control.reply = () => ({ statusCode: 200, headers: {}, body: bytes(9) });
    // One byte still fits the byte budget: these rejections require persistent failed-cleanup admission.
    await assert.rejects(f.store.save(forum));
    f.store.invalidate(); await assert.rejects(f.store.save(forum));
    f.state.client = f.createClient('_t=B'); await assert.rejects(f.store.save(forum));
    assert.equal(f.wire.length, 2, 'invalidation and client replacement must not reopen uncertain media admission');
    const attachment = await f.store.save(forum, true);
    assert.equal(dirname(normalize(attachment)), join(f.root, 'download')); assert.deepEqual([...disk.readFileSync(attachment)], [9]);
    f.store.dispose();
    assert.equal(f.closeAttempts.get(orphan), 1, 'disposal must not blindly retry the lost descriptor');
    assert.equal(disk.fstatSync(orphan.fd).nlink, 0); assert.equal(disk.fstatSync(orphan.fd).size, 2);
    assert.ok(disk.existsSync(retained)); assert.ok(disk.existsSync(attachment));
  });
}

test('invalidation with a before-release close failure rejects promptly and preserves delivered files and attachment admission', async t => {
  const f = fixture(t), delivered = await f.store.save(forum), attachment = await f.store.save(forum, true), hold = deferred();
  const broken = forum.replace('movie', 'hung');
  f.control.reply = request => { request.destination(bytes(7, 8)); return hold.promise; };
  let obsolete;
  f.store.save(broken).catch(error => { obsolete = error; }); await tick();
  f.control.closeBeforeRelease = true; f.store.invalidate(); await tick();
  assert.ok(obsolete, 'a close error must not make cancellation wait for the hung response');
  const orphan = [...f.handles].find(file => disk.fstatSync(file.fd).nlink === 0);
  assert.ok(orphan); assert.equal(disk.fstatSync(orphan.fd).size, 2);
  assert.equal(f.list().filter(path => path.endsWith('.part')).length, 0);
  f.control.reply = () => ({ statusCode: 200, headers: {}, body: bytes(9) });
  await assert.rejects(f.store.save(broken), 'a successfully unlinked but unreleased cancellation must close new media admission');
  f.state.client = f.createClient('_t=B'); await assert.rejects(f.store.save(broken));
  assert.equal(f.wire.length, 3);
  const nextAttachment = await f.store.save(forum, true);
  assert.deepEqual([...disk.readFileSync(nextAttachment)], [9]);
  hold.resolve({ statusCode: 200, headers: {}, body: bytes(3) }); await tick();
  f.store.dispose();
  assert.equal(f.closeAttempts.get(orphan), 1, 'late completion and disposal must not retry ambiguous close');
  assert.equal(f.handles.size, 1); assert.equal(disk.fstatSync(orphan.fd).nlink, 0);
  assert.deepEqual([...disk.readFileSync(delivered)], [1, 2, 3]);
  assert.deepEqual([...disk.readFileSync(attachment)], [1, 2, 3]); assert.ok(disk.existsSync(nextAttachment));
});
