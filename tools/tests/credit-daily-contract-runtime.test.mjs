import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const row = { date: '2026-12-23', income: '12345678901234567890.01', expense: '0.00' };
const body = (data, error_msg = '') => JSON.stringify({ error_msg, data });
const ok = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
function fixture() {
  const f = uiFixture({ LinuxDoConstants: { CREDIT_HOME_URL: 'https://credit.linux.do/home' }, Log: { i() {} } });
  f.load('services/network/NetworkTypes'); f.load('services/credit/LdcCreditParser');
  f.load('services/credit/LdcCreditService');
  return { ...f, parser: f.run('LdcCreditParser'), Service: f.run('LdcCreditService') };
}

test('Credit daily stats require an explicitly successful business envelope', () => {
  const f = fixture();
  for (const text of [body([], 'temporary error'), JSON.stringify({ data: [] }), 'null', '[]', '<html>login</html>']) {
    assert.equal(f.parser.parseDailyStats(text), null, text);
  }
  assert.equal(f.parser.parseDailyStats(body([])).length, 0, 'an authoritative empty result is still valid');
});

test('malformed daily rows never throw or silently invent zero amounts', () => {
  const f = fixture();
  for (const item of [null, 1, 'row', {}, { ...row, date: 123 }, { ...row, date: '2026-02-30' },
    { ...row, date: '2026-13-01' }, { ...row, income: null }, { ...row, income: 3 },
    { ...row, expense: '' }, { ...row, expense: 'NaN' }, { date: row.date }]) {
    assert.equal(f.parser.parseDailyStats(body([item])), null, JSON.stringify(item));
  }
});

test('valid daily stats preserve exact decimal strings and date order', () => {
  const f = fixture(), result = f.parser.parseDailyStats(body([row, { date: '2024-02-29', income: '0', expense: '1.20' }]));
  assert.equal(result[0].date, row.date); assert.equal(result[0].income, row.income);
  assert.equal(result[1].expense, '1.20');
});

test('daily-stat challenges stay in the Credit recovery flow, never the main forum coordinator', async () => {
  const f = fixture(), calls = [];
  const challenge = { success: false, statusCode: 403, challengeState: 'required',
    error: { code: 'challenge_required', message: 'verification needed', requiresChallenge: true } };
  const service = new f.Service({ getJsonWithHeaders: async (...args) => { calls.push(args); return challenge; } });
  const result = await service.getDailyStats(7);
  assert.equal(result.success, false); assert.equal(result.statusCode, 403);
  assert.equal(result.challengeState, 'required'); assert.equal(result.error.requiresChallenge, true);
  assert.equal(result.error.code, 'challenge_required');
  assert.equal(calls[0][0], '/api/v1/dashboard/stats/daily?days=7');
  assert.equal(calls[0][2], 'https://credit.linux.do/home');
  assert.equal(calls[0][3]?.notifyChallenge, false);
});

test('daily service returns validated statistics without losing decimal precision', async () => {
  const f = fixture();
  const service = new f.Service({ getJsonWithHeaders: async () => ok(body([row])) });
  const result = await service.getDailyStats(7);
  assert.equal(result.success, true); assert.equal(result.challengeState, 'none');
  assert.equal(result.data[0].income, row.income); assert.equal(result.data[0].expense, row.expense);
});

test('daily service returns a controlled failure for malformed responses', async () => {
  const f = fixture();
  for (const data of [body([null]), body([], 'temporary error')]) {
    const service = new f.Service({ getJsonWithHeaders: async () => ok(data) });
    assert.equal((await service.getDailyStats(7)).success, false);
  }
});

test('daily service converts a rejected bridge request to a retryable failure', async () => {
  const f = fixture();
  const service = new f.Service({ getJsonWithHeaders: async () => { throw new Error('request executor disposed'); } });
  const result = await service.getDailyStats(7);
  assert.equal(result.success, false); assert.equal(result.error.requiresChallenge, false);
});

test('credit identity check settles on disconnect so confirmation and login can be retried', async () => {
  const f = fixture();
  let calls = 0;
  const service = new f.Service({ async getCreditSession() {
    if (++calls === 1) throw new Error('transport disposed');
    return ok(body({ username: 'Alice', available_balance: '123.45' }));
  } });
  const failed = await service.getUserInfo();
  assert.equal(failed.success, false);
  assert.equal(failed.error.failureKind, 'transport');
  assert.equal(failed.error.requiresChallenge, false);
  assert.equal(failed.data, undefined);
  assert.equal(calls, 1);
  const next = await service.getUserInfo();
  assert.equal(next.data.username, 'Alice');
  assert.equal(next.data.availableBalance, '123.45');
});

test('an invalid Credit balance or empty account cannot establish a successful owner check', async () => {
  const f = fixture();
  for (const user of [{ username: ' ' }, { username: 'alice', available_balance: null },
    { username: 'alice', available_balance: 'not a balance' }, { username: 'alice', pending_balance: {} }]) {
    const service = new f.Service({ getCreditSession: async () => ok(body(user)) });
    assert.equal((await service.getUserInfo()).success, false, JSON.stringify(user));
  }
});
