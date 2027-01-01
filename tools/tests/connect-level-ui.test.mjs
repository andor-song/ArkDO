import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts } from './helpers/arkui-vm.mjs';
import { connectData, connectDeferred, connectRegistration, nativeConnectPage, settleConnect } from './helpers/native-connect-ui.mjs';

function page(t, options) {
  const f = nativeConnectPage(options);
  t.after(() => f.page.aboutToDisappear());
  return f;
}
const noWeb = f => {
  f.draw();
  assert.equal(f.nodes.some(n => n.name === 'Web' || n.name === 'CreditLoginView'), false,
    'ordinary native states must not mount any Web, including a hidden one');
};
const openLogin = f => {
  f.button('登录 / 验证 Connect').props.onClick();
  const login = f.login(); assert.ok(login, 'only the rendered explicit action opens visible login');
  assert.equal(login.target, 'connect'); assert.equal(login.active, true);
  return login;
};

// Break: the stale route boolean authorizes Web/native work without a grant.
test('Connect guest guidance ignores a stale logged-in hint and never starts network or Web', async t => {
  const f = page(t, { account: false }); f.mount(); await settleConnect();
  noWeb(f); assert.equal(f.requests.length, 0);
  assert.match(f.labels(), /先.*登录.*论坛账号|先.*验证.*论坛账号/);
  assert.equal(f.nodes.some(n => n.name === 'Button' && n.args[0] === '登录 / 验证 Connect'), false);
});

test('Connect tells the guest where to sign in, without issuing any account-scoped actions', async t => {
  const f = page(t, { account: false }); f.mount(); await settleConnect();
  assert.match(f.labels(), /我的.*登录/);
  assert.equal(f.nodes.some(n => n.name === 'Button'), false); noWeb(f);
});

// A VM redraw alone rebuilds every by-value Builder, unlike an ArkUI If branch
// whose index stays unchanged. Observe the key used to replace the action group.
function recoveryKey(t, f) {
  const states = new Set([...readEts('views/pages/LevelProgressPage').matchAll(/@State\s+(?:private\s+)?(\w+)/g)].map(m => m[1]));
  let dependency, key;
  const each = t.mock.method(f.context, 'ForEach', (items, render, id) => {
    const last = dependency, start = f.nodes.length;
    items.forEach(render);
    if (last && items.length === 1 && f.nodes.slice(start).some(n => n.args[0] === '重试')) {
      key = [last, id(items[0], 0)];
    }
  });
  f.nodes.length = 0;
  f.page.build.call(new Proxy(f.page, { get(target, name) {
    if (states.has(name)) dependency = name;
    return target[name];
  } }));
  each.mock.restore();
  assert.ok(key, 'the mounted recovery buttons need a reactive replacement key');
  return key;
}

for (const host of [true, false]) test(`Connect ${host ? 'HDS' : 'legacy'} same-error account replacements rebuild all four actions`, async t => {
  const f = page(t, { host }); f.mount(); await settleConnect();
  const first = recoveryKey(t, f);
  f.Context.publish(205, 'Bob', () => true);
  const second = recoveryKey(t, f);
  assert.notDeepEqual(second, first);
  const old = f.nodes.filter(n => n.name === 'Button').map(n => n.props.onClick);
  assert.equal(old.length, 4);
  f.Context.publish(306, 'Carol', () => true);
  assert.notDeepEqual(recoveryKey(t, f), second, 'even identical titles must replace closures');
  for (const click of old) click();
  assert.equal(f.requests.length, 1); assert.equal(f.events.includes('settings'), false); noWeb(f);
  f.control.restore = { state: 'ready', data: connectData('Carol 的进度') };
  f.button('重试').props.onClick(); await settleConnect();
  assert.equal(f.requests.at(-1).account, '306'); assert.match(f.labels(), /Carol 的进度/);
});

