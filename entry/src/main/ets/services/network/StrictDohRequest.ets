import { rcp } from '@kit.RemoteCommunicationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { DohResolver } from './DohResolver';

export const DOH_LOOKUP_FAILED: number = -1;
export const PUBLIC_BODY_LIMIT: number = 2300063;

class StrictRequestError extends Error {
  readonly code: number;

  constructor(code: number) {
    super('Strict HTTPS request failed');
    this.code = code;
  }
}

export interface StrictHttpResponse {
  responseCode: number;
  header: Record<string, string>;
  result: ArrayBuffer;
}

// 调试探针只记录目标连接的阶段耗时，不收集请求头、凭据、地址或响应正文。
export interface StrictDohTiming {
  lookupMs?: number;
  addresses?: number;
  timeInfo?: rcp.TimeInfo;
}

export class StrictDohRequest {
  private session?: rcp.Session;
  private cancelled: boolean = false;

  cancel(): void {
    this.cancelled = true;
    const session = this.session;
    this.session = undefined;
    session?.close();
  }

  async get(url: string, endpoint: string, resolver: DohResolver, headers: Record<string, string>,
    limit: number, current: () => boolean, allowSystemDns: boolean, timing?: StrictDohTiming): Promise<StrictHttpResponse | undefined> {
    const host = /^https:\/\/([a-z0-9.-]+)\//.exec(url)?.[1];
    if (!host) throw new StrictRequestError(DOH_LOOKUP_FAILED);
    const started = Date.now();
    const addresses = await resolver.resolve(endpoint, host);
    if (timing) {
      timing.lookupMs = Date.now() - started;
      timing.addresses = addresses.length;
    }
    if (this.cancelled || !current()) throw new StrictRequestError(0);
    if (addresses.length === 0) {
      if (allowSystemDns) return undefined;
      throw new StrictRequestError(DOH_LOOKUP_FAILED);
    }

    const chunks: ArrayBuffer[] = [];
    let total = 0;
    let exceeded = false;
    const requestConfiguration: rcp.Configuration = {
      dns: {
        dnsRules: (name: string, port: number): string[] => name === host && port === 443 ? addresses.slice() : [],
        happyEyeballOnDnsRule: true
      },
      proxy: 'no-proxy',
      security: { remoteValidation: 'system' },
      transfer: { autoRedirect: false, timeout: { connectMs: 8000, transferMs: 15000, inactivityMs: 12000 } },
      tracing: { collectTimeInfo: timing !== undefined, httpEventsHandler: {
        onTimeInfo: (info: rcp.TimeInfo): void => { if (timing) timing.timeInfo = info; },
        onDataReceive: (data: ArrayBuffer): number => {
        if (this.cancelled) return 0;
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
      const session = rcp.createSession({ requestConfiguration });
      this.session = session;
      const response = await session.fetch(new rcp.Request(url, 'GET', headers));
      if (timing && response.timeInfo) timing.timeInfo = response.timeInfo;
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
      if (exceeded) throw new StrictRequestError(PUBLIC_BODY_LIMIT);
      const code = (err as BusinessError)?.code ?? 0;
      // RCP 和 NetworkKit 的传输错误均使用 libcurl 的低两位编号。
      throw new StrictRequestError(code > 1007900000 && code < 1007900100 ? 2300000 + code - 1007900000 : code);
    } finally {
      this.cancel();
    }
  }
}
