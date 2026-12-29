import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { draftPreferences } from './helpers/draft-disk.mjs';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = readFileSync(new URL('views/pages/TopicDetailPage.ets', root), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const success = data => ({ success: true, data, statusCode: 200 });
const failure = { success: false, statusCode: 503, message: 'offline' };

function method(name) {
  const start = new RegExp(`^  (?:private )?(?:async )?${name}\\(`, 'm').exec(source)?.index;
  return start === undefined ? '' : source.slice(start, source.indexOf('\n  }', start) + 4);
}
function moduleCode(file) {
  return readFileSync(new URL(file, root), 'utf8').replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
}
function fixture(disk = new Map()) {
  const saves = [], deletes = [], toasts = [], storage = new Map(), timers = new Map();
  const site = { BASE_URL: 'https://example.test', epoch: 0 }, session = { version: 0 };
  const publication = deferred(); let now = 0, nextId = 0, deletionThrows = false;
  const context = vm.createContext({
    preferences: draftPreferences(disk),
    Log: { i() {}, w() {}, e() {} }, LOG_TAG: '', REPLY_DRAFT_SAVE_DEBOUNCE_MS: 2000,
    COMPOSER_ANIM_MS: 220, CHANNEL_UNSUBSCRIBE_DEFER_MS: 600, COMPOSER_OVERLAY_VISIBLE_KEY: 'composer',
    AppConstants: site, CurrentSite: site, SessionEventBus: { getCurrentVersion: () => session.version }, Curve: { Friction: 1 },
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value), get: key => storage.get(key) },
    COMPOSER_OVERLAY_BACK_TICK_KEY: "back-tick", bumpTick() {},
    DraftEventBus: { notifyDeleted() {} }, LoginGate: { ensureLoggedIn: () => true },
    friendlyFailure: () => '保存失败，请重试', rawFailure: () => 'offline',
    setTimeout(fn, delay) { timers.set(++nextId, { fn, at: now + delay }); return nextId; },
    clearTimeout(id) { timers.delete(id); },
    DraftService: class {
      saveEditDraft(input) { return this.save('edit', input); }
      saveReplyDraft(input) { return this.save('reply', input); }
      save(mode, input) { const task = deferred(); saves.push({ mode, input: { ...input }, ...task }); return task.promise; }
      async deleteDraft(key, sequence) { deletes.push({ key, sequence }); return success(true); }
      async deleteDraftByServerState(key) { deletes.push({ key }); if (deletionThrows) throw new Error("cleanup interrupted"); return success(true); }
    },
    TopicService: class { updatePost() { return publication.promise; } createReply() { return publication.promise; } }
  });
  vm.runInContext(stripTypeScriptTypes(moduleCode('services/draft/DraftPublishRaceGuard.ets')), context);
  const helper = 'services/draft/TopicDraftRecovery.ets';
  if (existsSync(new URL(helper, root))) vm.runInContext(stripTypeScriptTypes(moduleCode(helper)), context);
  vm.runInContext(stripTypeScriptTypes(moduleCode('services/draft/DraftRecoveryStore.ets')), context);
  vm.runInContext('DraftRecoveryStore.init({})', context);
  const names = ['scheduleEditDraftSave', 'saveEditDraftNow', 'scheduleReplyDraftSave', 'saveReplyDraftNow',
    'closeFullComposer', 'resetComposerModes', 'aboutToDisappear', 'resetCreatedPostFetch', 'invalidateEarlierPrefetch', 'settleReplyDraftInFlight', 'purgeLateDraft',
    'deleteReplyDraft', 'deleteResumedDraftIfAny', 'submitEdit', 'submitReply', 'maybeOpenDraftComposer', 'finishPublishedDraft',
    'captureDraftSnapshot', 'queueDraftSnapshot', 'persistDraftSnapshot', 'flushComposerDraft', 'draftRecoveryKey',
    'localReplyRecoveryOwner', 'persistLocalReplyRecovery', 'storeLocalReplySnapshot', 'localRecoveryInput', 'localRecoveryMetadata', 'clearLocalReplySnapshot',
    'claimComposerOverlay', 'releaseComposerOverlay', 'openComposerForTopic', 'beginDraftComposer', 'currentDraftRecoveryKey', 'bindDraftOwner', 'draftState', 'isDraftOwnerCurrent', 'closeComposer', 'restoreRecoverableDraft', 'clearDraftTimers', 'openFullComposer'];
  const overlayState = source.match(/^let topicComposerOverlay\w*: number = 0;/gm) || [];
  vm.runInContext(stripTypeScriptTypes(overlayState.join("\n")), context);
  vm.runInContext(stripTypeScriptTypes(`class Page { ${names.map(method).join('\n')} }`), context);
  function make() {
    const page = vm.runInContext('new Page()', context);
    Object.assign(page, {
      detail: { id: 123, categoryId: 9 }, currentUser: { id: 7, username: 'tester' },
      param: { topicId: 123, title: 'example' }, bridge: { unsubscribeTopicChannel() {} },
      replyDraftSequence: 4, replyDraftTimer: -1, editDraftTimer: -1, replyDraftSaving: false,
      topicComposerOverlayOwnerId: 0, draftCloseInFlight: false, draftPageActive: true, draftComposerOpened: false, draftInputRevision: 0,
      topicRequestEpoch: 0, earlierEpoch: 0, pendingEarlier: [],
      showComposer: false, showFullComposer: true, editingPostId: 456, editingOriginalRaw: 'original',
      pendingBoostByPostId: new Map(),
      pendingEditText: 'latest edit', pendingReplyText: '', pendingReplyTargetPostNumber: 0,
      replyTargetPostNumber: 0, boostTargetPostId: 0,
      composerHeaderTitle: '编辑', composerInitialText: 'original', composerInitialKb: 0,
      readController: { detach() {} }, presence: { stop() {} }, createdFetchTimer: -1, createdFetchGeneration: 0, flashClearTimerId: -1,
      pendingPosts: [], dataSource: { appendPosts() {}, totalCount: () => 1 },
      getUIContext: () => ({ animateTo: (_options, action) => action() }),
      showComposerToast: text => toasts.push(text), showToastAfterComposerClose: text => toasts.push(text),
      applyEditedPost() {}, showsLotteryNotice: () => false
    });
    return page;
  }
  const page = make();
  const rootSource = readFileSync(new URL('views/pages/RootTabPage.ets', root), 'utf8');
  const rootStart = rootSource.indexOf('  private consumeTopicDetailBack():');
  const rootMethod = rootSource.slice(rootStart, rootSource.indexOf('\n  }', rootStart) + 4);
  const Root = vm.runInContext(stripTypeScriptTypes(`(class { ${rootMethod} })`), context);
  const rootPage = Object.assign(new Root(), { consumeViewerBack: () => false });
  return { page, make, rootPage, saves, deletes, toasts, publication, storage, site, session, failDeletion: () => { deletionThrows = true; },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); next[1].fn(); await settle();
      }
      now = end;
    },
    inlineClose() {
      const part = source.slice(source.indexOf('CommentInputBar({'));
      const body = part.match(/onClose: \(\) => \{([\s\S]*?)\n        \},/)[1];
      vm.runInContext(stripTypeScriptTypes(`(function () { ${body} })`), context).call(page);
    }
  };
}

