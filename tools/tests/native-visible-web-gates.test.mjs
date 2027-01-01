import assert from 'node:assert/strict';
import test from 'node:test';
import { entries, fixture, effects, settle, requestError } from './helpers/native-visible-web-gates.mjs';

const expiry = '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
const deletions = [
  ['delete', 'https://linux.do/', '_t' + expiry, false, true],
  ['delete', 'https://linux.do/', '_forum_session' + expiry, false, true]
];
const noCookieOrNavigation = s => {
  for (const kind of ['accept', 'third-party-read', 'third-party', 'delete', 'read', 'save-sync',
    'save-async', 'clear', 'load', 'refresh', 'mount', 'script', 'system-browser']) {
    assert.equal(effects(s, kind).length, 0, `no ${kind} before engine/DoH succeeds`);
  }
};
const text = s => { s.render(); return s.f.nodes.filter(node => node.name === 'Text').map(node => node.args[0]).join('\n'); };

// A dead renderer need not emit a network error or page end. The native screen
// must own recovery; neither a stale callback nor the SDK may trigger a retry.
for (const entry of entries) {
  test(`${entry}: renderer exit retires the document until a gated manual retry`, async () => {
    const s = fixture(entry); s.page.aboutToAppear(); const old = s.render(); await settle();
    if (entry === 'cf') {
      old.props.onErrorReceive(requestError('https://challenges.cloudflare.com/widget', -118, false));
      assert.equal(s.timeouts.size, 1);
    }
    const retired = [...s.intervals.values(), ...s.timeouts.values()];
    old.props.onRenderExited?.({ renderExitReason: 2 });
    assert.equal(s.render(), undefined, 'never leave a dead Web surface mounted');
    assert.match(text(s), /网页.*(?:中断|退出|停止|关闭).*重试/);
    assert.equal(s.config.thirdParty, true);
    assert.deepEqual([s.intervals.size, s.timeouts.size], [0, 0]);
    if (entry === 'login') assert.equal(effects(s, 'window-off').length, 1);
    if (entry === 'cf') assert.equal(effects(s, 'dns').at(-1)[1], 2);
    const beforeRetry = s.events.length;
    old.props.onPageEnd({ url: 'https://linux.do/latest' });
    old.props.onRenderExited({ renderExitReason: 3 });
    for (const tick of retired) tick();
    await settle(); assert.deepEqual(s.events.slice(beforeRetry), []);
    s.errors.dns = true; s.retry(); assert.equal(s.render(), undefined);
    assert.equal(s.config.thirdParty, true);
    s.errors.dns = false; s.retry(); const current = s.render(); await settle();
    assert.equal(current.args[0].src, old.args[0].src);
    assert.equal(s.config.thirdParty, false);
    const afterRetry = s.events.length;
    old.props.onRenderExited({ renderExitReason: 0 });
    for (const tick of retired) tick();
    await settle(); assert.deepEqual(s.events.slice(afterRetry), []);
    assert.ok(s.render());
    current.props.onRenderExited({ renderExitReason: 1 });
    assert.equal(s.render(), undefined);
    const retry = s.button(/重试/).props.onClick;
    s.page.aboutToDisappear(); const afterClose = s.events.length;
    retry(); await settle(); assert.equal(s.render(), undefined);
    assert.equal(s.events.length, afterClose);
    assert.deepEqual([s.intervals.size, s.timeouts.size], [0, 0]);
    assert.deepEqual(s.events.filter(([kind]) => ['verify', 'resolved', 'login-success', 'refresh', 'load',
      'system-browser', 'preference-write'].includes(kind)), []);
  });
}

test('login cleanup still reaches the retry screen after a detached window rejects listener removal', async () => {
  const s = fixture('login'); s.page.aboutToAppear(); const web = s.render(); await settle();
  s.win.off = () => { throw Error('detached-window-detail'); };
  web.props.onRenderExited?.({ renderExitReason: 3 });
  assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
  assert.equal(s.intervals.size, 0); assert.ok(s.button('重试'));
  s.retry(); await settle(); assert.ok(s.render());
  assert.equal(effects(s, 'window-on').length, 2);
  s.page.aboutToDisappear(); assert.doesNotMatch(s.logs.join('\n'), /detached-window-detail/);
});

