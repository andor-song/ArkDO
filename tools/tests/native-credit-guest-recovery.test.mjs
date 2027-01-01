import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower } from './helpers/arkui-vm.mjs';
import { nativeCreditPage, rawEnvelope, settlePage } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';
import { cachedCreditUser, creditButton, clickCredit, creditHistory, creditDaily, creditChallenge } from './helpers/native-credit-scenarios.mjs';

// Bind the registered main-stack callbacks, not a substitute login policy. The stack records
// the pop without calling onHidden so a queued click can race the real title Back action.
function destination(t, name, startLogin = false, mirror = true) {
  const f = nativeCreditPage(name, { account: false });
  const events = [], assetOps = [], history = name === 'CreditHistoryPage';
  f.context.AppStorage = { get: key => mirror && key === 'arkdoIsLoggedIn', setOrCreate: () => events.push('mirror write') };
  t.after(f.context.LoginGate.subscribe(() => events.push('forum')));
  assert.equal(f.context.LoginGate.isLoggedIn(), mirror);
  for (const op of ['query', 'add', 'update', 'remove']) {
    const original = f.context.asset[op];
    f.context.asset[op] = (...args) => { assetOps.push(op); return original(...args); };
  }
  f.load('navigation/AppRoutes');
  f.context[name] = f.component(name);
  f.context.NavPathInfo = class { constructor(route, param) { Object.assign(this, { route, param }); } };
  const Root = f.run(`class Root {${lower(method(readEts('views/pages/RootTabPage'), 'NavDestinationBuilder'))}}; Root`);
  const root = Object.assign(new Root(), {
    ldcCreditScroller: f.page.scroller, popNavigation: () => events.push('back'),
    openWebPage: (...args) => events.push(args),
    navPathStack: { pushPath: path => events.push([path.route, path.param?.startLogin ?? path.param?.id]) }
  });
  root.NavDestinationBuilder(history ? 'creditHistory' : 'ldcCredit', history ? undefined : { startLogin });
  Object.assign(f.page, f.nodes.find(n => n.name === name).args[0]);
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; f.page.aboutToDisappear(); } };
  t.after(dispose);
  const io = () => [f.lookups.length, f.wire.length, assetOps.length];
  return { ...f, history, events, assetOps, io, dispose };
}

function nativeOnly(f, io, events = []) {
  f.draw();
  assert.deepEqual(f.events, events);
  assert.deepEqual(f.io(), io, 'no extra DNS, transport or credential access');
  assert.equal(f.nodes.some(n => ['CreditLoginView', 'LdcCreditWebHost', 'Web'].includes(n.name)), false);
  assert.equal(f.posts(), 0); assert.equal(f.attemptDisk.size, 0); assert.equal(f.timers.size, 0);
}

function guest(f) {
  f.draw();
  const buttons = f.nodes.filter(n => n.name === 'Button' && typeof n.args[0] === 'string' && n.props.enabled !== false);
  assert.deepEqual(buttons.map(n => n.args[0]), ['登录论坛账号']);
  assert.match(f.labels(), /论坛账号/);
  assert.doesNotMatch(f.labels(), /需要验证 Credit|暂无记录|可用余额|最近 7 天|红包总额|到账|好运|10\.00|12345678901234567890/);
  return buttons[0].props.onClick;
}

function back(f) {
  f.draw();
  return f.history ? f.nodes.find(n => n.props.accessibilityText === '返回').props.onClick :
    f.nodes.find(n => n.name === 'HdsNavigation').props.titleBar.content.backIcon.action;
}

function serve(f, username = 'Alice') {
  const identity = creditIdentity(username);
  if (username === 'Bob') identity.data.available_balance = '42.75';
  f.control.reply = req => {
    if (req.url.endsWith('/user-info')) return creditJson(identity);
    if (req.url.endsWith('/redenvelope/list')) return creditHistory([{ ...rawEnvelope(),
      greeting: `${username} 的红包`, created_at: '2026-12-22T01:02:03Z' }]);
    return creditDaily([{ date: '2026-12-22', income: username === 'Bob' ? '3.25' : '19.50', expense: '0' }]);
  };
}

