import { rcp } from '@kit.RemoteCommunicationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { RcpSessionLease, RcpSessionPool } from './RcpSessionPool';
import { DohResolver } from './DohResolver';
import { NativeMediaAddress } from './NativeMediaAddress';
import { NativeHttpReply, nativeHeaderValues, NativeTransportCode, NativeTransportError } from './NativeRcpTransport';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';

export type NativeBinaryKind = 'image' | 'file';
// 同步消费或转移缓冲区；不等待异步工作，写入失败须同步抛出。
export type NativeBinaryWrite = (bytes: ArrayBuffer) => void;

export interface NativeBinaryReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bytes: number;
  // 仅为错误/挑战分类保留有界前缀，不把附件攒在 JS 内存中。
  prefix: ArrayBuffer;
}

const IMAGE_BYTES: number = 4 * 1024 * 1024;
const FILE_BYTES: number = 256 * 1024 * 1024;
const PREFIX_BYTES: number = 4096;
const MAX_PENDING: number = 3;
const TRANSFER_MS: number = 120000;

// 与 5 MiB JSON transport 分离的流式传输。标准 TLS、显式逐跳裁决、无自动 Cookie 仓或写入重放。
export class NativeBinaryTransport {
  private readonly dns: () => PublicDnsPolicy;
  private readonly owner: () => boolean;
  private resolver = new DohResolver();
  private readonly sessions = new RcpSessionPool();
  private dnsKey?: string;
  private readonly cancellations = new Set<() => void>();
  private generation: number = 0;
  private pending: number = 0;
  private closed: boolean = false;