for (const entry of ['credit', 'connect']) {
  test(`${entry}: remount cannot inherit a redirect host or completed progress`, () => {
    const s = fixture(entry); s.page.aboutToAppear(); const web = s.render();
    web.props.onPageBegin({ url: 'https://previous.example.test/oauth' }); web.props.onPageEnd();
    assert.match(text(s), /previous\.example\.test/);
    failAndRemount(s);
    assert.ok(text(s).includes(`当前网页：${entry}.linux.do`));
    assert.equal(s.f.nodes.find(n => n.name === 'Progress')?.args[0].value, 0);
    s.page.aboutToDisappear();
  });

  test(`${entry}: delayed account check click cannot operate on the replacement document`, async () => {
    const s = fixture(entry); s.page.aboutToAppear();
    const retired = s.button(/我已完成登录/).props.onClick;
    failAndRemount(s);
    await retired(); await settle(); assert.equal(effects(s, 'verify').length, 0);
    await s.button(/我已完成登录/).props.onClick(); await settle();
    assert.equal(effects(s, 'verify').length, 1); s.page.aboutToDisappear();
  });
}

// Breaks caught: direct page initialization, ungated Web branches or navigation,
// fail-open strict DNS, treating LoginGate/cache as authority, value-probed scrub,
// missing either deletion, and retries/teardown losing the privacy lease.
for (const entry of entries) {
  test(`${entry}: construction and native grant publication/revocation do no Web work`, () => {
    const s = fixture(entry); const revoke = s.publish(); revoke();
    assert.equal(effects(s, 'engine').length, 0); noCookieOrNavigation(s);
  });

  for (const failure of ['engine', 'dns', 'store']) {
    test(`${entry}: ${failure} failure blocks Web/cookies/timers; explicit retry sets up before mount`, () => {
      const s = fixture(entry); s.errors[failure] = true;
      assert.doesNotThrow(() => s.page.aboutToAppear());
      assert.equal(s.render(), undefined, 'failed setup must not construct Web');
      noCookieOrNavigation(s);
      assert.equal(s.intervals.size, 0); assert.equal(s.timeouts.size, 0);
      assert.match(text(s), /失败|未能|无法/);
      assert.ok(s.button(/重试/), 'retry UX');
      s.errors[failure] = false; s.retry();
      assert.ok(s.render());
      const dns = s.events.findLastIndex(event => event[0] === 'dns');
      assert.ok(dns >= 0 && s.events.findIndex(event => event[0] === 'mount') > dns);
      assert.deepEqual(effects(s, 'delete'), deletions);
      assert.equal(effects(s, 'system-browser').length, 0);
      s.page.aboutToDisappear();
    });
  }

  test(`${entry}: no verified grant scrubs BOTH fixed HttpOnly cookies before first mount without reading values`, () => {
    const s = fixture(entry);
    s.f.context.LoginGate.setLoggedIn(true); // real persisted mirror is explicitly NOT authority
    s.storage.set('currentUser', { id: 104, username: 'cached-alice' });
    s.store.set('native_web_session_initialized', true);
    s.errors.cookieRead = true;
    s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
    assert.deepEqual(effects(s, 'delete'), deletions);
    const firstDelete = s.events.findIndex(event => event[0] === 'delete');
    const lastDelete = s.events.findLastIndex(event => event[0] === 'delete');
    assert.ok(firstDelete > s.events.findIndex(event => event[0] === 'dns'));
    assert.ok(lastDelete < s.events.findIndex(event => event[0] === 'mount'));
    const read = s.events.findIndex(event => event[0] === 'read');
    assert.ok(read === -1 || read > lastDelete, 'never probe before deciding to delete');
    assert.equal(web.props.fileAccess, false); assert.equal(web.props.mixedMode, 1);
    if (entry !== 'login') assert.equal(web.props.javaScriptProxy, undefined);
    web.props.onControllerAttached?.();
    assert.equal(effects(s, 'user-agent').length, 0, 'use the engine UA, not a forged browser');
    assert.equal(s.jar.has('cf_clearance'), true); assert.equal(s.jar.get('preference'), 'keep');
    assert.doesNotMatch(s.logs.join('\n'), /old-http-only|verified=true|private-sdk-detail/);
    s.page.aboutToDisappear();
  });

  for (const mode of ['off', 'auto', 'secure_only']) {
    test(`${entry}: preserves saved ${mode} DNS mode and does not write preferences`, () => {
      const s = fixture(entry);
      s.store.set('doh_enabled', mode !== 'off'); s.store.set('doh_mode', mode === 'off' ? 'secure_only' : mode);
      s.publish(); const before = [...s.store]; s.page.aboutToAppear(); assert.ok(s.render());
      assert.ok(effects(s, 'dns').length > 0, 'saved DNS policy must be applied before visible Web');
      const expected = entry === 'cf' && mode === 'secure_only' ? 1 : { off: 0, auto: 1, secure_only: 2 }[mode];
      assert.equal(effects(s, 'dns').at(-1)[1], expected);
      assert.deepEqual([...s.store], before); assert.equal(effects(s, 'preference-write').length, 0);
      s.page.aboutToDisappear();
    });
  }

  test(`${entry}: a verified native grant preserves shared SSO; expired grant cannot`, () => {
    for (const expired of [false, true]) {
      const s = fixture(entry); let owns = true; s.publish(104, 'alice', () => owns); owns = !expired;
      s.page.aboutToAppear(); assert.ok(s.render());
      assert.deepEqual(effects(s, 'delete'), expired ? deletions : []);
      assert.equal(s.jar.has('_t'), !expired); s.page.aboutToDisappear();
    }
  });

  test(`${entry}: privacy setup failure blocks mount and scrub; retry owns exactly one restriction`, () => {
    const s = fixture(entry); s.errors.restrict = true;
    s.page.aboutToAppear(); assert.equal(s.render(), undefined);
    assert.deepEqual(effects(s, 'delete'), []); assert.equal(s.intervals.size, 0);
    assert.ok(s.button(/重试/)); s.errors.restrict = false; s.retry(); assert.ok(s.render());
    assert.deepEqual(effects(s, 'delete'), deletions); assert.equal(s.config.thirdParty, false);
    s.page.aboutToDisappear(); s.page.aboutToDisappear(); assert.equal(s.config.thirdParty, true);
  });

  test(`${entry}: failed setup retry on a mounted page unmounts and releases, without late cookie work`, async () => {
    const s = fixture(entry); s.page.aboutToAppear(); const web = s.render(); await settle();
    const cookies = effects(s, 'delete').length;
    assert.equal(typeof s.page.prepareWeb, 'function', 'explicit preparation can be retried safely');
    s.errors.dns = true; s.page.prepareWeb();
    assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
    assert.equal(s.intervals.size, 0); assert.equal(s.timeouts.size, 0);
    const after = s.events.length;
    web.props.onPageEnd?.({ url: 'https://linux.do/' }); await settle();
    assert.equal(s.events.length, after); assert.equal(effects(s, 'delete').length, cookies);
    s.errors.dns = false; s.retry(); assert.ok(s.render()); s.page.aboutToDisappear();
    assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true, false, true]);
  });

  test(`${entry}: repeated preparation in one mounted entry does not scrub a newly established Web login`, () => {
    const s = fixture(entry); s.page.aboutToAppear(); assert.ok(s.render());
    assert.equal(typeof s.page.prepareWeb, 'function', 'preparation is owned by the visible entry');
    s.jar.set('_t', 'new-web-login'); s.page.prepareWeb(); assert.ok(s.render());
    assert.deepEqual(effects(s, 'delete'), deletions); assert.equal(s.jar.get('_t'), 'new-web-login');
    s.page.aboutToDisappear();
  });

  test(`${entry}: expiration notification publishing a replacement grant cannot scrub the new login`, () => {
    const s = fixture(entry); let owns = true; s.publish(104, 'alice', () => owns); owns = false;
    let replaced = false;
    s.f.context.NativeAccountContext.subscribe(() => {
      if (!replaced) { replaced = true; s.publish(105, 'bob'); s.jar.set('_t', 'replacement-token'); }
    });
    s.page.aboutToAppear(); assert.ok(s.render());
    assert.equal(replaced, true); assert.equal(s.f.context.NativeAccountContext.get().accountId, '105');
    assert.deepEqual(effects(s, 'delete'), []); assert.equal(s.jar.get('_t'), 'replacement-token');
    s.page.aboutToDisappear();
  });

  for (const name of ['_t', '_forum_session']) {
    test(`${entry}: rejected ${name} delete still issues both commands, blocks mount, releases and retries`, () => {
      const s = fixture(entry); s.errors.deleteName = name;
      s.page.aboutToAppear(); assert.equal(s.render(), undefined);
      assert.deepEqual(effects(s, 'delete'), deletions);
      assert.match(text(s), /失败|未能|无法/);
      assert.equal(s.config.thirdParty, true, 'failed attempt releases its cookie restriction');
      assert.equal(s.intervals.size, 0);
      assert.doesNotMatch(text(s) + s.logs.join('\n'), /private-sdk-detail/);
      s.errors.deleteName = ''; s.retry(); assert.ok(s.render());
      assert.deepEqual(effects(s, 'delete'), [...deletions, ...deletions]);
      s.page.aboutToDisappear(); s.page.aboutToDisappear();
      assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true, false, true]);
    });
  }

  test(`${entry}: late callbacks and teardown cannot clear or navigate a replacement shared login`, async () => {
    const s = fixture(entry); s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
    s.publish(105, 'bob'); s.jar.set('_t', 'replacement-token'); s.jar.set('_forum_session', 'replacement-session');
    if (entry === 'cf') web.props.onErrorReceive(requestError('https://challenges.cloudflare.com/widget', -118, false));
    await settle(); s.page.aboutToDisappear(); s.page.aboutToDisappear(); await settle();
    const after = s.events.length;
    web.props.onPageEnd?.({ url: 'https://linux.do/' });
    web.props.onPageBegin?.({ url: 'https://linux.do/login' });
    s.runTimeouts(); for (const callback of s.intervals.values()) callback(); await settle();
    assert.equal(s.render(), undefined, 'teardown unmounts Web');
    assert.deepEqual(s.events.slice(after), [], 'saved callbacks cannot use a closed Web');
    assert.deepEqual(effects(s, 'delete'), deletions);
    assert.equal(s.jar.get('_t'), 'replacement-token'); assert.equal(s.jar.get('_forum_session'), 'replacement-session');
    assert.equal(s.intervals.size, 0); assert.equal(s.config.thirdParty, true);
    assert.equal(effects(s, 'stop').length, 1);
  });
}

