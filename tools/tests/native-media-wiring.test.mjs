import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { mediaFixture, forumImage, forumFile, cdnFile, png, bytes, reply, deferred, tick } from './helpers/native-media-network.mjs';

// Break caught: either identity still needs a browser host, or media bypasses
// native MIME/size/ownership validation on the way to images and local files.
// Normalize only host path comparisons: Harmony paths use '/' even on Windows Node.
for (const guest of [false, true]) {
  test(`${guest ? 'guest' : 'account'} images use native validated bytes without a Web host`, async t => {
    const f = mediaFixture(t, { guest });
    const result = await f.bridge.getImageBase64(forumImage);
    assert.equal(result.ok, true); assert.equal(result.contentType, 'image/png');
    assert.deepEqual(Buffer.from(result.base64, 'base64'), Buffer.from(png()));
    assert.equal(f.wire.length, 1); assert.equal(f.web.length, 0); assert.equal(f.released.length, 1);
    assert.equal(f.wire[0].headers.Cookie, guest ? undefined : '_t=account-A; _forum_session=session-A');
  });
  test(`${guest ? 'guest' : 'account'} media redirects stream only final bytes to an atomic local file`, async t => {
    const f = mediaFixture(t, { guest });
    f.control.reply = request => request.url === forumFile ? reply(bytes(99), '', 302, { location: cdnFile }) : reply(bytes(8, 0, 255));
    const pending = f.bridge.downloadMedia(forumFile), duplicate = f.bridge.downloadMedia(forumFile);
    pending.catch(() => {}); duplicate.catch(() => {});
    assert.equal(duplicate, pending, 'consumer-visible same-URL promise is deduplicated');
    const path = await pending;
    assert.equal(dirname(normalize(path)), join(f.root, 'media_cache')); assert.deepEqual([...readFileSync(path)], [8, 0, 255]);
    assert.equal(await f.bridge.downloadMedia(forumFile), path); assert.equal(f.wire.length, 2);
    assert.equal(f.wire[1].headers.Cookie, undefined); assert.equal(f.wire[1].headers['User-Api-Key'], undefined);
    assert.equal(f.wire[1].config.security.remoteValidation, 'system'); assert.equal(f.wire[1].config.transfer.autoRedirect, false);
    assert.equal(f.handles.size, 0); assert.equal(f.list().length, 1); assert.equal(f.web.length, 0);
  });
}

test('attachments are native, deduplicated while pending and correlated across out-of-order completion', async t => {
  const f = mediaFixture(t), a = deferred(), b = deferred(), other = forumFile.replace('movie', 'other');
  f.control.reply = request => request.url === forumFile ? a.promise : b.promise;
  assert.equal(f.bridge.startDownload(forumFile), true); assert.equal(f.bridge.startDownload(forumFile), false);
  assert.equal(f.bridge.startDownload(other), true); await tick(); assert.equal(f.wire.length, 2);
  b.resolve(reply(bytes(2))); await tick();
  assert.equal(f.events.length, 1); assert.equal(dirname(normalize(f.events[0].filePath)), join(f.root, 'download'));
  assert.deepEqual([...readFileSync(f.events[0].filePath)], [2]);
  a.resolve(reply(bytes(1))); await tick();
  assert.equal(f.events.length, 2); assert.deepEqual([...readFileSync(f.events[1].filePath)], [1]);
  assert.equal(f.events.every(event => event.success), true); assert.equal(f.events.some(event => event.fileName.includes('movie')), false);
  assert.equal(f.web.length, 0); assert.equal(f.handles.size, 0);
});

test('attachment failure emits one sanitized result and never retries or falls back to Web', async t => {
  const f = mediaFixture(t); f.control.reply = () => reply(bytes(1), 'text/html', 403, { 'cf-mitigated': 'challenge' });
  assert.equal(f.bridge.startDownload(forumFile + '?private=secret'), true); await tick();
  assert.equal(f.events.length, 1); assert.equal(f.events[0].success, false); assert.equal(f.events[0].filePath, '');
  assert.equal(f.wire.length, 1); assert.equal(f.web.length, 0); assert.equal(f.list().length, 0);
  assert.equal(f.logs.join('\n').includes('private=secret'), false);
  assert.equal(f.events[0].message, '请先完成站点验证，再重试');
});

