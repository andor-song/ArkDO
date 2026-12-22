import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/views/pages/SiteComposerPage.ets', import.meta.url), 'utf8');
const methods = source.slice(source.indexOf('  private context()'), source.lastIndexOf('}'));
const disappear = source.slice(source.indexOf('  aboutToDisappear()'), source.indexOf('  build()'));
const appear = source.slice(source.indexOf('  aboutToAppear()'), source.indexOf('  aboutToDisappear()'));
const url = 'https://www.52pojie.cn/thread-42-1-1.html';
const json = state => JSON.stringify(state);
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

function view() {
  const timers = new Map();
  const saves = [];
  const scripts = [];
  const loaded = [];
  const replies = [];
  const saveReplies = [];
  const backHandlers = [];
  let restored = { subject: '', message: '' };
  let currentUrl = url;
  let originalUrl = url;
  let next = 0;
  const context = vm.createContext({
    clearTimeout: id => timers.delete(id),
    setTimeout: (callback, delay) => { timers.set(++next, { callback, delay }); return next; },
    SiteDraftPrefs: { read: () => { if (restored instanceof Error) throw restored; return restored; }, save: (_context, key, draft) => {
      saves.push({ key, ...draft });
      const reply = saveReplies.shift();
      return reply ?? Promise.resolve();
    } },
    createSiteComposerInspectScript: () => 'inspect',
    createSiteComposerResultScript: () => 'result',
    createSiteComposerSubmitScript: (expectedUrl, subject, message, selections, choices, formRevision) => json({ kind: 'submit', expectedUrl, subject, message, selections, choices, formRevision }),
    WebSessionManager: { saveCookies() {}, configureCookieAccess() {} }
  });
  vm.runInContext(stripTypeScriptTypes(`class PageMethods { ${appear} ${disappear} ${methods} }`, { mode: 'transform' }), context);
  const Page = vm.runInContext('PageMethods', context);
  const page = Object.assign(new Page(), {
    url, choices: [], selections: [], formRevision: 0, active: true, phase: 'ready', hint: '', subject: '', message: '草稿回复', titleRequired: false,
    subjectLimit: 80, messageLimit: 10000, showWeb: false, generation: 0, expectedUrl: url,
    submittedIntent: false, timeout: -1, saveTimer: -1, resultTimer: -1, inspectSerial: 0,
    probeTimer: -1, saveSerial: 0, progressStage: 0, pendingUrl: url, terminalDocumentError: false,
    restoredSubmission: false, closing: false, draftHint: '', draftFailed: false, onBack() {}, onPublished() {},
    onBackReady: handler => backHandlers.push(handler),
    getUIContext: () => ({ getHostContext: () => ({}) }),
    controller: {
      getUrl: () => currentUrl, getOriginalUrl: () => originalUrl,
      loadUrl: target => { loaded.push(target); currentUrl = target; originalUrl = target; },
      runJavaScript: script => {
        scripts.push(script);
        const reply = replies.shift();
        if (reply instanceof Error) return Promise.reject(reply);
        return reply ?? Promise.resolve(json({ state: 'unknown' }));
      }
    }
  });
  const beginMarker = '          .onPageBegin((event: OnPageBeginEvent) => {';
  const beginStart = source.indexOf(beginMarker) + beginMarker.length;
  const beginEnd = source.indexOf('\n          })', beginStart);
  assert.ok(beginStart > 0 && beginEnd > beginStart);
  page.pageBegin = vm.runInContext(stripTypeScriptTypes(`(function(event) { ${source.slice(beginStart, beginEnd)} })`, { mode: 'transform' }), context);
  for (const [name, eventType] of [['onProgressChange', 'OnProgressChangeEvent'], ['onPageVisible', 'OnPageVisibleEvent'],
    ['onPageEnd', 'OnPageEndEvent'], ['onErrorReceive', 'OnErrorReceiveEvent'], ['onHttpErrorReceive', 'OnHttpErrorReceiveEvent']]) {
    const marker = `          .${name}((event: ${eventType}) => {`;
    const start = source.indexOf(marker) + marker.length;
    const end = source.indexOf('\n          })', start);
    assert.ok(source.includes(marker) && end > start);
    page[name] = vm.runInContext(stripTypeScriptTypes(`(function(event) { ${source.slice(start, end)} })`, { mode: 'transform' }), context);
  }
  function fire(id) {
    const timer = timers.get(id);
    assert.ok(timer, `timer ${id} exists`);
    timers.delete(id);
    timer.callback();
  }
  return { page, timers, saves, scripts, replies, saveReplies, backHandlers, loaded, fire,
    restore: draft => { restored = draft; }, navigate: (current, original = current) => { currentUrl = current; originalUrl = original; } };
}