for (const name of ['CreditHistoryPage', 'LdcCreditPage']) {
  for (const revoked of [false, true]) {
    test(`${name}: ${revoked ? 'mounted grant loss' : 'cold destination'} with stale mirror requests only forum login on tap`, async t => {
      const f = destination(t, name, !revoked);
      const revoke = revoked && f.Context.publish(104, 'Alice', () => true);
      await f.seed(); serve(f);
      if (!revoked) f.Session.setCachedInfo(cachedCreditUser());
      const before = f.io(); f.mount(); await settlePage(); f.draw();
      if (revoked) {
        assert.match(f.labels(), f.history ? /Alice 的红包/ : /\+19\.50/);
        assert.equal(f.wire.length, 2);
        const loaded = f.io(); revoke(); await settlePage(); nativeOnly(f, loaded);
        assert.equal(f.Session.getCachedInfo(), undefined);
        if (f.history) { assert.equal(f.page.envelopes.length, 0); assert.equal(f.page.transactions.length, 0); }
        else { assert.equal(f.page.info, undefined); assert.equal(f.page.dailyStats.length, 0); }
      } else nativeOnly(f, before);
      const idle = f.io();
      // Also tap the old misdirected action on RED, rather than relying on a missing selector.
      const login = f.nodes.filter(n => n.name === 'Button' && /登录/.test(n.args[0]) && n.props.enabled !== false);
      assert.equal(login.length, 1, 'a guest needs an actionable login');
      login[0].props.onClick(); await settlePage(); nativeOnly(f, idle, ['forum']);
      assert.equal(f.Context.get(), undefined); assert.equal(f.context.LoginGate.isLoggedIn(), true);
      // Dismissing the forum sheet without publishing a grant leaves this same page usable.
      f.show(); f.appState.notifyForegroundChanged(true); await settlePage(); nativeOnly(f, idle, ['forum']);
      guest(f)(); await settlePage(); nativeOnly(f, idle, ['forum', 'forum']);
    });
  }

  test(`${name}: replacement grant needs a fresh same-page retry; retired controls cannot borrow the next account`, async t => {
    const f = destination(t, name);
    const revoke = f.Context.publish(104, 'Alice', () => true);
    await f.seed(); await f.vault('205').save('{"sessionId":"second-credit"}'); serve(f);
    f.mount(); await settlePage(); f.draw();
    assert.match(f.labels(), f.history ? /Alice 的红包/ : /12345678901234567890/);
    const retired = f.nodes.filter(n => n.props.onClick && n.props.accessibilityText !== '返回').map(n => n.props.onClick);
    const loaded = f.io(); revoke();
    for (const tap of retired) tap();
    await settlePage(); nativeOnly(f, loaded);
    const oldGuest = guest(f);
    for (const n of f.nodes.filter(n => n.name === 'Button' && n.props.enabled === false)) n.props.onClick();
    oldGuest(); await settlePage(); nativeOnly(f, loaded, ['forum']);
    serve(f, 'Bob'); const revokeBob = f.Context.publish(205, 'Bob', () => true);
    oldGuest(); for (const tap of retired) tap();
    await settlePage(); nativeOnly(f, loaded, ['forum']);
    assert.doesNotMatch(f.labels(), /Alice 的红包|12345678901234567890|19\.50/);
    const retry = creditButton(f, f.history ? '刷新' : '重试');
    assert.notEqual(retry.props.enabled, false); retry.props.onClick(); await settlePage(); f.draw();
    assert.equal(f.Session.getVerifiedUsername(), 'Bob');
    assert.match(f.labels(), f.history ? /Bob 的红包/ : /42\.75/);
    assert.doesNotMatch(f.labels(), /Alice 的红包|12345678901234567890|19\.50/);
    assert.equal(f.reads(), 2); assert.equal(f.historyReads() + f.statsReads(), 2);
    assert.deepEqual(f.assetOps.slice(loaded[2]), ['query', 'query'], 'only the vault index and one saved chunk');
    const fresh = f.io(); oldGuest(); for (const tap of retired) tap();
    await settlePage(); nativeOnly(f, fresh, ['forum']);
    revokeBob(); oldGuest(); await settlePage(); nativeOnly(f, fresh, ['forum']);
    guest(f)(); await settlePage(); nativeOnly(f, fresh, ['forum', 'forum']);
  });

  test(`${name}: a guest with a false mirror can request login only when shown, not before show or after disposal`, async t => {
    const f = destination(t, name, false, false);
    f.mount(false); const hidden = guest(f); hidden(); await settlePage(); nativeOnly(f, [0, 0, 0]);
    f.show(); hidden(); await settlePage(); nativeOnly(f, [0, 0, 0]);
    const current = guest(f); current(); await settlePage(); nativeOnly(f, [0, 0, 0], ['forum']);
    f.dispose(); current(); await settlePage(); nativeOnly(f, [0, 0, 0], ['forum']);
  });

  for (const granted of [false, true]) {
    test(`${name}: ${granted ? 'Credit' : 'forum'} actions expire on hide, cover, background, Back and disposal`, async t => {
      const f = destination(t, name);
      if (granted) f.Context.publish(104, 'Alice', () => true); // no Credit session
      f.mount(); await settlePage();
      const action = () => granted ? creditButton(f, f.history ? '登录 Credit' : '去登录').props.onClick : guest(f);
      for (const pause of [off => off ? f.hide() : f.show(), off => f.appState.notifyForegroundChanged(!off),
        off => f.storage('SEARCH_OVERLAY_VISIBLE_KEY', off), off => f.storage('IMAGE_VIEWER_VISIBLE_KEY', off)]) {
        const tap = action(), idle = f.io();
        pause(true); tap(); await settlePage(); nativeOnly(f, idle);
        pause(false); await settlePage(); const resumed = f.io();
        tap(); await settlePage(); nativeOnly(f, resumed);
        if (!granted) assert.deepEqual(resumed, idle);
      }
      const tap = action(), leave = back(f), idle = f.io();
      leave(); tap(); leave(); await settlePage(); nativeOnly(f, idle, ['back']);
      f.dispose(); tap(); leave(); await settlePage(); nativeOnly(f, idle, ['back']);
    });
  }

  test(`${name}: a plain Credit 401 still uses Credit login, never the forum gate`, async t => {
    const f = destination(t, name);
    const revoke = f.Context.publish(104, 'Alice', () => true);
    await f.seed(); f.control.reply = () => creditJson({}, 401);
    f.mount(); await settlePage(); const idle = f.io(); nativeOnly(f, idle);
    assert.equal(f.reads(), 1); assert.equal(f.Context.get().accountId, '104');
    const login = creditButton(f, f.history ? '登录 / 完成验证' : '去登录').props.onClick;
    login(); await settlePage();
    const events = f.history ? [['ldcCredit', true]] : [];
    if (!f.history) { assert.equal(f.login()?.active, true); f.login().onCancel(); }
    nativeOnly(f, idle, events);
    revoke(); login(); await settlePage(); nativeOnly(f, idle, events);
    f.Context.publish(104, 'Alice', () => true); login(); await settlePage(); nativeOnly(f, idle, events);
  });

  test(`${name}: ownership expiring synchronously at tap cannot route or present either login`, async t => {
    const f = destination(t, name); let owned = true;
    f.Context.publish(104, 'Alice', () => owned);
    f.mount(); await settlePage(); const idle = f.io();
    const tap = creditButton(f, f.history ? '登录 Credit' : '去登录').props.onClick;
    owned = false; tap(); await settlePage(); nativeOnly(f, idle);
    guest(f)(); await settlePage(); nativeOnly(f, idle, ['forum']);
  });
}

