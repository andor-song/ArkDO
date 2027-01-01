// Real ComposerPage lifecycle and draft methods; only native UI/network boundaries are controlled.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { draftPreferences } from './helpers/draft-disk.mjs';
const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file,root),'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
function method(source,name) { const m=new RegExp(`^  (?:private )?(?:async )?${name}\\(`,'m').exec(source); return m ? source.slice(m.index,source.indexOf('\n  }',m.index)+4) : ''; }
function fixture(disk = new Map(), userId = 7) {
 const timers=new Map(),saves=[],deletes=[];let timerId=0,version=0;
 const site={epoch:1,isCurrentEpoch:epoch=>site.epoch===epoch};
 const context=vm.createContext({Log:{i(){}},CurrentSite:site,SessionEventBus:{getCurrentVersion:()=>version},
   AppConstants:{BASE_URL:'https://linux.do'},preferences:draftPreferences(disk),promptToast(){},TOAST_SHORT_MS:1800,
   setTimeout:fn=>{timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id),
   inputMethod:{getController:()=>({stopInputSession(){}})},KeyboardAvoidMode:{OFFSET:0,NONE:1},
   window:{getLastWindow:async()=>({on(){},off(){}})},DraftEventBus:{notifyDeleted:key=>deletes.push(key)}
 });
 const run=code=>vm.runInContext(stripTypeScriptTypes(code,{mode:'transform'}),context);
 run(read('services/draft/DraftPublishRaceGuard.ets').replace(/^export /gm,''));
 run(read('utils/markdownInsert.ets').replace(/^export /gm,''));
 run(read('services/draft/DraftRecoveryStore.ets').replace(/^import .*;\s*$/gm,'').replace(/^export /gm,''));
 run('DraftRecoveryStore.init({})');
 const source=read('views/pages/ComposerPage.ets');
 run(source.slice(0,source.indexOf('@Component')).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm,'').replace(/^export /gm,''));
 const methods = ['aboutToAppear','aboutToDisappear','draftHasContent','scheduleDraftSave','saveDraftNow',
   'captureDraftInput','bindDraftState','isDraftOwnerCurrent','drainDraftSaves','purgeLateDraft','finishPublishedRecovery','deleteDraftAfterPublish',
   'submit','canSubmit','trimmedLength','explainBlockedSubmit','canApplyEditorChange','applyEditorChange','applyToolbarAction','runUploadBatch','canContinueEditing'];
 run(`class Composer {${methods.map(n=>method(source,n)).join('\n')}}`);
 function page(initial={}) {
   const p=run('new Composer()');
   Object.assign(p,{composeTopic:true,draftPublished:false,draftDirty:false,draftSaving:false,draftKey:'',draftSequence:0,draftDebounceTimer:-1,tagDebounceTimer:-1,draftSaveInFlight:null,
     draftOwnerUserId:userId,initialText:'',initialTitle:'',initialCategoryId:-1,initialTags:[],initialDraftKey:'',initialDraftSequence:0,initialKeyboardHeight:0,
     title:'',text:'',categoryId:-1,selectedTags:[],appearTimeMs:0,firstTypeTimeMs:0,
     draftRaceGuard:run('new DraftPublishRaceGuard()'),previewSeq:0,mdService:{detach(){}},getUIContext:()=>({setKeyboardAvoidMode(){},getHostContext(){}}),refreshSelectedCategoryVisual(){},
     draftService:{saveTopicDraft(input){let resolve,reject;const task=new Promise((a,b)=>{resolve=a;reject=b;});saves.push({input:{...input,tags:[...input.tags]},resolve,reject});return task;},
       async deleteDraft(){deletes.push('late');return{success:true,data:true};},async deleteDraftByServerState(key){deletes.push(key);return{success:true,data:true};}},...initial});
   p.aboutToAppear();return p;
 }
 const edit=(p,text)=>{p.title=`${text} title`;p.text=text;p.categoryId=2;p.selectedTags=[{id:3,name:text}];p.scheduleDraftSave();};
 const settle=async(index,success=true)=>{saves[index].resolve({success,statusCode:success?200:503,data:success?index+7:undefined});await flush();};
 return{page,edit,settle,saves,deletes,timers,site,changeSession:()=>version++};
}

