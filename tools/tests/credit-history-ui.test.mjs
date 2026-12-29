import assert from 'node:assert/strict';
import test from 'node:test';
import {readEts, method, lower, uiFixture} from './helpers/arkui-vm.mjs';
function fixture(names) {
  const f=uiFixture({PAGE_MARGIN:16,CARD_RADIUS:16,CARD_GAP:12,CARD_PADDING:16, LinuxDoConstants:{CREDIT_BASE_URL:'https://credit.linux.do'}});
  f.load('models/CreditHistory');f.load('services/credit/LdcCreditSession');f.load('services/credit/LdcCreditEventBus');f.context.ChallengeState={NONE:'none'};
  const appStateSource=readEts('services/session/AppStateEventBus').replace(/^import .*$/gm,'').replace(/^export /gm,'');
  f.context.AppStateEventBus=f.run(`(() => {${appStateSource}\nreturn AppStateEventBus;})()`);
  f.load('services/credit/CreditReadLifecycle');
  const source=readEts('views/pages/CreditHistoryPage');
  const Page=f.run(`class Page {${names.map(n=>lower(method(source,n))).join('\n')}}; Page`);
  // These are isolated method tests on an explicitly visible destination. Full
  // mount/StorageProp/navigation behavior is exercised by credit-page-lifecycle-runtime.
  f.load('common/theme/ThemeAccent');
  const page=Object.assign(new Page(), { accent: f.run('DEFAULT_ACCENT') });page.lifecycle=f.run('new CreditReadLifecycle()');
  page.lifecycle.start(()=>{},()=>{});page.lifecycle.setShown(true);page.hostReady=true;
  return {...f,page};
}
test('Credit balance content provides an explicit red-envelope center entry',()=>{
 const f=uiFixture({immersiveTitleBarContentTopSpacer:()=>56,PAGE_MARGIN:16,CARD_RADIUS:16,CARD_GAP:12});
 const source=readEts('views/pages/LdcCreditPage'),phases=source.match(/enum LdcPhase \{[\s\S]*?\n\}/)[0];
 const Page=f.run(`${phases}\nclass Page {${lower(method(source,'ScrollableContent'))}${lower(method(source,'HistoryEntry'))}}; Page`);
 f.load('common/theme/ThemeAccent');
 let clicks=0;const page=Object.assign(new Page(),{accent:f.run('DEFAULT_ACCENT'),phase:f.run('LdcPhase.READY'),info:{},BalanceCard(){},RefreshNotice(){},DailyCard(){},PoweredByFooter(){},onOpenHistory(){clicks++;}});
 page.ScrollableContent();const button=f.nodes.find(n=>n.name==='Button'&&n.args[0]==='红包中心');assert.ok(button);button.props.onClick();assert.equal(clicks,1);
});
test('root routes the center and only valid envelope IDs open details',()=>{
 const f=uiFixture();f.load('services/credit/RedEnvelopeLink');f.load('navigation/AppRoutes');
 const Page=f.run(`class Page {${lower(method(readEts('views/pages/RootTabPage'),'NavDestinationBuilder'))}}; Page`);
 for(const name of ['CreditHistoryPage','LdcCreditPage'])f.context[name]=f.component(name);
 const routes=[];f.context.NavPathInfo=class{constructor(name,param){Object.assign(this,{name,param});}};
 const page=Object.assign(new Page(),{navPathStack:{pushPath:r=>routes.push(r)},popNavigation(){}});
 page.NavDestinationBuilder(f.run('AppRouteName.LDC_CREDIT'),{startLogin:false});
 f.nodes.find(n=>n.name==='LdcCreditPage').args[0].onOpenHistory();assert.equal(routes[0].name,f.run('AppRouteName.CREDIT_HISTORY'));
 page.NavDestinationBuilder(routes[0].name,undefined);const center=f.nodes.find(n=>n.name==='CreditHistoryPage');assert.ok(center);
 center.args[0].onOpenEnvelope('123');assert.equal(routes[1].param.id,'123');
 center.args[0].onOpenEnvelope('1/claim');assert.equal(routes.length,2);
 center.args[0].onLogin();assert.equal(routes[2].param.startLogin,true);
});
test('envelope summaries label total and creation time; only their IDs open details',()=>{
 const f=fixture(['EnvelopeRow','dateLabel']),opened=[];Object.assign(f.page,{tab:f.run('CreditHistoryTab.RECEIVED'),onOpenEnvelope:id=>opened.push(id)});
 const item={envelope:{id:'123',creatorUsername:'alice',totalAmount:'100.00',totalCount:10,remainingCount:0,status:'expired',greeting:'好运'},createdAt:'2026-12-23T00:00:00Z'};
 f.page.EnvelopeRow(item);const labels=f.nodes.filter(n=>n.name==='Text').map(n=>n.args[0]).join('\n');assert.match(labels,/红包总额.*100\.00/);assert.match(labels,/创建于/);assert.match(labels,/到账金额.*详情/);assert.doesNotMatch(labels,/已领.*10.*人/);
 const click=f.nodes.find(n=>n.props.onClick);click.props.onClick();assert.deepEqual(opened,['123']);
});
test('transaction rows display type-derived direction and status with no envelope navigation',()=>{
 const f=fixture(['TransactionRow','transactionTitle','transactionAmount','transactionStatus','dateLabel']);
 for(const type of ['red_envelope_send','red_envelope_receive','red_envelope_refund']) {
  f.nodes.length=0;f.page.TransactionRow({id:'999',orderNo:'000999',type,status:'pending',amount:'-2.10',createdAt:'2026-12-23T00:00:00Z',tradeTime:'',name:'红包'});
  const labels=f.nodes.filter(n=>n.name==='Text').map(n=>n.args[0]).join('\n');assert.match(labels,type==='red_envelope_send'?/-2\.10/:/\+2\.10/);assert.match(labels,/处理中/);assert.equal(f.nodes.some(n=>n.props.onClick),false);
 }
});
test('official sending uses the fixed external trade link, never the internal router or payment fields',async()=>{
 const f=fixture(['openOfficialTrade']);const links=[];Object.assign(f.page,{getUIContext:()=>({getHostContext:()=>({openLink:async(...x)=>links.push(x)})}),externalError:''});
 f.context.LinkRouter={resolve:()=>{throw new Error('must not route inside App');}};await f.page.openOfficialTrade();assert.equal(links[0][0],'https://credit.linux.do/trade');assert.equal(links[0][1].appLinkingOnly,false);
 f.page.getUIContext=()=>({getHostContext:()=>({openLink:async()=>{throw new Error('no handler');}})});await f.page.openOfficialTrade();assert.match(f.page.externalError,/credit\.linux\.do\/trade/);
});
test('history only loads after user-info verification and ignores stale document verification',async()=>{
 const f=fixture(['verifyOwner']),owners=[],loads=[];let resolve;f.context.LdcCreditService=class{getUserInfo(){return new Promise(r=>resolve=r);}};
 f.context.LdcCreditEventBus={notifyCreditChanged(){}};f.context.friendlyFailure=()=> '重试';
 Object.assign(f.page,{active:true,checking:false,readGeneration:1,flow:{setOwner:(...x)=>owners.push(x),refresh:async()=>loads.push(1)},bridge:{}});
 const pending=f.page.verifyOwner();assert.equal(loads.length,0);f.page.readGeneration++;resolve({success:true,data:{username:'old'}});await pending;assert.equal(loads.length,0);
 f.page.checking=false;const current=f.page.verifyOwner();resolve({success:true,data:{username:'alice'}});await current;assert.equal(loads.length,1);assert.equal(owners.at(-1)[0],'alice');
});
test('failed owner verification keeps the actionable login or verification state after clearing old rows',async()=>{
 const f=fixture(['verifyOwner']);f.context.ChallengeState={NONE:'none'};
 let result;f.context.LdcCreditService=class{async getUserInfo(){return result;}};
 f.context.LdcCreditEventBus={notifyCreditChanged(){}};f.context.friendlyFailure=()=> '请重试';
 Object.assign(f.page,{active:true,checking:false,readGeneration:1,flow:{setOwner(){f.page.needsLogin=false;f.page.needsVerification=false;}},bridge:{}});
 result={success:false,statusCode:401,challengeState:'none'};await f.page.verifyOwner();assert.equal(f.page.needsLogin,true);
 result={success:false,statusCode:403,challengeState:'required',error:{requiresChallenge:true}};await f.page.verifyOwner();assert.equal(f.page.needsVerification,true);assert.equal(f.page.needsLogin,false);
});
test('pagination retry preserves visible rows and retries load rather than restarting all pages',()=>{
 const f=fixture(['retry']);let loads=0;
 Object.assign(f.page,{checking:false,loading:false,hostLoading:false,hostReady:true,envelopes:[{}],transactions:[],needsLogin:false,needsVerification:false,error:'重试',flow:{load(){loads++;}},invalidateVerification(){throw new Error('must preserve pagination');},verifyOwner(){throw new Error('must preserve pagination');}});
 f.page.retry();assert.equal(loads,1);assert.equal(f.page.envelopes.length,1);
});