test('balance: silent grant loss discovered while pausing visible Credit login resumes at the forum gate', async t => {
  const f = destination(t, 'LdcCreditPage', true); let owned = true;
  f.Context.publish(104, 'Alice', () => owned);
  f.mount(); await settlePage(); assert.equal(f.login()?.active, true);
  owned = false; f.hide(); f.show(); await settlePage(); nativeOnly(f, [0, 0, 0]);
  guest(f)(); await settlePage(); nativeOnly(f, [0, 0, 0], ['forum']);
});

test('balance: a retained refresh tap cannot become consent to open Credit after a challenge', async t => {
  const f = destination(t, 'LdcCreditPage');
  f.Context.publish(104, 'Alice', () => true); await f.seed(); f.mount(); await settlePage();
  const refresh = creditButton(f, '刷新余额').props.onClick;
  f.control.reply = () => creditChallenge(); refresh(); await settlePage();
  const verify = creditButton(f, '完成访问验证').props.onClick, idle = f.io();
  refresh(); await settlePage(); nativeOnly(f, idle);
  verify(); await settlePage(); assert.equal(f.login()?.active, true);
  f.login().onCancel(); await settlePage(); nativeOnly(f, idle);
});

for (const replaced of [false, true]) {
  test(`balance startLogin cannot be carried past ${replaced ? 'pre-show grant replacement' : 'a guest mount'}`, async t => {
    const f = destination(t, 'LdcCreditPage', true);
    if (replaced) f.Context.publish(205, 'Bob', () => true);
    await f.seed(); const idle = f.io(); f.mount(false); await settlePage(); nativeOnly(f, idle);
    f.Context.publish(104, 'Alice', () => true); await settlePage(); nativeOnly(f, idle);
    f.show(); await settlePage();
    assert.equal(f.login(), undefined); assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 1);
    assert.deepEqual(f.events, []); assert.equal(f.posts(), 0);
  });
}

