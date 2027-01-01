import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCreditPage, settlePage, rawEnvelope } from './helpers/native-credit-page.mjs';
import { creditJson, creditIdentity, creditDeferred } from './helpers/native-credit-network.mjs';

const id = '18446744073709551614';
const identityUrl = 'https://credit.linux.do/api/v1/oauth/user-info';
const detailUrl = 'https://credit.linux.do/api/v1/redenvelope/18446744073709551614';
const claimUrl = 'https://credit.linux.do/api/v1/redenvelope/claim';
const envelope = { ...rawEnvelope(id), creator_username: 'sender', total_amount: '12.00',
  remaining_amount: '10.00', total_count: 6, remaining_count: 5 };
const mine = { id: '124', red_envelope_id: id, username: 'alice', amount: '2.30', claimed_at: '2026-12-23T00:00:00Z' };
const detail = claimed => creditJson({ error_msg: '', data: {
  red_envelope: envelope, claims: claimed ? [mine] : [], user_claimed: claimed ? mine : null
} });
// The shared helper's detailReads() deliberately targets 123. Count this uint64
// target directly from real SDK requests, and use posts() to catch claims for ANY ID.
const targetReads = f => f.wire.filter(req => req.method === 'GET' && req.url === detailUrl).length;
const trace = f => f.wire.map(req => [req.method, req.url]);

// Full page -> native access/session -> attempt store/controller -> service/parser
// -> native client/transport. Only raw SDK responses and OS APIs are substituted.
async function openEnvelope(t, reply, disk = new Map()) {
  const f = nativeCreditPage('RedEnvelopePage', { disk });
  let disposed = false;
  const disposePage = () => { if (!disposed) { disposed = true; f.page.aboutToDisappear(); } };
  t.after(disposePage);
  f.page.envelopeId = id;
  f.control.reply = req => req.url === identityUrl ? creditJson(creditIdentity()) : reply(req);
  await f.seed(); f.mount(); await settlePage();
  const action = (label, enabled) => {
    f.draw();
    const button = f.nodes.find(n => n.name === 'Button' && n.args[0] === label);
    assert.ok(button, `full page renders action: ${label}`);
    assert.equal(button.props.enabled, enabled);
    assert.equal(typeof button.props.onClick, 'function');
    return button.props.onClick;
  };
  assert.equal(f.reads(), 1); assert.equal(targetReads(f), 1); assert.equal(f.posts(), 0);
  assert.deepEqual(trace(f), [['GET', identityUrl], ['GET', detailUrl]], 'opening only verifies identity and reads the exact ID');
  return { ...f, action, disk, disposePage };
}

test('a stale GET cannot reopen the last envelope or erase the receipt and records on refresh', async t => {
  const last = { ...envelope, remaining_count: 1, remaining_amount: '2.30' };
  const finished = { ...last, remaining_count: 0, remaining_amount: '0', status: 'finished' };
  const previous = { ...mine, id: '122', username: 'earlier', amount: '1.00' };
  let read = { red_envelope: last, claims: [previous], user_claimed: null };
  const f = await openEnvelope(t, req => req.method === 'POST' ?
    creditJson({ error_msg: '', data: { red_envelope: finished, amount: mine.amount } }) :
    creditJson({ error_msg: '', data: read }));
  const claim = f.action('领取红包', true);
  read = { red_envelope: envelope, claims: [], user_claimed: null };
  claim(); await settlePage();
  f.action('已领取', false);
  assert.match(f.labels(), /剩余 0 \/ 6/); assert.match(f.labels(), /earlier/);
  assert.doesNotMatch(f.labels(), /剩余 5|还没有领取记录/);
  const check = f.action('重试记录（仅查询）', true);
  read = { red_envelope: finished, claims: [mine, previous], user_claimed: mine };
  check(); await settlePage(); f.action('已领取', false);
  assert.equal(f.page.recordsStale, false); assert.match(f.labels(), /领取记录 · 2/);
  read = { red_envelope: last, claims: [previous], user_claimed: null };
  f.action('刷新', true)(); await settlePage(); f.action('已领取', false);
  assert.match(f.labels(), /剩余 0 \/ 6/); assert.match(f.labels(), /领取记录 · 2/);
  assert.match(f.labels(), /alice/); assert.equal(f.page.amount, mine.amount);
  f.action('重试记录（仅查询）', true);
  assert.equal(targetReads(f), 4); assert.equal(f.reads(), 2); assert.equal(f.posts(), 1);
});