test('unknown server feedback stays pending and cannot repeat a post before its deadline', async () => {
  const { page, replies, scripts, timers, fire } = view();
  replies.push(Promise.resolve(json({ state: 'submitted', submitted: true })));
  page.submit();
  await turn();
  replies.push(Promise.resolve(json({ state: 'unknown', reason: '尚未取得明确结果' })));
  page.inspectDocument();
  await turn();
  assert.equal(page.submittedIntent, true);
  assert.equal(page.phase, 'submitting');
  assert.ok(timers.has(page.timeout), 'the 20 second deadline remains armed');
  assert.ok(timers.has(page.resultTimer), 'only local document-result inspection is scheduled');
  page.submit();
  assert.equal(scripts.filter(script => script.startsWith('{')).length, 1);
  fire(page.timeout);
  assert.equal(page.phase, 'unknown');
  assert.equal(page.submittedIntent, true);
  page.submit();
  assert.equal(scripts.filter(script => script.startsWith('{')).length, 1);
});

test('an ambiguous bridge exception response retains the submission lock and never reloads the form', async () => {
  const { page, replies, scripts, loaded } = view();
  replies.push(Promise.resolve(json({ state: 'unknown', submitted: false, reason: '无法确认提交结果' })));
  page.submit();
  await turn();
  assert.equal(page.submittedIntent, true);
  assert.ok(['submitting', 'unknown'].includes(page.phase));
  page.reloadEditor();
  page.submit();
  assert.equal(loaded.length, 0);
  assert.equal(scripts.filter(script => script.startsWith('{')).length, 1);
});

test('inspect responses issued before submission cannot replace the pending state with ready', async () => {
  const { page, replies } = view();
  const oldInspect = deferred();
  replies.push(oldInspect.promise);
  page.inspectDocument();
  replies.push(Promise.resolve(json({ state: 'submitted', submitted: true })));
  page.submit();
  await turn();
  oldInspect.resolve(json({ state: 'ready', url, titleRequired: true, reason: '旧检查' }));
  await turn();
  assert.equal(page.submittedIntent, true);
  assert.equal(page.phase, 'submitting');
  assert.notEqual(page.hint, '旧检查');
});

test('late document callbacks and submission responses cannot overwrite a newer navigation', async () => {
  const { page, replies } = view();
  const old = deferred();
  replies.push(old.promise);
  page.inspectDocument();
  page.pageBegin();
  page.hint = '新页面';
  old.resolve(json({ state: 'ready', url, reason: '旧页面' }));
  await turn();
  assert.equal(page.phase, 'loading');
  assert.equal(page.hint, '新页面');

  page.phase = 'ready';
  const pending = deferred();
  replies.push(pending.promise);
  page.submit();
  page.pageBegin();
  pending.resolve(json({ state: 'error', submitted: false, reason: '旧提交' }));
  await turn();
  assert.equal(page.submittedIntent, true);
  assert.notEqual(page.hint, '旧提交');
});

