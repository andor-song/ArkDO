import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCreditPage, settlePage } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

const managed = t => { const f = nativeCreditPage('ProfilePage');
  t.after(() => f.page.aboutToDisappear()); return f; };
const card = f => { f.draw(); const row = f.nodes.find(n => n.name === 'Row' &&
  f.nodes.some(child => child.name === 'Text' && child.args[0] === 'LINUX DO Credit' && child.parent?.parent === n));
  assert.ok(row, 'visible native Credit entry'); return row; };

// Break: a mounted but unselected Profile tab starts native/hidden-Web I/O, or
// its visible entry never restores the independently verified Credit identity.
test('Profile Credit waits for real tab/destination visibility then restores natively exactly once without hidden Web', async t => {
  const f = managed(t); await f.seed(); f.mount(false); await settlePage();
  assert.equal(f.reads(), 0); assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost'), false);
  f.show(); await settlePage(); f.show(); f.appState.notifyForegroundChanged(true); await settlePage();
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 0); assert.equal(f.posts(), 0);
  f.draw(); assert.match(f.labels(), /12345678901234567890.01/);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
});

test('Profile cached UI/account hints cannot authorize a Credit restore or expose an unowned cached balance', async t => {
  const f = nativeCreditPage('ProfilePage', { account: false }); t.after(() => f.page.aboutToDisappear());
  await f.seed(); f.Session.setCachedInfo({ username: 'Alice', availableBalance: '98765.43' });
  f.mount(); await settlePage(); assert.equal(f.reads(), 0);
  f.draw(); assert.doesNotMatch(f.labels(), /98765.43/);
  assert.equal(f.nodes.some(n => n.name === 'LdcCreditWebHost' || n.name === 'CreditLoginView'), false);
});

test('Profile overlays, background and unselected tab cancel reads; only an available visible foreground entry resumes', async t => {
  const f = managed(t); await f.seed(); f.mount(); await settlePage(); assert.equal(f.reads(), 1);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true); assert.ok(f.closed.every(Boolean));
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage();
  assert.equal(f.reads(), 1); f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); await settlePage(); assert.equal(f.reads(), 2);
  f.hide(); f.storage('IMAGE_VIEWER_VISIBLE_KEY', true); f.storage('IMAGE_VIEWER_VISIBLE_KEY', false);
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage(); assert.equal(f.reads(), 2);
  f.show(); await settlePage(); assert.equal(f.reads(), 3); assert.equal(f.posts(), 0);
});

test('Profile hide during native verification drops a late result and next visibility performs one fresh restore', async t => {
  const f = managed(t); await f.seed(); const held = creditDeferred(); f.control.reply = () => held.promise;
  f.mount(); await settlePage(); assert.equal(f.reads(), 1); f.hide();
  held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.page.ldcLoading, false);
  f.control.reply = () => creditJson(creditIdentity()); f.show(); await settlePage();
  assert.equal(f.reads(), 2); assert.equal(f.page.ldcInfo.username, 'Alice');
});

test('Profile cache invalidation wins over held identity data, settles loading and labels retained balance stale', async t => {
  const f = managed(t); await f.seed(); f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  const held = creditDeferred(); f.control.reply = () => held.promise; f.mount(); await settlePage(); assert.equal(f.reads(), 1);
  f.Session.invalidate(); held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.page.ldcLoading, false); assert.equal(f.Session.getCachedInfo().availableBalance, '10.00');
  f.draw(); assert.match(f.labels(), /10.00/); assert.match(f.labels(), /待刷新/);
});

test('Profile transient Credit failure retains an explicitly stale exact balance and entry routes to native details without opening Web', async t => {
  const f = managed(t); await f.seed(); f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  f.control.reply = () => creditJson({}, 503); f.mount(); await settlePage(); assert.equal(f.reads(), 1);
  f.draw(); assert.match(f.labels(), /10.00/); assert.match(f.labels(), /待刷新/);
  const routes = []; f.page.queryNavigationInfo = () => ({ pathStack: { pushPath: path => routes.push(path) } });
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  card(f).props.onClick(); assert.equal(routes.length, 1); assert.equal(routes[0].name, 'ldcCredit');
  assert.equal(routes[0].param.startLogin, false); assert.equal(f.posts(), 0);
  assert.equal(f.nodes.some(n => n.name === 'CreditLoginView' || n.name === 'LdcCreditWebHost'), false);
});

test('Profile Credit account revocation clears private balance immediately and never auto restores from hints or late response', async t => {
  const f = managed(t); await f.seed(); f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  const held = creditDeferred(); f.control.reply = () => held.promise; f.mount(); await settlePage(); assert.equal(f.reads(), 1);
  f.Context.publish(205, 'Bob', () => true); assert.equal(f.page.ldcInfo, undefined); assert.equal(f.page.ldcLoading, false);
  held.resolve(creditJson(creditIdentity())); await settlePage();
  assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.reads(), 1); f.draw(); assert.doesNotMatch(f.labels(), /10.00/);
});

test('Profile expired Credit identity clears stale balance and only an explicit entry tap requests visible login in the native detail route', async t => {
  const f = managed(t); await f.seed(); f.Session.setCachedInfo({ username: 'Alice', availableBalance: '10.00' });
  f.control.reply = () => creditJson({}, 401); f.mount(); await settlePage(); assert.equal(f.reads(), 1);
  f.draw(); assert.doesNotMatch(f.labels(), /10.00/); assert.match(f.labels(), /去登录/); assert.equal(f.Session.getCachedInfo(), undefined);
  const routes = []; f.page.queryNavigationInfo = () => ({ pathStack: { pushPath: path => routes.push(path) } });
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  card(f).props.onClick(); assert.equal(routes[0].name, 'ldcCredit'); assert.equal(routes[0].param.startLogin, true);
  assert.equal(f.nodes.some(n => n.name === 'CreditLoginView' || n.name === 'LdcCreditWebHost'), false); assert.equal(f.posts(), 0);
});