test('history verification uses global identity version and cannot restore a stale balance or logged-out owner',async()=>{
 for(const change of ['invalidate','clearCache']){
  const f=fixture(['verifyOwner']),Session=f.run('LdcCreditSession'),owners=[],loads=[];let resolve;
  Session.setCachedInfo({username:'alice',availableBalance:'10'});f.context.LdcCreditService=class{getUserInfo(){return new Promise(r=>resolve=r);}};
  Object.assign(f.page,{active:true,checking:false,readGeneration:99,flow:{setOwner:(...x)=>owners.push(x),refresh:async()=>loads.push(1)},bridge:{}});
  const pending=f.page.verifyOwner();Session[change]();resolve({success:true,data:{username:'alice',availableBalance:'1'}});await pending;
  assert.notEqual(Session.getCachedInfo()?.availableBalance,'1');assert.equal(loads.length,0);
 }
 const f=fixture(['verifyOwner']),Session=f.run('LdcCreditSession'),owners=[];
 f.context.LdcCreditService=class{async getUserInfo(){return {success:true,data:{username:'alice',availableBalance:'10'}};}};
 Object.assign(f.page,{active:true,checking:false,readGeneration:99,flow:{setOwner:(...x)=>owners.push(x),refresh:async()=>{}},bridge:{}});
 await f.page.verifyOwner();assert.equal(owners.at(-1)[1],Session.getVersion());
});
