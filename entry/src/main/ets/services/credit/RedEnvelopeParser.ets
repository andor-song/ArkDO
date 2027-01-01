import { RedEnvelope, RedEnvelopeClaim, RedEnvelopeClaimResult, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { RedEnvelopeLink } from './RedEnvelopeLink';

export interface RawEnvelope {
  id?: string;
  creator_username?: string;
  type?: string;
  total_amount?: string;
  remaining_amount?: string;
  total_count?: number;
  remaining_count?: number;
  greeting?: string;
  status?: string;
  expires_at?: string;
}

interface RawClaim {
  id?: string;
  red_envelope_id?: string;
  username?: string;
  amount?: string;
  claimed_at?: string;
}

interface RawData {
  red_envelope?: RawEnvelope;
  claims?: RawClaim[];
  user_claimed?: RawClaim | null;
  amount?: string;
}

interface RawResponse {
  error_msg?: string;
  data?: RawData | null;
}

// 只展示已核对的业务提示；未知错误可能是 SQL/服务内部异常，交给通用失败文案。
const BUSINESS_REASONS: string[] = ['红包不存在', '红包已过期', '红包已领完', '您已领取过该红包',
  '不能领取自己的红包', '红包功能未启用', '太火爆啦，稍后再试试吧~'];

export class RedEnvelopeParser {
  static detail(body: string): RedEnvelopeDetail | null {
    const data: RawData | undefined = RedEnvelopeParser.data(body);
    const envelope: RedEnvelope | null = RedEnvelopeParser.envelope(data?.red_envelope);
    if (!data || !envelope || !Array.isArray(data.claims)) {
      return null;
    }
    const claims: RedEnvelopeClaim[] = [];
    for (let index: number = 0; index < data.claims.length; index++) {
      const claim: RedEnvelopeClaim | null = RedEnvelopeParser.claimRecord(data.claims[index], envelope.id);
      if (!claim) {
        return null;
      }
      claims.push(claim);
    }
    let mine: RedEnvelopeClaim | null = null;
    if (data.user_claimed !== undefined && data.user_claimed !== null) {
      mine = RedEnvelopeParser.claimRecord(data.user_claimed, envelope.id);
      if (!mine) { return null; }
    }
    return { envelope: envelope, claims: claims, userClaimed: mine ? mine : undefined };
  }

  static claim(body: string): RedEnvelopeClaimResult | null {
    const data: RawData | undefined = RedEnvelopeParser.data(body);
    const envelope: RedEnvelope | null = RedEnvelopeParser.envelope(data?.red_envelope);
    if (!data || !envelope || !RedEnvelopeParser.isAmount(data.amount)) {
      return null;
    }
    return { amount: data.amount as string, envelope: envelope };
  }

  static businessReason(body: string): string {
    const raw: RawResponse | undefined = RedEnvelopeParser.response(body);
    return raw && typeof raw.error_msg === 'string' && BUSINESS_REASONS.indexOf(raw.error_msg) >= 0
      ? raw.error_msg : '';
  }

  // Credit 的领取接口和前置中间件用固定的 HTTP 状态及 error_msg/data 组合拒绝交易。
  static isClaimRejection(status: number, body: string): boolean {
    const raw: RawResponse | undefined = RedEnvelopeParser.response(body);
    if (!raw || raw.data !== null) { return false; }
    switch (status) {
      case 400:
        return raw.error_msg === '红包已过期' || raw.error_msg === '红包已领完' ||
          raw.error_msg === '不能领取自己的红包';
      case 401: return raw.error_msg === '未登录';
      case 403: return raw.error_msg === '红包功能未启用';
      case 404: return raw.error_msg === '红包不存在';
      case 500: return raw.error_msg === '太火爆啦，稍后再试试吧~';
      default: return false;
    }
  }

  private static response(body: string): RawResponse | undefined {
    try {
      const raw: RawResponse = JSON.parse(body) as RawResponse;
      return raw && typeof raw === 'object' ? raw : undefined;
    } catch (_) {
      return undefined;
    }
  }

  private static data(body: string): RawData | undefined {
    const raw: RawResponse | undefined = RedEnvelopeParser.response(body);
    return raw && raw.error_msg === '' && raw.data ? raw.data : undefined;
  }

  private static isAmount(value: string | undefined): boolean {
    return typeof value === 'string' && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value);
  }

  static envelope(raw: RawEnvelope | undefined): RedEnvelope | null {
    if (!raw || !RedEnvelopeLink.isValidId(raw.id ? raw.id : '') ||
      (raw.type !== 'fixed' && raw.type !== 'random') ||
      (raw.status !== 'active' && raw.status !== 'finished' && raw.status !== 'expired') ||
      !RedEnvelopeParser.isAmount(raw.total_amount) || !RedEnvelopeParser.isAmount(raw.remaining_amount) ||
      typeof raw.total_count !== 'number' || !Number.isSafeInteger(raw.total_count) || raw.total_count <= 0 ||
      typeof raw.remaining_count !== 'number' || !Number.isSafeInteger(raw.remaining_count) ||
      raw.remaining_count < 0 || raw.remaining_count > raw.total_count ||
      typeof raw.expires_at !== 'string' || !Number.isFinite(Date.parse(raw.expires_at))) {
      return null;
    }
    return {
      id: raw.id as string,
      creatorUsername: typeof raw.creator_username === 'string' ? raw.creator_username : '',
      type: raw.type,
      totalAmount: raw.total_amount as string,
      remainingAmount: raw.remaining_amount as string,
      totalCount: raw.total_count,
      remainingCount: raw.remaining_count,
      greeting: typeof raw.greeting === 'string' ? raw.greeting : '',
      status: raw.status,
      expiresAt: raw.expires_at
    };
  }

  private static claimRecord(raw: RawClaim, envelopeId: string): RedEnvelopeClaim | null {
    if (!raw || !RedEnvelopeLink.isValidId(raw.id ? raw.id : '') || raw.red_envelope_id !== envelopeId ||
      !RedEnvelopeParser.isAmount(raw.amount) || typeof raw.claimed_at !== 'string' ||
      !Number.isFinite(Date.parse(raw.claimed_at))) {
      return null;
    }
    return {
      id: raw.id as string,
      redEnvelopeId: envelopeId,
      username: typeof raw.username === 'string' ? raw.username : '',
      amount: raw.amount as string,
      claimedAt: raw.claimed_at
    };
  }
}