test('edit closed inside debounce saves final text with its original post and raw baseline', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); await f.advance(100);
  f.page.closeFullComposer(); await settle();
  assert.equal(f.saves.length, 1, 'closing must flush without waiting for the debounce');
  assert.deepEqual(f.saves[0].input, { draftKey: 'topic_123', sequence: 4, categoryId: 9,
    reply: 'latest edit', postId: 456, originalText: 'original', composerTimeMs: 0, typingTimeMs: 0 });
  f.saves[0].resolve(success(5)); await settle(); await f.advance(2500);
  assert.equal(f.saves.length, 1); assert.equal(f.page.showFullComposer, false);
  assert.equal(f.page.editingPostId, 0);
});

for (const mode of ['reply', 'edit']) {
  test(`${mode}: disk recovery before debounce keeps context and is cleared after sync`, async () => {
    const disk = new Map(), first = fixture(disk);
    if (mode === 'reply') {
      first.page.editingPostId = 0;
      first.page.pendingReplyText = '尚未联网的定向回复';
      first.page.replyTargetPostNumber = 25;
      first.page.scheduleReplyDraftSave();
    } else first.page.scheduleEditDraftSave();
    assert.equal(first.saves.length, 0);
    const restart = fixture(disk);
    function reopen(userId) {
      const page = restart.make(); page.resetComposerModes(); page.showFullComposer = false;
      page.currentUser = { id: userId }; page.maybeOpenDraftComposer(); return page;
    }
    assert.equal(reopen(8).showFullComposer, false);
    const recovered = reopen(7);
    assert.equal(recovered.showFullComposer, true);
    if (mode === 'reply') {
      assert.equal(recovered.pendingReplyText, '尚未联网的定向回复');
      assert.equal(recovered.replyTargetPostNumber, 25);
    } else {
      assert.equal(recovered.pendingEditText, 'latest edit');
      assert.equal(recovered.editingPostId, 456);
      assert.equal(recovered.editingOriginalRaw, 'original');
    }
    const saving = mode === 'reply' ? recovered.saveReplyDraftNow() : recovered.saveEditDraftNow();
    restart.saves[0].resolve(success(5)); assert.equal(await saving, true);
    const clean = fixture(disk).make(); clean.resetComposerModes(); clean.showFullComposer = false;
    clean.maybeOpenDraftComposer(); assert.equal(clean.showFullComposer, false);
  });
}

