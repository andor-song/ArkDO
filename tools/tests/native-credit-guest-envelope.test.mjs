import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts } from './helpers/arkui-vm.mjs';
import { nativeCreditPage, rawEnvelope, settlePage } from './helpers/native-credit-page.mjs';
import { creditButton, clickCredit } from './helpers/native-credit-scenarios.mjs';
import { creditDeferred, creditIdentity, creditJson } from './helpers/native-credit-network.mjs';

function envelope(t, searchHost, disk) {
  const f = nativeCreditPage('RedEnvelopePage', { account: false, disk });
  const storage = new Map(), events = [];
  f.context.AppStorage = { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) };
  t.after(f.context.LoginGate.subscribe(() => events.push('forum')));
  Object.assign(f.page, {
    searchHost, searchOverlayVisible: searchHost,
    onBack: () => events.push('back'), onOpenWeb: url => events.push(url), onOpenDoh: () => events.push('doh')
  });
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; f.page.aboutToDisappear(); } };
  t.after(dispose);
  return { ...f, events, dispose };
}

// Select the actual primary control independently of its label, including on the broken page.
function action(f, label) {
  f.draw();
  const buttons = f.nodes.filter(n => n.name === 'Button' && n.props.width === '100%');
  assert.equal(buttons.length, 1);
  const [button] = buttons;
  if (label) assert.equal(button.args[0], label);
  assert.equal(button.props.enabled, true);
  assert.equal(typeof button.props.onClick, 'function');
  return button.props.onClick;
}

function guestAction(f) {
  const tap = action(f, '登录论坛账号');
  const instructions = f.labels().split('\n').filter(line => /登录|验证/.test(line));
  assert.equal(instructions.length, 1, 'one forum prompt, not two competing login instructions');
  assert.match(instructions[0], /论坛账号/);
  assert.doesNotMatch(f.labels(), /登录 Credit|暂时无法打开|好运/);
  assert.equal(f.nodes.some(n => n.name === 'Button' && ['登录 Credit', '完成访问验证', '领取红包'].includes(n.args[0])), false);
  return tap;
}

function noSideEffects(f, events = []) {
  f.draw();
  assert.deepEqual(f.events, events);
  assert.equal(f.nodes.some(n => ['CreditLoginView', 'LdcCreditWebHost', 'Web'].includes(n.name)), false);
  assert.equal(f.lookups.length, 0);
  assert.equal(f.wire.length, 0);
  assert.equal(f.attemptDisk.size, 0);
}

// Render Root's SearchFlow props, then SearchFlow's actual envelope registration.
// The stack records navigation but does not synthesize destination lifecycle events.
function searchEnvelope(t, verified) {
  const f = envelope(t, false);
  Object.assign(f.context, {
    SearchFlow: f.component('SearchFlow'), RedEnvelopePage: f.component('RedEnvelopePage'),
    TransitionEffect: { OPACITY: { animation() {} } }, Curve: {}, RootSheet: {}, SCRIM: '', SheetType: {},
    NavPathInfo: class { constructor(name, param) { Object.assign(this, { name, param }); } },
    url: { URL: { parseURL: address => new URL(address) } }
  });
  for (const path of ['common/constants/StorageKeys', 'services/content/WebAddress',
    'services/content/LinkRouter', 'navigation/AppRoutes']) f.load(path);
  const root = readEts('views/pages/RootTabPage'), search = readEts('views/components/SearchFlow');
  const Root = f.run(`class Root {
    ${lower(method(root, 'build')).replace('$$this.', 'this.')}
    ${['getAnonymousUser', 'canShowCutout', 'canPresentRoute', 'consumeViewerBack']
      .map(name => method(root, name)).join('\n')}
  }; Root`);
  const host = Object.assign(new Root(), { activeRoot: true, searchRevision: 1, searchFlowMounted: true, showSearchFlow: true, showImageViewer: false,
    currentUser: verified ? { id: 104, username: 'Alice' } : undefined, RootNavigation() {}, rootSheetBlurStyle() {} });
  host.build();
  f.run(search.slice(search.indexOf('const SEARCH_FLOW_TOPIC_DETAIL'), search.indexOf('@Component')));
  const Search = f.run(`class Search {
    ${lower(method(search, 'NavDestinationBuilder'))}
    ${search.slice(search.indexOf('  private openTopic('), search.lastIndexOf('}'))}
  }; Search`);
  const paths = [], moves = [];
  const flow = Object.assign(new Search(), f.nodes.find(n => n.name === 'SearchFlow').args[0], {
    navPathStack: { size: () => paths.length, getParamByIndex: i => paths[i]?.param,
      pushPath: path => { moves.push(path.name); paths.push(path); }, pop: () => { moves.push('pop'); return paths.pop(); } }
  });
  flow.openTopic({ id: 7, title: 'Topic' });
  flow.handleOpenLink('https://credit.linux.do/redenvelope/123');
  flow.NavDestinationBuilder(paths.at(-1).name, paths.at(-1).param);
  Object.assign(f.page, f.nodes.find(n => n.name === 'RedEnvelopePage').args[0]);
  f.storage('SEARCH_OVERLAY_VISIBLE_KEY', true);
  return { ...f, host, moves };
}

