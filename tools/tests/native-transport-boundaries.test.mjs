import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const payload = JSON.stringify({ statusCode: 200, body: 'AA==', contentType: 'image/png' });
const url = 'https://linux.do/uploads/private.png';

function fixture() {
  const site = { epoch: 1 };
  const images = [], decoded = [], events = [], downloads = [], notices = [];
  let version = 1;
  let delegate;
  const controller = {
    setDownloadDelegate(value) { delegate = value; },
    startDownload(target) { downloads.push(target); },
    runJavaScript: async () => ''
  };
  const f = uiFixture({ CurrentSite: site, SessionEventBus: { getCurrentVersion: () => version },
    Log: { i() {} }, setTimeout, clearTimeout,
    AppConstants: { HAS_ACTIVE_SITE: true, BASE_URL: 'https://linux.do' },
    createImageFetchScript: target => target, createUploadScript: () => 'UPLOAD', createFetchScript: path => path,
    MessageBusEventBus: { publishPayload: input => events.push(JSON.parse(input)) },
    DownloadEventBus: { notify: notice => notices.push(notice) },
    webview: { WebDownloadDelegate: class {
      onBeforeDownload(fn) { this.before = fn; }
      onDownloadFinish(fn) { this.finish = fn; }
      onDownloadFailed(fn) { this.fail = fn; }
    } }, fs: { accessSync: () => true, unlinkSync() {} },
    util: { Base64Helper: class { decodeSync() { return new Uint8Array([0]); } }, Type: { BASIC: 0 } },
    image: { createImageSource() { return { createPixelMap: () => new Promise(resolve => decoded.push(resolve)), release() {} }; } }
  });
  for (const path of ['network/NetworkTypes', 'network/NetworkResults', 'message/MessageBusEventBus',
    'network/ArkWebNetworkBridge', 'network/BridgeImageLoader']) f.load('services/' + path);
  // Observe events actually forwarded by the bridge, keeping the real payload parser.
  f.run('MessageBusEventBus.publishPayload = globalThis.MessageBusEventBus.publishPayload');
  const bridge = f.run('new ArkWebNetworkBridge()');
  const cache = f.run("new BridgeImageLoader('test', 1, 10, 0, 1024)");
  cache.attachBridge(bridge);
  bridge.attachController(controller);
  bridge.setDownloadContext({ filesDir: '/sandbox' });
  bridge.setExecutor({ run: target => new Promise(resolve => images.push({ target, resolve })) });
  return { f, bridge, cache, site, images, decoded, events, downloads, notices, controller, delegate,
    changeAccount: () => ++version, pixel: () => ({ getPixelBytesNumber: () => 4 }) };
}

const downloadItem = (guid, original, name = 'clip.mp4') => ({
  getGuid: () => guid, getSuggestedFileName: () => name, getOriginalUrl: () => original,
  getUrl: () => 'https://cdn.example/redirected', getFullPath() { return this.path; },
  start(path) { this.path = path; }, cancel() { this.cancelled = true; }
});

test('business media, streaming and recovery contracts do not import ArkWebNetworkBridge', () => {
  const types = readEts('services/network/NetworkTypes');
  assert.doesNotMatch(types.match(/interface JsonNetworkClient\s*\{[^}]+}/s)[0], /uploadImage/);
  for (const service of ['network/BridgeImageLoader', 'challenge/ChallengeRecoveryCoordinator', 'site/SiteSwitchCoordinator']) {
    assert.doesNotMatch(readEts('services/' + service), /import[^;]*ArkWebNetworkBridge/);
  }
  assert.match(readEts('services/presence/TopicPresenceService'), /RealtimeChannelClient/);
});

for (const change of ['account', 'site']) {
  test(`raw image bytes are discarded after changing ${change}`, async () => {
    const h = fixture();
    const fetching = h.bridge.getImageBase64(url);
    await flush();
    assert.equal(h.images.length, 1);
    if (change === 'account') h.changeAccount(); else h.site.epoch++;
    h.images[0].resolve(payload);
    assert.equal((await fetching).ok, false);
  });
}