test('toolbar-only edits reach the reply owner and survive new-topic restart without another keystroke', () => {
 const disk = new Map(), f = fixture(disk), changes = [];
 const p = f.page({ selStart: 0, selEnd: 3, onTextChange: text => changes.push(text) });
 f.edit(p, 'abc'); p.applyToolbarAction({ kind: 'wrap', before: '**', after: '**' });
 assert.deepEqual(changes, ['**abc**']);
 assert.equal(fixture(disk).page().text, '**abc**');
});

test('a completed attachment is recoverable immediately and submission is blocked while uploading', async () => {
 const disk = new Map(), f = fixture(disk), changes = [];
 const p = f.page({ selStart: 3, selEnd: 3, minChars: 1, onTextChange: text => changes.push(text) });
 f.edit(p, 'abc'); const upload = Promise.withResolvers();
 const pending = p.runUploadBatch(['a'], '附件', () => upload.promise, () => '[file]');
 const allowed = p.canSubmit(); upload.resolve({ file: {} }); await pending;
 assert.deepEqual(changes, ['abc[file]']);
 assert.equal(fixture(disk).page().text, 'abc[file]');
 assert.equal(allowed, false); assert.equal(p.canSubmit(), true);
});

for (const boundary of ['closed', 'session']) test(`an upload finishing after ${boundary} cannot change the draft or start another file`, async () => {
 const f = fixture(), p = f.page({ composeTopic: false, initialText: 'abc', selStart: 3, selEnd: 3 });
 const upload = Promise.withResolvers(), calls = [];
 const pending = p.runUploadBatch(['a', 'b'], '附件', uri => { calls.push(uri); return upload.promise; }, () => '[file]');
 if (boundary === 'closed') p.aboutToDisappear(); else f.changeSession();
 upload.resolve({ file: {} }); await pending;
 assert.deepEqual(calls, ['a']); assert.equal(p.text, 'abc');
});

test('a successful publish cannot be sent again during cleanup, even if the delete then throws', async () => {
 const f = fixture(), p = f.page({ minChars: 1 }); f.edit(p, 'publish once');
 const deletion = Promise.withResolvers(); let sends = 0, exits = 0;
 p.onSubmitTopic = async () => { sends++; return true; };
 p.draftService.deleteDraftByServerState = () => deletion.promise;
 p.onBack = () => exits++;
 const first = p.submit(); await flush();
 const second = p.submit(); await flush();
 assert.equal(sends, 1);
 assert.equal(p.canSubmit(), false);
 deletion.reject(new Error('offline'));
 await Promise.all([first, second]);
 assert.equal(exits, 1);
 assert.equal(p.canSubmit(), false);
 assert.equal(f.page().text, '');
});

test('a completion from a closed composer cannot close its successor', async () => {
 const f = fixture(), p = f.page({ minChars: 1 }); f.edit(p, 'first');
 const send = Promise.withResolvers(); let exits = 0;
 p.onSubmitTopic = () => send.promise; p.onBack = () => exits++;
 const pending = p.submit(); p.aboutToDisappear();
 const next = f.page(); f.edit(next, 'new draft');
 send.resolve(true); await pending;
 assert.equal(exits, 0);
 assert.equal(f.page().text, 'new draft');
});

test('full-screen reply keeps later typing open when an earlier submission succeeds', async () => {
 const f = fixture(), p = f.page({ composeTopic: false, minChars: 1, initialText: 'sent' });
 const send = Promise.withResolvers(); let exits = 0;
 p.onSubmit = () => send.promise; p.onBack = () => exits++;
 const pending = p.submit(); p.text = 'unsent'; send.resolve(true); await pending;
 assert.equal(exits, 0); assert.equal(p.canSubmit(), true);
});

test('closing a new topic during a previous save drains latest complete snapshot using returned sequence',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'first');const pending=p.saveDraftNow();f.edit(p,'latest');p.aboutToDisappear();
 await f.settle(0);assert.equal(f.saves.length,2);assert.equal(f.saves[1].input.reply,'latest');assert.equal(f.saves[1].input.title,'latest title');assert.equal(f.saves[1].input.tags[0].name,'latest');assert.equal(f.saves[1].input.sequence,7);
 await f.settle(1);await pending;assert.equal(f.timers.size,0);
});