test('an old tap or a loading button cannot submit after a definite rejection, a new tap can', async t => {
  const held = creditDeferred();
  const f = await openEnvelope(t, req => req.method === 'POST' ? held.promise : detail(false));
  const claim = f.action('领取红包', true);
  claim(); await settlePage(); const busy = f.action('正在领取…', false);
  held.resolve(creditJson({ error_msg: '太火爆啦，稍后再试试吧~', data: null }, 500));
  await settlePage(); const retry = f.action('领取红包', true);
  busy(); await settlePage(); claim(); await settlePage();
  assert.equal(f.posts(), 1); assert.equal(targetReads(f), 2);
  retry(); await settlePage(); assert.equal(f.posts(), 2); assert.equal(targetReads(f), 3);
});

test('a failed refresh hides data until user-info and never authorizes a claim from the previous snapshot', async t => {
  const held = creditDeferred();
  const f = await openEnvelope(t, () => detail(false));
  const tap = f.action('领取红包', true);
  f.control.reply = req => req.url === identityUrl ? held.promise : creditJson({}, 503);
  f.action('刷新', true)(); await settlePage(); f.action('正在加载…', false);
  assert.equal(f.page.detail, undefined); assert.doesNotMatch(f.labels(), /sender|点击领取/);
  held.resolve(creditJson(creditIdentity())); await settlePage();
  const retry = f.action('重新加载', true);
  assert.equal(f.page.flow.canClaim(), false); assert.doesNotMatch(f.labels(), /点击领取/);
  f.control.reply = req => req.url === identityUrl ? creditJson(creditIdentity()) : detail(false);
  retry(); await settlePage(); f.action('领取红包', true);
  retry(); tap(); await settlePage(); assert.equal(f.posts(), 0); assert.equal(targetReads(f), 3);
});

test('one in-card notice explains delayed and failed records, and clears on successful read', async t => {
  let response = detail(false);
  const f = await openEnvelope(t, req => req.method === 'POST' ?
    creditJson({ error_msg: '', data: { red_envelope: envelope, amount: mine.amount } }) : response);
  f.action('领取红包', true)(); await settlePage();
  for (const [reason, next] of [[/尚未更新/, creditJson({}, 503)], [/加载失败/, detail(true)]]) {
    const retry = f.action('重试记录（仅查询）', true);
    const notices = f.labels().split('\n').filter(text => /确认到账|到账.*确认/.test(text));
    assert.equal(notices.length, 1); assert.match(notices[0], reason);
    assert.equal(f.nodes.filter(n => n.name === 'Button' && n.args[0] === '重试记录（仅查询）').length, 1);
    response = next; retry(); await settlePage();
  }
  f.action('已领取', false); assert.doesNotMatch(f.labels(), /尚未更新|加载失败/);
  assert.equal(f.posts(), 1); assert.equal(targetReads(f), 4);
  response = creditJson({}, 503);
  f.action('刷新', true)(); await settlePage(); f.action('已领取', false);
  f.action('重试记录（仅查询）', true);
  assert.equal(f.nodes.some(n => n.name === 'Button' && n.args[0] === '重新加载'), false);
  assert.match(f.labels(), /加载失败/); assert.equal(f.posts(), 1);
});

for (const boundary of ['expired', 'already credited', 'empty DNS', 'failed DNS']) {
  test(`real claim button: ${boundary} while awaiting DoH never enters SDK dispatch`, async t => {
    const f = await openEnvelope(t, req => req.method === 'POST' ? creditJson({}, 503) : detail(false));
    const held = creditDeferred(); f.control.resolve = () => held.promise;
    f.action('领取红包', true)(); await settlePage();
    assert.equal(f.Attempts.read('alice', id).state, 'pending'); assert.equal(f.posts(), 0);
    assert.equal(f.lookups.length, 3);
    if (boundary === 'expired') f.run(`Date.now = () => Date.parse('${envelope.expires_at}')`);
    if (boundary === 'already credited') await f.Attempts.confirm('alice', id, '2.30');
    f.control.resolve = async () => ['192.0.2.42'];
    if (boundary === 'failed DNS') held.reject(new Error('DoH unavailable'));
    else held.resolve(boundary === 'empty DNS' ? [] : ['192.0.2.42']);
    await settlePage();
    assert.equal(f.posts(), 0, 'no late POST, replay or silent DNS downgrade');
    assert.equal(f.page.claiming, false);
    if (boundary === 'already credited') {
      f.action('已领取', false); assert.equal(f.page.amount, '2.30');
      assert.equal(f.Attempts.read('alice', id).state, 'confirmed');
    } else {
      assert.equal(f.Attempts.read('alice', id), undefined, 'nothing reached the SDK');
      if (boundary === 'expired') f.action('已过期', false);
      else {
        assert.equal(f.lookups.length, 3, 'a strict lookup failure before submission needs no automatic reconciliation');
        f.draw(); assert.match(f.labels(), /DoH|解析/);
        assert.equal(f.nodes.filter(n => n.name === 'Button' && n.args[0] === 'DoH 设置').length, 1);
        const retry = f.action('领取红包', true);
        await settlePage(); assert.equal(f.posts(), 0);
        retry(); await settlePage(); assert.equal(f.posts(), 1); f.action('查询领取结果', true);
      }
    }
  });
}