test('success cancels delayed saves and clears the draft without recreating it on exit', async () => {
  const { page, replies, timers, saves } = view();
  page.scheduleSave();
  const delayedSave = page.saveTimer;
  page.submittedIntent = true;
  page.phase = 'submitting';
  replies.push(Promise.resolve(json({ state: 'success' })));
  page.inspectDocument();
  await turn();
  assert.equal(page.phase, 'success');
  assert.equal(timers.has(delayedSave), false);
  assert.deepEqual(saves.at(-1), { key: url, subject: '', message: '' });
  const saveCount = saves.length;
  page.aboutToDisappear();
  assert.equal(saves.length, saveCount);
  assert.equal(timers.size, 0);
});

test('leaving stops polling and timeout while preserving an unsent draft and discarding later results', async () => {
  const { page, replies, timers, saves } = view();
  const pending = deferred();
  page.scheduleSave();
  page.armTimeout();
  replies.push(pending.promise);
  page.inspectDocument();
  page.aboutToDisappear();
  assert.equal(page.active, false);
  assert.equal(timers.size, 0);
  assert.deepEqual(saves.at(-1), { key: url, subject: '', message: '草稿回复' });
  pending.resolve(json({ state: 'ready', url, reason: '迟到结果' }));
  await turn();
  assert.notEqual(page.hint, '迟到结果');
});

test('local result polling never resubmits the user message and stops at a terminal response', async () => {
  const { page, replies, scripts, timers, fire } = view();
  replies.push(Promise.resolve(json({ state: 'submitted', submitted: true })));
  page.submit();
  await turn();
  replies.push(Promise.resolve(json({ state: 'unknown' })));
  fire(page.resultTimer);
  await turn();
  assert.equal(page.phase, 'submitting');
  replies.push(Promise.resolve(json({ state: 'error', reason: '站点拒绝发布' })));
  fire(page.resultTimer);
  await turn();
  assert.equal(page.phase, 'error');
  assert.equal(timers.has(page.resultTimer), false);
  assert.equal(timers.has(page.timeout), false);
  assert.equal(scripts.filter(script => script.startsWith('{')).length, 1);
  assert.equal(scripts.filter(script => script === 'result').length, 2);
});

test('an already queued old timeout cannot fail a reloaded editor', () => {
  const { page, timers } = view();
  page.armTimeout();
  const oldCallback = timers.get(page.timeout).callback;
  page.reloadEditor();
  const currentTimeout = page.timeout;
  oldCallback();
  assert.equal(page.phase, 'loading');
  assert.equal(timers.has(currentTimeout), true);
});

test('older result probes cannot replace a confirmed success or restore its cleared draft', async () => {
  const { page, replies, saves } = view();
  page.submittedIntent = true;
  page.phase = 'submitting';
  const old = deferred();
  replies.push(old.promise);
  page.inspectDocument();
  replies.push(Promise.resolve(json({ state: 'success' })));
  page.inspectDocument();
  await turn();
  assert.equal(page.phase, 'success');
  old.resolve(json({ state: 'error', reason: '旧文档失败' }));
  await turn();
  assert.equal(page.phase, 'success');
  page.aboutToDisappear();
  assert.deepEqual(saves.at(-1), { key: url, subject: '', message: '' });
});

test('progress can unlock a complete form even when images prevent pageEnd from firing', async () => {
  const { page, replies, timers } = view();
  page.pageBegin({ url });
  replies.push(Promise.resolve(json({ state: 'ready', url, messageMaxLength: 5000 })));
  page.onProgressChange({ newProgress: 70 });
  await turn();
  assert.equal(page.phase, 'ready');
  assert.equal(page.expectedUrl, url);
  assert.equal(page.messageLimit, 5000);
  assert.equal(timers.has(page.timeout), false);
  assert.equal(timers.has(page.probeTimer), false);
});

test('early partial documents remain loading and a later bounded probe finds the form', async () => {
  const { page, replies, fire, scripts, timers } = view();
  page.pageBegin({ url });
  replies.push(Promise.resolve(json({ state: 'unsupported', reason: 'form still parsing' })));
  page.onPageVisible({ url });
  await turn();
  assert.equal(page.phase, 'loading');
  assert.ok(timers.has(page.timeout));
  assert.ok(timers.has(page.probeTimer));
  replies.push(Promise.resolve(json({ state: 'ready', url })));
  fire(page.probeTimer);
  await turn();
  assert.equal(page.phase, 'ready');
  assert.deepEqual(scripts, ['inspect', 'inspect']);
});

