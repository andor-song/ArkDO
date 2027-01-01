// Execute the production composer and its registered input handlers, not a model of its change logic.
import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { draftPreferences } from './helpers/draft-disk.mjs';

const source = readEts('views/pages/ComposerPage');
const logic = source.slice(0, source.indexOf('  build()'))
  .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')
  .replace('@Component\nstruct', 'class').replace(/@(StorageProp\(\w+\)|State|Prop) /g, '');
// Keep the editor Column (including its enabled condition), but not the overlay/sheets.
const column = method(source, 'build').match(/Column\(\) \{[\s\S]*?\.enabled\([^\n]+/)[0];
const ui = lower(`editor() { ${column}\n  }\n` +
  ['TopicMetaBar', 'ContentArea', 'DraftRecoveryError'].map(n => method(source, n)).join('\n'))
  .replace(/\$\$this\.(\w+)/g, '{ value: this.$1, changeEvent: v => { this.$1 = v; } }');

function fixture(initial = {}, disk = new Map(), unavailable = false) {
  const changes = [], saves = [], timers = new Map(), selection = [], writes = [];
  const prefs = draftPreferences(disk).getPreferencesSync();
  const site = { epoch: 1, isCurrentEpoch: e => e === site.epoch };
  let now = 100, session = 1, timer = 0, exits = 0, failPut = false;
  const f = uiFixture({ Log: { i() {} }, DraftEventBus: { notifyDeleted() {} },
    promptToast() {}, TOAST_SHORT_MS: 1800, Date: { now: () => now },
    CurrentSite: site, SessionEventBus: { getCurrentVersion: () => session },
    AppConstants: { BASE_URL: 'https://fixture.invalid' }, preferences: { getPreferencesSync: () => ({ ...prefs,
      putSync(k, v) {
        if (failPut) { failPut = false; throw new Error('write failed'); }
        writes.push('put'); prefs.putSync(k, v);
      },
      deleteSync(k) { writes.push('delete'); prefs.deleteSync(k); } }) },
    setTimeout(fn, ms) { timers.set(++timer, { fn, ms }); return timer; }, clearTimeout: id => timers.delete(id),
    window: { getLastWindow: async () => ({ on() {}, off() {} }) }, KeyboardAvoidMode: {}, DEFAULT_ACCENT: {},
    SiteCapabilities: {}, EnterKeyType: {}, FlexWrap: {}, ItemAlign: {}, TextAlign: {}, Curve: {},
    TextAreaController: class { setTextSelection(a,b) { selection.push([a,b]); } caretPosition(i) { selection.push(i); } },
    MarkdownRenderService: class { detach() {} async render(s) { return s; } }, EmojiPreviewHtml: { render: s => s },
    TextDeleteDirection: { BACKWARD: 1 }, getEmojiUrl: name => name === 'smile' ? 'known' : undefined });
  for (const n of ['Flex', 'TextInput', 'TextArea', 'MarkdownToolbar', 'PostRichContent']) f.context[n] = f.component(n);
  for (const n of ['services/draft/DraftPublishRaceGuard', 'services/draft/DraftRecoveryStore', 'utils/markdownInsert',
    'utils/EmojiShortcodeEdit']) f.load(n);
  if (!unavailable) f.run('DraftRecoveryStore.init({})');
  const Page = f.run(`${logic}\n${ui}\n}; ComposerPage`);
  function open(props) {
    const page = Object.assign(new Page(), { composeTopic: true, draftOwnerUserId: 7, CategoryChip() {}, SelectedTagChip() {},
      AddTagChip() {}, refreshSelectedCategoryVisual() {}, onBack: () => exits++, onTextChange: v => changes.push(v),
      draftService: { async saveTopicDraft(input) { saves.push(input); return { success: false }; } },
      getUIContext: () => ({ setKeyboardAvoidMode() {}, getHostContext() {}, animateTo: (_, fn) => fn() }), ...props });
    page.aboutToAppear(); return page;
  }
  const p = open(initial);
  function render(page = p) {
    f.nodes.length = 0; page.editor();
    const node = name => f.nodes.find(n => n.name === name);
    return { title: node('TextInput'), body: node('TextArea'), toolbar: node('MarkdownToolbar')?.args[0],
      enabled: node('Column').props.enabled, retry: node('Button')?.props.onClick };
  }
  function fire(ms) {
    const pending = [...timers].filter(([, t]) => t.ms === ms);
    assert.equal(pending.length, 1); const [[id, t]] = pending; timers.delete(id); t.fn();
  }
  return { p, open, render, nodes: f.nodes, disk, changes, saves, timers, selection, writes, fire, site, logout: () => session++,
    failWrite: () => { failPut = true; },
    time: n => { now = n; }, exits: () => exits, scheduled: () => timer };
}

function input(node, value, assignFirst = true) {
  if (assignFirst) node.args[0].text.changeEvent(value);
  node.props.onChange(value);
}
function echo(node, value = node.args[0].text.value) { input(node, value); input(node, value); }
function stored(f) {
  assert.equal(f.disk.size, 1);
  const { title, reply } = JSON.parse([...f.disk.values()][0]).input;
  return [title, reply];
}
function quiet(f) {
  assert.deepEqual(f.changes, []); assert.equal(f.p.firstTypeTimeMs, 0);
  assert.deepEqual(f.writes, []); assert.equal(f.scheduled(), 0); assert.deepEqual(f.saves, []);
}

for (const [initialTitle, initialText] of [['title', ''], ['', 'body'], ['', ''], ['saved', 'raw']]) {
  test(`no edits from topic prefill or close (${initialTitle.length}:${initialText.length})`, () => {
    const f = fixture({ initialTitle, initialText }), { title, body } = f.render();
    if (initialText) { echo(body); assert.deepEqual(f.writes, []); }
    echo(title); assert.deepEqual(f.writes, []);
    echo(body); quiet(f); f.p.aboutToDisappear(); quiet(f);
    assert.equal(f.p.draftDirty, false); assert.equal(f.disk.size, 0);
  });
}

for (const field of ['title', 'body']) test(`${field}: first key, IME, erase, return and duplicate events`, async () => {
  const f = fixture(), node = f.render()[field], edits = ['n', 'ni', '你', '', '你'];
  for (const [i, value] of edits.entries()) {
    f.time(200 + i); input(node, value);
    const pair = field === 'title' ? [value, ''] : ['', value];
    assert.deepEqual([f.p.title, f.p.text], pair);
    if (value) assert.deepEqual(stored(f), pair); else assert.equal(f.disk.size, 0);
    echo(node, value);
    assert.equal(f.p.firstTypeTimeMs, 200); assert.equal(f.scheduled(), i + 1);
    assert.equal(f.writes.length, i + 1); assert.equal(f.timers.size, 1); assert.deepEqual(f.saves, []);
    assert.deepEqual(f.changes, field === 'title' ? [] : edits.slice(0, i + 1));
  }
  f.fire(2000); await f.p.draftSaveInFlight;
  assert.equal(f.saves.length, 1); assert.equal(f.saves[0].typingTimeMs, 4);
  assert.deepEqual(stored(f), [f.p.title, f.p.text]);
});

test('callback without prior assignment saves current values; returning to prefill is an edit', () => {
  const f = fixture({ initialText: 'old' }), { title, body } = f.render();
  input(title, '1', false); assert.deepEqual(stored(f), ['1', 'old']);
  input(body, 'new', false); assert.deepEqual(stored(f), ['1', 'new']);
  input(body, 'old'); assert.deepEqual(stored(f), ['1', 'old']);
  assert.deepEqual(f.changes, ['new', 'old']); assert.equal(f.writes.length, 3);
});

for (const retry of [false, true]) test(`restored values are quiet but still dirty (retry=${retry})`, () => {
  const a = fixture(), nodes = a.render(); input(nodes.title, 'local'); input(nodes.body, 'recover');
  const f = fixture({ initialTitle: 'server', initialText: 'original' }, a.disk, retry);
  if (retry) {
    const blocked = f.render(); assert.equal(blocked.body, undefined); assert.equal(blocked.title, undefined);
    assert.equal(f.p.canSubmit(), false); quiet(f); blocked.retry();
  }
  const { title, body } = f.render();
  assert.deepEqual([title.args[0].text.value, body.args[0].text.value], ['local', 'recover']);
  echo(title); echo(body); quiet(f); assert.equal(f.p.draftDirty, true);
  input(body, 'original'); assert.deepEqual(stored(f), ['local', 'original']);
  assert.deepEqual(f.changes, ['original']); assert.equal(f.writes.length, 1);
});

test('preview destroys and recreates controls without moving the edit debounce', async () => {
  const f = fixture({ initialTitle: 'prefill' }), old = f.render(); input(old.body, 'preview');
  const timer = f.p.draftDebounceTimer;
  await f.p.enterPreview(); f.fire(120); assert.equal(f.render().body, undefined);
  f.p.enterEdit(); f.fire(120); const next = f.render(); assert.notEqual(next.body, old.body);
  echo(next.title); echo(next.body); assert.deepEqual(f.changes, ['preview']);
  assert.equal(f.writes.length, 1); assert.equal(f.p.draftDebounceTimer, timer);
  input(next.body, 'preview!'); assert.deepEqual(stored(f), ['prefill', 'preview!']);
});

for (const mode of ['reply', 'edit', 'DM']) test(`${mode}: prefill, typing, and pending publish`, async () => {
  const send = Promise.withResolvers(), submit = () => send.promise;
  const f = fixture({ composeTopic: false, composePrivateMessage: mode === 'DM', initialText: 'seed',
    headerTitle: mode, onSubmit: submit, onSubmitPrivateMessage: submit });
  const { body } = f.render(); echo(body); quiet(f); f.time(500); input(body, 'sent');
  const pending = f.p.submit(); assert.equal(f.render().enabled, mode !== 'DM'); echo(body, 'sent');
  if (mode !== 'DM') { input(body, 'later'); echo(body, 'later'); }
  send.resolve(true); await pending;
  assert.deepEqual(f.changes, mode === 'DM' ? ['sent'] : ['sent', 'later']);
  assert.equal(f.exits(), mode === 'DM' ? 1 : 0); assert.equal(f.p.firstTypeTimeMs, 500);
  assert.deepEqual(f.writes, []); assert.equal(f.scheduled(), 0);
});

test('the PM editor displays all addressees, preserves title, and submits the edited title only once', async () => {
  const sent = [], changed = [];
  const f = fixture({ composeTopic: false, composePrivateMessage: true, recipientUsernames: ['alice', 'bob'],
    initialTitle: '原标题', initialText: '草稿', onPrivateDraftChange: (...args) => changed.push(args),
    onSubmitPrivateMessage: async (...args) => { sent.push(args); return true; } });
  const { title, body } = f.render();
  const labels = f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]).join(' ');
  assert.match(labels, /@alice.*@bob/);
  assert.doesNotMatch(labels, /对方主页发起/);
  assert.equal(title.args[0].text.value, '原标题');
  echo(title); echo(body); quiet(f); assert.deepEqual(changed, []);
  input(title, ' 修改后 '); input(body, '新正文');
  assert.deepEqual(changed, [[' 修改后 ', '草稿'], [' 修改后 ', '新正文']]);
  await f.p.submit(); await f.p.submit();
  assert.deepEqual(sent, [['新正文', 0, 0, '修改后']]);
  assert.equal(f.exits(), 1);
  assert.deepEqual(f.writes, []);
});

