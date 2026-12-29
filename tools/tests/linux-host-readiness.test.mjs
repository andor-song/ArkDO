// Exercise the real host callbacks, bridge queue and injected document probe.
// Only ArkUI/WebView, timers and cookie persistence are device boundary doubles.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const flush = () => new Promise(resolve => setImmediate(resolve));
const read = file => readFileSync(new URL(file, root), 'utf8');

function fixture() {
  const events = {}, timers = new Map(), loads = [], fetches = [], held = [], busStarts = [];
  let timerId = 0, ready = 0, failed = 0, holdProbe = false, proxy;
  let document = { documentURI: 'about:blank', readyState: 'complete' };
  const site = { get isLinuxDo() { return this.isConfigured && this.baseUrl === 'https://linux.do'; }, baseUrl: 'https://linux.do', epoch: 1, isConfigured: true };
  const controller = {
    loadUrl(url) { loads.push(url); },
    runJavaScript(script) {
      if (script === 'BUS_START') { busStarts.push('started'); return Promise.resolve(''); }
      if (script.startsWith('FETCH|')) {
        const [, requestId, path] = script.split('|');
        fetches.push(path);
        queueMicrotask(() => proxy.object.onJsonResult(requestId,
          '{"statusCode":200,"contentType":"application/json","body":"{\\"topics\\":[]}"}'));
        return Promise.resolve('');
      }
      const location = new URL(document.documentURI);
      const result = String(vm.runInNewContext(script, { document, location, URL, window: {} }));
      if (holdProbe) return new Promise(resolve => held.push(() => resolve(result)));
      return Promise.resolve(result);
    }
  };
  const chain = new Proxy({}, { get: (_, name) => arg => {
    if (name === 'javaScriptProxy') proxy = arg;
    else if (name.startsWith('on')) events[name] = arg;
    return chain;
  } });
  const constants = { get HOST_BOOTSTRAP_URL() { return site.baseUrl + '/session/csrf.json'; },
    get BASE_URL() { return site.baseUrl; }, HAS_ACTIVE_SITE: true, DEFAULT_TIMEOUT_MS: 15000,
    HOST_RELOAD_READY_TIMEOUT_MS: 5000 };
  const context = vm.createContext({
    Log: { i() {} }, CurrentSite: site, AppConstants: constants,
    webview: { WebviewController: class { constructor() { return controller; } static initializeWebEngine() {} } },
    WebResourceDiagnostics: class { beginNavigation() {} failure() { return ''; } resource() { return ''; } },
    WebSessionManager: { configureCookieAccess() {}, applyUserAgent() {}, saveCookies() {} },
    SessionEventBus: { getCurrentVersion: () => 0, subscribe: () => () => {} },
    AppStateEventBus: { isForeground: () => true, subscribe: () => () => {} },
    Web: ({ src }) => { loads.push(src); return chain; }, MixedMode: { All: 0 }, CacheMode: { Default: 0 },
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
    createFetchScript: path => `FETCH|__REQUEST_ID__|${path}`,
    REQUEST_ID_TOKEN: '__REQUEST_ID__',
    buildMessageBusStopScript: () => 'void 0', buildMessageBusScript: () => 'BUS_START',
    detectChallenge: () => 'none', FileLogger: { isVerbose: () => false },
    discourseErrorMessage: () => ''
  });
  function load(file, names, host = false) {
    let source = read(file).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '');
    if (host) source = source.replace(/^@Component\s*$/gm, '').replace(/^\s*@StorageProp[^\n]*$/gm, '')
      .replace('struct ArkWebHost', 'class ArkWebHost');
    Object.assign(context, vm.runInContext(stripTypeScriptTypes(
      `(() => { ${source}\nreturn {${names.join(',')}}; })()`, { mode: 'transform' }), context));
  }
  load('services/network/NetworkTypes.ets', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']);
  load('services/network/ArkWebNetworkBridge.ets', ['ArkWebNetworkBridge']);
  load('views/components/ArkWebHost.ets', ['ArkWebHost'], true);
  const host = new context.ArkWebHost();
  host.onReady = () => { ready++; };
  host.onLoadFailed = () => { failed++; };
  host.aboutToAppear(); host.build(); events.onControllerAttached();
  const validDocument = (url = loads.at(-1)) => { document = { documentURI: url, readyState: 'complete' }; };
  const error = (main = true, url = loads.at(-1)) => events.onErrorReceive({
    request: { isMainFrame: () => main, getRequestUrl: () => url },
    error: { getErrorCode: () => -105, getErrorInfo: () => 'ERR_NAME_NOT_RESOLVED' }
  });
  return { host, bridge: host.bridge, site, loads, fetches, events, error, validDocument, controller, context, busStarts,
    setDocument: value => { document = value; }, end: async () => { events.onPageEnd({ url: loads.at(-1) }); await flush(); },
    reload: version => host.reloadBaseUrl(version),
    hold: () => { holdProbe = true; }, release: async () => { holdProbe = false; held.splice(0).forEach(fn => fn()); await flush(); },
    expire: ms => { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); } },
    ready: () => ready, failed: () => failed };
}

