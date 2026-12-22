import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const viewerSource = readFileSync(new URL('../../entry/src/main/ets/views/components/ImageViewer.ets', import.meta.url), 'utf8');
const shareSource = readFileSync(new URL('../../entry/src/main/ets/services/content/ImageShareService.ets', import.meta.url), 'utf8');
const publicUrl = index => `https://attach.52pojie.cn/forum/202611/21/image${index}.png`;
const supports = url => /^https:\/\/attach\.52pojie\.cn\/forum\//.test(url);
const flush = () => new Promise(resolve => setImmediate(resolve));

function method(source, name) {
  const expression = new RegExp(`^  (?:private )?(?:static )?(?:async )?${name}\\(`, 'm');
  const start = source.search(expression);
  assert.ok(start >= 0, name);
  const next = source.indexOf('\n  }', start);
  assert.ok(next > start, name);
  return source.slice(start, next + 4);
}

function viewer(cacheOverrides = {}, options = {}) {
  const files = new Map(); const requests = []; const discarded = []; const rendered = [];
  const publicCache = {
    supports,
    getCached: (_context, url) => files.get(url) || '',
    load: async (_context, url) => { requests.push(url); const path = `/cache/public-${requests.length}.png`; files.set(url, path); return path; },
    discard: url => { discarded.push(url); files.delete(url); },
    ...cacheOverrides
  };
  const contentCalls = [];
  const context = vm.createContext({
    PublicSiteImageCache: publicCache,
    ContentImageCache: { getInstance: () => { contentCalls.push('getInstance'); return { getCached: () => undefined, isReady: () => true, load: async () => undefined }; } },
    BlockedImageHosts: { isBlocked: () => false, clearBlocked() {} },
    ImageFit: { Contain: 'contain' },
    ForEach: (values, create, keyFor) => { for (const value of values) { const previous = rendered.length; create(value); if (rendered.length > previous) rendered.at(-1).key = keyFor(value); } },
    Image: source => {
      const element = { source }; rendered.push(element); const chain = {};
      for (const name of ['objectFit', 'width', 'height', 'draggable', 'onComplete', 'onError']) {
        chain[name] = value => { element[name] = value; return chain; };
      }
      return chain;
    }
  });
  const names = ['sourceFor', 'requestBridgeImage', 'requestPublicImage', 'publicSourceFor', 'publicImageLayer',
    'isCurrentPublicSource', 'markPublicFailure', 'retryPublicImage', 'resolveUrl', 'placeholderUrl', 'isLoaded', 'markLoaded',
    'applyBridgeImage', 'onBridgeImageFailed', 'aboutToDisappear'];
  const methods = names.map(name => method(viewerSource, name)).join('\n');
  const Component = vm.runInContext(stripTypeScriptTypes(`class Viewer { ${methods} }; Viewer`, { mode: 'transform' }), context);
  const component = Object.assign(new Component(), {
    images: Array.from({ length: 5 }, (_, index) => ({ url: publicUrl(index), fallbackUrl: '' })),
    currentIndex: 0, publicImages: new Map(), publicFailures: [], publicRequested: new Set(), publicSources: new Map(), publicDisposed: false,
    bridgeImages: new Map(), bridgeRequested: new Set(), failedIndexes: [], loadedIndexes: [], closing: false,
    getUIContext: () => ({ getHostContext: () => ({ cacheDir: '/cache' }) }), ...options
  });
  return { component, files, requests, discarded, rendered, contentCalls };
}

test('full-screen public images reuse the inline file, wait for decode and never invoke the L-site bridge', async () => {
  const { component, files, requests, rendered, contentCalls } = viewer();
  files.set(publicUrl(0), '/cache/inline.png');
  assert.equal(component.sourceFor(publicUrl(0)), 'file:///cache/inline.png');
  component.publicImageLayer(publicUrl(0), 0, false);
  assert.equal(rendered.at(-1).source, 'file:///cache/inline.png');
  rendered.at(-1).onComplete({ loadingStatus: 0 });
  assert.equal(component.isLoaded(0), false);
  rendered.at(-1).onComplete({ loadingStatus: 1 });
  assert.equal(component.isLoaded(0), true);
  assert.equal(requests.length, 0);
  component.requestBridgeImage(publicUrl(1)); await flush();
  assert.deepEqual(requests, [publicUrl(1)]);
  assert.deepEqual(contentCalls, []);
});