test('topic submission disables controls; echoes do not resave the submitted draft on failure', async () => {
  const send = Promise.withResolvers();
  const f = fixture({ initialTitle: 'topic', initialText: 'raw', initialCategoryId: 1,
    initialTags: [{ id: 1, name: 'tag' }], onSubmitTopic: () => send.promise });
  const pending = f.p.submit(), { title, body, enabled } = f.render(); assert.equal(enabled, false);
  echo(title); echo(body); send.resolve(false); await pending;
  assert.deepEqual(stored(f), ['topic', 'raw']); assert.deepEqual(f.writes, ['put']);
  assert.equal(f.scheduled(), 0); assert.deepEqual(f.changes, []); assert.equal(f.p.firstTypeTimeMs, 0);
  assert.equal(f.render().enabled, true); input(body, 'retry'); assert.deepEqual(stored(f), ['topic', 'retry']);
});

test('in-flight topic input reaches recovery once and survives failed publish', async () => {
  const send = Promise.withResolvers();
  const f = fixture({ initialTitle: 'topic', initialText: 'raw', initialCategoryId: 1,
    initialTags: [{ id: 1, name: 'tag' }], onSubmitTopic: () => send.promise });
  const { title, body } = f.render(), pending = f.p.submit();
  input(title, 'changed'); echo(title, 'changed'); input(body, 'new'); echo(body, 'new');
  assert.deepEqual(stored(f), ['changed', 'new']); assert.deepEqual(f.changes, ['new']);
  assert.equal(f.writes.length, 3); assert.equal(f.scheduled(), 2); assert.deepEqual(f.saves, []);
  send.resolve(false); await pending;
  assert.deepEqual(stored(f), ['changed', 'new']); assert.equal(f.p.draftDirty, true);
});

