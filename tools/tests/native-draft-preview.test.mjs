import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { draftPreferences, draftStorage, privateDraftDatabase } from './helpers/draft-disk.mjs';

function fixture(props = {}) {
  const calls = [], copies = [], toasts = [];
  const item = Object.freeze({ action: 'privateMessage', draftKey: 'test-key', sequence: 7,
    displayTitle: '我的草稿标题', excerpt: '[图片]', reply: '原始正文\n![图](upload://img)  ', ...props });
  const f = uiFixture({
    preferences: draftPreferences(new Map()),
    PAGE_PADDING: 16, RelativeTime: { fromNow: () => '' }, HitTestMode: { Block: 1 },
    AppConstants: { BASE_URL: 'https://linux.do' }, AppStorage: { setOrCreate() {} },
    DRAFTS_COMPOSER_VISIBLE_KEY: 'overlay', promptToast: (_, text) => toasts.push(text),
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain', ShareOption: { LOCALDEVICE: 1 },
      createData(type, text) {
        return { getProperty: () => ({}), setProperty(p) { this.info = [type, text, p.shareOption]; } };
      },
      getSystemPasteboard: () => ({ setDataSync: data => copies.push(data.info) })
    }
  });
  f.load('models/Draft');
  f.load('services/draft/PrivateDraftReceiptStore');
  f.run('PrivateDraftReceiptStore.init({})');
  const source = readEts('views/pages/DraftsPage');
  const names = ['build', 'DraftRow', 'actionLabel', 'openDraft', 'DraftPreview', 'previewReason',
    'PreviewActions', 'copyPreview', 'closePreview', 'currentPreview', 'previewSnapshot',
    'invalidateAudience', 'resetPrivateComposer', 'aboutToDisappear', 'privateStatus'];
  const Page = f.run(`class Page { ${names.map(name => lower(method(source, name))).join('\n')} }; Page`);
  const record = name => (...args) => calls.push([name, ...args]);
  const page = Object.assign(new Page(), {
    owner: { owns: () => true }, username: 'tester', drafts: [item], deletingDraftKey: '', accent: {}, localEditKeys: new Set(),
    refreshTimer: -1, previewGeneration: 0, recoveryUserId: 7, ListRoot() {}, getUIContext: () => ({}),
    onOpenWeb: record('web'), onOpenTopicWithDraft: record('reply'), onOpenTopicWithEditDraft: record('edit'),
    openPrivateComposerForDraft: record('pm'), openComposerForDraft: record('new'),
    service: { deleteDraft: record('delete') }
  });
  // ArkUI can expose fresh wrappers for the same @State value across builder boundaries.
  // Deliberately give every read a different identity so reference equality cannot pass.
  let preview;
  Object.defineProperty(page, 'previewDraft', {
    get: () => preview ? new Proxy(preview, {}) : undefined,
    set: value => { preview = value; }
  });
  let sheet;
  const stack = f.context.Stack;
  f.context.Stack = (...args) => {
    const view = stack(...args);
    return { width() { return this; }, height() { return this; },
      bindSheet(visible, builder, options) {
        view.bindSheet(visible);
        sheet = { visible, ...options };
        if (visible) builder.call(page);
      } };
  };
  page.DraftRow(item);
  const open = f.nodes.findLast(node => node.name === 'Column' && node.props.onClick).props.onClick;
  open(); page.build();
  const find = label => f.nodes.find(node => node.args[0] === label);
  return { ...f, page, item, calls, copies, toasts, sheet, find, open };
}

for (const params of [
  {}, { recipientUsernames: [] }, { action: 'edit', topicId: 123, postId: 4 },
  { action: 'edit', topicId: 123, postId: 4, originalText: '' },
  { action: 'edit', topicId: 123, originalText: '旧原文' }, { action: 'reply', topicId: 0 }, { action: 'other' }
]) test(`incomplete draft opens only a native read-only preview ${JSON.stringify(params)}`, () => {
  const f = fixture(params);
  assert.equal(f.sheet.visible, true);
  assert.ok(f.find('草稿预览 · 只读') && f.find(f.item.displayTitle) && f.find(f.item.reply));
  assert.deepEqual([f.calls, f.copies], [[], []]);
  f.find('复制正文').props.onClick();
  assert.deepEqual(f.copies, [['text/plain', f.item.reply, 1]]);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.page.previewDraft, f.item);
  f.find('网页草稿箱').props.onClick();
  assert.deepEqual(f.calls, [['web', 'https://linux.do/u/tester/activity/drafts', '我的草稿']]);
  assert.equal(f.page.previewDraft, undefined);
  assert.deepEqual(f.page.drafts, [f.item]);
});

test('a missing body is distinct from an excerpt, and empty text never overwrites the clipboard', () => {
  const f = fixture({ reply: '' });
  assert.ok(f.find('仅有摘要：[图片]'));
  assert.equal(f.find('复制正文'), undefined);
  f.find('复制摘要').props.onClick();
  assert.deepEqual(f.copies, [['text/plain', '[图片]', 1]]);
  const empty = fixture({ reply: '', excerpt: '' });
  assert.ok(empty.find('暂无正文'));
  assert.ok(!empty.find('复制正文') && !empty.find('复制摘要'));
});