test('preview downloads only current and neighboring images and renders no empty native Image', async () => {
  const pending = new Map(); const calls = [];
  const { component, files, rendered, contentCalls } = viewer({
    load: (_context, url) => { calls.push(url); return new Promise(resolve => pending.set(url, resolve)); }
  });
  component.publicImageLayer(publicUrl(0), 0, false);
  component.publicImageLayer(publicUrl(0), 0, true);
  for (let index = 1; index < 5; index++) component.sourceFor(publicUrl(index));
  assert.deepEqual(calls, [publicUrl(0), publicUrl(1)]);
  assert.equal(rendered.length, 0);
  assert.deepEqual(contentCalls, []);
  files.set(publicUrl(0), '/cache/first.png'); pending.get(publicUrl(0))('/cache/first.png'); await flush();
  component.publicImageLayer(publicUrl(0), 0, false);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].source, 'file:///cache/first.png');
  component.currentIndex = 3;
  for (let index = 0; index < 5; index++) component.sourceFor(publicUrl(index));
  assert.deepEqual(calls, [publicUrl(0), publicUrl(1), publicUrl(2), publicUrl(3), publicUrl(4)]);
});

test('preview decode and download failures expose retry without loops or stale completion', async () => {
  const { component, files, requests, discarded, rendered, contentCalls } = viewer();
  files.set(publicUrl(0), '/cache/broken.png');
  component.publicImageLayer(publicUrl(0), 0, false);
  const broken = rendered.at(-1); broken.onError(); broken.onError();
  assert.deepEqual(Array.from(component.publicFailures), [publicUrl(0)]);
  assert.equal(component.sourceFor(publicUrl(0)), '');
  assert.equal(requests.length, 0);
  component.retryPublicImage(publicUrl(0));
  broken.onComplete({ loadingStatus: 1 }); broken.onError();
  assert.equal(component.isLoaded(0), false);
  await flush();
  assert.equal(component.publicFailures.length, 0);
  assert.deepEqual(discarded, [publicUrl(0)]);
  component.publicImageLayer(publicUrl(0), 0, false);
  const valid = rendered.at(-1);
  assert.notEqual(valid.key, broken.key);
  valid.onComplete({ loadingStatus: 1 });
  assert.equal(component.isLoaded(0), true);
  assert.deepEqual(contentCalls, []);

  let count = 0;
  const failed = viewer({ load: async () => { count++; return ''; } });
  failed.component.sourceFor(publicUrl(0)); await flush();
  assert.deepEqual(Array.from(failed.component.publicFailures), [publicUrl(0)]);
  failed.component.sourceFor(publicUrl(0)); await flush();
  assert.equal(count, 1);
  failed.component.retryPublicImage(publicUrl(0)); await flush();
  assert.equal(count, 2);
});

test('preview reloads evicted files and ignores downloads after closing or disposal', async () => {
  const { component, files, requests } = viewer();
  component.sourceFor(publicUrl(0)); await flush();
  assert.equal(component.sourceFor(publicUrl(0)), 'file:///cache/public-1.png');
  files.delete(publicUrl(0));
  assert.equal(component.sourceFor(publicUrl(0)), '');
  component.sourceFor(publicUrl(0));
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(component.sourceFor(publicUrl(0)), 'file:///cache/public-2.png');
  for (const state of ['closing', 'publicDisposed']) {
    let finish;
    const instance = viewer({ load: () => new Promise(resolve => { finish = resolve; }) });
    instance.component.sourceFor(publicUrl(0));
    if (state === 'publicDisposed') instance.component.aboutToDisappear(); else instance.component.closing = true;
    finish('/cache/late.png'); await flush();
    assert.equal(instance.component.publicImages.size, 0);
    assert.equal(instance.component.publicFailures.length, 0);
  }
});

