// SDK preference failures are controlled; native store and composer methods execute unchanged.
import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
const owner = { baseUrl: 'https://linux.do', userId: 7, draftKey: 'new_topic_recovery_slot' };
const input = { draftKey: 'new_topic_100', sequence: 4, title: 'saved title', reply: 'original unsent text',
  categoryId: 2, tags: [{ id: 3, name: 'test' }], composerTimeMs: 0, typingTimeMs: 0 };
const key = 'draft:["https://linux.do",7,"new_topic_recovery_slot"]';
const raw = JSON.stringify({ version: 1, owner, input });
function fixture(stored = raw) {
  const disk = new Map(stored === undefined ? [] : [[key, stored]]), cache = new Map(disk), effects = { writes: 0, deletes: 0, flushes: 0, reads: 0, readsFail: 0, lookups: 0 };
  const store = { hasSync(k) { effects.lookups++; return cache.has(k); }, getSync(k, fallback) {
    effects.reads++;
    if (effects.readsFail > 0) { effects.readsFail--; throw new Error('SDK unavailable'); }
    return cache.has(k) ? cache.get(k) : fallback;
  }, putSync(k, v) { effects.writes++; cache.set(k, v); }, deleteSync(k) { effects.deletes++; cache.delete(k); },
    flushSync() { effects.flushes++; disk.clear(); for (const [k, v] of cache) disk.set(k, v); } };
  const f = uiFixture({ preferences: { getPreferencesSync: () => store },
    AppConstants: { BASE_URL: 'https://linux.do' }, CurrentSite: { epoch: 1, isCurrentEpoch: e => e === 1 },
    SessionEventBus: { getCurrentVersion: () => 1 }, TextAlign: { Center: 1 }, promptToast() {}, TOAST_SHORT_MS: 1800,
    setTimeout: () => 1, clearTimeout() {} });
  f.load('services/draft/DraftPublishRaceGuard'); f.load('services/draft/DraftRecoveryStore'); f.run('DraftRecoveryStore.init({})');
  const source = readEts('views/pages/ComposerPage');
  f.run(source.slice(0, source.indexOf('@Component')).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, ''));
  const names = ['bindDraftState','isDraftOwnerCurrent','captureDraftInput','scheduleDraftSave','saveDraftNow','drainDraftSaves','draftHasContent','canSubmit','trimmedLength','retryDraftRecovery','DraftRecoveryError'];
  const Page = f.run(`class Composer { ${names.map(n => lower(method(source, n))).join('\n')} }; Composer`);
  const calls = [], page = Object.assign(new Page(), { composeTopic: true, composerActive: true, draftOwnerEpoch: 1,
    draftOwnerSession: 1, draftOwnerUserId: 7, initialDraftKey: '', draftKey: '', draftSequence: 0, title: '', text: '', categoryId: 2,
    selectedTags: [{ id: 3, name: 'test' }], refreshSelectedCategoryVisual() {}, minChars: 1, draftDebounceTimer: -1, appearTimeMs: 0, firstTypeTimeMs: 0,
    getUIContext: () => ({ getHostContext: () => ({}) }), draftService: { async saveTopicDraft(v) { calls.push(v); return { success: false }; } } });
  return { ...f, disk, effects, calls, page, seed(k,v) { disk.set(k,v); cache.set(k,v); }, Store: f.run('DraftRecoveryStore') };
}
for (const invalid of ['{broken', '', 42, '{"version":2}']) test(`unreadable recovery ${JSON.stringify(invalid)} cannot be overwritten or deleted`, () => {
  const f = fixture(invalid);
  assert.equal(f.Store.read(owner), undefined);
  assert.equal(f.Store.save(owner, { ...input, reply: 'replacement' }), false);
  assert.equal(f.Store.clear(owner), false);
  assert.equal(f.disk.get(key), invalid); assert.equal(f.effects.writes, 0); assert.equal(f.effects.deletes, 0);
});
test('transient read failure cannot be implicitly acknowledged by saving, but explicit successful reread unlocks the same owner', () => {
  const f = fixture(); f.effects.readsFail = 1; assert.equal(f.Store.read(owner), undefined);
  assert.equal(f.Store.save(owner, { ...input, reply: 'replacement' }), false);
  assert.equal(f.Store.clear(owner), false); assert.equal(f.disk.get(key), raw);
  assert.equal(f.Store.read(owner).reply, 'original unsent text');
  assert.equal(f.Store.save(owner, { ...input, reply: 'deliberate replacement' }), true);
  assert.equal(JSON.parse(f.disk.get(key)).input.reply, 'deliberate replacement');
});
for (const mode of ['corrupt', 'read-error']) test(`new topic ${mode} cannot autosave or publish before recovery is read`, async () => {
  const f = fixture(mode === 'corrupt' ? '{broken' : raw); if (mode === 'read-error') f.effects.readsFail = 1;
  f.page.bindDraftState();
  Object.assign(f.page, { title: 'new title', text: 'new text' });
  assert.equal(f.page.canSubmit(), false, 'unread recovery must not become an ordinary editable draft');
  f.page.scheduleDraftSave(); await f.page.saveDraftNow();
  assert.deepEqual(f.calls, []); assert.equal(f.effects.writes, 0); assert.equal(f.disk.get(key), mode === 'corrupt' ? '{broken' : raw);
});
test('a confirmed missing recovery remains usable and a failed different owner does not block it', () => {
  const f = fixture('{broken'); f.Store.read(owner);
  const other = { ...owner, userId: 8 };
  assert.equal(f.Store.save(other, { ...input, reply: 'other account draft' }), true);
  assert.equal(f.Store.read(other).reply, 'other account draft'); assert.equal(f.disk.get(key), '{broken');
});
function topicFixture(mode) {
  const f = fixture(); f.load('services/draft/TopicDraftRecovery');
  const toasts = [], timers = new Map(); let timerId = 0;
  const topicOwner = { ...owner, draftKey: 'topic_123' }, topicKey = 'draft:["https://linux.do",7,"topic_123"]';
  const saved = mode === 'corrupt' ? '{broken-topic' : JSON.stringify({ version: 1, owner: topicOwner,
    input: { ...input, draftKey: 'topic_123' }, postId: mode === 'edit' ? 456 : 0,
    originalText: mode === 'edit' ? 'server original text' : '', replyToPostNumber: mode === 'edit' ? 0 : 25 });
  if (mode !== 'missing') f.seed(topicKey, saved); if (mode === 'read-error') f.effects.readsFail = 1;
  const source = readEts('views/pages/TopicDetailPage');
  f.run((source.match(/^let topicComposerOverlay\w*: number = 0;/gm) || []).join('\n'));
  f.context.COMPOSER_OVERLAY_VISIBLE_KEY = 'composer'; f.context.Curve = { Friction: 1 }; f.context.AppStorage = { setOrCreate() {} };
  f.context.LoginGate = { ensureLoggedIn: () => true };
  f.context.CurrentSite.isLinuxDo = true;
  f.context.REPLY_DRAFT_SAVE_DEBOUNCE_MS = 2000;
  f.context.setTimeout = fn => { timers.set(++timerId, fn); return timerId; };
  f.context.clearTimeout = id => timers.delete(id);
  f.load('services/network/NetworkTypes'); f.load('services/network/NetworkResults'); f.load('services/topic/TopicService');
  f.load('models/Draft'); f.load('services/draft/DraftService');
  f.load('services/site/SiteCapabilities'); f.load('services/topic/LotteryTopicRule');
  f.context.friendlyFailure = () => 'failed'; f.context.rawFailure = () => 'failed'; f.context.Log = { i() {} };
  const names = ['restoreRecoverableDraft','currentDraftRecoveryKey','localReplyRecoveryOwner','persistLocalReplyRecovery',
    'storeLocalReplySnapshot','captureDraftSnapshot','draftState','draftRecoveryKey','bindDraftOwner','beginDraftComposer',
    'isDraftOwnerCurrent','localRecoveryInput','localRecoveryMetadata','resetComposerModes','openFullComposer','claimComposerOverlay',
    'submitReply','submitEdit','openComposerForTopic','openComposerForPost','quotePost','openComposerForEdit','openComposerForBoost',
    'scheduleReplyDraftSave','scheduleEditDraftSave','saveReplyDraftNow','saveEditDraftNow','queueDraftSnapshot','persistDraftSnapshot',
    'clearLocalReplySnapshot','closeComposer','flushComposerDraft','clearDraftTimers','releaseComposerOverlay',
    'resolveAuthorName','showsLotteryNotice','getTags'];
  const Page = f.run(`class Detail { ${names.map(n => method(source,n)).join('\n')} }; Detail`);
  const make = () => Object.assign(new Page(), { detail: { id: 123, categoryId: 2 }, currentUser: { id: 7 }, param: { topicId: 123 },
    draftPageActive: true, replyDraftSequence: 4, editingPostId: 0, pendingReplyText: '', pendingReplyTargetPostNumber: 0,
    localDraftReadFailed: false, localDraftWarningShown: false, showComposer: false, showFullComposer: false,
    editingOriginalRaw: '', pendingEditText: '', editLoadingPostId: 0, draftInputRevision: 0,
    replyDraftTimer: -1, editDraftTimer: -1, draftCloseInFlight: false, lotteryTipEnabled: true,
    replyTargetPostNumber: 0, boostTargetPostId: 0, pendingBoostByPostId: new Map(), showComposerToast: text => toasts.push(text),
    bridge: { async postJson(path, body) { f.calls.push({ path, body }); return { success: false, statusCode: 503 }; },
      async putForm(path, body) { f.calls.push({ path, body }); return { success: false, statusCode: 503 }; } },
    getUIContext: () => ({ animateTo: (_o, fn) => fn() }) });
  const makeWithNetworkPorts = () => {
    const page = make();
    for (const verb of ['getJson', 'postForm', 'deleteForm']) page.bridge[verb] = async (path, body) => {
      f.calls.push({ verb, path, body }); return { success: false, statusCode: 503 };
    };
    return page;
  };
  return { ...f, make: makeWithNetworkPorts, topic: makeWithNetworkPorts(), topicOwner, topicKey, saved, toasts, timers };
}
for (const mode of ['corrupt', 'read-error']) test(`topic ${mode} cannot replace an unread reply recovery with new input`, () => {
  const f = topicFixture(mode), page = f.topic;
  page.restoreRecoverableDraft(); page.pendingReplyText = 'new reply after read failed'; page.persistLocalReplyRecovery(false);
  assert.equal(f.effects.writes, 0); assert.equal(f.disk.get(f.topicKey), f.saved);
});
test('rendered explicit new-topic retry restores the complete original snapshot without a write', () => {
  const f = fixture(); f.effects.readsFail = 1; f.page.bindDraftState(); f.page.DraftRecoveryError();
  const button = f.nodes.find(n => n.name === 'Button' && n.args[0] === '重新读取草稿');
  assert.ok(button); assert.ok(f.nodes.some(n => n.name === 'Text' && n.args[0] === '本机草稿暂时无法读取'));
  assert.equal(f.effects.reads, 1); assert.equal(f.effects.writes, 0);
  button.props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify({ key: f.page.draftKey, sequence: f.page.draftSequence, title: f.page.title,
    text: f.page.text, category: f.page.categoryId, tags: f.page.selectedTags.map(t => ({ id: t.id, name: t.name })) })),
    { key: 'new_topic_100', sequence: 4, title: 'saved title', text: 'original unsent text', category: 2, tags: [{ id: 3, name: 'test' }] });
  assert.equal(f.page.canSubmit(), true); assert.equal(f.effects.writes, 0); assert.deepEqual(f.calls, []);
});
for (const boundary of ['closed', 'session', 'site']) test(`a new-topic retry after ${boundary} cannot read or mutate the old recovery`, () => {
  const f = fixture(); f.effects.readsFail = 1; f.page.bindDraftState(); const reads = f.effects.reads;
  if (boundary === 'closed') f.page.composerActive = false;
  if (boundary === 'session') f.context.SessionEventBus.getCurrentVersion = () => 2;
  if (boundary === 'site') f.context.CurrentSite.isCurrentEpoch = () => false;
  f.page.retryDraftRecovery(); assert.equal(f.effects.reads, reads); assert.equal(f.effects.writes, 0); assert.equal(f.disk.get(key), raw);
});
test('persistent corrupt new-topic recovery remains guarded across explicit retry', () => {
  const f = fixture('{broken'); f.page.bindDraftState(); f.page.retryDraftRecovery();
  Object.assign(f.page, { title: 'title', text: 'text' });
  assert.equal(f.page.canSubmit(), false); assert.equal(f.effects.writes, 0); assert.equal(f.disk.get(key), '{broken');
});
test('a failed topic read blocks publication and reopening in that instance without retrying SDK', async () => {
  const f = topicFixture('read-error'), page = f.topic; page.restoreRecoverableDraft(); const reads = f.effects.reads;
  assert.equal(await page.submitReply('new reply', 0, 0), false);
  page.editingPostId = 456; assert.equal(await page.submitEdit('new edit'), false);
  page.openFullComposer('new reply', 0); page.restoreRecoverableDraft();
  assert.notEqual(page.showFullComposer, true); assert.deepEqual(f.calls, []); assert.equal(f.effects.reads, reads);
  assert.equal(f.disk.get(f.topicKey), f.saved);
});
test('explicitly re-entering a topic recovers original reply text and addressed floor after a transient failure', () => {
  const f = topicFixture('read-error'); f.topic.restoreRecoverableDraft();
  const next = f.make(); assert.equal(next.restoreRecoverableDraft(), true);
  assert.equal(next.pendingReplyText, 'original unsent text'); assert.equal(next.replyTargetPostNumber, 25);
  assert.equal(next.replyDraftSequence, 4); assert.equal(next.showFullComposer, true);
  assert.equal(f.disk.get(f.topicKey), f.saved); assert.equal(f.effects.writes, 0); assert.deepEqual(f.calls, []);
});