for (const [scenario, response] of [
  ['already claimed', () => creditJson({ error_msg: '您已领取过该红包', data: null }, 400)],
  ['request timeout', () => creditJson({}, 408)],
  ['client closed', () => creditJson({}, 499)],
  ['unknown bad request', () => creditJson({}, 400)],
  ['unrecognized rate limit', () => creditJson({}, 429)],
  ['Cloudflare challenge', () => creditJson({}, 403, { 'cf-mitigated': 'challenge' })],
  ['business rejection with contradictory data', () => creditJson({ error_msg: '红包已领完', data: {} }, 400)],
  ['busy message with wrong status', () => creditJson({ error_msg: '太火爆啦，稍后再试试吧~', data: null }, 200)]
]) {
  test(`real claim button: ${scenario} with a stale personal record keeps the claim query-only on restart`, async t => {
    const request = req => req.method === 'POST' ? response() : detail(false);
    const f = await openEnvelope(t, request);
    f.action('领取红包', true)(); await settlePage();
    assert.equal(f.Attempts.read('alice', id)?.state, 'pending');
    f.action(scenario === 'Cloudflare challenge' ? '完成访问验证' : '查询领取结果', true);
    assert.equal(f.posts(), 1); f.disposePage();
    const reopened = await openEnvelope(t, request, f.disk);
    reopened.action('查询领取结果', true)(); await settlePage(); assert.equal(reopened.posts(), 0);
  });
}

for (const [status, reason] of [[404, '红包不存在'], [400, '红包已过期'], [400, '红包已领完'],
  [400, '不能领取自己的红包'], [403, '红包功能未启用'], [500, '太火爆啦，稍后再试试吧~']]) {
  test(`real claim button: Credit ${status} ${reason} releases only the proven rejected intent`, async t => {
    const f = await openEnvelope(t, req => req.method === 'POST' ?
      creditJson({ error_msg: reason, data: null }, status) : detail(false));
    f.action('领取红包', true)(); await settlePage();
    assert.equal(f.Attempts.read('alice', id), undefined);
    f.action('领取红包', true);
    assert.match(f.labels(), new RegExp(reason));
    assert.equal(f.posts(), 1, 'no automatic claim after a rejection');
  });
}

for (const malformed of [false, 0, '']) {
  test(`an invalid user_claimed (${JSON.stringify(malformed)}) does not open the real claim button`, async t => {
    const f = await openEnvelope(t, () => creditJson({ error_msg: '', data: {
      red_envelope: envelope, claims: [], user_claimed: malformed
    } }));
    f.action('重新加载', true); assert.equal(f.page.flow.canClaim(), false); assert.equal(f.posts(), 0);
  });
}

for (const confirmed of [true, false]) {
  test(`restart with an unavailable detail preserves the ${confirmed ? 'receipt' : 'pending state'} and only offers reads`, async t => {
    const f = await openEnvelope(t, req => req.method !== 'POST' ? detail(false) : confirmed ?
      creditJson({ error_msg: '', data: { red_envelope: envelope, amount: '2.30' } }) : creditJson({}, 503));
    f.action('领取红包', true)(); await settlePage(); assert.equal(f.posts(), 1); f.draw();
    if (confirmed) assert.doesNotMatch(f.labels(), /还没有领取记录/);
    f.disposePage();
    let online = false;
    const reopened = await openEnvelope(t, () => online ? detail(true) : creditJson({}, 503), f.disk);
    reopened.draw(); assert.match(reopened.labels(), confirmed ? /2\.30 LDC/ : /领取结果待确认/);
    assert.doesNotMatch(reopened.labels(), /暂时无法打开红包|点击领取|NaN|undefined/);
    const retry = reopened.action(confirmed ? '重试记录（仅查询）' : '查询领取结果', true);
    online = true; retry(); await settlePage();
    reopened.action('已领取', false); assert.equal(reopened.page.amount, '2.30');
    assert.equal(reopened.page.recordsStale, false); assert.equal(targetReads(reopened), 2); assert.equal(reopened.posts(), 0);
    if (confirmed) assert.equal(reopened.reads(), 1, 'record retry is a detail GET, not a login restart');
  });
}

