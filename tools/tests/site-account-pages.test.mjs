import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
const root = new URL('../../entry/src/main/ets/services/site/', import.meta.url);
const tang = 'https://www.tangpt.top';
const dz = 'https://www.52pojie.cn';
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function runtime() {
 const context = vm.createContext({});
 for (const file of ['SiteUrl','ForumProvider','nexus/NexusSitePolicy','discuz/DiscuzSitePolicy','reader/SiteAccountStore','reader/SiteAccountPagePolicy','reader/SiteAccountPageSession','reader/SiteAccountScript','reader/SiteAccountPageScript']) {
  const path = new URL(file+'.ets',root); if (!existsSync(path)) continue;
  const src=readFileSync(path,'utf8').replace(/^import .*;\s*$/gm,'').replace(/^export /gm,'');
  vm.runInContext(stripTypeScriptTypes(src,{mode:'transform'}),context);
 }
 return { context, policy:vm.runInContext('typeof SiteAccountPagePolicy === "undefined" ? undefined : SiteAccountPagePolicy',context) };
}
test('account route policy distinguishes explicit GET side effects from passive pages',()=>{
 const {policy}=runtime(); assert.ok(policy,'account routes need an executable policy');
 for (const [url,kind,interaction] of [
  [tang+'/userdetails.php?id=901','profile','passive'],[tang+'/messages.php','messages','passive'],
  [tang+'/messages.php?action=viewmessage&id=903','message','explicit'],
  [tang+'/torrents.php?inclbookmarked=1&allsec=1&incldead=0','favorites','passive'],
  [dz+'/home.php?mod=space&do=notice&isread=1&page=2','notifications','explicit'],
  [dz+'/home.php?mod=space&do=pm&filter=newpm','messages','explicit'],
  [dz+'/home.php?mod=space&do=pm&subop=view&touid=902#last','message','explicit'],
  [dz+'/home.php?mod=space&do=pm&subop=view&plid=910&type=1','message','explicit'],
  [dz+'/home.php?mod=space&do=pm&subop=viewg&pmid=911','message','explicit'],
  [dz+'/home.php?mod=space&do=favorite&type=thread','favorites','passive']
 ]) assert.deepEqual(plain(policy.classify(url)),{kind,interaction},url);
});
test('account routes reject mutations, ambiguous queries and identity URL attacks',()=>{
 const {policy}=runtime(); assert.ok(policy);
 for(const url of [tang+'/messages.php?action=deletemessage&id=1',tang+'/messages.php?action=moveordel',
  tang+'/messages.php?action=viewmessage&id=1&id=2',tang+'/messages.php?action=viewmessage&id=0',
  tang+'/messages.php?box=20',tang+'/messages.php?token=secret',tang+'/torrents.php?allsec=1',
  dz+'/home.php?mod=spacecp&ac=pm',dz+'/home.php?mod=space&do=notice&ignore=all',
  dz+'/home.php?mod=space&do=pm&subop=view&touid=7&plid=8',dz+'/home.php?mod=space&do=pm&page=0',
  dz+'/home.php?mod=space&do=pm&subop=view&touid=7&daterange=1',dz+'/home.php?mod=space&do=notice&type=guess',
  'https://www.52pojie.cn@evil.test/home.php?mod=space&do=pm',dz+':444/home.php?mod=space&do=pm',
  dz+'/home.php?mod=space&do=pm&%70age=2&page=3',dz+'/home.php?mod=space&do=pm&bad=%ZZ'])
  assert.equal(policy.classify(url),undefined,url);
});
test('pagination stays in its mailbox, filter and account and never synthesizes page links',()=>{
 const {policy}=runtime(); assert.ok(policy);
 assert.equal(policy.samePageFamily(tang+'/messages.php?box=-1',tang+'/messages.php?box=-1&page=0'),true);
 assert.equal(policy.samePageFamily(tang+'/messages.php?box=-1',tang+'/messages.php?box=1&page=1'),false);
 assert.equal(policy.samePageFamily(dz+'/home.php?mod=space&do=pm&filter=newpm',dz+'/home.php?mod=space&do=pm&page=2'),false);
});