// I1 mutation: skipping recovery detection when the guest page first binds its
// logged-in editing identity opens a blank editor and reaches the real /posts.
for (const mode of ['corrupt', 'read-error']) test(`I1 guest-to-login ${mode} blocks an empty editor, memory replacement and publication`, async () => {
  const f = topicFixture(mode), page = f.topic;
  page.currentUser = { id: 0 };
  const visitorRestore = page.restoreRecoverableDraft();
  const readsBeforeLogin = f.effects.reads;
  page.currentUser = { id: 7 };
  f.context.SessionEventBus.getCurrentVersion = () => 2;
  page.openFullComposer('', 0);
  const blankEditorOpened = page.showFullComposer === true && page.composerInitialText === '';
  page.pendingReplyText = 'reply after login with an unread historical recovery';
  page.persistLocalReplyRecovery(false);
  const failedReadReachesConsumer = page.localDraftReadFailed;
  await page.submitReply(page.pendingReplyText, 0, 0);
  assert.deepEqual({ visitorRestore, readsBeforeLogin, blankEditorOpened, failedReadReachesConsumer,
    preferenceReads: f.effects.reads, writes: f.effects.writes, deletes: f.effects.deletes, flushes: f.effects.flushes,
    rawPreserved: f.disk.get(f.topicKey) === f.saved,
    memoryUnreplaced: f.run('TopicDraftRecovery.get("https://linux.do:7:topic_123")') === undefined,
    blockingUi: f.toasts.some(text => /草稿.*无法读取.*返回.*重新进入话题/.test(text)),
    networkPaths: f.calls.map(call => call.path) },
  { visitorRestore: false, readsBeforeLogin: 0, blankEditorOpened: false, failedReadReachesConsumer: true,
    preferenceReads: 1, writes: 0, deletes: 0, flushes: 0, rawPreserved: true, memoryUnreplaced: true,
    blockingUi: true, networkPaths: [] });
});