for (const boundary of ['closed', 'published', 'session', 'site', 'owner']) test(`late input after ${boundary} is inert`, () => {
  const f = fixture(), { title, body } = f.render();
  if (boundary === 'closed') f.p.aboutToDisappear();
  if (boundary === 'published') f.p.draftPublished = true;
  if (boundary === 'session') f.logout();
  if (boundary === 'site') f.site.epoch++;
  if (boundary === 'owner') f.p.draftOwnerUserId++;
  input(title, 'late'); input(body, 'late'); quiet(f);
  if (boundary === 'session' || boundary === 'site') {
    const reply = fixture({ composeTopic: false }), field = reply.render().body;
    if (boundary === 'session') reply.logout(); else reply.site.epoch++;
    input(field, 'late reply'); quiet(reply);
  }
});

for (const kind of ['toolbar', 'upload', 'emoji']) test(`${kind}: immediate without SDK echo, then repeated echo`, async () => {
  const f = fixture({ initialText: kind === 'emoji' ? 'abc:smile:' : 'abc' }), { body, toolbar } = f.render();
  const expected = { toolbar: '**abc**', upload: 'abc[file]', emoji: 'abc' }[kind];
  if (kind === 'toolbar') {
    body.props.onTextSelectionChange(0, 3); toolbar.onAction({ kind: 'wrap', before: '**', after: '**' });
  } else if (kind === 'upload') {
    body.props.onTextSelectionChange(3, 3);
    await f.p.runUploadBatch(['file'], 'attachment', async () => ({ file: {} }), () => '[file]');
  } else {
    body.props.onTextSelectionChange(10, 10); assert.equal(body.props.onWillDelete({ direction: 1 }), false);
  }
  assert.equal(f.p.text, expected); assert.deepEqual(f.changes, [expected]); assert.deepEqual(stored(f), ['', expected]);
  if (kind !== 'upload') { f.fire(0); assert.deepEqual(f.selection, kind === 'emoji' ? [3] : [[2, 5]]); }
  else assert.deepEqual([f.p.selStart, f.p.selEnd], [9, 9]);
  const timer = f.p.draftDebounceTimer; echo(body, expected);
  assert.equal(f.p.draftDebounceTimer, timer); assert.equal(f.p.firstTypeTimeMs, 0);
  assert.deepEqual(f.writes, ['put']); assert.deepEqual(f.changes, [expected]);
  f.time(600); input(body, expected + '!'); assert.equal(f.p.firstTypeTimeMs, 600);
  assert.deepEqual(f.changes, [expected, expected + '!']); assert.deepEqual(stored(f), ['', expected + '!']);
});