test('failed close keeps latest input recoverable on reopening without an automatic retry loop',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'recover me');p.aboutToDisappear();await f.settle(0,false);
 assert.equal(f.saves.length,1);const reopened=f.page();assert.equal(reopened.text,'recover me');assert.equal(reopened.title,'recover me title');assert.equal(reopened.selectedTags[0].name,'recover me');
});

test('reopening while prior close save is pending shares its sequence and retains newer edits',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'first');p.aboutToDisappear();const next=f.page();assert.equal(next.text,'first');f.edit(next,'second');next.aboutToDisappear();
 await f.settle(0);assert.equal(f.saves.length,2);assert.equal(f.saves[1].input.sequence,7);assert.equal(f.saves[1].input.reply,'second');await f.settle(1);
});

for(const boundary of ['site','session'])test(`composer cannot drain writes or recover into another ${boundary}`,async()=>{
 const f=fixture(),p=f.page();f.edit(p,'old private');const pending=p.saveDraftNow();f.edit(p,'latest private');p.aboutToDisappear();
 if(boundary==='site')f.site.epoch++;else f.changeSession();await f.settle(0);await pending;assert.equal(f.saves.length,1);assert.equal(f.page({draftOwnerUserId:8}).text,'');
});

test('a new topic survives a process restart before its network debounce and only restores for its owner', async () => {
 const disk = new Map(), first = fixture(disk), page = first.page();
 first.edit(page, '未联网的草稿');
 assert.equal(first.saves.length, 0);
 assert.equal(fixture(disk, 8).page().text, '');
 const restart = fixture(disk), restored = restart.page();
 assert.equal(restored.text, '未联网的草稿'); assert.equal(restored.title, '未联网的草稿 title');
 assert.equal(restored.categoryId, 2); assert.equal(restored.selectedTags[0].name, '未联网的草稿');
 assert.equal(restored.draftKey, page.draftKey);
 const pending = restored.saveDraftNow(); await restart.settle(0); await pending;
 assert.equal(fixture(disk).page().text, '');
});

test('a late successful publication cannot erase the newer editor recovery on disk', async () => {
 const disk = new Map(), f = fixture(disk), first = f.page(); f.edit(first, 'publication');
 let resolve; first.canSubmit = () => true; first.onBack = () => {};
 first.onSubmitTopic = () => new Promise(done => { resolve = done; });
 const pending = first.submit(); first.aboutToDisappear();
 const later = f.page(); f.edit(later, 'newer text');
 resolve(true); await pending;
 assert.equal(fixture(disk).page().text, 'newer text');
});

test('clearing both new topic fields removes the unsent recovery on disk', () => {
 const disk = new Map(), f = fixture(disk), page = f.page(); f.edit(page, 'discarded');
 page.title = ''; page.text = ''; page.scheduleDraftSave();
 assert.equal(fixture(disk).page().text, '');
});

test('known publish success clears recovery immediately and waits for save before cleanup',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'posted');p.saveDraftNow();const cleanup=p.deleteDraftAfterPublish();assert.equal(f.page().text,'');assert.equal(f.deletes.length,0);
 await f.settle(0);await cleanup;assert.ok(f.deletes.length>0);assert.equal(f.page().text,'');
});

test('a rejected save releases the queue and retains input for a later explicit save',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'survive exception');const pending=p.saveDraftNow();f.saves[0].reject(new Error('boundary failure'));await pending;const reopened=f.page();assert.equal(reopened.text,'survive exception');reopened.aboutToDisappear();assert.equal(f.saves.length,2);await f.settle(1);
});

for (const boundary of ['site','session']) test(`closing after ${boundary} changes cannot start an old composer write`,async()=>{
 const f=fixture(),p=f.page();f.edit(p,'old input');if(boundary==='site')f.site.epoch++;else f.changeSession();p.aboutToDisappear();assert.equal(f.saves.length,0);
});