// Each entry must let the first recovered reply/edit win over the requested new
// mode/text, including the edit entry's otherwise-networked raw fetch.
for (const mode of ['reply', 'edit']) for (const entry of ['full', 'topic', 'post', 'quote', 'edit', 'boost']) {
  test(`first logged-in ${entry} entry hydrates valid ${mode} recovery instead of replacing it`, async () => {
    const f = topicFixture(mode), page = f.topic, post = { id: 999, postNumber: 3, plainText: 'quote replacement' };
    page.currentUser = { id: 0 }; page.restoreRecoverableDraft(); page.currentUser = { id: 7 };
    f.context.SessionEventBus.getCurrentVersion = () => 2;
    if (entry === 'full') page.openFullComposer('replacement initial text', 40);
    if (entry === 'topic') page.openComposerForTopic();
    if (entry === 'post') page.openComposerForPost(post);
    if (entry === 'quote') page.quotePost(post);
    if (entry === 'edit') await page.openComposerForEdit(post);
    if (entry === 'boost') page.openComposerForBoost(post);
    assert.deepEqual({ text: page.composerInitialText, sequence: page.replyDraftSequence, full: page.showFullComposer,
      inline: page.showComposer, editing: page.editingPostId, original: page.editingOriginalRaw,
      reply: page.pendingReplyText, edit: page.pendingEditText, floor: page.replyTargetPostNumber, boost: page.boostTargetPostId },
    { text: 'original unsent text', sequence: 4, full: true, inline: false,
      editing: mode === 'edit' ? 456 : 0, original: mode === 'edit' ? 'server original text' : '',
      reply: mode === 'edit' ? '' : 'original unsent text', edit: mode === 'edit' ? 'original unsent text' : '',
      floor: mode === 'edit' ? 0 : 25, boost: 0 });
    assert.equal(f.effects.reads, 1); assert.equal(f.effects.writes, 0); assert.equal(f.effects.deletes, 0);
    assert.deepEqual(f.calls, []); assert.equal(f.disk.get(f.topicKey), f.saved);
  });
}

