import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/views/components/NexusImage.ets', import.meta.url), 'utf8');
const methods = source.slice(source.indexOf('  aboutToAppear()'), source.indexOf('  build()'));
const imageStart = source.indexOf('ForEach([this.attempt]');
const imageEnd = source.indexOf('attempt.toString())', imageStart) + 'attempt.toString())'.length;
assert.ok(imageStart > 0 && imageEnd > imageStart);
const imageBuilder = source.slice(imageStart, imageEnd);
const publicUrl = 'https://attach.52pojie.cn/forum/202611/21/image.png';
const flush = () => new Promise(resolve => setImmediate(resolve));

function view(options = {}, initiallyVisible = true, publicCache = {}) {
  const timers = new Map();
  const rendered = [];
  const logs = [];
  let timerSerial = 0;
  const context = vm.createContext({
    setTimeout: (callback, delay) => { timers.set(++timerSerial, { callback, delay }); return timerSerial; },
    clearTimeout: id => timers.delete(id),
    Log: { i: message => logs.push(message), w: message => logs.push(message) },
    PublicSiteImageCache: { supports: () => false, getCached: () => '', ...publicCache },
    $r: resource => resource,
    ImageFit: { Cover: 'cover', Contain: 'contain' },
    ForEach: (attempts, create, keyFor) => {
      for (const attempt of attempts) { create(attempt); rendered.at(-1).key = keyFor(attempt); }
    },
    Image: url => {
      const image = { url };
      rendered.push(image);
      const chain = {};
      for (const name of ['width', 'aspectRatio', 'objectFit', 'draggable', 'accessibilityText', 'onComplete', 'onError', 'onClick']) {
        chain[name] = value => { image[name] = value; return chain; };
      }
      return chain;
    }
  });
  const Component = vm.runInContext(stripTypeScriptTypes(`class ImageComponent { ${methods} }; ImageComponent`, { mode: 'transform' }), context);
  const component = Object.assign(new Component(), { url: 'https://img.example.org/cover.jpg', label: '',
    imageWidth: 600, imageHeight: 900, poster: false, ratio: 1.5, failed: false, loaded: false,
    attempt: 0, active: false, visible: false, timerSerial: 0, loadTimer: -1, publicFile: '', publicLoading: false,
    getUIContext: () => ({ getHostContext: () => ({ cacheDir: '/cache' }) }), onOpen() {}, ...options });
  const builder = vm.runInContext(stripTypeScriptTypes(`(function() { ${imageBuilder} })`, { mode: 'transform' }), context);
  function render() { builder.call(component); return rendered.at(-1); }
  function fire(id) {
    const timer = timers.get(id); assert.ok(timer);
    timers.delete(id); timer.callback();
  }
  component.aboutToAppear();
  if (initiallyVisible) component.visibilityChanged(true);
  return { component, timers, render, fire, logs };
}

test('a hung image stops loading after the bounded timeout and ignores its eventual completion', () => {
  const { component, timers, render, fire } = view();
  const image = render();
  assert.equal(component.ratio, 600 / 900);
  assert.equal(timers.get(component.loadTimer).delay, 20000);
  fire(component.loadTimer);
  assert.equal(component.failed, true);
  assert.equal(component.loaded, false);
  assert.equal(timers.size, 0);
  image.onComplete({ width: 1920, height: 1080 });
  assert.equal(component.failed, true);
  assert.equal(component.ratio, 600 / 900);
});

test('retry creates a new keyed image with the same source and can complete normally', () => {
  const { component, timers, render } = view();
  const first = render(); first.onError();
  assert.equal(component.failed, true);
  assert.equal(timers.size, 0);
  component.resetImage();
  const second = render();
  assert.equal(second.url, first.url);
  assert.notEqual(second.key, first.key);
  assert.equal(component.failed, false);
  first.onComplete({ width: 1, height: 1 }); first.onError();
  assert.equal(component.loaded, false);
  assert.equal(component.failed, false);
  second.onComplete({ width: 1200, height: 800 });
  assert.equal(component.loaded, true);
  assert.equal(component.ratio, 1.5);
  assert.equal(timers.size, 0);
});

