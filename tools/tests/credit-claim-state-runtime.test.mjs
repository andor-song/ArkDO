import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';
const ID = '18446744073709551615';
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const ok = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
const fail = (statusCode, extra = {}) => ({ success: false, statusCode, challengeState: 'none', error: { requiresChallenge: false }, ...extra });
const info = (username = 'alice', balance = '10.01') => ({ username, nickname: username, trustLevel: 2, availableBalance: balance,
  communityBalance: '1', pendingBalance: '0', remainQuota: '1', dailyLimit: '1', totalReceive: '1', totalPayment: '0' });
const envelope = { id: ID, creatorUsername: 'author', type: 'random', totalAmount: '20', remainingAmount: '10', totalCount: 10,
  remainingCount: 5, greeting: '好运', status: 'active', expiresAt: '2099-01-01T00:00:00Z' };
const detail = (username = '', amount = '2.50') => ({ envelope: { ...envelope }, claims: [], ...(username ? { userClaimed: {
  id: '123', redEnvelopeId: ID, username, amount, claimedAt: '2026-12-23T01:00:00Z' } } : {}) });
function fixture(disk = new Map(), initialized = true) {
  const memory = new Map(disk), io = { fail: false, readFail: false, paused: false, pending: [], writes: 0 };
  const store = {
    getSync(key, fallback) { if (io.readFail) throw new Error('read failure'); return memory.has(key) ? memory.get(key) : fallback; },
    hasSync: key => memory.has(key), putSync: (key, value) => memory.set(key, value), deleteSync: key => memory.delete(key),
    flush() {
      io.writes++; const snapshot = new Map(memory);
      const commit = () => { disk.clear(); for (const [key, value] of snapshot) disk.set(key, value); };
      if (io.fail) { io.fail = false; return Promise.reject(new Error('storage full')); }
      if (io.paused) return new Promise((resolve, reject) => io.pending.push({ resolve() { commit(); resolve(); }, reject() { reject(new Error('storage full')); } }));
      commit(); return Promise.resolve();
    }
  };
  const f = uiFixture({ LinuxDoConstants: { CREDIT_BASE_URL: 'https://credit.linux.do', CREDIT_SESSION_COOKIE: 'test' },
    WebSessionManager: { hasCookieForUrl: () => true }, preferences: { getPreferencesSync: () => store },
    friendlyFailure: result => result.error?.userReason || '加载失败，请重试', Log: { i() {} } });
  for (const file of ['services/network/NetworkTypes', 'services/credit/RedEnvelopeLink', 'services/credit/LdcCreditSession', 'services/credit/LdcCreditEventBus']) f.load(file);
  const path = new URL('../../entry/src/main/ets/services/credit/RedEnvelopeAttemptStore.ets', import.meta.url);
  if (existsSync(path)) f.load('services/credit/RedEnvelopeAttemptStore');
  f.load('services/credit/RedEnvelopeController');
  const Session = f.run('LdcCreditSession'), Controller = f.run('RedEnvelopeController');
  const Store = f.run('typeof RedEnvelopeAttemptStore === "undefined" ? undefined : RedEnvelopeAttemptStore');
  if (initialized) Store?.init({});
  function flow(service, owner = 'alice') {
    Session.setCachedInfo(info(owner));
    const value = new Controller(ID, service);
    value.setOwner?.(owner, Session.getVersion?.() ?? 1);
    return value;
  }
  return { ...f, Session, Store, Controller, flow, io, memory, disk };
}