test('pinned Discuz profile and own activity routes distinguish topics from replies',()=>{
 const {policy}=runtime();
 assert.deepEqual(plain(policy.classify(dz+'/home.php?mod=space&uid=901&do=profile')),{kind:'profile',interaction:'passive'});
 for(const [type,kind] of [['thread','topics'],['reply','replies']]) assert.deepEqual(plain(policy.classify(dz+`/home.php?mod=space&uid=901&do=thread&view=me&type=${type}&from=space`)),{kind,interaction:'passive'});
 assert.equal(policy.classify(dz+'/home.php?mod=space&do=thread&view=all&delthread=1'),undefined);
});
function extract(html,url,kind,uid='901',revision=1) {
 const {context}=runtime();
 const factory=vm.runInContext('typeof createSiteAccountPageScript === "undefined" ? undefined : createSiteAccountPageScript',context);
 assert.ok(factory,'account DOM needs the production extractor');
 const {document}=parseHTML('<html><head><title>合成账号页面</title></head><body>'+html+'</body></html>');
 Object.defineProperty(document,'cookie',{get(){throw Error('cookie must not be read')}});
 for(const input of document.querySelectorAll('input,textarea,select')) Object.defineProperty(input,'value',{get(){throw Error('form value must not be read')}});
 return JSON.parse(vm.runInNewContext(factory(kind,uid,revision),{document,location:new URL(url),URL,
  getComputedStyle:n=>({display:/display\s*:\s*none/.test(n.getAttribute('style')||'')?'none':'block',visibility:n.hidden || n.isConnected && n.classList.contains('stylesheet-hidden')?'hidden':'visible'}),
  fetch(){throw Error('extractor must be DOM-only')}}));
}
function pageFixture(name) { return readFileSync(new URL('fixtures/account/'+name+'.html',import.meta.url),'utf8'); }
test('Nexus message list reads rows inside mutation form while omitting hidden auth fields',()=>{
 const d=extract(pageFixture('nexus-messages'),tang+'/messages.php','messages');
 assert.equal(d.state,'ready'); assert.equal(d.accountUid,'901');
 assert.deepEqual(d.items.map(x=>[x.id,x.title,x.url,x.hasUnread]),[['903','合成消息',tang+'/messages.php?action=viewmessage&id=903',true]]);
 assert.equal(d.pages[0].url,tang+'/messages.php?page=1'); assert.doesNotMatch(JSON.stringify(d),/PRIVATE|删除|javascript:/);
});
test('Nexus message detail identifies its local table and keeps complete body instead of a summary',()=>{
 const d=extract(pageFixture('nexus-message'),tang+'/messages.php?action=viewmessage&id=903','message');
 assert.equal(d.state,'ready'); assert.equal(d.title,'合成完整消息'); assert.equal(d.items.length,0);
 const text=d.blocks.map(b=>b.text).join(' '); assert.match(text,/正文开始/); assert.match(text,/正文最后/); assert.ok(text.length>700);
 assert.doesNotMatch(JSON.stringify(d),/PRIVATE|干扰广告|删除操作/);
});
test('profile parser uses field whitelist and ignores nested address, email and admin fields',()=>{
 for(const [fixture,url] of [['nexus-profile',tang+'/userdetails.php?id=901'],['discuz-profile',dz+'/home.php?mod=space&uid=901&do=profile']]) {
  const d=extract(pageFixture(fixture),url,'profile'); assert.equal(d.state,'ready');
  assert.deepEqual(d.fields,[{label:'注册时间',value:'2026-01-01'},{label:'等级',value:'合成等级'}]);
  assert.doesNotMatch(JSON.stringify(d),/PRIVATE|192\.0|@example/);
 }
});
test('Discuz notification, PM and favorite IDs retain their distinct meanings and destinations',()=>{
 for(const [fixture,path,kind,id,target] of [
  ['discuz-notifications','do=notice','notifications','904','reader'],
  ['discuz-messages','do=pm','messages','910','account'],
  ['discuz-favorites','do=favorite&type=thread','favorites','920','reader']]) {
  const d=extract(pageFixture(fixture),dz+'/home.php?mod=space&'+path,kind);
  assert.equal(d.state,'ready',fixture); assert.equal(d.items[0].id,id); assert.equal(d.items[0].target,target);
  assert.doesNotMatch(JSON.stringify(d),/PRIVATE|spacecp|删除操作/);
 }
});
test('Discuz conversation keeps full message and history pagination without assuming page one',()=>{
 const d=extract(pageFixture('discuz-message'),dz+'/home.php?mod=space&do=pm&subop=view&touid=902#last','message');
 assert.equal(d.state,'ready'); assert.match(d.blocks.map(b=>b.text).join(' '),/完整对话正文/);
 assert.equal(d.pages[0].url,dz+'/home.php?mod=space&do=pm&subop=view&touid=902&page=2#last');
 assert.doesNotMatch(JSON.stringify(d),/PRIVATE|删除操作/);
});
test('supported empty, login and forbidden pages are distinct from unknown templates and mismatched identities',()=>{
 const header=pageFixture('discuz-favorites').split('<form')[0];
 assert.equal(extract(pageFixture('discuz-favorites-empty'),dz+'/home.php?mod=space&do=favorite&type=thread','favorites').state,'empty');
 assert.equal(extract(header+'<div id="ct">布局已改变</div>',dz+'/home.php?mod=space&do=favorite&type=thread','favorites').state,'unsupported');
 assert.equal(extract('<form><input name="username"><input type="password"></form>',dz+'/home.php?mod=space&do=pm','messages').state,'login');
 assert.equal(extract(header+'<div id="messagetext">没有权限访问</div>',dz+'/home.php?mod=space&do=pm','messages').state,'forbidden');
 assert.equal(extract(pageFixture('discuz-messages'),dz+'/home.php?mod=space&do=pm','messages','999').state,'unsupported');
});
test('account activity and Nexus server favorites expose only safe native content links',()=>{
 for(const [fixture,url,kind] of [['discuz-topics',dz+'/home.php?mod=space&uid=901&do=thread&view=me&type=thread','topics'],['discuz-replies',dz+'/home.php?mod=space&uid=901&do=thread&view=me&type=reply','replies'],['nexus-favorites',tang+'/torrents.php?inclbookmarked=1&allsec=1&incldead=0','favorites']]) {
  const d=extract(pageFixture(fixture),url,kind); assert.equal(d.state,'ready',fixture); assert.equal(d.items.length,1); assert.equal(d.items[0].target,'reader');
 }
});

