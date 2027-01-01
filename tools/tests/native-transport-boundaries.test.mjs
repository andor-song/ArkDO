import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fixture as networkFixture, json } from './helpers/native-account-network.mjs';
import { mediaFixture, forumImage, forumFile, cdnFile, png, bytes, reply, deferred, tick } from './helpers/native-media-network.mjs';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const busResult = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
const busPacket = entries => busResult(JSON.stringify(entries));

function accountFixture(t, options) {
  const h = networkFixture(options);
  const clients = [h.client];
  t.after(() => {
    h.bridge.stopMessageBus();
    h.bridge.setNativeRealtime(undefined);
    h.bridge.setPublicClient(undefined);
    h.bridge.setNativeAccountReads(undefined);
    for (const client of clients) client.dispose();
  });
  return { ...h, makeClient: (...args) => {
    const client = h.makeClient(...args); clients.push(client); return client;
  } };
}

// The real engine owns readiness, IDs, cursors, cancellation and emissions.
// Only platform timers/UUID and the read-only asynchronous port are controlled.
// A cancelled port refuses future reads, but an already-held SDK reply may arrive late.
function realtimeFixture(t) {
  const h = accountFixture(t), timers = new Map(), ports = [], calls = [], events = [], engines = [];
  let timerId = 0, uuid = 0;
  Object.assign(h.f.context, {
    setTimeout(fn, delay) {
      assert.ok(Number.isFinite(delay) && delay > 0);
      timers.set(++timerId, { fn, delay }); return timerId;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  h.f.context.util.generateRandomUUID = () => `${(++uuid).toString(16).padStart(8, '0')}-89ab-4cde-8fab-0123456789ab`;
  h.f.load('services/message/MessageBusEventBus');
  h.f.load('services/message/NativeMessageBus');
  const eventBus = h.f.run('MessageBusEventBus');
  const unsubscribe = eventBus.subscribe(event => events.push(JSON.parse(JSON.stringify(event))));
  const bind = (client = h.client) => {
    const epoch = h.site.epoch, version = h.state.version;
    const authority = client.captureAuthority();
    const createPort = () => {
      const port = { cancelled: 0, disposed: 0, blockedReads: 0,
        readConfig() { return read('config'); },
        poll(clientId, sequence, channels) {
          return read('poll', { clientId, sequence, channels: JSON.parse(JSON.stringify(channels)) });
        },
        cancel() { this.cancelled++; },
        dispose() { this.disposed++; }
      };
      const read = (kind, args = {}) => {
        if (port.cancelled || port.disposed) {
          port.blockedReads++;
          return Promise.reject(new Error('a retired port cannot dispatch another read'));
        }
        const held = deferred(); calls.push({ kind, port, ...args, ...held }); return held.promise;
      };
      ports.push(port); return port;
    };
    const engine = new (h.f.run('NativeMessageBus'))(createPort,
      () => h.site.epoch === epoch && h.state.version === version && authority.owns(),
      event => eventBus.publishPayload(JSON.stringify(event)), epoch, version);
    engines.push(engine); h.bridge.setNativeRealtime(engine); return engine;
  };
  t.after(async () => {
    h.bridge.stopMessageBus(); h.bridge.setNativeRealtime(undefined);
    for (const engine of engines) engine.dispose();
    for (const call of calls) call.resolve(call.kind === 'config' ? busResult({ userId: 42 }) : busPacket([]));
    await flush(); unsubscribe();
    assert.equal(timers.size, 0, 'teardown clears all engine timers');
    assert.ok(ports.every(port => port.cancelled === 1 && port.disposed === 1), 'every owned port closes exactly once');
    assert.ok(ports.every(port => port.blockedReads === 0), 'the engine never reuses a retired port');
  });
  return { ...h, timers, ports, calls, events, bind };
}

test('business media, streaming and recovery contracts do not import ArkWebNetworkBridge', () => {
  const types = readEts('services/network/NetworkTypes');
  assert.doesNotMatch(types.match(/interface JsonNetworkClient\s*\{[^}]+}/s)[0], /uploadImage/);
  for (const service of ['network/BridgeImageLoader', 'challenge/ChallengeRecoveryCoordinator', 'site/SiteSwitchCoordinator']) {
    assert.doesNotMatch(readEts('services/' + service), /import[^;]*ArkWebNetworkBridge/);
  }
  assert.match(readEts('services/presence/TopicPresenceService'), /RealtimeChannelClient/);
});

// The native media fixture exercises Bridge -> account client -> RCP Port ->
// binary validator -> stores. Only OS I/O is replaced; there is no Web delegate.
for (const change of ['account', 'site']) {
  test(`raw image bytes are discarded after changing ${change}`, async t => {
    const h = mediaFixture(t), held = deferred();
    h.control.reply = () => held.promise;
    const fetching = h.bridge.getImageBase64(forumImage);
    await tick();
    assert.equal(h.wire.length, 1);
    if (change === 'account') h.state.version++; else h.site.epoch++;
    // No explicit setter: late ownership checks must reject natural changes too.
    held.resolve(reply(png(), 'image/png'));
    assert.equal((await fetching).ok, false);
    assert.equal(h.web.length, 0);
    assert.equal(h.decoded.length, 0);
  });
}

test('late image decoding and an old queued image cannot populate the new account cache', async t => {
  const h = mediaFixture(t), pixels = [];
  h.f.load('services/network/BridgeImageLoader');
  const cache = new (h.f.run('BridgeImageLoader'))('test', 1, 10, 0, 1024);
  cache.attachBridge(h.bridge);
  h.control.pixel = () => { const held = deferred(); pixels.push(held); return held.promise; };
  const decoding = cache.load(forumImage), queued = cache.load(forumImage + '?second');
  await tick();
  assert.equal(pixels.length, 1);
  h.state.version++;
  h.bridge.setNativeAccountReads(h.makeClient());
  const replacement = cache.load(forumImage);
  pixels[0].resolve({ getPixelBytesNumber: () => 4 });
  assert.equal(await decoding, undefined);
  assert.equal(await queued, undefined);
  await tick();
  assert.equal(h.wire.length, 2);
  assert.equal(h.wire[1].url, forumImage, 'old queued URL must never be dispatched');
  assert.equal(pixels.length, 2);
  const pixel = { getPixelBytesNumber: () => 4 };
  pixels[1].resolve(pixel);
  assert.equal(await replacement, pixel);
  assert.equal(cache.getCached(forumImage), pixel);
  h.state.version++;
  assert.equal(cache.getCached(forumImage), undefined);
  assert.equal(h.web.length, 0);
});

test('an old media completion cannot satisfy or cache a replacement account download of the same URL', async t => {
  const h = mediaFixture(t), old = deferred(), fresh = deferred();
  h.control.reply = () => old.promise;
  const previous = h.bridge.downloadMedia(forumFile), discarded = assert.rejects(previous);
  await tick();
  h.state.version++;
  h.bridge.setNativeAccountReads(h.makeClient());
  await discarded;
  h.control.reply = () => fresh.promise;
  const current = h.bridge.downloadMedia(forumFile);
  let completed = false;
  current.then(() => { completed = true; }, () => { completed = true; });
  await tick();
  assert.equal(h.wire.length, 2);
  old.resolve(reply(bytes(9)));
  await tick();
  assert.equal(completed, false, 'old completion cannot resolve the new URL waiter');
  fresh.resolve(reply(bytes(4, 5)));
  const path = await current;
  assert.deepEqual([...readFileSync(path)], [4, 5]);
  assert.equal(await h.bridge.downloadMedia(forumFile), path);
  assert.equal(h.wire.length, 2);
  assert.equal(h.list().length, 1);
  assert.equal(h.web.length, 0);
});

test('attachment and media remain correlated after redirects and out-of-order completion', async t => {
  const h = mediaFixture(t), document = deferred(), media = deferred();
  const attachment = 'https://linux.do/uploads/short-url/document.pdf';
  const documentCdn = 'https://cdn3.ldstatic.com/original/4X/a/b/c/document.pdf';
  h.control.reply = request => {
    if (request.url === attachment) return reply(bytes(99), '', 302, { location: documentCdn });
    if (request.url === forumFile) return reply(bytes(98), '', 302, { location: cdnFile });
    return request.url === documentCdn ? document.promise : media.promise;
  };
  assert.equal(h.bridge.startDownload(attachment), true);
  const pending = h.bridge.downloadMedia(forumFile);
  await tick();
  assert.equal(h.wire.length, 4);
  media.resolve(reply(bytes(7, 8)));
  const path = await pending;
  assert.equal(dirname(normalize(path)), join(h.root, 'media_cache'));
  assert.deepEqual([...readFileSync(path)], [7, 8]);
  assert.equal(h.events.length, 0);
  document.resolve(reply(bytes(37, 80, 68, 70), 'application/pdf'));
  await tick();
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].success, true);
  assert.equal(dirname(normalize(h.events[0].filePath)), join(h.root, 'download'));
  assert.deepEqual([...readFileSync(h.events[0].filePath)], [37, 80, 68, 70]);
  assert.equal(h.handles.size, 0);
  assert.equal(h.web.length, 0);
});