test('attachment storage failure reaches the user once without a path, URL or raw error', async t => {
  const f = mediaFixture(t);
  f.f.context.fs.renameSync = path => { throw new Error('secret ' + path); };
  assert.equal(f.bridge.startDownload(forumFile + '?private=secret'), true); await tick();
  assert.equal(f.events.length, 1);
  assert.deepEqual(f.events[0], { success: false, filePath: '', fileName: '', message: '文件保存失败，请检查存储空间' });
  assert.equal(f.wire.length, 1); assert.equal(f.web.length, 0); assert.deepEqual(f.list(), []);
  assert.equal(f.logs.join('\n').includes('secret'), false);
});

for (const change of ['same-client', 'account', 'guest', 'epoch', 'session']) {
  test(`${change} transition fences pending image/file/attachment work and same-URL replacements`, async t => {
    const f = mediaFixture(t), old = deferred(); f.control.reply = () => old.promise;
    const image = f.bridge.getImageBase64(forumImage), file = f.bridge.downloadMedia(forumFile);
    const rejected = assert.rejects(file);
    assert.equal(f.bridge.startDownload(forumFile.replace('movie', 'attachment')), true); await tick();
    if (change === 'guest') f.setGuest();
    else if (change === 'epoch') f.site.epoch++;
    else if (change === 'session') f.state.version++;
    if (change !== 'guest') f.bridge.setNativeAccountReads(change === 'same-client' ? f.client : f.makeClient());
    assert.equal((await image).ok, false); await rejected;
    f.control.reply = request => request.url.endsWith('.png') ? reply(png(), 'image/png') : reply(bytes(5));
    const fresh = f.bridge.downloadMedia(forumFile), freshImage = f.bridge.getImageBase64(forumImage);
    assert.equal((await freshImage).ok, true); const path = await fresh;
    old.resolve(reply(bytes(9))); await tick();
    assert.equal(await f.bridge.downloadMedia(forumFile), path); assert.deepEqual([...readFileSync(path)], [5]);
    assert.equal(f.events.length, 0, 'revoked attachment completion cannot toast or open a file'); assert.equal(f.web.length, 0);
  });
}

test('context replacement revokes pending files and cannot publish into the new sandbox', async t => {
  const f = mediaFixture(t), old = deferred(); f.control.reply = () => old.promise;
  const task = f.bridge.downloadMedia(forumFile), rejected = assert.rejects(task);
  assert.equal(f.bridge.startDownload(forumFile.replace('movie', 'attachment')), true); await tick();
  f.bridge.setDownloadContext({ filesDir: f.alternate }); await rejected;
  f.control.reply = () => reply(bytes(7)); const path = await f.bridge.downloadMedia(forumFile);
  assert.equal(dirname(normalize(path)), join(f.alternate, 'media_cache'));
  old.resolve(reply(bytes(99))); await tick();
  assert.equal(f.events.length, 0); assert.equal(f.list().length, 0); assert.deepEqual([...readFileSync(path)], [7]);
});

// Break caught: disposing only the file store leaves all shared native Port
// slots occupied, so a new sandbox cannot start until obsolete requests finish.
for (const guest of [false, true]) {
  test(`${guest ? 'guest' : 'account'} context replacement frees saturated native media slots`, async t => {
    const h = mediaFixture(t, { guest }), old = deferred();
    h.control.reply = () => old.promise;
    const tasks = [forumFile, forumFile + '?two', forumFile + '?three'].map(url => h.bridge.downloadMedia(url));
    const rejected = tasks.map(task => assert.rejects(task));
    await tick();
    assert.equal(h.wire.length, 3);
    h.bridge.setDownloadContext({ filesDir: h.alternate });
    await Promise.all(rejected);
    h.control.reply = () => reply(bytes(6, 7));
    const path = await h.bridge.downloadMedia(forumFile);
    assert.equal(dirname(normalize(path)), join(h.alternate, 'media_cache'));
    assert.deepEqual([...readFileSync(path)], [6, 7]);
    assert.equal(h.wire.length, 4, 'new directory dispatch must not wait for obsolete hung I/O');
    old.resolve(reply(bytes(99)));
    await tick();
    assert.equal(h.events.length, 0);
    assert.equal(h.list().length, 0);
    assert.equal(await h.bridge.downloadMedia(forumFile), path);
    assert.equal(h.web.length, 0);
  });
}