test('balance: a retired visible login cannot verify, cancel or navigate for a new grant', async t => {
  const f = destination(t, 'LdcCreditPage', true);
  const revoke = f.Context.publish(104, 'Alice', () => true);
  f.mount(); await settlePage(); const old = f.login(); assert.equal(old?.active, true);
  revoke(); await settlePage(); nativeOnly(f, [0, 0, 0]);
  old.onOpenDoh(); await old.onVerify('linux_do_credit_session_id=retired'); old.onCancel();
  nativeOnly(f, [0, 0, 0]); guest(f);
  f.Context.publish(205, 'Bob', () => true); serve(f, 'Bob'); await settlePage(); nativeOnly(f, [0, 0, 0]);
  await clickCredit(f, '去登录'); const current = f.login(); assert.equal(current?.active, true);
  old.onOpenDoh(); await old.onVerify('linux_do_credit_session_id=retired'); old.onCancel();
  assert.deepEqual(f.events, []); assert.deepEqual(f.io(), [0, 0, 0]); assert.equal(f.login()?.active, true);
  await current.onVerify('linux_do_credit_session_id=deliberate'); await settlePage();
  assert.equal(f.login(), undefined); assert.match(f.labels(), /42\.75/);
  assert.equal(f.reads(), 1); assert.equal(f.statsReads(), 1); assert.equal(f.posts(), 0);
  assert.equal(await f.vault('104').load(), undefined);
  assert.equal(JSON.parse(await f.vault('205').load()).sessionId, 'deliberate');
  assert.deepEqual(f.events, []);
});

// Hold the SDK reply, not the page, controller or session result. A lost captured
// grant can cancel a request here without broadcasting a context change.
async function heldRead(t, name, path, action) {
  const f = destination(t, name, action === 'verify');
  let live = true;
  f.Context.publish(104, 'Alice', () => live);
  await f.seed(); serve(f);
  const normal = f.control.reply, held = creditDeferred();
  const page = n => creditHistory([{ ...rawEnvelope(String(122 + n)), greeting: `Alice 的红包 ${n}`,
    created_at: '2026-12-22T01:02:03Z' }], n, 21);
  if (action) {
    if (f.history) f.control.reply = req => req.url.endsWith('/redenvelope/list') ? page(1) : normal(req);
    f.mount(); await settlePage(); f.draw();
    if (action !== 'verify') assert.match(f.labels(), f.history ? /Alice 的红包 1/ : /\+19\.50/);
  }
  let reply, verification;
  f.control.reply = req => {
    if (!new URL(req.url).pathname.endsWith(path)) return normal(req);
    reply = action === '加载更多' ? page(2) : normal(req);
    return held.promise;
  };
  if (action === 'verify') verification = f.login().onVerify('linux_do_credit_session_id=held');
  else if (action) creditButton(f, action).props.onClick();
  else f.mount();
  await settlePage();
  assert.ok(reply, `dispatched ${path}`);
  if (action === '加载更多') assert.equal(JSON.parse(f.wire.at(-1).body).page, 2);
  assert.equal(f.history ? f.page.checking || f.page.loading : f.page.isLoading || f.page.dailyLoading, true);
  const finish = async rejected => {
    if (rejected) held.reject(new Error('fixture transport failure'));
    else held.resolve(reply);
    await verification;
    await settlePage();
  };
  return { f, finish, lose: () => { live = false; } };
}