// Break: deletion logs/readbacks are used as evidence of absence, or the gate is
// accidentally made async, allowing an old entry to erase a replacement login.
test('SDK deletion success is command acceptance only; no readback is needed or claimed', () => {
  const s = fixture('credit'); s.config.ignoreDeletion = true; s.errors.cookieRead = true;
  assert.equal(s.f.context.WebSessionManager.deleteCookie('https://linux.do/', '_t'), true);
  assert.equal(effects(s, 'read').length, 0);
  assert.equal(s.jar.has('_t'), true, 'the test deliberately models SDK acceptance without jar deletion');
  assert.doesNotMatch(s.logs.join('\n'), /verified=true|readBack=|old-http-only/);
  s.page.aboutToAppear(); assert.ok(s.render());
});

test('failed synchronous persistence blocks the shared entry and still attempts both cookies', () => {
  const s = fixture('credit'); s.errors.cookieSave = true;
  s.page.aboutToAppear(); assert.equal(s.render(), undefined);
  assert.deepEqual(effects(s, 'delete'), deletions); assert.equal(s.config.thirdParty, true);
  s.errors.cookieSave = false; s.retry(); assert.ok(s.render());
});

test('unsettled reentrant expired grants fail boundedly without deleting shared cookies', () => {
  const s = fixture('web'); let owns = true; s.publish(104, 'alice', () => owns); owns = false;
  let publications = 0, notifying = false;
  s.f.context.NativeAccountContext.subscribe(() => {
    if (notifying) return;
    notifying = true; let current = true; publications++;
    s.publish(105, 'bob', () => current); current = false; notifying = false;
  });
  s.page.aboutToAppear(); assert.equal(s.render(), undefined);
  assert.ok(publications > 0 && publications <= 4, 'account churn cannot spin the visible gate');
  assert.deepEqual(effects(s, 'delete'), []); assert.equal(s.config.thirdParty, true);
});