test('explicit account rebind invalidates committed media cache even for the same client', async t => {
  const f = mediaFixture(t), old = await f.bridge.downloadMedia(forumFile);
  f.bridge.setNativeAccountReads(f.client); f.control.reply = () => reply(bytes(6));
  const path = await f.bridge.downloadMedia(forumFile); assert.notEqual(path, old);
  assert.deepEqual([...readFileSync(path)], [6]); assert.equal(f.wire.length, 2);
});

test('unbound, unsafe and missing-context downloads fail without a browser dispatch', async t => {
  const f = mediaFixture(t, { bound: false });
  assert.equal((await f.bridge.getImageBase64(forumImage)).ok, false);
  await assert.rejects(f.bridge.downloadMedia(forumFile)); assert.equal(f.bridge.startDownload(forumFile), false);
  f.bridge.setNativeAccountReads(f.client);
  assert.equal((await f.bridge.getImageBase64('https://evil.test/picture.png')).ok, false);
  await assert.rejects(f.bridge.downloadMedia('https://evil.test/file')); assert.equal(f.bridge.startDownload('javascript:alert(1)'), false);
  const g = mediaFixture(t, { context: false }); await assert.rejects(g.bridge.downloadMedia(forumFile));
  assert.equal(g.bridge.startDownload(forumFile), false);
  assert.equal(f.wire.length + g.wire.length + f.web.length + g.web.length, 0);
});

test('strict DoH resolution failure dispatches neither native fallback nor browser fallback', async t => {
  const f = mediaFixture(t); f.state.addresses = [];
  assert.equal((await f.bridge.getImageBase64(forumImage)).ok, false);
  await assert.rejects(f.bridge.downloadMedia(forumFile));
  assert.equal(f.bridge.startDownload(forumFile), true); await tick();
  assert.equal(f.events.length, 1); assert.equal(f.events[0].success, false);
  assert.equal(f.lookups.length, 3); assert.equal(f.wire.length, 0); assert.equal(f.web.length, 0); assert.equal(f.list().length, 0);
});

test('invalid raster, unsuccessful media and disposed guest never publish bytes', async t => {
  const f = mediaFixture(t, { guest: true });
  f.control.reply = () => reply(bytes(60, 104, 116, 109, 108, 62), 'image/png');
  assert.equal((await f.bridge.getImageBase64(forumImage)).ok, false); assert.equal(f.decoded.length, 0);
  f.control.reply = () => reply(bytes(1), 'video/mp4', 500); await assert.rejects(f.bridge.downloadMedia(forumFile));
  const guest = f.setGuest(); guest.dispose();
  assert.equal((await f.bridge.getImageBase64(forumImage)).ok, false); await assert.rejects(f.bridge.downloadMedia(forumFile));
  assert.equal(f.wire.length, 2); assert.equal(f.web.length, 0); assert.equal(f.list().length, 0);
});