// Retain registrations before submit: disabled controls need not accept typing for late callbacks to arrive.
function topic(initial = {}) {
  const ack = Promise.withResolvers(), requests = [], cleanup = [];
  const f = fixture({ initialTitle: 'topic', initialText: 'raw', initialCategoryId: 1, initialTags: [{ id: 1, name: 'tag' }],
    onSubmitTopic(title, category, body, tags, typing, elapsed) {
      requests.push([title, category, body, [...tags], typing, elapsed]); return ack.promise;
    }, ...initial });
  f.p.draftService.deleteDraftByServerState = async key => { cleanup.push(key); return { success: true, data: true }; };
  return { ...f, ...f.render(), ack, requests, cleanup };
}

for (const [name, edits, expected, changes] of [
  ['unchanged', [], null, []],
  ['echoes', [['title', 'topic'], ['body', 'raw']], null, []],
  ['title', [['title', 'changed']], ['changed', 'raw'], []],
  ['body', [['body', 'new']], ['topic', 'new'], ['new']],
  ['both', [['title', 'changed'], ['body', 'new']], ['changed', 'new'], ['new']],
  ['revert', [['title', 'x'], ['body', 'y'], ['title', 'topic'], ['body', 'raw']], null, ['y', 'raw']],
  ['erase', [['title', ''], ['body', '']], null, ['']]
]) test(`successful topic publish: ${name} through teardown and fresh recovery`, async () => {
  const f = topic(), pending = f.p.submit(), key = f.p.draftKey;
  assert.deepEqual(f.requests, [['topic', 1, 'raw', ['tag'], 0, 0]]);
  assert.ok(key); assert.equal(f.render().enabled, false); f.time(300);
  for (const [field, value] of edits) echo(f[field], value);
  if (name === 'erase') assert.equal(f.disk.size, 0);
  else assert.deepEqual(stored(f), expected ?? ['topic', 'raw']);
  assert.deepEqual(f.changes, changes);
  f.ack.resolve(true); await pending; f.p.aboutToDisappear();
  assert.equal(f.exits(), 1); assert.deepEqual(f.cleanup, [key]); assert.equal(f.requests.length, 1);
  assert.equal(f.timers.size, 0); assert.deepEqual(f.saves, []); assert.deepEqual(f.changes, changes);
  assert.equal(f.disk.size, expected ? 1 : 0);
  if (name === 'unchanged' || name === 'echoes') assert.deepEqual(f.writes, ['put', 'delete']);
  const other = fixture({ draftOwnerUserId: 8 }, f.disk); quiet(other);
  assert.deepEqual([other.p.title, other.p.text], ['', '']);
  const fresh = fixture({}, f.disk), nodes = fresh.render(); echo(nodes.title); echo(nodes.body); quiet(fresh);
  assert.deepEqual([fresh.p.title, fresh.p.text], expected ?? ['', '']);
  assert.equal(fresh.p.draftDirty, !!expected);
  if (expected) { assert.notEqual(fresh.p.draftKey, key); assert.equal(fresh.p.draftSequence, 0); }
});

