import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCreditPage, settlePage } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

// Display data is deliberately parsed and cached without seeding the vault:
// removing the unavailable-access login control must strand this real page.
const cachedRecoveryPage = t => {
  const f = nativeCreditPage();
  let disposed = false;
  const disposePage = () => { if (!disposed) { disposed = true; f.page.aboutToDisappear(); } };
  t.after(disposePage);
  const raw = creditIdentity(); raw.data.available_balance = '10.00';
  const info = f.run('LdcCreditParser').parseUserInfo(JSON.stringify(raw));
  assert.ok(info); assert.equal(f.Session.setCachedInfo(info), true); f.Session.invalidate();
  return { ...f, disposePage };
};
const recoveryButton = f => {
  f.draw();
  const node = f.nodes.find(n => n.name === 'Button' && n.args[0] === '去登录');
  assert.ok(node, 'stale balance with unavailable native restoration must render an explicit login action');
  assert.notEqual(node.props.enabled, false); assert.ok(node.props.height >= 44);
  assert.equal(typeof node.props.onClick, 'function');
  return node;
};

test('Credit cached-balance login recovery requires a rendered tap and matching native identity before GET-only data reads', async t => {
  const f = cachedRecoveryPage(t);
  assert.equal(f.Context.get().accountId, '104'); assert.equal(f.Context.get().username, 'Alice');
  assert.equal(f.Context.get().owns(), true); assert.equal(f.Session.isCacheFresh(), false);
  assert.equal(await f.vault('104').load(), undefined);
  f.mount(false); await settlePage(); assert.equal(f.wire.length, 0);
  f.show(); await settlePage();
  assert.equal(f.page.info.availableBalance, '10.00'); assert.equal(f.page.infoStale, true);
  assert.equal(f.page.access.isReady(), false); assert.equal(f.page.isLoading, false);
  assert.equal(f.login(), undefined); assert.equal(f.wire.length, 0); assert.equal(f.timers.size, 0);
  assert.match(f.labels(), /10\.00/);
  const refreshes = f.nodes.filter(n => n.name === 'Button' && n.args[0] === '刷新余额');
  assert.equal(refreshes.length, 1); assert.equal(refreshes[0].props.enabled, true);
  assert.ok(f.nodes.some(n => n.name === 'Text' && n.args[0] === '可用余额' && n.parent === refreshes[0].parent));
  recoveryButton(f).props.onClick();
  const login = f.login(); assert.ok(login); assert.equal(login.active, true);
  assert.equal(f.wire.length, 0); assert.equal(await f.vault('104').load(), undefined);
  const reply = f.control.reply, held = creditDeferred();
  f.control.reply = req => req.url.endsWith('/user-info') ? held.promise : reply(req);
  const verification = login.onVerify('linux_do_credit_session_id=manual-recovery'); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 0); assert.equal(f.posts(), 0);
  assert.equal(f.page.access.isReady(), false); assert.equal(f.Session.getCachedInfo().availableBalance, '10.00');
  assert.equal(await f.vault('104').load(), undefined); assert.equal(f.login().verifying, true);
  held.resolve(creditJson(creditIdentity())); await verification; await settlePage();
  assert.equal(f.login(), undefined); assert.equal(f.page.access.isReady(), true);
  assert.equal(f.page.info.availableBalance, '12345678901234567890.01'); assert.equal(f.page.infoStale, false);
  assert.equal(f.Session.getCachedInfo().availableBalance, '12345678901234567890.01');
  assert.equal(f.page.dailyLoaded, true); assert.match(f.labels(), /12345678901234567890\.01/);
  assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'manual-recovery');
  await login.onVerify('linux_do_credit_session_id=stale-callback');
  f.show(); f.appState.notifyForegroundChanged(true); await settlePage();
  assert.deepEqual(f.wire.map(req => [req.method, req.url]), [
    ['GET', 'https://credit.linux.do/api/v1/oauth/user-info'],
    ['GET', 'https://credit.linux.do/api/v1/dashboard/stats/daily?days=7']
  ]);
  assert.ok(f.wire.every(req => req.headers.Cookie === 'linux_do_credit_session_id=manual-recovery'));
  assert.equal(f.posts(), 0); assert.equal(f.timers.size, 0);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
});

test('Credit cached-balance login recovery rejects a different native Credit owner without saving credentials or reading stats', async t => {
  const f = cachedRecoveryPage(t); f.mount(); await settlePage();
  recoveryButton(f).props.onClick(); const login = f.login(); assert.ok(login);
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  await login.onVerify('linux_do_credit_session_id=wrong-owner'); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 0); assert.equal(f.posts(), 0);
  assert.equal(f.page.access.isReady(), false); assert.equal(f.page.isLoading, false);
  assert.equal(await f.vault('104').load(), undefined); assert.equal(await f.vault('205').load(), undefined);
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.page.info, undefined);
  assert.ok(f.login()); assert.match(f.login().verificationMessage, /Credit 账号与当前论坛账号不一致/);
  assert.doesNotMatch(f.labels(), /10\.00|12345678901234567890\.01/);
  f.login().onCancel(); await settlePage();
  assert.equal(f.login(), undefined); assert.equal(f.reads(), 1); assert.equal(f.timers.size, 0);
});