const initialReads = [
  ['CreditHistoryPage', '/user-info'], ['LdcCreditPage', '/user-info'],
  ['CreditHistoryPage', '/redenvelope/list'], ['LdcCreditPage', '/stats/daily']
];
for (const [name, path, action] of [...initialReads,
  ['CreditHistoryPage', '/redenvelope/list', '加载更多'], ['LdcCreditPage', '/user-info', '刷新余额'],
  ['LdcCreditPage', '/user-info', 'verify']
]) {
  for (const rejected of [false, true]) {
    test(`${name} ${action ?? 'initial'} ${path}: silent loss gates on ${rejected ? 'rejection' : 'fulfillment'}`, async t => {
      const { f, finish, lose } = await heldRead(t, name, path, action);
      const idle = f.io(); let notices = 0;
      t.after(f.Context.subscribe(() => notices++));
      lose(); assert.equal(notices, 0);
      await finish(rejected);
      // No Context.get(), tap, lifecycle edge or render may be needed to discover the loss.
      const beforeDraw = notices;
      const login = guest(f);
      assert.equal(beforeDraw, 1); assert.equal(notices, 1);
      assert.doesNotMatch(f.labels(), /Alice 的红包|19\.50|正在获取 Credit 数据|正在读取红包记录/);
      assert.equal(f.Session.getCachedInfo(), undefined);
      if (f.history) {
        assert.equal(f.page.checking || f.page.loading, false);
        assert.equal(f.page.envelopes.length + f.page.transactions.length, 0);
      } else {
        assert.equal(f.page.isLoading || f.page.dailyLoading, false);
        assert.equal(f.page.info, undefined); assert.equal(f.page.dailyStats.length, 0);
      }
      nativeOnly(f, idle);
      login(); await settlePage(); nativeOnly(f, idle, ['forum']);
    });
  }
}

for (const [name, path] of initialReads) {
  test(`${name} ${path}: a hidden completion cannot discover or broadcast a silent loss`, async t => {
    const { f, finish, lose } = await heldRead(t, name, path);
    const idle = f.io(); let notices = 0;
    t.after(f.Context.subscribe(() => notices++));
    f.hide(); lose(); await finish(false);
    assert.equal(notices, 0); nativeOnly(f, idle);
    f.show(); await settlePage(); guest(f); assert.equal(notices, 1); nativeOnly(f, idle);
  });

  test(`${name} ${path}: a superseded read never probes the new grant`, async t => {
    const { f, finish } = await heldRead(t, name, path);
    const idle = f.io(); let probes = 0;
    f.Context.publish(205, 'Bob', () => { probes++; return true; });
    const published = probes;
    await finish(true);
    assert.equal(probes, published); nativeOnly(f, idle);
    assert.match(f.labels(), /论坛账号已变化/); assert.equal(f.Session.getCachedInfo(), undefined);
  });

  test(`${name} ${path}: even a positive ownership check cannot outlive a synchronous replacement`, async t => {
    const { f, finish } = await heldRead(t, name, path);
    const idle = f.io(), access = f.page.access, check = access.hasAccount.bind(access);
    // Interleave publication before the real check returns to the page. Keep its actual boolean.
    t.mock.method(access, 'hasAccount', () => {
      const granted = check();
      f.Context.publish(205, 'Bob', () => true);
      return granted;
    }, { times: 1 });
    await finish(false);
    nativeOnly(f, idle);
    assert.match(f.labels(), /论坛账号已变化/); assert.doesNotMatch(f.labels(), /Alice|12345678901234567890/);
    assert.equal(f.Session.getCachedInfo(), undefined);
  });

  test(`${name} ${path}: synchronous regrant during loss notification preserves Bob's deliberate retry`, async t => {
    const { f, finish, lose } = await heldRead(t, name, path);
    await f.vault('205').save('{"sessionId":"second-credit"}'); serve(f, 'Bob');
    const idle = f.io(); let notices = 0;
    t.after(f.Context.subscribe(() => {
      if (++notices === 1) f.Context.publish(205, 'Bob', () => true);
    }));
    lose(); await finish(false);
    assert.equal(notices, 2); nativeOnly(f, idle);
    assert.match(f.labels(), /论坛账号已变化/); assert.doesNotMatch(f.labels(), /Alice|12345678901234567890/);
    await clickCredit(f, f.history ? '刷新' : '重试'); f.draw();
    assert.match(f.labels(), f.history ? /Bob 的红包/ : /42\.75/);
    assert.equal(f.Session.getVerifiedUsername(), 'Bob');
    assert.deepEqual(f.assetOps.slice(idle[2]), ['query', 'query']);
    assert.equal(notices, 2); nativeOnly(f, idle.map(count => count + 2));
  });
}

