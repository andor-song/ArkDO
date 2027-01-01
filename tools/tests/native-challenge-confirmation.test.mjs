import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts, rootSheetDisappear, uiFixture } from './helpers/arkui-vm.mjs';

function fixture() {
  const timers = new Map(), recovered = [], states = [], notices = [], dnsReads = [];
  const dns = { endpoint: 'https://dns.example.test/dns-query' }, host = { source: 'root' };
  let id = 0, reads = 0, resolveReply;
  const f = uiFixture({ Log: { i() {} }, DIAG_TAG: '', LOG_TAG: '',
    setTimeout: fn => { timers.set(++id, fn); return id; },
    clearTimeout: id => timers.delete(id), clearInterval() {},
    CurrentSite: { epoch: 1 }, RootSheet: { NONE: 0, LOGIN: 1, CHALLENGE: 2 },
    ChallengeRecoveryEventBus: { notifyState: state => states.push(state) },
    DohProfiles: { publicReadDns: context => { assert.equal(context, host); dnsReads.push(context); return dns; } },
    PublicJsonRequest: class {
      constructor(getDns) { this.getDns = getDns; }
      read(path, parse) {
        assert.equal(path, '/latest.json'); assert.equal(this.getDns(), dns); reads++;
        return new Promise(resolve => { resolveReply = reply => resolve({ ...reply,
          data: reply.data === undefined ? undefined : parse(reply.data) }); });
      }
      cancel() {}
    }
  });
  f.load('services/network/NetworkTypes');
  f.load('services/challenge/ChallengeRecoveryEventBus');
  f.load('services/challenge/ChallengeResolutionProbe');
  f.load('services/challenge/ChallengeRecoveryCoordinator');
  const client = { getJson() { assert.fail('confirmation must use the account-free public probe'); } };
  const Coordinator = f.run('ChallengeRecoveryCoordinator');
  const coordinator = new Coordinator(client, () => recovered.push(true));
  coordinator.notifySheetOpened();
  const Root = f.run('class Root {' + ['openChallengeSheet', 'handleChallengeResolved', 'closeChallengePage', 'RootSheetBuilder',
    'openLoginPage', 'closeLoginPage']
    .map(name => method(readEts('views/pages/RootTabPage'), name)).join(String.fromCharCode(10)) + '}; Root');
  const root = Object.assign(new Root(), { activeRoot: true, currentUser: { id: 1 },
    isSheetVisible: true, activeSheet: 2, hostContext: () => host, syncPresentation() {}, challengeRecovery: coordinator, showToast: text => notices.push(text) });
  return { f, coordinator, root, recovered, notices, timers, dnsReads, reads: () => reads,
    evidence: () => ({ ...f.run('NativeClearanceContext.ticket()'), value: 'human-proof', userAgent: 'Actual Web UA' }),
    reply(status, body, challenge = f.context.ChallengeState.NONE) {
      assert.ok(resolveReply, 'native business probe must run');
      resolveReply({ success: status === 200, statusCode: status, challengeState: challenge, data: body });
    } };
}

test('only an active native read announces confirmation, not opening or dismissing the sheet', async () => {
  const { f, coordinator, root, reads, evidence, reply } = fixture();
  const State = f.run('ChallengeRecoveryState');
  const history = [];
  f.run('ChallengeRecoveryEventBus').subscribeState(state => history.push(state));
  assert.equal(coordinator.getState(), State.AWAITING_SHEET);
  assert.equal(reads(), 0);
  const task = root.handleChallengeResolved(evidence());
  assert.equal(reads(), 1);
  assert.equal(coordinator.getState(), State.CONFIRMING);
  rootSheetDisappear(f, root)();
  assert.deepEqual(history, [State.CONFIRMING]);
  reply(403, 'challenge'); await task;
  assert.deepEqual(history, [State.CONFIRMING, State.DISMISSED]);
});

test('a reset during the confirmation notification cannot dispatch an obsolete read', async () => {
  const { f, coordinator, reads } = fixture();
  const State = f.run('ChallengeRecoveryState');
  f.run('ChallengeRecoveryEventBus').subscribeState(state => {
    if (state === State.CONFIRMING) coordinator.resetForSiteSwitch();
  });
  const check = coordinator.notifySheetResolved();
  assert.equal(reads(), 0);
  assert.equal(await check, undefined);
  assert.equal(coordinator.getState(), State.IDLE);
});

