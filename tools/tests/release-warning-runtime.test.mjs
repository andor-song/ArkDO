import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

// System APIs are stubbed; the resource lifecycle and error contracts run production methods.
function videoFixture({ closeFails = false, metadataFails = false } = {}) {
  const closed = [], released = [], logs = [], discarded = [];
  const failure = new Error('metadata failed');
  const f = uiFixture({
    canIUse: () => true,
    fs: { OpenMode: { READ_ONLY: 0, READ_WRITE: 1, CREATE: 2 },
      openSync: path => ({ fd: path === 'source' ? 1 : 2 }),
      closeSync: file => { closed.push(file.fd); if (closeFails) throw new Error('close failed'); },
      statSync: () => ({ size: 123 }), unlinkSync: path => discarded.push(path) },
    media: { createAVTranscoder: async () => ({ release: async () => released.push('transcoder') }),
      createAVMetadataExtractor: async () => ({
        fetchMetadata: async () => { if (metadataFails) throw failure; return { duration: '2000', videoWidth: '640', videoHeight: '480' }; },
        release: async () => released.push('extractor') }), ContainerFormatType: {}, CodecMimeType: {} }, Log: { i: value => logs.push(value) }
  });
  f.load('services/upload/VideoTranscoder');
  const V = f.run('VideoTranscoder');
  const instance = new V({ cacheDir: '/cache' });
  return { V, instance, closed, released, failure, context: f.context, logs, discarded };
}
const known = { durationSeconds: 2, width: 640, height: 480, rotation: 0 };
const fit = f => f.instance.fit('source', 1024 * 1024, undefined, known);
const tick = () => new Promise(resolve => setImmediate(resolve));

for (const missing of ['AVMetadataExtractor', 'AVTranscoder', 'Core']) {
  test(`no unnecessary file or SDK access without ${missing}`, async () => {
    const f = videoFixture(); f.context.canIUse = key => key !== `SystemCapability.Multimedia.Media.${missing}`;
    const outcome = await f.instance.fit('source', 1024 * 1024);
    assert.match(outcome.error, /设备不支持/); assert.deepEqual(f.closed, []); assert.deepEqual(f.released, []);
    assert.equal(f.discarded.length, 0);
  });
}

test('transcode and metadata failures cannot expose an SDK path in diagnostics', async () => {
  const f = videoFixture({ metadataFails: true });
  f.failure.message = 'file:///private-folder/source'; f.failure.code = 'sensitive';
  assert.ok((await f.instance.fit('source', 1024 * 1024)).error);
  f.instance.runPass = async () => { throw f.failure; };
  assert.ok((await fit(f)).error); assert.doesNotMatch(f.logs.join(' '), /private-folder|sensitive/);
});

for (const phase of ['create', 'prepare', 'release']) {
  test(`cancel during ${phase} never publishes an output or starts later work`, async () => {
    const f = videoFixture(), gate = Promise.withResolvers(), calls = [], events = {};
    const transcoder = {
      on(name, cb) { events[name] = cb; },
      async prepare() { calls.push('prepare'); if (phase === 'prepare') await gate.promise; },
      async start() { calls.push('start'); events.complete(); },
      async release() { calls.push('release'); if (phase === 'release') await gate.promise; },
      async cancel() { calls.push('cancel'); }
    };
    f.context.media.createAVTranscoder = async () => {
      calls.push('create'); if (phase === 'create') await gate.promise; return transcoder;
    };
    const work = fit(f); await tick(); assert.equal(calls.at(-1), phase);
    const stop = f.instance.cancel(); gate.resolve(); await stop;
    const outcome = await work;
    assert.equal(outcome.error, ''); assert.equal(outcome.path, undefined);
    assert.equal(calls.includes('start'), phase === 'release');
    assert.equal(calls.includes('prepare'), phase !== 'create');
    assert.equal(calls.filter(c => c === 'release').length, 1); assert.deepEqual(f.closed, [2, 1]);
    assert.equal(f.discarded.length, 1);
  });
}

test('a cancelled transcode waits for engine shutdown, including when completion races with cancel', async () => {
  const f = videoFixture(), stop = Promise.withResolvers(), events = {}, calls = [];
  f.context.media.createAVTranscoder = async () => ({
    on(name, cb) { events[name] = cb; }, async prepare() {}, async start() {},
    async release() { calls.push('release'); }, async cancel() { calls.push('cancel'); await stop.promise; }
  });
  const work = fit(f); await tick();
  const finish = f.instance.cancel(), duplicate = f.instance.cancel(); events.complete(); await tick();
  const duringCancel = [calls.slice(), f.closed.slice()]; stop.resolve(); await Promise.all([finish, duplicate]);
  const outcome = await work; assert.deepEqual(duringCancel, [['cancel'], []]);
  assert.equal(outcome.error, ''); assert.equal(outcome.path, undefined);
  assert.deepEqual(calls, ['cancel', 'release']); assert.deepEqual(f.closed, [2, 1]);
});

