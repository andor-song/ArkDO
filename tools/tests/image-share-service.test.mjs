import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { forumImage, mediaFixture, reply, bytes } from './helpers/native-media-network.mjs';
import { closeSync, fsyncSync, statSync, utimesSync, existsSync, mkdtempSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';

const serviceRoot = new URL('../../entry/src/main/ets/services/', import.meta.url);
const publicUrl = 'https://linux.do/uploads/default/original/2X/s/sample.png';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const flush = () => new Promise(resolve => setImmediate(resolve));

function loadProduction(context, name, path) {
  const source = readFileSync(new URL(path, serviceRoot), 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  context[name] = vm.runInContext(stripTypeScriptTypes(`(() => { ${source}\nreturn ${name}; })()`,
    { mode: 'transform', sourceUrl: path }), context);
  return context[name];
}

// SDK-only shims: real services perform routing, validation, caching and disk writes.
// No network request leaves this process and no real share recipient is available.
function harness(t, { bind = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'arkdo-image-share-'));
  const state = { direct: 0, closes: 0, scope: 1, requests: [], panels: [], handles: new Set(), toasts: [], showError: undefined,
    downloadError: undefined, writeError: undefined, show: async () => {} };
  const openFile = path => {
    const file = { fd: openSync(path, 'w') };
    state.handles.add(file.fd);
    return file;
  };
  const writeFile = (fd, body) => {
    if (state.writeError) throw state.writeError;
    if (state.fakeWrite !== undefined) return state.fakeWrite;
    return writeSync(fd, Buffer.from(body).subarray(0, state.writeLimit ?? body.byteLength));
  };
  const closeFile = file => {
    state.closes++; closeSync(file.fd); state.handles.delete(file.fd);
    state.afterClose?.();
    if (state.closeError) throw state.closeError;
  };
  const context = vm.createContext({ ArrayBuffer, Uint8Array,
    console: { info() {}, warn() {}, error() {} },
    fs: { OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4 },
      accessSync: existsSync, mkdirSync, listFileSync: readdirSync, unlinkSync,
      statSync: path => ({ mtime: statSync(path).mtimeMs / 1000, size: statSync(path).size }),
      fsyncSync: fd => { if (state.syncError) throw state.syncError; fsyncSync(fd); },
      openSync: openFile, writeSync: writeFile, closeSync: closeFile,
      open: async path => openFile(path), write: async (fd, body) => writeFile(fd, body),
      close: async file => closeFile(file), rename: async (from, to) => renameSync(from, to)
    },
    fileUri: { getUriFromPath: path => pathToFileURL(path).href },
    BlockedImageHosts: { isBlocked: () => false },
    http: { RequestMethod: {GET: 'GET'}, HttpDataType: {ARRAY_BUFFER: 1}, ResponseCode: {OK: 200},
      createHttp() { state.direct++; return { enableAutoCookie() {}, destroy() {},
        async request() { return {responseCode: 200, result: Uint8Array.from(png).buffer}; } }; } },
    util: { generateRandomUUID: randomUUID, Type: { BASIC: 0 }, Base64Helper: class {
      decodeSync(value) { return Buffer.from(value, 'base64'); }
    } },
    utd: { UniformDataType: { PNG: 'general.png', JPEG: 'general.jpeg', GIF: 'general.gif',
      IMAGE: 'general.image', BMP: 'com.microsoft.bmp', PLAIN_TEXT: 'general.plain-text' } },
    systemShare: {
      SelectionMode: { SINGLE: 0 }, SharePreviewMode: { DETAIL: 1 },
      SharedData: class {
        constructor(record) { this.records = [record]; }
        getRecords() { return this.records; }
        addRecord(record) { this.records.push(record); }
      },
      ShareController: class {
        constructor(data) { this.data = data; this.listeners = new Map(); }
        async show(ability, options) {
          this.ability = ability; this.options = options; state.panels.push(this);
          if (state.showError) throw state.showError;
          return state.show();
        }
        on(event, callback) { this.listeners.set(event, callback); }
        off(event, callback) { if (this.listeners.get(event) === callback) this.listeners.delete(event); }
        dismiss() { this.listeners.get('dismiss')?.(); }
      }
    },
    showToast: (_context, message) => state.toasts.push(message), SHARE_TITLE: '分享图片'
  });
  for (const [name, path] of [
    ['FileLogger', 'logging/FileLogger.ets'], ['Log', 'logging/Log.ets'],
    ['DownloadService', 'content/DownloadService.ets'],
    ['BridgeImageLoader', 'network/BridgeImageLoader.ets'], ['ContentImageCache', 'network/ContentImageCache.ets'],
    ['ImageShareService', 'content/ImageShareService.ets']
  ]) loadProduction(context, name, path);
  const device = { cacheDir: directory };
  const cache = context.ContentImageCache.getInstance();
  const client = {
    mediaScope: () => String(state.scope), publicImages: () => state.guest,
    async getImageBase64(url) {
      state.requests.push(url);
      if (state.downloadError) throw state.downloadError;
      return { ok: true, contentType: 'image/png', base64: png.toString('base64') };
    }
  };
  if (bind) cache.attachBridge(client);
  t.after(() => {
    for (const fd of state.handles) closeSync(fd);
    rmSync(directory, { recursive: true, force: true });
  });
  return { state, context, client, cache, device, Service: context.ImageShareService, directory };
}