for (const initialDraftKey of ['', 'new_topic_saved']) test(`open during suspended deletion: ${initialDraftKey || 'blank'}`, async () => {
  const f = topic({ initialDraftKey, initialDraftSequence: 4 });
  const save = Promise.withResolvers(), deletion = Promise.withResolvers();
  f.p.draftService.saveTopicDraft = input => { f.saves.push(input); return save.promise; };
  f.p.draftService.deleteDraftByServerState = key => { f.cleanup.push(key); return deletion.promise; };
  const saving = f.p.saveDraftNow(), pending = f.p.submit(), key = f.p.draftKey;
  echo(f.body, 'later'); f.fire(2000); f.ack.resolve(true); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.cleanup, []); assert.equal(f.saves.length, 1); assert.equal(f.saves[0].draftKey, key);
  save.resolve({ success: true, data: 5 }); await saving; await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.cleanup, [key]); assert.equal(f.p.canSubmit(), false); assert.equal(f.exits(), 0);
  await f.p.submit(); assert.equal(f.requests.length, 1);
  const next = f.open({ initialDraftKey });
  assert.deepEqual([next.title, next.text], ['topic', 'later']);
  input(f.render(next).body, 'even later'); assert.notEqual(next.draftKey, key); assert.equal(next.draftSequence, 0);
  assert.equal(f.saves.length, 1); assert.deepEqual(stored(f), ['topic', 'even later']);
  deletion.resolve({ success: true, data: true }); await pending; f.p.aboutToDisappear();
  assert.deepEqual(f.cleanup, [key]); assert.equal(f.exits(), 1); assert.equal(f.saves.length, 1);
  const restart = fixture({ initialDraftKey }, f.disk);
  assert.equal(restart.p.text, 'even later'); assert.equal(restart.p.draftKey, next.draftKey);
});

for (const prior of ['raw', 'intermediate']) test(`failed last local write cannot promote ${prior} over newer input`, async () => {
  const f = topic(), pending = f.p.submit();
  if (prior !== 'raw') input(f.body, prior);
  f.failWrite(); input(f.body, 'latest');
  assert.equal(f.p.localDraftWarningShown, true); assert.deepEqual(stored(f), ['topic', prior]);
  f.ack.resolve(true); await pending; f.p.aboutToDisappear();
  assert.deepEqual(f.saves, []); assert.deepEqual(f.cleanup, [f.p.draftKey]);
  assert.equal(fixture({}, f.disk).p.text, 'latest'); assert.equal(f.open({}).text, 'latest');
});

test('a failed local key update leaves the saved content intact and the live editor independent', async () => {
  const f = topic(), pending = f.p.submit(); input(f.body, 'latest');
  const before = [...f.disk]; f.failWrite(); f.ack.resolve(true); await pending;
  assert.deepEqual([...f.disk], before); assert.equal(fixture({}, f.disk).p.text, 'latest');
  const next = f.open({}); assert.equal(next.text, 'latest'); assert.notEqual(next.draftKey, f.p.draftKey);
  assert.deepEqual(f.saves, []); assert.deepEqual(f.cleanup, [f.p.draftKey]);
});