test('closing during a failed publish preserves unsaved latest input for reopening',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'publish failed input');let rejectPublish;
 p.canSubmit=()=>true;p.onSubmitTopic=()=>new Promise(resolve=>{rejectPublish=()=>resolve(false);});p.onBack=()=>{};
 const submitting=p.submit();p.aboutToDisappear();rejectPublish();await submitting;assert.equal(f.page().text,'publish failed input');
});

test('a late successful older save cannot delete a failed publication draft',async()=>{
 const f=fixture(),p=f.page();f.edit(p,'keep after failed publish');const saved=p.saveDraftNow();p.canSubmit=()=>true;p.onSubmitTopic=async()=>false;p.onBack=()=>{};
 await p.submit();await f.settle(0);await saved;assert.equal(f.deletes.length,0);
});

test('clearing all new-topic input does not resurrect a stale local recovery snapshot',()=>{
 const f=fixture(),p=f.page();f.edit(p,'discarded');p.text='';p.title='';p.scheduleDraftSave();p.aboutToDisappear();assert.equal(f.page().text,'');assert.equal(f.saves.length,0);
});

test('publishing a closed editor must preserve the next editor input', async () => {
 const f=fixture(), first=f.page(); f.edit(first,'first publication');
 let resolvePublish;
 first.canSubmit=()=>true; first.onSubmitTopic=()=>new Promise(resolve=>{resolvePublish=resolve;});first.onBack=()=>{};
 const submitting=first.submit(); first.aboutToDisappear();
 const second=f.page(); f.edit(second,'second unrelated input'); second.aboutToDisappear();
 resolvePublish(true); await submitting;
 assert.equal(f.page().text,'second unrelated input');
});

test('failed latest input must recover through saved draft entry point', async () => {
 const f=fixture(),first=f.page(); f.edit(first,'server snapshot');
 const saving=first.saveDraftNow(); await f.settle(0); await saving;
 const key=first.draftKey;
 f.edit(first,'latest private input');first.aboutToDisappear();await f.settle(1,false);
 const resumed=f.page({initialDraftKey:key,initialDraftSequence:7,initialText:'server snapshot',initialTitle:'server snapshot title'});
 assert.equal(resumed.text,'latest private input');
});

test('saved draft entry point must join the original new-topic save queue', async () => {
 const f=fixture(),first=f.page(); f.edit(first,'server snapshot');
 const saving=first.saveDraftNow(); await f.settle(0); await saving;
 const key=first.draftKey;
 f.edit(first,'close snapshot');first.aboutToDisappear();
 const resumed=f.page({initialDraftKey:key,initialDraftSequence:7,initialText:'server snapshot',initialTitle:'server snapshot title'});
 f.edit(resumed,'resumed snapshot');resumed.aboutToDisappear();
 assert.equal(f.saves.length,2,'same draft cannot have two simultaneous writes');
 await f.settle(1);assert.equal(f.saves.length,3);assert.equal(f.saves[2].input.sequence,8);
 await f.settle(2);
});

test('failed older publication cannot replace a newer blank-editor recovery slot',async()=>{
 const f=fixture(),first=f.page();f.edit(first,'old pending');let resolve;
 first.canSubmit=()=>true;first.onSubmitTopic=()=>new Promise(done=>{resolve=done;});first.onBack=()=>{};
 const pending=first.submit();first.aboutToDisappear();const second=f.page();f.edit(second,'new independent');second.aboutToDisappear();
 resolve(false);await pending;await f.settle(0,false);assert.equal(f.page().text,'new independent');
});

test('resuming an already saved generated key preserves its latest sequence',async()=>{
 const f=fixture(),first=f.page();f.edit(first,'saved');const pending=first.saveDraftNow();await f.settle(0);await pending;
 const second=f.page({initialDraftKey:first.draftKey,initialDraftSequence:0,initialText:'saved'});f.edit(second,'next');second.aboutToDisappear();
 assert.equal(f.saves[1].input.sequence,7);await f.settle(1);
});

test('new draft keys remain distinct while an older publication is pending',async()=>{
 const f=fixture(),first=f.page();f.edit(first,'first');let resolve;
 first.canSubmit=()=>true;first.onSubmitTopic=()=>new Promise(done=>{resolve=done;});first.onBack=()=>{};
 const pending=first.submit();first.aboutToDisappear();const second=f.page();f.edit(second,'second');assert.notEqual(second.draftKey,first.draftKey);
 resolve(false);await pending;
});

