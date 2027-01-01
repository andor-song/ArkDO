import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { isIP } from 'node:net';
import { posix } from 'node:path';
import { TextEncoder, TextDecoder } from 'node:util';
import { readEts } from './arkui-vm.mjs';

// Hand-written SSR compatibility fixture, not captured authenticated site data.
export const connectCard = `<main class="page-content"><article class="card">
  <h2 class="card-title">信任三级</h2><div class="tl3-rings"><div class="tl3-ring">
  <div class="tl3-ring-circle" style="--val:45;--max:50"></div>
  <span class="tl3-ring-label">访问天数</span><span class="tl3-ring-current">45</span>
  <span class="tl3-ring-target">/ 50</span></div></div></article></main>`;
export const connectGreeting = (username = 'Alice') => `<h1>你好，测试用户 (${username}) 2级用户</h1>`;
export const connectHtml = (username = 'Alice') => `<!doctype html><html><head><title>Connect</title></head><body>${connectGreeting(username)}${connectCard}</body></html>`;
export const connectReply = (html = connectHtml(), statusCode = 200, headers = {}) => ({ statusCode,
  headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body: new TextEncoder().encode(html).buffer });
export const connectDeferred = () => { let resolve, reject; const promise = new Promise((yes, no) => {
  resolve = yes; reject = no;
}); return { promise, resolve, reject }; };
export const connectSettle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

let serial = 0;
const registry = globalThis.__arkdoConnectSdkFixtures ??= new Map();

function sdkDnsQuestion(url) {
  const query = Uint8Array.from(Buffer.from(new URL(url).searchParams.get('dns'), 'base64url'));
  const labels = []; let cursor = 12;
  while (query[cursor]) {
    const size = query[cursor++];
    labels.push(String.fromCharCode(...query.subarray(cursor, cursor + size))); cursor += size;
  }
  const type = new DataView(query.buffer).getUint16(cursor + 1);
  return { query, type, host: labels.join('.'), endpoint: url.replace(/[?&]dns=[^&]*$/, '') };
}

// Backward-compatible address injection is a simulated DNS HTTP server only.
// Real DohResolver/DnsWire still build/validate questions, decode these records,
// merge families, maintain caches/pending work, and own request destruction.
function sdkDnsResponse(question, addresses) {
  const records = addresses.filter(address => isIP(address) === (question.type === 1 ? 4 : 6)).map(address => {
    let bytes;
    if (question.type === 1) bytes = Buffer.from(address.split('.').map(Number));
    else {
      // URL normalizes embedded IPv4 into hex groups, without opening a socket.
      const [left, right = ''] = new URL(`https://[${address}]/`).hostname.slice(1, -1).split('::');
      const head = left ? left.split(':') : [], tail = right ? right.split(':') : [];
      const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
      bytes = Buffer.alloc(16); groups.forEach((group, i) => bytes.writeUInt16BE(parseInt(group, 16), i * 2));
    }
    const record = Buffer.alloc(12 + bytes.length);
    record.writeUInt16BE(0xc00c, 0); record.writeUInt16BE(question.type, 2); record.writeUInt16BE(1, 4);
    record.writeUInt32BE(60, 6); record.writeUInt16BE(bytes.length, 10); bytes.copy(record, 12);
    return record;
  });
  const body = Buffer.concat([question.query, ...records]);
  body[2] = 0x81; body[3] = 0x80; body.writeUInt16BE(records.length, 6);
  return { responseCode: 200, header: { 'content-type': 'application/dns-message' },
    result: Uint8Array.from(body).buffer, resultType: 2, cookies: '' };
}

