import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeConnectFlow, settleConnectFlow } from './helpers/native-connect-flow.mjs';
import { connectDeferred, connectHtml, connectReply } from './helpers/native-connect-network.mjs';

const saved = '{"sessionToken":"saved-connect"}';
const manual = 'auth.session-token=manual-connect; _t=forum-forbidden; cf_clearance=cf-forbidden';

// Saved SDK preferences, not an already-derived application DNS policy. Both
// URLs are existing production presets; the selected entry is deliberately not
// first, so silently choosing a default resolver cannot satisfy the assertions.
function dnsPreferences({ enabled = true, mode = 'secure_only' } = {}) {
  return new Map([
    ['doh_enabled', enabled], ['doh_mode', mode], ['doh_active_id', 'builtin-ali'],
    ['doh_servers', JSON.stringify([
      { id: 'builtin-edge', name: '论坛优选', url: 'https://edge.47258.xyz/linuxdo', builtin: true },
      { id: 'builtin-ali', name: '阿里云 DNS', url: 'https://dns.alidns.com/dns-query', builtin: true }
    ])]
  ]);
}

async function flow(t, options = {}) {
  const f = await nativeConnectFlow({ persisted: dnsPreferences(), ...options });
  t.after(() => {
    f.page.aboutToDisappear();
    f.Context.publish(0, '', () => false);
  });
  return f;
}

function nativeOnly(f) {
  f.draw();
  assert.equal(f.nodes.some(n => n.name === 'Web' || n.name === 'CreditLoginView'), false,
    'ordinary native flows never create a visible or hidden Web');
  assert.equal(f.events.some(e => e === 'configure-web-cookies' || e === 'extract-js'), false);
  assert.equal(f.events.some(e => Array.isArray(e) && e[0] === 'open-web'), false);
}

function login(f) {
  f.button('登录 / 验证 Connect').props.onClick();
  const action = f.login();
  assert.ok(action, 'the explicit action mounts the visible Connect login');
  assert.equal(action.target, 'connect');
  return action;
}

async function untilEntered(entered) {
  for (let i = 0; i < 30 && !entered(); i++) await settleConnectFlow();
  assert.equal(entered(), true, 'the intended native I/O boundary must be reached');
}

// Break: treating the cached logged-in flag as an account grant starts native
// credential reads or a hidden login before an authoritative forum session.
test('real Connect flow ignores a stale login hint without a verified forum grant', async t => {
  const f = await flow(t, { account: false, isLoggedIn: true });
  f.mount(); await settleConnectFlow();
  assert.match(f.labels(), /请先登录论坛账号/);
  assert.equal(f.native.wire.length, 0); assert.equal(f.native.assets.size, 0);
  nativeOnly(f);
});

// Break: eager/offscreen reads, dropped page DNS closure, or bypassing the real
// parser/vault would lose the fixed-origin request or the hand-checked ring.
test('real Connect restore waits for visibility and renders the parsed SSR card natively', async t => {
  const f = await flow(t, { host: true, isLoggedIn: false });
  await f.native.vault().save(saved);
  f.mount(false); await settleConnectFlow();
  assert.equal(f.native.wire.length, 0);
  f.show(); await settleConnectFlow();
  assert.match(f.labels(), /信任三级/); assert.match(f.labels(), /访问天数/);
  assert.ok(f.nodes.some(n => n.name === 'Text' && n.args[0] === '45'));
  assert.equal(f.nodes.find(n => n.name === 'Progress').args[0].value, 90);
  assert.equal(f.native.wire.length, 1);
  const request = f.native.wire[0];
  assert.equal(request.url, 'https://connect.linux.do/'); assert.equal(request.method, 'GET');
  assert.equal(request.headers.Cookie, 'auth.session-token=saved-connect');
  assert.equal(request.body, undefined);
  assert.equal(request.configuration.transfer.autoRedirect, false);
  assert.equal(request.configuration.security.remoteValidation, 'system');
  assert.deepEqual(f.native.lookups, [['https://dns.alidns.com/dns-query', 'connect.linux.do']]);
  assert.ok(f.native.closed.every(Boolean)); assert.equal(f.time.jobs.size, 0);
  assert.equal(await f.native.vault().load(), saved);
  nativeOnly(f);
});

