import { rcp } from '@kit.RemoteCommunicationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { RcpSessionLease, RcpSessionPool } from './RcpSessionPool';
import { DohResolver } from './DohResolver';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';

const RESPONSE_BYTES: number = 5 * 1024 * 1024;
const MAX_PENDING: number = 12;

export type NativeHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type NativeOrigin = 'https://linux.do' | 'https://credit.linux.do' | 'https://connect.linux.do';
export type NativeInvalidationSubscription = (listener: () => void) => () => void;

export enum NativeTransportCode {
  CANCELLED = -10,
  BAD_DNS = -11,
  BUSY = -12,
  TOO_LARGE = -13,
  BAD_TARGET = -14
}

export class NativeTransportError extends Error {
  readonly code: number;

  constructor(code: number) {
    super('原生 HTTPS 请求未完成');
    this.code = code;
  }
}

export interface NativeHttpReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: ArrayBuffer;
}

// 仅由论坛已鉴权的配置响应创建。跨域目标只获得共享订阅密钥，绝不能复用论坛凭据。
// 普通 JSON transport 仍只允许三个固定 origin；这个能力只放行精确长轮询路径。
export class NativeMessageBusTarget {
  readonly origin: string;
  readonly prefix: string;
  readonly crossOrigin: boolean;

  private constructor(origin: string, prefix: string) {
    this.origin = origin;
    this.prefix = prefix;
    this.crossOrigin = origin !== 'https://linux.do';
  }