test('a clipboard failure leaves the original draft visible and retryable', () => {
  const f = fixture();
  f.context.pasteboard.getSystemPasteboard = () => { throw new Error('unavailable'); };
  f.find('复制正文').props.onClick();
  assert.deepEqual(f.toasts, ['复制失败，请重试']);
  assert.deepEqual(f.page.previewDraft, f.item);
  assert.deepEqual(f.calls, []);
});

for (const action of ['dismiss', 'invalidateAudience', 'aboutToDisappear']) {
  test(`preview actions stop working on ${action}`, () => {
    const f = fixture();
    if (action === 'dismiss') f.sheet.onDisappear();
    else { f.page[action](); f.open(); }
    f.find('复制正文').props.onClick();
    f.find('网页草稿箱').props.onClick();
    assert.deepEqual([f.calls, f.copies], [[], []]);
    assert.equal(f.page.previewDraft, undefined);
    assert.deepEqual([...f.page.drafts], action === 'invalidateAudience' ? [] : [f.item]);
  });
}

test('complete drafts still route directly to the matching native editor', () => {
  for (const [params, target] of [[{ recipientUsernames: ['other'] }, 'pm'], [{ action: 'createTopic' }, 'new'],
    [{ action: 'edit', topicId: 123, postId: 4, originalText: 'original' }, 'edit'],
    [{ action: 'reply', topicId: 123 }, 'reply']]) {
    const f = fixture(params);
    assert.equal(f.sheet.visible, false);
    assert.deepEqual(f.calls.map(call => call[0]), [target]);
  }
});

async function parsePrivateDraft(fields, sequence = 7, prefix = []) {
  const f = uiFixture();
  for (const path of ['models/User', 'models/Draft', 'services/network/NetworkTypes', 'services/network/NetworkResults',
    'services/draft/DraftService']) f.load(path);
  const row = { draft_key: 'new_private_message_42', sequence,
    data: JSON.stringify({ action: 'privateMessage', title: '私信原标题', reply: '正文', ...fields }) };
  const svc = new (f.run('DraftService'))({ getJson: async () => ({ success: true, statusCode: 200,
    data: JSON.stringify({ drafts: [...prefix, row] }) }) });
  const result = await svc.getPage(0);
  assert.equal(result.data?.drafts.length, 1);
  return JSON.parse(JSON.stringify(result.data.drafts[0]));
}

test('one broken list entry does not hide other private drafts', async () => {
  const item = await parsePrivateDraft({ recipients: 'alice,bob' }, 7, [null, {}, 'bad']);
  assert.deepEqual(item.recipientUsernames, ['alice', 'bob']);
});

for (const sequence of [null, -1, 1.1, '7']) test(`unknown PM sequence cannot be confused with the first save ${sequence}`, async () => {
  const item = await parsePrivateDraft({ recipients: 'alice,bob' }, sequence);
  const f = fixture(item);
  assert.equal(f.sheet.visible, true);
  assert.match(f.page.previewReason(item), /版本/);
  assert.equal(f.nodes.find(n => n.props.accessibilityText === '删除草稿').props.enabled, false);
  assert.deepEqual(f.calls, []);
});

for (const fields of [
  { recipients: 'Alice, bob.1,alice' },
  { to: [{ username: 'Alice' }, 'bob.1'] },
  { to: ['Alice', 'bob.1'] },
  { recipients: 'Alice,bob.1', to: ['alice', { username: 'Bob.1' }] }
]) test(`all PM recipients survive draft list and native routing ${JSON.stringify(fields)}`, async () => {
  const item = await parsePrivateDraft(fields, 0);
  assert.deepEqual(item.recipientUsernames, ['Alice', 'bob.1']);
  assert.equal(item.title, '私信原标题');
  assert.equal(item.sequence, 0);
  assert.equal(fixture(item).calls[0]?.[0], 'pm');
});

for (const fields of [
  { recipients: 'alice,,bob' }, { recipients: 'alice,mail@example.org' }, { recipients: ' ' },
  { recipients: 'alice', to: ['bob'] }, { recipients: null, to: ['bob'] }, { to: 'alice,bob' },
  { to: ['alice', null] }, { to: ['alice', { name: 'unknown' }] }, { to: ['alice', { username: ' ' }] },
  { to: [{ username: 'alice' }, 'bob,carol'] }, { to: [{ username: 'alice' }, { type: 'group', username: 'group' }] }
]) test(`ambiguous PM draft stays intact and cannot send to a subset ${JSON.stringify(fields)}`, async () => {
  const item = await parsePrivateDraft(fields);
  const f = fixture(item);
  assert.equal(f.sheet.visible, true);
  assert.ok(f.find('正文') && f.find('私信原标题'));
  assert.deepEqual(f.calls, []);
});

