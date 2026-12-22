import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/services/site/reader/SiteDraftPrefs.ets', import.meta.url), 'utf8')
  .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
const url = 'https://www.tangpt.top/forums.php?action=newtopic&forumid=16';
const otherUrl = 'https://www.tangpt.top/forums.php?action=reply&topicid=42';
const pendingDraft = { subject: '标题', message: '已经发送的正文', submissionPending: true };
const emptyDraft = { subject: '', message: '' };
const turn = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));

// XML Preferences mutate their shared cache synchronously and flush a whole-file snapshot.
// A rejected flush leaves the cache intact; a new process reads only the last persisted snapshot.
function fixture(disk = new Map()) {
  const memory = new Map(disk);
  const io = { paused: false, failNext: false, readFailNext: false, pending: [], active: 0, maximum: 0, attempts: 0 };
  const store = {
    getSync: (key, fallback) => {
      if (io.readFailNext) { io.readFailNext = false; throw new Error('temporary read failure'); }
      return memory.has(key) ? memory.get(key) : fallback;
    },
    hasSync: key => memory.has(key),
    getAllSync: () => Object.fromEntries(memory),
    putSync: (key, value) => memory.set(key, value),
    deleteSync: key => memory.delete(key),
    flush() {
      const snapshot = new Map(memory);
      io.attempts++;
      io.active++;
      io.maximum = Math.max(io.maximum, io.active);
      const commit = () => { disk.clear(); for (const [key, value] of snapshot) disk.set(key, value); };
      if (io.failNext) { io.failNext = false; io.active--; return Promise.reject(new Error('storage full')); }
      if (io.paused) return new Promise((resolve, reject) => io.pending.push({
        resolve() { commit(); io.active--; resolve(); },
        reject() { io.active--; reject(new Error('storage full')); }
      }));
      commit(); io.active--;
      return Promise.resolve();
    }
  };
  const context = vm.createContext({ preferences: { getPreferencesSync: () => store } });
  for (const file of ['SiteUrl', 'ForumProvider', 'nexus/NexusSitePolicy', 'discuz/DiscuzSitePolicy']) {
    const dependency = readFileSync(new URL(`../../entry/src/main/ets/services/site/${file}.ets`, import.meta.url), 'utf8')
      .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(dependency, { mode: 'transform' }), context);
  }
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  return { Prefs: vm.runInContext('SiteDraftPrefs', context), memory, disk, io };
}

test('a failed save restores the confirmed draft and does not poison later durable writes', async () => {
  const { Prefs, disk, io } = fixture();
  await Prefs.save({}, url, { subject: '标题', message: '原稿' });
  io.failNext = true;
  await assert.rejects(Prefs.save({}, url, { subject: '标题', message: '失败的新稿' }), /Site draft persistence failed/);
  assert.equal(Prefs.read({}, url).message, '原稿');
  assert.equal(fixture(disk).Prefs.read({}, url).message, '原稿');
  await Prefs.save({}, url, { subject: '标题', message: '已修复' });
  assert.equal(io.attempts, 3);
  assert.equal(Prefs.read({}, url).message, '已修复');
  assert.equal(fixture(disk).Prefs.read({}, url).message, '已修复');
});

test('each queued save commits its own snapshot and reads reveal only confirmed values', async () => {
  const { Prefs, disk, io } = fixture();
  io.paused = true;
  const firstDraft = { subject: '', message: '第一版' };
  const first = Prefs.save({}, url, firstDraft);
  firstDraft.message = '调用后的外部更改';
  const second = Prefs.save({}, url, { subject: '', message: '第二版' });
  assert.equal(Prefs.read({}, url).message, '');
  await turn();
  assert.equal(io.pending.length, 1);
  assert.equal(Prefs.read({}, url).message, '');
  io.pending.shift().resolve(); await first; await turn();
  assert.equal(io.pending.length, 1);
  assert.equal(Prefs.read({}, url).message, '第一版');
  assert.equal(fixture(disk).Prefs.read({}, url).message, '第一版');
  io.pending.shift().resolve(); await second;
  assert.equal(Prefs.read({}, url).message, '第二版');
  assert.equal(fixture(disk).Prefs.read({}, url).message, '第二版');
  assert.equal(io.maximum, 1);
});