test('unrecognized and old-account downloads neither dispatch nor emit attachment notifications', async t => {
  const h = mediaFixture(t), old = deferred();
  h.control.reply = () => old.promise;
  assert.equal(h.bridge.startDownload(forumFile), true);
  await tick();
  h.state.version++;
  h.bridge.setNativeAccountReads(h.makeClient());
  assert.equal(h.bridge.startDownload('https://unknown.test/uploads/clip.mp4'), false);
  h.control.reply = () => reply(bytes(2, 3));
  assert.equal(h.bridge.startDownload(forumFile + '?live'), true);
  await tick();
  assert.equal(h.wire.length, 2);
  assert.equal(h.events.length, 1);
  const path = h.events[0].filePath;
  assert.deepEqual([...readFileSync(path)], [2, 3]);
  old.resolve(reply(bytes(9)));
  await tick();
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].filePath, path);
  assert.equal(h.web.length, 0);
});

test('pending native downloads deduplicate canonical URLs but never retain revoked account ownership', async t => {
  const h = mediaFixture(t), old = deferred(), fresh = deferred();
  h.control.reply = () => old.promise;
  assert.equal(h.bridge.startDownload('/uploads/short-url/movie.mp4'), true);
  assert.equal(h.bridge.startDownload(forumFile), false);
  await tick();
  assert.equal(h.wire.length, 1);
  h.state.version++;
  h.bridge.setNativeAccountReads(h.makeClient());
  h.control.reply = () => fresh.promise;
  assert.equal(h.bridge.startDownload(forumFile), true);
  assert.equal(h.bridge.startDownload('/uploads/short-url/movie.mp4'), false);
  await tick();
  assert.equal(h.wire.length, 2);
  old.resolve(reply(bytes(9)));
  await tick();
  assert.equal(h.events.length, 0, 'old token cannot publish the replacement grant');
  assert.equal(h.bridge.startDownload(forumFile), false, 'old completion cannot delete replacement intent');
  fresh.resolve(reply(bytes(5, 6)));
  await tick();
  assert.equal(h.events.length, 1);
  assert.deepEqual([...readFileSync(h.events[0].filePath)], [5, 6]);
  assert.equal(h.web.length, 0);
});