test('real claim button: a double tap sends once, keeps the exact amount and restores confirmed state after restart', async t => {
  const result = creditDeferred();
  let claimed = false;
  const f = await openEnvelope(t, req => req.method === 'POST' ? result.promise : detail(claimed));
  const tap = f.action('领取红包', true);
  tap(); tap(); await settlePage();
  f.action('正在领取…', false);
  assert.equal(f.posts(), 1); assert.equal(targetReads(f), 1);
  assert.equal(f.Attempts.read('alice', id).state, 'pending');
  const post = f.wire.find(req => req.method === 'POST');
  assert.equal(post.url, claimUrl); assert.equal(post.body, '{"id":"18446744073709551614"}');
  claimed = true;
  result.resolve(creditJson({ error_msg: '', data: { red_envelope: envelope, amount: '2.30' } }));
  await settlePage();
  f.action('已领取', false);
  assert.equal(f.page.amount, '2.30'); assert.match(f.labels(), /2\.30 LDC/);
  assert.equal(f.Attempts.read('alice', id).state, 'confirmed'); assert.equal(f.Attempts.read('alice', id).amount, '2.30');
  assert.equal(f.page.recordsStale, false); assert.equal(f.posts(), 1); assert.equal(targetReads(f), 2);
  assert.deepEqual(trace(f), [['GET', identityUrl], ['GET', detailUrl], ['POST', claimUrl], ['GET', detailUrl]]);
  f.disposePage();
  // Omit the owner's server record on restart: only the durable receipt can
  // preserve confirmed state here; a fresh detail must not hide a lost write.
  const reopened = await openEnvelope(t, () => detail(false), f.disk);
  reopened.action('已领取', false);
  assert.equal(reopened.page.amount, '2.30'); assert.match(reopened.labels(), /2\.30 LDC/);
  assert.equal(reopened.Attempts.read('alice', id).state, 'confirmed');
  assert.equal(reopened.Attempts.read('alice', id).amount, '2.30');
  assert.equal(reopened.page.recordsStale, true); assert.equal(reopened.posts(), 0); assert.equal(targetReads(reopened), 1);
});

for (const failure of ['timeout', 'malformed success']) {
  test(`real claim button: ${failure} stays query-only across restart until the owner record arrives`, async t => {
    let claimed = false;
    const request = req => {
      if (req.method !== 'POST') return detail(claimed);
      if (failure === 'timeout') throw Object.assign(new Error('SDK request timed out'), { code: 2300028 });
      return { statusCode: 200, headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode('{').buffer };
    };
    const f = await openEnvelope(t, request);
    f.action('领取红包', true)(); await settlePage();
    f.action('查询领取结果', true);
    assert.equal(f.page.amount, ''); assert.equal(f.Attempts.read('alice', id).state, 'pending');
    assert.equal(f.posts(), 1); assert.equal(targetReads(f), 2);
    assert.equal(f.wire.find(req => req.method === 'POST').body, '{"id":"18446744073709551614"}');
    assert.deepEqual(trace(f), [['GET', identityUrl], ['GET', detailUrl], ['POST', claimUrl], ['GET', detailUrl]]);
    f.disposePage();
    const reopened = await openEnvelope(t, request, f.disk);
    assert.equal(reopened.Attempts.read('alice', id).state, 'pending'); assert.equal(reopened.page.amount, '');
    const query = reopened.action('查询领取结果', true);
    claimed = true; query(); await settlePage();
    reopened.action('已领取', false);
    assert.equal(reopened.page.amount, '2.30'); assert.match(reopened.labels(), /2\.30 LDC/);
    assert.equal(reopened.Attempts.read('alice', id).state, 'confirmed');
    assert.equal(reopened.Attempts.read('alice', id).amount, '2.30'); assert.equal(reopened.page.recordsStale, false);
    assert.equal(reopened.posts(), 0); assert.equal(targetReads(reopened), 2); assert.equal(reopened.reads(), 2);
    assert.deepEqual(trace(reopened), [['GET', identityUrl], ['GET', detailUrl], ['GET', identityUrl], ['GET', detailUrl]],
      'restart and result-query never re-dispatch a claim or round the uint64 ID');
  });
}
