import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, readEts, method, lower } from './helpers/arkui-vm.mjs';
import { nativeCreditPage, settlePage } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

// Registration is the ArkUI boundary; every Credit consumer below is the full
// production page/access/service/transport with only raw SDK/OS substitution.
function registration(search = false) {
  const f = uiFixture({ SEARCH_FLOW_RED_ENVELOPE: 'searchRedEnvelope',
    SEARCH_FLOW_TOPIC_DETAIL: 'searchTopicDetail', SEARCH_FLOW_USER_PROFILE: 'searchUserProfile',
    SEARCH_FLOW_ACTIVITY: 'activity', SEARCH_FLOW_BADGES: 'badges', SEARCH_FLOW_SOLVED: 'searchUserSolved',
    SEARCH_FLOW_USER_HISTORY: 'searchUserHistory', SEARCH_FLOW_FOLLOW_LIST: 'followList' });
  f.load('services/credit/RedEnvelopeLink'); f.load('navigation/AppRoutes');
  const source = readEts(search ? 'views/components/SearchFlow' : 'views/pages/RootTabPage');
  // Keep literal-initialized Root fields and their actual decorators. V1 object
  // @State reads expose an observed proxy, not the raw Navigation parameter;
  // primitive state still invalidates only renders that read that property.
  const fields = search ? [] : [...source.matchAll(/^  (@State )?(?:private )?(\w+)\??: [^=\n]+= (?:undefined|true|false|-?\d+(?:\.\d+)?|'[^'\n]*'|"[^"\n]*");\r?$/gm)];
  const Registration = f.run(`class Registration {${fields.map(m => m[0].replace('@State ', '')).join('\n')}
    ${lower(method(source, 'NavDestinationBuilder'))}
    ${search ? '' : method(source, 'isTopRouteParam')}}; Registration`);
  for (const key of ['ProfilePage', 'LdcCreditPage', 'CreditHistoryPage', 'RedEnvelopePage']) f.context[key] = f.component(key);
  f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
  const paths = [], links = [], observers = new Set(), proxies = new WeakMap();
  let reading;
  const wrap = value => {
    if (value === null || typeof value !== 'object') return value;
    if (!proxies.has(value)) {
      const proxy = new Proxy(value, {}); proxies.set(value, proxy); proxies.set(proxy, proxy);
    }
    return proxies.get(value);
  };
  const root = new Registration();
  for (const [, state, key] of fields) {
    if (!state) continue;
    let value = wrap(root[key]);
    Object.defineProperty(root, key, {
      get() { reading?.add(key); return value; },
      set(next) {
        next = wrap(next); if (Object.is(value, next)) return;
        value = next;
        for (const observer of observers) if (observer.dependencies.has(key)) observer.refresh();
      }
    });
  }
  Object.assign(root, {
    activeRoot: true, currentUser: { id: 104, username: 'Alice' },
    isSheetVisible: false, profileSwipeActive: false, showSearchFlow: false, showImageViewer: false,
    navPathStack: { size: () => paths.length, getParamByIndex: i => paths[i].param,
      pushPath: route => paths.push(route) },
    openWebPage: (...args) => links.push(args), popNavigation() {}, consumeBack() {}
  });
  const render = (name, param, component) => {
    f.nodes.length = 0; root.NavDestinationBuilder(name, param);
    const node = f.nodes.find(n => n.name === component); assert.ok(node, component);
    return { args: node.args[0], destination: f.nodes.find(n => n.name === 'NavDestination') };
  };
  const observe = (name, param, component, consume) => {
    const observer = { dependencies: new Set(), refresh() {
      const previous = reading; reading = observer.dependencies = new Set();
      try { consume(render(name, param, component)); } finally { reading = previous; }
    } };
    observers.add(observer); observer.refresh(); return () => observers.delete(observer);
  };
  return { ...f, root, paths, links, render, observe };
}
const profile = t => { const f = nativeCreditPage('ProfilePage');
  t.after(() => f.page.aboutToDisappear()); return f; };
const profileArgs = (r, param) => r.render('profile', param, 'ProfilePage');
const deliver = (r, param, f) => {
  const { visible, ...args } = profileArgs(r, param).args;
  Object.assign(f.page, args); f.prop('visible', visible);
};

// Break caught: an object-valued @State changes raw route identity, or fixing
// that identity with an ordinary field fails to invalidate the Profile render.
test('Root Profile state-wrapper preserves raw ownership and reactive shown/hidden delivery', async t => {
  const r = registration(), param = { source: 'bottomTab' }, f = profile(t);
  r.paths.push({ name: 'profile', param }); await f.seed();
  let destination;
  t.after(r.observe('profile', param, 'ProfilePage', node => {
    destination = node.destination;
    const { visible, ...args } = node.args;
    Object.assign(f.page, args); f.prop('visible', visible);
  }));
  f.mount(false); await settlePage(); assert.equal(f.reads(), 0);
  destination.props.onShown(); await settlePage();
  assert.equal(f.reads(), 1, 'shown raw top parameter must reactively authorize the native restore');
  destination.props.onShown(); await settlePage(); assert.equal(f.reads(), 1);
  destination.props.onHidden(); await settlePage(); assert.equal(f.page.visible, false);
  destination.props.onShown(); await settlePage(); assert.equal(f.reads(), 2);
  assert.equal(f.posts(), 0);
});

// Break caught: Root never supplies visibility, authorizes a covered route, or
// lets a retained same-name instance consume the top instance's visibility.
test('Root Profile destination authorizes one native restore only while actually shown and cancels held reads on hide', async t => {
  const r = registration(), param = { source: 'bottomTab' }, f = profile(t);
  r.paths.push({ name: 'profile', param }); await f.seed();
  const held = creditDeferred(); f.control.reply = () => held.promise;
  deliver(r, param, f); f.mount(false); await settlePage(); assert.equal(f.reads(), 0);
  const shown = profileArgs(r, param).destination?.props.onShown;
  shown?.(); deliver(r, param, f); await settlePage(); assert.equal(f.reads(), 1);
  const hidden = profileArgs(r, param).destination?.props.onHidden;
  r.paths.push({ name: 'settings', param: {} }); hidden?.(); deliver(r, param, f);
  assert.ok(f.closed.every(Boolean), 'hidden destination cancels its owned transport');
  held.resolve(creditJson(creditIdentity())); await settlePage(); assert.equal(f.Session.getCachedInfo(), undefined);
  f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage(); assert.equal(f.reads(), 1);
  r.paths.pop(); f.control.reply = () => creditJson(creditIdentity()); shown?.(); deliver(r, param, f);
  await settlePage(); shown?.(); deliver(r, param, f); await settlePage();
  assert.equal(f.reads(), 2); f.draw(); assert.match(f.labels(), /12345678901234567890\.01/);
  assert.equal(f.posts(), 0);
});

test('Root scopes Profile shown/hidden callbacks to the exact retained route, including stale same-name callbacks', async t => {
  const r = registration(), a = { source: 'homeAvatar' }, b = { source: 'bottomTab' };
  const first = profile(t), second = profile(t); await first.seed(); await second.seed();
  r.paths.push({ name: 'profile', param: a }); deliver(r, a, first); first.mount(false);
  const routeA = profileArgs(r, a).destination;
  routeA?.props.onShown?.(); deliver(r, a, first); await settlePage(); assert.equal(first.reads(), 1);
  r.paths.push({ name: 'profile', param: b }); routeA?.props.onHidden?.();
  deliver(r, a, first); deliver(r, b, second); second.mount(false);
  const routeB = profileArgs(r, b).destination; routeB?.props.onShown?.();
  deliver(r, a, first); deliver(r, b, second); await settlePage();
  assert.equal(first.page.visible, false); assert.equal(second.page.visible, true);
  assert.equal(first.reads(), 1); assert.equal(second.reads(), 1);
  routeA?.props.onHidden?.(); routeA?.props.onShown?.();
  deliver(r, a, first); deliver(r, b, second);
  first.appState.notifyForegroundChanged(false); first.appState.notifyForegroundChanged(true);
  await settlePage(); assert.equal(first.reads(), 1); assert.equal(second.reads(), 1);
  assert.equal(second.page.visible, true);
});

for (const cover of ['isSheetVisible', 'profileSwipeActive', 'showSearchFlow', 'showImageViewer']) {
  test(`Root ${cover} pauses native Profile Credit and resumes only the exact shown destination`, async t => {
    const r = registration(), param = { source: 'bottomTab' }, f = profile(t); await f.seed();
    r.paths.push({ name: 'profile', param }); deliver(r, param, f); f.mount(false);
    profileArgs(r, param).destination?.props.onShown?.(); deliver(r, param, f); await settlePage();
    assert.equal(f.reads(), 1); r.root[cover] = true; deliver(r, param, f);
    f.appState.notifyForegroundChanged(false); f.appState.notifyForegroundChanged(true); await settlePage();
    assert.equal(f.reads(), 1); assert.equal(f.page.visible, false);
    r.root[cover] = false; deliver(r, param, f); await settlePage(); assert.equal(f.reads(), 2);
  });
}

for (const [search, name, route] of [[false, 'LdcCreditPage', 'ldcCredit'], [false, 'CreditHistoryPage', 'creditHistory'],
  [false, 'RedEnvelopePage', 'redEnvelope'], [true, 'RedEnvelopePage', 'searchRedEnvelope']]) {
  for (const stage of ['identity', 'data', 'rejected lookup', 'upstream']) {
    test(`${route}: native ${stage} recovery distinguishes strict DoH failures from server outages`, async t => {
      const r = registration(search), f = nativeCreditPage(name);
      t.after(() => f.page.aboutToDisappear());
      const param = name === 'LdcCreditPage' ? { startLogin: false } : name === 'RedEnvelopePage' ? { id: '123' } : undefined;
      Object.assign(f.page, r.render(route, param, name).args);
      if (search) f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
      const normal = f.control.reply; let count = 0;
      if (stage === 'upstream') f.control.reply = () => creditJson({}, 503);
      else f.control.resolve = async () => {
        if (stage === 'rejected lookup') throw new Error('resolver failure');
        return stage === 'data' && ++count === 1 ? ['192.0.2.42'] : [];
      };
      await f.seed(); f.mount(); await settlePage(); f.draw();
      const find = () => f.nodes.filter(n => n.name === 'Button' && n.args[0] === 'DoH 设置');
      assert.equal(f.wire.length, ['data', 'upstream'].includes(stage) ? 1 : 0);
      assert.equal(r.paths.length, 0); assert.equal(f.login(), undefined); assert.equal(r.links.length, 0);
      if (stage === 'upstream') { assert.equal(find().length, 0); return; }
      assert.match(f.labels(), /解析|DoH/); assert.doesNotMatch(f.labels(), /登录已失效|尚未建立|重新登录/);
      assert.equal(find().length, 1); const tap = find()[0].props.onClick; tap();
      assert.deepEqual(r.paths.map(item => [item.name, item.param.source]), [['dohSettings', 'credit']]);
      f.hide(); tap(); await settlePage(); assert.equal(r.paths.length, 1);
      f.control.reply = normal; f.control.resolve = async () => ['192.0.2.42'];
      f.show(); await settlePage(); f.draw(); assert.equal(find().length, 0); assert.doesNotMatch(f.labels(), /DoH|解析失败/);
      tap(); await settlePage(); assert.equal(r.paths.length, 1); assert.equal(f.posts(), 0); assert.equal(r.links.length, 0);
      assert.equal(f.Session.getVerifiedUsername(), 'Alice'); assert.equal(f.login(), undefined);
    });
  }
}

function loginDohButton(f, args) {
  // The real visible view's failure UI; engine failure is the external platform
  // boundary, not an invented business error or a replacement settings button.
  Object.assign(f.context, { webview: { WebviewController: class {} },
    DohManager: { ensureWebEngine: () => 'engineError' } });
  f.load('platform/web/VisibleWebDns');
  const code = readEts('views/components/CreditLoginView')
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/@(?:Component|Builder)\s*/g, '').replace(/@(?:State|Prop|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace('export struct CreditLoginView', 'class CreditLoginView');
  const View = f.run(`(() => {${lower(code)}; return CreditLoginView;})()`);
  const view = Object.assign(new View(), args, { getUIContext: () => ({ getHostContext: () => ({}) }) });
  view.aboutToAppear(); f.nodes.length = 0; view.build();
  const button = f.nodes.find(n => n.name === 'Button' && n.args[0] === 'DoH 设置'); assert.ok(button);
  return button;
}

for (const [search, name, route] of [[false, 'LdcCreditPage', 'ldcCredit'],
  [false, 'RedEnvelopePage', 'redEnvelope'], [true, 'RedEnvelopePage', 'searchRedEnvelope']]) {
  test(`${route} manual native DNS error reaches the visible login and resets before another attempt`, async t => {
    const r = registration(search), f = nativeCreditPage(name); t.after(() => f.page.aboutToDisappear());
    const param = name === 'LdcCreditPage' ? { startLogin: true } : { id: '123' };
    Object.assign(f.page, r.render(route, param, name).args);
    if (search) f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
    f.mount(); await settlePage(); if (!f.login()) f.page.beginLogin();
    const action = f.login(); assert.ok(action);
    f.control.resolve = async () => [];
    await action.onVerify('linux_do_credit_session_id=local-test'); await settlePage();
    assert.match(f.login().verificationMessage, /域名解析失败/);
    assert.equal(f.login().verificationDnsError, true);
    assert.equal(f.wire.length, 0); assert.equal(r.paths.length, 0);
    f.control.resolve = async () => ['192.0.2.42']; f.control.reply = () => creditJson({}, 503);
    const pending = action.onVerify('linux_do_credit_session_id=local-test');
    assert.equal(f.login().verificationDnsError, false); assert.doesNotMatch(f.login().verificationMessage, /解析失败/);
    await pending; await settlePage(); assert.equal(f.login().verificationDnsError, false);
    assert.equal(f.wire.length, 1); assert.equal(f.posts(), 0);
  });

  test(`${search ? 'Search' : 'Root'} ${name} visible-login DoH recovery opens settings in the originating stack`, async t => {
    const r = registration(search), param = name === 'LdcCreditPage' ? { startLogin: true } : { id: '123' };
    const f = nativeCreditPage(name); t.after(() => f.page.aboutToDisappear());
    Object.assign(f.page, r.render(route, param, name).args);
    if (search) f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
    f.control.reply = () => creditJson({}, 401); await f.seed(); f.mount(); await settlePage();
    if (!f.login()) f.page.beginLogin(); const login = f.login(); assert.ok(login, 'explicit visible login');
    loginDohButton(f, login).props.onClick();
    assert.equal(r.paths.length, 1); assert.equal(r.paths[0].name, 'dohSettings');
    assert.equal(r.links.length, 0); assert.equal(f.posts(), 0);
  });
}