test('an old reply save cannot clear identical unsent text now addressed to a different floor', async () => {
  const disk = new Map(), first = fixture(disk);
  const page = first.page; page.editingPostId = 0; page.pendingReplyText = 'same words';
  page.replyTargetPostNumber = 12; page.scheduleReplyDraftSave();
  const saving = page.saveReplyDraftNow();
  page.replyTargetPostNumber = 27; page.scheduleReplyDraftSave();
  first.saves[0].resolve(success(5)); await saving;
  const recovered = fixture(disk).make(); recovered.resetComposerModes(); recovered.showFullComposer = false;
  recovered.maybeOpenDraftComposer(); assert.equal(recovered.replyTargetPostNumber, 27);
});

test('newer closing text waits for old save and uses its returned sequence', async () => {
  const f = fixture(); f.page.pendingEditText = 'old edit'; f.page.scheduleEditDraftSave(); await f.advance(2000);
  f.page.pendingEditText = 'newest edit'; f.page.scheduleEditDraftSave(); f.page.closeFullComposer(); await settle();
  assert.equal(f.saves.length, 1);
  f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.saves.length, 2, 'saving an earlier snapshot must not discard closing text');
  assert.equal(f.saves[1].input.reply, 'newest edit'); assert.equal(f.saves[1].input.postId, 456);
  assert.equal(f.saves[1].input.sequence, 5);
  f.saves[1].resolve(success(6)); await settle(); assert.equal(f.page.showFullComposer, false);
});

test('reply page disappearance flushes final reply and addressed floor before timer removal', async () => {
  const f = fixture(); f.page.editingPostId = 0; f.page.pendingReplyText = 'final reply'; f.page.replyTargetPostNumber = 8;
  f.page.scheduleReplyDraftSave(); await f.advance(99); f.page.aboutToDisappear(); await settle();
  assert.equal(f.saves.length, 1); assert.equal(f.saves[0].mode, 'reply');
  assert.equal(f.saves[0].input.reply, 'final reply'); assert.equal(f.saves[0].input.replyToPostNumber, 8);
  f.saves[0].resolve(success(5)); await settle(); await f.advance(2500); assert.equal(f.saves.length, 1);
});

