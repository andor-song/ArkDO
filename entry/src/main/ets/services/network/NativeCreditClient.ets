import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { CreditHistoryTab, CREDIT_HISTORY_PAGE_SIZE, isCreditHistoryRequest } from '../../models/CreditHistory';
import { CreditAccountClient } from '../credit/LdcCreditService';
import { CreditHistoryClient } from '../credit/CreditHistoryService';
import { RedEnvelopeNetworkClient } from '../credit/RedEnvelopeService';
import { RedEnvelopeLink } from '../credit/RedEnvelopeLink';
import { detectChallenge } from './ChallengeDetector';
import { ChallengeState, HttpHeaderEntry, JsonRequestOptions, NetworkErrorCode, NetworkFailureKind,
  NetworkResult } from './NetworkTypes';
import { unexpectedResponse } from './NetworkResults';
import { nativeHeaderValues, NativeHttpReply, NativeInvalidationSubscription, NativeRcpTransport,
  NativeTransportCode } from './NativeRcpTransport';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';

const NATIVE_CREDIT_ORIGIN = 'https://credit.linux.do';
const NATIVE_CREDIT_COOKIE = 'linux_do_credit_session_id';
const CREDIT_CLAIM_PATH = '/api/v1/redenvelope/claim';

export interface NativeCreditCredential {
  sessionId: string;
}

export function nativeCreditCredentialValid(credential: NativeCreditCredential | undefined): boolean {
  return !!credential && typeof credential.sessionId === 'string' &&
    /^[!-~]{1,16384}$/.test(credential.sessionId) && !/[",;\\]/.test(credential.sessionId);
}

// 仅供用户可见 Credit 登录完成后的同源交接。不采集论坛、第三方或 Cloudflare 凭据。
export function creditCredentialFromHeader(header: string | undefined): NativeCreditCredential | undefined {
  if (typeof header !== 'string' || header.length > 32768 || /[\u0000-\u001f\u007f]/.test(header)) return undefined;
  let credential: NativeCreditCredential | undefined;
  for (const entry of header.split(';')) {
    const pair = entry.trim();
    const split = pair.indexOf('=');
    if (split < 0 || pair.substring(0, split) !== NATIVE_CREDIT_COOKIE) continue;
    if (credential) return undefined;
    credential = { sessionId: pair.substring(split + 1) };
  }
  return nativeCreditCredentialValid(credential) ? credential : undefined;
}

function creditLocalFailure(reason: string, dnsFailure: boolean = false): NetworkResult<string> {
  const result = unexpectedResponse<string>(0, ChallengeState.NONE, reason, reason, NetworkFailureKind.LOCAL_ABORT);
  if (result.error && dnsFailure) result.error.suggestNetworkSettings = true;
  return result;
}

function creditTransportFailure(code: number, writeDispatched: boolean = false): NetworkResult<string> {
  if (!writeDispatched && code === NativeTransportCode.CANCELLED) return creditLocalFailure('积分请求所属会话或网络配置已变化。');
  if (!writeDispatched && (code === NativeTransportCode.BAD_TARGET || code === NativeTransportCode.TOO_LARGE || code === NativeTransportCode.BUSY)) {
    return creditLocalFailure('本次积分请求未能完成，请稍后重试。');
  }
  return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
    error: { code: NetworkErrorCode.NETWORK_FAILURE, requiresChallenge: false, message: '积分连接未能完成。',
      failureKind: code === 2300028 || code === 1007900028 ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
      userReason: code === NativeTransportCode.BAD_DNS ? 'Credit 域名解析失败，请检查 DoH 设置后重试' : undefined,
      suggestNetworkSettings: code === NativeTransportCode.BAD_DNS } };
}

// Credit 使用独立固定源和 Cookie。没有任意 URL/鉴权头入口，也没有论坛 CSRF 预检或写操作重试。
export class NativeCreditClient implements CreditAccountClient, CreditHistoryClient, RedEnvelopeNetworkClient {
  private readonly transport: NativeRcpTransport;
  private readonly dns: () => PublicDnsPolicy;
  private readonly owns: () => boolean;
  private readonly changed?: (credential: NativeCreditCredential | undefined) => void;
  private credential?: NativeCreditCredential;
  private unsubscribe?: () => void;
  private generation: number = 0;
  private revision: number = 0;
  private closed: boolean = false;