for (const source of ['error', 'login', 'cards']) test(`Connect ${source} render neither revokes a grant nor pauses a route`, async t => {
  const f = page(t, { restore: source === 'cards' ? { state: 'ready', data: connectData() } : undefined });
  let owned = true, revoked = 0;
  f.Context.publish(104, 'Alice', () => owned);
  f.mount(); await settleConnect(); if (source === 'login') openLogin(f);
  t.after(f.Context.subscribe(() => { revoked++; }));
  const generation = f.page.readGeneration, events = f.events.length;
  f.control.routeActive = false; noWeb(f); assert.doesNotMatch(f.labels(), /当前账号等级要求/);
  assert.equal(f.page.readGeneration, generation, 'render must not change the lifecycle before onHidden');
  f.control.routeActive = true; owned = false;
  noWeb(f); assert.match(f.labels(), /请先登录论坛账号/); assert.doesNotMatch(f.labels(), /当前账号等级要求/);
  assert.equal(f.nodes.some(n => n.name === 'Button'), false);
  assert.equal(revoked, 0, 'a render cannot broadcast and mutate other pages');
  assert.equal(f.events.length, events);
  assert.equal(f.Context.get(), undefined); assert.equal(revoked, 1, 'non-render account check still revokes');
  assert.equal(f.page.data, undefined);
});

for (const action of ['重试', '登录 / 验证 Connect', '在应用内打开网页', 'DoH 设置', 'verify', 'cancel', 'login settings']) {
  test(`Connect retained ${action} cannot even probe the replacement account`, async t => {
    const f = page(t); f.mount(); await settleConnect();
    const old = ['verify', 'cancel', 'login settings'].includes(action) ? openLogin(f) : undefined;
    const saved = old ? { verify: old.onVerify, cancel: old.onCancel, 'login settings': old.onOpenDoh }[action] : f.button(action).props.onClick;
    let checks = 0;
    f.Context.publish(205, 'Bob', () => { checks++; return true; });
    checks = 0; await saved();
    assert.equal(checks, 0); assert.equal(f.requests.length, 1);
    assert.equal(f.events.includes('settings'), false); noWeb(f);
  });
}

for (const host of [false, true]) {
  // Break: mount eagerly reads, repeated onShown restores twice, or old cards/metrics drift.
  test(`Connect ${host ? 'HDS' : 'legacy'} destination owns visibility and renders native cards with original metrics`, async t => {
    const f = page(t, { host, isLoggedIn: false, restore: { state: 'ready', data: connectData() } });
    f.page.sysTopInset = 24;
    f.mount(false); await settleConnect(); noWeb(f); assert.equal(f.requests.length, 0);
    assert.ok(f.destination(), 'the page, not Root, owns NavDestination lifecycle');
    f.show(); await settleConnect(); f.show(); f.appState.notifyForegroundChanged(true); await settleConnect();
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].kind, 'restore');
    assert.equal(f.requests[0].account, '104'); assert.equal(f.requests[0].readable, true);
    assert.equal(f.requests[0].dns.endpoint, 'https://dns.example/dns-query');
    noWeb(f);
    assert.match(f.labels(), /当前账号等级要求/); assert.match(f.labels(), /访问天数/);
    assert.match(f.labels(), /120\/100/); assert.match(f.labels(), /被举报帖子/); assert.match(f.labels(), /被禁言/);
    const ring = f.nodes.find(n => n.name === 'Progress');
    assert.equal(ring.args[0].value, 90); assert.equal(ring.props.width, 74);
    assert.ok(f.nodes.some(n => n.name === 'Column' && n.props.width === '100%'));
    const card = f.nodes.find(n => n.name === 'Column' && n.props.borderRadius === 16 && n.props.padding === 16);
    assert.ok(card, 'existing card padding and radius');
    assert.equal(card.props.margin.top, 12);
    const scroll = f.nodes.find(n => n.name === 'Scroll');
    assert.equal(scroll.props.scrollBar, 'Off'); assert.equal(scroll.props.edgeEffect, 'Spring');
    if (host) {
      assert.ok(f.nodes.some(n => n.name === 'Blank' && n.props.height === 80));
      const header = f.nodes.find(n => n.name === 'HdsNavigation');
      assert.equal(header.props.titleBar.content.title.mainTitle, '等级进度');
      assert.equal(header.props.titleBar.avoidLayoutSafeArea, true);
    } else {
      assert.ok(f.nodes.some(n => n.name === 'PageHeader' && n.args[0].title === '等级进度'));
      assert.ok(f.nodes.some(n => n.name === 'Column' && n.props.padding?.top === 24));
    }
    assert.equal(f.events.some(e => e === 'configure-web-cookies' || e === 'extract-js'), false);
    assert.equal(f.time.jobs.size, 0);
  });
}

