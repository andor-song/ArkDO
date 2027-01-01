import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCreditPage, settlePage } from './helpers/native-credit-page.mjs';
import { creditDeferred, creditIdentity, creditJson } from './helpers/native-credit-network.mjs';
import { clickCredit, creditButton, creditDaily } from './helpers/native-credit-scenarios.mjs';

// A full VM redraw normally discards the two captures that survive a READY refresh in ArkUI:
// by-value builder arguments and the item of a retained ForEach key. Replay the real builders
// with those inputs, leaving reads of live page state (including the chart maximum) dynamic.
function retainReadyInputs({ page, context }) {
  const slots = new Map();
  let epoch, rows = new Map();
  for (const name of ['BalanceCard', 'MetricCell']) {
    const build = page[name].bind(page);
    page[name] = (...args) => {
      if (epoch !== page.actionEpoch) {
        epoch = page.actionEpoch;
        slots.clear(); rows.clear();
      }
      const slot = name === 'MetricCell' ? args[0] : name;
      if (!slots.has(slot)) slots.set(slot, args);
      return build(...slots.get(slot));
    };
  }
  const forEach = context.ForEach;
  context.ForEach = (items, render, key) => {
    if (items !== page.dailyStats) return forEach(items, render, key);
    const next = new Map();
    items.forEach((item, index) => {
      const id = key(item, index);
      next.set(id, rows.get(id) ?? item);
      render(next.get(id), index);
    });
    rows = next;
  };
}

const user = 'https://credit.linux.do/api/v1/oauth/user-info';
const daily = 'https://credit.linux.do/api/v1/dashboard/stats/daily?days=7';
const first = ['11.01', '12.02', '13.03', '14.04', '15'];
const second = ['21.01', '22.02', '23.03', '24.04', '25'];
const third = ['31.01', '32.02', '33.03', '34.04', '35'];
const day = (income, expense) => creditDaily([
  { date: '2026-12-03', income: '4.00', expense: '0' },
  { date: '2026-12-04', income, expense }
]);

function balance(n) {
  const body = creditIdentity();
  Object.assign(body.data, { available_balance: `${n}1.01`, community_balance: `${n}2.02`,
    pending_balance: `${n}3.03`, remain_quota: `${n}4.04`, daily_limit: n * 10 + 5 });
  return creditJson(body);
}

function serve(f, info, stats) {
  f.control.reply = req => req.url === user ? info : stats;
}

async function mounted(t) {
  const f = nativeCreditPage();
  t.after(() => f.page.aboutToDisappear());
  f.load('common/utils/LdcFormat');
  retainReadyInputs(f);
  await f.seed();
  serve(f, balance(1), day('10.12', '1.75'));
  f.mount(); await settlePage();
  rendered(f, first, ['共 +14.12', '12-04', '-1.75', '+10.12'], '39.5%');
  return f;
}

function rendered(f, balances, latest, otherWidth) {
  f.draw();
  const amounts = f.labels().split('\n').filter(s => /^(?:[\d+-]|共 \+)/.test(s));
  const bars = f.nodes.filter(n => n.name === 'Column' && n.props.backgroundColor === 'app.color.ldc_income');
  assert.deepEqual({ amounts, widths: bars.map(n => n.props.width) }, {
    amounts: [...balances, ...latest, '12-03', '+4'], widths: ['100%', otherWidth]
  });
  assert.equal(f.nodes.some(n => ['CreditLoginView', 'LdcCreditWebHost', 'Web'].includes(n.name)), false);
}

function traffic(f, urls) {
  assert.deepEqual(f.wire.map(req => [req.method, req.url]), urls.map(url => ['GET', url]));
  assert.equal(f.lookups.length, urls.length);
  assert.equal(f.timers.size, 0);
}

test('same-owner refresh replaces all five amounts, same-date rows and both bar widths in the mounted card', async t => {
  const f = await mounted(t), epoch = f.page.actionEpoch;
  const refresh = creditButton(f, '刷新余额').props.onClick, held = creditDeferred();
  serve(f, held.promise, day('20.12', '2.75'));
  refresh(); refresh(); await settlePage();
  assert.equal(creditButton(f, '刷新余额').props.enabled, false);
  assert.match(f.labels(), /正在刷新余额/);
  rendered(f, first, ['共 +14.12', '12-04', '-1.75', '+10.12'], '39.5%');
  traffic(f, [user, daily, user]);
  held.resolve(balance(2)); await settlePage();
  assert.equal(f.Session.getCachedInfo().availableBalance, '21.01');
  assert.equal(f.page.actionEpoch, epoch);
  rendered(f, second, ['共 +24.12', '12-04', '-2.75', '+20.12'], '19.9%');
  assert.doesNotMatch(f.labels(), /正在刷新余额|正在更新统计|上次记录/);
  traffic(f, [user, daily, user, daily]);
});

test('failed daily refresh keeps labeled rows under new balances; retry replaces only stats and old taps expire', async t => {
  const f = await mounted(t), epoch = f.page.actionEpoch;
  const refresh = creditButton(f, '刷新余额').props.onClick;
  serve(f, balance(2), day('20.12', '2.75'));
  refresh(); await settlePage(); f.draw();
  const held = creditDeferred(), previous = ['12-04', '-2.75', '+20.12'];
  serve(f, balance(3), held.promise);
  refresh(); await settlePage();
  rendered(f, third, previous, '19.9%');
  assert.match(f.labels(), /正在更新统计/);
  held.resolve(creditJson({}, 503)); await settlePage();
  rendered(f, third, previous, '19.9%');
  assert.match(f.labels(), /以下为上次记录，尚未更新/);
  const retry = creditButton(f, '重试统计');
  assert.equal(retry.props.enabled, true);
  const recovery = creditDeferred();
  serve(f, balance(4), recovery.promise);
  retry.props.onClick(); retry.props.onClick(); await settlePage();
  rendered(f, third, previous, '19.9%');
  assert.match(f.labels(), /正在更新统计/);
  recovery.resolve(day('40.12', '4.75')); await settlePage();
  rendered(f, third, ['共 +44.12', '12-04', '-4.75', '+40.12'], '10%');
  assert.doesNotMatch(f.labels(), /正在更新统计|上次记录/);
  assert.equal(f.page.actionEpoch, epoch);
  const requests = [user, daily, user, daily, user, daily, daily];
  traffic(f, requests);

  // Even when both actions are available again, their old callbacks cannot borrow the new epoch.
  serve(f, balance(3), creditJson({}, 503));
  f.hide(); f.show(); await settlePage();
  assert.equal(creditButton(f, '刷新余额').props.enabled, true);
  assert.equal(creditButton(f, '重试统计').props.enabled, true);
  refresh(); retry.props.onClick(); await settlePage();
  traffic(f, [...requests, user, daily]);
});

test('same-date changes to expense alone or income alone each replace the rendered row', async t => {
  const f = await mounted(t);
  serve(f, balance(1), day('10.12', '0'));
  await clickCredit(f, '刷新余额');
  rendered(f, first, ['共 +14.12', '12-04', '+10.12'], '39.5%');
  serve(f, balance(1), day('20.12', '0'));
  await clickCredit(f, '刷新余额');
  rendered(f, first, ['共 +24.12', '12-04', '+20.12'], '19.9%');
  traffic(f, [user, daily, user, daily, user, daily]);
});
