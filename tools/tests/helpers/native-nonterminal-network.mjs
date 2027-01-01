import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';
import { readEts, uiFixture } from './arkui-vm.mjs';

export const cookie = { mode: 'cookie', authToken: 'account-A', sessionCookie: 'session-A' };
export const apiKey = { mode: 'user-api-key', key: 'explicit-key-A', clientId: 'registered-client-A' };
export const expired = ['_t=; Max-Age=0; Path=/; Secure',
  '_forum_session=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure'];
export const mediaUrl = 'https://linux.do/uploads/short-url/movie.mp4';
export const clientId = '0123456789abcdef0123456789abcdef';
export const channels = [{ name: '/notification/42', position: -1 }];
export const deferred = () => Promise.withResolvers();
export const tick = () => new Promise(resolve => setImmediate(resolve));
export const json = (value, statusCode = 200, headers = {}) => ({ statusCode,
  headers: { 'content-type': 'application/json', ...headers },
  body: new TextEncoder().encode(JSON.stringify(value)).buffer });
export const binary = () => ({ statusCode: 200, headers: { 'content-type': 'video/mp4' },
  body: Uint8Array.from([1, 2, 3]).buffer });

export const productionModules = [
  'services/network/NetworkTypes', 'services/network/NetworkResults', 'services/network/PublicDnsPolicy',
  'services/network/ChallengeDetector', 'services/network/DiscourseErrors', 'services/network/PublicReadTask', 'services/network/DohResolver',
  'services/network/NativeRcpTransport', 'services/network/NativeMediaAddress',
  'services/network/NativeBinaryTransport', 'services/network/NativeMediaRcpPort',
  'services/content/html/HtmlLexer', 'services/message/ForumBootstrapParser',
  'services/network/NativeMessageBusRcpPort', 'services/network/NativeRcpClient',
  'services/web/CookieProbe', 'common/utils/NameCollator', 'services/auth/SessionVerdict',
  'services/auth/AuthService', 'services/session/NativeCredentialVault', 'services/session/NativeForumSession'
];

// No Root dependency and no fabricated client/session/vault outcomes. The only
// doubles are the Asset and RCP SDK boundaries (plus ArkTS encoding/UUID APIs).
// DNS is explicitly OFF for this fixture, not downgraded after a failure. The
// real resolver is loaded; its NetworkKit boundary forbids accidental network.
export async function fixture(t, credential = cookie) {
  const rows = new Map(), assetOps = [], wire = [], storageErrors = [], challenges = [], timers = new Map();
  const invalidations = new Set(), sessions = new Set();
  const state = { owns: true, site: 1 };
  const control = { reply: request => {
    if (request.url.endsWith('/session/current.json')) return json({ current_user: { id: 42, username: 'alice' } });
    if (request.url.endsWith('/session/csrf.json')) return json({ csrf: 'csrf-token' });
    if (request.url === 'https://linux.do/') return {
      statusCode: 200, headers: { 'content-type': 'text/html' }, body: new TextEncoder().encode(
        `<html><div id="data-preloaded" data-preloaded='${JSON.stringify({
          currentUser: JSON.stringify({ id: 42 }), siteSettings: JSON.stringify({ long_polling_base_url: '/' })
        })}'></div></html>`).buffer
    };
    return request.destination ? binary() : json({ success: 'OK' });
  } };
  const normalReply = control.reply;
  const decode = value => new TextDecoder().decode(value);
  const alias = attrs => decode(attrs.get('alias'));
  const absent = () => Object.assign(new Error('missing'), { code: 24000002 });
  const asset = {
    Tag: { ALIAS: 'alias', SECRET: 'secret', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync', RETURN_TYPE: 'return' },
    ReturnType: { ALL: 1 }, Accessibility: { DEVICE_FIRST_UNLOCKED: 2 }, SyncType: { NEVER: 0 },
    async query(attrs) {
      const row = rows.get(alias(attrs));
      if (!row) throw absent();
      return [new Map(row)];
    },
    async add(attrs) {
      const id = alias(attrs);
      assert.equal(rows.has(id), false, 'SDK add cannot overwrite a record');
      assert.equal(attrs.get('access'), 2);
      assert.equal(attrs.get('sync'), 0);
      assert.ok(attrs.get('secret').length > 0 && attrs.get('secret').length <= 1024);
      rows.set(id, new Map(attrs));
      assetOps.push(['add', id]);
    },
    async update(attrs, changes) {
      const id = alias(attrs), row = rows.get(id);
      if (!row) throw absent();
      row.set('secret', changes.get('secret'));
      assetOps.push(['update', id]);
    },
    async remove(attrs) {
      const id = alias(attrs);
      if (!rows.delete(id)) throw absent();
      assetOps.push(['remove', id]);
    }
  };
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    MultipartForm: class { constructor(fields) { this.fields = fields; } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const handle = { closed: 0, cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { this.closed++; }, async fetch(request) {
        const config = request.configuration ?? sessionConfiguration;
        const row = { ...request, config, handle };
        wire.push(row);
        const reply = await control.reply(row);
        config.tracing?.httpEventsHandler?.onStatusCodeReceive?.(reply.statusCode, request);
        config.tracing?.httpEventsHandler?.onHeaderReceive?.(reply.headers, request);
        if (request.destination && reply.body?.byteLength) request.destination(reply.body);
        return reply;
      } };
      return handle;
    }
  };
  let timerId = 0;
  const f = uiFixture({ rcp, asset, Uint8Array, ArrayBuffer,
    http: { createHttp() { throw new Error('unexpected NetworkKit access: fixture DNS is explicitly off'); } },
    setTimeout(callback, ms) { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    util: { generateRandomUUID: randomUUID, Type: { BASIC: 0 },
      Base64Helper: class { decodeSync(value) { return Uint8Array.from(Buffer.from(value, 'base64')); } },
      TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } },
      TextDecoder: { create: () => ({ decodeToString: decode }) } }
  });
  for (const path of productionModules) {
    const source = readEts(path);
    const names = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => { ${source
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '')}
      return { ${names.join(', ')} }; })()`));
  }
  const makeSession = () => {
    const site = state.site;
    const session = new f.context.NativeForumSession(() => '', () => state.owns && state.site === site,
      (...args) => challenges.push(args), () => storageErrors.push('storage-error'),
      listener => { invalidations.add(listener); return () => invalidations.delete(listener); });
    sessions.add(session);
    return session;
  };
  const vault = new f.context.NativeCredentialVault('forum', '42');
  await vault.save(JSON.stringify(credential));
  const session = makeSession();
  t.after(() => { for (const item of sessions) item.dispose(); assert.equal(timers.size, 0); });
  const ready = await session.restore('42');
  assert.equal(ready.state, 'ready', 'fixture must verify a real restored native session');
  assert.ok(ready.client instanceof f.context.NativeRcpClient);
  const authority = session.verifiedAuthority(ready.client);
  assert.equal(authority?.owns(), true);
  const sink = () => {
    const attempts = [];
    return { attempts, reset() { attempts.push([]); }, write(data) { attempts.at(-1).push(...new Uint8Array(data)); } };
  };
  return { ...f, session, client: ready.client, authority, vault, wire, rows, assetOps, state, control,
    normalReply, storageErrors, challenges, timers, makeSession, sink,
    invalidate() { for (const listener of [...invalidations]) listener(); } };
}

export async function atWire(h, path) {
  for (let tries = 0; tries < 50; tries++) {
    const row = h.wire.find(value => value.url.endsWith(path));
    if (row) return row;
    await tick();
  }
  assert.fail(`expected SDK dispatch for ${path}`);
}
