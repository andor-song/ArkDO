// Execute the actual injected script with an isolated browser boundary. No live requests.
// node --test tools/tests/message-bus-runtime.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/services/network/webscript/MessageBusScriptTemplate.ets', import.meta.url), 'utf8');
const factory = vm.createContext({});
vm.runInContext(stripTypeScriptTypes(source.replace(/^export /gm, ''), { mode: 'transform' }), factory);
const buildStart = vm.runInContext('buildMessageBusScript', factory);
const buildStop = vm.runInContext('buildMessageBusStopScript', factory);
const startScript = buildStart();
const stopScript = buildStop();

const flush = () => new Promise(resolve => setImmediate(resolve));
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' }
});

function browser(t, { ignoreAbort = false, preloadedText, scope } = {}) {
  let now = 0;
  let timerId = 0;
  const timers = new Map();
  const requests = [];
  const events = [];
  const context = vm.createContext({
    URL, URLSearchParams, AbortController,
    window: { location: { origin: 'https://forum.example.test' },
      ArkDOBridge: { onBusEvent: raw => events.push(JSON.parse(raw)) } },
    DOMParser: class {
      parseFromString() {
        return { querySelector: selector => selector === '#data-preloaded' ? {
          textContent: preloadedText ?? JSON.stringify({ siteSettings: { long_polling_base_url: 'https://bus.example.test/' }, currentUser: { id: 123 } })
        } : null };
      }
    },
    setTimeout: (fn, delay) => {
      timers.set(++timerId, { fn, at: now + delay });
      return timerId;
    },
    clearTimeout: id => timers.delete(id),
    fetch: (url, options) => new Promise((resolve, reject) => {
      requests.push({ url, options, resolve, reject });
      if (!ignoreAbort && options.signal) {
        if (options.signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
        else options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }
    })
  });
  const start = () => vm.runInContext(scope ? buildStart(scope.siteEpoch, scope.sessionVersion) : startScript, context);
  const stop = () => vm.runInContext(stopScript, context);
  t.after(stop);
  return {
    context, requests, events, timers, start, stop,
    async poll() {
      start();
      requests.at(-1).resolve(new Response('<html></html>'));
      await flush();
      assert.match(requests.at(-1).url, /\/message-bus\/[^/]+\/poll$/);
      return requests.at(-1);
    },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
        await flush();
      }
      now = until;
      await flush();
    }
  };
}

test('stop aborts the configuration fetch and emits no failure or ready event', async t => {
  const b = browser(t);
  b.start();
  b.stop();
  await flush();
  assert.equal(b.requests[0].options.signal?.aborted, true);
  assert.deepEqual(b.events.map(e => e.stage), ['started']);
  assert.equal(b.timers.size, 0);
});

test('stop aborts a pending long poll, releases timers and prevents further requests', async t => {
  const b = browser(t);
  const pending = await b.poll();
  b.stop();
  await b.advance(120_000);
  assert.equal(pending.options.signal?.aborted, true);
  assert.equal(b.requests.length, 2);
  assert.equal(b.events.filter(e => e.type !== 'status').length, 0);
  assert.equal(b.timers.size, 0);
});

test('a stale challenge response cannot stop the replacement loop after a quick restart', async t => {
  const b = browser(t, { ignoreAbort: true });
  const oldPoll = await b.poll();
  b.stop();
  await b.poll();
  oldPoll.resolve(jsonResponse({}, 403));
  await flush();
  assert.equal(b.events.filter(e => e.type === 'challenge').length, 0);
  assert.equal(b.context.window.__arkdoMessageBusStarted, true);
});

test('a late configuration response cannot replace the new subscription state', async t => {
  const b = browser(t, { ignoreAbort: true });
  b.start();
  const oldConfig = b.requests[0];
  b.stop();
  await b.poll();
  const current = b.context.window.__arkdoMessageBusActiveState;
  oldConfig.resolve(new Response('<html></html>'));
  await flush();
  assert.equal(b.context.window.__arkdoMessageBusActiveState, current);
  assert.equal(b.events.filter(e => e.stage === 'config-ready').length, 1);
});

test('configuration timeout cancels the request and reports a safe diagnostic', async t => {
  const b = browser(t);
  b.start();
  await b.advance(15_000);
  assert.equal(b.requests[0].options.signal?.aborted, true);
  const event = b.events.find(e => e.stage === 'config-request');
  assert.ok(event, 'configuration timeout must be distinguishable from parse failure');
  assert.match(event.message, /timeout/);
  assert.match(event.message, /host=forum\.example\.test/);
});

