import * as disk from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { readEts, uiFixture } from './arkui-vm.mjs';

export const forumImage = 'https://linux.do/uploads/short-url/picture.png';
export const forumFile = 'https://linux.do/uploads/short-url/movie.mp4';
export const cdnFile = 'https://cdn3.ldstatic.com/original/4X/a/b/c/movie.mp4';
export const png = () => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).buffer;
export const bytes = (...values) => Uint8Array.from(values).buffer;
export const reply = (body = bytes(1, 2, 3), mime = 'video/mp4', statusCode = 200, headers = {}) =>
  ({ statusCode, headers: { 'content-type': mime, ...headers }, body });
export const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject }; };
export const tick = () => new Promise(resolve => setImmediate(resolve));

// The production Bridge, both forum clients, media Port, binary transport and
// stores are real. Only OS SDK I/O is replaced: RCP wire, DNS, ImageKit and fs.
export function mediaFixture(t, { guest = false, bound = true, context = true } = {}) {
  const root = disk.mkdtempSync(join(tmpdir(), 'arkdo-media-chain-'));
  const alternate = disk.mkdtempSync(join(tmpdir(), 'arkdo-media-other-'));
  const state = { version: 1, active: true, dns: { endpoint: 'https://dns.test/dns-query' }, addresses: ['192.0.2.42'] };
  const site = { epoch: 10, isLinuxDo: true };
  const wire = [], web = [], lookups = [], closed = [], cancelled = [], sessions = [], released = [], decoded = [], events = [], logs = [], clients = [];
  const handles = new Set();
  let bridge, unsubscribe = () => {};
  t.after(() => { bridge?.setNativeAccountReads(undefined); bridge?.setPublicClient(undefined); unsubscribe();
    for (const client of clients) client.dispose();
    for (const file of handles) disk.closeSync(file.fd);
    disk.rmSync(root, { recursive: true, force: true }); disk.rmSync(alternate, { recursive: true, force: true }); });
  const control = { reply: request => request.url.endsWith('.png') ? reply(png(), 'image/png') : reply() };
  const fs = {
    OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4 }, accessSync: path => disk.existsSync(path),
    mkdirSync: path => disk.mkdirSync(path), listFileSync: path => disk.readdirSync(path), statSync: path => disk.statSync(path),
    openSync(path) { const file = { fd: disk.openSync(path, 'w+') }; handles.add(file); return file; },
    closeSync(file) { if (!handles.delete(file)) throw new Error('duplicate close'); disk.closeSync(file.fd); },
    writeSync: (fd, value) => disk.writeSync(fd, Buffer.from(value)), fsyncSync: fd => disk.fsyncSync(fd),
    renameSync: (from, to) => disk.renameSync(from, to), unlinkSync: path => disk.unlinkSync(path), rmdirSync: path => disk.rmdirSync(path)
  };
  class DohResolver {
    async resolve(endpoint, host) { lookups.push([endpoint, host]); return state.addresses; }
    cancelPending() {} dispose() {}
  }
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession({ requestConfiguration: sessionConfiguration }) {
      const session = { cancel(request) { cancelled.push(request); }, close() { closed.push(session); }, async fetch(request) {
        const config = request.configuration ?? sessionConfiguration;
        wire.push({ ...request, config, session, sdkRequest: request });
        const result = await control.reply(request);
        config.tracing?.httpEventsHandler?.onHeaderReceive?.(result.headers, request);
        if (request.destination) for (const chunk of result.chunks ?? [result.body]) {
          if (chunk?.byteLength) request.destination(chunk);
        }
        return result;
      } }; sessions.push(session); return session;
    }
  };
  const image = { createImageSource(buffer) {
    decoded.push(Buffer.from(buffer));
    const source = { async getImageInfo() { return control.info ? control.info(buffer) : { size: { width: 40, height: 30 } }; },
      async createPixelMap(options) { return control.pixel ? control.pixel(buffer, options) : { getPixelBytesNumber: () => 4800 }; },
      async release() { released.push(source); } };
    return source;
  } };
  const util = { generateRandomUUID: randomUUID, Type: { BASIC: 0 }, Base64Helper: class {
    encodeToStringSync(value) { return Buffer.from(value).toString('base64'); }
    decodeSync(value) { return Uint8Array.from(Buffer.from(value, 'base64')); }
  }, TextDecoder: { create: () => ({ decodeToString: value => new TextDecoder().decode(value) }) } };
  const forbiddenWeb = name => new Proxy(function () {}, {
    get(_, property) { web.push(`${name}.${String(property)}`); throw new Error('Web SDK forbidden'); },
    apply() { web.push(name); throw new Error('Web SDK forbidden'); },
    construct() { web.push(name); throw new Error('Web SDK forbidden'); }
  });
  const f = uiFixture({ fs, rcp, DohResolver, image, util, Uint8Array, ArrayBuffer, setTimeout, clearTimeout,
    webview: forbiddenWeb('webview'), Web: forbiddenWeb('Web'),
    LINUX_DO_HOST: 'linux.do', CurrentSite: site, SessionEventBus: { getCurrentVersion: () => state.version }, Log: { i: value => logs.push(value) },
    AppConstants: { BASE_URL: 'https://linux.do', HOST: 'linux.do', get HAS_ACTIVE_SITE() { return state.active; } } });
  const load = path => {
    const source = readEts(path);
    const exports = [...source.matchAll(/^export (?:class|enum|function|const)\s+(\w+)/gm)].map(match => match[1]);
    Object.assign(f.context, f.run(`(() => { ${source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '')}; return { ${exports.join(', ')} }; })()`));
  };
  for (const name of ['RcpSessionPool', 'NetworkTypes', 'NetworkResults', 'PublicDnsPolicy', 'PublicReadTask', 'ChallengeDetector', 'DiscourseErrors',
    'NativeRcpTransport', 'NativeMediaAddress', 'NativeBinaryTransport', 'NativeMediaRcpPort', 'NativeRcpClient', 'NativeAccountReadRoute']) {
    load(`services/network/${name}`);
  }
  for (const name of ['PublicMedia', 'PublicPageValidator']) load(`services/topic/${name}`);
  load('services/network/PublicForumPath');
  load('services/network/PublicJsonRequest'); load('services/topic/PublicImageLoader'); load('services/network/NativeForumClient');
  for (const name of ['MediaSource', 'NativeMediaImageStore', 'NativeMediaFileStore', 'DownloadEventBus']) load(`services/content/${name}`);
  load('services/network/ArkWebNetworkBridge');
  const makeClient = () => {
    const epoch = site.epoch, version = state.version;
    const client = new f.context.NativeRcpClient({ mode: 'cookie', authToken: 'account-A', sessionCookie: 'session-A' },
      () => state.dns, () => epoch === site.epoch && version === state.version);
    clients.push(client); return client;
  };
  const client = makeClient(); bridge = new f.context.ArkWebNetworkBridge();
  unsubscribe = f.context.DownloadEventBus.subscribe(event => events.push({ ...event }));
  const setGuest = () => { const client = new f.context.NativeForumClient(() => state.dns); clients.push(client); bridge.setPublicClient(client); return client; };
  if (bound) { if (guest) setGuest(); else bridge.setNativeAccountReads(client); }
  if (context) bridge.setDownloadContext({ filesDir: root });
  const list = (dir = root) => disk.readdirSync(dir, { recursive: true }).filter(path => disk.statSync(join(dir, path)).isFile());
  return { f, bridge, client, makeClient, setGuest, root, alternate, state, site, wire, web, lookups, closed, cancelled, sessions, released,
    decoded, events, logs, control, list, handles };
}