for (const [verified, flag, tick] of [
  [true, 'composerOverlayVisible', 'composerOverlayBackTick'],
  [false, 'composerOverlayVisible', 'composerOverlayBackTick'],
  [false, 'profilePmComposerVisible', 'profilePmComposerBackTick']
]) {
  test(`search ${verified ? 'verified' : 'guest'}: title Back dismisses root image, ignores covered ${flag}, then pops once`, async t => {
    const f = searchEnvelope(t, verified), storage = f.context.AppStorage;
    if (verified) { f.Context.publish(104, 'Alice', () => true); await f.seed(); }
    f.mount(); await settlePage();
    const primary = () => verified ? action(f, '领取红包') : guestAction(f);
    const back = () => f.nodes.find(n => n.name === 'Button' && n.props.accessibilityText === '返回').props.onClick;
    const tap = primary(), web = creditButton(f, '在应用内查看网页').props.onClick, firstBack = back();
    const { detail, readGeneration } = f.page;
    storage.setOrCreate(flag, true); f.host.showImageViewer = true;
    firstBack(); await settlePage();
    assert.equal(storage.get('imageViewerBackTick'), 1); assert.equal(storage.get(tick), undefined);
    assert.deepEqual(f.moves, ['searchTopicDetail', 'searchRedEnvelope']);
    assert.deepEqual(f.events, []);
    assert.equal(f.posts(), 0);
    assert.equal(f.page.lifecycle.canRead(), true, 'overlay consumed Back without leaving the envelope');
    assert.equal(f.page.readGeneration, readGeneration);
    assert.equal(f.page.detail, detail);
    f.host.showImageViewer = false; // Covered editor remains mounted throughout.
    const current = primary();
    if (verified) {
      assert.equal(f.page.access.isReady(), true);
      assert.match(f.labels(), /好运/);
    } else {
      current(); await settlePage(); noSideEffects(f, ['forum']);
    }
    back()();
    assert.equal(f.page.lifecycle.canRead(), false, 'disarm immediately, before platform onHidden');
    assert.deepEqual(f.moves, ['searchTopicDetail', 'searchRedEnvelope', 'pop']);
    tap(); web(); firstBack();
    f.host.showImageViewer = true; firstBack(); await settlePage();
    assert.equal(storage.get('imageViewerBackTick'), 1, 'stale Back cannot consume an overlay on the previous route');
    assert.equal(storage.get(tick), undefined); assert.equal(storage.get(flag), true);
    assert.deepEqual(f.moves, ['searchTopicDetail', 'searchRedEnvelope', 'pop']);
    assert.deepEqual(f.events, verified ? [] : ['forum']);
    assert.deepEqual(f.wire.map(r => r.method), verified ? ['GET', 'GET'] : []);
    assert.equal(f.posts(), 0); assert.equal(f.attemptDisk.size, 0);
  });
}