test('a callback from a closed preview cannot act on a reopened draft with the same key and sequence', () => {
  const f = fixture();
  const copy = f.find('复制正文').props.onClick;
  const web = f.find('网页草稿箱').props.onClick;
  f.sheet.onDisappear();
  f.open();
  copy(); web();
  assert.deepEqual([f.copies, f.calls], [[], []]);
  f.page.build();
  f.nodes.findLast(node => node.args[0] === '复制正文').props.onClick();
  assert.deepEqual(f.copies, [['text/plain', f.item.reply, 1]]);
});

test('updating draft content invalidates actions captured for its previous contents', () => {
  const f = fixture();
  const copy = f.find('复制正文').props.onClick;
  const web = f.find('网页草稿箱').props.onClick;
  f.page.previewDraft = { ...f.item, reply: '已更新正文' };
  copy(); web();
  assert.deepEqual([f.copies, f.calls], [[], []]);
  f.page.build();
  f.nodes.findLast(node => node.args[0] === '复制正文').props.onClick();
  assert.deepEqual(f.copies, [['text/plain', '已更新正文', 1]]);
});

test('revoked ownership rejects both preview actions before any page cleanup runs', () => {
  const f = fixture();
  f.page.owner = { owns: () => false };
  f.find('复制正文').props.onClick();
  f.find('网页草稿箱').props.onClick();
  assert.deepEqual([f.copies, f.calls], [[], []]);
});

async function resumePrivateDraft({ disk = new Map(), account = 7, fields = {}, failInit = false, dbFailure } = {}) {
  const sent = [], deletes = [], notices = [], dialogs = [], deleted = [];
  const io = draftStorage(disk);
  io.failInit = failInit;
  const db = privateDraftDatabase(disk);
  if (dbFailure) db[dbFailure] = true;
  const f = uiFixture({ DEFAULT_ACCENT: {}, Curve: {}, DialogAlignment: {}, CategoryIndex: class {}, Scroller: class {},
    ...db.platform,
    preferences: io.preferences, HitTestMode: { Block: 1 }, RelativeTime: { fromNow: () => '' },
    LoginGate: { ensureLoggedIn: () => true },
    TransitionEffect: { OPACITY: { animation() {} } }, AppStorage: { setOrCreate() {} },
    DRAFTS_COMPOSER_VISIBLE_KEY: 'overlay', promptToast: (_, msg) => notices.push(msg),
    DraftEventBus: { notifyDeleted: key => deleted.push(key) }, Log: { i() {} },
    friendlyFailure: () => '发送失败', rawFailure: () => 'unavailable',
    AppConstants: { BASE_URL: 'https://linux.do' } });
  f.context.ComposerPage = f.component('ComposerPage');
  for (const path of ['models/User', 'models/Draft', 'services/network/NetworkTypes', 'services/network/NetworkResults',
    'services/network/DiscourseErrors', 'services/session/NativeAccountContext',
    'services/draft/DraftService', 'services/draft/PrivateDraftReceiptStore', 'services/draft/PrivateDraftRecovery',
    'services/topic/TopicService']) f.load(path);
  const revoke = f.run('NativeAccountContext').publish(account, 'tester', () => true);
  const code = readEts('views/pages/DraftsPage').replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/@(?:Component|Builder)\s*/g, '').replace(/@(?:State|StorageProp|Watch)(?:\([^)]*\))?\s*/g, '')
    .replace('export struct DraftsPage', 'class DraftsPage');
  const Page = f.run(`(() => { ${lower(code)}\nreturn DraftsPage; })()`);
  const ok = data => ({ success: true, statusCode: 200, challengeState: 'none', data: JSON.stringify(data) });
  const row = { draft_key: 'new_private_message_100', sequence: 7,
    data: JSON.stringify({ action: 'privateMessage', title: '原标题', reply: '正文', recipients: 'alice,bob',
      to: ['alice', 'bob'] }), created_at: '2026-12-30T11:12:13.000Z', ...fields };
  const control = { response: () => ok({ post: { topic_id: 123 } }), cleanup: () => ok({ success: 'OK' }) };
  const bridge = {
    async getJson(path) { return control.read ? control.read(path) : ok({ drafts: [row] }); },
    async postJson(path, body) { sent.push([path, JSON.parse(body)]); return control.response(); },
    async deleteForm(path, body) { deletes.push([path, body]); return control.cleanup(); }
  };
  const mount = async () => {
    const page = Object.assign(new Page(), { bridge, username: 'tester', recoveryUserId: account,
      ListRoot() {}, loadCategories() {}, refreshAfterDraftChange() {}, getUIContext: () => ({ getHostContext: () => ({}),
        animateTo: (_, cb) => cb(), showAlertDialog: dialog => dialogs.push(dialog) }) });
    page.aboutToAppear();
    await new Promise(resolve => setImmediate(resolve));
    const open = (item = page.drafts[0]) => {
      f.nodes.length = 0; page.openDraft(item); page.build();
      return f.nodes.find(n => n.name === 'ComposerPage')?.args[0];
    };
    const labels = () => {
      f.nodes.length = 0; page.DraftRow(page.drafts[0]);
      return f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]);
    };
    const render = () => {
      f.nodes.length = 0; page.build();
      if (page.previewDraft) page.DraftPreview();
      return f.nodes;
    };
    return { page, open, labels, render };
  };
  return { sent, deletes, notices, dialogs, deleted, ...(await mount()), mount, control, ok, row, io, db, revoke };
}