test('unconfirmed publication intent survives reopen and clears only with its committed draft', async () => {
  const { Prefs, memory, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  assert.equal(Prefs.read({}, url).submissionPending, true);
  assert.equal(fixture(disk).Prefs.read({}, url).submissionPending, true);
  await Prefs.save({}, url, { subject: '标题', message: '正文' });
  assert.equal(Prefs.read({}, url).submissionPending, undefined);
  await Prefs.save({}, url, emptyDraft);
  assert.equal(memory.has(url), false);
  assert.equal(disk.has(url), false);
  memory.set(url, JSON.stringify({ subject: '正常', message: '正文', submissionPending: 'true' }));
  assert.equal(Prefs.read({}, url).submissionPending, undefined);
});

test('a failed unlock retains the pending guard in cache and through unrelated subsequent flushes', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  io.paused = true;
  const unlock = Prefs.save({}, url, { subject: pendingDraft.subject, message: pendingDraft.message });
  const rejected = assert.rejects(unlock, /Site draft persistence failed/);
  await turn();
  assert.equal(Prefs.read({}, url).submissionPending, true, 'reopening during unlock must retain the confirmed guard');
  io.pending.shift().reject(); await rejected;
  assert.equal(Prefs.read({}, url).submissionPending, true);
  io.paused = false;
  await Prefs.save({}, otherUrl, { subject: '', message: '另一页草稿' });
  assert.equal(fixture(disk).Prefs.read({}, url).submissionPending, true);
});

test('failed published-draft deletion preserves the guarded content until a successful retry', async () => {
  const { Prefs, io, memory, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  io.paused = true;
  const clear = Prefs.save({}, url, emptyDraft);
  const rejected = assert.rejects(clear, /Site draft persistence failed/);
  await turn();
  assert.deepEqual(plain(Prefs.read({}, url)), pendingDraft);
  io.pending.shift().reject(); await rejected;
  assert.deepEqual(plain(Prefs.read({}, url)), pendingDraft);
  io.paused = false;
  await Prefs.save({}, otherUrl, { subject: '', message: '另一页草稿' });
  assert.deepEqual(plain(fixture(disk).Prefs.read({}, url)), pendingDraft);
  await Prefs.save({}, url, emptyDraft);
  assert.equal(memory.has(url), false);
  assert.equal(disk.has(url), false);
  assert.equal(fixture(disk).Prefs.read({}, otherUrl).message, '另一页草稿');
});

test('a failed initial write restores an absent key and cannot leak into another draft flush', async () => {
  const { Prefs, io, memory, disk } = fixture();
  io.failNext = true;
  await assert.rejects(Prefs.save({}, url, pendingDraft), /Site draft persistence failed/);
  assert.equal(memory.has(url), false);
  await Prefs.save({}, otherUrl, { subject: '', message: '另一页草稿' });
  assert.equal(disk.has(url), false);
  assert.deepEqual(plain(Prefs.read({}, url)), emptyDraft);
});

test('a rejected deletion cannot roll back or persist a newer queued save', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  io.paused = true;
  const rejected = assert.rejects(Prefs.save({}, url, emptyDraft), /Site draft persistence failed/);
  const next = Prefs.save({}, url, { subject: '新标题', message: '新正文' });
  await turn();
  io.pending.shift().reject(); await rejected; await turn();
  assert.equal(io.pending.length, 1);
  assert.equal(Prefs.read({}, url).submissionPending, true);
  io.pending.shift().resolve(); await next;
  assert.deepEqual(plain(fixture(disk).Prefs.read({}, url)), { subject: '新标题', message: '新正文' });
  assert.equal(io.maximum, 1);
});