test('late image decoding and an old queued image cannot populate the new account cache', async () => {
  const h = fixture();
  const decoding = h.cache.load(url), queued = h.cache.load(url + '?second');
  await flush();
  h.images[0].resolve(payload);
  await flush();
  assert.equal(h.decoded.length, 1);
  h.changeAccount();
  const replacement = h.cache.load(url);
  h.decoded[0](h.pixel());
  assert.equal(await decoding, undefined);
  assert.equal(await queued, undefined);
  await flush();
  assert.equal(h.images.length, 2);
  assert.equal(h.images[1].target, url);
  h.images[1].resolve(payload);
  await flush();
  const pixel = h.pixel();
  h.decoded[1](pixel);
  assert.equal(await replacement, pixel);
  assert.equal(h.cache.getCached(url), pixel);
  h.changeAccount();
  assert.equal(h.cache.getCached(url), undefined);
});

test('an old media completion cannot satisfy or cache a replacement account download of the same URL', async () => {
  const h = fixture();
  const a = downloadItem('old', url), b = downloadItem('new', url);
  const observedOld = h.bridge.downloadMedia(url).catch(() => 'discarded');
  h.delegate.before(a);
  h.changeAccount();
  const current = h.bridge.downloadMedia(url);
  try {
    assert.equal(h.downloads.length, 2);
    h.delegate.before(b);
    assert.notEqual(a.path, b.path);
    h.delegate.finish(a);
    assert.equal(await observedOld, 'discarded');
    h.delegate.finish(b);
    assert.equal(await current, b.path);
    assert.equal(await h.bridge.downloadMedia(url), b.path);
  } finally {
    h.bridge.mediaWaiters.forEach(waiter => clearTimeout(waiter.timeoutId));
  }
});

test('attachment and media callbacks match the original URL even after redirects and out of order', async () => {
  const h = fixture();
  const attachment = downloadItem('a', 'https://linux.do/uploads/document.pdf', 'document.pdf');
  const media = downloadItem('video', url);
  assert.equal(h.bridge.startDownload(attachment.getOriginalUrl()), true);
  const pending = h.bridge.downloadMedia(url);
  try {
    h.delegate.before(media);
    h.delegate.before(attachment);
    assert.equal(media.path, '/sandbox/media_cache/video_clip.mp4');
    assert.equal(attachment.path, '/sandbox/download/document.pdf');
    h.delegate.finish(attachment);
    h.delegate.finish(media);
    assert.equal(await pending, media.path);
    assert.deepEqual(h.notices.map(event => event.filePath), [attachment.path]);
  } finally {
    h.bridge.mediaWaiters.forEach(waiter => clearTimeout(waiter.timeoutId));
  }
});

test('unrecognized and old-account downloads neither start nor emit attachment notifications', () => {
  const h = fixture();
  const stale = downloadItem('stale', url);
  assert.equal(h.bridge.startDownload(url), true);
  h.changeAccount();
  const live = downloadItem('live', `${url}?live`);
  const unknown = downloadItem('unknown', `${url}?unknown`);
  assert.equal(h.bridge.startDownload(live.getOriginalUrl()), true);
  for (const rejected of [unknown, stale]) {
    h.delegate.before(rejected);
    assert.equal(rejected.cancelled, true);
    assert.equal(rejected.path, undefined);
    h.delegate.fail(rejected);
  }
  h.delegate.before(live);
  h.delegate.finish(live);
  assert.equal(live.path, '/sandbox/download/clip.mp4');
  assert.deepEqual(h.notices.map(event => event.filePath), [live.path]);
});

test('a URL whose first download has not started cannot be reused ambiguously', async () => {
  const h = fixture();
  assert.equal(h.bridge.startDownload(url), true);
  h.changeAccount();
  const result = h.bridge.downloadMedia(url);
  try {
    assert.equal(h.downloads.length, 1);
    await assert.rejects(result, /正在启动/);
  } finally {
    h.bridge.mediaWaiters.forEach(waiter => clearTimeout(waiter.timeoutId));
  }
});

test('a write queued behind host reload is discarded when guest transport replaces it', async () => {
  const h = fixture();
  h.bridge.markHostLoadIssued();
  const writing = h.bridge.uploadImage('AA==', 'image.png', 'image/png');
  h.bridge.setPublicClient({ dispose() {} });
  h.bridge.markHostReady();
  await flush();
  for (const call of h.images) call.resolve(JSON.stringify({ statusCode: 200, body: '{}' }));
  assert.equal((await writing).error?.failureKind, 'local_abort');
  assert.deepEqual(h.images, []);
});