test('resumed private draft displays the complete destination and uses exactly those recipients on submit', async () => {
  const f = await resumePrivateDraft(), editor = f.open();
  assert.deepEqual(Array.from(editor.recipientUsernames), ['alice', 'bob']);
  assert.equal(editor.initialTitle, '原标题');
  assert.equal(editor.initialText, '正文');
  assert.equal(await editor.onSubmitPrivateMessage('新正文', 12, 20, '新标题'), true);
  assert.equal(f.sent.length, 1);
  const [path, wire] = f.sent[0];
  assert.equal(path, '/posts');
  assert.deepEqual([wire.target_recipients, wire.title, wire.raw], ['alice,bob', '新标题', '新正文']);
  assert.deepEqual(f.deletes, [['/drafts/new_private_message_100.json', 'draft_key=new_private_message_100&sequence=7']]);
  assert.deepEqual(f.deleted, ['new_private_message_100']);
});

test('PM close protects unsaved changes, including system back, and stale callbacks cannot act on a new editor', async () => {
  const f = await resumePrivateDraft(), first = f.open();
  first.onPrivateDraftChange('更新标题', '正文'); f.page.onComposerBackTick();
  assert.equal(f.page.showPrivateComposer, true);
  assert.equal(f.dialogs.length, 1);
  dialogAction(f.dialogs[0], '放弃修改')();
  assert.equal(f.page.showPrivateComposer, false);
  const next = f.open();
  first.onBack(); dialogAction(f.dialogs[0], '放弃修改')();
  assert.equal(await first.onSubmitPrivateMessage('旧', 0, 0, '旧'), false);
  assert.equal(f.page.showPrivateComposer, true);
  next.onPrivateDraftChange('原标题', '改过正文'); next.onBack();
  assert.equal(f.dialogs.length, 2);
  next.onPrivateDraftChange('原标题', '正文'); next.onBack();
  assert.equal(f.page.showPrivateComposer, false);
  assert.deepEqual([f.sent, f.deletes], [[], []]);
});

for (const how of ['throw', 'fail']) test(`confirmed PM remains sent when draft cleanup fails (${how})`, async () => {
  const f = await resumePrivateDraft(), editor = f.open(), wait = Promise.withResolvers();
  f.control.cleanup = () => wait.promise;
  const send = () => editor.onSubmitPrivateMessage('正文', 0, 0, '原标题');
  const pending = send(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.deletes.length, 1);
  editor.onBack(); assert.equal(f.page.showPrivateComposer, true);
  assert.equal(await send(), false);
  if (how === 'throw') wait.reject(new Error('offline'));
  else wait.resolve({ success: false, statusCode: 503 });
  assert.equal(await pending, true);
  assert.match(f.notices.at(-1), /已发送.*草稿/);
  editor.onBack();
  assert.equal(f.open(), undefined);
  assert.ok(f.page.previewDraft);
  assert.match(f.page.previewReason(f.page.previewDraft), /已发送/);
  assert.equal(await send(), false);
  assert.equal(f.sent.length, 1); assert.deepEqual(f.deleted, []);
  assert.ok(f.open({ ...f.page.drafts[0], sequence: 8 }));
});

test('a rejected private draft preserves the editor and needs an explicit new submission', async () => {
  const f = await resumePrivateDraft(), editor = f.open();
  f.control.response = () => ({ success: false, challengeState: 'none', statusCode: 422, data: '{"errors":["正文太短"]}' });
  assert.equal(await editor.onSubmitPrivateMessage('正文', 0, 0, '原标题'), false);
  assert.deepEqual(f.notices, ['发送失败']);
  assert.equal(f.page.showPrivateComposer, true); assert.deepEqual(f.deletes, []); assert.equal(f.sent.length, 1);
  f.control.response = () => f.ok({ action: 'enqueued' });
  assert.equal(await editor.onSubmitPrivateMessage('正文', 0, 0, '原标题'), true);
  assert.match(f.notices.at(-1), /审核/);
  assert.equal(f.sent.length, 2);
});

const submit = editor => editor.onSubmitPrivateMessage('保密正文', 0, 0, '保密标题');

for (const pending of [false, true]) test(`receipt survives page removal and a cold launch (pending=${pending})`, async () => {
  const disk = new Map(), first = await resumePrivateDraft({ disk });
  if (pending) first.control.response = () => first.ok({ action: 'enqueued' });
  first.control.cleanup = () => ({ success: false, statusCode: 503 });
  assert.equal(await submit(first.open()), true);
  first.page.aboutToDisappear();
  const expected = pending ? /审核/ : /已发送/;
  for (const next of [await first.mount(), await resumePrivateDraft({ disk })]) {
    assert.equal(next.open(), undefined);
    assert.match(next.page.previewReason(next.page.previewDraft), expected);
    assert.match(next.labels().join(' '), expected);
  }
  assert.doesNotMatch(JSON.stringify([...disk]), /alice|bob|tester|正文|标题/);
  assert.equal(first.sent.length, 1);
  for (const override of [{ account: 8 }, { fields: { sequence: 8 } }, { fields: { draft_key: 'new_private_message_101' } },
    { fields: { created_at: '2026-12-31T11:12:13.000Z' } }]) {
    assert.ok((await resumePrivateDraft({ disk, ...override })).open());
  }
});