function composer(Prefs) {
  const pageSource = readFileSync(new URL('../../entry/src/main/ets/views/pages/SiteComposerPage.ets', import.meta.url), 'utf8');
  const methods = pageSource.slice(pageSource.indexOf('  private context()'), pageSource.lastIndexOf('}'));
  const appear = pageSource.slice(pageSource.indexOf('  aboutToAppear()'), pageSource.indexOf('  aboutToDisappear()'));
  const disappear = pageSource.slice(pageSource.indexOf('  aboutToDisappear()'), pageSource.indexOf('  build()'));
  const scripts = [], loads = []; let backs = 0;
  const context = vm.createContext({ SiteDraftPrefs: Prefs, clearTimeout() {}, setTimeout: () => 1,
    WebSessionManager: { configureCookieAccess() {} }, createSiteComposerSubmitScript: () => 'submit' });
  const Page = vm.runInContext(stripTypeScriptTypes(`class Page { ${appear} ${disappear} ${methods} }; Page`, { mode: 'transform' }), context);
  const page = Object.assign(new Page(), { url, active: true, generation: 0, inspectSerial: 0, saveSerial: 0, choices: [], selections: [], formRevision: 0,
    subjectLimit: 120, messageLimit: 20000, phase: 'unknown', submittedIntent: true, restoredSubmission: true,
    subject: pendingDraft.subject, message: pendingDraft.message, getUIContext: () => ({ getHostContext: () => ({}) }),
    onBackReady() {}, onBack() { backs++; }, controller: { loadUrl: target => loads.push(target), runJavaScript: script => {
      scripts.push(script); return Promise.resolve('{}');
    } } });
  return { page, scripts, loads, backs: () => backs };
}

test('the real composer cannot resend restored text after its unlock save fails', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  const first = composer(Prefs);
  io.failNext = true;
  await first.page.resumeEditing();
  assert.equal(first.page.submittedIntent, true);
  assert.equal(first.loads.length, 0);
  const reopened = composer(Prefs);
  reopened.page.aboutToAppear();
  assert.equal(reopened.page.phase, 'unknown');
  assert.equal(reopened.page.submittedIntent, true);
  await reopened.page.submit();
  assert.equal(reopened.scripts.length, 0);
  await Prefs.save({}, otherUrl, { subject: '', message: '其它草稿' });
  const restarted = composer(fixture(disk).Prefs);
  restarted.page.aboutToAppear();
  assert.equal(restarted.page.submittedIntent, true);
});

test('a confirmed publication whose draft cleanup fails stays guarded after editor reopen', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  const published = composer(Prefs);
  published.page.phase = 'success';
  io.failNext = true;
  await published.page.clearPublishedDraft();
  assert.match(published.page.hint, /发布成功.*草稿暂未清除/);
  const reopened = composer(Prefs);
  reopened.page.aboutToAppear();
  assert.equal(reopened.page.submittedIntent, true);
  await reopened.page.submit();
  assert.equal(reopened.scripts.length, 0);
  assert.equal(fixture(disk).Prefs.read({}, url).submissionPending, true);
});