  constructor(dns: () => PublicDnsPolicy, owner: () => boolean) {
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

  cancelPending(): void {
    this.generation++;
    this.resolver.cancelPending();
    for (const cancel of this.cancellations) cancel();
  }

  async get(target: NativeMediaAddress | undefined, kind: NativeBinaryKind, supplied: Record<string, string>,
    write: NativeBinaryWrite, operationCurrent?: () => boolean,
    registerCancel?: (cancel: () => void) => () => void): Promise<NativeBinaryReply> {
    const parsed = target instanceof NativeMediaAddress ? NativeMediaAddress.parse(target.url, kind) : undefined;
    if (!parsed || (kind !== 'image' && kind !== 'file') || Object.keys(supplied).length > 32) {
      throw new NativeTransportError(NativeTransportCode.BAD_TARGET);
    }
    const headers: Record<string, string> = { 'Accept': '*/*', 'Cache-Control': 'no-store' };
    for (const key of Object.keys(supplied)) {
      const value = supplied[key];
      if (!/^[a-zA-Z0-9-]+$/.test(key) || typeof value !== 'string' || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new NativeTransportError(NativeTransportCode.BAD_TARGET);
      }
      if (key.toLowerCase() === 'accept') headers['Accept'] = value;
      if (parsed.forum && /^(?:cookie|user-api-key|user-api-client-id|user-agent)$/i.test(key)) headers[key] = value;
    }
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
    let complete = false;
    const current = (): boolean => !complete && network === RcpSessionPool.generation() &&
      (!lease || lease.current()) && !this.closed && this.generation === generation && this.owner() &&
      publicDnsKey(this.dns()) === dnsKey && (!operationCurrent || operationCurrent());
    const limit = kind === 'image' ? IMAGE_BYTES : FILE_BYTES;
    let failure: NativeTransportError | undefined;
    let rejectPending: (error: NativeTransportError) => void = (_error: NativeTransportError): void => {};
    const cancelled = new Promise<NativeBinaryReply>((_resolve, reject): void => { rejectPending = reject; });
    const stop = (code: number): NativeTransportError => {
      if (failure) return failure;
      failure = new NativeTransportError(code);
      rejectPending(failure);
      if (lease && request) lease.cancel(request);
      return failure;
    };
    const cancel = (): void => { if (!complete) stop(NativeTransportCode.CANCELLED); };
    this.cancellations.add(cancel);
    const unregisterCancel = registerCancel?.(cancel);
    const timeout: number = setTimeout((): void => { stop(1007900028); }, TRANSFER_MS);
    let size = 0;
    const prefix = new Uint8Array(PREFIX_BYTES);
    let prefixSize = 0;
    try {
      let addresses: string[] = [];
      if (dns && dns !== '') {
        try {
          addresses = await Promise.race<string[]>([
            this.resolver.resolve(typeof dns === 'string' ? dns : dns.endpoint, parsed.host, typeof dns === 'string'),
            cancelled.then((): string[] => [])
          ]);
        } catch (error) {
          if (failure) throw failure;
          if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
          if (typeof dns !== 'string') throw new NativeTransportError(NativeTransportCode.BAD_DNS);
          throw new NativeTransportError((error as BusinessError)?.code ?? 0);
        }
        if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
        if (addresses.length === 0 && typeof dns !== 'string') throw new NativeTransportError(NativeTransportCode.BAD_DNS);
      }
      const configuration: rcp.Configuration = {
        proxy: 'no-proxy', security: { remoteValidation: 'system' },
        transfer: { autoRedirect: false, timeout: { connectMs: 8000, transferMs: TRANSFER_MS, inactivityMs: 15000 } },
        tracing: { httpEventsHandler: { onHeaderReceive: (received: rcp.ResponseHeaders): void => {
          if (!current()) { stop(NativeTransportCode.CANCELLED); return; }
          const envelope: NativeHttpReply = { status: 0, headers: received, body: new ArrayBuffer(0) };
          const lengths = nativeHeaderValues(envelope, 'content-length');
          if (lengths.some((value: string): boolean => /^\d+$/.test(value.trim()) && Number(value) > limit)) {
            stop(NativeTransportCode.TOO_LARGE);
          }
        } } }
      };
      if (addresses.length) {
        configuration.dns = { dnsRules: (name: string, port: number): string[] =>
          name === parsed.host && port === 443 ? addresses.slice() : [], happyEyeballOnDnsRule: true };
      }
      if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
      lease = this.sessions.acquire('https://' + parsed.host, dnsKey, addresses);
      lease.watch(cancel);
      request = new rcp.Request(parsed.url, 'GET', headers);
      request.configuration = configuration;
      request.destination = (data: ArrayBuffer): void => {
        if (failure) throw failure;
        if (!current()) throw stop(NativeTransportCode.CANCELLED);
        const length = data.byteLength;
        if (length > limit - size) throw stop(NativeTransportCode.TOO_LARGE);
        const take = Math.min(PREFIX_BYTES - prefixSize, length);
        if (take > 0) {
          prefix.set(new Uint8Array(data, 0, take), prefixSize);
          prefixSize += take;
        }
        // 外部 sink 可转移并分离 data，须在交出缓冲区前预留字节数。
        size += length;
        write(data);
      };
      const active = lease.session;
      const dispatched = request;
      const reply = await Promise.race<rcp.Response | NativeBinaryReply>([
        Promise.resolve().then((): Promise<rcp.Response> => {
          if (failure) throw failure;
          if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
          return active.fetch(dispatched);
        }), cancelled
      ]) as rcp.Response;
      if (failure) throw failure;
      if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
      return { status: reply.statusCode, headers: reply.headers, bytes: size, prefix: prefix.buffer.slice(0, prefixSize) as ArrayBuffer };
    } catch (error) {
      if (failure) throw failure;
      if (!current()) throw new NativeTransportError(NativeTransportCode.CANCELLED);
      const code = (error as BusinessError)?.code ?? 0;
      if (lease && RcpSessionPool.fatal(code)) this.sessions.discard(lease);
      throw new NativeTransportError(code);
    } finally {
      complete = true;
      clearTimeout(timeout);
      this.pending--;
      this.cancellations.delete(cancel);
      unregisterCancel?.();
      lease?.unwatch(cancel);
    }
  }
}