for (const phase of ['before dispatch', 'in flight', 'after read', 'new proof']) {
  test(`a change of visible verification ${phase} cannot publish native recovery`, async () => {
    const f = fixture();
    const proof = f.f.run('NativeClearanceContext');
    const State = f.f.run('ChallengeRecoveryState');
    if (phase === 'before dispatch') {
      f.f.run('ChallengeRecoveryEventBus').subscribeState(state => {
        if (state === State.CONFIRMING) proof.networkChanged();
      });
    }
    const pending = f.root.handleChallengeResolved(f.evidence());
    assert.equal(f.reads(), phase === 'before dispatch' ? 0 : 1);
    if (phase !== 'before dispatch') {
      if (phase === 'in flight') proof.networkChanged();
      if (phase === 'new proof') assert.ok(proof.accept({ ...f.evidence(), value: 'next-proof' }));
      f.reply(200, '{"topic_list":{"topics":[]}}');
      if (phase === 'after read') queueMicrotask(() => proof.networkChanged());
    }
    const diagnostic = await pending;
    assert.deepEqual(f.recovered, []);
    assert.equal(f.coordinator.getState(), State.DISMISSED);
    assert.equal(f.timers.size, 0);
    assert.match(diagnostic, /原生复核|失效/);
    assert.deepEqual(f.notices, []);
    assert.equal(f.root.isSheetVisible, true);
  });
}

for (const kind of ['challenge', 'login']) {
  test(`${kind} keeps the exiting sheet content stable and rejects a second opening until disappearance`, async () => {
    const { f, root, reads, evidence } = fixture();
    const drawn = [];
    f.context.SessionEventBus = { getCurrentVersion: () => 1 };
    f.context.CfChallengePage = () => drawn.push('challenge');
    f.context.LoginPage = () => drawn.push('login');
    root.loginAttemptSequence = 1;
    if (kind === 'login') root.activeSheet = 1;
    const disappear = rootSheetDisappear(f, root);
    root.RootSheetBuilder();
    if (kind === 'challenge') root.closeChallengePage(); else root.closeLoginPage();
    assert.equal(root.isSheetVisible, false);
    root.RootSheetBuilder();
    assert.deepEqual(drawn, [kind, kind], 'emptying the sheet before onDisappear strands the modal on API 26');
    await root.handleChallengeResolved(evidence());
    assert.equal(reads(), 0);
    root.openLoginPage(); root.openChallengeSheet(true);
    assert.equal(root.isSheetVisible, false, 'another sheet cannot take over during dismissal');
    disappear(); root.RootSheetBuilder();
    assert.deepEqual(drawn, [kind, kind], 'no content after dismissal');
    root.openChallengeSheet(true);
    assert.equal(root.isSheetVisible, true);
  });
}

for (const origin of ['home', 'search', 'background', 'retired', 'closed-search']) {
  test(`challenge DoH from ${origin}: wait for sheet dismissal, then use only the visible stack`, () => {
    const { f, coordinator, root, reads } = fixture();
    const routes = [], sheets = [], searchRoutes = [];
    const source = readEts('views/pages/RootTabPage');
    const onDisappear = rootSheetDisappear(f, root);
    f.context.AppStateEventBus = { isForeground: () => origin !== 'background' };
    root.canPresentRoute = f.run(`(class Host { ${method(source, 'canPresentRoute')} }).prototype.canPresentRoute`);
    root.searchFlowMounted = root.showSearchFlow = origin === 'search' || origin === 'closed-search';
    f.load('navigation/AppRoutes');
    f.context.NavPathInfo = class { constructor(name, param) { Object.assign(this, { name, param }); } };
    f.context.CfChallengePage = props => sheets.push(props);
    f.context.LoginPage = () => assert.fail('a dismissed sheet must not initialize login');
    root.navPathStack = { pushPath: route => routes.push(route) };
    root.searchNavPathStack = { pushPath: route => searchRoutes.push(route) };
    root.RootSheetBuilder();
    const open = sheets[0].onOpenDoh;
    assert.equal(typeof open, 'function');
    open(); open(); root.RootSheetBuilder();
    assert.equal(root.isSheetVisible, false);
    assert.equal(routes.length + searchRoutes.length, 0, 'the closing modal still owns input');
    if (origin === 'retired') root.activeRoot = false;
    if (origin === 'closed-search') root.searchFlowMounted = root.showSearchFlow = false;
    onDisappear(); onDisappear();
    assert.equal(coordinator.getState(), f.run('ChallengeRecoveryState.DISMISSED'));
    assert.equal(routes.length, origin === 'home' ? 1 : 0);
    assert.equal(searchRoutes.length, origin === 'search' ? 1 : 0);
    for (const route of [...routes, ...searchRoutes]) {
      assert.equal(route.name, f.run('AppRouteName.DOH_SETTINGS'));
      assert.equal(route.param.source, 'challenge');
    }
    assert.equal(reads(), 0);
  });
}