for (const host of [false, true]) {
  // Break: replacing the native header with login puts its controls under the system bars.
  test(`Connect ${host ? 'HDS' : 'legacy'} explicit login keeps its content inside the immersive system insets`, async t => {
    const f = page(t, { host }); f.page.sysTopInset = 24; f.page.sysBottomInset = 20;
    f.mount(); await settleConnect(); openLogin(f);
    const login = f.nodes.find(n => n.name === 'CreditLoginView');
    let container = login.parent;
    while (container && container.props.padding?.top !== 24) container = container.parent;
    assert.ok(container, 'visible login must retain status-bar avoidance without its normal page header');
    assert.equal(container.props.padding.bottom, 20, 'verification/cancel stay above the gesture bar');
    assert.equal(container.props.width, '100%'); assert.equal(container.props.height, '100%');
  });
}

for (const [state, message] of [
  ['unavailable', /尚未.*Connect|无法.*解析/], ['expired', /Connect.*失效/],
  ['identity-mismatch', /Connect.*不一致/], ['challenge', /手动.*验证|访问验证/],
  ['storage-error', /安全.*存储|安全.*会话/], ['cancelled', /已取消|已暂停/]
]) {
  // Break: every native failure becomes generic, or data from a non-ready result is rendered.
  test(`Connect ${state} is an actionable native state and never a webpage fallback`, async t => {
    const f = page(t, { restore: { state, data: connectData('禁止显示旧账号卡片') } });
    f.mount(); await settleConnect(); noWeb(f);
    assert.match(f.labels(), message); assert.doesNotMatch(f.labels(), /禁止显示旧账号卡片/);
    assert.ok(f.button('重试')); assert.ok(f.button('登录 / 验证 Connect')); assert.ok(f.button('DoH 设置'));
    assert.equal(f.events.some(e => Array.isArray(e) && e[0] === 'open-web'), false);
    f.control.restore = { state: 'ready', data: connectData('重试成功的等级') };
    await f.button('重试').props.onClick(); await settleConnect();
    assert.equal(f.requests.length, 2); assert.ok(f.requests.every(r => r.kind === 'restore' && r.header === undefined));
    assert.match(f.labels(), /重试成功的等级/); noWeb(f);
  });
}

test('Connect parse/unavailable recovery opens the exact webpage only after a manual tap', async t => {
  const f = page(t); f.mount(); await settleConnect();
  assert.match(f.labels(), /解析/); noWeb(f);
  f.button('在应用内打开网页').props.onClick();
  assert.deepEqual(f.events.filter(e => Array.isArray(e)), [['open-web', 'https://connect.linux.do/', '等级进度']]);
  assert.equal(f.requests.length, 1);
});

test('Connect manual verification alone adopts cookies, stays busy and unmounts login after ready', async t => {
  const f = page(t); f.mount(); await settleConnect();
  const login = openLogin(f); assert.equal(f.requests.length, 1);
  const held = connectDeferred(); f.control.adopt = held.promise;
  const pending = login.onVerify('connect-session=manual-only'); await settleConnect();
  assert.equal(f.login().verifying, true); assert.equal(f.requests.length, 2);
  await login.onVerify('connect-session=duplicate');
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests.map(r => [r.kind, r.header]), [['restore', undefined], ['adopt', 'connect-session=manual-only']]);
  held.resolve({ state: 'ready', data: connectData('手动验证后的等级') }); await pending;
  assert.equal(f.login(), undefined); assert.match(f.labels(), /手动验证后的等级/); noWeb(f);
  await login.onVerify('connect-session=stale');
  assert.equal(f.requests.length, 2); assert.equal(f.time.jobs.size, 0);
});