for (const [stack, searchHost] of [['main', false], ['search', true]]) {
  for (const revoked of [false, true]) {
    test(`${stack}: ${revoked ? 'revoked grant with stale logged-in mirror' : 'new guest'} requests the forum sheet only on tap`, async t => {
      const f = envelope(t, searchHost);
      f.mount(); await settlePage();
      if (revoked) {
        const revoke = f.Context.publish(104, 'Alice', () => true);
        f.context.LoginGate.setLoggedIn(true);
        revoke(); await settlePage();
      }
      assert.equal(f.Context.get(), undefined);
      assert.equal(f.context.LoginGate.isLoggedIn(), revoked);
      noSideEffects(f);
      action(f)(); await settlePage();
      noSideEffects(f, ['forum']);
      guestAction(f);
      assert.equal(f.context.LoginGate.isLoggedIn(), revoked, 'requesting login must not change the mirror');
    });
  }

  test(`${stack}: a stale login mirror cannot enable refresh; a live forum grant enables a same-page read`, async t => {
    const f = envelope(t, searchHost);
    f.context.LoginGate.setLoggedIn(true);
    await f.seed(); f.mount(); await settlePage();
    guestAction(f);
    const refresh = creditButton(f, '刷新');
    assert.equal(refresh.props.enabled, false, 'there is nothing to refresh before forum login');
    refresh.props.onClick(); await settlePage(); noSideEffects(f);
    const revoke = f.Context.publish(104, 'Alice', () => true); await settlePage(); noSideEffects(f);
    assert.equal(creditButton(f, '刷新').props.enabled, true);
    await clickCredit(f, '刷新');
    action(f, '领取红包');
    assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 1); assert.equal(f.posts(), 0);
    revoke(); await settlePage(); guestAction(f);
    assert.equal(creditButton(f, '刷新').props.enabled, false);
    assert.deepEqual(f.events, []);
  });

  test(`${stack}: guest resume stays native; covered, hidden, background and disposed taps are inert`, async t => {
    const f = envelope(t, searchHost);
    f.mount(false); await settlePage(); noSideEffects(f);
    f.show(); await settlePage();
    for (const pause of [hidden => hidden ? f.hide() : f.show(),
      hidden => f.appState.notifyForegroundChanged(!hidden),
      hidden => f.storage('IMAGE_VIEWER_VISIBLE_KEY', hidden),
      hidden => f.storage('SEARCH_OVERLAY_VISIBLE_KEY', hidden ? !searchHost : searchHost)]) {
      const tap = guestAction(f);
      pause(true); tap(); await settlePage(); noSideEffects(f);
      pause(false); await settlePage();
      for (const timer of f.timers.values()) timer.fn();
      tap(); await settlePage(); noSideEffects(f);
    }
    const tap = guestAction(f);
    tap(); await settlePage(); noSideEffects(f, ['forum']);
    f.dispose(); tap(); await settlePage(); noSideEffects(f, ['forum']);
  });

  test(`${stack}: guest retains explicit in-app fallback and Back disarms pending taps before onHidden`, async t => {
    const f = envelope(t, searchHost);
    f.mount(); await settlePage();
    const url = 'https://credit.linux.do/redenvelope/123';
    await clickCredit(f, '在应用内查看网页'); noSideEffects(f, [url]);
    f.hide(); f.show(); await settlePage();
    const tap = guestAction(f), web = creditButton(f, '在应用内查看网页').props.onClick;
    const back = f.nodes.find(n => n.name === 'Button' && n.props.accessibilityText === '返回');
    back.props.onClick(); tap(); web(); back.props.onClick(); await settlePage();
    noSideEffects(f, [url, 'back']);
  });

  test(`${stack}: grant and switch never reinterpret a guest tap as Credit login; explicit Credit login still works`, async t => {
    const f = envelope(t, searchHost);
    f.mount(); await settlePage(); const guest = action(f);
    f.Context.publish(104, 'Alice', () => true); await settlePage(); noSideEffects(f);
    guest(); await settlePage(); noSideEffects(f);
    const revoke = f.Context.publish(205, 'Bob', () => true); await settlePage(); noSideEffects(f);
    await clickCredit(f, '刷新'); noSideEffects(f);
    await clickCredit(f, '登录 Credit');
    assert.equal(f.login()?.active, true);
    revoke(); await settlePage(); noSideEffects(f);
    guestAction(f)(); await settlePage(); noSideEffects(f, ['forum']);
  });

  test(`${stack}: a grant lost during the tap check cannot turn a rendered claim into forum login`, async t => {
    const f = envelope(t, searchHost);
    let owned = true;
    f.Context.publish(104, 'Alice', () => owned);
    await f.seed(); f.mount(); await settlePage();
    const claim = action(f, '领取红包');
    // NativeAccountContext.get() discovers the loss and notifies synchronously.
    owned = false; claim(); await settlePage();
    assert.deepEqual(f.events, []); assert.equal(f.wire.length, 2); assert.equal(f.attemptDisk.size, 0);
    guestAction(f)(); await settlePage(); assert.deepEqual(f.events, ['forum']);
  });

  test(`${stack}: guest tap cannot claim fresh details and a revoked claim cannot request login or spend after re-grant`, async t => {
    const f = envelope(t, searchHost);
    await f.seed(); f.mount(); await settlePage(); const guest = action(f);
    const revoke = f.Context.publish(104, 'Alice', () => true); await settlePage(); noSideEffects(f);
    await clickCredit(f, '刷新');
    const claim = action(f, '领取红包'); assert.match(f.labels(), /好运/);
    guest(); await settlePage();
    assert.deepEqual(f.wire.map(r => [r.method, new URL(r.url).pathname]), [
      ['GET', '/api/v1/oauth/user-info'], ['GET', '/api/v1/redenvelope/123']
    ]);
    assert.equal(f.attemptDisk.size, 0); assert.equal(f.login(), undefined);
    revoke(); claim(); await settlePage();
    assert.deepEqual(f.events, []); assert.equal(f.login(), undefined); assert.equal(f.wire.length, 2);
    guestAction(f)(); await settlePage(); assert.deepEqual(f.events, ['forum']);
    f.Context.publish(104, 'Alice', () => true); await settlePage(); assert.equal(f.wire.length, 2);
    await clickCredit(f, '刷新'); claim(); await settlePage();
    assert.equal(f.posts(), 0); assert.equal(f.attemptDisk.size, 0);
    const normal = f.control.reply;
    f.control.reply = req => req.method === 'POST' ? creditJson({}, 503) : normal(req);
    action(f, '领取红包')(); await settlePage();
    assert.equal(f.posts(), 1); assert.equal(f.Attempts.read('alice', '123').state, 'pending');
    f.hide(); f.show(); await settlePage();
    action(f, '查询领取结果'); assert.equal(f.posts(), 1); assert.deepEqual(f.events, ['forum']);
  });
}