// Break: adopting during mount/page completion, forwarding the whole cookie
// header, or publishing before identity-verified persistence crosses origins.
test('real Connect manual verification persists only its own cookie then destroys the login view', async t => {
  const f = await flow(t); f.mount(); await settleConnectFlow();
  assert.equal(f.native.wire.length, 0); nativeOnly(f);
  const action = login(f);
  assert.equal(f.native.wire.length, 0);
  await action.onVerify(manual); await settleConnectFlow();
  assert.equal(f.native.wire.length, 1);
  assert.deepEqual(f.native.wire[0].headers, {
    Accept: 'text/html', 'Cache-Control': 'no-store', Cookie: 'auth.session-token=manual-connect'
  });
  assert.deepEqual(JSON.parse(await f.native.vault().load()), { sessionToken: 'manual-connect' });
  assert.equal(await f.native.vault('104', 'forum').load(), undefined);
  assert.equal(await f.native.vault('104', 'credit').load(), undefined);
  assert.match(f.labels(), /信任三级/); assert.equal(f.login(), undefined);
  await action.onVerify('auth.session-token=late');
  assert.equal(f.native.wire.length, 1); nativeOnly(f);
});

// Break: trusting the card without its SSR identity overwrites Alice's saved
// session or exposes Bob's data through the real page adoption path.
test('real Connect mismatched manual login cannot replace a saved account and remains explicitly retryable', async t => {
  const f = await flow(t); await f.native.vault().save(saved);
  f.native.control.reply = () => connectReply('', 503);
  f.mount(); await settleConnectFlow();
  const action = login(f);
  f.native.control.reply = () => connectReply(connectHtml('Bob'));
  await action.onVerify(manual); await settleConnectFlow();
  assert.match(f.login().verificationMessage, /Connect.*不一致/);
  assert.equal(await f.native.vault().load(), saved);
  assert.doesNotMatch(f.labels(), /信任三级/);
  assert.equal(f.native.wire.length, 2);
  f.native.control.reply = () => connectReply();
  await f.login().onVerify(manual); await settleConnectFlow();
  assert.match(f.labels(), /信任三级/); assert.equal(f.native.wire.length, 3);
  nativeOnly(f);
});

// Break: an expired Connect response clears forum/Credit/another account, or
// the page silently opens a browser instead of a native recovery state.
test('real Connect expiry clears only its partition and exposes native recovery actions', async t => {
  const f = await flow(t); await f.native.vault().save(saved);
  await f.native.vault('105').save('{"sessionToken":"other-account"}');
  await f.native.vault('104', 'credit').save('untouched-credit');
  await f.native.vault('104', 'forum').save('untouched-forum');
  f.native.control.reply = () => connectReply('', 401);
  f.mount(); await settleConnectFlow();
  assert.match(f.labels(), /Connect 登录已失效/);
  assert.equal(await f.native.vault().load(), undefined);
  assert.equal(await f.native.vault('105').load(), '{"sessionToken":"other-account"}');
  assert.equal(await f.native.vault('104', 'credit').load(), 'untouched-credit');
  assert.equal(await f.native.vault('104', 'forum').load(), 'untouched-forum');
  assert.ok(f.button('重试')); assert.ok(f.button('登录 / 验证 Connect')); nativeOnly(f);
});

// Break: challenge causes automatic Web/credential replay instead of retaining
// the current session for a deliberate visible verification step.
test('real Connect challenge preserves credentials without automatic Web or replay', async t => {
  const f = await flow(t); await f.native.vault().save(saved);
  f.native.control.reply = () => connectReply('<html>Just a moment...</html>', 403,
    { 'cf-mitigated': 'challenge' });
  f.mount(); await settleConnectFlow();
  assert.match(f.labels(), /需要 Connect 访问验证/);
  assert.equal(await f.native.vault().load(), saved);
  assert.equal(f.native.wire.length, 1); nativeOnly(f);
  f.button('在应用内打开网页').props.onClick();
  assert.deepEqual(f.events.filter(e => Array.isArray(e)),
    [['open-web', 'https://connect.linux.do/', '等级进度']]);
  assert.equal(f.native.wire.length, 1);
});

for (const [mode, enabled, preferenceMode, lookups, requests] of [
  ['strict', true, 'secure_only', 1, 0],
  ['auto', true, 'auto', 1, 1],
  ['off', false, 'auto', 0, 1]
]) {
  // Break: bypassing saved-profile derivation selects the wrong resolver, makes
  // strict failure use system DNS, or makes AUTO/OFF unnecessarily block reads.
  test(`real Connect saved ${mode} DNS selection reaches the native transport without a Web fallback`, async t => {
    const persisted = dnsPreferences({ enabled, mode: preferenceMode }), before = [...persisted];
    const f = await flow(t, { persisted });
    f.native.control.resolve = async () => [];
    await f.native.vault().save(saved);
    f.mount(); await settleConnectFlow();
    assert.equal(f.native.lookups.length, lookups); assert.equal(f.native.wire.length, requests);
    assert.deepEqual(f.native.lookups, lookups ? [['https://dns.alidns.com/dns-query', 'connect.linux.do']] : []);
    if (requests) {
      assert.match(f.labels(), /信任三级/);
      assert.equal(f.native.wire[0].configuration.dns, undefined);
      assert.equal(f.native.wire[0].configuration.security.remoteValidation, 'system');
    } else {
      assert.doesNotMatch(f.labels(), /信任三级/); assert.ok(f.button('重试'));
    }
    assert.deepEqual([...persisted], before, 'native reads must not rewrite the saved DNS selection');
    assert.equal(await f.native.vault().load(), saved); nativeOnly(f);
  });
}