test('the list includes legacy drafts and valid editor routes only for the selected site', async () => {
  const discuz = 'https://www.52pojie.cn';
  const legacy = `${discuz}/thread-42-2-1.html`;
  const fresh = `${discuz}/forum.php?mod=post&action=newthread&fid=16`;
  const disk = new Map([
    [url, JSON.stringify(pendingDraft)],
    [otherUrl, JSON.stringify({ subject: '', message: '较新的回复', updatedAt: 200 })],
    [legacy, JSON.stringify({ subject: '', message: '旧版回复' })],
    [fresh, JSON.stringify({ subject: '新主题标题', message: '新正文', updatedAt: 100 })]
  ]);
  for (const invalid of [
    'https://evil.test/forums.php?action=reply&topicid=42',
    'https://www.tangpt.top.evil.test/forums.php?action=reply&topicid=42',
    'http://www.tangpt.top/forums.php?action=reply&topicid=42',
    'https://www.tangpt.top/forums.php?action=delete&topicid=42',
    `${otherUrl}&passkey=PRIVATE`, `${otherUrl}&topicid=99`,
    `${discuz}/forum.php?mod=post&action=edit&tid=42`,
    `${discuz}/other/forum.php?mod=post&action=reply&tid=42`,
    `${discuz}/forum.php?mod=post&action=newthread&fid=16&token=PRIVATE`
  ]) disk.set(invalid, JSON.stringify({ subject: '危险地址', message: '不得恢复' }));
  disk.set('https://www.tangpt.top/forums.php?action=reply&topicid=5', '{bad');
  disk.set('https://www.tangpt.top/forums.php?action=reply&topicid=6', JSON.stringify({ subject: 42, message: 'invalid' }));
  const { Prefs } = fixture(disk);
  const tangDrafts = await Prefs.list({}, 'https://tangpt.top');
  assert.deepEqual(plain(tangDrafts.map(item => item.url)), [otherUrl, url]);
  assert.equal(tangDrafts[1].submissionPending, true);
  assert.equal(tangDrafts[1].updatedAt, 0);
  assert.equal(tangDrafts[1].returnUrl, 'https://www.tangpt.top/forums.php?action=viewforum&forumid=16');
  const discuzDrafts = await Prefs.list({}, discuz);
  assert.deepEqual(plain(discuzDrafts.map(item => item.url)), [fresh, legacy]);
  assert.equal(discuzDrafts[0].title, '新主题标题');
  assert.equal(discuzDrafts[0].returnUrl, `${discuz}/forum.php?mod=forumdisplay&fid=16`);
  assert.equal(discuzDrafts[1].returnUrl, legacy);
  assert.equal(discuzDrafts[1].title, '回复草稿');
  assert.equal((await Prefs.list({}, 'https://linux.do')).length, 0);
  assert.equal(Prefs.accepts(discuz, fresh), true);
  assert.equal(Prefs.accepts(discuz, url), false);
  assert.equal(Prefs.accepts(discuz, `${discuz}/other/forum.php?mod=post&action=reply&tid=42`), false);
});

test('saving a draft updates its date and list subscriptions observe only durable changes', async () => {
  const { Prefs, io } = fixture();
  const events = [];
  const stop = Prefs.subscribe('https://tangpt.top', () => events.push(Prefs.read({}, url).message));
  let foreign = 0; Prefs.subscribe('https://www.52pojie.cn', () => foreign++);
  await Prefs.save({}, url, { subject: '主题', message: '第一版' });
  const first = (await Prefs.list({}, 'https://www.tangpt.top'))[0];
  assert.ok(first.updatedAt > 0);
  io.failNext = true;
  await assert.rejects(Prefs.save({}, url, { subject: '主题', message: '失败' }));
  assert.deepEqual(events, ['第一版']);
  assert.equal((await Prefs.list({}, 'https://www.tangpt.top'))[0].version, first.version);
  await Prefs.save({}, url, { subject: '主题', message: '第二版' });
  const second = (await Prefs.list({}, 'https://www.tangpt.top'))[0];
  assert.ok(second.updatedAt >= first.updatedAt);
  assert.notEqual(second.version, first.version);
  assert.deepEqual(events, ['第一版', '第二版']);
  assert.equal(foreign, 0);
  stop(); await Prefs.save({}, url, { subject: '主题', message: '第三版' });
  assert.equal(events.length, 2);
});

test('list waits for a pending save and sees only the confirmed draft after a rejected flush', async () => {
  const { Prefs, io } = fixture();
  await Prefs.save({}, url, { subject: '', message: '已保存' });
  io.paused = true;
  const rejected = assert.rejects(Prefs.save({}, url, { subject: '', message: '未保存' }));
  let complete = false;
  const listing = Prefs.list({}, 'https://www.tangpt.top').then(items => { complete = true; return items; });
  await turn();
  assert.equal(complete, false);
  io.pending.shift().reject(); await rejected;
  assert.equal((await listing)[0].message, '已保存');
});