test('Connect verification failure never renders wrong-account data or private errors and permits another deliberate verification', async t => {
  const f = page(t); f.mount(); await settleConnect();
  const login = openLogin(f);
  f.control.adopt = { state: 'identity-mismatch', data: connectData('别人的等级') };
  await login.onVerify('connect-session=private-cookie');
  assert.match(f.login().verificationMessage, /Connect.*不一致/);
  assert.equal(f.login().verifying, false); assert.doesNotMatch(f.labels(), /别人的等级/);
  f.control.adopt = () => { throw Error('secret-upstream-cookie-detail'); };
  await assert.doesNotReject(() => f.login().onVerify('connect-session=private-cookie'));
  assert.doesNotMatch(f.login().verificationMessage, /secret-upstream|private-cookie/);
  assert.equal(f.login().verifying, false);
  f.control.adopt = { state: 'ready', data: connectData('重验成功') };
  await f.login().onVerify('connect-session=manual-retry');
  assert.equal(f.login(), undefined); assert.match(f.labels(), /重验成功/);
});

test('Connect cancel fences a pending verification and saved cancel cannot close a new explicit login', async t => {
  const f = page(t); f.mount(); await settleConnect();
  const old = openLogin(f), held = connectDeferred(); f.control.adopt = held.promise;
  const pending = old.onVerify('connect-session=cancelled'); old.onCancel();
  assert.equal(f.login(), undefined); assert.equal(f.requests.at(-1).cancelled, true);
  held.resolve({ state: 'ready', data: connectData('取消后不可显示') }); await pending;
  assert.doesNotMatch(f.labels(), /取消后不可显示/); assert.equal(f.login(), undefined);
  const reads = f.requests.length; f.hide(); f.show(); await settleConnect();
  assert.equal(f.login(), undefined, 'resume is native only');
  assert.equal(f.requests.length, reads + 1);
  const current = openLogin(f); old.onCancel(); await old.onVerify('connect-session=old');
  assert.ok(f.login(), 'an old mounted login cannot cancel its replacement');
  assert.equal(f.requests.length, reads + 1);
  current.onCancel(); assert.equal(f.login(), undefined);
});

test('Connect verification deadline releases the manual action before stalled I/O settles and protects its next deadline', async t => {
  const f = page(t); f.mount(); await settleConnect(); const login = openLogin(f);
  const first = connectDeferred(); f.control.adopt = first.promise;
  let settled = false;
  login.onVerify('connect-session=first').then(() => { settled = true; });
  f.time.fire(20000); await settleConnect();
  assert.equal(settled, true, 'the shared login promise must finish without waiting for cancelled SDK I/O');
  assert.equal(f.login().verifying, false); assert.match(f.login().verificationMessage, /超时/);
  const next = connectDeferred(); f.control.adopt = next.promise;
  const pending = f.login().onVerify('connect-session=next');
  first.resolve({ state: 'ready', data: connectData('过期验证不可显示') }); await settleConnect();
  assert.equal(f.login().verifying, true); assert.equal(f.page.data, undefined);
  assert.equal(f.time.jobs.size, 1, 'old completion must not clear the next manual verification deadline');
  next.resolve({ state: 'ready', data: connectData('当前验证成功') }); await pending;
  assert.equal(f.login(), undefined); assert.match(f.labels(), /当前验证成功/); assert.equal(f.time.jobs.size, 0);
});

for (const ending of ['cancel', 'hide']) test(`Connect ${ending} finishes pending manual verification without cooperative I/O`, async t => {
  const f = page(t); f.mount(); await settleConnect(); const login = openLogin(f);
  const held = connectDeferred(); f.control.adopt = held.promise;
  let settled = false;
  login.onVerify('connect-session=held').then(() => { settled = true; });
  if (ending === 'cancel') login.onCancel(); else f.hide();
  await settleConnect();
  assert.equal(settled, true, 'the removed login must not retain an unbounded verification promise');
  assert.equal(f.login(), undefined); assert.equal(f.time.jobs.size, 0);
  held.resolve({ state: 'ready', data: connectData('已取消验证') }); await settleConnect();
  assert.doesNotMatch(f.labels(), /已取消验证/);
});

