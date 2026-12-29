import assert from 'node:assert/strict';
import test from 'node:test';
import { creditPageFixture, creditOk, creditFailure, deferredCredit, flushCredit } from './helpers/credit-page-vm.mjs';

const id = '18446744073709551614';
const envelope = {
  id, type: 'random', creator_username: 'sender', status: 'active',
  total_amount: '12.00', remaining_amount: '10.00', total_count: 6, remaining_count: 5,
  expires_at: '2099-01-01T00:00:00Z'
};
const mine = { id: '124', red_envelope_id: id, username: 'alice', amount: '2.30', claimed_at: '2026-12-23T00:00:00Z' };
const reply = data => creditOk(JSON.stringify({ error_msg: '', data }));
const detail = claimed => reply({ red_envelope: envelope, claims: claimed ? [mine] : [], user_claimed: claimed ? mine : null });

// Use the actual page, owner checks, attempt store, controller, service and JSON parser.
// Only the Credit transport and platform APIs are simulated; never send live claims.
async function openEnvelope(request, disk) {
  const f = creditPageFixture('RedEnvelopePage', { disk });
  for (const src of ['services/network/NetworkResults', 'services/credit/RedEnvelopeParser', 'services/credit/RedEnvelopeService']) {
    f.load(src);
  }
  const calls = [];
  f.page.envelopeId = id;
  f.page.bridge.requestRedEnvelope = async (target, claim) => {
    calls.push([target, claim]);
    return request(claim);
  };
  f.mount(); f.ready(); await flushCredit();
  const action = (label, enabled) => {
    f.nodes.length = 0; f.page.ActionBar();
    const button = f.nodes.find(n => n.name === 'Button');
    assert.equal(button.args[0], label);
    assert.equal(button.props.enabled, enabled);
    return button.props.onClick;
  };
  assert.deepEqual(calls, [[id, false]], 'opening an envelope only reads it');
  return { ...f, action, calls };
}

test('real claim button: a double tap sends once, keeps the exact amount and disables the claimed action', async () => {
  const result = deferredCredit();
  let claimed = false;
  const f = await openEnvelope(claim => claim ? result.promise : detail(claimed));
  const tap = f.action('领取红包', true);
  tap(); tap(); await flushCredit();
  f.action('正在领取…', false);
  assert.deepEqual(f.calls, [[id, false], [id, true]]);
  claimed = true;
  result.resolve(reply({ red_envelope: envelope, amount: mine.amount }));
  await flushCredit();
  f.action('已领取', false);
  f.page.EnvelopeCard(f.page.detail);
  assert.match(f.labels(), /2\.30 LDC/);
  assert.deepEqual(f.calls, [[id, false], [id, true], [id, false]]);
  f.page.aboutToDisappear();
  const reopened = await openEnvelope(() => detail(true), f.disk);
  reopened.action('已领取', false);
  reopened.page.aboutToDisappear();
});

for (const failure of ['timeout', 'malformed success']) {
  test(`real claim button: ${failure} stays query-only across restart until the owner record arrives`, async () => {
    let claimed = false;
    const request = claim => claim ? (failure === 'timeout' ? creditFailure(0) : creditOk('{')) : detail(claimed);
    const f = await openEnvelope(request);
    f.action('领取红包', true)(); await flushCredit();
    f.action('查询领取结果', true);
    assert.deepEqual(f.calls, [[id, false], [id, true], [id, false]]);
    f.page.aboutToDisappear();
    const reopened = await openEnvelope(request, f.disk);
    claimed = true;
    reopened.action('查询领取结果', true)(); await flushCredit();
    reopened.action('已领取', false);
    assert.equal(reopened.page.amount, mine.amount);
    assert.deepEqual(reopened.calls, [[id, false], [id, false]]);
    reopened.page.aboutToDisappear();
  });
}