test('guest-to-login missing recovery permits the ordinary editor and real reply service', async () => {
  const f = topicFixture('missing'), page = f.topic;
  page.currentUser = { id: 0 }; assert.equal(page.restoreRecoverableDraft(), false);
  assert.equal(page.draftOwner, undefined); assert.equal(f.effects.lookups, 0);
  page.currentUser = { id: 7 }; f.context.SessionEventBus.getCurrentVersion = () => 2;
  page.openFullComposer('', 0);
  assert.equal(page.showFullComposer, true); assert.equal(page.localDraftReadFailed, false);
  assert.equal(f.effects.lookups, 1); assert.equal(f.effects.writes, 0);
  page.pendingReplyText = 'intentional new reply';
  assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), false, 'controlled 503 is not publication success');
  assert.deepEqual(f.calls.map(call => call.path), ['/posts']);
  assert.equal(JSON.parse(f.calls[0].body).raw, 'intentional new reply');
  assert.equal(JSON.parse(f.disk.get(f.topicKey)).input.reply, 'intentional new reply');
});

test('detected guest-login failure is sticky across entry, autosave, queues, store save/clear and both submits', async () => {
  const f = topicFixture('read-error'), page = f.topic;
  page.currentUser = { id: 0 }; page.restoreRecoverableDraft(); page.currentUser = { id: 7 };
  page.openFullComposer('', 0);
  const reads = f.effects.reads;
  page.pendingReplyText = 'unrecovered replacement reply'; page.scheduleReplyDraftSave();
  assert.equal(await page.saveReplyDraftNow(), false);
  page.editingPostId = 456; page.editingOriginalRaw = 'server original'; page.pendingEditText = 'unrecovered replacement edit';
  page.scheduleEditDraftSave(); assert.equal(await page.saveEditDraftNow(), false);
  assert.equal(await page.submitReply('replacement reply', 0, 0), false);
  assert.equal(await page.submitEdit('replacement edit'), false);
  page.openFullComposer('replacement', 0); page.restoreRecoverableDraft();
  assert.equal(f.Store.save(f.topicOwner, { ...input, draftKey: 'topic_123' }), false);
  assert.equal(f.Store.clear(f.topicOwner), false);
  assert.equal(f.effects.reads, reads, 'not even a now-successful SDK may be reread implicitly');
  assert.equal(page.localDraftReadFailed, true); assert.equal(page.showFullComposer, false);
  assert.equal(f.run('TopicDraftRecovery.get("https://linux.do:7:topic_123")'), undefined);
  assert.equal(page.draftState().inFlight, null); assert.equal(f.timers.size, 0);
  assert.equal(f.effects.writes, 0); assert.equal(f.effects.deletes, 0); assert.deepEqual(f.calls, []);
  assert.equal(f.disk.get(f.topicKey), f.saved);
  const next = f.make(); next.openFullComposer('', 0);
  assert.equal(next.composerInitialText, 'original unsent text'); assert.equal(next.replyTargetPostNumber, 25);
  assert.equal(next.replyDraftSequence, 4); assert.equal(f.effects.reads, reads + 1);
  assert.equal(f.effects.writes, 0); assert.deepEqual(f.calls, []);
});

