import { TextEncoder, TextDecoder } from 'node:util';
import { readEts, uiFixture } from './arkui-vm.mjs';

const origin = 'https://linux.do';
const cookie = { mode: 'cookie', authToken: 'account-A', sessionCookie: 'session-A' };
const form = 'application/x-www-form-urlencoded';
const options = { notifyChallenge: false, referrer: `${origin}/t/topic/42` };
const json = (value, status = 200, headers = {}) => ({ statusCode: status,
  headers: { 'content-type': 'application/json', ...headers }, body: new TextEncoder().encode(JSON.stringify(value)).buffer });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject }; };

const invoke = (bridge, call, opts = options) => ['getJson', 'putJson'].includes(call.api)
  ? bridge[call.api](call.path, opts) : bridge[call.api](call.path, call.body, opts);

function fixture({ bind = true, credential = cookie, independentOwner = false } = {}) {
  const site = { epoch: 10, isLinuxDo: true }, state = { version: 1, active: true };
  const wire = [], web = [], lookups = [], challenges = [], guest = [];
  const control = { reply: () => json({ id: 8, success: 'OK' }) };
  class DohResolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); return ['192.0.2.42']; }
    cancelPending() {} dispose() {}
  }
  const rcp = {
    MultipartForm: class { constructor(fields) { this.fields = fields; } },
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      return { cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() {}, async fetch(request) {
        const requestConfiguration = request.configuration ?? sessionConfiguration;
        wire.push({ ...request, config: requestConfiguration });
        if (request.url.endsWith('/session/csrf.json')) return control.csrf ? control.csrf(request) : json({ csrf: 'native-csrf' });
        return control.reply(request);
      } };
    }
  };
  // Observe the forbidden SDK boundary even though VM loading strips module imports.
  // Any retained controller construction, Web mount or script access records and fails.
  const forbiddenWeb = name => new Proxy(function () {}, {
    get(_, property) { web.push(`${name}.${String(property)}`); throw new Error('Web SDK forbidden'); },
    apply() { web.push(name); throw new Error('Web SDK forbidden'); },
    construct() { web.push(name); throw new Error('Web SDK forbidden'); }
  });
  const f = uiFixture({ CurrentSite: site, SessionEventBus: { getCurrentVersion: () => state.version }, Log: { i() {} },
    AppConstants: { BASE_URL: origin, HOST: 'linux.do', get HAS_ACTIVE_SITE() { return state.active; } },
    rcp, DohResolver, Uint8Array, ArrayBuffer, webview: forbiddenWeb('webview'), Web: forbiddenWeb('Web'),
    util: { Type: { BASIC: 0 }, Base64Helper: class {
      decodeSync(value) { return Uint8Array.from(Buffer.from(value, 'base64')); }
      encodeToStringSync(value) { return Buffer.from(value).toString('base64'); }
    }, TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) } },
    ChallengeEventBus: { notifyChallengeRequired: (...args) => challenges.push(args) }
  });
  // RCP is an SDK wire double; DohResolver is a deterministic lookup stand-in,
  // not a full DoH implementation. Production modules retain their own lexical
  // scope (including private constants) while sharing their real exports.
  const load = (path, names) => {
    const code = readEts(path);
    const exports = names ?? [...code.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => { ${code.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '')}; return { ${exports.join(', ')} }; })()`));
  };
  load('common/constants/AppConstants', ['LINUX_DO_HOST']);
  for (const name of ['NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'PublicReadTask', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeRcpClient', 'NativeAccountReadRoute', 'PublicForumPath', 'StrictDohRequest',
    'PublicJsonRequest']) load('services/network/' + name);
  for (const name of ['PublicMedia', 'PublicPageValidator', 'PublicImageLoader']) load('services/topic/' + name);
  load('services/network/NativeForumClient');
  load('services/network/ArkWebNetworkBridge');
  const Client = f.run('NativeRcpClient');
  const makeClient = (auth = credential) => {
    const epoch = site.epoch, version = state.version;
    return new Client(auth, () => ({ endpoint: 'https://dns.test/dns-query' }),
      () => independentOwner || (epoch === site.epoch && version === state.version),
      (status, challenge) => challenges.push([status, challenge]));
  };
  const client = makeClient();
  const bridge = f.run('new ArkWebNetworkBridge()');
  if (bind) bridge.setNativeAccountReads(client);
  const setGuest = () => {
    const client = new (f.run('NativeForumClient'))(() => ({ endpoint: 'https://dns.test/dns-query' }));
    bridge.setPublicClient(client);
    return client;
  };
  return { f, bridge, client, makeClient, site, state, wire, web, lookups, challenges, guest, setGuest, control };
}

export { origin, cookie, form, options, json, deferred, invoke, fixture };