const mine = { id: '8', red_envelope_id: '123', username: 'Alice', amount: '1.70', claimed_at: '2026-01-09T10:00:00Z' };
const other = { ...mine, id: '7', username: 'Earlier', amount: '2.30' };
const updated = { ...rawEnvelope(), greeting: '新祝福', remaining_count: 4, total_count: 6 };
const receipt = () => creditJson({ error_msg: '', data: { red_envelope: updated, amount: '1.70' } });
const detailReply = (claims = [], user_claimed, red_envelope = { ...rawEnvelope(), total_count: 6 }) =>
  creditJson({ error_msg: '', data: { red_envelope, claims, user_claimed } });
const io = f => [f.lookups.length, f.wire.length, f.posts()];

// Hold only the raw SDK response. The page, forum context, native session, transport,
// attempt store and controller are real. Flipping live does NOT release the grant.
async function heldEnvelope(t, searchHost, stage) {
  const f = envelope(t, searchHost), held = creditDeferred();
  let live = true, notices = 0, entered = 0, verification, login, claim;
  f.context.LoginGate.setLoggedIn(true);
  f.Context.publish(104, 'Alice', () => live);
  t.after(f.Context.subscribe(() => notices++));
  if (stage !== 'verify') await f.seed();
  if (stage === 'records') await f.Attempts.confirm('alice', '123', '1.70');
  const normal = f.control.reply;
  f.control.reply = req => {
    const identity = req.url.endsWith('/user-info');
    if ((identity && ['identity', 'verify'].includes(stage)) || (req.method === 'POST' && stage === 'claim') ||
      (req.url.endsWith('/redenvelope/123') && (stage === 'detail' || (stage === 'records' && f.detailReads() === 2)))) {
      entered++; return held.promise;
    }
    if (identity) return normal(req);
    return stage === 'credited' ? detailReply([mine], mine) : detailReply([other]);
  };
  f.mount(); await settlePage();
  if (stage === 'verify') {
    await clickCredit(f, '登录 Credit'); login = f.login();
    verification = login.onVerify('linux_do_credit_session_id=manual'); await settlePage();
    assert.equal(f.login().verifying, true);
  } else if (stage === 'claim') {
    claim = action(f, '领取红包'); assert.match(f.labels(), /Earlier/);
    claim(); await settlePage();
    assert.equal(f.posts(), 1); assert.equal(f.Attempts.read('alice', '123').state, 'pending');
  } else if (stage === 'records') {
    await clickCredit(f, '重试记录（仅查询）'); assert.equal(f.page.loading, true);
  } else if (stage === 'idle') {
    claim = action(f, '领取红包'); assert.match(f.labels(), /Earlier/);
  } else if (stage === 'credited') {
    assert.equal(creditButton(f, '已领取').props.enabled, false); assert.match(f.labels(), /Alice/);
  }
  assert.equal(entered, ['idle', 'credited'].includes(stage) ? 0 : 1);
  assert.equal(f.timers.size, 1);
  const [timer] = f.timers.values(); assert.equal(timer.ms, 1000);
  const finish = async (outcome = 'success') => {
    if (outcome === 'reject') held.reject(new Error('fixture SDK error'));
    else if (outcome === '503') held.resolve(creditJson({}, 503));
    else if (stage === 'claim') held.resolve(receipt());
    else if (stage === 'detail' || stage === 'records') held.resolve(detailReply([mine], mine, updated));
    else held.resolve(creditJson(creditIdentity()));
    await verification; await settlePage();
  };
  return { f, login, claim, tick: timer.fn, finish, notices: () => notices, lose() { live = false; } };
}

function lostGuest(h, idle) {
  const { f } = h;
  // Capture BEFORE even the first render: no diagnostic Context.get(), hasAccount(), tap or resume.
  const before = [h.notices(), f.page.hasForumAccount, !!f.page.detail, f.page.amount, f.page.status,
    f.page.checking, f.page.claiming, f.page.loading, f.page.interactive];
  f.draw();
  assert.deepEqual(f.nodes.filter(n => n.name === 'Button' && typeof n.args[0] === 'string')
    .map(n => [n.args[0], n.props.enabled !== false]), [['刷新', false], ['在应用内查看网页', true], ['登录论坛账号', true]]);
  assert.deepEqual(before, [1, false, false, '', 'unknown', false, false, false, false]);
  assert.equal(h.notices(), 1); assert.equal(f.Session.getCachedInfo(), undefined);
  assert.equal(f.page.flow.detail, undefined); assert.equal(f.page.flow.amount(), '');
  assert.doesNotMatch(f.labels(), /Earlier|Alice|好运|新祝福|领取记录|剩余|到账|1\.70|2\.30/);
  assert.equal(f.nodes.some(n => ['CreditLoginView', 'LdcCreditWebHost', 'Web'].includes(n.name)), false);
  assert.deepEqual(io(f), idle); assert.deepEqual(f.events, []);
  return guestAction(f);
}