test('DNS error then error-document completion cannot attach an executor or notify ready', async () => {
  const f = fixture(); f.error();
  f.setDocument({ documentURI: 'chrome-error://chromewebdata/', readyState: 'complete' });
  await f.end();
  assert.equal(f.failed(), 1);
  assert.equal(f.ready(), 0);
  assert.equal(f.bridge.canFetch(), false);
});

test('a new load rejects the previous successful document completion', async () => {
  const f = fixture(); f.validDocument(); await f.end();
  assert.equal(f.ready(), 1);
  f.reload(1); await f.end();
  assert.equal(f.ready(), 1);
  assert.equal(f.bridge.canFetch(), false);
  f.validDocument(); await f.end();
  assert.equal(f.ready(), 2);
  assert.equal(f.bridge.canFetch(), true);
});

test('error then self-heal reload cannot release the new load from the old error document', async () => {
  const f = fixture(); f.error(); f.reload(1);
  f.setDocument({ documentURI: 'chrome-error://chromewebdata/', readyState: 'complete' });
  await f.end();
  assert.equal(f.ready(), 0);
  assert.equal(f.bridge.canFetch(), false);
  f.validDocument(); await f.end();
  assert.equal(f.ready(), 1);
  assert.equal(f.bridge.canFetch(), true);
});

for (const documentURI of ['https://elsewhere.test/session/csrf.json', 'about:blank', 'chrome-error://chromewebdata/']) {
  test(`rejects document origin ${documentURI}`, async () => {
    const f = fixture(); f.setDocument({ documentURI, readyState: 'complete' }); await f.end();
    assert.equal(f.ready(), 0);
    assert.equal(f.bridge.canFetch(), false);
  });
}

test('watchdog failure still permits a genuine late same-origin document and public read', async () => {
  const f = fixture(); f.expire(12000); assert.equal(f.failed(), 1);
  f.validDocument(); await f.end(); await f.end();
  assert.equal(f.ready(), 1);
  const response = await f.bridge.getJson('/latest.json');
  assert.equal(response.success, true);
  assert.deepEqual(f.fetches, ['/latest.json']);
});

test('subresource failure does not reject a valid same-origin challenge document', async () => {
  const f = fixture(); f.error(false); f.validDocument(); await f.end();
  assert.equal(f.failed(), 0);
  assert.equal(f.ready(), 1);
});

for (const boundary of ['reload', 'site', 'dispose', 'pageBegin']) {
  test(`a delayed document probe is ignored after ${boundary}`, async () => {
    const f = fixture(); f.validDocument(); f.hold(); await f.end();
    if (boundary === 'reload') f.reload(1);
    if (boundary === 'site') { f.site.epoch++; f.site.baseUrl = 'https://meta.discourse.org'; }
    if (boundary === 'dispose') f.host.aboutToDisappear();
    if (boundary === 'pageBegin') f.events.onPageBegin({ url: f.loads.at(-1) });
    await f.release();
    assert.equal(f.ready(), 0);
    assert.equal(f.bridge.canFetch(), false);
  });
}

test('failure after previous readiness is reported once and queued reads do not execute', async () => {
  const f = fixture(); f.validDocument(); await f.end(); f.reload(1);
  const pending = f.bridge.getJson('/latest.json');
  f.error(); f.error(); await flush();
  assert.equal(f.failed(), 1);
  assert.equal(f.bridge.canFetch(), false);
  const response = await pending;
  assert.equal(response.success, false);
  assert.equal(response.error.failureKind, 'host_not_ready');
  assert.deepEqual(f.fetches, []);
});

test('reload waiter timeout releases requests without running inside the old document', async () => {
  const f = fixture(); f.validDocument(); await f.end(); f.reload(1);
  const pending = f.bridge.getJson('/latest.json'); f.expire(5000);
  const response = await pending;
  assert.equal(response.success, false);
  assert.deepEqual(f.fetches, []);
  assert.equal(f.bridge.canFetch(), false);
});

