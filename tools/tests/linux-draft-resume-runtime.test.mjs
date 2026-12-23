import assert from 'node:assert/strict';
import test from 'node:test';
import { draftResumeFixture } from './helpers/draft-resume-vm.mjs';

// Dropping replyToPostNumber anywhere in the real list -> Root callback ->
// route -> detail load -> editor -> save/submit chain must break this test.
test('addressed sequence-zero reply survives list row, route, detail load, resave and submission', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  assert.equal(f.list.drafts[0].replyToPostNumber, 8);
  assert.equal(f.routes[0].param.replyToPostNumber, 8);
  assert.equal(f.routes[0].param.targetPostNumber, undefined, 'reply target is not a reading-position anchor');
  assert.equal(page.showFullComposer, true);
  assert.equal(page.composerInitialText, 'addressed reply');
  assert.equal(page.replyTargetPostNumber, 8);
  assert.equal(page.composerHeaderTitle, '回复 #8 楼');
  assert.equal(page.replyDraftSequence, 0);

  page.pendingReplyText = 'continued addressed reply';
  assert.equal(await page.saveReplyDraftNow(), true);
  const saved = f.calls.find(call => call.verb === 'POST' && call.path === '/drafts.json');
  assert.equal(saved.form.get('sequence'), '0');
  assert.equal(saved.form.get('force_save'), 'false');
  assert.equal(JSON.parse(saved.form.get('data')).reply_to_post_number, 8);
  assert.equal(await page.submitReply(page.pendingReplyText, 100, 200), true);
  const post = f.calls.find(call => call.path === '/posts');
  assert.equal(post.data.raw, 'continued addressed reply');
  assert.equal(post.data.reply_to_post_number, 8);
  const deleted = f.calls.filter(call => call.verb === 'DELETE');
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].form.get('sequence'), '0', 'sequence zero is also deletable');
  assert.equal(page.pendingReplyText, '');
});

for (const target of [undefined, null, 0, -1, 1.5, '8', 9007199254740992]) {
  test(`legacy or invalid target ${JSON.stringify(target)} remains a whole-topic reply`, async () => {
    const f = draftResumeFixture({ replyToPostNumber: target });
    const page = await f.openFromRow();
    assert.equal(f.list.drafts[0].replyToPostNumber, undefined);
    assert.equal(f.routes[0].param.replyToPostNumber, undefined);
    assert.equal(page.replyTargetPostNumber, 0);
    assert.equal(page.composerHeaderTitle, '回复');
    assert.equal(await page.saveReplyDraftNow(), true);
    const saved = f.calls.find(call => call.path === '/drafts.json');
    assert.equal(JSON.parse(saved.form.get('data')).reply_to_post_number, null);
    assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), true);
    assert.equal(Object.hasOwn(f.calls.find(call => call.path === '/posts').data, 'reply_to_post_number'), false);
  });
}

test('five-argument draft route callers remain compatible', () => {
  const f = draftResumeFixture();
  const param = f.run('buildTopicDetailDraftRouteParam(123, "example", "text", "topic_123", 0)');
  assert.equal(param.replyToPostNumber, undefined);
  assert.equal(param.draftSequence, 0);
});

test('edit draft takes precedence over addressed-reply metadata and never becomes a new reply', async () => {
  const f = draftResumeFixture({ action: 'edit', replyToPostNumber: 8 });
  const page = await f.openFromRow();
  assert.equal(page.editingPostId, 456);
  assert.equal(page.editingOriginalRaw, 'original text');
  assert.equal(page.pendingEditText, 'addressed reply');
  assert.equal(page.replyTargetPostNumber, 0);
  assert.equal(page.composerHeaderTitle, '编辑');
  assert.equal(await page.saveEditDraftNow(), true);
  const data = JSON.parse(f.calls.find(call => call.path === '/drafts.json').form.get('data'));
  assert.equal(data.action, 'edit');
  assert.equal(data.postId, 456);
  assert.equal(data.original_text, 'original text');
  assert.equal(f.calls.some(call => call.path === '/posts'), false);
});