test('deadline checks the available form once before showing an actionable timeout', async () => {
  const { page, replies, fire } = view();
  page.phase = 'loading'; page.armTimeout();
  replies.push(Promise.resolve(json({ state: 'ready', url })));
  fire(page.timeout);
  await turn();
  assert.equal(page.phase, 'ready');
  page.reloadEditor();
  replies.push(new Promise(() => {}));
  fire(page.timeout);
  fire(page.timeout);
  assert.equal(page.phase, 'error');
  assert.match(page.hint, /检查超时/);
});

test('HTTP errors survive late pageEnd and JS callbacks, while reload recovers cleanly', async () => {
  const { page, replies, navigate } = view();
  const old = deferred();
  replies.push(old.promise); page.inspectDocument(false);
  page.onHttpErrorReceive({ request: { isMainFrame: () => true, getRequestUrl: () => url },
    response: { getResponseCode: () => 502 } });
  assert.equal(page.phase, 'error');
  assert.match(page.hint, /HTTP 502/);
  page.onPageEnd({ url });
  old.resolve(json({ state: 'ready', url })); await turn();
  assert.equal(page.phase, 'error');
  page.reloadEditor();
  replies.push(Promise.resolve(json({ state: 'ready', url })));
  page.onPageVisible({ url }); await turn();
  assert.equal(page.phase, 'ready');
  const other = 'https://www.52pojie.cn/member.php?mod=logging&action=login';
  navigate(other); page.pendingUrl = other;
  page.onErrorReceive({ request: { isMainFrame: () => true, getRequestUrl: () => url } });
  assert.equal(page.phase, 'ready');
  page.onErrorReceive({ request: { isMainFrame: () => false, getRequestUrl: () => other } });
  assert.equal(page.phase, 'ready');
});

test('HTTP access errors can expose real login or challenge controls but never a ready form', async () => {
  for (const state of ['ready', 'login', 'challenge']) {
    const { page, replies } = view();
    replies.push(Promise.resolve(json({ state, url })));
    page.onHttpErrorReceive({ request: { isMainFrame: () => true, getRequestUrl: () => url },
      response: { getResponseCode: () => 403 } });
    await turn();
    assert.equal(page.phase, state === 'ready' ? 'error' : state);
    if (state === 'ready') assert.match(page.hint, /HTTP 403/);
  }
});

test('draft status follows durable storage and cancel stays in the editor when saving fails', async () => {
  const { page, saveReplies } = view();
  const first = deferred();
  saveReplies.push(first.promise);
  const save = page.saveDraft();
  assert.equal(page.draftHint, '正在保存草稿…');
  first.resolve(); await save;
  assert.equal(page.draftHint, '草稿已保存到本机');
  let back = 0; page.onBack = () => back++;
  saveReplies.push(Promise.reject(new Error('disk full')));
  await page.requestBack();
  assert.equal(back, 0);
  assert.equal(page.draftFailed, true);
  assert.match(page.draftHint, /保存失败/);
  await page.requestBack();
  assert.equal(back, 1);
  assert.equal(page.draftFailed, false);
});

test('system back consumes the event, keeps a failed draft open and closes once after saving', async () => {
  const { page, saveReplies, backHandlers, saves } = view();
  let back = 0; page.onBack = () => back++;
  page.aboutToAppear();
  page.message = '系统返回前的草稿';
  assert.equal(backHandlers.length, 1);
  saveReplies.push(Promise.reject(new Error('disk full')));
  assert.equal(backHandlers[0](), true);
  await turn();
  assert.equal(back, 0);
  assert.equal(page.draftFailed, true);
  const pending = deferred(); saveReplies.push(pending.promise);
  assert.equal(backHandlers[0](), true);
  assert.equal(backHandlers[0](), true);
  assert.equal(saves.length, 2);
  pending.resolve(); await turn();
  assert.equal(back, 1);
  page.aboutToDisappear();
  assert.equal(backHandlers[0](), false);
  assert.equal(back, 1);
});

