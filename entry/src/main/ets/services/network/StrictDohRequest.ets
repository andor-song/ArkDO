import { rcp } from '@kit.RemoteCommunicationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { RcpSessionLease, RcpSessionPool } from './RcpSessionPool';
import { DohLookupTiming, DohResolver } from './DohResolver';
import { PublicReadTask } from './PublicReadTask';

export const DOH_LOOKUP_FAILED: number = -1;
export const PUBLIC_BODY_LIMIT: number = 2300063;

class StrictRequestError extends Error {
  readonly code: number;

  readonly lookupFailed: boolean;

  constructor(code: number, lookupFailed: boolean = false) {
    super('Strict HTTPS request failed');
    this.code = code;
    this.lookupFailed = lookupFailed;
  }
}

export interface StrictHttpResponse {
  responseCode: number;
  header: Record<string, string>;
  result: ArrayBuffer;
}

// 调试探针只记录目标连接的阶段耗时，不收集请求头、凭据、地址或响应正文。
export interface StrictDohTiming extends DohLookupTiming {
  lookupMs?: number;
  ipv4Count?: number;
  ipv6Count?: number;
  dnsRuleMatched?: boolean;
  timeInfo?: rcp.TimeInfo;
  httpVersion?: rcp.HttpVersion;
}

export class StrictDohRequest {
  // SDK 自身也可能返回 -1，只有解析阶段的失败才标为 DoH 错误。
  static isLookupFailure(error: Object): boolean {
    return error instanceof StrictRequestError && error.lookupFailed;
  }

  private static readonly sessions = new RcpSessionPool();

  static invalidateSessions(): void { StrictDohRequest.sessions.close(); }

  private readonly task = new PublicReadTask();
  private lease?: RcpSessionLease;
  private request?: rcp.Request;
  private cancelled: boolean = false;

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.task.cancel();
    if (this.request) this.lease?.cancel(this.request);
  }

  async get(url: string, endpoint: string, resolver: DohResolver, headers: Record<string, string>,
    limit: number, current: () => boolean, allowSystemDns: boolean, timing?: StrictDohTiming,
    method: 'GET' | 'HEAD' = 'GET'): Promise<StrictHttpResponse | undefined> {
    const host = /^https:\/\/([a-z0-9.-]+)\//.exec(url)?.[1];
    if (!host) throw new StrictRequestError(DOH_LOOKUP_FAILED, true);
    const network = RcpSessionPool.generation();
    const started = Date.now();
    let addresses: string[];
    try {
      addresses = await this.task.wait<string[]>(() => resolver.resolve(endpoint, host, allowSystemDns, timing));
    } catch (_) {
      if (this.cancelled || !current()) throw new StrictRequestError(0);
      throw new StrictRequestError(DOH_LOOKUP_FAILED, true);
    }
    if (timing) {
      timing.lookupMs = Date.now() - started;
      timing.ipv6Count = addresses.filter((address: string): boolean => address.includes(':')).length;
      timing.ipv4Count = addresses.length - timing.ipv6Count;
    }
    if (this.cancelled || !current() || network !== RcpSessionPool.generation()) throw new StrictRequestError(0);
    if (addresses.length === 0) {
      if (allowSystemDns) return undefined;
      throw new StrictRequestError(DOH_LOOKUP_FAILED, true);
    }

    const origin = 'https://' + host;
    const lease = StrictDohRequest.sessions.acquire(origin, (allowSystemDns ? 'auto:' : 'strict:') + endpoint, addresses);
    this.lease = lease;
    const invalidate = (): void => { this.cancel(); };
    lease.watch(invalidate);
    const live = (): boolean => !this.cancelled && current() && lease.current();
    const chunks: ArrayBuffer[] = [];
    let total = 0;
    let exceeded = false;
    const requestConfiguration: rcp.Configuration = {
      dns: {
        dnsRules: (name: string, port: number): string[] => {
          const matched = name === host && port === 443;
          if (timing) timing.dnsRuleMatched = timing.dnsRuleMatched === true || matched;
          return matched ? addresses.slice() : [];
        },
        happyEyeballOnDnsRule: true
      },
      proxy: 'no-proxy',
      security: { remoteValidation: 'system' },
      transfer: { autoRedirect: false, timeout: { connectMs: 8000, transferMs: 15000, inactivityMs: 12000 } },
      tracing: { collectTimeInfo: timing !== undefined, httpEventsHandler: {
        onTimeInfo: (info: rcp.TimeInfo): void => { if (timing && live()) timing.timeInfo = info; },
        onDataReceive: (data: ArrayBuffer): number => {
        if (!live()) return 0;
        if (exceeded || data.byteLength > limit - total) {
          exceeded = true;
          return 0;
        }
        if (data.byteLength > 0) {
          chunks.push(data.slice(0));
          total += data.byteLength;
        }
        return data.byteLength;
      } } }
    };
    try {
      const request = new rcp.Request(url, method, headers);
      request.configuration = requestConfiguration;
      this.request = request;
      if (!live()) throw new StrictRequestError(0);
      const response = await this.task.wait<rcp.Response>(() => lease.session.fetch(request));
      if (!live()) throw new StrictRequestError(0);
      if (timing) {
        if (response.timeInfo) timing.timeInfo = response.timeInfo;
        timing.httpVersion = response.httpVersion;
      }
      if (exceeded || (response.body && response.body.byteLength > limit)) {
        throw new StrictRequestError(PUBLIC_BODY_LIMIT);
      }
      if (this.cancelled || !current()) throw new StrictRequestError(0);
      const header: Record<string, string> = {};
      const values = response.headers;
      for (const name of Object.keys(values)) {
        const value = values[name];
        header[name] = typeof value === 'string' ? value : (value?.join(', ') ?? '');
      }
      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
      }
      const result: ArrayBuffer = total > 0 ? body.buffer as ArrayBuffer : (response.body ?? new ArrayBuffer(0));
      const reply: StrictHttpResponse = { responseCode: response.statusCode, header, result };
      return reply;
    } catch (err) {
      if (exceeded) { if (this.request) lease.cancel(this.request); throw new StrictRequestError(PUBLIC_BODY_LIMIT); }
      const code = (err as BusinessError)?.code ?? 0;
      if (RcpSessionPool.fatal(code)) StrictDohRequest.sessions.discard(lease);
      // RCP 和 NetworkKit 的传输错误均使用 libcurl 的低两位编号。
      throw new StrictRequestError(code > 1007900000 && code < 1007900100 ? 2300000 + code - 1007900000 : code);
    } finally {
      lease.unwatch(invalidate);
      this.task.cancel();
      this.cancelled = true;
      this.request = undefined;
      this.lease = undefined;
    }
  }
}