const historyLabels = ['已发红包', '已领红包', '红包流水'];
function historyTabs(f, enabled, selected = '已发红包') {
  f.draw();
  return historyLabels.map(label => {
    const button = f.nodes.find(n => n.name === 'Button' && n.args[0] === label);
    assert.equal(button?.props.enabled, enabled, label);
    assert.equal(button.props.accessibilitySelected, label === selected, label);
    return button.props.onClick;
  });
}

// A full VM draw alone recomputes non-observable controller getters. Record the
// actual @State reads per button in one render, before page two loses the owner.
function observeHistoryTabs(t, f) {
  const states = new Set(Array.from(readEts('views/pages/CreditHistoryPage')
    .matchAll(/@State\s+(?:private\s+)?(\w+)/g), m => m[1]));
  const reads = new Map(), build = f.page.TabButton;
  const trace = t.mock.method(f.page, 'TabButton', function (label, ...args) {
    const values = new Map();
    reads.set(label, values);
    return build.call(new Proxy(this, { get(target, key) {
      const value = target[key];
      if (states.has(key)) values.set(key, value);
      return value;
    } }), label, ...args);
  });
  historyTabs(f, true);
  trace.mock.restore();
  return () => historyLabels.filter(label =>
    [...reads.get(label)].some(([key, value]) => f.page[key] !== value));
}

const historyPage = page => creditHistory([{ ...rawEnvelope(String(122 + page)),
  greeting: `私有记录 ${page}`, created_at: '2026-12-22T01:02:03Z' }], page, 21);

async function verifiedHistory(t) {
  const f = destination(t, 'CreditHistoryPage');
  f.Context.publish(104, 'Alice', () => true);
  await f.seed();
  f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) : historyPage(1);
  f.mount(); historyTabs(f, false);
  await settlePage(); historyTabs(f, true);
  assert.match(f.labels(), /私有记录 1/);
  return f;
}

test('history tabs: settled list 401 changes an observed dependency of every mounted button', async t => {
  const f = await verifiedHistory(t);
  const changed = observeHistoryTabs(t, f), generation = f.page.readGeneration;
  f.control.reply = () => creditJson({}, 401);
  f.nodes.find(n => n.args[0] === '加载更多').props.onClick();
  await settlePage();
  assert.equal(f.page.readGeneration, generation);
  assert.equal(f.page.needsLogin, true);
  assert.deepEqual(changed(), historyLabels, 'no redraw, checking transition or generation rebuild to repair stale tabs');
});