function viewer(h) {
  const source = readFileSync(new URL('../../entry/src/main/ets/views/components/ImageViewer.ets', import.meta.url), 'utf8');
  const methods = ['shareCurrent', 'resolveUrl'].map(name => {
    const start = source.search(new RegExp(`^  private ${name}\\(`, 'm'));
    assert.ok(start >= 0, `production viewer method ${name} exists`);
    return source.slice(start, source.indexOf('\n  }', start) + 4);
  }).join('\n');
  const Viewer = vm.runInContext(stripTypeScriptTypes(`class Viewer { ${methods} }; Viewer`, { mode: 'transform' }), h.context);
  return Object.assign(new Viewer(), { sharing: false, closing: false, currentIndex: 0,
    images: [{ url: publicUrl, fallbackUrl: '' }], failedIndexes: [],
    getUIContext: () => ({ getHostContext: () => h.device }) });
}

// Break caught: returning before show settles, passing the remote URL as text,
// choosing the wrong MIME/UTD, or sharing bytes before the file is complete.
test('image sharing waits for the system panel and passes the completed local PNG', async t => {
  const h = harness(t);
  let showPanel;
  h.state.show = () => new Promise(resolve => { showPanel = resolve; });
  let settled = false;
  const sharing = h.Service.share(h.device, publicUrl, '原图').then(value => { settled = true; return value; });
  await flush();
  assert.equal(settled, false);
  assert.equal(h.state.panels.length, 1);
  const panel = h.state.panels[0];
  const [record] = panel.data.getRecords();
  assert.equal(record.utd, 'general.png');
  assert.equal(record.title, '原图');
  assert.equal(record.content, undefined);
  assert.deepEqual(readFileSync(fileURLToPath(record.uri)), png);
  assert.equal(panel.ability, h.device);
  assert.deepEqual(JSON.parse(JSON.stringify(panel.options)), { selectionMode: 0, previewMode: 1 });
  assert.equal(h.state.handles.size, 0);
  showPanel();
  assert.equal(await sharing, true);
});

// Break caught: treating rejected show() as success, throwing its error to callers,
// or making the image unavailable for a subsequent share attempt.
test('system panel launch failures return false and allow a new download and retry', async t => {
  const h = harness(t);
  for (const code of [401, 1003702001, 1003702002]) {
    h.state.showError = { code, message: 'controlled ShareKit failure' };
    assert.equal(await h.Service.share(h.device, publicUrl, '原图'), false);
  }
  h.state.showError = undefined;
  assert.equal(await h.Service.share(h.device, publicUrl, '重试'), true);
  assert.equal(h.state.requests.length, 4);
  assert.equal(h.state.panels.length, 4);
  assert.equal(h.state.panels.at(-1).data.getRecords()[0].title, '重试');
});

// SDK 26 show() opens the panel; cancellation is a separate dismiss event.
// Break caught: leaving the viewer busy, closing it, changing the selected image,
// or showing a failure toast when an opened panel is dismissed without a recipient.
test('canceling an opened image share panel preserves the preview and permits sharing again', async t => {
  const h = harness(t);
  const component = viewer(h);
  component.shareCurrent();
  await flush();
  assert.equal(component.sharing, false);
  assert.equal(h.state.panels.length, 1);
  h.state.panels[0].dismiss();
  await flush();
  assert.equal(component.sharing, false);
  assert.equal(component.closing, false);
  assert.equal(component.currentIndex, 0);
  assert.equal(component.resolveUrl(0), publicUrl);
  assert.deepEqual(h.state.toasts, []);
  component.shareCurrent();
  await flush();
  assert.equal(h.state.panels.length, 2);
  assert.equal(h.state.requests.length, 2);
  assert.equal(component.sharing, false);
});