test('a closing save resolving after page disposal cannot pop another destination', async () => {
  const { page, saveReplies, backHandlers } = view();
  let back = 0; page.onBack = () => back++;
  page.aboutToAppear();
  const pending = deferred(); saveReplies.push(pending.promise);
  backHandlers[0]();
  page.aboutToDisappear(); pending.resolve(); await turn();
  assert.equal(back, 0);
});

test('submission waits for saved intent and rapid taps cannot send twice', async () => {
  const { page, replies, saveReplies, scripts, saves } = view();
  const save = deferred(); saveReplies.push(save.promise);
  replies.push(Promise.resolve(json({ state: 'submitted', submitted: true })));
  page.submit(); page.submit();
  assert.equal(scripts.length, 0);
  assert.equal(saves[0].submissionPending, true);
  save.resolve(); await turn();
  assert.equal(scripts.filter(script => script.startsWith('{')).length, 1);
});

test('a failed draft write prevents sending and an older save result cannot claim a newer draft is saved', async () => {
  const { page, saveReplies, scripts } = view();
  saveReplies.push(Promise.reject(new Error('disk full')));
  await page.submit();
  assert.equal(scripts.length, 0);
  assert.equal(page.phase, 'ready');
  assert.equal(page.submittedIntent, false);
  const old = deferred(); saveReplies.push(old.promise); page.saveDraft();
  page.message = 'new text'; page.scheduleSave();
  old.resolve(); await turn();
  assert.equal(page.draftHint, '草稿待保存');
});

test('reopening restores an unconfirmed submission lock until the user confirms it did not publish', async () => {
  const { page, restore, scripts, saves } = view();
  restore({ subject: '未完成主题', message: '恢复正文', submissionPending: true });
  page.aboutToAppear();
  assert.equal(page.subject, '未完成主题');
  assert.equal(page.message, '恢复正文');
  assert.equal(page.phase, 'unknown');
  assert.equal(page.submittedIntent, true);
  page.pageBegin({ url }); page.onPageEnd({ url }); await page.submit();
  assert.equal(scripts.length, 0);
  await page.resumeEditing();
  assert.equal(page.submittedIntent, false);
  assert.equal(page.phase, 'loading');
  assert.equal(saves.at(-1).submissionPending, undefined);
});

test('known pre-submit validation failure preserves editable content and removes pending intent', async () => {
  const { page, replies, saves } = view();
  replies.push(Promise.resolve(json({ state: 'error', submitted: false, reason: '内容超过站点允许的长度' })));
  await page.submit(); await turn();
  assert.equal(page.phase, 'ready');
  assert.equal(page.message, '草稿回复');
  assert.equal(page.submittedIntent, false);
  assert.equal(saves.at(-1).submissionPending, undefined);
});

test('queued probe callbacks and pending saves cannot act after disposal', async () => {
  const { page, timers, scripts, saveReplies } = view();
  page.phase = 'loading'; page.scheduleProbe();
  const callback = timers.get(page.probeTimer).callback;
  page.reloadEditor(); const current = page.probeTimer;
  callback();
  assert.equal(page.probeTimer, current);
  const save = deferred(); saveReplies.push(save.promise);
  page.phase = 'ready'; page.submit(); page.aboutToDisappear();
  save.resolve(); await turn();
  assert.equal(scripts.length, 0);
  assert.equal(timers.size, 0);
});