for (const stage of ['HTTP', 'parser', 'vault']) {
  for (const cancellation of ['hidden', 'account replacement']) {
    // Break: the real page's pause/revoke fails to cancel a session operation,
    // letting late native I/O save credentials or render another lifetime.
    test(`real Connect ${stage} completion after ${cancellation} cannot persist or render`, async t => {
      const f = await flow(t), held = connectDeferred();
      t.after(() => held.resolve(stage === 'HTTP' ? connectReply() : undefined));
      f.mount(); await settleConnectFlow();
      const action = login(f); let entered = false;
      if (stage === 'HTTP') f.native.control.reply = () => { entered = true; return held.promise; };
      if (stage === 'parser') f.native.control.worker = async task => {
        entered = true; await held.promise; return task.fn(...task.args);
      };
      if (stage === 'vault') f.native.control.beforeWrite = async () => { entered = true; await held.promise; };
      const verification = action.onVerify(manual);
      await untilEntered(() => entered);
      if (cancellation === 'hidden') f.hide();
      else f.Context.publish(105, 'Bob', () => true);
      await verification;
      assert.equal(f.login(), undefined); assert.equal(f.time.jobs.size, 0);
      held.resolve(stage === 'HTTP' ? connectReply() : undefined);
      await settleConnectFlow();
      assert.equal(await f.native.vault().load(), undefined);
      assert.equal(await f.native.vault('105').load(), undefined);
      assert.doesNotMatch(f.labels(), /信任三级/); assert.ok(f.native.closed.every(Boolean)); nativeOnly(f);
    });
  }
}

// Break: a timed-out real request retains ownership, saves an old cookie, or
// clears the replacement verification's result when it finally completes.
test('real Connect deadline settles manual verification and fences a late HTTP result after a successful retry', async t => {
  const f = await flow(t), held = connectDeferred();
  t.after(() => held.resolve(connectReply()));
  f.mount(); await settleConnectFlow(); const action = login(f);
  f.native.control.reply = () => held.promise;
  const old = action.onVerify('auth.session-token=timed-out');
  await untilEntered(() => f.native.wire.length === 1);
  f.time.fire(20000); await old;
  assert.equal(f.login().verifying, false); assert.match(f.login().verificationMessage, /超时/);
  assert.equal(await f.native.vault().load(), undefined);
  f.native.control.reply = () => connectReply();
  await f.login().onVerify(manual); await settleConnectFlow();
  held.resolve(connectReply(connectHtml('Bob'))); await settleConnectFlow();
  assert.match(f.labels(), /信任三级/);
  assert.deepEqual(JSON.parse(await f.native.vault().load()), { sessionToken: 'manual-connect' });
  assert.equal(f.native.wire.length, 2); assert.equal(f.time.jobs.size, 0); nativeOnly(f);
});

for (const state of ['cards', 'error', 'login']) {
  // Break: the real Access revocation leaves a fresh page recovery capability
  // that opens Web or reads another native session after its forum grant ends.
  test(`real Connect revocation from ${state} removes fresh recovery actions without Web or native I/O`, async t => {
    const f = await flow(t);
    if (state !== 'login') await f.native.vault().save(saved);
    if (state === 'error') f.native.control.reply = () => connectReply('', 503);
    f.mount(); await settleConnectFlow();
    if (state === 'cards') assert.match(f.labels(), /信任三级/);
    if (state === 'login') login(f);
    const requests = f.native.wire.length, dns = f.native.dnsRequests.length;
    f.Context.publish(0, '', () => false);
    const actions = f.draw().filter(n => n.name === 'Button' && typeof n.props.onClick === 'function');
    for (const action of actions) await action.props.onClick();
    await settleConnectFlow();
    assert.match(f.labels(), /请先登录论坛账号/); assert.doesNotMatch(f.labels(), /信任三级/);
    assert.equal(actions.length, 0); assert.equal(f.native.wire.length, requests);
    assert.equal(f.native.dnsRequests.length, dns); assert.equal(f.time.jobs.size, 0);
    assert.equal(f.page.data, undefined); nativeOnly(f);
    assert.equal(await f.native.vault().load(), state === 'login' ? undefined : saved,
      'ending a forum grant must not silently delete its independent Connect credential');
  });
}