test('early native transcode errors never turn into successful output or a late start', async () => {
  const f = videoFixture(), events = {}; let starts = 0;
  f.context.media.createAVTranscoder = async () => ({
    on(name, cb) { events[name] = cb; }, async prepare() { events.error({ code: 401, message: 'private' }); },
    async start() { starts++; }, async release() {}
  });
  const outcome = await fit(f); assert.ok(outcome.error); assert.equal(starts, 0);
  assert.doesNotMatch(f.logs.join(' '), /private/); assert.deepEqual(f.closed, [2, 1]);
});

test('valid video compression still produces a nonempty local output and closes both files', async () => {
  const f = videoFixture(), events = {};
  f.context.media.createAVTranscoder = async () => ({ on(name, cb) { events[name] = cb; }, async prepare() {},
    async start() { events.complete(); }, async release() {} });
  assert.match((await fit(f)).path, /^\/cache\/arkdo_transcode_.+\.mp4$/); assert.deepEqual(f.closed, [2, 1]);
  f.context.fs.statSync = () => ({ size: 0 });
  const bad = await fit(f); assert.ok(bad.error); assert.equal(bad.path, undefined); assert.equal(f.discarded.length, 1);
});
test('transcode close failure cannot skip source cleanup or replace the original failure', async () => {
  const f = videoFixture({ closeFails: true });
  const failure = new Error('prepare failed');
  f.instance.driveTranscode = async () => { throw failure; };
  await assert.rejects(f.instance.runPass('source', 'output', undefined, 1, 1), e => e === failure);
  assert.deepEqual(f.closed, [2, 1]);
  assert.deepEqual(f.released, ['transcoder']);
});
test('metadata close failure preserves the metadata error and still releases extractor', async () => {
  const f = videoFixture({ closeFails: true, metadataFails: true });
  await assert.rejects(f.V.probeVideo('source'), e => e === f.failure);
  assert.deepEqual(f.closed, [1]);
  assert.deepEqual(f.released, ['extractor']);
});
test('metadata success survives best-effort file cleanup failure', async () => {
  const f = videoFixture({ closeFails: true });
  assert.equal((await f.V.probeVideo('source')).width, 640);
});
test('resource color failures yield the provided fallback without crashing a FAB build', () => {
  const f = uiFixture({ ColorMetrics: { resourceColor() { throw new Error('resource unavailable'); } } });
  f.load('common/ui/SafeColorMetrics');
  const fallback = { alpha: 0 };
  f.context.fallback = fallback;
  assert.equal(f.run("safeResourceColor('missing', fallback)"), fallback);
});
test('resource colors retain live resource resolution rather than hard-coding a theme', () => {
  const value = { color: 'dark-theme' };
  const f = uiFixture({ ColorMetrics: { resourceColor: () => value } });
  f.load('common/ui/SafeColorMetrics');
  assert.equal(f.run("safeResourceColor('theme', undefined)"), value);
});
test('composer uses normal input focus, never the system-only keyboard API', () => {
  const source = readEts('views/pages/ComposerPage');
  assert.doesNotMatch(source, /\.showSoftKeyboard\(/);
  assert.match(source, /requestFocus\(EDIT_FOCUS_ID\)/);
});
test('file picker relies on default FILE mode without requiring FolderSelection', () => {
  assert.doesNotMatch(readEts('services/upload/UploadService'), /options\.selectMode\s*=/);
});

for (const failing of ['open', 'active id']) {
  test(`Linux.DO falls back without rewriting old preferences when ${failing} fails`, () => {
    let writes = 0;
    const f = uiFixture({ LINUX_DO_HOST: 'linux.do', Log: { e() {} }, preferences: { getPreferencesSync() {
      if (failing === 'open') throw new Error('storage unavailable');
      return { getSync(key) { if (key === 'active_forum_id') throw new Error('read failed'); return '[]'; },
        putSync() { writes++; } };
    } } });
    f.load('services/site/ForumPrefs');
    assert.equal(f.run('ForumPrefs.linuxForum({}).baseUrl'), 'https://linux.do');
    assert.equal(writes, 0);
  });
}
for (const [file, symbol, action, expected] of [
  ['services/search/SearchHistoryStore', 'SearchHistoryStore', 'load', '[]'],
  ['services/network/DohManager', 'DohManager', 'getActiveId', null]
]) {
  test(`${symbol}.${action} keeps its caller-side storage failure fallback`, () => {
    const f = uiFixture({ preferences: { getPreferencesSync() { throw new Error('storage unavailable'); } }, Log: { e() {} } });
    if (symbol === 'DohManager') f.load('services/network/DohProfiles');
    f.load(file);
    const value = f.run(`${symbol}.${action}({})`);
    if (expected !== null) assert.equal(JSON.stringify(value), expected);
    else assert.ok(typeof value === 'string' && value.length > 0);
  });
}
for (const name of ['ReadingFontSizePrefs', 'TopicListStylePrefs']) {
  test(`${name} does not publish partially read preferences when a later key fails`, () => {
    let reads = 0;
    const f = uiFixture({ AppStorage: { setOrCreate() {} }, Log: { i() {} },
      preferences: { getPreferencesSync: () => ({ getSync() { if (++reads > 1) throw new Error('storage read failed'); return 19; } }) } });
    f.load(`common/theme/${name}`);
    const before = f.run(`JSON.stringify(${name}.cached)`);
    f.run(`${name}.load({})`);
    assert.equal(f.run(`JSON.stringify(${name}.cached)`), before);
    assert.equal(reads, 2);
  });
}
test('Credit storage errors remain fail-closed; no write is attempted on unreadable state', async () => {
  let writes = 0;
  const failure = new Error('storage read failed');
  const f = uiFixture({ RedEnvelopeLink: { isValidId: () => true },
    preferences: { getPreferencesSync: () => ({ getSync() { throw failure; }, putSync() { writes++; } }) } });
  f.load('services/credit/RedEnvelopeAttemptStore');
  const store = f.run('RedEnvelopeAttemptStore'); store.init({});
  assert.throws(() => store.read('alice', '1'), e => e === failure);
  await assert.rejects(store.acquire('alice', '1'), e => e === failure);
  assert.equal(writes, 0);
});
test('optional motion capability is never touched on unsupported devices', () => {
  const storage = new Map();
  const f = uiFixture({ canIUse: () => false,
    motion: new Proxy({}, { get() { throw new Error('unsupported API accessed'); } }),
    SMART_REACH_LEFT_HAND_STORAGE_KEY: 'left', SMART_REACH_STATUS_STORAGE_KEY: 'status',
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value), get: key => storage.get(key) },
    AppStateEventBus: { isForeground: () => true }, preferences: { getPreferencesSync: () => ({ getSync: () => true }) }, Log: { i() {} } });
  f.load('common/utils/HoldingHandManager');
  const manager = f.run('HoldingHandManager');
  manager.init({}); manager.activate(); manager.holdingHandChanged(1); manager.pause();
  assert.equal(manager.getStatus(), 'unsupported');
  assert.equal(storage.get('left'), false);
});
test('supported motion subscriptions and callbacks retain left/right behavior', () => {
  const storage = new Map(), calls = [];
  const f = uiFixture({ canIUse: () => true,
    motion: { HoldingHandStatus: { LEFT_HAND_HELD: 1, RIGHT_HAND_HELD: 2 },
      on: (...args) => calls.push(['on', ...args]), off: (...args) => calls.push(['off', ...args]) },
    SMART_REACH_LEFT_HAND_STORAGE_KEY: 'left', SMART_REACH_STATUS_STORAGE_KEY: 'status',
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value), get: key => storage.get(key) },
    AppStateEventBus: { isForeground: () => true }, preferences: { getPreferencesSync: () => ({ getSync: () => true }) }, Log: { i() {} } });
  f.load('common/utils/HoldingHandManager');
  const manager = f.run('HoldingHandManager');
  manager.init({}); manager.activate(); manager.activate();
  assert.equal(calls.length, 1);
  calls[0][2](1); assert.equal(storage.get('left'), true);
  calls[0][2](2); assert.equal(storage.get('left'), false);
  manager.pause(); assert.equal(calls[1][0], 'off'); assert.equal(calls[0][2], calls[1][2]);
});
test('image upload reports file errors without reaching the network', async () => {
  let posts = 0;
  const f = uiFixture({ util: { Base64Helper: class {} }, IMAGE_EXTENSIONS: [],
    CurrentSite: { epoch: 0 }, SessionEventBus: { getCurrentVersion: () => 1 },
    fs: { OpenMode: { READ_ONLY: 0 }, openSync() { throw new Error('file missing'); } }, Log: { i() {} } });
  f.load('services/upload/UploadService');
  const upload = new (f.run('UploadService'))({ post: async () => { posts++; } });
  upload.settings = async () => ({ maxImageSizeKb: 1024 });
  assert.equal((await upload.uploadImageUri('source')).error, '图片读取失败');
  assert.equal(posts, 0);
});
test('a failed native image read releases its queue slot and the same URL can be requested again', async () => {
  const f = uiFixture({ Log: { i() {} } });
  f.load('services/network/BridgeImageLoader');
  const loader = f.run('new BridgeImageLoader("test", 1, 4, 512, 1048576)');
  const requests = [], first = 'https://linux.do/uploads/one.png', next = 'https://linux.do/uploads/two.png';
  loader.attachBridge({ mediaScope: () => 'user', publicImages: () => undefined,
    async getImageBase64(url) { requests.push(url); throw new Error('read failed'); } });
  assert.deepEqual(await Promise.all([loader.load(first), loader.load(next)]), [undefined, undefined]);
  assert.equal(await loader.load(first), undefined);
  assert.deepEqual(requests, [first, next, first]);
});
