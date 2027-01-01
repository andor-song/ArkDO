import { CreditHistoryData, CreditHistoryTab, isCreditHistoryRequest } from '../../models/CreditHistory';
import { ChallengeState, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { forwardFailure, unexpectedFrom, unexpectedResponse } from '../network/NetworkResults';
import { CreditHistoryParser } from './CreditHistoryParser';
import { RedEnvelopeParser } from './RedEnvelopeParser';

export interface CreditHistoryClient {
  requestCreditHistory(tab: CreditHistoryTab, page: number): Promise<NetworkResult<string>>;
}

export class CreditHistoryService {
  private client: CreditHistoryClient;

  constructor(client: CreditHistoryClient) {
    this.client = client;
  }

  async load(tab: CreditHistoryTab, page: number): Promise<NetworkResult<CreditHistoryData>> {
    if (!isCreditHistoryRequest(tab, page)) {
      return unexpectedResponse(0, ChallengeState.NONE, 'Invalid Credit history request',
        '红包记录请求无效', NetworkFailureKind.LOCAL_ABORT);
    }
    let result: NetworkResult<string>;
    try {
      result = await this.client.requestCreditHistory(tab, page);
    } catch (_) {
      return unexpectedResponse(0, ChallengeState.NONE, 'Credit history request failed',
        '暂时无法读取红包记录，请稍后重试', NetworkFailureKind.TRANSPORT);
    }
    if (!result.success) {
      const failure: NetworkResult<CreditHistoryData> = forwardFailure<CreditHistoryData>(result);
      const challenged: boolean = result.challengeState !== ChallengeState.NONE || result.error?.requiresChallenge === true;
      failure.notLoggedIn = !challenged && (result.notLoggedIn === true || result.statusCode === 401);
      if (!challenged && !failure.notLoggedIn) {
        const reason: string = RedEnvelopeParser.businessReason(result.data || '');
        if (reason.length > 0) {
          failure.error = unexpectedFrom<CreditHistoryData>(result, 'Credit 红包记录请求失败。', reason).error;
        }
      }
      return failure;
    }
    const data: CreditHistoryData | null = CreditHistoryParser.parse(result.data || '', tab);
    if (!data || data.page !== page) {
      return unexpectedFrom(result, 'Credit history response is invalid', '暂时无法读取红包记录，请稍后重试');
    }
    return { success: true, statusCode: result.statusCode, challengeState: ChallengeState.NONE, data: data };
  }
}
