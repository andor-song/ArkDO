import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCreditPage, settlePage, rawEnvelope } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

const detail = () => creditJson({ error_msg: '', data: { red_envelope: rawEnvelope(), claims: [] } });
const managed = (t, name = 'RedEnvelopePage', options) => {
  const f = nativeCreditPage(name, options);
  let disposed = false;
  const disposePage = () => { if (!disposed) { disposed = true; f.page.aboutToDisappear(); } };
  t.after(disposePage);
  return { ...f, disposePage };
};
const button = (f, text) => {
  f.draw();
  const node = f.nodes.find(n => n.name === 'Button' && n.args[0] === text);
  assert.ok(node, `rendered button: ${text}`);
  assert.equal(typeof node.props.onClick, 'function');
  return node;
};

// Real full pages -> native access/session -> services/parsers -> SDK. A saved
// credential, display cache or explicit webpage link must never replace identity.
test('envelope saved Cookie, cached UI identity and webpage URL cannot authorize detail before native user-info', async t => {
  const f = managed(t), held = creditDeferred(), links = [];
  f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  f.page.onOpenWeb = url => links.push(url);
  f.control.reply = req => req.url.endsWith('/user-info') ? held.promise : detail();
  await f.seed(); f.mount(); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 0); assert.equal(f.page.detail, undefined);
  assert.equal(button(f, '正在加载…').props.enabled, false);
  button(f, '在应用内查看网页').props.onClick();
  assert.deepEqual(links, ['https://credit.linux.do/redenvelope/123']);
  assert.equal(f.detailReads(), 0); assert.equal(f.posts(), 0); assert.equal(f.login(), undefined);
  held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getVerifiedUsername(), 'Alice'); assert.equal(f.detailReads(), 1);
  assert.equal(button(f, '领取红包').props.enabled, true);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
  assert.equal(f.posts(), 0);
});

test('envelope native Credit identity must match verified forum owner, not a saved Cookie or matching display hints', async t => {
  const f = managed(t);
  f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  f.control.reply = () => creditJson(creditIdentity('Bob'));
  await f.seed(); f.mount(); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 0); assert.equal(f.page.detail, undefined);
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(await f.vault('104').load(), undefined);
  assert.equal(f.page.checking, false); assert.equal(f.login(), undefined);
  const recovery = button(f, '完成访问验证');
  assert.equal(recovery.props.enabled, true); assert.match(f.labels(), /Credit 账号与当前论坛账号不一致/);
  recovery.props.onClick(); assert.ok(f.login(), 'only the explicit recovery action opens visible login');
  assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
});

for (const change of ['hide', 'destroy', 'account revocation']) {
  test(`envelope held native identity cannot restore cache or detail after ${change}`, async t => {
    const f = managed(t), held = creditDeferred();
    f.control.reply = req => req.url.endsWith('/user-info') ? held.promise : detail();
    await f.seed(); f.mount(); await settlePage();
    assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 0); assert.equal(f.page.checking, true);
    if (change === 'hide') f.hide();
    else if (change === 'destroy') f.disposePage();
    else f.Context.publish(205, 'Bob', () => true);
    held.resolve(creditJson(creditIdentity())); await settlePage();
    assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.detailReads(), 0);
    assert.equal(f.page.detail, undefined); assert.equal(f.page.checking, false); assert.equal(f.page.loading, false);
    assert.equal(f.posts(), 0); assert.equal(f.login(), undefined);
    assert.ok(f.closed.length > 0 && f.closed.every(Boolean), 'native sessions close at the ownership boundary');
  });
}

test('envelope resume performs one fresh native verification, rejects the old result and never polls login or replays a claim', async t => {
  const f = managed(t), first = creditDeferred(), resumed = creditDeferred();
  let identities = 0;
  f.control.reply = req => req.url.endsWith('/user-info') ? (++identities === 1 ? first.promise : resumed.promise) : detail();
  await f.seed(); f.mount(); await settlePage();
  assert.equal(f.reads(), 1); f.hide(); f.show(); await settlePage();
  assert.equal(f.reads(), 2); assert.equal(f.detailReads(), 0);
  first.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.detailReads(), 0);
  resumed.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.detailReads(), 1); assert.equal(f.Session.getVerifiedUsername(), 'Alice');
  f.show(); f.appState.notifyForegroundChanged(true);
  for (const timer of f.timers.values()) { assert.equal(timer.ms, 1000); timer.fn(); timer.fn(); }
  await settlePage();
  assert.equal(f.reads(), 2); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
  assert.equal(button(f, '领取红包').props.enabled, true); assert.equal(f.login(), undefined);
});

test('durably confirmed envelope retains exact amount and separate GET-only stale-record retry while claim is disabled', async t => {
  const f = managed(t);
  await f.Attempts.confirm('alice', '123', '2.30');
  await f.seed(); f.mount(); await settlePage();
  assert.equal(f.page.recordsStale, true); assert.equal(f.page.amount, '2.30');
  const claimed = button(f, '已领取'); assert.equal(claimed.props.enabled, false);
  assert.match(f.labels(), /2\.30 LDC/); assert.match(f.labels(), /到账已确认，以下记录可能尚未更新/);
  const retry = button(f, '重试记录（仅查询）'); assert.equal(retry.props.enabled, true);
  retry.props.onClick(); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 2); assert.equal(f.posts(), 0);
  assert.equal(f.page.recordsStale, true); assert.equal(f.page.amount, '2.30');
  assert.equal(f.Attempts.read('alice', '123').state, 'confirmed');
  assert.equal(button(f, '已领取').props.enabled, false);
  assert.deepEqual(f.wire.map(req => [req.method, req.url]), [
    ['GET', 'https://credit.linux.do/api/v1/oauth/user-info'],
    ['GET', 'https://credit.linux.do/api/v1/redenvelope/123'],
    ['GET', 'https://credit.linux.do/api/v1/redenvelope/123']
  ]);
});

