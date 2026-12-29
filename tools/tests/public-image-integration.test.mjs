import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const viewerSource = readFileSync(new URL('../../entry/src/main/ets/views/components/ImageViewer.ets', import.meta.url), 'utf8');
const shareSource = readFileSync(new URL('../../entry/src/main/ets/services/content/ImageShareService.ets', import.meta.url), 'utf8');
const original = 'https://linux.do/uploads/default/original/2X/s/sample.png';
const preview = 'https://cdn.ldstatic.com/uploads/default/optimized/2X/s/sample.png';
const flush = () => new Promise(resolve => setImmediate(resolve));

function method(source, name) {
  const expression = new RegExp(`^  (?:private )?(?:static )?(?:async )?${name}\\(`, 'm');
  const start = source.search(expression);
  assert.ok(start >= 0, name);
  const next = source.indexOf('\n  }', start);
  assert.ok(next > start, name);
  return source.slice(start, next + 4);
}

function viewer({ blocked = false, cached, ready = true, load = async () => undefined } = {}) {
  const requests = [], cleared = [];
  const cache = { getCached: () => cached, isReady: () => ready, publicImages: () => undefined,
    load: async url => { requests.push(url); return load(url); } };
  const context = vm.createContext({
    ContentImageCache: { getInstance: () => cache },
    BlockedImageHosts: { isBlocked: () => blocked && cleared.length === 0, clearBlocked: url => cleared.push(url) }
  });
  const methods = ['sourceFor', 'requestBridgeImage', 'resolveUrl', 'placeholderUrl', 'isLoaded', 'markLoaded',
    'markFailed', 'applyBridgeImage', 'onBridgeImageFailed', 'canRetryImage', 'retryImage']
    .map(name => method(viewerSource, name)).join('\n');
  const Component = vm.runInContext(stripTypeScriptTypes(`class Viewer { ${methods} }; Viewer`, { mode: 'transform' }), context);
  const component = Object.assign(new Component(), {
    images: [{ url: original, fallbackUrl: preview }, { url: preview, fallbackUrl: '' }],
    bridgeImages: new Map(), bridgeRequested: new Set(), failedIndexes: [], loadedIndexes: [], unavailableUrls: [], closing: false
  });
  return { component, requests, cleared, cache };
}

test('Linux.DO preview prefers original, keeps fallback separate and avoids duplicate completion', () => {
  const { component, requests } = viewer();
  assert.equal(component.placeholderUrl(0), preview);
  assert.equal(component.sourceFor(component.resolveUrl(0)), original);
  component.markLoaded(0); component.markLoaded(0);
  assert.equal(component.isLoaded(0), true);
  assert.equal(component.loadedIndexes.length, 1);
  assert.deepEqual(requests, []);
});

test('original image failure switches only its own page to the optimized URL', () => {
  const { component } = viewer();
  component.markFailed(0); component.markFailed(0); component.markFailed(1);
  assert.equal(component.resolveUrl(0), preview);
  assert.equal(component.resolveUrl(1), preview);
  assert.deepEqual(component.failedIndexes, [0]);
});

test('a blocked CDN preview reuses the decoded inline image without making requests', () => {
  const cached = {};
  const { component, requests } = viewer({ blocked: true, cached });
  assert.equal(component.sourceFor(preview), cached);
  assert.deepEqual(requests, []);
});

test('blocked image retries are deduplicated and a successful bridge decode replaces the URL', async () => {
  const pixelMap = {};
  const { component, requests } = viewer({ blocked: true, load: async () => pixelMap });
  assert.equal(component.sourceFor(preview), '');
  component.requestBridgeImage(preview); await flush();
  assert.equal(component.sourceFor(preview), pixelMap);
  assert.deepEqual(requests, [preview]);
});

test('bridge not ready does not consume the image retry', async () => {
  const { component, requests, cache } = viewer({ ready: false });
  component.requestBridgeImage(original);
  assert.deepEqual(requests, []);
  cache.isReady = () => true;
  component.requestBridgeImage(original); await flush();
  assert.deepEqual(requests, [original]);
});