test('upload prepared under an old account is never posted under its replacement', async () => {
  const h = fixture();
  h.f.load('services/upload/UploadService');
  const calls = [];
  const service = new (h.f.run('UploadService'))({ uploadImage: async () => {
    calls.push('upload'); return { success: true, data: '{"short_url":"upload://old"}' };
  } });
  service.settings = async () => ({ maxImageSizeKb: 512 });
  service.encodeForUpload = async () => {
    h.changeAccount(); return { file: { byteLength: 1, base64: 'AA==', fileName: 'image.png', mimeType: 'image/png' } };
  };
  const result = await service.uploadImageUri('image');
  assert.deepEqual(calls, []);
  assert.match(result.error, /会话/);
});

test('unbound client refuses JSON, uploads and media without dispatching anything', async () => {
  const h = fixture();
  const bridge = h.f.run('new ArkWebNetworkBridge()');
  assert.equal((await bridge.getJson('/latest.json')).error.failureKind, 'host_not_ready');
  assert.equal((await bridge.uploadImage('AA==', 'image.png', 'image/png')).error.failureKind, 'host_not_ready');
  assert.equal((await bridge.getImageBase64(url)).ok, false);
  assert.equal(bridge.startDownload(url), false);
  await assert.rejects(bridge.downloadMedia(url), /尚未就绪/);
  assert.deepEqual(h.images, []);
  assert.deepEqual(h.downloads, []);
});

test('a dispatched multipart request is not replayed when the session changes', async () => {
  const h = fixture();
  const uploading = h.bridge.uploadImage('AA==', 'image.png', 'image/png');
  await flush();
  assert.deepEqual(h.images.map(call => call.target), ['UPLOAD']);
  h.changeAccount();
  h.images[0].resolve(JSON.stringify({ statusCode: 200, body: '{"short_url":"upload://old"}' }));
  assert.equal((await uploading).error.failureKind, 'local_abort');
  assert.equal(h.images.length, 1);
});

test('MessageBus drops old account events and stops exposing its client ID on account change', () => {
  const h = fixture();
  const send = (version, id) => h.bridge.webviewExecutor.onBusEvent(JSON.stringify({
    type: 'status', stage: 'config-ready', siteEpoch: 1, sessionVersion: version, message: `clientId=${id}`
  }));
  h.f.context.buildMessageBusScript = () => '';
  h.bridge.startMessageBus();
  send(1, 'first');
  assert.equal(h.bridge.getMessageBusClientId(), 'first');
  h.changeAccount();
  assert.equal(h.bridge.getMessageBusClientId(), '');
  send(1, 'late');
  assert.equal(h.events.length, 1);
  h.bridge.startMessageBus();
  send(2, 'second');
  assert.equal(h.bridge.getMessageBusClientId(), 'second');
  assert.equal(h.events.length, 2);
  h.f.context.buildMessageBusStopScript = () => '';
  h.bridge.stopMessageBus();
  send(2, 'after-stop');
  assert.equal(h.bridge.getMessageBusClientId(), '');
  assert.equal(h.events.length, 2);
});

test('entering guest mode closes the old realtime channel and cannot restart it', () => {
  const h = fixture(), scripts = [];
  h.controller.runJavaScript = async script => scripts.push(script);
  h.f.context.buildMessageBusScript = () => 'start';
  h.f.context.buildMessageBusStopScript = () => 'stop';
  h.bridge.startMessageBus();
  h.bridge.setPublicClient({ dispose() {} });
  h.bridge.startMessageBus();
  assert.deepEqual(scripts, ['start', 'stop']);
});

test('recovery ignores a previous round and remains usable after a rejected probe', async () => {
  const pending = [], events = [];
  const f = uiFixture({ Log: { i() {} }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 2, clearTimeout() {} });
  for (const name of ['network/NetworkTypes', 'challenge/ChallengeRecoveryEventBus', 'challenge/ChallengeResolutionProbe',
    'challenge/ChallengeRecoveryCoordinator']) f.load(`services/${name}`);
  const client = { getJson: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) };
  const coordinator = new (f.run('ChallengeRecoveryCoordinator'))(client, () => true,
    () => events.push('ok'), () => events.push('sheet'));
  const valid = { success: true, statusCode: 200, challengeState: 'none', data: '{"topic_list":{"topics":[]}}' };
  coordinator.handleChallengeSignal('first');
  const old = coordinator.poll();
  coordinator.resetForSiteSwitch();
  coordinator.handleChallengeSignal('second');
  const next = coordinator.poll();
  pending.shift().resolve(valid);
  await old;
  assert.deepEqual(events, []);
  pending.shift().reject(new Error('offline'));
  await next;
  const last = coordinator.poll();
  pending.shift().resolve(valid);
  await last;
  assert.deepEqual(events, ['ok']);
});
