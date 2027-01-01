import assert from 'node:assert/strict';
import test from 'node:test';
import { settlePage } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';
import { managedCreditPage as fixture, creditButton, clickCredit, creditDaily } from './helpers/native-credit-scenarios.mjs';

// Former hidden-host watchdog tests now cover the native UI -> access/session ->
// vault/parser/transport chain. Browser documents are never a request executor.
test('Credit native transport failure permits repeated explicit retries, never an automatic loop', async t => {
  const f = fixture(t); await f.seed(); f.control.reply = () => creditJson({}, 503); f.mount(); await settlePage();
  assert.equal(f.reads(), 1); assert.match(f.page.errorMessage, /重试/);
  await clickCredit(f, '重试'); assert.equal(f.reads(), 2);
  await clickCredit(f, '重试'); assert.equal(f.reads(), 3);
  await settlePage(); assert.equal(f.reads(), 3); assert.equal(f.statsReads(), 0); assert.equal(f.timers.size, 0);
});

test('an HTML error document cannot grant native Credit identity or business reads', async t => {
  const f = fixture(t); await f.seed(); f.control.reply = () => ({ statusCode: 200, headers: { 'content-type': 'text/html' },
    body: new TextEncoder().encode('<html><body>Connection failed</body></html>').buffer });
  f.mount(); await settlePage(); assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.statsReads(), 0);
  f.draw(); assert.ok(creditButton(f, '重试')); assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost'), false);
});

test('a successful explicit native retry verifies identity before requesting statistics', async t => {
  const f = fixture(t); await f.seed(); const normal = f.control.reply; f.control.reply = () => creditJson({}, 503);
  f.mount(); await settlePage(); f.control.reply = normal; await clickCredit(f, '重试');
  assert.equal(f.reads(), 2); assert.equal(f.statsReads(), 1); assert.equal(f.Session.getVerifiedUsername(), 'Alice');
  assert.deepEqual(f.wire.map(r => new URL(r.url).pathname), [
    '/api/v1/oauth/user-info', '/api/v1/oauth/user-info', '/api/v1/dashboard/stats/daily']);
});

test('only a same-origin Credit cookie plus matching verified forum identity can activate requests', async t => {
  const f = fixture(t); f.page.startLogin = true; f.mount(); await settlePage();
  await f.login().onVerify('_t=forum-only; session=other-origin'); await settlePage();
  assert.equal(f.reads(), 0); assert.ok(f.login());
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  await f.login().onVerify('linux_do_credit_session_id=wrong-account'); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.statsReads(), 0);
  assert.equal(await f.vault('104').load(), undefined);
  assert.ok(f.wire.every(row => new URL(row.url).origin === 'https://credit.linux.do'));
  assert.equal(f.wire[0].headers.Cookie, 'linux_do_credit_session_id=wrong-account');
});

test('pause and disposal cancel in-flight native Credit transport and late results cannot publish', async t => {
  for (const dispose of [false, true]) {
    const held = creditDeferred(), f = fixture(t); await f.seed(); f.control.reply = () => held.promise;
    f.mount(); await settlePage(); assert.equal(f.reads(), 1);
    if (dispose) f.page.aboutToDisappear(); else f.hide();
    assert.ok(f.closed.every(Boolean)); held.resolve(creditJson(creditIdentity())); await settlePage();
    assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.statsReads(), 0); assert.equal(f.page.isLoading, false);
  }
});

test('strict DoH failure fails closed and a user retry can recover after resolution is restored', async t => {
  const f = fixture(t); await f.seed(); f.control.resolve = async () => { throw new Error('DNS unavailable'); };
  f.mount(); await settlePage(); assert.equal(f.reads(), 0); assert.equal(f.lookups.length, 1);
  assert.ok(creditButton(f, '重试')); assert.equal(f.page.isLoading, false);
  f.control.resolve = async () => ['192.0.2.42']; await clickCredit(f, '重试');
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 1); assert.equal(f.Session.getVerifiedUsername(), 'Alice');
  assert.ok(f.wire.every(row => row.configuration.dns));
});

test('an older cancelled restore cannot complete a newer native retry or overwrite its balance', async t => {
  const old = creditDeferred(), f = fixture(t); await f.seed(); f.control.reply = () => old.promise;
  f.mount(); await settlePage(); f.hide();
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : creditDaily();
  f.show(); await settlePage(); assert.equal(f.reads(), 2); assert.equal(f.statsReads(), 1);
  const stale = creditIdentity(); stale.data.available_balance = '1.00'; old.resolve(creditJson(stale)); await settlePage();
  assert.equal(f.Session.getCachedInfo().availableBalance, '12345678901234567890.01');
  assert.equal(f.page.info.availableBalance, '12345678901234567890.01'); assert.equal(f.statsReads(), 1);
});

test('statistics retry reuses a verified native session, with no new user-info or Web host', async t => {
  const f = fixture(t); await f.seed(); let result = creditJson({}, 503);
  f.control.reply = req => req.url.includes('user-info') ? creditJson(creditIdentity()) : result;
  f.mount(); await settlePage(); result = creditDaily([{ date: '2026-12-22', income: '2.50', expense: '0' }]);
  await clickCredit(f, '重试统计'); assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 2);
  assert.equal(f.page.dailyStats[0].income, '2.50'); assert.equal(f.login(), undefined);
});

test('a newly available vault does not poll or finish a visible OAuth attempt', async t => {
  const f = fixture(t); f.page.startLogin = true; f.mount(); await settlePage(); assert.ok(f.login()); await f.seed();
  for (const timer of f.timers.values()) timer.fn(); f.appState.notifyForegroundChanged(true); await settlePage();
  assert.equal(f.reads(), 0); assert.equal(f.statsReads(), 0); assert.ok(f.login());
  await f.login().onVerify('linux_do_credit_session_id=manual'); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 1); assert.equal(f.login(), undefined);
});

test('hiding a visible login rejects its saved callback and resumes without opening Web or replaying writes', async t => {
  const f = fixture(t); f.page.startLogin = true; f.mount(); await settlePage(); const login = f.login(); assert.ok(login);
  f.hide(); await login.onVerify('linux_do_credit_session_id=late'); await settlePage();
  f.show(); await settlePage(); assert.equal(f.login(), undefined); assert.equal(f.reads(), 0); assert.equal(f.statsReads(), 0);
  assert.equal(f.posts(), 0); assert.equal(await f.vault('104').load(), undefined); assert.equal(f.timers.size, 0);
});
