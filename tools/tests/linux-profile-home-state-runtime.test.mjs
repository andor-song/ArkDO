import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/views/pages/', import.meta.url);
const sources = Object.fromEntries(['HomePage', 'UserProfilePage', 'ProfilePage'].map(name => [name, readFileSync(new URL(`${name}.ets`, root), 'utf8')]));
const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const success = data => ({ success: true, data, statusCode: 200 });
const failure = { success: false, statusCode: 0, error: { message: 'timeout' } };
const topics = id => success({ topics: [{ id }], hasMore: true });
const summary = id => ({ stats: { topicCount: id }, topTopics: [], topReplies: [], topBadges: [], mostRepliedToUsers: [] });

function closing(source, start, open = '{', close = '}') {
  let depth = 0, quote = '', comment = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i], next = source[i + 1];
    if (comment === '//') { if (char === '\n') comment = ''; continue; }
    if (comment === '/*') { if (char === '*' && next === '/') { comment = ''; i++; } continue; }
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; continue; }
    if (char === '/' && (next === '/' || next === '*')) { comment = char + next; i++; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced source at ${start}`);
}

function method(source, name) {
  const match = new RegExp(`^  (?:private |public )?(?:async )?${name}\\(`, 'm').exec(source);
  if (!match) return '';
  const brace = source.indexOf('{', match.index);
  return source.slice(match.index, closing(source, brace) + 1).replace(/^  private /, '  ');
}

function load(name, names, globals) {
  const context = vm.createContext({ Log: { i() {}, w() {}, e() {} }, LOG_TAG: '', DIAG_TAG: '', clearTimeout() {}, ...globals });
  if (name === 'ProfilePage') {
    // The data-only harness does not call aboutToAppear, but it must still
    // construct the real lifecycle field used by the production teardown.
    for (const path of ['session/AppStateEventBus', 'credit/CreditReadLifecycle']) {
      const source = readFileSync(new URL(`../../entry/src/main/ets/services/${path}.ets`, import.meta.url), 'utf8');
      const className = path.split('/').at(-1);
      const body = source.replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
      context[className] = vm.runInContext(stripTypeScriptTypes(`(() => {${body}\nreturn ${className};})()`, { mode: 'transform' }), context);
    }
  }
  const moduleState = sources[name].match(/^(?:let|const) privateComposerOwner\w*: number = \d+;/gm) || [];
  const enums = sources[name].match(/enum LdcEntryPhase \{[\s\S]*?\n\}/)?.[0] || '';
  const code = `${enums}\n${moduleState.join('\n')}\nclass Page {${names.map(n => method(sources[name], n)).join('\n')}}; Page`;
  return { context, Page: vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context) };
}

function homeFixture() {
  const requests = [], rows = [];
  const { Page } = load('HomePage', ['handleApplyDraftQuery', 'resetAndReload', 'refreshLatestTopics', 'loadMoreTopics',
    'fetchTopicPage', 'runPendingSessionRefresh', 'runPendingIncomingRefresh', 'handleSessionChanged', 'aboutToDisappear',
    'handleArkWebReadyChanged', 'handleHostReadyEpoch'], {
    cloneTopicListQuery: x => ({ ...x }), sameTopicListQuery: (a, b) => a.filter === b.filter,
    partitionPinnedFirst: x => x, friendlyFailure: () => '连接失败，请重试', rawFailure: () => 'timeout',
    emptyStateForFeed: () => ({ title: 'empty', subtitle: '' }),
    TopicService: class { getQueryPage(query, page) { const task = deferred(); requests.push({ query: { ...query }, page, ...task }); return task.promise; } }
  });
  const page = Object.assign(new Page(), {
    pageActive: true, listQueryEpoch: 0, listRequestEpoch: 0, pendingListRefresh: false, pendingSessionRefresh: false,
    pendingIncomingRefresh: false, handledSessionVersion: 0, listQuery: { filter: 'A' }, draftQuery: { filter: 'A' },
    topics: [], topicListVersion: 0, currentPage: 0, hasMore: true, loadFailed: false, isInitialLoading: false,
    isRefreshing: false, isLoadingMore: false, isLoadingIncoming: false, incomingInsertEpoch: 0, incomingInsertTimerId: -1,
    bridge: { canFetch: () => true }, isArkWebReady: true, hostReadyEpoch: 0,
    topicDataSource: { reset(items) { rows.splice(0, rows.length, ...items); }, appendUnique(items) { rows.push(...items); }, getAll: () => [...rows] },
    clearIncomingTopicsState() { this.isLoadingIncoming = false; this.pendingIncomingRefresh = false; },
    loadSiteMetadataIfNeeded() {}, onSessionRecheck() {}, currentFeedTitle: () => 'topics', checkVersionAnnouncement() {}
  });
  return { page, requests };
}

for (const outcome of ['success', 'failure', 'throw']) {
  test(`Home coalesces A → B → C when A ends in ${outcome}`, async () => {
    const { page, requests } = homeFixture();
    const first = page.refreshLatestTopics();
    page.draftQuery = { filter: 'B' }; page.handleApplyDraftQuery();
    page.draftQuery = { filter: 'C' }; page.handleApplyDraftQuery();
    if (outcome === 'throw') requests[0].reject(new Error('transport failure'));
    else requests[0].resolve(outcome === 'success' ? topics(1) : failure);
    await first.catch(() => {}); await settle();
    assert.deepEqual(requests.map(r => r.query.filter), ['A', 'C'], 'the latest filter must run after the in-flight request');
    assert.deepEqual(Array.from(page.topics), [], 'stale data must never become visible under C');
    requests[1].resolve(topics(3)); await settle();
    assert.deepEqual(Array.from(page.topics, t => t.id), [3]);
    assert.equal(page.isInitialLoading, false);
  });
}

test('Home drops an old page and starts the latest filter after pagination settles', async () => {
  const { page, requests } = homeFixture();
  page.topics = [{ id: 10 }]; page.topicDataSource.reset(page.topics);
  const oldPage = page.loadMoreTopics();
  page.draftQuery = { filter: 'C' }; page.handleApplyDraftQuery();
  requests[0].resolve(topics(11)); await oldPage; await settle();
  assert.deepEqual(Array.from(page.topics), []);
  assert.equal(requests[1]?.query.filter, 'C');
  requests[1].resolve(topics(30)); await settle();
  assert.deepEqual(Array.from(page.topics, t => t.id), [30]);
  assert.equal(page.currentPage, 0);
});

test('Home invalidates old-session results before refreshing with the new session', async () => {
  const { page, requests } = homeFixture();
  const first = page.refreshLatestTopics(); page.handleSessionChanged(1);
  requests[0].resolve(topics(1)); await first; await settle();
  assert.deepEqual(Array.from(page.topics), []);
  assert.equal(requests.length, 2);
  requests[1].resolve(topics(2)); await settle();
  assert.deepEqual(Array.from(page.topics, t => t.id), [2]);
});

test('Home disposal drops completion and queued work', async () => {
  const { page, requests } = homeFixture();
  const first = page.refreshLatestTopics();
  page.draftQuery = { filter: 'C' }; page.handleApplyDraftQuery();
  page.aboutToDisappear(); requests[0].resolve(topics(1)); await first; await settle();
  assert.deepEqual(Array.from(page.topics), []);
  assert.equal(requests.length, 1);
  assert.equal(page.isInitialLoading, false);
});

test('Home request-environment timeout gives a retryable error without an executor', async () => {
  const { page } = homeFixture(); page.bridge.canFetch = () => false;
  await page.refreshLatestTopics();
  assert.equal(page.loadFailed, true);
  assert.match(page.listMessage, /重试/);
});

test('Home mounted preparation branch reacts to host readiness and failure state', () => {
  const source = sources.HomePage;
  const start = source.indexOf("Text('准备环境中...");
  const before = source.slice(0, start);
  const conditionStart = before.lastIndexOf('if (') + 3;
  const condition = source.slice(conditionStart + 1, closing(source, conditionStart, '(', ')'));
  const choose = new Function(`return (${condition}) ? 'preparing' : 'load-state'`);
  const reactive = new Set([...source.matchAll(/@(?:State|Prop)[^\n]*?\b(?:private )?(\w+)(?:\??):/g)].map(m => m[1]));
  const observed = new Set(); let canFetch = false;
  const state = { bridge: { canFetch: () => canFetch }, isArkWebReady: false, isInitialLoading: false, loadFailed: false, hostReadyEpoch: 0 };
  const view = new Proxy(state, { get(target, key) { if (reactive.has(key)) observed.add(key); return target[key]; } });
  let visible = choose.call(view);
  assert.equal(visible, 'preparing');
  canFetch = true; state.isArkWebReady = true;
  if (observed.has('isArkWebReady')) visible = choose.call(view);
  assert.equal(visible, 'load-state', 'mounted If must subscribe to a reactive readiness field');
  state.loadFailed = true; canFetch = false;
  assert.equal(choose.call(view), 'load-state', 'a failed request cannot return to endless preparation');
});

function profileFixture(name = 'UserProfilePage') {
  const calls = [], cache = new Map(), storage = new Map();
  const service = {};
  for (const method of ['getProfileDetail', 'getSummary', 'getRecentActivity', 'getActivity']) {
    service[method] = username => { const task = deferred(); calls.push({ method, username, ...task }); return task.promise; };
  }
  const { Page, context } = load(name, ['loadProfileData', 'loadDetail', 'loadSummary', 'loadActivity', 'ensureLikedLoaded',
    'aboutToAppear', 'openRelationSheet', 'closeRelationSheet', 'consumeOverlayBack',
    'resetProfileData', 'resetLdcEntry', 'pauseLdcEntry', 'aboutToDisappear', 'openPrivateMessage', 'closePrivateComposer', 'releasePrivateComposerOwner',
    'privateRecipientId', 'ProfileMessage'], {
    UserProfileCache: { getDetail: () => undefined, getSummary: () => undefined, getActivity: () => undefined,
      setDetail: (u, v) => cache.set(`detail:${u}`, v), setSummary: (u, v) => cache.set(`summary:${u}`, v), setActivity: (u, v) => cache.set(`activity:${u}`, v) },
    UserProfileService: class { constructor() { return service; } }, UserRelationService: class {},
    friendlyFailure: () => '加载失败，请重试', AppStorage: { setOrCreate: (k, v) => storage.set(k, v) },
    PROFILE_PM_VISIBLE_KEY: 'pm-visible', LoginGate: { ensureLoggedIn: () => true }, Curve: { EaseOut: 1 },
    TransitionEffect: { OPACITY: { animation() {} } }, promptToast() {},
    PrivateMessageComposePage: props => { storage.set('pm', props); return { transition() {} }; }
  });
  function make() {
    return Object.assign(new Page(), { username: 'alice', loadedUsername: '', loadedProfileUsername: '', profileEpoch: 0,
      profileDetail: undefined, summary: undefined, summaryStats: undefined, recentActivity: [], likedActivity: [],
      detailLoading: false, detailFailed: false, summaryLoading: false, summaryFailed: false,
      activityLoading: false, activityFailed: false, activityLoaded: false, likedLoading: false, likedFailed: false, likedLoaded: false,
      privateComposerOwnerId: 0, showPrivateComposer: false, seedUserId: 42, isRouteActive: () => true,
      ...(name === 'ProfilePage' ? { ldcLifecycle: new context.CreditReadLifecycle(), ldcGeneration: 0,
        ldcLoading: false, ldcStale: false, ldcActive: false } : {}),
      loadCategories() {}, syncRelationState() {}, getUIContext: () => ({ animateTo: (_o, callback) => callback() }) });
  }
  const page = make();
  const start = (username = 'alice') => { page.username = username; page.loadProfileData(username); };
  return { page, calls, start, storage, make, context };
}

function lowerBuilders(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Column|Row|Text|Button)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const last = closing(source, block);
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [last, last + 1, '})']);
  }
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + replacement + source.slice(end);
  return source;
}

function renderProfile(page, name, segment) {
  const visible = [], buttons = [];
  const modifiers = new Proxy({}, { get: (_o, key) => (...args) => { if (key === 'onClick') buttons.push(args[0]); return modifiers; } });
  const component = (...args) => { if (typeof args.at(-1) === 'function') args.at(-1)(); return modifiers; };
  const globals = { Column: component, Row: component, Text: text => { visible.push(text); return modifiers; }, LoadingProgress: () => { visible.push('spinner'); return modifiers; },
    $r: x => x, FlexAlign: { Center: 1 }, CARD_PADDING: 16, STATS_AREA_HEIGHT: 80,
    SEGMENT_TOP_TOPICS: 0, SEGMENT_TOP_REPLIES: 1, SEGMENT_RECENT: 2, SEGMENT_LIKED: 3 };
  let builder;
  if (segment !== undefined) builder = method(sources[name], 'SegmentList');
  else if (segment === undefined) {
    const source = sources[name], start = source.indexOf('// 统计区固定高度:', source.indexOf(name === 'ProfilePage' ? 'private LoggedInContent()' : 'private IdentityCard()'));
    const stop = name === 'ProfilePage' ? source.indexOf('// 卡片 2:', start) : source.indexOf('// 简介里的一个行内节点', start);
    let body = source.slice(start, stop);
    body = body.slice(0, body.lastIndexOf(name === 'ProfilePage' ? '\n      }' : '\n    }'));
    builder = `Render() { ${body} }`;
  }
  const context = vm.createContext(globals);
  const code = `class Render { ${lowerBuilders(builder)} ${lowerBuilders(method(sources[name], 'RetryHint'))} }; Render`;
  const Render = vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context);
  const target = Object.assign(new Render(), page, { accent: { color: '#1264C5' }, selectedSegment: segment, EmptyHint: text => visible.push(text), StatsGrid: () => visible.push('stats'),
    getTopTopics: () => [], getTopReplies: () => [], getUsername: () => page.username, loadProfileData: () => page.loadProfileData(page.username),
    ensureLikedLoaded: () => page.ensureLikedLoaded() });
  if (segment !== undefined) target.SegmentList(); else target.Render();
  return { visible, buttons };
}

for (const name of ['UserProfilePage', 'ProfilePage']) {
  test(`${name} summary failure renders a retry control and keeps successful stats`, () => {
    const view = profileFixture(name); view.page.summaryFailed = true;
    let rendered = renderProfile(view.page, name);
    assert.ok(rendered.visible.some(text => typeof text === 'string' && text.includes('重试')));
    assert.ok(!rendered.visible.includes('spinner'));
    assert.equal(rendered.buttons.length, 1);
    rendered.buttons[0](); assert.equal(view.calls.length, 3, 'the rendered retry is wired to the real loader');
    view.page.summary = summary(2); view.page.summaryStats = summary(2).stats; view.page.summaryFailed = true;
    rendered = renderProfile(view.page, name);
    assert.ok(rendered.visible.includes('stats'));
    assert.ok(rendered.visible.some(text => typeof text === 'string' && text.includes('重试')));
  });
}

test('UserProfile liked failure renders retry instead of a fake empty result', () => {
  const view = profileFixture(); view.start(); view.page.likedFailed = true;
  const rendered = renderProfile(view.page, 'UserProfilePage', 3);
  assert.ok(rendered.visible.some(text => typeof text === 'string' && text.includes('重试')));
  assert.ok(!rendered.visible.includes('还没有赞过'));
  rendered.buttons[0](); assert.equal(view.calls[3].method, 'getActivity');
});

test('Profile badges distinguish failed summary from a successful empty summary', () => {
  const source = sources.ProfilePage;
  const start = source.indexOf('        if (this.topBadges.length > 0)');
  const end = source.indexOf('\n      }\n      .cardStyle()', start);
  const shown = [];
  const modifiers = new Proxy({}, { get: () => () => modifiers });
  const context = vm.createContext({ Text: text => { shown.push(text); return modifiers; }, $r: x => x, CARD_PADDING: 16 });
  const render = vm.runInContext(stripTypeScriptTypes(`(function() {${lowerBuilders(source.slice(start, end))}})`, { mode: 'transform' }), context);
  const page = { topBadges: [], summaryFailed: true, summaryStats: undefined, RetryHint: message => shown.push(message) };
  render.call(page);
  assert.ok(shown.some(text => text.includes('重试')));
  assert.ok(!shown.includes('暂无徽章'));
  shown.length = 0; page.summaryFailed = false; page.summaryStats = {};
  render.call(page); assert.ok(shown.includes('暂无徽章'));
});

for (const name of ['UserProfilePage', 'ProfilePage']) {
  test(`${name} retries failed summary while retaining successful detail and activity`, async () => {
    const view = profileFixture(name); view.start();
    view.calls[0].resolve(success({ id: 1 })); view.calls[1].resolve(failure); view.calls[2].resolve(success([{ topicId: 4 }])); await settle();
    assert.equal(view.page.summaryFailed, true);
    assert.equal(view.page.summaryLoading, false);
    view.start();
    assert.deepEqual(view.calls.slice(3).map(c => c.method), ['getSummary']);
    assert.equal(view.page.profileDetail.id, 1);
    assert.equal(view.page.recentActivity[0].topicId, 4);
    view.calls[3].resolve(success(summary(9))); await settle();
    assert.equal(view.page.summaryFailed, false);
    assert.equal((view.page.summary?.stats ?? view.page.summaryStats).topicCount, 9);
  });
  test(`${name} rejected summary releases loading and can retry`, async () => {
    const view = profileFixture(name); view.start();
    view.calls[0].resolve(success({ id: 1 })); view.calls[1].resolve(failure); view.calls[2].resolve(success([])); await settle();
    assert.equal(view.page.summaryFailed, true);
    const task = view.page.loadSummary({ getSummary: () => Promise.reject(new Error('offline')) }, 'alice');
    await task.catch(() => {});
    assert.equal(view.page.summaryFailed, true);
    assert.equal(view.page.summaryLoading, false);
  });
  test(`${name} ignores an old response after identity A → B → A`, async () => {
    const view = profileFixture(name); view.start(); view.start('bob'); view.start('alice');
    view.calls[7].resolve(success(summary(30))); await settle();
    view.calls[1].resolve(success(summary(10))); await settle();
    assert.equal((view.page.summary?.stats ?? view.page.summaryStats).topicCount, 30);
  });
  test(`${name} detail and activity failures retry only their failed blocks`, async () => {
    const view = profileFixture(name); view.start();
    view.calls[0].resolve(failure); view.calls[1].resolve(success(summary(20))); view.calls[2].resolve(failure); await settle();
    assert.equal(view.page.detailFailed, true); assert.equal(view.page.activityFailed, true);
    assert.equal(view.page.activityLoaded, false);
    view.start();
    assert.deepEqual(view.calls.slice(3).map(c => c.method), ['getProfileDetail', 'getRecentActivity']);
    assert.equal((view.page.summary?.stats ?? view.page.summaryStats).topicCount, 20);
    view.calls[3].resolve(success({ id: 2 })); view.calls[4].resolve(success([])); await settle();
    assert.equal(view.page.detailFailed, false); assert.equal(view.page.activityFailed, false);
    assert.equal(view.page.activityLoaded, true);
  });
  test(`${name} disposal invalidates responses and reentry permits fresh loads`, async () => {
    const view = profileFixture(name); view.start(); view.page.aboutToDisappear();
    view.calls[1].resolve(success(summary(1))); await settle();
    assert.equal(view.page.summaryStats ?? view.page.summary, undefined);
    view.start(); assert.equal(view.calls.length, 6);
    view.calls[4].resolve(success(summary(2))); await settle();
    assert.equal((view.page.summary?.stats ?? view.page.summaryStats).topicCount, 2);
  });
}

test('UserProfile liked failure stays retryable and a success is distinct from empty', async () => {
  const view = profileFixture(); view.start();
  const first = view.page.ensureLikedLoaded();
  assert.equal(view.page.likedLoaded, false);
  view.calls[3].resolve(failure); await first;
  assert.equal(view.page.likedFailed, true);
  const retry = view.page.ensureLikedLoaded();
  view.calls[4].resolve(success({ items: [{ topicId: 12 }] })); await retry;
  assert.equal(view.page.likedFailed, false);
  assert.equal(view.page.likedLoaded, true);
  assert.equal(view.page.likedActivity[0].topicId, 12);
});

test('UserProfile liked response captures its requested identity', async () => {
  const view = profileFixture(); view.start(); const first = view.page.ensureLikedLoaded();
  view.start('bob'); view.calls[3].resolve(success({ items: [{ topicId: 12 }] })); await first;
  assert.deepEqual(Array.from(view.page.likedActivity), []);
  assert.equal(view.page.likedLoaded, false);
});

test('UserProfile disposal only clears the PM marker owned by that instance', () => {
  const view = profileFixture(); const second = view.make();
  view.page.openPrivateMessage(); second.openPrivateMessage();
  view.page.aboutToDisappear?.();
  assert.equal(view.storage.get('pm-visible'), true, 'older owner cannot clear a later composer');
  second.aboutToDisappear?.();
  assert.equal(view.storage.get('pm-visible'), false, 'the active owner must clear its marker');
});

test('profile Back dismisses the foreground relation panel without touching the PM under it', () => {
  const { page, storage } = profileFixture(); let back, prompts = 0;
  page.registerOverlayBack = handler => { back = handler; return () => { back = undefined; }; };
  page.aboutToAppear(); page.openPrivateMessage();
  page.ProfileMessage(page.privateComposerOwnerId, page.username, page.privateRecipientId());
  storage.get('pm').registerBack(() => prompts++);
  page.openRelationSheet(); assert.equal(page.showRelationSheet, true);
  assert.equal(back?.() ?? false, true); assert.equal(page.showRelationSheet, false); assert.equal(prompts, 0);
  assert.equal(back(), true); assert.equal(prompts, 1);
  storage.get('pm').onBack(); assert.equal(back(), false);
  page.aboutToDisappear(); assert.equal(back, undefined);
});

test('a covered private editor cannot close but resumes after a second editor leaves', () => {
  const v = profileFixture(), first = v.page, second = v.make(); let top = first;
  const open = page => {
    page.isRouteActive = () => top === page;
    page.openPrivateMessage(); page.ProfileMessage(page.privateComposerOwnerId, page.username, page.privateRecipientId());
    return v.storage.get('pm');
  };
  const a = open(first); top = second;
  a.onBack(); assert.equal(first.showPrivateComposer, true);
  const b = open(second); assert.equal(a.isRouteActive(), false); assert.ok(b.isRouteActive());
  b.onBack(); top = first;
  assert.ok(a.isRouteActive()); assert.equal(v.storage.get('pm-visible'), true);
  second.aboutToDisappear(); b.onBack(); assert.ok(a.isRouteActive());
  a.onBack(); assert.equal(v.storage.get('pm-visible'), false);
});

test('closing the newest private overlay first preserves the older draft marker', () => {
  const v = profileFixture(), second = v.make();
  v.page.openPrivateMessage(); second.openPrivateMessage(); second.aboutToDisappear();
  assert.equal(v.storage.get('pm-visible'), true);
  v.page.aboutToDisappear(); assert.equal(v.storage.get('pm-visible'), false);
});

test('UserProfile never opens an unbound message for an unknown or changed identity', () => {
  const { page } = profileFixture(); page.seedUserId = 0; page.openPrivateMessage();
  assert.equal(page.showPrivateComposer, false);
  page.profileDetail = { id: 42, username: 'carol' }; page.openPrivateMessage();
  assert.equal(page.showPrivateComposer, false);
  page.seedUserId = 7; page.profileDetail = { id: 42, username: 'alice' }; page.openPrivateMessage();
  assert.equal(page.showPrivateComposer, false);
});

test('UserProfile delegates back and identity to the current private draft only', () => {
  const { page, storage } = profileFixture(); let backs = 0;
  const open = () => {
    page.openPrivateMessage(); assert.ok(page.showPrivateComposer);
    assert.ok(page.ProfileMessage, 'the profile must host the protected editor');
    page.ProfileMessage(page.privateComposerOwnerId, page.username, page.privateRecipientId());
    return storage.get('pm');
  };
  const first = open(); assert.equal(first.fixedRecipientId, 42); assert.equal(first.initialRecipient, 'alice');
  assert.ok(page.consumeOverlayBack()); assert.ok(page.showPrivateComposer, 'mounting editor cannot be discarded');
  first.registerBack(() => backs++); page.consumeOverlayBack();
  assert.equal(backs, 1); assert.ok(page.showPrivateComposer); first.onBack();
  const second = open(); first.onBack(); assert.equal(first.isRouteActive(), false);
  assert.ok(second.isRouteActive()); assert.ok(second.matchesRecipient());
  page.profileDetail = { id: 43, username: 'alice' }; assert.equal(second.matchesRecipient(), false);
  second.onBack(); assert.equal(page.showPrivateComposer, false);
});