// Break caught: an unbound upload waits for a removed host or is replayed as a guest write.
test('unbound upload fails immediately and guest replacement cannot queue or replay a write', { timeout: 5000 }, async t => {
  const h = accountFixture(t, { bind: false });
  const writing = h.bridge.uploadImage('AA==', 'image.png', 'image/png');
  const result = await Promise.race([writing, flush().then(() => 'still-pending')]);
  assert.notEqual(result, 'still-pending', 'unbound uploads must settle without a host-ready signal');
  assert.equal(result.error?.failureKind, 'host_not_ready');
  h.setGuest();
  assert.equal((await writing).error?.failureKind, 'host_not_ready', 'guest selection cannot revive the rejected upload');
  assert.equal((await h.bridge.uploadImage('AA==', 'image.png', 'image/png')).error?.failureKind, 'local_abort');
  assert.equal((await h.bridge.postForm('/posts', 'raw=hello')).error?.failureKind, 'local_abort');
  await flush();
  assert.equal(h.wire.length, 0);
  assert.equal(h.lookups.length, 0);
  assert.equal(h.web.length, 0);
});

test('upload prepared under an old account is never posted under its replacement', async t => {
  const h = accountFixture(t);
  h.f.load('services/upload/UploadService');
  const service = new (h.f.run('UploadService'))(h.bridge);
  // Settings lookup and ImageKit/file preparation are outside this ownership test;
  // the service's captured owner and its final submission check remain real.
  service.settings = async () => ({ maxImageSizeKb: 512 });
  service.encodeForUpload = async () => {
    h.state.version++;
    h.bridge.setNativeAccountReads(h.makeClient());
    return { file: { byteLength: 1, base64: 'AA==', fileName: 'image.png', mimeType: 'image/png' } };
  };
  const result = await service.uploadImageUri('image');
  assert.match(result.error, /会话/);
  assert.equal(h.wire.length, 0);
  assert.equal(h.lookups.length, 0);
  assert.equal(h.web.length, 0);
});