function sessionFixture(base=tang) {
 const {context}=runtime();const Store=vm.runInContext('SiteAccountStore',context);
 const Session=vm.runInContext('typeof SiteAccountPageSession === "undefined" ? undefined : SiteAccountPageSession',context);
 assert.ok(Session,'session must enforce account route lifecycle');
 const login=uid=>Store.update(base,JSON.stringify({state:'signedIn',name:'合成账号',uid}),Store.revision(base));login('901');
 return {store:Store,session:new Session(base),login};
}
function documentFor(url=tang+'/messages.php',kind='messages',provider='tangpt') {
 return {kind,state:'ready',url,title:'合成页面',meta:'',fields:[],blocks:[],items:[],pages:[],provider,accountUid:'901',sessionRevision:1};
}
test('session refuses passive explicit routes, invalid identities and cross-provider account access',()=>{
 const {session}=sessionFixture(dz);
 const url=dz+'/home.php?mod=space&do=pm';
 assert.equal(session.begin({kind:'messages',url,explicit:false}),undefined);
 assert.equal(typeof session.begin({kind:'messages',url,explicit:true}),'number');
 assert.equal(session.begin({kind:'messages',url:tang+'/messages.php',explicit:true}),undefined);
 assert.equal(session.begin({kind:'profile',url:dz+'/home.php?mod=space&uid=999&do=profile',explicit:true}),undefined);
});
test('session discards stale documents, account changes and hidden/disposed callbacks',()=>{
 for(const invalidate of [s=>s.session.invalidate(),s=>s.login('902'),s=>s.store.reset(tang),s=>s.session.dispose()]) {
  const s=sessionFixture();const url=tang+'/messages.php';const token=s.session.begin({kind:'messages',url,explicit:false});
  invalidate(s);assert.equal(s.session.accept(JSON.stringify(documentFor()),token,url),undefined);
 }
 const s=sessionFixture(); const url=tang+'/messages.php';
 const old=s.session.begin({kind:'messages',url,explicit:false});const current=s.session.begin({kind:'messages',url,explicit:false});
 assert.equal(s.session.accept(JSON.stringify(documentFor()),old,url),undefined);
 assert.equal(s.session.accept(JSON.stringify(documentFor()),current,url).state,'ready');
});
test('session validates document stamps and bounded content while projecting only safe fields',()=>{
 const {session}=sessionFixture();const url=tang+'/messages.php';const token=session.begin({kind:'messages',url,explicit:false});
 for(const mutate of [d=>{d.accountUid='902'},d=>{d.provider='discuz'},d=>{d.sessionRevision=9},d=>{d.url=tang+'/messages.php?page=1'},
  d=>{d.kind='message'},d=>{d.title='x'.repeat(241)},d=>{d.items=Array(201).fill({})},d=>{d.fields=[{label:'Email',value:'secret'}]},
  d=>{d.blocks=[{type:'text',text:'x'.repeat(200001),url:''}]},d=>{d.pages=[{title:'删除',url:tang+'/messages.php?action=deletemessage&id=7'}]},
  d=>{d.items=[{id:'7',title:'unsafe',summary:'',url:tang+'/logout.php',meta:'',hasUnread:false,target:'web'}]},
  d=>{d.blocks=[{type:'link',text:'unsafe',url:'javascript:alert(1)'}]}]) {
  const d=documentFor();mutate(d);assert.equal(session.accept(JSON.stringify(d),token,url),undefined);
 }
 const d=documentFor();d.authToken='PRIVATE';d.items=[{id:'903',title:'合成',summary:'',url:tang+'/messages.php?action=viewmessage&id=903',meta:'',hasUnread:true,target:'account',auth:'PRIVATE'}];
 const accepted=session.accept(JSON.stringify(d),token,url);assert.equal(accepted.items[0].title,'合成');assert.doesNotMatch(JSON.stringify(accepted),/PRIVATE|authToken/);
});
test('pagination may only load a safe link extracted from the currently accepted document',()=>{
 const {session}=sessionFixture();const url=tang+'/messages.php';let token=session.begin({kind:'messages',url,explicit:false});
 const d=documentFor();d.pages=[{title:'下页',url:tang+'/messages.php?page=1'}];assert.ok(session.accept(JSON.stringify(d),token,url));
 assert.equal(session.page(tang+'/messages.php?page=8'),undefined);
 assert.deepEqual(plain(session.page(tang+'/messages.php?page=1')),{kind:'messages',url:tang+'/messages.php?page=1',explicit:true});
 session.invalidate(); assert.equal(session.page(tang+'/messages.php?page=1'),undefined);
});
test('unknown is never converted to empty and message body cannot be replaced by summary items',()=>{
 const {session}=sessionFixture();const url=tang+'/messages.php?action=viewmessage&id=903';const token=session.begin({kind:'message',url,explicit:true});
 const d=documentFor(url,'message'); d.items=[{id:'903',title:'摘要',summary:'摘要',url,meta:'',hasUnread:false,target:'account'}];
 assert.equal(session.accept(JSON.stringify(d),token,url),undefined);
 d.items=[];d.state='unsupported';d.blocks=[{type:'text',text:'PRIVATE',url:''}];
 assert.equal(session.accept(JSON.stringify(d),token,url).blocks.length,0);
});