  static parse(configured: string): NativeMessageBusTarget | undefined {
    if (typeof configured !== 'string' || configured.length > 2048 || /[\s\\%?#@\u0000-\u001f\u007f]/.test(configured)) return undefined;
    let value = configured || '/';
    if (value.startsWith('//')) value = 'https:' + value;
    if (!value.startsWith('/')) {
      if (!value.includes(':')) value = '/' + value;
    }
    let origin = 'https://linux.do';
    let path = value;
    if (!value.startsWith('/')) {
      const match = value.match(/^https:\/\/([a-zA-Z0-9.-]+)(?::443)?(\/[^?#]*)?$/);
      if (!match) return undefined;
      const host = match[1].toLowerCase();
      const labels = host.split('.');
      if (host.length > 253 || labels.length < 2 || !/^[a-z]{2,63}$/.test(labels[labels.length - 1]) ||
        labels.some((part: string): boolean => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
        /\.(?:local|localhost|localdomain|internal|home|lan|arpa|onion)$/.test(host)) return undefined;
      origin = 'https://' + host;
      path = match[2] || '/';
    }
    if (!nativeRelativePath(path) || path.includes('?') || path.includes(';') || path.includes('//')) return undefined;
    return new NativeMessageBusTarget(origin, path.endsWith('/') ? path : path + '/');
  }

  pollPath(clientId: string): string | undefined {
    return /^[0-9a-f]{32}$/.test(clientId) ? this.prefix + 'message-bus/' + clientId + '/poll' : undefined;
  }

  permits(path: string, method: NativeHttpMethod, headers: Record<string, string>): boolean {
    if (method !== 'POST' || !path.startsWith(this.prefix) ||
      !/^message-bus\/[0-9a-f]{32}\/poll$/.test(path.substring(this.prefix.length))) return false;
    for (const name of Object.keys(headers)) {
      if (!/^[a-zA-Z0-9-]+$/.test(name) || /[\u0000-\u001f\u007f]/.test(headers[name])) return false;
      if (this.crossOrigin && /^(?:cookie|cookie2|authorization|proxy-authorization|user-api-key|user-api-client-id|x-csrf-token)$/i.test(name)) return false;
    }
    return true;
  }
}

export function nativeRelativePath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 16384 || /[\s#\\\u0000-\u001f\u007f]/.test(path)) {
    return false;
  }
  const pathOnly = path.split('?')[0];
  try {
    if (/[\u0000-\u001f\u007f]/.test(decodeURIComponent(path))) return false;
    return pathOnly.split('/').every((component: string): boolean => {
      const decoded = decodeURIComponent(component);
      return decoded !== '.' && decoded !== '..' && !/[/%\\?#;]/.test(decoded);
    });
  } catch (_) {
    return false;
  }
}

export function nativeHeaderValues(reply: NativeHttpReply, name: string): string[] {
  const output: string[] = [];
  for (const key of Object.keys(reply.headers)) {
    if (key.toLowerCase() !== name) continue;
    const value = reply.headers[key];
    if (typeof value === 'string') output.push(value);
    else if (value) output.push(...value);
  }
  return output;
}

// 只向固定 HTTPS origin 发出请求，不接受外部 URL，不跟随重定向，不在发包后切换 DNS 重试。
export class NativeRcpTransport {
  private readonly origin: string;
  private readonly pollTarget?: NativeMessageBusTarget;
  private readonly dns: () => PublicDnsPolicy;
  private readonly owner: () => boolean;
  private resolver = new DohResolver();
  private readonly sessions = new RcpSessionPool();
  private dnsKey?: string;
  private readonly cancellations = new Set<() => void>();
  private generation: number = 0;
  private pending: number = 0;
  private closed: boolean = false;

  constructor(origin: NativeOrigin | NativeMessageBusTarget, dns: () => PublicDnsPolicy, owner: () => boolean) {
    if (typeof origin !== 'string' && origin instanceof NativeMessageBusTarget) {
      this.origin = origin.origin;
      this.pollTarget = origin;
    } else if (origin === 'https://linux.do' || origin === 'https://credit.linux.do' || origin === 'https://connect.linux.do') {
      this.origin = origin;
    } else {
      throw new NativeTransportError(NativeTransportCode.BAD_TARGET);
    }
    this.dns = dns;
    this.owner = owner;
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelPending();
    this.resolver.dispose();
    this.sessions.dispose();
  }

  // 由拥有会话/DoH 生命周期的上层显式调用。失效以代次锁存，即使配置切回也不恢复旧请求。
  cancelPending(): void {
    this.generation++;
    this.resolver.cancelPending();
    for (const cancel of this.cancellations) cancel();
  }

  async fetch(path: string, method: NativeHttpMethod, headers: Record<string, string>, body?: rcp.RequestContent,
    operationCurrent?: () => boolean, canDispatch?: () => boolean,
    stopAtHeaders?: (reply: NativeHttpReply) => boolean): Promise<NativeHttpReply> {
    if (!nativeRelativePath(path)) throw new NativeTransportError(NativeTransportCode.BAD_TARGET);
    if (this.pollTarget && !this.pollTarget.permits(path, method, headers)) throw new NativeTransportError(NativeTransportCode.BAD_TARGET);
    if (this.closed || !this.owner()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
    const dns = this.dns();
    const dnsKey = publicDnsKey(dns);
    if (dnsKey === undefined) throw new NativeTransportError(NativeTransportCode.BAD_DNS);
    if (this.dnsKey !== undefined && this.dnsKey !== dnsKey) {
      this.cancelPending();
      this.sessions.close();
    }
    this.dnsKey = dnsKey;
    if (this.pending >= MAX_PENDING) throw new NativeTransportError(NativeTransportCode.BUSY);
    this.pending++;
    const generation = this.generation;
    const network = RcpSessionPool.generation();
    let lease: RcpSessionLease | undefined;
    let request: rcp.Request | undefined;
    let finished: boolean = false;
    const current = (): boolean => !finished && network === RcpSessionPool.generation() &&
      (!lease || lease.current()) && !this.closed && this.generation === generation && this.owner() && dnsKey === publicDnsKey(this.dns()) &&
      (!operationCurrent || operationCurrent());
    let requestCancelled = false;
    let cancel: () => void = (): void => {};
    const cancelled = new Promise<NativeHttpReply>((_resolve, reject): void => {
      cancel = (): void => {
        if (lease && request && !requestCancelled) { requestCancelled = true; lease.cancel(request); }
        reject(new NativeTransportError(NativeTransportCode.CANCELLED));
      };
    });
    this.cancellations.add(cancel);
    let exceeded = false;
    let stoppedAtHeaders: boolean = false;
    let responseStatus: number = 0;
    let finishHeaders: (reply: NativeHttpReply) => void = (): void => {};
    const headerReply = new Promise<NativeHttpReply>((resolve): void => { finishHeaders = resolve; });
    try {
      const host = this.origin.substring('https://'.length);
      let addresses: string[] = [];
      if (dns && dns !== '') {
        // SDK close/destroy 不保证立即结束 Promise；race 同时释放业务等待和并发名额。
        try {
          addresses = await Promise.race<string[]>([
            this.resolver.resolve(typeof dns === 'string' ? dns : dns.endpoint, host, typeof dns === 'string'),
            cancelled.then((): string[] => [])
          ]);
        } catch (error) {
          // 严格模式下解析器拒绝和无地址是同类失败；撤销请求仍由外层归为 CANCELLED。
          if (typeof dns !== 'string' && current()) throw new NativeTransportError(NativeTransportCode.BAD_DNS);
          throw new NativeTransportError((error as BusinessError)?.code ?? 0);
        }
        if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
        if (addresses.length === 0 && typeof dns !== 'string') throw new NativeTransportError(NativeTransportCode.BAD_DNS);
      }
      const chunks: ArrayBuffer[] = [];
      let size = 0;
      const configuration: rcp.Configuration = {
        proxy: 'no-proxy', security: { remoteValidation: 'system' },
        transfer: { autoRedirect: false, timeout: { connectMs: 8000,
          transferMs: this.pollTarget ? 65000 : 15000, inactivityMs: this.pollTarget ? 65000 : 12000 } },
        tracing: { httpEventsHandler: { onStatusCodeReceive: (status: number): void => {
          if (current() && !stoppedAtHeaders && Number.isInteger(status) && status >= 200 && status <= 599) responseStatus = status;
        }, onHeaderReceive: (received: rcp.ResponseHeaders): void => {
          if (!current() || stoppedAtHeaders || !stopAtHeaders) return;
          // SDK 未承诺 status/header 回调的先后顺序；缺失状态保留为 0，不能猜测永久失效。
          const head: NativeHttpReply = { status: responseStatus, headers: received, body: new ArrayBuffer(0) };
          if (!stopAtHeaders(head)) return;
          stoppedAtHeaders = true;
          finishHeaders(head);
        }, onDataReceive: (data: ArrayBuffer): number => {
          if (!current() || stoppedAtHeaders) return 0;
          if (exceeded || data.byteLength > RESPONSE_BYTES - size) {
            exceeded = true;
            return 0;
          }
          if (data.byteLength) {
            chunks.push(data.slice(0));
            size += data.byteLength;
          }
          return data.byteLength;
        } } }
      };
      if (addresses.length) {
        configuration.dns = { dnsRules: (name: string, port: number): string[] =>
          name === host && port === 443 ? addresses.slice() : [], happyEyeballOnDnsRule: true };
      }
      if (!current() || (canDispatch && !canDispatch())) throw new NativeTransportError(NativeTransportCode.CANCELLED);
      lease = this.sessions.acquire(this.origin, dnsKey, addresses);
      lease.watch(cancel);
      request = new rcp.Request(`${this.origin}${path}`, method, headers, body);
      request.configuration = configuration;
      const reply = await Promise.race<NativeHttpReply>([
        lease.session.fetch(request).then(
          (value: rcp.Response): NativeHttpReply => ({ status: value.statusCode, headers: value.headers,
            body: value.body ?? new ArrayBuffer(0) })),
        cancelled, headerReply
      ]);
      if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
      if (stoppedAtHeaders) return reply;
      if (exceeded || (reply.body && reply.body.byteLength > RESPONSE_BYTES)) {
        throw new NativeTransportError(NativeTransportCode.TOO_LARGE);
      }
      if (size === 0) return reply;
      const assembled = new Uint8Array(size);
      let offset = 0;
      for (const part of chunks) {
        assembled.set(new Uint8Array(part), offset);
        offset += part.byteLength;
      }
      return { status: reply.status, headers: reply.headers, body: assembled.buffer as ArrayBuffer };
    } catch (err) {
      if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
      if (exceeded) throw new NativeTransportError(NativeTransportCode.TOO_LARGE);
      const code = (err as BusinessError)?.code ?? 0;
      if (lease && RcpSessionPool.fatal(code)) this.sessions.discard(lease);
      throw new NativeTransportError(code);
    } finally {
      finished = true;
      this.pending--;
      this.cancellations.delete(cancel);
      lease?.unwatch(cancel);
      if (request && !requestCancelled && (stoppedAtHeaders || exceeded)) lease?.cancel(request);
    }
  }
}