test('configuration timeout retries configuration so the notification subscription is recovered', async t => {
  const b = browser(t);
  b.start();
  await b.advance(15_000);
  assert.equal(b.requests.length, 1, 'do not poll with missing user/configuration');
  await b.advance(1_000);
  assert.equal(b.requests.length, 2);
  assert.equal(b.requests[1].url, 'https://forum.example.test/');
  b.requests[1].resolve(new Response('<html></html>'));
  await flush();
  const request = b.requests.at(-1);
  assert.equal(new URL(request.url).hostname, 'bus.example.test');
  assert.equal(new URLSearchParams(request.options.body).get('/notification/123'), '-1');
});

test('malformed configuration diagnostics do not expose snippets of user data', async t => {
  const b = browser(t, { preloadedText: 'secret-session-data' });
  b.start();
  b.requests[0].resolve(new Response('<html></html>'));
  await flush();
  const error = b.events.find(e => e.type === 'error');
  assert.ok(error);
  assert.equal(error.stage, 'config-parse');
  assert.equal(JSON.stringify(b.events).includes('secret-session-data'), false);
});

test('a stalled long poll is cancelled after 65s and retried with backoff', async t => {
  const b = browser(t);
  const pending = await b.poll();
  await b.advance(64_999);
  assert.equal(b.requests.length, 2);
  assert.equal(b.events.filter(e => e.type === 'error').length, 0);
  await b.advance(1);
  assert.equal(pending.options.signal?.aborted, true);
  const error = b.events.find(e => e.type === 'error');
  assert.match(error.message, /timeout.*host=bus\.example\.test/);
  assert.equal(b.requests.length, 2);
  await b.advance(999);
  assert.equal(b.requests.length, 2);
  await b.advance(1);
  assert.equal(b.requests.length, 3);
});

test('the timeout also covers a stalled response body', async t => {
  const b = browser(t);
  const pending = await b.poll();
  pending.resolve({ ok: true, status: 200, text: () => new Promise((_resolve, reject) => {
    pending.options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }) });
  await flush();
  await b.advance(65_000);
  assert.equal(pending.options.signal?.aborted, true);
  assert.equal(b.events.filter(e => e.type === 'error').length, 1);
  b.stop();
  await flush();
  assert.equal(b.timers.size, 0);
});

test('stopping during challenge cooldown removes the scheduled restart', async t => {
  const b = browser(t);
  const pending = await b.poll();
  pending.resolve(jsonResponse({}, 403));
  await flush();
  assert.equal(b.events.filter(e => e.type === 'challenge').length, 1);
  b.stop();
  assert.equal(b.timers.size, 0);
  await b.advance(30_000);
  assert.equal(b.requests.length, 2);
});

test('status batches continue advancing cursors without repeating initialization events', async t => {
  const b = browser(t);
  await b.poll();
  for (const cursor of [10, 11, 12]) {
    b.requests.at(-1).resolve(jsonResponse([{ channel: '/__status', data: { '/latest': cursor } }]));
    await flush();
  }
  assert.equal(b.events.filter(e => e.stage === 'cursor-ready').length, 1);
  assert.equal(new URLSearchParams(b.requests.at(-1).options.body).get('/latest'), '12');
});

test('dynamic channel status cursors survive stop and restart', async t => {
  const b = browser(t);
  await b.poll();
  b.context.window.__arkdoMessageBusAddChannel('/topic/7', -1);
  b.requests.at(-1).resolve(jsonResponse([{ channel: '/__status', data: { '/topic/7': 10 } }]));
  await flush();
  b.stop();
  const request = await b.poll();
  assert.equal(new URLSearchParams(request.options.body).get('/topic/7'), '10');
});

const rejectedResponse = status => new Response('[]', {
  status, headers: { 'content-type': 'application/json', 'discourse-logged-out': '1' }
});

for (const status of [200, 403, 404, 429]) {
  test(`poll rejection HTTP ${status} stops once without messages, challenge or retry`, async t => {
    const b = browser(t);
    const pending = await b.poll();
    pending.resolve(rejectedResponse(status));
    await flush();
    const events = b.events.filter(e => e.type === 'session-rejected');
    assert.equal(events.length, 1);
    assert.equal(events[0].stage, 'poll-auth');
    assert.equal(events[0].statusCode, status);
    assert.equal(b.events.filter(e => e.type === 'challenge' || e.type === 'message').length, 0);
    assert.equal(b.context.window.__arkdoMessageBusStarted, false);
    await b.advance(120_000);
    assert.equal(b.requests.length, 2);
    assert.equal(b.timers.size, 0);
  });
}

for (const status of [200, 403]) {
  test(`configuration rejection HTTP ${status} never begins a poll or parse fallback`, async t => {
    const b = browser(t);
    b.start();
    b.requests[0].resolve(rejectedResponse(status));
    await flush();
    assert.equal(b.events.filter(e => e.type === 'session-rejected').length, 1);
    assert.equal(b.events.find(e => e.type === 'session-rejected').stage, 'config-auth');
    assert.equal(b.events.filter(e => e.type === 'challenge' || e.stage === 'config-ready').length, 0);
    await b.advance(120_000);
    assert.equal(b.requests.length, 1);
    assert.equal(b.context.window.__arkdoMessageBusStarted, false);
  });
}