for (const change of ['hide', 'search overlay', 'image overlay', 'background', 'destroy', 'account replacement', 'account revoke', 'route replacement']) {
  // Break: cancellation depends on cooperative I/O, an overlay is ignored, or a retained route callback can reopen login.
  test(`Connect ${change} immediately clears data/login and rejects late verification plus saved actions`, async t => {
    const f = page(t); f.mount(); await settleConnect();
    const savedOpen = f.button('登录 / 验证 Connect').props.onClick;
    const savedWeb = f.button('在应用内打开网页').props.onClick;
    const savedDoh = f.button('DoH 设置').props.onClick;
    const login = openLogin(f), held = connectDeferred(); f.control.adopt = held.promise;
    const pending = login.onVerify('connect-session=late'); await settleConnect();
    if (change === 'hide') f.hide();
    else if (change === 'search overlay') f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
    else if (change === 'image overlay') f.storage('IMAGE_VIEWER_VISIBLE_KEY', true);
    else if (change === 'background') f.appState.notifyForegroundChanged(false);
    else if (change === 'destroy') f.page.aboutToDisappear();
    else if (change === 'account revoke') f.Context.publish(0, '', () => false);
    else if (change === 'account replacement') f.Context.publish(205, 'Bob', () => true);
    else { f.control.routeActive = false; f.hide(); }
    assert.equal(f.requests.at(-1).cancelled, true); assert.equal(f.login(), undefined);
    assert.equal(f.page.data, undefined); assert.equal(f.time.jobs.size, 0);
    const count = f.requests.length;
    savedOpen(); savedWeb(); savedDoh(); await login.onVerify('connect-session=stale'); login.onOpenDoh();
    assert.equal(f.requests.length, count); assert.equal(f.login(), undefined);
    assert.equal(f.events.some(e => e === 'settings' || Array.isArray(e) && e[0] === 'open-web'), false);
    held.resolve({ state: 'ready', data: connectData('迟到的旧账号等级') }); await pending;
    assert.doesNotMatch(f.labels(), /迟到的旧账号等级/); assert.equal(f.login(), undefined);
    if (change === 'hide') f.show();
    else if (change === 'search overlay') f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false);
    else if (change === 'image overlay') f.storage('IMAGE_VIEWER_VISIBLE_KEY', false);
    else if (change === 'background') f.appState.notifyForegroundChanged(true);
    await settleConnect(); assert.equal(f.login(), undefined);
    if (change === 'destroy') assert.equal(f.accesses[0].disposed, true);
  });
}

test('Connect account replacement clears already rendered cards without waiting for a new request', async t => {
  const f = page(t, { restore: { state: 'ready', data: connectData('Alice 的等级') } });
  f.mount(); await settleConnect(); assert.match(f.labels(), /Alice 的等级/);
  f.Context.publish(205, 'Bob', () => true);
  assert.equal(f.page.data, undefined); assert.doesNotMatch(f.labels(), /Alice 的等级/);
  assert.equal(f.requests.length, 1); assert.equal(f.login(), undefined);
  assert.match(f.labels(), /论坛账号.*变化/);
  f.control.restore = { state: 'ready', data: connectData('Bob 的等级') };
  await f.button('重试').props.onClick(); await settleConnect();
  assert.equal(f.requests.at(-1).account, '205'); assert.match(f.labels(), /Bob 的等级/);
});

test('Connect background mount and overlay resume each trigger a single native restore, never a login', async t => {
  const f = page(t, { foreground: false }); f.mount(); await settleConnect();
  assert.equal(f.requests.length, 0); noWeb(f);
  f.appState.notifyForegroundChanged(true); await settleConnect(); assert.equal(f.requests.length, 1);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true); f.appState.notifyForegroundChanged(true); await settleConnect();
  assert.equal(f.requests.length, 1);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', false); await settleConnect(); assert.equal(f.requests.length, 2);
  f.show(); f.appState.notifyForegroundChanged(true); await settleConnect(); assert.equal(f.requests.length, 2);
  noWeb(f); assert.equal(f.time.jobs.size, 0);
});

