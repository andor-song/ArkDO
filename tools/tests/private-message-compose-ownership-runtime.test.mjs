import assert from 'node:assert/strict';
import test from 'node:test';
import { editPageFixture as fixture, deferredEdit as deferred, flushEdit as flush, editOk as ok, editFailure as failure } from './helpers/edit-page-vm.mjs';
const make = options => fixture('PrivateMessageComposePage', options);

test('temporary search coverage during local PM restore does not revoke a valid editor', async () => {
  const disk = new Map(), original = make({ disk }); await original.mount();
  original.page.changeText('私信', '没有发送的正文'); original.page.aboutToDisappear();
  const f = make({ disk }); const opening = f.mount(); f.hideRoute(); await opening;
  f.page.changeText('后台', '不允许编辑'); await f.page.send();
  assert.equal(f.calls.length, 0); assert.equal(f.backs(), 0);
  f.showRoute(); assert.equal(f.page.body, '没有发送的正文');
  f.page.changeText('私信', '继续编辑'); assert.equal(f.page.body, '继续编辑');
});

test('identity change under search coverage still revokes an in-flight PM restore', async () => {
  const f = make(); const opening = f.mount(); f.hideRoute(); f.changeSession();
  await opening; f.showRoute(); f.page.changeText('过期', '禁止编辑');
  assert.equal(f.page.body, ''); assert.equal(f.page.editorExpired, true);
});

test('manual PM input accepts only one username per chip and never drops a typed but unconfirmed recipient', async () => {
  const f = make(); await f.mount(); f.page.body = '正文';
  f.page.addRecipient('@BOB'); f.page.addRecipient('alice,carol');
  assert.deepEqual(Array.from(f.page.recipients), ['bob']);
  assert.match(f.toasts.at(-1), /逐个/);
  f.page.onRecipientInputChanged('alice'); await f.page.send();
  assert.equal(f.calls.filter(c => c[0] === 'send').length, 0);
  assert.match(f.toasts.at(-1), /添加|确认/);
  f.page.addRecipient('@alice'); await f.page.send();
  assert.deepEqual(Array.from(f.calls.find(c => c[0] === 'send')[1]), ['bob', 'alice']);
});

test('PM review queue is clearly distinguished from delivery and cannot be resubmitted', async () => {
  const f = make({ handlers: { send: async () => ok({ pending: true }) } });
  await f.mount(); f.page.body = '正文'; await f.page.send(); await f.page.send();
  assert.match(f.toasts.at(-1), /审核/);
  assert.equal(f.calls.filter(c => c[0] === 'send').length, 1);
});
for (const invalidate of ['aboutToDisappear', 'changeSession', 'changeSite', 'hideRoute']) {
  test(`PM send late after ${invalidate} cannot toast or close a different page`, async () => {
    const wait = deferred(), f = make({ handlers: { send: () => wait.promise } }); await f.mount(); f.page.body = 'private';
    const pending = f.page.send();
    invalidate === 'aboutToDisappear' ? f.page.aboutToDisappear() : f[invalidate]();
    wait.resolve(ok({ topicId: 42 })); await pending;
    assert.equal(f.backs(), 0); assert.equal(f.toasts.length, 0);
  });
  test(`PM suggestions late after ${invalidate} cannot repopulate`, async () => {
    const wait = deferred(), f = make({ handlers: { search: () => wait.promise } }); await f.mount();
    f.page.onRecipientInputChanged('alpha'); const timer = [...f.timers.values()][0]; f.timers.clear(); timer(); await flush();
    invalidate === 'aboutToDisappear' ? f.page.aboutToDisappear() : f[invalidate]();
    wait.resolve(ok([{ username: 'alpha' }])); await flush(); assert.equal(f.page.suggestions.length, 0);
  });
}
for (const action of ['typing', 'clearing', 'adding']) {
  test(`PM ${action} invalidates the old search immediately, not after debounce`, async () => {
    const wait = deferred(), f = make({ handlers: { search: () => wait.promise } }); await f.mount();
    const pending = f.page.searchUsers('alpha');
    if (action === 'adding') f.page.addRecipient('alpha'); else f.page.onRecipientInputChanged(action === 'typing' ? 'beta' : '');
    wait.resolve(ok([{ username: 'old' }])); await pending; assert.equal(f.page.suggestions.length, 0);
  });
}

