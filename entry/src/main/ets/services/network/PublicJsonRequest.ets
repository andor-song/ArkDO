import { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { AppConstants } from '../../common/constants/AppConstants';
import { PUBLIC_ORIGIN } from '../topic/PublicMedia';
import { headerValue, PublicPageValidator } from '../topic/PublicPageValidator';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { unexpectedResponse } from './NetworkResults';
import { isPublicForumPath } from './PublicForumPath';
import { DohResolver } from './DohResolver';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';
import { DOH_LOOKUP_FAILED, StrictDohRequest, StrictHttpResponse } from './StrictDohRequest';

const JSON_LIMIT: number = 5 * 1024 * 1024;

export function stopped<T>(reason: string): NetworkResult<T> {
  return unexpectedResponse<T>(0, ChallengeState.NONE, reason, reason, NetworkFailureKind.LOCAL_ABORT);
}

function connectionReason(code: number): string {
  switch (code) {
    case DOH_LOOKUP_FAILED: return '严格 DoH 未能解析站点，请检查所选 DoH 服务。';
    case 2300005:
    case 2300006: return '域名解析失败，请检查网络与 DNS 设置。';
    case 2300007: return '无法连接 Linux.DO，请检查网络。';
    case 2300028: return '连接 Linux.DO 超时，请稍后重试。';
    case 2300035: return '与 Linux.DO 的 TLS 握手失败，请检查网络后重试。';
    case 2300047: return '站点要求跳转，访客阅读已停止请求。';
    case 2300060: return '站点证书验证失败，已停止连接。';
    case 2300063: return '内容过大，无法在访客模式下显示。';
    default: return '暂时无法连接 Linux.DO，请稍后重试。';
  }
}

function denied<T>(code: number): NetworkResult<T> {
  let reason: string = '站点未返回可读的公开内容。';
  if (code === 401 || code === 403) {
    reason = '站点未允许访客访问此内容。';
  } else if (code === 429) {
    reason = '访问过于频繁，请稍后再试。';
  } else if (code === 404) {
    reason = '话题不存在或未公开。';
  } else if (code >= 500) {
    reason = '站点暂时无法提供服务，请稍后再试。';
  }
  return unexpectedResponse<T>(code, ChallengeState.NONE, reason, reason);
}

function isJson(headers: Object): boolean {
  return headerValue(headers, 'content-type').split(';')[0].trim().toLowerCase() === 'application/json';
}

// 单个公开请求。独立阅读窗口与主客户端共用固定来源、DNS、响应及取消规则。
export class PublicJsonRequest {
  private active?: http.HttpRequest;
  private strict?: StrictDohRequest;
  private dns: () => PublicDnsPolicy;
  private sharedResolver?: DohResolver;
  private ownedResolver?: DohResolver;

  constructor(dns: () => PublicDnsPolicy, resolver?: DohResolver) {
    this.dns = dns;
    this.sharedResolver = resolver;
  }

  cancel(): void {
    const request: http.HttpRequest | undefined = this.active;
    this.active = undefined;
    request?.destroy();
    const strict = this.strict;
    this.strict = undefined;
    strict?.cancel();
    this.ownedResolver?.dispose();
    this.ownedResolver = undefined;
  }

  async read<T>(path: string, parse: (raw: string) => T | undefined,
    validator?: PublicPageValidator<T>): Promise<NetworkResult<T>> {
    if (!isPublicForumPath(path)) return stopped<T>('此功能需要登录。');
    const dns = this.dns();
    const key = publicDnsKey(dns);
    if (dns === undefined || key === undefined) {
      const blocked = stopped<T>('当前 DNS 配置不可用，请检查 DoH 设置。');
      if (blocked.error) blocked.error.suggestNetworkSettings = true;
      return blocked;
    }
    if (AppConstants.BASE_URL !== PUBLIC_ORIGIN || this.active || this.strict) {
      return stopped<T>('公开阅读暂不可用。');
    }
    let request: http.HttpRequest | undefined = undefined;
    let strict: StrictDohRequest | undefined = undefined;
    const current = (): boolean => this.active === request && this.strict === strict &&
      AppConstants.BASE_URL === PUBLIC_ORIGIN && publicDnsKey(this.dns()) === key;
    try {
      const header: Record<string, string> = { 'Accept': 'application/json' };
      const previous = validator?.take(path, key);
      if (previous) {
        header['If-None-Match'] = previous.etag;
      }
      const url = `${PUBLIC_ORIGIN}${path}`;
      let response: http.HttpResponse | StrictHttpResponse | undefined;
      if (dns !== '') {
        strict = new StrictDohRequest();
        this.strict = strict;
        let resolver = this.sharedResolver ?? this.ownedResolver;
        if (!resolver) {
          resolver = new DohResolver();
          this.ownedResolver = resolver;
        }
        const endpoint = typeof dns === 'string' ? dns : dns.endpoint;
        response = await strict.get(url, endpoint, resolver, header, JSON_LIMIT, current, typeof dns === 'string');
      }
      if (!response && current()) {
        request = http.createHttp();
        this.active = request;
        request.enableAutoCookie(false);
        response = await request.request(url, {
          method: http.RequestMethod.GET, header,
          connectTimeout: 8000, readTimeout: 15000, usingCache: false, reuseConnections: true,
          maxRedirects: 0, maxLimit: JSON_LIMIT, expectDataType: http.HttpDataType.STRING
        });
      }
      if (!response || !current()) {
        return stopped<T>('连接配置已变更，请重新加载。');
      }
      if (headerValue(response.header, 'cf-mitigated').toLowerCase() === 'challenge') {
        // 访客通道不使用 WebView 的验证 Cookie，保留原生重试入口。
        return { success: false, statusCode: response.responseCode, challengeState: ChallengeState.NONE,
          error: { code: NetworkErrorCode.CHALLENGE_REQUIRED, requiresChallenge: false, message: 'Cloudflare challenge',
            userReason: 'Linux.DO 要求 Cloudflare 访问验证，暂时无法加载公开内容。' } };
      }
      if (response.responseCode === 304 && previous && validator && validator.confirm(previous, response.header)) {
        return { success: true, statusCode: 304, challengeState: ChallengeState.NONE, data: previous.data };
      }
      if (response.responseCode !== 200 || !isJson(response.header)) {
        return denied<T>(response.responseCode);
      }
      try {
        const body = strict && response.result instanceof ArrayBuffer ?
          util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(response.result)) : response.result;
        if (typeof body !== 'string') return denied<T>(200);
        const data: T | undefined = parse(body);
        if (data === undefined) {
          return denied<T>(200);
        }
        validator?.remember(path, key, response.header, body.length, data);
        return { success: true, statusCode: 200, challengeState: ChallengeState.NONE, data };
      } catch (_) {
        return denied<T>(200);
      }
    } catch (err) {
      if (!current()) return stopped<T>('连接配置已变更，请重新加载。');
      const code: number = (err as BusinessError)?.code ?? 0;
      return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE,
          suggestNetworkSettings: code !== 2300047 && code !== 2300063,
          failureKind: code === 2300028 ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
          requiresChallenge: false, message: '公开阅读请求失败', userReason: connectionReason(code) } };
    } finally {
      if (request && this.active === request) {
        this.active = undefined;
        request.destroy();
      }
      if (strict && this.strict === strict) this.strict = undefined;
    }
  }
}
