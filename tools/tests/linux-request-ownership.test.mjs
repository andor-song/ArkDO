import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
const root = new URL('../../entry/src/main/ets/', import.meta.url);
const flush = () => new Promise(resolve => setImmediate(resolve));
test('the network bridge keeps validation data for the caller without logging the path, headers or response', () => {
  const {bridge,context} = fixture();
  const logs=[];
  context.Log.i = msg => logs.push(msg);
  context.FileLogger.isVerbose = () => true;
  const input = {statusCode:422,contentType:'application/json; field=HEADER_SECRET',
    csrfSource:'invalid', csrfLastError:'CSRF_SECRET',body:'{"errors":["PRIVATE_BODY"]}'};
  const result = bridge.convertEnvelope('/u/PRIVATE_USER?q=SEARCH_SECRET',input,'POST');
  assert.equal(result.data,input.body);
  assert.equal(result.statusCode,422);
  assert.match(logs.join('\n'),/status=422/);
  assert.doesNotMatch(logs.join('\n'),/SECRET|PRIVATE/);
});
function fixture() {
  const site = { epoch: 1, baseUrl: 'https://forum-a.test', isCurrentEpoch: epoch => site.epoch === epoch };
  const context = vm.createContext({
    Log: { i() {} }, CurrentSite: site, setTimeout, clearTimeout,
    AppConstants: { HAS_ACTIVE_SITE: true, HOST_RELOAD_READY_TIMEOUT_MS: 5000, get BASE_URL() { return site.baseUrl; } },
    createFetchScript: path => JSON.stringify({method: 'GET', path}),
    createFormScript: (method, path, body) => JSON.stringify({method, path, body}),
    detectChallenge: () => 'none', FileLogger: { isVerbose: () => false }, discourseErrorMessage: () => ''
  });
  function load(file, names) {
    const source = readFileSync(new URL(file, root), 'utf8')
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(context, vm.runInContext(stripTypeScriptTypes(`(() => {${source}\nreturn {${names.join(',')}};})()`, {mode:'transform'}),context));
  }
  load('services/network/NetworkTypes.ets', ['ChallengeState','NetworkErrorCode','NetworkFailureKind']);
  load('services/network/NetworkResults.ets', ['forwardFailure','unexpectedResponse']);
  load('services/session/SessionEventBus.ets', ['SessionEventBus']);
  load('models/Draft.ets', ['DraftAction']);
  load('services/draft/DraftService.ets', ['DraftService']);
  load('services/network/ArkWebNetworkBridge.ets', ['ArkWebNetworkBridge']);
  const bridge = new context.ArkWebNetworkBridge();
  const writes = [], reads = [];
  let activeAccount = 'A', releaseRead;
  const envelope = body => JSON.stringify({statusCode:200,contentType:'application/json',body:JSON.stringify(body)});
  const executor = { run(script) {
    const request = JSON.parse(script);
    if (request.method === 'GET') {
      reads.push({...request,site:site.baseUrl,account:activeAccount});
      return new Promise(resolve => { releaseRead = value => resolve(envelope(value)); });
    }
    writes.push({...request,site:site.baseUrl,account:activeAccount});
    return Promise.resolve(envelope({success:'OK',draft_sequence:1}));
  } };
  bridge.setExecutor(executor);
  return {bridge,site,context,writes,reads,service:new context.DraftService(bridge),
    account: value => {activeAccount=value;context.SessionEventBus.notifySessionChanged();},
    release: value => releaseRead(value)};
}

test('same-site queued draft write must abort after the authenticated session changes', async () => {
  const f=fixture();
  f.bridge.markHostReloading();
  const saving=f.bridge.postForm('/drafts.json','draft_key=topic_8&sequence=0&data=account-A-private-text');
  await flush();
  f.account('B');
  f.bridge.markHostReady();
  await saving;
  assert.deepEqual(f.writes, [], 'An operation started by A must not be injected using B credentials');
});

for(const boundary of ['site','session']) {
  test(`server-state draft cleanup must abort across ${boundary} change between GET and DELETE`, async () => {
    const f=fixture();
    const deleting=f.service.deleteDraftByServerState('topic_8');
    await flush();
    assert.equal(f.reads.length,1);
    if(boundary==='site') {f.site.epoch++;f.site.baseUrl='https://forum-b.test';}
    else f.account('B');
    f.release({draft:'{"reply":"old-account-draft"}',draft_sequence:0});
    await deleting;
    assert.deepEqual(f.writes, [], 'Late old-owner GET must not launch DELETE under the new owner');
  });
}

test('same-owner queued writes and two-step cleanup remain usable',async()=>{
 const f=fixture();f.bridge.markHostReloading();const saving=f.bridge.postForm('/drafts.json','safe');f.bridge.markHostReady();assert.equal((await saving).success,true);assert.equal(f.writes.length,1);
 const clearing=f.service.deleteDraftByServerState('topic_8');await flush();f.release({draft:'present',draft_sequence:9});assert.equal((await clearing).success,true);assert.equal(f.writes.at(-1).method,'DELETE');
});

test('an old response cannot emit a challenge for the new session',async()=>{
 const f=fixture(),challenges=[];f.context.detectChallenge=()=> 'required';f.context.ChallengeEventBus={notifyChallengeRequired:(...args)=>challenges.push(args)};
 const read=f.bridge.getJson('/latest.json');await flush();f.account('B');f.release({challenge:true});const result=await read;assert.equal(result.error.failureKind,'local_abort');assert.equal(challenges.length,0);
});

test('a queued write cannot cross a site change',async()=>{
 const f=fixture();f.bridge.markHostReloading();const saving=f.bridge.postForm('/drafts.json','old');f.site.epoch++;f.bridge.markHostReady();const result=await saving;assert.equal(result.error.failureKind,'local_abort');assert.equal(f.writes.length,0);
});

test('Credit session reads remain independent from the main forum session version',async()=>{
 const f=fixture();f.context.createCreditSessionScript=()=>JSON.stringify({method:'GET',path:'/api/v1/oauth/user-info'});
 const read=f.bridge.getCreditSession();await flush();f.account('B');f.release({credit:'independent'});assert.equal((await read).success,true);
});