test('Credit balance invalidation preserves verified identity and marks only the balance stale', () => {
  const f = fixture(); f.Session.setCachedInfo(info());
  const version = f.Session.getVersion?.();
  assert.equal(typeof f.Session.invalidate, 'function');
  f.Session.invalidate();
  assert.equal(f.Session.getVerifiedUsername(), 'alice');
  assert.equal(f.Session.getCachedInfo().availableBalance, '10.01');
  assert.equal(f.Session.isCacheFresh(), false);
  assert.equal(f.Session.getVersion(), version);
  f.Session.clearCache();
  assert.equal(f.Session.getVerifiedUsername(), '');
  assert.equal(f.Session.getCachedInfo(), undefined);
  assert.ok(f.Session.getVersion() > version);
});
test('Credit snapshots cannot overwrite a newer account, 401, or a claim-invalidated balance', () => {
  const f = fixture(); f.Session.setCachedInfo(info());
  assert.equal(typeof f.Session.getRevision, 'function');
  let version = f.Session.getVersion(), revision = f.Session.getRevision();
  f.Session.invalidate();
  assert.equal(f.Session.setCachedInfo(info('alice', '1'), version, revision), false);
  version = f.Session.getVersion(); revision = f.Session.getRevision();
  f.Session.setCachedInfo(info('bob', '30'));
  assert.equal(f.Session.setCachedInfo(info('alice', '2'), version, revision), false);
  version = f.Session.getVersion(); revision = f.Session.getRevision(); f.Session.clearCache();
  assert.equal(f.Session.setCachedInfo(info('bob', '0'), version, revision), false);
});
test('Cookie presence alone never grants a controller permission to claim', async () => {
  const f = fixture(); let posts = 0;
  const flow = new f.Controller(ID, { getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(0); } });
  await flow.load(); await flow.claim();
  assert.equal(posts, 0);
  assert.equal(flow.canClaim(), false);
});
test('durable attempt storage is mandatory, owner-scoped and atomically acquired once', async () => {
  const f = fixture(); assert.ok(f.Store, 'durable attempt store exists');
  assert.equal(await f.Store.acquire('alice', ID), true);
  assert.equal(await f.Store.acquire('ALICE', ID), false);
  assert.equal(await fixture(f.disk).Store.acquire('alice', ID), false);
  assert.equal(await f.Store.acquire('bob', ID), true);
  const g = fixture(); const answers = await Promise.all([g.Store.acquire('alice', ID), g.Store.acquire('alice', ID)]);
  assert.deepEqual(answers, [true, false]);
});
test('a pending guard must flush before POST, and failed persistence sends no claim', async () => {
  const f = fixture(); let posts = 0;
  const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(0); } });
  await flow.load(); f.io.paused = true; const claim = flow.claim(); await tick();
  assert.equal(posts, 0, 'a not-yet-durable attempt cannot reach the service');
  assert.equal(f.io.pending.length, 1); f.io.pending.shift().reject(); await claim;
  assert.equal(posts, 0); assert.match(flow.message, /保存|存储/);
});
test('uninitialized, unreadable or corrupt attempt storage fails closed without deleting evidence', async () => {
  for (const mode of ['uninitialized', 'unreadable', 'corrupt']) {
    const f = fixture(new Map(), mode !== 'uninitialized'); let posts = 0;
    if (mode === 'unreadable') f.io.readFail = true;
    if (mode === 'corrupt') { assert.ok(f.Store); await f.Store.acquire('alice', ID); for (const key of f.memory.keys()) f.memory.set(key, '{broken'); }
    const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(0); } });
    await flow.load(); await flow.claim(); assert.equal(posts, 0, mode);
    if (mode === 'corrupt') assert.ok([...f.memory.values()].includes('{broken'));
  }
});
test('ambiguous submission stays query-only across reopen and process restart even if GET lacks mine', async () => {
  const f = fixture(); let posts = 0;
  const service = { getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(503); } };
  const first = f.flow(service); await first.load(); await first.claim(); assert.equal(first.status(), 'uncertain'); first.dispose();
  const second = f.flow(service); await second.load(); await second.claim(); assert.equal(second.status(), 'uncertain');
  const third = fixture(f.disk).flow(service); await third.load(); await third.claim();
  assert.equal(third.status(), 'uncertain'); assert.equal(posts, 1);
});
test('only a definite pre-submission rejection releases a pending attempt for another manual try', async () => {
  for (const response of [fail(0, { error: { failureKind: 'host_not_ready' } }), fail(400), fail(200, { error: { userReason: '太火爆啦，稍后再试试吧~' } })]) {
    const f = fixture(); let posts = 0;
    const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => { posts++; return response; } });
    await flow.load(); await flow.claim(); await flow.claim(); assert.equal(posts, 2);
  }
});
test('a failed release keeps the durable pending guard through unrelated later flushes', async () => {
  const f = fixture(); assert.ok(f.Store); await f.Store.acquire('alice', ID);
  f.io.paused = true; const release = f.Store.release('alice', ID); await tick();
  assert.equal(f.Store.read('alice', ID).state, 'pending');
  f.io.pending.shift().reject(); await assert.rejects(release); f.io.paused = false;
  await f.Store.acquire('bob', '2'); assert.equal(fixture(f.disk).Store.read('alice', ID).state, 'pending');
});
test('leaving while attempt persistence is pending cancels safely before POST', async () => {
  const f = fixture(); let posts = 0;
  const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(0); } });
  await flow.load(); f.io.paused = true; const claim = flow.claim(); await tick(); flow.dispose();
  assert.equal(f.io.pending.length, 1); f.io.paused = false; f.io.pending.shift().resolve(); await claim;
  assert.equal(posts, 0); assert.equal(fixture(f.disk).Store.read('alice', ID), undefined);
});
test('late claim success still expires the global balance but never writes disposed UI', async () => {
  const f = fixture(), response = deferred(); let updates = 0;
  const flow = f.flow({ getDetail: async () => ok(detail()), claim: () => response.promise });
  await flow.load(); flow.onChange = () => updates++; const claim = flow.claim(); await tick();
  flow.dispose(); const frozen = updates; f.Session.setCachedInfo(info('alice', '10.01'));
  response.resolve(ok({ envelope, amount: '2.50' })); await claim;
  assert.equal(f.Session.isCacheFresh(), false); assert.equal(f.Session.getVerifiedUsername(), 'alice'); assert.equal(updates, frozen);
  assert.equal(fixture(f.disk).Store.read('alice', ID).amount, '2.50');
});
test('confirmed amount survives missing/stale records and a failed detail read with independent read-only retry', async () => {
  const f = fixture(); let reads = 0, posts = 0, result = ok(detail());
  const service = { getDetail: async () => { reads++; return result; }, claim: async () => { posts++; return ok({ envelope, amount: '2.50' }); } };
  const flow = f.flow(service); await flow.load(); await flow.claim();
  assert.equal(flow.amount(), '2.50'); assert.equal(flow.recordsStale, true);
  result = fail(503); await flow.load(); assert.equal(flow.amount(), '2.50'); assert.equal(flow.recordsStale, true); assert.match(flow.message, /记录/);
  result = ok(detail('alice')); await flow.load(); assert.equal(flow.recordsStale, false); assert.equal(flow.amount(), '2.50'); assert.equal(posts, 1);
  flow.dispose(); result = fail(503); const reopened = fixture(f.disk).flow(service); await reopened.load();
  assert.equal(reopened.amount(), '2.50'); assert.equal(reopened.canClaim(), false); assert.ok(reads >= 4);
});
test('an account change or navigation revokes an active read and claim eligibility', async () => {
  const f = fixture(), read = deferred(); let posts = 0;
  const flow = f.flow({ getDetail: () => read.promise, claim: async () => { posts++; return fail(0); } });
  const loading = flow.load(); flow.invalidateRead(); read.resolve(ok(detail('alice'))); await loading;
  assert.equal(flow.detail, undefined); await flow.claim(); assert.equal(posts, 0);
  flow.setOwner('alice', f.Session.getVersion()); flow.detail = detail(); flow.phase = 'ready';
  f.Session.setCachedInfo(info('bob')); assert.equal(flow.canClaim(), false);
});
test('a mismatched userClaimed does not become the verified owner’s personal amount', async () => {
  const f = fixture(), flow = f.flow({ getDetail: async () => ok(detail('bob')), claim: async () => fail(0) });
  await flow.load(); assert.equal(flow.amount(), ''); assert.equal(flow.canClaim(), false); assert.equal(flow.detail, undefined);
});
test('detail 401 revokes Credit identity without removing the account’s durable attempt guard', async () => {
  const f = fixture(); assert.ok(f.Store); await f.Store.acquire('alice', ID);
  const flow = f.flow({ getDetail: async () => fail(401, { notLoggedIn: true }), claim: async () => fail(0) });
  await flow.load(); assert.equal(flow.phase, 'login'); assert.equal(f.Session.getVerifiedUsername(), '');
  assert.equal(f.Store.read('alice', ID).state, 'pending');
});
test('a known busy rejection remains visible after its read-only reconciliation, but manual refresh can clear it',async()=>{
 const f=fixture(),flow=f.flow({getDetail:async()=>ok(detail()),claim:async()=>fail(500,{error:{userReason:'太火爆啦，稍后再试试吧~'}})});
 await flow.load();await flow.claim();assert.equal(flow.canClaim(),true);assert.equal(flow.message,'太火爆啦，稍后再试试吧~');
 await flow.load();assert.equal(flow.message,'');
});

