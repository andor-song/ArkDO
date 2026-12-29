import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';
import { creditPageFixture, creditOk, creditUser, flushCredit } from './helpers/credit-page-vm.mjs';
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
  f.load('common/theme/ThemeAccent');
  return {...f,page:Object.assign(new Page(), { accent: f.run('DEFAULT_ACCENT') }),Session:f.run('LdcCreditSession')};
}
function redFixture() {
  const wait=deferred(),f=creditPageFixture('RedEnvelopePage',{userInfo:()=>wait.promise});
  f.page.envelopeId='123';f.mount();return {...f,wait};
}
test('envelope host settled URL alone cannot authorize reads; onReady verifies user-info first',async()=>{
 const f=redFixture();const host=f.nodes.find(n=>n.name==='LdcCreditWebHost').args[0];
 host.onPageSettled?.('https://credit.linux.do/api/v1/oauth/user-info');
 assert.equal(f.reads(),0);assert.equal(f.detailReads(),0);
 assert.equal(typeof host.onReady,'function');host.onReady();assert.equal(f.reads(),1);assert.equal(f.detailReads(),0);
 f.wait.resolve(creditOk(creditUser()));await flushCredit();
 assert.equal(f.Session.getVerifiedUsername(),'alice');assert.equal(f.detailReads(),1);assert.equal(f.posts(),0);
});
test('leaving or navigating during envelope identity verification cannot restore old account',async()=>{
 for(const invalidate of ['onDocumentStarted','aboutToDisappear']){
  const f=redFixture();f.ready();f.page[invalidate]();f.wait.resolve(creditOk(creditUser()));await flushCredit();
  assert.equal(f.Session.getCachedInfo(),undefined);assert.equal(f.detailReads(),0);
 }
});
test('envelope resume re-verifies once instead of trusting cached username or replaying a claim',async()=>{
 const f=redFixture();f.ready();f.hide();f.show();assert.equal(f.detailReads(),0);assert.equal(f.reads(),2);
 f.wait.resolve(creditOk(creditUser()));await flushCredit();f.show();f.appState.notifyForegroundChanged(true);await flushCredit();
 assert.equal(f.detailReads(),1);assert.equal(f.reads(),2);assert.equal(f.posts(),0);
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