for (const change of ['hide', 'search overlay', 'image overlay', 'background', 'destroy', 'account replacement']) {
  test(`Credit cached-balance login recovery drops late verification after ${change} without retry or Web reopening`, async t => {
    const f = cachedRecoveryPage(t); f.mount(); await settlePage();
    const recovery = recoveryButton(f);
    // A previously rendered action cannot open login while the page is hidden.
    f.hide(); recovery.props.onClick(); await settlePage();
    assert.equal(f.login(), undefined); assert.equal(f.wire.length, 0);
    f.show(); await settlePage(); assert.equal(f.login(), undefined); assert.equal(f.wire.length, 0);
    recoveryButton(f).props.onClick(); const login = f.login(); assert.ok(login);
    const held = creditDeferred(); f.control.reply = () => held.promise;
    const verification = login.onVerify('linux_do_credit_session_id=late-recovery'); await settlePage();
    assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 0);
    if (change === 'hide') f.hide();
    else if (change === 'search overlay') f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
    else if (change === 'image overlay') f.storage('IMAGE_VIEWER_VISIBLE_KEY', true);
    else if (change === 'background') f.appState.notifyForegroundChanged(false);
    else if (change === 'destroy') f.disposePage();
    else f.Context.publish(205, 'Bob', () => true);
    held.resolve(creditJson(creditIdentity())); await verification; await settlePage();
    assert.equal(f.page.isLoading, false); assert.notEqual(f.page.access?.isReady(), true);
    assert.equal(f.login(), undefined); assert.equal(await f.vault('104').load(), undefined);
    assert.equal(await f.vault('205').load(), undefined);
    const retained = change === 'account replacement' ? undefined : '10.00';
    assert.equal(f.Session.getCachedInfo()?.availableBalance, retained);
    assert.equal(f.page.info?.availableBalance, retained); assert.equal(f.page.infoStale, true);
    assert.equal(f.statsReads(), 0); assert.equal(f.posts(), 0); assert.equal(f.timers.size, 0);
    assert.ok(f.closed.length > 0 && f.closed.every(Boolean));
    if (change === 'hide') f.show();
    else if (change === 'search overlay') f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false);
    else if (change === 'image overlay') f.storage('IMAGE_VIEWER_VISIBLE_KEY', false);
    else if (change === 'background') f.appState.notifyForegroundChanged(true);
    await login.onVerify('linux_do_credit_session_id=stale-callback'); await settlePage();
    assert.equal(f.login(), undefined); assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 0);
    assert.equal(f.posts(), 0); assert.equal(f.page.isLoading, false);
    assert.equal(await f.vault('104').load(), undefined);
  });
}

test('Credit destination restores the verified native account once and renders balance and seven-day stats without a host', async () => {
  const f = nativeCreditPage(); await f.seed(); f.mount(false); await settlePage();
  assert.equal(f.reads(), 0);
  f.show(); await settlePage(); f.show(); f.appState?.notifyForegroundChanged(true); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 1); assert.equal(f.posts(), 0);
  f.draw(); assert.match(f.labels(), /12345678901234567890.01/);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
  assert.equal(f.wire[1].url, 'https://credit.linux.do/api/v1/dashboard/stats/daily?days=7');
  assert.ok(f.wire.every(row => row.headers.Cookie === 'linux_do_credit_session_id=saved-credit'));
  f.page.aboutToDisappear(); assert.ok(f.closed.every(Boolean));
});

test('cached Credit display and login hints cannot authorize native reads without a verified forum grant', async () => {
  const f = nativeCreditPage('LdcCreditPage', { account: false }); await f.seed();
  f.Session.setCachedInfo({ username: 'Alice', availableBalance: '99' });
  f.mount(); await settlePage();
  assert.equal(f.reads(), 0); assert.equal(f.statsReads(), 0);
  f.draw(); assert.equal(f.nodes.some(n => n.name === 'CreditLoginView'), false);
  assert.match(f.labels(), /论坛账号|先.*登录/);
  f.page.aboutToDisappear();
});

test('Credit startLogin waits for visibility, does no polling and adopts only an explicitly verified visible login', async () => {
  const f = nativeCreditPage(); f.page.startLogin = true; f.mount(false); await settlePage();
  assert.equal(f.login(), undefined); assert.equal(f.reads(), 0);
  f.show(); await settlePage();
  const login = f.login(); assert.ok(login); assert.equal(login.active, true);
  assert.equal(f.reads(), 0); assert.equal(f.timers.size, 0);
  login.onVerify('linux_do_credit_session_id=visible-credit'); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 1); assert.equal(f.login(), undefined);
  assert.equal(JSON.parse(await f.vault('104').load()).sessionId, 'visible-credit');
  f.hide(); assert.ok(f.closed.every(Boolean)); f.page.aboutToDisappear();
});

test('Credit hiding cancels pending native login, rejects late credentials, and never reopens visible Web on resume', async () => {
  const f = nativeCreditPage(); f.page.startLogin = true; f.mount(); await settlePage();
  const held = creditDeferred(); f.control.reply = () => held.promise;
  const login = f.login(); assert.ok(login); login.onVerify('linux_do_credit_session_id=late'); await settlePage();
  assert.equal(f.reads(), 1); f.hide(); await settlePage();
  held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(await f.vault('104').load(), undefined); assert.equal(f.Session.getCachedInfo(), undefined);
  assert.equal(f.login(), undefined); f.show(); await settlePage(); assert.equal(f.login(), undefined);
  assert.equal(f.statsReads(), 0); assert.equal(f.posts(), 0); f.page.aboutToDisappear();
});

test('Credit balance invalidation wins over a held restore, settles loading and leaves an actionable refresh', async () => {
  const f = nativeCreditPage(); await f.seed();
  f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  const held = creditDeferred(); f.control.reply = () => held.promise;
  f.mount(); await settlePage(); f.Session.invalidate(); held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getCachedInfo().availableBalance, '10.00');
  assert.equal(f.page.isLoading, false); assert.equal(f.page.infoStale, true); assert.equal(f.statsReads(), 0);
  f.draw(); assert.match(f.labels(), /状态.*变化|刷新/); f.page.aboutToDisappear();
});