for (const [label, status, body, passed] of [
  ['challenge', 403, '<html>challenge</html>', false],
  ['HTML success', 200, '<html>ok</html>', false],
  ['unrelated JSON', 200, '{}', false],
  ['valid topic list', 200, '{"topic_list":{"topics":[]}}', true]
]) test('visible page signal is confirmed by native topic JSON: ' + label, async () => {
  const f = fixture();
  const task = f.root.handleChallengeResolved(f.evidence());
  assert.equal(f.reads(), 1);
  assert.deepEqual(f.recovered, []);
  assert.deepEqual(f.notices, []);
  assert.equal(f.root.isSheetVisible, true, 'manual confirmation keeps the visible page until the read passes');
  assert.equal(f.dnsReads.length, 1, 'Root always supplies its selected public DNS policy');
  f.reply(status, body);
  const diagnostic = await task;
  assert.equal(f.recovered.length, passed ? 1 : 0);
  assert.equal(f.coordinator.getState(), passed ? 3 : 4);
  assert.equal(f.root.isSheetVisible, !passed);
  if (passed) { assert.equal(diagnostic, ''); assert.match(f.notices.at(-1), /原生.*恢复/); }
  else { assert.match(diagnostic, /原生复核/); assert.deepEqual(f.notices, []); }
});

test('duplicate page signals share no extra probe or success and a reset invalidates its held response', async () => {
  const f = fixture();
  const first = f.root.handleChallengeResolved(f.evidence());
  const duplicate = f.root.handleChallengeResolved(f.evidence());
  assert.equal(f.reads(), 1);
  f.coordinator.resetForSiteSwitch(); f.f.context.CurrentSite.epoch++;
  f.reply(200, '{"topic_list":{"topics":[]}}');
  await Promise.all([first, duplicate]);
  assert.deepEqual(f.recovered, []); assert.deepEqual(f.notices, []);
  assert.equal(f.coordinator.getState(), 0); assert.equal(f.timers.size, 0);
});

test('destruction invalidates a pending native verification result', async () => {
  const f = fixture();
  const task = f.root.handleChallengeResolved(f.evidence());
  f.root.activeRoot = false; f.coordinator.dispose();
  f.reply(200, '{"topic_list":{"topics":[]}}'); await task;
  assert.deepEqual(f.recovered, []); assert.deepEqual(f.notices, []);
});

test('a late visible verification callback cannot consume or close the login sheet', async () => {
  const f = fixture();
  f.root.closeChallengePage(); rootSheetDisappear(f.f, f.root)();
  f.root.activeSheet = 1; f.root.isSheetVisible = true;
  const previous = f.f.run('NativeClearanceContext.generation()');
  await f.root.handleChallengeResolved(f.evidence());
  assert.equal(f.root.activeSheet, 1); assert.equal(f.root.isSheetVisible, true);
  assert.equal(f.f.run('NativeClearanceContext.generation()'), previous);
  assert.equal(f.reads(), 0); assert.deepEqual(f.notices, []);
});

test('a manual action during a native confirmation cannot reopen an unowned sheet', async () => {
  const f = fixture();
  const confirmation = f.root.handleChallengeResolved(f.evidence());
  f.root.closeChallengePage(); rootSheetDisappear(f.f, f.root)();
  f.root.openChallengeSheet(true);
  assert.equal(f.root.isSheetVisible, false);
  assert.equal(f.reads(), 1);
  f.reply(403, 'challenge'); await confirmation;
  f.root.openChallengeSheet(true);
  assert.equal(f.root.isSheetVisible, true); assert.equal(f.root.activeSheet, 2);
  assert.equal(f.reads(), 1, 'manual reopening must wait for visible completion');
});

test('a cancelled sheet leaves no timer or background work and can reopen immediately', async () => {
  const f = fixture();
  f.root.closeChallengePage(); rootSheetDisappear(f.f, f.root)();
  assert.equal(f.timers.size, 0); assert.equal(f.reads(), 0);
  assert.equal(await f.coordinator.notifySheetResolved(), undefined);
  f.root.openChallengeSheet(true); f.root.openChallengeSheet(true);
  assert.equal(f.root.isSheetVisible, true); assert.equal(f.root.activeSheet, 2);
  assert.equal(f.timers.size, 0); assert.equal(f.reads(), 0);
  assert.deepEqual(f.recovered, []);
});

test('a manual click during cooldown opens a visible sheet without retrying the list', async () => {
  const f = fixture();
  const confirmation = f.root.handleChallengeResolved(f.evidence());
  f.reply(200, '{"topic_list":{"topics":[]}}'); await confirmation;
  rootSheetDisappear(f.f, f.root)();
  f.root.openChallengeSheet(true);
  assert.equal(f.root.isSheetVisible, true); assert.equal(f.root.activeSheet, 2);
  assert.equal(f.coordinator.getState(), 2); assert.equal(f.timers.size, 0);
  assert.equal(f.reads(), 1); assert.deepEqual(f.recovered, [true]);
});
