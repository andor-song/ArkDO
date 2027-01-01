import { LdcDailyStat, LdcUserInfo } from '../../models/LdcCredit';

// credit.linux.do 接口的原始 JSON 形状。响应统一是 { error_msg, data },出错时 error_msg 非空。
interface RawCreditEnvelope {
  error_msg?: string;
  data?: RawCreditUserInfo;
}

interface RawDailyEnvelope {
  error_msg?: string;
  data?: RawDailyStat[];
}

// 金额全是字符串;唯独 daily_limit / trust_level / pay_score 是数字。混着来是服务端的既成事实,
// 不是笔误——故 daily_limit 单独按数字声明,再统一转成字符串对齐其余额度字段的展示。
interface RawCreditUserInfo {
  username?: string;
  nickname?: string;
  trust_level?: number;
  available_balance?: string;
  community_balance?: string;
  pending_balance?: string;
  remain_quota?: string;
  daily_limit?: number;
  total_receive?: string;
  total_payment?: string;
}

interface RawDailyStat {
  date?: string;
  income?: string;
  expense?: string;
}

export class LdcCreditParser {
  // 用户信息。data 缺失(未登录时后端只回 error_msg)返回 null,由调用方转成「去登录」态。
  static parseUserInfo(body: string): LdcUserInfo | null {
    let envelope: RawCreditEnvelope;
    try {
      envelope = JSON.parse(body) as RawCreditEnvelope;
    } catch (error) {
      return null;
    }
    const raw: RawCreditUserInfo | undefined = envelope ? envelope.data : undefined;
    if (!raw || envelope.error_msg !== '' || typeof raw.username !== 'string' || !raw.username.trim() ||
      !LdcCreditParser.validBalance(raw.available_balance) || !LdcCreditParser.validBalance(raw.community_balance) ||
      !LdcCreditParser.validBalance(raw.pending_balance) || !LdcCreditParser.validBalance(raw.remain_quota) ||
      !LdcCreditParser.validBalance(raw.total_receive) || !LdcCreditParser.validBalance(raw.total_payment)) {
      return null;
    }
    return {
      username: raw.username ? raw.username : '',
      nickname: raw.nickname ? raw.nickname : '',
      trustLevel: raw.trust_level !== undefined ? raw.trust_level : 0,
      availableBalance: LdcCreditParser.amountOf(raw.available_balance),
      communityBalance: LdcCreditParser.amountOf(raw.community_balance),
      pendingBalance: LdcCreditParser.amountOf(raw.pending_balance),
      remainQuota: LdcCreditParser.amountOf(raw.remain_quota),
      dailyLimit: raw.daily_limit !== undefined ? `${raw.daily_limit}` : '',
      totalReceive: LdcCreditParser.amountOf(raw.total_receive),
      totalPayment: LdcCreditParser.amountOf(raw.total_payment)
    };
  }

  // 最近 N 天收支。只有业务成功的空数组才代表没有流水，不能把错误或坏行展示成零。
  static parseDailyStats(body: string): LdcDailyStat[] | null {
    let envelope: RawDailyEnvelope;
    try {
      envelope = JSON.parse(body) as RawDailyEnvelope;
    } catch (error) {
      return null;
    }
    const raw: RawDailyStat[] | undefined = envelope ? envelope.data : undefined;
    if (!raw || envelope.error_msg !== '' || !Array.isArray(raw)) {
      return null;
    }
    const stats: LdcDailyStat[] = [];
    for (let index: number = 0; index < raw.length; index++) {
      const item: RawDailyStat = raw[index];
      if (!item || !LdcCreditParser.isDay(item.date) ||
        !LdcCreditParser.isAmount(item.income) || !LdcCreditParser.isAmount(item.expense)) {
        return null;
      }
      stats.push({
        date: item.date as string,
        income: item.income as string,
        expense: item.expense as string
      });
    }
    return stats;
  }

  private static isDay(value: string | undefined): boolean {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) { return false; }
    const timestamp: number = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
  }

  private static isAmount(value: string | undefined): boolean {
    return typeof value === 'string' && /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value);
  }

  // 兼容旧响应的缺省字段；明确返回的错误类型或非金额不能当作零。
  private static validBalance(value?: string): boolean {
    return value === undefined || LdcCreditParser.isAmount(value);
  }

  // 金额兜底成 '0':字段缺失时展示空字符串会让金额行看起来「加载失败」,而 0 是语义正确的。
  private static amountOf(value: string | undefined): string {
    return value !== undefined && value.length > 0 ? value : '0';
  }
}