test('inline close also captures an edit before resetting composer modes', async () => {
  const f = fixture(); f.page.showFullComposer = false; f.page.showComposer = true;
  f.page.scheduleEditDraftSave(); f.inlineClose(); await settle();
  assert.equal(f.saves[0]?.input.postId, 456); assert.equal(f.saves[0]?.input.reply, 'latest edit');
  f.saves[0].resolve(success(5)); await settle(); assert.equal(f.page.showComposer, false);
});

for (const outcome of ['failure', 'throw']) {
  test(`closing edit ${outcome} retains recoverable text, context and feedback`, async () => {
    const f = fixture(); f.page.scheduleEditDraftSave(); f.page.closeFullComposer(); await settle();
    assert.equal(f.saves.length, 1);
    if (outcome === 'throw') f.saves[0].reject(new Error('offline')); else f.saves[0].resolve(failure);
    await settle();
    assert.equal(f.page.showFullComposer, true); assert.equal(f.page.editingPostId, 456);
    assert.equal(f.page.editingOriginalRaw, 'original'); assert.equal(f.page.pendingEditText, 'latest edit');
    assert.ok(f.toasts.some(text => /草稿.*失败|失败.*草稿/.test(text)));
    f.page.closeFullComposer(); await settle(); assert.equal(f.saves.length, 2, 'a failed save must remain retryable');
    f.saves[1].resolve(success(5)); await settle(); assert.equal(f.page.showFullComposer, false);
  });
}

test('failed disappearance preserves edit context for the next page instance of the same account', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); f.page.aboutToDisappear(); await settle();
  assert.equal(f.saves.length, 1); f.saves[0].resolve(failure); await settle();
  const otherAccount = f.make(); otherAccount.currentUser = { id: 8 }; otherAccount.resetComposerModes(); otherAccount.showFullComposer = false;
  otherAccount.maybeOpenDraftComposer(); assert.equal(otherAccount.showFullComposer, false);
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false;
  reopened.maybeOpenDraftComposer();
  assert.equal(reopened.showFullComposer, true); assert.equal(reopened.editingPostId, 456);
  assert.equal(reopened.editingOriginalRaw, 'original'); assert.equal(reopened.pendingEditText, 'latest edit');
  assert.equal(reopened.composerInitialText, 'latest edit');
});

test('queued exit snapshot cannot recreate a draft across a successful edit publication', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); await f.advance(2000);
  f.page.pendingEditText = 'newest edit'; f.page.scheduleEditDraftSave(); f.page.closeFullComposer(); await settle();
  const published = f.page.submitEdit('newest edit'); f.publication.resolve(success({ id: 456 })); await settle();
  f.saves[0].resolve(success(5)); await published; await settle();
  f.page.closeFullComposer(); await settle(); await f.advance(2500);
  assert.equal(f.saves.length, 1); assert.ok(f.deletes.length > 0);
  assert.equal(f.page.pendingEditText, ''); assert.equal(f.page.showFullComposer, false);
});

test('successful reply publication followed by disappearance does not save submitted text', async () => {
  const f = fixture(); f.page.editingPostId = 0; f.page.pendingReplyText = 'published reply';
  f.page.scheduleReplyDraftSave(); const published = f.page.submitReply('published reply', 0, 0);
  f.publication.resolve(success({ post: { id: 789 }, pending: false })); await published;
  f.page.closeFullComposer(); f.page.aboutToDisappear(); await f.advance(2500);
  assert.equal(f.saves.length, 0); assert.equal(f.page.pendingReplyText, '');
});

test('typing while close waits is flushed before the composer actually disappears', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); f.page.closeFullComposer(); await settle();
  f.page.pendingEditText = 'typed while waiting'; f.page.scheduleEditDraftSave();
  f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.page.showFullComposer, true); assert.equal(f.saves.length, 2);
  assert.equal(f.saves[1].input.reply, 'typed while waiting'); assert.equal(f.saves[1].input.sequence, 5);
  f.saves[1].resolve(success(6)); await settle(); await f.advance(2500);
  assert.equal(f.page.showFullComposer, false); assert.equal(f.saves.length, 2);
});