test('Nexus upstream pager defaults retain inbox identity and real empty message text stays distinct from unknown',()=>{
 const fixture=pageFixture('nexus-messages').replace('messages.php?page=1','?action=viewmailbox&box=1&page=1');
 const d=extract(fixture,tang+'/messages.php','messages');
 assert.equal(d.pages.length,1);assert.equal(d.pages[0].url,tang+'/messages.php?action=viewmailbox&box=1&page=1');
 const header=pageFixture('nexus-messages').split('<h1>')[0];
 assert.equal(extract(header+'<table><tr><td class="colhead">搜索消息</td></tr></table><p align="center">No messages</p>',tang+'/messages.php','messages').state,'empty');
});
test('private message rich text keeps safe body links and formatting, excludes mutation hrefs',()=>{
 const fixture=pageFixture('nexus-message').replace('<p>正文开始','<blockquote>合成引用</blockquote><pre>合成代码</pre><p><a href="details.php?id=955">安全内容</a></p><p>正文开始');
 const d=extract(fixture,tang+'/messages.php?action=viewmessage&id=903','message');
 assert.ok(d.blocks.some(b=>b.type==='quote'&&b.text==='合成引用'));
 assert.ok(d.blocks.some(b=>b.type==='code'&&b.text==='合成代码'));
 assert.ok(d.blocks.some(b=>b.type==='link'&&b.url===tang+'/details.php?id=955'));
 assert.doesNotMatch(JSON.stringify(d),/deletemessage/);
});
test('parser rejects oversized bodies, hidden header identity and invalid session page numbers',()=>{
 const f=pageFixture('nexus-message').replace('正文开始','X'.repeat(200001));
 assert.equal(extract(f,tang+'/messages.php?action=viewmessage&id=903','message').state,'unsupported');
 const hidden=pageFixture('discuz-message').replace('id="um"','id="um" hidden');
 assert.equal(extract(hidden,dz+'/home.php?mod=space&do=pm&subop=view&touid=902','message').state,'unsupported');
 const {policy}=runtime(); assert.equal(policy.classify(dz+'/home.php?mod=space&do=pm&page='),undefined);
});

