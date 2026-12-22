import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
const root=new URL('../../entry/src/main/ets/',import.meta.url),dz='https://www.52pojie.cn';
const url=dz+'/home.php?mod=space&do=pm';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(explicit=false) {
 const file=new URL('views/pages/SiteAccountPage.ets',root);
 assert.ok(existsSync(file),'native account screen must execute the lifecycle');
 const source=readFileSync(file,'utf8'), timers=new Map(), loads=[],pending=[];let current='about:blank',id=0,visible=true;
 const context=vm.createContext({setTimeout:fn=>{timers.set(++id,fn);return id;},clearTimeout:id=>timers.delete(id),
  createSiteAccountPageScript:()=>'',WebSessionManager:{configureCookieAccess(){},applyUserAgent(){}},
  webview:{WebviewController:class{}},Scroller:class{scrollTo(){}}});
 for(const file of ['SiteUrl','ForumProvider','nexus/NexusSitePolicy','discuz/DiscuzSitePolicy','reader/SiteAccountStore','reader/SiteAccountPagePolicy','reader/SiteAccountPageSession'])
  vm.runInContext(stripTypeScriptTypes(readFileSync(new URL('services/site/'+file+'.ets',root),'utf8').replace(/^import .*;\s*$/gm,'').replace(/^export /gm,''),{mode:'transform'}),context);
 const methods=source.slice(source.indexOf('  private start('),source.lastIndexOf('}'));
 const Page=vm.runInContext(stripTypeScriptTypes('class Page {'+methods+'};Page',{mode:'transform'}),context);
 const Store=vm.runInContext('SiteAccountStore',context),Session=vm.runInContext('SiteAccountPageSession',context);
 const login=uid=>Store.update(dz,JSON.stringify({state:'signedIn',name:'合成',uid}),Store.revision(dz));login('901');
 const page=Object.assign(new Page(),{baseUrl:dz,siteName:'合成站点',route:{kind:'messages',url,explicit},active:true,
  attached:true,started:false,session:new Session(dz),phase:'idle',document:undefined,target:'',timer:-1,serial:0,loadingToken:-1,
  navigationPending:false,canReadAccount:()=>visible,controller:{loadUrl:u=>{loads.push(u);current=u},getUrl:()=>current,
    stop(){},runJavaScript:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))},scroller:{scrollTo(){}},
  onOpenAccountSection(){},onOpenPage(){},onOpenWeb(){},onOpenAccountPage(){}});
 return {page,Store,loads,timers,pending,login,hide:()=>{visible=false}};
}
const payload=()=>JSON.stringify({kind:'messages',state:'ready',url,title:'消息',meta:'',fields:[],blocks:[],items:[],pages:[],provider:'discuz',accountUid:'901',sessionRevision:1});
const request=(u=url,method='GET',main=true)=>({data:{getRequestUrl:()=>u,getRequestMethod:()=>method,isMainFrame:()=>main,isRedirect:()=>false}});
test('hidden screens and passive explicit routes never load message GET; click starts exactly one request',()=>{
 const s=fixture();s.page.start(false);assert.equal(s.loads.length,0);assert.equal(s.page.phase,'continue');
 s.hide();s.page.start(true);assert.equal(s.loads.length,0);
 const t=fixture();t.page.start(true);assert.deepEqual(t.loads,[url]);
 assert.equal(t.page.interceptNavigation(request()),false);
 assert.equal(t.page.interceptNavigation(request()),true,'same-document auto refresh is not a second consent');
 assert.equal(t.page.interceptNavigation(request(url,'POST')),true);
 assert.equal(t.page.interceptNavigation(request(dz+'/home.php?mod=spacecp&ac=pm')),true);
});
test('login return never automatically reloads explicit pages and loading failures never retry',()=>{
 const s=fixture(true);s.page.start(true);s.page.loginReturned();assert.equal(s.loads.length,1);assert.equal(s.page.phase,'continue');
 s.page.start(true);for(const fn of [...s.timers.values()])fn();assert.equal(s.loads.length,2);assert.equal(s.page.phase,'error');
 s.page.documentReady(url);assert.equal(s.pending.length,0);
});
test('identity changes clear sensitive visible data and invalidate in-flight extraction without request',async()=>{
 const s=fixture(true);s.page.start(true);s.page.documentReady(url);assert.equal(s.pending.length,1);
 s.login('902');s.page.accountChanged();s.pending[0].resolve(payload());await settle();
 assert.equal(s.page.document,undefined);assert.equal(s.loads.length,1);assert.equal(s.page.phase,'continue');
});
test('page completion accepts one current result while hidden or stale completions cannot display private messages',async()=>{
 const s=fixture(true);s.page.start(true);s.page.documentReady(url);s.pending[0].resolve(payload());await settle();
 assert.equal(s.page.phase,'ready');assert.equal(s.page.document.title,'消息');assert.equal(s.timers.size,0);
 s.page.documentReady(url);assert.equal(s.pending.length,1);
 const t=fixture(true);t.page.start(true);t.page.documentReady(url);t.hide();t.pending[0].resolve(payload());await settle();assert.equal(t.page.document,undefined);
});
test('login-return passive profile reloads but unknown UID only offers login',()=>{
 const s=fixture();s.page.route={kind:'profile',url:dz+'/home.php?mod=space&uid=901&do=profile',explicit:false};
 s.page.start(false);assert.equal(s.loads.length,1);s.page.loginReturned();assert.equal(s.loads.length,2);
 const t=fixture();t.Store.reset(dz);t.page.start(true);assert.equal(t.loads.length,0);assert.equal(t.page.phase,'login');
});