  constructor(credential: NativeCreditCredential, dns: () => PublicDnsPolicy, owns: () => boolean,
    changed?: (credential: NativeCreditCredential | undefined) => void,
    subscribeInvalidation?: NativeInvalidationSubscription) {
    this.credential = nativeCreditCredentialValid(credential) ? { sessionId: credential.sessionId } : undefined;
    this.dns = dns;
    this.owns = owns;
    this.changed = changed;
    this.transport = new NativeRcpTransport('https://credit.linux.do', dns, owns);
    this.unsubscribe = subscribeInvalidation?.((): void => {
      if (this.closed) return;
      this.generation++;
      this.transport.cancelPending();
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.credential = undefined;
    this.transport.dispose();
  }

  getCreditSession(): Promise<NetworkResult<string>> {
    return this.request('/api/v1/oauth/user-info', '/home');
  }

  getJsonWithHeaders(path: string, headers: HttpHeaderEntry[], referrer: string,
    _options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const match = path.match(/^\/api\/v1\/dashboard\/stats\/daily\?days=([1-9][0-9]{0,2})$/);
    if (!match || Number(match[1]) > 366 || referrer !== NATIVE_CREDIT_ORIGIN + '/home' ||
      !Array.isArray(headers) || headers.some((entry: HttpHeaderEntry): boolean => !entry ||
      typeof entry.name !== 'string' || entry.name.toLowerCase() !== 'x-requested-with' || entry.value !== 'XMLHttpRequest')) {
      return Promise.resolve(creditLocalFailure('积分统计请求参数无效。'));
    }
    return this.request(path, '/home');
  }

  requestRedEnvelope(id: string, claim: boolean, canDispatch?: () => boolean): Promise<NetworkResult<string>> {
    if (!RedEnvelopeLink.isValidId(id) || typeof claim !== 'boolean') return Promise.resolve(creditLocalFailure('红包请求参数无效。'));
    return this.request(claim ? CREDIT_CLAIM_PATH : '/api/v1/redenvelope/' + id,
      '/redenvelope/' + id, claim ? JSON.stringify({ id: id }) : undefined, claim ? canDispatch : undefined);
  }

  requestCreditHistory(tab: CreditHistoryTab, page: number): Promise<NetworkResult<string>> {
    if (!isCreditHistoryRequest(tab, page)) return Promise.resolve(creditLocalFailure('红包记录请求参数无效。'));
    if (tab === CreditHistoryTab.TRANSACTIONS) {
      return this.request('/api/v1/order/transactions', '/trade', JSON.stringify({ page: page,
        page_size: CREDIT_HISTORY_PAGE_SIZE, types: ['red_envelope_send', 'red_envelope_receive', 'red_envelope_refund'] }));
    }
    return this.request('/api/v1/redenvelope/list', '/trade', JSON.stringify({ page: page,
      page_size: CREDIT_HISTORY_PAGE_SIZE, type: tab }));
  }

  private async request(path: string, referrer: string, body?: string,
    canDispatch?: () => boolean): Promise<NetworkResult<string>> {
    const generation = this.generation;
    const revision = this.revision;
    const dnsKey = publicDnsKey(this.dns());
    const current = (): boolean => !this.closed && generation === this.generation && revision === this.revision &&
      this.owns() && dnsKey === publicDnsKey(this.dns());
    if (!current() || !nativeCreditCredentialValid(this.credential)) return creditLocalFailure('积分登录尚未就绪。');
    const headers: Record<string, string> = { 'Accept': 'application/json', 'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest', 'Cache-Control': 'no-store',
      'Cookie': NATIVE_CREDIT_COOKIE + '=' + this.credential!.sessionId, 'Referer': NATIVE_CREDIT_ORIGIN + referrer };
    if (body !== undefined) headers['Origin'] = NATIVE_CREDIT_ORIGIN;
    let writeDispatched = false;
    try {
      const reply = await this.transport.fetch(path, body === undefined ? 'GET' : 'POST', headers, body, current, (): boolean => {
        // DoH 解析可能跨过有效期或账号切换。只在发包前判断，不能用事后状态丢弃已到账的回执。
        if (canDispatch && !canDispatch()) return false;
        // 在进入 SDK 发包边界前锁存。之后取消/超限/失去身份都不能证明 POST 未到达服务器，
        // 因此不可标成 LOCAL_ABORT，否则红包控制器会错误释放持久化防重锁。
        writeDispatched = body !== undefined;
        return true;
      });
      if (!current()) return creditTransportFailure(NativeTransportCode.CANCELLED, writeDispatched);
      return this.convert(reply, path === CREDIT_CLAIM_PATH);
    } catch (error) {
      const code = current() ? (error as BusinessError)?.code ?? 0 : NativeTransportCode.CANCELLED;
      // 包括严格 DoH 无结果或抛错。只有未越过上面的派发边界才能确定领取没发出。
      if (path === CREDIT_CLAIM_PATH && !writeDispatched) {
        if (code === NativeTransportCode.BAD_DNS) return creditLocalFailure('域名解析失败，领取请求未发出，请检查 DoH 设置', true);
        return creditLocalFailure('领取请求未发出，请刷新红包状态后再试。');
      }
      return creditTransportFailure(code, writeDispatched);
    }
  }

  private convert(reply: NativeHttpReply, isClaim: boolean): NetworkResult<string> {
    const body = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(reply.body));
    const mime = (nativeHeaderValues(reply, 'content-type')[0] ?? '').toLowerCase().split(';')[0].trim();
    const challenge = detectChallenge(reply.status, mime, body, nativeHeaderValues(reply, 'cf-mitigated').join(','));
    if (challenge !== ChallengeState.NONE) {
      return { success: false, statusCode: reply.status, challengeState: challenge,
        error: { code: NetworkErrorCode.CHALLENGE_REQUIRED, message: '积分站点需要用户确认可见验证。', requiresChallenge: true } };
    }
    if (reply.status >= 300 && reply.status < 400) return unexpectedResponse<string>(reply.status, challenge, '积分站点要求跳转，未自动跟随。');
    const isJson = mime === 'application/json' || mime.endsWith('+json');
    if (reply.status === 401) this.setCredential(undefined);
    else this.acceptCookies(reply);
    if (!this.credential) {
      const expired = unexpectedResponse<string>(reply.status, challenge, '积分登录已失效，请重新登录。', undefined,
        NetworkFailureKind.SESSION_EXPIRED);
      expired.notLoggedIn = true;
      // 仅领取服务需要核对 401 是否为 Credit 在交易前返回的「未登录」。
      if (isClaim && reply.status === 401 && isJson) expired.data = body;
      return expired;
    }
    if (reply.status < 200 || reply.status >= 300) {
      const failed = unexpectedResponse<string>(reply.status, challenge, '积分请求未能完成。');
      failed.data = isJson ? body : undefined;
      return failed;
    }
    if (isJson) {
      try {
        const value = JSON.parse(body) as Object;
        if (value !== null && typeof value === 'object') return { success: true, statusCode: reply.status,
          challengeState: challenge, data: body };
      } catch (_) {}
    }
    return unexpectedResponse<string>(reply.status, challenge, '积分站点未返回可读的数据。');
  }

  private setCredential(next: NativeCreditCredential | undefined): void {
    if (this.credential?.sessionId === next?.sessionId) return;
    this.credential = next;
    this.revision++;
    if (!next) this.generation++;
    // 轮换也撤销旧 revision 的在途请求；响应已离开 transport 的本次轮换不受影响。
    // 已派发领取的取消仍由 writeDispatched 锁存保留为不明结果，不能释放防重锁。
    this.transport.cancelPending();
    try { this.changed?.(next ? { sessionId: next.sessionId } : undefined); } catch (_) {}
  }

  private acceptCookies(reply: NativeHttpReply): void {
    for (const line of nativeHeaderValues(reply, 'set-cookie')) {
      if (/[\u0000-\u001f\u007f]/.test(line)) continue;
      const parts = line.split(';');
      const pair = parts[0].trim();
      const split = pair.indexOf('=');
      if (split < 0 || pair.substring(0, split) !== NATIVE_CREDIT_COOKIE) continue;
      let root = false;
      let validDomain = true;
      let expired = false;
      let maxAge: number | undefined;
      for (let i = 1; i < parts.length; i++) {
        const attribute = parts[i].trim();
        const equal = attribute.indexOf('=');
        if (equal < 0) continue;
        const name = attribute.substring(0, equal).trim().toLowerCase();
        const value = attribute.substring(equal + 1).trim();
        if (name === 'domain' && value.replace(/^\./, '').toLowerCase() !== 'credit.linux.do') validDomain = false;
        if (name === 'path') {
          if (value !== '/') validDomain = false;
          else root = true;
        }
        if (name === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
        if (name === 'expires') expired = Date.parse(value) <= Date.now();
      }
      if (!root || !validDomain) continue;
      const sessionId = pair.substring(split + 1);
      if (!sessionId || (maxAge !== undefined ? maxAge <= 0 : expired)) {
        this.setCredential(undefined);
        return;
      }
      if (nativeCreditCredentialValid({ sessionId: sessionId })) this.setCredential({ sessionId: sessionId });
    }
  }
}