// NMW-01: rejecting Store tasks alone does not free a retained guest's Port.
// Keep the SDK replies hung until replacement work has dispatched and finished.
for (const change of ['epoch', 'session']) {
  for (const explicit of [true, false]) {
    test(`NMW-01 guest ${change} ${explicit ? 'explicit' : 'lazy'} invalidation frees saturated media slots`, async t => {
      const f = mediaFixture(t, { guest: true }), old = deferred();
      t.after(() => old.resolve(reply(bytes(99))));
      f.control.reply = () => old.promise;
      const tasks = [forumFile, forumFile + '?two', forumFile + '?three'].map(url => f.bridge.downloadMedia(url));
      const rejected = tasks.map(task => assert.rejects(task));
      await tick(); assert.equal(f.wire.length, 3);
      if (change === 'epoch') f.site.epoch++; else f.state.version++;
      if (explicit) f.bridge.setNativeAccountReads(undefined);
      else assert.equal((await f.bridge.getImageBase64('https://evil.test/observe.png')).ok, false);
      await Promise.all(rejected);
      const cancelledBeforeReply = f.cancelled.slice();
      f.control.reply = () => reply(bytes(6, 7));
      const fresh = await f.bridge.downloadMedia(forumFile).then(path => ({ ok: true, path }), () => ({ ok: false }));
      t.diagnostic(JSON.stringify({ cancelledBeforeReply: cancelledBeforeReply.length, fresh: fresh.ok, dispatched: f.wire.length, web: f.web.length }));
      old.resolve(reply(bytes(99))); await tick();
      assert.equal(fresh.ok, true, 'retained guest must dispatch before obsolete I/O replies');
      assert.deepEqual(cancelledBeforeReply, f.wire.slice(0, 3).map(row => row.sdkRequest), 'invalidation cancels all old requests before their SDK replies');
      assert.equal(f.wire[0].session, f.wire[1].session);
      assert.equal(f.wire[0].session, f.wire[2].session);
      assert.equal(f.wire[0].session, f.wire[3].session, 'guest generation changes retain a reusable connection');
      assert.equal(f.wire.length, 4); assert.equal(f.web.length, 0); assert.equal(f.events.length, 0);
      assert.deepEqual([...readFileSync(fresh.path)], [6, 7]);
      assert.equal(await f.bridge.downloadMedia(forumFile), fresh.path);
      assert.equal(f.list().length, 1); assert.equal(f.handles.size, 0);
      assert.equal(f.wire.every(request => request.headers.Cookie === undefined), true);
    });
  }
}

// Matched grants remain reusable; mismatched grants must cancel promptly even
// when the next consumer only observes the changed scope (no grant setter).
for (const change of ['same-client', 'epoch-explicit', 'epoch-lazy', 'session-explicit', 'session-lazy']) {
  test(`NMW-01 account ${change} saturation cancels old reads without reviving mismatched authority`, async t => {
    const f = mediaFixture(t), old = deferred();
    t.after(() => old.resolve(reply(bytes(99))));
    f.control.reply = () => old.promise;
    const tasks = [forumFile, forumFile + '?two', forumFile + '?three'].map(url => f.bridge.downloadMedia(url));
    const rejected = tasks.map(task => assert.rejects(task));
    await tick(); assert.equal(f.wire.length, 3);
    if (change.startsWith('epoch')) f.site.epoch++;
    if (change.startsWith('session')) f.state.version++;
    if (change.endsWith('lazy')) await f.bridge.getImageBase64('https://evil.test/observe.png');
    else f.bridge.setNativeAccountReads(f.client);
    await Promise.all(rejected);
    const cancelledBeforeReply = f.cancelled.slice();
    f.control.reply = () => reply(bytes(4));
    if (change !== 'same-client') {
      await assert.rejects(f.bridge.downloadMedia(forumFile));
      assert.equal((await f.bridge.getImageBase64(forumImage)).ok, false);
      assert.equal(f.bridge.startDownload(forumFile), false, 'mismatched account cannot create attachment intent');
      assert.equal(f.wire.length, 3, 'mismatched authority cannot dispatch');
      f.bridge.setNativeAccountReads(f.makeClient());
    }
    const fresh = await f.bridge.downloadMedia(forumFile);
    old.resolve(reply(bytes(99))); await tick();
    assert.deepEqual(cancelledBeforeReply, f.wire.slice(0, 3).map(row => row.sdkRequest), 'scope observation cancels every old request before its SDK reply');
    assert.equal(f.wire[0].session, f.wire[1].session);
    assert.equal(f.wire[0].session, f.wire[2].session);
    if (change === 'same-client') assert.equal(f.wire[0].session, f.wire[3].session, 'same owner retains a reusable connection');
    else assert.notEqual(f.wire[0].session, f.wire[3].session, 'a replacement client owns a separate connection pool');
    assert.equal(f.wire.length, 4); assert.equal(f.web.length, 0); assert.equal(f.events.length, 0);
    assert.deepEqual([...readFileSync(fresh)], [4]); assert.equal(f.list().length, 1);
  });
}

