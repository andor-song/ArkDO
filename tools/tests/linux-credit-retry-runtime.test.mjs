import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
const root=new URL('../../entry/src/main/ets/',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function method(source,name){const m=new RegExp(`^  (?:private )?(?:async )?${name}\\(`,'m').exec(source);return m?source.slice(m.index,source.indexOf('\n  }',m.index)+4):'';}
function fixture(){
 const events={},timers=new Map(),loads=[];let id=0,ready=0,failed=0,reads=0,proxy;
 let document={documentURI:'about:blank',readyState:'complete'};
 const controller={loadUrl:url=>loads.push(url),runJavaScript:async script=>String(vm.runInNewContext(script,{document,location:new URL(document.documentURI),URL,window:{}}))};
 const chain=new Proxy({}, {get:(_o,key)=>(arg)=>{if(key==='javaScriptProxy')proxy=arg;else if(key.startsWith('on'))events[key]=arg;return chain;}});
 const context=vm.createContext({LOG_TAG:'CreditTest',LdcCreditSession:{hasSession:()=>true},Log:{i(){}},CurrentSite:{epoch:1},SessionEventBus:{getCurrentVersion:()=>0},
   AppConstants:{HAS_ACTIVE_SITE:true,BASE_URL:'https://linux.do',HOST_BOOTSTRAP_URL:'https://linux.do/session/csrf.json',HOST_RELOAD_READY_TIMEOUT_MS:5000},
   LinuxDoConstants:{CREDIT_BASE_URL:'https://credit.linux.do',CREDIT_BOOTSTRAP_URL:'https://credit.linux.do/api/v1/oauth/user-info'},
   webview:{WebviewController:class{constructor(){return controller;}static initializeWebEngine(){}}},
   WebSessionManager:{configureCookieAccess(){},applyUserAgent(){},saveCookies(){}},
   WebResourceDiagnostics:class{beginNavigation(){}failure(){return'';}resource(){return'';}},
   setTimeout:(fn,ms)=>{timers.set(++id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),
   Web:({src})=>{loads.push(src);return chain;},MixedMode:{All:1},CacheMode:{Default:1},HitTestMode:{Default:1,None:0},
   buildMessageBusStopScript:()=> 'void 0',LdcCreditService:class{},
 });
 function load(file,names,host=false){let source=read(file).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm,'').replace(/^export /gm,'');if(host)source=source.replace(/^@Component\s*$/gm,'').replace(/@Prop\s*/g,'').replace(/@Watch\('[^']+'\)\s*/g,'').replace('struct LdcCreditWebHost','class LdcCreditWebHost');Object.assign(context,vm.runInContext(stripTypeScriptTypes(`(()=>{${source}\nreturn{${names.join(',')}};})()`,{mode:'transform'}),context));}
 load('services/network/NetworkTypes.ets',['ChallengeState','NetworkErrorCode','NetworkFailureKind']);load('services/network/ArkWebNetworkBridge.ets',['ArkWebNetworkBridge']);load('views/components/LdcCreditWebHost.ets',['LdcCreditWebHost'],true);
 load('services/session/AppStateEventBus.ets',['AppStateEventBus']);load('services/credit/CreditReadLifecycle.ets',['CreditReadLifecycle']);
 const source=read('views/pages/LdcCreditPage.ets');const phases=source.match(/enum LdcPhase \{[\s\S]*?\n\}/)[0];
 vm.runInContext(stripTypeScriptTypes(`${phases}\nclass CreditPage{${['retry','loadAll','onHostReady','onHostLoadFailed','invalidateReads','settleLoginIfSessionExists'].map(n=>method(source,n)).join('\n')}}`,{mode:'transform'}),context);
 const page=vm.runInContext('new CreditPage()',context),phase=vm.runInContext('LdcPhase',context),host=new context.LdcCreditWebHost();
 Object.assign(page,{active:true,readGeneration:0,phase:phase.LOADING,hostActive:true,isHostReady:false,isLoading:false,errorMessage:'',bridge:host.bridge,stopLoginPolling(){},async loadUserInfo(){reads++;this.isLoading=false;this.phase=phase.READY;return true;},loadDailyStats(){reads++;}});
 // Network-host contract tests run in a visible foreground destination; the
 // separate full-page lifecycle tests cover visibility changes and cleanup.
 page.lifecycle=new context.CreditReadLifecycle();page.lifecycle.start(()=>{},()=>{});page.lifecycle.setShown(true);
 host.onReady=()=>{ready++;page.onHostReady();};host.onLoadFailed=()=>{failed++;page.onHostLoadFailed();};host.onPageStarted=()=>{page.isHostReady=false;};
 host.aboutToAppear();host.build();events.onControllerAttached();
 return{host,page,phase,loads,events,controller,bridge:host.bridge,ready:()=>ready,failed:()=>failed,reads:()=>reads,
   document:url=>{document={documentURI:url,readyState:'complete'};},end:async()=>{events.onPageEnd({url:loads.at(-1)});await flush();},
   expire:()=>{for(const [id,timer]of [...timers])if(timer.ms===12000){timers.delete(id);timer.fn();}},
   error:()=>events.onErrorReceive({request:{getRequestUrl:()=>loads.at(-1),isMainFrame:()=>true},error:{getErrorCode:()=>-105,getErrorInfo:()=> 'DNS'}})};
}

test('Credit watchdog failure can really reload its own host repeatedly',()=>{
 const f=fixture();f.expire();assert.equal(f.page.phase,f.phase.ERROR);f.page.retry();assert.equal(f.loads.length,2);assert.ok(f.loads[1].startsWith('https://credit.linux.do/'));assert.equal(f.page.phase,f.phase.LOADING);
 f.expire();assert.equal(f.page.phase,f.phase.ERROR);f.page.retry();assert.equal(f.loads.length,3);
});

test('a failed Credit error document never becomes a usable executor',async()=>{
 const f=fixture();f.error();f.document('chrome-error://chromewebdata/');await f.end();assert.equal(f.ready(),0);assert.equal(f.bridge.canFetch(),false);
});

test('retry after a document error restores reads only on the new valid Credit document',async()=>{
 const f=fixture();f.error();f.page.retry();f.document(f.loads.at(-1));await f.end();assert.equal(f.ready(),1);assert.equal(f.bridge.canFetch(),true);assert.equal(f.reads(),2);
});

test('OAuth intermediate origin cannot report Credit data readiness',async()=>{
 const f=fixture();f.host.interactive=true;f.document('https://linux.do/auth/oauth2/authorize');await f.end();assert.equal(f.ready(),0);assert.equal(f.bridge.canFetch(),false);
});

test('navigation and unmount revoke a previously valid Credit executor',async()=>{
 const f=fixture();f.document(f.loads.at(-1));await f.end();assert.equal(f.bridge.canFetch(),true);f.events.onPageBegin();assert.equal(f.bridge.canFetch(),false);
 f.host.aboutToDisappear();assert.equal(f.bridge.canFetch(),false);
});

test('native retry loadUrl exception leaves a bounded retryable error',()=>{
 const f=fixture();f.expire();f.controller.loadUrl=()=>{throw new Error('native load failed');};f.page.retry();assert.equal(f.page.phase,f.phase.ERROR);assert.equal(f.bridge.canFetch(),false);
});

test('old Credit document completion does not unlock a newer retry',async()=>{
 const f=fixture(),old=f.loads.at(-1);f.expire();f.page.retry();f.document(old);await f.end();assert.equal(f.ready(),0);assert.equal(f.bridge.canFetch(),false);
 f.document(f.loads.at(-1));await f.end();assert.equal(f.ready(),1);
});

test('retry of an HTTP data failure reuses a valid Credit host',async()=>{
 const f=fixture();f.document(f.loads.at(-1));await f.end();f.page.isLoading=false;f.page.phase=f.phase.ERROR;f.page.retry();await flush();assert.equal(f.loads.length,1);assert.equal(f.reads(),4);
});

test('cookie polling before OAuth document completion must not invalidate that completion',async()=>{
 const f=fixture();
 f.page.phase=f.phase.LOGGING_IN;f.host.interactive=true;
 f.host.navTarget='https://credit.linux.do/';f.host.onNavTargetChanged();f.events.onPageBegin();
 // The callback response sets the cookie before its redirected document finishes loading.
 f.document('https://credit.linux.do/');
 assert.equal(f.page.settleLoginIfSessionExists(),false);
 assert.equal(f.page.phase,f.phase.LOGGING_IN,'Cookie cannot finish OAuth before user-info');
 assert.equal(f.reads(),0);
 f.host.interactive=f.page.phase===f.phase.LOGGING_IN;
 await f.end();
 assert.equal(f.bridge.canFetch(),true,'authenticated Credit document must open the host gate');
 assert.equal(f.reads(),2);
 assert.equal(f.page.phase,f.phase.READY,'verified user-info can finish OAuth after the real host gate');
});

test('a new noninteractive retry reinstates the Credit navigation marker requirement after OAuth',async()=>{
 const f=fixture();f.host.interactive=true;f.host.navTarget='https://credit.linux.do/';f.host.onNavTargetChanged();f.events.onPageBegin();
 f.host.interactive=false;f.error();f.page.retry();f.document('https://credit.linux.do/');await f.end();assert.equal(f.ready(),0);assert.equal(f.bridge.canFetch(),false);
 f.document(f.loads.at(-1));await f.end();assert.equal(f.ready(),1);
});