test('removing an unconfirmed draft deletes its text but preserves protection across app restart', async () => {
  const { Prefs, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  const entry = (await Prefs.list({}, 'https://www.tangpt.top'))[0];
  assert.equal(await Prefs.remove({}, 'https://www.tangpt.top', entry.url, entry.version), true);
  assert.equal((await Prefs.list({}, 'https://www.tangpt.top')).length, 0);
  const restarted = fixture(disk).Prefs;
  assert.deepEqual(plain(restarted.read({}, url)), { subject: '', message: '', submissionPending: true });
  const reopened = composer(restarted);
  reopened.page.aboutToAppear();
  assert.equal(reopened.page.submittedIntent, true);
  assert.equal(reopened.page.phase, 'unknown');
  await reopened.page.submit();
  assert.equal(reopened.scripts.length, 0);
});

test('deletion cannot remove an updated draft or another site, and a failed deletion remains recoverable', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, { subject: '标题', message: '第一版' });
  const first = (await Prefs.list({}, 'https://www.tangpt.top'))[0];
  await Prefs.save({}, url, { subject: '标题', message: '第二版' });
  assert.equal(await Prefs.remove({}, 'https://www.tangpt.top', url, first.version), false);
  const second = (await Prefs.list({}, 'https://www.tangpt.top'))[0];
  assert.equal(await Prefs.remove({}, 'https://www.52pojie.cn', url, second.version), false);
  io.failNext = true;
  await assert.rejects(Prefs.remove({}, 'https://www.tangpt.top', url, second.version));
  assert.equal(fixture(disk).Prefs.read({}, url).message, '第二版');
  assert.equal(await Prefs.remove({}, 'https://www.tangpt.top', url, second.version), true);
  assert.equal((await Prefs.list({}, 'https://www.tangpt.top')).length, 0);
  assert.equal(disk.has(url), false);
});

test('a subscriber exception cannot turn a committed draft into a failed save or suppress other listeners', async () => {
  const { Prefs } = fixture();
  let observed = 0;
  Prefs.subscribe('https://www.tangpt.top', () => { throw new Error('detached view'); });
  Prefs.subscribe('https://www.tangpt.top', () => observed++);
  await Prefs.save({}, url, { subject: '', message: '正文' });
  assert.equal(observed, 1);
  assert.equal(Prefs.read({}, url).message, '正文');
});


test('selected category survives restart, remains site-scoped and failed replacement retains it', async () => {
 const {Prefs,disk,io}=fixture();
 const editor='https://www.52pojie.cn/forum.php?mod=post&action=newthread&fid=16';
 const choices=[{name:'typeid',value:'7'}];
 await Prefs.save({},editor,{subject:'合成标题',message:'合成正文',choices});
 choices[0].value='99';
 assert.deepEqual(plain(fixture(disk).Prefs.read({},editor).choices ?? []),[{name:'typeid',value:'7'}]);
 assert.equal((await Prefs.list({},'https://www.tangpt.top/')).length,0);
 assert.deepEqual(plain((await Prefs.list({},'https://www.52pojie.cn/'))[0].choices ?? []),[{name:'typeid',value:'7'}]);
 io.failNext=true;
 await assert.rejects(Prefs.save({},editor,{subject:'更新',message:'新稿',choices:[{name:'typeid',value:'8'}]}));
 assert.deepEqual(plain(Prefs.read({},editor).choices ?? []),[{name:'typeid',value:'7'}]);
});

test('legacy drafts and invalid choice payloads cannot introduce unknown form fields', async () => {
 const {Prefs,memory}=fixture();
 memory.set(url,JSON.stringify({subject:'旧标题',message:'旧正文'}));
 assert.equal(Prefs.read({},url).choices,undefined);
 memory.set(url,JSON.stringify({subject:'标题',message:'正文',choices:[{name:'formhash',value:'SYNTHETIC_SECRET'},{name:'typeid',value:'-1'}]}));
 assert.doesNotMatch(JSON.stringify(Prefs.read({},url)),/SYNTHETIC_SECRET|-1/);
});