export async function connectFixture() {
  const wire = [], lookups = [], dnsRequests = [], closed = [], assets = new Map(), invalidations = new Set();
  const control = { owns: true, readable: true, dns: { endpoint: 'https://dns.test/dns-query' },
    reply: () => connectReply(), resolve: async () => ['192.0.2.42'],
    dnsReply: async (url, _options) => {
      const question = sdkDnsQuestion(url);
      return sdkDnsResponse(question, await control.resolve(question.endpoint, question.host));
    },
    worker: async task => task.fn(...task.args), beforeWrite: async () => {}, beforeRead: async () => {} };
  const keyOf = attrs => new TextDecoder().decode(attrs.get('alias'));
  const asset = {
    Tag: { ALIAS: 'alias', SECRET: 'secret', RETURN_TYPE: 'return', ACCESSIBILITY: 'access', SYNC_TYPE: 'sync' },
    ReturnType: { ALL: 'all' }, Accessibility: { DEVICE_FIRST_UNLOCKED: 'unlock' }, SyncType: { NEVER: 'never' },
    async query(attrs) { await control.beforeRead(keyOf(attrs)); const row = assets.get(keyOf(attrs)); return row ? [new Map(row)] : []; },
    async add(attrs) { await control.beforeWrite(keyOf(attrs)); assets.set(keyOf(attrs), new Map(attrs)); },
    async update(attrs, update) { await control.beforeWrite(keyOf(attrs)); const row = assets.get(keyOf(attrs));
      assert.ok(row); for (const pair of update) row.set(...pair); },
    async remove(attrs) { await control.beforeWrite(keyOf(attrs)); assets.delete(keyOf(attrs)); }
  };
  let uuid = 0;
  const util = {
    TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } },
    TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes) }) },
    Type: { BASIC: 0 }, Base64Helper: class {
      encodeToStringSync(bytes, type = 0) { assert.equal(type, 0); return Buffer.from(bytes).toString('base64'); }
    },
    generateRandomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`
  };
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 2 },
    createHttp() {
      const record = { autoCookie: undefined, destroyed: false, destroyCount: 0, completed: false };
      dnsRequests.push(record);
      return { enableAutoCookie(enabled) { record.autoCookie = enabled; },
        destroy() { record.destroyed = true; record.destroyCount++; },
        async request(url, options) {
          Object.assign(record, { url, options });
          try {
            const { endpoint, host, type } = sdkDnsQuestion(url);
            Object.assign(record, { endpoint, host, type });
            // Preserve the old one-entry-per-pair trace for existing consumers;
            // dnsRequests is the authoritative per-family SDK request record.
            if (type === 1) lookups.push([endpoint, host]);
            return await control.dnsReply(url, options);
          } finally { record.completed = true; }
        }
      };
    } };
  const rcp = { Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession({ requestConfiguration: sessionConfiguration }) { const index = closed.length; closed.push(false);
      return { cancel(request) { this.cancelled = (this.cancelled ?? 0) + 1; }, close() { closed[index] = true; }, async fetch(request) {
        const requestConfiguration = request.configuration ?? sessionConfiguration;
        wire.push({ ...request, configuration: requestConfiguration }); return control.reply(request);
      } };
    } };
  const taskpool = { Task: class { constructor(fn, ...args) { this.fn = fn; this.args = args; } },
    execute: (task, options) => { assert.deepEqual(options, { timeout: 5000 }); return control.worker(task); } };
  const id = ++serial;
  registry.set(id, { util, asset, rcp, taskpool, http });
  const sdk = `data:text/javascript;base64,${Buffer.from(`const b=globalThis.__arkdoConnectSdkFixtures.get(${id}); export const {util,asset,rcp,taskpool,http}=b;`).toString('base64')}`;
  const urls = new Map();
  function moduleUrl(path) {
    if (urls.has(path)) return urls.get(path);
    let source = readEts(path).replace(/^@Concurrent\s*$/gm, '');
    // ArkTS emits no imports for interfaces/types. Node's eraser preserves
    // ordinary import syntax, so erase only those declared type-only exports.
    source = source.replace(/import\s*\{([^}]+)\}\s*from\s*(['"])([^'"]+)\2\s*;/g,
      (whole, names, quote, dependency) => {
        const declarations = dependency.startsWith('@kit.') ? '' : readEts(posix.join(posix.dirname(path), dependency));
        const runtime = names.split(',').map(name => name.trim()).filter(name => name && name !== 'BusinessError' &&
          !new RegExp(`export (?:interface|type) ${name}\\b`).test(declarations));
        return runtime.length ? `import {${runtime.join(',')}} from ${quote}${dependency}${quote};` : '';
      });
    source = stripTypeScriptTypes(source, { mode: 'transform' });
    source = source.replace(/(from\s*|import\s*\()(['"])([^'"]+)\2/g, (_, prefix, quote, dependency) => {
      const target = dependency.startsWith('@kit.') ? sdk :
        moduleUrl(posix.join(posix.dirname(path), dependency));
      return prefix + JSON.stringify(target);
    });
    const url = `data:text/javascript;base64,${Buffer.from(`// fixture ${id}\n` + source).toString('base64')}`;
    urls.set(path, url); return url;
  }
  const load = async path => existsSync(new URL('../../../entry/src/main/ets/' + path + '.ets', import.meta.url)) ?
    import(moduleUrl(path)) : {};
  const { ConnectHtmlParser: Parser } = await load('services/connect/ConnectHtmlParser');
  const { NativeCredentialVault: Vault } = await load('services/session/NativeCredentialVault');
  const { NativeAccountContext: Context } = await load('services/session/NativeAccountContext');
  const { DohResolver } = await load('services/network/DohResolver');
  const { NativeConnectClient: Client } = await load('services/network/NativeConnectClient');
  const { NativeConnectSession: Session } = await load('services/session/NativeConnectSession');
  const { NativeConnectAccess: Access } = await load('services/connect/NativeConnectAccess');
  registry.delete(id);
  const subscribe = callback => { invalidations.add(callback); return () => invalidations.delete(callback); };
  return { Parser, Context, invalidateDns: () => DohResolver.invalidateConfiguration(), control, wire, lookups, dnsRequests, closed, assets, invalidations,
    vault: (id = '104', domain = 'connect') => new Vault(domain, id),
    makeClient(credential = { sessionToken: 'connect-A' }) {
      assert.equal(typeof Client, 'function', 'Connect requires fixed-origin native HTTPS instead of a hidden Web');
      return new Client(credential, () => control.dns, () => control.owns, subscribe);
    },
    makeSession() {
      assert.equal(typeof Session, 'function', 'Connect requires an identity-verified independent native session');
      return new Session(() => control.dns, () => control.owns, subscribe);
    },
    makeAccess(onRevoked = () => {}) {
      assert.equal(typeof Access, 'function', 'Connect page requires cancellable native account-owned access');
      return new Access(() => control.dns, () => control.readable, onRevoked, subscribe);
    },
    invalidate() { for (const callback of [...invalidations]) callback(); }
  };
}
