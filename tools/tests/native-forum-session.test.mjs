import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

function fixture() {
  const writes = [], calls = [], made = [], changes = [];
  const slots = new Map();
  const config = { owns: true, probe: async () => ({ success: true, statusCode: 200, challengeState: 'none',
    data: '{"current_user":{"id":104,"username":"alice"}}' }) };
  class NativeRcpClient {
    constructor(credential, dns, owner, challenge, update) {
      Object.assign(this, { credential, dns, owner, challenge, update, closed: false });
      made.push(this);
    }
    async getJson(path, options) { calls.push([path, options.notifyChallenge]); return config.probe(); }
    dispose() { this.closed = true; }
  }
  class NativeCredentialVault {
    constructor(domain, id) { this.slot = `${domain}:${id}`; }
    async save(value, current) { if (current && !current()) throw Error('stale'); writes.push(this.slot); slots.set(this.slot, value); }
    async load() { return slots.get(this.slot); }
    async clear() { slots.delete(this.slot); }
  }
  const f = uiFixture({ NativeRcpClient, NativeCredentialVault, nativeForumCredentialValid(credential) {
    return credential.mode === 'cookie' && !!credential.authToken ||
      credential.mode === 'user-api-key' && !!credential.key && !!credential.clientId;
  } });
  f.load('services/network/NetworkTypes');
  f.load('services/network/NetworkResults');
  f.load('services/web/CookieProbe');
  f.load('services/auth/SessionVerdict');
  f.load('services/auth/AuthService');
  f.load('services/session/NativeForumSession');
  const Manager = f.run('NativeForumSession');
  const session = new Manager(() => '', () => config.owns,
    (...args) => changes.push(args));
  return { session, slots, writes, calls, made, changes, config };
}

const cookieHeader = '_t=chosen; _forum_session=session; cf_clearance=omit-this; partner=also-ignore';

test('visible login only commits supported cookies after proving the expected forum identity', async () => {
  const { session, slots, calls, made } = fixture();
  const result = await session.adoptVisibleLogin('104', cookieHeader);
  assert.equal(result.state, 'ready');
  assert.equal(result.client, made[0]);
  assert.deepEqual(calls, [['/session/current.json', false]]);
  assert.deepEqual(JSON.parse(slots.get('forum:104')), { mode: 'cookie', authToken: 'chosen', sessionCookie: 'session' });
  assert.equal(await session.adoptVisibleLogin('104', '_t=a; _t=b').then(value => value.state), 'unavailable');
  assert.equal(made.length, 1);
});

test('a mismatched identity or challenge never persists a candidate imported from the visible page', async () => {
  const { session, writes, made, config } = fixture();
  assert.equal((await session.adoptVisibleLogin('105', cookieHeader)).state, 'identity-mismatch');
  assert.equal(made[0].closed, true);
  config.probe = async () => ({ success: false, statusCode: 403, challengeState: 'required',
    error: { requiresChallenge: true } });
  assert.equal((await session.adoptVisibleLogin('104', cookieHeader)).state, 'challenge');
  assert.equal(made[1].closed, true);
  assert.deepEqual(writes, []);
});

test('a stale login cannot displace a newer account, and logout deletes only its associated secret', async () => {
  const { session, slots, made, config } = fixture();
  let reply;
  config.probe = () => new Promise(resolve => { reply = resolve; });
  const stale = session.adoptVisibleLogin('104', cookieHeader);
  const good = { success: true, statusCode: 200, challengeState: 'none', data: '{"current_user":{"id":104,"username":"alice"}}' };
  config.probe = async () => good;
  const accepted = await session.adoptApiKey('104', 'chosen-key', 'client');
  reply(good);
  assert.equal((await stale).state, 'cancelled');
  assert.equal(made[0].closed, true);
  assert.equal(JSON.parse(slots.get('forum:104')).mode, 'user-api-key');
  slots.set('forum:105', 'other');
  await session.logout('104');
  assert.equal(accepted.client.closed, true);
  assert.equal(slots.has('forum:104'), false);
  assert.equal(slots.get('forum:105'), 'other');
});

test('restore revalidates protected credentials without reusing unverified or revoked identities', async () => {
  const { session, slots, changes, config, writes } = fixture();
  slots.set('forum:104', '{"mode":"cookie","authToken":"stored-token"}');
  const restored = await session.restore('104');
  assert.equal(restored.state, 'ready');
  assert.equal(restored.client.credential.authToken, 'stored-token');
  restored.client.challenge(403, 'required');
  assert.deepEqual(changes, [[403, 'required']]);
  assert.equal(writes.length, 0);
  config.probe = async () => ({ success: false, statusCode: 404, challengeState: 'none', loggedOutByServer: true });
  assert.equal((await session.restore('104')).state, 'expired');
  assert.equal(slots.has('forum:104'), false);
  assert.equal(restored.client.closed, true);
});