test('message body preserves public images and external links while showing unavailable images without sensitive URLs',()=>{
 const body='<p>图前<img src="https://images.example.org/photo.png" alt="合成插图" width="640" height="480">图后</p>'+
 '<a href="https://docs.example.org/article">外部资料</a><img src="image.php?token=PRIVATE_TOKEN" alt="受限插图">'+
 '<img hidden src="https://images.example.org/hidden.png" alt="PRIVATE_HIDDEN">';
 const d=extract(pageFixture('nexus-message').replace('<p>正文开始',body+'<p>正文开始'),tang+'/messages.php?action=viewmessage&id=903','message');
 assert.deepEqual(d.blocks.find(b=>b.type==='image'),{type:'image',text:'合成插图',url:'https://images.example.org/photo.png',width:640,height:480});
 assert.ok(d.blocks.some(b=>b.type==='webLink'&&b.url==='https://docs.example.org/article'&&b.text==='外部资料'));
 assert.ok(d.blocks.some(b=>b.type==='text'&&/图片暂无法显示/.test(b.text)));assert.doesNotMatch(JSON.stringify(d),/PRIVATE|image\.php/);
 const {session}=sessionFixture();const url=tang+'/messages.php?action=viewmessage&id=903';const token=session.begin({kind:'message',url,explicit:true});
 assert.ok(session.accept(JSON.stringify(d),token,url));
 d.blocks.find(b=>b.type==='image').url='https://images.example.org/photo.png?token=PRIVATE';assert.equal(session.accept(JSON.stringify(d),token,url),undefined);
});

test('own-account pagination can add the confirmed UID but never switch it',()=>{
 const base=dz+'/home.php?mod=space&do=favorite&type=thread';
 const html=pageFixture('discuz-favorites')+'<div class="pg"><a href="home.php?mod=space&uid=901&do=favorite&type=thread&from=&page=2">下一页</a><a href="home.php?mod=space&uid=999&do=favorite&type=thread&page=2">别人</a></div>';
 const d=extract(html,base,'favorites');assert.equal(d.pages.length,1);
 const {session}=sessionFixture(dz);const token=session.begin({kind:'favorites',url:base,explicit:false});assert.ok(session.accept(JSON.stringify(d),token,base));
 assert.equal(session.page(d.pages[0].url).kind,'favorites');
});
test('Discuz profile whitelisted user-group value retains its displayed text without retaining action URL',()=>{
 const html=pageFixture('discuz-profile').replace('合成等级','<a href="home.php?mod=spacecp&ac=usergroup&gid=10">合成等级</a>');
 const d=extract(html,dz+'/home.php?mod=space&uid=901&do=profile','profile');
 assert.equal(d.fields[1].value,'合成等级');assert.doesNotMatch(JSON.stringify(d),/spacecp/);
});

test('conversation extraction honors stylesheet-hidden descendants in the connected live DOM',()=>{
 const html=pageFixture('discuz-message').replace('完整对话正文','完整对话正文<span class="stylesheet-hidden">PRIVATE_CSS_SECRET</span>');
 const d=extract(html,dz+'/home.php?mod=space&do=pm&subop=view&touid=902','message');
 assert.equal(d.state,'ready');assert.doesNotMatch(JSON.stringify(d),/PRIVATE_CSS_SECRET/);
});