test('expired, finished and already claimed details are actually read but cannot be claimed',async()=>{
 for(const patch of [{expiresAt:'2020-01-01T00:00:00Z'},{remainingCount:0},{status:'finished'}]){
  const f=fixture();let reads=0,posts=0;const data=detail();Object.assign(data.envelope,patch);
  const flow=f.flow({getDetail:async()=>{reads++;return ok(data);},claim:async()=>{posts++;return fail(0);}});
  await flow.load();assert.equal(reads,1);assert.equal(flow.phase,'ready');await flow.claim();assert.equal(posts,0);
 }
});
test('late old-document 401 cannot undo reverified current document details',async()=>{
 const f=fixture(),wait=deferred();let reads=0;
 const flow=f.flow({getDetail:()=>++reads===1?wait.promise:Promise.resolve(ok(detail())),claim:async()=>fail(0)});
 const old=flow.load();flow.invalidateRead();await flow.load();assert.equal(reads,1);
 flow.setOwner('alice',f.Session.getVersion());await flow.load();wait.resolve(fail(401,{notLoggedIn:true}));await old;
 assert.equal(flow.phase,'ready');assert.equal(flow.canClaim(),true);assert.equal(f.Session.getVerifiedUsername(),'alice');
});
test('confirmed owner returning from login keeps amount, a genuinely new owner does not inherit it',async()=>{
 const f=fixture();let result=ok(detail('alice'));
 const flow=f.flow({getDetail:async()=>result,claim:async()=>fail(0)});await flow.load();
 result=fail(401,{notLoggedIn:true});await flow.load();assert.equal(flow.amount(),'');
 f.Session.setCachedInfo(info());flow.setOwner('alice',f.Session.getVersion());result=ok(detail());await flow.load();
 assert.equal(flow.amount(),'2.50');assert.equal(flow.canClaim(),false);assert.equal(flow.recordsStale,true);
 f.Session.setCachedInfo(info('bob'));flow.setOwner('bob',f.Session.getVersion());await flow.load();
 assert.equal(flow.amount(),'');assert.equal(flow.canClaim(),true);
});
test('load never claims and double-tap while acquiring or posting produces exactly one submission',async()=>{
 const f=fixture(),posted=deferred(),reply=deferred();let posts=0;
 const flow=f.flow({getDetail:async()=>ok(detail()),claim:()=>{posts++;posted.resolve();return reply.promise;}});
 await flow.load();assert.equal(posts,0);const first=flow.claim();await flow.claim();await posted.promise;
 await flow.claim();assert.equal(posts,1);reply.resolve(ok({envelope,amount:'2.50'}));await first;
 assert.equal(flow.amount(),'2.50');assert.equal(flow.canClaim(),false);
});