test('PM success is single-use even before the route finishes disappearing', async () => {
  const f = make(); await f.mount(); f.page.body = 'private'; await f.page.send(); await f.page.send();
  assert.equal(f.calls.filter(c => c[0] === 'send').length, 1); assert.equal(f.backs(), 1);
});

test('PM back action invalidates pending send synchronously before component teardown', async () => {
  const wait = deferred(), f = make({ handlers: { send: () => wait.promise } }); await f.mount(); f.page.body = 'private';
  const pending = f.page.send(); f.render();
  f.nodes.find(n => n.name === 'HdsNavigation').props.titleBar.content.backIcon.action();
  wait.resolve(ok({ topicId: 42 })); await pending; assert.equal(f.backs(), 1); assert.equal(f.toasts.length, 0);
});

test('PM explicit failure is retryable; rejected request is controlled without late navigation', async () => {
  const f = make({ handlers: { send: async () => ({ ...failure, statusCode: 422 }) } }); await f.mount(); f.page.body = 'private';
  await f.page.send(); assert.equal(f.page.sending, false); assert.equal(f.backs(), 0);
  f.handlers.send = async () => { throw new Error('disposed'); }; await f.page.send();
  assert.equal(f.page.sending, false); assert.equal(f.backs(), 0); assert.equal(f.toasts.length, 2);
  assert.equal(f.calls.filter(c => c[0] === 'send').length, 2);
});

test('a covered successful PM shows a sent state on return and cannot be sent a second time', async () => {
  const wait = deferred(), f = make({ handlers: { send: () => wait.promise } }); await f.mount(); f.page.body = 'private';
  const pending = f.page.send(); f.hideRoute(); wait.resolve(ok({ topicId: 42 })); await pending;
  assert.equal(f.page.sending, false); assert.equal(f.page.sent, true); assert.equal(f.backs(), 0);
});

test('session refresh explicitly invalidates the editor with a return path instead of leaving a silent dead form', async () => {
  const f = make(); await f.mount();
  f.changeSession();
  f.render();
  const texts = f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]).join(' ');
  assert.match(texts, /会话已更新/);
  assert.equal(f.nodes.some(n => n.name === 'TextInput' || n.name === 'TextArea'), false);
  const back = f.nodes.find(n => n.name === 'Button' && n.args[0] === '返回');
  assert.ok(back?.props.onClick);
  back.props.onClick();
  assert.equal(f.backs(), 1);
});

const sent = f => f.calls.filter(c => c[0] === 'send');
const button = (f, text) => f.render().find(n => n.name === 'Button' && n.args[0] === text);
const rich = f => f.render().find(n => n.name === 'ComposerPage')?.args[0];
const menu = f => f.render().find(n => n.name === 'HdsNavigation').props.titleBar.content;
const action = (dialog, value) => dialog.buttons.find(b => b.value === value).action;
const mount = async (disk, opts) => { const f = make({ disk, ...opts }); await f.mount(); return f; };
function input(f, key, value) {
  const node = f.render().find(n => key === 'body' ? n.name === 'TextArea' :
    n.name === 'TextInput' && n.args[0].placeholder.startsWith(key === 'title' ? '标题' : '用户名'));
  assert.ok(node, key);
  // Simulate $$ writing through before the change callback.
  if (key === 'body' || key === 'title') f.page[key] = value;
  node.props.onChange?.(value);
}
const profile = (fixedRecipientId = 42, initialRecipient = 'bob') => ({ props: { initialRecipient, fixedRecipientId } });