for (const terminal of ['logged-out', 'expired-cookie']) {
  test(`NMW-02 ${terminal} notification promptly fences cached files, metadata-pending images and attachments`, async t => {
    const f = mediaFixture(t), metadata = deferred(), attachment = deferred();
    const attachmentUrl = forumFile.replace('movie', 'attachment'), revokeUrl = forumFile + '?revoke';
    t.after(() => { metadata.resolve({ size: { width: 40, height: 30 } }); attachment.resolve(reply(bytes(99))); });
    const cached = await f.bridge.downloadMedia(forumFile);
    f.control.info = () => metadata.promise;
    let imageResult;
    const image = f.bridge.getImageBase64(forumImage).then(result => { imageResult = result; return result; });
    await tick(); assert.equal(f.decoded.length, 1, 'network finished; ImageKit metadata is still pending');
    f.control.reply = request => request.url === attachmentUrl ? attachment.promise :
      reply(bytes(5), 'video/mp4', 200, terminal === 'logged-out' ? { 'discourse-logged-out': '1' } :
        { 'set-cookie': '_t=; Path=/; Max-Age=0; Secure; HttpOnly' });
    assert.equal(f.bridge.startDownload(attachmentUrl), true); await tick();
    const scope = f.bridge.mediaScope();
    await assert.rejects(f.bridge.downloadMedia(revokeUrl)); await tick();
    const settledAtRevocation = imageResult !== undefined, wireAtRevocation = f.wire.length;
    const cachedResult = await f.bridge.downloadMedia(forumFile).then(path => ({ ok: true, samePath: path === cached }), () => ({ ok: false }));
    const scopeChanged = f.bridge.mediaScope() !== scope;
    const newWireForCache = f.wire.length - wireAtRevocation;
    const acceptedAttachment = f.bridge.startDownload(attachmentUrl);
    const releasedAtRevocation = f.released.length;
    metadata.resolve({ size: { width: 40, height: 30 } }); attachment.resolve(reply(bytes(99)));
    const lateImage = await image; await tick();
    t.diagnostic(JSON.stringify({ owns: f.client.captureAuthority().owns(), scopeChanged, settledAtRevocation,
      imageAccepted: lateImage.ok, cachedResult, newWireForCache, acceptedAttachment, events: f.events.length }));
    assert.equal(f.client.captureAuthority().owns(), false);
    assert.equal(settledAtRevocation, true, 'notification must settle image without waiting for ImageKit');
    assert.equal(scopeChanged, true); assert.equal(lateImage.ok, false); assert.equal(releasedAtRevocation, 1);
    assert.equal(cachedResult.ok, false, 'revoked account cannot serve a committed cache hit');
    assert.equal(newWireForCache, 0); assert.equal(acceptedAttachment, false);
    assert.equal(f.events.length, 0, 'neither cancellation nor late completion can publish an old attachment result');
    assert.equal(f.web.length, 0); assert.equal(f.handles.size, 0); assert.equal(f.released.length, 1);
  });
}

test('NMW-02 captured old revocation delivery cannot clear replacement work after ABA rebinding', async t => {
  const f = mediaFixture(t, { bound: false }), replacement = f.makeClient(), oldAttachment = deferred();
  t.after(() => oldAttachment.resolve(reply(bytes(99))));
  const attachmentUrl = forumFile.replace('movie', 'attachment');
  let freshFile, replacementScope, replacementAccepted, duplicateAccepted;
  // NativeRcpClient snapshots subscribers before invoking them. This earlier
  // subscriber rebinds while the old Bridge callback is already in that snapshot.
  const unsubscribe = f.client.captureAuthority().subscribeRevoked(() => {
    f.bridge.setNativeAccountReads(replacement);
    replacementScope = f.bridge.mediaScope();
    f.control.reply = () => reply(bytes(8));
    freshFile = f.bridge.downloadMedia(forumFile).then(path => ({ ok: true, path }), () => ({ ok: false }));
    replacementAccepted = f.bridge.startDownload(attachmentUrl);
    duplicateAccepted = f.bridge.startDownload(attachmentUrl);
  });
  t.after(unsubscribe);
  f.bridge.setNativeAccountReads(f.client);
  f.bridge.setNativeAccountReads(replacement);
  f.bridge.setNativeAccountReads(f.client); // same object, different grant (ABA)
  const oldPath = await f.bridge.downloadMedia(forumFile);
  f.control.reply = request => request.url === attachmentUrl ? oldAttachment.promise :
    reply(bytes(5), 'video/mp4', 200, { 'discourse-logged-out': '1' });
  assert.equal(f.bridge.startDownload(attachmentUrl), true); await tick();
  await assert.rejects(f.bridge.downloadMedia(forumFile + '?revoke'));
  const fresh = await freshFile; await tick();
  oldAttachment.resolve(reply(bytes(99))); await tick();
  assert.equal(fresh.ok, true); assert.notEqual(fresh.path, oldPath);
  assert.equal(f.bridge.mediaScope(), replacementScope, 'already-captured obsolete listener cannot revoke the new grant');
  assert.equal(replacementAccepted, true); assert.equal(duplicateAccepted, false);
  assert.equal(f.events.length, 1); assert.equal(f.events[0].success, true);
  assert.deepEqual([...readFileSync(fresh.path)], [8]); assert.deepEqual([...readFileSync(f.events[0].filePath)], [8]);
  const wire = f.wire.length;
  assert.equal(await f.bridge.downloadMedia(forumFile), fresh.path); assert.equal(f.wire.length, wire);
  assert.equal(f.web.length, 0); assert.equal(f.handles.size, 0);
});