for (const failure of [false, true]) test(`incognito entry never mutates the shared jar (private setup failure=${failure})`, () => {
  const s = fixture('web', { url: 'https://example.test/' }); const before = [...s.jar];
  s.errors.private = failure; s.page.aboutToAppear();
  if (failure) {
    assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
    s.errors.private = false; s.retry();
  }
  const web = s.render(); assert.ok(web); assert.equal(web.args[0].incognitoMode, true);
  s.page.aboutToDisappear(); s.page.aboutToDisappear();
  assert.deepEqual([...s.jar], before); assert.deepEqual(effects(s, 'delete'), []);
  assert.ok(effects(s, 'clear').length >= 2); assert.ok(effects(s, 'clear').every(event => event[1] === true));
  assert.ok(effects(s, 'clear-storage').every(event => event[1] === true));
  assert.equal(s.config.thirdParty, true);
});

test('two visible pages share a balanced third-party restriction lease', () => {
  const s = fixture('login'); s.publish(); const other = s.create('cf');
  s.page.aboutToAppear(); other.aboutToAppear(); assert.ok(s.render()); assert.ok(s.render(other));
  s.page.aboutToDisappear(); assert.equal(s.config.thirdParty, false);
  other.aboutToDisappear(); other.aboutToDisappear(); assert.equal(s.config.thirdParty, true);
  assert.deepEqual(effects(s, 'third-party').map(event => event[1]), [false, true]);
});

test('late Login keyboard-window resolution cannot install a listener after teardown', async () => {
  const s = fixture('login'); const wait = Promise.withResolvers(); s.config.windowGate = wait.promise;
  s.page.aboutToAppear(); s.page.aboutToDisappear(); wait.resolve(s.win); await settle();
  assert.equal(effects(s, 'window-on').length, 0);
});