// A normal VM draw reinvokes the builders with *new* arguments. Model an unchanged
// ArkUI If branch instead: replay the actual card bodies with their first arguments,
// while reads from the mounted page (including @State amount) still see live values.
function retainCards(t, f) {
  const renders = [];
  for (const name of ['EnvelopeCard', 'ClaimsCard']) {
    const render = f.page[name].bind(f.page);
    t.mock.method(f.page, name, (...args) => {
      renders.push(() => render(...args)); render(...args);
    }, { times: 1 });
  }
  f.draw(); assert.equal(renders.length, 2);
  return () => { f.nodes.length = 0; for (const render of renders) render(); return f.labels(); };
}

for (const [stack, searchHost] of [['main', false], ['search', true]]) {
  for (const stage of ['identity', 'verify', 'detail', 'records', 'claim', 'idle', 'credited']) {
    const outcomes = ['idle', 'credited'].includes(stage) ? ['tick'] : ['success', 'reject', '503'];
    for (const outcome of outcomes) {
      test(`${stack}: silent loss at ${stage} ${outcome} clears the mounted page before any tap`, async t => {
        const h = await heldEnvelope(t, searchHost, stage), { f } = h, idle = io(f);
        h.lose(); f.draw(); assert.equal(h.notices(), 0, 'render must not broadcast');
        if (outcome === 'tick') h.tick(); else await h.finish(outcome);
        const guest = lostGuest(h, idle);
        h.claim?.(); h.tick(); await settlePage(); lostGuest(h, idle);
        guest(); await settlePage(); assert.deepEqual(f.events, ['forum']); assert.deepEqual(io(f), idle);
        if (stage === 'claim') {
          assert.equal(f.Attempts.read('alice', '123').state, 'pending'); f.dispose();
          const next = envelope(t, searchHost, f.attemptDisk);
          next.Context.publish(104, 'Alice', () => true); await next.seed(); next.mount(); await settlePage();
          action(next, '查询领取结果')(); await settlePage(); action(next, '查询领取结果');
          assert.equal(next.Attempts.read('alice', '123').state, 'pending');
          assert.equal(next.detailReads(), 2); assert.equal(f.posts() + next.posts(), 1);
        } else if (stage === 'credited' || stage === 'records') {
          assert.equal(f.Attempts.read('alice', '123').state, 'confirmed');
        } else assert.equal(f.attemptDisk.size, 0);
      });
    }
  }

  test(`${stack}: one tick cancels an already dispatched claim; late success cannot become a receipt`, async t => {
    const h = await heldEnvelope(t, searchHost, 'claim'), idle = io(h.f);
    h.lose(); h.tick(); await settlePage(); lostGuest(h, idle);
    assert.ok(h.f.closed.every(Boolean)); await h.finish(); lostGuest(h, idle);
    assert.equal(h.f.Attempts.read('alice', '123').state, 'pending'); assert.equal(h.f.posts(), 1);
  });

  for (const stage of ['identity', 'verify', 'detail', 'claim']) {
    test(`${stack}: hidden ${stage} completion and retired tick cannot discover a loss`, async t => {
      const h = await heldEnvelope(t, searchHost, stage), { f } = h, idle = io(f);
      f.hide(); h.lose(); h.tick(); await h.finish();
      assert.equal(h.notices(), 0); assert.equal(f.timers.size, 0); assert.equal(f.page.detail, undefined);
      assert.deepEqual(io(f), idle); assert.equal(f.login(), undefined);
      f.show(); await settlePage(); lostGuest(h, idle);
    });

    test(`${stack}: superseded ${stage} cannot probe or overwrite the replacement grant`, async t => {
      const h = await heldEnvelope(t, searchHost, stage), { f } = h, idle = io(f);
      const oldChange = f.page.flow.onChange;
      let probes = 0;
      f.Context.publish(205, 'Bob', () => { probes++; return true; });
      const published = probes;
      await h.finish('reject'); oldChange(); h.claim?.(); await settlePage();
      assert.equal(probes, published); assert.deepEqual(io(f), idle); assert.deepEqual(f.events, []);
      action(f, '完成访问验证'); assert.match(f.labels(), /论坛账号已变化/);
      assert.equal(f.page.detail, undefined); assert.equal(f.Session.getCachedInfo(), undefined);
    });
  }

  for (const stage of ['identity', 'detail', 'claim', 'idle']) {
    for (const replace of ['in check', 'on loss']) {
      test(`${stack}: ${stage} synchronous regrant ${replace} preserves only Bob's deliberate refresh`, async t => {
        const h = await heldEnvelope(t, searchHost, stage), { f } = h, idle = io(f);
        await f.vault('205').save('{"sessionId":"second"}');
        f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity('Bob')) :
          detailReply([], undefined, { ...rawEnvelope(), greeting: 'Bob 的新红包' });
        const publish = () => f.Context.publish(205, 'Bob', () => true);
        if (replace === 'in check') {
          // Keep the real positive result, but interleave a switch before control returns to the page.
          const access = f.page.access, check = access.hasAccount.bind(access);
          t.mock.method(access, 'hasAccount', () => { const granted = check(); publish(); return granted; }, { times: 1 });
        } else {
          t.after(f.Context.subscribe(() => { if (h.notices() === 1) publish(); }));
          h.lose();
        }
        if (stage === 'idle') h.tick(); else await h.finish(stage === 'claim' ? '503' : 'success');
        assert.equal(h.notices(), replace === 'in check' ? 1 : 2);
        action(f, '完成访问验证'); assert.match(f.labels(), /论坛账号已变化/);
        assert.equal(f.page.detail, undefined); assert.equal(f.page.amount, ''); assert.equal(f.login(), undefined);
        assert.equal(f.Session.getCachedInfo(), undefined); assert.deepEqual(io(f), idle);
        await clickCredit(f, '刷新'); action(f, '领取红包'); assert.match(f.labels(), /Bob 的新红包/);
        assert.equal(f.Session.getVerifiedUsername(), 'Bob'); assert.deepEqual(f.events, []);
        assert.deepEqual(io(f), [idle[0] + 2, idle[1] + 2, idle[2]]);
      });
    }
  }

  test(`${stack}: a grant switch during the identity broadcast cannot restore the old receipt`, async t => {
    const h = await heldEnvelope(t, searchHost, 'identity'), { f } = h;
    await f.Attempts.confirm('alice', '123', '1.70');
    t.after(f.context.LdcCreditEventBus.subscribe(() => f.Context.publish(205, 'Bob', () => true)));
    await h.finish();
    action(f, '完成访问验证'); assert.match(f.labels(), /论坛账号已变化/);
    assert.equal(f.page.amount, ''); assert.equal(f.page.flow.amount(), '');
    assert.equal(f.Session.getCachedInfo(), undefined); assert.equal(f.detailReads(), 0);
    assert.equal(f.posts(), 0); assert.deepEqual(f.events, []);
  });

  test(`${stack}: cancelling a held visible verification observes loss without opening either login`, async t => {
    const h = await heldEnvelope(t, searchHost, 'verify'), idle = io(h.f);
    h.lose(); h.login.onCancel(); await h.finish(); lostGuest(h, idle);
    assert.equal(await h.f.vault('104').load(), undefined);
  });

  test(`${stack}: retired login callbacks cannot verify, cancel or navigate for a new login`, async t => {
    const h = await heldEnvelope(t, searchHost, 'verify'), { f, login } = h;
    login.onCancel(); await h.finish(); assert.equal(f.login(), undefined);
    const oldLogin = creditButton(f, '登录 Credit').props.onClick;
    f.Context.publish(205, 'Bob', () => true); oldLogin(); assert.equal(f.login(), undefined);
    await clickCredit(f, '刷新'); await clickCredit(f, '登录 Credit');
    const current = f.login(); assert.equal(current.active, true);
    login.onOpenDoh(); await login.onVerify('linux_do_credit_session_id=retired'); login.onCancel();
    assert.deepEqual(f.events, []); assert.equal(f.reads(), 1); assert.equal(f.login()?.active, true);
    f.control.reply = () => creditJson({}, 503);
    await current.onVerify('linux_do_credit_session_id=retry'); assert.equal(f.login()?.verifying, false);
    f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity('Bob')) : detailReply();
    await current.onVerify('linux_do_credit_session_id=deliberate'); action(f, '领取红包');
    assert.equal(f.Session.getVerifiedUsername(), 'Bob'); assert.equal(f.posts(), 0);
    assert.equal(await f.vault('104').load(), undefined);
    assert.equal(JSON.parse(await f.vault('205').load()).sessionId, 'deliberate');
  });

  test(`${stack}: paused record retry, refresh, Web, Back and tick stay retired after resume`, async t => {
    const h = await heldEnvelope(t, searchHost, 'records'), { f } = h;
    await h.finish('503'); f.draw();
    const taps = f.nodes.filter(n => n.name === 'Button' && n.props.enabled !== false).map(n => n.props.onClick);
    assert.ok(creditButton(f, '重试记录（仅查询）').props.enabled);
    f.storage('IMAGE_VIEWER_VISIBLE_KEY', true); f.storage('IMAGE_VIEWER_VISIBLE_KEY', false); await settlePage();
    const idle = io(f); h.lose(); h.tick(); for (const tap of taps) tap(); await settlePage();
    assert.equal(h.notices(), 0); assert.deepEqual(f.events, []); assert.deepEqual(io(f), idle);
    assert.equal(f.timers.size, 1); [...f.timers.values()][0].fn(); lostGuest(h, idle);
  });

  test(`${stack}: a busy claim never advertises another tap`, async t => {
    const h = await heldEnvelope(t, searchHost, 'claim');
    assert.equal(creditButton(h.f, '正在领取…').props.enabled, false);
    assert.doesNotMatch(h.f.labels(), /点击领取/);
    await h.finish('503'); action(h.f, '查询领取结果'); assert.equal(h.f.posts(), 1);
  });

  for (const pending of [false, true]) {
    test(`${stack}: mounted cards update together after ${pending ? 'restart and explicit query' : 'claim and reload'}`, async t => {
      const disk = new Map(), dispatch = [];
      let confirmed = false;
      const open = async () => {
        const f = envelope(t, searchHost, disk); f.Context.publish(104, 'Alice', () => true);
        f.control.reply = req => {
          if (req.url.endsWith('/user-info')) return creditJson(creditIdentity());
          if (req.method === 'POST') {
            dispatch.push(JSON.parse([...disk.values()][0] ?? 'null'));
            if (pending) return creditJson({}, 503);
            confirmed = true; return receipt();
          }
          return confirmed ? detailReply([mine], mine, updated) : detailReply();
        };
        await f.seed(); f.mount(); await settlePage(); return f;
      };
      const first = await open();
      if (pending) {
        action(first, '领取红包')(); await settlePage(); action(first, '查询领取结果');
        assert.equal(first.Attempts.read('alice', '123').state, 'pending'); first.dispose();
      }
      const f = pending ? await open() : first;
      const tap = action(f, pending ? '查询领取结果' : '领取红包');
      assert.match(f.labels(), /剩余 5 \/ 6/); assert.match(f.labels(), /领取记录 · 0\n还没有领取记录/);
      const mounted = retainCards(t, f);
      if (pending) confirmed = true;
      tap(); await settlePage();
      assert.deepEqual(dispatch, [{ state: 'pending', amount: '' }], 'one submission, already flushed');
      assert.equal(first.posts(), 1); assert.equal(first.detailReads(), 2);
      if (pending) { assert.equal(f.posts(), 0); assert.equal(f.reads(), 2); assert.equal(f.detailReads(), 2); }
      assert.equal(creditButton(f, '已领取').props.enabled, false);
      assert.equal(f.Attempts.read('alice', '123').state, 'confirmed');
      assert.equal(f.Attempts.read('alice', '123').amount, '1.70'); assert.equal(f.page.recordsStale, false);
      for (const labels of [f.labels(), mounted()]) {
        assert.match(labels, /1\.70 LDC\n已存入你的 Credit 余额/);
        assert.match(labels, /新祝福/); assert.match(labels, /剩余 4 \/ 6/);
        assert.match(labels, /领取记录 · 1\nAlice\n[^\n]+\n1\.70 LDC/);
        assert.doesNotMatch(labels, /好运|剩余 5|还没有领取记录|点击领取/);
      }
    });
  }

  test(`${stack}: reusing a claim ID must not reuse stale claimant, time or amount text`, async t => {
    const f = envelope(t, searchHost); f.Context.publish(104, 'Alice', () => true);
    await f.seed(); await f.Attempts.confirm('alice', '123', '1.70');
    let row = other;
    f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) : detailReply([row]);
    // Model keyed row reuse: an unchanged key keeps the first item captured by the row builder.
    const each = f.context.ForEach, retained = new Map();
    f.context.ForEach = (items, render, key) => {
      if (!items[0]?.claimedAt) return each(items, render, key);
      for (const item of items) {
        const id = key(item);
        if (!retained.has(id)) retained.set(id, item);
        render(retained.get(id));
      }
    };
    f.mount(); await settlePage(); f.draw(); assert.match(f.labels(), /Earlier/);
    for (const [change, expected] of [[{ username: 'Later' }, /Later/], [{ amount: '3.40' }, /3\.40 LDC/],
      [{ claimed_at: '2025-05-12T10:00:00Z' }, /2025\/5\//]]) {
      row = { ...row, ...change };
      await clickCredit(f, '重试记录（仅查询）'); f.draw(); assert.match(f.labels(), expected);
    }
    assert.equal(f.reads(), 1); assert.equal(f.detailReads(), 4); assert.equal(f.posts(), 0);
  });
}