function transition(f, page, boundary) {
  if (boundary === 'account') page.currentUser = { id: 8 };
  if (boundary === 'session') f.context.SessionEventBus.getCurrentVersion = () => 2;
  if (boundary === 'site') { f.context.AppConstants.BASE_URL = 'https://other.test'; f.context.CurrentSite.epoch = 2; }
  if (boundary === 'epoch') f.context.CurrentSite.epoch = 3;
  if (boundary === 'closed-page') page.draftPageActive = false;
}

for (const boundary of ['account', 'session', 'site', 'epoch']) {
  test(`a closed editor checks the newly bound ${boundary} identity before reopening`, async () => {
    const f = topicFixture('missing'), page = f.topic;
    page.openFullComposer('', 0); await page.closeComposer();
    assert.equal(page.showFullComposer, false);
    transition(f, page, boundary);
    const targetOwner = { baseUrl: boundary === 'site' ? 'https://other.test' : 'https://linux.do',
      userId: boundary === 'account' ? 8 : 7, draftKey: 'topic_123' };
    const targetKey = `draft:${JSON.stringify([targetOwner.baseUrl, targetOwner.userId, 'topic_123'])}`;
    f.seed(targetKey, '{unread-new-identity');
    page.openFullComposer('new identity text', 0);
    assert.equal(page.localDraftReadFailed, true); assert.equal(page.showFullComposer, false);
    assert.equal(f.effects.reads, 1); assert.equal(f.effects.writes, 0); assert.equal(f.effects.deletes, 0);
    assert.equal(f.disk.get(targetKey), '{unread-new-identity'); assert.deepEqual(f.calls, []);
  });
  test(`an already-open editor cannot be rebound or replaced after ${boundary} changes`, async () => {
    const f = topicFixture('missing'), page = f.topic;
    page.openFullComposer('original editor text', 0); page.pendingReplyText = 'original editor text';
    const originalOwner = page.draftOwner, lookups = f.effects.lookups;
    transition(f, page, boundary); page.openFullComposer('replacement identity text', 0);
    assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), false);
    assert.equal(page.draftOwner, originalOwner); assert.equal(page.composerInitialText, 'original editor text');
    assert.equal(f.effects.lookups, lookups); assert.equal(f.effects.writes, 0); assert.deepEqual(f.calls, []);
    assert.ok(f.toasts.some(text => /会话|账号|站点/.test(text)));
  });
}