test('history tabs: pagination 401 disables all tabs until explicit recheck; retained taps cannot borrow recovery', async t => {
  const f = await verifiedHistory(t);
  const retired = historyTabs(f, true);
  const detail = f.nodes.find(n => n.props.accessibilityText?.startsWith('查看红包详情')).props.onClick;
  const trade = creditButton(f, '前往官网发红包').props.onClick;
  f.control.reply = () => creditJson({}, 401);
  await clickCredit(f, '加载更多');
  assert.equal(JSON.parse(f.wire.at(-1).body).page, 2);
  assert.equal(f.Session.getCachedInfo(), undefined);
  const idle = f.io(), disabled = historyTabs(f, false);
  assert.match(f.labels(), /需要验证 Credit 账号/);
  assert.doesNotMatch(f.labels(), /私有记录|红包总额|暂无记录/);
  const login = creditButton(f, '登录 / 完成验证').props.onClick;
  for (const tap of [...retired, ...disabled, detail, trade]) tap();
  await settlePage(); nativeOnly(f, idle); historyTabs(f, false);
  assert.match(f.labels(), /需要验证 Credit 账号/);
  login(); await settlePage();
  const events = [['ldcCredit', true]];
  nativeOnly(f, idle, events);
  // The route recorder does not complete login. Supply the returned session
  // in the fixture; even then only a deliberate recheck may enable the tabs.
  await f.seed(); historyTabs(f, false);
  serve(f); await clickCredit(f, '刷新');
  const fresh = f.io(), [, received] = historyTabs(f, true);
  assert.match(f.labels(), /Alice 的红包/); assert.doesNotMatch(f.labels(), /私有记录/);
  for (const tap of [...retired, ...disabled, detail, trade, login]) tap();
  await settlePage(); nativeOnly(f, fresh, events); historyTabs(f, true);
  received(); await settlePage(); historyTabs(f, true, '已领红包');
  assert.equal(JSON.parse(f.wire.at(-1).body).type, 'received');
  assert.equal(f.reads(), 2); assert.equal(f.historyReads(), 4);
});

test('history tabs: a recoverable page two failure keeps the owner and retries only page two', async t => {
  const f = await verifiedHistory(t);
  f.control.reply = () => creditJson({}, 503);
  await clickCredit(f, '加载更多'); historyTabs(f, true);
  assert.match(f.labels(), /私有记录 1/); assert.match(f.labels(), /未能加载红包记录/);
  for (const label of ['登录 Credit', '登录 / 完成验证', '登录论坛账号']) {
    assert.equal(f.nodes.some(n => n.args[0] === label), false, label);
  }
  f.control.reply = () => historyPage(2);
  await clickCredit(f, '重试'); historyTabs(f, true);
  assert.match(f.labels(), /私有记录 1/); assert.match(f.labels(), /私有记录 2/);
  assert.equal(f.reads(), 1);
  assert.deepEqual(f.wire.slice(1).map(req => JSON.parse(req.body).page), [1, 2, 2]);
});

test('history tabs: verified loading allows switching, pause and late completion cannot re-enable tabs', async t => {
  const { f, finish } = await heldRead(t, 'CreditHistoryPage', '/redenvelope/list', '加载更多');
  const [, received] = historyTabs(f, true);
  serve(f); received(); await settlePage();
  const [sent] = historyTabs(f, true, '已领红包');
  assert.match(f.labels(), /本人到账金额请查看红包详情/);
  const idle = f.io(); f.hide(); historyTabs(f, false, '已领红包');
  sent(); await finish(false); nativeOnly(f, idle); historyTabs(f, false, '已领红包');
  assert.doesNotMatch(f.labels(), /Alice|红包总额/);
  f.show(); await settlePage(); historyTabs(f, true, '已领红包');
  assert.match(f.labels(), /Alice 的红包/);
});

test('history tabs: an enabled callback still checks live ownership before switching', async t => {
  const f = await verifiedHistory(t);
  const [, received] = historyTabs(f, true), idle = f.io();
  f.Session.clearCache(); // No intervening flow update or redraw.
  received(); await settlePage(); nativeOnly(f, idle);
  assert.equal(creditButton(f, '已发红包').props.accessibilitySelected, true);
});

test('history tabs: replacement during pagination disables tabs immediately and rejects late rows', async t => {
  const { f, finish } = await heldRead(t, 'CreditHistoryPage', '/redenvelope/list', '加载更多');
  const [, received] = historyTabs(f, true), idle = f.io();
  f.Context.publish(205, 'Bob', () => true);
  historyTabs(f, false); assert.doesNotMatch(f.labels(), /Alice|红包总额/);
  received(); await finish(false); nativeOnly(f, idle); historyTabs(f, false);
  assert.match(f.labels(), /论坛账号已变化/); assert.doesNotMatch(f.labels(), /Alice|红包总额/);
});