test('a clean saved-draft alias accepts a newer server sequence from the draft list',async()=>{
 const f=fixture(),first=f.page();f.edit(first,'saved');const pending=first.saveDraftNow();await f.settle(0);await pending;
 const second=f.page({initialDraftKey:first.draftKey,initialDraftSequence:11,initialText:'newer server text'});f.edit(second,'next');second.aboutToDisappear();
 assert.equal(f.saves[1].input.sequence,11);await f.settle(1);
});

test('resuming a publishing draft by its real key must preserve later edits',async()=>{
 const f=fixture(),key='new_topic_saved';
 const first=f.page({initialDraftKey:key,initialText:'saved draft',initialTitle:'saved title',initialDraftSequence:4});
 f.edit(first,'first publication');let resolve;
 first.canSubmit=()=>true;first.onSubmitTopic=()=>new Promise(done=>{resolve=done;});first.onBack=()=>{};
 const publishing=first.submit();first.aboutToDisappear();
 // The same saved row remains selectable in DraftsPage while POST /posts is in flight.
 const second=f.page({initialDraftKey:key,initialText:'saved draft',initialTitle:'saved title',initialDraftSequence:4});
 f.edit(second,'after-submit edits');second.aboutToDisappear();
 resolve(true);await publishing;
 assert.equal(f.page({initialDraftKey:key}).text,'after-submit edits');
});

for (const entry of ['blank','explicit']) {
 const initial = entry === 'explicit' ? {initialDraftKey:'new_topic_existing',initialDraftSequence:4,initialText:'server draft'} : {};
 test(`${entry}: publishing success cannot delete a newer editor server draft`,async()=>{
  const f=fixture(),first=f.page(initial);f.edit(first,'old publication');let resolve;
  first.canSubmit=()=>true;first.onSubmitTopic=()=>new Promise(done=>{resolve=done;});first.onBack=()=>{};
  const submitting=first.submit();first.aboutToDisappear();const next=f.page(initial);f.edit(next,'new independent');next.aboutToDisappear();
  assert.equal(f.saves.length,1);assert.notEqual(f.saves[0].input.draftKey,first.draftKey);assert.equal(f.saves[0].input.sequence,0);
  resolve(true);await submitting;assert.ok(f.deletes.includes(first.draftKey));assert.ok(!f.deletes.includes(next.draftKey));
  assert.equal(f.page(initial).text,'new independent');await f.settle(0);
 });
 test(`${entry}: failed old publication remains recoverable after a newer failed fork is saved`,async()=>{
  const f=fixture(),first=f.page(initial);f.edit(first,'old failed publication');let resolve;
  first.canSubmit=()=>true;first.onSubmitTopic=()=>new Promise(done=>{resolve=done;});first.onBack=()=>{};
  const submitting=first.submit();first.aboutToDisappear();const next=f.page(initial);f.edit(next,'new failed fork');next.aboutToDisappear();
  await f.settle(0,false);resolve(false);await submitting;const recovered=f.page(initial);assert.equal(recovered.text,'new failed fork');
  recovered.aboutToDisappear();await f.settle(1);const older=f.page(initial);assert.equal(older.text,'old failed publication');assert.equal(older.draftKey,first.draftKey);
 });
 test(`${entry}: published state awaiting cleanup cannot lend its server key to newer input`,async()=>{
  const f=fixture(),first=f.page(initial);f.edit(first,'published');let finishDelete;
  first.draftService.deleteDraftByServerState=key=>new Promise(resolve=>{finishDelete=()=>{f.deletes.push(key);resolve({success:true,data:true});};});
  const deleting=first.deleteDraftAfterPublish();await flush();const next=f.page(initial);f.edit(next,'safe new input');next.aboutToDisappear();
  assert.equal(f.saves.length,1);assert.notEqual(f.saves[0].input.draftKey,first.draftKey);assert.equal(f.saves[0].input.sequence,0);
  await f.settle(0);finishDelete();await deleting;assert.deepEqual(f.deletes.filter(k=>k===next.draftKey),[]);
 });
}