test('same-owner real in-memory continuity wins without rereading an older unreadable disk record', () => {
  const f = topicFixture('reply'), page = f.topic;
  page.restoreRecoverableDraft(); page.pendingReplyText = 'latest real in-memory reply'; page.persistLocalReplyRecovery(false);
  const memory = f.run('TopicDraftRecovery.get("https://linux.do:7:topic_123")'), reads = f.effects.reads;
  f.seed(f.topicKey, '{older-unreadable-disk');
  const next = f.make(); next.openFullComposer('replacement', 0);
  assert.equal(next.composerInitialText, 'latest real in-memory reply'); assert.equal(next.replyTargetPostNumber, 25);
  assert.equal(f.effects.reads, reads); assert.equal(f.effects.writes, 1);
  assert.equal(f.run('TopicDraftRecovery.get("https://linux.do:7:topic_123")'), memory);
  assert.equal(f.disk.get(f.topicKey), '{older-unreadable-disk'); assert.deepEqual(f.calls, []);
});

test('a real pending publication blocks another page from reopening disk or memory recovery', async () => {
  const f = topicFixture('reply'), page = f.topic; page.restoreRecoverableDraft();
  let finish;
  page.bridge.postJson = (path, body) => {
    f.calls.push({ path, body }); return new Promise(resolve => { finish = resolve; });
  };
  const publishing = page.submitReply(page.pendingReplyText, 0, 0), reads = f.effects.reads;
  const next = f.make(); next.openFullComposer('', 0);
  const openedWhilePending = next.showFullComposer, readsWhilePending = f.effects.reads;
  finish({ success: false, statusCode: 503 }); await publishing;
  assert.equal(openedWhilePending, false); assert.equal(readsWhilePending, reads);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/posts');
  next.openFullComposer('', 0);
  assert.equal(next.composerInitialText, 'original unsent text'); assert.equal(next.replyTargetPostNumber, 25);
});

for (const boundary of ['account', 'session', 'site', 'epoch', 'closed-page']) {
  test(`a late real edit-raw result after ${boundary} cannot enable or replace the editor`, async () => {
    const f = topicFixture('missing'), page = f.topic; let finish;
    page.bridge.getJson = path => { f.calls.push({ path }); return new Promise(resolve => { finish = resolve; }); };
    const opening = page.openComposerForEdit({ id: 456, postNumber: 3 });
    const originalOwner = page.draftOwner;
    transition(f, page, boundary); finish({ success: true, statusCode: 200, data: '{"raw":"server original text"}' });
    await opening;
    assert.equal(page.showFullComposer, false); assert.equal(page.pendingEditText, '');
    assert.equal(page.draftOwner, originalOwner); assert.equal(f.effects.writes, 0); assert.equal(f.effects.deletes, 0);
    assert.deepEqual(f.calls.map(call => call.path), ['/posts/456.json']);
  });
}
