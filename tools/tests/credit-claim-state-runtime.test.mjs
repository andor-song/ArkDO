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
  for (const response of [fail(0, { error: { failureKind: 'host_not_ready' } }), fail(400, { rejectedByCredit: true })]) {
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

for (const response of ['stale', 'failed']) {
  test(`a reopened page picks up the late receipt during a ${response} GET without another tap`, async () => {
    const f = fixture(), reply = deferred(), read = deferred(); let posts = 0;
    const first = f.flow({ getDetail: async () => ok(detail()), claim: () => { posts++; return reply.promise; } });
    await first.load(); const claim = first.claim(); await tick(); first.dispose();
    const next = f.flow({ getDetail: () => read.promise }); assert.equal(next.status(), 'uncertain');
    const loading = next.load(); reply.resolve(ok({ envelope, amount: '2.50' })); await claim;
    read.resolve(response === 'stale' ? ok(detail()) : fail(503)); await loading;
    assert.equal(next.status(), 'claimed'); assert.equal(next.amount(), '2.50');
    assert.equal(next.recordsStale, true); assert.match(next.message, /记录/);
    assert.doesNotMatch(next.message, /待确认/); assert.equal(next.canClaim(), false); assert.equal(posts, 1);
  });
}

test('pending in another page wins over a stale detail, but only a definite release re-enables a manual tap', async () => {
  const f = fixture(), read = deferred(); let reads = 0;
  const watching = f.flow({ getDetail: () => ++reads === 1 ? read.promise : Promise.resolve(ok(detail())) });
  const loading = watching.load(); await f.Store.acquire('alice', ID); read.resolve(ok(detail())); await loading;
  assert.equal(watching.status(), 'uncertain'); assert.equal(watching.canClaim(), false);
  await f.Store.release('alice', ID); await watching.load();
  assert.equal(watching.canClaim(), true); assert.equal(watching.message, '');
});

test('failed receipt persistence leaves the current page confirmed even if storage still says pending', async () => {
  const f = fixture(); let posts = 0;
  const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => {
    posts++; f.io.fail = true; return ok({ envelope, amount: '2.50' });
  } });
  await flow.load(); await flow.claim(); await flow.load(); await flow.claim();
  assert.equal(f.Store.read('alice', ID).state, 'pending'); assert.equal(flow.amount(), '2.50');
  assert.equal(flow.status(), 'claimed'); assert.equal(flow.recordsStale, true); assert.equal(posts, 1);
});

for (const state of [{ status: 'expired' }, { status: 'finished', remainingCount: 0 }, { remainingCount: 2 }]) {
  test(`detail lag preserves known progress ${JSON.stringify(state)} independently of new personal evidence`, async () => {
    const f = fixture(); let current = detail(); Object.assign(current.envelope, state);
    const flow = f.flow({ getDetail: async () => ok(current) }); await flow.load();
    current = detail(); await flow.load();
    assert.equal(flow.status(), state.status ?? 'active'); assert.equal(flow.detail.envelope.remainingCount, state.remainingCount ?? 5);
    assert.equal(flow.canClaim(), !state.status);
    current = detail('ALICE'); current.claims = [current.userClaimed]; await flow.load();
    assert.equal(flow.amount(), '2.50'); assert.equal(flow.detail.claims[0].username, 'ALICE');
    assert.equal(flow.detail.envelope.remainingCount, state.remainingCount ?? 5);
    assert.equal(flow.detail.envelope.status, state.status ?? 'active'); assert.equal(flow.canClaim(), false);
    f.Session.setCachedInfo(info('bob')); flow.setOwner('bob', f.Session.getVersion()); current = detail(); await flow.load();
    assert.equal(flow.amount(), ''); assert.equal(flow.detail.envelope.remainingCount, 5); assert.equal(flow.canClaim(), true);
  });
}