test('a category-only draft remains available in the draft list', async () => {
 const {Prefs}=fixture();
 const editor='https://www.52pojie.cn/forum.php?mod=post&action=newthread&fid=16';
 await Prefs.save({},editor,{subject:'',message:'',choices:[{name:'typeid',value:'7'}]});
 const drafts=await Prefs.list({},'https://www.52pojie.cn/');
 assert.equal(drafts.length,1);
 assert.equal(drafts[0].choices[0].value,'7');
});


test('selfcheck: a failed draft read is distinct from an absent draft and preserves pending content', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  const original = disk.get(url);
  io.readFailNext = true;
  assert.throws(() => Prefs.read({}, url), /read/i);
  assert.equal(disk.get(url), original);
  assert.deepEqual(plain(Prefs.read({}, url)), pendingDraft);
  assert.deepEqual(plain(Prefs.read({}, otherUrl)), emptyDraft);
});

test('selfcheck: corrupt draft JSON and invalid text shapes fail without silently becoming empty', () => {
  for (const raw of ['{broken', 'null', '{}', JSON.stringify({ subject: 'kept', message: 7 })]) {
    const { Prefs, disk } = fixture(new Map([[url, raw]]));
    assert.throws(() => Prefs.read({}, url), /read/i, raw);
    assert.equal(disk.get(url), raw);
  }
});

test('selfcheck: an unreadable draft blocks all editor writes and can exit without deleting its pending record', async () => {
  const { Prefs, io, disk } = fixture();
  await Prefs.save({}, url, pendingDraft);
  const original = disk.get(url), writes = io.attempts;
  io.readFailNext = true;
  const s = composer(Prefs);
  assert.doesNotThrow(() => s.page.aboutToAppear());
  assert.equal(s.page.phase, 'draft-error');
  s.page.scheduleSave();
  await s.page.submit();
  assert.equal(await s.page.saveDraft(), false);
  await s.page.clearPublishedDraft();
  await s.page.resumeEditing();
  assert.equal(io.attempts, writes);
  assert.equal(s.scripts.length, 0);
  await s.page.requestBack();
  assert.equal(s.backs(), 1);
  s.page.aboutToDisappear();
  await turn();
  assert.equal(disk.get(url), original);
  assert.equal(io.attempts, writes);
});

test('selfcheck: retrying a transient draft read restores text, category and pending protection before editing', async () => {
  const { Prefs, io, disk } = fixture();
  const draft = { ...pendingDraft, choices: [{ name: 'typeid', value: '7' }] };
  await Prefs.save({}, url, draft);
  const original = disk.get(url), writes = io.attempts;
  io.readFailNext = true;
  const s = composer(Prefs);
  s.page.aboutToAppear();
  assert.equal(s.page.phase, 'draft-error');
  s.page.retryDraftRead();
  assert.equal(s.page.subject, draft.subject);
  assert.equal(s.page.message, draft.message);
  assert.deepEqual(plain(s.page.selections), draft.choices);
  assert.equal(s.page.phase, 'unknown');
  assert.equal(s.page.submittedIntent, true);
  await s.page.submit();
  assert.equal(s.scripts.length, 0);
  assert.equal(disk.get(url), original);
  assert.equal(io.attempts, writes);
});

test('selfcheck: a corrupt draft remains intact through failed retry and safe editor exit', async () => {
  const raw = '{damaged but recoverable';
  const { Prefs, disk, io } = fixture(new Map([[url, raw]]));
  const s = composer(Prefs);
  s.page.aboutToAppear();
  assert.equal(s.page.phase, 'draft-error');
  s.page.retryDraftRead();
  assert.equal(s.page.phase, 'draft-error');
  await s.page.requestBack();
  s.page.aboutToDisappear();
  await turn();
  assert.equal(s.backs(), 1);
  assert.equal(io.attempts, 0);
  assert.equal(disk.get(url), raw);
});