test('a failed bridge fallback restores native image loading without a retry loop', async () => {
  const { component, requests, cleared } = viewer({ blocked: true, load: async () => { throw new Error('offline'); } });
  component.sourceFor(preview); await flush();
  assert.deepEqual(cleared, [preview]);
  assert.equal(component.sourceFor(preview), preview);
  component.requestBridgeImage(preview); await flush();
  assert.deepEqual(requests, [preview]);
});

test('guest preview failure only selects its vetted optimized picture, never retries via ArkUI URL loading', async () => {
  const { component, requests, cleared, cache } = viewer();
  cache.publicImages = () => ({});
  assert.equal(component.sourceFor(original), ''); await flush();
  assert.equal(component.resolveUrl(0), preview); assert.equal(component.sourceFor(preview), ''); await flush();
  assert.equal(component.sourceFor(preview), ''); assert.deepEqual(cleared, []);
  assert.deepEqual(requests, [original, preview]);
});

test('guest gallery retries both failed layers once regardless of response order, never marks failure as loaded', async () => {
  for (const order of [[preview, original], [original, preview]]) {
    const pending = new Map(), pixel = {};
    const { component, requests, cache } = viewer({load: url => new Promise(resolve => pending.set(url, resolve))});
    const loader = {}; cache.publicImages = () => loader;
    component.sourceFor(preview); component.sourceFor(original);
    pending.get(order[0])(); await flush();
    assert.equal(component.canRetryImage(0), false);
    pending.get(order[1])(); await flush();
    assert.equal(component.canRetryImage(0), true); assert.equal(component.isLoaded(0), false);
    component.retryImage(0); component.retryImage(0);
    assert.equal(component.canRetryImage(0), false); assert.equal(component.resolveUrl(0), original);
    assert.deepEqual(requests.sort(), [preview, original, preview, original].sort());
    pending.get(preview)(); pending.get(original)(pixel); await flush();
    assert.equal(component.sourceFor(component.resolveUrl(0)), pixel);
    assert.equal(component.canRetryImage(0), false); assert.equal(component.canRetryImage(1), true);
  }
});

test('a failed single source has a manual retry on its own page with no automatic loop', async () => {
  const pixel = {}; let ok = false;
  const { component, requests, cache } = viewer({load: async () => ok ? pixel : undefined});
  const loader = {}; cache.publicImages = () => loader;
  component.sourceFor(preview); await flush(); component.sourceFor(preview);
  assert.equal(component.canRetryImage(1), true); assert.equal(component.canRetryImage(0), false);
  ok = true; component.retryImage(1); component.retryImage(1); await flush();
  assert.equal(component.sourceFor(preview), pixel); assert.equal(component.canRetryImage(1), false);
  assert.deepEqual(requests, [preview, preview]);
});

test('sharing uses standard HTTP and bridge routing without a special provider', async () => {
  const calls = [];
  const context = vm.createContext({ BlockedImageHosts: { isBlocked: url => url === preview },
    ContentImageCache: { getInstance: () => ({ publicImages: () => undefined }) } });
  const source = `class ImageShareService { ${method(shareSource, 'download')} }; ImageShareService`;
  const Service = vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  Service.downloadViaHttp = async (_context, url) => { calls.push(['http', url]); return url === original ? '/cache/normal.png' : undefined; };
  Service.downloadViaBridge = async (_context, url) => { calls.push(['bridge', url]); return '/cache/bridge.png'; };
  const external = 'https://example.org/other.png';
  assert.equal(await Service.download({}, original), '/cache/normal.png');
  assert.equal(await Service.download({}, preview), '/cache/bridge.png');
  assert.equal(await Service.download({}, external), '/cache/bridge.png');
  assert.deepEqual(calls, [['http', original], ['bridge', preview], ['http', external], ['bridge', external]]);
  context.ContentImageCache = {getInstance: () => ({publicImages: () => ({shareBytes: async () => undefined})})};
  assert.equal(await Service.download({}, original), undefined); assert.equal(calls.length, 4);
});