test('switching URLs rejects old completion, error and queued timeout callbacks', () => {
  const { component, timers, render } = view();
  const previous = render();
  const staleTimeout = timers.get(component.loadTimer).callback;
  component.url = 'https://img.example.org/next.jpg';
  component.imageWidth = 1600; component.imageHeight = 900;
  component.resetImage();
  const current = render(); const currentTimer = component.loadTimer;
  previous.onComplete({ width: 1, height: 1 }); previous.onError(); staleTimeout();
  assert.equal(component.failed, false);
  assert.equal(component.loaded, false);
  assert.equal(component.ratio, 1600 / 900);
  assert.equal(component.loadTimer, currentTimer);
  assert.equal(timers.size, 1);
  assert.notEqual(current.key, previous.key);
  assert.equal(current.url, component.url);
});

test('completed images cancel the timer and cannot be failed by a queued timeout or duplicate error', () => {
  const { component, timers, render } = view();
  const image = render(); const queued = timers.get(component.loadTimer).callback;
  image.onComplete({ width: 300, height: 500 });
  assert.equal(component.loaded, true);
  assert.equal(timers.size, 0);
  queued(); image.onError();
  assert.equal(component.failed, false);
  assert.equal(component.ratio, 0.6);
});

test('disposal clears timers and old callbacks stay inert after the component reappears', () => {
  const { component, timers, render } = view();
  const old = render(); const queued = timers.get(component.loadTimer).callback;
  component.aboutToDisappear();
  assert.equal(timers.size, 0);
  old.onComplete({ width: 1, height: 1 }); old.onError(); queued();
  assert.equal(component.loaded, false);
  assert.equal(component.failed, false);
  component.aboutToAppear(); component.visibilityChanged(true); const current = render();
  old.onComplete({ width: 1, height: 1 }); old.onError(); queued();
  assert.equal(component.loaded, false);
  assert.equal(timers.size, 1);
  assert.notEqual(current.key, old.key);
});

test('off-screen images have no timeout until visible and stale viewport timers cannot fail a later visit', () => {
  const { component, timers, render, fire, logs } = view({}, false);
  const image = render();
  assert.equal(timers.size, 0, 'mounted below-fold images must not expire while reading earlier content');
  assert.equal(component.failed, false);
  component.visibilityChanged(true);
  assert.equal(timers.size, 1);
  const queued = timers.get(component.loadTimer).callback;
  component.visibilityChanged(false);
  assert.equal(timers.size, 0);
  queued();
  assert.equal(component.failed, false);
  component.visibilityChanged(true);
  const currentTimer = component.loadTimer;
  queued();
  assert.equal(component.loadTimer, currentTimer);
  assert.equal(component.failed, false);
  assert.equal(timers.get(currentTimer).delay, 20000);
  component.visibilityChanged(true);
  assert.equal(component.loadTimer, currentTimer, 'repeated visibility reports cannot indefinitely postpone failure');
  fire(currentTimer);
  assert.equal(component.failed, true);
  assert.match(logs.at(-1), /reason=timeout.*visible=true/);
  image.onComplete({ width: 300, height: 200, loadingStatus: 1 });
  assert.equal(component.loaded, false);
});

test('data-ready is not decoded success and a later native decode error remains visible', () => {
  const { component, timers, render, logs } = view();
  const image = render();
  image.onComplete({ width: 900, height: 600, loadingStatus: 0 });
  assert.equal(component.ratio, 1.5);
  assert.equal(component.loaded, false);
  assert.equal(timers.size, 1);
  image.onError({ message: 'Failed to decode image', error: { code: 110001, message: 'decode failed' } });
  assert.equal(component.failed, true);
  assert.equal(timers.size, 0);
  assert.match(logs.at(-1), /reason=native code=110001 category=decode/);
  component.resetImage();
  const retry = render();
  retry.onComplete({ width: 900, height: 600, loadingStatus: 0 });
  retry.onComplete({ width: 900, height: 600, loadingStatus: 1 });
  assert.equal(component.loaded, true);
  assert.equal(component.failed, false);
  assert.equal(timers.size, 0);
  assert.match(logs.at(-1), /decoded/);
});

