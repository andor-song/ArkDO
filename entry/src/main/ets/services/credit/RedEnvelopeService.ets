import { RedEnvelopeClaimResult, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { ChallengeState, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { forwardFailure, unexpectedFrom, unexpectedResponse } from '../network/NetworkResults';
import { RedEnvelopeLink } from './RedEnvelopeLink';
import { RedEnvelopeParser } from './RedEnvelopeParser';

export interface RedEnvelopeNetworkClient {
  requestRedEnvelope(id: string, claim: boolean, canDispatch?: () => boolean): Promise<NetworkResult<string>>;
}

export interface RedEnvelopeClaimResponse extends NetworkResult<RedEnvelopeClaimResult> {
  rejectedByCredit?: boolean;
}

export class RedEnvelopeService {
  private client: RedEnvelopeNetworkClient;

  constructor(client: RedEnvelopeNetworkClient) {
    this.client = client;
  }

  async getDetail(id: string): Promise<NetworkResult<RedEnvelopeDetail>> {
    if (!RedEnvelopeLink.isValidId(id)) {
      return this.invalidId();
    }
    const response: NetworkResult<string> = await this.client.requestRedEnvelope(id, false);
    if (!response.success) {
      return this.failure(response);
    }
    const detail: RedEnvelopeDetail | null = RedEnvelopeParser.detail(response.data ? response.data : '');
    if (!detail || detail.envelope.id !== id) {
      return unexpectedFrom(response, 'Credit 红包详情无效。', RedEnvelopeParser.businessReason(response.data || ''));
    }
    return { success: true, statusCode: response.statusCode, challengeState: ChallengeState.NONE, data: detail };
  }

  async claim(id: string, canDispatch?: () => boolean): Promise<RedEnvelopeClaimResponse> {
    if (!RedEnvelopeLink.isValidId(id)) {
      return this.invalidId();
    }
    const response: NetworkResult<string> = await this.client.requestRedEnvelope(id, true, canDispatch);
    if (!response.success) {
      const failed: RedEnvelopeClaimResponse = this.failure<RedEnvelopeClaimResult>(response);
      if (response.challengeState === ChallengeState.NONE &&
        RedEnvelopeParser.isClaimRejection(response.statusCode, response.data ?? '')) {
        failed.rejectedByCredit = true;
      }
      return failed;
    }
    const claim: RedEnvelopeClaimResult | null = RedEnvelopeParser.claim(response.data ? response.data : '');
    if (!claim || claim.envelope.id !== id) {
      return unexpectedFrom(response, 'Credit 领取结果无效。', RedEnvelopeParser.businessReason(response.data || ''));
    }
    return { success: true, statusCode: response.statusCode, challengeState: ChallengeState.NONE, data: claim };
  }

  private invalidId<T>(): NetworkResult<T> {
    return unexpectedResponse(0, ChallengeState.NONE, 'Invalid Credit red envelope ID',
      '红包链接无效', NetworkFailureKind.LOCAL_ABORT);
  }

  private failure<T>(response: NetworkResult<string>): NetworkResult<T> {
    const result: NetworkResult<T> = forwardFailure<T>(response);
    if (response.challengeState !== ChallengeState.NONE) {
      return result;
    }
    result.notLoggedIn = response.notLoggedIn === true || response.statusCode === 401;
    const reason: string = RedEnvelopeParser.businessReason(response.data ? response.data : '');
    if (reason.length > 0) {
      result.error = unexpectedFrom<T>(response, 'Credit 红包请求失败。', reason).error;
    }
    return result;
  }
}
