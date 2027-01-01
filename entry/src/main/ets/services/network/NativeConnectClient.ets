import { util } from '@kit.ArkTS';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { unexpectedResponse } from './NetworkResults';
import { detectChallenge } from './ChallengeDetector';
import { nativeHeaderValues, NativeHttpReply, NativeInvalidationSubscription, NativeRcpTransport,
  NativeTransportCode, NativeTransportError } from './NativeRcpTransport';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';

const CONNECT_ORIGIN: string = 'https://connect.linux.do';
const CONNECT_COOKIE: string = 'auth.session-token';

export interface NativeConnectCredential {
  sessionToken: string;
}

export function nativeConnectCredentialValid(value: NativeConnectCredential | undefined): boolean {
  return !!value && typeof value.sessionToken === 'string' && /^[!-~]{1,16384}$/.test(value.sessionToken) &&
    !/[",;\\]/.test(value.sessionToken);
}

// 仅用户主动完成的可见同源登录可调用。绝不采集论坛、CF 或第三方 Cookie。
export function connectCredentialFromHeader(header: string | undefined): NativeConnectCredential | undefined {
  if (typeof header !== 'string' || header.length > 32768 || /[\u0000-\u001f\u007f]/.test(header)) return undefined;
  let credential: NativeConnectCredential | undefined;
  for (const entry of header.split(';')) {
    const pair: string = entry.trim();
    const equal: number = pair.indexOf('=');
    if (equal < 0 || pair.substring(0, equal) !== CONNECT_COOKIE) continue;
    if (credential) return undefined;
    credential = { sessionToken: pair.substring(equal + 1) };
  }
  return nativeConnectCredentialValid(credential) ? credential : undefined;
}

function connectFailure(message: string, status: number = 0,
  kind: NetworkFailureKind = NetworkFailureKind.LOCAL_ABORT): NetworkResult<string> {
  return unexpectedResponse<string>(status, ChallengeState.NONE, message, undefined, kind);
}

/** 固定源、固定 GET /、不重定向、不猜 OAuth 接口的原生 SSR 读取器。 */
export class NativeConnectClient {
  private readonly transport: NativeRcpTransport;
  private readonly dns: () => PublicDnsPolicy;
  private readonly owns: () => boolean;
  private credential?: NativeConnectCredential;
  private generation: number = 0;
  private closed: boolean = false;
  private unsubscribe?: () => void;

  constructor(credential: NativeConnectCredential, dns: () => PublicDnsPolicy, owns: () => boolean,
    invalidation?: NativeInvalidationSubscription) {
    this.credential = nativeConnectCredentialValid(credential) ? { sessionToken: credential.sessionToken } : undefined;
    this.dns = dns;
    this.owns = owns;
    this.transport = new NativeRcpTransport('https://connect.linux.do', dns, owns);
    this.unsubscribe = invalidation?.((): void => {
      if (this.closed) return;
      this.generation++;
      this.transport.cancelPending();
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.credential = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.transport.dispose();
  }

  credentialSnapshot(): NativeConnectCredential | undefined {
    return this.credential ? { sessionToken: this.credential.sessionToken } : undefined;
  }

  async readPage(): Promise<NetworkResult<string>> {
    const generation: number = this.generation;
    const dnsKey: string | undefined = publicDnsKey(this.dns());
    const current = (): boolean => !this.closed && this.generation === generation && this.owns() &&
      dnsKey === publicDnsKey(this.dns());
    if (!current() || !nativeConnectCredentialValid(this.credential)) return connectFailure('Connect 登录尚未就绪。');
    try {
      const reply: NativeHttpReply = await this.transport.fetch('/', 'GET', {
        'Accept': 'text/html', 'Cache-Control': 'no-store',
        'Cookie': CONNECT_COOKIE + '=' + this.credential!.sessionToken
      }, undefined, current);
      if (!current()) return connectFailure('Connect 请求已取消。');
      return this.convert(reply);
    } catch (error) {
      const code: number = (error as NativeTransportError)?.code ?? 0;
      if (!current() || code === NativeTransportCode.CANCELLED) return connectFailure('Connect 请求已取消。');
      if (code === NativeTransportCode.BAD_DNS) {
        return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
          error: { code: NetworkErrorCode.NETWORK_FAILURE, failureKind: NetworkFailureKind.TRANSPORT,
            message: 'Connect 域名解析失败。', requiresChallenge: false, suggestNetworkSettings: true } };
      }
      return connectFailure('Connect 原生连接未能完成。');
    }
  }

  private convert(reply: NativeHttpReply): NetworkResult<string> {
    const mime: string = (nativeHeaderValues(reply, 'content-type')[0] || '').toLowerCase().split(';')[0].trim();
    const body: string = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(reply.body));
    const challenge = detectChallenge(reply.status, mime, body, nativeHeaderValues(reply, 'cf-mitigated').join(','));
    if (challenge !== ChallengeState.NONE) {
      const result: NetworkResult<string> = unexpectedResponse<string>(reply.status, challenge, 'Connect 需要用户主动完成可见验证。');
      if (result.error) result.error.requiresChallenge = true;
      return result;
    }
    // 不自动跟随，即便 Location 仍属社区域名，也不能向另一源带 Cookie。
    if (reply.status >= 300 && reply.status < 400) return connectFailure('Connect 要求跳转，请手动查看原网页。', reply.status);
    if (reply.status === 401) this.credential = undefined;
    else if (reply.status >= 200 && reply.status < 300) this.acceptCookies(reply);
    if (!this.credential) {
      this.generation++;
      this.transport.cancelPending();
      const result: NetworkResult<string> = connectFailure('Connect 登录已失效。', reply.status, NetworkFailureKind.SESSION_EXPIRED);
      result.notLoggedIn = true;
      return result;
    }
    if (reply.status < 200 || reply.status >= 300 || mime !== 'text/html') {
      return connectFailure('Connect 未返回可解析的等级页面。', reply.status);
    }
    return { success: true, statusCode: reply.status, challengeState: ChallengeState.NONE, data: body };
  }

  private acceptCookies(reply: NativeHttpReply): void {
    for (const line of nativeHeaderValues(reply, 'set-cookie')) {
      if (line.length > 32768 || /[\u0000-\u001f\u007f]/.test(line)) continue;
      const parts: string[] = line.split(';');
      const pair: string = parts[0].trim();
      const equal: number = pair.indexOf('=');
      if (equal < 0 || pair.substring(0, equal) !== CONNECT_COOKIE) continue;
      let valid: boolean = true;
      let expired: boolean = false;
      let maxAge: number | undefined;
      for (let index: number = 1; index < parts.length; index++) {
        const attribute: string = parts[index].trim();
        const split: number = attribute.indexOf('=');
        if (split < 0) continue;
        const name: string = attribute.substring(0, split).trim().toLowerCase();
        const value: string = attribute.substring(split + 1).trim();
        if (name === 'domain' && value.replace(/^\./, '').toLowerCase() !== 'connect.linux.do') valid = false;
        // 唯一响应 URL 是 GET /，因此省略 Path 时的默认路径也是 /。
        if (name === 'path' && value !== '/') valid = false;
        if (name === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
        if (name === 'expires') expired = Date.parse(value) <= Date.now();
      }
      if (!valid) continue;
      const token: string = pair.substring(equal + 1);
      if (!token || (maxAge !== undefined ? maxAge <= 0 : expired)) {
        this.credential = undefined;
        return;
      }
      if (nativeConnectCredentialValid({ sessionToken: token })) this.credential = { sessionToken: token };
    }
  }
}