test('new PM cold start restores confirmed chips, pending input and exact text without searching or sending', async () => {
  const disk = new Map(), f = await mount(disk);
  f.page.addRecipient('alice'); input(f, 'recipientInput', '@new'); input(f, 'title', ' 标题 '); input(f, 'body', ' 正文\n\n');
  const next = await mount(disk);
  assert.deepEqual([...next.page.recipients], ['bob','alice']);
  assert.deepEqual([next.page.recipientInput, next.page.title, next.page.body], ['@new', ' 标题 ', ' 正文\n\n']);
  assert.equal(next.timers.size, 0); assert.deepEqual(next.calls, []); await next.page.send();
  assert.deepEqual(sent(next), []);
  next.page.removeRecipient('alice'); input(next, 'recipientInput', '');
  const last = await mount(disk); assert.deepEqual([...last.page.recipients], ['bob']);
  assert.equal(last.page.recipientInput, ''); assert.equal(last.db.config.encrypt, true);
  assert.equal(last.db.openResults, 0); assert.equal(disk.size, 0);
});

test('an empty new PM route remembers an unconfirmed recipient alone, and supports clearing all fields', async () => {
  const disk = new Map(), opts = { props: { initialRecipient: '' } }, f = await mount(disk, opts);
  input(f, 'recipientInput', 'pending'); const next = await mount(disk, opts);
  assert.equal(next.page.recipientInput, 'pending'); input(next, 'recipientInput', '');
  assert.equal(next.db.db.prepare('SELECT count(*) AS n FROM edits').get().n, 0);
});

test('profile one-to-one PM retains native rich editing, only for the same account, user ID and username', async () => {
  const disk = new Map(), f = await mount(disk, profile());
  const edit = rich(f); assert.ok(edit?.composePrivateMessage); assert.deepEqual([...edit.recipientUsernames], ['bob']);
  edit.onPrivateDraftChange(' 标题 ', '> 保密正文 ');
  for (const opts of [profile(43), profile(42, 'carol'), { ...profile(), account: 8 }]) {
    const other = await mount(disk, opts); assert.equal(rich(other).initialText, '');
  }
  const multi = await mount(disk); assert.equal(multi.page.body, ''); input(multi, 'body', '独立');
  const same = await mount(disk, profile()); const restored = rich(same);
  assert.deepEqual([restored.initialTitle, restored.initialText], [' 标题 ', '> 保密正文 ']);
  assert.equal(await restored.onSubmitPrivateMessage('不同的正文', 1, 2, '标题'), false);
  assert.deepEqual(sent(same), []);
  assert.equal(await restored.onSubmitPrivateMessage('> 保密正文', 11, 22, '标题'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent(same))), [['send',['bob'],'> 保密正文','标题',11,22]]);
  assert.equal(rich(await mount(disk, profile())).initialText, ''); assert.equal((await mount(disk)).page.body, '独立');
});

for (const mode of ['multi', 'profile']) test(`${mode} interrupted new PM stays read-only across restart until manual review`, async () => {
  const disk = new Map(), wait = deferred(), opts = mode === 'multi' ? {} : profile();
  const f = await mount(disk, { ...opts, handlers: { send: () => wait.promise } });
  if (mode === 'multi') input(f, 'body', '保密正文'); else rich(f).onPrivateDraftChange('', '保密正文');
  const pending = mode === 'multi' ? f.page.send() : rich(f).onSubmitPrivateMessage('保密正文', 1, 2, '');
  assert.equal(sent(f).length, 1); assert.doesNotMatch(JSON.stringify([...disk]), /保密正文|bob/);
  const next = await mount(disk, opts);
  assert.ok(button(next, '核对发送结果')); assert.ok(!rich(next));
  assert.ok(!next.nodes.some(n => n.name === 'TextArea')); await next.page.send(); assert.deepEqual(sent(next), []);
  button(next, '核对发送结果').props.onClick(); action(next.dialogs.at(-1), '取消')(); assert.ok(button(next, '核对发送结果'));
  button(next, '核对发送结果').props.onClick(); action(next.dialogs.at(-1), '已核对，未发送')();
  assert.deepEqual(sent(next), []);
  if (mode === 'multi') { assert.equal(next.page.body, '保密正文'); await next.page.send(); }
  else { assert.equal(rich(next).initialText, '保密正文'); await rich(next).onSubmitPrivateMessage('保密正文', 0, 0, ''); }
  assert.equal(sent(next).length, 1); wait.resolve(failure); await pending;
});