// Break caught: keeping the viewer share action locked after an OS failure,
// or suppressing the user-visible failure that makes retry understandable.
test('a rejected system panel releases the viewer action and reports failure before retry', async t => {
  const h = harness(t);
  const component = viewer(h);
  h.state.showError = { code: 1003702001, message: 'controlled ShareKit failure' };
  component.shareCurrent();
  await flush();
  assert.equal(component.sharing, false);
  assert.equal(component.closing, false);
  assert.equal(h.state.toasts.length, 1);
  h.state.showError = undefined;
  component.shareCurrent();
  await flush();
  assert.equal(h.state.panels.length, 2);
  assert.equal(h.state.toasts.length, 1);
  assert.equal(component.sharing, false);
});

// Break caught: presenting a panel for a failed download, leaking the request,
// or keeping a rejected download in the cache so a user retry cannot recover.
test('image download failure does not open a panel and a subsequent attempt recovers', async t => {
  const h = harness(t);
  h.state.downloadError = { code: 2300006, message: 'controlled timeout' };
  assert.equal(await h.Service.share(h.device, publicUrl, '原图'), false);
  assert.equal(h.state.panels.length, 0);
  assert.deepEqual(h.state.requests, [publicUrl]); assert.equal(h.state.direct, 0);
  h.state.downloadError = undefined;
  assert.equal(await h.Service.share(h.device, publicUrl, '原图'), true);
  assert.equal(h.state.requests.length, 2);
  assert.equal(h.state.panels.length, 1);
});

// Break caught: presenting incomplete bytes, leaking a descriptor/partial file,
// or poisoning cache state when the OS reports a write failure.
test('image storage failure closes the file and prevents sharing partial bytes', async t => {
  const h = harness(t);
  h.state.writeError = { code: 13900020, message: 'controlled storage failure' };
  assert.equal(await h.Service.share(h.device, publicUrl, '原图'), false);
  assert.equal(h.state.panels.length, 0);
  assert.equal(h.state.handles.size, 0);
  assert.deepEqual(readdirSync(join(h.directory, 'share_images')), []);
  h.state.writeError = undefined;
  assert.equal(await h.Service.share(h.device, publicUrl, '原图'), true);
  assert.deepEqual(readFileSync(fileURLToPath(h.state.panels[0].data.getRecords()[0].uri)), png);
});

// Break caught: launching a blank share, losing the actual text payload,
// swallowing a panel failure as success, or requiring a file for text sharing.
test('text sharing rejects blank payloads and recovers from a system panel failure', async t => {
  const h = harness(t);
  assert.equal(await h.Service.shareText(h.device, ' \n\t', '标题'), false);
  assert.equal(await h.Service.share(h.device, '', '标题'), false);
  assert.equal(h.state.panels.length, 0);
  h.state.showError = { code: 1003702002, message: 'controlled ShareKit failure' };
  assert.equal(await h.Service.shareText(h.device, '楼层正文 https://example.org/topic/42', '标题'), false);
  h.state.showError = undefined;
  assert.equal(await h.Service.shareText(h.device, '楼层正文 https://example.org/topic/42', ''), true);
  const record = h.state.panels.at(-1).data.getRecords()[0];
  assert.equal(record.utd, 'general.plain-text');
  assert.equal(record.content, '楼层正文 https://example.org/topic/42');
  assert.equal(record.uri, undefined);
  assert.equal(record.title, undefined);
  assert.equal(h.state.requests.length, 0);
});

for (const limit of [0, 7]) {
  test(`share handles ${limit}-byte filesystem writes without exposing a truncated image`, async t => {
    const h = harness(t); h.state.writeLimit = limit;
    assert.equal(await h.Service.share(h.device, publicUrl, '原图'), limit > 0);
    assert.deepEqual(h.state.requests, [publicUrl]); assert.equal(h.state.direct, 0);
    assert.equal(h.state.handles.size, 0);
    if (limit === 0) {
      assert.equal(h.state.panels.length, 0);
      assert.deepEqual(readdirSync(join(h.directory, 'share_images')), []);
    } else {
      assert.deepEqual(readFileSync(fileURLToPath(h.state.panels[0].data.getRecords()[0].uri)), png);
    }
  });
}

for (const fault of ['syncError', 'closeError', 1.25, -2, Infinity, NaN, png.length + 1]) {
  test(`share discards unconfirmed disk output: ${fault}`, async t => {
    const h = harness(t);
    if (typeof fault === 'string') h.state[fault] = new Error('private location');
    else h.state.fakeWrite = fault;
    assert.equal(await h.Service.share(h.device, publicUrl, '原图'), false);
    assert.equal(h.state.panels.length, 0); assert.equal(h.state.closes, 1);
    assert.equal(h.state.handles.size, 0); assert.deepEqual(readdirSync(join(h.directory, 'share_images')), []);
  });
}

