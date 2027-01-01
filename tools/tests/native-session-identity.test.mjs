import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

// Real session verification and current-user mapping; only the platform network
// and credential-store boundaries are synthetic. Cookie presence cannot grant an identity.
function fixture() {
  const slots = new Map(), wire = [], made = [];
  const user = { id: 104, username: 'alice', name: '爱丽丝', avatar_template: '/avatar/{size}.png',
    all_unread_notifications_count: 8, unread_notifications: 2, unread_high_priority_notifications: 3,
    draft_count: 4, trust_level: 3, moderator: true, sidebar_category_ids: [2, -1, 7],
    sidebar_tags: [{ id: 2, name: 'Beta' }, { id: 1, name: 'Alpha' }, { name: 'private', pm_only: true }] };
  const control = { owns: true, reply: async () => ({ success: true, statusCode: 200,
    challengeState: 'none', data: JSON.stringify({ current_user: user }) }) };
  class NativeRcpClient {
    constructor(credential, dns, owns, challenge, update) {
      Object.assign(this, { credential, owns, update, closed: false }); made.push(this);
    }
    async getJson(path, options) { wire.push([path, options]); return control.reply(); }
    dispose() { this.closed = true; }
  }
  class NativeCredentialVault {
    constructor(domain, id) { this.key = `${domain}:${id}`; }
    async load() { return slots.get(this.key); }
    async save(value, owns) {
      if (control.storageError) throw Error('store unavailable');
      if (!owns()) throw Error('cancelled');
      slots.set(this.key, value);
    }
    async clear(owns) { if (!owns || owns()) slots.delete(this.key); }
  }
  const f = uiFixture({ NativeRcpClient, NativeCredentialVault,
    nativeForumCredentialValid: credential => credential?.mode === 'cookie' && !!credential.authToken,
    NameCollator: { compare: (a, b) => a.localeCompare(b) } });
  for (const [path, names] of [
    ['network/NetworkTypes', ['ChallengeState', 'NetworkErrorCode', 'NetworkFailureKind']],
    ['network/NetworkResults', ['forwardFailure', 'unexpectedResponse']],
    ['web/CookieProbe', ['CookiePresence']],
    ['auth/SessionVerdict', ['judgeSession', 'isTokenDeclaredDead']],
    ['auth/AuthService', ['AuthService']], ['session/NativeForumSession', ['NativeForumSession']]
  ]) {
    const source = readEts('services/' + path)
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
    Object.assign(f.context, f.run(`(() => { ${source}; return { ${names.join(', ')} }; })()`));
  }
  const session = f.run('new NativeForumSession(() => undefined, () => true)');
  return { session, user, control, slots, wire, made };
}

test('verified native restore returns the full authoritative current user, not a cached/id-only identity', async () => {
  const f = fixture();
  f.slots.set('forum:104', '{"mode":"cookie","authToken":"stored"}');
  const result = await f.session.restore('104');
  assert.equal(result.state, 'ready');
  assert.deepEqual(JSON.parse(JSON.stringify(result.user)), { id: 104, username: 'alice', displayName: '爱丽丝',
    avatarTemplate: '/avatar/{size}.png', unreadNotifications: 8, unreadHighPriorityNotifications: 3,
    draftCount: 4, trustLevel: 3, admin: false, moderator: true,
    sidebarCategoryIds: [2, 7], sidebarTags: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }] });
  assert.deepEqual(JSON.parse(JSON.stringify(f.wire)), [['/session/current.json', { notifyChallenge: false }]]);
});

for (const current_user of [{ id: 104 }, { id: 104, username: '' }, { id: 0, username: 'alice' },
  { id: 1.5, username: 'alice' }, { id: 9007199254740992, username: 'alice' }]) {
  test(`invalid native identity never publishes a client or secret: ${JSON.stringify(current_user)}`, async () => {
    const f = fixture();
    f.control.reply = async () => ({ success: true, statusCode: 200, challengeState: 'none',
      data: JSON.stringify({ current_user }) });
    const result = await f.session.adoptVisibleLogin('104', '_t=chosen');
    assert.equal(result.state, 'unavailable');
    assert.equal(result.client, undefined);
    assert.equal(f.slots.size, 0);
    assert.equal(f.made[0].closed, true);
  });
}

test('a transient 403 rejection preserves saved credentials instead of treating the token as dead', async () => {
  const f = fixture();
  const secret = '{"mode":"cookie","authToken":"stored"}';
  f.slots.set('forum:104', secret);
  f.control.reply = async () => ({ success: false, statusCode: 403, challengeState: 'none', loggedOutByServer: true });
  assert.equal((await f.session.restore('104')).state, 'unavailable');
  assert.equal(f.slots.get('forum:104'), secret);
  assert.equal(f.made[0].closed, true);
});

test('an ambiguous 404 is not credential destruction, while explicit anonymous and dead-token responses are', async () => {
  const f = fixture();
  const secret = '{"mode":"cookie","authToken":"stored"}';
  for (const response of [
    { success: false, statusCode: 404, challengeState: 'none' },
    { success: true, statusCode: 200, challengeState: 'none', data: '{"current_user":null}' },
    { success: false, statusCode: 404, challengeState: 'none', loggedOutByServer: true }
  ]) {
    f.slots.set('forum:104', secret);
    f.control.reply = async () => response;
    const result = await f.session.restore('104');
    const anonymous = response.statusCode === 200 || response.loggedOutByServer === true;
    assert.equal(result.state, anonymous ? 'expired' : 'unavailable');
    assert.equal(f.slots.has('forum:104'), !anonymous);
    assert.equal(result.client, undefined);
  }
});

test('visible sign-in discovers the native identity before choosing its credential slot, with a single read', async () => {
  const f = fixture();
  assert.equal(typeof f.session.signIn, 'function', 'a visible login must not need a cached account identity');
  const result = await f.session.signIn('_t=chosen; cf_clearance=never-import');
  assert.equal(result.state, 'ready');
  assert.equal(result.user?.id, 104);
  assert.equal(result.user?.username, 'alice');
  assert.deepEqual([...f.slots.keys()], ['forum:104']);
  assert.deepEqual(JSON.parse(f.slots.get('forum:104')), { mode: 'cookie', authToken: 'chosen' });
  assert.deepEqual(JSON.parse(JSON.stringify(f.wire)), [['/session/current.json', { notifyChallenge: false }]]);
});

test('an abandoned visible sign-in cannot persist or publish its late identity', async () => {
  const f = fixture(), reply = Promise.withResolvers();
  assert.equal(typeof f.session.signIn, 'function');
  f.control.reply = () => reply.promise;
  const pending = f.session.signIn('_t=chosen');
  f.session.dispose();
  reply.resolve({ success: true, statusCode: 200, challengeState: 'none',
    data: JSON.stringify({ current_user: f.user }) });
  assert.equal((await pending).state, 'cancelled');
  assert.equal(f.slots.size, 0);
  assert.equal(f.made[0].closed, true);
});

test('visible sign-in does not grant an account if saving the verified secret fails', async () => {
  const f = fixture();
  assert.equal(typeof f.session.signIn, 'function');
  f.control.storageError = true;
  assert.equal((await f.session.signIn('_t=chosen')).state, 'storage-error');
  assert.equal(f.slots.size, 0);
  assert.equal(f.made[0].closed, true);
});