test('a rejection header is handled before waiting for a stalled body', async t => {
  const b = browser(t);
  const pending = await b.poll();
  pending.resolve({
    ok: false, status: 403, headers: new Headers({ 'discourse-logged-out': '1' }),
    text: () => new Promise(() => {})
  });
  await flush();
  assert.equal(b.events.filter(e => e.type === 'session-rejected').length, 1);
  assert.equal(pending.options.signal.aborted, true);
  assert.equal(b.timers.size, 0);
});

test('rejection events retain the scope captured when the script was injected', async t => {
  const b = browser(t, { scope: { siteEpoch: 17, sessionVersion: 11 } });
  const pending = await b.poll();
  pending.resolve(rejectedResponse(403));
  await flush();
  const event = b.events.find(e => e.type === 'session-rejected');
  assert.equal(event?.siteEpoch, 17);
  assert.equal(event?.sessionVersion, 11);
});

for (const stage of ['config', 'poll']) {
  test(`a late ${stage} rejection cannot suspend the replacement generation`, async t => {
    const b = browser(t, { ignoreAbort: true });
    let old;
    if (stage === 'config') { b.start(); old = b.requests[0]; }
    else old = await b.poll();
    b.stop();
    await b.poll();
    old.resolve(rejectedResponse(403));
    await flush();
    assert.equal(b.events.filter(e => e.type === 'session-rejected').length, 0);
    assert.equal(b.context.window.__arkdoMessageBusStarted, true);
  });
}

function nativeBridge(b) {
  const source = readFileSync(new URL('../../entry/src/main/ets/services/network/ArkWebNetworkBridge.ets', import.meta.url), 'utf8');
  const methods = ['startMessageBus', 'stopMessageBus', 'suspendMessageBus', 'resumeMessageBus'];
  const bodies = methods.flatMap(name => {
    const declaration = new RegExp(`^  ${name}\\(`, 'm').exec(source);
    if (!declaration) return [];
    const end = source.indexOf('\n  }', declaration.index);
    return [source.slice(declaration.index, end + 4)];
  });
  const site = { epoch: 0 };
  const context = vm.createContext({
    buildMessageBusScript: buildStart, buildMessageBusStopScript: buildStop,
    CurrentSite: site, SessionEventBus: { getCurrentVersion: () => 0 }, logNetwork() {}
  });
  vm.runInContext(stripTypeScriptTypes(`class NativeBridge {\n${bodies.join('\n')}\n}`, { mode: 'transform' }), context);
  const bridge = vm.runInContext('new NativeBridge()', context);
  bridge.controller = { runJavaScript: async script => vm.runInContext(script, b.context) };
  // Suspension tests begin with a verified document; only the native session gate changes.
  bridge.executor = { run: async () => { throw new Error('Unexpected JSON fetch in MessageBus fixture'); } };
  bridge.reloading = false;
  return { bridge, site };
}

test('native suspension survives ordinary stop/start gates until verification resumes it', async t => {
  const b = browser(t);
  const { bridge } = nativeBridge(b);
  bridge.startMessageBus();
  b.requests[0].resolve(new Response('<html></html>'));
  await flush();
  assert.equal(b.requests.length, 2);
  bridge.suspendMessageBus();
  await flush();
  for (let i = 0; i < 3; i++) { bridge.startMessageBus(); bridge.stopMessageBus(); }
  await b.advance(120_000);
  assert.equal(b.requests.length, 2);
  bridge.resumeMessageBus();
  bridge.startMessageBus();
  assert.equal(b.requests.length, 3);
  b.requests[2].resolve(new Response('<html></html>'));
  await flush();
  assert.equal(b.requests.length, 4);
});

test('a different site does not inherit the previous site native suspension', async t => {
  const b = browser(t);
  const { bridge, site } = nativeBridge(b);
  bridge.suspendMessageBus();
  bridge.startMessageBus();
  assert.equal(b.requests.length, 0);
  site.epoch++;
  bridge.startMessageBus();
  assert.equal(b.requests.length, 1);
});

test('normal anonymous realtime polling still runs without a rejection header', async t => {
  const b = browser(t, { preloadedText: '{"siteSettings":{},"currentUser":null}' });
  const pending = await b.poll();
  assert.equal(new URLSearchParams(pending.options.body).has('/notification/123'), false);
  pending.resolve(jsonResponse([]));
  await flush();
  assert.equal(b.events.filter(e => e.type === 'session-rejected').length, 0);
  assert.equal(b.requests.length, 3);
});