test('concurrently mounted editors cannot submit the same draft twice before or after acknowledgement', async () => {
  const f = await resumePrivateDraft(), first = f.open(), other = (await f.mount()).open();
  const wait = Promise.withResolvers();
  f.control.response = () => wait.promise;
  const pending = submit(first);
  await new Promise(resolve => setImmediate(resolve));
  const duplicate = submit(other);
  await new Promise(resolve => setImmediate(resolve));
  wait.resolve(f.ok({ post: { topic_id: 44 } }));
  assert.equal(await pending, true);
  assert.equal(await duplicate, false);
  assert.equal(await submit(other), false);
  assert.equal(f.sent.length, 1);
  assert.equal(f.deletes.length, 1);
});

for (const reason of ['exception', 'gateway', 'empty', 'timeout']) {
  test(`unconfirmed ${reason} cannot be repeated without checking, even after restart`, async () => {
    const disk = new Map(), f = await resumePrivateDraft({ disk }), editor = f.open();
    f.control.response = () => {
      if (reason === 'exception') throw Error('connection ended');
      if (reason === 'empty') return f.ok({});
      return { success: false, statusCode: reason === 'timeout' ? 408 : 503, challengeState: 'none' };
    };
    assert.equal(await submit(editor), false);
    assert.match(f.notices.at(-1), /检查私信列表/);
    assert.equal(f.page.showPrivateComposer, true);
    assert.equal(await submit(editor), false);
    assert.equal(f.sent.length, 1);
    assert.deepEqual(f.deletes, []);
    f.page.aboutToDisappear();
    f.dialogs[0].secondaryButton.action();
    const next = await resumePrivateDraft({ disk });
    assert.match(next.labels().join(' '), /待核对/);
    const resumed = next.open();
    assert.equal(await submit(resumed), false);
    assert.match(next.dialogs[0].message, /私信列表/);
    next.dialogs[0].primaryButton.action();
    assert.equal(await submit(resumed), false);
    next.dialogs[1].secondaryButton.action();
    assert.equal(next.sent.length, 0, 'confirmation alone is not send consent');
    assert.equal(await submit(resumed), true);
    assert.equal(next.sent.length, 1);
  });
}

test('a hard stop during POST leaves a check-required marker before the transport receives any content', async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk }), wait = Promise.withResolvers();
  let atDispatch;
  f.control.response = () => { atDispatch = new Map(disk); return wait.promise; };
  const pending = submit(f.open());
  await new Promise(resolve => setImmediate(resolve));
  f.revoke();
  wait.resolve(f.ok({ post: { topic_id: 44 } }));
  assert.equal(await pending, false);
  assert.deepEqual(f.deletes, []);
  assert.ok(atDispatch?.size > 0);
  const afterCrash = await resumePrivateDraft({ disk: atDispatch });
  assert.equal(await submit(afterCrash.open()), false);
  assert.deepEqual(afterCrash.sent, []);
  assert.match(afterCrash.dialogs.at(-1).title, /未确认/);
});

for (const failure of ['failInit', 'failRead', 'failWrite', 'failFlush']) {
  test(`local ${failure} blocks a PM before dispatch without losing the original draft`, async () => {
    const f = await resumePrivateDraft({ failInit: failure === 'failInit' });
    f.io[failure] = true;
    const editor = f.open();
    if (editor) {
      assert.equal(await submit(editor), false);
      assert.match(f.notices.at(-1), /存储/);
    } else {
      assert.match(f.page.previewReason(f.page.previewDraft), /存储/);
    }
    assert.deepEqual([f.sent, f.deletes, [...f.io.disk], [...f.io.cache]], [[], [], [], []]);
    assert.equal(f.page.drafts[0].reply, '正文');
  });
}

test('failed receipt flush retains the confirmed UI and requires a check after restart', async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk });
  f.control.response = () => { f.io.failFlush = true; return f.ok({ post: { topic_id: 42 } }); };
  f.control.cleanup = () => ({ success: false, statusCode: 503 });
  assert.equal(await submit(f.open()), true);
  const next = await f.mount();
  assert.equal(next.open(), undefined);
  assert.match(next.page.previewReason(next.page.previewDraft), /已发送/);
  const restarted = await resumePrivateDraft({ disk });
  assert.equal(await submit(restarted.open()), false);
  assert.deepEqual(restarted.sent, []);
});