test('a newer envelope count still wins when the older personal record temporarily disappears', async () => {
  const f = fixture(); let current = detail('alice'); current.claims = [current.userClaimed];
  const flow = f.flow({ getDetail: async () => ok(current) }); await flow.load();
  current = detail(); current.envelope.remainingCount = 3; await flow.load();
  assert.equal(flow.detail.envelope.remainingCount, 3); assert.equal(flow.detail.claims.length, 1);
  assert.equal(flow.detail.userClaimed.username, 'alice'); assert.equal(flow.recordsStale, true);
  current = detail('alice'); current.envelope.remainingCount = 3;
  current.claims = [{ ...current.userClaimed, id: '124', username: 'later' }, current.userClaimed];
  await flow.load(); assert.equal(flow.detail.claims.length, 2); assert.equal(flow.recordsStale, false);
});

test('refresh never carries data across an account change, a new login of the same name or a different ID', async () => {
  const f = fixture(), flow = f.flow({ getDetail: async () => ok(detail('alice')) });
  await flow.load(); const previous = flow.snapshotForRefresh(); flow.invalidateRead();
  assert.equal(flow.snapshotForRefresh(), undefined);
  const other = new f.Controller('2', {}); other.setOwner('alice', f.Session.getVersion(), previous);
  assert.equal(other.detail, undefined); assert.equal(other.amount(), '');
  f.Session.setCachedInfo(info('bob')); flow.setOwner('bob', f.Session.getVersion(), previous);
  assert.equal(flow.detail, undefined); assert.equal(flow.amount(), '');
  f.Session.clearCache(); f.Session.setCachedInfo(info()); flow.setOwner('alice', f.Session.getVersion(), previous);
  assert.equal(flow.detail, undefined); assert.equal(flow.amount(), '2.50', 'the durable receipt still belongs to Alice');
});

test('a terminal server status still blocks claiming when its count is older than the last known count', async () => {
  const f = fixture(); let current = detail(); current.envelope.remainingCount = 2;
  const flow = f.flow({ getDetail: async () => ok(current) }); await flow.load();
  current = detail(); current.envelope.status = 'expired'; await flow.load();
  assert.equal(flow.detail.envelope.remainingCount, 2); assert.equal(flow.status(), 'expired');
  assert.equal(flow.canClaim(), false);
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
 const f=fixture(),flow=f.flow({getDetail:async()=>ok(detail()),claim:async()=>fail(500,{rejectedByCredit:true,error:{userReason:'太火爆啦，稍后再试试吧~'}})});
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

for (const failedRelease of [false, true]) {
  test(`expiry at the persistence boundary cancels without a POST (release fails: ${failedRelease})`, async () => {
    const f = fixture(); let posts = 0;
    const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(503); } });
    await flow.load(); f.io.paused = true;
    const pending = flow.claim(); await tick();
    assert.equal(f.io.pending.length, 1);
    f.run(`Date.now = () => Date.parse('${envelope.expiresAt}')`);
    f.io.paused = false; f.io.fail = failedRelease; f.io.pending.shift().resolve(); await pending;
    assert.equal(posts, 0); assert.equal(flow.claiming, false); assert.equal(flow.canClaim(), false);
    assert.equal(flow.status(), failedRelease ? 'uncertain' : 'expired');
    assert.equal(fixture(f.disk).Store.read('alice', ID)?.state, failedRelease ? 'pending' : undefined);
    if (failedRelease) assert.match(flow.message, /查询/);
  });
}

for (const event of ['new account', 'leave page', 'expiry']) {
  test(`a synchronous balance listener can revoke the claim before dispatch: ${event}`, async () => {
    const f = fixture(); let posts = 0, reads = 0;
    const flow = f.flow({ getDetail: async () => { reads++; return ok(detail()); }, claim: async () => { posts++; return fail(503); } });
    await flow.load();
    f.run('LdcCreditEventBus').subscribe(() => {
      if (event === 'new account') {
        f.Session.setCachedInfo(info('bob')); flow.setOwner('bob', f.Session.getVersion());
      } else if (event === 'leave page') flow.dispose();
      else f.run(`Date.now = () => Date.parse('${envelope.expiresAt}')`);
    });
    await flow.claim();
    assert.equal(posts, 0); assert.equal(reads, 1); assert.equal(f.disk.size, 0);
    if (event === 'new account') {
      assert.equal(f.Session.isCacheFresh(), true); assert.equal(flow.detail, undefined);
      await flow.load(); assert.equal(flow.canClaim(), true);
    }
    if (event === 'expiry') assert.equal(flow.claiming, false);
  });
}