test('eviction after binding an image exposes retry and ignores repeated or replaced-source callbacks', async () => {
  let finish; const downloads = [];
  const { component, files, rendered } = viewer({
    load: (_context, url) => { downloads.push(url); return new Promise(resolve => { finish = resolve; }); }
  });
  files.set(publicUrl(0), '/cache/evicted.png');
  component.publicImageLayer(publicUrl(0), 0, false);
  const evicted = rendered.at(-1);
  files.delete(publicUrl(0));
  evicted.onError(); evicted.onError(); evicted.onComplete({ loadingStatus: 1 });
  assert.deepEqual(Array.from(component.publicFailures), [publicUrl(0)]);
  assert.equal(component.isLoaded(0), false);
  assert.equal(component.sourceFor(publicUrl(0)), '');
  assert.equal(downloads.length, 0, 'a missing file must show retry rather than enter a download loop');

  component.retryPublicImage(publicUrl(0));
  evicted.onError(); evicted.onComplete({ loadingStatus: 1 });
  assert.equal(component.publicFailures.length, 0);
  assert.equal(component.isLoaded(0), false);
  assert.equal(downloads.length, 1);
  files.set(publicUrl(0), '/cache/reloaded.png'); finish('/cache/reloaded.png'); await flush();
  component.publicImageLayer(publicUrl(0), 0, false);
  const reloaded = rendered.at(-1);
  assert.notEqual(reloaded.source, evicted.source);
  evicted.onError(); evicted.onComplete({ loadingStatus: 1 });
  assert.equal(component.publicFailures.length, 0);
  assert.equal(component.isLoaded(0), false);
  reloaded.onComplete({ loadingStatus: 1 });
  assert.equal(component.isLoaded(0), true);
  assert.equal(downloads.length, 1);
});

test('rebinding an evicted image to a pending download invalidates callbacks from the removed node', async () => {
  let finish;
  const { component, files, rendered } = viewer({ load: () => new Promise(resolve => { finish = resolve; }) });
  files.set(publicUrl(0), '/cache/old.png');
  component.publicImageLayer(publicUrl(0), 0, false);
  const removed = rendered.at(-1);
  files.delete(publicUrl(0));
  assert.equal(component.sourceFor(publicUrl(0)), '');
  removed.onError(); removed.onComplete({ loadingStatus: 1 });
  assert.equal(component.publicFailures.length, 0);
  assert.equal(component.isLoaded(0), false);
  files.set(publicUrl(0), '/cache/new.png'); finish('/cache/new.png'); await flush();
  component.publicImageLayer(publicUrl(0), 0, false);
  rendered.at(-1).onComplete({ loadingStatus: 1 });
  assert.equal(component.isLoaded(0), true);
});

test('sharing reuses the public file and preserves existing HTTP and bridge routing for unrelated images', async () => {
  const calls = [];
  const context = vm.createContext({
    PublicSiteImageCache: { supports, load: async (_context, url) => { calls.push(['public', url]); return url === publicUrl(0) ? '/cache/public.png' : ''; } },
    BlockedImageHosts: { isBlocked: url => url.includes('blocked') }
  });
  const source = `class ImageShareService { ${method(shareSource, 'download')} }; ImageShareService`;
  const Service = vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  Service.downloadViaHttp = async (_context, url) => { calls.push(['http', url]); return '/cache/normal.png'; };
  Service.downloadViaBridge = async (_context, url) => { calls.push(['bridge', url]); return '/cache/bridge.png'; };
  assert.equal(await Service.download({}, publicUrl(0)), '/cache/public.png');
  assert.equal(await Service.download({}, publicUrl(1)), undefined);
  assert.deepEqual(calls, [['public', publicUrl(0)], ['public', publicUrl(1)]]);
  assert.equal(await Service.download({}, 'https://example.org/normal.png'), '/cache/normal.png');
  assert.equal(await Service.download({}, 'https://blocked.example.org/normal.png'), '/cache/bridge.png');
  assert.equal(calls[2][0], 'http');
  assert.equal(calls[3][0], 'bridge');
});
