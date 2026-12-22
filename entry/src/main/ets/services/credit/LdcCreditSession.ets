import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { LdcUserInfo } from '../../models/LdcCredit';
import { WebSessionManager } from '../web/WebSessionManager';

// 余额缓存有效期。个人中心每次进入都重新拉一次要额外起一个 webview,代价明显;窗口内直接用缓存
// 秒出,过期才后台刷新。5 分钟对「看一眼余额」这个场景足够新。
const CACHE_TTL_MS: number = 5 * 60 * 1000;

/**
 * credit.linux.do 的登录态与余额缓存。
 *
 * Cookie 只作是否值得连接宿主的提示，身份必须由 user-info 证实。
 * 不读取、保存或记录 Cookie 值。身份版本独立于论坛会话；余额失效不会撤销已验证身份。
 */
export class LdcCreditSession {
  private static cachedInfo?: LdcUserInfo = undefined;
  private static cachedAt: number = 0;
  private static version: number = 0;
  private static revision: number = 0;

  static hasSession(): boolean {
    return WebSessionManager.hasCookieForUrl(LinuxDoConstants.CREDIT_BASE_URL, LinuxDoConstants.CREDIT_SESSION_COOKIE);
  }

  // 缓存的余额,不看新鲜度——用于先把上次的数字画出来避免空窗,随后后台刷新覆盖。
  static getCachedInfo(): LdcUserInfo | undefined {
    return LdcCreditSession.cachedInfo;
  }

  // 缓存是否还在有效期内。为真时可以跳过这次网络请求(连带跳过起 webview)。
  static isCacheFresh(): boolean {
    return LdcCreditSession.cachedInfo !== undefined && LdcCreditSession.cachedAt > 0 &&
      Date.now() - LdcCreditSession.cachedAt < CACHE_TTL_MS;
  }

  static getVerifiedUsername(): string {
    return LdcCreditSession.cachedInfo?.username || '';
  }

  static getVersion(): number { return LdcCreditSession.version; }
  static getRevision(): number { return LdcCreditSession.revision; }

  // 读请求携带启动快照，防止迟到余额覆盖领取后的余额或另一个已验证账号。
  static setCachedInfo(info: LdcUserInfo, expectedVersion?: number, expectedRevision?: number): boolean {
    if (!info.username || (expectedVersion !== undefined && expectedVersion !== LdcCreditSession.version) ||
      (expectedRevision !== undefined && expectedRevision !== LdcCreditSession.revision)) { return false; }
    if (LdcCreditSession.getVerifiedUsername().toLowerCase() !== info.username.toLowerCase()) {
      LdcCreditSession.version++;
    }
    LdcCreditSession.cachedInfo = info;
    LdcCreditSession.cachedAt = Date.now();
    LdcCreditSession.revision++;
    return true;
  }

  static invalidate(): void {
    LdcCreditSession.cachedAt = 0;
    LdcCreditSession.revision++;
  }

  // 登出 credit / 请求判定为未登录时清掉,避免个人中心继续显示一个已经不属于当前会话的余额。
  static clearCache(): void {
    LdcCreditSession.cachedInfo = undefined;
    LdcCreditSession.cachedAt = 0;
    LdcCreditSession.version++;
    LdcCreditSession.revision++;
  }
}