test('Connect duplicate appearance starts one lifecycle and destruction releases its owned access exactly once', async t => {
  const f = page(t); f.mount(); f.page.aboutToAppear(); await settleConnect();
  assert.equal(f.accesses.length, 1); assert.equal(f.requests.length, 1);
  f.page.aboutToDisappear(); f.page.aboutToDisappear();
  assert.equal(f.events.filter(e => e === 'dispose').length, 1);
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true);
  f.Context.publish(205, 'Bob', () => true); await settleConnect();
  assert.equal(f.requests.length, 1); assert.equal(f.time.jobs.size, 0);
});

test('Connect current-owner readable capability cancels a lost route even before the hidden callback', async t => {
  const held = connectDeferred(), f = page(t, { restore: held.promise }); f.mount();
  assert.equal(f.requests.length, 1);
  f.control.routeActive = false;
  assert.equal(f.accesses[0].readable(), false);
  assert.equal(f.requests[0].cancelled, true); assert.equal(f.time.jobs.size, 0);
  held.resolve({ state: 'ready', data: connectData('非栈顶结果') }); await settleConnect();
  assert.doesNotMatch(f.labels(), /非栈顶结果/); assert.equal(f.login(), undefined);
});

for (const host of [false, true]) test(`Connect saved ${host ? 'HDS' : 'legacy'} back action cannot pop another route`, async t => {
  const f = page(t, { host }); f.mount(); await settleConnect(); f.draw();
  const back = host ? f.nodes.find(n => n.name === 'HdsNavigation').props.titleBar.content.backIcon.action :
    f.nodes.find(n => n.name === 'PageHeader').args[0].onBack;
  f.control.routeActive = false; back(); assert.equal(f.events.includes('back'), false);
  f.control.routeActive = true; f.show(); back(); assert.equal(f.events.filter(e => e === 'back').length, 1);
});

test('Root registers Connect directly and retained callbacks use exact top route identity for back, Web and DoH', () => {
  const r = connectRegistration(), a = { isLoggedIn: true }, b = { isLoggedIn: true };
  r.paths.push({ name: 'levelProgress', param: a });
  const first = r.render(a);
  assert.equal(first.wrapper, undefined, 'Connect owns its NavDestination');
  assert.equal(first.args.useHostTitleBar, true);
  assert.equal(first.args.isRouteActive?.(), true);
  r.paths.push({ name: 'levelProgress', param: b });
  assert.equal(first.args.isRouteActive(), false);
  first.args.onBack(); first.args.onOpenWeb('https://connect.linux.do/', '等级进度'); first.args.onOpenDoh();
  assert.equal(r.paths.length, 2); assert.equal(r.links.length, 0);
  const second = r.render(b).args; assert.equal(second.isRouteActive(), true);
  r.root.searchFlowMounted = true;
  second.onBack(); assert.equal(r.paths.length, 2, 'covered Connect must not pop during search');
  r.root.searchFlowMounted = false;
  second.onOpenDoh(); assert.equal(r.paths.at(-1).name, 'dohSettings');
  assert.equal(r.paths.at(-1).param.source, 'connect');
  second.onBack(); assert.equal(r.paths.length, 3, 'DoH above Connect cannot be popped by saved back');
  r.paths.pop(); second.onOpenWeb('https://connect.linux.do/', '等级进度');
  assert.deepEqual(r.links, [['https://connect.linux.do/', '等级进度']]);
  second.onBack(); assert.equal(r.paths.length, 1);
  second.onBack(); assert.equal(r.paths.length, 1, 'old same-name capability must not pop first Connect');
  first.args.onBack(); assert.equal(r.paths.length, 0);
});