test('NMW-02 unbound old account notification leaves replacement cache and attachment intent intact', async t => {
  const f = mediaFixture(t), replacement = f.makeClient(), held = deferred();
  t.after(() => held.resolve(reply(bytes(9))));
  f.bridge.setNativeAccountReads(replacement);
  const cached = await f.bridge.downloadMedia(forumFile), scope = f.bridge.mediaScope();
  const attachmentUrl = forumFile.replace('movie', 'attachment');
  f.control.reply = request => request.url === attachmentUrl ? held.promise :
    reply(bytes(123, 125), 'application/json', 200, { 'discourse-logged-out': '1' });
  assert.equal(f.bridge.startDownload(attachmentUrl), true); await tick();
  const terminal = await f.client.getJson('/session/current.json');
  assert.equal(terminal.success, false); assert.equal(f.client.captureAuthority().owns(), false);
  assert.equal(f.bridge.mediaScope(), scope); assert.equal(f.bridge.startDownload(attachmentUrl), false);
  const wire = f.wire.length;
  assert.equal(await f.bridge.downloadMedia(forumFile), cached); assert.equal(f.wire.length, wire);
  held.resolve(reply(bytes(9))); await tick();
  assert.equal(f.events.length, 1); assert.equal(f.events[0].success, true); assert.equal(f.web.length, 0);
});

test('NMW-02 binding a terminal client synchronously revokes the grant and cannot revive it through ABA', async t => {
  const f = mediaFixture(t), replacement = f.makeClient();
  f.client.dispose();
  const scope = f.bridge.mediaScope();
  f.bridge.setNativeAccountReads(f.client);
  const revokedScope = f.bridge.mediaScope();
  assert.notEqual(revokedScope, scope);
  assert.equal(f.bridge.startDownload(forumFile), false);
  assert.equal((await f.bridge.getImageBase64(forumImage)).ok, false);
  await assert.rejects(f.bridge.downloadMedia(forumFile)); assert.equal(f.wire.length, 0);
  f.bridge.setNativeAccountReads(replacement);
  const path = await f.bridge.downloadMedia(forumFile);
  f.bridge.setNativeAccountReads(f.client);
  assert.equal(f.bridge.startDownload(forumFile), false);
  await assert.rejects(f.bridge.downloadMedia(forumFile));
  f.bridge.setNativeAccountReads(replacement);
  const fresh = await f.bridge.downloadMedia(forumFile);
  assert.notEqual(fresh, path); assert.equal(f.wire.length, 2); assert.equal(f.web.length, 0);
});

