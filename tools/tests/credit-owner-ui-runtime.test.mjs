import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const user = (username = 'alice') => ({ username, availableBalance: '10.00' });
function fixture(file, names) {
  const f = uiFixture({ PAGE_MARGIN:16, CARD_RADIUS:16, LinuxDoConstants: { CREDIT_BOOTSTRAP_URL:'https://credit.linux.do/api/v1/oauth/user-info', CREDIT_HOME_URL:'https://credit.linux.do/home' },
    setInterval:()=>1, clearInterval(){}, HitTestMode:{None:0,Transparent:1}, Math, TextAlign:{Center:1}, Log:{i(){}}, SiteCapabilities:{ldcCredit:true},
    WebSessionManager:{hasCookieForUrl:()=>true} });
  f.load('services/credit/LdcCreditSession'); f.load('services/credit/RedEnvelopeLink'); f.load('services/credit/LdcCreditEventBus');
  const source=readEts(`views/pages/${file}`), phase=source.match(/enum LdcEntryPhase \{[\s\S]*?\n\}/)?.[0] || '';
  f.context.RedEnvelopePhase={LOADING:'loading',LOGIN:'login',READY:'ready',ERROR:'error'};
  const Page=f.run(`${phase}\nclass Page {${names.map(n=>lower(method(source,n))).join('\n')}}; Page`);
  return {...f,page:new Page(),Session:f.run('LdcCreditSession')};
}
const redMethods=['aboutToAppear','aboutToDisappear','build','onDocumentStarted','onDocumentReady','checkLogin','refresh','onResume','sync','stopLoginPolling'];
function redFixture() {
  const f=fixture('RedEnvelopePage',redMethods), wait=deferred(),owners=[],loads=[];
  const flow={phase:'loading',setOwner:(...args)=>owners.push(args),load:async()=>loads.push(1),invalidateRead(){owners.push(['']);},dispose(){},amount:()=>'',status:()=> 'unknown'};
  f.context.RedEnvelopeController=class{constructor(){return flow;}};f.context.RedEnvelopeService=class{};
  f.context.LdcCreditService=class{getUserInfo(){return wait.promise;}};f.context.LdcCreditWebHost=f.component('LdcCreditWebHost');
  Object.assign(f.page,{active:false,flow,bridge:{canFetch:()=>true},envelopeId:'123',hostLoading:true,hostError:'',message:'',interactive:false,loginGeneration:0,loginChecking:false,
    currentDocument:'',loginTimer:-1,statusTimer:-1,visibleClaims:20,TitleBar(){},EmptyState(){},ActionBar(){},getUIContext:()=>({}),navigate(){throw new Error('unexpected navigation');}});
  f.page.aboutToAppear();
  return {...f,wait,owners,loads,flow};
}
test('envelope host settled URL alone cannot authorize reads; onReady verifies user-info first',async()=>{
 const f=redFixture();f.page.build();const host=f.nodes.find(n=>n.name==='LdcCreditWebHost').args[0];
 host.onPageSettled?.('https://credit.linux.do/api/v1/oauth/user-info');
 assert.equal(f.loads.length,0);
 assert.equal(typeof host.onReady,'function');host.onReady();assert.equal(f.loads.length,0);
 f.wait.resolve({success:true,data:user()});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.owners.at(-1)[0],'alice');assert.equal(f.owners.at(-1)[1],f.Session.getVersion());assert.equal(f.loads.length,1);
});
test('leaving or navigating during envelope identity verification cannot restore old account',async()=>{
 for(const invalidate of ['onDocumentStarted','aboutToDisappear']){
  const f=redFixture();f.page.interactive=true;f.page.currentDocument='https://credit.linux.do/home';f.page.hostReady=true;
  const pending=f.page.checkLogin();f.page[invalidate]();f.wait.resolve({success:true,data:user()});await pending;
  assert.equal(f.Session.getCachedInfo(),undefined);assert.equal(f.loads.length,0);
 }
});
test('envelope resume re-verifies once instead of trusting cached username or replaying a claim',async()=>{
 const f=redFixture();Object.assign(f.page,{hostLoading:false,hostReady:true,currentDocument:'https://credit.linux.do/home',claiming:false,loading:false});
 f.page.onResume();assert.equal(f.loads.length,0);f.wait.resolve({success:true,data:user()});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.loads.length,1);
});
test('confirmed envelope records have a separate read-only retry even when the claim button is disabled',()=>{
 const f=fixture('RedEnvelopePage',['ClaimsCard','dateLabel']);let reads=0,posts=0;
 Object.assign(f.page,{recordsStale:true,visibleClaims:20,flow:{load:()=>reads++,claim:()=>posts++},loading:false,claiming:false});
 f.page.ClaimsCard({claims:[]});const button=f.nodes.find(n=>n.name==='Button'&&String(n.args[0]).includes('重试记录'));
 assert.ok(button);button.props.onClick();assert.equal(reads,1);assert.equal(posts,0);
});
test('startup initializes the durable claim guard before any content can load',()=>{
 const source=readEts('entryability/EntryAbility');assert.match(method(source,'onCreate'),/RedEnvelopeAttemptStore\.init\(this\.context\)/);
});
const profileMethods=['refreshLdcEntry','resetLdcEntry','applyLdcCache','loadLdcBalance','settleLdcFailure','getLdcSubtitle'];
function profileFixture(){const f=fixture('ProfilePage',profileMethods);Object.assign(f.page,{ldcActive:true,ldcGeneration:0,ldcLoading:false,ldcInfo:undefined,ldcHostActive:false});return f;}
test('profile preserves verified identity and marks a stale balance even if a Cookie hint is absent',()=>{
 const f=profileFixture();f.Session.setCachedInfo(user());f.Session.invalidate();f.Session.hasSession=()=>false;
 f.page.refreshLdcEntry();assert.equal(f.Session.getVerifiedUsername(),'alice');assert.equal(f.page.ldcInfo.username,'alice');assert.match(f.page.getLdcSubtitle(),/待刷新/);
});
test('a late profile balance cannot overwrite a claim invalidation or a different Credit account',async()=>{
 for(const invalidate of ['invalidate','clearCache']){
  const f=profileFixture(),wait=deferred();f.Session.setCachedInfo(user());f.page.ldcInfo=f.Session.getCachedInfo();f.page.ldcHostActive=true;
  f.context.LdcCreditService=class{getUserInfo(){return wait.promise;}};
  const pending=f.page.loadLdcBalance();f.Session[invalidate]();wait.resolve({success:true,data:{...user(),availableBalance:'1'}});await pending;
  assert.notEqual(f.Session.getCachedInfo()?.availableBalance,'1');
 }
});
test('profile destruction or reset cancels late Credit UI writes',async()=>{
 const f=profileFixture(),wait=deferred();f.context.LdcCreditService=class{getUserInfo(){return wait.promise;}};
 const pending=f.page.loadLdcBalance();f.page.resetLdcEntry();f.page.ldcActive=false;wait.resolve({success:true,data:user()});await pending;
 assert.equal(f.page.ldcInfo,undefined);assert.equal(f.Session.getCachedInfo(),undefined);
});