test('Login success retains the triggering attempt and callback across asynchronous cookie persistence', async () => {
  const s = fixture('login'); s.page.loginAttempt = 7; s.page.aboutToAppear();
  const wait = Promise.withResolvers(); s.config.saveGate = wait.promise;
  const pending = s.page.signalLoginSuccess('pageEnd'); await settle();
  s.page.loginAttempt = 8; s.page.onLoginSuccess = () => s.events.push(['wrong-login']);
  s.page.aboutToDisappear(); wait.resolve(); await pending;
  assert.deepEqual(effects(s, 'login-success'), [['login-success', 7]]);
  assert.equal(effects(s, 'wrong-login').length, 0);
});

for (const entry of ['credit', 'connect']) test(`${entry}: explicit verify ownership stays single-flight and cannot revive after target change`, async () => {
  const s = fixture(entry); s.publish(); s.page.aboutToAppear(); const web = s.render();
  const wait = Promise.withResolvers(); s.page.onVerify = header => { s.events.push(['verify', header]); return wait.promise; };
  const pending = s.page.verify(); await s.page.verify();
  assert.deepEqual(effects(s, 'verify'), [['verify', `${entry}-session=manual`]]);
  s.page.target = entry === 'credit' ? 'connect' : 'credit'; s.page.onTargetChanged();
  const before = s.events.length; wait.reject(Error('private-owner-detail')); await pending; await s.page.verify();
  web.props.onPageEnd(); assert.equal(s.render(), undefined); assert.equal(s.events.length, before);
  s.page.target = entry; s.page.onTargetChanged(); s.page.prepareWeb(); assert.equal(s.render(), undefined);
});

test('generic Web hidden/shown lifecycle releases once and gates a new visible shared mount', () => {
  let hidden, shown;
  const s = fixture('web', { onHiddenReady: handler => { hidden = handler; },
    onShownReady: handler => { shown = handler; } });
  s.publish(); s.page.aboutToAppear(); const web = s.render(); assert.ok(web);
  hidden(); hidden(); assert.equal(s.render(), undefined); assert.equal(s.config.thirdParty, true);
  assert.equal(effects(s, 'stop').length, 1);
  const after = s.events.length; web.props.onPageEnd(); assert.equal(s.events.length, after);
  assert.equal(typeof shown, 'function', 'covered in-app destinations can resume visibly');
  shown(); assert.ok(s.render()); assert.equal(s.config.thirdParty, false);
  s.page.aboutToDisappear(); assert.equal(effects(s, 'stop').length, 2);
  const disposed = s.events.length;
  shown(); s.page.prepareWeb(); assert.equal(s.render(), undefined);
  assert.equal(s.events.length, disposed, 'saved shown/retry hooks cannot revive a disposed destination');
});

test('generic Web keeps the failed main-frame address on retry and ignores subresource failures', () => {
  const s = fixture('web'); s.publish(); s.page.aboutToAppear(); const web = s.render();
  const subresource = requestError('https://cdn.example.test/script'); subresource.request.isMainFrame = () => false;
  web.props.onErrorReceive(subresource); assert.equal(s.page.hasError, false);
  const failed = 'https://linux.do/t/second?view=1'; web.props.onErrorReceive(requestError(failed));
  s.page.reload(); assert.deepEqual(effects(s, 'load').at(-1), ['load', failed]);
  assert.deepEqual(effects(s, 'delete'), []); s.page.aboutToDisappear();
});

test('generic Web scoped automatic DNS retry cannot overwrite a newer saved owner', () => {
  const s = fixture('web', { url: 'https://example.test/' }); s.page.aboutToAppear();
  const web = s.render(), failed = 'https://hb.unsnow.org/packet';
  web.props.onErrorReceive(requestError(failed, -105)); assert.equal(s.page.canTryAutomaticDns, true);
  s.page.tryAutomaticDns(); assert.deepEqual(effects(s, 'load').at(-1), ['load', failed]);
  assert.deepEqual(effects(s, 'dns').map(event => event[1]), [2, 1]);
  s.store.set('doh_enabled', false); s.f.context.DohManager.applyActive({}); s.page.aboutToDisappear();
  assert.deepEqual(effects(s, 'dns').map(event => event[1]), [2, 1, 0]);
  assert.equal(effects(s, 'preference-write').length, 0); assert.equal(s.config.thirdParty, true);
});