test('NMW-02 valid same-account cookie rotation preserves cache, metadata result and grant', async t => {
  const f = mediaFixture(t), metadata = deferred();
  t.after(() => metadata.resolve({ size: { width: 40, height: 30 } }));
  const cached = await f.bridge.downloadMedia(forumFile), scope = f.bridge.mediaScope();
  f.control.info = () => metadata.promise;
  const image = f.bridge.getImageBase64(forumImage);
  await tick(); assert.equal(f.decoded.length, 1);
  f.control.reply = () => reply(bytes(7), 'video/mp4', 200, { 'set-cookie':
    ['_t=account-rotated; Path=/; Secure; HttpOnly', '_forum_session=session-rotated; Path=/; Secure; HttpOnly'] });
  await f.bridge.downloadMedia(forumFile + '?rotate');
  assert.equal(f.client.captureAuthority().owns(), true); assert.equal(f.bridge.mediaScope(), scope);
  const wire = f.wire.length;
  assert.equal(await f.bridge.downloadMedia(forumFile), cached); assert.equal(f.wire.length, wire);
  metadata.resolve({ size: { width: 40, height: 30 } }); assert.equal((await image).ok, true);
  f.control.reply = () => reply(bytes(8));
  await f.bridge.downloadMedia(forumFile + '?after-rotation');
  assert.equal(f.wire.at(-1).headers.Cookie, '_t=account-rotated; _forum_session=session-rotated');
  assert.equal(f.events.length, 0); assert.equal(f.web.length, 0); assert.equal(f.released.length, 1);
});

// The two caches have independent decode queues, but the same three network slots.
function imageQueues(t) {
  const h = mediaFixture(t);
  h.f.load('services/network/BridgeImageLoader');
  const make = limit => {
    const cache = h.f.run(`new BridgeImageLoader('test', ${limit}, 100, 256, 16000000)`);
    cache.attachBridge(h.bridge); return cache;
  };
  const avatars = make(5), pictures = make(3);
  const blocked = deferred();
  h.control.reply = async () => { await blocked.promise; return reply(png(), 'image/png'); };
  return { h, avatars, pictures, blocked };
}

test('one screen of avatars, article photos and a share cannot overrun the shared native media client', async t => {
  const { h, avatars, pictures, blocked } = imageQueues(t);
  const tasks = Array.from({length: 18}, (_, i) => (i % 3 ? avatars : pictures).load(forumImage.replace('picture', `photo${i}`)));
  const share = pictures.fetchBase64(forumImage);
  await tick(); assert.equal(h.wire.length, 3); blocked.resolve();
  const pixels = await Promise.all(tasks);
  assert.equal(pixels.filter(Boolean).length, 18);
  assert.equal(await share, Buffer.from(png()).toString('base64'));
  assert.equal(h.wire.length, 19); assert.equal(new Set(h.wire.map(r => r.url)).size, 19);
  assert.equal(h.web.length, 0);
});

test('identity change during cross-cache contention discards unsent reads and frees the new screen', async t => {
  const { h, avatars, pictures, blocked } = imageQueues(t);
  const tasks = Array.from({length: 9}, (_, i) => (i < 5 ? avatars : pictures).load(forumImage.replace('picture', `old${i}`)));
  const share = pictures.fetchBase64(forumImage.replace('picture', 'oldShare'));
  await tick(); assert.equal(h.wire.length, 3);
  h.bridge.setNativeAccountReads(h.makeClient());
  h.control.reply = () => reply(png(), 'image/png');
  const fresh = pictures.load(forumImage); await tick();
  assert.ok(await fresh); assert.ok((await Promise.all(tasks)).every(x => !x));
  assert.equal(await share, ''); blocked.resolve(); await tick();
  assert.equal(h.wire.length, 4); assert.equal(h.wire.at(-1).url, forumImage);
});

test('the forum emoji directory is image-only and never sends account headers to static CDN', async t => {
  const h = mediaFixture(t);
  const url = 'https://cdn.ldstatic.com/images/emoji/twemoji/smile.png?v=15';
  h.control.reply = () => reply(png(), 'image/png');
  for (const bad of [url.replace('cdn.', 'unknown.'), url.replace('emoji', 'private'),
    url.replace('smile','..%2fprivate'), url.replace('.png', '.svg'),url.replace('v=15','handle=other')]) {
    assert.equal((await h.bridge.getImageBase64(bad)).ok,false);
  }
  await assert.rejects(h.bridge.downloadMedia(url));assert.equal(h.wire.length,0);
  assert.equal((await h.bridge.getImageBase64(url)).ok,true);
  assert.equal(h.wire.length,1); assert.equal(h.wire[0].headers.Cookie,undefined);
  assert.equal(h.wire[0].headers['User-Api-Key'],undefined);
});
