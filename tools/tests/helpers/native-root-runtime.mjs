import assert from 'node:assert/strict';
import { TextEncoder } from 'node:util';
import { rootSheetDisappear, method, readEts } from './arkui-vm.mjs';
import { startupFixture, fixture as accountFixture, renderLoginPage, alice, json, settle } from './native-root-account.mjs';

export const html = (user = alice) => ({ statusCode: 200, headers: { 'content-type': 'text/html' },
  body: new TextEncoder().encode('<html><head></head><body><div id="data-preloaded" data-preloaded=\'' +
    JSON.stringify({ currentUser: user, siteSettings: {} }) + '\'></div></body></html>').buffer });
export const plain = value => JSON.parse(JSON.stringify(value));

// Root -> real session/vault/Bridge -> real bus/adapter/parser/RCP. Only SDK I/O,
// storage, clock and unrelated push/UI effects are controlled. Root's production
// rejection/challenge consumers, recovery coordinator and notification service
// stay attached: a terminal engine alone cannot prove the absence of auto I/O.
export async function nativeRootRuntime(t, native = true, snapshot = alice) {
  const f = native ? await startupFixture(snapshot) : accountFixture();
  let now = 0, timerId = 0;
  const timers = new Map(), events = [], challenges = [], rejections = [], polls = [];
  const intervals = [], rejectionTasks = [];
  const recovery = { get reloads() { return f.web.length + f.effects.webInit; }, recovered: 0, windows: 0, windowEnds: 0 };
  f.context.DohManager.applyTransientMode = () => { recovery.windows++; return true; };
  f.context.DohManager.restoreTransientMode = () => { recovery.windowEnds++; };
  const state = { pollReply: () => new Promise(() => {}), bootstrap: () => html(),
    sessionReply: () => json({ current_user: f.config.nativeUser }) };
  f.context.setTimeout = (fn, delay) => {
    timers.set(++timerId, { fn, at: now + delay }); return timerId;
  };
  f.context.clearTimeout = id => { timers.delete(id); f.timers.delete(id); };
  f.context.setInterval = (fn, delay) => {
    intervals.push(delay);
    timers.set(++timerId, { fn, at: now + delay, interval: delay }); return timerId;
  };
  f.context.clearInterval = f.context.clearTimeout;
  f.context.Date = class extends Date { static now() { return now; } };
  f.context.Math = Object.assign(Object.create(Math), { random: () => 0.5 });
  const { load } = f;
  load('navigation/AppRoutes', ['AppRouteName']);
  load('services/session/AppStateEventBus', ['AppStateEventBus']);
  load('services/session/CurrentUserEventBus', ['CurrentUserEventBus']);
  load('services/challenge/ChallengeEventBus', ['ChallengeEventBus']);
  load('services/challenge/ChallengeRecoveryEventBus', ['ChallengeRecoveryEventBus', 'ChallengeRecoveryState']);
  f.context.PUBLIC_ORIGIN = 'https://linux.do';
  load('services/topic/PublicPageValidator', ['headerValue']);
  load('services/network/StrictDohRequest', ['StrictDohRequest']);
  load('services/challenge/ChallengeResolutionProbe', ['ChallengeResolutionProbe']);
  load('services/challenge/ChallengeRecoveryCoordinator', ['ChallengeRecoveryCoordinator']);
  load('services/network/NativeRcpTransport', ['NativeMessageBusTarget', 'NativeRcpTransport', 'NativeTransportCode',
    'NativeTransportError', 'nativeRelativePath', 'nativeHeaderValues']);
  load('services/message/ForumBootstrapParser', ['parseForumBootstrap']);
  load('services/network/NativeMessageBusRcpPort', ['NativeMessageBusRcpPort']);
  load('services/message/MessageBusEventBus', ['MessageBusEventBus', 'parseMessageBusEvent']);
  load('services/message/NativeMessageBus', ['NativeMessageBus']);
  f.context.AMBER = '#eab308'; f.context.SUCCESS_GREEN = '#22c55e';
  load('services/notification/NotificationEventBus', ['NotificationEventBus']);
  load('services/notification/NotificationApi', ['NotificationApi']);
  load('services/notification/NotificationService', ['NotificationService']);
  f.context.MessageBusEventBus.subscribe(event => events.push(plain(event)));
  f.page.unsubscribeSessionRejected = f.context.SessionEventBus.subscribeRejected(event => {
    rejections.push(plain(event));
    rejectionTasks.push(f.page.handleSessionRejected(event));
  });
  if (!native) {
    f.page.unsubscribeSessionChanged = f.context.SessionEventBus.subscribe(version => f.page.handleSessionChanged(version));
  }
  f.page.unsubscribeChallengeRequired = f.context.ChallengeEventBus.subscribe(event => {
    challenges.push(plain(event));
    f.page.handleChallengeRequired(event);
  });
  f.page.unsubscribeAppState = f.context.AppStateEventBus.subscribe(foreground => f.page.handleAppForegroundChanged(foreground));
  const source = readEts('views/pages/RootTabPage');
  const names = ['startNotificationPolling', 'stopNotificationPolling', 'updateSessionWatchdog', 'stopSessionWatchdog'];
  const constants = source.match(/^const (?:LOG_TAG|AUTH_STASH_INTERVAL_MS|SESSION_\w+|NET_SESSION_RECHECK_DEBOUNCE_MS): (?:number|string) = [^;]+;/gm);
  const Type = f.run(`(() => { ${constants.join('\n')}
    class NativeRootSlice { ${names.map(name => method(source, name)).join('\n')} }; return NativeRootSlice; })()`);
  for (const name of names) f.page[name] = Type.prototype[name];
  f.page.sessionWatchdogTimer = -1;
  f.page.notificationService = new f.context.NotificationService(f.bridge);
  // Keep the real manual subscription and recovered-session path. Only count successful confirmations.
  f.page.challengeRecovery = new f.context.ChallengeRecoveryCoordinator(f.bridge,
    () => { recovery.recovered++; f.page.resumeVerifiedSession(); });
  const subscribe = method(source, 'aboutToAppear').match(/if \(!this\.unsubscribeManualChallenge\) \{[\s\S]*?\n    \}/);
  assert.ok(subscribe, 'manual verification subscription must be reachable at startup');
  f.run(`(function() { ${subscribe[0]} })`).call(f.page);
  f.config.nativeReply = request => {
    if (request.url === 'https://linux.do/') return state.bootstrap();
    if (/\/message-bus\/[a-f0-9]{32}\/poll$/.test(request.url)) {
      polls.push(request); return state.pollReply(request);
    }
    if (request.url === 'https://linux.do/session/current.json') return state.sessionReply();
    if (request.url === 'https://linux.do/latest.json') return json({ topic_list: { topics: [] } });
    assert.fail(`unexpected native request ${request.verb} ${request.url}`);
  };
  async function drain() {
    await settle();
    await Promise.all(rejectionTasks);
    await settle();
  }
  t.after(async () => {
    f.page.activeRoot = false;
    f.page.stopNotificationPolling(false);
    f.page.stopSessionWatchdog();
    f.page.challengeRecovery.dispose();
    f.page.resetNativeAccountReads();
    await drain();
    assert.equal(timers.size, 0, 'Root teardown must dispose all native realtime timers');
  });
  return { ...f, state, events, challenges, rejections, polls, timers, intervals, recovery, drain,
    sessionReads: () => f.wire.filter(row => row.url === 'https://linux.do/session/current.json').length,
    async foreground(value) {
      f.context.AppStateEventBus.notifyForegroundChanged(value);
      await drain();
    },
    async start() {
      if (native) { f.page.prepareTransport(); await f.page.nativeSessionTask; }
      else {
        f.page.openLoginPage();
        await renderLoginPage(f).signalLoginSuccess('pageEnd');
        rootSheetDisappear(f)();
        await f.page.nativeSessionTask;
      }
      await drain();
    },
    async advance(ms) {
      const until = now + ms;
      let count = 0;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        assert.ok(++count < 10000, 'bounded clock progress');
        now = next[1].at;
        if (next[1].interval) next[1].at += next[1].interval;
        else timers.delete(next[0]);
        next[1].fn(); await drain();
      }
      now = until; await drain();
    }
  };
}