test('publication failure invalidates old queued snapshots but a new close remains saveable', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); await f.advance(2000);
  f.page.pendingEditText = 'new edit'; f.page.scheduleEditDraftSave(); await f.advance(2000);
  const publication = f.page.submitEdit('new edit'); f.publication.resolve(failure); await publication;
  f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.saves.length, 1, 'a queue captured before publication cannot write after its generation changes');
  f.page.closeFullComposer(); await settle(); assert.equal(f.saves.length, 2);
  assert.equal(f.saves[1].input.reply, 'new edit');
  f.saves[1].resolve(success(6)); await settle(); assert.equal(f.page.showFullComposer, false);
});

test('late failed autosave after successful publication cannot restore a published edit', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); await f.advance(2000);
  const publication = f.page.submitEdit('latest edit'); f.publication.resolve(success({ id: 456 })); await settle();
  f.saves[0].resolve(failure); await publication; await settle();
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false;
  reopened.maybeOpenDraftComposer();
  assert.equal(reopened.showFullComposer, false); assert.equal(reopened.pendingEditText, '');
});

test('reply disappearance failure restores the addressed floor with final reply text', async () => {
  const f = fixture(); f.page.editingPostId = 0; f.page.pendingReplyText = 'addressed reply'; f.page.replyTargetPostNumber = 8;
  f.page.scheduleReplyDraftSave(); f.page.aboutToDisappear(); await settle();
  f.saves[0].resolve(failure); await settle();
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false;
  reopened.maybeOpenDraftComposer();
  assert.equal(reopened.showFullComposer, true); assert.equal(reopened.editingPostId, 0);
  assert.equal(reopened.replyTargetPostNumber, 8); assert.equal(reopened.composerInitialText, 'addressed reply');
});

test('edits and closing while publication is pending cannot re-enable draft saves or clear context', async () => {
  const f = fixture(); const publication = f.page.submitEdit('latest edit');
  f.page.pendingEditText = 'typed during submit'; f.page.scheduleEditDraftSave(); await f.advance(2000);
  assert.equal(f.saves.length, 0, 'publication pending must remain suppressed despite onTextChange');
  f.page.closeFullComposer(); await settle(); assert.equal(f.page.showFullComposer, true);
  assert.equal(f.page.editingPostId, 456);
  f.publication.resolve(failure); await publication;
  f.page.closeFullComposer(); await settle(); assert.equal(f.saves.length, 1);
  assert.equal(f.saves[0].input.reply, 'typed during submit');
  f.saves[0].resolve(success(5)); await settle(); assert.equal(f.page.showFullComposer, false);
});

test('reopened page publication waits for the departed page save and removes its late result', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); f.page.aboutToDisappear(); await settle();
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false; reopened.maybeOpenDraftComposer();
  const published = reopened.submitEdit(reopened.pendingEditText); f.publication.resolve(success({ id: 456 })); await settle();
  assert.equal(f.deletes.length, 0, 'publication must join the same-key save from the departed instance');
  f.saves[0].resolve(success(5)); await published; await settle();
  assert.ok(f.deletes.some(item => item.sequence === 5), 'the departed save must detect the new publication generation');
  const again = f.make(); again.resetComposerModes(); again.showFullComposer = false; again.maybeOpenDraftComposer();
  assert.equal(again.showFullComposer, false);
});

test('reopened page newer text shares the departed save queue and returned sequence', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); f.page.aboutToDisappear(); await settle();
  const reopened = f.make(); reopened.resetComposerModes(); reopened.maybeOpenDraftComposer();
  reopened.pendingEditText = 'new page newest edit'; reopened.scheduleEditDraftSave(); reopened.closeFullComposer(); await settle();
  assert.equal(f.saves.length, 1, 'reopened instances must serialize the same draft key');
  f.saves[0].resolve(success(5)); await settle(); assert.equal(f.saves.length, 2);
  assert.equal(f.saves[1].input.sequence, 5); assert.equal(f.saves[1].input.reply, 'new page newest edit');
  f.saves[1].resolve(success(6)); await settle();
});