// fix1 break: retired Web handlers/timer closures read replacement booleans instead
// of their immutable owner. Current callbacks must still work after the same retry.
function failAndRemount(s) {
  s.errors.dns = true; s.page.prepareWeb();
  assert.equal(s.render(), undefined, 'ensure failure retires the first mount');
  s.errors.dns = false; s.retry();
  const current = s.render(); assert.ok(current, 'retry creates a replacement Web');
  return current;
}
const popup = (s, address) => ({ targetUrl: address,
  handler: { setWebController: value => s.events.push(['popup-controller', value]) } });
const challengeHttp = (s, status = 404) => ({
  request: { getRequestUrl: () => s.f.context.AppConstants.CHALLENGE_URL, isMainFrame: () => true },
  response: { getResponseCode: () => status, getResponseHeader: () => [] }
});

test('fix1 Login: retired pageEnd cannot save or succeed after ensure failure/retry; current owner can', async () => {
  const s = fixture('login'); s.publish(); s.page.loginAttempt = 7;
  s.page.aboutToAppear(); const old = s.render(); await settle();
  const current = failAndRemount(s); await settle();
  s.config.readable = true; s.jar.set('_t', 'fresh-login-cookie');
  const before = s.events.length;
  old.props.onPageEnd({ url: 'https://linux.do/latest' }); await settle();
  assert.deepEqual(s.events.slice(before), [], 'retired pageEnd must neither save nor deliver success');
  current.props.onPageEnd({ url: 'https://linux.do/latest' }); await settle();
  assert.deepEqual(effects(s, 'login-success'), [['login-success', 7]]);
  assert.equal(effects(s, 'save-async').length, 2, 'current pageEnd and its success flow both persist');
  s.page.aboutToDisappear();
});