test('library account sections require confirmed UID and navigate separately from local saved/history',()=>{
 const context=vm.createContext({promptToast(){}});
 for(const file of ['SiteUrl','ForumProvider','reader/SiteAccountPagePolicy'])
  vm.runInContext(stripTypeScriptTypes(readFileSync(new URL('services/site/'+file+'.ets',root),'utf8').replace(/^import .*;\s*$/gm,'').replace(/^export /gm,''),{mode:'transform'}),context);
 const source=readFileSync(new URL('views/pages/SiteLibraryPage.ets',root),'utf8');
 const methods=source.slice(source.indexOf('  private context()'),source.lastIndexOf('}'));
 const Page=vm.runInContext(stripTypeScriptTypes('class Page {'+methods+'};Page',{mode:'transform'}),context);
 let logins=0;
 const routes=[],page=Object.assign(new Page(),{baseUrl:dz,account:{state:'signedIn',name:'合成',uid:'901',profileUrl:dz+'/home.php?mod=space&uid=901&do=profile'},active:true,onOpenAccount:()=>logins++,onOpenAccountSection:r=>routes.push(r)});
 assert.equal(typeof page.accountRoute,'function','library must expose confirmed-account sections');
 assert.equal(page.accountRoute('profile').url,dz+'/home.php?mod=space&uid=901&do=profile');
 page.openAccountSection('messages');assert.deepEqual(JSON.parse(JSON.stringify(routes[0])),{kind:'messages',url,explicit:true});
 page.account={state:'signedIn',name:'旧名'};assert.equal(page.accountRoute('profile'),undefined);assert.equal(page.accountRoute('messages'),undefined);
 page.openAccountSection('profile');page.openAccountSection('messages');assert.equal(logins,2,'guest account section clicks must reach login');assert.equal(routes.length,1,'no private account route is invented without UID');
 page.baseUrl='https://www.tangpt.top';page.account={state:'signedIn',name:'合成',uid:'901'};
 assert.equal(page.accountRoute('favorites').url,'https://www.tangpt.top/torrents.php?inclbookmarked=1&allsec=1&incldead=0');
 assert.equal(page.accountRoute('notifications'),undefined);assert.equal(page.accountRoute('topics'),undefined);
});

test('hidden account Web resources cannot issue background endpoints, scripts or write requests',()=>{
 const s=fixture(true);s.page.start(true);
 assert.equal(typeof s.page.allowsResource,'function');
 const req=(u,method='GET',main=false)=>({getRequestUrl:()=>u,getRequestMethod:()=>method,isMainFrame:()=>main});
 assert.equal(s.page.allowsResource(req(url,'GET',true)),true);
 assert.equal(s.page.allowsResource(req(dz+'/static/style.css?ver=1')),true);
 for(const u of [url,dz+'/home.php?mod=space&do=notice',dz+'/home.php?mod=spacecp&ac=pm&op=delete',dz+'/static/auto.js','https://evil.test/auto.js'])
  assert.equal(s.page.allowsResource(req(u)),false,u);
 assert.equal(s.page.allowsResource(req(dz+'/static/style.css','POST')),false);
 s.hide();assert.equal(s.page.allowsResource(req(url,'GET',true)),false);
});
test('tapping a displayed message image opens only the current document image set',()=>{
 const s=fixture(true);let opened;
 s.page.onOpenImages=(urls,index)=>{opened={urls,index}};
 s.page.document={blocks:[{type:'image',text:'图一',url:'https://images.example.org/one.png'},{type:'image',text:'图二',url:'https://images.example.org/two.png'}]};
 assert.equal(typeof s.page.openImage,'function');s.page.openImage('https://images.example.org/two.png');
 assert.deepEqual(JSON.parse(JSON.stringify(opened)),{urls:['https://images.example.org/one.png','https://images.example.org/two.png'],index:1});
 opened=undefined;s.page.openImage('https://evil.test/unknown.png');assert.equal(opened,undefined);
});