test('attempt-store startup failure still permits detail GET but disables claim and blocks even a stale action callback', async t => {
  const f = managed(t);
  // Only the raw preferences OS boundary fails. The actual production store is
  // initialized again, rather than source-grepping EntryAbility or replacing it.
  f.context.preferences.getPreferencesSync = () => { throw new Error('preferences unavailable at startup'); };
  f.Attempts.init({});
  await f.seed(); f.mount(); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.ok(f.page.detail);
  assert.throws(() => f.Attempts.read('alice', '123'), /Credit attempt storage unavailable/);
  const readOnly = button(f, '仅查看红包'); assert.equal(readOnly.props.enabled, false);
  assert.match(f.labels(), /无法读取本地领取状态/);
  readOnly.props.onClick(); await settlePage();
  assert.equal(f.posts(), 0); assert.equal(f.detailReads(), 1); assert.equal(f.attemptDisk.size, 0);
  assert.equal(button(f, '仅查看红包').props.enabled, false);
});

test('Profile shows an exact stale cache only with verified forum context even without a saved Credit credential', async t => {
  const f = managed(t, 'ProfilePage');
  f.Session.setCachedInfo({ username: 'Alice', availableBalance: '12345678901234567890.01' });
  f.Session.invalidate();
  // Deliberately no seed: a missing Credit Cookie/session hint must not erase
  // already-owned display data, but it cannot authorize network data or claims.
  assert.equal(await f.vault('104').load(), undefined);
  f.mount(); await settlePage(); f.draw();
  assert.equal(f.Context.get().username, 'Alice'); assert.equal(f.Session.getVerifiedUsername(), 'Alice');
  assert.equal(f.page.ldcInfo.availableBalance, '12345678901234567890.01');
  assert.match(f.labels(), /12345678901234567890\.01/); assert.match(f.labels(), /待刷新/);
  assert.equal(f.Session.isCacheFresh(), false); assert.equal(f.wire.length, 0); assert.equal(f.posts(), 0);
});

test('Profile matching UI account hints, saved Cookie and cache cannot display unowned Credit balance', async t => {
  const f = managed(t, 'ProfilePage', { account: false });
  await f.seed(); f.Session.setCachedInfo({ username: 'Alice', availableBalance: '98765432109876543210.09' });
  assert.equal(f.page.isLoggedIn, true); assert.equal(f.page.accountUser.id, 104); assert.equal(f.page.accountUser.username, 'Alice');
  assert.equal(f.Context.get(), undefined);
  f.mount(); await settlePage(); f.draw();
  assert.equal(f.page.ldcInfo, undefined); assert.doesNotMatch(f.labels(), /98765432109876543210\.09/);
  assert.equal(f.wire.length, 0); assert.equal(f.posts(), 0);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
});

for (const change of ['invalidate', 'clearCache', 'account replacement']) {
  test(`Profile ${change} wins over a held native balance without overwriting current cache or UI`, async t => {
    const f = managed(t, 'ProfilePage'), held = creditDeferred();
    f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
    f.control.reply = () => held.promise;
    await f.seed(); f.mount(); await settlePage(); assert.equal(f.reads(), 1);
    if (change === 'account replacement') f.Context.publish(205, 'Bob', () => true);
    else f.Session[change]();
    held.resolve(creditJson(creditIdentity())); await settlePage(); f.draw();
    const expected = change === 'invalidate' ? '10.00' : undefined;
    assert.equal(f.Session.getCachedInfo()?.availableBalance, expected);
    assert.equal(f.page.ldcInfo?.availableBalance, expected); assert.equal(f.page.ldcLoading, false);
    assert.doesNotMatch(f.labels(), /12345678901234567890\.01/);
    if (change === 'invalidate') { assert.match(f.labels(), /10\.00/); assert.match(f.labels(), /待刷新/); }
    else assert.doesNotMatch(f.labels(), /10\.00/);
    assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 0); assert.equal(f.posts(), 0);
  });
}

for (const change of ['account reset', 'disappear']) {
  test(`Profile ${change} cancels a held Credit restore and prevents late cache or UI writes`, async t => {
    const f = managed(t, 'ProfilePage'), held = creditDeferred();
    f.control.reply = () => held.promise;
    await f.seed(); f.mount(); await settlePage(); assert.equal(f.reads(), 1);
    if (change === 'account reset') f.prop('isLoggedIn', false);
    else f.disposePage();
    held.resolve(creditJson(creditIdentity())); await settlePage(); f.draw();
    assert.equal(f.page.ldcInfo, undefined); assert.equal(f.Session.getCachedInfo(), undefined);
    assert.equal(f.page.ldcLoading, false); assert.doesNotMatch(f.labels(), /12345678901234567890\.01/);
    assert.equal(f.reads(), 1); assert.equal(f.posts(), 0);
    assert.ok(f.closed.length > 0 && f.closed.every(Boolean), 'native sessions are cancelled');
  });
}
