import { Log } from '../logging/Log';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { LdcDailyStat, LdcUserInfo } from '../../models/LdcCredit';
import { ChallengeState, HttpHeaderEntry, JsonRequestOptions, NetworkErrorCode, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { LdcCreditParser } from './LdcCreditParser';

const LOG_TAG: string = '[ArkDO][Ldc]';

// credit 的 XHR 指纹,照抓包对齐:后端按 x-requested-with 决定走 JSON 分支还是重定向到登录页。
// Referer 另经参数传(见 LinuxDoConstants.CREDIT_HOME_URL),两者缺一都可能拿不到 JSON。
const CREDIT_HEADERS: HttpHeaderEntry[] = [
  { name: 'X-Requested-With', value: 'XMLHttpRequest' }
];

const DAILY_STATS_PATH: string = '/api/v1/dashboard/stats/daily';

// 独立的 Credit 账号只读接口，不能交给论坛或匿名阅读通道。
export interface CreditAccountClient {
  getCreditSession(): Promise<NetworkResult<string>>;
  getJsonWithHeaders(path: string, headers: HttpHeaderEntry[], referrer: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>>;
}

export class LdcCreditService {
  private bridge: CreditAccountClient;

  constructor(bridge: CreditAccountClient) {
    this.bridge = bridge;
  }

  async getUserInfo(): Promise<NetworkResult<LdcUserInfo>> {
    let result: NetworkResult<string>;
    try {
      result = await this.bridge.getCreditSession();
    } catch (_) {
      // 页面据此结束登录检查。不把连接中断当作账号已退出或触发自动重试。
      return {
        success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'LDC 账户信息请求失败，请重试。',
          requiresChallenge: false, failureKind: NetworkFailureKind.TRANSPORT }
      };
    }
    if (!result.success || result.data === undefined) {
      Log.i(`${LOG_TAG} user-info failed status=${result.statusCode} challenge=${result.challengeState}`);
      return LdcCreditService.failureOf(result);
    }

    const info: LdcUserInfo | null = LdcCreditParser.parseUserInfo(result.data);
    if (!info) {
      Log.i(`${LOG_TAG} user-info unparsable bodyLength=${result.data.length}`);
      return {
        success: false,
        statusCode: result.statusCode,
        challengeState: result.challengeState,
        error: {
          code: NetworkErrorCode.UNEXPECTED_RESPONSE,
          message: 'LDC 账户信息解析失败。',
          requiresChallenge: false
        }
      };
    }

    Log.i(`${LOG_TAG} user-info loaded trustLevel=${info.trustLevel}`);
    return {
      success: true,
      statusCode: result.statusCode,
      challengeState: ChallengeState.NONE,
      data: info
    };
  }

  async getDailyStats(days: number): Promise<NetworkResult<LdcDailyStat[]>> {
    const safeDays: number = days > 0 ? Math.floor(days) : 7;
    let result: NetworkResult<string>;
    try {
      result = await this.bridge.getJsonWithHeaders(
        `${DAILY_STATS_PATH}?days=${safeDays}`, CREDIT_HEADERS, LinuxDoConstants.CREDIT_HOME_URL,
        { notifyChallenge: false });
    } catch (_) {
      // 宿主销毁等拒绝也必须结束统计加载；不把副站验证发往主站恢复流程。
      return {
        success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'LDC 统计请求失败，请重试。',
          requiresChallenge: false, failureKind: NetworkFailureKind.TRANSPORT }
      };
    }
    if (!result.success || result.data === undefined) {
      Log.i(`${LOG_TAG} daily stats failed status=${result.statusCode} challenge=${result.challengeState}`);
      return LdcCreditService.failureOf(result);
    }

    const stats: LdcDailyStat[] | null = LdcCreditParser.parseDailyStats(result.data);
    if (!stats) {
      Log.i(`${LOG_TAG} daily stats unparsable bodyLength=${result.data.length}`);
      return {
        success: false,
        statusCode: result.statusCode,
        challengeState: result.challengeState,
        error: {
          code: NetworkErrorCode.UNEXPECTED_RESPONSE,
          message: 'LDC 获取记录解析失败。',
          requiresChallenge: false
        }
      };
    }

    Log.i(`${LOG_TAG} daily stats loaded days=${stats.length}`);
    return {
      success: true,
      statusCode: result.statusCode,
      challengeState: ChallengeState.NONE,
      data: stats
    };
  }

  // 把字符串结果的失败原样透传成目标类型的失败(保留状态码/挑战态,供上层区分需过盾与普通失败)。
  private static failureOf<T>(result: NetworkResult<string>): NetworkResult<T> {
    return {
      success: false,
      statusCode: result.statusCode,
      challengeState: result.challengeState,
      notLoggedIn: result.notLoggedIn,
      error: result.error ? result.error : {
        code: NetworkErrorCode.NETWORK_FAILURE,
        message: 'LDC 请求失败。',
        requiresChallenge: false,
        failureKind: NetworkFailureKind.TRANSPORT
      }
    };
  }
}