test('an old check dialog cannot release a newer unconfirmed attempt, even in the same editor', async () => {
  const f = await resumePrivateDraft(), editor = f.open();
  f.control.response = () => f.ok({});
  assert.equal(await submit(editor), false);
  assert.equal(await submit(editor), false);
  const stale = f.dialogs[0].secondaryButton.action;
  stale();
  assert.equal(await submit(editor), false);
  stale();
  assert.equal(await submit(editor), false);
  assert.equal(f.sent.length, 2);
  assert.equal(f.dialogs.length, 2);
  f.revoke();
  f.dialogs[1].secondaryButton.action();
  const next = await resumePrivateDraft({ disk: f.io.disk });
  assert.equal(await submit(next.open()), false);
  assert.equal(next.sent.length, 0);
});

test('a late acknowledgement after logout belongs to the original account and never cleans up the next one', async () => {
  const f = await resumePrivateDraft(), wait = Promise.withResolvers();
  f.control.response = () => wait.promise;
  const pending = submit(f.open());
  f.revoke();
  wait.resolve(f.ok({ action: 'enqueued' }));
  assert.equal(await pending, false);
  assert.deepEqual([f.deletes, f.notices, f.deleted], [[], [], []]);
  const disk = f.io.disk;
  assert.ok((await resumePrivateDraft({ disk, account: 8 })).open());
  const original = await resumePrivateDraft({ disk });
  assert.equal(original.open(), undefined);
  assert.match(original.labels().join(' '), /审核/);
});

test('a failed review flush cannot unlock an uncertain draft in the shared cache', async () => {
  const f = await resumePrivateDraft(), editor = f.open();
  f.control.response = () => f.ok({});
  await submit(editor); await submit(editor);
  f.io.failFlush = true;
  f.dialogs[0].secondaryButton.action();
  assert.match(f.notices.at(-1), /存储/);
  f.io.failFlush = false;
  assert.equal(await submit(editor), false);
  assert.equal(f.sent.length, 1);
  assert.deepEqual([...f.io.cache], [...f.io.disk]);
});

test('a corrupted receipt cannot be silently treated as a new private message', async () => {
  const f = await resumePrivateDraft();
  assert.equal(await submit(f.open()), true);
  const disk = f.io.disk;
  assert.ok(disk.size);
  for (const key of disk.keys()) disk.set(key, 'unknown-status');
  const next = await resumePrivateDraft({ disk });
  assert.equal(next.open(), undefined);
  assert.match(next.page.previewReason(next.page.previewDraft), /存储/);
  assert.deepEqual(next.sent, []);
});

for (const phase of ['before-send', 'during-send']) test(`a recreated draft seen ${phase} cannot be deleted by the old editor`, async () => {
  const f = await resumePrivateDraft(), editor = f.open(), wait = Promise.withResolvers();
  f.control.response = () => wait.promise;
  const pending = phase === 'during-send' ? submit(editor) : undefined;
  f.row.created_at = '2026-12-31T11:12:13.000Z';
  await f.page.loadInitial();
  wait.resolve(f.ok({ post: { topic_id: 99 } }));
  assert.equal(await (pending ?? submit(editor)), !!pending);
  assert.equal(f.sent.length, pending ? 1 : 0);
  assert.deepEqual(f.deletes, []);
  editor.onBack();
  assert.ok(f.open());
});

test('the next page consumes the raw server rows, including skipped entries and one fully invalid page', async () => {
  const f = await resumePrivateDraft(), offsets = [];
  const row = id => ({ ...f.row, draft_key: `new_private_message_${id}` });
  f.control.read = path => {
    const offset = Number(new URL(path, 'https://linux.do').searchParams.get('offset'));
    offsets.push(offset);
    if (offset === 0) return f.ok({ drafts: [null, ...Array.from({ length: 29 }, (_, i) => row(i))] });
    if (offset === 30) return f.ok({ drafts: Array(30).fill(null) });
    if (offset === 60) return f.ok({ drafts: [row(60)] });
    return f.ok({ drafts: [] });
  };
  await f.page.loadInitial(); await f.page.loadMore();
  assert.deepEqual(offsets, [0, 30, 60]);
  assert.equal(f.page.drafts.length, 30);
  assert.equal(f.page.drafts.at(-1).draftKey, 'new_private_message_60');
  assert.equal(f.page.pageOffset, 61);
  assert.equal(f.page.hasMore, false);
});

test('broken pagination is bounded and never replaces a good list with an apparent empty inbox', async () => {
  const f = await resumePrivateDraft();
  for (const payload of [{ drafts: Array(30).fill(null) }, { drafts: 'not a list' }, {}]) {
    let requests = 0;
    f.control.read = () => { if (++requests > 3) throw Error('runaway'); return f.ok(payload); };
    await f.page.loadInitial();
    assert.ok(requests > 0 && requests <= 3);
    assert.equal(f.page.loadFailed, true);
    assert.equal(f.page.drafts[0].reply, '正文');
  }
});

function dialogAction(dialog, label) {
  const button = (dialog.buttons ?? [dialog.primaryButton, dialog.secondaryButton]).find(b => b.value === label);
  assert.ok(button, `expected ${label} in ${dialog.title}`);
  return button.action;
}

const previewButton = (f, text) => f.render().find(n => n.name === 'Button' && n.args[0] === text)?.props.onClick;
const currentEditor = f => f.render().find(n => n.name === 'ComposerPage')?.args[0];
const changedRemote = fields => ({ data: JSON.stringify({ action: 'privateMessage', recipients: 'alice,bob',
  title: '原标题', reply: '正文', ...fields }) });