for (const outcome of ['throw', 0, 200, 503, 504]) test(`unknown new PM result ${outcome} blocks repeat and permits confirmed cleanup only`, async () => {
  const disk = new Map(), f = await mount(disk, { handlers: { send: async () => {
    if (outcome === 'throw') throw Error('connection ended'); return { ...failure, statusCode: outcome };
  } } });
  input(f, 'body', '正文'); await f.page.send(); await f.page.send(); assert.equal(sent(f).length, 1);
  assert.match(f.toasts.at(-1), /核对|确认/);
  const next = await mount(disk); button(next, '核对发送结果').props.onClick();
  action(next.dialogs.at(-1), '已发送或待审核')(); assert.equal(next.backs(), 1);
  assert.deepEqual(sent(next), []); assert.equal((await mount(disk)).page.body, '');
});

test('new PM status after 422 keeps the private text editable, pending clears only this revision', async () => {
  const disk = new Map(), f = await mount(disk, { handlers: { send: async () => ({ ...failure, statusCode: 422 }) } });
  input(f,'title','标题'); input(f,'body','正文'); await f.page.send();
  const next = await mount(disk, { handlers: { send: async () => ok({ pending: true }) } });
  assert.equal(next.page.body, '正文'); await next.page.send(); assert.match(next.toasts.at(-1), /审核/);
  const reopened = await mount(disk); assert.equal(reopened.page.body, ''); assert.equal(reopened.page.title, '');
  await f.page.send(); assert.equal(sent(f).length, 1);
});

test('new PM changes and old dialog do not overwrite or delete a newer revision in another window', async () => {
  const disk = new Map(), a = await mount(disk); input(a, 'body', '一'); menu(a).backIcon.action();
  const b = await mount(disk); input(b, 'body', '二');
  action(a.dialogs.at(-1), '放弃修改')(); await a.page.send(); assert.deepEqual(sent(a), []);
  const c = await mount(disk); assert.equal(c.page.body, '二'); menu(c).backIcon.action();
  const stale = action(c.dialogs.at(-1), '放弃修改'); action(c.dialogs.at(-1), '继续编辑')();
  input(c, 'body', '三'); stale(); assert.equal(c.backs(), 0); menu(c).backIcon.action();
  action(c.dialogs.at(-1), '保留在本机')(); assert.equal(c.backs(), 1);
  const last = await mount(disk); assert.equal(last.page.body, '三'); menu(last).backIcon.action();
  action(last.dialogs.at(-1), '放弃修改')(); assert.equal((await mount(disk)).page.body, '');
});

for (const fault of ['failInit', 'failRead', 'guest']) test(`new PM fails closed without private storage or verified owner: ${fault}`, async () => {
  const disk = new Map(), f = make({ disk, account: fault === 'guest' ? null : 7 });
  if (fault !== 'guest') f.db[fault] = true;
  await f.mount(); assert.ok(!f.render().some(n => n.name === 'TextArea'));
  f.page.body = '正文'; await f.page.send(); assert.deepEqual(sent(f), []);
});

test('PM private write or receipt failure cannot dispatch; retry preserves the original text', async () => {
  const disk = new Map(), f = await mount(disk);
  input(f, 'body', '第一版'); f.db.failWrite = true; input(f, 'body', '第二版'); await f.page.send();
  assert.deepEqual(sent(f), []); assert.equal((await mount(disk)).page.body, '第一版');
  f.db.failWrite = false; f.receipts.failFlush = true; await f.page.send(); assert.deepEqual(sent(f), []);
  f.receipts.failFlush = false; await f.page.send(); assert.equal(sent(f).length, 1);
});