test('review fix: source-shaped activity default pagers work both directions without widening activity filters',()=>{
 const {policy}=runtime();
 for(const [type,kind] of [['thread','topics'],['reply','replies']]) {
  const base=dz+`/home.php?mod=space&uid=901&do=thread&view=me&type=${type}&from=space`;
  const next=base.replace('&from=space','&order=dateline&from=space')+'&page=2';
  assert.deepEqual(plain(policy.classify(next)),{kind,interaction:'passive'});
  for(const current of [base,next]) {
   const html=pageFixture('discuz-activity-default-pager').replaceAll('type=thread','type='+type);
   const d=extract(html,current,kind);assert.equal(d.state,'ready');assert.equal(d.pages.length,2);
   const {session}=sessionFixture(dz);const token=session.begin({kind,url:current,explicit:false});
   assert.ok(session.accept(JSON.stringify(d),token,current));
   assert.equal(session.page(current===base?next:next.replace('page=2','page=1')).kind,kind);
  }
  for(const query of ['order=hot','filter=common','fuid=902','searchkey=anything','fid=2'])
   assert.equal(policy.classify(base+'&'+query),undefined,query);
 }
});
test('review fix: base notice defaults paginate without removing the explicit read-effect gate',()=>{
 const base=dz+'/home.php?mod=space&do=notice';
 const next=base+'&view=all&type=&isread=1&page=2';const previous=next.replace('page=2','page=1');
 const {policy}=runtime();assert.deepEqual(plain(policy.classify(next)),{kind:'notifications',interaction:'explicit'});
 for(const current of [base,next]) {
  const d=extract(pageFixture('discuz-notice-default-pager'),current,'notifications');assert.equal(d.state,'ready');assert.equal(d.pages.length,2);
  const {session}=sessionFixture(dz);assert.equal(session.begin({kind:'notifications',url:current,explicit:false}),undefined);
  const token=session.begin({kind:'notifications',url:current,explicit:true});assert.ok(session.accept(JSON.stringify(d),token,current));
  assert.deepEqual(plain(session.page(current===base?next:previous)),{kind:'notifications',url:current===base?next:previous,explicit:true});
 }
 for(const query of ['view=mypost','type=system','type=friend','view=all&type=thread','isread=0','ignore=all','view=all&view=all'])
  assert.equal(policy.classify(base+'&'+query),undefined,query);
});

// Break caught: a generic sidebar empty marker must not turn an unknown account template into empty data.
test('review fix: unrelated sidebar empty text cannot recognize any Discuz account page kind',()=>{
 const cases=[['profile','uid=901&do=profile'],['topics','do=thread&view=me&type=thread'],
  ['replies','do=thread&view=me&type=reply'],['notifications','do=notice'],['messages','do=pm'],
  ['message','do=pm&subop=view&touid=902'],['favorites','do=favorite&type=thread']];
 assert.deepEqual(cases.map(([kind,path])=>[kind,extract(pageFixture('discuz-unknown-sidebar-empty'),dz+'/home.php?mod=space&'+path,kind).state]),
  [['profile','unsupported'],['topics','unsupported'],['replies','unsupported'],['notifications','unsupported'],
   ['messages','unsupported'],['message','unsupported'],['favorites','unsupported']]);
});
// Break caught: empty text must match the requested page kind and its pinned content container.
test('review fix: Discuz empty states require the pinned page-specific content and semantics',()=>{
 for(const [fixture,path,kind,emptyText] of [
  ['discuz-favorites-empty','do=favorite&type=thread','favorites','您还没有添加任何收藏'],
  ['discuz-messages-empty','do=pm','messages','当前没有相应的短消息'],
  ['discuz-messages-empty','do=pm&subop=view&touid=902','message','当前没有相应的短消息'],
  ['discuz-notifications-empty','do=notice','notifications','暂时没有提醒内容'],
  ['discuz-activity-empty','do=thread&view=me&type=thread','topics','还没有相关的帖子'],
  ['discuz-activity-empty','do=thread&view=me&type=reply','replies','还没有相关的帖子']]) {
  const html=pageFixture(fixture),url=dz+'/home.php?mod=space&'+path;
  const d=extract(html,url,kind);assert.equal(d.state,'empty',kind);assert.equal(d.meta,emptyText);
  assert.equal(extract(html.replace(emptyText,'暂无好友'),url,kind).state,'unsupported',kind+' unrelated semantics');
  assert.equal(extract(html.replace('class="mn"','class="appl"'),url,kind).state,'unsupported',kind+' sidebar context');
  assert.equal(extract(html.replace('class="emp','hidden class="emp'),url,kind).state,'unsupported',kind+' hidden marker');
 }
});