test('unbound client refuses JSON, uploads and media without dispatching anything', async t => {
  const h = mediaFixture(t, { bound: false });
  const bridge = new h.f.context.ArkWebNetworkBridge();
  assert.equal((await bridge.getJson('/latest.json')).error.failureKind, 'host_not_ready');
  assert.equal((await bridge.uploadImage('AA==', 'image.png', 'image/png')).error.failureKind, 'host_not_ready');
  assert.equal((await bridge.getImageBase64(forumImage)).ok, false);
  assert.equal(bridge.startDownload(forumFile), false);
  await assert.rejects(bridge.downloadMedia(forumFile), /尚未就绪/);
  assert.equal(h.wire.length, 0);
  assert.equal(h.web.length, 0);
});

// Break caught: a late successful multipart SDK response crosses sessions or causes a second write.
test('a dispatched native multipart request is not replayed when the session changes', { timeout: 5000 }, async t => {
  const h = accountFixture(t), held = deferred(), entered = deferred();
  t.after(async () => { held.resolve(json({ short_url: 'upload://old' })); await flush(); });
  h.control.reply = request => { entered.resolve(request); return held.promise; };
  const uploading = h.bridge.uploadImage('AA==', 'image.png', 'image/png');
  const request = await entered.promise;
  assert.deepEqual(h.wire.map(row => [row.method, row.url]), [
    ['GET', 'https://linux.do/session/csrf.json'], ['POST', 'https://linux.do/uploads.json']
  ]);
  assert.equal(request.headers['X-CSRF-Token'], 'native-csrf');
  assert.equal(request.headers.Cookie, '_t=account-A; _forum_session=session-A');
  assert.equal(request.headers['Content-Type'], undefined, 'the RCP multipart boundary must not be overridden');
  const fields = request.body.fields;
  assert.deepEqual([fields.upload_type, fields.relativePath, fields.name, fields.type],
    ['composer', 'null', 'image.png', 'image/png']);
  assert.equal(fields.file.contentType, 'image/png');
  assert.equal(fields.file.remoteFileName, 'image.png');
  assert.deepEqual([...new Uint8Array(fields.file.contentOrPath.content)], [0]);
  h.state.version++;
  h.bridge.setNativeAccountReads(h.makeClient());
  held.resolve(json({ short_url: 'upload://old' }));
  const result = await uploading;
  assert.equal(result.error?.failureKind, 'local_abort');
  assert.equal(result.data, undefined);
  await flush();
  assert.equal(h.wire.filter(row => row.method === 'POST').length, 1);
  assert.equal(h.wire.length, 2, 'no replacement CSRF preflight, write, or replay');
  assert.equal(h.web.length, 0);
});

