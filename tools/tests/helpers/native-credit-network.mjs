import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TextEncoder, TextDecoder } from 'node:util';
import { uiFixture } from './arkui-vm.mjs';

export const creditOrigin = 'https://credit.linux.do';
export const creditCookie = 'linux_do_credit_session_id';
export const creditJson = (value, statusCode = 200, headers = {}) => ({ statusCode,
  headers: { 'content-type': 'application/json', ...headers }, body: new TextEncoder().encode(JSON.stringify(value)).buffer });
export const creditIdentity = (username = 'Alice') => ({ error_msg: '', data: { username,
  nickname: 'Alice', trust_level: 2, available_balance: '12345678901234567890.01', community_balance: '2.00',
  pending_balance: '0', remain_quota: '10', daily_limit: 20, total_receive: '3', total_payment: '1' } });
export const creditDeferred = () => { let resolve, reject; const promise = new Promise((yes, no) => {
  resolve = yes; reject = no;
}); return { promise, resolve, reject }; };
export const creditSettle = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };

export function creditFixture({ attemptDisk = new Map() } = {}) {
  const wire = [], lookups = [], closed = [], changes = [], assets = new Map(), invalidations = new Set();
  const attemptMemory = new Map(attemptDisk);
  const preferences = { getPreferencesSync: () => ({
    getSync: (key, fallback) => attemptMemory.get(key) ?? fallback,
    putSync: (key, value) => attemptMemory.set(key, value), deleteSync: key => attemptMemory.delete(key),
    async flush() { attemptDisk.clear(); for (const pair of attemptMemory) attemptDisk.set(...pair); }
  }) };
  const control = { owns: true, dns: { endpoint: 'https://dns.test/dns-query' },
    reply: () => creditJson(creditIdentity()), resolve: async () => ['192.0.2.42'] };
  const keyOf = attrs => new TextDecoder().decode(attrs.get('alias'));
  const asset = { Tag: { ALIAS: 'alias', SECRET: 'secret', RETURN_TYPE: 'return', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync' },
    ReturnType: { ALL: 'all' }, Accessibility: { DEVICE_FIRST_UNLOCKED: 'unlock' }, SyncType: { NEVER: 'never' },
    async query(attrs) { const row = assets.get(keyOf(attrs)); return row ? [new Map(row)] : []; },
    async add(attrs) { assets.set(keyOf(attrs), new Map(attrs)); },
    async update(attrs, update) { const row = assets.get(keyOf(attrs)); assert.ok(row); for (const pair of update) row.set(...pair); },
    async remove(attrs) { assets.delete(keyOf(attrs)); }
  };
  let serial = 0;
  const util = { TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } },
    TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) },
    generateRandomUUID: () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}` };
  class DohResolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); return control.resolve(endpoint, host); }
    cancelPending() {} dispose() {}
  }
  const rcp = { Request: class { constructor(url, method, headers, body) {
    Object.assign(this, { url, method, headers, body });
  } }, createSession({ requestConfiguration: sessionConfiguration }) { const index = closed.length; closed.push(false);
    return { cancel(request) { request.cancelled = true; }, close() { closed[index] = true; }, async fetch(request) {
        const requestConfiguration = request.configuration ?? sessionConfiguration;
      wire.push({ ...request, sdkRequest: request, configuration: requestConfiguration }); return control.reply(request);
    } };
  } };
  const f = uiFixture({ util, asset, rcp, DohResolver, preferences, Uint8Array, ArrayBuffer, Log: { i() {} },
    LinuxDoConstants: { CREDIT_BASE_URL: creditOrigin, CREDIT_HOME_URL: creditOrigin + '/home',
      CREDIT_SESSION_COOKIE: creditCookie } });
  for (const path of ['services/network/NetworkTypes', 'services/network/NetworkResults',
    'services/network/PublicDnsPolicy', 'services/network/ChallengeDetector', 'models/CreditHistory',
    'services/credit/RedEnvelopeLink', 'services/credit/LdcCreditParser', 'services/credit/LdcCreditService',
    'services/session/NativeCredentialVault']) f.load(path);
  for (const path of ['services/network/NativeRcpTransport', 'services/network/NativeCreditClient',
    'services/session/NativeCreditSession']) {
    if (existsSync(new URL('../../../entry/src/main/ets/' + path + '.ets', import.meta.url))) f.load(path);
  }
  const Client = f.run('typeof NativeCreditClient === "undefined" ? undefined : NativeCreditClient');
  const Session = f.run('typeof NativeCreditSession === "undefined" ? undefined : NativeCreditSession');
  const subscribe = callback => { invalidations.add(callback); return () => invalidations.delete(callback); };
  const makeClient = (credential = { sessionId: 'credit-A' }) => {
    assert.equal(typeof Client, 'function', 'native Credit client must replace hidden-Web requests');
    return new Client(credential, () => control.dns, () => control.owns, value => changes.push(value), subscribe);
  };
  const makeSession = () => {
    assert.equal(typeof Session, 'function', 'independent native Credit session must exist');
    return new Session(() => control.dns, () => control.owns, undefined, subscribe);
  };
  return { f, control, wire, closed, lookups, changes, invalidations, assets, attemptDisk, makeClient, makeSession,
    vault: id => new (f.run('NativeCredentialVault'))('credit', id),
    invalidate() { for (const callback of [...invalidations]) callback(); } };
}
