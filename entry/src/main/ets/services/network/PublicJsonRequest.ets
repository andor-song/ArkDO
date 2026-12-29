import { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { PUBLIC_ORIGIN, validPublicDns } from '../topic/PublicMedia';
import { headerValue, PublicPageValidator } from '../topic/PublicPageValidator';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { unexpectedResponse } from './NetworkResults';
import { isPublicForumPath } from './PublicForumPath';

export function stopped<T>(reason: string): NetworkResult<T> {
  return unexpectedResponse<T>(0, ChallengeState.NONE, reason, reason, NetworkFailureKind.LOCAL_ABORT);
}

function connectionReason(code: number): string {
  switch (code) {
    case 2300005:
    case 2300006: return '域名解析失败，请检查网络与 DNS 设置。';
    case 2300007: return '无法连接 Linux.DO，请检查网络。';
    case 2300028: return '连接 Linux.DO 超时，请稍后重试。';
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
  private dns: () => string | undefined;

  constructor(dns: () => string | undefined) {
    this.dns = dns;
  }

  cancel(): void {
    const request: http.HttpRequest | undefined = this.active;
    this.active = undefined;
    request?.destroy();
  }

  async read<T>(path: string, parse: (raw: string) => T | undefined,
    validator?: PublicPageValidator<T>): Promise<NetworkResult<T>> {
    if (!isPublicForumPath(path)) return stopped<T>('此功能需要登录。');
    const dns: string | undefined = this.dns();
    if (dns === undefined || !validPublicDns(dns)) {
      const blocked = stopped<T>('当前 DNS 配置不支持访客阅读。请检查 DoH 服务，选择「自动」或关闭 DoH。');
      if (blocked.error) blocked.error.suggestNetworkSettings = true;
      return blocked;
    }
    if (AppConstants.BASE_URL !== PUBLIC_ORIGIN || this.active) {
      return stopped<T>('公开阅读暂不可用。');
    }
    let request: http.HttpRequest | undefined = undefined;
    try {
      request = http.createHttp();
      this.active = request;
      request.enableAutoCookie(false);
      const header: Record<string, string> = { 'Accept': 'application/json' };
      const previous = validator?.take(path, dns);
      if (previous) {
        header['If-None-Match'] = previous.etag;
      }
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET, header,
        connectTimeout: 8000, readTimeout: 15000, usingCache: false, reuseConnections: true,
        maxRedirects: 0, maxLimit: 5 * 1024 * 1024, expectDataType: http.HttpDataType.STRING
      };
      if (dns.length > 0) {
        options.dnsOverHttps = dns;
      }
      const response: http.HttpResponse = await request.request(`${PUBLIC_ORIGIN}${path}`, options);
      if (this.active !== request || AppConstants.BASE_URL !== PUBLIC_ORIGIN || this.dns() !== dns) {
        return stopped<T>('连接配置已变更，请重新加载。');
      }
      if (response.responseCode === 304 && previous && validator && validator.confirm(previous, response.header)) {
        return { success: true, statusCode: 304, challengeState: ChallengeState.NONE, data: previous.data };
      }
      if (response.responseCode !== 200 || typeof response.result !== 'string' || !isJson(response.header)) {
        return denied<T>(response.responseCode);
      }
      try {
        const data: T | undefined = parse(response.result);
        if (data === undefined) {
          return denied<T>(200);
        }
        validator?.remember(path, dns, response.header, response.result.length, data);
        return { success: true, statusCode: 200, challengeState: ChallengeState.NONE, data };
      } catch (_) {
        return denied<T>(200);
      }
    } catch (err) {
      if (request && this.active !== request) return stopped<T>('请求已取消。');
      const code: number = (err as BusinessError)?.code ?? 0;
      return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE,
          suggestNetworkSettings: code !== 2300047 && code !== 2300063,
          failureKind: code === 2300028 ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
          requiresChallenge: false, message: '公开阅读请求失败', userReason: connectionReason(code) } };
    } finally {
      if (request && this.active === request) {
        this.cancel();
      }
    }
  }
}