test('selfcheck: Nexus bookmark pagination accepts only the published default spstate zero', () => {
  const base=tang+'/torrents.php?inclbookmarked=1&allsec=1&incldead=0';
  const next=tang+'/torrents.php?allsec=1&inclbookmarked=1&incldead=0&spstate=0&page=1';
  const previous=tang+'/torrents.php?allsec=1&inclbookmarked=1&incldead=0&spstate=0&page=0';
  const {policy}=runtime();
  assert.deepEqual(plain(policy.classify(next)),{kind:'favorites',interaction:'passive'});
  assert.equal(policy.samePageFamily(base,next),true);
  assert.equal(policy.samePageFamily(next,base),true);
  const html=pageFixture('nexus-favorites')+'<p align="center" class="nexus-pagination"><a href="'+previous+'">上一页</a><a href="'+next+'">下一页</a></p>';
  for(const current of [base,next]) {
    const d=extract(html,current,'favorites');
    assert.equal(d.state,'ready');
    assert.deepEqual(d.pages.map(p=>p.url),[previous,next]);
    const {session}=sessionFixture();
    const token=session.begin({kind:'favorites',url:current,explicit:false});
    assert.ok(session.accept(JSON.stringify(d),token,current));
    assert.equal(session.page(current===base?next:previous).kind,'favorites');
  }
  for(const suffix of ['&spstate=1','&spstate=00','&spstate=','&spstate=0&spstate=0','&spstate=0&%73pstate=0','&spstate=0&delete=1','&spstate=0&sort=7']) {
    const unsafe=base+suffix+'&page=1';
    assert.equal(policy.classify(unsafe),undefined,unsafe);
    const d=extract(pageFixture('nexus-favorites')+'<p class="nexus-pagination"><a href="'+unsafe+'">不应打开</a></p>',base,'favorites');
    assert.equal(d.pages.length,0,unsafe);
  }
});


function messageWithBody(body, provider='tangpt') {
  if(provider==='tangpt') return {
    html:pageFixture('nexus-message').replace(/<p>正文开始[\s\S]*?正文最后<\/p>/,body),
    url:tang+'/messages.php?action=viewmessage&id=903'
  };
  return {html:pageFixture('discuz-message').replace('完整对话正文',body),url:dz+'/home.php?mod=space&do=pm&subop=view&touid=902#last'};
}

test('selfcheck: message body links retain complete text for both providers', () => {
  const label='正文链接'.repeat(150)+'结束标记';
  for(const provider of ['tangpt','discuz']) {
    const f=messageWithBody('<a href="https://docs.example.org/article">'+label+'</a>',provider);
    const d=extract(f.html,f.url,'message');
    assert.equal(d.state,'ready');
    assert.equal(d.blocks.find(b=>b.type==='webLink').text,label);
    const {session}=sessionFixture(provider==='tangpt'?tang:dz);
    const token=session.begin({kind:'message',url:f.url,explicit:true});
    assert.ok(session.accept(JSON.stringify(d),token,f.url));
  }
});

test('selfcheck: unsupported body hrefs retain visible text without activating URLs or leaking controls', () => {
  const body='<p>之前<a href="download.php?id=42">下载说明<span hidden>PRIVATE_HIDDEN</span><input value="PRIVATE_INPUT"><button>PRIVATE_BUTTON</button><script>PRIVATE_SCRIPT</script></a>之后</p>'+
    '<a href="javascript:alert(1)">普通可见说明</a><a href="https://docs.example.org/?token=PRIVATE_TOKEN">只读文字</a>'+
    '<blockquote><a href="unknown.php">引用内容</a></blockquote><pre><a href="unknown.php">代码内容</a></pre>';
  const f=messageWithBody(body),d=extract(f.html,f.url,'message');
  const text=d.blocks.map(b=>b.text).join(' ');
  for(const expected of ['之前下载说明之后','普通可见说明','只读文字','引用内容','代码内容']) assert.ok(text.includes(expected),expected);
  assert.equal(d.blocks.filter(b=>['link','webLink'].includes(b.type)).length,0);
  assert.doesNotMatch(JSON.stringify(d),/PRIVATE|javascript:|download\.php|unknown\.php/);
});