test('unconfirmed real-service save retains the editor and recoverable text instead of releasing it', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8, saveBody: '{"success":"OK"}' });
  const page = await f.openFromRow();
  page.pendingReplyText = 'unsynced latest reply';
  await page.closeComposer();
  assert.equal(page.showFullComposer, true);
  assert.equal(page.pendingReplyText, 'unsynced latest reply');
  assert.ok(f.toasts.some(text => /草稿保存失败/.test(text)));
  const recovery = f.run('TopicDraftRecovery.get("https://linux.do:7:topic_123")');
  assert.equal(recovery?.reply, 'unsynced latest reply');
  assert.equal(recovery?.replyToPostNumber, 8);
  const reopened = f.newPage();
  await reopened.loadTopicDetail();
  assert.equal(reopened.composerInitialText, 'unsynced latest reply');
  assert.equal(reopened.replyTargetPostNumber, 8);
});

// Resetting composer modes must not detach the addressed floor from the retained
// reply text. These go through production close/FAB/save/submit methods, not a
// test-only restoration of replyTargetPostNumber.
test('closing and reopening an addressed reply through the FAB preserves its saved and submitted floor', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  page.pendingReplyText = 'reply continued after closing';
  await page.closeComposer();
  assert.equal(page.showFullComposer, false);
  assert.equal(page.replyTargetPostNumber, 0, 'closing still resets the active mode');
  page.openComposerForTopic();
  assert.equal(page.showComposer, true);
  assert.equal(page.pendingReplyText, 'reply continued after closing');
  assert.equal(page.replyTargetPostNumber, 8);
  assert.equal(page.composerPlaceholder, '回复 #8 楼');
  assert.equal(await page.saveReplyDraftNow(), true);
  const saves = f.calls.filter(call => call.path === '/drafts.json' && call.verb === 'POST');
  assert.deepEqual(saves.map(call => JSON.parse(call.form.get('data')).reply_to_post_number), [8, 8]);
  assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), true);
  assert.equal(f.calls.find(call => call.path === '/posts').data.reply_to_post_number, 8);
});

test('a hidden-composer flush cannot overwrite the saved addressed reply with a whole-topic target', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  await page.closeComposer();
  assert.equal(page.showComposer, false);
  assert.equal(page.showFullComposer, false);
  assert.equal(await page.flushComposerDraft(), true);
  const saves = f.calls.filter(call => call.path === '/drafts.json' && call.verb === 'POST');
  assert.deepEqual(saves.map(call => JSON.parse(call.form.get('data')).reply_to_post_number), [8, 8]);
});

test('a repeated close of the already hidden composer retains the addressed floor', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  await page.closeComposer();
  await page.closeComposer();
  page.openComposerForTopic();
  assert.equal(page.replyTargetPostNumber, 8);
});

for (const mode of ['boost', 'edit']) {
  test(`an intervening ${mode} composer does not steal the retained reply floor`, async () => {
    const f = draftResumeFixture({ replyToPostNumber: 8 });
    const page = await f.openFromRow();
    await page.closeComposer();
    const post = { id: 456, postNumber: 11, author: { username: 'other' } };
    if (mode === 'boost') page.openComposerForBoost(post);
    else await page.openComposerForEdit(post);
    assert.equal(page.replyTargetPostNumber, 0);
    assert.equal(mode === 'boost' ? page.boostTargetPostId : page.editingPostId, 456);
    await page.closeComposer();
    page.openComposerForTopic();
    assert.equal(page.editingPostId, 0);
    assert.equal(page.boostTargetPostId, 0);
    assert.equal(page.pendingReplyText, 'addressed reply');
    assert.equal(page.replyTargetPostNumber, 8);
    assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), true);
    assert.equal(f.calls.find(call => call.path === '/posts').data.reply_to_post_number, 8);
  });
}