for (const change of ['scope', 'viewer', 'page', 'rebind', 'guest', 'after-close']) {
  test(`picture share cannot outlive its origin: ${change}`, async t => {
    const h = harness(t);
    if (change === 'guest') h.state.guest = { shareBytes: async () => Uint8Array.from(png).buffer };
    if (change === 'after-close') h.state.afterClose = () => h.state.scope++;
    const view = viewer(h); view.shareCurrent();
    if (change === 'scope') h.state.scope++;
    if (change === 'viewer') view.closing = true;
    if (change === 'page') view.currentIndex = 1;
    if (change === 'rebind') { h.cache.attachBridge({ ...h.client }); h.cache.attachBridge(h.client); }
    if (change === 'guest') h.state.guest = undefined;
    await flush();
    assert.equal(h.state.direct, 0); assert.equal(h.state.panels.length, 0);
    if (change === 'viewer' || change === 'page') assert.deepEqual(h.state.toasts, []);
    const dir = join(h.directory, 'share_images');
    if (existsSync(dir)) assert.deepEqual(readdirSync(dir), []);
  });
}

test('guest share uses only the active public loader, and an unbound origin never downloads', async t => {
  const h = harness(t, { bind: false });
  assert.equal(await h.Service.share(h.device, publicUrl, ''), false);
  h.cache.attachBridge(h.client);
  const guestUrls = [];
  h.state.guest = { async shareBytes(url) { guestUrls.push(url); return guestUrls.length === 1 ? undefined : Uint8Array.from(png).buffer; } };
  assert.equal(await h.Service.share(h.device, publicUrl, ''), false);
  assert.equal(await h.Service.share(h.device, publicUrl, ''), true);
  assert.deepEqual(guestUrls, [publicUrl, publicUrl]); assert.deepEqual(h.state.requests, []);
  assert.equal(h.state.direct, 0); assert.equal(h.state.panels.length, 1);
});

test('account shares pass the real media policy, strict DNS, raster and dimension gates without a secondary HTTP client', async t => {
  const h = harness(t), f = mediaFixture(t);
  h.cache.attachBridge(f.bridge);
  const share = url => h.Service.share(h.device, url, '原图');
  assert.equal(await share('https://example.org/sample.png'), false);
  assert.equal(f.lookups.length, 0);
  f.state.addresses = [];
  assert.equal(await share(forumImage), false);
  assert.equal(f.lookups.length, 1); assert.equal(f.wire.length, 0);
  f.state.addresses = ['192.0.2.42'];
  f.control.reply = () => reply(bytes(1,2,3), 'image/png');
  assert.equal(await share(forumImage), false);
  f.control.reply = () => reply(Uint8Array.from(png).buffer, 'image/png');
  f.control.info = () => ({size: {width: 8193, height: 1}});
  assert.equal(await share(forumImage), false); assert.equal(h.state.panels.length, 0);
  f.control.info = undefined;
  assert.equal(await share(forumImage), true);
  assert.equal(f.wire.length, 3); assert.equal(f.web.length, 0); assert.equal(h.state.direct, 0);
  assert.deepEqual(readFileSync(fileURLToPath(h.state.panels[0].data.getRecords()[0].uri)), png);
});

test('each panel retains a distinct short URI based on the image bytes, not a URL filename; stale files expire', async t => {
  const h = harness(t);
  const url = `https://linux.do/uploads/default/original/1X/${'private'.repeat(50)}.jpg?secret=1`;
  assert.deepEqual(await Promise.all([1,2].map(() => h.Service.share(h.device, url, '原图'))), [true,true]);
  const [a,b] = h.state.panels.map(panel => panel.data.getRecords()[0]);
  assert.notEqual(a.uri, b.uri); assert.doesNotMatch(a.uri, /private|secret/); assert.equal(a.utd, 'general.png');
  for (const record of [a,b]) assert.deepEqual(readFileSync(fileURLToPath(record.uri)), png);
  utimesSync(fileURLToPath(a.uri), 100, 100);
  assert.equal(await h.Service.share(h.device, url, '原图'), true);
  assert.equal(existsSync(fileURLToPath(a.uri)), false); assert.equal(existsSync(fileURLToPath(b.uri)), true);
});

test('a filename collision cannot truncate or delete the image handed to another panel', async t => {
  const h = harness(t);
  const id = randomUUID(); h.context.util.generateRandomUUID = () => id;
  assert.equal(await h.Service.share(h.device, publicUrl, ''), true);
  h.state.writeLimit = 0;
  assert.equal(await h.Service.share(h.device, publicUrl, ''), false);
  assert.deepEqual(readFileSync(fileURLToPath(h.state.panels[0].data.getRecords()[0].uri)), png);
  assert.equal(h.state.closes, 1);
});