// Leave Alice's real confirm() suspended *inside* the Preferences flush, not in
// the network request. For an uncertain POST, hold the dispatched SDK reply instead.
async function lateResult(t, searchHost, origin) {
  const h = await heldEnvelope(t, searchHost, 'claim'), disk = h.f.attemptDisk;
  const pending = { state: 'pending', amount: '' }, confirmed = { state: 'confirmed', amount: '1.70' };
  assert.deepEqual(JSON.parse([...disk.values()][0]), pending);
  let f = h.f;
  if (origin === 'GET') {
    await h.finish('503'); action(f, '查询领取结果'); f.dispose();
    f = envelope(t, searchHost, disk); f.Context.publish(104, 'Alice', () => true);
    await f.seed(); f.mount(); await settlePage();
    action(f, '查询领取结果');
    f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) : detailReply([mine], mine, updated);
  }
  const gate = creditDeferred();
  if (origin !== 'unknown POST') {
    const prefs = f.context.preferences.getPreferencesSync(), commit = prefs.flush.bind(prefs);
    let flushing = false;
    prefs.flush = async () => { flushing = true; await gate.promise; return commit(); };
    f.context.preferences.getPreferencesSync = () => prefs; // same fixture memory and disk
    f.Attempts.init({});
    if (origin === 'GET') await clickCredit(f, '查询领取结果'); else await h.finish();
    assert.equal(flushing, true);
    assert.deepEqual({ ...f.Attempts.read('alice', '123') }, confirmed);
    assert.deepEqual(JSON.parse([...disk.values()][0]), pending);
  }
  assert.equal(f.reads(), origin === 'GET' ? 2 : 1);
  assert.equal(f.detailReads(), origin === 'GET' ? 2 : 1);
  let events = 0;
  t.after(f.context.LdcCreditEventBus.subscribe(() => events++));
  const balance = () => ({ version: f.Session.getVersion(), revision: f.Session.getRevision(),
    fresh: f.Session.isCacheFresh(), events });
  const finish = async () => {
    if (origin === 'unknown POST') await h.finish('503');
    else { gate.resolve(); await settlePage(); }
    const saved = nativeCreditPage('RedEnvelopePage', { account: false, disk }).Attempts;
    assert.deepEqual({ ...saved.read('alice', '123') }, origin === 'unknown POST' ? pending : confirmed);
    assert.equal(saved.read('bob', '123'), undefined);
    assert.equal(h.f.posts(), 1);
    if (origin === 'GET') assert.ok(f.wire.every(req => req.method === 'GET'));
  };
  return { f, balance, finish, logout() { h.lose(); h.tick(); } };
}