for (const host of [false, true]) for (const from of ['cards', 'error', 'login']) {
  // I1 break: a revoke closes old UI but mints fresh accountless Web recovery actions.
  test(`Connect I1 ${host ? 'HDS' : 'legacy'} revoke from ${from} renders guest guidance, not fresh recovery capabilities`, async t => {
    const f = page(t, { host, restore: from === 'cards' ? { state: 'ready', data: connectData('撤销前的等级') } : undefined });
    f.mount(); await settleConnect();
    if (from === 'cards') assert.match(f.labels(), /撤销前的等级/);
    else if (from === 'login') openLogin(f);
    else assert.ok(f.button('在应用内打开网页'));
    const reads = f.requests.length;

    // Stay shown/foreground/top. Inspect and exercise the NEW render, not saved pre-revoke actions.
    f.Context.publish(0, '', () => false);
    const guestLabels = f.labels();
    const freshActions = f.draw().filter(n => n.name === 'Button' && typeof n.props.onClick === 'function');
    for (const action of freshActions) await action.props.onClick();
    await settleConnect();
    assert.equal(f.events.some(e => Array.isArray(e) && e[0] === 'open-web'), false,
      'fresh post-revoke recovery must not open Web without a verified account');
    assert.equal(f.requests.length, reads, 'fresh guest callbacks must not issue a native request');
    noWeb(f); assert.equal(f.page.data, undefined); assert.equal(f.time.jobs.size, 0);
    assert.match(guestLabels, /(^|\n)请先登录论坛账号(\n|$)/, 'revoke immediately presents native guest guidance');
    assert.equal(freshActions.length, 0, 'guest presentation must not mint account-scoped recovery actions');

    f.draw();
    const back = host ? f.nodes.find(n => n.name === 'HdsNavigation').props.titleBar.content.backIcon.action :
      f.nodes.find(n => n.name === 'PageHeader').args[0].onBack;
    back(); assert.equal(f.events.filter(e => e === 'back').length, 1, 'guest can still leave Connect');
  });
}

for (const action of ['在应用内打开网页', '重试', '登录 / 验证 Connect', 'DoH 设置']) {
  // I1 break: an otherwise current-generation callback ignores a grant that expired before its click.
  test(`Connect I1 ${action} rechecks current account ownership at action time without a prior revoke notification`, async t => {
    const f = page(t);
    let owns = true;
    f.Context.publish(104, 'Alice', () => owns);
    f.mount(); await settleConnect();
    const click = f.button(action).props.onClick, reads = f.requests.length;
    owns = false; // No publish/hide/redraw: the action itself must consult the real account context.
    await click(); await settleConnect();
    assert.equal(f.events.some(e => Array.isArray(e) && e[0] === 'open-web'), false,
      'route/generation alone cannot authorize account-scoped Web recovery');
    assert.equal(f.events.includes('settings'), false, 'accountless recovery must not navigate settings either');
    assert.equal(f.requests.length, reads); noWeb(f);
    assert.match(f.labels(), /(^|\n)请先登录论坛账号(\n|$)/);
    assert.equal(f.draw().some(n => n.name === 'Button'), false);
  });
}

// I1 guard must distinguish no account from replacement with another verified account.
test('Connect I1 verified account replacement retains fresh manual Web and explicit login recovery', async t => {
  const f = page(t, { restore: { state: 'ready', data: connectData('Alice 的旧等级') } });
  f.mount(); await settleConnect(); f.Context.publish(205, 'Bob', () => true);
  assert.doesNotMatch(f.labels(), /Alice 的旧等级/); assert.match(f.labels(), /论坛账号已变化/);
  assert.equal(f.requests.length, 1, 'replacement alone does not start a read or login'); noWeb(f);
  f.button('在应用内打开网页').props.onClick();
  assert.deepEqual(f.events.filter(e => Array.isArray(e)), [['open-web', 'https://connect.linux.do/', '等级进度']]);
  const login = openLogin(f);
  f.control.adopt = { state: 'ready', data: connectData('Bob 的新等级') };
  await login.onVerify('connect-session=bob-explicit');
  assert.equal(f.requests.length, 2); assert.equal(f.requests[1].kind, 'adopt');
  assert.equal(f.requests[1].account, '205'); assert.equal(f.requests[1].header, 'connect-session=bob-explicit');
  assert.match(f.labels(), /Bob 的新等级/); assert.equal(f.login(), undefined); noWeb(f);
});