test('native diagnostics expose only numeric codes and fixed categories without URL, message or auth data', () => {
  for (const [message, category] of [
    ['Could not resolve hostname', 'dns'], ['TLS certificate verify failed', 'tls'],
    ['connection timed out', 'timeout'], ['HTTP status code 403', 'http'],
    ['network download failed', 'network'], ['insufficient memory', 'memory'], ['opaque failure', 'unknown']
  ]) {
    const { render, logs } = view({ url: 'https://user:secret@private.example/img.png?token=secret', label: 'secret title' });
    render().onError({ message: `${message} https://private.example/path?token=secret\nAuthorization: Bearer secret`,
      error: { code: 2300006, message: `${message} auth=secret` },
      downloadInfo: { url: 'https://private.example/private.png', headers: { Authorization: 'secret' } } });
    assert.match(logs.at(-1), new RegExp(`code=2300006 category=${category}`));
    assert.doesNotMatch(logs.join('\n'), /https|private|secret|Authorization|Bearer|auth=|title/);
  }
  const { render, logs } = view();
  render().onError({ error: { code: 'token=secret', message: '' } });
  assert.match(logs.at(-1), /code=-1 category=unknown/);
  assert.doesNotMatch(logs.at(-1), /secret/);
});

test('missing image dimensions keep a usable ratio and posters retain their fixed crop after loading', () => {
  const { component, render } = view({ imageWidth: 0, imageHeight: 0, poster: true });
  const image = render();
  image.onComplete({ width: 0, height: 0 });
  assert.equal(component.loaded, true);
  assert.equal(component.ratio, 1.5);
  assert.equal(render().aspectRatio, 2 / 3);
  assert.equal(render().objectFit, 'cover');
  component.resetImage(); render().onComplete({ width: 1920, height: 1080 });
  assert.equal(component.ratio, 1920 / 1080);
  assert.equal(render().aspectRatio, 2 / 3);
});

test('public attachments download only when visible and switch to a local image after download', async () => {
  let finish; const downloads = [];
  const { component, timers, render } = view({ url: publicUrl }, false, {
    supports: url => url === publicUrl,
    load: (context, url) => { downloads.push({ context, url }); return new Promise(resolve => { finish = resolve; }); }
  });
  assert.equal(downloads.length, 0);
  component.visibilityChanged(true);
  component.visibilityChanged(true);
  assert.equal(downloads.length, 1);
  assert.equal(component.publicFile, '');
  assert.equal(component.loaded, false);
  finish('/cache/public_site_images/public-1.png'); await flush();
  const local = render();
  assert.equal(local.url, 'file:///cache/public_site_images/public-1.png');
  assert.equal(component.loaded, false, 'download success still needs native decode completion');
  local.onComplete({ width: 1000, height: 500, loadingStatus: 0 });
  assert.equal(component.loaded, false);
  local.onComplete({ width: 1000, height: 500, loadingStatus: 1 });
  assert.equal(component.loaded, true);
  assert.equal(timers.size, 0);
});

test('public download results cannot replace a different image or mutate a disposed component', async () => {
  const finishes = [];
  const { component } = view({ url: publicUrl }, true, {
    supports: () => true,
    load: () => new Promise(resolve => finishes.push(resolve))
  });
  component.url = publicUrl.replace('image.png', 'next.png'); component.resetImage();
  assert.equal(finishes.length, 2);
  finishes[0]('/cache/stale.png'); await flush();
  assert.equal(component.publicFile, '');
  assert.equal(component.publicLoading, true);
  component.aboutToDisappear();
  finishes[1]('/cache/disposed.png'); await flush();
  assert.equal(component.publicFile, '');
});

test('public download failure is retryable and local decode failure discards the bad cache entry', async () => {
  let cached = ''; let downloadCount = 0; const discarded = [];
  const { component, render } = view({ url: publicUrl }, true, {
    supports: () => true,
    getCached: () => cached,
    load: async () => { downloadCount++; if (downloadCount === 1) return ''; cached = `/cache/public-${downloadCount}.png`; return cached; },
    discard: url => { discarded.push(url); cached = ''; }
  });
  await flush();
  assert.equal(component.failed, true);
  component.retryImage(); await flush();
  assert.equal(component.failed, false);
  const invalid = render(); invalid.onError({ message: 'decode failed' });
  assert.equal(component.failed, true);
  component.retryImage(); await flush();
  assert.deepEqual(discarded, [publicUrl]);
  assert.equal(downloadCount, 3);
  const valid = render();
  assert.notEqual(valid.url, invalid.url);
  assert.notEqual(valid.key, invalid.key);
  invalid.onComplete({ width: 1, height: 1, loadingStatus: 1 });
  assert.equal(component.loaded, false);
  valid.onComplete({ width: 600, height: 300, loadingStatus: 1 });
  assert.equal(component.loaded, true);
});
