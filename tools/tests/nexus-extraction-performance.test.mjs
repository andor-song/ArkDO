import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the page's actual navigation methods without ArkUI or a browser-global URL.
const root = new URL('../../entry/src/main/ets/', import.meta.url);
const logs = [];
const context = vm.createContext({ setTimeout: () => 1, clearTimeout() {}, Log: {
  i: message => logs.push(message), w: message => logs.push(message)
}, promptToast() {}, Curve: { EaseOut: 'ease-out' } });
for (const file of ['../discuz/DiscuzSitePolicy', 'NexusSitePolicy', 'NexusReaderSession']) {
  const source = readFileSync(new URL(`services/site/nexus/${file}.ets`, root), 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
}
const source = readFileSync(new URL('views/pages/NexusSitePage.ets', root), 'utf8');
const methods = source.slice(source.indexOf('  private headerTitle()'), source.lastIndexOf('}'));
function pageMethod(name) {
  const start = source.indexOf(`  private ${name}(`);
  assert.ok(start >= 0, `production page method ${name} must exist`);
  const end = source.indexOf('\n  }', start) + '\n  }'.length;
  assert.ok(end > start);
  return source.slice(start, end);
}
const disappear = source.slice(source.indexOf('  aboutToDisappear(): void {'), source.indexOf('\n  build()'));
const tabAndPostMethods = ['isSelectedTab', 'selectTab', 'postSections'].map(pageMethod).join('\n') + disappear;
vm.runInContext(stripTypeScriptTypes(`class PageMethods { ${methods} ${tabAndPostMethods} }`, { mode: 'transform' }), context);
const PageMethods = vm.runInContext('PageMethods', context);
const Reader = vm.runInContext('NexusReaderSession', context);
const home = 'https://www.tangpt.top/';
const detail = `${home}details.php?id=42`;

function view() {
  const loaded = [];
  const timers = new Map();
  let nextTimer = 0;
  context.setTimeout = callback => { timers.set(++nextTimer, callback); return nextTimer; };
  context.clearTimeout = id => timers.delete(id);
  const page = Object.assign(new PageMethods(), {
    url: home, active: true, loading: true, refreshing: false, loadTimer: -1, earlyProgressStage: 0, extractionSerial: 0,
    webMode: false, webFallback: false, interactiveWeb: false, pendingDocumentUrl: '', terminalDocumentError: false,
    failureTitle: '', failureDetail: '', libraryActive: false, pendingScrollOffset: -1,
    searchText: '', session: new Reader(home), downloadReady: true, downloadTimer: -1, downloadSerial: 0, pendingDownloadUrl: '',
    scrollPositions: new Map(), scroller: { offset: 0, currentOffset() { return { yOffset: this.offset }; },
      scrollTo(options) { this.offset = options.yOffset; } },
    getUIContext() { return {}; },
    canReadAccount() { return true; },
    onConsumeBack() { return false; },
    controller: { loadUrl(url) { loaded.push(url); }, getUrl() { return loaded.at(-1) ?? home; } }
  });
  page.receiveError = callback('onErrorReceive', 'OnErrorReceiveEvent');
  page.receiveHttpError = callback('onHttpErrorReceive', 'OnHttpErrorReceiveEvent');
  page.receiveBegin = callback('onPageBegin', 'OnPageBeginEvent');
  return { page, loaded, timers };
}

function callback(name, eventType) {
  const declaration = source.match(new RegExp(`^(\\s*)\\.${name}\\(\\(event: ${eventType}\\) => \\{`, 'm'));
  assert.ok(declaration);
  const start = declaration.index + declaration[0].length;
  const end = source.indexOf(`\n${declaration[1]}})`, start);
  assert.ok(end > start);
  return vm.runInContext(stripTypeScriptTypes(`(function(event: ${eventType}) {
    ${source.slice(start, end)}
  })`, { mode: 'transform' }), context);
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const content = (url, title = 'Ready content', kind = 'listing') =>
  JSON.stringify({ kind, url, title, meta: '', items: [], blocks: [], pages: [] });

// Only the slow ArkWeb bridge and clock are controlled. Navigation, ownership,
// extraction acceptance, final-event handling and watchdogs are production code.
function fixture({ url = home, delays = [2500], layoutDelays = [0], results = [] } = {}) {
  const h = view();
  h.page.url = url;
  h.page.session = new Reader(url);
  h.page.controller.getUrl = () => h.loaded.at(-1) ?? url;
  let now = 0, sequence = 0, firstDisplay, refreshCalls = 0;
  let extracts = 0, layouts = 0;
  const timers = new Map(), calls = [];
  context.setTimeout = (callback, delay) => { const id = ++sequence; timers.set(id, { callback, due: now + delay }); return id; };
  context.clearTimeout = id => timers.delete(id);
  context.createNexusMobileLayoutScript = context.createDiscuzMobileLayoutScript = () => 'layout';
  context.createNexusPageScript = context.createDiscuzPageScript = () => 'extract';
  h.page.controller.refresh = () => refreshCalls++;
  h.page.controller.runJavaScript = script => {
    calls.push({ script, at: now });
    const count = script === 'layout' ? layouts++ : extracts++;
    const latencies = script === 'layout' ? layoutDelays : delays;
    const latency = latencies[count] ?? latencies.at(-1);
    const response = script === 'layout' ? '' : results[count] ?? content(h.page.controller.getUrl());
    if (latency === 0) return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
    return new Promise((resolve, reject) => context.setTimeout(() => response instanceof Error ? reject(response) : resolve(response), latency));
  };
  const tick = async target => {
    await flush();
    for (;;) {
      const next = Array.from(timers).filter(([,t]) => t.due <= target).sort((a,b) => a[1].due-b[1].due || a[0]-b[0])[0];
      if (!next) break;
      const [id, timer] = next;
      now = timer.due;
      timers.delete(id);
      timer.callback();
      await flush();
      if (firstDisplay === undefined && ['listing', 'detail', 'home'].includes(h.page.page?.kind)) firstDisplay = now;
    }
    now = target;
    await flush();
    if (firstDisplay === undefined && ['listing', 'detail', 'home'].includes(h.page.page?.kind)) firstDisplay = now;
  };
  return { ...h, calls, tick, get firstDisplay() { return firstDisplay; }, get refreshCalls() { return refreshCalls; } };
}

for (const [site, url] of [['TangPT', home], ['Discuz', 'https://www.52pojie.cn/forum.php']]) {
  // Break caught: each 2s probe invalidates the first successful response when
  // the bridge takes longer than that interval, delaying it to the ninth attempt.
  test(`${site} displays the first 2.5s response while same-document probes coalesce`, async () => {
    const h = fixture({ url });
    h.page.startLoadWatchdog();
    h.page.onDocumentReady(url, false);
    await flush();
    await h.tick(2500);
    assert.equal(h.firstDisplay, 2500);
    assert.equal(h.page.loading, false);
    assert.equal(h.calls.filter(c => c.script === 'extract').length, 1);
    await h.tick(20000);
    assert.equal(h.calls.filter(c => c.script === 'extract').length, 1);
    assert.equal(h.page.failureTitle, '');
  });
}

test('multiple readiness events queue only one final pass and retain its complete result', async () => {
  const h = fixture({ delays: [2500, 100], results: [content(home, 'Early content'), content(home, 'Final content')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await flush();
  await h.tick(500);
  h.page.onDocumentReady(home, false);
  h.page.onDocumentReady(home, true);
  h.page.onDocumentReady(home, true);
  await h.tick(2500);
  assert.equal(h.firstDisplay, 2500);
  assert.equal(h.page.page.title, 'Early content');
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 2);
  await h.tick(2600);
  assert.equal(h.page.page.title, 'Final content');
  await h.tick(20000);
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 2);
});

test('a queued page-end still classifies unsupported content after an early unsupported pass', async () => {
  const h = fixture({ delays: [100], results: [content(home, '', 'unsupported'), content(home, '', 'unsupported')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await flush();
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(100);
  assert.equal(h.page.loading, true, 'an early unsupported document must not finish the loading state');
  await h.tick(200);
  assert.equal(h.page.page.kind, 'unsupported');
  assert.equal(h.page.loading, false);
  assert.equal(h.page.failureTitle, '');
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 2);
});

test('a hung bridge request releases for a bounded probe retry and its late success cannot overwrite recovery', async () => {
  const h = fixture({ delays: [13000, 100], results: [content(home, 'Obsolete content'), content(home, 'Recovered content')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await flush();
  await h.tick(6100);
  assert.equal(h.page.page?.title, 'Recovered content');
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 2);
  await h.tick(20000);
  assert.equal(h.page.page.title, 'Recovered content');
  assert.equal(h.page.failureTitle, '');
});

test('a page-end signal survives a hung early request so a later unsupported retry is final', async () => {
  const h = fixture({ delays: [Infinity, 100], results: [content(home), content(home, '', 'unsupported')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await flush();
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(6100);
  assert.equal(h.page.page?.kind, 'unsupported');
  assert.equal(h.page.loading, false);
  assert.equal(h.page.failureTitle, '');
  await h.tick(20000);
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 2);
});

test('a hung mobile layout cannot permanently block extraction or prevent bounded recovery', async () => {
  const h = fixture({ delays: [100], layoutDelays: [Infinity, 0] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await flush();
  await h.tick(6100);
  assert.equal(h.page.page?.kind, 'listing');
  assert.equal(h.calls.filter(c => c.script === 'layout').length, 2);
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 1);
});

for (const change of ['navigate', 'refresh', 'error', 'dispose']) {
  test(`${change} cancels queued final work and rejects an obsolete extraction result`, async () => {
    const h = fixture({ delays: [2500, 100], results: [content(home, 'Obsolete content'), content(detail, 'New content')] });
    h.page.startLoadWatchdog();
    h.page.onDocumentReady(home, false);
    await flush();
    await h.tick(50);
    h.page.onDocumentReady(home, true);
    if (change === 'navigate') h.page.navigateTo(detail);
    else if (change === 'refresh') h.page.refresh();
    else if (change === 'error') h.page.finishDocumentError('Network failed', 'Controlled failure');
    else h.page.aboutToDisappear();
    await h.tick(2500);
    assert.notEqual(h.page.page?.title, 'Obsolete content');
    if (change === 'error' || change === 'dispose') {
      await h.tick(20000);
      assert.equal(h.calls.filter(c => c.script === 'extract').length, 1, 'terminal lifecycle must not dispatch queued final work');
    }
  });
}

test('permanently hung extraction keeps the watchdog and stops retrying after its bounded recovery probes', async () => {
  const h = fixture({ delays: [Infinity] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await flush();
  await h.tick(20000);
  assert.equal(h.page.failureTitle, '页面加载超时');
  await h.tick(40000);
  const calls = h.calls.length;
  await h.tick(100000);
  assert.equal(h.calls.length, calls);
  assert.equal(h.loaded.length, 0);
  assert.equal(h.refreshCalls, 0);
});

for (const latency of [7000, 13000, 25000]) {
  test(`a normal ${latency}ms response displays on arrival despite expired ownership and newer pending probes`, async () => {
    const h = fixture({ delays: [latency] });
    h.page.startLoadWatchdog();
    h.page.onDocumentReady(home, false);
    await h.tick(latency);
    assert.equal(h.firstDisplay, latency);
    assert.equal(h.page.page?.kind, 'listing');
    assert.equal(h.page.failureTitle, '');
    await h.tick(100000);
    assert.equal(h.page.page.kind, 'listing');
    assert.equal(h.loaded.length, 0, 'DOM recovery cannot reload the website');
    assert.equal(h.refreshCalls, 0);
  });
}

test('queued final content accepts a normal slow response after early success cleared the document probes', async () => {
  const h = fixture({ delays: [100, 7000, Infinity], results: [content(home, 'Partial'), content(home, 'Final')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(100);
  assert.equal(h.page.page.title, 'Partial');
  await h.tick(7100);
  assert.equal(h.page.page.title, 'Final');
  await h.tick(30000);
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 3, 'accepted final content stops further lease retries');
  assert.equal(h.loaded.length, 0);
  assert.equal(h.refreshCalls, 0);
});

test('a hung final layout gets a bounded local retry after early content is visible', async () => {
  const h = fixture({ delays: [100], layoutDelays: [0, Infinity, 0], results: [content(home, 'Partial'), content(home, 'Final')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(6200);
  assert.equal(h.page.page.title, 'Final');
  await h.tick(100000);
  assert.equal(h.calls.filter(c => c.script === 'layout').length, 3);
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 2);
  assert.equal(h.loaded.length, 0);
  assert.equal(h.refreshCalls, 0);
});

test('permanently hung final work makes at most two local recovery attempts and retains early content', async () => {
  const h = fixture({ delays: [100, Infinity], results: [content(home, 'Partial')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(100000);
  assert.equal(h.page.page.title, 'Partial');
  assert.equal(h.calls.filter(c => c.script === 'extract').length, 4, 'one early, one final and two bounded final retries');
  const count = h.calls.length;
  await h.tick(200000);
  assert.equal(h.calls.length, count);
  assert.equal(h.loaded.length, 0);
  assert.equal(h.refreshCalls, 0);
});

test('an older expired response cannot roll back a newer accepted result', async () => {
  const h = fixture({ delays: [13000, 100], results: [content(home, 'Obsolete'), content(home, 'Current')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await h.tick(6100);
  assert.equal(h.page.page.title, 'Current');
  await h.tick(20000);
  assert.equal(h.page.page.title, 'Current');
});

test('an expired final rejection cannot cancel a newer accepted final result', async () => {
  const h = fixture({ delays: [100, 13000, 100], results: [content(home, 'Partial'), new Error('late final failure'), content(home, 'Current final')] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(6200);
  assert.equal(h.page.page.title, 'Current final');
  await h.tick(20000);
  assert.equal(h.page.page.title, 'Current final');
  assert.equal(h.page.failureTitle, '');
});

test('a final parse failure retains already-readable early content', async () => {
  const h = fixture({ delays: [100], results: [content(home, 'Partial'), '{}'] });
  h.page.startLoadWatchdog();
  h.page.onDocumentReady(home, false);
  await h.tick(50);
  h.page.onDocumentReady(home, true);
  await h.tick(200);
  assert.equal(h.page.page.title, 'Partial');
  assert.notEqual(h.page.failureTitle, '');
});

for (const change of ['navigate', 'refresh', 'error', 'dispose']) {
  test(`${change} rejects late results whose lease expired before the lifecycle changed`, async () => {
    const h = fixture({ delays: [13000, Infinity], results: [content(home, 'Obsolete')] });
    h.page.startLoadWatchdog();
    h.page.onDocumentReady(home, false);
    await h.tick(6500);
    if (change === 'navigate') h.page.navigateTo(detail);
    else if (change === 'refresh') h.page.refresh();
    else if (change === 'error') h.page.finishDocumentError('Network failed', 'Controlled failure');
    else h.page.aboutToDisappear();
    await h.tick(20000);
    assert.notEqual(h.page.page?.title, 'Obsolete');
  });
}