test('selfcheck: linked images appear once and forbidden descendants never become body images', () => {
  const body='<a href="https://docs.example.org/article">有效链接<img src="https://images.example.org/one.png"><button><img src="https://images.example.org/PRIVATE_button.png"></button></a>'+
    '<a href="unknown.php">无法打开的链接<img src="https://images.example.org/two.png"><img hidden src="https://images.example.org/PRIVATE_hidden.png"></a>';
  const f=messageWithBody(body),d=extract(f.html,f.url,'message');
  assert.equal(d.state,'ready');
  assert.deepEqual(d.blocks.filter(b=>b.type==='image').map(b=>b.url),['https://images.example.org/one.png','https://images.example.org/two.png']);
  assert.ok(d.blocks.some(b=>b.type==='webLink'&&b.text==='有效链接'));
  assert.ok(d.blocks.some(b=>b.type==='text'&&b.text==='无法打开的链接'));
  assert.doesNotMatch(JSON.stringify(d),/PRIVATE|unknown\.php/);
});

test('selfcheck: message text bounds include unsupported anchors and the complete conversation', () => {
  for(const href of ['https://docs.example.org/article','unknown.php']) {
    const f=messageWithBody('<a href="'+href+'">'+'字'.repeat(200001)+'</a>');
    assert.equal(extract(f.html,f.url,'message').state,'unsupported',href);
  }
  const f=messageWithBody('字'.repeat(110000),'discuz');
  f.html=f.html.replace('</div><div class="pg">','<dl id="pmlist_931"><dd class="ptm">'+'字'.repeat(110000)+'</dd></dl></div><div class="pg">');
  assert.equal(extract(f.html,f.url,'message').state,'unsupported');
});


// NexusPHP 31c176a public/torrents.php + include/functions.php:stdmsg and lang/{chs,cht,en}/lang_torrents.php.
function nexusEmptyFavorite(suffix='收藏的种子', heading='没有结果！', message='没有种子:(') {
  const header=pageFixture('nexus-favorites').split('<h1>')[0];
  return header+'<h1 align="center"><a href="userdetails.php?id=901">合成账号</a>'+suffix+'</h1>'+
    '<table align="center" class="main" width="500" border="0" cellpadding="0" cellspacing="0"><tbody><tr><td class="embedded">'+
    '<h2>'+heading+'</h2><table width="100%" border="1" cellspacing="0" cellpadding="10"><tbody><tr><td class="text">'+message+'\n</td></tr></tbody></table></td></tr></tbody></table>';
}

test('selfcheck: Nexus empty favorites recognize the pinned visible stdmsg contract in three languages', () => {
  const url=tang+'/torrents.php?inclbookmarked=1&allsec=1&incldead=0';
  for(const [suffix,heading,message] of [['收藏的种子','没有结果！','没有种子:('],['收藏的種子','沒有結果！','沒有種子:('],["'s Bookmarked Torrents",'Nothing found!','No Torrents :(']]) {
    const d=extract(nexusEmptyFavorite(suffix,heading,message),url,'favorites');
    assert.equal(d.state,'empty',suffix);
    assert.equal(d.meta,message);
    assert.deepEqual(d.items,[]);
    const {session}=sessionFixture();
    const token=session.begin({kind:'favorites',url,explicit:false});
    assert.ok(session.accept(JSON.stringify(d),token,url));
  }
});

test('selfcheck: Nexus empty favorites reject unrelated, hidden, mixed-language and malformed empty structures', () => {
  const url=tang+'/torrents.php?inclbookmarked=1&allsec=1&incldead=0';
  const full=nexusEmptyFavorite();
  for(const html of [
    full.replace('收藏的种子','普通页面'),
    full.replace('<h1 align="center"><a href="userdetails.php?id=901">','<h1 align="center"><a href="userdetails.php?id=902">'),
    full.replace('<h1 align="center">','<h1 align="center" hidden>'),
    full.replace('class="main"','class="main" hidden'),
    full.replace('class="text"','class="text" hidden'),
    full.replace('class="main"','class="different"'),
    full.replace('class="embedded"','class="rowfollow"'),
    full.replace('class="text"','class="rowfollow"'),
    full.replace('没有结果！','Nothing found!'),
    full.replace('没有种子:(','当前请求失败'),
    full.replace('</h1><table','</h1><aside><table')+'</aside>',
    full.replace('<h2>没有结果！</h2>','<h2>没有结果！</h2><div>侧栏</div>'),
    pageFixture('nexus-favorites').split('<h1>')[0]+'<h2>没有结果！</h2><table><tr><td>没有种子:(</td></tr></table>'
  ]) assert.equal(extract(html,url,'favorites').state,'unsupported',html);
  assert.equal(extract(full,tang+'/torrents.php?search=unrelated','favorites').state,'unsupported');
});