test('fix1 generic: retired popup/navigation/state callbacks stay inert after hidden/shown; current popup works', async () => {
  let hidden, shown;
  const s = fixture('web', { onHiddenReady: fn => { hidden = fn; }, onShownReady: fn => { shown = fn; } });
  s.publish(); s.page.aboutToAppear(); const old = s.render();
  hidden(); assert.equal(s.render(), undefined); shown(); const current = s.render(); assert.ok(current);
  const before = s.events.length, address = s.page.currentAddress, title = s.page.displayTitle;
  old.props.onWindowNew(popup(s, 'https://linux.do/t/stale-popup'));
  old.props.onNavigationEntryCommitted({ isMainFrame: true, url: 'https://example.test/stale' });
  old.props.onTitleReceive({ title: 'retired title' }); old.props.onProgressChange({ newProgress: 99 });
  old.props.onPageBegin({ url: 'https://example.test/stale' }); old.props.onPageEnd();
  old.props.onErrorReceive(requestError('https://example.test/stale')); await settle();
  assert.deepEqual(s.events.slice(before), [], 'retired callbacks must not touch the replacement SDK');
  assert.equal(s.page.currentAddress, address); assert.equal(s.page.displayTitle, title);
  assert.equal(s.page.progress, 0); assert.equal(s.page.hasError, false);
  assert.equal(old.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://linux.do/' }), true);
  assert.equal(old.props.onLoadIntercept({ data: { isMainFrame: () => true,
    getRequestUrl: () => 'https://linux.do/' } }), true);
  current.props.onWindowNew(popup(s, 'https://linux.do/t/current-popup'));
  assert.deepEqual(effects(s, 'load'), [['load', 'https://linux.do/t/current-popup']]);
  current.props.onTitleReceive({ title: 'current title' }); assert.equal(s.page.displayTitle, 'current title');
  s.page.aboutToDisappear();
});

test('fix1 Cf: retired events cannot save/resolve/retry replacement; current challenge completion works', async () => {
  const s = fixture('cf'); s.publish(); s.page.aboutToAppear(); const old = s.render();
  const current = failAndRemount(s); const before = s.events.length, logs = s.logs.length;
  old.props.onPageBegin({ url: 'https://linux.do/' });
  old.props.onResourceLoad({ url: 'https://challenges.cloudflare.com/widget' });
  old.props.onErrorReceive(requestError('https://challenges.cloudflare.com/widget', -118, false));
  old.props.onPageEnd({ url: 'https://linux.do/' }); old.props.onHttpErrorReceive(challengeHttp(s)); await settle();
  assert.deepEqual(s.events.slice(before), [], 'retired Cf events must not read/save/resolve');
  assert.equal(s.logs.length, logs); assert.equal(s.timeouts.size, 0); assert.equal(s.page.sawChallengeWidget, false);
  current.props.onResourceLoad({ url: 'https://challenges.cloudflare.com/widget' });
  current.props.onHttpErrorReceive(challengeHttp(s)); await settle();
  assert.deepEqual(effects(s, 'resolved'), [], 'current source response only marks a candidate');
  assert.equal(s.page.pagePassed, true);
  await s.page.confirmVerification();
  assert.deepEqual(JSON.parse(JSON.stringify(effects(s, 'resolved'))), [['resolved', {
    siteEpoch: 0, networkEpoch: 0, value: 'existing-clearance', userAgent: 'ArkWeb/actual-engine-agent'
  }]]);
  assert.equal(effects(s, 'save-async').length, 0, 'source completion and confirmation do not persist cookies');
  s.page.aboutToDisappear();
});

test('fix1 Cf: retained cleared interval and reload timeout cannot affect a retry mount', async () => {
  const s = fixture('cf'); s.publish(); s.page.aboutToAppear(); const old = s.render();
  old.props.onErrorReceive(requestError('https://challenges.cloudflare.com/widget', -118, false));
  const retired = [...s.intervals.values(), ...s.timeouts.values()]; assert.equal(retired.length, 2);
  const current = failAndRemount(s);
  s.jar.set('cf_clearance', 'replacement-clearance'); const before = s.events.length;
  for (const callback of retired) callback(); await settle();
  assert.deepEqual(s.events.slice(before), [], 'retired queued timer jobs cannot read/refresh/resolve');
  current.props.onErrorReceive(requestError('https://challenges.cloudflare.com/widget', -118, false));
  s.runTimeouts(); assert.equal(effects(s, 'refresh').length, 1, 'current timeout still works');
  for (const callback of [...s.intervals.values()]) callback(); await settle();
  assert.equal(effects(s, 'resolved').length, 0, 'current interval only marks changed clearance as a candidate');
  assert.equal(s.page.pagePassed, true);
  await s.page.confirmVerification();
  assert.equal(effects(s, 'resolved').length, 1, 'explicit confirmation resolves the current candidate');
  s.page.aboutToDisappear();
});

test('fix1 Login: the only retained poll watches login and cannot read/save/succeed on the retry owner', async () => {
  const s = fixture('login'); s.publish(); s.page.aboutToAppear(); const old = s.render();
  old.props.onHttpErrorReceive({ request: { getRequestUrl: () => s.f.context.AppConstants.LOGIN_URL },
    response: { getResponseCode: () => 403 } });
  const retired = [...s.intervals.values()]; assert.equal(retired.length, 1, 'no clearance-driven page reload');
  failAndRemount(s); await settle(); s.config.readable = true;
  const before = s.events.length;
  for (const callback of retired) callback(); await settle();
  assert.deepEqual(s.events.slice(before), [], 'retired polls cannot consume replacement cookies or stop its polls');
  for (const callback of [...s.intervals.values()]) callback(); await settle();
  assert.equal(effects(s, 'login-success').length, 1, 'current login poll remains functional');
  s.page.aboutToDisappear();
});

test('fix1 Login: retired keyboard listener and JS proxy cannot act on a retry mount', async () => {
  const s = fixture('login'); s.publish(); s.page.aboutToAppear(); const old = s.render(); await settle();
  const oldListener = effects(s, 'window-on').at(-1)[2];
  const current = failAndRemount(s); await settle(); const before = s.events.length;
  const keyboard = { type: 1, area: { bottomRect: { height: 200 } } };
  oldListener(keyboard); old.props.javaScriptProxy.object.dismissKeyboard('old'); await settle();
  assert.deepEqual(s.events.slice(before), [], 'retired OS/JS callbacks cannot inject or dismiss input');
  effects(s, 'window-on').at(-1)[2](keyboard);
  current.props.javaScriptProxy.object.dismissKeyboard('current'); await settle();
  assert.equal(effects(s, 'script').length, 1); assert.equal(effects(s, 'dismiss-keyboard').length, 1);
  s.page.aboutToDisappear();
});

for (const entry of ['credit', 'connect']) {
  test(`fix1 ${entry}: retired Web events cannot navigate or change retry state; current owner works`, () => {
    const s = fixture(entry); s.publish(); s.page.aboutToAppear(); const old = s.render();
    const current = failAndRemount(s); const before = s.events.length;
    const host = s.page.addressHost, progress = s.page.progress;
    old.props.onWindowNew(popup(s, 'https://example.test/retired'));
    old.props.onProgressChange({ newProgress: 99 }); old.props.onPageBegin({ url: 'https://example.test/retired' });
    old.props.onPageEnd(); old.props.onErrorReceive(requestError('https://example.test/retired'));
    assert.deepEqual(s.events.slice(before), [], 'retired events cannot navigate the replacement');
    assert.equal(s.page.addressHost, host); assert.equal(s.page.progress, progress); assert.equal(s.page.errorMessage, '');
    assert.equal(old.props.onOverrideUrlLoading({ getRequestUrl: () => 'https://linux.do/' }), true);
    assert.equal(old.props.onLoadIntercept({ data: { isMainFrame: () => true,
      getRequestUrl: () => 'https://linux.do/' } }), true);
    current.props.onWindowNew(popup(s, 'https://example.test/current'));
    current.props.onProgressChange({ newProgress: 42 });
    assert.deepEqual(effects(s, 'load'), [['load', 'https://example.test/current']]);
    assert.equal(s.page.progress, 42); assert.equal(effects(s, 'verify').length, 0); s.page.aboutToDisappear();
  });

  for (const rejected of [false, true]) test(`fix1 ${entry}: old verify ${rejected ? 'rejection' : 'settlement'} cannot unlock/change a replacement attempt`, async () => {
    const s = fixture(entry); s.publish(); s.page.aboutToAppear(); assert.ok(s.render());
    const old = Promise.withResolvers(), current = Promise.withResolvers(); let calls = 0;
    s.page.onVerify = header => { s.events.push(['verify', header]); return ++calls === 1 ? old.promise : current.promise; };
    const first = s.page.verify(); failAndRemount(s);
    const second = s.page.verify();
    assert.equal(calls, 2, 'a new mount owns its own manual verification slot');
    if (rejected) old.reject(Error('retired-verify-detail')); else old.resolve();
    await first; await settle();
    assert.equal(s.page.errorMessage, '', 'retired continuation must not publish replacement errors');
    assert.equal(s.page.attemptPending, true, 'retired finally must not unlock current single-flight');
    await s.page.verify(); assert.equal(calls, 2);
    current.reject(Error('current failure')); await second;
    assert.match(s.page.errorMessage, /账号验证未能完成/); assert.equal(s.page.attemptPending, false);
    s.page.aboutToDisappear();
  });
}

test('fix1 Login: valid event already persisting still delivers its original attempt/callback across remount', async () => {
  const s = fixture('login'); s.publish(); s.page.loginAttempt = 7; s.page.aboutToAppear(); const old = s.render();
  s.config.readable = true; s.jar.set('_t', 'fresh-login-cookie');
  const wait = Promise.withResolvers(); s.config.saveGate = wait.promise;
  old.props.onPageEnd({ url: 'https://linux.do/latest' }); await settle();
  failAndRemount(s); s.page.loginAttempt = 8; s.page.onLoginSuccess = () => s.events.push(['replacement-login']);
  s.page.aboutToDisappear(); wait.resolve(); await settle();
  assert.deepEqual(effects(s, 'login-success'), [['login-success', 7]]);
  assert.deepEqual(effects(s, 'replacement-login'), []);
});


test('visible verification coalesces failed image loads and never refreshes over manual progress', () => {
  const s = fixture('cf'); s.page.aboutToAppear(); const web = s.render();
  const url = 'https://challenges.cloudflare.com/images/question.png';
  assert.equal(web.props.onlineImageAccess, true); assert.equal(web.props.imageAccess, true);
  for (let n = 0; n < 8; n++) web.props.onErrorReceive(requestError(url, -118, false));
  assert.equal(s.timeouts.size, 1, 'one outstanding refresh at most');
  const queued = [...s.timeouts.values()][0]; s.button('手动刷新').props.onClick();
  assert.equal(s.timeouts.size, 0); queued(); assert.equal(effects(s, 'refresh').length, 1);
  web.props.onResourceLoad({ url }); web.props.onErrorReceive(requestError(url, -118, false));
  assert.equal(s.timeouts.size, 0); assert.ok(s.button('手动刷新'));
  web.props.onHttpErrorReceive({ request: { getRequestUrl: () => url, isMainFrame: () => false },
    response: { getResponseCode: () => 503, getResponseHeader: () => [] } });
  assert.ok(s.button('手动刷新'), 'a failed image response is not a recovered image');
  s.page.aboutToDisappear();
});

test('closing visible verification immediately releases temporary DNS before the sheet animation ends', () => {
  const s = fixture('cf'); s.page.aboutToAppear(); const web = s.render();
  assert.equal(effects(s, 'dns').at(-1)[1], 1);
  const close = s.f.nodes.find(n => n.name === 'Button' && n.args[0]?.type === 'Circle');
  close.props.onClick(); assert.equal(effects(s, 'dns').at(-1)[1], 2);
  assert.equal(s.page.webReady, false); assert.equal(s.intervals.size, 0);
  web.props.onErrorReceive(requestError('https://challenges.cloudflare.com/image', -118, false));
  assert.equal(s.timeouts.size, 0); const applied = effects(s, 'dns').length; s.page.aboutToDisappear();
  assert.equal(effects(s, 'dns').length, applied);
});
