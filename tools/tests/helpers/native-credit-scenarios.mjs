import assert from 'node:assert/strict';
import { nativeCreditPage, rawEnvelope, settlePage } from './native-credit-page.mjs';
import { creditJson } from './native-credit-network.mjs';

// Scenario inputs at the raw SDK boundary; no normalized service results or
// substituted session/lifecycle/controller methods.
export function managedCreditPage(t, name = 'LdcCreditPage', options = {}) {
  const f = nativeCreditPage(name, options);
  t.after(() => f.page.aboutToDisappear());
  return f;
}
export function creditButton(f, label) {
  f.draw();
  const node = f.nodes.find(n => n.name === 'Button' && n.args[0] === label);
  assert.ok(node, `rendered button: ${label}`);
  return node;
}
export async function clickCredit(f, label) {
  creditButton(f, label).props.onClick();
  await settlePage();
}
export const cachedCreditUser = (username = 'Alice', balance = '10.00') => ({
  username, nickname: username, trustLevel: 2, availableBalance: balance,
  communityBalance: '2.00', pendingBalance: '0', remainQuota: '10',
  dailyLimit: '20', totalReceive: '3', totalPayment: '1'
});
export const creditDetail = (envelope = rawEnvelope()) =>
  creditJson({ error_msg: '', data: { red_envelope: envelope, claims: [] } });
export const creditHistory = (rows = [], page = 1, total = rows.length) =>
  creditJson({ error_msg: '', data: { page, page_size: 20, total, red_envelopes: rows } });
export const creditOrders = (orders = [], page = 1, total = orders.length) =>
  creditJson({ error_msg: '', data: { page, page_size: 20, total, orders } });
export const creditDaily = (rows = []) => creditJson({ error_msg: '', data: rows });
export const creditChallenge = (statusCode = 403) => ({ statusCode,
  headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
  body: new TextEncoder().encode('<html><title>Just a moment...</title></html>').buffer
});