const categoryChoices=[{name:'typeid',title:'主题分类',required:true,options:[{value:'7',label:'原创'}]}];
test('category draft restores, selects only offered options and is saved with user text', async () => {
 const f=view(); f.restore({subject:'标题',message:'正文',choices:[{name:'typeid',value:'7'}]});
 f.page.aboutToAppear();
 assert.deepEqual(JSON.parse(JSON.stringify(f.page.selections ?? [])),[{name:'typeid',value:'7'}]);
 f.replies.push(Promise.resolve(json({state:'ready',url,titleRequired:true,choices:categoryChoices,formRevision:3})));
 f.page.inspectDocument(); await turn();
 assert.equal(f.page.choices[0].options[0].label,'原创');
 assert.equal(f.page.formRevision,3);
 assert.equal(f.page.choicesComplete(),true);
 f.page.selectChoice('typeid','99');
 assert.equal(f.page.selections[0].value,'7');
 f.page.selectChoice('typeid','7');
 await f.page.saveDraft();
 assert.deepEqual(JSON.parse(JSON.stringify(f.saves.at(-1).choices)),[{name:'typeid',value:'7'}]);
 assert.ok(!f.scripts.some(s=>s.startsWith('{')),'typing and restoring never submits');
});

test('required categories gate submit, reinspection removes stale choices and failure retains them', async () => {
 const f=view();
 f.replies.push(Promise.resolve(json({state:'ready',url,choices:categoryChoices,formRevision:2})));
 f.page.inspectDocument(); await turn();
 await f.page.submit();
 assert.equal(f.saves.length,0);
 assert.ok(!f.scripts.some(s=>s.startsWith('{')));
 f.page.selectChoice('typeid','7');
 f.saveReplies.push(Promise.reject(new Error('full')));
 await f.page.submit();
 assert.equal(f.page.phase,'ready');
 assert.equal(f.page.selections[0].value,'7');
 assert.equal(f.page.message,'草稿回复');
 assert.ok(!f.scripts.some(s=>s.startsWith('{')));
 f.replies.push(Promise.resolve(json({state:'ready',url,choices:[{...categoryChoices[0],options:[{value:'8',label:'更新'}]}],formRevision:3})));
 f.page.inspectDocument(); await turn();
 assert.equal(f.page.choicesComplete(),false);
});

test('a selected category submission passes the inspected contract once and preserves pending protection', async () => {
 const f=view();
 f.replies.push(Promise.resolve(json({state:'ready',url,choices:categoryChoices,formRevision:8})));
 f.page.inspectDocument(); await turn();
 f.page.selectChoice('typeid','7');
 f.replies.push(Promise.resolve(json({state:'unknown'})));
 await f.page.submit(); await turn();
 const sends=f.scripts.filter(s=>s.startsWith('{')).map(JSON.parse);
 assert.equal(sends.length,1);
 assert.deepEqual(sends[0].selections,[{name:'typeid',value:'7'}]);
 assert.deepEqual(sends[0].choices,categoryChoices);
 assert.equal(sends[0].formRevision,8);
 await f.page.submit();
 assert.equal(f.scripts.filter(s=>s.startsWith('{')).length,1);
});


test('selfcheck: document callbacks cannot make an unreadable draft editable and retry recovers normal editing', async () => {
  const f = view();
  f.restore(new Error('temporary read failure'));
  assert.doesNotThrow(() => f.page.aboutToAppear());
  assert.equal(f.page.phase, 'draft-error');
  f.replies.push(Promise.resolve(json({ state: 'ready', url })));
  f.page.pageBegin({ url });
  f.page.onPageEnd({ url });
  f.page.inspectDocument();
  f.page.failLoading();
  f.page.reloadEditor();
  await turn();
  assert.equal(f.page.phase, 'draft-error');
  assert.equal(f.scripts.length, 0);
  assert.equal(f.loaded.length, 0);
  f.restore({ subject: '恢复标题', message: '恢复正文' });
  f.page.retryDraftRead();
  assert.equal(f.page.subject, '恢复标题');
  assert.equal(f.page.message, '恢复正文');
  assert.equal(f.page.phase, 'loading');
  assert.equal(f.loaded.length, 1);
  f.page.inspectDocument();
  await turn();
  assert.equal(f.page.phase, 'ready');
  await f.page.saveDraft();
  assert.equal(f.saves.at(-1).message, '恢复正文');
});