test('PM editing preserves the literal remote title separately from the list display', async () => {
  const f = await resumePrivateDraft({ fields: { title: '展示', ...changedRemote({ title: ' 私信  ' }) } });
  assert.equal(f.page.drafts[0].displayTitle, '私信');
  assert.equal(f.open().initialTitle, ' 私信  ');
  const blank = await resumePrivateDraft({ fields: { title: '其他标题', ...changedRemote({ title: '' }) } });
  assert.equal(blank.open().initialTitle, '');
});

for (const [title, body] of [[' 本机标题 ', ' 本机正文\n\n'], ['', ''], ['原标题', ' **本机**  ']]) {
  test(`PM edits survive abrupt process death without sending or leaking to receipt storage ${JSON.stringify([title, body])}`, async () => {
    const disk = new Map(), f = await resumePrivateDraft({ disk });
    f.open().onPrivateDraftChange(title, body);
    const next = await resumePrivateDraft({ disk }), editor = next.open();
    assert.deepEqual([editor.initialTitle, editor.initialText], [title, body]);
    assert.deepEqual([...editor.recipientUsernames], ['alice', 'bob']);
    assert.match(next.labels().join(' '), /本机/);
    assert.deepEqual([f.sent, f.deletes, next.sent, next.deletes, [...disk]], [[], [], [], [], []]);
    for (const args of [{ account: 8 }, { fields: { draft_key: 'new_private_message_x' } }]) {
      const other = (await resumePrivateDraft({ disk, ...args })).open();
      assert.deepEqual([other.initialTitle, other.initialText], ['原标题', '正文']);
    }
  });
}

test('keep, continue and explicit discard are distinct; discard can never erase a later edit', async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk }), editor = f.open();
  editor.onPrivateDraftChange('一', '二'); f.page.onComposerBackTick();
  const d = f.dialogs.at(-1);
  dialogAction(d, '继续编辑')();
  editor.onPrivateDraftChange('三', '四'); dialogAction(d, '放弃修改')();
  assert.ok(currentEditor(f));
  editor.onBack(); dialogAction(f.dialogs.at(-1), '保留在本机')();
  assert.equal(currentEditor(f), undefined);
  editor.onPrivateDraftChange('旧', '旧');
  const resumed = f.open();
  assert.deepEqual([resumed.initialTitle, resumed.initialText], ['三', '四']);
  resumed.onBack(); dialogAction(f.dialogs.at(-1), '放弃修改')();
  const original = (await resumePrivateDraft({ disk })).open();
  assert.deepEqual([original.initialTitle, original.initialText], ['原标题', '正文']);
  assert.deepEqual([f.sent, f.deletes], [[], []]);
});

for (const fields of [{ sequence: 8 }, changedRemote({ title: '新标题' }), changedRemote({ reply: '远端' }),
  changedRemote({ title: ' 原标题 ' })]) test(`PM divergence keeps both versions until an explicit choice ${JSON.stringify(fields)}`, async () => {
  const disk = new Map(), first = await resumePrivateDraft({ disk });
  first.open().onPrivateDraftChange('本地题', '本地文');
  const next = await resumePrivateDraft({ disk, fields });
  assert.equal(next.open(), undefined);
  const labels = next.render().filter(n => n.name === 'Text').map(n => n.args[0]);
  for (const value of ['本地题', '本地文', next.page.drafts[0].title, next.page.drafts[0].reply]) assert.ok(labels.includes(value), value);
  const old = previewButton(next, '放弃本机版');
  next.page.closePreview(); next.open(); old();
  assert.equal(currentEditor(next), undefined);
  previewButton(next, '继续本机版')();
  assert.equal(currentEditor(next).initialText, '本地文');
  assert.equal((await resumePrivateDraft({ disk, fields })).open().initialText, '本地文');
  assert.deepEqual([next.sent, next.deletes], [[], []]);
});

for (const fields of [changedRemote({ recipients: 'carol' }), { created_at: '2026-12-31T01:02:03.000Z' }]) {
  test(`changed PM audience or creation cannot inherit private text ${JSON.stringify(fields)}`, async () => {
    const disk = new Map(), f = await resumePrivateDraft({ disk });
    f.open().onPrivateDraftChange('题', '仅原收件人可见');
    const next = await resumePrivateDraft({ disk, fields });
    assert.equal(next.open(), undefined);
    assert.equal(previewButton(next, '继续本机版'), undefined);
    assert.ok(previewButton(next, '复制本机正文'));
    previewButton(next, '放弃本机版')();
    assert.equal(currentEditor(next).initialText, '正文');
    assert.equal((await resumePrivateDraft({ disk, fields })).open().initialText, '正文');
    assert.deepEqual([next.sent, next.deletes], [[], []]);
  });
}