test('a transient unreadable guard aborts this tap instead of retrying the check until it passes', async () => {
  const f = fixture(); let posts = 0;
  const flow = f.flow({ getDetail: async () => ok(detail()), claim: async () => { posts++; return fail(503); } });
  await flow.load(); f.io.paused = true; const pending = flow.claim(); await tick();
  const read = f.Store.read.bind(f.Store); let once = true;
  f.Store.read = (...args) => {
    if (once) { once = false; throw new Error('temporary preferences failure'); }
    return read(...args);
  };
  f.io.paused = false; f.io.pending.shift().resolve(); await pending;
  assert.equal(posts, 0); assert.equal(flow.claiming, false); assert.equal(f.disk.size, 0);
  assert.match(flow.message, /存储|读取/); assert.equal(flow.canClaim(), false);
});

test('an unexpected first read rejection ends loading and a manual retry is read-only', async () => {
  const f = fixture(); let reads = 0;
  const flow = f.flow({ getDetail: async () => {
    if (++reads === 1) throw new Error('private transport diagnostic');
    return ok(detail());
  } });
  await flow.load(); assert.equal(flow.loading, false); assert.equal(flow.phase, 'error');
  assert.equal(flow.canClaim(), false); assert.doesNotMatch(flow.message, /diagnostic/);
  await flow.load(); assert.equal(flow.canClaim(), true); assert.equal(reads, 2); assert.equal(f.io.writes, 0);
});

for (const confirmed of [true, false]) {
  test(`a thrown reconciliation GET settles the button and preserves evidence (confirmed: ${confirmed})`, async () => {
    const f = fixture(); let posts = 0, reads = 0;
    const flow = f.flow({ getDetail: async () => {
      if (++reads === 2) throw new Error('raw exception');
      return ok(detail(reads > 2 ? 'alice' : ''));
    }, claim: async () => { posts++; return confirmed ? ok({ envelope, amount: '2.50' }) : fail(503); } });
    await flow.load(); await flow.claim(); assert.equal(flow.claiming, false); assert.equal(flow.loading, false);
    assert.equal(flow.amount(), confirmed ? '2.50' : ''); assert.equal(flow.recordsStale, confirmed);
    assert.match(flow.message, confirmed ? /记录/ : /查询/); assert.equal(flow.canClaim(), false);
    assert.equal(fixture(f.disk).Store.read('alice', ID).state, confirmed ? 'confirmed' : 'pending');
    await flow.claim(); await flow.load(); assert.equal(flow.amount(), '2.50'); assert.equal(posts, 1);
    assert.equal(flow.recordsStale, false); assert.equal(flow.message, '');
  });
}

for (const stage of ['load', 'reconcile']) {
  test(`an onChange revocation before ${stage} never starts a stale detail read`, async () => {
    const f = fixture(); let reads = 0;
    const flow = f.flow({ getDetail: async () => { reads++; return ok(detail()); },
      claim: async () => ok({ envelope, amount: '2.50' }) });
    if (stage === 'reconcile') await flow.load();
    flow.onChange = () => { if (flow.loading || flow.amount()) flow.invalidateRead(); };
    if (stage === 'load') await flow.load(); else await flow.claim();
    assert.equal(reads, stage === 'load' ? 0 : 1); assert.equal(flow.detail, undefined);
    if (stage === 'reconcile') assert.equal(f.Store.read('alice', ID).amount, '2.50');
  });
}