test('publication failure after page disappearance retains the submitted edit for recovery', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); const published = f.page.submitEdit('latest edit');
  f.page.aboutToDisappear(); f.publication.resolve(failure); await published; await settle();
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false; reopened.maybeOpenDraftComposer();
  assert.equal(reopened.showFullComposer, true); assert.equal(reopened.pendingEditText, 'latest edit');
  assert.equal(reopened.editingPostId, 456); assert.equal(reopened.editingOriginalRaw, 'original');
});

test('account change prevents a queued old-account draft from using the current bridge session', async () => {
  const f = fixture(); f.page.pendingEditText = 'older'; f.page.scheduleEditDraftSave(); await f.advance(2000);
  f.page.pendingEditText = 'account A final'; f.page.scheduleEditDraftSave(); f.page.aboutToDisappear();
  f.page.currentUser = { id: 8 }; f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.saves.length, 1, 'old account text must not be dispatched after account identity changes');
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false; reopened.maybeOpenDraftComposer();
  assert.equal(reopened.pendingEditText, 'account A final'); assert.equal(reopened.showFullComposer, true);
});


test('site switching before disappearance keeps the old site owner and sends no draft to the new site', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave();
  f.site.BASE_URL = 'https://other.test'; f.page.aboutToDisappear(); await settle();
  assert.equal(f.saves.length, 0);
  const other = f.make(); other.resetComposerModes(); other.showFullComposer = false; other.maybeOpenDraftComposer();
  assert.equal(other.showFullComposer, false);
  f.site.BASE_URL = 'https://example.test';
  const original = f.make(); original.resetComposerModes(); original.showFullComposer = false; original.maybeOpenDraftComposer();
  assert.equal(original.showFullComposer, true); assert.equal(original.pendingEditText, 'latest edit');
});

test('session version change prevents queued draft dispatch even with a stale currentUser prop', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); await f.advance(2000);
  f.page.pendingEditText = 'latest old-session text'; f.page.scheduleEditDraftSave(); f.page.aboutToDisappear();
  f.session.version++; f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.saves.length, 1);
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false; reopened.maybeOpenDraftComposer();
  assert.equal(reopened.pendingEditText, 'latest old-session text');
});


test('visitor recovery lookup does not bind ownership before login starts a real composer', async () => {
  const f = fixture(); f.page.currentUser = { id: 0 }; f.page.showFullComposer = false; f.page.resetComposerModes();
  f.page.maybeOpenDraftComposer(); f.page.currentUser = { id: 7 }; f.session.version++;
  f.page.openComposerForTopic(); f.page.pendingReplyText = 'reply after login'; f.page.scheduleReplyDraftSave();
  f.inlineClose(); await settle(); assert.equal(f.saves.length, 1);
  assert.equal(f.saves[0].input.reply, 'reply after login'); f.saves[0].resolve(success(5)); await settle();
});

test('a clean composer after session refresh binds the current session instead of a closed editor', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); f.page.closeFullComposer(); await settle();
  f.saves[0].resolve(success(5)); await settle(); f.session.version++;
  f.page.openComposerForTopic(); f.page.pendingReplyText = 'new session reply'; f.page.scheduleReplyDraftSave();
  f.inlineClose(); await settle(); assert.equal(f.saves.length, 2);
  f.saves[1].resolve(success(6)); await settle();
});

test('input added during publication remains recoverable after disappearance and submission failure', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); const published = f.page.submitEdit('latest edit');
  f.page.pendingEditText = 'last text typed during publication'; f.page.scheduleEditDraftSave();
  f.page.aboutToDisappear(); f.publication.resolve(failure); await published; await settle();
  const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false; reopened.maybeOpenDraftComposer();
  assert.equal(reopened.pendingEditText, 'last text typed during publication'); assert.equal(reopened.showFullComposer, true);
});