test('account replacement clears a live form and disables the old callbacks without losing the original draft', async () => {
  const disk = new Map(), f = await mount(disk); input(f, 'body', '保密'); input(f, 'title', '保密标题');
  const old = f.render().find(n => n.name === 'TextArea').props.onChange;
  f.run("NativeAccountContext.publish(8,'other',()=>true)");
  old?.('过期'); f.page.addRecipient('new'); await f.page.send(); assert.deepEqual(sent(f), []);
  assert.deepEqual([f.page.body, f.page.title, f.page.recipients.length], ['', '', 0]);
  assert.equal((await mount(disk, { account: 8 })).page.body, ''); assert.equal((await mount(disk)).page.body, '保密');
});

for (const outcome of [{ topicId: 81 }, { pending: true }]) test(`acknowledged PM survives failed cleanup without resend: ${JSON.stringify(outcome)}`, async () => {
  const disk = new Map(), wait = deferred(), f = await mount(disk, { handlers: { send: () => wait.promise } });
  input(f, 'body', '交付'); const pending = f.page.send(); f.db.failWrite = true;
  wait.resolve(ok(outcome)); await pending;
  const next = await mount(disk); await next.page.send(); assert.equal(sent(next).length, 0);
  assert.ok(!next.render().some(n => n.name === 'TextArea')); assert.equal([...disk.values()][0], outcome.pending ? 'pending' : 'sent');
  button(next, '清理本机草稿').props.onClick(); assert.equal(next.backs(), 1); assert.equal(disk.size, 0);
  assert.equal((await mount(disk)).page.body, '');
});

test('a second window in this process cannot release a busy PM or edit the sending revision', async () => {
  const wait = deferred(), f = await mount(new Map(), { handlers: { send: () => wait.promise } });
  input(f,'body','原文'); const pending = f.page.send();
  const other = await f.run("NewPrivateDraft.open({}, NativeAccountContext.get(), 'bob', 0)");
  assert.equal(other.status(), 'busy'); assert.equal(other.begin(), false);
  assert.equal(other.save({ recipients: ['bob'], input: '', title: '', body: '不能覆盖' }), false);
  assert.equal(other.confirm(other.review(), false), false);
  f.changeSession(); wait.resolve(ok({ topicId: 123 })); await pending;
  assert.equal(other.status(), 'unavailable'); assert.equal(f.page.body, '');
  assert.equal(f.receipts.disk.size, 0); assert.equal(f.toasts.length, 0);
});

test('damaged private record cannot replace the fixed recipient or open the rich editor', async () => {
  const disk = new Map(), f = await mount(disk, profile()); rich(f).onPrivateDraftChange('', '私信');
  f.db.db.prepare("UPDATE edits SET payload=replace(payload, 'bob', 'eve')").run();
  const next = await mount(disk, profile()); assert.ok(!rich(next)); assert.equal(next.page.body, '');
  await next.page.send(); assert.equal(sent(next).length, 0);
});

test('profile identity changes block saving, sending and stale preview callbacks but not closing', async () => {
  const disk = new Map(); let match = true;
  const f = await mount(disk, { props: { ...profile().props, matchesRecipient: () => match,
    bridge: { downloadMedia: async () => 'file' } } });
  const editor = rich(f); editor.onPrivateDraftChange('', '原文'); match = false;
  editor.onPrivateDraftChange('', '新正文'); assert.equal(await editor.onSubmitPrivateMessage('原文', 1, 1, ''), false);
  await assert.rejects(editor.onResolveMedia('/video')); assert.deepEqual(sent(f), []); editor.onBack();
  assert.equal(f.backs(), 1); assert.equal(rich(await mount(disk, profile())).initialText, '原文');
});

test('system back asks before leaving a multi-user draft and ignores a covered page', async () => {
  const f = await mount(new Map()); input(f, 'title', '未发'); f.hideRoute(); f.page.onComposeBackTick?.();
  assert.equal(f.dialogs.length, 0); f.showRoute(); f.page.onComposeBackTick?.(); assert.equal(f.dialogs.length, 1);
  action(f.dialogs[0], '保留在本机')(); assert.equal(f.backs(), 1);
});