for (const patch of [{ recipients: 'carol' }, { title: '被替换' }, { reply: '已变更' }]) {
  test(`a same-sequence refresh invalidates stale PM send and cleanup ${JSON.stringify(patch)}`, async () => {
    const f = await resumePrivateDraft(), editor = f.open();
    Object.assign(f.row, changedRemote(patch)); await f.page.loadInitial();
    assert.equal(await submit(editor), false);
    assert.deepEqual([f.sent, f.deletes], [[], []]);
  });
}

test('a second editor cannot overwrite, submit or discard another window’s local PM', async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk }), a = f.open(), b = (await f.mount()).open();
  a.onPrivateDraftChange('一', '首稿'); b.onPrivateDraftChange('二', '次稿');
  assert.match(f.notices.at(-1), /未保存|已变化/);
  assert.equal(await submit(b), false);
  b.onBack(); dialogAction(f.dialogs.at(-1), '放弃修改')();
  assert.equal((await resumePrivateDraft({ disk })).open().initialText, '首稿');
  f.revoke(); a.onPrivateDraftChange('三', '旧账号');
  assert.equal((await resumePrivateDraft({ disk })).open().initialText, '首稿');
  assert.deepEqual([f.sent, f.deletes], [[], []]);
});

for (const status of [422, 503]) test(`PM recovery after HTTP ${status} retains edits and respects the receipt`, async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk }), editor = f.open();
  editor.onPrivateDraftChange('保密标题', '保密正文');
  f.control.response = () => ({ success: false, challengeState: 'none', statusCode: status });
  assert.equal(await submit(editor), false);
  const next = await resumePrivateDraft({ disk }), resumed = next.open();
  assert.equal(resumed.initialText, '保密正文');
  if (status === 503) {
    assert.equal(await submit(resumed), false);
    assert.deepEqual(next.sent, []); dialogAction(next.dialogs.at(-1), '已核对，未发送')();
  }
  assert.equal(await submit(resumed), true);
  assert.equal(next.sent.length, 1);
  assert.equal((await resumePrivateDraft({ disk, fields: { sequence: 8 } })).open().initialText, '正文');
});

for (const dbFailure of ['failInit', 'failRead']) test(`PM encrypted storage ${dbFailure} cannot look like an empty recovery`, async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk });
  f.open().onPrivateDraftChange('私信', '本机文字');
  assert.equal(f.db.config.encrypt, true); assert.equal(f.db.config.securityLevel, 3);
  const next = await resumePrivateDraft({ disk, dbFailure });
  assert.equal(next.open(), undefined);
  assert.ok(next.render().some(n => n.name === 'Text' && /本机.*读取|读取.*本机/.test(n.args[0])));
  assert.equal((await resumePrivateDraft({ disk })).open().initialText, '本机文字');
  assert.deepEqual([next.sent, next.deletes, [...disk], f.db.openResults, next.db.openResults], [[], [], [], 0, 0]);
});

test('PM write failure is visible, preserving the last durable revision until explicit retry', async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk }), editor = f.open();
  editor.onPrivateDraftChange('标题', '已保存'); f.db.failWrite = true;
  editor.onPrivateDraftChange('标题', '未保存');
  assert.match(f.notices.at(-1), /未保存/);
  editor.onBack(); dialogAction(f.dialogs.at(-1), '保留在本机')();
  assert.ok(currentEditor(f));
  assert.equal((await resumePrivateDraft({ disk })).open().initialText, '已保存');
  assert.equal(await submit(editor), false);
  f.db.failWrite = false; editor.onBack(); dialogAction(f.dialogs.at(-1), '保留在本机')();
  assert.equal(currentEditor(f), undefined);
  assert.equal((await resumePrivateDraft({ disk })).open().initialText, '未保存');
  assert.deepEqual([f.sent, f.deletes, [...disk]], [[], [], []]);
});

test('deletion discloses the local copy and checks its revision again before dispatch', async () => {
  const disk = new Map(), f = await resumePrivateDraft({ disk }), editor = f.open();
  editor.onPrivateDraftChange('本地', '一');
  const next = await f.mount(); next.page.confirmDelete(next.page.drafts[0]);
  assert.match(f.dialogs.at(-1).message, /本机/);
  editor.onPrivateDraftChange('本地', '二');
  dialogAction(f.dialogs.at(-1), '删除')(); await new Promise(r => setImmediate(r));
  assert.deepEqual(f.deletes, []);
  const last = await f.mount(); last.page.confirmDelete(last.page.drafts[0]);
  dialogAction(f.dialogs.at(-1), '删除')(); await new Promise(r => setImmediate(r));
  assert.equal(f.deletes.length, 1);
  assert.equal((await resumePrivateDraft({ disk })).open().initialText, '正文');
});

test('when a refreshed PM changes during send, cleanup never deletes the new server contents', async () => {
  const f = await resumePrivateDraft(), editor = f.open(), wait = Promise.withResolvers();
  f.control.response = () => wait.promise;
  const pending = submit(editor);
  Object.assign(f.row, changedRemote({ recipients: 'new' })); await f.page.loadInitial();
  wait.resolve(f.ok({ post: { topic_id: 44 } }));
  assert.equal(await pending, true);
  assert.deepEqual(f.deletes, []);
});
