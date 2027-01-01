/**
 * 全局常量与「当前站点」派生地址。
 *
 * 当前发行版固定使用 Linux.DO。为兼容原有站点数据，仍由 CurrentSite 在初始化时
 * 通过 setActiveSite 注入站点地址，再由下面的 getter 派生各接口地址。
 *
 * 依赖方向:CurrentSite → AppConstants(单向推入)。反过来会成环,故本类不 import 站点模块。
 */
export class AppConstants {
  static readonly APP_NAME: string = '邻度';

  // ==================== 当前站点(运行时注入) ====================

  private static activeBaseUrl: string = '';
  private static activeHost: string = '';

  /** 由 CurrentSite 注入不带尾斜杠的根地址和主机名。 */
  static setActiveSite(baseUrl: string, host: string): void {
    AppConstants.activeBaseUrl = baseUrl;
    AppConstants.activeHost = host;
  }

  /** Linux.DO 根地址，初始化前为空串。 */
  static get BASE_URL(): string {
    return AppConstants.activeBaseUrl;
  }

  /** Linux.DO 主机名，初始化前为空串。 */
  static get HOST(): string {
    return AppConstants.activeHost;
  }

  /** 站点地址是否已初始化。未初始化时不应发起任何站点请求。 */
  static get HAS_ACTIVE_SITE(): boolean {
    return AppConstants.activeBaseUrl.length > 0;
  }

  // ==================== 站点派生地址 ====================

  static readonly LOGIN_PATH: string = '/login';

  static get LOGIN_URL(): string {
    return `${AppConstants.activeBaseUrl}${AppConstants.LOGIN_PATH}`;
  }

  static readonly CHALLENGE_PATH: string = '/challenge';

  static get CHALLENGE_URL(): string {
    return `${AppConstants.activeBaseUrl}${AppConstants.CHALLENGE_PATH}`;
  }

  // Linux.DO 的相对静态资源（如 emoji）使用 CDN；其他兼容输入仍回落到根地址。
  static get STATIC_CDN_BASE(): string {
    return AppConstants.activeHost === LINUX_DO_HOST ? 'https://cdn.ldstatic.com' : AppConstants.activeBaseUrl;
  }

  // ==================== 站点无关 ====================

  static readonly DEFAULT_TIMEOUT_MS: number = 15000;
  // Cloudflare 的 cf_clearance 与 UA 绑定，登录和验证页使用一致的浏览器 UA。
  static readonly DEFAULT_USER_AGENT: string =
    'Mozilla/5.0 (Linux; Android 12; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
}

// ==================== linux.do 专属 ====================
// 以下是 Linux.DO 生态特有的站点和接口，不属于 Discourse 标准能力。

/** linux.do 的 host。专属能力的判定基准。 */
export const LINUX_DO_HOST: string = 'linux.do';

export class LinuxDoConstants {
  // connect.linux.do:跨域(与主站不同源),经 SSO 复用主站会话自动登录。等级进度页专用。
  static readonly CONNECT_URL: string = 'https://connect.linux.do/';
  // LINUX DO Credit 与主站不同源，使用独立的服务地址。
  static readonly CREDIT_BASE_URL: string = 'https://credit.linux.do';
  // credit 站内页:既是登录落地页,也是各 API 请求要求的 Referer(抓包对齐,后端会看)。
  static readonly CREDIT_HOME_URL: string = 'https://credit.linux.do/home';
  // credit.linux.do 的登录态凭证(经 LinuxDO OAuth 换取)。只判存在性,值一律不落代码、不落日志。
  static readonly CREDIT_SESSION_COOKIE: string = 'linux_do_credit_session_id';
}
