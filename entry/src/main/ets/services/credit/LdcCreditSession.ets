import { LdcUserInfo } from '../../models/LdcCredit';

// 余额缓存有效期为 5 分钟，避免短时间内反复进入个人中心时重复请求。
const CACHE_TTL_MS: number = 5 * 60 * 1000;

/**
 * credit.linux.do 的登录态与余额缓存。
 *
 * Cookie 仅作会话提示，身份必须由 user-info 证实。
 * 不读取、保存或记录 Cookie 值。身份版本独立于论坛会话；余额失效不会撤销已验证身份。
 */
export class LdcCreditSession {
  private static cachedInfo?: LdcUserInfo = undefined;
  private static cachedAt: number = 0;
  private static version: number = 0;
  private static revision: number = 0;
  private static accountId: string = '';

  // 余额只作展示；数字账号分区切换时立即清空，不能用相同 username 绕过账号隔离。
  static bindAccount(accountId: string): void {
    if (LdcCreditSession.accountId === accountId) return;
    LdcCreditSession.accountId = accountId;
    LdcCreditSession.clearCache();
  }

  static hasSession(): boolean {
    return LdcCreditSession.cachedInfo !== undefined;
  }

  // 缓存的余额,不看新鲜度——用于先把上次的数字画出来避免空窗,随后后台刷新覆盖。
  static getCachedInfo(): LdcUserInfo | undefined {
    return LdcCreditSession.cachedInfo;
  }

  // 缓存仍在有效期内时可以跳过本次余额请求。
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