test('a late success after teardown preserves pending edits without an extra exit or server save', async () => {
  const f = topic(), pending = f.p.submit(), key = f.p.draftKey;
  input(f.body, 'last'); f.p.aboutToDisappear(); f.ack.resolve(true); await pending;
  assert.deepEqual(f.cleanup, [key]); assert.equal(f.exits(), 0); assert.deepEqual(f.saves, []);
  assert.equal(fixture({}, f.disk).p.text, 'last');
});

test('a session change while awaiting success cannot write a replacement or start deletion', async () => {
  const f = topic(), pending = f.p.submit(); input(f.body, 'last');
  const before = [...f.disk]; f.logout(); f.ack.resolve(true); await pending; f.p.aboutToDisappear();
  assert.deepEqual([...f.disk], before); assert.deepEqual(f.saves, []); assert.deepEqual(f.cleanup, []);
});

test('closing before success cannot overwrite or remove a separate newer editor', async () => {
  const f = topic(), pending = f.p.submit(), key = f.p.draftKey;
  input(f.body, 'older edit'); f.p.aboutToDisappear();
  const next = f.open({}); input(f.render(next).body, 'separate');
  const before = [...f.disk]; f.ack.resolve(true); await pending;
  assert.deepEqual([...f.disk], before); assert.deepEqual(f.cleanup, [key]); assert.equal(f.exits(), 0);
  assert.equal(fixture({}, f.disk).p.text, 'separate'); assert.deepEqual(f.saves, []);
});

test('rejected publication preserves local edits on the original key without cleanup or replay', async () => {
  const f = topic(), pending = f.p.submit(), key = f.p.draftKey;
  input(f.body, 'unsent'); f.ack.reject(new Error('cancelled')); await pending;
  const restart = fixture({}, f.disk);
  assert.deepEqual([restart.p.draftKey, restart.p.text], [key, 'unsent']);
  assert.deepEqual(f.saves, []); assert.deepEqual(f.cleanup, []); assert.equal(f.exits(), 0); assert.equal(f.requests.length, 1);
});

test('a retained selection callback cannot move the caret after logout', () => {
  const f = fixture({ initialText: 'abc' }), { body } = f.render();
  body.props.onTextSelectionChange(0, 3); f.logout(); body.props.onTextSelectionChange(2, 2);
  assert.deepEqual([f.p.selStart, f.p.selEnd], [0, 3]); quiet(f);
});

for (const kind of ['wrap', 'emoji', 'selection']) {
  function tool() {
    const emoji = kind === 'emoji', text = emoji ? 'abc:smile:' : 'abc', range = emoji ? [10, 10] : [0, 3];
    const f = fixture({ initialText: text }), { body, toolbar } = f.render();
    body.props.onTextSelectionChange(...range);
    const act = () => emoji ? body.props.onWillDelete({ direction: 1 }) : toolbar.onAction(kind === 'wrap'
      ? { kind: 'wrap', before: '**', after: '**' } : { kind: 'insert', snippet: 'abc' });
    return { ...f, text, range, act };
  }
  test(`${kind}: retained action after logout cannot commit a selection or schedule work`, () => {
    const f = tool(); f.logout(); f.act();
    if (f.timers.size) f.fire(0);
    assert.equal(f.p.text, f.text); assert.deepEqual([f.p.selStart, f.p.selEnd], f.range);
    assert.deepEqual(f.selection, []); quiet(f);
  });
  test(`${kind}: logout before the next frame suppresses a queued controller call`, () => {
    const f = tool(); f.act(); f.logout(); f.fire(0); assert.deepEqual(f.selection, []);
  });
  if (kind === 'selection') test('same text can still collapse a valid toolbar selection without saving', () => {
    const f = tool(); f.act(); f.fire(0);
    assert.equal(f.p.text, f.text); assert.deepEqual([f.p.selStart, f.p.selEnd], [3, 3]);
    assert.deepEqual(f.selection, [[3, 3]]); assert.equal(f.scheduled(), 1);
    assert.deepEqual(f.changes, []); assert.deepEqual(f.writes, []); assert.equal(f.p.firstTypeTimeMs, 0);
  });
}