test('bridge-initiated reload uses the host attempt lifecycle and resets failure notifications', async () => {
  const f = fixture(); f.validDocument(); await f.end();
  assert.equal(f.bridge.reloadHost(), true);
  f.error(); assert.equal(f.failed(), 1);
  assert.equal(f.bridge.reloadHost(), true);
  f.error(); assert.equal(f.failed(), 2);
  assert.equal(f.bridge.canFetch(), false);
});

test('a stale main-frame error cannot fail the newer requested navigation', async () => {
  const f = fixture(); const oldUrl = f.loads.at(-1); f.reload(1);
  f.error(true, oldUrl);
  assert.equal(f.failed(), 0);
  f.validDocument(); await f.end();
  assert.equal(f.ready(), 1);
});

test('two overlapping loads release a queued public read only for the latest document', async () => {
  const f = fixture(); f.validDocument(); await f.end();
  f.reload(1); const earlierUrl = f.loads.at(-1);
  f.reload(2); const latestUrl = f.loads.at(-1);
  assert.notEqual(latestUrl, earlierUrl);
  let settled = false;
  const pending = f.bridge.getJson('/latest.json').then(result => { settled = true; return result; });
  f.validDocument(earlierUrl); await f.end();
  assert.equal(settled, false);
  assert.deepEqual(f.fetches, []);
  f.validDocument(latestUrl); await f.end();
  assert.equal((await pending).success, true);
  assert.deepEqual(f.fetches, ['/latest.json']);
  assert.equal(f.ready(), 2);
});

test('an incomplete current document cannot become ready', async () => {
  const f = fixture();
  f.setDocument({ documentURI: f.loads.at(-1), readyState: 'loading' }); await f.end();
  assert.equal(f.ready(), 0);
  assert.equal(f.bridge.canFetch(), false);
});

test('loadUrl exceptions report failure without letting queued requests use the old document', async () => {
  const f = fixture(); f.validDocument(); await f.end();
  f.controller.loadUrl = () => { throw new Error('native navigation rejected'); };
  assert.equal(f.bridge.reloadHost(), false);
  assert.equal(f.failed(), 1);
  const result = await f.bridge.getJson('/latest.json');
  assert.equal(result.error.failureKind, 'host_not_ready');
  assert.deepEqual(f.fetches, []);
});

test('a same-origin redirect losing the marker fails boundedly rather than accepting the old document', async () => {
  const f = fixture(); f.setDocument({ documentURI: 'https://linux.do/login', readyState: 'complete' });
  await f.end(); f.expire(12000);
  assert.equal(f.ready(), 0);
  assert.equal(f.failed(), 1);
  assert.equal((await f.bridge.getJson('/latest.json')).error.failureKind, 'host_not_ready');
});

test('Credit legacy loads still keep the gate until both outstanding loads settle', async () => {
  const f = fixture(); const bridge = new f.context.ArkWebNetworkBridge();
  const requests = [];
  bridge.setExecutor({ run: async script => { requests.push(script); return '{"statusCode":200,"body":"{}"}'; } });
  bridge.markHostLoadIssued(); bridge.markHostLoadIssued();
  let settled = false;
  const pending = bridge.getJson('/latest.json').then(result => { settled = true; return result; });
  bridge.markHostReady(); await flush();
  assert.equal(settled, false); assert.deepEqual(requests, []);
  bridge.markHostReady();
  assert.equal((await pending).success, true);
  assert.equal(requests.length, 1);
});

test('foreground or login changes cannot start MessageBus in an invalidated document', async () => {
  const f = fixture(); f.validDocument(); await f.end(); f.reload(1);
  f.host.isLoggedIn = true; f.host.onMessageBusGateChanged();
  assert.deepEqual(f.busStarts, []);
  f.validDocument(); await f.end();
  assert.deepEqual(f.busStarts, ['started']);
});

test('a direct bridge caller cannot start MessageBus after document invalidation', async () => {
  const f = fixture(); f.validDocument(); await f.end();
  f.bridge.reloadHost(); f.bridge.startMessageBus();
  assert.deepEqual(f.busStarts, []);
  f.validDocument(); await f.end(); f.bridge.startMessageBus();
  assert.deepEqual(f.busStarts, ['started']);
});

test('a direct bridge caller cannot start MessageBus while a reload is pending', async () => {
  const f = fixture(); f.validDocument(); await f.end();
  f.bridge.markHostReloading(); f.bridge.startMessageBus();
  assert.deepEqual(f.busStarts, []);
  f.bridge.markHostReady(); f.bridge.startMessageBus();
  assert.deepEqual(f.busStarts, ['started']);
});