for (const mode of ['edit', 'reply']) {
  test(`${mode}: a successful publication only clears the submitted version, not input typed while waiting`, async () => {
    const disk = new Map(), f = fixture(disk), page = f.page;
    if (mode === 'reply') {
      page.editingPostId = 0; page.replyTargetPostNumber = 17;
      page.pendingReplyText = 'posted'; page.scheduleReplyDraftSave();
    } else {
      page.pendingEditText = 'posted'; page.scheduleEditDraftSave();
    }
    const publishing = mode === 'reply' ? page.submitReply('posted', 0, 0) : page.submitEdit('posted');
    if (mode === 'reply') {
      page.pendingReplyText = 'not sent yet'; page.scheduleReplyDraftSave();
    } else {
      page.pendingEditText = 'not sent yet'; page.scheduleEditDraftSave();
    }
    await f.advance(2100); assert.equal(f.saves.length, 0);
    f.publication.resolve(success(mode === 'edit' ? { id: 456 } : { post: { id: 789 }, pending: false }));
    assert.equal(await publishing, true);
    for (const current of [page, fixture(disk).page]) {
      if (current !== page) { current.resetComposerModes(); current.showFullComposer = false; current.maybeOpenDraftComposer(); }
      assert.equal(mode === 'edit' ? current.pendingEditText : current.pendingReplyText, 'not sent yet');
      if (mode === 'edit') assert.equal(current.editingOriginalRaw, 'posted');
      else assert.equal(current.replyTargetPostNumber, 17);
    }
    await f.advance(2100); assert.equal(f.saves.length, 1);
    assert.equal(f.saves[0].input.reply, 'not sent yet');
    assert.equal(f.saves[0].input.sequence, 0);
    f.saves[0].resolve(success(1)); await settle();
  });
}

test('a site epoch change blocks a queued draft even after the URL has switched back', async () => {
  const f = fixture(); f.page.scheduleEditDraftSave(); await f.advance(2000);
  f.page.pendingEditText = 'after quick site switch'; f.page.scheduleEditDraftSave(); f.page.aboutToDisappear();
  f.site.epoch += 2; f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.saves.length, 1);
});

test('identity-mismatch close retains A reply for A and opens a clean composer for B', async () => {
  const f = fixture(); f.page.editingPostId = 0; f.page.pendingReplyText = 'account A private draft'; f.page.scheduleReplyDraftSave();
  f.page.currentUser = { id: 8 }; f.session.version++; f.page.closeFullComposer(); await settle();
  assert.equal(f.saves.length, 0); assert.equal(f.page.showFullComposer, false);
  f.page.openComposerForTopic(); assert.equal(f.page.pendingReplyText, '');
  const original = f.make(); original.resetComposerModes(); original.showFullComposer = false; original.maybeOpenDraftComposer();
  assert.equal(original.pendingReplyText, 'account A private draft'); assert.equal(original.showFullComposer, true);
});

test('late reply cleanup after an account switch never deletes current or resumed drafts under B', async () => {
  const f = fixture(); f.page.editingPostId = 0; f.page.pendingReplyText = 'account A reply';
  f.page.param.draftKey = 'topic_123_legacy'; f.page.scheduleReplyDraftSave(); await f.advance(2000);
  const published = f.page.submitReply('account A reply', 0, 0);
  f.page.currentUser = { id: 8 }; f.session.version++; f.site.epoch++;
  f.publication.resolve(success({ post: { id: 789 }, pending: false })); await settle();
  f.saves[0].resolve(success(5)); await published; await settle();
  assert.equal(f.deletes.length, 0, 'all late cleanup must stay inside its captured owner');
});