for (const [stack, searchHost] of [['main', false], ['search', true]]) {
  for (const origin of ['POST', 'GET', 'unknown POST']) {
    test(`${stack}: Alice's late ${origin} cannot interrupt Bob's first verification`, async t => {
      const { f, balance, finish } = await lateResult(t, searchHost, origin);
      const identity = creditDeferred(), reads = f.reads(), details = f.detailReads(), calls = f.wire.length;
      await f.vault('205').save('{"sessionId":"second"}');
      f.control.reply = req => req.url.endsWith('/user-info') ? identity.promise :
        detailReply([], undefined, { ...rawEnvelope(), greeting: 'Bob 的新红包' });
      f.Context.publish(205, 'Bob', () => true);
      const start = balance();
      await clickCredit(f, '刷新');
      assert.equal(f.page.checking, true); assert.equal(f.reads(), reads + 1);
      assert.equal(f.detailReads(), details);
      await finish(); // old result has settled; Bob's SDK reply is still held
      const during = balance();
      identity.resolve(creditJson(creditIdentity('Bob'))); await settlePage();
      assert.deepEqual({ during, error: f.page.accessError, owner: f.Session.getVerifiedUsername(),
        details: f.detailReads() - details }, { during: start, error: '', owner: 'Bob', details: 1 });
      assert.equal(balance().events, 1); assert.equal(balance().fresh, true);
      assert.equal(f.wire.length, calls + 2); assert.equal(f.reads(), reads + 1);
      action(f, '领取红包'); assert.match(f.labels(), /Bob 的新红包/);
      assert.equal(f.page.amount, ''); assert.deepEqual(f.events, []);
    });

    test(`${stack}: late ${origin} still invalidates a fresh balance in the same detached session`, async t => {
      const { f, balance, finish } = await lateResult(t, searchHost, origin);
      const version = f.Session.getVersion(), calls = io(f);
      if (origin === 'GET') f.hide(); else f.dispose();
      assert.ok(f.Session.setCachedInfo({ ...f.Session.getCachedInfo(), username: 'ALICE', availableBalance: '20.00' }));
      const before = balance(); assert.equal(before.version, version); assert.equal(before.fresh, true);
      await finish();
      assert.deepEqual(balance(), { version, revision: before.revision + 1, fresh: false, events: 1 });
      assert.equal(f.Session.getCachedInfo().availableBalance, '20.00');
      assert.deepEqual(io(f), calls); assert.equal(f.page.detail, undefined);
    });
  }

  for (const [origin, change] of [['POST', 'same name, new account ID'], ['GET', 'Alice → Bob → Alice']]) {
    test(`${stack}: late ${origin} cannot borrow a recycled controller's version (${change})`, async t => {
      const { f, balance, finish } = await lateResult(t, searchHost, origin);
      const version = f.Session.getVersion(), details = f.detailReads();
      await f.vault('205').save('{"sessionId":"second"}');
      if (origin === 'GET') f.Context.publish(205, 'Bob', () => true);
      f.Context.publish(origin === 'GET' ? 104 : 205, 'Alice', () => true);
      f.control.reply = req => req.url.endsWith('/user-info') ? creditJson(creditIdentity()) : detailReply();
      await clickCredit(f, '刷新');
      assert.equal(f.Session.getVerifiedUsername(), 'Alice'); assert.equal(f.detailReads(), details + 1);
      const current = balance(), calls = io(f);
      assert.ok(current.version > version); assert.equal(current.fresh, true);
      await finish();
      assert.deepEqual(balance(), current); assert.deepEqual(io(f), calls);
    });
  }

  test(`${stack}: logout during confirmation leaves the unbound revision and event stream alone`, async t => {
    const { f, balance, finish, logout } = await lateResult(t, searchHost, 'POST');
    logout(); guestAction(f); const unbound = balance();
    await finish();
    assert.deepEqual(balance(), unbound); assert.equal(f.Session.getCachedInfo(), undefined); guestAction(f);
  });
}