for (const action of ['reply', 'quote']) {
  test(`explicit ${action} to another post replaces the retained floor, including the next FAB reopen`, async () => {
    const f = draftResumeFixture({ replyToPostNumber: 8 });
    const page = await f.openFromRow();
    await page.closeComposer();
    const post = { id: 456, postNumber: 11, plainText: 'quoted text', author: { username: 'other' } };
    if (action === 'reply') page.openComposerForPost(post);
    else page.quotePost(post);
    assert.equal(page.replyTargetPostNumber, 11);
    if (action === 'quote') assert.equal(page.pendingReplyText, '> quoted text\n\n');
    await page.closeComposer();
    page.openComposerForTopic();
    assert.equal(page.replyTargetPostNumber, 11);
    assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), true);
    assert.equal(f.calls.find(call => call.path === '/posts').data.reply_to_post_number, 11);
  });
}

test('a successful addressed publication clears the retained target before the next empty FAB composer', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  await page.closeComposer();
  page.openComposerForPost({ id: 456, postNumber: 11, author: { username: 'other' } });
  assert.equal(await page.submitReply(page.pendingReplyText, 0, 0), true);
  await page.closeComposer();
  page.openComposerForTopic();
  assert.equal(page.pendingReplyText, '');
  assert.equal(page.replyTargetPostNumber, 0);
  assert.equal(page.composerPlaceholder, '回复当前话题');
});

test('a new account cannot inherit either the closed reply text or its addressed floor', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  await page.closeComposer();
  page.currentUser = { id: 9, username: 'next-account' };
  page.openComposerForTopic();
  assert.equal(page.pendingReplyText, '');
  assert.equal(page.replyTargetPostNumber, 0);
  page.pendingReplyText = 'new account whole-topic reply';
  await page.closeComposer();
  page.openComposerForTopic();
  assert.equal(page.replyTargetPostNumber, 0);
});

test('clearing all retained text makes the next FAB composer a new whole-topic reply', async () => {
  const f = draftResumeFixture({ replyToPostNumber: 8 });
  const page = await f.openFromRow();
  await page.closeComposer();
  page.pendingReplyText = '';
  page.openComposerForTopic();
  assert.equal(page.replyTargetPostNumber, 0);
  assert.equal(page.composerPlaceholder, '回复当前话题');
});

for (const mode of ['boost', 'edit']) {
  test(`successful ${mode} submission and close keep the separate addressed reply intact`, async () => {
    const f = draftResumeFixture({ replyToPostNumber: 8 });
    const page = await f.openFromRow();
    await page.closeComposer();
    const post = { id: 456, postNumber: 11, author: { username: 'other' } };
    if (mode === 'boost') page.openComposerForBoost(post);
    else await page.openComposerForEdit(post);
    assert.equal(await (mode === 'boost' ? page.submitBoost('thanks') : page.submitEdit('edited')), true);
    const beforeClose = f.calls.length;
    await page.closeComposer();
    assert.equal(f.calls.slice(beforeClose).filter(c => c.verb === 'POST').length, 0,
      'closing a submitted non-reply must not save the retained reply under the wrong mode');
    page.openComposerForTopic();
    assert.equal(page.pendingReplyText, 'addressed reply');
    assert.equal(page.replyTargetPostNumber, 8);
    assert.equal(page.editingPostId, 0);
    assert.equal(page.boostTargetPostId, 0);
  });
}

test('closed boost text is not inherited by another account on the same detail instance', async () => {
  const f = draftResumeFixture();
  const page = f.newPage({ detail: { id: 123 } });
  const post = { id: 456, postNumber: 11 };
  page.openComposerForBoost(post);
  page.pendingBoostByPostId.set(456, 'account A private boost');
  await page.closeComposer();
  page.currentUser = { id: 9, username: 'next' };
  page.openComposerForBoost(post);
  assert.equal(page.pendingBoostByPostId.get(456), undefined);
});