for (const mode of ['edit', 'reply']) {
  test(`publication exception leaves ${mode} draft saveable when the composer is closed`, async () => {
    const f = fixture();
    if (mode === 'reply') { f.page.editingPostId = 0; f.page.pendingReplyText = 'reply to recover'; f.page.scheduleReplyDraftSave(); }
    else f.page.scheduleEditDraftSave();
    const published = mode === 'edit' ? f.page.submitEdit('latest edit') : f.page.submitReply('reply to recover', 0, 0);
    f.publication.reject(new Error('transport interrupted')); await published.catch(() => false);
    f.page.closeFullComposer(); await settle(); assert.equal(f.saves.length, 1);
    f.saves[0].resolve(success(5)); await settle(); assert.equal(f.page.showFullComposer, false);
  });
}


for (const mode of ['edit', 'reply']) {
  test(`successful ${mode} publication stays successful and unrecoverable when draft cleanup rejects`, async () => {
    const f = fixture(); f.failDeletion();
    if (mode === 'reply') { f.page.editingPostId = 0; f.page.pendingReplyText = 'published reply'; f.page.scheduleReplyDraftSave(); }
    else f.page.scheduleEditDraftSave();
    const published = mode === 'edit' ? f.page.submitEdit('latest edit') : f.page.submitReply('published reply', 0, 0);
    f.publication.resolve(success(mode === 'edit' ? { id: 456 } : { post: { id: 789 }, pending: false }));
    const result = await published.catch(() => false); await settle();
    assert.equal(result, true, 'draft cleanup cannot turn a completed publication into a failed submission');
    const reopened = f.make(); reopened.resetComposerModes(); reopened.showFullComposer = false; reopened.maybeOpenDraftComposer();
    assert.equal(reopened.showFullComposer, false); assert.equal(reopened.pendingEditText, '');
  });
}


test('page disposal releases its composer overlay flag before its draft save settles', async () => {
  const f = fixture(); f.page.showFullComposer = false; f.page.resetComposerModes(); f.page.openComposerForTopic();
  f.page.pendingReplyText = 'leaving reply'; f.page.scheduleReplyDraftSave();
  assert.equal(f.rootPage.consumeTopicDetailBack(), true);
  f.page.aboutToDisappear(); await settle();
  assert.equal(f.rootPage.consumeTopicDetailBack(), false, 'Back must fall through after overlay disposal');
  assert.equal(f.saves.length, 1); f.saves[0].resolve(success(5)); await settle();
});

test('old page disposal and delayed close cannot release a newer page composer flag', async () => {
  const f = fixture(); f.page.showFullComposer = false; f.page.resetComposerModes(); f.page.openComposerForTopic();
  f.page.pendingReplyText = 'old page reply'; f.page.scheduleReplyDraftSave(); f.page.closeFullComposer(); await settle();
  const newer = f.make(); newer.detail = { id: 124, categoryId: 9 }; newer.param.topicId = 124;
  newer.showFullComposer = false; newer.resetComposerModes(); newer.openComposerForTopic();
  f.page.aboutToDisappear(); assert.equal(f.rootPage.consumeTopicDetailBack(), true);
  f.saves[0].resolve(success(5)); await settle();
  if (f.saves[1]) { f.saves[1].resolve(success(6)); await settle(); }
  assert.equal(f.rootPage.consumeTopicDetailBack(), true);
  newer.aboutToDisappear(); await settle(); assert.equal(f.rootPage.consumeTopicDetailBack(), false);
});

test('active old page delayed close cannot clear a newer composer overlay owner', async () => {
  const f = fixture(); f.page.showFullComposer = false; f.page.resetComposerModes(); f.page.openComposerForTopic();
  f.page.pendingReplyText = 'old page reply'; f.page.scheduleReplyDraftSave(); f.page.closeFullComposer(); await settle();
  const newer = f.make(); newer.detail = { id: 124, categoryId: 9 }; newer.param.topicId = 124;
  newer.showFullComposer = false; newer.resetComposerModes(); newer.openComposerForTopic();
  f.saves[0].resolve(success(5)); await settle();
  assert.equal(f.rootPage.consumeTopicDetailBack(), true);
  newer.aboutToDisappear(); await settle(); assert.equal(f.rootPage.consumeTopicDetailBack(), false);
});