// Break: a current render's action uses only route/generation and misses a
// revoked ownership predicate until the next redraw/notification.
test('real Connect recovery revalidates forum authority at click time', async t => {
  const f = await flow(t); let owns = true;
  f.Context.publish(104, 'Alice', () => owns);
  f.mount(); await settleConnectFlow();
  const click = f.button('在应用内打开网页').props.onClick;
  owns = false;
  await click(); await settleConnectFlow();
  assert.match(f.labels(), /请先登录论坛账号/); assert.equal(f.native.wire.length, 0);
  assert.equal(f.native.dnsRequests.length, 0); assert.equal(f.time.jobs.size, 0); nativeOnly(f);
});

// Break: UI policy bypasses the real DNS wire validator, allowing an invalid
// DoH response to start authenticated HTTPS in SECURE_ONLY mode.
test('real Connect strict malformed DNS remains native and cannot dispatch an authenticated request', async t => {
  const f = await flow(t); await f.native.vault().save(saved);
  f.native.control.dnsReply = () => ({ responseCode: 200,
    header: { 'content-type': 'application/dns-message' }, cookies: '', resultType: 2,
    result: Uint8Array.from([0, 0, 0x81]).buffer });
  f.mount(); await settleConnectFlow();
  assert.equal(f.native.dnsRequests.length, 2); assert.equal(f.native.wire.length, 0);
  assert.ok(f.native.dnsRequests.every(request => request.destroyed && request.destroyCount === 1));
  assert.doesNotMatch(f.labels(), /信任三级/); assert.ok(f.button('重试'));
  assert.equal(await f.native.vault().load(), saved); nativeOnly(f);
});

for (const failure of ['rejected resolver', 'empty answers', 'malformed packet']) {
  test(`Connect ${failure} shows native DoH recovery, returns to the same cards and avoids login`, async t => {
    const f = await flow(t); await f.native.vault().save(saved);
    const reply = f.native.control.dnsReply;
    if (failure === 'malformed packet') f.native.control.dnsReply = () => ({ responseCode: 200,
      header: { 'content-type': 'application/dns-message' }, result: new ArrayBuffer(1), resultType: 2 });
    else f.native.control.resolve = async () => {
      if (failure === 'rejected resolver') throw new Error('resolver-internal');
      return [];
    };
    f.mount(); await settleConnectFlow();
    assert.match(f.labels(), /域名解析失败/); assert.match(f.labels(), /检查.*DoH 设置/);
    assert.doesNotMatch(f.labels(), /尚未建立|失效|resolver-internal|saved-connect/);
    assert.equal(f.native.wire.length, 0); assert.equal(await f.native.vault().load(), saved);
    nativeOnly(f); const settings = f.button('DoH 设置').props.onClick;
    settings(); f.hide(); settings();
    f.native.control.dnsReply = reply; f.native.control.resolve = async () => ['192.0.2.42'];
    f.show(); await settleConnectFlow(); settings();
    assert.equal(f.events.filter(e => e === 'settings').length, 1);
    assert.match(f.labels(), /信任三级/); assert.doesNotMatch(f.labels(), /解析失败/);
    assert.equal(f.native.wire.length, 1); assert.equal(f.native.wire[0].method, 'GET'); nativeOnly(f);
  });
}

test('Connect manual validation can diagnose DoH without persisting the candidate or re-opening login on resume', async t => {
  const f = await flow(t); await f.native.vault().save(saved);
  f.native.control.reply = () => connectReply('', 503);
  f.mount(); await settleConnectFlow(); assert.doesNotMatch(f.labels(), /域名解析失败|检查.*DoH/);
  const action = login(f);
  // Simulate a network change: the preceding HTTP 503 still had a valid cached DNS answer.
  f.native.invalidateDns();
  f.native.control.resolve = async () => [];
  await action.onVerify(manual); await settleConnectFlow();
  assert.match(f.login().verificationMessage, /域名解析失败.*DoH 设置/);
  assert.equal(f.login().verificationDnsError, true);
  assert.equal(f.native.wire.length, 1); assert.equal(await f.native.vault().load(), saved);
  action.onOpenDoh(); f.hide(); action.onOpenDoh();
  f.native.control.resolve = async () => ['192.0.2.42']; f.native.control.reply = () => connectReply();
  f.show(); await settleConnectFlow(); await action.onVerify(manual);
  assert.equal(f.native.wire.length, 2); assert.equal(f.events.filter(e => e === 'settings').length, 1);
  assert.equal(await f.native.vault().load(), saved); assert.match(f.labels(), /信任三级/); nativeOnly(f);
});