// Break caught: Bridge/engine ownership lets an old config/poll publish or retain a ready ID.
test('real native MessageBus drops old account results and clears its ID on session change and stop', async t => {
  const h = realtimeFixture(t), first = h.bind();
  assert.equal(h.bridge.getMessageBusClientId(), '');
  h.bridge.startMessageBus();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].kind, 'config');
  assert.equal(h.bridge.getMessageBusClientId(), '', 'readiness requires real configuration');
  h.calls[0].resolve(busResult({ userId: 42 }));
  await flush();
  const oldPoll = h.calls[1], firstId = h.bridge.getMessageBusClientId();
  assert.equal(oldPoll.kind, 'poll');
  assert.match(firstId, /^[a-f0-9]{32}$/);
  assert.equal(oldPoll.clientId, firstId);
  oldPoll.resolve(busPacket([{ channel: '/notification/42', message_id: 1, data: { unread_notifications: 2 } }]));
  await flush();
  assert.deepEqual(h.events.filter(event => event.type === 'message').map(event =>
    [event.channel, event.messageId, event.data.unread_notifications]), [['/notification/42', 1, 2]]);
  // Retire the first run and hold another real poll across natural session drift.
  h.bridge.stopMessageBus();
  assert.equal(first.getMessageBusClientId(), '');
  assert.equal(h.bridge.getMessageBusClientId(), '');
  h.bridge.startMessageBus();
  h.calls[2].resolve(busResult({ userId: 42 }));
  await flush();
  const stalePoll = h.calls[3], eventCount = h.events.length;
  assert.notEqual(h.bridge.getMessageBusClientId(), firstId);
  h.state.version++;
  assert.equal(h.bridge.getMessageBusClientId(), '');
  assert.equal(first.getMessageBusClientId(), '', 'the engine itself must retire the stale ID');
  stalePoll.resolve(busPacket([{ channel: '/notification/42', message_id: 9, data: { unread_notifications: 99 } }]));
  await flush();
  assert.equal(h.events.length, eventCount, 'late old-account packets cannot reach the real event bus');
  assert.equal(h.timers.size, 0);
  const replacement = h.makeClient();
  h.bridge.setNativeAccountReads(replacement);
  const second = h.bind(replacement);
  h.bridge.startMessageBus();
  h.calls[4].resolve(busResult({ userId: 43 }));
  await flush();
  const currentPoll = h.calls[5], secondId = h.bridge.getMessageBusClientId();
  assert.match(secondId, /^[a-f0-9]{32}$/);
  assert.notEqual(secondId, firstId);
  assert.ok(currentPoll.channels.some(channel => channel.name === '/notification/43'));
  const beforeStop = h.events.length;
  h.bridge.stopMessageBus();
  assert.equal(h.bridge.getMessageBusClientId(), '');
  assert.equal(second.getMessageBusClientId(), '');
  currentPoll.resolve(busPacket([{ channel: '/notification/43', message_id: 1, data: { unread_notifications: 99 } }]));
  await flush();
  assert.equal(h.events.length, beforeStop);
  assert.equal(h.calls.length, 6);
  assert.equal(h.wire.length, 0);
  assert.equal(h.web.length, 0);
});

test('entering guest mode cancels a real native bus config and cannot restart the old channel', async t => {
  const h = realtimeFixture(t), engine = h.bind();
  h.bridge.startMessageBus();
  const config = h.calls[0], count = h.events.length;
  h.setGuest();
  assert.equal(h.ports[0].cancelled, 1);
  assert.equal(h.ports[0].disposed, 1);
  assert.equal(h.bridge.getMessageBusClientId(), '');
  assert.equal(engine.getMessageBusClientId(), '');
  config.resolve(busResult({ userId: 42 }));
  await flush();
  h.bridge.startMessageBus();
  h.bridge.subscribeTopicChannel(42, 9);
  h.bridge.unsubscribeTopicChannel(42);
  h.bridge.stopMessageBus();
  h.bridge.setPublicClient(undefined);
  h.bridge.startMessageBus();
  assert.equal(h.calls.length, 1, 'neither guest mode nor clearing it may revive a revoked native run');
  assert.equal(h.events.length, count, 'late config cannot publish readiness or create a client ID');
  assert.equal(h.bridge.getMessageBusClientId(), '');
  assert.equal(h.timers.size, 0);
  assert.equal(h.wire.length, 0);
  assert.equal(h.web.length, 0);
});

test('manual recovery ignores a previous round and remains usable after a rejected probe', async () => {
  const pending = [], events = [];
  const f = uiFixture({ Log: { i() {} }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 2, clearTimeout() {} });
  for (const name of ['network/NetworkTypes', 'challenge/ChallengeRecoveryEventBus', 'challenge/ChallengeResolutionProbe',
    'challenge/ChallengeRecoveryCoordinator']) f.load(`services/${name}`);
  const client = { getJson: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) };
  const coordinator = new (f.run('ChallengeRecoveryCoordinator'))(client, () => events.push('ok'));
  const valid = { success: true, statusCode: 200, challengeState: 'none', data: '{"topic_list":{"topics":[]}}' };
  coordinator.notifySheetOpened();
  assert.equal(pending.length, 0);
  const old = coordinator.notifySheetResolved();
  coordinator.resetForSiteSwitch();
  coordinator.notifySheetOpened();
  const next = coordinator.notifySheetResolved();
  assert.equal(pending.length, 2);
  pending.shift().resolve(valid);
  assert.equal(await old, undefined);
  assert.deepEqual(events, []);
  pending.shift().reject(new Error('offline'));
  assert.equal(await next, false);
  assert.equal(await coordinator.notifySheetResolved(), undefined);
  assert.equal(pending.length, 0, 'no retry without a new visible verification');
  coordinator.notifySheetOpened();
  const last = coordinator.notifySheetResolved();
  pending.shift().resolve(valid);
  assert.equal(await last, true);
  assert.deepEqual(events, ['ok']);
});
